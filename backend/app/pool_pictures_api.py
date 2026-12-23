"""Where the pictures of reaction sets and avatar sets come from (a bot's Details).

* ``GET  /api/pool-pictures/sources?bot_id=``  the household choice, what it resolves to, who pays,
                                               and each source with ``ready`` / ``counted`` / ``may_bill`` (never a key)
* ``POST /api/pool-pictures/preview``          example requests, how many to fill, the estimated cost;
                                               nothing is generated, nothing leaves the computer
* ``POST /api/pool-pictures/test``             one test picture, never stored in a pool

All are ``manage_characters`` (Admins, like the pool routes) and take no machine scope, so the
auth gate refuses every API key and only a signed-in person reaches them (``route_policy.py``).
A bot the caller may not see answers 404, as the pool routes do. The test picture goes through
``pool_pictures.make`` and is charged to the CALLER (the person who pressed pays): the caller
must be allowed to use the source, and the caller's own daily limits apply. One test picture
at a time per caller and at most one every :data:`TEST_COOLDOWN_S` seconds; on the picture
tool it takes the shared pool lock without waiting (a refill in progress answers 429) and its
failures never count toward the refill back-off.
"""
from __future__ import annotations

import asyncio
import contextlib
import threading
import time
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from . import avatar_pool, characters, config, policy, pool_guard, pool_pictures, reactions
from .api_common import fail
from .contracts.permissions import Permission

router = APIRouter()

_MANAGE = Depends(policy.require_permission(Permission.MANAGE_CHARACTERS))

#: Test pictures in flight, by caller (one at a time per person), and when each caller last
#: started one (at most one every TEST_COOLDOWN_S seconds).
_TESTS: set[str] = set()
_TESTS_LOCK = threading.Lock()
_LAST_TEST: dict[str, float] = {}
TEST_COOLDOWN_S = 5.0

_MEDIA = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
          ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif"}


class PoolPicturesIn(BaseModel):
    """A pool's prompt bank and numbers as the form holds them (not saved yet)."""
    model_config = ConfigDict(extra="forbid")

    kind: Literal["reactions", "avatar"]
    bot_id: str = Field(min_length=1, max_length=80)
    bank: dict[str, Any] | None = Field(default=None, max_length=200)
    config: dict[str, Any] | None = Field(default=None, max_length=40)


def _visible(bot_id: str, principal) -> bool:
    """The pool routes' rule (main._pool_bot_visible): a set belongs to its bot's owner."""
    b = config.resolve_bot(bot_id) if bot_id else None
    if b is None:
        return getattr(principal, "kind", "") == "open"
    return characters.may_view_item(b, principal)


def _require_bot(request: Request, bot_id: str) -> None:
    if not _visible(bot_id, policy.of(request).principal):
        raise fail(404, "bot_not_found", "Unknown bot")


def _plan(payload: PoolPicturesIn) -> dict:
    """Everything preview and test need, read from the saved pool with the form laid over it.
    BLOCKING (file reads). Raises the pool's own 400 for a bad value."""
    tool_ok = reactions.image_cli_available()
    if payload.kind == "reactions":
        try:
            bot_id = reactions.require_bot_id(payload.bot_id)
            cfg = reactions.pool_config_preview(payload.config, bot_id)
            bank = (reactions._clean_bank(payload.bank) if payload.bank is not None
                    else reactions.bank_load(bot_id))
        except reactions.ReactionError as e:
            raise fail(e.status, "pool_settings_invalid" if e.status == 400 else "bot_not_found",
                       e.message) from None
        cats = list(bank["categories"])
        samples = []
        for c in cats[:3]:
            prompt, label = reactions.compose_prompt(c, bot_id=bot_id, bank=bank)
            samples.append({"label": label, "prompt": prompt})
        source = pool_pictures.resolve_source(cfg.source, tool_ready=tool_ok)
        to_fill, per_day = reactions.fill_counts(bot_id, cfg, cats,
                                                 counted=pool_pictures.needs_confirm(source))
        style = cfg.style or bank.get("style") or ""
        workflow = cfg.workflow or bank.get("workflow") or ""
        ratio = bank.get("ratio") or "1:1"
        negative = ""
    else:
        try:
            bot_id = avatar_pool._require_bot_id(payload.bot_id)
            cfg = avatar_pool.config_preview(payload.config, bot_id)
        except avatar_pool.PoolError as e:
            raise fail(e.status, "pool_settings_invalid" if e.status == 400 else "bot_not_found",
                       e.message) from None
        if payload.bank is not None:
            bank = avatar_pool._clean_bank(payload.bank) or dict(avatar_pool._EMPTY_BANK)
        else:
            bank = avatar_pool.bank_load(bot_id)
        samples = avatar_pool.sample_prompts(bank, 3)
        source = pool_pictures.resolve_source(cfg.source, tool_ready=tool_ok)
        st = avatar_pool.load_state(bot_id)
        ready_now = len(avatar_pool.list_pairs(avatar_pool.ready_dir(bot_id)))
        to_fill = max(0, cfg.target - ready_now)
        drawn = st.drawn if st.ledger == pool_pictures.ledger_key(source) else 0
        per_day = drawn if pool_pictures.needs_confirm(source) else to_fill
        style = cfg.style or bank.get("style") or ""
        workflow = cfg.workflow or bank.get("workflow") or ""
        # A service has no face detector: its square portrait is both halves.
        ratio = (bank.get("ratio") or "1:1") if source in ("", pool_pictures.TOOL) else "1:1"
        negative = str(bank.get("negative") or "").strip()
    payer = pool_pictures.payer_for(bot_id)
    allowed, reason = pool_pictures.verdict(source, payer, tool_ready=tool_ok)
    return {"bot_id": bot_id, "samples": samples, "to_fill": to_fill, "per_day": per_day,
            "source": source, "estimate": pool_pictures.estimate(source, to_fill),
            # may_bill: the source may bill per picture (a fill needs a confirm); with
            # estimate null it may bill but cannot be priced (a custom host).
            "may_bill": pool_pictures.needs_confirm(source),
            "allowed": allowed, "reason": reason, "payer": payer, "style": style,
            "workflow": workflow, "ratio": ratio, "negative": negative}


