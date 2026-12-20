# Online Judge — Complete System Design Document (HLD & LLD)

> **Summary**: A consistency-first (CP-leaning) Online Judge built with **FastAPI**, **PostgreSQL 16**, **Dual Redis Instances** (`:6379` Queue/Locks with `noeviction` + `:6380` LRU Verdict Cache), **MinIO/S3**, **Docker/Local Sandboxed Execution**, and a **Vite + React 18 + Monaco Editor** frontend.

---

## 1. High-Level Design (HLD)

### 1.1 Architectural Principles

1. **PostgreSQL as Single Source of Truth (CP Guarantees)**:
   - Submission creation, idempotency records, transactional outbox events, L2 verdict cache, and user aggregates (`user_daily_activity`, `user_problem_status`) commit atomically in ACID transactions.
   - Database constraints guard invariants even if Redis restarts or evicts keys (`uniq_active_submission_per_user`, `attempt_version` fencing token).
2. **2-Write Submission Lifecycle**:
   - **Write #1 (`POST /submissions`)**: Single ACID transaction inserts `idempotency_keys`, `submissions` (`QUEUED`), `submission_sources`, and `outbox_events` (`PENDING`)—or writes `COMPLETED` immediately on an L1/L2 `verdict_cache` hit.
   - **Live Progress**: Zero Postgres writes while judging; workers stream `COMPILING`, `TEST i/N`, and per-case results over **Redis Pub/Sub → SSE**.
   - **Write #2 (`commit_verdict`)**: Single fenced ACID transaction updates `submissions` (`COMPLETED`), `user_daily_activity`, `user_problem_status`, and `verdict_cache`.
3. **Dual Redis Topology (Eviction Isolation)** ([docker-compose.yml](../docker-compose.yml)):
   - **`redis` (`:6379`, `--appendonly yes --maxmemory-policy noeviction`)**: Distributed locks (`active_sub`, `run_lock`), L1 idempotency (`idem`), durable Streams (`stream:submissions`, `stream:run`), and Pub/Sub (`sub:{id}`, `run:{id}`). Never silently evicts queued jobs or active locks.
   - **`redis-cache` (`:6380`, `--maxmemory 256mb --maxmemory-policy allkeys-lru`)**: L1 hot verdict cache (`verdict:...`) and `/run` cache (`run_cache:...`). Cold `verdict:...` entries fall back to Postgres `verdict_cache` (L2), while `run_cache:...` entries stay hot until evicted by `allkeys-lru`.
4. **Read-Through Cache Warming Rule**:
   - Whenever Postgres handles something Redis should have known, it repopulates Redis immediately:
     - L2 `idempotency_keys` hit → warms `idem:{user_id}:{key}` in `:6379` (`ex=86400`).
     - L2 `verdict_cache` hit → warms `verdict:{prob}:{ver}:{lang}:{hash}` in `:6380` (`ex=86400`).
     - `uniq_active_submission_per_user` violation → refreshes `active_sub:{user_id}` in `:6379` (`ex=30`) so follow-up spam stops at Redis.
5. **Ephemeral Fast-Lane for `/run`**:
   - Zero Postgres writes; `POST /run` checks `redis-cache` (`run_cache:{hash}`) first and on miss pushes directly to `stream:run` (polled ahead of `stream:submissions`), executes custom/sample inputs + the author's reference solution (`problem_solutions`), caches the result in `redis-cache` (`allkeys-lru`), and publishes results to Redis (`run:{run_id}` + `run_res:{run_id}`).

### 1.2 System Topology

![System Topology](diagrams/01-hld-topology.svg)

