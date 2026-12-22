"""When something goes wrong around a backup: it must restore, or say plainly that it will not."""
from __future__ import annotations

import errno
import os
import sqlite3

import pytest
import yaml

from app import accounts, backups, config
from app.backups import BackupError

PASS = "correct horse battery staple"


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "CONFIG_PATH", tmp_path / "config.yaml")
    monkeypatch.setattr(config, "BACKUP_DIR", tmp_path / "backups")
    monkeypatch.setattr(config, "LOG_DIR", tmp_path / "logs")
    monkeypatch.setattr(config, "AVATAR_DIR", tmp_path / "avatars")
    config._invalidate_bots_cache()
    accounts.reset_for_tests()
    _chats(tmp_path / "chats.db", "today")
    (tmp_path / "config.yaml").write_text(yaml.safe_dump({"bots": [{"id": "a", "name": "Alpha"}]}), encoding="utf-8")
    (tmp_path / "avatars").mkdir(exist_ok=True)
    (tmp_path / "avatars" / "alpha.png").write_bytes(b"first face")
    return tmp_path


def _chats(path, title):
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, title TEXT)")
    con.execute("INSERT OR REPLACE INTO threads VALUES ('t1', ?)", (title,))
    con.commit()
    con.close()


def _title(path):
    con = sqlite3.connect(path)
    try:
        return con.execute("SELECT title FROM threads").fetchone()[0]
    finally:
        con.close()


def _archive(row):
    return backups.archive_dir() / row["name"]


# --------------------------------------------------------------------------- #
# Making one
# --------------------------------------------------------------------------- #


def test_a_file_that_changes_while_it_is_backed_up_does_not_spoil_the_archive(data, monkeypatch):
    """The checksums were taken first and the bytes later: one new picture or saved setting in
    between and the whole archive was refused at restore ("failed its checksums")."""
    real = backups.encrypted_tar

    def busy_house(*a, **k):
        (data / "avatars" / "alpha.png").write_bytes(b"second face")
        (data / "avatars" / "gone.png").unlink()
        return real(*a, **k)
    (data / "avatars" / "gone.png").write_bytes(b"deleted meanwhile")
    monkeypatch.setattr(backups, "encrypted_tar", busy_house)
    p = _archive(backups.create_archive(PASS))
    out = data / "out"
    manifest = backups.read_archive(p, PASS, extract_to=out)
    assert manifest["verified"] and all(f["sha256"] for f in manifest["files"])
    assert (out / "avatars" / "alpha.png").read_bytes() == b"second face"


def test_the_agents_ledger_is_copied_with_its_newest_rows(data):
    """advisor.db is open and in WAL mode while the server runs; a plain file copy has none of
    what was written since the last checkpoint."""
    con = sqlite3.connect(data / "advisor.db", isolation_level=None)
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA wal_autocheckpoint=0")
    con.execute("CREATE TABLE threads (id TEXT, title TEXT)")
    con.execute("INSERT INTO threads VALUES ('r', 'asked just now')")
    try:
        backups.read_archive(_archive(backups.create_archive(PASS)), PASS, extract_to=data / "out")
    finally:
        con.close()
    assert _title(data / "out" / "advisor.db") == "asked just now"


def test_a_damaged_database_does_not_push_the_good_archives_out(data):
    good = _archive(backups.create_archive(PASS))
    raw = bytearray((data / "chats.db").read_bytes())
    raw[4096:] = os.urandom(len(raw) - 4096)
    (data / "chats.db").write_bytes(raw)
    with pytest.raises(BackupError) as e:
        backups.create_archive(PASS)
    assert e.value.code == "backup_database_damaged" and "older backups are kept" in str(e.value)
    assert [p.name for p in backups.archive_dir().iterdir()] == [good.name]


def test_a_full_disk_is_said_in_plain_words_and_leaves_nothing_behind(data, monkeypatch):
    def full(*_a, **_k):
        raise OSError(errno.ENOSPC, "No space left on device")
    monkeypatch.setattr(backups._EncWriter, "_emit", full)
    with pytest.raises(BackupError) as e:
        backups.create_archive(PASS)
    assert e.value.code == "backup_disk_full" and e.value.status == 507
    assert list(backups.archive_dir().iterdir()) == []
