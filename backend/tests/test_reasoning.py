"""What a model thought reaches the page beside the answer, and never inside it.

Run: cd backend && uv run pytest tests/test_reasoning.py
"""
from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest

from app import advisor, extensions, llm_api, main, openclaw, reasoning
from app import gateway_router as gr
from tests.test_live_deltas import _Bus, _delta, _Recorder, _router
from tests.test_llm_api import _api_bot, _mock_http, db_env


def _sse(*deltas: dict, usage: dict | None = None) -> httpx.Response:
    rows = [{"model": "m", "choices": [{"delta": d}]} for d in deltas]
    rows.append({"model": "m", "choices": [{"delta": {}, "finish_reason": "stop"}],
                 **({"usage": usage} if usage else {})})
    body = "".join(f"data: {json.dumps(r)}\n\n" for r in rows) + "data: [DONE]\n\n"
    return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body.encode())


def _turn(db, monkeypatch, response) -> tuple[list, list[dict], str]:
    """One turn of an API bot: (assistant rows, frames, thread status)."""
    _api_bot()
    frames: list[dict] = []

    async def capture(frame):
        frames.append(frame)
        extensions._observe(frame)

    monkeypatch.setattr(main.manager, "broadcast", capture)
    monkeypatch.setattr(llm_api, "STREAM_EMIT_INTERVAL_S", 0.0)
    _mock_http(monkeypatch, lambda req: response)

    async def go():
        th = await db.create_thread("llm-custom", owner_profile_id=None)
        await db.add_message(th.id, "user", "go")
        await llm_api.run_api_turn(th.id, "llm-custom", "go")
        rows, _ = await db.list_messages(th.id, 50)
        return [m for m in rows if m.role == "assistant"], (await db.get_thread(th.id)).status

    rows, status = asyncio.run(go())
    return rows, frames, status


def _shown(frames: list[dict]) -> tuple[str, str]:
    """(thinking, answer) as a page puts the chunks together."""
    think = text = ""
    for f in frames:
        if f["type"] == "stream_chunk":
            text = f["text"] if f.get("replace") else text + f["text"]
            if "reasoning" in f:
                think = f["reasoning"] if f.get("reasoning_replace") else think + f["reasoning"]
    return think, text


# -- a direct provider -------------------------------------------------------- #

FIELD = [{"reasoning_content": "First "}, {"reasoning_content": "I add."}, {"content": "It is "}, {"content": "4."}]
BOTH = [{"reasoning_content": "First I add.", "reasoning": "First I add."}, {"content": "It is 4."}]
TAGS = [{"content": p} for p in ("<th", "ink>First ", "I add.</thi", "nk>\n\nIt is ", "4.")]
NO_START = [{"content": p} for p in ("First I add.\n", "</think>\n\n", "It is 4.")]
HARMONY = [{"content": p} for p in ("<|channel|>analysis<|message|>First ", "I add.<|end|><|start|>assistant",
                                    "<|channel|>final<|message|>It is ", "4.")]


@pytest.mark.parametrize("deltas", [FIELD, BOTH, TAGS, NO_START, HARMONY],
                         ids=["field", "both fields", "tags", "no start", "harmony"])
def test_the_thinking_is_live_and_stored_beside_an_unchanged_answer(db_env, monkeypatch, deltas):
    rows, frames, status = _turn(db_env, monkeypatch, _sse(*deltas))
    assert [m.content for m in rows] == ["It is 4."] and status == "idle"
    assert rows[0].metadata["reasoning"]["text"] == "First I add."
    assert _shown(frames) == ("First I add.", "It is 4.")
    first = next(f for f in frames if f["type"] == "stream_chunk")
    if deltas is not NO_START:          # there it is only known at the end
        assert first["reasoning"] and first["text"] == ""
    # What goes back to the model, and what is searched, is the answer.
    assert llm_api.build_history([*rows]) == [] or "add" not in str(llm_api.build_history(rows))


def test_the_time_and_the_tokens_are_stored(db_env, monkeypatch):
    clock = iter(range(0, 10_000, 3))
    monkeypatch.setattr(reasoning, "time", SimpleNamespace(monotonic=lambda: float(next(clock))))
    rows, _, _ = _turn(db_env, monkeypatch, _sse(*FIELD, usage={
        "total_tokens": 99, "completion_tokens_details": {"reasoning_tokens": 42}}))
    got = rows[0].metadata["reasoning"]
    assert got["seconds"] == 3.0 and got["tokens"] == 42
    assert rows[0].metadata["tokens"] == 99


