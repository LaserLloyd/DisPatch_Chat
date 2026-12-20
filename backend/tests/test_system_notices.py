"""System thread kind: machine-made notices never spend pictures and flag attention.

Run: cd backend && uv run pytest tests/test_system_notices.py
"""
from __future__ import annotations

import asyncio
import sqlite3
import uuid

import pytest
import yaml

from app import accounts, auth, avatar_pool, config, ownership, push

PROV = {"providers": [{"provider": "openai", "model": "m", "base_url": "http://127.0.0.1:9/v1"}]}
TOKEN = "machine-test-token-notices"  # scrub-ok: throwaway test fixture


def _seed_pair(bot_id: str, tag: str) -> str:
    """A complete hand-dropped pair in the ready folder."""
    d = avatar_pool.ready_dir(bot_id)
    d.mkdir(parents=True, exist_ok=True)
    stem = f"pair-{tag}"
    (d / f"{stem}-face.png").write_bytes(f"FACE-{tag}-{uuid.uuid4().hex}".encode())
    (d / f"{stem}-full.png").write_bytes(f"FULL-{tag}-{uuid.uuid4().hex}".encode())
    return stem


@pytest.fixture
def house(world, monkeypatch):
    """An install with an owner, a pool-enabled "main" character, a machine key and a User."""
    owner = world.create_owner(world.client())
    doc = yaml.safe_load(config.CONFIG_PATH.read_text()) or {}
    bots = doc.setdefault("bots", [])
    entry = next((b for b in bots if isinstance(b, dict) and b.get("id") == "main"), None)
    if entry is None:
        entry = {"id": "main", "name": "Juniper"}
        bots.append(entry)
    entry.update({"name": "Juniper", "advisor": PROV, "avatar_pool": True})
    config.CONFIG_PATH.write_text(yaml.safe_dump(doc))
    config._invalidate_bots_cache()
    avatar_pool._state_cache.clear()
    avatar_pool._bank_cache.clear()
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


def test_system_thread_draws_no_avatar_while_chat_after_daily_face_burns_the_pair(house):
    _seed_pair("main", "keep")
    r = house["machine"].post("/api/threads", json={"bot_id": "main", "kind": "system"})
    assert r.status_code == 200, r.text
    system = r.json()
    assert system["kind"] == "system"
    assert system["avatar_url"] == ""
    assert avatar_pool.draw("main") is not None, "a system thread spent a pool pair"
    msgs = house["owner"].get(f"/api/threads/{system['id']}/messages").json()
    assert msgs["messages"] == []

    # Control: the first chat thread of the day wears the daily face; the next draws
    # a one-shot pair and burns it.
    first = house["machine"].post("/api/threads", json={"bot_id": "main"})
    assert first.status_code == 200, first.text
    assert first.json()["kind"] == "chat"
    assert avatar_pool.draw("main") is not None
    second = house["machine"].post("/api/threads", json={"bot_id": "main"})
    assert second.status_code == 200, second.text
    assert avatar_pool.draw("main") is None, "the chat thread did not draw a pair"


def test_system_thread_skips_the_greeting(house, monkeypatch):
    import dataclasses

    from app import main
    monkeypatch.setattr(main, "SETTINGS", dataclasses.replace(main.SETTINGS, greeting=True))
    r = house["machine"].post("/api/threads", json={"bot_id": "main", "kind": "system"})
    assert r.status_code == 200, r.text
    tid = r.json()["id"]
    msgs = house["owner"].get(f"/api/threads/{tid}/messages").json()
    assert msgs["messages"] == []
    chat = house["machine"].post("/api/threads", json={"bot_id": "main"})
    assert chat.status_code == 200, chat.text
    chat_msgs = house["owner"].get(f"/api/threads/{chat.json()['id']}/messages").json()
    assert len(chat_msgs["messages"]) == 1


def test_only_a_machine_can_create_a_system_thread(house):
    from app import main
    before = [t.id for t in house["owner"].portal.call(main.db.all_threads)]
    for client in (house["owner"], house["uma"]):
        r = client.post("/api/threads", json={"bot_id": "main", "kind": "system"})
        assert r.status_code == 403, r.text
        assert r.json()["error"]["code"] == "thread_kind_machine_only"
        r = client.post("/api/threads", json={"bot_id": "main", "kind": "bogus"})
        assert r.status_code == 400, r.text
    r = house["machine"].post("/api/threads", json={"bot_id": "main", "kind": "bogus"})
    assert r.status_code == 400, r.text
    after = [t.id for t in house["owner"].portal.call(main.db.all_threads)]
    assert after == before


