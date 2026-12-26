"""Every generated-image source, the in-use set, and the expiry plan (BUILD-PLAN-v2 1.13.6).

One place answers three questions for the image-retention rule and the orphan sweep:

* **What images does DisPatch generate?** :data:`WRITERS` lists every code path that writes
  one (found with a sweep over ``image_jobs``, ``image_providers``, ``imagestudio``,
  ``reactions``, ``avatar_pool``, ``avatar_snapshots`` and ``apps/*``), and says which kinds the
  retention rule covers. Each covered writer has one *source* here that yields
  :class:`ImageAsset` rows.
* **Which of them are still in use?** :func:`plan_expiry` never lists a current avatar, the
  unfired reaction shelf, the ready avatar pool, a picture a message newer than the cutoff
  still shows, a picture a queued or running job reads, or anything under ``static/``.
* **What would happen?** :func:`plan_expiry` is the dry run; :func:`execute_expiry` performs
  exactly that plan (a test proves preview == job on the same data). Expired files move to
  ``<data>/trash/images-<date>/<path under the data dir>`` (an instant rename on one
  filesystem) and their name goes into ``media_expired``; :func:`restore_images` puts them
  back, :func:`purge_trash` deletes them after the hold.

Only pictures DisPatch itself recorded as generated are ever expired. A file in ``media/``
that no generator recorded (an upload, a pasted picture, an agent's attachment) is *not* an
asset here and is never touched by the retention rule.

Age basis: an image is aged out when ``max(file time, newest message that shows it)`` is older
than the cutoff, so a picture in an active conversation is not stripped from under it.

Reference keys (table ``media_refs``): a ``/media/<name>`` file is keyed by ``<name>``; a fired
reaction image is keyed ``reaction:<reaction id>``. :func:`scan_refs` keeps the table current
from new messages only (a stored rowid watermark), so the nightly cost follows the day's
messages and not the whole table.
"""

from __future__ import annotations

import calendar
import contextlib
import json
import logging
import mimetypes
import os
import re
import shutil
import sqlite3
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .media_address import MediaRefs, read_database

log = logging.getLogger("local-chat.maintenance.media")

IMAGE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp"})

#: Every kind the retention rule covers.
KINDS = ("reaction_spent", "imagestudio", "chat_pic", "image_job", "avatar_pool_spent", "avatar_snapshot")

#: Why an otherwise aged-out picture is kept (the keys of ``protected`` in the preview), plus the
#: in-use sets that are never even considered.
PROTECT_REFERENCED = "referenced_recently"
PROTECT_ACTIVE_JOB = "active_job"
PROTECT_SHELF = "unfired_reaction_shelf"
PROTECT_POOL_READY = "avatar_pool_ready"
PROTECT_AVATARS = "current_avatars"
PROTECT_SNAPSHOT = "avatar_snapshot_in_use"

#: The writers found by the sweep. ``covered`` says whether the retention rule expires what it
#: writes; ``why`` is the reason for a writer that is left alone.
WRITERS: tuple[dict[str, Any], ...] = (
    {"writer": "image_jobs / main._deliver_image_job", "writes": "media/<uuid>.<ext> (chat [[pic:]] output)",
     "kind": "chat_pic", "covered": True},
    {"writer": "apps/imagestudio/backend._store", "writes": "media/<uuid>.<ext> + apps-data/imagestudio/images.jsonl",
     "kind": "imagestudio", "covered": True},
    {"writer": "reactions.pool_consume / pool_common.retire", "writes": "reactions/spent/<mood>/<file> (fired pool image)",
     "kind": "reaction_spent", "covered": True},
    {"writer": "avatar_pool._burn", "writes": "avatar-pool/<bot>/spent/* (burnt pairs)",
     "kind": "avatar_pool_spent", "covered": True},
    {"writer": "avatar_snapshots.snapshot_id", "writes": "avatar-snapshots/<hash>.<ext> (+ -full, -thumb)",
     "kind": "avatar_snapshot", "covered": True, "note": "only snapshots no thread references"},
    {"writer": "reactions.pool_publish / avatar_pool top-up (image CLI)", "writes": "reactions/moods-<bot>/<mood>/*, avatar-pool/<bot>/ready/*",
     "kind": None, "covered": False, "why": "the unfired shelf and ready pool are in use by definition"},
    {"writer": "profile_avatars.set_avatar (people_api)", "writes": "profile-avatars/<profile>-<hash>.webp",
     "kind": None, "covered": False, "why": "a profile's current picture, deleted with the profile; find_orphans never scans this folder"},
    {"writer": "reactions.add / starter pack", "writes": "reactions/pack/*, reactions/builtin/*",
     "kind": None, "covered": False, "why": "the household reaction library, not generated output"},
    {"writer": "main avatar upload / profiles_service avatar / firstrun", "writes": "avatars/*",
     "kind": None, "covered": False, "why": "current avatars of bots and profiles"},
    {"writer": "bot_rigs.save / bot_rigs.copy", "writes": "bot-rigs/<bot>.json (a talking character, pictures inside)",
     "kind": None, "covered": False, "why": "a bot's current talking character, deleted with the bot"},
    {"writer": "main._ingest_content_media / _stream_upload", "writes": "media/<uuid>.<ext> (uploads, agent attachments)",
     "kind": None, "covered": False, "why": "not generated by DisPatch: never expired"},
)

