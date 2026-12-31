"""Reaction and avatar pictures from any picture service (pool_pictures.py), and the fences on
the money that path can spend (PLAN 2C and 3 "C").

Every service call goes to an httpx MockTransport that records the request, with a fake key:
no test reaches a real (metered) API. The picture tool is a fake ``subprocess.run`` that
records argv and drops a real PNG where it was asked to.

Run: cd backend && uv run pytest -q tests/test_pool_pictures.py --basetemp /var/tmp/<dir>
"""
from __future__ import annotations

import asyncio
import json
import pathlib
import threading
import time
from dataclasses import replace
from types import SimpleNamespace

import httpx
import pytest
import yaml
from agents_world import eventually, sibling

from app import (
    accounts,
    auth,
    avatar_pool,
    config,
    image_providers,
    image_spend,
    main,
    ownership,
    pool_guard,
    pool_pictures,
    pool_pictures_api,
    reactions,
    settings_store,
)
from tests.test_image_jobs import _png
from tests.test_image_providers import Fake, _minimax_ok, _openai_ok

FAKE_KEY = "mm-pooltest-fakekey-000111"          # scrub-ok: throwaway test value, never a real key
FAKE_OPENAI = "oa-pooltest-fakekey-000222"       # scrub-ok
FAKE_XAI = "xa-pooltest-fakekey-000333"          # scrub-ok
TOKEN = "pool-pictures-machine-token"            # scrub-ok
DIRECT_API = {"providers": [{"provider": "openai", "model": "m", "base_url": "http://127.0.0.1:9/v1"}]}

MOODS = {"calm": {"label": "Calm", "prompts": ["a calm red fox"]},
         "glad": {"label": "Glad", "prompts": ["a glad red fox"]}}
AVATAR_BANK = {"base": "a red fox character", "negative": "blurry",
               "categories": {"calm": {"label": "Calm", "prompts": ["a quiet portrait"]}},
               "ratio": "3:4"}


# --------------------------------------------------------------------------- #
# A household: Owner (Olive), a second Admin (Ann), a User (Uma), a Basic profile (Bea),
# a machine; bots: juniper (the Owner's own), marlow (household), almanac (Ann's own).
# --------------------------------------------------------------------------- #


@pytest.fixture
def house(world, monkeypatch, tmp_path):
    owner = world.create_owner(world.client())
    oid = accounts.get_protected_admin().id
    people = {}
    clients = {}
    for i, (name, role, pin) in enumerate((("Ann", "admin", "3333"), ("Uma", "user", "2222"),
                                            ("Bea", "basic", "4444"))):
        p = world.person(owner, name, role, pin=pin)
        c = sibling(world, owner, (f"203.0.113.{180 + i}", 49200 + i))
        assert world.login(c, profile_id=p["id"], pin=pin).status_code == 200
        people[name], clients[name] = p, c
    cfg = auth.load()
    cfg.api_token = TOKEN
    cfg.machine_loopback_trust = False
    auth._write(cfg)
    auth._bust_cache()
    ownership.forget_all()
    machine = world.client(world.LOOPBACK, origin=False)
    machine.headers.update({"X-API-Key": TOKEN})

    config.upsert_bot(config.Bot(id="juniper", name="Juniper", reactions=True, avatar_pool=True,
                                 scope="personal", owner_profile=oid))
    config.upsert_bot(config.Bot(id="marlow", name="Marlow", reactions=True, avatar_pool=True))
    # a direct-API character of Ann's own (an agent-backed one is only ever the Owner's)
    config.upsert_bot(config.Bot(id="almanac", name="Almanac", reactions=True, avatar_pool=True,
                                 advisor=dict(DIRECT_API), scope="personal",
                                 owner_profile=people["Ann"]["id"]))
    config._invalidate_bots_cache()
    ownership.forget_all()
    reactions._pool_cache.clear()
    reactions._bank_cache.clear()
    avatar_pool._state_cache.clear()
    avatar_pool._bank_cache.clear()
    image_spend.reset_for_tests()
    pool_guard.note_refill_success()
    pool_pictures_api._TESTS.clear()
    # The first lifespan to end in this process sets the flag for good; the background
    # cycles below must really run, or "nothing was sent" proves nothing.
    monkeypatch.setattr(main, "_shutting_down", False)

    # No picture tool, no image server: only what a test configures.
    monkeypatch.setattr(reactions, "_IMAGE_CLI", "")
    monkeypatch.setattr(avatar_pool, "_IMAGE_CLI", "")
    no_server = replace(config.SETTINGS, image_server_url="")
    monkeypatch.setattr(config, "SETTINGS", no_server)
    monkeypatch.setattr(main, "SETTINGS", no_server)
    monkeypatch.setenv("MINIMAX_API_KEY", FAKE_KEY)
    monkeypatch.setenv("OPENAI_API_KEY", FAKE_OPENAI)
    monkeypatch.setenv("XAI_API_KEY", FAKE_XAI)
    fake = Fake(lambda r: _openai_ok(r) if "minimax" not in r.url.host else _minimax_ok(r))
    monkeypatch.setattr(image_providers, "transport", httpx.MockTransport(fake))

    for bid in ("juniper", "marlow", "almanac"):
        reactions.bank_save({"categories": MOODS}, bot_id=bid)
        reactions.pool_update_config({"per_mood": 2, "min_per_mood": 1, "daily_add_per_mood": 1,
                                      "refresh_hour": 0}, bid)
        avatar_pool.bank_save(AVATAR_BANK, bid)
        avatar_pool.update_config({"target": 2, "min_ready": 1, "refresh_hour": 0}, bid)
    yield SimpleNamespace(world=world, owner=owner, ann=clients["Ann"], uma=clients["Uma"],
                          bea=clients["Bea"], machine=machine, oid=oid,
                          ann_id=people["Ann"]["id"], fake=fake)
    monkeypatch.setattr(image_providers, "transport", None)


def _hosts(fake) -> list[str]:
    return [r.url.host for r in fake.requests]


def _shelf(bot_id: str) -> int:
    return sum(reactions.pool_categories(bot_id).values())


def _pairs(bot_id: str) -> list:
    return avatar_pool.list_pairs(avatar_pool.ready_dir(bot_id))


def _set_source(client, bot_id: str, source: str, kind: str = "reactions"):
    if kind == "reactions":
        return client.put("/api/reactions/pool", json={"bot_id": bot_id, "values": {"source": source}})
    return client.put(f"/api/avatar-pool/{bot_id}", json={"values": {"source": source}})


def _code(r) -> str:
    return (r.json().get("error") or {}).get("code", "")


