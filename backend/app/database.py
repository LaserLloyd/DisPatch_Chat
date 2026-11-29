"""SQLite persistence layer (async via aiosqlite).

A single shared connection is used: aiosqlite runs each connection on its own
worker thread and serialises operations through a queue, so one connection is
both safe and simplest for a single-user app. WAL mode keeps reads snappy.

Timestamps are stored as ISO-8601 UTC strings with a trailing offset so the
browser's `new Date(...)` parses them unambiguously (avoids the classic
"SQLite datetime('now') parsed as local time" bug).
"""

from __future__ import annotations

import asyncio
import contextlib
import json as _json
import logging
import re
import sqlite3
import uuid
from datetime import UTC, datetime, timedelta
from datetime import date as _date
from pathlib import Path
from typing import Any

import aiosqlite

from . import avatar_pool, avatar_snapshots, config
from .agents_store import SCHEMA as AGENTS_SCHEMA
from .models import MessageOut, ThreadOut

log = logging.getLogger("local-chat.database")

# Job Board revamp: columns added to `jobs` after the monthly-thread
# migration (see connect()). Kept in sync with the CREATE TABLE above.
JOBS_NEW_COLUMNS: tuple[tuple[str, str], ...] = (
    ("apply_by", "apply_by TEXT"),
    ("closed_reason", "closed_reason TEXT"),
    ("prev_state", "prev_state TEXT"),
    ("link_status", "link_status TEXT NOT NULL DEFAULT 'unknown'"),
    ("link_checked_at", "link_checked_at TEXT"),
    ("link_strikes", "link_strikes INTEGER NOT NULL DEFAULT 0"),
    ("link_signal", "link_signal TEXT"),
    ("facts", "facts TEXT NOT NULL DEFAULT '{}'"),
    ("fit_score", "fit_score INTEGER"),
    ("fit", "fit TEXT"),
    ("review_by", "review_by TEXT"),
)
JOB_UPDATABLE_COLUMNS = frozenset({
    "state", "prev_state", "closed_reason", "duplicate_of", "apply_by",
    "facts", "fit", "fit_score", "link_status", "link_checked_at",
    "link_strikes", "link_signal", "expires_at", "review_by",
})

SCHEMA = """
CREATE TABLE IF NOT EXISTS threads (
    id          TEXT PRIMARY KEY,
    bot_id      TEXT NOT NULL,
    title       TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'idle',
    is_archived INTEGER NOT NULL DEFAULT 0,
    is_pinned   INTEGER NOT NULL DEFAULT 0,
    -- 4.0 ownership: the profile this conversation belongs to (accounts.profiles.id).
    -- NULL only while an install has no Owner yet; read as the Owner. Server-side only.
    owner_profile_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_threads_bot_updated ON threads(bot_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_threads_updated ON threads(updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
    id          TEXT PRIMARY KEY,
    thread_id   TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    role        TEXT NOT NULL,
    content     TEXT NOT NULL,
    media_url   TEXT,
    created_at  TEXT NOT NULL,
    metadata    TEXT,
    -- 4.0 scale (011_scale): the thread's owner, copied so search can filter by owner inside
    -- the full-text index (ensure_owner_fts). Kept in step by add_message and the
    -- threads_owner_au trigger; never read for access decisions (the thread's owner is).
    owner_profile_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id, created_at);

-- One row per pool-enabled bot: the local date whose "daily face" slot has
-- been taken. The FIRST eligible thread of a day wears the bot's current
-- (daily) avatar; claiming is an UPDATE guarded on the stored date, so two
-- concurrent creations cannot both take the slot. See create_thread.
CREATE TABLE IF NOT EXISTS avatar_pool_daily (
    bot_id     TEXT PRIMARY KEY,
    used_date  TEXT NOT NULL DEFAULT ''
);

-- One row per transcript item the gap sweep has already accounted for.
--
-- The sweep's job is "deliver what the live paths missed", and it decided that
-- by comparing canonical text. Canonical text is a heuristic that has now
-- drifted from what persisting stores TWICE (rewritten media paths, stripped
-- reaction markers), and each drift turned the backstop into a duplicate
-- machine — the same reply re-posted every ten minutes for an hour. Identity
-- does not drift: an item this sweep has already looked at is not a gap,
-- whatever the text comparison thinks.
CREATE TABLE IF NOT EXISTS transcript_seen (
    item_id    TEXT PRIMARY KEY,
    thread_id  TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_transcript_seen_thread ON transcript_seen(thread_id);

CREATE TABLE IF NOT EXISTS files (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    size        INTEGER NOT NULL DEFAULT 0,
    mime        TEXT,
    created_at  TEXT NOT NULL,
    source      TEXT NOT NULL DEFAULT 'chat',
    -- 4.0 ownership: who put this file here (uploads: the caller; machine and agent
    -- drops: the Owner). NULL only while the install has no Owner. Server-side only.
    owner_profile_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_files_created ON files(created_at DESC);

-- Today's use of the daily spend caps for paid picture providers (image_spend.py): one row per
-- local day, scope ('install' or a profile id) and unit (usd | buzz | pictures:<provider>).
CREATE TABLE IF NOT EXISTS image_spend (
    day    TEXT NOT NULL,
    scope  TEXT NOT NULL,
    unit   TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (day, scope, unit)
);

-- Agent-fired image jobs (app/image_jobs.py). One row per request, created in
-- the same breath as the placeholder message it will eventually rewrite.
--
-- The row is the truth, not the worker's memory: a restart mid-render reads
-- this table back, resumes anything the rig still holds a job id for, and
-- fails out the rest. Without it a crash would leave "image pending…" in a
-- thread with nothing left alive to ever change it — the one outcome this
-- feature is not allowed to produce.
--
-- ON DELETE CASCADE from messages, not threads: deleting the placeholder
-- deletes the job, because the job exists only to edit that message.
CREATE TABLE IF NOT EXISTS image_jobs (
    id          TEXT PRIMARY KEY,
    message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    thread_id   TEXT NOT NULL,
    bot_id      TEXT NOT NULL,
    spec        TEXT NOT NULL,          -- ImageSpec.to_json()
    state       TEXT NOT NULL,          -- queued | running | done | failed | cancelled
    rig_job_id  TEXT,                   -- the image server's own id, once it has one
    error       TEXT,
    media_url   TEXT,
    -- Per-job bearer token for POST /api/image-jobs/<id>/callback. NULL when
    -- no callback origin is configured, and a NULL token can never match: the
    -- route refuses before comparing, so "callbacks off" is not a hole.
    callback_token TEXT,
    -- The rig's last reported {step, steps, percent}, as JSON. Advisory only —
    -- the poll remains the sole authority on state.
    progress    TEXT,
    -- The seed the rig chose, known at enqueue. Kept so "again, but…" can
    -- reproduce (or deliberately not reproduce) a picture later.
    seed        INTEGER,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_image_jobs_state ON image_jobs(state, created_at);

-- --------------------------------------------------------------------------- #
--  Jobs board (added 2026-09-14 — see plan §3; reshaped 2026-09-15 for the
--  monthly-threading board: jobs live inside per-month discussion threads).
--
--  Additive tables only — the bot id `jobboard` owns the surface, the same
--  `threads` + `messages` rows carry every job's chat, and these tables just
--  pin structured metadata + feedback to the thread_id. Drop the four tables
--  and the feature is gone.
--
--  Schema notes:
--  * `jobs.job_id` is the row's primary key — one row per JOB POSTING, NOT
--    one row per thread. Multiple jobs share the same monthly thread. The
--    row's `thread_id` points at the MONTHLY thread the job was posted into,
--    so a single chat shows every job posted in a given month and the
--    `messages` table holds the per-job announcement messages referenced by
--    `jobs.message_id`. (Initial 2026-09-14 design keyed `jobs` by
--    `thread_id`, which forced a per-job thread and made a "monthly
--    discussion" surface impossible without a schema change. Migration in
--    `_migrate_jobs_to_monthly_thread()` rebuilds the table for installs
--    that pre-date this change.)
--  * `jobs.seniority` lets the recommender rank against the profile's
--    seniority preference at score time without re-parsing titles.
--  * `jobs.tags` is a JSON-encoded list (32-tag cap, validated at the API
--    boundary). A separate `job_events` row logs every tag mutation so the
--    feedback loop can attribute changes (no UPDATE on `jobs.tags` in
--    isolation — that would silently swallow history).
--  * `job_feedback` is append-only: signals are added, never rewritten.
--    Profile recompute is a fold over this table ordered by created_at ASC;
--    the latest signal per `thread_id` wins (so an `undo` cleanly reverts the
--    prior signal). Source: plan §6.
--  * `job_profile` is a SINGLETON (id=1, CHECK). Recompute writes back into
--    the same row — the score function reads its current value. The
--    embedding centroids (yes_centroid, no_centroid) are NULL until ≥10
--    yes/applied feedbacks exist; the scorer falls back to tag-only mode
--    while the model is unavailable or the threshold isn't met.
--  * PRAGMA foreign_keys=ON is set in connect() above (line 174), so
--    ON DELETE CASCADE from threads will fire and tear down a job's
--    rows when a thread is removed.
-- --------------------------------------------------------------------------- #

CREATE TABLE IF NOT EXISTS jobs (
    job_id           TEXT PRIMARY KEY,
    thread_id        TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    message_id       TEXT,                            -- the announcement message in the monthly thread
    url              TEXT NOT NULL,
    title            TEXT NOT NULL,
    company          TEXT NOT NULL DEFAULT '',
    location         TEXT NOT NULL DEFAULT '',
    remote_type      TEXT NOT NULL DEFAULT 'unknown',  -- onsite|hybrid|remote|unknown
    seniority        TEXT NOT NULL DEFAULT 'unknown', -- unknown|junior|mid|senior|staff|principal
    salary_min       INTEGER,
    salary_max       INTEGER,
    salary_currency  TEXT NOT NULL DEFAULT 'USD',
    tags             TEXT NOT NULL DEFAULT '[]',       -- JSON array
    source_agent     TEXT NOT NULL DEFAULT '',
    source_run_id    TEXT,
    posted_at        TEXT,                            -- when the role was originally posted
    first_seen       TEXT NOT NULL,                   -- immutable: when WE first saw it
    last_seen        TEXT NOT NULL,                   -- refreshed on each repost detection
    brief            TEXT NOT NULL DEFAULT '',        -- LLM analysis
    state            TEXT NOT NULL DEFAULT 'pending', -- pending|yes|no|maybe|applied|closed (+ legacy archived|duplicate, read as closed)
    duplicate_of     TEXT,                            -- job_id of canonical when closed as a duplicate
    expires_at       TEXT,                            -- optional deadline for a Later (maybe) job (lazy, in-GET)
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    apply_by         TEXT,                            -- YYYY-MM-DD real application deadline
    closed_reason    TEXT,                            -- manual|past_due|posting_gone|filled|duplicate
    prev_state       TEXT,                            -- state before the latest change (one-level undo)
    link_status      TEXT NOT NULL DEFAULT 'unknown', -- unknown|live|dead|blocked
    link_checked_at  TEXT,
    link_strikes     INTEGER NOT NULL DEFAULT 0,
    link_signal      TEXT,
    facts            TEXT NOT NULL DEFAULT '{}',      -- JSON {values, source, evidence}
    fit_score        INTEGER,
    fit              TEXT,                            -- JSON fit dict
    review_by        TEXT                             -- ISO UTC: a pending job leaves To review after this
);
CREATE INDEX IF NOT EXISTS idx_jobs_thread ON jobs(thread_id);
-- NOTE: idx_jobs_message is deliberately NOT created here. On a pre-2026-09-15
-- database `jobs` still has `thread_id` as its PK and no `message_id` column,
-- and CREATE TABLE IF NOT EXISTS leaves that old table in place — so an index
-- on `message_id` here aborts startup before the migration below can run.
-- It is created in Database.connect() after _migrate_jobs_to_monthly_thread().
CREATE INDEX IF NOT EXISTS idx_jobs_state ON jobs(state, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_company ON jobs(company);
CREATE INDEX IF NOT EXISTS idx_jobs_updated ON jobs(updated_at DESC);

CREATE TABLE IF NOT EXISTS job_events (
    id          TEXT PRIMARY KEY,
    thread_id   TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    job_id      TEXT,                -- jobs.job_id (added 2026-09-15; the
                                     -- monthly-thread model keeps both
                                     -- the monthly thread and the per-job
                                     -- row, so the event has to be
                                     -- indexed on both)
    type        TEXT NOT NULL,       -- state_change|tag_added|tag_removed|comment|vote|repost|duplicate_detected|expired
    from_state  TEXT,
    to_state    TEXT,
    reason_tag  TEXT,                -- e.g. 'wrong_location','too_senior','company','compensation'
    comment     TEXT,
    actor       TEXT NOT NULL,       -- 'user:<id>' | 'agent:<id>' | 'system'
    payload     TEXT,                -- JSON, free-form
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_events_thread ON job_events(thread_id, created_at);
-- Same trap as idx_jobs_message above: `job_id` only exists on `job_events`
-- after the ALTER in connect(), so this index lives there. See connect().

CREATE TABLE IF NOT EXISTS job_feedback (
    id          TEXT PRIMARY KEY,
    thread_id   TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    job_id      TEXT,                -- jobs.job_id (added 2026-09-15)
    signal      TEXT NOT NULL,       -- 'vote_yes'|'vote_no'|'vote_maybe'|'applied'|'undo'
    reason_tag  TEXT,
    comment     TEXT,
    actor       TEXT NOT NULL,
    -- JSON snapshot of the candidate fields the recompute fold needs
    -- (tags, remote_type, company, location, salary_mid, seniority).
    -- Written by ``add_job_feedback`` so the recompute is a pure fold over
    -- this table — no joining back to ``jobs`` for the per-vote context.
    -- Added 2026-09-14 (was missing on first cut; the blocklist stayed
    -- empty because the recompute read ``payload=None`` for every row).
    payload     TEXT,
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_feedback_thread ON job_feedback(thread_id, created_at);
-- Same trap as idx_jobs_message above: `job_id` only exists on `job_feedback`
-- after the ALTER in connect(), so this index lives there. See connect().

CREATE TABLE IF NOT EXISTS job_profile (
    id              INTEGER PRIMARY KEY DEFAULT 1,   -- singleton; CHECK at the end
    tag_weights     TEXT NOT NULL DEFAULT '{}',      -- JSON: {tag: weight}
    company_blocklist TEXT NOT NULL DEFAULT '[]',    -- JSON array (normalized lowercase)
    location_blocklist TEXT NOT NULL DEFAULT '[]',   -- JSON array (normalized: "tokyo, jp" -> "tokyo")
    salary_history  TEXT NOT NULL DEFAULT '{}',      -- JSON: {band_0_50k: n, band_50_100k: n, ...}
    preferred_remote TEXT NOT NULL DEFAULT '{}',     -- JSON: {onsite: w, hybrid: w, remote: w}
    seniority_preference TEXT NOT NULL DEFAULT '{}', -- JSON: {junior: n, mid: n, senior: n, staff: n, principal: n}
    yes_centroid    BLOB,                            -- 384-dim float32; NULL until >=10 yes/applied
    no_centroid     BLOB,                            -- same shape
    duplicate_hashes TEXT NOT NULL DEFAULT '[]',     -- JSON: [{hash, thread_id, seen_at}] (rolling 500)
    reason_counts   TEXT NOT NULL DEFAULT '{}',      -- JSON: {reason_tag: count}
    yes_count       INTEGER NOT NULL DEFAULT 0,
    no_count        INTEGER NOT NULL DEFAULT 0,
    maybe_count     INTEGER NOT NULL DEFAULT 0,
    updated_at      TEXT NOT NULL,
    CHECK (id = 1)
);
"""



_READ_SQL = re.compile(r"\s*(SELECT|PRAGMA|VALUES)\b", re.IGNORECASE)


class _Rows:
    """A fully read result, shaped like the cursor the callers already use."""

    rowcount = -1
    lastrowid = None

    def __init__(self, rows: list) -> None:
        self._rows = list(rows)
        self._i = 0

    async def fetchone(self):
        if self._i >= len(self._rows):
            return None
        row = self._rows[self._i]
        self._i += 1
        return row

    async def fetchall(self) -> list:
        rest, self._i = self._rows[self._i:], len(self._rows)
        return rest

    async def fetchmany(self, size: int = 1) -> list:
        part = self._rows[self._i:self._i + size]
        self._i += len(part)
        return part

    async def close(self) -> None:
        return None

    def __aiter__(self):
        return self

    async def __anext__(self):
        row = await self.fetchone()
        if row is None:
            raise StopAsyncIteration
        return row


class _SharedConnection:
    """The one aiosqlite connection, with every READ run to completion in one step.

    THE BUG THIS EXISTS FOR. ``await conn.execute("SELECT ...")`` steps the statement
    to its first row and returns; until the caller fetches the rest (or the cursor
    is collected) that statement keeps a READ transaction open on the shared
    connection, and other coroutines' writes queue up behind it on the same
    connection. Since 3.0, accounts / settings / connections / agents commit to
    chats.db through their own sqlite3 connections, so such a write has to upgrade
    a snapshot that is already stale - and SQLite refuses that at once with
    "database is locked" (SQLITE_BUSY_SNAPSHOT; busy_timeout does not apply). Ops
    check 2026-10-19: four Restricted sockets sending while a background writer
    ran -> `ws handler 'send' failed`, the user's message lost.

    A read here is ``execute_fetchall``: execute and fetch in ONE call on the
    worker thread, so no statement is ever left active between two calls and
    every write starts a fresh transaction (where busy_timeout does apply).
    Writes go through unchanged, so ``rowcount`` keeps working.
    """

    def __init__(self, conn: aiosqlite.Connection) -> None:
        object.__setattr__(self, "_conn", conn)

    async def execute(self, sql: str, parameters: Any = None):
        if _READ_SQL.match(sql):
            return _Rows(await self._conn.execute_fetchall(sql, parameters))
        return await self._conn.execute(sql, parameters)

    def __getattr__(self, name: str):
        return getattr(self._conn, name)

    def __setattr__(self, name: str, value) -> None:
        setattr(self._conn, name, value)

def now_iso() -> str:
    """Current UTC time as an unambiguous ISO-8601 string."""
    return datetime.now(UTC).isoformat()