def test_a_reply_without_thinking_says_nothing_about_it(db_env, monkeypatch):
    rows, frames, _ = _turn(db_env, monkeypatch, _sse({"content": "Hello."}))
    assert "reasoning" not in rows[0].metadata
    assert not any("reasoning" in f for f in frames)


@pytest.mark.parametrize("deltas", [[{"reasoning_content": "Hm, hm."}], [{"content": "<think>Hm, hm."}],
                                    [{"content": "<think>Hm, hm.</think>"}]], ids=["field", "open tag", "tags"])
def test_only_thinking_keeps_the_error_and_the_thinking(db_env, monkeypatch, deltas):
    rows, frames, status = _turn(db_env, monkeypatch, _sse(*deltas))
    assert status == "error"
    assert next(f for f in frames if f["type"] == "error")["message"] == "The model replied with nothing"
    assert len(rows) == 1 and rows[0].content == ""
    assert rows[0].metadata["sub"] is True and rows[0].metadata["reasoning"]["text"] == "Hm, hm."
    # Its bubble is closed, after the row is there.
    kinds = [f["type"] for f in frames]
    assert kinds.index("message") < kinds.index("stream_done") < kinds.index("error")


def test_a_page_that_comes_in_the_middle_gets_all_of_it_so_far():
    s = extensions._Streams()
    s.observe({"type": "stream_start", "thread_id": "t", "bot_id": "b", "message_id": "run:1"})
    for piece in ("One ", "two."):
        s.observe({"type": "stream_chunk", "thread_id": "t", "message_id": "run:1", "text": "", "reasoning": piece})
    assert s.snapshot("t")[1] == {
        "type": "stream_chunk", "thread_id": "t", "bot_id": "b", "message_id": "run:1",
        "text": "", "replace": True, "reasoning": "One two.", "reasoning_replace": True}


# -- the text rules ------------------------------------------------------------ #

@pytest.mark.parametrize(("raw", "want"), [
    ("[THINK]a[/THINK]b", ("a", "b")),
    ("◁think▷a◁/think▷b", ("a", "b")),
    ("<think>a</think>b<think>c</think>d", ("a\n\nc", "bd")),
    ("The `</think>` tag ends it.", ("", "The `</think>` tag ends it.")),
    ("Write </think> to end it.", ("", "Write </think> to end it.")),
    ("```\n<think>a</think>\n```", ("", "```\n<think>a</think>\n```")),
    ("All of it.\n</think>", ("", "All of it.")),
    ("Plain  text ", ("", "Plain  text ")),
])
def test_split(raw, want):
    assert reasoning.split(raw) == want


def test_the_thinking_in_an_injected_text_is_kept_too(db_env, monkeypatch):
    async def go():
        th = await db_env.create_thread("main", owner_profile_id=None)
        return await main._deliver_assistant_text(th.id, "<thinking>why</thinking>Because.")
    msg = asyncio.run(go())
    assert msg.content == "Because." and msg.metadata["reasoning"] == {"text": "why"}


# -- the advisor --------------------------------------------------------------- #

def test_rounds_with_a_tool_between_are_one_text_and_a_fallback_starts_again():
    sent: list[dict] = []

    class H:
        open_stream = staticmethod(lambda *a: None)
        close_stream = staticmethod(lambda *a: True)
        sanitize_delta = staticmethod(lambda t: t)

        @staticmethod
        async def broadcast(f):
            sent.append(f)

    async def go(again):
        sent.clear()
        e = llm_api.StreamEmitter("t", "b", H)
        await e.push("", force=True, reasoning="Look it up.")
        e.restart(again=again)
        await e.push("", force=True, reasoning="It is sunny.")
        await e.push("Sunny.", force=True)
        return e.thoughts.record()["text"]

    assert asyncio.run(go(False)) == "Look it up.\n\nIt is sunny." == _shown(sent)[0]
    assert asyncio.run(go(True)) == "It is sunny." == _shown(sent)[0]


