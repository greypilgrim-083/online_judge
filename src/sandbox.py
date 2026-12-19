import asyncio
import io
import json
import os
import shutil
import sys
import tarfile
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
import boto3
import redis.asyncio as aioredis

MAX_OUTPUT_BYTES = 16 * 1024 * 1024  # 16 MB cap to prevent OOM on print loops

RUNNERS = {
    "python3": {
        "file": "main.py",
        "image": "python:3.12-slim",
        "compile": None,
        "run": ["python3", "main.py"],
    },
    "cpp20": {
        "file": "main.cpp",
        "image": "gcc:13",
        "compile": ["g++", "-O2", "-std=c++20", "main.cpp", "-o", "main"],
        "run": ["./main"],
    },
    "nodejs": {
        "file": "main.js",
        "image": "node:20-slim",
        "compile": None,
        "run": ["node", "main.js"],
    },
}


@dataclass
class ExecResult:
    stdout: str
    stderr: str
    exit_code: int
    runtime_ms: int
    timed_out: bool = False
    oom_killed: bool = False


def _normalize(text: str) -> str:
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").splitlines()]
    while lines and lines[-1] == "":
        lines.pop()
    return "\n".join(lines)


def _s3_client():
    return boto3.client(
        "s3",
        endpoint_url=os.getenv("S3_ENDPOINT", "http://localhost:9000"),
        aws_access_key_id=os.getenv("S3_ACCESS_KEY", "oj_minio"),
        aws_secret_access_key=os.getenv("S3_SECRET_KEY", "oj_minio_password"),
    )


def get_testcases(problem_id: str, version: int, inputs_key: str, outputs_key: str) -> list[tuple[Path, Path]]:
    """Fetch & extract S3 testcase tarballs into local disk cache (once per version)."""
    cache_root = Path(os.getenv("TESTCASE_CACHE_DIR", Path(tempfile.gettempdir()) / "oj_testcases"))
    ver_dir = cache_root / str(problem_id) / f"v{version}"
    in_dir, out_dir = ver_dir / "in", ver_dir / "out"
    ready = ver_dir / ".ready"

    if not ready.exists():
        tmp_dir = ver_dir.with_name(f"v{version}_tmp_{os.getpid()}")
        shutil.rmtree(tmp_dir, ignore_errors=True)
        (tmp_dir / "in").mkdir(parents=True, exist_ok=True)
        (tmp_dir / "out").mkdir(parents=True, exist_ok=True)

        s3 = _s3_client()
        bucket = os.getenv("S3_BUCKET", "oj-testcases")
        for key, dest in [(inputs_key, tmp_dir / "in"), (outputs_key, tmp_dir / "out")]:
            blob = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
            with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tar:
                tar.extractall(dest, filter="data")

        (tmp_dir / ".ready").touch()
        shutil.rmtree(ver_dir, ignore_errors=True)
        tmp_dir.rename(ver_dir)

    inputs = sorted(p for p in in_dir.rglob("*") if p.is_file())
    outputs = sorted(p for p in out_dir.rglob("*") if p.is_file())
    if len(inputs) != len(outputs) or not inputs:
        raise RuntimeError(f"Invalid testcase bundle for {problem_id} v{version}")
    return list(zip(inputs, outputs))


async def _exec_proc(
    cmd: list[str], cwd: Path, stdin_path: Path | None, time_limit_ms: int
) -> ExecResult:
    stdin_data = stdin_path.read_bytes() if stdin_path else b""
    start = time.monotonic()
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        cwd=str(cwd),
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        out_b, err_b = await asyncio.wait_for(
            proc.communicate(stdin_data), timeout=time_limit_ms / 1000.0 + 0.5
        )
        elapsed_ms = int((time.monotonic() - start) * 1000)
        return ExecResult(
            stdout=out_b[:MAX_OUTPUT_BYTES].decode("utf-8", errors="replace"),
            stderr=err_b[:65536].decode("utf-8", errors="replace"),
            exit_code=proc.returncode or 0,
            runtime_ms=elapsed_ms,
            oom_killed=(proc.returncode == 137),
        )
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        return ExecResult("", "Time Limit Exceeded", -1, time_limit_ms, timed_out=True)


