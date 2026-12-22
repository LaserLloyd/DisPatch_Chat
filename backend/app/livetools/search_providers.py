"""Web search providers: one is chosen with ``tools.web_search_provider``.

Each provider has an ``id``, a ``label``, a ``kind`` (what it needs: ``none``, ``connection``,
``url`` or ``key``), the address of its own documentation, ``ready() -> (bool, reason)`` and
``async search(query, n, kind) -> rows``. A row is ``{title, href, body, date}``, the shape
``web_search._format`` prints. A failure raises :class:`SearchError`, whose text is a sentence a
person reads and never contains a key.

* ``duckduckgo``  the ``ddgs`` library, no key (the default and the fallback)
* ``deepseek``    DeepSeek's search API with the key of the DeepSeek connection
                  (``deepseek_tools.search``, unchanged)
* ``searxng``     the Owner's own SearXNG server (``tools.search_searxng_url``)
* ``brave``       Brave Search API, key ``tools.search_brave_key``
* ``tavily``      Tavily, key ``tools.search_tavily_key``

Outbound rules (the server builds every request itself; the query is the only value a caller
controls and it goes only into the query parameter or the JSON body):

* SearXNG: the stored address is checked again on every use with the same strict address guard
  the save used (``settings_api.searxng_base``: every resolved address, metadata, link-local,
  unspecified and multicast refused, loopback and home network allowed). Fixed path ``/search``,
  fixed parameters, GET only, no redirects, 10 s, 2 MB, JSON only. Only ``title``, ``url``,
  ``content`` and ``publishedDate`` of each result are read; the raw body is never returned.
* Brave and Tavily: hosts written here, https, the key only in the header the provider
  documents, no redirects, 15 s, 2 MB, one retry after 0.5 s on 408/429/5xx.

``last`` keeps each provider's most recent outcome in memory (``ok``, ``at``, a plain message;
never result text, never a key) for the overview in Settings.
"""

from __future__ import annotations

import asyncio
import datetime as _dt
import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx

from .. import http_body

log = logging.getLogger("local-chat.web-search")

SETTING = "tools.web_search_provider"
SEARXNG_SETTING = "tools.search_searxng_url"
BRAVE_KEY_SETTING = "tools.search_brave_key"
TAVILY_KEY_SETTING = "tools.search_tavily_key"
DEFAULT = "duckduckgo"

BRAVE_WEB_URL = "https://api.search.brave.com/res/v1/web/search"
BRAVE_NEWS_URL = "https://api.search.brave.com/res/v1/news/search"
TAVILY_URL = "https://api.tavily.com/search"

SEARXNG_TIMEOUT_S = 10.0
KEYED_TIMEOUT_S = 15.0
DDGS_TIMEOUT_S = 10
RETRY_DELAY_S = 0.5
MAX_BODY_BYTES = 2_000_000
TITLE_CHARS = 300
SNIPPET_CHARS = 300
DATE_CHARS = 40

#: Test seams: an ``httpx`` transport for SearXNG, Brave and Tavily; the retry sleep.
transport: Any = None
_sleep = asyncio.sleep


class SearchError(Exception):
    """``code``: auth | no_balance | rate_limited | provider_error | unreachable |
    invalid_response | address_refused | json_off | timeout | unavailable.
    ``str(e)`` is the sentence a person reads."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #

def _now() -> str:
    return _dt.datetime.now(_dt.UTC).isoformat(timespec="seconds")


def _setting(key: str, default: Any = "") -> Any:
    from .. import settings_store
    try:
        return settings_store.get(key, default)
    except Exception:  # a settings store that cannot be read means "not set"
        return default


def _secret(key: str) -> str:
    """A ``secret`` setting's value from the secret store (where ``settings_store`` puts it)."""
    from .. import secret_store
    try:
        return (secret_store.get(f"setting.{key}") or "").strip()
    except Exception:
        return ""


