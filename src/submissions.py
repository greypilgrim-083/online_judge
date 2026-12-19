import hashlib
import json
from uuid import UUID
import asyncpg
from fastapi import HTTPException
import redis.asyncio as aioredis


def make_hash(problem_id: UUID, language: str, source_code: str) -> str:
    return hashlib.sha256(f"{problem_id}:{language}:{source_code}".encode()).hexdigest()


async def _check_l1_idem(redis: aioredis.Redis, user_id: UUID, key: str, req_hash: str) -> UUID | None:
    if not (raw := await redis.get(f"idem:{user_id}:{key}")):
        return None
    data = json.loads(raw)
    if data["request_hash"] != req_hash:
        raise HTTPException(status_code=422, detail="Idempotency-Key reused with different payload")
    return UUID(data["submission_id"])


async def _get_cached_verdict(
    conn: asyncpg.Connection, redis_cache: aioredis.Redis, problem_id: UUID, ver: int, lang: str, h: str
) -> dict | None:
    vkey = f"verdict:{problem_id}:{ver}:{lang}:{h}"
    if raw := await redis_cache.get(vkey):
        return json.loads(raw)
    row = await conn.fetchrow(
        "SELECT verdict, passed_tests, total_tests, runtime_ms, memory_kb, error_detail, case_results FROM verdict_cache WHERE problem_id=$1 AND testcase_version=$2 AND language=$3 AND canonical_hash=$4",
        problem_id, ver, lang, h,
    )
    if not row:
        return None
    data = dict(row)
    if isinstance(data.get("case_results"), str):
        data["case_results"] = json.loads(data["case_results"])
    await redis_cache.set(vkey, json.dumps(data), ex=86400)
    return data


async def update_user_aggregates(
    conn: asyncpg.Connection, user_id: UUID, problem_id: UUID, verdict: str, runtime_ms: int
) -> None:
    is_ac = 1 if verdict == "AC" else 0
    await conn.execute(
        "INSERT INTO user_daily_activity (user_id, activity_date, submission_count, accepted_count) VALUES ($1, CURRENT_DATE, 1, $2) ON CONFLICT (user_id, activity_date) DO UPDATE SET submission_count=user_daily_activity.submission_count+1, accepted_count=user_daily_activity.accepted_count+EXCLUDED.accepted_count",
        user_id, is_ac,
    )
    status = "SOLVED" if is_ac else "ATTEMPTED"
    best_rt = runtime_ms if is_ac else None
    await conn.execute(
        "INSERT INTO user_problem_status (user_id, problem_id, status, best_runtime_ms, updated_at) VALUES ($1,$2,$3,$4,now()) ON CONFLICT (user_id, problem_id) DO UPDATE SET status=CASE WHEN user_problem_status.status='SOLVED' OR EXCLUDED.status='SOLVED' THEN 'SOLVED' ELSE 'ATTEMPTED' END, best_runtime_ms=COALESCE(LEAST(user_problem_status.best_runtime_ms, EXCLUDED.best_runtime_ms), user_problem_status.best_runtime_ms, EXCLUDED.best_runtime_ms), updated_at=now()",
        user_id, problem_id, status, best_rt,
    )


