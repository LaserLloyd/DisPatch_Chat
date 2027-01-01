"""The image server's web API: what it can render, one render, and its options.

An image server that speaks the OpenAI image dialect answers three calls beside
its job queue:

* ``GET  /v1/models``               one "model" per workflow it can render
* ``POST /v1/images/generations``   one blocking render
* ``GET  /api/options``             what a client may do to the server itself
  (run on another card, reset, free memory), each row described, with its live
  state; ``POST`` on a row's own ``invoke.path`` does it

This module is the client for those calls and nothing else: no route, no
profile, no storage. Image Studio (``apps/imagestudio/backend.py``) decides who
may call what. An older image server has none of these routes; ``models`` and
``options`` answer ``None`` for it and the caller keeps the job-queue path.

VENDOR FIELDS
-------------
Such a server puts its own facts in ONE object-valued key named after itself,
beside the standard fields (a model row's ``owned_by`` names that key). Nothing
here spells a product name: ``_ext`` finds the block by shape.

WHAT LEAVES THIS BOX
--------------------
Requests go to the configured image server's origin only, never follow a
redirect and never read proxy settings from the environment. The control token
rides on the invoke ``POST`` alone (a list never needs it).
"""
from __future__ import annotations

import base64
import re
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote, urlsplit

import httpx

from . import http_body

CONNECT_TIMEOUT_S = 10.0
LIST_TIMEOUT_S = 15.0
#: A restart of the render backend is inside an invoke's wait.
INVOKE_TIMEOUT_S = 200.0
#: The render call blocks until the picture exists (a cold start and a queue are
#: inside that wait); the server says how long to allow, within these bounds.
READ_TIMEOUT_DEFAULT_S = 720.0
READ_TIMEOUT_MIN_S = 60.0
READ_TIMEOUT_MAX_S = 1800.0
#: The most bytes one answer may hold (a render answer carries the picture).
LIST_MAX_BYTES = 4 * 1024 * 1024
RENDER_MAX_BYTES = 96 * 1024 * 1024

WORKFLOW_RE = re.compile(r"\A[A-Za-z0-9._-][A-Za-z0-9 ._-]{0,79}\Z")
RATIO_RE = re.compile(r"\A\d{1,2}:\d{1,2}\Z")
SIZE_RE = re.compile(r"\A\d{2,5}x\d{2,5}\Z")
OPTION_ID_RE = re.compile(r"\A[a-z0-9][a-z0-9._-]{0,95}\Z")
_INVOKE_PATH_RE = re.compile(r"\A/api/options/[A-Za-z0-9._-]{1,96}\Z")
_PARAM_NAME_RE = re.compile(r"\A[A-Za-z][A-Za-z0-9_]{0,39}\Z")
_CODE_PREFIX = re.compile(r"\A\[[a-z0-9_]{1,40}\]\s*")

#: The groups this page knows come first, in this order; any other follows as sent.
GROUP_ORDER = ("gpu", "backend", "tenancy")
PARAM_TYPES = ("string", "integer", "number", "boolean")
MAX_ROWS = 64
MAX_PARAMS = 8
MAX_CHOICES = 200

#: Test seam: an ``httpx`` transport used instead of the network.
transport: httpx.AsyncBaseTransport | None = None


class ServerError(Exception):
    """The image server refused, failed or did not answer. ``message`` is fit to
    show; ``status`` is its HTTP status (0 = no answer), ``code`` its own stable
    code when it sent one, ``retry_after_s`` how long it asked the caller to wait."""

    def __init__(self, message: str, *, status: int = 0, code: str = "",
                 retry_after_s: float = 0.0, timeout: bool = False):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.retry_after_s = retry_after_s
        self.timeout = timeout


@dataclass
class Rendered:
    """One render's answer: the pictures, and what the server said about them."""
    blobs: list[bytes]
    seeds: list[int] = field(default_factory=list)
    size: str = ""
    notes: list[str] = field(default_factory=list)


def origin(server_url: str) -> str:
    """The image server's own origin: its MCP address without the ``/mcp`` tail."""
    return re.sub(r"/mcp/?$", "", server_url or "").rstrip("/")


