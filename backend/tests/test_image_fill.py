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
    out = Image.open(io.BytesIO(asyncio.run(image_fill.draw(PICTURE, _png(CLEAR), "a plain white top", avoid="bust"))))
    assert out.size == (1024, 1024)
    assert (out.getpixel((500, 500)), out.getpixel((100, 100))) == ((255, 0, 0), (0, 0, 255))
    inputs = sent[0]["inputs"]
    assert (inputs["denoise"], inputs["prompt"], inputs["negative_prompt"]) == (1.0, "a plain white top", "bust")
    mask = Image.open(io.BytesIO(base64.b64decode(inputs["mask"]["base64"])))
    assert (mask.getpixel((mask.width // 2, mask.height // 2)), mask.getpixel((5, 5))) == (255, 0)


def test_what_the_server_says_when_it_fails_is_the_answer(server):
    sent, state = server
    state.update(state="failed", error="[oom] The card is full", outputs=[])
    with pytest.raises(image_jobs.ImageJobError, match="The card is full"):
        asyncio.run(image_fill.draw(PICTURE, _png(CLEAR), "a top"))
    assert len(sent) == 1, "once"


def test_a_booked_card_and_a_restarted_engine_are_said_in_plain_words(server, monkeypatch):
    _, state = server
    state.update(state="failed", outputs=[], error="Workflow 'x' produced no usable output. " + "A notice. " * 40
                 + "; image 1/1 was lost: no record of prompt 1 (it was most likely restarted).")
    with pytest.raises(image_jobs.ImageJobError, match=r"^the image server was restarted while it was drawing"):
        asyncio.run(image_fill.draw(PICTURE, _png(CLEAR), "a top"))

    async def booked(_base, _body):
        raise image_server_api._refusal(503, {"error": {"message": "[vacating] the card is booked (priority 1)"}}, {})

    monkeypatch.setattr(image_server_api, "start_job", booked)
    with pytest.raises(image_jobs.ImageJobError, match=r"^the image server is busy with other work"):
        asyncio.run(image_fill.draw(PICTURE, _png(CLEAR), "a top"))


def test_a_job_that_was_started_is_waited_for_also_when_the_server_does_not_answer_for_a_while(server, monkeypatch):
    sent, state = server
    asked = []

    async def job(_base, _id):
        asked.append(1)
        if len(asked) == 1:
            raise image_server_api.ServerError("The image server did not answer", status=0)
        return state if len(asked) > 2 else {**state, "state": "running"}

    monkeypatch.setattr(image_fill, "AWAY_S", 0)
    monkeypatch.setattr(image_server_api, "job", job)
    assert asyncio.run(image_fill.draw(PICTURE, _png(CLEAR), "a top"))
    assert (len(asked), len(sent)) == (3, 1)


@pytest.mark.parametrize("while_sending", [True, False])
def test_stop_takes_the_job_off_the_server_also_while_it_is_being_sent(server, monkeypatch, while_sending):
    taken_off = []

    async def run():
        sending, go = asyncio.Event(), asyncio.Event()

        async def start(_base, _body):
            sending.set()
            if while_sending:
                await go.wait()
            return {"job_id": "j7", "state": "queued"}

        async def job(_base, _id):
            await asyncio.sleep(30)

        async def cancel(_base, job_id):
            taken_off.append(job_id)

        for name, fn in (("start_job", start), ("job", job), ("cancel_job", cancel)):
            monkeypatch.setattr(image_server_api, name, fn)
        task = asyncio.ensure_future(image_fill.draw(PICTURE, _png(CLEAR), "a top"))
        await sending.wait()
        await asyncio.sleep(0.05)
        task.cancel()
        await asyncio.sleep(0.05)
        go.set()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run())
    assert taken_off == ["j7"]


def test_the_look_like_a_photo_takes_the_way_for_photos(server, monkeypatch):
    sent, _ = server

    async def rows(_base):
        return [ROW, {**ROW, "id": "a-photo-one", "display_name": "A masked part of a photo"}]

    monkeypatch.setattr(image_server_api, "workflows", rows)
    for style, way in (("film", "a-photo-one"), ("comic", "a-drawn-one"), ("drawn", "a-drawn-one"), ("", "a-drawn-one")):
        sent.clear()
        asyncio.run(image_fill.draw(PICTURE, _png(CLEAR), "a top", style=style))
        assert sent[0]["workflow"] == way, style
