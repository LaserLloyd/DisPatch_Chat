"""The People screen's "live lookups" switch (``use_lookups``) is enforced (release review
2026-11-28).

Before this fix the switch was stored and shown but no code read it: the built-in lookups
(web and news search, page fetch, weather, Wikipedia, exchange rates, time, calculator) were
decided per BOT only, so a profile with lookups switched off still had its bots call out to
the internet. Now the lookups follow the permission of the profile that owns the chat, the
same way pictures follow ``use_images`` (``advisor.scope_for_owner``):

* the tool list sent to the model is empty and the prompt does not mention lookups;
* a call the model makes anyway is refused before any lookup runs (the executor checks
  the turn's config again, whatever schemas it was handed);
* the online Wikipedia lookup (``advisor.lookup: {kind: wikipedia}``) is skipped;
* every entry point: a typed turn, a voice speculation, a turn through the app's WebSocket.

Admins always hold it; Users, Basic profiles and the shared default profile hold it by
default and can have it switched off. An unreadable chat owner fails closed.
Run: cd backend && uv run pytest tests/test_advisor_lookups_permission.py
"""
from __future__ import annotations

import asyncio
import dataclasses
import json
from types import SimpleNamespace

import pytest
from _extfake import ext_env, thread_for

from app import accounts, advisor, auth, config, livetools, llm_api, main
from app.contracts.permissions import Role
from tests.test_advisor import _rec_hooks, adv_env

QUESTION = "What is the weather in Lisbon?"
WEATHER_CALL = {"id": "c1", "name": "weather", "arguments": json.dumps({"location": "Lisbon"})}

#: The real run_agent_turn, kept before ext_env swaps it for a recorder.
REAL_RUN_AGENT_TURN = main.run_agent_turn


@pytest.fixture
def people(adv_env, monkeypatch):
    tmp_path, _root = adv_env
    accounts.reset_for_tests()
    ada = accounts.create_profile("Ada", Role.ADMIN, protected=True)
    bo = accounts.create_profile("Bo", Role.USER)
    cy = accounts.create_profile("Cy", Role.BASIC)
    dee = accounts.create_profile("Dee", Role.USER, denies=["use_lookups"])
    eve = accounts.create_profile("Eve", Role.BASIC, denies=["use_lookups"])
    # A second Admin with a stored deny: an Admin holds everything and takes no overrides.
    fay = accounts.create_profile("Fay", Role.ADMIN, denies=["use_lookups"])
    bot = config.get_bot("adv")
    config.upsert_bot(config.Bot(**{**bot.__dict__, "advisor": {
        **bot.advisor, "tools": True, "location": "Lisbon, Portugal"}}))
    owners = {"t-ada": ada.id, "t-null": None, "t-bo": bo.id, "t-cy": cy.id,
              "t-dee": dee.id, "t-eve": eve.id, "t-fay": fay.id,
              "t-ghost": "no-such-profile-id"}

    async def get_thread(tid):
        return SimpleNamespace(id=tid, owner_profile_id=owners[tid]) if tid in owners else None

    hooks, log = _rec_hooks(tmp_path)
    advisor.bind(dataclasses.replace(hooks, get_thread=get_thread))
    yield SimpleNamespace(tmp=tmp_path, log=log, ada=ada, bo=bo, cy=cy, dee=dee, eve=eve,
                          fay=fay, hooks=advisor._hooks)
    accounts.reset_for_tests()


