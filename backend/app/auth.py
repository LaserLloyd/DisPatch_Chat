"""Credentials, sessions and the brute-force throttle.

3.0 replaced the single shared PIN with *profiles* (``app/accounts.py``); 4.0 has three
roles, Admin, User and Basic, each profile with its own optional credential. The install's
PIN in ``security.yaml`` is the protected first Admin's PIN (stored role word ``owner``):
entering it (``POST /api/auth/unlock``) signs that Admin in, exactly as before.

A session belongs to a profile. A request that holds a valid session is that profile; any
other request (no or expired session) is an unsigned device, which lands on the lock-target
profile (the shared no-PIN default, "DisPatch") or on the profile list, depending on the
``lock_target`` setting. Authorisation itself lives in ``app/policy.py``.

Optionally ("remember_device_days" > 0 in security.yaml), the unlock screen
offers to REMEMBER the device: the session then survives restarts and never
idle-locks, for a sliding window of that many days. Only the SHA-256 of each
remembered token is persisted (``trusted-devices.yaml``); the token itself
lives solely in that device's cookie. Locking a remembered device forgets it,
and any PIN change forgets all of them. Deleting trusted-devices.yaml (or
setting the days to 0) is the recovery/kill switch.

Everything lives in one human-editable YAML file (``security.yaml``) in the data
dir, which is a recovery path: set ``pin:`` to reset, set it to ``""`` to remove
the lock, or delete the file. A findable RECOVERY-CODE.txt is the other path.

No third-party crypto: PBKDF2-HMAC-SHA256 from the stdlib, constant-time compare
via :func:`hmac.compare_digest`.
"""

from __future__ import annotations

import contextlib
import hashlib
import hmac
import json
import logging
import os
import secrets
import tempfile
import threading
import time
from dataclasses import dataclass, field

import yaml

from . import accounts, credentials, fsperm, statefile
from .config import DATA_DIR, ensure_dirs
from .contracts.permissions import Role

log = logging.getLogger("local-chat.auth")

SECURITY_PATH = DATA_DIR / "security.yaml"
RECOVERY_PATH = DATA_DIR / "RECOVERY-CODE.txt"
TRUSTED_PATH = DATA_DIR / "trusted-devices.yaml"
#: A setup token written by ``python -m app admin reset`` (see :func:`setup_token`).
SETUP_TOKEN_PATH = DATA_DIR / "SETUP-TOKEN.txt"

# Cost factor for the PIN KDF. 200,000 is the shipped floor and the only value
# a real deployment ever uses.
#
# ENV-ONLY override, deliberately. The test suite calls set_pin() 53 times
# (414 hashes after parametrisation) at ~47ms each — 19.4 seconds, 44% of the
# suite's remaining runtime, spent proving nothing except that PBKDF2 is slow,
# which is its job. Making it configurable turns that into ~0.
#
# It is read from the environment and NOT from security.yaml on purpose: a
# config file the app itself writes must never be able to weaken the KDF that
# protects it. Two tests assert the shipped default is still >= 200,000 so
# nobody can quietly lower it (see tests/test_auth_gate.py).
PBKDF2_ITERATIONS = int(os.environ.get("DISPATCH_PBKDF2_ITERATIONS", "200000"))
DEFAULT_LOCK_TIMEOUT = 600          # seconds of inactivity before auto-lock
MIN_PIN_LENGTH = 4

# Remembered ("keep this device signed in") devices.
DEFAULT_REMEMBER_DAYS = 30          # what the UI toggle enables
_MAX_TRUSTED = 10                   # oldest evicted beyond this
_TRUSTED_TOUCH_MIN = 3600.0         # persist last_seen at most this often (s)

# Recovery code charset: unambiguous (no O/0, I/1/L) so it's easy to read off
# the file and type back in. ~30^8 ≈ 6.5e11 combinations.
_RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

# Brute-force throttle. Three layers, so one noisy client cannot lock everybody out
# (the 2.x throttle was process-global: six bad PINs from one LAN client made the
# correct PIN fail for every device in the house):
#   1. per (device, profile): 5 consecutive failures, then 5 s doubling to ~5 min;
#   2. per client address: the same, at 3x the threshold (a device cookie is easy to
#      rotate, an address is not);
#   3. a global ceiling, high enough that only a distributed guesser reaches it.
_FAIL_LOCKOUT_AFTER = 5
_FAIL_BASE_COOLDOWN = 5.0           # seconds (doubles per extra failure, capped)
_IP_LOCKOUT_AFTER = 15
_GLOBAL_CEILING = 60                # failures in one window across the whole install
_GLOBAL_WINDOW = 600.0
_GLOBAL_COOLDOWN = 30.0
#: 4.3 (#4): successful credential-less sign-ins (picking a PIN-less profile) per client
#: address in one window, then 429. Picking mints a session every time, so it is capped.
_PICK_LIMIT = 20
_PICK_WINDOW = 600.0
#: 4.3 (#4): live sessions per profile and in all. Past the cap the oldest non-remembered
#: session is evicted; when every one of the profile's sessions is remembered the new
#: sign-in is refused (429 ``too_many_sessions``) instead.
#: 4.3 (#7): ``machine_loopback_trust`` of an install with no security.yaml yet. False:
#: a fresh install identifies machines by their key only. (The test suite models 2.x-upgraded
#: installs and sets it True in conftest, as it sets DISPATCH_ALLOW_OPEN_INSTALL; the 4.3
#: tests that check the shipped default set it back.) Not configurable: code only.
FRESH_INSTALL_LOOPBACK_TRUST = False
_MAX_SESSIONS_PER_PROFILE = 64
_MAX_SESSIONS = 2000

#: Admin sessions follow ``lock_timeout``; these are the other roles' idle windows (seconds)
#: unless security.yaml or the profile says otherwise. Keyed by ``Role`` value; the YAML keys
#: are ``session_timeout_user`` / ``session_timeout_basic`` (4.0; the 3.x
#: ``session_timeout_member`` / ``_restricted`` are read as a fallback).
DEFAULT_SESSION_TIMEOUTS = {"admin": None, "user": 3600, "basic": 1800}
#: 4.0: where a lock and an unsigned device land (``lock_target``).
LOCK_TARGETS = ("default_profile", "profile_list")

# Reentrant: load() may call revoke_all() while already holding the lock.
_lock = threading.RLock()

# token -> _Session. The live set. 4.4 (docs/design/lock-resume.md): every session also has
# a durable row (token SHA-256 only) in ``accounts.sessions``, so a restart or a deploy no
# longer signs anybody out: an unknown cookie is re-minted from its row while the row is
# within its idle window (or hold window) and the profile's epoch still matches.
_sessions: dict[str, _Session] = {}
#: 4.4: a LOCKED (held) session stays resumable with its profile's own credential this long
#: after it locked; then it is dropped (with its remembered-device trust). The install sets the
#: window with ``resume_hold_hours`` in security.yaml; this is the default and the fallback.
DEFAULT_HOLD_HOURS = 12
HOLD_HOURS_MIN, HOLD_HOURS_MAX = 1, 168
HOLD_SECONDS = DEFAULT_HOLD_HOURS * 3600      # the default window (do not use it for decisions)
#: 4.4: write a session's last use to its row at most this often (seconds).
_ROW_TOUCH_MIN = 60.0
# GLOBAL ceiling state (layer 3). Tests reset these two to zero between cases.
_fail_count = 0
_fail_until = 0.0
_fail_window_start = 0.0
#: (layer, namespace, ...) -> [consecutive failures, locked-until (monotonic)]
_buckets: dict[tuple, list] = {}
#: Credential checks running right now, per bucket key and install-wide: an attempt is
#: RESERVED before its secret is verified and released (and counted) after, so a burst of
#: parallel guesses cannot all be verified before the first failure is registered.
_inflight: dict[tuple, int] = {}
_g_inflight = 0
#: The database files whose stored throttle rows were loaded into the tables above.
_throttle_loaded: set[str] = set()
#: Serialises the write-through of the throttle tables (never held with ``_lock``).
_throttle_write_lock = threading.Lock()
#: A stored row not updated (and not locked) for this long is dropped.
_THROTTLE_ROW_TTL = 24 * 3600.0
#: (namespace, address bucket) -> monotonic times of recent credential-less sign-ins (#4)
_picks: dict[tuple, list[float]] = {}

_cache: tuple[float, SecurityConfig] | None = None

# sha256(token) hex -> {"created": epoch, "last_seen": epoch, "ua": str}.
# Lazy-loaded from TRUSTED_PATH; None = not loaded yet.
_trusted: dict[str, dict] | None = None
#: ``trusted-devices.yaml``'s mtime (ns) when ``_trusted`` was loaded or last saved; ``None`` =
#: the file did not exist. A different value means ANOTHER process (``python -m app``) edited it.
_trusted_sig: int | None = None
#: The file is there but could not be opened: the table above is not what it holds, so it is read
#: again on the next use and never saved over it.
_trusted_unread = False


def _trusted_file_sig() -> int | None:
    try:
        return TRUSTED_PATH.stat().st_mtime_ns
    except OSError:
        return None


_TEMPLATE = """\
# DisPatch Chat — security & lock settings.
#
# RESET / RECOVERY (no restart needed; picked up on the next request):
#   • Forgot the PIN or locked out?  set   pin: "1357"   -> becomes the new PIN
#   • Remove the lock entirely?      set   pin: ""        (empty quotes)
#   • Or simply delete this file     -> removes the lock entirely
#
# The PIN is NEVER stored in plaintext — only the salted PBKDF2 hash below.
# Quote numeric PINs (pin: "0042") so leading zeros are preserved.

# Plaintext PIN to (re)set. Normally null. If you type a value here it is hashed
# on the next load and this line is blanked back to null automatically.
pin: {pin}

# --- managed by the app; readable, but avoid hand-editing these ---
pin_hash: {pin_hash}
salt: {salt}
iterations: {iterations}
recovery_hash: {recovery_hash}
recovery_salt: {recovery_salt}

# Lock the device (back to the default profile or the profile list) after this
# many seconds with no activity.
lock_timeout_seconds: {lock_timeout}

# "Keep this device signed in": 0 disables the offer. When > 0, the sign-in
# screen offers to remember the device for this many days (sliding — renewed
# by use). Remembered devices skip the PIN across restarts and never
# idle-lock. Only hashed tokens are stored, in trusted-devices.yaml next to
# this file — delete that file (or set this to 0) to forget every device.
# Changing the PIN also forgets them all.
remember_device_days: {remember_days}

# How long a LOCKED session stays resumable ("Resume previous session" on the lock screen)
# with its profile's own credential, in hours (1..168; default 12). After that it is dropped
# with its remembered device. A missing or invalid value means 12.
resume_hold_hours: {hold_hours}

# API key for OpenClaw's inbound endpoints (/api/inject, /api/daily,
# POST /api/threads/<id>/messages). Remote (LAN/tailnet) callers must send
# X-API-Key: <value>; with api_token null, remote calls to these endpoints are
# REFUSED outright.
api_token: {api_token}

# After a rotation that asked for an overlap: the SHA-256 of the key it replaced and the time
# (seconds since 1970) until which that key still works. Set both to null to end it now.
api_token_previous: {api_token_previous}
api_token_previous_until: {api_token_previous_until}

# 3.x only (retired in 4.0; read once by migration 010, which turns it into lock_target
# below). It no longer changes anything.
anonymous_access: {anonymous_access}

# On-box processes (agents, crons) on 127.0.0.1 are trusted as MACHINES while this is
# true - the 2.x behaviour, kept so upgraded installs keep working. A fresh install starts
# with false (4.3). Set it to false once your crons send the api_token: then a machine is
# identified by its key alone, not by where it runs. Either way a key that is SENT must be
# right: a wrong one is refused (401) even from this computer.
machine_loopback_trust: {machine_loopback_trust}

# Reverse proxies whose X-Forwarded-For / X-Forwarded-Proto are believed (4.3), as a list of
# addresses or CIDR ranges, e.g. ["192.0.2.0/24"]. A loopback peer (Tailscale Serve) is
# always believed. The environment variable DISPATCH_TRUSTED_PROXIES (comma separated) adds to
# this list. Anything else is the client itself: its forwarding headers are ignored.
trusted_proxies: {trusted_proxies}

# DNS-rebinding guard (4.3): the names and addresses people use to reach this DisPatch.
# This computer's own names (localhost, its hostname, <hostname>.local and
# its Tailscale Serve name), every address of its network interfaces, the public URL and
# the trusted proxies above are always allowed. List anything else here, e.g.
# ["chat.example.net", "*.home.example"] ("*." = any name under it). The environment
# variable DISPATCH_ALLOWED_HOSTS (comma separated) adds to this list.
allowed_hosts: {allowed_hosts}

# What happens when a request names this server by something not on that list:
#   log     - let it through, and list the name in Settings > System > Network (default)
#   enforce - refuse it (HTTP 421). Switch to enforce once that list shows only names you
#             know. Locked out? Set this back to log and restart DisPatch.
# DISPATCH_HOST_CHECK overrides it.
host_check: {host_check}

# The machine scopes an api_token holder gets (null = all of them). See
# docs/contracts/permissions.json for the names.
machine_scopes: {machine_scopes}

# Where the screen goes when someone locks it, and what a device that has not signed in
# sees (4.0):
#   default_profile - the profile named by default_profile below (a shared User profile
#                     with no PIN, "DisPatch" on a fresh install). Everyone who reaches
#                     the app lands there; agents and voice cloning are always off for it.
#   profile_list    - the sign-in screen with the profile tiles.
lock_target: {lock_target}
default_profile: {default_profile}

# Idle seconds before a session of each role locks. Admins follow
# lock_timeout_seconds above. A profile can override its own in People & Profiles.
session_timeout_user: {timeout_member}
session_timeout_basic: {timeout_restricted}
"""


