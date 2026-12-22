"""The dashboard names every credential file other accounts can read, and only those.

It looked at security.yaml's mode bits: on Windows those always say "readable by all" (a false alarm
with a chmod command as the advice), and no other file was looked at anywhere."""
from __future__ import annotations

from pathlib import Path

import pytest

from app import auth, dashboard, fsperm


def _found(rows):
    return [r for r in rows if r["id"] == "auth.security_file_mode"]


@pytest.fixture
def files(world):
    world.create_owner()
    from app import config, secret_store
    secret_store.reset_for_tests()
    secret_store.put("connection.x", "test-key-000000001")
    return Path(config.DATA_DIR)


def test_private_files_raise_no_alarm(files, monkeypatch):
    monkeypatch.setattr(fsperm, "others_can_read", lambda p: False)
    assert _found(dashboard._security_findings()) == []


def test_every_readable_one_is_named_once(files, monkeypatch):
    monkeypatch.setattr(fsperm, "others_can_read",
                        lambda p: Path(p).name in ("security.yaml", "secrets.json"))
    rows = _found(dashboard._security_findings())
    assert len(rows) == 1 and rows[0]["level"] == "warn"
    text = " ".join(str(v) for v in rows[0].values())
    assert "security.yaml" in text and "secrets.json" in text and "RECOVERY-CODE.txt" not in text


def test_cannot_tell_is_not_an_alarm(files, monkeypatch):
    monkeypatch.setattr(fsperm, "others_can_read", lambda p: None)
    assert _found(dashboard._security_findings()) == []


def test_the_advice_fits_the_system(files, monkeypatch):
    monkeypatch.setattr(fsperm, "others_can_read", lambda p: Path(p) == auth.SECURITY_PATH)
    monkeypatch.setattr(fsperm, "IS_WINDOWS", True)
    assert "chmod" not in str(_found(dashboard._security_findings()))
    monkeypatch.setattr(fsperm, "IS_WINDOWS", False)
    assert "chmod 600" in str(_found(dashboard._security_findings()))
