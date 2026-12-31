"""Image Studio's backend (``apps/imagestudio/backend.py``).

Mounted by the shell's app loader at ``/api/apps/imagestudio``. Every route needs
the app's permission (``use_images``, ``ctx.require_operator``) on top of the
loader's own gate, so a profile without it, a cookieless caller and a forged
cookie all get the uniform 403 before any of this runs.

WHAT IT IS
----------
A thin, deliberate front for the image providers DisPatch already has
(``app/image_providers.py``): it does NOT contain a second MiniMax/OpenAI
client and never reads a key itself -- ``image_providers.resolve()`` turns the
stored image config into a call, and the key never leaves the server. This
module adds only what a studio needs on top of one provider request:
several pictures per request, a seed, the prompt optimizer, and MiniMax's
``subject_reference`` character mode.

STORAGE
-------
Pictures are written into the same media store every generated chat picture
uses (``config.MEDIA_DIR``, ``/media/<uuid>.<ext>``), so "send to chat" is the
ordinary inject path and No-Image Mode strips them by the rules it already has.
Each picture gets one row in ``<data>/apps-data/imagestudio/images.jsonl``
(prompt, provider, model, ratio, seed, ..., and ``owner_profile_id``: the profile
that made it). The per-day count is read from that ledger.

OWNERSHIP (4.0)
---------------
A profile's pictures are its own, Admins included: ``/state``, ``/images``,
``/clear`` and a ``result`` reference read only the caller's rows (``_mine``). A
row from before rows had an owner is the protected Admin's (``ownership``'s rule
for an unassigned row). ``prompts-<profile id>.json`` holds a profile's recent
prompts (the protected Admin falls back to the 3.x ``prompts.json``); when neither
exists, an optional ``seed-prompts.json`` (never shipped in the repo) supplies the
first list. Reset / downgrade (``profiles_service``) drop a profile's rows and its
prompts file.

CLEARING
--------
``POST /clear`` is the studio's "Clear from here down": the picture named and
every picture after it in the order the page shows (``order`` is required:
``oldest`` first -- the page's default -- or ``newest`` first) leave the ledger,
and their files leave the media store -- except a file a chat message still
shows (sent to chat), which stays so the chat keeps its picture. ``dry_run``
answers the count for the confirmation, and the real request carries that count
back as ``expect``: if the set changed in between (a picture made in another
tab), nothing is deleted and the answer is 409 ``changed`` so the page counts
again and asks again.
It needs ``manage_history`` on top of the app's ``use_images`` (the permission
that lets a profile delete its conversations), and clears the caller's own
pictures only.

EDITS
-----
``POST /generate`` with a ``mask`` beside its ``reference`` draws only the painted part of that
picture anew. It answers ``{"job": ...}`` at once; ``GET /edits`` says who can do this right now
and how the caller's own edits stand (see ``edits.py``).

COST
----
One accepted request is one provider call (Civitai: one submit, polled to completion under a
single deadline; ``/estimate`` is a free dry-run price in Buzz and makes no picture). Nothing here retries, warms up or
runs on a schedule; a second Generate while one is running is refused (409).
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import dataclasses
import httpx
import io
import json
import logging
import os
import re
import threading
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from app import (accounts, http_body, image_access, image_edits, image_guard, image_jobs, image_providers,
                 image_server_api, image_spend, model_catalog)
from app.config import SETTINGS

from .edits import Edits, Refused

log = logging.getLogger("local-chat.app.imagestudio")

APP_ID = "imagestudio"
CTX = None
router = APIRouter()

PROMPT_MAX = image_jobs.MAX_API_PROMPT_CHARS   # the longest any provider takes
RECENT_MAX = 50
#: The longest negative prompt the form keeps and sends (the image server only).
NEGATIVE_MAX = 1000
REFERENCE_MAX_BYTES = 10 * 1024 * 1024
MODEL_RE = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}\Z")
MEDIA_URL_RE = re.compile(r"\A/media/([A-Za-z0-9][A-Za-z0-9._-]{0,127})\Z")
_MEDIA_IN_TEXT = re.compile(r"/media/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:png|jpe?g|webp|gif)", re.IGNORECASE)
IMAGE_ID_RE = re.compile(r"\A[0-9a-f]{32}\Z")
#: Civitai's default checkpoints (a datalist, not a lock: any SDXL checkpoint link or AIR works).
CIVITAI_MODEL_NAMES = {
    "urn:air:sdxl:checkpoint:civitai:133005@1759168": "Juggernaut XL (Ragnarok)",
    "urn:air:sdxl:checkpoint:civitai:139562@789646": "RealVisXL V5.0",
    "urn:air:sdxl:checkpoint:civitai:257749@290640": "Pony Diffusion V6 XL",
    "urn:air:sdxl:checkpoint:civitai:827184@2883731": "WAI-illustrious-SDXL v17",
}
#: xAI's two image models (2026-11-07). 2.0 costs about twice as much per picture, so the
#: picker names that, and the cheaper one stays the preset default.
XAI_MODEL_NAMES = {"grok-imagine-image": "Grok Imagine",
                   "grok-imagine-image-2.0": "Grok Imagine 2.0 (about 2x the price)"}
KNOWN_MODELS = {"minimax": ["MiniMax-H3-Image", "MiniMax-H3-Image-Highspeed", "image-01", "image-01-live"], "civitai": list(CIVITAI_MODEL_NAMES),
                "xai": list(XAI_MODEL_NAMES)}
#: Display names for the model picker, per provider.
MODEL_NAMES = {"xai": XAI_MODEL_NAMES}
NOT_ALLOWED = ("Your profile type can't use {label}. Ask the Owner "
               "(Settings → AI & Connections → Image generation).")

#: The Image Studio provider id for the image server. NOT the chat picture path's
#: "server" id: that one already means "chat pictures go to the image server".
SERVER_PROVIDER_ID = "workflows"
#: A workflow name: letters, digits, space, dot, underscore and dash, 1-80 of them.
WORKFLOW_RE = re.compile(r"\A[A-Za-z0-9._-][A-Za-z0-9 ._-]{0,79}\Z")
#: How long one render may take before the studio gives up on it (and cancels once).
SERVER_WAIT_S = 180.0
#: How often the studio asks the server how the render is doing.
SERVER_POLL_S = 2.0
#: The gallery routes on the image server's own web API. Read-only, no redirect, no token.
GALLERY_TIMEOUT_S = 15.0
#: a listing of the image server (names, links and states); it is read no further than this
GALLERY_JSON_MAX = 16 * 1024 * 1024
#: The biggest picture the thumbnail proxy will pass through.
THUMB_MAX_BYTES = 8 * 1024 * 1024

#: The last gallery answer (the workflows on offer), so /state can list the names
#: without asking the image server again on every page load.
_workflows: list[dict] = []

#: What the image server last said about itself: which API it speaks ("v1": True
#: = the web API with settings and options, False = the job queue only, None =
#: not asked yet), how long one render call may take, and whether it lists
#: options. Learned by /workflows, or by the first Generate after a restart.
_server_state: dict[str, Any] = {"url": "", "v1": None, "at": 0.0, "options": False,
                                 "read_timeout_s": image_server_api.READ_TIMEOUT_DEFAULT_S}
#: An image server that had no web API is asked again after this long (it may
#: have been upgraded); one that has it is not asked again.
SERVER_RECHECK_S = 600.0
#: The tag the image server's own log and per-client limits see for these jobs.
SERVER_CLIENT_TAG = "dispatch-image-studio"

#: Guards the ledger file (append in _store, rewrite in clear); never held across a provider call.
_lock = threading.Lock()

#: Several generations may run at once. Each profile may have this many in flight (the
#: 429 says so), and the whole install this many, so a household cannot flood a metered
#: provider. Counted in memory: a restart forgets them, as it forgets the requests.
#: Ten, because the image server makes one picture per job and a count of ten is
#: ten jobs (each one holds a slot for its own render, then gives it back).
MAX_PER_PROFILE = 10
MAX_TOTAL = 20
_inflight: dict[str, int] = {}
_inflight_lock = threading.Lock()


def _take_slot(owner: str | None) -> str | None:
    """Reserve an in-flight slot for ``owner``; the refusal text, or None when taken."""
    key = owner or ""
    with _inflight_lock:
        if _inflight.get(key, 0) >= MAX_PER_PROFILE:
            return f"{MAX_PER_PROFILE} pictures are already being made; wait for one to finish"
        if sum(_inflight.values()) >= MAX_TOTAL:
            return "The studio is busy making pictures for the household; try again in a moment"
        _inflight[key] = _inflight.get(key, 0) + 1
    return None


def _free_slot(owner: str | None) -> None:
    key = owner or ""
    with _inflight_lock:
        n = _inflight.get(key, 0) - 1
        if n > 0:
            _inflight[key] = n
        else:
            _inflight.pop(key, None)


# --------------------------------------------------------------------------- #
# Files
# --------------------------------------------------------------------------- #


def _dir() -> Path:
    return CTX.data_dir


def _ledger() -> Path:
    return _dir() / "images.jsonl"


def _read_ledger(*, for_write: bool = False) -> list[dict]:
    rows: list[dict] = []
    try:
        with _ledger().open(encoding="utf-8") as f:
            for line in f:
                with contextlib.suppress(ValueError):
                    row = json.loads(line)
                    if isinstance(row, dict) and row.get("id"):
                        rows.append(row)
    except OSError as e:
        if for_write and not isinstance(e, FileNotFoundError):
            raise              # written back, a failed read is everybody's history gone
    return rows


def _load_json_list(path: Path) -> list[str] | None:
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(doc, list):
        return None
    return [s.strip() for s in doc if isinstance(s, str) and s.strip()][:RECENT_MAX]


#: A profile id as it may appear in a file name (accounts mint hex/uuid ids).
_PID_RE = re.compile(r"\A[A-Za-z0-9_-]{1,64}\Z")


def _owner_of(request: Request) -> str | None:
    """Whose pictures a request's new rows are (the uploader's profile; a machine's or an
    open install's are the protected Admin's, as for every stamped resource)."""
    from app import ownership
    return ownership.for_request(request)


def _profile_key(owner: str | None) -> str:
    """A short, non-reversible id of the caller's profile. The page keys its device-local
    form draft by it, so one profile's draft is never read under another on a shared
    device. No owner (an open install, a machine) is the fixed ``install`` key."""
    if not owner:
        return "install"
    import hashlib
    return hashlib.sha256(("imagestudio-draft:" + owner).encode()).hexdigest()[:16]


def _mine(rows: list[dict], request: Request) -> list[dict]:
    """The rows the caller may see: its own (``ownership.may_see_thread`` semantics - a row
    with no owner is the protected Admin's; an open install sees all)."""
    from app import ownership, policy
    pr = policy.of(request).principal
    return [r for r in rows if ownership.may_see_thread(pr, r.get("owner_profile_id"), write=True)]


def _prompts_path(owner: str | None) -> Path:
    if owner and _PID_RE.match(owner):
        return _dir() / f"prompts-{owner}.json"
    return _dir() / "prompts.json"


def _recent_prompts(owner: str | None) -> list[str]:
    from app import ownership
    own = _load_json_list(_prompts_path(owner))
    if own is not None:
        return own
    if owner and owner == ownership.protected_admin_id():
        legacy = _load_json_list(_dir() / "prompts.json")     # the 3.x shared list was theirs
        if legacy is not None:
            return legacy
    return _load_json_list(_dir() / "seed-prompts.json") or []


_PROMPTS_LOCK = threading.Lock()


# ---- the last generation: what the form held when this profile last pressed Generate -- #
# One small file per profile (``last-<profile id>.json``; ``last.json`` without an owner),
# written when a generate request passes its checks and is admitted (a refused one is not). GET /last reads only the caller's own.
# Form settings only: never a picture, the reference image or a data: URL.

LAST_VERSION = 1


def _last_path(owner: str | None) -> Path:
    if owner and _PID_RE.match(owner):
        return _dir() / f"last-{owner}.json"
    return _dir() / "last.json"


def _read_last(owner: str | None) -> dict | None:
    try:
        data = json.loads(_last_path(owner).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("v") != LAST_VERSION:
        return None
    return data


def _remember_last(body: "GenerateIn", prompt: str, provider: str, ratio: str, owner: str | None) -> None:
    """Record the settings of the generation just asked for. Never raises: a failure here
    must not fail (and re-bill) the picture."""
    record = {
        "v": LAST_VERSION, "at": time.time(),
        "provider": provider, "model": str(body.model or "").strip()[:200],
        "prompt": prompt, "ratio": ratio,
        "n": int(body.count or body.n or 1),
        "seed": body.seed, "optimizer": bool(body.optimizer),
        "currency": str(body.currency or "")[:16],
        "negative": str(body.negative or "").strip()[:NEGATIVE_MAX],
        "steps": "" if body.steps is None else str(body.steps),
        "cfg": "" if body.cfg is None else f"{body.cfg:g}",
    }
    try:
        with _PROMPTS_LOCK:
            dest = _last_path(owner)
            tmp = dest.with_name(f"{dest.name}.{uuid.uuid4().hex}.tmp")
            try:
                tmp.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
                os.replace(tmp, dest)
            finally:
                tmp.unlink(missing_ok=True)
    except OSError:
        logging.getLogger("local-chat.imagestudio").warning("could not save the last generation", exc_info=True)


# ---- the form draft: what the Studio form held when the profile last left it ---------- #
# One small file per profile (``draft-<profile id>.json``; ``draft.json`` without an owner),
# read and written only for the session's own profile: no parameter can name another's.
# Form values only: never a picture, the reference image or a data: URL. It used to live in the
# browser's localStorage, where another profile on a shared device could read it.

DRAFT_VERSION = 1
DRAFT_MAX_BYTES = 32768


def _draft_path(owner: str | None) -> Path:
    if owner and _PID_RE.match(owner):
        return _dir() / f"draft-{owner}.json"
    return _dir() / "draft.json"


def _read_raw_draft(owner: str | None) -> dict | None:
    try:
        data = json.loads(_draft_path(owner).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("v") != DRAFT_VERSION:
        return None
    return data


def _read_draft(owner: str | None) -> dict | None:
    data = _read_raw_draft(owner)
    return None if data is None or data.get("empty") else data


def _clean_draft(raw: "DraftIn") -> dict | None:
    """The record to store, or None when it cannot fit the byte cap."""
    def txt(v: str, n: int) -> str:
        v = v[:n]
        return "" if v.lstrip().lower().startswith("data:") else v

    d = {"v": DRAFT_VERSION, "provider": txt(raw.provider, 64), "model": txt(raw.model, 200),
         "prompt": txt(raw.prompt, PROMPT_MAX), "ratio": txt(raw.ratio, 16), "seed": txt(raw.seed, 12),
         "n": raw.n, "optimizer": bool(raw.optimizer)}
    # The image server's own settings are kept only when the form holds one.
    for key, value in (("negative", txt(raw.negative, NEGATIVE_MAX)),
                       ("steps", txt(raw.steps, 4)), ("cfg", txt(raw.cfg, 6))):
        if value:
            d[key] = value
    return d if len(json.dumps(d, ensure_ascii=False).encode("utf-8")) <= DRAFT_MAX_BYTES else None


def _write_draft(owner: str | None, record: dict | None, rev: int) -> bool:
    """Store ``record`` (None = drop the draft, kept as a tombstone) unless a NEWER save already
    landed: saves can cross on the way (a page leaving sends its last one at once), and the older
    one must not win. ``rev`` is the page's own increasing number (0 = unnumbered, always applies)."""
    with _PROMPTS_LOCK:
        old = _read_raw_draft(owner)
        if rev and old and int(old.get("rev") or 0) > rev:
            return False
        out = {"v": DRAFT_VERSION, "rev": rev, "empty": True} if record is None else {**record, "rev": rev}
        dest = _draft_path(owner)
        tmp = dest.with_name(f"{dest.name}.{uuid.uuid4().hex}.tmp")
        try:
            tmp.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, dest)
        finally:
            tmp.unlink(missing_ok=True)
        return True


def _draft_owner(request: Request, pk: str = "") -> str | None:
    """The profile whose draft this request may touch: the session's own, never a parameter. A page
    that names the profile it believes it is (``pk``, the key /state gave it) is refused when the
    session is another profile's now (a tab left open across a profile switch)."""
    owner = _owner_of(request)
    if owner and not _PID_RE.match(owner):
        raise HTTPException(403, "This profile cannot keep a saved form")
    if pk and pk != _profile_key(owner):
        raise HTTPException(409, "You are signed in as someone else now; this page's form was not saved")
    return owner


def _remember_prompt(prompt: str, owner: str | None) -> None:
    """Put ``prompt`` first in the owner's recent list. Parallel jobs run this on worker threads:
    the read-modify-write holds a lock and each write has its own temp name, and a failure is
    logged, never raised (the picture already exists; failing the request would bill a retry)."""
    try:
        with _PROMPTS_LOCK:
            items = [p for p in _recent_prompts(owner) if p != prompt]
            items.insert(0, prompt)
            dest = _prompts_path(owner)
            tmp = dest.with_name(f"{dest.name}.{uuid.uuid4().hex}.tmp")
            try:
                tmp.write_text(json.dumps(items[:RECENT_MAX], ensure_ascii=False), encoding="utf-8")
                os.replace(tmp, dest)
            finally:
                tmp.unlink(missing_ok=True)
    except OSError:
        logging.getLogger("local-chat.imagestudio").warning("could not save the recent prompts", exc_info=True)


async def _reserve_spend(pid: str, res, spec, n: int, currency: str | None, owner: str | None):
    """Reserve the daily-cap share of ``n`` pictures from ``pid`` (None for a free provider)."""
    buzz = None
    if pid == "civitai":
        # Civitai prices the picture itself: ask (free, short), else a flat per-picture figure.
        try:
            buzz = await asyncio.wait_for(
                image_providers.estimate_civitai(res, spec, n=n, currency=currency), 10.0)
        except Exception:                      # any failure: the fallback figure counts
            buzz = None
    cost = image_spend.cost_of(pid, res.model, n, buzz_total=buzz)
    return await asyncio.to_thread(image_spend.reserve, owner, cost)


def _today() -> str:
    return datetime.now().astimezone().date().isoformat()


def _public_row(row: dict) -> dict:
    out = {k: row.get(k) for k in (
        "id", "url", "prompt", "provider", "model", "ratio", "seed", "optimizer",
        "reference", "batch", "created_at", "day", "currency",
        "size", "negative", "steps", "cfg", "prompt_sent")}
    if row.get("edit_id"):
        out.update(edit_id=row["edit_id"], model_name=row.get("model_name"), instead_of=row.get("instead_of"),
                   before=_before(row))
    return out


def _before(row: dict) -> str | None:
    """The address of the picture an edit began with, while it is still there."""
    m = MEDIA_URL_RE.match(str(row.get("before") or ""))
    if m:
        return m.group(0) if _media_file(m.group(1)) else None
    return f"/api/apps/{APP_ID}/edits/{row['edit_id']}/before" if EDITS.picture_of(row["edit_id"]) else None


# --------------------------------------------------------------------------- #
# Providers
# --------------------------------------------------------------------------- #


def _cfg_for(preset_id: str, model: str = "") -> dict:
    """The config used for ``preset_id``: the stored one when that is the stored
    provider, else the preset's own environment key (and a chat connection to
    the same host, via ``resolve``'s shared-key rule). The key stays inside
    ``resolve``."""
    stored = image_providers.load_config()
    preset = image_providers.PRESET_BY_ID[preset_id]
    if image_providers.provider_id(stored) == preset_id and not preset.studio_only:
        cfg = dict(stored)
    else:
        # A studio-only preset never reads image.yaml (its key is its own).
        cfg = {"provider": preset_id, "api_key_env": preset.key_env}
    if model:
        cfg["model"] = model
    return cfg


def _resolved(preset_id: str, model: str = "") -> image_providers.Resolved | None:
    try:
        return image_providers.resolve(_cfg_for(preset_id, model), studio=True)
    except image_jobs.ImageJobError:
        return None


def _supports_for(preset, res, model: str) -> dict:
    """What ``model`` can do on ``preset``, without any network call."""
    if res is not None:
        return image_providers.supports(dataclasses.replace(res, model=model))
    mm = preset.shape == "minimax"
    h3 = mm and image_providers.is_h3(model)
    return {"reference": mm and not h3, "optimizer": mm,
            "seed": (mm and not h3) or preset.shape == "civitai",
            "max_n": (image_providers.H3_MAX_N if h3
                      else image_providers.MAX_BATCH.get(preset.shape, 1))}


def _server_supports() -> dict:
    """What the image server takes. One render is one picture: the page starts one
    job per picture ("batch": False says so) and the count may go up to ten. It
    never takes a reference picture, except to draw a painted part of it anew
    ("mask") while a workflow for that works. A server with the web API also takes a seed,
    a negative prompt, steps, a CFG scale and its own prompt enhancer (the form's
    optimizer box); one with only the job queue takes none of them."""
    v1 = _server_state["v1"] is True and _server_state["url"] == SETTINGS.image_server_url
    return {"reference": False, "optimizer": v1, "seed": v1,
            "negative": v1, "steps": v1, "cfg": v1,
            "max_n": 10, "batch": False, **({"mask": True} if EDITS.works() else {})}


def _provider_rows(principal=None) -> tuple[list[dict], str]:
    """The providers ``principal`` may use (the access matrix), and the default among them."""
    rows: list[dict] = []
    stored_cat = model_catalog.catalog()                  # one file read for every row
    for preset in image_providers.PRESETS:
        if principal is not None and not image_access.allows(principal, preset.access):
            continue
        res = _resolved(preset.id)
        cat = model_catalog.image_models(preset.id, stored_cat)
        current = res.model if res else preset.model
        models: list[str] = []
        for m in [*cat.get("models", []), *KNOWN_MODELS.get(preset.id, []), current]:
            # An id Generate would refuse (too long, odd characters) is not offered. Civitai's
            # urn:air ids are validated by their own route.
            if m and m not in models and (preset.shape == "civitai" or MODEL_RE.match(m)):
                models.append(m)
        names = dict(cat.get("names", {}))
        names.update(MODEL_NAMES.get(preset.id, {}))
        if preset.shape == "civitai":
            names.update(CIVITAI_MODEL_NAMES)
        row: dict[str, Any] = {
            "id": preset.id, "label": preset.label, "shape": preset.shape,
            "configured": res is not None, "price_note": preset.price_note,
            "model": current, "models": models,
            "model_names": names,
            "models_source": cat.get("source", ""),
            "models_checked_at": cat.get("checked_at"),
            "models_note": cat.get("note", ""),
            "models_checked": cat.get("checked", ""),
            "prompt_max": image_providers.prompt_max(preset.shape, current),
            "prompt_max_by_model": {m: image_providers.prompt_max(preset.shape, m) for m in models},
            "prompt_over": image_providers.prompt_over(preset.shape, current),
            "prompt_over_by_model": {m: image_providers.prompt_over(preset.shape, m) for m in models},
            "supports_by_model": {m: _supports_for(preset, res, m) for m in models},
        }
        if preset.shape == "civitai":
            row["estimate"] = True
            row["currencies"] = list(image_providers.CIVITAI_CURRENCIES)
            row["browse"] = True
        row["supports"] = _supports_for(preset, res, current)
        rows.append(row)
    # The image server in Image Studio: one row, and only for the profiles the
    # Owner ticked (image_access.allows_server). It is not a preset - no API host,
    # no model id, no key - so it never goes through image_providers.resolve.
    if principal is not None and image_access.allows_server(principal) and SETTINGS.image_server_url:
        names = {w["name"]: w.get("display_name") or w["name"] for w in _workflows}
        rows.append({
            "id": SERVER_PROVIDER_ID, "label": "Image server", "shape": SERVER_PROVIDER_ID,
            "configured": True, "model": "", "models": list(names),
            "model_names": names, "models_source": "image server",
            "models_checked_at": None, "models_note": "", "models_checked": "",
            "prompt_max": image_jobs.MAX_PROMPT_CHARS, "prompt_max_by_model": {},
            # Over its usual 2000 the whole text can go only over the server's web API; a
            # server known to have only the job queue refuses it, so the page says so up front.
            "prompt_over": "refuse" if _server_state.get("v1") is False else "whole",
            "prompt_over_by_model": {},
            "supports_by_model": {},
            "supports": _server_supports(),
            "gallery": True,
        })
    stored = image_providers.provider_id(image_providers.load_config())
    default = stored if any(r["id"] == stored and r["configured"] for r in rows) else ""
    if not default:
        default = next((r["id"] for r in rows if r["configured"]), "")
    return rows, default


# --------------------------------------------------------------------------- #
# Reference images
# --------------------------------------------------------------------------- #


def _to_reference(raw: bytes) -> str:
    """JPEG/PNG bytes -> the data URL MiniMax wants, converting anything else
    Pillow can read, and refusing what is over 10 MB."""
    from PIL import Image, UnidentifiedImageError

    try:
        im = Image.open(io.BytesIO(raw))
        fmt = (im.format or "").upper()
        im.load()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise HTTPException(422, "The reference is not a readable image") from None
    if fmt in ("JPEG", "PNG") and len(raw) < REFERENCE_MAX_BYTES:
        mime, out = ("image/jpeg" if fmt == "JPEG" else "image/png"), raw
    else:
        buf = io.BytesIO()
        flat = im.convert("RGBA" if im.mode in ("RGBA", "LA", "P") else "RGB")
        flat.save(buf, "PNG")
        mime, out = "image/png", buf.getvalue()
        if len(out) >= REFERENCE_MAX_BYTES:
            buf = io.BytesIO()
            im.convert("RGB").save(buf, "JPEG", quality=90)
            mime, out = "image/jpeg", buf.getvalue()
    if len(out) >= REFERENCE_MAX_BYTES:
        raise HTTPException(422, "The reference image must be under 10 MB")
    return f"data:{mime};base64,{base64.b64encode(out).decode()}"


def _media_file(name: str) -> Path | None:
    from app import config

    path = config.MEDIA_DIR / name
    return path if path.is_file() else None


def _reference_data_url(ref: dict, request: Request) -> str:
    return _to_reference(_reference_bytes(ref, request))


def _reference_bytes(ref: dict, request: Request) -> bytes:
    kind = str(ref.get("kind") or "")
    if kind == "data_url":
        s = str(ref.get("data") or "")
        if not s.startswith("data:image/") or "," not in s:
            raise HTTPException(422, "The reference is not an image")
        try:
            return base64.b64decode(s.split(",", 1)[1], validate=False)
        except ValueError:
            raise HTTPException(422, "The reference could not be read") from None
    if kind == "media":
        m = MEDIA_URL_RE.match(str(ref.get("url") or ""))
        path = _media_file(m.group(1)) if m else None
        if path is None:
            raise HTTPException(404, "That chat image is not in the media store")
        return path.read_bytes()
    if kind == "result":
        iid = str(ref.get("id") or "")
        row = (next((r for r in _mine(_read_ledger(), request) if r["id"] == iid), None)
               if IMAGE_ID_RE.match(iid) else None)
        m = MEDIA_URL_RE.match(str((row or {}).get("url") or ""))
        path = _media_file(m.group(1)) if m else None
        if path is None:
            raise HTTPException(404, "That result is gone")
        return path.read_bytes()
    raise HTTPException(422, "Unknown reference kind")


# --------------------------------------------------------------------------- #
# Request bodies
# --------------------------------------------------------------------------- #


class GenerateIn(BaseModel):
    prompt: str = Field(min_length=1, max_length=PROMPT_MAX + 400)
    provider: str = ""
    model: str = ""
    ratio: str = Field(default="1:1", max_length=8)
    n: int = Field(default=1, ge=1, le=image_providers.H3_MAX_N)
    optimizer: bool = False
    seed: int | None = Field(default=None, ge=0, le=2**31 - 1)
    reference: dict | None = None
    # With a reference: a PNG (data: address) of its shape, white where the picture is drawn
    # anew. Everything else of it stays. ``model`` is then who draws it, "" = the best that works.
    mask: str = ""
    # Civitai only: which Buzz pays ("blue" | "yellow"); "" = let Civitai choose.
    currency: str = Field(default="", max_length=16)
    # The form's whole count when the page splits it into one job per picture (the image
    # server): recorded as the last generation's count. Never changes what this job makes.
    count: int | None = Field(default=None, ge=1, le=20)
    # "Send anyway": the page's box under a prompt that is over the chosen provider's
    # limit. Lifts that limit only; PROMPT_MAX, the guard and every other check stay.
    allow_long: bool = False
    # The image server only (and only one that takes them, see _server_supports):
    # what the picture must not show, the number of steps and the CFG scale.
    # Empty / None = the workflow's own default.
    negative: str = Field(default="", max_length=NEGATIVE_MAX)
    steps: int | None = Field(default=None, ge=1, le=200)
    cfg: float | None = Field(default=None, gt=0, le=30)


class PictureIn(BaseModel):
    """Which picture is meant: a reference as /generate takes it; an upload without its data."""
    reference: dict


class DraftIn(BaseModel):
    """The Studio form as the page keeps it. Every field is bounded; unknown fields are dropped."""
    v: int = 1
    provider: str = Field(default="", max_length=64)
    model: str = Field(default="", max_length=200)
    prompt: str = Field(default="", max_length=PROMPT_MAX + 400)
    ratio: str = Field(default="1:1", max_length=16)
    seed: str = Field(default="", max_length=12)
    n: int = Field(default=1, ge=1, le=20)
    optimizer: bool = False
    negative: str = Field(default="", max_length=NEGATIVE_MAX)
    steps: str = Field(default="", max_length=4)
    cfg: str = Field(default="", max_length=6)
    rev: int = Field(default=0, ge=0, le=2**53)


#: "Delete by age": how far back from NOW (the server's clock) each scope reaches.
SINCE_SECONDS = {"all": None, "hour": 3600, "day": 86400}


class ClearIn(BaseModel):
    # Either "this picture and everything after it" (id + order) or "everything from the
    # last hour/day/all" (since) - never both, never neither.
    id: str | None = Field(default=None, min_length=32, max_length=32)
    order: str | None = Field(default=None, pattern=r"^(newest|oldest)$")   # with id: the page's order, never a guess
    since: str | None = Field(default=None, pattern=r"^(all|hour|day)$")
    dry_run: bool = False
    expect: int | None = Field(default=None, ge=0)   # the dry run's count the person confirmed


def _clear_rows(rows: list[dict], iid: str, order: str) -> tuple[list[dict], list[dict]] | None:
    """(kept, removed) for "this picture and everything after it" in ``order``.
    ``rows`` is the ledger, oldest first. None when ``iid`` is not in it."""
    idx = next((i for i, r in enumerate(rows) if r.get("id") == iid), None)
    if idx is None:
        return None
    if order == "oldest":                 # shown oldest first: "down" is newer
        return rows[:idx], rows[idx:]
    return rows[idx + 1:], rows[:idx + 1]  # shown newest first: "down" is older


def _created(row: dict) -> datetime | None:
    try:
        d = datetime.fromisoformat(str(row.get("created_at") or ""))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def _clear_since(rows: list[dict], since: str, now: datetime | None = None) -> list[dict]:
    """The rows made within ``since`` of now (``all`` = every row). A row whose time cannot
    be read is only removed by ``all``."""
    secs = SINCE_SECONDS[since]
    if secs is None:
        return list(rows)
    cutoff = (now or datetime.now(UTC)).timestamp() - secs
    return [r for r in rows if (d := _created(r)) is not None and d.timestamp() >= cutoff]


def _rewrite_without(ids: set[str]) -> None:
    """Drop ``ids`` from the ledger as it is NOW (a picture stored since the caller looked stays)."""
    with _lock:
        _rewrite_ledger([r for r in _read_ledger(for_write=True) if r.get("id") not in ids])


def _rewrite_ledger(rows: list[dict]) -> None:
    tmp = _ledger().with_name(_ledger().name + ".tmp")
    tmp.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
    os.replace(tmp, _ledger())


def _check_length(prompt: str, res: image_providers.Resolved, allow_long: bool = False) -> int:
    """422 when ``prompt`` is longer than the chosen provider takes, unless the request
    says "Send anyway" (``allow_long``; _check_prompt has already held it to PROMPT_MAX).
    Returns how many characters the provider will NOT get (0 when it gets them all)."""
    limit = image_providers.prompt_max(res.preset.shape, res.model)
    if len(prompt) <= limit:
        return 0
    if not allow_long:
        raise HTTPException(
            422, f"The prompt is {len(prompt)} characters; {res.preset.label} takes {limit}")
    if image_providers.prompt_over(res.preset.shape, res.model) == "cut":
        return len(prompt) - limit
    return 0


def _check_prompt(raw: str) -> str:
    """The trimmed prompt, or an HTTPException: empty / too long / a hard-line refusal.
    Runs before any provider or key lookup so a refusal never reaches a metered API
    (adult-only; no sexual imagery of real people), with the chat path's own message."""
    prompt = raw.strip()
    if not prompt:
        raise HTTPException(422, "Write a prompt first")
    if len(prompt) > PROMPT_MAX:
        # The hard bound: no provider in image_providers takes more, and "Send anyway"
        # does not lift it.
        raise HTTPException(
            422, f"The prompt is {len(prompt)} characters; Image Studio sends at most "
                 f"{PROMPT_MAX}, even with Send anyway")
    try:
        image_guard.check_prompt(prompt)
    except image_guard.ImageGuardError as e:
        raise HTTPException(422, e.message) from None
    return prompt


async def _pick(body, request: Request) -> tuple[str, image_providers.Resolved, str]:
    """Provider, access check, model and key for a Generate / Estimate request:
    ``(provider id, resolved call, ratio)`` or an HTTPException."""
    from app import policy
    principal = policy.of(request).principal
    providers, default = _provider_rows(principal)
    pid = (body.provider or default).strip().lower()
    if not pid:
        if not providers:
            raise HTTPException(403, "Your profile type can't use the image generators here. Ask the Owner.")
        raise HTTPException(
            409, "No image provider has an API key yet (Settings → AI & Connections → Image generation)")
    if pid == SERVER_PROVIDER_ID:
        # The image server is not an API provider: no host, no model id, no key.
        if not image_access.allows_server(principal):
            raise HTTPException(403, NOT_ALLOWED.format(label="Image server"))
        ratio = body.ratio.strip()
        if ratio and not image_jobs._RATIO_RE.match(ratio):
            raise HTTPException(422, "The aspect ratio must look like 16:9")
        if not SETTINGS.image_server_url:
            raise HTTPException(
                409, "The image server is not set up yet "
                     "(Settings → AI & Connections → Image generation)")
        return pid, None, ratio
    preset = image_providers.PRESET_BY_ID.get(pid)
    if preset is None:
        raise HTTPException(422, "Unknown image provider")
    if not image_access.allows(principal, preset.access):
        raise HTTPException(403, NOT_ALLOWED.format(label=preset.label))
    model = body.model.strip()
    if preset.shape == "civitai":
        try:
            model = await image_providers.civitai_model(model or preset.model)
        except ValueError as e:
            raise HTTPException(422, str(e)) from None
    elif model and not MODEL_RE.match(model):
        raise HTTPException(422, "That model name is not valid")
    ratio = body.ratio.strip()
    if ratio and not image_jobs._RATIO_RE.match(ratio):
        # ImageSpec would raise ValueError later -- a 500, not a 422.
        raise HTTPException(422, "The aspect ratio must look like 16:9")
    res = _resolved(pid, model)
    if res is None:
        raise HTTPException(
            409, "That provider has no API key yet (Settings → AI & Connections → Image generation)")
    return pid, res, ratio


def _currency(body) -> str | None:
    """The Buzz type a Civitai request asks for: blue, yellow, or None (Civitai chooses).
    Other providers ignore it, but a value that is neither is refused for everyone."""
    value = (body.currency or "").strip().lower()
    if value and value not in image_providers.CIVITAI_CURRENCIES:
        raise HTTPException(422, "Pick blue or yellow Buzz")
    return value or None


#: A balance check hits Civitai with the Owner's key: at most one per owner every few seconds.
BALANCE_MIN_GAP_S = 5.0
_balance_last: dict[str, float] = {}
_balance_lock = threading.Lock()


def _balance_gap_ok(owner: str | None) -> bool:
    now = time.monotonic()
    key = owner or ""
    with _balance_lock:
        last = _balance_last.get(key)
        if last is not None and now - last < BALANCE_MIN_GAP_S:
            return False
        _balance_last[key] = now
        if len(_balance_last) > 256:
            for k in [k for k, t in _balance_last.items() if now - t > 60]:
                del _balance_last[k]
    return True


def _civitai_gate(request: Request) -> None:
    """403 unless the caller's profile type may use Civitai."""
    from app import policy
    preset = image_providers.PRESET_BY_ID["civitai"]
    if not image_access.allows(policy.of(request).principal, preset.access):
        raise HTTPException(403, NOT_ALLOWED.format(label=preset.label))



# --------------------------------------------------------------------------- #
# The image server: one render, one workflow
# --------------------------------------------------------------------------- #

_server_client: image_jobs.ImageServer | None = None


def _server() -> image_jobs.ImageServer:
    """The one client for the image server, built the way ``main._image_server()``
    builds it. There is no second MCP client here: a test hands this function a
    client with a transport (or a fake) instead."""
    global _server_client
    url = SETTINGS.image_server_url
    c = _server_client
    if c is None or c.url != url:
        c = image_jobs.ImageServer(url, client_name="dispatch")
        _server_client = c
    return c


async def _generate_server(body: GenerateIn, prompt: str, ratio: str,
                           request: Request) -> dict:
    """One picture from the image server, with the workflow the picker chose."""
    workflow = (body.model or "").strip()
    if not workflow or not WORKFLOW_RE.match(workflow):
        raise HTTPException(422, "That workflow name is not valid")
    over = len(prompt) > image_jobs.MAX_PROMPT_CHARS
    # Over our usual cap, the whole text goes out only on "Send anyway" and only over the
    # server's web API (its own answer decides); the older job queue builds an ImageSpec,
    # which never takes more than MAX_PROMPT_CHARS.
    if over and not (body.allow_long and await _server_is_v1()):
        raise HTTPException(
            422, f"The prompt is {len(prompt)} characters; the image server takes "
                 f"{image_jobs.MAX_PROMPT_CHARS}")
    if body.reference:
        raise HTTPException(422, "The image server does not take a reference image")
    owner = _owner_of(request)
    refusal = _take_slot(owner)
    if refusal:
        raise HTTPException(429, refusal)
    # Admitted: these are now the last generation's settings.
    await asyncio.to_thread(_remember_last, body, prompt, SERVER_PROVIDER_ID, ratio, owner)
    notes: list[str] = []
    try:
        if await _server_is_v1():
            got = await _render_server_v1(body, prompt, workflow, ratio)
            notes = got.notes
            negative = body.negative.strip()
            extra = {k: v for k, v in (
                ("size", got.size), ("negative", negative),
                ("steps", body.steps), ("cfg", body.cfg)) if v}
            # The seed the server really used (a random one when none was asked for).
            seed = got.seeds[0] if got.seeds else body.seed
            rows = await asyncio.to_thread(
                _store, got.blobs[:1], prompt, SERVER_PROVIDER_ID, workflow, ratio,
                seed, bool(body.optimizer), False, owner, None, extra)
        else:
            blobs = await _render_server(prompt, workflow, ratio)
            rows = await asyncio.to_thread(
                _store, blobs, prompt, SERVER_PROVIDER_ID, workflow, ratio,
                None, False, False, owner, None)
    finally:
        _free_slot(owner)
    out = {"images": [_public_row(r) for r in rows], "asked": 1}
    if notes:
        out["notes"] = notes
    return out


def _set_server_state(v1: bool, facts: dict | None = None) -> None:
    facts = facts or {}
    _server_state.update(
        url=SETTINGS.image_server_url, v1=v1, at=time.monotonic(),
        options=bool(v1 and facts.get("options")),
        read_timeout_s=facts.get("read_timeout_s") or image_server_api.READ_TIMEOUT_DEFAULT_S)


async def _learn_server() -> bool:
    """Ask the image server what it can render over its web API and remember the
    answer. True when it has that API (the workflow list is then replaced by its
    own), False when it only has the job queue. Raises ServerError when it cannot
    be asked: nothing is remembered then."""
    global _workflows
    doc = await image_server_api.models(_gallery_base())
    if doc is None:
        _set_server_state(False)
        return False
    _workflows = _safe_thumbs(image_server_api.workflow_rows(doc))
    _set_server_state(True, image_server_api.server_facts(doc))
    return True


async def _server_is_v1() -> bool:
    """Does the configured image server have the web API? The remembered answer
    while it holds (see SERVER_RECHECK_S), else one question. A server that
    cannot be asked right now is treated as job-queue only, and asked again next
    time."""
    st = _server_state
    if st["url"] == SETTINGS.image_server_url and st["v1"] is not None:
        if st["v1"] or time.monotonic() - st["at"] < SERVER_RECHECK_S:
            return bool(st["v1"])
    try:
        return await _learn_server()
    except image_server_api.ServerError:
        return False


def _safe_thumbs(rows: list[dict]) -> list[dict]:
    """The rows, each keeping its preview path only when it is one the thumbnail
    route would serve."""
    for row in rows:
        if row.get("thumb") and not _safe_thumb_path(row["thumb"]):
            row["thumb"] = ""
    return rows


def _server_refusal(e: image_server_api.ServerError) -> HTTPException:
    """The image server's refusal of a render, as this app's error."""
    if e.timeout:
        return HTTPException(504, "The image server did not finish the picture in time")
    if e.status == 0:
        return HTTPException(502, e.message)
    msg = e.message
    if e.code in ("insufficient_vram", "multi_gpu_required"):
        msg += " The server option that fits the GPU to this workflow can fix that."
    headers = None
    if e.retry_after_s > 0:
        wait = max(1, int(e.retry_after_s + 0.999))
        msg += f" Try again in about {wait} seconds."
        headers = {"Retry-After": str(wait)}
    if e.status == 429:
        return HTTPException(429, msg, headers=headers)
    if e.status == 503:
        return HTTPException(
            409, "The image server cannot start a render right now: " + msg, headers=headers)
    if e.status in (400, 404, 422):
        return HTTPException(422, msg)
    return HTTPException(502, msg)


async def _render_server_v1(body: GenerateIn, prompt: str, workflow: str,
                            ratio: str) -> image_server_api.Rendered:
    """One picture over the image server's web API, with every setting the form
    holds. One blocking call, sent once."""
    row = next((w for w in _workflows if w.get("name") == workflow), None)
    if row is None:
        raise HTTPException(422, "That workflow is not on the image server")
    req = image_server_api.render_body(
        workflow=workflow, prompt=prompt, ratio=ratio, row=row,
        negative=body.negative.strip(), seed=body.seed, steps=body.steps, cfg=body.cfg,
        enhance=bool(body.optimizer), client=SERVER_CLIENT_TAG)
    try:
        got = await image_server_api.render(
            _gallery_base(), req, timeout=float(_server_state["read_timeout_s"]))
    except image_server_api.ServerError as e:
        raise _server_refusal(e) from None
    blob = got.blobs[0]
    if not any(blob.startswith(magic) for magic, _ in image_jobs._MAGIC):
        raise HTTPException(502, "The image server sent something that is not a picture")
    return got


async def _render_server(prompt: str, workflow: str, ratio: str) -> list[bytes]:
    """One render from the image server. The submit happens ONCE: a refused or
    uncertain submit is never repeated (a second submit is a second render on a
    shared GPU that nothing would ever poll)."""
    server = _server()
    try:
        ready = await server.readiness()
    except image_jobs.ImageJobError:
        ready = None
    if ready is not None and ready.blocked:
        raise HTTPException(
            409, "The image server cannot start a render right now: "
                 + (ready.detail or ready.reason))
    spec = image_jobs.ImageSpec(prompt=prompt, workflow=workflow, ratio=ratio,
                                 backend="server")
    try:
        res = await server.enqueue(spec)
    except image_jobs.ImageJobError as e:
        # "uncertain" means the request left this box and no answer came back: we
        # do not know whether the rig acted on it, so we do not submit again.
        raise HTTPException(502, e.message) from None
    files_rel = res.files_rel
    if not files_rel:
        deadline = time.monotonic() + SERVER_WAIT_S
        while True:
            if time.monotonic() >= deadline:
                with contextlib.suppress(Exception):
                    await server.cancel(res.job_id)
                raise HTTPException(
                    504, "The image server did not finish the picture in time")
            await asyncio.sleep(SERVER_POLL_S)
            try:
                poll = await server.poll(res.job_id)
            except image_jobs.ImageJobError as e:
                raise HTTPException(502, e.message) from None
            if poll.files_rel:
                files_rel = poll.files_rel
                break
            if poll.done or poll.error:
                raise HTTPException(
                    502, poll.error or "The image server could not make that picture")
    try:
        blob = await server.fetch(files_rel)
    except image_jobs.ImageJobError as e:
        raise HTTPException(502, e.message) from None
    return [blob]


# --------------------------------------------------------------------------- #
# Edits: a painted part of a picture drawn anew (edits.py)
# --------------------------------------------------------------------------- #


async def _fetch_drawn(files_rel: str) -> bytes:
    return await _server().fetch(files_rel)


def _store_edit(j: dict, blob: bytes) -> None:
    from PIL import Image
    size = "x".join(map(str, Image.open(io.BytesIO(blob)).size))
    _store([blob], j["prompt"], j["provider"], j["way"], "", j["seed"] if j["provider"] == SERVER_PROVIDER_ID else None,
           False, False, j["owner"], None,
           {"size": size, "edit_id": j["id"], "model_name": j["way_name"], "before": j["before"],
            "instead_of": j.get("instead_of") or ""})


EDITS = Edits(folder=lambda: _dir() / "edits", base=lambda: _gallery_base(), client=SERVER_CLIENT_TAG,
              fetch=_fetch_drawn, resolve=lambda pid, model: _resolved(pid, model), store=_store_edit,
              stored=lambda eid: any(r.get("edit_id") == eid for r in _read_ledger()),
              take_slot=_take_slot, free_slot=_free_slot)


async def _start_edit(body: GenerateIn, prompt: str, request: Request) -> dict:
    """``/generate`` with a mask."""
    if not body.reference:
        raise HTTPException(422, "Say which picture the painted part belongs to")
    pid, res, _ratio = await _pick(body, request)
    if pid == SERVER_PROVIDER_ID:
        if len(prompt) > image_jobs.MAX_PROMPT_CHARS and not body.allow_long:
            raise HTTPException(422, f"The prompt is {len(prompt)} characters; the image server takes "
                                     f"{image_jobs.MAX_PROMPT_CHARS}")
    else:
        _check_length(prompt, res, body.allow_long)
    mask = body.mask.split(",", 1)[-1]
    picture = await asyncio.to_thread(_reference_bytes, body.reference, request)
    owner = _owner_of(request)
    try:
        j = await EDITS.start(
            owner=owner, provider=pid, asked=body.model.strip(), prompt=prompt, seed=body.seed, picture=picture,
            mask=base64.b64decode(mask, validate=False), before=await asyncio.to_thread(_media_of, body.reference, request),
            style=await _style_of(body.reference, picture, prompt, request))
    except Refused as e:
        raise HTTPException(e.status, e.message) from None
    except ValueError as e:             # EditError, and base64 that is none
        raise HTTPException(422, str(e)) from None
    return {"job": EDITS.public(j)}


def _row_of(ref: dict, request: Request) -> dict:
    return next((r for r in _mine(_read_ledger(), request) if r["id"] == ref.get("id")), {})


def _media_of(ref: dict, request: Request) -> str:
    """The /media address of a reference, "" for an upload."""
    return str((_row_of(ref, request) if ref.get("kind") == "result" else ref).get("url") or "")


async def _style_of(ref: dict, picture: bytes | None, prompt: str, request: Request) -> str:
    """Drawn, a photo or "" (nothing says it): by who made the picture and from which words, by the bot whose chat it is
    from, by the camera in the file, by the new words."""
    said: list[str] = []
    workflow = ""
    if ref.get("kind") == "result":
        row = await asyncio.to_thread(_row_of, ref, request)
        workflow = row.get("model") or ""
        said = [row.get("model_name") or "", row.get("prompt") or ""]
    elif ref.get("kind") == "media":
        from app import ownership, policy
        tid = str(ref.get("thread") or "")
        thread = await CTX.db.get_thread(tid)
        # Of a chat of the caller's own only: whose bot draws what is nobody else's business.
        if thread and ownership.may_see_thread(policy.of(request).principal, await CTX.db.thread_owner(tid)):
            workflow = next((b.image_workflow for b in CTX.config.load_bots() if b.id == thread.bot_id), "")
    if workflow:
        known = next((w for w in _workflows if w.get("name") == workflow), {})
        said.insert(0, " ".join([workflow, known.get("display_name") or "", known.get("description") or ""]))
    camera = picture is not None and await asyncio.to_thread(image_edits.is_photo_file, picture)
    return image_edits.style_of(*said, "photo" if camera else "", prompt)


async def _edit_sources(principal) -> list[dict]:
    """Who can draw a painted part anew right now, for this profile."""
    out: list[dict] = []
    if image_access.allows_server(principal) and SETTINGS.image_server_url:
        ways = await EDITS.ways()
        if any(w["works"] for w in ways):
            out.append({"id": SERVER_PROVIDER_ID, "label": "Image server", "price_note": "",
                        "ways": [{k: w[k] for k in ("id", "name", "style", "works")} for w in ways]})
    for preset in image_providers.PRESETS:
        res = _resolved(preset.id) if image_access.allows(principal, preset.access) else None
        if res is not None and image_providers.supports(res).get("mask"):
            out.append({"id": preset.id, "label": preset.label, "price_note": preset.price_note, "ways": []})
    return out


# --------------------------------------------------------------------------- #
# The gallery: what the image server can render, and what it drew last
# --------------------------------------------------------------------------- #


def _gallery_base() -> str:
    """The image server's own origin: the MCP address without its /mcp tail."""
    return re.sub(r"/mcp/?$", "", SETTINGS.image_server_url or "").rstrip("/")


async def _gallery_get(path: str) -> dict:
    """One read-only GET on the image server's web API. No redirect, no token."""
    base = _gallery_base()
    if not base:
        raise HTTPException(502, "The image server is not set up")
    try:
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False,
                                     timeout=httpx.Timeout(GALLERY_TIMEOUT_S)) as client:
            async with client.stream("GET", base + path, headers={"Accept": "application/json"}) as resp:
                resp.raise_for_status()
                raw = bytearray()
                async for chunk in http_body.decoded(resp):
                    raw += chunk
                    if len(raw) > GALLERY_JSON_MAX:
                        raise HTTPException(502, "The image server did not answer")
            data = json.loads(raw)
    except httpx.HTTPError:
        raise HTTPException(502, "The image server did not answer") from None
    except ValueError:
        raise HTTPException(502, "The image server did not answer") from None
    return data if isinstance(data, dict) else {}


_THUMB_CHARS = re.compile(r"\A/[A-Za-z0-9/._~?&=%+-]+\Z")


def _safe_thumb_path(u: str) -> str | None:
    """The picture path ``u`` may name, or None. A path only: no scheme, no host,
    no "..", no backslash, no "//" after the first slash, and only under the two
    places the image server keeps pictures.

    Percent-encoding is decoded before those checks, so ``%2e%2e`` cannot walk
    out of the picture area."""
    if not isinstance(u, str):
        return None
    p = u.strip()
    if not p.startswith("/") or not _THUMB_CHARS.match(p):
        return None
    from urllib.parse import unquote
    seen = p
    for _ in range(3):
        nxt = unquote(seen)
        if nxt == seen:
            break
        seen = nxt
    if ".." in seen or "\\" in seen or "://" in seen or "//" in seen[1:] or "\x00" in seen:
        return None
    if seen.startswith("/ui/api/image"):
        rest = seen[len("/ui/api/image"):]
        if rest and rest[0] not in "?/":
            return None
    elif not seen.startswith("/files/"):
        return None
    return p


async def _gallery_bytes(path: str) -> tuple[bytes, str]:
    """The bytes of one picture from the image server, and its content type.
    Read-only, no redirect, no token, and never more than one picture's worth."""
    base = _gallery_base()
    if not base:
        raise HTTPException(502, "The image server is not set up")
    try:
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False,
                                     timeout=httpx.Timeout(GALLERY_TIMEOUT_S)) as client:
            async with client.stream("GET", base + path,
                                     headers={"Accept": "image/*"}) as resp:
                if resp.status_code >= 400:
                    raise HTTPException(502, "The image server did not answer")
                ctype = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
                # Not SVG: these bytes go out from DisPatch's own origin, and an SVG opened as a
                # page runs its script there.
                if not ctype.startswith("image/") or ctype.startswith("image/svg"):
                    raise HTTPException(502, "That is not a picture")
                chunks: list[bytes] = []
                total = 0
                async for chunk in http_body.decoded(resp):
                    total += len(chunk)
                    if total > THUMB_MAX_BYTES:
                        raise HTTPException(502, "That picture is too large")
                    chunks.append(chunk)
                return b"".join(chunks), ctype
    except httpx.HTTPError:
        raise HTTPException(502, "The image server did not answer") from None


