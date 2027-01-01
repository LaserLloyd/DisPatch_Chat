"""A bot's talking character over HTTP (``bot_rigs.py`` keeps it).

* ``GET    /api/bots/{id}/rig``           the rig a bot shows (its own, or its template's)
* ``PUT    /api/bots/{id}/rig``           keep one: the body is the rig itself
* ``DELETE /api/bots/{id}/rig``           remove the bot's own one
* ``PUT|DELETE /api/me/characters/{id}/rig``  the same for one of the caller's own bots
* ``GET    /api/bots/{id}/rig/service``   can a picture service look and draw for this caller now
* ``POST   /api/bots/{id}/rig/look``      where is the face in this picture
* ``POST   /api/bots/{id}/rig/edit``      draw one part from the picture (a job: ``GET`` / ``DELETE``)
* ``POST   /api/bots/{id}/rig/fill``      what lies under a moving part, by the image server (the same kind of job)
* ``PUT|DELETE /api/llm/image/plan-key``  "the MiniMax key in use belongs to a subscription"

A press is refused unless every one of these holds, in this order: ``use_images`` (the gate), the
caller may change the bot, may use the picture service (Settings, Who may make pictures; never
the shared default profile), the very key has been confirmed as a subscription's, the input is in
bounds, one job at a time, the daily number and the household's spending limit. Prompts, pictures
and keys are never logged.

Access follows the bot's picture, route for route (``route_policy.py``), except that writing takes
no machine scope: a key may not put a drawing on a bot. ``rig`` in the roster says what a bot
shows without carrying any of the drawing.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import os
import secrets
import tempfile
from pathlib import Path

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict

from . import (
    accounts,
    bot_rigs,
    characters,
    characters_manage,
    config,
    fsperm,
    image_access,
    image_fill,
    image_guard,
    image_jobs,
    image_providers,
    image_spend,
    policy,
    pool_pictures,
)
from .api_common import audit, caller, fail
from .contracts.permissions import Permission

router = APIRouter()

#: A rig is data for the kit's drawing code, never a page: nothing in it may load or run even if
#: somebody opens the address itself.
_HEADERS = {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
            "Cache-Control": "private, no-cache"}


def _visible_bot(request: Request, bot_id: str) -> config.Bot:
    """The bot, after the rule its picture has: 404 for another profile's own bot, 403 for a
    household one off the caller's list - both BEFORE "there is no such bot"."""
    from . import main as _main
    bot = config.resolve_bot(bot_id)
    _main._require_bot_use(request, bot.id if bot else bot_id, view=True)
    if bot is None:
        raise fail(404, "bot_not_found", "Unknown bot")
    return bot


def editable_bot(request: Request, bot_id: str) -> config.Bot:
    """:func:`_visible_bot`, and the caller may change that bot's settings."""
    bot = _visible_bot(request, bot_id)
    if not characters_manage._editable(bot, caller(request)):
        raise fail(403, "permission_denied", "Your profile may not change that bot.")
    return bot


def _own_bot(request: Request, bot_id: str) -> config.Bot:
    try:
        return characters.get_personal(bot_id, caller(request).profile_id)
    except characters.CharacterError as e:
        raise fail(e.status, e.code, str(e)) from e


async def _body(request: Request) -> bytes:
    """The request body, counted as it arrives: a declared size is only a claim."""
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > bot_rigs.MAX_BYTES:
            e = bot_rigs.too_large()
            raise fail(e.status, e.code, e.message)
    return bytes(body)


async def _announce(request: Request, kind: str, bot_id: str) -> None:
    from .characters_api import broadcast_roster
    audit(request, kind, bot_id)
    await broadcast_roster()


async def _keep(request: Request, bot: config.Bot) -> dict:
    data = await _body(request)
    try:
        await asyncio.to_thread(bot_rigs.save, bot.id, data)
    except bot_rigs.RigError as e:
        raise fail(e.status, e.code, e.message) from None
    await _announce(request, "character.rig", bot.id)
    return {"ok": True, "rig": bot_rigs.character_for(bot)}


async def _remove(request: Request, bot: config.Bot) -> dict:
    try:
        removed = await asyncio.to_thread(bot_rigs.remove, bot.id)
    except bot_rigs.RigError as e:
        raise fail(e.status, e.code, e.message) from None
    if removed:
        await _announce(request, "character.rig_remove", bot.id)
    return {"ok": True, "removed": removed, "rig": bot_rigs.character_for(bot)}


