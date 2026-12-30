"""Configuration: paths, settings, and the bot registry.

Design goals:
- Easy to modify going forward (OpenClaw can edit a single YAML file).
- Zero required setup: sensible defaults, data dir created on first run.

Two layers of bot config:
  1. DEFAULT_BOTS  — the shipped starter roster (code). Used to MATERIALISE
     <data>/config.yaml on a first run, and as the field-by-field fallback for
     an entry that names a shipped id.
  2. <data>/config.yaml — the operator's roster: ordering, visibility, flags,
     and any bots they added. Once this file exists it is the whole roster —
     shipped defaults are never merged back in, so a bot removed from it stays
     removed.
"""

from __future__ import annotations

import contextlib
import copy
import functools
import logging
import os
import tempfile
import threading
from dataclasses import dataclass, field, replace
from pathlib import Path

import yaml

log = logging.getLogger(__name__)

# --------------------------------------------------------------------------- #
# Paths
# --------------------------------------------------------------------------- #

# Project root (the repo checkout). config.py lives at backend/app/config.py.
PROJECT_ROOT = Path(__file__).resolve().parents[2]
FRONTEND_DIR = PROJECT_ROOT / "frontend" / "static"

# Avatars are DATA, not code, so they live in the data directory beside media/
# and files/ -- not under the code tree. They used to sit in frontend/static/,
# which meant a running install kept hundreds of megabytes of personal pictures
# inside the thing a deploy overwrites. Only a file allowlist stood between an
# update and someone's roster; that is too thin a thread for the one part of
# the install that cannot be regenerated.
#
# The URL does not change: /static/avatars/<file> is mounted from here
# explicitly, ahead of the general /static mount. Nothing in the frontend, the
# config schema or the path checks had to move.
#
# LEGACY: an install whose avatars are still in the old location keeps working.
# Preferring the old path when it exists and the new one does not means an
# upgrade shows the same faces it did before, with no migration step and no
# blank roster on first boot.


def env(name: str, default: str = "") -> str:
    """Read a setting, preferring the DISPATCH_ name over the legacy one.

    The project was called local-chat before it was called DisPatch, and the
    original variables are baked into existing installs' service units. Rather
    than break those on upgrade, every setting answers to BOTH names:
    ``DISPATCH_PORT`` first, ``LOCAL_CHAT_PORT`` second. Only the DISPATCH_
    names are documented; the fallback exists so an old unit keeps working and
    can be migrated whenever its owner gets round to it.

    3.0: after the environment and before ``default`` comes the settings store
    (``settings`` table in chats.db, ``settings_schema.py``). The process
    environment always wins, so a variable in a service unit keeps overriding
    whatever Settings says; a value changed in Settings applies here without an
    environment variable existing at all.
    """
    v = os.environ.get(f"DISPATCH_{name}", os.environ.get(f"LOCAL_CHAT_{name}"))
    if v is not None:
        return v
    stored = _stored_env(name)
    return stored if stored else default


def child_env() -> dict[str, str]:
    """The environment for a program this app starts (an agent CLI, a coding job): its own, without the
    names of the data directory. Such a program has no business there, and a test run it starts would
    take an exported directory as its scratch one."""
    return {k: v for k, v in os.environ.items() if k not in ("DISPATCH_DATA_DIR", "LOCAL_CHAT_DATA_DIR")}


def env_raw(full_name: str, default: str = "") -> str:
    """Like :func:`env` for a variable that has no DISPATCH_ prefix (``OPENCLAW_BIN``)."""
    v = os.environ.get(full_name)
    if v is not None:
        return v
    stored = _stored_env(full_name)
    return stored if stored else default


#: DATA_DIR string -> {env name: text} from the settings store (see settings_schema).
_stored_env_cache: dict[str, dict[str, str]] = {}


def invalidate_stored_env() -> None:
    """Forget what was read from the settings store (called after every settings write)."""
    _stored_env_cache.clear()


def _stored_env(name: str) -> str | None:
    data_dir = globals().get("DATA_DIR")
    if data_dir is None or name == "DATA_DIR":
        return None         # still importing (DATA_DIR itself is being resolved)
    key = str(data_dir)
    values = _stored_env_cache.get(key)
    if values is None:
        try:
            from .settings_schema import env_values_from_db
            values = env_values_from_db(Path(data_dir) / "chats.db")
        except Exception:                                # never break an import over this
            values = {}
        _stored_env_cache[key] = values
    return values.get(name)


def _harness_default(flag: str) -> bool:
    """DISPATCH_HARNESS: "auto" (default) = on iff `dsh` is installed; truthy
    = on; anything else = off. Kept here (not in harness.py) so config stays
    import-light; the lookup mirrors harness.resolve_binary()."""
    f = (flag or "").strip().lower()
    if f in ("0", "false", "no", "off", ""):
        return False
    if f != "auto":
        return True
    import shutil
    if shutil.which("dsh"):
        return True
    explicit = os.environ.get("DISPATCH_DSH_BIN", "")
    return bool(explicit) and os.access(explicit, os.X_OK)



def _mail_default(flag: str, data_dir: Path) -> bool:
    """DISPATCH_MAIL: "auto" (default) = on iff MailForge's runtime files
    exist under data_dir; truthy = on; anything else = off."""
    f = (flag or "").strip().lower()
    if f in ("0", "false", "no", "off", ""):
        return False
    if f != "auto":
        return True
    def found(name: str) -> bool:  # MailForge 0.9+ keeps them in private/; older: in data_dir
        private = data_dir / "private"         # by layout, as mailforge_bridge.runtime_path
        return (private / name if private.is_dir() else data_dir / name).exists()

    return found("ui_port") and found("ui_launcher_key")


def _practice_default(flag: str, pin_file: Path) -> bool:
    """DISPATCH_PRACTICE: "auto" (default) = on iff the PIN file exists."""
    f = (flag or "").strip().lower()
    if f in ("0", "false", "no", "off", ""):
        return False
    if f != "auto":
        return True
    return pin_file.exists()


def _studioforge_url(raw: str) -> str:
    """Validate DISPATCH_STUDIOFORGE_URL at load; return "" (feature off) if it
    is not something we are willing to put in an iframe src.

    The panel lives on somebody's GPU box, so there is NO default: shipping one
    would bake a private address into a public tree. Rules: http/https only, a
    non-empty host, and no credentials in the netloc (a userinfo URL in an
    iframe src leaks the password into the DOM and every referrer). Anything
    else is logged once and treated as unset — the feature simply never turns
    on, rather than pointing a frame somewhere unexpected.
    """
    url = (raw or "").strip()
    if not url:
        return ""
    from urllib.parse import urlparse
    try:
        u = urlparse(url)
    except ValueError:
        u = None
    bad = None
    if u is None:
        bad = "unparseable"
    elif u.scheme not in ("http", "https"):
        bad = "scheme must be http or https"
    elif not u.hostname:
        bad = "no host"
    elif u.username or u.password:
        bad = "credentials in the URL are not allowed"
    if bad:
        import logging
        logging.getLogger(__name__).warning(
            "DISPATCH_STUDIOFORGE_URL ignored (%s) - StudioForge panel disabled", bad)
        return ""
    return url

def _remote_url(raw: str, name: str) -> str:
    """Validate an optional DISPATCH_*_REMOTE_URL: the address a tool's page is
    reachable at from a browser that is NOT on the host (a phone on the
    tailnet), e.g. a `tailscale serve` HTTPS port in front of a loopback-only
    service. Same rules as _studioforge_url (http/https, a host, no
    credentials); anything else is logged once and treated as unset, so the
    pane falls back to its "host only" note rather than framing something odd.
    Empty (the default) = no remote address: loopback-only stays host-only.
    """
    url = (raw or "").strip()
    if not url:
        return ""
    from urllib.parse import urlparse
    try:
        u = urlparse(url)
    except ValueError:
        u = None
    bad = None
    if u is None:
        bad = "unparseable"
    elif u.scheme not in ("http", "https"):
        bad = "scheme must be http or https"
    elif not u.hostname:
        bad = "no host"
    elif u.username or u.password:
        bad = "credentials in the URL are not allowed"
    if bad:
        import logging
        logging.getLogger(__name__).warning("DISPATCH_%s ignored (%s)", name, bad)
        return ""
    return url


def _image_jobs_default(flag: str, endpoint: str) -> bool:
    """DISPATCH_IMAGE_JOBS: "auto" (default) = on iff an image server is
    configured; truthy = on; anything else = off.

    "Configured" is the whole test, and deliberately not "reachable": probing a
    remote GPU box at import time would put a network round trip in front of
    every boot and make the feature's availability depend on whether the rig
    happened to be awake when DisPatch restarted. An operator who has set
    DISPATCH_IMAGE_SERVER_URL has said what they want; a rig that is down then
    fails the individual job, loudly, in the thread — which is the behaviour
    this feature is built around anyway.
    """
    f = (flag or "").strip().lower()
    if f in ("0", "false", "no", "off", ""):
        return False
    if f != "auto":
        return True
    return bool((endpoint or "").strip())


def _default_data_dir() -> Path:
    xdg = os.environ.get("XDG_DATA_HOME")
    base = Path(xdg) if xdg else Path.home() / ".local" / "share"
    return base / "local-chat"


DATA_DIR = Path(env("DATA_DIR", str(_default_data_dir())))
DB_PATH = DATA_DIR / "chats.db"
CONFIG_PATH = DATA_DIR / "config.yaml"
_LEGACY_AVATAR_DIR = FRONTEND_DIR / "avatars"
_DATA_AVATAR_DIR = DATA_DIR / "avatars"


#: Files that can sit in the legacy avatar dir without meaning "avatars live
#: here" -- the repository ships the directory with a .gitkeep in it.
_NOT_AN_AVATAR = frozenset({".gitkeep", ".gitignore", "README.md", ".DS_Store"})


def legacy_avatars_in_use(legacy: Path) -> bool:
    """Does the OLD location actually hold avatars?

    Not "does the directory exist" -- the repository ships that directory with
    a .gitkeep in it, so it exists in every checkout and every image. Keying
    the fallback on existence sent every FRESH install straight back into the
    code tree (and, in a container, into the read-only image), which is the
    exact bug this move exists to fix. Only real files count.
    """
    if not legacy.is_dir():
        return False
    try:
        return any(f.is_file() and f.name not in _NOT_AN_AVATAR
                   for f in legacy.iterdir())
    except OSError:
        return False


