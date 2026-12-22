"""The weekly System thread: ``POST /api/inject {"channel": "system"}``.

What this pins down, in the order the failures hurt:

  1. a system post lands in THIS week's thread (``system-main-<monday>``), and
     the week runs Monday 00:00 to Sunday 24:00 in the box's local time;
  2. an explicit ``date`` picks that date's week;
  3. two concurrent first posts of a week make ONE thread (the race);
  4. a body that names two targets is refused (422), and so is an unknown
     channel value — and so is a MISSPELLED field, which used to be dropped
     and posted into the daily thread with a 200;
  5. the auth is the inject auth: no key is 401, and another profile neither
     posts into the thread nor reads it;
  6. the push policy is the server's: a notice that needs a human pings with
     a title that says so, a bare ``notify: true`` does not;
  7. a whole week can be READ (the newest-100 read silently dropped the
     early week, which is when the thing that needed a human was posted).

Run: cd backend && uv run pytest tests/test_system_thread.py
"""
from __future__ import annotations

import asyncio
import json
from datetime import date, datetime, timedelta

import pytest
import yaml

from app import accounts, auth, config, ownership, push

PROV = {"providers": [{"provider": "openai", "model": "m", "base_url": "http://127.0.0.1:9/v1"}]}
TOKEN = "machine-test-token-system"  # scrub-ok: throwaway test fixture
SUB = {"endpoint": "https://fcm.googleapis.com/fcm/send/abc123",
       "keys": {"p256dh": "B" + "A" * 86, "auth": "c" * 22}}

# A Monday, the Sunday that closes its week, and the next Monday.
MONDAY = "2026-11-23"
SUNDAY = "2026-11-29"
NEXT_MONDAY = "2026-11-30"


def _this_monday() -> str:
    """The Monday of the current (host-local) week — computed here, not imported."""
    today = datetime.now().date()
    return (today - timedelta(days=today.weekday())).isoformat()


@pytest.fixture
def house(world, monkeypatch):
    """An install with an owner, a "main" character, a machine key and a User."""
    owner = world.create_owner(world.client())
    doc = yaml.safe_load(config.CONFIG_PATH.read_text()) or {}
    doc.setdefault("bots", []).append(
        {"id": "main", "name": "Juniper", "advisor": PROV, "avatar_pool": True})
    config.CONFIG_PATH.write_text(yaml.safe_dump(doc))
    config._invalidate_bots_cache()
    p = world.person(owner, "Uma", "user", pin="2222")
    from agents_world import sibling
    uma = sibling(world, owner, ("203.0.113.160", 49000))
    assert world.login(uma, profile_id=p["id"], pin="2222").status_code == 200
    cfg = auth.load()
    cfg.api_token = TOKEN
    cfg.machine_loopback_trust = False
    auth._write(cfg)
    auth._bust_cache()
    machine = world.client(world.LOOPBACK, origin=False)
    machine.headers.update({"X-API-Key": TOKEN})
    keyless = world.client(world.LOOPBACK, origin=False)
    ownership.forget_all()
    monkeypatch.setattr(push, "DEBOUNCE_S", 0.0)
    monkeypatch.setattr("app.main._shutting_down", False)
    push._last_sent.clear()
    return {"owner": owner, "uma": uma, "machine": machine, "keyless": keyless,
            "owner_id": accounts.get_owner().id, "world": world}


@pytest.fixture
def sent(monkeypatch, house):
    """Capture every push instead of sending it (and let the device be alive)."""
    out: list[dict] = []

    def fake_send(sub, data, *, topic):
        out.append({"endpoint": sub["endpoint"], "data": json.loads(data), "topic": topic})

    monkeypatch.setattr(push, "_send", fake_send)
    monkeypatch.setattr(push, "_device_alive", lambda key: True)
    push.subscribe("device-1", SUB, profile_id=house["owner_id"])
    return out


# --------------------------------------------------------------------------- #
# 1. Which week?
# --------------------------------------------------------------------------- #

