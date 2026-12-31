"""app/image_edits.py: picture and mask in one size, the original outside the mask, and which workflow draws."""
from __future__ import annotations

import base64
import io

import pytest
from fake_image_server import WORKFLOWS
from PIL import Image, ImageChops, ImageDraw, ImageOps

from app import image_edits as ie

BY_ID = {w["id"]: w for w in WORKFLOWS}


def noise(size, mode="RGB") -> bytes:
    im = Image.effect_noise(size, 80).convert("RGB")
    im = Image.merge("RGB", (im.getchannel(0), ImageOps.mirror(im).getchannel(0), ImageOps.flip(im).getchannel(0)))
    if mode == "RGBA":
        im.putalpha(Image.linear_gradient("L").resize(size))
    return ie.png(im)


def painted(size, box) -> bytes:
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).ellipse(box, fill=255)
    return ie.png(m)


@pytest.mark.parametrize("size,mode,wid", [((1000, 700), "RGB", "mask-drawn"), ((333, 900), "RGBA", "mask-photo"),
                                           ((1500, 500), "RGB", "by-words"), ((260, 200), "RGB", "by-words")])
def test_outside_the_mask_every_pixel_is_the_original(size, mode, wid):
    w, h = size
    im, mask = ie.prepare(noise(size, mode), painted((w // 2, h // 2), (w // 8, h // 8, w // 5, h // 4)))
    assert im.size == mask.size == size and im.mode == mode
    frame = ie.frame_for(BY_ID[wid], mask)
    sent, sent_mask = frame.cut(im, mask)
    assert sent.size == sent_mask.size == frame.size and not any(v % 16 for v in frame.size)
    assert abs(sent_mask.histogram()[255] / (frame.size[0] * frame.size[1])
               - mask.histogram()[255] / ((frame.box[2] - frame.box[0]) * (frame.box[3] - frame.box[1]))) < .01
    out = Image.open(io.BytesIO(frame.put_back(im, mask, ie.png(Image.new("RGB", frame.size, (0, 255, 0))))))
    assert out.size == size
    x0, y0, x1, y1 = mask.getbbox()
    assert out.convert("RGB").getpixel(((x0 + x1) // 2, (y0 + y1) // 2)) == (0, 255, 0)
    far = ImageChops.difference(im.convert("RGB"), out.convert("RGB")).getbbox()
    reach = max(2, max(size) / 300) * 4 + 1
    assert far[0] >= x0 - reach and far[1] >= y0 - reach and far[2] <= x1 + reach and far[3] <= y1 + reach


def test_the_new_part_lands_where_it_was_painted():
    """What the drawer puts at a place of the sent picture comes back at the same place of the original."""
    im, mask = ie.prepare(noise((1500, 500)), painted((1500, 500), (1200, 100, 1400, 300)))
    frame = ie.frame_for(BY_ID["by-words"], mask)
    sent, _ = frame.cut(im, mask)
    out = Image.open(io.BytesIO(frame.put_back(im, mask, ie.png(sent)))).convert("L")
    spot = (1230, 130, 1370, 270)
    a, b = (x.convert("L").resize((375, 125)).crop([v // 4 for v in spot]) for x in (im, out))
    assert sum(ImageChops.difference(a, b).histogram()[40:]) == 0


def test_a_phones_turn_is_applied_and_a_mask_of_another_shape_refused():
    im = Image.new("RGB", (400, 200), "red")
    exif = im.getexif()
    exif[0x0112], exif[0x010F] = 6, "Camera"
    buf = io.BytesIO()
    im.save(buf, "JPEG", exif=exif)
    turned, _ = ie.prepare(buf.getvalue(), painted((200, 400), (10, 10, 90, 90)))
    assert turned.size == (200, 400) and ie.is_photo_file(buf.getvalue())
    with pytest.raises(ie.EditError, match="does not fit"):
        ie.prepare(buf.getvalue(), painted((400, 200), (10, 10, 90, 90)))
    with pytest.raises(ie.EditError, match="Paint over"):
        ie.prepare(buf.getvalue(), ie.png(Image.new("L", (200, 400), 0)))
    with pytest.raises(ie.EditError, match="readable"):
        ie.prepare(b"no", painted((4, 4), (0, 0, 3, 3)))


def job(wid, state, at, code=""):
    return {"workflow": wid, "state": state, "finished_at": at, "error_code": code}


def test_the_ways_are_what_the_list_offers_and_the_jobs_prove():
    got = {w["id"]: w for w in ie.ways(WORKFLOWS, [])}
    assert set(got) == {"mask-drawn", "mask-photo", "by-words"} and all(w["works"] for w in got.values())
    assert got["mask-drawn"]["style"] == "drawn" and got["mask-photo"]["style"] == "photo"
    # Refused because a file is missing; another workflow with the same file cannot run either.
    twin = {**BY_ID["by-words"], "id": "twin"}
    jobs = [job("by-words", "failed", "2026-01-01T09:00:00", "comfy_rejected"), job("by-words", "cancelled", "2026-01-01T10:00:00", "cancelled"),
            job("mask-photo", "failed", "2026-01-01T09:00:00", "gpu_leased")]
    works = {w["id"]: w["works"] for w in ie.ways([*WORKFLOWS, twin], jobs)}
    assert works == {"mask-drawn": True, "mask-photo": True, "by-words": False, "twin": False}
    # Installed since: a later job of either says so.
    assert all(w["works"] for w in ie.ways([*WORKFLOWS, twin], [job("twin", "done", "2026-01-01T11:00:00"), *jobs]))
    # A workflow that asks for something this page does not have is not offered, nor one with a problem in its spec.
    odd = {**BY_ID["mask-photo"], "inputs": [*BY_ID["mask-photo"]["inputs"], {"name": "depth", "type": "image", "required": True}]}
    assert ie.ways([odd, {**BY_ID["by-words"], "problems": ["x"]}], []) == []


def test_the_files_that_are_there_overrule_an_old_refusal():
    no = {**job("by-words", "failed", "2026-01-01T09:00:00", "comfy_rejected"), "error": "Value not in list: 'x' not in (list of length 9)"}

    def works(files, jobs=(no,)):
        return next(w["works"] for w in ie.ways(WORKFLOWS, list(jobs), files) if w["id"] == "by-words")
    assert works({}) is False and works({"diffusion_models": ["other.safetensors"]}, ()) is False
    assert works({"diffusion_models": ["words.safetensors"]}) is True
    assert works({"diffusion_models": ["words.safetensors"]}, [{**no, "error": "A node needs another input"}]) is False
    # The same file in another folder, or with something in front of its name; but not a guess between two.
    row, moved = BY_ID["by-words"], {"diffusion_models": ["new\\\\26-05_Words.safetensors", "x.safetensors"]}
    im, mask = ie.prepare(noise((640, 640)), painted((640, 640), (100, 100, 300, 300)))
    assert works(moved) and ie.job_inputs(row, ie.frame_for(row, mask), im, mask, "a", 1, moved)["model"] == moved["diffusion_models"][0]
    assert works({"diffusion_models": ["a_words.safetensors", "b_words.safetensors"]}) is False
    assert "model" not in ie.job_inputs(row, ie.frame_for(row, mask), im, mask, "a", 1, {"diffusion_models": ["words.safetensors"]})


def test_the_style_chooses_among_those_that_work():
    ways = ie.ways(WORKFLOWS, [])
    assert ie.choose(ways, "drawn")["id"] == "mask-drawn" and ie.choose(ways, "photo")["id"] == "mask-photo"
    assert ie.choose(ways, "")["id"] == "mask-photo"             # it may be a photo
    for w in ways:
        w["works"] = w["id"] != "mask-photo"
    assert ie.choose(ways, "photo")["id"] == "by-words"          # rather than a photo with a drawn spot
    ways[-1]["works"] = False
    assert ie.choose(ways, "photo")["id"] == "mask-drawn"        # the only one left
    assert ie.style_of("", "an anime girl") == "drawn" and ie.style_of("a photo of an anime poster", "candid photo") == "photo"


def test_the_inputs_follow_the_workflows_own_list():
    im, mask = ie.prepare(noise((640, 640)), painted((640, 640), (100, 100, 300, 300)))
    row = BY_ID["mask-drawn"]
    got = ie.job_inputs(row, ie.frame_for(row, mask), im, mask, "a hat", 5)
    assert set(got) == {"prompt", "image", "mask", "denoise", "seed"} and got["seed"] == 5

    def corner(row):
        m = ie.mask_as(row, mask)
        return m.getpixel((0, 0)), m.getpixel((200, 200))
    says = lambda text: {**row, "inputs": [{"name": "mask", "type": "mask", "description": text}]}   # noqa: E731
    assert corner(row) == (0, 255) == corner(says(""))
    assert corner(says("Black = repaint")) == corner(says("white where it is kept")) == (255, 0)
    clear = ie.mask_as(says("PNG, transparent where it should change"), mask)
    assert clear.getpixel((0, 0))[3] == 255 and clear.getpixel((200, 200))[3] == 0
    row = BY_ID["by-words"]
    got = ie.job_inputs(row, ie.frame_for(row, mask), im, mask, "a hat", 5)
    assert (got["width"], got["height"], got["custom_size"]) == (1024, 1024, True) and "mask" not in got
    assert Image.open(io.BytesIO(base64.b64decode(got["images"][0]["base64"]))).size == (1024, 1024)
