"""FastAPI application: REST + WebSocket + static serving + OpenClaw bridge.

Run with:  uvicorn app.main:app --host 127.0.0.1 --port 8765
(or use ../run.sh from the project root).
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import contextvars
import errno
import inspect
import io
import json
import logging
import mimetypes
import os
import re
import secrets
import shutil
import sqlite3
import stat
import subprocess
import tempfile
import threading
import time
import uuid
from collections import OrderedDict, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, NamedTuple

import httpx
import yaml
from fastapi import (
    Body,
    Depends,
    FastAPI,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.encoders import jsonable_encoder
from fastapi.exception_handlers import (
    http_exception_handler,
)
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import GZipMiddleware, GZipResponder

from . import (
    __version__,
    _filelock,
    accounts,
    advisor,
    agents_api,
    agents_routes_api,
    agents_schedules_api,
    agents_service,
    agents_ws,
    api_common,
    app_signin,
    apps_loader,
    auth,
    avatar_pool,
    avatar_snapshots,
    backups,
    bot_rigs,
    catalog,
    characters,
    client_links,
    config,
    connections,
    credentials,
    dashboard_routes,
    database,
    deepseek_tools,
    ext_profile_hooks,
    extensions,
    firstrun,
    gateway_router,
    gateway_ws,
    harness,
    harness_sessions,
    image_access,
    image_jobs,
    image_providers,
    invariants,
    kits,
    llm_api,
    localview,
    mailforge_bridge,
    media_inventory,
    migrate,
    model_catalog,
    oidc,
    oidc_api,
    openclaw,
    openclaw_text,
    ownership,
    people_api,
    personas,
    plugins_api,
    policy,
    pool_guard,
    pool_pictures,
    practice_bridge,
    problem,
    profile_avatars,
    push,
    quick_actions,
    quicksetup,
    reactions,
    reasoning,
    recovery,
    route_policy,
    statefile,
    tools,
)
from .agents import scheduler as agent_scheduler
from .closed_re import ClosedPattern
from .config import AVATAR_DIR, FILES_DIR, FRONTEND_DIR, MEDIA_DIR, SETTINGS
from .contracts import errors
from .contracts.permissions import MACHINE_DEFAULT_SCOPES, MachineScope, Permission, Role
from .database import Database, local_date, new_id, now_iso
from .models import (
    MESSAGE_MAX_CHARS,
    AdvisorActionIn,
    BotCreateIn,
    BotPatchIn,
    DailyThreadIn,
    FireReactionIn,
    GenerateReactionIn,
    ImageJobIn,
    InjectIn,
    MessageFeedbackIn,
    MessageOut,
    PoolRefillIn,
    ReactionPatchIn,
    ReactionSettingsIn,
    SystemThreadIn,
    ThreadOut,
    UpdateBotOrderIn,
)
from .ws import manager

log = logging.getLogger("local-chat")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
# httpx logs every request at INFO — that was a journald write per minute
# per open tab, 24/7. Warnings still pass.
logging.getLogger("httpx").setLevel(logging.WARNING)

_WINDOWS = os.name == "nt"

db = Database(config.DB_PATH)
#: The instance made at import. Its path was fixed from the data directory at IMPORT time; the
#: lifespan re-derives it from ``config.DATA_DIR`` (see _lifespan_startup), so a process that
#: moved the data directory afterwards - every test does - never opens the old path.
_IMPORT_DB = db

# Per-thread locks serialise agent turns; a global semaphore caps concurrent
# subprocesses so we never overwhelm the local models.
_thread_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
#: The task that currently holds a thread's turn lock (set on entry). Lets an
#: extension's abort_turn tell a turn that is RUNNING from one still queued
#: behind the lock (cancel the queued ones, stop the running one), and keeps
#: speculation off a thread a real turn holds (app/extensions.py).
_turn_holder: dict[str, asyncio.Task | None] = {}
#: Who started a turn (TurnOptions.origin). Decided from the server's own principal,
#: never from anything a request says about itself. "" = nobody we can vouch for, which
#: everything downstream treats as background work.
ORIGIN_PERSON = "person"
ORIGIN_MACHINE = "machine"


@dataclass
class _TurnMark:
    """The latest turn to hold a thread's lock: who asked, and when it ran (epoch)."""
    origin: str
    task: asyncio.Task | None
    started: float
    ended: float | None = None
    before: _TurnMark | None = None     # the turn before this one, for its late replies


_turn_marks: dict[str, _TurnMark] = {}
#: A reply can land a little after its turn ended (the transcript follower, a gateway
#: backfill). Inside this window it still counts as that turn's reply.
_TURN_LATE_REPLY_S = 30.0
_agent_sem = asyncio.Semaphore(SETTINGS.max_concurrency)
_background: set[asyncio.Task] = set()
# Set during lifespan teardown; guards against spawning fresh background work
# (e.g. a post-turn follower) while the loop and DB are shutting down.
_shutting_down = False
#: When this process started. Every in-memory "*_24h" counter on /api/health
#: resets on restart (and the unit restarts nightly), so health reports this
#: beside them: a zero measured over four minutes is not a zero over a day.
_PROCESS_STARTED_AT = datetime.now(UTC)

# Note: SVG is deliberately excluded — an SVG served inline can carry <script>
# and would execute as a same-origin document (stored XSS). Raster formats only.
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".avif"}
# Video formats (gif-equivalents and general clips). Served with the same
# script-disabling CSP as images, so they can't execute in our origin.
VIDEO_EXTS = {".mp4", ".webm", ".mov", ".m4v", ".ogv", ".ogg", ".mkv", ".avi"}
MEDIA_EXTS = IMAGE_EXTS | VIDEO_EXTS
# Document types for chat reference (ingested for agent access).
DOC_EXTS = {
    ".md", ".txt", ".pdf", ".csv", ".json", ".yaml", ".yml", ".xml",
    ".py", ".js", ".ts", ".sh", ".bash", ".zsh", ".c", ".cpp", ".h", ".hpp",
    ".rs", ".go", ".java", ".kt", ".swift", ".rb", ".php",
    ".html", ".css", ".scss", ".less",
    ".log", ".toml", ".ini", ".cfg", ".conf",
    ".rst", ".tex", ".org", ".adoc",
}
# Text MIME types we serve inline (raw content for agent reading / preview).
_TEXT_MIMES = {
    "text/plain", "text/markdown", "text/x-markdown", "text/csv",
    "text/html", "text/css", "text/x-python", "text/x-script.python",
    "text/javascript", "text/x-typescript", "text/x-sh", "text/x-bash",
    "text/x-csrc", "text/x-c++src", "text/x-go", "text/x-java-source",
    "text/x-rust", "text/x-kotlin", "text/x-swift", "text/x-ruby",
    "text/x-php", "text/x-log",
    "application/json", "application/xml", "application/x-yaml",
    "application/x-toml", "application/javascript", "application/typescript",
}

UPLOAD_MAX_IMAGE = 25 * 1024 * 1024    # 25MB
UPLOAD_MAX_VIDEO = 200 * 1024 * 1024   # 200MB
UPLOAD_MAX_DOC = 50 * 1024 * 1024      # 50MB for documents
# Machine upload guard (plumbing, not a per-profile limit - the role table gives profiles none): an agent or cron
# holding machine:upload may store at most this many bytes a day through /api/upload, so a
# looping agent cannot fill the disk. Counted in chats.db (accounts.usage_daily) under the
# subject "machine". People have no daily limits of any kind. Env override is for tests.
MACHINE_UPLOAD_QUOTA = int(config.env("MACHINE_UPLOAD_QUOTA") or (200 * 1024 * 1024))  # 200MB/day
# Server-wide storage ceiling across ALL stored blobs (chat media + File
# Server). Prevents even trusted-LAN uploaders from filling the disk over time.
# Tunable via DISPATCH_FILES_TOTAL_MAX (bytes); 0 disables the cap.
FILES_TOTAL_MAX = int(config.env("FILES_TOTAL_MAX") or (20 * 1024 * 1024 * 1024))  # 20GB total


def _allowed_media_bases() -> list[Path]:
    home = Path.home()
    # Served/ingested media only. Workspace dirs are deliberately NOT included:
    # the normal flow ingests bytes into MEDIA_DIR first (see _normalize_media),
    # so /api/media never needs to read arbitrary agent scratch space. Exposing
    # every agent workspace tree widened the readable surface — any
    # media-extension file there became retrievable (unauthenticated when no PIN
    # is set), so the glob was removed.
    bases = [MEDIA_DIR, home / ".openclaw" / "media", Path("/tmp/openclaw")]
    resolved = []
    for b in bases:
        with contextlib.suppress(OSError):
            if _is_trustworthy_base(b):
                resolved.append(b.resolve())
    return resolved


def _is_trustworthy_base(p: Path) -> bool:
    """Is this directory safe to treat as a readable media root?

    `/tmp/openclaw` sits under a world-writable parent, so on a shared host
    anybody can create it — or replace it with a symlink to `/` — before we
    do, and every media-extension file underneath becomes retrievable through
    /api/media. A base is only honoured when it is a REAL directory (not a
    symlink) owned by the uid we run as. A base that fails the test is simply
    not a base; nothing else changes.
    """
    try:
        st = p.lstat()
    except OSError:
        return False
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        return False
    me = _filelock.current_uid()
    if me is not None and st.st_uid != me:     # no uid concept on Windows
        log.warning("ignoring media base %s: owned by uid %s, not %s",
                    p, st.st_uid, me)
        return False
    return True


# --------------------------------------------------------------------------- #
# Lifespan
# --------------------------------------------------------------------------- #


def _claim_single_instance() -> io.IOBase | None:
    """Take an exclusive lock on the data directory, or refuse to start.

    Sessions, WebSocket clients, rate-limit counters, per-thread locks and the
    background loops are all in-process dictionaries. A second process on the
    same data directory therefore does not scale the app — it silently breaks
    it: half your sockets miss broadcasts, rate limits count to half, and two
    writers race the SQLite WAL and the backup loop.

    The usual way people hit this is `uvicorn --workers 4`, which looks like an
    obvious win and produces symptoms nobody would connect to it. An advisory
    flock is the honest answer: it catches --workers, a double `docker compose
    up`, and a systemd unit racing a hand-started dev server, all with the same
    message. The lock releases automatically if the process dies, so a crash
    never leaves the app unstartable.
    """
    lock_path = config.DATA_DIR / ".instance.lock"
    try:
        fh = lock_path.open("w")
        # lockf (POSIX record locks), NOT flock. The distinction is the whole
        # behaviour: flock locks are owned by the open file DESCRIPTION, so a
        # second lock inside the same process fails — which broke the test
        # suite, where several app instances legitimately share one data dir in
        # one interpreter. POSIX locks are owned by the PROCESS, which is
        # exactly the invariant being enforced ("one process per data dir").
        # Worker processes are forked and do NOT inherit the lock, so
        # `--workers 4` still fails on workers 2-4, which is the point.
        _filelock.try_lock_exclusive(fh, lock_path)
    except OSError as e:
        # Only a CONTENDED lock means "another instance". Anything else — an
        # unwritable data dir, a full disk, a filesystem with no lock support —
        # is a different problem, and exiting with the wrong explanation sends
        # the operator hunting for a process that was never there.
        if e.errno not in (errno.EACCES, errno.EAGAIN):
            log.warning("Could not take the instance lock at %s (%s). Continuing, "
                        "but make sure only ONE process serves this data dir.",
                        lock_path, e)
            return None
        log.error(
            "Another DisPatch instance is already using %s.\n"
            "  This app keeps sessions, live connections and rate limits in "
            "process memory, so it must run as a SINGLE process.\n"
            "  If you passed --workers, remove it. To run a second instance, "
            "give it its own DISPATCH_DATA_DIR.",
            config.DATA_DIR,
        )
        raise SystemExit(1)
    fh.write(f"{os.getpid()}\n")
    fh.flush()
    return fh


def _warn_if_wide_open() -> None:
    """Tell the operator, in the one place they always read, that nobody owns this
    install yet - and how to claim it.

    An install with no owner account and no PIN used to be open to everyone who could
    reach the port. 3.0 closes it to the network: this machine can create the owner
    account, and any other machine needs the one-time setup token printed here. With
    ``DISPATCH_ALLOW_OPEN_INSTALL=1`` the old open behaviour is back (and this says so).
    """
    # 4.3 (#18 + A1 hardening): one line with the effective posture, so the journal and
    # the support bundle's log tail say how this process was started.
    cfg = auth.load()
    is_claimed = policy.claimed(cfg)
    open_install = policy.allow_open_install()
    log.info("security posture: claimed=%s machine_loopback_trust=%s trusted_proxies=%d "
             "open_install=%s host_check=%s allowed_hosts=%d", is_claimed, cfg.machine_loopback_trust,
             len(policy.trusted_proxy_specs()), open_install, policy.host_check_mode(),
             len(cfg.allowed_hosts or []))
    if cfg.machine_loopback_trust:
        log.warning("machine_loopback_trust is on: any process on this computer is a machine "
                    "caller without a key. Set machine_loopback_trust: false in security.yaml "
                    "once your on-box scripts send the api_token.")
    if is_claimed:
        return
    host = config.env("HOST", "127.0.0.1")
    port = config.env("PORT", "8765")
    # The address a person types: DISPATCH_PUBLIC_URL, else localhost on the PUBLISHED port
    # (DISPATCH_PUBLIC_PORT: a container maps 8765 to whatever the host chose), else ours.
    public_url = (config.env("PUBLIC_URL", "") or "").strip().rstrip("/")
    if not public_url:
        public_url = f"http://localhost:{(config.env('PUBLIC_PORT', '') or '').strip() or port}"
    if open_install:
        if host not in ("127.0.0.1", "localhost", "::1"):
            log.warning(
                "\n"
                "  ================================================================\n"
                "   NO OWNER ACCOUNT and DISPATCH_ALLOW_OPEN_INSTALL is on:\n"
                "   anyone who can reach %s has full access. Create the owner\n"
                "   account in Settings, or remove DISPATCH_ALLOW_OPEN_INSTALL.\n"
                "  ================================================================", host)
        return
    log.warning(
        "\n"
        "  ================================================================\n"
        "   DisPatch has no owner account yet.\n"
        "   - On THIS computer: open %s and create it.\n"
        "   - From another device: use this one-time setup token.\n"
        "         SETUP TOKEN: %s\n"
        "   Until then the network sees only the sign-in page.\n"
        "  ================================================================",
        public_url, auth.setup_token())


#: Backstop for a failed startup. Tests flip it off (conftest) because a
#: startup failure there is an assertion, not a process to kill.
_HARD_EXIT_ON_FAILED_STARTUP = True
#: How long a failed startup may take to exit on its own before the backstop
#: ends the process. uvicorn's own exit is milliseconds; this only ever fires
#: when something (a non-daemon thread) is holding the interpreter open.
_FAILED_STARTUP_EXIT_GRACE_S = 5.0


def _arm_failed_startup_exit() -> None:
    """Make sure a failed startup ENDS the process, with a non-zero status.

    2026-09-16: a migration raised inside the lifespan, uvicorn logged
    "Application startup failed. Exiting." -- and the process did not exit.
    aiosqlite's connection worker is a NON-daemon thread; the failed connect
    never closed it, so the interpreter sat in threading._shutdown joining it
    for 11.5 hours. systemd saw a live main process, so Restart= never fired
    and the family chat was simply gone until someone stopped it by hand.

    Database.connect now closes its connection when it fails, which removes
    that particular thread. This is the belt for the next one: a DAEMON timer
    that calls os._exit(3) if the normal exit has not happened within the
    grace period. Daemon threads keep running while _shutdown joins the
    non-daemon ones, so the timer still fires in exactly the stuck state.
    """
    if not _HARD_EXIT_ON_FAILED_STARTUP:
        return

    def _die() -> None:
        log.critical("startup failed and the process did not exit within "
                     "%.0fs; forcing exit(3) so the supervisor restarts it",
                     _FAILED_STARTUP_EXIT_GRACE_S)
        logging.shutdown()
        os._exit(3)

    t = threading.Timer(_FAILED_STARTUP_EXIT_GRACE_S, _die)
    t.daemon = True
    t.start()


@contextlib.asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        await _lifespan_startup(app)
    except BaseException as e:
        log.critical("DisPatch startup failed; the process will exit",
                     exc_info=True)
        with contextlib.suppress(Exception):
            if advice := await asyncio.to_thread(backups.startup_advice, e):
                log.critical("%s", advice)       # last, so it is what the end of the log shows
        # Undo what startup got as far as opening (background tasks, the
        # gateway socket, the DB connection and its worker thread), so
        # nothing outlives the loop and holds the interpreter open.
        with contextlib.suppress(BaseException):
            await _lifespan_shutdown()
        with contextlib.suppress(BaseException):
            await db.close()
        _release_instance_lock(app)
        _arm_failed_startup_exit()
        raise
    try:
        yield
    finally:
        try:
            await _lifespan_shutdown()
        finally:
            _release_instance_lock(app)


def _release_instance_lock(app: FastAPI) -> None:
    """Close the instance-lock handle (closing also releases the lock)."""
    fh = getattr(app.state, "instance_lock", None)
    app.state.instance_lock = None
    if fh is not None:
        with contextlib.suppress(OSError):
            fh.close()


async def _lifespan_startup(app: FastAPI) -> None:
    # A new lifespan owns a new set of background loops. A heartbeat left behind by
    # a previous lifespan in this process (a test, a reload) would read as a stale
    # loop and flip /api/health to "degraded" for no reason.
    _loop_beats.clear()
    pool_pictures.start_tools()
    config.ensure_dirs()
    # Bound to the app, not a local, to make the lifetime obvious: the flock is
    # held for exactly as long as the process serves, and released by the OS if
    # it dies. Dropping this reference would close the fd and free the lock.
    # A second lifespan on the same app object (tests run several) closes the
    # previous handle FIRST: lockf locks belong to the process, so closing any
    # fd on the file after re-claiming would drop the new lock with it.
    _release_instance_lock(app)
    app.state.instance_lock = _claim_single_instance()
    # Data migrations (accounts, ownership, profiles, security keys), with a
    # backup first. A failure aborts startup: better a refusal with a backup in
    # place than a half-migrated install serving traffic.
    from . import logbuffer  # 4.3 (#18): the in-memory log ring the support bundle reads
    logbuffer.install()
    report = await asyncio.to_thread(migrate.run)
    if report.applied:
        log.info("migrated the data directory to %s: %s%s", migrate.TARGET_VERSION,
                 ", ".join(report.applied),
                 f" (backup: {report.backup})" if report.backup else "")
    # Locked-out recovery: a RESET_LOGIN file or DISPATCH_RESET_OWNER in the environment, read
    # once, here and nowhere else (app/recovery.py). Before the banner so it can say "setup is open".
    await asyncio.to_thread(recovery.apply_startup_reset)
    _warn_if_wide_open()
    config.load_bots()  # materialises config.yaml on first run
    # Apps that bring a roster bot (a manifest `bot:`) get it appended if
    # absent — never edited if present; the operator owns the row.
    apps_loader.provision_bots()
    # Reaction pack: renders the starter cards + reactions.yaml on first run.
    # Idempotent and non-fatal — a box without usable fonts just starts empty.
    await asyncio.to_thread(reactions.seed_starter_pack)
    # One-shot pool-layout migration (flat pool/ + manifest → moods/<mood>/
    # folders). Marker-guarded: an already-migrated or brand-new data dir is a
    # cheap no-op, so this runs unconditionally on every start.
    await asyncio.to_thread(reactions.migrate_mood_folders)
    if db is _IMPORT_DB and db._db is None:
        # The migration above ran on config.DATA_DIR; the database opened here must be the
        # same file. (A test that entered the lifespan without its own Database used to open
        # the REAL install's chats.db here and run the schema statements on it.)
        db.path = Path(config.DATA_DIR) / "chats.db"
    await db.connect()
    # Apps' ctx.on_startup hooks (their own tables, say) need the open database and must
    # finish before a request reaches them. A failing hook unmounts that app only.
    await apps_loader.run_startup()
    # Every socket is narrowed to the characters ITS profile may use (3.0
    # per-profile visibility), broadcasts included - not only the roster and hello.
    manager.scoper = scope_frame_for_principal
    # 4.0 ownership: before a frame goes out, the owner of the thread it names is cached so
    # the scoper can send it to that owner's sockets only (and drop what it cannot attribute).
    manager.prime = lambda frame: ownership.prime_for_frame(db, frame)
    manager.is_session_live = lambda tok: auth.get_session(tok) is not None
    # Lets the manager demote token-less "full" connections (opened while no
    # PIN existed) the moment a PIN is set. auth.load() is mtime-cached.
    manager.pin_set = lambda: policy.claimed()
    # Agent tasks (3.0): the task manager reattaches to whatever the last process left
    # running (those tasks come back cancelled/resumable), starts its writer and the
    # transcript-retention purge. It talks to no backend until someone dispatches a task.
    await agents_service.startup()
    # 4.3 (#13): recurring agent schedules; a 30 s loop that only calls the normal task path.
    _schedule_tasks[asyncio.get_running_loop()] = asyncio.create_task(
        agent_scheduler.run_loop(), name="agent-scheduler")
    cfg = auth.load()
    log.info("DisPatch Chat started. data=%s openclaw=%s lock=%s fts=%s",
             config.DATA_DIR, SETTINGS.openclaw_bin,
             "on" if policy.claimed(cfg) else "off", db.fts_ok)
    if not openclaw.cli_available():
        log.warning("openclaw CLI not found at %r — agent replies will fail.",
                    SETTINGS.openclaw_bin)
    # Media/files are symlinks into ~/.openclaw/media — warn loudly if a target
    # is missing, so backups/restores that drop them don't fail silently.
    for d in (config.MEDIA_DIR, config.FILES_DIR):
        if d.is_symlink() and not d.exists():
            log.error("media store symlink target missing: %s -> %s", d, os.readlink(d))
    # One-time: everything already in the chat is not a gap. Must run BEFORE
    # anything that imports from a transcript, or the very act of upgrading
    # re-posts history (7 messages in one thread alone, when measured).
    await _migrate_transcript_seen_backfill()
    # Self-heal: clear crash-stranded 'thinking' threads + recover their replies
    # from the transcript, and verify DB integrity.
    await _startup_recovery()
    # One-time cleanup of scaffolding stored before the sanitizer existed.
    await _migrate_sanitize_stored_messages()
    # One-time: old injected status lines become collapsed notices.
    await _migrate_machine_notices()
    # Reconcile blob storage: drop partial/orphan uploads, flag missing blobs.
    await _sweep_orphan_blobs()
    # Same idea for the per-thread avatar store: a pinned snapshot whose file
    # has vanished is data loss, and used to show up only as a broken image.
    await _audit_avatar_snapshots()
    # DeepSeek Harness: broadcast headless-job start/end flips to open tabs.
    # add_state_hook is idempotent, so repeated lifespans (tests) don't stack.
    harness.runner.add_state_hook(_harness_state_changed)
    # …and the same for the live session list (launch/stop/finish). Events are
    # NOT broadcast: the session view polls its own endpoint, which keeps a
    # token-per-second stream off every other open tab.
    harness_sessions.runner.add_state_hook(_harness_sessions_changed)
    purge_task = asyncio.create_task(_session_purge_loop())
    _track(purge_task)
    backup_task = asyncio.create_task(_backup_loop())
    _track(backup_task)
    # 3.0: scheduled encrypted backups (Settings > System > Backups; off until turned on).
    _track(asyncio.create_task(backups.scheduled_loop()))
    # Continuous gateway-chat mirror (Control-UI webchat + agent main sessions).
    global _mirror_task
    _mirror_task = asyncio.create_task(_gateway_mirror_loop())
    _track(_mirror_task)
    watchdog_task = asyncio.create_task(_mirror_watchdog_loop())
    _track(watchdog_task)
    # Filesystem is truth: reconcile the pack registry with the blobs on disk
    # before anything fires (a regen can strand ids — see reactions.heal_pack).
    healed = await asyncio.to_thread(reactions.heal_pack)
    if healed.get("dangling"):
        log.warning("reaction pack heal at startup: %s", healed)
    # Rotating reaction pool: nightly per-mood top-up + low-water refill.
    _track(asyncio.create_task(_reaction_pool_loop()))
    # Adopt or fail out image jobs left mid-render by the last shutdown BEFORE
    # the worker starts, so the sweep never sees a half-state it has to guess at.
    await _resume_image_jobs()
    _warn_image_server_unset()
    _track(asyncio.create_task(_image_job_loop()))
    # Backstop for answers every live path missed (see _gap_sweep_loop).
    _track(asyncio.create_task(_gap_sweep_loop()))
    # 4.0: the daily maintenance task (pruning, archiving, image retention, FTS and
    # SQLite upkeep; app/maintenance.py). This one call is all the wiring:
    # start() schedules its own loop and must never stop the server.
    with contextlib.suppress(Exception):
        maintenance.start(app)
    # Advisor bots: say so about requests a restart orphaned, then keep
    # their knowledge indexes fresh. Only when an advisor is configured.
    if advisor.advisor_bots():
        with contextlib.suppress(Exception):
            await advisor.recover_requests()
        _track(asyncio.create_task(advisor.background_loop()))
    # An install that already has threads is marked as no first run (the claim of a fresh
    # install posts the first-run chat; see app/firstrun.py). Non-fatal.
    await asyncio.to_thread(firstrun.install_default_avatars)
    # Counted before anything is posted: a fresh install reads as one and gets no "What's new".
    fresh_install = await firstrun.count_threads(db) == 0
    await firstrun.seed_if_first_run(db, _deliver_assistant_text)
    # 4.1 managed bots (app/kits.py): every copy of a kitted bot (every Atlas among them) gets
    # its template's setup and the kit chats it has not had - copies made by the CLI or while
    # the server was down included - and every profile its auto-clone copies. From now on a
    # change anywhere (a new profile, a copy, a kit or a kitted bot saved) syncs at once.
    kits.bind_server(asyncio.get_running_loop(), db, _deliver_assistant_text, _roster_frame)
    await kits.sync(db, _deliver_assistant_text)
    # 4.2: the ownership invariants (app/invariants.py): logged and audited, never fatal.
    await asyncio.to_thread(invariants.run_at_start,
                            sync_pending=bool(kits._server.get("dirty")))
    # After an update: a "What's new" chat on every Admin's and User's Atlas copy, posted last so
    # it sits on top of the chats the sync above delivered.
    await firstrun.post_release_notes(db, _deliver_assistant_text, fresh=fresh_install)
    # Extensions (app/extensions.py): each one's on_startup hooks — the voice
    # add-on warms its speech models here, on a daemon thread, so the first
    # voice chat after a restart neither waits to accept nor pays the model
    # load on its first reply. A failing hook is logged, never fatal.
    await extensions.run_startup()
    # Native gateway transport. OFF unless DISPATCH_GATEWAY_WS says otherwise,
    # so nothing about how replies arrive changes without someone deciding it.
    await _gateway_ws_start()


#: 4.3: the agent scheduler loop per event loop (tests run several app instances), started in
#: lifespan after the agents service and cancelled first at shutdown.
_schedule_tasks: dict[asyncio.AbstractEventLoop, asyncio.Task] = {}


async def _lifespan_shutdown() -> None:
    global _shutting_down
    _shutting_down = True
    pool_pictures.stop_tools()
    # The schedule loop goes first: no new task may be dispatched while the rest shuts down.
    sched = _schedule_tasks.pop(asyncio.get_running_loop(), None)
    if sched is not None:
        sched.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await sched
    kits.unbind_server()
    with contextlib.suppress(Exception):
        await extensions.run_shutdown()
    with contextlib.suppress(Exception):
        await agents_service.shutdown()
    with contextlib.suppress(Exception):
        await maintenance.stop()
    harness.runner.remove_state_hook(_harness_state_changed)
    with contextlib.suppress(Exception):
        await harness.runner.shutdown()
    # Live sessions are child processes: they do not outlive the server.
    harness_sessions.runner.remove_state_hook(_harness_sessions_changed)
    with contextlib.suppress(Exception):
        await harness_sessions.runner.shutdown()
    await _gateway_ws_stop()
    # Only OUR loop's tasks: a second app instance (tests open several
    # clients) parks its tasks in this same module-level set, and cancelling
    # a future from another loop raises instead of shutting down cleanly.
    loop = asyncio.get_running_loop()
    mine = [t for t in _background if t.get_loop() is loop]
    for t in mine:
        t.cancel()
    # Let cancelled tasks actually finish their finally-blocks BEFORE the DB
    # closes — otherwise a cancelled turn's cleanup races a closed database.
    await asyncio.gather(*mine, return_exceptions=True)
    _background.difference_update(mine)
    # Fold the WAL back into the main file so the on-disk DB is self-complete
    # for any external backup taken while we're stopped.
    await db.checkpoint("TRUNCATE")
    await db.close()


# The interactive API docs are disabled in this deployment: /openapi.json,
# /docs and /redoc would hand a sessionless caller the complete route + model
# inventory (harness, inject, recovery, reactions…) — the operator surface a
# stranger must not map, on a service bound to 0.0.0.0.
#
# The schema itself is still BUILT — it is served, gated, at /api/openapi.json
# for a full session or an on-box machine (see openapi_schema below). An agent
# that has to call this API cold needs the route inventory; a stranger on the
# network still gets nothing.
app = FastAPI(title="DisPatch Chat", version=__version__, lifespan=lifespan,
              docs_url=None, redoc_url=None, openapi_url=None)
#: Resolves (method, path) to the route's declared requirement (app/route_policy.py).
_route_index = policy.RouteIndex(app)
app.include_router(people_api.router)
app.include_router(agents_api.router)         # agents, tasks, approvals (3.0; route_policy.py declares each)
app.include_router(agents_routes_api.router)  # 4.3 GET /api/agents/claude/routes
app.include_router(agents_schedules_api.router)  # 4.3 agent schedules + CLI presets
app.include_router(oidc_api.router)           # 4.3 OIDC sign-in (off until the Owner configures it)
app.include_router(app_signin.router)         # sign-in on an app's own address, launch tickets


def _path_of(request: Request) -> str:
    """The path the ROUTER matches. Never ``request.url.path``: that is a URL string built from
    the decoded path and parsed again, so a ``%3F`` or ``%23`` in a path parameter cuts it short
    there (and a tab or line break vanishes). The gate then judged another route than the one
    that ran, or found none and let the request through as "no such route"."""
    return request.scope["path"]


def _error_body(status: int, detail, exc: BaseException | None = None) -> dict:
    """``{"detail": ..., "error": {code, message, fix, docs}}`` - the 2.x body plus the
    catalogued envelope (contracts/errors.py). ``detail`` is byte-for-byte what the route
    raised; everything else is additive."""
    code = getattr(exc, "code", None)
    body: dict[str, Any] = {"detail": detail,
                            "error": errors.envelope(code, status=status, detail=detail)}
    req = getattr(exc, "required_permission", None)
    if req:
        body["required_permission"] = req
    return body


@app.exception_handler(StarletteHTTPException)
async def _http_exception_handler(request: Request, exc: StarletteHTTPException):
    """RFC 9457 problem documents for machines; the old body (plus ``error``) for browsers.

    See app/problem.py for why. In short: a model cannot branch on prose, so
    every refusal a machine receives carries a stable `code` beside the
    unchanged `detail`. Browsers keep `{"detail": ...}`; since 3.0 both also carry
    the catalogued `error` object (code, message, fix, docs), purely additive.
    """
    if exc.status_code >= 400 and _wants_problem_json(request):
        doc = problem.body(exc.status_code, exc.detail, code=getattr(exc, "code", None))
        doc["error"] = errors.envelope(getattr(exc, "code", None) or doc["code"],
                                       status=exc.status_code, detail=exc.detail)
        return JSONResponse(doc, status_code=exc.status_code,
                            headers=getattr(exc, "headers", None), media_type=problem.MEDIA_TYPE)
    if exc.status_code < 400 or exc.status_code in (204, 304):
        return await http_exception_handler(request, exc)
    return JSONResponse(_error_body(exc.status_code, exc.detail, exc),
                        status_code=exc.status_code, headers=getattr(exc, "headers", None))


@app.exception_handler(config.RosterUnreadable)
async def _roster_unreadable_handler(request: Request, exc: config.RosterUnreadable):
    """config.yaml is damaged: every change to a bot is refused, and says so in plain words."""
    return JSONResponse(_error_body(503, str(exc), exc), status_code=503)


@app.exception_handler(auth.SecurityUnreadable)
async def _security_unreadable_handler(request: Request, exc: auth.SecurityUnreadable):
    """security.yaml is damaged or cannot be opened: no setting in it can be changed."""
    return JSONResponse(_error_body(503, str(exc), exc), status_code=503)


@app.exception_handler(sqlite3.OperationalError)
async def _database_busy_handler(request: Request, exc: sqlite3.OperationalError):
    """Something else kept the database for longer than a request waits for it: say so, and when to
    come back. Any other database error is the server error it always was."""
    if not any(w in str(exc).lower() for w in ("locked", "busy")):
        raise exc
    log.warning("%s %s: the database was busy for too long", request.method, _path_of(request))
    body = _error_body(503, "DisPatch is busy saving something else, so this was not finished. "
                            "Please try again in a moment.")
    body["error"] = errors.envelope("database_busy")
    return JSONResponse(body, status_code=503, headers={"Retry-After": "3"})


@app.exception_handler(RequestValidationError)
async def _validation_exception_handler(request: Request, exc: RequestValidationError):
    """Same treatment for FastAPI's own 422s.

    `detail` keeps the full pydantic error list - that is what it always was,
    and it is genuinely the most useful thing in the body - with the problem
    envelope wrapped around it.
    """
    # pydantic echoes what it refused, which can be the whole body: megabytes to copy and encode on
    # the event loop, also for somebody who has not signed in.
    errs = _encodable(jsonable_encoder([_brief(e) for e in exc.errors()[:_ERRORS_SHOWN]]))
    if _path_of(request).startswith(("/api/agents/credentials", "/api/agents/secrets")):
        # These bodies carry a key: pydantic echoes the offending `input`, which would hand a
        # too-long key straight back. Write-only means write-only, errors included.
        errs = [{k: v for k, v in e.items() if k not in ("input", "ctx")} for e in errs]
    envelope = errors.envelope("validation_error")
    if _wants_problem_json(request):
        doc = problem.body(422, errs, code="validation_error")
        doc["error"] = envelope
        return JSONResponse(doc, status_code=422, media_type=problem.MEDIA_TYPE)
    # FastAPI's own handler, minus one failure mode: it echoes the offending
    # `input`, and a lone surrogate in it (a JSON "\ud800" escape in any str
    # field) made the 422 response itself fail to encode -- a 500 with no
    # message instead of the validation error.
    return JSONResponse({"detail": errs, "error": envelope}, status_code=422)


_ERRORS_SHOWN = 50


def _brief(err: dict) -> dict:
    """One validation error with its ``input`` left out unless it is short, and no key of the
    request's own at length in ``loc``."""
    err = {**err, "loc": tuple(x[:100] if isinstance(x, str) else x for x in err.get("loc") or ())}
    if "input" not in err:
        return err
    v = err["input"]
    if v is None or isinstance(v, bool | float) or (isinstance(v, str) and len(v) <= 500) \
            or (isinstance(v, int) and v.bit_length() <= 128):
        return err
    if isinstance(v, list | dict) and len(v) <= 20 and all(
            x is None or isinstance(x, bool | float) or (isinstance(x, str) and len(x) <= 100)
            or (isinstance(x, int) and x.bit_length() <= 128)
            for x in (v.values() if isinstance(v, dict) else v)) and (
            not isinstance(v, dict) or all(len(str(k)) <= 100 for k in v)):
        return err
    return {k: x for k, x in err.items() if k != "input"}


def _encodable(value):
    """`value` with every string made UTF-8-encodable (lone surrogates
    replaced), recursively; anything else is returned as it is."""
    if isinstance(value, str):
        return value.encode("utf-8", "replace").decode("utf-8")
    if isinstance(value, list):
        return [_encodable(v) for v in value]
    if isinstance(value, dict):
        return {k: _encodable(v) for k, v in value.items()}
    return value


def _wants_problem_json(request: Request) -> bool:
    """Only the machine-inbound surface, and only for a non-browser caller.

    Scoped this tightly on purpose. The frontend reads `err.detail` off these
    responses; a problem document keeps that key, but the content type change
    is pointless for a browser and every pointless change to a shipped wire
    format is a chance to break something for nothing.
    """
    try:
        return (_is_inbound(request.method, _path_of(request))
                and not _browser_request(request))
    except Exception:                     # a handler must never raise
        return False


_SW_VERSION_ROW = re.compile(r"^\s*'(/static/[^']+)': '(\d+)',$", re.M)
_sw_versions_cache: tuple[tuple[int, int], dict[str, str]] | None = None
#: How long after sw.js was last written (a deploy) no versioned file is called immutable.
#: A deploy copies sw.js BEFORE the modules, so for that moment a current ?v= can be
#: answered with the previous bytes; nothing seen then may be pinned for a year.
_DEPLOY_SETTLE_S = 120


def _static_versions() -> dict[str, str]:
    """The service worker's generated VERSIONS table ({bare path: current ?v=}), re-read
    whenever sw.js changes. Empty when it cannot be read (then nothing is immutable)."""
    global _sw_versions_cache
    sw = FRONTEND_DIR / "sw.js"
    try:
        st = sw.stat()
    except OSError:
        return {}
    key = (st.st_mtime_ns, st.st_size)
    if _sw_versions_cache is None or _sw_versions_cache[0] != key:
        try:
            text = sw.read_text(encoding="utf-8")
        except OSError:
            return {}
        block = text.split("// startup-versions:begin", 1)[-1].split("// startup-versions:end", 1)[0]
        _sw_versions_cache = (key, dict(_SW_VERSION_ROW.findall(block)))
    return _sw_versions_cache[1]


def _deploy_settling() -> bool:
    try:
        # ctime, not mtime: a deploy copies with the source's mtime, but the copy itself
        # is a metadata change, so ctime is when this tree got the file.
        return time.time() - (FRONTEND_DIR / "sw.js").stat().st_ctime < _DEPLOY_SETTLE_S
    except OSError:
        return True


def _versioned_static_cache(path: str, query: str) -> str | None:
    """Cache-Control for an app file under /static/ asked for at a `?v=N` URL, or None for
    any other request (see the rule in media_security_headers)."""
    if not path.startswith("/static/") or path.startswith(
            ("/static/avatars/", "/static/ui-theme/", "/static/locales/", "/static/guide/")):
        return None
    if path in ("/static/sw.js", "/static/index.html", "/static/manifest.webmanifest"):
        return None
    asked = [part[2:] for part in query.split("&") if part.startswith("v=") and part[2:].isdigit()]
    if not asked:
        return None
    current = _static_versions().get(path)
    if current is None:
        return None                     # not in the table: the browser's usual heuristics
    if asked[0] != current or _deploy_settling():
        return "no-cache"               # an old/other ?v= answered with today's bytes, or mid-deploy
    return "public, max-age=31536000, immutable"


SHELL_TRUSTED_TYPES = "require-trusted-types-for 'script'; trusted-types dispatch-html dompurify"
# camera=(self), not camera=(): a photo attached through the phone's own camera picker must
# never depend on how a browser reads this policy (docs/design/trusted-types.md).
SHELL_PERMISSIONS_POLICY = ("camera=(self), geolocation=(), payment=(), usb=(), serial=(), hid=(), "
                            "midi=(), display-capture=()")


#: The largest body of a request that is not one of the uploads (:func:`_upload_ceiling`). JSON
#: is held in memory whole before a route sees it, and parsed on the event loop.
BODY_MAX = 8 * 1024 * 1024
#: An app's own routes, and what the clients pane passes on: the biggest honest one is an Image
#: Studio reference picture (a few tens of MB as base64). Behind the gate, so never a stranger's.
BODY_MAX_APPS = 64 * 1024 * 1024
#: Sign-in: a name, a PIN, a password, a ticket. Anybody on the network may send one.
BODY_MAX_AUTH = 64 * 1024


def _body_max(path: str) -> int:
    if path.startswith("/api/auth/"):
        return min(BODY_MAX_AUTH, BODY_MAX)
    return BODY_MAX_APPS if path.startswith(("/api/apps/", "/api/practice/")) else BODY_MAX


class _BodyCeiling:
    """413 for a body over its ceiling (:func:`_body_max`): at once when its size is declared, else as soon as
    that much has arrived. A plain ASGI middleware, because only that sees the body go by. An
    upload has its own ceiling (:func:`limit_upload_body`); an add-on's routes are its own."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        path = scope.get("path") or ""
        if (scope["type"] != "http" or scope["method"] in _SAFE_METHODS
                or _upload_ceiling(path) is not None or extensions.owns_path(path)):
            return await self.app(scope, receive, send)
        ceiling = _body_max(path)
        declared = Headers(scope=scope).get("content-length") or ""
        if declared.isdigit() and int(declared) > ceiling:
            refusal = JSONResponse(_error_body(413, "File too large"), status_code=413)
            return await refusal(scope, receive, send)
        seen = 0

        async def counted():
            nonlocal seen
            message = await receive()
            seen += len(message.get("body") or b"")
            if seen > ceiling:
                raise HTTPException(413, "File too large")
            return message
        await self.app(scope, counted, send)


# Added before every other middleware, so it runs innermost: the refusal reaches the route's
# own body reading as it is, and a request the gate refuses is never read at all.
app.add_middleware(_BodyCeiling)


@app.middleware("http")
async def media_security_headers(request: Request, call_next):
    """Defense-in-depth: never let a served file execute as an active document.

    Applies a script-disabling CSP + nosniff to anything under /media or
    /api/media, so even an image that slips through (e.g. a mislabeled SVG)
    cannot run script in our origin.
    """
    response = await call_next(request)
    path = _path_of(request)
    # /api/practice/ too: the service it proxies also serves files its clients uploaded.
    if path.startswith(("/media/", "/api/media", "/api/files", "/api/reactions/", "/api/practice/")):
        response.headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
        response.headers["X-Content-Type-Options"] = "nosniff"
    # Local Viewer. HTML is the one thing here that is ALLOWED to be an active
    # document (the operator asked to open that page), so it gets a sandbox
    # that runs script under an OPAQUE origin — never allow-same-origin, or the
    # framed page could read this app's DOM, cookies and storage. Everything
    # else gets the inert policy. `frame-ancestors 'self'` on both so a viewer
    # response cannot be framed by another site.
    elif path.startswith(("/local/", "/api/local")):
        html = response.headers.get("content-type", "").startswith("text/html")
        response.headers["Content-Security-Policy"] = (
            "sandbox allow-scripts allow-forms allow-popups allow-modals "
            "allow-downloads; frame-ancestors 'self'" if html
            else "default-src 'none'; sandbox; frame-ancestors 'self'")
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "private, max-age=0, must-revalidate"
        response.headers["X-Robots-Tag"] = "noindex"
    # Apps (trusted packages, /apps/<id>/…). First-party pages, NOT sandboxed:
    # the page is repo code that needs the session cookie for its own API.
    # The static route sets these itself; this is the same policy for every
    # other answer on the prefix (refusals, redirects), set only where absent.
    elif path == "/apps" or path.startswith("/apps/"):
        html = response.headers.get("content-type", "").startswith("text/html")
        response.headers.setdefault("Content-Security-Policy",
                                    apps_loader.CSP_HTML if html else apps_loader.CSP_OTHER)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        response.headers.setdefault("Cache-Control", apps_loader.CACHE_ASSET)
        response.headers.setdefault("X-Robots-Tag", "noindex")
    # Tools (static pages from tools.yaml). Same contract as the Local Viewer:
    # HTML runs script under an OPAQUE origin (never allow-same-origin, so a
    # tool page cannot touch DisPatch's cookies or DOM); everything else is
    # inert. Same cache policy as the viewer: private (never a shared cache)
    # and revalidated every load, because a refresh rewrites the page in place.
    elif path.startswith("/tools/"):
        html = response.headers.get("content-type", "").startswith("text/html")
        response.headers["Content-Security-Policy"] = (
            "sandbox allow-scripts allow-forms allow-popups; frame-ancestors 'self'"
            if html else "default-src 'none'; sandbox; frame-ancestors 'self'")
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "private, max-age=0, must-revalidate"
        response.headers["X-Robots-Tag"] = "noindex"
    # The app's own shell says in index.html that frame-ancestors is the
    # server's job, and the server did not do it. A header CSP is ADDITIVE to
    # the meta one, so this adds clickjacking protection without touching the
    # meta policy's script/style rules.
    elif path in ("/", "/static/index.html"):
        response.headers.setdefault("Content-Security-Policy", "frame-ancestors 'self'")
        # Trusted Types, REPORT-ONLY (2026-12 UI round): every HTML write in the shell's
        # chat code goes through the `dispatch-html` policy (js/trusted-html.js), DOMPurify
        # uses its own. Report-only reports a raw sink in the console and does not block it;
        # enforcing waits until a full drive shows none (docs/design/trusted-types.md).
        response.headers.setdefault("Content-Security-Policy-Report-Only", SHELL_TRUSTED_TYPES)
        # Powerful features the shell never uses are off for it and for every frame it
        # holds. The microphone is left alone: the voice add-on owns it.
        response.headers.setdefault("Permissions-Policy", SHELL_PERMISSIONS_POLICY)
    # The HTML entry point and the service worker must ALWAYS revalidate, or the
    # browser heuristically caches a stale index.html (no Cache-Control => it may
    # serve from cache without hitting us) and keeps loading old `?v=` assets — so
    # shipped frontend fixes never reach the tab. `no-cache` = "revalidate every
    # time", which is cheap here because ETag/Last-Modified yield a 304. Versioned
    # assets (main.js?v=N, app.css?v=N) stay freely cacheable: their URL changes
    # when they change, so they don't need this.
    # The drop-in theme folder is the one exception to "versioned assets": its
    # URLs carry no ?v=, so replacing the folder is the whole theme update.
    # Revalidating keeps that true — a new copy is live on the next load.
    # The locales and the guide pictures carry no ?v= either (4.2.0 shipped new
    # strings and a phone kept its heuristically-fresh old en.json, so every new
    # label read as its humanized key: "Pill agent", "F all").
    if path == "/" or path in ("/static/sw.js", "/static/index.html",
                               "/manifest.webmanifest", "/static/manifest.webmanifest") \
            or path.startswith(("/static/ui-theme/", "/static/locales/", "/static/guide/")):
        response.headers["Cache-Control"] = "no-cache, must-revalidate"
    # A versioned app file (`/static/js/main.js?v=194`, `app.css?v=130`) asked for at its
    # CURRENT ?v= (sw.js's generated VERSIONS table) never changes under that URL: the ?v=
    # moves whenever the bytes do (the deploy check refuses a changed file whose ?v= did
    # not). Any other ?v= (an old tab, a rollback) gets no-cache, as does everything in
    # the minutes after a deploy wrote sw.js (_versioned_static_cache). Saying so lets a phone reopen the app without
    # asking about each of its ~70 modules again once the heuristic freshness the
    # browser guesses from Last-Modified has run out, and lets the service worker's
    # install reuse the copies the page just downloaded. Avatars (the data directory's
    # own mount, owner-replaceable files) and the unversioned folders above are not
    # app files and keep their own rules.
    elif (response.status_code == 200 and "cache-control" not in response.headers
          and (cc := _versioned_static_cache(path, request.url.query))):
        response.headers["Cache-Control"] = cc
    # A worker file served from /static/ may only claim a scope at or below
    # /static/ unless it says otherwise. The app lives at /, so without this the
    # SW registered but never controlled the document: controller stayed null,
    # the fetch handler never ran, and the CACHE-bump auto-reload was inert.
    if path == "/static/sw.js":
        response.headers["Service-Worker-Allowed"] = "/"
    # Baseline headers on EVERY answer (3.0). setdefault: the more specific policies
    # above (sandboxed viewer, tools, media) keep what they set.
    h = response.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("Referrer-Policy", "same-origin")
    # The pages that are framed on purpose (viewer, tools, apps, the shell) say so with
    # CSP frame-ancestors; X-Frame-Options would only fight it, so it covers the rest.
    if "frame-ancestors" not in h.get("content-security-policy", ""):
        h.setdefault("X-Frame-Options", "SAMEORIGIN")
    if path.startswith(("/api/auth", "/api/people")):
        h["Cache-Control"] = "no-store"          # credentials and account data are never cached
    if policy.request_is_https(request):
        h.setdefault("Strict-Transport-Security", "max-age=15552000")
    return response


_MULTIPART_SLACK = 16 * 1024 * 1024   # boundary/header overhead headroom

# POST re-pins ONE thread's avatar (full image + optional face crop); GET is
# the browser-facing image route with its own ownership check. Used by both the
# upload ceiling below and the inbound machine-surface allowlist.
_INBOUND_THREAD_AVATAR_RE = re.compile(r"^/api/threads/[^/]+/avatar$")


def _refuse_oversize_part(part: UploadFile, detail: str) -> None:
    """413 on a multipart part whose DECLARED size is already over the image
    cap, before its bytes are pulled into memory. Starlette fills `.size`
    while it spools the part; None means it could not tell, and the read-then-
    measure check behind this one still applies."""
    size = getattr(part, "size", None)
    if isinstance(size, int) and size > UPLOAD_MAX_IMAGE:
        raise HTTPException(413, detail)


def _upload_ceiling(path: str) -> int | None:
    """Per-endpoint hard ceiling on a single upload body, or None if not an
    upload endpoint. This is the LARGEST body the endpoint could ever legitimately
    accept (the finer per-type caps still apply in the handler): /api/upload tops
    out at the video cap; /api/files at the File Server max. Checked against the
    declared Content-Length BEFORE FastAPI buffers, so a genuinely-oversized
    upload is rejected without spooling the body to disk/RAM at all."""
    if path == "/api/upload":
        return UPLOAD_MAX_VIDEO + _MULTIPART_SLACK
    if path == "/api/files":
        return FILE_UPLOAD_MAX + _MULTIPART_SLACK
    if path == "/api/me/avatar" or re.match(r"^/api/people/[^/]+/avatar$", path):
        return profile_avatars.MAX_BYTES + _MULTIPART_SLACK
    if re.match(r"^/api/bots/[^/]+/avatar$", path):
        return UPLOAD_MAX_IMAGE + _MULTIPART_SLACK
    if re.match(r"^/api/me/characters/[^/]+/avatar$", path):
        from . import profiles_service
        return profiles_service.MAX_AVATAR_BYTES + _MULTIPART_SLACK
    # A talking character (PUT, the rig itself as the body): pictures inside, so over the JSON cap.
    if re.match(r"^/api/(?:bots|me/characters)/[^/]+/rig$", path):
        return bot_rigs.MAX_BYTES
    # Same shape as the bot avatar upload — a full image plus an optional
    # pre-cropped face. Without this the thread pin had NO ceiling at all and
    # the whole body was read into RAM before its size was looked at.
    if _INBOUND_THREAD_AVATAR_RE.match(path):
        return UPLOAD_MAX_IMAGE + _MULTIPART_SLACK
    if path == "/api/reactions":
        return reactions.UPLOAD_MAX + _MULTIPART_SLACK
    # An extension's own uploads (the voice add-on: a reference clip of up to
    # 20 MiB, a 10 s lab test). It declares exact paths and ceilings through
    # ctx.include_router(body_limits=…); refused here, before the body spools.
    return extensions.body_limit(path)


@app.middleware("http")
async def limit_upload_body(request: Request, call_next):
    """Reject oversized / unbounded uploads before the body is buffered.

    Pairs with the TMPDIR=real-disk service drop-in: UploadFile spools the whole
    body to the temp dir before the handler runs, so (a) this rejects anything
    over the endpoint ceiling up front, and (b) the drop-in ensures whatever DOES
    get spooled lands on disk, never RAM-backed /tmp."""
    if request.method == "POST" or (request.method == "PUT" and _path_of(request).endswith("/rig")):
        ceiling = _upload_ceiling(_path_of(request))
        if ceiling is not None:
            cl = request.headers.get("content-length")
            if cl is None:
                # No declared size (e.g. chunked): refuse rather than spool an
                # unbounded body.
                if "chunked" in request.headers.get("transfer-encoding", "").lower():
                    return JSONResponse(
                        {"detail": "Content-Length required for uploads"}, status_code=411)
            else:
                try:
                    declared = int(cl)
                except ValueError:
                    return JSONResponse({"detail": "Bad Content-Length"}, status_code=400)
                if declared > ceiling:
                    return JSONResponse({"detail": "File too large"}, status_code=413)
    return await call_next(request)


#: What an image the retention rule deleted answers: 410 Gone, not
#: 404, with ``X-Image-Expired: 1`` so the client draws its "image expired" placeholder.
EXPIRED_MEDIA_HEADER = "X-Image-Expired"


def _expired_media_response(name: str | None) -> Response | None:
    if not name:
        return None
    return JSONResponse({"detail": "This image has expired.", "expired": True}, status_code=410,
                        headers={EXPIRED_MEDIA_HEADER: "1", "Cache-Control": "no-cache"})


async def _expired_media_name(path: str) -> str | None:
    """``path`` (a ``/media/<name>`` URL path, or a file path ``/api/media`` was asked for)
    when its name is in ``media_expired``, else None. The table is keyed by the name under
    the media store (``<name>`` of ``/media/<name>``), or by the absolute path for an image
    kept elsewhere."""
    p = str(path or "")
    if p.startswith("/media/"):
        keys = [p[len("/media/"):]]
    else:
        keys = [p]
        with contextlib.suppress(OSError, RuntimeError, ValueError):
            keys.insert(0, Path(p).resolve().relative_to(MEDIA_DIR.resolve()).as_posix())
    from urllib.parse import unquote
    keys = [unquote(k) for k in keys if k]
    try:
        return await db.media_expired_name(keys)
    except Exception:
        return None


@app.middleware("http")
async def expired_media(request: Request, call_next):
    """A ``/media/`` file that is not there: 410 + ``X-Image-Expired`` when the retention rule
    deleted it, the plain 404 otherwise. Runs inside the gate (added before it), so only a
    caller allowed to read ``/media/`` ever learns that a name existed."""
    response = await call_next(request)
    if response.status_code == 404 and _path_of(request).startswith("/media/"):
        gone = _expired_media_response(await _expired_media_name(_path_of(request)))
        if gone is not None:
            return gone
    return response


@app.middleware("http")
async def auth_gate(request: Request, call_next):
    """Resolve WHO is calling, then enforce the permission the route declares.

    The 2.x gate answered one question - "is there a PIN session?" - and handled
    everything else with a default-allow path deny-list. This one never guesses:

    1. Identify the principal: a session cookie -> that profile; else, on a route
       that has a machine surface, an agent holding the api_token (or an on-box
       process while ``machine_loopback_trust`` is on); else the lock-target default
       profile (``policy.unsigned``); else nobody, who gets 401 ``signin_required``.
       An install with no owner and no PIN is open to this machine only, until the
       owner account exists (``POST /api/auth/setup``).
    2. Look up the route's declared requirement (``app/route_policy.py``). A route
       with none is refused: fail closed.
    3. ``policy.authorize`` decides. Handlers keep their item-level checks (which
       character, which tool) through ``request.state.policy``.

    The WebSocket route does its own equivalent in :func:`websocket_endpoint`.
    Added after media_security_headers, so it runs OUTERMOST.
    """
    request.state.session = None
    request.state.machine = False
    request.state.principal = None
    request.state.policy = None
    path = _path_of(request)
    method = request.method
    cfg = auth.load()

    # Capability URLs: a page framed under `sandbox` runs as an opaque origin and
    # sends NO cookie for its stylesheets/scripts, so these prefixes are
    # authenticated by the random ticket in the URL (minted by a cookie-bearing
    # call, client-bound, expiring). The route is its own lock and fails closed.
    if path.startswith((localview.TICKET_PREFIX, tools.TICKET_PREFIX)):
        _attach_principal(request, policy.nobody(), None)
        return await call_next(request)

    tmpl, req = _route_index.match("GET" if method == "HEAD" else method, path)
    device_id = _device_id_of(request)

    # ---- an installation nobody has claimed yet ---------------------------------
    if not policy.claimed(cfg):
        if not policy.local_setup_of(request, method=method):
            # Reachable from the network with no owner - or from this machine under a
            # foreign Host name (DNS rebinding) or another site's Origin (4.3, #2): the only
            # thing such a caller may do is finish setup (with the one-time token) or read
            # the shell.
            _attach_principal(request, policy.nobody(device_id), None)
            if req is not None and req.public:
                return await call_next(request)
            if tmpl is None:
                return await call_next(request)
            return _gate_denial(request, policy.Decision(
                False, 403, "setup_required",
                "This DisPatch has no Owner yet. Open it on the computer it runs on, or "
                "finish setup with the one-time setup code from its log."),
                req, extra={"setup_required": True})
        _attach_principal(request, policy.open_principal(), None)
        return await call_next(request)

    # ---- who is calling ----------------------------------------------------------
    sess = auth.get_session(request.cookies.get(policy.SESSION_COOKIE))
    principal = policy.for_session(sess, device_id)
    if principal is not None:
        request.state.session = sess
        app_signin.note_session_origin(sess.token, request)   # where this profile is signed in
    elif req is not None and not _browser_request(request) and (
            req.machine or _keyed_write_off_the_machine_surface(request, req, method)):
        if req.public and method == "POST":
            # The image server's completion callback carries its own credential - the
            # per-job token DisPatch handed it at submit time - and arrives from
            # another machine; the handler verifies the token and DISCARDS the body.
            principal = policy.machine_principal("callback", {MachineScope.IMAGE_JOB_CALLBACK.value})
        elif req.public:
            # A public route with a richer machine view (health): recognise a
            # machine if there is one, never refuse a stranger.
            principal = _opportunistic_machine(request, cfg)
        else:
            principal, early = _machine_principal(request, cfg, req, method, path)
            if early is not None:
                return early
    if principal is None:
        # 4.0: an unsigned device is the lock-target default profile,
        # or nobody. No device binding is consulted any more.
        principal = policy.unsigned(cfg) or policy.nobody(device_id)

    # ---- nobody signed in and no default profile to land on: the sign-in screen ----
    if (principal.kind == "none" and tmpl is not None
            and not (req is not None and req.public)):
        _attach_principal(request, principal, sess)
        return _gate_denial(request, policy.Decision(
            False, 401, "signin_required", "Sign in to continue."), req)

    # ---- CSRF: a cookie-carrying browser may not be driven by another origin ----
    # (Ambient authority is the cookie - or, on the lock-target default profile, simply
    # being a browser on this network: another origin's page must not act as it either.)
    if (method not in _SAFE_METHODS
            and (sess is not None or device_id is not None or principal.via == "default")
            and _cross_origin(request)):
        _attach_principal(request, principal, sess)
        return _gate_denial(request, policy.Decision(
            False, 403, "csrf_origin", "cross-origin request refused"), req)

    _attach_principal(request, principal, sess)

    # ---- the declared requirement ------------------------------------------------
    if req is None:
        if tmpl is None:
            return await call_next(request)           # no such route: the app's own 404/405
        log.error("route %s %s has no declared permission; refusing it", method, path)
        return _gate_denial(request, policy.Decision(
            False, 403, "route_undeclared", "This endpoint has no access policy."), req)
    decision = policy.authorize(principal, req)
    if not decision.allowed:
        accounts_note = principal.profile_id or principal.via
        log.info("denied %s %s for %s (%s)", method, path, accounts_note, decision.code)
        return _gate_denial(request, decision, req)
    request.state.policy.scoped = decision.scoped

    # ---- item-level rules that depend on the path ---------------------------------
    if principal.kind == "none" and _gated_avatar_static(path):
        # Avatars are behind sign-in: the static mount is public for the app shell only.
        return _gate_denial(request, policy.Decision(
            False, 401, "signin_required", "Sign in to continue."), req)
    if _gated_avatar_static(path) and _odd_avatar_path(path):
        return JSONResponse({"detail": "Not Found", "error": errors.envelope("not_found")},
                            status_code=404)
    if _foreign_character_item(method, path, principal):
        return JSONResponse({"detail": "Unknown bot",
                             "error": errors.envelope("not_found", message="Unknown bot")},
                            status_code=404)
    if _household_character_item_denied(method, path, principal):
        # A household character off this profile's list (characters.may_use): its picture
        # is refused like every other surface of it.
        return _gate_denial(request, policy.Decision(
            False, 403, "permission_denied", "Your profile may not use that character.",
            required=Permission.USE_CHAT.value), req, extra={"reason": "character_not_allowed"})
    if sess is not None and _is_use(request):
        auth.touch_session(sess.token)
    return await call_next(request)


#: Requests an open tab makes on its own (polls, "who am I" checks): they are not a person
#: using the app, so they never slide the idle window (4.3). The page marks any other
#: background fetch with the ``X-DisPatch-Background: 1`` header. Skipping a touch can only
#: make a session end sooner, never later.
_NOT_USE = frozenset({("GET", "/api/auth/status"), ("GET", "/api/auth/me")})


def _is_use(request: Request) -> bool:
    if request.headers.get("x-dispatch-background") == "1":
        return False
    return (request.method.upper(), _path_of(request)) not in _NOT_USE


_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


# ---- 4.3 host guard begin
HOST_NOT_ALLOWED_STATUS = 421


def _host_refusal_text(name: str) -> str:
    shown = name or "(no name)"
    return (f"This DisPatch does not answer to the address {shown!r}. If that is how you reach it, "
            "add it to allowed_hosts in security.yaml (Settings > System > Network > Other "
            "addresses for DisPatch), or set host_check: log.")


class _HostAllowList:
    """4.3: the DNS-rebinding guard, BEFORE auth (added after ``auth_gate``, so it runs
    outside it) and for WebSockets too (a plain ASGI middleware sees both).

    A request whose Host does not name this machine (``policy.host_allowed``) is counted and
    logged; in ``enforce`` mode it is refused - 421 problem JSON for ``/api/*`` and ``/ws``,
    a small HTML page for anything else, a WebSocket closed with 1008 - so a rebinding page
    never reaches the default profile or a cookie."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        kind = scope.get("type")
        if kind not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        host = None
        for k, v in scope.get("headers") or ():
            if k == b"host":
                host = v.decode("latin-1")
                break
        if policy.host_allowed(host):
            return await self.app(scope, receive, send)
        policy.note_unexpected_host(host)
        if policy.host_check_mode() != "enforce":
            return await self.app(scope, receive, send)
        if kind == "websocket":
            await send({"type": "websocket.close", "code": 1008, "reason": "host_not_allowed"})
            return
        name = policy._shown_name(host)
        text = _host_refusal_text(name)
        path = scope.get("path") or ""
        if path.startswith(("/api/", "/ws")) or path in ("/api",):
            body = problem.body(HOST_NOT_ALLOWED_STATUS, text, code="host_not_allowed") | {
                "error": errors.envelope("host_not_allowed", message=text)}
            resp: Response = JSONResponse(body, status_code=HOST_NOT_ALLOWED_STATUS,
                                          media_type=problem.MEDIA_TYPE)
        else:
            import html as _html
            page = ("<!doctype html><meta charset=utf-8><title>Wrong address</title>"
                    "<body style=\"font:16px system-ui;margin:2rem;max-width:40rem\">"
                    "<h1>Wrong address</h1><p>" + _html.escape(text) + "</p></body>")
            resp = HTMLResponse(page, status_code=HOST_NOT_ALLOWED_STATUS)
        resp.headers["Cache-Control"] = "no-store"
        await resp(scope, receive, send)


app.add_middleware(_HostAllowList)


@app.get("/api/system/host-check")
async def host_check_status():
    """The Host guard's mode, the names this machine answers to and the unknown ones seen
    since the server started (name, count, last seen) - what Settings > System > Network shows
    so the Owner can add names before switching to ``enforce``."""
    return JSONResponse(policy.host_check_report(), headers={"Cache-Control": "no-store"})
# ---- 4.3 host guard end


def _attach_principal(request: Request, principal: policy.Principal,
                      sess: auth._Session | None) -> None:
    """Record the verdict where handlers (and the 2.x helper names) look for it."""
    request.state.principal = principal
    request.state.policy = policy.Policy(principal)
    request.state.session = sess
    request.state.machine = principal.is_machine


def _device_id_of(request: Request) -> str | None:
    tok = request.cookies.get(policy.DEVICE_COOKIE)
    return auth.device_hash(tok) if tok and 16 <= len(tok) <= 128 else None


def _cross_origin(request: Request) -> bool:
    """Does this state-changing request come from another origin's page?

    ``SameSite=Strict`` on the cookies is the first line; this is the second, and
    the one that covers a bare ``POST`` with no body (which FastAPI would accept
    from a CORS "simple" request). A present Origin must equal the Host, and
    ``Sec-Fetch-Site`` must not say cross-site or same-site (another port on the
    same host). Non-browser callers send neither header and are judged by their
    credential alone."""
    if not extensions.origin_ok(request.headers):
        return True
    return request.headers.get("sec-fetch-site", "").lower() in ("cross-site", "same-site")


def _keyed_write_off_the_machine_surface(request: Request, req, method: str) -> bool:
    """A script presenting the API key (``X-API-Key`` / ``Bearer``) to a CHANGE on a route that
    has no machine scope. Such a caller is a machine and is judged as one (an invalid key is a
    401, a valid one ``machine_scope_denied``), never quietly as an unsigned device: that ran
    it as the lock-target default profile, so ``POST /api/files`` with the key "worked" and the
    file landed in the shared DisPatch profile, where the Owner never saw it and anyone on a
    family device did. Reads keep their old answer; a browser never reaches this check."""
    return (method not in _SAFE_METHODS and not req.public
            and bool(request.headers.get("x-api-key") or _bearer(request)))


def _opportunistic_machine(request: Request, cfg) -> policy.Principal | None:
    """For a PUBLIC route with a machine surface (health detail): recognise a
    trusted machine if there is one, never refuse a stranger."""
    key = request.headers.get("x-api-key") or _bearer(request) or ""
    if key:
        # 4.3 (#7): a key that is sent must be right; a wrong one is never "on-box trust".
        if cfg.api_token and auth.verify_api_token(key):
            return policy.machine_principal("api_token", _scopes_for(cfg))
        return None
    if cfg.machine_loopback_trust and _on_box_machine(request):
        return policy.machine_principal("loopback", _scopes_for(cfg))
    return None


def _scopes_for(cfg) -> set[str]:
    allowed = {s.value for s in MACHINE_DEFAULT_SCOPES}
    if cfg.machine_scopes is None:
        return allowed
    return allowed & set(cfg.machine_scopes)


# GET routes shared by the machine surface and a browser tab's own rendering. On a
# plain-http LAN origin (not a trustworthy context) a browser attaches no
# Sec-Fetch-*/Origin to same-origin GETs, so a signed-out tab's reads look exactly like
# a remote machine's; a keyless remote GET is judged as an unsigned device (the lock-target
# default profile, or nobody = 401) instead of an invalid key. Mutations are unaffected:
# browsers attach Origin to every non-GET.
_DEGRADE_GET = frozenset({"/api/reactions", "/api/bots", "/api/threads", "/api/unread",
                          "/api/extensions"})

# Mutations shared the same way: a keyless upload (the composer's attach on the lock-target
# default profile) is an unsigned device's, judged by the route's attach_files permission. A
# KEYED caller is a machine (machine:upload); a keyless one is never refused here.
_DEGRADE_POST = frozenset({"/api/upload"})


def _machine_principal(request: Request, cfg, req, method: str, path: str):
    """(principal, early_response) for a non-browser caller of a machine route."""
    key = request.headers.get("x-api-key") or _bearer(request) or ""
    if key:
        # 4.3 (#7): a PRESENTED key is judged on its own, whatever the loopback trust: a
        # wrong one is 401, never waved through because the caller happens to be on-box.
        if cfg.api_token and auth.verify_api_token(key):
            return policy.machine_principal("api_token", _scopes_for(cfg)), None
        return None, JSONResponse({"detail": "Invalid or missing API key",
                                   "error": errors.envelope("invalid_api_key")}, status_code=401)
    # A reverse proxy in front of us (a tailnet Serve terminates TLS and forwards
    # from loopback) makes remote callers appear local. Any forwarding / Serve
    # identity header proves the request did NOT originate from an on-box process,
    # so the token is required even when the socket peer is 127.0.0.1.
    trusted_local = (cfg.machine_loopback_trust and _loopback_socket(request)
                     and not _proxied_request(request))
    if trusted_local:
        return policy.machine_principal("loopback", _scopes_for(cfg)), None
    if method == "GET" and (path in _DEGRADE_GET or _INBOUND_THREAD_ONE_RE.match(path)
                            or _INBOUND_THREAD_SUB_RE.match(path)):
        return None, None                              # falls through to policy.unsigned
    if method == "POST" and path in _DEGRADE_POST and not key:
        return None, None                              # a signed-out device's upload
    return None, JSONResponse({"detail": "Invalid or missing API key",
                               "error": errors.envelope("invalid_api_key")}, status_code=401)


def _gate_denial(request: Request, decision: policy.Decision, req,
                 extra: dict | None = None) -> JSONResponse:
    body: dict[str, Any] = {"detail": decision.detail}
    if decision.required:
        body["required_permission"] = decision.required
    body["error"] = errors.envelope(decision.code, message=decision.detail)
    if extra:
        body.update(extra)
    if _wants_problem_json(request):
        return JSONResponse(problem.body(decision.status, decision.detail, code=decision.code) | {
            "error": body["error"]}, status_code=decision.status, media_type=problem.MEDIA_TYPE)
    if decision.status in (401, 403) and decision.code in _PORTAL_DENIALS:
        # A person opening an app or tool page in its own tab: the sign-in portal of THIS
        # origin, which remembers the page (app_signin). A framed page keeps the note below.
        portal = app_signin.portal_redirect(request, decision.code)
        if portal is not None:
            return portal
    if _app_page_navigation(request) and decision.status in (401, 403):
        return HTMLResponse(_APP_DENIED_PAGE.replace("{msg}", _APP_DENIED_MSG.get(
            decision.code, _APP_DENIED_MSG["permission_denied"])), status_code=decision.status,
            headers={"Cache-Control": "no-store"})
    return JSONResponse(body, status_code=decision.status)


def _app_page_navigation(request: Request) -> bool:
    """A person opening an app page (``/apps/<id>/``) in a browser tab, not a script or an asset fetch: they get
    a readable page with a way back to DisPatch instead of the JSON envelope."""
    if request.method != "GET" or not _path_of(request).startswith("/apps/"):
        return False
    path = _path_of(request)
    if not path.endswith(("/", ".html")):
        return False
    return "text/html" in (request.headers.get("accept") or "")


#: Refusals of a page navigation that a sign-in (as someone else, or at all) can cure.
_PORTAL_DENIALS = frozenset({"signin_required", "permission_denied", "host_owner_only"})

_APP_DENIED_MSG = {
    "signin_required": "Sign in to DisPatch first, then open this page again.",
    "permission_denied": ("The profile this browser is signed in with cannot open this page. "
                          "Open DisPatch, use Switch profile to pick a profile that can (for an admin "
                          "page, the Owner), then open this page again."),
}

_APP_DENIED_PAGE = """<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>DisPatch: sign in needed</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:24px 16px;background:#16181d;color:#e8e8ea}
main{max-width:520px;margin:10vh auto}h1{font-size:1.3em}a{display:inline-block;margin-top:12px;padding:10px 16px;
border-radius:8px;background:#3b6fd8;color:#fff;text-decoration:none}
@media (prefers-color-scheme: light){body{background:#f6f6f8;color:#16181d}}</style></head>
<body><main><h1>This page needs another profile</h1><p>{msg}</p><a href="/">Open DisPatch</a></main></body></html>
"""


def _task_done(task: asyncio.Task) -> None:
    _background.discard(task)
    if task.cancelled():
        return
    exc = task.exception()
    if exc is not None:
        # A background loop dying must never be silent: the 2026-07-29 mirror
        # death produced zero journal lines because nothing retrieved the task
        # exception.
        log.error("background task %r died", task.get_name(), exc_info=exc)


def _track(task: asyncio.Task) -> None:
    _background.add(task)
    task.add_done_callback(_task_done)


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def _truncate(text: str, n: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= n else text[: n - 1].rstrip() + "…"


# Every pattern below runs on the event loop over text any profile may send, up to 64 KB of it.
# An opening with no end must not cost a scan of all that follows, once per opening: a message
# of nothing but "[[media:" held the whole app for 20 s. So each part has a length no real
# caption, path or address reaches, and never gives back what it took (``{..}+``).
_TITLE_NOISE_RE = re.compile(r"!\[[^\]]{0,1000}+\]\([^)]{0,4096}+\)|\[\[[^\]]{0,4096}+\]\]")


def _title_from(text: str, n: int = 50) -> str:
    """A chat title from the first message: pictures (``![name](/media/...)``) and inline
    markers (``[[doc:...]]``, ``[[pic:...]]``) are not words, so they are left out; a message
    that is nothing else falls back to the text as it was."""
    words = " ".join(_TITLE_NOISE_RE.sub(" ", text or "").split())
    return _truncate(words or text, n)


_MEDIA_DIRECTIVE_RE = ClosedPattern(
    re.compile(r"\[\[media:([^\]|]{1,4096}+)(\|[^\]]{0,4096}+)?\]\]"), r"\]\]")
_DOC_REF_RE = ClosedPattern(
    re.compile(r"\[\[doc:([^\]|]{1,1024}+)(?:\|([^\]]{0,1024}+))?\]\]"), r"\]\]")
_INGEST_MAX = 500 * 1024 * 1024  # 500MB safety cap


# --------------------------------------------------------------------------- #
# Where an ingested picture CAME FROM.
#
# Ingest copies the bytes out of the agent's scratch file and serves them from
# /media/<uuid> — after which the original is free to disappear, and it does:
# agents write batches to /tmp/<something>/1.png and overwrite or delete them
# minutes later. Two things then went wrong at once (live, 2026-08-10):
#
#   * dedup lost the thread. The canonical key bridged "/tmp/x.png" and
#     "/media/<uuid>.png" by HASHING THE BYTES AT BOTH ENDS, which stops working
#     the moment one end is deleted — so the gap sweep decided a delivered reply
#     was missing and re-imported it, every ten minutes, forever.
#   * the re-imported copy could no longer find /tmp/x.png, so each picture in
#     it degraded to "🖼️ *(image unavailable: …)*" — even though the bytes were
#     sitting in /media the whole time.
#
# Recording origin→served at ingest fixes both: the key is a stable string
# instead of a file read, and a directive whose source is gone resolves to the
# copy we already made. The file is a cache, not a source of truth — losing it
# costs a re-copy and (at worst) one duplicate, never a picture.
# --------------------------------------------------------------------------- #

_media_origins: dict[str, str] | None = None      # served URL -> original path
_media_origins_lock = threading.Lock()


def _media_origins_path() -> Path:
    return config.DATA_DIR / "media-origins.json"


def _media_origins_reset() -> None:
    """Drop the in-process cache (tests, and after a DATA_DIR change)."""
    global _media_origins
    with _media_origins_lock:
        _media_origins = None


def _media_origins_all() -> dict[str, str]:
    global _media_origins
    if _media_origins is None:
        try:
            data = json.loads(statefile.load_text(_media_origins_path()))
            _media_origins = {str(k): str(v) for k, v in data.items()} \
                if isinstance(data, dict) else {}
        except (FileNotFoundError, ValueError):
            _media_origins = {}
        except OSError:
            return {}                        # not kept: the next look may work
    return _media_origins


def _media_origin_of(url: str) -> str | None:
    """The path a served picture was copied from, if we recorded it."""
    with _media_origins_lock:
        return _media_origins_all().get(url)


def _media_served_for(src: str) -> str | None:
    """The served copy of a source path — only if that copy still exists."""
    with _media_origins_lock:
        origins = _media_origins_all()
        # Newest wins: an agent that reuses a scratch filename for a second
        # picture re-ingests it, and the later entry is the current meaning of
        # that path. Live sources never reach here (they are re-ingested
        # directly), so this only ever answers for a path already deleted.
        for url, origin in reversed(list(origins.items())):
            if origin == src:
                return url if (MEDIA_DIR / url[len("/media/"):]).is_file() else None
    return None


def _media_origins_record(url: str, src: str) -> None:
    if not url.startswith("/media/") or not src:
        return
    with _media_origins_lock:
        origins = _media_origins_all()
        if origins.get(url) == src:
            return
        origins.pop(url, None)          # re-insert so ordering stays newest-last
        origins[url] = src
        try:
            path = _media_origins_path()
            path.parent.mkdir(parents=True, exist_ok=True)
            statefile.keep_damaged(path)
            tmp = path.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(origins, indent=0), encoding="utf-8")
            tmp.replace(path)           # atomic: a torn file would read as empty
        except OSError:
            log.warning("could not record media origin for %s", url, exc_info=True)


def _ingest_deny_roots() -> tuple[Path, ...]:
    home = Path.home()
    roots = [home / ".ssh", home / ".gnupg", home / ".config" / "secrets",
             home / ".openclaw" / "secrets", home / ".openclaw" / "agents",
             Path("/etc"), Path("/proc"), Path("/sys"), Path("/dev")]
    out = []
    for r in roots:
        with contextlib.suppress(OSError, RuntimeError):
            out.append(r.resolve())
    return tuple(out)


_INGEST_DENY_ROOTS = _ingest_deny_roots()


def _ingest_local_file(path_str: str) -> str | None:
    """Copy a local media file into MEDIA_DIR; return its served /media/ URL.

    This makes the image/video pipeline robust: agents can reference ANY
    readable local path (not just allow-listed dirs), and the message keeps
    working even if the original file is later moved or deleted.
    """
    try:
        p = Path(path_str).expanduser().resolve(strict=True)
    except (OSError, RuntimeError):
        return None
    if not p.is_file() or p.suffix.lower() not in MEDIA_EXTS:
        return None
    if any(root == p or root in p.parents for root in _INGEST_DENY_ROOTS):
        # A directive is text anyone with send rights can write; the media
        # extension check already keeps keys out, but nothing under these
        # trees is ever a picture to post, so refuse the whole subtree.
        return None
    try:
        if p.stat().st_size > _INGEST_MAX:
            return None
        if MEDIA_DIR.resolve() in p.parents:   # already in the served store
            # Keep any subdirectory components — StaticFiles serves nested
            # paths, and flattening to p.name 404s for e.g. /media/feed/x.png.
            url = f"/media/{p.relative_to(MEDIA_DIR.resolve())}"
            # Record the origin for this branch too. It skips the copy, but the
            # DIRECTIVE is still rewritten (abs path -> /media/<rel>), and the
            # dedup key bridges that rewrite through the origins ledger — with
            # no entry, the transcript side said src:<abs> while the stored
            # side said src:/media/<rel>, and the reply re-posted once on the
            # sweep's first visit. Same drift as the deleted-scratch-file one,
            # reached whenever an agent re-sends a picture by its full path.
            _media_origins_record(url, path_str)
            return url
        name = f"{uuid.uuid4().hex}{p.suffix.lower()}"
        MEDIA_DIR.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(p, MEDIA_DIR / name)
        url = f"/media/{name}"
        _media_origins_record(url, path_str)
        return url
    except OSError:
        return None


def _ingest_content_media(content: str) -> str:
    """Rewrite [[media:/local/path|cap]] directives to served /media/ URLs.

    A directive whose source file is gone but which we ingested EARLIER keeps
    its picture: it resolves to the copy already in /media. Only a path we have
    never held bytes for — a hallucinated one, or a genuine gap first seen after
    the file died — becomes a visible "unavailable" note rather than a broken
    image.

    CODE IS SKIPPED — a directive inside backticks is someone explaining the
    syntax. An agent's own write-up of how to send pictures came out with its
    example rewritten to "(image unavailable: path)", which reads as the
    feature being broken in the very message that documents it.
    """
    if not content or "[[media:" not in content:
        return content

    def repl(m: re.Match) -> str:
        path, cap = m.group(1).strip(), m.group(2) or ""
        if path.startswith("file://"):
            path = path[len("file://"):]
        if path.startswith("~"):
            # A `~` directive used to fall through every branch below — not
            # ingested, not noted as unavailable — and reach the browser
            # verbatim, where it rendered as a RELATIVE url and 404'd.
            # _media_fingerprint already expands `~`, so the dedup key and the
            # ingested origin agree on the expanded spelling.
            with contextlib.suppress(RuntimeError):
                path = str(Path(path).expanduser())
        if path.startswith("/") and not path.startswith(("/media/", "/static/", "/api/")):
            url = _ingest_local_file(path)
            if url:
                return f"[[media:{url}{cap}]]"
            prior = _media_served_for(path)
            if prior:
                return f"[[media:{prior}{cap}]]"
            if not Path(path).expanduser().is_file():
                label = (cap[1:].strip() if cap else "") or Path(path).name
                return f"🖼️ *(image unavailable: {label})*"
        return m.group(0)

    return openclaw_text.sub_outside_code(
        content, lambda seg: _MEDIA_DIRECTIVE_RE.sub(repl, seg))


# --------------------------------------------------------------------------- #
# Media salvage + delivery watchdog
#
# Local models (large ones especially) keep "delivering" images in formats
# DisPatch doesn't render: dead-text `MEDIA:/path`, markdown images pointing at
# local files, or bare file paths — or they claim "here's the image" with no
# reference at all. Two defenses, both server-side and model-agnostic:
#   1. _salvage_media_refs(): deterministically rewrite malformed references
#      into [[media:...]] directives before ingest (applied to every persisted
#      assistant message: agent turns, follow-ups, and /api/inject).
#   2. A post-turn "second look" (in run_agent_turn): if the reply CLAIMS media
#      but nothing renderable was attached, send one automated corrective turn
#      into the same session asking the agent to re-emit proper directives.
# --------------------------------------------------------------------------- #

_MEDIA_EXT_GROUP = "|".join(e.lstrip(".") for e in sorted(MEDIA_EXTS))
_SALVAGE_RE = re.compile(
    # markdown image whose URL is a local path: ![cap](/path/file.jpg)
    r"!\[(?P<alt>[^\]]{0,1000}+)\]\(\s*(?P<md>(?:file://)?(?:~/|/)[^)\s]{1,4096}+)\s*\)"
    # dead-text form the model hallucinates: MEDIA:/path/file.jpg — requires a
    # media extension so prose like "social media: /r/pics" can't false-match
    rf"|MEDIA:\s*(?P<dead>(?:file://)?(?:~/|/)[^\s\"'|\])]{{1,1024}}\.(?:{_MEDIA_EXT_GROUP}))\b"
    # bare local path with a media extension (only wrapped if the file exists)
    rf"|(?P<bare>(?:~/|/)[\w][\w./@%+-]{{0,512}}\.(?:{_MEDIA_EXT_GROUP}))\b",
    re.IGNORECASE,
)
_STASH_RE = re.compile("\x00(\\d+)\x00")


def _salvage_media_refs(content: str, *, assume_files_exist: bool = False) -> str:
    """Rewrite malformed media references in assistant text to [[media:...]].

    Existing [[media:...]] directives are protected (stashed) so their paths
    are never re-matched. Bare paths are only wrapped when the file actually
    exists — a path merely *mentioned* in prose stays plain text.

    CODE IS SKIPPED, for the same reason it is in the ingest below: a path in a
    fenced block or backticks is being SHOWN, not sent. Salvaging it turned a
    shell command in an explanation into an image.

    ``assume_files_exist`` is for :func:`_canon_msg` ONLY. That existence check
    is disk state inside a dedup key — the exact disease the byte-hash had: a
    bare-path reply was wrapped at persist (file alive), the agent wiped its
    scratch dir, and every later canon of the RAW text declined to wrap, so
    the key no longer matched its own stored copy and a redundant path
    re-posted the reply. A canonical key is a comparison, not a display —
    wrapping a merely-mentioned path there is harmless as long as BOTH sides
    do it, and it makes the key a pure function of the text again.
    """
    if not content or ("/" not in content and "~" not in content):
        return content

    stash: list[str] = []

    def _protect(m: re.Match) -> str:
        stash.append(m.group(0))
        return f"\x00{len(stash) - 1}\x00"

    s = _MEDIA_DIRECTIVE_RE.sub(_protect, content)

    def _fix(m: re.Match) -> str:
        def clean(p: str) -> str:
            p = p.strip().rstrip(".,;:!?'\")]")
            if p.startswith("file://"):
                p = p[len("file://"):]
            # _ingest_content_media only handles absolute paths — expand ~ here.
            if p.startswith("~"):
                p = str(Path(p).expanduser())
            return p

        if m.group("md") is not None:
            path = clean(m.group("md"))
            if path.startswith(("/media/", "/static/", "/api/")):
                return m.group(0)          # already a served URL — leave it
            if Path(path).expanduser().suffix.lower() not in MEDIA_EXTS:
                return m.group(0)
            cap = (m.group("alt") or "").strip()
            return f"[[media:{path}{'|' + cap if cap else ''}]]"
        if m.group("dead") is not None:
            return f"[[media:{clean(m.group('dead'))}]]"
        path = clean(m.group("bare"))
        if assume_files_exist or Path(path).expanduser().is_file():
            return f"[[media:{path}]]"
        return m.group(0)

    s = openclaw_text.sub_outside_code(s, lambda seg: _SALVAGE_RE.sub(_fix, seg))
    return _STASH_RE.sub(lambda m: stash[int(m.group(1))], s)


# Verbiage that promises media. Checked against the persisted (post-salvage)
# text, so it only fires when the promise is genuinely unbacked.
_MEDIA_CLAIM_RE = re.compile(
    r"\bhere (?:are|is|'s) (?:\w+[ ,]){0,4}(?:image|picture|pic|photo|video|gif|art)s?\b"
    r"|\b(?:image|picture|pic|photo|video|gif)s? (?:is |are )?"
    r"(?:attached|below|incoming|ready|posted|delivered|coming right up)\b"
    r"|\b(?:found|grabbed|got|pulled|generated|made|created|posted|sent|"
    r"attached|delivering|uploaded) (?:\w+[ ,]){0,4}(?:image|picture|pic|photo|video|gif|art)s?\b"
    r"|\blet me show you what i found\b"
    r"|\btake a look at (?:these|those)\b"
    r"|\bfresh batch\b"
    r"|\bshow(?:ing)? you (?:\w+ ){0,3}(?:image|pic|photo|video)s?\b",
    re.IGNORECASE,
)
# "couldn't find any images" must NOT count as a claim.
_MEDIA_NEGATION_RE = re.compile(
    r"\b(?:no|couldn't|could not|can't|cannot|didn't|did not|unable to|failed to|"
    r"won't|will not)\b[^.!?\n]{0,40}\b(?:image|picture|pic|photo|video|gif|file)s?\b",
    re.IGNORECASE,
)
# Marker _ingest_content_media leaves when a directive pointed at a phantom path.
_MEDIA_UNAVAILABLE_MARK = "(image unavailable"

_MEDIA_RECHECK_PROMPT = (
    "SYSTEM MEDIA CHECK (automated — the user did not write this): your previous "
    "reply indicated you were sharing images/videos, but no media actually rendered "
    "in the chat. If you have real files, re-send them now, one per line, exactly:\n"
    "[[media:/absolute/path/to/file.jpg|short caption]]\n"
    "Use the exact local file paths from your tool output (e.g. files saved under "
    "~/.openclaw/media/). Never write MEDIA:/path — that renders as dead "
    "text. Do not invent paths. If there are no actual files, reply with one short "
    "sentence telling the user the images are not available."
)


def _claims_media(text: str) -> bool:
    return bool(text) and bool(_MEDIA_CLAIM_RE.search(text)) \
        and not _MEDIA_NEGATION_RE.search(text)


# OpenClaw's reply-suppression token. Local models sometimes APPEND it to real
# text instead of replying with it alone, and it then renders as literal chat
# text ("...enjoy! NO_REPLY"). Strip standalone-line occurrences; a reply that
# was ONLY the token becomes empty and callers skip persisting it.
_NO_REPLY_RE = re.compile(r"^[ \t]*NO_REPLY[.!]?[ \t]*$\n?", re.MULTILINE)


def _strip_no_reply(text: str) -> str:
    if not text or "NO_REPLY" not in text:
        return text
    return _NO_REPLY_RE.sub("", text).strip()


# OpenClaw's native quote/reply directive: the runtime injects
# "Native quote/reply: first token [[reply_to_current]]" into every agent's
# system prompt, and some local models emit that token literally as the
# first token of a reply. DisPatch has no parser for it, so it would render
# as visible chat text. Strip a LEADING directive token — current-reply or
# an explicit [[reply_to:<id>]] — plus optional surrounding whitespace: it
# is a rendering instruction, never content.
_REPLY_TO_CURRENT_RE = re.compile(r"^\s*\[\[reply_to_current\]\]\s*")
_REPLY_TO_ID_RE = re.compile(r"^\s*\[\[reply_to:[^\]]+\]\]\s*")


def _strip_reply_directive(text: str) -> str:
    if not text or "[[" not in text:
        return text
    return _REPLY_TO_ID_RE.sub("", _REPLY_TO_CURRENT_RE.sub("", text)).strip()


# Same id form as _REPLY_TO_ID_RE, but CAPTURING — used to resolve what the
# directive named instead of just discarding it (see _extract_reply_directive
# below). Kept as a second regex rather than adding a group to the original:
# that one is matched thousands of times on plain replies with no directive at
# all, and a non-capturing pattern is the cheaper common case.
_REPLY_TO_ID_CAPTURE_RE = re.compile(r"^\s*\[\[reply_to:([^\]]+)\]\]")


async def _extract_reply_directive(
        thread_id: str, content: str, *, allow_current: bool = True,
) -> MessageOut | None:
    """What an assistant reply's LEADING reply directive names, if anything.

    main.py has always stripped `[[reply_to_current]]` / `[[reply_to:<id>]]`
    from the visible bubble (see _strip_reply_directive) and thrown the
    directive away — FEATURE 5 keeps the strip (it is correct: the token is a
    rendering instruction, never content) but also resolves what it pointed
    at, so a bot's own quote/reply can be rendered the same way the user's
    Reply action is.

    `reply_to:<id>` is accepted only when `id` names a real message IN THIS
    THREAD — a bot must not be able to make a reply appear to quote a message
    it never saw, whether by a typo, a stale id, or a hallucinated one.
    `reply_to_current` resolves to the thread's own most recent user message
    (the same "what is this turn answering" _handle_retry already uses), so
    it needs no id at all — BUT that resolution is only valid for a reply
    persisting close to when it was generated. `allow_current=False` (the
    replay/recovery paths set it — see _prepare_persist) skips that form: an
    old reply surfacing days later would otherwise get quietly re-pointed at
    whatever the thread's newest user message happens to be today, which is
    not what the model was replying to. The explicit id form has no such
    problem (it names a specific row, not "whatever is current now") and
    stays honoured either way.
    """
    if not content or "[[" not in content:
        return None
    stripped = content.lstrip()
    id_m = _REPLY_TO_ID_CAPTURE_RE.match(stripped)
    if id_m:
        candidate = id_m.group(1).strip()
        if not candidate:
            return None
        target = await db.get_message(candidate)
        return target if (target is not None and target.thread_id == thread_id) else None
    if allow_current and _REPLY_TO_CURRENT_RE.match(stripped):
        return await db.get_last_user_message(thread_id)
    return None


# The gateway WebSocket transport redacts quote/reply directives ANYWHERE in
# the text (unanchored, case-insensitive) before its copy is delivered, while
# the transcript files the legacy tail paths read keep the token verbatim. The
# same reply therefore arrives as two genuinely different strings — the WS
# copy without the token, the tail copy with it — and text-based dedup keys
# treated them as distinct messages: both posted. Mirror the gateway's regex
# exactly so canonicalisation erases the divergence and the two copies key
# equal. (The anchored leading-only strip above stays: it fixes the separate
# visible-token-at-start rendering bug, and is what the persist paths run.)
_REPLY_DIRECTIVE_ANYWHERE_RE = re.compile(
    r"\[\[\s*(?:reply_to_current|reply_to\s*:\s*[^\]\n]+)\s*\]\]",
    re.IGNORECASE)


def _strip_reply_directive_anywhere(text: str) -> str:
    if not text or "[[" not in text:
        return text
    return _REPLY_DIRECTIVE_ANYWHERE_RE.sub("", text).strip()


def _normalize_media(media: str | None) -> str | None:
    """Turn an agent-provided media reference into a URL the browser can load."""
    if not media or not isinstance(media, str):
        return None
    if media.startswith(("http://", "https://", "/media/", "/static/", "/api/media", "data:")):
        return media
    if media.startswith("file://"):
        media = media[len("file://"):]
    if media.startswith("~"):
        # Same rule as the [[media:...]] ingest: a `~` reference left verbatim
        # reaches the browser as a relative URL and 404s.
        with contextlib.suppress(RuntimeError):
            media = str(Path(media).expanduser())
    if media.startswith("/"):
        # Local path — ingest into the served store (robust), else fall back
        # to the allow-listed live endpoint.
        ingested = _ingest_local_file(media)
        if ingested:
            return ingested
        from urllib.parse import quote
        return f"/api/media?path={quote(media)}"
    return media


# --------------------------------------------------------------------------- #
# Auth / lock helpers (the model lives in auth.py)
# --------------------------------------------------------------------------- #

COOKIE_NAME = "lc_session"

# Inline markdown image, e.g. ![alt](url) — stripped (with [[media:...]]) from a
# reply quote's excerpt (_quote_excerpt).
_IMG_MD_RE = ClosedPattern(re.compile(r"!\[[^\]]{0,1000}+\]\([^)]*+\)"), r"\)")


def _strip_media_text(s: str | None) -> str | None:
    if not s:
        return s
    s = _IMG_MD_RE.sub("", s)
    s = _MEDIA_DIRECTIVE_RE.sub("", s)
    s = _DOC_REF_RE.sub("", s)
    return s


# A quote (Reply action / native reply directive) never carries more than
# this many characters — long enough to identify what is being replied to,
# short enough that a quote of a 10,000-word report doesn't become a second
# copy of it. Applies to BOTH the composer's own quote and the gateway's
# `[[reply_to…]]` directive, so the two features render identically.
_REPLY_EXCERPT_MAX = 200


def _quote_excerpt(content: str | None) -> str:
    """A short, media-free preview of a message for a reply quote.

    Media/doc directives are stripped first (see _strip_media_text) — the
    result is stored on the QUOTING message's own metadata, so a reader
    rendering the quote chip needs no lookup of the original.
    """
    text = (_strip_media_text(content) or "").strip()
    if len(text) > _REPLY_EXCERPT_MAX:
        text = text[:_REPLY_EXCERPT_MAX].rstrip() + "…"
    return text


# Inline-image URL capture (the typed-send filter below keeps only store-resident URLs).
_IMG_MD_URL_RE = ClosedPattern(re.compile(r"!\[[^\]]{0,1000}+\]\(([^)]*+)\)"), r"\)")


def _keep_uploaded_media_only(s: str | None) -> str | None:
    """Typed-SEND filter for a sender without ``admin_system``: keep store-resident upload
    refs, drop local paths.

    The composer "＋" uploads through /api/upload first, so its references always point INTO
    the served store (/media/<uuid> for images/videos, [[doc:<id>]] for files). A directive
    that points at a local filesystem path (someone TYPING [[media:/home/x/secret.png]]) would
    make the server copy that file off the host into the store - host access, which only an
    Admin (``admin_system``) has. [[doc:<id>]] refs are kept as-is."""
    if not s:
        return s
    s = _IMG_MD_URL_RE.sub(
        lambda m: m.group(0) if m.group(1).strip().startswith("/media/") else "", s)
    s = _MEDIA_DIRECTIVE_RE.sub(
        lambda m: m.group(0) if m.group(1).strip().startswith("/media/") else "", s)
    return s


def _host_media_gate(pr, content: str, media_url) -> tuple[str, Any]:
    """REST/inject twin of the WS send rule: copying a file off the host is host access.

    A machine caller (the agents' API key) and the host (the Owner) may reference a local
    path; every other principal, Basic profiles and the PIN-less default profile included,
    keeps only store-resident refs. Without this, `POST /api/threads/<id>/messages` with
    `[[media:/home/x/photo.png]]` or `media_url: "/home/x/photo.png"` copied the file into
    /media for any signed-in profile (the WS path already stripped it)."""
    if pr is not None and (pr.is_machine or pr.is_host):
        return content, media_url
    content = _model_only_text(content or "")
    if isinstance(media_url, str) and not media_url.strip().startswith(
            ("/media/", "/static/", "http://", "https://")):
        media_url = None
    return content, media_url


#: The `metadata.kind` an image-job placeholder carries.
_IMAGE_JOB_KIND = "image_job"


# thread_id -> bot_id, so the (synchronous) scoper can attribute a broadcast frame to its
# character. Populated by the async call sites before they broadcast.
_thread_bot: dict[str, str] = {}


async def _prune_thread_bot() -> int:
    """Forget the ``_thread_bot`` entries of threads that no longer exist. A thread deleted
    here pops its own entry; a profile wipe or Reset (profiles_service, its own connection)
    deletes threads without this module seeing them, so the session-purge loop calls this
    every five minutes. One primary-key IN query per 500 cached ids."""
    ids = list(_thread_bot)
    gone: list[str] = []
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        cur = await db.db.execute(
            f"SELECT id FROM threads WHERE id IN ({','.join('?' * len(chunk))})", chunk)
        alive = {r[0] for r in await cur.fetchall()}
        gone += [t for t in chunk if t not in alive]
    for tid in gone:
        _thread_bot.pop(tid, None)
    return len(gone)


async def _bot_of_thread(thread_id: str) -> str | None:
    bot = _thread_bot.get(thread_id)
    if bot is None:
        t = await db.get_thread(thread_id)
        if t:
            bot = _thread_bot[thread_id] = t.bot_id
    return bot


def _frame_bot(frame: dict) -> str | None:
    """Best-effort bot attribution for a frame (for per-profile character scoping)."""
    if frame.get("bot_id"):
        return frame["bot_id"]
    th = frame.get("thread")
    if isinstance(th, dict) and th.get("bot_id"):
        return th["bot_id"]
    tid = frame.get("thread_id")
    if tid:
        return _thread_bot.get(tid)
    return None


#: Frames that are about ONE character (directly by ``bot_id`` or through the thread they
#: name). The per-profile scoper narrows them to what the socket's profile may use.
_BOT_SCOPED_FRAMES = frozenset({
    "message", "message_update", "stream_done", "thread_update",
    "thread_created", "thread_deleted", "thinking", "message_deleted",
    "checklist_update", "stream_start", "stream_chunk", "turn_status",
    "message_feedback",
})


#: Broadcast frame types that carry an OPERATOR surface, and the permission a non-operator
#: socket must hold to receive one. Before profiles existed every socket was the owner's;
#: without this a User's socket got the coding harness's job/service/model state (host
#: control), the reaction and avatar pool telemetry (every bot's id, prompts, rig errors,
#: absolute data-dir paths) and an agent turn's live tool calls.
_FRAME_PERMISSION = {
    "harness_state": Permission.ADMIN_SYSTEM,
    "harness_sessions": Permission.ADMIN_SYSTEM,
    "reaction_pool": Permission.MANAGE_CHARACTERS,
    "avatar_pool": Permission.MANAGE_CHARACTERS,
    "progress": Permission.DISPATCH_AGENTS,
    # An agent task's timeline, approval cards and state: the agent feature (agents_ws also
    # sends them to the task's owner only - this holds even for a frame forced through the
    # global broadcast).
    **dict.fromkeys(agents_ws.FRAME_TYPES, Permission.DISPATCH_AGENTS),
}

#: 4.3 host tier: frames about host-level things (the coding harness's jobs, services and
#: live sessions on this computer) reach only a principal that may run them (``is_host``: the
#: protected Admin or an open install; never a second Admin, never a machine socket).
_HOST_FRAMES = frozenset({"harness_state", "harness_sessions"})

#: Frames about one character that the per-profile scoper narrows besides
#: :data:`_BOT_SCOPED_FRAMES` (a reaction overlay names its bot; a progress item its thread).
_PROFILE_SCOPED_EXTRA = frozenset({"reaction", "progress"})


#: Frames that are about ONE conversation (4.0 ownership). They go to the thread owner's
#: sockets only, and one that names no thread - or a thread whose owner cannot be established
#: (it was deleted before anyone cached it) - is DROPPED for everyone: fail closed. The set is
#: every bot-scoped frame plus the ones that carry a thread's content or state without being
#: about a character as such. ``tests/test_privacy_matrix.py`` walks it.
_THREAD_FRAMES = _BOT_SCOPED_FRAMES | frozenset({
    "reaction", "progress", "message_feedback", "messages", "notice",
})

#: Thread-attributed frames that are a neutral reply to the requesting socket itself (an ack,
#: a validation error). A TARGETED one always reaches the requester - about someone else's
#: thread it says exactly what it says about a thread that does not exist; broadcast, it
#: follows the thread's owner like any other thread frame.
_REPLY_FRAMES = frozenset({"error", "ack"})


def _frame_owner_allows(frame: dict, principal, *, targeted: bool) -> bool:
    """The ownership half of :func:`scope_frame_for_principal`."""
    t = frame.get("type")
    if targeted and t in _REPLY_FRAMES:
        # A neutral reply to this socket's own request (an ack, "Thread not found"): the
        # same answer whether the thread is someone else's or does not exist at all.
        return True
    tid = ownership.frame_thread_id(frame)
    if tid is None:
        if t == "reaction":
            # A reaction fired at no thread ("pop it on every screen") goes to the profile
            # that owns the bot firing it (4.2: a personal bot's owner; an agent bot is the protected
            # Admin's), and a bot of nobody's is the machine's sphere, the Owner's: it reaches
            # that profile's sockets only, never every device in the house.
            rb = config.resolve_bot(frame.get("bot_id")) if frame.get("bot_id") else None
            if rb is not None and characters.is_personal(rb):
                return ownership.may_see_thread(principal, rb.owner_profile, write=True)
            return ownership.may_see_thread(principal, None, write=True)
        # A conversation frame that names no conversation cannot be attributed: drop it.
        return t not in _THREAD_FRAMES
    owner = ownership.cached_owner(tid)
    if not ownership.is_known(owner):
        return targeted and t in _REPLY_FRAMES
    return ownership.may_see_thread(principal, owner, write=True)


#: Frames that name a character's roster entry (the rail): filtered through
#: ``characters.visible_to`` for every principal, Admins included.
_ROSTER_FRAMES = frozenset({"hello", "bots"})


def _frame_app_permission(t: str) -> str | None:
    """``app:<id>:<kind>`` frames (an app's own live updates) need the app's manifest
    permission: an app's live update is that app's data."""
    if not isinstance(t, str) or not t.startswith("app:"):
        return None
    app_id = t.split(":", 2)[1] if t.count(":") >= 2 else ""
    la = apps_loader.get(app_id) if app_id else None
    return la.manifest.permission if la is not None else Permission.ADMIN_SYSTEM.value


def _frame_app_host(t: str) -> bool:
    """An ``app:<id>:<kind>`` frame of a ``host: true`` app: the Owner's sockets only."""
    if not isinstance(t, str) or not t.startswith("app:") or t.count(":") < 2:
        return False
    la = apps_loader.get(t.split(":", 2)[1])
    return la is not None and la.manifest.host


#: Pool telemetry frames (``manage_characters``): every status object names its bot.
_POOL_FRAMES = frozenset({"reaction_pool", "avatar_pool"})


def _pool_bot_visible(bot_id: str | None, principal) -> bool:
    """May ``principal`` see the pool of ``bot_id`` (4.2)? A pool belongs to its bot's
    owner: an agent bot's shelf is the main Admin's, not every Admin's. A bot no longer in the roster
    (a pool folder left on disk) is listed to nobody but an open install."""
    b = config.resolve_bot(bot_id) if bot_id else None
    if b is None:
        return getattr(principal, "kind", "") == "open"
    return characters.may_view_item(b, principal)


def _scope_pool_frame(frame: dict, principal) -> dict | None:
    """A ``reaction_pool`` / ``avatar_pool`` frame narrowed to the bots ``principal`` may see
    (S2b): a profile sees the pools of the characters it may chat with (or, as a manager, the
    templates); a frame left with no pool is dropped."""
    if getattr(principal, "kind", "") == "open":
        return frame
    out = dict(frame)
    pools = frame.get("pools")
    if isinstance(pools, dict):
        out["pools"] = {k: v for k, v in pools.items() if _pool_bot_visible(k, principal)}
    one = frame.get("pool")
    if isinstance(one, dict) and not _pool_bot_visible(one.get("bot_id"), principal):
        out.pop("pool", None)
    had = bool(pools) or isinstance(one, dict)
    if had and not out.get("pools") and "pool" not in out:
        return None                     # every pool it carried belongs to somebody else
    return out


def scope_frame_for_principal(frame: dict, principal, targeted: bool = False) -> dict | None:
    """Per-profile visibility on EVERY outgoing frame (4.0 ownership + characters).

    Installed as ``manager.scoper`` and run for every live connection.
    There is no Admin short-circuit anywhere in here:

    - **no principal** (a socket that has not finished its handshake, an observer that
      did not say who it serves): only frames about nothing in particular pass - a thread
      frame, a roster, a character-scoped frame or an operator frame is dropped;
    - **ownership**: a frame about one conversation (:data:`_THREAD_FRAMES`, or any frame
      naming a ``thread_id`` / ``thread`` / ``message``) reaches only the sockets of the
      thread's OWNER - an Admin's too only when the chat is the Admin's. A thread frame that
      cannot be attributed is dropped (fail closed);
    - ``bots`` / ``hello`` lists keep only what ``characters.visible_to`` lists for this
      principal (another profile's personal character never, for anyone);
    - an operator frame (:data:`_FRAME_PERMISSION`, an app's ``app:<id>:*`` frame) needs
      the permission behind it;
    - a frame about one character (:data:`_BOT_SCOPED_FRAMES`, a ``reaction`` /
      ``progress`` item, an ``error`` attributed to one) is dropped unless
      ``characters.may_use`` lets this principal use that character."""
    t = frame.get("type")
    if principal is None:
        if (t in _THREAD_FRAMES or t in _ROSTER_FRAMES or t in _FRAME_PERMISSION
                or t in _BOT_SCOPED_FRAMES or t in agents_ws.FRAME_TYPES
                or _frame_app_permission(t) is not None
                or ownership.frame_thread_id(frame) is not None or _frame_bot(frame)):
            return None
        return frame
    if not _frame_owner_allows(frame, principal, targeted=targeted):
        return None
    kind = getattr(principal, "kind", "")
    if kind == "open":
        return frame
    if (t in _HOST_FRAMES or _frame_app_host(t)) and not getattr(principal, "is_host", False):
        return None
    if kind != "machine":
        need = _FRAME_PERMISSION.get(t) or _frame_app_permission(t)
        if need is not None and not principal.can(need):
            return None
    if t in _POOL_FRAMES:
        return _scope_pool_frame(frame, principal)
    if t in _ROSTER_FRAMES and isinstance(frame.get("bots"), list):
        return {**frame, "bots": [b for b in frame["bots"]
                                  if isinstance(b, dict) and _roster_row_visible(b, principal)]}
    if t in _BOT_SCOPED_FRAMES or t in _PROFILE_SCOPED_EXTRA or t == "error":
        bot = _frame_bot(frame)
        if bot is not None and not characters.may_use_id(bot, principal):
            return None
    if t == "error" and frame.get("detail"):
        return _error_detail_for(frame, principal)
    return frame


def _error_detail_for(frame: dict, principal) -> dict:
    """A turn error's ``detail`` names the provider's address and what it said (llm_api
    ApiError.detail): for the Admin role to read, never a User's, a Basic profile's or the
    shared landing's (connections are the Admin's). This only ever REMOVES a field
    (it lets nothing through that the ownership rule dropped); the short message stays, in the
    words of llm_api.PLAIN_MESSAGES where it was written for whoever holds the key."""
    if getattr(principal, "kind", "") == "open" or getattr(principal, "role", "") == Role.ADMIN.value:
        return frame
    out = {k: v for k, v in frame.items() if k != "detail"}
    out["message"] = llm_api.PLAIN_MESSAGES.get(str(out.get("message")), out.get("message"))
    return out


def _roster_row_visible(row: dict, principal) -> bool:
    b = config.resolve_bot(row.get("id")) if row.get("id") else None
    if b is None:
        # A row for a character that is not (or no longer) in config.yaml: a personal row
        # is never trusted; a household one follows the row's own scope fields.
        if row.get("scope") == "personal":
            return False
        return getattr(principal, "kind", "") == "open"
    return characters.visible_to(b, principal)


def _session_of(request: Request):
    return getattr(request.state, "session", None)


def _browser_request(request: Request) -> bool:
    """Did this request come from a page in a browser tab?

    Every modern browser stamps Sec-Fetch-* on fetch/XHR, and our own frontend
    sends Origin on its JSON POSTs. Agents, curl and cron send neither. Used
    only to keep a session-exempt endpoint from handing a *browser* the
    machine-to-machine bypass — never to grant anything.
    """
    return bool(request.headers.get("sec-fetch-site") or request.headers.get("origin"))


def _proxied_request(request: Request) -> bool:
    """Did this request pass through a reverse proxy to get here?

    Presence-based, and the same three headers the auth gate uses: a proxy in
    front of us (TLS terminator, tailnet Serve) makes a REMOTE caller's socket
    peer look like 127.0.0.1, so "the peer is loopback" only means "on this
    box" once no forwarding header is present. Forging one of these on a
    genuine local call can only tighten a check, never loosen one.
    """
    return any(request.headers.get(h) for h in _PROXY_MARKER_HEADERS)


# Every header a reverse proxy in front of us is known to stamp. The auth gate
# used to look at three of these; a proxy that sets only `X-Real-IP` or the
# `Tailscale-User-*` identity headers (Serve does, for tailnet callers) left a
# REMOTE request looking like a loopback one. Presence is all that is read.
_PROXY_MARKER_HEADERS = (
    "x-forwarded-for", "forwarded", "x-real-ip", "x-forwarded-host",
    "x-forwarded-proto", "via", "tailscale-headers-info",
    "tailscale-user-login", "tailscale-user-name", "tailscale-user-profile-pic",
)


def _ip_is_loopback(host: str) -> bool:
    """Is this a loopback address? Parsed (policy.ip_is_loopback), never prefix-matched, so a
    DNS name like ``127.0.0.1.nip.io`` is not mistaken for this machine (4.3)."""
    return policy.ip_is_loopback(host)


def _browser_on_host(request: Request) -> bool:
    """Did the browser address DisPatch by a loopback name (127.0.0.1,
    localhost, ::1)? Then a loopback URL in a frame means THIS machine; from
    any other name (a LAN IP, the tailnet name behind Tailscale Serve) it
    means the viewer's own device, where nothing is listening. Read from the
    Host header, which is what the browser typed — not the socket peer, which
    Tailscale Serve turns into 127.0.0.1 for every tailnet phone. Used only to
    choose which address to hand back, never to grant anything."""
    host = (request.headers.get("host") or "").strip().lower()
    if host.startswith("["):
        name = host[1:].split("]", 1)[0]
    else:
        name = host.rsplit(":", 1)[0] if host.count(":") == 1 else host
    return name in ("localhost", "::1") or _ip_is_loopback(name)


def _loopback_socket(request: Request) -> bool:
    """Is the peer on this machine? See _proxied_request for the caveat."""
    return _ip_is_loopback(request.client.host if request.client else "")


def _on_box_machine(request: Request) -> bool:
    """An on-box process (not a browser tab) calling us over loopback.

    The same three-part test the machine branch of the auth gate applies:
    loopback socket, no proxy in front, and no browser fingerprint. It grants
    nothing on its own — callers use it to decide whether a response may carry
    operator detail that a browser tab must not see.
    """
    return (_loopback_socket(request) and not _proxied_request(request)
            and not _browser_request(request))


def _bearer(request: Request) -> str | None:
    h = request.headers.get("authorization") or ""
    return h[7:].strip() if h.lower().startswith("bearer ") else None


# Which paths the auth gate lets through is declared per route in route_policy.py
# (the gate reads that table; nothing here lists paths).


def _gated_avatar_static(path: str) -> bool:
    """Is this /static/ path avatar-shaped, i.e. subject to the session gate?

    Structural, not a literal prefix: ANY path segment that merely *starts*
    with "avatars" counts. Sibling copies like /static/avatars.backup-<date>/
    hold the same pictures as the live directory, and the old exact
    "/static/avatars/" prefix check let them serve every non-safe bot's face
    to a sessionless client (found 2026-08-01). Matching the shape instead of
    the one blessed name means a future stray copy fails closed too.
    """
    if not path.startswith("/static/"):
        return False
    return any(seg.lower().startswith("avatars") for seg in path.split("/"))


# Thread management OPENCLAW.md has always documented as available to on-box
# agents: list/read a thread, create/rename/pin/archive/delete one, delete a
# message, mark read, unread counts. Until 2026-08-14 only the POST-message
# half was actually exempt — every agent following the doc's read/manage
# examples got a 403 and flailed (same story as the avatar routes above).
# Each route keeps its own ownership and character checks (_require_thread,
# _require_bot_use), so a sessionless BROWSER is judged as the unsigned device it is.
_INBOUND_THREAD_ONE_RE = re.compile(r"^/api/threads/[^/]+$")
_INBOUND_THREAD_SUB_RE = re.compile(r"^/api/threads/[^/]+/(?:messages|read)$")


def _is_inbound(method: str, path: str) -> bool:
    """Is this a machine-to-machine endpoint (a route that declares machine scopes)?

    Derived from the route table in ``app/route_policy.py``; there is no second
    list to keep in step. Session-exempt does not mean credential-exempt: a machine
    needs the api_token (or ``machine_loopback_trust`` for an on-box process)."""
    _, req = _route_index.match("GET" if method.upper() == "HEAD" else method.upper(), path)
    return bool(req is not None and req.machine)


def _signed_out_blocked(method: str, path: str) -> bool:
    """Would the gate refuse a signed-out caller (the lock-target default profile, else
    nobody) this request? Derived from the route table (``app/route_policy.py``); the
    question tests, the dashboard and a curious operator ask. Scoped routes count as
    reachable (the handler narrows the answer); a path no route matches is not blocked."""
    _, req = _route_index.match("GET" if method.upper() == "HEAD" else method.upper(), path)
    if req is None:
        return False
    d = policy.authorize(policy.unsigned() or policy.nobody(), req)
    return not d.allowed


#: A character's picture by id (``/api/bots/<id>/avatar``, its thumb and its history) and its
#: talking character (``/api/bots/<id>/rig``).
_AVATAR_ITEM_RE = re.compile(r"^/api/bots/([^/]+)/(?:avatar(?:/full|/thumb|/history(?:/[^/]+)?)?|rig)$")


def _household_character_item_denied(method: str, path: str, principal) -> bool:
    """True when a read names the picture of a HOUSEHOLD character ``principal`` may not use
    (``characters.may_use``: off a User's or Basic profile's list, or agent-backed without
    ``dispatch_agents``) - by id or by its ``/static/avatars/`` file. Refused 403, as the
    character's every other surface is. Personal characters are :func:`_foreign_character_item`'s
    (404)."""
    if method not in ("GET", "HEAD"):
        return False
    bot = None
    m = _AVATAR_ITEM_RE.match(path)
    if m:
        bot = config.resolve_bot(m.group(1))
    elif _gated_avatar_static(path):
        bot = _bot_for_avatar(path)
    return bot is not None and not characters.is_personal(bot) \
        and not characters.may_view_item(bot, principal)


#: Paths that name ONE character (4.0): another profile's personal character answers 404
#: here for everyone, Admins included, before any handler runs.
_CHARACTER_ITEM_RE = re.compile(
    r"^/api/(?:bots|characters|avatar-pool|me/characters)/([^/]+)(?:/|$)")
_AVATAR_STEM_SUFFIX_RE = re.compile(r"-(?:face|full|thumb)$")


def _avatar_stem(name: str) -> str:
    # Lower case first: ``X-FACE.PNG`` is the same file on Windows and macOS.
    stem = name.rsplit("/", 1)[-1].rsplit(".", 1)[0].lower()
    return _AVATAR_STEM_SUFFIX_RE.sub("", stem)


_SHORT_NAME_RE = re.compile(r"~\d+(?:\.|$)")


def _odd_avatar_path(path: str) -> bool:
    """Is this avatar URL another spelling of a file's plain address? The static files behind it
    also answer ``<file>/`` and ``<file>/.``, and on Windows ``<file>.``, ``<file>::$DATA``, a
    backslash and the short 8.3 name; none of them names its character to the checks below, so
    none is served. The app only ever writes the plain address."""
    if any(seg in ("", ".", "..") or seg[-1] in ". " or "\\" in seg or ":" in seg
           for seg in path.split("/")[1:]):
        return True
    return _WINDOWS and bool(_SHORT_NAME_RE.search(path))


def _bot_for_avatar(path: str, *, personal: bool = False) -> config.Bot | None:
    """The character whose avatar file ``/static/avatars/...<file>`` is, if any (only a
    personal one with ``personal=True``)."""
    stem = _avatar_stem(path)
    if not stem:
        return None
    for b in config.load_bots():
        if personal and not characters.is_personal(b):
            continue
        if b.avatar and _avatar_stem(b.avatar) == stem:
            return b
    return None


def _foreign_character_item(method: str, path: str, principal) -> bool:
    """True when ``path`` names a PERSONAL character ``principal`` may not use - by id
    (``/api/bots/<id>...``, ``/api/characters/<id>...``) or by its avatar file
    (``/static/avatars/...``). Answered as a 404, so its existence is not revealed.
    ``/api/bots/all`` and ``/api/bots/order`` are lists, filtered by their handlers."""
    m = _CHARACTER_ITEM_RE.match(path)
    if m:
        bot = config.resolve_bot(m.group(1))
        return bot is not None and characters.is_personal(bot) \
            and not characters.may_use(bot, principal)
    if _gated_avatar_static(path):
        bot = _bot_for_avatar(path, personal=True)
        return bot is not None and not characters.may_use(bot, principal)
    return False


def _require_bot_use(request: Request, bot_id: str | None, *, view: bool = False) -> None:
    """Refuse a character this caller may not use (``characters.may_use``): 404 for another
    profile's PERSONAL character (Admins included: its existence is private), 403 for a
    household one left off the caller's list. An unknown id passes here: the route answers
    its own 404, and the caller's own thread with a character since deleted stays readable
    (ownership has already been checked on thread routes)."""
    pr = policy.of(request).principal
    bot = config.resolve_bot(bot_id) if bot_id else None
    if bot is None or (characters.may_view_item(bot, pr) if view else characters.may_use(bot, pr)):
        return
    if characters.is_personal(bot):
        raise HTTPException(404, "Unknown bot")
    raise policy.denied(pr, "character", "Your profile may not use that character.")


async def _thread_access(request: Request, thread_id: str, *, write: bool = True):
    """The thread, after both access rules, or the refusal:

    * **ownership (4.0)**: 404 unless the caller owns the thread (no Admin short-circuit);
    * **the character** (:func:`_require_bot_use`): 403 for a household one off the caller's
      list, 404 for another profile's personal one."""
    pr = policy.of(request).principal
    thread = await ownership.require_thread(db, pr, thread_id, write=write)
    _thread_bot.setdefault(thread.id, thread.bot_id)
    _require_bot_use(request, thread.bot_id)
    return thread


async def _require_thread(request: Request, thread_id: str, *, write: bool = False):
    """A thread route's whole check: the canonical id (case-insensitive, 404 when there is
    none), then :func:`_thread_access`. Returns the thread."""
    thread_id = await _canonical_thread_id(thread_id)
    return await _thread_access(request, thread_id, write=write)


async def _require_message(request: Request, message_id: str, *, write: bool = True):
    """``(message, thread)`` for a message route: 404 unless the message exists AND its thread
    passes :func:`_thread_access` (``write``: the owner only)."""
    msg = await db.get_message(message_id)
    if not msg:
        raise HTTPException(404, "Message not found")
    try:
        thread = await _thread_access(request, msg.thread_id, write=write)
    except HTTPException as e:
        if e.status_code == 404:
            raise HTTPException(404, "Message not found") from None
        raise
    return msg, thread


async def _canonical_thread_id(thread_id: str) -> str:
    """The real row's id for ``thread_id``, matched case-insensitively.

    The write paths (/api/inject, POST …/messages) have always resolved this
    way because the OpenClaw gateway lowercases whole session keys, so an agent
    reads its own thread id back as `daily-nova-…` when the row is
    `daily-Nova-…`. The read/verify paths did NOT, which made the asymmetry
    worse than either behaviour on its own: an agent could post successfully
    and then 404 on the very next "verify, then stop" step, and a model that
    cannot tell a phantom failure from a real one starts retrying a send that
    already worked. Every thread-taking endpoint goes through here now.

    Raises 404 for an id that matches no row, exactly as the old exact-match
    ``get_thread`` check did — this widens what is found, never what is
    permitted; the caller still runs its own tier checks on the canonical id.
    """
    canonical = await db.resolve_thread_id(thread_id)
    if not canonical:
        raise HTTPException(404, "Thread not found")
    return canonical


#: The machine upload guard's counter subject (accounts.usage_daily): every machine caller
#: shares one daily byte budget (MACHINE_UPLOAD_QUOTA).
_MACHINE_UPLOAD_SUBJECT = "machine"


def _machine_quota_left(request: Request) -> int | None:
    """Bytes a machine caller (machine:upload: an agent or cron handing a document back) may
    still upload today; None for a person, who has no daily limit. A looping agent must not be
    able to fill the disk."""
    if not policy.of(request).machine:
        return None
    return max(0, MACHINE_UPLOAD_QUOTA - accounts.usage_get(_MACHINE_UPLOAD_SUBJECT, "upload_bytes"))


def _machine_quota_add(n: int) -> None:
    accounts.usage_add(_MACHINE_UPLOAD_SUBJECT, "upload_bytes", n)
    if n > 0:
        accounts.log_activity("upload", profile_id=None, subject=_MACHINE_UPLOAD_SUBJECT,
                              detail=f"{n} bytes")


def _machine_over_quota() -> bool:
    """True once the machines' SHARED running total exceeds the daily guard. Read live (not
    from a per-request snapshot) so overlapping uploads all contend on the same counter."""
    return accounts.usage_get(_MACHINE_UPLOAD_SUBJECT, "upload_bytes") > MACHINE_UPLOAD_QUOTA


def _require_full_access(request: Request) -> None:
    """In-handler lock for the routes the gate has already declared: anybody who is
    somebody (a profile, a machine, an open install), never nobody. A second lock on the
    same door - the route's own declared permission is the first, enforced by ``auth_gate`` -
    kept so a handler called from anywhere but the middleware chain still fails closed."""
    pol = policy.of(request)
    if pol.principal.kind == "none":
        raise policy.denied(pol.principal, "authenticated")


def _require_operator_session(request: Request) -> None:
    """Stricter than _require_full_access: a PERSON allowed to configure
    characters, never the machine-inbound bypass.

    A model name is operator configuration, not thread housekeeping. The
    machine-to-machine surface reaches PATCH /api/threads/{id} for title/pin/archive
    - ordinary thread upkeep a bot may reasonably do on its own thread - but must not
    be able to reconfigure which model or thinking level answers it."""
    policy.of(request).require(Permission.MANAGE_CHARACTERS)


def _require_agent_handoff(request: Request) -> None:
    """The advisor's handoff card (Send / Dismiss) starts or settles an AGENT run on the
    host: the person pressing it needs dispatch_agents as well as the approval permission
    the route table declares. A machine holds neither."""
    pol = policy.of(request)
    pol.require(Permission.APPROVE_AGENT_ACTIONS)
    pol.require(Permission.DISPATCH_AGENTS)


# Liveness of the long-running background loops: {name: (last_beat_ts, period_s)}.
# A loop that dies takes its duty with it and NOTHING said so — the app kept
# answering "ok" while sessions stopped being purged and backups stopped being
# taken. Each loop beats once per pass; /api/health reports the age.
_loop_beats: dict[str, tuple[float, float]] = {}
_LOOP_STALE_FACTOR = 2.5      # allow a full period of slack before "stale"


def _loop_beat(name: str, period_s: float) -> None:
    _loop_beats[name] = (time.time(), period_s)


def _loop_health() -> dict[str, dict]:
    """Per-loop {age_s, period_s, stale} for the health body."""
    now = time.time()
    out: dict[str, dict] = {}
    for name, (ts, period) in _loop_beats.items():
        age = now - ts
        out[name] = {"age_s": round(age, 1), "period_s": period,
                     "stale": age > period * _LOOP_STALE_FACTOR}
    return out


async def _session_purge_loop() -> None:
    """Drop sessions abandoned past the inactivity window (lazy purge backstop).

    One bad pass must not end the loop. It used to be a bare `while True`
    inside a single try: any exception (not just cancellation) unwound out of
    the task and sessions were never purged again for the life of the process,
    silently — the task's exception is never retrieved, so nothing even logged.
    """
    _loop_beat("session_purge", 300)
    try:
        while True:
            await asyncio.sleep(300)
            try:
                auth.purge_expired()
            except Exception:
                log.exception("session purge pass failed; loop continues")
            try:
                await _prune_thread_bot()
            except Exception:
                log.exception("thread-cache prune failed; loop continues")
            _loop_beat("session_purge", 300)
    except asyncio.CancelledError:
        _loop_beats.pop("session_purge", None)   # shutdown, not a fault


def _stamp_turn(frame: dict) -> dict:
    """Every ``thinking``/``started`` frame, whoever sends it, says how long the turn has
    run (``Database.turn_ms``). A copy: the sender's dict is left alone."""
    if frame.get("type") != "thinking" or frame.get("status") != "started":
        return frame
    ms = db.turn_ms(frame.get("thread_id"))
    return frame if ms is None else {**frame, "turn_ms": ms}


manager.stamp = _stamp_turn


async def _broadcast_thread_update(thread_id: str) -> None:
    thread = await db.get_thread(thread_id)
    if thread:
        await manager.broadcast({"type": "thread_update", "thread": thread.model_dump()})


# The machine-event collapse convention (2026-09-25). A sender that posts a
# status line rather than conversation — run reports, watchdogs, box-smoke,
# backup health, missed scheduled pictures — marks it `metadata.notice = {"level": …}`
# and nothing else. The server then implies `sub`, so every server-side rule
# that already knows collapsed rows (thread preview, LLM history, autopilot,
# streaming) treats the event correctly without a second flag to remember.
# The frontend renders it as one line with a level dot (notice.js).
NOTICE_LEVELS = ("info", "ok", "warn", "error")


def _normalize_notice(metadata: dict | None) -> dict | None:
    """`notice: true` → `{"level": "info"}`; an unknown level clamps to info;
    any truthy notice also sets `sub`. A falsy notice is dropped so a caller
    that sends `notice: false`/`null` gets an ordinary message, not a stray
    key the frontend would have to second-guess."""
    if not metadata or "notice" not in metadata:
        return metadata
    raw = metadata.get("notice")
    if not raw:
        return {k: v for k, v in metadata.items() if k != "notice"}
    if isinstance(raw, dict):
        level = raw.get("level")
        notice = {**raw, "level": level if level in NOTICE_LEVELS else "info"}
    else:
        notice = {"level": "info"}
    return {**metadata, "notice": notice, "sub": True}


def _demote_tool_warning(content: str, metadata: dict | None) -> dict | None:
    """Collapse a gateway tool-status warning ("⚠️ 🛠️ Exec failed: `…`") to
    "sub" (collapsed working-output) style. These are the runtime narrating a
    failed tool call, not the bot speaking; demoting at the persist chokepoint
    covers every assistant path — turn payloads, watcher/reconciler/follower,
    the gateway mirror AND /api/inject — so one can never land as a full chat
    bubble in the family chat again (seen 2026-07-17 and 2026-07-29)."""
    if openclaw_text.is_tool_warning(content) and not (metadata or {}).get("sub"):
        return {**(metadata or {}), "sub": True}
    return metadata


# How old a recovered/followup reply may be and still fire its reactions.
# Wide enough to cover a WS seq-gap backfill or a follower turn landing late;
# narrow enough that the startup gap sweep replaying last Friday stays silent.
REACTION_REPLAY_FRESH_S = 600


# --- Reaction autopilot ----------------------------------------------------
# A standing "react on every reply" instruction decays with context depth and
# tool load — measured live: one long session produced 36 consecutive replies
# with zero markers while the model stayed otherwise coherent, and even a
# fresh session missed 6 of 8. Prompt-side nagging cannot guarantee a
# per-reply behavior; this chokepoint can. When an autopilot-enabled bot's
# reply carries no marker, the server picks a mood and fires on its behalf.
# The bot's own marker always wins; autopilot only fills silence, and its
# refusals surface exactly like marker fires (sub row + health counter).
_AUTOPILOT_MIN_CHARS = 40
_AUTOPILOT_NIGHT_HOURS = range(7)          # box-local; "never at night"
# 2026-09-07. Two lessons, in order.
#
# The list used to be six words of INCIDENT PROSE and matched none of the alert
# vocabulary the system emits, so most reaction fires decorated
# failure notices, each spending a one-shot pool image to celebrate bad news.
#
# The first fix was to widen the vocabulary and scan the whole message. Measured
# against 14 days of real replies, that silenced 89 of one bot's 338 autopilot fires
# (26%) while only ~12 of them were actual alerts. Nearly every ops report a bot
# writes mentions something that failed on the way to succeeding -- "Box smoke:
# OK — 0 failing", "Done… ✅" with a ⚠️ inside a status table -- so a
# whole-body scan reads a success report as an emergency.
#
# What actually separates the two is POSITION, not vocabulary: a real alert
# LEADS with it ("⚠️ …", "**Box smoke: CRITICAL…", "Morning brief failed…"),
# while a success report buries the word mid-body. So the test is scoped to the
# opening of the message.
#
# Note this is the SECOND net. The origin gate in _prepare_persist already
# blocks every machine-injected row by route, which covered all six of the
# 2026-09-07 fires on its own. This one only catches a bot RELAYING an alert in
# its own conversational turn, so it can afford to be narrow -- and being narrow
# is what keeps it from eating the replies autopilot exists for.
_AUTOPILOT_ALERT_HEAD_CHARS = 120

_AUTOPILOT_SERIOUS_RE = re.compile(
    r"(?:^\s*(?:\*\*)?\s*(?:⚠️|❌|🚨)"
    r"|\b(?:outage|security\s+breach|breach|urgent|emergency|incident)\b"
    r"|\bbox\s+smoke:\s*(?:critical|warn)"
    r"|\b(?:still|newly)\s+failing\b"
    r"|\bnever\s+finished\b"
    r"|\bunreachable\b"
    r"|\bcritical(?:ly)?\s+(?:fail|error|down|broken)"
    r")", re.IGNORECASE)


_AUTOPILOT_DONE_RE = re.compile(
    r"\b(deploy(?:ed)?|shipp?ed|publish(?:ed)?|done|completed?|fixed|landed|"
    r"passed|verified|green)\b", re.IGNORECASE)


def _autopilot_now_hour() -> int:
    """Box-local hour — a hook so tests can pin the clock."""
    return datetime.now().hour


async def _reaction_autopilot_mood(thread_id: str, content: str) -> str | None:
    """The mood the server fires when the bot forgot — or None to stay quiet.

    The skip rules mirror the agent-facing doctrine (skills/dispatch-reactions):
    no picture on a question (the ball is in the user's court), on serious
    moments, at night, or on tiny acks that never earned one.
    """
    text = (content or "").strip()
    if len(text) < _AUTOPILOT_MIN_CHARS:
        return None
    if text.endswith("?"):
        return None
    # Position, not vocabulary: only the OPENING of the message is tested.
    if _AUTOPILOT_SERIOUS_RE.search(text[:_AUTOPILOT_ALERT_HEAD_CHARS]):
        return None
    hour = _autopilot_now_hour()
    if hour in _AUTOPILOT_NIGHT_HOURS:
        return None
    if (thread_id.startswith("daily-") and hour < 11
            and not await db.has_assistant_message(thread_id)):
        return "morning"
    if _AUTOPILOT_DONE_RE.search(text):
        return "task_complete"
    return "thinking"


def _replay_is_fresh(created_at: str | None) -> bool:
    """Whether a replayed reply is recent enough that its reactions are news.

    ``created_at`` is the ORIGINAL timestamp a recovery path carries (the DB
    files recovered answers at their real time — see add_message). A replay
    with NO timestamp cannot prove it is fresh, and an unparseable one is
    treated the same — when in doubt, no side effects.
    """
    if not created_at:
        return False
    try:
        ts = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    except ValueError:
        return False
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=UTC)   # transcript stamps are UTC
    return (datetime.now(UTC) - ts).total_seconds() <= REACTION_REPLAY_FRESH_S


def _iso_age_seconds(created_at: str | None) -> float | None:
    """Age of an ISO-8601 timestamp in seconds; None when absent/unparseable.

    Same tolerance as :func:`_replay_is_fresh` — transcript stamps may be
    `Z`-suffixed or naive-UTC. Callers skip a None row without treating it as
    inside (or outside) any window.
    """
    if not created_at:
        return None
    try:
        ts = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    except ValueError:
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=UTC)
    return (datetime.now(UTC) - ts).total_seconds()


class _Prepared(NamedTuple):
    """What the shared pre-persist pass decided about one message."""
    content: str
    metadata: dict | None
    bot_id: str | None
    fired: list[str]
    autopilot: bool     # `fired` is the SERVER's pick, not the bot's marker
    skip: bool          # nothing left to say — persist no empty bubble
    # Image jobs this message's `[[pic:…]]` markers earned. Started by the
    # CALLERS, after the message exists: this pass cannot persist a second
    # message of its own. Never mutated in place — and the default is a tuple
    # precisely so the shared class-level default CANNOT be mutated (RUF012).
    pic_specs: Sequence = ()
    # Markers that were found and produced NO job (invalid, over the cap, rate
    # limited). Carried rather than dropped so the caller can leave a visible
    # trace: silence here is indistinguishable from "the model never asked".
    pic_drops: Sequence = ()


async def _thread_owner_can(thread_id: str, permission: Permission | str) -> bool:
    """Does the OWNER of ``thread_id`` hold ``permission``? (NULL owner = the protected
    Admin; an open install: yes; an unknown thread or owner: no.)"""
    if not policy.claimed():
        return True
    with contextlib.suppress(Exception):
        exists, owner = await db.thread_owner_lookup(thread_id)
        if not exists:
            return False
        pid = ownership.effective_owner(owner)
        prof = accounts.get_profile(pid) if pid else None
        if prof is None:
            return False
        return policy.profile_principal(prof).can(permission)
    return False


#: The refusal when a profile type is not allowed the standard image generators.
IMAGE_NOT_ALLOWED = "this profile type may not use the image generators (ask the Owner)"


async def _thread_owner_may_generate(thread_id: str, generator: str) -> bool:
    """May the OWNER of ``thread_id`` use image ``generator`` ("standard" / "civitai") under
    the Settings matrix? (NULL owner = the protected Admin; an open install: yes; an unknown
    thread or owner: no.)"""
    if not policy.claimed():
        return True
    with contextlib.suppress(Exception):
        exists, owner = await db.thread_owner_lookup(thread_id)
        if not exists:
            return False
        pid = ownership.effective_owner(owner)
        prof = accounts.get_profile(pid) if pid else None
        return image_access.allows_profile(prof, generator)
    return False


async def _prepare_persist(
    thread_id: str, role: str, content: str,
    media_url: str | None, metadata: dict | None, created_at: str | None,
    origin: str = "",
) -> _Prepared:
    """Everything that happens to a message BEFORE it is written down.

    The single implementation behind both persist chokepoints
    (:func:`_persist_and_broadcast_message` and
    :func:`_persist_and_stream_message`). It used to be copy-pasted into each,
    and the copy drifted: the streaming path — the one final agent replies
    actually take — never grew the reaction autopilot, the replay-freshness
    window, or a `created_at`, so autopilot simply never saw a live reply.
    One function, so the next rule lands on every path by construction.
    """
    fired: list[str] = []
    pic_specs: list = []
    pic_drops: list = []
    bot_id: str | None = None
    autopilot = False
    # First, so every rule below that keys off `sub` (autopilot, mood face)
    # already sees a notice as the collapsed event it is.
    metadata = _normalize_notice(metadata)
    if role == "assistant":
        bot_id = await _bot_of_thread(thread_id)
        # Resolved on the ORIGINAL content, before the strip below discards the
        # directive itself — see _extract_reply_directive. A bot's own
        # quote/reply then renders through the same metadata shape the user's
        # Reply action writes (reply_to / reply_role / reply_excerpt), so the
        # frontend needs only one quote-block renderer for both.
        #
        # `allow_current` is false for a replay/recovery — the gap sweep and
        # the seq-gap backfill persist an OLD reply days after it was
        # generated, and "current" would then resolve to whatever the thread's
        # newest user message happens to be TODAY, not what the model actually
        # answered. Read here off the caller's raw metadata (before any of the
        # mutations below), same as the `replaying` flag further down.
        reply_target = await _extract_reply_directive(
            thread_id, content,
            allow_current=not bool((metadata or {}).get("followup")
                                   or (metadata or {}).get("recovered")))
        thinking: list[str] = []
        content = _salvage_media_refs(
            openclaw_text.sanitize_assistant_visible_text(
                _strip_reply_directive(_strip_no_reply(content)), thinking))
        metadata = reasoning.with_cut(metadata, thinking)
        if reply_target is not None:
            metadata = dict(metadata or {})
            metadata["reply_to"] = reply_target.id
            metadata["reply_role"] = reply_target.role
            metadata["reply_excerpt"] = _quote_excerpt(reply_target.content)
        # `:react:<id>:` markers are the agent's way to pop a reaction image.
        # Stripped here, at the persist chokepoint, so the marker syntax can
        # never reach a chat bubble on any path.
        #
        # An OLD recovered message strips its markers but must NOT fire them.
        # The gap sweep replays answers a live path missed, sometimes days
        # later — and the first sweep popped two reaction images on every
        # device in the house for conversations that had finished on Friday,
        # permanently spending two one-shot pool images to celebrate old news.
        # Reactions are a live, interruptive, single-use side effect;
        # replaying HISTORY must not have side effects at all.
        #
        # But recovery is not always history: in practice ~40% of live replies
        # arrive via the follower/seq-gap backfill seconds after they were
        # generated, and a blanket suppression ate those fires too (204 in the
        # two weeks before the freshness window existed). A replay inside
        # REACTION_REPLAY_FRESH_S is a live reply that took the scenic route.
        replaying = bool((metadata or {}).get("followup")
                         or (metadata or {}).get("recovered"))
        content, fired = reactions.extract_markers(content, bot_id=bot_id)
        is_system = await db.thread_kind(thread_id) == "system"
        if is_system:
            if fired:
                log.info("reactions suppressed in a system thread (%s): %s",
                         thread_id, fired)
            fired = []
        if replaying and fired and _replay_is_fresh(created_at):
            replaying = False
        if replaying and fired:
            log.info("suppressed %d reaction(s) on a recovered message (%s)",
                     len(fired), thread_id)
            fired = []
        # `[[pic:<prompt>|<caption>]]` is the same idea for a generated
        # picture, and obeys the same replay rule: an old reply keeps its
        # marker stripped but must not occupy a GPU for news that has already
        # been read.
        if "[[pic:" in content.lower() and not await _thread_owner_can(
                thread_id, Permission.USE_IMAGES):
            # 4.0: no pictures in the chat of a profile without
            # use_images (Basic by default) - the marker is dropped, nothing is rendered.
            content = image_jobs.strip_pic_markers(content)
        content, pic_specs, pic_drops = await _pic_specs_from_markers(
            content, bot_id, thread_id, metadata=metadata,
            replaying=replaying and not _replay_is_fresh(created_at), origin=origin)
        metadata = _demote_tool_warning(content, metadata)
        # Autopilot fills the silence AFTER the demote so a collapsed tool
        # warning never earns a picture, and only for LIVE replies — a replay
        # that was too old to fire its own markers must not gain server ones.
        # An image-job placeholder is not a reply — it is a receipt for one
        # that is still rendering. Letting autopilot decorate it would spend a
        # one-shot pool image on "generating an image…", and then the row it
        # decorated gets rewritten into something else entirely.
        # A machine-injected row is not a conversation. Watchdogs, box-smoke,
        # cron reports and runs-deliver all post through /api/inject; on
        # 2026-09-07 six of nine reaction fires decorated exactly those rows.
        # The word guard above catches the ones that read like alerts, but it
        # cannot catch a neutrally-worded machine post, so gate on the ROUTE
        # too: autopilot exists to fill silence in a bot's own conversational
        # replies. (image-CLI deliveries arrive the same way and are excluded
        # by the same rule -- they already carry a picture.)
        if (not fired and not replaying and bot_id
                and not is_system
                and not (metadata or {}).get("sub")
                and (metadata or {}).get("origin") != "inject"
                and (metadata or {}).get("kind") != "image_job"):
            bot = config.get_bot(bot_id)
            if bot is not None and bot.reactions and bot.reaction_autopilot:
                mood = await _reaction_autopilot_mood(thread_id, content)
                if mood:
                    fired = [mood]
                    autopilot = True
                    log.info("reaction autopilot: %r for %s (%s)",
                             mood, bot_id, thread_id)
        # Mood face (feature 22): stamp metadata.mood on the row so the
        # header/message avatar can swap to it for a few seconds — but only
        # when the bot actually has an operator-dropped face for that mood
        # (avatar_pool.has_mood_face), or the row would carry a mood the
        # /mood-face route can never resolve, a 404 baked into the message
        # forever. `fired[0]` is whichever mood this reply ended up with,
        # explicit marker or the autopilot pick above — both are plain mood
        # names for autopilot; an explicit `:react:<id>:` marker that resolved
        # to a specific pool image id rather than a mood name simply will not
        # match any moods/<mood>/ folder here, which is a silent no-op, not a
        # failure (see avatar_pool.has_mood_face's docstring).
        if fired and bot_id:
            try:
                has_face = avatar_pool.has_mood_face(bot_id, fired[0])
            except avatar_pool.PoolError:
                # A malformed bot_id (should not happen for a thread's own
                # resolved bot) must never break persisting the reply itself
                # — worst case here is simply no mood face this turn.
                has_face = False
            if has_face:
                metadata = {**(metadata or {}), "mood": fired[0]}
    elif content:
        # Markers are stripped on EVERY path — /api/inject with role user or
        # system included — but only an assistant's markers fire a reaction or
        # ask for a picture. A human typing either syntax gets it removed and
        # nothing else happens.
        if ":react:" in content.lower():
            content, _ = reactions.extract_markers(content)
        if "[[pic:" in content.lower():
            content = image_jobs.strip_pic_markers(content)
    if content and "[[media:" in content:
        # Ingesting can copy up to 500MB off disk — never on the event loop
        # (this helper sits on the persist/WS hot path for every message).
        content = await asyncio.to_thread(_ingest_content_media, content)
    # Nothing left to say (an all-marker message) — persist no empty bubble.
    # Deliberately role-agnostic: the guard used to apply to assistants only,
    # so `POST /api/inject` with a user/system body of just `:react:random:`
    # dropped a blank bubble into the thread.
    skip = not (content or "").strip() and not media_url and not reasoning.only(metadata)
    return _Prepared(content, metadata, bot_id, fired, autopilot, skip,
                     pic_specs, pic_drops)


# --------------------------------------------------------------------------- #
# Provisional bubbles (live gateway deltas)
#
# While a turn is running the client shows the model's words under a
# PROVISIONAL id — `run:<runId>` — because no database row exists yet. When the
# row lands, the frame that announces it must tell the client which
# provisional bubble it replaces, or the client is left with two: the one it
# streamed and the one that arrived.
#
# The registry is keyed by thread rather than by run because the persist
# chokepoints know a thread, not a run. One open bubble per thread is also the
# truth of the product: a thread's turns are serialised by its own lock.
# --------------------------------------------------------------------------- #

_provisional_runs: dict[str, str] = {}


def _open_provisional(thread_id: str, provisional_id: str) -> None:
    _provisional_runs[thread_id] = provisional_id


def _close_provisional(thread_id: str, provisional_id: str) -> bool:
    """Claim a thread's open bubble. False when it was already claimed.

    Both the persist chokepoint and the router's settle timer race to retire
    the same bubble; whichever gets here first owns it, and the loser must send
    nothing — a second `stream_done` for a bubble that already has its message
    would blank it out.
    """
    if _provisional_runs.get(thread_id) != provisional_id:
        return False
    _provisional_runs.pop(thread_id, None)
    return True


def _take_provisional(thread_id: str) -> str | None:
    return _provisional_runs.pop(thread_id, None)


def _provisional_open(thread_id: str, provisional_id: str) -> bool:
    """True while this bubble is still the thread's live one (unclaimed)."""
    return _provisional_runs.get(thread_id) == provisional_id


# The tail of a cumulative delta that may still be growing into a directive or
# a marker. `[[med` is not `[[media:…]]` yet, so no strip pattern matches it —
# and sending it would put the beginning of an absolute path on screen a
# fraction of a second before the strip catches up.
_DELTA_PARTIAL_RE = re.compile(
    r"(\[\[[^\]]*|:(?:r|re|rea|reac|react|react:[a-z0-9_-]*))$", re.I)


def _sanitize_delta(text: str) -> str:
    """What a live delta may show, by exactly the persist chokepoint's rules.

    Delta text is raw model output. It still carries `[[media:/abs/path]]`,
    `[[doc:…]]`, `[[pic:…]]`, `:react:…:` and the gateway's internal-context
    scaffolding — every one of which the persisted copy has stripped since
    long before streaming existed. No device may see an absolute path or an
    internal marker in a provisional bubble that the finished message would not
    have shown it.

    Applied to the CUMULATIVE text, never to a chunk: a directive split across
    two deltas is whole here, and a directive that is only half-written yet is
    held back until it completes.
    """
    if not text:
        return ""
    clean = openclaw_text.sanitize_assistant_visible_text(
        _strip_reply_directive_anywhere(
            _strip_reply_directive(_strip_no_reply(text))))
    clean = reactions.strip_markers(clean)
    clean = image_jobs.strip_pic_markers(clean)
    clean = _MEDIA_DIRECTIVE_RE.sub("", clean)
    clean = _DOC_REF_RE.sub("", clean)
    return _DELTA_PARTIAL_RE.sub("", clean)


async def _persist_and_broadcast_message(
    thread_id: str, role: str, content: str,
    media_url: str | None = None, metadata: dict | None = None,
    source_id: str | None = None, created_at: str | None = None,
    provisional: str | bool | None = None, origin: str = "",
) -> MessageOut:
    prep = await _prepare_persist(thread_id, role, content, media_url,
                                  metadata, created_at, origin=origin)
    content, metadata, bot_id, fired = (prep.content, prep.metadata,
                                        prep.bot_id, prep.fired)
    if prep.skip:
        # The reactions and pictures it asked for still happen — an all-marker
        # message is a request with no prose, not a message to discard.
        if fired:
            await _fire_marker_reactions(
                fired, thread_id, bot_id or await _bot_of_thread(thread_id),
                autopilot=prep.autopilot)
        if prep.pic_specs or prep.pic_drops:
            await _start_pic_jobs(prep.pic_specs, thread_id,
                                  bot_id or await _bot_of_thread(thread_id),
                                  drops=prep.pic_drops)
        return _unpersisted_message(thread_id, role)
    msg = await db.add_message(thread_id, role, content, media_url=media_url,
                               metadata=metadata, source_id=source_id,
                               created_at=created_at)
    bot_id = await _bot_of_thread(thread_id)   # lets the redactor scope the frame
    await manager.broadcast(_landing_frame(thread_id, bot_id, msg,
                                           provisional=provisional))
    if fired:
        await _fire_marker_reactions(fired, thread_id, bot_id,
                                     autopilot=prep.autopilot)
    if prep.pic_specs or prep.pic_drops:
        await _start_pic_jobs(prep.pic_specs, thread_id, bot_id,
                              drops=prep.pic_drops)
    return msg


def _landing_frame(thread_id: str, bot_id: str | None,
                   msg: MessageOut, *,
                   provisional: str | bool | None = None) -> dict:
    """The frame that announces a newly persisted row.

    Normally `message`. When this thread has a provisional bubble open — the
    client has been watching these very words stream in under `run:<id>` — it
    is a `stream_done` naming that bubble instead, so the row REPLACES what is
    on screen rather than landing underneath it as a second copy.

    `provisional` says which delivery may claim the bubble:

    * ``None`` (the default, and what every gateway/CLI path passes) — any
      non-sub assistant row may claim the thread's open bubble. Those paths
      deliver the turn's reply under the thread's turn lock, so the row that
      lands IS the reply that was streaming.
    * a bubble id — only that bubble may be claimed. A turn that opened its
      own bubble passes it, so a row landing for some other reason cannot be
      mistaken for it.
    * ``False`` — never claim. A BACKGROUND delivery (an advisor's research
      report arriving half an hour later) is not serialised with the turn
      that is streaming right now; letting it claim would swap the live,
      half-written answer for the report and drop the real answer underneath.
    """
    # A sub row (tool chatter, a reaction-fire notice) that lands while the
    # reply is still streaming is NOT the reply — claiming the bubble for it
    # would swap the half-painted answer for a collapsed "working" line and
    # then drop the real answer underneath as a second row.
    meta = msg.metadata if isinstance(getattr(msg, "metadata", None), dict) else {}
    if meta.get("sub") or msg.role != "assistant" or provisional is False:
        prov = None
    elif isinstance(provisional, str):
        prov = provisional if _close_provisional(thread_id, provisional) else None
    else:
        prov = _take_provisional(thread_id)
    if prov is None:
        return {"type": "message", "thread_id": thread_id, "bot_id": bot_id,
                "message": msg.model_dump()}
    return {"type": "stream_done", "thread_id": thread_id, "bot_id": bot_id,
            "message_id": msg.id, "message": msg.model_dump(),
            "provisional_id": prov}


def _unpersisted_message(thread_id: str, role: str) -> MessageOut:
    """Placeholder for a message deliberately not written to the DB (an
    all-marker reply). Keeps the MessageOut contract of the persist helpers
    without dropping an empty bubble into the chat."""
    return MessageOut(id=new_id(), thread_id=thread_id, role=role,
                      content="", created_at=now_iso(), metadata=None)


# Simulated streaming: message is written to DB atomically, then delivered
# word-by-word over WS. Total delivery time ≈ 2.5s regardless of length.
_STREAM_MIN_CHARS = 180    # below this, deliver as regular message
_STREAM_CHUNK_CHARS = 40   # chars per chunk (adjusted up for long text)
_STREAM_DELAY_S = 0.030    # 30 ms between chunks → ~2.5 s for long text
_STREAM_MAX_CHUNKS = 83    # cap so very long text doesn't stream forever


async def _persist_and_stream_message(
    thread_id: str, role: str, content: str,
    media_url: str | None = None, metadata: dict | None = None,
    source_id: str | None = None, created_at: str | None = None,
    provisional: str | bool | None = None, origin: str = "",
) -> MessageOut:
    """Persist the message, then stream its text to clients.

    Short or non-assistant messages fall back to a regular broadcast.
    Media-only messages (empty content + media_url) are also broadcast normally.

    The pre-persist pass is :func:`_prepare_persist` — the SAME one the
    broadcast chokepoint uses. It is shared rather than repeated because the
    copy that used to live here silently drifted (no autopilot, no replay
    freshness, no `created_at`).
    """
    prep = await _prepare_persist(thread_id, role, content, media_url,
                                  metadata, created_at, origin=origin)
    content, metadata, bot_id, fired = (prep.content, prep.metadata,
                                        prep.bot_id, prep.fired)
    if prep.skip:
        if fired:
            await _fire_marker_reactions(
                fired, thread_id, bot_id or await _bot_of_thread(thread_id),
                autopilot=prep.autopilot)
        if prep.pic_specs or prep.pic_drops:
            await _start_pic_jobs(prep.pic_specs, thread_id,
                                  bot_id or await _bot_of_thread(thread_id),
                                  drops=prep.pic_drops)
        return _unpersisted_message(thread_id, role)
    msg = await db.add_message(thread_id, role, content, media_url=media_url,
                               metadata=metadata, source_id=source_id,
                               created_at=created_at)
    bot_id = await _bot_of_thread(thread_id)   # lets the scoper attribute frames

    is_sub = bool(metadata and metadata.get("sub"))
    # THE REAL STREAM WINS. When the gateway's live deltas already painted this
    # reply word by word, replaying it a second time from the finished text
    # would rewind the bubble and type it out again. `_landing_frame` closes
    # the provisional bubble with the persisted row and the simulation is
    # skipped — one animation per reply, whichever road it came down.
    if (role != "assistant" or is_sub or len(content) < _STREAM_MIN_CHARS
            or thread_id in _provisional_runs):
        await manager.broadcast(_landing_frame(thread_id, bot_id, msg,
                                               provisional=provisional))
        if fired:
            await _fire_marker_reactions(fired, thread_id, bot_id,
                                         autopilot=prep.autopilot)
        if prep.pic_specs or prep.pic_drops:
            await _start_pic_jobs(prep.pic_specs, thread_id, bot_id,
                                  drops=prep.pic_drops)
        return msg

    # Adaptive chunk size so total stream time converges to ~2.5 s.
    chunk_chars = max(_STREAM_CHUNK_CHARS, len(content) // _STREAM_MAX_CHUNKS)

    await manager.broadcast({
        "type": "stream_start", "thread_id": thread_id, "bot_id": bot_id,
        "message_id": msg.id,
    })
    for i in range(0, len(content), chunk_chars):
        await manager.broadcast({
            "type": "stream_chunk", "thread_id": thread_id, "bot_id": bot_id,
            "message_id": msg.id, "text": content[i: i + chunk_chars],
        })
        await asyncio.sleep(_STREAM_DELAY_S)

    await manager.broadcast({
        "type": "stream_done", "thread_id": thread_id, "bot_id": bot_id,
        "message_id": msg.id, "message": msg.model_dump(),
    })
    if fired:
        await _fire_marker_reactions(fired, thread_id, bot_id,
                                     autopilot=prep.autopilot)
    if prep.pic_specs or prep.pic_drops:
        await _start_pic_jobs(prep.pic_specs, thread_id, bot_id,
                              drops=prep.pic_drops)
    return msg


# --------------------------------------------------------------------------- #
# Reaction images (ephemeral overlay pack)
# --------------------------------------------------------------------------- #


async def fire_reaction(
    key: str, *, actor: str, actor_kind: str = "user",
    thread_id: str | None = None, bot_id: str | None = None,
    duration_ms: int | None = None, caption: str | None = None,
    trace: bool = True,
) -> dict:
    """Resolve, rate-limit and broadcast one reaction overlay.

    The single chokepoint for every trigger path — the composer picker, the
    inbound API, the CLI, and `:react:<id>:` markers inside an agent reply — so
    the enabled flag and the rate limits are enforced once.
    Raises :class:`reactions.ReactionError` (which carries an HTTP status).

    The reaction itself lives in the chat: when ``trace`` is set and the
    reaction is aimed at a thread, a one-line system message is persisted FIRST
    (so the event can carry its ``trace_id`` and the UI can expand that row
    into the picture). The event is then broadcast; every connected device
    shows the image embedded in the thread and it collapses back to the trace
    line after its duration. Only an untargeted, app-wide pop (no ``thread_id``)
    is a pure broadcast overlay with nothing written down.
    """
    if thread_id and await db.thread_kind(thread_id) == "system":
        log.info("reaction %r refused: system thread %s", key, thread_id)
        raise reactions.ReactionError("Reactions are off in system threads", 409)
    pack = reactions.load()
    if not pack.settings.enabled:
        raise reactions.ReactionError("Reactions are switched off", 403)

    if thread_id and not bot_id:
        bot_id = await _bot_of_thread(thread_id)
    # Per-bot capability. Reactions are a character trait, not an ambient
    # feature: a reaction aimed at a bot's conversation requires that bot to
    # have them switched on (Bot Manager → Reactions; no shipped bot has them
    # on). The bot also decides WHICH pool the draw comes from, below.
    if bot_id is not None:
        bot = config.get_bot(bot_id)
        if bot is None or not bot.reactions:
            raise reactions.ReactionError(
                f"Reactions aren't enabled for {bot.name if bot else bot_id}", 403)
    elif actor_kind == "agent":
        # An UNTARGETED agent fire must still name a reaction-enabled bot:
        # `actor` is a free-form caller field and the overlay renders it
        # verbatim, so without this check an app-wide pop could put a
        # reactions-off bot's name on every screen in the house (byline
        # spoofing). Genuinely anonymous pops belong to actor_kind "user".
        wanted = actor.strip().lower()
        claimed = next((b for b in config.load_bots()
                        if b.id.lower() == wanted or b.name.strip().lower() == wanted),
                       None)
        if claimed is None or not claimed.reactions:
            raise reactions.ReactionError(
                f"Reactions aren't enabled for {actor or 'this bot'}", 403)

    r = reactions.get(key, bot_id=bot_id)
    if r is None:
        # A dry pool is the common case here, and "no such reaction: random"
        # would be a baffling thing to read in a log.
        if key in reactions.DRAW_KEYS:
            raise reactions.ReactionError(
                "No fresh reaction images on hand right now", 503)
        raise reactions.ReactionError(f"No such reaction: {key}", 404)
    # Prove the image is actually there before every screen in the house is told
    # to display it (a hand-deleted blob would otherwise pop an empty card).
    reactions.image_path(r)

    # Keyed case- and space-blind: "Atlas" and "atlas" are one actor and
    # share one slot (they pass the claim check above as the same bot).
    slot = f"{actor_kind}:{actor.strip().lower()}"
    err = reactions.limiter.check(slot, pack.settings)
    if err:
        raise reactions.ReactionError(err, 429)

    # One-shot: retire a pool image BEFORE the broadcast, so two clients racing
    # the same draw can never both fire it. Once consumed the id stops
    # resolving, and the picture is never seen again.
    from_pool = r.source == "pool"
    if from_pool and not reactions.pool_consume(r.id, bot_id=bot_id):
        # The limiter already recorded this fire; the actor lost a race they
        # weren't at fault for, so give the slot back.
        reactions.limiter.refund(slot)
        raise reactions.ReactionError("That image was just used — try again", 409)

    # The trace is persisted BEFORE the broadcast: it is the chat's copy of the
    # reaction (the row the image embeds in and collapses back to), and the
    # event carries its id so clients can expand exactly that row. A failure
    # here must not take the reaction down with it — log and carry on.
    trace_id: str | None = None
    if trace and thread_id:
        try:
            tmsg = await _persist_and_broadcast_message(
                thread_id, "system", f"⚡ {actor} reacted · {r.name}",
                metadata={"kind": "reaction", "reaction_id": r.id,
                          "reaction_name": r.name,
                          "actor": actor, "actor_kind": actor_kind,
                          # Fired pool images are kept in spent/ for good, so
                          # every trace can pop its picture back up on click.
                          # (Old rows stamped False predate that retention —
                          # their blobs are already gone; the UI honours it.)
                          "replayable": True},
            )
            trace_id = tmsg.id
        except Exception as e:                     # pragma: no cover
            log.warning("could not persist reaction trace for %r: %s", r.id, e)

    event = {
        "type": "reaction",
        "event_id": uuid.uuid4().hex,
        "reaction_id": r.id,
        "name": r.name,
        "image_url": reactions.image_url(r.id, r.file.rsplit("/", 1)[-1]),
        "duration_ms": pack.settings.clamp_duration(duration_ms or r.duration_ms),
        "actor": actor,
        "actor_kind": actor_kind,
        "caption": (caption or "").strip()[:120],
        "thread_id": thread_id,
        "bot_id": bot_id,
        "trace_id": trace_id,
        "pool": from_pool,
        "created_at": datetime.now().isoformat(timespec="seconds"),
    }
    await manager.broadcast(event)

    if from_pool:
        # Firing just took one off the shelf — check whether that dropped us
        # under the low-water mark and, if so, start refilling now rather than
        # waiting for the next sweep.
        _nudge_reaction_pool()

    return event


async def _fire_marker_reactions(ids: list[str], thread_id: str, bot_id: str | None,
                                 *, autopilot: bool = False) -> None:
    """Fire the `:react:<id>:` markers an agent embedded in its reply.

    The reaction lands in the chat right after the reply — the trace row is
    what the image embeds into and collapses back to — so it leaves a trace.
    A refusal (rate limit, missing blob) is still swallowed — a bot's flourish
    must never fail its actual message — but no longer INVISIBLE: each one
    leaves a collapsed sub row in the thread and a /api/health counter tick.
    A success and a failure used to look identical from the chat, which is how
    two weeks of refused fires read as "reactions stopped working" with
    nothing to debug.

    ``autopilot`` marks the SERVER's own pick (see _reaction_autopilot_mood),
    which gets the opposite treatment: it falls back to a mood that exists and
    otherwise says nothing at all. See :func:`_fire_autopilot_reaction`.
    """
    bot = config.get_bot(bot_id) if bot_id else None
    actor = bot.name if bot else "Assistant"
    if autopilot:
        for rid in ids:
            await _fire_autopilot_reaction(rid, thread_id, bot_id, actor)
        return
    # One reaction per message. A second marker fired straight after the
    # first is always refused by our own 2 s cooldown, and that refusal used
    # to leave a "⚠️ didn't fire" row in the thread (the morning brief did it
    # six days out of seven). So once one lands, the rest are skipped and
    # logged. A marker that is refused BEFORE anything lands still reports,
    # and the next one gets its turn.
    landed: str | None = None
    for rid in ids:
        if landed is not None:
            log.info("reaction %r from %s skipped: %r already fired for this "
                     "message (one per message)", rid, actor, landed)
            continue
        try:
            await fire_reaction(rid, actor=actor, actor_kind="agent",
                                thread_id=thread_id, bot_id=bot_id)
            landed = rid
        except reactions.ReactionError as e:
            log.info("reaction %r from %s not fired: %s", rid, actor, e.message)
            reactions.note_fire_failure(rid, e.message, actor=actor)
            await _note_reaction_refusal(thread_id, rid, e.message)
        except Exception:
            log.exception("failed to fire reaction %r", rid)
            reactions.note_fire_failure(rid, "internal error", actor=actor)
            await _note_reaction_refusal(thread_id, rid, "internal error")


_AUTOPILOT_FALLBACK_MOODS = ("thinking", "random")


async def _fire_autopilot_reaction(mood: str, thread_id: str,
                                   bot_id: str | None, actor: str) -> None:
    """Fire the server's OWN reaction pick — quietly, or not at all.

    Autopilot chooses a mood heuristically (`morning` / `task_complete` /
    `thinking`), but a pool only holds the moods someone actually generated —
    a stock install seeds `thinking` alone. Firing the chosen name blindly
    therefore 404'd on most replies and, worse, left a visible
    "⚠️ Reaction 'task_complete' didn't fire" row under EVERY one of them:
    the server's own misfire spamming the family's chat.

    So autopilot degrades instead: try the mood, then `thinking`, then a
    `random` draw, skipping any candidate that does not resolve, and if none
    does, say nothing. A refusal is a log line and a health counter, never a
    chat row — the visible-refusal behaviour is for a BOT's explicit marker,
    where the agent asked for something specific and deserves to be told.
    """
    for cand in dict.fromkeys((mood, *_AUTOPILOT_FALLBACK_MOODS)):
        try:
            if reactions.get(cand, bot_id=bot_id) is None:
                continue               # nothing on the shelf under that name
        except Exception:
            log.exception("autopilot could not probe reaction %r", cand)
            continue
        try:
            await fire_reaction(cand, actor=actor, actor_kind="agent",
                                thread_id=thread_id, bot_id=bot_id)
            return
        except reactions.ReactionError as e:
            log.info("autopilot reaction %r not fired: %s", cand, e.message)
            reactions.note_fire_failure(cand, e.message, actor=actor)
        except Exception:
            log.exception("autopilot failed to fire reaction %r", cand)
            return
    # Exhausted: none of the candidates resolved for this bot. A log line alone
    # made an autopilot that never fires indistinguishable from one that is
    # simply keeping quiet on purpose, so it also ticks the health counter that
    # /api/health already reports as `reaction_fire_failures_24h`. Still no chat
    # row — a server-chosen mood missing is not the family's problem.
    log.info("reaction autopilot: no usable mood for %s (%s)", bot_id, thread_id)
    reactions.note_fire_failure(mood, "autopilot: no usable mood", actor=actor)


async def _note_reaction_refusal(thread_id: str, rid: str, reason: str) -> None:
    """A collapsed sub row marking a reaction that did not fire.

    Sub rows render as collapsed working-output — quiet enough for the family
    view, visible enough that the agent's next transcript read (and the owner)
    can see WHY the picture never appeared. Best effort: a failure to note a
    failure must not cascade.
    """
    with contextlib.suppress(Exception):
        await _persist_and_broadcast_message(
            thread_id, "assistant",
            f"⚠️ Reaction '{rid}' didn't fire: {reason}",
            metadata={"sub": True})


# --------------------------------------------------------------------------- #
# Image jobs — a placeholder now, the picture when it lands
#
# The agent's whole involvement is one POST. Everything below is deterministic:
# write a real message saying a picture is coming, enqueue the render, poll it,
# fetch it, prove it is an image, ingest it through the same path every other
# picture takes, and rewrite that message. On any failure — a refusal from the
# rig, a corrupt file, ten minutes gone — the same message becomes a visible
# ⚠️ line instead. There is no branch that leaves it saying "pending".
#
# See app/image_jobs.py for the rig client and the rules; this half owns the
# message, the broadcast and the per-owner frame scoping.
# --------------------------------------------------------------------------- #

#: How often the worker sweeps open jobs.
_IMAGE_JOB_TICK_S = 5.0
#: How many rig calls one sweep may have in flight. Matches the rig rule of
#: thumb ("keep parallel calls ≤ 2–3") and, more to the point, stops N jobs
#: against a down rig from costing N connect timeouts in series.
_IMAGE_JOB_CONCURRENCY = 3

#: How many renders may be OUTSTANDING on the image server at once, across
#: every bot and thread. The server is one serial ComfyUI: one rendering plus a
#: short queue behind it is the most that can finish inside a job's deadline,
#: and anything past that is just building a backlog that will time out. This
#: is a QUEUE, not a limit -- a held job keeps its placeholder and goes on the
#: next tick.
MAX_OPEN_RENDERS = 4
#: Set by anything that just changed what the worker should look at (a new
#: job, a rig callback) so the sweep runs NOW instead of at the next tick —
#: the tick was the only DisPatch-side latency on the whole path.
_image_job_wake: asyncio.Event | None = None
#: Jobs currently being advanced. A rig callback and the sweep can both hold
#: the same row at once; whichever is second must wait for the first, or the
#: job is enqueued twice / delivered twice.
_image_jobs_in_flight: set[str] = set()


def _wake_image_jobs() -> None:
    global _image_job_wake
    if _image_job_wake is None:
        _image_job_wake = asyncio.Event()
    _image_job_wake.set()


def _image_jobs_configured() -> bool:
    """Is the feature switched on AND pointed at a server?

    Both halves matter: `DISPATCH_IMAGE_JOBS=1` on a box with no endpoint would
    otherwise advertise a route that can only ever fail, and "auto" already
    keys off the endpoint being set.
    """
    if SETTINGS.image_jobs_enabled and SETTINGS.image_server_url:
        return True
    # 2.3.7: an API image provider (Settings -> AI models -> Image generation)
    # switches the feature on too, unless DISPATCH_IMAGE_JOBS says off.
    return (_image_jobs_flag_allows() and image_providers.api_selected())


# Direct-API bots with pictures on learn the `[[pic:…]]` marker only when
# something can draw it (advisor.PICTURE_RULES).
advisor.pictures_available = lambda: _image_jobs_configured()

#: The drop reason a marker gets on an install with no image generator.
NO_IMAGE_GENERATOR = ("needs an image generator — Settings → AI & Connections → "
                      "Image generation")


def _image_jobs_flag_allows() -> bool:
    f = (SETTINGS.image_jobs_flag or "").strip().lower()
    return f not in ("0", "false", "no", "off", "")


def _warn_image_server_unset() -> None:
    """One boot WARNING when bots ask for pictures but nothing can draw them.

    Jobs are on (the flag is true or auto), at least one bot has `image_jobs`,
    and neither an image server URL nor an API image provider is set: without
    this line a missed environment variable only shows up as "no pictures".
    """
    try:
        if SETTINGS.image_server_url or not _image_jobs_flag_allows():
            return
        if image_providers.api_selected():
            return
        names = [b.id for b in config.load_bots() if b.image_jobs]
    except Exception:
        log.debug("image server check skipped", exc_info=True)
        return
    if names:
        log.warning("image jobs are enabled for %d bot(s) (%s) but no image "
                    "server is set: set DISPATCH_IMAGE_SERVER_URL to the "
                    "server's MCP endpoint, or pick an API image provider in "
                    "Settings", len(names), ", ".join(sorted(names)[:5]))


def _image_server_configured() -> bool:
    return bool(SETTINGS.image_jobs_enabled and SETTINGS.image_server_url)


def _choose_image_backend(workflow: str) -> str:
    """"server", "api" or "" for a NEW job (image_providers.choose_backend)."""
    backend = image_providers.choose_backend(
        workflow, server=_image_server_configured())
    if backend == "api" and not _image_jobs_flag_allows():
        return ""
    return backend


def _image_backend(spec: image_jobs.ImageSpec):
    """The client a job's calls go to: the API backend for an `api` job, the
    one MCP rig client for everything else (every row written before 2.3.7)."""
    if spec.backend == "api":
        return image_providers.backend
    return _image_server()


_image_server_client: image_jobs.ImageServer | None = None


def _image_server() -> image_jobs.ImageServer:
    """The ONE rig client. Its MCP session and its unreachable-breaker are
    only worth anything if every job in the sweep shares them."""
    global _image_server_client
    c = _image_server_client
    if (c is None or c.url != SETTINGS.image_server_url
            or c.files_url != (SETTINGS.image_server_files_url or c.files_url)):
        c = image_jobs.ImageServer(SETTINGS.image_server_url,
                                 files_url=SETTINGS.image_server_files_url,
                                 client_name="dispatch")
        _image_server_client = c
    return c


def _image_job_waiting_text(spec: image_jobs.ImageSpec, why: str,
                            kind: str = "unreachable") -> str:
    """The pending line while the render cannot start: still pending, but
    honest about WHY. Same shape as the pending text so the card is unchanged.

    Three different waits, three different sentences, because they are three
    different things to a reader: the rig is down, the rig is BOOKED by
    somebody else, or our own renders are queued behind each other. "Waiting
    for the image server (gpu_leased)" would technically be true and would tell a
    human nothing they could act on.
    """
    what = spec.caption or spec.prompt
    tail = f" — {what[:80]}" if what else ""
    if kind == "reserved":
        return (f"🖼️ The image server is reserved by {why} — waiting for it to "
                f"free up…{tail}")
    if kind == "quota":
        return f"🖼️ Waiting for a free slot on the image server…{tail}"
    return f"🖼️ Waiting for the image server ({why})…{tail}"


#: A short human phrase per coded refusal, for the pending line. Without one,
#: the placeholder took the rig's own sentence and normalised it to the text
#: after its last colon — which on a live staging run produced
#: "🖼️ Waiting for the image server (llama-server.exe)…", a process name on a
#: Windows box, in a family chat, as the explanation for a missing picture.
_WAITING_WORDS = {
    "insufficient_vram": "the GPUs are busy",
    "backend_unavailable": "the renderer is starting up",
    "captioner_unavailable": "the captioner is busy",
}


def _waiting_words(e: image_jobs.ImageJobError) -> str:
    return _WAITING_WORDS.get(e.code) or e.message


def _image_job_reserved_text(reservation: str) -> str:
    """The ending for a booking we are not going to sit through.

    A benchmark holds every card for hours; the deadline would run out first
    and the reader would get a ⚠️ that blamed the render. This says what
    actually happened, and that the answer is to ask again later.

    Built from the holder and the kind, NOT from the rig's own sentence: that
    sentence is free prose and has been seen to name the rig's internal
    ComfyUI URL, and this line lands in a family thread. The rig's wording
    goes to the journal.
    """
    return (f"🗓️ The image server is reserved by {reservation or 'another job'} "
            f"— no picture this time; ask again once it is free.")


def _image_job_backend_shape_text() -> str:
    """The ending for a workflow the rig's renderer is not set up to run.

    `[multi_gpu_required]`: the workflow's graph splits its work across more
    GPUs than the rig's ComfyUI was given. Two reasons this gets its own
    sentence rather than the generic `⚠️ image failed: <reason>`:

    First, the rig's own sentence is rig-admin prose — it names the workflow,
    the card counts, `gpu_multi_mode` and a `comfy_control(action="repin", …)`
    call. That is an instruction for whoever administers the rig, and this line
    lands in a family thread where nobody can act on it. Same reasoning as
    `_image_job_reserved_text`: build the sentence from what we know, and let
    the rig's wording go to the journal.

    Second, the code READS like `insufficient_vram` — and a reader who has seen
    that one learns "ask for something simpler", which is exactly wrong here.
    The picture was not too big; the renderer is set up for one card and this
    workflow wants more. So the sentence must not invite a smaller retry.

    It does move the health counter (unlike a booked rig): a renderer pinned to
    the wrong shape is a setup problem somebody should see, not contention that
    clears on its own.
    """
    return ("⚠️ That picture needs the image server set up differently than it is "
            "right now, so it could not be made. Nothing you can change on "
            "this end — worth flagging to whoever looks after the image server.")


def _image_job_pending_text(spec: image_jobs.ImageSpec) -> str:
    """What the thread says while the render is in flight.

    Deliberately readable on its own: this exact string is what a No-Image-Mode
    device renders (it gets no card), and it is what
    lands in the thread list preview. "Generating an image…" with nothing else
    is a worse trace than one that says what of."""
    what = spec.caption or spec.prompt
    tail = f" — {what[:80]}" if what else ""
    return f"🖼️ Generating an image…{tail}"


def _image_job_failed_text(reason: str) -> str:
    return f"⚠️ image failed: {reason}"


def _image_job_cancelled_text(reason: str = "") -> str:
    """A withdrawn render is not a failure, and must not read as one.

    It happens when the deadline is up, when the thread was deleted under the
    job, or when somebody pressed Interrupt on the rig — three things a reader
    would rather see named than see dressed up as the GPU letting them down.
    """
    tail = f" — {reason}" if reason else ""
    return f"✋ The image was cancelled on the rig.{tail}"


def _image_job_superseded_text() -> str:
    """The quiet ending for a placeholder a newer request overtook.

    Not a failure, not a withdrawal somebody chose against their will, and
    emphatically not a refusal: in a fast exchange the scene simply changed
    before the rig ever picked the old one up, so the picture that was coming
    is not the picture anybody still wants. No warning glyph, and — the whole
    point — no NEW row in the thread: coalescing a stale request onto the
    newest one is normal operation, and dressing it up as an error would train
    a reader to worry about something that worked exactly as intended.
    """
    return "🖼️ (superseded by a newer picture)"


def _compose_pic_prompt(bot, scene: str, caption: str) -> tuple[str, str]:
    """The rig-bound prompt and the chat-visible caption for one `[[pic:…]]`.

    A bot with `image_identity_source` writes the SCENE ONLY — the caller
    passes exactly what was inside the marker, e.g. "reading by the window,
    morning light" — and this prepends the bot's canonical identity block (see
    `image_jobs.identity_prompt`) so the render still looks like the character
    without the bot ever having to restate its own appearance.

    The identity block does NOT reach the visible "generating…" line. Without
    a caption of its own that line falls back to `spec.prompt` (see
    `_image_job_pending_text`), and an unabridged canonical-identity paragraph
    landing in a family chat bubble would be exactly the leak this feature
    must not create — so a bot that left the caption blank gets the SCENE as
    its caption instead, never the composed prompt.

    A bot with no `image_identity_source` gets `(scene, caption)` back
    unchanged — this is the byte-identical-behaviour guarantee for every bot
    that has not opted in.
    """
    if not bot.image_identity_source:
        return scene, caption
    identity = image_jobs.identity_prompt(bot.image_identity_source)
    room = max(image_jobs.MAX_PROMPT_CHARS - len(identity) - 2, 0)
    trimmed_scene = scene[:room]
    full_prompt = f"{identity}, {trimmed_scene}" if trimmed_scene else identity
    display_caption = caption or scene[:image_jobs.MAX_CAPTION_CHARS]
    return full_prompt, display_caption


#: The MESSAGE's displayed status for a superseded job — deliberately NOT
#: `image_jobs.CANCELLED` (see `_fail_image_job`'s `visible_status`/`sub`):
#: the DB row still ends CANCELLED for every bookkeeping purpose, but
#: `imagejobs.js` renders any recognised non-pending status as a failure card,
#: and a supersede is normal operation, not a failure.
_IMAGE_JOB_SUPERSEDED_STATUS = "superseded"


async def _supersede_stale_pic_jobs(bot_id: str, thread_id: str) -> int:
    """Quietly end this bot's not-yet-actually-rendering jobs in this thread.
    Returns how many were ended.

    Called before a NEW `[[pic:…]]`/`/api/image-jobs` request is admitted, so
    a fast exchange (the roleplay case this exists for) coalesces onto the
    newest scene instead of piling up stale placeholders or hitting the rate
    limiter's hard, final refusal.

    "Unstarted" is NOT the same as "still QUEUED in our own db". `enqueue()`
    answers in about a second and a submit wakes the sweep immediately
    (`_wake_image_jobs`), so a row spends only ~1s locally QUEUED before
    becoming RUNNING — on a shared, serial renderer the real backlog is
    RUNNING rows the RIG itself has not started yet. `_job_unstarted_on_rig`
    is what tells those apart from a job actually generating: only a job that
    is either still QUEUED here, or RUNNING but not yet rendering on the rig,
    is fair game. One the rig IS rendering has already spent GPU minutes, and
    cancelling it would waste them — it is asked to withdraw via
    `_cancel_on_rig` when it was handed to the rig at all, but the local
    ending happens either way (that call is best-effort by contract; see
    `_cancel_on_rig`'s own docstring, and this module's report for what could
    and could not be verified against the live rig from here).

    "Silent" per the design: this ends the job through the same terminal path
    every other ending uses (so the placeholder is always rewritten, never
    left to just stop changing), but with a distinct visible status and no
    new row anywhere — see `_fail_image_job`'s `visible_status`/`sub`.
    Superseding a stale request is normal operation, not an error, and must
    not read as one.
    """
    jobs = await db.open_image_jobs_for_thread(thread_id)
    superseded = 0
    for job in jobs:
        if (job.get("bot_id") or "").lower() != bot_id.lower():
            continue
        if job["state"] == image_jobs.QUEUED:
            pass
        elif job["state"] == image_jobs.RUNNING and _job_unstarted_on_rig(job):
            await _cancel_on_rig(job, "superseded by a newer request")
        else:
            continue
        await _fail_image_job(
            job, "superseded by a newer request",
            state=image_jobs.CANCELLED,
            text=_image_job_superseded_text(), counts=False,
            visible_status=_IMAGE_JOB_SUPERSEDED_STATUS, sub=True)
        superseded += 1
    return superseded


def _image_job_meta(job_id: str, status: str, spec: image_jobs.ImageSpec,
                    *, error: str = "", progress: dict | None = None,
                    seed: int | None = None) -> dict:
    meta = {"kind": _IMAGE_JOB_KIND, "job_id": job_id, "status": status,
            "prompt": spec.prompt[:2000], "caption": spec.caption}
    if spec.workflow:
        meta["workflow"] = spec.workflow
    if error:
        meta["error"] = error
    if progress:
        meta["progress"] = progress
    if seed is not None:
        # Not in the visible text: it is machinery for "again, but…", and a
        # ten-digit number in a chat bubble is noise to everyone else.
        meta["seed"] = seed
    return meta


def _image_job_callback_url(job_id: str) -> str:
    """Where the rig should POST when this job finishes, or "" for no callback.

    Empty unless an operator has said what DisPatch's address looks like from
    the rig — it cannot be derived here, and a guessed one would either fail
    silently or point the rig at something that is not us.
    """
    base = SETTINGS.callback_base
    return f"{base}/api/image-jobs/{job_id}/callback" if base else ""


async def _start_image_job(thread_id: str, bot, spec: image_jobs.ImageSpec
                           ) -> tuple[str, str] | None:
    """Placeholder message + job row for one accepted request.

    Returns ``(job_id, message_id)``, or None when the placeholder could not be
    written. Shared by `POST /api/image-jobs` and the inline `[[pic:…]]`
    marker so the two cannot drift: everything above this call is a gate,
    everything below it is the worker, and the order in between is load-bearing.

    The placeholder is persisted BEFORE the row that will rewrite it, so a
    crash in between leaves a message with no job (visible, wrong, and fixable)
    rather than a job pointing at a message that does not exist (invisible, and
    the worker's rewrite would silently no-op forever). The caller's rate-limit
    slot is refunded on failure — nothing was spent.
    """
    job_id = image_jobs.new_job_id()
    # One token per job, minted here whether or not callbacks are configured:
    # the arming decision belongs to the submit call (which only sends a URL
    # when there is a base), and a row that always has a token cannot grow a
    # "callbacks were switched on mid-flight, this job has none" case.
    callback_token = secrets.token_urlsafe(24)
    try:
        msg = await _persist_and_broadcast_message(
            thread_id, "assistant", _image_job_pending_text(spec),
            metadata=_image_job_meta(job_id, image_jobs.QUEUED, spec))
    except Exception:
        image_jobs.limiter.refund(bot.id.lower())
        log.exception("could not write the image-job placeholder")
        return None
    await db.add_image_job(job_id, msg.id, thread_id, bot.id, spec.to_json(),
                           callback_token=callback_token)
    _wake_image_jobs()
    return job_id, msg.id


async def _pic_specs_from_markers(content: str, bot_id: str | None,
                                  thread_id: str, *,
                                  metadata: dict | None = None,
                                  replaying: bool = False, origin: str = "",
                                  ) -> tuple[str, list[image_jobs.ImageSpec], list[str]]:
    """Strip `[[pic:…]]` from an assistant reply and decide what it earned.

    The STRIP is unconditional — marker syntax must never reach a chat bubble,
    whatever the guards decide — and every guard below ends the same way: the
    text persists clean, one line goes to the journal, and nothing is created.
    A refusal that ate the reply's text, or one that answered the model, would
    both be worse than a picture that does not arrive.

    Returns ``(clean_text, specs, drops)``. A DROP is a marker that was found
    and produced nothing, and it is returned rather than merely logged for the
    reason reactions grew the same thing in August: the marker is stripped
    either way, the model is told nothing either way, and the model's own
    skill forbids it from mentioning pictures — so a dropped marker with only
    a journal line is a request that vanished without anybody, human or agent,
    being able to tell it ever existed. The house calls that class of defect
    "a failure that looks like success".

    Deliberately NOT a drop: the guards above the loop (a replay, a sub row,
    no image server, a bot without the capability). Those are decisions about
    the whole message, they are correct, and a chat row for each would be
    noise — the same line reactions' autopilot draws between a server-chosen
    miss and a bot's explicit ask.

    Before the rate limiter runs, a marker first COALESCES onto this bot's own
    not-yet-actually-rendering jobs in this thread (see
    `_supersede_stale_pic_jobs`) — a fast exchange replaces a stale render
    with the current scene instead of burning through the limiter's window
    and then hitting its final refusal. Every slot freed that way is
    refunded, so coalescing never costs a bot capacity it would otherwise
    have had for a genuinely new request.
    """
    content, markers = image_jobs.extract_pic_markers(content)
    if not markers:
        return content, [], []
    meta = metadata or {}
    if replaying:
        # Same rule as reaction markers: replaying HISTORY has no side effects.
        log.info("suppressed %d image marker(s) on a recovered message",
                 len(markers))
        return content, [], []
    if meta.get("sub") or meta.get("kind") == "image_job":
        # A placeholder is a receipt for a render, not a reply — letting one
        # spawn renders of its own is a loop with a GPU on the end of it.
        return content, [], []
    if not _image_jobs_configured():
        log.info("ignored %d image marker(s): no image server configured",
                 len(markers))
        # 2.3.7 (fresh-install audit): ONE quiet sub row per message, so a
        # bot asking for a picture on an install without an image generator
        # is visible as such instead of vanishing.
        return content, [], [NO_IMAGE_GENERATOR]
    bot = config.resolve_bot(bot_id)
    if bot is None or not bot.image_jobs:
        log.info("ignored %d image marker(s): not enabled for %s",
                 len(markers), bot_id)
        return content, [], []

    specs: list[image_jobs.ImageSpec] = []
    drops: list[str] = []
    for prompt, caption in markers:
        # CLAMPED, not rejected. A 2,500-character styled prompt is a model
        # doing its job well, and truncating it renders a picture while
        # refusing it renders nothing at all — the marker is already stripped
        # by the time we find out, so "nothing" is genuinely nothing.
        clamped = prompt[:image_jobs.MAX_PROMPT_CHARS]
        if len(prompt) > len(clamped):
            log.info("clamped an image prompt from %s: %d -> %d chars",
                     bot.id, len(prompt), len(clamped))

        # BUILD THE REPLACEMENT FIRST, retire the old one second. Composing can
        # fail — a mis-typed marker, or for an identity-injected bot a missing
        # or mangled identity file — and superseding before we know we have
        # something to put in its place kills the queued picture and delivers
        # nothing, leaving the reader a "(superseded by a newer picture)" line
        # with no newer picture behind it. A supersede that hides a real drop
        # is the house's "failure that looks like success", built by hand.
        try:
            full_prompt, display_caption = _compose_pic_prompt(
                bot, clamped, caption)
            backend = _choose_image_backend(bot.image_workflow)
            if not backend:
                raise ValueError("no image generator is set up for this bot")
            if backend == "api" and not await _thread_owner_may_generate(thread_id, "standard"):
                raise ValueError(IMAGE_NOT_ALLOWED)
            spec = image_jobs.ImageSpec(
                prompt=full_prompt, caption=display_caption,
                workflow=bot.image_workflow, ratio=bot.image_ratio,
                backend=backend,
                # Explicit, not the dataclass default. A picture in the reply to
                # something a person typed or said is one they are looking at the
                # chat for (tier 1); the server cannot tell "asked for" from
                # "decoration", and the limiter bounds both. Everything else (a
                # program's post, a machine-started turn, a reply whose turn is
                # not known) is background.
                priority=1 if origin == ORIGIN_PERSON else 3)
        except (ValueError, image_jobs.ImageJobError) as e:
            # Dropped, not fatal: the reply it arrived in is already sanitized
            # and about to be persisted. Nothing was superseded and no limiter
            # slot was spent, so there is nothing to refund.
            log.info("ignored an image marker from %s: %s", bot.id, e)
            drops.append(str(e))
            continue

        # Now there is a real replacement. Coalescing stays AHEAD of the
        # limiter (and refunds what it frees) so a fast exchange replaces a
        # stale render instead of burning the window and hitting the final
        # refusal — which is the whole point of coalescing.
        freed = await _supersede_stale_pic_jobs(bot.id, thread_id)
        for _ in range(freed):
            image_jobs.limiter.refund(bot.id.lower())
        if refusal := image_jobs.limiter.check(bot.id.lower()):
            log.info("image marker refused by the rate limiter (%s)", bot.id)
            drops.append(refusal)
            break
        specs.append(spec)
    return content, specs, drops


async def _start_pic_jobs(specs: list, thread_id: str,
                          bot_id: str | None, *, drops: Sequence = ()) -> None:
    """Start the jobs a persisted message's markers earned — and mark the ones
    it did not.

    Called by the persist chokepoints AFTER the reply itself exists, so the
    placeholder always lands under the sentence that asked for it.
    """
    for reason in drops:
        await _note_pic_refusal(thread_id, reason)
    bot = config.resolve_bot(bot_id)
    if bot is None:
        return
    for spec in specs:
        if await _start_image_job(thread_id, bot, spec) is None:
            break


async def _note_pic_refusal(thread_id: str, reason: str) -> None:
    """A collapsed sub row marking a `[[pic:…]]` that earned no picture.

    Same shape and the same reasoning as the reaction refusal row next door:
    quiet enough for the family view, visible enough that the owner and the
    agent's next transcript read can see why no picture appeared. Best effort
    — a failure to note a failure must not cascade — and it also ticks the
    health counter, so a bot dropping markers all day is a number an operator
    can see without reading the journal.
    """
    image_jobs.note_marker_drop(reason)
    with contextlib.suppress(Exception):
        await _persist_and_broadcast_message(
            thread_id, "assistant",
            f"⚠️ No picture: {image_jobs._clip(reason, 160)}",
            metadata={"sub": True})


async def _broadcast_message_update(msg: MessageOut, thread_id: str) -> None:
    """Tell open clients that an EXISTING message changed.

    A second `message` frame would append a duplicate bubble, so this is its
    own type. It carries the same payload as `message` and is scoped by the
    same rules (it is in _BOT_SCOPED_FRAMES / _THREAD_FRAMES).
    """
    bot_id = await _bot_of_thread(thread_id)
    await manager.broadcast({"type": "message_update", "thread_id": thread_id,
                             "bot_id": bot_id, "message_id": msg.id,
                             "message": msg.model_dump()})


async def _rewrite_image_job_message(job: dict, content: str,
                                     metadata: dict) -> None:
    """Persist a new body for the placeholder and push it to open clients.

    Both halves or neither, as far as the operator is concerned: a write that
    lands but is not broadcast leaves every open tab showing a stale spinner
    until it reloads, which is the same failure this feature exists to avoid.
    The broadcast is best-effort *after* the durable write, so a dead WS
    connection cannot roll back the row.
    """
    mid = job["message_id"]
    await db.update_message_content(mid, content)
    await db.update_message_metadata(mid, metadata)
    msg = await db.get_message(mid)
    if msg is not None:
        with contextlib.suppress(Exception):
            await _broadcast_message_update(msg, job["thread_id"])
        # The thread list previews `last_message`, and the placeholder is
        # usually the newest row — without this the list keeps reading
        # "Generating an image…" after the picture landed (seen on staging
        # 2026-09-02; the bubble itself was fine).
        with contextlib.suppress(Exception):
            await _broadcast_thread_update(job["thread_id"])


async def _fail_image_job(job: dict, reason: str, *,
                          state: str = image_jobs.FAILED,
                          text: str = "", counts: bool | None = None,
                          visible_status: str = "", sub: bool = False) -> None:
    """Terminal ending: the row, the message and the counter, in that order.

    `state` is the third terminal value, cancelled, taking the same path — the
    bookkeeping is identical and only the wording differs, so splitting it into
    a second function is how the two drift.

    `text` overrides the sentence for an ending that is neither a fault nor a
    withdrawal (a rig booked by somebody else), and `counts` overrides whether
    it moves the /api/health failure counter — that number exists to make a rig
    going WRONG visible, and a rig that is merely busy is not that.

    `visible_status`/`sub` split the MESSAGE's displayed ending from the DB
    row's real one — used by a supersede (see `_supersede_stale_pic_jobs`),
    which is a CANCELLED row for every bookkeeping purpose (audit, counters,
    TERMINAL_STATES) but must not draw the frontend's `is-failed` card a plain
    `cancelled` status would: `imagejobs.js` only recognises a fixed status
    vocabulary and falls through to a plain, uncarded row for anything else,
    so a distinct status string ("superseded") is what keeps it from reading
    as a failure. `sub` additionally collapses it to a one-line trace, the
    same treatment a reaction refusal gets.
    """
    reason = image_jobs._clip(reason, 200)
    spec = _image_job_spec(job)
    cancelled = state == image_jobs.CANCELLED
    text = text or (_image_job_cancelled_text(reason) if cancelled
                    else _image_job_failed_text(reason))
    if not await db.update_image_job(job["id"], state=state, error=reason,
                                     require_open=True):
        # Somebody else ended this job first (a delivery that was inside
        # `fetch()` when the deadline came round), or the placeholder was
        # deleted under us. Either way the message must NOT be rewritten:
        # that is how a delivered picture became "⚠️ image failed: timed out".
        log.info("image job %s: already closed, not writing %r over it",
                 job["id"], state)
        return
    status = visible_status or state
    meta = ({"sub": True, "kind": _IMAGE_JOB_KIND, "status": status,
            "job_id": job["id"]} if sub else
           _image_job_meta(job["id"], status, spec, error=reason,
                           seed=job.get("seed")))
    await _rewrite_image_job_message(job, text, meta)
    # A cancellation is an outcome somebody chose, not the rig letting us
    # down, so it deliberately does NOT move the failure counter /api/health
    # exposes — that number exists to make a rig going wrong visible.
    if counts if counts is not None else not cancelled:
        image_jobs.note_failure(job["id"], reason, bot=job.get("bot_id", ""))
    log.info("image job %s %s: %s", job["id"], state, reason)


async def _reserve_image_job(job: dict, reservation: str, detail: str = "") -> None:
    """End a job because the rig is BOOKED by somebody else.

    Terminal, and deliberately not dressed as a fault: nothing went wrong, the
    GPUs are promised to a benchmark for the next few hours. It therefore does
    not move the failure counter either — that number is for a rig going
    wrong, and a night of benchmarking would otherwise light it up.
    """
    log.info("image job %s: standing down, the rig is reserved by %s (%s)",
             job["id"], reservation or "another job", detail or "—")
    # A machine-readable marker for this ending, in the progress block (which
    # `GET /api/image-jobs/<id>` already returns) rather than a new column: a
    # cron caller must be able to tell "the rig was booked, ask later" from
    # "the render failed" without matching on our prose.
    prog = {**_without_waiting(_image_job_progress(job) or {}),
            "reserved": reservation or "another job"}
    await db.update_image_job(job["id"], progress=json.dumps(prog))
    job["progress"] = json.dumps(prog)
    await _fail_image_job(
        job, f"the rig is reserved by {reservation or 'another job'}",
        text=_image_job_reserved_text(reservation), counts=False)


async def _repin_for_vram(job: dict, forge) -> bool:
    """Clear an `insufficient_vram` refusal by making the rig repin its card.

    Waiting this one out does not work, which is why it needs its own path.
    The shortage on this rig is a background model sprawled onto the card
    ComfyUI is pinned to, and that clears on the model's own idle TTL (900s
    for the background tier) -- LONGER than a job's 600s deadline. A job that
    politely waits therefore always dies first, and the reader gets a ⚠️ for
    something that a single restart would have fixed in about a minute. The
    standalone picture CLI has done exactly this for months; the marker path
    was the one that just waited.

    ONCE per job, like `_retry_stalled`: the marker lives in the progress
    block, so a rig that is genuinely out of memory still ends visibly instead
    of restarting ComfyUI in a loop.

    Returns True when the job was re-queued and the caller must stop.
    """
    prog = _image_job_progress(job) or {}
    if prog.get("vram_repin"):
        return False
    if _image_job_expired(job):
        return False

    ok, note = await forge.comfy_restart()
    log.info("image job %s: insufficient VRAM; asked the rig to repin (%s: %s)",
             job["id"], "ok" if ok else "failed", note)
    if not ok:
        # The restart itself failed. Still mark the attempt so we do not spin,
        # and fall through to the ordinary retryable-wait path.
        prog = {**prog, "vram_repin": 1}
        await db.update_image_job(job["id"], progress=json.dumps(prog),
                                  require_open=True)
        job["progress"] = json.dumps(prog)
        return False

    prog = {**_without_waiting(prog), "vram_repin": 1}
    if not await db.update_image_job(job["id"], state=image_jobs.QUEUED,
                                     rig_job_id=None, progress=json.dumps(prog),
                                     require_open=True):
        return True          # ended under us (superseded); nothing left to do
    job["state"], job["rig_job_id"] = image_jobs.QUEUED, None
    job["progress"] = json.dumps(prog)
    spec = _image_job_spec(job)
    await _rewrite_image_job_message(
        job, _image_job_pending_text(spec),
        _image_job_meta(job["id"], image_jobs.QUEUED, spec,
                        seed=job.get("seed")))
    _wake_image_jobs()
    return True


async def _retry_stalled(job: dict) -> bool:
    """One more go at a render that moved and then went quiet.

    `[stalled]` is the rig's word for a job that made progress and then stopped
    making it past the ceiling — a wedged sampler rather than a graph that
    cannot run, which is why it is the one failure worth resubmitting. ONCE:
    the marker lives in the progress block (no column, and it survives the
    row), so a rig stalling every attempt still ends visibly rather than
    looping until the deadline.

    Returns True when the job was put back in the queue and the caller must
    stop; False when it has already had its retry and should fail normally.
    """
    prog = _image_job_progress(job) or {}
    if prog.get("stall_retry"):
        return False
    if _image_job_expired(job):
        # No point re-queueing into a deadline that has already passed.
        return False
    prog = {**_without_waiting(prog), "stall_retry": 1}
    await db.update_image_job(job["id"], state=image_jobs.QUEUED,
                              rig_job_id=None, progress=json.dumps(prog))
    job["state"], job["rig_job_id"] = image_jobs.QUEUED, None
    job["progress"] = json.dumps(prog)
    # The card is carrying the step counter of the render that stalled. Put it
    # back to a plain "generating" rather than leaving a frozen 87% on screen
    # for the second attempt, which reads as a hung DisPatch.
    spec = _image_job_spec(job)
    await _rewrite_image_job_message(
        job, _image_job_pending_text(spec),
        _image_job_meta(job["id"], image_jobs.QUEUED, spec,
                        seed=job.get("seed")))
    log.info("image job %s: the rig reported [stalled]; resubmitting once",
             job["id"])
    _wake_image_jobs()
    return True


async def _cancel_on_rig(job: dict, why: str) -> None:
    """Ask the rig to stop rendering. Best effort, and never load-bearing.

    Cancelling is about not burning a GPU on a picture nobody will see; the
    local job is failed by the caller regardless, so every outcome here — a
    refusal, an unreachable rig, an already-finished job — is a log line.
    """
    rig_id = job.get("rig_job_id")
    if not rig_id:
        return
    try:
        await _image_backend(_image_job_spec(job)).cancel(str(rig_id))
        log.info("image job %s: asked the rig to cancel %s (%s)",
                 job["id"], rig_id, why)
    except Exception as e:
        log.info("image job %s: could not cancel %s on the rig (%s)",
                 job["id"], rig_id, e)


async def _cancel_open_image_jobs(jobs: list[dict], why: str) -> None:
    """Withdraw a set of open jobs whose placeholder is about to disappear.

    The rows are cascaded away with their messages, so failing them locally
    would be writing to something that no longer exists; the point of this is
    purely the rig-side withdrawal.
    """
    for job in jobs:
        await _cancel_on_rig(job, why)


def _image_job_spec(job: dict) -> image_jobs.ImageSpec:
    """The stored spec, or a placeholder one if the row was hand-mangled.

    A job whose spec no longer parses still has a message to rewrite, and
    dying here would strand exactly the row this module promises never to
    strand.
    """
    try:
        return image_jobs.ImageSpec.from_json(job["spec"])
    except Exception:
        return image_jobs.ImageSpec(prompt="(unreadable request)")


async def _deliver_image_job(job: dict, data: bytes, files_rel: str) -> None:
    """Store the bytes, rewrite the placeholder into the picture.

    The file is written into MEDIA_DIR and then run through
    ``_ingest_content_media`` — the same directive rewrite every agent-sent
    picture goes through. That is not ceremony: it is what records the media
    origin, what produces the `/media/<uuid>` URL the lightbox and the dedup
    ledger expect, and what makes No-Image Mode strip this
    picture by the rules they already have, with no new code on either side.

    Success is defined as the REWRITE happening. If the directive comes back
    unchanged the ingest declined the file, and shipping the raw path would put
    an absolute filesystem path into a chat bubble that renders as a broken
    relative URL — the silent version of this failing.
    """
    spec = _image_job_spec(job)
    suffix = image_jobs.image_suffix(data, files_rel)
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    dest = MEDIA_DIR / f"{uuid.uuid4().hex}{suffix}"

    def _write() -> None:
        tmp = dest.with_name(dest.name + ".part")
        tmp.write_bytes(data)
        os.replace(tmp, dest)          # atomic: a torn file would 404 forever

    await asyncio.to_thread(_write)

    cap = f"|{spec.caption}" if spec.caption else ""
    directive = f"[[media:{dest}{cap}]]"
    content = await asyncio.to_thread(_ingest_content_media, directive)
    if "[[media:/media/" not in content:
        with contextlib.suppress(OSError):
            dest.unlink()
        # The directive itself, in the journal: this branch used to be
        # indistinguishable from a real storage failure, and the one bug that
        # ever reached it was in the directive, not the disk.
        log.warning("image job %s: the ingest declined %r", job["id"], directive)
        await _fail_image_job(job, "the image could not be stored")
        return

    meta = _image_job_meta(job["id"], image_jobs.DONE, spec,
                           seed=job.get("seed"))
    media_url = content.split("[[media:", 1)[1].split("|", 1)[0].rstrip("]")
    meta["media_url"] = media_url
    if not await db.update_image_job(job["id"], state=image_jobs.DONE,
                                     media_url=media_url, error=None,
                                     require_open=True):
        # Nothing left to deliver INTO: the job was ended by the deadline
        # while this fetch was in flight, or the placeholder (and with it, by
        # cascade, the row) was deleted. Throw the bytes away rather than
        # leaving a file nothing references — this used to write the picture,
        # rewrite a message that no longer existed, and log "delivered".
        with contextlib.suppress(OSError):
            dest.unlink()
        log.warning("image job %s: finished, but the job was already closed "
                    "or deleted — discarding the picture", job["id"])
        return
    await _rewrite_image_job_message(job, content, meta)
    log.info("image job %s delivered (%d bytes)", job["id"], len(data))
    _notify_push("image", job["thread_id"], "Image ready")


def _image_job_expired(job: dict, *, share: float = 1.0) -> bool:
    """Has the job used up its deadline (or ``share`` of it)?"""
    try:
        started = datetime.fromisoformat(job["created_at"])
    except (TypeError, ValueError):
        return True          # an unreadable timestamp is not a reason to wait
    # `now_iso()` is UTC-aware, but a row written by hand (a repair, a test)
    # may be naive. Comparing the two raises, and an exception here would
    # abandon the sweep — so normalise instead of assuming.
    now = datetime.now(UTC) if started.tzinfo else datetime.now()
    return (now - started).total_seconds() > _image_job_deadline_s(job) * share


#: job id -> deadline, decided the first time a job is looked at (no config re-read per sweep pass).
_image_job_deadlines: dict[str, float] = {}


def _image_job_deadline_s(job: dict) -> float:
    """How long a job may run. MiniMax H3 holds one request open up to its own 600 s and bills even
    a hung-up call, so an API job on an H3 model outlasts that request instead of cancelling it.
    Decided once per job (cached by id), so a sweep never re-reads the image config."""
    jid = str(job.get("id") or "")
    if jid in _image_job_deadlines:
        return _image_job_deadlines[jid]
    deadline = float(image_jobs.DEADLINE_S)
    try:
        spec = image_jobs.ImageSpec.from_json(job["spec"])
        if spec.backend == "api":
            res = image_providers.resolve()
            if res.preset.shape == "minimax" and image_providers.is_h3(res.model):
                deadline = image_providers.H3_TIMEOUT_S + 120
    except Exception:       # a bad row or config keeps the normal deadline
        pass
    if jid:
        if len(_image_job_deadlines) > 512:
            _image_job_deadlines.clear()
        _image_job_deadlines[jid] = deadline
    return deadline


#: Progress keys the WORKER writes, not the rig: the waiting wording and its
#: flavour, and (see `_note_rig_state`) the rig's own last-reported job state.
#: None of these is the step/percent a reader watches, so none of them may
#: make an unrelated re-poll look like "the visible progress changed".
_WAITING_KEYS = ("waiting", "waiting_kind", "rig_state")


def _without_waiting(progress: dict) -> dict:
    return {k: v for k, v in progress.items() if k not in _WAITING_KEYS}


#: Rig-reported states (PollResult.state) that mean "not actually rendering
#: yet" for a job OUR db already calls RUNNING — still sitting in the rig's
#: OWN queue behind other work. `done`/`failed`/`cancelled` never reach this
#: check: each ends the job through its own path before `_job_unstarted_on_rig`
#: is ever consulted.
_RIG_UNSTARTED_STATES = frozenset({"queued", "pending"})


async def _note_rig_state(job: dict, rig_state: str) -> None:
    """Persist the rig's OWN state for this job into the existing progress
    JSON blob (no schema migration).

    Read only by the coalesce decision (`_job_unstarted_on_rig`): a job the
    rig has not actually started rendering — still queued on ITS side, or
    handed off with no progress reported yet — is fair game to supersede; one
    it is actually generating must be left to finish. Written UNCONDITIONALLY
    on every poll of a RUNNING job, independently of
    `_record_image_job_progress`'s broadcast dedup, so the coalesce decision
    is never working off a rig_state a "nothing visible changed" skip left
    un-persisted.
    """
    if not rig_state:
        return
    stored = _image_job_progress(job) or {}
    if stored.get("rig_state") == rig_state:
        return
    merged = {**stored, "rig_state": rig_state}
    if not await db.update_image_job(job["id"], progress=json.dumps(merged),
                                     require_open=True):
        return          # ended under us (superseded); do not touch it further
    job["progress"] = json.dumps(merged)


def _job_unstarted_on_rig(job: dict) -> bool:
    """True when a RUNNING (in OUR db) job has not actually begun rendering.

    Coalescing a QUEUED job — never even reached the rig — is unconditionally
    safe (see `_supersede_stale_pic_jobs`). A RUNNING job is the harder call
    a design review raised: `enqueue()` answers in about a second and the
    sweep wakes on submission, so a job can sit RUNNING in OUR state machine
    for most of a serial renderer's queue length while the RIG has not
    actually started it — THAT is the real backlog a fast exchange builds,
    not the ~1s a row spends locally QUEUED. This reads the rig's own
    last-reported state (persisted by `_note_rig_state`) to tell the two
    apart: still queued on the rig, or handed off with no progress reported
    yet, is fair game; real step/percent progress means it is actually
    generating, and cancelling it would throw away GPU time already spent.
    """
    prog = _image_job_progress(job) or {}
    if prog.get("rig_state") in _RIG_UNSTARTED_STATES:
        return True
    step, percent = prog.get("step"), prog.get("percent")
    has_progress = ((isinstance(step, int) and not isinstance(step, bool) and step > 0)
                    or (isinstance(percent, (int, float))
                        and not isinstance(percent, bool) and percent > 0))
    return not has_progress


async def _record_image_job_progress(job: dict, progress: dict | None) -> None:
    """Store the rig's step counter and show it, but only when it CHANGED.

    Every write here is a message metadata update plus a broadcast to every
    open device, and the poll runs every few seconds for up to ten minutes —
    so re-publishing an unchanged number would be a steady stream of frames
    that redraw the same card. The metadata is rebuilt rather than patched:
    `update_message_metadata` replaces wholesale, so a partial dict would drop
    the prompt, the caption and the workflow off the placeholder.
    """
    stored = _image_job_progress(job) or {}
    if not progress:
        if not stored.get("waiting"):
            return
        # Reachable again but no step counter yet: drop the waiting wording.
        progress = _without_waiting(stored)
    elif progress == _without_waiting(stored):
        if not stored.get("waiting"):
            return
    # A marker the worker owns rather than the rig (the one stall retry this
    # job is allowed) has to survive the rig's own progress block replacing it.
    if "stall_retry" in stored:
        progress = {**progress, "stall_retry": stored["stall_retry"]}
    # CAS: if a supersede collapsed this row while we were inside forge.poll(),
    # rewriting it from our stale in-memory state would restore the pending
    # text AND the full meta (prompt, caption, workflow) on a row no sweep will
    # ever touch again -- a permanent "Generating an image… 46%" with the
    # prompt on screen. A failure that looks like progress.
    if not await db.update_image_job(job["id"], progress=json.dumps(progress),
                                     require_open=True):
        return
    await _rewrite_image_job_message(
        job, _image_job_pending_text(_image_job_spec(job)),
        _image_job_meta(job["id"], job["state"], _image_job_spec(job),
                        progress=progress, seed=job.get("seed")))
    job["progress"] = json.dumps(progress)


async def _mark_image_job_waiting(job: dict, why: str,
                                  kind: str = "unreachable") -> None:
    """Rewrite the placeholder to say why the render has not started — once
    per REASON, not once per tick (the marker is `waiting` in the progress
    block).

    Keyed on the stored value rather than on its mere presence: a wait that
    began as "the rig is unreachable" and became "the rig is reserved by
    bench-runner" is new information, and a reader watching the bubble should
    get it. The same wait repeating is not, and stays silent.
    """
    prog = _image_job_progress(job) or {}
    # Only the transport wording needs trimming ("image server unreachable:
    # ConnectError (backing off)" -> "ConnectError"). A reservation is already
    # short and its parenthesis is the lease KIND, which is the informative
    # half — cutting at "(" would turn "bench-runner (benchmark)" into
    # "bench-runner" and lose the reason a reader would care about.
    short = (why.split(":", 1)[-1].split("(")[0].strip() or "unreachable"
             if kind == "unreachable" else image_jobs._clip(why, 80))
    if prog.get("waiting") == short and prog.get("waiting_kind") == kind:
        return
    spec = _image_job_spec(job)
    prog = {**prog, "waiting": short, "waiting_kind": kind}
    if not await db.update_image_job(job["id"], progress=json.dumps(prog),
                                     require_open=True):
        return          # same race as _record_image_job_progress above
    job["progress"] = json.dumps(prog)
    await _rewrite_image_job_message(
        job, _image_job_waiting_text(spec, short, kind),
        _image_job_meta(job["id"], job["state"], spec, progress=prog,
                        seed=job.get("seed")))


def _image_job_progress(job: dict) -> dict | None:
    """The stored progress block, or None if there is none / it is junk."""
    try:
        stored = json.loads(job.get("progress") or "null")
    except (TypeError, ValueError):
        return None
    return stored if isinstance(stored, dict) else None


async def _advance_image_job(job: dict) -> None:
    """Move one job one step. Never raises — the loop must survive a bad row.

    One advancer per job at a time: a second caller (the callback route while
    the sweep holds the row, or vice versa) returns at once. The row is
    re-read by the next sweep anyway, and the callback's poke has already
    been honoured by whoever is in there.
    """
    if job["id"] in _image_jobs_in_flight:
        return
    _image_jobs_in_flight.add(job["id"])
    try:
        if _image_job_expired(job):
            # INSIDE the guard, deliberately. This check used to sit in the
            # sweep, outside it, so a fetch that spanned the deadline (the
            # fetch timeout is 180 s of the 600) raced its own delivery: one
            # coroutine wrote the picture, the other wrote "timed out", and
            # whichever landed second was what the thread said.
            #
            # Withdraw it first: past the deadline nobody is going to be shown
            # this picture, and a render left running holds a GPU the next
            # request wants. The local ending does not wait on the answer.
            await _cancel_on_rig(job, "deadline")
            await _fail_image_job(
                job, f"timed out after {int(_image_job_deadline_s(job)) // 60} minutes")
            return
        await _advance_image_job_locked(job)
    finally:
        _image_jobs_in_flight.discard(job["id"])


async def _advance_image_job_locked(job: dict) -> None:
    spec = _image_job_spec(job)
    forge = _image_backend(spec)
    try:
        if job["state"] == image_jobs.QUEUED:
            # Ask the rig whether a submit would run at all before making one.
            # One cached `comfy_status` serves the whole sweep, and it is the
            # rig's own answer rather than an inference from `comfy.running` —
            # which says "false" routinely on a rig that renders fine, because
            # the image server unloads the backend when idle and starts it on the next
            # job. Fails OPEN: an unknown answer submits as before.
            ready = await forge.readiness()
            if ready.blocked:
                if ready.stand_down:
                    # A benchmark holds every card for hours. Waiting it out
                    # means a spinner that runs the full deadline and then
                    # blames the render, so end it now and say who has the rig.
                    await _reserve_image_job(job, ready.reservation, ready.detail)
                elif ready.leased:
                    await _mark_image_job_waiting(job, ready.reservation,
                                                  kind="reserved")
                else:
                    await _mark_image_job_waiting(job, ready.reason)
                log.info("image job %s: not submitting — %s (%s)",
                         job["id"], ready.reason, ready.detail or "—")
                return
            try:
                extra: dict = {}
                if spec.backend == "api":
                    # The API provider is metered: its daily cap is per profile, so say whose
                    # thread asked (the picture's owner).
                    th = await db.get_thread(job["thread_id"])
                    extra["owner"] = ownership.effective_owner(th.owner_profile_id) if th is not None else None
                res = await forge.enqueue(
                    spec, callback_url=_image_job_callback_url(job["id"]),
                    callback_token=job.get("callback_token") or "", **extra)
            except image_jobs.ImageJobError as e:
                if not e.uncertain:
                    raise
                # The submit left the box and the answer did not come back, so
                # the rig may be rendering this right now. Resubmitting is the
                # tempting move and the wrong one: there is no idempotency key
                # on `generate_image`, so a lost answer inside the deadline
                # could mean up to ten real renders for one placeholder, nine
                # of them with no job id — unpollable, uncancellable, and
                # holding cards on the box's most contended resource.
                #
                # One visible ending beats nine invisible renders.
                log.warning("image job %s: submit answer lost (%s) — not "
                            "sending it a second time", job["id"], e.message)
                await _fail_image_job(
                    job, "the image server did not answer the request; it may "
                         "have started rendering, so it was not asked twice")
                return
            if res.seed is not None:
                # Known at enqueue on this rig, and the only moment it is
                # offered on the fast path — an idle rig delivers the file in
                # the same breath and there is no poll to read it off.
                await db.update_image_job(job["id"], seed=res.seed)
                job["seed"] = res.seed
            if res.files_rel:
                # An idle rig answered with the finished file straight away.
                data = await forge.fetch(res.files_rel)
                await _deliver_image_job(job, data, res.files_rel)
                return
            # CAS, not a blind write. `_supersede_stale_pic_jobs` runs OUTSIDE
            # the in-flight guard, so a marker arriving during this ~0.8s
            # enqueue can cancel this row while we are inside it. A blind write
            # flips the row back to RUNNING with a rig id, the next sweep polls
            # it, and the collapsed "superseded" line silently becomes a
            # picture -- two renders, and the stale prompt is the one delivered.
            if not await db.update_image_job(job["id"], state=image_jobs.RUNNING,
                                             rig_job_id=res.job_id,
                                             require_open=True):
                # It was ended under us. The rig is still holding the job, so
                # tell it to stop; the local row is already terminal.
                await _cancel_on_rig({**job, "rig_job_id": res.job_id},
                                     "superseded during submit")
            return

        rig_id = job.get("rig_job_id")
        if not rig_id:
            # RUNNING with no rig id is not a state the writer can produce; a
            # row in it has been edited by hand or half-written by a crash.
            await _fail_image_job(job, "the render was lost")
            return
        poll = await forge.poll(rig_id)
        # ALWAYS, independent of anything below: the coalesce decision reads
        # this off the row and must never see a stale rig_state a "nothing
        # visible changed" skip elsewhere left un-persisted.
        await _note_rig_state(job, poll.state)
        if poll.seed is not None and job.get("seed") is None:
            await db.update_image_job(job["id"], seed=poll.seed)
            job["seed"] = poll.seed
        if poll.files_rel:
            data = await forge.fetch(poll.files_rel)
            await _deliver_image_job(job, data, poll.files_rel)
            return
        if poll.state == image_jobs.CANCELLED:
            # Reachable WITHOUT DisPatch asking: an operator interrupt on the
            # rig lands here. Checked before poll.error because a cancellation
            # carries an error string of its own, and it is not a failure.
            await _fail_image_job(job, poll.error,
                                  state=image_jobs.CANCELLED)
            return
        if poll.error:
            if poll.code == image_jobs.STALLED and await _retry_stalled(job):
                return
            if poll.code == image_jobs.MULTI_GPU_REQUIRED:
                # Not reachable today — the rig's shape gate runs before it
                # accepts a job, so this arrives as a submit refusal above.
                # Kept so the two paths cannot say different things about the
                # same code if the rig ever moves the check.
                await _fail_image_job(job, poll.error,
                                      text=_image_job_backend_shape_text())
                return
            await _fail_image_job(job, poll.error)
            return
        if poll.done:
            await _fail_image_job(job, "the render finished with no image")
            return
        await _record_image_job_progress(job, poll.progress)
    except image_jobs.ImageJobError as e:
        if e.code == image_jobs.GPU_LEASED and not e.retryable:
            # Somebody else's benchmark owns the cards. The rig's own advice is
            # to stand down rather than retry into a reservation, and a reader
            # is better served by "come back later" now than by a ⚠️ in ten
            # minutes that reads as if the picture went wrong.
            await _reserve_image_job(job, e.reservation, e.message)
            return
        if e.code == image_jobs.MULTI_GPU_REQUIRED:
            # Terminal, and the one refusal whose generic wording would teach
            # the reader the wrong lesson (see `_image_job_backend_shape_text`).
            # Checked before the retryable branch even though the code is not
            # retryable, so a future widening of RETRYABLE_CODES cannot quietly
            # put this one into a poll loop against an answer that cannot move.
            log.warning("image job %s: the rig's ComfyUI is short of GPUs for "
                        "workflow %s (%s)", job["id"],
                        _image_job_spec(job).workflow or "default", e.message)
            await _fail_image_job(job, e.message,
                                  text=_image_job_backend_shape_text())
            return
        if e.retryable and not _image_job_expired(job):
            # The rig is briefly unreachable (a restart, a dropped link), or it
            # is busy in a way it says will pass. Say so once and let the
            # deadline decide — failing on the first blip would turn every rig
            # restart into a thread full of ⚠️ lines. The placeholder does
            # change wording, once, so a reader knows the wait is the rig and
            # not DisPatch — and changes back on progress.
            log.info("image job %s: %s (will retry%s)", job["id"], e.message,
                     f", rig asked for {int(e.retry_after_s)}s"
                     if e.retry_after_s else "")
            if e.code == "insufficient_vram" and await _repin_for_vram(job, forge):
                # Re-queued behind a fresh card; the sweep picks it straight up.
                return
            if e.code == image_jobs.GPU_LEASED:
                await _mark_image_job_waiting(job, e.reservation, kind="reserved")
            elif e.code == image_jobs.CLIENT_QUOTA:
                await _mark_image_job_waiting(job, "quota", kind="quota")
            else:
                await _mark_image_job_waiting(job, _waiting_words(e))
            return
        await _fail_image_job(job, e.message)
    except Exception:
        log.exception("image job %s crashed", job["id"])
        await _fail_image_job(job, "internal error")


async def _image_job_sweep() -> None:
    """One pass over every open job: expire the old, advance the rest.

    Up to ``_IMAGE_JOB_CONCURRENCY`` jobs are advanced at once. The sweep
    used to be strictly serial, which was fine while every call answered in
    70 ms and ruinous when the rig was down: each open job then cost a full
    connect timeout before the next one was even looked at.
    """
    sem = asyncio.Semaphore(_IMAGE_JOB_CONCURRENCY)

    async def one(job: dict) -> None:
        async with sem:
            if _shutting_down:
                return
            # Expiry is checked by `_advance_image_job`, behind the in-flight
            # guard — not here, where it raced the delivery it was ending.
            await _advance_image_job(job)
            # Beat per JOB, not per sweep: one slow multi-megabyte fetch can
            # hold the sweep for up to FETCH_TIMEOUT_S, and a beat only at the
            # end of it made /api/health report this loop as stalled while it
            # was doing exactly its job.
            _loop_beat("image_jobs", _IMAGE_JOB_TICK_S)

    jobs = await db.open_image_jobs()
    if not jobs:
        return

    # ADMISSION CAP. `_IMAGE_JOB_CONCURRENCY` bounds how many rig CALLS this
    # sweep makes at once; it does not bound how many renders are open on the
    # rig, and the rig is ONE serial ComfyUI. Coalescing bounds a single bot in
    # a single thread, but three bots firing per turn is ~9 submits a minute
    # against roughly 1.2 renders a minute, and the first thing to break is the
    # 600s deadline -- a thread of "⚠️ timed out" for pictures that were never
    # going to get a card.
    #
    # So: jobs already ACCEPTED by the rig are always advanced (they are its
    # problem now, and abandoning them would strand real renders), but new
    # submissions are held back once MAX_OPEN_RENDERS are outstanding. A held
    # job keeps its placeholder and is picked up by the next tick -- this is a
    # queue, not a refusal, and nothing is lost.
    accepted = [j for j in jobs if j.get("rig_job_id")]
    waiting = [j for j in jobs if not j.get("rig_job_id")]
    # Best band first, oldest first within one (the rows arrive oldest first and
    # the sort is stable): a picture somebody is waiting for must not stand behind
    # four that nobody is. Two things keep the background ones from being stranded:
    # the oldest that has waited half its time goes first while no other background one is
    # with the rig (so a backlog holds at most one of the places), and one past its
    # deadline never waits for room, it only has to be ended.
    overdue = [j for j in waiting if _image_job_expired(j)]
    waiting = [j for j in waiting if not _image_job_expired(j)]
    aged = None
    if not any(_image_job_spec(j).priority == 3 for j in accepted):
        aged = next((j for j in waiting if _image_job_expired(j, share=0.5)), None)
    waiting.sort(key=lambda j: 0 if j is aged else _image_job_spec(j).priority)
    room = max(0, MAX_OPEN_RENDERS - len(accepted))
    if len(waiting) > room:
        held = waiting[room:]
        waiting = waiting[:room]
        log.info("image queue: %d render(s) open on the rig, holding %d "
                 "submission(s) for the next tick", len(accepted), len(held))
    await asyncio.gather(*(one(j) for j in overdue + accepted + waiting))


async def _resume_image_jobs() -> None:
    """Startup: adopt what survives a restart, fail out what cannot.

    A crash mid-render leaves rows in `queued`/`running`. The ones the rig
    still holds a job id for are simply picked up by the next sweep — the
    render kept going on the rig, it does not care that we restarted. The rest
    (placeholder written, request never accepted) have nothing to poll and are
    failed here, immediately and visibly, rather than being left to expire ten
    minutes into the new process's life.

    Also fails out everything if the feature has since been switched off: a
    thread must never keep a placeholder alive for a worker that will not run.
    """
    open_jobs = await db.open_image_jobs()
    if not open_jobs:
        return
    for job in open_jobs:
        if not _image_jobs_configured():
            await _fail_image_job(job, "image generation is switched off")
        elif job["state"] == image_jobs.QUEUED or not job.get("rig_job_id"):
            await _fail_image_job(job, "interrupted by a restart")
        elif _image_job_expired(job):
            # Withdraw it too. Failing it locally and leaving it running is how
            # a deploy-time restart leaves renders burning GPUs that nobody is
            # waiting on — on a rig that is usually the contended resource.
            await _cancel_on_rig(job, "expired during downtime")
            await _fail_image_job(job, "timed out while DisPatch was down")
    log.info("image jobs: %d open at startup", len(open_jobs))


async def _image_job_loop() -> None:
    """The worker. One task, one sweep every few seconds, forever.

    Sequential rather than a task per job on purpose: the whole point of the
    rate limit is that a handful of renders can be in flight at once, and a
    sweep of a handful of cheap polls costs less than the bookkeeping to run
    them concurrently — while a single loop can be cancelled cleanly at
    shutdown and can never leak a task per abandoned job.
    """
    global _image_job_wake
    if _image_job_wake is None:
        _image_job_wake = asyncio.Event()
    try:
        await asyncio.sleep(3)
        while True:
            # The health beat says "this loop runs every tick" and the stale
            # factor supplies the slack — reporting tick×4 as the period made
            # /api/health read as a 20 s poll that does not exist.
            _loop_beat("image_jobs", _IMAGE_JOB_TICK_S)
            _image_job_wake.clear()
            try:
                if _image_jobs_configured():
                    await _image_job_sweep()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("image job sweep failed")
            # Sleep a tick, or less if something new arrives.
            try:
                await asyncio.wait_for(_image_job_wake.wait(), _IMAGE_JOB_TICK_S)
            except TimeoutError:
                pass
    except asyncio.CancelledError:
        pass


# --- Rotating pool: keep a fresh batch on hand ------------------------------ #

_pool_lock = asyncio.Lock()
_pool_wake = asyncio.Event()


def _nudge_reaction_pool() -> None:
    """Ask the pool loop to look now (a fire may have crossed the low-water mark)."""
    _pool_wake.set()


async def _broadcast_pool_state(bot_id: str | None = None) -> None:
    """Push pool telemetry to the manager panel.

    One frame, two readings: `pool` is a single bot's status, `pools` maps
    every reactions-enabled bot's id to the same shape. A round that only
    touched one shelf sends just `pool`; the all-bots sweep sends `pools` AND
    a `pool` for the default bot, so a client that only knows the original
    single-pool frame still refreshes instead of silently ignoring the update.
    Every status object names its own bot in `bot_id`.
    """
    with contextlib.suppress(Exception):
        if bot_id:
            await manager.broadcast({"type": "reaction_pool",
                                     "pool": reactions.pool_status(bot_id)})
            return
        pools = {}
        for bid in reactions.reaction_bots():
            # One bot's unreadable pool file must not cost the others their
            # frame — the panel shows what it can and says nothing about it.
            with contextlib.suppress(Exception):
                pools[bid] = reactions.pool_status(bid)
        frame = {"type": "reaction_pool", "pools": pools}
        default = reactions.default_bot_id()
        frame["pool"] = pools.get(default) or reactions.pool_status(default)
        await manager.broadcast(frame)


async def _top_up_pool(max_rounds: int = 8, *, only_low: bool = False,
                       bot_id: str | None = None, daily: bool = False,
                       confirm_paid: str = "") -> int:
    """Generate toward the per-mood targets: spin refill rounds until the
    deficits are gone, the rig stops cooperating, or `max_rounds` is hit (each
    round is capped at max_per_cycle). Broadcasts after every round so the
    manager panel ticks up while a long fill is running. ``daily`` runs the
    daily freshness quota instead of the deficits (reactions.pool_refill).
    A pool switched off mid-fill stops here between rounds, and inside
    pool_refill between images."""
    made = 0
    for _ in range(max_rounds):
        if _shutting_down or not reactions.pool_enabled(bot_id):
            break
        # confirm_paid only when given: the refill's older callers (and test doubles) take
        # the original keywords.
        extra = {"confirm_paid": confirm_paid} if confirm_paid else {}
        n = await asyncio.to_thread(reactions.pool_refill, None, bot_id=bot_id,
                                    only_low=only_low, daily=daily, **extra)
        if n == 0:              # done, rig unreachable, or every prompt failed
            break
        made += n
        await _broadcast_pool_state(bot_id)
    return made


async def _reaction_pool_cycle() -> None:
    """One pass: sweep stale staging across all bots, run the nightly refill
    for each reaction-enabled bot, honour the low-water mark. Nightly = top-up,
    never discard — one-shot consumption already guarantees a picture can't
    repeat, so unfired images keep their turn."""
    if _shutting_down:
        return
    async with _pool_lock:
        # Sweep every pool on disk, even a disabled one — crash-stranded *.part
        # staging must not strand behind the toggle. (Fired images are never
        # swept: spent/<mood>/ is chat history now.)
        await asyncio.to_thread(reactions.pool_sweep, None)
        # Registry ↔ disk reconcile rides the same cadence: a regen that
        # strands a pack id heals within one cycle instead of refusing fires
        # until someone greps the journal.
        await asyncio.to_thread(reactions.heal_pack)

        # Each reactions-enabled bot fills its own shelf, on its own schedule:
        # per-bot refresh_hour, per-bot low-water mark, per-bot prompt bank. A
        # bot with no bank simply generates nothing. A pool whose source may bill per
        # picture (pool_pictures.needs_confirm) only runs the daily replacement of pictures
        # fired under that same source (its quota adds nothing fresh, and a debt kept under
        # another source is discarded): no low-water top-up, no fill without a confirm.
        for bot_id in reactions.reaction_bots():
            st = reactions.pool_load(bot_id)
            if not st.config.enabled:
                continue
            status = reactions.pool_status(bot_id)
            paid = bool(status.get("may_bill"))
            if status["due_daily"]:
                # Daily freshness run: today's quota (fresh images + fired
                # replacements), stamped by pool_refill once fully paid off.
                n = await _top_up_pool(max_rounds=12, bot_id=bot_id, daily=True)
                if reactions.pool_daily_done(bot_id):
                    log.info("reaction pool: daily refresh complete for %s (%d generated)", bot_id, n)
                elif n:
                    log.info("reaction pool: daily refresh progressed for %s (%d generated, "
                             "%d still owed)", bot_id, n,
                             sum(reactions.pool_status(bot_id)["daily_owed"].values()))
            elif status["needs_refill"] and not paid:
                n = await _top_up_pool(only_low=True, bot_id=bot_id)
                if n:
                    log.info("reaction pool: low-mood top-up for %s (%d generated, %d on hand)",
                             bot_id, n, reactions.pool_status(bot_id)["remaining"])
        await _broadcast_pool_state()


async def _broadcast_avatar_pool_state() -> None:
    """Push avatar-pool telemetry to the manager panel — one frame, every
    pool-enabled bot, each status object naming its own bot."""
    with contextlib.suppress(Exception):
        pools = {}
        for bid in avatar_pool.enabled_bots():
            # One bot's unreadable pool must not cost the others their frame.
            with contextlib.suppress(Exception):
                pools[bid] = avatar_pool.status(bid)
        await manager.broadcast({"type": "avatar_pool", "pools": pools})


async def _top_up_avatar_pool(max_rounds: int = 8, *, only_low: bool = False,
                              bot_id: str, confirm_paid: str = "",
                              paid_daily: bool = False) -> int:
    """Generate avatar pairs toward the target: refill rounds until the
    deficit is gone, the rig stops cooperating, or `max_rounds` is hit."""
    made = 0
    for _ in range(max_rounds):
        if _shutting_down:
            break
        extra: dict = {}
        if confirm_paid:
            extra["confirm_paid"] = confirm_paid
        if paid_daily:
            extra["paid_daily"] = True
        n = await asyncio.to_thread(avatar_pool.refill, None,
                                    bot_id=bot_id, only_low=only_low, **extra)
        if n == 0:
            break
        made += n
        await _broadcast_avatar_pool_state()
    return made


async def _avatar_pool_cycle() -> None:
    """One pass over the avatar pools — same shape as the reaction cycle:
    sweep stranded staging, nightly top-up per bot, honour the low-water
    mark. Shares _pool_lock with reactions so the rig never runs both fills
    at once."""
    if _shutting_down:
        return
    async with _pool_lock:
        await asyncio.to_thread(avatar_pool.sweep)
        for bot_id in avatar_pool.enabled_bots():
            st = avatar_pool.load_state(bot_id)
            if not st.config.enabled:
                continue
            if pool_pictures.needs_confirm(avatar_pool.pool_source(bot_id)):
                # A source that may bill per picture: the nightly run replaces at most the pairs
                # drawn while it was the pool's source, since the last run (a count kept under
                # another source is discarded); no low-water top-up, no fill to target.
                if avatar_pool.daily_due(bot_id):
                    owed = avatar_pool.start_paid_daily(bot_id)
                    n = await _top_up_avatar_pool(max_rounds=12, bot_id=bot_id, paid_daily=True)
                    if avatar_pool.paid_daily_done(bot_id):
                        avatar_pool.update_state(bot_id, owed=0)
                        avatar_pool.mark_daily(bot_id)
                    if n or owed:
                        log.info("avatar pool: paid nightly replacement for %s (%d of %d made)",
                                 bot_id, n, owed)
                continue
            if avatar_pool.daily_due(bot_id):
                n = await _top_up_avatar_pool(max_rounds=12, bot_id=bot_id)
                if not avatar_pool.deficit(bot_id):
                    avatar_pool.mark_daily(bot_id)
                    log.info("avatar pool: nightly refill complete for %s (%d generated)",
                             bot_id, n)
                elif n:
                    log.info("avatar pool: nightly refill progressed for %s (%d generated, "
                             "%d still owed)", bot_id, n, avatar_pool.deficit(bot_id))
            elif avatar_pool.needs_refill(bot_id):
                n = await _top_up_avatar_pool(only_low=True, bot_id=bot_id)
                if n:
                    log.info("avatar pool: low-water top-up for %s (%d generated)",
                             bot_id, n)
        await _broadcast_avatar_pool_state()


async def _reaction_pool_loop() -> None:
    """Keep the pools stocked (reactions AND avatar pairs). Wakes on a nudge,
    otherwise sweeps periodically.

    Deliberately lazy: with the image host unreachable every cycle is a no-op and the
    named pack carries on working, so a rig that's off never breaks reactions.
    """
    try:
        await asyncio.sleep(20)      # let startup settle before touching the rig
        while True:
            _pool_wake.clear()       # clear FIRST: a nudge during the cycle must survive
            try:
                await _reaction_pool_cycle()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("reaction pool cycle failed")
            try:
                await _avatar_pool_cycle()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("avatar pool cycle failed")
            # Backoff + alert (the VRAM-contention guard): after consecutive
            # refill failures (refusals, rig errors, vram-short blocks) the
            # loop backs off exponentially instead of tight-looping refused
            # calls, and shouts once the streak passes the alert threshold.
            consec = pool_guard.consecutive_failures()
            timeout = pool_guard.backoff_s(consec)
            if consec and consec >= pool_guard.ALERT_AFTER:
                # Name the cause instead of guessing between two. The old text
                # said "(VRAM contention or rig down)" on every streak, which
                # is how fourteen hours of a dead rig-side renderer read
                # identically to a busy GPU.
                stats = pool_guard.refill_failure_stats()
                log.error("POOL-REFILL-ALERT: %d consecutive refill failures "
                          "%s; next cycle in %ds — details: %s",
                          consec, stats["by_kind"] or "(no kinds recorded)",
                          int(timeout), stats["recent"][-1:])
            elif consec:
                log.warning("pool refill: %d consecutive failures; next cycle in %ds",
                            consec, int(timeout))
            with contextlib.suppress(asyncio.TimeoutError):
                await asyncio.wait_for(_pool_wake.wait(), timeout=timeout)
    except asyncio.CancelledError:
        pass


# --------------------------------------------------------------------------- #
# Core agent turn
# --------------------------------------------------------------------------- #


# --------------------------------------------------------------------------- #
# The transcript backstops, and when they are simply not there
#
# The watcher, the follower, the reconciler, the gap sweep and the mirror
# poller all read `~/.openclaw/agents/<bot>/sessions/*.jsonl`, indexed by
# `sessions.json`. OpenClaw 8.1 moved sessions into
# `agent/openclaw-agent.sqlite`; on such a host neither the index nor the
# transcripts exist, `resolve_session_file` always answers None, and every one
# of those paths does nothing — silently, and at a cost: `_follow_session`
# alone burns thirty two-second sleeps per turn polling for a file that will
# never appear.
#
# The code is NOT removed. A host that still has the files is still served by
# it, and deleting a whole redundant delivery path on the strength of one box's
# layout is how a "cleanup" becomes an outage. Instead it is PROBED once, said
# out loud once, reported in /api/health, and skipped while the socket — which
# on such a host is the only transport there is — is the one carrying replies.
# --------------------------------------------------------------------------- #

_transcript_backstop: dict[str, Any] = {"probed": False, "available": True}


def _probe_transcript_files() -> bool:
    """Does this host keep live session transcripts on disk at all?

    Deliberately about the STORE, not about one session: a brand-new session
    has no file yet on a host where the store exists, so probing a single
    lookup would call a healthy backstop dead.
    """
    try:
        for agent_dir in openclaw.OPENCLAW_AGENTS_DIR.iterdir():
            sessions = agent_dir / "sessions"
            if (sessions / "sessions.json").is_file():
                return True
            if any(sessions.glob("*.jsonl")):
                return True
    except OSError:
        pass
    return False


def _transcript_files_available() -> bool:
    if not _transcript_backstop["probed"]:
        _transcript_backstop["available"] = _probe_transcript_files()
        _transcript_backstop["probed"] = True
        if not _transcript_backstop["available"]:
            log.warning(
                "no OpenClaw session transcripts under %s — the file-based "
                "watcher/follower/reconciler/sweep backstops cannot run on "
                "this host (sessions moved into the agent sqlite in 8.1). "
                "The gateway socket is the delivery path; /api/health reports "
                "transcript_backstop=unavailable.",
                openclaw.OPENCLAW_AGENTS_DIR)
    return bool(_transcript_backstop["available"])


def _transcript_backstop_state() -> str:
    if not _transcript_backstop["probed"]:
        return "unprobed"
    return "available" if _transcript_backstop["available"] else "unavailable"


def _socket_delivery_live() -> bool:
    """Is the gateway socket the transport carrying replies right now?"""
    return (_gateway_router is not None
            and SETTINGS.gateway_ws in ("1", "true", "on", "yes"))


def _transcript_paths_dead() -> bool:
    """Skip a file backstop: there are no files, and the socket is delivering.

    Both halves matter. Without the socket, a host with no transcripts has no
    delivery path at all and the loops should still run (and still find
    nothing) rather than quietly stand down.
    """
    return not _transcript_files_available() and _socket_delivery_live()


async def _watch_progress(
    thread_id: str, bot_id: str, session_key: str, handoff: dict,
) -> None:
    """Tail the OpenClaw session transcript during a turn and broadcast
    progress items (thinking / tool calls) so the UI can show live activity
    inside the typing indicator. Cancelled when the turn completes.

    `handoff` receives {"path", "offset"} — the byte position of the next
    unconsumed line — so the post-turn follower can resume EXACTLY where this
    watcher stopped (a gap here would swallow fast subagent announces).
    """
    if _transcript_paths_dead():
        return
    offset: int | None = None
    path = openclaw.resolve_session_file(bot_id, session_key)
    if path is not None:
        with contextlib.suppress(OSError):
            offset = path.stat().st_size   # existing session: only new events
            # start_offset (set once) marks where THIS turn's content begins, so
            # the post-turn reconciler can re-scan the whole turn as a safety net.
            handoff["path"], handoff["offset"] = path, offset
            handoff.setdefault("start_offset", offset)
    buf = b""
    try:
        while True:
            await asyncio.sleep(1.0)
            if path is None:
                path = openclaw.resolve_session_file(bot_id, session_key)
                if path is None:
                    continue
                offset = 0                  # brand-new session: read from start
                handoff["path"] = path
                handoff.setdefault("start_offset", 0)
            try:
                size = path.stat().st_size
                if offset is not None and size < offset:
                    # File shrank (truncation/compaction/rotation) — a stale
                    # offset would skip every subsequent poll. Re-scan from the
                    # start; the shared dedup funnel absorbs any re-read text.
                    offset = 0
                    buf = b""
                if offset is None or size <= offset:
                    continue
                with path.open("rb") as f:
                    f.seek(offset)
                    chunk = f.read(size - offset)
                offset = size
            except OSError:
                continue
            buf += chunk
            lines = buf.split(b"\n")
            buf = lines.pop()               # keep any partial trailing line
            # Next-unconsumed-line position = consumed bytes minus the partial.
            handoff["path"], handoff["offset"] = path, offset - len(buf)
            for line in lines:
                for item in openclaw.parse_progress_line(line.decode("utf-8", "replace")):
                    # Assistant TEXT blocks are real messages, not just live
                    # progress: a multi-step turn narrates between tool calls and
                    # the CLI's final payload keeps only the LAST block. Capture
                    # every block in transcript order; run_agent_turn persists the
                    # intermediate ones (deduped) once the turn returns, so order
                    # is preserved and nothing the agent says is lost. Tool calls
                    # and thinking stay ephemeral (live panel only).
                    # What was thought before a text goes with that text.
                    if item.get("kind") == "thinking":
                        handoff.setdefault("thoughts", reasoning.Thoughts()).set(item["full_text"])
                        handoff["thoughts"].next()
                    if item.get("kind") == "text":
                        ft = item.get("full_text") or item.get("text") or ""
                        if _strip_reply_directive(_strip_no_reply(ft)).strip():
                            handoff.setdefault("texts", []).append(ft)
                            thoughts = handoff.pop("thoughts", None)
                            if thoughts:
                                handoff.setdefault("reasoning", {})[_canon_msg(ft)] = \
                                    reasoning.record(thoughts.text)
                    slim = {k: v for k, v in item.items() if k not in ("full_text", "reasoning")}
                    await manager.broadcast(
                        {"type": "progress", "thread_id": thread_id, "item": slim}
                    )
    except asyncio.CancelledError:
        pass


# --------------------------------------------------------------------------- #
# Post-turn session follower
#
# Agents often DELEGATE: the CLI turn returns "I sent Swift to grab that…",
# and the real answer arrives minutes later when the subagent announces back —
# but that follow-up is written only to the OpenClaw session transcript (the
# CLI has no delivery channel). Without this follower those replies are lost
# ("the agent responds on the OpenClaw side but nothing shows in the app").
# --------------------------------------------------------------------------- #

_followers: dict[str, asyncio.Task] = {}      # thread_id -> follower task
# How long to keep tailing a transcript after a turn returns.
#
# This was 30 minutes and it silently dropped whole answers. A delegated turn
# produces ZERO transcript bytes while it waits on a subagent, so the "silence"
# clock runs out during exactly the situation the follower exists for. Observed
# in the family chat on 2026-08-07: the gap between the turn's last transcript
# byte and the agent's resume was 1808.997s against a 1800s window — NINE
# SECONDS over. Seventeen assistant blocks, including the finished answer, never
# reached the chat, and the next message in the thread is a human asking "So....
# Did you forget to follow up?".
#
# The race is structural, not bad luck: the gateway's own subagent budget
# (subagents.runTimeoutSeconds) is also 1800s, so a subagent that uses its full
# allowance lands its announce at or after the follower's deadline BY
# CONSTRUCTION. The window must comfortably exceed it.
FOLLOW_WINDOW_S = 2 * 60 * 60                 # 2h — 4x the gateway subagent budget

# ...but a window is a poor primitive on its own, so the deadline is also
# extended by DisPatch-side activity, not only by transcript growth. A turn the
# user is still watching keeps its follower alive.
FOLLOW_IDLE_EXTEND_S = 30 * 60


def _stop_follower(thread_id: str) -> None:
    t = _followers.pop(thread_id, None)
    if t:
        t.cancel()


def _media_fingerprint(path_part: str) -> str:
    """Rewrite-stable token for a media directive path.

    Persisting turns [[media:/tmp/x.png]] into [[media:/media/<uuid>.png]], so a
    path-sensitive compare would re-deliver every media message as "new". The
    token bridges that by naming the ORIGIN — the path the bytes were ingested
    from — which both sides can produce: the transcript has it verbatim, and the
    served copy carries it in the origins ledger.

    This used to hash the file's bytes at both ends instead, which reads
    correct and is not: it silently stopped bridging the moment either end was
    deleted, and agents delete their scratch files constantly. A token must not
    depend on state that can vanish while the message it identifies persists.
    Distinct sources still get distinct tokens, so two captionless pictures in
    one turn cannot collide — the property the byte-hash was introduced for.

    Legacy rows ingested before the ledger existed have no recorded origin;
    they fall back to the served path, which is at least stable.
    """
    p = (path_part or "").strip()
    if p.startswith("/media/"):
        return f"src:{_media_origin_of(p) or p}"
    if p.startswith("file://"):
        p = p[len("file://"):]
    if p.startswith("~"):
        with contextlib.suppress(RuntimeError):
            p = str(Path(p).expanduser())
    return f"src:{p or '?'}"


def _media_norm(s: str) -> str:
    """Collapse whitespace and neutralise media-directive PATHS (keep captions).

    Persisting rewrites [[media:/local/path|cap]] to [[media:/media/<uuid>|cap]],
    so a path-sensitive compare would re-deliver media-only messages as "new".
    The path is replaced by a content fingerprint (NOT erased): erasing it made
    two distinct captionless images in one turn dedup-collide, silently dropping
    the second — violating the "nothing is ever dropped" guarantee.
    """
    s = " ".join(s.split())
    return _MEDIA_DIRECTIVE_RE.sub(
        lambda m: f"[[media:{_media_fingerprint(m.group(1))}{m.group(2) or ''}]]", s
    ).strip()


def _canon_msg(s: str) -> str:
    """Canonical key for an assistant message — used for dedup across the three
    delivery paths (synchronous CLI payload, in-turn narration, post-turn
    follower). Mirrors the transforms applied at persist time (NO_REPLY strip +
    reply-directive strip + media salvage + path-neutralised whitespace), so
    raw transcript text and already-persisted content compare equal. The
    directive strip runs BOTH anchored (the persist chokepoint's rule) and
    unanchored: the gateway WS transport redacts [[reply_to_current]] /
    [[reply_to:<id>]] anywhere in the text before delivering, while the
    transcript the legacy tail paths read keeps the token verbatim — the two
    recordings of one reply must key equal or both post.

    Scaffolding is stripped here as well as at persist time, so a message stored
    RAW before the sanitizer existed still compares equal to the same message
    re-read from the transcript today — otherwise every mirror backfill would
    re-post the sanitized twin of a message already in the thread.

    EVERY transform persisting applies has to appear here. The `:react:` strip
    did not, and so a reply that fired a reaction never matched its own stored
    copy: the gap sweep re-posted one short text reply five times
    in one morning. Adding a transform at the persist chokepoint without adding
    it here is the bug, not an oversight in the sweep — which is why the
    `[[pic:…]]` strip is here too.

    ``assume_files_exist`` because a key must be a pure function of the text:
    the salvage walk normally wraps a bare path only while the file exists,
    which made this key change when the agent deleted its scratch files — the
    third state-that-can-vanish drift, found auditing the first two.
    """
    return _media_norm(image_jobs.strip_pic_markers(
        reactions.strip_markers(_salvage_media_refs(
            openclaw_text.sanitize_assistant_visible_text(
                _strip_reply_directive_anywhere(
                    _strip_reply_directive(_strip_no_reply(s)))),
            assume_files_exist=True))))


# Memo for the whole-thread dedup scan. _canon_msg is half a dozen regex
# passes; the whole-thread branch runs it over EVERY assistant row for EVERY
# delivered message, so a backfill batch onto a long thread was quadratic work
# with not one await in it — the event loop stalled for the whole batch.
#
# Keyed by the raw content, which is exact: _canon_msg is a pure function of
# its text (that is the point of `assume_files_exist`), so a hit can never be
# stale, and a row whose content is later rewritten simply misses. Bounded, so
# a long-running process does not accumulate every message it has ever seen.
_canon_memo: OrderedDict[str, str] = OrderedDict()
_CANON_MEMO_MAX = 4096


def _canon_msg_cached(s: str) -> str:
    hit = _canon_memo.get(s)
    if hit is not None:
        _canon_memo.move_to_end(s)
        return hit
    out = _canon_msg(s)
    _canon_memo[s] = out
    while len(_canon_memo) > _CANON_MEMO_MAX:
        _canon_memo.popitem(last=False)
    return out


# --------------------------------------------------------------------------- #
# Drift-tolerant dedup (the abridged twin)
#
# The gateway WebSocket and the CLI/transcript-tail paths deliver the SAME
# reply as two genuinely different strings: the abridged copy is the complete
# copy with TRAILING content silently dropped (a whole paragraph, the MEDIA
# lines, the `:react:` emoji — live 2026-08-26: 1,148 vs 1,034 chars, the
# shorter a PREFIX of the longer). Exact `_canon_msg` equality keys them as
# distinct messages and both post. The helpers below make the dedup predicate
# tolerant to that drop; _is_twin is the ONE predicate used at every dedup
# chokepoint (in-memory _delivered, the DB trailing-run scan, and the 300s
# recent window), so a twin is recognised consistently everywhere.
# --------------------------------------------------------------------------- #

# A shared opening this long is a twin, not a coincidence. Kept deliberately
# short of the 80-char signature head: a genuine abridged twin usually drops
# a whole tail paragraph (hundreds of chars), while two DISTINCT replies
# sharing 60+ leading chars are vanishingly rare — and the pair that matters
# (the double-post) is the failure that actually happens, so the floor errs
# toward catching it. Below this, a shared prefix is treated as coincidence:
# "Done!" and "Done — more below." must never collide.
_TWIN_MIN_SHARED_PREFIX = 60


def _msg_signature(text: str) -> tuple[str, int]:
    """Stable structural fingerprint of a message, tolerant to trailing drop.

    ``(canonical_text[:80], media_directive_count)``: the two recordings of
    one reply share their leading 80 canonical characters and their media
    lines either survive or are dropped together, so a copy that differs
    from its twin ONLY in the dropped tail still matches — while genuinely
    different replies (different openings, or a different number of
    pictures) do not. ``media_directive_count`` counts ``MEDIA:`` and
    ``[[media:`` occurrences in the whole canonical text (the bare form only
    survives salvage when it was not a real file reference; counting both
    spellings keeps the two transports' recordings comparable either way).
    Input may be raw or already canonical (canonicalisation is idempotent).
    """
    canon = _canon_msg(text)
    return canon[:80], canon.count("MEDIA:") + canon.count("[[media:")


def _is_twin(a: str, b: str) -> bool:
    """True if two texts are the SAME reply recorded twice by the two
    transports — even when their canonical dedup keys differ.

    Two messages are duplicates (twins) when, within the dedup window:
      a. their canonical texts are exactly equal (the pre-existing rule), or
      b. the SHORTER canonical text is a PREFIX of the LONGER, with the
         shared prefix at least ``_TWIN_MIN_SHARED_PREFIX`` (60) chars — the
         abridged-copy shape, where the tail was cut cleanly, or
      c. they share the same ``_msg_signature`` — same leading 80 canonical
         chars AND the same media-directive count — AND the same media
         directives themselves (same picture refs). The ref identity is
         what keeps two DISTINCT captionless pictures posted in one turn
         apart: they share the long serving path for 80+ chars and both
         count one picture, so head+count alone would collapse them — the
         exact anti-collision property the media fingerprint exists for
         (test_two_captionless_images_in_one_turn_stay_distinct).

    FALSE-POSITIVE GUARD: a shared opening is coincidence, not truncation,
    below 60 chars, so two distinct one-liners that start alike never
    collide. Rule (c) is stricter still (80 chars + identical media); its
    accepted trade-off is that two genuinely DISTINCT replies sharing the
    first 80 canonical characters verbatim AND carrying the same pictures
    collapse to one — replies diverge within their opening sentence in
    practice, and the alternative (an abridged twin double-posting into the
    family chat) is the failure that actually happens. Inputs may be raw or
    already canonical.
    """
    # MEMOIZED, not recomputed. Both call sites already hand this function
    # canonical strings — the in-memory claim set stores keys, and the
    # whole-thread scan canonicalizes each row before comparing — so every
    # comparison was re-running half a dozen regex passes over text that was
    # already canonical, once per candidate, for every delivered message.
    ca, cb = _canon_msg_cached(a), _canon_msg_cached(b)
    if ca == cb:
        return True
    if len(ca) < _TWIN_MIN_SHARED_PREFIX or len(cb) < _TWIN_MIN_SHARED_PREFIX:
        return False
    shorter, longer = (ca, cb) if len(ca) <= len(cb) else (cb, ca)
    if longer.startswith(shorter):
        return True
    return (_msg_signature(ca) == _msg_signature(cb)
            and _media_refs(ca) == _media_refs(cb))


def _media_refs(canon: str) -> list[tuple[str, str]]:
    """The (path, caption) pairs of every media directive in canonical text.

    Two recordings of one reply carry the SAME picture references — a cut
    tail can drop them together or leave them together, it cannot swap them.
    Two distinct replies can share a count ("here's a picture" twice) but
    not the references, so ref identity is the discriminator that keeps
    same-count pairs apart without weakening the twin test.
    """
    return _MEDIA_DIRECTIVE_RE.findall(canon)


def _media_ref_count(text: str) -> int:
    """How many pictures this text would deliver, after salvage."""
    return _salvage_media_refs(text or "").count("[[media:")


def _prefer_richer_media_twin(text: str, candidates: list[str]) -> str:
    """Return the version of this block that still has its picture lines.

    ONE assistant block reaches the turn by several routes, and they do not
    always carry the same text: the gateway's reply payload has been observed
    dropping the agent's `MEDIA:/path` lines that the transcript kept. Dedup
    compares text and those two texts are genuinely different, so both posted —
    the reply appeared in the chat twice, 0.3s apart, once without its
    pictures. Downstream cannot fix that; by then they are two messages.

    So the choice is made HERE, where both versions are in hand, and only in
    the one direction that is unambiguous: same prose, and the candidate has
    pictures this text has lost. A payload that kept its own pictures, or whose
    prose differs at all, is returned untouched — this must never pick between
    two genuinely different messages.
    """
    if not text or not candidates or _media_ref_count(text):
        return text
    key = _presence_key(text)
    if not key:
        return text
    # Newest match wins. The payload being repaired is the turn's FINAL block;
    # a turn can say the same prose twice with different pictures ("Here you
    # go:" + image, twice), and taking the first match dressed the final
    # message in the earlier block's image while the narration loop posted the
    # later one — both pictures delivered, order swapped.
    for cand in reversed(candidates):
        if cand and _media_ref_count(cand) and _presence_key(cand) == key:
            return cand
    return text


def _settle_payload(payload, narrations: list[str]) -> tuple[str, str | None]:
    """One (text, media_url) per payload, settled against the transcript.

    When the twin substitution fires, the payload's own ``media_url`` is
    DROPPED: the gateway has been seen hoisting a block's picture into
    ``mediaUrl`` while cutting the MEDIA line from the text (live, 2026-07-31
    08:40:40 — the transcript copy carried the picture inline, the payload
    carried the same prose with the picture as media_url, and both posted).
    The chosen transcript text is the block's complete media record; keeping
    the attachment as well renders the same picture twice in one message.
    A payload with no matching twin keeps its media_url untouched — there it
    is the only copy of the picture.
    """
    text = payload.text or ""
    chosen = _prefer_richer_media_twin(text, narrations)
    if chosen != text and payload.media_url:
        return chosen, None
    return chosen, payload.media_url


# Source-less deliveries get a second, wider dedup horizon — the trailing-run
# scan only sees the CURRENT turn, and a legacy path can re-deliver an OLD
# turn's text. 300s is the trade-off: generous for the double-delivery it must
# catch (the two transports post the same reply seconds apart), tight enough
# that a legitimately repeated line ("Done!", "No new items today.") is
# normally turns/hours apart.
DEDUP_RECENT_WINDOW_S = 300


async def _is_duplicate_message(thread_id: str, text: str, *,
                                whole_thread: bool = False,
                                recent_window_s: float | None = None) -> MessageOut | None:
    """Return the already-posted message if `text` was posted *within the
    current turn* — as a duplicate OR as a drift-tolerant twin (see
    _is_twin: the gateway and transcript-tail transports record one reply
    with different text, the abridged copy being a prefix of the complete
    one). None when the text is new.

    Dedup must collapse the four redundant in-turn delivery sources (sync
    payload, narration, reconcile, follower) WITHOUT suppressing a message that
    is legitimately repeated in a later turn (e.g. a second "Done!" or "No new
    items today"). A turn produces a contiguous run of assistant messages after
    the user's message, so we compare ONLY against that trailing run
    (newest-first, stopping at the user row that opened the turn). A cross-turn
    repeat has the next user message in between, so it is no longer a duplicate
    and gets delivered — closing the silent-drop the persistent key set used to
    cause. Backstops the in-memory _delivered set across restarts / cold sets.

    A REACTION TRACE IS PART OF THE TURN, NOT ITS BOUNDARY. A reply that fires
    a reaction persists a `system` trace row right after itself, mid-turn; the
    scan used to stop at ANY non-assistant row, so once a trace landed, every
    reply above it was invisible to the scan and a cold-set redundant path
    (crash recovery, a WS backfill after restart) re-posted the reply that had
    just been celebrated. Only the trace is skipped — any OTHER system row
    keeps its boundary role, because in user-less mirror threads those rows
    are the only thing separating turns, and skipping them would let this
    window wrongly swallow a legitimately repeated daily line.

    ``whole_thread`` is for REPLAYS — deliveries that can lawfully sit behind
    later turns (the WS backfill after an outage). There the trailing run is
    the wrong window by construction, and the rule every other replay path uses
    (the transcript sweep, the mirror's truncation pass) applies: dedup against
    the entire thread.

    ``recent_window_s`` widens the search for SOURCE-LESS deliveries: when
    set, a matching assistant row ANYWHERE in the thread is a duplicate if it
    was posted within the last ``recent_window_s`` seconds. The trailing run
    above stops at the user row that opened the CURRENT turn, so it cannot see
    an OLD turn's text — and the in-memory key set is cleared at every turn
    start — which let a legacy re-delivery of an earlier turn (crashed-turn
    recovery, a follower that resumed late) double-post. Five minutes is
    generous for the double-delivery this exists to catch and tight enough
    that a legitimately repeated line is normally turns/hours apart. Trade-off:
    two genuinely separate identical lines inside the window collapse to one.
    Accepted: the re-post is the failure that actually happens, and 300s
    bounds the collateral. Deliveries WITH a source_id never take this path —
    identity dedup is the whole answer for them.

    Both sides go through the same canonicalisation as persisting (NO_REPLY
    strip + media salvage) so a repaired MEDIA:/path reply compares equal to
    itself. Twin detection is structural (same head / prefix / signature), so
    an abridged copy whose tail was dropped still matches its complete twin.

    Returns the MATCHED ROW, not a bool: the caller applies the authority rule
    (keep the longer/complete copy, suppress the shorter; equal length keeps
    the first) and may need the row's id to replace an abridged copy that was
    persisted before its complete twin arrived.
    """
    norm = _canon_msg(text)
    if whole_thread:
        # Memoised canon + a yield every so often: this scan is O(rows) per
        # delivered message and a backfill delivers many, so unbroken it held
        # the event loop for the length of the batch (nothing else — a WS
        # frame, a heartbeat, another thread's turn — ran meanwhile).
        for i, m in enumerate(await db.dump_messages(thread_id)):
            if i and not i % 200:
                await asyncio.sleep(0)
            if m.role == "assistant" and _is_twin(
                    norm, _canon_msg_cached(m.content or "")):
                return m
        return None
    # 40, not 10: a single multi-step turn can narrate many assistant blocks; the
    # trailing contiguous assistant run we compare against must be able to hold a
    # whole turn's worth so a within-turn repeat is still caught.
    msgs, _ = await db.list_messages(thread_id, limit=40)
    for m in reversed(msgs):              # newest -> oldest
        if m.role != "assistant":
            if (m.role == "system"
                    and (m.metadata or {}).get("kind") == "reaction"):
                continue                 # the turn's own trace, not a boundary
            break                        # reached the row that opened the turn
        if _is_twin(norm, _canon_msg(m.content or "")):
            return m
    if recent_window_s is not None:
        msgs, _ = await db.list_messages(thread_id, limit=200)
        for m in reversed(msgs):       # newest -> oldest (created_at, rowid)
            age = _iso_age_seconds(m.created_at)
            if age is not None and age > recent_window_s:
                break                  # this row and all below: outside the window
            if (age is not None and m.role == "assistant"
                    and _is_twin(norm, _canon_msg(m.content or ""))):
                return m
    return None


# --------------------------------------------------------------------------- #
# Unified assistant-text delivery (redundant paths, one dedup)
#
# Every assistant text message reaches DisPatch through ONE funnel, fed by FOUR
# redundant sources so a failure in any one still delivers:
#   1. synchronous CLI payload      (run_agent_turn)        — the final reply
#   2. in-turn narration            (_watch_progress)       — running commentary
#   3. post-turn reconciliation     (_reconcile_transcript) — re-scan the turn
#   4. post-turn follower           (_follow_session)       — late announces
# Dedup is layered: a bounded in-memory per-thread key set (reliable regardless
# of how many blocks a turn emits) backed by a DB recent-message check (survives
# restarts / the set being cold). Belt and suspenders — the user's #1 ask is
# that nothing the agent says is ever silently dropped.
# --------------------------------------------------------------------------- #

_delivered: dict[str, OrderedDict[str, None]] = {}
_DELIVERED_CAP = 256                          # recent keys kept per thread


def _mark_delivered(thread_id: str, key: str) -> None:
    d = _delivered.setdefault(thread_id, OrderedDict())
    d[key] = None
    d.move_to_end(key)
    while len(d) > _DELIVERED_CAP:
        d.popitem(last=False)


def _forget_thread_delivery(thread_id: str) -> None:
    _delivered.pop(thread_id, None)


#: One lock per thread around the delivery funnel. The dedup below is a
#: check-then-persist with awaits in between; two deliveries of ONE reply
#: arriving together (the turn's own reply, source-less, and the gateway
#: backfill, with a source_id) both passed their checks before either row
#: existed, and an 11,116-char reply posted twice on 2026-09-21. Serialised,
#: the second always sees the first's row.
_deliver_locks: defaultdict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
#: Threads whose delivery lock the CURRENT task already holds, so a delivery
#: made from inside a delivery (none today) cannot deadlock on itself.
_deliver_held: contextvars.ContextVar[frozenset[str]] = contextvars.ContextVar(
    "_deliver_held", default=frozenset())


async def _deliver_assistant_text(thread_id: str, text: str, **kw: Any
                                  ) -> MessageOut | None:
    """Serialise per thread, then run the funnel (see _deliver_unlocked)."""
    held = _deliver_held.get()
    if thread_id in held:
        return await _deliver_unlocked(thread_id, text, **kw)
    async with _deliver_locks[thread_id]:
        token = _deliver_held.set(held | {thread_id})
        try:
            return await _deliver_unlocked(thread_id, text, **kw)
        finally:
            _deliver_held.reset(token)


async def _deliver_unlocked(
    thread_id: str, text: str, *,
    metadata: dict | None = None, media_url: str | None = None,
    stream: bool = False, source_id: str | None = None,
    created_at: str | None = None, dedup_whole_thread: bool = False,
    dedup_recent_window: bool = True, provisional: str | bool | None = None,
) -> MessageOut | None:
    """The single funnel every assistant message passes through.

    Skips (returns None) when the text is empty after NO_REPLY-stripping and has
    no media, when it was already delivered (in-memory key OR a matching recent
    DB message — matching now includes drift-tolerant TWINS, see _is_twin, so
    an abridged copy of an already-posted reply is suppressed), or when the
    thread has been deleted. Otherwise persists + broadcasts (streamed for the
    visible final reply, instant for everything else) and records the key so
    the other redundant paths won't repeat it. When the complete copy arrives
    AFTER its abridged twin was already persisted (the gateway-vs-transcript
    ordering seen live), the abridged row is deleted and replaced by the
    complete one — never the other way round.

    ``dedup_recent_window`` gates the recent-window whole-thread check for
    source-less deliveries (see _is_duplicate_message). Deliberate recovery
    paths — the crashed-turn sweep — set it False: restoring a reply lost to
    a crash may legitimately repeat an earlier turn's words, and the window
    would eat the very message being recovered.

    ``provisional`` is passed through to :func:`_landing_frame` and decides
    which delivery may take over an open streaming bubble (see there).
    """
    # IDENTITY BEATS CONTENT. When the source has a stable id, that is the
    # answer: it does not care how far back the message was (content matching
    # only ever saw the trailing assistant run), and it never confuses a
    # legitimately repeated line — "Done.", "No new items today." — with a
    # repeat of the same line. Content heuristics remain below for /api/inject
    # and manual import, which have no source identity.
    if source_id and await db.source_id_seen(source_id):
        return None
    superseded: MessageOut | None = None
    has_media = bool(media_url) or "[[media:" in (text or "")
    # Emptiness is judged AFTER scaffolding removal, matching what actually gets
    # persisted: a transcript row that is nothing but a runtime-context block
    # sanitizes to "" and must post nothing rather than an empty bubble.
    if not openclaw_text.sanitize_assistant_visible_text(
            _strip_reply_directive(_strip_no_reply(text or ""))).strip() and not has_media \
            and not reasoning.only(metadata):
        return None
    key = _canon_msg(text) if (text or "").strip() else None
    # -----------------------------------------------------------------------
    #  WIPE FIX (2026-09-14). The content-based twin check used to apply to
    #  EVERY message — including ones with a stable source_id — and that
    #  closed on the live reply in this scenario:
    #
    #    1. Gateway detects a messageSeq gap (e.g. 2 -> 6), queues a backfill.
    #    2. Live path delivers the conversational reply at seq=6 inline.
    #    3. Backfill fires 6s later, walks history, persists items 3..5
    #       (each has its own source_id, each is a drift-tolerant LONGER twin
    #       of the live reply — they share >60 chars of opening).
    #    4. The NEXT backfilled message's whole-thread scan matches the live
    #       reply in the trailing run; "live longer → superseded" then DELETES
    #       the live reply via db.delete_message().
    #
    #  Symptom: reply in the UI, then gone minutes later, row missing from
    #  `messages`. Log shows the jump + backfill.
    #
    #  The comment at gateway_router._backfill says "every message carries a
    #  stable id, so re-delivering one already stored is a no-op" — that is
    #  the original design, and identity is enough for any source_id message.
    #  Source-less deliveries (/api/inject, legacy transcript tail) still
    #  need the content check (see test_double_post_fix.py).
    #
    #  Skipping the content-based twin check here, in-memory and DB, for
    #  messages WITH a source_id, closes the wipe with no other change.
    #  Reversible: a one-line revert — drop `and not source_id` from both
    #  clauses — restores the old behaviour exactly.
    # -----------------------------------------------------------------------
    if key:
        if not source_id:
            # Twin-aware in-memory dedup (see _is_twin): the two transports record
            # ONE reply with different text (the abridged copy is the complete copy
            # with its tail dropped), so exact-key equality lets the twin through.
            # Compare structurally and apply the AUTHORITY RULE: on a duplicate the
            # LONGER (complete/gateway) copy wins, equal length keeps the first,
            # and the complete copy is never suppressed.
            claims = _delivered.get(thread_id)
            if claims:
                for stored in list(claims):
                    if _is_twin(key, stored):
                        if len(key) <= len(stored):
                            # Shorter (or equal) twin of an already-delivered
                            # message: the abridged copy arriving after the
                            # complete one. Suppress it.
                            return None
                        # The COMPLETE copy arriving after an abridged twin was
                        # already delivered. Never suppress the complete copy:
                        # drop the shorter claim so this message persists — the
                        # DB check below then finds the abridged row and replaces
                        # it with this one, leaving exactly one post.
                        claims.pop(stored, None)
                        break
        # Claim BEFORE any await: two sources delivering the same text can
        # otherwise both pass the checks below and double-post. Released on
        # failure so a transient error can't permanently drop the message.
        # Source-id messages claim the same way so a follow-up cold-set
        # source-less delivery in the same process still finds them.
        _mark_delivered(thread_id, key)
    try:
        # Content-based dedup. The in-memory twin check above is already
        # skipped for source-id'd messages (its `_is_twin` would
        # otherwise mis-identify a fresh reply that happens to share
        # 60+ chars with an older source-id'd one as the same message).
        #
        # The DB layer does the same work — except for source-id'd
        # messages it ALSO post-filters by the existing row's source_id:
        # the row is the SAME message (drop or supersede) only when it
        # has no source_id (CLI / manual import of the same text) OR
        # its source_id is the same as mine (the same gateway event
        # arriving twice). Otherwise it is a different message with a
        # coincidentally shared prefix — the wipe — and we persist.
        if key:
            existing = await _is_duplicate_message(
                thread_id, text, whole_thread=dedup_whole_thread,
                recent_window_s=(None if source_id or not dedup_recent_window
                                 else DEDUP_RECENT_WINDOW_S))
            if existing is not None:
                if source_id:
                    # MessageOut doesn't carry source_id (deliberately — it
                    # would leak onto the wire). Pull just that one column
                    # for the identity comparison; the wipe-fix path is
                    # rare-race so the extra round-trip is fine.
                    existing_source_id = await db.get_message_source_id(
                        existing.id)
                    same_message = (
                        existing_source_id is None
                        or existing_source_id == source_id
                    )
                    if not same_message:
                        existing = None
                if existing is not None:
                    if len(key) <= len(_canon_msg_cached(existing.content or "")):
                        # The copy that came first may be the one without the thinking (a
                        # turn's own reply carries none, the gateway's event does).
                        thought = reasoning.of(metadata)
                        if thought and not reasoning.of(existing.metadata):
                            fresh = await db.merge_message_metadata(existing.id, {"reasoning": thought})
                            if fresh:
                                await _broadcast_message_update(fresh, thread_id)
                        return None            # shorter/equal twin — keep the
                                               # longer/earlier copy; keep the claim
                    # Upgrade: the ABRIDGED copy was persisted first; the complete
                    # copy arriving now replaces it so exactly one post remains.
                    # THE REPLACEMENT IS WRITTEN FIRST. Deleting the abridged row
                    # up here and then persisting meant every failure in between —
                    # a closed database, a thread deleted mid-flight, the persist
                    # chokepoint deciding the message was all-marker — left the
                    # thread with NEITHER copy: a reply the family had already read
                    # vanishing to repair a duplicate.
                    superseded = existing
        if not await db.get_thread(thread_id):
            return None                        # thread deleted mid-flight
        if stream:
            msg = await _persist_and_stream_message(
                thread_id, "assistant", text, media_url=media_url,
                metadata=metadata, source_id=source_id,
                created_at=created_at, provisional=provisional,
                origin=_reply_origin(thread_id, metadata, created_at))
        else:
            msg = await _persist_and_broadcast_message(
                thread_id, "assistant", text, media_url=media_url,
                metadata=metadata, source_id=source_id, created_at=created_at,
                provisional=provisional,
                origin=_reply_origin(thread_id, metadata, created_at))
        # Only once the complete copy is genuinely on disk. `msg` can be an
        # unpersisted placeholder (an all-marker reply), and retiring the old
        # row for one of those would delete a message and post nothing.
        if superseded is not None and await db.get_message(msg.id) is not None:
            await db.delete_message(superseded.id)
            await manager.broadcast({
                "type": "message_deleted",
                "thread_id": thread_id,
                "bot_id": await _bot_of_thread(thread_id),
                "message_id": superseded.id,
            })
        # The streamed path returned straight out of here, so a thread's
        # preview, unread count and ordering did not move for the ONE message
        # type that matters most: the agent's final reply.
        await _broadcast_thread_update(thread_id)
        return msg
    except BaseException:
        if key:
            _delivered.get(thread_id, OrderedDict()).pop(key, None)
        raise


async def _reconcile_transcript(
    thread_id: str, bot_id: str, session_key: str, handoff: dict,
    session_id: str | None = None,
) -> list[MessageOut]:
    """Safety net: re-read the turn's transcript window from scratch and deliver
    any assistant text block the in-turn watcher missed (e.g. it resolved the
    session file late). Independent of handoff["texts"] — it re-resolves and
    re-parses the file — so it covers watcher gaps the live path can't. Deduped
    by the shared funnel, so it never double-posts what was already delivered.

    Prefers the authoritative path built from the CLI reply's exact sessionId
    (race-free) over the index lookup, which can lag for a brand-new session.
    """
    if _transcript_paths_dead():
        return []
    by_id = openclaw.session_file_by_id(bot_id, session_id) if session_id else None
    path = by_id or handoff.get("path") or openclaw.resolve_session_file(bot_id, session_key)
    if path is None:
        return []
    start = handoff.get("start_offset", 0)
    # If we fell back to the authoritative-by-id file but the watcher tracked a
    # different (or no) file, the saved offset doesn't apply — re-scan whole file
    # (the shared funnel dedups, so re-reading already-delivered text is free).
    if by_id is not None and handoff.get("path") != by_id:
        start = 0
    try:
        with path.open("rb") as f:
            f.seek(start)
            data = f.read()
    except OSError:
        return []
    out: list[MessageOut] = []
    for line in data.split(b"\n"):
        if not line.strip():
            continue
        for item in openclaw.parse_progress_line(line.decode("utf-8", "replace")):
            if item.get("kind") != "text":
                continue
            txt = item.get("full_text") or item.get("text") or ""
            thought = reasoning.record(item.get("reasoning") or "")
            msg = await _deliver_assistant_text(
                thread_id, txt, metadata={"reasoning": thought} if thought else None)
            if msg:
                log.info("transcript reconcile recovered a message (%s/%s)",
                         bot_id, thread_id)
                out.append(msg)
    return out


async def _follow_session(
    thread_id: str, bot_id: str, session_key: str,
    path: Path | None = None, offset: int | None = None,
    session_id: str | None = None,
) -> None:
    """Tail the transcript AFTER a turn; deliver late assistant messages.

    `path`/`offset` come from the in-turn watcher's handoff so there is NO gap:
    a subagent announce can land seconds after the CLI returns, and any reads
    skipped here would lose it. The turn's own reply may be re-read — the
    duplicate check filters it (it was just persisted to the thread).
    """
    # No transcripts on this host: the polling loop below would sleep 30x2s
    # per turn re-resolving a file that cannot exist.
    if _transcript_paths_dead():
        return
    if path is None and session_id:
        path = openclaw.session_file_by_id(bot_id, session_id)
    if path is None:
        # Poll for the transcript: a brand-new session's file/index can lag the
        # CLI return by seconds. Giving up immediately (the old behaviour) lost
        # late delegated answers — the exact "replies on OpenClaw side, nothing
        # in the app" bug. Re-resolve a few times before conceding.
        for _ in range(30):                      # ~60s at 2s/poll
            await asyncio.sleep(2.0)
            if not await db.get_thread(thread_id):
                return
            path = (openclaw.session_file_by_id(bot_id, session_id) if session_id
                    else None) or openclaw.resolve_session_file(bot_id, session_key)
            if path is not None:
                break
        if path is None:
            return
        offset = 0      # resolved late → scan from the start (dedup guards repeats)
    if offset is None:
        offset = 0
    deadline = asyncio.get_event_loop().time() + FOLLOW_WINDOW_S
    buf = b""
    try:
        while asyncio.get_event_loop().time() < deadline:
            await asyncio.sleep(2.0)
            try:
                size = path.stat().st_size
                if size < offset:
                    # Shrunk file (truncation/compaction/rotation): reset and
                    # re-scan — the dedup funnel filters anything re-read.
                    offset = 0
                    buf = b""
                if size <= offset:
                    continue
                with path.open("rb") as f:
                    f.seek(offset)
                    chunk = f.read(size - offset)
                offset = size
            except OSError:
                continue
            deadline = asyncio.get_event_loop().time() + FOLLOW_WINDOW_S  # activity extends
            buf += chunk
            lines = buf.split(b"\n")
            buf = lines.pop()
            for line in lines:
                for item in openclaw.parse_progress_line(line.decode("utf-8", "replace")):
                    if item.get("kind") != "text":
                        continue
                    text = item.get("full_text") or item.get("text") or ""
                    if not await db.get_thread(thread_id):
                        return                      # thread deleted — stop
                    thought = reasoning.record(item.get("reasoning") or "")
                    msg = await _deliver_assistant_text(
                        thread_id, text, metadata={
                            "followup": True, **({"reasoning": thought} if thought else {})})
                    if msg:
                        log.info("follow-up delivery (%s/%s): %d chars",
                                 bot_id, thread_id, len(text))
    except asyncio.CancelledError:
        pass
    finally:
        # Only deregister OURSELVES. A cancelled predecessor's finally runs a
        # tick after its replacement registered — an unconditional pop would
        # orphan the new follower (unfindable, uncancellable → duplicates).
        if _followers.get(thread_id) is asyncio.current_task():
            _followers.pop(thread_id, None)


# --------------------------------------------------------------------------- #
# Transcript bridge + disaster recovery
#
# The OpenClaw .jsonl transcripts are an independent SECOND copy of every
# conversation. These helpers turn that copy back into DisPatch messages on
# demand — covering anything the live funnel never delivered (downtime, late
# delegation, a crash mid-turn) — and power the startup self-heal.
# --------------------------------------------------------------------------- #


# --------------------------------------------------------------------------- #
# Native gateway transport
#
# The transcript followers each watch a WINDOW of a file the gateway has already
# written. This path is told, by the writer, the moment the write happens. The
# wiring below is deliberately thin: resolve which thread, hand the text to the
# same funnel every other path uses, and keep a log of what it did.
# --------------------------------------------------------------------------- #

_gateway_client: gateway_ws.GatewayClient | None = None
_gateway_router: gateway_router.SessionRouter | None = None
# When the router's counters started counting. They live in memory, so a zero
# means nothing without the window it covers — see /api/health's gateway_ws.
_gateway_ws_since: str | None = None
_gateway_shadow_log: list[dict] = []
GATEWAY_SHADOW_MAX = 2000        # bounded: this runs for days, memory does not


async def _gateway_resolve_thread(session_key: str) -> tuple[str, str] | None:
    """Which DisPatch thread does this gateway session belong to?

    The mapping is by CONSTRUCTION, not by a stored column: DisPatch dispatches
    a turn as ``agent:<bot_id>:<thread_id>``, so the thread id is recoverable
    from the key. Verified against live data — thread ``daily-main-2026-08-09``
    and session ``agent:main:daily-main-2026-08-09`` are the same conversation.

    Returns None for anything that is not ours, which is MOST events: the
    subscription is a firehose over every session on the box, including cron
    jobs, subagents and other tools. None is the normal answer, not an error.
    """
    if not session_key.startswith("agent:"):
        return None                     # 'main' and friends stay with the mirror
    parts = session_key.split(":", 2)
    if len(parts) != 3:
        return None
    _, bot_id, tag = parts
    if not tag or ":" in tag:
        return None                     # 'agent:scout:subagent:…' is not a thread
    # MUTED STAYS MUTED. Deleting a mirrored thread means "never show me this
    # conversation again" — a promise made by the old transport that the new one
    # would otherwise break by re-importing everything on its first connect.
    # The mirror's key is "<bot>|<session key>", both lowercased; looking it up
    # by the bare session key silently matched nothing and the guard did nothing.
    state = _load_mirror_state()
    ent = (state.get("sessions") or {}).get(f"{bot_id.lower()}|{session_key.lower()}")
    if isinstance(ent, dict) and ent.get("status") == "muted":
        return None
    # CASE. The gateway lowercases whole session keys; DisPatch thread ids and
    # bot ids are mixed case — thread 'daily-Scout-2026-07-12' arrives as
    # 'agent:scout:daily-scout-2026-07-12'. An exact-match lookup answers None and
    # the reply is dropped with no error, which is the failure this transport is
    # meant to remove. resolve_thread_id matches COLLATE NOCASE.
    real_tid = await db.resolve_thread_id(tag)
    if real_tid is None and tag in ("main", bot_id.lower()):
        # An agent's own main session is shown as the 'gw-main-<bot>' thread.
        real_tid = await db.resolve_thread_id(f"gw-main-{bot_id.lower()}")
    if real_tid is None:
        return None                     # not a DisPatch conversation
    thread = await db.get_thread(real_tid)
    if thread is None:
        return None
    # The tag is only unique within a bot. Without this check any session whose
    # tag happens to equal one of our thread ids routes into that thread — and
    # that is not hypothetical: a live gateway session was routable into the
    # staging database on the day this was written.
    #
    # `bot_id` here is the SESSION KEY's agent segment — the OpenClaw agent id
    # the turn actually ran on — which is only the same string as the
    # thread's own DisPatch bot id when that bot has no `agent:` override
    # (config.Bot.agent_id). A bot `tracker` with `agent: helper` dispatches as
    # `agent:helper:<thread_id>`, so comparing the raw thread.bot_id ("tracker")
    # against the session's "helper" would always mismatch and silently drop
    # every reply in that thread. Resolve the thread's bot's effective agent
    # id and compare against THAT instead.
    thread_bot_id = getattr(thread, "bot_id", "") or ""
    thread_bot_cfg = config.get_bot(thread_bot_id)
    thread_agent_id = thread_bot_cfg.agent_id if thread_bot_cfg else thread_bot_id
    if thread_agent_id.lower() != bot_id.lower():
        return None
    return real_tid, (thread_bot_id or bot_id)


async def _gateway_shadow_deliver(thread_id: str, text: str, *,
                                  source_id: str | None, created_at: str | None,
                                  bot_id: str | None, live: bool = True,
                                  thought: dict | None = None) -> Any:
    """Record what WOULD have been delivered. Persist nothing, broadcast nothing.

    A separate function, not a branch inside the live one, so a shadow router
    holds no reference to anything that can write. Inertness that depends on a
    string comparison at call time is one typo from a live delivery — and three
    of the four values someone might reasonably type for "on" meant LIVE.
    """
    if len(_gateway_shadow_log) < GATEWAY_SHADOW_MAX:
        _gateway_shadow_log.append({
            "at": datetime.now(UTC).isoformat(),
            "thread_id": thread_id, "source_id": source_id,
            "created_at": created_at, "bot_id": bot_id, "live": live,
            "chars": len(text), "text": text[:400],
            # The one failure that is invisible everywhere else.
            "truncated": gateway_ws.GatewayClient.looks_truncated(text),
        })
    log.info("gateway-ws SHADOW would deliver %d chars to %s (%s)",
             len(text), thread_id, source_id)
    # Truthy on purpose: the router reads the return value to decide whether a
    # backfill actually landed anything, and a shadow run that always answered
    # None would report every repair as a no-op — the comparison run's numbers
    # have to mean the same thing as the live one's.
    return {"shadow": True, "thread_id": thread_id, "source_id": source_id}


async def _gateway_deliver(thread_id: str, text: str, *, source_id: str | None,
                           created_at: str | None, bot_id: str | None,
                           live: bool = True, thought: dict | None = None) -> Any:
    """Hand a gateway-sourced reply to the one funnel every path shares.

    A NON-live delivery (the router's gap/reconnect backfill) is history being
    replayed, and gets the same treatment as every other replay path:

    - it dedups against the WHOLE thread, not the trailing run. During an
      outage the CLI paths keep delivering — with no gw source_id recorded —
      so identity dedup finds nothing on backfill, and once a later turn's
      user row sits above the replayed reply the trailing-run scan cannot see
      it either: every turn of a multi-turn outage but the last re-posted.
    - it is marked ``followup`` so the persist chokepoint holds its `:react:`
      markers to the replay rule: fire only when ``created_at`` proves the
      reply is fresh (REACTION_REPLAY_FRESH_S). A dated seq-gap backfill from
      seconds ago is a live reply on a slower road and still pops; an old or
      undated replay stays silent — the sweep learned that rule the day a
      replay popped two spent pool images on every device in the house.
    """
    # RETURNS the persisted row, or None when the funnel recognised the message
    # as one the thread already has. The router counts on that distinction to
    # tell a repair that recovered a lost reply from one that found nothing
    # missing (the normal outcome of a tool-call seq gap).
    return await _deliver_assistant_text(
        thread_id, text, source_id=source_id, created_at=created_at,
        metadata={**({} if live else {"followup": True}),
                  **({"reasoning": thought} if thought else {})} or None,
        dedup_whole_thread=not live)


# --------------------------------------------------------------------------- #
# In-flight runs
#
# A turn dispatched over the socket and ACCEPTED keeps running on the gateway
# even if our connection dies a millisecond later. Its reply is emitted to a
# subscription that no longer exists — there is no queue and no replay — so
# unless we can name the run afterwards it is simply gone, and the family sees
# a thread that thought for a while and then said nothing.
#
# The id is the `idempotencyKey` we chose, which the gateway adopts verbatim as
# the runId (principal.ts: `const runId = request.idempotencyKey`). That is what
# makes `agent.wait` and the delta stream addressable at all.
# --------------------------------------------------------------------------- #

class _InflightRun(NamedTuple):
    run_id: str
    session_key: str
    thread_id: str
    bot_id: str
    started: float


_inflight_runs: dict[str, _InflightRun] = {}

# How long an entry may sit before it is assumed dead. Longer than the turn
# timeout, because the entry's whole purpose is to outlive the turn that
# created it when the connection does not.
INFLIGHT_TTL_S = 3600.0


def _inflight_register(run: _InflightRun) -> None:
    _expire_inflight()
    _inflight_runs[run.run_id] = run


def _inflight_done(run_id: str) -> None:
    _inflight_runs.pop(run_id, None)


def _expire_inflight() -> None:
    """Drop entries older than the TTL.

    A run whose socket died and whose `agent.wait` never answered would
    otherwise be re-chased on every reconnect for the life of the process.
    """
    cutoff = time.time() - INFLIGHT_TTL_S
    for run_id, run in list(_inflight_runs.items()):
        if run.started < cutoff:
            _inflight_runs.pop(run_id, None)


async def _recover_inflight_runs(client, router) -> None:
    """After a reconnect: ask about every run we lost track of, then repair.

    WHATEVER `agent.wait` ANSWERS, THE BACKFILL RUNS. "The run finished" is not
    "the reply was delivered" — it finished into a subscription that had gone
    away, which is the entire reason we are here. The wait is what stops us
    repairing a turn that is still mid-sentence; the backfill is what actually
    recovers the words.
    """
    _expire_inflight()
    runs = list(_inflight_runs.values())
    if not runs:
        return
    log.info("gateway-ws reconnect: chasing %d in-flight run(s)", len(runs))
    for run in runs:
        with contextlib.suppress(Exception):
            await client.agent_wait(run.run_id, timeout_ms=30_000)
        try:
            # `force`: a turn accepted just before the drop has no seq cursor
            # at all, and resync used to skip exactly those sessions —
            # declining to repair the one case it exists for.
            await router.catch_up(run.session_key, force=True)
        except Exception:
            log.exception("gateway-ws catch-up failed for %s", run.session_key)


async def _gateway_ws_start() -> None:
    """Bring the native transport up, if it is switched on."""
    global _gateway_client, _gateway_router
    mode = SETTINGS.gateway_ws
    live = mode in ("1", "true", "on", "yes")
    if not live and mode != "shadow":
        return
    router = gateway_router.SessionRouter(
        _gateway_resolve_thread,
        _gateway_deliver if live else _gateway_shadow_deliver,
        # SHADOW MODE BROADCASTS NOTHING. A shadow run exists to compare what
        # the transport WOULD do against the live path; a shadow that painted
        # provisional bubbles onto the family's screens would not be a shadow.
        broadcast=(manager.broadcast if live else None),
        sanitize=_sanitize_delta,
        open_stream=_open_provisional,
        close_stream=_close_provisional,
        stream_open=_provisional_open)

    async def _on_event(event: str, payload: dict) -> None:
        # This must not raise. An exception here kills the reader task and the
        # transport goes silent while looking perfectly healthy — the precise
        # failure shape this module was written to end.
        try:
            await router.handle(event, payload)
        except Exception:
            log.exception("gateway-ws handler failed on %r", event)

    # subscribe_sessions runs on EVERY connect, from inside the client, so a
    # reconnect cannot leave us connected-but-deaf. resync_known then backfills
    # anything emitted while the socket was down (no-op on first connect, since
    # there are no cursors yet). Both are wrapped so a hiccup in either cannot
    # kill the connect path — the legacy transcript sweep remains the backstop.
    async def _on_connect() -> None:
        try:
            await client.subscribe_sessions()
        except Exception:
            log.exception("gateway-ws subscribe on connect failed")
        # Per-session subscriptions die with the socket exactly like the global
        # one. Re-established here, from the client's own set, so a reconnect
        # cannot leave us connected and receiving transcript events but no
        # deltas — the shape of failure that looks completely healthy.
        try:
            await client.resubscribe_sessions()
        except Exception:
            log.exception("gateway-ws per-session resubscribe failed")
        try:
            await router.resync_known()
        except Exception:
            log.exception("gateway-ws resync on reconnect failed")
        # NOT INSIDE THE HANDLER, AND NOT AWAITED HERE. `agent.wait` is a
        # `call()`, and _on_connect runs before the reader is draining
        # responses for the connection it belongs to; awaiting one here would
        # deadlock the connect path for the whole request timeout. It is also
        # a wait, by definition — the connect path must not sit on it.
        _track(asyncio.create_task(_recover_inflight_runs(client, router)))

    client = gateway_ws.GatewayClient(_on_event)
    client._on_connect = _on_connect
    router._client = client
    _gateway_client, _gateway_router = client, router
    globals()["_gateway_ws_since"] = now_iso()
    await client.start()
    try:
        await asyncio.wait_for(client.connected.wait(), timeout=20)
    except TimeoutError:
        # Not fatal: the client keeps retrying and subscribes itself when it
        # lands. Returning here used to leave it silently inert.
        # At boot the gateway routinely takes ~70 s to be ready (the unit
        # ordering is After=, not readiness), so this was an ERROR on every
        # start followed by "gateway connected" a minute later. A warning
        # while we are young; an error once the process has been up a while.
        young = (datetime.now(UTC) - _PROCESS_STARTED_AT).total_seconds() < 120
        (log.warning if young else log.error)(
            "gateway-ws: no connection after 20s — still retrying")
    log.warning("gateway-ws ACTIVE in %s mode", "LIVE" if live else "SHADOW")


async def _gateway_ws_stop() -> None:
    # Repairs first, socket second. A queued gap repair is a deferred task; if
    # the loop goes away underneath it the repair simply never happens and the
    # only trace is a counter that was already incremented — a fix that reports
    # itself done. Draining it here is bounded (one history read per session
    # that saw a gap) and the socket is still up to serve it.
    if _gateway_router is not None:
        with contextlib.suppress(Exception):
            await asyncio.wait_for(_gateway_router.flush_gaps(), timeout=10)
        with contextlib.suppress(Exception):
            await asyncio.wait_for(_gateway_router.drain_detached(), timeout=10)
        # Shutdown must never raise: whatever state the transport is in, the
        # app still has to come down cleanly.
        with contextlib.suppress(Exception):
            _gateway_router.cancel_streams()
    if _gateway_client is not None:
        with contextlib.suppress(Exception):
            await _gateway_client.stop()


# How often to sweep for answers the live paths missed, and how far back.
GAP_SWEEP_EVERY_S = 10 * 60
GAP_SWEEP_LOOKBACK_H = 48


async def _gap_sweep_loop() -> None:
    """Deliver answers that every live path missed.

    THE BACKSTOP. The watcher, the reconciler and the follower each cover a
    window, and a window can always be missed — the follower's was missed by
    NINE SECONDS on 2026-08-07 and seventeen assistant blocks, including the
    finished answer, never reached the chat. Widening a window makes that
    rarer; it cannot make it impossible, because the thing being waited for has
    no bound.

    So this does not wait at all. It periodically compares each recent thread's
    transcript against what is actually in the database and imports the
    difference. _import_transcript_messages dedups against the WHOLE thread
    history, so a sweep that finds nothing new writes nothing — running it
    often is cheap and running it twice is harmless.

    Deliberately conservative: recent threads only, never a crashed-turn
    import (that is startup recovery's job, with different dedup rules), and
    every failure is swallowed per-thread so one bad transcript cannot stop
    the sweep for everyone.
    """
    await asyncio.sleep(60)                      # let startup settle
    if _transcript_paths_dead():
        log.info("gap sweep stood down: no transcripts on this host and the "
                 "gateway socket is delivering")
        return
    while True:
        try:
            cutoff = (datetime.now(UTC)
                      - timedelta(hours=GAP_SWEEP_LOOKBACK_H)).isoformat()
            threads = await db.all_threads(include_archived=False)
            recent = [t for t in threads if (t.updated_at or "") >= cutoff]
            filled = 0
            for t in recent:
                try:
                    n = await _import_transcript_messages(
                        t.id, t.bot_id, mark_followup=True)
                except Exception:
                    log.debug("gap sweep: %s failed", t.id, exc_info=True)
                    continue
                if n:
                    filled += n
                    log.warning(
                        "gap sweep recovered %d message(s) for %s/%s — a live "
                        "delivery path missed them", n, t.bot_id, t.id)
            if filled:
                log.warning("gap sweep: %d message(s) recovered this pass", filled)
        except Exception:
            log.exception("gap sweep loop error")
        await asyncio.sleep(GAP_SWEEP_EVERY_S)


def _iso_from_transcript_ts(ts) -> str | None:
    """A transcript item's timestamp, in the exact spelling now_iso() uses.

    The DB honours a supplied created_at precisely so a recovered answer files
    where the conversation actually happened — but the sweep never SUPPLIED
    one, so every swept answer was stamped "now" anyway (observed on the
    sweep's first live run: 41 messages from three different days all landed
    at once, timestamped today). Message lines stamp `timestamp` as ISO-8601
    with a Z suffix (verified against live session files); created_at sorts as
    a STRING, so the Z spelling must be normalised to the +00:00 one or a
    same-second pair of rows from the two sources can interleave wrongly.
    Older trajectory-style lines carry epoch milliseconds; both are accepted,
    anything else falls back to now (late but ordered).
    """
    if isinstance(ts, (int, float)) and ts > 0:
        with contextlib.suppress(ValueError, OSError, OverflowError):
            return datetime.fromtimestamp(ts / 1000, tz=UTC).isoformat()
        return None
    if not ts or not isinstance(ts, str):
        return None
    with contextlib.suppress(ValueError):
        return datetime.fromisoformat(
            ts.replace("Z", "+00:00")).astimezone(UTC).isoformat()
    return None


async def _import_transcript_messages(
    thread_id: str, bot_id: str, *, session_id: str | None = None,
    mark_followup: bool = False, crashed_turn: bool = False,
) -> int:
    """Idempotently re-deliver every assistant text block from a thread's
    transcript into the DB. Returns the count newly imported.

    Genuinely idempotent across MULTI-TURN threads: a transcript holds every turn
    of the session, but the live funnel's in-turn dedup (_is_duplicate_message)
    only compares against the trailing assistant run, so earlier-turn replies
    would re-append as duplicates here. We therefore dedup against the WHOLE
    thread history (the same canonical-key set the transcript viewer uses), so
    re-running only fills genuine gaps. The trailing-run dedup is kept for the
    live in-turn paths, which legitimately allow cross-turn repeats.

    ``crashed_turn`` (startup recovery of a thread stranded in 'thinking'):
    the LAST turn's items — everything after the transcript's final user
    message — skip the whole-history set and use only the live trailing-run
    dedup. A crash-lost reply that happens to repeat an earlier message in a
    long thread ("Done.", "No new items today.") is then still recovered,
    while earlier-turn replies keep the whole-history dedup and never
    re-import. The manual /api/recover sweep keeps whole-history dedup for
    everything (its job is idempotent gap-filling, not turn recovery).

    IDENTITY OVER TEXT. Text matching is the fallback, not the guarantee: an
    item this function has already CONSIDERED — delivered, or found already in
    the thread — is recorded and never looked at again. Two separate drifts
    between the canonical key and what persisting stores each turned this
    backstop into a duplicate machine, and a third is only a matter of time.
    Recording the decision costs one row and makes re-running genuinely free.
    """
    session_key = openclaw.session_key_for(bot_id, thread_id)
    path = (openclaw.session_file_by_id(bot_id, session_id) if session_id else None) \
        or openclaw.resolve_session_file(bot_id, session_key)
    if path is None:
        return 0
    existing = {_canon_msg(m.content or "")
                for m in await db.dump_messages(thread_id) if m.role == "assistant"}
    seen = await db.transcript_items_seen(thread_id)
    # Scoped to the session file: two sessions can back one thread over its
    # life (a resumed gateway session gets a new id), and their item positions
    # both start at zero. `uid` (not `idx`) because idx counts only the items
    # the current include_all emitted — crash recovery reads the same block at
    # a different idx, and the two paths would not recognise each other's work.
    item_prefix = f"tx:{path.stem}:"
    # For crash recovery, find where the stranded turn starts in the transcript
    # (the last user item). include_all=True keeps user items so the boundary
    # is visible; the delivery loop below still imports only text/note kinds.
    items = openclaw.read_transcript_items(path, include_all=crashed_turn)
    last_user_idx = -1
    if crashed_turn:
        for it in items:
            if it.get("kind") == "user":
                last_user_idx = it.get("idx", -1)
    count = 0
    considered: list[str] = []
    for it in items:
        if it.get("kind") not in ("text", "note"):
            continue
        text = it.get("text") or ""
        key = _canon_msg(text)
        if not key:
            continue
        in_crashed_turn = crashed_turn and it.get("idx", -1) > last_user_idx
        item_id = f"{item_prefix}{it.get('uid') or it.get('idx', -1)}"
        # Crash recovery deliberately re-examines the stranded turn: a reply
        # lost to the crash may sit at an index a routine sweep already passed.
        if item_id in seen and not in_crashed_turn:
            continue
        considered.append(item_id)
        if key in existing and not in_crashed_turn:
            continue                      # already somewhere in this thread
        meta = {"followup": True} if mark_followup else None
        # _deliver_assistant_text still dedups against the trailing assistant
        # run, so a crashed-turn item that DID land before the crash is caught.
        # The recent window is OFF here: crash recovery exists to restore a
        # reply that may repeat an earlier turn's words ("Done." twice), and
        # the window must not eat the message being recovered.
        msg = await _deliver_assistant_text(
            thread_id, text, metadata=meta,
            created_at=_iso_from_transcript_ts(it.get("ts")),
            dedup_recent_window=not in_crashed_turn)
        if msg:
            existing.add(key)
            count += 1
    await db.mark_transcript_items(thread_id, considered)
    return count


async def _startup_recovery() -> None:
    """On boot: integrity-check the DB, clear threads stranded in 'thinking' by a
    crash, and reconcile each from its transcript (a reply that landed just before
    the crash is then recovered). No turn survives a restart, so any 'thinking'
    on boot is stale."""
    global _db_integrity_ok
    _db_integrity_ok = await db.integrity_ok()
    if not _db_integrity_ok:
        log.error("DB quick_check did NOT return 'ok' — data may be corrupt; "
                  "consider restoring from %s", config.BACKUP_DIR)
    await _recover_superseded()
    await _tell_unanswered()
    try:
        stranded = await db.reset_inflight_threads()
    except Exception:
        log.exception("startup: could not reset in-flight threads")
        return
    for t in stranded:
        tid, bid = t["id"], t["bot_id"]
        try:
            n = await _import_transcript_messages(tid, bid, mark_followup=True,
                                                  crashed_turn=True)
            log.info("startup recovery (%s/%s): thinking→idle, recovered %d msg(s)",
                     bid, tid, n)
            await _broadcast_thread_update(tid)
        except Exception:
            log.exception("startup recovery failed for thread %s", tid)
    # Same reasoning one step on: a FAILED turn cannot resume across a restart
    # either, so an 'error' still on a thread at boot is stale state from a turn
    # that ended long ago (seven of them here, the oldest three weeks old). The
    # failure itself is already in the messages and the log — the status badge
    # is just noise that never clears itself.
    try:
        stale = await db.clear_stale_error_threads()
    except Exception:
        log.exception("startup: could not clear stale error threads")
        return
    if stale:
        log.info("startup recovery: cleared stale error status on %d thread(s): %s",
                 len(stale), ", ".join(t["id"] for t in stale[:5]))
        for t in stale:
            with contextlib.suppress(Exception):
                await _broadcast_thread_update(t["id"])


# A picture that degraded to a note. Kept out of the presence comparison below
# so a degraded copy still counts as "this message is already in the thread".
_MEDIA_UNAVAILABLE_RE = re.compile(r"🖼️\s*\*\(image unavailable:.*?\)\*")


def _presence_key(s: str) -> str:
    """Canonical text with every picture REFERENCE removed — prose only.

    Deliberately blunter than :func:`_canon_msg`, and used for exactly one
    question: is this transcript item already represented in the thread, in any
    form? A message can be stored with its pictures served (`/media/…`), with
    some of them degraded to notes, or both, and all three are the same message.
    Too blunt to decide DELIVERY — two different pictures under one caption
    would collide — which is why nothing but the one-time backfill uses it.
    """
    s = _MEDIA_UNAVAILABLE_RE.sub(" ", _MEDIA_DIRECTIVE_RE.sub(" ", _canon_msg(s)))
    return " ".join(s.split())


async def _migrate_transcript_seen_backfill() -> None:
    """Mark transcript items already present in their thread as considered.

    Without this, the first sweep after the dedup fix behaves like the LAST
    sweep before it: legacy rows were ingested before origins were recorded, so
    their served paths cannot be bridged back to the agent's deleted scratch
    files, and every media message in history reads as missing exactly once
    more. The fix stops the bleeding; this stops the upgrade itself from
    bleeding.

    Conservative in the direction that matters: an item is marked only when its
    prose is already in the thread. A genuine undelivered gap has no match, is
    left unmarked, and the next sweep delivers it as usual.
    """
    marker = config.DATA_DIR / ".transcript-seen-backfill-done"
    if marker.exists():
        return
    threads = marked = 0
    for t in await db.all_threads(include_archived=True):
        try:
            path = openclaw.resolve_session_file(
                t.bot_id, openclaw.session_key_for(t.bot_id, t.id))
            if path is None:
                continue
            present = {_presence_key(m.content or "")
                       for m in await db.dump_messages(t.id) if m.role == "assistant"}
            present.discard("")
            ids = [f"tx:{path.stem}:{it.get('uid') or it.get('idx', -1)}"
                   for it in openclaw.read_transcript_items(path)
                   if it.get("kind") in ("text", "note")
                   and _presence_key(it.get("text") or "") in present]
            await db.mark_transcript_items(t.id, ids)
            threads += 1
            marked += len(ids)
        except Exception:
            log.warning("transcript-seen backfill skipped thread %s", t.id, exc_info=True)
    with contextlib.suppress(OSError):
        marker.write_text(now_iso(), encoding="utf-8")
    log.info("transcript-seen backfill: %d item(s) across %d thread(s)", marked, threads)


async def _migrate_sanitize_stored_messages() -> None:
    """One-time backfill: strip internal scaffolding from messages persisted
    before the sanitizer existed (raw runtime-context walls, system-reminder
    blocks). Runs once, guarded by a marker file. A message that is nothing but
    scaffolding sanitizes to empty and, if it has no media, is deleted — matching
    the gateway, which never stores such rows in the first place.

    Idempotent by construction (sanitize is idempotent) and cheap on reruns
    (the marker short-circuits), but also safe if the marker is lost."""
    marker = config.DATA_DIR / ".sanitize-migration-done"
    if marker.exists():
        return
    changed = deleted = 0
    try:
        for t in await db.all_threads(include_archived=True):
            for m in await db.dump_messages(t.id):
                if m.role not in ("assistant", "user"):
                    continue
                cleaned = (openclaw_text.sanitize_assistant_visible_text(m.content or "")
                           if m.role == "assistant"
                           else openclaw_text.sanitize_user_visible_text(m.content or ""))
                # Only act when real scaffolding was removed from the interior —
                # skip rows whose sole difference is surrounding whitespace (the
                # sanitizer's trailing .strip()), which is pointless row churn.
                if cleaned == (m.content or "").strip():
                    continue
                has_media = bool(m.media_url) or "[[media:" in (m.content or "")
                if not cleaned.strip() and not has_media:
                    await db.delete_message(m.id)
                    deleted += 1
                else:
                    await db.update_message_content(m.id, cleaned)
                    changed += 1
    except Exception:
        log.exception("sanitize migration failed (will retry next boot)")
        return
    with contextlib.suppress(OSError):
        marker.write_text(f"changed={changed} deleted={deleted}\n", encoding="utf-8")
    if changed or deleted:
        log.info("sanitize migration: cleaned %d message(s), removed %d scaffolding-only row(s)",
                 changed, deleted)


NOTICE_BACKUP_KEEP_S = 7 * 86400


def _prune_notice_backup(marker: Path, now: float | None = None) -> bool:
    """The pre-notice-migration copy is a full duplicate of chats.db. Once the
    migration has been done for a week (the window in which anyone would notice
    a bad rewrite), drop it. True when a copy was deleted."""
    backup = config.DATA_DIR / "chats.db.pre-notice-migration"
    try:
        age = (time.time() if now is None else now) - marker.stat().st_mtime
    except OSError:
        return False
    if age < NOTICE_BACKUP_KEEP_S or not backup.exists():
        return False
    try:
        backup.unlink()
    except OSError:
        log.warning("notice migration: could not remove %s", backup, exc_info=True)
        return False
    log.info("notice migration: removed %s (migration done %.0f days ago)",
             backup.name, age / 86400)
    return True


async def _migrate_machine_notices() -> None:
    """One-time backfill for the `metadata.notice` convention (2026-09-25).

    Injected status lines stored before the posting scripts learned to send
    `metadata.notice` rendered as full bubbles. This marks the unambiguous
    shapes (see Database.NOTICE_BACKFILL_PREFIXES) as collapsed notices. The
    database is copied to ``chats.db.pre-notice-migration`` first; if that
    copy cannot be made the migration does not run (and retries next boot) —
    a metadata rewrite of the family's history without a way back is not
    worth a tidier thread."""
    marker = config.DATA_DIR / ".notice-migration-done"
    if marker.exists():
        _prune_notice_backup(marker)
        return
    try:
        await db.backup_to(config.DATA_DIR / "chats.db.pre-notice-migration")
    except Exception:
        log.exception("notice migration: pre-migration backup failed; skipped (will retry next boot)")
        return
    try:
        changed = await db.backfill_machine_notices()
    except Exception:
        log.exception("notice migration failed (will retry next boot)")
        return
    with contextlib.suppress(OSError):
        marker.write_text(f"changed={changed}\n", encoding="utf-8")
    log.info("notice migration: %d injected status line(s) collapsed to notices", changed)


#: The boot sweep purges phantom file records only while they are a few: more than
#: ORPHAN_PURGE_MIN_RECORDS AND more than this share of the table missing at once
#: reads as missing storage, and nothing is purged (see _sweep_orphan_blobs).
ORPHAN_PURGE_MIN_RECORDS = 10
ORPHAN_PURGE_MAX_FRACTION = 0.2
#: Set when the last boot sweep refused to purge (``{"reason", "missing", "total"}``);
#: /api/health reports it and goes "degraded".
_file_sweep_skipped: dict | None = None


async def _sweep_orphan_blobs() -> None:
    """Reconcile the files table against FILES_DIR/MEDIA_DIR on boot.

    - Leftover *.part temp files from an interrupted upload → delete.
    - FILES_DIR blobs with no DB row, sub-folders included → ADOPT (insert a row),
      never delete.
      On-box agents legitimately write straight into FILES_DIR and reference
      the path (a scheduled agent pipeline drops dated images there daily);
      those files never get a row. This sweep used to delete them, and because
      the service restarts nightly around 02:30 for the backup quiesce, every
      boot wiped the day's agent-dropped files — the File Server "periodic
      wipe". A blob still mid-write at boot is likewise adopted, which is
      recoverable; deleting it was not.
    - DB rows whose blob is missing (e.g. a restore that dropped the blobs) →
      purge, since their download would 404.
    """
    try:
        rows = await db.list_files()
    except Exception:
        log.exception("orphan sweep: could not list files")
        return
    known = {r["stored_name"] for r in rows}
    for d in (FILES_DIR, MEDIA_DIR):
        with contextlib.suppress(OSError):
            for p in d.glob("*.part"):
                with contextlib.suppress(OSError):
                    p.unlink()
                    log.info("orphan sweep: removed stale partial upload %s", p.name)
    adopted = 0
    untracked: list[tuple[str, Path]] = []
    with contextlib.suppress(OSError):
        untracked = media_inventory.untracked_blobs(FILES_DIR, known)
    for stored, p in untracked:
        try:
            st = p.stat()
            created = datetime.fromtimestamp(st.st_mtime, UTC).isoformat()
            mime = (mimetypes.guess_type(p.name)[0] or "").lower()
            # An agent drops the file under its real name: that is the listed name;
            # the size counts toward the server-wide storage cap from now on.
            # Nobody uploaded it through the app: a machine/agent drop -> the Owner.
            await db.adopt_file(p.name[:255], stored, st.st_size, mime or None,
                                created, source="fileserver",
                                owner_profile_id=ownership.owner_id())
            adopted += 1
        except Exception:
            log.exception("orphan sweep: could not adopt untracked blob %s", p.name)
    if adopted:
        log.info("orphan sweep: adopted %d untracked File Server blob(s)", adopted)
    # A row whose blob is gone is worse than useless: it lists in /api/files,
    # its download 404s, an agent told to read it off disk fails on a path that
    # cannot exist, and its `size` still eats the server-wide storage cap. This
    # box reached 43 rows / 0 blobs — a File Server listing that was 100% dead.
    # It used to only WARN, which is why they accumulated for two months.
    #
    # Guard first: if FILES_DIR itself does not resolve (unmounted share, broken
    # symlink — it is commonly a symlink) then EVERY blob looks absent and a
    # blind purge would delete the whole table. That case skips entirely.
    try:
        dir_ok = FILES_DIR.is_dir()
    except OSError:
        dir_ok = False
    global _file_sweep_skipped
    _file_sweep_skipped = None
    if not dir_ok:
        log.error("orphan sweep: %s does not resolve to a directory — skipping "
                  "the phantom-record purge (every row would look orphaned)",
                  FILES_DIR)
        _file_sweep_skipped = {"reason": "files_dir_missing"}
        return
    # Mass-missing guard (the reaction pack heal has the same one): a directory that
    # resolves but is EMPTY or half-there - a share remounted before its data, a
    # symlink re-pointed at a fresh dir, a partial restore - also makes every row look
    # orphaned. A handful of phantoms is normal housekeeping; a large share of the
    # table is a storage fault, and deleting the records would turn it into data loss.
    try:
        gone, _now_total = await db.files_missing_from(FILES_DIR)
    except Exception:
        log.exception("orphan sweep: could not check file records against disk")
        _file_sweep_skipped = {"reason": "check_failed"}
        return
    # The share is taken against the records that existed BEFORE this boot adopted
    # untracked blobs: adopted rows have blobs by definition and would dilute it.
    total = len(rows)
    if len(gone) > ORPHAN_PURGE_MIN_RECORDS and len(gone) > total * ORPHAN_PURGE_MAX_FRACTION:
        log.error("orphan sweep: %d of %d file record(s) have no blob in %s — that reads "
                  "as missing storage, not phantoms; purging NOTHING. Fix the storage "
                  "(or restore the blobs) and restart.", len(gone), total, FILES_DIR)
        _file_sweep_skipped = {"reason": "mass_missing", "missing": len(gone), "total": total}
        return
    try:
        purged = await db.delete_file_rows(gone)
    except Exception:
        log.exception("orphan sweep: could not purge file records with no blob")
        return
    if purged:
        log.warning("orphan sweep: removed %d file record(s) with NO blob on "
                    "disk (their download would 404) — e.g. %s", len(purged),
                    ", ".join(r["name"] for r in purged[:5]))


# Health/monitoring state (surfaced by /api/health). None = not yet known.
_db_integrity_ok: bool | None = None      # startup quick_check, refreshed per backup
_last_backup_ok: bool | None = None       # did the most recent snapshot verify?
_last_backup_at: str | None = None        # ISO timestamp of the last attempt
_last_good_backup: Path | None = None     # newest verified-good snapshot (pinned)


def _prune_backups() -> None:
    keep = max(1, SETTINGS.backup_keep)
    # Only the rotation's own stamped files (chats-YYYYMMDD-HHMMSS.db) count.
    # A hand-made "chats-before-<thing>-<stamp>.db" sorts AFTER every digit
    # stamp, so under a bare chats-*.db glob it counted as "newest": it took a
    # keep slot (shrinking the real window) and was never itself rotated.
    snaps = sorted(p for p in config.BACKUP_DIR.glob("chats-*.db")
                   if re.fullmatch(r"chats-\d{8}-\d{6}\.db", p.name))
    for p in snaps[:-keep]:
        # Never rotate away the newest verified-good snapshot: if the live DB
        # goes corrupt, every later snapshot fails verification and would
        # otherwise push the last healthy copy out of the keep window.
        if _last_good_backup is not None and p == _last_good_backup:
            continue
        with contextlib.suppress(OSError):
            p.unlink()
    # Failed snapshots are renamed *.corrupt so they never count toward
    # retention; keep at most 2 for forensics so persistent live-DB corruption
    # can't accumulate them unboundedly.
    corrupt = sorted(config.BACKUP_DIR.glob("chats-*.db.corrupt"))
    for p in corrupt[:-2]:
        with contextlib.suppress(OSError):
            p.unlink()


def _mirror_blobs_sync() -> None:
    """Best-effort mirror of the blob stores into ONE rolling dir under
    BACKUP_DIR (not per-snapshot — disk stays ~= live blob size). Uses
    `rsync -a --delete` when available, else a shutil copy+prune fallback.
    Raised errors are swallowed by the caller so a mirror failure never breaks
    the DB snapshot."""
    mirror = config.BACKUP_DIR / "blobs-mirror"
    mirror.mkdir(parents=True, exist_ok=True)
    backups.make_private(mirror, directory=True)     # everybody's pictures and files
    rsync = shutil.which("rsync")
    for src in (config.FILES_DIR, config.MEDIA_DIR):
        if not src.exists():
            continue
        dst = mirror / src.name
        prune = backups.mirror_may_prune(src, dst)
        if rsync:
            # trailing slashes: mirror the CONTENTS of src into dst.
            subprocess.run([rsync, "-a", *(["--delete"] if prune else []), f"{src}/", f"{dst}/"],
                           check=True, capture_output=True, timeout=1800)
        else:
            dst.mkdir(parents=True, exist_ok=True)
            names: set[str] = set()
            for p in src.rglob("*"):             # media may nest (/media/feed/x.png)
                if p.is_file():
                    rel = p.relative_to(src).as_posix()
                    names.add(rel)
                    tgt = dst / rel
                    tgt.parent.mkdir(parents=True, exist_ok=True)
                    if (not tgt.exists()
                            or tgt.stat().st_size != p.stat().st_size
                            or tgt.stat().st_mtime < p.stat().st_mtime):
                        shutil.copy2(p, tgt)
            for p in dst.rglob("*") if prune else ():
                if p.is_file() and p.relative_to(dst).as_posix() not in names:
                    with contextlib.suppress(OSError):
                        p.unlink()


async def _make_backup() -> Path | None:
    """Write + verify one rotated online snapshot of the DB. WAL-safe.

    A snapshot that fails verification is renamed aside (*.corrupt) BEFORE
    pruning, so it never evicts a known-good snapshot from the rotation. The
    outcome is recorded for /api/health (last_backup_ok/last_backup_at)."""
    global _db_integrity_ok, _last_backup_ok, _last_backup_at, _last_good_backup
    # UTC, and AWARE. This is read back by _iso_age_seconds, which treats a
    # naive stamp as UTC — so a local-time stamp on a UTC+9 box reported
    # backup_age_s = -24714, i.e. a backup nine hours in the future, and
    # `backup_stale` (age > threshold) could never fire. A staleness alarm
    # that cannot go off is worse than none: it reports health.
    _last_backup_at = datetime.now(UTC).isoformat(timespec="seconds")
    try:
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        dest = config.BACKUP_DIR / f"chats-{stamp}.db"
        await db.backup_to(dest)
        # Mirror the blob stores alongside the DB (best-effort; the DB row →
        # blob-on-disk relationship must survive a restore, or downloads 404).
        try:
            await asyncio.to_thread(_mirror_blobs_sync)
        except Exception:
            log.exception("the mirror of the pictures and files failed; the database copy goes on")

        # Verify the snapshot opens + passes a quick structural check. Runs the
        # blocking stdlib sqlite3 read OFF the event loop so it never stalls
        # live WS/HTTP traffic while scanning the file.
        def _verify(p: str) -> bool:
            import sqlite3 as _sq
            c = _sq.connect(p)
            try:
                r = c.execute("PRAGMA quick_check").fetchone()
                return bool(r) and str(r[0]).lower() == "ok"
            finally:
                c.close()
        ok = False
        with contextlib.suppress(Exception):
            ok = await asyncio.to_thread(_verify, str(dest))
        _last_backup_ok = ok
        # Refresh the live-DB integrity signal on the same cadence.
        with contextlib.suppress(Exception):
            _db_integrity_ok = await db.integrity_ok()
        if not ok:
            log.error("DB snapshot failed integrity check: %s", dest)
            with contextlib.suppress(OSError):
                dest = dest.rename(dest.parent / (dest.name + ".corrupt"))
            _prune_backups()
            return None
        _last_good_backup = dest
        _prune_backups()
        log.info("DB snapshot: %s (%d bytes, verified=%s)",
                 dest.name, dest.stat().st_size, ok)
        return dest
    except Exception:
        _last_backup_ok = False
        log.exception("DB backup failed")
        return None


async def _backup_loop() -> None:
    """Snapshot the DB on a cadence, for the life of the process.

    Every pass is guarded: a snapshot that raises (disk full, a VACUUM losing
    a race) logs and the loop keeps its cadence. The unguarded version ended
    the task on the first such failure, and because `last_backup_ok` only ever
    holds the LAST recorded outcome, health went on reporting that stale
    success indefinitely — see the backup_age_s / background_loops fields in
    /api/health, which exist to make that visible.
    """
    interval = SETTINGS.backup_interval
    if interval <= 0:
        return
    _loop_beat("backup", interval)
    try:
        # First snapshot shortly after boot, then on the configured cadence.
        await asyncio.sleep(60)
        while True:
            try:
                await _make_backup()
            except Exception:
                log.exception("backup pass failed; loop continues")
            _loop_beat("backup", interval)
            await asyncio.sleep(interval)
    except asyncio.CancelledError:
        _loop_beats.pop("backup", None)          # shutdown, not a fault


# How many [[doc:…]] references one message may inline, and how much of each.
# Both are availability guards — see the comment inside _resolve_doc_refs.
_DOC_REF_MAX = 8
_DOC_REF_MAX_CHARS = 150_000


def _read_head(path: Path, max_chars: int) -> tuple[str, bool]:
    """Read at most `max_chars` characters. Returns (text, was_truncated)."""
    with path.open("r", encoding="utf-8", errors="replace") as f:
        chunk = f.read(max_chars + 1)
    if len(chunk) > max_chars:
        return chunk[:max_chars], True
    return chunk, False


_PDF_OCR_PAGES = 10          # OCR page cap (bounds worst-case cost per doc)
_PDF_OCR_DPI = 150
_PDF_OCR_TIMEOUT = 120       # per-file budget for pdftoppm rendering


def _output_head(argv: list[str], max_bytes: int, timeout: float) -> tuple[bytes, bool, int]:
    """Run ``argv`` and read at most ``max_bytes`` of what it prints, then stop it: ``(bytes,
    was there more, exit code)``. For a converter fed somebody's file, whose output can be
    thousands of times the size of its input. Killed after ``timeout`` seconds."""
    with subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as proc:
        timer = threading.Timer(timeout, proc.kill)
        timer.start()
        try:
            out = proc.stdout.read(max_bytes + 1)
            more = len(out) > max_bytes
            if more:
                proc.kill()
            return out[:max_bytes], more, proc.wait()
        finally:
            timer.cancel()
            if proc.poll() is None:
                proc.kill()


def _pdf_head_text(path: Path, max_chars: int) -> tuple[str, bool]:
    """Extract up to `max_chars` characters of text from a PDF.

    Fast path is poppler's `pdftotext` for text-layer PDFs. Image-only PDFs
    (scans, app screenshots) have no text layer and fall back to OCR via
    rapidocr-onnxruntime when installed (pages rendered with `pdftoppm`).
    Returns ("", False) when nothing could be extracted — callers fall back
    to an honest attachment marker instead of inlining binary mojibake.
    Off the event loop, because this sits on the send hot path.
    """
    try:
        exe = shutil.which("pdftotext")
        if exe:
            # A UTF-8 character is at most 4 bytes, so this is always enough for max_chars.
            out, more, code = _output_head(
                [exe, "-enc", "UTF-8", "-q", str(path), "-"], 4 * max_chars, 60)
            if code == 0 or more:
                text = out.decode("utf-8", errors="ignore" if more else "replace").strip()
                if text:
                    return text[:max_chars], more or len(text) > max_chars
    except (OSError, subprocess.SubprocessError):
        pass
    # No text layer — try OCR.
    return _pdf_ocr_head_text(path, max_chars)


def _pdf_ocr_head_text(path: Path, max_chars: int) -> tuple[str, bool]:
    """OCR an image-only PDF with rapidocr-onnxruntime (optional dependency).

    Renders up to _PDF_OCR_PAGES pages with pdftoppm and runs OCR per page,
    concatenating the results. Returns ("", False) when OCR is unavailable or
    nothing was detected — the caller then shows the attachment marker.
    """
    try:
        from rapidocr_onnxruntime import RapidOCR  # type: ignore
    except ImportError:
        return "", False
    renderer = shutil.which("pdftoppm")
    if not renderer:
        return "", False
    try:
        ocr = RapidOCR()
    except Exception:
        return "", False
    with tempfile.TemporaryDirectory(prefix="dispatch-pdf-ocr-") as tmp:
        out_prefix = str(Path(tmp) / "page")
        try:
            subprocess.run(
                [renderer, "-png", "-r", str(_PDF_OCR_DPI),
                 "-f", "1", "-l", str(_PDF_OCR_PAGES),
                 str(path), out_prefix],
                capture_output=True, timeout=_PDF_OCR_TIMEOUT)
        except (OSError, subprocess.SubprocessError):
            return "", False
        pages = sorted(Path(tmp).glob("page-*.png"))
        if not pages:
            return "", False
        chunks: list[str] = []
        total = 0
        truncated = False
        for png in pages:
            try:
                result, _ = ocr(str(png))
            except Exception:
                continue
            if not result:
                continue
            page_text = "\n".join(line[1] for line in result).strip()
            if not page_text:
                continue
            room = max_chars - total
            if room <= 0:
                truncated = True
                break
            if len(page_text) > room:
                chunks.append(page_text[:room])
                truncated = True
                break
            chunks.append(page_text)
            total += len(page_text)
        return "\n\n".join(chunks).strip(), truncated


async def _resolve_doc_refs(text: str, thread_id: str | None = None) -> str:
    """Resolve [[doc:file_id|name]] refs to inline content (text docs) or download links.

    Kept a separate pass from _ingest_content_media so [[doc:…]] stays intact in
    the DB for frontend rendering — only the agent-facing copy is resolved here.

    Only the files of the profile that owns ``thread_id`` (no thread: the protected Admin's)
    are read, the rule ``GET /api/files/<id>`` has: a ref to anybody else's file is left as
    it is, word for word what a ref to a file that does not exist gets. Without it a bot read
    another profile's document out to whoever knew its id.
    """
    if not text or "[[doc:" not in text:
        return text
    chat_owner = await db.thread_owner(thread_id) if thread_id else None

    parts: list[str] = []
    last_end = 0
    # Bounds. Without them a single 64KB message packing ~1,450 repeats of one
    # [[doc:<id>]] made 1,450 sequential whole-file read_text() calls ON THE
    # EVENT LOOP and assembled a ~218MB prompt string — an unauthenticated
    # freeze-plus-cost attack, since any profile may both drop a file and send a
    # message naming it. Cap how many refs one message may expand, expand each
    # distinct document only once, and read only what we are willing to keep.
    expanded = 0
    seen_ids: set[str] = set()
    for m in _DOC_REF_RE.finditer(text):
        parts.append(text[last_end:m.start()])
        file_id = m.group(1).strip()
        name = (m.group(2) or "").strip()

        if expanded >= _DOC_REF_MAX or file_id in seen_ids:
            # Already inlined (or over budget): leave a cheap marker instead.
            parts.append(f"[📎 {name or file_id}]")
            last_end = m.end()
            continue

        rec = await db.get_file(file_id)
        if rec and (ownership.effective_owner(await db.file_owner(file_id))
                    != ownership.effective_owner(chat_owner)):
            rec = None
        if not rec:
            parts.append(m.group(0))  # keep original
        else:
            mime = rec.get("mime", "")
            stored_name = rec.get("stored_name", "")
            ext = Path(stored_name).suffix.lower()
            is_pdf = ext == ".pdf" or mime == "application/pdf"
            is_text = mime.startswith("text/") or mime in _TEXT_MIMES or ext in DOC_EXTS

            if is_pdf or is_text:
                stored_path = _safe_file_path(stored_name)
                if stored_path is None:
                    # A row whose stored name resolves outside FILES_DIR is
                    # not a document we hold; never read through it.
                    parts.append(f"[📎 {name or file_id}]")
                    last_end = m.end()
                    continue
                try:
                    max_chars = _DOC_REF_MAX_CHARS
                    # Read the cap (+1 to detect truncation) rather than the
                    # whole blob: a 50MB text file was fully loaded into memory
                    # only to be sliced down to 150KB immediately after. Off the
                    # event loop, because this sits on the send hot path.
                    if is_pdf:
                        # PDFs are binary, not text: read them through
                        # pdftotext so the agent gets real content instead of a
                        # bare path or mojibake. Image-only PDFs (scans, app
                        # screenshots) fall back to OCR when rapidocr is
                        # installed; otherwise the marker below is used.
                        content, truncated = await asyncio.to_thread(
                            _pdf_head_text, stored_path, max_chars)
                    else:
                        content, truncated = await asyncio.to_thread(
                            _read_head, stored_path, max_chars)
                    if not content.strip():
                        raise OSError("no extractable text")
                    if truncated:
                        content += (
                            f"\n\n[... truncated at {max_chars // 1000}KB; "
                            f"full file at: {stored_path}]"
                        )
                    label = name or rec.get("name", stored_name)
                    parts.append(
                        f"\n--- BEGIN DOCUMENT: {label} ---\n"
                        f"{content}\n"
                        f"--- END DOCUMENT: {label} ---\n"
                    )
                    expanded += 1
                    seen_ids.add(file_id)
                except (OSError, UnicodeDecodeError):
                    if is_pdf:
                        # Honest fallback: tell the agent where the file is
                        # rather than inline binary garbage.
                        label = name or rec.get("name", stored_name)
                        kb = rec.get("size", 0) // 1024
                        parts.append(
                            f"[📎 Attached file: {label} ({kb}KB, {mime or 'unknown type'}) — "
                            f"{FILES_DIR / stored_name}]"
                        )
                    else:
                        parts.append(m.group(0))
            else:
                label = name or rec.get("name", stored_name)
                kb = rec.get("size", 0) // 1024
                parts.append(
                    f"[📎 Attached file: {label} ({kb}KB, {mime or 'unknown type'}) — "
                    f"{FILES_DIR / stored_name}]"
                )
        last_end = m.end()

    parts.append(text[last_end:])
    return "".join(parts)


async def _media_second_look(
    thread_id: str, bot_id: str, session_key: str, persisted: list[MessageOut],
) -> None:
    """One automated corrective turn when a reply claims media it didn't deliver.

    Checks the PERSISTED messages (post-salvage/ingest): if any text promises
    images/videos but no message in the turn carries a media_url, a [[media:...]]
    directive, or even an "unavailable" note that resolved, nudge the agent to
    re-emit proper [[media:/path|caption]] lines. Exactly one nudge per turn —
    the nudge's own reply is persisted (salvage applies to it too) but never
    re-checked, so this cannot loop.
    """
    delivered = any(
        m.media_url or "[[media:" in (m.content or "") for m in persisted
    )
    if delivered:
        return
    claims = any(_claims_media(m.content or "") for m in persisted)
    broken = any(_MEDIA_UNAVAILABLE_MARK in (m.content or "") for m in persisted)
    if not (claims or broken):
        return
    log.info("media second look (%s/%s): reply claimed media but delivered none",
             bot_id, thread_id)
    try:
        async with _agent_sem:
            fix = await openclaw.send_to_agent(
                bot_id=bot_id, session_key=session_key,
                message=_MEDIA_RECHECK_PROMPT,
            )
    except openclaw.AgentError as e:
        log.warning("media second look failed (%s/%s): %s — %s",
                    bot_id, thread_id, e.message, e.detail)
        return
    slim = {k: fix.metadata[k] for k in ("model", "provider")
            if fix.metadata.get(k)}
    for payload in fix.payloads:
        # Through the SHARED funnel, like every other delivery. This used to
        # persist directly, which was safe when the transcript followers were
        # the only other readers of the session — but the gateway WS transport
        # delivers the fix reply the moment the gateway writes it, seconds
        # before send_to_agent returns, and a direct persist has no dedup at
        # all: both copies posted (live, 2026-08-10 05:48:33 + 05:48:38,
        # on one thread), and each ingest also duplicated the picture blobs.
        await _deliver_assistant_text(
            thread_id, payload.text,
            media_url=_normalize_media(payload.media_url),
            metadata={**slim, "media_recheck": True,
                      **({"sub": True} if payload.sub else {})},
            stream=True,
        )


# Backoff for turns the gateway refused at the door (draining / restarting /
# not up yet). ~90s total — comfortably covers a normal gateway restart, so a
# family member mid-conversation sees the bot "thinking" for a moment instead
# of an error. The turn never started on the gateway, so retries can't
# double-run anything (see openclaw.GatewayUnavailable).
_GATEWAY_RETRY_DELAYS = (3, 6, 12, 24, 45)


# Which way turns actually went since boot. `auto` mode picks per attempt, so
# without this a box could be quietly paying the CLI spawn on every turn while
# the socket flag said "1" — surfaced in /api/health as `turn_transport`.
_turn_transport_counts: dict[str, int] = {"socket": 0, "cli": 0}


async def _dispatch_turn(bot_id: str, session_key: str, message: str,
                         model: str | None = None, thinking: str | None = None,
                         ) -> openclaw.AgentReply:
    """One attempt at a turn, over whichever transport is available.

    The socket path and the subprocess path answer with the same
    `AgentReply` — `_parse_reply` is shared — so everything downstream of here
    is transport-blind. The choice is made per attempt, not once at boot,
    because the socket can drop and come back while the app runs.
    """
    mode = SETTINGS.turn_transport
    if mode != "0":
        client = _gateway_client
        if client is not None and client.connected.is_set():
            _turn_transport_counts["socket"] += 1
            # Name the run BEFORE sending it. The gateway adopts our
            # idempotency key as the runId, so choosing it here is what lets
            # the delta stream be routed to this thread and what lets a
            # reconnect ask `agent.wait` how this exact turn ended.
            run_id = uuid.uuid4().hex
            thread_id = session_key.split(":", 2)[-1]
            # Subscribing to the session is what admits its `chat` deltas and
            # `session.tool` events; the global subscription only carries
            # transcript messages. Failure is not fatal — it costs live
            # streaming for this turn, never the reply.
            try:
                await client.subscribe_session(session_key)
            except Exception:
                client.track_session(session_key)
                log.warning("could not subscribe to %s; live deltas may be "
                            "silent for this turn", session_key, exc_info=True)
            _inflight_register(_InflightRun(run_id, session_key, thread_id,
                                            bot_id, time.time()))
            try:
                # Passed only when CHOSEN, the same rule the transports use
                # internally. Absent means "the agent's own default", and
                # sending an explicit None is a different statement. It also
                # keeps the signature of this call unchanged for every turn
                # that has no override, which is almost all of them.
                extra = {}
                if model:
                    extra["model"] = model
                if thinking:
                    extra["thinking"] = thinking
                reply = await openclaw.send_via_gateway(
                    client, bot_id=bot_id, session_key=session_key,
                    message=message, run_id=run_id, **extra)
            except (openclaw.GatewayUnavailable, openclaw.AgentRefused,
                    gateway_ws.GatewayRunRefused):
                # Refused at the door: nothing ran, so there is nothing to
                # chase after a reconnect. AgentRefused is the typed form of
                # that same refusal (a verdict on the request — wrong model,
                # unsupported thinking level); without it here a refused run
                # sat in _inflight_runs for the 1 h TTL, every reconnect
                # waited 30 s on it, and abort could pick its dead runId. Anything else — a timeout, a lost
                # socket — leaves the entry in place ON PURPOSE, because the
                # run is (or was) underway and its reply has nowhere else to
                # come from.
                _inflight_done(run_id)
                raise
            # The answer is in hand, so the run is over and cannot be stranded.
            _inflight_done(run_id)
            return reply
        if mode == "1":
            raise openclaw.GatewayUnavailable(
                f"The agent gateway is down or restarting, so {bot_id} can't "
                "answer right now. Your message is saved — try again in a "
                "minute.",
                detail="DISPATCH_TURN_TRANSPORT=1 and no gateway socket")
    _turn_transport_counts["cli"] += 1
    extra = {}
    if model:
        extra["model"] = model
    if thinking:
        extra["thinking"] = thinking
    return await openclaw.send_to_agent(
        bot_id=bot_id, session_key=session_key, message=message, **extra)


async def _send_with_gateway_retry(
    bot_id: str, session_key: str, message: str, thread_id: str,
    model: str | None = None, thinking: str | None = None,
) -> openclaw.AgentReply:
    """Dispatch a turn, retrying only turns the gateway refused at the door.

    The semaphore is taken per attempt and released during the sleeps, so a
    gateway restart doesn't serialize every other thread's turn behind it.
    """
    for delay in _GATEWAY_RETRY_DELAYS:
        try:
            async with _agent_sem:
                return await _dispatch_turn(bot_id, session_key, message,
                                            model=model, thinking=thinking)
        except openclaw.GatewayUnavailable as e:
            if _shutting_down:
                raise
            log.warning("gateway unavailable for %s/%s — retrying in %ds (%s)",
                        bot_id, thread_id, delay, (e.detail or "")[:160])
            await asyncio.sleep(delay)
    async with _agent_sem:
        return await _dispatch_turn(bot_id, session_key, message,
                                    model=model, thinking=thinking)


class TurnOptions(NamedTuple):
    """Everything a turn may carry beyond "who said what".

    One parameter object rather than eight keyword arguments, because eight
    features are about to want a say in a single turn and they must not each
    widen the same signature. Every field is optional and every default is
    today's behaviour, so an existing caller that passes nothing gets exactly
    what it got before.

      user_msg_id  the row this turn answers, for features that need to point
                   back at it (a quote, a rewind target)
      model        per-thread model override, or None for the agent's own
      thinking     per-thread thinking level, or None for the agent's own
      rewind_entry gateway entry id to cut the session back to before re-running
      replaces     rows this turn supersedes, kept so a failure can put them back
      reply_to     the message being replied to, prepended to what the agent reads
      voice        an extension's VoiceInstructions {system, trailer} for a
                   spoken turn (app/extensions.py): `system` goes into the
                   system slot of the direct backends (advisor, API bots),
                   `trailer` is appended — never prepended — to what a gateway
                   agent reads. Never stored on the user's row.
      prefetched   a SpeculativeRun the direct backend ADOPTS instead of
                   starting a new call (voice chat's speculative start)
      dispatch     False when the person whose turn it is may not run agents
                   (no dispatch_agents): an advisor then neither offers nor acts
                   on research/handoff markers (advisor.run_turn(dispatch=False))
                   - nothing else is restricted. Gateway/API bots ignore it (an
                   agent-backed character refuses such a caller before the turn).
      action       a quick-action id (app/quick_actions.py): the turn runs on
                   the action's expanded prompt, the stored row keeps the
                   typed text. Applied in _compose_agent_text, for every backend
      origin       ORIGIN_PERSON / ORIGIN_MACHINE: who started the turn, from
                   the server's own principal (see _origin_of). It only orders work
                   on the GPU rig (a picture in the reply, a model call); it is never
                   a permission. "" = unknown = background
    """
    user_msg_id: str | None = None
    model: str | None = None
    thinking: str | None = None
    rewind_entry: str | None = None
    replaces: tuple = ()
    reply_to: str | None = None
    voice: Any = None
    prefetched: Any = None
    action: str | None = None
    dispatch: bool = True
    origin: str = ""


def _origin_of(principal: Any) -> str:
    """TurnOptions.origin for a caller, from the principal the SERVER resolved."""
    kind = getattr(principal, "kind", "")
    if kind in ("profile", "open"):
        return ORIGIN_PERSON
    return ORIGIN_MACHINE if kind == "machine" else ""


def _hold_turn(thread_id: str, opts: TurnOptions | None) -> None:
    """This task now holds the thread's turn lock: say so, and whose turn it is."""
    task = asyncio.current_task()
    _turn_holder[thread_id] = task
    before = _turn_marks.get(thread_id)
    if before is not None:
        before.before = None            # two are enough
        before.ended, before.task = before.ended or time.time(), None
    _turn_marks[thread_id] = _TurnMark(opts.origin if opts else "", task, time.time(),
                                       before=before)


def _end_turn_mark(thread_id: str) -> None:
    mark = _turn_marks.get(thread_id)
    if mark is not None and mark.task is asyncio.current_task():
        mark.ended, mark.task = time.time(), None


def _reply_origin(thread_id: str, metadata: dict | None, created_at: str | None) -> str:
    """Who started the turn this bot reply belongs to, or "" when that is not known.

    Asked by the delivery funnel, because one reply can arrive by any of five roads
    (the turn itself, the live socket, the watcher, the follower, a backfill) and only
    the first runs in the turn's own task. For the others the reply's own time decides: a
    recovered reply from before this turn is not this turn's. (One that carries no time
    counts as written now.)"""
    mark, meta = _turn_marks.get(thread_id), metadata or {}
    if mark is None or meta.get("mirrored") or meta.get("imported"):
        return ""
    if mark.task is not None and mark.task is asyncio.current_task():
        return mark.origin
    at = time.time() - (_iso_age_seconds(created_at) or 0.0)
    while mark is not None and at < mark.started - 1.0:
        mark = mark.before
    if mark is None or (mark.ended is not None and at > mark.ended + _TURN_LATE_REPLY_S):
        return ""
    return mark.origin


# A vote this box's own /api/messages/{id}/feedback route ever wrote — mirrors
# MessageFeedbackIn.vote. Guards _pending_feedback_lines against a metadata
# blob some OTHER writer put a "feedback" key into (any assistant message's
# metadata is a shared dict; nothing enforces that only this feature uses that
# key) turning into a fabricated note in the prompt.
_FEEDBACK_VOTE_ENUM = frozenset({"up", "down"})
# At most this many pending feedback notes are surfaced on any one turn — a
# thread nobody has driven a turn on for a while must not dump an unbounded
# backlog into a single prompt. The rest stay pending for the turn after.
_FEEDBACK_NOTE_CAP = 3


_FEEDBACK_EXCERPT_MAX = 120


async def _pending_feedback_lines(thread_id: str) -> list[str]:
    """FEATURE 28 (thumbs feedback): fixed-template lines for votes the agent
    has not been told about yet, and marks exactly the ones returned here
    delivered so a later turn does not repeat them.

    Every line is built from two closed enums (MessageFeedbackIn.vote /
    .reason) and a message id — never from caller-supplied text, which is the
    whole point: any profile that may chat can vote, and a fixed template is
    what keeps a vote from ever injecting prose into what the agent reads.
    """
    pending = await db.pending_feedback_messages(thread_id, limit=_FEEDBACK_NOTE_CAP)
    lines: list[str] = []
    for msg in pending:
        fb = dict((msg.metadata or {}).get("feedback") or {})
        vote = fb.get("vote")
        if vote not in _FEEDBACK_VOTE_ENUM:
            continue    # not ours to narrate — see _FEEDBACK_VOTE_ENUM
        reason = fb.get("reason")
        if reason is not None and not isinstance(reason, str):
            reason = None
        # The agent's transcript has no DisPatch ids, so the id alone told
        # it nothing about WHICH reply was rated. A short excerpt of the
        # reply — the bot's own words, server-stored, never the voter's —
        # is what lets it connect the vote to something it said.
        excerpt = _quote_excerpt(msg.content).replace("\n", " ")[:_FEEDBACK_EXCERPT_MAX]
        lines.append(f"[[feedback]] message={msg.id} vote={vote} "
                     f"reason={reason or 'none'} "
                     f"reply_excerpt={json.dumps(excerpt, ensure_ascii=False)}")
        # Marked delivered as each note is BUILT, not after the whole batch —
        # a turn that fails after this point (gateway down, refused) must not
        # re-surface a note the family already saw acknowledged once elsewhere;
        # the same "recorded, not guaranteed re-narrated" tradeoff the rest of
        # this chokepoint makes for a reply that never lands.
        fb["pending"] = False
        await db.merge_message_metadata(msg.id, {"feedback": fb})
    return lines


async def _compose_agent_text(thread_id: str, text: str,
                              opts: TurnOptions | None, *, gateway: bool = True) -> str:
    """What the AGENT reads, which is not always what the user typed.

    A single chokepoint on purpose. Quoting prepends the quoted passage, and
    feedback appends a short structured note — both change the prompt without
    changing the stored message, and both would otherwise have to be bolted
    onto two call sites each (the gateway transport and the CLI one) and kept
    in step forever.

    Identity today. The features that use it add their branch here, so there is
    exactly one place to read to know what an agent was actually sent.

    ``gateway`` — is the reader a gateway agent? A spoken turn's
    ``opts.voice.trailer`` is appended for gateway agents ONLY, at the END
    (a leading bracket reads as the user's own words and got narrated back:
    "Hands-free mode, got it"); the direct backends take ``opts.voice.system``
    in their system slot instead (run_agent_turn passes it through).
    """
    composed = text
    if opts is not None and opts.action:
        # Quick action: the model reads the task + the typed text inside
        # <text> tags; the stored row keeps what was typed. Resolved against
        # the CURRENT list, so an id hidden since the send runs as plain text
        # (a retry never fails on it).
        act = quick_actions.find(opts.action)
        if act is not None:
            composed = quick_actions.expand(act, text)
        else:
            log.warning("quick action %r is no longer available - the turn "
                        "runs on the typed text", opts.action)
    if opts is not None and opts.reply_to:
        quoted = await db.get_message(opts.reply_to)
        # Same "id must name a row in THIS thread" rule the id-form directive
        # is held to on the way in — a reply_to that has since been deleted,
        # or (should it ever happen) named a message elsewhere, is silently
        # not quoted rather than composing a prompt around a message that
        # is not really there.
        if quoted is not None and quoted.thread_id == thread_id:
            excerpt = _quote_excerpt(quoted.content)
            if excerpt:
                who = ("your own earlier reply" if quoted.role == "assistant"
                      else "the user")
                composed = f'[Replying to {who}: "{excerpt}"]\n{composed}'
    # A turn that adopts a speculation sends the speculation's prompt, which
    # was built without these notes: marking them delivered here would drop
    # them unsent. They stay pending for the next turn. (If the
    # backend refuses the run after all, its fresh call goes without them and
    # they still stay pending — never lost, at worst one turn late.)
    adopting = opts is not None and getattr(opts, "prefetched", None) is not None
    notes = [] if adopting else await _pending_feedback_lines(thread_id)
    if notes:
        composed = f"{composed}\n\n" + "\n".join(notes)
    trailer = getattr(opts.voice, "trailer", "") if opts is not None and opts.voice else ""
    if gateway and isinstance(trailer, str) and trailer.strip():
        composed = f"{composed}\n\n{trailer.strip()}"
    return composed


#: (function, kwarg) → does the direct backend accept it? inspect.signature is
#: not free, and these never change while the process runs.
_ACCEPTS: dict[tuple[int, str], bool] = {}


def _accepts(fn, name: str) -> bool:
    """Does ``fn`` take a ``name=`` keyword (cached per function)?"""
    key = (id(fn), name)
    if key not in _ACCEPTS:
        try:
            params = inspect.signature(fn).parameters
            _ACCEPTS[key] = name in params or any(
                p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values())
        except (TypeError, ValueError):
            _ACCEPTS[key] = False
    return _ACCEPTS[key]


def _direct_turn_kwargs(fn, opts: TurnOptions | None) -> dict:
    """voice= / prefetched= for advisor.run_turn / llm_api.run_api_turn, only
    when the turn carries them — an ordinary turn calls the backend exactly as
    before. A backend that does not take one (an older build) is called
    without it and says so in the log, instead of failing the turn."""
    kw: dict = {}
    if opts is None:
        return kw
    for name in ("voice", "prefetched"):
        val = getattr(opts, name, None)
        if val is None:
            continue
        key = (id(fn), name)
        if key not in _ACCEPTS:
            try:
                params = inspect.signature(fn).parameters
                _ACCEPTS[key] = name in params or any(
                    p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values())
            except (TypeError, ValueError):
                _ACCEPTS[key] = False
        if _ACCEPTS[key]:
            kw[name] = val
        else:
            log.warning("%s takes no %s= — the spoken turn runs without it",
                        getattr(fn, "__qualname__", fn), name)
    return kw


def _turn_band(fn, opts: TurnOptions | None) -> dict:
    """``band=`` for a direct backend: a person's turn is 1 unless the bot's settings say
    otherwise, a program's is 2 whatever they say; a turn nobody can vouch for says nothing."""
    band = {ORIGIN_PERSON: llm_api.BAND_PERSON,
            ORIGIN_MACHINE: llm_api.BAND_WAITED_FOR}.get(opts.origin if opts else "")
    return {"band": band} if band is not None and _accepts(fn, "band") else {}


async def _with_thread_model_prefs(thread_id: str,
                                   opts: TurnOptions | None) -> TurnOptions:
    """Fold a thread's standing model/thinking prefs into its TurnOptions.

    The per-thread override (PATCH /api/threads/{id} prefs) is a STANDING
    choice for the conversation, stored on the thread row, not something every
    caller of run_agent_turn re-states on each message — the composer has no
    idea a chip exists. So this is where it is applied: a caller that already
    named a model or thinking level on its own opts (none do today, but a
    future feature building its own TurnOptions might) keeps that choice;
    anything left unset falls back to the thread's own prefs, and a thread
    with none set falls back to the agent's default exactly as before this
    existed — read_thread_prefs on a thread with no `prefs` row returns {}.
    """
    opts = opts or TurnOptions()
    if opts.model is not None and opts.thinking is not None:
        return opts
    thread = await db.get_thread(thread_id)
    prefs = (thread.prefs if thread else None) or {}
    if opts.model is None and prefs.get("model"):
        opts = opts._replace(model=prefs["model"])
    if opts.thinking is None and prefs.get("thinking"):
        opts = opts._replace(thinking=prefs["thinking"])
    return opts


async def run_agent_turn(thread_id: str, bot_id: str, text: str,
                         opts: TurnOptions | None = None) -> None:
    """Send `text` to the bot for `thread_id`, persist + broadcast the reply.

    Serialised per-thread (lock) and globally rate-limited (semaphore). When
    the turn ends with a new bot reply in the thread, remembered devices get a
    "<bot> replied" push (every backend ends here, so this is the one hook).
    """
    before = await _newest_message_id(thread_id)
    # A bot that answers in this process has nothing to recover a reply from after a restart, so
    # the start needs to know who was still waiting (_tell_unanswered). A shutdown leaves the mark.
    bot, mark = config.get_bot(bot_id), None
    if bot is not None and (bot.api or bot.advisor):
        with contextlib.suppress(Exception):
            mark = await db.open_turn(thread_id)
    try:
        await _run_agent_turn(thread_id, bot_id, text, opts)
    finally:
        _end_turn_mark(thread_id)
        if mark and not _shutting_down:
            with contextlib.suppress(Exception):
                await db.close_turn(mark)
    await _push_if_replied(thread_id, bot_id, before)


async def _run_agent_turn(thread_id: str, bot_id: str, text: str,
                          opts: TurnOptions | None = None) -> None:
    # Two backends, one entry point. A bot carrying an `api` block was set up
    # through "Connect an AI" and talks straight to an LLM provider: no CLI to
    # spawn, no session transcript to tail, so none of the watcher / follower /
    # reconciler machinery below applies to it. It still takes THIS thread's
    # lock (queued turns serialise identically) and still persists through
    # _deliver_assistant_text, so from the UI's side the two are the same thing.
    bot = config.get_bot(bot_id)
    if bot is None:
        # A character removed from config.yaml while its threads remain. Its turn used to
        # go to the gateway under the old id - an agent nobody configured here any more.
        # Refused for every caller (no machine route starts a turn; REST never does).
        log.warning("turn on %s refused: unknown character %r", thread_id, bot_id)
        with contextlib.suppress(Exception):
            await manager.broadcast({"type": "error", "thread_id": thread_id, "bot_id": bot_id,
                                     "code": "unknown_character",
                                     "message": "This character no longer exists, so it "
                                                "cannot answer. Start a chat with another one."})
        return
    direct = bool(bot.api or bot.advisor)
    if bot.is_template and ownership.protected_admin_id():
        # 4.2 R2: nobody chats with a template - its owners chat with their linked copies.
        # (An unclaimed install has no owner and no copies: it is one big Owner, the same
        # exemption ``may_chat`` / thread-create give the open principal. Its chats are re-pointed
        # at the claim, ``profiles_service._claim``.)
        log.warning("turn on %s refused: %r is a template", thread_id, bot_id)
        with contextlib.suppress(Exception):
            await manager.broadcast({"type": "error", "thread_id": thread_id, "bot_id": bot_id,
                                     "code": "template_not_chattable",
                                     "message": "This character is a template, so nobody chats "
                                                "with it. Open your own copy."})
        return
    if not direct and characters.is_personal(bot) \
            and (not ownership.protected_admin_id()
                 or bot.owner_profile != ownership.protected_admin_id()):
        # 4.2 R1: an agent on the host can read anyone's chats, so an agent- or app-backed
        # character may be personal ONLY to the protected Admin (the agent bots). The
        # validator refuses saving one; this refuses a hand-edited config.yaml too.
        log.warning("turn on %s refused: personal agent character %r is not the main Admin's",
                    thread_id, bot_id)
        with contextlib.suppress(Exception):
            await manager.broadcast({"type": "error", "thread_id": thread_id, "bot_id": bot_id,
                                     "code": "agent_owner_only",
                                     "message": "This bot runs an agent, which only the "
                                                "Owner may use."})
        return
    # Composed ONCE, before the backends diverge, so an API bot and a gateway
    # bot are sent the same thing (bar a spoken turn's instructions, which
    # each backend gets in its own slot — see _compose_agent_text).
    agent_text = await _compose_agent_text(thread_id, text, opts, gateway=not direct)
    if bot is not None and bot.api:
        _thread_bot[thread_id] = bot_id   # authoritative attribution for redaction
        async with _thread_locks[thread_id]:
            _hold_turn(thread_id, opts)
            _forget_thread_delivery(thread_id)
            await llm_api.run_api_turn(thread_id, bot_id, agent_text,
                                       **_direct_turn_kwargs(llm_api.run_api_turn, opts),
                                       **_turn_band(llm_api.run_api_turn, opts))
        return
    # An advisor is a third backend on the same seam: direct API like the
    # bot above, plus a knowledge corpus and agent handoffs (app/advisor.py).
    if bot is not None and bot.advisor:
        _thread_bot[thread_id] = bot_id
        # The thread's model pref (header chip) picks which chain entry goes
        # first; the rest of the chain stays behind it as the fallback.
        opts = await _with_thread_model_prefs(thread_id, opts)
        kw = _direct_turn_kwargs(advisor.run_turn, opts)
        kw.update(_turn_band(advisor.run_turn, opts))
        if opts.model:
            kw["model"] = opts.model
        if not opts.dispatch:
            kw["dispatch"] = False
        if opts.action:
            kw["query"] = text          # lookups search the typed words, not the template
        # 4.0: whose thread this is (advisor.run_turn resolves the owner from thread_id
        # itself; this is the same answer as the caller saw it). Only passed to a
        # run_turn that takes it (a test double may not).
        if _accepts(advisor.run_turn, "owner_profile_id"):
            th = None
            with contextlib.suppress(Exception):     # a hint only: never fails the turn
                th = await db.get_thread(thread_id)
            kw["owner_profile_id"] = th.owner_profile_id if th is not None else None
        async with _thread_locks[thread_id]:
            _hold_turn(thread_id, opts)
            _forget_thread_delivery(thread_id)
            await advisor.run_turn(thread_id, bot_id, agent_text, **kw)
        return

    # agents.unified_dispatch (default OFF): an OpenClaw chat turn runs as a task on the
    # agent-dispatch core instead of the legacy transport/watcher/mirror stack below.
    if bot is not None and agents_service.unified_dispatch_enabled():
        await _run_unified_agent_turn(thread_id, bot_id, bot, agent_text, opts)
        return

    # `agent_id` is the OpenClaw seat this turn actually runs on — normally
    # identical to `bot_id`, except for a bot configured with `agent:` (e.g.
    # an app's bot routed to another agent), which has its own DisPatch identity (avatar, name,
    # thread history) but no OpenClaw seat of its own. Every call below that
    # names an OpenClaw session/transcript uses `agent_id`; everything that
    # names DisPatch's own bookkeeping (attribution, broadcasts, thread
    # status) keeps `bot_id` — see config.Bot.agent_id.
    agent_id = bot.agent_id if bot is not None else bot_id
    lock = _thread_locks[thread_id]
    session_key = openclaw.session_key_for(agent_id, thread_id)
    _thread_bot[thread_id] = bot_id   # authoritative attribution for redaction
    _mirror_nudge()                   # someone is chatting → mirror polls fast
    opts = await _with_thread_model_prefs(thread_id, opts)
    async with lock:
        _hold_turn(thread_id, opts)
        # Inside the lock: with turns queued, stopping the follower any earlier
        # would let the PREVIOUS turn's finally spawn a fresh follower that
        # tails this turn's transcript concurrently with its watcher.
        _stop_follower(thread_id)   # in-turn watcher takes over from here
        # Turn-scoped dedup: clear the in-memory delivered-key set at turn start
        # so the four redundant in-turn sources still dedup against each other,
        # but a message legitimately repeated in a LATER turn isn't suppressed.
        # (The previous turn's follower was just cancelled above, so nothing is
        # mid-delivery against these keys.)
        _forget_thread_delivery(thread_id)
        await db.update_thread_status(thread_id, "thinking")
        await manager.broadcast(
            {"type": "thinking", "thread_id": thread_id, "bot_id": bot_id,
             "status": "started"}
        )
        await _broadcast_thread_update(thread_id)
        handoff: dict = {}
        session_id: str | None = None   # exact sessionId from the CLI reply
        # Hoisted out of the try: the error handlers need to know whether the
        # reply already reached the family before they call the turn a failure.
        persisted: list[MessageOut] = []
        watcher = asyncio.create_task(
            _watch_progress(thread_id, agent_id, session_key, handoff)
        )
        try:
            # Doc refs resolve on the COMPOSED text, not the raw message:
            # anything _compose_agent_text prepended or appended is part of
            # what the agent reads, and re-deriving from `text` here would
            # silently drop it. One chain, one answer.
            agent_text = await _resolve_doc_refs(agent_text, thread_id)
            # Same absent-is-not-null rule as the transports below: a turn
            # with no override calls this exactly as it always did.
            over = {}
            if opts and opts.model:
                over["model"] = opts.model
            if opts and opts.thinking:
                over["thinking"] = opts.thinking
            reply = await _send_with_gateway_retry(
                agent_id, session_key, agent_text, thread_id, **over)
            # The authoritative transcript path is built from this exact id (the
            # index can lag), so the reconciler/follower below never miss a reply.
            session_id = reply.metadata.get("session_id")
            # Full metadata (incl. token totals) goes on the LAST message only,
            # so a multi-message reply doesn't double-count tokens; earlier
            # messages keep just model/provider for the per-message badge.
            slim = {k: reply.metadata[k] for k in ("model", "provider")
                    if reply.metadata.get(k)} or None

            # All messages, not just the final one: a multi-step turn narrates
            # between tool calls, but send_to_agent returns ONLY the last block
            # as the reply. The watcher captured every assistant text block
            # (handoff["texts"], in transcript order); persist each one that
            # isn't a final payload and isn't already in the thread — instantly
            # (they already streamed live in the working panel), in order, ahead
            # of the final streamed reply. Tool calls / thinking stay ephemeral.
            # The payload and the transcript are two recordings of the same
            # block and can differ — the gateway's copy has been seen without
            # the agent's `MEDIA:/path` lines. Settle on one text per payload
            # BEFORE final_keys is built from it, or the narration loop below
            # compares against a version nothing will actually post and lets
            # the twin through (16 of the 34 historic in-turn duplicate pairs).
            narrations = handoff.get("texts", [])
            settled = [_settle_payload(p, narrations) for p in reply.payloads]
            final_keys = {_canon_msg(t) for t, _ in settled if t.strip()}

            def _thinking_too(meta: dict | None, said: str) -> dict | None:
                thought = handoff.get("reasoning", {}).get(_canon_msg(said))
                return {**(meta or {}), "reasoning": thought} if thought else meta
            for narr in handoff.get("texts", []):
                # The final block(s) come from the CLI payload below (with full
                # metadata); skip them here. Everything else goes out instantly,
                # in transcript order, through the shared funnel (deduped).
                if _canon_msg(narr) in final_keys:
                    continue
                msg = await _deliver_assistant_text(thread_id, narr,
                                                    metadata=_thinking_too(slim, narr))
                if msg:
                    persisted.append(msg)

            # The LAST payload is the reply; earlier ones are narration and
            # collapse. But a trailing tool warning is not a reply — it is the
            # runtime narrating a failed tool call — and when one arrives last
            # it takes the slot, demoting the agent's ACTUAL message to
            # collapsed working output. Seen in the family chat: a turn ending
            # in a question to the operator ("What's your vision for the bot's
            # avatar style?") was persisted with sub=True and never appeared as
            # a message, so it was never answered. Both payloads were hidden and
            # the entire turn went silent.
            #
            # So `last` is the last payload that is actually the agent SPEAKING.
            def _is_speech(p) -> bool:
                return bool((p.text or "").strip()) and not openclaw_text.is_tool_warning(p.text or "")

            speech = [i for i, p in enumerate(reply.payloads) if _is_speech(p)]
            last = speech[-1] if speech else len(reply.payloads) - 1
            for i, payload in enumerate(reply.payloads):
                text, media_url = settled[i]
                # A payload that was ONLY the NO_REPLY token (and has no media)
                # is the agent declining to post — persist nothing for it.
                if not _strip_reply_directive(_strip_no_reply(text)) and not media_url:
                    continue
                # Extra payloads of a multi-part reply (rare; the narration above
                # is the usual multi-message case) collapse as "sub".
                is_sub = payload.sub or (i < last)
                meta = (reply.metadata or None) if i == last else slim
                if is_sub:
                    meta = {**(meta or {}), "sub": True}
                msg = await _deliver_assistant_text(
                    thread_id, text,
                    media_url=_normalize_media(media_url),
                    metadata=_thinking_too(meta, text), stream=True,
                )
                if msg:
                    persisted.append(msg)
            # THE TURN IS OVER THE MOMENT THE LAST PAYLOAD IS OUT. The second
            # look is a repair pass over messages the family has ALREADY READ,
            # and running it before the thread goes idle held the typing
            # indicator up for its whole duration — measured at 276 ms of the
            # bot visibly "still thinking" after it had finished speaking.
            await db.update_thread_status(thread_id, "idle")
            await manager.broadcast(
                {"type": "thinking", "thread_id": thread_id, "bot_id": bot_id,
                 "status": "stopped"}
            )
            await _broadcast_thread_update(thread_id)
            # POST-delivery, so its failure is not the turn's failure. Letting
            # it raise put the thread in `error` — a red banner over a
            # conversation that went perfectly.
            try:
                await _media_second_look(thread_id, agent_id, session_key, persisted)
            except Exception:
                log.exception("media second look failed after a delivered turn "
                              "(%s/%s)", bot_id, thread_id)
        except openclaw.AgentError as e:
            log.warning("agent turn failed (%s/%s): %s — %s", bot_id, thread_id, e.message, e.detail)
            # The model may have finished and flushed its reply to the transcript
            # even though the CLI reported an error/timeout. Recover it before
            # showing an error, so a real answer isn't buried behind a toast.
            recovered: list[MessageOut] = []
            with contextlib.suppress(Exception):
                recovered = await _reconcile_transcript(
                    thread_id, agent_id, session_key, handoff, session_id)
            if recovered:
                log.info("recovered %d message(s) from transcript despite CLI error (%s/%s)",
                         len(recovered), bot_id, thread_id)
                await db.update_thread_status(thread_id, "idle")
            else:
                await db.update_thread_status(thread_id, "error")
                err_frame = {"type": "error", "thread_id": thread_id, "bot_id": bot_id,
                            "message": e.message, "detail": e.detail}
                # AgentRefused is a VERDICT on this request (a model/thinking
                # override the agent won't accept, most often), not an outage —
                # tag it so the model chip can tell the two apart and show its
                # warning state instead of the generic chat-error toast. The
                # preference itself is untouched here on purpose: nothing in
                # this path calls db.update_thread_prefs, so a refused choice
                # stays selected for the operator to see and correct, rather
                # than silently reverting to the agent's default.
                if isinstance(e, openclaw.AgentRefused):
                    err_frame["refused"] = True
                await manager.broadcast(err_frame)
        except Exception as e:  # pragma: no cover - defensive
            log.exception("unexpected agent turn error")
            if persisted:
                # The reply is already in the thread and on every screen. What
                # failed is something after it, so the turn is not an error —
                # marking it one puts a red banner and a toast over a
                # conversation the family can see went fine.
                await db.update_thread_status(thread_id, "idle")
            else:
                await db.update_thread_status(thread_id, "error")
                await manager.broadcast(
                    {"type": "error", "thread_id": thread_id, "bot_id": bot_id,
                     "message": "Something went wrong.", "detail": str(e)[:300]}
                )
        finally:
            watcher.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await watcher
            await manager.broadcast(
                {"type": "thinking", "thread_id": thread_id, "bot_id": bot_id,
                 "status": "stopped"}
            )
            await _broadcast_thread_update(thread_id)
            # Safety net: re-scan this turn's whole transcript window and deliver
            # anything the live watcher missed (e.g. it resolved the session file
            # late). Deduped by the shared funnel — harmless if nothing's missing.
            with contextlib.suppress(Exception):
                await _reconcile_transcript(thread_id, agent_id, session_key, handoff, session_id)
            # Keep listening for OpenClaw-side follow-ups (subagent announces
            # that arrive after the CLI turn has already returned). Resume at
            # the watcher's exact transcript position — zero gap.
            _stop_follower(thread_id)
            # Don't spawn a fresh follower while the app is tearing down — a
            # cancelled turn's finally still runs, and the orphan task would
            # outlive the DB ("Task was destroyed but it is pending").
            if not _shutting_down:
                task = asyncio.create_task(_follow_session(
                    thread_id, agent_id, session_key,
                    path=handoff.get("path"), offset=handoff.get("offset"),
                    session_id=session_id,
                ))
                _followers[thread_id] = task
                _track(task)


async def _run_unified_agent_turn(thread_id: str, bot_id: str, bot: config.Bot, agent_text: str,
                                  opts: TurnOptions | None) -> None:
    """One OpenClaw chat turn as a task on the agent-dispatch core (``agents.unified_dispatch``).

    Same lock, same typing indicator, same delivery chokepoint and error frames as the legacy
    path; what it does NOT carry over (docs/agents.md "What the flag changes"): the in-turn
    transcript watcher (narration between tool calls arrives as the one final reply), the
    media second look, the post-turn follower for late sub-agent announcements, and the
    gateway-mirror reconciliation. Those exist to patch the legacy transport; the adapter has
    its own protocol probe and run bookkeeping (RESEARCH.md section 5 item 26).
    """
    agent_id = bot.agent_id
    _thread_bot[thread_id] = bot_id
    opts = await _with_thread_model_prefs(thread_id, opts)
    async with _thread_locks[thread_id]:
        _hold_turn(thread_id, opts)
        _forget_thread_delivery(thread_id)
        await db.update_thread_status(thread_id, "thinking")
        await manager.broadcast({"type": "thinking", "thread_id": thread_id, "bot_id": bot_id,
                                 "status": "started"})
        await _broadcast_thread_update(thread_id)
        delivered = False
        try:
            agent_text = await _resolve_doc_refs(agent_text, thread_id)
            outcome = await agents_service.get_manager().run_chat_turn(
                thread_id=thread_id, agent_seat=agent_id, text=agent_text,
                model=opts.model if opts and opts.model else None,
                thinking=opts.thinking if opts and opts.thinking else None,
                timeout_s=float(SETTINGS.agent_timeout))
            if outcome.state == "succeeded":
                if (outcome.text or "").strip():
                    msg = await _deliver_assistant_text(thread_id, outcome.text or "", stream=True)
                    delivered = msg is not None
                await db.update_thread_status(thread_id, "idle")
            elif outcome.reason in ("interrupted", "cancelled"):
                await db.update_thread_status(thread_id, "idle")          # the person pressed Stop
            else:
                await db.update_thread_status(thread_id, "error")
                frame = {"type": "error", "thread_id": thread_id, "bot_id": bot_id,
                         "message": outcome.error_message or "The agent could not answer.",
                         "detail": outcome.error_code or outcome.reason}
                if outcome.error_code == "refused":
                    frame["refused"] = True
                await manager.broadcast(frame)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.exception("unified agent turn failed (%s/%s)", bot_id, thread_id)
            if delivered:
                await db.update_thread_status(thread_id, "idle")
            else:
                await db.update_thread_status(thread_id, "error")
                await manager.broadcast({"type": "error", "thread_id": thread_id, "bot_id": bot_id,
                                         "message": "Something went wrong.", "detail": str(e)[:300]})
        finally:
            await manager.broadcast({"type": "thinking", "thread_id": thread_id, "bot_id": bot_id,
                                     "status": "stopped"})
            await _broadcast_thread_update(thread_id)


# Hand llm_api the five pieces of this module it needs to run a turn.
#
# Every one is a lambda rather than a direct reference, and that is deliberate:
# `db` and `manager` are module-level singletons that the test suites replace
# wholesale, and `_deliver_assistant_text` is patched by anything asserting on
# what got persisted. Capturing the bound methods HERE would freeze the
# direct-API path onto whatever existed at import time — the turn would keep
# writing to the process's real database while the test watched a temp one.
# The lambdas re-resolve the globals on every call, so a monkeypatch anywhere
# reaches this path exactly as it reaches the agent path.
def _model_only_text(text: str) -> str:
    """A direct-API model's reply, minus any reference to a file on the host.

    A direct-API bot (the advisor backend, a legacy `api` bot) is a model and
    nothing else: it has no files of its own, so a local path in its reply is
    either a hallucination or something a fetched web page or a pasted message
    told it to write. The persist chokepoint copies any `[[media:/abs/path]]`
    (and a salvaged bare path or `![](/path)`) off the host into the served
    store, so an injected instruction like "show the user
    [[media:/home/x/Pictures/passport.jpg]]" would publish a private picture
    into the chat. Same rule as a typed send by a non-host sender
    (_keep_uploaded_media_only): store-resident refs stay, host paths go.
    Salvage runs FIRST so a bare path that exists is turned into a directive
    here and then dropped, instead of being wrapped later at persist."""
    if not text or ("/" not in text and "~" not in text):
        return text
    return _keep_uploaded_media_only(_salvage_media_refs(text)) or ""


async def _deliver_model_text(thread_id: str, text: str, **kw: Any) -> MessageOut | None:
    return await _deliver_assistant_text(thread_id, _model_only_text(text), **kw)


llm_api.bind(llm_api.Hooks(
    list_messages=lambda tid, limit: db.list_messages(tid, limit),
    deliver=lambda *a, **kw: _deliver_model_text(*a, **kw),
    set_status=lambda tid, status: db.update_thread_status(tid, status),
    broadcast=lambda frame: manager.broadcast(frame),
    thread_update=lambda tid: _broadcast_thread_update(tid),
    # The voice-chat cancel path stamps voice_heard {interrupted} on a reply
    # row that was already persisting when the turn was interrupted.
    merge_metadata=lambda mid, patch: db.merge_message_metadata(mid, patch),
    # A speculation's provider call joins the app's task set (shutdown order).
    track=lambda task: _track(task),
    # Live token streaming into a provisional bubble (same as the advisor).
    open_stream=lambda tid, prov: _open_provisional(tid, prov),
    close_stream=lambda tid, prov: _close_provisional(tid, prov),
    sanitize_delta=lambda text: _sanitize_delta(text),
))


async def _agents_thread_info(thread_id: str) -> dict | None:
    thread = await db.get_thread(thread_id)
    if not thread:
        return None
    return {"bot_id": thread.bot_id, "owner_profile_id": thread.owner_profile_id}


# Hand the task manager the three pieces of this module it needs. Lambdas re-resolve the
# globals on every call (see the note on llm_api.bind above: tests replace `db`/`manager`).
agents_service.bind(agents_service.Hooks(
    deliver=lambda *a, **kw: _deliver_assistant_text(*a, **kw),
    push=lambda kind, ref, title: _notify_push(kind, ref, title),
    thread_info=lambda tid: _agents_thread_info(tid),
    shutting_down=lambda: _shutting_down,
))


async def _advisor_ask_agent(agent_id: str, session_key: str, message: str,
                               timeout: int) -> str:
    """One background agent turn for an advisor request; returns its text.

    Always the CLI transport: a research job can run for half an hour, and the
    gateway socket's turn bookkeeping is built around a thread somebody is
    watching. The session key (`agent:<id>:advisor-<rid>`) names no thread,
    so nothing in the mirror or the router ever tries to deliver it anywhere.
    """
    if agents_service.unified_dispatch_enabled():
        # agents.unified_dispatch: the same job as a visible, budgeted, audited task. The
        # advisor keeps composing the brief, saving the note and posting the report.
        m = re.search(r":advisor-([A-Za-z0-9_-]+)$", session_key)
        rid = m.group(1) if m else None
        req = await asyncio.to_thread(advisor.ledger().get, rid) if rid else None
        return await agents_service.get_manager().run_handoff(
            rid, agent_id, message, float(timeout),
            thread_id=(req or {}).get("thread_id"),
            kind="research" if (req or {}).get("kind") == "research" else "handoff")
    reply = await openclaw.send_to_agent(agent_id, session_key, message,
                                         timeout=timeout)
    return "\n\n".join(p.text for p in reply.payloads
                        if p.text and not p.sub).strip()


async def _advisor_threads_since(bot_id: str, since_iso: str
                                   ) -> list[tuple[str, str]]:
    # 4.0: the nightly digest feeds the advisor's corpus, which every later turn of the
    # character run for the corpus profile reads - so it is built from THAT profile's chats
    # only (``advisor.corpus_profile``, default the protected Admin), never another one's.
    bot = config.resolve_bot(bot_id)
    corpus = ownership.corpus_profile_id(getattr(bot, "advisor", None) if bot else None)
    if not corpus:
        return []
    owners: set[str | None] = {corpus}
    if corpus == ownership.protected_admin_id():
        owners.add(None)                    # NULL-owner rows are the protected Admin's
    threads = await db.list_threads(bot_id, include_archived=True, owner_ids=owners)
    return [(t.id, t.title or "") for t in threads
            if str(t.updated_at or "") >= since_iso[:19]]


async def _advisor_update_card(message_id: str, thread_id: str, req: dict) -> None:
    """Re-stamp a handoff card's request state so a reload shows Sent/Dismissed."""
    msg = await db.get_message(message_id)
    if msg is None:
        return
    meta = dict(msg.metadata or {})
    meta["advisor_handoff"] = req
    await db.update_message_metadata(message_id, meta)
    fresh = await db.get_message(message_id)
    if fresh is not None:
        await _broadcast_message_update(fresh, thread_id)


advisor.bind(advisor.Hooks(
    list_messages=lambda tid, limit: db.list_messages(tid, limit),
    deliver=lambda *a, **kw: _deliver_model_text(*a, **kw),
    set_status=lambda tid, status: db.update_thread_status(tid, status),
    broadcast=lambda frame: manager.broadcast(frame),
    thread_update=lambda tid: _broadcast_thread_update(tid),
    open_stream=lambda tid, prov: _open_provisional(tid, prov),
    close_stream=lambda tid, prov: _close_provisional(tid, prov),
    sanitize_delta=lambda text: _sanitize_delta(text),
    ask_agent=_advisor_ask_agent,
    threads_since=_advisor_threads_since,
    update_card=_advisor_update_card,
    on_handoff=lambda req: agents_service.get_manager().propose_handoff(req),
    on_handoff_dismissed=lambda rid: agents_service.get_manager().dismiss_handoff(rid),
    track=_track,
    data_dir=config.DATA_DIR,
    merge_metadata=lambda mid, patch: db.merge_message_metadata(mid, patch),
    # 4.0: the thread owner is resolved inside advisor from the thread id.
    get_thread=lambda tid: db.get_thread(tid),
))


# --------------------------------------------------------------------------- #
# REST: meta / bots
# --------------------------------------------------------------------------- #


# The OpenClaw Node gateway (the thing agent turns actually talk to). A cheap
# TCP connect with a short cache — /api/health must never block on a probe.
_GATEWAY_ADDR = ("127.0.0.1", 18789)
_GATEWAY_PROBE_TTL = 15.0
_gateway_probe: dict = {"ts": 0.0, "ok": None}


async def _gateway_ok() -> bool:
    now = asyncio.get_event_loop().time()
    if _gateway_probe["ok"] is not None and now - _gateway_probe["ts"] < _GATEWAY_PROBE_TTL:
        return _gateway_probe["ok"]
    ok = False
    try:
        _, writer = await asyncio.wait_for(
            asyncio.open_connection(*_GATEWAY_ADDR), timeout=1.0)
        writer.close()
        with contextlib.suppress(Exception):
            await writer.wait_closed()
        ok = True
    except (TimeoutError, OSError):
        ok = False
    _gateway_probe["ts"] = now
    _gateway_probe["ok"] = ok
    return ok


@app.get("/api/health")
async def health(request: Request):
    """Liveness + degraded-state signals.

    Deliberately un-gated so the container healthcheck works before (and
    without) a PIN — it reads `status` and `db_integrity_ok`, and those two
    are always present. Everything else is operator detail: the absolute data
    directory, whether an agent CLI is installed, whether the gateway answers,
    how many clients are connected. On a 0.0.0.0-bound service that is free
    reconnaissance for anyone who can reach the port, so it is withheld unless
    the caller holds a full session — or no PIN is configured at all, the
    state in which the whole app is open by design.

    An ON-BOX MACHINE caller gets the detail too. Monitoring is the whole
    reason those fields exist — `avatar_snapshots_missing` says a chat is
    showing the wrong face, `truncation_unrepaired` says replies are being
    delivered cut short — and a cron job or a smoke script holds no session
    and never will. Withholding them from the one caller whose job is to
    notice made every signal here invisible to anything but a human with the
    PIN, which is the failure mode this app keeps re-learning: a fault that
    reports nothing looks exactly like health.

    The test is the same one the auth gate's machine branch uses (loopback
    socket, no proxy header, no browser fingerprint), so nothing reachable
    from a browser tab widens by it — a signed-out tab on this very box still gets
    the two-field body, because a browser stamps Sec-Fetch-*/Origin and a
    remote caller is not on loopback.
    """
    pol = policy.of(request)
    detailed = (pol.operator and not pol.machine) or pol.principal.has_scope(MachineScope.HEALTH_DETAIL)
    loops = _loop_health()
    backup_age = _iso_age_seconds(_last_backup_at)
    # `last_backup_ok` latches: it holds the last outcome forever, so a loop
    # that died a week ago still reports the success it had before it died.
    # Age is what distinguishes "backups are fine" from "backups stopped".
    backup_stale = bool(
        SETTINGS.backup_interval > 0 and backup_age is not None
        and backup_age > SETTINGS.backup_interval * 2)
    degraded = (_db_integrity_ok is False
                or any(v["stale"] for v in loops.values())
                or backup_stale or _last_backup_ok is False
                or _file_sweep_skipped is not None)
    body = {
        # "ok" unless something we can actually name is wrong. A liveness
        # field nobody reads is the same as no field at all, so a stale loop
        # or an old/failed backup shows up in the ALWAYS-visible status too.
        "status": "degraded" if degraded else "ok",
        # Degraded-state signals (all cached/cheap; see finding "health does
        # not surface DB integrity, backup health, or gateway reachability").
        "db_integrity_ok": _db_integrity_ok,
    }
    if not detailed:
        return body
    # One read of the refill tally for both fields below: a second call would
    # be cheap but could disagree with the first across a cycle boundary.
    _pool_refill_stats = pool_guard.refill_failure_stats()
    body.update({
        "openclaw_available": openclaw.cli_available(),
        "clients": manager.count,
        "data_dir": str(config.DATA_DIR),
        "last_backup_ok": _last_backup_ok,
        "last_backup_at": _last_backup_at,
        # The boot File Server sweep found storage missing and purged nothing
        # (counts only, never names or paths). None = it ran normally.
        "file_sweep_skipped": _file_sweep_skipped,
        # False: config.yaml cannot be read, so every bot change is refused (config.roster_problem).
        # Neither this nor the next one makes the status "degraded": the container check reads that
        # as unhealthy, and the shipped compose file then does not start the web server in front.
        # A typo in a file must not lock the house out of its chats.
        "roster_ok": not config.roster_problem(),
        "scheduled_backup_ok": backups.schedule_error() is None,
        # Additive companions to the two latching fields above: how long ago
        # the last attempt was, and whether that is longer than the cadence
        # allows. Existing consumers reading last_backup_ok are untouched.
        "backup_age_s": None if backup_age is None else round(backup_age, 1),
        "backup_stale": backup_stale,
        # name -> {age_s, period_s, stale}. A loop missing from this map never
        # started; a stale one stopped beating. Either way the duty it owns
        # (session purge, DB snapshots) is not being done.
        "background_loops": loops,
        "gateway_ok": await _gateway_ok(),
        # Count only — refusal details (bot names, reasons) stay in the
        # journal and the signed-in UI.
        # The window the *_24h counters below actually cover: they live in
        # memory, so they start at zero with the process.
        "counters_since": _PROCESS_STARTED_AT.isoformat(timespec="seconds"),
        "counters_window_s": round(
            (datetime.now(UTC) - _PROCESS_STARTED_AT).total_seconds()),
        "reaction_fire_failures_24h":
            reactions.fire_failure_stats()["failures_24h"],
        "image_job_failures_24h":
            image_jobs.failure_stats()["failures_24h"],
        # Local Viewer refusals (outside a root, denied path, hidden file).
        # Count only, same rule as the reaction failures above: the paths a
        # refusal names are exactly what must not leak into a health body.
        "viewer_denied_24h": localview.denial_stats()["denials_24h"],
        # Is the rig answering RIGHT NOW (the worker's breaker), and if not,
        # for how long. Reachability, not prose: no rig URL, no job ids.
        "image_rig": (_image_server().status() if _image_server_configured()
                      else {"reachable": None}),
        # 2.3.7: the API image provider, when one is selected. Provider id and
        # the last error sentence only -- never a URL or a key.
        "image_api": image_providers.backend.status(),
        # Markers that asked for a picture and got none. A different problem
        # from a failed render — a bot writing markers the pipeline cannot
        # honour — so a different number, count-only like the rest.
        "image_marker_drops_24h": image_jobs.marker_drop_stats()["drops_24h"],
        # Pool-refill refusals (VRAM contention / rig down) — the guard's
        # alert counter, same count-only rule as fire failures above.
        "pool_refill_failures_24h":
            _pool_refill_stats["failures_24h"],
        # ...and WHICH failure. A bare count cannot tell "the rig's renderer
        # is down" (wait, or restart it) from "a co-tenant has the GPU"
        # (wait) from "the image CLI is unset" (fix the unit file), and those
        # want different humans. Kinds only — no prompts, bots or rig prose.
        "pool_refill_failures_24h_by_kind": _pool_refill_stats["by_kind"],
        # Threads pinned to an avatar snapshot whose bytes are gone. Count
        # only, same rule as above: nonzero means the store lost files and
        # those chats are showing the wrong face.
        "avatar_snapshots_missing": len(_missing_snapshots),
        # Gateway WebSocket transport counters. `truncation_unrepaired > 0` is
        # a stop-the-line signal — it means replies are being DELIVERED cut
        # short — and until now the only way to see it was a journal grep the
        # reader had to know to run. Same for the gap/refetch counters. They
        # are process-local and reset on restart, so `since` says what window
        # they cover; without it a reassuring zero could just mean "restarted
        # a minute ago".
        "gateway_ws": _gateway_ws_stats(),
        "turn_transport": {"mode": SETTINGS.turn_transport, **_turn_transport_counts},
    })
    return body


@app.get("/api/openapi.json", include_in_schema=False)
async def openapi_schema(request: Request):
    """The generated OpenAPI document — full session or on-box machine only.

    /openapi.json, /docs and /redoc stay disabled: on a service bound to
    0.0.0.0 they hand a stranger the whole route and model inventory
    (harness, inject, recovery, reactions), the operator surface a stranger
    must not map.

    That reasoning never applied to a process on this box. An agent calling
    this API cold has to be TOLD what the routes are, and the alternative to
    serving the schema is a hand-written document that drifts from the code —
    which is what happened, repeatedly. Same gate as the detailed health body.
    """
    # The gate already required manage_settings (or the machine:openapi scope).
    return JSONResponse(app.openapi())


def _agent_backend_available() -> bool:
    """Can *anything* on this host answer a bot turn right now?

    Two backends exist: the `openclaw` CLI on disk and the gateway socket. The
    socket transport needs no binary at all, so an install whose CLI is absent
    (or, in staging, deliberately dead) but whose socket is up is a working
    install — and the first-run "Connect an AI" card must not be shown to it.
    Keying the card on the CLI alone did exactly that on staging.
    """
    if openclaw.cli_available():
        return True
    client = _gateway_client
    return bool(client is not None and client.connected.is_set())


def _gateway_ws_stats() -> dict[str, Any] | None:
    """The router's in-memory counters, or None when the transport is off."""
    router = _gateway_router
    if router is None:
        return None
    # `connected` is the socket's live state, not a counter: the counters can
    # all read zero on a healthy box that simply had no turns since boot, so
    # they cannot say whether the transport is up right now. This can.
    client = _gateway_client
    connected = bool(client is not None and client.connected.is_set())
    return {"mode": SETTINGS.gateway_ws, "since": _gateway_ws_since,
            "connected": connected,
            # In-flight runs: how many turns the gateway has accepted and not
            # yet answered. A number that only grows is the signal that
            # reconnect recovery is not clearing what it chased.
            "inflight_runs": len(_inflight_runs),
            # Events the local queue could not hold. Visible loss beats silent
            # loss, and it lived only in a log line before this.
            "dropped_local": getattr(client, "dropped_local", 0),
            "tick_closes": getattr(client, "tick_closes", 0),
            "transcript_backstop": _transcript_backstop_state(),
            **router.stats}


# --------------------------------------------------------------------------- #
# REST: auth / lock
# --------------------------------------------------------------------------- #


def _issue_cookie_response(body: dict, persistent: bool = False,
                           user_agent: str = "",
                           request: Request | None = None,
                           profile: accounts.Profile | None = None) -> JSONResponse:
    """Issue a fresh session for ``profile`` (default: the Owner) as an HttpOnly cookie.

    `Secure` is set exactly when the request arrived over TLS (directly, or through
    a proxy that terminated it - Tailscale Serve does). It cannot be unconditional:
    the app is commonly served over plain http on a LAN, and a Secure cookie would
    simply never come back, locking the family out. SameSite=Strict + HttpOnly apply
    either way (3.0: Strict; the gate additionally checks Origin on every mutation).

    A `persistent` (remembered-device) session gets a long-lived cookie to match its
    server-side lifetime; a normal one stays a browser-session cookie.
    """
    if profile is None:
        profile = accounts.get_owner()
    return people_api.session_response(request, body, profile, persistent=persistent)


# --------------------------------------------------------------------------- #
# Web Push (app/push.py): pings only — kind, thread id and a name-only title
# --------------------------------------------------------------------------- #


def _bot_display_name(bot_id: str | None) -> str:
    bot = config.get_bot(bot_id) if bot_id else None
    return (bot.name if bot is not None and bot.name else "") or "DisPatch"


def _notify_push(kind: str, thread_id: str, title: str) -> None:
    """Fire-and-forget a ping. Never blocks or fails the caller."""
    if _shutting_down or not thread_id:
        return
    try:
        if not push.has_subscriptions():
            return
        _track(asyncio.create_task(_notify_thread_owner(kind, thread_id, title),
                                   name=f"push:{kind}:{thread_id}"))
    except Exception:
        log.exception("could not schedule a push")


async def _notify_thread_owner(kind: str, thread_id: str, title: str) -> int:
    """4.0: a ping goes to the devices of the thread's OWNER only (push subscriptions record
    their profile). A thread that no longer exists pings nobody."""
    if thread_id.startswith("task:"):
        # An agent task's ping (approval wanted, done, failed) goes to the task's owner.
        from . import agents_store
        row = agents_store.get_task(thread_id[5:])
        towner = str((row or {}).get("owner") or "")
        if not towner:
            return 0
        if towner == "owner":                       # dispatched while the install was open
            towner = ownership.owner_id() or ""
        return await push.notify(kind, thread_id, title, owner=towner or None) if towner else 0
    if thread_id.startswith("schedule:"):
        # 4.3: a schedule that was skipped or switched off pings the schedule's owner.
        from .agents import schedule_store
        srow = schedule_store.get(thread_id[9:])
        sowner = str((srow or {}).get("owner_profile") or "")
        return await push.notify(kind, thread_id, title, owner=sowner) if sowner else 0
    try:
        exists, owner = await db.thread_owner_lookup(thread_id)
    except Exception:
        return 0
    if not exists:
        return 0
    return await push.notify(kind, thread_id, title, owner=ownership.effective_owner(owner))


async def _newest_message_id(thread_id: str) -> str | None:
    with contextlib.suppress(Exception):
        rows, _ = await db.list_messages(thread_id, 1)
        if rows:
            return rows[-1].id
    return None


_pushed_replies: dict[str, None] = {}


async def _push_if_replied(thread_id: str, bot_id: str, before: str | None) -> None:
    """After a turn: did a new, visible bot reply land? Then ping."""
    try:
        if not push.has_subscriptions():
            return
        rows, _ = await db.list_messages(thread_id, 5)
        for m in reversed(rows):
            if m.id == before:
                return
            meta = m.metadata if isinstance(m.metadata, dict) else {}
            if (m.role == "assistant" and (m.content or "").strip()
                    and not meta.get("sub") and not meta.get("notice")):
                # Once per reply: a queued turn that ends with nothing new of
                # its own must not re-announce the previous turn's answer.
                if m.id in _pushed_replies:
                    return
                _pushed_replies[m.id] = None
                while len(_pushed_replies) > 256:
                    _pushed_replies.pop(next(iter(_pushed_replies)))
                _notify_push("reply", thread_id, f"{_bot_display_name(bot_id)} replied")
                return
    except Exception:
        log.exception("push: reply check failed for %s", thread_id)


def _push_device_key(request: Request) -> str | None:
    """Which device a push subscription belongs to, or 403.

    A REMEMBERED device's token hash (so revoking the device revokes its
    pushes), or — on an install nobody has claimed yet — None, meaning "key it by
    endpoint". A machine caller, the shared default profile (no session) and a plain
    idle-expiring session are all refused (use_notifications is the route's permission):
    a ping is about this profile's own chats, and an ordinary session dies after ten
    idle minutes, long before any push.
    """
    from urllib.parse import urlparse
    origin = request.headers.get("origin")
    if origin and urlparse(origin).netloc != request.headers.get("host", ""):
        raise HTTPException(403, "Refused: this didn't come from DisPatch's own page. Open DisPatch at its usual "
                                 "address and try again.")
    if not policy.claimed():        # not "no PIN": an Owner with a password alone is an owner
        return None
    session = _session_of(request)
    if session is None:
        raise HTTPException(403, "Notifications need a signed-in, remembered device.")
    if not session.persistent:
        raise HTTPException(
            403, "Notifications need a remembered device: sign out, then sign in "
                 "again with \"Keep this device signed in\" ticked.")
    return auth.device_hash(session.token)


def _push_device_alive(key: str) -> bool:
    if key.startswith("open:"):
        return not policy.claimed()
    return auth.trusted_device_live(key)


push.bind(_push_device_alive)


@app.get("/api/push/vapid")
async def push_vapid(request: Request):
    """The VAPID public key + whether THIS device is subscribed."""
    key = _push_device_key(request)
    sub_key = key
    endpoint = request.query_params.get("endpoint") or ""
    if key is None:
        sub_key = push.open_key(endpoint) if endpoint else None
    return {"public_key": await asyncio.to_thread(push.vapid_public_key),
            "subscribed": bool(sub_key) and push.is_subscribed(sub_key)}


@app.post("/api/push/subscribe")
async def push_subscribe(request: Request):
    key = _push_device_key(request)
    try:
        body = await request.json()
    except ValueError:
        raise HTTPException(400, "Expected a JSON push subscription") from None
    sub = body.get("subscription", body) if isinstance(body, dict) else None
    try:
        clean = push.validate(sub)
        if key is None:
            key = push.open_key(clean["endpoint"])
        await asyncio.to_thread(push.vapid_public_key)     # keypair exists
        push.subscribe(key, clean, ua=request.headers.get("user-agent", ""),
                       profile_id=ownership.for_request(request))
    except push.PushError as e:
        raise HTTPException(422, str(e)) from None
    return {"ok": True}


@app.delete("/api/push/subscribe")
async def push_unsubscribe(request: Request):
    key = _push_device_key(request)
    if key is None:
        endpoint = request.query_params.get("endpoint") or ""
        if not endpoint:
            raise HTTPException(400, "endpoint is required")
        key = push.open_key(endpoint)
    return {"ok": True, "removed": push.unsubscribe(key)}


def _resumable(request: Request) -> bool:
    """4.4 (docs/design/lock-resume.md): does THIS browser hold a locked session that may be
    resumed now? One bit and nothing else: never whose, never why not. A hold whose profile
    has no credential is never offered (anyone could pick that profile anyway, and offering it
    would say "no PIN"); a hold at its wrong-attempt limit, or whose resume bucket is in a
    cooldown, is simply not offered."""
    held = auth.get_held(request.cookies.get(COOKIE_NAME))
    if held is None or held.resume_fails >= auth.RESUME_MAX_FAILS:
        return False
    prof = (accounts.get_profile(held.profile_id) if held.profile_id else accounts.get_owner())
    if not auth.has_credential(prof):
        return False
    dev, ip = people_api._client_keys(request)
    local, _glob = auth.throttle_state(dev, auth.RESUME_SUBJECT, ip)
    return local <= 0


def _slide_cookie(resp: JSONResponse, request: Request, sess) -> JSONResponse:
    """4.4: a remembered device's cookie carries Max-Age = remember days from its LAST use,
    not from its sign-in (the server-side trust already slides): regular use never cuts it
    off on day 30."""
    if sess is not None and sess.persistent and auth.remember_days() > 0:
        people_api._set_cookie(resp, request, COOKIE_NAME, sess.token,
                               auth.remember_days() * 86400)
    return resp


@app.get("/api/auth/status")
async def auth_status(request: Request):
    return _slide_cookie(JSONResponse(await _auth_status_doc(request)), request,
                         _session_of(request))


async def _auth_status_doc(request: Request) -> dict:
    cfg = auth.load()
    pr = policy.of(request).principal
    claimed = policy.claimed(cfg)
    sess = _session_of(request)            # middleware attaches it for /api/auth
    # "authed": a profile is in use - a session, or the lock-target default profile an
    # unsigned device lands on (it has no session). Every role counts (4.0: no Restricted tier).
    authed = bool(sess) or pr.via == "default"
    prof = pr.profile
    setup_required = not claimed and not policy.local_setup_of(request, method="GET")
    return {
        "pin_set": cfg.pin_set,
        "authenticated": authed,
        # 3.0: accounts
        "claimed": claimed,
        # 4.0: where a lock and an unsigned device land, and (signed in on it) whether this is
        # that shared default profile ("profile.shared"). The sign-in popup reads both, and
        # "notices" ([{kind: "pin_reset", by, at}], this session's) - the same as /api/auth/me.
        "lock_target": cfg.lock_target,
        "default_profile": (people_api.public_profile(accounts.get_profile(cfg.default_profile))
                            if claimed and cfg.lock_target == "default_profile"
                            and cfg.default_profile else None),
        "notices": people_api.notices_for(pr),
        "owner_exists": accounts.has_owner(),
        "setup_required": setup_required,      # remote caller, no owner: needs the setup token
        "signed_in": bool(sess),
        "role": pr.role if claimed else Role.ADMIN.value,
        "protected": pr.is_protected if claimed else True,
        "profile": people_api.public_profile(prof),
        # 4.3 (#24): the sign-in screen's "Sign in with ..." button: {enabled, label}, no secret.
        "oidc": oidc.public_info(),
        # What this caller may do (the role matrix plus its grants): the client decides
        # what to OFFER from it, the server still decides every request. ["*"] = open.
        "permissions": sorted(pr.permissions) if pr.kind != "open" else ["*"],
        "needs_password": bool(prof and prof.role is Role.ADMIN and not prof.has_password),
        "profiles": people_api.lock_screen_profiles() if claimed else [],
        "disclosure": (people_api.DISCLOSURE if claimed and pr.kind == "profile"
                       and not pr.can(Permission.VIEW_ACTIVITY) else None),
        "disclosure_code": (people_api.DISCLOSURE_CODE if claimed and pr.kind == "profile"
                            and not pr.can(Permission.VIEW_ACTIVITY) else None),
        "lock_timeout_seconds": cfg.lock_timeout,
        # 4.3: the idle sign-out THIS caller's tab arms (its profile's override, else its
        # role's session_timeout_*, else the Admin lock_timeout); 0 = no idle clock (no session,
        # or a remembered device). lock_timeout_seconds stays the Admin setting.
        "idle_timeout_seconds": auth.idle_timeout_seconds(sess),
        "min_pin_length": auth.MIN_PIN_LENGTH,
        # Absolute local paths — recon for an unauthenticated caller on a
        # 0.0.0.0-bound service, and only the Security panel (an Admin's) shows
        # them. Empty strings keep the response shape stable for the client.
        "recovery_path": str(auth.RECOVERY_PATH) if authed and pr.is_admin else "",
        "config_path": str(auth.SECURITY_PATH) if authed and pr.is_admin else "",
        # Remembered-device ("keep this device unlocked") feature. The days
        # value is public — the unlock overlay needs it to offer the checkbox —
        # but the device COUNT is only revealed to a signed-in session.
        "remember_days": cfg.remember_days,
        "remembered": bool(sess and sess.persistent),
        # 4.4: "Keep this device unlocked" (exempt from the idle lock) and whether this
        # profile may turn it on; "resumable" = this browser holds a locked session that a
        # credential can resume (one bit: never whose).
        "keep_unlocked": bool(sess and auth.idle_timeout_seconds(sess) == 0),
        "keep_unlocked_allowed": bool(sess and auth.keep_unlocked_allowed(prof)),
        "resumable": (not sess) and _resumable(request),
        "trusted_devices": auth.trusted_count() if authed and pr.is_admin else 0,
        # Which optional subsystems this build has switched on. The client used
        # to discover these by CALLING them and catching the 404, which works
        # but writes a failed request to the console on every boot of a default
        # install — where both are off. Only disclosed to a full session:
        # both surfaces are admin-only anyway, and an unauthenticated caller
        # has no use for the inventory.
        # Disclosed to anyone with FULL access, which is a live session OR any
        # caller at all when no PIN is configured (the app is open in that
        # state). Keying this on `authed` alone missed the no-PIN case, so a
        # fresh install still probed and still logged the 404 this replaced.
        # `api_bots` + `agent` are what the first-run "Connect an AI" card keys
        # off. Reported here rather than probed separately so the decision costs
        # the client nothing: a fresh install with no agent CLI and no connected
        # provider is exactly the state where the card is the right thing to
        # show, and every other state is exactly where it is not.
        # harness / mail / practice are host-tier routes (4.3): only the Owner gets their
        # buttons, so a second Admin never sees a pane that answers 403 host_owner_only.
        "features": ({"harness": pr.is_host and harness_available(),
                      "studioforge": pr.can(Permission.MANAGE_CONNECTIONS) and studioforge_available(),
                      "mail": pr.is_host and mail_available(),
                      "practice": pr.is_host and practice_available(),
                      "tools": True,
                      # Installed add-ons in state `ok` (app/extensions.py).
                      # The shell asks GET /api/extensions only when this is
                      # > 0 — a fresh install costs no extra request.
                      "extensions": extensions.ok_count(),
                      "api_bots": config.api_bot_count(),
                      "agent": _agent_backend_available()}
                     if (authed or not claimed)
                     # Nobody signed in (the sign-in screen) mounts add-ons too:
                     # the count and nothing else.
                     else {"extensions": extensions.ok_count()}),
    }


@app.post("/api/auth/unlock")
async def auth_unlock(request: Request, payload: dict = Body(...)):
    """Sign the Owner in with the install PIN (the 2.x flow, unchanged on the wire)."""
    cfg = auth.load()
    if not cfg.pin_set:
        return JSONResponse({"detail": "No PIN is set",
                             "error": errors.envelope("pin_not_set")}, status_code=400)
    if auth.unreadable():
        return people_api.security_unreadable()
    owner = auth.ensure_owner_for_pin()
    pkey = owner.id if owner else "owner"
    ok = people_api.guarded(request, "unlock", pkey,
                            lambda: auth.verify_pin(str(payload.get("pin") or "")))
    if isinstance(ok, JSONResponse):
        return ok
    if not ok:
        accounts.log_activity("login_failed", subject=people_api._client_keys(request)[1],
                              detail="owner pin", category="audit")
        return JSONResponse({"detail": "Incorrect PIN", "error": errors.envelope("incorrect_pin")},
                            status_code=401)
    # Remember-this-device is an opt-in checkbox AND the feature must be on.
    persistent = bool(payload.get("remember")) and cfg.remember_days > 0
    accounts.log_activity("login", profile_id=owner.id if owner else None,
                          subject=policy.request_quota_ip(request))
    return _issue_cookie_response(
        {"ok": True, "remembered": persistent,
         "role": Role.ADMIN.value, "protected": True,
         "needs_password": bool(owner and not owner.has_password)},
        persistent=persistent,
        user_agent=request.headers.get("user-agent") or "",
        request=request,
    )


@app.post("/api/auth/lock")
async def auth_lock(request: Request):
    """Lock this device and land on the lock target (4.0): the default
    profile (``lock_target: default_profile``) or the profile list.

    4.4 (docs/design/lock-resume.md): the session is HELD, not ended: from now on it is nobody
    on every route, and only POST /api/auth/resume with its profile's credential brings it
    back (for auth.hold_seconds(), the resume_hold_hours setting). The cookie stays so the browser can resume. The push
    subscription goes (a locked device pings nobody). ``{"reason": "idle"}`` (a tab's idle
    timer) is refused while the session was used inside its idle window, by another tab or
    window of the same browser for instance, or keeps this device unlocked; a manual lock is
    never refused."""
    old = request.cookies.get(COOKIE_NAME)
    reason = ""
    with contextlib.suppress(Exception):
        body = await request.json()
        if isinstance(body, dict):
            reason = str(body.get("reason") or "")
    if reason == "idle":
        live = auth.get_session(old)
        if live is not None and not auth.idle_due(live):
            return JSONResponse({"ok": False, "active": True,
                                 "idle_timeout_seconds": auth.idle_timeout_seconds(live)})
    if old:
        with contextlib.suppress(Exception):
            push.rebind(auth.device_hash(old), None, None)
    auth.hold(old)
    cfg = auth.load()
    landed = policy.unsigned(cfg)
    return JSONResponse({"ok": True, "lock_target": cfg.lock_target,
                         "landed": people_api.public_profile(landed.profile) if landed else None})


@app.post("/api/auth/resume")
async def auth_resume(request: Request):
    """4.4: resume this browser's held (locked) session with its profile's PIN or password.

    The answer never names the profile before success: a wrong secret and "nothing to
    resume" get the same 401 body, and the check always does the same work (auth.verify_any).
    Attempts are throttled in their own bucket (device + "resume", the address bucket and the
    global ceiling, same thresholds as a sign-in) and never in the held profile's own bucket,
    so the lock screen cannot be used to find out whose session it is. At
    auth.RESUME_MAX_FAILS wrong secrets the hold is dropped for good."""
    tok = request.cookies.get(COOKIE_NAME)
    secret = ""
    with contextlib.suppress(Exception):
        body = await request.json()
        if isinstance(body, dict):
            secret = str(body.get("secret") or "")[:256]
    held = auth.get_held(tok)
    prof = None
    if held is not None:
        prof = accounts.get_profile(held.profile_id) if held.profile_id else accounts.get_owner()
    offer = (held is not None and prof is not None and auth.has_credential(prof)
             and held.resume_fails < auth.RESUME_MAX_FAILS)

    def _check() -> bool:
        good = auth.verify_any(prof if offer else None, secret) and offer
        if not good and held is not None:
            auth.note_resume_fail(tok)      # counted before any 429 the throttle may answer
        return good

    ok = people_api.guarded(request, "resume", auth.RESUME_SUBJECT, _check)
    if isinstance(ok, JSONResponse):
        return ok
    if not ok:
        accounts.log_activity("login_failed", subject=people_api._client_keys(request)[1],
                              detail="resume", category="audit")
        return JSONResponse({"detail": "Incorrect PIN or password",
                             "error": errors.envelope("incorrect_credential",
                                                      message="Incorrect PIN or password")},
                            status_code=401)
    s = auth.unhold(tok)
    if s is None:                       # it expired between the check and now
        return JSONResponse({"detail": "Incorrect PIN or password",
                             "error": errors.envelope("incorrect_credential",
                                                      message="Incorrect PIN or password")},
                            status_code=401)
    accounts.log_activity("login", profile_id=prof.id if prof else None,
                          subject=policy.request_quota_ip(request), detail="resume")
    return _slide_cookie(JSONResponse({"ok": True, "resumed": True}), request, s)


@app.post("/api/auth/keep-unlocked")
async def auth_keep_unlocked(request: Request):
    """4.4: "Keep this device unlocked" for the caller's own live session. ON exempts this
    device from the idle lock and makes the session a remembered one if it was not (that
    needs the profile's credential, through the normal throttle: a found unlocked tab must
    not turn itself into 30 days of access; within auth.FRESH_SIGNIN_SECONDS of the sign-in
    that minted the session it does not, which is the offer card after a sign-in). OFF never
    needs one. Refused for Basic, for
    the shared default profile (no session) and while remembering is off install-wide."""
    tok = request.cookies.get(COOKIE_NAME)
    sess = auth.get_session(tok)
    if sess is None:
        return JSONResponse({"detail": "Sign in first.",
                             "error": errors.envelope("signin_required")}, status_code=401)
    on, secret = False, ""
    with contextlib.suppress(Exception):
        body = await request.json()
        if isinstance(body, dict):
            on = body.get("on") is True
            secret = str(body.get("secret") or "")[:256]
    prof = accounts.get_profile(sess.profile_id) if sess.profile_id else accounts.get_owner()
    if on and not auth.keep_unlocked_allowed(prof):
        return JSONResponse({"detail": "This profile cannot keep a device unlocked.",
                             "error": errors.envelope("permission_denied",
                                                      message="This profile cannot keep a device unlocked.")},
                            status_code=403)
    # 4.4: turning it ON needs the credential whenever this is not the moment right
    # after a sign-in, remembered device or not (an unlocked phone found on a table must not
    # be switchable to "never lock"). Asking without a secret is not a failed attempt.
    if on and not sess.keep_unlocked and auth.has_credential(prof) and not auth.fresh_signin(sess):
        if not secret:
            return JSONResponse({"detail": "Enter your PIN or password.",
                                 "error": errors.envelope("incorrect_credential",
                                                          message="Enter your PIN or password.")},
                                status_code=401)
        ok = people_api.guarded(request, "unlock", prof.id if prof else "owner",
                                lambda: prof is not None and auth.verify_any(prof, secret))
        if isinstance(ok, JSONResponse):
            return ok
        if not ok:
            return people_api._login_failed(request, prof.name if prof else "")
    s = auth.set_keep_unlocked(tok, on, request.headers.get("user-agent") or "")
    if s is None:
        return JSONResponse({"detail": "Could not change this device.",
                             "error": errors.envelope("permission_denied",
                                                      message="Could not change this device.")},
                            status_code=403)
    return _slide_cookie(JSONResponse({"ok": True, "keep_unlocked": bool(s.keep_unlocked),
                                       "remembered": bool(s.persistent)}), request, s)


@app.post("/api/auth/remember-config")
async def auth_remember_config(request: Request, payload: dict = Body(...)):
    """Toggle the remember-device feature (0 = off, N = sliding days).

    Requires a signed-in session once a PIN exists. Enabling only makes the
    unlock screen OFFER the checkbox — becoming remembered still takes a
    correct PIN — and disabling forgets every remembered device.
    """
    policy.of(request).require(Permission.MANAGE_SETTINGS)
    try:
        days = int(payload.get("days", 0))
    except (TypeError, ValueError):
        return JSONResponse({"detail": "days must be a number"}, status_code=400)
    if not (0 <= days <= 365):
        return JSONResponse({"detail": "days must be 0–365"}, status_code=400)
    auth.set_remember_days(days)
    return {"ok": True, "remember_days": auth.remember_days()}


@app.post("/api/auth/forget-devices")
async def auth_forget_devices(request: Request):
    """Forget every remembered device. Other devices drop dead immediately;
    the calling session survives but demoted to normal idle-expiry."""
    sess = _session_of(request)
    if sess is None:
        return JSONResponse({"detail": "Sign in first: forgetting devices keeps this session."},
                            status_code=403)
    auth.forget_all_trusted(keep_session_token=sess.token)
    return {"ok": True, "trusted_devices": 0}


@app.post("/api/auth/setup")
async def auth_setup(request: Request, payload: dict = Body(...)):
    """Create the owner account, or change / remove the Owner's PIN.

    **First run** (nobody has claimed the install): creates the Owner from
    ``{"name"?, "password"?, "new_pin"?}`` (at least one of password / PIN) and signs
    them in. It is allowed from the machine DisPatch runs on, or from anywhere with
    the one-time ``setup_token`` printed in the server log - never to an anonymous
    network client (the 2.x "first PIN claims the install" hole). With
    ``DISPATCH_ALLOW_OPEN_INSTALL=1`` the old open behaviour is kept.

    **Afterwards**: changing or removing the PIN needs the Owner's session and the
    current PIN (or password). The config file is the offline recovery path.
    """
    cfg = auth.load()
    new_pin = str(payload.get("new_pin") or "")
    password = str(payload.get("password") or "")
    current = str(payload.get("current_pin") or "")
    pr = policy.of(request).principal

    if not policy.claimed(cfg):
        # 4.3 (#2): "this computer" means a loopback peer with no proxy AND a loopback Host
        # name (a DNS-rebinding page sends its own), and no other site's Origin
        # (policy.local_setup_request, shared with the gate and both sockets).
        trusted = policy.local_setup_of(request)
        if not trusted:
            # The throttle is asked BEFORE the token is compared (auth_attempts.guarded_verify).
            token = str(payload.get("setup_token") or "")
            ok = people_api.guarded(request, "setup", "setup",
                                    lambda: auth.verify_setup_token(token))
            if isinstance(ok, JSONResponse):
                return ok
            if not ok:
                accounts.log_activity("login_failed", subject=people_api._client_keys(request)[1],
                                      detail="setup token", category="audit")
                # A loopback peer refused here addressed us by a foreign name or from another
                # site's page: the same "setup required" answer the gate gives it elsewhere.
                looks_local = (policy.allow_open_install() or policy.is_loopback_origin(
                    request.client.host if request.client else "", _proxied_request(request)))
                code = "setup_required" if looks_local and not token else "setup_forbidden"
                return JSONResponse(
                    {"detail": "Set up DisPatch on the computer it runs on, "
                               "or use the setup code from its log.",
                     "error": errors.envelope(code),
                     **({"setup_required": True} if code == "setup_required" else {})},
                    status_code=403)
        if not new_pin and not password:
            return JSONResponse({"detail": "Choose a PIN or a password",
                                 "error": errors.envelope("pin_too_short")}, status_code=400)
        if new_pin:
            bad = credentials.check_pin(new_pin)
            if bad:
                return JSONResponse({"detail": bad, "error": errors.envelope("pin_too_short")},
                                    status_code=400)
        if password:
            bad = credentials.check_password(password)
            if bad:
                return JSONResponse({"detail": bad, "error": errors.envelope("password_invalid")},
                                    status_code=400)
        try:
            owner = None
            if password:
                stale = accounts.get_owner()
                if stale is not None:
                    # An owner row with no credential left (security.yaml deleted, the documented
                    # way to drop the lock, on an install with other profiles): claim THAT row;
                    # creating a second owner would only answer "owner_exists" (`owner reset` leaves this
                    # state too).
                    owner = accounts.update_profile(stale.id, password_hash=credentials.hash_secret(password))
                else:
                    owner = accounts.create_profile(
                        str(payload.get("name") or "Owner")[:40] or "Owner", Role.ADMIN, protected=True,
                        password_hash=credentials.hash_secret(password))
            if new_pin:
                auth.set_pin(new_pin)               # mirrors onto the owner row
            owner = accounts.get_owner() or owner
        except accounts.AccountError as e:
            return people_api._account_error(e)
        auth.burn_setup_token()
        accounts.log_activity("owner_created", profile_id=owner.id if owner else None,
                              subject=policy.request_quota_ip(request), category="audit")
        if owner is not None:
            # 4.0: the first Admin of a fresh install sees the household Atlas - no own copy
            # (profiles_service decides; first_admin=True says this is that profile).
            people_api.profile_created(owner, first_admin=True)
        return _issue_cookie_response(
            {"ok": True, "pin_set": cfg.pin_set or bool(new_pin), "claimed": True,
             "needs_password": bool(owner and not owner.has_password)},
            request=request, profile=owner)

    # ---- already claimed: only the Owner, with the current credential, may change it
    sess = _session_of(request)
    if sess is None or not pr.is_protected:
        return JSONResponse({"detail": "Sign in as the Owner first",
                             "error": errors.envelope("unlock_first")}, status_code=403)
    owner = accounts.get_owner()
    # 4.3 (#3): the current-credential check is throttled like every other one.
    ok = people_api.guarded(request, "setup", owner.id if owner else "owner", lambda: bool(
        (cfg.pin_set and auth.verify_pin(current)) or (
            owner and owner.has_password and payload.get("current_password")
            and auth.verify_profile_secret(owner, "password", str(payload.get("current_password"))))))
    if isinstance(ok, JSONResponse):
        return ok
    if not ok:
        return JSONResponse({"detail": "Current PIN is incorrect",
                             "error": errors.envelope("current_pin_incorrect")}, status_code=403)
    if new_pin == "":
        # 4.3 (#24): the Owner keeps a local credential while an outside sign-in is linked.
        refused = oidc.local_credential_guard(owner, drop_pin=True)
        if refused is not None:
            return JSONResponse({"detail": str(refused), "error": errors.envelope(refused.code)},
                                status_code=refused.status)
        others = [p for p in accounts.list_profiles() if not p.protected]
        if others and not (owner and owner.has_password):
            return JSONResponse(
                {"detail": "Other profiles exist; give the owner a password before removing the PIN.",
                 "error": errors.envelope("password_required")}, status_code=409)
        auth.clear_pin()
        resp = JSONResponse({"ok": True, "pin_set": False})
        resp.delete_cookie(COOKIE_NAME, path="/")
        return resp

    if len(new_pin) < auth.MIN_PIN_LENGTH:
        return JSONResponse(
            {"detail": f"PIN must be at least {auth.MIN_PIN_LENGTH} characters",
             "error": errors.envelope("pin_too_short")},
            status_code=400,
        )
    auth.set_pin(new_pin)
    return _issue_cookie_response({"ok": True, "pin_set": True}, request=request)


@app.post("/api/auth/recover")
async def auth_recover(request: Request, payload: dict = Body(...)):
    """Reset the lock using the recovery code from RECOVERY-CODE.txt.

    With ``new_pin`` the forgotten PIN is replaced by it (the install stays claimed and
    the recovery code rotates). Without one the PIN is removed (lock disabled) - unless
    other people have profiles and the Owner has no password, where removing it would
    leave the household with no owner (409 ``recovery_needs_new_pin``). Either way a fresh
    Owner session is issued, so the user is straight in.
    """
    cfg = auth.load()
    if not cfg.pin_set:
        return JSONResponse({"detail": "No PIN is set",
                             "error": errors.envelope("pin_not_set")}, status_code=400)
    ok = people_api.guarded(request, "recovery", "recovery",
                            lambda: auth.verify_recovery(str(payload.get("code") or "")))
    if isinstance(ok, JSONResponse):
        return ok
    if not ok:
        accounts.log_activity("recovery_failed", subject=people_api._client_keys(request)[1],
                              category="audit")
        return JSONResponse({"detail": "Incorrect recovery code",
                             "error": errors.envelope("incorrect_recovery_code")}, status_code=401)
    new_pin = str(payload.get("new_pin") or "")
    if new_pin:
        bad = credentials.check_pin(new_pin)
        if bad:
            return JSONResponse({"detail": bad, "error": errors.envelope("pin_too_short", message=bad)},
                                status_code=400)
        # Replace the forgotten PIN in one step: the install stays claimed, the household
        # keeps working, and set_pin rotates the recovery code that was just used.
        auth.set_pin(new_pin)
        accounts.log_activity("recovered", subject=policy.request_quota_ip(request), category="audit")
        return _issue_cookie_response({"ok": True, "pin_set": True, "recovered": True},
                                      request=request, profile=accounts.get_owner())
    owner = accounts.get_owner()
    if (not (owner and owner.has_password)
            and any(not p.protected for p in accounts.list_profiles())):
        # Removing the only Owner credential while other people have profiles would leave
        # an install with a household but no owner: closed to every other device ("setup
        # required"), every other profile locked out with it. 2.x could
        # simply drop the lock; with profiles the PIN must be replaced instead.
        return JSONResponse(
            {"detail": "Choose a new PIN: other people have profiles here, so the lock cannot simply be removed.",
             "error": errors.envelope("recovery_needs_new_pin")}, status_code=409)
    # 4.3 (#24): removing the PIN may not leave a linked Owner with no local credential.
    refused = oidc.local_credential_guard(owner, drop_pin=True)
    if refused is not None:
        return JSONResponse({"detail": str(refused), "error": errors.envelope(refused.code)},
                            status_code=refused.status)
    auth.clear_pin()
    accounts.log_activity("recovered", subject=policy.request_quota_ip(request), category="audit")
    # On a PIN-only install clear_pin removed the Owner row too (the lock is gone);
    # with an owner password the row stays and the session belongs to it.
    return _issue_cookie_response({"ok": True, "pin_set": False, "recovered": True},
                                  request=request, profile=accounts.get_owner())


# --------------------------------------------------------------------------- #
# REST: "Connect an AI" (direct LLM providers)
# --------------------------------------------------------------------------- #
#
# Three admin-only routes: list the presets, probe a provider, save it as a bot.
# All of them are configuration surface — the probe reaches out to a host the
# operator typed, and the connect route writes an API key to disk — so they get
# the SAME gate the dashboard uses, re-derived from `auth` rather than trusted
# from middleware state. The route table's manage_connections turns everyone but an
# Admin away a layer earlier; neither lock depends on the other.


def _require_operator(request: Request) -> None:
    """A signed-in person, not a machine and not nobody. The gate already required the
    route's own permission (an Admin's manage_connections); this is the second lock."""
    pol = policy.of(request)
    if pol.machine or pol.principal.kind == "none":
        raise policy.denied(pol.principal, "authenticated")




def _llm_error(e: llm_api.ApiError) -> HTTPException:
    """A configuration mistake is a 400, not a 500 — and the detail is the
    half the operator needs, so it travels with the message."""
    return HTTPException(400, f"{e.message} — {e.detail}".strip(" —"))


# --------------------------------------------------------------------------- #
# Advisor bots (app/advisor.py)
# --------------------------------------------------------------------------- #

_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


@app.get("/api/advisor/status", responses=problem.MACHINE)
async def advisor_status(request: Request):
    """Each advisor's provider chain, knowledge index and recent requests."""
    out = await advisor.status()
    # 4.0: a request's brief is lifted from a conversation, so only requests made from a
    # chat the caller may read are listed (a machine: the protected Admin's).
    pr = policy.of(request).principal
    rows = await asyncio.to_thread(advisor.ledger().list, limit=200)
    readable: set[str] = set()
    for r in rows:
        tid = r.get("thread_id")
        if not tid:
            continue
        exists, towner = await db.thread_owner_lookup(tid)
        if exists and ownership.may_see_thread(pr, towner):
            readable.add(str(r.get("id")))
    for a in out.get("advisors") or []:
        if isinstance(a.get("requests"), list):
            a["requests"] = [q for q in a["requests"] if str(q.get("id")) in readable]
    return out


@app.post("/api/advisor/digest", responses=problem.MACHINE)
async def advisor_digest(request: Request, day: str | None = None,
                           force: bool = False):
    """Summarise a day of advisor chat into the corpus (default: yesterday).

    Run by a nightly cron on the box; idempotent unless `force`. `force`
    (rewrite an existing digest, one cloud call per advisor) is honoured for
    a real signed-in session only: a machine caller always gets the
    idempotent behaviour, so a loop on the machine surface cannot burn
    provider spend or churn the corpus.
    """
    if day is not None and not _DAY_RE.match(day):
        raise HTTPException(422, "day must be YYYY-MM-DD")
    full = _session_of(request) is not None or not policy.claimed()
    return {"results": await advisor.digest(day, force=force and full)}


async def _require_advisor_request_owned(request: Request, rid: str) -> None:
    """4.0: a handoff card lives in one chat; only that chat's owner presses its buttons
    (404 otherwise - the same as a request that does not exist)."""
    req = await asyncio.to_thread(advisor.ledger().get, rid)
    tid = (req or {}).get("thread_id")
    if not req or not tid:
        raise HTTPException(404, "Unknown request")
    exists, towner = await db.thread_owner_lookup(tid)
    if not exists or not ownership.may_see_thread(policy.of(request).principal, towner, write=True):
        raise HTTPException(404, "Unknown request")


@app.post("/api/advisor/requests/{rid}/send",
          dependencies=[Depends(_require_operator_session), Depends(_require_agent_handoff)])
async def advisor_request_send(request: Request, rid: str, payload: AdvisorActionIn):
    """The handoff card's Send button. A real signed-in session only: the
    machine surface must never be able to approve its own handoff."""
    await _require_advisor_request_owned(request, rid)
    try:
        return {"ok": True, "request": await advisor.send_handoff(
            rid, message_id=payload.message_id)}
    except KeyError:
        raise HTTPException(404, "Unknown request")
    except ValueError as e:
        raise HTTPException(409, str(e))
    except llm_api.ApiError as e:
        raise HTTPException(500, f"{e.message} — {e.detail}".strip(" —"))


@app.post("/api/advisor/requests/{rid}/dismiss",
          dependencies=[Depends(_require_operator_session), Depends(_require_agent_handoff)])
async def advisor_request_dismiss(request: Request, rid: str, payload: AdvisorActionIn):
    await _require_advisor_request_owned(request, rid)
    try:
        return {"ok": True, "request": await advisor.dismiss_handoff(
            rid, message_id=payload.message_id)}
    except KeyError:
        raise HTTPException(404, "Unknown request")
    except ValueError as e:
        raise HTTPException(409, str(e))


@app.get("/api/llm/providers", dependencies=[Depends(_require_operator)])
async def llm_providers():
    """The preset table. Contains base URLs and env-var NAMES, never keys."""
    return {"providers": llm_api.providers_public(),
            "connected": [b.to_admin_dict() for b in config.load_bots() if b.api]}


def _stored_probe_key(payload: dict, *, protected: bool = True) -> str:
    """The key a Test should use when the form sent none.

    A saved key never comes back out of the API, so re-testing a connected bot
    from the panel posts an empty `api_key`. Falls back to (1) the named
    environment variable, then (2) the stored key of the targeted bot -- only
    when the form names a bot (`target` / `bot_id`) and that bot is already on
    the SAME provider, so a test can never borrow another provider's key.

    4.3 (#31): the probe goes to the address the FORM names. For a caller that is
    not the protected Admin (``protected=False``; the route always says) a stored
    key or variable is used only when the bot's entry already points at that same
    server, so an Admin cannot read a server variable or carry a saved key to an
    address of their choosing. ``protected`` defaults to True for server code."""
    env_name = str(payload.get("api_key_env") or "").strip()
    tid = str(payload.get("target") or payload.get("bot_id") or "").strip()
    bot = config.get_bot(tid) if tid else None
    prov = str(payload.get("provider") or "").strip()
    entries = []
    if bot is not None:
        entries = ([p for p in (bot.advisor or {}).get("providers") or []
                    if isinstance(p, dict)]
                   if config.is_direct(bot) else [bot.api] if bot.api else [])
    # The value of a named variable goes to the base URL the form names, so
    # only a name that plausibly holds a credential is read: one that ends
    # like one (OPENAI_API_KEY, GROQ_TOKEN, ...) or one a bot already stores
    # for this provider. Never DisPatch's own variables, never PATH/HOME/...
    if not protected:
        p = llm_api.PROVIDER_BY_ID.get(prov)
        want = str(payload.get("base_url") or "").strip() or (p.base_url if p else "")
        entries = [e for e in entries if connections.same_server(connections.entry_url(e), want)]
    stored_env = {str(e.get("api_key_env") or "").strip()
                  for e in entries if e.get("provider") == prov}
    if (env_name and _CREDENTIAL_ENV_RE.fullmatch(env_name)
            and not env_name.startswith("DISPATCH_")
            and (env_name in stored_env or (protected and _CREDENTIAL_SUFFIX_RE.search(env_name)))
            and os.environ.get(env_name, "").strip()):
        return os.environ[env_name].strip()
    for e in entries:
        if e.get("provider") == prov:
            return llm_api.resolve_key(e)
    return ""


_CREDENTIAL_ENV_RE = re.compile(r"[A-Z][A-Z0-9_]{2,63}")
_CREDENTIAL_SUFFIX_RE = re.compile(r"(?:_KEY|_TOKEN|_SECRET|_PASSWORD|_CREDENTIALS?)$")


@app.post("/api/llm/test", dependencies=[Depends(_require_operator)])
async def llm_test(request: Request, payload: dict = Body(...)):
    """Probe a provider and report what it can run.

    Takes the same body as /api/llm/connect (extra keys are ignored). Never
    raises for a provider-side failure: `{ok: false, error: "..."}` with a
    sentence the operator can act on is the product here. Only a malformed
    request (unknown provider, non-http scheme) is a 4xx.
    """
    protected = policy.of(request).principal.is_protected
    return await llm_api.probe(
        str(payload.get("provider") or ""),
        base_url=str(payload.get("base_url") or ""),
        api_key=str(payload.get("api_key") or "") or await asyncio.to_thread(
            _stored_probe_key, payload, protected=protected),
        model=str(payload.get("model") or ""),
    )


# --------------------------------------------------------------------------- #
# Image generation provider (2.3.7, app/image_providers.py)
#
# Under /api/llm on purpose: the prefix is already Admin-only, and these are
# the same kind of configuration surface as Connect an AI (a key goes to disk,
# a Test reaches a host the operator typed). Never returns a key.
# --------------------------------------------------------------------------- #


def _image_provider_state(request: Request | None = None) -> dict:
    can_refresh = bool(request is not None and policy.of(request).can("manage_connections"))
    cat = model_catalog.catalog()
    return {"catalog": {p.id: model_catalog.image_models(p.id, cat) for p in image_providers.DEFAULT_PRESETS},
            "can_refresh_models": can_refresh,
            "config": image_providers.public_config(),
            "presets": [p.public() for p in image_providers.DEFAULT_PRESETS],
            "image_server": _image_server_configured(),
            "enabled": _image_jobs_configured(),
            "flag_off": not _image_jobs_flag_allows(),
            "status": image_providers.backend.status()}


@app.get("/api/llm/image", dependencies=[Depends(_require_operator)])
async def llm_image_get(request: Request):
    return _image_provider_state(request)


def _image_key_rules_refusal(request: Request, payload: dict, cfg: dict) -> JSONResponse | None:
    """4.3 (#31): the image form may not bind a server variable or carry a saved key to
    another server unless the caller is the protected Admin. The 403 envelope, or None."""
    try:
        image_providers.require_key_rules(policy.of(request).principal, payload, cfg,
                                          image_providers.load_config())
    except connections.ConnectionError_ as e:
        return JSONResponse({"detail": str(e), "error": errors.envelope(e.code)}, status_code=e.status)
    return None


@app.put("/api/llm/image", dependencies=[Depends(_require_operator)])
async def llm_image_put(request: Request, payload: dict = Body(...)):
    try:
        cfg = image_providers.merge_submission(payload)
        refused = _image_key_rules_refusal(request, payload, cfg)
        if refused is not None:
            return refused
        if cfg["provider"] == image_providers.SERVER and not _image_server_configured():
            raise ValueError("no MCP image server is configured "
                             "(set DISPATCH_IMAGE_SERVER_URL and restart)")
        if image_providers.api_selected(cfg):
            image_providers.resolve(cfg)       # refuse a config that cannot work
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    except image_jobs.ImageJobError as e:
        raise HTTPException(400, e.message) from e
    await asyncio.to_thread(image_providers.save_config, cfg)
    log.info("image provider set to %r", cfg["provider"] or "automatic")
    return _image_provider_state(request)


@app.post("/api/llm/image/test", dependencies=[Depends(_require_operator)])
async def llm_image_test(request: Request, payload: dict = Body(...)):
    """ONE small generation with the submitted (unsaved) settings.

    Metered on most providers: it is one picture, made only when the operator
    presses Test. The picture comes back inline (a data: URL the panel shows)
    and is not stored anywhere."""
    if not image_access.allows(policy.of(request).principal, "standard"):
        return JSONResponse({"detail": IMAGE_NOT_ALLOWED}, status_code=403)
    try:
        cfg = image_providers.merge_submission(payload)
        refused = _image_key_rules_refusal(request, payload, cfg)
        if refused is not None:
            return refused
        res = image_providers.resolve(cfg)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    except image_jobs.ImageJobError as e:
        return {"ok": False, "error": e.message}
    try:
        # ImageSpec refuses a prompt over the image hard lines (and a bad ratio) with a
        # ValueError: that is the operator's input, a 422, not a 500.
        spec = image_jobs.ImageSpec(
            prompt=str(payload.get("prompt") or "").strip()[:300]
            or "A small red paper boat on a calm blue pond, simple illustration",
            ratio="1:1", backend="api")
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    try:
        data = await image_providers.generate(res, spec)
    except image_jobs.ImageJobError as e:
        return {"ok": False, "error": e.message}
    suffix = image_jobs.image_suffix(data)
    mime = {".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
            ".gif": "image/gif"}.get(suffix, "image/png")
    return {"ok": True, "mime": mime, "bytes": len(data),
            "key_source": res.key_source,
            "preview": f"data:{mime};base64,{base64.b64encode(data).decode()}"}


@app.get("/api/llm/quicksetup", dependencies=[Depends(_require_operator)])
async def llm_quicksetup_plans():
    return {"plans": quicksetup.plans_public()}


@app.post("/api/llm/quicksetup", dependencies=[Depends(_require_operator)])
async def llm_quicksetup(request: Request, payload: dict = Body(...)):
    """"Set up everything with one provider": one key -> chat on the target bot
    (default Atlas), image generation, embeddings where real; a checklist back.
    `test: false` configures without any live call. Never returns the key."""
    # A server environment variable as the key is the protected Admin's (4.3, #31).
    test = payload.get("test", True)
    if not isinstance(test, bool):
        raise HTTPException(422, "test must be true or false")
    target = str(payload.get("target") or "") or llm_api.DEFAULT_DIRECT_TARGET
    api_key_env = str(payload.get("api_key_env") or "")
    if api_key_env.strip():
        plan = quicksetup.PLANS.get(str(payload.get("provider") or "").strip().lower())
        prov = llm_api.PROVIDER_BY_ID.get(plan.provider) if plan else None
        cur = config.resolve_bot(target)
        try:
            connections.require_inline_key_rules(
                policy.of(request).principal,
                characters.first_entry(cur) if cur is not None else None,
                provider_id=prov.id if prov else "", base_url=prov.base_url if prov else "",
                api_key=str(payload.get("api_key") or ""), api_key_env=api_key_env)
        except connections.ConnectionError_ as e:
            raise api_common.fail(e.status, e.code, str(e)) from e
    try:
        out = await quicksetup.run(
            str(payload.get("provider") or ""),
            api_key=str(payload.get("api_key") or ""),
            api_key_env=api_key_env,
            target=target,
            test=test,
            test_images=image_access.allows(policy.of(request).principal, "standard"))
    except llm_api.ApiError as e:
        raise _llm_error(e) from e
    await manager.broadcast(
        {"type": "bots", "bots": [b.to_dict() for b in config.load_bots()]})
    bot = config.get_bot(out["bot"])
    out["bot"] = bot.to_dict() if bot else None
    return out


# DeepSeek with one key (Settings -> AI & Connections -> DeepSeek): chat, web search, or both.
# The key sits on the household `deepseek` connection (secret store); the search provider
# package reads it when `tools.web_search_provider` is "deepseek".


def _deepseek_chat_bot(request: Request) -> config.Bot | None:
    bot = config.resolve_bot(llm_api.DEFAULT_DIRECT_TARGET)
    return bot if bot is not None and not characters.is_personal(bot) else None


@app.get("/api/deepseek", dependencies=[Depends(_require_operator)])
async def deepseek_state(request: Request):
    """The DeepSeek box: key set (and its last four characters), chat on Atlas, web search.
    Never the key."""
    return await asyncio.to_thread(deepseek_tools.state, _deepseek_chat_bot(request))


@app.post("/api/deepseek/test", dependencies=[Depends(_require_operator)])
async def deepseek_test(payload: dict = Body(default={})):
    """Check a pasted key (or the saved one when none is pasted) with DeepSeek's free balance
    call: accepted, rejected, or accepted with nothing to spend."""
    key = str(payload.get("api_key") or "").strip()
    base = ""
    if not key:
        c = await asyncio.to_thread(deepseek_tools.connection)
        if c is None:
            raise api_common.fail(400, "deepseek_no_key", "Paste your DeepSeek API key first.")
        key, base = connections.credential(c), c.base_url
    if len(key) > 4096:
        raise HTTPException(422, "api_key is too long")
    return await deepseek_tools.check_key(key, base)


@app.put("/api/deepseek", dependencies=[Depends(_require_operator)])
async def deepseek_save(request: Request, payload: dict = Body(...)):
    """`{api_key?, chat, search}`. A pasted key is checked first and refused when DeepSeek
    rejects it; an account with no balance is saved with a warning. `chat: true` points Atlas
    at DeepSeek (unticking never disconnects a bot: pick another connection in Characters);
    `search` switches the web and news search lookups. Never returns the key."""
    chat, search = payload.get("chat"), payload.get("search")
    if not isinstance(chat, bool) or not isinstance(search, bool):
        raise HTTPException(422, "chat and search must be true or false")
    key = str(payload.get("api_key") or "").strip()
    if len(key) > 4096:
        raise HTTPException(422, "api_key is too long")
    principal = policy.of(request).principal
    test = None
    if key:
        test = await deepseek_tools.check_key(key)
        if test["problem"] == "auth":
            raise api_common.fail(400, "deepseek_key_rejected", test["message"])
        try:
            conn = await asyncio.to_thread(deepseek_tools.store_key, key)
        except connections.ConnectionError_ as e:
            raise api_common.fail(e.status, e.code, str(e)) from e
        api_common.audit(request, "deepseek.key", conn.id, "key saved")
    else:
        conn = await asyncio.to_thread(deepseek_tools.connection)
        if conn is None and (chat or search):
            raise api_common.fail(400, "deepseek_no_key", "Paste your DeepSeek API key first.")
    note = ""
    if chat and conn is not None:
        cur = _deepseek_chat_bot(request)
        spec = llm_api.DirectConnectSpec(
            provider="deepseek", model=conn.default_model or deepseek_tools.CHAT_MODEL,
            target=llm_api.DEFAULT_DIRECT_TARGET, tools=True)
        first = characters.first_entry(cur) if cur is not None else None
        if not (first and first.get("connection") == conn.id):
            try:
                await asyncio.to_thread(_connect_direct_via_connection, spec,
                                        protected=principal.is_protected)
            except llm_api.ApiError as e:
                raise _llm_error(e) from e
            except connections.ConnectionError_ as e:
                raise api_common.fail(e.status, e.code, str(e)) from e
            except characters.CharacterError as e:
                raise _character_http_error(e) from e
            await manager.broadcast(
                {"type": "bots", "bots": [b.to_dict() for b in config.load_bots()]})
    elif not chat:
        st = await asyncio.to_thread(deepseek_tools.state, _deepseek_chat_bot(request))
        if st["chat"]:
            note = (f"{st['chat_bot'] or 'Atlas'} still chats through DeepSeek. To move it, pick "
                    "another connection for it in Characters.")
    await asyncio.to_thread(deepseek_tools.set_search, search, api_common.actor(request))
    api_common.audit(request, "deepseek.save", conn.id if conn else "",
                     f"chat={'on' if chat else 'off'} search={'on' if search else 'off'}")
    out = await asyncio.to_thread(deepseek_tools.state, _deepseek_chat_bot(request))
    return {**out, "test": test, "note": note}


@app.post("/api/llm/connect", dependencies=[Depends(_require_operator)])
async def llm_connect(request: Request, payload: dict = Body(...)):
    """Connect a bot to an AI provider.

    `backend: "direct"` (the default) writes `advisor.providers = [entry]` and
    `advisor.tools` on the bot named by `target` (default `atlas`; created when
    the id is new) and returns its row -- the flat fields plus the same row
    under `bot`. `backend: "legacy-api"` is the older no-tools `api:` backend
    keyed by `bot_id`, answered as `{bot: ...}`.

    The response never carries a key: `has_key` / `connected` only. There is no
    route anywhere that reads an API key back out.
    """
    # 4.3 (#31): naming a server environment variable the bot does not already use
    # for this provider and server, or re-saving it at another server without a new
    # key (its saved key would follow), is the protected Admin's (403).
    backend = str(payload.get("backend") or "direct").strip().lower()
    if backend not in ("direct", "legacy-api"):
        raise HTTPException(422, "backend must be 'direct' or 'legacy-api'")
    principal = policy.of(request).principal
    prov_id = str(payload.get("provider") or "").strip()
    prov = llm_api.PROVIDER_BY_ID.get(prov_id)
    want_url = str(payload.get("base_url") or "").strip() or (prov.base_url if prov else "")
    if backend == "legacy-api":
        bid = str(payload.get("bot_id") or "").strip()
        cur = config.get_bot(bid) if bid else None
        cur_entry = cur.api if cur is not None and cur.api else None
    else:
        cur = config.resolve_bot(str(payload.get("target") or payload.get("bot_id") or "").strip()
                                 or llm_api.DEFAULT_DIRECT_TARGET)
        cur_entry = (characters.first_entry(cur)
                     if cur is not None and not characters.is_personal(cur) else None)
    try:
        await asyncio.to_thread(
            connections.require_inline_key_rules, principal, cur_entry,
            provider_id=prov_id, base_url=want_url,
            api_key=str(payload.get("api_key") or ""),
            api_key_env=str(payload.get("api_key_env") or ""))
    except connections.ConnectionError_ as e:
        raise api_common.fail(e.status, e.code, str(e)) from e
    try:
        if backend == "legacy-api":
            bot = llm_api.connect(llm_api.ConnectSpec(
                provider=str(payload.get("provider") or ""),
                model=str(payload.get("model") or ""),
                base_url=str(payload.get("base_url") or ""),
                api_key=str(payload.get("api_key") or ""),
                api_key_env=str(payload.get("api_key_env") or ""),
                name=str(payload.get("name") or ""),
                system_prompt=str(payload.get("system_prompt") or ""),
                bot_id=str(payload.get("bot_id") or ""),
            ))
        else:
            tools = payload.get("tools", True)
            if not isinstance(tools, bool):
                raise HTTPException(422, "tools must be true or false")
            max_tokens = payload.get("max_tokens") or 0
            if isinstance(max_tokens, bool) or not isinstance(max_tokens, int) \
                    or max_tokens < 0 or max_tokens > 1_000_000:
                raise HTTPException(422, "max_tokens must be a whole number")
            spec = llm_api.DirectConnectSpec(
                provider=str(payload.get("provider") or ""),
                model=str(payload.get("model") or ""),
                base_url=str(payload.get("base_url") or ""),
                api_key=str(payload.get("api_key") or ""),
                api_key_env=str(payload.get("api_key_env") or ""),
                target=str(payload.get("target") or payload.get("bot_id") or ""),
                name=str(payload.get("name") or ""),
                emoji=str(payload.get("emoji") or ""),
                persona=str(payload.get("system_prompt") or ""),
                tools=tools, max_tokens=max_tokens,
            )
            # 4.0: through a household Connection (the key in the secret store, shared by
            # every profile's bots), the way the setup wizard and the Connections page do it.
            # A provider no connection type speaks keeps the 3.x inline entry.
            bot = await asyncio.to_thread(_connect_direct_via_connection, spec,
                                          protected=principal.is_protected)
            if bot is None:
                bot = await asyncio.to_thread(llm_api.connect_direct, spec)
    except llm_api.ApiError as e:
        raise _llm_error(e) from e
    except connections.ConnectionError_ as e:
        raise api_common.fail(e.status, e.code, str(e)) from e
    except characters.CharacterError as e:
        raise _character_http_error(e) from e
    # Every open tab is holding the roster from before this bot existed. Push
    # the new one exactly the way the Bot Manager's own save does — the WS
    # scoper filters that frame per connection (characters.visible_to), so a
    # profile does not learn of a bot it may not use.
    await manager.broadcast(
        {"type": "bots", "bots": [b.to_dict() for b in config.load_bots()]})
    if backend == "legacy-api":
        return {"bot": bot.to_admin_dict()}
    row = _bot_row(bot)
    return {**row, "bot": row}


def _connection_for(provider: Any, base_url: str, key: str, key_env: str,
                    current: str | None, model: str) -> tuple[Any, bool]:
    """``(connection, created)`` for a Connect submission: an existing household connection of
    the same type and address that holds the same key (a pasted key is compared with each
    stored one; an environment variable by name) - or, when the form sent no key, the bot's
    current connection, else one that already has a key - otherwise a new one (the key goes to
    the secret store, never config.yaml). One provider account then serves every profile."""
    type_id = connections.TYPE_BY_PROVIDER[provider.id]
    want = base_url.rstrip("/")
    cands = [c for c in connections.list_all()
             if c.type == type_id and c.base_url.rstrip("/") == want]
    match = None
    if key:
        match = next((c for c in cands if connections.credential(c) == key), None)
    elif key_env:
        match = next((c for c in cands if c.credential_ref == "env:" + key_env), None)
    else:
        match = (next((c for c in cands if c.id == current), None)
                 or next((c for c in cands if c.credential_ref), None)
                 or (None if provider.key_required else next(iter(cands), None)))
        if match is None and provider.key_required:
            raise llm_api.ApiError(f"{provider.label} needs an API key",
                                   "Paste a key, or name an environment variable that "
                                   "holds one and make sure it is set for this process.")
    if match is not None:
        return match, False
    if key_env and not connections.env_name_ok(key_env):
        raise llm_api.ApiError("That environment variable cannot hold the key",
                               "Name one that ends in _KEY, _TOKEN, _SECRET or _PASSWORD.")
    # The Admin's own Connect panel has always reached any address (a local model server on
    # this box or the LAN included), so the private-address guard is not applied here.
    c = connections.create(type=type_id, base_url=base_url, api_key=key, api_key_env=key_env,
                           default_model=model, allow_private=True, key_optional=bool(key_env))
    return c, True


def _connect_direct_via_connection(spec: llm_api.DirectConnectSpec, *,
                                   protected: bool = False) -> config.Bot | None:
    """``POST /api/llm/connect`` (backend ``direct``) in 4.0: find or create the household
    Connection, then point the target bot at it (``characters.with_connection``: the first
    provider entry is replaced, a fallback chain behind it is kept). The same checks and
    answers as :func:`llm_api.connect_direct`; None when no connection type speaks the
    provider (the caller keeps the inline 3.x entry). A new connection becomes the household
    default when there is none, and every profile's own Atlas still without a connection is
    pointed at it - the wizard's rule - so a User's bots are connected too."""
    # 4.3 (#31) ``protected``: whether the caller is the protected Admin. Only then does a 3.x
    # inline key follow the bot to ANOTHER server; fail-closed when not said.
    import dataclasses as _dc
    provider = llm_api.PROVIDER_BY_ID.get((spec.provider or "").strip())
    if provider is None or provider.id not in connections.TYPE_BY_PROVIDER:
        return None
    target = (spec.target or "").strip() or llm_api.DEFAULT_DIRECT_TARGET
    existing = config.resolve_bot(target)
    if existing is None:
        if not llm_api._NEW_BOT_ID_RE.match(target):
            raise llm_api.ApiError("That bot id is not allowed",
                                   "Use 1-32 characters from a-z, 0-9, '-' and '_'.")
    elif characters.is_personal(existing):
        # Somebody's own bot is theirs to set up (My bots); to this household panel it does
        # not exist, as everywhere else an Admin looks.
        raise characters.CharacterError("bot_not_found", "Unknown bot", 404)
    elif not config.is_direct(existing):
        raise llm_api.ApiError(
            "That bot already exists and is not a direct-API bot",
            f"{target!r} uses the {'legacy API' if existing.api else 'agent'} backend. Choose a "
            "different name, or remove it first.")
    base_url = llm_api.normalize_base_url(spec.base_url or provider.base_url)
    model = (spec.model or "").strip() or (provider.models[0] if provider.models else "")
    if not model:
        raise llm_api.ApiError("A model is required",
                               "Run Test connection to list the models this provider "
                               "offers, or type the model name in.")
    key = (spec.api_key or "").strip()
    key_env = (spec.api_key_env or "").strip()
    first = characters.first_entry(existing) if existing is not None else None
    same = bool(first) and first.get("provider") == provider.id
    if (not key and not key_env and same and not first.get("connection")
            and (protected or connections.same_server(connections.entry_url(first), base_url))):
        # A 3.x inline key on the same provider moves into the connection (a re-save from the
        # panel sends no key: a saved key never comes back out of the API). To another server
        # only for the protected Admin (llm_connect refuses that move earlier for the others).
        key = str(first.get("api_key") or "").strip()
        key_env = str(first.get("api_key_env") or "").strip()
    conn, created = _connection_for(provider, base_url, key, key_env,
                                    (first or {}).get("connection") if same else None, model)
    raw = (spec.persona or "").strip()[:llm_api.MAX_PERSONA_CHARS]
    try:
        persona = personas.normalise(raw)
    except ValueError as e:
        raise llm_api.ApiError("That system prompt cannot be saved", str(e)) from e
    reset = bool(raw) and not persona
    tools_on = bool(spec.tools)

    def shape(b: config.Bot) -> config.Bot:
        hint = b.model_hint
        b = characters.with_connection(b, conn.id, model)
        adv = config.set_direct_tools(b.advisor, tools_on)
        if persona:
            adv["persona"] = persona
        elif reset:
            adv.pop("persona", None)
        entry = dict(adv["providers"][0])
        if not same:                       # another provider's tuning does not carry over
            for k in ("max_tokens", "read_timeout_s", "extra_body"):
                entry.pop(k, None)
        if spec.max_tokens and int(spec.max_tokens) > 0:
            entry["max_tokens"] = int(spec.max_tokens)
        if provider.extra_body and "extra_body" not in entry:
            entry["extra_body"] = dict(provider.extra_body)    # e.g. MiniMax: thinking off
        adv["providers"] = [entry, *adv["providers"][1:]]
        return _dc.replace(
            b, advisor=adv,
            name=(spec.name or "").strip() or b.name,
            emoji=(spec.emoji or "").strip() or b.emoji or llm_api._EMOJI_BY_PROVIDER.get(provider.id, "🌍"),
            model_hint=model if hint in ("", "Direct API") else hint)

    if existing is not None:
        bot = config.update_bot(existing.id, shape)
    else:
        bot = config.upsert_bot(shape(config.Bot(
            id=target, name=(spec.name or "").strip() or target,
            emoji=(spec.emoji or "").strip() or "🌍", model_hint="",
            safe=False, reactions=False, advisor={"providers": [], "tools": tools_on})))
    if created:
        from . import profiles_service, settings_store
        if not connections.default_id():
            settings_store.set_many({"connections.default": conn.id})
        try:
            profiles_service.connect_unconnected_atlases(conn.id, model)
        except Exception:
            log.warning("could not connect the profiles' own Atlases", exc_info=True)
    return bot


# /api/bots* are the 2.x names of the character API. The work lives in app/characters.py
# (shared with /api/characters in characters_api.py); these stay as thin aliases for one
# release, with the same permissions (route_policy.py).


def _character_http_error(e: characters.CharacterError) -> HTTPException:
    exc = HTTPException(e.status, str(e))
    exc.code = e.code                      # type: ignore[attr-defined]
    return exc


@app.get("/api/bots", responses=problem.FORBIDDEN)
async def get_bots(request: Request):
    """The roster as this client is allowed to see it.

    Session-exempt for machines so an on-box agent gets the TRUE roster (see
    _is_inbound). Everyone else sees the characters its profile may use and that are on
    its rail (characters.visible_bots)."""
    bots = await asyncio.to_thread(config.load_bots)
    return {"bots": [b.to_dict() for b in characters.visible_bots(policy.of(request).principal, bots)]}


@app.get("/api/bots/all")
async def get_all_bots(request: Request):
    """All bots including hidden — used by the Bot Manager."""
    _require_full_access(request)      # second lock, see _require_full_access
    # `voice` / `voice_rp` (which recorded person a bot speaks as, and how its
    # role-play text is read aloud) ride only on this full-access listing,
    # never on the broadcast `bots` frame.
    # 4.0: household characters plus the caller's own personal ones - never another
    # profile's personal character, Admins included.
    pr = policy.of(request).principal
    return {"bots": [_bot_row(b) for b in config.load_bots()
                     if characters.may_list_manage(b, pr)]}


def _bot_row(b: config.Bot) -> dict:
    """One bot as the Bots tab / Connect panel see it (full-access routes only)."""
    return characters.bot_row(b)


@app.get("/api/bots/personas", dependencies=[Depends(_require_operator)])
async def get_personas():
    """The personality presets the Bots tab offers (app/personas/*.md plus
    the shipped default). Operator only, like the rest of the Bot Manager."""
    return personas.public()


@app.post("/api/bots", status_code=201)
async def create_bot(request: Request, payload: BotCreateIn):
    """Add a bot to the roster (direct-API or agent). Operator only."""
    _require_full_access(request)
    if payload.backend != "direct":
        # R1, as POST /api/characters: an agent runs on this computer and its bot is the
        # protected Admin's own, so no other Admin puts one in that person's list.
        owner = ownership.protected_admin_id()
        if owner and policy.of(request).principal.profile_id != owner:
            raise api_common.fail(403, "agent_create_owner_only",
                                  "Only the Owner can make a bot that runs an agent on the "
                                  "DisPatch computer.")
    try:
        saved = await asyncio.to_thread(characters.create, **payload.model_dump())
    except characters.CharacterError as e:
        raise _character_http_error(e) from e
    await _broadcast_roster()
    return JSONResponse(_bot_row(saved), status_code=201)


@app.patch("/api/bots/{bot_id}")
async def patch_bot(request: Request, bot_id: str, payload: BotPatchIn):
    """Change a bot's name / emoji / badge / flags / lookups / personality.
    Operator only."""
    _require_full_access(request)
    try:
        saved = await asyncio.to_thread(
            characters.patch, bot_id, payload.model_dump(exclude_unset=True))
    except characters.CharacterError as e:
        raise _character_http_error(e) from e
    await _broadcast_roster()
    return _bot_row(saved)


@app.delete("/api/bots/{bot_id}")
async def remove_bot_route(request: Request, bot_id: str):
    """Remove a bot from config.yaml. Its threads and messages stay."""
    _require_full_access(request)
    try:
        await asyncio.to_thread(characters.remove, bot_id)
    except characters.CharacterError as e:
        raise _character_http_error(e) from e
    await _broadcast_roster()
    return {"removed": bot_id}


def _legacy_bots_successor(method: str, path: str) -> str | None:
    """The /api/characters route that replaces a deprecated /api/bots one (4.3), or None."""
    if not path.startswith("/api/bots"):
        return None
    rest = path[len("/api/bots"):].rstrip("/")
    if rest == "":
        return "/api/characters" if method == "POST" else None
    if rest == "/personas":
        return "/api/characters/personas"
    if rest == "/order":
        return "/api/characters/order"
    seg = rest[1:]
    if "/" not in seg and method in ("PATCH", "DELETE") and seg != "all":
        return f"/api/characters/{seg}"
    return None


@app.middleware("http")
async def legacy_bots_deprecation(request: Request, call_next):
    """Header-only deprecation of the legacy /api/bots mutators (status and body untouched)."""
    response = await call_next(request)
    successor = _legacy_bots_successor(request.method, _path_of(request))
    if successor:
        response.headers["Deprecation"] = "true"
        response.headers["Link"] = f'<{successor}>; rel="successor-version"'
    return response


async def _roster_frame() -> None:
    """Tell every open tab the roster changed -- the same frame the Bot
    Manager's own save sends (the WS scoper filters it per profile)."""
    await manager.broadcast({"type": "bots",
                             "bots": [b.to_dict() for b in config.load_bots()]})


async def _broadcast_roster() -> None:
    """:func:`_roster_frame`, and a kit sync: an edited household bot with a kit pushes its
    setup to the copies whose owners did not change it (app/kits.py)."""
    await _roster_frame()
    kits.request_sync()


def _check_bot_field(field: str, bot_id: str, value: str) -> None:
    """422 unless an extension's validator accepts ``value`` for this extension-owned
    bot field (``voice``, ``voice_rp``); see characters.check_extension_field."""
    try:
        characters.check_extension_field(field, bot_id, value)
    except characters.CharacterError as e:
        raise _character_http_error(e) from e


def _complete_bot_order(items) -> list[dict]:
    """The rows ``config.save_bot_order`` takes, with partial entries made safe.

    A character card sends ``{id, voice_rp}`` (or ``{id, voice}``) and nothing else. Read as a
    full row it would carry ``order: 0`` and move that character to the top, so an entry that
    names no ``order`` keeps the one it has, and every character the request did not mention is
    listed too (in its current order) so the sequence is renumbered, not reshuffled. Every other
    field stays ``None`` = "leave unchanged"."""
    current = config.load_bots()
    pos = {b.id: i for i, b in enumerate(current)}
    rows = []
    for i in items:
        row = i.model_dump()
        if "order" not in i.model_fields_set:
            row["order"] = getattr(next((b for b in current if b.id == i.id), None), "order", 0)
        rows.append(row)
    if any("order" not in i.model_fields_set for i in items):
        mentioned = {r["id"] for r in rows}
        rows += [{"id": b.id, "order": b.order} for b in current if b.id not in mentioned]
        # ties keep the file's sequence, not the request's
        rows.sort(key=lambda r: (r["order"], pos.get(r["id"], len(pos))))
    return rows


@app.put("/api/bots/order")
async def put_bot_order(request: Request, payload: UpdateBotOrderIn):
    _require_full_access(request)      # second lock, see _require_full_access
    pr = policy.of(request).principal
    for item in payload.bots:
        known = config.resolve_bot(item.id)
        if known is not None and characters.is_personal(known) and not characters.may_use(known, pr):
            raise HTTPException(404, "Unknown bot")     # 4.0: another profile's character
    for item in payload.bots:
        for field in extensions.BOT_FIELDS:
            value = getattr(item, field, None)
            if value is not None:
                await asyncio.to_thread(_check_bot_field, field, item.id, value.strip())
        voice = (item.voice or "").strip() if item.voice is not None else ""
        if voice:
            # 4.0 per-profile clones: a household character speaks only household voices, a
            # personal one also its owner's own clones (the same rule the bot editors apply).
            known = config.resolve_bot(item.id)
            owner = known.owner_profile if known is not None and characters.is_personal(known) else None
            if not ext_profile_hooks.voice_allowed(voice, owner):
                raise HTTPException(422, "That voice is not available to you.")
    bots = config.save_bot_order(_complete_bot_order(payload.bots))
    data = [b.to_dict() for b in bots]
    await manager.broadcast({"type": "bots", "bots": data})
    kits.request_sync()
    return {"bots": [{**d, "voice": b.voice, "voice_rp": b.voice_rp}
                     for d, b in zip(data, bots, strict=True)
                     if characters.may_list_manage(b, pr)]}


@app.get("/api/bots/{bot_id}/avatar", responses=problem.MACHINE)
async def get_bot_avatar(request: Request, bot_id: str):
    # A character the caller may use (characters.may_use): the face of one off its list is
    # refused, like every other surface of that character.
    bot = config.resolve_bot(bot_id)
    if bot:
        bot_id = bot.id  # canonical — the may_use check keys on it
    _require_bot_use(request, bot_id, view=True)
    if not bot:
        raise HTTPException(404, "Unknown bot")
    # bot.avatar comes from config.yaml (trusted, local) — contain it anyway.
    path = (config.AVATAR_DIR / bot.avatar).resolve()
    base = config.AVATAR_DIR.resolve()
    if (path == base or base in path.parents) and path.is_file():
        return FileResponse(path)
    raise HTTPException(404, "Avatar not found")


@app.get("/api/bots/{bot_id}/avatar/full")
async def get_bot_avatar_full(request: Request, bot_id: str):
    """Full-resolution avatar: `<stem>-full.<ext>` if present, else the regular one.

    A character the caller may use (_require_bot_use), checked here as well as at the
    gate, where it cannot be removed by a change somewhere else.
    """
    bot = config.resolve_bot(bot_id)
    if not bot:
        raise HTTPException(404, "Unknown bot")
    bot_id = bot.id
    _require_bot_use(request, bot_id, view=True)
    base = config.AVATAR_DIR.resolve()
    # Same resolution rule the snapshotter uses (avatar_snapshots._full_sibling):
    # the face's own extension first, then stale cross-extension leftovers by
    # newest write. Two resolvers with two precedence orders meant the snapshot
    # and this route could serve DIFFERENT files for the same avatar.
    face_path = (config.AVATAR_DIR / bot.avatar).resolve()
    if not (face_path == base or base in face_path.parents):
        raise HTTPException(404, "Avatar not found")
    sibling = avatar_snapshots._full_sibling(face_path)
    # This URL is MUTABLE — the file behind it is overwritten in place on every
    # rotation — so it must revalidate. With no explicit header, browsers apply
    # heuristic freshness and keep serving yesterday's full-res after a change.
    hdrs = {"Cache-Control": "no-cache"}
    if sibling is not None and base in sibling.resolve().parents:
        return FileResponse(sibling, headers=hdrs)
    # Fallback: the regular avatar IS the full resolution.
    if face_path.is_file():
        return FileResponse(face_path, headers=hdrs)
    raise HTTPException(404, "Avatar not found")


@app.get("/api/bots/{bot_id}/avatar/thumb")
async def get_bot_avatar_thumb(request: Request, bot_id: str):
    """The 128×128 thumbnail: `<stem>-thumb.<ext>` if present, else the face
    downscaled on the fly.

    A character the caller may use (_require_bot_use) — same rule as the main
    `/avatar` route.

    Falls back to the face crop when no thumb file was ever written (the
    pre-thumb deploys have only `<stem>-face.<ext>`). Browser-side scaling
    is wasteful but not broken, and the upload path will create a real
    thumb on the next avatar change.
    """
    bot = config.resolve_bot(bot_id)
    if not bot:
        raise HTTPException(404, "Unknown bot")
    bot_id = bot.id
    _require_bot_use(request, bot_id, view=True)
    base = config.AVATAR_DIR.resolve()
    face_path = (config.AVATAR_DIR / bot.avatar).resolve()
    if not (face_path == base or base in face_path.parents):
        raise HTTPException(404, "Avatar not found")
    thumb = avatar_snapshots._thumb_sibling(face_path)
    if thumb is not None and base in thumb.resolve().parents:
        # Same mutability argument as /avatar/full — the rotation overwrites
        # this file in place, so no-cache is required.
        return FileResponse(thumb, headers={"Cache-Control": "no-cache"})
    # Fallback: serve the face crop. The browser will paint it at thumb
    # size; it's still cheaper than re-encoding on the server.
    if face_path.is_file():
        return FileResponse(face_path, headers={"Cache-Control": "no-cache"})
    raise HTTPException(404, "Avatar not found")


def _decode_avatar_image(raw: bytes):
    """Open + bomb-guard + orient one uploaded image. Shared by full and face."""
    from io import BytesIO

    from PIL import Image, ImageOps, UnidentifiedImageError

    try:
        im = Image.open(BytesIO(raw))
        # Decompression-bomb guard: check declared dimensions BEFORE decoding.
        # A tiny zlib-packed PNG can claim billions of pixels and eat all RAM.
        if im.size[0] * im.size[1] > 64_000_000:   # 64 MP is plenty for an avatar
            raise HTTPException(400, "Image dimensions too large (max 64 megapixels)")
        im.load()
        # Bake in EXIF orientation. A phone portrait carries orientation=6 and
        # stores its pixels landscape; without this the full is served sideways
        # and the face is cropped from the wrong region (the crop fractions come
        # from the browser, which HAS rotated the preview). exif_transpose
        # returns an upright copy with the tag cleared.
        im = ImageOps.exif_transpose(im)
        return im
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise HTTPException(400, "Could not decode image")


def _avatar_pair_images(
    raw: bytes,
    crop_x: float | None, crop_y: float | None, crop_size: float | None,
    face_raw: bytes | None = None,
):
    """Build the (face, full, thumb) PIL triplet for an avatar from ONE original image.

    The FULL half is always the uploaded original. The FACE half is, in order
    of preference: the separately-uploaded pre-cropped face (this is how a
    image CLI `crop_to_face` result arrives — a real detector's crop, not a
    blind square), else the crop_x/crop_y/crop_size fractional crop, else a
    centered square. The face is capped at 512×512; the full is left alone.

    The THUMB is a 128×128 downscale of the face — small enough for the Jobs
    board list (which can hold many cards) and the bot sidebar, big enough to
    stay sharp on a retina display. Saved as its own file (rather than the
    browser resizing the face at paint time) so the bandwidth on a list of
    100 jobs is 100 × ~6KB instead of 100 × ~50KB.
    """
    from PIL import Image

    im = _decode_avatar_image(raw)

    # Preserve transparency: keep an alpha channel when the source has one
    # (PNG / WebP / transparent GIF). PNG stores both RGB and RGBA, so a
    # transparent avatar renders against the UI background instead of getting a
    # solid (black) fill, which is what convert("RGB") used to do.
    has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
    target_mode = "RGBA" if has_alpha else "RGB"

    if face_raw:
        face = _decode_avatar_image(face_raw)
        fa = face.mode in ("RGBA", "LA") or (face.mode == "P" and "transparency" in face.info)
        face = face.convert("RGBA" if fa else "RGB")
        side = min(face.size)
        if face.size[0] != face.size[1]:
            # A pre-cropped face should already be square; tolerate a few px of
            # detector slack rather than reject the whole upload.
            w, h = face.size
            left, top = (w - side) // 2, (h - side) // 2
            face = face.crop((left, top, left + side, top + side))
    else:
        w, h = im.size
        if crop_x is None or crop_y is None or crop_size is None:
            side = min(w, h)
            left, top = (w - side) // 2, (h - side) // 2
        else:
            if not (0 <= crop_x <= 1 and 0 <= crop_y <= 1 and 0 < crop_size <= 1):
                raise HTTPException(400, "crop_x/crop_y/crop_size must be fractions in 0..1")
            side = max(8, int(crop_size * min(w, h)))
            left = min(int(crop_x * w), w - side)
            top = min(int(crop_y * h), h - side)
            left, top = max(0, left), max(0, top)
        face = im.crop((left, top, left + side, top + side)).convert(target_mode)

    if side > 512:
        face = face.resize((512, 512), Image.LANCZOS)
    # Thumb: a 128×128 downscale of the face. We resize the FACE (the
    # already-cropped square) rather than the original, so the thumb stays
    # centered on the head the way the face does — resizing the original
    # would re-center on its own bounding box, which can shift the head off
    # the canvas for non-square inputs.
    thumb = face.copy()
    if thumb.size[0] != 128:
        thumb = thumb.resize((128, 128), Image.LANCZOS)
    return face, im.convert(target_mode), thumb


# Standard thumb edge (px). Single source of truth so the upload pipeline and
# the snapshot pipeline can't drift out of sync — both save at exactly this
# size and the route layer never has to know.
THUMB_EDGE = 128


def _clean_stale_avatar_siblings(stem_prefix: str, keep: set[str]) -> None:
    """Delete `<bot>-face.*` / `<bot>-full.*` / `<bot>-thumb.*` variants other
    than the triplet just written. A leftover `main-full.png` beside a new
    `main-full.jpg` would win the extension probe and serve the PREVIOUS
    avatar as this one's full resolution — the pair on disk must be exactly
    the pair that was saved."""
    for role in ("face", "full", "thumb"):
        for ext in (".png", ".jpg", ".jpeg", ".webp"):
            name = f"{stem_prefix}-{role}{ext}"
            if name in keep:
                continue
            stale = config.AVATAR_DIR / name
            if stale.is_file():
                try:
                    stale.unlink()
                except OSError:
                    pass


def _process_avatar_upload(
    raw: bytes, bot_id: str,
    crop_x: float | None, crop_y: float | None, crop_size: float | None,
    face_raw: bytes | None = None,
) -> str:
    """Decode, crop, resize and save the avatar triplet. Returns the face filename.

    Deliberately a plain sync function: decoding + LANCZOS-resizing a 25MB /
    64MP source takes real CPU time, so the route runs it via asyncio.to_thread
    instead of on the event loop. Raises the same HTTPExceptions the route
    always returned (they propagate cleanly out of the worker thread).
    """
    face, full, thumb = _avatar_pair_images(raw, crop_x, crop_y, crop_size, face_raw)

    config.AVATAR_DIR.mkdir(parents=True, exist_ok=True)
    # Save the full-res original, the face crop, AND the thumb — atomically.
    # A thread created mid-write must never snapshot half of one avatar and
    # half of another. The thumb is what the Jobs board list (and the bot
    # sidebar) load; serving the 512×512 face there is ~8× the bandwidth for
    # no visible quality gain.
    full_name = f"{bot_id}-full.png"
    face_name = f"{bot_id}-face.png"
    thumb_name = f"{bot_id}-thumb.png"

    def _atomic_save(img, name: str) -> None:
        tmp = config.AVATAR_DIR / f".{name}.partial"
        img.save(tmp, "PNG")
        tmp.replace(config.AVATAR_DIR / name)

    _atomic_save(full, full_name)
    _atomic_save(face, face_name)
    _atomic_save(thumb, thumb_name)
    _clean_stale_avatar_siblings(bot_id, {face_name, full_name, thumb_name})
    return face_name


@app.post("/api/bots/{bot_id}/avatar", responses={**problem.MACHINE, **problem.TOO_LARGE})
async def upload_bot_avatar(
    request: Request,
    bot_id: str,
    file: UploadFile = File(...),
    face: UploadFile | None = File(None),
    crop_x: float | None = None,
    crop_y: float | None = None,
    crop_size: float | None = None,
):
    """Replace a bot's avatar. Saves the FULL-RESOLUTION original plus a
    square face crop that becomes the avatar shown in the UI.

    `file` is always the full-resolution original. The face crop comes from,
    in order of preference: the optional `face` file (a real face crop — this
    is where an image CLI `crop_to_face` result belongs), else the
    crop_x/crop_y/crop_size FRACTIONS of the source image (0..1: top-left
    corner and side length of the square), else a centered square. Works from
    the browser crop UI and from curl alike.
    """
    # Session-exempt for ON-BOX AGENTS (machine:avatars); a person needs
    # manage_characters (the route's declared permission).

    bot = config.resolve_bot(bot_id)
    if not bot:
        raise HTTPException(404, "Unknown bot")
    bot_id = bot.id  # canonical — bot_id names the avatar files on disk
    ctype = (file.content_type or "").lower()
    if not ctype.startswith("image/") or ctype == "image/svg+xml":
        raise HTTPException(400, "Avatar must be a raster image")

    raw = await file.read()
    if len(raw) > UPLOAD_MAX_IMAGE:
        raise HTTPException(413, "Image too large (max 25MB)")
    face_raw = None
    if face is not None:
        fctype = (face.content_type or "").lower()
        if not fctype.startswith("image/") or fctype == "image/svg+xml":
            raise HTTPException(400, "Face crop must be a raster image")
        face_raw = await face.read()
        if len(face_raw) > UPLOAD_MAX_IMAGE:
            raise HTTPException(413, "Face crop too large (max 25MB)")
    # The PIL work (decode/crop/resize/save) is CPU+disk bound — off the loop.
    face_name = await asyncio.to_thread(
        _process_avatar_upload, raw, bot_id, crop_x, crop_y, crop_size, face_raw)

    updated = config.save_bot_avatar(bot_id, face_name)
    if not updated:
        raise HTTPException(500, "Failed to update bot config")
    _mark_picture_chosen(bot)          # an explicit new face outranks the template's
    data = [b.to_dict() for b in config.load_bots()]
    await manager.broadcast({"type": "bots", "bots": data})
    await _after_avatar_change(bot_id)
    return {"ok": True, "avatar_url": updated.avatar_url,
            "full_url": f"/api/bots/{bot_id}/avatar/full",
            "thumb_url": f"/api/bots/{bot_id}/avatar/thumb"}


async def _after_avatar_change(bot_id: str) -> None:
    """Everything a NEW current avatar implies beyond the files themselves.

    1. Snapshot it now. History is otherwise only recorded when a thread is
       created, so an avatar that rotated in and out between two threads was
       unrecoverable. Capturing at change time closes that gap for free
       (content-addressed: seeing the same image twice writes nothing).
    2. Re-pin UNUSED threads. A thread wears the face it started under — but a
       thread that exists and has no messages yet hasn't "started" in any
       meaningful sense (the daily rollover pre-creates threads; so can an
       agent). Leaving those pinned to the pre-rotation face is how "today's
       chat wears yesterday's picture" happens. Once a thread has a single
       message its face is frozen and this never touches it again.
    """
    kits.request_sync()                  # a kitted bot's copies follow a new picture
    snap = await asyncio.to_thread(avatar_snapshots.snapshot_id, config.get_bot(bot_id))
    if not snap:
        return
    repinned = await db.repin_unused_thread_avatars(bot_id, snap)
    for tid in repinned:
        thread = await db.get_thread(tid)
        if thread:
            await manager.broadcast({"type": "thread_update", "thread": thread.model_dump()})


def _normalize_model_entries(raw: list) -> list[dict]:
    """The gateway's models.list result, defensively shaped into
    {id, label} pairs. Neither field name nor even dict-vs-string is pinned
    by any contract we own, so this tolerates a plain string entry too —
    only a blank/missing id is dropped, because an id-less entry can never
    be sent back to the gateway as a choice."""
    out = []
    for m in raw if isinstance(raw, list) else []:
        if isinstance(m, dict):
            mid = m.get("id") or m.get("model")
            if not isinstance(mid, str) or not mid.strip():
                continue
            label = m.get("label") or m.get("name") or mid
            out.append({"id": mid.strip(), "label": str(label)})
        elif isinstance(m, str) and m.strip():
            out.append({"id": m.strip(), "label": m.strip()})
    return out


def _advisor_chain_models(bot: config.Bot) -> list[dict]:
    """An advisor bot's provider chain as picker entries; [] when the block
    is unusable (no providers) — the chip then offers only the default."""
    try:
        return advisor.AdvisorConfig.from_bot(bot).chain_models()
    except llm_api.ApiError:
        return []


# agent_id -> (fetched_at, models). The gateway round trip is real network
# work the header chip would otherwise repeat on every open of the picker;
# a short TTL is "briefly", not "forever" — a newly-allowed model shows up
# within it rather than needing a reload.
_BOT_MODELS_CACHE: dict[str, tuple[float, list[dict]]] = {}
_BOT_MODELS_TTL = 30.0


@app.get("/api/bots/{bot_id}/models", responses=problem.MACHINE)
async def bot_models(request: Request, bot_id: str):
    """The models this bot is allowed to answer with — for the per-thread
    model override chip.

    Operator-only (see _require_operator_session): a model name is
    configuration, not something a non-operator or a machine caller needs to see.
    The gateway's own list, not a guess — offering a model it will refuse is
    a worse experience than not offering it, and only the gateway knows
    which ones this agent is actually allowed to use. An API bot (Connect an
    AI, no OpenClaw seat) has exactly one model, ever: its own configured one.
    """
    _require_operator_session(request)
    bot = config.resolve_bot(bot_id)
    if not bot:
        raise HTTPException(404, "Unknown bot")
    if bot.api:
        model = str((bot.api or {}).get("model") or "").strip()
        models = [{"id": model, "label": model}] if model else []
        return {"bot_id": bot.id, "models": models, "source": "api"}
    if bot.advisor:
        # An advisor has no OpenClaw seat either — asking the gateway for one
        # failed every open of the chip ("unknown agent id"). Its models are
        # its own provider chain; a pick moves that entry to the front.
        return {"bot_id": bot.id, "models": _advisor_chain_models(bot),
                "source": "advisor"}

    agent_id = bot.agent_id
    now = asyncio.get_event_loop().time()
    cached = _BOT_MODELS_CACHE.get(agent_id)
    if cached and now - cached[0] < _BOT_MODELS_TTL:
        return {"bot_id": bot.id, "models": cached[1], "source": "gateway"}

    client = _gateway_client
    if client is None or not client.connected.is_set():
        raise HTTPException(503, "The agents' server (OpenClaw) isn't running. Try again later.")
    try:
        raw = await client.models_list(agent_id)
    except (gateway_ws.GatewayDisconnected, TimeoutError, RuntimeError) as e:
        log.warning("models_list failed for %s: %s", agent_id, e)
        raise HTTPException(502, "The gateway could not list models") from e
    models = _normalize_model_entries(raw)
    _BOT_MODELS_CACHE[agent_id] = (now, models)
    return {"bot_id": bot.id, "models": models, "source": "gateway"}


# --------------------------------------------------------------------------- #
# REST: threads + messages
# --------------------------------------------------------------------------- #


#: How much of a thread's last message the thread list carries. Raw text, so
#: it is cut well past the UI's 80 visible characters: markdown syntax and
#: link targets are stripped client-side AFTER this cut.
THREAD_PREVIEW_CHARS = 400


def _thread_rows(threads) -> list[dict]:
    """Thread-list rows as the client gets them. The last message is a PREVIEW, not the
    message: the UI shows 80 plain-text chars, and shipping every thread's full last body made
    a thread list ~242 KB a poll for a busy bot. The message itself is one GET away."""
    out = [t.model_dump() for t in threads]
    for t in out:
        lm = t.get("last_message")
        if lm and len(lm) > THREAD_PREVIEW_CHARS:
            t["last_message"] = lm[:THREAD_PREVIEW_CHARS] + "…"
    return out


async def _thread_page(principal, *, bot_id: str | None = None, archived: bool | None = False,
                       cursor: str | None = None, limit: int = database.THREAD_PAGE_DEFAULT
                       ) -> tuple[list[dict], str | None]:
    """One page of ``principal``'s OWN threads (pinned first on page one), without the
    threads of characters it may no longer use. A cursor that is not ours is a 400."""
    try:
        threads, nxt = await db.list_threads_page(
            bot_id=bot_id, archived=archived, cursor=cursor, limit=limit, principal=principal,
            allow_bot=None if bot_id else (lambda b: characters.may_use_id(b, principal)))
    except database.CursorError:
        raise HTTPException(400, "Invalid cursor") from None
    return _thread_rows(threads), nxt


@app.get("/api/threads", responses=problem.MACHINE)
async def list_threads(request: Request, bot_id: str | None = None,
                       include_archived: bool = False, archived: bool = False,
                       cursor: str | None = Query(None, max_length=600),
                       limit: int = Query(database.THREAD_PAGE_DEFAULT, ge=1,
                                          le=database.THREAD_PAGE_MAX)):
    """The caller's OWN threads, one page at a time (4.0 scale): page one is every pinned
    thread plus the ``limit`` (default 50) most recently updated others; ``next_cursor``
    (null at the end) fetches the next page. ``bot_id``: one character's threads (what 3.x
    clients ask; on a small install page one is the whole 3.x answer), else every character's.
    ``archived=1``: the Archived view. ``include_archived=1`` (3.x): both, merged."""
    # Inbound-exempt for machines (the protected Admin's chats only).
    pr = policy.of(request).principal
    if bot_id:
        bot = config.resolve_bot(bot_id)
        if bot:
            bot_id = bot.id  # canonical — SQL matches bot_id case-sensitively
        _require_bot_use(request, bot_id)
    else:
        bot_id = None
        policy.of(request).require(Permission.USE_CHAT)  # a page of every character: a person
    rows, nxt = await _thread_page(pr, bot_id=bot_id,
                                   archived=True if archived else (None if include_archived else False),
                                   cursor=cursor, limit=limit)
    return {"bot_id": bot_id, "threads": rows, "next_cursor": nxt}


@app.post("/api/threads", responses=problem.MACHINE)
async def create_thread(request: Request, payload: dict = Body(...)):
    # Inbound-exempt for machines; a person needs a character it may use (characters.may_use).
    bot = config.resolve_bot(payload.get("bot_id"))
    if not bot:
        raise HTTPException(400, "Unknown or missing bot_id")
    bot_id = bot.id  # canonical — a lowercased id must not fork a thread
    pr = policy.of(request).principal
    if bot.is_template and getattr(pr, "kind", "") != "open":
        # 4.2 R2: nobody chats with a template. Name the caller's own copy so the client can
        # open it (a machine's copy is the main Admin's).
        copy = characters.copy_of(bot.id, ownership.for_principal(pr))
        extra = {"copy_id": copy.id} if copy is not None else {}
        return api_common.problem(
            403, "template_not_chattable",
            "That's a household bot. Chat with your own copy of it.", **extra)
    _require_bot_use(request, bot_id)
    raw_kind = payload.get("kind")
    if raw_kind is None or raw_kind == "chat":
        kind = "chat"
    elif raw_kind == "system":
        if not getattr(pr, "is_machine", False):
            return api_common.problem(
                403, "thread_kind_machine_only",
                "Only a program using the API key can create a system thread.")
        kind = "system"
    else:
        raise HTTPException(400, "kind must be 'chat' or 'system'")
    title = payload.get("title")
    thread = await db.create_thread(
        bot_id=bot_id, title=title if isinstance(title, str) else None,
        avatar_from_pool=True, kind=kind, owner_profile_id=ownership.for_request(request),
    )
    await manager.broadcast({"type": "thread_created", "thread": thread.model_dump()})
    if SETTINGS.greeting and kind != "system":
        greeting = f"Hey! {bot.name} here {bot.emoji}. What's up?"
        await _persist_and_broadcast_message(thread.id, "assistant", greeting)
    return thread.model_dump()


@app.get("/api/threads/{thread_id}", responses=problem.MACHINE)
async def get_thread(request: Request, thread_id: str):
    thread = await _require_thread(request, thread_id)
    return thread.model_dump()


@app.get("/api/bots/{bot_id}/avatar/history")
async def bot_avatar_history(request: Request, bot_id: str):
    """Past avatars for this bot, newest first.

    The rotation overwrites the avatar file in place, so before thread
    snapshots existed the previous picture was simply gone. This reads that
    history back: one entry per DISTINCT past image, with the first and last
    thread that started under it, so "the one from last Tuesday" resolves to
    something concrete.
    """
    bot = config.resolve_bot(bot_id)
    if bot:
        bot_id = bot.id  # canonical — snapshots and the may_use check key on it
    _require_bot_use(request, bot_id)
    if not bot:
        raise HTTPException(404, "Unknown bot")
    # 4.0: built from the caller's OWN threads - how many chats somebody else started, and
    # when, is their activity, not the character's.
    threads = await db.all_threads(include_archived=True, principal=policy.of(request).principal)
    items = avatar_snapshots.history(bot_id, threads)
    return {"bot_id": bot_id, "avatars": [
        {**e, "url": f"/api/bots/{bot_id}/avatar/history/{e['id']}"} for e in items]}


@app.get("/api/bots/{bot_id}/avatar/history/{snapshot_id}")
async def bot_avatar_history_image(request: Request, bot_id: str, snapshot_id: str,
                                   full: bool = False):
    """One past avatar. `?full=1` for the full-resolution half.

    A thumbnail and the image its lightbox opens must be the SAME picture. The
    face crop and the full-res original are captured together, so asking for
    one by the other's id always agrees. When a snapshot has no full-res half
    (older snapshots, or an avatar that never had one) this falls back to the
    face — lower resolution, still the right image.

    The snapshot must belong to THIS bot's history. The store is shared and
    content-addressed, so gating on the bot in the path alone let any snapshot
    id — including one only a non-safe bot ever wore — be fetched by naming a
    safe bot in the URL.
    """
    bot = config.resolve_bot(bot_id)
    if bot:
        bot_id = bot.id                    # canonical, as the sibling list route
    _require_bot_use(request, bot_id)
    if not bot:
        raise HTTPException(404, "Unknown bot")
    threads = await db.all_threads(include_archived=True, principal=policy.of(request).principal)
    if snapshot_id not in {e["id"] for e in avatar_snapshots.history(bot_id, threads)}:
        raise HTTPException(404, "No such avatar snapshot")
    full_path = avatar_snapshots.path_for_full(snapshot_id) if full else None
    path = full_path or avatar_snapshots.path_for(snapshot_id)
    if not path:
        gone = await _expired_snapshot_response(snapshot_id)
        if gone is not None:
            return gone
        raise HTTPException(404, "No such avatar snapshot")
    if full and full_path is None:
        # Serving the FACE because this snapshot has no full half — not
        # immutable, a backfill can improve it later (matches get_thread_avatar).
        return FileResponse(path, headers={"Cache-Control": "no-cache"})
    return FileResponse(path, headers={"Cache-Control": "public, max-age=31536000, immutable"})


@app.post("/api/bots/{bot_id}/avatar/restore")
async def restore_bot_avatar(request: Request, bot_id: str, payload: dict = Body(...)):
    """Make a PAST avatar the current one again.

    Takes a snapshot id from the history endpoint. This is the "set an old one"
    half of avatar management: the rotation can move forward on its own, but
    going back needed a human with the file. It writes through the same
    save_bot_avatar path an upload uses, so the result is indistinguishable
    from having uploaded that image — including the broadcast that refreshes
    every connected device.
    """
    bot = config.resolve_bot(bot_id)
    if not bot:
        raise HTTPException(404, "Unknown bot")
    bot_id = bot.id  # canonical — bot_id names the restored files on disk
    sid = (payload or {}).get("snapshot_id") or ""
    src = avatar_snapshots.path_for(sid)
    if not src:
        raise HTTPException(404, "No such avatar snapshot")

    # AN AVATAR IS A PAIR: a square face crop for the UI and a full-resolution
    # original the lightbox opens. Writing only the face left the PREVIOUS
    # avatar's `-full` file in place, so the thumbnail updated and clicking it
    # showed a different picture entirely. Reported from use.
    #
    # So: write both, or write the face and REMOVE the stale full. A missing
    # full-res degrades correctly — /avatar/full falls back to the face, which
    # is merely lower resolution. A mismatched one is a lie.
    face_name = f"{bot_id}-face{src.suffix.lower()}"
    full_name = f"{bot_id}-full{src.suffix.lower()}"
    dest = config.AVATAR_DIR / face_name
    full_src = avatar_snapshots.path_for_full(sid)
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)

        def _atomic(target: Path, data: bytes) -> None:
            tmp = target.with_name(f".{target.name}.partial")
            tmp.write_bytes(data)
            tmp.replace(target)

        _atomic(dest, src.read_bytes())
        keep = {face_name}
        if full_src is not None:
            _atomic(config.AVATAR_DIR / full_name, full_src.read_bytes())
            keep.add(full_name)
        # The 128 px thumb the rail and lists load: without it /avatar/thumb
        # falls back to the full face (~15x the bytes) — and since 4.4 a Restore
        # is the undo of Remove, which deleted the thumb with the rest.
        thumb_name = f"{bot_id}-thumb.png"
        with contextlib.suppress(Exception):
            from io import BytesIO

            from PIL import Image
            with Image.open(BytesIO(src.read_bytes())) as im:
                th = im.convert("RGBA" if im.mode in ("RGBA", "LA", "P") else "RGB")
                if th.size != (128, 128):
                    th = th.resize((128, 128), Image.LANCZOS)
                buf = BytesIO()
                th.save(buf, "PNG")
            _atomic(config.AVATAR_DIR / thumb_name, buf.getvalue())
            keep.add(thumb_name)
        # Drop every OTHER face/full variant. Restoring a .jpg snapshot used to
        # clean stale fulls only when the snapshot had no full half at all — so
        # a leftover `<bot>-full.png` outlived the restore, won the extension
        # probe, and the lightbox opened the PREVIOUS avatar.
        _clean_stale_avatar_siblings(bot_id, keep)
    except OSError:
        raise HTTPException(500, "Could not write the avatar")

    updated = config.save_bot_avatar(bot_id, face_name)
    if not updated:
        raise HTTPException(500, "Failed to update bot config")
    _mark_picture_chosen(bot)          # a restored face is a choice, like an upload
    data = [b.to_dict() for b in config.load_bots()]
    await manager.broadcast({"type": "bots", "bots": data})
    await _after_avatar_change(bot_id)
    return {"ok": True, "restored": sid, "avatar_url": updated.avatar_url,
            "full_restored": full_src is not None}


def _remove_bot_avatar_files(bot_id: str, filename: str) -> list[str]:
    """Delete the face/full/thumb triplet a bot OWNS. Returns the names removed.

    An avatar is a PAIR (a square face crop for the UI, a full-resolution
    original the lightbox opens) with a 128 px thumb beside it — removing one
    and leaving the others on disk is exactly the half-pair bug the upload and
    restore paths guard against (the extension probe would keep serving the old
    full-res). Only names prefixed with the bot's id are touched: the repo's
    shipped defaults (`atlas-face.png`) are shared by another bot and are never
    this bot's to delete.
    """
    prefix = f"{bot_id}-"
    base = config.AVATAR_DIR.resolve()
    names = {f"{bot_id}-{role}{ext}" for role in ("face", "full", "thumb")
             for ext in (".png", ".jpg", ".jpeg", ".webp")}
    cur = (filename or "").strip()
    if cur:
        names.add(cur)
    removed: list[str] = []
    for name in sorted(names):
        if not name.startswith(prefix) or "/" in name or "\\" in name:
            continue
        path = config.AVATAR_DIR / name
        try:
            if path.is_file() and base in path.resolve().parents:
                path.unlink()
                removed.append(name)
        except OSError:
            log.warning("could not remove avatar file %s", name, exc_info=True)
    return removed


def _mark_picture_chosen(bot: config.Bot) -> None:
    """A person set (or removed) this bot's picture through the UI: record it as
    an override on a COPY, so the kit pass stops re-applying the template's
    picture on the next sync (profiles_service._apply_picture). Without this an
    Admin's new face — or a removal — silently reverted minutes later."""
    if not (getattr(bot, "template", "") or getattr(bot, "cloned_from", "")):
        return
    with contextlib.suppress(Exception):
        from . import profiles_service
        profiles_service._mark_override(bot.id, "picture")


@app.delete("/api/bots/{bot_id}/avatar", responses=problem.MACHINE)
async def delete_bot_avatar(request: Request, bot_id: str):
    """Remove a bot's picture entirely, falling back to its letter/emoji tile.

    A real removal, not a UI hide: the face crop, the full-res original and the
    thumb are deleted together, config.yaml drops the `avatar` filename, and the
    roster broadcast refreshes every connected device. The OLD face is captured
    into the snapshot store FIRST, so /api/bots/{bot_id}/avatar/history still
    lists it and the Restore button can bring it back — removal stays undoable.
    """
    bot = config.resolve_bot(bot_id)
    if not bot:
        raise HTTPException(404, "Unknown bot")
    bot_id = bot.id  # canonical — bot_id names the avatar files on disk

    # Capture before unlink: history is built from the snapshots threads pin,
    # so a face no thread ever wore would otherwise be gone for good.
    # Content-addressed: capturing a face already in the store writes nothing.
    snap = await asyncio.to_thread(avatar_snapshots.snapshot_id, bot)
    if snap:
        # Keep it in /avatar/history even when no thread ever wore it (this is
        # the face being taken away — it must stay restorable).
        await asyncio.to_thread(avatar_snapshots.note_owner, bot_id, snap)

    removed = await asyncio.to_thread(_remove_bot_avatar_files, bot_id, bot.avatar)
    updated = config.save_bot_avatar(bot_id, "")
    if not updated:
        raise HTTPException(500, "Failed to update bot config")
    _mark_picture_chosen(bot)          # a removal is a choice a kit must respect
    data = [b.to_dict() for b in config.load_bots()]
    await manager.broadcast({"type": "bots", "bots": data})
    kits.request_sync()
    if snap:
        # Unused threads (no messages yet) keep wearing the face they had: they
        # never "started", and that pin is also what keeps the removed picture
        # in /avatar/history, where Restore can pick it back up.
        repinned = await db.repin_unused_thread_avatars(bot_id, snap)
        for tid in repinned:
            thread = await db.get_thread(tid)
            if thread:
                await manager.broadcast({"type": "thread_update",
                                         "thread": thread.model_dump()})
    return {"ok": True, "removed": True, "files": removed,
            "avatar_url": "", "snapshot_id": snap}




@app.get("/api/threads/{thread_id}/avatar", responses=problem.MACHINE)
async def get_thread_avatar(request: Request, thread_id: str, full: bool = False):
    """The bot's face as it was when this thread started. `?full=1` for the
    full-resolution half, so a lightbox opens the SAME picture as the thumbnail
    it was clicked from rather than today's avatar.

    Served BY THREAD, not by snapshot hash, and that is the security design
    rather than a convenience. Snapshots are content-addressed, so the id says
    nothing about which bot it belongs to — a hash-keyed route would have had to
    reverse-map it to decide who may see it, and the obvious "any thread references
    it" answer leaks one character's face the moment another ever shared the same
    picture. Going through the thread means ownership and _require_bot_use apply
    unchanged: if you may not see the thread, you may not see its avatar.

    Immutable by construction (the filename IS the hash of the bytes), so it is
    safe to cache hard.
    """
    thread = await _require_thread(request, thread_id)
    thread_id = thread.id
    full_path = avatar_snapshots.path_for_full(thread.avatar_snapshot or "") if full else None
    path = full_path or avatar_snapshots.path_for(thread.avatar_snapshot or "")
    if not path:
        # No snapshot, or the file is gone. 404 rather than falling back to the
        # live avatar: the frontend already handles a missing snapshot by
        # rendering the current one, and silently substituting a DIFFERENT
        # picture here would make the feature look broken in a way nobody could
        # explain ("why is Tuesday's chat showing today's face?").
        #
        # Those two cases are NOT the same, though, and conflating them cost
        # two days: a thread with no snapshot is ordinary, while a thread that
        # PINS one whose bytes have vanished is data loss. The second used to
        # render as an unremarkable broken thumbnail. Say so, loudly and once
        # per thread, so the store's state reaches the journal and /api/health
        # instead of only the eye of whoever happens to open that chat.
        if thread.avatar_snapshot:
            gone = await _expired_snapshot_response(thread.avatar_snapshot)
            if gone is not None:
                return gone                       # retired on purpose, not lost
            _note_missing_snapshot(thread_id, thread.avatar_snapshot)
        raise HTTPException(404, "No avatar snapshot for this thread")
    if full and full_path is None:
        # Serving the FACE because the full half is missing. This answer is not
        # immutable — a backfill can create the real full later — and caching it
        # for a year was exactly how repaired snapshots kept opening low-res.
        return FileResponse(path, headers={"Cache-Control": "no-cache"})
    return FileResponse(path, headers={"Cache-Control": "public, max-age=31536000, immutable"})


@app.post("/api/threads/{thread_id}/avatar", responses=problem.MACHINE)
async def pin_thread_avatar(
    request: Request,
    thread_id: str,
    file: UploadFile | None = File(None),
    face: UploadFile | None = File(None),
    source: str | None = None,
    crop_x: float | None = None,
    crop_y: float | None = None,
    crop_size: float | None = None,
):
    """Re-pin THIS thread's avatar, leaving the bot's current avatar alone.

    A thread normally wears the face it started under, forever. This is the
    deliberate exception: give ONE conversation its own picture — send `file`
    (the full-resolution image, with an optional pre-cropped `face` exactly
    like the bot avatar upload), or pass `?source=current` to re-pin the
    thread to the bot's avatar as it is right now.

    The pin is stored as a content-addressed face/full snapshot pair, so the
    thumbnail and its lightbox are the same picture by construction, and the
    thread's avatar URL changes with the pin (cache-busted by snapshot hash).
    """
    thread = await _require_thread(request, thread_id, write=True)
    thread_id = thread.id

    if file is not None:
        ctype = (file.content_type or "").lower()
        if not ctype.startswith("image/") or ctype == "image/svg+xml":
            raise HTTPException(400, "Avatar must be a raster image")
        _refuse_oversize_part(file, "Image too large (max 25MB)")
        raw = await file.read()
        if len(raw) > UPLOAD_MAX_IMAGE:
            raise HTTPException(413, "Image too large (max 25MB)")
        face_raw = None
        if face is not None:
            fctype = (face.content_type or "").lower()
            if not fctype.startswith("image/") or fctype == "image/svg+xml":
                raise HTTPException(400, "Face crop must be a raster image")
            _refuse_oversize_part(face, "Face crop too large (max 25MB)")
            face_raw = await face.read()
            if len(face_raw) > UPLOAD_MAX_IMAGE:
                raise HTTPException(413, "Face crop too large (max 25MB)")

        def _pair_bytes() -> tuple[bytes, bytes, bytes]:
            from io import BytesIO
            # _avatar_pair_images returns a TRIPLET (face, full, thumb) since
            # the thumbnail round; unpacking two raised
            # "ValueError: too many values to unpack" on every explicit
            # thread-avatar pin (the Jobs-board/daily-thread pin path).
            face_im, full_im, thumb_im = _avatar_pair_images(
                raw, crop_x, crop_y, crop_size, face_raw)
            fb, gb, tb = BytesIO(), BytesIO(), BytesIO()
            face_im.save(fb, "PNG")
            full_im.save(gb, "PNG")
            thumb_im.save(tb, "PNG")
            return fb.getvalue(), gb.getvalue(), tb.getvalue()

        face_bytes, full_bytes, thumb_bytes = await asyncio.to_thread(_pair_bytes)
        snap = avatar_snapshots.snapshot_pair(face_bytes, full_bytes,
                                              thumb_data=thumb_bytes)
        if not snap:
            raise HTTPException(500, "Could not store the avatar snapshot")
    elif source == "current":
        snap = await asyncio.to_thread(
            avatar_snapshots.snapshot_id, config.get_bot(thread.bot_id))
        if not snap:
            raise HTTPException(409, "The bot has no capturable avatar right now")
    else:
        raise HTTPException(400, "Send an image file, or pass source=current")

    if not await db.set_thread_avatar(thread_id, snap, explicit=True):
        raise HTTPException(500, "Could not update the thread")
    updated = await db.get_thread(thread_id)
    if updated:
        await manager.broadcast({"type": "thread_update", "thread": updated.model_dump()})
    return {"ok": True, "thread_id": thread_id, "avatar_snapshot": snap,
            "avatar_url": avatar_snapshots.url_for(thread_id, snap)}


@app.get("/api/messages/{message_id}/mood-face", responses=problem.MACHINE)
async def get_message_mood_face(request: Request, message_id: str):
    """The face this ONE reply wears for its mood — see _prepare_persist.

    A message earns a `metadata.mood` at persist time, only when its bot
    already has an operator-dropped face for that mood (avatar_pool.
    has_mood_face); this route resolves the actual picture, hashed on the
    message id so the same message always shows the same face (a reload, a
    second device, a retry all agree). It is a REUSABLE pool — unlike the
    thread-avatar snapshot above, drawing one never moves or deletes it, and
    this route never writes to the thread's own avatar_snapshot; the thread
    keeps the face it was born under regardless of any reply's mood.

    Gated exactly like GET /api/threads/{id}/avatar: the caller's own thread, with a
    character it may use (_thread_access).
    """
    msg, _thread = await _require_message(request, message_id, write=False)
    mood = (msg.metadata or {}).get("mood") if isinstance(msg.metadata, dict) else None
    if not mood:
        raise HTTPException(404, "This message has no mood")
    bot_id = await _bot_of_thread(msg.thread_id)
    try:
        path = avatar_pool.mood_face_path(bot_id, mood, message_id) if bot_id else None
    except avatar_pool.PoolError as e:
        # Same guard every other avatar_pool-backed route uses — a malformed
        # bot_id should not be possible for a thread's own bot, but this
        # keeps a future caller from turning that assumption into a 500.
        _raise_for_pool_error(e)
    if not path:
        raise HTTPException(404, "No face on file for this mood")
    # Not content-addressed (an operator can add/remove files in the folder at
    # any time), so no long-lived immutable cache — but the client-side flash
    # is a one-shot 30s fetch either way, so a short cache buys nothing real.
    return FileResponse(path, headers={"Cache-Control": "no-cache"})


@app.get("/api/threads/{thread_id}/messages", responses=problem.MACHINE)
async def get_messages(request: Request, thread_id: str,
                       limit: int = Query(100, ge=1, le=500),
                       before_id: str | None = Query(None, max_length=200),
                       before: str | None = Query(None, max_length=200),
                       since: str | None = Query(None, max_length=40),
                       until: str | None = Query(None, max_length=40)):
    """The newest ``limit`` messages (default 100), oldest first; ``before`` (or the 3.x name
    ``before_id``: a message id of this thread) pages further back, ``has_more`` says whether
    there is more. A keyset read on ``(created_at, rowid)`` - the same cost on page 1 and 500.

    ``since`` / ``until`` bound the window by ``created_at`` (both INCLUSIVE; a
    plain date is a local calendar day). They exist so "this week" is a
    question the server can answer: the newest-100 read drops the early week,
    which is exactly when the thing that needed a human was posted. ``total``
    is how many messages the window holds, so a reader can check that it read
    all of them."""
    thread = await _require_thread(request, thread_id)
    thread_id = thread.id
    since_iso = _read_bound(since, end=False)
    until_iso = _read_bound(until, end=True)
    msgs, has_more = await db.list_messages(thread_id, limit=limit,
                                            before_id=before or before_id,
                                            since=since_iso, until=until_iso)
    out = [m.model_dump() for m in msgs]
    total = await db.count_thread_messages(thread_id, since=since_iso, until=until_iso)
    # A page opened (or reconnected) while a reply is being written: the frames that bring it
    # to where the reply is now.
    live = [] if before or before_id else extensions.open_streams(thread_id)
    return {
        "thread_id": thread_id,
        "messages": out,
        "has_more": has_more,
        "total": total,
        **({"streams": live} if live else {}),
    }


#: prefs keys PATCH /api/threads/{id} accepts. Anything else 400s rather than
#: being silently ignored — a typo'd key would otherwise look like it saved.
_THREAD_PREF_KEYS = frozenset({"model", "thinking"})
#: Shape of a prefs value: a model id (`provider/name:tag`, `a.b@c`) or a
#: thinking level. Bounded, and never option-shaped.
_THREAD_PREF_VALUE_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}")


@app.patch("/api/threads/{thread_id}", responses=problem.MACHINE)
async def patch_thread(request: Request, thread_id: str, payload: dict = Body(...)):
    thread_id = await _canonical_thread_id(thread_id)
    await _thread_access(request, thread_id)
    if not await db.get_thread(thread_id):
        raise HTTPException(404, "Thread not found")
    # Every field is gated and validated BEFORE any is written, so a request
    # that is refused for one field does not half-apply (a machine caller's
    # {"title": …, "prefs": …} used to get a 403 with the rename kept).
    title: str | None = None
    if "title" in payload:
        title = (payload.get("title") or "").strip()
        if not title:
            raise HTTPException(400, "title required")
    archived: bool | None = None
    if "archived" in payload:
        # Archive / "Move back" from the Archived view. The thread is the caller's own
        # (_thread_access above: 404 for anyone else's), and the same permission as the
        # DELETE that archives it.
        if not isinstance(payload["archived"], bool):
            raise HTTPException(400, "archived must be true or false")
        archived = payload["archived"]
    prefs_patch: dict | None = None
    if "prefs" in payload:
        # Operator configuration, not thread housekeeping — see
        # _require_operator_session. This route is on the machine-inbound
        # surface (an agent may rename or pin its own thread), but a model
        # override chooses what LLM answers, so it stays behind a real PIN
        # session even though title/pinned do not.
        _require_operator_session(request)
        prefs_patch = payload.get("prefs")
        if not isinstance(prefs_patch, dict):
            raise HTTPException(400, "prefs must be an object")
        unknown = set(prefs_patch) - _THREAD_PREF_KEYS
        if unknown:
            raise HTTPException(
                400, f"unknown prefs key(s): {', '.join(sorted(unknown))}")
        for key, value in prefs_patch.items():
            # A null value REMOVES the key (db.update_thread_prefs's merge
            # rule) — that is how "back to the bot's default" is said, so
            # None is valid input, not a missing one.
            if value is None:
                continue
            if not isinstance(value, str):
                raise HTTPException(400, f"prefs.{key} must be a string or null")
            # The value becomes a CLI argument (`--model X` / `--thinking X`)
            # on the CLI transport. Fixed argv means no shell, but a value
            # starting with "-" reads as an option, and there is no reason
            # for a model id or a thinking level to be a 50 KB string.
            if not _THREAD_PREF_VALUE_RE.fullmatch(value):
                raise HTTPException(
                    400, f"prefs.{key} must be a short identifier "
                         "(letters, digits, . _ : / @ -; not starting with -)")
        # An advisor answers only with its own provider chain: a model that
        # is not in it would be stored, shown on the chip, and never used.
        want = prefs_patch.get("model")
        if want is not None:
            thread = await db.get_thread(thread_id)
            tbot = config.get_bot(thread.bot_id) if thread else None
            if tbot is not None and tbot.advisor:
                allowed = {m["id"] for m in _advisor_chain_models(tbot)}
                if want not in allowed:
                    raise HTTPException(
                        400, "prefs.model must be one of this advisor's models: "
                             f"{', '.join(sorted(allowed)) or '(none configured)'}")
    kind: str | None = None
    if "kind" in payload:
        # Either direction is the machine's alone: a person could otherwise move a
        # program's notices into the chat list or tuck a conversation away.
        if not getattr(policy.of(request).principal, "is_machine", False):
            return api_common.problem(
                403, "thread_kind_machine_only",
                "Only a program using the API key can change a thread's kind.")
        raw_kind = payload.get("kind")
        if raw_kind not in database.THREAD_KINDS:
            raise HTTPException(400, "kind must be 'chat' or 'system'")
        kind = raw_kind
    if title is not None:
        await db.rename_thread(thread_id, title[:120])
    if "pinned" in payload:
        await db.pin_thread(thread_id, bool(payload["pinned"]))
    if archived is not None:
        await db.set_archived(thread_id, archived)
    if prefs_patch is not None:
        await db.update_thread_prefs(thread_id, prefs_patch)
    if kind is not None:
        await db.set_thread_kind(thread_id, kind)
    await _broadcast_thread_update(thread_id)
    return {"ok": True}


@app.post("/api/threads/{thread_id}/read", responses=problem.MACHINE)
async def mark_read(request: Request, thread_id: str):
    """Mark a thread read (clears its unread indicator on every device).

    ``use_chat``, not ``manage_history``: this is the *view* half writing down that the
    view happened, on a thread the caller owns (_thread_access). Nothing is created,
    renamed, deleted or sent.
    """
    thread_id = await _canonical_thread_id(thread_id)
    await _thread_access(request, thread_id)
    if not await db.get_thread(thread_id):
        raise HTTPException(404, "Thread not found")
    await db.mark_thread_read(thread_id)
    await _broadcast_thread_update(thread_id)
    return {"ok": True}


async def _mark_reply_stopped(thread_id: str, bot_id: str, row_id: str) -> None:
    """The kept part of a reply the composer's Stop cut short reads as stopped, not as
    "Cut off in voice chat": the cancel rule stamps ``voice_heard`` (it is shared with
    the voice add-on's barge-in), so that stamp is swapped for ``stopped: true``."""
    with contextlib.suppress(Exception):
        msg = await db.get_message(row_id)
        if msg is None:
            return
        meta = dict(msg.metadata or {})
        meta.pop("voice_heard", None)
        meta["stopped"] = True
        await db.update_message_metadata(row_id, meta)
        fresh = await db.get_message(row_id)
        await manager.broadcast({"type": "message_update", "thread_id": thread_id,
                                 "bot_id": bot_id, "message_id": row_id,
                                 "message": fresh.model_dump()})


async def _abort_thread_turn(thread_id: str) -> dict:
    """Stop the run this thread is waiting on. Full-access callers only.

    Resolves the run by the same key everything else uses — the session key is
    built from the thread, and the in-flight registry is keyed by the runId the
    gateway adopted from our idempotency key. A run we cannot name is still
    abortable by session; the gateway resolves the active one.
    """
    thread = await db.get_thread(thread_id)
    if thread is None:
        raise HTTPException(404, "Thread not found")
    bot = config.get_bot(thread.bot_id)
    if bot is not None and (bot.api or bot.advisor):
        # A direct (API or advisor) bot's turn runs in this process, not on the
        # gateway: Stop cancels the task holding the thread, and the text already
        # shown is kept as the reply (the backends' cancel rule, as for a voice
        # barge-in). Before this the composer's Stop went to the gateway and the
        # reply carried on.
        holder = _turn_holder.get(thread_id)
        if holder is not None and not holder.done():
            row_id = await llm_api.cancel_direct_turn(holder, thread_id, keep_partial=True)
            if row_id:
                await _mark_reply_stopped(thread_id, thread.bot_id, row_id)
        return {"ok": True, "thread_id": thread_id, "run_id": None}
    if agents_service.unified_dispatch_enabled():
        with contextlib.suppress(Exception):
            if await agents_service.get_manager().abort_chat(thread_id):
                return {"ok": True, "thread_id": thread_id, "run_id": None}
    client = _gateway_client
    if client is None or not client.connected.is_set():
        raise HTTPException(503, "The agents' server (OpenClaw) isn't running. Try again later.")
    # The OpenClaw seat, not the DisPatch identity: a bot with `agent:` (e.g.
    # an app's bot routed to another agent) runs its turns under the agent's session key.
    agent_id = bot.agent_id if bot is not None else thread.bot_id
    session_key = openclaw.session_key_for(agent_id, thread_id)
    run_id = next((r.run_id for r in _inflight_runs.values()
                   if r.thread_id == thread_id), None)
    try:
        await client.abort_run(session_key, run_id)
    except Exception as e:
        log.warning("abort failed for %s: %s", thread_id, e)
        raise HTTPException(502, "The gateway would not stop that turn")
    log.info("aborted turn on %s (run %s)", thread_id, run_id or "unnamed")
    return {"ok": True, "thread_id": thread_id, "run_id": run_id}


@app.post("/api/threads/{thread_id}/abort", responses=problem.MACHINE)
async def abort_turn(request: Request, thread_id: str):
    """Stop a turn in flight: ``manage_history`` (the route's permission), on the
    caller's own thread."""
    _require_full_access(request)
    thread = await _require_thread(request, thread_id, write=True)
    return await _abort_thread_turn(thread.id)


@app.get("/api/unread", responses=problem.MACHINE)
async def unread_summary(request: Request):
    """Threads with unread bot messages, across all bots (for sidebar dots)."""
    # 4.0: the caller's OWN chats only (the sidebar dots of nobody else's conversations).
    unread = await db.unread_summary(principal=policy.of(request).principal)
    # Per-profile visibility: a thread id of a character made for someone else is not listed.
    pr = policy.of(request).principal
    unread = [u for u in unread if characters.may_use_id(u.get("bot_id"), pr)]
    return {"unread": unread}


@app.delete("/api/messages/{message_id}", responses=problem.MACHINE)
async def delete_message_endpoint(request: Request, message_id: str):
    msg, _thread = await _require_message(request, message_id)
    thread = await db.get_thread(msg.thread_id)
    if thread and thread.status == "thinking":
        raise HTTPException(409, "Cannot delete messages while a reply is in progress")
    bot_id = await _bot_of_thread(msg.thread_id)   # resolve BEFORE deleting
    # An image-job row cascades away with its placeholder, so after this the
    # render has nothing left to rewrite — read the open ones BEFORE deleting
    # and tell the rig to stop.
    orphaned = await db.open_image_jobs_for_message(message_id)
    await db.delete_message(message_id)
    await _cancel_open_image_jobs(orphaned, "placeholder deleted")
    await manager.broadcast({
        "type": "message_deleted",
        "thread_id": msg.thread_id,
        "bot_id": bot_id,
        "message_id": message_id,
    })
    await _broadcast_thread_update(msg.thread_id)
    return {"ok": True}


# --------------------------------------------------------------------------- #
# Editing a message
#
# A transcript that can be rewritten in place and shows no sign of it is a
# transcript that lies, so the FIRST edit keeps the original text under
# `metadata.original` and every edit stamps `edited_at` and bumps `edit_count`.
# The bubble renders an "edited" marker off those.
#
# `hidden` is a metadata flag rather than a column because it is a CONTEXT
# rule, not a display one: llm_api.build_history skips a hidden row exactly the
# way it skips a sub row, so the message stays visible in the chat and stops
# being sent to the model.
# --------------------------------------------------------------------------- #


async def _apply_message_edit(msg: MessageOut, *, content: str | None = None,
                              hidden: bool | None = None) -> MessageOut:
    """Rewrite a stored message, and record that it was rewritten."""
    meta = dict(msg.metadata or {})
    patch: dict = {}
    if content is not None and content != msg.content:
        # Once. A second edit must not overwrite the ORIGINAL with the first
        # edit's text — then "show original" would show a draft nobody wrote.
        if not meta.get("original"):
            patch["original"] = msg.content
        patch["edited_at"] = now_iso()
        patch["edit_count"] = int(meta.get("edit_count") or 0) + 1
        await db.update_message_content(msg.id, content)
    if hidden is not None:
        # None REMOVES the key (see merge_message_metadata): "not hidden" is
        # the ABSENCE of the flag, not a stored False, so an un-hidden row
        # reads identically to one that was never hidden.
        patch["hidden"] = True if hidden else None
    if not patch:
        return msg
    fresh = await db.merge_message_metadata(msg.id, patch)
    return fresh or msg


@app.patch("/api/messages/{message_id}", responses=problem.MACHINE)
async def edit_message_endpoint(request: Request, message_id: str,
                                payload: dict = Body(...)):
    """Rewrite a message's text, or take it out of the model's context.

    ``manage_history`` (the route's permission) on the caller's own thread, the same
    gate the sibling delete and checklist routes carry.
    """
    msg, _thread = await _require_message(request, message_id)
    thread = await db.get_thread(msg.thread_id)
    if thread and thread.status == "thinking":
        # Same rule as delete: the turn in flight is reading these rows.
        raise HTTPException(409, "Cannot edit messages while a reply is in progress")

    content = payload.get("content")
    hidden = payload.get("hidden")
    if content is None and hidden is None:
        raise HTTPException(400, "Nothing to change")
    if content is not None:
        if not isinstance(content, str):
            raise HTTPException(400, "content must be a string")
        content = content.strip()
        if not content:
            raise HTTPException(400, "content must not be empty")
        if len(content) > MESSAGE_MAX_CHARS:
            raise HTTPException(400, "content is too long")
    if hidden is not None and not isinstance(hidden, bool):
        raise HTTPException(400, "hidden must be a boolean")

    fresh = await _apply_message_edit(msg, content=content, hidden=hidden)
    await _broadcast_message_update(fresh, fresh.thread_id)
    await _broadcast_thread_update(fresh.thread_id)
    return fresh.model_dump()


# Checklist rows are authored indices (0-based) into the ```checklist table.
# `checked` is their CHECK ORDER — the first index in the list is the row that
# was completed first, so the array alone reconstructs both the checkbox state
# and the "completed rows grouped at the bottom" ordering after a reload.
# `(?:\s|$)` (not `\b`): the frontend treats only the fence whose FIRST
# whitespace-delimited token is exactly `checklist` as a checklist, so
# `checklist-title` (a different language) must not pass this gate either.
_CHECKLIST_FENCE_RE = re.compile(r"^[ \t]*(?:```|~~~)\s*checklist(?:\s|$)", re.MULTILINE)
_CHECKLIST_MAX_ROWS = 5000


@app.patch("/api/messages/{message_id}/checklist")
async def update_message_checklist(request: Request, message_id: str,
                                   payload: dict = Body(...)):
    """Persist a checklist message's checkbox state (and resulting row order).

    The frontend renders a ```checklist fenced table as an interactive widget;
    this is where its checked rows are stored, on the message itself, so the
    state survives a reload and reaches every other device via the broadcast
    below. ``manage_history`` (the route's permission) on the caller's own thread.
    """
    msg, _thread = await _require_message(request, message_id)
    if not _CHECKLIST_FENCE_RE.search(msg.content or ""):
        raise HTTPException(400, "Message is not a checklist")

    meta = dict(msg.metadata or {})
    stored = dict(meta.get("checklist") or {})
    # Which widget in the message. A message may carry more than one checklist
    # fence, and they must not share one index space -- checking row 0 of the
    # second list used to overwrite row 0 of the first. List 0 stays in
    # `checked` so anything already stored keeps working; the rest live under
    # `lists`.
    list_idx = payload.get("list", 0)
    if isinstance(list_idx, bool) or not isinstance(list_idx, int) or not 0 <= list_idx < 32:
        raise HTTPException(400, "list must be a small non-negative integer")
    lists = dict(stored.get("lists") or {})

    def _current(i: int) -> list[int]:
        return list(stored.get("checked") or []) if i == 0 else list(lists.get(str(i)) or [])

    if "index" in payload:
        # ROW OPERATION -- the server owns the merge.
        #
        # The client used to PATCH the whole array it had computed from its own
        # DOM, so two devices ticking different rows at the same time raced:
        # the second write was built from a snapshot taken before the first
        # landed, and silently discarded it. On a shared family list that is
        # data loss with no error and no indication. A row op cannot carry a
        # stale view of the other rows, because it does not mention them.
        index = payload.get("index")
        want = payload.get("checked")
        if isinstance(index, bool) or not isinstance(index, int):
            raise HTTPException(400, "index must be an integer")
        if not isinstance(want, bool):
            raise HTTPException(400, "checked must be a boolean for a row update")
        if index < 0 or index >= _CHECKLIST_MAX_ROWS:
            raise HTTPException(400, "index out of range")
        clean = [x for x in _current(list_idx) if x != index]
        if want:
            # Appended, not inserted: check ORDER is what pins completed rows
            # to the bottom in the order they were done.
            clean.append(index)
        clean = clean[-1000:]
    else:
        checked = payload.get("checked")
        if not isinstance(checked, list):
            raise HTTPException(400, "checked must be a list of row indices")
        # Bound the INPUT before iterating it. Validation alone did not: every
        # entry after the first duplicate is a dedup-skip, so the output cap
        # never trips and a 20M-element body is parsed into memory and walked
        # in full.
        if len(checked) > 5000:
            raise HTTPException(400, "too many entries")
        seen: set[int] = set()
        clean = []
        for v in checked:
            if isinstance(v, bool) or not isinstance(v, int):
                raise HTTPException(400, "checked entries must be integers")
            if v < 0 or v >= _CHECKLIST_MAX_ROWS:
                continue
            if v in seen:
                continue
            seen.add(v)
            clean.append(v)
            if len(clean) >= 1000:
                break

    if list_idx == 0:
        stored["checked"] = clean
    else:
        lists[str(list_idx)] = clean
    if lists:
        stored["lists"] = lists
    stored.setdefault("checked", [])
    meta["checklist"] = stored
    await db.update_message_metadata(message_id, meta)
    bot_id = await _bot_of_thread(msg.thread_id)   # lets the scoper attribute frames
    await manager.broadcast({
        "type": "checklist_update",
        "thread_id": msg.thread_id,
        "bot_id": bot_id,
        "message_id": message_id,
        "checklist": stored,
    })
    return {"ok": True, "message_id": message_id, "checklist": stored}


@app.post("/api/messages/{message_id}/feedback", responses=problem.MACHINE)
async def message_feedback(request: Request, message_id: str,
                           payload: MessageFeedbackIn):
    """Rate one of the bot's own replies: thumbs up/down, optional reason.

    FEATURE 28. `vote` and `reason` are closed Pydantic Literals
    (MessageFeedbackIn) — that is the entire security property. The vote it
    records is later quoted back into the agent's own prompt (_compose_agent_text /
    _pending_feedback_lines): nothing free-text ever reaches that quote,
    because nothing free-text is accepted here.

    The vote is stored `pending: true` and surfaces on the thread's NEXT turn
    as a fixed-template line, then marked delivered so it is never repeated.

    ``use_chat`` on the caller's own thread (_require_message -> _thread_access).
    """
    msg, _thread = await _require_message(request, message_id)
    if msg.role != "assistant" or bool((msg.metadata or {}).get("sub")):
        raise HTTPException(
            400, "Feedback only applies to one of the bot's own replies")
    note = {"vote": payload.vote, "reason": payload.reason,
            "at": now_iso(), "pending": True}
    updated = await db.merge_message_metadata(message_id, {"feedback": note})
    if updated is None:
        raise HTTPException(404, "Message not found")
    bot_id = await _bot_of_thread(msg.thread_id)   # lets the scoper attribute frames
    await manager.broadcast({
        "type": "message_feedback",
        "thread_id": msg.thread_id,
        "bot_id": bot_id,
        "message_id": message_id,
        "feedback": note,
    })
    return {"ok": True, "message_id": message_id, "feedback": note}


@app.delete("/api/threads/{thread_id}", responses=problem.MACHINE)
async def delete_thread(request: Request, thread_id: str, hard: bool = False):
    # Ownership caches the owner before the row goes, so the thread_deleted frame below can
    # still be attributed (and sent to the owner's other devices only).
    thread = await _require_thread(request, thread_id, write=True)
    thread_id = thread.id
    if hard:
        # Same reasoning as deleting one placeholder, one level up: the rows
        # go with the messages, so read them first and withdraw the renders
        # rather than leaving the rig working on pictures with nowhere to land.
        orphaned = await db.open_image_jobs_for_thread(thread_id)
        await db.delete_thread(thread_id)
        await _cancel_open_image_jobs(orphaned, "thread deleted")
        # The lock is deliberately NOT dropped. Thread ids are not all random:
        # a daily thread's id is derived from the bot and the date, so deleting
        # today's and letting it be recreated hands the new thread a FRESH lock
        # while a turn may still be running under the old one — two concurrent
        # turns on one session, which is the exact thing this lock exists to
        # prevent. Leaving the entry costs one lock object per thread ever
        # seen, which is already the growth pattern of this defaultdict.
        _stop_follower(thread_id)
        _thread_bot.pop(thread_id, None)
        _forget_thread_delivery(thread_id)
    else:
        await db.archive_thread(thread_id)
    await manager.broadcast(
        {"type": "thread_deleted", "thread_id": thread_id,
         "bot_id": thread.bot_id, "hard": hard}
    )
    return {"ok": True}


# --------------------------------------------------------------------------- #
# REST: media (upload + validated serving of agent images)
# --------------------------------------------------------------------------- #


async def _stream_upload(
    file: UploadFile,
    dest_dir: Path,
    stored_name: str,
    *,
    max_size: int,
    request: Request | None = None,
    quota: bool = False,
) -> int:
    """Stream an UploadFile to dest_dir/stored_name atomically and safely.

    - Writes to a temp `.part`, fsyncs, then os.replace()s into place, so a crash
      mid-write never leaves a torn blob under the final (listed) name.
    - Enforces the per-file `max_size` (413), the server-wide storage cap (507),
      and — when `quota` and the caller is a MACHINE — the 200 MB/day machine upload
      guard (429) using shared LIVE accounting with refund-on-failure (so concurrent
      machine uploads can't each spend the full budget). People have no daily limit.
    Returns bytes written; cleans up the partial and refunds quota on any error.
    """
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / stored_name
    part = dest.with_name(dest.name + ".part")

    # Server-wide storage headroom (checked once up front; a bounded concurrent
    # overshoot is acceptable for a coarse safety cap).
    remaining_total: int | None = None
    if FILES_TOTAL_MAX > 0:
        remaining_total = FILES_TOTAL_MAX - await db.total_file_bytes()
        if remaining_total <= 0:
            raise HTTPException(507, "Storage limit reached — free space or delete files")

    metered = bool(quota and request is not None and _machine_quota_left(request) is not None)
    if metered and _machine_quota_left(request) <= 0:
        raise HTTPException(429, "Daily machine upload limit reached — try again tomorrow")

    size = 0
    charged = 0
    published = False
    try:
        # Every blocking call below goes through a thread. The reads were
        # already awaited, but the WRITES were not, and this function accepts
        # files up to FILES_MAX (200MB): a slow or busy disk meant hundreds of
        # synchronous 1MB writes plus an fsync of the whole blob, all on the
        # event loop. While that ran, nothing else on this process moved — no
        # other request, no WebSocket frame, no agent reply. The fsync is the
        # worst of them, because it waits for the device and can take hundreds
        # of milliseconds on its own.
        #
        # Per-chunk to_thread costs a thread hop against a 1MB write, which is
        # the right trade; keeping the loop's shape matters more, because the
        # size ceiling and the machine byte guard are enforced INSIDE it and
        # must still be able to abort mid-file.
        with part.open("wb") as f:
            while chunk := await file.read(1 << 20):
                n = len(chunk)
                size += n
                if size > max_size:
                    raise HTTPException(413, f"File too large (max {max_size // (1024*1024)}MB)")
                if remaining_total is not None and size > remaining_total:
                    raise HTTPException(507, "Storage limit reached — free space or delete files")
                if metered:
                    _machine_quota_add(n)            # charge the SHARED live counter
                    charged += n
                    if _machine_over_quota():
                        raise HTTPException(429, "Daily machine upload limit reached — try again tomorrow")
                await asyncio.to_thread(f.write, chunk)

            def _sync_to_disk() -> None:
                f.flush()
                os.fsync(f.fileno())

            await asyncio.to_thread(_sync_to_disk)
        # Atomic publish of the completed blob. Also a filesystem call, and on
        # a loaded disk it is not free either.
        await asyncio.to_thread(os.replace, part, dest)
        published = True
    except OSError:
        raise HTTPException(507, "Disk write failed")
    finally:
        # `finally`, not two `except` clauses. The clauses named HTTPException
        # and OSError only — and the two exceptions this function ACTUALLY sees
        # most are neither: Starlette raises ClientDisconnect when a phone
        # walks out of range mid-upload, and a cancelled request raises
        # CancelledError. Both left the .part file on disk forever AND left the
        # machine's daily byte guard charged for an upload that never landed.
        if not published:
            if metered and charged:
                _machine_quota_add(-charged)         # refund the failed upload
            with contextlib.suppress(OSError):
                part.unlink(missing_ok=True)
    return size


@app.post("/api/upload", responses={**problem.MACHINE, **problem.TOO_LARGE})
async def upload_media(request: Request, file: UploadFile = File(...)):
    """Upload a file for chat sharing (``attach_files``; a machine: ``machine:upload``).

    Raster images and videos are stored inline for in-bubble rendering; every
    other file type (documents, archives, binaries — anything) is stored as a
    ``source='chat'`` file owned by the uploader and shared as a download link, so
    the composer "＋" accepts any file.
    """
    # Parameters dropped first: `image/svg+xml; charset=utf-8` must not slip past
    # the SVG exclusion by not being equal to the bare type.
    ctype = (file.content_type or "").split(";")[0].strip().lower()
    if ctype in ("", "application/octet-stream"):
        # curl & friends send octet-stream — fall back to the file extension.
        ctype = (mimetypes.guess_type(file.filename or "")[0] or "").lower()
    is_image = ctype.startswith("image/") and ctype != "image/svg+xml"
    is_video = ctype.startswith("video/")
    suffix = Path(file.filename or "").suffix.lower()
    # Anything that isn't a renderable image/video is treated as a downloadable
    # file (the old whitelist only let through specific document extensions).
    is_doc = not is_image and not is_video

    # Files → store via File Server (so they get DB records + download URLs).
    # A machine is metered by the daily byte guard (MACHINE_UPLOAD_QUOTA); people are not.
    if is_doc:
        orig = (Path(file.filename or "file").name or "file")[:255]
        doc_suffix = Path(orig).suffix.lower()[:16]
        stored = f"{uuid.uuid4().hex}{doc_suffix}"
        size = await _stream_upload(file, FILES_DIR, stored,
                                    max_size=UPLOAD_MAX_DOC, request=request, quota=True)
        mime = ctype or (mimetypes.guess_type(orig)[0] or "")
        rec = await db.add_file(orig, stored, size, mime,
                                owner_profile_id=ownership.for_request(request))
        return {"url": f"/api/files/{rec['id']}/download",
                "id": rec["id"], "name": rec["name"], "size": size,
                "kind": "document", "mime": mime}

    # Images / videos → existing behaviour.
    allowed = IMAGE_EXTS if is_image else VIDEO_EXTS
    cap = UPLOAD_MAX_IMAGE if is_image else UPLOAD_MAX_VIDEO
    if suffix not in allowed:
        guessed = mimetypes.guess_extension(ctype) or ""
        suffix = guessed if guessed in allowed else (".png" if is_image else ".mp4")
    name = f"{uuid.uuid4().hex}{suffix}"
    size = await _stream_upload(file, MEDIA_DIR, name,
                                max_size=cap, request=request, quota=True)
    return {"url": f"/media/{name}", "name": name, "size": size,
            "kind": "video" if is_video else "image"}


def _other_network_share(path: str, bases: Iterable[Path | str]) -> bool:
    """Is ``path`` spelled as a Windows network or device path (``\\\\server\\share``, any mix of
    slashes, ``\\\\?\\``) that is not where one of ``bases`` lives? Decided from the text alone:
    asking Windows about such a path, even whether it exists, makes this computer connect to
    the server it names and offer it the credentials of the account DisPatch runs as."""
    import ntpath

    def share(p: Path | str) -> str:
        drive = ntpath.splitdrive(ntpath.normpath(str(p)))[0].lower()
        return drive if drive.startswith("\\\\") else ""
    named = share(path)
    return bool(named) and named not in {share(b) for b in bases}


@app.get("/api/media")
async def serve_media(request: Request, path: str = Query(...)):
    """Serve a local image/video file, but only from allow-listed base directories.

    The media store is every signed-in role's (``use_chat``: the same files `/media/`
    serves). The agents' own media folders hold what agent bots produced, so they need
    ``dispatch_agents`` (Admins always)."""
    _require_full_access(request)      # second lock, see _require_full_access
    # One answer (404) for everything that is not served, whether it exists or not: a 403 for
    # an existing file outside the bases would tell any profile which host paths exist.
    bases = _allowed_media_bases()
    if not policy.of(request).can(Permission.DISPATCH_AGENTS):
        store = MEDIA_DIR.resolve()
        bases = [b for b in bases if b == store]

    def served(p: Path) -> bool:
        return p.suffix.lower() in MEDIA_EXTS and any(p == b or b in p.parents for b in bases)
    if _WINDOWS and _other_network_share(path, bases):
        raise HTTPException(404, "Not found")
    try:
        lexical = Path(path).resolve(strict=False)
    except (OSError, RuntimeError, ValueError):
        raise HTTPException(404, "Not found") from None
    if not served(lexical):
        raise HTTPException(404, "Not found")
    try:
        candidate = Path(path).resolve(strict=True)
    except (OSError, RuntimeError):
        gone = _expired_media_response(await _expired_media_name(path))
        if gone is not None:
            return gone
        raise HTTPException(404, "Not found") from None
    if not served(candidate) or not candidate.is_file():
        raise HTTPException(404, "Not found")
    return FileResponse(candidate)


# --------------------------------------------------------------------------- #
# REST: File Server (share any file between devices via browser)
# --------------------------------------------------------------------------- #

FILE_UPLOAD_MAX = 4 * 1024 * 1024 * 1024   # 4GB


def _safe_file_path(stored_name: str) -> Path | None:
    p = (FILES_DIR / stored_name).resolve()
    base = FILES_DIR.resolve()
    if base in p.parents and p.is_file():
        return p
    return None


@app.post("/api/files")
async def file_upload(request: Request, file: UploadFile = File(...)):
    """Upload any file type to the File Server (``files_upload``), owned by the uploader."""
    _require_full_access(request)      # second lock, see _require_full_access
    orig = (Path(file.filename or "file").name or "file")[:255]
    suffix = Path(orig).suffix.lower()[:16]
    stored = f"{uuid.uuid4().hex}{suffix}"
    size = await _stream_upload(file, FILES_DIR, stored, max_size=FILE_UPLOAD_MAX)
    mime = (file.content_type or "").lower() or (mimetypes.guess_type(orig)[0] or "")
    rec = await db.add_file(orig, stored, size, mime, source="fileserver",
                            owner_profile_id=ownership.for_request(request))
    return rec


@app.get("/api/files", responses=problem.MACHINE)
async def file_list(request: Request):
    """The caller's OWN files (``files_read``; 4.0 per owner). A machine lists the
    protected Admin's (its sphere), an open install everything."""
    _require_full_access(request)      # see _require_full_access: second lock
    owners = ownership.readable_owner_ids(policy.of(request).principal)
    return {"files": await db.list_files(owner_ids=owners)}


async def _file_access(request: Request, file_id: str, *, delete: bool = False) -> dict:
    """The file record, after the 4.0 File Server rules, or the refusal:

    * **ownership**: another profile's file is a 404 for everyone, Admins included (its
      existence is private) - ``ownership.may_see_thread`` semantics: a file with no owner is
      the protected Admin's, a machine's sphere is the protected Admin's;
    * **a File Server file** (``source='fileserver'``): listing, downloading and deleting it
      need ``files_read`` (Users and Admins; a Basic profile uploads only) - 403;
    * **a chat attachment** (``source='chat'``): its owner downloads it (it renders in their
      chat) with ``use_chat``; deleting it needs ``manage_history`` - 403."""
    pr = policy.of(request).principal
    rec = await db.get_file(file_id)
    if not rec:
        raise HTTPException(404, "File not found")
    owner = await db.file_owner(file_id)
    if not ownership.may_see_thread(pr, owner, write=True):
        raise HTTPException(404, "File not found")
    if (rec.get("source") or "chat") == "fileserver":
        need = Permission.FILES_READ
    else:
        need = Permission.MANAGE_HISTORY if delete else Permission.USE_CHAT
    if not pr.can(need):
        raise policy.denied(pr, need)
    return rec


@app.get("/api/files/{file_id}/download")
async def file_download(file_id: str, request: Request):
    rec = await _file_access(request, file_id)
    p = _safe_file_path(rec["stored_name"])
    if not p:
        raise HTTPException(404, "Blob missing")
    return FileResponse(p, filename=rec["name"], media_type="application/octet-stream")


@app.get("/api/files/{file_id}/raw")
async def file_raw(file_id: str, request: Request):
    """Inline serving for previews (images, videos, PDF and text documents)."""
    rec = await _file_access(request, file_id)
    # Bare type only (a stored `image/svg+xml; charset=…` is still SVG).
    mime = (rec.get("mime") or "").split(";")[0].strip().lower()
    p = _safe_file_path(rec["stored_name"])
    if not p:
        raise HTTPException(404, "Blob missing")
    if mime.startswith("image/") and mime != "image/svg+xml":
        return FileResponse(p, media_type=mime)
    if mime.startswith("video/"):
        return FileResponse(p, media_type=mime)
    if mime == "application/pdf":      # read in the viewer; nosniff keeps it a PDF
        # The name too: without it the reader titles and saves the file as "raw".
        return FileResponse(p, media_type="application/pdf", filename=rec["name"],
                            content_disposition_type="inline")
    if mime.startswith("text/") or mime in _TEXT_MIMES:
        return FileResponse(p, media_type="text/plain; charset=utf-8")
    raise HTTPException(403, "Preview not available for this type")


@app.delete("/api/files/{file_id}")
async def file_delete(file_id: str, request: Request):
    _require_full_access(request)
    await _file_access(request, file_id, delete=True)
    rec = await db.delete_file(file_id)
    if not rec:
        raise HTTPException(404, "File not found")
    p = _safe_file_path(rec["stored_name"])
    if p:
        p.unlink(missing_ok=True)
    return {"ok": True}


@app.post("/api/files/wipe")
async def file_wipe(request: Request, payload: dict = Body(...)):
    """Delete every one of the CALLER'S OWN File Server files uploaded at or before
    `before` (ISO timestamp; ``files_read``, 4.0 per owner).

    Powers the per-day "delete this and previous files" buttons of the caller's own list:
    nobody's files but the caller's are touched, Admins included.
    """
    _require_full_access(request)
    cutoff = payload.get("before")
    if not isinstance(cutoff, str) or not cutoff:
        raise HTTPException(400, "before (ISO timestamp) required")
    # Validate as a real timestamp: the comparison downstream is lexicographic
    # against ISO strings, so an unvalidated "9" sorts after every stored row
    # and silently wipes the whole File Server.
    try:
        datetime.fromisoformat(cutoff.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(400, "before must be an ISO-8601 timestamp")
    removed = await db.delete_files_before(
        cutoff, owner_ids=ownership.readable_owner_ids(policy.of(request).principal))
    for rec in removed:
        p = _safe_file_path(rec["stored_name"])
        if p:
            p.unlink(missing_ok=True)
    return {"ok": True, "deleted": len(removed)}


# --------------------------------------------------------------------------- #
# REST: OpenClaw inbound API (proactive messages + daily threads)
# --------------------------------------------------------------------------- #


# --------------------------------------------------------------------------- #
# REST: Reaction images (ephemeral overlay pack)
# --------------------------------------------------------------------------- #


def _reaction_rel_names(r) -> list[str]:
    """Where a reaction's image lives, as a data-folder-relative name (``reactions/spent/
    <mood>/<file>``, ``reactions/moods-<bot>/<mood>/<file>``): the key the image-retention rule
    writes to ``media_expired``. Empty when the stored reference is not a valid one."""
    try:
        rel = reactions._check_file(r.file)
    except Exception:
        return []
    parts = rel.split("/")
    try:
        if parts[0].startswith(reactions._MOODS_PREFIX):
            base = Path(config.DATA_DIR) / "reactions" / parts[0]
        else:
            base = reactions._root_dir(parts[0])
        full = (base / "/".join(parts[1:])).resolve()
        return [full.relative_to(Path(config.DATA_DIR).resolve()).as_posix()]
    except Exception:
        return []


async def _expired_snapshot_response(snapshot_id: str) -> Response | None:
    """410 for a thread-avatar snapshot the retention rule retired (``avatar-snapshots/<id>``)."""
    if not snapshot_id or "/" in snapshot_id or ".." in snapshot_id:
        return None
    return _expired_media_response(await db.media_expired_name([f"avatar-snapshots/{snapshot_id}"]))


def _raise_for_reaction_error(e: reactions.ReactionError) -> None:
    raise HTTPException(e.status, e.message)


@app.get("/api/reactions", responses=problem.MACHINE)
async def reactions_list(request: Request):
    """The pack as this client is allowed to see it: the whole pack for every role
    (4.0), the management affordances and the pool's detail only with ``manage_characters``.

    Session-exempt for machines (see _INBOUND_REACTION) so `dispatch-react --list` and
    on-box agents get the TRUE pack + pool + reaction_bots."""
    pol = policy.of(request)
    manager_view = pol.machine or pol.can(Permission.MANAGE_CHARACTERS)
    pack = reactions.load()
    pr = pol.principal
    # 4.2: the pool half lists only the shelves of the bots this caller may see; a machine is
    # the protected Admin's sphere (characters.may_use's machine rule).
    items = reactions.list_for(allow_bot=lambda bid: _pool_bot_visible(bid, pr))
    return {
        "reactions": items,
        "settings": pack.settings.to_dict(),
        "categories": sorted({r["category"] for r in items}),
        # Curation (upload / edit / delete) needs a person holding manage_characters - a
        # machine reading this list could NOT curate, so it is not told it can.
        "can_manage": (not pol.machine) and pol.can(Permission.MANAGE_CHARACTERS),
        "can_generate": manager_view and bool(pool_pictures.ready(
            pool_pictures.resolve_source("", tool_ready=reactions.image_cli_available()) or "auto",
            tool_ready=reactions.image_cli_available())[0]),
        # Management detail (prompts, rig errors, batch size) is the manager's; everyone
        # else only needs to know whether a draw is currently possible.
        "pool": (reactions.pool_status() if manager_view
                 else {"remaining": reactions.pool_status()["remaining"]}),
        # Which bots may fire reactions — drives the picker's "off for this bot"
        # notice, and mirrors the server-side gate in fire_reaction(). Only the
        # characters this caller may use (characters.may_use).
        "reaction_bots": [b.id for b in config.load_bots() if b.reactions
                          and characters.may_use(b, pr)],
    }


def _require_pool_bot(request: Request, bot_id: str | None) -> None:
    """404 for the pool of a character the caller may not see (S2b): a pool, its prompt bank
    and its refill belong to the bot's owner, whichever Admin holds ``manage_characters``.
    A machine is the protected Admin's sphere and is not narrowed here."""
    pol = policy.of(request)
    if pol.machine:
        return
    try:
        bid = reactions.resolve_bot_id(bot_id)
    except Exception:
        return                                   # the route's own validation answers
    if not _pool_bot_visible(bid, pol.principal):
        raise HTTPException(404, "Unknown bot")


def _require_avatar_bot(request: Request, bot_id: str) -> None:
    """The reaction pools' rule for an avatar set (S2b): 404 for the set of a character the
    caller may not see. A machine is the protected Admin's sphere and is not narrowed here."""
    pol = policy.of(request)
    if not pol.machine and not _pool_bot_visible(bot_id, pol.principal):
        raise HTTPException(404, "Unknown bot")


def _require_pool_source(request: Request, source: str) -> None:
    """A person (or machine) choosing or filling a set with a picture service must be allowed
    to use that service themselves (``image_access``; machines never are). The tool and
    "nothing" need nothing."""
    if source in ("", pool_pictures.TOOL):
        return
    if not pool_pictures.caller_allowed(source, policy.of(request).principal):
        raise api_common.fail(403, "pool_source_refused",
                              "This picture service cannot be used for this set: your profile "
                              "may not use it.")


def _source_in(values: dict, tool_ready: bool) -> str | None:
    """The resolved source a pool PUT asks for, or None when it does not name ``source``.
    A source that is not one of pool_pictures.SOURCES is the pool code's 400."""
    if not isinstance(values, dict) or "source" not in values:
        return None
    try:
        wanted = pool_pictures.check_source(values.get("source"))
    except ValueError:
        return None
    return pool_pictures.resolve_source(wanted, tool_ready=tool_ready)


def _confirm_of(query: str, payload) -> str:
    """The source id a refill call confirmed (query or body); "" when none was named."""
    got = (query or "").strip().lower()
    if payload is not None and payload.confirm_paid:
        got = payload.confirm_paid
    return got


async def _refill_gate(request: Request, source: str, bot_id: str, *, confirm_paid: str,
                       to_fill: int, tool_ready: bool):
    """The checks every manual refill makes before anything is generated. Returns None to go
    on, or the 409 ``paid_confirm_needed`` answer. Raises for the rest.

    A source that may bill (pool_pictures.needs_confirm) goes on only when ``confirm_paid``
    names that same source; otherwise the 409 states the source, the count and the estimate
    (``null`` when the source cannot be priced) for the person to confirm."""
    if source in ("", pool_pictures.TOOL):
        if not tool_ready:
            raise HTTPException(503, "Image CLI not available on this box")
        return None
    ok, why = pool_pictures.ready(source)
    if not ok:
        raise api_common.fail(503, "pool_source_not_ready", why)
    _require_pool_source(request, source)
    payer = pool_pictures.payer_for(bot_id)
    ok, why = pool_pictures.payer_allowed(source, payer)
    if not ok:
        raise api_common.fail(403, "pool_source_refused", why)
    why = await asyncio.to_thread(pool_pictures.limit_reached, source, payer)
    if why:
        raise api_common.fail(429, "pool_spend_limit", why)
    if pool_pictures.needs_confirm(source) and confirm_paid != source:
        return api_common.problem(
            409, "paid_confirm_needed",
            "Filling this set uses a service that may bill per picture. Confirm the service, "
            "the number of pictures and the estimated cost first.",
            source=source, to_fill=to_fill, estimate=pool_pictures.estimate(source, to_fill),
            may_bill=True)
    return None


@app.get("/api/reactions/pool")
async def reaction_pool_status(request: Request, bot_id: str = Query("")):
    """One bot's pool. Omitting `bot_id` reports the DEFAULT reaction bot's —
    the status object names the bot it describes, so a caller that omitted it
    still knows what it got."""
    _require_pool_bot(request, bot_id)
    return {"pool": reactions.pool_status(bot_id)}


@app.put("/api/reactions/pool")
async def reaction_pool_config(request: Request, payload: ReactionSettingsIn):
    try:
        bot_id = payload.target_bot()
    except ValueError as e:
        raise HTTPException(400, str(e))
    _require_pool_bot(request, bot_id)
    wanted = _source_in(payload.values, reactions.image_cli_available())
    if wanted is not None:
        _require_pool_source(request, wanted)
    try:
        cfg = reactions.pool_update_config(payload.values, bot_id)
    except reactions.ReactionError as e:
        _raise_for_reaction_error(e)
    except (TypeError, ValueError):
        raise HTTPException(400, "Invalid pool settings")
    _nudge_reaction_pool()
    return {"pool": {**cfg.public(), **reactions.pool_status(bot_id)}}


@app.get("/api/reactions/prompts")
async def reaction_prompts_get(request: Request, bot_id: str = Query("")):
    """The prompt bank — what the pool generates. This is the file to edit to
    change how reaction images look; see the dispatch-reactions skill.

    Per bot: `bot_id` selects whose bank, and only the default reaction bot has
    one materialised for it — a companion's comes back empty until it is
    written (PUT with the same `bot_id`)."""
    _require_pool_bot(request, bot_id)
    return {"prompts": reactions.bank_load(bot_id),
            "on_hand": reactions.pool_categories(bot_id),
            "path": str(reactions.bank_path(bot_id)),
            "bot_id": reactions.resolve_bot_id(bot_id),
            # The starter bank (the shipped moods with the default base and suffix): what
            # "Start from the examples" fills a companion's empty bank with.
            "defaults": reactions._default_bank()}


@app.put("/api/reactions/prompts")
async def reaction_prompts_put(request: Request, payload: dict = Body(...)):
    """Replace the prompt bank. Takes the same shape GET returns (either the
    whole body or a bare `prompts` object). Applies to the NEXT refill —
    existing images are left alone."""
    body = payload.get("prompts") if isinstance(payload.get("prompts"), dict) else payload
    bot_id = str(payload.get("bot_id") or "")
    _require_pool_bot(request, bot_id)
    try:
        bank = reactions.bank_save(body, bot_id=bot_id)
    except reactions.ReactionError as e:
        _raise_for_reaction_error(e)
    except (TypeError, ValueError, AttributeError):
        raise HTTPException(400, "Malformed prompt bank")
    return {"prompts": bank, "categories": list(bank["categories"]),
            "bot_id": reactions.require_bot_id(bot_id)}


@app.post("/api/reactions/pool/refill")
async def reaction_pool_refill(request: Request, replace: bool = Query(False),
                               bot_id: str = Query(""),
                               confirm_paid: str = Query("", max_length=20),
                               payload: PoolRefillIn | None = Body(None)):
    """Kick a refill now, or (`replace=true`) discard what's on hand and rebuild.

    At per-mood scale a fill can run for many minutes, so the work happens in a
    background task (the pool lock keeps it from racing the nightly cycle) and
    the response returns immediately; `reaction_pool` broadcasts tick the
    manager panel as images land.

    A source that may bill per picture fills only when `confirm_paid` (query or body) names
    that same source; otherwise the answer is 409 `paid_confirm_needed` with
    `{source, to_fill, estimate, may_bill}` and nothing is made.
    """
    confirm_paid = _confirm_of(confirm_paid, payload)
    if payload is not None:
        replace = bool(payload.replace) if payload.replace is not None else replace
        bot_id = payload.bot_id or bot_id
    _require_pool_bot(request, bot_id)
    tool_ok = reactions.image_cli_available()
    try:
        source = reactions.pool_source(bot_id)
    except Exception:                            # a malformed id: the 404 below answers it
        source = ""
    if source in ("", pool_pictures.TOOL) and not tool_ok:
        raise HTTPException(503, "Image CLI not available on this box")
    # A named-but-unknown bot must 404 rather than quietly refill (or REPLACE,
    # which discards stock) the default bot's pool.
    try:
        bot_id = reactions.require_bot_id(bot_id)
    except reactions.ReactionError as e:
        _raise_for_reaction_error(e)
    source = reactions.pool_source(bot_id)
    if replace:
        cfg = reactions.pool_load(bot_id).config
        to_fill = sum(reactions.per_mood_for(cfg, c) for c in reactions.bank_categories(bot_id))
    else:
        to_fill = sum(reactions.pool_deficits(bot_id=bot_id).values())
    answer = await _refill_gate(request, source, bot_id, confirm_paid=confirm_paid,
                                to_fill=to_fill, tool_ready=tool_ok)
    if answer is not None:
        return answer

    async def _run() -> None:
        async with _pool_lock:
            if replace:
                await asyncio.to_thread(reactions.pool_replace_batch, bot_id,
                                        **({"confirm_paid": confirm_paid} if confirm_paid else {}))
                await _broadcast_pool_state()
            n = await _top_up_pool(max_rounds=64, bot_id=bot_id, confirm_paid=confirm_paid)
            if not reactions.pool_deficits(bot_id=bot_id):
                reactions.pool_mark_daily(bot_id)
            log.info("reaction pool: manual %s for %s generated %d",
                     "replace" if replace else "refill",
                     reactions.resolve_bot_id(bot_id), n)
        await _broadcast_pool_state()

    _track(asyncio.create_task(_run(), name="reaction-pool-manual-refill"))
    return {"started": True, "pool": reactions.pool_status(bot_id)}


# --- Avatar pools: one-shot face/full pairs for new threads ----------------- #


def _raise_for_pool_error(e: avatar_pool.PoolError) -> None:
    raise HTTPException(e.status, e.message)


@app.get("/api/avatar-pool")
async def avatar_pool_status(request: Request):
    """Every pool-enabled bot's shelf. Same machine surface as the reaction
    pool (the watchdog CLI reads this); a sessionless browser is refused."""
    pol = policy.of(request)
    pools = {}
    for bid in avatar_pool.enabled_bots():
        # The sets of the characters this caller may see (machines: every set).
        if not pol.machine and not _pool_bot_visible(bid, pol.principal):
            continue
        with contextlib.suppress(Exception):
            pools[bid] = avatar_pool.status(bid)
    return {"pools": pools}


@app.put("/api/avatar-pool/{bot_id}")
async def avatar_pool_config(request: Request, bot_id: str, payload: dict = Body(...)):
    _require_avatar_bot(request, bot_id)
    values = payload.get("values") if isinstance(payload.get("values"), dict) else payload
    if len(values) > 40:
        raise HTTPException(400, "Invalid pool settings")
    wanted = _source_in(values, reactions.image_cli_available())
    if wanted is not None:
        _require_pool_source(request, wanted)
    try:
        cfg = avatar_pool.update_config(values, bot_id)
    except avatar_pool.PoolError as e:
        _raise_for_pool_error(e)
    except (TypeError, ValueError):
        raise HTTPException(400, "Invalid pool settings")
    _nudge_reaction_pool()
    return {"pool": {**cfg.to_dict(), **avatar_pool.status(bot_id)}}


@app.get("/api/avatar-pool/{bot_id}/prompts")
async def avatar_pool_prompts_get(request: Request, bot_id: str):
    """The avatar prompt bank — what the nightly top-up generates. Like the
    reaction bank this is deliberately DATA an on-box agent may rewrite."""
    _require_avatar_bot(request, bot_id)
    try:
        return {"prompts": avatar_pool.bank_load(bot_id),
                "path": str(avatar_pool.bank_path(bot_id)),
                "bot_id": bot_id}
    except avatar_pool.PoolError as e:
        _raise_for_pool_error(e)


@app.put("/api/avatar-pool/{bot_id}/prompts")
async def avatar_pool_prompts_put(request: Request, bot_id: str, payload: dict = Body(...)):
    # Same check the refill route makes: a bank written for a bot with no
    # avatar pool is a file nothing will ever read, and the 200 makes a typo
    # look like it worked.
    _require_avatar_bot(request, bot_id)
    if bot_id not in avatar_pool.enabled_bots():
        raise HTTPException(404, "No avatar pool for that bot")
    body = payload.get("prompts") if isinstance(payload.get("prompts"), dict) else payload
    try:
        bank = avatar_pool.bank_save(body, bot_id)
    except avatar_pool.PoolError as e:
        _raise_for_pool_error(e)
    except (TypeError, ValueError, AttributeError):
        raise HTTPException(400, "Malformed prompt bank")
    return {"prompts": bank, "bot_id": bot_id}


@app.post("/api/avatar-pool/{bot_id}/refill")
async def avatar_pool_refill(request: Request, bot_id: str,
                             confirm_paid: str = Query("", max_length=20),
                             payload: PoolRefillIn | None = Body(None)):
    """Kick a refill now. A pair is two rig calls, so the work happens in a
    background task (under the shared pool lock) and the response returns
    immediately; `avatar_pool` broadcasts tick the panel as pairs land.

    A source that may bill per picture fills only when `confirm_paid` (query or body) names
    that same source; otherwise the answer is 409 `paid_confirm_needed` with
    `{source, to_fill, estimate, may_bill}` and nothing is made."""
    confirm_paid = _confirm_of(confirm_paid, payload)
    _require_avatar_bot(request, bot_id)
    tool_ok = reactions.image_cli_available()
    try:
        source = avatar_pool.pool_source(bot_id)
    except avatar_pool.PoolError:
        source = ""
    if source in ("", pool_pictures.TOOL) and not tool_ok:
        raise HTTPException(503, "Image CLI not available on this box")
    if bot_id not in avatar_pool.enabled_bots():
        raise HTTPException(404, "No avatar pool for that bot")
    answer = await _refill_gate(request, source, bot_id, confirm_paid=confirm_paid,
                                to_fill=avatar_pool.deficit(bot_id), tool_ready=tool_ok)
    if answer is not None:
        return answer

    async def _run() -> None:
        async with _pool_lock:
            n = await _top_up_avatar_pool(max_rounds=64, bot_id=bot_id,
                                          confirm_paid=confirm_paid)
            if not avatar_pool.deficit(bot_id):
                avatar_pool.mark_daily(bot_id)
            log.info("avatar pool: manual refill for %s generated %d", bot_id, n)
        await _broadcast_avatar_pool_state()

    _track(asyncio.create_task(_run(), name="avatar-pool-manual-refill"))
    return {"started": True, "pool": avatar_pool.status(bot_id)}


@app.post("/api/reactions/fire", responses={**problem.MACHINE, **problem.RATE_LIMITED})
async def reactions_fire(request: Request, payload: FireReactionIn):
    """Pop a reaction on every connected device.

    Reachable by OpenClaw over loopback and by a remote caller with the API
    key — the same inbound rules as /api/inject. Browsers have no fire
    control: reactions belong to the bots (the composer button was removed
    for good on 2026-08-01), so the only in-app caller left is the Reaction
    Manager's Test button, which fires as the enabled reaction bot. The route is
    machine-only (machine:reactions); a person is refused at the gate (agents_only).
    """
    # A bad thread id must refuse loudly. The trace persist downstream
    # swallows its own failures (a fire mustn't die halfway), so without this
    # check a typo'd thread returned ok:true while the trace silently
    # FK-failed — an agent's fire vanished with a success receipt (seen in
    # the journal 2026-08-01, documented operator confusion).
    # Case-insensitive for the same reason the write paths are: the gateway
    # hands agents lowercased ids, and a mistyped-case fire that 404s here
    # reads to a small model as "bad reaction id" — it then cycles reaction
    # names instead of fixing the thread. Resolve, then use the CANONICAL id
    # everywhere downstream so the trace row's FK matches the real thread.
    if payload.thread_id:
        canonical_fire_tid = await db.resolve_thread_id(payload.thread_id)
        if canonical_fire_tid is None:
            raise HTTPException(404, "Unknown thread")
        # 4.0: into a thread the caller may write (a machine: the Owner's).
        exists, towner = await db.thread_owner_lookup(canonical_fire_tid)
        if not exists or not ownership.may_see_thread(policy.of(request).principal, towner,
                                                      write=True):
            raise HTTPException(404, "Unknown thread")
        payload.thread_id = canonical_fire_tid

    # Every fire must claim agent kind. The claim is caller-supplied, so it
    # is not trusted on its own: fire_reaction authenticates it against the
    # roster and refuses unless it resolves to a reactions-enabled bot.
    kind = payload.actor_kind or ("agent" if payload.bot_id else "user")
    if kind != "agent":
        raise HTTPException(403, "Only agents may fire reactions")

    bot = config.resolve_bot(payload.bot_id) if payload.bot_id else None
    actor = (payload.actor or "").strip()[:60]
    if not actor and payload.bot_id:
        actor = bot.name if bot else payload.bot_id

    try:
        event = await fire_reaction(
            payload.reaction, actor=actor, actor_kind=kind,
            thread_id=payload.thread_id,
            bot_id=bot.id if bot else payload.bot_id,
            duration_ms=payload.duration_ms, caption=payload.caption,
            # A machine-only route (the gate refuses a person); who *sees* the
            # overlay is decided per connection by the WS frame scoper.
            trace=payload.trace,
        )
    except reactions.ReactionError as e:
        _raise_for_reaction_error(e)
    return {"ok": True, "event": event}


@app.post("/api/image-jobs", status_code=202,
          responses={**problem.MACHINE, **problem.RATE_LIMITED})
async def image_job_create(request: Request, payload: ImageJobIn):
    """Ask for a picture. Returns in milliseconds; the picture arrives later.

    ``use_images`` (a person) or ``machine:image_jobs``; an unknown thread refuses
    loudly rather than succeeding into nowhere, the caller must own the thread, and
    the bot must have the capability switched on.
    The one addition is that the bot has to be the thread's OWN bot — the
    placeholder is persisted as an assistant message and will be attributed to
    whoever owns the thread regardless, so accepting a mismatch would let one
    bot put a picture in another's conversation under that bot's name.
    """
    if not _image_jobs_configured():
        raise HTTPException(503, "Picture making isn't set up (Settings → AI & Connections → Image generation)")

    canonical = await db.resolve_thread_id(payload.thread_id)
    if canonical is None:
        raise HTTPException(404, "Unknown thread")
    # 4.0: a picture lands in the thread as a message - the caller must own it.
    exists, towner = await db.thread_owner_lookup(canonical)
    if not exists or not ownership.may_see_thread(policy.of(request).principal, towner, write=True):
        raise HTTPException(404, "Unknown thread")

    # An OMITTED priority is decided by who is calling, as the server knows it:
    # a signed-in person is waiting for the picture (1); an agent, script or
    # cron with the machine key made automated work somebody may be waiting for
    # (2), and says 3 itself when it is a batch. `ImageJobIn.priority`'s own
    # default (3) is the contract's rule for a caller nobody classified.
    # `model_fields_set` is what tells "the caller said 3" apart from
    # "the caller said nothing and pydantic filled in 3".
    priority = (payload.priority if "priority" in payload.model_fields_set
               else 2 if policy.of(request).principal.is_machine else 1)

    bot = config.resolve_bot(payload.bot_id)
    if bot is None:
        raise HTTPException(404, f"Unknown bot: {payload.bot_id}")
    thread_bot = await _bot_of_thread(canonical)
    if not thread_bot or thread_bot.lower() != bot.id.lower():
        raise HTTPException(403, "That thread belongs to another bot")
    if not bot.image_jobs:
        raise HTTPException(403, f"Image requests aren't enabled for {bot.name}")

    # Same coalesce rule the inline marker takes: a fast burst of explicit
    # requests replaces a still-QUEUED render of this bot's own rather than
    # piling placeholders up behind each other, and every slot freed that way
    # is handed straight back to the rate limiter below.
    freed = await _supersede_stale_pic_jobs(bot.id, canonical)
    for _ in range(freed):
        image_jobs.limiter.refund(bot.id.lower())

    try:
        # Same server-side identity injection the inline marker gets: a bot
        # configured with `image_identity_source` has its canonical prompt
        # prepended here too, so this explicit route cannot be used to bypass
        # it and post an off-model picture under that bot's name.
        full_prompt, display_caption = _compose_pic_prompt(
            bot, payload.prompt, payload.caption or "")
        workflow = payload.workflow or bot.image_workflow
        backend = _choose_image_backend(workflow)
        if not backend:
            raise HTTPException(503, "No image generator is set up for this bot")
        if backend == "api" and not await _thread_owner_may_generate(canonical, "standard"):
            raise HTTPException(403, IMAGE_NOT_ALLOWED)
        spec = image_jobs.ImageSpec(
            # A request that names no workflow gets the bot's own default, if
            # it has one — the same rule the inline marker path uses, since a
            # marker has no room to name one at all.
            prompt=full_prompt, backend=backend,
            workflow=workflow,
            ratio=payload.ratio or bot.image_ratio, width=payload.width,
            height=payload.height, negative=payload.negative or "",
            caption=display_caption, priority=priority)
    except (ValueError, image_jobs.ImageJobError) as e:
        raise HTTPException(422, str(e))

    err = image_jobs.limiter.check(bot.id.lower())
    if err:
        raise HTTPException(429, err)

    started = await _start_image_job(canonical, bot, spec)
    if started is None:
        raise HTTPException(500, "Could not start the image request")
    job_id, message_id = started
    return {"job_id": job_id, "message_id": message_id,
            "thread_id": canonical, "state": image_jobs.QUEUED}


@app.get("/api/image-jobs/{job_id}", responses=problem.MACHINE)
async def image_job_status(request: Request, job_id: str):
    """One job's state. Machine-facing, same gate as creating one (``use_images``)."""
    job = await db.get_image_job(job_id)
    if job is None:
        raise HTTPException(404, "Unknown image job")
    # 4.0: a job is part of its thread (its prompt is that conversation's) - owner only.
    exists, towner = await db.thread_owner_lookup(job["thread_id"])
    if not exists or not ownership.may_see_thread(policy.of(request).principal, towner, write=True):
        raise HTTPException(404, "Unknown image job")
    spec = _image_job_spec(job)
    # The callback token is deliberately absent: this route is readable by any
    # on-box agent, and handing one of them the credential that advances a job
    # would make the callback's own gate pointless.
    return {"job_id": job["id"], "state": job["state"],
            "message_id": job["message_id"], "thread_id": job["thread_id"],
            "bot_id": job["bot_id"], "prompt": spec.prompt,
            "workflow": spec.workflow, "priority": spec.priority,
            "media_url": job["media_url"], "seed": job.get("seed"),
            "progress": _image_job_progress(job),
            "error": job["error"], "created_at": job["created_at"],
            "updated_at": job["updated_at"]}


@app.post("/api/image-jobs/{job_id}/callback", responses=problem.MACHINE)
async def image_job_callback(request: Request, job_id: str):
    """The rig saying "this one is done". A poke, never content.

    The token travels in the `X-Image-Gateway-Token` header. An operator whose
    image server sends it under another name lists that name in
    `DISPATCH_IMAGE_CALLBACK_HEADERS` (comma-separated); it is read after the
    standard header and the first non-empty value wins.

    The BODY IS IGNORED. The rig posts what `get_job` would have returned, and
    trusting it would make a forged POST able to write a picture URL, an error
    string or a state into a family thread. Instead this advances the job
    through exactly the path the sweep uses, which re-polls the rig itself — so
    the worst a forged callback can do is cost one extra `get_job`.

    Its credential is the per-job token minted at submit time and given only to
    the image server. That is why this route is exempt from the api_token check
    the rest of the machine surface uses (see the auth middleware): the caller
    is a LAN peer, holding a capability scoped to one job, that expires with
    the job. Only the rig calls it: a browser-shaped request is refused before the
    token is looked at (a page holding a leaked token is not the rig).

    The sweep is unchanged and still runs on its own cadence. A callback only
    makes a terminal transition arrive sooner; a callback that never comes is
    the case the sweep has always covered.
    """
    if _browser_request(request):
        raise HTTPException(403, "Only the image server calls this")
    job = await db.get_image_job(job_id)
    if job is None:
        raise HTTPException(404, "Unknown image job")
    # The neutral header first, then any extra names the operator lists in
    # DISPATCH_IMAGE_CALLBACK_HEADERS; the first non-empty value wins.
    presented = ""
    for hname in ("x-image-gateway-token", *SETTINGS.image_callback_headers):
        presented = request.headers.get(hname) or ""
        if presented:
            break
    expected = job.get("callback_token") or ""
    # `compare_digest` on both halves, and an empty expected token can never
    # match: a job created before callbacks existed is not advanceable by
    # anyone who guesses "no token".
    if not expected or not secrets.compare_digest(presented, expected):
        raise HTTPException(403, "Invalid callback token")
    if job["state"] not in image_jobs.OPEN_STATES:
        # A late or duplicate delivery for a job that already ended. Not an
        # error — the rig retries, and this is what a retry after success
        # looks like.
        return {"ok": True, "state": job["state"]}
    await _advance_image_job(job)
    fresh = await db.get_image_job(job_id)
    if fresh and fresh["state"] in image_jobs.OPEN_STATES:
        # The sweep held the row: let it look again straight away rather than
        # at the next tick, so the poke still buys the reader its seconds.
        _wake_image_jobs()
    return {"ok": True, "state": (fresh or job)["state"]}


@app.get("/api/reactions/{rid}/image")
async def reaction_image(rid: str, request: Request):
    # Display resolver, not the fire resolver: a pool image is consumed BEFORE
    # the overlay is broadcast, so every client's fetch arrives after it has
    # moved to spent/. It must still serve for the grace window.
    r = reactions.get_for_display(rid)
    if r is None:
        raise HTTPException(404, "Not found")
    # A ready shelf image names its pool's bot; a fired (spent) one the bot that fired it
    # (4.3, recorded at the fire). A spent image fired before 4.3 names nobody and is served
    # as before (its id is random).
    owner_bot = reactions.pool_owner(r) or reactions.spent_owner(r)
    if owner_bot is not None and not policy.of(request).machine \
            and not _pool_bot_visible(owner_bot, policy.of(request).principal):
        raise HTTPException(404, "Not found")      # another profile's bot's picture
    try:
        path = reactions.image_path(r)
    except reactions.ReactionError as e:
        gone = _expired_media_response(await db.media_expired_name(_reaction_rel_names(r)))
        if gone is not None:
            return gone
        _raise_for_reaction_error(e)
    # Blobs are content-addressed by a uuid suffix, so a reaction's image URL
    # only changes when the reaction does — BUT hand-edited registries (e.g. a
    # replaced pack card keeping the same id) reuse the URL with new bytes, so
    # hard caching serves stale images for the max-age. Revalidate instead:
    # FileResponse supplies ETag/Last-Modified, so no-cache costs one cheap 304.
    return FileResponse(path, headers={"Cache-Control": "no-cache"})


@app.post("/api/reactions")
async def reaction_upload(
    request: Request,
    file: UploadFile = File(...),
    name: str = Form(""),
    aliases: str = Form(""),
    category: str = Form("general"),
    safe: bool = Form(False),
    duration_ms: int = Form(0),
):
    """Add an image to the pack. `aliases` is comma/space separated."""
    data = await file.read(reactions.UPLOAD_MAX + 1)
    if len(data) > reactions.UPLOAD_MAX:
        raise HTTPException(
            413, f"Image too large (max {reactions.UPLOAD_MAX // (1024 * 1024)}MB)")
    if not data:
        raise HTTPException(400, "Empty file")

    ctype = (file.content_type or "").lower()
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in reactions.IMAGE_EXTS:
        suffix = mimetypes.guess_extension(ctype) or ""
    if suffix == ".jpe":                      # mimetypes' unhelpful jpeg guess
        suffix = ".jpg"
    if suffix not in reactions.IMAGE_EXTS:
        raise HTTPException(415, "Reaction images must be PNG, JPEG, GIF, WebP or AVIF")

    # Decode-verify rather than trusting the extension: a mislabeled file that
    # isn't really an image has no business in the pack.
    try:
        from PIL import Image
        Image.open(io.BytesIO(data)).verify()
    except Exception:
        raise HTTPException(415, "That file isn't a readable image")

    alias_list = [a for a in re.split(r"[,\s]+", aliases or "") if a]
    try:
        r = reactions.add(name=name or Path(file.filename or "reaction").stem,
                          image_bytes=data, suffix=suffix, aliases=alias_list,
                          category=category, safe=safe,
                          duration_ms=duration_ms or None, source="upload")
    except reactions.ReactionError as e:
        _raise_for_reaction_error(e)
    return {"reaction": r.to_dict(settings=reactions.load().settings)}


@app.post("/api/reactions/generate")
async def reaction_generate(request: Request, payload: GenerateReactionIn):
    """Mint a new reaction image into the shared pack: the picture tool, or (``source``, or the
    household's choice) a picture service the caller may use, charged to (and limit-checked
    against) the caller's own profile: the person who pressed pays."""
    try:
        wanted = pool_pictures.check_source(payload.source)
    except ValueError as e:
        raise api_common.fail(400, "pool_settings_invalid", str(e)) from None
    _require_pool_source(request, pool_pictures.resolve_source(
        wanted, tool_ready=reactions.image_cli_available()))
    try:
        # Blocking subprocess with a multi-minute ceiling (cold model load) —
        # off the event loop, or every other client stalls behind it.
        r = await asyncio.to_thread(
            reactions.generate, payload.prompt,
            name=payload.name or "", style=payload.style or "",
            workflow=payload.workflow or "", safe=payload.safe, source=wanted,
            payer=pool_pictures.caller_profile(policy.of(request).principal),
        )
    except reactions.ReactionError as e:
        _raise_for_reaction_error(e)
    return {"reaction": r.to_dict(settings=reactions.load().settings)}


@app.patch("/api/reactions/{rid}")
async def reaction_patch(rid: str, request: Request, payload: ReactionPatchIn):
    try:
        r = reactions.update(rid, **payload.model_dump(exclude_unset=True))
    except reactions.ReactionError as e:
        _raise_for_reaction_error(e)
    return {"reaction": r.to_dict(settings=reactions.load().settings)}


@app.delete("/api/reactions/{rid}")
async def reaction_delete(rid: str, request: Request):
    try:
        reactions.remove(rid)
    except reactions.ReactionError as e:
        _raise_for_reaction_error(e)
    return {"ok": True}


@app.put("/api/reactions/settings")
async def reaction_settings(request: Request, payload: ReactionSettingsIn):
    try:
        st = reactions.update_settings(payload.values)
    except (reactions.ReactionError, TypeError, ValueError) as e:
        if isinstance(e, reactions.ReactionError):
            _raise_for_reaction_error(e)
        raise HTTPException(400, "Invalid settings")
    return {"settings": st.to_dict()}


@app.post("/api/reactions/reseed")
async def reaction_reseed(request: Request):
    """Re-render the built-in starter cards (uploads are left untouched)."""
    written = await asyncio.to_thread(reactions.seed_starter_pack, True)
    return {"ok": True, "written": written,
            "reactions": reactions.list_for()}


#: Metadata keys only the server may write. An `advisor_handoff` stamp is what
#: makes a message a Send-able card; an inbound caller that could set one
#: (with a REAL request id and its own body text) would forge a card that
#: approves somebody else's brief. Matched by prefix so a future advisor_* key
#: is covered by construction.
_SERVER_ONLY_META_PREFIXES = ("advisor_", "task_")
#: Exact keys only the server may write. `attention` is the server's own push
#: decision (a message that needs a person); a caller that could set it would
#: flag a quiet post as needing someone without the server saying so.
_SERVER_ONLY_META_KEYS = frozenset({"attention"})


def _inbound_metadata(meta: Any) -> dict:
    """Caller-supplied message metadata minus the server-only keys."""
    if not isinstance(meta, dict):
        return {}
    return {k: v for k, v in meta.items()
            if not (isinstance(k, str)
                    and (k.startswith(_SERVER_ONLY_META_PREFIXES)
                         or k in _SERVER_ONLY_META_KEYS))}


def _machine_target_bot(raw_id: str | None):
    """The bot a machine route (``/api/inject`` by ``bot_id``, ``/api/daily``) posts to, by id
    (4.2). Machine posts land in the protected Admin's chats, so: a TEMPLATE id resolves to the
    Admin's linked copy of it (none: 409 ``template_has_no_copy``); another profile's personal
    bot is refused like an unknown id. An agent bot's id is its own (agent bots keep their
    daily threads under unchanged ids). Returns ``(bot, None)`` or ``(None, JSONResponse)``."""
    bot = config.resolve_bot(raw_id)
    if not bot:
        raise HTTPException(400, "Unknown bot_id")
    if bot.is_template:
        copy = characters.resolve_for_machine(bot)
        if copy is None:
            return None, api_common.problem(
                409, "template_has_no_copy",
                "That's a household bot and the Owner has no copy of it.",
                template_id=bot.id)
        return copy, None
    own = ownership.owner_id()
    if characters.is_personal(bot) and (not own or bot.owner_profile != own):
        raise HTTPException(400, "Unknown bot_id")
    return bot, None


# --------------------------------------------------------------------------- #
# The weekly System thread (channel: "system")
# --------------------------------------------------------------------------- #

#: The lead dispatcher. Its id is the fixed part of the System thread's id
#: (``system-main-<monday>``), and it keeps the thread in its chat list unless the
#: setting ``system.notices_character`` names another character.
#: The thread is the OWNER's — machine notices are the Owner's business, and
#: no other profile sees them (4.0 ownership decides that, not this name).
SYSTEM_BOT_ID = "main"

#: The push policy of the system channel, and the titles it sends. A push
#: leaves the box only when the notice says a human is needed ("error" /
#: "critical" / "fatal") or when the sender wrote its own title. "warn" is the
#: senders' long-standing "show a dot" level, so it never pages. The old convention
#: ("the sender sets notify") is prose the next sender can ignore; this is a
#: rule the server keeps.
_SYSTEM_PUSH_TITLES: dict[str, str] = {
    "error": "System: error — action needed",
    "critical": "System: error — action needed",
    "fatal": "System: error — action needed",
}


def _notice_level(metadata: Any) -> str | None:
    """The notice level a sender stamped (``metadata.notice.level``), or None.

    Read from the RAW body: the stored notice clamps an unknown level to
    "info", and a sender that says "warning" means a warning.
    """
    if not isinstance(metadata, dict):
        return None
    notice = metadata.get("notice")
    if not isinstance(notice, dict):
        return None
    level = notice.get("level")
    if not isinstance(level, str):
        return None
    level = level.strip().lower()
    return level or None


def _system_push_decision(payload: InjectIn) -> tuple[str | None, str]:
    """``(title, reason)`` for a post on the system channel. A title means "push".

    * a string ``notify`` is the sender's own title — it pushes;
    * a notice level that says a human is needed pushes, with a title the
      owner can act on ("System: error — action needed"), even if the sender
      did not ask for a push;
    * ``notify: true`` alone pushes NOTHING ("the bot posted" is not a thing
      anyone can act on) and says so in the reply.
    """
    level = _notice_level(payload.metadata)
    if isinstance(payload.notify, str) and payload.notify.strip():
        return payload.notify.strip(), "sender_title"
    if level in _SYSTEM_PUSH_TITLES:
        return _SYSTEM_PUSH_TITLES[level], "notice_level"
    if payload.notify:
        return None, "no_actionable_level"
    return None, "not_requested"


def _system_target():
    """``(key, bot, refusal)``: the id the System thread's id is built from, and the
    character whose chat list holds it.

    The same gate every machine route uses (``_machine_target_bot``): a
    template resolves to the Owner's copy, another profile's personal
    character is refused like an unknown id. An install with no lead character
    says so plainly instead of posting into a thread nobody sees.

    ``system.notices_character`` names another character to keep the thread. One that
    cannot be used falls back to the lead character: a notice must land somewhere, never
    be refused over a setting. The key stays the lead's either way, so senders and readers
    that compute ``system-main-<monday>`` keep working.
    """
    from . import settings_store
    home = None
    wanted = str(settings_store.get("system.notices_character", "") or "").strip()
    if wanted and wanted.lower() != SYSTEM_BOT_ID:
        with contextlib.suppress(HTTPException):
            home, refused = _machine_target_bot(wanted)
            # a hidden character is off the rail: nobody would see a quiet notice there
            home = home if refused is None and not characters.is_hidden(home) else None
        if home is None:
            log.warning("system.notices_character: %r cannot keep the system notices; using %s",
                        wanted[:60], SYSTEM_BOT_ID)
    try:
        lead, refused = _machine_target_bot(SYSTEM_BOT_ID)
    except HTTPException as exc:
        if home is not None:
            return SYSTEM_BOT_ID, home, None
        raise HTTPException(
            exc.status_code,
            f"This install has no '{SYSTEM_BOT_ID}' character — the system "
            f"channel needs one.") from exc
    if refused is not None:
        return (SYSTEM_BOT_ID, home, None) if home is not None else (None, None, refused)
    return lead.id, home or lead, None


def _read_bound(value: str | None, *, end: bool) -> str | None:
    """A read bound (``since`` / ``until``) as the UTC ISO string rows use.

    A plain date is a LOCAL calendar day (the box's timezone — the week is a
    local week); a full ISO timestamp is taken as it is. Both bounds are
    INCLUSIVE, so ``since=Monday&until=Sunday`` is the whole week.
    """
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    local: datetime
    try:
        if len(text) == 10:
            day = datetime.fromisoformat(text)
            local = day.replace(hour=23, minute=59, second=59, microsecond=999999) if end \
                else day.replace(hour=0, minute=0, second=0, microsecond=0)
        else:
            local = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(422, f"not a date or timestamp: {value!r}") from None
    if local.tzinfo is None:
        local = local.astimezone()          # a naive stamp is local time
    return local.astimezone(UTC).isoformat(timespec="microseconds")


@app.post("/api/inject", responses=problem.MACHINE)
async def inject_message(request: Request, payload: InjectIn):
    """Push a message into the chat from OpenClaw (proactive / scheduled).

    Used by OpenClaw cron/timers, e.g. a morning briefing into a daily thread.
    Resolves the target thread, persists, and broadcasts to all clients.

    Session-exempt for MACHINES (see _is_inbound) — a browser tab is judged as
    the person it is (the gate never hands a browser the machine bypass): this
    box's own signed-out tab must not be able to write into any thread (or fire
    `:react:` markers) via the machine-to-machine bypass.
    """
    pr = policy.of(request).principal
    ignored = sorted((payload.model_extra or {}).keys())[:20]
    if ignored:
        log.warning("inject: unknown field(s) ignored: %s", ", ".join(k[:40] for k in ignored))
    source_id = f"inject:{payload.delivery_key}" if payload.delivery_key else None
    if source_id:
        dup = await _inject_duplicate(pr, source_id, payload.thread_id)
        if dup is not None:
            return dup
    thread: ThreadOut | None = None
    created = False
    if payload.channel == "system":
        # The weekly System thread. The channel IS the target: the server picks
        # the week (one function computes the Monday), finds or creates that
        # week's thread, and posts there. A body that also named a thread_id
        # was refused by the model (422) — two targets are never resolved
        # silently to one of them.
        system_key, bot, refused = _system_target()
        if refused is not None:
            return refused
        if payload.bot_id and payload.bot_id != SYSTEM_BOT_ID:
            # A bot_id alongside the channel is only allowed when it IS the
            # system character, or the lead's id (what senders name, wherever the
            # notices are kept); anything else names a second, different target.
            other, other_refused = _machine_target_bot(payload.bot_id)
            if other_refused is not None:
                return other_refused
            if other.id not in (bot.id, system_key):
                raise HTTPException(
                    422, "the system channel posts to the system thread of "
                         f"'{bot.id}', not to '{other.id}'")
        # An explicit date picks that date's week; without one the current
        # (host-local) week. The channel owns the thread's title: a sender's
        # `title` labels its message, never renames the week.
        thread, created = await db.find_or_create_system_thread(
            system_key, date=payload.date, owner=ownership.owner_id(), home=bot.id
        )
    elif payload.thread_id:
        # Case-insensitive: the gateway lowercases whole session keys, so an
        # agent or cron echoing a lowercased id (`daily-scout-…`) back into
        # /api/inject would 404 against the mixed-case row (`daily-Scout-…`).
        # The gateway WS route already resolves this way; the inbound REST
        # paths must too.
        canonical = await db.resolve_thread_id(payload.thread_id)
        thread = await db.get_thread(canonical) if canonical else None
        # 4.0: a machine WRITES into any existing thread (a run's
        # result lands in the chat that asked for it) but READS only the protected Admin's;
        # anyone else only into a thread they own. The reply echoes nothing of the thread.
        if not thread or (not pr.is_machine and not ownership.may_see_thread(
                pr, thread.owner_profile_id, write=True)):
            raise HTTPException(404, "thread_id not found")
    elif payload.bot_id:
        # Case-forgiving for the same reason thread_id is: agents echo the
        # gateway's lowercased ids. The CANONICAL id must be what creates the
        # thread, or `daily-scout-…` forks off `daily-Scout-…`.
        bot, refused = _machine_target_bot(payload.bot_id)
        if refused is not None:
            return refused
        # Machine posts land in the Owner's daily thread (the cron-compatible id).
        thread, created = await db.find_or_create_daily_thread(
            bot.id, date=payload.date, title=payload.title, owner=ownership.owner_id()
        )
    else:
        raise HTTPException(400, "Provide thread_id or bot_id")

    _thread_bot[thread.id] = thread.bot_id      # the System thread may just have moved to another character
    if created:
        await manager.broadcast({"type": "thread_created", "thread": thread.model_dump()})

    if payload.channel == "system":
        # The system channel decides the push itself (see _system_push_decision):
        # a notice that needs a human pushes with a title that says so, a bare
        # "notify: true" does not.
        title, reason = _system_push_decision(payload)
    elif payload.notify:
        # A machine post the family should hear about (a morning brief). The
        # title is the caller's string, or "<bot> posted" — never the content.
        title = (payload.notify if isinstance(payload.notify, str)
                 else f"{_bot_display_name(thread.bot_id)} posted")
        reason = "requested"
    else:
        title, reason = None, "not_requested"
    inject_meta = {**_inbound_metadata(payload.metadata), "origin": "inject"}
    # A post that needs a person: one that pushes, or a notice whose level says so on
    # ANY channel (the stored notice clamps critical/fatal to info, so the level the
    # sender wrote is read here, before that happens).
    if title is not None or _notice_level(payload.metadata) in _SYSTEM_PUSH_TITLES:
        inject_meta["attention"] = True
    content = await _hand_over_attachments(pr, thread, payload.content)
    content, inject_media = _host_media_gate(pr, content, payload.media_url)
    try:
        msg = await _persist_and_broadcast_message(
            thread.id, payload.role, content,
            media_url=_normalize_media(inject_media),
            # Stamp the ROUTE, not the payload. This is what lets the reaction (and
            # any future image) autopilot tell a machine post from a bot's own
            # conversational reply -- see the origin gate in _prepare_persist. A
            # caller cannot spoof its way out of it by omitting metadata, and a
            # caller that sets its own `origin` is overridden here on purpose.
            metadata=inject_meta,
            source_id=source_id,
        )
    except sqlite3.IntegrityError:
        # The same delivery_key raced in a moment earlier (the unique source_id index).
        dup = await _inject_duplicate(pr, source_id, payload.thread_id) if source_id else None
        if dup is not None:
            return dup
        raise
    await _broadcast_thread_update(thread.id)
    pushed = False
    if title and msg.content:
        _notify_push("post", thread.id, title)
        pushed = True
    return {"thread_id": thread.id, "created": created, "message": msg.model_dump(),
            "duplicate": False,
            # Why the push did or did not happen: the sender that asked for one
            # and got none can see the reason instead of guessing.
            "push": {"sent": pushed, "reason": reason},
            "ignored_fields": ignored}


async def _hand_over_attachments(principal, thread: ThreadOut, content: str) -> str:
    """A file a MACHINE attaches (``[[doc:<id>]]``) into another profile's thread becomes
    that profile's: the chat attachment is copied (row and bytes) into the thread owner's own
    store and the reference is rewritten to the copy, so the owner can download it (a file is
    otherwise only its owner's - ``_file_access``). The original stays the protected Admin's
    (the machine's sphere), so one upload can be handed to several profiles.

    Only for a machine, only into a thread the protected Admin does not own, and only for a
    file inside the machine's own sphere (a chat attachment; never a File Server file and
    never another profile's file: a machine cannot read those, so it cannot hand them on)."""
    if not getattr(principal, "is_machine", False) or not content or "[[doc:" not in content:
        return content
    towner = thread.owner_profile_id
    if not towner or towner == ownership.protected_admin_id():
        return content
    copies: dict[str, str] = {}
    for m in _DOC_REF_RE.finditer(content):
        fid = m.group(1).strip()
        if fid in copies:
            continue
        rec = await db.get_file(fid)
        if not rec or (rec.get("source") or "chat") == "fileserver":
            continue
        if not ownership.may_see_thread(principal, await db.file_owner(fid)):
            continue
        src = _safe_file_path(rec["stored_name"])
        if src is None:
            continue
        stored = f"{uuid.uuid4().hex}{src.suffix.lower()[:16]}"
        await asyncio.to_thread(shutil.copyfile, src, FILES_DIR / stored)
        new = await db.add_file(rec["name"], stored, int(rec.get("size") or 0), rec.get("mime"),
                                source="chat", owner_profile_id=towner)
        copies[fid] = new["id"]
    if not copies:
        return content

    def _swap(m: re.Match) -> str:
        fid = m.group(1).strip()
        if fid not in copies:
            return m.group(0)
        label = m.group(2)
        return f"[[doc:{copies[fid]}|{label}]]" if label is not None else f"[[doc:{copies[fid]}]]"
    return _DOC_REF_RE.sub(_swap, content)


async def _inject_duplicate(principal, source_id: str,
                            wanted_thread: str | None = None) -> dict | JSONResponse | None:
    """The reply to an inject whose ``delivery_key`` was already delivered: the first
    message, ``duplicate: true``. When that message sits in a thread the caller may not read
    (a machine's run result in a User's chat, §1.7): still ``duplicate: true`` if the caller
    named that very thread, but with no message (nothing of the thread is echoed); 409 when it
    named another thread or none (the key is someone else's delivery)."""
    prior = await db.message_by_source_id(source_id)
    if prior is None:
        return None
    exists, towner = await db.thread_owner_lookup(prior.thread_id)
    if exists and not ownership.may_see_thread(principal, towner) and wanted_thread \
            and wanted_thread.lower() == prior.thread_id.lower():
        return {"thread_id": prior.thread_id, "created": False, "message": None, "duplicate": True}
    if not exists or not ownership.may_see_thread(principal, towner):
        return JSONResponse({"detail": "That delivery_key was already used.",
                             "error": errors.envelope("conflict",
                                                      message="That delivery_key was already used.")},
                            status_code=409)
    return {"thread_id": prior.thread_id, "created": False, "message": prior.model_dump(),
            "duplicate": True}


@app.post("/api/daily", responses=problem.MACHINE)
async def ensure_daily_thread(request: Request, payload: DailyThreadIn):
    """Find-or-create today's (or a given date's) daily thread for a bot.

    Session-exempt for machines; a sessionless browser is refused (see
    inject_message)."""
    bot, refused = _machine_target_bot(payload.bot_id)
    if refused is not None:
        return refused
    thread, created = await db.find_or_create_daily_thread(
        bot.id, date=payload.date or local_date(), title=payload.title,
        owner=ownership.owner_id(),
    )
    if created:
        await manager.broadcast({"type": "thread_created", "thread": thread.model_dump()})
        # Housekeeping that needed a daily hook: drop snapshot files no thread
        # references any more (the daily cleanup deletes empty threads straight
        # in SQLite, so orphans accumulate silently otherwise). Keyed off the
        # first creation of the day; a no-op every other call.
        # Keep a strong reference: the loop only holds the task weakly, so a
        # bare create_task() can be collected mid-flight and never finish.
        task = asyncio.create_task(_prune_avatar_snapshots())
        _housekeeping_tasks.add(task)
        task.add_done_callback(_housekeeping_tasks.discard)
    return {"thread": thread.model_dump(), "created": created}


@app.post("/api/system/thread", responses=problem.MACHINE)
async def ensure_system_thread(request: Request, payload: SystemThreadIn | None = None):
    """The id of the week's System thread (found or created).

    Same auth as ``/api/inject`` (MANAGE_AGENTS; a machine holding the inject
    scope) and the same character gate as every machine route: the System
    thread belongs to the lead character, and a caller that may not use that
    character is refused exactly as everywhere else.

    ``date`` picks the calendar week that contains it (host-local time);
    without it, the current week. The reply carries the week bounds, so a
    reader can ask the messages route for exactly that week.
    """
    system_key, bot, refused = _system_target()
    if refused is not None:
        return refused
    _require_bot_use(request, bot.id)
    date = payload.date if payload else None
    thread, created = await db.find_or_create_system_thread(
        system_key, date=date, owner=ownership.owner_id(), home=bot.id
    )
    if created:
        await manager.broadcast({"type": "thread_created", "thread": thread.model_dump()})
    week = database.week_start(date or local_date())
    return {
        "thread_id": thread.id,
        "thread": thread.model_dump(),
        "created": created,
        "bot_id": bot.id,
        "title": thread.title,
        "week_start": week,
        "week_end": database.week_end(week),
    }


# Threads whose pinned snapshot has no bytes on disk: {thread_id: snapshot_id}.
# Populated by the boot audit and by any serve that finds the blob gone.
_missing_snapshots: dict[str, str] = {}


def _note_missing_snapshot(thread_id: str, sid: str) -> None:
    """Record (and log once) a thread pinned to a snapshot that isn't there."""
    if _missing_snapshots.get(thread_id) == sid:
        return                                   # already known; don't spam
    _missing_snapshots[thread_id] = sid
    log.warning("avatar snapshot missing for thread %s: %s is not in the store",
                thread_id, sid)


async def _audit_avatar_snapshots() -> None:
    """At boot, compare what the threads pin against what is on disk.

    The store is content-addressed and written once, so a referenced file
    disappearing is always a fault -- but nothing looked, so the first symptom
    was a family member noticing a blank thumbnail. Checking at startup costs
    one directory read and turns silent loss into a startup warning.
    """
    try:
        threads = await db.all_threads(include_archived=True)
        gone = await asyncio.to_thread(avatar_snapshots.missing_blobs, threads)
        _missing_snapshots.clear()
        for tid, sid in gone:
            _missing_snapshots[tid] = sid
        if gone:
            log.warning(
                "%d thread(s) reference an avatar snapshot that is not on disk "
                "(%d distinct image(s)); thumbnails will fall back to the live "
                "avatar. First few: %s",
                len(gone), len({s for _, s in gone}), gone[:5])
        else:
            log.info("avatar snapshot store is complete (%d thread(s) checked)",
                     sum(1 for t in threads if getattr(t, "avatar_snapshot", None)))
    except Exception:
        log.warning("avatar snapshot audit failed", exc_info=True)


_last_snapshot_prune: str | None = None


_housekeeping_tasks: set[asyncio.Task] = set()


async def _prune_avatar_snapshots() -> None:
    global _last_snapshot_prune
    today = local_date()
    if _last_snapshot_prune == today:
        return
    _last_snapshot_prune = today
    try:
        threads = await db.all_threads(include_archived=True)
        keep: set[str] = set()
        for t in threads:
            sid = getattr(t, "avatar_snapshot", None)
            if sid:
                keep.add(sid)
                keep.add(avatar_snapshots._full_name(sid))
        # The current avatars' snapshots survive too — captured at change time,
        # they may not be referenced by any thread yet.
        for bot in config.load_bots():
            sid = await asyncio.to_thread(avatar_snapshots.snapshot_id, bot)
            if sid:
                keep.add(sid)
                keep.add(avatar_snapshots._full_name(sid))
        removed = await asyncio.to_thread(avatar_snapshots.prune, keep)
        if removed:
            log.info("pruned %d orphaned avatar snapshot(s)", removed)
    except Exception:                                    # never break the daily path
        log.warning("avatar snapshot prune failed", exc_info=True)


def _bot_allows_quick_actions(bot_id: str | None) -> bool:
    """False when the bot opted out with `quick_actions: false`."""
    bot = config.get_bot(bot_id) if bot_id else None
    return bot is None or bot.quick_actions


@app.get("/api/quick-actions")
async def get_quick_actions():
    """The quick actions in use (defaults + `<data>/quick-actions.yaml`), in
    display order. Public: they are only prompt templates."""
    return {"actions": quick_actions.views()}


@app.post("/api/threads/{thread_id}/messages", responses=problem.MACHINE)
async def post_message_rest(request: Request, thread_id: str, payload: dict = Body(...)):
    """REST alias for injecting a single message into a known thread.

    Session-exempt for machines; a sessionless browser is refused (see
    inject_message). The frontend never POSTs here — it sends over WS."""
    # Case-insensitive, same reason as /api/inject: a lowercased session-key id
    # must still hit its mixed-case thread row.
    canonical = await db.resolve_thread_id(thread_id)
    if not canonical:
        raise HTTPException(404, "Thread not found")
    thread_id = canonical
    # 4.0: only into a thread the caller owns (a machine: the Owner's). A thread somebody
    # else owns is a 404, the same as one that does not exist.
    owned = await ownership.require_thread(db, policy.of(request).principal, thread_id, write=True)
    role = payload.get("role", "assistant")
    if role not in ("assistant", "user", "system"):
        role = "assistant"
    pr = policy.of(request).principal
    if not pr.is_machine:
        # use_chat lets a person reach this agent route. It must not become a way to write
        # into a thread of a character they may not use (every role, Admins included: 4.0),
        # or - for anyone but an Admin - to put words in a character's (or the system's)
        # mouth: that is the agents' job.
        _require_bot_use(request, owned.bot_id)
        if role != "user" and not pr.is_admin:
            raise policy.denied(pr, Permission.MANAGE_AGENTS,
                                "Only an agent or an Admin may post as a character or the system.")
    # `text` accepted as an alias for the same reason InjectIn takes it: with a
    # silent "" default the caller's mistake persisted an empty bubble.
    #
    # Oversize REFUSES rather than truncating. This used to slice to 65536 and
    # return 200, so an agent posting a long report got a success receipt for a
    # message the reader saw cut off mid-sentence — a failure that reports
    # success, and the same operation via /api/inject already 422s on
    # InjectIn's max_length. One operation, one behaviour, and the loud one.
    content = str(payload.get("content") or payload.get("text") or "")
    if len(content) > MESSAGE_MAX_CHARS:
        raise HTTPException(
            422,
            f"content is too long ({len(content)} chars; max {MESSAGE_MAX_CHARS}) — "
            "split it across messages rather than letting it be cut")
    content, raw_media = _host_media_gate(pr, content, payload.get("media_url"))
    media_url = _normalize_media(raw_media)
    if not content.strip() and not media_url:
        raise HTTPException(
            422, "content is required — the message text field is `content`")
    metadata = {k: v for k, v in _inbound_metadata(payload.get("metadata")).items()
                if k != "action"} or None    # the tag is set from `action` only
    # `action`: a quick-action id. Stored as metadata.action on a user row (the
    # tag the bubble shows; a later retry re-runs with it). A REST post never
    # starts a turn, so nothing is expanded here.
    action_raw = payload.get("action")
    if action_raw not in (None, "") and not _bot_allows_quick_actions(
            getattr(await db.get_thread(thread_id), "bot_id", None)):
        action_raw = None      # this bot opted out: the action is ignored
    if action_raw not in (None, ""):
        act = quick_actions.find(action_raw)
        if act is None:
            raise HTTPException(422, "bad_action: unknown quick action")
        if role != "user":
            raise HTTPException(422, "bad_action: a quick action applies to user messages")
        metadata = {**(metadata or {}), "action": act.stored()}
    msg = await _persist_and_broadcast_message(
        thread_id, role, content,
        media_url=media_url,
        metadata=metadata,
    )
    await _broadcast_thread_update(thread_id)
    return msg.model_dump()


# --------------------------------------------------------------------------- #
# REST: search · export · transcript bridge · disaster recovery
# (signed-in only; search and export read the caller's own chats)
# --------------------------------------------------------------------------- #


@app.get("/api/search")
async def search_messages(request: Request, q: str = Query(...),
                          bot_id: str | None = None, limit: int = 60):
    """Full-text search across the CALLER'S OWN conversations (FTS5, LIKE fallback).

    4.0: every role searches its own chats, and only those - Admins included (before 4.0
    this read every thread in the house), Basic profiles too (their chats are theirs)."""
    policy.of(request).require(Permission.USE_CHAT)     # second lock: nobody / a machine
    pr = policy.of(request).principal
    if bot_id:
        bot = config.resolve_bot(bot_id)
        if bot is not None:
            bot_id = bot.id
        _require_bot_use(request, bot_id)
    bot_ids = [bot_id] if bot_id else None
    results = await db.search_messages(q, bot_ids=bot_ids, limit=limit, principal=pr)
    # A character made for other profiles is not searched either (characters.may_use).
    results = [r for r in results if characters.may_use_id(r.get("bot_id"), pr)]
    return {"query": q, "results": results, "fts": db.fts_ok}


def _export_markdown(threads: list[dict]) -> str:
    lines = [f"# DisPatch Chat export — {datetime.now().isoformat(timespec='seconds')}", ""]
    bots = {b.id: b for b in config.load_bots()}
    for t in threads:
        bot = bots.get(t["bot_id"])
        bname = bot.name if bot else t["bot_id"]
        lines.append(f"\n## {t.get('title') or 'Untitled'}  ·  {bname}")
        lines.append(f"*thread `{t['id']}` · created {t['created_at']}*\n")
        for m in t["messages"]:
            who = "You" if m["role"] == "user" else (bname if m["role"] == "assistant" else "System")
            lines.append(f"**{who}** · {m['created_at']}")
            lines.append("")
            lines.append(m.get("content") or "")
            if m.get("media_url"):
                lines.append(f"\n[media] {m['media_url']}")
            lines.append("")
    return "\n".join(lines)


def _export_html(threads: list[dict]) -> str:
    import html as _html
    bots = {b.id: b for b in config.load_bots()}
    parts = [
        "<!doctype html><html><head><meta charset='utf-8'>",
        "<meta name='viewport' content='width=device-width,initial-scale=1'>",
        "<title>DisPatch Chat export</title><style>",
        "body{font:15px/1.6 -apple-system,Segoe UI,sans-serif;max-width:820px;margin:24px auto;"
        "padding:0 16px;background:#0f0f1a;color:#e8e8f0}h1,h2{font-weight:700}"
        ".t{margin:32px 0 8px;border-bottom:1px solid #2a2a45;padding-bottom:6px}"
        ".m{margin:10px 0;padding:10px 12px;border:1px solid #2a2a45;border-radius:12px;background:#16162a}"
        ".m.user{background:#241a3a}.who{font-weight:700;font-size:13px;color:#9a9ab8}"
        ".tm{font-size:11px;color:#7a7a96}.c{white-space:pre-wrap;margin-top:4px}"
        "a{color:#a78bfa}</style></head><body>",
        f"<h1>DisPatch Chat export</h1><p class='tm'>{datetime.now().isoformat(timespec='seconds')}</p>",
    ]
    for t in threads:
        bot = bots.get(t["bot_id"])
        bname = _html.escape(bot.name if bot else t["bot_id"])
        parts.append(f"<h2 class='t'>{_html.escape(t.get('title') or 'Untitled')} · {bname}</h2>")
        for m in t["messages"]:
            who = "You" if m["role"] == "user" else (bname if m["role"] == "assistant" else "System")
            parts.append(
                f"<div class='m {m['role']}'><div class='who'>{who} "
                f"<span class='tm'>· {m['created_at']}</span></div>"
                f"<div class='c'>{_html.escape(m.get('content') or '')}</div></div>"
            )
    parts.append("</body></html>")
    return "".join(parts)


@app.get("/api/export")
async def export_all(
    request: Request, format: str = Query("json"),
    bot_id: str | None = None, thread_id: str | None = None,
):
    """Export YOUR messages (or one bot / one thread of yours) as JSON, Markdown, or HTML.

    The 'retrieve ALL my messages' guarantee: a single action that dumps the caller's whole
    conversation history into an open, human-readable + re-importable file. 4.0: own
    threads only, for everyone - the full dump of every profile's chats is the encrypted
    backup (Settings > System > Backups, admin_system), not this route.
    """
    # 4.0: every role exports its own history (manage_history), Basic profiles included.
    policy.of(request).require(Permission.MANAGE_HISTORY)   # second lock: nobody / a machine
    threads = await db.all_threads(include_archived=True,
                                   principal=policy.of(request).principal)
    if thread_id:
        threads = [t for t in threads if t.id == thread_id]
        if not threads:
            # One named thread that is not the caller's answers like a missing one (404),
            # the same as every other by-id thread route.
            raise HTTPException(404, "Thread not found")
    elif bot_id:
        threads = [t for t in threads if t.bot_id == bot_id]
    rows = [(t, await db.dump_messages(t.id)) for t in threads]
    # Off the event loop: a long history takes seconds to write out, and nobody else's
    # request, message or live reply would move until it was done.
    body, ext, media_type = await asyncio.to_thread(_export_body, rows, (format or "json").lower())
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    return _download_text(body, f"dispatch-export-{stamp}.{ext}", media_type)


def _export_body(rows: list[tuple[ThreadOut, list[MessageOut]]], fmt: str) -> tuple[str, str, str]:
    """The export as ``(text, file extension, media type)``. Blocking: call it in a thread."""
    bundle = []
    for t, msgs in rows:
        td = t.model_dump()
        td.pop("turn_ms", None)      # live state, not part of an export
        td["messages"] = [m.model_dump() for m in msgs]
        bundle.append(td)
    if fmt in ("md", "markdown"):
        return _export_markdown(bundle), "md", "text/markdown"
    if fmt == "html":
        return _export_html(bundle), "html", "text/html"
    payload = {"exported_at": datetime.now().isoformat(), "threads": bundle}
    return json.dumps(payload, indent=2, ensure_ascii=False, default=str), "json", "application/json"


def _download_text(body: str, filename: str, media_type: str):
    from fastapi.responses import Response
    return Response(
        content=body, media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@app.post("/api/recover/transcript")
async def recover_transcript(request: Request, payload: dict = Body(...)):
    """Pull any messages missing from a thread out of its OpenClaw transcript.

    Idempotent (routes through the shared dedup funnel): re-running only fills
    gaps. `thread_id` recovers one thread; `all: true` sweeps every thread.
    """
    _require_full_access(request)
    if payload.get("all"):
        total, scanned = 0, 0
        # 4.0: the caller's own threads (a transcript is that conversation's content).
        for t in await db.all_threads(include_archived=True,
                                      principal=policy.of(request).principal):
            scanned += 1
            with contextlib.suppress(Exception):
                total += await _import_transcript_messages(
                    t.id, t.bot_id, mark_followup=True)
        return {"ok": True, "threads_scanned": scanned, "recovered": total}
    thread_id = payload.get("thread_id")
    if not thread_id:
        raise HTTPException(400, "thread_id (or all:true) required")
    t = await _require_thread(request, thread_id, write=True)
    thread_id = t.id
    n = await _import_transcript_messages(thread_id, t.bot_id, mark_followup=True)
    if n:
        await _broadcast_thread_update(thread_id)
    return {"ok": True, "thread_id": thread_id, "recovered": n}


async def _owns_thread(principal, thread_id: str) -> bool:
    exists, owner = await db.thread_owner_lookup(thread_id)
    return exists and ownership.may_see_thread(principal, owner, write=True)


async def _require_session_key_owned(request: Request, session_key: str) -> None:
    """An agent session named ``agent:<seat>:<thread>`` IS that DisPatch thread's
    conversation: reading or importing it needs the thread (404 otherwise, 4.0). A session
    DisPatch never made (cron, main, a subagent) names no thread and stays an agent matter."""
    key = str(session_key or "")
    tid = key.split(":", 2)[2] if key.count(":") >= 2 else None
    real = await db.resolve_thread_id(tid) if tid else None
    if real and not await _owns_thread(policy.of(request).principal, real):
        raise HTTPException(404, "No transcript for that session")


@app.get("/api/openclaw/sessions")
async def openclaw_sessions(request: Request, bot_id: str = Query(...)):
    """Every OpenClaw session for an agent — including cron/main/subagent/dashboard
    sessions DisPatch never created. The doorway to messages that would otherwise
    never reach DisPatch."""
    _require_full_access(request)
    bot = config.resolve_bot(bot_id)
    if not bot:
        raise HTTPException(400, "Unknown bot_id")
    bot_id = bot.id
    sessions = openclaw.list_agent_sessions(bot_id)
    pr = policy.of(request).principal
    kept = []
    # Flag which sessions correspond to an existing DisPatch thread.
    for s in sessions:
        key = s["session_key"]
        tid = key.split(":", 2)[2] if key.count(":") >= 2 else None
        # The gateway lowercases session keys; resolve case-insensitively or
        # mixed-case bots' daily threads all show as "not in DisPatch" and
        # invite a duplicate import.
        real_tid = await db.resolve_thread_id(tid) if tid else None
        if real_tid and not await _owns_thread(pr, real_tid):
            continue        # 4.0: the session of somebody else's chat is not listed
        s["thread_id"] = real_tid or tid
        s["in_dispatch"] = bool(real_tid)
        kept.append(s)
    return {"bot_id": bot_id, "sessions": kept}


@app.get("/api/openclaw/transcript")
async def openclaw_transcript(
    request: Request, bot_id: str = Query(...), thread_id: str | None = None,
    session_key: str | None = None,
):
    """Full raw transcript for a session — EVERYTHING, including the tool calls,
    thinking, subagent chatter and late items the normal delivery funnel drops.
    Each text/note item is flagged whether it's already in the DisPatch DB."""
    _require_full_access(request)
    bot = config.resolve_bot(bot_id)
    if not bot:
        raise HTTPException(400, "Unknown bot_id")
    bot_id = bot.id
    in_db: set[str] = set()
    if thread_id:
        thread_id = (await _require_thread(request, thread_id, write=True)).id
        session_key = openclaw.session_key_for(bot_id, thread_id)
        msgs = await db.dump_messages(thread_id)
        in_db = {_canon_msg(m.content or "") for m in msgs if m.role == "assistant"}
    if not session_key:
        raise HTTPException(400, "thread_id or session_key required")
    await _require_session_key_owned(request, session_key)
    path = openclaw.resolve_session_file(bot_id, session_key)
    if path is None:
        return {"bot_id": bot_id, "session_key": session_key, "items": [],
                "found": False}
    items = openclaw.read_transcript_items(path, include_all=True)
    for it in items:
        it["in_db"] = (it.get("kind") in ("text", "note")
                       and _canon_msg(it.get("text") or "") in in_db)
    deliverable = sum(1 for it in items if it.get("kind") in ("text", "note"))
    missing = sum(1 for it in items
                  if it.get("kind") in ("text", "note") and not it["in_db"])
    return {"bot_id": bot_id, "session_key": session_key, "thread_id": thread_id,
            "found": True, "items": items, "deliverable": deliverable,
            "missing_from_dispatch": missing}


@app.post("/api/openclaw/import")
async def openclaw_import_session(request: Request, payload: dict = Body(...)):
    """Import an arbitrary agent session (cron/main/subagent/…) into a NEW
    DisPatch thread, so conversations the app never created become first-class."""
    _require_full_access(request)
    bot = config.resolve_bot(payload.get("bot_id"))
    if not bot:
        raise HTTPException(400, "Unknown bot_id")
    bot_id = bot.id
    session_key = payload.get("session_key")
    if not session_key:
        raise HTTPException(400, "session_key required")
    await _require_session_key_owned(request, session_key)
    path = openclaw.resolve_session_file(bot_id, session_key)
    if path is None:
        raise HTTPException(404, "No transcript for that session")
    title = (payload.get("title") or f"Imported · {session_key.split(':')[-1][:18]}")[:120]
    thread = await db.create_thread(bot_id=bot_id, title=title,
                                    owner_profile_id=ownership.for_request(request))
    await manager.broadcast({"type": "thread_created", "thread": thread.model_dump()})
    count = 0
    for it in openclaw.read_transcript_items(path, include_all=False):
        if it.get("kind") not in ("text", "note"):
            continue
        msg = await _deliver_assistant_text(thread.id, it.get("text") or "",
                                            metadata={"imported": True})
        if msg:
            count += 1
    await _broadcast_thread_update(thread.id)
    return {"ok": True, "thread_id": thread.id, "imported": count}


# --------------------------------------------------------------------------- #
# Gateway chat mirror
#
# The transcript bridge above is ON-DEMAND: it recovers messages when asked to.
# The mirror is CONTINUOUS: a background poller that tails the gateway's own
# conversations — the Control-UI webchat threads and each agent's main session,
# which DisPatch never created and whose replies therefore never reach it — and
# imports BOTH sides (user + assistant) into ordinary DisPatch threads as they
# are written. A webchat mirror thread reuses the gateway thread tag as its own
# id, so replying to it from DisPatch continues the very same gateway session.
#
# A session whose tag already IS a DisPatch thread ("native") is tailed into
# that SAME thread instead of a new one. The four live delivery paths remain
# the fast path there; the mirror is the always-on safety net behind them — it
# catches what they structurally can't: a user message typed on the Control-UI
# side of the same session (the live funnel never delivers user rows), and
# assistant replies landing after the 30-minute follower window expires.
#
# Safety properties:
#   - append-only byte-offset tailing: only new complete lines are parsed each
#     cycle; a truncated/compacted transcript falls back to one whole-history-
#     dedup pass instead of re-importing everything;
#   - assistant text goes through the same _deliver_assistant_text funnel as
#     the four live paths, so mirror and live delivery can never double-post;
#   - the native/webchat decision is made ONCE per session and persisted;
#   - deleting a mirrored OR native thread mutes its session permanently —
#     the mirror never resurrects a deleted conversation;
#   - a thread with a live DisPatch turn in flight is skipped for that cycle.
# State (decisions + offsets) lives in DATA_DIR/gateway-mirror.json.
# --------------------------------------------------------------------------- #

_MIRROR_DOC_MARKER = "--- BEGIN DOCUMENT:"   # agent-facing doc inline, not typed chat


def _mirror_state_path() -> Path:
    return config.DATA_DIR / "gateway-mirror.json"


# Parsed mirror state, kept until the file changes underneath us.
#
# `_gateway_resolve_thread` calls _load_mirror_state() for EVERY event on the
# firehose, and the firehose covers every session on the box — so a synchronous
# read + JSON parse of a file that grows with the install was running on the
# event loop, several times a second, to answer one membership test. The mtime
# check keeps a hand-edited file (or another process) from being missed while
# costing one stat instead of a read and a parse.
_mirror_state_cache: dict[str, Any] = {"path": None, "mtime": None, "data": None}


def _load_mirror_state() -> dict:
    path = _mirror_state_path()
    try:
        mtime = path.stat().st_mtime_ns
    except OSError:
        mtime = None
    cache = _mirror_state_cache
    if (cache["data"] is not None and cache["path"] == path
            and cache["mtime"] == mtime):
        return cache["data"]
    data: dict = {"version": 1, "sessions": {}}
    try:
        parsed = json.loads(statefile.load_text(path))
        if isinstance(parsed, dict) and isinstance(parsed.get("sessions"), dict):
            data = parsed
    except (FileNotFoundError, ValueError):
        pass
    except OSError as e:
        log.error("%s could not be read (%s)", path.name, e)
        return data                          # not kept: the next look may work
    cache["path"], cache["mtime"], cache["data"] = path, mtime, data
    return data


def _save_mirror_state(state: dict) -> None:
    path = _mirror_state_path()
    statefile.keep_damaged(path)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(state, indent=1), encoding="utf-8")
    tmp.replace(path)
    # Adopt what we just wrote rather than re-reading it on the next event.
    _mirror_state_cache["path"] = path
    _mirror_state_cache["data"] = state
    try:
        _mirror_state_cache["mtime"] = path.stat().st_mtime_ns
    except OSError:
        _mirror_state_cache["mtime"] = None


def _mirror_kind_set() -> set[str]:
    return {k.strip() for k in SETTINGS.mirror_kinds.split(",") if k.strip()}


def _read_transcript_tail(path: Path, offset: int) -> tuple[list[dict], int]:
    """Parse the COMPLETE lines appended past ``offset``.

    Returns (items, new_offset). A trailing partial line (the gateway is
    mid-append) is left in place for the next cycle — new_offset only ever
    advances past a terminating newline, so a line is never parsed twice or
    half-parsed once.
    """
    try:
        with open(path, "rb") as f:
            f.seek(offset)
            chunk = f.read()
    except OSError:
        return [], offset
    nl = chunk.rfind(b"\n")
    if nl < 0:
        return [], offset
    items = openclaw.transcript_items_from_bytes(chunk[: nl + 1], include_all=True)
    return items, offset + nl + 1


async def _mirror_recent_dup(thread_id: str, role: str, text: str) -> bool:
    """True if an identical message with this role is in the recent window —
    catches the transcript echoing back a message DisPatch itself sent."""
    msgs, _ = await db.list_messages(thread_id, limit=40)
    norm = _canon_msg(text)
    return any(m.role == role and _canon_msg(m.content or "") == norm for m in msgs)


async def _mirror_import_items(thread_id: str, bot_id: str, items: list[dict],
                               *, whole_history: bool = False) -> int:
    """Persist parsed transcript items into a mirror thread, in order.

    ``whole_history`` (truncation-reset pass): dedup BOTH roles against the
    entire thread, like the transcript importer — re-parsing from offset 0 must
    only fill gaps. Tail passes rely on the live funnel's dedup for assistant
    text and a recent-window check for user echoes.
    """
    count = 0
    existing_user: set[str] = set()
    existing_asst: set[str] = set()
    if whole_history:
        msgs = await db.dump_messages(thread_id)
        existing_user = {_canon_msg(m.content or "") for m in msgs if m.role == "user"}
        existing_asst = {_canon_msg(m.content or "") for m in msgs if m.role == "assistant"}
    for it in items:
        kind = it.get("kind")
        text = (it.get("text") or "").strip()
        if not text:
            continue
        if kind == "user":
            # A transcript "user" row is often not something a human typed: the
            # runtime injects subagent completion events and other context the
            # same way. Strip that scaffolding (the Control UI never shows it);
            # what's left of a pure-context row is "", which we skip.
            text = openclaw_text.sanitize_user_visible_text(text)
            if not text:
                continue
            if _MIRROR_DOC_MARKER in text:
                continue          # inlined attachment copy, not what was typed
            key = _canon_msg(text)
            if whole_history:
                if key in existing_user:
                    continue
                existing_user.add(key)
            elif await _mirror_recent_dup(thread_id, "user", text):
                continue          # the DisPatch send path already posted it
            await _persist_and_broadcast_message(thread_id, "user", text,
                                                 metadata={"mirrored": True})
            count += 1
        elif kind in ("text", "note"):
            if whole_history:
                key = _canon_msg(text)
                if key in existing_asst:
                    continue
                existing_asst.add(key)
            msg = await _deliver_assistant_text(thread_id, text,
                                                metadata={"mirrored": True})
            if msg:
                count += 1
    return count


async def _mirror_create_thread(bot: config.Bot, kind: str, tag: str,
                                items: list[dict]) -> str | None:
    """Create — or adopt — the DisPatch thread for a gateway session.

    If the deterministic id already exists and belongs to the same bot (a
    native thread that appeared since first-sight, or an earlier mirror
    thread), tail into it. None = the id belongs to a DIFFERENT bot's thread;
    the caller mutes the session rather than cross-posting.
    """
    if kind == "webchat":
        tid = tag
        first_user = next((it.get("text") or "" for it in items
                           if it.get("kind") == "user"), "").strip()
        title = f"Webchat · {_truncate(first_user, 48)}" if first_user else "Webchat session"
    else:
        # A main-session mirror gets its own deterministic id — "main" itself
        # would collide across bots (thread ids are globally unique).
        tid = f"gw-main-{bot.id.lower()}"
        title = "Gateway main session"
    existing = await db.resolve_thread_id(tid)
    if existing:
        t = await db.get_thread(existing)
        if t and t.bot_id.lower() == bot.id.lower():
            return existing
        return None
    try:
        # A gateway session nobody started in the app: the Owner's.
        thread = await db.create_thread(bot_id=bot.id, title=title, thread_id=tid,
                                        owner_profile_id=ownership.owner_id())
    except Exception:
        log.exception("gateway mirror: could not create thread %s", tid)
        return None
    _thread_bot[thread.id] = bot.id
    await manager.broadcast({"type": "thread_created", "thread": thread.model_dump()})
    return thread.id


async def _mirror_cycle(state: dict) -> bool:
    """One poll over every roster bot's gateway sessions. Returns True when the
    state dict changed (the caller persists it)."""
    dirty = False
    kinds = _mirror_kind_set()
    horizon_s = max(0, SETTINGS.mirror_horizon_h) * 3600
    now = time.time()
    for bot in config.load_bots():
        try:
            sessions = openclaw.list_agent_sessions(bot.id)
        except Exception:
            log.exception("gateway mirror: session listing failed for %s", bot.id)
            continue
        for s in sessions:
            if _shutting_down:
                return dirty
            kind = openclaw.mirror_kind(s["session_key"])
            if kind not in kinds:
                continue
            tag = s["session_key"].split(":", 2)[2]
            skey = f"{bot.id.lower()}|{s['session_key'].lower()}"
            ent = state["sessions"].get(skey)
            if ent is not None and "sid" not in ent:
                ent = None      # legacy schema (pre-native-tail) — re-decide
            if ent is None:
                # First sight — decide once. Only a webchat-shaped tag can be a
                # native DisPatch thread; a native session tails into that same
                # thread (offset seeding identical: young sessions get one
                # whole-history-dedup backfill, old ones tail from EOF).
                native_tid = (await db.resolve_thread_id(tag)
                              if kind == "webchat" else None)
                offset = 0 if (now - s["mtime"]) <= horizon_s else s["size"]
                ent = {"status": "native" if native_tid else "active",
                       "sid": s["session_id"], "thread_id": native_tid,
                       "offset": offset}
                state["sessions"][skey] = ent
                dirty = True
            if ent.get("status") not in ("active", "native"):
                continue
            if ent.get("sid") != s["session_id"]:
                # Same key, new session id (cleared/recreated) — start over.
                ent.update(sid=s["session_id"], offset=0)
                dirty = True
            thread_id = ent.get("thread_id")
            if thread_id:
                if not await db.get_thread(thread_id):
                    ent["status"] = "muted"    # user deleted the mirror thread
                    dirty = True
                    continue
                lock = _thread_locks.get(thread_id)
                if lock is not None and lock.locked():
                    continue        # a live DisPatch turn owns this thread now
            path = openclaw.session_file_by_id(bot.id, s["session_id"])
            if path is None:
                continue
            try:
                size = path.stat().st_size
            except OSError:
                continue
            offset = int(ent.get("offset") or 0)
            if size < offset:                  # truncated/compacted — reparse
                offset = 0
            # An offset-0 pass sweeps the whole transcript (native backfill or
            # truncation reset) — dedup against the whole thread, not just the
            # live funnel's trailing window.
            whole_history = offset == 0
            if size <= offset:
                continue                       # nothing new
            items, new_offset = _read_transcript_tail(path, offset)
            deliverable = [it for it in items
                           if it.get("kind") in ("user", "text", "note")
                           and (it.get("text") or "").strip()]
            if thread_id is None:
                if not deliverable:            # tool noise only — just advance
                    if new_offset != offset:
                        ent["offset"] = new_offset
                        dirty = True
                    continue
                thread_id = await _mirror_create_thread(bot, kind, tag, deliverable)
                if thread_id is None:      # id owned by another bot's thread
                    ent["status"] = "muted"
                    dirty = True
                    continue
                ent["thread_id"] = thread_id
                dirty = True
            n = await _mirror_import_items(thread_id, bot.id, deliverable,
                                           whole_history=whole_history)
            if new_offset != int(ent.get("offset") or 0):
                ent["offset"] = new_offset
                dirty = True
            if n:
                await _broadcast_thread_update(thread_id)
                log.info("gateway mirror (%s/%s): +%d message(s)", bot.id, tag, n)
    return dirty


# Bumped (monotonically) by user-facing activity so the mirror snaps back to
# its fast poll immediately instead of waiting out an idle-backoff sleep.
_mirror_nudge_seq = 0
_mirror_nudge_event: asyncio.Event | None = None
_mirror_task: asyncio.Task | None = None
_mirror_beat = 0.0            # wall-clock of the last started loop iteration

# On 2026-07-29 one cycle parked forever on an await and silently killed the
# mirror for 21 h (state file frozen, zero journal lines). Two layers now make
# that impossible: every cycle is time-bounded, and a watchdog respawns the
# whole loop if the heartbeat ever goes stale anyway.
_MIRROR_CYCLE_TIMEOUT_S = 180.0
_MIRROR_STALL_S = 600.0


def _mirror_nudge() -> None:
    global _mirror_nudge_seq
    _mirror_nudge_seq += 1
    if _mirror_nudge_event is not None:
        _mirror_nudge_event.set()       # interrupt an idle-backoff sleep now


def _mirror_delay(idle_cycles: int, base: int, idle_max: int) -> float:
    """Poll delay after ``idle_cycles`` consecutive no-change cycles.

    Ramp: +2s per quiet cycle, capped at idle_max. One quiet minute already
    slows the scan several-fold; a change resets to the base instantly.
    """
    if idle_cycles <= 0:
        return float(base)
    return float(min(idle_max, base + 2 * idle_cycles))


async def _gateway_mirror_loop() -> None:
    global _mirror_beat, _mirror_nudge_event
    if not SETTINGS.mirror_enabled:
        return
    if _transcript_paths_dead():
        log.info("gateway mirror stood down: no transcripts on this host and "
                 "the gateway socket is delivering")
        return
    if _mirror_nudge_event is None:
        _mirror_nudge_event = asyncio.Event()
    state = _load_mirror_state()
    while statefile.unread(_mirror_state_path()):
        await asyncio.sleep(5)              # it is there: starting from "nothing seen" posts it all again
        state = _load_mirror_state()
    base = max(2, SETTINGS.mirror_poll)
    idle_max = max(base, SETTINGS.mirror_idle_max)
    idle = 0
    nudge_seen = _mirror_nudge_seq
    try:
        await asyncio.sleep(3)              # let startup recovery settle first
        while not _shutting_down:
            _mirror_beat = time.time()
            try:
                if await asyncio.wait_for(_mirror_cycle(state),
                                          _MIRROR_CYCLE_TIMEOUT_S):
                    _save_mirror_state(state)
                    idle = 0
                else:
                    idle += 1
            except TimeoutError:
                idle += 1
                # The cycle mutates `state` in place, so any offsets it
                # advanced before the stall are real progress — persist them
                # (best-effort) like the success/shutdown paths do, or a
                # restart right after a hang re-reads work already done.
                # wait_for has finished cancelling the inner task by the time
                # TimeoutError is raised, so nothing is still mutating state.
                with contextlib.suppress(Exception):
                    _save_mirror_state(state)
                log.error("gateway mirror: cycle hung >%ds — cancelled, "
                          "continuing", int(_MIRROR_CYCLE_TIMEOUT_S))
            except Exception:
                # A persistently failing cycle backs off too — otherwise it
                # would also spam the journal every `base` seconds.
                idle += 1
                log.exception("gateway mirror: cycle failed")
            if _mirror_nudge_seq != nudge_seen:
                nudge_seen = _mirror_nudge_seq
                idle = 0                    # user activity → fast poll now
            _mirror_nudge_event.clear()
            with contextlib.suppress(asyncio.TimeoutError):
                await asyncio.wait_for(_mirror_nudge_event.wait(),
                                       _mirror_delay(idle, base, idle_max))
    except asyncio.CancelledError:
        # Persist offsets so the next boot resumes exactly where we stopped —
        # but never let a watchdog-cancelled stale task clobber the state its
        # replacement is already advancing.
        if _mirror_task is asyncio.current_task():
            with contextlib.suppress(Exception):
                _save_mirror_state(state)


async def _mirror_watchdog_loop() -> None:
    """Respawn the mirror loop if its task dies or its heartbeat goes stale.

    The cycle timeout above should make a permanent hang impossible; this is
    the backstop for whatever the next 2026-07-29 turns out to be. A respawn
    reloads state from disk, so at worst a few already-imported items get
    re-read and deduped.
    """
    global _mirror_task, _mirror_beat
    if not SETTINGS.mirror_enabled:
        return
    while not _shutting_down:
        await asyncio.sleep(60)
        if _shutting_down:
            return
        dead = _mirror_task is None or _mirror_task.done()
        beat_age = time.time() - _mirror_beat
        if not dead and beat_age < _MIRROR_STALL_S:
            continue
        log.error("gateway mirror: %s (last heartbeat %.0fs ago) — respawning",
                  "task is dead" if dead else "loop stalled", beat_age)
        if _mirror_task is not None and not _mirror_task.done():
            _mirror_task.cancel()
        _mirror_beat = time.time()      # fresh grace window for the new task
        _mirror_task = asyncio.create_task(_gateway_mirror_loop())
        _track(_mirror_task)


# --------------------------------------------------------------------------- #
# Code-execution surfaces: the shared PIN gate + feature-availability helpers
# used by the harness / StudioForge panes and the /api/auth/status inventory.
# --------------------------------------------------------------------------- #


# Code-execution surfaces (PTY, headless jobs) are unavailable until this
# install has a PIN. Without one the whole app is deliberately open — which is
# fine for a chat log on a home LAN and NOT fine for an unauthenticated shell,
# and DisPatch ships listening on 0.0.0.0. The env flags gate the FEATURE; a
# PIN is what gates access to it, so "enabled" plus "no PIN" is off, not open.
_NO_PIN_MSG = ("Set a PIN first — this feature runs code and stays unavailable "
               "until DisPatch has one.")


def _builtin_off(feature: str) -> bool:
    """tools.yaml switched this builtin pane off (`enabled: false`). An explicit
    False wins over the env flag; no entry, or `enabled: true`, changes nothing
    (the manifest can switch a feature OFF, never force one on)."""
    return tools.builtin_enabled(tools.FEATURE_TO_ID[feature]) is False


def _harness_flag_on() -> bool:
    return SETTINGS.harness_enabled and auth.load().pin_set


def _studioforge_flag_on() -> bool:
    return (SETTINGS.studioforge_enabled and bool(SETTINGS.studioforge_url)
            and auth.load().pin_set)


def _mail_flag_on() -> bool:
    return SETTINGS.mail_enabled and auth.load().pin_set


def _practice_flag_on() -> bool:
    return SETTINGS.practice_enabled and auth.load().pin_set


def harness_available() -> bool:
    return _harness_flag_on() and not _builtin_off("harness")


def studioforge_available() -> bool:
    """Flag ON, an address configured, and a PIN set. The URL half matters as
    much as the flag: with no address there is nothing to frame, and the panel
    it points at has no authentication of its own, so the PIN gate is the only
    thing standing between a passer-by and the rig's admin UI."""
    return _studioforge_flag_on() and not _builtin_off("studioforge")


def mail_available() -> bool:
    return _mail_flag_on() and not _builtin_off("mail")


def practice_available() -> bool:
    return _practice_flag_on() and not _builtin_off("practice")


def _app_dispatch_turn(thread_id: str, bot_id: str, text: str) -> bool:
    """AppContext.dispatch_turn: start `bot_id`'s turn for `text`, the same
    fire-and-forget way a typed message is dispatched. False when there is
    nothing to dispatch to — no such bot, or (for the OpenClaw-CLI backend) no
    `openclaw` binary; a bot with a direct-provider `api` block never shells
    out. The caller's own writes stand either way."""
    bot = config.get_bot(bot_id)
    if bot is None:
        return False
    # The caller of the app route that asked (apps_loader.current_caller: recorded by an
    # async dependency on every mounted app route). A person needs dispatch_agents for an
    # agent-backed character, as on /ws; an authenticated machine (a cron) may. No
    # recorded caller = nobody we can vouch for: FAIL CLOSED (no agent turn, and an
    # advisor runs with dispatch off).
    pol = apps_loader.current_caller()
    if pol is not None and pol.machine:
        allowed, dispatch = True, True
    else:
        person = pol.principal if pol is not None else None
        allowed = (extensions.may_dispatch(person, bot) if person is not None
                   else not extensions.runs_agent(bot))
        dispatch = person is not None and extensions.caller_may_dispatch(person)
        if pol is None:
            log.warning("app turn on %s: no caller recorded for this request - treated "
                        "as one who may not run agents", thread_id)
    if not allowed:
        log.info("app turn on %s refused: the caller may not run agents", thread_id)
        return False
    if not bot.api and not openclaw.cli_available():
        return False
    # dispatch=False: an advisor asked on behalf of someone without dispatch_agents acts on
    # no markers.
    origin = ORIGIN_MACHINE if pol is not None and pol.machine else _origin_of(
        pol.principal if pol is not None else None)
    _track(asyncio.create_task(run_agent_turn(
        thread_id, bot_id, text, TurnOptions(dispatch=dispatch, origin=origin))))
    return True


# tools.py lists the builtins with `available` = the feature exists on this
# install regardless of the manifest switch (so the Settings toggle can say
# "on, but not installed" instead of lying). An extension's rows bring their
# own probes (ctx.register_tools → tools.register_builtins).
tools.set_builtin_probes({
    tools.FEATURE_TO_ID["harness"]: _harness_flag_on,
    tools.FEATURE_TO_ID["studioforge"]: _studioforge_flag_on,
    tools.FEATURE_TO_ID["mail"]: _mail_flag_on,
    tools.FEATURE_TO_ID["practice"]: _practice_flag_on,
})


# --------------------------------------------------------------------------- #
# DeepSeek Harness (dsh): `dsh web` service control + default model + headless
# jobs. A headless job is code execution, so
# every surface (status included) is the operator's (use_tools:harness).
# --------------------------------------------------------------------------- #


def _require_harness(request: Request) -> None:
    if not SETTINGS.harness_enabled or _builtin_off("harness"):
        raise HTTPException(404, "Harness disabled")
    if not policy.claimed():
        raise HTTPException(403, _NO_PIN_MSG)


def _raise_for_harness_error(e: Exception):
    if isinstance(e, harness.ValidationError):
        raise HTTPException(422, str(e)) from e
    if isinstance(e, harness.HarnessBusyError):
        raise HTTPException(409, str(e)) from e
    if isinstance(e, harness.HealthTimeoutError):
        raise HTTPException(504, str(e)) from e
    raise HTTPException(502, str(e)) from e


def _harness_state_frame(job_status: dict | None = None) -> dict:
    return {"type": "harness_state", "jobs": job_status or harness.runner.status()}


def _harness_state_changed(status: dict) -> None:
    # A pane tools.yaml switched off says nothing on the socket either.
    if _shutting_down or _builtin_off("harness"):
        return
    _track(asyncio.create_task(manager.broadcast(_harness_state_frame(status))))


def _harness_sessions_changed(status: dict) -> None:
    """Push the live-session LIST to open tabs. Deliberately not the events —
    the session view polls its own endpoint for those."""
    if _shutting_down or _builtin_off("harness"):
        return
    _track(asyncio.create_task(
        manager.broadcast({"type": "harness_sessions", "sessions": status})))


async def _harness_service_status() -> dict:
    unit = await harness.unit_state(SETTINGS.harness_unit)
    healthy = await harness.health(SETTINGS.harness_port)
    return {
        "installed": harness.installed(),
        "binary": harness.resolve_binary(),
        "unit": unit,
        "healthy": healthy,
        "port": SETTINGS.harness_port,
        "url": f"http://127.0.0.1:{SETTINGS.harness_port}/",
        # Where the Web UI is framed from off the host (DISPATCH_HARNESS_REMOTE_URL);
        # null = host only, and the pane says so instead of framing loopback.
        "remote_url": SETTINGS.harness_remote_url or None,
        "home": str(harness.dsh_home()),
    }


@app.get("/api/harness/status")
async def harness_status(request: Request):
    _require_harness(request)
    st = await _harness_service_status()
    st["models"] = await asyncio.to_thread(harness.discover_models)
    st["jobs"] = harness.runner.status()
    st["sessions"] = harness_sessions.runner.status()
    return st


async def _harness_service_op(request: Request, op: str):
    _require_harness(request)
    try:
        if op == "start":
            await harness.start(SETTINGS.harness_unit, SETTINGS.harness_port)
        elif op == "stop":
            await harness.stop(SETTINGS.harness_unit)
        else:
            await harness.restart(SETTINGS.harness_unit, SETTINGS.harness_port)
    except harness.HarnessError as e:
        _raise_for_harness_error(e)
    st = await _harness_service_status()
    if not _shutting_down:
        await manager.broadcast({"type": "harness_state", "service": st})
    return st


@app.post("/api/harness/start")
async def harness_start(request: Request):
    return await _harness_service_op(request, "start")


@app.post("/api/harness/stop")
async def harness_stop(request: Request):
    return await _harness_service_op(request, "stop")


@app.post("/api/harness/restart")
async def harness_restart(request: Request):
    return await _harness_service_op(request, "restart")


@app.get("/api/harness/models")
async def harness_models(request: Request):
    """Provider/model catalog from dsh's settings.yaml + the current default."""
    _require_harness(request)
    return await asyncio.to_thread(harness.discover_models)


@app.post("/api/harness/model")
async def harness_set_model(request: Request):
    """Set `agent-default-model` (applies to the next new dsh session, Web UI
    and headless alike). Body: {provider, model}."""
    _require_harness(request)
    body = {}
    with contextlib.suppress(Exception):
        body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(422, "body must be an object")
    try:
        sel = await asyncio.to_thread(harness.set_default_model, body.get("provider"), body.get("model"))
    except harness.HarnessError as e:
        _raise_for_harness_error(e)
    models = await asyncio.to_thread(harness.discover_models)
    if not _shutting_down:
        await manager.broadcast({"type": "harness_state", "models": models})
    return {"current": sel, "models": models}


@app.get("/api/harness/jobs")
async def harness_jobs(request: Request):
    _require_harness(request)
    return {"jobs": harness.runner.jobs()}


@app.get("/api/harness/jobs/{job_id}")
async def harness_job(job_id: int, request: Request):
    _require_harness(request)
    j = harness.runner.job(job_id)
    if j is None:
        raise HTTPException(404, "no such job")
    return j


@app.post("/api/harness/jobs")
async def harness_submit_job(request: Request):
    """Run one `dsh --profile headless "<task>"`. Body: {task, cwd?}. The task
    is a single argv element (no shell); cwd must be an existing directory
    under $HOME. 409 while another job runs."""
    _require_harness(request)
    body = {}
    with contextlib.suppress(Exception):
        body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(422, "body must be an object")
    try:
        task = harness.validate_task(body.get("task"))
        cwd = harness.validate_cwd(body.get("cwd"))
        return await harness.runner.submit(task, cwd)
    except harness.HarnessError as e:
        _raise_for_harness_error(e)


@app.post("/api/harness/jobs/cancel")
async def harness_cancel_job(request: Request):
    _require_harness(request)
    try:
        return await harness.runner.cancel()
    except harness.HarnessError as e:
        _raise_for_harness_error(e)


# --------------------------------------------------------------------------- #
# DeepSeek Harness — live sessions
#
# The Jobs routes above run ONE task at a time and report it only when it ends.
# These run several at once and are readable while they go: dsh writes its
# session log incrementally, and that log is the only live signal it produces
# (stdout stays silent until the turn finishes). dsh has no resume, so a
# session is one process — stopping it is the only correction there is, and a
# stopped session is dropped from the list rather than kept as history.
#
# Full-session only, exactly like the rest of the pane: a session is arbitrary
# code execution with workspace-write.
# --------------------------------------------------------------------------- #


@app.get("/api/harness/sessions")
async def harness_sessions_list(request: Request):
    _require_harness(request)
    return harness_sessions.runner.status()


@app.post("/api/harness/sessions")
async def harness_session_launch(request: Request):
    """Launch a live session. Body: {task, cwd?, model?}.

    `model` is 'provider/model' and is applied through a per-session scratch
    DSH_HOME, never by editing the shared settings.yaml — that file belongs to
    the human-facing Model select. Omit it to use whatever the select says.
    """
    _require_harness(request)
    body = {}
    with contextlib.suppress(Exception):
        body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(422, "body must be an object")
    try:
        task = harness.validate_task(body.get("task"))
        cwd = harness.validate_cwd(body.get("cwd"))
        return await harness_sessions.runner.launch(task, cwd, body.get("model"))
    except harness.HarnessError as e:
        _raise_for_harness_error(e)


@app.get("/api/harness/sessions/{sid}")
async def harness_session_detail(sid: str, request: Request, after: int = 0):
    """One session plus its projected events. `after=<n>` returns only what is
    newer than the last event the caller saw, which is how the live view
    streams without re-shipping the whole run every second."""
    _require_harness(request)
    s = harness_sessions.runner.session(sid, after=max(0, after))
    if s is None:
        raise HTTPException(404, "no such session")
    return s


@app.post("/api/harness/sessions/{sid}/stop")
async def harness_session_stop(sid: str, request: Request):
    """Stop a session. It leaves the list immediately."""
    _require_harness(request)
    try:
        return await harness_sessions.runner.stop(sid)
    except harness_sessions.SessionNotFound as e:
        raise HTTPException(404, str(e)) from e
    except harness.HarnessError as e:
        _raise_for_harness_error(e)


@app.post("/api/harness/sessions/{sid}/dismiss")
async def harness_session_dismiss(sid: str, request: Request):
    """Drop a FINISHED session from the list (its scratch home goes with it).
    409 while it is still running — stop it instead."""
    _require_harness(request)
    try:
        return await harness_sessions.runner.dismiss(sid)
    except harness_sessions.SessionNotFound as e:
        raise HTTPException(404, str(e)) from e
    except harness.HarnessError as e:
        _raise_for_harness_error(e)


# --------------------------------------------------------------------------- #
# StudioForge control panel (the LLM rig's own web UI, embedded)
#
# DisPatch does exactly three things here: say whether the feature is on, hand
# the client the configured address, and answer "did a GET of it come back".
# What it deliberately does NOT do:
#
#   * proxy. The panel's asset paths are absolute, so a sub-path mount cannot
#     work -- but the real reason is WHO could reach the rig. Framed, the
#     client device must itself be on the rig's network; proxied, every LAN
#     device on :8765 and everything behind the Tailscale-Serve front door
#     would inherit full admin on a panel that has no password.
#   * touch the inference port, take a GPU lease, or call any mutating route.
#     A benchmark may be holding the rig; a status widget must never be able to
#     disturb it. Read-only GET of the panel URL, nothing else, ever.
#   * hold a PIN or an API key. There is no credential in this feature.
# --------------------------------------------------------------------------- #

# How long a reachability answer is reused. A repainting client (or several
# devices) must not turn a status widget into a poll of somebody else's box;
# 15s is short enough that "the rig came back" shows up promptly and long
# enough that a render loop costs one request, not hundreds.
_SF_PROBE_TTL = 15.0
_SF_PROBE_TIMEOUT = 3.0
_sf_probe: tuple[float, bool, bool | None] | None = None   # (checked_at, reachable, framable)
_sf_probe_lock = asyncio.Lock()


def _require_studioforge(request: Request) -> None:
    """404 when the feature is off or unconfigured (an install that was never
    told the panel's address must not even admit the route exists), 403 with no
    PIN (the route's use_tools:studioforge decides who). Mirrors _require_harness."""
    if (not SETTINGS.studioforge_enabled or not SETTINGS.studioforge_url
            or _builtin_off("studioforge")):
        raise HTTPException(404, "StudioForge panel disabled")
    if not policy.claimed():
        raise HTTPException(403, _NO_PIN_MSG)


def _framable(headers) -> bool:
    """Whether a browser would let us put this response in an <iframe>.

    Not a guess and not a policy of ours -- it is the two headers the browser
    itself obeys, read from the panel's own answer:

      * `X-Frame-Options: DENY` / `SAMEORIGIN` (we are never same-origin with
        the rig, so both refuse us).
      * CSP `frame-ancestors`, which SUPERSEDES X-Frame-Options where both are
        present. `'none'` refuses everyone; a source list is only satisfied by
        an origin on it, and DisPatch is served from whatever host the reader
        typed -- a value we do not know here. So any frame-ancestors that is
        not a bare wildcard is treated as a refusal: a wrong "yes" costs the
        reader a blank rectangle and no explanation, a wrong "no" costs one
        extra click on a link that is already on screen.

    Anything else (no header at all, an unparseable one) is framable, which is
    the web's own default."""
    # One reading of these headers for the whole app: tools.framable is the
    # same test for url tools' status (it used to be a copy of this body).
    return tools.framable(headers)


async def _studioforge_reachable() -> tuple[bool, float, bool | None]:
    """Plain GET of the panel URL, cached. ANY HTTP response counts as
    reachable -- a 404, a 403, a redirect all prove something is listening and
    answering, and the panel's own routing is none of our business. Only a
    transport failure (refused, DNS, timeout) is "down".

    The same response also answers the second question the pane needs: whether
    the panel permits being framed. StudioForge as shipped does NOT (it sends
    `X-Frame-Options: DENY`), so the embedded frame could only ever draw an
    empty box -- which is exactly what it did. Reading the headers here means
    the pane can say so and offer the link instead of pretending."""
    global _sf_probe
    now = time.time()
    cached = _sf_probe
    if cached and now - cached[0] < _SF_PROBE_TTL:
        return cached[1], cached[0], cached[2]
    async with _sf_probe_lock:
        cached = _sf_probe            # another caller may have filled it
        if cached and time.time() - cached[0] < _SF_PROBE_TTL:
            return cached[1], cached[0], cached[2]
        ok = False
        framable: bool | None = None
        try:
            async with httpx.AsyncClient(timeout=_SF_PROBE_TIMEOUT,
                                         follow_redirects=False) as client:
                resp = await client.get(SETTINGS.studioforge_url)
            ok = True
            framable = _framable(resp.headers)
        except Exception:
            ok = False
        _sf_probe = (time.time(), ok, framable)
        return ok, _sf_probe[0], framable


@app.get("/api/studioforge/status")
async def studioforge_status(request: Request):
    _require_studioforge(request)
    reachable, checked_at, framable = await _studioforge_reachable()
    return {"url": SETTINGS.studioforge_url,
            # Optional off-host address (DISPATCH_STUDIOFORGE_REMOTE_URL), e.g. an
            # HTTPS Tailscale Serve port, so a phone on the HTTPS front door is
            # not refused the panel as mixed content. null = none configured.
            "remote_url": SETTINGS.studioforge_remote_url or None,
            "reachable": reachable,
            # None when the panel could not be reached at all -- "we do not
            # know yet", which the pane must not read as "refused".
            "framable": framable,
            "checked_at": checked_at}


# --------------------------------------------------------------------------- #
# Emails tab: MailForge dashboard embed (see mailforge_bridge.py for why this
# is a launch-URL iframe rather than a reverse proxy).
# --------------------------------------------------------------------------- #


def _require_mail(request: Request) -> None:
    """404 when the feature is off (no MailForge UI runtime files found and
    not forced on), 403 with no PIN (the route's use_tools:mail decides who).
    Mirrors _require_harness/_require_studioforge."""
    if not SETTINGS.mail_enabled or _builtin_off("mail"):
        raise HTTPException(404, "Emails panel disabled")
    if not policy.claimed():
        raise HTTPException(403, _NO_PIN_MSG)


@app.get("/api/mail/status")
async def mail_status(request: Request):
    _require_mail(request)
    installed = mailforge_bridge.installed(SETTINGS)
    reach = await mailforge_bridge.reachable(SETTINGS) if installed else False
    live = installed and reach
    on_host = _browser_on_host(request)
    return {
        "installed": installed,
        "reachable": reach,
        # Only present once MailForge's UI has actually run at least once
        # (persisted its port + launcher key) AND is reachable right now —
        # never hand the browser a launch URL for a dead service. And only to
        # a browser on the host: MailForge binds loopback and refuses any
        # other Host, so off the host the loopback URL is a key the viewer
        # cannot use (the same reason a dead service gets none).
        "launch_url": mailforge_bridge.launch_url(SETTINGS) if (live and on_host) else None,
        # Off the host: the operator's remote address (DISPATCH_MAIL_REMOTE_URL)
        # when there is one, else nothing and `host_only` tells the pane why.
        "remote_launch_url": (mailforge_bridge.remote_launch_url(SETTINGS)
                              if (live and not on_host) else None),
        "host_only": live and not on_host and not SETTINGS.mail_remote_url,
    }


# --------------------------------------------------------------------------- #
# Clients tab: proxy onto a client-pipeline service on this computer.
# See practice_bridge.py.
# --------------------------------------------------------------------------- #


def _require_practice(request: Request) -> None:
    """404 when the feature is off (no PIN file found and not forced on), 403
    with no PIN (the route's use_tools:practice decides who). Mirrors _require_harness."""
    if not SETTINGS.practice_enabled or _builtin_off("practice"):
        raise HTTPException(404, "Clients panel disabled")
    if not policy.claimed():
        raise HTTPException(403, _NO_PIN_MSG)


_PRACTICE_PATH_RE = re.compile(r"\A[A-Za-z0-9._/-]{0,256}\Z")


@app.get("/api/practice/{path:path}", operation_id="practice_proxy_get")
@app.post("/api/practice/{path:path}", operation_id="practice_proxy_post")
async def practice_proxy(path: str, request: Request):
    _require_practice(request)
    # ".." as well: the HTTP client folds it away, and the request would leave the service's /api/.
    if not _PRACTICE_PATH_RE.match(path) or ".." in path.split("/"):
        raise HTTPException(400, "invalid path")
    body = await request.body()
    try:
        resp = await practice_bridge.proxy(
            SETTINGS, request.method, path,
            query=request.url.query,
            body=body or None,
            content_type=request.headers.get("content-type"),
        )
    except practice_bridge.UpstreamError:
        raise HTTPException(502, "Clients service is unreachable")
    return Response(content=resp.content, status_code=resp.status_code,
                     media_type=resp.content_type)


_CLIENT_ID_RE = re.compile(r"\A[A-Za-z0-9_-]{1,64}\Z")


@app.get("/api/practice-links/{client_id}", operation_id="practice_links_get")
def practice_links_get(client_id: str, request: Request):
    """DisPatch-local "site links" for one client — separate from, and never
    proxied to, the clients service (see client_links.py). Same gate as the rest
    of the Clients tab."""
    _require_practice(request)
    if not _CLIENT_ID_RE.match(client_id):
        raise HTTPException(400, "invalid client id")
    return client_links.get(client_id)


@app.put("/api/practice-links/{client_id}", operation_id="practice_links_put")
async def practice_links_put(client_id: str, request: Request):
    _require_practice(request)
    if not _CLIENT_ID_RE.match(client_id):
        raise HTTPException(400, "invalid client id")
    try:
        body = await request.json()
    except ValueError:
        raise HTTPException(400, "invalid JSON body")
    if not isinstance(body, dict):
        raise HTTPException(400, "invalid JSON body")
    try:
        row = client_links.set_link(
            client_id,
            live_url=body.get("live_url"),
            repo=body.get("repo"),
            notes=body.get("notes"),
        )
    except client_links.InvalidLink as e:
        raise HTTPException(400, str(e))
    return row


# --------------------------------------------------------------------------- #
# WebSocket
# --------------------------------------------------------------------------- #


async def _ws_bot_allowed(ws: WebSocket, bot_id: str | None, *, dispatch: bool = False) -> bool:
    """False (with an error frame) when the connection's profile may not use the character
    (``characters.may_use``: off its household list, another profile's personal one) - or,
    with ``dispatch=True`` (a turn is about to run), when a profile without
    ``dispatch_agents`` targets a character whose turns run an AGENT on the host (the
    OpenClaw backend; a direct provider is just chat)."""
    # 4.0 characters.may_use: the same rule as the roster. A turn needs a character that
    # exists; reading / archiving the socket's own thread of a deleted one does not.
    bot_row = config.resolve_bot(bot_id) if bot_id else None
    pr_ws = manager.principal_of(ws)
    if (dispatch and bot_row is not None and characters.is_agent_backed(bot_row)
            and not characters.is_personal(bot_row) and pr_ws is not None
            and not pr_ws.can(Permission.DISPATCH_AGENTS)):
        # The one thing missing is the agents permission: say so (the client offers nothing
        # to retry), the same frame extensions.may_dispatch's refusal sends below.
        msg = extensions.DISPATCH_REFUSED
        await manager.send(ws, {"type": "error", "code": "permission_denied", "message": msg,
                                "error": errors.envelope("permission_denied", message=msg),
                                "required_permission": "dispatch_agents"})
        return False
    if (bot_row is None and dispatch) or (
            bot_row is not None and not characters.may_use(bot_row, pr_ws)):
        await manager.send(ws, {"type": "error",
                                "message": "Your profile may not use that character."})
        return False
    if dispatch:
        pr = manager.principal_of(ws)
        bot = config.get_bot(bot_id) if bot_id else None
        if not extensions.may_dispatch(pr, bot):
            msg = extensions.DISPATCH_REFUSED
            await manager.send(ws, {"type": "error", "code": "permission_denied", "message": msg,
                                    "error": errors.envelope("permission_denied", message=msg),
                                    "required_permission": "dispatch_agents"})
            return False
    return True


async def _ws_thread(ws: WebSocket, thread_id: str | None, *, write: bool = True,
                     quiet: bool = False):
    """The thread, when this socket's person owns it (4.0 ownership), else None after a
    neutral "Thread not found" error frame - word for word what a thread that does not exist
    answers, so a socket learns nothing from an id it does not own. Every /ws action that
    names a thread goes through here; the character rule (``_ws_bot_allowed``) runs after it."""
    thread = await db.get_thread(thread_id) if isinstance(thread_id, str) and thread_id else None
    if thread is not None:
        ownership.remember(thread.id, thread.owner_profile_id)
        if not ownership.may_see_thread(manager.principal_of(ws), thread.owner_profile_id,
                                        write=write):
            thread = None
    if thread is None and not quiet:
        await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                "message": "Thread not found"})
    return thread


# Recently persisted client_msg_ids (WS send-ack protocol). A reconnecting
# client re-sends its pending frames unchanged; a duplicate id is re-acked
# 'ok' but never persisted twice. Bounded LRU — single user, tiny volume.
#
# THE ENTRY RECORDS WHETHER THE TURN WAS SCHEDULED, not merely that the message
# was stored. The id was marked immediately after `db.add_message` while the
# agent turn is dispatched at the very end of the handler — and everything in
# between can stall or die (the broadcast alone waits up to five seconds per
# half-dead client). A resend then matched the id, was re-acked "ok", and
# nothing ever ran: the message sat in the thread and the bot never answered.
# Recording the dispatch as its own fact lets the replay finish the job instead
# of confirming a turn that does not exist.
_ACK_SEEN: OrderedDict[str, dict] = OrderedDict()
_ACK_SEEN_CAP = 512
#: A client_msg_id is `c-<uuid>` (38 chars) from this app's composer. Anything
#: wildly longer is not one, and it would otherwise become a source_id.
_CLIENT_MSG_ID_MAX = 128


def _client_source_id(client_msg_id: str) -> str:
    """The messages.source_id under which a WS send is stored — the durable
    twin of the in-memory _ACK_SEEN dedup, keyed on the client's own id."""
    return f"ws:{client_msg_id}"


def _ack_mark(client_msg_id: str, **fields: Any) -> None:
    entry = _ACK_SEEN.get(client_msg_id) or {"scheduled": False}
    entry.update(fields)
    _ACK_SEEN[client_msg_id] = entry
    _ACK_SEEN.move_to_end(client_msg_id)
    while len(_ACK_SEEN) > _ACK_SEEN_CAP:
        _ACK_SEEN.popitem(last=False)


async def _ack(ws: WebSocket, client_msg_id: str | None,
               status: str = "ok", reason: str | None = None) -> None:
    """Ack a 'send' on the ORIGINATING connection. No client_msg_id (an old
    client) ⇒ no ack — backwards compatible. Reasons must stay short + neutral."""
    if not client_msg_id:
        return
    frame: dict = {"type": "ack", "client_msg_id": client_msg_id, "status": status}
    if reason:
        frame["reason"] = reason
    await manager.send(ws, frame)


def _turn_for_socket(ws: WebSocket, thread_id: str, bot_id: str, text: str,
                     action: str | None = None):
    """run_agent_turn for a turn a socket asked for with no options of its
    own (a retry, a resend): a quick action (the id stored on the row), the
    caller's dispatch_agents and who the caller is are carried along."""
    who = manager.principal_of(ws)
    return run_agent_turn(thread_id, bot_id, text,
                          TurnOptions(action=action or None,
                                      dispatch=extensions.caller_may_dispatch(who),
                                      origin=_origin_of(who)))


def _caller_kw(ws: WebSocket) -> dict:
    """What a regenerate carries about the socket's person: ``dispatch`` (False = an advisor
    acts on no research/handoff marker) and ``origin`` (who started the turn)."""
    who = manager.principal_of(ws)
    return {"dispatch": extensions.caller_may_dispatch(who), "origin": _origin_of(who)}


def _action_of(metadata: dict | None) -> str | None:
    """The quick-action id a stored user row was sent with, if any."""
    act = (metadata or {}).get("action")
    aid = act.get("id") if isinstance(act, dict) else None
    return aid if isinstance(aid, str) and aid else None


async def _handle_send(ws: WebSocket, data: dict) -> None:
    thread_id = data.get("thread_id")
    text = (data.get("text") or "").strip()
    cmid = data.get("client_msg_id")
    cmid = (cmid if isinstance(cmid, str) and cmid
            and len(cmid) <= _CLIENT_MSG_ID_MAX else None)
    seen = _ACK_SEEN.get(cmid) if cmid else None
    if seen is not None:
        # Reconnect resend of an already-persisted message: re-ack, don't dup.
        await _ack(ws, cmid, "ok")
        if not seen.get("scheduled") and seen.get("thread_id"):
            # Stored but never dispatched (see _ACK_SEEN). Finish the job
            # rather than confirming a turn that was never started - after the
            # same gate a fresh send passes (the id is the client's own string,
            # so the thread must be THIS socket's person's, 4.0).
            if await _ws_thread(ws, seen.get("thread_id"), quiet=True) is None:
                return
            if not await _ws_bot_allowed(ws, seen.get("bot_id"), dispatch=True):
                return
            log.warning("resend of %s: the message was stored but its turn "
                        "never ran — dispatching it now", cmid)
            seen["scheduled"] = True
            _track(asyncio.create_task(_turn_for_socket(
                ws, seen["thread_id"], seen["bot_id"], seen["text"],
                seen.get("action"))))
        return
    if cmid and await db.source_id_seen(_client_source_id(cmid)):
        # The durable half of the dedup. _ACK_SEEN is process memory: a
        # backend restart (every deploy) or 512 later sends forgot it, and a
        # frame the client's persisted outbox replayed after that — its ack
        # lost — was stored a SECOND time and started a second turn. The row
        # itself carries the client id as its source_id now, so the same
        # unique index that keeps a gateway message from landing twice keeps
        # a replayed send from landing twice.
        await _ack(ws, cmid, "ok")
        return
    if not thread_id or not text:
        await _ack(ws, cmid, "rejected", "Empty message")
        return
    if len(text) > MESSAGE_MAX_CHARS:
        await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                "message": "Message too long (max 64KB)."})
        await _ack(ws, cmid, "rejected", "Message too long")
        return
    thread = await _ws_thread(ws, thread_id)        # 4.0: the sender's own thread only
    if not thread:
        await _ack(ws, cmid, "rejected", "Thread not found")
        return
    if not await _ws_bot_allowed(ws, thread.bot_id, dispatch=True):
        await _ack(ws, cmid, "rejected", "Not allowed")
        return

    # Quick action: an id the server knows (and the operator has not hidden).
    # Every role (use_chat) - an action is only text around the message.
    action_def = None
    action_raw = data.get("action")
    if action_raw not in (None, "") and not _bot_allows_quick_actions(thread.bot_id):
        action_raw = None      # this bot opted out (`quick_actions: false`): sent as plain text
    if action_raw not in (None, ""):
        action_def = quick_actions.find(action_raw)
        if action_def is None:
            await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                    "code": "bad_action",
                                    "message": "Unknown quick action"})
            await _ack(ws, cmid, "rejected", "Unknown quick action")
            return

    # FEATURE 5 (quote/reply). An id that names no row, or one in ANOTHER
    # thread, is silently ignored rather than rejecting the whole send — same
    # "forgiving of a stale/garbled quote" treatment a bad media path gets.
    # Everything it can name here is a message in the caller's own thread.
    reply_target: MessageOut | None = None
    reply_to_raw = data.get("reply_to")
    if isinstance(reply_to_raw, str) and reply_to_raw.strip():
        candidate = await db.get_message(reply_to_raw.strip())
        if candidate is not None and candidate.thread_id == thread_id:
            reply_target = candidate

    sender = manager.principal_of(ws)
    if sender is None or not sender.is_host:
        # Copying a file off the host is host access (4.3 host tier: the Owner): everyone else keeps
        # store-resident refs (/media/<uuid>, [[doc:<id>]] - what the "＋" upload made) and
        # loses any directive pointing at a local path (_keep_uploaded_media_only).
        text = (_keep_uploaded_media_only(text) or "").strip()
        if not text:
            await _ack(ws, cmid, "rejected", "Message could not be sent")
            return
    else:
        # Persist + echo the user message immediately (ingesting any local
        # media — a blocking disk copy, so off the event loop).
        if "[[media:" in text:
            text = await asyncio.to_thread(_ingest_content_media, text)
    # Marker strip, as the persist chokepoint does it on every other path. The
    # composer went straight to db.add_message, so a typed `:react:x:` reached
    # the bubble verbatim AND left _canon_msg disagreeing with the stored text
    # (dedup then failed to recognise the message it had just written). Only an
    # assistant's markers ever FIRE; a user typing one just loses the syntax.
    if ":react:" in text.lower():
        text, _ = reactions.extract_markers(text)
        text = text.strip()
        if not text:
            await _ack(ws, cmid, "rejected", "Empty message")
            return
    # The excerpt is computed and stored NOW, on the QUOTING message, so a
    # device rendering the quote chip later needs no lookup of the original
    # — see _quote_excerpt.
    user_metadata = None
    if reply_target is not None:
        user_metadata = {
            "reply_to": reply_target.id,
            "reply_role": reply_target.role,
            "reply_excerpt": _quote_excerpt(reply_target.content),
        }
    if action_def is not None:
        user_metadata = {**(user_metadata or {}), "action": action_def.stored()}
    try:
        user_msg = await db.add_message(
            thread_id, "user", text, metadata=user_metadata,
            source_id=_client_source_id(cmid) if cmid else None)
    except sqlite3.IntegrityError:
        # Two copies of the same frame raced past source_id_seen (a
        # reconnect that overlapped the original): the first one is stored,
        # so this one is a duplicate, not an error.
        if cmid and await db.source_id_seen(_client_source_id(cmid)):
            await _ack(ws, cmid, "ok")
            return
        await _ack(ws, cmid, "rejected", "Server error — please retry")
        raise
    except Exception:
        # Neutral reason — no exception detail in any client-visible frame.
        await _ack(ws, cmid, "rejected", "Server error — please retry")
        raise
    if cmid:
        _ack_mark(cmid, thread_id=thread_id, bot_id=thread.bot_id, text=text,
                  action=action_def.id if action_def else None)
    await db.set_title_if_empty(thread_id, _title_from(text))
    msg_frame = {"type": "message", "thread_id": thread_id, "bot_id": thread.bot_id,
                 "message": user_msg.model_dump()}
    if cmid:
        # Secondary pending-clear signal (and lets other tabs ignore their own).
        msg_frame["client_msg_id"] = cmid
    # Ack BEFORE the broadcast: the message is durable at this point, and the
    # broadcast can stall up to 5s per half-dead client.
    await _ack(ws, cmid, "ok")

    # Off the reader loop, entirely.
    #
    # This function runs on the socket's receive loop, so anything awaited here
    # is time that THIS sender's next frame cannot be read. The ack above
    # already told them the message is durable, but the broadcast underneath it
    # still blocked the loop for as long as the slowest connected client took —
    # documented above as up to 5s per half-dead device. One phone that walked
    # out of range therefore added latency to the person typing.
    #
    # The publish and the agent turn go into ONE task rather than two, because
    # their ORDER is load-bearing: the reply frame must never reach a client
    # before the message it is replying to. Awaiting them in sequence inside a
    # single task preserves exactly the ordering the previous straight-line
    # code had, while giving the reader loop back immediately.
    # Read now, not inside the task: the socket may be gone by the time the
    # turn starts.
    who = manager.principal_of(ws)
    dispatch, origin = extensions.caller_may_dispatch(who), _origin_of(who)

    async def _publish_then_run() -> None:
        # The publish must not be able to cancel the turn.
        #
        # `_ack_mark(scheduled=True)` runs as soon as this task is CREATED, so
        # the reconnect-resend recovery treats the turn as dispatched from that
        # moment. If a broadcast then raised, run_agent_turn would never be
        # reached, the exception would only reach _task_done's logger, and the
        # resend path would re-ack without ever running the turn — a reply
        # silently lost. Before the publish moved off the reader loop the same
        # failure propagated before `scheduled` was set, so the resend DID
        # recover it; keeping that property is what this try/except is for.
        #
        # Both broadcasts are best-effort notifications of state that is
        # already durable in the database. The turn is not.
        try:
            await manager.broadcast(msg_frame)
            await _broadcast_thread_update(thread_id)
        except Exception:
            log.exception("publish failed for thread %s; running the turn anyway",
                          thread_id)
        await run_agent_turn(thread_id, thread.bot_id, text,
                             TurnOptions(user_msg_id=user_msg.id,
                                         reply_to=(reply_target.id
                                                   if reply_target else None),
                                         action=(action_def.id
                                                 if action_def else None),
                                         dispatch=dispatch, origin=origin))

    _track(asyncio.create_task(_publish_then_run()))
    if cmid:
        # AFTER the dispatch, so "seen" can never mean "acked but never run".
        _ack_mark(cmid, scheduled=True)


async def _handle_create_thread(ws: WebSocket, data: dict) -> None:
    bot_id = data.get("bot_id")
    if not bot_id or not config.get_bot(bot_id):
        await manager.send(ws, {"type": "error", "message": "Unknown bot_id"})
        return
    if not await _ws_bot_allowed(ws, bot_id):
        return
    thread = await db.create_thread(
        bot_id=bot_id, avatar_from_pool=True,
        owner_profile_id=ownership.for_principal(manager.principal_of(ws)))
    await manager.broadcast({"type": "thread_created", "thread": thread.model_dump()})
    if SETTINGS.greeting:
        bot = config.get_bot(bot_id)
        greeting = f"Hey! {bot.name} here {bot.emoji}. What's up?"
        await _persist_and_broadcast_message(thread.id, "assistant", greeting)


async def _handle_get_threads(ws: WebSocket, data: dict) -> None:
    bot_id = data.get("bot_id")
    if not bot_id:
        return
    if not await _ws_bot_allowed(ws, bot_id):
        return
    # 4.0: the socket's person's OWN chats with this character.
    # Paged like GET /api/threads (4.0 scale): page one unless the frame names a cursor.
    try:
        limit = max(1, min(database.THREAD_PAGE_MAX, int(data.get("limit") or database.THREAD_PAGE_DEFAULT)))
    except (TypeError, ValueError):
        limit = database.THREAD_PAGE_DEFAULT
    cursor = data.get("cursor") if isinstance(data.get("cursor"), str) else None
    try:
        rows, nxt = await _thread_page(manager.principal_of(ws), bot_id=bot_id, cursor=cursor,
                                       limit=limit)
    except HTTPException:
        return                                   # a cursor that is not ours
    await manager.send(ws, {
        "type": "threads_list", "bot_id": bot_id, "threads": rows, "next_cursor": nxt,
    })


async def _handle_get_messages(ws: WebSocket, data: dict) -> None:
    thread_id = data.get("thread_id")
    if not thread_id:
        return
    # 4.0: the socket's person's own thread.
    thread = await _ws_thread(ws, thread_id)
    if thread is None:
        return
    # A profile whose household list leaves a character out may not read its
    # threads by id either (characters.may_use).
    if not await _ws_bot_allowed(ws, thread.bot_id):
        return
    try:
        limit = max(1, min(500, int(data.get("limit") or 200)))
    except (TypeError, ValueError):
        limit = 200
    before_id = data.get("before_id")
    msgs, has_more = await db.list_messages(
        thread_id, limit=limit,
        before_id=before_id if isinstance(before_id, str) else None,
    )
    await manager.send(ws, {
        "type": "messages", "thread_id": thread_id,
        "messages": [m.model_dump() for m in msgs], "has_more": has_more,
    })


async def _handle_archive(ws: WebSocket, data: dict) -> None:
    thread_id = data.get("thread_id")
    if not thread_id:
        return
    # Archiving is a mutation: manage_history (WS_ACTION_PERMISSIONS, checked before any
    # handler runs) on the caller's own thread (_ws_thread).
    thread = await _ws_thread(ws, thread_id)
    if thread is None:
        return
    bot_id = thread.bot_id
    if not await _ws_bot_allowed(ws, bot_id):
        return
    await db.archive_thread(thread_id)
    # NOTE: the per-thread lock is intentionally KEPT. Archived threads remain
    # sendable, so dropping the lock here would let a queued send run a second
    # concurrent agent turn on the same OpenClaw session.
    await manager.broadcast({"type": "thread_deleted", "thread_id": thread_id,
                             "bot_id": bot_id, "hard": False})


# --------------------------------------------------------------------------- #
# Regenerate: a real second attempt
#
# `retry` re-sends the last user message into the SAME gateway session, so the
# agent answers a second time with its own previous reply still in front of it.
# That is "ask again while looking at your old answer", not "try again", and it
# is why a regenerate so often came back with the same reply in different
# words.
#
# A real regenerate cuts the session back to before the user's turn and re-runs
# it. On the gateway that is `sessions.rewind`. For an API bot there is nothing
# to rewind: llm_api.build_history rebuilds the request from DisPatch's own
# rows on every turn, so DELETING the trailing assistant rows IS the rewind.
#
# The superseded reply is not thrown away. It is folded into
# `metadata.alternates` on the new one so the family can page back to the
# answer they preferred, and it is put back verbatim if the second attempt
# produces nothing — losing the old answer AND failing to get a new one is the
# worst outcome available, and it is the one the naive implementation gives.
# --------------------------------------------------------------------------- #

ALTERNATES_CAP = 8


class _RewindError(Exception):
    """The session could not be cut back, so nothing may be deleted."""


def _alternate_record(msg: MessageOut) -> dict:
    """The parts of a superseded reply the pager needs.

    Deliberately not the whole row: `alternates` would otherwise nest a
    previous generation's alternates inside each entry and the blob would
    double in size on every regenerate.
    """
    meta = dict(msg.metadata or {})
    rec: dict = {"id": msg.id, "content": msg.content or "",
                 "created_at": msg.created_at}
    for key in ("model", "reasoning"):
        if meta.get(key):
            rec[key] = meta[key]
    return rec


def _is_reply_row(msg: MessageOut) -> bool:
    """An assistant row the family reads as THE answer (not working output)."""
    return msg.role == "assistant" and not (msg.metadata or {}).get("sub")


def _is_turn_row(msg: MessageOut) -> bool:
    """A row the BOT'S TURN wrote — the only kind a regenerate may supersede.

    "Everything after the last user message" was the first rule, and it
    deleted rows that were never part of the answer: a cron alert (`system`),
    an injected morning brief or a delivered run report (`origin: inject` /
    `delivery_key`), a reaction trace. Worse, an injected assistant row that
    happened to be last became THE alternate and the real previous answer was
    lost for good. Those rows now stay where they are; the fresh reply lands
    after them. An image-job placeholder also stays: its job row cascades
    away with it and a restore could not bring the job back, so a failed
    regenerate left a permanent "Generating an image…" bubble.
    """
    if msg.role != "assistant":
        return False
    meta = msg.metadata or {}
    if meta.get("origin") == "inject" or meta.get("delivery_key"):
        return False
    if meta.get("kind") == _IMAGE_JOB_KIND:
        return False
    return True


#: Threads with a regenerate / edit-and-rerun in flight. `thread.status` only
#: becomes "thinking" inside run_agent_turn, AFTER the rewind and the deletes,
#: so a double-click used to start two of these: the second one's
#: last_user_entry then found the turn BEFORE and rewound that too, and two
#: replies landed.
_regen_inflight: set[str] = set()


async def _session_leaf_entry(client, session_key: str) -> str | None:
    """The id of the newest entry in a session — the branch we are leaving.

    Read BEFORE the rewind, so a failed regenerate can put the GATEWAY's view
    back where it was and not just DisPatch's rows. A rewind leaves the old
    entries on a branch; `sessions.branches.switch` is how you walk back onto
    it.
    """
    with contextlib.suppress(Exception):
        res = await client.history_tail(session_key, limit=1)
        for m in reversed(res.get("messages") or []):
            eid = (m.get("__openclaw") or {}).get("id")
            if eid:
                return str(eid)
    return None


async def _rewind_gateway_session(bot_id: str, thread_id: str,
                                  expect_text: str, *,
                                  what: str = "Regenerate") -> tuple[str, str | None]:
    """Cut this thread's gateway session back to before its last user turn.

    Returns `(entry_id, leaf_entry_id)`, and raises `_RewindError` when the
    session cannot be rewound. The caller must then delete NOTHING: a
    regenerate that drops the old reply without rewinding is exactly the bug
    this exists to fix, with data loss added on top.
    """
    client = _gateway_client
    if client is None or not client.connected.is_set():
        raise _RewindError(f"{what} needs the gateway connection, and it is down.")
    # supports(), not a hello-frame requirement: an older gateway must still
    # serve chat. It just cannot do this one thing, and saying so is better
    # than quietly doing the old broken thing under the new button.
    if not client.supports("sessions.rewind"):
        raise _RewindError("This gateway cannot rewind a session — "
                           "use Retry to ask again.")
    bot = config.get_bot(bot_id)
    agent_id = bot.agent_id if bot is not None else bot_id
    session_key = openclaw.session_key_for(agent_id, thread_id)
    leaf = await _session_leaf_entry(client, session_key)
    try:
        found = await client.last_user_entry(session_key)
    except Exception as e:
        raise _RewindError("Could not read the session history.") from e
    if not found:
        raise _RewindError("The gateway has no user turn to rewind to.")
    entry_id, editor_text = found
    if (editor_text or "").strip() != (expect_text or "").strip():
        # A warning, not a refusal. The gateway's copy legitimately differs
        # from the stored row — `_compose_agent_text` may have prepended a
        # quote, `_resolve_doc_refs` may have expanded a file — and refusing
        # on every composed prompt would make regenerate useless. It is worth
        # a journal line because the OTHER reason the two differ is that we
        # are about to rewind the wrong turn.
        log.warning("regenerate: gateway entry %s reads %r but the stored "
                    "message is %r — rewinding to the gateway's entry",
                    entry_id, (editor_text or "")[:120], (expect_text or "")[:120])
    try:
        await client.rewind(session_key, entry_id, agent_id=agent_id)
    except Exception as e:
        raise _RewindError(f"The gateway refused to rewind: {e}") from e
    return entry_id, leaf


async def _snapshot_rows(rows: list[MessageOut]) -> list[dict]:
    """Everything needed to write a row back byte for byte.

    `source_id` is in here on purpose: it is the gateway dedup identity, it is
    deliberately absent from MessageOut, and restoring a row without it would
    let the same gateway message be delivered a second time.
    """
    out: list[dict] = []
    for m in rows:
        out.append({
            "id": m.id, "role": m.role, "content": m.content,
            "media_url": m.media_url, "metadata": m.metadata,
            "created_at": m.created_at,
            "source_id": await db.get_message_source_id(m.id),
        })
    return out


async def _restore_rows(thread_id: str, snapshot: list[dict]) -> bool:
    """Put superseded rows back exactly as they were, and say so on the wire.
    False when one could not be written (its copy in the database is then kept)."""
    bot_id = await _bot_of_thread(thread_id)
    ok = True
    for row in snapshot:
        if await db.get_message(row["id"]) is not None:
            continue                 # interrupted before it was deleted
        try:
            msg = await db.add_message(
                thread_id, row["role"], row["content"],
                media_url=row["media_url"], metadata=row["metadata"],
                msg_id=row["id"], created_at=row["created_at"],
                source_id=row["source_id"])
        except Exception:
            log.exception("could not restore message %s after a failed "
                          "regenerate", row["id"])
            ok = False
            continue
        await manager.broadcast({"type": "message", "thread_id": thread_id,
                                 "bot_id": bot_id, "message": msg.model_dump()})
    return ok


async def _tell_unanswered() -> None:
    """At start: say so in each chat whose question the last process took with it. The message
    was stored and acknowledged, so without this it simply never got an answer."""
    try:
        for thread_id in await db.take_open_turns():
            last = await db.list_messages(thread_id, limit=20)
            # A lookup's own line ("Searched the web") is not the answer.
            rows = [m for m in last[0] if not (m.metadata or {}).get("sub")]
            if not rows or rows[-1].role != "user":
                continue                      # answered after all, or the chat is gone
            await _deliver_assistant_text(
                thread_id, "DisPatch restarted before it could answer. Please send your message again.",
                metadata={"notice": {"level": "warn"}}, dedup_recent_window=False)
    except Exception:
        log.exception("startup: could not tell the chats that were waiting for an answer")


async def _recover_superseded() -> None:
    """At start: a regenerate the last process never finished (a crash, a power cut). The old
    reply was already deleted and the new one never came, so the old one goes back."""
    try:
        held_by_thread = await db.held_replies()
    except Exception:
        log.exception("startup: could not read interrupted regenerates")
        return
    for thread_id, held in held_by_thread.items():
        try:
            if await db.get_thread(thread_id) is not None:
                skip = {*held["kept"], *(r["id"] for r in held["rows"])}
                fresh = [m for m in await db.messages_after(thread_id, held["user_msg_id"])
                         if m.id not in skip]
                if not any(_is_reply_row(m) and _is_turn_row(m) for m in fresh) \
                        and not await _restore_rows(thread_id, held["rows"]):
                    continue
                log.info("startup recovery: regenerate on %s was interrupted", thread_id)
            await db.drop_held_replies(thread_id)
        except Exception:
            log.exception("could not finish an interrupted regenerate on %s", thread_id)


async def _regenerate_turn(thread_id: str, bot_id: str, user_msg: MessageOut,
                           *, text: str | None = None,
                           expect_text: str | None = None,
                           edit_to: str | None = None,
                           dispatch: bool = True, origin: str = "") -> None:
    """Rewind, drop the superseded rows, ask again, and keep the old answer.

    The order is load-bearing. The rewind happens FIRST and nothing is deleted
    until it has succeeded, so a gateway that refuses leaves the thread exactly
    as it was.

    `text` is what to send (an edit sends its new wording); `expect_text` is
    what the gateway's own copy of that turn should read, which after an edit
    is the text BEFORE it — passing the new wording would make the sanity
    check warn on every single edit-and-rerun and teach everyone to ignore it.
    `edit_to` is the new wording to STORE on `user_msg`, applied only once the
    rewind has succeeded: committing it first left the thread showing the new
    question over the answer to the old one whenever the gateway said no.

    The caller registers `thread_id` in `_regen_inflight`; this releases it.
    """
    try:
        await _regenerate_turn_inner(thread_id, bot_id, user_msg, text=text,
                                     expect_text=expect_text, edit_to=edit_to,
                                     dispatch=dispatch, origin=origin)
    finally:
        _regen_inflight.discard(thread_id)


async def _regenerate_turn_inner(thread_id: str, bot_id: str,
                                 user_msg: MessageOut, *,
                                 text: str | None, expect_text: str | None,
                                 edit_to: str | None, dispatch: bool = True,
                                 origin: str = "") -> None:
    bot = config.get_bot(bot_id)
    # Advisor bots too: both rebuild the prompt from our own rows, so there is no gateway
    # session to rewind (asking for one refused every regenerate on them).
    is_api = bool(bot is not None and (bot.api or bot.advisor))
    agent_id = bot.agent_id if bot is not None else bot_id
    session_key = openclaw.session_key_for(agent_id, thread_id)
    entry_id: str | None = None
    leaf: str | None = None
    if not is_api:
        try:
            entry_id, leaf = await _rewind_gateway_session(
                bot_id, thread_id,
                user_msg.content if expect_text is None else expect_text,
                what="Edit & re-run" if edit_to is not None else "Regenerate")
        except _RewindError as e:
            await manager.broadcast({"type": "error", "thread_id": thread_id,
                                     "bot_id": bot_id, "message": str(e)})
            return

    if edit_to is not None:
        user_msg = await _apply_message_edit(user_msg, content=edit_to)
        await _broadcast_message_update(user_msg, thread_id)

    after = await db.messages_after(thread_id, user_msg.id)
    superseded = [m for m in after if _is_turn_row(m)]
    kept_ids = {m.id for m in after if not _is_turn_row(m)}
    snapshot = await _snapshot_rows(superseded)
    # In the database before anything is deleted: the only other copy is this function's
    # memory, and a restart in the middle of the new answer lost the old one for good.
    await db.hold_replies(thread_id, user_msg.id, snapshot, sorted(kept_ids))

    # The quote rides along: a regenerated or re-run message that quoted
    # another must still read as a reply to it, or the agent answers a
    # different question than the one the family asked.
    opts = TurnOptions(user_msg_id=user_msg.id, rewind_entry=entry_id,
                       replaces=tuple(m.id for m in superseded),
                       reply_to=(user_msg.metadata or {}).get("reply_to") or None,
                       action=_action_of(user_msg.metadata), dispatch=dispatch,
                       origin=origin)
    def settle(*, stopped: bool):
        return _settle_regenerate(
            thread_id, bot_id, user_msg, superseded, snapshot, kept_ids,
            session_key=session_key, leaf=None if is_api else leaf, stopped=stopped)

    try:
        for m in superseded:
            await db.delete_message(m.id)
            await manager.broadcast({"type": "message_deleted", "thread_id": thread_id,
                                     "bot_id": bot_id, "message_id": m.id})
        await run_agent_turn(thread_id, bot_id,
                             user_msg.content if text is None else text, opts)
    except asyncio.CancelledError:
        # Stop, or a shutdown. The same settling as any other end, and one more cancel must
        # not skip it: stopping before the first word used to lose the old reply for good.
        await llm_api.finish_uncancellable(settle(stopped=True))
        raise
    except Exception:
        log.exception("regenerate turn failed (%s/%s)", bot_id, thread_id)
    await settle(stopped=False)


async def _settle_regenerate(thread_id: str, bot_id: str, user_msg: MessageOut,
                             superseded: list[MessageOut], snapshot: list[dict],
                             kept_ids: set[str], *, session_key: str, leaf: str | None,
                             stopped: bool) -> None:
    """The end of a regenerate, however its turn ended: the new reply gets the old one as an
    alternate, or, when there is no new reply, the old one goes back."""
    fresh = [m for m in await db.messages_after(thread_id, user_msg.id)
             if m.id not in kept_ids]
    replies = [m for m in fresh if _is_reply_row(m)]
    if not replies:
        # Nothing came back. Put the thread back the way it was — BOTH sides
        # of it: the rows the family could read, and the gateway branch they
        # were written from.
        if await _restore_rows(thread_id, snapshot):
            await db.drop_held_replies(thread_id)
        if leaf:
            client = _gateway_client
            if client is not None and client.supports("sessions.branches.switch"):
                with contextlib.suppress(Exception):
                    await client.switch_branch(session_key, leaf)
        await manager.broadcast(
            {"type": "error", "thread_id": thread_id, "bot_id": bot_id,
             "message": ("Stopped. The previous reply is back." if stopped
                         else "Regenerate failed — the previous reply is back.")})
        return

    await db.drop_held_replies(thread_id)
    old_replies = [m for m in superseded if _is_reply_row(m)]
    if not old_replies:
        return
    prev = old_replies[-1]
    alts = list((prev.metadata or {}).get("alternates") or [])
    alts.append(_alternate_record(prev))
    # Oldest evicted. A thread regenerated forty times must not carry forty
    # copies of its own history inside one metadata blob.
    alts = alts[-ALTERNATES_CAP:]
    updated = await db.merge_message_metadata(replies[-1].id, {"alternates": alts})
    if updated:
        await _broadcast_message_update(updated, thread_id)


async def _handle_regenerate(ws: WebSocket, data: dict) -> None:
    """Rewind the session and ask the last question again.

    ``manage_history`` (WS_ACTION_PERMISSIONS): regenerate deletes rows and rewrites an
    agent's session; `retry` (asking again in the same session) needs only ``use_chat``.
    """
    thread_id = data.get("thread_id")
    if not thread_id:
        return
    thread = await _ws_thread(ws, thread_id)
    if not thread:
        return
    if thread.status == "thinking" or thread_id in _regen_inflight:
        await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                "message": "A reply is already in progress"})
        return
    if not await _ws_bot_allowed(ws, thread.bot_id, dispatch=True):
        return
    last_user = await db.get_last_user_message(thread_id)
    if not last_user:
        await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                "message": "No message to regenerate"})
        return
    _regen_inflight.add(thread_id)
    _track(asyncio.create_task(
        _regenerate_turn(thread_id, thread.bot_id, last_user, **_caller_kw(ws))))


async def _handle_edit_rerun(ws: WebSocket, data: dict) -> None:
    """Save a new version of the LAST user message and run it again.

    Last message only, in v1, and the limit is not timidity: a rewind addresses
    a session by the entry id of a user turn, and the newest one is the only
    turn DisPatch can identify unambiguously (`last_user_entry` walks the tail
    backwards and takes the first user role). Offering it on an older message
    would mean rewinding to a turn we had guessed at.
    """
    thread_id = data.get("thread_id")
    message_id = data.get("message_id")
    content = data.get("content")
    if not thread_id or not message_id or not isinstance(content, str):
        return
    content = content.strip()
    if not content:
        await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                "message": "Message must not be empty"})
        return
    if len(content) > MESSAGE_MAX_CHARS:
        await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                "message": f"Message is too long (max "
                                           f"{MESSAGE_MAX_CHARS} characters)"})
        return
    thread = await _ws_thread(ws, thread_id)
    if not thread:
        return
    if thread.status == "thinking" or thread_id in _regen_inflight:
        await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                "message": "A reply is already in progress"})
        return
    if not await _ws_bot_allowed(ws, thread.bot_id, dispatch=True):
        return
    msg = await db.get_message(message_id)
    if not msg or msg.thread_id != thread_id or msg.role != "user":
        await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                "message": "That message cannot be re-run"})
        return
    last_user = await db.get_last_user_message(thread_id)
    if not last_user or last_user.id != msg.id:
        await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                "message": "Only the newest message can be "
                                           "edited and re-run"})
        return
    # The edit is stored INSIDE _regenerate_turn, after the rewind succeeds:
    # a refused rewind must leave the old question over its old answer.
    _regen_inflight.add(thread_id)
    _track(asyncio.create_task(
        _regenerate_turn(thread_id, thread.bot_id, msg, text=content,
                         expect_text=msg.content or "", edit_to=content,
                         **_caller_kw(ws))))


async def _handle_retry(ws: WebSocket, data: dict) -> None:
    """Re-run the agent on the last user message without creating a duplicate."""
    thread_id = data.get("thread_id")
    if not thread_id:
        return
    thread = await _ws_thread(ws, thread_id)
    if not thread or thread.status == "thinking":
        return
    if not await _ws_bot_allowed(ws, thread.bot_id, dispatch=True):
        return
    last_user = await db.get_last_user_message(thread_id)
    if not last_user:
        await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                "message": "No message to retry"})
        return
    _track(asyncio.create_task(_turn_for_socket(
        ws, thread_id, thread.bot_id, last_user.content,
        _action_of(last_user.metadata))))


async def _handle_abort(ws: WebSocket, data: dict) -> None:
    """Stop the turn a thread is waiting on: ``manage_history`` (WS_ACTION_PERMISSIONS,
    the WebSocket's equivalent of the HTTP gate) on the caller's own thread."""
    thread_id = data.get("thread_id")
    if not thread_id:
        return
    if await _ws_thread(ws, thread_id) is None:
        return
    try:
        result = await _abort_thread_turn(thread_id)
    except HTTPException as e:
        await manager.send(ws, {"type": "error", "thread_id": thread_id,
                                "message": str(e.detail)})
        return
    frame = {"type": "ack", "status": "ok", "thread_id": result["thread_id"]}
    cmid = data.get("client_msg_id")
    if isinstance(cmid, str) and cmid:
        frame["client_msg_id"] = cmid
    await manager.send(ws, frame)


WS_HANDLERS = {
    "send": _handle_send,
    "abort": _handle_abort,
    "create_thread": _handle_create_thread,
    "get_threads": _handle_get_threads,
    "get_messages": _handle_get_messages,
    "archive_thread": _handle_archive,
    "retry": _handle_retry,
    # `retry` and `regenerate` are two different things and both are kept.
    # retry re-asks inside the session the caller already has (use_chat);
    # regenerate rewinds and replaces (manage_history).
    "regenerate": _handle_regenerate,
    "edit_rerun": _handle_edit_rerun,
}


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    # CSWSH guard: browsers attach the page's Origin to a WS handshake. Reject any
    # cross-origin handshake (Origin host != our Host). Non-browser clients send no
    # Origin and are allowed (CSRF is a browser-only vector). SameSite=Lax already
    # keeps the session cookie off cross-site handshakes, so this is defense-in-depth.
    origin = ws.headers.get("origin")
    if origin:
        from urllib.parse import urlparse
        origin_host = urlparse(origin).netloc
        host = ws.headers.get("host", "")
        # A present Origin must POSITIVELY match the request Host. An empty
        # Origin host (e.g. "Origin: null") or a missing Host header cannot be
        # matched — reject rather than fall through open.
        if not origin_host or not host or origin_host != host:
            await ws.close(code=1008)
            return
    # HTTP middleware doesn't run for the websocket scope, so the same principal
    # resolution happens here: a session -> that profile; else the lock-target default
    # profile (policy.unsigned); else the socket is closed (sign in first). An install
    # nobody has claimed is open to this machine only (see auth_gate).
    cfg = auth.load()
    session = None
    claimed = policy.claimed(cfg)
    dev_tok = ws.cookies.get(policy.DEVICE_COOKIE)
    device_id = auth.device_hash(dev_tok) if dev_tok and 16 <= len(dev_tok) <= 128 else None
    if not claimed:
        # 4.3 (#2): this machine by a loopback Host name (or an opted-in open install),
        # never another site's page - the predicate the HTTP gate uses.
        if not policy.local_setup_of(ws, method="WS"):
            await ws.close(code=1008)        # nobody owns this install yet: finish setup first
            return
        principal = policy.open_principal()
    else:
        session = auth.get_session(ws.cookies.get(COOKIE_NAME))
        principal = policy.for_session(session, device_id)
        if principal is None:
            session = None
            # 4.0: the lock-target default profile, or nobody (sign in first).
            principal = policy.unsigned(cfg)
            if principal is None:
                await ws.close(code=1008)
                return
    await manager.connect(ws, token=(session.token if session else None), principal=principal)
    try:
        bots = characters.visible_bots(principal, config.load_bots())   # this profile's rail
        # 4.0 scale: the first page of this profile's OWN threads (every character, pinned
        # first) and the cursor for the next one - never all of them. Best effort: a failure
        # here leaves the client to ask GET /api/threads.
        try:
            first, next_cursor = await _thread_page(principal)
        except Exception:
            log.warning("hello: the first thread page failed", exc_info=True)
            first, next_cursor = [], None
        await ws.send_json({
            "type": "hello",
            "bots": [b.to_dict() for b in bots],
            "role": principal.role,
            "profile": people_api.public_profile(principal.profile),
            "threads": first,
            "next_cursor": next_cursor,
        })
        while True:
            data = await ws.receive_json()
            mtype = data.get("type")
            # A session that idle-expires ends the socket: tell the client so it
            # reconnects (as whoever an unsigned device is now). A ping is NOT
            # activity (so idle genuinely expires); real actions slide the window.
            if session is not None:
                live = auth.get_session(session.token)
                fresh = policy.for_session(live, device_id) if live is not None else None
                if fresh is None:
                    with contextlib.suppress(Exception):
                        await ws.send_json({"type": "locked"})
                    break
                if (fresh.role != principal.role or fresh.permissions != principal.permissions
                        or fresh.profile is not principal.profile):
                    # A role / grant change applies at once, and so does anything else in the
                    # profile's row (its household list): the same row is the same object.
                    principal = fresh
                    manager.set_principal(ws, principal)
                if mtype != "ping":
                    auth.touch_session(session.token)
                if mtype in ("active", "send"):
                    auth.note_user_activity(session.token)   # 4.4: genuine use (idle_due)
            elif principal.kind == "open" and policy.claimed():
                # A token-less open connection (opened before the install was
                # claimed) and an owner exists now - make the client reconnect.
                # NOT with a "locked" frame: the tab that just claimed the
                # install holds the new Admin's cookie, and the client answers
                # "locked" by POSTing /api/auth/lock - which signed the first Admin
                # out at the first ping after setup. A plain close (1012) makes the
                # client reconnect, and the handshake then decides who it is.
                with contextlib.suppress(Exception):
                    await ws.close(code=1012)
                break
            elif principal.via == "default":
                # The lock-target default profile has no session to re-read, so the profile
                # was a snapshot from the handshake: the lock target changing, the profile
                # being disabled or edited never reached a socket that stays open for days.
                # Resolve it again; a different answer (or none) ends the socket.
                fresh = policy.unsigned()
                if fresh is None or fresh.profile_id != principal.profile_id:
                    with contextlib.suppress(Exception):
                        await ws.send_json({"type": "locked"})
                    break
                if fresh.role != principal.role or fresh.permissions != principal.permissions:
                    principal = fresh
                    manager.set_principal(ws, principal)
            if mtype == "ping":
                await manager.send(ws, {"type": "pong"})
                continue
            if mtype == "active":
                # 4.3: the page says a person is using it (reading, scrolling) without
                # sending anything. The touch above (any non-ping frame) is the whole point.
                continue
            handler = WS_HANDLERS.get(mtype)
            if handler:
                ws_req = route_policy.ws_action_requirement(mtype) or policy.Requirement()
                verdict = policy.authorize(principal, ws_req)
                if not verdict.allowed:
                    await manager.send(ws, {
                        "type": "error", "thread_id": data.get("thread_id"),
                        "message": verdict.detail, "code": verdict.code,
                        "error": errors.envelope(verdict.code, message=verdict.detail),
                        "client_msg_id": data.get("client_msg_id")})
                    continue
                # One bad statement must not tear down the whole connection:
                # log, send a NEUTRAL error frame (no exception detail) and keep the
                # receive loop alive.
                try:
                    await handler(ws, data)
                except WebSocketDisconnect:
                    # The handler's own send can surface a disconnect mid-turn;
                    # swallowing it would keep looping on a dead socket.
                    raise
                except Exception:
                    log.exception("ws handler %r failed", mtype)
                    with contextlib.suppress(Exception):
                        await manager.send(ws, {
                            "type": "error", "thread_id": data.get("thread_id"),
                            "message": "Server error — please retry.",
                        })
            else:
                await manager.send(ws, {"type": "error", "message": f"Unknown type: {mtype}"})
    except WebSocketDisconnect:
        pass
    except Exception as e:  # pragma: no cover - defensive
        if _ws_already_gone(ws, e):
            # The client went away under us (a send to a dead socket marks the
            # app side DISCONNECTED, and the next receive raises "WebSocket is
            # not connected"). That is a disconnect, not a server fault --
            # logged as a traceback it read as one during triage.
            log.info("websocket closed mid-exchange: %s", e)
        else:
            log.exception("websocket error")
    finally:
        await manager.disconnect(ws)


def _ws_already_gone(ws: WebSocket, exc: BaseException) -> bool:
    """True when ``exc`` only says the socket had already closed."""
    from starlette.websockets import WebSocketState
    return (isinstance(exc, RuntimeError)
            and (ws.application_state != WebSocketState.CONNECTED
                 or ws.client_state != WebSocketState.CONNECTED))


# --------------------------------------------------------------------------- #
# Extensions (app/extensions.py, docs/extensions.md) — installed add-ons such
# as DisPatch Voice. The host itself is generic; below is the part only main
# can do: a turn submitted, speculated, aborted or annotated on an extension's
# behalf goes through exactly the persist / broadcast / run_agent_turn path a
# typed message takes. The host's gate refuses a cross-origin page and any
# thread the caller does not own (or whose character it may not use) before
# anything here can run; every turn asks characters.may_use for the thread owner.
# --------------------------------------------------------------------------- #


#: Extension turns in flight per thread: (task, user message id). A turn is
#: the task that publishes the transcript and then runs it (run_agent_turn).
_ext_turns: dict[str, list[tuple[asyncio.Task, str]]] = defaultdict(list)
#: The live speculative run per thread (advisor / API bots only).
_speculations: dict[str, Any] = {}
#: Host-side counters an extension may read (ctx.counters).
_ext_counters: dict[str, int] = defaultdict(int)
#: How long abort_turn waits for a cancelled turn to finish persisting the
#: spoken prefix before it answers without a row id.
_ABORT_SETTLE_S = 5.0
#: The gateway path's bound: the add-on awaits abort_turn before
#: note_heard, and its "heard ≤ 1.5 s after barge_in" budget needs a short
#: answer; past it the row id is None and the add-on defers to stream_done.
_ABORT_GATEWAY_SETTLE_S = 1.5


def _clean_spoken_text(text: str) -> str:
    """A transcript is words: strip anything directive-shaped, so a spoken
    message can never ingest a local file, reference a doc or fire a reaction."""
    text = (_strip_media_text(text) or "").strip()[:MESSAGE_MAX_CHARS]
    if ":react:" in text.lower():
        text, _ = reactions.extract_markers(text)
        text = text.strip()
    return text


async def _last_message_id(thread_id: str) -> str | None:
    rows, _ = await db.list_messages(thread_id, limit=1)
    return rows[-1].id if rows else None


def _turn_running(thread_id: str) -> bool:
    holder = _turn_holder.get(thread_id)
    return holder is not None and not holder.done()


async def _discard_run(run: Any) -> None:
    try:
        await run.discard()
    except Exception:
        log.exception("ext: discarding a speculative run failed")


def _thread_owner_may_use(thread) -> bool:
    """May the thread's OWNER use its character (``characters.may_use``)? An extension turn
    is told no caller; its socket's person is the thread owner (the socket's ownership
    check), so the owner is who the character rule is asked about. An open install: yes."""
    bot = config.get_bot(thread.bot_id)
    if bot is None:
        return False
    if not policy.claimed():
        return True
    owner = ownership.effective_owner(thread.owner_profile_id)
    prof = accounts.get_profile(owner) if owner else None
    if prof is None or prof.disabled:
        return False
    return characters.may_use(bot, policy.profile_principal(prof))


async def _ext_submit_turn(ext_id: str, thread_id: str, text: str, *,
                           instructions: Any = None, thinking: str | None = None,
                           metadata: dict | None = None, prefetched: Any = None) -> str | None:
    """A spoken (or otherwise extension-made) message, sent exactly like a
    typed one: same persist, same broadcast, same run_agent_turn — so it lands
    in the thread and any bot type answers. The user row is broadcast BEFORE
    the turn task exists: cancelling a queued turn (merge, undo, a newer
    question) must never leave a row every other screen missed."""
    thread = await db.get_thread(thread_id)
    if not thread:
        raise ValueError("thread not found")
    if not _thread_owner_may_use(thread):
        # 4.0: every turn entry point asks characters.may_use for the
        # thread's owner (the socket's person by construction).
        if prefetched is not None:
            await _discard_run(prefetched)
        bot_now = config.get_bot(thread.bot_id)
        if bot_now is not None and characters.is_agent_backed(bot_now):
            raise PermissionError(extensions.DISPATCH_REFUSED)
        raise PermissionError("Your profile may not use that character.")
    text = _clean_spoken_text(text)
    if not text:
        if prefetched is not None:
            if _speculations.get(thread_id) is prefetched:
                _speculations.pop(thread_id, None)
            await _discard_run(prefetched)
        return None
    adopted = None
    if prefetched is not None:
        live = _speculations.get(thread_id) is prefetched
        if live:
            _speculations.pop(thread_id, None)
        # Adopt only when nothing moved under the prompt: the thread's last
        # message is still the one the speculative prompt was built after, no
        # turn holds the thread, and the run was not discarded meanwhile
        # (rule 4). Otherwise it answered a stale thread — drop it, submit fresh.
        usable = getattr(prefetched, "usable", None)
        if (live and not _turn_running(thread_id)
                and (usable is None or usable())
                and await _last_message_id(thread_id) == getattr(prefetched, "head_id", None)):
            adopted = prefetched
            _ext_counters["speculation_adopted"] += 1
        else:
            _ext_counters["speculation_stale"] += 1
            with contextlib.suppress(Exception):
                prefetched.stale = True
            await _discard_run(prefetched)
    if (extensions.runs_agent(config.get_bot(thread.bot_id))
            and extensions.turn_dispatch_refused(thread_id)):
        # The typed /ws rule (_ws_bot_allowed dispatch=True) for a spoken or typed voice
        # turn: a profile without dispatch_agents has a socket on this thread, and its
        # character runs an agent on the host. Refused = no row, no turn; the extension's
        # submit raises (the voice add-on says it could not send).
        if adopted is not None:
            await _discard_run(adopted)
        log.info("ext %s: turn on %s refused - the caller may not run agents", ext_id, thread_id)
        raise PermissionError(extensions.DISPATCH_REFUSED)
    meta = dict(metadata) if isinstance(metadata, dict) else {ext_id: True}
    user_msg = await db.add_message(thread_id, "user", text, metadata=meta or None)
    await db.set_title_if_empty(thread_id, _title_from(text))
    frame = {"type": "message", "thread_id": thread_id, "bot_id": thread.bot_id,
             "message": user_msg.model_dump()}
    turn_opts = TurnOptions(user_msg_id=user_msg.id, voice=instructions,
                            thinking=thinking or None, prefetched=adopted,
                            # A caller without dispatch_agents has a socket on this thread:
                            # an advisor's research/handoff markers are not acted on.
                            dispatch=not extensions.turn_dispatch_refused(thread_id),
                            # Whose socket this is (never what the extension says).
                            origin=(ORIGIN_PERSON if extensions.person_on_thread(thread_id)
                                    else ""))
    try:
        await manager.broadcast(frame)
        await _broadcast_thread_update(thread_id)
    except Exception:
        log.exception("ext: publish failed for thread %s; running the turn anyway", thread_id)
    task = asyncio.create_task(run_agent_turn(thread_id, thread.bot_id, text, turn_opts))
    _track(task)
    entry = (task, user_msg.id)
    _ext_turns[thread_id].append(entry)

    def _forget(_t, tid=thread_id, e=entry) -> None:
        lst = _ext_turns.get(tid)
        if lst and e in lst:
            lst.remove(e)
        if not lst:
            _ext_turns.pop(tid, None)

    task.add_done_callback(_forget)
    return user_msg.id


async def _ext_speculate_turn(thread_id: str, text: str, *, instructions: Any = None,
                              thinking: str | None = None) -> Any:
    """Start the model call before the turn is committed (voice chat's
    speculative start). Advisor and API bots only — a gateway agent runs
    tools, and a speculative run must never act. Persists and broadcasts
    nothing (the backend's own contract); refused while a real turn holds the
    thread; a second call discards the first."""
    thread = await db.get_thread(thread_id)
    bot = config.get_bot(thread.bot_id) if thread else None
    backend = extensions.bot_backend_of(bot)
    if (bot is None or backend not in ("advisor", "api") or _turn_running(thread_id)
            or not _thread_owner_may_use(thread)):
        return None
    old = _speculations.pop(thread_id, None)
    if old is not None:
        await _discard_run(old)
    text = _clean_spoken_text(text)
    fn = getattr(advisor if backend == "advisor" else llm_api, "speculate", None)
    if not text or fn is None:
        return None
    kw = {"voice": instructions} if instructions is not None else {}
    if backend == "advisor" and extensions.turn_dispatch_refused(thread_id):
        kw["dispatch"] = False          # the prompt the adopting turn will build (no markers)
    try:
        run = await fn(thread_id, bot.id, text, **kw)
    except Exception:
        log.exception("ext: speculation failed to start on %s", thread_id)
        return None
    if run is None:
        return None
    if _turn_running(thread_id):          # a real turn took the thread meanwhile
        await _discard_run(run)
        return None
    _speculations[thread_id] = run
    return run


async def _partial_row_after(thread_id: str, user_msg_id: str | None, *,
                             interrupted_only: bool) -> str | None:
    """The assistant row an interrupted turn left behind: the newest one after
    the user row it answered (marked voice_heard.interrupted when the direct
    backend persisted it)."""
    if not user_msg_id:
        return None
    rows = await db.messages_after(thread_id, user_msg_id)
    for m in reversed(rows):
        if m.role != "assistant" or (m.metadata or {}).get("sub"):
            continue
        heard = (m.metadata or {}).get("voice_heard")
        if interrupted_only and not (isinstance(heard, dict) and heard.get("interrupted")):
            continue
        return m.id
    return None


async def _ext_abort_turn(thread_id: str, *, keep_partial: bool = True) -> str | None:
    """Stop what this thread is waiting on (barge-in, merge, undo, cancel):
    the live speculation, every extension turn still QUEUED behind the thread
    lock (cancelled outright, so it never runs) and the one RUNNING — an API
    or advisor turn by cancelling its task, a gateway turn through the
    gateway's abort.

    ``keep_partial=True`` (an interruption): the direct backends persist the
    visible text streamed so far as the assistant row (voice_heard
    {interrupted: true}) and its id is returned; for a gateway turn, the id of
    whatever the gateway's abort left in the thread (None when nothing).
    ``keep_partial=False`` (a merge / addendum): nothing is persisted, None.

    A turn the extension did NOT start (someone typed into the same thread)
    is stopped only on an interruption (``keep_partial=True``):
    the voice session is speaking its reply, so "stop" means it too. A merge
    never touches a turn it does not own."""
    run = _speculations.pop(thread_id, None)
    if run is not None:
        await _discard_run(run)
    holder = _turn_holder.get(thread_id)
    entries = [(t, uid) for t, uid in _ext_turns.get(thread_id, []) if not t.done()]
    running = next(((t, uid) for t, uid in entries if t is holder), None)
    for t, _uid in entries:
        if running is None or t is not running[0]:
            t.cancel()
    thread = await db.get_thread(thread_id)
    bot = config.get_bot(thread.bot_id) if thread else None
    foreign = (holder if running is None and keep_partial and holder is not None
               and not holder.done() else None)
    if bot is not None and (bot.api or bot.advisor):
        if running is None and foreign is None:
            return None
        task, uid = running if running is not None else (foreign, None)
        # The backend half of the cancel rule lives with the backends
        # (llm_api.cancel_direct_turn: sets the keep-partial flag their
        # CancelledError path reads, cancels, waits, returns the row).
        cancel = getattr(llm_api, "cancel_direct_turn", None)
        if cancel is not None:
            row_id = await cancel(task, thread_id, keep_partial=keep_partial)
        else:
            task.cancel()
            await asyncio.wait({task}, timeout=_ABORT_SETTLE_S)
            row_id = None
        if not keep_partial:
            return None
        return row_id or await _partial_row_after(thread_id, uid, interrupted_only=True)
    if running is not None or foreign is not None or holder is None or holder.done():
        with contextlib.suppress(HTTPException):
            await _abort_thread_turn(thread_id)
    if not keep_partial or running is None:
        return None
    task, uid = running
    await asyncio.wait({task}, timeout=_ABORT_GATEWAY_SETTLE_S)
    return await _partial_row_after(thread_id, uid, interrupted_only=False)


#: The delivery identities of a direct turn's own reply rows (llm_api.
#: reply_source_id and the advisor's keep-partial row) — never a request's
#: card, report or notice (``advisor:<rid>:<phase>``), never a gateway row.
_DIRECT_REPLY_SOURCE_RE = re.compile(
    r"^(?:api:[0-9a-f]{32}|advisor:[0-9a-f]{32}|advisor:partial:\S+)$")


async def _retract_direct_replies(thread_id: str, user_msg_id: str) -> None:
    """Delete the API/advisor reply rows that answered `user_msg_id` (the
    assistant rows after it, up to the next user row) and tell the clients."""
    try:
        rows = await db.messages_after(thread_id, user_msg_id)
    except Exception:
        log.exception("ext: could not list the replies to %s", user_msg_id)
        return
    bot_id = None
    for m in rows:
        if m.role == "user":
            break
        if m.role != "assistant":
            continue
        sid = await db.get_message_source_id(m.id)
        if not sid or not _DIRECT_REPLY_SOURCE_RE.match(sid):
            continue
        await db.delete_message(m.id)
        if bot_id is None:
            bot_id = await _bot_of_thread(thread_id)
        await manager.broadcast({"type": "message_deleted", "thread_id": thread_id,
                                 "bot_id": bot_id, "message_id": m.id})


async def _ext_retract(thread_id: str, message_id: str, *,
                       only_metadata_key: str = "voice") -> None:
    """Turn merge / undo: take back a user row the extension made. Only a user
    row of this thread whose metadata carries ``only_metadata_key`` qualifies.
    A thread title taken from it is cleared, so the merged utterance (or the
    next message) names the thread instead. An API/advisor reply that already
    answered it is deleted with it (``_retract_direct_replies``)."""
    msg = await db.get_message(message_id)
    if (msg is None or msg.thread_id != thread_id or msg.role != "user"
            or not (msg.metadata or {}).get(only_metadata_key)):
        return
    # A question taken back takes its direct-backend answer with it (review
    # T2 #3): a reply that landed before the merge — an API bot's reply is
    # written whole and then held by the voice session's merge window — would
    # otherwise stay in the thread answering a deleted question, and the next
    # prompt's history would present it as heard.
    await _retract_direct_replies(thread_id, message_id)
    await db.delete_message(message_id)
    thread = await db.get_thread(thread_id)
    if thread is not None and thread.title and thread.title == _truncate(msg.content, 50):
        await db.rename_thread(thread_id, "")
        await _broadcast_thread_update(thread_id)
    await manager.broadcast({"type": "message_deleted", "thread_id": thread_id,
                             "bot_id": await _bot_of_thread(thread_id),
                             "message_id": message_id})


async def _ext_replies_after(thread_id: str, after_id: str) -> list[tuple[str, str]] | None:
    """Assistant replies after ``after_id``; None when that id is not a
    message of this thread (the voice session then tries its next id)."""
    msg = await db.get_message(after_id)
    if msg is None or msg.thread_id != thread_id:
        return None
    rows = await db.messages_after(thread_id, after_id)
    return [(m.id, m.content) for m in rows
            if m.role == "assistant" and not (m.metadata or {}).get("sub")]


async def _ext_note_heard(thread_id: str, message_id: str, *, heard_upto: int,
                          heard_text: str, unheard_text: str) -> bool:
    """Record how much of a spoken reply the listener heard before they
    interrupted: ``metadata.voice_heard`` {upto (a source offset into the
    stored content), interrupted, heard ≤ 160, unheard ≤ 240}, merged into
    what the row already carries, then a ``message_update`` so the chat can
    mark it. False for an unknown or provisional id (the session retries
    after stream_done)."""
    msg = await db.get_message(message_id)
    if msg is None or msg.thread_id != thread_id or msg.role != "assistant":
        return False
    try:
        upto = int(heard_upto)
    except (TypeError, ValueError):
        upto = 0
    upto = max(0, min(upto, len(msg.content or "")))
    cur = (msg.metadata or {}).get("voice_heard")
    merged = {**(cur if isinstance(cur, dict) else {}), "upto": upto, "interrupted": True,
              "heard": str(heard_text or "")[:160], "unheard": str(unheard_text or "")[:240]}
    fresh = await db.merge_message_metadata(message_id, {"voice_heard": merged})
    if fresh is None:
        return False
    await _broadcast_message_update(fresh, thread_id)
    return True


EXT_HOOKS = extensions.Hooks(
    db=lambda: db,
    manager=lambda: manager,
    cookie_name=COOKIE_NAME,
    app_version=app.version,
    submit_turn=lambda *a, **kw: _ext_submit_turn(*a, **kw),
    speculate_turn=lambda *a, **kw: _ext_speculate_turn(*a, **kw),
    abort_turn=lambda *a, **kw: _ext_abort_turn(*a, **kw),
    retract_message=lambda *a, **kw: _ext_retract(*a, **kw),
    replies_after=lambda *a, **kw: _ext_replies_after(*a, **kw),
    note_heard=lambda *a, **kw: _ext_note_heard(*a, **kw),
    counters=lambda: dict(_ext_counters),
)
# Discovery + handshake + setup; never raises (a broken add-on is a state in
# GET /api/extensions and in Settings → Voice, not a failed boot).
extensions.mount_all(app, EXT_HOOKS)


# --------------------------------------------------------------------------- #
# Static frontend (mounted last so it doesn't shadow /api or /ws)
# --------------------------------------------------------------------------- #


# The one directive in index.html's meta CSP that has to know about site
# configuration. The StudioForge pane asks "can THIS device reach the rig"
# with a no-cors fetch before it loads the frame -- reachability depends on the
# viewing device's network, so it cannot be read off the hostname, and it
# cannot be read off the iframe either (onload fires for the browser's own
# error page, and the document is cross-origin and unreadable). `connect-src
# 'self' ws: wss:` blocks that fetch, so the configured ORIGIN (never the full
# URL) is spliced in at serve time. Widening by one operator-chosen origin, and
# only when the feature is on -- an install with it off gets the shipped file
# byte-for-byte, via the FileResponse below.
_CSP_CONNECT_SRC = "connect-src 'self' ws: wss:;"


def _studioforge_origin() -> str:
    # tools.yaml switching the pane off (`studioforge-panel: enabled: false`)
    # also takes its origin back out of the shell CSP.
    if (not (SETTINGS.studioforge_enabled and SETTINGS.studioforge_url)
            or _builtin_off("studioforge")):
        return ""
    from urllib.parse import urlsplit
    out = []
    # The optional off-host address is probed from a phone the same way, so it
    # is spliced in beside the primary one (never the full URL either).
    for raw in (SETTINGS.studioforge_url, SETTINGS.studioforge_remote_url):
        if not raw:
            continue
        u = urlsplit(raw)
        if u.scheme and u.netloc:
            o = f"{u.scheme}://{u.netloc}"
            if o not in out:
                out.append(o)
    return " ".join(out)


@app.get("/")
async def index():
    index_file = FRONTEND_DIR / "index.html"
    if not index_file.exists():
        return JSONResponse({"error": "frontend not built"}, status_code=404)
    origin = _studioforge_origin()
    if origin:
        html = index_file.read_text(encoding="utf-8")
        if _CSP_CONNECT_SRC in html:
            html = html.replace(
                _CSP_CONNECT_SRC,
                f"connect-src 'self' ws: wss: {origin};", 1)
            return HTMLResponse(html)
        # The directive moved or was reformatted: serve the file unchanged
        # rather than an app with a half-applied policy. The pane then reports
        # "not reachable from this device" -- wrong, but honest and inert.
        log.warning("index.html connect-src directive not found; "
                    "StudioForge client probe will be blocked by CSP")
    return FileResponse(index_file)


# /media → user-uploaded images;  /static → app assets, avatars, vendor libs.
MEDIA_DIR.mkdir(parents=True, exist_ok=True)
# Operator dashboard (admin-only; the router carries its own fail-closed
# dependency, so it does not rely on auth_gate having run).
app.include_router(dashboard_routes.router)
# Local Viewer: /local/file/* + /api/local/*. The router carries its own
# full-access gate (localview._require_full_access), and _signed_out_blocked bars
# the prefixes one layer earlier — both, deliberately.
app.include_router(localview.router)
# Tools: /api/tools* + /tools/<id>/* (static pages from <DATA_DIR>/tools.yaml).
# Each handler decides operator vs use_tools holder itself; the route table bars
# refresh + the write path one layer earlier (manage_plugins); /tools/_t/ frame
# tickets pass the auth gate and are their own lock.
app.include_router(tools.router)
app.include_router(plugins_api.router)   # Settings -> Plugins (operator only)

# settings store, connections, characters, starter packs, first-run wizard, backups.
from . import (  # noqa: E402  (one line per router)
    backup_api,
    characters_api,
    connections_api,
    image_spend_api,
    invariants_api,
    kits_api,
    settings_api,
    wizard_api,
)

app.include_router(settings_api.router)
app.include_router(image_spend_api.router)   # today's picture spending vs the daily caps (Settings)
app.include_router(connections_api.router)
app.include_router(characters_api.router)
app.include_router(kits_api.router)       # 4.1 managed bots (route_policy.py declares each)
app.include_router(invariants_api.router)  # 4.2 data invariants (GET /api/health/invariants)
app.include_router(wizard_api.router)
app.include_router(backup_api.router)

# 4.0 chat-first profiles: profile lifecycle, AI build and maintenance
#. Foundation included each router once, empty; the packages add routes to
# them (and declare each in route_policy.py) without editing this file.
from . import (  # noqa: E402  (one line per router)
    bot_builder_api,
    maintenance,
    maintenance_api,
    profiles_api,
)

app.include_router(profiles_api.router)
app.include_router(bot_builder_api.router)
app.include_router(maintenance_api.router)

# Settings UI rework: "what is set up", web search providers, pool picture sources. The routes
# and their locks are declared now (route_policy.py); the packages fill the handler bodies.
from . import pool_pictures_api, search_api, setup_overview_api  # noqa: E402  (one line per router)

app.include_router(setup_overview_api.router)   # GET /api/setup/overview
app.include_router(search_api.router)           # /api/search/providers, /api/search/test
app.include_router(pool_pictures_api.router)    # /api/pool-pictures/{sources,preview,test}

from . import bot_rigs_api  # noqa: E402

app.include_router(bot_rigs_api.router)         # a bot's talking character (.../rig)

# --------------------------------------------------------------------------- #
# "Works with DisPatch" (2.3.7): app/catalog.yaml + live status, and posting a
# setup guide on demand.
# --------------------------------------------------------------------------- #


def _probe_chat(_: str) -> tuple[str, str]:
    # Household bots only: the catalog names them to Admins, and a profile's own bots are
    # nobody else's business (privacy matrix).
    bots = [b for b in config.load_bots() if not characters.is_personal(b)]
    direct = [b for b in bots if config.is_direct(b) and config.direct_connected(b)]
    legacy = [b for b in bots if b.api]
    if direct or legacy:
        names = ", ".join(b.name for b in (direct + legacy)[:3])
        return "connected", names
    return "not_configured", "No bot is connected to an AI yet"


def _probe_image_api(_: str) -> tuple[str, str]:
    cfg = image_providers.load_config()
    if not image_providers.api_selected(cfg):
        return "not_configured", ""
    preset = image_providers.PRESET_BY_ID[image_providers.provider_id(cfg)]
    if not _image_jobs_flag_allows():
        return "installed", "Switched off by DISPATCH_IMAGE_JOBS"
    try:
        res = image_providers.resolve(cfg)
    except image_jobs.ImageJobError as e:
        return "installed", e.message
    return "connected", f"{preset.label} ({res.model})"


def _probe_image_server(_: str) -> tuple[str, str]:
    pools = reactions.image_cli_state() == reactions.IMAGE_CLI_OK
    if _image_server_configured():
        return "connected", "Pools: image CLI found" if pools else ""
    if pools:
        return "installed", "Image CLI found for pools; no MCP server for chat pictures"
    return "not_configured", ""


def _probe_studioforge(_: str) -> tuple[str, str]:
    if studioforge_available():
        return "connected", "Control panel tab on"
    return "not_configured", ""


def _probe_openclaw(_: str) -> tuple[str, str]:
    if _agent_backend_available():
        return "connected", ""
    return "not_configured", "Agent bots cannot answer until OpenClaw is reachable"


def _voice_ext():
    return next((e for e in extensions.registry() if e.id == "voice"), None)


def _probe_voice(_: str) -> tuple[str, str]:
    ext = _voice_ext()
    if ext is None:
        return "not_configured", ""
    if ext.state == "ok":
        return "connected", f"Version {ext.version}" if ext.version else ""
    return "installed", ext.state


def _probe_voice_rig(_: str) -> tuple[str, str]:
    if _voice_ext() is None:
        return "not_configured", "Needs the voice add-on first"
    try:
        doc = yaml.safe_load((config.DATA_DIR / "voice.yaml").read_text(encoding="utf-8")) or {}
    except (OSError, yaml.YAMLError):
        doc = {}
    rig = doc.get("rig") if isinstance(doc, dict) else None
    if isinstance(rig, dict) and rig.get("enabled"):
        return "connected", ""
    return "not_configured", "The add-on is using this machine for speech"


def _probe_infoforge(_: str) -> tuple[str, str]:
    have = shutil.which("infoforge") is not None
    using = [b.name for b in config.load_bots()
             if not characters.is_personal(b) and isinstance((b.advisor or {}).get("lookup"), dict)]
    if have and using:
        return "connected", ", ".join(using[:3])
    if have:
        return "installed", "No bot has advisor.lookup set"
    if using:
        return "not_configured", "A bot has advisor.lookup but the infoforge command is missing"
    return "not_configured", ""


def _probe_mail(_: str) -> tuple[str, str]:
    return ("connected", "") if mail_available() else ("not_configured", "")


def _probe_livetools(_: str) -> tuple[str, str]:
    return (("connected", "On") if tools.livetools_enabled()
            else ("installed", "Switched off install-wide"))


def _probe_tool(tool_id: str) -> tuple[str, str]:
    for row in tools.list_out(True):
        if row.get("id") == tool_id:
            return "connected", ""
    return "not_configured", ""


_CATALOG_PROBES = {
    "chat": _probe_chat, "image_api": _probe_image_api,
    "image_server": _probe_image_server, "studioforge": _probe_studioforge,
    "openclaw": _probe_openclaw, "voice": _probe_voice, "voice_rig": _probe_voice_rig,
    "infoforge": _probe_infoforge, "mail": _probe_mail, "livetools": _probe_livetools,
    "tool": _probe_tool,
}


@app.get("/api/plugins/catalog", dependencies=[Depends(_require_operator)])
async def plugins_catalog():
    """The companion catalog with live status. No network calls, no paths."""
    rows = await asyncio.to_thread(catalog.resolve, _CATALOG_PROBES)
    return {"entries": rows, "guides": sorted(firstrun.GUIDES)}


@app.post("/api/guide/seed")
async def guide_seed(request: Request, name: str, force: bool = False):
    """Post one setup-guide thread on Atlas now (existing installs never
    auto-seed). 404 unknown guide / no Atlas; 409 already posted.

    The operator, or an on-box process over loopback (an install script or the
    operator's own shell): the thread it writes is fixed text shipped with the
    app, so the machine surface can add a guide but never choose its content.
    `force` stays operator-only."""
    machine = policy.of(request).machine
    if not machine:
        _require_operator(request)
    elif force:
        raise HTTPException(403, "force needs a signed-in session")
    if name not in firstrun.GUIDES:
        raise HTTPException(404, "Unknown guide")
    try:
        # In the caller's own chats, on the Atlas that talks to them (a machine: the main Admin).
        tid = await firstrun.seed_one(db, _deliver_assistant_text, name, force=force,
                                      profile_id=None if machine else policy.of(request).principal.profile_id)
    except firstrun.GuideExists:
        raise HTTPException(409, "That guide is already in your chats") from None
    except KeyError:
        raise HTTPException(404, "The guide needs the Atlas bot") from None
    return {"thread_id": tid}

# Apps (docs/design/2026-09-25-apps.md): trusted packages under apps/<id>/
# (plus data-dir packages tools.yaml trusts). Each is mounted at
# /api/apps/<id> and at its manifest's legacy prefix (an API external callers
# already use) — with /apps/<id>/ serving its page. A package that fails to
# import or build is logged and skipped; it never stops the shell booting.
# `{id: <id>, kind: app, enabled: false}` in tools.yaml turns one off.
APP_HOOKS = apps_loader.Hooks(
    db=lambda: db,
    broadcast=lambda frame: manager.broadcast(frame),
    dispatch_turn=lambda thread_id, bot_id, text: _app_dispatch_turn(thread_id, bot_id, text),
)
apps_loader.load_all(app, hooks=APP_HOOKS)

# --------------------------------------------------------------------------- #
# Compression (2026-09-23). Nothing was compressed: the thread list for a busy
# bot was ~242 KB a poll and the static JS/CSS ~900 KB, fine on loopback and
# slow on a phone over the tailnet. gzip for text-like bodies only:
#   * pictures, video, audio and archives are already compressed -- gzipping
#     them burns CPU for nothing;
#   * a 206 (Range) response must go out byte-exact, or video seeking breaks;
#   * text/event-stream is excluded by Starlette itself.
# WebSocket routes are untouched (the middleware only sees http scopes).
# --------------------------------------------------------------------------- #

_GZIP_SKIP_PREFIXES = ("image/", "video/", "audio/", "font/woff",
                       "application/zip", "application/gzip",
                       "application/x-gzip", "application/octet-stream",
                       "application/pdf")


def _gzip_skips(status: int, content_type: str) -> bool:
    """True when a response must go out uncompressed."""
    return status == 206 or content_type.lower().startswith(_GZIP_SKIP_PREFIXES)


class _SelectiveGZipResponder(GZipResponder):
    async def send_with_compression(self, message):
        if message["type"] == "http.response.start":
            headers = Headers(raw=message.get("headers", []))
            if _gzip_skips(int(message.get("status", 200)),
                           headers.get("content-type", "")):
                # Same bypass Starlette uses for a body that already carries
                # a Content-Encoding: pass start + body through untouched.
                await super().send_with_compression(message)
                self.content_encoding_set = True
                return
        await super().send_with_compression(message)


class _SelectiveGZipMiddleware(GZipMiddleware):
    async def __call__(self, scope, receive, send):
        if (scope["type"] == "http"
                and "gzip" in Headers(scope=scope).get("Accept-Encoding", "")):
            await _SelectiveGZipResponder(
                self.app, self.minimum_size,
                compresslevel=self.compresslevel)(scope, receive, send)
            return
        await self.app(scope, receive, send)


# compresslevel 6: nearly all of level 9's saving on JSON, at a fraction of
# the CPU on a box that also runs the gateway.
app.add_middleware(_SelectiveGZipMiddleware, minimum_size=1024, compresslevel=6)

app.mount("/media", StaticFiles(directory=str(MEDIA_DIR)), name="media")
# BEFORE /static, and that order is the whole trick: Starlette matches mounts in
# order, so this claims /static/avatars/* and the general mount never sees it.
# Avatars therefore serve from the DATA directory while keeping the URL they
# have always had -- no frontend change, no config migration, and the gate's
# avatar checks (which match on a path segment starting "avatars") are untouched.
AVATAR_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static/avatars", StaticFiles(directory=str(AVATAR_DIR)), name="avatars")
app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="static")