def _overlay_previews(rows: list[dict], previews: dict) -> None:
    """Give each row the small thumbnail (and the preview state) the image
    server's preview list holds for it. A row the list does not name is left as
    it is."""
    by_name = {r["name"]: r for r in rows}
    for p in (previews.get("previews") or []):
        if not isinstance(p, dict):
            continue
        row = by_name.get(str(p.get("workflow") or p.get("name") or "").strip())
        if row is None:
            continue
        thumb = str(p.get("thumb") or "")
        if thumb and _safe_thumb_path(thumb):
            row["thumb"] = thumb
        if p.get("state"):
            row["state"] = str(p["state"])[:24]
        row["stale"] = bool(p.get("stale"))


def _merge_workflows(meta: dict, previews: dict) -> list[dict]:
    """The image server's workflow list, merged with its preview list by name."""
    rows: dict[str, dict] = {}
    for w in (meta.get("workflows") or []):
        if not isinstance(w, dict):
            continue
        name = str(w.get("name") or "").strip()
        if not name:
            continue
        rows[name] = {"name": name, "display_name": str(w.get("display_name") or name),
                      "state": str(w.get("preview_state") or w.get("state") or ""),
                      "stale": bool(w.get("stale")), "thumb": ""}
    for p in (previews.get("previews") or []):
        if not isinstance(p, dict):
            continue
        name = str(p.get("workflow") or p.get("name") or "").strip()
        if not name:
            continue
        row = rows.get(name)
        if row is None:
            row = {"name": name, "display_name": str(p.get("display_name") or name),
                   "state": "", "stale": False, "thumb": ""}
            rows[name] = row
        if p.get("display_name"):
            row["display_name"] = str(p["display_name"])
        if p.get("state"):
            row["state"] = str(p["state"])
        row["stale"] = bool(p.get("stale"))
        thumb = str(p.get("thumb") or "")
        if thumb and _safe_thumb_path(thumb):
            row["thumb"] = thumb
    return sorted(rows.values(), key=lambda r: r["name"])


