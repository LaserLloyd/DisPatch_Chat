"""A regenerate deletes the old reply before it has a new one. Stop, a shutdown or a crash in
between lost the old reply for good: the only copy was in the memory of the turn that ended."""
from __future__ import annotations

import asyncio
import sqlite3

import pytest

from app import config, main
from app.database import Database


class _Bot:
    id = agent_id = "apibot"

    def __init__(self, api=True):
        block = {"provider": "openai", "model": "gpt"}
        self.api, self.advisor = (block, None) if api else (None, {"providers": [block]})


@pytest.fixture
def wired(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "CONFIG_PATH", tmp_path / "config.yaml")
    monkeypatch.setattr(config, "get_bot", lambda bid: _Bot() if bid == "apibot" else None)
    frames: list[dict] = []

    async def capture(frame):
        frames.append(frame)
    monkeypatch.setattr(main.manager, "broadcast", capture)
    db = Database(tmp_path / "chats.db")
    monkeypatch.setattr(main, "db", db)
    return db, frames


async def _seed(db):
    thread = await db.create_thread(bot_id="apibot", owner_profile_id=None)
    user = await db.add_message(thread.id, "user", "capital of France?")
    old = await db.add_message(thread.id, "assistant", "Paris, of course.", metadata={"model": "old"})
    brief = await db.add_message(thread.id, "assistant", "Morning brief", metadata={"origin": "inject"})
    return thread, user, old, brief


async def _start(thread, user, monkeypatch, turn):
    started = asyncio.Event()

    async def fake_turn(thread_id, bot_id, text, opts=None):
        started.set()
        await turn(thread_id)
    monkeypatch.setattr(main, "run_agent_turn", fake_turn)
    task = asyncio.create_task(main._regenerate_turn(thread.id, "apibot", user))
    await asyncio.wait_for(started.wait(), 5)
    return task


@pytest.mark.asyncio
async def test_stop_before_the_first_word_brings_the_old_reply_back(wired, monkeypatch):
    db, frames = wired
    await db.connect()
    try:
        thread, user, old, brief = await _seed(db)
        task = await _start(thread, user, monkeypatch, lambda _t: asyncio.sleep(60))
        assert await db.get_message(old.id) is None
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        back = await db.get_message(old.id)
        assert back is not None and (back.content, back.created_at) == (old.content, old.created_at)
        assert await db.get_message(brief.id) is not None
        assert frames[-1]["message"] == "Stopped. The previous reply is back."
        assert await db.held_replies() == {}
        assert thread.id not in main._regen_inflight
    finally:
        await db.close()


@pytest.mark.asyncio
async def test_stop_half_way_keeps_both_answers(wired, monkeypatch):
    """The text already shown is kept as the reply; the old one is its alternate."""
    db, _frames = wired
    await db.connect()
    try:
        thread, user, old, _brief = await _seed(db)

        async def turn(tid):
            try:
                await asyncio.sleep(60)
            except asyncio.CancelledError:
                await db.add_message(tid, "assistant", "Par")
                raise
        task = await _start(thread, user, monkeypatch, turn)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        part = [m for m in await db.dump_messages(thread.id) if m.content == "Par"][0]
        assert part.metadata["alternates"][0]["content"] == old.content
        assert await db.held_replies() == {}
    finally:
        await db.close()


@pytest.mark.parametrize("answered", [False, True])
@pytest.mark.asyncio
async def test_a_crash_half_way_is_repaired_at_the_next_start(wired, monkeypatch, tmp_path, answered):
    db, _frames = wired
    crashed = tmp_path / "crashed.db"
    await db.connect()
    try:
        thread, user, old, brief = await _seed(db)

        async def turn(tid):
            if answered:
                await db.add_message(tid, "assistant", "Paris.")
            src, dst = sqlite3.connect(db.path), sqlite3.connect(crashed)
            src.backup(dst)                  # the disk as a power cut would leave it
            src.close(), dst.close()
        await (await _start(thread, user, monkeypatch, turn))
    finally:
        await db.close()

    after = Database(crashed)
    monkeypatch.setattr(main, "db", after)
    await after.connect()
    try:
        assert await after.get_message(old.id) is None
        await main._startup_recovery()
        texts = [m.content for m in await after.dump_messages(thread.id)]
        assert (old.content in texts) is (not answered), texts
        assert brief.content in texts
        assert await after.held_replies() == {}
    finally:
        await after.close()


@pytest.mark.asyncio
async def test_an_advisor_bot_regenerates_without_a_gateway(wired, monkeypatch):
    """Advisor bots (Atlas and every bot made in the app) answer from DisPatch's own rows. They
    were sent to the gateway to be rewound, which refused: "needs the gateway connection"."""
    db, frames = wired
    monkeypatch.setattr(config, "get_bot", lambda bid: _Bot(api=False))
    monkeypatch.setattr(main, "_gateway_client", None)
    await db.connect()
    try:
        thread, user, old, _brief = await _seed(db)

        async def turn(tid):
            await db.add_message(tid, "assistant", "Paris.")
        await (await asyncio.wait_for(_start(thread, user, monkeypatch, turn), 6))
        texts = [m.content for m in await db.dump_messages(thread.id)]
        assert "Paris." in texts and old.content not in texts
        assert not [f for f in frames if f["type"] == "error"]
    finally:
        await db.close()
