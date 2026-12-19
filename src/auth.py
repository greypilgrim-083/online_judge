import base64
import hashlib
import hmac
import json
import os
import time
from uuid import UUID
from fastapi import Header, HTTPException

JWT_SECRET = os.getenv("JWT_SECRET", "dev-secret-change-me").encode()


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def create_token(user_id: UUID, role: str = "USER", ttl_sec: int = 86400) -> str:
    hdr = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    pay = _b64(json.dumps({"sub": str(user_id), "role": role, "exp": int(time.time()) + ttl_sec}).encode())
    sig = _b64(hmac.new(JWT_SECRET, f"{hdr}.{pay}".encode(), hashlib.sha256).digest())
    return f"{hdr}.{pay}.{sig}"


def decode_token(token: str) -> dict:
    try:
        hdr, pay, sig = token.split(".")
        expected = _b64(hmac.new(JWT_SECRET, f"{hdr}.{pay}".encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(sig, expected):
            raise ValueError("bad signature")
        data = json.loads(_unb64(pay))
        if data.get("exp", 0) < time.time():
            raise ValueError("expired")
        return data
    except Exception as exc:
        raise HTTPException(status_code=401, detail="Invalid or expired token") from exc


async def current_user(
    authorization: str | None = Header(None),
    x_user_id: UUID | None = Header(None),
) -> UUID:
    if authorization and authorization.startswith("Bearer "):
        return UUID(decode_token(authorization[7:])["sub"])
    if os.getenv("ALLOW_DEV_USER_HEADER", "1") == "1" and x_user_id:
        return x_user_id
    raise HTTPException(status_code=401, detail="Missing Bearer token")


async def optional_user(
    authorization: str | None = Header(None),
    x_user_id: UUID | None = Header(None),
) -> UUID | None:
    if authorization and authorization.startswith("Bearer "):
        return UUID(decode_token(authorization[7:])["sub"])
    if os.getenv("ALLOW_DEV_USER_HEADER", "1") == "1" and x_user_id:
        return x_user_id
    return None


async def require_admin(authorization: str | None = Header(None)) -> UUID:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer token")
    claims = decode_token(authorization[7:])
    if claims.get("role") != "ADMIN":
        raise HTTPException(status_code=403, detail="Admin role required")
    return UUID(claims["sub"])