# --------------------------------------------------------------------------- #
# The image server's options: what it lets a client do to it, and each profile's pins
# --------------------------------------------------------------------------- #
# The image server lists its own options (run on another card, reset, free
# memory); this page shows them and presses them THROUGH this server, so the
# control token never reaches a browser. Who may do what:
#   see the list, keep pins   a profile that may use the image server here
#   press an option           that, AND the permission to manage connections
#                             (an option restarts a render backend other people
#                             share, so it is a connection-manager action)
# Pins are a profile's own shortcuts: one small file per profile
# (``option-pins-<profile id>.json``), read and written only for the session's
# own profile.

PINS_MAX = 12
OPTIONS_CACHE_S = 5.0
_options_cache: dict[str, Any] = {"url": "", "at": 0.0, "doc": None}


class OptionIn(BaseModel):
    id: str = Field(min_length=1, max_length=96)
    params: dict | None = None


class PinsIn(BaseModel):
    ids: list[str] = Field(default_factory=list, max_length=64)


def _pins_path(owner: str | None) -> Path:
    if owner and _PID_RE.match(owner):
        return _dir() / f"option-pins-{owner}.json"
    return _dir() / "option-pins.json"


def _clean_pins(ids: Any) -> list[str]:
    out: list[str] = []
    for raw in ids if isinstance(ids, list) else []:
        if isinstance(raw, str) and image_server_api.OPTION_ID_RE.match(raw) and raw not in out:
            out.append(raw)
    return out


