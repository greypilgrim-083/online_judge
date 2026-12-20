from contextlib import asynccontextmanager
import hashlib
import hmac
import json
import os
from pathlib import Path
from uuid import UUID
import asyncpg
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
import redis.asyncio as aioredis
from auth import create_token, current_user, optional_user, require_admin
from submissions import create_pending_submission
from testcase_gen import generate_inputs, solve_outputs, upload_and_register_cases


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.pool = await asyncpg.create_pool(
        os.getenv("DATABASE_URL", "postgresql://oj:oj_dev_password@localhost:5433/oj"), min_size=2, max_size=10
    )
    app.state.redis = aioredis.from_url(os.getenv("REDIS_URL", "redis://localhost:6379/0"), decode_responses=True)
    app.state.redis_cache = aioredis.from_url(os.getenv("REDIS_CACHE_URL", "redis://localhost:6380/0"), decode_responses=True)
    try:
        yield
    finally:
        await app.state.redis_cache.aclose()
        await app.state.redis.aclose()
        await app.state.pool.close()


app = FastAPI(title="Online Judge API", lifespan=lifespan)
FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")


class AuthPayload(BaseModel):
    username: str
    password: str
    email: str | None = None


class CodePayload(BaseModel):
    problem_id: UUID
    language: str
    source_code: str


class RunPayload(CodePayload):
    custom_input: str = ""
    custom_cases: list[str] | None = None


class AdminProblemPayload(BaseModel):
    slug: str
    title: str
    statement_md: str
    difficulty: str
    time_limit_ms: int = 2000
    memory_limit_mb: int = 256
    solutions: dict[str, str] | None = None


class AdminUpdatePayload(BaseModel):
    title: str | None = None
    statement_md: str | None = None
    difficulty: str | None = None
    time_limit_ms: int | None = None
    memory_limit_mb: int | None = None
    status: str | None = None


class TestcaseItem(BaseModel):
    input: str
    output: str
    is_sample: bool = False


class TestcaseUploadPayload(BaseModel):
    cases: list[TestcaseItem]


class GenerateTestcasesPayload(BaseModel):
    generator_code: str
    count: int = 10
    seed: int = 42
    sample_inputs: list[str] = []


@app.get("/")
async def index():
    return FileResponse(FRONTEND_DIST / "index.html")


@app.get("/health")
async def health():
    return {"status": "ok"}


def _hash_pw(pw: str, salt: bytes | None = None) -> str:
    s = salt or os.urandom(16)
    dk = hashlib.scrypt(pw.encode(), salt=s, n=16384, r=8, p=1)
    return f"{s.hex()}:{dk.hex()}"


@app.post("/auth/register", status_code=201)
async def register(body: AuthPayload):
    if not body.email:
        raise HTTPException(status_code=422, detail="email is required")
    try:
        uid = await app.state.pool.fetchval(
            "INSERT INTO users (username, email, password_hash) VALUES ($1, $2, $3) RETURNING id",
            body.username, body.email, _hash_pw(body.password),
        )
        return {"user_id": str(uid), "username": body.username, "role": "USER", "access_token": create_token(uid), "token_type": "bearer"}
    except asyncpg.UniqueViolationError as exc:
        raise HTTPException(status_code=409, detail="Username or email already exists") from exc