def _row(title: Any, url: Any, body: Any, date: Any = None) -> dict | None:
    href = str(url or "").strip()
    if not href.lower().startswith(("http://", "https://")):
        return None
    return {"title": str(title or "")[:TITLE_CHARS], "href": href,
            "body": str(body or "")[:SNIPPET_CHARS],
            "date": str(date)[:DATE_CHARS] if date else ""}


def _rows(items: Any, n: int, title: str, url: str, body: str, date: str | None) -> list[dict]:
    out: list[dict] = []
    for r in items if isinstance(items, list) else []:
        if not isinstance(r, dict):
            continue
        row = _row(r.get(title), r.get(url), r.get(body), r.get(date) if date else None)
        if row is not None:
            out.append(row)
        if len(out) >= n:
            break
    return out


async def _read_capped(r: httpx.Response, label: str) -> bytes:
    raw = bytearray()
    async for chunk in http_body.decoded(r):
        raw += chunk
        if len(raw) > MAX_BODY_BYTES:
            raise SearchError("invalid_response", f"{label} sent an answer too large to use.")
    return bytes(raw)


def _json(raw: bytes, label: str) -> Any:
    try:
        return json.loads(raw)
    except ValueError:
        raise SearchError("invalid_response",
                          f"{label} answered with something that is not JSON.") from None


# --------------------------------------------------------------------------- #
# Providers
# --------------------------------------------------------------------------- #

@dataclass(frozen=True)
class Provider:
    id: str
    label: str
    kind: str                     # none | connection | url | key
    docs: str
    ready: Callable[[], tuple[bool, str]]
    search: Callable[[str, int, str], Awaitable[list[dict]]]


# DuckDuckGo (the ddgs library; moved here from web_search, same behaviour) ----------------

def _ddgs_factory(timeout: int = DDGS_TIMEOUT_S) -> Any:
    from ddgs import DDGS  # imported lazily: it pulls in a lot of dependencies

    return DDGS(timeout=timeout)


def _friendly_error(exc: BaseException) -> str:
    name = type(exc).__name__
    if name == "RatelimitException" or "ratelimit" in str(exc).lower():
        return "Search is rate-limited right now; try again shortly."
    if name == "TimeoutException" or isinstance(exc, TimeoutError):
        return "Search timed out; try again shortly."
    return "Search unavailable; try again shortly."


def _ddg_blocking(query: str, n: int, kind: str = "text") -> list[dict[str, Any]]:
    ddgs = _ddgs_factory(timeout=DDGS_TIMEOUT_S)
    if kind == "news":
        return list(ddgs.news(query, max_results=n) or [])
    return list(ddgs.text(query, max_results=n) or [])


async def _ddg_search(query: str, n: int, kind: str = "text") -> list[dict]:
    try:
        return await asyncio.wait_for(asyncio.to_thread(_ddg_blocking, query, n, kind),
                                      DDGS_TIMEOUT_S + 5)
    except TimeoutError as exc:
        raise SearchError("timeout", _friendly_error(exc)) from None
    except Exception as exc:
        if "no results" in str(exc).lower():
            return []
        raise SearchError("unavailable", _friendly_error(exc)) from None


# DeepSeek (the existing deepseek_tools call, unchanged) ------------------------------------

def _deepseek_target() -> tuple[str, str] | None:
    from .. import connections, deepseek_tools
    try:
        c = deepseek_tools.connection()
        key = connections.credential(c) if c is not None else ""
    except Exception:
        return None
    return (deepseek_tools.origin(c.base_url), key) if c is not None and key else None


def _deepseek_ready() -> tuple[bool, str]:
    if _deepseek_target() is None:
        return False, "No DeepSeek API key is saved. Add it in the DeepSeek box."
    return True, ""


async def _deepseek_search(query: str, n: int, kind: str = "text") -> list[dict]:
    from .. import deepseek_tools
    target = await asyncio.to_thread(_deepseek_target)
    if target is None:
        raise SearchError("no_key", "No DeepSeek API key is saved.")
    try:
        return await deepseek_tools.search(query, n, base=target[0], key=target[1], kind=kind)
    except deepseek_tools.DeepSeekError as exc:
        raise SearchError(exc.code, str(exc)) from None


