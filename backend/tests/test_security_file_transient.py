"""One failed read of ``security.yaml`` does not sign the whole household out.

A damaged file is fail-closed on purpose (tests/test_auth_gate.py). But "could not be opened just
now" (too many open files, a virus scanner or a backup holding it on Windows) and "is being saved
by an editor right now" took the same path: every session ended, ``trusted-devices.yaml`` was
deleted, and the refusal was cached under the file's mtime, so the right PIN failed until somebody
touched the file or restarted DisPatch."""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from app import auth, oidc


@pytest.fixture
def quick(monkeypatch):
    monkeypatch.setattr(auth, "_READ_RETRY_S", (0.0, 0.0, 0.0), raising=False)


def _signed_in(world):
    c = world.create_owner()
    assert c.get("/api/auth/status").json()["signed_in"] is True
    auth.set_remember_days(30)
    r = c.post("/api/auth/unlock", json={"pin": "2468", "remember": True})
    assert r.status_code == 200 and r.json()["remembered"] is True
    assert auth.TRUSTED_PATH.exists()
    return c


def _fail_reads(monkeypatch, target, times):
    real, left = Path.read_text, [times]

    def read_text(self, *a, **kw):
        if self == target and left[0] > 0:
            left[0] -= 1
            raise OSError(24, "Too many open files")
        return real(self, *a, **kw)
    monkeypatch.setattr(Path, "read_text", read_text)
    return left


def _touch_config():
    """Make load() read again (its cache is keyed by mtime)."""
    auth._bust_cache()


def test_one_failed_read_changes_nothing(world, monkeypatch, quick):
    c = _signed_in(world)
    _fail_reads(monkeypatch, auth.SECURITY_PATH, 1)
    _touch_config()
    assert c.get("/api/auth/status").json()["signed_in"] is True
    assert auth.TRUSTED_PATH.exists()


def test_a_longer_outage_refuses_but_ends_nothing(world, monkeypatch, quick):
    c = _signed_in(world)
    left = _fail_reads(monkeypatch, auth.SECURITY_PATH, 10_000)
    _touch_config()
    assert auth.load().pin_hash == auth._LOCKDOWN_HASH        # closed while it lasts
    assert auth.verify_pin("2468") is False
    assert auth.TRUSTED_PATH.exists() and auth._sessions
    left[0] = 0                                                # readable again, same mtime
    assert auth.verify_pin("2468") is True
    assert c.get("/api/auth/status").json()["signed_in"] is True


def test_a_file_caught_half_saved_is_read_again(world, monkeypatch, quick):
    c = _signed_in(world)
    real, calls = Path.read_text, []

    def read_text(self, *a, **kw):
        if self == auth.SECURITY_PATH:
            calls.append(1)
            if len(calls) == 1:
                return ""                                      # an editor truncated it first
        return real(self, *a, **kw)
    monkeypatch.setattr(Path, "read_text", read_text)
    _touch_config()
    assert c.get("/api/auth/status").json()["signed_in"] is True
    assert auth.TRUSTED_PATH.exists()


def test_a_damaged_file_still_fails_closed(world, quick):
    c = _signed_in(world)
    auth.SECURITY_PATH.write_text("pin: [unclosed\n\t:::", encoding="utf-8")
    _touch_config()
    assert auth.load().pin_hash == auth._LOCKDOWN_HASH
    assert auth._sessions == {} and not auth.TRUSTED_PATH.exists()
    assert c.get("/api/auth/status").json()["signed_in"] is False


def test_what_a_damaged_security_file_held_is_kept_when_it_is_replaced(world, quick):
    _signed_in(world)
    broken = auth.SECURITY_PATH.read_text(encoding="utf-8") + "\n\t: ["
    auth.SECURITY_PATH.write_text(broken, encoding="utf-8")
    _touch_config()
    auth.clear_pin()                                           # what `admin reset` does
    kept = list(auth.SECURITY_PATH.parent.glob("security.yaml.damaged-*"))
    assert len(kept) == 1 and kept[0].read_text(encoding="utf-8") == broken


def test_an_unreadable_device_list_is_not_overwritten(world, monkeypatch, quick):
    _signed_in(world)
    before = auth.TRUSTED_PATH.read_bytes()
    monkeypatch.setattr(auth, "_trusted", None)                # as after a restart
    real_t, real_b = Path.read_text, Path.read_bytes

    def broken(real):
        def read(self, *a, **kw):
            if self == auth.TRUSTED_PATH:
                raise PermissionError(13, "in use")
            return real(self, *a, **kw)
        return read
    with monkeypatch.context() as m:
        m.setattr(Path, "read_text", broken(real_t))
        m.setattr(Path, "read_bytes", broken(real_b))
        token = auth.issue_session(persistent=True)
        assert auth.get_session(token).persistent is False     # signed in, not remembered
    assert auth.TRUSTED_PATH.read_bytes() == before
    assert auth.trusted_count() == 1                           # and it is read again


def test_a_damaged_oidc_file_is_kept_when_it_is_replaced(world):
    path = oidc._config_path()
    path.write_text("issuer: [oops", encoding="utf-8")
    oidc.save_config(oidc.OidcConfig(issuer="https://id.example.com", client_id="dispatch"))
    assert yaml.safe_load(path.read_text(encoding="utf-8"))["client_id"] == "dispatch"
    assert len(list(path.parent.glob("oidc.yaml.damaged-*"))) == 1
