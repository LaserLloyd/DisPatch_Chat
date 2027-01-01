"""The talking character over HTTP: the picture's access rules, route for route, and no machine writes.

``hh`` (test_characters_manage) is the household: Olive the Owner, Eve an Admin, Max a User, Dee a
Basic profile, Lobby the PIN-less default profile an unsigned device becomes, and a machine
holding the API key.
"""
from __future__ import annotations

import asyncio
import base64
import io
import os
from types import SimpleNamespace

import pytest
from agents_world import sibling
from PIL import Image
from rig_samples import raw, rig
from test_characters_manage import _copy, hh

from app import accounts, auth, bot_rigs, bot_rigs_api, config, profiles_service
from app.ws import manager

__all__ = ["hh"]

JSON = {"Content-Type": "application/json"}


def _face(bot_id: str) -> None:
    config.AVATAR_DIR.mkdir(parents=True, exist_ok=True)
    (config.AVATAR_DIR / f"{bot_id}-face.png").write_bytes(b"\x89PNG\r\n\x1a\n" + bot_id.encode())
    config.save_bot_avatar(bot_id, f"{bot_id}-face.png")


@pytest.fixture
def bots(hh, monkeypatch, tmp_path):
    """The household with a picture and a rig on each kind of bot."""
    monkeypatch.setattr(config, "AVATAR_DIR", tmp_path / "avatars")
    ids = SimpleNamespace(
        tmpl="tmpl", tmplb="tmplb",
        max=profiles_service.create_personal(hh.ids["Max"], {"name": "Maxs"}).id,
        maxcopy=_copy(hh.ids["Max"]).id,
        deecopy=_copy(hh.ids["Dee"]).id,
        eve=profiles_service.create_personal(hh.ids["Eve"], {"name": "Eves"}).id,
        olive=profiles_service.create_personal(hh.oid, {"name": "Olives"}).id)
    for bid in vars(ids).values():
        _face(bid)
        bot_rigs.save(bid, raw())
    return ids


def _signed_out(hh):
    c = sibling(hh.world, hh.Olive, ("203.0.113.99", 42200))
    auth.set_lock_target("profile_list", None)
    return c


def _callers(hh):
    """name -> a callable giving the client (some need the default profile switched first)."""
    def as_(name):
        auth.set_lock_target("default_profile", hh.ids["Lobby"])
        if name == "machine":
            return hh.machine
        if name == "out":
            return _signed_out(hh)
        if name == "lobby":
            return hh.lobby
        return getattr(hh, name)
    return as_


def _send(client, method, url):
    if method == "PUT":
        return client.put(url, content=raw(), headers=JSON)
    return getattr(client, method.lower())(url)


CALLERS = ("Olive", "Eve", "Max", "Dee", "lobby", "machine", "out")
TARGETS = ("tmpl", "tmplb", "max", "maxcopy", "deecopy", "eve", "olive")


def test_reading_a_rig_follows_the_picture_for_every_caller(hh, bots):
    as_ = _callers(hh)
    seen = {}
    for who in CALLERS:
        for target in TARGETS:
            bid = getattr(bots, target)
            c = as_(who)
            picture, got = c.get(f"/api/bots/{bid}/avatar"), c.get(f"/api/bots/{bid}/rig")
            assert got.status_code == picture.status_code, (who, target, got.text, picture.text)
            seen[who, target] = got.status_code
    assert seen["Olive", "tmplb"] == seen["Eve", "tmpl"] == seen["Max", "tmpl"] == 200
    assert seen["machine", "olive"] == 200                  # the Owner's own bot, as for its picture
    # a household bot off the list: a User or Basic profile has its copy, not the template
    assert seen["Max", "tmplb"] == seen["Dee", "tmplb"] == 403
    assert seen["Max", "maxcopy"] == 200
    for who in ("Olive", "Eve", "Dee", "lobby"):
        assert seen[who, "max"] == 404, who                 # another profile's own bot, Admins included
    assert seen["Max", "max"] == seen["Dee", "deecopy"] == 200
    assert all(seen["out", t] == 401 for t in TARGETS)


def test_only_who_may_change_a_bot_gets_what_its_character_was_made_from(hh, bots):
    from rig_samples import data_url, rig
    for bid in (bots.tmpl, bots.max):
        bot_rigs.save(bid, raw(rig(maker={"version": 1, "whole": data_url()})))
    bot_rigs.delete(bots.maxcopy)                            # it shows the template's
    as_ = _callers(hh)
    has = lambda who, bid: "maker" in as_(who).get(f"/api/bots/{bid}/rig").json()      # noqa: E731
    assert has("Olive", bots.tmpl) and has("Max", bots.max)
    assert not has("Max", bots.tmpl) and not has("Max", bots.maxcopy) and not has("machine", bots.tmpl)