async def create_pending_submission(
    pool: asyncpg.Pool,
    redis: aioredis.Redis,
    redis_cache: aioredis.Redis,
    user_id: UUID,
    problem_id: UUID,
    language: str,
    source_code: str,
    key: str,
) -> tuple[UUID, bool]:
    req_hash = make_hash(problem_id, language, source_code)
    if cached_id := await _check_l1_idem(redis, user_id, key, req_hash):  ## here we check for idempotency, note that key is generated from user
        return cached_id, True
    if not await redis.set(f"active_sub:{user_id}", "1", nx=True, ex=120): ## here we check for rate limitting stuffs
        raise HTTPException(status_code=429, detail="Active submission already in progress")

    cache_hit = False
    try:
        async with pool.acquire() as conn: ## we start idempotent transaction
            async with conn.transaction():
                claimed = await conn.fetchval(
                    "INSERT INTO idempotency_keys (user_id, key, request_hash, state, expires_at) VALUES ($1,$2,$3,'IN_PROGRESS',now()+interval '24 hours') ON CONFLICT (user_id,key) DO NOTHING RETURNING key",
                    user_id, key, req_hash,
                )
                if claimed is None: ## if we cant insert in table that means user tried again while their initial submission is still in progress
                    row = await conn.fetchrow("SELECT request_hash, state, submission_id FROM idempotency_keys WHERE user_id=$1 AND key=$2 FOR UPDATE", user_id, key)
                    if row["request_hash"] != req_hash: ## user changed code and submitted
                        raise HTTPException(status_code=422, detail="Idempotency-Key reused with different payload")
                    if row["state"] != "COMPLETED" or not row["submission_id"]: ## user submitted same code
                        raise HTTPException(status_code=409, detail="Submission already in progress")
                    await redis.delete(f"active_sub:{user_id}")
                    await redis.set(f"idem:{user_id}:{key}", json.dumps({"request_hash": req_hash, "submission_id": str(row["submission_id"])}), ex=86400)
                    return row["submission_id"], True

                ver = await conn.fetchval("SELECT testcase_version FROM problems WHERE id=$1", problem_id)
                if ver is None:
                    raise HTTPException(status_code=404, detail="Problem not found")

                if cached := await _get_cached_verdict(conn, redis_cache, problem_id, ver, language, req_hash):
                    cache_hit = True
                    sub_id = await conn.fetchval(
                        "INSERT INTO submissions (user_id,problem_id,language,status,verdict,passed_tests,total_tests,runtime_ms,memory_kb,error_detail,case_results,canonical_hash,completed_at) VALUES ($1,$2,$3,'COMPLETED',$4,$5,$6,$7,$8,$9,$10::jsonb,$11,now()) RETURNING id",
                        user_id, problem_id, language, cached["verdict"], cached["passed_tests"], cached["total_tests"], cached["runtime_ms"], cached["memory_kb"], cached.get("error_detail"), json.dumps(cached.get("case_results") or []), req_hash,
                    )
                    await update_user_aggregates(conn, user_id, problem_id, cached["verdict"], cached["runtime_ms"])
                else:
                    try:
                        sub_id = await conn.fetchval(
                            "INSERT INTO submissions (user_id,problem_id,language,status,canonical_hash) VALUES ($1,$2,$3,'QUEUED',$4) RETURNING id",
                            user_id, problem_id, language, req_hash,
                        )
                    except asyncpg.UniqueViolationError as exc:
                        if exc.constraint_name == "uniq_active_submission_per_user":
                            await redis.set(f"active_sub:{user_id}", "1", ex=30)
                            raise HTTPException(status_code=429, detail="Active submission already in progress") from exc
                        raise
                    await conn.execute("INSERT INTO outbox_events (event_type,payload) VALUES ('SUBMISSION_CREATED',$1::jsonb)", json.dumps({"submission_id": str(sub_id), "testcase_version": ver}))

                await conn.execute("INSERT INTO submission_sources (submission_id,source_code) VALUES ($1,$2)", sub_id, source_code)
                await conn.execute("UPDATE idempotency_keys SET state='COMPLETED', submission_id=$3 WHERE user_id=$1 AND key=$2", user_id, key, sub_id)
    except HTTPException as exc:
        if exc.status_code != 429:
            await redis.delete(f"active_sub:{user_id}")
        raise
    except asyncpg.PostgresError as exc:
        await redis.delete(f"active_sub:{user_id}")
        raise HTTPException(status_code=503, detail="Could not submit right now, please try again") from exc

    if cache_hit:
        await redis.delete(f"active_sub:{user_id}")
    await redis.set(f"idem:{user_id}:{key}", json.dumps({"request_hash": req_hash, "submission_id": str(sub_id)}), ex=86400)
    return sub_id, False