```mermaid
flowchart TD
    Browser["React + Monaco UI (Vite :5173 / Static :8000)"]

    subgraph API_Layer["Stateless API Tier"]
        API["FastAPI Server (src/api.py)"]
        Auth["HS256 JWT + scrypt (src/auth.py)"]
        SubSvc["Submission Service (src/submissions.py)"]
        TCGen["Testcase Generator (src/testcase_gen.py)"]
    end

    subgraph Data_Stores["Stateful Infrastructure"]
        PG[("PostgreSQL 16 (:5433)")]
        RedisQ[("Redis Queue & Locks (:6379, noeviction)")]
        RedisC[("Redis Cache (:6380, allkeys-lru)")]
        MinIO[("MinIO / S3 (:9000, oj-testcases)")]
    end

    subgraph Async_Workers["Background Workers"]
        Relay["Outbox Relay (src/relay.py)"]
        Worker["Judge Worker + XAUTOCLAIM Reaper (src/worker.py)"]
        Sandbox["Docker / Local Sandbox (src/sandbox.py)"]
        DiskCache[("Worker Disk Cache (/oj_testcases)")]
    end

    Browser -->|"HTTP / SSE"| API
    API --> Auth
    API --> SubSvc
    API --> TCGen

    SubSvc -->|"1. L1 Idempotency + Active Lock"| RedisQ
    SubSvc -->|"2. L1 Verdict Cache"| RedisC
    SubSvc -->|"3. ACID Tx (Write #1 + Outbox)"| PG

    API -->|"XADD stream:run + run_lock"| RedisQ
    API <-->|"Pub/Sub SSE (sub:id / run:id)"| RedisQ
    TCGen -->|"Upload .tar.gz bundles"| MinIO

    Relay -->|"Poll PENDING (SKIP LOCKED)"| PG
    Relay -->|"XADD stream:submissions"| RedisQ

    Worker -->|"Priority XREADGROUP (stream:run -> stream:submissions)"| RedisQ
    Worker -->|"XAUTOCLAIM (>60s idle)"| RedisQ
    Worker -->|"Claim (attempt_version += 1) & Fenced Commit"| PG
    Worker -->|"Warm L1 Verdict Cache"| RedisC
    Worker -->|"Publish live stage & final verdict"| RedisQ
    Worker --> Sandbox
    Sandbox -->|"Cache-aside tarball fetch"| DiskCache
    DiskCache -->|"Download on miss"| MinIO
```

### 1.3 End-to-End Sequence Diagrams

#### Submission Lifecycle (`POST /submissions` → Outbox → Worker → SSE)

![Submission Lifecycle Sequence](diagrams/02-seq-submissions.svg)

```mermaid
sequenceDiagram
    actor U as User (React)
    participant A as FastAPI + submissions.py
    participant RQ as Redis (:6379)
    participant RC as Redis Cache (:6380)
    participant DB as PostgreSQL
    participant R as Outbox Relay
    participant W as Judge Worker
    participant S as Sandbox + MinIO

    U->>A: POST /submissions (Bearer JWT, Idempotency-Key)
    A->>RQ: GET idem:{user}:{key}
    alt L1 Idempotency Hit
        RQ-->>A: submission_id (0 DB queries)
        A-->>U: 202 {submission_id, replayed: true}
    else L1 Miss
        A->>RQ: SET active_sub:{user} 1 NX EX 120
        alt Already Locked
            RQ-->>A: null
            A-->>U: 429 "Active submission already in progress"
        else Lock Acquired
            A->>DB: BEGIN Tx: claim idempotency_keys
            A->>RC: GET verdict:{prob}:{ver}:{lang}:{hash}
            opt L1 Miss -> L2 Fallback
                A->>DB: SELECT verdict_cache
                A->>RC: SET verdict:... EX 86400
            end
            alt Verdict Cache Hit
                A->>DB: INSERT COMPLETED + update_user_aggregates + COMMIT
                A->>RQ: DELETE active_sub:{user}, SET idem:... EX 86400
                A-->>U: 202 {submission_id}
            else Cache Miss
                A->>DB: INSERT submissions(QUEUED) + source + outbox_events + COMMIT
                A->>RQ: SET idem:... EX 86400
                A-->>U: 202 {submission_id}
            end
        end
    end

    U->>A: GET /submissions/{id}/stream (SSE)
    A->>RQ: SUBSCRIBE sub:{id} (before DB check to prevent race)
    A->>DB: SELECT status FROM submissions
    opt Already COMPLETED
        A-->>U: data: {COMPLETED} & close
    end

    loop Relay Tick (100ms idle)
        R->>DB: SELECT PENDING outbox_events FOR UPDATE SKIP LOCKED
        R->>RQ: XADD stream:submissions
        R->>DB: UPDATE outbox_events SET status='SENT'
    end

    W->>RQ: XREADGROUP stream:submissions (or XAUTOCLAIM >60s)
    W->>DB: claim_job (status='RUNNING', attempt_version += 1)
    W->>S: get_testcases (disk cache / MinIO) + run tests
    loop Per Test Case
        S->>RQ: PUBLISH sub:{id} {stage: "TEST i/N", cases: [...]}
        RQ-->>U: SSE event
    end
    W->>DB: commit_verdict (WHERE id=$1 AND attempt_version=$2) + aggregates + verdict_cache
    W->>RC: SET verdict:... EX 86400
    W->>RQ: PUBLISH sub:{id} {COMPLETED}, DEL active_sub:{user}, XACK
    RQ-->>U: SSE final verdict & close
```

#### Dry-Run Fast-Lane (`POST /run`)

![Dry-Run Fast-Lane Sequence](diagrams/03-seq-run.svg)

