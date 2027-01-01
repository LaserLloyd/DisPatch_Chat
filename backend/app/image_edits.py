"""Drawing one part of a picture anew: the picture, the mask painted on it and the words.

Three steps that do not depend on who draws:

* :func:`prepare` opens the picture and the mask and makes them the same size;
* :class:`Frame` cuts out what is sent, in the size the drawer wants, and puts what comes
  back in its place;
* the original stays outside the mask, always and at its own size: a drawer that redraws the
  whole picture, scales it or passes it through a model changes every pixel a little. The
  edge between both is soft (:func:`soft_edge`).

And one about the image server's workflows: :func:`ways` reads from its typed list which of
them can do this and from its job list which of them really run, and :func:`choose` takes the
one that fits the picture's style.

No route, no storage, no request leaves from here.
"""
from __future__ import annotations

import base64
import io
import re
from dataclasses import dataclass
from typing import Any

from PIL import Image, ImageChops, ImageFilter, ImageOps, UnidentifiedImageError

#: How large a picture is sent, in pixels. A workflow that cuts out the painted part by itself
#: (it has a ``context`` input) gets more of them.
AREA_MIN, AREA_MAX, AREA_MAX_OWN_CUT = 700_000, 1_600_000, 4_200_000
#: The side of the square an instruction workflow gets: it crops any other shape.
SQUARE = 1024
#: How far the painted part may move from the original, for a workflow that asks: drawn anew.
DENOISE = 0.8
#: A pixel painted more than this counts as painted (the brush has a soft edge).
PAINTED = 63


class EditError(ValueError):
    """The picture or the mask cannot be used; the text is for the person."""


# --------------------------------------------------------------------------- #
# The picture and the mask
# --------------------------------------------------------------------------- #


def _open(raw: bytes, what: str) -> Image.Image:
    try:
        im = Image.open(io.BytesIO(raw))
        im.load()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise EditError(f"The {what} is not a readable image") from None
    return im


def is_photo_file(raw: bytes) -> bool:
    """Whether the file says a camera took it."""
    exif = _open(raw, "picture").getexif()
    return bool(exif.get(0x010F) or exif.get(0x0110))       # Make, Model


def prepare(picture: bytes, mask: bytes) -> tuple[Image.Image, Image.Image]:
    """The picture the way it is looked at (a phone's turn applied), and the mask in its size:
    255 where the picture is drawn anew, 0 elsewhere."""
    im = ImageOps.exif_transpose(_open(picture, "picture"))
    im = im.convert("RGBA" if im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info else "RGB")
    m = _open(mask, "mask")
    if m.mode in ("RGBA", "LA", "PA") or "transparency" in m.info:
        m = m.convert("RGBA")
        m = ImageChops.multiply(m.convert("L"), m.getchannel("A"))
    m = m.convert("L")
    if abs(m.width * im.height - m.height * im.width) > 0.02 * m.width * im.height:
        raise EditError("The painted part does not fit this picture: open it and paint again")
    if m.size != im.size:
        m = m.resize(im.size, Image.Resampling.BILINEAR)
    m = m.point(lambda v: 255 if v > PAINTED else 0)
    if m.getbbox() is None:
        raise EditError("Paint over the part that should be drawn anew first")
    return im, m


def soft_edge(mask: Image.Image) -> Image.Image:
    """How much of the new picture shows: all of it where it is painted, fading out just outside."""
    r = max(2.0, max(mask.size) / 300)
    return ImageChops.lighter(mask, mask.filter(ImageFilter.GaussianBlur(r)).point(lambda v: min(255, 2 * v)))


