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


# --------------------------------------------------------------------------- #
# Restoring one
# --------------------------------------------------------------------------- #


def _prerestore():
    return sorted(p for p in backups.backup_root().iterdir() if p.name.startswith("pre-restore-"))


def _stage_old(data, monkeypatch=None):
    """A backup of "today" staged over a "tomorrow" that must stay recoverable."""
    row = backups.create_archive(PASS)
    _chats(data / "chats.db", "tomorrow")
    (data / "avatars" / "alpha.png").write_bytes(b"newer face")
    backups.stage_restore(row["id"], PASS)


def test_a_restore_cut_off_half_way_carries_on_and_keeps_the_real_previous_state(data, monkeypatch):
    _stage_old(data)
    real = backups._put_in_place

    def power_cut(src, dst, **k):
        if dst.name == "config.yaml":
            raise KeyboardInterrupt
        real(src, dst, **k)
    monkeypatch.setattr(backups, "_put_in_place", power_cut)
    with pytest.raises(KeyboardInterrupt):
        backups.apply_pending_restore()
    assert _title(data / "chats.db") == "today"
    monkeypatch.setattr(backups, "_put_in_place", real)
    out = backups.apply_pending_restore()
    assert out["applied"] is True
    (pre,) = _prerestore()
    assert _title(pre / "chats.db") == "tomorrow"
    assert (pre / "avatars" / "alpha.png").read_bytes() == b"newer face"
    assert not (data / "restore-staging").exists() or not list((data / "restore-staging").iterdir())


def test_the_way_back_from_a_wrong_restore_brings_the_pictures_too(data):
    _stage_old(data)
    backups.apply_pending_restore()
    assert (data / "avatars" / "alpha.png").read_bytes() == b"first face"
    (pre,) = _prerestore()
    backups.stage_restore(f"prerestore:{pre.name}")
    assert backups.apply_pending_restore()["applied"] is True
    assert _title(data / "chats.db") == "tomorrow"
    assert (data / "avatars" / "alpha.png").read_bytes() == b"newer face"


def test_a_file_that_cannot_be_replaced_stops_the_start_with_a_way_on(data, monkeypatch):
    _stage_old(data)

    def locked(src, dst):
        raise PermissionError(13, "in use")
    monkeypatch.setattr(backups.os, "replace", lambda s, d: None if str(d).endswith(".json") else locked(s, d))
    with pytest.raises(BackupError, match="carries on from there"):
        backups.apply_pending_restore()
    assert backups.pending_path().exists()


def test_restarting_on_a_full_disk_does_not_pile_up_half_copies(data, monkeypatch):
    _stage_old(data)

    def full(*_a, **_k):
        raise OSError(errno.ENOSPC, "No space left on device")
    monkeypatch.setattr(backups.shutil, "copy2", full)
    for _ in range(3):
        assert backups.apply_pending_restore()["applied"] is False
    assert _prerestore() == [], "half copies count as the newest three and push real ones out"
    assert _title(data / "chats.db") == "tomorrow"
    assert "No space left" in backups.json.loads(backups.pending_path().read_text(encoding="utf-8"))["error"]


def test_a_database_that_is_not_one_any_more_can_be_restored_over(data):
    row = backups.create_archive(PASS)
    (data / "chats.db").write_bytes(b"\0" * 8192)
    backups.stage_restore(row["id"], PASS)
    assert backups.apply_pending_restore()["applied"] is True
    assert _title(data / "chats.db") == "today"
    (pre,) = _prerestore()
    assert (pre / "chats.db").read_bytes() == b"\0" * 8192


def test_an_archive_of_a_damaged_database_is_not_staged(data, monkeypatch):
    """Archives from before the check in create_archive can hold one: its checksums are right."""
    raw = bytearray((data / "chats.db").read_bytes())
    raw[4096:] = os.urandom(len(raw) - 4096)
    real = backups._quick_check
    monkeypatch.setattr(backups, "_quick_check", lambda _db: None)
    (data / "chats.db").write_bytes(raw)
    row = backups.create_archive(PASS)
    monkeypatch.setattr(backups, "_quick_check", real)
    with pytest.raises(BackupError, match="integrity check"):
        backups.stage_restore(row["id"], PASS)
    assert not backups.pending_path().exists()