```mermaid
sequenceDiagram
    actor U as User (React)
    participant A as FastAPI (api.py)
    participant RQ as Redis (:6379)
    participant DB as PostgreSQL
    participant W as Judge Worker
    participant S as Sandbox

    U->>A: POST /run {problem_id, language, source_code, custom_cases}
    A->>RQ: SET run_lock:{user} 1 NX EX 30
    A->>DB: SELECT limits, sample_cases, problem_solutions (read-only)
    A->>RQ: XADD stream:run {run_id, cases, ref_solution}
    A-->>U: 202 {run_id}
    U->>A: GET /run/{run_id}/stream (SSE)
    A->>RQ: SUBSCRIBE run:{run_id} + GET run_res:{run_id}

    W->>RQ: Priority XREADGROUP stream:run
    W->>S: Run user code on custom_cases
    alt No CE & Missing expected output
        W->>S: Run author's ref_solution to compute expected outputs
    end
    W->>S: Compare stdout vs expected -> AC / WA per case
    W->>RQ: SET run_res:{run_id} EX 60, PUBLISH run:{run_id}, DEL run_lock:{user}, XACK
    RQ-->>U: SSE {verdict, results: [{case, input, stdout, expected, runtime_ms}]}
```

---

## 2. Low-Level Design (LLD)

### 2.1 Database Schema & ER Diagram ([001_init.sql](../migrations/001_init.sql))

![Database ER Diagram](diagrams/04-er-diagram.svg)

```mermaid
erDiagram
    users ||--o{ submissions : submits
    users ||--o{ idempotency_keys : owns
    users ||--o{ user_daily_activity : logs
    users ||--o{ user_problem_status : tracks

    problems ||--o{ problem_solutions : has_reference
    problems ||--|| problem_testcases : points_to_s3
    problems ||--o{ submissions : receives
    problems ||--o{ user_problem_status : summarized_in
    problems ||--o{ verdict_cache : caches

    submissions ||--|| submission_sources : stores_code
    submissions ||--o{ idempotency_keys : referenced_by

    users {
        uuid id PK
        text username UK
        text email UK
        text password_hash
        text role
        timestamptz created_at
    }
    problems {
        uuid id PK
        text slug UK
        text title
        text statement_md
        text difficulty
        int time_limit_ms
        int memory_limit_mb
        int testcase_version
        text status
        timestamptz created_at
    }
    problem_solutions {
        uuid problem_id PK,FK
        text language PK
        text source_code
    }
    problem_testcases {
        uuid problem_id PK,FK
        int version PK
        jsonb sample_cases
        text inputs_s3_key
        text outputs_s3_key
        int total_cases
        text sha256
        timestamptz created_at
    }
    submissions {
        uuid id PK
        uuid user_id FK
        uuid problem_id FK
        text language
        text status
        text verdict
        int passed_tests
        int total_tests
        int runtime_ms
        int memory_kb
        text error_detail
        int attempt_version
        text canonical_hash
        jsonb case_results
        timestamptz created_at
        timestamptz completed_at
    }
    submission_sources {
        uuid submission_id PK,FK
        text source_code
    }
    idempotency_keys {
        uuid user_id PK,FK
        text key PK
        text request_hash
        text state
        uuid submission_id FK
        timestamptz created_at
        timestamptz expires_at
    }
    outbox_events {
        bigserial id PK
        text event_type
        jsonb payload
        text status
        timestamptz created_at
        timestamptz processed_at
    }
    user_daily_activity {
        uuid user_id PK,FK
        date activity_date PK
        int submission_count
        int accepted_count
    }
    user_problem_status {
        uuid user_id PK,FK
        uuid problem_id PK,FK
        text status
        int best_runtime_ms
        timestamptz updated_at
    }
    verdict_cache {
        uuid problem_id PK,FK
        int testcase_version PK
        text language PK
        text canonical_hash PK
        text verdict
        int passed_tests
        int total_tests
        int runtime_ms
        int memory_kb
        text error_detail
        jsonb case_results
    }
```

#### Indexes & Constraints
- **`uniq_active_submission_per_user`**: `CREATE UNIQUE INDEX uniq_active_submission_per_user ON submissions (user_id) WHERE status IN ('QUEUED', 'RUNNING');` — DB-level guard ensuring max 1 active submission per user even if Redis lock expires or restarts.
- **`idx_submissions_user_created`**: `ON submissions (user_id, created_at DESC)` — fast pagination for `GET /submissions` and `GET /users/{username}`.
- **`idx_outbox_pending`**: `ON outbox_events (id) WHERE status = 'PENDING'` — keeps relay polls `O(pending)`.
- **Vertical Partitioning**: `submission_sources` separates up to 64 KB source strings from `submissions` list queries; `problem_testcases` stores **1 row per `(problem_id, version)`** pointing to MinIO `.tar.gz` bundles + inline `sample_cases JSONB`.

---

### 2.2 Submission State Machine & Fencing

![Submission State Machine](diagrams/05-state-machine.svg)

