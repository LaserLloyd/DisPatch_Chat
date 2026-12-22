"""DeepSeek with one key: chat for direct-API bots, web search for every bot that lists it.

A fresh install pastes ONE DeepSeek API key (Settings -> AI & Connections -> DeepSeek) and picks
what it is for:

* **chat** - Atlas (the household's direct-API bot) answers through DeepSeek; any other
  character can pick the same connection in Characters.
* **web search** - the built-in ``web_search`` and ``news_search`` lookups ask DeepSeek's search
  API instead of DuckDuckGo, for every bot that lists them, whatever model the bot chats with
  (DeepSeek is one of the providers in ``livetools/search_providers.py``).
* **a mix** - either one alone: DeepSeek search while chat runs on another provider, or DeepSeek
  chat while search stays on DuckDuckGo.

The key lives exactly where every other API key lives: on a household Connection of type
``deepseek`` (the secret store, never ``config.yaml``, never returned by a route and never
logged). Search borrows that connection's key and sends it only to that connection's own host.

DeepSeek endpoints used (the same calls the OpenClaw ``brave-search-plus`` plugin makes):

* ``POST {origin}/v1/tools/search`` ``{query, count, need_content}`` -> ``{results: [{title, url,
  snippet, summary, date}]}``. Queries are capped at 128 characters (DeepSeek refuses longer).
* ``GET {origin}/user/balance`` -> ``{is_available, balance_infos: [...]}``: the free key check
  behind **Test** (it also tells an empty account from a bad key).

Errors are sentences: a rejected key, an account with no balance (HTTP 402), a rate limit, a
DeepSeek outage. One retry after 0.5 s on 408/429/5xx, never on other 4xx.
"""

from __future__ import annotations

import asyncio
import datetime as _dt
import json
import logging
from typing import Any

import httpx

from . import connections, http_body, settings_store

log = logging.getLogger("local-chat.deepseek")

TYPE = "deepseek"
CONN_ID = "deepseek"
CHAT_MODEL = "deepseek-flash"
SETTING = "tools.web_search_provider"
SEARCH_PATH = "/v1/tools/search"
BALANCE_PATH = "/user/balance"
MAX_QUERY_CHARS = 128
TIMEOUT_S = 15.0
RETRY_DELAY_S = 0.5
MAX_BODY_BYTES = 2_000_000
SNIPPET_CHARS = 300
NEWS_DAYS = 7

#: Test seam (an ``httpx`` transport).
transport: Any = None
_sleep = asyncio.sleep