def _read_pins(owner: str | None) -> list[str]:
    try:
        data = json.loads(_pins_path(owner).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return _clean_pins(data.get("ids") if isinstance(data, dict) else None)[:PINS_MAX]


def _write_pins(owner: str | None, ids: list[str]) -> None:
    dest = _pins_path(owner)
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f"{dest.name}.{uuid.uuid4().hex}.tmp")
    try:
        tmp.write_text(json.dumps({"v": 1, "ids": ids}), encoding="utf-8")
        os.replace(tmp, dest)
    finally:
        tmp.unlink(missing_ok=True)


def _server_user(request: Request):
    """The caller's policy view, or 403 / 502: the image server's options are for
    a profile that may use the image server here, on an install that has one."""
    from app import policy
    view = policy.of(request)
    if not image_access.allows_server(view.principal):
        raise HTTPException(403, NOT_ALLOWED.format(label="Image server"))
    if not SETTINGS.image_server_url:
        raise HTTPException(502, "The image server is not set up")
    return view


async def _options_doc(fresh: bool = False) -> dict | None:
    """The image server's options answer (None = it has no options list), asked
    at most once every few seconds however many pages are open."""
    c = _options_cache
    now = time.monotonic()
    if (not fresh and c["url"] == SETTINGS.image_server_url
            and now - c["at"] < OPTIONS_CACHE_S):
        return c["doc"]
    try:
        doc = await image_server_api.options(_gallery_base())
    except image_server_api.ServerError as e:
        raise HTTPException(502, e.message if e.status else "The image server did not answer") from None
    c.update(url=SETTINGS.image_server_url, at=time.monotonic(), doc=doc)
    return doc