# SearXNG (the Owner's own server) ----------------------------------------------------------

SEARXNG_JSON_OFF = ("JSON output is switched off on that SearXNG server. Add json under "
                    "search.formats in its settings.yml and restart it.")


def _searxng_ready() -> tuple[bool, str]:
    if not str(_setting(SEARXNG_SETTING, "") or "").strip():
        return False, "No SearXNG address is set."
    return True, ""


_REFUSED = ("The SearXNG address is refused: link-local, cloud metadata and similar addresses "
            "cannot be used. The Owner can change it under AI & Connections, Web search.")


def _searxng_target() -> tuple[httpx.URL, list[str]]:
    """``({base}/search, [checked addresses])`` for the stored address. Run on every use: the
    stored value may have been written around the save check, and names can move.

    The strict guard (``settings_api.searxng_base``) decides; then the name is resolved ONCE more
    here, every address is checked again, and the request is made to those very addresses (the
    HTTP client never resolves the name itself), so a name cannot pass the check with one
    address and be fetched at another. A name that does not resolve is "cannot be reached"."""
    import ipaddress

    from .. import connections, settings_api
    raw = str(_setting(SEARXNG_SETTING, "") or "").strip()
    if not raw:
        raise SearchError("no_address", "No SearXNG address is set.")
    try:
        url = httpx.URL(settings_api.searxng_base(raw).rstrip("/") + "/search")
    except (connections.ConnectionError_, httpx.InvalidURL):
        raise SearchError("address_refused", _REFUSED) from None
    host = url.host
    try:
        addrs = [str(ipaddress.ip_address(host))]
    except ValueError:
        addrs = connections._resolve_all(host, url.port or (443 if url.scheme == "https" else 80))
    if not addrs:
        raise SearchError("unreachable", "The SearXNG server cannot be reached: its name does "
                          "not resolve. Check the address, or whether the server is on.")
    for a in addrs:
        if connections._blocked_ip(ipaddress.ip_address(a)):
            raise SearchError("address_refused", _REFUSED)
    return url, addrs


async def _searxng_send(client: httpx.AsyncClient, url: httpx.URL, ips: list[str],
                        params: dict) -> tuple[int, str, bytes]:
    """GET to a checked address with the real name in ``Host`` and, for https, in SNI (the
    certificate is still verified against that name)."""
    host = url.host
    hh = f"[{host}]" if ":" in host else host
    headers = {"Accept": "application/json", "Host": f"{hh}:{url.port}" if url.port else hh}
    ext = {"sni_hostname": host} if url.scheme == "https" else {}
    last: Exception | None = None
    for ip in ips[:3]:
        req = client.build_request("GET", url.copy_with(host=ip), params=params,
                                   headers=headers, extensions=ext)
        try:
            r = await client.send(req, stream=True)
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            last = exc
            continue
        try:
            ctype = r.headers.get("content-type", "").split(";", 1)[0].strip().lower()
            raw = await _read_capped(r, "The SearXNG server") if r.status_code == 200 else b""
            return r.status_code, ctype, raw
        finally:
            await r.aclose()
    raise last or httpx.ConnectError("no address")


async def _searxng_search(query: str, n: int, kind: str = "text") -> list[dict]:
    label = "The SearXNG server"
    url, ips = await asyncio.to_thread(_searxng_target)
    params = {"q": query, "format": "json"}
    if kind == "news":
        params["categories"] = "news"
    try:
        async with httpx.AsyncClient(transport=transport, timeout=SEARXNG_TIMEOUT_S,
                                     follow_redirects=False) as client:
            status, ctype, raw = await _searxng_send(client, url, ips, params)
    except httpx.TimeoutException:
        raise SearchError("unreachable", "The SearXNG server did not answer in time.") from None
    except httpx.HTTPError as exc:
        raise SearchError("unreachable", f"Could not reach the SearXNG server "
                          f"({type(exc).__name__}). Check its address.") from None
    if 300 <= status < 400:
        raise SearchError("provider_error", "The SearXNG server answered with a redirect, which "
                          "web search does not follow. Check its address.")
    if status == 403:
        raise SearchError("json_off", SEARXNG_JSON_OFF)
    if status == 429:
        raise SearchError("rate_limited", "The SearXNG server is limiting requests from "
                          "this computer (HTTP 429).")
    if status != 200:
        raise SearchError("provider_error", f"The SearXNG server returned HTTP {status}.")
    if ctype != "application/json":
        raise SearchError("invalid_response", "The SearXNG server did not answer with JSON. "
                          "Check that the address is your SearXNG server.")
    data = _json(raw, label)
    items = data.get("results") if isinstance(data, dict) else None
    return _rows(items, n, "title", "url", "content", "publishedDate")


