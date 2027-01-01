"""What lies under a part of a talking character, drawn by the image server (``bot_rigs_api.py``).

A chest that moves uncovers a strip of what is behind it. The maker sends the picture, a mask that is
see-through where it may change, and the words for what lies there; the image server's own list says
which workflow can draw that and works now (``image_edits.ways``), and its queue does the rest. One
try: what the server says when it fails is the answer.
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

#: As in Image Studio (``edits.py``): how long a job may wait for a card in the server's queue, and
#: the pause before it is asked about again when the server did not answer.
MAX_WAIT_S = 6 * 3600
AWAY_S = 5.0


def base() -> str:
    """The image server's own address, "" when there is none."""
    return re.sub(r"/mcp/?$", "", config.SETTINGS.image_server_url or "").rstrip("/")


def _prepare(picture: bytes, mask: bytes) -> tuple[Image.Image, Image.Image]:
    """The picture, and the maker's mask (see-through = may change) as white on black."""
    clear = ImageOps.invert(Image.open(io.BytesIO(mask)).convert("RGBA").getchannel("A"))
    return image_edits.prepare(picture, image_edits.png(clear))


async def _ended(at: str, job_id: str) -> dict:
    """The job once it is over."""
    while True:
        try:
            doc = await image_server_api.job(at, job_id)
        except image_server_api.ServerError as e:
            if e.status not in (0, 408, 429, 502, 503, 504):
                raise
            await asyncio.sleep(max(AWAY_S, e.retry_after_s))
            continue
        if doc.get("state") in ("done", "failed", "cancelled"):
            return doc


async def draw(picture: bytes, mask: bytes, prompt: str, *, avoid: str = "", strength: float = 1.0,
               style: str = "") -> bytes:
    """``picture`` with the place of ``mask`` drawn anew, in its own size. ``style``: the look the maker
    gave it; "film" is the one like a photo. Raises ImageJobError."""
    at, job_id = base(), ""
    try:
        im, m = await asyncio.to_thread(_prepare, picture, mask)
        rows = await image_server_api.workflows(at) or []
        files = await image_server_api.model_files(at)
        ways = image_edits.ways(rows, await image_server_api.recent_jobs(at), files)
        way = image_edits.choose([w for w in ways if w["kind"] == "inpaint"], "photo" if style == "film" else "drawn")
        if way is None:
            raise image_jobs.ImageJobError("the image server cannot draw a part of a picture right now")
        row = next(r for r in rows if r.get("id") == way["id"])
        frame = image_edits.frame_for(row, m)
        inputs = await asyncio.to_thread(image_edits.job_inputs, row, frame, im, m, prompt, random.randrange(2**31),
                                         files, without=avoid, denoise=strength)
        starting = asyncio.ensure_future(image_server_api.start_job(at, {
            "workflow": way["id"], "inputs": inputs, "priority": 1, "client": "dispatch", "when_busy": "queue",
            "max_wait_s": MAX_WAIT_S, "idempotency_key": uuid.uuid4().hex}))
        try:
            job_id = (await asyncio.shield(starting))["job_id"]
        except asyncio.CancelledError:          # stopped while it was being sent: withdrawn below, once it has a number
            with contextlib.suppress(image_server_api.ServerError):
                job_id = (await starting)["job_id"]
            raise
        doc = await _ended(at, job_id)
        job_id = ""
        out = next((o["files_rel"] for o in doc.get("outputs") or [] if isinstance(o, dict) and o.get("files_rel")), "")
        if doc["state"] != "done" or not out:
            why = str(doc.get("error") or "")
            if "was lost" in why:               # its engine was restarted under the job
                raise image_jobs.ImageJobError("the image server was restarted while it was drawing. Press again.")
            raise image_jobs.ImageJobError(image_server_api.plain_error(why) or "no picture came back")
        from .main import _image_server
        return await asyncio.to_thread(frame.put_back, im, m, await _image_server().fetch(out))
    except (image_server_api.ServerError, image_edits.EditError, OSError) as e:
        if getattr(e, "code", "") == "vacating":        # its card is booked by other work
            raise image_jobs.ImageJobError("the image server is busy with other work. Try again later.") from None
        raise image_jobs.ImageJobError(str(e)) from None
    except asyncio.CancelledError:
        if job_id:
            with contextlib.suppress(image_server_api.ServerError):
                await asyncio.shield(image_server_api.cancel_job(at, job_id))
        raise