```mermaid
stateDiagram-v2
    [*] --> QUEUED: "POST /submissions (Write #1)"
    [*] --> COMPLETED: "L1/L2 verdict_cache hit (Write #1)"
    QUEUED --> RUNNING: "claim_job (attempt_version += 1)"
    RUNNING --> RUNNING: "XAUTOCLAIM reaper (>60s idle, attempt_version += 1)"
    RUNNING --> COMPLETED: "commit_verdict (WHERE id=$1 AND attempt_version=$2)"
    COMPLETED --> [*]
```

- **Fencing Rule**: `commit_verdict` updates `submissions` only when `WHERE id = $1 AND attempt_version = $2 AND status IN ('QUEUED', 'RUNNING') RETURNING id`. A dead/stalled worker waking up after `XAUTOCLAIM` matches `0` rows (`RETURNING id` is `None`) and skips aggregate/cache writes.

---

### 2.3 Module & Component Dependency Diagram

![Module Dependencies](diagrams/06-module-dependencies.svg)

```mermaid
flowchart LR
    subgraph Frontend["React Frontend (frontend/src)"]
        App["App.jsx (Hash Router, Auth, SSE)"]
        ProblemsPg["ProblemsPage.jsx"]
        SolvePg["SolvePage.jsx (Monaco + Markdown)"]
        SubsPg["SubmissionsPage.jsx (DMOJ Feed)"]
        ProfPg["ProfilePage.jsx (Ring + Heatmap)"]
        AdminPg["AdminPage.jsx"]
        ApiJS["api.js (streamSSE, VERDICT_META)"]
        Toast["Toast.jsx"]
    end

    subgraph Backend["Python Backend (src)"]
        API["api.py (FastAPI Routes + Lifespan)"]
        Auth["auth.py (JWT + Role Guards)"]
        Sub["submissions.py (L1/L2 + Tx + Aggregates)"]
        TCGen["testcase_gen.py (Gen + Ref Solve + S3)"]
        Relay["relay.py (SKIP LOCKED -> XADD)"]
        Worker["worker.py (Priority XREADGROUP + XAUTOCLAIM)"]
        Sandbox["sandbox.py (Docker / Local + MinIO Cache)"]
    end

    App --> ProblemsPg & SolvePg & SubsPg & ProfPg & AdminPg & Toast & ApiJS
    App -->|"HTTP / SSE"| API
    API --> Auth & Sub & TCGen
    TCGen --> Sandbox
    Worker --> Sub & Sandbox
    Relay -->|"stream:submissions"| Worker
```

---

### 2.4 Redis Keyspace & Commands Reference

| Key / Channel | Instance | Type | TTL | Commands Used | Purpose |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `idem:{user_id}:{key}` | `redis` (`:6379`) | `STRING` (JSON) | `86400s` | `GET`, `SET ... EX 86400` | L1 idempotency (`{"request_hash","submission_id"}`) |
| `active_sub:{user_id}` | `redis` (`:6379`) | `STRING` | `120s` / `30s` | `SET ... NX EX 120`, `SET ... EX 30`, `DEL` | In-flight submit lock; deleted by worker or non-429 error |
| `run_lock:{user_id}` | `redis` (`:6379`) | `STRING` | `30s` | `SET ... NX EX 30`, `DEL` | In-flight `/run` lock; deleted by worker or API error |
| `run_res:{run_id}` | `redis` (`:6379`) | `STRING` (JSON) | `60s` | `SET ... EX 60`, `GET` | `/run` result fallback if SSE connects after completion |
| `stream:submissions` | `redis` (`:6379`) | `STREAM` | Durable | `XGROUP CREATE`, `XADD`, `XREADGROUP`, `XAUTOCLAIM`, `XACK` | Durable submission job queue (`judge-workers`) |
| `stream:run` | `redis` (`:6379`) | `STREAM` | Durable | `XGROUP CREATE`, `XADD`, `XREADGROUP`, `XACK` | Priority fast-lane `/run` queue |
| `sub:{submission_id}` | `redis` (`:6379`) | `PUBSUB` | Ephemeral | `PUBLISH`, `SUBSCRIBE`, `UNSUBSCRIBE` | Live `COMPILING`, `TEST i/N`, `cases`, `COMPLETED` |
| `run:{run_id}` | `redis` (`:6379`) | `PUBSUB` | Ephemeral | `PUBLISH`, `SUBSCRIBE`, `UNSUBSCRIBE` | Live `/run` stages & final result |
| `verdict:{prob}:{ver}:{lang}:{h}` | `redis-cache` (`:6380`) | `STRING` (JSON) | `86400s` (LRU) | `GET`, `SET ... EX 86400` | L1 hot verdict cache |
| `run_cache:{h}` | `redis-cache` (`:6380`) | `STRING` (JSON) | No TTL (`allkeys-lru`) | `GET`, `SET` | L1 dry-run result cache (`problem_id`, `language`, `source_code`, limits, `cases`, `ref_solution`) |