# --------------------------------------------------------------------------- #
# Threat 1: a lower profile never reaches a pool or a pool-picture route
# --------------------------------------------------------------------------- #

POOL_ROUTES = [
    ("get", "/api/reactions/pool?bot_id=marlow", None),
    ("put", "/api/reactions/pool", {"bot_id": "marlow", "values": {"source": "minimax"}}),
    ("get", "/api/reactions/prompts?bot_id=marlow", None),
    ("put", "/api/reactions/prompts", {"bot_id": "marlow", "prompts": {"categories": MOODS}}),
    ("post", "/api/reactions/pool/refill?bot_id=marlow&confirm_paid=minimax", None),
    ("post", "/api/reactions/generate", {"prompt": "a fox", "source": "minimax"}),
    ("get", "/api/avatar-pool", None),
    ("put", "/api/avatar-pool/marlow", {"values": {"source": "minimax"}}),
    ("get", "/api/avatar-pool/marlow/prompts", None),
    ("put", "/api/avatar-pool/marlow/prompts", {"prompts": AVATAR_BANK}),
    ("post", "/api/avatar-pool/marlow/refill?confirm_paid=minimax", None),
    ("get", "/api/pool-pictures/sources?bot_id=marlow", None),
    ("post", "/api/pool-pictures/preview", {"kind": "reactions", "bot_id": "marlow"}),
    ("post", "/api/pool-pictures/test", {"kind": "reactions", "bot_id": "marlow"}),
]


def _call(client, method, path, body):
    return getattr(client, method)(path, **({"json": body} if body is not None else {}))


def test_user_and_basic_get_403_on_every_pool_and_pool_picture_route(house):
    assert _set_source(house.owner, "marlow", "minimax").status_code == 200
    for who in (house.uma, house.bea):
        for method, path, body in POOL_ROUTES:
            r = _call(who, method, path, body)
            assert r.status_code == 403, (method, path, r.status_code, r.text)
    assert house.fake.requests == []
    assert _shelf("marlow") == 0 and _pairs("marlow") == []


def test_a_machine_key_is_refused_on_the_person_only_routes(house):
    for method, path, body in POOL_ROUTES[-3:]:
        r = _call(house.machine, method, path, body)
        assert r.status_code in (401, 403), (path, r.status_code, r.text)
    # the pool routes themselves keep their machine scope (the watchdog reads them) ...
    assert house.machine.get("/api/reactions/pool?bot_id=marlow").status_code == 200
    # ... but a machine can never choose or fill with a picture service
    r = _set_source(house.machine, "marlow", "minimax")
    assert r.status_code == 403 and _code(r) == "pool_source_refused", r.text
    assert reactions.pool_load("marlow").config.source == ""
    assert house.fake.requests == []


# --------------------------------------------------------------------------- #
# Threat 2: an Admin the Owner barred from picture services
# --------------------------------------------------------------------------- #


def test_a_barred_admin_cannot_choose_or_fill_with_a_service(house):
    settings_store.set_many({"connections.image_access.standard_admin": False})
    for kind in ("reactions", "avatar"):
        r = _set_source(house.ann, "marlow", "minimax", kind)
        assert r.status_code == 403 and _code(r) == "pool_source_refused", r.text
    assert reactions.pool_load("marlow").config.source == ""
    assert avatar_pool.load_state("marlow").config.source == ""
    # the picture tool needs no picture-service access
    assert _set_source(house.ann, "marlow", "tool").status_code == 200
    # the Owner chose a service: the barred Admin still cannot fill, test or generate with it
    assert _set_source(house.owner, "marlow", "minimax").status_code == 200
    assert _set_source(house.owner, "marlow", "minimax", "avatar").status_code == 200
    for path in ("/api/reactions/pool/refill?bot_id=marlow&confirm_paid=minimax",
                 "/api/avatar-pool/marlow/refill?confirm_paid=minimax"):
        r = house.ann.post(path)
        assert r.status_code == 403 and _code(r) == "pool_source_refused", r.text
    r = house.ann.post("/api/pool-pictures/test", json={"kind": "reactions", "bot_id": "marlow"})
    assert r.status_code == 403 and _code(r) == "pool_source_refused", r.text
    r = house.ann.post("/api/reactions/generate", json={"prompt": "a fox", "source": "minimax"})
    assert r.status_code == 403, r.text
    assert house.fake.requests == []
    assert _shelf("marlow") == 0 and _pairs("marlow") == []


def test_a_payer_without_access_stores_a_refusal_and_sends_nothing(house):
    """almanac is Ann's own character: Ann pays. She chose a service while she could; once the
    Owner bars Admins from picture services, every refill (confirmed or not, background or
    manual) stores the refusal and sends nothing."""
    assert _set_source(house.ann, "almanac", "minimax").status_code == 200
    assert _set_source(house.ann, "almanac", "minimax", "avatar").status_code == 200
    settings_store.set_many({"connections.image_access.standard_admin": False})
    assert pool_pictures.payer_for("almanac").id == house.ann_id
    assert reactions.pool_refill(bot_id="almanac", confirm_paid="minimax") == 0
    assert "may not use picture services" in reactions.pool_load("almanac").last_error
    assert avatar_pool.refill(bot_id="almanac", confirm_paid="minimax") == 0
    assert "may not use picture services" in avatar_pool.load_state("almanac").last_error
    with pytest.raises(pool_pictures.PoolPictureError) as e:
        pool_pictures.make("minimax", "a fox", "1:1", payer=pool_pictures.payer_for("almanac"))
    assert e.value.code == "pool_source_refused"
    asyncio.run(main._reaction_pool_cycle())
    asyncio.run(main._avatar_pool_cycle())
    r = house.ann.post("/api/reactions/pool/refill?bot_id=almanac&confirm_paid=minimax")
    assert r.status_code == 403 and _code(r) == "pool_source_refused", r.text
    assert house.ann.get("/api/reactions/pool?bot_id=almanac").json()["pool"]["last_error"]
    # the Owner cannot reach another person's character at all
    assert house.owner.post("/api/reactions/pool/refill?bot_id=almanac&confirm_paid=minimax").status_code == 404
    assert house.fake.requests == []


