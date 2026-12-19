"""Testcase generation, reference-solution verification, and MinIO upload helpers."""
import asyncio
import hashlib
import io
import json
import os
import shutil
import tarfile
import tempfile
from pathlib import Path
from uuid import UUID
import asyncpg
import boto3
from fastapi import HTTPException
from sandbox import RUNNERS, run_in_sandbox


def pack_tar_gz(files: list[tuple[str, str]]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, content in files:
            raw = content.encode("utf-8")
            info = tarfile.TarInfo(name=name)
            info.size = len(raw)
            tar.addfile(info, io.BytesIO(raw))
    return buf.getvalue()


async def generate_inputs(generator_code: str, count: int, seed: int) -> list[str]:
    """Run a Python generator script in sandbox that prints JSON list or runs per case index."""
    workdir = Path(tempfile.mkdtemp(prefix="oj_gen_"))
    try:
        driver = (
            "import json, random\n"
            f"random.seed({seed})\n"
            + generator_code
            + f"\nprint(json.dumps([generate(i) for i in range({count})]))\n"
        )
        (workdir / "gen.py").write_text(driver, encoding="utf-8")
        res = await run_in_sandbox("python:3.12-slim", ["python3", "gen.py"], workdir, None, 10_000, 512, read_only=True)
        if res.timed_out or res.exit_code != 0:
            raise HTTPException(status_code=422, detail=f"Generator failed: {res.stderr[:500]}")
        cases = json.loads(res.stdout)
        if not isinstance(cases, list) or not all(isinstance(x, str) for x in cases):
            raise HTTPException(status_code=422, detail="generate(i) must return str for every index")
        return cases
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=422, detail=f"Generator did not emit valid JSON: {exc}") from exc
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


async def solve_outputs(language: str, source_code: str, inputs: list[str], time_limit_ms: int, memory_limit_mb: int) -> list[str]:
    """Run the author's reference solution in sandbox to produce authoritative outputs."""
    runner = RUNNERS[language]
    workdir = Path(tempfile.mkdtemp(prefix="oj_ref_"))
    try:
        (workdir / runner["file"]).write_text(source_code, encoding="utf-8")
        if runner["compile"]:
            comp = await run_in_sandbox(runner["image"], runner["compile"], workdir, None, 10_000, 512, read_only=False)
            if comp.timed_out or comp.exit_code != 0:
                raise HTTPException(status_code=422, detail=f"Reference solution CE: {(comp.stderr or comp.stdout)[:500]}")

        outputs = []
        for idx, inp in enumerate(inputs, 1):
            in_path = workdir / f"_gen_{idx}.in"
            in_path.write_text(inp, encoding="utf-8")
            res = await run_in_sandbox(runner["image"], runner["run"], workdir, in_path, max(time_limit_ms, 5000), memory_limit_mb, read_only=True)
            if res.timed_out or res.exit_code != 0:
                raise HTTPException(status_code=422, detail=f"Reference solution failed on case {idx}: {res.stderr[:300]}")
            outputs.append(res.stdout.replace("\r\n", "\n"))
        return outputs
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


async def upload_and_register_cases(
    pool: asyncpg.Pool, problem_id: UUID, cases: list[dict]
) -> dict:
    """Pack (input, output) pairs, upload tarballs to MinIO, bump version, and store in Postgres."""
    has_existing = await pool.fetchval("SELECT 1 FROM problem_testcases WHERE problem_id=$1 LIMIT 1", problem_id)
    cur_ver = await pool.fetchval("SELECT testcase_version FROM problems WHERE id=$1", problem_id)
    new_ver = cur_ver + 1 if has_existing else cur_ver

    in_tar = pack_tar_gz([(f"{i:03d}.in", c["input"]) for i, c in enumerate(cases, 1)])
    out_tar = pack_tar_gz([(f"{i:03d}.out", c["output"]) for i, c in enumerate(cases, 1)])
    sha = hashlib.sha256(in_tar + out_tar).hexdigest()
    in_key, out_key = f"problems/{problem_id}/v{new_ver}/inputs.tar.gz", f"problems/{problem_id}/v{new_ver}/outputs.tar.gz"
    bucket = os.getenv("S3_BUCKET", "oj-testcases")

    def _upload():
        s3 = boto3.client(
            "s3",
            endpoint_url=os.getenv("S3_ENDPOINT", "http://localhost:9000"),
            aws_access_key_id=os.getenv("S3_ACCESS_KEY", "oj_minio"),
            aws_secret_access_key=os.getenv("S3_SECRET_KEY", "oj_minio_password"),
        )
        if bucket not in [b["Name"] for b in s3.list_buckets().get("Buckets", [])]:
            s3.create_bucket(Bucket=bucket)
        s3.put_object(Bucket=bucket, Key=in_key, Body=in_tar)
        s3.put_object(Bucket=bucket, Key=out_key, Body=out_tar)

    await asyncio.to_thread(_upload)
    samples = [{"input": c["input"], "output": c["output"]} for c in cases if c.get("is_sample")]
    async with pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute("UPDATE problems SET testcase_version=$2 WHERE id=$1", problem_id, new_ver)
            await conn.execute(
                "INSERT INTO problem_testcases (problem_id, version, sample_cases, inputs_s3_key, outputs_s3_key, total_cases, sha256) VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7)",
                problem_id, new_ver, json.dumps(samples), in_key, out_key, len(cases), sha,
            )
    return {"problem_id": str(problem_id), "version": new_ver, "total_cases": len(cases), "sha256": sha}
