"""Exercise the real Web Push encryption and signature, with no sockets or persistent keys."""

import asyncio
import base64
import json
import logging
import secrets
import threading
from unittest.mock import Mock

import http_ece
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from py_vapid import Vapid

from agent import rest_push as push

pytestmark = pytest.mark.unit
OWNER = "a" * 64
OTHER = "b" * 64
FIRST = "a1234567890_-abc"
SECOND = "b" * 80
SUBJECT = "mailto:push@example.org"
NOW = 1_800_000_000


def _b64(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def _public(key) -> str:
    return _b64(key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint))


@pytest.fixture(autouse=True)
def transport(monkeypatch):
    connection = Mock()
    connection.return_value.getresponse.return_value.status = 307
    connection.return_value.getresponse.return_value.headers = {"Location": "https://example.org/"}
    monkeypatch.setattr(push, "HTTPSConnection", connection)
    return connection


@pytest.fixture
def clock(monkeypatch):
    clock = Mock(return_value=NOW)
    monkeypatch.setattr(push, "time", clock)
    monkeypatch.setattr(push, "monotonic", clock)
    return clock


@pytest.fixture
def config(monkeypatch):
    key = ec.generate_private_key(ec.SECP256R1())
    monkeypatch.setenv("SHAPE_VAPID_PUBLIC_KEY", _public(key))
    monkeypatch.setenv("SHAPE_VAPID_PRIVATE_KEY", _b64(key.private_numbers().private_value.to_bytes(32)))
    monkeypatch.setenv("SHAPE_VAPID_SUBJECT", SUBJECT)
    return _public(key)


@pytest.fixture
async def server(config, clock):
    server = push.RestPush.from_env()
    assert server is not None and server.public_key == config
    yield server
    await server.close()
    assert not server._tasks and not server._pending and not server._recent


@pytest.fixture
def receiver():
    return ec.generate_private_key(ec.SECP256R1()), secrets.token_bytes(16)


@pytest.fixture
def sub(receiver):
    key, auth = receiver
    return {
        "endpoint": "https://fcm.googleapis.com/fcm/send/token:opaque",
        "expirationTime": None,
        "keys": {"auth": _b64(auth), "p256dh": _public(key)},
    }


@pytest.mark.parametrize("status", [404, 410])
async def test_retired_endpoint_requires_resubscription(server, sub, clock, transport, status):
    transport.return_value.getresponse.return_value.status = status
    server.schedule(OWNER, sub, FIRST, 1, lambda: True)
    clock.return_value += 1
    await asyncio.gather(*server._tasks)
    with pytest.raises(push.ExpiredSubscription):
        server.schedule(OWNER, sub, SECOND, 1, lambda: True)
    assert sub["endpoint"] not in repr(server._expired)
    server.schedule(OWNER, {**sub, "endpoint": sub["endpoint"] + "b"}, SECOND, 1, lambda: True)
    server.cancel(OWNER)
    clock.return_value += 3601
    server.schedule(OWNER, sub, SECOND, 1, lambda: True)
    server.cancel(OWNER)


@pytest.mark.parametrize("name", ["PUBLIC_KEY", "PRIVATE_KEY", "SUBJECT"])
def test_missing_env_disables(config, monkeypatch, name):
    monkeypatch.delenv(f"SHAPE_VAPID_{name}")
    assert push.RestPush.from_env() is None


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("PRIVATE_KEY", r"C:\keys\secret.pem"),
        ("PRIVATE_KEY", "../key.pem"),
        ("PRIVATE_KEY", _b64(bytes(32))),
        ("PRIVATE_KEY", _b64(b"\xff" * 32)),
        ("PUBLIC_KEY", _b64(b"\x04" + bytes(64))),
        ("SUBJECT", "https://admin@example.org"),
        ("SUBJECT", "mailto:push@example.org\n"),
        ("SUBJECT", "invalid"),
    ],
)
def test_malformed_config_disables(config, monkeypatch, name, value):
    monkeypatch.setenv(f"SHAPE_VAPID_{name}", value)
    assert push.RestPush.from_env() is None