class _Recorder:
    """Fakes the provider for both paths: ``_stream_round`` (tools offered) and
    ``_stream_openai`` (no tools). The model asks for the weather once, then answers."""

    def __init__(self, monkeypatch, *, ask_tool: bool = True):
        self.rounds: list[list[dict] | None] = []
        self.plain = 0
        self.systems: list[str] = []
        self.ask_tool = ask_tool
        monkeypatch.setattr(advisor, "_stream_round", self.round)
        monkeypatch.setattr(advisor, "_stream_openai", self.openai)

    async def round(self, res, entry, messages, on_text, *, tools=None):
        self.rounds.append(tools)
        self.systems.append(messages[0]["content"])
        if self.ask_tool and not any(m.get("role") == "tool" for m in messages):
            return llm_api.StreamResult(text="", tool_calls=[WEATHER_CALL])
        await on_text("It is sunny.")
        return llm_api.StreamResult(text="It is sunny.")

    async def openai(self, res, entry, messages, on_text):
        self.plain += 1
        self.systems.append(messages[0]["content"])
        await on_text("It is sunny.")
        return "It is sunny."

    def offered(self) -> list[list[str]]:
        return [[t["function"]["name"] for t in (tools or [])] for tools in self.rounds]


class _Weather:
    """A real ToolRegistry whose weather lookup is stubbed (no internet in tests)."""

    def __init__(self, monkeypatch):
        self.ran: list[str] = []
        self.registry = livetools.ToolRegistry({"location": "Lisbon, Portugal"})

        async def fake_weather(args, max_chars):
            self.ran.append(json.dumps(args))
            return livetools.ToolResult(True, "Now: 20°C, clear sky", "Weather: Lisbon")
        self.registry._handlers["weather"] = fake_weather  # type: ignore[attr-defined]
        monkeypatch.setattr(advisor, "_tool_registry", lambda cfg: self.registry)


def _scoped(tid: str) -> advisor.AdvisorConfig:
    cfg = advisor.AdvisorConfig.from_bot(config.get_bot("adv"))
    return asyncio.run(advisor.scoped_to_thread(cfg, tid))


async def _turn(tid):
    await advisor.run_turn(tid, "adv", QUESTION)
    await asyncio.gather(*list(advisor._tasks))


# -- 1. the rule, per profile type --------------------------------------------------- #

@pytest.mark.parametrize("tid, allowed", [
    ("t-ada", True),       # the protected Admin
    ("t-null", True),      # a NULL owner = the protected Admin's chat
    ("t-fay", True),       # a second Admin: a stored deny has no effect on an Admin
    ("t-bo", True),        # User, default: on
    ("t-cy", True),        # Basic, default: on
    ("t-dee", False),      # User, switched off
    ("t-eve", False),      # Basic, switched off
    ("t-ghost", False),    # an owner that is no profile: fail closed
    ("t-unknown", False),  # an unreadable chat: fail closed
])
def test_lookups_follow_the_chat_owners_use_lookups(people, tid, allowed):
    scoped = _scoped(tid)
    assert scoped.lookups is allowed
    assert bool(scoped.offered_tools()) is allowed
    assert bool(advisor._tool_schemas(scoped)) is allowed
    prompt = advisor.build_system_prompt(scoped, "", [], "today")
    assert ("live lookups" in prompt) is allowed


def test_the_shared_default_profile_keeps_lookups_until_switched_off(people, monkeypatch):
    """The PIN-less default tile: on by default (not in the lock-target fence), and an
    explicit off now takes effect there too."""
    cfg = auth.load()
    monkeypatch.setattr(auth, "load", lambda: dataclasses.replace(
        cfg, lock_target="default_profile", default_profile=people.bo.id))
    assert _scoped("t-bo").lookups is True
    accounts.update_profile(people.bo.id, denies=["use_lookups"])
    assert _scoped("t-bo").lookups is False


def test_a_profile_with_no_stored_overrides_behaves_as_before(people):
    """Compatibility: an install whose profiles never stored a deny (the default for every
    existing install) keeps lookups for every role, exactly as before the fix."""
    for tid in ("t-ada", "t-null", "t-bo", "t-cy"):
        scoped = _scoped(tid)
        assert scoped.offered_tools() == list(livetools.TOOL_NAMES), tid