def test_patch_kind_is_machine_only_and_validated_before_any_write(house):
    created = house["machine"].post("/api/threads", json={"bot_id": "main"})
    assert created.status_code == 200, created.text
    tid = created.json()["id"]
    r = house["machine"].patch(f"/api/threads/{tid}", json={"kind": "system"})
    assert r.status_code == 200, r.text
    assert house["owner"].get(f"/api/threads/{tid}").json()["kind"] == "system"

    other = house["machine"].post("/api/threads", json={"bot_id": "main"})
    assert other.status_code == 200, other.text
    tid2 = other.json()["id"]
    r = house["owner"].patch(f"/api/threads/{tid2}", json={"kind": "system"})
    assert r.status_code == 403, r.text
    assert r.json()["error"]["code"] == "thread_kind_machine_only"
    assert house["owner"].get(f"/api/threads/{tid2}").json()["kind"] == "chat"
    r = house["owner"].patch(f"/api/threads/{tid2}", json={"kind": "bogus"})
    assert r.status_code == 403, r.text
    # Unmarking is the machine's alone too: the Owner cannot pull a notice back.
    r = house["owner"].patch(f"/api/threads/{tid}", json={"kind": "chat"})
    assert r.status_code == 403, r.text
    assert house["owner"].get(f"/api/threads/{tid}").json()["kind"] == "system"
    r = house["uma"].patch(f"/api/threads/{tid}", json={"kind": "chat"})
    assert r.status_code in (403, 404), r.text
    assert house["owner"].get(f"/api/threads/{tid}").json()["kind"] == "system"
    r = house["machine"].patch(f"/api/threads/{tid2}", json={"kind": "bogus"})
    assert r.status_code == 400, r.text

    r = house["owner"].patch(f"/api/threads/{tid2}",
                             json={"title": "Renamed", "kind": "system"})
    assert r.status_code == 403, r.text
    assert house["owner"].get(f"/api/threads/{tid2}").json()["title"] != "Renamed"
    r = house["machine"].patch(f"/api/threads/{tid2}",
                               json={"title": "Renamed", "kind": "bogus"})
    assert r.status_code == 400, r.text
    assert house["owner"].get(f"/api/threads/{tid2}").json()["title"] != "Renamed"


def test_inject_system_channel_creates_a_system_kind_thread(house):
    r = house["machine"].post("/api/inject",
                              json={"channel": "system", "content": "run report"})
    assert r.status_code == 200, r.text
    tid = r.json()["thread_id"]
    assert tid.startswith("system-")
    assert house["owner"].get(f"/api/threads/{tid}").json()["kind"] == "system"


async def test_migration_marks_existing_weekly_system_threads(tmp_path):
    from app.database import Database
    path = tmp_path / "old-chats.db"
    con = sqlite3.connect(path)
    try:
        con.execute("""
            CREATE TABLE threads (
                id          TEXT PRIMARY KEY,
                bot_id      TEXT NOT NULL,
                title       TEXT,
                created_at  TEXT NOT NULL,
                updated_at  TEXT NOT NULL,
                status      TEXT NOT NULL DEFAULT 'idle',
                is_archived INTEGER NOT NULL DEFAULT 0,
                is_pinned   INTEGER NOT NULL DEFAULT 0,
                owner_profile_id TEXT,
                last_read_at TEXT,
                prefs TEXT,
                avatar_snapshot TEXT,
                avatar_pinned INTEGER NOT NULL DEFAULT 0
            )
        """)
        for tid in ("system-main-2026-11-23", "daily-main-2026-11-23"):
            con.execute(
                "INSERT INTO threads (id, bot_id, title, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (tid, "main", tid, "2026-11-23T00:00:00+00:00",
                 "2026-11-23T00:00:00+00:00"))
        con.commit()
    finally:
        con.close()

    async def kinds(db):
        cur = await db.db.execute("SELECT id, kind FROM threads")
        return {row["id"]: row["kind"] for row in await cur.fetchall()}

    db = Database(path)
    await db.connect()
    try:
        found = await kinds(db)
    finally:
        await db.close()
    assert found == {"system-main-2026-11-23": "system",
                     "daily-main-2026-11-23": "chat"}

    again = Database(path)
    await again.connect()
    try:
        assert await kinds(again) == found
    finally:
        await again.close()