def test_a_reached_daily_limit_refuses_before_any_request(house):
    settings_store.set_many({"connections.image_spend.install_usd_per_day": 0.001})
    owner = pool_pictures.payer_for("marlow")
    assert owner.id == house.oid
    with pytest.raises(pool_pictures.PoolPictureError) as e:
        pool_pictures.make("minimax", "a fox", "1:1", payer=owner)
    assert e.value.code == "pool_spend_limit"
    assert _set_source(house.owner, "marlow", "minimax").status_code == 200
    r = house.owner.post("/api/reactions/pool/refill?bot_id=marlow&confirm_paid=minimax")
    assert r.status_code == 429 and _code(r) == "pool_spend_limit", r.text
    pv = house.owner.post("/api/pool-pictures/preview", json={"kind": "reactions", "bot_id": "marlow"}).json()
    assert pv["allowed"] is False and "limit" in pv["reason"]
    assert house.fake.requests == []


# --------------------------------------------------------------------------- #
# Threat 3: no runaway bill from the background loop
# --------------------------------------------------------------------------- #


def test_auto_with_only_a_counted_default_sends_nothing(house):
    image_providers.save_config({"provider": "minimax", "api_key": FAKE_KEY})
    assert pool_pictures.household_source() == "auto"
    assert pool_pictures.resolve_source("") == ""            # never MiniMax
    assert pool_pictures.resolve_source("auto") == ""
    for sid in pool_pictures.SOURCES:                          # no counted source is ever "auto"'s
        if pool_pictures.counted(sid):
            assert pool_pictures.resolve_source("auto") != sid
    assert reactions.pool_refill(bot_id="marlow", confirm_paid="minimax") == 0
    assert avatar_pool.refill(bot_id="marlow", confirm_paid="minimax") == 0
    asyncio.run(main._reaction_pool_cycle())
    asyncio.run(main._avatar_pool_cycle())
    assert house.owner.post("/api/reactions/pool/refill?bot_id=marlow").status_code == 503
    assert house.fake.requests == []


CUSTOM = {"provider": "custom", "base_url": "https://api.example.com/v1", "model": "pic-1"}


def test_auto_never_uses_a_custom_host(house, monkeypatch):
    """A custom host is an address someone typed: it may bill and DisPatch cannot price it.
    "Automatic" with only a custom host configured (no tool, no image server) means nothing:
    neither background cycle nor a refill sends it a request."""
    image_providers.save_config(dict(CUSTOM))
    assert pool_pictures.ready("custom")[0]
    assert pool_pictures.resolve_source("auto") == "" and pool_pictures.resolve_source("") == ""
    assert not pool_pictures.counted("custom") and pool_pictures.needs_confirm("custom")
    asyncio.run(main._reaction_pool_cycle())
    asyncio.run(main._avatar_pool_cycle())
    assert reactions.pool_refill(bot_id="marlow") == 0
    assert avatar_pool.refill(bot_id="marlow") == 0
    assert house.owner.post("/api/reactions/pool/refill?bot_id=marlow").status_code == 503
    assert house.fake.requests == []
    # the tool, else the image server: what "auto" may use
    monkeypatch.setattr(config, "SETTINGS",
                        replace(config.SETTINGS, image_server_url="http://192.0.2.10:8700/mcp"))
    assert pool_pictures.resolve_source("auto") == "server"
    monkeypatch.setattr(reactions, "image_cli_available", lambda: True)
    assert pool_pictures.resolve_source("auto", tool_ready=True) == "tool"


def test_a_custom_host_needs_a_confirm_and_has_no_price(house):
    image_providers.save_config(dict(CUSTOM))
    for kind in ("reactions", "avatar"):
        assert _set_source(house.owner, "marlow", "custom", kind).status_code == 200
    asyncio.run(main._reaction_pool_cycle())
    asyncio.run(main._avatar_pool_cycle())
    assert house.fake.requests == []
    r = house.owner.post("/api/reactions/pool/refill?bot_id=marlow")
    assert r.status_code == 409 and _code(r) == "paid_confirm_needed", r.text
    b = r.json()
    assert (b["source"], b["to_fill"], b["estimate"], b["may_bill"]) == ("custom", 4, None, True)
    pv = house.owner.post("/api/pool-pictures/preview",
                          json={"kind": "reactions", "bot_id": "marlow"}).json()
    assert (pv["source"], pv["estimate"], pv["may_bill"], pv["per_day"]) == ("custom", None, True, 0)
    row = {x["id"]: x for x in house.owner.get("/api/pool-pictures/sources").json()["sources"]}
    assert row["custom"]["counted"] is False and row["custom"]["may_bill"] is True
    assert row["tool"]["may_bill"] is False and row["server"]["may_bill"] is False
    assert row["minimax"]["may_bill"] is True
    assert house.fake.requests == []
    r = house.owner.post("/api/reactions/pool/refill?bot_id=marlow&confirm_paid=custom")
    assert r.status_code == 200, r.text
    eventually(lambda: _shelf("marlow") == 4, timeout=10)
    assert set(_hosts(house.fake)) == {"api.example.com"}


def test_a_counted_source_never_fills_an_empty_shelf_by_itself(house, monkeypatch):
    assert _set_source(house.owner, "marlow", "minimax").status_code == 200
    assert _set_source(house.owner, "marlow", "minimax", "avatar").status_code == 200
    st = reactions.pool_status("marlow")
    assert st["due_daily"] and st["needs_refill"] and st["counted"] and st["may_bill"]
    # the background loop: daily run due, shelf empty, low-water crossed -> nothing is sent
    visited = []
    real = reactions.pool_refill
    monkeypatch.setattr(reactions, "pool_refill",
                        lambda *a, **kw: visited.append(kw) or real(*a, **kw))
    asyncio.run(main._reaction_pool_cycle())
    asyncio.run(main._avatar_pool_cycle())
    assert any(kw.get("bot_id") == "marlow" and kw.get("daily") for kw in visited)
    assert avatar_pool.load_state("marlow").batch_date          # the nightly pass ran
    # the next pass: the daily run is stamped, the shelf is still under its low-water mark
    st = reactions.pool_status("marlow")
    assert not st["due_daily"] and st["needs_refill"]
    asyncio.run(main._reaction_pool_cycle())
    asyncio.run(main._avatar_pool_cycle())
    assert house.fake.requests == []
    assert _shelf("marlow") == 0 and _pairs("marlow") == []
    # a refill without the confirm states count and cost, and makes nothing
    r = house.owner.post("/api/reactions/pool/refill?bot_id=marlow")
    assert r.status_code == 409 and _code(r) == "paid_confirm_needed", r.text
    body = r.json()
    assert (body["source"], body["to_fill"], body["may_bill"]) == ("minimax", 4, True)
    assert body["estimate"]["unit"] == "usd"
    assert body["estimate"]["amount"] == pytest.approx(4 * image_spend.MINIMAX_USD["image-01"])
    r = house.owner.post("/api/avatar-pool/marlow/refill")
    assert r.status_code == 409 and r.json()["to_fill"] == 2, r.text
    # the old yes/no names no source and confirms nothing
    for confirm in ("true", "1", "openai"):
        r = house.owner.post(f"/api/reactions/pool/refill?bot_id=marlow&confirm_paid={confirm}")
        assert r.status_code == 409 and r.json()["source"] == "minimax", (confirm, r.text)
    r = house.owner.post("/api/avatar-pool/marlow/refill", json={"confirm_paid": True})
    assert r.status_code == 409, r.text
    assert reactions.pool_refill(bot_id="marlow", confirm_paid="openai") == 0
    assert house.fake.requests == []
    # confirmed: the shelf fills (body form of the confirm)
    r = house.owner.post("/api/reactions/pool/refill?bot_id=marlow", json={"confirm_paid": "minimax"})
    assert r.status_code == 200 and r.json()["started"] is True, r.text
    eventually(lambda: _shelf("marlow") == 4, timeout=10)
    assert _hosts(house.fake) == ["api.minimax.io"] * 4
    r = house.owner.post("/api/avatar-pool/marlow/refill?confirm_paid=minimax")
    assert r.status_code == 200, r.text
    eventually(lambda: len(_pairs("marlow")) == 2, timeout=10)
    assert len(house.fake.requests) == 6