@dataclass(frozen=True)
class Frame:
    """The piece of a picture that is sent: ``box`` in the picture's own pixels (it may reach
    over the edges, for a shape the picture does not have) and the ``size`` it is sent in."""
    box: tuple[int, int, int, int]
    size: tuple[int, int]

    def cut(self, im: Image.Image, mask: Image.Image) -> tuple[Image.Image, Image.Image]:
        """What is sent: the picture (RGB) and the mask (white = drawn anew), in one size."""
        x0, y0, x1, y1 = self.box
        flat = _flat(im)
        if self.box != (0, 0, *im.size):
            # Beyond the edges the picture goes on, blurred: a hard border would be drawn as one.
            whole = (x1 - x0, y1 - y0)
            ground = flat.resize((32, 32)).filter(ImageFilter.GaussianBlur(3)).resize(whole)
            ground.paste(flat, (-x0, -y0))
            dark = Image.new("L", whole, 0)
            dark.paste(mask, (-x0, -y0))
            flat, mask = ground, dark
        sent = mask.resize(self.size, Image.Resampling.BILINEAR).point(lambda v: 255 if v > PAINTED else 0)
        return flat.resize(self.size, Image.Resampling.LANCZOS), sent

    def put_back(self, im: Image.Image, mask: Image.Image, drawn: bytes) -> bytes:
        """The original with the new part in it, as a PNG of the original's size."""
        new = ImageOps.exif_transpose(_open(drawn, "drawn picture")).convert("RGB")
        if abs(new.width * self.size[1] - new.height * self.size[0]) > 0.03 * new.width * self.size[1]:
            raise EditError("The picture came back in another shape, so the new part cannot be put in its place")
        x0, y0, x1, y1 = self.box
        layer = Image.new("RGB", im.size)
        layer.paste(new.resize((x1 - x0, y1 - y0), Image.Resampling.LANCZOS), (x0, y0))
        out = im.copy()
        out.paste(layer.convert(im.mode), (0, 0), soft_edge(mask))
        buf = io.BytesIO()
        out.save(buf, "PNG")
        return buf.getvalue()


def _flat(im: Image.Image) -> Image.Image:
    if im.mode != "RGBA":
        return im
    ground = Image.new("RGB", im.size, (255, 255, 255))
    ground.paste(im, (0, 0), im)
    return ground


def whole_frame(size: tuple[int, int], *, own_cut: bool = False) -> Frame:
    """The whole picture, in steps of 16 and about as large as models draw."""
    w, h = size
    area = min(max(w * h, AREA_MIN), AREA_MAX_OWN_CUT if own_cut else AREA_MAX)
    k = (area / (w * h)) ** 0.5
    return Frame((0, 0, w, h), (max(4, round(w * k / 16)) * 16, max(4, round(h * k / 16)) * 16))


def shaped_frame(size: tuple[int, int], sent: tuple[int, int]) -> Frame:
    """The whole picture inside the shape ``sent``."""
    w, h = size
    bw, bh = max(w, round(h * sent[0] / sent[1])), max(h, round(w * sent[1] / sent[0]))
    x, y = (w - bw) // 2, (h - bh) // 2
    return Frame((x, y, x + bw, y + bh), sent)