---

### 2.5 Exact Query & Command Flows (Every Path)

#### Flow 1: Authentication ([src/auth.py](../src/auth.py), [src/api.py](../src/api.py))
- **Password hashing (`_hash_pw`)**: `hashlib.scrypt(pw, salt=os.urandom(16), n=16384, r=8, p=1)` stored as `"{salt_hex}:{dk_hex}"`; verified via `hmac.compare_digest`.
- **JWT (`create_token`, `decode_token`)**: HS256 (`{"alg":"HS256","typ":"JWT"}` + `{"sub": user_id, "role": role, "exp": now + 86400}`) signed with `JWT_SECRET`.
- **`POST /auth/register`**: Requires `email` (`422` if missing) → `INSERT INTO users (username, email, password_hash) ... RETURNING id` (`409` on `UniqueViolationError`) → returns `{user_id, username, role: "USER", access_token, token_type}`.
- **`POST /auth/login`**: `SELECT id, username, role, password_hash FROM users WHERE username=$1` (`401` if invalid) → returns `{user_id, username, role, access_token, token_type}`.
- **Route guards**: `current_user` (Bearer JWT or dev `X-User-Id` when `ALLOW_DEV_USER_HEADER=1`), `optional_user` (`None` if unauthenticated), `require_admin` (`401` if no token, `403` if `role != "ADMIN"`).

#### Flow 2: `POST /submissions` — Every DB & Redis Step ([src/submissions.py](../src/submissions.py))
1. **Hash (`make_hash`)**: `sha256(f"{problem_id}:{language}:{source_code}")`.
2. **L1 Idempotency (`_check_l1_idem`)**:
   - `redis.get(f"idem:{user_id}:{key}")` on `:6379`.
   - If hit and `request_hash != req_hash` → `422`.
   - If hit and matches → immediately returns `(submission_id, True)` (**0 Postgres queries**).
3. **Active Lock (Redis)**:
   - `redis.set(f"active_sub:{user_id}", "1", nx=True, ex=120)` on `:6379`.
   - If `False` → immediately raises `429 "Active submission already in progress"` (**0 Postgres queries**).
4. **Single ACID Postgres Transaction (`async with conn.transaction():`)**:
   - **Step 4a — L2 Idempotency Claim**:
     ```sql
     INSERT INTO idempotency_keys (user_id, key, request_hash, state, expires_at)
     VALUES ($1,$2,$3,'IN_PROGRESS',now()+interval '24 hours')
     ON CONFLICT (user_id,key) DO NOTHING RETURNING key
     ```
     - If `claimed is None`: locks existing row with `SELECT request_hash, state, submission_id FROM idempotency_keys WHERE user_id=$1 AND key=$2 FOR UPDATE`.
       - Mismatched `request_hash` → `422` (and `except HTTPException` deletes `active_sub:{user_id}`).
       - `state != 'COMPLETED'` or null `submission_id` → `409` (deletes `active_sub:{user_id}`).
       - Otherwise → deletes `active_sub:{user_id}`, **warms** `redis.set(f"idem:{user_id}:{key}", ..., ex=86400)`, returns `(submission_id, True)`.
   - **Step 4b — Problem Version Check**:
     `SELECT testcase_version FROM problems WHERE id=$1` → `404` if missing.
   - **Step 4c — 2-Layer Verdict Cache (`_get_cached_verdict`)**:
     - **L1 (`redis_cache`, `:6380`)**: `GET verdict:{problem_id}:{ver}:{lang}:{req_hash}`.
     - **L2 (Postgres, only on L1 miss)**: `SELECT verdict, passed_tests, total_tests, runtime_ms, memory_kb, error_detail, case_results FROM verdict_cache WHERE problem_id=$1 AND testcase_version=$2 AND language=$3 AND canonical_hash=$4`. If found, **warms** `redis_cache.set(..., ex=86400)`.
   - **Step 4d — Branch on Cache Hit vs. Miss**:
     - **On Cache Hit (`cache_hit = True`)**:
       - `INSERT INTO submissions (..., status='COMPLETED', verdict, passed_tests, total_tests, runtime_ms, memory_kb, error_detail, case_results, canonical_hash, completed_at) ... RETURNING id`
       - `update_user_aggregates`:
         - `INSERT INTO user_daily_activity ... ON CONFLICT DO UPDATE SET submission_count += 1, accepted_count += EXCLUDED.accepted_count`
         - `INSERT INTO user_problem_status ... ON CONFLICT DO UPDATE SET status = sticky 'SOLVED', best_runtime_ms = COALESCE(LEAST(...))`
     - **On Cache Miss**:
       - `INSERT INTO submissions (user_id, problem_id, language, status, canonical_hash) VALUES (..., 'QUEUED', ...) RETURNING id`
         - If `UniqueViolationError` on `uniq_active_submission_per_user`: **refreshes** `redis.set(f"active_sub:{user_id}", "1", ex=30)` and raises `429` (the `except HTTPException` block skips `redis.delete` when `status_code == 429`).
       - `INSERT INTO outbox_events (event_type, payload) VALUES ('SUBMISSION_CREATED', '{"submission_id": ..., "testcase_version": ...}')`
   - **Step 4e — Persist Source & Complete Idempotency**:
     - `INSERT INTO submission_sources (submission_id, source_code) VALUES ($1, $2)`
     - `UPDATE idempotency_keys SET state='COMPLETED', submission_id=$3 WHERE user_id=$1 AND key=$2`