def _client(timeout: float) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=transport, follow_redirects=False, trust_env=False,
        timeout=httpx.Timeout(timeout, connect=CONNECT_TIMEOUT_S))


def _text(v: Any, limit: int) -> str:
    """Server text as one bounded line of plain text (control characters dropped)."""
    if not isinstance(v, str):
        return ""
    s = "".join(ch if ch >= " " else " " for ch in v)
    return " ".join(s.split())[:limit]


def _ext(obj: Any, known: frozenset[str] | set[str] = frozenset()) -> dict:
    """The server's own block inside ``obj``: the key ``owned_by`` names when it
    holds an object, else the first object-valued key that is not a standard one."""
    if not isinstance(obj, dict):
        return {}
    named = obj.get("owned_by")
    if isinstance(named, str) and isinstance(obj.get(named), dict):
        return obj[named]
    for key, value in obj.items():
        if key not in known and isinstance(value, dict):
            return value
    return {}


_ENVELOPE_KEYS = frozenset({"error", "usage"})
_MODEL_KEYS = frozenset({"error"})
_OPTION_KEYS = frozenset({"state", "params", "invoke", "error"})


async def _read(resp: httpx.Response, cap: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    async for chunk in http_body.decoded(resp):
        total += len(chunk)
        if total > cap:
            raise ServerError("The image server sent too much data", status=resp.status_code)
        chunks.append(chunk)
    return b"".join(chunks)


def _refusal(status: int, doc: Any, headers: httpx.Headers) -> ServerError:
    """The server's own error answer (``{"error": {message, code}}``) as a ServerError."""
    err = doc.get("error") if isinstance(doc, dict) else None
    err = err if isinstance(err, dict) else {}
    said = _text(err.get("message"), 500)
    prefix = _CODE_PREFIX.match(said)
    code = _text(err.get("code"), 40) or (prefix[0].strip(" []\n") if prefix else "")
    message = _CODE_PREFIX.sub("", said)
    try:
        retry = max(0.0, min(float(headers.get("retry-after") or 0), 3600.0))
    except ValueError:
        retry = 0.0
    return ServerError(message or f"The image server answered HTTP {status}",
                       status=status, code=code, retry_after_s=retry)


async def _call(method: str, url: str, *, timeout: float, cap: int,
                body: dict | None = None, token: str = "") -> tuple[int, Any, httpx.Headers]:
    """One request. ``(status, parsed JSON or None, headers)``; a ServerError when
    nothing usable came back."""
    import json as _json
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        async with _client(timeout) as client:
            async with client.stream(method, url, headers=headers,
                                     json=body if method == "POST" else None) as resp:
                raw = await _read(resp, cap)
                status, got = resp.status_code, resp.headers
    except httpx.TimeoutException:
        raise ServerError("The image server did not answer in time", timeout=True) from None
    except httpx.HTTPError:
        raise ServerError("The image server did not answer") from None
    try:
        doc = _json.loads(raw) if raw else None
    except ValueError:
        doc = None
    return status, doc, got


# --------------------------------------------------------------------------- #
# What it can render
# --------------------------------------------------------------------------- #


def _preview_path(url: Any) -> str:
    """The path (and query) of a preview address. Only the path is kept: the
    picture is always fetched from the configured origin, whatever host the
    server wrote."""
    if not isinstance(url, str) or not url.strip():
        return ""
    try:
        parts = urlsplit(url.strip())
    except ValueError:
        return ""
    if not parts.path.startswith("/"):
        return ""
    return parts.path + (f"?{parts.query}" if parts.query else "")


def _number(v: Any, lo: float, hi: float) -> float | int | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return v if lo <= v <= hi else None


def workflow_rows(doc: Any) -> list[dict]:
    """The picture workflows in a ``/v1/models`` answer, as the Studio's picker
    rows. A video workflow, a row without a usable name and anything that is not
    an object are left out."""
    rows: dict[str, dict] = {}
    for m in (doc.get("data") if isinstance(doc, dict) else None) or []:
        if not isinstance(m, dict):
            continue
        name = m.get("id")
        if not isinstance(name, str) or not WORKFLOW_RE.match(name) or name in rows:
            continue
        if str(m.get("type") or "image").lower() == "video":
            continue
        x = _ext(m, _MODEL_KEYS)
        if str(x.get("media") or "image").lower() == "video":
            continue
        sizes: dict[str, str] = {}
        for ratio, size in (x.get("aspect_ratios") or {}).items() if isinstance(
                x.get("aspect_ratios"), dict) else ():
            if isinstance(ratio, str) and RATIO_RE.match(ratio) and isinstance(size, str):
                px = size.strip().lower().replace("×", "x")
                sizes[ratio] = px if SIZE_RE.match(px) else ""
        default_size = str(x.get("default_size") or "").strip().lower().replace("×", "x")
        defaults = x.get("defaults") if isinstance(x.get("defaults"), dict) else {}
        steps = _number(defaults.get("steps"), 1, 200)
        rows[name] = {
            "name": name,
            "display_name": _text(x.get("display_name"), 80) or name,
            "description": _text(x.get("description"), 300),
            "is_default": x.get("is_default") is True,
            "state": "", "stale": False,
            "thumb": _preview_path(x.get("preview_url")),
            "ratios": list(sizes)[:16],
            "sizes": {k: v for k, v in list(sizes.items())[:16] if v},
            "default_size": default_size if SIZE_RE.match(default_size) else "",
            "steps": int(steps) if steps is not None else None,
            "cfg": _number(defaults.get("cfg"), 0, 30),
        }
        if len(rows) >= 500:
            break
    return sorted(rows.values(), key=lambda r: r["name"])


def server_facts(doc: Any) -> dict:
    """What the ``/v1/models`` envelope says about the server: how long a render
    call may take, and whether it has an options list."""
    x = _ext(doc, _ENVELOPE_KEYS)
    wait = _number(x.get("read_timeout_s"), 1, 86400)
    wait = READ_TIMEOUT_DEFAULT_S if wait is None else float(wait)
    return {
        "read_timeout_s": max(READ_TIMEOUT_MIN_S, min(wait, READ_TIMEOUT_MAX_S)),
        "options": isinstance(x.get("options_url"), str) and bool(x.get("options_url")),
    }


async def models(base: str) -> dict | None:
    """The ``/v1/models`` answer, or None when this image server has no such
    route (an older one). Raises ServerError when it cannot be asked."""
    status, doc, headers = await _call("GET", base + "/v1/models",
                                       timeout=LIST_TIMEOUT_S, cap=LIST_MAX_BYTES)
    if status in (404, 405, 501):
        return None
    if status >= 400:
        raise _refusal(status, doc, headers)
    if not isinstance(doc, dict) or not isinstance(doc.get("data"), list):
        return None
    return doc


async def previews(base: str) -> dict | None:
    """The server's preview list (a small thumbnail per workflow), or None when it
    has none or cannot be asked: the list is a nicety, never a reason to fail."""
    try:
        status, doc, _ = await _call("GET", base + "/ui/api/previews",
                                     timeout=LIST_TIMEOUT_S, cap=LIST_MAX_BYTES)
    except ServerError:
        return None
    return doc if status < 400 and isinstance(doc, dict) else None


# --------------------------------------------------------------------------- #
# One render
# --------------------------------------------------------------------------- #


def render_body(*, workflow: str, prompt: str, ratio: str = "", row: dict | None = None,
                negative: str = "", seed: int | None = None, steps: int | None = None,
                cfg: float | None = None, enhance: bool = False, client: str = "") -> dict:
    """The request for one picture. The ratio is sent by NAME when the workflow
    declares it (the server then renders at that ratio's own pixels); a ratio the
    workflow does not name goes as a size the server maps to its nearest one; a
    workflow with no named ratios gets no size at all (its own default)."""
    body: dict[str, Any] = {"model": workflow, "prompt": prompt, "n": 1,
                            "response_format": "b64_json", "priority": 1}
    named = list((row or {}).get("ratios") or [])
    if ratio and ratio in named:
        body["aspect_ratio"] = ratio
    elif ratio and named and RATIO_RE.match(ratio):
        a, b = (int(p) for p in ratio.split(":"))
        if a and b:
            body["size"] = f"{a * 128}x{b * 128}"
    if negative:
        body["negative_prompt"] = negative
    if seed is not None:
        body["seed"] = int(seed)
    if steps:
        body["steps"] = int(steps)
    if cfg:
        body["cfg_scale"] = float(cfg)
    if enhance:
        body["enhance"] = True
    if client:
        body["client"] = client
    return body


def _blob(item: Any) -> bytes | None:
    s = item.get("b64_json") if isinstance(item, dict) else None
    if not isinstance(s, str) or not s:
        return None
    if s.startswith("data:") and "," in s:
        s = s.split(",", 1)[1]
    try:
        return base64.b64decode(s, validate=False) or None
    except (ValueError, TypeError):
        return None


async def render(base: str, body: dict, *, timeout: float = READ_TIMEOUT_DEFAULT_S) -> Rendered:
    """One blocking render. Sent ONCE: a refused or unanswered request is never
    repeated here (a second submit is a second render on a shared GPU)."""
    status, doc, headers = await _call("POST", base + "/v1/images/generations",
                                       timeout=timeout, cap=RENDER_MAX_BYTES, body=body)
    if status >= 400:
        raise _refusal(status, doc, headers)
    if not isinstance(doc, dict):
        raise ServerError("The image server sent an answer this page cannot read", status=status)
    blobs = [b for b in (_blob(i) for i in (doc.get("data") or [])) if b]
    if not blobs:
        raise ServerError("The image server sent no picture", status=status)
    x = _ext(doc, _ENVELOPE_KEYS)
    notes = [_text(w, 300) for w in (x.get("warnings") or []) if isinstance(w, str)][:8]
    for item in doc.get("data") or []:
        revised = _text(item.get("revised_prompt"), 400) if isinstance(item, dict) else ""
        if revised and revised != _text(body.get("prompt"), 400):
            notes.append(f"Prompt as rendered: {revised}")
            break
    size = str(doc.get("size") or "").strip().lower().replace("×", "x")
    seeds = [s for s in (x.get("seeds") or [])
             if isinstance(s, int) and not isinstance(s, bool) and 0 <= s <= 2**63 - 1]
    return Rendered(blobs=blobs, seeds=seeds, size=size if SIZE_RE.match(size) else "",
                    notes=[n for n in notes if n])


# --------------------------------------------------------------------------- #
# The options: what a client may do to the server itself
# --------------------------------------------------------------------------- #


def _params(schema: Any) -> list[dict] | None:
    """An option's settings as a flat list the page can draw a form from, or None
    when a REQUIRED setting is of a kind the page cannot draw."""
    if not isinstance(schema, dict):
        return []
    props = schema.get("properties")
    if not isinstance(props, dict):
        return []
    required = {r for r in (schema.get("required") or []) if isinstance(r, str)}
    out: list[dict] = []
    for name, spec in props.items():
        needed = name in required
        kind = spec.get("type") if isinstance(spec, dict) else None
        if (not isinstance(name, str) or not _PARAM_NAME_RE.match(name)
                or kind not in PARAM_TYPES or len(out) >= MAX_PARAMS):
            if needed:
                return None
            continue
        choices = [c for c in (spec.get("enum") or [])
                   if isinstance(c, str) and 0 < len(c) <= 120][:MAX_CHOICES]
        out.append({"name": name,
                    "label": _text(spec.get("description") or spec.get("title"), 120) or name,
                    "type": kind, "required": needed, "choices": choices})
    return out


def option_rows(rows: Any) -> list[dict]:
    """The option rows the page may show and this box may invoke. A row with no
    usable id, no ``POST`` on a path under the options route, or a required
    setting the page cannot draw is left out."""
    out: list[dict] = []
    seen: set[str] = set()
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict):
            continue
        oid = r.get("id")
        if not isinstance(oid, str) or not OPTION_ID_RE.match(oid) or oid in seen:
            continue
        inv = r.get("invoke") if isinstance(r.get("invoke"), dict) else {}
        path = inv.get("path")
        if (str(inv.get("method") or "").upper() != "POST" or not isinstance(path, str)
                or not _INVOKE_PATH_RE.match(path) or ".." in path):
            continue
        params = _params(r.get("params"))
        if params is None:
            continue
        state = r.get("state") if isinstance(r.get("state"), dict) else {}
        available = state.get("available") is not False
        seen.add(oid)
        out.append({
            "id": oid,
            "group": _text(r.get("group"), 24).lower() or "other",
            "label": _text(r.get("label"), 80) or oid,
            "description": _text(r.get("description"), 600),
            "active": state.get("active") is True,
            "available": available,
            "reason": "" if available else _text(state.get("reason"), 300),
            "interrupts": r.get("interrupts_render") is True,
            "params": params,
            "path": path,                    # never sent to the browser (see public_options)
        })
        if len(out) >= MAX_ROWS:
            break
    rank = {g: i for i, g in enumerate(GROUP_ORDER)}
    return sorted(out, key=lambda o: rank.get(o["group"], len(rank)))   # stable within a group


