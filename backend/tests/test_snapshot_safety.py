"""The rotating copies must not lose the last good one because something else went wrong."""
from __future__ import annotations

import asyncio
import os
import sqlite3
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest

from app import backups, config, main
from app.database import Database


@pytest.fixture
def box(tmp_path, monkeypatch):
    for name in ("MEDIA_DIR", "FILES_DIR", "BACKUP_DIR"):
        d = tmp_path / {"MEDIA_DIR": "media", "FILES_DIR": "files", "BACKUP_DIR": "backups"}[name]
        d.mkdir()
        monkeypatch.setattr(config, name, d)
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(main.shutil, "which", lambda _n: None)          # no rsync
    db = Database(tmp_path / "chats.db")
    monkeypatch.setattr(main, "db", db)
    asyncio.run(db.connect())
    yield SimpleNamespace(tmp=tmp_path, db=db, mirror=tmp_path / "backups" / "blobs-mirror")
    asyncio.run(db.close())


def _fill(box, n=30):
    con = sqlite3.connect(box.db.path)
    con.execute("INSERT INTO threads (id, bot_id, created_at, updated_at) VALUES ('t', 'b', '1', '1')")
    (config.MEDIA_DIR / "feed").mkdir()
    for i in range(n):
        (config.MEDIA_DIR / "feed" / f"p{i}.png").write_bytes(b"p")
        (config.FILES_DIR / f"f{i}.pdf").write_bytes(b"f")
        con.execute("INSERT INTO messages (id, thread_id, role, content, media_url, created_at) VALUES (?,?,?,?,?,?)",
                    (f"m{i}", "t", "user", "", f"/media/feed/p{i}.png", "1"))
        con.execute("INSERT INTO files (id, name, stored_name, created_at) VALUES (?,?,?,?)",
                    (f"f{i}", f"f{i}", f"f{i}.pdf", "1"))
    con.commit()
    con.close()


def _names(d):
    return {p.relative_to(d).as_posix() for p in d.rglob("*") if p.is_file()}


def test_storage_that_comes_up_empty_does_not_empty_the_mirror(box):
    _fill(box)
    main._mirror_blobs_sync()
    full = _names(box.mirror)
    assert len(full) == 60 and "media/feed/p0.png" in full
    for p in [*config.MEDIA_DIR.rglob("*.png"), *config.FILES_DIR.iterdir()]:
        p.unlink()
    (config.FILES_DIR / "new.pdf").write_bytes(b"n")
    main._mirror_blobs_sync()
    assert _names(box.mirror) == full | {"files/new.pdf"}


def test_what_people_deleted_still_leaves_the_mirror(box):
    """The guard must not turn the mirror into a place where wiped files live on."""
    _fill(box)
    main._mirror_blobs_sync()
    con = sqlite3.connect(box.db.path)
    con.execute("DELETE FROM files")
    con.execute("DELETE FROM messages")
    con.commit()
    con.close()
    for p in [*config.MEDIA_DIR.rglob("*.png"), *config.FILES_DIR.iterdir()]:
        p.unlink()
    main._mirror_blobs_sync()
    assert _names(box.mirror) == set()


def test_a_snapshot_that_fails_leaves_no_half_file_in_the_rotation(box, monkeypatch):
    """On a full disk every pass left one, and once there was room again they were the newest
    twelve: the rotation deleted every good snapshot and kept them."""
    root = config.BACKUP_DIR
    good = [root / f"chats-{datetime(2026, 1, 1, tzinfo=UTC) + timedelta(hours=6 * i):%Y%m%d-%H%M%S}.db" for i in range(12)]
    for p in good:
        p.write_bytes((box.tmp / "chats.db").read_bytes())
    real = sqlite3.connect

    class Full:
        def __init__(self, con):
            self._con = con

        def execute(self, sql, args=()):
            if sql.startswith("VACUUM INTO"):
                with open(args[0], "wb") as fh:
                    fh.write(b"SQLite format 3\0 and then the disk was full")
                raise sqlite3.OperationalError("database or disk is full")
            return self._con.execute(sql, args)

        def close(self):
            self._con.close()
    with monkeypatch.context() as m:
        m.setattr(sqlite3, "connect", lambda *a, **k: Full(real(*a, **k)))
        assert asyncio.run(main._make_backup()) is None
        assert main._last_backup_ok is False
    assert _names(root) - {p.name for p in good} == set()
    assert asyncio.run(main._make_backup()) is not None


def test_half_written_backups_are_cleared_away(box):
    """A crash while an archive is made leaves its work folder: the chats and every key, readable."""
    work = backups.archive_dir() / "dispatch-bk-x1"
    work.mkdir(parents=True)
    (work / "secrets.json").write_text("{}", encoding="utf-8")
    part = backups.archive_dir() / "dispatch-20260101-000000.dpbk.part"
    part.write_bytes(b"half")
    now = backups.archive_dir() / "dispatch-bk-now"
    now.mkdir()
    for p in (work, part, config.BACKUP_DIR / "chats-20260101-000000.db.part"):
        p.exists() or p.write_bytes(b"half")
        os.utime(p, (1, 1))
    backups.sweep_unfinished()
    assert _names(config.BACKUP_DIR) == set() and not work.exists() and now.exists()