def resolve_avatar_dir(legacy: Path, data: Path) -> Path:
    """Where the avatar roster lives.

    The data directory, unless this is an install that still keeps real avatars
    in the old code-tree location and has no data one yet.

    A named function rather than an inline expression because it is a CONTRACT,
    not a detail: companion tools outside this repo (``dispatch-avatar-rotate``
    and friends) must resolve the same directory, and when this rule moved they
    kept pointing at the old path -- so daily avatar rotation died silently for
    two days while every other part of the app had already migrated.
    """
    return legacy if legacy_avatars_in_use(legacy) and not data.is_dir() else data


AVATAR_DIR = resolve_avatar_dir(_LEGACY_AVATAR_DIR, _DATA_AVATAR_DIR)

MEDIA_DIR = DATA_DIR / "media"          # user-uploaded / pasted images
FILES_DIR = DATA_DIR / "files"          # File Server blobs (any type)
LOG_DIR = DATA_DIR / "logs"
BACKUP_DIR = DATA_DIR / "backups"       # rotated online DB snapshots

# Reaction images. Unlike the paths above these are DERIVED from DATA_DIR on
# every access (see __getattr__ below) rather than bound at import:
#   reactions/builtin/               — the seeded starter pack (regenerable,
#                                      never precious)
#   reactions/pack/                  — uploaded + generated images (user data)
#   reactions/moods-<bot>/<mood>/    — ready one-shot pool images, one folder
#                                      per mood PER BOT; the FILESYSTEM is the
#                                      pool's manifest
#   reactions/spent/<mood>/          — fired pool images, kept forever (chat
#                                      traces re-open them), shared by all bots
# reaction-pool-<bot>.yaml carries only pool CONFIG + batch date — the mood
# folders themselves are the stock, so hand-dropping an image into
# moods-<bot>/bravo/ makes it drawable with no registry write at all.
#
# The per-bot paths are NOT constants here: which bots have pools is a roster
# question, so reactions.py derives them (`_moods_dir`, `_pool_path`,
# `_bank_path`) from config.yaml. What remains below is the shared roots plus
# the pre-per-bot names, which exist only as the migration's source.
#
# Deriving them lazily matters for tests: every suite that points DATA_DIR at a
# tmp_path gets these for free, so none of them can seed a starter pack into the
# real ~/.local/share/local-chat. Binding at import made exactly that happen.
_DERIVED_PATHS = {
    # Avatar pools: one-shot face/full pairs drawn by new threads. Per-bot
    # subdirs (avatar-pool/<bot>/{ready,spent}) are a roster question, so
    # avatar_pool.py derives them; only the shared root lives here.
    "AVATAR_POOL_DIR": ("avatar-pool",),
    "REACTIONS_DIR": ("reactions",),
    "REACTIONS_BUILTIN_DIR": ("reactions", "builtin"),
    "REACTIONS_PACK_DIR": ("reactions", "pack"),
    "REACTIONS_SPENT_DIR": ("reactions", "spent"),
    "REACTIONS_PATH": ("reactions.yaml",),
    # --- migration sources, never written ---------------------------------- #
    # The pre-2026-08 flat pool dir, and the single-pool layout that replaced
    # it. Both are read ONLY by the one-shot migrations in reactions.py; a
    # leftover file under these names is inert (in particular, a stale
    # reaction-prompts.yaml can never shadow a bot's own prompt bank).
    "REACTIONS_POOL_DIR": ("reactions", "pool"),
    "REACTIONS_LEGACY_MOODS_DIR": ("reactions", "moods"),
    "REACTION_POOL_PATH": ("reaction-pool.yaml",),
    "REACTION_PROMPTS_PATH": ("reaction-prompts.yaml",),
}


def _derived(name: str) -> Path:
    return DATA_DIR.joinpath(*_DERIVED_PATHS[name])


def __getattr__(name: str) -> Path:
    """Resolve the derived reaction paths against the CURRENT DATA_DIR.

    Module-level __getattr__ (PEP 562) only fires for names not already defined,
    so this costs nothing for every other constant here. Note it covers
    `config.REACTIONS_DIR` from OUTSIDE the module only — code in here must go
    through `_derived()`, because a bare name is a globals lookup, not an
    attribute access.
    """
    parts = _DERIVED_PATHS.get(name)
    if parts is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    return DATA_DIR.joinpath(*parts)


def ensure_dirs() -> None:
    # No mood directory here: those are per bot and per mood, and reactions.py
    # creates them on demand (a hand-drop or a generation). Creating an empty
    # `reactions/moods/` would also resurrect the legacy name the migration
    # looks for, and hand a fresh install a "pool" that has never existed.
    for d in (DATA_DIR, MEDIA_DIR, FILES_DIR, LOG_DIR, BACKUP_DIR,
              _derived("REACTIONS_DIR"), _derived("REACTIONS_BUILTIN_DIR"),
              _derived("REACTIONS_PACK_DIR"), _derived("REACTIONS_SPENT_DIR")):
        d.mkdir(parents=True, exist_ok=True)



# --------------------------------------------------------------------------- #
# Runtime settings (env-overridable)
# --------------------------------------------------------------------------- #


def _int_env(name: str, default: int) -> int:
    """Integer form of env(): same DISPATCH_ / LOCAL_CHAT_ fallback."""
    try:
        return int(env(name).strip() or default)
    except (TypeError, ValueError):
        return default


@dataclass(frozen=True)
class Settings:
    # Bind LOOPBACK by default. This app ships with no credential configured,
    # so a wider default means the first `uvicorn app.main:app` on a machine
    # with a port forward exposes every message to the internet before the
    # operator has finished reading the README. Containers set DISPATCH_HOST
    # explicitly (the container network is the boundary there), and anyone
    # putting a reverse proxy in front sets it too — both are deliberate acts.
    # Set DISPATCH_HOST
    # =127.0.0.1 to restrict to this machine only.
    host: str = env("HOST", "127.0.0.1")
    port: int = _int_env("PORT", 8765)
    # Path to the openclaw CLI. Default resolves via PATH; override for systemd.
    openclaw_bin: str = env_raw("OPENCLAW_BIN", "openclaw")
    # Per-agent turn timeout in seconds (passed to `openclaw agent --timeout`).
    agent_timeout: int = _int_env("AGENT_TIMEOUT", 900)
    # Max number of agent subprocesses running at once (protects local models).
    max_concurrency: int = _int_env("MAX_CONCURRENCY", 3)
    # Online DB snapshot interval (seconds) + how many rotated snapshots to keep.
    # 0 disables the periodic backup loop (manual /api/export still works).
    backup_interval: int = _int_env("BACKUP_INTERVAL", 6 * 3600)
    backup_keep: int = _int_env("BACKUP_KEEP", 12)
    # Native gateway transport (see app/gateway_ws.py). Three states, because
    # replacing how every reply arrives is not a thing to flip blind:
    #   ""/"0"   OFF   — transcript tailing only. The default, deliberately:
    #                    an unset env var must never change the family app.
    #   "shadow" WATCH — connects, receives, computes what it WOULD deliver and
    #                    logs it. Delivers nothing. This is the comparison run.
    #   "1"      LIVE  — the WS path delivers, and the tailing paths stand down.
    gateway_ws: str = env("GATEWAY_WS", "").strip().lower()
    # How a turn is DISPATCHED (the direction the question travels; gateway_ws
    # above is how the answer comes back).
    #   "auto"  — over the gateway socket when one is connected, else the CLI.
    #             The default: it can only be faster, and it falls back on its
    #             own the moment the socket is not there.
    #   "1"     — gateway socket only. A turn with no socket fails rather than
    #             quietly costing 2.3s more, which is what you want on a box
    #             where the socket is supposed to be up.
    #   "0"     — spawn `openclaw agent` per turn, as DisPatch always did.
    turn_transport: str = env("TURN_TRANSPORT", "auto").strip().lower()
    # If true, a fresh thread shows a short canned greeting (no LLM call).
    greeting: bool = env("GREETING", "0") not in ("", "0", "false", "False")
    # Gates the DeepSeek Harness (dsh) pane: `dsh web` service control, the
    # default-model switch and headless jobs (full-session only — code
    # execution). Default "auto": on when a `dsh` binary is found at boot,
    # off otherwise (an install without dsh never grows a stray pseudo-bot).
    # DISPATCH_HARNESS=1 forces it on (the pane then says "not installed"),
    # =0 disables + 404s the routes.
    harness_enabled: bool = _harness_default(env("HARNESS", "auto"))
    # The systemd --user unit that runs `dsh web`, and the loopback port it
    # listens on (both must agree with the unit file).
    # Agent-fired image jobs (app/image_jobs.py): a bot asks for a picture, a
    # placeholder lands in the thread immediately, and DisPatch drives the
    # image server in the background and rewrites that message when the render
    # arrives. Off unless an image server is configured — there is no default
    # endpoint, because the address of somebody's GPU box is site
    # configuration, not something to ship.
    image_server_url: str = env("IMAGE_SERVER_URL", "").strip()
    # Where the finished files are served from. Defaults to /files/ on the same
    # origin as the MCP endpoint, which is how the reference server lays it out.
    image_server_files_url: str = env("IMAGE_SERVER_FILES_URL", "").strip()
    # The image server's control token: what lets this install press the server's
    # own options from Image Studio (run on another card, reset, free memory).
    # A secret: from the environment only, never a config file, never shown, never
    # logged, and sent to the image server alone. Empty = the options are listed
    # but only an image server on this same machine will take a press.
    image_server_control_token: str = field(
        default=env("IMAGE_SERVER_CONTROL_TOKEN", "").strip(), repr=False)
    # Origin the image server can POST a completion callback back to, e.g.
    # "http://192.0.2.37:8765" — DisPatch's own address AS THAT SERVER SEES IT,
    # which is why it cannot be derived: the server is on another machine, so
    # neither the bind address nor a request's Host header is it. Empty (the
    # default) means the feature is off and the worker is pure polling; a
    # callback is only ever an optimisation over the sweep, never a
    # replacement for it.
    callback_base: str = env("CALLBACK_BASE", "").strip().rstrip("/")
    # Extra request-header names the image-job callback token may arrive under
    # (comma-separated), read after the standard `X-Image-Gateway-Token`.
    image_callback_headers: tuple[str, ...] = tuple(
        h.strip().lower() for h in env("IMAGE_CALLBACK_HEADERS", "").split(",")
        if h.strip())
    image_jobs_enabled: bool = _image_jobs_default(
        env("IMAGE_JOBS", "auto"), env("IMAGE_SERVER_URL", ""))
    # The raw flag, for the API image provider (2.3.7): "auto" lets a provider
    # chosen in Settings switch image jobs on even with no MCP server.
    image_jobs_flag: str = env("IMAGE_JOBS", "auto")
    harness_unit: str = env("HARNESS_UNIT", "dsh-web.service")
    harness_port: int = int(env("HARNESS_PORT", "3080") or 3080)
    # StudioForge control panel: a read-only embed of the LLM rig's own web
    # panel, so the operator can watch it from inside DisPatch instead of
    # keeping a second tab open. There is no local process here and DisPatch
    # never manages one -- the rig is a different machine, usually a different
    # OS -- so unlike the harness this is a frame, a link and a reachability
    # probe, and nothing else.
    #
    # Default OFF, deliberately not "auto": "auto" for the harness means "is
    # the dsh binary on this disk", a local fact with no analogue for a box on
    # the other side of the network. An install that has not been told the
    # panel's address has no way to guess it, so off is the only honest default.
    studioforge_enabled: bool = env("STUDIOFORGE", "0") not in ("0", "false", "False", "no", "off", "")
    # No default: see _studioforge_url. Empty == feature off, whatever the flag
    # says, which is what keeps a private address out of this repo.
    studioforge_url: str = _studioforge_url(env("STUDIOFORGE_URL", ""))
    # Optional addresses the three host-bound panes are reachable at from a
    # browser that is NOT on the host (see _remote_url). The loopback rule
    # stays: without one of these, a phone gets the pane's "host only" note
    # instead of a frame that can never load. Nothing here is a default —
    # exposing dsh / MailForge on a network is the operator's decision (and
    # dsh web has no password of its own).
    harness_remote_url: str = _remote_url(env("HARNESS_REMOTE_URL", ""), "HARNESS_REMOTE_URL")
    studioforge_remote_url: str = _remote_url(env("STUDIOFORGE_REMOTE_URL", ""), "STUDIOFORGE_REMOTE_URL")
    # MailForge's UI: the BASE (scheme://host[:port]); /launch?k=<key> is
    # appended per request. MailForge's own Host guard must also accept that
    # host, or the frame answers 403 — see docs/configuration.md.
    mail_remote_url: str = _remote_url(env("MAIL_REMOTE_URL", ""), "MAIL_REMOTE_URL")
    # Gateway chat mirror: continuously tail OpenClaw's own conversations (the
    # Control-UI webchat + each agent's main session) into DisPatch threads.
    # DISPATCH_MIRROR=0 disables the loop entirely.
    mirror_enabled: bool = env("MIRROR", "1") not in ("0", "false", "False")
    # Poll cadence in seconds (transcripts are tailed by byte offset — cheap).
    mirror_poll: int = _int_env("MIRROR_POLL", 4)
    # Idle ceiling for the mirror poll: with no gateway-side activity the poll
    # interval ramps from mirror_poll up to this (a full 7-bot session scan
    # every 4s around the clock is wasted work when nobody is chatting).
    mirror_idle_max: int = _int_env("MIRROR_IDLE_MAX", 60)
    # Sessions whose transcript is older than this many hours when FIRST seen
    # are tailed from EOF: new activity mirrors, stale history is not imported.
    mirror_horizon_h: int = _int_env("MIRROR_HORIZON_H", 72)
    # Which session kinds to mirror (see openclaw.mirror_kind). "other" adds
    # scripted/watchdog sessions; daily/cron/subagent/dashboard are never mirrored.
    mirror_kinds: str = env("MIRROR_KINDS", "webchat,main")
    # Emails tab: embeds MailForge's own NiceGUI dashboard for the local
    # mailboxes. "auto" (default) = on iff MailForge's runtime files
    # (private/ui_port + private/ui_launcher_key under ~/.local/share/mailforge) exist —
    # an install with no MailForge never grows a stray tab. DISPATCH_MAIL=1
    # forces it on (the pane then reports "not running"), =0 disables +
    # 404s the routes. Needs a signed-in profile with the mail
    # permission (see _require_mail).
    mail_data_dir: Path = Path(env("MAIL_DATA_DIR",
                                   str(Path.home() / ".local" / "share" / "mailforge")))
    mail_enabled: bool = _mail_default(env("MAIL", "auto"), mail_data_dir)
    # Clients tab: proxies a client-pipeline service on this computer:
    # its JSON API (127.0.0.1:8793, PIN-gated) so DisPatch can offer a native
    # Overview/Active/Completed/detail view against it. "auto"
    # = on iff the PIN file exists. Full-session only (see _require_practice).
    practice_url: str = env("PRACTICE_URL", "http://127.0.0.1:8793").rstrip("/")
    practice_pin_file: Path = Path(env("PRACTICE_PIN_FILE",
                                        str(Path.home() / "practice" / "keys" / "gui-pin")))
    practice_enabled: bool = _practice_default(env("PRACTICE", "auto"), practice_pin_file)