def local_date() -> str:
    """Today's date (YYYY-MM-DD) in the host's local timezone."""
    return datetime.now().strftime("%Y-%m-%d")


def daily_thread_id(bot_id: str, date: str, owner: str | None) -> str:
    """``daily-<bot>-<date>`` for the Owner (or no owner: an install without one), so
    every cron and agent that posts to "today" keeps working; another profile's daily
    thread gets ``-<first 8 of its profile id>`` on the end."""
    base = f"daily-{bot_id}-{date}"
    if not owner:
        return base
    from . import accounts
    own = accounts.get_owner()
    if own is None or own.id == owner:
        return base
    return f"{base}-{owner[:8]}"


# --------------------------------------------------------------------------- #
# The weekly System thread
# --------------------------------------------------------------------------- #
# ONE place computes the week, so the inject path, the thread route and the
# weekly summary can never disagree about which Monday a post belongs to.
# The week runs Monday 00:00 to Sunday 24:00 in the HOST's local time (the
# box is Asia/Tokyo, which has no DST), and the id carries that Monday, so a
# sender can compute the id itself if it needs to.


def week_start(date: str) -> str:
    """The Monday (YYYY-MM-DD) of the week that contains ``date``.

    ``date`` is a plain calendar date (no time, no zone): the week is a
    calendar week, so the host's timezone never enters the arithmetic.
    """
    d = _date.fromisoformat(date)
    return (d - timedelta(days=d.weekday())).isoformat()


def week_end(week: str) -> str:
    """The Sunday (YYYY-MM-DD) of the week that starts on ``week``."""
    return (_date.fromisoformat(week) + timedelta(days=6)).isoformat()


def system_thread_id(bot_id: str, week: str) -> str:
    """``system-<bot>-<monday>`` — the deterministic id of a week's thread."""
    return f"system-{bot_id}-{week}"


def system_thread_title(week: str) -> str:
    """``System · week of 30 Nov`` — the title of a week's System thread."""
    d = _date.fromisoformat(week)
    return f"System · week of {d.day} {_MONTH_NAMES[d.month - 1][:3]}"


def new_id() -> str:
    return str(uuid.uuid4())


# Canonical English month names for the monthly-threading scheme. The
# thread title always uses the form ``Jobs — YYYY-MM`` (a structured
# suffix that survives localisation), but the friendly display name on
# the API layer is built from this list. We deliberately keep this list
# here (and not in the Job Board app, apps/jobboard/backend.py) so the storage layer never has to reach
# across modules to format a title.
_MONTH_NAMES: tuple[str, ...] = (
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)


def jobs_monthly_thread_title(year: int, month: int) -> str:
    """The canonical title for a (year, month) jobs discussion thread.

    Format: ``Jobs — YYYY-MM``. The structured suffix means a thread's
    year/month can be derived from its title without consulting the
    locale — the API layer adds a friendly ``September 2026`` display
    label derived from this string.
    """
    if not 1 <= month <= 12:
        raise ValueError(f"month must be 1..12, got {month}")
    return f"Jobs — {year:04d}-{month:02d}"


def jobs_month_key(year: int, month: int) -> str:
    """``YYYY-MM`` canonical key for a (year, month) pair.

    Used as the URL-friendly identifier in ``/api/jobs/month/<key>``
    and as the discriminator for the storage layer's monthly threads.
    """
    if not 1 <= month <= 12:
        raise ValueError(f"month must be 1..12, got {month}")
    return f"{year:04d}-{month:02d}"


def parse_jobs_month_key(key: str) -> tuple[int, int]:
    """Parse ``YYYY-MM`` into (year, month). Raises ValueError on a
    malformed key.

    The monthly-thread title format is ``Jobs — YYYY-MM``; this parser
    is the inverse that the API layer uses when it receives a thread
    title (to filter ``list_monthly_threads`` into chronological order)
    or a path component (in ``/api/jobs/month/{key}``).
    """
    parts = (key or "").strip().split("-")
    if len(parts) != 2:
        raise ValueError(f"month key must be YYYY-MM, got {key!r}")
    try:
        year = int(parts[0])
        month = int(parts[1])
    except (TypeError, ValueError):
        raise ValueError(f"month key must be YYYY-MM, got {key!r}")
    if not 1 <= month <= 12:
        raise ValueError(f"month must be 1..12, got {month}")
    return year, month


def jobs_month_label(year: int, month: int) -> str:
    """Friendly English label, e.g. ``September 2026``.

    Used by the API layer to build the chat header title for the
    monthly thread (the storage layer never sees this — the on-disk
    title stays structured). The frontend i18n layer may further
    translate this to the user's locale.
    """
    return f"{_MONTH_NAMES[month - 1]} {year}"


def current_year_month(now: datetime | None = None) -> tuple[int, int]:
    """The (year, month) tuple for ``now`` (UTC). The default arg is
    useful for tests; the API layer always calls with no argument.
    """
    n = now or datetime.now(UTC)
    return n.year, n.month


# Delimiters SQLite's snippet() wraps around each full-text match. The frontend
# splits on them to build <mark> elements. Private Use Area code points: they
# have no glyph, no width and — crucially — no bidi semantics. See the comment
# at the query for why the previous U+2068/U+2069 pair had to go.
# Distinct from markdown.js's own U+E300/U+E301 placeholder tokens.
#: The per-profile thread list (4.0 ownership). Also created by migration 009_ownership.
OWNER_INDEX_DDL = ("CREATE INDEX IF NOT EXISTS idx_threads_owner_bot_updated "
                   "ON threads(owner_profile_id, bot_id, updated_at DESC)")


# --------------------------------------------------------------------------- #
# 4.0 scale and retention (migration 011_scale, BUILD-PLAN-v2 §1.13): the design target is
# 20 profiles x 3 years (about 1-2M messages) with no slowdowns. One source of truth for the
# tables and indexes: migration 011 builds them on an existing database (inside its backup),
# and Database.connect / accounts.connect re-assert them with IF NOT EXISTS (cheap no-ops) so
# a fresh install, or a table created after 011 ran, gets them too.
# --------------------------------------------------------------------------- #

#: Tables the daily maintenance task (app/maintenance.py) and the image-retention rule use.
SCALE_SCHEMA = """
CREATE TABLE IF NOT EXISTS maintenance_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started TEXT NOT NULL,            -- ISO UTC, one row per step per run
    finished TEXT,
    step TEXT NOT NULL,               -- e.g. prune_activity, image_retention, wal_checkpoint
    rows INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 0,
    ms INTEGER NOT NULL DEFAULT 0,
    error TEXT                        -- NULL = ok
);
-- "Is this image still referenced?": one row per /media/<name> a message shows (attachment,
-- text or metadata), with the newest referencing message's created_at. 011 backfills it; the
-- nightly job keeps it current from the messages newer than maintenance_state
-- 'media_refs.rowid' (a rowid watermark: a recovered message keeps an old created_at).
CREATE TABLE IF NOT EXISTS media_refs (
    name TEXT PRIMARY KEY,
    last_ref_at TEXT NOT NULL
);
-- Images the retention rule deleted: /media/<name> answers 410 + X-Image-Expired: 1.
CREATE TABLE IF NOT EXISTS media_expired (
    name TEXT PRIMARY KEY,
    expired_at TEXT NOT NULL,
    kind TEXT NOT NULL                -- reaction_spent | imagestudio | chat_pic | image_job | avatar_pool_spent | ...
);
CREATE TABLE IF NOT EXISTS storage_stats (
    area TEXT PRIMARY KEY,
    bytes INTEGER NOT NULL DEFAULT 0,
    files INTEGER NOT NULL DEFAULT 0,
    measured_at TEXT NOT NULL
);
-- Small key/value state of the maintenance task (watermarks, last weekly FTS optimize).
CREATE TABLE IF NOT EXISTS maintenance_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
-- Which /media files DisPatch generated (media_inventory records them). image_jobs rows are
-- pruned after 90 days; without this record a picture could no longer be told from an upload.
CREATE TABLE IF NOT EXISTS generated_media (
    name TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL,
    owner TEXT
);
"""

#: ``(table, name, DDL)`` for every index 011 adds. Each one is proven by
#: ``tests/test_query_plans.py`` (the query that needs it) and the ``-m scale`` benchmark.
SCALE_INDEXES: tuple[tuple[str, str, str], ...] = (
    # The maintenance task's own run log (Storage card: last run per step).
    ("maintenance_runs", "idx_maintenance_runs_started",
     "CREATE INDEX IF NOT EXISTS idx_maintenance_runs_started ON maintenance_runs(started)"),
    ("maintenance_runs", "idx_maintenance_runs_step",
     "CREATE INDEX IF NOT EXISTS idx_maintenance_runs_step ON maintenance_runs(step, started)"),
    # The rail / thread list per owner, all characters (GET /api/threads without bot_id, the
    # hello first page) and the Archived view: equality on owner + archived + pinned, then the
    # keyset (updated_at, id) in index order - no sort, no scan.
    ("threads", "idx_threads_owner_list",
     "CREATE INDEX IF NOT EXISTS idx_threads_owner_list ON threads"
     "(owner_profile_id, is_archived, is_pinned, updated_at DESC, id DESC)"),
    # The same per character (GET /api/threads?bot_id=..., what the rail asks today).
    ("threads", "idx_threads_owner_bot_list",
     "CREATE INDEX IF NOT EXISTS idx_threads_owner_bot_list ON threads"
     "(owner_profile_id, bot_id, is_archived, is_pinned, updated_at DESC, id DESC)"),
    # Unread dots: only threads with something newer than the last read are candidates
    # (add_message keeps updated_at >= every message's created_at), so the summary reads a
    # handful of index entries instead of every thread of the profile.
    ("threads", "idx_threads_owner_unread",
     "CREATE INDEX IF NOT EXISTS idx_threads_owner_unread ON threads(owner_profile_id, is_archived) "
     "WHERE is_archived = 0 AND (last_read_at IS NULL OR last_read_at < updated_at)"),
    # File Server list per owner.
    ("files", "idx_files_owner_created",
     "CREATE INDEX IF NOT EXISTS idx_files_owner_created ON files(owner_profile_id, created_at DESC)"),
    # The orphan sweep asks "does a row own this blob?" per file on disk.
    ("files", "idx_files_stored_name",
     "CREATE INDEX IF NOT EXISTS idx_files_stored_name ON files(stored_name)"),
    # Foreign-key children: a message delete (wipe, Reset, thread delete) looks up its
    # image_jobs rows (ON DELETE CASCADE); without an index that is a scan per message.
    ("image_jobs", "idx_image_jobs_message",
     "CREATE INDEX IF NOT EXISTS idx_image_jobs_message ON image_jobs(message_id)"),
    ("sessions", "idx_sessions_device",
     "CREATE INDEX IF NOT EXISTS idx_sessions_device ON sessions(device_id)"),
    # Prune by time (the maintenance task deletes older-than-N rows in bounded batches).
    ("activity", "idx_activity_category_ts",
     "CREATE INDEX IF NOT EXISTS idx_activity_category_ts ON activity(category, ts)"),
    ("task_events", "idx_task_events_ts",
     "CREATE INDEX IF NOT EXISTS idx_task_events_ts ON task_events(ts)"),
    ("tasks", "idx_tasks_finished",
     "CREATE INDEX IF NOT EXISTS idx_tasks_finished ON tasks(finished_at)"),
    ("job_events", "idx_job_events_created",
     "CREATE INDEX IF NOT EXISTS idx_job_events_created ON job_events(created_at)"),
    ("job_feedback", "idx_job_feedback_created",
     "CREATE INDEX IF NOT EXISTS idx_job_feedback_created ON job_feedback(created_at)"),
    ("usage_daily", "idx_usage_daily_day",
     "CREATE INDEX IF NOT EXISTS idx_usage_daily_day ON usage_daily(day)"),
    ("transcript_seen", "idx_transcript_seen_created",
     "CREATE INDEX IF NOT EXISTS idx_transcript_seen_created ON transcript_seen(created_at)"),
    ("image_jobs", "idx_image_jobs_state_updated",
     "CREATE INDEX IF NOT EXISTS idx_image_jobs_state_updated ON image_jobs(state, updated_at)"),
    ("sessions", "idx_sessions_last_seen",
     "CREATE INDEX IF NOT EXISTS idx_sessions_last_seen ON sessions(last_seen)"),
    ("devices", "idx_devices_last_seen",
     "CREATE INDEX IF NOT EXISTS idx_devices_last_seen ON devices(last_seen)"),
    ("approvals", "idx_approvals_decided",
     "CREATE INDEX IF NOT EXISTS idx_approvals_decided ON approvals(decided_at)"),
    # agent_spend needs none: its primary key starts with ``day``.
)

#: ``/media/<name>`` inside a message (attachment, text, a ``[[media:...]]`` marker, metadata).
#: Not preceded by a word or path character, so ``~/.openclaw/media/x`` is not a match.
MEDIA_NAME_RE = re.compile(r"(?<![\w./-])/media/([A-Za-z0-9_][A-Za-z0-9._/-]{0,250})")


def media_names_in(*texts: str | None) -> set[str]:
    """Every ``/media/<name>`` name the given texts mention (no traversal, no trailing dot)."""
    out: set[str] = set()
    for text in texts:
        if not text or "/media/" not in text:
            continue
        for m in MEDIA_NAME_RE.finditer(text):
            name = m.group(1).rstrip("./")
            if name and ".." not in name.split("/"):
                out.add(name)
    return out