def test_the_background_loop_only_replaces_what_was_used(house):
    for kind in ("reactions", "avatar"):
        assert _set_source(house.owner, "marlow", "minimax", kind).status_code == 200
    assert reactions.pool_refill(bot_id="marlow", confirm_paid="minimax") == 4
    assert avatar_pool.refill(bot_id="marlow", confirm_paid="minimax") == 2
    sent = len(house.fake.requests)
    # one reaction fired, one pair drawn by a new thread
    rid = next(r["id"] for r in reactions.list_for(bot_id="marlow") if r.get("category") == "calm")
    assert reactions.pool_consume(rid, bot_id="marlow")
    assert avatar_pool.draw_snapshot_for_thread(config.get_bot("marlow"))[1] is True
    assert avatar_pool.load_state("marlow").drawn == 1
    for bid in ("marlow",):
        reactions._pool_update(bid, batch_date="", daily_date="")
        avatar_pool.update_state(bid, batch_date="")


    asyncio.run(main._reaction_pool_cycle())
    asyncio.run(main._avatar_pool_cycle())
    assert len(house.fake.requests) == sent + 2           # one picture back, one pair back
    assert _shelf("marlow") == 4 and len(_pairs("marlow")) == 2
    # the same night again: nothing more
    asyncio.run(main._reaction_pool_cycle())
    asyncio.run(main._avatar_pool_cycle())
    assert len(house.fake.requests) == sent + 2


# --------------------------------------------------------------------------- #
# Threat 5: the Civitai fence; the provider's fixed host; no key anywhere
# --------------------------------------------------------------------------- #


def test_civitai_is_refused_as_a_pool_source(house, monkeypatch):
    monkeypatch.setenv("CIVITAI_API_KEY", "cv-pooltest-fake")     # scrub-ok
    assert "civitai" not in pool_pictures.SOURCES
    with pytest.raises(ValueError):
        pool_pictures.check_source("civitai")
    for kind in ("reactions", "avatar"):
        r = _set_source(house.owner, "marlow", "civitai", kind)
        assert r.status_code == 400, r.text
    r = house.owner.post("/api/reactions/generate", json={"prompt": "a fox", "source": "civitai"})
    assert r.status_code == 400, r.text
    with pytest.raises(pool_pictures.PoolPictureError):
        pool_pictures.make("civitai", "a fox", "1:1", payer=pool_pictures.payer_for("marlow"))
    ids = [s["id"] for s in house.owner.get("/api/pool-pictures/sources?bot_id=marlow").json()["sources"]]
    assert "civitai" not in ids
    # a hand-edited file naming Civitai reads as "follow the household"
    p = config.DATA_DIR / "reaction-pool-marlow.yaml"
    doc = yaml.safe_load(p.read_text())
    doc["config"]["source"] = "civitai"
    p.write_text(yaml.safe_dump(doc))
    reactions._pool_cache.clear()
    assert reactions.pool_load("marlow").config.source == ""
    assert house.fake.requests == []


@pytest.mark.parametrize("source,host", [("minimax", "api.minimax.io"), ("openai", "api.openai.com"),
                                         ("xai", "api.x.ai")])
def test_the_provider_is_called_at_its_fixed_host_only(house, source, host):
    key = {"minimax": FAKE_KEY, "openai": FAKE_OPENAI, "xai": FAKE_XAI}[source]
    blob = pool_pictures.make(source, "a calm red fox", "1:1", payer=pool_pictures.payer_for("marlow"))
    assert blob.startswith(b"\x89PNG")
    assert _hosts(house.fake) == [host]
    req = house.fake.requests[0]
    assert req.url.scheme == "https"
    assert req.headers["authorization"] == f"Bearer {key}"
    assert key.encode() not in req.content
    # the payer's spend ledger counted it
    lines = {ln["unit"]: ln["used"] for ln in image_spend.usage_for(house.oid)["lines"]}
    assert lines[pool_pictures.unit_of(source)] > 0


def test_no_response_or_stored_pool_state_holds_a_key(house):
    for kind in ("reactions", "avatar"):
        assert _set_source(house.owner, "marlow", "minimax", kind).status_code == 200
    reactions.pool_refill(bot_id="marlow", confirm_paid="minimax")
    avatar_pool.refill(bot_id="marlow", confirm_paid="minimax")
    texts = [house.owner.get(p).text for p in (
        "/api/pool-pictures/sources?bot_id=marlow", "/api/reactions/pool?bot_id=marlow",
        "/api/avatar-pool", "/api/reactions/prompts?bot_id=marlow", "/api/reactions")]
    texts.append(house.owner.post("/api/pool-pictures/preview",
                                  json={"kind": "avatar", "bot_id": "marlow"}).text)
    texts.append(house.owner.post("/api/reactions/pool/refill?bot_id=marlow&replace=true").text)
    for t in texts:
        for k in (FAKE_KEY, FAKE_OPENAI, FAKE_XAI):
            assert k not in t
    for p in pathlib.Path(config.DATA_DIR).rglob("*"):
        if p.is_file():
            data = p.read_bytes()
            for k in (FAKE_KEY, FAKE_OPENAI, FAKE_XAI):
                assert k.encode() not in data, p


# --------------------------------------------------------------------------- #
# The picture tool: today's command line, byte for byte
# --------------------------------------------------------------------------- #


