"""A bot's talking character: the ThemeForge "rig" behind it.

One JSON file per bot in ``<data>/bot-rigs/<bot id>.json`` (in this app "character" already means
a bot, so the code says rig). Not under ``avatars/``: that folder is served at
``/static/avatars``, whose gate knows a bot only by its picture names, so a rig there would be
readable without the bot check. The picture files are never touched; deleting the rig is back to
the picture (or the pack animal).

A rig is made in the browser and sent here, so it is treated as hostile input: :func:`check` takes
only what the kit's own drawing code needs, refuses anything that could reach another site or
reach into the page, and what is stored is our own re-serialisation of what was checked.

:func:`character_for` is the one answer to "what does this bot look like when it talks".
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import io
import json
import logging
import math
import os
import re
import tempfile
import unicodedata
from pathlib import Path

from PIL import Image

from . import config, fsperm

log = logging.getLogger("local-chat.rigs")

DIR_NAME = "bot-rigs"

#: The kit's own limits (``ui-stage.js`` ``MAX``), so a rig the maker made is never refused here.
MAX_BYTES = 12_000_000
MAX_PARTS = 160
MAX_SHAPES = 1500
MAX_PICTURES = 60
MAX_CLIPS = 200
MAX_PICTURE_SIDE = 4096
MAX_DOTS = 64_000_000
MAX_SIZE = 8192
#: Ours: what the kit does not limit, so the walk over the document stays bounded.
MAX_DEPTH = 24
MAX_NODES = 200_000
MAX_STRING = 20_000
MAX_LABEL = 300

#: A bot id as a file name. Wider than the rule for a NEW id: agent bots from older rosters have
#: capitals, and no dot or separator gets through.
_FILE_ID = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")

#: The top-level words a person writes. A bot called ``<3 Robin`` is allowed to have a character.
LABELS = ("name", "author", "license", "origin")
#: The animals the kit draws (``ui-rigs.js`` and ``ui-animals.js``; a test compares).
KIT_RIGS = frozenset({"frog", "person", "bee", "cat", "dog", "duck", "fruitbat", "lobster", "octopus",
                      "owl", "penguin", "robot", "tortoise"})
PICTURES = Path(__file__).parent / "starter_packs" / "pictures"

_PICTURE_URL = re.compile(r"data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})\Z")
_BANNED_KEYS = frozenset({"__proto__", "constructor", "prototype", "script", "href", "src", "srcdoc", "html"})
_HANDLER_KEY = re.compile(r"on[a-z]+\Z")
_BANNED_TEXT = ("data:", "javascript:", "://", "url(", "<")


class RigError(Exception):
    """A rig that is not kept: a code, a plain sentence and the HTTP status."""

    def __init__(self, code: str, message: str, status: int = 422) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def _bad(message: str, code: str = "rig_invalid") -> RigError:
    return RigError(code, message)


def too_large() -> RigError:
    return RigError("rig_too_large", "That talking character is too big to keep. Make it again from a "
                                     "smaller picture.", 413)


# --------------------------------------------------------------------------- #
# Checking
# --------------------------------------------------------------------------- #


def _no_constant(_text: str):
    raise _bad("That file holds a number that is not a number.")


def _finite(text: str) -> float:
    value = float(text)
    if not math.isfinite(value):
        _no_constant(text)
    return value


def parse(raw: bytes) -> dict:
    """``raw`` as a checked rig, or :class:`RigError`."""
    if len(raw) > MAX_BYTES:
        raise too_large()
    try:
        doc = json.loads(raw.decode("utf-8"), parse_constant=_no_constant, parse_float=_finite)
    except (ValueError, RecursionError):
        raise _bad("That file is not a talking character DisPatch can read.") from None
    return check(doc)


def _control(text: str) -> bool:
    return any(unicodedata.category(c) in ("Cc", "Cs") for c in text)


def _text(value: str) -> None:
    if len(value) > MAX_STRING:
        raise _bad("That talking character holds a piece of text that is far too long.")
    low = value.lower()
    if _control(value) or low.lstrip().startswith("//") or any(t in low for t in _BANNED_TEXT):
        raise _bad("That talking character holds a web address or code, which DisPatch does not keep.",
                   "rig_unsafe")


def _made_from(doc: dict) -> tuple[dict, list[str]]:
    """``doc`` without the pictures the kit's maker keeps beside a character to open it again, and
    those pictures: the one before something was taken off it (``source``), ALL of the one that was
    brought (``whole``), and what was drawn for the place under a chest (``extras[].under.url``)."""
    maker = doc.get("maker")
    if not isinstance(maker, dict):
        return doc, []
    plain, found = dict(maker), []

    def take(box: dict, key: str) -> None:
        if isinstance(box.get(key), str) and box[key]:
            found.append(box.pop(key))

    take(plain, "source")
    take(plain, "whole")
    if isinstance(plain.get("extras"), list):
        plain["extras"] = [{**x, "under": dict(x["under"])} if isinstance(x, dict) and isinstance(x.get("under"), dict) else x
                           for x in plain["extras"]]
        for x in plain["extras"]:
            if isinstance(x, dict) and isinstance(x.get("under"), dict):
                take(x["under"], "url")
    return {**doc, "maker": plain}, found


def _walk(doc: dict) -> int:
    """Every key and string in ``doc`` but the pictures and the labels; returns the drawn shapes."""
    nodes = shapes = 0
    stack: list[tuple[object, int]] = [(doc, 1)]
    while stack:
        value, depth = stack.pop()
        nodes += 1
        if nodes > MAX_NODES or depth > MAX_DEPTH:
            raise _bad("That talking character is put together in too complicated a way.")
        if isinstance(value, str):
            _text(value)
        elif isinstance(value, list):
            stack.extend((v, depth + 1) for v in value)
        elif isinstance(value, dict):
            if isinstance(value.get("draw"), list):
                shapes += len(value["draw"])
            for key, item in value.items():
                low = key.lower()
                if low in _BANNED_KEYS or _HANDLER_KEY.match(low) or (low == "style" and isinstance(item, dict)):
                    raise _bad("That talking character holds code, which DisPatch does not keep.", "rig_unsafe")
                _text(key)
                if depth == 1 and key in LABELS:
                    if not isinstance(item, str) or len(item) > MAX_LABEL or _control(item):
                        raise _bad("The name or credit of that talking character is too long or not plain text.")
                elif depth == 1 and key == "images":
                    if not isinstance(item, dict):
                        raise _bad("The pictures of that talking character are not set out properly.")
                    nodes += len(item)
                    for name, address in item.items():
                        _text(name)
                        if name.lower() in _BANNED_KEYS or not isinstance(address, str):
                            raise _bad("The pictures of that talking character are not set out properly.")
                else:
                    stack.append((item, depth + 1))
    return shapes


def picture_dots(address: str) -> int:
    """The number of dots in one ``data:`` picture, from its header alone (nothing is decoded)."""
    m = _PICTURE_URL.match(address)
    if not m:
        raise _bad("A talking character may only carry its own PNG, JPEG or WebP pictures.", "rig_picture")
    try:
        with Image.open(io.BytesIO(base64.b64decode(m.group(2), validate=True))) as im:
            kind, (width, height) = im.format, im.size
    except Exception:
        raise _bad("One picture in that talking character cannot be read.", "rig_picture") from None
    if kind != m.group(1).upper():
        raise _bad("One picture in that talking character is not the kind it says it is.", "rig_picture")
    if width > MAX_PICTURE_SIDE or height > MAX_PICTURE_SIDE:
        raise _bad("One picture in that talking character is too large.", "rig_picture")
    return width * height


def _number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def check(doc: object) -> dict:
    """``doc`` if it is a rig DisPatch keeps, else :class:`RigError`. Nothing is fetched."""
    if not isinstance(doc, dict) or doc.get("format") != "forge-rig":
        raise _bad("That file is not a talking character.")
    version = doc.get("version")
    if not _number(version) or version != 1:
        raise _bad("That talking character was made by a different version DisPatch cannot read.")
    size = doc.get("size")
    if not (isinstance(size, list) and len(size) == 2 and all(_number(n) and 1 <= n <= MAX_SIZE for n in size)):
        raise _bad("That talking character has no proper size.")
    parts = doc.get("parts")
    if not (isinstance(parts, list) and 1 <= len(parts) <= MAX_PARTS and all(isinstance(p, dict) for p in parts)):
        raise _bad("That talking character has no parts, or far too many.")
    plain, made_from = _made_from(doc)
    if _walk(plain) > MAX_SHAPES:
        raise _bad("That talking character has too many shapes.")
    pictures = doc.get("images") or {}
    clips = doc.get("clips") or {}
    if len(pictures) > MAX_PICTURES or not isinstance(clips, dict) or len(clips) > MAX_CLIPS:
        raise _bad("That talking character has too many pictures or movements.")
    dots = 0
    # `still`, the picture a stage falls back on, is a picture too: never an address.
    if doc.get("still") and doc["still"] not in pictures.values():
        raise _bad("A talking character may only carry its own PNG, JPEG or WebP pictures.", "rig_picture")
    for address in (*pictures.values(), *made_from):
        dots += picture_dots(address)
        if dots > MAX_DOTS:
            raise _bad("The pictures in that talking character are too large together.", "rig_picture")
    return doc


def encode(doc: dict) -> bytes:
    """A checked rig as it is stored."""
    try:
        out = json.dumps(doc, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    except (ValueError, RecursionError):
        raise _bad("That file is not a talking character DisPatch can read.") from None
    if len(out) > MAX_BYTES:
        raise too_large()
    return out


def without_maker(data: bytes) -> bytes:
    """A stored rig for somebody else than the one who made it: without the ``maker`` block, which
    can hold the whole picture that was brought. It is drawn the same and can still be changed."""
    if b'"maker"' not in data:
        return data
    doc = json.loads(data)
    doc.pop("maker", None)
    return encode(doc)


# --------------------------------------------------------------------------- #
# The store
# --------------------------------------------------------------------------- #


def rig_dir() -> Path:
    return Path(config.DATA_DIR) / DIR_NAME


def path_of(bot_id: str) -> Path | None:
    """Where ``bot_id``'s own rig lives (it may not exist); None for an id that names no file."""
    if not _FILE_ID.match(bot_id or ""):
        return None
    folder = rig_dir()
    path = folder / f"{bot_id}.json"
    return path if path.resolve().parent == folder.resolve() else None


