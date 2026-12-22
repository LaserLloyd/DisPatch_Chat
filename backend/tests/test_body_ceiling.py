"""Every request body has a ceiling, not only the uploads.

A JSON body is read into memory whole before a route sees it, on the public sign-in routes too,
so one unsigned client could take the server's memory with a single request.
Run: cd backend && uv run pytest tests/test_body_ceiling.py
"""
from __future__ import annotations

import pytest

from app import main


@pytest.mark.parametrize("path", ["/api/auth/login", "/api/auth/unlock"])
def test_an_oversized_body_is_refused_on_a_public_route(world, monkeypatch, path):
    world.create_owner(world.client())
    monkeypatch.setattr(main, "BODY_MAX", 1000, raising=False)
    c = world.client(world.LAN)
    big = b'{"name": "' + b"x" * 5000 + b'"}'
    hdr = {"Content-Type": "application/json"}
    assert c.post(path, content=big, headers=hdr).status_code == 413          # by its declared size

    def chunks():
        for i in range(0, len(big), 500):
            yield big[i:i + 500]
    r = c.post(path, content=chunks(), headers=hdr)                           # and with none declared
    assert r.status_code == 413 and r.json()["error"]["code"] == "payload_too_large"


def test_ordinary_requests_and_uploads_are_not_touched(world, monkeypatch):
    owner = world.create_owner(world.client())
    monkeypatch.setattr(main, "BODY_MAX", 1000, raising=False)
    assert owner.post("/api/threads", json={"bot_id": "alpha"}).status_code in (200, 201)
    up = owner.post("/api/upload", files={"file": ("n.txt", b"y" * 5000, "text/plain")})
    assert up.status_code == 200, up.text


def test_a_stranger_may_send_little_and_an_app_much(world):
    world.create_owner(world.client())
    c = world.client(world.LAN)
    body = b'{"name": "' + b"x" * (main.BODY_MAX_AUTH + 1) + b'"}'
    assert c.post("/api/auth/login", content=body, headers={"Content-Type": "application/json"}).status_code == 413
    assert main._body_max("/api/apps/imagestudio/generate") == 64 * 1024 * 1024
    assert main._body_max("/api/inject") == main.BODY_MAX < main.BODY_MAX_APPS


def test_a_refused_body_is_not_sent_back(world):
    """pydantic echoes the input it refused: a list where an object belongs was the whole body,
    copied and encoded on the event loop."""
    owner = world.create_owner(world.client())
    r = owner.post("/api/people", json=[{}] * 5000)
    assert r.status_code == 422 and len(r.content) < 2000, len(r.content)
    r = owner.post("/api/people", json={"name": "x" * 100_000, "role": "user"})
    assert r.status_code == 422 and len(r.content) < 2000, len(r.content)
    short = owner.post("/api/people", json={"name": "Ann", "role": "wizard"}).json()["detail"]
    assert "wizard" in str(short)                             # a short one still helps
    r = owner.post("/api/people", json={"name": "Ann", "role": "user", "k" * 100_000: 1})
    assert r.status_code == 422 and len(r.content) < 2000, len(r.content)
