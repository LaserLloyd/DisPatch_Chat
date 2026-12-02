"""Web search providers: DuckDuckGo, DeepSeek, SearXNG, Brave Search, Tavily.

Fake keys and mock transports only: nothing here reaches a real search service. The security
tests (PLAN 3 "E") prove: each provider is called at its own host only, a key travels only in
its provider's documented header and never shows up in an answer, a ``last`` record, an
exception or a log line; the SearXNG address is checked again at use time (an address written
around the save check is refused), redirects are never followed, only JSON is read and only
http(s) result links survive; a provider that is not ready or that fails hands the search to
DuckDuckGo with a note, and such a result is never cached.

Run: cd backend && uv run pytest -q tests/test_search_providers.py
"""
from __future__ import annotations

import asyncio
import json
import logging
import traceback

import httpx
import pytest

from app import connections, deepseek_tools, search_api, settings_store
from app.livetools import search_providers as sp
from app.livetools import web_search

LAN_ADMIN = ("203.0.113.81", 41101)
LAN_USER = ("203.0.113.82", 41102)
LAN_MACHINE = ("203.0.113.84", 41104)
ADMIN_PW = "pw-admin-9753"  # scrub-ok: a throwaway test profile password
BRAVE_KEY = "brave-PLANTED-KEY-7Q3Z-not-real"  # scrub-ok: an invented key
TAVILY_KEY = "tvly-PLANTED-KEY-8W4X-not-real"  # scrub-ok: an invented key
KEYS = (BRAVE_KEY, TAVILY_KEY)
SEARX = "http://127.0.0.1:8888"


