"""Seed sample problem + MinIO testcases, then run end-to-end submission flow."""
import asyncio
import io
import json
import os
import tarfile
import uuid
import asyncpg
import boto3
import httpx

DB_URL = os.getenv("DATABASE_URL", "postgresql://oj:oj_dev_password@localhost:5433/oj")
S3_ENDPOINT = os.getenv("S3_ENDPOINT", "http://localhost:9000")
S3_BUCKET = os.getenv("S3_BUCKET", "oj-testcases")
API_BASE = os.getenv("API_BASE", "http://127.0.0.1:8000")

USER_ID = "00000000-0000-0000-0000-000000000001"
PROBLEM_ID = "00000000-0000-0000-0000-000000000101"

CASES = [
    ("1 2\n", "3\n"),
    ("10 25\n", "35\n"),
    ("-5 12\n", "7\n"),
]


def _make_tar_gz(files: list[tuple[str, str]]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, content in files:
            raw = content.encode("utf-8")
            info = tarfile.TarInfo(name=name)
            info.size = len(raw)
            tar.addfile(info, io.BytesIO(raw))
    return buf.getvalue()


async def seed() -> None:
    s3 = boto3.client(
        "s3",
        endpoint_url=S3_ENDPOINT,
        aws_access_key_id=os.getenv("S3_ACCESS_KEY", "oj_minio"),
        aws_secret_access_key=os.getenv("S3_SECRET_KEY", "oj_minio_password"),
    )
    existing = [b["Name"] for b in s3.list_buckets().get("Buckets", [])]
    if S3_BUCKET not in existing:
        s3.create_bucket(Bucket=S3_BUCKET)

    in_key = f"problems/{PROBLEM_ID}/v1/inputs.tar.gz"
    out_key = f"problems/{PROBLEM_ID}/v1/outputs.tar.gz"
    s3.put_object(Bucket=S3_BUCKET, Key=in_key, Body=_make_tar_gz([(f"{i}.in", c[0]) for i, c in enumerate(CASES, 1)]))
    s3.put_object(Bucket=S3_BUCKET, Key=out_key, Body=_make_tar_gz([(f"{i}.out", c[1]) for i, c in enumerate(CASES, 1)]))

    conn = await asyncpg.connect(DB_URL)
    try:
        await conn.execute(
            "INSERT INTO users (id, username, email, password_hash) VALUES ($1, 'alice', 'alice@example.com', 'hash') ON CONFLICT DO NOTHING",
            uuid.UUID(USER_ID),
        )
        await conn.execute(
            """
            INSERT INTO problems (id, slug, title, statement_md, difficulty, status)
            VALUES ($1, 'a-plus-b', 'A + B', 'Print a + b.', 'EASY', 'PUBLISHED')
            ON CONFLICT (id) DO NOTHING
            """,
            uuid.UUID(PROBLEM_ID),
        )
        samples = [{"input": CASES[0][0], "output": CASES[0][1]}]
        await conn.execute(
            """
            INSERT INTO problem_testcases (problem_id, version, sample_cases, inputs_s3_key, outputs_s3_key, total_cases)
            VALUES ($1, 1, $2::jsonb, $3, $4, $5)
            ON CONFLICT (problem_id, version) DO NOTHING
            """,
            uuid.UUID(PROBLEM_ID), json.dumps(samples), in_key, out_key, len(CASES),
        )
        await conn.execute(
            """
            INSERT INTO problem_solutions (problem_id, language, source_code)
            VALUES ($1, 'python3', 'a, b = map(int, input().split())\nprint(a + b)\n')
            ON CONFLICT (problem_id, language) DO NOTHING
            """,
            uuid.UUID(PROBLEM_ID),
        )
    finally:
        await conn.close()
    print("Seeded user, problem, and 3 MinIO testcases.")


def stream_sse(client: httpx.Client, sub_id: str) -> dict:
    last = {}
    with client.stream("GET", f"{API_BASE}/submissions/{sub_id}/stream", timeout=30.0) as r:
        r.raise_for_status()
        for line in r.iter_lines():
            if line.startswith("data: "):
                last = json.loads(line[6:])
                print("  [SSE]", last)
                if last.get("status") == "COMPLETED":
                    break
    return last


def test_flow() -> None:
    with httpx.Client() as client:
        # 1. AC submission + idempotency replay
        k1 = f"idem-{uuid.uuid4()}"
        ac_code = "a, b = map(int, input().split())\nprint(a + b)\n"
        r1 = client.post(
            f"{API_BASE}/submissions",
            headers={"X-User-Id": USER_ID, "Idempotency-Key": k1},
            json={"problem_id": PROBLEM_ID, "language": "python3", "source_code": ac_code},
        )
        r1.raise_for_status()
        sub1 = r1.json()["submission_id"]
        print("1. Submit AC:", r1.json())

        r1_dup = client.post(
            f"{API_BASE}/submissions",
            headers={"X-User-Id": USER_ID, "Idempotency-Key": k1},
            json={"problem_id": PROBLEM_ID, "language": "python3", "source_code": ac_code},
        )
        assert r1_dup.json()["replayed"] is True and r1_dup.json()["submission_id"] == sub1
        print("2. Idempotent replay OK:", r1_dup.json())

        final1 = stream_sse(client, sub1)
        assert final1["verdict"] == "AC" and final1["passed_tests"] == 3, final1

        # 2. Cache hit (same code, new idempotency key)
        r2 = client.post(
            f"{API_BASE}/submissions",
            headers={"X-User-Id": USER_ID, "Idempotency-Key": f"idem-{uuid.uuid4()}"},
            json={"problem_id": PROBLEM_ID, "language": "python3", "source_code": ac_code},
        )
        r2.raise_for_status()
        final2 = stream_sse(client, r2.json()["submission_id"])
        assert final2["verdict"] == "AC" and final2["passed_tests"] == 3, final2
        print("3. Verdict cache hit OK")

        # 3. WA submission (passes test 1? No, 1-2 != 3, fails test 1 -> 0/3)
        wa_code = "a, b = map(int, input().split())\nprint(a - b)\n"
        r3 = client.post(
            f"{API_BASE}/submissions",
            headers={"X-User-Id": USER_ID, "Idempotency-Key": f"idem-{uuid.uuid4()}"},
            json={"problem_id": PROBLEM_ID, "language": "python3", "source_code": wa_code},
        )
        r3.raise_for_status()
        sub3 = r3.json()["submission_id"]
        final3 = stream_sse(client, sub3)
        assert final3["verdict"] == "WA" and final3["passed_tests"] == 0, final3

        g3 = client.get(f"{API_BASE}/submissions/{sub3}").json()
        assert g3["verdict"] == "WA"
        print("4. WA + GET /submissions/{id} OK")

        # 4. TLE submission
        tle_code = "while True:\n    pass\n"
        r4 = client.post(
            f"{API_BASE}/submissions",
            headers={"X-User-Id": USER_ID, "Idempotency-Key": f"idem-{uuid.uuid4()}"},
            json={"problem_id": PROBLEM_ID, "language": "python3", "source_code": tle_code},
        )
        r4.raise_for_status()
        final4 = stream_sse(client, r4.json()["submission_id"])
        assert final4["verdict"] == "TLE", final4
        print("5. TLE OK\n\nALL E2E FLOW CHECKS PASSED!")


if __name__ == "__main__":
    asyncio.run(seed())
    test_flow()
