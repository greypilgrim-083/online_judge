CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username      TEXT UNIQUE NOT NULL,
    email         TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'USER',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE problems (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug             TEXT UNIQUE NOT NULL,
    title            TEXT NOT NULL,
    statement_md     TEXT NOT NULL,
    difficulty       TEXT NOT NULL,
    time_limit_ms    INT NOT NULL DEFAULT 2000,
    memory_limit_mb  INT NOT NULL DEFAULT 256,
    testcase_version INT NOT NULL DEFAULT 1,
    status           TEXT NOT NULL DEFAULT 'DRAFT',
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE problem_solutions (
    problem_id  UUID NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
    language    TEXT NOT NULL,
    source_code TEXT NOT NULL,
    PRIMARY KEY (problem_id, language)
);

CREATE TABLE problem_testcases (
    problem_id     UUID NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
    version        INT NOT NULL DEFAULT 1,
    sample_cases   JSONB NOT NULL DEFAULT '[]'::jsonb,
    inputs_s3_key  TEXT NOT NULL,
    outputs_s3_key TEXT NOT NULL,
    total_cases    INT NOT NULL,
    sha256         TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (problem_id, version)
);

CREATE TABLE submissions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id),
    problem_id      UUID NOT NULL REFERENCES problems(id),
    language        TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'QUEUED',
    verdict         TEXT,
    passed_tests    INT NOT NULL DEFAULT 0,
    total_tests     INT NOT NULL DEFAULT 0,
    runtime_ms      INT,
    memory_kb       INT,
    error_detail    TEXT,
    attempt_version INT NOT NULL DEFAULT 0,
    canonical_hash  TEXT NOT NULL,
    case_results    JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at    TIMESTAMPTZ
);

CREATE UNIQUE INDEX uniq_active_submission_per_user
    ON submissions (user_id)
    WHERE status IN ('QUEUED', 'RUNNING');

CREATE INDEX idx_submissions_user_created ON submissions (user_id, created_at DESC);

CREATE TABLE submission_sources (
    submission_id UUID PRIMARY KEY REFERENCES submissions(id) ON DELETE CASCADE,
    source_code   TEXT NOT NULL
);

CREATE TABLE idempotency_keys (
    user_id       UUID NOT NULL REFERENCES users(id),
    key           TEXT NOT NULL,
    request_hash  TEXT NOT NULL,
    state         TEXT NOT NULL,
    submission_id UUID REFERENCES submissions(id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at    TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (user_id, key)
);

CREATE TABLE outbox_events (
    id           BIGSERIAL PRIMARY KEY,
    event_type   TEXT NOT NULL,
    payload      JSONB NOT NULL,
    status       TEXT NOT NULL DEFAULT 'PENDING',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ
);

CREATE INDEX idx_outbox_pending ON outbox_events (id) WHERE status = 'PENDING';

CREATE TABLE user_daily_activity (
    user_id          UUID NOT NULL REFERENCES users(id),
    activity_date    DATE NOT NULL,
    submission_count INT NOT NULL DEFAULT 0,
    accepted_count   INT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, activity_date)
);

CREATE TABLE user_problem_status (
    user_id         UUID NOT NULL REFERENCES users(id),
    problem_id      UUID NOT NULL REFERENCES problems(id),
    status          TEXT NOT NULL,
    best_runtime_ms INT,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, problem_id)
);

CREATE TABLE verdict_cache (
    problem_id       UUID NOT NULL REFERENCES problems(id),
    testcase_version INT NOT NULL,
    language         TEXT NOT NULL,
    canonical_hash   TEXT NOT NULL,
    verdict          TEXT NOT NULL,
    passed_tests     INT NOT NULL,
    total_tests      INT NOT NULL,
    runtime_ms       INT NOT NULL,
    memory_kb        INT NOT NULL,
    error_detail     TEXT,
    case_results     JSONB,
    PRIMARY KEY (problem_id, testcase_version, language, canonical_hash)
);