def _write(bot_id: str, data: bytes) -> None:
    path = path_of(bot_id)
    if path is None:
        raise RigError("bot_not_found", "Unknown bot", 404)
    path.parent.mkdir(parents=True, exist_ok=True)
    fsperm.ensure_private(path.parent, directory=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=f".{bot_id}.", suffix=".partial")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        fsperm.restrict(tmp)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def save(bot_id: str, raw: bytes) -> None:
    """Check ``raw`` and keep it as ``bot_id``'s rig. BLOCKING (parse, decode headers, write).

    The check runs outside the roster lock (it can take a while); the bot is looked for again
    under it, so a bot removed meanwhile does not leave a rig behind for a later one."""
    data = encode(parse(raw))
    with config._ROSTER_LOCK:
        if config.get_bot(bot_id) is None:
            raise RigError("bot_not_found", "Unknown bot", 404)
        _write(bot_id, data)


def remove(bot_id: str) -> bool:
    """Remove ``bot_id``'s OWN rig; True when there was one. :class:`RigError` when it is there and
    cannot be removed: a person who pressed Remove must not be told it is gone."""
    path = path_of(bot_id)
    if path is None:
        return False
    try:
        path.unlink()
    except FileNotFoundError:
        return False
    except OSError:
        log.warning("could not remove the talking character of %s", bot_id, exc_info=True)
        raise RigError("rig_not_removed", "The talking character could not be removed. Try again, or ask "
                                          "whoever runs this server.", 500) from None
    return True


