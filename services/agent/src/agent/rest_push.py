"""Optional one-shot rest notifications. One instance per ASGI event loop."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import re
import threading
from collections import deque
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass, field
from http.client import HTTPSConnection
from time import monotonic, time
from urllib.parse import urlsplit

from cryptography.hazmat.primitives.asymmetric import ec

_TTL = 20
_MAX_PENDING = 128
_PER_MINUTE = 240
_PER_OWNER = 12
_ENDPOINT = re.compile(
    r"https://(?:web\.push\.apple\.com/|fcm\.googleapis\.com/(?:fcm/send|wp)/"
    r"|updates\.push\.services\.mozilla\.com/wpush/v[12]/)[A-Za-z0-9_:-]+={0,2}"
)
_SUBJECT = re.compile(
    r"(?:mailto:[a-zA-Z0-9_.+-]{1,64}@|https://)"
    r"(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}"
)


class ExpiredSubscription(ValueError):
    """The push service rejected this endpoint. The client must ask to reconnect."""


def _decode(value: object, size: int) -> bytes:
    if (
        not isinstance(value, str)
        or len(value) != (size * 8 + 5) // 6
        or not re.fullmatch(r"[A-Za-z0-9_-]+", value)
    ):
        raise ValueError("invalid key")
    raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    if base64.urlsafe_b64encode(raw).rstrip(b"=").decode() != value:
        raise ValueError("invalid key")
    return raw


def _subscription(value: dict, due_ms: int) -> tuple[dict, int]:
    if not isinstance(value, dict) or not value.keys() <= {"endpoint", "keys", "expirationTime"}:
        raise ValueError("invalid subscription")
    endpoint, keys, expiry = value.get("endpoint"), value.get("keys"), value.get("expirationTime")
    if not isinstance(endpoint, str) or len(endpoint) > 2048 or not _ENDPOINT.fullmatch(endpoint):
        raise ValueError("invalid endpoint")
    if expiry is not None and (type(expiry) is not int or not due_ms < expiry <= 2**53 - 1):
        raise ValueError("invalid expiration")
    if not isinstance(keys, dict) or keys.keys() != {"auth", "p256dh"}:
        raise ValueError("invalid keys")
    _decode(keys["auth"], 16)
    ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), _decode(keys["p256dh"], 65))
    expires_ms = due_ms + _TTL * 1000
    return {"endpoint": endpoint, "keys": keys.copy()}, min(expires_ms, expiry or expires_ms)


@dataclass(eq=False)
class _Timer:
    timer_id: str
    due: float
    expires_ms: int
    cancelled: threading.Event = field(default_factory=threading.Event)
    task: asyncio.Task[None] = field(init=False)
    sending: bool = False

    def active(self) -> bool:
        return (
            not self.cancelled.is_set() and monotonic() < self.due + _TTL and time() * 1000 < self.expires_ms
        )


class RestPush:
    def __init__(self, public_key: str, private_key: ec.EllipticCurvePrivateKey, subject: str):
        self.public_key = public_key
        self._private_key = private_key
        self._subject = subject
        self._pending: dict[str, _Timer] = {}
        self._tasks: set[asyncio.Task[None]] = set()
        self._slots = asyncio.Semaphore(4)
        self._recent: deque[tuple[float, str]] = deque()
        self._cancelled: deque[tuple[float, str, str]] = deque(maxlen=2 * _PER_MINUTE)
        self._expired: deque[tuple[float, bytes]] = deque(maxlen=_MAX_PENDING)
        self._closed = False

    @classmethod
    def from_env(cls) -> RestPush | None:
        """Raw, unpadded base64url P-256 point and scalar. Never interpret a key as a filename."""
        public = os.getenv("SHAPE_VAPID_PUBLIC_KEY", "")
        private = os.getenv("SHAPE_VAPID_PRIVATE_KEY", "")
        subject = os.getenv("SHAPE_VAPID_SUBJECT", "")
        if not public or not private or len(subject) > 320 or not _SUBJECT.fullmatch(subject):
            return None
        try:
            key = ec.derive_private_key(int.from_bytes(_decode(private, 32)), ec.SECP256R1())
            if key.public_key() != ec.EllipticCurvePublicKey.from_encoded_point(
                ec.SECP256R1(), _decode(public, 65)
            ):
                return None
        except ValueError:
            return None
        return cls(public, key, subject)

    def schedule(
        self, owner: str, subscription: dict, timer_id: str, seconds: int, still_valid: Callable[[], bool]
    ) -> bool:
        if (
            not isinstance(owner, str)
            or not re.fullmatch(r"[0-9a-f]{64}", owner)
            or not isinstance(timer_id, str)
            or not re.fullmatch(r"[A-Za-z0-9_-]{16,80}", timer_id)
            or type(seconds) is not int
            or not 1 <= seconds <= 900
            or not callable(still_valid)
        ):
            raise ValueError("invalid timer")
        now = monotonic()
        # A browser may reload after sending POST. A later DELETE from the new
        # page can arrive first. Remember only opaque, session-scoped IDs.
        while self._cancelled and self._cancelled[0][0] <= now:
            self._cancelled.popleft()
        while self._recent and self._recent[0][0] <= now - 60:
            self._recent.popleft()
        if (
            self._closed
            or (owner not in self._pending and len(self._pending) >= _MAX_PENDING)
            or len(self._recent) >= _PER_MINUTE
            or sum(who == owner for _, who in self._recent) >= _PER_OWNER
        ):
            raise OverflowError("push unavailable")
        if any(who == owner and key == timer_id for _, who, key in self._cancelled):
            return False
        due_ms = int(time() * 1000) + seconds * 1000
        info, expires_ms = _subscription(subscription, due_ms)
        while self._expired and self._expired[0][0] <= now:
            self._expired.popleft()
        digest = hashlib.sha256(info["endpoint"].encode()).digest()
        if any(key == digest for _, key in self._expired):
            raise ExpiredSubscription()
        timer = _Timer(timer_id, now + seconds, expires_ms)
        self.cancel(owner)
        self._recent.append((now, owner))
        self._pending[owner] = timer
        timer.task = asyncio.create_task(self._run(owner, timer, info, still_valid))
        self._tasks.add(timer.task)
        timer.task.add_done_callback(self._tasks.discard)
        return True

    def cancel(self, owner: str, timer_id: str | None = None) -> None:
        if timer_id is not None and not self._closed:
            self._cancelled.append((monotonic() + 45, owner, timer_id))
        timer = self._pending.get(owner)
        if timer is not None and (timer_id is None or timer.timer_id == timer_id):
            del self._pending[owner]
            timer.cancelled.set()
            # A running thread must observe cancellation itself and finish before shutdown.
            if not timer.sending:
                timer.task.cancel()

    async def close(self) -> None:
        self._closed = True
        for owner in tuple(self._pending):
            self.cancel(owner)
        self._recent.clear()
        self._cancelled.clear()
        self._expired.clear()
        await asyncio.gather(*self._tasks, return_exceptions=True)

    async def _run(self, owner: str, timer: _Timer, info: dict, still_valid: Callable[[], bool]) -> None:
        try:
            await asyncio.sleep(timer.due - monotonic())
            async with self._slots:
                if timer.active():
                    timer.sending = True
                    status = await asyncio.to_thread(self._deliver, timer, info, still_valid)
                    if status in (404, 410) and not self._closed:
                        # Bound invalidation to this process. Retain no endpoint URL or credentials.
                        digest = hashlib.sha256(info["endpoint"].encode()).digest()
                        self._expired.append((monotonic() + 3600, digest))
        except Exception:
            # Even exception messages may contain endpoint capabilities or session data.
            return
        finally:
            if self._pending.get(owner) is timer:
                del self._pending[owner]

    def _deliver(self, timer: _Timer, info: dict, still_valid: Callable[[], bool]) -> int | None:
        from py_vapid import Vapid
        from pywebpush import WebPusher

        if not timer.active() or still_valid() is not True or not timer.active():
            return
        url = urlsplit(info["endpoint"])
        payload = {"type": "shape-rest", "id": timer.timer_id, "expiresAt": timer.expires_ms}
        body = WebPusher(info).encode(json.dumps(payload).encode(), "aes128gcm")["body"]
        headers = Vapid(self._private_key).sign(
            {"sub": self._subject, "aud": f"https://{url.netloc}", "exp": int(time()) + 300}
        )
        headers.update(
            {"Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", "TTL": str(_TTL)}
        )
        # One direct HTTPS POST. No redirect handling, retries, environment proxies or URL logging.
        with closing(HTTPSConnection(url.netloc, timeout=5)) as connection:
            if not timer.active():
                return
            connection.connect()
            if timer.active() and still_valid() is True and timer.active():
                connection.request("POST", url.path, body, headers)
                with closing(connection.getresponse()) as response:
                    return response.status
        return None