async def run_in_sandbox(
    image: str,
    cmd: list[str],
    workdir: Path,
    stdin_path: Path | None,
    time_limit_ms: int,
    memory_limit_mb: int,
    read_only: bool = True,
) -> ExecResult:
    mode = os.getenv("SANDBOX_MODE", "docker")
    if mode == "local":
        local_cmd = [sys.executable, *cmd[1:]] if cmd[0] == "python3" else cmd
        return await _exec_proc(local_cmd, workdir, stdin_path, time_limit_ms)

    mount_opt = "ro" if read_only else "rw"
    docker_cmd = [
        "docker", "run", "--rm", "-i",
        "--network=none",
        "--pids-limit=32",
        f"--memory={memory_limit_mb}m",
        f"--memory-swap={memory_limit_mb}m",
        "--cpus=1",
        "-v", f"{workdir.resolve()}:/work:{mount_opt}",
        "-w", "/work",
        image,
        *cmd,
    ]
    return await _exec_proc(docker_cmd, workdir, stdin_path, time_limit_ms)


async def judge_submission(job: dict, redis: aioredis.Redis) -> dict:
    runner = RUNNERS[job["language"]]
    sub_id = str(job["id"])
    cases = await asyncio.to_thread(
        get_testcases, str(job["problem_id"]), job["testcase_version"], job["inputs_s3_key"], job["outputs_s3_key"]
    )
    total = len(cases)
    workdir = Path(tempfile.mkdtemp(prefix=f"oj_{sub_id}_"))

    try:
        (workdir / runner["file"]).write_text(job["source_code"], encoding="utf-8")

        if runner["compile"]:
            await redis.publish(f"sub:{sub_id}", json.dumps({"status": "RUNNING", "stage": "COMPILING"}))
            comp = await run_in_sandbox(runner["image"], runner["compile"], workdir, None, 10_000, 512, read_only=False)
            if comp.timed_out or comp.exit_code != 0:
                return {
                    "verdict": "CE", "passed_tests": 0, "total_tests": total,
                    "runtime_ms": comp.runtime_ms, "memory_kb": 0,
                    "error_detail": (comp.stderr or comp.stdout or "Compilation failed")[:1000],
                }

        max_rt = 0
        case_results = []
        for idx, (in_path, out_path) in enumerate(cases, start=1):
            await redis.publish(
                f"sub:{sub_id}",
                json.dumps({"status": "RUNNING", "stage": f"TEST {idx}/{total}", "cases": case_results}),
            )
            res = await run_in_sandbox(
                runner["image"], runner["run"], workdir, in_path, job["time_limit_ms"], job["memory_limit_mb"], read_only=True
            )
            max_rt = max(max_rt, res.runtime_ms)

            if res.oom_killed:
                case_results.append({"case": idx, "verdict": "MLE", "runtime_ms": res.runtime_ms})
                return {"verdict": "MLE", "passed_tests": idx - 1, "total_tests": total, "runtime_ms": max_rt, "memory_kb": 0, "error_detail": f"Memory limit exceeded on test {idx}", "case_results": case_results}
            if res.timed_out:
                case_results.append({"case": idx, "verdict": "TLE", "runtime_ms": res.runtime_ms})
                return {"verdict": "TLE", "passed_tests": idx - 1, "total_tests": total, "runtime_ms": max_rt, "memory_kb": 0, "error_detail": f"Time limit exceeded on test {idx}", "case_results": case_results}
            if res.exit_code != 0:
                case_results.append({"case": idx, "verdict": "RE", "runtime_ms": res.runtime_ms})
                return {"verdict": "RE", "passed_tests": idx - 1, "total_tests": total, "runtime_ms": max_rt, "memory_kb": 0, "error_detail": f"Runtime error on test {idx}: {res.stderr[:400]}", "case_results": case_results}

            expected = out_path.read_text(encoding="utf-8")
            if _normalize(res.stdout) != _normalize(expected):
                case_results.append({"case": idx, "verdict": "WA", "runtime_ms": res.runtime_ms})
                in_preview = in_path.read_text(encoding="utf-8")[:200]
                detail = f"Wrong Answer on test {idx}\nInput:\n{in_preview}\nExpected:\n{expected[:200]}\nGot:\n{res.stdout[:200]}"
                return {"verdict": "WA", "passed_tests": idx - 1, "total_tests": total, "runtime_ms": max_rt, "memory_kb": 0, "error_detail": detail, "case_results": case_results}

            case_results.append({"case": idx, "verdict": "AC", "runtime_ms": res.runtime_ms})

        return {"verdict": "AC", "passed_tests": total, "total_tests": total, "runtime_ms": max_rt, "memory_kb": 0, "error_detail": None, "case_results": case_results}
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


