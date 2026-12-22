"""Damage somebody can repair is never made permanent.

With security.yaml damaged a password still signs in, and any setting kept in that file was then
written from the locked stand-in: the PIN and the machine key were gone for good."""
from __future__ import annotations

import pytest

from app import auth


@pytest.fixture
def damaged(world, monkeypatch):
    monkeypatch.setattr(auth, "_READ_RETRY_S", (0.0,), raising=False)
    owner = world.create_owner()
    key = owner.post("/api/auth/api-token", json={"rotate": True}).json()["api_token"]
    good = auth.SECURITY_PATH.read_text(encoding="utf-8")
    auth.SECURITY_PATH.write_text(good + "\n\t: [", encoding="utf-8")
    auth._bust_cache()
    c = world.client()
    assert world.login(c, name="Olive", password="owner-pass1").status_code == 200
    return c, good, key


@pytest.mark.parametrize("change", [
    ("POST", "/api/auth/api-token", {"rotate": True}),
    ("POST", "/api/auth/api-token", {"machine_loopback_trust": True}),
    ("PATCH", "/api/settings", None),
    ("POST", "/api/auth/remember-config", {"days": 0}),
])
def test_no_setting_is_saved_into_a_damaged_file(damaged, change):
    c, good, key = damaged
    before = auth.SECURITY_PATH.read_bytes()
    method, path, body = change
    if path == "/api/settings":
        from app import settings_schema
        setting = next(d.key for d in settings_schema.all_defs() if d.binding == "file:security" and d.unit == "seconds")
        body = {"set": {setting: 600}}
    r = c.request(method, path, json=body)
    assert r.status_code == 503, (r.status_code, r.text)
    assert r.json()["error"]["code"] == "security_file_unreadable" and "nothing was changed" in r.json()["detail"]
    assert auth.SECURITY_PATH.read_bytes() == before
    assert auth.load().machine_loopback_trust is False and not auth.verify_api_token(key)
    auth.SECURITY_PATH.write_text(good, encoding="utf-8")              # repaired
    auth._bust_cache()
    assert auth.verify_pin("2468") and auth.verify_api_token(key)


def test_a_new_pin_does_not_replace_a_damaged_file(damaged):
    """The new hash went into the stand-in first and hid what it was; the recovery code on disk was
    replaced as well, by one that opened nothing."""
    c, good, key = damaged
    before, code = auth.SECURITY_PATH.read_bytes(), auth.RECOVERY_PATH.read_bytes()
    r = c.post("/api/auth/setup", json={"current_password": "owner-pass1", "current_pin": "2468", "new_pin": "9753"})
    assert auth.SECURITY_PATH.read_bytes() == before and auth.RECOVERY_PATH.read_bytes() == code, r.text
    assert r.status_code >= 400
    with pytest.raises(auth.SecurityUnreadable):
        auth.set_pin("9753")
    assert auth.SECURITY_PATH.read_bytes() == before and auth.RECOVERY_PATH.read_bytes() == code
    auth.clear_pin()                                                   # `admin reset`: the way out
    assert auth.load().pin_set is False