def delete(bot_id: str) -> bool:
    """:func:`remove` for clearing up after a bot: a failure is logged and nothing else stops."""
    try:
        return remove(bot_id)
    except RigError:
        return False


def same_as(bot_id: str, template_id: str) -> bool:
    mine, theirs = path_of(bot_id), path_of(template_id)
    if mine is None or theirs is None:
        return False
    try:
        return without_maker(mine.read_bytes()) == without_maker(theirs.read_bytes())
    except (OSError, ValueError, RigError):
        return False


def copy(source_id: str, target_id: str) -> bool:
    """Give ``target_id`` the rig ``source_id`` has of its own; False when it has none. A copy
    goes between a person and the household, so what it was made from stays behind."""
    source = path_of(source_id)
    if source is None or not source.is_file():
        return False
    try:
        _write(target_id, without_maker(source.read_bytes()))
    except (OSError, ValueError, RigError):
        log.warning("could not copy the talking character of %s to %s", source_id, target_id, exc_info=True)
        return False
    return True


def mended(data: bytes) -> bytes:
    """A chest saved before 2027-01-01 11:30 lost what makes its two halves a pair and ties the
    cloth to them (the page put the file through a reader that dropped it). All of it follows from
    what is still there, so it is put back as the file is read; the file itself is not touched."""
    if b'"chest-1"' not in data:
        return data
    doc = json.loads(data)
    changed = False
    for part in doc["parts"]:
        arts = part.get("arts")
        for art in (*(arts.values() if isinstance(arts, dict) else ()), part.get("art")):
            face = art.get("face") if isinstance(art, dict) else None
            soft = face.get("soft") if isinstance(face, dict) else None
            named = {s.get("name"): s for s in soft or () if isinstance(s, dict)}
            one, two = named.get("chest-1"), named.get("chest-2")
            if not one or not two or one.get("half") or two.get("half"):
                continue
            for n, (mine, other) in enumerate(((one, two), (two, one)), 1):
                mine.update(group="chest", half=n, other={k: other.get(k) for k in ("at", "size", "turn")})
            cloth = named.get("top")
            if cloth and not cloth.get("cover") and "top-mask" in (doc.get("images") or {}):
                cloth["cover"] = {"outline": None, "mask": "top-mask", "hold": None}
            changed = True
    return encode(doc) if changed else data


