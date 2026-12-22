"""Before a small JSON or YAML state file is replaced: is there something in it we could not read?

Most of these files are read leniently - damaged reads as "nothing there", so one bad file never
takes a feature down - and written as a whole. Together that means the next save replaces a file
somebody could have repaired with one that holds only the newest change. Every writer calls
:func:`keep_damaged` first."""

from __future__ import annotations

import contextlib
import json
import logging
import os
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml

from . import fsperm

log = logging.getLogger("local-chat.statefile")


#: Files whose last read failed in the operating system. What was read then is "nothing", which is
#: not what the file holds, so nothing built on it may replace the file (:func:`keep_damaged`).
_unread: set[str] = set()


def load_text(path: Path) -> str:
    """``path.read_text()`` for a lenient loader: a failure other than "no such file" is remembered
    until a read works. (The loader must not cache such a failure, or no read is ever tried again.)"""
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        _unread.discard(str(path))
        raise
    except OSError:
        _unread.add(str(path))
        raise
    _unread.discard(str(path))
    return text


def unread(path: Path) -> bool:
    """Did the last :func:`load_text` of ``path`` fail (other than "no such file")?"""
    return str(path) in _unread


def _parses(raw: bytes, parse: Callable[[str], Any]) -> bool:
    try:
        doc = parse(raw.decode("utf-8"))
    except (ValueError, yaml.YAMLError):
        return False
    return doc is None or isinstance(doc, dict)


def damaged(path: Path, parse: Callable[[str], Any] = json.loads) -> bool:
    """Does ``path`` hold something that is not the mapping it should be? (Absent or empty: no.)"""
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        return False
    return bool(raw.strip()) and not _parses(raw, parse)


def keep_damaged(path: Path, parse: Callable[[str], Any] = json.loads) -> Path | None:
    """Call just before replacing ``path``. A damaged file is copied to ``<name>.damaged-<time>``
    (owner only) and the copy returned. A file that cannot be read at all, or whose last
    :func:`load_text` failed, raises ``OSError``: what is about to be written was not based on it."""
    if unread(path) and path.exists():
        raise OSError(f"{path.name} could not be read just now, so it is not replaced; nothing was changed")
    if not damaged(path, parse):
        return None
    dst = path.with_name(f"{path.name}.damaged-{datetime.now(UTC):%Y%m%d-%H%M%S}")
    fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as fh:
        fh.write(path.read_bytes())
    with contextlib.suppress(Exception):
        fsperm.restrict(dst)
    log.error("%s was damaged and is being replaced; what it held is kept in %s", path, dst)
    return dst