def options_view(doc: Any, rows: list[dict] | None = None) -> dict:
    """A ``GET /api/options`` answer as the page's envelope (without the parts
    only Image Studio knows: who may invoke, and the profile's pins). ``rows``
    replaces the answer's own rows (the fresh list an invoke answer carries)."""
    x = _ext(doc, _ENVELOPE_KEYS)
    rows = option_rows(doc.get("data") if isinstance(doc, dict) else None) if rows is None else rows
    described = x.get("groups") if isinstance(x.get("groups"), dict) else {}
    groups: list[dict] = []
    for row in rows:
        if all(g["id"] != row["group"] for g in groups):
            groups.append({"id": row["group"],
                           "description": _text(described.get(row["group"]), 240)})
    status = x.get("status") if isinstance(x.get("status"), dict) else {}
    gpu = status.get("gpu") if isinstance(status.get("gpu"), dict) else {}
    refresh = _number(x.get("refresh_after_s"), 1, 3600)
    return {
        "rows": rows, "groups": groups,
        "status": {"can_render": status.get("can_render") is not False,
                   "reason": _text(status.get("can_render_reason"), 200),
                   "gpu": _text(gpu.get("name"), 80)},
        "refresh_s": int(max(10, min(refresh if refresh is not None else 15, 600))),
        "server_invokable": x.get("invokable") is True,
    }