SETTINGS = Settings()


# --------------------------------------------------------------------------- #
# Bot registry
# --------------------------------------------------------------------------- #


@dataclass
class Bot:
    id: str                     # Agent id, as the backend knows it
    name: str                   # Display name, as the chat shows it
    avatar: str = ""            # Filename under frontend/static/avatars/;
                                # blank -> the UI draws a letter block
    emoji: str = ""             # Fallback glyph if avatar missing
    model_hint: str = ""        # Human label for the model badge (runtime wins)
    order: int = 0
    # LEGACY (3.x visibility flags `safe` and `hide_unlocked`, plus the derived
    # `audience` and `visible` below). There is no Safe Mode or Restricted tier in 4.0, so
    # nothing reads them to decide who may see or reach a bot: that is `scope`, the profile's
    # `household_bots` and the permission table (characters.may_use). They stay on the record
    # so an older config.yaml, an older client and the voice add-on round-trip unchanged.
    # Migration 010 turns each `hide_unlocked` bot into `hidden`.
    safe: bool = False
    hide_unlocked: bool = False
    # 4.0: the Admin's "keep it off the rail" switch (migration 010 writes it for every bot whose
    # hide_unlocked was on and keeps hide_unlocked beside it as an inert key). Display only: a
    # hidden household bot still opens by link and is still listed for a profile whose explicit
    # household list names it (characters.visible_to). Written to config.yaml only when true.
    hidden: bool = False
    # Quick actions ("Proof this", "Fact-check", ...): False takes the chips, the
    # composer pill and the action itself away from this bot. The server also
    # ignores an `action` sent to it.
    quick_actions: bool = True
    # Optional explicit avatar colour (any CSS colour, e.g. "#a01818"). Drives the
    # letter-block avatar gradient instead of the id-derived hue, so a character
    # whose auto-colour clashes with another can be pinned to a distinct shade.
    color: str = ""
    # May this bot fire reaction images? OFF for every shipped bot by design —
    # a reaction interrupts every screen in the house, so it is an opt-in
    # per-character trait, not an ambient capability. Toggled in the Bot
    # Manager (Settings -> Characters). Each bot
    # switched on here gets its OWN image pool (see reactions.py).
    reactions: bool = False
    # Server-side reaction AUTOPILOT: when this bot's reply carries no
    # `:react:` marker, the persist chokepoint fires one on its behalf
    # (heuristic mood; see main._reaction_autopilot). Exists because a model's
    # adherence to a standing "react on every reply" instruction decays with
    # context depth and tool load — measured live: 36 consecutive replies with
    # zero markers in one long session. The bot's own marker always wins;
    # autopilot only fills silence. Requires `reactions` too.
    reaction_autopilot: bool = False
    # Does this bot keep an avatar POOL — one-shot face/full pairs that new
    # user-created and daily threads draw (and burn) so each conversation
    # wears its own picture? Off by default: a pool only makes sense for a
    # companion whose look is curated (a prompt bank / seeded pairs). The
    # first eligible thread each day wears the daily face instead of drawing.
    # See app/avatar_pool.py.
    avatar_pool: bool = False
    # May this bot fire an IMAGE JOB — "draw this, put it in the thread when
    # it's ready"? Off by default, and for the same reason reactions are: it
    # spends time on a shared GPU and drops a picture into a family
    # conversation, so it is a per-character opt-in rather than something every
    # bot silently gains. Requires the feature itself to be configured
    # (DISPATCH_IMAGE_SERVER_URL); see app/image_jobs.py.
    image_jobs: bool = False
    # Which image-server workflow this bot's pictures use when a request names
    # none. A companion whose look is curated needs one specific workflow, and
    # the inline `[[pic:…]]` marker has no room to say so — it carries a prompt
    # and a caption, nothing else. Empty means the image server's own default.
    image_workflow: str = ""
    # Path to a markdown file holding this bot's canonical appearance, as a
    # fenced "## Canonical base prompt" block — the SAME file+format an
    # external image CLI can parse on every run (see
    # app/image_jobs.identity_prompt).
    # When set, an inline `[[pic:…]]` (and an explicit `/api/image-jobs` call)
    # has that prompt prepended SERVER-SIDE before it ever reaches the rig, so
    # the bot can write just the scene ("reading by the window") and never
    # has to restate its own appearance. Empty (every shipped bot's default)
    # means no injection at all — behaviour is byte-identical to before this
    # existed. Opt-in per bot, same reasoning as `image_jobs`/`image_workflow`.
    image_identity_source: str = ""
    # This bot's default aspect ratio ("2:3" style), used when a request names
    # none — the same "fills a gap, an explicit one still wins" rule as
    # `image_workflow`, and for the same reason: `[[pic:…]]` has no room to
    # name one, and a curated look (an image CLI config carrying
    # `aspect_ratio: "2:3"`) should not silently change shape depending on
    # which path asked for the picture. Empty means the image server's own
    # default.
    image_ratio: str = ""
    # How this bot's messages are drawn: "standard", "roleplay", or a rule set of its own, which
    # is the interface kit's JSON (ui-theme/parts/markdown.rules.md) and is read by the page
    # alone. Written to config.yaml only when it is not "standard".
    text_style: str | dict | list = "standard"
    # Direct-provider backend ("Connect an AI"). When present this bot does NOT
    # go through the agent CLI at all — its turns are HTTP calls to an LLM API.
    # Shape (every field optional except provider + model):
    #   {provider, base_url, model, api_key, api_key_env, system_prompt,
    #    max_history_chars}
    # `api_key` lives in config.yaml, which is why every writer here chmods that
    # file to 0600 (see _write_bots). `api_key_env` names an environment
    # variable and WINS over a stored key when that variable is set, so an
    # operator who would rather not have a secret on disk has a first-class way
    # to say so. See app/llm_api.py for the resolution rule and the providers.
    #
    # None (not {}) means "no API backend" — the OpenClaw path stays in charge.
    api: dict | None = None
    # Which OpenClaw agent this bot's turns actually run on. Empty (every
    # shipped bot's default) means "the bot id IS the agent id" — the
    # historical, still-normal case. Set this when a bot's chat identity in
    # DisPatch (avatar, name, thread history) needs to stay stable while the
    # OpenClaw seat answering it is a real agent with its own model/tools —
    # e.g. an app's bot routed to an agent that has no DisPatch persona of
    # its own. Used for BOTH the `--agent`/`agentId` the turn is
    # sent to and the agent-half of the gateway session key
    # (`agent:<agent_id>:<thread_id>`) — see Bot.agent_id and
    # main.run_agent_turn.
    agent: str = ""
    # Advisor backend: a fast direct-API chat partner with a knowledge
    # corpus and the ability to hand research/tasks to agents. Shape and
    # behaviour: app/advisor.py (AdvisorConfig). Like `api`, None means
    # "not an advisor" and the block is omitted from config.yaml. Provider
    # entries inside it may carry an `api_key`, so it is redacted the same way.
    advisor: dict | None = None
    # Voice chat (the DisPatch Voice add-on, app/extensions.py): which voice
    # this bot speaks with, and how its role-play text is read aloud. Both are
    # OPAQUE to DisPatch — stored here, validated by the add-on when it is
    # installed (ctx.set_bot_field_validator), preserved untouched when it is
    # not. Empty = the add-on's default.
    voice: str = ""
    voice_rp: str = ""
    # LEGACY 3.0 per-character profile list: inert in 4.0 (migration 010 folds it into each
    # profile's `household_bots`). Still round-tripped through config.yaml. See app/characters.py.
    profiles: list = field(default_factory=list)
    # The starter pack this character was installed from ("" = made by hand).
    pack: str = ""
    # One line for the character picker.
    description: str = ""
    # 4.0 ownership: ``household`` (the
    # default: managed by the Admins, everyone has their own chats with it) or
    # ``personal`` (belongs to the one profile ``owner_profile``); ``cloned_from`` is the
    # character id a copy was made from. Written to config.yaml only when not default,
    # so an existing roster keeps the file it has always had.
    scope: str = "household"
    owner_profile: str = ""
    cloned_from: str = ""
    # 4.2: the template a copy was DETACHED from (untick with chats, Stop sharing, template
    # delete). Lineage only: nothing reads it as a link (kit_id_of ignores it, no kit chat is
    # pushed); ticking the profile again re-links this bot instead of making a twin.
    detached_from: str = ""
    # 4.1 managed bots (app/kits.py): on a personal copy of a bot with a kit, the template
    # version the copy was last synced to and the managed field values at that sync (the
    # "baseline": a field still equal to it was never changed by the owner and follows the
    # template). Written only when set.
    kit_version: str = ""
    kit_baseline: dict | None = None
    # 4.2 live templates (see "Live templates" below). `template` names the household bot a
    # linked copy follows; `overrides` holds only what the owner changed (stored form, see
    # _clean_overrides). A linked copy's inheritable fields are RESOLVED at load, so on a loaded
    # copy they are the effective values and `overrides` is what the file stores. `give_to` marks
    # a template and says who gets a copy: "everyone" or a list of profile ids ([] = nobody yet).
    # `resolved_view` is the inheritable view the load produced; the writer compares it with the
    # bot it is handed to tell "the owner changed this copy" from "an unrelated write". Not data.
    template: str = ""
    overrides: dict | None = None
    give_to: str | list | None = None
    resolved_view: dict | None = field(default=None, compare=False, repr=False)

    @property
    def is_linked_copy(self) -> bool:
        """A copy that follows a template (4.2). Pre-4.2 copies have no `template`."""
        return bool(self.template)

    @property
    def is_template(self) -> bool:
        """A household bot that is handed out as copies (4.2): it carries `give_to`."""
        return self.give_to is not None and not self.template

    @property
    def audience(self) -> str:
        """LEGACY (3.x): ``all`` / ``members`` / ``restricted``, derived from the two legacy
        flags ``safe`` and ``hide_unlocked``. 4.0 has no Restricted tier, so this is kept only
        as round-trip data in config.yaml (``Bot.to_dict`` does not send it); no access decision reads it
        (characters.may_use does that)."""
        if self.safe and self.hide_unlocked:
            return "restricted"
        if self.safe:
            return "all"
        return "members"

    @property
    def visible(self) -> bool:
        """Derived and read-only: ``not hidden`` (4.0; 2.4.2-3.x derived it from the legacy
        ``safe`` / ``hide_unlocked`` pair). Kept on the wire for older clients and the voice
        add-on, which list only visible bots. Display only, never a gate."""
        return not self.hidden

    # Whether an advisor turn may start agent work is decided per TURN, not per
    # bot: the caller's `dispatch_agents` permission becomes
    # advisor.run_turn(dispatch=...).

    @property
    def agent_id(self) -> str:
        """The OpenClaw agent id this bot's turns route to.

        Falls back to the bot's own id when `agent` is unset, which is
        every bot except one with an explicit `agent:` override.
        """
        return (self.agent or "").strip() or self.id

    @property
    def avatar_url(self) -> str:
        """URL for this bot's picture, or "" when it has none.

        The empty case matters: `AVATAR_DIR / ""` is the avatars DIRECTORY,
        which exists, so the naive version stat()'d it happily and produced
        `/static/avatars/?v=<mtime>` — a URL the browser then requested and
        got a 404 for, on every render, for every bot without a picture. The
        frontend already falls back to a coloured letter block on an empty
        url; it just needs to be given one.
        """
        if not self.avatar:
            return ""
        # mtime cache-buster so a re-uploaded avatar replaces the cached one.
        # A named file that is not there (the "default.png" a roster entry
        # without an avatar gets, an app bot's face that ships nowhere) is the
        # same as no picture: "" and the letter block, never a URL that 404s
        # on every render.
        try:
            v = int((AVATAR_DIR / self.avatar).stat().st_mtime)
        except OSError:
            return ""
        return f"/static/avatars/{self.avatar}?v={v}"

    def to_dict(self) -> dict:
        """The public bot record. Reachable by every signed-in profile, so it
        carries NO API credentials and no provider base URL — only the fact
        that a direct provider is configured, which is what the UI needs to
        stop offering the first-run "Connect an AI" card."""
        from . import bot_rigs
        return {
            "id": self.id,
            "name": self.name,
            "emoji": self.emoji,
            "avatar": self.avatar,
            "avatar_url": self.avatar_url,
            "model_hint": self.model_hint,
            "order": self.order,
            "visible": self.visible,
            "scope": self.scope,
            "cloned_from": self.cloned_from,
            "hidden": self.hidden,
            "description": self.description,
            "quick_actions": self.quick_actions,
            "color": self.color,
            "text_style": self.text_style,
            "reactions": self.reactions,
            "avatar_pool": self.avatar_pool,
            "image_jobs": self.image_jobs,
            "image_workflow": self.image_workflow,
            "image_identity_source": self.image_identity_source,
            "image_ratio": self.image_ratio,
            "api_provider": str((self.api or {}).get("provider") or ""),
            "agent": self.agent,
            "advisor": bool(self.advisor),
            # What it looks like when it talks (a URL or an animal's name, never the drawing).
            "rig": bot_rigs.character_for(self),
        }

    def advisor_public(self) -> dict | None:
        """The `advisor` block with provider keys replaced by booleans."""
        if not self.advisor:
            return None
        out = {k: v for k, v in self.advisor.items() if k != "providers"}
        out["providers"] = [
            {**{k: v for k, v in p.items() if k != "api_key"},
             "has_key": entry_has_key(p)}
            for p in (self.advisor.get("providers") or []) if isinstance(p, dict)]
        emb = out.get("embeddings")
        if isinstance(emb, dict) and "api_key" in emb:
            out["embeddings"] = {**{k: v for k, v in emb.items() if k != "api_key"},
                                 "has_key": True}
        return out

    def api_public(self) -> dict | None:
        """The `api` block with the secret replaced by a boolean.

        Used by the admin-only routes that echo a bot back after saving it.
        There is deliberately no code path anywhere that returns `api_key`:
        the operator typed it, the server stored it, and reading it back over
        HTTP would only ever help somebody who should not have it.
        """
        if not self.api:
            return None
        out = {k: v for k, v in self.api.items() if k != "api_key"}
        out["has_key"] = entry_has_key(self.api)
        return out

    def to_admin_dict(self) -> dict:
        """to_dict() plus the redacted API block (full-session routes only)."""
        # `voice` (which recorded person a bot speaks as) is admin-only: the
        # plain dict reaches every profile.
        return {**self.to_dict(), "api": self.api_public(),
                "advisor": self.advisor_public(), "voice": self.voice,
                "voice_rp": self.voice_rp}


