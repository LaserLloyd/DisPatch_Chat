"""API image providers (2.3.7): OpenAI-shape and MiniMax behind image_jobs.

Every provider call here goes to an httpx MockTransport -- no test reaches a
real (metered) API.
"""
from __future__ import annotations

import asyncio
import base64
import json
import os
import stat
from dataclasses import replace

import httpx
import pytest

from app import config, image_jobs, image_providers, main
from tests.test_image_jobs import _messages, _png, _say, _thread, _unlocked
from tests.test_image_jobs import env as _jobs_env


@pytest.fixture
def env(_jobs_env, monkeypatch):
    """The image-jobs fixture, but with NO MCP server: only the API path."""
    monkeypatch.setattr(main, "SETTINGS", replace(
        main.SETTINGS, image_server_url="", image_jobs_enabled=False,
        image_jobs_flag="auto"))
    monkeypatch.setattr(image_providers, "backend", image_providers.ApiImages())
    yield _jobs_env
    monkeypatch.setattr(image_providers, "transport", None)


class Fake:
    """A fake provider: records requests, answers from a handler."""

    def __init__(self, handler):
        self.requests: list[httpx.Request] = []
        self._handler = handler

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self._handler(request)

    def body(self, i: int = 0) -> dict:
        return json.loads(self.requests[i].content)


def _install(monkeypatch, handler) -> Fake:
    fake = Fake(handler)
    monkeypatch.setattr(image_providers, "transport", httpx.MockTransport(fake))
    return fake


def _b64png() -> str:
    return base64.b64encode(_png()).decode()


def _openai_ok(request):
    return httpx.Response(200, json={"created": 1, "data": [{"b64_json": _b64png()}]})


def _minimax_ok(request):
    return httpx.Response(200, json={
        "id": "t", "data": {"image_base64": [_b64png()]},
        "metadata": {"success_count": 1, "failed_count": 0},
        "base_resp": {"status_code": 0, "status_msg": "success"}})


def _save(provider, **kw):
    cfg = {"provider": provider, "base_url": "", "model": "", "api_key": "",
           "api_key_env": ""} | kw
    image_providers.save_config(cfg)


def _drive(n=3):
    async def go():
        for _ in range(n):
            await main._image_job_sweep()
            await asyncio.sleep(0.05)
    asyncio.run(go())


# --------------------------------------------------------------------------- #
# Wire shapes
# --------------------------------------------------------------------------- #


def test_openai_shape_request_and_b64_reply(env, monkeypatch):
    fake = _install(monkeypatch, _openai_ok)
    _save("openai", api_key="sk-test")
    res = image_providers.resolve()
    data = asyncio.run(image_providers.generate(
        res, image_jobs.ImageSpec(prompt="a teapot", ratio="16:9")))
    assert data.startswith(b"\x89PNG")
    req = fake.requests[0]
    assert str(req.url) == "https://api.openai.com/v1/images/generations"
    assert req.headers["authorization"] == "Bearer sk-test"
    assert fake.body() == {"model": "gpt-image-1", "prompt": "a teapot", "n": 1,
                           "size": "1536x1024"}


def test_grok_preset_sends_aspect_ratio_and_follows_a_url_reply(env, monkeypatch):
    def handler(request):
        if request.url.path.endswith("/images/generations"):
            return httpx.Response(200, json={"data": [{"url": "https://cdn.example/x.png"}]})
        return httpx.Response(200, content=_png())
    fake = _install(monkeypatch, handler)
    _save("xai", api_key="xai-test")
    data = asyncio.run(image_providers.generate(
        image_providers.resolve(), image_jobs.ImageSpec(prompt="a fox", ratio="2:3")))
    assert data.startswith(b"\x89PNG")
    assert str(fake.requests[0].url) == "https://api.x.ai/v1/images/generations"
    # xAI takes aspect_ratio, never an OpenAI `size` (2026-11-07: it ignored the ratio before).
    assert fake.body() == {"model": "grok-imagine-image", "prompt": "a fox", "n": 1,
                           "aspect_ratio": "2:3"}
    assert str(fake.requests[1].url) == "https://cdn.example/x.png"
    # The key never travels to the download host.
    assert "authorization" not in fake.requests[1].headers