def test_system_thread_suppresses_marker_reactions_but_chat_does_not(house, monkeypatch):
    from app import main
    calls: list[tuple[str, dict]] = []

    async def recorder(key, **kwargs):
        calls.append((key, kwargs))
        return {"ok": True}

    monkeypatch.setattr(main, "fire_reaction", recorder)
    r = house["machine"].post("/api/threads", json={"bot_id": "main", "kind": "system"})
    assert r.status_code == 200, r.text
    system_id = r.json()["id"]
    r = house["machine"].post("/api/inject", json={
        "thread_id": system_id, "role": "assistant",
        "content": "all clear :react:thinking:"})
    assert r.status_code == 200, r.text
    msgs = house["owner"].get(f"/api/threads/{system_id}/messages").json()["messages"]
    assert msgs and msgs[-1]["content"] == "all clear"
    assert ":react:" not in msgs[-1]["content"]
    assert not any((m.get("metadata") or {}).get("kind") == "reaction" for m in msgs)
    assert calls == []

    chat = house["machine"].post("/api/threads", json={"bot_id": "main"})
    assert chat.status_code == 200, chat.text
    chat_id = chat.json()["id"]
    r = house["machine"].post("/api/inject", json={
        "thread_id": chat_id, "role": "assistant",
        "content": "all clear :react:thinking:"})
    assert r.status_code == 200, r.text
    assert calls and calls[0][0] == "thinking"


def test_fire_reaction_refuses_a_system_thread_with_409(house):
    from app import main, reactions
    r = house["machine"].post("/api/threads", json={"bot_id": "main", "kind": "system"})
    assert r.status_code == 200, r.text
    system_id = r.json()["id"]

    async def go():
        return await main.fire_reaction(
            "x", actor="a", actor_kind="agent", thread_id=system_id, bot_id="main")

    with pytest.raises(reactions.ReactionError) as exc:
        house["owner"].portal.call(go)
    assert exc.value.status == 409


def test_attention_flag_tracks_messages_that_need_a_person(house):
    r = house["machine"].post("/api/inject", json={
        "channel": "system", "content": "backup done",
        "notify": "Check the backup"})
    assert r.status_code == 200, r.text
    tid = r.json()["thread_id"]
    thread = house["owner"].get(f"/api/threads/{tid}").json()
    assert thread["kind"] == "system"
    assert thread["attention_since"]

    read = house["owner"].post(f"/api/threads/{tid}/read")
    assert read.status_code == 200, read.text
    assert house["owner"].get(f"/api/threads/{tid}").json()["attention_since"] is None

    r = house["machine"].post("/api/inject", json={
        "channel": "system", "content": "just mentioning it",
        "metadata": {"attention": True}})
    assert r.status_code == 200, r.text
    assert house["owner"].get(f"/api/threads/{tid}").json()["attention_since"] is None

    r = house["machine"].post("/api/inject", json={
        "channel": "system", "content": "backup failed",
        "metadata": {"notice": {"level": "error"}}})
    assert r.status_code == 200, r.text
    assert house["owner"].get(f"/api/threads/{tid}").json()["attention_since"]


def test_unread_rows_carry_kind_and_attention_since(house):
    r = house["machine"].post("/api/inject", json={
        "channel": "system", "content": "needs eyes",
        "notify": "Check the backup"})
    assert r.status_code == 200, r.text
    tid = r.json()["thread_id"]
    r = house["owner"].get("/api/unread")
    assert r.status_code == 200, r.text
    rows = r.json()["unread"]
    assert all("kind" in row and "attention_since" in row for row in rows)
    row = next(x for x in rows if x["thread_id"] == tid)
    assert row["kind"] == "system"
    assert row["attention_since"]


# --------------------------------------------------------------------------- #
# Review round: a notice that needs a person is impossible to miss
# --------------------------------------------------------------------------- #

def _unread_row(client, tid):
    rows = client.get("/api/unread").json()["unread"]
    return next((x for x in rows if x["thread_id"] == tid), None)


@pytest.mark.parametrize("level", ["info", "warn", "error", "critical", "fatal"])
def test_notify_on_a_notice_row_is_unread_and_listed(house, level):
    """A `notify` title on a notice row (the documented way to post a notice) pushes,
    so the thread must also carry the unread dot and appear in /api/unread."""
    r = house["machine"].post("/api/inject", json={
        "channel": "system", "content": f"Disk nearly full ({level})",
        "notify": "Disk nearly full", "metadata": {"notice": {"level": level}}})
    assert r.status_code == 200, r.text
    assert r.json()["push"]["sent"] is True
    tid = r.json()["thread_id"]
    th = house["owner"].get(f"/api/threads/{tid}").json()
    assert th["attention_since"], th
    assert th["unread_since"], th
    row = _unread_row(house["owner"], tid)
    assert row is not None and row["attention_since"] and row["unread_since"]


@pytest.mark.parametrize("level", ["error", "critical", "fatal"])
def test_serious_notice_needs_a_person_on_any_thread(house, level):
    """critical/fatal are stored as info by the notice normaliser; the attention
    stamp must come from the level the sender wrote, on every channel."""
    created = house["machine"].post("/api/threads", json={"bot_id": "main", "kind": "system"})
    tid = created.json()["id"]
    r = house["machine"].post("/api/inject", json={
        "thread_id": tid, "role": "assistant", "content": f"Run failed ({level})",
        "metadata": {"notice": {"level": level}}})
    assert r.status_code == 200, r.text
    th = house["owner"].get(f"/api/threads/{tid}").json()
    assert th["attention_since"], th
    assert th["unread_since"], th
    assert _unread_row(house["owner"], tid) is not None


