"""Bulk-seed problems/* using their gen.py + solution.py via the testcase generator."""
import asyncio
import json
import os
import sys
from pathlib import Path
import asyncpg

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
os.environ.setdefault("SANDBOX_MODE", "local")

from testcase_gen import generate_inputs, solve_outputs, upload_and_register_cases  # noqa: E402

DB_URL = os.getenv("DATABASE_URL", "postgresql://oj:oj_dev_password@localhost:5433/oj")


async def seed_all() -> None:
    pool = await asyncpg.create_pool(DB_URL, min_size=1, max_size=4)
    try:
        for pdir in sorted((ROOT / "problems").iterdir()):
            if not pdir.is_dir():
                continue
            meta = json.loads((pdir / "meta.json").read_text(encoding="utf-8"))
            sol_code = (pdir / "solution.py").read_text(encoding="utf-8")
            gen_code = (pdir / "gen.py").read_text(encoding="utf-8")

            pid = await pool.fetchval(
                """
                INSERT INTO problems (slug, title, statement_md, difficulty, time_limit_ms, memory_limit_mb, status)
                VALUES ($1, $2, $3, $4, $5, $6, 'PUBLISHED')
                ON CONFLICT (slug) DO UPDATE SET
                    title=EXCLUDED.title,
                    statement_md=EXCLUDED.statement_md,
                    difficulty=EXCLUDED.difficulty,
                    time_limit_ms=EXCLUDED.time_limit_ms,
                    memory_limit_mb=EXCLUDED.memory_limit_mb,
                    status='PUBLISHED'
                RETURNING id
                """,
                meta["slug"], meta["title"], meta["statement_md"],
                meta["difficulty"], meta["time_limit_ms"], meta["memory_limit_mb"],
            )
            await pool.execute(
                """
                INSERT INTO problem_solutions (problem_id, language, source_code)
                VALUES ($1, 'python3', $2)
                ON CONFLICT (problem_id, language) DO UPDATE SET source_code=EXCLUDED.source_code
                """,
                pid, sol_code,
            )

            gen_inputs = await generate_inputs(gen_code, meta.get("gen_count", 10), seed=42)
            samples = meta.get("sample_inputs", [])
            all_inputs = list(samples) + gen_inputs
            outputs = await solve_outputs("python3", sol_code, all_inputs, meta["time_limit_ms"], meta["memory_limit_mb"])
            cases = [
                {"input": inp, "output": out, "is_sample": idx < len(samples)}
                for idx, (inp, out) in enumerate(zip(all_inputs, outputs))
            ]
            res = await upload_and_register_cases(pool, pid, cases)
            print(f"[seeded] {meta['slug']}: {res['total_cases']} cases (v{res['version']})")
    finally:
        await pool.close()


if __name__ == "__main__":
    asyncio.run(seed_all())
