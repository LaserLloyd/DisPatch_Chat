"""A config.yaml that cannot be read is never replaced.

``load_bots`` answered an unreadable file with the shipped roster and said nothing, and every
writer starts from ``load_bots``: one typo in a hand edit, and the next avatar upload (or the
kit sync at start-up) wrote the shipped bots over the whole house, API keys included.
"""
from __future__ import annotations

import pytest
import yaml

from app import config
from app import media_inventory as mi

GOOD = {"bots": [{"id": "sam", "name": "Sam", "api": {"provider": "custom", "api_key": "k-1"}},
                 {"id": "kim", "name": "Kim"}]}


@pytest.fixture
def roster(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "CONFIG_PATH", tmp_path / "config.yaml")
    for name in ("MEDIA_DIR", "FILES_DIR", "LOG_DIR", "BACKUP_DIR"):
        monkeypatch.setattr(config, name, tmp_path / name.split("_")[0].lower())
    monkeypatch.setattr(config, "_last_good_bots", None, raising=False)
    monkeypatch.setattr(config, "_roster_read_failed", None, raising=False)
    config._writer.seen = ()
    config._invalidate_bots_cache()
    yield config.CONFIG_PATH
    config._invalidate_bots_cache()


DAMAGED = {
    "a typo": "bots:\n  - id: sam\n    name: 'Sam\n  - id: kim\n",
    "a misspelt key": "bot:\n  - id: sam\n",
    "not a list": "bots:\n  sam: {name: Sam}\n",
    "a bad value": "bots:\n  - id: sam\n    order: first\n",
    "an entry without an id": "bots:\n  - id: sam\n  - idd: kim\n    name: Kim\n    api: {api_key: k-2}\n",
    "not text": b"\xff\xfe\x00bots",
}


@pytest.mark.parametrize("what", DAMAGED)
def test_no_writer_replaces_a_damaged_roster(roster, what):
    body = DAMAGED[what]
    roster.write_bytes(body if isinstance(body, bytes) else body.encode())
    before = roster.read_bytes()
    assert config.load_bots(), "the app still has something to show"
    for write in (lambda: config.upsert_bot(config.Bot(id="new", name="New")),
                  lambda: config.save_bot_avatar(config.load_bots()[0].id, "x.png"),
                  lambda: config.save_bot_order([{"id": config.load_bots()[0].id, "order": 3}])):
        with pytest.raises(config.RosterUnreadable, match="Nothing was changed"):
            write()
    assert roster.read_bytes() == before


def test_the_running_app_keeps_the_roster_it_had_and_recovers(roster):
    roster.write_text(yaml.safe_dump(GOOD), encoding="utf-8")
    assert {b.id for b in config.load_bots()} == {"sam", "kim"}
    roster.write_text("bots: [oops", encoding="utf-8")
    assert {b.id for b in config.load_bots()} == {"sam", "kim"}
    assert "line 1" in config.roster_problem()
    roster.write_text(yaml.safe_dump(GOOD) + "# repaired\n", encoding="utf-8")
    assert config.roster_problem() == ""
    config.upsert_bot(config.Bot(id="new", name="New"))
    assert {b["id"] for b in yaml.safe_load(roster.read_text(encoding="utf-8"))["bots"]} == {"sam", "kim", "new"}


def test_one_failed_read_does_not_cost_the_roster(roster, monkeypatch):
    """The file is fine again by the time it is written; what is being written is not."""
    roster.write_text(yaml.safe_dump(GOOD), encoding="utf-8")
    real, fails = type(roster).read_text, [1]

    def read_text(self, *a, **k):
        if self == roster and fails:
            fails.pop()
            raise PermissionError(13, "locked")
        return real(self, *a, **k)
    monkeypatch.setattr(type(roster), "read_text", read_text)
    with pytest.raises(config.RosterUnreadable):
        config.upsert_bot(config.Bot(id="new", name="New"))
    config.upsert_bot(config.Bot(id="new", name="New"))
    assert {b["id"] for b in yaml.safe_load(roster.read_text(encoding="utf-8"))["bots"]} == {"sam", "kim", "new"}


@pytest.mark.parametrize("body", ["", "{}\n", "bots: []\n"])
def test_a_file_with_nothing_in_it_is_still_a_first_run(roster, body):
    roster.write_text(body, encoding="utf-8")
    config.upsert_bot(config.Bot(id="new", name="New"))
    assert config.get_bot("new") is not None


def test_a_file_an_editor_has_just_emptied_is_not_a_first_run(roster):
    """The background kit sync read the emptied file as a first run and wrote the shipped bots."""
    roster.write_text(yaml.safe_dump(GOOD), encoding="utf-8")
    config.load_bots()
    roster.write_text("", encoding="utf-8")
    assert {b.id for b in config.load_bots()} == {"sam", "kim"}
    with pytest.raises(config.RosterUnreadable, match="empty"):
        config.upsert_bot(config.Bot(id="new", name="New"))
    assert roster.read_text(encoding="utf-8") == ""
    roster.write_text(yaml.safe_dump(GOOD), encoding="utf-8")
    config.upsert_bot(config.Bot(id="new", name="New"))


def test_a_hand_edit_between_the_read_and_the_write_is_not_undone(roster, monkeypatch):
    roster.write_text(yaml.safe_dump(GOOD), encoding="utf-8")
    edited = yaml.safe_dump({"bots": [*GOOD["bots"], {"id": "hand", "name": "Hand"}]})
    real, once = config._roster_entries, [1]

    def entries(bots):
        if once:
            once.pop()
            roster.write_text(edited, encoding="utf-8")        # an editor saves right now
        return real(bots)
    monkeypatch.setattr(config, "_roster_entries", entries)
    config.upsert_bot(config.Bot(id="new", name="New"))        # made again on the edited file
    assert {b.id for b in config.load_bots()} == {"sam", "kim", "hand", "new"}
    assert {b["id"] for b in yaml.safe_load(roster.read_text(encoding="utf-8"))["bots"]} == {
        "sam", "kim", "hand", "new"}


