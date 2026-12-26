"""Made-up talking characters for the rig tests (the shape the kit's maker builds)."""
from __future__ import annotations

import base64
import io
import json

from PIL import Image


def data_url(kind: str = "png", size: tuple[int, int] = (8, 8), label: str | None = None) -> str:
    buf = io.BytesIO()
    Image.new("RGB", size, (200, 120, 40)).save(buf, kind.upper())
    return f"data:image/{label or kind};base64," + base64.b64encode(buf.getvalue()).decode()


def rig(name: str = "Robin", **extra) -> dict:
    doc = {
        "format": "forge-rig", "version": 1, "name": name, "author": "", "license": "",
        "origin": "made with ThemeForge maker, parts drawn by MiniMax", "template": "flat-front-face",
        "size": [64, 64], "focus": {"x": 32, "y": 30, "w": 40, "face": 24}, "style": "smooth",
        "features": {"eyes": "present", "brows": "none", "mouth": "present"},
        "images": {"head": data_url("webp")},
        "parts": [
            {"id": "head", "tags": ["head"], "pivot": [32, 50], "z": 10,
             "arts": {"rest": {"image": "head", "at": [0, 0, 64, 64]}}},
            {"id": "mouth", "tags": ["mouth"], "parent": "head", "swap": {"by": "mouth"},
             "moves": {"head.turn": {"x": 0.02}},
             "arts": {"closed": {"draw": [{"path": "M20 40Q32 44 44 40", "stroke": "#402020", "width": 2}]}}},
        ],
    }
    doc.update(extra)
    return doc


def raw(doc: dict | None = None) -> bytes:
    return json.dumps(rig() if doc is None else doc).encode()