#: 4.3 Fable: security.yaml ``host_check`` values (``policy.host_check_mode``).
HOST_CHECK_MODES = ("log", "enforce")


@dataclass
class SecurityConfig:
    pin_hash: str | None = None
    salt: str | None = None
    iterations: int = PBKDF2_ITERATIONS
    lock_timeout: int = DEFAULT_LOCK_TIMEOUT
    api_token: str | None = None
    #: The replaced key while a rotation's overlap lasts: its SHA-256 (256 random bits need no
    #: slow hash) and the wall-clock second it ends.
    api_token_previous: str | None = None
    api_token_previous_until: int = 0
    recovery_hash: str | None = None
    recovery_salt: str | None = None
    remember_days: int = 0
    resume_hold_hours: int = DEFAULT_HOLD_HOURS
    machine_loopback_trust: bool = True
    anonymous_access: str = "restricted"          # LEGACY 3.x key (restricted | none), kept only so migration 010 can read it
    machine_scopes: list[str] | None = None
    session_timeouts: dict = field(default_factory=lambda: {
        "user": DEFAULT_SESSION_TIMEOUTS["user"],
        "basic": DEFAULT_SESSION_TIMEOUTS["basic"]})
    #: 4.0: ``default_profile`` | ``profile_list`` (top-level security.yaml keys, NOT under a
    #: ``people:`` mapping). Default ``profile_list``: an upgraded install shows the sign-in
    #: screen until migration 010 (or an Admin) names a default profile.
    lock_target: str = "profile_list"
    #: 4.0: the id of the default (lock-target) profile, or None.
    default_profile: str | None = None
    #: 4.3 (#5): addresses / CIDR ranges of reverse proxies whose forwarding headers are
    #: believed (besides loopback and ``DISPATCH_TRUSTED_PROXIES``).
    trusted_proxies: list[str] = field(default_factory=list)
    #: 4.3 Fable: extra Host names this install answers to (``policy.host_allowed``), and
    #: what a stranger gets: ``log`` (default) or ``enforce`` (421).
    allowed_hosts: list[str] = field(default_factory=list)
    host_check: str = "log"
    #: Set only by :func:`load` when the file could not be opened just now: closed like a damaged
    #: file, but nothing is ended, deleted, cached or written on the strength of it. No annotation
    #: on purpose: it says something about this reading, so it is not a field of the file.
    unavailable = False
    #: Set with it, and for a damaged file: this is the locked stand-in, never to be saved.
    stand_in = False

    @property
    def pin_set(self) -> bool:
        return bool(self.pin_hash and self.salt)


@dataclass
class _Session:
    """A signed-in session. Its mere existence (and not being expired) is what makes a
    request that profile; an unsigned device has none and lands on the lock target.

    ``persistent`` sessions belong to a remembered device: they are exempt from
    the idle timeout and are validated against the trusted-device store (which
    also lets them be re-minted from the cookie after a restart)."""
    token: str
    last_seen: float        # time.monotonic()
    persistent: bool = False
    #: Whose session this is. ``None`` = minted before accounts existed (or on an
    #: install whose owner row has not been created yet): the Owner.
    profile_id: str | None = None
    device_id: str | None = None
    epoch: int = 0          # the profile's epoch at issue; a bump kills the session
    #: 4.4: wall-clock time this session was LOCKED (held), or None. A held session is
    #: nobody on every route; only POST /api/auth/resume with its credential un-holds it.
    locked_at: float | None = None
    #: 4.4: "Keep this device unlocked": exempt from the idle lock. Only a remembered
    #: (persistent) session of a non-Basic profile can carry it.
    keep_unlocked: bool = False
    #: wall-clock time of the last row write of last_seen (throttle, not state)
    row_seen: float = 0.0
    #: wrong resume attempts against this hold (4.4: the hold is dropped at the limit)
    resume_fails: int = 0
    #: monotonic time a credential minted this session (0 = re-minted after a restart):
    #: "Keep this device unlocked" right after a sign-in needs no second credential
    issued: float = 0.0
    #: monotonic time of the last GENUINE use reported by a tab (the socket's "active" /
    #: "send" frames). Unlike last_seen, a page's own background polling never moves it, so
    #: it can tell "another tab is in use" from "a tab is open" (idle_due). 0 = unknown.
    user_seen: float = 0.0


# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #


def _clean(v) -> str | None:
    """Normalise a YAML scalar to a non-empty string or None."""
    if v is None:
        return None
    s = str(v).strip()
    if s == "" or s.lower() == "null":
        return None
    return s


def _pos_int(v, default: int) -> int:
    try:
        n = int(v)
        return n if n > 0 else default
    except (TypeError, ValueError):
        return default


def _nonneg_int(v, default: int) -> int:
    try:
        n = int(v)
        return n if n >= 0 else default
    except (TypeError, ValueError):
        return default


def _hold_hours(v) -> int:
    """``resume_hold_hours``: a whole number of hours, 1..168; anything else is the default.
    Never raises (a bool or a fractional number is not a whole number of hours)."""
    if isinstance(v, bool) or isinstance(v, float):
        return DEFAULT_HOLD_HOURS
    try:
        n = int(str(v).strip()) if isinstance(v, str) else int(v)
    except (TypeError, ValueError, OverflowError):
        return DEFAULT_HOLD_HOURS
    return n if HOLD_HOURS_MIN <= n <= HOLD_HOURS_MAX else DEFAULT_HOLD_HOURS


def hold_seconds(cfg: SecurityConfig | None = None) -> int:
    """The one place the hold setting becomes seconds."""
    cfg = cfg or load()
    return _hold_hours(cfg.resume_hold_hours) * 3600


def _flag(v, default: bool) -> bool:
    if isinstance(v, bool):
        return v
    if v is None:
        return default
    return str(v).strip().lower() in ("1", "true", "yes", "on")


def _scope_list(v) -> list[str] | None:
    if v is None:
        return None
    if isinstance(v, str):
        v = [v]
    if not isinstance(v, list):
        return None
    return [str(x) for x in v if str(x).strip()]


def _y(v) -> str:
    """Render a Python scalar as a YAML value for the template."""
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    s = str(v).replace("\\", "\\\\").replace('"', '\\"')
    return f'"{s}"'


def _hash_pin(pin: str, salt_hex: str, iterations: int) -> str:
    dk = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), bytes.fromhex(salt_hex), iterations)
    return dk.hex()


class SecurityUnreadable(OSError):
    """security.yaml is there but cannot be used, so nothing may be saved into it: what a writer
    holds is the locked stand-in, not the file. The message is shown to people."""

    code = "security_file_unreadable"

    def __init__(self) -> None:
        super().__init__("DisPatch cannot read its security settings (security.yaml), so nothing was changed. "
                         "That file needs repairing, or putting back from a backup.")


def require_readable() -> None:
    """Raise :class:`SecurityUnreadable` before a change is prepared: the stand-in is shared, and
    a change to it alone would already count (a new API key, trust for local programs)."""
    if unreadable():
        raise SecurityUnreadable


def _write(cfg: SecurityConfig, plaintext_pin: str | None = None, *,
           replace_unreadable: bool = False) -> None:
    if cfg.stand_in and not replace_unreadable:
        # ``cfg`` is the stand-in, not the file: writing it would drop the PIN and the API key, and
        # turn damage somebody can repair into a file that is locked for good.
        _bust_cache()
        raise SecurityUnreadable
    ensure_dirs()
    text = _TEMPLATE.format(
        pin=_y(plaintext_pin),
        pin_hash=_y(cfg.pin_hash),
        salt=_y(cfg.salt),
        iterations=cfg.iterations,
        recovery_hash=_y(cfg.recovery_hash),
        recovery_salt=_y(cfg.recovery_salt),
        lock_timeout=cfg.lock_timeout,
        remember_days=cfg.remember_days,
        hold_hours=_hold_hours(cfg.resume_hold_hours),
        api_token=_y(cfg.api_token),
        api_token_previous=_y(cfg.api_token_previous),
        api_token_previous_until=_y(cfg.api_token_previous_until or None),
        machine_loopback_trust=_y(bool(cfg.machine_loopback_trust)),
        anonymous_access=_y(cfg.anonymous_access if cfg.anonymous_access in ("restricted", "none")
                            else "restricted"),
        machine_scopes=_y(None) if cfg.machine_scopes is None
        else "[" + ", ".join(_y(x) for x in cfg.machine_scopes) + "]",
        trusted_proxies="[" + ", ".join(_y(x) for x in (cfg.trusted_proxies or [])) + "]",
        allowed_hosts="[" + ", ".join(_y(x) for x in (cfg.allowed_hosts or [])) + "]",
        host_check=_y(cfg.host_check if cfg.host_check in HOST_CHECK_MODES else "log"),
        timeout_member=_pos_int(cfg.session_timeouts.get("user"), DEFAULT_SESSION_TIMEOUTS["user"]),
        timeout_restricted=_pos_int(cfg.session_timeouts.get("basic"),
                                    DEFAULT_SESSION_TIMEOUTS["basic"]),
        lock_target=_y(cfg.lock_target if cfg.lock_target in LOCK_TARGETS else "profile_list"),
        default_profile=_y(cfg.default_profile),
    )
    # Atomic + 0600: the file holds the
    # api_token and PIN hash, and a crash mid-write (or a concurrent reader
    # during a PIN change) must never observe a truncated/partial file — an
    # unparseable security.yaml now fails CLOSED (see load()).
    SECURITY_PATH.parent.mkdir(parents=True, exist_ok=True)
    with contextlib.suppress(OSError):
        # A damaged file still holds the API key and the settings somebody may want back.
        statefile.keep_damaged(SECURITY_PATH, yaml.safe_load)
    fd, tmp_name = tempfile.mkstemp(dir=str(SECURITY_PATH.parent), prefix=".security.yaml.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.chmod(tmp_name, 0o600)
        fsperm.ensure_private(tmp_name)      # Windows: chmod says nothing there, the ACL does
        os.replace(tmp_name, SECURITY_PATH)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp_name)
        raise


