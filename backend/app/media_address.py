"""The one reader of ``/media/<name>`` addresses, shared by everything that decides whether a
stored picture or file is still in use.

Grammar. An address is ``/media/`` followed by the name, which runs to the closing mark of the
form around it:

=====================  ===========================================
form                   the name ends at
=====================  ===========================================
``[[media:…|cap]]``    the first ``|`` or ``]]``
``](…)``, ``(…)``      the ``)`` that balances it (a ``"title"`` is dropped)
``<…>``                ``>``
``"…"``, ``'…'``       the same quote (HTML attributes, JSON values)
anything else          unknown: the first blank is taken as the name
=====================  ===========================================

The name may hold spaces, brackets, ``+`` and any letters. It is percent-decoded; a ``?query``
or ``#fragment`` form is also read without it. JSON strings are decoded first (``\\uXXXX``,
``\\/``), HTML entities and backslash escapes too.

A wrong "unused" deletes somebody's picture and a wrong "used" only keeps a file, so
:meth:`MediaRefs.shows` does not rest on the closing mark alone: a file is in use when its name
was read above, **or** when the text after any ``/media/`` starts with it. That covers a bare
address, an unclosed marker, a full ``https://`` address and a name holding its own closing mark.
"""
from __future__ import annotations

import html
import json
import re
import unicodedata
from bisect import bisect_left
from collections.abc import Iterator
from urllib.parse import unquote

_PREFIX = "/media/"
#: The longest tail kept: a 255-byte file name, every byte percent-encoded, and some slack.
_TAIL = 1200
#: A word or path character before ``/media/`` means it may be somebody's own folder or another
#: host: never recorded as a name, but still enough to keep a file.
_INSIDE_PATH = re.compile(r"[\w./-]\Z")
_JSON_ESCAPE = re.compile(r"\\u([dD][89abAB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})|\\u([0-9a-fA-F]{4})")
_BACKSLASH = re.compile(r"\\([^\w\s])")


def _decode(text: str) -> str:
    """Percent-decoded; bytes that are not UTF-8 come out as the file system would name them."""
    return unquote(text, errors="surrogateescape") if "%" in text else text


def _norm(name: str) -> str:
    return unicodedata.normalize("NFC", name)


def _unescape(text: str) -> str:
    def char(m: re.Match) -> str:
        if m.group(3):
            return chr(int(m.group(3), 16))
        hi, lo = int(m.group(1), 16), int(m.group(2), 16)
        return chr(0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00))
    return _BACKSLASH.sub(r"\1", _JSON_ESCAPE.sub(char, text))


def _strings(value) -> Iterator[str]:
    stack = [value]
    while stack:
        v = stack.pop()
        if isinstance(v, str):
            yield v
        elif isinstance(v, dict):
            stack.extend(v.keys())
            stack.extend(v.values())
        elif isinstance(v, list):
            stack.extend(v)


def _closed(before: str, rest: str) -> str:
    """The name at the start of ``rest``, read up to the closing mark ``before`` calls for."""
    line = rest.split("\n", 1)[0]
    if before.endswith("[[media:"):
        return re.split(r"\||\]\]", line, maxsplit=1)[0]
    if before.endswith("("):
        depth = 0
        for i, c in enumerate(line):
            if c == "(":
                depth += 1
            elif c == ")":
                if not depth:
                    return re.split(r"""\s+["']""", line[:i], maxsplit=1)[0]
                depth -= 1
    mark = {"<": ">", '"': '"', "'": "'"}.get(before[-1:])
    if mark and mark in line:
        return line.split(mark, 1)[0]
    token = re.split(r"""[\s|"'<>`\]]""", line, maxsplit=1)[0]
    return token.rstrip(".,;:!?)")


class MediaRefs:
    """What a set of texts refers to under ``/media/``."""

    def __init__(self, *texts: str | bytes | None) -> None:
        #: Names read exactly (what ``media_refs`` records).
        self.names: set[str] = set()
        self._tails: set[str] = set()
        self._sorted: list[str] | None = None
        for text in texts:
            self.add(text)

    def add(self, text: str | bytes | None) -> None:
        if not text:
            return
        if isinstance(text, bytes):
            text = text.decode("utf-8", "surrogateescape")
        parsed = None
        if text.lstrip()[:1] in ("{", "[") and not text.lstrip().startswith("[["):
            try:
                parsed = json.loads(text)
            except (ValueError, RecursionError):
                parsed = None
        for s in ([text] if parsed is None else _strings(parsed)):
            self._read(s, exact=True)
        # Other readings of the same text (escaped, entity-coded, a percent-encoded path): these
        # only ever keep a file.
        other = {_unescape(text)} if "\\" in text else set()
        if "&" in text:
            other.add(html.unescape(text))
        if "%2f" in text.lower():
            other.add(_decode(text))
        if parsed is not None:
            other.add(text)
        for s in other - {text}:
            self._read(s, exact=False)

    def _read(self, text: str, *, exact: bool) -> None:
        start = text.find(_PREFIX)
        while start >= 0:
            end = start + len(_PREFIX)
            rest = text[end:end + _TAIL].split("\n", 1)[0]
            self._tails.update((_norm(rest), _norm(_decode(rest))))
            self._sorted = None
            before = text[max(0, start - 16):start]
            if exact and not _INSIDE_PATH.search(before):
                raw = _closed(before, rest).strip()
                for form in (raw, re.split(r"[?#]", raw, maxsplit=1)[0]):
                    name = _norm(_decode(form)).rstrip("./ ")
                    if name and not name.startswith(("/", " ")) and ".." not in name.split("/"):
                        self.names.add(name)
            start = text.find(_PREFIX, end)

    def shows(self, name: str) -> bool:
        """Is the file ``name`` (relative to the media store) in use? Errs towards yes."""
        name = _norm(name)
        if name in self.names:
            return True
        if self._sorted is None:
            self._sorted = sorted(self._tails)
        i = bisect_left(self._sorted, name)
        return i < len(self._sorted) and self._sorted[i].startswith(name)


#: Every column that can hold a ``/media/`` address: (table, columns).
_SOURCES = (("messages", ("media_url", "content", "metadata")), ("image_jobs", ("media_url", "spec")))


def read_database(con) -> MediaRefs:
    """Every address in the chats and image jobs. Read from the text itself, not from
    ``media_refs`` (older rows there were cut short). A database error is raised: the caller
    must then keep everything."""
    refs = MediaRefs()
    tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    for table, cols in _SOURCES:
        if table not in tables:
            continue
        where = " OR ".join(f"instr({c}, 'media') > 0" for c in cols)
        for row in con.execute(f"SELECT {', '.join(cols)} FROM {table} WHERE {where}"):
            for value in row:
                refs.add(value)
    return refs
