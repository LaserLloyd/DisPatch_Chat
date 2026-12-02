"""GET /api/setup/overview: what is set up, job by job (AI & Connections, "What is set up").

Seeded data only, no network. The document carries states and service names, never a key, a key
hint or a file path; only a person who may manage connections reads it (no User, no Basic, no
machine key).
"""
from __future__ import annotations

import dataclasses

import pytest

from app import config, connections, image_providers, pool_pictures, reactions, settings_store, setup_overview
from app.livetools import search_providers

FAKE_KEY = "sk-fake-overview-key-7f3e9a1c"


@pytest.fixture(autouse=True)
def _quiet_env(monkeypatch):
    """No key from the machine running the tests, no picture tool, no image server."""
    for name in ("MINIMAX_API_KEY", "OPENAI_API_KEY", "XAI_API_KEY", "CIVITAI_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(reactions, "image_cli_state", lambda: reactions.IMAGE_CLI_UNSET)
    monkeypatch.setattr(config, "SETTINGS", dataclasses.replace(config.SETTINGS, image_server_url="",
                                                                image_jobs_flag="auto"))


@pytest.fixture(autouse=True)
def _fresh_search_outcomes():
    search_providers.reset_for_tests()
    yield
    search_providers.reset_for_tests()


def job(doc: dict, jid: str) -> dict:
    return next(j for j in doc["jobs"] if j["id"] == jid)


def conn(cid="c1", name="Juniper", caps=("chat", "tools"), last_test=None, **kw) -> dict:
    return {"id": cid, "name": name, "type": "openai_compatible", "capabilities": list(caps),
            "type_capabilities": ["chat", "tools"], "key_required": False, "has_key": False,
            "last_test": last_test or {}, **kw}


# The registry's shapes (search_providers.overview(), pool_pictures.sources_for()), as plain data.
_PROVIDERS = (("duckduckgo", "DuckDuckGo", "none"), ("deepseek", "DeepSeek", "connection"),
              ("searxng", "SearXNG", "url"), ("brave", "Brave Search", "key"), ("tavily", "Tavily", "key"))


def search(chosen="duckduckgo", ready=("duckduckgo",), last=None, deepseek_conn="") -> dict:
    return {"chosen": chosen, "deepseek_conn": deepseek_conn, "providers": [
        {"id": pid, "label": label, "kind": kind, "ready": pid in ready,
         "reason": "" if pid in ready else f"No {label} set-up is saved.", "docs": "",
         "last": (last or {}).get(pid)} for pid, label, kind in _PROVIDERS]}


def pool(household="auto", resolved="", ready=()) -> dict:
    return {"household": household, "resolved": resolved, "sources": [
        {"id": sid, "label": sid.title(), "counted": sid in ("minimax", "openai", "xai"), "ready": (sid == "auto"
         and bool(resolved)) or sid in ready, "reason": "" if sid in ready else f"{sid} is not set up."}
        for sid in pool_pictures.SOURCES]}


def build(**kw) -> dict:
    kw.setdefault("search", search())
    kw.setdefault("pool", pool())
    return setup_overview.build(**kw)


# ---- build(): the pure composition ------------------------------------------------------------

def test_empty_install_every_job_off_or_built_in():
    doc = build(connections=[])
    states = {j["id"]: j["state"] for j in doc["jobs"]}
    assert list(states) == ["chat", "pictures", "pool_pictures", "web_search", "voice", "knowledge",
                            "agents", "lookups"]
    codes = {}
    for jid in ("chat", "pictures", "pool_pictures", "voice", "knowledge", "agents"):
        assert states[jid] == "off", jid
        assert job(doc, jid)["reason"], f"{jid} says what is missing"
        codes[jid] = job(doc, jid)["reason_code"]
    assert codes == {"chat": "no_chat_service", "pictures": "no_picture_service", "pool_pictures": "no_pool_source",
                     "voice": "voice_not_installed", "knowledge": "no_knowledge", "agents": "no_agents"}
    assert job(doc, "web_search")["reason_code"] == ""
    # nothing of these is set up at all: the page folds them into "N more can be added"
    untouched = {s["id"] for s in doc["services"] if s.get("untouched")}
    assert untouched == {"image:minimax", "image:openai", "image:xai", "image:custom", "image:tool",
                         "search:deepseek", "search:searxng", "search:brave", "search:tavily"}
    # built-in truth: DuckDuckGo needs nothing, the lookups are on by default
    assert states["web_search"] == "working" and job(doc, "web_search")["chosen"] == "search:duckduckgo"
    assert states["lookups"] == "working"
    pics = job(doc, "pictures")["cells"]
    assert pics["image:minimax"] == pics["image:openai"] == pics["image:xai"] == "needs_key"
    assert pics["image:custom"] == "needs_setup"
    assert job(doc, "voice")["cells"] == {"voice:addon": "needs_setup"}
    assert job(doc, "chat")["change"] == {"kind": "setting", "key": "connections.default",
                                          "options": [{"value": "", "label": "None"}]}
    assert job(doc, "pictures")["change"] == {"kind": "link", "target": "connections#images"}
    every = {s["id"] for s in doc["services"]}
    for j in doc["jobs"]:
        assert set(j["cells"]) <= every, j["id"]
        assert set(j["cells"].values()) <= {"chosen", "ready", "needs_key", "needs_setup", "problem"}
        assert j["state"] in {"working", "unchecked", "problem", "off"}


def test_chat_unchecked_working_and_a_failed_default():
    other = conn("c2", "Marlow", last_test={"ok": False, "message": "No answer."})
    doc = build(connections=[conn(), other], default_id="c1")
    chat = job(doc, "chat")
    assert (chat["chosen"], chat["state"], chat["reason"]) == ("conn:c1", "unchecked", "")
    assert chat["cells"] == {"conn:c1": "chosen", "conn:c2": "ready"}   # a failed test elsewhere is still "could"
    assert [o["value"] for o in chat["change"]["options"]] == ["", "c1", "c2"]
    ok = build(connections=[conn(last_test={"ok": True})], default_id="c1")
    assert job(ok, "chat")["state"] == "working"
    bad = build(connections=[conn(last_test={"ok": False, "message": "The server refused the key."})],
                               default_id="c1")
    chat = job(bad, "chat")
    assert chat["state"] == "problem" and chat["reason"] == "The server refused the key."
    assert chat["reason_code"] == "", "the connection's own message is shown as it is"
    silent = job(build(connections=[conn(last_test={"ok": False})], default_id="c1"), "chat")
    assert (silent["reason"], silent["reason_code"]) == ("Its last test failed.", "default_test_failed")
    assert chat["cells"]["conn:c1"] == "problem"
    assert next(s for s in bad["services"] if s["id"] == "conn:c1")["status"] == "problem"


def test_a_picture_preset_without_a_key_is_needs_key_and_a_problem_when_chosen():
    image = {"provider": "openai", "presets": {
        "openai": {"mark": "needs_key", "reason": "OpenAI images need an API key.", "touched": True},
        "minimax": {"mark": "ready", "shared_conn": "c1", "touched": True}}}
    doc = build(connections=[conn(name="Almanac")], image=image, pool=pool(ready=("minimax",)))
    pics = job(doc, "pictures")
    assert pics["chosen"] == "image:openai" and pics["state"] == "problem"
    assert (pics["reason"], pics["reason_code"]) == ("OpenAI images need an API key.", "picture_key_missing")
    svc = {s["id"]: s for s in doc["services"]}
    assert not svc["image:openai"].get("untouched"), "half set up: shown, not folded"
    assert svc["image:xai"].get("untouched") is True
    assert pics["cells"]["image:openai"] == "problem"
    # MiniMax borrows the chat connection's key: its mark sits in that connection's column
    assert pics["cells"]["conn:c1"] == "ready" and "image:minimax" not in pics["cells"]
    assert job(doc, "pool_pictures")["cells"]["image:openai"] == "needs_key"
    # pool pictures: auto never takes a paid service by itself
    pj = job(doc, "pool_pictures")
    assert pj["state"] == "off" and pj["chosen"] is None
    opts = {o["value"]: o for o in pj["change"]["options"]}
    assert opts["openai"] == {"value": "openai", "label": "Openai", "disabled": True, "why": "needs_key"}
    assert opts["custom"]["why"] == "needs_setup"
    assert not opts["minimax"].get("disabled")


def test_pool_follows_what_pool_pictures_resolved():
    tool = build(connections=[], tool_state="ok", pool=pool(resolved="tool", ready=("tool",)))
    assert job(tool, "pool_pictures")["chosen"] == "image:tool"
    assert job(tool, "pool_pictures")["state"] == "working"
    server = build(connections=[], image={"image_server": True}, pool=pool(resolved="server", ready=("server",)))
    assert job(server, "pool_pictures")["chosen"] == "image:server"
    assert job(server, "pictures")["chosen"] == "image:server"
    broken = job(build(connections=[], tool_state="missing", pool=pool("tool", resolved="tool")), "pool_pictures")
    assert broken["state"] == "problem"
    assert (broken["reason"], broken["reason_code"]) == ("tool is not set up.", ""), "pool_pictures' own sentence"


def test_route_pool_source_resolved_by_auto(world, monkeypatch):
    owner = world.create_owner()
    monkeypatch.setattr(reactions, "image_cli_state", lambda: reactions.IMAGE_CLI_OK)
    p = job(owner.get("/api/setup/overview").json(), "pool_pictures")
    assert (p["chosen"], p["state"]) == ("image:tool", "working")
    assert [o["value"] for o in p["change"]["options"]] == list(pool_pictures.SOURCES)
    assert {o["value"] for o in p["change"]["options"] if o.get("disabled")} >= {"minimax", "openai", "xai"}


def test_search_set_to_a_provider_that_is_not_ready_is_a_problem():
    doc = build(connections=[], search=search("brave"))
    s = job(doc, "web_search")
    assert s["state"] == "problem" and s["reason_code"] == "search_not_ready"
    assert s["reason"] == "No Brave Search set-up is saved. Until then searches use DuckDuckGo."
    assert s["cells"]["search:brave"] == "problem" and s["cells"]["search:searxng"] == "needs_setup"
    opts = {o["value"]: o for o in s["change"]["options"]}
    assert list(opts) == ["duckduckgo", "deepseek", "searxng", "brave", "tavily"]
    assert not opts["brave"].get("disabled"), "the current choice stays choosable"
    assert opts["tavily"]["disabled"] is True and opts["searxng"]["disabled"] is True
    # DeepSeek with a keyed connection: its mark is in that connection's column
    ds = build(connections=[conn("deepseek", "DeepSeek")],
               search=search("deepseek", ready=("duckduckgo", "deepseek"), deepseek_conn="deepseek"))
    s = job(ds, "web_search")
    assert s["chosen"] == "conn:deepseek" and s["state"] == "working"
    # a failed last search: a problem with the provider's own message
    failed = job(build(connections=[], search=search("brave", ready=("duckduckgo", "brave"),
                                                       last={"brave": {"ok": False, "message": "Brave Search refused the key."}})),
                 "web_search")
    assert (failed["state"], failed["reason"], failed["reason_code"]) == (
        "problem", "Brave Search refused the key.", "")


def test_voice_absent_needs_setup_and_running_is_working():
    off = job(build(connections=[], voice=None), "voice")
    assert off["state"] == "off" and off["cells"] == {"voice:addon": "needs_setup"}
    on = job(build(connections=[], voice={"state": "ok"}), "voice")
    assert on["state"] == "working" and on["chosen"] == "voice:addon"
    broken = job(build(connections=[], voice={"state": "failed"}), "voice")
    assert broken["state"] == "problem" and broken["reason_code"] == "voice_failed"


def test_agents_and_knowledge_and_lookups():
    agents = [{"name": "cli", "label": "Command line", "available": True},
              {"name": "claude_sdk", "label": "Agent SDK", "available": False,
               "problem": {"code": "auth_failed", "message": "needs a key"}},
              {"name": "openclaw", "label": "Gateway", "available": False,
               "problem": {"code": "backend_unavailable", "message": "not installed"}}]
    emb = conn("c3", "Almanac", type_capabilities=["chat", "embeddings"])
    doc = build(connections=[emb], agents=agents, embeddings=[{"base_url_conn": "c3"}],
                               lookups=False)
    a = job(doc, "agents")
    assert a["state"] == "working" and a["chosen"] == "agent:cli"
    assert a["cells"] == {"agent:cli": "chosen", "agent:claude_sdk": "needs_key", "agent:openclaw": "needs_setup"}
    svc = {s["id"]: s for s in doc["services"]}
    assert svc["agent:openclaw"].get("untouched") is True, "not installed, never tried: folded"
    assert not svc["agent:claude_sdk"].get("untouched") and not svc["agent:cli"].get("untouched")
    k = job(doc, "knowledge")
    assert (k["state"], k["chosen"]) == ("unchecked", "conn:c3")
    assert job(doc, "lookups")["state"] == "off"
    assert job(doc, "web_search")["state"] == "off"


# ---- The route --------------------------------------------------------------------------------

def test_route_empty_install_and_one_tested_connection(world):
    owner = world.create_owner()
    r = owner.get("/api/setup/overview")
    assert r.status_code == 200, r.text
    doc = r.json()
    assert job(doc, "chat")["state"] == "off"
    assert job(doc, "pictures")["state"] == "off"
    c = connections.create(type="openai_compatible", name="Juniper", base_url="http://127.0.0.1:9/v1",
                           default_model="m1")
    assert settings_store.set_many({"connections.default": c.id}).ok
    assert job(owner.get("/api/setup/overview").json(), "chat")["state"] == "unchecked"
    c.last_test = {"ok": True, "message": "Connected."}
    connections._save(c)
    doc = owner.get("/api/setup/overview").json()
    assert job(doc, "chat")["state"] == "working"
    c.last_test = {"ok": False, "message": "Nothing answered at that address."}
    connections._save(c)
    chat = job(owner.get("/api/setup/overview").json(), "chat")
    assert chat["state"] == "problem" and chat["reason"] == "Nothing answered at that address."


def test_route_never_carries_a_key_a_hint_or_a_path(world):
    owner = world.create_owner()
    connections.create(type="openai", name="Marlow", api_key=FAKE_KEY)
    image_providers.save_config({"provider": "minimax", "api_key": FAKE_KEY})
    assert settings_store.set_many({"tools.search_brave_key": FAKE_KEY, "tools.web_search_provider": "brave"}).ok
    r = owner.get("/api/setup/overview")
    assert r.status_code == 200, r.text
    for needle in (FAKE_KEY, FAKE_KEY[-4:], FAKE_KEY[:8], str(world.tmp), "image.yaml"):
        assert needle not in r.text, needle
    doc = r.json()
    assert job(doc, "pictures")["state"] == "working" and job(doc, "pictures")["chosen"] == "image:minimax"
    assert job(doc, "web_search")["state"] == "working"
    assert job(doc, "pictures")["cells"]["image:openai"] == "needs_key"   # no env key, no shared key
    # the registry's last outcome: a failed search turns the row into a problem with its message
    search_providers.record("brave", False, "Brave Search did not accept the key.")
    s = job(owner.get("/api/setup/overview").json(), "web_search")
    assert (s["state"], s["reason"], s["reason_code"]) == ("problem", "Brave Search did not accept the key.", "")


def test_route_chosen_engine_without_its_key_is_a_problem(world):
    owner = world.create_owner()
    assert settings_store.set_many({"tools.web_search_provider": "brave"}).ok
    s = job(owner.get("/api/setup/overview").json(), "web_search")
    assert (s["chosen"], s["state"], s["reason_code"]) == ("search:brave", "problem", "search_not_ready")
    assert s["reason"].startswith(search_providers.ready("brave")[1])


def test_user_basic_and_machine_key_are_refused(world):
    owner = world.create_owner()
    for name, role, pin in (("Uma", "user", "2222"), ("Bea", "basic", "3333")):
        p = world.person(owner, name, role, pin=pin)
        c = world.client()
        assert world.login(c, profile_id=p["id"], pin=pin).status_code == 200
        assert c.get("/api/setup/overview").status_code == 403, role
    token = owner.post("/api/auth/api-token", json={"rotate": True}).json()["api_token"]
    machine = world.client(("127.0.0.1", 42011), origin=False)
    r = machine.get("/api/setup/overview", headers={"X-API-Key": token})
    assert r.status_code in (401, 403), r.status_code
