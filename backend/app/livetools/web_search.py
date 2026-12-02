"""``web_search`` tool: one search provider, chosen in Settings, with DuckDuckGo as the fallback.

The provider comes from ``tools.web_search_provider`` (``search_providers``: DuckDuckGo, DeepSeek,
SearXNG, Brave Search, Tavily). A chosen provider that is not set up, or that fails, hands the
search to DuckDuckGo and the result says so; such a fallback result is never cached. Zero rows
from a working provider is "No results found." (no fallback).

Spacing between real DuckDuckGo searches and a small TTL cache keep us under ddgs rate limits.
``_clock`` and ``_sleep`` are module-level so tests can replace them (``search_providers.
_ddgs_factory`` for the ddgs client).
"""

from __future__ import annotations

import asyncio
import time
from collections import OrderedDict
from collections.abc import Callable
from typing import Any

from . import search_providers
from .registry import ToolResult

SNIPPET_CHARS = 200
MAX_QUERY_CHARS = 300
CACHE_TTL_S = 600.0
CACHE_SIZE = 32

_clock = time.monotonic
_sleep = asyncio.sleep

#: Kept so an older host that still assigns it keeps working; no longer read (the provider is
#: chosen by the ``tools.web_search_provider`` setting, see ``search_providers``).
provider: Callable[[], Any] | None = None


def _format(results: list[dict[str, Any]]) -> str:
    lines = []
    for i, item in enumerate(results, 1):
        title = " ".join(str(item.get("title") or "").split())
        url = str(item.get("href") or item.get("url") or "").strip()
        snippet = " ".join(str(item.get("body") or item.get("snippet") or "").split())
        # News results also carry a date and a source; text results do not.
        meta = " · ".join(str(item[k]).strip()[:40] for k in ("date", "source") if item.get(k))
        head = f"{title} ({meta})" if meta else title
        lines.append(f"{i}. {head} — {url} — {snippet[:SNIPPET_CHARS]}")
    return "\n".join(lines)


class WebSearch:
    """Stateful search helper: spacing, cache and error mapping."""

    def __init__(
        self,
        *,
        max_results: int = 5,
        min_interval_s: float = 2.0,
        cache_ttl_s: float = CACHE_TTL_S,
        cache_size: int = CACHE_SIZE,
    ) -> None:
        self.max_results = max_results
        self.min_interval_s = min_interval_s
        self.cache_ttl_s = cache_ttl_s
        self.cache_size = cache_size
        self._cache: OrderedDict[tuple[str, ...], tuple[float, str, int]] = OrderedDict()
        self._next_slot = 0.0

    def _cache_get(self, key: tuple[str, ...]) -> tuple[str, int] | None:
        entry = self._cache.get(key)
        if entry is None:
            return None
        stamp, text, count = entry
        if _clock() - stamp > self.cache_ttl_s:
            del self._cache[key]
            return None
        self._cache.move_to_end(key)
        return text, count

    def _cache_put(self, key: tuple[str, ...], text: str, count: int) -> None:
        self._cache[key] = (_clock(), text, count)
        self._cache.move_to_end(key)
        while len(self._cache) > self.cache_size:
            self._cache.popitem(last=False)

    async def _wait_turn(self) -> None:
        # Reserve the slot synchronously (no await in between) so concurrent calls queue up.
        now = _clock()
        start = max(now, self._next_slot)
        self._next_slot = start + self.min_interval_s
        if start > now:
            await _sleep(start - now)

    async def search(
        self, query: str, max_results: int | None = None, *, kind: str = "text"
    ) -> ToolResult:
        """``kind`` is ``"text"`` (web results) or ``"news"`` (recent articles)."""
        query = " ".join(str(query or "").split())[:MAX_QUERY_CHARS]
        if not query:
            return ToolResult(False, "Search error: query is empty.", "search error")
        n = max(1, min(int(max_results or self.max_results), 10))
        news = kind == "news"
        verb = "News" if news else "Searched"
        key: tuple[str, ...] = (query.casefold(), str(n)) + (("news",) if news else ())

        pid = search_providers.chosen()
        key = (*key, pid)
        cached = self._cache_get(key)
        if cached is not None:
            text, count = cached
            return ToolResult(True, text, f"{verb}: {query} ({count} results, cached)")

        note = why = ""
        if pid != search_providers.DEFAULT:
            prov = search_providers.PROVIDERS[pid]
            ready, reason = await asyncio.to_thread(search_providers.ready, pid)
            if not ready:
                why = "not set up"
                note = (f"({prov.label} is not set up: {reason} "
                        "These results are from DuckDuckGo.)\n")
            else:
                try:
                    found = await search_providers.run(pid, query, n, kind)
                except search_providers.SearchError as exc:
                    why = "failed"
                    note = f"({prov.label} search failed: {exc} These results are from DuckDuckGo.)\n"
                else:
                    if not found:
                        return ToolResult(True, "No results found.",
                                          f"{verb} ({prov.label}): {query} (0 results)")
                    text = _format(found)
                    self._cache_put(key, text, len(found))
                    return ToolResult(True, text,
                                      f"{verb} ({prov.label}): {query} ({len(found)} results)")
            fallback = f", {prov.label} {why}"
        else:
            fallback = ""

        await self._wait_turn()
        try:
            results = await search_providers.run(search_providers.DEFAULT, query, n, kind)
        except search_providers.SearchError as exc:
            return ToolResult(False, note + str(exc),
                              "search timed out" if exc.code == "timeout" else "search failed")
        if not results:
            return ToolResult(True, note + "No results found.", f"{verb}: {query} (0 results)")
        text = _format(results)
        if note:  # a fallback is not cached: the next call tries the chosen provider again
            return ToolResult(True, note + text, f"{verb}: {query} ({len(results)} results{fallback})")
        self._cache_put(key, text, len(results))
        return ToolResult(True, text, f"{verb}: {query} ({len(results)} results)")
