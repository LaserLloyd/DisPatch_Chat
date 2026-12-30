"""What a model thought before it answered, kept beside the answer.

A reply's ``content`` never carries reasoning: search, previews, speech, exports and the next
prompt all read ``content``. The thinking travels next to it instead, live as the ``reasoning``
of a ``stream_chunk`` frame and stored as ``metadata.reasoning``::

    {"text": "...", "seconds": 12.4, "tokens": 812}      # the last two only when known

It lives in the metadata blob, so no database changes for it, an older version of the app reads
the same rows, and it is seen by exactly who sees the message.
"""

from __future__ import annotations

import re
import time

from .closed_re import ClosedPattern
from .openclaw_text import (
    CHANNEL_HEAD,
    CHANNEL_THOUGHTS,
    cut_outside_code,
    find_code_regions,
    is_inside_code,
)

_TAG = r"(?:[\w-]+:)?(?:think(?:ing)?|thought|antthinking|reasoning|reflection|scratchpad)"
_OPEN = (rf"(?:<\s*{_TAG}\b[^<>]*>|\[THINK\]|◁think▷|<\|begin_of_thought\|>"
         r"|<\|start_thinking\|>|<\|think_start\|>)")
_CLOSE = (rf"(?:<\s*/\s*{_TAG}\s*>|\[/THINK\]|◁/think▷|<\|end_of_thought\|>"
          r"|<\|end_thinking\|>|<\|think_end\|>)")
_BLOCK_RE = ClosedPattern(re.compile(rf"{_OPEN}[\s\S]*?{_CLOSE}", re.I), _CLOSE)
# Begun as the first thing in the reply and never ended: the whole reply is thinking.
_OPEN_ONLY_RE = re.compile(rf"\A\s*{_OPEN}[\s\S]*\Z", re.I)
# An end without a beginning (the chat template ate it), at the end or the start of a line.
_CLOSE_LINE_RE = re.compile(rf"(?:^[ \t]*{_CLOSE}|{_CLOSE}[ \t]*$)", re.I | re.M)
# The first characters of a mark that is still being written.
_HALF_OPEN_RE = re.compile(r"\A\s*(?:<[^<>\n]{0,40}|\[/?T?H?I?N?K?|◁\w*|<[|｜]channel[|｜]?>\s*\w*)\Z", re.I)
_HALF_CLOSE_RE = re.compile(r"(?:<[|/][^<>\n]{0,24}|<|\[/?T?H?I?N?K?|◁/?\w*)\Z", re.I)
# The marks around a piece that was cut out, and nothing else of it.
_MARKS_RE = re.compile(
    rf"\A\s*(?:{_OPEN}|<[|｜]channel[|｜]?>\s*\w*\s*(?:<\|message\|>)?)"
    rf"|(?:{_CLOSE}|<channel[|｜]>|<[|｜]channel[|｜]>|<\|end\|>)\s*\Z", re.I)


def join(pieces: list[str]) -> str:
    """The text of what was cut out of a reply: the marks go, several pieces are paragraphs."""
    bare = (_MARKS_RE.sub("", p).strip() for p in pieces)
    return "\n\n".join(p for p in bare if p)


def split(raw: str, *, live: bool = False) -> tuple[str, str]:
    """``(thinking, answer)`` of what a model sent over its API. ``live``: more is coming, so
    half a mark is not shown and an end without a beginning counts at once."""
    cut: list[str] = []
    text = raw or ""
    if "channel" in text:
        for channel in CHANNEL_THOUGHTS:
            text = cut_outside_code(text, channel, cut)
        text = cut_outside_code(text, CHANNEL_HEAD)
    text = cut_outside_code(text, _BLOCK_RE, cut)
    if _OPEN_ONLY_RE.match(text):
        cut.append(_HALF_CLOSE_RE.sub("", text) if live else text)
        return join(cut), ""
    regions = find_code_regions(text)
    ends = [m for m in _CLOSE_LINE_RE.finditer(text) if not is_inside_code(m.start(), regions)]
    if ends:
        end = ends[-1]
        if live or text[end.end():].strip():
            cut.append(text[:end.start()])
            text = text[end.end():].lstrip()
        else:                           # nothing follows it: that was the answer
            text = text[:end.start()].rstrip()
    if live and _HALF_OPEN_RE.match(text):
        text = ""
    return join(cut), text


class Thoughts:
    """The thinking of one reply while it comes in: one text, over as many phases as there were
    (a tool ran in between), and the time spent on it."""

    def __init__(self) -> None:
        self.done: list[str] = []
        self.now = ""
        self.tokens: int | None = None      # of this phase
        self._tokens = 0                    # of those before it
        self._spent = 0.0
        self._since: float | None = None

    @property
    def text(self) -> str:
        return "\n\n".join(p for p in (*self.done, self.now.strip()) if p)

    def set(self, text: str) -> None:
        """All of this phase so far."""
        if text and text != self.now:
            self.now = text
            if self._since is None:
                self._since = time.monotonic()

    def pause(self) -> None:
        """Words of the answer, or a tool: the clock stops."""
        if self._since is not None:
            self._spent += time.monotonic() - self._since
            self._since = None

    def next(self) -> None:
        """The next thinking is a phase of its own."""
        self.pause()
        if self.now.strip():
            self.done.append(self.now.strip())
        self.now = ""
        self._tokens += self.tokens or 0
        self.tokens = None

    def record(self) -> dict | None:
        """``metadata.reasoning``, or None when nothing was thought."""
        self.pause()
        return record(self.text, self._spent, self._tokens + (self.tokens or 0))


def delta(sent: str, text: str) -> dict:
    """The fields of a ``stream_chunk`` frame that bring a screen from ``sent`` to ``text``."""
    if text.startswith(sent):
        return {"reasoning": text[len(sent):]}
    return {"reasoning": text, "reasoning_replace": True}


def record(text: str, seconds: float | None = None, tokens: int | None = None) -> dict | None:
    text = (text or "").strip()
    if not text:
        return None
    seconds = round(seconds or 0, 1)
    return {"text": text, **({"seconds": seconds} if seconds else {}),
            **({"tokens": tokens} if tokens else {})}


def of(metadata: dict | None) -> dict | None:
    """The reasoning stored with a message."""
    got = (metadata or {}).get("reasoning")
    return got if isinstance(got, dict) and isinstance(got.get("text"), str) else None


def with_cut(metadata: dict | None, cut: list[str]) -> dict | None:
    """``metadata`` plus what the text rules took out of the reply. Some servers send the
    thinking both in its own field and inside the text: that is one."""
    text = join(cut)
    if not text:
        return metadata
    have = of(metadata) or {}
    if text in have.get("text", ""):
        return metadata
    return {**(metadata or {}),
            "reasoning": {**have, "text": "\n\n".join(filter(None, (have.get("text"), text)))}}


def only(metadata: dict | None) -> bool:
    """A row that is nothing but reasoning: the model never got to an answer. It is a ``sub``
    row, so nothing takes it for a reply."""
    return bool((metadata or {}).get("sub")) and of(metadata) is not None
