"""Somebody else holds the database for longer than a request waits: a sentence, not a server error."""
from __future__ import annotations

import contextlib
import sqlite3

import pytest

from app import accounts


@contextlib.contextmanager
def _held(path):
    con = sqlite3.connect(path, isolation_level=None)
    con.execute("BEGIN IMMEDIATE")
    try:
        yield
    finally:
        con.execute("ROLLBACK")
        con.close()


@pytest.fixture
def impatient(monkeypatch):
    real = sqlite3.connect

    class Con(sqlite3.Connection):
        def execute(self, sql, *a):
            return super().execute(sql.replace("busy_timeout=5000", "busy_timeout=50"), *a)
    monkeypatch.setattr(accounts.sqlite3, "connect", lambda *a, **k: real(*a, **{**k, "factory": Con}))


def test_adding_a_person_says_try_again_and_saves_nothing_half(world, impatient):
    owner = world.create_owner()
    with _held(accounts.db_path()):
        r = owner.post("/api/people", json={"name": "Ann", "role": "user"})
    assert r.status_code == 503, r.text
    assert r.json()["error"]["code"] == "database_busy" and int(r.headers["retry-after"]) > 0
    assert accounts.get_by_name("Ann") is None
    assert owner.post("/api/people", json={"name": "Ann", "role": "user"}).status_code == 201


def test_a_taken_name_leaves_no_open_transaction(world):
    owner = world.create_owner()
    for want in (201, 409, 409):
        assert owner.post("/api/people", json={"name": "Ann", "role": "user"}).status_code == want
    assert owner.post("/api/people", json={"name": "Ben", "role": "user"}).status_code == 201


def test_nobody_else_waits_while_a_person_is_added(world):
    """The wait for the database held the lock that every request's look at a profile takes."""
    import threading
    import time
    world.create_owner()
    done = []

    def add():
        try:
            accounts.create_profile("Ann", "user")
        except sqlite3.OperationalError:
            pass
        done.append(1)
    with _held(accounts.db_path()):
        t = threading.Thread(target=add)
        t.start()
        time.sleep(0.3)
        accounts.invalidate()
        began = time.monotonic()
        assert accounts.get_by_name("Olive") is not None
        took = time.monotonic() - began
        assert not done, "the create was still waiting"
    t.join()
    assert took < 1.5, took
