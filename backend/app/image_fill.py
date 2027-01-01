"""What lies under a part of a talking character, drawn by the image server (``bot_rigs_api.py``).

A chest that moves uncovers a strip of what is behind it. The maker sends the picture and a mask,
see-through where it may change; the image server's own list says which workflow can draw that and
works now (``image_edits.ways``), and its queue does the rest. One try: an error is the answer.
"""
from __future__ import annotations

import asyncio
import contextlib
import io
import random
import re
import uuid

from PIL import Image, ImageOps

from . import config, image_edits, image_jobs, image_server_api

#: Drawn anew altogether: at less the model finds the shape again that was there.
DENOISE = 1.0
#: What lies flat there, and what was there and must not come back. They steer the drawing. ``worn``:
#: what it is, in a few words ("a plain white top"); without a name the model makes something up.
FLAT = "flat torso, {worn}, completely flat plain fabric, flat colours, clean lines"
WORN = "plain clothing in the colours around it"
WITHOUT = "breasts, chest, bust, curves, bulge, outline, circles, shading, folds"


def base() -> str:
    """The image server's own address, "" when there is none."""
    return re.sub(r"/mcp/?$", "", config.SETTINGS.image_server_url or "").rstrip("/")


async def _offer(at: str) -> tuple[list[dict], dict[str, dict], dict[str, list[str]]]:
    rows = await image_server_api.workflows(at) or []
    files = await image_server_api.model_files(at) if rows else {}
    ways = image_edits.ways(rows, await image_server_api.recent_jobs(at), files) if rows else []
    return [w for w in ways if w["kind"] == "inpaint"], {str(r.get("id")): r for r in rows}, files


async def available() -> bool:
    """Whether the image server can draw a masked part right now."""
    at = base()
    if not at:
        return False
    try:
        return any(w["works"] for w in (await _offer(at))[0])
    except image_server_api.ServerError:
        return False


def _prepare(picture: bytes, mask: bytes) -> tuple[Image.Image, Image.Image]:
    """The picture, and the maker's mask (see-through = may change) as white on black."""
    clear = ImageOps.invert(Image.open(io.BytesIO(mask)).convert("RGBA").getchannel("A"))
    return image_edits.prepare(picture, image_edits.png(clear))


async def draw(picture: bytes, mask: bytes, *, worn: str = "", photo: bool = False) -> bytes:
    """``picture`` with the place of ``mask`` filled, in its own size. Raises ImageJobError."""
    at, job_id = base(), ""
    try:
        im, m = await asyncio.to_thread(_prepare, picture, mask)
        ways, rows, files = await _offer(at)
        way = image_edits.choose(ways, "photo" if photo else "drawn")
        if way is None:
            raise image_jobs.ImageJobError("the image server cannot draw a part of a picture right now")
        row = rows[way["id"]]
        frame = image_edits.frame_for(row, m)
        inputs = await asyncio.to_thread(image_edits.job_inputs, row, frame, im, m, FLAT.format(worn=worn.strip() or WORN),
                                         random.randrange(2**31), files, without=WITHOUT, denoise=DENOISE)
        doc = await image_server_api.start_job(at, {"workflow": way["id"], "inputs": inputs, "priority": 1,
                                                    "client": "dispatch", "when_busy": "queue",
                                                    "idempotency_key": uuid.uuid4().hex})
        job_id = doc["job_id"]
        while doc.get("state") not in ("done", "failed", "cancelled"):
            doc = await image_server_api.job(at, job_id)
        job_id = ""
        out = next((o["files_rel"] for o in doc.get("outputs") or [] if isinstance(o, dict) and o.get("files_rel")), "")
        if doc["state"] != "done" or not out:
            raise image_jobs.ImageJobError(image_server_api.plain_error(doc.get("error")) or "no picture came back")
        from .main import _image_server
        return await asyncio.to_thread(frame.put_back, im, m, await _image_server().fetch(out))
    except (image_server_api.ServerError, image_edits.EditError, OSError) as e:
        raise image_jobs.ImageJobError(str(e)) from None
    except asyncio.CancelledError:
        if job_id:
            with contextlib.suppress(image_server_api.ServerError):
                await asyncio.shield(image_server_api.cancel_job(at, job_id))
        raise