def entry_has_key(entry: dict) -> bool:
    """Does this provider entry have a key stored: inline, or through its connection (3.0)?
    (An ``api_key_env`` is not counted, as before: it names a variable, not a stored key.)"""
    if entry.get("api_key"):
        return True
    if entry.get("connection"):
        try:
            from . import connections
            return bool(connections.credential_for_block(entry))
        except Exception:
            return False
    return False


def shipped_default_bots() -> list[Bot]:
    """The roster a fresh install gets, as new objects (tests patch DEFAULT_BOTS)."""
    return [
    # The starter roster a fresh install gets, and what a lost config.yaml
    # falls back to: ONE bot, Atlas, a direct-API chat partner (the `advisor`
    # backend, see docs/advisor.md) with the built-in lookups switched on and
    # no provider yet. It is on the roster so that the moment someone pastes an
    # API key (Settings -> AI models) there is already a bot that answers; until
    # then a message to it is answered with a one-line "not connected yet"
    # notice rather than an error.
    #
    # Every profile can use it: a turn in someone else's thread never reads the
    # Admin's knowledge corpus (advisor.scoped_to_thread).
    #
    # `avatar`: the repo ships the Atlas picture in app/default_avatars/; on
    # start-up firstrun.install_default_avatars() copies any missing file of it
    # into the avatar directory (never overwriting one that is there).
    #
    # model_hint is a LABEL, not a setting -- it renders as the badge under the
    # name and the runtime value wins when there is one.
    #
    # Existing installs are untouched: this list only seeds a first run (and the
    # fall-back for a config.yaml with no usable entries). Nothing here is ever
    # merged into a roster that already exists.
    #
    # 4.2: Atlas is a TEMPLATE (`give_to: everyone`): nobody chats with it, every profile
    # (the first Admin at the claim included) gets its own live copy.
    Bot(id="atlas", name="Atlas", emoji="🌍", model_hint="Direct API",
        avatar="atlas-face.png", order=0, safe=True, reactions=False, avatar_pool=False,
        give_to="everyone", advisor={"providers": [], "tools": True}),
    ]


