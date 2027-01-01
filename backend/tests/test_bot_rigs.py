"""A bot's talking character on disk: what is kept, which one a bot shows, and how long it lives."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from dataclasses import replace
from pathlib import Path

import pytest
from profiles_fixtures import scratch
from rig_samples import data_url, raw, rig

from app import (
    backups,
    bot_rigs,
    characters,
    characters_manage,
    config,
    kits,
    media_inventory,
    policy,
    profiles_service,
)

KIT = Path(__file__).parents[2] / "frontend" / "static" / "ui-theme" / "parts"


def _save(bot_id: str, **extra) -> None:
    bot_rigs.save(bot_id, raw(rig(**extra)))


def _template(bot_id="tmpl", **kw) -> config.Bot:
    return config.upsert_bot(config.Bot(
        id=bot_id, name=bot_id.title(), give_to=[],
        advisor={"providers": [{"provider": "openai_compatible", "model": "m1"}]}, **kw))


def _copy_of(pid: str, tpl: str = "tmpl", bot_id: str = "pcopy", **kw) -> config.Bot:
    return config.upsert_bot(config.Bot(id=bot_id, name="Copy", scope="personal", owner_profile=pid,
                                        template=tpl, **kw))


# --------------------------------------------------------------------------- #
# What is kept
# --------------------------------------------------------------------------- #


def _deep(n: int):
    v: object = 1
    for _ in range(n):
        v = [v]
    return v


HOSTILE = {
    "not a rig": ({"format": "other"}, "rig_invalid"),
    "a bool version": ({"version": True}, "rig_invalid"),
    "a newer version": ({"version": 2}, "rig_invalid"),
    "no size": ({"size": [0, 64]}, "rig_invalid"),
    "a huge size": ({"size": [9000, 64]}, "rig_invalid"),
    "no parts": ({"parts": []}, "rig_invalid"),
    "too many parts": ({"parts": [{"id": str(i)} for i in range(161)]}, "rig_invalid"),
    "a part that is not one": ({"parts": ["x"]}, "rig_invalid"),
    "too many shapes": ({"extras": [{"draw": [1] * 1501}]}, "rig_invalid"),
    "too many clips": ({"clips": {f"c{i}": {} for i in range(201)}}, "rig_invalid"),
    "too deep": ({"palette": _deep(30)}, "rig_invalid"),
    "too many values": ({"palette": [0] * 200_001}, "rig_invalid"),
    "a long string": ({"template": "a" * 20_001}, "rig_invalid"),
    "a web address": ({"template": "https://example.com/x.png"}, "rig_unsafe"),
    "a relative web address": ({"template": "  //example.com/x.png"}, "rig_unsafe"),
    "a script address": ({"template": "JavaScript:alert(1)"}, "rig_unsafe"),
    "a data address": ({"backdrop": "data:text/html,x"}, "rig_unsafe"),
    "a css url": ({"backdrop": "url(x)"}, "rig_unsafe"),
    "markup": ({"palette": {"a": "<img>"}}, "rig_unsafe"),
    "a control character": ({"template": "a\x00b"}, "rig_unsafe"),
    "a proto key": ({"palette": {"__proto__": 1}}, "rig_unsafe"),
    "a constructor key": ({"features": {"constructor": 1}}, "rig_unsafe"),
    "a handler key": ({"parts": [{"id": "a", "onload": "x"}]}, "rig_unsafe"),
    "an href": ({"parts": [{"id": "a", "href": "x"}]}, "rig_unsafe"),
    "a style object": ({"parts": [{"id": "a", "style": {"a": 1}}]}, "rig_unsafe"),
    "a long name": ({"name": "a" * 301}, "rig_invalid"),
    "a name with a control character": ({"author": "a\nb"}, "rig_invalid"),
    "a picture from elsewhere": ({"images": {"head": "https://example.com/a.png"}}, "rig_picture"),
    "a picture that lies": ({"images": {"head": data_url("png", label="jpeg")}}, "rig_picture"),
    "a picture that is not one": ({"images": {"head": "data:image/png;base64,aGVsbG8="}}, "rig_picture"),
    "a gif": ({"images": {"head": data_url("gif")}}, "rig_picture"),
    "a wide picture": ({"images": {"head": data_url("png", (4097, 4))}}, "rig_picture"),
    "too many dots": ({"images": {f"p{i}": data_url("png", (4096, 4096)) for i in range(4)}}, "rig_picture"),
    "too many pictures": ({"images": {f"p{i}": data_url() for i in range(61)}}, "rig_invalid"),
}


@pytest.mark.parametrize("label", HOSTILE)
def test_a_hostile_rig_is_refused_with_its_own_code(label):
    change, code = HOSTILE[label]
    with pytest.raises(bot_rigs.RigError) as e:
        bot_rigs.parse(raw({**rig(), **change}))
    assert (e.value.code, e.value.status) == (code, 422), label
    assert e.value.message.endswith(".")


@pytest.mark.parametrize("body", [
    b"not json", b'{"a": NaN}', b'{"a": Infinity}', b'{"format":"forge-rig","version":1,"size":[1e999,1]}',
    b"\xff\xfe", b"[" * 100_000, b'{"a":' * 100_000, b"9" * 10_000,
])
def test_text_that_is_not_plain_json_is_refused(body):
    with pytest.raises(bot_rigs.RigError):
        bot_rigs.parse(body)


def test_a_lone_surrogate_is_refused_not_a_crash():
    doc = rig(template="\ud800")
    with pytest.raises(bot_rigs.RigError):
        bot_rigs.encode(bot_rigs.parse(raw(doc)))


def test_the_size_cap_covers_what_is_read_and_what_is_written(monkeypatch):
    monkeypatch.setattr(bot_rigs, "MAX_BYTES", 2000)
    with pytest.raises(bot_rigs.RigError) as e:
        bot_rigs.parse(b" " * 2001)
    assert (e.value.code, e.value.status) == ("rig_too_large", 413)
    with pytest.raises(bot_rigs.RigError) as e:
        bot_rigs.encode({"a": "x" * 2000})
    assert e.value.code == "rig_too_large"


def test_a_name_is_free_text():
    assert bot_rigs.parse(raw(rig(name="<3 Robin", author="see http://example.com")))["name"] == "<3 Robin"


def test_the_kits_own_rigs_pass(tmp_path):
    """The thirteen rigs the kit ships, read out of its two scripts by node."""
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    script = (
        "const fs=require('fs'),vm=require('vm');"
        "const UI={stage:{rigs:{},animals:{}},part(){}};"
        "const g={UIComponents:UI,console};g.window=g;g.globalThis=g;g.self=g;vm.createContext(g);"
        f"for(const f of ['ui-rigs.js','ui-animals.js'])vm.runInContext(fs.readFileSync({json.dumps(str(KIT))}+'/'+f,'utf8'),g);"
        "process.stdout.write(JSON.stringify(UI.stage.rigs));")
    out = subprocess.run([node, "-e", script], capture_output=True, check=True, timeout=60).stdout
    rigs = json.loads(out)
    assert set(rigs) == set(bot_rigs.KIT_RIGS) and len(rigs) == 13
    for name, doc in rigs.items():
        assert bot_rigs.parse(json.dumps(doc).encode()), name


def test_every_shipped_pack_face_names_an_animal_the_kit_has(scratch, tmp_path):
    faces = sorted(bot_rigs.PICTURES.glob("*_*-face.png"))
    assert len(faces) == 8
    (tmp_path / "avatars").mkdir(exist_ok=True)
    for face in faces:
        name = face.name.partition("_")[2].removesuffix("-face.png")
        shutil.copy(face, tmp_path / "avatars" / "x-face.png")
        bot_rigs._FACE_HASHES.clear()
        assert bot_rigs.character_for(config.Bot(id="x", name="X", avatar="x-face.png")) == {
            "kind": "animal", "source": "pack", "name": name}


# --------------------------------------------------------------------------- #
# Where it is kept and which one a bot shows
# --------------------------------------------------------------------------- #


def test_the_file_is_private_and_only_a_roster_id_names_one(scratch):
    _template()
    _save("tmpl")
    path = bot_rigs.path_of("tmpl")
    assert path == bot_rigs.rig_dir() / "tmpl.json" and path.stat().st_mode & 0o077 == 0
    assert not list(bot_rigs.rig_dir().glob("*.partial")) and not list(bot_rigs.rig_dir().glob(".*"))
    assert bot_rigs.path_of("AI_Sage")                  # an older roster's agent bot
    for bad in ("../x", "a/b", "", "a.b", "a\n", "x" * 65):
        assert bot_rigs.path_of(bad) is None
    with pytest.raises(bot_rigs.RigError) as e:
        bot_rigs.save("nobody", raw())              # removed meanwhile: nothing is left behind
    assert e.value.code == "bot_not_found" and not (bot_rigs.rig_dir() / "nobody.json").exists()


def test_the_order_own_then_template_then_pack_animal(scratch, tmp_path):
    s = scratch
    s.admin()
    u = s.profile("Bram")
    _template()
    mine = _copy_of(u.id)
    assert bot_rigs.character_for(mine) is None
    (tmp_path / "avatars").mkdir(exist_ok=True)
    shutil.copy(next(bot_rigs.PICTURES.glob("*_owl-face.png")), tmp_path / "avatars" / "pcopy-face.png")
    mine = replace(mine, avatar="pcopy-face.png")
    assert bot_rigs.character_for(mine) == {"kind": "animal", "source": "pack", "name": "owl"}
    _save("tmpl")
    got = bot_rigs.character_for(mine)
    assert got["source"] == "template" and re.fullmatch(r"/api/bots/pcopy/rig\?v=\d+-\d+", got["url"])
    assert json.loads(bot_rigs.load_checked(mine))["name"] == "Robin"
    _save("pcopy", name="Mine")
    assert bot_rigs.character_for(mine)["source"] == "own"
    assert json.loads(bot_rigs.load_checked(mine))["name"] == "Mine"
    assert mine.to_dict()["rig"] == bot_rigs.character_for(mine)


def test_a_copy_with_its_own_picture_and_an_atlas_copy_take_no_template_rig(scratch):
    s = scratch
    s.admin()
    u = s.profile("Bram")
    _template()
    _template(kits.ATLAS)
    _save("tmpl")
    _save(kits.ATLAS)
    assert bot_rigs.character_for(_copy_of(u.id, overrides={"picture": True})) is None
    assert bot_rigs.character_for(_copy_of(u.id, tpl=kits.ATLAS, bot_id="patlas")) is None


def test_a_bad_file_on_disk_is_not_served_and_is_logged_once(scratch, caplog):
    _template()
    _save("tmpl")
    bot_rigs.path_of("tmpl").write_bytes(raw(rig(template="http://x")))
    bot = config.get_bot("tmpl")
    assert bot_rigs.load_checked(bot) is None and bot_rigs.load_checked(bot) is None
    assert [r.getMessage() for r in caplog.records if "talking character" in r.getMessage()] == [
        "the talking character of tmpl is not used: rig_unsafe"]
    _save("tmpl")
    assert bot_rigs.load_checked(bot)


# --------------------------------------------------------------------------- #
# How long it lives
# --------------------------------------------------------------------------- #


def test_detaching_a_copy_keeps_what_it_showed(scratch):
    s = scratch
    s.admin()
    u = s.profile("Bram")
    _template()
    _copy_of(u.id)
    _save("tmpl", name="Theirs")
    characters.remove("tmpl")                                   # template delete detaches first
    assert not bot_rigs.path_of("tmpl").exists()
    mine = config.get_bot("pcopy")
    assert bot_rigs.character_for(mine)["source"] == "own"
    assert json.loads(bot_rigs.load_checked(mine))["name"] == "Theirs"


def test_detaching_never_covers_a_rig_of_its_own(scratch):
    s = scratch
    s.admin()
    u = s.profile("Bram")
    _template()
    _copy_of(u.id)
    _save("tmpl", name="Theirs")
    _save("pcopy", name="Mine")
    characters.detach_copy("pcopy")
    assert json.loads(bot_rigs.path_of("pcopy").read_bytes())["name"] == "Mine"


def test_removing_bots_removes_their_rigs(scratch):
    s = scratch
    s.admin()
    u = s.profile("Bram")
    _template()
    mine = profiles_service.create_personal(u.id, {"name": "Mine"})
    _save("tmpl")
    _save(mine.id)
    characters.remove("tmpl")
    characters.remove_personal(mine.id, u.id)
    assert not list(bot_rigs.rig_dir().glob("*.json"))


def test_sharing_takes_the_rig_to_the_new_template(scratch):
    s = scratch
    s.connection()
    boss = s.admin()
    mine = profiles_service.create_personal(boss.id, {"name": "Robin"})
    _save(mine.id)
    got = characters_manage.share(policy.profile_principal(boss), mine.id)
    tid = got["template"]["id"]
    assert bot_rigs.character_for(config.get_bot(tid))["source"] == "own"
    assert bot_rigs.path_of(mine.id).is_file()                  # the original keeps its own


MADE_FROM = {"version": 1, "style": "", "set": {"shut": True}, "source": data_url(), "whole": data_url(),
             "extras": [{"meet": "left", "wear": "follows", "middle": 0.1, "worn": "a plain white top", "under": {"url": data_url()}}, {"how": "sways"}]}


def test_what_the_maker_keeps_for_the_next_time_is_kept_and_checked_like_every_picture():
    assert bot_rigs.parse(raw(rig(maker=MADE_FROM)))["maker"] == MADE_FROM
    for bad in ("https://example.com/a.png", "data:image/svg+xml;base64,AAAA", "x"):
        with pytest.raises(bot_rigs.RigError):
            bot_rigs.parse(raw(rig(maker={**MADE_FROM, "whole": bad})))
    with pytest.raises(bot_rigs.RigError):
        bot_rigs.parse(raw(rig(maker={**MADE_FROM, "more": data_url()})))
    with pytest.raises(bot_rigs.RigError):
        bot_rigs.parse(raw(rig(maker={**MADE_FROM, "extras": [{"under": {"url": "https://example.com/a.png"}}]})))


def test_a_chest_that_lost_its_pair_is_whole_again_when_it_is_read(scratch):
    def chest(pair):
        at = ([40, 90], [60, 90])
        half = [{"kind": "bust", "name": f"chest-{i + 1}", "at": at[i], "size": [8, 9], "turn": 0, "group": "chest" if pair else "",
                 "half": i + 1 if pair else 0, "other": {"at": at[1 - i], "size": [8, 9], "turn": 0} if pair else None} for i in (0, 1)]
        top = {"kind": "cloth", "name": "top", "over": ["chest"],
               "cover": {"outline": None, "mask": "top-mask", "hold": None} if pair else None}
        doc = rig(images={"head": data_url("webp"), "top-mask": data_url()})
        doc["parts"][0]["arts"]["rest"]["face"] = {"soft": [*half, top]}
        return doc
    mine = config.upsert_bot(config.Bot(id="robin", name="Robin"))
    for pair in (False, True):
        bot_rigs.save(mine.id, raw(chest(pair)))
        assert json.loads(bot_rigs.load_own(mine.id)) == chest(True)


def test_a_turned_mark_and_frames_set_by_hand_are_kept(scratch):
    mine = config.upsert_bot(config.Bot(id="robin", name="Robin"))
    doc = rig(views={"shoulders": {"x": 30, "y": 20.5, "w": 40}, "whole": {"x": 32, "y": 32, "w": 50}})
    half = [{"kind": "bust", "name": f"chest-{n}", "group": "chest", "half": n, "at": [20 * n, 40], "size": [8, 9], "turn": 0, "anchor": -35,
             "other": {"at": [60 - 20 * n, 40], "size": [8, 9], "turn": 0, "anchor": 12}} for n in (1, 2)]
    doc["parts"][0]["arts"]["rest"]["face"] = {"soft": half}
    bot_rigs.save(mine.id, raw(doc))
    assert json.loads(bot_rigs.load_own(mine.id)) == doc


def test_a_character_leaves_its_maker_without_the_picture_it_was_made_from(scratch):
    s = scratch
    s.connection()
    boss = s.admin()
    mine = profiles_service.create_personal(boss.id, {"name": "Robin"})
    _save(mine.id, maker=MADE_FROM)
    tid = characters_manage.share(policy.profile_principal(boss), mine.id)["template"]["id"]
    assert b'"maker"' in bot_rigs.load_own(mine.id)
    assert b'"maker"' not in bot_rigs.load_own(tid)
    assert bot_rigs.same_as(mine.id, tid), "the same character all the same"
    bot = next(b for b in json.loads("".join(profiles_service.export_chunks(boss.id)))["bots"] if b["id"] == mine.id)
    assert bot["rig"]["parts"] and "maker" not in bot["rig"]


def test_reset_drops_the_copys_own_rig(scratch):
    s = scratch
    s.connection()
    s.admin()
    u = s.profile("Bram")
    _template()
    profiles_service.set_give_to("tmpl", [u.id])
    mine = profiles_service.copy_of(u.id, "tmpl")
    _save("tmpl", name="Theirs")
    _save(mine.id, name="Mine")
    profiles_service.reset_personal(u.id, mine.id)
    assert not bot_rigs.path_of(mine.id).exists()
    assert bot_rigs.character_for(config.get_bot(mine.id))["source"] == "template"


def test_backup_restore_listing_and_export_know_about_rigs(scratch):
    s = scratch
    s.admin()
    u = s.profile("Bram")
    mine = profiles_service.create_personal(u.id, {"name": "Mine"})
    plain = profiles_service.create_personal(u.id, {"name": "Plain"})
    _save(mine.id)
    assert "bot-rigs" in backups.DATA_DIRS and backups._allowed_top("bot-rigs")
    row = backups.create_archive("a-test-passphrase")  # scrub-ok: test fixture
    manifest = backups.read_archive(backups.archive_dir() / row["name"], "a-test-passphrase")
    assert f"bot-rigs/{mine.id}.json" in {f["path"] for f in manifest["files"]}
    assert any("bot-rigs/" in w["writes"] and not w["covered"] for w in media_inventory.WRITERS)
    bots = {b["id"]: b for b in json.loads("".join(profiles_service.export_chunks(u.id)))["bots"]}
    assert bots[mine.id]["rig"] == json.loads(bot_rigs.path_of(mine.id).read_bytes())
    assert bots[plain.id]["rig"] is None


def test_a_picture_is_left_alone(scratch, tmp_path):
    _template(avatar="tmpl-face.png")
    (tmp_path / "avatars").mkdir(exist_ok=True)
    (tmp_path / "avatars" / "tmpl-face.png").write_bytes(b"face")
    _save("tmpl")
    assert bot_rigs.delete("tmpl") is True and bot_rigs.delete("tmpl") is False
    assert (tmp_path / "avatars" / "tmpl-face.png").read_bytes() == b"face"


def test_an_export_leaves_out_a_templates_rig_and_a_bad_file(scratch):
    s = scratch
    s.connection()
    s.admin()
    u = s.profile("Bram")
    _template()
    profiles_service.set_give_to("tmpl", [u.id])
    _save("tmpl")
    mine = profiles_service.create_personal(u.id, {"name": "Mine"})
    _save(mine.id)
    bot_rigs.path_of(mine.id).write_bytes(raw(rig(template="http://x")))
    bots = json.loads("".join(profiles_service.export_chunks(u.id)))["bots"]
    assert len(bots) == 2 and all(b["rig"] is None for b in bots)


def test_the_export_hands_out_one_rig_at_a_time(scratch):
    s = scratch
    s.admin()
    u = s.profile("Bram")
    for name in ("One", "Two"):
        _save(profiles_service.create_personal(u.id, {"name": name}).id)
    assert max(chunk.count('"format":"forge-rig"') for chunk in profiles_service.export_chunks(u.id)) == 1


def test_a_new_bot_takes_nothing_over_from_an_earlier_one_of_its_id(scratch):
    _template("other")
    left = bot_rigs.path_of("tmpl")
    bot_rigs.rig_dir().mkdir(parents=True)
    left.write_bytes(raw())
    _template()                                             # a new household bot, the same id
    assert not left.exists() and bot_rigs.character_for(config.get_bot("tmpl")) is None
    _save("tmpl")
    _template()                                             # an update of a bot that is there
    config.update_bot("tmpl", lambda b: replace(b, description="changed"))
    assert left.is_file()


def test_a_roster_damaged_at_the_moment_of_a_write_costs_no_bot_its_character(scratch, monkeypatch):
    _template()
    _save("tmpl")
    monkeypatch.setattr(config, "_read_roster", lambda: ([], "it is not valid YAML"))
    config._forget_old_rigs([{"id": "tmpl"}])               # nothing can be told apart: nothing is new
    assert bot_rigs.path_of("tmpl").is_file()


@pytest.mark.parametrize("still", ["/api/me", "elsewhere.png", ["x"], {"a": 1}, 7])
def test_the_still_picture_is_no_address_either(still):
    with pytest.raises(bot_rigs.RigError) as e:
        bot_rigs.check(rig(still=still))
    assert e.value.code == "rig_picture"


def test_first_run_forgets_what_was_left_behind(scratch):
    bot_rigs.rig_dir().mkdir(parents=True)
    left = bot_rigs.path_of(config.DEFAULT_BOTS[0].id)
    left.write_bytes(raw())
    Path(config.CONFIG_PATH).unlink()
    config._invalidate_bots_cache()
    config.load_bots()
    assert not left.exists()


def test_a_rig_that_cannot_be_removed_is_not_called_gone_but_clearing_up_goes_on(scratch):
    _template()
    _template("other")
    _save("tmpl")
    bot_rigs.rig_dir().chmod(0o500)
    try:
        with pytest.raises(bot_rigs.RigError) as e:
            bot_rigs.remove("tmpl")
        assert (e.value.code, e.value.status) == ("rig_not_removed", 500)
        assert bot_rigs.delete("tmpl") is False
        characters.remove("tmpl")                           # the bot still goes
    finally:
        bot_rigs.rig_dir().chmod(0o700)
    assert config.get_bot("tmpl") is None


def _relinked(s, *, own_picture=False, own_rig=False):
    s.connection()
    s.admin()
    u = s.profile("Bram")
    folder = Path(config.AVATAR_DIR)
    folder.mkdir(exist_ok=True)
    (folder / "tmpl-face.png").write_bytes(b"the household face")
    _template(avatar="tmpl-face.png")
    profiles_service.set_give_to("tmpl", [u.id])
    mine = profiles_service.copy_of(u.id, "tmpl")
    _save("tmpl", name="Theirs")
    characters.detach_copy(mine.id)
    assert bot_rigs.path_of(mine.id).is_file()
    if own_picture:
        (folder / config.get_bot(mine.id).avatar).write_bytes(b"their own face")
    if own_rig:
        _save(mine.id, name="Mine")
    again, _ = profiles_service.make_copy(u, "tmpl")
    assert again.id == mine.id and again.template == "tmpl"
    return again


def test_linking_again_drops_the_rig_that_was_taken_along(scratch):
    again = _relinked(scratch)
    assert not bot_rigs.path_of(again.id).exists()
    assert bot_rigs.character_for(again)["source"] == "template"


@pytest.mark.parametrize("change", ["own_picture", "own_rig"])
def test_linking_again_keeps_what_is_the_owners(scratch, change):
    again = _relinked(scratch, **{change: True})
    assert bot_rigs.character_for(again)["source"] == "own"