async def options(base: str) -> dict | None:
    """The ``/api/options`` answer, or None when this image server has no
    options list. Raises ServerError when it cannot be asked."""
    status, doc, headers = await _call("GET", base + "/api/options",
                                       timeout=LIST_TIMEOUT_S, cap=LIST_MAX_BYTES)
    if status in (404, 405, 501):
        return None
    if status >= 400:
        raise _refusal(status, doc, headers)
    if not isinstance(doc, dict) or not isinstance(doc.get("data"), list):
        return None
    return doc


def check_params(row: dict, given: Any) -> dict:
    """``given`` as the settings to send for ``row``, or a ValueError that says
    what is wrong. Only the settings the row declares, of the type it declares."""
    given = given if isinstance(given, dict) else {}
    declared = {p["name"]: p for p in row.get("params") or []}
    unknown = sorted(k for k in given if k not in declared)
    if unknown:
        raise ValueError("That option has no such setting")
    out: dict[str, Any] = {}
    for name, p in declared.items():
        v = given.get(name)
        if v is None or v == "":
            if p["required"]:
                raise ValueError(f"That option needs a value for {name}")
            continue
        kind = p["type"]
        ok = ((kind == "boolean" and isinstance(v, bool))
              or (kind == "string" and isinstance(v, str) and len(v) <= 200)
              or (kind == "integer" and isinstance(v, int) and not isinstance(v, bool))
              or (kind == "number" and isinstance(v, (int, float)) and not isinstance(v, bool)))
        if not ok:
            raise ValueError(f"The value for {name} is not valid")
        if p["choices"] and v not in p["choices"]:
            raise ValueError(f"The value for {name} is not one of its choices")
        out[name] = v
    return out


