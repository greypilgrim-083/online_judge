import asyncio
import json
import os
import asyncpg
import redis.asyncio as aioredis
from redis.exceptions import ResponseError

STREAM = "stream:submissions"
GROUP = "judge-workers"


async def ensure_group(redis: aioredis.Redis) -> None:
    try:
        await redis.xgroup_create(STREAM, GROUP, id="0", mkstream=True)
    except ResponseError as exc:
        if "BUSYGROUP" not in str(exc):
            raise


async def relay_once(pool: asyncpg.Pool, redis: aioredis.Redis, batch_size: int = 20) -> int:
    async with pool.acquire() as conn:
        async with conn.transaction():
            rows = await conn.fetch(
                "SELECT id, payload FROM outbox_events WHERE status='PENDING' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT $1",
                batch_size,
            )
            if not rows:
                return 0

            ids = []
            for row in rows:
                data = json.loads(row["payload"]) if isinstance(row["payload"], str) else row["payload"]
                await redis.xadd(STREAM, {"submission_id": str(data["submission_id"]), "testcase_version": str(data["testcase_version"])})
                ids.append(row["id"])

            await conn.execute("UPDATE outbox_events SET status='SENT', processed_at=now() WHERE id=ANY($1::bigint[])", ids)
            return len(ids)


async def main() -> None:
    db_url = os.getenv("DATABASE_URL", "postgresql://oj:oj_dev_password@localhost:5433/oj")
    redis_url = os.getenv("REDIS_URL", "redis://localhost:6379/0")
    pool = await asyncpg.create_pool(db_url, min_size=1, max_size=5)
    redis = aioredis.from_url(redis_url, decode_responses=True)
    await ensure_group(redis)
    try:
        while True:
            if await relay_once(pool, redis) == 0:
                await asyncio.sleep(0.1)
    finally:
        await redis.aclose()
        await pool.close()


if __name__ == "__main__":
    asyncio.run(main())