#: who may PUT / DELETE ``/api/bots/<id>/rig``; everything else listed is refused with that status.
BOTS_WRITE = {
    "Olive": {"tmpl": 200, "tmplb": 200, "olive": 200, "max": 404, "eve": 404},
    "Eve": {"tmpl": 200, "tmplb": 200, "eve": 200, "max": 404, "olive": 404},
    "Max": {"tmpl": 403, "max": 403, "maxcopy": 403, "eve": 403},   # no manage_characters: the gate first
    "Dee": {"tmpl": 403, "deecopy": 403, "max": 403},
    "lobby": {"tmpl": 403, "max": 403},
    "machine": {"tmpl": 401, "max": 401},
    "out": {"tmpl": 401, "max": 401},
}
#: the same for ``/api/me/characters/<id>/rig``.
ME_WRITE = {
    "Olive": {"olive": 200, "tmpl": 404, "max": 404},
    "Eve": {"eve": 200, "max": 404},
    "Max": {"max": 200, "maxcopy": 200, "tmpl": 404, "eve": 404},
    "Dee": {"deecopy": 403, "max": 403},
    "lobby": {"max": 404},
    "machine": {"max": 401},
    "out": {"max": 401},
}


def _grant_pictures(hh):
    r = hh.Olive.patch(f"/api/people/{hh.ids['Dee']}", json={"grants": ["use_images"]})
    assert r.status_code == 200 and r.json()["grants"] == ["use_images"], r.text
    r = hh.Dee.post("/api/auth/login", json={"profile_id": hh.ids["Dee"]})
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("granted", [False, True], ids=["plain", "basic-with-use-images"])
@pytest.mark.parametrize("method", ["PUT", "DELETE"])
@pytest.mark.parametrize("base,table", [("/api/bots", BOTS_WRITE), ("/api/me/characters", ME_WRITE)],
                         ids=["bots", "me"])
def test_writing_a_rig_is_for_who_may_change_the_picture(hh, bots, base, table, method, granted):
    if granted:
        _grant_pictures(hh)
    as_ = _callers(hh)
    for who, row in table.items():
        for target, status in row.items():
            bid = getattr(bots, target)
            bot_rigs.save(bid, raw(rig(name="Before")))
            r = _send(as_(who), method, f"{base}/{bid}/rig")
            allowed = {status} if status != 401 else {401, 403}
            assert r.status_code in allowed, (who, target, r.status_code, r.text)
            kept = bot_rigs.path_of(bid)
            if status != 200:
                assert kept.is_file() and b"Before" in kept.read_bytes(), (who, target)
            elif method == "PUT":
                assert b"Robin" in kept.read_bytes()
                assert r.json()["ok"] and r.json()["rig"]["source"] == "own"
            else:
                assert not kept.exists() and r.json()["removed"] is True


def test_a_static_address_never_serves_a_rig(hh, bots):
    for url in ("/static/avatars/../bot-rigs/tmpl.json", "/static/avatars/%2e%2e/bot-rigs/tmpl.json",
                "/static/avatars/tmpl.json", "/bot-rigs/tmpl.json", "/static/bot-rigs/tmpl.json"):
        r = hh.Olive.get(url)
        assert b"forge-rig" not in r.content, url


def test_what_is_served_cannot_run_and_the_record_names_it(hh, bots):
    url = hh.Max.get("/api/bots").json()
    record = next(b for b in url["bots"] if b["id"] == bots.max)
    assert record["rig"]["kind"] == "saved" and "forge-rig" not in str(url)
    r = hh.Max.get(record["rig"]["url"])
    assert r.status_code == 200 and r.json()["format"] == "forge-rig"
    assert r.headers["content-type"] == "application/json"
    assert r.headers["content-security-policy"] == "default-src 'none'; sandbox"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["cache-control"] == "private, no-cache"
    bot_rigs.path_of(bots.max).write_bytes(raw(rig(template="http://x")))
    assert hh.Max.get(record["rig"]["url"]).status_code == 404        # checked on the way out too


def test_the_manage_rows_say_who_may_make_one(hh, bots):
    def rows(c):
        d = c.get("/api/characters/manage").json()
        return {r["id"]: r for r in d["mine"] + d.get("household", [])}
    eve, maxx, dee = rows(hh.Eve), rows(hh.Max), rows(hh.Dee)
    assert eve["tmpl"]["actions"]["rig"] is True and eve["tmpl"]["rig"]["source"] == "own"
    assert maxx[bots.maxcopy]["actions"]["rig"] is True
    assert dee[bots.deecopy]["actions"]["rig"] is False and dee[bots.deecopy]["rig"]["kind"] == "saved"