class DeepSeekError(Exception):
    """``code``: auth | no_balance | rate_limited | provider_error | unreachable | invalid_response
    | no_key. ``str(e)`` is the sentence a person reads."""

    def __init__(self, code: str, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


def origin(base_url: str) -> str:
    """``https://api.deepseek.com/v1`` -> ``https://api.deepseek.com`` (the tools and balance
    routes sit beside ``/v1``, not under it)."""
    url = (base_url or connections.TYPES[TYPE].base_url).strip().rstrip("/")
    return url[:-3] if url.endswith("/v1") else url


# --------------------------------------------------------------------------- #
# The connection that holds the key
# --------------------------------------------------------------------------- #

def connection(*, with_key: bool = True) -> connections.Connection | None:
    """The household DeepSeek connection: the one named ``deepseek`` first, else the first of
    that type (with a usable key, unless ``with_key=False``)."""
    # Only a connection at DeepSeek's own address: the key checked against api.deepseek.com must
    # never be sent to a host somebody typed into a connection's address.
    home = connections.TYPES[TYPE].base_url
    cands = [c for c in connections.list_all()
             if c.type == TYPE and connections.same_server(c.base_url, home)]
    cands.sort(key=lambda c: (c.id != CONN_ID, c.created))
    if with_key:
        cands = [c for c in cands if connections.credential(c)]
    return cands[0] if cands else None


def key_hint(key: str) -> str:
    """The last four characters, only for a key long enough that they give nothing away."""
    key = (key or "").strip()
    return key[-4:] if len(key) >= 12 else ""


def search_enabled() -> bool:
    try:
        return str(settings_store.get(SETTING, "duckduckgo") or "") == "deepseek"
    except Exception:  # a settings store that cannot be read means "not switched on"
        return False


def search_target() -> tuple[str, str] | None:
    """``(origin, key)`` when web search should go to DeepSeek, else None (DuckDuckGo)."""
    if not search_enabled():
        return None
    c = connection()
    if c is None:
        return None
    key = connections.credential(c)
    return (origin(c.base_url), key) if key else None


# --------------------------------------------------------------------------- #
# HTTP
# --------------------------------------------------------------------------- #

def _http_error(status: int, detail: str = "") -> DeepSeekError:
    if status == 401:
        return DeepSeekError("auth", "DeepSeek rejected the API key. Check it at "
                             "platform.deepseek.com/api_keys and paste it again.", status)
    if status == 402:
        return DeepSeekError("no_balance", "The DeepSeek account has no balance left (HTTP 402). "
                             "Top it up at platform.deepseek.com, then try again.", status)
    if status == 403:
        return DeepSeekError("auth", "DeepSeek refused this key for that request (HTTP 403).", status)
    if status == 429:
        return DeepSeekError("rate_limited", "DeepSeek is rate-limiting this key; try again in a "
                             "minute.", status)
    if status >= 500:
        return DeepSeekError("provider_error", f"DeepSeek is having trouble (HTTP {status}); try "
                             "again shortly.", status)
    tail = f": {detail}" if detail else ""
    return DeepSeekError("provider_error", f"DeepSeek returned HTTP {status}{tail}", status)


def _detail(raw: bytes) -> str:
    try:
        body = json.loads(raw)
        msg = (body.get("error") or {}).get("message") if isinstance(body, dict) else None
        if isinstance(msg, str):
            return " ".join(msg.split())[:200]
    except (ValueError, AttributeError, TypeError):
        pass
    return ""


async def _request(method: str, url: str, key: str, body: dict | None = None) -> Any:
    """JSON from DeepSeek, or :class:`DeepSeekError`. The key goes in the Authorization
    header only; redirects are not followed (a key never travels to another host)."""
    if not key:
        raise DeepSeekError("no_key", "No DeepSeek API key is set.")
    headers = {"Authorization": f"Bearer {key}", "Accept": "application/json"}
    for attempt in range(2):
        try:
            async with httpx.AsyncClient(transport=transport, timeout=TIMEOUT_S,
                                         follow_redirects=False) as client:
                async with client.stream(method, url, headers=headers, json=body) as r:
                    raw = bytearray()
                    async for chunk in http_body.decoded(r):
                        raw += chunk
                        if len(raw) > MAX_BODY_BYTES:
                            raise DeepSeekError("invalid_response",
                                                "DeepSeek sent an answer too large to use.")
        except httpx.TimeoutException as e:
            raise DeepSeekError("unreachable", "DeepSeek did not answer in time; try again "
                                "shortly.") from e
        except httpx.HTTPError as e:
            raise DeepSeekError("unreachable", f"Could not reach DeepSeek ({type(e).__name__}). "
                                "Check this computer's internet connection.") from e
        if r.status_code in (408, 429) or r.status_code >= 500:
            if attempt == 0:
                await _sleep(RETRY_DELAY_S)
                continue
        if r.status_code >= 400:
            raise _http_error(r.status_code, _detail(bytes(raw)))
        try:
            return json.loads(bytes(raw))
        except ValueError as e:
            raise DeepSeekError("invalid_response", "DeepSeek answered with something that is "
                                "not JSON.") from e
    raise DeepSeekError("provider_error", "DeepSeek request failed.")  # pragma: no cover


async def check_key(key: str, base_url: str = "") -> dict:
    """The free key check behind Test: ``{ok, problem, message, balance}``. ``ok`` is True for
    a key DeepSeek accepts; an account with nothing to spend is ``ok: False`` with
    ``problem: no_balance`` (chat and search would both fail with HTTP 402)."""
    try:
        data = await _request("GET", origin(base_url) + BALANCE_PATH, (key or "").strip())
    except DeepSeekError as e:
        return {"ok": False, "problem": e.code, "message": str(e), "balance": ""}
    infos = data.get("balance_infos") if isinstance(data, dict) else None
    parts = []
    for b in infos if isinstance(infos, list) else []:
        if isinstance(b, dict) and b.get("total_balance") is not None:
            parts.append(f"{str(b.get('total_balance'))[:20]} {str(b.get('currency') or '')[:8]}".strip())
    balance = ", ".join(parts)
    if isinstance(data, dict) and data.get("is_available") is False:
        return {"ok": False, "problem": "no_balance", "balance": balance,
                "message": "DeepSeek accepted the key, but the account has no balance to spend. "
                           "Top it up at platform.deepseek.com; chat and search fail until then."}
    msg = "DeepSeek accepted the key." + (f" Balance: {balance}." if balance else "")
    return {"ok": True, "problem": None, "message": msg, "balance": balance}


def _clip_query(query: str, suffix: str = "") -> str:
    """Fit DeepSeek's 128-character limit, cutting the person's words rather than an operator."""
    room = MAX_QUERY_CHARS - (len(suffix) + 1 if suffix else 0)
    q = query[:max(room, 1)].strip()
    return f"{q} {suffix}".strip() if suffix else q


async def search(query: str, n: int, *, base: str, key: str, kind: str = "text") -> list[dict]:
    """Results as ``[{title, url, snippet, date}]`` (the shape ``web_search._format`` prints).
    ``kind="news"`` limits the search to the last week (DeepSeek's ``after:`` operator)."""
    suffix = ""
    if kind == "news":
        since = (_dt.datetime.now().astimezone().date() - _dt.timedelta(days=NEWS_DAYS)).isoformat()
        suffix = f"after:{since}"
    body = {"query": _clip_query(" ".join(str(query or "").split()), suffix),
            "count": max(1, min(int(n), 10)), "need_content": False}
    data = await _request("POST", origin(base) + SEARCH_PATH, key, body)
    raw = data.get("results") if isinstance(data, dict) else None
    out: list[dict] = []
    for r in raw if isinstance(raw, list) else []:
        if not isinstance(r, dict):
            continue
        url = str(r.get("url") or "").strip()
        if not url.startswith(("http://", "https://")):
            continue
        out.append({"title": str(r.get("title") or "")[:300], "href": url,
                    "body": str(r.get("snippet") or r.get("summary") or "")[:SNIPPET_CHARS],
                    "date": str(r.get("date") or "")[:40] if r.get("date") else ""})
    return out[:body["count"]]


# --------------------------------------------------------------------------- #
# Settings -> AI & Connections -> DeepSeek
# --------------------------------------------------------------------------- #

def state(chat_bot: Any = None) -> dict:
    """What the DeepSeek box shows. Never the key: ``has_key`` and its last four characters."""
    c = connection(with_key=False)
    key = connections.credential(c) if c is not None else ""
    using = ""
    if chat_bot is not None and c is not None:
        provs = ((getattr(chat_bot, "advisor", None) or {}).get("providers") or [])
        first = provs[0] if provs and isinstance(provs[0], dict) else {}
        if first.get("connection") == c.id:
            using = str(first.get("model") or c.default_model or "")
    return {
        "connection": c.id if c is not None else None,
        "has_key": bool(key),
        # An environment-held key is a server secret: not even its last four characters.
        "key_hint": key_hint(key) if c is not None and c.credential_kind() == "secret" else "",
        "key_source": c.credential_kind() if c is not None else "none",
        "chat": bool(using),
        "chat_bot": getattr(chat_bot, "name", "") if chat_bot is not None else "",
        "chat_model": using or (c.default_model if c is not None and c.default_model else CHAT_MODEL),
        "search": search_enabled(),
        "search_ready": search_enabled() and bool(key),
        "docs": connections.TYPES[TYPE].docs,
    }


def store_key(key: str) -> connections.Connection:
    """Put ``key`` on the household DeepSeek connection (created when there is none)."""
    c = connection(with_key=False)
    if c is None:
        return connections.create(type=TYPE, name="DeepSeek", api_key=key, default_model=CHAT_MODEL,
                                  conn_id=CONN_ID if connections.get(CONN_ID) is None else "")
    return connections.update(c.id, {"api_key": key})


def set_search(on: bool, actor: str = "") -> None:
    """The DeepSeek box's search tick. Off only undoes DeepSeek: a search provider chosen in
    the Web search section (SearXNG, Brave Search, Tavily) is left alone."""
    if on:
        settings_store.set_many({SETTING: "deepseek"}, actor=actor)
    elif search_enabled():
        settings_store.set_many({SETTING: "duckduckgo"}, actor=actor)
