"""``GET /api/setup/overview``: what is set up, job by job (top of AI & Connections).

A server-side composition of state that already exists (connections, the picture provider,
the pool picture source, web search, voice, embeddings, agents, lookups): no secrets and no
key hints. ``manage_connections``; the route takes no machine scope, so the auth gate refuses
every API key and only a signed-in person reaches it (``route_policy.py``).

:func:`gather` reads the live state into plain facts (booleans, ids, names, sentences) and
:func:`setup_overview.build` (module ``setup_overview``) composes the document. A key is only ever turned into a boolean
here; nothing that reaches ``build`` can carry one.
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
import os

from fastapi import APIRouter, Depends

from . import config, connections, deepseek_tools, image_jobs, image_providers, policy, secret_store, settings_store
from . import setup_overview as overview
from .contracts.permissions import Permission

log = logging.getLogger(__name__)

router = APIRouter()

_MANAGE = Depends(policy.require_permission(Permission.MANAGE_CONNECTIONS))


def _setting(key: str, default=None):
    try:
        return settings_store.get(key, default)
    except Exception:                       # an unreadable store reads as the default
        return default


def _image_flag_allows() -> bool:
    """main._image_jobs_flag_allows, read from the same boot settings."""
    f = (config.SETTINGS.image_jobs_flag or "").strip().lower()
    return f not in ("0", "false", "no", "off", "")


def _image_facts(conns: list[connections.Connection]) -> dict:
    """The picture provider facts: the same state ``GET /api/llm/image`` reports, plus whether each
    picture service could be used and whose chat key it would borrow. Never a key."""
    cfg = image_providers.load_config()
    presets: dict[str, dict] = {}
    for p in image_providers.DEFAULT_PRESETS:
        probe = cfg if image_providers.provider_id(cfg) == p.id else {"provider": p.id, "api_key_env": p.key_env}
        try:
            res = image_providers.resolve(probe)
        except image_jobs.ImageJobError as e:
            msg = str(e)
            mark = overview.NEEDS_KEY if "API key" in msg else overview.NEEDS_SETUP
            presets[p.id] = {"mark": mark, "reason": msg.split(" (Settings")[0].rstrip(".") + ".",
                             # the stored provider, half set up (a model or an address, no key yet)
                             "touched": image_providers.provider_id(cfg) == p.id}
            continue
        shared = ""
        if res.key_source == "shared":
            shared = next((c.id for c in conns if connections.same_server(c.base_url, res.base_url)), "")
        presets[p.id] = {"mark": overview.READY, "reason": "", "shared_conn": shared, "touched": True}
    status = image_providers.backend.status()
    civitai = bool(os.environ.get("CIVITAI_API_KEY", "").strip())
    if not civitai:
        with contextlib.suppress(Exception):
            civitai = secret_store.exists(image_providers.CIVITAI_KEY_REF)
    return {"provider": image_providers.provider_id(cfg),
            "flag_off": not _image_flag_allows(),
            "image_server": bool(config.SETTINGS.image_jobs_enabled and config.SETTINGS.image_server_url),
            "last_error": status.get("last_error") or "",
            "civitai_key": civitai, "presets": presets}


def _embeddings(conns: list[connections.Connection]) -> list[dict]:
    out = []
    for bot in config.load_bots():
        raw = ((bot.advisor or {}).get("embeddings") if isinstance(bot.advisor, dict) else None) or {}
        if not isinstance(raw, dict) or not raw.get("model") or not (raw.get("base_url") or raw.get("connection")):
            continue
        at = str(raw.get("connection") or "")
        if not at:
            url = str(raw.get("base_url") or "")
            at = next((c.id for c in conns if connections.same_server(c.base_url, url)), "")
        out.append({"base_url_conn": at})
    return out


def _agents() -> list[dict]:
    try:
        from . import agents_service
        return agents_service.get_manager().backend_info()
    except Exception:                       # agents not running: nothing to report
        return []


def _voice() -> dict | None:
    from . import extensions
    rows = [e for e in extensions.registry() if e.id == "voice"]
    ok = next((e for e in rows if e.state == "ok"), None)
    pick = ok or next((e for s in ("failed", "incompatible", "disabled") for e in rows if e.state == s), None)
    return {"state": pick.state} if pick is not None else None


def _pool() -> dict | None:
    """``pool_pictures.sources_for``: the household source, what it resolves to, each source's
    ready/reason (the one rule the pools themselves use)."""
    from . import pool_pictures
    try:
        return pool_pictures.sources_for(None)
    except Exception:                       # unreadable: nothing can fill a set
        log.warning("setup overview: pool sources unreadable", exc_info=True)
        return None


def _search(ds) -> dict:
    """The web search provider registry (``search_providers.overview()``): labels, ``ready()``,
    the last outcome; plus the DeepSeek connection whose column DeepSeek search shares."""
    from .livetools import search_providers
    return {**search_providers.overview(), "deepseek_conn": ds.id if ds is not None else ""}


def gather() -> dict:
    """Every input of :func:`setup_overview.build`, read from the live state (blocking IO)."""
    from . import reactions
    conns = connections.list_all()
    ds = deepseek_tools.connection()
    return {
        "connections": [{
            "id": c.id, "name": c.name, "type": c.type, "capabilities": list(c.capabilities),
            "type_capabilities": list(c.ctype.capabilities), "key_required": c.ctype.key == "required",
            "has_key": bool(connections.credential(c)),
            "last_test": {"ok": bool(c.last_test.get("ok")), "message": str(c.last_test.get("message") or "")}
            if c.last_test else {},
        } for c in conns],
        "default_id": connections.default_id(),
        "image": _image_facts(conns),
        "pool": _pool(),
        "tool_state": reactions.image_cli_state(),
        "search": _search(ds),
        "voice": _voice(),
        "embeddings": _embeddings(conns),
        "agents": _agents(),
        "lookups": bool(_setting("tools.livetools_enabled", True)),
    }


@router.get("/api/setup/overview", dependencies=[_MANAGE])
async def setup_overview():
    facts = await asyncio.to_thread(gather)
    return overview.build(**facts)