def test_an_install_with_no_profiles_keeps_lookups(people):
    accounts.reset_for_tests()                      # nobody: no gate, as for pictures
    assert _scoped("t-null").lookups is True


def test_switching_back_on_restores_lookups_at_once(people):
    assert _scoped("t-dee").lookups is False
    accounts.update_profile(people.dee.id, denies=[])
    assert _scoped("t-dee").lookups is True


# -- 2. the turn: tools absent, calls refused ------------------------------------------ #

@pytest.mark.parametrize("tid", ["t-dee", "t-eve"])
def test_a_turn_for_a_profile_with_lookups_off_offers_no_tools(people, monkeypatch, tid):
    rec = _Recorder(monkeypatch)
    weather = _Weather(monkeypatch)
    asyncio.run(_turn(tid))
    assert rec.rounds == [] and rec.plain == 1        # the no-tools path, one plain call
    assert "live lookups" not in rec.systems[0]
    assert weather.ran == []
    assert not any(t.startswith("🔧") for _, t, _ in people.log.delivered)
    assert [t for _, t, _ in people.log.delivered] == ["It is sunny."]


def test_a_turn_for_a_profile_with_lookups_on_is_unchanged(people, monkeypatch):
    rec = _Recorder(monkeypatch)
    weather = _Weather(monkeypatch)
    asyncio.run(_turn("t-bo"))
    assert rec.offered()[0] == list(livetools.TOOL_NAMES)
    assert len(weather.ran) == 1
    texts = [t for _, t, _ in people.log.delivered]
    assert texts == ["🔧 Weather: Lisbon", "It is sunny."], texts


def test_the_executor_refuses_a_call_the_owner_may_not_make(people, monkeypatch):
    """Defence in depth: even if tool schemas reach the loop (a stale speculation, a bug
    upstream), the executor checks the turn's config and runs nothing."""
    rec = _Recorder(monkeypatch)
    weather = _Weather(monkeypatch)
    cfg = _scoped("t-dee")
    schemas = advisor._tool_schemas(advisor.AdvisorConfig.from_bot(config.get_bot("adv")))
    assert schemas                                    # the bot alone would offer them
    emitter = SimpleNamespace(push=_anoop, restart=lambda: None, started=False)
    res = llm_api.resolve_api(cfg.providers[0], cfg.name, cfg.bot_id)
    ran: list = []

    async def on_tool(call, result):
        ran.append((call["name"], result.ok, result.content))
    text = asyncio.run(advisor._tool_rounds(cfg, res, cfg.providers[0],
                                            [{"role": "system", "content": "x"},
                                             {"role": "user", "content": QUESTION}],
                                            emitter, schemas, on_tool))
    assert text == "It is sunny."
    assert weather.ran == []                          # no lookup ran
    assert ran and ran[0][:2] == ("weather", False) and "not available" in ran[0][2]
    assert len(rec.rounds) == 2


async def _anoop(*a, **kw):
    return None


def test_the_bots_own_lookups_off_still_wins(people, monkeypatch):
    bot = config.get_bot("adv")
    config.upsert_bot(config.Bot(**{**bot.__dict__, "advisor": config.set_direct_tools(
        bot.advisor, False)}))
    rec = _Recorder(monkeypatch)
    weather = _Weather(monkeypatch)
    asyncio.run(_turn("t-bo"))                        # the owner may; the bot says no
    assert rec.rounds == [] and rec.plain == 1 and weather.ran == []
    assert _scoped("t-bo").lookups is True and _scoped("t-bo").offered_tools() == []


def test_the_install_switch_still_wins(people, monkeypatch):
    monkeypatch.setattr(advisor.tools_mod, "livetools_enabled", lambda: False)
    assert _scoped("t-bo").offered_tools() == []


# -- 3. the other entry points ---------------------------------------------------------- #

