"""What lies under a moving part of a talking character, drawn by the image server."""
from __future__ import annotations

import asyncio
import base64
import io

import pytest
from PIL import Image

from app import image_fill, image_jobs, image_server_api, main

ROW = {"id": "a-drawn-one", "display_name": "Anime, a masked part", "kind": "inpaint", "inputs": [
    {"name": "prompt", "type": "text", "required": True}, {"name": "negative_prompt", "type": "text", "default": ""},
    {"name": "image", "type": "image", "required": True}, {"name": "mask", "type": "mask", "required": True},
    {"name": "denoise", "type": "float", "default": 0.6}, {"name": "seed", "type": "seed", "default": -1}]}


def _png(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


@pytest.fixture
def server(monkeypatch):
    """An image server with one way to do it, which paints everything red."""
    sent: list[dict] = []
    state = {"state": "done", "job_id": "j", "outputs": [{"files_rel": "out.png"}]}

    async def start(_base, body):
        sent.append(body)
        return {"job_id": "j", "state": "queued"}

    async def answer(value):
        return value

    class Files:
        async def fetch(self, _rel):
            size = Image.open(io.BytesIO(base64.b64decode(sent[0]["inputs"]["image"]["base64"]))).size
            return _png(Image.new("RGB", size, (255, 0, 0)))

    monkeypatch.setattr(image_fill, "base", lambda: "http://pictures.test")
    monkeypatch.setattr(image_server_api, "workflows", lambda _b: answer([ROW]))
    monkeypatch.setattr(image_server_api, "recent_jobs", lambda _b: answer([]))
    monkeypatch.setattr(image_server_api, "model_files", lambda _b: answer({}))
    monkeypatch.setattr(image_server_api, "start_job", start)
    monkeypatch.setattr(image_server_api, "job", lambda _b, _i: answer(state))
    monkeypatch.setattr(main, "_image_server", Files)
    return sent, state


PICTURE = _png(Image.new("RGB", (1024, 1024), (0, 0, 255)))
CLEAR = Image.new("RGBA", (1024, 1024), (0, 0, 0, 255))
CLEAR.paste((0, 0, 0, 0), (300, 300, 700, 700))             # see-through = may change, as the maker sends it


def test_only_the_place_of_the_mask_changes_and_it_is_drawn_anew_altogether(server):
    sent, _ = server
    assert asyncio.run(image_fill.available())
    out = Image.open(io.BytesIO(asyncio.run(image_fill.draw(PICTURE, _png(CLEAR), worn="a plain white top"))))
    assert out.size == (1024, 1024)
    assert (out.getpixel((500, 500)), out.getpixel((100, 100))) == ((255, 0, 0), (0, 0, 255))
    inputs = sent[0]["inputs"]
    assert inputs["denoise"] == 1.0 and "a plain white top" in inputs["prompt"] and "bust" in inputs["negative_prompt"]
    mask = Image.open(io.BytesIO(base64.b64decode(inputs["mask"]["base64"])))
    assert (mask.getpixel((mask.width // 2, mask.height // 2)), mask.getpixel((5, 5))) == (255, 0)


def test_what_the_server_says_when_it_fails_is_the_answer(server):
    sent, state = server
    state.update(state="failed", error="[oom] The card is full", outputs=[])
    with pytest.raises(image_jobs.ImageJobError, match="The card is full"):
        asyncio.run(image_fill.draw(PICTURE, _png(CLEAR)))
    assert len(sent) == 1, "once"