# Brave Search and Tavily (fixed hosts, a key) ------------------------------------------------

def _keyed_error(label: str, status: int) -> SearchError:
    if status == 401:
        return SearchError("auth", f"{label} rejected the API key. Check it and paste it again.")
    if status == 403:
        return SearchError("auth", f"{label} refused this key for that request (HTTP 403).")
    if status in (402, 432, 433):
        return SearchError("no_balance", f"{label} says the plan or its usage limit is used up "
                           f"(HTTP {status}). Check the account on the provider's site.")
    if status == 429:
        return SearchError("rate_limited", f"{label} is rate-limiting this key; try again in a "
                           "minute.")
    if status >= 500:
        return SearchError("provider_error", f"{label} is having trouble (HTTP {status}); try "
                           "again shortly.")
    if 300 <= status < 400:
        return SearchError("provider_error", f"{label} answered with a redirect, which web "
                           "search does not follow.")
    return SearchError("provider_error", f"{label} returned HTTP {status}.")


async def _keyed_request(label: str, method: str, url: str, headers: dict[str, str], *,
                         params: dict | None = None, body: dict | None = None) -> Any:
    """JSON from a fixed provider host. The key is in ``headers`` only; no redirects are
    followed, so it never travels to another host; error text never carries it."""
    for attempt in range(2):
        try:
            async with httpx.AsyncClient(transport=transport, timeout=KEYED_TIMEOUT_S,
                                         follow_redirects=False) as client:
                async with client.stream(method, url, headers=headers, params=params,
                                         json=body) as r:
                    status = r.status_code
                    raw = await _read_capped(r, label) if status == 200 else b""
        except httpx.TimeoutException:
            raise SearchError("unreachable", f"{label} did not answer in time; try again "
                              "shortly.") from None
        except httpx.HTTPError as exc:
            raise SearchError("unreachable", f"Could not reach {label} ({type(exc).__name__}). "
                              "Check this computer's internet connection.") from None
        if (status in (408, 429) or status >= 500) and attempt == 0:
            await _sleep(RETRY_DELAY_S)
            continue
        if status != 200:
            raise _keyed_error(label, status)
        return _json(raw, label)
    raise SearchError("provider_error", f"{label} request failed.")  # pragma: no cover


def _key_ready(setting: str, label: str) -> tuple[bool, str]:
    if not _secret(setting):
        return False, f"No {label} API key is saved."
    return True, ""


async def _brave_search(query: str, n: int, kind: str = "text") -> list[dict]:
    key = await asyncio.to_thread(_secret, BRAVE_KEY_SETTING)
    if not key:
        raise SearchError("no_key", "No Brave Search API key is saved.")
    news = kind == "news"
    params: dict[str, Any] = {"q": query, "count": max(1, min(int(n), 10))}
    if news:
        params["freshness"] = "pw"            # the last 7 days, like the other news searches
    data = await _keyed_request("Brave Search", "GET", BRAVE_NEWS_URL if news else BRAVE_WEB_URL,
                                {"X-Subscription-Token": key, "Accept": "application/json"},
                                params=params)
    if news:
        items = data.get("results") if isinstance(data, dict) else None
    else:
        web = data.get("web") if isinstance(data, dict) else None
        items = web.get("results") if isinstance(web, dict) else None
    return _rows(items, params["count"], "title", "url", "description", "age")