def test_minimax_shape(env, monkeypatch):
    fake = _install(monkeypatch, _minimax_ok)
    _save("minimax", api_key="mm-test")
    data = asyncio.run(image_providers.generate(
        image_providers.resolve(),
        image_jobs.ImageSpec(prompt="p" * 1800, ratio="5:4")))
    assert data.startswith(b"\x89PNG")
    assert str(fake.requests[0].url) == "https://api.minimax.io/v1/image_generation"
    body = fake.body()
    assert body["model"] == "image-01"
    assert len(body["prompt"]) == 1500          # MiniMax's documented cap
    assert body["aspect_ratio"] == "4:3"        # nearest documented ratio
    assert body["response_format"] == "base64" and body["n"] == 1


@pytest.mark.parametrize("code,needle", [(1004, "rejected the API key"),
                                         (1008, "balance"), (1026, "sensitive")])
def test_minimax_status_codes_read_as_sentences(env, monkeypatch, code, needle):
    _install(monkeypatch, lambda r: httpx.Response(200, json={
        "base_resp": {"status_code": code, "status_msg": "x"}}))
    _save("minimax", api_key="mm")
    with pytest.raises(image_jobs.ImageJobError) as e:
        asyncio.run(image_providers.generate(
            image_providers.resolve(), image_jobs.ImageSpec(prompt="x")))
    assert needle in e.value.message


@pytest.mark.parametrize("status,needle", [(401, "rejected the API key"),
                                           (429, "rate-limiting"), (400, "answered: bad size")])
def test_http_errors_read_as_sentences(env, monkeypatch, status, needle):
    _install(monkeypatch, lambda r: httpx.Response(
        status, json={"error": {"message": "bad size"}}))
    _save("openai", api_key="sk")
    with pytest.raises(image_jobs.ImageJobError) as e:
        asyncio.run(image_providers.generate(
            image_providers.resolve(), image_jobs.ImageSpec(prompt="x")))
    assert needle in e.value.message


def test_bytes_that_are_not_an_image_are_refused(env, monkeypatch):
    _install(monkeypatch, lambda r: httpx.Response(200, json={
        "data": [{"b64_json": base64.b64encode(b'{"error":"nope"}').decode()}]}))
    _save("openai", api_key="sk")
    with pytest.raises(image_jobs.ImageJobError, match="not an image"):
        asyncio.run(image_providers.generate(
            image_providers.resolve(), image_jobs.ImageSpec(prompt="x")))


def test_openai_size_mapping():
    f = image_providers.openai_size
    assert f("", None, None, "gpt-image-1") == "1024x1024"
    assert f("9:16", None, None, "gpt-image-1") == "1024x1536"
    assert f("16:9", None, None, "dall-e-3") == "1792x1024"
    assert f("", 800, 800, "gpt-image-1") == "1024x1024"


# --------------------------------------------------------------------------- #
# Config and keys
# --------------------------------------------------------------------------- #


def test_config_file_is_owner_only_and_the_key_never_comes_back(env):
    c = _unlocked(env)
    r = c.put("/api/llm/image", json={"provider": "minimax", "api_key": "mm-secret"})
    assert r.status_code == 200, r.text
    assert "mm-secret" not in r.text
    assert r.json()["config"]["has_key"] is True
    mode = stat.S_IMODE(os.stat(image_providers.config_path()).st_mode)
    assert mode == 0o600
    # A blank key on re-save keeps the stored one…
    r = c.put("/api/llm/image", json={"provider": "minimax", "model": "image-01"})
    assert image_providers.load_config()["api_key"] == "mm-secret"
    # …but a provider switch does not carry it across.
    r = c.put("/api/llm/image", json={"provider": "openai", "api_key": "sk-2"})
    assert image_providers.load_config()["api_key"] == "sk-2"
    assert "sk-2" not in c.get("/api/llm/image").text