class _Proc:
    returncode = 0
    stderr = ""

    def __init__(self, stdout: str) -> None:
        self.stdout = stdout


@pytest.fixture
def tool(house, monkeypatch, tmp_path):
    calls: list[list[str]] = []
    cli = tmp_path / "picturetool"
    cli.write_text("#!/bin/sh\nexit 0\n")
    cli.chmod(0o755)
    monkeypatch.setattr(reactions, "_IMAGE_CLI", cli)
    monkeypatch.setattr(avatar_pool, "_IMAGE_CLI", cli)
    monkeypatch.setattr(pool_guard, "free_vram_before_mint", lambda: {"ok": True, "reason": ""})

    def fake_run(argv, **kw):
        calls.append(list(argv))
        out = pathlib.Path(argv[argv.index("--output") + 1])
        out.mkdir(parents=True, exist_ok=True)
        made = out / f"made{len(calls)}.png"
        made.write_bytes(_png())
        return _Proc(json.dumps({"status": "ok", "files": [str(made)]}))

    monkeypatch.setattr(pool_pictures, "_call", fake_run)
    return SimpleNamespace(calls=calls, cli=str(cli), owner=house.owner)


def test_the_tool_argv_is_byte_identical_for_reaction_pools(tool):
    reactions.bank_save({"base": "a red fox", "suffix": "flat colours", "ratio": "3:4",
                         "style": "ink", "workflow": "wf-a", "categories": MOODS}, bot_id="marlow")
    cfg = reactions.pool_load("marlow").config
    assert reactions.resolve_bot_id("marlow") == "marlow"
    assert reactions._pool_generate_one(cfg, "calm", bot_id="marlow") is not None
    out = str(config.REACTIONS_DIR / ".generate")
    assert tool.calls == [[tool.cli, "--count", "1", "--priority", "3", "--ratio", "3:4",
                           "--output", out, "--style", "ink", "--workflow", "wf-a",
                           "--", "a red fox, a calm red fox, flat colours"]]
    # the pool's own style/workflow win over the bank's, exactly as before
    reactions.pool_update_config({"style": "sketch", "workflow": "wf-b"}, "marlow")
    cfg = reactions.pool_load("marlow").config
    reactions._pool_generate_one(cfg, "glad", bot_id="marlow")
    assert tool.calls[1][9:13] == ["--style", "sketch", "--workflow", "wf-b"]
    # the one-off Generate into the shared pack: a person pressed it, so band 1; 1:1, as before
    reactions.generate("a waving fox", style="ink", workflow="wf-a")
    assert tool.calls[2] == [tool.cli, "--count", "1", "--priority", "1", "--ratio", "1:1", "--output", out,
                             "--style", "ink", "--workflow", "wf-a", "--", "a waving fox"]
    assert tool.calls and all(c[0] == tool.cli for c in tool.calls)


def test_the_tool_argv_is_byte_identical_for_avatar_pairs(tool):
    avatar_pool.bank_save({**AVATAR_BANK, "style": "ink", "workflow": "wf-a", "crop_size": 768,
                           "face_percent": 0.5, "face_y_percent": 0.4,
                           "background": "plain grey background"}, "marlow")
    assert avatar_pool.generate_pair("marlow") is not None
    out = str(avatar_pool._generate_dir())
    full = str(pathlib.Path(out) / "made1.png")
    assert tool.calls == [
        [tool.cli, "--count", "1", "--priority", "3", "--ratio", "3:4", "--output", out,
         "--workflow", "wf-a", "--negative", "blurry",
         "--", "a red fox character, a quiet portrait, plain grey background"],
        [tool.cli, "--crop-face", full, "--output", out, "--crop-size", "768",
         "--face-percent", "50", "--face-y-percent", "40"],
    ]
    # the tool keeps the detector's crop: two different files became the halves
    pair = _pairs("marlow")[0]
    assert pair.face.read_bytes() == pair.full.read_bytes()        # same fake PNG bytes ...
    assert len(tool.calls) == 2                                    # ... but two tool calls


def test_the_vram_guard_runs_on_the_tool_branch_only(tool, monkeypatch):
    seen = []
    monkeypatch.setattr(pool_guard, "free_vram_before_mint",
                        lambda: seen.append(1) or {"ok": True, "reason": ""})
    assert reactions.pool_refill(bot_id="marlow", limit=1) == 1
    assert seen == [1]
    assert _set_source(tool.owner, "marlow", "minimax").status_code == 200
    assert reactions.pool_refill(bot_id="marlow", limit=1, confirm_paid="minimax") == 1
    assert seen == [1]                                             # no guard for a service


# --------------------------------------------------------------------------- #
# Files, pairs, previews and the test picture
# --------------------------------------------------------------------------- #


def test_an_old_pool_file_without_source_loads(house):
    (config.DATA_DIR / "reaction-pool-marlow.yaml").write_text(yaml.safe_dump({
        "version": 2, "config": {"per_mood": 7, "min_per_mood": 3, "style": "ink"},
        "batch_date": "2026-11-01"}))
    (config.DATA_DIR / "avatar-pool-marlow.yaml").write_text(yaml.safe_dump({
        "version": 1, "config": {"target": 9, "min_ready": 2}, "batch_date": "2026-11-01"}))
    reactions._pool_cache.clear()
    avatar_pool._state_cache.clear()
    st = reactions.pool_load("marlow")
    assert (st.config.source, st.config.per_mood, st.config.style, st.batch_date) == \
        ("", 7, "ink", "2026-11-01")
    ast = avatar_pool.load_state("marlow")
    assert (ast.config.source, ast.config.target, ast.drawn, ast.owed) == ("", 9, 0, 0)
    pool = house.owner.get("/api/reactions/pool?bot_id=marlow").json()["pool"]
    assert pool["source"] == "" and pool["resolved_source"] == "" and pool["available"] is False
    a = house.owner.get("/api/avatar-pool").json()["pools"]["marlow"]
    assert a["source"] == "" and a["resolved_source"] == ""
    # a save keeps the old shape readable and adds the field
    reactions.pool_update_config({"source": "tool"}, "marlow")
    assert yaml.safe_load((config.DATA_DIR / "reaction-pool-marlow.yaml").read_text())["config"]["source"] == "tool"


def test_an_avatar_pair_from_a_service_is_one_square_portrait_for_both_halves(house):
    assert _set_source(house.owner, "marlow", "minimax", "avatar").status_code == 200
    assert avatar_pool.refill(bot_id="marlow", confirm_paid="minimax", limit=1) == 1
    pair = _pairs("marlow")[0]
    assert pair.face.read_bytes() == pair.full.read_bytes() == _png()
    body = json.loads(house.fake.requests[0].content)
    assert body["aspect_ratio"] == "1:1"                       # the bank's 3:4 is not used
    assert avatar_pool.load_state("marlow").last_error == ""