async def _tavily_search(query: str, n: int, kind: str = "text") -> list[dict]:
    key = await asyncio.to_thread(_secret, TAVILY_KEY_SETTING)
    if not key:
        raise SearchError("no_key", "No Tavily API key is saved.")
    body: dict[str, Any] = {"query": query, "max_results": max(1, min(int(n), 10)),
                            "search_depth": "basic", "topic": "general"}
    if kind == "news":
        body["topic"] = "news"
        body["time_range"] = "week"
    data = await _keyed_request("Tavily", "POST", TAVILY_URL,
                                {"Authorization": f"Bearer {key}", "Accept": "application/json"},
                                body=body)
    items = data.get("results") if isinstance(data, dict) else None
    return _rows(items, body["max_results"], "title", "url", "content", "published_date")


# --------------------------------------------------------------------------- #
# Registry
# --------------------------------------------------------------------------- #

PROVIDERS: dict[str, Provider] = {p.id: p for p in (
    Provider("duckduckgo", "DuckDuckGo", "none", "https://pypi.org/project/ddgs/",
             lambda: (True, ""), _ddg_search),
    Provider("deepseek", "DeepSeek", "connection", "https://api-docs.deepseek.com/guides/search",
             _deepseek_ready, _deepseek_search),
    Provider("searxng", "SearXNG", "url", "https://docs.searxng.org/dev/search_api.html",
             _searxng_ready, _searxng_search),
    Provider("brave", "Brave Search", "key",
             "https://api-dashboard.search.brave.com/app/documentation/web-search/get-started",
             lambda: _key_ready(BRAVE_KEY_SETTING, "Brave Search"), _brave_search),
    Provider("tavily", "Tavily", "key",
             "https://docs.tavily.com/documentation/api-reference/endpoint/search",
             lambda: _key_ready(TAVILY_KEY_SETTING, "Tavily"), _tavily_search),
)}

#: provider id -> ``{ok, at, message}`` of its most recent search (this process only).
last: dict[str, dict] = {}


def get(pid: str) -> Provider | None:
    return PROVIDERS.get(str(pid or ""))


def chosen() -> str:
    """The chosen provider id; anything unknown or unreadable is DuckDuckGo."""
    pid = str(_setting(SETTING, DEFAULT) or DEFAULT)
    return pid if pid in PROVIDERS else DEFAULT


def record(pid: str, ok: bool, message: str) -> None:
    last[pid] = {"ok": bool(ok), "at": _now(), "message": str(message)[:300]}


def ready(pid: str) -> tuple[bool, str]:
    p = get(pid)
    if p is None:
        return False, "Unknown search provider."
    try:
        return p.ready()
    except Exception:
        return False, f"{p.label} could not be checked."


def overview() -> dict:
    """``GET /api/search/providers``: never a key, never a key hint, never result text."""
    out = []
    for p in PROVIDERS.values():
        ok, reason = ready(p.id)
        out.append({"id": p.id, "label": p.label, "kind": p.kind, "ready": ok, "reason": reason,
                    "docs": p.docs, "last": last.get(p.id)})
    return {"chosen": chosen(), "providers": out}


async def run(pid: str, query: str, n: int, kind: str = "text") -> list[dict]:
    """One search through ``pid`` (no fallback), its outcome recorded in :data:`last`.
    Raises :class:`SearchError`; an unexpected fault becomes one too (logged by type only)."""
    p = PROVIDERS[pid]
    try:
        rows = await p.search(query, n, kind)
    except SearchError as exc:
        log.info("web search via %s failed: %s", pid, exc.code)
        record(pid, False, str(exc))
        raise
    except Exception as exc:
        log.warning("web search via %s failed unexpectedly: %s", pid, type(exc).__name__)
        err = SearchError("provider_error", f"Search through {p.label} failed unexpectedly.")
        record(pid, False, str(err))
        raise err from None
    record(pid, True, f"{p.label} answered with {len(rows)} result{'s' if len(rows) != 1 else ''}.")
    return rows


def reset_for_tests() -> None:
    last.clear()
