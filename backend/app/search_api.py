"""Web search providers (Settings -> AI & Connections -> Web search).

* ``GET  /api/search/providers``  the chosen provider and, for each one, whether it is ready
                                  (never a key, never a key hint)
* ``POST /api/search/test``       one test search with ``{provider}``; answers ``{ok, message, count}``;
                                  one per provider every 10 s (429 ``search_test_busy``)

Both are ``manage_connections`` and take no machine scope, so the auth gate refuses every API
key and only a signed-in person reaches them (``route_policy.py``).

The test runs one fixed, harmless query against the named provider only (no DuckDuckGo
fallback) and returns how many results came back, never their text: the route cannot be used to
read what a server answers.
"""
from __future__ import annotations

import asyncio
import time

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from . import policy
from .api_common import fail
from .contracts.permissions import Permission
from .livetools import search_providers

router = APIRouter()

_MANAGE = Depends(policy.require_permission(Permission.MANAGE_CONNECTIONS))

TEST_QUERY = "weather today"
TEST_COUNT = 5
#: At most one test per provider in this many seconds (per install, in memory): a test of a keyed
#: provider is a real, possibly billed search, so a double click or a script must not repeat it.
TEST_COOLDOWN_S = 10.0
_clock = time.monotonic
_last_test: dict[str, float] = {}


class SearchTestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: str = Field(min_length=1, max_length=40)


@router.get("/api/search/providers", dependencies=[_MANAGE])
async def search_providers_get():
    return await asyncio.to_thread(search_providers.overview)


@router.post("/api/search/test", dependencies=[_MANAGE])
async def search_test(payload: SearchTestIn):
    prov = search_providers.get(payload.provider)
    if prov is None:
        raise fail(400, "search_provider_unknown", "There is no search provider with that name.")
    ready, reason = await asyncio.to_thread(search_providers.ready, prov.id)
    if not ready:
        raise fail(400, "search_provider_not_ready", f"{prov.label} is not set up: {reason}")
    now = _clock()
    since = _last_test.get(prov.id)
    if since is not None and now - since < TEST_COOLDOWN_S:
        raise fail(429, "search_test_busy",
                   "That provider was tested a moment ago. Wait a few seconds and try again.")
    _last_test[prov.id] = now          # taken before the await: a parallel second call is refused
    try:
        rows = await search_providers.run(prov.id, TEST_QUERY, TEST_COUNT)
    except search_providers.SearchError as exc:
        return {"ok": False, "message": str(exc), "count": 0}
    count = len(rows)
    if not count:
        return {"ok": True, "count": 0,
                "message": f"{prov.label} answered, but found nothing for the test search."}
    return {"ok": True, "count": count,
            "message": f"{prov.label} works: the test search found {count} "
                       f"result{'s' if count != 1 else ''}."}