def test_a_file_that_keeps_changing_is_left_alone(roster, monkeypatch):
    roster.write_text(yaml.safe_dump(GOOD), encoding="utf-8")
    real, n = config._roster_entries, [0]

    def entries(bots):
        n[0] += 1
        roster.write_text(yaml.safe_dump(GOOD) + f"# {n[0]}\n", encoding="utf-8")
        return real(bots)
    monkeypatch.setattr(config, "_roster_entries", entries)
    with pytest.raises(config.RosterUnreadable, match="try again"):
        config.upsert_bot(config.Bot(id="new", name="New"))
    assert roster.read_text(encoding="utf-8").endswith(f"# {n[0]}\n")


def test_two_files_written_in_the_same_moment_are_two_files(roster):
    import os
    roster.write_text(yaml.safe_dump(GOOD), encoding="utf-8")
    os.utime(roster, ns=(1, 1))
    config.load_bots()
    other = roster.with_name("other")
    other.write_text(yaml.safe_dump(GOOD).replace("Kim", "Tim").replace("kim", "tim"), encoding="utf-8")
    os.utime(other, ns=(1, 1))
    os.replace(other, roster)
    assert {b.id for b in config.load_bots()} == {"sam", "tim"}


def test_the_orphan_sweep_leaves_every_picture_alone(roster, tmp_path):
    """The stand-in roster knows none of the family's bots, so all their pictures looked unused:
    moved to the trash, and deleted when it is emptied."""
    import os
    import sqlite3
    roster.write_text("bots: [oops", encoding="utf-8")
    pic = tmp_path / "avatars" / "sam-face.png"
    pic.parent.mkdir(exist_ok=True)
    pic.write_bytes(b"png")
    os.utime(pic, (1, 1))
    con = sqlite3.connect(":memory:")
    mi.ensure_schema(con)
    found = mi.find_orphans(con, tmp_path, grace_days=7)
    con.close()
    assert not found["candidates"] and "avatars" in found["refused"]


def test_the_app_says_so_in_plain_words_and_still_starts(world):
    owner = world.create_owner()
    world.settle()
    order = {"bots": [{"id": b.id, "order": i} for i, b in enumerate(config.load_bots())]}
    config.CONFIG_PATH.write_text("bots: [oops", encoding="utf-8")
    r = owner.put("/api/bots/order", json=order)
    assert r.status_code == 503, r.text
    assert r.json()["error"]["code"] == "roster_unreadable"
    assert "Nothing was changed" in r.json()["detail"]
    health = owner.get("/api/health").json()
    # Not "degraded": the shipped compose file starts the web server in front only when the
    # container check passes, so that word would lock everybody out over a typo.
    assert health["status"] == "ok" and health["roster_ok"] is False
    # A restart with the file still damaged: the start-up writers (app bots, the kit sync) must
    # neither replace it nor keep the family's chats down.
    config._last_good_bots = None
    config._invalidate_bots_cache()
    again = world.client()
    assert again.get("/api/health").json()["status"] == "ok"
    assert config.CONFIG_PATH.read_text(encoding="utf-8") == "bots: [oops"


def test_a_start_with_a_damaged_roster_forgets_no_delivered_chat(world):
    """The kit sync took the stand-in roster for the truth: every copy looked deleted, so the notes
    on what each had been given went, and after the repair every guide was posted again."""
    from app import kits
    world.create_owner()
    world.settle()                        # the sync drops notes on bots that do not exist ("p1")
    copies = [b.id for b in config.load_bots() if b.scope == "personal"] or ["p1"]

    def note(doc):
        doc["delivered"][copies[0]] = {"guide": 1}
    with kits._state_lock:
        kits._update_state(note)
    before = kits._state_path().read_bytes()
    config.CONFIG_PATH.write_text("bots: [oops", encoding="utf-8")
    config._last_good_bots = None                              # as after a restart
    config._invalidate_bots_cache()
    assert kits.apply_setup() is False
    assert kits._state_path().read_bytes() == before


def test_another_requests_look_does_not_vouch_for_a_stale_change(roster, monkeypatch):
    import threading
    roster.write_text(yaml.safe_dump(GOOD), encoding="utf-8")
    edited = yaml.safe_dump({"bots": [*GOOD["bots"], {"id": "hand", "name": "Hand"}]})
    real, once = config._roster_entries, [1]

    def entries(bots):
        if once:
            once.pop()
            roster.write_text(edited, encoding="utf-8")
            t = threading.Thread(target=config.load_bots)          # somebody else reads the edit
            t.start()
            t.join()
        return real(bots)
    monkeypatch.setattr(config, "_roster_entries", entries)
    config.save_bot_order([{"id": "kim", "order": 0}, {"id": "sam", "order": 1}])
    assert {b.id for b in config.load_bots()} == {"sam", "kim", "hand"}


def test_a_writer_that_read_the_raw_file_is_not_refused_for_an_old_look(roster):
    """Adopt and the migrations read config.yaml themselves: what this thread saw of it long ago
    says nothing about their change."""
    roster.write_text(yaml.safe_dump(GOOD), encoding="utf-8")
    config.load_bots()
    roster.write_text(yaml.safe_dump({"bots": GOOD["bots"][:1]}), encoding="utf-8")
    raw = yaml.safe_load(roster.read_text(encoding="utf-8"))["bots"]
    config._write_bots([*raw, {"id": "own", "name": "Own"}])
    assert {b.id for b in config.load_bots()} == {"sam", "own"}