# Shipped defaults.
DEFAULT_BOTS: list[Bot] = shipped_default_bots()


#: Character scopes (4.0). Anything else on disk reads as the default, household.
SCOPES = ("household", "personal")


def parse_scope(value) -> str:
    v = str(value or "").strip().lower()
    return v if v in SCOPES else "household"


def parse_give_to(value) -> str | list | None:
    """``"everyone"`` or a de-duplicated list of profile ids; anything else is "not a template"."""
    if value == "everyone":
        return "everyone"
    if isinstance(value, list):
        out: list[str] = []
        for x in value:
            x = x.strip() if isinstance(x, str) else ""
            if x and x not in out:
                out.append(x)
        return out
    return None


# --------------------------------------------------------------------------- #
# Live templates (4.2)
#
# A linked copy (Bot.template) stores its identity and only the fields its owner changed
# (`overrides`); every other inheritable field is read from the template at load, so a copy
# carries the template's whole brain (every advisor key, voice, pictures settings) and follows
# later template edits. Writers keep handing around the EFFECTIVE bot: the diff against the
# template happens in _bot_entry, so "owner changed it" needs no baseline.
# --------------------------------------------------------------------------- #

#: Fields a copy takes from its template unless overridden. Everything else on Bot is the copy's
#: own (id, scope, owner_profile, template, avatar, hidden, order, cloned_from, pack, kit_*) or
#: forced off (reactions, reaction_autopilot, avatar_pool: pools are per-id household data).
INHERITED_FIELDS = (
    "name", "emoji", "description", "color", "model_hint", "quick_actions", "voice", "voice_rp",
    "image_jobs", "image_workflow", "image_identity_source", "image_ratio", "advisor",
    "text_style",
)

#: Inside `advisor` a copy may override these (`provider0` = providers[0]); the rest follows.
_ADVISOR_OVERRIDE_KEYS = ("persona", "tools", "tools_picked", "provider0")

#: The part of providers[0] a copy owns when it picks its own connection; the rest of the entry
#: (extra_body, max_tokens, read_timeout_s ...) keeps following the template.
PROVIDER0_IDENTITY = ("provider", "connection", "model", "base_url")

#: Override keys that are marks, not values: `picture` (the owner set their own picture) and
#: `provider0_picked` (the owner picked the connection/model), `voice_cleared` (policy blanked the
#: inherited voice because the owner may not use it; reconcile restores it once allowed).
#: Kept while they still mean something.
_META_OVERRIDE_KEYS = ("picture", "provider0_picked", "voice_cleared")

_BOOL_FIELDS = ("quick_actions", "image_jobs")
_STR_LIMITS = {"name": None, "emoji": None, "description": 400, "color": None,
               "model_hint": None, "voice": 80, "voice_rp": 32, "image_workflow": None,
               "image_identity_source": None, "image_ratio": None}


def parse_text_style(value) -> str | dict | list:
    """A stored ``text_style``; anything that is none reads as "standard"."""
    return value if isinstance(value, (dict, list)) or value == "roleplay" else "standard"


def _norm_field(name: str, value):
    """The load-time coercion of one inheritable scalar field."""
    if name in _BOOL_FIELDS:
        return bool(value)
    limit = _STR_LIMITS[name]
    v = str(value or "")
    if name in ("voice", "voice_rp"):
        v = v.strip()
    return v[:limit] if limit else v


def _view(b: Bot) -> dict:
    """The inheritable fields of a bot (advisor deep-copied)."""
    return {f: (copy.deepcopy(b.advisor) if f == "advisor" else getattr(b, f))
            for f in INHERITED_FIELDS}


def _clean_overrides(raw) -> dict:
    """The stored `overrides` mapping reduced to known keys with load-time types."""
    if not isinstance(raw, dict):
        return {}
    out: dict = {}
    for k, v in raw.items():
        if k in _STR_LIMITS or k in _BOOL_FIELDS:
            out[k] = _norm_field(k, v)
        elif k == "text_style":
            out[k] = parse_text_style(v)
        elif k == "advisor" and isinstance(v, dict):
            adv = {ak: copy.deepcopy(av) for ak, av in v.items() if ak in _ADVISOR_OVERRIDE_KEYS}
            if isinstance(adv.get("provider0"), dict) is False:
                adv.pop("provider0", None)
            if adv:
                out["advisor"] = adv
        elif k in _META_OVERRIDE_KEYS and v:
            out[k] = True
    return out


def _apply_advisor_overrides(base: dict | None, aov: dict) -> dict | None:
    """The template's advisor block with a copy's persona / tools / provider0 laid over it.
    A value of None removes the key (the copy has no persona although the template does)."""
    if not aov:
        return base
    adv = copy.deepcopy(base) if base is not None else {}
    if "persona" in aov:
        if aov["persona"] is None:
            adv.pop("persona", None)
        else:
            adv["persona"] = aov["persona"]
    if "tools" in aov:
        adv["tools"] = aov["tools"]
        if aov.get("tools_picked") is None:
            adv.pop("tools_picked", None)
        else:
            adv["tools_picked"] = aov["tools_picked"]
    if isinstance(aov.get("provider0"), dict):
        provs = list(adv.get("providers") or [])
        mine = copy.deepcopy(aov["provider0"])
        if provs and isinstance(provs[0], dict):
            merged = {k: v for k, v in copy.deepcopy(provs[0]).items() if k not in PROVIDER0_IDENTITY}
            merged.update({k: v for k, v in mine.items() if k in PROVIDER0_IDENTITY})
            provs[0] = merged
        else:
            provs = [mine, *provs[1:]]
        adv["providers"] = provs
    return adv


def _advisor_diff(eff: dict | None, base: dict | None) -> dict:
    """What a copy's effective advisor block overrides relative to the template's
    (only persona, tools(+tools_picked) and providers[0] can differ; the rest follows)."""
    eff, base = eff or {}, base or {}
    out: dict = {}
    if eff.get("persona") != base.get("persona"):
        out["persona"] = eff.get("persona")
    if (eff.get("tools"), eff.get("tools_picked")) != (base.get("tools"), base.get("tools_picked")):
        out["tools"] = eff.get("tools", False)
        out["tools_picked"] = eff.get("tools_picked")
    e0 = (eff.get("providers") or [None])[0]
    b0 = (base.get("providers") or [None])[0]
    if isinstance(e0, dict):
        ident = {k: copy.deepcopy(e0[k]) for k in PROVIDER0_IDENTITY if k in e0}
        if ident != {k: b0[k] for k in PROVIDER0_IDENTITY if isinstance(b0, dict) and k in b0}:
            out["provider0"] = ident
    return out


def _overrides_of(b: Bot, template: Bot | None) -> dict:
    """The `overrides` to store for the effective copy `b`: the fields whose value differs from
    the template's. An untouched copy (its view equals what the load resolved) keeps exactly the
    overrides it was loaded with, so a write that changes the TEMPLATE never pins its old values
    into the copies that happen to be rewritten alongside it."""
    cur = _view(b)
    if b.resolved_view is not None and cur == b.resolved_view:
        return _clean_overrides(b.overrides)
    # No template to diff against (it is gone): everything the copy shows that is not blank.
    base = _view(template) if template is not None else _view(Bot(id=b.id, name=""))
    ov: dict = {}
    for f in INHERITED_FIELDS:
        if f == "advisor":
            aov = _advisor_diff(cur["advisor"], base["advisor"])
            if aov:
                ov["advisor"] = aov
        elif cur[f] != base[f]:
            ov[f] = cur[f]
    meta = _clean_overrides(b.overrides)
    if meta.get("picture"):
        ov["picture"] = True
    if meta.get("provider0_picked") and "provider0" in ov.get("advisor", {}):
        ov["provider0_picked"] = True
    if meta.get("voice_cleared") and ov.get("voice") == "":
        ov["voice_cleared"] = True
    return ov


def _bot_entry(b: Bot, template: Bot | None = None) -> dict:
    """The ONE place a Bot becomes a config.yaml record.

    Every writer below goes through this. That is not tidiness — it is the fix
    for a bug this file has now shipped twice: each writer used to spell the
    field list out by hand, so a field one of them forgot (`reactions`, until
    2026-08-01) silently reverted to its compiled default for EVERY bot on the
    next load. `api` would have been the third such field, and the one whose
    loss costs the operator their API key.

    It shipped a THIRD time anyway: `reaction_autopilot` was read by load_bots
    but never emitted here, so every roster write (an avatar upload was enough)
    turned autopilot off for the whole roster. The structural fix is the
    round-trip test in tests/test_bot_config.py, which builds a Bot with every
    persistable field non-default and fails if this dict drops one — so a
    fourth field cannot be lost the same way.

    `api` is omitted entirely when unset so a roster with no direct-provider
    bots keeps the same file it has always had.

    A linked copy (`b.template`) is written as identity + `overrides` only. `template` is the
    template's bot as it is in the roster being written (None when it is gone: the copy then keeps
    everything it shows). Use :func:`_roster_entries` for a whole roster.
    """
    if b.template:
        entry = {"id": b.id, "avatar": b.avatar, "order": b.order, "scope": b.scope,
                 "owner_profile": b.owner_profile, "template": b.template}
        if b.cloned_from:
            entry["cloned_from"] = b.cloned_from
        if b.pack:
            entry["pack"] = b.pack
        if b.kit_version:
            entry["kit_version"] = b.kit_version
        if b.kit_baseline is not None:
            entry["kit_baseline"] = dict(b.kit_baseline)
        if b.hidden:
            entry["hidden"] = True
        ov = _overrides_of(b, template)
        if ov:
            entry["overrides"] = ov
        return entry
    entry = {
        "id": b.id,
        "name": b.name,
        "avatar": b.avatar,
        "emoji": b.emoji,
        "model_hint": b.model_hint,
        "order": b.order,
        "safe": b.safe,
        "hide_unlocked": b.hide_unlocked,
        # Written beside the legacy flags (3.0). Derived, so it can never disagree
        # with them when this process writes. Inert in 4.0 (see Bot.audience).
        "audience": b.audience,
        "quick_actions": b.quick_actions,
        "color": b.color,
        "reactions": b.reactions,
        "reaction_autopilot": b.reaction_autopilot,
        "avatar_pool": b.avatar_pool,
        "image_jobs": b.image_jobs,
        "image_workflow": b.image_workflow,
        "image_identity_source": b.image_identity_source,
        "image_ratio": b.image_ratio,
        "agent": b.agent,
        "voice": b.voice,
        "voice_rp": b.voice_rp,
    }
    # 3.0 character fields: written only when set, so a roster that never uses them keeps
    # the file it has always had.
    if b.profiles:
        entry["profiles"] = list(b.profiles)
    if b.pack:
        entry["pack"] = b.pack
    if b.description:
        entry["description"] = b.description
    if b.text_style != "standard":
        entry["text_style"] = b.text_style
    if b.scope != "household":
        entry["scope"] = b.scope
    if b.owner_profile:
        entry["owner_profile"] = b.owner_profile
    if b.cloned_from:
        entry["cloned_from"] = b.cloned_from
    if b.detached_from:
        entry["detached_from"] = b.detached_from
    if b.kit_version:
        entry["kit_version"] = b.kit_version
    if b.kit_baseline is not None:
        entry["kit_baseline"] = dict(b.kit_baseline)
    if b.hidden:
        entry["hidden"] = True
    if b.give_to is not None:
        entry["give_to"] = b.give_to if isinstance(b.give_to, str) else list(b.give_to)
    if b.api:
        entry["api"] = dict(b.api)
    if b.advisor:
        entry["advisor"] = dict(b.advisor)
    return entry