def test_a_config_that_cannot_work_is_refused(env):
    c = _unlocked(env)
    r = c.put("/api/llm/image", json={"provider": "openai"})
    assert r.status_code == 400 and "need an API key" in r.json()["detail"]
    assert c.put("/api/llm/image", json={"provider": "dalle"}).status_code == 422
    r = c.put("/api/llm/image", json={"provider": "server"})
    assert r.status_code == 422          # no MCP server in this fixture
    r = c.put("/api/llm/image", json={"provider": "legacy-render"})
    assert 400 <= r.status_code < 500    # an unknown id is refused on save


def test_the_env_variable_wins_and_is_name_checked(env, monkeypatch):
    monkeypatch.setenv("MY_IMG_API_KEY", "from-env")
    _save("openai", api_key="stored", api_key_env="MY_IMG_API_KEY")
    res = image_providers.resolve()
    assert (res.api_key, res.key_source) == ("from-env", "env")
    with pytest.raises(ValueError):
        image_providers.merge_submission({"provider": "openai",
                                          "api_key_env": "DISPATCH_PIN"}, {})


def test_a_chat_key_for_the_same_host_is_shared(env):
    bots = config.load_bots()
    atlas = next(b for b in bots if b.id == "Atlas")
    atlas = replace(atlas, advisor={"providers": [
        {"provider": "minimax", "base_url": "https://api.minimax.io/v1",
         "model": "MiniMax-M3", "api_key": "chat-key"}]})
    config.upsert_bot(atlas)
    _save("minimax")
    res = image_providers.resolve()
    assert (res.api_key, res.key_source) == ("chat-key", "shared")
    # A different host never borrows it.
    _save("openai")
    with pytest.raises(image_jobs.ImageJobError, match="need an API key"):
        image_providers.resolve()


@pytest.mark.parametrize("base_url", [
    "http://api.minimax.io/v1",            # plaintext: a different origin
    "https://api.minimax.io:8443/v1",      # another port
    "https://api.minimax.io.evil.example/v1",
    "https://evil.example/v1",
    "https://api.minimax.io@evil.example/v1",   # scrub-ok: a userinfo URL, not an email
])
def test_a_chat_key_is_borrowed_for_the_same_origin_only(env, base_url):
    """Scheme, host AND port must match: hostname alone let a custom base URL
    on another port, or plain http, carry the MiniMax chat key (review
    2026-10-15). The key must never travel to anywhere its owner did not
    already send it."""
    bots = config.load_bots()
    atlas = next(b for b in bots if b.id == "Atlas")
    config.upsert_bot(replace(atlas, advisor={"providers": [
        {"provider": "minimax", "base_url": "https://api.minimax.io/v1",
         "model": "MiniMax-M3", "api_key": "chat-key"}]}))
    assert image_providers.shared_chat_key("https://api.minimax.io/v1") == "chat-key"
    assert image_providers.shared_chat_key("https://api.minimax.io:443/v1") == "chat-key"
    assert image_providers.shared_chat_key("HTTPS://API.MINIMAX.IO/v1") == "chat-key"
    assert image_providers.shared_chat_key(base_url) == ""
    # The custom preset needs no key of its own, so it must go out keyless.
    res = image_providers.resolve({"provider": "custom", "base_url": base_url,
                                   "model": "m", "api_key": "", "api_key_env": ""})
    assert (res.api_key, res.key_source) == ("", "")