def _options_reply(view, request: Request, doc: dict, rows: list[dict] | None = None) -> dict:
    """The page's options envelope: the server's rows and state, whether THIS
    profile may press them, and its pins. A row's invoke path stays here."""
    out = image_server_api.options_view(doc, rows)
    server_takes_it = out.pop("server_invokable")
    out["rows"] = [{k: v for k, v in r.items() if k != "path"} for r in out["rows"]]
    may = view.can("manage_connections")
    armed = bool(SETTINGS.image_server_control_token) or server_takes_it
    out["can_invoke"] = bool(may and armed)
    out["invoke_note"] = (
        "" if may and armed
        else "Only a profile that manages connections can use these options." if not may
        else "The image server's control token is not set on this install, "
             "so the image server will not take these from here.")
    out["available"] = True
    out["pins"] = _read_pins(_owner_of(request))
    out["pins_max"] = PINS_MAX
    return out


def _option_refusal(e: image_server_api.ServerError) -> HTTPException:
    """The image server's refusal of an option, as this app's error."""
    if e.timeout:
        return HTTPException(504, "The image server did not answer in time. "
                                  "It may still be working on it.")
    if e.status == 0:
        return HTTPException(502, e.message)
    if e.status in (401, 403):
        return HTTPException(
            403, "The image server refused: this install's control token is missing or wrong.")
    msg = e.message
    if e.retry_after_s > 0:
        msg += f" Try again in about {max(1, int(e.retry_after_s + 0.999))} seconds."
    if e.status in (404, 409):
        return HTTPException(e.status, msg)
    if e.status in (400, 422):
        return HTTPException(422, msg)
    return HTTPException(502, msg)