def _roster_entries(bots: list[Bot]) -> list[dict]:
    """config.yaml records for a whole roster: every bot through _bot_entry, each linked copy
    diffed against its template as it stands in THIS list."""
    templates = {b.id: b for b in bots if not b.template}
    return [_bot_entry(b, templates.get(b.template) if b.template else None) for b in bots]


class RosterUnreadable(RuntimeError):
    """config.yaml is there but cannot be used, so nothing may replace it. The message is
    shown to people (main's exception handler)."""

    code = "roster_unreadable"


class RosterChanged(RosterUnreadable):
    """config.yaml was saved by somebody else between a change's read and its write."""


#: Per thread: ``busy`` (inside a change), and ``seen``, the file (:func:`_file_sig`) its last
#: :func:`load_bots` answered from. Shared, another request's look would vouch for a stale one.
_writer = threading.local()


def _again_if_changed(fn):
    """For a function that reads the roster, changes it and writes it back: when the file turns out
    to be another one by then, the whole change is made again on what it holds now. Only the
    outermost call repeats; one inside it would write what its caller read before."""
    @functools.wraps(fn)
    def change(*args, **kwargs):
        if getattr(_writer, "busy", False):
            return fn(*args, **kwargs)
        _writer.busy, _writer.seen = True, ()
        try:
            for _ in range(3):
                with contextlib.suppress(RosterChanged):
                    return fn(*args, **kwargs)
            return fn(*args, **kwargs)
        finally:
            _writer.busy = False
    return change


#: What :func:`load_bots` found in the file as it is: ``(path, mtime_ns, size, problem)``.
_roster_checked: tuple[str, int, int, str] | None = None
#: The path whose last read failed in the operating system (a lock, an I/O error). Not kept in
#: ``_roster_checked``: the next read may work, but the roster handed out was not the file's.
_roster_read_failed: str | None = None
#: The last roster this process read successfully: ``(path, bots)``.
_last_good_bots: tuple[str, list[Bot]] | None = None


def _file_sig() -> tuple:
    """Which config.yaml this is, not only when it was written: two writes within one tick of the
    disk's clock have the same time. Raises ``OSError``."""
    st = CONFIG_PATH.stat()
    return (str(CONFIG_PATH), st.st_ino, st.st_mtime_ns, st.st_size)


def _read_roster() -> tuple[list, str]:
    """``(entries, problem)`` from config.yaml; an ``OSError`` is the caller's. ``problem`` is ""
    when the file is usable: an absent file, an empty one and ``bots: []`` hold nothing that
    could be lost, so they are."""
    try:
        text = CONFIG_PATH.read_text(encoding="utf-8")
        if not text.strip() and _last_good_bots and _last_good_bots[0] == str(CONFIG_PATH):
            # An editor empties the file before it writes it. Read as a first run, that moment put
            # the shipped bots in place of everybody's at the next change.
            return [], "it is empty, and it held bots a moment ago"
        raw = yaml.safe_load(text)
    except FileNotFoundError:
        return [], ""
    except yaml.YAMLError as e:
        mark = getattr(e, "problem_mark", None)
        return [], "it is not valid YAML" + (f" (line {mark.line + 1})" if mark else "")
    except ValueError:                       # not UTF-8
        return [], "it is not a text file"
    if not raw:
        return [], ""
    if not isinstance(raw, dict) or "bots" not in raw:
        return [], "it has no 'bots:' list"
    entries = raw["bots"]
    if entries is not None and not isinstance(entries, list):
        return [], "'bots:' is not a list"
    return entries or [], ""


def roster_problem() -> str:
    """Why config.yaml cannot be used, or "". One stat while the file has not changed."""
    path = str(CONFIG_PATH)
    try:
        st = CONFIG_PATH.stat()
    except FileNotFoundError:
        return ""
    except OSError as e:
        return f"it cannot be opened ({type(e).__name__})"
    for again in (False, True):
        c = _roster_checked
        if c is not None and c[:3] == (path, st.st_mtime_ns, st.st_size):
            return c[3]
        if not again:
            _invalidate_bots_cache()
            load_bots()                      # reads it, and notes what it found
    return "it cannot be opened" if _roster_read_failed == path else ""


def _refuse_if_changed(seen: tuple) -> None:
    """Every writer changes what load_bots() gave it. When the file is another one than ``seen`` by
    now (saved by hand, or by a command-line tool, in between), writing would undo that edit."""
    if not seen or seen[0] != str(CONFIG_PATH):
        return
    try:
        changed = _file_sig() != seen
    except OSError:
        changed = False                      # gone: there is nothing to undo
    if changed:
        _invalidate_bots_cache()
        raise RosterChanged("The bot list (config.yaml) was changed outside DisPatch at the same "
                            "moment. Nothing was changed here; please try again.")


def _write_bots(entries: list[dict]) -> None:
    """Persist the roster, then lock the file down to the file's owner only (0600).

    Refuses (:class:`RosterUnreadable`) while the file on disk cannot be read: every writer
    starts from :func:`load_bots`, which then answers with the last good or the shipped
    roster, and writing THAT back replaced every bot in the house, keys included, because
    of one typo in a hand edit (or one read error).

    config.yaml can now hold provider API keys, so it is treated as a secret
    even when it does not happen to contain one today — a chmod that only
    happens on the write that adds a key would leave the window between "key
    saved" and "next write" wide open, and the mode is what an operator will
    check. Failure to chmod is non-fatal (Windows, some bind mounts): the write
    itself is the thing that must not be lost.

    Written the way auth._write writes security.yaml: into a temp file in the
    same directory, chmod 0600 BEFORE it is published, then os.replace. The
    old shape (write_text then chmod) left the keys world-readable for the
    length of the write, and a crash in the middle truncated the roster
    instead of leaving the previous file intact.
    """
    # Only a change that read the roster through load_bots() can say which file it started from (the
    # migrations and Adopt read the raw file). Before roster_problem(), which may read it again.
    seen = getattr(_writer, "seen", ()) if getattr(_writer, "busy", False) else ()
    problem = "it cannot be opened" if _roster_read_failed == str(CONFIG_PATH) else roster_problem()
    if problem:
        raise RosterUnreadable(
            f"The bot list (config.yaml) could not be read: {problem}. Nothing was changed. "
            "An Admin needs to repair that file or put it back from a backup.")
    ensure_dirs()
    text = yaml.safe_dump({"bots": entries}, sort_keys=False, allow_unicode=True)
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(CONFIG_PATH.parent),
                                    prefix=".config.yaml.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            # On disk before it replaces the old file: after a power cut some filesystems
            # keep the rename and lose the bytes, which leaves an empty roster.
            f.flush()
            os.fsync(f.fileno())
        try:
            os.chmod(tmp_name, 0o600)
        except OSError:
            pass                    # Windows / some bind mounts
        from . import fsperm
        fsperm.ensure_private(tmp_name)     # an inline API key may be in it
        # The last thing before the swap: the write above waits for the disk.
        _refuse_if_changed(seen)
        _forget_old_rigs(entries)           # before the new ids are on the roster
        os.replace(tmp_name, CONFIG_PATH)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp_name)
        raise
    _writer.seen = ()
    with contextlib.suppress(OSError):
        _writer.seen = _file_sig()
    _invalidate_bots_cache()


def _forget_old_rigs(entries: list[dict]) -> None:
    """An id that is NEW to config.yaml takes nothing over from an earlier bot of that name: a
    talking character left behind under it is deleted before anything is put there. Every way a
    bot is added goes through :func:`_write_bots`, so this is the one place."""
    from . import bot_rigs
    try:
        had, problem = _read_roster()    # no file yet (a first run): no entries and no problem
    except OSError:
        return
    if problem:
        return                           # cannot tell what is new, so nothing is touched
    before = {str(e.get("id")) for e in had if isinstance(e, dict)}
    for entry in entries:
        if str(entry["id"]) not in before:
            bot_rigs.delete(str(entry["id"]))


def _write_default_config() -> None:
    """Materialise config.yaml from DEFAULT_BOTS so it's easy to hand-edit."""
    _write_bots(_roster_entries(DEFAULT_BOTS))


# Tiny cache so we don't re-read+parse config.yaml on every request. Keyed by
# the file's identity (path, inode, time, size) so external edits (or our own writes) are picked up.
_bots_cache: tuple[tuple, list[Bot]] | None = None


def _invalidate_bots_cache() -> None:
    global _bots_cache
    _bots_cache = None


def _resolve_templates(bots: list[Bot]) -> None:
    """Fill each linked copy's inheritable fields: template values, then its overrides. In place,
    after the whole file is read (a copy may precede its template). A copy whose template is gone
    (or is itself a copy) loads from its overrides over the blank defaults and logs a warning."""
    by_id = {b.id: b for b in bots}
    for b in bots:
        if not b.template:
            continue
        tpl = by_id.get(b.template)
        if tpl is None or tpl.template:
            log.warning("bot %r follows template %r, which is %s; loading it from its own "
                        "overrides", b.id, b.template,
                        "itself a copy" if tpl else "not in the roster")
            tpl = None
        ov = b.overrides or {}
        view = _view(tpl) if tpl is not None else _view(b)
        for f in INHERITED_FIELDS:
            if f in ov and f != "advisor":
                view[f] = ov[f]
        view["advisor"] = _apply_advisor_overrides(view["advisor"], ov.get("advisor") or {})
        for f, v in view.items():
            setattr(b, f, v)
        b.reactions = b.reaction_autopilot = b.avatar_pool = False
        b.resolved_view = _view(b)