def _gen_recovery_code() -> str:
    raw = "".join(secrets.choice(_RECOVERY_ALPHABET) for _ in range(8))
    return f"LC-{raw[:4]}-{raw[4:]}"


def _norm_code(code: str) -> str:
    """Normalise a recovery code for comparison: alnum only, upper-cased."""
    return "".join(ch for ch in str(code).upper() if ch.isalnum())


def _ensure_recovery(cfg: SecurityConfig, rotate: bool) -> None:
    """Make sure a recovery code exists, writing it to a findable text file.

    Called whenever a PIN is set. The plaintext code lives only in
    RECOVERY-CODE.txt (and the startup log) — the config stores just its hash.
    """
    if not (rotate or not cfg.recovery_hash):
        return
    code = _gen_recovery_code()
    salt = secrets.token_hex(16)
    cfg.recovery_salt = salt
    cfg.recovery_hash = _hash_pin(_norm_code(code), salt, cfg.iterations)
    try:
        ensure_dirs()
        RECOVERY_PATH.write_text(
            "DisPatch Chat — PIN RECOVERY CODE\n"
            "=================================\n\n"
            "Forgot your PIN? On the lock screen tap \"Forgot PIN?\" and enter:\n\n"
            f"    {code}\n\n"
            "That resets the lock so you can set a new PIN (or run without one).\n"
            "Keep this file private — anyone with this code can reset the PIN.\n"
            "It is regenerated each time you change the PIN.\n",
            encoding="utf-8",
        )
        # Owner-only: the code bypasses the PIN, so keep it off any group/other
        # read (write_text honours umask, which is not guaranteed to be 0077).
        os.chmod(RECOVERY_PATH, 0o600)
        fsperm.ensure_private(RECOVERY_PATH)
    except OSError as e:
        log.warning("could not write recovery file %s: %s", RECOVERY_PATH, e)
    # Never log the code itself — journald persists across reboots and is swept
    # into log/support bundles. Point the operator at the 0600 file instead.
    log.warning("PIN recovery code regenerated → %s", RECOVERY_PATH)


def _drop_recovery(cfg: SecurityConfig) -> None:
    cfg.recovery_hash = None
    cfg.recovery_salt = None
    with contextlib.suppress(OSError):
        RECOVERY_PATH.unlink(missing_ok=True)


# --------------------------------------------------------------------------- #
# Config load / persistence
# --------------------------------------------------------------------------- #

# Sentinel used when security.yaml EXISTS but cannot be read/parsed. It never
# equals a hex PBKDF2 digest, so pin_set is True but no PIN (and no recovery
# code) can ever verify — the app stays locked until the file is fixed.
_LOCKDOWN_HASH = "!unreadable-security-yaml!"


def _lockdown_config() -> SecurityConfig:
    """FAIL-CLOSED config: locked, with no way to mint a full session."""
    cfg = SecurityConfig(pin_hash=_LOCKDOWN_HASH, salt="00" * 16,
                         machine_loopback_trust=False, machine_scopes=[])
    cfg.stand_in = True
    return cfg


#: Waits between tries when security.yaml cannot be opened or does not parse. An editor saves by
#: emptying the file first, and on Windows a virus scanner or a backup may hold it for a moment.
_READ_RETRY_S = (0.02, 0.08, 0.2)
#: After every try failed, single tries (no waiting) for this long: load() runs several times
#: per request and must not add the waits up.
_READ_BACKOFF_S = 2.0
_read_failed_at: float | None = None


def _read_security() -> dict:
    """security.yaml as a mapping. Raises ``OSError`` (cannot be opened) or ``yaml.YAMLError``
    (damaged) only after a few tries: ending every session is not for a passing condition."""
    global _read_failed_at
    recent = _read_failed_at is not None and time.monotonic() - _read_failed_at < _READ_BACKOFF_S
    for wait in (*(() if recent else _READ_RETRY_S), None):
        try:
            loaded = yaml.safe_load(SECURITY_PATH.read_text(encoding="utf-8"))
            if not isinstance(loaded, dict):
                # An empty/scalar file is just as suspect as invalid YAML (a
                # truncated write, a botched hand-edit): fail closed the same
                # way. Removing the lock is done by DELETING the file.
                raise yaml.YAMLError(f"expected a mapping, got {type(loaded).__name__}")
            _read_failed_at = None
            return loaded
        except UnicodeDecodeError as e:
            err: Exception = yaml.YAMLError(str(e))
        except (yaml.YAMLError, OSError) as e:
            err = e
        if wait is None:
            _read_failed_at = time.monotonic()
            raise err
        time.sleep(wait)
    raise AssertionError("unreachable")


def load() -> SecurityConfig:
    """Read security.yaml (cached by mtime), applying any plaintext `pin:` set.

    No file means "no lock" — and we do NOT create one until a PIN is actually
    set, keeping the app zero-config until the user opts in.
    """
    global _cache
    with _lock:
        mtime = 0.0
        try:
            mtime = SECURITY_PATH.stat().st_mtime
            there = True
        except (FileNotFoundError, NotADirectoryError):
            there = False
        except OSError:
            there = True                 # it cannot be looked at: that is not "no lock"
        if not there:
            _cache = None
            # 4.3 (#7): a fresh install (no security.yaml yet) does not trust on-box
            # processes as machines; the first write persists that. An existing file
            # without the key still reads True (an upgrade keeps its behaviour).
            return SecurityConfig(machine_loopback_trust=FRESH_INSTALL_LOOPBACK_TRUST)

        if _cache and _cache[0] == mtime:
            return _cache[1]

        try:
            raw = _read_security()
        except OSError as e:
            # It could not be OPENED: that says nothing about what is in it. Closed for as long
            # as it lasts (no PIN verifies, no session resolves), but nothing is ended or
            # deleted and nothing is cached, so the next read that works puts all of it back.
            log.error("security.yaml could not be opened (%s): sign-in is closed until it can be", e)
            cfg = _lockdown_config()
            cfg.unavailable = True
            return cfg
        except yaml.YAMLError as e:
            # FAIL CLOSED. The file exists, so a lock was (very likely)
            # configured — treating a corrupt/unreadable file as "no lock"
            # would silently serve everything unlocked on a LAN-reachable
            # port. Stay locked with no unlockable PIN until it's fixed.
            log.error("security.yaml exists but cannot be read/parsed (%s) — "
                      "FAILING CLOSED: every device stays signed out (sign-in screen only). Fix or "
                      "delete %s to recover.", e, SECURITY_PATH)
            # Fail closed means fail closed for sessions ALREADY MINTED too.
            # Lockdown made it impossible to unlock from here on, but every
            # full session handed out before the file went bad kept working —
            # so the state entered because the security config can no longer be
            # trusted still had unlocked devices walking around in it. The
            # plaintext-PIN path above has always cleared both; this one now
            # matches it.
            _sessions.clear()
            # 4.4: and their durable rows, or a restart would re-mint them.
            with contextlib.suppress(Exception):
                accounts.drop_all_sessions()
            _wipe_trusted()
            cfg = _lockdown_config()
            _cache = (mtime, cfg)
            return cfg

        cfg = SecurityConfig(
            pin_hash=_clean(raw.get("pin_hash")),
            salt=_clean(raw.get("salt")),
            iterations=_pos_int(raw.get("iterations"), PBKDF2_ITERATIONS),
            lock_timeout=_pos_int(raw.get("lock_timeout_seconds"), DEFAULT_LOCK_TIMEOUT),
            api_token=_clean(raw.get("api_token")),
            api_token_previous=_clean(raw.get("api_token_previous")),
            api_token_previous_until=_nonneg_int(raw.get("api_token_previous_until"), 0),
            recovery_hash=_clean(raw.get("recovery_hash")),
            recovery_salt=_clean(raw.get("recovery_salt")),
            remember_days=_nonneg_int(raw.get("remember_device_days"), 0),
            resume_hold_hours=_hold_hours(raw.get("resume_hold_hours")),
            machine_loopback_trust=_flag(raw.get("machine_loopback_trust"), True),
            anonymous_access=("none" if str(raw.get("anonymous_access") or "").strip().lower() == "none"
                              else "restricted"),
            machine_scopes=_scope_list(raw.get("machine_scopes")),
            session_timeouts={
                "user": _pos_int(raw.get("session_timeout_user", raw.get("session_timeout_member")),
                                 DEFAULT_SESSION_TIMEOUTS["user"]),
                "basic": _pos_int(raw.get("session_timeout_basic",
                                          raw.get("session_timeout_restricted")),
                                  DEFAULT_SESSION_TIMEOUTS["basic"]),
            },
            lock_target=("default_profile"
                         if str(raw.get("lock_target") or "").strip().lower() == "default_profile"
                         else "profile_list"),
            default_profile=_clean(raw.get("default_profile")),
            trusted_proxies=_scope_list(raw.get("trusted_proxies")) or [],
            allowed_hosts=_scope_list(raw.get("allowed_hosts")) or [],
            host_check=("enforce" if str(raw.get("host_check") or "").strip().lower() == "enforce"
                        else "log"),
        )

        # Apply a plaintext `pin:` recovery/set directive, then blank it out.
        plain = raw.get("pin")
        dirty = False
        if plain is not None:
            plain = str(plain)
            if plain == "":
                cfg.pin_hash = None          # explicit reset: remove the lock
                cfg.salt = None
                _drop_recovery(cfg)
                log.info("security.yaml: PIN cleared via plaintext reset")
            else:
                salt = secrets.token_hex(16)
                cfg.pin_hash = _hash_pin(plain, salt, cfg.iterations)
                cfg.salt = salt
                _ensure_recovery(cfg, rotate=True)
                log.info("security.yaml: PIN (re)set via plaintext directive")
            _revoke_owner_sessions()         # any change to the PIN logs the owner out
            _sync_owner_pin(cfg)
            dirty = True
        # Backfill a recovery code for a PIN set before this feature existed.
        elif cfg.pin_set and not cfg.recovery_hash:
            _ensure_recovery(cfg, rotate=True)
            dirty = True

        if dirty:
            _write(cfg, plaintext_pin=None)
            try:
                mtime = SECURITY_PATH.stat().st_mtime
            except OSError:
                pass

        _cache = (mtime, cfg)
        return cfg


def unreadable() -> bool:
    """Is security.yaml there but damaged or not readable? Then no PIN can be checked, right or
    wrong, and saying "Incorrect PIN" would send the owner looking for the wrong fault."""
    return load().stand_in


def _bust_cache() -> None:
    global _cache
    _cache = None


def is_pin_set() -> bool:
    return load().pin_set