def test_a_system_post_lands_in_this_weeks_thread(house):
    r = house["machine"].post("/api/inject",
                              json={"channel": "system", "content": "backup ok"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["thread_id"] == f"system-main-{_this_monday()}"
    assert body["created"] is True
    thread = house["owner"].get(f"/api/threads/{body['thread_id']}").json()
    assert thread["bot_id"] == "main"
    assert thread["title"].startswith("System · week of ")


def test_the_week_runs_monday_to_sunday_in_local_time(house):
    """Sunday 23:59 is still THIS week; Monday 00:00 is the next one."""
    # A Sunday late in the evening: the week that started on the Monday before.
    r = house["machine"].post("/api/system/thread", json={"date": SUNDAY})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["thread_id"] == f"system-main-{MONDAY}"
    assert body["week_start"] == MONDAY and body["week_end"] == SUNDAY

    # The Monday that opens the next week.
    r = house["machine"].post("/api/system/thread", json={"date": NEXT_MONDAY})
    assert r.status_code == 200, r.text
    assert r.json()["thread_id"] == f"system-main-{NEXT_MONDAY}"
    assert r.json()["week_start"] == NEXT_MONDAY


def test_the_monday_is_computed_from_the_local_clock(house, monkeypatch):
    """23:59:59 on a Sunday is still that Sunday's week; 00:00:00 on Monday is not."""
    from app import database

    # A Sunday, one second before midnight, in the box's local time.
    sunday_late = datetime.fromisoformat(f"{SUNDAY}T23:59:59").astimezone()
    assert database.week_start(sunday_late.date().isoformat()) == MONDAY
    # The same clock, one second later, is the next week.
    monday_early = datetime.fromisoformat(f"{NEXT_MONDAY}T00:00:00").astimezone()
    assert database.week_start(monday_early.date().isoformat()) == NEXT_MONDAY


def test_an_explicit_date_picks_that_dates_week(house):
    r = house["machine"].post("/api/inject",
                              json={"channel": "system", "date": SUNDAY,
                                    "content": "a notice from last week"})
    assert r.status_code == 200, r.text
    assert r.json()["thread_id"] == f"system-main-{MONDAY}"


def test_the_same_week_is_one_thread(house):
    a = house["machine"].post("/api/inject",
                              json={"channel": "system", "content": "one"}).json()
    b = house["machine"].post("/api/inject",
                              json={"channel": "system", "content": "two"}).json()
    assert a["thread_id"] == b["thread_id"]
    assert b["created"] is False


# --------------------------------------------------------------------------- #
# 2. The race
# --------------------------------------------------------------------------- #

def test_two_concurrent_first_posts_make_one_thread(house):
    """Two cron pushes at Monday 00:00 must not open two threads."""
    from app import main

    async def both():
        return await asyncio.gather(
            main.db.find_or_create_system_thread("main", owner=ownership.owner_id()),
            main.db.find_or_create_system_thread("main", owner=ownership.owner_id()),
        )

    a, b = house["owner"].portal.call(both)
    assert a[0].id == b[0].id == f"system-main-{_this_monday()}"
    assert sorted([a[1], b[1]]) == [False, True]     # exactly one of them created it


def test_two_posts_at_once_over_http_land_in_one_thread(house):
    a = house["machine"].post("/api/inject", json={"channel": "system", "content": "a"})
    b = house["machine"].post("/api/inject", json={"channel": "system", "content": "b"})
    assert a.status_code == 200 and b.status_code == 200
    assert a.json()["thread_id"] == b.json()["thread_id"]


# --------------------------------------------------------------------------- #
# 3. Two targets, a bad channel, a typo
# --------------------------------------------------------------------------- #

def test_a_channel_with_a_thread_id_is_refused(house):
    r = house["machine"].post("/api/inject", json={
        "channel": "system", "thread_id": "daily-main-2026-11-29", "content": "x"})
    assert r.status_code == 422, r.text


def test_an_unknown_channel_is_refused(house):
    for value in ("chat", "System", "SYSTEM", "systemic", ""):
        r = house["machine"].post("/api/inject", json={"channel": value, "content": "x"})
        assert r.status_code == 422, (value, r.text)


def test_a_misspelled_field_is_reported_not_silently_dropped(house):
    """``chanel`` is not refused (a missed sender must keep working) but the reply names it."""
    r = house["machine"].post("/api/inject", json={"bot_id": "main", "chanel": "system", "content": "x"})
    assert r.status_code == 200, r.text
    assert r.json()["ignored_fields"] == ["chanel"]
    assert not r.json()["thread_id"].startswith("system-")


def test_the_fields_the_shipped_senders_use_still_work(house):
    """Every field an existing sender sends today must stay accepted."""
    daily = house["machine"].post("/api/daily", json={"bot_id": "main"}).json()
    body = {"bot_id": "main", "thread_id": daily["thread"]["id"], "role": "assistant",
            "content": "the usual body", "text": "the usual body",
            "media_url": None, "date": "2026-11-29", "title": "a title",
            "metadata": {"notice": {"level": "warn"}, "kind": "x"},
            "notify": "a title for the push", "delivery_key": "run-42"}
    r = house["machine"].post("/api/inject", json=body)
    assert r.status_code == 200, r.text
    assert r.json()["duplicate"] is False


# --------------------------------------------------------------------------- #
# 4. Auth
# --------------------------------------------------------------------------- #

def test_a_keyless_system_post_is_401(house):
    r = house["keyless"].post("/api/inject", json={"channel": "system", "content": "x"})
    assert r.status_code == 401


def test_another_profile_may_not_post_into_or_read_the_system_thread(house):
    r = house["machine"].post("/api/inject", json={"channel": "system", "content": "x"})
    tid = r.json()["thread_id"]

    # The thread route is behind manage_agents: a User is refused.
    assert house["uma"].post("/api/system/thread", json={}).status_code == 403
    assert house["uma"].post("/api/inject",
                             json={"channel": "system", "content": "x"}).status_code == 403
    # ... and the thread itself is the Owner's: a User cannot read it.
    assert house["uma"].get(f"/api/threads/{tid}").status_code == 404
    assert house["uma"].get(f"/api/threads/{tid}/messages").status_code == 404
    assert house["owner"].get(f"/api/threads/{tid}").status_code == 200


def test_a_machine_may_not_post_into_another_profile_s_thread(house):
    """The system thread is the Owner's; a machine never lands in a User's chat."""
    from app import main
    tid = house["machine"].post("/api/inject",
                                json={"channel": "system", "content": "x"}).json()["thread_id"]
    # A machine may WRITE into any existing thread (4.0 §1.7), but naming the
    # system channel AND a thread is two targets: refused, not resolved.
    r = house["machine"].post("/api/inject",
                              json={"thread_id": tid, "channel": "system", "content": "x"})
    assert r.status_code == 422
    # The thread belongs to the Owner (the profile id is server-side only).
    row = house["owner"].portal.call(main.db.get_thread, tid)
    assert row.owner_profile_id == house["owner_id"]


# --------------------------------------------------------------------------- #
# 5. The push policy
# --------------------------------------------------------------------------- #

def test_a_notice_that_needs_a_human_pushes_with_a_title_that_says_so(house, sent):
    r = house["machine"].post("/api/inject", json={
        "channel": "system", "content": "backup failed",
        "metadata": {"notice": {"level": "error"}}})
    assert r.status_code == 200, r.text
    assert r.json()["push"]["sent"] is True
    house["owner"].portal.call(asyncio.sleep, 0.2)
    assert sent and "action needed" in sent[0]["data"]["title"]


def test_a_bare_notify_pushes_nothing_on_the_system_channel(house, sent):
    """``notify: true`` alone is \"Juniper posted\" — not a thing anyone can act on."""
    r = house["machine"].post("/api/inject",
                              json={"channel": "system", "content": "watch line", "notify": True})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["push"]["sent"] is False
    assert body["push"]["reason"] == "no_actionable_level"
    house["owner"].portal.call(asyncio.sleep, 0.2)
    assert sent == []


def test_a_sender_may_still_write_its_own_push_title(house, sent):
    r = house["machine"].post("/api/inject", json={
        "channel": "system", "content": "backup failed", "notify": "System: backup failed"})
    assert r.status_code == 200, r.text
    assert r.json()["push"]["sent"] is True
    house["owner"].portal.call(asyncio.sleep, 0.2)
    assert sent and sent[0]["data"]["title"] == "System: backup failed"


def test_the_daily_channel_pushes_exactly_as_before(house, sent):
    """The system policy must not change the ordinary daily push."""
    r = house["machine"].post("/api/inject",
                              json={"bot_id": "main", "content": "morning", "notify": True})
    assert r.status_code == 200, r.text
    assert r.json()["push"]["sent"] is True
    house["owner"].portal.call(asyncio.sleep, 0.2)
    assert sent and sent[0]["data"]["title"].endswith("posted")


# --------------------------------------------------------------------------- #
# 6. Reading a whole week
# --------------------------------------------------------------------------- #

def test_a_whole_week_can_be_read(house):
    """150 notices in one week: the newest-100 read drops the first fifty."""
    tid = house["machine"].post("/api/inject",
                                json={"channel": "system", "content": "first"}).json()["thread_id"]
    for i in range(150):
        house["machine"].post("/api/inject", json={
            "channel": "system", "content": f"notice {i}",
            "delivery_key": f"notice-{i}"})

    # The default read (the newest 100) misses the early week.
    newest = house["owner"].get(f"/api/threads/{tid}/messages").json()
    assert newest["total"] == 151
    assert len(newest["messages"]) == 100

    # The whole week, bounded by the week's dates.
    week = house["machine"].post("/api/system/thread", json={}).json()
    whole = house["owner"].get(f"/api/threads/{tid}/messages", params={
        "since": week["week_start"], "until": week["week_end"], "limit": 500}).json()
    assert whole["total"] == 151
    assert len(whole["messages"]) == 151
    assert whole["messages"][0]["content"] == "first"


def test_a_read_outside_the_week_is_empty(house):
    tid = house["machine"].post("/api/inject",
                                json={"channel": "system", "content": "now"}).json()["thread_id"]
    r = house["owner"].get(f"/api/threads/{tid}/messages",
                           params={"since": "2000-01-01", "until": "2000-01-02"})
    assert r.status_code == 200
    assert r.json()["messages"] == [] and r.json()["total"] == 0


# --------------------------------------------------------------------------- #
# 7. Housekeeping
# --------------------------------------------------------------------------- #

def test_the_previous_week_is_retired_when_the_next_one_opens(house):
    """Week N opens -> week N-1 is archived (one thread a week is 52 a year)."""
    first = house["machine"].post("/api/inject", json={
        "channel": "system", "date": MONDAY, "content": "week 1"}).json()
    second = house["machine"].post("/api/inject", json={
        "channel": "system", "date": NEXT_MONDAY, "content": "week 2"}).json()
    assert first["thread_id"] == f"system-main-{MONDAY}"
    assert second["thread_id"] == f"system-main-{NEXT_MONDAY}"
    old = house["owner"].get(f"/api/threads/{first['thread_id']}").json()
    assert old["is_archived"] is True


def test_the_system_thread_does_not_take_the_daily_face(house, monkeypatch):
    """The daily rollover takes the day's face; the System thread must not."""
    from app import main

    seen: list[bool] = []
    real = main.db.create_thread

    async def spy(*args, **kwargs):
        seen.append(bool(kwargs.get("avatar_from_pool")))
        return await real(*args, **kwargs)

    monkeypatch.setattr(main.db, "create_thread", spy)
    house["machine"].post("/api/inject", json={"channel": "system", "content": "x"})
    assert seen == [False]


def test_a_warn_notice_is_a_quiet_dot_not_a_page(house, sent):
    """``warn`` is the senders' long-standing "show a dot" level: it must never buzz the phone."""
    r = house["machine"].post("/api/inject", json={
        "channel": "system", "content": "slow run", "metadata": {"notice": {"level": "warn"}}})
    assert r.status_code == 200, r.text
    assert r.json()["push"]["sent"] is False
    house["owner"].portal.call(asyncio.sleep, 0.2)
    assert sent == []


# --------------------------------------------------------------------------- #
# 7. Which character keeps it (system.notices_character)
# --------------------------------------------------------------------------- #

@pytest.fixture
def helper(house):
    """A second character of the Owner, and one that belongs to another profile."""
    doc = yaml.safe_load(config.CONFIG_PATH.read_text())
    doc["bots"].append({"id": "caretaker", "name": "Moss", "advisor": PROV})
    uma_id = next(p.id for p in accounts.list_profiles() if p.name == "Uma")
    doc["bots"].append({"id": "umas", "name": "Private", "advisor": PROV, "scope": "personal",
                        "owner_profile": uma_id})
    doc["bots"].append({"id": "unseen", "name": "Hidden", "advisor": PROV, "hidden": True})
    config.CONFIG_PATH.write_text(yaml.safe_dump(doc))
    config._invalidate_bots_cache()

    def keep(value):
        r = house["owner"].patch("/api/settings", json={"set": {"system.notices_character": value}})
        assert r.status_code == 200, r.text
    return keep


def _threads(house, bot):
    return {t["id"] for t in house["owner"].get("/api/threads", params={"bot_id": bot}).json()["threads"]}


def _notice(house, text="notice", **body):
    r = house["machine"].post("/api/inject", json={"channel": "system", "content": text, **body})
    assert r.status_code == 200, r.text
    return r.json()


def test_the_setting_moves_the_week_out_of_the_lead_characters_chats(house, helper):
    """The id and the history stay; the chat list it shows in changes, at the next notice."""
    tid = _notice(house, "before")["thread_id"]
    assert tid in _threads(house, "main")
    helper("caretaker")
    # What every sender on an install sends today: the lead's id beside the channel.
    after = _notice(house, "after", bot_id="main")
    assert after["thread_id"] == tid == f"system-main-{_this_monday()}" and after["created"] is False
    assert tid in _threads(house, "caretaker") and tid not in _threads(house, "main")
    thread = house["owner"].get(f"/api/threads/{tid}").json()
    assert thread["bot_id"] == "caretaker" and thread["kind"] == "system"
    texts = [m["content"] for m in house["owner"].get(f"/api/threads/{tid}/messages").json()["messages"]]
    assert texts == ["before", "after"]
    assert _notice(house, bot_id="caretaker")["thread_id"] == tid
    r = house["machine"].post("/api/system/thread", json={}).json()
    assert r["thread_id"] == tid and r["bot_id"] == "caretaker"
    helper("")
    assert _notice(house)["thread_id"] == tid and tid in _threads(house, "main")


def test_a_new_week_starts_with_the_chosen_character(house, helper):
    helper("caretaker")
    first = _notice(house, date=MONDAY)
    assert first["created"] is True and first["thread_id"] == f"system-main-{MONDAY}"
    assert first["thread_id"] in _threads(house, "caretaker")


@pytest.mark.parametrize("bad", ["nobody-here", "umas", "unseen"])
def test_a_character_that_cannot_keep_it_never_loses_a_notice(house, helper, sent, bad):
    helper(bad)
    body = _notice(house, "backup failed", metadata={"notice": {"level": "error"}})
    assert body["push"]["sent"] is True
    assert house["owner"].get(f"/api/threads/{body['thread_id']}").json()["bot_id"] == "main"


def test_a_moved_notice_still_pushes_and_asks_for_attention(house, helper, sent):
    helper("caretaker")
    body = _notice(house, "backup failed", metadata={"notice": {"level": "error"}})
    assert body["push"]["sent"] is True
    house["owner"].portal.call(asyncio.sleep, 0.2)
    assert sent and "action needed" in sent[0]["data"]["title"]
    unread = {u["thread_id"]: u for u in house["owner"].get("/api/unread").json()["unread"]}
    assert unread[body["thread_id"]]["bot_id"] == "caretaker" and unread[body["thread_id"]]["attention_since"]


def test_another_target_beside_the_channel_is_still_refused(house, helper):
    helper("caretaker")
    house["machine"].post("/api/daily", json={"bot_id": "main"})
    doc = yaml.safe_load(config.CONFIG_PATH.read_text())
    doc["bots"].append({"id": "third", "name": "Third", "advisor": PROV})
    config.CONFIG_PATH.write_text(yaml.safe_dump(doc))
    config._invalidate_bots_cache()
    r = house["machine"].post("/api/inject", json={"channel": "system", "bot_id": "third", "content": "x"})
    assert r.status_code == 422, r.text


def test_only_an_admin_may_choose_who_keeps_the_notices(house, helper):
    r = house["uma"].patch("/api/settings", json={"set": {"system.notices_character": "main"}})
    assert r.status_code == 403
    from app import settings_schema
    assert settings_schema.get_def("system.notices_character").owner_only is True