def test_the_env_name_must_look_like_a_credential(env, monkeypatch):
    """The named variable's value is sent as a bearer token to the base URL the
    form names, so PATH / HOME / USER are refused, the same as the chat
    Test's rule (main._CREDENTIAL_SUFFIX_RE)."""
    for ok in ("MINIMAX_API_KEY", "MY_TOKEN", "X_SECRET", "DB_PASSWORD", "A_CREDENTIALS"):
        assert image_providers.env_name_ok(ok), ok
    for bad in ("PATH", "HOME", "USER", "DISPATCH_API_KEY", "lower_key", "KEY"):
        assert not image_providers.env_name_ok(bad), bad
    with pytest.raises(ValueError, match="credential"):
        image_providers.merge_submission({"provider": "custom", "base_url": "http://h/v1",
                                          "api_key_env": "PATH"}, {})
    c = _unlocked(env)
    monkeypatch.setenv("PATH_LIKE", "/usr/bin")
    r = c.post("/api/llm/image/test", json={"provider": "custom", "base_url": "http://h/v1",
                                            "model": "m", "api_key_env": "PATH_LIKE"})
    assert r.status_code == 422
    r = c.put("/api/llm/image", json={"provider": "custom", "base_url": "http://h/v1",
                                      "model": "m", "api_key_env": "HOME"})
    assert r.status_code == 422


def test_routes_are_operator_only(env):
    from app import auth
    auth.set_pin("4321")
    c = env()                     # no session cookie, PIN set
    for method, path in [("get", "/api/llm/image"), ("put", "/api/llm/image"),
                         ("post", "/api/llm/image/test"),
                         ("post", "/api/llm/quicksetup"),
                         ("get", "/api/plugins/catalog")]:
        kw = {"json": {}} if method in ("put", "post") else {}
        assert getattr(c, method)(path, **kw).status_code in (401, 403), path
    assert main._signed_out_blocked("POST", "/api/guide/seed")
    assert main._signed_out_blocked("GET", "/api/llm/image")


def test_the_test_button_makes_one_generation_and_stores_nothing(env, monkeypatch):
    fake = _install(monkeypatch, _minimax_ok)
    c = _unlocked(env)
    r = c.post("/api/llm/image/test", json={"provider": "minimax", "api_key": "mm"})
    assert r.status_code == 200 and r.json()["ok"] is True, r.text
    assert r.json()["preview"].startswith("data:image/png;base64,")
    assert len(fake.requests) == 1
    assert not image_providers.config_path().exists(), "Test must not save"


# --------------------------------------------------------------------------- #
# Routing and the worker
# --------------------------------------------------------------------------- #


def test_choose_backend_rules():
    cb = image_providers.choose_backend
    assert cb("", server=True, cfg={}) == "server"     # pre-2.3.7
    assert cb("wf", server=True, cfg={}) == "server"
    assert cb("", server=False, cfg={}) == ""
    api = {"provider": "minimax"}
    assert cb("", server=True, cfg=api) == "api"
    assert cb("wf", server=True, cfg=api) == "server"  # a workflow keeps the rig
    assert cb("wf", server=False, cfg=api) == "api"
    assert cb("", server=True, cfg={"provider": "none"}) == ""
    assert cb("wf", server=True, cfg={"provider": "none"}) == "server"


def test_an_old_row_without_a_backend_reads_back_as_the_rig():
    blob = json.dumps({"prompt": "x", "workflow": "", "ratio": "", "width": None,
                       "height": None, "negative": "", "caption": "", "priority": 1})
    spec = image_jobs.ImageSpec.from_json(blob)
    assert spec.backend == ""
    assert spec.to_json() == json.dumps(json.loads(blob), sort_keys=True)
    api = image_jobs.ImageSpec(prompt="x", backend="api")
    assert image_jobs.ImageSpec.from_json(api.to_json()).backend == "api"