def lock_timeout() -> int:
    return load().lock_timeout


def set_pin(new_pin: str) -> None:
    """Set/replace the real PIN, rotate the recovery code, log out all sessions."""
    with _lock:
        require_readable()               # first: the new hash would hide that ``cfg`` is the stand-in
        cfg = load()
        salt = secrets.token_hex(16)
        cfg.pin_hash = _hash_pin(new_pin, salt, cfg.iterations)
        cfg.salt = salt
        _ensure_recovery(cfg, rotate=True)
        _write(cfg)
        _bust_cache()
        _revoke_owner_sessions()
        _sync_owner_pin(cfg)
        burn_setup_token()               # the install is claimed: a pending setup token is void


def clear_pin() -> None:
    """Remove the PIN entirely and drop the recovery code.

    On a 2.x-style install (the owner has no password) that is "remove the lock":
    the mirrored owner row goes too and the app is open again. If the owner has a
    password the install stays claimed - the PIN was only one way in."""
    with _lock:
        cfg = load()
        cfg.pin_hash = None
        cfg.salt = None
        _drop_recovery(cfg)
        # `admin reset` and the recovery file are the way out of a security.yaml nobody can
        # open; the network never gets here in that state (no session, no code verifies).
        _write(cfg, replace_unreadable=True)
        _bust_cache()
        _revoke_owner_sessions()
        _sync_owner_pin(cfg)


def _revoke_owner_sessions() -> None:
    """End the Owner's sessions (and any session minted before accounts existed) and
    forget the Owner's remembered devices. Other profiles stay signed in: changing the
    Owner's PIN must not log the children out."""
    owner = accounts.get_owner()
    oid = owner.id if owner is not None else None
    with _lock:
        for t in [t for t, s in _sessions.items() if s.profile_id is None or s.profile_id == oid]:
            _sessions.pop(t, None)
        store = _trusted_store()
        gone = [h for h, e in store.items() if not e.get("profile_id") or e.get("profile_id") == oid]
        for h in gone:
            store.pop(h, None)
        if gone:
            if store:
                with contextlib.suppress(OSError):
                    _save_trusted()
            else:
                _wipe_trusted()
        if oid:
            with contextlib.suppress(Exception):
                accounts.drop_profile_sessions(oid)


def _sync_owner_pin(cfg: SecurityConfig) -> None:
    """Keep the Owner profile's PIN in step with security.yaml's.

    security.yaml stays the home of the Owner's PIN (its recovery directive and
    RECOVERY-CODE keep working, and a 2.x binary still reads it); the profile row
    mirrors it in the self-describing format so the People screen can show "has a
    PIN" and the quick-switch list can verify it like any other profile's."""
    try:
        owner = accounts.get_owner()
        mirror = (credentials.legacy_string(cfg.pin_hash, cfg.salt, cfg.iterations)
                  if cfg.pin_set and cfg.pin_hash != _LOCKDOWN_HASH else None)
        if owner is None:
            if mirror:
                accounts.create_profile("Owner", Role.ADMIN, protected=True, pin_hash=mirror)
            return
        if owner.pin_hash != mirror:
            # 4.0: the protected Admin's row is NEVER deleted here (every chat, file and
            # corpus it owns hangs off its id). Removing the PIN (the documented "delete
            # security.yaml" recovery) clears the mirror; the install reads as unclaimed
            # again until a PIN or password exists, and the same row takes it back.
            accounts.update_profile(owner.id, pin_hash=mirror)
    except accounts.AccountError:
        log.warning("could not mirror the PIN onto the owner profile", exc_info=True)


def ensure_owner_for_pin() -> accounts.Profile | None:
    """Create the Owner row for a PIN-only (2.x) install on first use. Idempotent."""
    cfg = load()
    if accounts.get_owner() is None and cfg.pin_set:
        _sync_owner_pin(cfg)
    return accounts.get_owner()


def verify_recovery(code: str) -> bool:
    cfg = load()
    if not (cfg.recovery_hash and cfg.recovery_salt):
        return False
    cand = _hash_pin(_norm_code(code), cfg.recovery_salt, cfg.iterations)
    return hmac.compare_digest(cand, cfg.recovery_hash)


def verify_pin(pin: str) -> bool:
    """True if `pin` matches the configured PIN (constant-time)."""
    cfg = load()
    if not cfg.pin_set or not (cfg.salt and cfg.pin_hash):
        return False
    cand = _hash_pin(pin, cfg.salt, cfg.iterations)
    return hmac.compare_digest(cand, cfg.pin_hash)


def verify_api_token(token: str) -> bool:
    cfg = load()
    if not (cfg.api_token and token):
        return False
    try:
        if hmac.compare_digest(token, cfg.api_token):
            return True
    except TypeError:        # non-ASCII header value
        return False
    return bool(previous_api_token_until(cfg)
                and hmac.compare_digest(_token_hash(token), cfg.api_token_previous or ""))


#: The longest a replaced machine key may go on working (hours).
ROTATE_OVERLAP_MAX_HOURS = 168


def previous_api_token_until(cfg: SecurityConfig | None = None) -> int:
    """The second until which the replaced machine key still works, or 0 when none does."""
    cfg = cfg or load()
    until = cfg.api_token_previous_until
    return until if cfg.api_token and cfg.api_token_previous and time.time() < until else 0


def new_api_token(cfg: SecurityConfig, overlap_hours: int = 0) -> str:
    """Put a fresh machine key into ``cfg`` (the caller writes it) and return it.

    By default the old key stops at once, which is what a leaked key needs. With
    ``overlap_hours`` it goes on working that long, so scripts on other machines can be
    changed one by one; only its hash is kept. Never more than one old key."""
    hours = max(0, min(int(overlap_hours), ROTATE_OVERLAP_MAX_HOURS))
    if hours and cfg.api_token:
        cfg.api_token_previous = _token_hash(cfg.api_token)
        cfg.api_token_previous_until = int(time.time()) + hours * 3600
    else:
        cfg.api_token_previous, cfg.api_token_previous_until = None, 0
    cfg.api_token = secrets.token_urlsafe(32)
    return cfg.api_token


# --------------------------------------------------------------------------- #
# Trusted ("remembered") devices
# --------------------------------------------------------------------------- #