async def _run_cases(
    lang: str, code: str, cases: list[dict], tl: int, ml: int, redis: aioredis.Redis | None, run_id: str
) -> tuple[str | None, list[dict]]:
    runner = RUNNERS[lang]
    workdir = Path(tempfile.mkdtemp(prefix=f"oj_run_{run_id}_"))
    try:
        (workdir / runner["file"]).write_text(code, encoding="utf-8")
        if runner["compile"]:
            if redis:
                await redis.publish(f"run:{run_id}", json.dumps({"status": "RUNNING", "stage": "COMPILING"}))
            comp = await run_in_sandbox(runner["image"], runner["compile"], workdir, None, 10_000, 512, read_only=False)
            if comp.timed_out or comp.exit_code != 0:
                return (comp.stderr or comp.stdout or "Compilation failed")[:1000], []

        out = []
        for idx, case in enumerate(cases, start=1):
            if redis:
                await redis.publish(f"run:{run_id}", json.dumps({"status": "RUNNING", "stage": f"TEST {idx}/{len(cases)}"}))
            in_file = workdir / f"_in_{idx}.txt"
            in_file.write_text(case["input"], encoding="utf-8")
            res = await run_in_sandbox(runner["image"], runner["run"], workdir, in_file, tl, ml, read_only=True)
            verdict = "MLE" if res.oom_killed else "TLE" if res.timed_out else "RE" if res.exit_code != 0 else "OK"
            out.append({"case": idx, "verdict": verdict, "stdout": res.stdout[:2000], "stderr": res.stderr[:500], "runtime_ms": res.runtime_ms})
        return None, out
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


async def judge_run(job: dict, redis: aioredis.Redis) -> dict:
    """Execute /run against custom cases, comparing against author's reference solution."""
    run_id, cases = job["run_id"], job["cases"]
    ce_err, results = await _run_cases(job["language"], job["source_code"], cases, job["time_limit_ms"], job["memory_limit_mb"], redis, run_id)
    if ce_err is not None:
        return {"status": "COMPLETED", "verdict": "CE", "stdout": "", "stderr": ce_err, "results": []}

    ref = job.get("ref_solution")
    if ref and any("expected" not in c for c in cases):
        _, ref_res = await _run_cases(ref["language"], ref["source_code"], cases, job["time_limit_ms"], job["memory_limit_mb"], None, f"{run_id}_ref")
        for c, r in zip(cases, ref_res):
            if "expected" not in c and r["verdict"] == "OK":
                c["expected"] = r["stdout"]

    for c, r in zip(cases, results):
        r["input"] = c["input"][:2000]
        if r["verdict"] == "OK" and "expected" in c:
            r["expected"] = c["expected"][:2000]
            r["verdict"] = "AC" if _normalize(r["stdout"]) == _normalize(c["expected"]) else "WA"

    overall = next((r["verdict"] for r in results if r["verdict"] not in ("OK", "AC")), results[-1]["verdict"] if results else "OK")
    return {"status": "COMPLETED", "verdict": overall, "results": results}