@app.post("/auth/login")
async def login(body: AuthPayload):
    row = await app.state.pool.fetchrow(
        "SELECT id, username, role, password_hash FROM users WHERE username=$1", body.username
    )
    if not row or ":" not in row["password_hash"]:
        raise HTTPException(status_code=401, detail="Invalid credentials")
    salt_hex, _ = row["password_hash"].split(":", 1)
    if not hmac.compare_digest(_hash_pw(body.password, bytes.fromhex(salt_hex)), row["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid credentials")
    return {"user_id": str(row["id"]), "username": row["username"], "role": row["role"], "access_token": create_token(row["id"], row["role"]), "token_type": "bearer"}


@app.post("/submissions", status_code=202)
async def submit_code(
    body: CodePayload,
    user_id: UUID = Depends(current_user),
    idempotency_key: str = Header(...),
):
    """Queue a full submission against all test cases."""
    sub_id, replayed = await create_pending_submission(
        app.state.pool, app.state.redis, app.state.redis_cache,
        user_id, body.problem_id, body.language, body.source_code, idempotency_key,
    )
    return {"submission_id": str(sub_id), "replayed": replayed}


def _make_run_hash(
    problem_id: UUID,
    language: str,
    source_code: str,
    time_limit_ms: int,
    memory_limit_mb: int,
    cases: list[dict],
    ref_solution: dict | None,
) -> str:
    payload = json.dumps(
        {
            "problem_id": str(problem_id),
            "language": language,
            "source_code": source_code,
            "time_limit_ms": time_limit_ms,
            "memory_limit_mb": memory_limit_mb,
            "cases": cases,
            "ref_solution": ref_solution,
        },
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode()).hexdigest()


@app.post("/run", status_code=202)
async def run_code(body: RunPayload, user_id: UUID = Depends(current_user)):
    """Dry-run code against custom_input or sample cases (no DB writes; L1 cached)."""
    if not await app.state.redis.set(f"run_lock:{user_id}", "1", nx=True, ex=30):
        raise HTTPException(status_code=429, detail="Run already in progress")
    try:
        row = await app.state.pool.fetchrow(
            """
            SELECT p.time_limit_ms, p.memory_limit_mb, pt.sample_cases,
                   ps.language AS ref_lang, ps.source_code AS ref_code
            FROM problems p
            LEFT JOIN problem_testcases pt ON pt.problem_id=p.id AND pt.version=p.testcase_version
            LEFT JOIN LATERAL (
                SELECT language, source_code FROM problem_solutions
                WHERE problem_id=p.id ORDER BY (language = $2) DESC LIMIT 1
            ) ps ON true
            WHERE p.id=$1
            """,
            body.problem_id, body.language,
        )
        if not row:
            raise HTTPException(status_code=404, detail="Problem not found")
        if body.custom_cases:
            cases = [{"input": c} for c in body.custom_cases]
        elif body.custom_input:
            cases = [{"input": body.custom_input}]
        else:
            raw = row["sample_cases"]
            cases = json.loads(raw) if isinstance(raw, str) else (raw or [{"input": ""}])
        from uuid import uuid4
        run_id = str(uuid4())
        ref_sol = {"language": row["ref_lang"], "source_code": row["ref_code"]} if row["ref_code"] else None
        cache_key = f"run_cache:{_make_run_hash(body.problem_id, body.language, body.source_code, row['time_limit_ms'], row['memory_limit_mb'], cases, ref_sol)}"
        if cached := await app.state.redis_cache.get(cache_key):
            await app.state.redis.set(f"run_res:{run_id}", cached, ex=60)
            await app.state.redis.delete(f"run_lock:{user_id}")
            return {"run_id": run_id, "cached": True}

        job = {
            "run_id": run_id, "user_id": str(user_id), "language": body.language,
            "source_code": body.source_code, "time_limit_ms": row["time_limit_ms"],
            "memory_limit_mb": row["memory_limit_mb"], "cases": cases,
            "ref_solution": ref_sol, "cache_key": cache_key,
        }
        await app.state.redis.xadd("stream:run", {"payload": json.dumps(job)})
        return {"run_id": run_id, "cached": False}
    except Exception:
        await app.state.redis.delete(f"run_lock:{user_id}")
        raise


@app.get("/run/{run_id}/stream")
async def stream_run(run_id: UUID):
    """SSE stream for /run progress and result."""
    async def event_gen():
        pubsub = app.state.redis.pubsub()
        channel = f"run:{run_id}"
        await pubsub.subscribe(channel)
        try:
            if cached := await app.state.redis.get(f"run_res:{run_id}"):
                yield f"data: {cached}\n\n"
                return
            async for msg in pubsub.listen():
                if msg["type"] != "message":
                    continue
                yield f"data: {msg['data']}\n\n"
                if json.loads(msg["data"]).get("status") == "COMPLETED":
                    return
        finally:
            await pubsub.unsubscribe(channel)
            await pubsub.aclose()

    return StreamingResponse(event_gen(), media_type="text/event-stream")


@app.get("/submissions")
async def list_submissions(
    user_id: UUID = Depends(current_user),
    problem_id: UUID | None = None,
    page: int = Query(1, ge=1),
):
    """List user's past submissions, optionally filtered by problem."""
    rows = await app.state.pool.fetch(
        """
        SELECT id, problem_id, language, status, verdict, passed_tests, total_tests, runtime_ms, created_at
        FROM submissions
        WHERE user_id=$1 AND ($2::uuid IS NULL OR problem_id=$2)
        ORDER BY created_at DESC LIMIT 20 OFFSET $3
        """,
        user_id, problem_id, (page - 1) * 20,
    )
    return [dict(r) for r in rows]


@app.get("/submissions/feed")
async def submissions_feed(page: int = Query(1, ge=1), limit: int = Query(30, ge=1, le=100)):
    """DMOJ-style global recent submissions feed."""
    rows = await app.state.pool.fetch(
        """
        SELECT s.id, u.username, p.title AS problem_title, p.slug AS problem_slug,
               s.language, s.status, s.verdict, s.passed_tests, s.total_tests, s.runtime_ms, s.created_at
        FROM submissions s
        JOIN users u ON u.id=s.user_id
        JOIN problems p ON p.id=s.problem_id
        ORDER BY s.created_at DESC LIMIT $1 OFFSET $2
        """,
        limit, (page - 1) * limit,
    )
    return [dict(r) for r in rows]


@app.get("/submissions/{submission_id}")
async def get_submission(submission_id: UUID):
    """Fetch submission status, verdict, per-case breakdown, and source code."""
    row = await app.state.pool.fetchrow(
        """
        SELECT s.id, s.user_id, u.username, s.problem_id, p.title AS problem_title, p.slug AS problem_slug,
               s.language, s.status, s.verdict, s.passed_tests, s.total_tests, s.runtime_ms, s.memory_kb,
               s.error_detail, s.case_results, s.created_at, s.completed_at, src.source_code
        FROM submissions s
        JOIN users u ON u.id=s.user_id
        JOIN problems p ON p.id=s.problem_id
        LEFT JOIN submission_sources src ON src.submission_id=s.id
        WHERE s.id=$1
        """,
        submission_id,
    )
    if not row:
        raise HTTPException(status_code=404, detail="Submission not found")
    data = dict(row)
    if isinstance(data.get("case_results"), str):
        data["case_results"] = json.loads(data["case_results"])
    return data


@app.get("/submissions/{submission_id}/stream")
async def stream_submission(submission_id: UUID):
    """SSE stream of live judging progress and final verdict."""
    row = await app.state.pool.fetchrow("SELECT id FROM submissions WHERE id=$1", submission_id)
    if not row:
        raise HTTPException(status_code=404, detail="Submission not found")

    async def event_gen():
        pubsub = app.state.redis.pubsub()
        channel = f"sub:{submission_id}"
        await pubsub.subscribe(channel)
        try:
            current = await app.state.pool.fetchrow(
                "SELECT status, verdict, passed_tests, total_tests, runtime_ms, memory_kb, error_detail, case_results FROM submissions WHERE id=$1",
                submission_id,
            )
            if current and current["status"] == "COMPLETED":
                data = dict(current)
                if isinstance(data.get("case_results"), str):
                    data["case_results"] = json.loads(data["case_results"])
                yield f"data: {json.dumps(data)}\n\n"
                return

            async for msg in pubsub.listen():
                if msg["type"] != "message":
                    continue
                yield f"data: {msg['data']}\n\n"
                if json.loads(msg["data"]).get("status") == "COMPLETED":
                    return
        finally:
            await pubsub.unsubscribe(channel)
            await pubsub.aclose()

    return StreamingResponse(event_gen(), media_type="text/event-stream")


@app.get("/submissions/{submission_id}/testcase")
async def get_failed_testcase(submission_id: UUID):
    """Fetch verdict detail and sample test cases for a submission."""
    row = await app.state.pool.fetchrow(
        """
        SELECT s.verdict, s.passed_tests, s.total_tests, s.error_detail, pt.sample_cases
        FROM submissions s
        JOIN problems p ON p.id=s.problem_id
        LEFT JOIN problem_testcases pt ON pt.problem_id=p.id AND pt.version=p.testcase_version
        WHERE s.id=$1
        """,
        submission_id,
    )
    if not row:
        raise HTTPException(status_code=404, detail="Submission not found")
    data = dict(row)
    if isinstance(data["sample_cases"], str):
        data["sample_cases"] = json.loads(data["sample_cases"])
    return data


@app.get("/problems")
async def list_problems(
    difficulty: str | None = None,
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
    user_id: UUID | None = Depends(optional_user),
):
    """List published problems with acceptance stats, pagination & user status."""
    rows = await app.state.pool.fetch(
        """
        SELECT p.id, p.slug, p.title, p.difficulty, p.time_limit_ms, p.memory_limit_mb,
               ups.status AS user_status,
               COALESCE(st.total_subs, 0) AS total_subs,
               COALESCE(st.ac_subs, 0) AS ac_subs
        FROM problems p
        LEFT JOIN user_problem_status ups ON ups.problem_id=p.id AND ups.user_id=$4
        LEFT JOIN LATERAL (
            SELECT count(*) AS total_subs, count(*) FILTER (WHERE verdict='AC') AS ac_subs
            FROM submissions WHERE problem_id=p.id AND status='COMPLETED'
        ) st ON true
        WHERE p.status='PUBLISHED' AND ($1::text IS NULL OR p.difficulty=$1)
        ORDER BY p.created_at DESC LIMIT $2 OFFSET $3
        """,
        difficulty, limit, (page - 1) * limit, user_id,
    )
    return [dict(r) for r in rows]


@app.get("/problems/{slug}")
async def get_problem(slug: str):
    """Fetch problem statement, limits, and sample test cases."""
    row = await app.state.pool.fetchrow(
        """
        SELECT p.id, p.slug, p.title, p.statement_md, p.difficulty, p.time_limit_ms, p.memory_limit_mb, pt.sample_cases
        FROM problems p
        LEFT JOIN problem_testcases pt ON pt.problem_id=p.id AND pt.version=p.testcase_version
        WHERE p.slug=$1 AND p.status='PUBLISHED'
        """,
        slug,
    )
    if not row:
        raise HTTPException(status_code=404, detail="Problem not found")
    data = dict(row)
    if isinstance(data["sample_cases"], str):
        data["sample_cases"] = json.loads(data["sample_cases"])
    return data


@app.get("/users/{username}")
async def get_user_profile(username: str):
    """Fetch user stats, difficulty breakdown, recent submissions, and heatmap."""
    user = await app.state.pool.fetchrow("SELECT id, username, role, created_at FROM users WHERE username=$1", username)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    solved = await app.state.pool.fetchval(
        "SELECT count(*) FROM user_problem_status WHERE user_id=$1 AND status='SOLVED'", user["id"]
    )
    diff_rows = await app.state.pool.fetch(
        """
        SELECT p.difficulty,
               count(*) AS total,
               count(*) FILTER (WHERE ups.status='SOLVED') AS solved
        FROM problems p
        LEFT JOIN user_problem_status ups ON ups.problem_id=p.id AND ups.user_id=$1
        WHERE p.status='PUBLISHED'
        GROUP BY p.difficulty
        """,
        user["id"],
    )
    heatmap = await app.state.pool.fetch(
        "SELECT activity_date, submission_count, accepted_count FROM user_daily_activity WHERE user_id=$1 AND activity_date >= CURRENT_DATE - 365 ORDER BY activity_date",
        user["id"],
    )
    recent = await app.state.pool.fetch(
        """
        SELECT s.id, p.title AS problem_title, p.slug AS problem_slug, s.language, s.verdict, s.passed_tests, s.total_tests, s.runtime_ms, s.created_at
        FROM submissions s JOIN problems p ON p.id=s.problem_id
        WHERE s.user_id=$1 ORDER BY s.created_at DESC LIMIT 10
        """,
        user["id"],
    )
    return {
        "user": dict(user),
        "solved_count": solved,
        "difficulty_stats": {r["difficulty"]: {"solved": r["solved"], "total": r["total"]} for r in diff_rows},
        "heatmap": [dict(r) for r in heatmap],
        "recent_submissions": [dict(r) for r in recent],
    }


@app.post("/admin/problems", status_code=201)
async def create_problem(body: AdminProblemPayload, _: UUID = Depends(require_admin)):
    """Create a new problem in DRAFT status (with optional reference solutions)."""
    try:
        async with app.state.pool.acquire() as conn:
            async with conn.transaction():
                pid = await conn.fetchval(
                    "INSERT INTO problems (slug, title, statement_md, difficulty, time_limit_ms, memory_limit_mb) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
                    body.slug, body.title, body.statement_md, body.difficulty, body.time_limit_ms, body.memory_limit_mb,
                )
                for lang, code in (body.solutions or {}).items():
                    await conn.execute(
                        "INSERT INTO problem_solutions (problem_id, language, source_code) VALUES ($1,$2,$3)",
                        pid, lang, code,
                    )
        return {"problem_id": str(pid), "slug": body.slug, "status": "DRAFT"}
    except asyncpg.UniqueViolationError as exc:
        raise HTTPException(status_code=409, detail="Problem slug already exists") from exc


@app.patch("/admin/problems/{slug}")
async def update_problem(slug: str, body: AdminUpdatePayload, _: UUID = Depends(require_admin)):
    """Update problem metadata or publish status."""
    if body.status is not None and body.status not in ("DRAFT", "PUBLISHED"):
        raise HTTPException(status_code=422, detail="status must be DRAFT or PUBLISHED")
    row = await app.state.pool.fetchrow(
        """
        UPDATE problems SET
            title=COALESCE($2, title),
            statement_md=COALESCE($3, statement_md),
            difficulty=COALESCE($4, difficulty),
            time_limit_ms=COALESCE($5, time_limit_ms),
            memory_limit_mb=COALESCE($6, memory_limit_mb),
            status=COALESCE($7, status)
        WHERE slug=$1 RETURNING id, slug, status
        """,
        slug, body.title, body.statement_md, body.difficulty, body.time_limit_ms, body.memory_limit_mb, body.status,
    )
    if not row:
        raise HTTPException(status_code=404, detail="Problem not found")
    return dict(row)


@app.post("/admin/problems/{slug}/testcases", status_code=201)
async def upload_testcases(slug: str, body: TestcaseUploadPayload, _: UUID = Depends(require_admin)):
    """Pack and upload test cases to MinIO, bump testcase_version, and register in Postgres."""
    if not body.cases:
        raise HTTPException(status_code=422, detail="At least one test case is required")
    pid = await app.state.pool.fetchval("SELECT id FROM problems WHERE slug=$1", slug)
    if not pid:
        raise HTTPException(status_code=404, detail="Problem not found")
    return await upload_and_register_cases(app.state.pool, pid, [c.model_dump() for c in body.cases])


@app.post("/admin/problems/{slug}/generate-testcases", status_code=201)
async def generate_testcases(slug: str, body: GenerateTestcasesPayload, _: UUID = Depends(require_admin)):
    """Run Python generator + author's reference solution in sandbox, then upload testcases to MinIO."""
    if not (1 <= body.count <= 100):
        raise HTTPException(status_code=422, detail="count must be between 1 and 100")
    prob = await app.state.pool.fetchrow(
        """
        SELECT p.id, p.time_limit_ms, p.memory_limit_mb, ps.language AS ref_lang, ps.source_code AS ref_code
        FROM problems p
        LEFT JOIN problem_solutions ps ON ps.problem_id=p.id
        WHERE p.slug=$1 ORDER BY (ps.language = 'python3') DESC LIMIT 1
        """,
        slug,
    )
    if not prob:
        raise HTTPException(status_code=404, detail="Problem not found")
    if not prob["ref_code"]:
        raise HTTPException(status_code=422, detail="Problem has no reference solution in problem_solutions")

    gen_inputs = await generate_inputs(body.generator_code, body.count, body.seed)
    all_inputs = list(body.sample_inputs) + gen_inputs
    outputs = await solve_outputs(prob["ref_lang"], prob["ref_code"], all_inputs, prob["time_limit_ms"], prob["memory_limit_mb"])

    sample_n = len(body.sample_inputs)
    cases = [{"input": inp, "output": out, "is_sample": i < sample_n} for i, (inp, out) in enumerate(zip(all_inputs, outputs))]
    return await upload_and_register_cases(app.state.pool, prob["id"], cases)