def test_a_marker_becomes_a_picture_through_the_api(env, monkeypatch):
    fake = _install(monkeypatch, _minimax_ok)
    _save("minimax", api_key="mm")
    c = env()
    tid = _thread(c)
    _say(c, tid, "Here. [[pic:a blue ceramic teapot|Tea]] Enjoy.")
    rows = _messages(c, tid)
    placeholder = rows[-1]
    assert placeholder["metadata"]["kind"] == "image_job"
    _drive()
    row = next(m for m in _messages(c, tid) if m["id"] == placeholder["id"])
    assert row["metadata"]["status"] == "done", row
    assert "[[media:/media/" in row["content"]
    assert len(fake.requests) == 1, "exactly one generation per marker"


def test_a_provider_failure_becomes_a_visible_failure(env, monkeypatch):
    _install(monkeypatch, lambda r: httpx.Response(401, json={}))
    _save("openai", api_key="bad")
    c = env()
    tid = _thread(c)
    _say(c, tid, "[[pic:a teapot]]")
    _drive()
    row = _messages(c, tid)[-1]
    assert row["metadata"]["status"] == "failed"
    assert "rejected the API key" in row["content"]


def test_a_restart_fails_an_api_job_out_loudly(env, monkeypatch):
    _install(monkeypatch, _minimax_ok)
    _save("minimax", api_key="mm")
    c = env()
    tid = _thread(c)
    _say(c, tid, "[[pic:a teapot]]")
    asyncio.run(main._image_job_sweep())          # submitted
    # A new process: the in-memory task is gone.
    monkeypatch.setattr(image_providers, "backend", image_providers.ApiImages())
    _drive(1)
    row = _messages(c, tid)[-1]
    assert row["metadata"]["status"] == "failed"
    assert "restarted" in row["content"]


def test_with_no_provider_and_no_rig_a_marker_is_stripped_and_nothing_starts(env):
    c = env()
    tid = _thread(c)
    _say(c, tid, "Look [[pic:a teapot]] there.")
    rows = _messages(c, tid)
    assert "[[pic" not in rows[0]["content"]
    assert not [m for m in rows if (m.get("metadata") or {}).get("kind") == "image_job"]
    # One quiet sub row says why, instead of the request vanishing.
    (note,) = rows[1:]
    assert note["metadata"].get("sub") is True
    assert "needs an image generator" in note["content"]


def test_health_shows_the_api_provider_without_secrets(env):
    _save("minimax", api_key="mm-secret")
    c = _unlocked(env)
    body = c.get("/api/health").text
    assert "mm-secret" not in body
    assert '"image_api"' in body


def test_an_on_box_process_may_post_a_guide_but_not_force_one(env, monkeypatch):
    """2.3.7: an install script on the box can add the setup guide to a locked
    install over loopback; choosing `force` (a duplicate) needs a session."""
    from app import accounts, auth, firstrun, profiles_service
    monkeypatch.setattr(firstrun, "BOT_ID", "Atlas")      # the suite's roster
    monkeypatch.setenv("DISPATCH_FIRSTRUN", "0")          # an existing install
    auth.set_pin("4321")
    c = env()                                    # loopback, no cookie
    # the guide goes to the main Admin's copy of the Atlas template
    # (the suite's Atlas is an agent-kind row until here, which 012 hands to the Admin at start-up:
    # this test wants the template, so it is made one household bot again)
    config.upsert_bot(replace(config.get_bot("Atlas"), advisor={"providers": [], "tools": True},
                              give_to="everyone", scope="household", owner_profile=""))
    owner = accounts.get_protected_admin()               # set_pin made the owner
    profiles_service.on_profile_created(owner, first_admin=True)
    assert c.post("/api/guide/seed?name=set-up-add-ons").status_code == 200
    assert c.post("/api/guide/seed?name=set-up-add-ons").status_code == 409
    assert c.post("/api/guide/seed?name=set-up-add-ons&force=true").status_code == 403
    remote = env(client_addr=("192.0.2.9", 50000))
    assert remote.post("/api/guide/seed?name=set-up-add-ons").status_code in (401, 403)


