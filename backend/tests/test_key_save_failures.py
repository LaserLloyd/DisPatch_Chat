"""A key that cannot be saved or removed is said in words, not as a server error (or a "removed")."""
from __future__ import annotations

import pytest

from app import accounts, auth, connections, secret_store
from app.agents.secrets import SecretError


@pytest.fixture
def owner(world, monkeypatch):
    monkeypatch.setattr(connections, "check_target", lambda url, **kw: url)
    return world.create_owner()


def _broken_put(ref, value):
    raise SecretError("no writable secret provider: disk full")


def test_a_connection_key_that_cannot_be_saved_is_refused_in_words(owner, monkeypatch):
    monkeypatch.setattr(secret_store, "put", _broken_put)
    r = owner.post("/api/connections", json={"type": "openai", "api_key": "test-key-000000001"})
    assert r.status_code == 503, r.text
    assert r.json()["error"]["code"] == "key_not_saved"
    assert "test-key-000000001" not in r.text and "disk full" not in r.text
    assert owner.get("/api/connections").json()["connections"] == []


def test_a_key_that_cannot_be_removed_is_not_called_removed(owner, monkeypatch):
    r = owner.post("/api/connections", json={"type": "openai", "api_key": "test-key-000000001"})
    assert r.status_code == 201, r.text
    cid = r.json()["id"]

    def stuck(self, key):
        raise PermissionError(13, "in use")
    monkeypatch.setattr("app.agents.secrets.FileSecretProvider.delete", stuck)
    r = owner.patch(f"/api/connections/{cid}", json={"clear_key": True})
    assert r.status_code == 503 and r.json()["error"]["code"] == "key_not_saved"
    assert owner.get(f"/api/connections/{cid}").json()["credential"]["has_key"] is True


def test_a_secret_setting_that_cannot_be_saved_names_the_setting(owner, monkeypatch):
    monkeypatch.setattr(secret_store, "put", _broken_put)
    r = owner.patch("/api/settings", json={"set": {"tools.search_brave_key": "test-key-000000001"}})
    assert r.status_code == 422, r.text
    assert "tools.search_brave_key" in r.text and "test-key-000000001" not in r.text


def test_the_owner_pin_is_not_called_wrong_when_nothing_can_check_it(world):
    c = world.create_owner(password="owner-pass1", pin="2468")
    pid = accounts.get_owner().id
    auth.SECURITY_PATH.write_text("pin: [unclosed\n\t:::", encoding="utf-8")
    auth._bust_cache()
    for r in (c.post("/api/auth/unlock", json={"pin": "2468"}),
              c.post("/api/auth/login", json={"profile_id": pid, "pin": "2468"})):
        assert r.status_code == 503, r.text
        assert r.json()["error"]["code"] == "security_file_unreadable"
        assert "set-cookie" not in r.headers
    # The password is kept elsewhere: it still works, and says so by working.
    assert c.post("/api/auth/login", json={"profile_id": pid, "password": "owner-pass1"}).status_code == 200