_REACTION_ID_RE = re.compile(r'"reaction_id"\s*:\s*"([^"]{1,120})"')


# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #


def months_ago(now: datetime, months: int) -> datetime:
    """``now`` minus whole calendar months (day clamped to the month's length)."""
    y, m = now.year, now.month - int(months)
    while m <= 0:
        m += 12
        y -= 1
    day = min(now.day, calendar.monthrange(y, m)[1])
    return now.replace(year=y, month=m, day=day)


def _epoch(text: str | None) -> float:
    """An ISO timestamp (naive means UTC) as epoch seconds; 0.0 for anything unreadable."""
    if not text:
        return 0.0
    try:
        d = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return 0.0
    if d.tzinfo is None:
        d = d.replace(tzinfo=UTC)
    return d.timestamp()


def _iso(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, UTC).isoformat(timespec="seconds")


def _chunks(items: list, n: int) -> Iterator[list]:
    for i in range(0, len(items), n):
        yield items[i:i + n]


def _marks(n: int) -> str:
    return ",".join("?" * n)


def _is_image(name: str) -> bool:
    return Path(name).suffix.lower() in IMAGE_EXTS


def _data(data_dir: Path | str | None) -> Path:
    if data_dir is not None:
        return Path(data_dir)
    from . import config
    return Path(config.DATA_DIR)


def _walk_files(root: Path) -> Iterator[os.DirEntry]:
    """Every regular file under ``root`` (iterative, symlinks not followed)."""
    stack = [root]
    while stack:
        d = stack.pop()
        try:
            with os.scandir(d) as it:
                for e in it:
                    try:
                        if e.is_dir(follow_symlinks=False):
                            stack.append(Path(e.path))
                        elif e.is_file(follow_symlinks=False):
                            yield e
                    except OSError:
                        continue
        except OSError:
            continue


# --------------------------------------------------------------------------- #
# Schema (idempotent; the same DDL migration 011 carries, plus the two helper tables)
# --------------------------------------------------------------------------- #

#: ``generated_media`` (which /media files DisPatch generated) is part of
#: ``database.SCALE_SCHEMA`` since INT-3a, so migration 011 creates it and reconciles an early
#: copy like the other 011 tables. Kept as a name for callers.
GENERATED_DDL = ""


def ensure_schema(con: sqlite3.Connection) -> None:
    """The 011 tables (``database.SCALE_SCHEMA``, IF NOT EXISTS; ``generated_media`` included)."""
    from . import database
    con.executescript(database.SCALE_SCHEMA)


def state_get(con: sqlite3.Connection, key: str, default: str | None = None) -> str | None:
    row = con.execute("SELECT value FROM maintenance_state WHERE key=?", (key,)).fetchone()
    return row[0] if row else default


