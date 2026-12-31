"""Per-companion avatar pools — one-shot face/full pairs for new threads.

Each pool-enabled bot (the ``avatar_pool`` roster flag) keeps a bank of avatar
PAIRS on hand: a full-resolution portrait plus its pre-cropped square face,
``<stem>-full.<ext>`` beside ``<stem>-face.<ext>``. When a new user-created or
daily thread needs a face of its own, it draws a random ready pair, pins it
(via the content-addressed snapshot store), and BURNS it — the pair moves to
``spent/`` and can never be drawn again, exactly like a fired reaction image.
The first eligible thread of each day wears the bot's current daily face
instead (that bookkeeping lives in database.py); everything after it draws.

Same skeleton as the reaction pool, built on the same pool_common mechanics:

    <data>/avatar-pool/<bot_id>/ready/   drawable pairs — the FILESYSTEM is
                                         the manifest; hand-drop a complete
                                         pair and it is instantly drawable
    <data>/avatar-pool/<bot_id>/spent/   burnt pairs, kept forever
    <data>/avatar-pool/.generate/        image-CLI staging (scratch)
    <data>/avatar-pool-<bot_id>.yaml     config + batch_date, NO item lists
    <data>/avatar-prompts-<bot_id>.yaml  what the nightly top-up generates

A pair is only drawable when BOTH halves exist — generation publishes the
full first and the face last, so the atomic rename of the face is the moment
the pair goes live. Consumption retires the face first: that rename is the
one-shot lock (pool_common.retire), and the winner takes the full with it.

Pool images are never web-served from here. A drawn pair enters the snapshot
store (avatar_snapshots.snapshot_pair) and serves through the existing
thread-keyed, owner-checked route — no new static surface.

Generation goes through pool_pictures.make. With the picture tool it is two host calls per
pair (fixed argv, never shell): a plain generate for the full portrait, then ``--crop-face`` on
the local file for the square face — the rig's detector, never a local blind crop (house
doctrine). A picture service has no face detector, so its square portrait is published as BOTH
halves (the ratio is forced to 1:1): nothing is cropped blindly.
"""
from __future__ import annotations

import hashlib
import logging
import os
import random
import re
import subprocess
import threading
import time
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import NamedTuple

import yaml

from . import avatar_snapshots, config, pool_common, pool_guard, pool_pictures, statefile
from .reactions import (
    _IMAGE_CLI,
    IMAGE_EXTS,
    MOOD_DIR_RE,
    _is_image_cli_error,
    image_cli_available,
    image_cli_state,
    note_image_cli_unavailable,
)

log = logging.getLogger("local-chat.avatar_pool")

# A bot id doubles as a path component (avatar-pool/<bot_id>/); same contract
# as reactions.BOT_ID_RE — no dot, no separator, so a query-string id can
# never name a file outside the data dir.
_BOT_ID_RE = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9_-]{0,47}\Z")

# Bounded redraws when a consume loses its race to a concurrent creator.
_DRAW_RETRIES = 4


