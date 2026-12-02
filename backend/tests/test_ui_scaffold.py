"""Settings UI rework, backend scaffold: the setting keys, who may set them, the new routes
and their locks.

What is fixed here is the contract: the permission each route declares, that no API key reaches any of them, the
tiers of the new settings, and the address check on the SearXNG address.

Run: cd backend && uv run pytest tests/test_ui_scaffold.py
"""
from __future__ import annotations

import json

import pytest

from app import connections, route_policy, settings_api, settings_schema, settings_store
from app.contracts.permissions import Permission

LAN_ADMIN = ("203.0.113.71", 41001)
LAN_USER = ("203.0.113.72", 41002)
LAN_BASIC = ("203.0.113.73", 41003)
LAN_MACHINE = ("203.0.113.74", 41004)

ADMIN_PW = "pw-admin-5678"  # scrub-ok: a throwaway test profile password
FAKE_BRAVE = "brave-test-key-0000-not-real"  # scrub-ok: an invented key
FAKE_TAVILY = "tvly-test-key-1111-not-real"  # scrub-ok: an invented key

_POOL_BODY = {"kind": "reactions", "bot_id": "example-bot"}

#: (method, path, body, permission) for every route the scaffold declares.
ROUTES = [
    ("GET", "/api/setup/overview", None, Permission.MANAGE_CONNECTIONS),
    ("GET", "/api/search/providers", None, Permission.MANAGE_CONNECTIONS),
    ("POST", "/api/search/test", {"provider": "duckduckgo"}, Permission.MANAGE_CONNECTIONS),
    ("GET", "/api/pool-pictures/sources?bot_id=example-bot", None, Permission.MANAGE_CHARACTERS),
    ("POST", "/api/pool-pictures/preview", _POOL_BODY, Permission.MANAGE_CHARACTERS),
    ("POST", "/api/pool-pictures/test", _POOL_BODY, Permission.MANAGE_CHARACTERS),
]

SEARCH_KEYS = ("tools.search_searxng_url", "tools.search_brave_key", "tools.search_tavily_key")


@pytest.fixture
def house(world, monkeypatch):
    # No real name lookups: a name resolves to nothing (accepted; the check repeats at use time).
    monkeypatch.setattr(connections, "_resolve_all", lambda host, port: [])
    owner = world.create_owner(world.client())
    world.person(owner, "Ada", "admin", password=ADMIN_PW)
    world.person(owner, "Ula", "user", pin="1357")
    world.person(owner, "Bo", "basic", pin="2580")
    admin = world.client(LAN_ADMIN)
    assert world.login(admin, name="Ada", password=ADMIN_PW).status_code == 200
    user = world.client(LAN_USER)
    assert world.login(user, name="Ula", pin="1357").status_code == 200
    basic = world.client(LAN_BASIC)
    assert world.login(basic, name="Bo", pin="2580").status_code == 200
    token = owner.post("/api/auth/api-token", json={"rotate": True}).json()["api_token"]
    machine = world.client(LAN_MACHINE, origin=False)
    machine.headers.update({"X-API-Key": token})
    return {"world": world, "owner": owner, "admin": admin, "user": user, "basic": basic,
            "machine": machine}


def _call(client, method, path, body):
    return client.request(method, path, json=body) if body is not None else client.request(method, path)


# --------------------------------------------------------------------------- #
# Routes
# --------------------------------------------------------------------------- #


def test_route_table_declares_each_route_with_its_final_permission_and_no_machine():
    for method, path, _body, perm in ROUTES:
        bare = path.split("?", 1)[0]
        req = next(r for ms, p, r in route_policy.ROUTES if p == bare and method in ms)
        assert req.permission == perm.value, (method, path)
        assert req.machine == (), (method, path)
        assert not req.public and not req.scoped and not req.authenticated, (method, path)
        assert req.note, (method, path)


@pytest.mark.parametrize("who", ["user", "basic"])
def test_user_and_basic_are_refused_every_new_route(house, who):
    for method, path, body, _perm in ROUTES:
        r = _call(house[who], method, path, body)
        assert r.status_code == 403, (who, method, path, r.status_code, r.text)
        assert r.json()["error"]["code"] != "not_built_yet", (who, path)


def test_a_machine_key_is_refused_every_new_route(house):
    for method, path, body, _perm in ROUTES:
        r = _call(house["machine"], method, path, body)
        assert r.status_code in (401, 403), (method, path, r.status_code, r.text)
        assert r.json()["error"]["code"] in ("signin_required", "machine_scope_denied"), (path, r.text)


