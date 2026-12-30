"""Looking at a picture and drawing parts from it: who may press, what is sent, what it costs.

Everything goes through ``image_providers.transport``, a stub; nothing here touches a network.
"""
from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import os
import re
import time
from pathlib import Path

import httpx
import pytest
from PIL import Image
from rig_samples import data_url
from test_characters_manage import _copy, hh

from app import (
    accounts,
    auth,
    backups,
    bot_rigs_api,
    config,
    image_providers,
    image_spend,
    profiles_service,
    settings_store,
)

__all__ = ["hh"]

KEY = "fake-plan-key-000"  # scrub-ok: obviously fake
PROMPT = "Draw a sheet of six mouths for the character in picture 1."
KIT_MAKER = Path(__file__).parents[2] / "frontend" / "static" / "ui-theme" / "parts" / "ui-maker.js"


def _noise_png() -> bytes:
    buf = io.BytesIO()
    Image.frombytes("RGB", (96, 96), os.urandom(96 * 96 * 3)).save(buf, "PNG")
    return buf.getvalue()


DRAWN = _noise_png()


class Stub:
    """The service: records each request and answers as told."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.status, self.body = 200, None
        self.hang = False
        self.raises: Exception | None = None

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.hang:
            await asyncio.sleep(600)
        if self.raises:
            raise self.raises
        body = self.body
        if body is None:
            body = ({"choices": [{"message": {"content": '{"template": "flat-front-face"}'}}]}
                    if request.url.path.endswith("/chat/completions")
                    else {"data": [{"b64_json": base64.b64encode(DRAWN).decode()}]})
        return httpx.Response(self.status, json=body)

    def sent(self) -> dict:
        return json.loads(self.requests[-1].content)


@pytest.fixture
def stub(monkeypatch):
    s = Stub()
    monkeypatch.setattr(image_providers, "transport", httpx.MockTransport(s))
    monkeypatch.setenv("MINIMAX_API_KEY", KEY)
    bot_rigs_api._SLOTS.clear()
    bot_rigs_api._LOOKING.clear()
    image_providers.backend._runs.clear()
    image_spend.reset_for_tests()
    yield s
    bot_rigs_api._SLOTS.clear()
    image_providers.backend._runs.clear()


@pytest.fixture
def svc(hh, stub):
    """Confirmed by the Owner, pictures allowed for Admins, Users and Basic profiles."""
    r = settings_store.set_many({f"connections.image_access.standard_{role}": True
                                 for role in ("admin", "user", "basic")})
    assert r.ok
    assert hh.Olive.put("/api/llm/image/plan-key").json() == {"confirmed": True}
    hh.stub = stub
    hh.maxbot = profiles_service.create_personal(hh.ids["Max"], {"name": "Maxs"}).id
    return hh


def _edit(c, bot, **kw):
    return c.post(f"/api/bots/{bot}/rig/edit",
                  json={"pictures": [data_url()], "prompt": PROMPT, "aspect": "3:2", **kw})


def _look(c, bot, **kw):
    return c.post(f"/api/bots/{bot}/rig/look", json={"picture": data_url("jpeg"), "prompt": PROMPT, **kw})


def _wait(c, bot, job):
    for _ in range(200):
        r = c.get(f"/api/bots/{bot}/rig/edit/{job}")
        if r.status_code != 200 or r.json()["state"] != "running":
            return r
        time.sleep(0.02)
    raise AssertionError("the drawing never finished")


def _used(hh, who="Max", kind="pictures") -> int:
    return accounts.usage_get(hh.ids[who], f"rig_{kind}")


def _dollars(hh, who="Max") -> float:
    return next(line["used"] for line in image_spend.usage_for(hh.ids[who])["lines"] if line["unit"] == "usd")


# --------------------------------------------------------------------------- #
# What is sent and what comes back
# --------------------------------------------------------------------------- #


def test_an_edit_is_one_request_with_the_fixed_size_and_its_picture_stays_until_dropped(svc):
    r = _edit(svc.Max, svc.maxbot)
    assert r.status_code == 202, r.text
    job = r.json()["job"]
    done = _wait(svc.Max, svc.maxbot, job).json()
    assert done == {"state": "done", "picture": "data:image/png;base64," + base64.b64encode(DRAWN).decode()}
    assert svc.Max.get(f"/api/bots/{svc.maxbot}/rig/edit/{job}").json() == done      # not used up by reading
    [sent] = svc.stub.requests
    assert str(sent.url) == "https://api.minimax.io/v1/images/edits"
    assert sent.headers["authorization"] == f"Bearer {KEY}"
    assert svc.stub.sent() == {
        "model": "MiniMax-H3-Image", "prompt": PROMPT, "images": [{"image_url": data_url()}], "n": 1,
        "aspect_ratio": "3:2", "area": "1K", "output_format": "png", "response_format": "b64_json"}
    assert _used(svc) == 1 and _dollars(svc) == pytest.approx(0.043)
    assert svc.Max.delete(f"/api/bots/{svc.maxbot}/rig/edit/{job}").json() == {"ok": True}
    assert svc.Max.get(f"/api/bots/{svc.maxbot}/rig/edit/{job}").status_code == 404


def test_the_page_cannot_choose_the_size_or_the_count(svc):
    for extra in ({"area": "2K"}, {"n": 4}, {"model": "x"}):
        assert _edit(svc.Max, svc.maxbot, **extra).status_code == 422
    assert not svc.stub.requests


def test_a_new_character_from_words_sends_no_picture(svc):
    r = _edit(svc.Max, svc.maxbot, pictures=[], aspect="1:1")
    assert r.status_code == 202, r.text
    assert _wait(svc.Max, svc.maxbot, r.json()["job"]).json()["state"] == "done"
    assert svc.stub.requests[-1].url.path == "/v1/images/generations"
    assert "images" not in svc.stub.sent() and _used(svc) == 1


def test_a_look_sends_the_newest_line_and_returns_text_only(svc):
    r = _look(svc.Max, svc.maxbot)
    assert r.json() == {"text": '{"template": "flat-front-face"}'}, r.text
    assert str(svc.stub.requests[-1].url) == "https://api.minimax.io/v1/chat/completions"
    sent = svc.stub.sent()
    assert sent["model"] == "MiniMax-M3.1-Flash" and sent["reasoning_split"] is True and "thinking" not in sent
    assert sent["messages"] == [{"role": "user", "content": [
        {"type": "text", "text": PROMPT}, {"type": "image_url", "image_url": {"url": data_url("jpeg")}}]}]
    assert _used(svc, kind="looks") == 1 and _dollars(svc) == pytest.approx(bot_rigs_api.LOOK_COST_USD)


def test_every_shape_the_maker_sends_is_accepted(svc):
    shapes = set(re.findall(r"aspect: '(\d+:\d+)'", KIT_MAKER.read_text(encoding="utf-8")))
    assert shapes and shapes <= set(bot_rigs_api.ASPECTS)
    for shape in sorted(shapes):
        r = _edit(svc.Max, svc.maxbot, aspect=shape)
        assert r.status_code == 202, (shape, r.text)
        _wait(svc.Max, svc.maxbot, r.json()["job"])
        assert svc.stub.sent()["aspect_ratio"] == shape


def test_bad_pictures_prompts_and_shapes_are_refused_before_anything_is_counted(svc):
    url = f"/api/bots/{svc.maxbot}/rig/edit"
    cases = [({"pictures": [data_url(), data_url()]}, "rig_picture"),
             ({"pictures": ["https://example.com/a.png"]}, "rig_picture"),
             ({"pictures": [data_url("gif")]}, "rig_picture"), ({"pictures": [data_url("png", (4097, 4))]}, "rig_picture"),
             ({"prompt": ""}, "rig_prompt"), ({"prompt": "a" * 6001}, "rig_prompt"), ({"aspect": "7:1"}, "rig_aspect")]
    for change, code in cases:
        r = svc.Max.post(url, json={"pictures": [data_url()], "prompt": PROMPT, "aspect": "1:1", **change})
        assert (r.status_code, r.json()["error"]["code"]) == (422, code), (change, r.text)
    assert _look(svc.Max, svc.maxbot, picture="x").json()["error"]["code"] == "rig_picture"
    big = svc.Max.post(url, content=b"{" + b" " * (8 * 1024 * 1024) + b"}",
                       headers={"Content-Type": "application/json"})
    assert big.status_code == 413
    assert not svc.stub.requests and _used(svc) == 0 and not bot_rigs_api._SLOTS


# --------------------------------------------------------------------------- #
# The subscription
# --------------------------------------------------------------------------- #


def test_nothing_is_sent_until_this_very_key_is_confirmed(hh, stub, monkeypatch):
    assert settings_store.set_many({"connections.image_access.standard_user": True}).ok
    bot = profiles_service.create_personal(hh.ids["Max"], {"name": "Maxs"}).id
    state = hh.Max.get(f"/api/bots/{bot}/rig/service").json()
    assert (state["available"], state["reason"], state["may_confirm"]) == (False, "confirm_plan", False)
    assert state["message"].startswith("An Owner or Admin")
    assert state["provider"] == "MiniMax" and state["price"] == 0.043 and state["left"] == {"pictures": 24, "looks": 60}
    for press in (_edit, _look):
        r = press(hh.Max, bot)
        assert (r.status_code, r.json()["error"]["code"]) == (409, "rig_confirm_plan"), r.text
    assert hh.Max.put("/api/llm/image/plan-key").status_code == 403          # not theirs to say
    assert hh.machine.put("/api/llm/image/plan-key").status_code in (401, 403)
    assert not (Path(config.DATA_DIR) / "image-plan.json").exists()

    auth.set_lock_target("default_profile", hh.ids["Lobby"])
    assert hh.Olive.put("/api/llm/image/plan-key").json() == {"confirmed": True}
    stored = Path(config.DATA_DIR) / "image-plan.json"
    assert KEY not in stored.read_text() and stored.stat().st_mode & 0o077 == 0
    assert "image-plan.json" not in backups._data_files(Path(config.DATA_DIR))  # a restore asks again
    assert hh.Max.get(f"/api/bots/{bot}/rig/service").json()["available"] is True

    monkeypatch.setenv("MINIMAX_API_KEY", KEY + "-another")
    assert hh.Max.get(f"/api/bots/{bot}/rig/service").json()["reason"] == "confirm_plan"
    assert _edit(hh.Max, bot).status_code == 409
    monkeypatch.setenv("MINIMAX_API_KEY", KEY)
    assert hh.Max.get(f"/api/bots/{bot}/rig/service").json()["available"] is True
    assert hh.Olive.delete("/api/llm/image/plan-key").json() == {"confirmed": False}
    assert _edit(hh.Max, bot).status_code == 409
    assert not stub.requests


@pytest.mark.parametrize("address", [
    "http://api.minimax.io/v1", "https://api.minimax.io:8443/v1", "https://api.minimax.io.example.com/v1",
    "https://example.com/v1", "https://user" + "@api.minimax.io/v1",
])
def test_the_plans_key_goes_only_to_minimax(svc, address):
    image_providers.save_config({"provider": "minimax", "base_url": address, "api_key": KEY})
    state = svc.Max.get(f"/api/bots/{svc.maxbot}/rig/service").json()
    assert (state["available"], state["reason"]) == (False, "no_service")
    assert _edit(svc.Max, svc.maxbot).json()["error"]["code"] == "rig_no_service"
    assert svc.Olive.put("/api/llm/image/plan-key").status_code == 409
    assert not svc.stub.requests


def test_the_china_host_and_no_key(svc, monkeypatch):
    assert image_providers.minimax_host_ok("https://api.minimaxi.com/v1")
    assert image_providers.minimax_host_ok("https://api.minimax.io:443/v1")
    monkeypatch.delenv("MINIMAX_API_KEY")
    assert svc.Max.get(f"/api/bots/{svc.maxbot}/rig/service").json()["reason"] == "no_service"


# --------------------------------------------------------------------------- #
# Refusals, limits and money
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("status,code,words", [
    (429, 2056, "usage window is spent"), (400, 2067, "paying beyond it is switched off"),
    (403, 2068, "doesn't include this model"), (402, None, "does not cover this"),
])
def test_a_plan_refusal_is_passed_on_once_and_costs_nothing(svc, status, code, words):
    svc.stub.status = status
    svc.stub.body = {"error": {"message": f"refused ({code})" if code else "payment required"}}
    r = _look(svc.Max, svc.maxbot)
    assert r.json()["error"]["code"] == "rig_service_failed" and words in r.json()["detail"], r.text
    job = _edit(svc.Max, svc.maxbot).json()["job"]
    state = _wait(svc.Max, svc.maxbot, job).json()
    assert state["state"] == "failed" and words in state["message"] and state["message"].endswith(".")
    assert len(svc.stub.requests) == 2                          # one each: no retry, no other model
    assert _used(svc) == 0 and _used(svc, kind="looks") == 0 and _dollars(svc) == 0


@pytest.mark.parametrize("fault", ["500", "timeout"])
def test_what_may_have_been_billed_stays_counted(svc, fault):
    if fault == "500":
        svc.stub.status, svc.stub.body = 500, {"error": {"message": "boom"}}
    else:
        svc.stub.raises = httpx.ReadTimeout("slow")
    assert _look(svc.Max, svc.maxbot).status_code == 502
    job = _edit(svc.Max, svc.maxbot).json()["job"]
    assert _wait(svc.Max, svc.maxbot, job).json()["state"] == "failed"
    assert len(svc.stub.requests) == 2
    assert _used(svc) == 1 and _used(svc, kind="looks") == 1 and _dollars(svc) == pytest.approx(0.045)


def test_each_person_has_a_daily_number_of_presses(svc, monkeypatch):
    monkeypatch.setattr(bot_rigs_api, "DAILY", {"pictures": 1, "looks": 1})
    _wait(svc.Max, svc.maxbot, _edit(svc.Max, svc.maxbot).json()["job"])
    r = _edit(svc.Max, svc.maxbot)
    assert (r.status_code, r.json()["error"]["code"]) == (429, "rig_limit")
    assert _look(svc.Max, svc.maxbot).status_code == 200 and _look(svc.Max, svc.maxbot).status_code == 429
    state = svc.Max.get(f"/api/bots/{svc.maxbot}/rig/service").json()
    assert (state["available"], state["reason"], state["left"]) == (False, "limit", {"pictures": 0, "looks": 0})
    assert _used(svc) == 1 and not bot_rigs_api._SLOTS and len(svc.stub.requests) == 2


def test_the_households_spending_limit_holds(svc):
    assert settings_store.set_many({"connections.image_spend.install_usd_per_day": 0.05}).ok
    _wait(svc.Max, svc.maxbot, _edit(svc.Max, svc.maxbot).json()["job"])
    r = _edit(svc.Max, svc.maxbot)
    assert (r.status_code, r.json()["error"]["code"]) == (429, "rig_spend_limit"), r.text
    assert "limit" in r.json()["detail"] and _used(svc) == 1 and not bot_rigs_api._SLOTS
    assert len(svc.stub.requests) == 1


def test_one_drawing_at_a_time_each_and_four_in_all(svc):
    svc.stub.hang = True
    job = _edit(svc.Max, svc.maxbot).json()["job"]
    r = _edit(svc.Max, svc.maxbot)
    assert (r.status_code, r.json()["error"]["code"]) == (429, "rig_busy"), r.text
    assert _used(svc) == 1
    for n in range(3):
        bot_rigs_api._SLOTS[f"other{n}"] = None
    assert _edit(svc.Olive, "tmpl").json()["error"]["code"] == "rig_busy"
    bot_rigs_api._SLOTS.pop("other0")
    olive = _edit(svc.Olive, "tmpl")
    assert olive.status_code == 202
    svc.Olive.delete(f"/api/bots/tmpl/rig/edit/{olive.json()['job']}")
    # Stop frees the slot; what was already sent stays counted
    assert svc.Max.delete(f"/api/bots/{svc.maxbot}/rig/edit/{job}").json() == {"ok": True}
    svc.stub.hang = False
    for n in (1, 2):
        bot_rigs_api._SLOTS.pop(f"other{n}")
    again = _edit(svc.Max, svc.maxbot)
    assert again.status_code == 202, again.text
    assert _used(svc) == 2 and _dollars(svc) == pytest.approx(0.086)


def test_a_finished_drawing_no_longer_holds_the_slot(svc):
    first = _edit(svc.Max, svc.maxbot).json()["job"]
    _wait(svc.Max, svc.maxbot, first)
    assert _edit(svc.Max, svc.maxbot).status_code == 202
    assert svc.Max.get(f"/api/bots/{svc.maxbot}/rig/edit/{first}").json()["state"] == "done"


def test_a_drawing_stopped_before_it_left_is_given_back(svc):
    given: list[int] = []

    async def go():
        res = image_providers.resolve({"provider": "minimax", "api_key": KEY})
        job = await image_providers.backend.enqueue_edit(
            res, [data_url()], PROMPT, "1:1", owner=svc.ids["Max"], bot_id=svc.maxbot,
            cost=image_spend.Cost("usd", 0.043), give_back=lambda: given.append(1))
        run = image_providers.backend.edit_run(job)
        run.task.cancel()
        await asyncio.sleep(0.01)
        return run

    run = asyncio.run(go())
    assert run.finished and run.error == "cancelled" and given == [1]
    assert not svc.stub.requests and _dollars(svc) == 0


def test_an_old_result_is_forgotten(svc):
    job = _edit(svc.Max, svc.maxbot).json()["job"]
    _wait(svc.Max, svc.maxbot, job)
    image_providers.backend._runs[job].finished -= image_providers.RESULT_TTL_S + 1
    r = svc.Max.get(f"/api/bots/{svc.maxbot}/rig/edit/{job}")
    assert (r.status_code, r.json()["error"]["code"]) == (404, "rig_job_not_found")


def test_a_job_is_its_starters_and_its_bots(svc):
    job = _edit(svc.Eve, "tmpl").json()["job"]
    _wait(svc.Eve, "tmpl", job)
    for c, bot in ((svc.Olive, "tmpl"), (svc.Eve, "tmplb")):
        assert c.get(f"/api/bots/{bot}/rig/edit/{job}").status_code == 404
        assert c.delete(f"/api/bots/{bot}/rig/edit/{job}").status_code == 404
    assert svc.Eve.get(f"/api/bots/tmpl/rig/edit/{job}").json()["state"] == "done"


def test_a_look_counts_against_the_households_spending_limit(svc):
    assert settings_store.set_many({"connections.image_spend.install_usd_per_day": 0.003}).ok
    assert _look(svc.Max, svc.maxbot).status_code == 200
    r = _look(svc.Max, svc.maxbot)
    assert (r.status_code, r.json()["error"]["code"]) == (429, "rig_spend_limit"), r.text
    assert _used(svc, kind="looks") == 1 and len(svc.stub.requests) == 1 and not bot_rigs_api._LOOKING


def test_a_look_has_its_own_slot_and_never_holds_up_a_drawing(svc):
    bot_rigs_api._LOOKING.add(svc.ids["Max"])               # one the page gave up on, still running
    r = _look(svc.Max, svc.maxbot)
    assert r.json()["detail"] == "The picture is still being looked at. Try again in a minute."
    assert _edit(svc.Max, svc.maxbot).status_code == 202
    assert _look(svc.Olive, "tmpl").status_code == 200
    bot_rigs_api._LOOKING.update({"a", "b", "c"})
    assert _look(svc.Olive, "tmpl").json()["error"]["code"] == "rig_busy"
    # and a running drawing does not stop a look
    bot_rigs_api._LOOKING.clear()
    bot_rigs_api._SLOTS.clear()
    svc.stub.hang = True
    assert _edit(svc.Max, svc.maxbot).status_code == 202
    svc.stub.hang = False
    assert _look(svc.Max, svc.maxbot).status_code == 200


# --------------------------------------------------------------------------- #
# Who may
# --------------------------------------------------------------------------- #


def _press_all(c, bot):
    """The status of each service route for one caller."""
    return [c.get(f"/api/bots/{bot}/rig/service").status_code, _look(c, bot).status_code,
            _edit(c, bot).status_code, c.get(f"/api/bots/{bot}/rig/edit/api-none").status_code,
            c.delete(f"/api/bots/{bot}/rig/edit/api-none").status_code]


def test_who_may_use_the_service(svc):
    ok = [200, 200, 202, 404, 404]
    assert _press_all(svc.Olive, "tmpl") == ok
    bot_rigs_api._SLOTS.clear()
    assert _press_all(svc.Eve, "tmplb") == ok
    bot_rigs_api._SLOTS.clear()
    assert _press_all(svc.Max, svc.maxbot) == ok
    bot_rigs_api._SLOTS.clear()
    assert _press_all(svc.Max, _copy(svc.ids["Max"]).id) == ok
    sent = len(svc.stub.requests)
    assert _press_all(svc.Max, "tmpl") == [403] * 5                   # a household bot: Admins
    assert _press_all(svc.Olive, svc.maxbot) == [404] * 5             # someone else's own bot
    assert _press_all(svc.Eve, svc.maxbot) == [404] * 5
    dee = _copy(svc.ids["Dee"]).id
    assert _press_all(svc.Dee, dee) == [403] * 5                      # Basic: no use_images
    assert svc.Olive.patch(f"/api/people/{svc.ids['Dee']}", json={"grants": ["use_images"]}).status_code == 200
    assert svc.Dee.post("/api/auth/login", json={"profile_id": svc.ids["Dee"]}).status_code == 200
    assert _press_all(svc.Dee, dee) == [403] * 5                      # granted, still may not change the bot
    assert _press_all(svc.Dee, "tmpl") == [403] * 5
    auth.set_lock_target("profile_list", None)
    assert set(_press_all(svc.machine._c, "tmpl")) <= {401, 403}
    assert set(_press_all(svc.machine._c, svc.maxbot)) <= {401, 403}
    signed_out = svc.world.client(("203.0.113.98", 42300))
    assert _press_all(signed_out, "tmpl") == [401] * 5
    for verb in ("put", "delete"):
        assert getattr(signed_out, verb)("/api/llm/image/plan-key").status_code == 401
        assert getattr(svc.machine._c, verb)("/api/llm/image/plan-key").status_code in (401, 403)
    assert len(svc.stub.requests) == sent


def test_the_shared_default_profile_may_not_press(svc):
    bot = profiles_service.create_personal(svc.ids["Lobby"], {"name": "Lobbys"}).id
    state = svc.lobby.get(f"/api/bots/{bot}/rig/service").json()
    assert (state["available"], state["reason"]) == (False, "not_allowed"), state
    for press in (_look, _edit):
        r = press(svc.lobby, bot)
        assert (r.status_code, r.json()["error"]["code"]) == (403, "rig_not_allowed"), r.text
    assert not svc.stub.requests


def test_who_may_make_pictures_is_honoured(svc):
    assert settings_store.set_many({"connections.image_access.standard_user": False}).ok
    assert svc.Max.get(f"/api/bots/{svc.maxbot}/rig/service").json()["reason"] == "not_allowed"
    assert _edit(svc.Max, svc.maxbot).json()["error"]["code"] == "rig_not_allowed"
    assert not svc.stub.requests


def test_neither_the_key_nor_the_words_nor_the_picture_is_logged_or_answered(svc, caplog):
    caplog.set_level(logging.DEBUG)
    words = "SENT-prompt-words"
    answers = []
    answers.append(_look(svc.Max, svc.maxbot, prompt=words).text)
    job = _edit(svc.Max, svc.maxbot, prompt=words).json()["job"]
    answers.append(_wait(svc.Max, svc.maxbot, job).text[:100])
    svc.stub.status, svc.stub.body = 400, {"error": {"message": "bad (2013)"}}
    job = _edit(svc.Max, svc.maxbot, prompt=words).json()["job"]
    answers.append(_wait(svc.Max, svc.maxbot, job).text)
    answers.append(svc.Max.get(f"/api/bots/{svc.maxbot}/rig/service").text)
    logged = "\n".join(r.getMessage() for r in caplog.records)
    picture = data_url().split(",", 1)[1]
    for secret in (KEY, words, picture):
        assert secret not in logged and not any(secret in a for a in answers), secret[:12]