def test_key_pair_must_match(config, monkeypatch, sub):
    monkeypatch.setenv("SHAPE_VAPID_PUBLIC_KEY", sub["keys"]["p256dh"])
    assert push.RestPush.from_env() is None


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://web.push.apple.com/Q12345",
        "https://updates.push.services.mozilla.com/wpush/v2/a_b-12",
        "https://fcm.googleapis.com/fcm/send/abc:123",
        "https://fcm.googleapis.com/wp/abc:123",
    ],
)
async def test_replace_and_decrypt(server, sub, receiver, clock, transport, endpoint):
    first = Mock(return_value=True)
    server.schedule(OWNER, sub, FIRST, 1, first)
    sub["endpoint"] = endpoint
    threads = []

    def valid():
        threads.append(threading.get_ident())
        return True

    server.schedule(OWNER, sub, SECOND, 900, valid)
    server.cancel(OWNER, FIRST)
    sub["endpoint"] = "https://example.org/"
    sub["keys"].clear()
    clock.return_value += 900
    await asyncio.gather(*server._tasks, return_exceptions=True)
    assert not server._pending
    first.assert_not_called()
    assert len(threads) == 2 and all(thread != threading.get_ident() for thread in threads)
    host, path = endpoint.removeprefix("https://").split("/", 1)
    transport.assert_called_once_with(host, timeout=5)
    connection = transport.return_value
    connection.request.assert_called_once()
    connection.close.assert_called_once()
    method, target, data, headers = connection.request.call_args.args
    assert (method, target) == ("POST", "/" + path)
    assert headers["TTL"] == "20" and headers["Content-Encoding"] == "aes128gcm"
    auth = headers["Authorization"]
    assert auth.endswith(",k=" + server.public_key) and Vapid.verify(auth)
    claims = json.loads(base64.urlsafe_b64decode(auth.split(".")[1] + "=="))
    assert claims == {"sub": SUBJECT, "aud": "https://" + host, "exp": NOW + 1200}
    key, secret = receiver
    payload = http_ece.decrypt(data, private_key=key, auth_secret=secret)
    assert json.loads(payload) == {"type": "shape-rest", "id": SECOND, "expiresAt": (NOW + 920) * 1000}


@pytest.mark.parametrize(
    "endpoint",
    [
        None,
        "http://web.push.apple.com/token",
        "https://127.0.0.1/token",
        "https://web.push.apple.com.evil.example/token",
        "https://a.push.apple.com/token",
        "https://user:pw@web.push.apple.com/token",
        "https://web.push.apple.com@evil.example/token",
        "https://web.push.apple.com:443/token",
        "https://web.push.apple.com/token?redirect=evil",
        "https://web.push.apple.com/token#fragment",
        "https://web.push.apple.com/%2e%2e",
        "https://web.push.apple.com/token\n",
        "https://web.push.apple.com/",
        "https://web.push.apple.com/" + "a" * 2048,
        "https://fcm.googleapis.com/other/token",
        "https://updates.push.services.mozilla.com/wpush/v2/../token",
    ],
)
async def test_reject_endpoint(server, sub, endpoint):
    with pytest.raises(ValueError):
        server.schedule(OWNER, dict(sub, endpoint=endpoint), FIRST, 1, lambda: True)
    assert not server._tasks


async def test_invalid_replacement_keeps_existing_timer(server, sub):
    server.schedule(OWNER, sub, FIRST, 1, lambda: True)
    for info in [
        None,
        {},
        dict(sub, extra="unexpected"),
        dict(sub, expirationTime=NOW * 1000),
        dict(sub, keys=None),
        dict(sub, keys={}),
        dict(sub, keys=dict(sub["keys"], auth=123)),
        dict(sub, keys=dict(sub["keys"], auth="A" * 21 + "B")),
        dict(sub, keys=dict(sub["keys"], auth="+" * 22)),
        dict(sub, keys=dict(sub["keys"], auth="a" * 23)),
        dict(sub, keys=dict(sub["keys"], p256dh=_b64(b"\x04" + bytes(64)))),
        dict(sub, keys=dict(sub["keys"], p256dh="short")),
    ]:
        with pytest.raises(ValueError):
            server.schedule(OWNER, info, SECOND, 1, lambda: True)
    for timer_id in [None, 1, "a" * 15, "b" * 81, FIRST + "\n", FIRST + "."]:
        with pytest.raises(ValueError):
            server.schedule(OWNER, sub, timer_id, 1, lambda: True)
    for delay in [True, 1.0, 0, -1, 901, "1"]:
        with pytest.raises(ValueError):
            server.schedule(OWNER, sub, SECOND, delay, lambda: True)
    with pytest.raises(ValueError):
        server.schedule("raw token", sub, SECOND, 1, lambda: True)
    assert server._pending[OWNER].timer_id == FIRST


