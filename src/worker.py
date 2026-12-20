import asyncio
import json
import os
from uuid import UUID
import asyncpg
import redis.asyncio as aioredis
from redis.exceptions import ResponseError
from submissions import update_user_aggregates

STREAM, RUN_STREAM, GROUP = "stream:submissions", "stream:run", "judge-workers"


async def claim_job(pool: asyncpg.Pool, sub_id: UUID) -> dict | None:
    row = await pool.fetchrow(
        """
        UPDATE submissions s SET status='RUNNING', attempt_version=s.attempt_version+1
        FROM problems p, submission_sources src, problem_testcases pt
        WHERE s.id=$1 AND s.status IN ('QUEUED','RUNNING') AND p.id=s.problem_id
          AND src.submission_id=s.id AND pt.problem_id=p.id AND pt.version=p.testcase_version
        RETURNING s.id, s.user_id, s.problem_id, s.language, s.attempt_version, s.canonical_hash,
                  p.time_limit_ms, p.memory_limit_mb, p.testcase_version,
                  src.source_code, pt.inputs_s3_key, pt.outputs_s3_key, pt.total_cases
        """,
        sub_id,
    )
    return dict(row) if row else None


async def commit_verdict(
    pool: asyncpg.Pool, redis: aioredis.Redis, redis_cache: aioredis.Redis, job: dict, res: dict
) -> bool:
    cases_json = json.dumps(res.get("case_results") or [])
    async with pool.acquire() as conn:
        async with conn.transaction():
            ok = await conn.fetchval(
                """
                UPDATE submissions SET status='COMPLETED', verdict=$3, passed_tests=$4, total_tests=$5,
                    runtime_ms=$6, memory_kb=$7, error_detail=$8, case_results=$9::jsonb, completed_at=now()
                WHERE id=$1 AND attempt_version=$2 AND status IN ('QUEUED','RUNNING') RETURNING id
                """,
                job["id"], job["attempt_version"], res["verdict"], res["passed_tests"],
                res["total_tests"], res["runtime_ms"], res["memory_kb"], res.get("error_detail"), cases_json,
            )
            if not ok:
                return False
            await update_user_aggregates(conn, job["user_id"], job["problem_id"], res["verdict"], res["runtime_ms"])
            if res["verdict"] != "IE":
                await conn.execute(
                    "INSERT INTO verdict_cache (problem_id,testcase_version,language,canonical_hash,verdict,passed_tests,total_tests,runtime_ms,memory_kb,error_detail,case_results) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) ON CONFLICT DO NOTHING",
                    job["problem_id"], job["testcase_version"], job["language"], job["canonical_hash"],
                    res["verdict"], res["passed_tests"], res["total_tests"], res["runtime_ms"], res["memory_kb"], res.get("error_detail"), cases_json,
                )
    if res["verdict"] != "IE":
        vkey = f"verdict:{job['problem_id']}:{job['testcase_version']}:{job['language']}:{job['canonical_hash']}"
        await redis_cache.set(vkey, json.dumps(res), ex=86400)
    await redis.publish(f"sub:{job['id']}", json.dumps({"status": "COMPLETED", **res}))
    return True


async def handle_message(
    msg_id: str, fields: dict, pool: asyncpg.Pool, redis: aioredis.Redis, redis_cache: aioredis.Redis, judge_fn
) -> None:
    sub_id = UUID(fields["submission_id"])
    if not (job := await claim_job(pool, sub_id)):
        await redis.xack(STREAM, GROUP, msg_id)
        return
    try:
        res = await judge_fn(job, redis)
    except Exception as exc:
        res = {"verdict": "IE", "passed_tests": 0, "total_tests": job["total_cases"], "runtime_ms": 0, "memory_kb": 0, "error_detail": str(exc)[:500]}
    await commit_verdict(pool, redis, redis_cache, job, res)
    await redis.delete(f"active_sub:{job['user_id']}")
    await redis.xack(STREAM, GROUP, msg_id)


async def handle_run(
    msg_id: str, fields: dict, redis: aioredis.Redis, redis_cache: aioredis.Redis, run_fn
) -> None:
    job = json.loads(fields["payload"])
    try:
        res = await run_fn(job, redis)
    except Exception as exc:
        res = {"status": "COMPLETED", "verdict": "IE", "error": str(exc)[:500]}
    payload = json.dumps(res)
    if res.get("verdict") != "IE" and (cache_key := job.get("cache_key")):
        await redis_cache.set(cache_key, payload)
    await redis.set(f"run_res:{job['run_id']}", payload, ex=60)
    await redis.publish(f"run:{job['run_id']}", payload)
    await redis.delete(f"run_lock:{job['user_id']}")
    await redis.xack(RUN_STREAM, GROUP, msg_id)


async def run_worker(judge_fn, run_fn=None) -> None:
    pool = await asyncpg.create_pool(os.getenv("DATABASE_URL", "postgresql://oj:oj_dev_password@localhost:5433/oj"), min_size=1, max_size=5)
    redis = aioredis.from_url(os.getenv("REDIS_URL", "redis://localhost:6379/0"), decode_responses=True)
    redis_cache = aioredis.from_url(os.getenv("REDIS_CACHE_URL", "redis://localhost:6380/0"), decode_responses=True)
    for s in (STREAM, RUN_STREAM):
        try:
            await redis.xgroup_create(s, GROUP, id="0", mkstream=True)
        except ResponseError as exc:
            if "BUSYGROUP" not in str(exc):
                raise
    consumer = f"worker-{os.getpid()}"
    try:
        while True:
            if run_fn:
                for _, entries in await redis.xreadgroup(GROUP, consumer, {RUN_STREAM: ">"}, count=1):
                    for msg_id, fields in entries:
                        await handle_run(msg_id, fields, redis, redis_cache, run_fn)
            _, reclaimed, _ = await redis.xautoclaim(STREAM, GROUP, consumer, min_idle_time=60_000, start_id="0-0", count=1)
            for msg_id, fields in reclaimed:
                await handle_message(msg_id, fields, pool, redis, redis_cache, judge_fn)
            msgs = await redis.xreadgroup(GROUP, consumer, {STREAM: ">"}, count=1, block=500)
            for _, entries in msgs:
                for msg_id, fields in entries:
                    await handle_message(msg_id, fields, pool, redis, redis_cache, judge_fn)
    finally:
        await redis_cache.aclose()
        await redis.aclose()
        await pool.close()


if __name__ == "__main__":
    from sandbox import judge_run, judge_submission
    asyncio.run(run_worker(judge_submission, judge_run))
