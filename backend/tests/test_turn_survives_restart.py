"""A restart in the middle of an answer: the question was stored and acknowledged, the answer was
only in memory. The chat says so instead of staying silent for good."""
from __future__ import annotations

import asyncio

import pytest

from app import config, llm_api, main
from app.database import Database


class _Bot:
    id = agent_id = "apibot"
    name = "Api"
    is_template = False
    advisor = None

    def __init__(self):
        self.api = {"provider": "openai", "model": "gpt"}


@pytest.fixture
def wired(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "get_bot", lambda bid: _Bot() if bid == "apibot" else None)
    monkeypatch.setattr(main, "_shutting_down", False)

    async def quiet(_frame):
        return None
    monkeypatch.setattr(main.manager, "broadcast", quiet)
    db = Database(tmp_path / "chats.db")
    monkeypatch.setattr(main, "db", db)
    return db


async def _ask(db, text="are you there?"):
    thread = await db.create_thread(bot_id="apibot", owner_profile_id=None)
    await db.add_message(thread.id, "user", text)
    return thread


async def _texts(db, thread):
    return [(m.role, m.content) for m in await db.dump_messages(thread.id)]


@pytest.mark.asyncio
async def test_a_shutdown_during_an_answer_is_told_once_at_the_next_start(wired, monkeypatch):
    db = wired
    await db.connect()
    try:
        thread = await _ask(db)
        started = asyncio.Event()

        async def hang(*_a, **_k):
            started.set()
            await asyncio.sleep(60)
        monkeypatch.setattr(llm_api, "run_api_turn", hang)
        turn = asyncio.create_task(main.run_agent_turn(thread.id, "apibot", "are you there?"))
        queued = asyncio.create_task(main.run_agent_turn(thread.id, "apibot", "hello?"))
        await asyncio.wait_for(started.wait(), 5)
        await asyncio.sleep(0.1)
        monkeypatch.setattr(main, "_shutting_down", True)
        for t in (turn, queued):
            t.cancel()
        await asyncio.gather(turn, queued, return_exceptions=True)
        monkeypatch.setattr(main, "_shutting_down", False)
        await main._startup_recovery()
        await main._startup_recovery()
        rows = await _texts(db, thread)
        assert len(rows) == 2 and rows[1][0] == "assistant", rows
        assert "restarted before it could answer" in rows[1][1]
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_a_lookup_that_ran_before_the_restart_is_not_the_answer(wired):
    db = wired
    await db.connect()
    try:
        thread = await _ask(db)
        await db.add_message(thread.id, "assistant", "Searched the web", metadata={"sub": True})
        await db.open_turn(thread.id)
        await main._tell_unanswered()
        assert "restarted before it could answer" in (await _texts(db, thread))[-1][1]
    finally:
        await db.close()


@pytest.mark.parametrize("how", ["answered", "failed", "stopped"])
@pytest.mark.asyncio
async def test_a_turn_that_ended_leaves_nothing_to_tell(wired, monkeypatch, how):
    db = wired
    await db.connect()
    try:
        thread = await _ask(db)

        async def turn(tid, *_a, **_k):
            if how == "failed":
                raise RuntimeError("provider down")
            if how == "stopped":
                raise asyncio.CancelledError
            await db.add_message(tid, "assistant", "yes")
        monkeypatch.setattr(llm_api, "run_api_turn", turn)
        await asyncio.gather(asyncio.create_task(main.run_agent_turn(thread.id, "apibot", "x")),
                             return_exceptions=True)
        before = await _texts(db, thread)
        await main._startup_recovery()
        assert await _texts(db, thread) == before
    finally:
        await db.close()