class PoolError(ValueError):
    """Bad input / not found. Carries an HTTP-ish status (see ReactionError)."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


# --------------------------------------------------------------------------- #
# Paths
# --------------------------------------------------------------------------- #


def _require_bot_id(bot_id: str | None) -> str:
    bid = str(bot_id or "").strip()
    if not bid or not _BOT_ID_RE.match(bid):
        raise PoolError("Unknown bot_id", 404)
    return bid


def _root(bot_id: str) -> Path:
    return config.AVATAR_POOL_DIR / _require_bot_id(bot_id)


def ready_dir(bot_id: str) -> Path:
    return _root(bot_id) / "ready"


def spent_dir(bot_id: str) -> Path:
    return _root(bot_id) / "spent"


def _generate_dir() -> Path:
    return config.AVATAR_POOL_DIR / ".generate"


def _cfg_path(bot_id: str) -> Path:
    return config.DATA_DIR / f"avatar-pool-{_require_bot_id(bot_id)}.yaml"


def bank_path(bot_id: str) -> Path:
    return config.DATA_DIR / f"avatar-prompts-{_require_bot_id(bot_id)}.yaml"


# --------------------------------------------------------------------------- #
# Mood faces — operator-dropped, REUSED (never burned)
#
# A different feature from the ready/spent one-shot pairs above: instead of a
# thread's birth face, this is the header/bubble face a bot wears for the ~30s
# after a reply that carries a mood (see main.py's persist chokepoint and the
# `mood-face` route). Faces live at <data>/avatar-pool/<bot_id>/moods/<mood>/
# — a sibling of ready/ and spent/, never those two, and drawing one does not
# move or delete it. Same "the filesystem IS the manifest" contract as
# reactions._mood_dirs: hand-drop a square image into moods/<mood>/ and it is
# instantly available, no restart and no registry edit.
#
# Deliberately a SEPARATE namespace from reactions/moods-<bot_id>/ (the
# reaction-image pool) — same mood vocabulary in practice, but a different
# picture (a face, not a full reaction card) and a different lifecycle
# (reused, not one-shot). MOOD_DIR_RE / IMAGE_EXTS are reused from reactions
# rather than redefined, so "what counts as a mood name" and "what counts as
# an image" cannot drift between the two pools.
# --------------------------------------------------------------------------- #


def moods_root(bot_id: str) -> Path:
    return _root(bot_id) / "moods"


def _mood_face_dir(bot_id: str, mood: str) -> Path | None:
    """The folder for one (bot, mood), or None for a mood name that fails the
    same containment check as every other pool-relative path on this box."""
    if not mood or not MOOD_DIR_RE.match(mood):
        return None
    return moods_root(bot_id) / mood


def mood_face_files(bot_id: str, mood: str) -> list[Path]:
    """Sorted, drawable face images an operator dropped for this bot+mood.

    Reused, never burned: unlike ready_dir/spent_dir, resolving one of these
    does not move or remove it. A missing/unreadable folder is "no faces",
    not an error — moods are optional and most bots will have none.
    """
    d = _mood_face_dir(bot_id, mood)
    if d is None:
        return []
    try:
        entries = sorted(
            p for p in d.iterdir()
            if p.is_file() and not p.is_symlink() and p.suffix.lower() in IMAGE_EXTS
        )
    except OSError:
        return []
    return entries


def has_mood_face(bot_id: str, mood: str) -> bool:
    """Cheap yes/no for the persist chokepoint: does this bot have ANY face
    for this mood right now? Stamping metadata.mood on a row is worthless
    (a 404 forever after) if the answer is no."""
    return bool(mood_face_files(bot_id, mood))


def mood_face_path(bot_id: str, mood: str, message_id: str) -> Path | None:
    """Deterministically pick one face for (bot_id, mood, message_id).

    Hashed on the MESSAGE id rather than drawn at random, so re-fetching the
    same message — a reload, a second device, the same tab twice — always
    resolves to the same picture. SHA-256 (not the builtin hash()) because
    PYTHONHASHSEED is randomized per process: a random-salted hash would pick
    a different face for the same message on every restart.
    """
    files = mood_face_files(bot_id, mood)
    if not files:
        return None
    digest = hashlib.sha256(message_id.encode("utf-8")).digest()
    idx = int.from_bytes(digest[:8], "big") % len(files)
    return files[idx]


def enabled_bots() -> list[str]:
    """Roster ids with the avatar_pool trait on — the pools that exist."""
    out: list[str] = []
    try:
        for b in config.load_bots():
            if getattr(b, "avatar_pool", False) and _BOT_ID_RE.match(b.id or ""):
                out.append(b.id)
    except Exception:                      # unreadable roster — never fatal
        pass
    return out


# --------------------------------------------------------------------------- #
# Pairs — the unit of stock
# --------------------------------------------------------------------------- #


class Pair(NamedTuple):
    stem: str
    face: Path
    full: Path
    # Optional by contract: the hand-drop format is a face+full PAIR, and
    # list_pairs leaves this None for a pair that predates the thumbnail
    # format (`_thumb_for` returns Path | None). Consumers must handle None
    # by falling back to the face crop.
    thumb: Path | None


def _full_for(face: Path) -> Path | None:
    """The full-res half beside a face file, or None for an incomplete pair.

    Same-suffix sibling wins outright (a pair written together shares one);
    a cross-extension sibling still counts so a hand-dropped mixed pair works.
    """
    stem = face.stem
    if not stem.endswith("-face"):
        return None
    base = stem[: -len("-face")]
    same = face.with_name(f"{base}-full{face.suffix}")
    try:
        if same.is_file() and same.stat().st_size > 0:
            return same
    except OSError:
        pass
    for ext in sorted(IMAGE_EXTS):
        if ext == face.suffix.lower():
            continue
        cand = face.with_name(f"{base}-full{ext}")
        try:
            if cand.is_file() and cand.stat().st_size > 0:
                return cand
        except OSError:
            continue
    return None


def _thumb_for(face: Path) -> Path | None:
    """The thumbnail half beside a face file, or None for an incomplete triplet.

    No cross-extension fallback: pool pairs are written together by the same
    uploader and always share an extension, so a missing same-suffix thumb is
    a legitimate "no thumb" case (caller falls back to the face).
    """
    stem = face.stem
    if not stem.endswith("-face"):
        return None
    base = stem[: -len("-face")]
    same = face.with_name(f"{base}-thumb{face.suffix}")
    try:
        if same.is_file() and same.stat().st_size > 0:
            return same
    except OSError:
        pass
    return None


def list_pairs(d: Path) -> list[Pair]:
    """Every COMPLETE triplet in a directory. Incomplete halves are invisible —
    a face without its full (or vice versa) must never be drawn.

    A missing THUMB is not fatal — older pool pairs predate the thumb format.
    The caller (list_pairs) leaves thumb=None in that case and the rest of the
    system falls back to the face crop on the serving route.
    """
    out: list[Pair] = []
    for p in pool_common.image_files(d, IMAGE_EXTS):
        if not p.stem.endswith("-face"):
            continue
        full = _full_for(p)
        if full is None:
            continue
        try:
            if p.stat().st_size == 0:
                continue
        except OSError:
            continue
        thumb = _thumb_for(p)  # may be None for legacy pairs
        out.append(Pair(p.stem[: -len("-face")], p, full, thumb))
    return out


def draw(bot_id: str) -> Pair | None:
    """A random ready pair. Does NOT consume."""
    pairs = list_pairs(ready_dir(bot_id))
    return random.choice(pairs) if pairs else None


def draw_spent(bot_id: str) -> Pair | None:
    """A random already-burnt pair — the dry-pool fallback (repeats allowed,
    so late threads still look distinct from each other more often than not)."""
    pairs = list_pairs(spent_dir(bot_id))
    return random.choice(pairs) if pairs else None


def consume(bot_id: str, pair: Pair) -> bool:
    """Burn a triplet: ready/ -> spent/, face first.

    The face's atomic rename is the one-shot lock — of two racing consumers
    exactly one wins it (pool_common.retire), and only the winner moves the
    full + thumb halves. The loser reports False and redraws. Spent triplets
    are KEPT: they back the dry-pool fallback and keep history explainable.
    """
    dst = spent_dir(bot_id)
    if pool_common.retire(pair.face, dst) is None:
        return False
    pool_common.retire(pair.full, dst)
    # Thumb is optional — legacy pairs (pre-2026-09-15) predate the thumb
    # format and have no thumb half. A None here just means the spent
    # triplet is missing its smallest file; the next draw won't fix it, but
    # the serving route's fallback to the face crop covers the gap.
    if pair.thumb is not None:
        pool_common.retire(pair.thumb, dst)
    return True


def _snapshot_pair(pair: Pair) -> str | None:
    """Land a face/full/thumb triplet in the content-addressed snapshot store;
    the returned id is what a thread pins. None on unreadable or implausibly
    large halves.

    All halves are STATTED before being read — the store refuses an
    oversized image anyway, and reading first meant a hand-dropped multi-
    gigabyte file in ready/ was pulled wholly into memory just to be rejected
    (`snapshot_id` has always checked the size first; this path did not).
    """
    try:
        for half, cap in ((pair.face, avatar_snapshots.MAX_SNAPSHOT_BYTES),
                           (pair.full, avatar_snapshots.MAX_FULL_BYTES),
                           (pair.thumb, avatar_snapshots.MAX_SNAPSHOT_BYTES)):
            if half is None:
                # `thumb` is optional — a hand-dropped (or legacy) pair is a
                # face+full pair with no thumbnail sibling. Calling .stat() on
                # None raised AttributeError, which the OSError guard below
                # never caught, so every thumbless draw crashed the thread
                # creation path instead of falling back to the face crop.
                continue
            if half.stat().st_size > cap:
                log.warning("pool avatar too large to snapshot: %s", half.name)
                return None
        face_data = pair.face.read_bytes()
        full_data = pair.full.read_bytes()
        thumb_data = pair.thumb.read_bytes() if pair.thumb is not None else None
    except OSError:
        return None
    # face+full are mandatory; a missing thumb is not (snapshot_pair stores the
    # triplet without it and path_for_thumb() then answers None, which the
    # serving route resolves to the face crop).
    if not face_data or not full_data:
        return None
    return avatar_snapshots.snapshot_pair(face_data, full_data,
                                          thumb_data=thumb_data,
                                          suffix=pair.face.suffix.lower())


def config_preview(values: dict | None, bot_id: str) -> AvatarPoolConfig:
    """The pool config a form holds (``values`` over the saved one), validated as a save would
    validate it, and NOT saved. Raises PoolError (400) for a bad value."""
    bot_id = _require_bot_id(bot_id)
    cur = load_state(bot_id).config.to_dict()
    editable = set(cur) - {"bot_id"}
    for k, v in (values or {}).items():
        if k == "bot_id":
            continue
        if k not in editable:
            raise PoolError(f"Unknown pool setting: {k}")
        cur[k] = v
    try:
        cur["source"] = pool_pictures.check_source(cur.get("source"))
        cfg = _clamp(AvatarPoolConfig(**cur))
    except (TypeError, ValueError) as e:
        raise PoolError(str(e)) from None
    cfg.bot_id = bot_id
    return cfg


#: What a preview shows where the prompt helper's character description would go (a preview
#: never runs a command).
HELPER_PLACEHOLDER = "[the character, from the prompt helper]"


def sample_prompts(bank: dict, n: int = 3) -> list[dict]:
    """Up to ``n`` example prompts, one per category, composed as :func:`compose_prompt`
    composes them; a bank that takes its character from the prompt helper shows a placeholder
    there instead of running it."""
    categories = bank.get("categories") or []
    if bank_owns_identity(bank):
        identity = [str(bank.get("base") or ""), str(bank.get("suffix") or "")]
    else:
        identity = [HELPER_PLACEHOLDER]
    out: list[dict] = []
    for cat in categories[:n]:
        bodies = cat.get("expressions") or cat.get("prompts") or []
        if not bodies:
            continue
        parts = [*identity, random.choice(bodies), str(bank.get("background") or "")]
        out.append({"label": str(cat.get("label") or cat.get("name") or ""),
                    "prompt": ", ".join(p for p in (x.strip().strip(",").strip() for x in parts) if p)})
    return out


def _note_drawn(bot_id: str) -> None:
    """Count one pair drawn by a new thread, while the pool's source may bill (what that source
    may replace tonight). Counted under the current resolved source only (:func:`_align_ledger`)."""
    try:
        with _yaml_lock:
            st = _align_ledger(bot_id)
            if not pool_pictures.needs_confirm(st.ledger if st.ledger != "none" else ""):
                return                     # a free source refills by itself; nothing to keep
            update_state(bot_id, drawn=min(10_000, st.drawn + 1))
    except Exception:                      # bookkeeping never fails a thread
        log.warning("avatar pool: could not count a draw for %s", bot_id, exc_info=True)


def draw_snapshot_for_thread(bot) -> tuple[str | None, bool]:
    """Draw + burn a pair for a NEW thread. Returns (snapshot_id, explicit).

    ``explicit=True`` means the caller must pin with ``avatar_pinned=1`` —
    a pool draw is this thread's own picture, and the daily rotation's
    re-pin sweep of empty threads must not overwrite it.

    Blocking (file reads + hashing) — call via asyncio.to_thread. The order
    is snapshot THEN consume: the store is content-addressed, so a racer that
    snapshots the same pair and then loses the burn wastes nothing, while the
    reverse order could burn a pair and then fail to snapshot it.

    Fallbacks, in order: ready pair (burnt) -> spent pair (nothing burnt) ->
    (None, False), which the caller resolves as the bot's current face.
    """
    if bot is None or not getattr(bot, "avatar_pool", False):
        return None, False
    try:
        bot_id = _require_bot_id(getattr(bot, "id", ""))
    except PoolError:
        return None, False

    for _ in range(_DRAW_RETRIES):
        pair = draw(bot_id)
        if pair is None:
            break
        sid = _snapshot_pair(pair)
        if sid is None:
            # An unreadable pair would be redrawn forever — burn it out of
            # the way and try another.
            consume(bot_id, pair)
            continue
        if consume(bot_id, pair):
            _note_drawn(bot_id)
            return sid, True
        # Lost the burn race to a concurrent creator — redraw.

    pair = draw_spent(bot_id)
    if pair is not None:
        sid = _snapshot_pair(pair)
        if sid is not None:
            return sid, True
    return None, False


# --------------------------------------------------------------------------- #
# Config — avatar-pool-<bot>.yaml (knobs + telemetry, no items)
# --------------------------------------------------------------------------- #


@dataclass
class AvatarPoolConfig:
    bot_id: str = ""
    enabled: bool = True             # pause generation without dropping the trait
    target: int = 20                 # ready pairs to keep on hand
    min_ready: int = 5               # dipping below this refills right away
    refresh_hour: int = 4            # local hour of the nightly top-up
    max_per_cycle: int = 3           # a pair is TWO rig calls — keep runs short
    style: str = ""                  # image CLI style preset (overrides bank)
    workflow: str = ""               # image CLI workflow (overrides bank)
    # Where the pairs come from (pool_pictures.SOURCES); "" follows the household setting.
    # A file written before this field reads as "".
    source: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class PoolState:
    config: AvatarPoolConfig
    batch_date: str = ""             # local YYYY-MM-DD of the last completed fill
    last_error: str = ""
    # With a source that may bill per picture the nightly run only replaces what was used:
    # `drawn` counts pairs drawn by new threads since the last daily run; the run moves it to
    # `owed` (dated `owed_date`) and makes at most that many. Written only once non-zero.
    drawn: int = 0
    owed: int = 0
    owed_date: str = ""
    # Which resolved source `drawn` / `owed` / `owed_date` were kept under
    # (pool_pictures.ledger_key): discarded the moment the resolved source differs, in either
    # direction. "" (an older file) matches nothing, so its counters are dropped.
    ledger: str = ""


_state_cache: dict[str, tuple[PoolState, float | None]] = {}

# One writer at a time for every load-modify-save of avatar-pool-<bot>.yaml.
# Same hazard as the reaction pool: update_config runs on the event loop while
# refill/generate_pair run on worker threads, and a save of a pre-edit snapshot
# reverts the operator's change. Re-entrant because save_state re-loads.
_yaml_lock = threading.RLock()


def _int_or(v, default: int) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def _clamp(cfg: AvatarPoolConfig) -> AvatarPoolConfig:
    d = AvatarPoolConfig()
    cfg.enabled = bool(cfg.enabled)
    cfg.target = max(0, min(100, _int_or(cfg.target, d.target)))
    cfg.min_ready = max(0, min(cfg.target, _int_or(cfg.min_ready, d.min_ready)))
    cfg.refresh_hour = max(0, min(23, _int_or(cfg.refresh_hour, d.refresh_hour)))
    cfg.max_per_cycle = max(1, min(10, _int_or(cfg.max_per_cycle, d.max_per_cycle)))
    cfg.style = str(cfg.style or "")[:60]
    cfg.workflow = str(cfg.workflow or "")[:60]
    cfg.source = pool_pictures.clean_source(cfg.source)
    return cfg


def load_state(bot_id: str) -> PoolState:
    """One bot's pool config + telemetry (mtime-cached). A missing file runs
    on defaults — the ready/ folder is the stock, not the yaml."""
    bot_id = _require_bot_id(bot_id)
    path = _cfg_path(bot_id)
    try:
        mtime = path.stat().st_mtime
    except OSError:
        mtime = None
    cached = _state_cache.get(bot_id)
    if cached and cached[1] == mtime:
        return _copy_state(cached[0])
    raw: dict = {}
    if mtime is not None:
        try:
            raw = yaml.safe_load(statefile.load_text(path)) or {}
        except (OSError, yaml.YAMLError) as e:
            log.error("%s unreadable (%s) — starting empty", path.name, e)
            raw = {}
            mtime = -1.0 if isinstance(e, OSError) else mtime        # read it again next time
    if not isinstance(raw, dict):
        raw = {}
    cdata = raw.get("config") if isinstance(raw.get("config"), dict) else {}
    known = set(AvatarPoolConfig().to_dict())
    cfg = _clamp(AvatarPoolConfig(**{k: v for k, v in cdata.items() if k in known}))
    cfg.bot_id = bot_id                  # the FILENAME owns the identity
    st = PoolState(config=cfg,
                   batch_date=str(raw.get("batch_date") or ""),
                   last_error=str(raw.get("last_error") or "")[:300],
                   drawn=max(0, min(10_000, _int_or(raw.get("drawn"), 0))),
                   owed=max(0, min(10_000, _int_or(raw.get("owed"), 0))),
                   owed_date=str(raw.get("owed_date") or ""),
                   ledger=str(raw.get("ledger") or "")[:40])
    _state_cache[bot_id] = (st, mtime)
    return _copy_state(st)


def _copy_state(st: PoolState) -> PoolState:
    """A private copy — callers edit a field and save, and handing out the
    CACHED object made one caller's edit visible to every other reader before
    (or instead of) it was ever persisted."""
    return PoolState(config=AvatarPoolConfig(**st.config.to_dict()),
                     batch_date=st.batch_date, last_error=st.last_error,
                     drawn=st.drawn, owed=st.owed, owed_date=st.owed_date,
                     ledger=st.ledger)


def update_state(bot_id: str, **fields) -> PoolState:
    """Persist ONLY the telemetry fields named, re-reading first.

    A refill round holds its state across minutes of rig calls; writing that
    whole snapshot back would revert a config change made meanwhile."""
    with _yaml_lock:
        st = load_state(bot_id)
        changed = False
        for k, v in fields.items():
            if getattr(st, k) != v:
                setattr(st, k, v)
                changed = True
        if not changed:
            return st
        return save_state(st, bot_id)


def save_state(st: PoolState, bot_id: str) -> PoolState:
    bot_id = _require_bot_id(bot_id)
    st.config.bot_id = bot_id
    body: dict = {"version": 1, "config": st.config.to_dict(),
                  "batch_date": st.batch_date}
    if st.last_error:
        body["last_error"] = st.last_error
    for k in ("drawn", "owed", "owed_date", "ledger"):
        if getattr(st, k):
            body[k] = getattr(st, k)
    path = _cfg_path(bot_id)
    with _yaml_lock:                       # serialise with every other writer
        path.parent.mkdir(parents=True, exist_ok=True)
        statefile.keep_damaged(path, yaml.safe_load)
        tmp = path.with_suffix(".yaml.tmp")
        tmp.write_text(yaml.safe_dump(body, sort_keys=False, allow_unicode=True),
                       encoding="utf-8")
        os.replace(tmp, path)
        _state_cache.pop(bot_id, None)
        return load_state(bot_id)


def update_config(values: dict, bot_id: str) -> AvatarPoolConfig:
    """Apply a settings PUT. Validated and clamped BEFORE the write — a junk
    value must 400 here, not poison the yaml for every load after it."""
    bot_id = _require_bot_id(bot_id)
    if not isinstance(values, dict):
        raise PoolError("Malformed pool settings")
    with _yaml_lock:
        return _update_config_locked(values, bot_id)


def _update_config_locked(values: dict, bot_id: str) -> AvatarPoolConfig:
    st = load_state(bot_id)
    cur = st.config.to_dict()
    editable = set(cur) - {"bot_id"}
    for k, v in values.items():
        if k == "bot_id":
            continue
        if k not in editable:
            raise PoolError(f"Unknown pool setting: {k}")
        cur[k] = v
    try:
        cur["source"] = pool_pictures.check_source(cur.get("source"))
    except ValueError as e:
        raise PoolError(str(e)) from None
    st.config = _clamp(AvatarPoolConfig(**cur))
    return save_state(st, bot_id).config


# --------------------------------------------------------------------------- #
# The prompt bank — what the nightly top-up generates
# --------------------------------------------------------------------------- #
#
# Deliberately DATA, not code, same as the reaction bank: one yaml per bot,
# reachable over the API. Unlike reactions there is NO shipped seed — an
# avatar bank defines a companion's on-camera look, which is an authored
# choice, so an empty bank simply generates nothing (hand-dropped pairs and
# the existing bank keep the pool alive meanwhile).
#
#     version: 5
#     base: "<the character itself, prefixed to every prompt>"
#     suffix: "<detail fragment carried with `base`>"        # optional
#     identity_source: bank | prompt-helper # where the character comes from
#     negative: "<negative prompt for the FULL render>"      # optional
#     ratio / style / workflow: image CLI knobs for the FULL render
#     crop_size / face_percent / face_y_percent: crop knobs for the face half
#     background: "<appended last to every prompt>"
#     categories: {<id>: {label, expressions: [...], prompts: [...]}}
#
# WHERE THE CHARACTER COMES FROM — `identity_source`, default `bank`:
#
#   bank         the bank's own `base` (+ `suffix`) IS the character, exactly
#                the way reactions.compose_prompt has always worked. This is
#                the only way a second bot gets its OWN face. An empty `base`
#                means the bank names nobody, so the composer falls back to
#                the helper below rather than emitting a bodiless expression.
#   prompt-helper  shell out to the executable named by the
#                DISPATCH_PROMPT_HELPER environment variable (unset by default)
#                for Tier 1 + Tier 2 + the negative, ignoring `base`/`suffix`.
#                Opt-in, for a bank whose `base` holds only part of that
#                helper's output — such a bank must set this key or it silently
#                loses its Tier 2 fragments.
#
# `base`, `suffix` and `negative` hold up to 2000 characters each — a canonical
# character description runs to several hundred, and an over-long value is
# WARNED about, never silently cut mid-word.
#
# A composed prompt is `base, suffix, <one expression>, background` on the bank
# path and `tier1, tier2, <one expression>, background` on the prompt-helper one.
# The negative follows the identity: a bank's own `negative` always wins, and
# the helper's (which names the wrong hair, eyes and species for anybody else)
# is only ever sent along with the identity it belongs to.

# A v5 bank with nothing to generate — bank_load's fallback when a malformed
# bank fails _clean_bank. compose_prompt returns None on it, which surfaces as
# a loud "no-prompt-bank" last_error instead of silent degenerate output.
_EMPTY_BANK: dict = {
    "version": 5,
    "base": "",
    "suffix": "",
    "identity_source": "bank",
    "negative": "",
    "categories": [],
    "crop_size": 0,
    "face_percent": 0.0,
    "face_y_percent": 0.0,
    "workflow": "",
    "ratio": "1:1",
    "background": "",
}

# Who the composer asks for the character. `bank` (the default) reads it from
# the bank itself; `prompt-helper` is the explicit opt-in to the helper that
# predates per-bot banks. Underscores are accepted for the second one — it is a
# yaml value people type by hand.
_IDENTITY_SOURCES = {"bank", "prompt-helper"}

_SHOTS = {"", "extreme_close", "close", "wide", "bust", "waist"}
_LOOKS = {"", "anime", "realistic"}

_bank_cache: dict[str, tuple[dict, float | None]] = {}


# See reactions._reject_dash_lead — same rule, same reason: a value that
# starts with a dash would be read as an option by the image CLI, so it is
# refused at the write boundary as well as neutralised by the `--` separator
# in the argv.
def _reject_dash_lead(value: str, label: str) -> None:
    if str(value).strip().startswith("-"):
        raise PoolError(
            f"{label} may not start with '-' — it would be read as a command-line"
            " option by the image CLI", 400)


def _float_or(v, default: float) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _face_pct(v) -> int | None:
    """Map a bank face knob to the rig's integer field. The v5 bank stores
    fractions (0.55 = 55% of frame); the rig's crop_to_face schema declares
    integers, so a fraction is scaled to percent. An already-integer percent
    passes through. None when unparseable or empty (omit the flag)."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if f <= 1.0:
        return round(f * 100)
    return int(f)