def test_grok_aspect_ratio_snaps_to_a_listed_ratio(env, monkeypatch):
    def handler(request):
        if request.url.path.endswith("/images/generations"):
            return httpx.Response(200, json={"data": [{"url": "https://cdn.example/x.png"}]})
        return httpx.Response(200, content=_png())
    fake = _install(monkeypatch, handler)
    _save("xai", api_key="xai-test", model="grok-imagine-image-2.0")
    asyncio.run(image_providers.generate(
        image_providers.resolve(), image_jobs.ImageSpec(prompt="a fox", ratio="5:4")))
    body = fake.body()
    assert body["model"] == "grok-imagine-image-2.0"
    assert body["aspect_ratio"] in image_providers.MINIMAX_RATIOS
    assert "size" not in body


# --------------------------------------------------------------------------- #
# MiniMax H3 (POST /images/generations) and the pinned image-01 body
# --------------------------------------------------------------------------- #

H3 = "MiniMax-H3-Image"


def _h3_res(model=H3):
    _save("minimax", api_key="mm", model=model)
    return image_providers.resolve()


def _h3_run(res, **kw):
    spec = kw.pop("spec", None) or image_jobs.ImageSpec(prompt="a cat", ratio="16:9")
    return asyncio.run(image_providers.generate_batch(res, spec, **kw))


def _h3_err(status, message, etype="server_error"):
    return httpx.Response(status, json={
        "type": "error", "error": {"type": etype, "message": message}})


def test_is_h3():
    assert image_providers.is_h3("MiniMax-H3-Image")
    assert image_providers.is_h3("MiniMax-H3-Image-Highspeed")
    assert not image_providers.is_h3("image-01") and not image_providers.is_h3("")


def test_h3_body_and_endpoint(env, monkeypatch):
    fake = _install(monkeypatch, lambda r: httpx.Response(
        200, json={"data": [{"b64_json": _b64png()}, {"b64_json": _b64png()}]}))
    out = _h3_run(_h3_res(), n=2, seed=7, reference="data:image/png;base64,AAAA",
                  optimizer=False)
    assert len(out) == 2
    assert str(fake.requests[0].url) == "https://api.minimax.io/v1/images/generations"
    b = fake.body()
    assert b == {"model": H3, "prompt": "a cat", "n": 2, "aspect_ratio": "16:9",
                 "area": "2K", "response_format": "b64_json",
                 "output_format": "jpeg", "disable_prompt_enhanced": True}
    for k in ("seed", "size", "subject_reference", "prompt_optimizer"):
        assert k not in b


def test_h3_optimizer_follows_flag(env, monkeypatch):
    fake = _install(monkeypatch, lambda r: httpx.Response(
        200, json={"data": [{"b64_json": _b64png()}]}))
    _h3_run(_h3_res(), optimizer=True)
    assert fake.body()["disable_prompt_enhanced"] is False


def test_h3_url_items_are_downloaded(env, monkeypatch):
    def handler(r):
        if r.url.host == "cdn.example.com":
            return httpx.Response(200, content=_png())
        return httpx.Response(200, json={"data": [{"url": "https://cdn.example.com/a.jpg"}]})
    fake = _install(monkeypatch, handler)
    out = _h3_run(_h3_res())
    assert out[0].startswith(b"\x89PNG")
    assert "authorization" not in fake.requests[1].headers


def test_h3_partial_failure_keeps_the_good_one(env, monkeypatch):
    _install(monkeypatch, lambda r: httpx.Response(200, json={"data": [
        {"b64_json": _b64png()},
        {"error": {"code": "1027", "message": "output image failed content safety check"}}]}))
    assert len(_h3_run(_h3_res(), n=2)) == 1


def test_h3_all_items_failed_names_the_reason(env, monkeypatch):
    _install(monkeypatch, lambda r: httpx.Response(200, json={"data": [
        {"error": {"code": "1027", "message": "x"}}]}))
    with pytest.raises(image_jobs.ImageJobError) as e:
        _h3_run(_h3_res())
    assert "sensitive" in e.value.message