def _token_hash(token: str) -> str:
    # Plain SHA-256 (no KDF needed): the token is 256 bits of urandom, so the
    # hash only has to stop a leaked trusted-devices.yaml from minting sessions.
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _trusted_store() -> dict[str, dict]:
    """Lazy-load the trusted-device store. A corrupt/unreadable file FAILS
    CLOSED the convenient way: no device is trusted, PIN entry still works."""
    global _trusted, _trusted_sig, _trusted_unread
    with _lock:
        if _trusted is not None and not _trusted_unread and _trusted_sig == _trusted_file_sig():
            return _trusted
        # First use, or the file changed under us (a command-line reset deleted or rewrote it).
        _trusted_sig = _trusted_file_sig()
        _trusted_unread = False
        _trusted = {}
        # Opened, not asked for first: from Python 3.14 on ``Path.exists()`` answers "no" for a
        # file it could not look at, and "no such file" is the one answer that may be saved over.
        try:
            raw = yaml.safe_load(TRUSTED_PATH.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and isinstance(raw.get("devices"), dict):
                for h, meta in raw["devices"].items():
                    if isinstance(h, str) and isinstance(meta, dict):
                        _trusted[h] = {
                            "created": float(meta.get("created") or 0.0),
                            "last_seen": float(meta.get("last_seen") or 0.0),
                            "ua": str(meta.get("ua") or "")[:160],
                            "profile_id": str(meta.get("profile_id") or ""),
                        }
            else:
                log.error("trusted-devices.yaml is not the expected mapping "
                          "— ignoring it (devices must re-enter the PIN)")
        except (FileNotFoundError, NotADirectoryError):
            pass
        except OSError as e:
            _trusted_unread = True
            log.error("trusted-devices.yaml could not be opened (%s): no device is "
                      "remembered until it can be", e)
        except (yaml.YAMLError, TypeError, ValueError) as e:
            log.error("trusted-devices.yaml unreadable (%s) — ignoring it "
                      "(devices must re-enter the PIN)", e)
        return _trusted


def _save_trusted() -> None:
    """Atomic 0600 write, mirroring security.yaml's discipline."""
    global _trusted_sig
    if _trusted_unread:
        raise OSError("trusted-devices.yaml could not be read, so it is not replaced")
    store = _trusted_store()
    text = (
        "# DisPatch Chat — remembered (\"keep this device signed in\") devices.\n"
        "# Only SHA-256 hashes of the device tokens live here — the tokens\n"
        "# themselves exist only in each device's cookie. DELETE THIS FILE to\n"
        "# forget every remembered device at once (picked up immediately).\n"
        + yaml.safe_dump({"devices": store}, sort_keys=True)
    )
    TRUSTED_PATH.parent.mkdir(parents=True, exist_ok=True)
    statefile.keep_damaged(TRUSTED_PATH, yaml.safe_load)
    fd, tmp_name = tempfile.mkstemp(dir=str(TRUSTED_PATH.parent), prefix=".trusted-devices.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.chmod(tmp_name, 0o600)
        fsperm.ensure_private(tmp_name)
        os.replace(tmp_name, TRUSTED_PATH)
        _trusted_sig = _trusted_file_sig()
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp_name)
        raise


def _wipe_trusted() -> None:
    global _trusted, _trusted_sig, _trusted_unread
    with _lock:
        _trusted = {}
        _trusted_unread = False
        with contextlib.suppress(OSError):
            TRUSTED_PATH.unlink(missing_ok=True)
        _trusted_sig = _trusted_file_sig()


def _trusted_entry(token: str, days: int) -> dict | None:
    """The live store entry for `token`, or None (expired ones are dropped)."""
    store = _trusted_store()
    e = store.get(_token_hash(token))
    if e is None:
        return None
    if (time.time() - e["last_seen"]) > days * 86400:
        store.pop(_token_hash(token), None)
        with contextlib.suppress(OSError):
            _save_trusted()
        return None
    return e


def device_hash(token: str) -> str:
    """The identity a remembered device is stored under (trusted-devices.yaml
    key). Other per-device state (push subscriptions) keys on the same value,
    so it dies with the trust."""
    return _token_hash(token)


def trusted_device_live(token_hash: str) -> bool:
    """Is this hash a remembered device that is still trusted right now?
    False when the feature is off, the device was forgotten, or it expired."""
    days = load().remember_days
    if days <= 0 or not token_hash:
        return False
    with _lock:
        e = _trusted_store().get(token_hash)
        return e is not None and (time.time() - e["last_seen"]) <= days * 86400


def trusted_count() -> int:
    with _lock:
        return len(_trusted_store())


def remember_days() -> int:
    return load().remember_days


def remembered_for(profile_id: str | None, *, session_token: str | None = None,
                   device_id: str | None = None) -> bool:
    """Is this browser a remembered device of ``profile_id`` right now? (4.3, #3)

    True when its session cookie is a live remembered-device entry bound to the profile,
    or when its device cookie carries a persistent session of the profile that is still
    trusted. An entry minted before accounts existed (no profile id) is the Owner's."""
    days = load().remember_days
    if days <= 0 or not profile_id:
        return False
    owner = accounts.get_owner()
    oid = owner.id if owner is not None else None
    wall = time.time()

    def bound(e: dict | None) -> bool:
        return (e is not None and (wall - float(e.get("last_seen") or 0.0)) <= days * 86400
                and (e.get("profile_id") or oid) == profile_id)

    # 4.4: a HELD (locked) session never earns a throttle privilege: it would mark the held
    # profile's tile as the one that still takes guesses (an identity oracle and a bypass).
    if session_token and _sessions.get(session_token) is not None \
            and _sessions[session_token].locked_at is not None:
        session_token = None
    if session_token and bound(_trusted_store().get(_token_hash(session_token))):
        return True
    if device_id:
        try:
            with accounts.connect() as con:
                rows = con.execute(
                    "SELECT token_hash FROM sessions WHERE device_id = ? AND profile_id = ? "
                    "AND persistent = 1 AND locked_at IS NULL", (device_id, profile_id)).fetchall()
        except Exception:
            return False
        store = _trusted_store()
        return any(bound(store.get(r[0])) for r in rows)
    return False


def check_lock_target(target: str, default_profile: str | None = None):
    """Validate a lock target without writing anything: raises ``accounts.AccountError`` (422)
    for one :func:`set_lock_target` would refuse; returns the default profile for
    ``default_profile`` (else None)."""
    if target not in LOCK_TARGETS:
        raise accounts.AccountError("lock_target_invalid",
                                    "lock_target must be default_profile or profile_list.", 422)
    pid = (default_profile or "").strip() or None
    if target != "default_profile":
        return None
    prof = accounts.get_profile(pid) if pid else None
    if prof is None or prof.disabled:
        raise accounts.AccountError("lock_target_invalid", "Pick a profile that exists and isn't turned off.", 422)
    if prof.role is Role.ADMIN:
        raise accounts.AccountError(
            "lock_target_invalid", "An Admin can't be the default profile: it would open "
            "without a PIN or password on every device.", 422)
    if prof.has_pin or prof.has_password:
        # It would open on every unsigned device without its PIN, private chats and all.
        raise accounts.AccountError(
            "lock_target_invalid", "A profile with a PIN or password can't be the default "
            "profile: it would open without it on every device. Pick one with no PIN or password.", 422)
    return prof


def set_lock_target(target: str, default_profile: str | None = None) -> SecurityConfig:
    """Set where a lock and an unsigned device land (4.0, BUILD-PLAN-v2 §1.4): the default
    profile (``"default_profile"`` + its id) or the profile list. The default profile must
    exist, be enabled and not be an Admin (it opens with no credential). Re-checks the
    lock-target fence: stored grants of agents / voice cloning on the new target are removed
    (``policy.effective_permissions`` already ignores them; this keeps the row honest)."""
    from .contracts.permissions import LOCK_TARGET_FENCE
    pid = (default_profile or "").strip() or None
    prof = check_lock_target(target, pid)
    if prof is not None:
        fenced = {p.value for p in LOCK_TARGET_FENCE}
        if any(g in fenced for g in prof.grants):
            accounts.update_profile(prof.id, grants=[g for g in prof.grants if g not in fenced])
    with _lock:
        cfg = load()
        cfg.lock_target = target
        # profile_list keeps a named default (so switching back is one step) or clears it
        cfg.default_profile = pid
        _write(cfg)
        _bust_cache()
    # 4.3 FX2 (#33): an idle default-profile tab re-checks now, not at the next broadcast.
    from .ws import manager as _ws_manager
    _ws_manager.nudge()
    return load()


def set_remember_days(days: int) -> None:
    """Persist the feature toggle. Turning it OFF also forgets every device —
    the natural reading of "stop keeping devices signed in"."""
    days = max(0, min(int(days), 365))
    with _lock:
        cfg = load()
        cfg.remember_days = days
        _write(cfg)
        _bust_cache()
        if days == 0:
            _wipe_trusted()


def forget_all_trusted(keep_session_token: str | None = None) -> None:
    """Forget every remembered device. Other devices' persistent sessions die
    outright (that is the point — think "my phone went missing"); the CALLER's
    session (keep_session_token) survives but is demoted to a normal
    idle-expiring one, so forgetting doesn't lock the device you're holding."""
    with _lock:
        _wipe_trusted()
        for t in [t for t, s in _sessions.items() if s.persistent]:
            if t == keep_session_token:
                _sessions[t].persistent = False
                _sessions[t].keep_unlocked = False
                _sessions[t].last_seen = time.monotonic()
                _persist_row(_sessions[t], persistent=False, keep_unlocked=False)
            else:
                _drop(t)


# --------------------------------------------------------------------------- #
# Sessions
# --------------------------------------------------------------------------- #


def _role_timeout(profile: accounts.Profile | None, cfg: SecurityConfig) -> int:
    """Idle seconds before this profile's session locks."""
    if profile is not None:
        if profile.session_timeout:
            return int(profile.session_timeout)
        t = cfg.session_timeouts.get(profile.role.value)
        if t:
            return int(t)
    return cfg.lock_timeout


def _session_timeout(s: _Session, cfg: SecurityConfig) -> int:
    return _role_timeout(accounts.get_profile(s.profile_id) if s.profile_id else None, cfg)


def idle_timeout_seconds(s: _Session | None) -> int:
    """The idle sign-out this session's tab should arm (4.3 Fable): the profile's own
    override, else its role's ``session_timeout_*``, else the Admin ``lock_timeout``. 0 when
    there is no idle clock: no session (the shared landing) or a remembered device."""
    if s is None or _exempt(s):
        return 0
    return _session_timeout(s, load())


def _exempt(s: _Session) -> bool:
    """Is this session exempt from the idle lock? A remembered device that keeps itself
    unlocked (4.4). The remember feature switched off install-wide exempts nobody."""
    return bool(s.persistent and s.keep_unlocked and load().remember_days > 0)


#: 4.4: the throttle subject of resume attempts (its own bucket: never a profile's).
RESUME_SUBJECT = "resume"
#: 4.4: wrong resume attempts after which the hold is dropped for good.
RESUME_MAX_FAILS = 5
#: 4.4: within this long of a sign-in, turning "Keep this device unlocked" on needs no
#: second credential (the offer card shown right after a sign-in).
FRESH_SIGNIN_SECONDS = 180


def fresh_signin(s: _Session) -> bool:
    return bool(s.issued) and (time.monotonic() - s.issued) <= FRESH_SIGNIN_SECONDS


def idle_due(s: _Session) -> bool:
    """May a tab's idle timer lock this session now? Not while it keeps the device unlocked,
    and not while it was used (by any tab of the browser) within its idle window, give or take
    the 90 s a tab may lag in reporting use."""
    if _exempt(s):
        return False
    used = s.user_seen or s.issued or 0.0
    return (time.monotonic() - used) >= max(30, _session_timeout(s, load()) - 90)


def note_user_activity(token: str | None) -> None:
    """A tab reported genuine use (keys, pointer, a sent message) over its socket."""
    if not token:
        return
    with _lock:
        s = _sessions.get(token)
        if s is not None and s.locked_at is None:
            s.user_seen = time.monotonic()


def keep_unlocked_allowed(profile: accounts.Profile | None) -> bool:
    """May a session of this profile keep its device unlocked? Never Basic (its limits,
    quiet hours and budgets need the idle lock), and only while remembering is on."""
    return (profile is not None and profile.role is not Role.BASIC
            and load().remember_days > 0)


def _keep_default(profile: accounts.Profile | None, persistent: bool) -> bool:
    """A remembered device of the Owner, an Admin or a User keeps itself unlocked unless
    turned off (today's behaviour: a remembered device never idle-locked); Basic never."""
    return bool(persistent) and keep_unlocked_allowed(profile)


def _iso(ts: float) -> str:
    from datetime import UTC, datetime
    return datetime.fromtimestamp(ts, UTC).isoformat(timespec="seconds")


def _wall(iso: str | None) -> float | None:
    if not iso:
        return None
    from datetime import datetime
    try:
        return datetime.fromisoformat(str(iso)).timestamp()
    except ValueError:
        return None


def _held_live(s: _Session, cfg: SecurityConfig) -> bool:
    return s.locked_at is not None and (time.time() - s.locked_at) <= hold_seconds(cfg)


def _dead(s: _Session, cfg: SecurityConfig, now: float) -> bool:
    """Gone for good: invalid profile, a hold past its window, or idle past its idle window
    AND the hold window (an idle session that nobody looked at is held, not dropped)."""
    if not _session_valid(s):
        return True
    if s.locked_at is not None:
        return not _held_live(s, cfg)
    if _exempt(s) or (s.persistent and cfg.remember_days > 0):
        return False                      # a remembered device: the trust store decides
    return (now - s.last_seen) > _session_timeout(s, cfg) + hold_seconds(cfg)


def _db_retry(fn, *args, **kw) -> bool:
    """4.4 review: session rows now decide what a restart brings back, so a write that ends
    or locks a session must not be lost silently. Three tries; False (logged) if all fail."""
    for i in range(3):
        try:
            fn(*args, **kw)
            return True
        except Exception as e:  # sqlite busy / locked / io
            if i == 2:
                log.error("session row write failed (%s): %s", getattr(fn, "__name__", "?"), e)
            else:
                time.sleep(0.05 * (i + 1))
    return False


def _persist_row(s: _Session, **fields) -> bool:
    return _db_retry(accounts.update_session_row, _token_hash(s.token), **fields)


def _hold_now(s: _Session, at: float | None = None) -> bool:
    """Lock (hold) a live session. Caller holds _lock. False when the lock could not be
    written: the caller then ENDS the session (a lock that a restart could undo is not a
    lock)."""
    if s.locked_at is None:
        s.locked_at = time.time() if at is None else at
        return _persist_row(s, locked_at=_iso(s.locked_at))
    return True


def _session_valid(s: _Session) -> bool:
    """A session dies with its profile: deleted, disabled, or credentials/role changed."""
    if s.profile_id is None:
        return True
    p = accounts.get_profile(s.profile_id)
    return p is not None and not p.disabled and p.epoch == s.epoch


class TooManySessions(Exception):
    """Every live session of the profile is remembered and the cap is reached (4.3, #4)."""

    code = "too_many_sessions"


def _evictable(t: str, s: _Session, keep: str | None) -> bool:
    """May this live session make room for a new one? Never the caller's own; never a
    remembered device that is still trusted (a persistent session whose trust is gone is
    dead already and goes first)."""
    if t == keep:
        return False
    if not s.persistent:
        return True
    return _trusted_store().get(_token_hash(t)) is None


def _make_room(profile_id: str | None, keep: str | None) -> None:
    """Hold the session caps (4.3, #4): evict the oldest evictable session of the profile
    past ``_MAX_SESSIONS_PER_PROFILE`` and the oldest overall past ``_MAX_SESSIONS``.
    Raises :class:`TooManySessions` when nothing of the profile may go. Caller holds _lock."""
    cfg = load()
    now = time.monotonic()
    # Dead sessions (a hold past its window, idle past idle + hold) go first. (With the settings
    # unreadable nobody can say which are.)
    for t in [t for t, s in _sessions.items() if not cfg.unavailable and _dead(s, cfg, now)]:
        revoke(t)

    def _evict(pool: list[tuple[str, _Session]]) -> bool:
        cands = [(t, s) for t, s in pool if _evictable(t, s, keep)]
        if not cands:
            return False
        t, victim = min(cands, key=lambda ts: ts[1].last_seen)
        log.info("session cap: evicting the oldest session of profile %s",
                 victim.profile_id or "owner")
        revoke(t)
        return True

    while True:
        mine = [(t, s) for t, s in _sessions.items() if s.profile_id == profile_id]
        if len(mine) < _MAX_SESSIONS_PER_PROFILE:
            break
        if not _evict(mine):
            raise TooManySessions("every session of this profile is a remembered device")
    while len(_sessions) >= _MAX_SESSIONS:
        if not _evict(list(_sessions.items())):
            raise TooManySessions("the install holds its maximum of remembered sessions")


def issue_session(persistent: bool = False, user_agent: str = "", *,
                  profile_id: str | None = None, device_id: str | None = None,
                  keep_token: str | None = None) -> str:
    """Issue a session token for a profile (default: the Owner).

    With ``persistent=True`` (and the feature enabled) the device is also
    remembered: its token hash is persisted so the session survives restarts
    and skips the idle timeout, for `remember_days` sliding days.

    4.3 (#4): at most ``_MAX_SESSIONS_PER_PROFILE`` live sessions per profile and
    ``_MAX_SESSIONS`` in all; the oldest non-remembered one (never ``keep_token``, the
    caller's own) makes room, and :class:`TooManySessions` is raised when none can."""
    token = secrets.token_urlsafe(32)
    with _lock:
        if profile_id is None:
            owner = accounts.get_owner()
            profile_id = owner.id if owner is not None else None
        prof = accounts.get_profile(profile_id) if profile_id else None
        persistent = persistent and load().remember_days > 0   # defensive gate
        _make_room(profile_id, keep_token)
        _sessions[token] = _Session(token=token, last_seen=time.monotonic(),
                                    persistent=persistent, profile_id=profile_id,
                                    device_id=device_id, epoch=prof.epoch if prof else 0,
                                    keep_unlocked=_keep_default(prof, persistent),
                                    row_seen=time.time(), issued=time.monotonic())
        if persistent:
            store = _trusted_store()
            now = time.time()
            store[_token_hash(token)] = {
                "created": now, "last_seen": now, "ua": str(user_agent)[:160],
                "profile_id": profile_id or ""}
            # Cap the store: evict the least-recently-seen extras.
            while len(store) > _MAX_TRUSTED:
                oldest = min(store, key=lambda h: store[h]["last_seen"])
                store.pop(oldest)
            try:
                _save_trusted()
            except OSError as e:
                # Can't persist → don't pretend the device is remembered.
                log.error("could not write %s (%s) — session stays "
                          "non-persistent", TRUSTED_PATH, e)
                _sessions[token].persistent = False
                _sessions[token].keep_unlocked = False
                persistent = False
        if profile_id:
            with contextlib.suppress(Exception):
                accounts.record_session(_token_hash(token), profile_id, device_id,
                                        persistent=persistent, user_agent=user_agent,
                                        epoch=prof.epoch if prof else 0,
                                        keep_unlocked=_sessions[token].keep_unlocked)
    return token


def get_session(token: str | None) -> _Session | None:
    """Return the live, UNLOCKED session for a cookie, or None.

    None also for a held (locked) session: a locked device is nobody on every route until
    POST /api/auth/resume (see :func:`get_held`). 4.4: a session that idles past its window
    is HELD, not dropped, and stays resumable for :func:`hold_seconds`.

    Remembered devices: a persistent session is validated against the trusted store, and
    an unknown token is re-minted from the store or from its durable row (that is how a
    cookie survives a server restart). With the remember feature disabled
    (remember_days == 0, including the fail-closed lockdown config) persistent sessions
    are demoted to normal idle-expiring ones. A session also dies with its profile
    (deleted, disabled, role or credential changed)."""
    s = _resolve(token)
    if s is None or s.locked_at is not None:
        return None
    return s


def get_held(token: str | None) -> _Session | None:
    """The held (locked, still resumable) session behind a cookie, or None."""
    s = _resolve(token)
    return s if s is not None and s.locked_at is not None else None


def _drop(token: str) -> None:
    _sessions.pop(token, None)
    _db_retry(accounts.drop_session, _token_hash(token))


def _resolve(token: str | None) -> _Session | None:
    """The session behind a cookie, live or held, after every expiry rule. Caller-safe."""
    if not token:
        return None
    cfg = load()
    if cfg.unavailable:
        return None                    # nobody for now; the session itself is left as it was
    with _lock:
        s = _sessions.get(token)
        if s is None:
            s = _remint(token, cfg)
            if s is None:
                return None
        if not _session_valid(s):
            revoke(token)                      # with its trust: never re-minted later
            return None
        days = cfg.remember_days
        if s.persistent:
            if days <= 0:
                s.persistent = False           # feature off → normal session
                s.keep_unlocked = False
            elif _trusted_entry(token, days) is None:
                _drop(token)                   # trust revoked/expired
                return None
        if s.locked_at is not None:
            if not _held_live(s, cfg):
                revoke(token)                  # the hold ran out: gone, with its trust
                return None
            return s
        if not _exempt(s):
            idle = time.monotonic() - s.last_seen
            limit = _session_timeout(s, cfg)
            if idle > limit:
                if idle > limit + hold_seconds(cfg):
                    revoke(token)
                    return None
                # Idle: LOCK it (resumable with its credential), never just drop it.
                if not _hold_now(s, at=time.time() - (idle - limit)):
                    revoke(token)
                    return None
        return s


def _remint(token: str, cfg: SecurityConfig) -> _Session | None:
    """An unknown cookie (after a restart): rebuild its session from the trusted store or
    its durable row. Caller holds _lock. Never resurrects a session whose profile epoch
    moved (a credential/role change), whose profile is gone or disabled, or whose row was
    written before 4.4 (epoch NULL) unless it is a still-trusted remembered device."""
    th = _token_hash(token)
    row = None
    with contextlib.suppress(Exception):
        row = accounts.get_session_row(th)
    days = cfg.remember_days
    entry = _trusted_entry(token, days) if days > 0 else None
    now_wall = time.time()
    if entry is not None:
        pid = entry.get("profile_id") or (row or {}).get("profile_id") or None
        if pid is None:
            owner = accounts.get_owner()
            pid = owner.id if owner is not None else None
        prof = accounts.get_profile(pid) if pid else None
        if pid and (prof is None or prof.disabled):
            return None
        if row is not None and row.get("epoch") is not None and prof is not None \
                and int(row["epoch"]) != prof.epoch:
            return None
        # The idle clock carries over from the row (4.4 review): a restart is not use.
        seen = _wall(row.get("last_seen")) if row is not None else None
        idle = max(0.0, now_wall - seen) if seen is not None else 0.0
        s = _Session(token=token, last_seen=time.monotonic() - idle, persistent=True,
                     profile_id=pid, epoch=prof.epoch if prof else 0,
                     resume_fails=int((row or {}).get("resume_fails") or 0),
                     keep_unlocked=(bool(row["keep_unlocked"]) if row is not None
                                    and row.get("epoch") is not None
                                    else _keep_default(prof, True)),
                     locked_at=_wall(row.get("locked_at")) if row is not None else None,
                     row_seen=now_wall)
        if s.keep_unlocked and not keep_unlocked_allowed(prof):
            s.keep_unlocked = False
        _sessions[token] = s
        return s
    if row is None or row.get("persistent") or row.get("epoch") is None:
        return None
    prof = accounts.get_profile(row.get("profile_id"))
    if prof is None or prof.disabled or int(row["epoch"]) != prof.epoch:
        return None
    seen = _wall(row.get("last_seen"))
    if seen is None:
        return None
    idle = max(0.0, now_wall - seen)
    s = _Session(token=token, last_seen=time.monotonic() - idle, persistent=False,
                 profile_id=prof.id, device_id=row.get("device_id"), epoch=prof.epoch,
                 locked_at=_wall(row.get("locked_at")), row_seen=now_wall,
                 resume_fails=int(row.get("resume_fails") or 0))
    if s.locked_at is None and idle > _session_timeout(s, cfg) + hold_seconds(cfg):
        return None
    _sessions[token] = s
    return s


def hold(token: str | None) -> bool:
    """LOCK this cookie's session (manual Lock or the tab's idle lock): it identifies nobody
    from now on and can be resumed only with its profile's credential. True if held."""
    with _lock:
        s = _resolve(token)
        if s is None:
            return False
        if not _hold_now(s):
            revoke(token)          # could not record the lock: end the session instead
            return False
        return True


def unhold(token: str | None) -> _Session | None:
    """Resume a held session (the caller verified the credential). Returns it, unlocked."""
    with _lock:
        s = get_held(token)
        if s is None:
            return None
        s.locked_at = None
        s.last_seen = time.monotonic()
        s.row_seen = time.time()
        _persist_row(s, locked_at=None, last_seen=_iso(s.row_seen))
        return s


def note_resume_fail(token: str | None) -> None:
    """One wrong resume of this cookie's hold: counted durably (a restart must not hand out
    fresh guesses); at RESUME_MAX_FAILS the hold is dropped for good."""
    with _lock:
        s = get_held(token)
        if s is None:
            return
        s.resume_fails += 1
        if s.resume_fails >= RESUME_MAX_FAILS or not _persist_row(s, resume_fails=s.resume_fails):
            revoke(token)


def has_credential(profile: accounts.Profile | None) -> bool:
    if profile is None:
        return False
    if profile.protected:
        return load().pin_set or profile.has_password
    return profile.has_pin or profile.has_password


_DUMMY_HASH: str | None = None


def _dummy_hash() -> str:
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = credentials.hash_secret(secrets.token_urlsafe(16))
    return _DUMMY_HASH


def verify_any(profile: accounts.Profile | None, secret: str) -> bool:
    """The resume check: the profile's PIN (the install PIN for the protected Admin) or its
    password. One call = one attempt for the throttle. 4.4 review: it always does the SAME
    work (one PBKDF2 and two argon2id derivations, against dummies where the profile has
    no such secret), so the time it takes says nothing about whose session is held."""
    secret = str(secret or "")[:256]
    cfg = load()
    salt = cfg.salt or "00" * 16
    pin_cand = _hash_pin(secret, salt, cfg.iterations)
    ok_install = bool(profile is not None and profile.protected and cfg.pin_set
                      and cfg.pin_hash and hmac.compare_digest(pin_cand, cfg.pin_hash))
    pin_stored = (profile.pin_hash if profile is not None and not profile.protected
                  and profile.has_pin else None)
    pw_stored = profile.password_hash if profile is not None and profile.has_password else None
    ok_pin = credentials.verify_secret(secret, pin_stored or _dummy_hash()) and bool(pin_stored)
    ok_pw = credentials.verify_secret(secret, pw_stored or _dummy_hash()) and bool(pw_stored)
    if not secret or profile is None:
        return False
    if ok_pin or ok_pw:
        # the usual rehash-on-the-way-through for an old-cost hash
        with contextlib.suppress(Exception):
            verify_profile_secret(profile, "pin" if ok_pin else "password", secret)
    return ok_install or ok_pin or ok_pw


def set_keep_unlocked(token: str | None, on: bool, user_agent: str = "") -> _Session | None:
    """Turn "Keep this device unlocked" on or off for this cookie's live session. ON makes a
    non-remembered session remembered too. Returns the session, or None when refused
    (no live session, a Basic profile, or remembering is off install-wide)."""
    with _lock:
        s = get_session(token)
        if s is None:
            return None
        prof = accounts.get_profile(s.profile_id) if s.profile_id else accounts.get_owner()
        if not on:
            s.keep_unlocked = False
            _persist_row(s, keep_unlocked=False)
            return s
        if not keep_unlocked_allowed(prof):
            return None
        if not s.persistent:
            store = _trusted_store()
            now = time.time()
            store[_token_hash(token)] = {"created": now, "last_seen": now,
                                         "ua": str(user_agent)[:160],
                                         "profile_id": s.profile_id or ""}
            while len(store) > _MAX_TRUSTED:
                store.pop(min(store, key=lambda h: store[h]["last_seen"]))
            try:
                _save_trusted()
            except OSError:
                store.pop(_token_hash(token), None)
                return None
            s.persistent = True
        s.keep_unlocked = True
        _persist_row(s, keep_unlocked=True, persistent=True)
        return s


def touch_session(token: str | None) -> None:
    """Slide the inactivity window forward (call on genuine activity only)."""
    if not token:
        return
    with _lock:
        s = _sessions.get(token)
        if s is None or s.locked_at is not None:    # a held session is nobody's use
            return
        s.last_seen = time.monotonic()
        wall = time.time()
        if wall - s.row_seen >= _ROW_TOUCH_MIN:
            s.row_seen = wall
            _persist_row(s, last_seen=_iso(wall))
        if s.persistent:
            # Slide the day-scale window too, throttled to ~hourly writes.
            e = _trusted_store().get(_token_hash(token))
            if e is not None and (time.time() - e["last_seen"]) > _TRUSTED_TOUCH_MIN:
                e["last_seen"] = time.time()
                with contextlib.suppress(OSError):
                    _save_trusted()


def revoke(token: str | None) -> None:
    """Kill a session. For a remembered device this also revokes the trust —
    "Lock" on a remembered device means "stop remembering it"."""
    if not token:
        return
    with _lock:
        _sessions.pop(token, None)
        store = _trusted_store()
        if store.pop(_token_hash(token), None) is not None:
            with contextlib.suppress(OSError):
                _save_trusted()
        _db_retry(accounts.drop_session, _token_hash(token))


def revoke_profile(profile_id: str) -> int:
    """Sign a profile out everywhere (live sessions and remembered devices)."""
    n = 0
    with _lock:
        owner = accounts.get_owner()
        # A session or remembered device minted before accounts existed (no profile id) is the
        # Owner's (see _Session.profile_id), so signing the Owner out ends those too.
        legacy = owner is not None and owner.id == profile_id
        for t in [t for t, s in _sessions.items()
                  if s.profile_id == profile_id or (legacy and s.profile_id is None)]:
            _sessions.pop(t, None)
            n += 1
        store = _trusted_store()
        gone = [h for h, e in store.items()
                if e.get("profile_id") == profile_id or (legacy and not e.get("profile_id"))]
        for h in gone:
            store.pop(h, None)
        if gone:
            with contextlib.suppress(OSError):
                _save_trusted()
        _db_retry(accounts.drop_profile_sessions, profile_id)
        # 4.4 review: also move the epoch, so a row the delete missed can never be re-minted.
        _db_retry(accounts.bump_epoch, profile_id)
    return n


def revoke_all() -> None:
    with _lock:
        _sessions.clear()
        with contextlib.suppress(Exception):
            accounts.drop_all_sessions()


def purge_expired() -> int:
    cfg = load()
    if cfg.unavailable:
        return 0                       # its limits are unknown; the next round decides
    now = time.monotonic()
    with _lock:
        dead = [t for t, s in _sessions.items() if _dead(s, cfg, now)]
        for t in dead:
            revoke(t)
        # Idle sessions nobody has looked at since their window ran out: held now.
        for s in _sessions.values():
            if (s.locked_at is None and not _exempt(s)
                    and (now - s.last_seen) > _session_timeout(s, cfg)):
                _hold_now(s, at=time.time() - ((now - s.last_seen) - _session_timeout(s, cfg)))
        # Prune remembered devices that fell off their sliding window (lazy
        # backstop — get_session drops them on contact anyway).
        days = cfg.remember_days
        if days > 0:
            store = _trusted_store()
            wall = time.time()
            stale = [h for h, e in store.items()
                     if (wall - e["last_seen"]) > days * 86400]
            for h in stale:
                store.pop(h, None)
            if stale:
                with contextlib.suppress(OSError):
                    _save_trusted()
        with contextlib.suppress(Exception):
            accounts.prune()
    return len(dead)


# --------------------------------------------------------------------------- #
# Brute-force throttle (PIN entry)
# --------------------------------------------------------------------------- #


def _ns() -> str:
    # Namespaced by the security file so two installs (or two tests) in one process
    # never share a lockout.
    return str(SECURITY_PATH)


def _keys(device: str, profile: str, ip: str) -> list[tuple]:
    ns = _ns()
    keys: list[tuple] = [("dp", ns, device or "-", profile or "-")]
    if ip:
        keys.append(("ip", ns, ip))
    return keys


def _threshold(key: tuple) -> int:
    return _IP_LOCKOUT_AFTER if key[0] == "ip" else _FAIL_LOCKOUT_AFTER


def ipv6_bucket(addr: str) -> str:
    """The address a throttle bucket is keyed by (4.3, #3): an IPv4 address as is, an IPv6
    address by its /64 (one home network hands every device a fresh address inside it,
    so per-address buckets would be free to rotate). Anything unparseable as given."""
    import ipaddress
    a = (addr or "").strip()
    if a.startswith("[") and "]" in a:
        a = a[1:a.index("]")]
    try:
        ip = ipaddress.ip_address(a.split("%", 1)[0])
    except ValueError:
        return addr or "?"
    if ip.version == 6:
        mapped = ip.ipv4_mapped
        if mapped is not None:
            return str(mapped)
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return str(ip)


def _over(count: int, inflight: int, threshold: int, until: float, now: float) -> float:
    """Seconds a bucket refuses a new attempt (0 = it may go on). Locked: until its cooldown
    ends. Otherwise the attempts still being verified count as failures-to-be: when they
    could take the bucket to its threshold, nobody else is verified until they are counted
    (so at the threshold, after a cooldown, one attempt at a time)."""
    if count >= threshold and now < until:
        return until - now
    if inflight and count + inflight >= threshold:
        return 1.0
    return 0.0


def _bucket_waits(device: str, profile: str, ip: str, skip_ip: bool, now: float) -> tuple[float, float]:
    """(local, global) waits, in-flight attempts included. Caller holds ``_lock``."""
    window_open = now - _fail_window_start <= _GLOBAL_WINDOW
    glob = _over(_fail_count if window_open else 0, _g_inflight, _GLOBAL_CEILING, _fail_until, now)
    if not window_open and _fail_count >= _GLOBAL_CEILING and now < _fail_until:
        glob = _fail_until - now                 # a cooldown outlives its window
    local = 0.0
    for key in _keys(device, profile, ip):
        if skip_ip and key[0] == "ip":
            continue
        b = _buckets.get(key) or (0, 0.0)
        local = max(local, _over(b[0], _inflight.get(key, 0), _threshold(key), b[1], now))
    return local, glob


def throttle_state(device: str = "", profile: str = "", ip: str = "", *,
                   skip_ip: bool = False) -> tuple[float, float]:
    """(local wait, global wait) in seconds before another credential attempt.

    The local wait comes from the (device, profile) bucket and the address bucket
    (``skip_ip`` leaves the address out: a remembered device is keyed by device, not by
    address); the global wait is the install-wide ceiling. Attempts being verified right
    now count (see :func:`throttle_reserve`)."""
    _throttle_load()
    with _lock:
        return _bucket_waits(device, profile, ip, skip_ip, time.monotonic())


@dataclass
class ThrottleTicket:
    """One reserved credential attempt (:func:`throttle_reserve`); hand it back to
    :func:`throttle_release` exactly once."""
    device: str
    profile: str
    ip: str
    keys: tuple
    released: bool = False


def throttle_reserve(device: str = "", profile: str = "", ip: str = "", *, skip_ip: bool = False,
                     privileged: bool = False) -> tuple[float, float, ThrottleTicket | None]:
    """Check the buckets and, when the attempt may be verified, reserve it - in one step under
    the lock, so check, verify and record cannot be outrun by parallel requests.

    Returns ``(local, global, ticket)``. No ticket when the attempt must be refused: a local
    wait, or a global wait for a caller that is not ``privileged`` (a remembered device of
    the profile, or this computer). The lock is held only for this bookkeeping, never while
    the secret is verified."""
    _throttle_load()
    global _g_inflight
    with _lock:
        local, glob = _bucket_waits(device, profile, ip, skip_ip, time.monotonic())
        if local > 0 or (glob > 0 and not privileged):
            return local, glob, None
        keys = tuple(k for k in _keys(device, profile, ip) if not (skip_ip and k[0] == "ip"))
        for k in keys:
            _inflight[k] = _inflight.get(k, 0) + 1
        _g_inflight += 1
        return local, glob, ThrottleTicket(device, profile, ip, keys)


def throttle_release(ticket: ThrottleTicket | None, outcome: str | None) -> None:
    """End a reserved attempt: ``"success"`` / ``"failure"`` registers it (atomically with the
    release, so it is never uncounted in between); ``None`` (the check itself raised) only
    frees the reservation."""
    global _g_inflight
    if ticket is None or ticket.released:
        return
    with _lock:
        ticket.released = True
        for k in ticket.keys:
            n = _inflight.get(k, 0) - 1
            if n > 0:
                _inflight[k] = n
            else:
                _inflight.pop(k, None)
        _g_inflight = max(0, _g_inflight - 1)
        if outcome == "success":
            saved = register_success(ticket.device, ticket.profile, ticket.ip, _save=False)
        elif outcome == "failure":
            saved = register_failure(ticket.device, ticket.profile, ticket.ip, _save=False)
        else:
            return
    # Stored after the lock is released (the writer takes its own lock first, then ours).
    if saved:
        _throttle_save(saved, cleared=(outcome == "success"))


# ---- persistence: the counts survive a restart (accounts.auth_throttle) ---------- #

_GLOBAL_ROW = "global"


def _row_key(key: tuple) -> str:
    """A bucket key as stored: without the namespace (the table lives in this install's own
    database). Device hashes, profile ids and addresses only - never a secret."""
    return json.dumps([key[0], *key[2:]], separators=(",", ":"))


def _key_of_row(row_key: str) -> tuple | None:
    try:
        parts = json.loads(row_key)
    except ValueError:
        return None
    if not isinstance(parts, list) or not parts or parts[0] not in ("dp", "ip") \
            or not all(isinstance(x, str) for x in parts):
        return None
    return (parts[0], _ns(), *parts[1:])


def _db_key() -> str:
    return str(accounts.db_path())


def _throttle_load() -> None:
    """Load the stored counts once per database (the first credential check after a start).

    Wall-clock times are turned back into this process's monotonic clock; rows whose lock
    and last failure are older than :data:`_THROTTLE_ROW_TTL` are dropped. If the table
    cannot be read the install-wide ceiling is engaged for one window
    (:data:`_GLOBAL_WINDOW`): unknown devices wait, while a remembered device of the profile
    and this computer are still verified (and counted), so nobody is locked out of their own
    install by a damaged file, and an attacker gains no fresh start from it either."""
    global _fail_count, _fail_until, _fail_window_start
    dbk = _db_key()
    if dbk in _throttle_loaded:
        return
    with _lock:
        if dbk in _throttle_loaded:
            return
        _throttle_loaded.add(dbk)
        mono, wall = time.monotonic(), time.time()
        try:
            rows = accounts.throttle_rows()
        except Exception:
            log.error("credential throttle: stored counts unreadable; holding the install-wide "
                      "ceiling for %ds (remembered devices and this computer still sign in)",
                      int(_GLOBAL_WINDOW), exc_info=True)
            _fail_count = max(_fail_count, _GLOBAL_CEILING)
            _fail_window_start = mono
            _fail_until = max(_fail_until, mono + _GLOBAL_WINDOW)
            return
        for bucket, fails, until_ts, since_ts, updated in rows:
            if max(updated, until_ts) + _THROTTLE_ROW_TTL < wall or fails <= 0:
                continue
            until = mono + (until_ts - wall) if until_ts > wall else 0.0
            if bucket == _GLOBAL_ROW:
                if wall - since_ts <= _GLOBAL_WINDOW or until_ts > wall:
                    _fail_count = max(_fail_count, fails)
                    _fail_window_start = mono - max(0.0, wall - since_ts)
                    _fail_until = max(_fail_until, until)
                continue
            key = _key_of_row(bucket)
            if key is None:
                continue
            b = _buckets.setdefault(key, [0, 0.0])
            b[0] = max(b[0], fails)
            b[1] = max(b[1], until)


def _throttle_save(keys: list[tuple], *, cleared: bool = False) -> None:
    """Write the current state of ``keys`` (and the global row) through to the database.
    Snapshot under ``_lock``, write under its own lock, so the last write always carries
    the newest counts. A failed write is logged; the in-memory throttle still holds."""
    with _throttle_write_lock:
        mono, wall = time.monotonic(), time.time()
        with _lock:
            def wall_of(t: float) -> float:
                return wall + (t - mono) if t > mono else 0.0
            ups, dels = [], []
            for k in keys:
                b = _buckets.get(k)
                if b is None or cleared:
                    dels.append(_row_key(k))
                else:
                    ups.append((_row_key(k), int(b[0]), wall_of(b[1]), 0.0, wall))
            if not cleared:
                ups.append((_GLOBAL_ROW, int(_fail_count), wall_of(_fail_until),
                            wall - max(0.0, mono - _fail_window_start), wall))
        try:
            accounts.throttle_write(ups, dels, prune_before=wall - _THROTTLE_ROW_TTL)
        except Exception:
            log.warning("credential throttle: could not store the counts", exc_info=True)


def throttle_wait(device: str = "", profile: str = "", ip: str = "") -> float:
    """Seconds the caller must wait before another credential attempt (0 if clear).

    Scoped to the (device, profile) being guessed, the client address, and - last -
    a global ceiling. Without arguments it is the legacy single bucket. (The credential
    routes use :func:`app.auth_attempts.guarded_verify`, which reads the two parts
    separately through :func:`throttle_state`.)"""
    local, glob = throttle_state(device, profile, ip)
    return max(local, glob)


def pick_wait(ip: str) -> float:
    """Seconds before this address may sign in to another credential-less profile (#4)."""
    now = time.monotonic()
    key = (_ns(), ip or "?")
    with _lock:
        times = [t for t in _picks.get(key, []) if now - t < _PICK_WINDOW]
        if times:
            _picks[key] = times
        else:
            _picks.pop(key, None)
        if len(times) >= _PICK_LIMIT:
            return _PICK_WINDOW - (now - times[0])
        return 0.0


def register_pick(ip: str) -> None:
    """Count one successful credential-less sign-in from this address (#4)."""
    now = time.monotonic()
    key = (_ns(), ip or "?")
    with _lock:
        _picks.setdefault(key, []).append(now)
        if len(_picks) > 4096:                        # bound the table
            for k in [k for k, v in _picks.items() if not v or now - v[-1] > _PICK_WINDOW][:2048]:
                _picks.pop(k, None)


def register_failure(device: str = "", profile: str = "", ip: str = "", *,
                     _save: bool = True) -> list[tuple]:
    global _fail_count, _fail_until, _fail_window_start
    _throttle_load()
    now = time.monotonic()
    with _lock:
        for key in _keys(device, profile, ip):
            b = _buckets.setdefault(key, [0, 0.0])
            b[0] += 1
            thr = _threshold(key)
            if b[0] >= thr:
                over = b[0] - thr
                b[1] = now + _FAIL_BASE_COOLDOWN * (2 ** min(over, 6))   # cap ~5 min
        if now - _fail_window_start > _GLOBAL_WINDOW:
            _fail_window_start = now
            _fail_count = 0
        _fail_count += 1
        if _fail_count >= _GLOBAL_CEILING:
            over = _fail_count - _GLOBAL_CEILING
            _fail_until = now + _GLOBAL_COOLDOWN * (2 ** min(over, 6))
        if len(_buckets) > 4096:                      # bound the table
            for k in [k for k, v in _buckets.items() if v[1] < now][:2048]:
                _buckets.pop(k, None)
    keys = _keys(device, profile, ip)
    if _save:
        _throttle_save(keys)
    return keys


def register_success(device: str = "", profile: str = "", ip: str = "", *,
                     _save: bool = True) -> list[tuple]:
    _throttle_load()
    keys = _keys(device, profile, ip)
    with _lock:
        had = [k for k in keys if k in _buckets]
        for key in keys:
            _buckets.pop(key, None)
        # A correct credential does NOT clear the global counter: an attacker must
        # not be able to reset it by logging in as themselves.
    if had and _save:
        _throttle_save(had, cleared=True)
    return had


# --------------------------------------------------------------------------- #
# Profile credentials
# --------------------------------------------------------------------------- #


def verify_profile_secret(profile: accounts.Profile, kind: str, secret: str) -> bool:
    """Check a profile's ``pin`` or ``password``. Rehashes legacy/old-cost hashes."""
    stored = profile.pin_hash if kind == "pin" else profile.password_hash
    if not credentials.verify_secret(secret, stored):
        return False
    # A PIN-only owner's PIN lives in security.yaml and stays PBKDF2 there; every
    # other secret is upgraded to the current argon2id cost on the way through.
    if not profile.protected and credentials.needs_rehash(stored):
        field_name = "pin_hash" if kind == "pin" else "password_hash"
        with contextlib.suppress(Exception):
            accounts.update_profile_hash_silently(profile.id, field_name,
                                                  credentials.hash_secret(secret))
    return True


def set_profile_pin(profile_id: str, pin: str) -> None:
    p = accounts.get_profile(profile_id)
    if p is None:
        raise accounts.AccountError("profile_not_found", "No such profile.", 404)
    accounts.refuse_credential_on_default(p)    # 4.3 Fable: never a PIN on the default profile
    err = credentials.check_pin(pin)
    if err:
        raise accounts.AccountError("pin_invalid", err)
    if p.protected:
        set_pin(pin)                 # the Owner's PIN is the install PIN (security.yaml)
        return
    accounts.update_profile(profile_id, pin_hash=credentials.hash_secret(pin))
    revoke_profile(profile_id)


def clear_profile_pin(profile_id: str) -> None:
    p = accounts.get_profile(profile_id)
    if p is None:
        raise accounts.AccountError("profile_not_found", "No such profile.", 404)
    if p.protected:
        raise accounts.AccountError("owner_immutable",
                                    "The Owner changes their own PIN in Settings → Account.", 409)
    accounts.update_profile(profile_id, pin_hash=None)
    revoke_profile(profile_id)


def set_profile_password(profile_id: str, password: str) -> None:
    p = accounts.get_profile(profile_id)
    if p is None:
        raise accounts.AccountError("profile_not_found", "No such profile.", 404)
    accounts.refuse_credential_on_default(p)    # 4.3 Fable: never a password on it either
    err = credentials.check_password(password)
    if err:
        raise accounts.AccountError("password_invalid", err)
    if p.role is not Role.ADMIN:
        raise accounts.AccountError("password_role", "Only Admins have a password; "
                                    "User and Basic profiles use a PIN.", 409)
    accounts.update_profile(profile_id, password_hash=credentials.hash_secret(password))
    revoke_profile(profile_id)
    if p.protected:
        burn_setup_token()               # the install is claimed: a pending setup token is void


# --------------------------------------------------------------------------- #
# One-time setup token (first-run owner creation from another machine)
# --------------------------------------------------------------------------- #

_setup_token: str | None = None
_SETUP_TOKEN_MIN = 16


def _is_claimed() -> bool:
    """policy.claimed() without importing policy (which imports this module): a PIN is set, or
    the owner has a password."""
    if load().pin_set:
        return True
    owner = accounts.get_owner()
    return bool(owner is not None and owner.has_password)


def _file_setup_token() -> str | None:
    """The token ``python -m app admin reset`` left in ``SETUP-TOKEN.txt``, or None.

    The file is the offline equivalent of the log line: whoever can write the data directory
    can already do anything, and nothing on the network can create it. A symlink or an odd
    file is ignored, not followed. A CLAIMED install has no setup token at all: a leftover file
    (the owner set a password by another route) is never honoured."""
    if _is_claimed():
        return None
    try:
        if SETUP_TOKEN_PATH.is_symlink() or not SETUP_TOKEN_PATH.is_file():
            return None
        tok = SETUP_TOKEN_PATH.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return tok if len(tok) >= _SETUP_TOKEN_MIN and tok.isascii() and tok.isprintable() else None


def write_setup_token_file() -> str:
    """Mint a fresh one-time setup token and keep it in ``SETUP-TOKEN.txt`` (0600) so the
    running server accepts it and the next start prints the same one. Returns the token."""
    global _setup_token
    token = secrets.token_urlsafe(16)
    ensure_dirs()
    SETUP_TOKEN_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(SETUP_TOKEN_PATH.parent), prefix=".setup-token.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(token + chr(10))
        os.chmod(tmp_name, 0o600)
        fsperm.ensure_private(tmp_name)
        os.replace(tmp_name, SETUP_TOKEN_PATH)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp_name)
        raise
    with _lock:
        _setup_token = None            # the file is the token now
    return token


