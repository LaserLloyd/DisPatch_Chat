"""Rotating the machine API key can leave the old one working for a stated time (off by default)."""
from __future__ import annotations

import time

from app import auth


def test_by_default_the_old_key_stops_at_once(world):
    owner = world.create_owner()
    old = owner.post("/api/auth/api-token", json={"rotate": True}).json()["api_token"]
    r = owner.post("/api/auth/api-token", json={"rotate": True}).json()
    assert r["previous_until"] is None
    assert auth.verify_api_token(r["api_token"]) and not auth.verify_api_token(old)


def test_an_overlap_keeps_exactly_one_old_key_until_it_ends(world, monkeypatch):
    owner = world.create_owner()
    k1 = owner.post("/api/auth/api-token", json={"rotate": True}).json()["api_token"]
    r = owner.post("/api/auth/api-token", json={"rotate": True, "overlap_hours": 24}).json()
    k2 = r["api_token"]
    assert abs(r["previous_until"] - (time.time() + 24 * 3600)) < 60
    assert auth.verify_api_token(k1) and auth.verify_api_token(k2)
    assert owner.get("/api/auth/api-token").json()["previous_until"] == r["previous_until"]
    text = auth.SECURITY_PATH.read_text(encoding="utf-8")
    assert k1 not in text                                     # only its hash is kept
    # Another change to the file keeps the overlap; a restart (a fresh read) does too.
    auth.set_remember_days(7)
    auth._bust_cache()
    assert auth.verify_api_token(k1)
    k3 = owner.post("/api/auth/api-token", json={"rotate": True, "overlap_hours": 24}).json()["api_token"]
    assert not auth.verify_api_token(k1)                      # never two old ones
    assert auth.verify_api_token(k2) and auth.verify_api_token(k3)
    real = time.time
    monkeypatch.setattr(auth.time, "time", lambda: real() + 25 * 3600)
    assert not auth.verify_api_token(k2) and auth.verify_api_token(k3)
    assert owner.get("/api/auth/api-token").status_code in (200, 401)


def test_a_rotation_without_overlap_ends_a_running_one(world):
    owner = world.create_owner()
    k1 = owner.post("/api/auth/api-token", json={"rotate": True}).json()["api_token"]
    k2 = owner.post("/api/auth/api-token", json={"rotate": True, "overlap_hours": 1}).json()["api_token"]
    owner.post("/api/auth/api-token", json={"rotate": True})
    assert not auth.verify_api_token(k1) and not auth.verify_api_token(k2)


def test_the_overlap_is_bounded(world):
    owner = world.create_owner()
    assert owner.post("/api/auth/api-token", json={"rotate": True, "overlap_hours": 169}).status_code == 422