# --------------------------------------------------------------------------- #
# Routes
# --------------------------------------------------------------------------- #


def build(ctx):
    global CTX
    CTX = ctx
    op = [Depends(ctx.require_operator)]

    ctx.on_startup(EDITS.adopt)

    def my_edit(job_id: str, request: Request) -> dict:
        j = EDITS.get(job_id)
        if j is None or not _mine([{"owner_profile_id": j["owner"]}], request):
            raise HTTPException(404, "That edit is gone")
        return j

    @router.get("/edits", dependencies=op)
    async def edits(request: Request):
        """Who can draw a painted part of a picture anew right now, and the caller's own edits
        that are waiting, being drawn, failed or stopped."""
        from app import policy
        mine = [j for j in EDITS.all() if _mine([{"owner_profile_id": j["owner"]}], request)]
        return {"sources": await _edit_sources(policy.of(request).principal),
                "jobs": [EDITS.public(j) for j in sorted(mine, key=lambda j: j["created_at"])]}

    @router.post("/edits/who", dependencies=op)
    async def edit_who(body: PictureIn, request: Request):
        """For one picture: its style ("drawn", "photo", "" = not known) and the image server's
        workflow that "Automatic" would take for it, before the words are written."""
        from app import policy
        style = await _style_of(body.reference, None, "", request)
        way = (image_edits.choose(await EDITS.ways(), style)
               if image_access.allows_server(policy.of(request).principal) else None)
        return {"style": style, "way": way["id"] if way else ""}

    @router.post("/edits/{job_id}/cancel", dependencies=op)
    async def edit_cancel(job_id: str, request: Request):
        j = my_edit(job_id, request)
        await EDITS.cancel(j)
        return {"job": EDITS.public(j)}

    @router.post("/edits/{job_id}/retry", dependencies=op)
    async def edit_retry(job_id: str, request: Request):
        j = my_edit(job_id, request)
        try:
            await EDITS.retry(j)
        except Refused as e:
            raise HTTPException(e.status, e.message) from None
        return {"job": EDITS.public(j)}

    @router.delete("/edits/{job_id}", dependencies=op)
    async def edit_dismiss(job_id: str, request: Request):
        j = my_edit(job_id, request)
        await EDITS.cancel(j)
        await asyncio.to_thread(EDITS.forget, j["id"])
        return {"ok": True}

    @router.get("/edits/{edit_id}/before", dependencies=op)
    async def edit_before(edit_id: str, request: Request):
        """The uploaded picture a finished edit of the caller's own began with."""
        rows = _mine(await asyncio.to_thread(_read_ledger), request)
        path = EDITS.picture_of(edit_id) if any(r.get("edit_id") == edit_id for r in rows) else None
        if path is None:
            raise HTTPException(404, "That picture is gone")
        return FileResponse(path, headers={"Cache-Control": "private, max-age=3600"})

    @router.get("/state", dependencies=op)
    async def state(request: Request):
        from app import policy
        if SETTINGS.image_server_url and _server_state.get("v1") is None:
            # Learn what the image server can do in the background (it may be slow or away):
            # the page's "Send anyway" for it follows the answer from the next load on.
            asyncio.get_running_loop().create_task(_server_is_v1())
        if SETTINGS.image_server_url and not EDITS.asked():
            asyncio.get_running_loop().create_task(EDITS.ways())
        providers, default = _provider_rows(policy.of(request).principal)
        rows = _mine(await asyncio.to_thread(_read_ledger), request)
        days: dict[str, int] = {}
        for r in rows:
            days[r.get("day", "")] = days.get(r.get("day", ""), 0) + 1
        recent_days = [{"day": d, "count": c} for d, c in sorted(days.items(), reverse=True)[:7]]
        return {
            "providers": providers, "default": default,
            # True only when the who-may-make-pictures matrix removed every provider
            # (not when keys are merely missing).
            "blocked": not providers,
            "ratios": list(image_providers.MINIMAX_RATIOS),
            "prompt_max": PROMPT_MAX,
            "today": _today(), "today_count": days.get(_today(), 0),
            "days": recent_days, "total": len(rows),
            "prompts": await asyncio.to_thread(_recent_prompts, _owner_of(request)),
            "busy": bool(_inflight),
            "in_flight": _inflight.get(_owner_of(request) or "", 0), "max_in_flight": MAX_PER_PROFILE,
            "profile_key": _profile_key(_owner_of(request)),
            # Today's use against the daily caps for paid providers (this profile's own; the
            # notice is non-empty from 80% of a cap).
            "spend": await asyncio.to_thread(image_spend.usage_for, _owner_of(request)),
            # "Clear from here down" is offered only to a profile that may delete.
            "can_clear": policy.of(request).can("manage_history"),
            # The empty state's "Set up image generation" opens Settings -> AI & Connections;
            # offered only to a profile that may change it.
            "can_configure": policy.of(request).can("manage_connections"),
            # "Send to chat" posts through /api/inject (manage_agents): offered only to a
            # profile that may (anyone else would only ever meet a 403).
            "can_send": policy.of(request).can("manage_agents"),
            # "Refresh available models" re-lists provider models: a connection-manager action.
            "can_refresh_models": policy.of(request).can("manage_connections"),
        }

    @router.get("/last", dependencies=op)
    async def last(request: Request):
        """The caller's own last generation settings (null when there is none). Keyed by the
        caller's profile: no parameter can name another profile's."""
        return {"last": await asyncio.to_thread(_read_last, _owner_of(request))}

    @router.get("/draft", dependencies=op)
    async def draft_get(request: Request):
        """The caller's own saved form (null when there is none)."""
        return {"draft": await asyncio.to_thread(_read_draft, _draft_owner(request))}

    @router.put("/draft", dependencies=op)
    async def draft_put(body: DraftIn, request: Request, pk: str = Query("", max_length=16)):
        owner = _draft_owner(request, pk)
        record = _clean_draft(body)
        if record is None:
            raise HTTPException(413, "The form is too large to keep")
        record.pop("rev", None)
        try:
            await asyncio.to_thread(_write_draft, owner, record, body.rev)
        except OSError:
            raise HTTPException(503, "The form could not be saved just now") from None
        return {"ok": True}

    @router.delete("/draft", dependencies=op)
    async def draft_delete(request: Request, pk: str = Query("", max_length=16),
                           rev: int = Query(0, ge=0, le=2**53)):
        owner = _draft_owner(request, pk)
        try:
            await asyncio.to_thread(_write_draft, owner, None, rev)
        except OSError:
            raise HTTPException(503, "The form could not be saved just now") from None
        return {"ok": True}

    @router.post("/models/refresh", dependencies=op)
    async def models_refresh(request: Request):
        """Re-list the models of the image providers the caller may use."""
        from app import policy
        if not policy.of(request).can("manage_connections"):
            raise HTTPException(403, "Only a profile that manages connections can refresh the model lists")
        principal = policy.of(request).principal
        # Only providers that are set up: an unconfigured one is not a failure of the refresh.
        ids = [p.id for p in image_providers.PRESETS
               if image_access.allows(principal, p.access) and _resolved(p.id) is not None]
        sem = asyncio.Semaphore(2)

        async def one(pid: str) -> dict:
            async with sem:
                try:
                    return await model_catalog.refresh_image(pid)
                except Exception:   # the catalog never raises; belt and braces
                    log.exception("image model refresh failed for %s", pid)
                    return {"models": [], "source": "documented", "error": "refresh failed"}

        entries = await asyncio.gather(*(one(i) for i in ids))
        results = {i: {"source": e.get("source", ""), "count": len(e.get("models") or []),
                       "error": e.get("error"), "cached": bool(e.get("cached"))}
                   for i, e in zip(ids, entries, strict=True)}
        providers, default = _provider_rows(principal)
        return {"providers": providers, "default": default, "results": results}

    @router.get("/images", dependencies=op)
    async def images(request: Request, limit: int = Query(60, ge=1, le=200)):
        rows = _mine(await asyncio.to_thread(_read_ledger), request)
        return {"images": [_public_row(r) for r in rows[-limit:]]}   # newest last

    @router.post("/generate", dependencies=op)
    async def generate(body: GenerateIn, request: Request):
        prompt = _check_prompt(body.prompt)
        if body.mask:
            return await _start_edit(body, prompt, request)
        pid, res, ratio = await _pick(body, request)
        if pid == SERVER_PROVIDER_ID:
            return await _generate_server(body, prompt, ratio, request)
        cut = _check_length(prompt, res, body.allow_long)
        currency = _currency(body) if res.preset.shape == "civitai" else None
        caps = image_providers.supports(res)
        n = min(body.n, caps["max_n"])
        wants_ref = bool(body.reference)
        if wants_ref and not caps["reference"]:
            raise HTTPException(422, "This provider does not take a reference image")
        reference = _reference_data_url(body.reference, request) if wants_ref else None
        owner = _owner_of(request)
        spec = image_jobs.ImageSpec(prompt=prompt, ratio=ratio, backend="api")
        refusal = _take_slot(owner)
        if refusal:
            raise HTTPException(429, refusal)
        held = None
        try:
            # The daily spend cap: reserved BEFORE any provider call (a refusal buys nothing and is
            # not the "last generation"); given back below only when the provider refuses the request.
            try:
                held = await _reserve_spend(pid, res, spec, n, currency, owner)
            except image_spend.SpendRefused as e:
                raise HTTPException(429, e.message) from None
            await asyncio.to_thread(_remember_last, body, prompt, pid, ratio, owner)   # admitted
            try:
                blobs = await image_providers.generate_batch(
                    res, spec, n=n,
                    seed=body.seed if caps["seed"] else None,
                    optimizer=bool(body.optimizer and caps["optimizer"]),
                    reference=reference, currency=currency)
            except image_jobs.ImageJobError as e:
                if held is not None and getattr(e, "unbilled", False):
                    held.release()      # the provider refused the request itself: nothing was bought
                raise HTTPException(502, e.message) from None
            if held is not None:
                held.adjust(held.amount * len(blobs) / max(1, n))   # a short batch costs less
                held.commit()
            rows = await asyncio.to_thread(
                _store, blobs, prompt, pid, res.model, ratio,
                body.seed if caps["seed"] else None,
                bool(body.optimizer and caps["optimizer"]), wants_ref, owner, currency,
                # The history keeps the whole prompt; the row says how much of it the provider got.
                {"prompt_sent": len(prompt) - cut} if cut else None)
        finally:
            # Any other failure (a timeout, a lost download, a cancel) may already have been billed by
            # the provider, so the reservation stays counted.
            _free_slot(owner)
        out = {"images": [_public_row(r) for r in rows], "asked": n}
        if cut:
            # Said plainly, so a picture made from part of the prompt is not taken for the whole.
            out["prompt_cut"] = {"sent": len(prompt) - cut, "of": len(prompt)}
        if held is not None and held.notice:
            out["spend_notice"] = held.notice
        return out

    @router.post("/estimate", dependencies=op)
    async def estimate(body: GenerateIn, request: Request):
        """Civitai's own Buzz price for a Generate body. Information only: no slot, no
        ledger row, no file; the same guard and access checks as /generate."""
        prompt = _check_prompt(body.prompt)
        pid, res, ratio = await _pick(body, request)
        if pid == SERVER_PROVIDER_ID:
            raise HTTPException(422, "No estimate for this provider")
        _check_length(prompt, res, body.allow_long)
        if res.preset.shape != "civitai":
            raise HTTPException(422, "No estimate for this provider")
        currency = _currency(body)
        n = min(body.n, image_providers.supports(res)["max_n"])
        spec = image_jobs.ImageSpec(prompt=prompt, ratio=ratio, backend="api")
        try:
            buzz = await image_providers.estimate_civitai(res, spec, n=n, currency=currency)
        except image_jobs.ImageJobError as e:
            raise HTTPException(502, e.message) from None
        return {"buzz": buzz, "n": n}

    @router.get("/civitai/balance", dependencies=op)
    async def civitai_balance(request: Request):
        """The Civitai account's Buzz by type. The button is the refresh, so nothing is
        cached here; a per-owner minimum gap keeps a held-down button off Civitai."""
        _civitai_gate(request)
        res = _resolved("civitai")
        if res is None:
            raise HTTPException(
                409, "That provider has no API key yet (Settings → AI & Connections → Image generation)")
        if not _balance_gap_ok(_owner_of(request)):
            raise HTTPException(429, "Wait a few seconds before checking the Buzz balance again")
        try:
            balances = await image_providers.civitai_balance(res)
        except image_jobs.ImageJobError as e:
            if e.code == "scope":
                return {"balances": None, "scope_missing": True,
                        "help_url": "https://civitai.com/user/account"}
            raise HTTPException(502, e.message) from None
        return {"balances": balances, "checked": datetime.now(UTC).isoformat(timespec="seconds")}

    @router.get("/civitai/models", dependencies=op)
    async def civitai_models(request: Request, sort: str = "week", q: str = "",
                             fresh: bool = False):
        """Popular Civitai checkpoints (public list, no key needed) to pick a model from.
        ``q`` keeps only models whose name holds every word of it."""
        _civitai_gate(request)
        if sort not in image_providers.CIVITAI_SORTS:
            raise HTTPException(422, "Pick top this week, top this month, highest rated or newest")
        try:
            rows = await image_providers.civitai_top_models(sort, query=q, fresh=fresh)
        except image_jobs.ImageJobError as e:
            raise HTTPException(502, e.message) from None
        return {"models": rows, "sort": sort, "q": image_providers.browse_query(q)}

    @router.post("/clear", dependencies=op)
    async def clear(body: ClearIn, request: Request):
        from app import policy
        if not policy.of(request).can("manage_history"):
            raise HTTPException(403, "Your profile cannot delete pictures")
        by_age = body.since is not None
        if by_age == (body.id is not None or body.order is not None):
            raise HTTPException(422, "Give either a picture id with its order, or a time range")
        if not by_age and (body.id is None or body.order is None):
            raise HTTPException(422, "A picture id needs the page's order")
        if body.id is not None and not IMAGE_ID_RE.match(body.id):
            raise HTTPException(422, "That is not a picture id")
        rows = await asyncio.to_thread(_read_ledger)
        # The caller's own pictures only: "this one and everything after it" in the
        # order the caller's page shows them. Everyone else's rows are kept untouched.
        mine = _mine(rows, request)
        if by_age:
            removed = _clear_since(mine, body.since)
        else:
            split = _clear_rows(mine, body.id, body.order)
            if split is None:
                raise HTTPException(404, "That picture is already gone")
            _kept_mine, removed = split
        gone = {id(r) for r in removed}
        kept = [r for r in rows if id(r) not in gone]
        urls = [str(r.get("url") or "") for r in removed]
        in_chat = await ctx.db.media_urls_in_messages(urls)
        still_used = in_chat | {str(r.get("url") or "") for r in kept}
        if body.dry_run:
            return {"count": len(removed), "in_chat": len(in_chat), "dry_run": True}
        if body.expect is not None and body.expect != len(removed):
            raise HTTPException(409, "The pictures changed since you confirmed; count again")
        await asyncio.to_thread(_rewrite_without, {str(r.get('id')) for r in removed})
        for r in removed:
            if r.get("edit_id"):
                EDITS.forget(r["edit_id"])
        files = 0
        for url in dict.fromkeys(urls):
            m = MEDIA_URL_RE.match(url)
            path = _media_file(m.group(1)) if m and url not in still_used else None
            if path is not None:
                with contextlib.suppress(OSError):
                    path.unlink()
                    files += 1
        log.info("image studio: cleared %d picture(s) (%d file(s); %d kept for chats)",
                 len(removed), files, len(in_chat))
        return {"deleted": len(removed), "files": files, "in_chat": len(in_chat)}

    @router.get("/chat-images", dependencies=op)
    async def chat_images(request: Request, limit: int = Query(48, ge=1, le=120)):
        from app import policy
        # 4.0: the caller's OWN chats only (before 4.0 every thread in the house).
        threads = await ctx.db.all_threads(include_archived=False,
                                           principal=policy.of(request).principal)
        threads.sort(key=lambda t: t.updated_at, reverse=True)
        out: list[dict] = []
        seen: set[str] = set()
        for th in threads[:15]:
            msgs, _more = await ctx.db.list_messages(th.id, limit=40)
            for m in reversed(msgs):                       # newest first
                cands = [m.media_url or "", *_MEDIA_IN_TEXT.findall(m.content or "")]
                for url in cands:
                    mm = MEDIA_URL_RE.match(url)
                    if not mm or url in seen or not _MEDIA_IN_TEXT.fullmatch(url):
                        continue
                    seen.add(url)
                    out.append({"url": url, "thread_id": th.id,
                                "thread": th.title or "", "created_at": m.created_at})
        out.sort(key=lambda r: r["created_at"], reverse=True)
        return {"images": out[:limit]}

    @router.get("/targets", dependencies=op)
    async def targets(request: Request):
        from app import characters, policy
        pr = policy.of(request).principal
        # 4.0: the caller's OWN chats, with characters the caller may use (before 4.0 every
        # thread title and character in the house reached any Member who may make pictures).
        threads = await ctx.db.all_threads(include_archived=False, principal=pr)
        threads = [t for t in threads if characters.may_use_id(t.bot_id, pr)]
        threads.sort(key=lambda t: t.updated_at, reverse=True)
        bots = [b for b in ctx.config.load_bots() if characters.may_use(b, pr)]
        names = {b.id: b.name for b in bots}
        # "Set as bot avatar" lists only the bots whose picture the caller may change: the
        # caller's own (through /api/me/characters/{id}/avatar) and, for a character manager,
        # the household ones (/api/bots/{id}/avatar).
        manage = policy.of(request).can("manage_characters")
        own = policy.of(request).can("create_characters")
        pickable = [b for b in bots if (b.scope == "personal" and b.owner_profile == pr.profile_id and own)
                    or (b.scope != "personal" and manage)]
        return {
            "threads": [{"id": t.id, "title": t.title or "", "bot_id": t.bot_id,
                         "bot": names.get(t.bot_id, t.bot_id)} for t in threads[:60]],
            "bots": [{"id": b.id, "name": b.name, "personal": b.scope == "personal"} for b in pickable],
        }

    @router.get("/workflows", dependencies=op)
    async def workflows(request: Request):
        """What the image server can render. The Owner and the names the Owner
        ticked only; the browser never learns the image server's own address."""
        global _workflows
        from app import policy
        principal = policy.of(request).principal
        if not image_access.allows_server(principal):
            raise HTTPException(403, NOT_ALLOWED.format(label="Image server"))
        if not SETTINGS.image_server_url:
            raise HTTPException(502, "The image server is not set up")
        try:
            v1 = await _learn_server()
        except image_server_api.ServerError:
            v1 = False          # cannot be asked that way right now: the old lists decide
        if v1:
            # The model list names each workflow's full-size preview; the preview
            # list, when the server has one, names a small thumbnail of it.
            _overlay_previews(_workflows,
                              await image_server_api.previews(_gallery_base()) or {})
            return {"workflows": _workflows, "supports": _server_supports(),
                    "options": bool(_server_state["options"])}
        meta, previews = await asyncio.gather(
            _gallery_get("/ui/api/meta"), _gallery_get("/ui/api/previews"),
            return_exceptions=True)
        if isinstance(meta, BaseException) and isinstance(previews, BaseException):
            raise HTTPException(502, "The image server did not answer")
        rows = _merge_workflows(meta if isinstance(meta, dict) else {},
                                previews if isinstance(previews, dict) else {})
        _workflows = rows
        return {"workflows": rows}

    @router.get("/workflows/thumb", dependencies=op)
    async def workflows_thumb(request: Request, u: str = Query("", max_length=512)):
        """One picture from the image server, passed through this server: the browser
        never gets the image server's own origin."""
        from app import policy
        principal = policy.of(request).principal
        if not image_access.allows_server(principal):
            raise HTTPException(403, NOT_ALLOWED.format(label="Image server"))
        path = _safe_thumb_path(u)
        if path is None:
            raise HTTPException(422, "That is not a picture path")
        data, ctype = await _gallery_bytes(path)
        return Response(content=data, media_type=ctype or "application/octet-stream",
                        headers={"Cache-Control": "private, max-age=60"})

    @router.get("/server-options", dependencies=op)
    async def server_options(request: Request):
        """What the image server lets a client do to it, with each option's live
        state, whether this profile may press them, and this profile's pins."""
        view = _server_user(request)
        doc = await _options_doc()
        if doc is None:
            return {"available": False}
        return _options_reply(view, request, doc)

    @router.post("/server-options/invoke", dependencies=op)
    async def server_options_invoke(body: OptionIn, request: Request):
        """Press one option. The option is looked up in the server's CURRENT list
        (never built from the request), its settings are checked against what the
        row declares, and the answer is the fresh list."""
        view = _server_user(request)
        if not view.can("manage_connections"):
            raise HTTPException(
                403, "Only a profile that manages connections can use these options.")
        doc = await _options_doc(fresh=True)
        if doc is None:
            raise HTTPException(404, "The image server has no options")
        row = next((r for r in image_server_api.option_rows(doc.get("data"))
                    if r["id"] == body.id), None)
        if row is None:
            raise HTTPException(404, "The image server does not offer that option right now")
        try:
            params = image_server_api.check_params(row, body.params)
        except ValueError as e:
            raise HTTPException(422, str(e)) from None
        who = _profile_key(_owner_of(request))
        _options_cache["at"] = 0.0          # whatever happens next, the list is stale
        try:
            result = await image_server_api.invoke(
                _gallery_base(), row, params, token=SETTINGS.image_server_control_token)
        except image_server_api.ServerError as e:
            log.info("image studio: server option %s refused for profile %s (%s %s)",
                     row["id"], who, e.status, e.code or "-")
            raise _option_refusal(e) from None
        log.info("image studio: server option %s pressed by profile %s (changed=%s)",
                 row["id"], who, result["changed"])
        try:
            fresh = await _options_doc(fresh=True)
        except HTTPException:
            fresh = None
        out = (_options_reply(view, request, fresh) if fresh is not None
               else _options_reply(view, request, doc, result["rows"]))
        out.update(ok=True, changed=bool(result["changed"]), label=row["label"])
        return out

    @router.put("/server-options/pins", dependencies=op)
    async def server_options_pins(body: PinsIn, request: Request):
        """Replace the caller's own pinned options. Ids only; an id the server no
        longer offers may stay pinned (the page skips it until it is back)."""
        _server_user(request)
        ids = _clean_pins(body.ids)
        if len(ids) != len(body.ids):
            raise HTTPException(422, "That is not a list of option ids")
        if len(ids) > PINS_MAX:
            raise HTTPException(422, f"At most {PINS_MAX} options can be pinned")
        try:
            await asyncio.to_thread(_write_pins, _owner_of(request), ids)
        except OSError:
            raise HTTPException(503, "The pins could not be saved just now") from None
        return {"pins": ids}

    @router.get("/server-access", dependencies=op)
    async def server_access(request: Request):
        """Who the Owner may let use the image server. The Owner's own page only:
        one line per profile that may be named - no PIN, no hash, no address."""
        from app import policy
        principal = policy.of(request).principal
        if not principal.is_host:
            raise HTTPException(
                403, "Only the Owner decides who may use the image server.")
        stored = set(image_access.server_profiles())
        profiles = [{"id": p.id, "name": p.name, "role": p.role.value,
                     "checked": p.id in stored}
                    for p in image_access.eligible_server_profiles()]
        return {"enabled": bool(stored), "profiles": profiles}

    return router


