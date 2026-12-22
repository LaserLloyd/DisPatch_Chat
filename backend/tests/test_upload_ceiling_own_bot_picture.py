"""``POST /api/me/characters/{id}/avatar`` has the size ceiling every other upload has.

Without one the whole body was written to the temp folder before the handler looked at it, so
anyone who may make a bot (the shared default profile included) could fill the disk with one
request. Run: cd backend && uv run pytest tests/test_upload_ceiling_own_bot_picture.py
"""
from __future__ import annotations

from fastapi import UploadFile
from fastapi.routing import APIRoute

from app import main, profiles_service


def test_a_picture_for_your_own_bot_is_refused_by_size_before_it_is_stored(world, monkeypatch):
    owner = world.create_owner(world.client())
    monkeypatch.setattr(profiles_service, "MAX_AVATAR_BYTES", 10)
    monkeypatch.setattr(main, "_MULTIPART_SLACK", 200)
    r = owner.post("/api/me/characters/nobody/avatar", files={"file": ("a.png", b"0" * 4000, "image/png")})
    assert r.status_code == 413, r.text


def test_every_upload_route_of_the_shell_has_a_ceiling():
    bare = []
    for r in main.app.routes:
        if not isinstance(r, APIRoute) or "POST" not in r.methods or r.path.startswith("/api/apps/"):
            continue
        takes_file = any(getattr(f.field_info, "annotation", None) in (UploadFile, UploadFile | None)
                         for f in r.dependant.body_params)
        if takes_file and main._upload_ceiling(r.path.replace("{", "").replace("}", "")) is None:
            bare.append(r.path)
    assert bare == []