@router.get("/api/bots/{bot_id}/rig")
async def get_rig(request: Request, bot_id: str):
    bot = _visible_bot(request, bot_id)
    data = await asyncio.to_thread(bot_rigs.load_checked, bot)
    if data is None:
        raise fail(404, "rig_not_found", "This bot has no talking character.")
    shown = bot_rigs.character_for(bot)
    if not (shown and shown["source"] == "own" and characters_manage._editable(bot, caller(request))):
        data = await asyncio.to_thread(bot_rigs.without_maker, data)      # only who may change it gets what it was made from
    return Response(content=data, media_type="application/json", headers=_HEADERS)


@router.put("/api/bots/{bot_id}/rig")
async def put_rig(request: Request, bot_id: str):
    return await _keep(request, editable_bot(request, bot_id))


@router.delete("/api/bots/{bot_id}/rig")
async def delete_rig(request: Request, bot_id: str):
    return await _remove(request, editable_bot(request, bot_id))


@router.put("/api/me/characters/{bot_id}/rig")
async def put_my_rig(request: Request, bot_id: str):
    return await _keep(request, _own_bot(request, bot_id))


@router.delete("/api/me/characters/{bot_id}/rig")
async def delete_my_rig(request: Request, bot_id: str):
    return await _remove(request, _own_bot(request, bot_id))


# --------------------------------------------------------------------------- #
# The picture service: looking at the picture and drawing parts from it
# --------------------------------------------------------------------------- #
# A press costs money unless it is covered by a subscription, and MiniMax documents no way to tell
# a plan's key from a pay-as-you-go one. So a person who manages connections says so once, and
# that word is tied to the very key: a keyed fingerprint of it, never the key.

PRICE = 0.043                     # dollars for one 1K picture made from another, paid by use
ASPECTS = ("1:1", "4:5", "3:4", "2:3", "5:4", "4:3", "3:2", "16:9", "9:16")   # ui-maker.js
PROMPT_MAX = 6000
PICTURE_SIDE = 4096
DAILY = {"pictures": 24, "looks": 60}
AT_ONCE = 4                       # drawings at once, and looks at once
#: What one look counts for against the household's spending limits. MiniMax gives no price per
#: look, so this is a deliberately high guess.
LOOK_COST_USD = 0.002
CONFIRM_FILE = "image-plan.json"

_MESSAGES = {
    "no_service": "Drawing parts needs a MiniMax picture service with a key. You can still make the "
                  "character by hand.",
    "not_allowed": "Your profile may not use the picture service. You can still make the character by hand.",
    "limit": "Today's drawings for talking characters are used up. They start again tomorrow.",
}
_CONFIRM = ("Confirm that the MiniMax key belongs to a subscription before pictures are drawn. Anything "
            "beyond the plan (credits, pay by use) is switched on or off in the MiniMax account.")
_ASK = "An Owner or Admin has to confirm that the MiniMax key belongs to a subscription first."
_STATUS = {"no_service": 409, "not_allowed": 403, "confirm_plan": 409, "limit": 429}

#: One drawing per person at a time: subject -> the job id (None while it is starting).
_SLOTS: dict[str, str | None] = {}
#: And one look, counted apart: a look the page gave up on runs on here until the service
#: answers, and must not hold up a drawing.
_LOOKING: set[str] = set()


class LookIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    picture: str
    prompt: str


class FillIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    picture: str
    mask: str
    prompt: str
    avoid: str = ""
    strength: float = 1.0
    style: str = ""


class EditIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pictures: list[str]
    prompt: str
    aspect: str = "1:1"


def _service() -> image_providers.Resolved | None:
    """The MiniMax service a press would use, or None."""
    try:
        res = image_providers.resolve(pool_pictures._service_cfg("minimax"))
    except image_jobs.ImageJobError:
        return None
    return res if res.api_key and image_providers.minimax_host_ok(res.base_url) else None


def _confirm_path() -> Path:
    return Path(config.DATA_DIR) / CONFIRM_FILE


def _fingerprint(salt: str, key: str) -> str:
    return hmac.new(bytes.fromhex(salt), key.encode("utf-8"), hashlib.sha256).hexdigest()


def plan_confirmed(res: image_providers.Resolved) -> bool:
    """Has somebody said that THIS key belongs to a subscription? Fail closed."""
    try:
        doc = json.loads(_confirm_path().read_text(encoding="utf-8"))
        return hmac.compare_digest(_fingerprint(doc["salt"], res.api_key), doc["mac"])
    except (OSError, ValueError, KeyError, TypeError):
        return False


def _confirm(res: image_providers.Resolved) -> None:
    salt = secrets.token_hex(16)
    path = _confirm_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=".image-plan.", suffix=".partial")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({"salt": salt, "mac": _fingerprint(salt, res.api_key)}, f)
    fsperm.restrict(tmp)
    os.replace(tmp, path)


def _subject(request: Request) -> str:
    return caller(request).profile_id or "open"