def _parse_roster(entries: list, defaults: dict[str, Bot]) -> tuple[list[Bot], set[str]]:
    """The bots of config.yaml's ``bots:`` list, each over its shipped default, and their ids."""
    bots: list[Bot] = []
    seen: set[str] = set()
    for i, e in enumerate(entries):
        if not isinstance(e, dict) or e.get("id") in (None, ""):
            # Left out, the next save would drop it from the file, its key and personality included.
            raise ValueError(f"entry {i + 1} of the list has no 'id'")
        bid = str(e["id"])
        base = defaults.get(bid)
        bots.append(
            Bot(
                id=bid,
                name=str(e.get("name", base.name if base else bid)),
                avatar=str(e.get("avatar", base.avatar if base else "default.png")),
                emoji=str(e.get("emoji", base.emoji if base else "🤖")),
                model_hint=str(e.get("model_hint", base.model_hint if base else "")),
                order=int(e.get("order", i)),
                # `visible: false` (pre-2.4.2) = shown nowhere = "neither".
                **reconcile_flags(
                    e.get("audience"),
                    fold_visible(
                        e.get("visible"),
                        bool(e.get("safe", base.safe if base else False)),
                        bool(e.get("hide_unlocked",
                                   base.hide_unlocked if base else False)))),
                hidden=bool(e.get("hidden", base.hidden if base else False)),
                quick_actions=bool(e.get("quick_actions",
                                         base.quick_actions if base else True)),
                color=str(e.get("color", base.color if base else "")),
                text_style=parse_text_style(e.get("text_style")),
                reactions=bool(e.get("reactions", base.reactions if base else False)),
                reaction_autopilot=bool(e.get("reaction_autopilot",
                                              base.reaction_autopilot if base else False)),
                avatar_pool=bool(e.get("avatar_pool",
                                       base.avatar_pool if base else False)),
                image_jobs=bool(e.get("image_jobs",
                                      base.image_jobs if base else False)),
                image_workflow=str(e.get("image_workflow",
                                         base.image_workflow if base else "")),
                image_identity_source=str(e.get(
                    "image_identity_source",
                    base.image_identity_source if base else "")),
                image_ratio=str(e.get("image_ratio",
                                      base.image_ratio if base else "")),
                agent=str(e.get("agent", base.agent if base else "")).strip(),
                voice=str(e.get("voice", base.voice if base else "") or "").strip()[:80],
                voice_rp=str(e.get("voice_rp", base.voice_rp if base else "") or "").strip()[:32],
                profiles=[str(x) for x in (e.get("profiles") or []) if isinstance(x, str)]
                if isinstance(e.get("profiles"), list) else [],
                pack=str(e.get("pack") or "")[:48],
                description=str(e.get("description") or "")[:400],
                scope=parse_scope(e.get("scope")),
                owner_profile=str(e.get("owner_profile") or "").strip()[:64],
                cloned_from=str(e.get("cloned_from") or "").strip()[:64],
                detached_from=(str(e.get("detached_from") or "").strip()[:64]
                               if not e.get("template") else ""),
                kit_version=str(e.get("kit_version") or "").strip()[:64],
                kit_baseline=(dict(e["kit_baseline"])
                              if isinstance(e.get("kit_baseline"), dict) else None),
                template=str(e.get("template") or "").strip()[:64],
                overrides=(_clean_overrides(e.get("overrides"))
                           if e.get("template") else None),
                give_to=(parse_give_to(e.get("give_to")) if not e.get("template") else None),
                # No fallback to `base`: a shipped default never carries an
                # `api` block, and an entry that dropped one did so on purpose.
                api=dict(e["api"]) if isinstance(e.get("api"), dict) else None,
                advisor=(dict(e["advisor"])
                           if isinstance(e.get("advisor"), dict) else None),
            )
        )
        seen.add(bid)
    return bots, seen


def load_bots() -> list[Bot]:
    """Return bots ordered by `order`, from config.yaml over DEFAULT_BOTS.

    config.yaml may override any field and add brand-new bots. Missing fields
    fall back to the default for that id, then to safe generic values.

    The shipped roster seeds a FIRST RUN and nothing else. It used to be merged
    into every load — any DEFAULT_BOTS id absent from config.yaml was appended
    back — which meant an existing install grew phantom bots on upgrade: entries
    that map to no agent, that the operator never chose, and (if a shipped
    default exists) that nobody asked for. Removing a
    bot from config.yaml is a decision; this function must respect it.
    """
    global _bots_cache, _last_good_bots, _roster_checked, _roster_read_failed
    defaults = {b.id: b for b in DEFAULT_BOTS}

    first_run = False
    try:
        CONFIG_PATH.stat()
    except (FileNotFoundError, NotADirectoryError):
        first_run = True
        _write_default_config()
    except OSError:
        pass        # it cannot be looked at, which is not "absent" (Path.exists() says so on 3.14)

    sig: tuple = ()
    try:
        sig = _writer.seen = _file_sig()
        if _bots_cache and _bots_cache[0] == sig:
            # Copies on every hit — callers must never share mutable instances.
            return [replace(b) for b in _bots_cache[1]]
    except OSError:
        pass

    bots: list[Bot] = []
    seen: set[str] = set()
    entries: list = []
    _roster_read_failed = None
    try:
        st = CONFIG_PATH.stat()
        entries, problem = _read_roster()
        if not problem:
            try:
                bots, seen = _parse_roster(entries, defaults)
            except (TypeError, ValueError) as e:     # `order: first`: one bad value in a hand edit
                problem = f"a bot in it cannot be used ({str(e)[:120]})"
        _roster_checked = (str(CONFIG_PATH), st.st_mtime_ns, st.st_size, problem)
    except OSError as e:
        problem = f"it cannot be opened ({type(e).__name__})"
        _roster_checked, _roster_read_failed = None, str(CONFIG_PATH)
    if problem:
        # Never "no bots": keep what this process last read, else show the shipped roster.
        # _write_bots refuses until the file can be read, so neither can replace it.
        log.error("config.yaml cannot be used: %s. The file is left as it is and no bot can be "
                  "changed until it is repaired: %s", problem, CONFIG_PATH)
        held = _last_good_bots if _last_good_bots and _last_good_bots[0] == str(CONFIG_PATH) else None
        result = sorted((replace(b) for b in (held[1] if held else defaults.values())),
                        key=lambda b: b.order)
        # A failed read is tried again next time; a damaged file is not re-parsed until it changes.
        _bots_cache = None if _roster_read_failed else (sig, [replace(b) for b in result])
        return result
    if not entries:
        # Copies, never the DEFAULT_BOTS singletons — callers may mutate.
        result = sorted((replace(b) for b in defaults.values()), key=lambda b: b.order)
        _bots_cache = (sig, [replace(b) for b in result])
        return result

    _resolve_templates(bots)

    # Only on the run that MATERIALISED config.yaml may a shipped default be
    # added to what the file says — and even then it is belt-and-braces, since
    # _write_default_config just wrote all of them. On every later load the
    # file is the whole roster. Copies — the DEFAULT_BOTS singletons must never
    # escape, or a caller mutating order/visible corrupts them for the process
    # lifetime (and that corruption can persist to disk).
    if first_run:
        for bid, b in defaults.items():
            if bid not in seen:
                bots.append(replace(b))

    result = sorted(bots, key=lambda b: b.order)
    _bots_cache = (sig, [replace(b) for b in result])
    _last_good_bots = (str(CONFIG_PATH), [replace(b) for b in result])
    return result


def fold_visible(visible, safe: bool, hide_unlocked: bool) -> dict:
    """Fold the pre-2.4.2 `visible` master switch into the two legacy flags (3.x data;
    nothing in 4.0 reads the result to gate access).

    `visible: false` meant "shown nowhere": both flags read as off/hidden. `visible: true`
    (or absent) changes nothing -- older clients sent it for every bot they held, and it
    must never un-hide one.
    """
    if visible is not None and not bool(visible):
        return {"safe": False, "hide_unlocked": True}
    return {"safe": bool(safe), "hide_unlocked": bool(hide_unlocked)}


AUDIENCES = ("all", "members", "restricted")


def reconcile_flags(audience, flags: dict) -> dict:
    """LEGACY (3.x) read side: combine the ``audience`` on disk with the two legacy flags.

    Both were written together by every code path, so they normally agree. When they do
    not - a hand edit, an old tool that only knows ``safe``/``visible`` - the result is
    the narrower one. Inert in 4.0: it only keeps the round-tripped data stable."""
    a = str(audience or "").strip().lower()
    if a not in AUDIENCES:
        return flags
    safe = bool(flags.get("safe")) and a != "members"
    hide = bool(flags.get("hide_unlocked")) or (a == "restricted" and safe)
    return {"safe": safe, "hide_unlocked": hide}


@_again_if_changed
def save_bot_order(items: list[dict]) -> list[Bot]:
    """Persist the order and the per-character flags (reactions, pools, pictures, voice).

    `items` = [{id, order?, reactions?, avatar_pool?, image_jobs?, voice?, voice_rp?}]. The
    3.x visibility keys (`safe`, `hide_unlocked`, `audience`, `visible`) are refused by the
    route (models.BotOrderItem) and never read here: they stay in the file as inert data.

    Preserves all other bot fields from the current config so the Bot Manager
    only needs to send the fields it manages.
    """
    with _ROSTER_LOCK:
        current = {b.id: b for b in load_bots()}
        ordered = sorted(
            (it for it in items if isinstance(it, dict) and it.get("id") in current),
            key=lambda it: it.get("order", 0),
        )

        payload_bots = []
        for idx, it in enumerate(ordered):
            b = current[it["id"]]
            payload_bots.append(replace(
                b,
                order=idx,
                reactions=(bool(it["reactions"]) if it.get("reactions") is not None
                           else b.reactions),
                avatar_pool=(bool(it["avatar_pool"]) if it.get("avatar_pool") is not None
                             else b.avatar_pool),
                image_jobs=(bool(it["image_jobs"]) if it.get("image_jobs") is not None
                            else b.image_jobs),
                voice=(str(it["voice"]).strip() if it.get("voice") is not None else b.voice),
                voice_rp=(str(it["voice_rp"]).strip() if it.get("voice_rp") is not None
                          else b.voice_rp),
            ))

        # Keep any bots the client didn't mention (defensive).
        mentioned = {it["id"] for it in ordered}
        payload_bots += [b for b in current.values() if b.id not in mentioned]

        _write_bots(_roster_entries(payload_bots))
        return load_bots()