def test_a_voice_speculation_for_a_profile_with_lookups_off_offers_no_tools(people, monkeypatch):
    rec = _Recorder(monkeypatch)
    weather = _Weather(monkeypatch)

    async def go():
        run = await advisor.speculate("t-dee", "adv", QUESTION)
        await run.result()
    asyncio.run(go())
    assert rec.rounds == [] and rec.plain == 1 and weather.ran == []


def test_a_voice_speculation_with_lookups_on_offers_them(people, monkeypatch):
    rec = _Recorder(monkeypatch, ask_tool=False)
    _Weather(monkeypatch)

    async def go():
        run = await advisor.speculate("t-bo", "adv", QUESTION)
        await run.result()
    asyncio.run(go())
    assert rec.offered() == [list(livetools.TOOL_NAMES)]


@pytest.mark.parametrize("tid, expect", [("t-dee", False), ("t-bo", True)])
def test_the_online_wikipedia_lookup_follows_the_permission(people, monkeypatch, tid, expect):
    """``advisor.lookup: {kind: wikipedia}`` sends the user's words to wikipedia.org before
    the model call: a lookup like the tools, gated the same way."""
    bot = config.get_bot("adv")
    config.upsert_bot(config.Bot(**{**bot.__dict__, "advisor": {
        **bot.advisor, "tools": False, "lookup": {"kind": "wikipedia"}}}))
    asked: list[str] = []

    async def fake_hits(cfg, query):
        asked.append(query)
        return []
    monkeypatch.setattr(advisor, "_wikipedia_hits", fake_hits)
    _Recorder(monkeypatch)
    asyncio.run(_turn(tid))
    assert bool(asked) is expect


# -- 4. through the app: a WebSocket turn by a User whose lookups are off -------------- #

def _send(k, tid, text):
    with k.websocket_connect("/ws") as ws:
        assert ws.receive_json()["type"] == "hello"
        ws.send_json({"type": "send", "thread_id": tid, "text": text, "client_msg_id": "c-" + text})
        for _ in range(8):
            f = ws.receive_json()
            if f.get("type") in ("ack", "error"):
                return f
    return None


@pytest.mark.parametrize("denies, expect_tools", [(["use_lookups"], False), ([], True)])
def test_a_user_chat_turn_through_the_websocket(ext_env, monkeypatch, denies,
                                                 expect_tools):
    """The whole path a person takes: a User (with or without lookups) chats over /ws with
    a household advisor; main runs the real turn and the advisor reads the chat's owner."""
    from fastapi.testclient import TestClient
    c, _tmp = ext_env
    monkeypatch.setattr(main, "run_agent_turn", REAL_RUN_AGENT_TURN)
    config.upsert_bot(config.Bot(id="adv", name="Nova", advisor={
        "providers": [{"provider": "custom", "base_url": "http://p/v1", "model": "m"}],
        "tools": True}))
    rec = _Recorder(monkeypatch, ask_tool=False)
    r = c.post("/api/auth/setup", json={"name": "Olive", "password": "owner-pass1", "new_pin": "2468"})
    assert r.status_code == 200, r.text
    body = {"name": "Max", "role": "user", "pin": "5555"}
    if denies:
        body["denies"] = denies
    assert c.post("/api/people", json=body).status_code == 201
    with TestClient(main.app, client=("203.0.113.131", 46002)) as k:
        k.headers.update({"Origin": "http://testserver"})
        assert k.post("/api/auth/login", json={"name": "Max", "pin": "5555"}).status_code == 200
        tid = thread_for(k, "adv")
        f = _send(k, tid, "weather-please")
        assert f and f.get("status", "ok") == "ok", f
        for _ in range(200):
            if rec.rounds or rec.plain:
                break
            c.portal.call(asyncio.sleep, 0.02)
    if expect_tools:
        assert rec.offered() == [list(livetools.TOOL_NAMES)] and rec.plain == 0
    else:
        assert rec.rounds == [] and rec.plain == 1
        assert "live lookups" not in rec.systems[0]

