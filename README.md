# Online Judge

A consistency-first (CP-leaning) Online Judge built with **FastAPI**, **PostgreSQL 16**, **Dual Redis** (queue/locks + LRU verdict cache), **MinIO/S3**, **Docker/Local Sandboxing**, and a **React + Vite + Monaco Editor** frontend.

> Looking for the full query-by-query deep dive and sequence diagrams? See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## High-Level Design (HLD)

![System Topology](docs/diagrams/01-hld-topology.svg)

### Core Architectural Principles

1. **PostgreSQL as Single Source of Truth (CP Guarantees)**
   - Submission creation, idempotency records, transactional outbox events, L2 verdict cache, and user aggregates commit atomically in ACID transactions.
   - DB-level invariants (`uniq_active_submission_per_user`, `attempt_version` fencing) hold even if Redis restarts or loses volatile state.
2. **2-Write Submission Lifecycle**
   - **Write #1 (`POST /submissions`)**: Single ACID transaction inserts `idempotency_keys`, `submissions` (`QUEUED`), `submission_sources`, and `outbox_events` (`PENDING`)—or completes immediately on an L1/L2 `verdict_cache` hit.
   - **Live Progress**: Zero Postgres writes while judging; workers stream `COMPILING`, `TEST i/N`, and per-case results over **Redis Pub/Sub → SSE**.
   - **Write #2 (`commit_verdict`)**: Single fenced ACID transaction updates `submissions` (`COMPLETED`), `user_daily_activity`, `user_problem_status`, and `verdict_cache`.
3. **Dual Redis Topology (Eviction Isolation)** ([docker-compose.yml](docker-compose.yml))
   - **`redis` (`:6379`, `--appendonly yes --maxmemory-policy noeviction`)**: Distributed locks (`active_sub`, `run_lock`), L1 idempotency (`idem`), durable Streams (`stream:submissions`, `stream:run`), and Pub/Sub (`sub:{id}`, `run:{id}`).
   - **`redis-cache` (`:6380`, `--maxmemory 256mb --maxmemory-policy allkeys-lru`)**: L1 hot cache for verdicts (`verdict:...`) and dry runs (`run_cache:...`).
4. **Transactional Outbox + Priority Consumer**
   - [src/relay.py](src/relay.py) polls `outbox_events` (`FOR UPDATE SKIP LOCKED`) and publishes to `stream:submissions`.
   - [src/worker.py](src/worker.py) polls `stream:run` ahead of `stream:submissions`, reclaims stale jobs after 60s via `XAUTOCLAIM`, and executes code via [src/sandbox.py](src/sandbox.py) using local disk-cached MinIO testcase tarballs.
5. **Ephemeral Fast-Lane for Dry Runs (`POST /run`)**
   - Zero Postgres writes: checks `redis-cache` (`run_cache:{sha256}`) first; on miss, pushes directly to `stream:run`, evaluates sample or custom inputs against `problem_solutions`, caches the result in `redis-cache` (`allkeys-lru`), and streams results via SSE.

*(Sequence diagrams: [Submission Lifecycle](docs/diagrams/02-seq-submissions.svg) · [Dry-Run Fast-Lane](docs/diagrams/03-seq-run.svg))*

---

## Low-Level Design (LLD)

### Database Schema ([migrations/001_init.sql](migrations/001_init.sql))

![Database ER Diagram](docs/diagrams/04-er-diagram.svg)

| Table | Purpose |
| :--- | :--- |
| `users` | Accounts (`username`, `email`, `scrypt` password hash, `role`) |
| `problems`, `problem_solutions` | Problem metadata/statements (`DRAFT`/`PUBLISHED`), limits, `testcase_version`, and reference solutions |
| `problem_testcases` | One row per `(problem_id, version)` with inline `sample_cases` JSONB and MinIO `.tar.gz` keys |
| `submissions`, `submission_sources` | Vertically partitioned submission records + source code, guarded by `uniq_active_submission_per_user` |
| `idempotency_keys` | L2 idempotency (`(user_id, key)` PK, 24h expiry, payload `request_hash` check) |
| `outbox_events` | Transactional outbox (`PENDING` → `SENT`) indexed via partial `idx_outbox_pending` |
| `user_daily_activity`, `user_problem_status` | Daily submission/AC heatmap counters and sticky `SOLVED`/`ATTEMPTED` + `best_runtime_ms` |
| `verdict_cache` | L2 deterministic verdict cache keyed by `(problem_id, testcase_version, language, canonical_hash)` |

### Submission State Machine & Fencing

![Submission State Machine](docs/diagrams/05-state-machine.svg)

- **Claim**: `claim_job` atomically sets `status = 'RUNNING'` and increments `attempt_version`.
- **Reaper**: If a worker crashes mid-job, `XAUTOCLAIM` (>60s idle) hands the message to another worker, bumping `attempt_version` again.
- **Fenced Commit**: `commit_verdict` updates only `WHERE id = $1 AND attempt_version = $2 AND status IN ('QUEUED', 'RUNNING') RETURNING id`, so a stalled worker waking up late commits nothing.

### Dual-Redis Keyspace