def test_a_backup_from_a_newer_version_says_update_first(data, monkeypatch):
    monkeypatch.setattr(backups, "__version__", "99.1.0")
    row = backups.create_archive(PASS)
    monkeypatch.undo()
    monkeypatch.setattr(config, "DATA_DIR", data)
    monkeypatch.setattr(config, "BACKUP_DIR", data / "backups")
    with pytest.raises(BackupError, match="Update DisPatch first") as e:
        backups.stage_restore(row["id"], PASS)
    assert e.value.code == "backup_newer_version" and not backups.pending_path().exists()


def test_choosing_another_backup_leaves_no_decrypted_copy_of_the_first(data, monkeypatch):
    row = backups.create_archive(PASS)
    stamps = iter(["20261222-000001", "20261222-000002"])
    monkeypatch.setattr(backups, "_stamp", lambda: next(stamps))
    backups.stage_restore(row["id"], PASS)
    backups.stage_restore(row["id"], PASS)
    assert [d.name for d in (data / "restore-staging").iterdir()] == ["20261222-000002"]
    backups.pending_path().write_text("{cut sho", encoding="utf-8")
    assert backups.cancel_pending() is True
    assert list((data / "restore-staging").iterdir()) == []


def test_a_header_asking_for_gigabytes_of_memory_is_refused(data, monkeypatch):
    p = _archive(backups.create_archive(PASS))
    raw, at = p.read_bytes(), len(backups.MAGIC)
    end = at + 2 + int.from_bytes(raw[at:at + 2], "big")
    hdr = backups.json.loads(raw[at + 2:end])
    hdr["kdf"]["n"] = 2 ** 30
    head = backups.json.dumps(hdr).encode()
    p.write_bytes(raw[:at] + len(head).to_bytes(2, "big") + head + raw[end:])
    monkeypatch.setattr(backups, "_derive", lambda *_a: pytest.fail("derived a key from it"))
    with pytest.raises(BackupError, match="header is unreadable"):
        backups.read_archive(p, PASS)


def test_the_offline_restore_refuses_while_the_server_runs_and_explains_failures(data, monkeypatch, capsys):
    row = backups.create_archive(PASS)
    pw = data / "pass.txt"
    pw.write_text(PASS, encoding="utf-8")
    cmd = ["restore", str(_archive(row)), "--passphrase-file", str(pw)]
    monkeypatch.setattr(backups, "server_running", lambda: True)
    _chats(data / "chats.db", "tomorrow")
    assert backups.main(cmd) == 1
    assert "Stop it first" in capsys.readouterr().err and _title(data / "chats.db") == "tomorrow"
    monkeypatch.setattr(backups, "server_running", lambda: False)
    pw.write_text("not the passphrase", encoding="utf-8")
    assert backups.main(cmd) == 1
    assert capsys.readouterr().err.startswith("error: The passphrase is wrong")
    assert not list((data / "restore-staging").iterdir())