def test_preview_composes_like_the_generator_and_sends_nothing(house):
    assert _set_source(house.owner, "marlow", "minimax").status_code == 200
    bank = {"base": "a red fox", "suffix": "flat colours", "categories": MOODS}
    r = house.owner.post("/api/pool-pictures/preview",
                         json={"kind": "reactions", "bot_id": "marlow", "bank": bank,
                               "config": {"per_mood": 3}})
    assert r.status_code == 200, r.text
    pv = r.json()
    assert pv["samples"] == [{"label": "Calm", "prompt": "a red fox, a calm red fox, flat colours"},
                             {"label": "Glad", "prompt": "a red fox, a glad red fox, flat colours"}]
    assert (pv["to_fill"], pv["source"], pv["allowed"]) == (6, "minimax", True)
    assert pv["per_day"] == 0                                  # a paid source adds nothing fresh
    assert pv["may_bill"] is True
    assert pv["estimate"]["amount"] == pytest.approx(6 * image_spend.MINIMAX_USD["image-01"])
    # nothing was saved and nothing left the computer
    assert reactions.pool_load("marlow").config.per_mood == 2
    assert reactions.bank_load("marlow")["base"] == ""
    assert house.fake.requests == []
    pv = house.owner.post("/api/pool-pictures/preview",
                          json={"kind": "avatar", "bot_id": "marlow"}).json()
    assert pv["samples"][0]["prompt"].startswith("a red fox character, a quiet portrait")
    assert pv["source"] == "" and pv["allowed"] is False and pv["estimate"] is None
    src = house.owner.get("/api/pool-pictures/sources?bot_id=marlow").json()
    assert src["household"] == "auto" and src["resolved"] == "" and src["payer_name"] == "Olive"
    row = {s["id"]: s for s in src["sources"]}
    assert row["minimax"] == {"id": "minimax", "label": "MiniMax", "counted": True,
                              "may_bill": True, "unit": "usd", "ready": True, "reason": ""}
    assert row["tool"]["ready"] is False and row["custom"]["ready"] is False


TEST_BODY = {"kind": "reactions", "bot_id": "marlow"}


def _used(profile_id: str) -> float:
    return sum(float(ln["used"] or 0) for ln in image_spend.usage_for(profile_id)["lines"]
               if ln["unit"] == "usd")


def test_the_test_picture_is_returned_and_never_stored(house, monkeypatch):
    assert _set_source(house.owner, "marlow", "minimax").status_code == 200
    r = house.owner.post("/api/pool-pictures/test", json=TEST_BODY)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "image/png" and r.content == _png()
    assert _shelf("marlow") == 0 and len(house.fake.requests) == 1
    # at most one every few seconds per caller ...
    r = house.owner.post("/api/pool-pictures/test", json=TEST_BODY)
    assert r.status_code == 429 and _code(r) == "pool_test_busy", r.text
    # ... and one at a time
    monkeypatch.setattr(pool_pictures_api, "TEST_COOLDOWN_S", 0.0)
    monkeypatch.setattr(pool_pictures_api, "_caller_key", lambda request: "olive")
    pool_pictures_api._TESTS.add("olive")
    r = house.owner.post("/api/pool-pictures/test", json=TEST_BODY)
    assert r.status_code == 429 and _code(r) == "pool_test_busy", r.text
    assert len(house.fake.requests) == 1


def test_the_person_who_presses_pays(house, monkeypatch):
    """marlow is a household bot (the Owner pays its refills), but a test picture or a one-off
    Generate pressed by Ann is charged to Ann and checked against Ann's own daily limit."""
    monkeypatch.setattr(pool_pictures_api, "TEST_COOLDOWN_S", 0.0)
    assert _set_source(house.owner, "marlow", "minimax").status_code == 200
    one = image_spend.MINIMAX_USD["image-01"]
    settings_store.set_many({"connections.image_spend.profile_usd_per_day": one * 1.5})
    assert house.ann.post("/api/pool-pictures/test", json=TEST_BODY).status_code == 200
    assert _used(house.ann_id) == pytest.approx(one) and _used(house.oid) == 0
    # Ann's own limit is reached: refused before any request, though the Owner has room
    r = house.ann.post("/api/pool-pictures/test", json=TEST_BODY)
    assert r.status_code == 429 and _code(r) == "pool_spend_limit", r.text
    r = house.ann.post("/api/reactions/generate", json={"prompt": "a waving fox", "source": "minimax"})
    assert r.status_code == 429, r.text
    assert len(house.fake.requests) == 1
    settings_store.set_many({"connections.image_spend.profile_usd_per_day": 0})
    # the Owner's Generate is the Owner's
    r = house.owner.post("/api/reactions/generate", json={"prompt": "a waving fox", "source": "minimax"})
    assert r.status_code == 200, r.text
    assert _used(house.oid) == pytest.approx(one) and _used(house.ann_id) == pytest.approx(one)
    # a refill still charges the bot's payer (the Owner), not the person who pressed
    assert house.ann.post("/api/reactions/pool/refill?bot_id=marlow&confirm_paid=minimax").status_code == 200
    eventually(lambda: _shelf("marlow") >= 1, timeout=10)
    assert _used(house.ann_id) == pytest.approx(one)


def test_avatar_routes_check_the_bots_visibility(house):
    """juniper is the Owner's own character: another Admin gets 404 on its set, as on its
    reaction pool."""
    assert "juniper" not in house.ann.get("/api/avatar-pool").json()["pools"]
    assert "marlow" in house.ann.get("/api/avatar-pool").json()["pools"]
    assert "juniper" in house.owner.get("/api/avatar-pool").json()["pools"]
    for method, path, body in [
            ("put", "/api/avatar-pool/juniper", {"values": {"target": 1}}),
            ("get", "/api/avatar-pool/juniper/prompts", None),
            ("put", "/api/avatar-pool/juniper/prompts", {"prompts": AVATAR_BANK}),
            ("post", "/api/avatar-pool/juniper/refill", None),
            ("get", "/api/reactions/pool?bot_id=juniper", None),
            ("get", "/api/pool-pictures/sources?bot_id=juniper", None),
            ("post", "/api/pool-pictures/preview", {"kind": "avatar", "bot_id": "juniper"})]:
        r = _call(house.ann, method, path, body)
        assert r.status_code == 404, (path, r.status_code, r.text)
    assert avatar_pool.load_state("juniper").config.target == 2
    assert house.owner.put("/api/avatar-pool/juniper", json={"values": {"target": 1}}).status_code == 200


