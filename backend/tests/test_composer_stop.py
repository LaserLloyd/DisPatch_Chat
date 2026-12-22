"""The composer's Stop on a direct (API or advisor) bot (app/main.py
`_abort_thread_turn`, reached by the WebSocket's `abort` frame and
POST /api/threads/{id}/abort).

A direct bot's turn runs in this process, so Stop cancels the task holding the
thread and keeps what was already shown, by the backends' own cancel rule. It
used to go to the gateway, where no such run exists: the reply carried on (or,
with no gateway, Stop answered 503).
"""
from __future__ import annotations

import asyncio

from _extfake import ext_env, thread_for  # noqa: F401  (pytest fixture)
from test_turn_hooks import _install_holding_turn, add_bots

from app import main


def test_stop_cancels_a_running_api_turn_and_keeps_the_shown_text(ext_env, monkeypatch):
    c, _ = ext_env
    add_bots()
    state = _install_holding_turn(monkeypatch, persist_partial="Half an answer")
    monkeypatch.setattr(main, "_gateway_client", None)     # Stop must not need the gateway
    tid = thread_for(c, "swift")

    async def go():
        task = asyncio.create_task(main.run_agent_turn(tid, "swift", "a long question"))
        await asyncio.sleep(0.05)
        out = await main._abort_thread_turn(tid)
        return out, task.done()

    out, done = c.portal.call(go)
    assert out["ok"] is True
    assert state["cancelled"] == 1 and done
    rows = c.portal.call(lambda: main.db.list_messages(tid))[0]
    kept = [m for m in rows if m.role == "assistant"]
    assert [m.content for m in kept] == ["Half an answer"]
    # It reads as stopped, not as "Cut off in voice chat" (the shared cancel rule's stamp).
    assert kept[0].metadata.get("stopped") is True
    assert "voice_heard" not in kept[0].metadata


def test_stop_with_nothing_running_is_a_quiet_ok(ext_env, monkeypatch):
    c, _ = ext_env
    add_bots()
    monkeypatch.setattr(main, "_gateway_client", None)
    tid = thread_for(c, "sage")
    out = c.portal.call(lambda: main._abort_thread_turn(tid))
    assert out == {"ok": True, "thread_id": tid, "run_id": None}