def test_server_running_sees_another_process_lock(data):
    import subprocess
    import sys
    assert backups.server_running() is False
    code = ("import sys; sys.path.insert(0, sys.argv[2])\nfrom pathlib import Path\nfrom app import _filelock\n"
            "p = Path(sys.argv[1]); fh = p.open('w'); _filelock.try_lock_exclusive(fh, p)\n"
            "print('held', flush=True); sys.stdin.read()")
    root = str(backups.Path(backups.__file__).parents[1])
    with subprocess.Popen([sys.executable, "-c", code, str(data / ".instance.lock"), root],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
        assert proc.stdout.readline().strip() == "held"
        assert backups.server_running() is True
        proc.stdin.close()
        proc.wait(10)
    assert backups.server_running() is False


# --------------------------------------------------------------------------- #
# The server will not start
# --------------------------------------------------------------------------- #


def test_a_damaged_database_names_the_copy_to_use_and_that_command_works(data, caplog, monkeypatch, capsys):
    import asyncio
    import shlex

    from app import main
    root = backups.backup_root()
    root.mkdir()
    _chats(root / "chats-20261220-000000.db", "two days ago")
    (root / "chats-20261221-000000.db").write_bytes(b"SQLite format 3\0" + b"\xff" * 5000)
    os.utime(root / "chats-20261220-000000.db", (1000, 1000))
    (data / "chats.db").write_bytes(b"\0garbage" * 1000)

    async def start():
        async with main.lifespan(main.app):
            pass
    with pytest.raises(sqlite3.DatabaseError):
        asyncio.run(start())
    last = caplog.records[-1].getMessage()
    assert "is damaged. Nothing was deleted" in last and "chats-20261220-000000.db" in last
    cmd = shlex.split(last.split("run: python -m app.backups ")[1].split(" - the damaged")[0].replace("\\", "/"))
    monkeypatch.setattr(backups, "server_running", lambda: False)
    assert cmd[0] == "--data-dir" and backups.main(cmd[2:]) == 0
    assert _title(data / "chats.db") == "two days ago"


@pytest.mark.parametrize("error, says", [("attempt to write a readonly database", "write access"),
                                         ("database or disk is full", "Free some space"),
                                         ("database is locked", "Another program")])
def test_other_database_trouble_is_not_called_damage(data, error, says):
    text = backups.startup_advice(sqlite3.OperationalError(error))
    assert says in text and "is damaged" not in text


def test_an_unrelated_failure_gets_no_advice(data):
    assert backups.startup_advice(ValueError("something else")) == ""


def test_a_failing_schedule_is_told_not_only_logged(world, monkeypatch):
    from app import settings_store
    owner = world.create_owner()
    settings_store.set_many({"system.encrypted_backup_enabled": True,
                             "system.backup_passphrase": PASS})

    def full(*_a, **_k):
        raise BackupError("backup_disk_full", "There is not enough free space for a backup", 507)
    real = backups.create_archive
    monkeypatch.setattr(backups, "create_archive", full)
    with pytest.raises(BackupError):
        backups._scheduled_pass()
    assert "free space" in owner.get("/api/backups").json()["schedule"]["last_error"]["message"]
    health = owner.get("/api/health").json()
    assert health["scheduled_backup_ok"] is False and health["status"] == "ok"
    monkeypatch.setattr(backups, "create_archive", real)
    backups._scheduled_pass()
    assert owner.get("/api/backups").json()["schedule"]["last_error"] is None
    assert owner.get("/api/health").json()["scheduled_backup_ok"] is True


@pytest.mark.parametrize("name", ["store.db", "store.sqlite", "store.sqlite3"])
def test_an_apps_database_restores_without_the_old_write_ahead_log(data, name):
    """An app names its own database. Its newest rows are in the archive, and a -wal left beside
    the one being replaced must not be read into the restored one."""
    path = data / "apps-data" / "notes" / name
    path.parent.mkdir(parents=True)
    con = sqlite3.connect(path)
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA wal_autocheckpoint=0")
    con.execute("CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT)")
    con.execute("INSERT INTO threads VALUES ('t1', 'in the archive')")
    con.commit()
    row = backups.create_archive(PASS)
    con.execute("UPDATE threads SET title='later'")
    con.commit()
    wal = path.with_name(name + "-wal")
    kept = wal.read_bytes()
    con.close()
    wal.write_bytes(kept)                                      # what a killed server leaves
    backups.stage_restore(row["id"], PASS)
    assert backups.apply_pending_restore()["applied"]
    assert not wal.exists() and _title(path) == "in the archive"


def _wal_database(path, first, later):
    """A database whose newest row is only in its -wal, as after a killed server."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.unlink(missing_ok=True)
    con = sqlite3.connect(path)
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA wal_autocheckpoint=0")
    con.execute("CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT)")
    con.execute("INSERT INTO threads VALUES ('t1', ?)", (first,))
    con.commit()
    con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    con.execute("UPDATE threads SET title=?", (later,))
    con.commit()
    wal = path.with_name(path.name + "-wal")
    main, log = path.read_bytes(), wal.read_bytes()
    con.close()
    path.write_bytes(main)
    wal.write_bytes(log)


@pytest.mark.parametrize("rel", ["advisor.db", "apps-data/jobs/jobs.db", "apps-data/jobs/store"])
def test_the_copy_before_a_restore_has_the_newest_rows(data, rel):
    """The restore removes the -wal of the file it replaces; the copy it made first was of the
    plain file, so rows that were only in the -wal were nowhere any more."""
    path = data / rel
    _wal_database(path, "old", "old")
    row = backups.create_archive(PASS)
    _wal_database(path, "old", "the newest row")
    backups.stage_restore(row["id"], PASS)
    done = backups.apply_pending_restore()
    assert done["applied"] and _title(path) == "old"
    pre = next(backups.backup_root().glob("pre-restore-*"))
    assert _title(pre / rel) == "the newest row"


def test_an_app_database_of_any_name_is_archived_with_its_newest_rows(data):
    _wal_database(data / "apps-data" / "jobs" / "store", "old", "the newest row")
    p = _archive(backups.create_archive(PASS))
    backups.read_archive(p, PASS, extract_to=data / "out")
    assert _title(data / "out" / "apps-data" / "jobs" / "store") == "the newest row"
    assert not (data / "out" / "apps-data" / "jobs" / "store-wal").exists()


def test_a_damaged_side_database_does_not_stop_the_backup_of_the_chats(data):
    (data / "advisor.db").write_bytes(b"SQLite format 3\x00" + b"junk" * 2000)
    p = _archive(backups.create_archive(PASS))
    backups.read_archive(p, PASS, extract_to=data / "out")
    assert _title(data / "out" / "chats.db") == "today"
    assert (data / "out" / "advisor.db").read_bytes() == (data / "advisor.db").read_bytes()


@pytest.fixture
def scheduled(data, monkeypatch):
    from app import secret_store, settings_store
    monkeypatch.setenv("DISPATCH_SECRET_STORE", "file")
    secret_store.reset_for_tests()
    values = {"system.encrypted_backup_enabled": True, "system.encrypted_backup_interval_hours": 0,
              "system.encrypted_backup_keep": 1}
    monkeypatch.setattr(settings_store, "get", lambda k, d=None: values.get(k, d))
    monkeypatch.setattr(backups, "_schedule_error", None)
    secret_store.put(backups.PASSPHRASE_REF, PASS)
    secret_store.put("connection.one", "value-number-one")
    assert backups.run_scheduled_once()
    yield data / "agents" / "secrets.json"
    secret_store.reset_for_tests()


@pytest.mark.parametrize("fault", ["damaged", "unreadable"])
def test_the_schedule_never_replaces_a_passphrase_it_could_not_read(scheduled, monkeypatch, fault):
    """"No passphrase" and "cannot tell" were one answer: a key was generated over the Owner's, and
    archives that lack every stored key pushed out the ones that had them."""
    from pathlib import Path
    before, had = scheduled.read_bytes(), sorted(backups.archive_dir().glob("*.dpbk"))
    held = before[:-3] if fault == "damaged" else before
    scheduled.write_bytes(held)
    with monkeypatch.context() as m:
        if fault == "unreadable":
            real = Path.read_bytes

            def busy(self):
                if self == scheduled:
                    raise OSError(24, "Too many open files")
                return real(self)
            m.setattr(Path, "read_bytes", busy)
        with pytest.raises(BackupError) as e:
            backups._scheduled_pass()
    assert e.value.code == "backup_keys_unreadable" and backups.schedule_error()["message"] == str(e.value)
    assert scheduled.read_bytes() == held
    assert sorted(backups.archive_dir().glob("*.dpbk")) == had


@pytest.mark.parametrize("nth", range(1, 9))
def test_no_single_failed_read_costs_the_passphrase_or_a_key(scheduled, monkeypatch, nth):
    """Each read of the key file fails once, alone: the backup is refused, or whole."""
    from pathlib import Path
    before, calls, real = scheduled.read_bytes(), [0], Path.read_bytes

    def flaky(self):
        if self == scheduled:
            calls[0] += 1
            if calls[0] == nth:
                raise OSError(24, "Too many open files")
        return real(self)
    had = set(backups.archive_dir().glob("*.dpbk"))
    with monkeypatch.context() as m:
        m.setattr(Path, "read_bytes", flaky)
        try:
            row = backups.run_scheduled_once()
        except BackupError as e:
            assert e.code == "backup_keys_unreadable"
            row = None
    assert scheduled.read_bytes() == before
    if row is None:
        assert set(backups.archive_dir().glob("*.dpbk")) == had
    else:
        import json
        out = scheduled.parent.parent / f"out{nth}"
        backups.read_archive(_archive(row), PASS, extract_to=out)
        assert json.loads((out / "secrets.json").read_text())["connection.one"] == "value-number-one"


def test_back_up_now_does_not_replace_a_passphrase_it_cannot_read(world, monkeypatch):
    from app import secret_store
    monkeypatch.setenv("DISPATCH_SECRET_STORE", "file")
    secret_store.reset_for_tests()
    owner = world.create_owner()
    secret_store.put(backups.PASSPHRASE_REF, PASS)
    path = config.DATA_DIR / "agents" / "secrets.json"
    broken = path.read_bytes()[:-2]
    path.write_bytes(broken)
    r = owner.post("/api/backups", json={})
    assert r.status_code == 503 and r.json()["error"]["code"] == "backup_keys_unreadable", r.text
    assert path.read_bytes() == broken and not list(path.parent.glob("*.damaged-*"))
    secret_store.reset_for_tests()
