"""A reply the model never finished says so, instead of passing for a whole one."""
from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest

from app import advisor, llm_api
from tests.test_llm_api import _mock_http
from tests.test_llm_stream import _cfg, _sse, _sse_response


def _chunks(*pieces: str, reason: str | None = None, done: bool = False) -> bytes:
    out = ["data: " + json.dumps({"choices": [{"delta": {"content": p}}]}) + "\n\n" for p in pieces]
    if reason:
        out.append("data: " + json.dumps({"choices": [{"delta": {}, "finish_reason": reason}]}) + "\n\n")
    if done:
        out.append("data: [DONE]\n\n")
    return "".join(out).encode()


async def _nothing(_raw):
    return None


def _all_paths(monkeypatch, body: bytes) -> list[str]:
    """The text each kind of direct bot would store for this answer."""
    _mock_http(monkeypatch, lambda req: _sse_response(body))
    monkeypatch.setattr(advisor, "_tool_registry", lambda cfg: None)
    hist = [{"role": "user", "content": "hi"}]

    class Emitter:
        push = staticmethod(_nothing)
        started = False

    async def go():
        reply, _ = await llm_api.complete_streaming(_cfg(), hist, {}, _nothing)
        plain = await llm_api.stream_openai(_cfg(), {}, hist, _nothing)
        cfg = SimpleNamespace(bot_id="b", name="B", tool_rounds=2, offered_tools=list)
        looped = await advisor._tool_rounds(cfg, _cfg(), {}, hist, Emitter(), [], None)
        return [reply.text, plain, looped]
    return asyncio.run(go())


def test_a_connection_that_ends_mid_answer_is_said(monkeypatch):
    for text in _all_paths(monkeypatch, _chunks("The first half of")):
        assert text.startswith("The first half of") and llm_api.CUT_BROKE_OFF in text


def test_an_answer_at_the_length_limit_is_said(monkeypatch):
    for text in _all_paths(monkeypatch, _chunks("A long story", reason="length", done=True)):
        assert text.startswith("A long story") and llm_api.CUT_LENGTH in text


@pytest.mark.parametrize("body", [_sse("Hello"), _chunks("Hello", reason="stop"), _chunks("Hello", done=True)])
def test_a_finished_answer_is_left_alone(monkeypatch, body):
    assert _all_paths(monkeypatch, body) == ["Hello"] * 3


def test_an_open_code_block_is_closed_before_the_note(monkeypatch):
    for text in _all_paths(monkeypatch, _chunks("```py\nprint(1")):
        assert text == f"```py\nprint(1\n```\n\n{llm_api.CUT_BROKE_OFF}"


def test_an_empty_answer_is_still_an_error_not_a_note(monkeypatch):
    _mock_http(monkeypatch, lambda req: _sse_response(_chunks()))
    with pytest.raises(llm_api.ApiError):
        asyncio.run(llm_api.complete_streaming(_cfg(), [{"role": "user", "content": "hi"}], {}, _nothing))


def test_an_anthropic_answer_at_the_length_limit_is_said(monkeypatch):
    NS = SimpleNamespace

    async def create(**kw):
        return NS(content=[NS(type="text", text="A long story")], stop_reason="max_tokens", usage=None, model="m")

    async def close():
        return None
    monkeypatch.setattr(llm_api, "anthropic_client", lambda *a, **kw: NS(messages=NS(create=create), close=close))
    reply = asyncio.run(llm_api._complete_anthropic(_cfg("anthropic"), [{"role": "user", "content": "hi"}]))
    assert reply.text == f"A long story\n\n{llm_api.CUT_LENGTH}"