def state_set(con: sqlite3.Connection, key: str, value: str) -> None:
    con.execute("INSERT INTO maintenance_state(key,value) VALUES(?,?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, str(value)))


# --------------------------------------------------------------------------- #
# The reference index (media_refs) and the generated-media record
# --------------------------------------------------------------------------- #


def extract_refs(content: str | None, media_url: str | None, metadata: str | None) -> set[str]:
    """Reference keys a message shows: ``<name>`` for each ``/media/<name>`` (the same reading the
    011 backfill uses, ``database.media_names_in``) and ``reaction:<id>`` for a reaction trace."""
    from . import database
    out = set(database.media_names_in(content, media_url, metadata))
    if metadata and "reaction_id" in metadata:
        out.update(f"reaction:{r}" for r in _REACTION_ID_RE.findall(metadata))
    return out


def _txn(con: sqlite3.Connection):
    """One short write transaction (the task's connections are autocommit, so without this a loop
    of single-row writes is one commit per row: slow, and it starves other writers)."""
    return _Txn(con)


class _Txn:
    def __init__(self, con: sqlite3.Connection) -> None:
        self.con = con

    def __enter__(self) -> sqlite3.Connection:
        self.con.execute("BEGIN IMMEDIATE")
        return self.con

    def __exit__(self, exc_type, exc, tb) -> bool:
        self.con.execute("ROLLBACK" if exc_type else "COMMIT")
        return False


def _upsert_refs(con: sqlite3.Connection, refs: dict[str, str]) -> None:
    if not refs:
        return
    con.executemany(
        "INSERT INTO media_refs(name,last_ref_at) VALUES(?,?) "
        "ON CONFLICT(name) DO UPDATE SET last_ref_at=MAX(last_ref_at, excluded.last_ref_at)",
        list(refs.items()))


def backfill_reaction_refs(con: sqlite3.Connection, *, chunk: int = 5000, sleep: float = 0.0) -> int:
    """One time: fold every reaction trace's id into ``media_refs`` (``reaction:<id>``). Migration
    011 backfilled the ``/media`` names only, and the rowid watermark it left would never revisit an
    old trace. Resumable (its own cursor); marks itself done."""
    if state_get(con, "media_refs.reactions_done") == "1":
        return 0
    last = int(state_get(con, "media_refs.reactions_rowid", "0") or 0)
    found = 0
    while True:
        rows = con.execute(
            "SELECT rowid, created_at, metadata FROM messages WHERE rowid > ? AND instr(metadata,'reaction_id') > 0 "
            "ORDER BY rowid LIMIT ?", (last, chunk)).fetchall()
        if not rows:
            break
        refs: dict[str, str] = {}
        for _rowid, created, metadata in rows:
            for key in extract_refs(None, None, metadata):
                if created and created > refs.get(key, ""):
                    refs[key] = created
        last = rows[-1][0]
        with _txn(con):
            _upsert_refs(con, refs)
            state_set(con, "media_refs.reactions_rowid", str(last))
        found += len(refs)
        if len(rows) < chunk:
            break
        if sleep:
            time.sleep(sleep)
    state_set(con, "media_refs.reactions_done", "1")
    return found


def scan_refs(con: sqlite3.Connection, *, chunk: int = 5000, sleep: float = 0.0,
              recheck_tail: int = 20000, deadline: float | None = None) -> dict[str, int]:
    """Bring ``media_refs`` up to date from messages added since the stored rowid watermark.

    Also re-reads the newest ``recheck_tail`` rows and the output of image jobs updated since
    the last scan, because an image job rewrites an *older* message when its picture arrives.
    Resumable: the watermark moves after every chunk. A watermark above the table's highest
    rowid (VACUUM can renumber) restarts from zero."""
    backfill_reaction_refs(con, chunk=chunk, sleep=sleep)
    mx = con.execute("SELECT COALESCE(MAX(rowid),0) FROM messages").fetchone()[0]
    wm = int(state_get(con, "media_refs.rowid", "0") or 0)
    if wm > mx:
        wm = 0
    scanned = noted = 0
    start = max(0, min(wm, mx - recheck_tail)) if recheck_tail else wm
    pos = start
    while True:
        rows = con.execute(
            "SELECT rowid, created_at, media_url, content, metadata FROM messages "
            "WHERE rowid > ? AND (media_url IS NOT NULL OR instr(content,'/media/') > 0 "
            "OR instr(metadata,'/media/') > 0 OR instr(metadata,'reaction_id') > 0) "
            "ORDER BY rowid LIMIT ?", (pos, chunk)).fetchall()
        if not rows:
            pos = mx
            break
        refs: dict[str, str] = {}
        for _rowid, created, media_url, content, metadata in rows:
            for key in extract_refs(content, media_url, metadata):
                if created and created > refs.get(key, ""):
                    refs[key] = created
        pos = rows[-1][0]
        last_chunk = len(rows) < chunk
        with _txn(con):
            _upsert_refs(con, refs)
            state_set(con, "media_refs.rowid", str(max(wm, mx if last_chunk else pos)))
        noted += len(refs)
        scanned += len(rows)
        if last_chunk:
            pos = max(pos, mx)
            break
        if sleep:
            time.sleep(sleep)
        if deadline and time.monotonic() > deadline:
            return {"scanned": scanned, "refs": noted, "complete": 0}
    state_set(con, "media_refs.rowid", str(max(wm, pos, mx)))     # nothing left to read: one tiny write
    # image jobs rewrite their (older) placeholder message when the picture arrives
    since = state_get(con, "media_refs.jobs_at", "")
    try:
        jobs = con.execute(
            "SELECT j.media_url, COALESCE(m.created_at, j.updated_at), j.updated_at FROM image_jobs j "
            "LEFT JOIN messages m ON m.id = j.message_id "
            "WHERE j.state='done' AND j.media_url IS NOT NULL AND j.updated_at > ?", (since,)).fetchall()
    except sqlite3.OperationalError:
        jobs = []
    if jobs:
        refs = {}
        for url, at, _upd in jobs:
            for key in extract_refs(None, url, None):
                refs[key] = max(at or "", refs.get(key, ""))
        with _txn(con):
            _upsert_refs(con, refs)
            state_set(con, "media_refs.jobs_at", max(j[2] for j in jobs))
    return {"scanned": scanned, "refs": noted, "complete": 1}


def _studio_ledger(data: Path) -> Path:
    return data / "apps-data" / "imagestudio" / "images.jsonl"


def read_studio_ledger(data: Path) -> list[dict]:
    rows: list[dict] = []
    try:
        with _studio_ledger(data).open(encoding="utf-8") as f:
            for line in f:
                with contextlib.suppress(ValueError):
                    row = json.loads(line)
                    if isinstance(row, dict) and row.get("url"):
                        rows.append(row)
    except OSError:
        pass
    return rows


def sync_generated(con: sqlite3.Connection, data: Path) -> int:
    """Record every generated ``/media`` file (finished image jobs, the Image Studio ledger)."""
    try:
        jobs = con.execute("SELECT media_url, updated_at FROM image_jobs "
                           "WHERE state='done' AND media_url IS NOT NULL").fetchall()
    except sqlite3.OperationalError:
        jobs = []
    rows: list[tuple] = []
    for url, at in jobs:
        for name in MediaRefs(url).names:
            rows.append((name, "chat_pic", at or "", None))
    for row in read_studio_ledger(data):
        for name in MediaRefs(str(row.get("url") or "")).names:
            rows.append((name, "imagestudio", str(row.get("created_at") or ""),
                         row.get("owner_profile_id")))
    if not rows:
        return 0
    added = 0
    for chunk in _chunks(rows, 2000):
        with _txn(con):
            before = con.total_changes
            con.executemany("INSERT OR IGNORE INTO generated_media(name,kind,created_at,owner) VALUES(?,?,?,?)", chunk)
            added += con.total_changes - before
    return added


# --------------------------------------------------------------------------- #
# Assets
# --------------------------------------------------------------------------- #


@dataclass
class ImageAsset:
    path: Path
    kind: str
    created_at: float                     # epoch seconds (file time)
    owner: str | None = None
    refs: tuple[str, ...] = ()            # media_refs keys that show it
    size: int = 0
    name: str = ""                        # the key in media_expired
    rel: str = ""                         # path under the data dir ('/'-separated), for the trash
    protect: str | None = None            # set by plan_expiry when kept
    group: tuple = field(default_factory=tuple)   # sibling files that go with it (avatar pairs)


def _rel(data: Path, p: Path) -> str:
    return p.relative_to(data).as_posix()


def _reaction_ref_keys(mood: str, path: Path) -> tuple[str, ...]:
    try:
        from . import reactions
        ids = {reactions.pool_file_id(mood, path.name), reactions.pool_file_id(mood.lower(), path.name)}
        with contextlib.suppress(Exception):
            ids.add(reactions._disambiguated(mood, path))
            ids.add(reactions._disambiguated(mood.lower(), path))
    except Exception:       # pragma: no cover - reactions import problems must not stop maintenance
        return ()
    return tuple(f"reaction:{i}" for i in sorted(ids))


def iter_reaction_spent(data: Path) -> Iterator[ImageAsset]:
    root = data / "reactions" / "spent"
    for e in _walk_files(root):
        if not _is_image(e.name):
            continue
        p = Path(e.path)
        try:
            st = e.stat(follow_symlinks=False)
        except OSError:
            continue
        mood = p.parent.name
        yield ImageAsset(p, "reaction_spent", st.st_mtime, None, _reaction_ref_keys(mood, p),
                         st.st_size, _rel(data, p), _rel(data, p))


def iter_generated_media(con: sqlite3.Connection, data: Path) -> Iterator[ImageAsset]:
    media = data / "media"
    rows = con.execute("SELECT name, kind, created_at, owner FROM generated_media").fetchall()
    for name, kind, _created_at, owner in rows:
        p = media / name
        try:
            st = p.stat()
        except OSError:
            continue
        if not p.is_file() or not _is_image(name):
            continue
        yield ImageAsset(p, kind if kind in KINDS else "chat_pic", st.st_mtime, owner, (name,),
                         st.st_size, name, _rel(data, p))


def iter_avatar_pool_spent(data: Path) -> Iterator[ImageAsset]:
    root = data / "avatar-pool"
    try:
        bots = [d for d in root.iterdir() if d.is_dir() and not d.name.startswith(".")]
    except OSError:
        return
    for bot in bots:
        for e in _walk_files(bot / "spent"):
            if not _is_image(e.name):
                continue
            p = Path(e.path)
            try:
                st = e.stat(follow_symlinks=False)
            except OSError:
                continue
            yield ImageAsset(p, "avatar_pool_spent", st.st_mtime, None, (), st.st_size,
                             _rel(data, p), _rel(data, p))


def _snapshot_stem(name: str) -> str:
    stem = Path(name).stem
    for suf in ("-full", "-thumb", "-face"):
        if stem.endswith(suf):
            return stem[: -len(suf)]
    return stem


def iter_unreferenced_snapshots(con: sqlite3.Connection, data: Path) -> tuple[list[ImageAsset], int]:
    """Thread avatar snapshots no thread points at, and how many are in use."""
    root = data / "avatar-snapshots"
    try:
        used = {_snapshot_stem(r[0]) for r in con.execute(
            "SELECT DISTINCT avatar_snapshot FROM threads WHERE avatar_snapshot IS NOT NULL AND avatar_snapshot != ''")}
    except sqlite3.OperationalError:
        return [], 0
    out: list[ImageAsset] = []
    in_use = 0
    try:
        entries = [e for e in os.scandir(root) if e.is_file(follow_symlinks=False) and not e.name.startswith(".")]
    except OSError:
        return [], 0
    for e in entries:
        if not _is_image(e.name):
            continue
        if _snapshot_stem(e.name) in used:
            in_use += 1
            continue
        try:
            st = e.stat(follow_symlinks=False)
        except OSError:
            continue
        p = Path(e.path)
        out.append(ImageAsset(p, "avatar_snapshot", st.st_mtime, None, (), st.st_size,
                              _rel(data, p), _rel(data, p)))
    return out, in_use


def _count_files(root: Path, *, images_only: bool = True) -> int:
    n = 0
    for e in _walk_files(root):
        if not images_only or _is_image(e.name):
            n += 1
    return n


def _active_job_names(con: sqlite3.Connection) -> set[str]:
    """``/media`` names a queued or running image job reads (a reference picture)."""
    names: set[str] = set()
    try:
        for (spec,) in con.execute("SELECT spec FROM image_jobs WHERE state IN ('queued','running')"):
            names.update(MediaRefs(spec).names)
    except sqlite3.OperationalError:
        pass
    return names


def _ref_times(con: sqlite3.Connection, assets: list[ImageAsset]) -> dict[str, float]:
    keys = sorted({k for a in assets for k in a.refs})
    out: dict[str, float] = {}
    for chunk in _chunks(keys, 500):
        for name, at in con.execute(
                f"SELECT name, last_ref_at FROM media_refs WHERE name IN ({_marks(len(chunk))})", chunk):
            out[name] = _epoch(at)
    return out


# --------------------------------------------------------------------------- #
# The plan (the dry run) and its execution
# --------------------------------------------------------------------------- #


@dataclass
class Plan:
    mode: str
    months: int | None
    cutoff: float | None
    candidates: list[ImageAsset] = field(default_factory=list)
    protected: dict[str, int] = field(default_factory=dict)

    def summary(self) -> dict:
        by_kind: dict[str, dict[str, int]] = {}
        oldest = newest = None
        for a in self.candidates:
            row = by_kind.setdefault(a.kind, {"count": 0, "bytes": 0})
            row["count"] += 1
            row["bytes"] += a.size
            oldest = a.created_at if oldest is None else min(oldest, a.created_at)
            newest = a.created_at if newest is None else max(newest, a.created_at)
        return {
            "mode": self.mode, "months": self.months,
            "cutoff": _iso(self.cutoff) if self.cutoff else None,
            "would_expire": {
                "count": len(self.candidates), "bytes": sum(a.size for a in self.candidates),
                "by_kind": by_kind},
            "protected": dict(sorted(self.protected.items())),
            "oldest": _iso(oldest) if oldest else None,
            "newest": _iso(newest) if newest else None,
        }


def plan_expiry(con: sqlite3.Connection, data_dir: Path | str | None, mode: str, months: int | None,
                now: datetime | None = None) -> Plan:
    """What the image rule would expire right now. Read-only apart from keeping the reference
    index current (``media_refs``) and the generated-media record. ``forever`` plans nothing."""
    data = _data(data_dir)
    now = now or datetime.now(UTC)
    if mode != "months" or not months:
        return Plan("forever", None, None)
    cutoff = months_ago(now, int(months)).timestamp()
    plan = Plan("months", int(months), cutoff)
    prot = plan.protected

    ensure_schema(con)
    scan_refs(con)
    sync_generated(con, data)
    assets: list[ImageAsset] = []
    assets.extend(iter_reaction_spent(data))
    assets.extend(iter_generated_media(con, data))
    assets.extend(iter_avatar_pool_spent(data))
    snaps, snap_in_use = iter_unreferenced_snapshots(con, data)
    assets.extend(snaps)
    already = {r[0] for r in con.execute("SELECT name FROM media_expired")}
    active = _active_job_names(con)
    times = _ref_times(con, assets)

    for a in assets:
        if a.name in already or a.created_at >= cutoff:
            continue
        ref = max((times.get(k, 0.0) for k in a.refs), default=0.0)
        if ref >= cutoff:
            prot[PROTECT_REFERENCED] = prot.get(PROTECT_REFERENCED, 0) + 1
            a.protect = PROTECT_REFERENCED
            continue
        if a.kind != "reaction_spent" and a.path.name in active:
            prot[PROTECT_ACTIVE_JOB] = prot.get(PROTECT_ACTIVE_JOB, 0) + 1
            a.protect = PROTECT_ACTIVE_JOB
            continue
        plan.candidates.append(a)

    # the in-use sets that are never even considered: counted so the card can say so
    shelf = sum(_count_files(d) for d in sorted((data / "reactions").glob("moods*")) if d.is_dir()) \
        if (data / "reactions").is_dir() else 0
    ready = sum(_count_files(d / "ready") for d in (data / "avatar-pool").iterdir()
                if d.is_dir() and not d.name.startswith(".")) if (data / "avatar-pool").is_dir() else 0
    avatars = _count_files(data / "avatars")
    for key, n in ((PROTECT_SHELF, shelf), (PROTECT_POOL_READY, ready), (PROTECT_AVATARS, avatars),
                   (PROTECT_SNAPSHOT, snap_in_use)):
        if n:
            prot[key] = prot.get(key, 0) + n
    plan.candidates.sort(key=lambda a: (a.created_at, a.rel))
    return plan


def trash_root(data: Path) -> Path:
    return data / "trash"


def trash_dir(data: Path, prefix: str, now: datetime | None = None) -> Path:
    return trash_root(data) / f"{prefix}-{(now or datetime.now(UTC)).strftime('%Y%m%d')}"


def _move_to_trash(src: Path, dest: Path) -> bool:
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists():
            dest = dest.with_name(f"{dest.stem}-{int(time.time())}{dest.suffix}")
        try:
            os.replace(src, dest)
        except OSError:
            shutil.move(str(src), str(dest))
        return True
    except FileNotFoundError:
        return False
    except OSError as e:
        log.warning("could not move %s to the trash: %s", src.name, e)
        return False


def execute_expiry(con: sqlite3.Connection, data_dir: Path | str | None, plan: Plan, *,
                   now: datetime | None = None, batch: int = 200, sleep: float = 0.02,
                   deadline: float | None = None) -> dict[str, Any]:
    """Expire exactly ``plan``'s candidates in bounded batches: record the name in
    ``media_expired`` first, then move the file into the dated trash folder."""
    data = _data(data_dir)
    now = now or datetime.now(UTC)
    tdir = trash_dir(data, "images", now)
    rows = nbytes = 0
    by_kind: dict[str, int] = {}
    for chunk in _chunks(plan.candidates, batch):
        con.execute("BEGIN IMMEDIATE")
        try:
            moved: list[ImageAsset] = []
            for a in chunk:
                con.execute("INSERT OR REPLACE INTO media_expired(name,expired_at,kind) VALUES(?,?,?)",
                            (a.name, _iso(now.timestamp()), a.kind))
                moved.append(a)
            con.execute("COMMIT")
        except Exception:
            con.execute("ROLLBACK")
            raise
        failed: list[str] = []
        for a in moved:
            if _move_to_trash(a.path, tdir / a.rel):
                rows += 1
                nbytes += a.size
                by_kind[a.kind] = by_kind.get(a.kind, 0) + 1
            elif a.path.exists():
                failed.append(a.name)
            # a file that vanished meanwhile: the expired row is still right
        if failed:
            con.executemany("DELETE FROM media_expired WHERE name=?", [(n,) for n in failed])
        if sleep:
            time.sleep(sleep)
        if deadline and time.monotonic() > deadline:
            break
    return {"rows": rows, "bytes": nbytes, "by_kind": by_kind, "trash": str(tdir)}


def restore_images(con: sqlite3.Connection, data_dir: Path | str | None, *, date: str | None = None,
                   names: list[str] | None = None) -> dict[str, int]:
    """Put expired pictures back from ``trash/images-<date>/`` (every dated folder when ``date`` is
    None) and drop their ``media_expired`` rows. ``names`` limits it to those names."""
    data = _data(data_dir)
    want = set(names) if names else None
    restored = skipped = 0
    root = trash_root(data)
    try:
        folders = sorted(d for d in root.iterdir() if d.is_dir() and d.name.startswith("images-")
                         and (date is None or d.name == f"images-{date}"))
    except OSError:
        folders = []
    for folder in folders:
        for e in _walk_files(folder):
            p = Path(e.path)
            rel = p.relative_to(folder).as_posix()
            name = p.name if rel.startswith("media/") else rel
            if want is not None and name not in want:
                continue
            dest = data / rel
            if dest.exists():
                skipped += 1
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.replace(p, dest)
            except OSError:
                shutil.move(str(p), str(dest))
            con.execute("DELETE FROM media_expired WHERE name=?", (name,))
            restored += 1
    return {"restored": restored, "skipped": skipped}


_TRASH_RE = re.compile(r"^(images|orphans)-(\d{8})$")


def purge_trash(data_dir: Path | str | None, *, images_days: int, orphans_days: int,
                now: datetime | None = None) -> dict[str, int]:
    """Delete trash folders older than their hold. Files go in bounded groups."""
    data = _data(data_dir)
    now = now or datetime.now(UTC)
    files = nbytes = 0
    root = trash_root(data)
    try:
        folders = [d for d in root.iterdir() if d.is_dir()]
    except OSError:
        return {"rows": 0, "bytes": 0}
    for d in folders:
        m = _TRASH_RE.match(d.name)
        if not m:
            continue
        try:
            made = datetime.strptime(m.group(2), "%Y%m%d").replace(tzinfo=UTC)
        except ValueError:
            continue
        hold = images_days if m.group(1) == "images" else orphans_days
        if (now - made).days < hold:
            continue
        for e in _walk_files(d):
            with contextlib.suppress(OSError):
                nbytes += e.stat(follow_symlinks=False).st_size
                os.unlink(e.path)
                files += 1
        shutil.rmtree(d, ignore_errors=True)
    return {"rows": files, "bytes": nbytes}


# --------------------------------------------------------------------------- #
# The orphan sweep
# --------------------------------------------------------------------------- #


def untracked_blobs(files_dir: Path, known: set[str]) -> list[tuple[str, Path]]:
    """``(stored_name, path)`` for every File Server blob with no row, sub-folders included.
    ``stored_name`` is the path under ``files_dir``. Half uploads are left out, as are hidden
    files inside sub-folders; linked folders are not entered."""
    out: list[tuple[str, Path]] = []
    for folder, dirs, names in os.walk(files_dir):
        top = Path(folder) == files_dir
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        for n in sorted(names):
            p = Path(folder) / n
            rel = p.relative_to(files_dir).as_posix()
            if n.endswith(".part") or (not top and n.startswith(".")) or rel in known or not p.is_file():
                continue
            out.append((rel, p))
    return out


#: A blob younger than this may be an upload whose row is about to be written.
ADOPT_MIN_AGE_S = 600


def adopt_untracked(con: sqlite3.Connection, data_dir: Path | str | None, *, owner_id: str | None,
                    now: datetime | None = None) -> int:
    """Give every row-less File Server blob its row (the nightly half of the boot sweep)."""
    from . import database
    files_dir = _data(data_dir) / "files"
    cutoff = (now or datetime.now(UTC)).timestamp() - ADOPT_MIN_AGE_S
    known = {r[0] for r in con.execute("SELECT stored_name FROM files")}
    n = 0
    for stored, p in untracked_blobs(files_dir, known):
        try:
            st = p.stat()
            if st.st_mtime > cutoff:
                continue
            n += con.execute(
                "INSERT INTO files (id, name, stored_name, size, mime, created_at, source, owner_profile_id) "
                "SELECT ?, ?, ?, ?, ?, ?, 'fileserver', ? "
                "WHERE NOT EXISTS (SELECT 1 FROM files WHERE stored_name = ?)",
                (database.new_id(), p.name[:255], stored, st.st_size, mimetypes.guess_type(p.name)[0],
                 datetime.fromtimestamp(st.st_mtime, UTC).isoformat(), owner_id, stored)).rowcount
        except (OSError, UnicodeError, sqlite3.Error):
            log.exception("could not adopt an untracked file; it stays on disk")
    return n

#: A sweep that would move more than this share of a store (and more than the minimum count) reads
#: as a broken index, not as orphans: it refuses (the file-record sweep in main has the same guard).
ORPHAN_MAX_FRACTION = 0.2
ORPHAN_MIN_RECORDS = 200


_DATED_AVATAR = re.compile(r"\A(.+)-\d{4}-\d{2}-\d{2}(?:-.*)?\Z")


def _avatar_roots(names) -> set[str]:
    return {_snapshot_stem(n) for n in names if n}


def find_orphans(con: sqlite3.Connection, data_dir: Path | str | None, *, grace_days: int,
                 now: datetime | None = None) -> dict[str, Any]:
    """Blobs nothing refers to, older than the grace period:

    * ``media/`` files that no message, generated-media record, image-studio row, image job or
      ``files`` row shows (an upload nobody sent, a failed ingest);
    * ``avatars/`` files no bot or profile uses.

    Returns ``{"candidates": [(path, rel, bytes, store)], "refused": {store: reason}, "missing":
    [files rows whose blob is gone]}``. Rows whose blob is missing are reported, never deleted."""
    data = _data(data_dir)
    now = now or datetime.now(UTC)
    cutoff = now.timestamp() - grace_days * 86400
    out: dict[str, Any] = {"candidates": [], "refused": {}, "missing": []}

    def consider(store: str, root: Path, referenced: Callable[[str], bool], images_only: bool) -> None:
        total = 0
        found: list[tuple[Path, str, int]] = []
        for e in _walk_files(root):
            if images_only and not _is_image(e.name):
                continue
            if e.name.startswith(".") or e.name.endswith(".part"):
                continue
            total += 1
            try:
                st = e.stat(follow_symlinks=False)
            except OSError:
                continue
            if st.st_mtime > cutoff:
                continue
            p = Path(e.path)
            # the name under the store (media/ may nest: /media/feed/x.png is keyed "feed/x.png")
            if referenced(p.relative_to(root).as_posix()):
                continue
            found.append((p, _rel(data, p), st.st_size))
        if len(found) > ORPHAN_MIN_RECORDS and len(found) > total * ORPHAN_MAX_FRACTION:
            out["refused"][store] = f"{len(found)} of {total} files look unreferenced: that reads as a gap in the index, not as orphans"
            return
        out["candidates"].extend((p, rel, size, store) for p, rel, size in found)

    # ---- media/: referenced by a message, an image job, a generated record or the studio ledger.
    # A database or read error raises: the step then moves nothing.
    shown = read_database(con)
    try:
        shown.add((data / "apps-data" / "imagestudio" / "images.jsonl").read_bytes())
    except FileNotFoundError:
        pass

    def media_ok(name: str) -> bool:
        if shown.shows(name):
            return True
        for table in ("media_refs", "generated_media", "media_expired"):
            if con.execute(f"SELECT 1 FROM {table} WHERE name=?", (name,)).fetchone():
                return True
        return False

    consider("media", data / "media", media_ok, images_only=False)

    # ---- files/: never swept. A blob without a row is somebody's drop and is adopted
    # (adopt_untracked); here only the rows without a blob are reported.
    try:
        stored = {r[0] for r in con.execute("SELECT stored_name FROM files")}
    except sqlite3.OperationalError:
        stored = set()
    for name in sorted(stored):
        if name and not (data / "files" / name).exists():
            out["missing"].append(name)
            if len(out["missing"]) >= 200:
                break

    # ---- avatars/: only the data folder's own avatars (never the shipped fallback folder)
    try:
        from . import accounts, config
        if config.roster_problem():      # load_bots then answers with a stand-in roster, and
            raise RuntimeError("config.yaml cannot be read")      # every real picture looks unused
        used = set()
        bot_ids = set()
        for b in config.load_bots():
            used.add(getattr(b, "avatar", "") or "")
            bot_ids.add(b.id)
        for p in accounts.list_profiles():
            used.add(getattr(p, "avatar", "") or "")
        roots = _avatar_roots(Path(u).name for u in used)
    except Exception:
        out["refused"]["avatars"] = "the roster could not be read"
        roots = None
    if roots is not None:
        def avatar_in_use(n: str) -> bool:
            stem = _snapshot_stem(n)
            if stem in roots:
                return True
            # The avatar rotator's dated bank (<bot id>-YYYY-MM-DD-face/full.png) belongs to a
            # character that still exists: kept (whether old pairs are worth keeping is a choice
            # for the person, not for a sweep).
            m = _DATED_AVATAR.match(stem)
            return bool(m and m.group(1) in bot_ids)
        consider("avatars", data / "avatars", avatar_in_use, images_only=True)
    return out


def move_orphans(found: dict[str, Any], data_dir: Path | str | None, *, now: datetime | None = None,
                 batch: int = 200, sleep: float = 0.02) -> dict[str, int]:
    data = _data(data_dir)
    now = now or datetime.now(UTC)
    tdir = trash_dir(data, "orphans", now)
    rows = nbytes = 0
    cands = found.get("candidates", [])
    for chunk in _chunks(cands, batch):
        for p, rel, size, _store in chunk:
            if _move_to_trash(p, tdir / rel):
                rows += 1
                nbytes += size
        if sleep:
            time.sleep(sleep)
    return {"rows": rows, "bytes": nbytes}
