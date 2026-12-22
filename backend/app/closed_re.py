"""Patterns with an opening and an end, over text anybody may have written.

A search from an opening whose end never comes reads all the text after it. A text of nothing but
such openings therefore costs the square of its length: seconds on the event loop, for everybody.
Where no end follows there can be no match, so :class:`ClosedPattern` does not look there."""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator


class ClosedPattern:
    """``pattern`` searched only as far as the last place where ``end`` (what every match of it
    finishes with) is found. The matches are the same."""

    def __init__(self, pattern: re.Pattern, end: str) -> None:
        self.pattern = pattern
        self._end = re.compile(end, pattern.flags)

    def _stop(self, text: str) -> int:
        last = 0
        for m in self._end.finditer(text):
            last = m.end()
        return last

    def finditer(self, text: str) -> Iterator[re.Match]:
        return self.pattern.finditer(text, 0, self._stop(text))

    def findall(self, text: str) -> list:
        return self.pattern.findall(text, 0, self._stop(text))

    def search(self, text: str) -> re.Match | None:
        return self.pattern.search(text, 0, self._stop(text))

    def sub(self, repl: str | Callable[[re.Match], str], text: str) -> str:
        stop = self._stop(text)
        return self.pattern.sub(repl, text[:stop]) + text[stop:] if stop else text
