"""A bot's talking character over HTTP (``bot_rigs.py`` keeps it).

* ``GET    /api/bots/{id}/rig``           the rig a bot shows (its own, or its template's)
* ``PUT    /api/bots/{id}/rig``           keep one: the body is the rig itself
* ``DELETE /api/bots/{id}/rig``           remove the bot's own one
* ``PUT|DELETE /api/me/characters/{id}/rig``  the same for one of the caller's own bots

Access follows the bot's picture, route for route (``route_policy.py``), except that writing takes
no machine scope: a key may not put a drawing on a bot. ``rig`` in the roster says what a bot
shows without carrying any of the drawing.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Request, Response

from . import bot_rigs, characters, characters_manage, config
from .api_common import audit, caller, fail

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
    removed = await asyncio.to_thread(bot_rigs.delete, bot.id)
    if removed:
        await _announce(request, "character.rig_remove", bot.id)
    return {"ok": True, "removed": removed, "rig": bot_rigs.character_for(bot)}


@router.get("/api/bots/{bot_id}/rig")
async def get_rig(request: Request, bot_id: str):
    bot = _visible_bot(request, bot_id)
    data = await asyncio.to_thread(bot_rigs.load_checked, bot)
    if data is None:
        raise fail(404, "rig_not_found", "This bot has no talking character.")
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