@_again_if_changed
def reorder_subset(ids: list[str], owner_profile_id: str) -> list[str]:
    """Reorder ONE profile's personal bots inside the global roster (4.3 F1a).

    The roster is one list for the whole house. The owner's bots keep the positions (slots)
    they already hold; only which of them sits in which slot changes: ``ids`` first, in that
    order, then the owner's unlisted bots in their current relative order. No other bot moves,
    so two profiles reordering at once cannot disturb each other (one read-modify-write under
    :data:`_ROSTER_LOCK`). Raises ``KeyError(id)`` for an id that is not one of the owner's
    personal bots and ``ValueError(id)`` for a duplicate, before anything is written. Returns
    the owner's bot ids in their new order."""
    with _ROSTER_LOCK:
        bots = load_bots()
        slots = [i for i, b in enumerate(bots)
                 if b.scope == "personal" and owner_profile_id and b.owner_profile == owner_profile_id]
        mine = {bots[i].id: bots[i] for i in slots}
        for bid in ids:
            if bid not in mine:
                raise KeyError(bid)
        seen: set[str] = set()
        for bid in ids:
            if bid in seen:
                raise ValueError(bid)
            seen.add(bid)
        new_mine = [mine[b] for b in ids] + [bots[i] for i in slots if bots[i].id not in seen]
        new = list(bots)
        for slot, b in zip(slots, new_mine, strict=True):
            new[slot] = b
        if [b.id for b in new] != [b.id for b in bots] or any(
                b.order != i for i, b in enumerate(bots)):
            # `order` is renumbered to the list position, so the file says the same as the list.
            _write_bots(_roster_entries([replace(b, order=i) for i, b in enumerate(new)]))
        return [b.id for b in new_mine]


def get_bot(bot_id: str) -> Bot | None:
    for b in load_bots():
        if b.id == bot_id:
            return b
    return None


def resolve_bot(bot_id: str | None) -> Bot | None:
    """get_bot, but case-forgiving — for the agent-facing API boundary.

    The gateway lowercases whole session keys, so agents routinely echo
    lowercase ids (`scout`, `ai_swift`) back at REST endpoints whose roster
    ids are mixed-case. Exact match wins; otherwise a UNIQUE case-insensitive
    match resolves. Callers must persist the returned bot's `.id`, never the
    raw input — otherwise a `daily-scout-…` thread forks off `daily-Scout-…`.
    """
    if not bot_id:
        return None
    bot = get_bot(bot_id)
    if bot:
        return bot
    matches = [b for b in load_bots() if b.id.lower() == bot_id.lower()]
    return matches[0] if len(matches) == 1 else None


@_again_if_changed
def save_bot_avatar(bot_id: str, avatar_filename: str) -> Bot | None:
    """Point a bot's avatar at a new file under AVATAR_DIR and persist it."""
    with _ROSTER_LOCK:
        return _save_bot_avatar(bot_id, avatar_filename)


def _save_bot_avatar(bot_id: str, avatar_filename: str) -> Bot | None:
    bots = load_bots()
    target = next((b for b in bots if b.id == bot_id), None)
    if not target:
        return None
    # Every non-avatar field is carried over verbatim, via the shared
    # serializer — spelling the list out by hand here is what dropped
    # `reactions` for every bot on an avatar upload until 2026-08-01.
    _write_bots(_roster_entries(
        [replace(b, avatar=avatar_filename) if b.id == bot_id else b for b in bots]))
    return get_bot(bot_id)


#: Roster writers read config.yaml, change one entry and write the whole file
#: back. Two of them interleaving (a Bots-tab save in each of two tabs, or a
#: persona save racing a Lookups toggle on the same row) lost whichever write
#: landed first: a test measured 10 lost updates in 10 rounds. The lock
#: serialises the read-modify-write; the file write itself is atomic already.
_ROSTER_LOCK = threading.RLock()


@_again_if_changed
def upsert_bot(bot: Bot) -> Bot:
    """Create-or-update ONE bot by id, leaving every other bot untouched.

    Used by the "Connect an AI" flow, which is the first writer that can add a
    bot the operator never listed by hand. An existing id is replaced in place
    (keeping its position in the file, so re-running the setup panel does not
    shuffle the sidebar); a new id lands at the end with the next free `order`.

    A caller that CHANGES a bot it read earlier should go through
    :func:`update_bot` so the read and the write happen under one lock.
    """
    with _ROSTER_LOCK:
        bots = load_bots()
        if any(b.id == bot.id for b in bots):
            merged = [bot if b.id == bot.id else b for b in bots]
        else:
            merged = [*bots, replace(bot, order=max((b.order for b in bots), default=-1) + 1)]
        _write_bots(_roster_entries(merged))
        return get_bot(bot.id)  # type: ignore[return-value]


@_again_if_changed
def update_bot(bot_id: str, mutate) -> Bot | None:
    """Read ONE bot, pass it through ``mutate`` and write the result back, all
    under the roster lock -- so two concurrent edits of the same bot (or of
    two bots) both land. None when there is no such bot. ``mutate`` receives
    the CURRENT bot and returns the bot to store; whatever it raises
    propagates unchanged (a route raises its own HTTPException there)."""
    with _ROSTER_LOCK:
        bot = get_bot(bot_id)
        if bot is None:
            return None
        return upsert_bot(mutate(bot))


def new_copy(template: Bot, *, id: str, owner_profile: str, avatar: str = "", order: int = 0,
             **own) -> Bot:
    """A linked copy of ``template`` ready for :func:`upsert_bot`: its inheritable fields are the
    template's current values (so nothing is stored as an override), the per-copy fields are the
    arguments (``own`` may set cloned_from, pack, hidden). Pools and reactions are off."""
    return Bot(**{**_view(template), "id": id, "scope": "personal",
                  "owner_profile": owner_profile, "template": template.id, "avatar": avatar,
                  "order": order, "overrides": {}, **own})


def detach(bot_id: str) -> Bot | None:
    """Turn a linked copy into a plain own bot holding its effective values (4.2): `template` and
    `overrides` are cleared and every field is written out, so it no longer follows the template.
    Used by untick-with-chats, Stop sharing, template delete. A bot that is not a linked copy is
    returned unchanged; None when there is no such bot."""
    return update_bot(bot_id, lambda b: replace(
        b, template="", overrides=None, resolved_view=None,
        detached_from=b.template or b.detached_from))


@_again_if_changed
def reset_overrides(bot_id: str) -> Bot | None:
    """Clear a linked copy's overrides so every inheritable field follows the template again
    (the picture file and per-copy fields are untouched). Returns the copy, None when there is
    no such bot. A copy whose template is gone, and a bot that is not a copy, is returned as is."""
    with _ROSTER_LOCK:
        bots = load_bots()
        b = next((x for x in bots if x.id == bot_id), None)
        if b is None or not b.template:
            return b
        tpl = next((x for x in bots if x.id == b.template and not x.template), None)
        if tpl is None:
            return b
        return upsert_bot(replace(b, **_view(tpl), overrides=None))


@_again_if_changed
def remove_bot(bot_id: str) -> bool:
    """Drop ONE bot from config.yaml. False when no such bot.

    Threads and messages are not touched: they live in the database and keep
    rendering with the bot's last name and avatar. Refuses (ValueError) to
    remove the last bot -- an empty roster makes load_bots() fall back to the
    shipped defaults, which would silently bring a bot back that the operator
    just removed.
    """
    with _ROSTER_LOCK:
        bots = load_bots()
        if not any(b.id == bot_id for b in bots):
            return False
        rest = [b for b in bots if b.id != bot_id]
        if not rest:
            raise ValueError("A DisPatch install needs at least one bot")
        _write_bots(_roster_entries(rest))
        return True


def derive_bot_id(name: str, taken: set[str]) -> str:
    """A fresh bot id from a display name: ``[a-z0-9_-]{1,32}``, never one that
    is in ``taken`` (compared case-insensitively -- the agent runtime lowercases
    session keys, so two ids that differ only by case would share history)."""
    import re
    base = re.sub(r"[^a-z0-9_-]+", "-", (name or "").lower()).strip("-_")[:28] or "bot"
    low = {t.lower() for t in taken}
    if base not in low:
        return base
    n = 2
    while f"{base}-{n}" in low:
        n += 1
    return f"{base}-{n}"


def is_direct(bot: Bot) -> bool:
    """A direct-API bot = the advisor backend (docs/advisor.md) with no `api`."""
    return bool(bot.advisor) and not bot.api


def direct_connected(bot: Bot) -> bool:
    """A direct-API bot with at least one provider entry."""
    if not is_direct(bot):
        return False
    return any(isinstance(p, dict) for p in (bot.advisor or {}).get("providers") or [])


def direct_tools_on(bot: Bot) -> bool:
    """Are the built-in lookups on for this direct-API bot?

    Mirrors advisor._parse_tools: true or a non-empty list = on; absent,
    false or [] = off."""
    raw = (bot.advisor or {}).get("tools")
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, (list, tuple, str)):
        return bool(raw)
    return False


#: Where a hand-picked `tools:` list is parked while the switch is off, so
#: switching it back on restores the list instead of "every tool".
TOOLS_PICKED_KEY = "tools_picked"


def set_direct_tools(advisor: dict | None, on: bool) -> dict:
    """The advisor block with the lookups switch set, keeping a hand-picked
    list. ``tools: [a, b]`` switched off becomes ``tools: false`` plus
    ``tools_picked: [a, b]``; switched on again, the list comes back. A plain
    true/false just flips. Returns a NEW dict (the input is not changed)."""
    adv = dict(advisor or {})
    current = adv.get("tools")
    picked = adv.pop(TOOLS_PICKED_KEY, None)
    if on:
        if isinstance(current, list) and current:
            return adv                      # already on, with a chosen subset
        adv["tools"] = picked if isinstance(picked, list) and picked else True
        return adv
    if isinstance(current, list) and current:
        adv[TOOLS_PICKED_KEY] = list(current)
    elif isinstance(picked, list) and picked:
        adv[TOOLS_PICKED_KEY] = picked      # off already; keep what was parked
    adv["tools"] = False
    return adv


def api_bot_count() -> int:
    """How many bots have a direct-provider backend configured: legacy `api:`
    bots plus direct-API (advisor-backend) bots with at least one provider.

    Cheap (load_bots is mtime-cached) and used by /api/auth/status so the
    frontend can decide whether to show the first-run setup card without
    probing anything.
    """
    return sum(1 for b in load_bots() if b.api or direct_connected(b))