def _left(subject: str) -> dict[str, int]:
    return {kind: max(0, limit - accounts.usage_get(subject, f"rig_{kind}")) for kind, limit in DAILY.items()}


def _obstacle(request: Request) -> tuple[str, image_providers.Resolved | None]:
    """Why this caller cannot press now ("" = nothing), and the service."""
    pr = caller(request)
    if policy.is_lock_target(pr.profile) or not image_access.allows(pr, "standard"):
        return "not_allowed", None
    res = _service()
    if res is None:
        return "no_service", None
    return ("" if plan_confirmed(res) else "confirm_plan"), res


def _message(reason: str, request: Request) -> str:
    if reason == "confirm_plan":
        return _CONFIRM if caller(request).can(Permission.MANAGE_CONNECTIONS.value) else _ASK
    return _MESSAGES.get(reason, "")


def _ready(request: Request) -> image_providers.Resolved:
    reason, res = _obstacle(request)
    if reason:
        raise fail(_STATUS[reason], f"rig_{reason}", _message(reason, request))
    return res


def _check_picture(address: str) -> None:
    try:
        bot_rigs.picture_dots(address)
    except bot_rigs.RigError:
        raise fail(422, "rig_picture", f"That picture cannot be used. Use a PNG, JPEG or WebP picture no "
                                       f"larger than {PICTURE_SIDE} dots a side.") from None


def _check_prompt(prompt: str) -> None:
    if not 1 <= len(prompt) <= PROMPT_MAX:
        raise fail(422, "rig_prompt", f"The description has to be between 1 and {PROMPT_MAX} characters.")
    try:
        image_guard.check_prompt(prompt)
    except image_guard.ImageGuardError as e:
        raise fail(422, "rig_prompt_refused", e.message) from None


def _claim_look(subject: str) -> None:
    """Take the caller's one look. No await between looking and taking."""
    if subject in _LOOKING:
        raise fail(429, "rig_busy", "The picture is still being looked at. Try again in a minute.")
    if len(_LOOKING) >= AT_ONCE:
        raise fail(429, "rig_busy", "Several pictures are being looked at already. Try again in a minute.")
    _LOOKING.add(subject)


def _claim(subject: str) -> None:
    """Take the caller's one drawing slot. No await between looking and taking."""
    for who, job in list(_SLOTS.items()):
        run = image_providers.backend.edit_run(job) if job else None
        if job and (run is None or run.finished):
            del _SLOTS[who]
    if subject in _SLOTS:
        raise fail(429, "rig_busy", "A drawing is already being made. Wait for it, or stop it.")
    if len(_SLOTS) >= AT_ONCE:
        raise fail(429, "rig_busy", "Several drawings are being made already. Try again in a minute.")
    _SLOTS[subject] = None


def _count(subject: str, kind: str) -> None:
    """One more of today's ``kind``: added first and compared after, so two presses cannot both
    take the last one."""
    if accounts.usage_add(subject, f"rig_{kind}", 1) > DAILY[kind]:
        accounts.usage_add(subject, f"rig_{kind}", -1)
        raise fail(429, "rig_limit", _MESSAGES["limit"])


def _sentence(text: str) -> str:
    text = text.strip().rstrip(".")
    return text[:1].upper() + text[1:] + "."


@router.put("/api/llm/image/plan-key")
async def confirm_plan_key(request: Request):
    res = _service()
    if res is None:
        raise fail(409, "rig_no_service", _MESSAGES["no_service"])
    await asyncio.to_thread(_confirm, res)
    audit(request, "image.plan_key", "minimax", "confirmed")
    return {"confirmed": True}


@router.delete("/api/llm/image/plan-key")
async def withdraw_plan_key(request: Request):
    _confirm_path().unlink(missing_ok=True)
    audit(request, "image.plan_key", "minimax", "withdrawn")
    return {"confirmed": False}


@router.get("/api/bots/{bot_id}/rig/service")
async def rig_service(request: Request, bot_id: str):
    editable_bot(request, bot_id)
    reason, _res = _obstacle(request)
    left = _left(_subject(request))
    if not reason and not left["pictures"]:
        reason = "limit"
    return {"available": not reason, "reason": reason, "message": _message(reason, request),
            "may_confirm": caller(request).can(Permission.MANAGE_CONNECTIONS.value),
            "provider": "MiniMax", "price": PRICE, "left": left,
            "fill": bool(image_fill.base()) and image_access.allows_server(caller(request))}


