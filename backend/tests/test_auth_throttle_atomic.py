"""The credential throttle cannot be outrun: check, verify and record are one step per
attempt (a reservation), and the counts survive a restart.

Run: cd backend && uv run pytest -q tests/test_auth_throttle_atomic.py
"""
from __future__ import annotations

import hashlib
import sqlite3
import threading
import time

import pytest
from starlette.requests import Request

from app import accounts, auth, auth_attempts

SECRET = "wrong-secret-7314"          # scrub-ok: throwaway test fixture
LIMIT = auth._FAIL_LOCKOUT_AFTER


def _request(ip: str = "203.0.113.9") -> Request:
    return Request({"type": "http", "method": "POST", "path": "/api/auth/unlock",
                    "headers": [(b"host", b"testserver")], "query_string": b"",
                    "client": (ip, 50000), "server": ("testserver", 80), "scheme": "http"})


def _restart() -> None:
    """What a new process starts with: empty tables, nothing loaded yet."""
    auth._buckets.clear()
    getattr(auth, "_inflight", {}).clear()
    auth._g_inflight = 0
    auth._fail_count = 0
    auth._fail_until = 0.0
    auth._fail_window_start = 0.0
    getattr(auth, "_throttle_loaded", set()).clear()


@pytest.fixture
def clean(world):
    _restart()
    yield world
    _restart()


class Spy:
    """A slow verifier (like PBKDF2) that counts how often it was really called."""

    def __init__(self, result: bool, delay: float = 0.2, gate: threading.Event | None = None):
        self.result, self.delay, self.gate = result, delay, gate
        self.calls = 0
        self._lock = threading.Lock()

    def __call__(self) -> bool:
        with self._lock:
            self.calls += 1
        if self.gate is not None:
            assert self.gate.wait(10)
        else:
            time.sleep(self.delay)
        return self.result


def _attempt(spy, ip="203.0.113.9", subject="profile-a"):
    try:
        return auth_attempts.guarded_verify(_request(ip), scope="unlock", subject=subject, verify=spy)
    except auth_attempts.AttemptRefused:
        return "refused"


def _burst(n: int, spy, **kw) -> list:
    out: list = [None] * n
    start = threading.Barrier(n)

    def run(i):
        start.wait()
        out[i] = _attempt(spy, **kw)
    threads = [threading.Thread(target=run, args=(i,)) for i in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    return out


def test_a_parallel_burst_verifies_at_most_the_limit(clean):
    spy = Spy(False)
    out = _burst(30, spy)
    assert spy.calls <= LIMIT, spy.calls
    assert out.count(False) == spy.calls                  # every verified guess was wrong
    assert out.count("refused") == 30 - spy.calls         # the rest never reached verify
    assert auth._buckets[("dp", auth._ns(), "ip:203.0.113.9", "profile-a")][0] == spy.calls
    assert not auth._inflight and auth._g_inflight == 0  # every reservation released
    assert spy.calls >= 1


def test_a_correct_secret_after_the_limit_is_refused_while_guesses_are_in_flight(clean):
    gate = threading.Event()
    wrong = Spy(False, gate=gate)
    threads = [threading.Thread(target=_attempt, args=(wrong,)) for _ in range(LIMIT)]
    for t in threads:
        t.start()
    deadline = time.monotonic() + 10
    while wrong.calls < LIMIT and time.monotonic() < deadline:
        time.sleep(0.01)
    assert wrong.calls == LIMIT                            # the limit is in flight
    right = Spy(True, delay=0)
    assert _attempt(right) == "refused"
    assert right.calls == 0                                # refused without verifying
    gate.set()
    for t in threads:
        t.join(10)
    assert _attempt(right) == "refused" and right.calls == 0   # now locked by the count
    assert _attempt(Spy(True, delay=0), ip="203.0.113.10") is True   # another device is free


def test_sequential_behaviour_is_unchanged(clean):
    spy = Spy(False, delay=0)
    results = [_attempt(spy) for _ in range(LIMIT + 2)]
    assert results == [False] * LIMIT + ["refused", "refused"]
    assert spy.calls == LIMIT
    ok = Spy(True, delay=0)
    assert _attempt(ok, subject="profile-b") is True       # another profile's bucket is free


def test_counts_survive_a_restart(clean):
    spy = Spy(False, delay=0)
    for _ in range(LIMIT):
        assert _attempt(spy) is False
    _restart()
    local, _glob = auth.throttle_state("ip:203.0.113.9", "profile-a", "203.0.113.9")
    assert local > 0
    right = Spy(True, delay=0)
    assert _attempt(right) == "refused" and right.calls == 0
    assert auth._fail_count == LIMIT                       # the install-wide count too


def test_expiry_still_works_after_a_restart(clean):
    spy = Spy(False, delay=0)
    for _ in range(LIMIT):
        _attempt(spy)
    # the cooldown ran out while the server was down
    rows = accounts.throttle_rows()
    past = time.time() - 1
    accounts.throttle_write([(b, f, past if u else 0.0, s, past) for b, f, u, s, _ in rows])
    _restart()
    right = Spy(True, delay=0)
    assert _attempt(right) is True and right.calls == 1
    # a row idle for longer than the stored lifetime is dropped at start
    for _ in range(3):
        _attempt(Spy(False, delay=0), subject="profile-c")
    old = time.time() - auth._THROTTLE_ROW_TTL - 60
    accounts.throttle_write([(b, f, 0.0, s, old) for b, f, u, s, _ in accounts.throttle_rows()])
    _restart()
    auth.throttle_state()
    assert ("dp", auth._ns(), "ip:203.0.113.9", "profile-c") not in auth._buckets
    assert auth._fail_count == 0


def test_the_stored_state_holds_no_secret(clean):
    for _ in range(3):
        _attempt(lambda: SECRET == "never")                # the secret is what was typed
    with accounts.connect() as con:
        cols = [r[1] for r in con.execute("PRAGMA table_info(auth_throttle)")]
        rows = con.execute("SELECT * FROM auth_throttle").fetchall()
    assert cols == ["bucket", "fails", "until_ts", "since_ts", "updated"]
    assert rows
    blob = repr([tuple(r) for r in rows])
    for needle in (SECRET, hashlib.sha256(SECRET.encode()).hexdigest()):
        assert needle not in blob


def test_unreadable_state_holds_the_ceiling_for_unknown_devices_only(clean, monkeypatch):
    def broken(*a, **k):
        raise sqlite3.DatabaseError("file is not a database")
    monkeypatch.setattr(accounts, "throttle_rows", broken)
    _restart()
    stranger = Spy(True, delay=0)
    assert _attempt(stranger) == "refused" and stranger.calls == 0
    here = Spy(True, delay=0)                               # this computer still signs in
    assert _attempt(here, ip="127.0.0.1") is True and here.calls == 1