def test_prompts_carry_the_seed_bank_as_defaults(house):
    d = house.owner.get("/api/reactions/prompts?bot_id=marlow").json()["defaults"]
    assert d["suffix"] == reactions.DEFAULT_BANK["suffix"]
    assert list(d["categories"]) == [c for c, _, _ in reactions._SEED_CATEGORIES]


def test_choosing_a_household_source_needs_the_same_access_as_a_set(house):
    """The household setting chooses for every set that follows it: every value other than
    "auto" and the tool needs the caller to pass the check a single set applies (picture-service
    access for a service or a custom host, image-server access for the server). A barred Admin
    gets 403 and the value is unchanged; "auto", the tool and a reset stay open; the Owner may."""
    key = pool_pictures.HOUSEHOLD_KEY
    settings_store.set_many({"connections.image_access.standard_admin": False})
    for barred in ("minimax", "custom", "server"):
        r = house.ann.patch("/api/settings", json={"set": {key: barred}})
        assert r.status_code == 403 and _code(r) == "pool_source_refused", (barred, r.text)
        assert pool_pictures.household_source() == "auto"
    for free in ("tool", "auto"):
        r = house.ann.patch("/api/settings", json={"set": {key: free}})
        assert r.status_code == 200, (free, r.text)
    assert house.ann.patch("/api/settings", json={"reset": [key]}).status_code == 200
    for sid in ("server", "custom"):
        assert house.owner.patch("/api/settings", json={"set": {key: sid}}).status_code == 200
    r = house.owner.patch("/api/settings", json={"set": {key: "minimax"}})
    assert r.status_code == 200, r.text
    assert pool_pictures.household_source() == "minimax"
    assert house.fake.requests == []


# --------------------------------------------------------------------------- #
# M1: a debt kept under one source is never paid by another
# --------------------------------------------------------------------------- #


def _today() -> str:
    import time
    return time.strftime("%Y-%m-%d")


def test_a_free_sources_unfinished_quota_is_not_paid_by_a_billed_service(house):
    """The reviewer's case: the tool owed a whole empty shelf (the rig was down); the household
    switches to a billed service; the nightly run must send nothing."""
    reactions._pool_update("marlow", ledger="tool", daily_date=_today(),
                           daily_owed={"calm": 2, "glad": 2}, fired={"calm": 3})
    assert house.owner.patch("/api/settings", json={
        "set": {pool_pictures.HOUSEHOLD_KEY: "minimax"}}).status_code == 200
    assert reactions.pool_source("marlow") == "minimax"
    st = reactions.pool_status("marlow")
    assert st["due_daily"] and st["daily_owed"] == {} and st["fired_since_daily"] == {}
    asyncio.run(main._reaction_pool_cycle())
    assert house.fake.requests == [] and _shelf("marlow") == 0
    st = reactions.pool_load("marlow")
    assert (st.ledger, st.daily_owed, st.fired) == ("minimax", {}, {})
    # and back: what was kept under the billed service is not the tool's either
    reactions._pool_update("marlow", fired={"calm": 1})
    assert reactions._align_ledger("marlow", "tool").fired == {}


def test_an_old_pool_file_without_a_ledger_owes_nothing_to_a_billed_service(house):
    p = config.DATA_DIR / "reaction-pool-marlow.yaml"
    doc = yaml.safe_load(p.read_text())
    doc.update({"daily_date": _today(), "daily_owed": {"calm": 2, "glad": 2},
                "fired": {"calm": 2}})
    doc["config"]["source"] = "minimax"
    doc.pop("ledger", None)
    p.write_text(yaml.safe_dump(doc))
    reactions._pool_cache.clear()
    assert reactions.pool_load("marlow").ledger == ""
    asyncio.run(main._reaction_pool_cycle())
    assert house.fake.requests == []


def test_a_billed_service_replaces_what_was_fired_under_it_one_for_one(house):
    assert _set_source(house.owner, "marlow", "minimax").status_code == 200
    assert reactions.pool_refill(bot_id="marlow", confirm_paid="minimax") == 4
    sent = len(house.fake.requests)
    rid = next(r["id"] for r in reactions.list_for(bot_id="marlow") if r.get("category") == "glad")
    assert reactions.pool_consume(rid, bot_id="marlow")
    assert reactions.pool_load("marlow").fired == {"glad": 1}
    reactions._pool_update("marlow", batch_date="", daily_date="2000-01-01")
    asyncio.run(main._reaction_pool_cycle())
    assert len(house.fake.requests) == sent + 1 and _shelf("marlow") == 4


def test_draws_counted_under_the_tool_are_not_paid_by_a_billed_service(house):
    """Avatar: pairs drawn while the tool was the source are the tool's to replace; after the
    switch to a billed service the nightly run makes nothing; then pairs drawn under that
    service are replaced one for one."""
    avatar_pool.update_config({"target": 4, "max_per_cycle": 4}, "marlow")
    assert _set_source(house.owner, "marlow", "minimax", "avatar").status_code == 200
    assert avatar_pool.refill(bot_id="marlow", confirm_paid="minimax") == 4
    sent = len(house.fake.requests)
    assert _set_source(house.owner, "marlow", "tool", "avatar").status_code == 200
    for _ in range(3):
        assert avatar_pool.draw_snapshot_for_thread(config.get_bot("marlow"))[1] is True
    # the old shape: a count with no ledger, or a ledger of the tool
    avatar_pool.update_state("marlow", drawn=3, ledger="tool", batch_date="")
    assert _set_source(house.owner, "marlow", "minimax", "avatar").status_code == 200
    assert avatar_pool.status("marlow")["drawn_since_daily"] == 0
    asyncio.run(main._avatar_pool_cycle())
    assert len(house.fake.requests) == sent and len(_pairs("marlow")) == 1
    # one pair drawn under the billed service: the next night makes exactly one
    assert avatar_pool.draw_snapshot_for_thread(config.get_bot("marlow"))[1] is True
    assert avatar_pool.load_state("marlow").drawn == 1
    avatar_pool.update_state("marlow", batch_date="", owed_date="2000-01-01")
    asyncio.run(main._avatar_pool_cycle())
    assert len(house.fake.requests) == sent + 1


