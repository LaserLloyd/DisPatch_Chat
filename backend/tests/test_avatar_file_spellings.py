"""An avatar file has one address.

``/static/avatars/<file>`` is refused to a profile that may not use the character it belongs to,
and the character is found from the file name in the URL. The static files behind it answer more
spellings than one: ``<file>/`` and ``<file>/.`` everywhere, and on Windows also another case, a
trailing dot, ``::$DATA``, a backslash and the short 8.3 name. Each of those found no character
and was served to anyone.
Run: cd backend && uv run pytest tests/test_avatar_file_spellings.py
"""
from __future__ import annotations

import pytest

from app import main

FACE = "beta-face.png"


@pytest.fixture
def kid(world, monkeypatch, tmp_path):
    owner = world.create_owner(world.client())
    pics = tmp_path / "avatars"
    pics.mkdir(exist_ok=True)
    (pics / FACE).write_bytes(b"\x89PNG beta")
    mount = next(r for r in main.app.routes if getattr(r, "name", "") == "avatars")
    monkeypatch.setattr(mount.app, "all_directories", [str(pics)])
    monkeypatch.setattr(main.config, "AVATAR_DIR", pics)
    main.config.save_bot_avatar("beta", FACE)
    p = world.person(owner, "Mia", "basic", household_bots=[])
    from agents_world import sibling
    c = sibling(world, owner, ("203.0.113.72", 41000))
    assert world.login(c, profile_id=p["id"]).status_code == 200
    assert owner.get(f"/static/avatars/{FACE}").status_code == 200
    return c


@pytest.mark.parametrize("name", [
    FACE, FACE + "/", FACE + "/%2E", FACE + "//", "x/%2E%2E/" + FACE, "/" + FACE, FACE.upper(),
    "BETA-Face.png", FACE + ".", FACE + "%20", FACE + "::$DATA", "%2E%5C" + FACE, "BETA-F~1.PNG",
])
def test_no_spelling_of_the_file_gets_past_the_character_check(kid, name):
    r = kid.get("/static/avatars/" + name)
    assert r.status_code in (403, 404), (name, r.status_code)
    assert b"PNG" not in r.content


def test_an_ordinary_name_is_still_served(world, kid, tmp_path):
    for name in ("shared default.png", "my.bot-face.webp", "a~b.png"):
        (tmp_path / "avatars" / name).write_bytes(b"ok")
        assert kid.get("/static/avatars/" + name).content == b"ok", name
