"""A push ping needs the owner's ``use_notifications`` (release review 2026-11-28).

Subscribing was already gated by the route (``POST /api/push/subscribe``), but a device that
subscribed BEFORE an Admin switched the permission off kept getting pings: ``push.notify``
never read the switch. Now every ping checks it. `push._send` is replaced; nothing touches
the network. Run: cd backend && uv run pytest tests/test_push_permission.py
"""
from __future__ import annotations

import asyncio
import json

import pytest

from app import accounts, auth, config, push
from app.contracts.permissions import Role


def _sub(n: str) -> dict:
    return {"endpoint": f"https://fcm.googleapis.com/fcm/send/{n}",
            "keys": {"p256dh": "B" + "A" * 86, "auth": "c" * 22}}


@pytest.fixture
def house(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(auth, "SECURITY_PATH", tmp_path / "security.yaml")
    auth._cache = None
    accounts.reset_for_tests()
    sent: list[str] = []
    monkeypatch.setattr(push, "_send", lambda sub, data, *, topic: sent.append(json.loads(data)["thread_id"]))
    monkeypatch.setattr(push, "_alive", lambda key: True)
    monkeypatch.setattr(push, "DEBOUNCE_S", 0.0)
    push._last_sent.clear()
    owner = accounts.create_profile("Ada", Role.ADMIN, protected=True)
    bo = accounts.create_profile("Bo", Role.USER)
    cy = accounts.create_profile("Cy", Role.BASIC)
    for key, prof in (("k-ada", owner), ("k-bo", bo), ("k-cy", cy)):
        push.subscribe(key, _sub(key), profile_id=prof.id)   # one endpoint per device
    yield accounts, sent, owner, bo, cy
    accounts.reset_for_tests()
    auth._cache = None


def _ping(owner_id, tid):
    return asyncio.run(push.notify("reply", tid, "Nova replied", owner=owner_id))


def test_profiles_holding_the_permission_still_get_pings(house):
    _acc, sent, owner, bo, cy = house
    assert _ping(owner.id, "t-ada") == 1
    assert _ping(bo.id, "t-bo") == 1               # User: on by default
    assert _ping(cy.id, "t-cy") == 1               # Basic: on by default
    assert sent == ["t-ada", "t-bo", "t-cy"]


def test_switching_the_permission_off_stops_pings_to_existing_subscriptions(house):
    acc, sent, _owner, bo, cy = house
    acc.update_profile(bo.id, denies=["use_notifications"])
    acc.update_profile(cy.id, denies=["use_notifications"])
    assert _ping(bo.id, "t-bo") == 0
    assert _ping(cy.id, "t-cy") == 0
    assert sent == []
    acc.update_profile(bo.id, denies=[])           # back on: pings resume
    assert _ping(bo.id, "t-bo") == 1


def test_an_owner_that_is_no_profile_gets_nothing(house):
    _acc, sent, *_ = house
    assert _ping("no-such-profile", "t-x") == 0 and sent == []