def test_plain_notify_is_unread_and_listed(house):
    created = house["machine"].post("/api/threads", json={"bot_id": "main", "kind": "system"})
    tid = created.json()["id"]
    r = house["machine"].post("/api/inject", json={
        "thread_id": tid, "role": "assistant", "content": "Report ready",
        "notify": "Report ready"})
    assert r.status_code == 200, r.text
    th = house["owner"].get(f"/api/threads/{tid}").json()
    assert th["attention_since"] and th["unread_since"]
    assert _unread_row(house["owner"], tid)["attention_since"]
    house["owner"].post(f"/api/threads/{tid}/read")
    assert _unread_row(house["owner"], tid) is None


def test_warn_notice_without_notify_stays_quiet(house):
    created = house["machine"].post("/api/threads", json={"bot_id": "main", "kind": "system"})
    tid = created.json()["id"]
    house["machine"].post("/api/inject", json={
        "thread_id": tid, "role": "assistant", "content": "watch: ok",
        "metadata": {"notice": {"level": "warn"}}})
    th = house["owner"].get(f"/api/threads/{tid}").json()
    assert th["attention_since"] is None


# --------------------------------------------------------------------------- #
# Review round: the start-up marking runs once and respects a program's choice
# --------------------------------------------------------------------------- #

async def test_marking_runs_once_and_never_undoes_a_programs_chat(tmp_path):
    from app.database import Database
    path = tmp_path / "chats.db"
    con = sqlite3.connect(path)
    try:
        con.execute("""CREATE TABLE threads (
            id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, title TEXT,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'idle', is_archived INTEGER NOT NULL DEFAULT 0,
            is_pinned INTEGER NOT NULL DEFAULT 0, owner_profile_id TEXT)""")
        con.execute("INSERT INTO threads (id, bot_id, created_at, updated_at) VALUES "
                    "('system-main-2026-11-23', 'main', 'x', 'x')")
        con.commit()
    finally:
        con.close()
    db = Database(path)
    await db.connect()
    try:
        assert await db.thread_kind("system-main-2026-11-23") == "system"
        await db.set_thread_kind("system-main-2026-11-23", "chat")   # a program's decision
        cur = await db.db.execute(
            "SELECT COUNT(*) FROM schema_migrations WHERE id = '012_thread_kind'")
        assert (await cur.fetchone())[0] == 1, "the marking is a recorded migration"
    finally:
        await db.close()
    again = Database(path)
    await again.connect()
    try:
        assert await again.thread_kind("system-main-2026-11-23") == "chat"
    finally:
        await again.close()


# --------------------------------------------------------------------------- #
# Review round: a Basic profile sees and can change nothing new
# --------------------------------------------------------------------------- #

def test_basic_profile_sees_and_changes_nothing_new(house):
    world, owner = house["world"], house["owner"]
    p = world.person(owner, "Bea", "basic", pin="3344")
    from agents_world import sibling
    bea = sibling(world, owner, ("203.0.113.171", 49101))
    assert world.login(bea, profile_id=p["id"], pin="3344").status_code == 200
    r = house["machine"].post("/api/inject", json={
        "channel": "system", "content": "secret machine words zebra",
        "notify": "Look", "metadata": {"notice": {"level": "error"}}})
    tid = r.json()["thread_id"]
    assert bea.get(f"/api/threads/{tid}").status_code in (403, 404)
    assert all(x["thread_id"] != tid for x in bea.get("/api/unread").json().get("unread", []))
    assert bea.post(f"/api/threads/{tid}/messages",
                    json={"content": "hi"}).status_code in (403, 404)
    assert bea.patch(f"/api/threads/{tid}", json={"kind": "chat"}).status_code in (403, 404)
    assert house["owner"].get(f"/api/threads/{tid}").json()["kind"] == "system"
    r = bea.post("/api/threads", json={"bot_id": "main", "kind": "system"})
    assert r.status_code in (400, 403, 404), r.text
    assert r.status_code != 200


async def test_attention_lookup_uses_its_partial_index(tmp_path):
    """attention_since runs once per listed thread: it must be an index seek on the
    few rows that need a person, not a walk over every message of the thread."""
    from app.database import Database
    db = Database(tmp_path / "chats.db")
    await db.connect()
    try:
        cur = await db.db.execute(
            f"EXPLAIN QUERY PLAN SELECT {Database._ATTENTION_SQL} FROM threads t WHERE t.id = ?",
            ("x",))
        plan = " | ".join(str(tuple(r)) for r in await cur.fetchall())
    finally:
        await db.close()
    assert "idx_messages_attention" in plan, plan