@pytest.mark.parametrize("status,msg,needle", [
    (422, "all images failed the content safety check (1027)", "sensitive"),
    (422, "prompt failed the content safety check (1026)", "sensitive"),
    (402, "insufficient balance (1008)", "balance"),
    (402, "insufficient balance (2053)", "balance"),
    (402, "plan quota used up (2067)", "balance"),
    (402, "plan tier does not support this model (2068)", "plan doesn't include"),
    (429, "usage window exceeded (2056)", "usage window"),
    (429, "slow down (1002)", "rate"),
    (400, "bad area (2013)", "rejected the request parameters"),
    (404, "no such thing", "answered: no such thing"),
])
def test_h3_http_errors(env, monkeypatch, status, msg, needle):
    _install(monkeypatch, lambda r: _h3_err(status, msg))
    with pytest.raises(image_jobs.ImageJobError) as e:
        _h3_run(_h3_res())
    assert needle in e.value.message
    assert "HTTP" not in e.value.message


def test_h3_uses_long_timeout_and_never_retries(env, monkeypatch):
    seen = []
    real = image_providers._client

    def spy(timeout=image_providers.GENERATE_TIMEOUT_S):
        seen.append(timeout)
        return real(timeout)
    monkeypatch.setattr(image_providers, "_client", spy)
    fake = _install(monkeypatch, lambda r: _h3_err(500, "internal error (1000)"))
    with pytest.raises(image_jobs.ImageJobError):
        _h3_run(_h3_res())
    assert seen == [600.0] and len(fake.requests) == 1
    seen.clear()
    _install(monkeypatch, _minimax_ok)
    _h3_run(_h3_res("image-01"))
    assert seen == [image_providers.GENERATE_TIMEOUT_S]


def test_image01_body_is_pinned(env, monkeypatch):
    fake = _install(monkeypatch, _minimax_ok)
    _h3_run(_h3_res("image-01"), n=3, seed=5, optimizer=True,
            spec=image_jobs.ImageSpec(prompt="p", ratio="5:4"))
    assert str(fake.requests[0].url) == "https://api.minimax.io/v1/image_generation"
    assert fake.body() == {"model": "image-01", "prompt": "p", "aspect_ratio": "4:3",
                           "response_format": "base64", "n": 3,
                           "prompt_optimizer": True, "seed": 5}


@pytest.mark.parametrize("ratio,want", [
    ("16:9", "16:9"), ("2:1", "2:1"), ("1:3", "1:3"), ("3:1", "3:1"),
    ("300:299", "300:299"), ("1:4", "2:3"), ("4:1", "21:9"), ("5:4", "5:4"),
    ("", "1:1"), ("junk", "1:1"), ("0:5", "1:1")])
def test_h3_ratio(ratio, want):
    got = image_providers.h3_ratio(ratio)
    if want == "2:3":      # out of bounds: snapped to the nearest documented ratio
        assert got in image_providers.MINIMAX_RATIOS
    elif want == "21:9":
        assert got in image_providers.MINIMAX_RATIOS
    else:
        assert got == want


def test_h3_capabilities_and_prompt_max(env):
    res = _h3_res()
    assert image_providers.max_batch(res) == 10
    assert image_providers.supports(res) == {
        "reference": False, "optimizer": True, "seed": False, "max_n": 10}
    r1 = _h3_res("image-01")
    assert image_providers.max_batch(r1) == 9
    assert image_providers.supports(r1) == {
        "reference": True, "optimizer": True, "seed": True, "max_n": 9}
    assert image_providers.prompt_max("minimax") == 1500
    assert image_providers.prompt_max("minimax", "image-01") == 1500
    assert image_providers.prompt_max("minimax", H3) == image_jobs.MAX_API_PROMPT_CHARS
    assert image_providers.prompt_max("openai-images") == image_jobs.MAX_API_PROMPT_CHARS


