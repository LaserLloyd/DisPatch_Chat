"""``POST /api/bots`` keeps the rule of ``POST /api/characters``: a bot that runs an agent on the
host is the Owner's to make. The legacy route let a second Admin put one into the Owner's own
bot list. Run: cd backend && uv run pytest tests/test_legacy_agent_bot_owner_only.py
"""
from __future__ import annotations

import pytest

from app import config

SECRET = "-".join(("second", "pass1"))


@pytest.mark.parametrize("path", ["/api/bots", "/api/characters"])
def test_a_second_admin_cannot_make_an_agent_bot(world, path):
    owner = world.create_owner(world.client())
    world.person(owner, "Second", "admin", password=SECRET)
    from agents_world import sibling
    second = sibling(world, owner, ("203.0.113.71", 41000))
    assert world.login(second, name="Second", password=SECRET).status_code == 200
    body = {"id": "worker", "name": "Worker", "backend": "agent"}
    r = second.post(path, json=body)
    assert r.status_code == 403 and r.json()["error"]["code"] == "agent_create_owner_only", r.text
    assert config.get_bot("worker") is None
    assert second.post(path, json={"id": "plain", "name": "Plain"}).status_code == 201
    assert owner.post(path, json=body).status_code == 201