async def invoke(base: str, row: dict, params: dict, *, token: str = "") -> dict:
    """Invoke one option (a row from ``option_rows``) and answer what happened:
    ``{"changed": bool, "rows": the fresh rows or None}``. Raises ServerError
    when the server refuses or the action did not land."""
    path = row.get("path") or ""
    if not _INVOKE_PATH_RE.match(path) or ".." in path:
        raise ServerError("That option cannot be invoked", status=400)
    status, doc, headers = await _call("POST", base + path, timeout=INVOKE_TIMEOUT_S,
                                       cap=LIST_MAX_BYTES, body={"params": params}, token=token)
    if status >= 400:
        raise _refusal(status, doc, headers)
    if not isinstance(doc, dict):
        raise ServerError("The image server sent an answer this page cannot read", status=status)
    fresh = doc.get("options")
    return {"changed": doc.get("changed") is not False,
            "rows": option_rows(fresh) if isinstance(fresh, list) else None}


# --------------------------------------------------------------------------- #
# Any workflow by its typed inputs: the job calls
# --------------------------------------------------------------------------- #
# ``GET /v1/workflows`` lists every workflow with its kind and typed inputs,
# ``POST /v1/jobs`` runs one and ``GET /v1/jobs/{id}`` follows it. An older image
# server has none of them; ``workflows`` answers None for it.