def test_request_models_bound_their_input(house):
    owner = house["owner"]
    assert owner.post("/api/search/test", json={"provider": "x" * 41}).status_code == 422
    assert owner.post("/api/search/test", json={"provider": "brave", "extra": 1}).status_code == 422
    assert owner.post("/api/pool-pictures/preview", json={"kind": "stickers", "bot_id": "b"}).status_code == 422
    big = {f"m{i}": "x" for i in range(201)}
    r = owner.post("/api/pool-pictures/preview", json={"kind": "avatar", "bot_id": "b", "bank": big})
    assert r.status_code == 422, r.text
    r = owner.post("/api/pool-pictures/test", json={"kind": "avatar", "bot_id": "b" * 81})
    assert r.status_code == 422, r.text


# --------------------------------------------------------------------------- #
# Setting keys and tiers
# --------------------------------------------------------------------------- #


def test_schema_rows_and_tiers():
    ws = settings_schema.get_def("tools.web_search_provider")
    assert ws.choices == ["duckduckgo", "deepseek", "searxng", "brave", "tavily"]
    assert set(ws.choice_labels) == set(ws.choices) and ws.default == "duckduckgo"
    assert ws.ui_section == "connections#search"
    url = settings_schema.get_def("tools.search_searxng_url")
    assert url.type == "url" and url.default == "" and url.owner_only
    assert "tools.search_searxng_url" in settings_api.HOST_SETTING_KEYS
    for k in ("tools.search_brave_key", "tools.search_tavily_key"):
        d = settings_schema.get_def(k)
        assert d.type == "secret" and d.secret and d.owner_only, k
        assert k not in settings_api.HOST_SETTING_KEYS, k        # every Admin, like other host control
    for k in SEARCH_KEYS:
        assert settings_schema.get_def(k).ui_section == "connections#search", k
    pool = settings_schema.get_def("connections.image_pool_source")
    assert pool.type == "choice" and pool.default == "auto"
    assert pool.choices == ["auto", "tool", "server", "minimax", "openai", "xai", "custom"]
    assert set(pool.choice_labels) == set(pool.choices)
    assert pool.owner_only and pool.ui_section == "connections#images"
    assert "tools.search_" in settings_schema.OWNER_ONLY_PREFIXES


def test_a_manage_settings_grant_alone_cannot_set_the_new_keys(tmp_path, monkeypatch):
    """The tier below Admin: a caller holding manage_settings without admin_system. A User can
    no longer be granted manage_settings (test_settings_store), so the store's own refusal for a
    non-Admin (``owner=False``, what the PATCH handler passes) is the check."""
    monkeypatch.setenv("DISPATCH_DATA_DIR", str(tmp_path))
    for key, value in (("connections.image_pool_source", "tool"),
                       ("tools.search_brave_key", FAKE_BRAVE),
                       ("tools.search_tavily_key", FAKE_TAVILY),
                       ("tools.search_searxng_url", "http://127.0.0.1:8888")):
        res = settings_store.set_many({key: value}, owner=False)
        assert key in res.errors, key
        assert settings_store.resolve(key).source == "default", key


def test_web_search_provider_accepts_the_five_ids(house):
    owner = house["owner"]
    for pid in ("duckduckgo", "deepseek", "searxng", "brave", "tavily"):
        r = owner.patch("/api/settings", json={"set": {"tools.web_search_provider": pid}})
        assert r.status_code == 200, (pid, r.text)
        assert settings_store.get("tools.web_search_provider") == pid
    r = owner.patch("/api/settings", json={"set": {"tools.web_search_provider": "bing"}})
    assert r.status_code == 422, r.text
    assert settings_store.get("tools.web_search_provider") == "tavily"


def test_pool_source_choice(house):
    r = house["admin"].patch("/api/settings", json={"set": {"connections.image_pool_source": "tool"}})
    assert r.status_code == 200, r.text
    assert settings_store.get("connections.image_pool_source") == "tool"
    # The image server needs image-server access: an Admin without it is refused, the Owner may.
    r = house["admin"].patch("/api/settings", json={"set": {"connections.image_pool_source": "server"}})
    assert r.status_code == 403, r.text
    assert r.json()["error"]["code"] == "pool_source_refused"
    assert settings_store.get("connections.image_pool_source") == "tool"
    r = house["owner"].patch("/api/settings", json={"set": {"connections.image_pool_source": "server"}})
    assert r.status_code == 200, r.text
    assert settings_store.get("connections.image_pool_source") == "server"
    r = house["owner"].patch("/api/settings", json={"set": {"connections.image_pool_source": "civitai"}})
    assert r.status_code == 422, r.text
    assert house["user"].patch("/api/settings",
                               json={"set": {"connections.image_pool_source": "auto"}}).status_code == 403