def sqlite_tables(con: sqlite3.Connection) -> set[str]:
    return {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def norm_sql(sql: str | None) -> str:
    """A DDL statement as compared: ``IF NOT EXISTS`` dropped, whitespace collapsed, case and
    a trailing semicolon ignored (sqlite_master keeps the text as it was written)."""
    text = re.sub(r"--[^\n]*", " ", sql or "")                     # comments
    text = re.sub(r"\bIF\s+NOT\s+EXISTS\b", " ", text, flags=re.I)
    text = re.sub(r"\s+", " ", text).strip().rstrip(";").strip().lower()
    return re.sub(r"\s*([(),])\s*", r"\1", text)


def _master_sql(con: sqlite3.Connection, kind: str, name: str) -> str | None:
    row = con.execute("SELECT sql FROM sqlite_master WHERE type = ? AND name = ?",
                      (kind, name)).fetchone()
    return row[0] if row else None


def scale_index_drift(con: sqlite3.Connection) -> list[tuple[str, str, str, str]]:
    """``(table, name, DDL, why)`` for every SCALE_INDEXES row whose table exists but whose
    index is ``missing`` or ``stale`` (exists with another definition - an older build's).
    Read only. ``CREATE INDEX IF NOT EXISTS`` alone would keep a stale one silently."""
    tables = sqlite_tables(con)
    out = []
    for table, name, ddl in SCALE_INDEXES:
        if table not in tables:
            continue
        if not _index_columns_present(con, table, ddl):
            # A table of another (older or hand-made) shape: the index waits until its
            # columns exist (Database.connect adds them, then builds it).
            continue
        have = _master_sql(con, "index", name)
        if have is None:
            out.append((table, name, ddl, "missing"))
        elif norm_sql(have) != norm_sql(ddl):
            out.append((table, name, ddl, "stale"))
    return out


_SQL_WORDS = {"create", "index", "unique", "if", "not", "exists", "on", "where", "and", "or",
              "is", "null", "desc", "asc", "collate", "nocase"}


def _index_columns_present(con: sqlite3.Connection, table: str, ddl: str) -> bool:
    """Does ``table`` have every column the index DDL names (key and WHERE)?"""
    body = ddl.split(" ON ", 1)[1] if " ON " in ddl else ddl
    body = body.split("(", 1)[1] if "(" in body else body
    words = {w.lower() for w in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", body)} - _SQL_WORDS
    cols = {r[1].lower() for r in con.execute(f"PRAGMA table_info({table})")}
    return words <= cols


def _table_shape(con: sqlite3.Connection, table: str) -> list[tuple]:
    return [(r[1], (r[2] or "").upper(), r[3], r[4], r[5])
            for r in con.execute(f"PRAGMA table_info({table})")]


def _reference_shapes() -> dict[str, list[tuple]]:
    ref = sqlite3.connect(":memory:")
    try:
        ref.executescript(SCALE_SCHEMA)
        return {t: _table_shape(ref, t) for t in sqlite_tables(ref)}
    finally:
        ref.close()


def reconcile_scale_tables(con: sqlite3.Connection) -> list[str]:
    """Make each 011 table match SCALE_SCHEMA: create a missing one; an existing one with
    another shape gets its missing columns added (the 011 tables only ever gain columns), and
    is rebuilt from scratch only when it is EMPTY and still differs. Returns what it changed."""
    changed: list[str] = []
    want = _reference_shapes()
    have_tables = sqlite_tables(con)
    for table, shape in want.items():
        if table not in have_tables:
            continue
        cur = _table_shape(con, table)
        if cur == shape:
            continue
        names = {c[0] for c in cur}
        for col, ctype, notnull, dflt, _pk in shape:
            if col not in names:
                extra = f" NOT NULL DEFAULT {dflt}" if notnull and dflt is not None else (
                    f" DEFAULT {dflt}" if dflt is not None else "")
                con.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ctype}{extra}")
                changed.append(f"{table}.{col} added")
        if _table_shape(con, table) != shape:
            if con.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone() is None:
                con.execute(f"DROP TABLE {table}")
                changed.append(f"{table} rebuilt (empty, another shape)")
            else:
                log.warning("011 table %s has another shape and holds rows; left as it is", table)
    con.executescript(SCALE_SCHEMA)                        # creates the missing / dropped ones
    return changed


def ensure_scale_schema(con: sqlite3.Connection) -> int:
    """The 011 tables and every index whose table exists, each matching its definition
    (idempotent): a missing object is created, a stale index (an older build's definition) is
    dropped and built again. Returns how many indexes were (re)built. Synchronous: migration
    011 and Database.connect (in a thread) call it."""
    reconcile_scale_tables(con)
    todo = scale_index_drift(con)
    for _table, name, ddl, why in todo:
        if why == "stale":
            con.execute(f"DROP INDEX IF EXISTS {name}")
        con.execute(ddl)
    return len(todo)


def ensure_trigger(con: sqlite3.Connection, name: str, ddl: str) -> bool:
    """Create trigger ``name`` from ``ddl``, replacing one with another definition. True when
    it changed anything."""
    have = _master_sql(con, "trigger", name)
    if have is not None and norm_sql(have) == norm_sql(ddl):
        return False
    if have is not None:
        con.execute(f"DROP TRIGGER IF EXISTS {name}")
    con.execute(ddl)
    return True


# --------------------------------------------------------------------------- #
# Owner-scoped full-text search (011_scale, strategy B of BUILD-PLAN-v2 §1.13.1)
#
# One shared FTS index with an owner post-filter costs time proportional to ALL matches in ALL
# profiles: bm25 is computed for every match before the owner join can drop it, so searching a
# common word took ~290 ms at 1M messages and grows with the house. Instead each message
# carries its thread's owner (``messages.owner_profile_id``, kept in step by add_message and by
# the ``threads_owner_au`` trigger) and the FTS index has it as an indexed column, so the owner
# restriction is an FTS column filter: the index only ever ranks the caller's own matches.
# The SQL owner check stays as well (defence in depth): a stale token could only hide a hit,
# never show someone else's.
# --------------------------------------------------------------------------- #

FTS_TABLE_DDL = ("CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5("
                 "content, owner_profile_id, content='messages', content_rowid='rowid')")
#: The triggers that keep the external-content index in step. ``messages_au`` fires only when
#: what is indexed changes (not on every metadata merge, as the 3.x trigger did).
FTS_TRIGGERS = (
    """CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
           INSERT INTO messages_fts(rowid, content, owner_profile_id)
               VALUES (new.rowid, new.content, new.owner_profile_id);
       END""",
    """CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
           INSERT INTO messages_fts(messages_fts, rowid, content, owner_profile_id)
               VALUES ('delete', old.rowid, old.content, old.owner_profile_id);
       END""",
    """CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE OF content, owner_profile_id ON messages
       BEGIN
           INSERT INTO messages_fts(messages_fts, rowid, content, owner_profile_id)
               VALUES ('delete', old.rowid, old.content, old.owner_profile_id);
           INSERT INTO messages_fts(rowid, content, owner_profile_id)
               VALUES (new.rowid, new.content, new.owner_profile_id);
       END""",
)
#: A conversation that changes hands (an unowned chat adopted by the first Admin) takes its
#: messages - and so their search entries - with it. Not an FTS trigger: it exists with or
#: without FTS5, so ``messages.owner_profile_id`` is right either way.
THREAD_OWNER_TRIGGER = (
    """CREATE TRIGGER IF NOT EXISTS threads_owner_au AFTER UPDATE OF owner_profile_id ON threads
       WHEN old.owner_profile_id IS NOT new.owner_profile_id BEGIN
           UPDATE messages SET owner_profile_id = new.owner_profile_id WHERE thread_id = new.id;
       END""")
_FTS_TRIGGER_NAMES = ("messages_ai", "messages_ad", "messages_au")
#: Rows per batch of the one-time owner backfill.
_OWNER_BACKFILL_BATCH = 20000


def _cols(con: sqlite3.Connection, table: str) -> list[str]:
    return [r[1] for r in con.execute(f"PRAGMA table_info({table})")]


def fts_needs_upgrade(con: sqlite3.Connection) -> bool:
    """Read only: is the message search index missing, or still the 3.x shape (no owner)?"""
    if "messages" not in sqlite_tables(con):
        return False
    if "owner_profile_id" not in _cols(con, "messages"):
        return True
    row = con.execute("SELECT sql FROM sqlite_master WHERE name = 'messages_fts'").fetchone()
    return row is None or "owner_profile_id" not in (row[0] or "")


def backfill_message_owners(con: sqlite3.Connection, *, log_fn=None) -> int:
    """Give every message its thread's owner (one time, in rowid batches). Returns rows set."""
    if "owner_profile_id" not in _cols(con, "messages"):
        con.execute("ALTER TABLE messages ADD COLUMN owner_profile_id TEXT")
    hi = con.execute("SELECT MAX(rowid) FROM messages").fetchone()[0] or 0
    done = 0
    for lo in range(0, hi, _OWNER_BACKFILL_BATCH):
        cur = con.execute(
            "UPDATE messages SET owner_profile_id = t.owner_profile_id FROM threads t "
            "WHERE t.id = messages.thread_id AND messages.rowid > ? AND messages.rowid <= ? "
            "AND messages.owner_profile_id IS NOT t.owner_profile_id",
            (lo, lo + _OWNER_BACKFILL_BATCH))
        done += max(0, cur.rowcount)
    if log_fn:
        log_fn(done)
    return done


def ensure_owner_fts(con: sqlite3.Connection) -> str:
    """Bring the message search index to the owner-scoped shape (sync; 011_scale and
    Database.connect both call it, idempotent). Returns what it did: ``"ok"`` (nothing to do),
    ``"healed"`` (rebuilt: the index had lost rows), ``"upgraded"`` (3.x index replaced and
    rebuilt), ``"created"``, or ``"unavailable"`` (no FTS5: the 3.x triggers are dropped so
    writes keep working, and search falls back to LIKE). Raises nothing for a missing FTS5."""
    if "messages" not in sqlite_tables(con):
        return "ok"
    # The owner column and its trigger exist with or without FTS5.
    if "owner_profile_id" not in _cols(con, "messages"):
        con.execute("ALTER TABLE messages ADD COLUMN owner_profile_id TEXT")
    ensure_trigger(con, "threads_owner_au", THREAD_OWNER_TRIGGER)
    row = con.execute("SELECT sql FROM sqlite_master WHERE name = 'messages_fts'").fetchone()
    state = "ok"
    if row is not None and "owner_profile_id" not in (row[0] or ""):
        state = "upgraded"
    elif row is None:
        state = "created"
    try:
        if state != "ok":
            # Old triggers first: they would re-index every row the backfill touches.
            for name in _FTS_TRIGGER_NAMES:
                con.execute(f"DROP TRIGGER IF EXISTS {name}")
            con.execute("DROP TABLE IF EXISTS messages_fts")
            backfill_message_owners(con)
            con.execute(FTS_TABLE_DDL)
            con.execute("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')")
        for name, ddl in zip(_FTS_TRIGGER_NAMES, FTS_TRIGGERS, strict=True):
            ensure_trigger(con, name, ddl)
        if state == "ok":
            # The 3.x server rebuilt the whole index on every start (seconds at 1M rows). Now
            # only when it has lost rows (a crash between a write and its trigger cannot happen
            # inside one transaction, but a restored or hand-edited file can).
            have = con.execute("SELECT COUNT(*) FROM messages_fts_docsize").fetchone()[0]
            want = con.execute("SELECT COUNT(*) FROM messages").fetchone()[0]
            if have != want:
                con.execute("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')")
                state = "healed"
    except sqlite3.OperationalError as e:
        if "fts5" not in str(e).lower() and "no such module" not in str(e).lower():
            raise
        for name in _FTS_TRIGGER_NAMES:
            con.execute(f"DROP TRIGGER IF EXISTS {name}")
        return "unavailable"
    return state


def fts_owner_term(owner: str) -> str:
    """An FTS5 column filter that keeps one owner's messages."""
    return 'owner_profile_id : "' + owner.replace('"', '""') + '"'


#: Default of the ``principal`` argument on the thread readers: no owner filter (the server's
#: own housekeeping). A sentinel, not None - None would read as "nobody" by mistake.
_ALL_OWNERS: Any = object()


def _owner_where(principal: Any, owner_ids: set[str | None] | None) -> tuple[str, list]:
    """The owner filter for a thread query (alias ``t``): from a principal
    (``ownership.owner_filter_sql``, the caller's own chats), or from an explicit owner set."""
    if owner_ids is not None:
        named = sorted(i for i in owner_ids if i is not None)
        parts, params = [], list(named)
        if named:
            parts.append(f"t.owner_profile_id IN ({','.join('?' * len(named))})")
        if None in owner_ids:
            parts.append("t.owner_profile_id IS NULL")
        return ("(" + " OR ".join(parts) + ")" if parts else "0=1"), params
    if principal is _ALL_OWNERS:
        return "", []
    from . import ownership
    frag, params = ownership.owner_filter_sql(principal, "t")
    return ("" if frag == "1=1" else frag), params


def _owner_values(principal: Any, owner_ids: set[str | None] | None) -> list[str | None] | None:
    """The owner filter as a list of single ``owner_profile_id`` values (``None`` in it = the
    NULL-owner rows), for the paged readers: each value is ONE equality seek on the owner
    index, so the page comes out in index order with no sort (an ``IN (...) OR IS NULL``
    filter makes SQLite sort every one of the owner's threads). ``None`` = no filter (the
    server's own housekeeping, an unclaimed install); ``[]`` = nothing."""
    if owner_ids is None:
        if principal is _ALL_OWNERS:
            return None
        from . import ownership
        owner_ids = ownership.readable_owner_ids(principal)
        if owner_ids is None:
            return None
    named = sorted(i for i in owner_ids if i is not None)
    return named + ([None] if None in owner_ids else [])


def _owner_eq(value: str | None) -> tuple[str, list]:
    return ("t.owner_profile_id IS NULL", []) if value is None else ("t.owner_profile_id = ?", [value])


#: Thread-list page size: the default, and the most one call may ask for.
THREAD_PAGE_DEFAULT = 50
THREAD_PAGE_MAX = 200
#: Pinned threads ride on page one only; more than this many pinned is not a rail any more.
PINNED_MAX = 200


class CursorError(ValueError):
    """A thread-list cursor that is not one this server handed out."""


def encode_thread_cursor(updated_at: str, thread_id: str) -> str:
    """The opaque keyset cursor for "threads older than this one" (``next_cursor``)."""
    import base64
    raw = _json.dumps([updated_at, thread_id], separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_thread_cursor(cursor: str) -> tuple[str, str]:
    import base64
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        val = _json.loads(raw)
    except (ValueError, TypeError) as e:
        raise CursorError("bad cursor") from e
    if (not isinstance(val, list) or len(val) != 2
            or not all(isinstance(x, str) and 0 < len(x) <= 200 for x in val)):
        raise CursorError("bad cursor")
    return val[0], val[1]


def _file_owner_where(owner_ids: set[str | None] | None) -> tuple[str, list]:
    """The owner filter for a files query: ``None`` = no filter; a set = exactly those owners
    (``None`` in it = the NULL-owner rows); an empty set matches nothing."""
    if owner_ids is None:
        return "", []
    named = sorted(i for i in owner_ids if i is not None)
    parts: list[str] = []
    if named:
        parts.append(f"owner_profile_id IN ({','.join('?' * len(named))})")
    if None in owner_ids:
        parts.append("owner_profile_id IS NULL")
    return ("(" + " OR ".join(parts) + ")" if parts else "0=1"), named


def _public_file(row) -> dict:
    """A files row as every caller has always seen it: without the owner column, which
    stays server-side (ask :meth:`Database.file_owner`)."""
    d = dict(row)
    d.pop("owner_profile_id", None)
    return d


FTS_MARK_OPEN = "\ue000"
FTS_MARK_CLOSE = "\ue001"


class Database:
    def __init__(self, path: Path):
        self.path = path
        self._db: aiosqlite.Connection | None = None

    # -- lifecycle ---------------------------------------------------------- #

    async def connect(self) -> None:
        try:
            await self._open_and_migrate()
        except BaseException:
            # aiosqlite runs each connection on a NON-daemon worker thread. If
            # a migration raises and the connection is left open, that thread
            # keeps the interpreter alive after the app gives up -- which is
            # how a failed startup on 2026-09-16 became an 11.5-hour zombie
            # that systemd never restarted. Close it, then let the error out.
            if self._db is not None:
                try:
                    await self._db.close()
                except Exception:
                    log.warning("closing the half-open database failed",
                                exc_info=True)
                self._db = None
            raise

    async def _open_and_migrate(self) -> None:
        from . import accounts
        accounts.refuse_live_db_under_pytest(self.path)      # fail closed in a test run
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # isolation_level=None -> autocommit: each statement commits on its own.
        # Critical because a single connection is shared across many coroutines;
        # without this, one coroutine's commit() could publish another's
        # half-finished (uncommitted) multi-statement write.
        self._db = _SharedConnection(
            await aiosqlite.connect(str(self.path), isolation_level=None))
        self._db.row_factory = aiosqlite.Row
        await self._db.execute("PRAGMA journal_mode=WAL;")
        await self._db.execute("PRAGMA foreign_keys=ON;")
        await self._db.execute("PRAGMA busy_timeout=5000;")
        # Durability: the app's overriding requirement is "never lose a message".
        # WAL's default synchronous=NORMAL can silently roll back the most-recent
        # committed transactions on a power loss / kernel panic — exactly the data
        # this app cannot lose. FULL fsyncs the WAL after each commit; the extra
        # cost is irrelevant at human/agent write rates (one writer, low volume).
        await self._db.execute("PRAGMA synchronous=FULL;")
        await self._db.executescript(SCHEMA)
        # Agents, tasks, task events, approvals, the spend ledger (3.0, W11b). Additive:
        # `CREATE TABLE IF NOT EXISTS` only, defined next to their only reader/writer.
        await self._db.executescript(AGENTS_SCHEMA)
        await self._db.commit()
        # Idempotent migrations: add columns to existing databases.
        for ddl in (
            "ALTER TABLE threads ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE threads ADD COLUMN last_read_at TEXT",
            # File Server vs chat-attachment provenance. 'fileserver' uploads are
            # upload-only from the browser (download/raw served to loopback agents
            # only); 'chat' attachments stay viewable so posted media renders.
            "ALTER TABLE files ADD COLUMN source TEXT NOT NULL DEFAULT 'chat'",
            # What the bot's avatar looked like when this thread started. NULL
            # on every pre-existing thread, which is exactly right: they fall
            # back to the live avatar, i.e. today's behaviour. See
            # app/avatar_snapshots.py.
            # Per-thread preferences as one JSON blob: {model, thinking, scene}.
            # A blob rather than a column each, because these are UI choices
            # nothing queries or joins on — a column per preference would mean a
            # migration every time one is added, and this table already carries
            # eight of those. NULL everywhere on existing threads, which reads
            # as "use the bot's defaults", i.e. today's behaviour exactly.
            "ALTER TABLE threads ADD COLUMN prefs TEXT",
            "ALTER TABLE threads ADD COLUMN avatar_snapshot TEXT",
            # Was this thread's avatar pinned EXPLICITLY (someone gave this one
            # conversation its own picture), or captured automatically at
            # creation? The daily rotation re-pins unused (message-less) threads
            # to the new face — but an explicit pin on a not-yet-used thread must
            # survive that, or "give ONE conversation its own picture" is a lie
            # for any thread created before its first message (daily threads are
            # pre-created, so that window is routine).
            "ALTER TABLE threads ADD COLUMN avatar_pinned INTEGER NOT NULL DEFAULT 0",
            # Stable identity for a message that came from somewhere with one —
            # "<sessionId>:<seq>" for a transcript entry. Content-based dedup
            # only ever compared the trailing assistant run, so a re-scan from
            # offset 0 replayed everything above the last user message: 49 rows
            # in one second, 41 of them byte-identical, plus a re-fired
            # reaction. Identity makes the re-scan a no-op instead.
            # NULL for anything with no source identity (/api/inject, manual
            # import) — and SQLite treats every NULL as distinct, so the unique
            # index constrains only rows that actually have one.
            "ALTER TABLE messages ADD COLUMN source_id TEXT",
            # Image-job fields added with the rig's callback/progress/seed
            # round. All three are NULL on pre-existing rows, which is the
            # correct reading: no callback was armed, no progress was reported,
            # no seed was recorded.
            "ALTER TABLE image_jobs ADD COLUMN callback_token TEXT",
            "ALTER TABLE image_jobs ADD COLUMN progress TEXT",
            "ALTER TABLE image_jobs ADD COLUMN seed INTEGER",
            # Jobs board: monthly-thread migration (2026-09-15). Both
            # tables gain a `job_id` column; rows predating the migration
            # backfill from the old PK column (which was thread_id).
            "ALTER TABLE job_events ADD COLUMN job_id TEXT",
            "ALTER TABLE job_feedback ADD COLUMN job_id TEXT",
            # 4.0 ownership (migration 009_ownership assigns the existing rows; this
            # only makes sure the columns exist on a database the migration has not
            # seen, e.g. one a test builds). NULL = "the Owner" until assigned.
            "ALTER TABLE threads ADD COLUMN owner_profile_id TEXT",
            "ALTER TABLE files ADD COLUMN owner_profile_id TEXT",
        ):
            try:
                await self._db.execute(ddl)
                await self._db.commit()
            except Exception:
                pass  # column already present
        try:
            await self._db.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_source_id "
                "ON messages(source_id) WHERE source_id IS NOT NULL")
            await self._db.commit()
        except Exception:
            # A pre-existing duplicate would fail the index build. Dedup is a
            # belt here, not the braces — the insert path also checks — so a
            # database with historic duplicates still starts.
            log.warning("could not create the source_id unique index", exc_info=True)
        # Jobs board: migrate from the per-job-thread model to the
        # monthly-thread model if needed. Idempotent; runs once on the
        # first boot after the schema change.
        await self._migrate_jobs_to_monthly_thread()
        # Job Board revamp (2026-11): new `jobs` columns. They MUST be added
        # here, after the monthly-thread migration: that migration rebuilds
        # `jobs` from a fixed column list on a pre-2026-09-15 database and
        # would drop anything added earlier. Each ALTER is best-effort
        # (column already present on a fresh install or a second boot).
        for col, ddl in JOBS_NEW_COLUMNS:
            if col == "review_by":
                continue          # added below, atomically with its grace UPDATE
            try:
                await self._db.execute(f"ALTER TABLE jobs ADD COLUMN {ddl}")
                await self._db.commit()
            except Exception:
                pass  # column already present
        # `review_by` + the one-week grace for the existing backlog, in ONE
        # transaction: every pending job gets a fresh 7 days from this first
        # boot. A crash between the two statements rolls both back, so the next
        # boot repeats them (never leaving the backlog at NULL, which would
        # read as first_seen + 7 d and close it all at once). The ALTER only
        # succeeds once, so a later boot does nothing.
        cur = await self._db.execute("PRAGMA table_info(jobs)")
        if "review_by" not in {r["name"] for r in await cur.fetchall()}:
            try:
                await self._db.execute("BEGIN IMMEDIATE")
                await self._db.execute("ALTER TABLE jobs ADD COLUMN review_by TEXT")
                grace = (datetime.now(UTC) + timedelta(days=7)).isoformat()
                await self._db.execute(
                    "UPDATE jobs SET review_by = ? "
                    "WHERE state = 'pending' AND review_by IS NULL", (grace,))
                await self._db.execute("COMMIT")
            except Exception:
                log.warning("jobs.review_by migration failed; will retry next boot",
                            exc_info=True)
                with contextlib.suppress(Exception):
                    await self._db.execute("ROLLBACK")
        # Indexes on columns that only exist AFTER the ALTER loop and the
        # migration above — `jobs.message_id`, `job_events.job_id`,
        # `job_feedback.job_id`. They cannot live in SCHEMA: on a
        # pre-2026-09-15 database `jobs` still has `thread_id` as its primary
        # key and the two dependent tables have no `job_id`, and because
        # CREATE TABLE IF NOT EXISTS leaves those old tables untouched, a
        # `CREATE INDEX ... ON jobs(message_id)` in SCHEMA raised
        # "no such column: message_id" and aborted the lifespan BEFORE uvicorn
        # bound the port. Safe for both shapes: a fresh install has the columns
        # from SCHEMA, an upgraded one gets them here (IF NOT EXISTS, and the
        # migration creates its own copies on the rebuild path).
        for ddl in (
            "CREATE INDEX IF NOT EXISTS idx_jobs_message ON jobs(message_id)",
            "CREATE INDEX IF NOT EXISTS idx_job_events_job "
            "ON job_events(job_id, created_at)",
            "CREATE INDEX IF NOT EXISTS idx_job_feedback_job "
            "ON job_feedback(job_id, created_at)",
            "CREATE INDEX IF NOT EXISTS idx_jobs_fit ON jobs(fit_score DESC)",
            "CREATE INDEX IF NOT EXISTS idx_jobs_apply_by ON jobs(apply_by)",
            # Same reason: owner_profile_id exists only after the ALTER loop on an
            # upgraded database. The per-profile thread list reads this index.
            OWNER_INDEX_DDL,
        ):
            await self._db.execute(ddl)
        await self._db.commit()
        # 4.0 scale (011_scale): the maintenance tables and every index whose table exists.
        # IF NOT EXISTS no-ops once 011 has run; on a fresh install (011 ran before these
        # tables existed) this is where the thread / message indexes are built.
        def scale() -> int:
            con = sqlite3.connect(str(self.path), timeout=30, isolation_level=None)
            try:
                con.execute("PRAGMA busy_timeout=30000")
                return ensure_scale_schema(con)
            finally:
                con.close()
        await asyncio.to_thread(scale)
        await self._setup_fts()

    async def _migrate_jobs_to_monthly_thread(self) -> None:
        """Migrate the ``jobs`` table to the monthly-thread model (2026-09-15).

        PRE-CHANGE SHAPE: ``jobs.thread_id`` was the primary key, so every job
        was its own thread. That made a "monthly discussion thread" surface
        impossible without forcing jobs to live as messages inside an
        aggregator thread (which the per-job model couldn't represent).

        POST-CHANGE SHAPE: ``jobs.job_id`` is the primary key — one row per
        JOB POSTING. Multiple jobs share the same monthly thread; the
        announcement lives in the ``messages`` table and is referenced by
        ``jobs.message_id``.

        The migration is the standard SQLite recipe — rename, rebuild,
        copy, drop, re-index. ``thread_id`` is preserved on every row, and
        ``message_id`` is backfilled from the existing assistant message in
        each per-job thread (the one with ``role='assistant'`` and
        ``metadata.job_announce=True`` — fallback to the first assistant
        message of the thread). Each pre-existing per-job thread becomes
        effectively a single-job monthly thread, which is exactly the right
        shape going forward.
        """
        # Detect old schema: ``thread_id`` was the PK; new schema has
        # ``job_id``. ``PRAGMA table_info`` is the only reliable shape check
        # because ``CREATE TABLE IF NOT EXISTS`` already rebuilt the table
        # for fresh installs.
        cur = await self.db.execute("PRAGMA table_info(jobs)")
        cols = [row["name"] for row in await cur.fetchall()]
        if not cols:
            return  # table does not exist yet — nothing to migrate
        if "job_id" in cols:
            return  # already on the new schema
        log.info("jobs(monthly): migrating jobs table to job_id PK + "
                 "thread_id FK shape")
        # Rename the old table, rebuild with the new schema, copy data,
        # drop the old. SQLite has no ALTER COLUMN; this is the supported
        # recipe and is idempotent because the schema check above already
        # proves the old shape is what's there.
        await self.db.execute("ALTER TABLE jobs RENAME TO jobs_old")
        await self.db.execute("""
            CREATE TABLE jobs (
                job_id           TEXT PRIMARY KEY,
                thread_id        TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
                message_id       TEXT,
                url              TEXT NOT NULL,
                title            TEXT NOT NULL,
                company          TEXT NOT NULL DEFAULT '',
                location         TEXT NOT NULL DEFAULT '',
                remote_type      TEXT NOT NULL DEFAULT 'unknown',
                seniority        TEXT NOT NULL DEFAULT 'unknown',
                salary_min       INTEGER,
                salary_max       INTEGER,
                salary_currency  TEXT NOT NULL DEFAULT 'USD',
                tags             TEXT NOT NULL DEFAULT '[]',
                source_agent     TEXT NOT NULL DEFAULT '',
                source_run_id    TEXT,
                posted_at        TEXT,
                first_seen       TEXT NOT NULL,
                last_seen        TEXT NOT NULL,
                brief            TEXT NOT NULL DEFAULT '',
                state            TEXT NOT NULL DEFAULT 'pending',
                duplicate_of     TEXT,
                expires_at       TEXT,
                created_at       TEXT NOT NULL,
                updated_at       TEXT NOT NULL
            )
        """)
        # Copy with backfill: ``job_id`` mirrors the old PK; ``message_id``
        # is the announcement message in the same thread (the one with
        # metadata.job_announce=True; fallback to the first assistant
        # message). If neither exists the message_id is NULL — that's the
        # pre-2026-09-15 fallback for installs that never went through the
        # new create_job path.
        await self.db.execute("""
            INSERT INTO jobs (job_id, thread_id, message_id, url, title,
                              company, location, remote_type, seniority,
                              salary_min, salary_max, salary_currency, tags,
                              source_agent, source_run_id, posted_at,
                              first_seen, last_seen, brief, state,
                              duplicate_of, expires_at, created_at, updated_at)
            SELECT
                old.thread_id                                            AS job_id,
                old.thread_id                                            AS thread_id,
                (SELECT m.id FROM messages m
                  WHERE m.thread_id = old.thread_id
                    AND m.role = 'assistant'
                    AND (json_extract(m.metadata, '$.job_announce') = 1
                         OR json_extract(m.metadata, '$.job_announce') = 'true'
                         OR json_extract(m.metadata, '$.job_announce') = 'True')
                  ORDER BY m.created_at ASC LIMIT 1)                    AS message_id,
                old.url, old.title, old.company, old.location,
                old.remote_type, old.seniority,
                old.salary_min, old.salary_max, old.salary_currency,
                old.tags, old.source_agent, old.source_run_id,
                old.posted_at, old.first_seen, old.last_seen,
                old.brief, old.state, old.duplicate_of, old.expires_at,
                old.created_at, old.updated_at
            FROM jobs_old old
        """)
        # The above lookup may miss rows whose announcement message has no
        # metadata.job_announce key (defensive). Second pass: any row whose
        # message_id is still NULL gets the earliest assistant message in
        # its thread.
        await self.db.execute("""
            UPDATE jobs SET message_id = (
                SELECT m.id FROM messages m
                WHERE m.thread_id = jobs.thread_id AND m.role = 'assistant'
                ORDER BY m.created_at ASC LIMIT 1
            )
            WHERE message_id IS NULL
        """)
        await self.db.execute("DROP TABLE jobs_old")
        # Backfill job_id on the dependent tables so a vote recorded under
        # the per-job-thread model is queryable under the new model. The
        # old row's ``thread_id`` is now the jobs.job_id (per the COPY
        # above), so we mirror that into the dependent columns.
        await self.db.execute(
            "UPDATE job_events SET job_id = thread_id WHERE job_id IS NULL")
        await self.db.execute(
            "UPDATE job_feedback SET job_id = thread_id WHERE job_id IS NULL")
        # Indices on the new shape (the CREATE TABLE in SCHEMA built them
        # for fresh installs; this branch is the existing-install case).
        for ddl in (
            "CREATE INDEX IF NOT EXISTS idx_jobs_thread ON jobs(thread_id)",
            "CREATE INDEX IF NOT EXISTS idx_jobs_message ON jobs(message_id)",
            "CREATE INDEX IF NOT EXISTS idx_jobs_state ON jobs(state, updated_at DESC)",
            "CREATE INDEX IF NOT EXISTS idx_jobs_company ON jobs(company)",
            "CREATE INDEX IF NOT EXISTS idx_jobs_updated ON jobs(updated_at DESC)",
            "CREATE INDEX IF NOT EXISTS idx_job_events_job ON job_events(job_id, created_at)",
            "CREATE INDEX IF NOT EXISTS idx_job_feedback_job ON job_feedback(job_id, created_at)",
        ):
            try:
                await self.db.execute(ddl)
            except Exception:
                pass
        await self.db.commit()
        log.info("jobs(monthly): migration complete")

    async def close(self) -> None:
        if self._db is not None:
            await self._db.close()
            self._db = None

    @property
    def db(self) -> aiosqlite.Connection:
        if self._db is None:
            raise RuntimeError("Database not connected")
        return self._db

    # -- full-text search (FTS5) ------------------------------------------- #

    fts_ok: bool = False

    async def _setup_fts(self) -> None:
        """The owner-scoped FTS5 index mirroring messages.content (:func:`ensure_owner_fts`).

        FTS5 is compiled into CPython's bundled SQLite on virtually every build,
        but we degrade gracefully (search falls back to LIKE) if it isn't, so the
        app never fails to start over search. Run on a private sqlite3 connection in a
        thread: a one-time upgrade or a heal rebuild can take seconds on a large database.
        """
        def work() -> str:
            con = sqlite3.connect(str(self.path), timeout=30, isolation_level=None)
            try:
                con.execute("PRAGMA busy_timeout=30000")
                return ensure_owner_fts(con)
            finally:
                con.close()
        try:
            state = await asyncio.to_thread(work)
        except Exception:
            log.warning("full-text index setup failed; search falls back to LIKE", exc_info=True)
            state = "unavailable"
            with contextlib.suppress(Exception):
                await self.db.executescript(
                    "DROP TRIGGER IF EXISTS messages_ai;"
                    "DROP TRIGGER IF EXISTS messages_au;"
                    "DROP TRIGGER IF EXISTS messages_ad;"
                )
                await self.db.commit()
        if state in ("upgraded", "healed"):
            log.info("full-text index %s", state)
        self.fts_ok = state != "unavailable"

    @staticmethod
    def _fts_query(q: str) -> str:
        """Turn arbitrary user text into a safe FTS5 MATCH expression.

        Each word becomes a quoted prefix term ANDed together; quoting avoids
        FTS5 syntax errors on punctuation, and the trailing * gives prefix match.
        """
        import re as _re
        terms = _re.findall(r"\w+", q or "")
        return " ".join(f'"{t}"*' for t in terms)

    async def search_messages(
        self, query: str, bot_ids: list[str] | None = None, limit: int = 60, *,
        principal: Any = _ALL_OWNERS,
    ) -> list[dict]:
        """Search message content. Returns newest-first hits with a short snippet. Uses FTS5
        when available, else a LIKE scan. ``principal`` (4.0): only that caller's own
        threads - the same filter in both paths."""
        own_frag, own_params = _owner_where(principal, None)
        q = (query or "").strip()
        if not q:
            return []
        limit = max(1, min(200, limit))
        rows: list[Any] = []
        fts_failed = False
        if self.fts_ok:
            match = self._fts_query(q)
            if not match:
                return []
            try:
                rows = await self._search_fts(match, bot_ids, limit, principal)
            except Exception:
                log.warning("full-text search failed; falling back to LIKE", exc_info=True)
                rows = []
                fts_failed = True      # runtime FTS error → use the LIKE fallback
        if not rows and (not self.fts_ok or fts_failed):
            sql = (
                "SELECT m.id, m.thread_id, m.role, m.created_at, t.bot_id, t.title, "
                "       substr(m.content, 1, 160) AS snippet "
                "FROM messages m JOIN threads t ON t.id = m.thread_id "
                "WHERE m.content LIKE ? "
            )
            params = [f"%{q}%"]
            if bot_ids:
                sql += f"AND t.bot_id IN ({','.join('?' * len(bot_ids))}) "
                params += list(bot_ids)
            if own_frag:
                sql += f"AND {own_frag} "
                params += own_params
            sql += "ORDER BY m.created_at DESC LIMIT ?"
            params.append(limit)
            cur = await self.db.execute(sql, params)
            rows = await cur.fetchall()
        return [dict(r) for r in rows]

    async def _search_fts(self, match: str, bot_ids: list[str] | None, limit: int,
                          principal: Any) -> list:
        """Owner-scoped FTS (see ensure_owner_fts): for each owner value the caller may read,
        rank ONLY that owner's matches inside the index (``owner_profile_id`` column filter;
        bm25 weighs the content column alone), take the top rows, then join and check the
        owner again in SQL.

        ``ORDER BY rank`` (with ``rank MATCH 'bm25(...)'``) is FTS5's own sorter: snippet() is
        then computed for the rows returned only. Snippets made in a second ``MATCH ... AND
        rowid IN (...)`` query cost a full index evaluation per row (~0.9 s for 60 hits at 1M
        messages, measured)."""
        owners = _owner_values(principal, None)
        if owners == []:
            return []
        # With a character filter some top rows drop out after the join: rank a deeper list.
        depth = limit if not bot_ids else min(5000, limit * 20)
        # Match delimiters are Private Use Area code points, chosen because they have NO
        # rendering or layout semantics of their own. The previous markers were U+2068/U+2069
        # (bidi isolates): invisible, but functional - they change directional handling of the
        # run they enclose, which is a live problem once the UI renders right-to-left
        # languages, and they are exactly the characters "trojan source" scanners flag. PUA
        # code points are inert and effectively absent from real message text.
        ranked: list[tuple[float, int, str]] = []
        for value in (owners if owners is not None else [_ALL_OWNERS]):
            if value is None:
                # Unowned rows exist only on an install whose first Admin is not made yet
                # (creating it adopts them). One index seek says whether to pay for them.
                cur = await self.db.execute(
                    "SELECT 1 FROM threads WHERE owner_profile_id IS NULL LIMIT 1")
                if await cur.fetchone() is None:
                    continue
            # Terms always on the content column: a bare prefix term would also match the
            # owner column's id tokens.
            expr = f"content : ({match})"
            if value not in (None, _ALL_OWNERS):
                expr += f" AND {fts_owner_term(value)}"
            cur = await self.db.execute(
                "SELECT rowid, rank, "
                f"snippet(messages_fts, 0, '{FTS_MARK_OPEN}', '{FTS_MARK_CLOSE}', '…', 12) "
                "FROM messages_fts WHERE messages_fts MATCH ? AND rank MATCH 'bm25(1.0, 0.0)' "
                "ORDER BY rank LIMIT ?", (expr, depth))
            ranked += [(row[1], row[0], row[2]) for row in await cur.fetchall()]
        if not ranked:
            return []
        ranked.sort(key=lambda x: (x[0], -x[1]))
        order = {rowid: (i, snip) for i, (_r, rowid, snip) in enumerate(ranked)}
        frag, params = _owner_where(principal, None)
        where = [frag] if frag else []
        if bot_ids:
            where.append(f"t.bot_id IN ({','.join('?' * len(bot_ids))})")
            params = [*params, *bot_ids]
        out: list = []
        ids = list(order)
        for i in range(0, len(ids), 500):
            chunk = ids[i:i + 500]
            cur = await self.db.execute(
                # CROSS JOIN fixes the order: the ranked rowids drive (a primary-key seek
                # each); left to itself the planner may walk every message of the owner.
                "SELECT m.rowid AS _rowid, m.id, m.thread_id, m.role, m.created_at, t.bot_id, t.title "
                "FROM messages m CROSS JOIN threads t ON t.id = m.thread_id "
                f"WHERE m.rowid IN ({','.join('?' * len(chunk))})"
                + (" AND " + " AND ".join(where) if where else ""), [*chunk, *params])
            out += [dict(r) for r in await cur.fetchall()]
        out.sort(key=lambda r: order[r["_rowid"]][0])
        out = out[:limit]
        for r in out:
            r["snippet"] = order[r.pop("_rowid")][1]
        return out

    # -- durability / backup ----------------------------------------------- #

    async def checkpoint(self, mode: str = "TRUNCATE") -> None:
        """Fold the WAL back into the main DB file (and bound its growth).

        TRUNCATE leaves a self-complete main file so a filesystem snapshot isn't
        stale; safe to call periodically and on shutdown. The PRAGMA returns a
        row (busy, log, checkpointed) — we MUST consume it, or the cursor stays
        open and a following VACUUM fails with 'SQL statements in progress'."""
        with contextlib.suppress(Exception):
            cur = await self.db.execute(f"PRAGMA wal_checkpoint({mode});")
            await cur.fetchall()
            await cur.close()

    async def backup_to(self, dest: Path) -> Path:
        """Write a consistent online snapshot of the DB to `dest` (WAL-safe).

        Uses VACUUM INTO, which does not require exclusive access and yields a
        defragmented single-file copy that opens instantly and is easy to verify.
        """
        dest.parent.mkdir(parents=True, exist_ok=True)
        await self.checkpoint("PASSIVE")
        # VACUUM INTO needs autocommit (we run isolation_level=None) and a path
        # with no existing file.
        if dest.exists():
            dest.unlink()

        # ON ITS OWN CONNECTION, DELIBERATELY.
        #
        # VACUUM refuses to run while ANY statement is active on the same
        # connection, and this one is shared with every live query in the app.
        # The boot snapshot fires 60s after start, straight into startup
        # recovery and the gap sweep, and lost the race:
        #
        #   sqlite3.OperationalError: cannot VACUUM - SQL statements in progress
        #
        # It then does not retry until the next interval — six hours later —
        # while /api/health reports last_backup_ok:false the whole time. The
        # family's backup should not depend on the app being momentarily idle.
        #
        # A private connection has no statements but its own, so the race
        # cannot happen. In a thread because VACUUM is synchronous and can take
        # seconds on a large database — on the event loop it would stall every
        # open chat.
        def _vacuum_into(src: str, out: str) -> None:
            con = sqlite3.connect(src, timeout=30, isolation_level=None)
            try:
                con.execute("PRAGMA busy_timeout=30000")
                con.execute("VACUUM INTO ?", (out,))
            finally:
                con.close()

        await asyncio.to_thread(_vacuum_into, str(self.path), str(dest))
        return dest

    async def integrity_ok(self) -> bool:
        """Fast structural check (quick_check). True iff the DB reports 'ok'."""
        try:
            cur = await self.db.execute("PRAGMA quick_check;")
            row = await cur.fetchone()
            await cur.fetchall()      # drain + close so no statement stays "in progress"
            await cur.close()
            return bool(row) and str(row[0]).lower() == "ok"
        except Exception:
            return False

    async def reset_inflight_threads(self) -> list[dict]:
        """Clear any thread stuck in status='thinking' (no turn survives a restart).

        Returns the affected threads ([{id, bot_id}]) so the caller can reconcile
        each one's transcript for a reply that landed just before the crash."""
        cur = await self.db.execute(
            "SELECT id, bot_id FROM threads WHERE status = 'thinking'"
        )
        rows = [dict(r) for r in await cur.fetchall()]
        if rows:
            await self.db.execute(
                "UPDATE threads SET status = 'idle' WHERE status = 'thinking'"
            )
            await self.db.commit()
        return rows

    async def clear_stale_error_threads(self) -> list[dict]:
        """Reset status='error' to 'idle' on boot.

        `error` is per-TURN state: it is set when an agent turn fails, and the
        client is told at the same moment by a WS `error` frame. The turn cannot
        resume across a restart any more than a 'thinking' one can, so an
        `error` still on a thread at boot describes a turn that ended long ago —
        on this box, seven of them, the oldest from 2026-07-29. It is stale
        state, not history: the failure itself lives in the thread's messages
        and in the log.

        Returns the affected threads so the caller can log and broadcast."""
        cur = await self.db.execute(
            "SELECT id, bot_id FROM threads WHERE status = 'error'"
        )
        rows = [dict(r) for r in await cur.fetchall()]
        if rows:
            await self.db.execute(
                "UPDATE threads SET status = 'idle' WHERE status = 'error'"
            )
            await self.db.commit()
        return rows

    async def delete_files_missing_from(self, files_dir) -> list[dict]:
        """Delete file rows whose blob is genuinely absent from ``files_dir``.

        A row with no blob is not a record, it is a trap: /api/files lists it,
        the File Server shows it, its download 404s, and an agent told to "read
        it off disk" fails on a path that was never going to exist. Its `size`
        also counts against the server-wide storage cap, so phantoms shrink the
        real budget.

        SAFETY: the caller checks that ``files_dir`` resolves to a real
        directory FIRST. If it does not (an unmounted share, a broken symlink)
        every blob looks absent and this would delete the whole table — so that
        case must skip the purge entirely, not run it. Here we only ever test
        one specific file at a time, and delete by primary key.
        """
        gone, _total = await self.files_missing_from(files_dir)
        return await self.delete_file_rows(gone)

    async def files_missing_from(self, files_dir) -> tuple[list[dict], int]:
        """``(rows whose blob is absent from files_dir, total rows)`` - read only. The boot
        sweep looks before it purges: a share remounted empty looks exactly like 100%
        phantoms (main._sweep_orphan_blobs)."""
        rows = await self.list_files()
        return [r for r in rows if not (files_dir / r["stored_name"]).is_file()], len(rows)

    async def delete_file_rows(self, rows: list[dict]) -> list[dict]:
        """Delete these file rows by primary key; returns them."""
        for r in rows:
            await self.db.execute("DELETE FROM files WHERE id = ?", (r["id"],))
        if rows:
            await self.db.commit()
        return rows

    # -- export (full, unpaginated dump) ----------------------------------- #

    async def all_threads(self, include_archived: bool = True, *,
                          principal: Any = _ALL_OWNERS,
                          owner_ids: set[str | None] | None = None) -> list[ThreadOut]:
        """Every thread - or, with ``principal`` / ``owner_ids`` (4.0), one caller's own.
        An unfiltered call is for the server's own housekeeping only; anything that answers a
        person or an app passes the principal (``tests/test_ownership_gate.py`` lists them)."""
        sql = (
            "SELECT t.*, "
            f"  {self._LAST_MESSAGE_SQL}, "
            "  (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id) AS message_count, "
            f"  {self._UNREAD_SQL} "
            "FROM threads t "
        )
        where: list[str] = []
        params: list[Any] = []
        if not include_archived:
            where.append("t.is_archived = 0")
        frag, extra = _owner_where(principal, owner_ids)
        if frag:
            where.append(frag)
            params += extra
        if where:
            sql += "WHERE " + " AND ".join(where) + " "
        sql += "ORDER BY t.bot_id, t.created_at"
        cur = await self.db.execute(sql, params)
        return [self._thread_from_row(r) for r in await cur.fetchall()]

    async def dump_messages(self, thread_id: str) -> list[MessageOut]:
        """Every message in a thread, oldest→newest, no limit (for export)."""
        cur = await self.db.execute(
            "SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at, rowid",
            (thread_id,),
        )
        return [self._message_from_row(r) for r in await cur.fetchall()]

    async def count_messages(self) -> int:
        cur = await self.db.execute("SELECT COUNT(*) AS n FROM messages")
        row = await cur.fetchone()
        return int(row["n"]) if row else 0

    # -- threads ------------------------------------------------------------ #

    async def create_thread(
        self,
        bot_id: str,
        title: str | None = None,
        thread_id: str | None = None,
        status: str = "idle",
        avatar_from_pool: bool = False,
        *,
        owner_profile_id: str | None,
    ) -> ThreadOut:
        """``avatar_from_pool`` marks an ELIGIBLE creation path: user-created
        threads and the daily rollover draw from the bot's avatar pool (when
        it has one), while mirror/import/drop threads keep the plain capture —
        they arrive in bursts and must never drain the pool.

        ``owner_profile_id`` is REQUIRED (keyword, no default) so no creation path can
        forget it: the caller's profile for a person, the Owner for a machine, a
        mirror or a seed (``app.ownership``). None only on an install with no Owner
        yet; creating the Owner adopts those rows (accounts.create_profile)."""
        tid = thread_id or new_id()
        ts = now_iso()
        snap: str | None = None
        pinned = 0
        bot = config.get_bot(bot_id)
        if avatar_from_pool and bot is not None and getattr(bot, "avatar_pool", False):
            # First eligible thread of the day wears the CURRENT (daily) face —
            # the claim below is race-guarded, so exactly one creation takes
            # the slot. Everyone after it draws a one-shot pair from the pool.
            if not await self._claim_daily_face(bot_id):
                snap, explicit = await asyncio.to_thread(
                    avatar_pool.draw_snapshot_for_thread, bot)
                if snap and explicit:
                    # A pool draw is this thread's OWN picture: without the
                    # explicit pin, the daily rotation's re-pin sweep of
                    # message-less threads would overwrite it hours later.
                    pinned = 1
        if snap is None:
            # Freeze the bot's current face. Best-effort by design: a snapshot
            # is a decoration, so anything that goes wrong yields None and the
            # thread renders with the live avatar — the pre-feature behaviour.
            #
            # Off the event loop: snapshot_id stats/reads/hashes the face and
            # copies the -full sibling (up to a few MB), and every OTHER caller
            # already wraps it in to_thread. Inline here it blocked the loop on
            # every thread INSERT.
            snap = await asyncio.to_thread(avatar_snapshots.snapshot_id, bot)
        await self.db.execute(
            "INSERT INTO threads (id, bot_id, title, created_at, updated_at, status, is_archived, is_pinned, avatar_snapshot, avatar_pinned, owner_profile_id) "
            "VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)",
            (tid, bot_id, title, ts, ts, status, snap, pinned, owner_profile_id),
        )
        await self.db.commit()
        return ThreadOut(
            id=tid, bot_id=bot_id, title=title, created_at=ts, updated_at=ts,
            status=status, is_archived=False, is_pinned=False, last_message=None, message_count=0,
            avatar_snapshot=snap,
            # Must be set here too: this path builds the model directly and does
            # not go through _thread_from_row, so a thread reported "" for its
            # avatar at the exact moment it was created — the one response the
            # client uses to render the new row.
            avatar_url=avatar_snapshots.url_for(tid, snap),
            owner_profile_id=owner_profile_id,
        )

    async def thread_owner(self, thread_id: str) -> str | None:
        """The owner profile id of a thread (None: no such thread, or not assigned yet)."""
        cur = await self.db.execute(
            "SELECT owner_profile_id FROM threads WHERE id = ?", (thread_id,))
        row = await cur.fetchone()
        return row[0] if row else None

    async def thread_owner_lookup(self, thread_id: str) -> tuple[bool, str | None]:
        """``(exists, owner_profile_id)`` - unlike :meth:`thread_owner`, tells a missing
        thread from one whose owner is NULL (the Owner's)."""
        cur = await self.db.execute(
            "SELECT owner_profile_id FROM threads WHERE id = ?", (thread_id,))
        row = await cur.fetchone()
        return (True, row[0]) if row else (False, None)

    async def _claim_daily_face(self, bot_id: str) -> bool:
        """Take today's daily-face slot for a bot. True exactly once per day.

        The guarded UPDATE is the claim: after the first winner sets
        ``used_date`` to today, every later attempt's WHERE fails (rowcount
        0), so concurrent creations cannot both wear the daily face. A date
        rollover makes the stored date stale and the next claim succeeds.
        """
        today = local_date()
        await self.db.execute(
            "INSERT OR IGNORE INTO avatar_pool_daily (bot_id, used_date) VALUES (?, '')",
            (bot_id,),
        )
        cur = await self.db.execute(
            "UPDATE avatar_pool_daily SET used_date = ? WHERE bot_id = ? AND used_date != ?",
            (today, bot_id, today),
        )
        await self.db.commit()
        return cur.rowcount > 0

    # Oldest not-yet-read non-user message — powers the unread indicators
    # (dot when set; the frontend turns it red once it's >24h old).
    # The thread-list preview line. It must show what the AGENT SAID, not what
    # the runtime narrated: a turn that ends in a failed tool call stores a
    # "sub" message ("⚠️ 🛠️ Exec failed: `show ~/notes/status.md` (exit 1)"),
    # and picking the newest row regardless put that string on the thread row —
    # so the chat list advertised an internal error instead of the reply that
    # was sitting right underneath it. Sub messages are already collapsed in the
    # bubble view for exactly this reason; the preview simply never got the memo.
    #
    # COALESCE(...) NOT IN (1, 'true') rather than a plain != : metadata is
    # absent on most rows, and JSON true has surfaced as both 1 and 'true'
    # depending on how the row was written.
    _LAST_MESSAGE_SQL = """
                   (SELECT m.content FROM messages m WHERE m.thread_id = t.id
                      AND COALESCE(json_extract(m.metadata, '$.sub'), 0) NOT IN (1, 'true')
                      ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS last_message
    """

    # An unread dot must mean "there is something here to READ".
    #
    # This counted any row with role != 'user', knowing nothing about
    # metadata.sub — while _LAST_MESSAGE_SQL four lines above deliberately
    # excludes it. So a turn whose only output was collapsed working output
    # (a failed tool call, a demoted narration payload) lit the dot on every
    # device; the family opened the thread and found nothing new. The same for
    # a reaction trace, which is a picture's footprint rather than speech.
    #
    # This is the mirror image of the losses fixed elsewhere: there, a message
    # existed and nobody saw it; here, nobody saw anything and the app insisted
    # there was something. Both are the indicator disagreeing with reality, and
    # the same rule fixes both — count what a person can actually read.
    #
    # One exception to "sub rows never light the dot": a collapsed machine
    # event whose `notice.level` is 'error' (a failed run, a dead watchdog).
    # Collapsing it keeps the thread calm; hiding it from the dot as well
    # would turn a failure into silence, and a failure that reports nothing
    # is exactly the defect this box keeps suffering. info/ok/warn stay quiet.
    _UNREAD_SQL = """
                   (SELECT MIN(m.created_at) FROM messages m WHERE m.thread_id = t.id
                      AND m.role != 'user'
                      AND (COALESCE(json_extract(m.metadata, '$.sub'), 0) NOT IN (1, 'true')
                           OR json_extract(m.metadata, '$.notice.level') = 'error')
                      AND COALESCE(json_extract(m.metadata, '$.kind'), '') != 'reaction'
                      AND TRIM(COALESCE(m.content, '')) != ''
                      AND m.created_at > COALESCE(t.last_read_at, '')) AS unread_since
    """

    async def get_thread(self, thread_id: str) -> ThreadOut | None:
        cur = await self.db.execute(
            f"""
            SELECT t.*,
                   {self._LAST_MESSAGE_SQL},
                   (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id) AS message_count,
                   {self._UNREAD_SQL}
            FROM threads t WHERE t.id = ?
            """,
            (thread_id,),
        )
        row = await cur.fetchone()
        return self._thread_from_row(row) if row else None

    async def resolve_thread_id(self, thread_id: str) -> str | None:
        """Case-insensitive thread-id lookup, returning the canonical id.

        The OpenClaw gateway lowercases whole session keys, so a thread id
        recovered from one (e.g. "daily-scout-…") may differ in case from the
        real row ("daily-Scout-…")."""
        # Exact first: the primary key answers it with one seek. The NOCASE form cannot use
        # the (binary) primary key and scans every thread, so it only runs when the exact
        # lookup misses - the lowercased-session-key case it exists for.
        cur = await self.db.execute("SELECT id FROM threads WHERE id = ?", (thread_id,))
        row = await cur.fetchone()
        if row:
            return row[0]
        cur = await self.db.execute(
            "SELECT id FROM threads WHERE id = ? COLLATE NOCASE LIMIT 1",
            (thread_id,),
        )
        row = await cur.fetchone()
        return row[0] if row else None

    async def list_threads(self, bot_id: str, include_archived: bool = False, *,
                           principal: Any = _ALL_OWNERS,
                           owner_ids: set[str | None] | None = None) -> list[ThreadOut]:
        """A character's threads. ``principal`` (4.0): only that caller's OWN threads
        (``ownership.owner_filter_sql``); ``owner_ids``: exactly these owners (``None`` in the
        set = NULL rows). Neither = every owner's - for internal callers only."""
        sql = f"""
            SELECT t.*,
                   {self._LAST_MESSAGE_SQL},
                   (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id) AS message_count,
                   {self._UNREAD_SQL}
            FROM threads t
            WHERE t.bot_id = ?
        """
        params: list[Any] = [bot_id]
        frag, extra = _owner_where(principal, owner_ids)
        if frag:
            sql += f" AND {frag}"
            params += extra
        if not include_archived:
            sql += " AND t.is_archived = 0"
        sql += " ORDER BY t.is_pinned DESC, t.updated_at DESC, t.rowid DESC"
        cur = await self.db.execute(sql, params)
        rows = await cur.fetchall()
        return [self._thread_from_row(r) for r in rows]

    async def list_threads_page(
        self, *, bot_id: str | None = None, archived: bool | None = False, cursor: str | None = None,
        limit: int = THREAD_PAGE_DEFAULT, principal: Any = _ALL_OWNERS,
        owner_ids: set[str | None] | None = None,
        allow_bot: Any = None,
    ) -> tuple[list[ThreadOut], str | None]:
        """One page of the caller's OWN threads (4.0 scale, BUILD-PLAN-v2 §1.13.1): page one
        (no ``cursor``) is every pinned thread, then the ``limit`` most recently updated
        unpinned ones; ``next_cursor`` (None at the end) continues the unpinned list in
        ``(updated_at, id)`` keyset order. ``bot_id``: one character's threads, else every
        character's. ``archived``: True = the Archived view, False = the rail, None = both
        (the 3.x ``include_archived``), merged in the same order. The owner filter is
        the same rule as everywhere (``ownership.readable_owner_ids``): a profile only ever
        pages through its own threads. ``allow_bot(bot_id) -> bool`` drops the threads of
        characters the caller may no longer use; the page is topped up from further down so
        a filtered row does not shorten it (bounded)."""
        limit = max(1, min(THREAD_PAGE_MAX, int(limit or THREAD_PAGE_DEFAULT)))
        after = decode_thread_cursor(cursor) if cursor else None
        owners = _owner_values(principal, owner_ids)
        if owners == []:
            return [], None
        cols = (f"SELECT t.*, {self._LAST_MESSAGE_SQL}, "
                "(SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id) AS message_count, "
                f"{self._UNREAD_SQL} FROM threads t ")

        async def rows(pinned: int, key: tuple[str, str] | None, n: int) -> list:
            out: list = []
            for value, arch in ((v, a) for v in (owners if owners is not None else [_ALL_OWNERS])
                                for a in ((0, 1) if archived is None else (1 if archived else 0,))):
                where, params = [], []
                if value is not _ALL_OWNERS:
                    frag, extra = _owner_eq(value)
                    where.append(frag)
                    params += extra
                if bot_id is not None:
                    where.append("t.bot_id = ?")
                    params.append(bot_id)
                where += ["t.is_archived = ?", "t.is_pinned = ?"]
                params += [arch, pinned]
                if key is not None:
                    where.append("(t.updated_at, t.id) < (?, ?)")
                    params += list(key)
                sql = (cols + "WHERE " + " AND ".join(where)
                       + " ORDER BY t.updated_at DESC, t.id DESC LIMIT ?")
                cur = await self.db.execute(sql, [*params, n])
                out += await cur.fetchall()
            out.sort(key=lambda r: (r["updated_at"] or "", r["id"]), reverse=True)
            return out[:n]

        def keep(r) -> bool:
            return allow_bot is None or bool(allow_bot(r["bot_id"]))

        page: list = []
        if after is None:
            page += [r for r in await rows(1, None, PINNED_MAX) if keep(r)]
        key, more = after, False
        got: list = []
        for _round in range(5):                 # top up a page that the bot filter thinned
            want = limit - len(got)
            raw = await rows(0, key, want + 1)
            more = len(raw) > want
            raw = raw[:want]
            got += [r for r in raw if keep(r)]
            if raw:
                key = (raw[-1]["updated_at"] or "", raw[-1]["id"])
            if not more or len(got) >= limit:
                break
        page += got
        nxt = encode_thread_cursor(*key) if (more and key is not None) else None
        return [self._thread_from_row(r) for r in page], nxt

    async def update_thread_status(self, thread_id: str, status: str) -> None:
        await self.db.execute(
            "UPDATE threads SET status = ? WHERE id = ?", (status, thread_id)
        )
        await self.db.commit()

    async def update_thread_prefs(self, thread_id: str, patch: dict) -> dict | None:
        """Merge `patch` into a thread's prefs and return the result.

        A MERGE, not a replace: the model picker and the backdrop both write
        here and neither knows about the other, so a replace would silently
        drop whatever the other one set. A key set to None is REMOVED, which is
        how "back to the bot's default" is expressed — distinct from absent,
        which means "leave this one alone".
        """
        cur = await self.db.execute(
            "SELECT prefs FROM threads WHERE id = ?", (thread_id,))
        row = await cur.fetchone()
        if row is None:
            return None
        current: dict = {}
        if row["prefs"]:
            try:
                parsed = _json.loads(row["prefs"])
                if isinstance(parsed, dict):
                    current = parsed
            except (ValueError, TypeError):
                current = {}
        for key, value in patch.items():
            if value is None:
                current.pop(key, None)
            else:
                current[key] = value
        blob = _json.dumps(current) if current else None
        await self.db.execute(
            "UPDATE threads SET prefs = ? WHERE id = ?", (blob, thread_id))
        await self.db.commit()
        return current

    async def merge_message_metadata(self, message_id: str,
                                     patch: dict) -> MessageOut | None:
        """Merge `patch` into one message's metadata and return the fresh row.

        Same merge-not-replace rule as prefs, and for a sharper reason: four
        features write here (alternates, edit markers, reply_to, feedback) and
        a replace would let the newest one erase the others. None removes a key.
        """
        cur = await self.db.execute(
            "SELECT * FROM messages WHERE id = ?", (message_id,))
        row = await cur.fetchone()
        if row is None:
            return None
        meta: dict = {}
        if row["metadata"]:
            try:
                parsed = _json.loads(row["metadata"])
                if isinstance(parsed, dict):
                    meta = parsed
            except (ValueError, TypeError):
                meta = {}
        for key, value in patch.items():
            if value is None:
                meta.pop(key, None)
            else:
                meta[key] = value
        blob = _json.dumps(meta) if meta else None
        await self.db.execute(
            "UPDATE messages SET metadata = ? WHERE id = ?", (blob, message_id))
        await self.db.commit()
        await self._note_media_refs(message_id, blob)
        cur = await self.db.execute(
            "SELECT * FROM messages WHERE id = ?", (message_id,))
        fresh = await cur.fetchone()
        return self._message_from_row(fresh) if fresh else None

    async def messages_after(self, thread_id: str,
                             message_id: str) -> list[MessageOut]:
        """Every message in the thread newer than `message_id`, oldest first.

        Ordered by (created_at, rowid) to match list_messages, so "newer" means
        the same thing here as it does on the read path — two rows written in
        the same second still have a stable order.
        """
        cur = await self.db.execute(
            "SELECT * FROM messages WHERE thread_id = ? "
            "AND (created_at, rowid) > "
            "    (SELECT created_at, rowid FROM messages WHERE id = ?) "
            "ORDER BY created_at ASC, rowid ASC",
            (thread_id, message_id),
        )
        return [self._message_from_row(r) for r in await cur.fetchall()]

    async def set_thread_avatar(self, thread_id: str, snapshot_id: str,
                                explicit: bool = False) -> bool:
        """Re-pin one thread's avatar snapshot. Returns False for a missing thread.

        `explicit=True` marks the pin as deliberate (the thread-avatar endpoint),
        so the daily rotation's re-pin of unused threads leaves it alone.
        """
        cur = await self.db.execute(
            "UPDATE threads SET avatar_snapshot = ?, avatar_pinned = ? WHERE id = ?",
            (snapshot_id, 1 if explicit else 0, thread_id),
        )
        await self.db.commit()
        return cur.rowcount > 0

    async def repin_unused_thread_avatars(self, bot_id: str, snapshot_id: str) -> list[str]:
        """Point every UNUSED thread of a bot at the (new) current avatar.

        A thread wears the face it started under — but a thread with no
        messages hasn't started: it was pre-created (the daily rollover does
        this, and so do agents) and pinning it to the face that happened to be
        current at INSERT time is how "today's chat wears yesterday's picture"
        happens when the avatar changes in between. The first message freezes
        the face; this never touches a thread that has one.

        Returns the ids that changed so the caller can broadcast them.
        """
        cur = await self.db.execute(
            """
            SELECT id FROM threads
            WHERE bot_id = ?
              AND COALESCE(avatar_snapshot, '') != ?
              AND COALESCE(avatar_pinned, 0) = 0
              AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = threads.id)
            """,
            (bot_id, snapshot_id),
        )
        ids = [r[0] for r in await cur.fetchall()]
        if ids:
            await self.db.executemany(
                "UPDATE threads SET avatar_snapshot = ? WHERE id = ?",
                [(snapshot_id, tid) for tid in ids],
            )
            await self.db.commit()
        return ids

    async def set_title_if_empty(self, thread_id: str, title: str) -> bool:
        """Set the title only if it's currently NULL/empty. Returns True if set."""
        cur = await self.db.execute(
            "UPDATE threads SET title = ? WHERE id = ? AND (title IS NULL OR title = '')",
            (title, thread_id),
        )
        await self.db.commit()
        return cur.rowcount > 0

    async def rename_thread(self, thread_id: str, title: str) -> None:
        await self.db.execute(
            "UPDATE threads SET title = ? WHERE id = ?", (title, thread_id)
        )
        await self.db.commit()

    async def archive_thread(self, thread_id: str) -> None:
        await self.db.execute(
            "UPDATE threads SET is_archived = 1 WHERE id = ?", (thread_id,)
        )
        await self.db.commit()

    async def set_archived(self, thread_id: str, archived: bool) -> None:
        """Archive (True) or move back to the rail (False). The row, its messages and its
        position (``updated_at``) are untouched, so a moved-back chat lands where it was."""
        if archived:
            await self.db.execute("UPDATE threads SET is_archived = 1 WHERE id = ?", (thread_id,))
        else:
            # moved back by hand: counts as a visit, or tonight's "archive after N months"
            # (which skips a chat read since the cutoff) would archive it again
            await self.db.execute(
                "UPDATE threads SET is_archived = 0, last_read_at = MAX(COALESCE(last_read_at, ''), ?) "
                "WHERE id = ?", (now_iso(), thread_id))
        await self.db.commit()

    async def delete_thread(self, thread_id: str) -> None:
        await self.db.execute("DELETE FROM threads WHERE id = ?", (thread_id,))
        await self.db.commit()

    async def pin_thread(self, thread_id: str, pinned: bool) -> None:
        await self.db.execute(
            "UPDATE threads SET is_pinned = ? WHERE id = ?", (1 if pinned else 0, thread_id)
        )
        await self.db.commit()

    async def mark_thread_read(self, thread_id: str) -> None:
        await self.db.execute(
            "UPDATE threads SET last_read_at = ? WHERE id = ?", (now_iso(), thread_id)
        )
        await self.db.commit()

    async def unread_summary(self, *, principal: Any = _ALL_OWNERS) -> list[dict]:
        """Threads with unread bot messages: [{thread_id, bot_id, unread_since}]. With
        ``principal`` (4.0) only that caller's own threads."""
        # Only threads with something newer than their last read can be unread (add_message
        # keeps updated_at >= every message's created_at), and that is exactly the partial
        # index idx_threads_owner_unread (011_scale): the WHERE below repeats its terms
        # verbatim so SQLite may use it. One equality seek per owner value.
        owners = _owner_values(principal, None)
        rows: list = []
        for value in (owners if owners is not None else [_ALL_OWNERS]):
            frag, extra = ("", []) if value is _ALL_OWNERS else _owner_eq(value)
            cur = await self.db.execute(
                f"""
                SELECT t.id AS thread_id, t.bot_id,
                       {self._UNREAD_SQL}
                FROM threads t
                WHERE {frag + " AND " if frag else ""}t.is_archived = 0
                  AND (t.last_read_at IS NULL OR t.last_read_at < t.updated_at)
                """, extra
            )
            rows += await cur.fetchall()
        return [
            {"thread_id": r["thread_id"], "bot_id": r["bot_id"], "unread_since": r["unread_since"]}
            for r in rows if r["unread_since"]
        ]

    async def find_or_create_daily_thread(
        self, bot_id: str, date: str | None = None, title: str | None = None,
        *, owner: str | None,
    ) -> tuple[ThreadOut, bool]:
        """Find-or-create a stable daily thread for a bot.

        Daily threads use a deterministic id (`daily-<bot>-<date>`) so OpenClaw
        cron/timers can post to "today" repeatedly without spawning duplicates.
        Returns (thread, created).

        ``owner`` (required): whose daily thread. The Owner (or None, an install
        without one) keeps the cron-compatible ``daily-<bot>-<date>``; any other
        profile gets its own ``daily-<bot>-<date>-<first 8 of its id>``.
        """
        d = date or local_date()
        tid = daily_thread_id(bot_id, d, owner)
        existing = await self.get_thread(tid)
        if existing:
            return existing, False
        try:
            # The daily rollover is an ELIGIBLE creation: normally it runs
            # right after the 02:00 rotation and therefore takes the day's
            # daily-face slot; a same-day re-creation (the daily cleanup can
            # delete an unused daily thread) draws from the pool instead.
            thread = await self.create_thread(
                bot_id=bot_id, title=title or f"Daily · {d}", thread_id=tid,
                avatar_from_pool=True, owner_profile_id=owner,
            )
            return thread, True
        except sqlite3.IntegrityError:
            # Concurrent create (e.g. two cron pushes hitting the same daily id
            # at once) — the other writer won the race. Return its thread.
            existing = await self.get_thread(tid)
            if existing:
                return existing, False
            raise

    async def find_or_create_system_thread(
        self, bot_id: str, date: str | None = None, title: str | None = None,
        *, owner: str | None,
    ) -> tuple[ThreadOut, bool]:
        """Find-or-create the System thread of the week that contains ``date``.

        One thread per calendar week, with a deterministic id
        (``system-<bot>-<monday>``) so a sender can compute it and two
        concurrent first posts of the week land in ONE thread (the loser of
        the race re-reads the winner's row, exactly like the daily thread).

        The week runs Monday 00:00 to Sunday 24:00 in the host's local time;
        ``week_start`` is the only place that arithmetic lives.

        ``avatar_from_pool`` is False: the daily rollover is an ELIGIBLE
        creation that takes the day's face, and a System thread is usually
        created BEFORE the day's personal thread — it must not spend the day's
        face on the machine thread and leave the personal one in a random
        pool pair.

        Creating week N retires week N-1 (archived, unpinned): one thread a
        week is 52 rows a year, all of them in the rail.
        """
        week = week_start(date or local_date())
        tid = system_thread_id(bot_id, week)
        existing = await self.get_thread(tid)
        if existing:
            return existing, False
        try:
            thread = await self.create_thread(
                bot_id=bot_id, title=title or system_thread_title(week),
                thread_id=tid, avatar_from_pool=False, owner_profile_id=owner,
            )
        except sqlite3.IntegrityError:
            # Concurrent create (two cron pushes hitting the same Monday id at
            # once) — the other writer won the race. Return its thread.
            existing = await self.get_thread(tid)
            if existing:
                return existing, False
            raise
        await self.archive_previous_system_thread(bot_id, week)
        return thread, True

    async def archive_previous_system_thread(self, bot_id: str, week: str) -> None:
        """Retire the week before ``week`` (archived, unpinned). One line."""
        prev = week_start((_date.fromisoformat(week) - timedelta(days=7)).isoformat())
        prev_id = system_thread_id(bot_id, prev)
        await self.db.execute(
            "UPDATE threads SET is_archived = 1, is_pinned = 0 WHERE id = ? AND is_archived = 0",
            (prev_id,))
        await self.db.commit()

    # -- messages ----------------------------------------------------------- #

    async def transcript_items_seen(self, thread_id: str) -> set[str]:
        """Every transcript item already accounted for in this thread.

        Read once per sweep rather than per item: a long thread has hundreds of
        items and the sweep runs over every recent thread on a timer.
        """
        cur = await self.db.execute(
            "SELECT item_id FROM transcript_seen WHERE thread_id = ?", (thread_id,))
        return {r[0] for r in await cur.fetchall()}

    async def mark_transcript_items(self, thread_id: str, item_ids: list[str]) -> None:
        """Record items as considered — delivered OR found already present.

        Both outcomes mean the same thing to a gap-filler: this item is in the
        chat, stop looking at it. Written after the items are processed, so a
        failed pass simply reconsiders them next time.
        """
        if not item_ids:
            return
        ts = now_iso()
        await self.db.executemany(
            "INSERT OR IGNORE INTO transcript_seen (item_id, thread_id, created_at) "
            "VALUES (?, ?, ?)", [(i, thread_id, ts) for i in item_ids])
        await self.db.commit()

    async def untouched_seeded_thread(self, source_id: str) -> str | None:
        """The thread whose ONLY message is the one stored under ``source_id`` (a seeded
        guide or kit chat nobody wrote in), or None. Used to replace an outdated copy of a
        shipped chat instead of leaving two of it in the list."""
        if not source_id:
            return None
        cur = await self.db.execute(
            "SELECT m.thread_id, (SELECT COUNT(*) FROM messages x WHERE x.thread_id = m.thread_id) "
            "FROM messages m WHERE m.source_id = ? LIMIT 1", (source_id,))
        row = await cur.fetchone()
        return str(row[0]) if row is not None and int(row[1]) == 1 else None

    async def unsourced_thread_titled(self, bot_id: str, owner_profile_id: str, title: str) -> str | None:
        """A thread of ``bot_id`` owned by ``owner_profile_id`` whose title is exactly ``title``
        and which holds no kit-posted message: a hand-made or pre-4.2 guide chat the kit must not
        post a second time. None when there is none."""
        cur = await self.db.execute(
            "SELECT t.id FROM threads t WHERE t.bot_id = ? AND t.owner_profile_id = ? AND t.title = ? "
            "AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id "
            "AND m.source_id LIKE 'kit:%') ORDER BY t.created_at LIMIT 1",
            (bot_id, owner_profile_id, title))
        row = await cur.fetchone()
        return str(row[0]) if row is not None else None

    async def source_id_seen(self, source_id: str) -> bool:
        """Has a message with this source identity already been stored?

        The primary dedup. Content comparison could only ever look at the
        trailing assistant run — a re-scan from offset 0 therefore replayed
        everything above the last user message into the family chat. Identity
        does not care how far back it was, or whether the text repeats a
        legitimate earlier reply ("Done.", "No new items today.") that content
        matching would have wrongly swallowed.
        """
        if not source_id:
            return False
        cur = await self.db.execute(
            "SELECT 1 FROM messages WHERE source_id = ? LIMIT 1", (source_id,))
        return await cur.fetchone() is not None

    async def add_message(
        self,
        thread_id: str,
        role: str,
        content: str,
        media_url: str | None = None,
        metadata: dict[str, Any] | None = None,
        msg_id: str | None = None,
        created_at: str | None = None,
        source_id: str | None = None,
    ) -> MessageOut:
        mid = msg_id or new_id()
        # A RECOVERED message keeps its original time. The gap sweep imports
        # answers a live path missed — sometimes days later — and stamping them
        # "now" files a Monday reply at the bottom of Monday's thread dated
        # Wednesday, out of order inside its own conversation. Observed the
        # first time the sweep ran: 41 messages from three different days all
        # landed at once, timestamped today.
        ts = created_at or now_iso()
        meta_json = _json.dumps(metadata) if metadata else None
        # owner_profile_id: the thread's, in the same statement (the search index files the
        # message under it; see ensure_owner_fts).
        await self.db.execute(
            "INSERT INTO messages (id, thread_id, role, content, media_url, created_at, metadata, "
            "source_id, owner_profile_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT owner_profile_id FROM threads WHERE id = ?))",
            (mid, thread_id, role, content, media_url, ts, meta_json, source_id, thread_id),
        )
        # Bump the thread's updated_at so it sorts to the top of the list —
        # but only FORWARD. A recovered message keeps its original created_at
        # (above), and an unconditional write here let one backfilled old
        # answer shove a thread with today's activity back days: off the top
        # of the list, and out of the gap sweep's 48-hour recency window,
        # which silently exempted exactly the threads being repaired from
        # further repair.
        await self.db.execute(
            "UPDATE threads SET updated_at = MAX(COALESCE(updated_at, ''), ?) "
            "WHERE id = ?", (ts, thread_id)
        )
        await self.db.commit()
        await self._note_media_refs(mid, media_url, content, meta_json)
        return MessageOut(
            id=mid, thread_id=thread_id, role=role, content=content,
            media_url=media_url, created_at=ts, metadata=metadata,
        )

    async def _note_media_refs(self, msg_id: str, *texts: str | None) -> None:
        """Keep ``media_refs`` current at write time (011_scale): every ``/media/`` name a
        message now shows gets ``last_ref_at`` = that message's ``created_at`` when newer. The
        maintenance task's watermark pass reconciles the rest; image retention never has to
        trust a table that is a day behind. Never fails the write it follows."""
        names = media_names_in(*texts)
        if not names:
            return
        try:
            await self.db.executemany(
                "INSERT INTO media_refs (name, last_ref_at) "
                "SELECT ?, created_at FROM messages WHERE id = ? "
                "ON CONFLICT(name) DO UPDATE SET last_ref_at = "
                "MAX(media_refs.last_ref_at, excluded.last_ref_at)",
                [(n, msg_id) for n in sorted(names)])
            await self.db.commit()
        except Exception:
            log.warning("could not record the media references of a message", exc_info=True)

    async def media_expired_name(self, names: list[str]) -> str | None:
        """The first of ``names`` the image-retention rule deleted (table ``media_expired``,
        011_scale), else None. One primary-key seek per name."""
        for name in names:
            if not name:
                continue
            cur = await self.db.execute("SELECT name FROM media_expired WHERE name = ?", (name,))
            row = await cur.fetchone()
            if row:
                return row[0]
        return None

    async def get_message(self, msg_id: str) -> MessageOut | None:
        cur = await self.db.execute("SELECT * FROM messages WHERE id = ?", (msg_id,))
        row = await cur.fetchone()
        return self._message_from_row(row) if row else None

    async def message_by_source_id(self, source_id: str) -> MessageOut | None:
        """The message stored under ``source_id`` (the inject ``delivery_key``, a gateway
        id), or None."""
        if not source_id:
            return None
        cur = await self.db.execute(
            "SELECT * FROM messages WHERE source_id = ? LIMIT 1", (source_id,))
        row = await cur.fetchone()
        return self._message_from_row(row) if row else None

    async def get_message_source_id(self, msg_id: str) -> str | None:
        # Just the source_id column — the wipe-fix path needs it for the
        # identity check without paying for a full MessageOut roundtrip and
        # without leaking source_id onto the wire (MessageOut deliberately
        # omits it; only this rare-race dedup gate reads it back from the row).
        cur = await self.db.execute(
            "SELECT source_id FROM messages WHERE id = ?", (msg_id,))
        row = await cur.fetchone()
        return row["source_id"] if row else None

    async def delete_message(self, msg_id: str) -> None:
        await self.db.execute("DELETE FROM messages WHERE id = ?", (msg_id,))
        await self.db.commit()

    async def media_urls_in_messages(self, urls: list[str]) -> set[str]:
        """Which of ``urls`` (``/media/<name>``) a chat message still shows, as
        its attachment or inside its text. Image Studio asks before it deletes a
        picture's file, so "send to chat" never leaves a broken image behind."""
        wanted = list(dict.fromkeys(u for u in urls if u))
        found: set[str] = set()
        # One scan per chunk of URLs, not one per URL: the WHERE keeps only rows that
        # mention any of them and Python decides which. Chunked under SQLite's
        # host-parameter limit (two parameters per URL).
        for i in range(0, len(wanted), 200):
            chunk = wanted[i:i + 200]
            marks = ",".join("?" * len(chunk))
            hits = " OR ".join("instr(content, ?) > 0" for _ in chunk)
            cur = await self.db.execute(
                f"SELECT media_url, content FROM messages WHERE media_url IN ({marks}) OR {hits}",
                (*chunk, *chunk))
            for row in await cur.fetchall():
                media, content = row[0] or "", row[1] or ""
                for url in chunk:
                    if url not in found and (media == url or url in content):
                        found.add(url)
            if len(found) == len(wanted):
                break
        return found

    async def update_message_content(self, msg_id: str, content: str) -> None:
        await self.db.execute(
            "UPDATE messages SET content = ? WHERE id = ?", (content, msg_id))
        await self.db.commit()
        await self._note_media_refs(msg_id, content)

    # Machine posts made before the `metadata.notice` convention existed
    # (2026-09-25), by leading text → notice level. Deliberately narrow: only
    # the run-report and summary shapes that are unambiguously status lines.
    # 📬 report deliveries, story progress and ●/■ practice rows stay as they
    # are. An optional leading `**` covers box-smoke's bold form.
    NOTICE_BACKFILL_PREFIXES: tuple[tuple[str, str], ...] = (
        ("🔧 Run", "info"),
        ("📊", "info"),
        ("❌ Run", "error"),
        ("⚠️ Run", "warn"),
        ("✅ RECOVERED", "ok"),
    )

    async def backfill_machine_notices(self) -> int:
        """Mark old injected status lines as collapsed notices: set
        ``$.sub = true`` and ``$.notice = {"level": …}`` on ``origin='inject'``
        rows whose content starts with one of NOTICE_BACKFILL_PREFIXES and that
        carry no ``notice`` yet. Returns the number of rows changed."""
        total = 0
        for prefix, level in self.NOTICE_BACKFILL_PREFIXES:
            cur = await self.db.execute(
                """
                UPDATE messages
                   SET metadata = json_set(metadata, '$.sub', json('true'),
                                           '$.notice', json_object('level', ?))
                 WHERE json_valid(metadata)
                   AND json_extract(metadata, '$.origin') = 'inject'
                   AND json_extract(metadata, '$.notice') IS NULL
                   AND (substr(content, 1, ?) = ? OR substr(content, 1, ?) = ?)
                """,
                (level, len(prefix), prefix, len(prefix) + 2, "**" + prefix))
            total += cur.rowcount or 0
            await cur.close()
        await self.db.commit()
        return total

    async def update_message_metadata(self, msg_id: str,
                                      metadata: dict[str, Any] | None) -> None:
        """Replace a message's metadata blob (callers merge first)."""
        blob = _json.dumps(metadata) if metadata else None
        await self.db.execute(
            "UPDATE messages SET metadata = ? WHERE id = ?", (blob, msg_id))
        await self.db.commit()
        await self._note_media_refs(msg_id, blob)

    # ----------------------------------------------------------------- #
    # Image jobs
    #
    # Deliberately thin: no ORM, no state machine in SQL. The worker owns the
    # transitions; these four calls just make them durable. Every write stamps
    # `updated_at`, which is what the resume path uses to tell a job that is
    # merely slow from one whose worker died.
    # ----------------------------------------------------------------- #

    async def add_image_job(self, job_id: str, message_id: str, thread_id: str,
                            bot_id: str, spec: str, *,
                            state: str = "queued",
                            callback_token: str | None = None) -> dict:
        ts = now_iso()
        await self.db.execute(
            "INSERT INTO image_jobs (id, message_id, thread_id, bot_id, spec, "
            "state, callback_token, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (job_id, message_id, thread_id, bot_id, spec, state,
             callback_token, ts, ts))
        await self.db.commit()
        return {"id": job_id, "message_id": message_id, "thread_id": thread_id,
                "bot_id": bot_id, "spec": spec, "state": state,
                "rig_job_id": None, "error": None, "media_url": None,
                "callback_token": callback_token, "progress": None,
                "seed": None, "created_at": ts, "updated_at": ts}

    async def update_image_job(self, job_id: str, *, require_open: bool = False,
                               **fields: Any) -> int:
        """Patch a job row. Only the columns named are touched.

        A whitelist rather than an f-string over ``fields``: this is the one
        place a caller's dict reaches SQL, and a typo'd key should be a loud
        KeyError here rather than a silently-ignored update that leaves a job
        stuck in `running` forever.

        ``require_open`` makes the write a COMPARE-AND-SET on the state, and
        the returned rowcount says whether it landed. Every write that ENDS a
        job must use it, because two coroutines can hold the same row: the
        deadline sweep and a delivery that is still inside `fetch()`. Without
        the predicate the loser overwrites the winner, and both orderings are
        wrong — a delivered picture rewritten into "⚠️ timed out", or a
        terminal row un-terminaled. It also covers the row simply being GONE
        (deleting the placeholder cascades the job away), which is how a
        delivery into a deleted thread used to write a file, rewrite nothing
        and log "delivered".
        """
        allowed = ("state", "rig_job_id", "error", "media_url", "progress",
                   "seed")
        sets, values = [], []
        for k, v in fields.items():
            if k not in allowed:
                raise KeyError(f"image_jobs has no updatable column {k!r}")
            sets.append(f"{k} = ?")
            values.append(v)
        if not sets:
            return 0
        sets.append("updated_at = ?")
        values.extend([now_iso(), job_id])
        where = "id = ?"
        if require_open:
            where += " AND state IN ('queued', 'running')"
        cur = await self.db.execute(
            f"UPDATE image_jobs SET {', '.join(sets)} WHERE {where}", values)
        await self.db.commit()
        return cur.rowcount or 0

    async def get_image_job(self, job_id: str) -> dict | None:
        cur = await self.db.execute(
            "SELECT * FROM image_jobs WHERE id = ?", (job_id,))
        row = await cur.fetchone()
        return dict(row) if row else None

    async def open_image_jobs(self) -> list[dict]:
        """Every job that has not reached a terminal state, oldest first."""
        cur = await self.db.execute(
            "SELECT * FROM image_jobs WHERE state IN ('queued', 'running') "
            "ORDER BY created_at")
        return [dict(r) for r in await cur.fetchall()]

    async def open_image_jobs_for_thread(self, thread_id: str) -> list[dict]:
        """Open jobs belonging to one thread — what a delete has to withdraw.

        Deleting the thread cascades the placeholder away, so nothing is left
        to rewrite; the render on the rig, however, keeps burning a GPU unless
        somebody says otherwise.
        """
        cur = await self.db.execute(
            "SELECT * FROM image_jobs WHERE thread_id = ? "
            "AND state IN ('queued', 'running') ORDER BY created_at",
            (thread_id,))
        return [dict(r) for r in await cur.fetchall()]

    async def open_image_jobs_for_message(self, message_id: str) -> list[dict]:
        """Open jobs whose placeholder is this message. Same reasoning."""
        cur = await self.db.execute(
            "SELECT * FROM image_jobs WHERE message_id = ? "
            "AND state IN ('queued', 'running')", (message_id,))
        return [dict(r) for r in await cur.fetchall()]

    async def get_last_user_message(self, thread_id: str) -> MessageOut | None:
        cur = await self.db.execute(
            "SELECT * FROM messages WHERE thread_id = ? AND role = 'user' "
            "ORDER BY created_at DESC, rowid DESC LIMIT 1",
            (thread_id,),
        )
        row = await cur.fetchone()
        return self._message_from_row(row) if row else None

    async def pending_feedback_messages(self, thread_id: str,
                                        limit: int = 3) -> list[MessageOut]:
        """Assistant replies in this thread carrying a vote the agent has not
        been told about yet (``metadata.feedback.pending``), oldest first.

        Paired with :func:`merge_message_metadata`: the caller (see
        main._pending_feedback_lines) appends a fixed-template note per row
        returned here, then writes ``pending: False`` back onto that same
        row so a later turn does not repeat it. Booleans round-trip through
        this column as JSON `true`/`1` depending on how they were written
        (see the `job_announce` check above), so all three spellings are
        matched the same defensive way.
        """
        cur = await self.db.execute(
            "SELECT * FROM messages WHERE thread_id = ? AND role = 'assistant' "
            "AND json_extract(metadata, '$.feedback.pending') IN (1, 'true', 'True') "
            "ORDER BY created_at ASC, rowid ASC LIMIT ?",
            (thread_id, limit),
        )
        return [self._message_from_row(r) for r in await cur.fetchall()]

    async def has_assistant_message(self, thread_id: str) -> bool:
        """Whether the thread already holds any assistant reply (cheap probe —
        the reaction autopilot uses it to spot a day-thread's opening reply)."""
        cur = await self.db.execute(
            "SELECT 1 FROM messages WHERE thread_id = ? AND role = 'assistant' LIMIT 1",
            (thread_id,))
        return await cur.fetchone() is not None

    async def list_messages(
        self, thread_id: str, limit: int = 200, before_id: str | None = None,
        since: str | None = None, until: str | None = None,
    ) -> tuple[list[MessageOut], bool]:
        """Return up to `limit` messages oldest→newest, with a has_more flag.

        When `before_id` is given, returns the page of messages immediately
        preceding that message (for scroll-back pagination).

        ``since`` / ``until`` bound the window by ``created_at`` (both
        INCLUSIVE, in the same UTC ISO shape the rows are stored in). They
        exist so a reader can ask for "this week" instead of the newest N
        rows — the newest-100 read silently dropped the early week, which is
        exactly when the thing that needed a human was posted.
        """
        params: list[Any] = [thread_id]
        sql = "SELECT * FROM messages WHERE thread_id = ?"
        if since:
            sql += " AND created_at >= ?"
            params.append(since)
        if until:
            sql += " AND created_at <= ?"
            params.append(until)
        if before_id:
            # Only apply the cursor if it resolves to a real row IN THIS THREAD;
            # otherwise a stale/foreign before_id makes the row-value comparison
            # NULL (empty page) or anchors on another thread's timeline.
            cur = await self.db.execute(
                "SELECT 1 FROM messages WHERE id = ? AND thread_id = ?",
                (before_id, thread_id),
            )
            anchor = await cur.fetchone()
            if anchor:
                sql += (
                    " AND (created_at, rowid) < "
                    "(SELECT created_at, rowid FROM messages WHERE id = ?)"
                )
                params.append(before_id)
        sql += " ORDER BY created_at DESC, rowid DESC LIMIT ?"
        params.append(limit + 1)

        cur = await self.db.execute(sql, params)
        rows = await cur.fetchall()
        has_more = len(rows) > limit
        rows = rows[:limit]
        msgs = [self._message_from_row(r) for r in reversed(rows)]
        return msgs, has_more

    async def count_thread_messages(self, thread_id: str, since: str | None = None,
                                     until: str | None = None) -> int:
        """How many messages ONE thread holds (optionally inside a window).

        The count is what a reader checks against: "I read 150 of 150" is a
        fact, "I read the newest 100" is a guess. (``count_messages`` counts
        every message in the database — a different question.)
        """
        sql = "SELECT COUNT(*) FROM messages WHERE thread_id = ?"
        params: list[Any] = [thread_id]
        if since:
            sql += " AND created_at >= ?"
            params.append(since)
        if until:
            sql += " AND created_at <= ?"
            params.append(until)
        cur = await self.db.execute(sql, params)
        row = await cur.fetchone()
        return int(row[0]) if row else 0

    # -- file server -------------------------------------------------------- #

    async def add_file(
        self, name: str, stored_name: str, size: int, mime: str | None,
        source: str = "chat", *, owner_profile_id: str | None,
    ) -> dict:
        """``owner_profile_id`` (required): the uploader's profile; the Owner for a
        machine or agent drop. Not part of the returned record (server-side only)."""
        fid = new_id()
        ts = now_iso()
        await self.db.execute(
            "INSERT INTO files (id, name, stored_name, size, mime, created_at, source, owner_profile_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (fid, name, stored_name, size, mime, ts, source, owner_profile_id),
        )
        await self.db.commit()
        return {"id": fid, "name": name, "stored_name": stored_name,
                "size": size, "mime": mime, "created_at": ts, "source": source}

    async def adopt_file(
        self, name: str, stored_name: str, size: int, mime: str | None,
        created_at: str, source: str = "fileserver", *, owner_profile_id: str | None,
    ) -> dict:
        """Insert a row for a blob that is ALREADY on disk.

        Same as add_file() but the caller supplies created_at (the blob's mtime)
        instead of "now", so an adopted file keeps its real age — retention
        (delete_files_before) and the listing order stay honest.
        """
        fid = new_id()
        await self.db.execute(
            "INSERT INTO files (id, name, stored_name, size, mime, created_at, source, owner_profile_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (fid, name, stored_name, size, mime, created_at, source, owner_profile_id),
        )
        await self.db.commit()
        return {"id": fid, "name": name, "stored_name": stored_name,
                "size": size, "mime": mime, "created_at": created_at,
                "source": source}

    async def list_files(self, *, owner_ids: set[str | None] | None = None) -> list[dict]:
        """Every file - or, with ``owner_ids`` (4.0; ``ownership.readable_owner_ids``), only
        those owners' (``None`` in the set = the NULL-owner rows, the protected Admin's)."""
        frag, params = _file_owner_where(owner_ids)
        cur = await self.db.execute(
            f"SELECT * FROM files{' WHERE ' + frag if frag else ''} "
            "ORDER BY created_at DESC, rowid DESC", params)
        rows = await cur.fetchall()
        return [_public_file(r) for r in rows]

    async def total_file_bytes(self) -> int:
        """Sum of all recorded blob sizes (chat + fileserver). Backs the
        server-wide storage cap so uploads can't fill the disk unbounded."""
        cur = await self.db.execute("SELECT COALESCE(SUM(size), 0) FROM files")
        row = await cur.fetchone()
        return int(row[0]) if row and row[0] is not None else 0

    async def get_file(self, file_id: str) -> dict | None:
        cur = await self.db.execute("SELECT * FROM files WHERE id = ?", (file_id,))
        row = await cur.fetchone()
        return _public_file(row) if row else None

    async def file_owner(self, file_id: str) -> str | None:
        """The owner profile id of a file (None: no such file, or not assigned yet)."""
        cur = await self.db.execute("SELECT owner_profile_id FROM files WHERE id = ?", (file_id,))
        row = await cur.fetchone()
        return row[0] if row else None

    async def delete_file(self, file_id: str) -> dict | None:
        f = await self.get_file(file_id)
        if f:
            await self.db.execute("DELETE FROM files WHERE id = ?", (file_id,))
            await self.db.commit()
        return f

    async def delete_files_before(self, cutoff_iso: str, *,
                                  owner_ids: set[str | None] | None = None) -> list[dict]:
        """Delete all files with created_at <= cutoff (inclusive) - with ``owner_ids``, only
        those owners' (see :meth:`list_files`). Returns them so the caller can remove the
        blobs from disk."""
        frag, params = _file_owner_where(owner_ids)
        where = "created_at <= ?" + (f" AND {frag}" if frag else "")
        args = [cutoff_iso, *params]
        cur = await self.db.execute(f"SELECT * FROM files WHERE {where}", args)
        rows = [_public_file(r) for r in await cur.fetchall()]
        if rows:
            await self.db.execute(f"DELETE FROM files WHERE {where}", args)
            await self.db.commit()
        return rows

    # ----------------------------------------------------------------- #
    # Jobs board (added 2026-09-14)
    #
    # Storage for the additive jobs / job_events / job_feedback /
    # job_profile tables. All four are simple — the write paths are the
    # only complicated thing (atomic vote + event + feedback + recompute),
    # which lives in apps/jobboard/backend.py, not here.
    # ----------------------------------------------------------------- #

    async def get_job(self, job_id: str) -> dict | None:
        """Look up a job by its ``job_id`` (the row PK).

        Older code called this with a ``thread_id``; the migration to the
        monthly-thread model changed the PK, so the public method is keyed
        by ``job_id`` now. ``get_job_by_message`` is the bridge for the
        chat panel that knows the announcement message id, not the job id.
        """
        cur = await self.db.execute(
            "SELECT * FROM jobs WHERE job_id = ?", (job_id,))
        row = await cur.fetchone()
        return dict(row) if row else None

    async def get_job_by_message(self, message_id: str) -> dict | None:
        """Look up the job whose announcement message id matches.

        The chat panel knows the message id; the voting flow needs the job
        row in one hop. ``idx_jobs_message`` keeps this O(1).
        """
        cur = await self.db.execute(
            "SELECT * FROM jobs WHERE message_id = ?", (message_id,))
        row = await cur.fetchone()
        return dict(row) if row else None

    async def upsert_job(self, job: dict) -> None:
        """Insert or replace the structured job row.

        Tags are stored JSON-encoded at the boundary; callers pass either a
        list or a string (already-encoded). The caller is responsible for
        the 32-tag cap and tag-trim rules — this is a dumb shelf.

        The PK is ``job_id`` (one row per JOB POSTING). ``thread_id`` is
        the monthly thread the job was posted into; multiple jobs share
        the same thread_id. ``message_id`` is the announcement message in
        that thread, written by ``create_job_from_dict`` and patched in
        via ``update_job_message_id`` after the message insert.
        """
        tags = job.get("tags") or []
        if isinstance(tags, list):
            import json as _json
            tags_json = _json.dumps(tags)
        else:
            tags_json = tags
        await self.db.execute(
            "INSERT OR REPLACE INTO jobs ("
            "job_id, thread_id, message_id, url, title, company, location,"
            "remote_type, seniority, salary_min, salary_max, salary_currency,"
            "tags, source_agent, source_run_id, posted_at, first_seen,"
            "last_seen, brief, state, duplicate_of, expires_at, created_at,"
            "updated_at, apply_by, closed_reason, prev_state, link_status,"
            "link_checked_at, link_strikes, link_signal, facts, fit_score,"
            "fit, review_by)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, "
            "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (job["job_id"], job["thread_id"], job.get("message_id"),
             job["url"], job["title"],
             job.get("company", ""), job.get("location", ""),
             job.get("remote_type", "unknown"),
             job.get("seniority", "unknown"),
             job.get("salary_min"), job.get("salary_max"),
             job.get("salary_currency", "USD"), tags_json,
             job.get("source_agent", ""), job.get("source_run_id"),
             job.get("posted_at"), job["first_seen"], job["last_seen"],
             job.get("brief", ""), job.get("state", "pending"),
             job.get("duplicate_of"), job.get("expires_at"),
             job["created_at"], job["updated_at"],
             job.get("apply_by"), job.get("closed_reason"),
             job.get("prev_state"), job.get("link_status") or "unknown",
             job.get("link_checked_at"), int(job.get("link_strikes") or 0),
             job.get("link_signal"), job.get("facts") or "{}",
             job.get("fit_score"), job.get("fit"), job.get("review_by")),
        )
        await self.db.commit()

    async def list_all_jobs(self) -> list[dict]:
        """Every job row, no limit (the board filters/sorts/pages in Python)."""
        cur = await self.db.execute("SELECT * FROM jobs")
        return [dict(r) for r in await cur.fetchall()]

    async def update_job_fields(self, job_id: str, **cols: Any) -> None:
        """Update allow-listed ``jobs`` columns in one commit.

        ``updated_at`` is bumped only when ``state``, ``facts`` or
        ``apply_by`` changes; a link report or a rescore leaves it alone so
        the row does not look freshly edited. Any other column is a KeyError.
        """
        if not cols:
            return
        for k in cols:
            if k not in JOB_UPDATABLE_COLUMNS:
                raise KeyError(f"jobs has no updatable column {k!r}")
        sets = [f"{k} = ?" for k in cols]
        values = list(cols.values())
        if {"state", "facts", "apply_by"} & set(cols):
            sets.append("updated_at = ?")
            values.append(now_iso())
        values.append(job_id)
        await self.db.execute(
            f"UPDATE jobs SET {', '.join(sets)} WHERE job_id = ?", values)
        await self.db.commit()

    async def update_job_fits(
        self, rows: list[tuple[str, int | None, str | None]],
    ) -> None:
        """Store ``(job_id, fit_score, fit_json)`` for many jobs, one commit,
        without touching ``updated_at``."""
        if not rows:
            return
        await self.db.executemany(
            "UPDATE jobs SET fit_score = ?, fit = ? WHERE job_id = ?",
            [(score, fit, jid) for jid, score, fit in rows])
        await self.db.commit()

    async def update_job_facts_bulk(
        self, rows: list[tuple[str, str]],
    ) -> None:
        """Store ``(job_id, facts_json)`` for many jobs, one commit, without
        touching ``updated_at`` (a rescore refreshing heuristic facts is not an
        edit)."""
        if not rows:
            return
        await self.db.executemany(
            "UPDATE jobs SET facts = ? WHERE job_id = ?",
            [(f, jid) for jid, f in rows])
        await self.db.commit()

    async def find_monthly_thread(self, bot_id: str, year: int,
                                   month: int) -> ThreadOut | None:
        """Find the per-month jobs discussion thread for (bot_id, year,
        month).

        Thread title format is ``Jobs — YYYY-MM`` (e.g. ``Jobs — 2026-09``).
        The structured ``YYYY-MM`` suffix makes the lookup deterministic
        regardless of locale — the API layer renders a friendly
        ``September 2026`` display label from this canonical key.
        """
        title = jobs_monthly_thread_title(year, month)
        cur = await self.db.execute(
            "SELECT * FROM threads WHERE bot_id = ? AND title = ?"
            "  AND is_archived = 0"
            "  ORDER BY created_at ASC LIMIT 1",
            (bot_id, title))
        row = await cur.fetchone()
        if not row:
            return None
        return self._thread_from_row(row)

    async def list_monthly_threads(self, bot_id: str) -> list[ThreadOut]:
        """Return every monthly-thread row for ``bot_id``, newest first.

        Matches the canonical title prefix ``Jobs — `` and returns the
        full ThreadOut. The API layer parses the ``YYYY-MM`` suffix off
        each title to compute a friendly month label and a chronological
        sort key.
        """
        cur = await self.db.execute(
            "SELECT * FROM threads WHERE bot_id = ? AND is_archived = 0"
            "  AND (title LIKE 'Jobs — %' OR title LIKE 'Jobs - %')"
            "  ORDER BY created_at DESC",
            (bot_id,))
        rows = await cur.fetchall()
        out: list[ThreadOut] = []
        for row in rows:
            out.append(self._thread_from_row(row))
        return out

    async def list_jobs(self, *, state: str | None = None,
                        source_agent: str | None = None,
                        tag: str | None = None,
                        thread_id: str | None = None,
                        limit: int = 200) -> list[dict]:
        """List job rows. Filtering is intentionally minimal in the storage
        layer — the router does full-text + score-based selection on top of
        this set.

        ``thread_id`` filters to the jobs that live in a given monthly
        thread. ``state``, ``source_agent``, and ``tag`` keep their prior
        meaning and combine with AND.
        """
        sql = "SELECT * FROM jobs WHERE 1=1"
        params: list[Any] = []
        if state:
            sql += " AND state = ?"
            params.append(state)
        if source_agent:
            sql += " AND source_agent = ?"
            params.append(source_agent)
        if tag:
            sql += " AND tags LIKE ?"
            params.append(f'%"{tag}"%')
        if thread_id:
            sql += " AND thread_id = ?"
            params.append(thread_id)
        sql += " ORDER BY updated_at DESC LIMIT ?"
        params.append(limit)
        cur = await self.db.execute(sql, params)
        return [dict(r) for r in await cur.fetchall()]

    async def update_job_state(self, job_id: str, state: str,
                               duplicate_of: str | None = None) -> None:
        await self.db.execute(
            "UPDATE jobs SET state = ?, duplicate_of = ?, updated_at = ? "
            "WHERE job_id = ?",
            (state, duplicate_of, now_iso(), job_id),
        )
        await self.db.commit()

    async def update_job_message_id(self, job_id: str,
                                    message_id: str) -> None:
        """Patch the message_id after a deferred announcement write.

        The chat-publish step in ``create_job_from_dict`` runs AFTER the
        job row is written — the row needs the message id in its
        ``updated_at`` ordering but the message needs the job id to be
        able to attribute the vote. The split is unavoidable, so this
        helper makes the second UPDATE atomic and idempotent.
        """
        await self.db.execute(
            "UPDATE jobs SET message_id = ?, updated_at = ? "
            "WHERE job_id = ?",
            (message_id, now_iso(), job_id))
        await self.db.commit()

    async def update_job_tags(self, job_id: str, tags: list[str]) -> None:
        import json as _json
        await self.db.execute(
            "UPDATE jobs SET tags = ?, updated_at = ? WHERE job_id = ?",
            (_json.dumps(tags), now_iso(), job_id),
        )
        await self.db.commit()

    async def touch_job_seen(self, job_id: str) -> None:
        await self.db.execute(
            "UPDATE jobs SET last_seen = ? WHERE job_id = ?",
            (now_iso(), job_id))
        await self.db.commit()

    async def add_job_event(self, event: dict) -> None:
        await self.db.execute(
            "INSERT INTO job_events (id, thread_id, job_id, type, from_state,"
            " to_state, reason_tag, comment, actor, payload, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (event["id"], event["thread_id"],
             event.get("job_id") or event["thread_id"],
             event["type"],
             event.get("from_state"), event.get("to_state"),
             event.get("reason_tag"), event.get("comment"),
             event["actor"], event.get("payload"),
             event["created_at"]),
        )
        await self.db.commit()

    async def list_job_events(self, job_id: str, limit: int = 50) -> list[dict]:
        """Return events for one job. ``job_id`` is the new key; the
        column stored in ``job_events.job_id`` (added with the migration)
        is indexed for this query.
        """
        cur = await self.db.execute(
            "SELECT * FROM job_events WHERE job_id = ?"
            " ORDER BY created_at DESC, rowid DESC LIMIT ?",
            (job_id, limit))
        return [dict(r) for r in await cur.fetchall()]

    async def add_job_feedback(self, feedback: dict) -> None:
        await self.db.execute(
            "INSERT INTO job_feedback (id, thread_id, job_id, signal, reason_tag, "
            "comment, actor, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (feedback["id"], feedback["thread_id"],
             feedback.get("job_id") or feedback["thread_id"],
             feedback["signal"],
             feedback.get("reason_tag"), feedback.get("comment"),
             feedback["actor"], feedback.get("payload"),
             feedback["created_at"]),
        )
        await self.db.commit()

    async def list_job_feedback(
        self, *, thread_id: str | None = None, since: str | None = None,
        limit: int = 10000,
    ) -> list[dict]:
        """Return feedback rows in created_at ASC order.

        Profile recompute depends on ASC ordering — the fold iterates rows
        oldest-first, latest per thread wins, see apps/jobboard/jobs_score.py. Limit is
        generous so a full recompute over a long history stays single-pass.

        Filter note: ``thread_id`` here means the MONTHLY thread (so the
        "latest per thread" semantics in jobs_score still applies —
        votes are unique per monthly thread, since a user typically
        doesn't vote twice on the same job in the same month).
        """
        sql = "SELECT * FROM job_feedback WHERE 1=1"
        params: list[Any] = []
        if thread_id:
            sql += " AND thread_id = ?"
            params.append(thread_id)
        if since:
            sql += " AND created_at >= ?"
            params.append(since)
        sql += " ORDER BY created_at ASC, rowid ASC LIMIT ?"
        params.append(limit)
        cur = await self.db.execute(sql, params)
        return [dict(r) for r in await cur.fetchall()]

    async def list_job_feedback_for_job(self, job_id: str,
                                        limit: int = 200) -> list[dict]:
        """Feedback rows for ONE job, ASC order.

        ``list_job_feedback`` above is scoped to a MONTHLY thread (many jobs
        share one) for the profile fold's "latest per thread" semantics;
        computing a job's own ``last_vote`` needs the narrower, per-job
        view instead. ASC so the caller can fold forward and let a later
        `undo` cancel the vote before it, the same shape the Job Board app already
        uses for the profile recompute.
        """
        cur = await self.db.execute(
            "SELECT * FROM job_feedback WHERE job_id = ?"
            " ORDER BY created_at ASC, rowid ASC LIMIT ?",
            (job_id, limit))
        return [dict(r) for r in await cur.fetchall()]

    async def list_job_feedback_for_jobs(
        self, job_ids: list[str],
    ) -> dict[str, list[dict]]:
        """Same as ``list_job_feedback_for_job``, batched for a job LIST.

        One query instead of N — used by ``GET /api/jobs`` to attach
        ``last_vote`` to every row without an N+1 round trip per page.
        """
        if not job_ids:
            return {}
        placeholders = ",".join("?" for _ in job_ids)
        cur = await self.db.execute(
            f"SELECT * FROM job_feedback WHERE job_id IN ({placeholders})"
            " ORDER BY created_at ASC, rowid ASC",
            job_ids)
        out: dict[str, list[dict]] = {jid: [] for jid in job_ids}
        for row in await cur.fetchall():
            r = dict(row)
            out.setdefault(r["job_id"], []).append(r)
        return out

    async def list_recent_feedback(self, *, since: str | None = None,
                                   limit: int = 100) -> list[dict]:
        """Merged, newest-first feed for ``GET /api/jobs/feedback``: every
        vote/applied/undo signal (``job_feedback``) plus every free-text
        comment (``job_events`` rows of type ``comment`` that actually carry
        a comment — a job-creation event is also type ``comment`` but has
        none, and is excluded so the feed isn't noise).

        LEFT JOINs ``jobs`` for title/company/url so a caller never has to
        look a job up separately; a cascade-deleted job (thread removed)
        surfaces as empty strings rather than dropping the row, since the
        feedback itself is still real history.
        """
        limit = max(1, min(int(limit), 500))
        # Qualified per branch: both sides join `jobs`, which also has created_at.
        params: list[Any] = []
        fb_sql = (
            "SELECT jf.job_id AS job_id, j.title AS title,"
            " j.company AS company, j.url AS url, 'vote' AS kind,"
            " jf.signal AS signal, jf.reason_tag AS reason_tag,"
            " jf.comment AS comment, jf.actor AS actor,"
            " jf.created_at AS created_at"
            " FROM job_feedback jf LEFT JOIN jobs j ON j.job_id = jf.job_id"
            " WHERE 1=1" + (" AND jf.created_at >= ?" if since else "")
        )
        if since:
            params.append(since)
        ev_sql = (
            "SELECT je.job_id AS job_id, j.title AS title,"
            " j.company AS company, j.url AS url, 'comment' AS kind,"
            " NULL AS signal, je.reason_tag AS reason_tag,"
            " je.comment AS comment, je.actor AS actor,"
            " je.created_at AS created_at"
            " FROM job_events je LEFT JOIN jobs j ON j.job_id = je.job_id"
            " WHERE je.type = 'comment' AND je.comment IS NOT NULL"
            + (" AND je.created_at >= ?" if since else "")
        )
        if since:
            params.append(since)
        sql = f"{fb_sql} UNION ALL {ev_sql} ORDER BY created_at DESC LIMIT ?"
        params.append(limit)
        cur = await self.db.execute(sql, params)
        return [dict(r) for r in await cur.fetchall()]

    async def get_job_profile(self) -> dict | None:
        cur = await self.db.execute(
            "SELECT * FROM job_profile WHERE id = 1")
        row = await cur.fetchone()
        if row is None:
            # Singleton may not exist yet on a fresh DB. The recompute
            # path will write one the first time it runs; the scoring
            # path treats absence as the empty defaults.
            return None
        return dict(row)

    async def write_job_profile(self, profile: dict) -> None:
        """Replace the singleton profile row."""
        await self.db.execute(
            "INSERT OR REPLACE INTO job_profile ("
            "id, tag_weights, company_blocklist, location_blocklist,"
            " salary_history, preferred_remote, seniority_preference,"
            "yes_centroid, no_centroid, duplicate_hashes, reason_counts,"
            "yes_count, no_count, maybe_count, updated_at)"
            " VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (profile["tag_weights"], profile["company_blocklist"],
             profile["location_blocklist"], profile["salary_history"],
             profile["preferred_remote"], profile["seniority_preference"],
             profile.get("yes_centroid"), profile.get("no_centroid"),
             profile["duplicate_hashes"], profile["reason_counts"],
             profile["yes_count"], profile["no_count"],
             profile["maybe_count"], profile["updated_at"]),
        )
        await self.db.commit()

    # -- row mappers -------------------------------------------------------- #

    @staticmethod
    def _thread_from_row(row: aiosqlite.Row) -> ThreadOut:
        keys = row.keys()
        # None for threads that predate the feature — they render the live
        # avatar, which is what they have always done.
        snap = row["avatar_snapshot"] if "avatar_snapshot" in keys else None
        prefs = None
        if "prefs" in keys and row["prefs"]:
            try:
                parsed = _json.loads(row["prefs"])
                # A non-dict here is corruption, not a preference. Treated as
                # absent rather than crashing the thread list over it.
                prefs = parsed if isinstance(parsed, dict) else None
            except (ValueError, TypeError):
                prefs = None
        return ThreadOut(
            id=row["id"],
            bot_id=row["bot_id"],
            title=row["title"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            status=row["status"],
            is_archived=bool(row["is_archived"]),
            is_pinned=bool(row["is_pinned"]) if "is_pinned" in keys else False,
            last_message=row["last_message"] if "last_message" in keys else None,
            message_count=row["message_count"] if "message_count" in keys else 0,
            unread_since=row["unread_since"] if "unread_since" in keys else None,
            avatar_snapshot=snap,
            avatar_url=avatar_snapshots.url_for(row["id"], snap),
            prefs=prefs,
            # Excluded from every dump (models.ThreadOut): server-side only.
            owner_profile_id=row["owner_profile_id"] if "owner_profile_id" in keys else None,
        )

    @staticmethod
    def _message_from_row(row: aiosqlite.Row) -> MessageOut:
        meta = None
        if row["metadata"]:
            try:
                meta = _json.loads(row["metadata"])
            except (ValueError, TypeError):
                meta = None
        return MessageOut(
            id=row["id"],
            thread_id=row["thread_id"],
            role=row["role"],
            content=row["content"],
            media_url=row["media_url"],
            created_at=row["created_at"],
            metadata=meta,
            source_id=row["source_id"] if "source_id" in row.keys() else None,
        )
