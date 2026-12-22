"""The gate and the router must read the same path.

``request.url`` is a string that was put together from the decoded path and then parsed
again, so a ``%3F`` / ``%23`` in a path parameter (a ``?`` or ``#`` once decoded) cut the path
short there, and a tab or line break vanished from it. The router matches ``scope["path"]``,
which has neither problem. A request the gate read as "no such route" was let through to be
the app's own 404, and the router then ran the real handler: with no permission check, no
item-level rule and, for an upload, no size ceiling.
Run: cd backend && uv run pytest tests/test_gate_path_parity.py
"""
from __future__ import annotations

import itertools
import re

import pytest
from starlette.requests import Request

from app import main

LAN = ("203.0.113.70", 41000)


@pytest.fixture
def stranger(world):
    """A device nobody signed in on, on an install that shows the sign-in screen."""
    from app import auth
    owner = world.create_owner(world.client())
    with auth._lock:
        cfg = auth.load()
        cfg.lock_target = "profile_list"
        auth._write(cfg)
        auth._bust_cache()
    from agents_world import sibling
    c = sibling(world, owner, LAN)
    assert c.get("/api/threads").status_code == 401
    return c


@pytest.mark.parametrize("method,path", [
    ("GET", "/api/threads/%3F"), ("GET", "/api/threads/%23/messages"),
    ("GET", "/api/files/%3F/download"), ("GET", "/api/connections/%3F"),
    ("POST", "/api/people/%3F/reset"), ("POST", "/api/bots/%3F/avatar"),
    ("GET", "/api/harness/sessions/%23"), ("GET", "/api/tasks/%09%3F"),
])
def test_a_question_mark_in_an_id_does_not_get_past_the_gate(stranger, method, path):
    r = stranger.request(method, path, json={} if method == "POST" else None)
    assert r.status_code == 401, (path, r.status_code, r.text[:200])
    assert r.json()["error"]["code"] == "signin_required"


def test_the_gate_finds_the_route_the_router_will_run():
    """Every parameterised route, with awkward characters in each parameter: the path the gate
    looks up is the path the router matches."""
    seen = 0
    for route in main.app.routes:
        tmpl, methods = getattr(route, "path", ""), getattr(route, "methods", None)
        params = re.findall(r"\{[^}]+\}", tmpl)
        if not methods or not params:
            continue
        for vals in itertools.product(["x", "?", "x?y", "#", "\t"], repeat=len(params)):
            path = tmpl
            for p, v in zip(params, vals, strict=True):
                path = path.replace(p, v, 1)
            req = Request({"type": "http", "method": "GET", "path": path, "query_string": b"a=1",
                           "headers": [(b"host", b"testserver")], "scheme": "http",
                           "server": ("testserver", 80)})
            assert main._path_of(req) == path
            seen += 1
    assert seen > 500


def test_an_upload_ceiling_cannot_be_sidestepped_by_the_same_trick(world, monkeypatch):
    owner = world.create_owner(world.client())
    monkeypatch.setattr(main, "UPLOAD_MAX_IMAGE", 10)
    monkeypatch.setattr(main, "_MULTIPART_SLACK", 200)
    big = {"file": ("a.png", b"0" * 4000, "image/png")}
    assert owner.post("/api/bots/nobody/avatar", files=big).status_code == 413
    assert owner.post("/api/bots/%3F/avatar", files=big).status_code == 413


def test_an_add_on_route_is_judged_by_the_path_that_runs(monkeypatch):
    """``extensions.require_extension_route`` and the sign-in portal read the same path."""
    from app import app_signin, extensions, policy, route_policy
    seen = []

    class Judged(Exception):
        pass

    def requirement(method, path):
        seen.append(path)
        raise Judged
    monkeypatch.setattr(route_policy, "extension_requirement", requirement)
    path = "/api/voice/profiles/a?b"
    req = Request({"type": "http", "method": "GET", "path": path, "query_string": b"", "scheme": "http",
                   "headers": [(b"host", b"testserver")], "server": ("testserver", 80)})
    with pytest.raises(Judged):
        extensions.require_extension_route(req)
    assert seen == [path] and policy is not None
    page = Request({"type": "http", "method": "GET", "path": "/apps/x/?/a.js", "query_string": b"",
                    "scheme": "http", "headers": [(b"host", b"testserver"), (b"accept", b"text/html")],
                    "server": ("testserver", 80)})
    assert app_signin.wants_portal(page) is False