@router.get("/api/pool-pictures/sources", dependencies=[_MANAGE])
async def pool_picture_sources(request: Request, bot_id: str | None = Query(None, max_length=80)):
    if bot_id:
        _require_bot(request, bot_id)
    return await asyncio.to_thread(pool_pictures.sources_for, bot_id)


@router.post("/api/pool-pictures/preview", dependencies=[_MANAGE])
async def pool_picture_preview(request: Request, payload: PoolPicturesIn):
    _require_bot(request, payload.bot_id)
    plan = await asyncio.to_thread(_plan, payload)
    return {k: plan[k] for k in ("samples", "to_fill", "per_day", "source", "estimate",
                                 "may_bill", "allowed", "reason")}


def _caller_key(request: Request) -> str:
    p = policy.of(request).principal
    return str(getattr(p, "profile_id", None) or getattr(p, "session_token", None) or "open")


def _make_one(plan: dict, payer) -> tuple[bytes, str]:
    """One picture for the test route (BLOCKING): (bytes, media type). Never stored in a pool.
    ``payer`` = the caller's profile (a service is charged to and limit-checked against it).
    The tool branch runs under the pool lock (the route holds it) and never feeds the refill
    back-off: a test picture is not a refill."""
    source = plan["source"]
    if source in ("", pool_pictures.TOOL):
        guard = pool_guard.free_vram_before_mint()
        if not guard["ok"]:
            raise pool_pictures.PoolPictureError(
                pool_guard.refill_block_labels(guard)[1], "pool_source_not_ready", status=503)
        out_dir = config.REACTIONS_DIR / ".generate"
        made = pool_pictures.make(pool_pictures.TOOL, plan["samples"][0]["prompt"], plan["ratio"],
                                  payer=None, style=plan["style"], workflow=plan["workflow"],
                                  negative=plan["negative"], cli=reactions._IMAGE_CLI,
                                  out_dir=out_dir, priority=1, actor="test", tally=False)
        path = Path(made)
        try:
            return path.read_bytes(), _MEDIA.get(path.suffix.lower(), "image/png")
        finally:
            with contextlib.suppress(OSError):
                path.unlink(missing_ok=True)
    blob = pool_pictures.make(source, plan["samples"][0]["prompt"], plan["ratio"],
                              payer=payer, workflow=plan["workflow"],
                              negative=plan["negative"], priority=1)
    from . import image_jobs
    return blob, _MEDIA.get(image_jobs.image_suffix(blob), "image/png")


@router.post("/api/pool-pictures/test", dependencies=[_MANAGE])
async def pool_picture_test(request: Request, payload: PoolPicturesIn):
    _require_bot(request, payload.bot_id)
    plan = await asyncio.to_thread(_plan, payload)
    source = plan["source"]
    if not plan["samples"]:
        raise fail(400, "prompt_bank_malformed", "Malformed prompt bank")
    if not source:
        raise fail(503, "pool_source_not_ready", plan["reason"] or
                   "Choose a picture service to fill this set.")
    principal = policy.of(request).principal
    if not pool_pictures.caller_allowed(source, principal):
        raise fail(403, "pool_source_refused",
                   "This picture service cannot be used for this set: your profile may not use it.")
    # The person who presses pays: the caller's access and the caller's own daily limits.
    payer = pool_pictures.caller_profile(principal)
    ok, why = pool_pictures.ready(source, tool_ready=reactions.image_cli_available())
    if not ok:
        raise fail(503, "pool_source_not_ready", why)
    ok, why = pool_pictures.payer_allowed(source, payer)
    if not ok:
        raise fail(403, "pool_source_refused",
                   "This picture service cannot be used for this set: your profile may not use it.")
    why = await asyncio.to_thread(pool_pictures.limit_reached, source, payer)
    if why:
        raise fail(429, "pool_spend_limit", why)
    key = _caller_key(request)
    with _TESTS_LOCK:
        now = time.monotonic()
        if key in _TESTS:
            raise fail(429, "pool_test_busy", "A test picture is already being made. Wait for it.")
        if now - _LAST_TEST.get(key, -1e9) < TEST_COOLDOWN_S:
            raise fail(429, "pool_test_busy",
                       "One test picture every few seconds. Wait a moment and try again.")
        _TESTS.add(key)
        _LAST_TEST[key] = now
    try:
        if source in ("", pool_pictures.TOOL):
            # The picture tool and the GPU are the refills' too: never alongside a refill round.
            from . import main as _main
            if _main._pool_lock.locked():
                raise fail(429, "pool_test_busy",
                           "A set is being filled right now. Try the test picture when it is done.")
            async with _main._pool_lock:
                blob, media = await asyncio.to_thread(_make_one, plan, payer)
        else:
            blob, media = await asyncio.to_thread(_make_one, plan, payer)
    except pool_pictures.PoolPictureError as e:
        raise fail(e.status, e.code, e.message) from None
    finally:
        with _TESTS_LOCK:
            _TESTS.discard(key)
    return Response(content=blob, media_type=media, headers={"Cache-Control": "no-store"})