def test_h3_prompt_not_cut_at_1500(env, monkeypatch):
    fake = _install(monkeypatch, lambda r: httpx.Response(
        200, json={"data": [{"b64_json": _b64png()}]}))
    _h3_run(_h3_res(), spec=image_jobs.ImageSpec(prompt="p" * 3000, backend="api"))
    assert len(fake.body()["prompt"]) == 3000


def test_h3_accepts_a_megabyte_jpeg():
    jpeg = b"\xff\xd8\xff\xe0" + b"\0" * (3 * 1024 * 1024)
    assert image_jobs.validate_image(jpeg) == (True, "")


# --------------------------------------------------------------------------- #
# Where a picture may be fetched from
# --------------------------------------------------------------------------- #

NAMES = {"public.example": ["8.8.8.8"],
         "cdn.example": ["8.8.4.4"], "inside.example": ["127.0.0.1"],
         "rig.example": ["10.0.0.5"]}              # scrub-ok: SSRF-guard test input, must be a private address


@pytest.mark.parametrize("base,picture,fetched", [
    # A provider on the internet hands out internet addresses, never this computer's or the LAN's.
    ("https://public.example/v1", "http://127.0.0.1:8188/view?filename=a.png", False),
    ("https://public.example/v1", "http://[::1]:8188/a.png", False),
    ("https://public.example/v1", "http://[::ffff:127.0.0.1]/a.png", False),
    ("https://public.example/v1", "http://100.64.0.9/a.png", False),  # scrub-ok: SSRF-guard test input, must be a private address
    ("https://public.example/v1", "http://inside.example/a.png", False),
    ("https://public.example/v1", "https://cdn.example/a.png", True),
    # A server at home may hand out its own address, or another one at home...
    ("http://rig.example:8000/v1", "http://rig.example:8000/files/a.png", True),
    ("http://127.0.0.1:8000/v1", "http://rig.example:8001/a.png", True),
    # ...but nobody the link-local and cloud metadata ones.
    ("http://127.0.0.1:8000/v1", "http://169.254.169.254/a.png", False),
])
def test_a_picture_link_cannot_point_inside(env, monkeypatch, base, picture, fetched):
    fake = _install(monkeypatch, lambda r: httpx.Response(200, content=_png())
                    if r.method == "GET" else httpx.Response(200, json={"data": [{"url": picture}]}))
    from app import connections
    monkeypatch.setattr(connections, "_resolve_all", lambda host, port: NAMES.get(host, []))
    res = image_providers.resolve({"provider": "custom", "base_url": base, "model": "m"})
    spec = image_jobs.ImageSpec(prompt="a boat", ratio="1:1", backend="api")
    if fetched:
        assert asyncio.run(image_providers.generate(res, spec)).startswith(b"\x89PNG")
    else:
        with pytest.raises(image_jobs.ImageJobError) as e:
            asyncio.run(image_providers.generate(res, spec))
        assert "address" in e.value.message
        assert [r.method for r in fake.requests] == ["POST"], "nothing was fetched"


def test_a_picture_redirect_cannot_point_inside(env, monkeypatch):
    def handler(r):
        if r.method == "POST":
            return httpx.Response(200, json={"data": [{"url": "https://cdn.example/a.png"}]})
        if r.url.host == "cdn.example":
            return httpx.Response(302, headers={"location": "https://inside.example/a.png"})
        return httpx.Response(200, content=_png())
    fake = _install(monkeypatch, handler)
    from app import connections
    monkeypatch.setattr(connections, "_resolve_all", lambda host, port: NAMES.get(host, []))
    res = image_providers.resolve({"provider": "custom", "base_url": "https://public.example/v1", "model": "m"})
    with pytest.raises(image_jobs.ImageJobError):
        asyncio.run(image_providers.generate(
            res, image_jobs.ImageSpec(prompt="a boat", ratio="1:1", backend="api")))
    assert [r.url.host for r in fake.requests] == ["public.example", "cdn.example"]