def _store(blobs: list[bytes], prompt: str, provider: str, model: str, ratio: str,
           seed: int | None, optimizer: bool, reference: bool, owner: str | None,
           currency: str | None = None, extra: dict | None = None) -> list[dict]:
    """Write the pictures into the media store and the ledger (one row each, stamped with
    ``owner_profile_id``)."""
    from app import config

    config.MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    now = datetime.now(UTC)
    batch = uuid.uuid4().hex[:12]
    rows: list[dict] = []
    for blob in blobs:
        iid = uuid.uuid4().hex
        name = f"{iid}{image_jobs.image_suffix(blob)}"
        dest = config.MEDIA_DIR / name
        tmp = dest.with_name(dest.name + ".part")
        tmp.write_bytes(blob)
        os.replace(tmp, dest)
        rows.append({
            "id": iid, "url": f"/media/{name}", "prompt": prompt, "provider": provider,
            "model": model, "ratio": ratio, "seed": seed, "optimizer": optimizer,
            "reference": reference, "batch": batch,
            "created_at": now.isoformat(timespec="seconds"), "day": _today(),
            "owner_profile_id": owner, **({"currency": currency} if currency else {}),
            **(extra or {})})
    with _lock, _ledger().open("a", encoding="utf-8") as f:
        f.write("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
    _remember_prompt(prompt, owner)
    log.info("image studio: %d picture(s) from %s/%s", len(rows), provider, model)
    return rows