async def test_owner_and_limits(server, sub, monkeypatch, clock):
    monkeypatch.setattr(push, "_MAX_PENDING", 1)
    monkeypatch.setattr(push, "_PER_OWNER", 2)
    monkeypatch.setattr(push, "_PER_MINUTE", 3)
    server.schedule(OWNER, sub, FIRST, 1, lambda: True)
    with pytest.raises(OverflowError):
        server.schedule(OTHER, sub, FIRST, 1, lambda: True)
    server.schedule(OWNER, sub, SECOND, 1, lambda: True)
    server.cancel(OTHER, SECOND)
    assert OWNER in server._pending
    server.cancel(OWNER, SECOND)
    server.cancel(OWNER, SECOND)
    with pytest.raises(OverflowError):
        server.schedule(OWNER, sub, FIRST, 1, lambda: True)
    server.schedule(OTHER, sub, FIRST, 1, lambda: True)
    with pytest.raises(OverflowError):
        server.schedule(OTHER, sub, SECOND, 1, lambda: True)
    clock.return_value += 60
    server.schedule(OTHER, sub, SECOND, 1, lambda: True)
    await server.close()
    await server.close()
    with pytest.raises(OverflowError):
        server.schedule(OTHER, sub, SECOND, 1, lambda: True)


@pytest.mark.parametrize("stage", ["before", "session", "tls", "revoked"])
async def test_expiry_or_revocation(server, sub, clock, transport, stage):
    def expire():
        clock.return_value += 20

    def valid():
        if stage == "session":
            expire()
        return stage != "revoked"

    if stage == "tls":
        transport.return_value.connect.side_effect = expire
    check = Mock(side_effect=valid)
    server.schedule(OWNER, sub, FIRST, 1, check)
    clock.return_value += 21 if stage == "before" else 1
    await asyncio.gather(*server._tasks)
    assert check.call_count == (0 if stage == "before" else 1)
    assert not server._pending
    transport.return_value.request.assert_not_called()


async def test_revoke_during_connect_cannot_transmit(server, sub, clock, transport):
    valid = Mock(return_value=True)

    def revoke():
        valid.return_value = False

    transport.return_value.connect.side_effect = revoke
    server.schedule(OWNER, sub, FIRST, 1, valid)
    clock.return_value += 1
    await asyncio.gather(*server._tasks)
    assert valid.call_count == 2
    transport.return_value.request.assert_not_called()
    transport.return_value.close.assert_called_once()
    assert not server._pending


async def test_delete_arriving_first_blocks_only_that_timer_and_session(server, sub, clock, transport):
    server.cancel(OWNER, FIRST)
    assert server.schedule(OWNER, sub, SECOND, 120, lambda: True)
    assert server.schedule(OTHER, sub, FIRST, 120, lambda: True)
    assert not server.schedule(OWNER, sub, FIRST, 60, lambda: True)
    assert server._pending[OWNER].timer_id == SECOND
    assert server._pending[OTHER].timer_id == FIRST
    clock.return_value += 46
    assert server.schedule(OWNER, sub, FIRST, 60, lambda: True)
    await server.close()
    transport.assert_not_called()


async def test_cancel_while_waiting_for_delivery_slot(server, sub, clock, transport):
    server._slots = asyncio.Semaphore(0)
    check = Mock(return_value=True)
    server.schedule(OWNER, sub, FIRST, 1, check)
    clock.return_value += 1
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    server.cancel(OWNER)
    server._slots.release()
    await server.close()
    check.assert_not_called()
    transport.assert_not_called()


@pytest.mark.parametrize("shutdown", [False, True])
async def test_stop_while_checking_session(server, sub, clock, transport, shutdown):
    loop = asyncio.get_running_loop()
    started = asyncio.Event()
    release = threading.Event()

    def blocked():
        loop.call_soon_threadsafe(started.set)
        return release.wait(5)

    server.schedule(OWNER, sub, FIRST, 1, blocked)
    old = server._pending[OWNER].task
    clock.return_value += 1
    try:
        await asyncio.wait_for(started.wait(), 5)
        if shutdown:
            closing = asyncio.create_task(server.close())
            await asyncio.sleep(0)
            assert not closing.done() and not server._pending
        else:
            server.schedule(OWNER, sub, FIRST, 900, lambda: True)
    finally:
        release.set()
    await old
    if shutdown:
        await closing
    else:
        assert server._pending[OWNER].task is not old
        await server.close()
    transport.assert_not_called()


@pytest.mark.parametrize("stage", ["session", "post"])
async def test_failures_are_silent_and_not_retried(server, sub, clock, transport, caplog, capsys, stage):
    caplog.set_level(logging.DEBUG)
    error = RuntimeError(sub["endpoint"] + sub["keys"]["auth"])
    check = Mock(return_value=True, side_effect=error if stage == "session" else None)
    transport.return_value.request.side_effect = error
    server.schedule(OWNER, sub, FIRST, 1, check)
    clock.return_value += 1
    await asyncio.gather(*server._tasks)
    assert not server._pending
    assert check.call_count == (2 if stage == "post" else 1)
    assert transport.return_value.request.call_count == (1 if stage == "post" else 0)
    assert not caplog.records
    assert capsys.readouterr() == ("", "")