def test_search_keys_are_write_only(house):
    admin, owner = house["admin"], house["owner"]
    doc = admin.get("/api/settings").json()
    for k in ("tools.search_brave_key", "tools.search_tavily_key"):
        row = doc["values"][k]
        assert row["secret"] is True and row["set"] is False and row["value"] is None, (k, row)
    r = owner.patch("/api/settings", json={"set": {"tools.search_brave_key": FAKE_BRAVE}})
    assert r.status_code == 200, r.text
    assert FAKE_BRAVE not in r.text
    r = admin.patch("/api/settings", json={"set": {"tools.search_tavily_key": FAKE_TAVILY}})
    assert r.status_code == 200, r.text            # every Admin holds host control
    assert FAKE_TAVILY not in r.text
    for client in (owner, admin):
        r = client.get("/api/settings")
        assert FAKE_BRAVE not in r.text and FAKE_TAVILY not in r.text
        for k in ("tools.search_brave_key", "tools.search_tavily_key"):
            row = r.json()["values"][k]
            assert row["set"] is True and row["value"] is None, (k, row)
        assert FAKE_BRAVE not in json.dumps(client.get("/api/settings/schema").json())
    assert house["user"].patch("/api/settings",
                               json={"set": {"tools.search_brave_key": "x"}}).status_code == 403


# --------------------------------------------------------------------------- #
# The SearXNG address
# --------------------------------------------------------------------------- #

URL_KEY = "tools.search_searxng_url"


def test_only_the_owner_sets_the_searxng_address(house):
    r = house["admin"].patch("/api/settings", json={"set": {URL_KEY: "http://127.0.0.1:8888"}})
    assert r.status_code == 403 and r.json()["error"]["code"] == "host_owner_only", r.text
    r = house["admin"].patch("/api/settings", json={"reset": [URL_KEY]})
    assert r.status_code == 403 and r.json()["error"]["code"] == "host_owner_only", r.text
    r = house["user"].patch("/api/settings", json={"set": {URL_KEY: "http://127.0.0.1:8888"}})
    assert r.status_code == 403, r.text
    assert settings_store.resolve(URL_KEY).source == "default"
    r = house["owner"].patch("/api/settings", json={"set": {URL_KEY: "http://127.0.0.1:8888"}})
    assert r.status_code == 200, r.text
    assert settings_store.get(URL_KEY) == "http://127.0.0.1:8888"


@pytest.mark.parametrize("given,stored", [
    ("https://search.example.net/search?q=x#y", "https://search.example.net"),
    ("https://search.example.net/", "https://search.example.net"),
    ("http://192.0.2.20:8080/searx/search/", "http://192.0.2.20:8080/searx"),
    ("http://[::1]:8888", "http://[::1]:8888"),
])
def test_the_address_is_stored_as_a_base(house, given, stored):
    r = house["owner"].patch("/api/settings", json={"set": {URL_KEY: given}})
    assert r.status_code == 200, r.text
    assert settings_store.get(URL_KEY) == stored


@pytest.mark.parametrize("bad", [
    "file:///etc/passwd",
    "ftp://example.net",
    "http://user:pw@example.net",  # scrub-ok: an invented credential the check must refuse
    "http://169.254.169.254/",
    "http://[fe80::1]:8888",
    "http://0.0.0.0:8888",
    "http://metadata.google.internal",
    "not an address",
])
def test_refused_addresses_are_not_stored(house, bad):
    r = house["owner"].patch("/api/settings", json={"set": {URL_KEY: bad}})
    assert r.status_code == 400, (bad, r.text)
    assert r.json()["error"]["code"] == "search_address_refused", (bad, r.text)
    assert settings_store.resolve(URL_KEY).source == "default", bad


def test_every_resolved_address_is_checked(house, monkeypatch):
    monkeypatch.setattr(connections, "_resolve_all",
                        lambda host, port: ["192.0.2.10", "169.254.169.254"])
    r = house["owner"].patch("/api/settings", json={"set": {URL_KEY: "https://search.example.org"}})
    assert r.status_code == 400 and r.json()["error"]["code"] == "search_address_refused", r.text
    assert settings_store.resolve(URL_KEY).source == "default"


def test_the_private_targets_switch_does_not_lift_the_check(house, monkeypatch):
    monkeypatch.setattr(connections, "allow_private_targets", lambda: True)
    r = house["owner"].patch("/api/settings", json={"set": {URL_KEY: "http://169.254.169.254/"}})
    assert r.status_code == 400 and r.json()["error"]["code"] == "search_address_refused", r.text


def test_an_empty_address_clears_it(house):
    owner = house["owner"]
    assert owner.patch("/api/settings", json={"set": {URL_KEY: "http://127.0.0.1:8888"}}).status_code == 200
    r = owner.patch("/api/settings", json={"set": {URL_KEY: ""}})
    assert r.status_code == 200, r.text
    assert settings_store.get(URL_KEY) == ""