5. **Post-Commit Cleanup & Caching**:
   - On `HTTPException` (`!= 429`) → `redis.delete(f"active_sub:{user_id}")` and re-raise.
   - On `asyncpg.PostgresError` → transaction rolled back, `redis.delete(f"active_sub:{user_id}")`, raises `503 "Could not submit right now, please try again"`.
   - On success: if `cache_hit`, `redis.delete(f"active_sub:{user_id}")`; always sets `redis.set(f"idem:{user_id}:{key}", ..., ex=86400)`.

#### Flow 3: Outbox Relay ([src/relay.py](../src/relay.py))
1. `ensure_group`: `XGROUP CREATE stream:submissions judge-workers 0 MKSTREAM` (ignores `BUSYGROUP`).
2. `relay_once`: Inside `async with conn.transaction():`:
   - `SELECT id, payload FROM outbox_events WHERE status='PENDING' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 20`
   - For each row: `await redis.xadd("stream:submissions", {"submission_id": ..., "testcase_version": ...})`
   - `UPDATE outbox_events SET status='SENT', processed_at=now() WHERE id=ANY($1::bigint[])`
3. Loop sleeps `0.1s` when `0` rows are returned.

#### Flow 4: Judge Worker, Reaper, MinIO Cache & Sandbox ([src/worker.py](../src/worker.py), [src/sandbox.py](../src/sandbox.py))
1. **Worker Startup (`run_worker`)**:
   - Ensures `judge-workers` consumer group exists on both `stream:submissions` and `stream:run`.
   - Consumer ID: `f"worker-{os.getpid()}"`.
2. **Polling Priority Loop**:
   - **First**: `redis.xreadgroup(GROUP, consumer, {"stream:run": ">"}, count=1)` → `handle_run`.
   - **Second (Reaper)**: `redis.xautoclaim("stream:submissions", GROUP, consumer, min_idle_time=60_000, start_id="0-0", count=1)` → `handle_message` for any job un-ACKed for >60s.
   - **Third**: `redis.xreadgroup(GROUP, consumer, {"stream:submissions": ">"}, count=1, block=500)` → `handle_message`.
3. **`handle_message`**:
   - **Claim (`claim_job`)**:
     ```sql
     UPDATE submissions s SET status='RUNNING', attempt_version=s.attempt_version+1
     FROM problems p, submission_sources src, problem_testcases pt
     WHERE s.id=$1 AND s.status IN ('QUEUED','RUNNING') AND p.id=s.problem_id
       AND src.submission_id=s.id AND pt.problem_id=p.id AND pt.version=p.testcase_version
     RETURNING ...
     ```
     If `None` (already `COMPLETED` or missing), immediately `XACK`s and returns.
   - **Fetch Testcases (`get_testcases` via `asyncio.to_thread`)**:
     - Checks `{TESTCASE_CACHE_DIR}/{problem_id}/v{version}/.ready`.
     - On miss: downloads `inputs_s3_key` & `outputs_s3_key` from MinIO `oj-testcases`, extracts into staging dir (`tarfile.extractall(..., filter="data")`), writes `.ready`, and atomically renames.
   - **Execute (`judge_submission`)**:
     - Writes source file into temp `workdir`.
     - If compiled (`cpp20`): `PUBLISH sub:{id} {"status":"RUNNING","stage":"COMPILING"}`, runs `g++ -O2 -std=c++20` with `read_only=False`; failure returns `CE`.
     - Loops `1..total`:
       - `PUBLISH sub:{id} {"status":"RUNNING","stage":"TEST i/total","cases":case_results}`
       - Runs `run_in_sandbox` (`docker run --rm -i --network=none --pids-limit=32 --memory={m}m --memory-swap={m}m --cpus=1 -v {workdir}:/work:ro`, or `sys.executable` in `SANDBOX_MODE=local`).
       - Checks `oom_killed` (`returncode == 137` → `MLE`), `timed_out` (`time_limit_ms/1000 + 0.5s` → `TLE`), `exit_code != 0` (`RE`), `_normalize(stdout) != _normalize(expected)` (`WA` with 200-char Input/Expected/Got preview). Stops on first failure.
       - `MAX_OUTPUT_BYTES = 16 MB` stdout cap prevents print-loop OOM.
   - **Fenced Commit (`commit_verdict`)**:
     - Inside Postgres transaction: `UPDATE submissions SET status='COMPLETED', ..., case_results=$9::jsonb WHERE id=$1 AND attempt_version=$2 AND status IN ('QUEUED','RUNNING') RETURNING id`.
     - If updated: calls `update_user_aggregates`, inserts into `verdict_cache ... ON CONFLICT DO NOTHING` (if `verdict != 'IE'`), warms `redis_cache.set(f"verdict:...", ex=86400)`, and `PUBLISH sub:{id} {"status":"COMPLETED", ...}`.
   - **Cleanup**: `redis.delete(f"active_sub:{job['user_id']}")` and `redis.xack(STREAM, GROUP, msg_id)`.