# The identity strings. Generous on purpose: a canonical character description
# is several hundred characters (the one this was raised for is 781), and a cap
# that bites is a cap that cuts a sentence in half.
_IDENTITY_MAX = 2000


def _capped(raw: dict, key: str, limit: int) -> str:
    """One bank string, truncated at ``limit`` — but never in silence.

    A quiet cut lands mid-word inside a character description and surfaces
    weeks later as a strange render rather than as an error, so an over-long
    value says which key it was and how far over.
    """
    value = str(raw.get(key) or "")
    if len(value) > limit:
        log.warning("avatar prompt bank: %r is %d characters, over the %d-character "
                    "cap — the tail was dropped, so the render will not see it",
                    key, len(value), limit)
        return value[:limit]
    return value


def _flagless(value: str, key: str) -> str:
    """Drop a bank value that the image CLI would read as an OPTION.

    ``bank_save`` refuses one at the write, but a bank may also be hand-dropped
    into the data dir, and these reach the CLI as option VALUES — where the
    ``--`` separator that protects the prompt does not help.
    """
    if value.strip().startswith("-"):
        log.error("avatar prompt bank: %r starts with '-' and would be read as a "
                  "command-line option by the image CLI — ignoring the value", key)
        return ""
    return value


def _clean_bank(raw: dict) -> dict | None:
    """Normalise a v5 avatar bank (categories[].expressions/prompts + crop
    knobs). Returns None — logging LOUDLY — when the bank has no usable
    categories, so a malformed bank fails visibly instead of silently
    regenerating base-only degenerate output."""
    raw_cats = raw.get("categories") or {}
    categories: list[dict] = []
    if isinstance(raw_cats, dict):
        for name, cat in raw_cats.items():
            if not isinstance(cat, dict):
                continue
            label = str(cat.get("label") or name or "")[:60]
            expressions = [str(x)[:600] for x in (cat.get("expressions") or [])
                           if str(x).strip()]
            prompts = [str(x)[:600] for x in (cat.get("prompts") or [])
                       if str(x).strip()]
            if not (expressions or prompts):
                continue
            categories.append({"name": str(name or "")[:60], "label": label,
                               "expressions": expressions, "prompts": prompts})
    elif isinstance(raw_cats, list):
        # bank_save serialises the cleaned list to YAML and reads it back as a
        # list; accept the same shape so the round trip survives a save+load.
        for cat in raw_cats:
            if not isinstance(cat, dict):
                continue
            label = str(cat.get("label") or cat.get("name") or "")[:60]
            expressions = [str(x)[:600] for x in (cat.get("expressions") or [])
                           if str(x).strip()]
            prompts = [str(x)[:600] for x in (cat.get("prompts") or [])
                       if str(x).strip()]
            if not (expressions or prompts):
                continue
            categories.append({"name": str(cat.get("name") or "")[:60],
                               "label": label,
                               "expressions": expressions, "prompts": prompts})
    if not categories:
        log.error("avatar prompt bank has NO usable categories — refusing the "
                  "bank (v1 'variations' schema is gone in v5); the pool "
                  "refill will fail visibly instead of regenerating "
                  "base-only degenerate avatars")
        return None
    src = str(raw.get("identity_source") or "bank").strip().lower().replace("_", "-")
    if src not in _IDENTITY_SOURCES:
        log.warning("avatar prompt bank: unknown identity_source %r — composing "
                    "from the bank (known: %s)", src, ", ".join(sorted(_IDENTITY_SOURCES)))
        src = "bank"
    return {
        "version": 5,
        # The identity keys. Dropping these was the whole defect: without them
        # every bot's pool composed the SAME character out of the helper.
        "base": _capped(raw, "base", _IDENTITY_MAX),
        "suffix": _capped(raw, "suffix", _IDENTITY_MAX),
        "identity_source": src,
        # An option VALUE, so a leading dash is a real hazard on the hand-drop
        # path — dropped here, and still refused outright at the write.
        "negative": _flagless(_capped(raw, "negative", _IDENTITY_MAX), "negative"),
        "categories": categories,
        "crop_size": _int_or(raw.get("crop_size"), 1024),
        "face_percent": _float_or(raw.get("face_percent"), 0.55),
        "face_y_percent": _float_or(raw.get("face_y_percent"), 0.45),
        "workflow": _capped(raw, "workflow", 60),
        "ratio": _flagless(_capped(raw, "ratio", 12), "ratio") or "1:1",
        "background": _capped(raw, "background", 200) or "clean black background",
    }


