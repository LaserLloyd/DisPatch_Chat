"""``turn_ms``: how long a thread's running reply has been going (in memory, monotonic),
on every ``thinking``/``started`` frame and every payload of a thread that is "thinking"."""
from __future__ import annotations

import asyncio
from dataclasses import make_dataclass

import pytest
from _extfake import ext_env, install, thread_for, unlock
from privacy_fixtures import broadcast, build_install, drain
from test_turn_hooks import add_bots

from app import llm_api, main, models
from app.database import Database

#: As defined in the module (the ext_env fixture replaces ``main.run_agent_turn``).
_REAL = main.run_agent_turn


@pytest.fixture
def clock(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(models, "turn_clock", lambda: now[0], raising=False)
    return now


async def test_start_repeat_clear_delete_and_restart(tmp_path, clock):
    db = Database(tmp_path / "chats.db")
    await db.connect()
    try:
        tid = (await db.create_thread("main", owner_profile_id=None)).id
        assert db.turn_ms(tid) is None
        assert "turn_ms" not in (await db.get_thread(tid)).model_dump()
        await db.update_thread_status(tid, "thinking")
        assert db.turn_ms(tid) == 0
        clock[0] += 2.5
        assert (await db.get_thread(tid)).model_dump()["turn_ms"] == 2500
        await db.update_thread_status(tid, "thinking")           # a repeat keeps the first start
        clock[0] += 1
        assert db.turn_ms(tid) == 3500
        for listed in ((await db.list_threads("main"))[0], (await db.list_threads_page())[0][0]):
            assert listed.model_dump()["turn_ms"] == 3500
        for status in ("idle", "error"):
            await db.update_thread_status(tid, "thinking")
            await db.update_thread_status(tid, status)
            assert db.turn_ms(tid) is None
            assert "turn_ms" not in (await db.get_thread(tid)).model_dump()
        await db.update_thread_status(tid, "thinking")
        other = Database(tmp_path / "chats.db")                  # a restart: nothing kept
        await other.connect()
        try:
            stale = await other.get_thread(tid)
            assert stale.status == "thinking" and "turn_ms" not in stale.model_dump()
        finally:
            await other.close()
        await db.delete_thread(tid)
        assert db._turns == {}
        await db.update_thread_status("no-such-thread", "thinking")
        assert db._turns == {}
    finally:
        await db.close()


def _record(c, fn):
    seen: list[dict] = []
    main.manager.add_observer(seen.append)
    try:
        c.portal.call(fn)
    finally:
        main.manager.remove_observer(seen.append)
    return seen


@pytest.mark.parametrize("end", ["done", "error", "stop"])
def test_a_real_turn_carries_turn_ms_and_drops_it_when_over(ext_env, clock, monkeypatch, end):
    """``run_agent_turn`` -> ``llm_api.run_api_turn`` -> the composer's Stop, provider faked."""
    c, _ = ext_env
    add_bots()
    monkeypatch.setattr(main, "_gateway_client", None)
    tid = thread_for(c, "swift")
    during: dict = {}

    async def provider(cfg, history, api, push):
        clock[0] += 4
        during["one"] = (await main.db.get_thread(tid)).model_dump()
        if end == "stop":
            await asyncio.Event().wait()
        if end == "error":
            raise llm_api.ApiError("The provider is down", "nothing there")
        return llm_api.Reply("Done.", "m", "openai"), False

    monkeypatch.setattr(llm_api, "complete_streaming", provider)
    cfg = make_dataclass("Cfg", ["system_prompt", "max_history_chars", "band"])("", 9000, None)
    monkeypatch.setattr(llm_api, "resolve", lambda bot: cfg)          # no key, no network

    async def turn():
        task = asyncio.create_task(_REAL(tid, "swift", "hello"))
        if end == "stop":
            async with asyncio.timeout(10):
                while "one" not in during and not task.done():
                    await asyncio.sleep(0.01)
            assert (await main._abort_thread_turn(tid))["ok"]
        async with asyncio.timeout(10):
            await asyncio.gather(task, return_exceptions=True)

    c.portal.call(lambda: main.db.add_message(tid, "user", "hello"))
    seen = _record(c, turn)
    assert [f["turn_ms"] for f in seen
            if f["type"] == "thinking" and f["status"] == "started"] == [0]
    assert during["one"]["turn_ms"] == 4000
    assert [f["thread"]["turn_ms"] for f in seen if f["type"] == "thread_update"
            and f["thread"]["status"] == "thinking"][0] == 0
    assert [f["thread"] for f in seen if f["type"] == "thread_update"][-1]["status"] != "thinking"
    after = c.get(f"/api/threads/{tid}").json()
    assert "turn_ms" not in after and after["status"] == ("error" if end == "error" else "idle")
    assert main.db.turn_ms(tid) is None


def test_a_gateway_turn_starts_at_zero_and_leaves_nothing(ext_env, clock, monkeypatch):
    """The real ``run_agent_turn`` (main), its agent failing."""
    c, _ = ext_env
    install()
    unlock(c)
    tid = thread_for(c)
    at_call: list = []

    async def boom(*a, **kw):
        at_call.append(main.db.turn_ms(tid))
        raise main.openclaw.AgentError("down", "nothing there")

    monkeypatch.setattr(main.openclaw, "send_to_agent", boom)
    seen = _record(c, lambda: _REAL(tid, "main", "hello"))
    assert [f.get("turn_ms") for f in seen if f["type"] == "thinking" and f["status"] == "started"] == [0]
    assert at_call == [0] and main.db.turn_ms(tid) is None



def test_payloads_and_frames_reach_only_the_owner(world, monkeypatch, clock):
    inst = build_install(world, monkeypatch, "U1")
    tid = inst.get("thread", "U1").ids["thread"]
    inst.run(lambda: main.db.update_thread_status(tid, "thinking"))
    clock[0] += 7

    def rows(actor):
        r = inst.client(actor).get("/api/threads")
        assert r.status_code == 200
        return {t["id"]: t for t in r.json()["threads"]}

    assert rows("U1")[tid]["turn_ms"] == 7000
    assert inst.client("U1").get(f"/api/threads/{tid}").json()["turn_ms"] == 7000
    assert all("turn_ms" not in t for i, t in rows("U1").items() if i != tid)
    assert tid not in rows("U2") and "turn_ms" not in str(rows("U2"))
    with inst.client("U1").websocket_connect("/ws") as mine, \
            inst.client("U2").websocket_connect("/ws") as theirs:
        hello = {t["id"]: t for t in mine.receive_json()["threads"]}
        assert hello[tid]["turn_ms"] == 7000
        assert "turn_ms" not in str(theirs.receive_json())
        bot = hello[tid]["bot_id"]
        mine.send_json({"type": "get_threads", "bot_id": bot})
        listed = next(f for f in drain(mine) if f["type"] == "threads_list")
        assert {t["id"]: t for t in listed["threads"]}[tid]["turn_ms"] == 7000
        broadcast(inst, {"type": "thinking", "thread_id": tid, "bot_id": bot, "status": "started"})
        clock[0] += 1
        inst.run(lambda: main._broadcast_thread_update(tid))
        got = drain(mine)
        assert [f["turn_ms"] for f in got if f["type"] == "thinking"] == [7000]
        assert [f["thread"]["turn_ms"] for f in got if f["type"] == "thread_update"] == [8000]
        assert drain(theirs) == []
    export = inst.client("U1").get("/api/export")
    assert export.status_code == 200 and "turn_ms" not in export.text
