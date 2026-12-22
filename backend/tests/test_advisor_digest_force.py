"""``force`` on ``POST /api/advisor/digest`` (rewrite a digest: one paid call per advisor) is a
signed-in person's, never a machine's - also on an install claimed with a password and no PIN.
Run: cd backend && uv run pytest tests/test_advisor_digest_force.py
"""
from __future__ import annotations

import pytest

from app import advisor, auth


@pytest.mark.parametrize("pin", ["2468", None])
def test_a_machine_cannot_force_a_digest(world, monkeypatch, pin):
    owner = world.create_owner(world.client(), pin=pin)
    asked: list[bool] = []

    async def digest(day, *, force=False):
        asked.append(force)
        return []
    monkeypatch.setattr(advisor, "digest", digest)
    token = owner.post("/api/auth/api-token", json={"rotate": True}).json()["api_token"]
    machine = world.client(world.LAN, origin=False)
    r = machine.post("/api/advisor/digest?force=true", headers={"X-API-Key": token})
    assert r.status_code == 200, r.text
    assert owner.post("/api/advisor/digest?force=true").status_code == 200
    assert asked == [False, True] and auth.load().pin_set is (pin is not None)