class Net:
    """One fake internet: records every request and answers per host."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.answers: dict[str, list] = {}   # host -> queue of answers (last one repeats)

    def answer(self, host: str, *responses) -> None:
        self.answers[host] = list(responses)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        queue = self.answers.get(request.url.host)
        if not queue:
            return httpx.Response(404, json={})
        resp = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(resp, Exception):
            raise resp
        return resp() if callable(resp) else resp

    def hosts(self) -> list[str]:
        return [r.url.host for r in self.requests]


def _json(body, status=200, **kw) -> httpx.Response:
    return httpx.Response(status, content=json.dumps(body).encode(),
                          headers={"content-type": "application/json; charset=utf-8"}, **kw)


SEARX_OK = {"query": "q", "number_of_results": 3, "answers": [], "infoboxes": [],
            "results": [
                {"title": "Juniper almanac", "url": "https://example.org/a",
                 "content": "First snippet", "engine": "x", "score": 3.0,
                 "publishedDate": "2026-11-30T10:00:00", "thumbnail": "https://example.org/t.png",
                 "iframe_src": "https://example.org/frame"},
                {"title": "Script", "url": "javascript:alert(1)", "content": "dropped"},
                {"title": "File", "url": "file:///etc/hostname", "content": "dropped"},
                {"title": "Marlow notes", "url": "http://example.net/b", "content": "Second"},
            ]}
BRAVE_OK = {"type": "search", "web": {"results": [
    {"title": "Brave one", "url": "https://example.org/brave", "description": "Brave snippet",
     "age": "2 days ago", "extra_snippets": ["ignored"]}]}}
BRAVE_NEWS = {"type": "news", "results": [
    {"title": "Brave news", "url": "https://example.org/news", "description": "News snippet",
     "age": "1 hour ago"}]}
TAVILY_OK = {"query": "q", "results": [
    {"title": "Tavily one", "url": "https://example.org/tavily", "content": "Tavily snippet",
     "score": 0.9, "raw_content": "SHOULD NOT APPEAR"}]}


@pytest.fixture
def net(world, monkeypatch):
    n = Net()
    monkeypatch.setattr(sp, "transport", httpx.MockTransport(n))
    monkeypatch.setattr(deepseek_tools, "transport", httpx.MockTransport(n))

    async def no_sleep(_s):
        return None
    monkeypatch.setattr(sp, "_sleep", no_sleep)
    monkeypatch.setattr(connections, "_resolve_all", lambda host, port: [])
    connections._resolved_hosts.clear()
    sp.reset_for_tests()
    search_api._last_test.clear()
    yield n
    sp.reset_for_tests()
    search_api._last_test.clear()


@pytest.fixture
def ddg(monkeypatch):
    """DuckDuckGo stand-in: records each query."""
    asked: list[str] = []

    class FakeDDGS:
        def text(self, q, max_results=5):
            asked.append(q)
            return [{"title": "DDG result", "href": "https://ddg.example/x", "body": "ddg"}]

        news = text
    monkeypatch.setattr(sp, "_ddgs_factory", lambda timeout=10: FakeDDGS())
    return asked


def _set(**values) -> None:
    res = settings_store.set_many(values, owner=True)
    assert not res.errors, res.errors


def _choose(pid: str, **extra) -> None:
    _set(**{"tools.web_search_provider": pid, **extra})


def _search(query="juniper", kind="text", ws=None):
    return asyncio.run((ws or web_search.WebSearch(min_interval_s=0)).search(query, kind=kind))


def _no_key_anywhere(*texts) -> None:
    for t in texts:
        for k in KEYS:
            assert k not in str(t)


# --------------------------------------------------------------------------- #
# Routes and who reaches them
# --------------------------------------------------------------------------- #

@pytest.fixture
def house(world, net):
    owner = world.create_owner(world.client())
    world.person(owner, "Ada", "admin", password=ADMIN_PW)
    world.person(owner, "Ula", "user", pin="1357")
    admin = world.client(LAN_ADMIN)
    assert world.login(admin, name="Ada", password=ADMIN_PW).status_code == 200
    user = world.client(LAN_USER)
    assert world.login(user, name="Ula", pin="1357").status_code == 200
    token = owner.post("/api/auth/api-token", json={"rotate": True}).json()["api_token"]
    machine = world.client(LAN_MACHINE, origin=False)
    machine.headers.update({"X-API-Key": token})
    return {"owner": owner, "admin": admin, "user": user, "machine": machine}


def test_a_user_gets_403_on_both_routes_and_on_the_three_settings(house, net):
    user = house["user"]
    assert user.get("/api/search/providers").status_code == 403
    assert user.post("/api/search/test", json={"provider": "brave"}).status_code == 403
    for k, v in (("tools.search_searxng_url", SEARX), ("tools.search_brave_key", BRAVE_KEY),
                 ("tools.search_tavily_key", TAVILY_KEY)):
        r = user.patch("/api/settings", json={"set": {k: v}})
        assert r.status_code == 403, (k, r.text)
        _no_key_anywhere(r.text)
    assert net.requests == []


def test_a_machine_key_is_refused_on_both_routes(house, net):
    m = house["machine"]
    for r in (m.get("/api/search/providers"), m.post("/api/search/test", json={"provider": "brave"})):
        assert r.status_code in (401, 403), r.text
    assert net.requests == []


def test_a_second_admin_cannot_set_the_address_but_sets_keys_and_the_choice(house, net):
    admin = house["admin"]
    r = admin.patch("/api/settings", json={"set": {"tools.search_searxng_url": SEARX}})
    assert r.status_code == 403 and r.json()["error"]["code"] == "host_owner_only", r.text
    r = admin.patch("/api/settings", json={"set": {"tools.search_brave_key": BRAVE_KEY,
                                                   "tools.web_search_provider": "brave"}})
    assert r.status_code == 200, r.text
    _no_key_anywhere(r.text)
    assert admin.get("/api/search/providers").status_code == 200


def test_settings_show_set_never_the_value(house, net):
    owner = house["owner"]
    owner.patch("/api/settings", json={"set": {"tools.search_brave_key": BRAVE_KEY}})
    r = owner.get("/api/settings")
    assert r.status_code == 200
    _no_key_anywhere(r.text)
    entry = r.json()["values"]["tools.search_brave_key"]
    assert entry["set"] is True and entry["value"] is None


@pytest.mark.parametrize("bad", ["file:///etc/passwd", "ftp://127.0.0.1/", "http://u:p@127.0.0.1:8888",
                                 "http://169.254.169.254", "http://[fe80::1]:8888"])
def test_the_save_check_refuses_bad_addresses(house, bad):
    r = house["owner"].patch("/api/settings", json={"set": {"tools.search_searxng_url": bad}})
    assert r.status_code in (400, 422), (bad, r.text)


def test_overview_lists_five_providers_without_keys(house, net):
    owner = house["owner"]
    _set(**{"tools.search_brave_key": BRAVE_KEY, "tools.search_tavily_key": TAVILY_KEY})
    _choose("brave")
    r = owner.get("/api/search/providers")
    assert r.status_code == 200, r.text
    body = r.json()
    _no_key_anywhere(r.text)
    assert body["chosen"] == "brave"
    rows = {p["id"]: p for p in body["providers"]}
    assert list(rows) == ["duckduckgo", "deepseek", "searxng", "brave", "tavily"]
    assert {k for p in rows.values() for k in p} == {"id", "label", "kind", "ready", "reason",
                                                      "docs", "last"}
    assert [rows[i]["kind"] for i in rows] == ["none", "connection", "url", "key", "key"]
    assert rows["duckduckgo"]["ready"] and rows["brave"]["ready"] and rows["tavily"]["ready"]
    assert not rows["searxng"]["ready"] and "address" in rows["searxng"]["reason"]
    assert not rows["deepseek"]["ready"] and "key" in rows["deepseek"]["reason"]
    assert all(p["docs"].startswith("https://") for p in rows.values())
    assert net.requests == []


def test_the_test_route_makes_one_request_and_returns_no_result_text(house, net):
    owner = house["owner"]
    _set(**{"tools.search_brave_key": BRAVE_KEY})
    net.answer("api.search.brave.com", _json(BRAVE_OK))
    r = owner.post("/api/search/test", json={"provider": "brave"})
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "count": 1, "message": r.json()["message"]}
    assert "Brave one" not in r.text and "example.org" not in r.text and "snippet" not in r.text
    assert len(net.requests) == 1
    assert net.requests[0].url.params["q"] == "weather today"
    last = owner.get("/api/search/providers").json()["providers"][3]["last"]
    assert last["ok"] is True and last["at"] and "Brave one" not in json.dumps(last)


def test_the_test_route_has_no_fallback_and_records_the_failure(house, net, ddg):
    owner = house["owner"]
    _set(**{"tools.search_tavily_key": TAVILY_KEY})
    net.answer("api.tavily.com", _json({"detail": {"error": "bad key " + TAVILY_KEY}}, 401))
    r = owner.post("/api/search/test", json={"provider": "tavily"})
    assert r.status_code == 200 and r.json()["ok"] is False and r.json()["count"] == 0
    assert "rejected the API key" in r.json()["message"]
    _no_key_anywhere(r.text)
    assert ddg == [] and len(net.requests) == 1
    last = owner.get("/api/search/providers").json()["providers"][4]["last"]
    assert last["ok"] is False
    _no_key_anywhere(json.dumps(last))


def test_the_test_route_refuses_unknown_and_not_ready_providers(house, net):
    owner = house["owner"]
    r = owner.post("/api/search/test", json={"provider": "bing"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "search_provider_unknown"
    for pid in ("searxng", "brave", "tavily", "deepseek"):
        r = owner.post("/api/search/test", json={"provider": pid})
        assert r.status_code == 400 and r.json()["error"]["code"] == "search_provider_not_ready", r.text
    assert net.requests == []


# --------------------------------------------------------------------------- #
# Keys and hosts
# --------------------------------------------------------------------------- #

def _key_only_in(request: httpx.Request, header: str, value: str) -> None:
    for name, v in request.headers.items():
        if name.lower() == header.lower():
            assert v == value
        else:
            _no_key_anywhere(v)
    _no_key_anywhere(str(request.url), request.content.decode())


def test_brave_is_called_at_its_own_host_with_the_key_in_its_header_only(world, net):
    _choose("brave", **{"tools.search_brave_key": BRAVE_KEY, "tools.search_tavily_key": TAVILY_KEY})
    net.answer("api.search.brave.com", _json(BRAVE_OK))
    res = _search("marlow almanac")
    assert res.ok and "Brave one" in res.content and "(Brave Search)" in res.summary
    req = net.requests[0]
    assert (req.method, req.url.scheme, req.url.host, req.url.path) == (
        "GET", "https", "api.search.brave.com", "/res/v1/web/search")
    assert dict(req.url.params) == {"q": "marlow almanac", "count": "5"}
    _key_only_in(req, "x-subscription-token", BRAVE_KEY)
    assert "authorization" not in req.headers
    net.answer("api.search.brave.com", _json(BRAVE_NEWS))
    res = _search("marlow", kind="news")
    req = net.requests[1]
    assert req.url.path == "/res/v1/news/search" and req.url.params["freshness"] == "pw"
    assert "Brave news" in res.content and "1 hour ago" in res.content
    assert net.hosts() == ["api.search.brave.com"] * 2


def test_tavily_is_called_at_its_own_host_with_the_key_in_its_header_only(world, net):
    _choose("tavily", **{"tools.search_brave_key": BRAVE_KEY, "tools.search_tavily_key": TAVILY_KEY})
    net.answer("api.tavily.com", _json(TAVILY_OK))
    res = _search("juniper", kind="news")
    assert res.ok and "Tavily one" in res.content and "SHOULD NOT APPEAR" not in res.content
    req = net.requests[0]
    assert (req.method, req.url.scheme, req.url.host, req.url.path) == (
        "POST", "https", "api.tavily.com", "/search")
    assert json.loads(req.content) == {"query": "juniper", "max_results": 5,
                                       "search_depth": "basic", "topic": "news",
                                       "time_range": "week"}
    _key_only_in(req, "authorization", f"Bearer {TAVILY_KEY}")
    assert net.hosts() == ["api.tavily.com"]


def test_searxng_gets_no_key_at_all(world, net):
    _choose("searxng", **{"tools.search_searxng_url": SEARX, "tools.search_brave_key": BRAVE_KEY,
                          "tools.search_tavily_key": TAVILY_KEY})
    net.answer("127.0.0.1", _json(SEARX_OK))
    assert _search().ok
    req = net.requests[0]
    assert "authorization" not in req.headers and "x-subscription-token" not in req.headers
    _no_key_anywhere(str(req.url), *req.headers.values())


@pytest.mark.parametrize("pid,host,status", [
    ("brave", "api.search.brave.com", 401), ("brave", "api.search.brave.com", 402),
    ("brave", "api.search.brave.com", 429), ("brave", "api.search.brave.com", 503),
    ("tavily", "api.tavily.com", 432), ("tavily", "api.tavily.com", 422),
    ("tavily", "api.tavily.com", 302)])
def test_no_key_in_errors_last_records_or_logs(world, net, ddg, caplog, pid, host, status):
    caplog.set_level(logging.DEBUG)
    _choose(pid, **{"tools.search_brave_key": BRAVE_KEY, "tools.search_tavily_key": TAVILY_KEY})
    echo = {"error": f"key {BRAVE_KEY} {TAVILY_KEY} refused"}  # a provider that echoes the key
    headers = {"location": f"https://elsewhere.example/?k={TAVILY_KEY}"} if status == 302 else {}
    net.answer(host, _json(echo, status) if status != 302
               else httpx.Response(302, headers=headers))
    with pytest.raises(sp.SearchError) as e:
        asyncio.run(sp.run(pid, "juniper", 3))
    text = "".join(traceback.format_exception(e.value))
    _no_key_anywhere(text, repr(e.value), sp.last[pid], caplog.text)
    assert e.value.code in ("auth", "no_balance", "rate_limited", "provider_error")
    assert {r.url.host for r in net.requests} == {host}   # a redirect is never followed
    res = _search()
    assert "These results are from DuckDuckGo." in res.content
    _no_key_anywhere(res.content, res.summary, caplog.text)


def test_unreachable_provider_error_carries_no_key(world, net, caplog):
    caplog.set_level(logging.DEBUG)
    _choose("brave", **{"tools.search_brave_key": BRAVE_KEY})
    net.answer("api.search.brave.com", httpx.ConnectError(f"boom {BRAVE_KEY}"))
    with pytest.raises(sp.SearchError) as e:
        asyncio.run(sp.run("brave", "juniper", 3))
    assert e.value.code == "unreachable"
    _no_key_anywhere(str(e.value), "".join(traceback.format_exception(e.value)), sp.last["brave"],
                     caplog.text)


def test_one_retry_on_429_and_5xx_none_on_401(world, net):
    _set(**{"tools.search_brave_key": BRAVE_KEY})
    net.answer("api.search.brave.com", _json({}, 429), _json(BRAVE_OK))
    assert len(asyncio.run(sp.run("brave", "q", 3))) == 1
    assert len(net.requests) == 2
    net.requests.clear()
    net.answer("api.search.brave.com", _json({}, 401))
    with pytest.raises(sp.SearchError):
        asyncio.run(sp.run("brave", "q", 3))
    assert len(net.requests) == 1


def test_count_is_one_to_ten(world, net):
    _set(**{"tools.search_brave_key": BRAVE_KEY, "tools.search_tavily_key": TAVILY_KEY})
    net.answer("api.search.brave.com", _json(BRAVE_OK))
    net.answer("api.tavily.com", _json(TAVILY_OK))
    asyncio.run(sp.run("brave", "q", 50))
    asyncio.run(sp.run("tavily", "q", 0))
    assert net.requests[0].url.params["count"] == "10"
    assert json.loads(net.requests[1].content)["max_results"] == 1


def test_an_oversized_answer_is_refused(world, net):
    _set(**{"tools.search_tavily_key": TAVILY_KEY})
    net.answer("api.tavily.com", httpx.Response(200, content=b"x" * (sp.MAX_BODY_BYTES + 10)))
    with pytest.raises(sp.SearchError) as e:
        asyncio.run(sp.run("tavily", "q", 3))
    assert e.value.code == "invalid_response"


# --------------------------------------------------------------------------- #
# SearXNG: the address at use time, redirects, JSON only, fields
# --------------------------------------------------------------------------- #

def test_searxng_loopback_works_with_fixed_parameters_and_safe_rows(world, net):
    _choose("searxng", **{"tools.search_searxng_url": SEARX})
    net.answer("127.0.0.1", _json(SEARX_OK))
    rows = asyncio.run(sp.run("searxng", "juniper almanac", 5))
    req = net.requests[0]
    assert (req.method, str(req.url.copy_with(query=None))) == ("GET", SEARX + "/search")
    assert dict(req.url.params) == {"q": "juniper almanac", "format": "json"}
    # Extra fields ignored, only http(s) links, the four fields of the row shape.
    assert rows == [
        {"title": "Juniper almanac", "href": "https://example.org/a", "body": "First snippet",
         "date": "2026-11-30T10:00:00"},
        {"title": "Marlow notes", "href": "http://example.net/b", "body": "Second", "date": ""}]
    asyncio.run(sp.run("searxng", "juniper", 5, "news"))
    assert net.requests[1].url.params["categories"] == "news"


def test_searxng_results_are_clipped(world, net):
    _set(**{"tools.search_searxng_url": SEARX})
    net.answer("127.0.0.1", _json({"results": [
        {"title": "t" * 900, "url": "https://example.org/x", "content": "c" * 5000}]}))
    row = asyncio.run(sp.run("searxng", "q", 5))[0]
    assert len(row["title"]) == sp.TITLE_CHARS and len(row["body"]) == sp.SNIPPET_CHARS


def test_searxng_redirect_is_an_error_and_not_followed(world, net):
    _set(**{"tools.search_searxng_url": SEARX})
    net.answer("127.0.0.1", httpx.Response(302, headers={"location": "http://169.254.169.254/latest"}))
    with pytest.raises(sp.SearchError) as e:
        asyncio.run(sp.run("searxng", "q", 5))
    assert "redirect" in str(e.value)
    assert net.hosts() == ["127.0.0.1"]


@pytest.mark.parametrize("stored", ["http://169.254.169.254", "http://metadata.google.internal",
                                    "http://[fe80::1]:8888", "http://0.0.0.0:8888"])
def test_an_address_written_around_the_save_check_is_refused_at_use_time(world, net, ddg, stored):
    _choose("searxng", **{"tools.search_searxng_url": stored})   # straight into the store
    with pytest.raises(sp.SearchError) as e:
        asyncio.run(sp.run("searxng", "q", 5))
    assert e.value.code == "address_refused"
    res = _search()
    assert "SearXNG search failed" in res.content and "DDG result" in res.content
    assert net.requests == []


def test_a_name_that_resolves_to_link_local_is_refused_at_use_time(world, net, monkeypatch):
    _set(**{"tools.search_searxng_url": "http://searx.example:8888"})
    monkeypatch.setattr(connections, "_resolve_all",
                        lambda host, port: ["203.0.113.20", "169.254.10.20"])
    connections._resolved_hosts.clear()
    with pytest.raises(sp.SearchError) as e:
        asyncio.run(sp.run("searxng", "q", 5))
    assert e.value.code == "address_refused" and net.requests == []


def test_the_private_targets_switch_does_not_lift_the_use_time_check(world, net):
    _set(**{"tools.search_searxng_url": "http://169.254.169.254",
            "connections.allow_private_targets": True})
    with pytest.raises(sp.SearchError):
        asyncio.run(sp.run("searxng", "q", 5))
    assert net.requests == []


def test_a_stored_query_or_path_cannot_change_the_request(world, net):
    _set(**{"tools.search_searxng_url": SEARX + "/sub/search?format=html&q=other#x"})
    net.answer("127.0.0.1", _json(SEARX_OK))
    asyncio.run(sp.run("searxng", "juniper", 5))
    req = net.requests[0]
    assert req.url.path == "/sub/search"
    assert dict(req.url.params) == {"q": "juniper", "format": "json"}


@pytest.mark.parametrize("resp,word", [
    (httpx.Response(200, content=b"<html>hi</html>", headers={"content-type": "text/html"}), "JSON"),
    (httpx.Response(200, content=b"not json", headers={"content-type": "application/json"}), "not JSON"),
    (httpx.Response(403, content=b"Forbidden", headers={"content-type": "text/html"}),
     "JSON output is switched off on that SearXNG server."),
    (httpx.Response(500), "HTTP 500")])
def test_searxng_non_json_and_errors_are_plain_sentences(world, net, resp, word):
    _set(**{"tools.search_searxng_url": SEARX})
    net.answer("127.0.0.1", resp)
    with pytest.raises(sp.SearchError) as e:
        asyncio.run(sp.run("searxng", "q", 5))
    assert word in str(e.value) and "<html>" not in str(e.value)
    assert len(net.requests) == 1          # no retry for the Owner's own server


# --------------------------------------------------------------------------- #
# Fallback, caching, the DeepSeek path
# --------------------------------------------------------------------------- #

def test_not_ready_falls_back_with_the_note_and_is_not_cached(world, net, ddg):
    _choose("brave")                         # no key saved
    ws = web_search.WebSearch(min_interval_s=0)
    res = _search(ws=ws)
    assert res.ok and "DDG result" in res.content
    assert res.content.startswith("(Brave Search is not set up: No Brave Search API key is saved. "
                                  "These results are from DuckDuckGo.)")
    assert "not set up" in res.summary
    _search(ws=ws)
    assert ddg == ["juniper", "juniper"] and ws._cache == {}
    assert net.requests == []


def test_a_failing_provider_falls_back_with_the_note_and_is_not_cached(world, net, ddg):
    _choose("tavily", **{"tools.search_tavily_key": TAVILY_KEY})
    net.answer("api.tavily.com", _json({}, 500))
    ws = web_search.WebSearch(min_interval_s=0)
    res = _search(ws=ws)
    assert res.content.startswith("(Tavily search failed: Tavily is having trouble (HTTP 500)")
    assert "These results are from DuckDuckGo.)" in res.content and "DDG result" in res.content
    assert ws._cache == {}
    net.answer("api.tavily.com", _json(TAVILY_OK))
    res = _search(ws=ws)
    assert "Tavily one" in res.content and "DuckDuckGo" not in res.content
    assert len(ws._cache) == 1


def test_zero_rows_from_a_ready_provider_is_no_results(world, net, ddg):
    _choose("searxng", **{"tools.search_searxng_url": SEARX})
    net.answer("127.0.0.1", _json({"results": []}))
    res = _search()
    assert res.ok and res.content == "No results found." and ddg == []


def test_the_cache_key_includes_the_provider(world, net, ddg):
    ws = web_search.WebSearch(min_interval_s=0)
    _search(ws=ws)                           # DuckDuckGo
    _choose("searxng", **{"tools.search_searxng_url": SEARX})
    net.answer("127.0.0.1", _json(SEARX_OK))
    res = _search(ws=ws)
    assert "Juniper almanac" in res.content and len(net.requests) == 1
    _search(ws=ws)
    assert len(net.requests) == 1 and ddg == ["juniper"]


def test_the_deepseek_path_sends_the_same_request_as_before(world, net):
    key = "sk-test-deepseek-0123abcd"  # scrub-ok: an invented key
    deepseek_tools.store_key(key)
    _choose("deepseek")
    net.answer("api.deepseek.com", _json({"results": [
        {"title": "DeepSeek result", "url": "https://example.org/d", "snippet": "s"}]}))
    res = _search("dispatch chat")
    assert "DeepSeek result" in res.content and "(DeepSeek)" in res.summary
    req = net.requests[0]
    assert (req.method, req.url.host, req.url.path) == ("POST", "api.deepseek.com", "/v1/tools/search")
    assert json.loads(req.content) == {"query": "dispatch chat", "count": 5, "need_content": False}
    assert req.headers["authorization"] == f"Bearer {key}"


def test_unticking_deepseek_search_leaves_another_choice_alone(world):
    _choose("brave")
    deepseek_tools.set_search(False)
    assert settings_store.get("tools.web_search_provider") == "brave"
    deepseek_tools.set_search(True)
    assert settings_store.get("tools.web_search_provider") == "deepseek"
    deepseek_tools.set_search(False)
    assert settings_store.get("tools.web_search_provider") == "duckduckgo"


def test_an_unknown_stored_choice_is_duckduckgo(world, monkeypatch):
    monkeypatch.setattr(sp, "_setting", lambda key, default="": "bing")
    assert sp.chosen() == "duckduckgo"


# --------------------------------------------------------------------------- #
# Review fixes: the test route's cooldown; SearXNG connects to the address it checked
# --------------------------------------------------------------------------- #

def test_the_test_route_runs_once_per_provider_per_ten_seconds(house, net, monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(search_api, "_clock", lambda: now[0])
    owner = house["owner"]
    _set(**{"tools.search_brave_key": BRAVE_KEY, "tools.search_tavily_key": TAVILY_KEY})
    net.answer("api.search.brave.com", _json(BRAVE_OK))
    net.answer("api.tavily.com", _json(TAVILY_OK))
    assert owner.post("/api/search/test", json={"provider": "brave"}).json()["ok"] is True
    now[0] += 9.5
    r = owner.post("/api/search/test", json={"provider": "brave"})
    assert r.status_code == 429 and r.json()["error"]["code"] == "search_test_busy", r.text
    assert len(net.requests) == 1                      # the refused call went nowhere
    r = house["admin"].post("/api/search/test", json={"provider": "brave"})
    assert r.status_code == 429 and len(net.requests) == 1   # per install, not per person
    assert owner.post("/api/search/test", json={"provider": "tavily"}).status_code == 200
    assert len(net.requests) == 2                      # another provider has its own window
    now[0] += 0.6
    assert owner.post("/api/search/test", json={"provider": "brave"}).status_code == 200
    assert len(net.requests) == 3


def _resolver(monkeypatch, *answers):
    """``_resolve_all`` answering ``answers`` in turn (the last one repeats)."""
    calls: list[str] = []

    def fake(host, port):
        calls.append(host)
        return list(answers[min(len(calls), len(answers)) - 1])
    monkeypatch.setattr(connections, "_resolve_all", fake)
    connections._resolved_hosts.clear()
    return calls


def test_searxng_connects_to_the_address_it_checked(world, net, monkeypatch):
    _set(**{"tools.search_searxng_url": "http://searx.example:8888"})
    # Checked twice as a home-network address, then the name "moves" to the metadata service:
    # the request still goes to the checked address, because the client never resolves the name.
    _resolver(monkeypatch, ["203.0.113.20"], ["203.0.113.20"], ["169.254.169.254"])
    net.answer("203.0.113.20", _json(SEARX_OK))
    asyncio.run(sp.run("searxng", "juniper", 5))
    req = net.requests[0]
    assert (req.url.host, req.url.port, req.url.path) == ("203.0.113.20", 8888, "/search")
    assert req.headers["host"] == "searx.example:8888"
    assert net.hosts() == ["203.0.113.20"]


def test_a_name_that_moves_between_check_and_connect_is_refused(world, net, monkeypatch):
    _set(**{"tools.search_searxng_url": "http://searx.example:8888"})
    _resolver(monkeypatch, ["203.0.113.20"], ["169.254.169.254"])
    with pytest.raises(sp.SearchError) as e:
        asyncio.run(sp.run("searxng", "q", 5))
    assert e.value.code == "address_refused" and net.requests == []


def test_https_searxng_keeps_the_name_for_sni_and_the_certificate(world, net, monkeypatch):
    _set(**{"tools.search_searxng_url": "https://searx.example"})
    _resolver(monkeypatch, ["203.0.113.20"])
    net.answer("203.0.113.20", _json(SEARX_OK))
    asyncio.run(sp.run("searxng", "q", 5))
    req = net.requests[0]
    assert req.url.scheme == "https" and req.url.host == "203.0.113.20"
    assert req.extensions["sni_hostname"] == "searx.example"
    assert req.headers["host"] == "searx.example"


def test_a_name_that_does_not_resolve_is_unreachable_and_falls_back(world, net, ddg, monkeypatch):
    _choose("searxng", **{"tools.search_searxng_url": "http://searx.example:8888"})
    _resolver(monkeypatch, [])                       # accepted at save, unknown at use
    with pytest.raises(sp.SearchError) as e:
        asyncio.run(sp.run("searxng", "q", 5))
    assert e.value.code == "unreachable" and "cannot be reached" in str(e.value)
    res = _search()
    assert res.content.startswith("(SearXNG search failed: The SearXNG server cannot be reached")
    assert "These results are from DuckDuckGo.)" in res.content and "DDG result" in res.content
    assert net.requests == []