| Key / Stream / Channel | Instance | Policy / TTL | Purpose |
| :--- | :--- | :--- | :--- |
| `idem:{user_id}:{key}` | `:6379` | `EX 86400` | L1 idempotency response cache |
| `active_sub:{user_id}` / `run_lock:{user_id}` | `:6379` | `NX EX 120` / `30` | Per-user active submission & `/run` locks |
| `run_res:{run_id}` | `:6379` | `EX 60` | `/run` result fallback if SSE connects late |
| `stream:submissions`, `stream:run` | `:6379` | Durable (`noeviction`) | Consumer group (`judge-workers`) job queues |
| `sub:{id}`, `run:{id}` | `:6379` | Pub/Sub | Live `COMPILING`, `TEST i/N`, and final verdict events |
| `verdict:{prob}:{ver}:{lang}:{hash}` | `:6380` | `EX 86400` (`allkeys-lru`) | L1 hot verdict cache |
| `run_cache:{hash}` | `:6380` | No TTL (`allkeys-lru`) | L1 `/run` result cache (evicted by LRU at 256 MB) |

### Project Structure

| Path | Responsibility |
| :--- | :--- |
| [src/api.py](src/api.py) | FastAPI app, auth/problem/submission/run/admin routes, SSE streams, static UI serving |
| [src/auth.py](src/auth.py) | `scrypt` hashing, HS256 JWT tokens, route guards (`current_user`, `require_admin`) |
| [src/submissions.py](src/submissions.py) | L1/L2 idempotency, active lock, verdict cache lookup, atomic Write #1 + outbox |
| [src/relay.py](src/relay.py) | Outbox relay (`FOR UPDATE SKIP LOCKED` → `XADD stream:submissions`) |
| [src/worker.py](src/worker.py) | Priority worker loop (`stream:run` → `XAUTOCLAIM` → `stream:submissions`), fenced commit |
| [src/sandbox.py](src/sandbox.py) | `python3` / `cpp20` / `nodejs` execution (Docker `--network=none` or `local`), MinIO disk cache |
| [src/testcase_gen.py](src/testcase_gen.py) | Sandboxed input generation, reference output solving, `.tar.gz` upload to MinIO |
| [frontend/src](frontend/src) | React 18 + Vite + Monaco Editor UI (`Problems`, `Solve`, `Submissions`, `Profile`, `Admin`) |
| [scripts](scripts) | `seed_problems.py` (6 starter problems) and end-to-end checks (`test_flow.py`, `test_run.py`) |

---

## How to Run

### Prerequisites
- **Docker & Docker Compose** (runs Postgres 16, Dual Redis, MinIO, and isolated code sandboxes)
- **Python 3.11+**
- **Node.js 18+** (for the React frontend)
- *(Optional for Docker sandbox mode)* Pull runner images: `python:3.12-slim`, `gcc:13`, `node:20-slim` — or set `SANDBOX_MODE=local` for local subprocess execution during development.

### 1. Start Stateful Infrastructure
```bash
docker compose up -d
```
This starts **PostgreSQL** (`:5433`, automatically applying [migrations/001_init.sql](migrations/001_init.sql)), **Redis Queue** (`:6379`), **Redis Cache** (`:6380`), and **MinIO** (`:9000`, console `:9001`).

### 2. Install Python Dependencies
Install the dependencies listed in [pyproject.toml](pyproject.toml). Default connection settings already match [docker-compose.yml](docker-compose.yml) (see [.env.example](.env.example) for overrides such as `DATABASE_URL`, `REDIS_URL`, `REDIS_CACHE_URL`, `S3_*`, `JWT_SECRET`, and `SANDBOX_MODE`).

**Windows (PowerShell):**
```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install fastapi "uvicorn[standard]" asyncpg redis pydantic pydantic-settings boto3 python-dotenv httpx
```

**Linux / macOS:**
```bash
python3 -m venv .venv
.venv/bin/python -m pip install fastapi "uvicorn[standard]" asyncpg redis pydantic pydantic-settings boto3 python-dotenv httpx
```

### 3. Seed Starter Problems & Testcases
Generates and uploads testcases for all 6 starter problems (`two-sum`, `valid-parentheses`, `maximum-subarray`, `longest-increasing-subsequence`, `coin-change`, `shortest-path`) into MinIO and Postgres:

```powershell
# PowerShell
.\.venv\Scripts\python.exe scripts\seed_problems.py
```
```bash
# Linux / macOS
.venv/bin/python scripts/seed_problems.py
```

### 4. Start the Backend Services (3 terminals)

**Windows (PowerShell):**
```powershell
# Terminal 1 — FastAPI API (:8000)
$env:PYTHONPATH="src"; .\.venv\Scripts\uvicorn.exe api:app --port 8000

# Terminal 2 — Outbox Relay
$env:PYTHONPATH="src"; .\.venv\Scripts\python.exe src\relay.py

# Terminal 3 — Judge Worker (omit SANDBOX_MODE="local" to use Docker isolation)
$env:PYTHONPATH="src"; $env:SANDBOX_MODE="local"; .\.venv\Scripts\python.exe src\worker.py
```

**Linux / macOS:**
```bash
# Terminal 1 — FastAPI API (:8000)
PYTHONPATH=src .venv/bin/uvicorn api:app --port 8000

# Terminal 2 — Outbox Relay
PYTHONPATH=src .venv/bin/python src/relay.py

# Terminal 3 — Judge Worker (omit SANDBOX_MODE=local to use Docker isolation)
PYTHONPATH=src SANDBOX_MODE=local .venv/bin/python src/worker.py
```

### 5. Run the Frontend
Either run the Vite dev server (proxies API requests to `127.0.0.1:8000`):
```bash
cd frontend
npm install
npm run dev
# Open http://localhost:5173
```
Or build `frontend/dist/` and serve directly from FastAPI at `http://127.0.0.1:8000`:
```bash
cd frontend
npm install
npm run build
```

### 6. Verify End-to-End Flows (Optional)
With the API, relay, and worker running:
```powershell
.\.venv\Scripts\python.exe scripts\test_flow.py
.\.venv\Scripts\python.exe scripts\test_run.py
```
