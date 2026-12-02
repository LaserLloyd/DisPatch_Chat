"""DeepSeek with one key: chat, web search, or a mix (Settings -> AI & Connections -> DeepSeek).

A new Owner pastes one DeepSeek key. It is checked with DeepSeek's free balance call, stored on
the household ``deepseek`` connection (secret store, never config.yaml, never returned), and
then used for chat (Atlas), for the web/news search lookups, or both.
"""
from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from profiles_fixtures import add_atlas_template

from app import characters, config, connections, firstrun, deepseek_tools, settings_store
from app.livetools import search_providers, web_search

KEY = "sk-test-deepseek-0123abcd"


def owner_id(client) -> str:
    from app import ownership
    return ownership.protected_admin_id()


class Stub:
    """A fake api.deepseek.com: balance and search, with a switchable status."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict, str]] = []
        self.balance_status = 200
        self.available = True
        self.search_status = 200

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content or b"{}")
        self.calls.append((request.method, request.url.path, body,
                           request.headers.get("authorization", "")))
        if request.headers.get("authorization") != f"Bearer {KEY}":
            return httpx.Response(401, json={"error": {"message": "Authentication Fails"}})
        if request.url.path == "/user/balance":
            if self.balance_status != 200:
                return httpx.Response(self.balance_status, json={})
            return httpx.Response(200, json={"is_available": self.available, "balance_infos": [
                {"currency": "USD", "total_balance": "4.20" if self.available else "0.00"}]})
        if request.url.path == "/v1/tools/search":
            if self.search_status != 200:
                return httpx.Response(self.search_status, json={"error": {"message": "x"}})
            return httpx.Response(200, json={"results": [
                {"title": "DeepSeek result", "url": "https://example.org/a",
                 "snippet": "an answer", "date": "2026-11-29"},
                {"title": "not a web link", "url": "javascript:alert(1)", "snippet": "dropped"}]})
        return httpx.Response(404, json={})


@pytest.fixture
def stub(monkeypatch):
    s = Stub()
    monkeypatch.setattr(deepseek_tools, "transport", httpx.MockTransport(s))

    async def no_sleep(_s):
        return None
    monkeypatch.setattr(deepseek_tools, "_sleep", no_sleep)
    return s


@pytest.fixture
def no_ddg(monkeypatch):
    """DuckDuckGo stand-in: records that it was asked."""
    asked: list[str] = []

    class FakeDDGS:
        def text(self, q, max_results=5):
            asked.append(q)
            return [{"title": "DDG result", "href": "https://ddg.example/x", "body": "ddg"}]

        news = text
    monkeypatch.setattr(search_providers, "_ddgs_factory", lambda timeout=10: FakeDDGS())
    return asked


def test_save_key_search_only_keeps_chat_and_never_returns_the_key(world, stub, no_ddg):
    owner = world.create_owner()
    r = owner.get("/api/deepseek")
    assert r.status_code == 200 and r.json()["has_key"] is False
    r = owner.put("/api/deepseek", json={"api_key": KEY, "chat": False, "search": True})
    assert r.status_code == 200, r.text
    body = r.json()
    assert KEY not in r.text
    assert body["has_key"] and body["key_hint"] == "abcd" and body["search_ready"] is True
    assert body["chat"] is False and body["test"]["ok"] is True
    c = connections.get(body["connection"])
    assert c.type == "deepseek" and connections.credential(c) == KEY
    assert c.credential_ref.startswith("secret:")
    cfg = world.tmp / "config.yaml"
    assert not cfg.exists() or KEY not in cfg.read_text()
    assert settings_store.get("tools.web_search_provider") == "deepseek"
    # Search through the lookups now goes to DeepSeek, not DuckDuckGo.
    res = asyncio.run(web_search.WebSearch(min_interval_s=0).search("dispatch chat"))
    assert res.ok and "DeepSeek result" in res.content and "javascript:" not in res.content
    assert "(DeepSeek)" in res.summary and no_ddg == []
    sent = [c for c in stub.calls if c[1] == "/v1/tools/search"][-1]
    assert sent[2] == {"query": "dispatch chat", "count": 5, "need_content": False}


def test_a_rejected_key_is_refused_and_not_stored(world, stub):
    owner = world.create_owner()
    r = owner.put("/api/deepseek", json={"api_key": "sk-wrong-key-000000", "chat": True,
                                         "search": True})
    assert r.status_code == 400 and "rejected the API key" in r.text
    assert "sk-wrong-key" not in r.text
    assert deepseek_tools.connection(with_key=False) is None
    assert settings_store.get("tools.web_search_provider") == "duckduckgo"


def test_test_button_reports_bad_key_no_balance_and_ok(world, stub):
    owner = world.create_owner()
    r = owner.post("/api/deepseek/test", json={"api_key": "sk-wrong-key-000000"})
    assert r.json()["ok"] is False and r.json()["problem"] == "auth"
    stub.available = False
    r = owner.post("/api/deepseek/test", json={"api_key": KEY})
    assert r.json()["problem"] == "no_balance" and "no balance" in r.json()["message"]
    stub.available, stub.balance_status = True, 402
    r = owner.post("/api/deepseek/test", json={"api_key": KEY})
    assert r.json()["problem"] == "no_balance" and "402" in r.json()["message"]
    stub.balance_status = 200
    r = owner.post("/api/deepseek/test", json={"api_key": KEY})
    assert r.json()["ok"] is True and "4.20 USD" in r.json()["message"]
    # With nothing pasted and nothing saved: a sentence, not a crash.
    r = owner.post("/api/deepseek/test", json={})
    assert r.status_code == 400 and "Paste your DeepSeek API key" in r.text


def test_chat_on_points_atlas_at_the_deepseek_connection(world, stub):
    add_atlas_template()
    owner = world.create_owner()
    r = owner.put("/api/deepseek", json={"api_key": KEY, "chat": True, "search": False})
    assert r.status_code == 200, r.text
    cid = r.json()["connection"]
    atlas = config.resolve_bot("atlas")
    first = atlas.advisor["providers"][0]
    assert first["connection"] == cid and first["model"] == "deepseek-v4-flash"
    assert r.json()["chat"] is True
    # The Owner's own Atlas copy chats through it too (the household default rule).
    mine = [b for b in characters.personal_bots(owner_id(owner)) if b.pack == firstrun.ATLAS_PACK]
    assert mine and all(characters.connection_of(b) == cid for b in mine)
    assert settings_store.get("tools.web_search_provider") == "duckduckgo"
    # Saving again without a key keeps the key and the chat; search can be switched on alone.
    r = owner.put("/api/deepseek", json={"chat": True, "search": True})
    assert r.status_code == 200 and r.json()["has_key"] and r.json()["search"] is True
    assert len([c for c in connections.list_all() if c.type == "deepseek"]) == 1
    # Unticking chat never disconnects Atlas silently: it says how to move it.
    r = owner.put("/api/deepseek", json={"chat": False, "search": True})
    assert r.json()["chat"] is True and "Characters" in r.json()["note"]


def test_deepseek_failure_falls_back_to_duckduckgo_and_says_why(world, stub, no_ddg):
    owner = world.create_owner()
    owner.put("/api/deepseek", json={"api_key": KEY, "chat": False, "search": True})
    stub.search_status = 402
    res = asyncio.run(web_search.WebSearch(min_interval_s=0).search("weather"))
    assert res.ok and "DDG result" in res.content
    assert "no balance" in res.content and "DuckDuckGo" in res.content
    assert no_ddg == ["weather"]
    # Not cached: once the account is topped up the next search goes to DeepSeek again.
    stub.search_status = 200
    res = asyncio.run(web_search.WebSearch(min_interval_s=0).search("weather"))
    assert "DeepSeek result" in res.content


def test_search_off_or_no_key_uses_duckduckgo(world, stub, no_ddg):
    world.create_owner()
    assert deepseek_tools.search_target() is None
    res = asyncio.run(web_search.WebSearch(min_interval_s=0).search("x"))
    assert "DDG result" in res.content and stub.calls == []


def test_a_user_profile_cannot_reach_the_deepseek_routes(world, stub):
    owner = world.create_owner()
    uma = world.person(owner, "Uma", "user", pin="2222")
    client = world.client()
    assert world.login(client, profile_id=uma["id"], pin="2222").status_code == 200
    for method, path in (("get", "/api/deepseek"), ("post", "/api/deepseek/test"),
                         ("put", "/api/deepseek")):
        r = getattr(client, method)(path, json={}) if method != "get" else client.get(path)
        assert r.status_code in (401, 403), (path, r.status_code)


def test_query_is_cut_to_deepseeks_limit_keeping_the_operator():
    q = deepseek_tools._clip_query("word " * 60, "after:2026-11-23")
    assert len(q) <= deepseek_tools.MAX_QUERY_CHARS and q.endswith("after:2026-11-23")


def test_402_on_chat_says_no_balance():
    from app import llm_api
    e = llm_api._status_error(402, {"error": {"message": "Insufficient Balance"}},
                              url="https://api.deepseek.com/v1/chat/completions", key_used=True)
    assert "no balance" in e.message and "Insufficient Balance" in e.detail


def test_a_deepseek_connection_at_another_address_never_gets_the_key(world, stub, monkeypatch):
    world.create_owner()
    monkeypatch.setattr(connections, "check_target", lambda url, **k: url)
    connections.create(type="deepseek", name="Elsewhere", base_url="https://other.example/v1",
                       api_key=KEY)
    assert deepseek_tools.connection() is None
    c = deepseek_tools.store_key(KEY)
    assert connections.same_server(c.base_url, "https://api.deepseek.com/v1")


def test_an_environment_key_shows_no_characters(world, stub, monkeypatch):
    world.create_owner()
    monkeypatch.setenv("DEEPSEEK_API_KEY", KEY)
    connections.create(type="deepseek", name="DeepSeek", api_key_env="DEEPSEEK_API_KEY")
    st = deepseek_tools.state()
    assert st["has_key"] and st["key_hint"] == "" and st["key_source"] == "env"


def test_an_oversized_answer_is_refused(monkeypatch):
    big = httpx.MockTransport(lambda r: httpx.Response(200, content=b"x" * (deepseek_tools.MAX_BODY_BYTES + 10)))
    monkeypatch.setattr(deepseek_tools, "transport", big)
    with pytest.raises(deepseek_tools.DeepSeekError) as e:
        asyncio.run(deepseek_tools._request("GET", "https://api.deepseek.com/user/balance", KEY))
    assert e.value.code == "invalid_response"
