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


def test_everything_people_made_is_in_it(data, tmp_path, monkeypatch):
    """"Everything you need on a new computer" left out the kits people wrote, every bot's
    picture prompts, Image Studio's history and the outside sign-in's settings."""
    made = {"bot-kits/state.json": "{}", "bot-kits/sam.yaml": "chats: []\n",
            "reaction-prompts-sam.yaml": "base: x\n", "reaction-pool-sam.yaml": "version: 2\n",
            "avatar-prompts-sam.yaml": "base: x\n", "avatar-pool-sam.yaml": "version: 1\n",
            "apps-data/imagestudio/images.jsonl": "{}\n", "oidc.yaml": "enabled: false\n",
            "profile-notices.json": "{}"}
    for rel, text in made.items():
        (data / rel).parent.mkdir(parents=True, exist_ok=True)
        (data / rel).write_text(text, encoding="utf-8")
    _chats(data / "apps-data" / "imagestudio" / "index.sqlite", "an app's own rows")
    (data / "avatar-snapshots").mkdir()
    (data / "avatar-snapshots" / "f-face.png").write_bytes(b"face")
    old_faces = tmp_path / "web" / "avatars"
    old_faces.mkdir(parents=True)
    (old_faces / "sam-face.png").write_bytes(b"sam")
    monkeypatch.setattr(config, "AVATAR_DIR", old_faces)
    names = {f["path"] for f in backups.read_archive(_archive(backups.create_archive(PASS)), PASS)["files"]}
    assert set(made) <= names, set(made) - names
    assert {"avatars/alpha.png", "avatars/sam-face.png"} <= names
    assert "avatar-snapshots/f-face.png" not in names
    row = backups.create_archive(PASS, include_media=True)
    out = data / "out"
    names = {f["path"] for f in backups.read_archive(_archive(row), PASS, extract_to=out)["files"]}
    assert "avatar-snapshots/f-face.png" in names
    assert _title(out / "apps-data" / "imagestudio" / "index.sqlite") == "an app's own rows"


def test_only_known_names_may_be_restored():
    for ok in ("reaction-pool-sam.yaml", "bot-kits/state.json", "apps-data/x/y.json"):
        assert backups._safe_member(ok) == ok
    for bad in ("reaction-pool-../x.yaml", "avatar-pool-a/b.yaml", "agents/secrets.json", "apps/evil/app.yaml",
                "ext/voice/run.py", "avatar-pool-x.py", "bot-kits/../security.yaml"):
        assert backups._safe_member(bad) is None, bad