async def _look(res: image_providers.Resolved, subject: str, payload: LookIn) -> str:
    """One look, counted and reserved first; both are given back only when nothing was bought."""
    _count(subject, "looks")
    try:
        held = await asyncio.to_thread(image_spend.reserve, subject, image_spend.Cost("usd", LOOK_COST_USD))
    except image_spend.SpendRefused as e:
        accounts.usage_add(subject, "rig_looks", -1)
        raise fail(429, "rig_spend_limit", e.message) from None
    try:
        return await image_providers.look_at_picture(res, payload.picture, payload.prompt)
    except image_jobs.ImageJobError as e:
        if getattr(e, "unbilled", False):
            held.release()
            accounts.usage_add(subject, "rig_looks", -1)
        raise fail(502, "rig_service_failed", _sentence(e.message)) from None
    finally:
        held.commit()                   # anything else may have been billed


@router.post("/api/bots/{bot_id}/rig/look")
async def rig_look(request: Request, bot_id: str, payload: LookIn):
    editable_bot(request, bot_id)
    res = _ready(request)
    _check_picture(payload.picture)
    _check_prompt(payload.prompt)
    subject = _subject(request)
    _claim_look(subject)
    try:
        text = await _look(res, subject, payload)
    finally:
        _LOOKING.discard(subject)
    return {"text": text}


@router.post("/api/bots/{bot_id}/rig/edit", status_code=202)
async def rig_edit(request: Request, bot_id: str, payload: EditIn):
    bot = editable_bot(request, bot_id)
    res = _ready(request)
    if len(payload.pictures) > 1:                     # none: a new character from words
        raise fail(422, "rig_picture", "Send one picture at most.")
    for picture in payload.pictures:
        _check_picture(picture)
    _check_prompt(payload.prompt)
    if payload.aspect not in ASPECTS:
        raise fail(422, "rig_aspect", "That picture shape is not one DisPatch draws.")
    subject = _subject(request)
    _claim(subject)
    try:
        _count(subject, "pictures")
        try:
            job = await image_providers.backend.enqueue_edit(
                res, payload.pictures, payload.prompt, payload.aspect, owner=subject, bot_id=bot.id,
                cost=image_spend.Cost("usd", PRICE),
                give_back=lambda: accounts.usage_add(subject, "rig_pictures", -1))
        except image_jobs.ImageJobError as e:
            accounts.usage_add(subject, "rig_pictures", -1)
            raise fail(429, "rig_spend_limit", e.message) from None
    except BaseException:
        _SLOTS.pop(subject, None)
        raise
    _SLOTS[subject] = job
    audit(request, "character.rig_draw", bot.id)
    return {"job": job}


@router.post("/api/bots/{bot_id}/rig/fill", status_code=202)
async def rig_fill(request: Request, bot_id: str, payload: FillIn):
    """What lies under a moving part, drawn by the image server. Asked for like ``rig_edit``'s."""
    bot = editable_bot(request, bot_id)
    if not image_access.allows_server(caller(request)):
        raise fail(403, "rig_not_allowed", "Your profile may not use the image server.")
    _check_picture(payload.picture)
    _check_picture(payload.mask)
    picture, mask = (base64.b64decode(x.split(",", 1)[1]) for x in (payload.picture, payload.mask))
    job = image_providers.backend.enqueue_own(image_fill.draw(picture, mask, payload.prompt, avoid=payload.avoid, strength=payload.strength,
                                                                        style=payload.style), owner=_subject(request), bot_id=bot.id)
    audit(request, "character.rig_draw", bot.id)
    return {"job": job}


def _job(request: Request, bot_id: str, job_id: str) -> image_providers._Run:
    """A drawing is its starter's and its bot's; anything else is not there."""
    bot = editable_bot(request, bot_id)
    run = image_providers.backend.edit_run(job_id)
    if run is None or run.bot_id != bot.id or run.owner != _subject(request):
        raise fail(404, "rig_job_not_found", "That drawing is no longer here.")
    return run


@router.get("/api/bots/{bot_id}/rig/edit/{job_id}")
async def rig_edit_state(request: Request, bot_id: str, job_id: str):
    run = _job(request, bot_id, job_id)
    if not run.finished:
        return {"state": "running"}
    if run.data is None:
        why = "Stopped." if run.error == "cancelled" else _sentence(run.error or "no picture came back")
        return {"state": "failed", "message": why}
    suffix = image_jobs.image_suffix(run.data)
    kind = {".jpg": "jpeg", ".webp": "webp"}.get(suffix, "png")
    return {"state": "done", "picture": f"data:image/{kind};base64,{base64.b64encode(run.data).decode('ascii')}"}


@router.delete("/api/bots/{bot_id}/rig/edit/{job_id}")
async def rig_edit_drop(request: Request, bot_id: str, job_id: str):
    _job(request, bot_id, job_id)
    image_providers.backend.drop_edit(job_id)
    return {"ok": True}