#: Files already checked: path -> (mtime_ns, size, good).
_CHECKED: dict[str, tuple[int, int, bool]] = {}


def _read_checked(path: Path, owner: str) -> bytes | None:
    """``path``'s bytes if they pass the check, which runs the first time each version is read."""
    try:
        st = path.stat()
        data = path.read_bytes()
    except OSError:
        return None
    seen = _CHECKED.get(str(path))
    if seen is None or seen[:2] != (st.st_mtime_ns, st.st_size):
        try:
            parse(data)
            good = True
        except RigError as e:
            good = False
            log.warning("the talking character of %s is not used: %s", owner, e.code)
        _CHECKED[str(path)] = seen = (st.st_mtime_ns, st.st_size, good)
    return mended(data) if seen[2] else None


def load_checked(bot: config.Bot) -> bytes | None:
    """The rig ``bot`` shows from a file (its own or its template's); None when there is none or
    what is on disk fails the check."""
    found = _file_for(bot)
    return _read_checked(found[0], found[2]) if found is not None else None


def load_own(bot_id: str) -> bytes | None:
    """``bot_id``'s OWN saved rig, checked; None when it has none."""
    path = path_of(bot_id)
    return _read_checked(path, bot_id) if path is not None else None


def stale(bot: config.Bot) -> bool:
    """Is ``bot``'s face newer than its own rig, which was then drawn from an earlier picture?"""
    path = path_of(bot.id)
    if path is None or not bot.avatar:
        return False
    try:
        return (Path(config.AVATAR_DIR) / bot.avatar).stat().st_mtime_ns > path.stat().st_mtime_ns
    except OSError:
        return False


# --------------------------------------------------------------------------- #
# What a bot shows
# --------------------------------------------------------------------------- #


def _file_for(bot: config.Bot) -> tuple[Path, str, str] | None:
    """``(file, "own" | "template", whose)`` for the saved rig ``bot`` shows, or None.

    A linked copy that has not been given a picture of its own shows its template's rig, as it
    shows its template's picture. Not Atlas: its copies wear the shipped picture whatever the
    household Atlas wears (``kits.picture_source``)."""
    own = path_of(bot.id)
    if own is not None and own.is_file():
        return own, "own", bot.id
    from . import kits
    if bot.template and bot.template != kits.ATLAS and not (bot.overrides or {}).get("picture"):
        theirs = path_of(bot.template)
        if theirs is not None and theirs.is_file():
            return theirs, "template", bot.template
    return None


_FACE_HASHES: dict[str, tuple[int, int, str]] = {}


def _digest(path: Path, st: os.stat_result) -> str:
    seen = _FACE_HASHES.get(str(path))
    if seen is None or seen[:2] != (st.st_mtime_ns, st.st_size):
        _FACE_HASHES[str(path)] = seen = (st.st_mtime_ns, st.st_size,
                                          hashlib.sha256(path.read_bytes()).hexdigest())
    return seen[2]


def _animal_of(bot: config.Bot) -> str | None:
    """The kit animal behind ``bot``'s face, when that face is a shipped pack picture."""
    if not bot.avatar:
        return None
    face = Path(config.AVATAR_DIR) / bot.avatar
    try:
        st = face.stat()
        for shipped in PICTURES.glob("*_*-face.png"):
            name = shipped.name.partition("_")[2].removesuffix("-face.png")   # <pack>_<animal>-face.png
            theirs = shipped.stat()
            # Sizes first: nearly every face is not a pack one and is never read.
            if name in KIT_RIGS and theirs.st_size == st.st_size and _digest(face, st) == _digest(shipped, theirs):
                return name
    except OSError:
        return None
    return None


def character_for(bot: config.Bot) -> dict | None:
    """What ``bot`` looks like when it talks, without the drawing itself:

    ``{"kind": "saved", "source": "own" | "template", "url": ...}``,
    ``{"kind": "animal", "source": "pack", "name": ...}`` or None (just its picture)."""
    found = _file_for(bot)
    if found is not None:
        path, source, _owner = found
        with contextlib.suppress(OSError):
            st = path.stat()
            return {"kind": "saved", "source": source,
                    "url": f"/api/bots/{bot.id}/rig?v={st.st_mtime_ns}-{st.st_size}"}
    name = _animal_of(bot)
    return {"kind": "animal", "source": "pack", "name": name} if name else None


def keep_shown(bot: config.Bot) -> None:
    """Before a copy leaves its template: take the template's rig along, so it keeps what it
    shows. Never over a rig of its own."""
    found = _file_for(bot)
    if found is not None and found[1] == "template":
        copy(found[2], bot.id)
