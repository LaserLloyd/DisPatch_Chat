"""What is set up, job by job: the document behind ``GET /api/setup/overview``.

:func:`build` is a pure function. It takes plain facts that already exist elsewhere
(connections, the picture provider, the pool picture source, web search, the voice add-on,
knowledge search, agent programs, built-in lookups) and composes one document:

    {"services": [{id, kind, name, status, target, untouched?}],
     "jobs": [{id, chosen, state, reason, reason_code, change, cells: {service_id: mark}}]}

Marks: ``chosen`` (does the job now), ``ready`` (could, not chosen), ``needs_key``,
``needs_setup``, ``problem``. Job states: ``working``, ``unchecked``, ``problem``, ``off``;
``reason`` is one plain English sentence for ``problem`` and ``off`` ("" otherwise) and
``reason_code`` names it (``cxnx.reason_<code>`` in the locales) when this module wrote it; a
sentence that comes from elsewhere (a connection's test, a provider, the pool) has code "".
A service with ``untouched: true`` has nothing set up at all (no key, no address, never named):
the page folds those into one "more can be added" mark. A chooser option the household cannot
pick yet carries ``disabled: true`` and ``why`` (``needs_key`` / ``needs_setup``); its label
stays the plain name.

Web search readiness, labels and outcomes come from ``livetools.search_providers``; the pool
picture source and each source's readiness from ``pool_pictures`` (read by ``gather``).

Nothing that goes in may be a secret: callers pass facts (``has_key``, ``ready``), never a
key, a key hint or a file path, so nothing that comes out can be one either.
:func:`gather` (in ``setup_overview_api.py``) reads the live state into these inputs.
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

CHOSEN, READY, NEEDS_KEY, NEEDS_SETUP, PROBLEM = "chosen", "ready", "needs_key", "needs_setup", "problem"
WORKING, UNCHECKED, OFF = "working", "unchecked", "off"

#: The picture services a household can choose for pictures in chat (image_providers.DEFAULT_PRESETS).
PICTURE_PRESETS = ("minimax", "openai", "xai", "custom")
PRESET_LABELS = {"minimax": "MiniMax", "openai": "OpenAI", "xai": "xAI Grok",
                 "custom": "Custom picture service", "civitai": "Civitai"}

TARGETS = {"connection": "connections#list", "image": "connections#images", "search": "connections#search",
           "voice": "voice", "agent": "connections#agents", "builtin": "plugins#lookups"}



def _clip(text: Any, n: int = 240) -> str:
    s = " ".join(str(text or "").split())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


# --------------------------------------------------------------------------- #
# The document
# --------------------------------------------------------------------------- #

class _Doc:
    def __init__(self) -> None:
        self.services: dict[str, dict] = {}

    def service(self, sid: str, kind: str, name: str, status: str, untouched: bool = False) -> str:
        if sid not in self.services:
            self.services[sid] = {"id": sid, "kind": kind, "name": name, "status": status,
                                  "target": TARGETS[kind]}
            if untouched:
                self.services[sid]["untouched"] = True
        return sid


def _conn_status(c: Mapping) -> str:
    if c.get("key_required") and not c.get("has_key"):
        return NEEDS_KEY
    t = c.get("last_test") or {}
    if not t:
        return UNCHECKED
    return WORKING if t.get("ok") else PROBLEM


def _job(jid: str, chosen: str | None, state: str, reason: str, change: dict, cells: dict,
         code: str = "") -> dict:
    shown = state in (PROBLEM, OFF) and bool(reason)
    return {"id": jid, "chosen": chosen, "state": state, "reason": reason if shown else "",
            "reason_code": code if shown else "", "change": change, "cells": cells}


def _link(target: str) -> dict:
    return {"kind": "link", "target": target}


def _setting(key: str, options: Iterable[dict]) -> dict:
    return {"kind": "setting", "key": key, "options": list(options)}


def _option(value: str, label: str, mark: str = READY, current: bool = False) -> dict:
    o: dict[str, Any] = {"value": value, "label": label}
    if mark != READY and not current:
        o["disabled"] = True
        o["why"] = NEEDS_KEY if mark == NEEDS_KEY else NEEDS_SETUP
    return o


def build(*, connections: list[Mapping], default_id: str = "", image: Mapping | None = None,
          pool: Mapping | None = None, tool_state: str = "unset", search: Mapping | None = None,
          voice: Mapping | None = None, embeddings: list[Mapping] | None = None,
          agents: list[Mapping] | None = None, lookups: bool = True) -> dict:
    """Compose the overview document from plain facts (see the module docstring).

    ``connections``: ``[{id, name, type, capabilities, type_capabilities, key_required, has_key,
    last_test: {ok, message}}]`` in display order.
    ``image``: ``{provider, flag_off, image_server, last_error, civitai_key,
    presets: {id: {mark, reason, shared_conn, touched}}}`` where ``mark`` is ``ready`` / ``needs_key`` /
    ``needs_setup``, ``shared_conn`` names the chat connection whose key a preset borrows and
    ``touched`` says something of it is set up (it is the stored provider, or it is ready).
    ``pool``: ``pool_pictures.sources_for`` (``{household, resolved, sources: [{id, label, ready,
    reason}]}``); None = nothing can fill a set.
    ``tool_state``: ``reactions.image_cli_state()`` (``ok`` / ``unset`` / ``missing``).
    ``search``: ``search_providers.overview()`` (``{chosen, providers: [{id, label, kind, ready,
    reason, last}]}``) plus ``deepseek_conn`` (the DeepSeek connection's id, or "").
    ``voice``: the voice add-on's extension row (``{state}``) or None when it is absent.
    ``embeddings``: ``[{base_url_conn}]``, one per bot whose knowledge search is configured
    (``base_url_conn`` = the connection at that address, or "").
    ``agents``: ``agents_service.backend_info()`` rows.
    """
    doc = _Doc()
    image, search = dict(image or {}), dict(search or {})
    conns = [dict(c) for c in connections or []]
    for c in conns:
        doc.service(f"conn:{c['id']}", "connection", str(c.get("name") or c["id"]), _conn_status(c))
    conn_ids = {c["id"] for c in conns}
    jobs = [
        _chat_job(conns, default_id if default_id in conn_ids else ""),
        _pictures_job(doc, image, conn_ids),
        _pool_job(doc, image, conn_ids, dict(pool or {}), tool_state),
        _search_job(doc, search, conn_ids, lookups),
        _voice_job(doc, voice),
        _knowledge_job(conns, embeddings or []),
        _agents_job(doc, agents or []),
        _lookups_job(doc, lookups),
    ]
    return {"services": list(doc.services.values()), "jobs": jobs}


def _chat_job(conns: list[dict], default_id: str) -> dict:
    chat = [c for c in conns if "chat" in (c.get("capabilities") or [])]
    cells: dict[str, str] = {}
    for c in chat:
        cells[f"conn:{c['id']}"] = NEEDS_KEY if _conn_status(c) == NEEDS_KEY else READY
    options = [{"value": "", "label": "None"}] + [
        _option(c["id"], str(c.get("name") or c["id"]), cells[f"conn:{c['id']}"], c["id"] == default_id)
        for c in chat]
    change = _setting("connections.default", options)
    if not default_id:
        if chat:
            return _job("chat", None, OFF, "No chat service is chosen.", change, cells, "no_chat_chosen")
        return _job("chat", None, OFF, "No chat service is set up yet.", change, cells, "no_chat_service")
    sid = f"conn:{default_id}"
    c = next((x for x in conns if x["id"] == default_id), {})
    status = _conn_status(c)
    if sid not in cells:                # the default cannot chat (its capability was removed)
        return _job("chat", sid, PROBLEM, "The chosen service is not set up for chat.", change,
                    {**cells, sid: PROBLEM}, "chat_not_capable")
    if status == WORKING:
        return _job("chat", sid, WORKING, "", change, {**cells, sid: CHOSEN})
    if status == UNCHECKED:
        return _job("chat", sid, UNCHECKED, "", change, {**cells, sid: CHOSEN})
    if status == NEEDS_KEY:
        return _job("chat", sid, PROBLEM, "It needs a key.", change, {**cells, sid: PROBLEM}, "chat_needs_key")
    message = _clip((c.get("last_test") or {}).get("message"))
    if message:                         # the connection's own test message: shown as it is
        return _job("chat", sid, PROBLEM, message, change, {**cells, sid: PROBLEM})
    return _job("chat", sid, PROBLEM, "Its last test failed.", change, {**cells, sid: PROBLEM},
                "default_test_failed")


def _preset_mark(image: dict, pid: str) -> str:
    """A picture service's mark; with no facts, a custom host needs its address and the rest a key."""
    p = (image.get("presets") or {}).get(pid) or {}
    return p.get("mark") or (NEEDS_SETUP if pid == "custom" else NEEDS_KEY)


def _preset_sid(doc: _Doc, image: dict, pid: str, conn_ids: set[str]) -> str:
    p = (image.get("presets") or {}).get(pid) or {}
    shared = str(p.get("shared_conn") or "")
    if shared and shared in conn_ids:
        return f"conn:{shared}"
    mark = _preset_mark(image, pid)
    return doc.service(f"image:{pid}", "image", PRESET_LABELS.get(pid, pid), mark,
                       untouched=mark != READY and not p.get("touched"))


def _picture_cells(doc: _Doc, image: dict, conn_ids: set[str]) -> dict[str, str]:
    cells: dict[str, str] = {}
    if image.get("image_server"):
        cells[doc.service("image:server", "image", "Image server", READY)] = READY
    for pid in PICTURE_PRESETS:
        cells[_preset_sid(doc, image, pid, conn_ids)] = _preset_mark(image, pid)
    if image.get("civitai_key"):
        # Image Studio only: listed so the household sees it, never a cell (it cannot do these jobs).
        doc.service("image:civitai", "image", PRESET_LABELS["civitai"], "studio_only")
    return cells


def _pictures_job(doc: _Doc, image: dict, conn_ids: set[str]) -> dict:
    cells = _picture_cells(doc, image, conn_ids)
    change = _link("connections#images")
    pid = str(image.get("provider") or "")
    if image.get("flag_off"):
        return _job("pictures", None, OFF, "Picture making is switched off for this install.", change, cells,
                    "pictures_flag_off")
    if pid in PICTURE_PRESETS:
        sid = _preset_sid(doc, image, pid, conn_ids)
        p = (image.get("presets") or {}).get(pid) or {}
        mark = _preset_mark(image, pid)
        if mark != READY:
            code = "picture_key_missing" if mark == NEEDS_KEY else "picture_needs_setup"
            reason = "It needs an API key." if mark == NEEDS_KEY else "It is not set up yet."
            return _job("pictures", sid, PROBLEM, _clip(p.get("reason")) or reason,
                        change, {**cells, sid: PROBLEM}, code)
        if image.get("last_error"):
            return _job("pictures", sid, PROBLEM, _clip(image["last_error"]), change, {**cells, sid: PROBLEM})
        return _job("pictures", sid, WORKING, "", change, {**cells, sid: CHOSEN})
    if pid == "none":
        return _job("pictures", None, OFF, "Pictures in chat are switched off.", change, cells, "pictures_off")
    if image.get("image_server"):
        return _job("pictures", "image:server", WORKING, "", change, {**cells, "image:server": CHOSEN})
    return _job("pictures", None, OFF, "No picture service is set up yet.", change, cells, "no_picture_service")


def _pool_job(doc: _Doc, image: dict, conn_ids: set[str], pool: dict, tool_state: str) -> dict:
    """Reaction and avatar pictures: the household source and what it resolves to, both from
    ``pool_pictures`` (``sources_for``); the cells reuse the picture services' columns."""
    tool_mark = {"ok": READY, "missing": PROBLEM}.get(tool_state, NEEDS_SETUP)
    cells = {doc.service("image:tool", "image", "Picture tool", tool_mark,
                         untouched=tool_state not in ("ok", "missing")): tool_mark,
             **_picture_cells(doc, image, conn_ids)}
    sources = {str(r.get("id")): dict(r) for r in pool.get("sources") or []}

    def mark_of(sid: str) -> str:
        row = sources.get(sid) or {}
        if row.get("ready"):
            return READY
        if sid == "tool":
            return tool_mark
        if sid in PICTURE_PRESETS:
            return _preset_mark(image, sid)
        return NEEDS_SETUP

    household = str(pool.get("household") or "auto")
    options = [_option(sid, str(row.get("label") or sid), READY if sid == "auto" else mark_of(sid),
                       sid == household) for sid, row in sources.items()]
    change = _setting("connections.image_pool_source", options)
    resolved = str(pool.get("resolved") or "")
    if not resolved:
        return _job("pool_pictures", None, OFF, "Choose a picture service to fill reaction and avatar pictures.",
                    change, cells, "no_pool_source")
    sid = ("image:tool" if resolved == "tool" else "image:server" if resolved == "server"
           else _preset_sid(doc, image, resolved, conn_ids) if resolved in PICTURE_PRESETS else "")
    if not sid:
        return _job("pool_pictures", None, PROBLEM, "The chosen picture source is not known.", change, cells,
                    "pool_source_unknown")
    if sid == "image:server":
        doc.service("image:server", "image", "Image server", mark_of("server"))
    row = sources.get(resolved) or {}
    if not row.get("ready"):            # pool_pictures' own sentence
        reason = _clip(row.get("reason")) or "It is not set up yet."
        return _job("pool_pictures", sid, PROBLEM, reason, change, {**cells, sid: PROBLEM},
                    "" if row.get("reason") else "pool_not_ready")
    return _job("pool_pictures", sid, WORKING, "", change, {**cells, sid: CHOSEN})


def _search_mark(p: Mapping) -> str:
    if p.get("ready"):
        return READY
    return NEEDS_SETUP if p.get("kind") == "url" else NEEDS_KEY


def _search_job(doc: _Doc, search: dict, conn_ids: set[str], lookups: bool) -> dict:
    """Web search, from the provider registry (``search_providers.overview()``): its labels, each
    provider's ``ready()`` and the outcome of its last search in this process."""
    chosen = str(search.get("chosen") or "duckduckgo")
    ds_conn = str(search.get("deepseek_conn") or "")
    providers = [dict(p) for p in search.get("providers") or []]
    cells: dict[str, str] = {}
    sids: dict[str, str] = {}
    for p in providers:
        pid, mark = str(p.get("id")), _search_mark(p)
        sid = (f"conn:{ds_conn}" if pid == "deepseek" and ds_conn in conn_ids
               else doc.service(f"search:{pid}", "search", str(p.get("label") or pid), mark,
                                untouched=mark != READY and not p.get("last")))
        sids[pid] = sid
        cells[sid] = mark
    options = [_option(str(p.get("id")), str(p.get("label") or p.get("id")), _search_mark(p),
                       p.get("id") == chosen) for p in providers]
    change = _setting("tools.web_search_provider", options)
    if chosen not in sids:
        return _job("web_search", None, PROBLEM, "The chosen search engine is not known, so searches use DuckDuckGo.",
                    change, cells, "search_unknown")
    sid = sids[chosen]
    if not lookups:
        return _job("web_search", sid, OFF, "Built-in lookups are switched off, so bots cannot search the web.",
                    change, cells, "search_lookups_off")
    p = next(x for x in providers if x.get("id") == chosen)
    if not p.get("ready"):              # the registry's reason, then the fallback
        return _job("web_search", sid, PROBLEM,
                    f"{_clip(p.get('reason')) or 'It is not set up yet.'} Until then searches use DuckDuckGo.",
                    change, {**cells, sid: PROBLEM}, "search_not_ready")
    last = p.get("last") or {}
    if last and last.get("ok") is False:   # the provider's own message
        return _job("web_search", sid, PROBLEM, _clip(last.get("message")) or "Its last search failed.",
                    change, {**cells, sid: PROBLEM}, "" if last.get("message") else "search_last_failed")
    return _job("web_search", sid, WORKING, "", change, {**cells, sid: CHOSEN})


def _voice_job(doc: _Doc, voice: Mapping | None) -> dict:
    state = str((voice or {}).get("state") or "absent")
    change = _link("voice")
    if state == "ok":
        sid = doc.service("voice:addon", "voice", "Voice add-on", WORKING)
        return _job("voice", sid, WORKING, "", change, {sid: CHOSEN})
    if state in ("failed", "incompatible"):
        sid = doc.service("voice:addon", "voice", "Voice add-on", PROBLEM)
        if state == "incompatible":
            return _job("voice", sid, PROBLEM, "The voice add-on does not fit this version of DisPatch.", change,
                        {sid: PROBLEM}, "voice_incompatible")
        return _job("voice", sid, PROBLEM, "The voice add-on did not start.", change, {sid: PROBLEM}, "voice_failed")
    sid = doc.service("voice:addon", "voice", "Voice add-on", NEEDS_SETUP)
    if state == "disabled":
        return _job("voice", None, OFF, "The voice add-on is switched off.", change, {sid: NEEDS_SETUP}, "voice_disabled")
    return _job("voice", None, OFF, "The voice add-on is not installed.", change, {sid: NEEDS_SETUP},
                "voice_not_installed")


def _knowledge_job(conns: list[dict], embeddings: list[Mapping]) -> dict:
    cells = {f"conn:{c['id']}": READY for c in conns if "embeddings" in (c.get("type_capabilities") or [])}
    change = _link("connections#quick-setup")
    if not embeddings:
        return _job("knowledge", None, OFF, "No bot uses knowledge search yet.", change, cells, "no_knowledge")
    ids = {c["id"] for c in conns}
    at = next((str(e.get("base_url_conn") or "") for e in embeddings if str(e.get("base_url_conn") or "") in ids), "")
    if not at:
        return _job("knowledge", None, UNCHECKED, "", change, cells)
    sid = f"conn:{at}"
    return _job("knowledge", sid, UNCHECKED, "", change, {**cells, sid: CHOSEN})


def _agents_job(doc: _Doc, agents: list[Mapping]) -> dict:
    cells: dict[str, str] = {}
    chosen = None
    for a in agents:
        name = str(a.get("name") or "")
        if not name:
            continue
        problem = a.get("problem") or {}
        if a.get("available"):
            mark = CHOSEN
        elif a.get("needs_api_key") or problem.get("code") == "auth_failed":
            mark = NEEDS_KEY
        else:
            mark = NEEDS_SETUP
        # an agent program that is not installed and was never tried folds into "N more"
        sid = doc.service(f"agent:{name}", "agent", str(a.get("label") or name),
                          WORKING if mark == CHOSEN else mark,
                          untouched=mark != CHOSEN and problem.get("code") != "auth_failed")
        cells[sid] = mark
        if mark == CHOSEN and chosen is None:
            chosen = sid
    change = _link("connections#agents")
    if chosen is None:
        return _job("agents", None, OFF, "No agent program is set up.", change, cells, "no_agents")
    return _job("agents", chosen, WORKING, "", change, cells)


def _lookups_job(doc: _Doc, on: bool) -> dict:
    sid = doc.service("builtin:lookups", "builtin", "Built in", WORKING if on else NEEDS_SETUP)
    change = _link("plugins#lookups")
    if on:
        return _job("lookups", sid, WORKING, "", change, {sid: CHOSEN})
    return _job("lookups", None, OFF, "Built-in lookups are switched off.", change, {sid: NEEDS_SETUP}, "lookups_off")