def setup_token() -> str:
    """The token that authorises ``POST /api/auth/setup`` from a non-loopback client
    while the install has no owner. Generated on first use, printed to the log at
    startup, held in memory only and invalidated once the owner exists. After
    ``owner reset`` the same token also lives in ``SETUP-TOKEN.txt`` and that one is used."""
    global _setup_token
    with _lock:
        from_file = _file_setup_token()
        if from_file is not None:
            return from_file
        if _setup_token is None:
            _setup_token = secrets.token_urlsafe(16)
        return _setup_token


def verify_setup_token(candidate: str | None) -> bool:
    if not candidate:
        return False
    with _lock:
        from_file = _file_setup_token()
        # When the file exists it IS the token; the in-memory one is the file-less default.
        known = [from_file] if from_file else ([_setup_token] if _setup_token else [])
    cand = str(candidate)
    ok = False
    for tok in known:
        try:
            ok = hmac.compare_digest(cand, tok) or ok
        except TypeError:
            continue
    return ok


def discard_stale_setup_token() -> bool:
    """Delete ``SETUP-TOKEN.txt`` when the install is claimed (called at start-up). True if removed."""
    with _lock:
        if _is_claimed() and (SETUP_TOKEN_PATH.is_symlink() or SETUP_TOKEN_PATH.exists()):
            with contextlib.suppress(OSError):
                SETUP_TOKEN_PATH.unlink()
                return True
    return False


def burn_setup_token() -> None:
    global _setup_token
    with _lock:
        _setup_token = None
        with contextlib.suppress(OSError):
            SETUP_TOKEN_PATH.unlink(missing_ok=True)


def machine_loopback_trust() -> bool:
    return load().machine_loopback_trust


def machine_scopes() -> list[str] | None:
    return load().machine_scopes