def square_frame(mask: Image.Image) -> Frame:
    """A square around the painted part with as much again beside it. An instruction workflow
    is not told where to draw, so it is shown little else."""
    w, h = mask.size
    x0, y0, x1, y1 = mask.getbbox()
    side = min(max(2 * max(x1 - x0, y1 - y0), min(w, h) // 2), max(w, h))

    def start(a: int, b: int, full: int) -> int:
        if side >= full:
            return (full - side) // 2
        return min(max((a + b - side) // 2, 0), full - side)

    x, y = start(x0, x1, w), start(y0, y1, h)
    return Frame((x, y, x + side, y + side), (SQUARE, SQUARE))


def png(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def clear_mask(mask: Image.Image) -> Image.Image:
    """The mask as OpenAI's services read it: see-through where the picture may change."""
    out = Image.new("RGBA", mask.size, (0, 0, 0, 255))
    out.putalpha(ImageChops.invert(mask))
    return out


# --------------------------------------------------------------------------- #
# Which workflows can do it
# --------------------------------------------------------------------------- #

_DRAWN = re.compile(r"\b(anime|manga|manhwa|comics?|cartoons?|drawn|drawings?|illustrat\w+|sketch\w*|toons?|"
                    r"water-?colou?rs?|ink|line ?art|pixel art|cel.shad\w+|paint(?:ed|ing))\b", re.IGNORECASE)
_PHOTO = re.compile(r"\b(photo\w*|realis\w+|realistic|dslr|candid|film still|35 ?mm|50 ?mm|85 ?mm)\b", re.IGNORECASE)

#: Refusals that say the workflow cannot run as it is installed (a model file or a node is
#: missing): asking again changes nothing until somebody installs it.
NOT_INSTALLED = frozenset({"comfy_rejected", "missing_nodes", "missing_models", "spec_invalid"})


def style_of(*texts: str) -> str:
    """"drawn", "photo" or "" from the first text that says one of them (and not both)."""
    for text in texts:
        drawn, photo = bool(_DRAWN.search(text or "")), bool(_PHOTO.search(text or ""))
        if drawn != photo:
            return "drawn" if drawn else "photo"
    return ""


def _by_type(row: dict) -> dict[str, dict]:
    """The first input of each type."""
    out: dict[str, dict] = {}
    for i in row.get("inputs") or []:
        if isinstance(i, dict) and isinstance(i.get("name"), str) and not i.get("ignored"):
            out.setdefault(str(i.get("type") or ""), i)
    return out


def _named(row: dict) -> dict[str, dict]:
    return {i["name"]: i for i in row.get("inputs") or [] if isinstance(i, dict) and isinstance(i.get("name"), str)}


def _usable(row: dict) -> bool:
    if row.get("runnable") is False or row.get("problems") or str(row.get("output") or "image") != "image":
        return False
    kind, types, names = row.get("kind"), _by_type(row), _named(row)
    if "prompt" not in names:
        return False
    if kind == "inpaint":
        given = {"prompt", types.get("image", {}).get("name"), types.get("mask", {}).get("name")}
        fits = "image" in types and "mask" in types
    elif kind == "edit":
        one = types.get("images") or types.get("image")
        given = {"prompt", (one or {}).get("name")}
        fits = one is not None and int(one.get("min") or 1) <= 1
    else:
        return False
    # Anything else it cannot do without is something this page does not have.
    return fits and all(i.get("default") is not None or not i.get("required") or n in given for n, i in names.items())


def _file_for(i: dict, files: dict[str, list[str]]) -> str | None:
    """The file a model input gets: its default when that is there, else the one file whose name
    ends the same (the same file under another folder or with a date in front), else None. The
    default too when nobody says what is there."""
    default, there = str(i.get("default") or ""), files.get(str(i.get("folder") or ""))
    if there is None or not default or default in there:
        return default
    end = re.split(r"[\\/]", default)[-1].lower()
    allowed = i.get("choices") or there
    same = [f for f in there if f.lower().endswith(end) and f in allowed]
    return same[0] if len(same) == 1 else None


def _models(row: dict) -> list[dict]:
    return [i for i in _named(row).values() if i.get("type") == "model" and i.get("default")]


def about_a_file(job: dict) -> bool:
    """Whether a refusal says that a model file is not there."""
    return job.get("error_code") == "missing_models" or "not in list" in str(job.get("error") or "").lower()


def ways(rows: list[dict], jobs: list[dict], files: dict[str, list[str]] | None = None) -> list[dict]:
    """The workflows that can draw a part anew: ``{id, name, kind, style, works}``.

    The list says a workflow is well written, not that it can run. ``files`` (what the render
    backend can load now) says whether its model files are there, and overrules any older
    refusal over a file. Otherwise ``works`` is False when the last of ``jobs`` that ended, of this
    workflow or of another with the same model file, was refused because something is not
    installed. The caller leaves out refusals too old to count."""
    files = files or {}
    usable = [r for r in rows if isinstance(r.get("id"), str) and _usable(r)]
    file_of = {r["id"]: str(_named(r).get("model", {}).get("default") or "") for r in rows if isinstance(r.get("id"), str)}
    listed = {r["id"]: all(i.get("folder") in files for i in _models(r)) and bool(_models(r)) for r in usable}

    def works(r: dict) -> bool:
        if any(_file_for(i, files) is None for i in _models(r)):
            return False
        last = ("", True)
        for j in jobs:
            wid, at, good = str(j.get("workflow") or ""), str(j.get("finished_at") or ""), j.get("state") == "done"
            if not good and (j.get("error_code") not in NOT_INSTALLED or (listed[r["id"]] and about_a_file(j))):
                continue
            if at > last[0] and (wid == r["id"] or (file_of.get(wid) and file_of[wid] == file_of[r["id"]])):
                last = (at, good)
        return last[1]

    return [{"id": r["id"], "name": str(r.get("display_name") or r["id"])[:80], "kind": r["kind"],
             "style": style_of(str(r.get("display_name") or ""), str(r.get("description") or "")),
             "works": works(r)} for r in usable]


def choose(offered: list[dict], style: str) -> dict | None:
    """The working way that fits ``style`` best. One that takes a mask comes before one that
    works by instruction, but not when it draws in the other style. A picture of unknown style may
    be a photo, where a drawn spot shows most."""
    def rank(w: dict) -> int:
        match = 0 if w["style"] == (style or "photo") else 1 if not w["style"] else 4 if style else 2
        return match + (0 if w["kind"] == "inpaint" else 2)

    return min((w for w in offered if w["works"]), key=rank, default=None)


def frame_for(row: dict, mask: Image.Image) -> Frame:
    if row.get("kind") == "edit":
        return square_frame(mask)
    return whole_frame(mask.size, own_cut="context" in _named(row))


#: How a mask input says that its colours are the other way round (white = drawn anew is the rule).
_WHITE_NEW = re.compile(r"\bwhite\b[^.;,]{0,30}\b(repaint|redraw|drawn|change|edit|anew|inpaint)", re.IGNORECASE)
_BLACK_NEW = re.compile(r"\bblack\b[^.;,]{0,30}\b(repaint|redraw|drawn|change|edit|anew|inpaint)"
                        r"|\bwhite\b[^.;,]{0,30}\b(keep|kept|stays?|unchanged|protect)", re.IGNORECASE)
_CLEAR_NEW = re.compile(r"\b(transparent|see-through|alpha 0)\b[^.;,]{0,30}\b(repaint|redraw|drawn|change|edit|anew|inpaint)",
                        re.IGNORECASE)


def mask_as(row: dict, mask: Image.Image) -> Image.Image:
    """The mask in the form the workflow's own input asks for."""
    says = str(_by_type(row).get("mask", {}).get("description") or "")
    if not _WHITE_NEW.search(says):
        if _CLEAR_NEW.search(says):
            return clear_mask(mask)
        if _BLACK_NEW.search(says):
            return ImageChops.invert(mask)
    return mask


def job_inputs(row: dict, frame: Frame, picture: Image.Image, mask: Image.Image, prompt: str, seed: int,
               files: dict[str, list[str]] | None = None, *, without: str = "", denoise: float = DENOISE) -> dict:
    """The typed inputs of one job. ``without``: what must not be drawn, for a workflow that is told so."""
    im, m = frame.cut(picture, mask)
    names, types = _named(row), _by_type(row)

    def data(x: Image.Image) -> dict:
        return {"base64": base64.b64encode(png(x)).decode()}

    out: dict[str, Any] = {"prompt": prompt}
    for i in _models(row):
        name = _file_for(i, files or {})
        if name and name != i["default"]:
            out[i["name"]] = name
    if row.get("kind") == "inpaint":
        out[types["image"]["name"]] = data(im)
        out[types["mask"]["name"]] = data(mask_as(row, m))
    elif "images" in types:
        out[types["images"]["name"]] = [data(im)]
    else:
        out[types["image"]["name"]] = data(im)
    if "seed" in types:
        out[types["seed"]["name"]] = seed
    if "denoise" in names:
        out["denoise"] = denoise
    if without and "negative_prompt" in names:
        out["negative_prompt"] = without
    if "width" in names and "height" in names:
        out["width"], out["height"] = frame.size
        if names.get("custom_size", {}).get("type") == "bool":
            out["custom_size"] = True
    return out