#### Flow 5: SSE Streams ([src/api.py](../src/api.py))
- **`GET /submissions/{submission_id}/stream`**:
  1. Verifies submission exists (`404` otherwise).
  2. Opens Pub/Sub and **`SUBSCRIBE sub:{submission_id}` BEFORE reading Postgres status** (prevents missing a `COMPLETED` publish between DB check and subscribe).
  3. Queries `submissions` (`status, verdict, ..., case_results`): if already `COMPLETED`, yields `data: {...}\n\n` and returns immediately.
  4. Otherwise loops `pubsub.listen()`, forwarding messages until `status == "COMPLETED"`, always calling `unsubscribe` + `aclose` in `finally:`.
- **`GET /run/{run_id}/stream`**:
  1. **`SUBSCRIBE run:{run_id}` BEFORE checking `redis.get(f"run_res:{run_id}")`**.
  2. If `run_res:{run_id}` exists, yields immediately and returns; otherwise forwards Pub/Sub messages until `status == "COMPLETED"`.

#### Flow 6: `POST /run` Fast-Lane ([src/api.py](../src/api.py), [src/worker.py](../src/worker.py), [src/sandbox.py](../src/sandbox.py))
1. `redis.set(f"run_lock:{user_id}", "1", nx=True, ex=30)` (`429` if locked).
2. Read-only Postgres `SELECT` joins `problems`, `problem_testcases` (`sample_cases`), and `LATERAL (SELECT language, source_code FROM problem_solutions WHERE problem_id=p.id ORDER BY (language = $2) DESC LIMIT 1)`.
3. Builds `cases` from `body.custom_cases` → `body.custom_input` → `sample_cases`, computes `run_cache:{sha256}` over `(problem_id, language, source_code, time_limit_ms, memory_limit_mb, cases, ref_solution)`, and generates `run_id = uuid4()`.
4. **On `redis_cache` hit**: writes `run_res:{run_id}` (`ex=60`), releases `run_lock:{user_id}`, and returns `{"run_id": run_id, "cached": True}` (0 worker/sandbox work).
5. **On `redis_cache` miss**: pushes `XADD stream:run {"payload": json.dumps(job)}` (`DEL run_lock:{user_id}` on error) and returns `{"run_id": run_id, "cached": False}`.
6. Worker (`handle_run` → `judge_run`):
   - `_run_cases` executes user code across all cases (publishing `COMPILING` / `TEST i/N` to `run:{run_id}`).
   - On `CE`: returns `CE` immediately.
   - Otherwise, if `ref_solution` exists and any case lacks `expected`, runs `_run_cases` on `ref_solution` (`redis=None`) to fill `expected`.
   - Compares `_normalize(stdout)` vs `_normalize(expected)` → `AC` / `WA` per case, attaches `input[:2000]`.
   - If `verdict != 'IE'`, writes `redis_cache.set(cache_key, payload)` (no TTL; `allkeys-lru` evicts cold keys at 256 MB).
   - `redis.set(f"run_res:{run_id}", payload, ex=60)`, `redis.publish(f"run:{run_id}", payload)`, `redis.delete(f"run_lock:{user_id}")`, `redis.xack("stream:run", GROUP, msg_id)`.