def bank_load(bot_id: str) -> dict:
    bot_id = _require_bot_id(bot_id)
    path = bank_path(bot_id)
    try:
        mtime = path.stat().st_mtime
    except OSError:
        mtime = None
    cached = _bank_cache.get(bot_id)
    if cached and cached[1] == mtime:
        return cached[0]
    raw: dict = {}
    if mtime is not None:
        try:
            raw = yaml.safe_load(statefile.load_text(path)) or {}
        except (OSError, yaml.YAMLError) as e:
            log.error("%s unreadable (%s) — treating as empty", path.name, e)
            raw = {}
            mtime = -1.0 if isinstance(e, OSError) else mtime        # read it again next time
    bank = _clean_bank(raw if isinstance(raw, dict) else {})
    if bank is None:                    # malformed — _clean_bank logged loudly
        bank = dict(_EMPTY_BANK)
    _bank_cache[bot_id] = (bank, mtime)
    return bank


def bank_save(raw: dict, bot_id: str) -> dict:
    bot_id = _require_bot_id(bot_id)
    if not isinstance(raw, dict):
        raise PoolError("Malformed prompt bank")
    bank = _clean_bank(raw)
    if bank is None:
        raise PoolError(
            "Malformed prompt bank: no usable categories (a v5 bank needs a "
            "non-empty 'categories' mapping with expressions/prompts)", 400)
    # `negative` and `ratio` are option VALUES, so a leading dash there really
    # would be read as a flag; `base`/`suffix` are positional, and refused for
    # the same reason reactions refuses them — loudly at the write, not at
    # 05:00. Judged on the RAW value: _clean_bank quietly repairs the two the
    # hand-drop path relies on, and a PUT must be refused, not repaired.
    for key in ("base", "suffix", "negative", "workflow", "ratio", "background"):
        _reject_dash_lead(str(raw.get(key) or ""), f"Prompt bank {key}")
    for cat in bank["categories"]:
        for text in cat["expressions"] + cat["prompts"]:
            _reject_dash_lead(text, "Prompt bank body")
    path = bank_path(bot_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    statefile.keep_damaged(path, yaml.safe_load)
    tmp = path.with_suffix(".yaml.tmp")
    tmp.write_text(yaml.safe_dump(bank, sort_keys=False, allow_unicode=True),
                   encoding="utf-8")
    os.replace(tmp, path)
    _bank_cache.pop(bot_id, None)
    return bank_load(bot_id)


def _prompt_helper_path() -> str:
    """The external prompt helper, from DISPATCH_PROMPT_HELPER. Empty (the
    default) means no helper is configured."""
    raw = os.environ.get("DISPATCH_PROMPT_HELPER", "").strip()
    return os.path.expanduser(raw) if raw else ""


def _prompt_helper(*flags: str) -> str | None:
    """Shell out to the canonical prompt helper — the source of truth for the
    Tier 1 / Tier 2 / negative strings of the character it describes. Tier
    constants are NEVER hardcoded here. None (logged) when no helper is
    configured or it fails."""
    helper = _prompt_helper_path()
    if not helper:
        log.error("prompt helper not configured (set DISPATCH_PROMPT_HELPER) — "
                  "cannot compose avatar prompt")
        return None
    try:
        proc = subprocess.run([helper, *flags], capture_output=True,
                              text=True, timeout=15, check=False)
    except (OSError, subprocess.TimeoutExpired) as e:
        log.error("prompt helper unavailable (%s) — cannot compose avatar prompt", e)
        return None
    if proc.returncode != 0:
        log.error("prompt helper %s failed (rc=%d): %s", " ".join(flags),
                  proc.returncode, (proc.stderr or "").strip()[:200])
        return None
    return proc.stdout.strip()


def bank_owns_identity(bank: dict) -> bool:
    """Does this bank carry the character itself?

    True when it has a `base` and has not opted back in to the prompt
    helper. False means the composer must shell out for Tier 1 / Tier 2 — the
    original behaviour, and still the right one for a bank that holds only
    expression bodies.
    """
    src = str(bank.get("identity_source") or "").strip().lower().replace("_", "-")
    if src == "prompt-helper":
        return False
    return bool(str(bank.get("base") or "").strip())


def compose_prompt(bank_or_id: str | dict) -> str | None:
    """The character + one random expression body + the bank's background
    directive. Accepts a bot_id (loads the live bank) or a bank dict (raw v5
    yaml or already cleaned). None when the bank has no usable categories — an
    avatar without an expression bank would come out base-only and degenerate.

    The character is the bank's own `base`/`suffix`, per bot, the way
    reactions.compose_prompt builds one. Only a bank that names nobody (no
    `base`) or explicitly asks for it (`identity_source: prompt-helper`) gets the
    Tier 1 + Tier 2 strings out of $DISPATCH_PROMPT_HELPER — that helper describes one
    specific character and takes no bot id, so every pool that reached for it
    minted the same face.
    """
    if isinstance(bank_or_id, str):
        bank = bank_load(bank_or_id)
    else:
        raw = bank_or_id or {}
        if isinstance(raw.get("categories"), dict):   # raw v5 yaml — normalise
            bank = _clean_bank(raw) or dict(_EMPTY_BANK)
        else:
            bank = raw
    categories = bank.get("categories") or []
    if not categories:
        return None
    if bank_owns_identity(bank):
        identity = [str(bank.get("base") or ""), str(bank.get("suffix") or "")]
    else:
        t1 = _prompt_helper("--tier1")
        t2 = _prompt_helper("--tier2", "--face", "--neck", "--hands")
        if t1 is None or t2 is None:
            return None
        identity = [t1, t2]
    cat = random.choice(categories)
    bodies = cat.get("expressions") or cat.get("prompts") or []
    if not bodies:
        return None
    parts = [*identity, random.choice(bodies), str(bank.get("background") or "")]
    return ", ".join(p for p in (x.strip().strip(",").strip() for x in parts) if p)


# --------------------------------------------------------------------------- #
# Status / deficits / sweep
# --------------------------------------------------------------------------- #


def deficit(bot_id: str, *, only_low: bool = False) -> int:
    """How many pairs short of target the shelf is. ``only_low`` reports 0
    unless the stock has dipped under the low-water mark (the emergency path)."""
    st = load_state(bot_id)
    have = len(list_pairs(ready_dir(bot_id)))
    if only_low and have >= st.config.min_ready:
        return 0
    return max(0, st.config.target - have)


def needs_refill(bot_id: str) -> bool:
    st = load_state(bot_id)
    if not st.config.enabled:
        return False
    return len(list_pairs(ready_dir(bot_id))) < st.config.min_ready


def daily_due(bot_id: str) -> bool:
    st = load_state(bot_id)
    return pool_common.daily_due(st.config.enabled, st.batch_date,
                                 st.config.refresh_hour)


def mark_daily(bot_id: str) -> None:
    update_state(bot_id, batch_date=time.strftime("%Y-%m-%d"))


def status(bot_id: str) -> dict:
    """One bot's pool, as the manager panel and the WS frame report it."""
    bot_id = _require_bot_id(bot_id)
    st = load_state(bot_id)
    src_status = _source_status(st.config)
    ready = len(list_pairs(ready_dir(bot_id)))
    spent = len(list_pairs(spent_dir(bot_id)))
    bank = bank_load(bot_id)
    return {
        **st.config.to_dict(),
        "ready": ready,
        "spent": spent,
        "deficit": max(0, st.config.target - ready),
        "batch_date": st.batch_date,
        "needs_refill": needs_refill(bot_id),
        "due_daily": daily_due(bot_id),
        # Where the pairs come from now and whether that source is set up (`image_cli` stays:
        # it is the picture tool's own state).
        **src_status,
        "drawn_since_daily": (st.drawn if st.ledger == pool_pictures.ledger_key(
            src_status["resolved_source"]) else 0),
        # WHY, not just THAT — see the reaction pool's status for the reason.
        "image_cli": image_cli_state(),
        "has_prompts": bool(bank.get("categories")),
        "last_error": st.last_error,
        "dir": str(ready_dir(bot_id)),    # where to hand-drop pairs
        "bot_id": bot_id,
    }


def _source_status(cfg: AvatarPoolConfig) -> dict:
    tool_ok = image_cli_available()
    src = pool_pictures.resolve_source(cfg.source, tool_ready=tool_ok)
    ok = bool(src) and pool_pictures.ready(src, tool_ready=tool_ok)[0]
    return {"resolved_source": src, "available": ok, "counted": pool_pictures.counted(src),
            "may_bill": pool_pictures.needs_confirm(src)}


def pool_source(bot_id: str) -> str:
    """The resolved source of one bot's avatar pool right now ("" = nothing)."""
    return pool_pictures.resolve_source(load_state(bot_id).config.source,
                                        tool_ready=image_cli_available())


def _align_ledger(bot_id: str, source: str | None = None) -> PoolState:
    """Discard the draw count and the night's debt when the pool's resolved source is not the
    one they were kept under (in either direction), and record the current one. ``source`` =
    a round's pinned source; None resolves it now."""
    with _yaml_lock:
        st = load_state(bot_id)
        if source is None:
            source = pool_pictures.resolve_source(st.config.source,
                                                  tool_ready=image_cli_available())
        key = pool_pictures.ledger_key(source)
        if st.ledger == key:
            return st
        if st.drawn or st.owed or st.owed_date:
            log.info("avatar pool: %s now uses %s; counters kept under %s are discarded",
                     bot_id, key, st.ledger or "an older version")
        return update_state(bot_id, drawn=0, owed=0, owed_date="", ledger=key)


#: The source a refill round pinned for its pairs (per thread; see reactions._ROUND).
_ROUND = threading.local()


def sweep(max_age_s: int = pool_common.PART_STALE_S) -> int:
    """Clear crash-stranded ``*.part`` staging from every pool dir + scratch."""
    dirs = [_generate_dir()]
    try:
        for entry in config.AVATAR_POOL_DIR.iterdir():
            if entry.is_dir() and not entry.name.startswith("."):
                dirs += [entry / "ready", entry / "spent"]
    except OSError:
        pass
    removed = pool_common.sweep_parts(dirs, max_age_s)
    if removed:
        log.info("avatar pool: removed %d stale staging file(s)", removed)
    return removed


# --------------------------------------------------------------------------- #
# Generation — two host calls per pair, via the image CLI
# --------------------------------------------------------------------------- #


def _run_image_cli(argv: list[str], out_dir: Path) -> list[Path]:
    """One CLI call; the saved files from its JSON result (may be empty).

    Only files that resolve inside ``out_dir`` are returned. The caller
    publishes these paths and then UNLINKS them, so a result naming a file
    elsewhere on disk would have us copy and delete something we never asked
    for; such an entry is ignored and left untouched. The call itself is
    pool_pictures.run_tool (shared with the reaction pool).
    """
    try:
        return pool_pictures.run_tool(argv, out_dir, note_empty=False)
    except pool_pictures.PoolPictureError as e:
        log.warning("image CLI call failed (%s): %s", argv[1] if len(argv) > 1 else "?", e.message)
        return []


def _unlink_quiet(p: Path) -> None:
    try:
        p.unlink()
    except OSError:
        pass


def generate_pair(bot_id: str) -> str | None:
    """Generate one full+face pair into ready/. Returns the stem, or None.

    With the picture tool: the full portrait first (plain generate), then the rig's face
    detector on the local file (``--crop-face`` — never a local blind crop). With a picture
    service: one square portrait, published as both halves. Published full first and face LAST:
    a pair is only drawable once complete, so the face's atomic rename is the go-live moment.
    BLOCKING — call in a thread.
    """
    bot_id = _require_bot_id(bot_id)
    st = load_state(bot_id)
    bank = bank_load(bot_id)
    prompt = compose_prompt(bank)
    if prompt is None:
        update_state(bot_id, last_error="no-prompt-bank")
        return None
    out_dir = _generate_dir()
    out_dir.mkdir(parents=True, exist_ok=True)

    style = st.config.style or bank.get("style") or ""
    workflow = st.config.workflow or bank.get("workflow") or ""
    # The bank's own negative wins; the helper's is only fetched for a bank
    # that took its identity from the helper too. It negates "realistic",
    # "dark skin", "short hair" and a list of hair and eye colours — sending it
    # with somebody else's `base` would fight that character every render.
    negative = str(bank.get("negative") or "").strip()
    if not negative and not bank_owns_identity(bank):
        negative = _prompt_helper("--negative") or ""
    pinned = getattr(_ROUND, "source", None)
    source = pinned if pinned is not None else pool_pictures.resolve_source(
        st.config.source, tool_ready=image_cli_available())
    if source not in ("", pool_pictures.TOOL):
        return _service_pair(bot_id, source, prompt, out_dir, workflow=workflow, negative=negative)

    # Background band: a pool pair is drawn for a thread that does not exist
    # yet, so it yields to anything with a person waiting on it.
    argv = pool_pictures.tool_argv(_IMAGE_CLI, prompt, bank.get("ratio") or "1:1", out_dir,
                                   style=style, workflow=workflow, negative=negative)
    fulls = _run_image_cli(argv, out_dir)
    if not fulls:
        return None
    full_src = fulls[0]

    argv = [str(_IMAGE_CLI), "--crop-face", str(full_src),
            "--output", str(out_dir)]
    if bank.get("shot"):
        argv += ["--shot", bank["shot"]]
    if bank.get("look"):
        argv += ["--look", bank["look"]]
    # v5 bank crop knobs — passed through to the rig's detector, never
    # hardcoded here.
    if _int_or(bank.get("crop_size"), 0):
        argv += ["--crop-size", str(bank["crop_size"])]
    fp = _face_pct(bank.get("face_percent"))
    if fp is not None:
        argv += ["--face-percent", str(fp)]
    fyp = _face_pct(bank.get("face_y_percent"))
    if fyp is not None:
        argv += ["--face-y-percent", str(fyp)]
    faces = _run_image_cli(argv, out_dir)

    stem = uuid.uuid4().hex[:10]
    ok = False
    try:
        if not faces:
            return None
        face_src = faces[0]
        ok = _publish_pair(bot_id, stem, full_src, face_src)
        return stem if ok else None
    finally:
        for f in fulls + faces:
            _unlink_quiet(f)
        if ok:
            _note_made(bot_id)


#: The plain sentence of the last picture-service refusal, for the round's last_error.
_LAST_REFUSAL = ""


def _service_pair(bot_id: str, source: str, prompt: str, out_dir: Path, *,
                  workflow: str, negative: str) -> str | None:
    """One pair from a picture service: a 1:1 portrait, the same bytes as both halves."""
    global _LAST_REFUSAL
    from .reactions import _stage_bytes
    try:
        blob = pool_pictures.make(source, prompt, "1:1", payer=pool_pictures.payer_for(bot_id),
                                  workflow=workflow, negative=negative)
    except pool_pictures.PoolPictureError as e:
        _LAST_REFUSAL = e.message[:300]
        log.warning("avatar pool: %s could not make a picture for %s: %s", source, bot_id, e.message)
        return None
    staged = _stage_bytes(blob, out_dir)
    stem = uuid.uuid4().hex[:10]
    ok = False
    try:
        ok = _publish_pair(bot_id, stem, staged, staged)
        return stem if ok else None
    finally:
        _unlink_quiet(staged)
        if ok:
            _note_made(bot_id)


def _publish_pair(bot_id: str, stem: str, full_src: Path, face_src: Path) -> bool:
    sfx = full_src.suffix.lower() if full_src.suffix.lower() in IMAGE_EXTS else ".png"
    fsfx = face_src.suffix.lower() if face_src.suffix.lower() in IMAGE_EXTS else ".png"
    dest = ready_dir(bot_id)
    if not pool_common.publish_copy(full_src, dest / f"{stem}-full{sfx}"):
        return False
    # Face last — this rename is what makes the pair drawable.
    if not pool_common.publish_copy(face_src, dest / f"{stem}-face{fsfx}"):
        _unlink_quiet(dest / f"{stem}-full{sfx}")   # never leave a half-pair
        return False
    return True


def _note_made(bot_id: str) -> None:
    pool_guard.note_refill_success()
    st = load_state(bot_id)
    if st.last_error or not st.batch_date:
        update_state(bot_id, last_error="",
                     batch_date=st.batch_date or time.strftime("%Y-%m-%d"))


def refill(limit: int | None = None, *, bot_id: str, only_low: bool = False,
           confirm_paid: str = "", paid_daily: bool = False) -> int:
    """Generate toward the target for one bot. BLOCKING — call in a thread.

    Capped at ``max_per_cycle`` pairs per run (a pair is two rig calls); the
    caller loops until the deficit is gone, same shape as the reaction pool.

    The round resolves its source ONCE and makes every pair with it; it stops when the pool's
    resolved source changes mid-round.

    A source that may bill (pool_pictures.needs_confirm) never fills the shelf by itself:
    with ``confirm_paid`` naming that same source (a person confirmed it, count and cost) it
    fills toward the target; with ``paid_daily`` (the nightly run) it makes at most the pairs
    drawn while it was the pool's source, since the last nightly run (:func:`start_paid_daily`,
    :func:`_align_ledger`); otherwise it makes nothing.
    """
    global _LAST_REFUSAL
    st = load_state(bot_id)
    if not st.config.enabled:
        return 0
    tool_ok = image_cli_available()
    source = pool_pictures.resolve_source(st.config.source, tool_ready=tool_ok)
    if source in ("", pool_pictures.TOOL):
        if not tool_ok:
            # Same contract as the reaction pool: a pool that cannot generate says
            # so loudly and records which way it is broken.
            update_state(bot_id, last_error=note_image_cli_unavailable(st.last_error))
            return 0
    else:
        ok, why = pool_pictures.ready(source)
        if ok:
            ok, why = pool_pictures.payer_allowed(source, pool_pictures.payer_for(bot_id))
        if not ok:
            update_state(bot_id, last_error=why[:300])     # stored; nothing is sent
            return 0
    paid = pool_pictures.needs_confirm(source)
    confirmed = paid and confirm_paid == source
    need = deficit(bot_id, only_low=only_low)
    # The CLI answered, so any CLI fault on record is disproved; and if the pool
    # is already at target, nothing is attempted this round and nothing failed.
    # Without this, only a successful mint ever cleared last_error -- so a full
    # pool reported a stale error forever, still naming an image-CLI fault days
    # after the CLI came back.
    if pool_common.stale_error(st.last_error, cli_ok=True, at_target=need <= 0,
                               cli_fault=_is_image_cli_error(st.last_error)):
        update_state(bot_id, last_error="")
    if paid and not confirmed:
        if not paid_daily:
            log.info("avatar pool: %s uses %s, which may bill per picture; the shelf is filled "
                     "only when someone confirms that source", bot_id, source)
            return 0
        need = min(need, _align_ledger(bot_id, source).owed)
    want = need
    if limit is not None:
        want = min(want, limit)
    want = min(want, st.config.max_per_cycle)
    if want <= 0:
        return 0
    # VRAM guard, same as the reaction pool: free the rig BEFORE minting and
    # skip the round (loudly) if it is still short after unloading non-pinned
    # idle LLM models on the image host. The picture tool's branch only.
    if source in ("", pool_pictures.TOOL):
        guard = pool_guard.free_vram_before_mint()
        if not guard["ok"]:
            kind, why = pool_guard.refill_block_labels(guard)
            update_state(bot_id, last_error=why)
            pool_guard.note_refill_failure(kind, guard["reason"], actor=bot_id)
            log.error("avatar pool refill for %s BLOCKED (%s): %s",
                      bot_id, kind, guard["reason"])
            return 0
    made = 0
    _LAST_REFUSAL = ""
    for _ in range(want):
        if pool_pictures.stopping():
            return made
        now = pool_pictures.resolve_source(load_state(bot_id).config.source,
                                           tool_ready=image_cli_available())
        if now != source:
            log.info("avatar pool: %s moved from %s to %s mid-round — stopping (%d made)",
                     bot_id, source or "nothing", now or "nothing", made)
            break
        _ROUND.source = source
        try:
            got = generate_pair(bot_id)
        finally:
            _ROUND.source = None
        if got is None:
            break
        made += 1
        if paid and paid_daily and not confirmed:
            with _yaml_lock:
                update_state(bot_id, owed=max(0, load_state(bot_id).owed - 1))
    if made == 0 and not pool_pictures.stopping():
        st = load_state(bot_id)
        # Never let the generic "it produced nothing" overwrite the specific
        # reason already on record (missing bank, or any image-CLI fault).
        if _LAST_REFUSAL:
            update_state(bot_id, last_error=_LAST_REFUSAL)
        elif st.last_error != "no-prompt-bank" and not _is_image_cli_error(st.last_error):
            update_state(bot_id, last_error="generation-failed")
    return made


def start_paid_daily(bot_id: str) -> int:
    """Open today's nightly run for a pool whose source may bill per picture: the pairs drawn
    since the last run become what is owed today (once a day; a resumed run keeps it).
    Returns what is owed."""
    today = time.strftime("%Y-%m-%d")
    with _yaml_lock:
        st = _align_ledger(bot_id)
        if st.owed_date == today:
            return st.owed
        st = update_state(bot_id, owed=min(10_000, st.owed + st.drawn), drawn=0,
                          owed_date=today)
        return st.owed


def paid_daily_done(bot_id: str) -> bool:
    """Is today's paid nightly run paid off (nothing owed, or the shelf is full)?"""
    st = load_state(bot_id)
    return st.owed <= 0 or deficit(bot_id) <= 0