#: How long one look at a job may be held open by the server, and how long we wait for that.
JOB_WAIT_S = 20
JOB_TIMEOUT_S = 45.0
#: A start carries a picture and its mask.
START_TIMEOUT_S = 120.0


async def workflows(base: str) -> list[dict] | None:
    """Every workflow with its typed inputs, or None when the server has no such list."""
    status, doc, headers = await _call("GET", base + "/v1/workflows",
                                       timeout=LIST_TIMEOUT_S, cap=LIST_MAX_BYTES)
    if status in (404, 405, 501):
        return None
    if status >= 400:
        raise _refusal(status, doc, headers)
    rows = doc.get("data") if isinstance(doc, dict) else None
    return [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else None


async def recent_jobs(base: str) -> list[dict]:
    """The jobs the server knows, newest first ([] when it does not say)."""
    status, doc, _ = await _call("GET", base + "/v1/jobs?limit=200",
                                 timeout=LIST_TIMEOUT_S, cap=LIST_MAX_BYTES)
    rows = doc.get("data") if status < 400 and isinstance(doc, dict) else None
    return [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []


async def model_files(base: str) -> dict[str, list[str]]:
    """The model files the render backend can load now, by folder ({} when the server does not
    say, or its backend is not running)."""
    status, doc, _ = await _call("GET", base + "/ui/api/catalog", timeout=LIST_TIMEOUT_S, cap=LIST_MAX_BYTES)
    folders = doc.get("folders") if status < 400 and isinstance(doc, dict) and doc.get("available") else None
    return {str(k): [f for f in v if isinstance(f, str)] for k, v in folders.items()
            if isinstance(v, list)} if isinstance(folders, dict) else {}


def _job(status: int, doc: Any, headers: httpx.Headers) -> dict:
    if status >= 400:
        raise _refusal(status, doc, headers)
    if not isinstance(doc, dict) or not isinstance(doc.get("job_id"), str):
        raise ServerError("The image server sent an answer this page cannot read", status=status)
    return doc


async def start_job(base: str, body: dict) -> dict:
    """Start one job. With an ``idempotency_key`` in ``body`` the same request may be sent
    again after a lost answer: the server gives back the job it already has."""
    return _job(*await _call("POST", base + "/v1/jobs", timeout=START_TIMEOUT_S,
                             cap=LIST_MAX_BYTES, body=body))


async def job(base: str, job_id: str) -> dict:
    """How a job stands. The server holds the answer until the job ends or JOB_WAIT_S is over."""
    return _job(*await _call("GET", f"{base}/v1/jobs/{quote(job_id, safe='')}?wait={JOB_WAIT_S}",
                             timeout=JOB_TIMEOUT_S, cap=LIST_MAX_BYTES))


def plain_error(text: Any) -> str:
    """A failed job's own words, without the code in front."""
    return _CODE_PREFIX.sub("", _text(text, 300))


async def cancel_job(base: str, job_id: str) -> None:
    status, doc, headers = await _call("POST", f"{base}/v1/jobs/{quote(job_id, safe='')}/cancel",
                                       timeout=LIST_TIMEOUT_S, cap=LIST_MAX_BYTES, body={})
    if status >= 400 and status not in (404, 409):      # gone or over already: nothing to stop
        raise _refusal(status, doc, headers)