#### Flow 7: Read Endpoints ([src/api.py](../src/api.py))
- **`GET /problems`**: Joins `problems` (`PUBLISHED`) + `user_problem_status` (for `optional_user`) + `LATERAL` aggregate on `submissions` (`total_subs`, `ac_subs`) with optional `difficulty` filter and pagination (`limit`, `page`).
- **`GET /problems/{slug}`**: Joins `problems` (`PUBLISHED`) + `problem_testcases` (`sample_cases`).
- **`GET /submissions`**: User's `submissions` ordered by `created_at DESC LIMIT 20 OFFSET ...` (optional `problem_id`).
- **`GET /submissions/feed`**: Global DMOJ feed joining `submissions`, `users`, `problems`.
- **`GET /submissions/{submission_id}`**: Joins `submissions`, `users`, `problems`, `submission_sources` (`case_results` + `source_code`).
- **`GET /submissions/{submission_id}/testcase`**: Joins `submissions`, `problems`, `problem_testcases` (`verdict`, `error_detail`, `sample_cases`).
- **`GET /users/{username}`**: Queries `users`, `user_problem_status` (`solved_count`), `problems + user_problem_status` (`difficulty_stats` per difficulty), `user_daily_activity` (last 365 days), and last 10 `submissions`.

#### Flow 8: Admin Authoring, Testcase Generator & Seeding ([src/api.py](../src/api.py), [src/testcase_gen.py](../src/testcase_gen.py), [scripts/seed_problems.py](../scripts/seed_problems.py))
- **`POST /admin/problems`**: Transactionally inserts `problems` (`DRAFT`) + `problem_solutions` (`409` on duplicate slug).
- **`PATCH /admin/problems/{slug}`**: `COALESCE` partial updates (`title`, `statement_md`, `difficulty`, `time_limit_ms`, `memory_limit_mb`, `status` `DRAFT|PUBLISHED`).
- **`POST /admin/problems/{slug}/testcases`**: Calls `upload_and_register_cases`.
- **`POST /admin/problems/{slug}/generate-testcases`**:
  1. Fetches problem limits + reference solution (`python3` preferred).
  2. `generate_inputs`: wraps `generator_code` with `random.seed(seed)` and runs `[generate(i) for i in range(count)]` inside `run_in_sandbox` (`422` on failure/invalid JSON).
  3. `solve_outputs`: compiles (if needed) and runs `ref_solution` across `sample_inputs + gen_inputs` in sandbox.
  4. `upload_and_register_cases`: packs `inputs.tar.gz` & `outputs.tar.gz`, computes `sha256`, uploads to MinIO (`asyncio.to_thread`), then in a Postgres transaction bumps `problems.testcase_version` and inserts `problem_testcases`.
- **`scripts/seed_problems.py`**: Iterates over `problems/*/` (`meta.json`, `solution.py`, `gen.py`), upserts `problems` (`PUBLISHED`) + `problem_solutions`, generates + solves + uploads 12 test cases per problem (`two-sum`, `valid-parentheses`, `maximum-subarray`, `longest-increasing-subsequence`, `coin-change`, `shortest-path`).

#### Flow 9: Frontend Architecture (`frontend/src/`)
- **Theme**: True-black obsidian (`#000000` canvas, `#080808` code/insets, `#0e0e0e`/`#0f0f0f` cards, neutral `zinc`/`neutral` text) + `Inter` / `JetBrains Mono`.
- **Router & State ([App.jsx](../frontend/src/App.jsx))**: Hash router (`#/problems`, `#/problems/:slug`, `#/submissions`, `#/profile/:user`, `#/admin`) using `useRef` to avoid stale closures on `hashchange` or login/logout transitions. Persists JWT, `username`, `role`, and per-`(slug, lang)` drafts in `localStorage`. Displays `Toast` + inline wait banner on `429`.
- **Pages**: [ProblemsPage.jsx](../frontend/src/pages/ProblemsPage.jsx), [SolvePage.jsx](../frontend/src/pages/SolvePage.jsx) (`@monaco-editor/react` `oj-black` theme + `react-markdown` + `streamSSE`), [SubmissionsPage.jsx](../frontend/src/pages/SubmissionsPage.jsx), [ProfilePage.jsx](../frontend/src/pages/ProfilePage.jsx) (SVG ring + difficulty bars + UTC-aligned 26-week heatmap), [AdminPage.jsx](../frontend/src/pages/AdminPage.jsx).

---

## 3. Running Locally

```powershell
# 1. Start PostgreSQL (:5433), Redis Queue (:6379), Redis Cache (:6380), and MinIO (:9000/:9001)
docker compose up -d

# 2. Seed the 6 starter problems & generated testcases
.\.venv\Scripts\python.exe scripts\seed_problems.py

# 3. Start FastAPI API (:8000)
$env:PYTHONPATH="src"; .\.venv\Scripts\uvicorn.exe api:app --port 8000

# 4. Start Outbox Relay
$env:PYTHONPATH="src"; .\.venv\Scripts\python.exe src\relay.py

# 5. Start Judge Worker (use SANDBOX_MODE="local" or omit for Docker isolation)
$env:PYTHONPATH="src"; $env:SANDBOX_MODE="local"; .\.venv\Scripts\python.exe src\worker.py

# 6. Optional: Vite React dev server (:5173) or open http://127.0.0.1:8000 directly
Set-Location d:\online_judge\frontend; npm run dev
```