def test_an_old_avatar_file_without_a_ledger_owes_nothing(house):
    assert _set_source(house.owner, "marlow", "minimax", "avatar").status_code == 200
    p = config.DATA_DIR / "avatar-pool-marlow.yaml"
    doc = yaml.safe_load(p.read_text())
    doc.update({"drawn": 5, "owed": 2, "owed_date": _today(), "batch_date": ""})
    doc.pop("ledger", None)
    p.write_text(yaml.safe_dump(doc))
    avatar_pool._state_cache.clear()
    asyncio.run(main._avatar_pool_cycle())
    assert house.fake.requests == [] and _pairs("marlow") == []


# --------------------------------------------------------------------------- #
# MINOR 1: the confirm names its source; a round keeps one source
# --------------------------------------------------------------------------- #


def test_a_confirm_for_one_service_does_not_fill_with_another(house):
    for kind in ("reactions", "avatar"):
        assert _set_source(house.owner, "marlow", "minimax", kind).status_code == 200
    r = house.owner.post("/api/reactions/pool/refill?bot_id=marlow")
    assert r.status_code == 409 and r.json()["source"] == "minimax"
    # the pool moves to OpenAI before the confirmed call arrives
    for kind in ("reactions", "avatar"):
        assert _set_source(house.owner, "marlow", "openai", kind).status_code == 200
    r = house.owner.post("/api/reactions/pool/refill?bot_id=marlow&confirm_paid=minimax")
    assert r.status_code == 409 and r.json()["source"] == "openai", r.text
    r = house.owner.post("/api/avatar-pool/marlow/refill", json={"confirm_paid": "minimax"})
    assert r.status_code == 409 and r.json()["source"] == "openai", r.text
    # ... or after the route accepted it, before the round took the lock
    assert reactions.pool_refill(bot_id="marlow", confirm_paid="minimax") == 0
    assert avatar_pool.refill(bot_id="marlow", confirm_paid="minimax") == 0
    assert reactions.pool_replace_batch("marlow", confirm_paid="minimax") == 0
    assert house.fake.requests == []


def test_a_round_stops_when_the_source_changes_mid_round(house, monkeypatch):
    for kind in ("reactions", "avatar"):
        assert _set_source(house.owner, "marlow", "minimax", kind).status_code == 200
    real = house.fake._handler

    def switch_after_first(request):
        if len(house.fake.requests) == 1:
            reactions.pool_update_config({"source": "openai"}, "marlow")
            avatar_pool.update_config({"source": "openai"}, "marlow")
        return real(request)

    house.fake._handler = switch_after_first
    assert reactions.pool_refill(bot_id="marlow", confirm_paid="minimax") == 1
    assert _hosts(house.fake) == ["api.minimax.io"]
    house.fake.requests.clear()
    avatar_pool.update_config({"source": "minimax"}, "marlow")
    assert avatar_pool.refill(bot_id="marlow", confirm_paid="minimax") == 1
    assert _hosts(house.fake) == ["api.minimax.io"]


# --------------------------------------------------------------------------- #
# MINOR 3: the test picture and the pool lock
# --------------------------------------------------------------------------- #


class _Busy:
    def locked(self) -> bool:
        return True


def test_a_tool_test_picture_waits_for_no_refill_and_never_feeds_the_back_off(tool, monkeypatch):
    monkeypatch.setattr(pool_pictures_api, "TEST_COOLDOWN_S", 0.0)
    real_lock = main._pool_lock
    monkeypatch.setattr(main, "_pool_lock", _Busy())
    r = tool.owner.post("/api/pool-pictures/test", json=TEST_BODY)
    assert r.status_code == 429 and _code(r) == "pool_test_busy", r.text
    assert tool.calls == []
    monkeypatch.setattr(main, "_pool_lock", real_lock)
    r = tool.owner.post("/api/pool-pictures/test", json=TEST_BODY)
    assert r.status_code == 200 and len(tool.calls) == 1, r.text
    assert _shelf("marlow") == 0
    # a failing test picture is not a refill failure
    before = pool_guard.consecutive_failures()
    stats = pool_guard.refill_failure_stats()["total"] if "total" in pool_guard.refill_failure_stats() else None
    monkeypatch.setattr(pool_pictures, "_call",
                        lambda argv, **kw: _Proc(json.dumps({"status": "error", "message": "busy"})))
    r = tool.owner.post("/api/pool-pictures/test", json=TEST_BODY)
    assert r.status_code == 502, r.text
    assert pool_guard.consecutive_failures() == before
    if stats is not None:
        assert pool_guard.refill_failure_stats()["total"] == stats


def test_the_test_button_asks_at_the_interactive_band(tool):
    """Somebody pressed Test and is watching it; a refill (3) is what nobody waits for."""
    r = tool.owner.post("/api/pool-pictures/test", json=TEST_BODY)
    assert r.status_code == 200, r.text
    argv = tool.calls[-1]
    assert argv[argv.index("--priority") + 1] == "1"


@pytest.mark.parametrize("asked, band", [({}, 3), ({"priority": 1}, 1)])
def test_the_image_server_source_gets_the_same_band(house, monkeypatch, asked, band):
    seen = []

    async def render(spec):
        seen.append(spec.priority)
        return _png()

    monkeypatch.setattr(pool_pictures, "payer_allowed", lambda source, payer: (True, ""))
    monkeypatch.setattr(pool_pictures, "ready", lambda source: (True, ""))
    monkeypatch.setattr(pool_pictures, "_server_render", render)
    pool_pictures.make(pool_pictures.SERVER, "a fox", "1:1", payer=None, **asked)
    assert seen == [band]


def test_a_stopping_server_ends_the_running_picture_and_starts_no_other(tmp_path):
    """Python waits for the pools' worker threads: a round that went on held the restart for 45 seconds."""
    cli, log = tmp_path / "tool", tmp_path / "started"
    cli.write_text(f'#!/bin/sh\necho x >> "{log}"\nexec sleep 30\n')
    cli.chmod(0o755)
    told = []

    def round_():
        for _ in range(3):
            try:
                pool_pictures.run_tool([str(cli)], tmp_path, tally=True)
            except pool_pictures.PoolPictureError as e:
                told.append(e.message)

    before = pool_guard.consecutive_failures()
    worker = threading.Thread(target=round_)
    worker.start()
    try:
        for _ in range(200):
            if log.exists():
                break
            time.sleep(0.02)
        t = time.monotonic()
        pool_pictures.stop_tools()
        worker.join(10)
        assert not worker.is_alive() and time.monotonic() - t < 5
    finally:
        pool_pictures.start_tools()
    assert log.read_text().count("x") == 1 and told == ["DisPatch is stopping"] * 3
    assert pool_guard.consecutive_failures() == before       # a stop is no fault of the rig