def test_a_write_tells_every_tab_and_is_audited(hh, bots, monkeypatch):
    frames = []

    async def broadcast(frame, *a, **kw):
        frames.append(frame)
    monkeypatch.setattr(manager, "broadcast", broadcast)
    assert hh.Max.delete(f"/api/me/characters/{bots.max}/rig").json() == {"ok": True, "removed": True, "rig": None}
    assert [f["type"] for f in frames] == ["bots"]
    assert next(b for b in frames[0]["bots"] if b["id"] == bots.max)["rig"] is None
    assert hh.Max.delete(f"/api/me/characters/{bots.max}/rig").json()["removed"] is False
    assert len(frames) == 1                                  # nothing changed, nothing said
    assert hh.Max.put(f"/api/me/characters/{bots.max}/rig", content=raw(), headers=JSON).status_code == 200
    with accounts.connect() as con:
        kinds = [r[0] for r in con.execute("SELECT kind FROM activity WHERE subject=?", (bots.max,))]
    assert "character.rig" in kinds and "character.rig_remove" in kinds


def test_what_remains_after_removing_a_copys_own_rig_is_the_templates(hh, bots):
    r = hh.Max.delete(f"/api/me/characters/{bots.maxcopy}/rig")
    assert r.json()["removed"] is True and r.json()["rig"]["source"] == "template"


def test_refusals_carry_a_code_and_a_sentence(hh, bots):
    url = f"/api/me/characters/{bots.max}/rig"
    for body, status, code in ((b"nonsense", 422, "rig_invalid"), (raw(rig(template="http://x")), 422, "rig_unsafe"),
                               (b'{"format":"forge-rig","version":1,"size":[1e999,1]}', 422, "rig_invalid")):
        r = hh.Max.put(url, content=body, headers=JSON)
        assert (r.status_code, r.json()["error"]["code"]) == (status, code), r.text
        assert r.json()["detail"].endswith(".")
    bot_rigs.delete(bots.max)
    r = hh.Max.get(f"/api/bots/{bots.max}/rig")
    assert (r.status_code, r.json()["error"]["code"]) == (404, "rig_not_found")


def test_a_rig_may_be_larger_than_other_json_but_not_than_the_kit_allows(hh, bots, monkeypatch):
    buf = io.BytesIO()
    Image.frombytes("RGB", (1500, 1500), os.urandom(1500 * 1500 * 3)).save(buf, "PNG")
    big = rig(images={"head": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()})
    body = raw(big)
    assert 8 * 1024 * 1024 < len(body) < bot_rigs.MAX_BYTES
    url = f"/api/me/characters/{bots.max}/rig"
    assert hh.Max.put(url, content=body, headers=JSON).status_code == 200
    monkeypatch.setattr(bot_rigs, "MAX_BYTES", 1000)
    for u in (url, "/api/bots/tmpl/rig"):
        assert (hh.Olive if "tmpl" in u else hh.Max).put(u, content=body, headers=JSON).status_code == 413
    assert hh.Max.put(url, content=iter([b"x" * 10]), headers=JSON).status_code == 411       # no declared size


def test_the_body_is_counted_as_it_is_read(monkeypatch):
    monkeypatch.setattr(bot_rigs, "MAX_BYTES", 10)

    class Lying:
        async def stream(self):
            for _ in range(3):
                yield b"x" * 8
            raise AssertionError("read past the cap")

    with pytest.raises(Exception) as e:
        asyncio.run(bot_rigs_api._body(Lying()))
    assert e.value.status_code == 413 and e.value.code == "rig_too_large"


def test_a_cross_site_write_is_refused(hh, bots):
    r = hh.Max.put(f"/api/me/characters/{bots.max}/rig", content=raw(rig(name="Elsewhere")),
                   headers={**JSON, "Origin": "http://evil.example"})
    assert r.status_code == 403 and b"Elsewhere" not in bot_rigs.path_of(bots.max).read_bytes()



def test_a_rig_that_cannot_be_removed_answers_500_with_a_sentence(hh, bots):
    bot_rigs.rig_dir().chmod(0o500)
    try:
        r = hh.Max.delete(f"/api/me/characters/{bots.max}/rig")
    finally:
        bot_rigs.rig_dir().chmod(0o700)
    assert (r.status_code, r.json()["error"]["code"]) == (500, "rig_not_removed"), r.text
    assert r.json()["detail"].endswith(".") and bot_rigs.path_of(bots.max).is_file()


def test_a_row_says_when_the_picture_is_newer_than_the_own_character(hh, bots):
    def row(bid):
        d = hh.Max.get("/api/characters/manage").json()
        return next(r for r in d["mine"] if r["id"] == bid)
    face = config.AVATAR_DIR / f"{bots.max}-face.png"
    when = bot_rigs.path_of(bots.max).stat().st_mtime_ns
    os.utime(face, ns=(when, when - 1))
    assert row(bots.max)["rig_stale"] is False
    os.utime(face, ns=(when, when + 5_000_000_000))
    assert row(bots.max)["rig_stale"] is True
    bot_rigs.delete(bots.maxcopy)                            # the template's is never "stale"
    assert row(bots.maxcopy)["rig"]["source"] == "template" and row(bots.maxcopy)["rig_stale"] is False