def test_the_advisor_keeps_its_answer_and_hands_over_the_rest():
    raw = "<think>hm [[research:main|spy]]</think>Yes. [[research:main|look]]"
    assert advisor.split_reasoning(raw) == ("hm [[research:main|spy]]", "Yes. [[research:main|look]]")
    assert advisor.visible_text(raw) == "Yes. "


# -- the gateway --------------------------------------------------------------- #

def _think(text, run="r1", key="agent:main:t1"):
    return {"stream": "thinking", "runId": run, "sessionKey": key, "data": {"text": text, "delta": text}}


def _said(*blocks, seq, role="assistant", key="agent:main:t1"):
    return {"sessionKey": key, "messageSeq": seq,
            "message": {"role": role, "content": list(blocks), "__openclaw": {"id": f"m{seq}", "seq": seq}}}


@pytest.mark.asyncio
async def test_a_gateway_turn_that_thinks_twice_with_a_tool_between():
    bus, rec = _Bus(), _Recorder()
    router = _router(bus, rec)
    await router.handle("agent", _think("Which "))
    await router.handle("agent", _think("Which file?"))
    await router.handle("session.message", _said(
        {"type": "thinking", "thinking": "Which file?"}, {"type": "toolCall", "name": "read"}, seq=1))
    await router.handle("agent", _think("It says 4."))
    assert rec.calls == []
    assert _shown(bus.frames) == ("Which file?\n\nIt says 4.", "")
    assert len(bus.of("stream_start")) == 1
    await router.handle("chat", _delta("It is 4."))
    await router.handle("session.message", _said(
        {"type": "thinking", "thinking": "It says 4."}, {"type": "text", "text": "It is 4."}, seq=2))
    assert rec.calls[0]["text"] == "It is 4."
    assert rec.calls[0]["thought"]["text"] == "Which file?\n\nIt says 4."
    # The next turn starts with nothing of this one.
    await router.handle("session.message", _said({"type": "text", "text": "Hi"}, seq=3))
    assert "thought" not in rec.calls[1]


def test_a_block_the_gateway_cut_short_keeps_the_live_text():
    router = gr.SessionRouter(None, None)
    router._thoughts_for("k").set("A long thought, whole.")
    message = {"content": [{"type": "thinking", "thinking": "A long" + gr.TRUNCATION_MARKER}]}
    assert router._take_thoughts("k", message, "words", True)["text"] == "A long thought, whole."


def test_a_reply_that_landed_first_gets_the_thinking_of_its_twin(db_env):
    async def go():
        th = await db_env.create_thread("main", owner_profile_id=None)
        first = await main._deliver_assistant_text(th.id, "The answer is 4.", metadata={"model": "m"})
        assert await main._gateway_deliver(th.id, "The answer is 4.", source_id="gw:1", created_at=None,
                                           bot_id="main", thought={"text": "2 + 2"}) is None
        return await db_env.get_message(first.id)
    assert asyncio.run(go()).metadata == {"model": "m", "reasoning": {"text": "2 + 2"}}


def test_a_transcript_line_gives_the_thinking_with_its_text():
    line = json.dumps({"type": "message", "message": {"role": "assistant", "content": [
        {"type": "thinking", "thinking": "x" * 400}, {"type": "text", "text": "Hi"}]}})
    think, text = openclaw.parse_progress_line(line)
    assert len(think["text"]) == 300 and text["reasoning"] == "x" * 400


# -- what is around it ---------------------------------------------------------- #

def test_an_older_answer_keeps_its_thinking_in_the_pager_and_exports_follow_the_content(db_env):
    async def go():
        th = await db_env.create_thread("main", owner_profile_id=None)
        msg = await db_env.add_message(th.id, "assistant", "4.", metadata={"model": "m", "reasoning": {"text": "secret sum"}})
        return th, msg, await db_env.search_messages("secret") if hasattr(db_env, "search_messages") else []
    th, msg, hits = asyncio.run(go())
    assert main._alternate_record(msg)["reasoning"] == {"text": "secret sum"}
    assert not hits
    for fmt, there in (("md", False), ("html", False), ("json", True)):
        assert ("secret sum" in main._export_body([(th, [msg])], fmt)[0]) is there
