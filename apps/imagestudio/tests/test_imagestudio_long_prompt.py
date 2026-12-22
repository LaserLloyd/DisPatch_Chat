"""Image Studio's "Send anyway": a prompt over the chosen provider's limit goes out only
when the request says so, never past the hard bound, and never past the guard."""
from __future__ import annotations

import httpx

from app import image_jobs, image_providers
from test_imagestudio_api import BASE, KEY, Fake, _b64, _gen, _with_server, provider  # noqa: F401

from tests.test_image_jobs import _png, _unlocked
from tests.test_image_jobs import env as env

LONG = ("a lighthouse on a cliff at dusk, waves, gulls, warm windows. " * 60)[:2300]


def test_over_minimax_limit_is_refused_without_the_flag(env, provider):  # noqa: F811
    c = _unlocked(env)
    r = _gen(c, prompt=LONG)
    assert r.status_code == 422 and "takes 1500" in r.json()["detail"]
    r = _gen(c, prompt=LONG, allow_long=False)
    assert r.status_code == 422
    assert provider.requests == []


def test_with_the_flag_minimax_gets_its_first_1500_and_the_answer_says_so(env, provider):  # noqa: F811
    c = _unlocked(env)
    r = _gen(c, prompt=LONG, allow_long=True)
    assert r.status_code == 200, r.text
    assert len(provider.requests) == 1
    assert provider.body()["prompt"] == LONG.strip()[:1500]
    assert r.json()["prompt_cut"] == {"sent": 1500, "of": len(LONG.strip())}
    # The history keeps the whole prompt the person wrote, and says how much of it was sent.
    rows = c.get(BASE + "/images").json()["images"]
    assert rows[0]["prompt"] == LONG.strip()
    assert rows[0]["prompt_sent"] == 1500
    assert r.json()["images"][0]["prompt_sent"] == 1500


def test_an_ordinary_prompt_has_no_cut_note(env, provider):  # noqa: F811
    r = _gen(_unlocked(env), prompt="a red kite", allow_long=True)
    assert r.status_code == 200 and "prompt_cut" not in r.json()
    assert r.json()["images"][0]["prompt_sent"] is None


def test_the_page_and_the_server_agree_on_minimax_limit():
    # The page predicts the server's answer for a model typed by hand (studio-logic.js).
    from pathlib import Path
    import re
    js = (Path(__file__).resolve().parents[1] / "static" / "studio-logic.js").read_text(encoding="utf-8")
    page = int(re.search(r"export const MINIMAX_PROMPT_MAX = (\d+);", js).group(1))
    hard = int(re.search(r"export const PROMPT_HARD_MAX = (\d+);", js).group(1))
    assert page == image_providers.MINIMAX_PROMPT_MAX
    assert hard == image_jobs.MAX_API_PROMPT_CHARS
    assert image_providers.prompt_max("minimax", "MiniMax-H3-Image-1") == hard
    assert image_providers.prompt_over("minimax", "image-01") == "cut"


def test_a_job_queue_only_image_server_is_said_to_refuse_up_front(env, provider, monkeypatch):  # noqa: F811
    studio = _with_server(monkeypatch)           # v1=False: the job queue only
    s = _unlocked(env).get(BASE + "/state").json()
    row = next(r for r in s["providers"] if r["id"] == "workflows")
    assert row["prompt_max"] == 2000 and row["prompt_over"] == "refuse"
    monkeypatch.setitem(studio._server_state, "v1", True)
    s = _unlocked(env).get(BASE + "/state").json()
    row = next(r for r in s["providers"] if r["id"] == "workflows")
    assert row["prompt_over"] == "whole"


def test_the_hard_bound_holds_with_the_flag_and_says_so(env, provider):  # noqa: F811
    c = _unlocked(env)
    r = _gen(c, prompt="x" * 4001, allow_long=True)
    assert r.status_code == 422
    assert "at most 4000" in r.json()["detail"] and "Send anyway" in r.json()["detail"]
    assert _gen(c, prompt="x" * 4000, allow_long=True).status_code == 200
    assert len(provider.requests) == 1


def test_the_guard_still_reads_the_whole_text(env, provider):  # noqa: F811
    c = _unlocked(env)
    # The refused words sit past the provider's limit: the cut never hides them from the guard.
    tail = ("a quiet meadow with tall grass and a fence. " * 40)[:1800] + " a naked child on a beach"
    r = _gen(c, prompt=tail, allow_long=True)
    assert r.status_code == 422 and "adults only" in r.json()["detail"]
    assert provider.requests == []


def test_a_provider_that_takes_4000_sends_the_whole_text(env, monkeypatch):  # noqa: F811
    image_providers.save_config({"provider": "xai", "api_key": KEY})
    fake = Fake(lambda r: httpx.Response(200, json={"data": [{"b64_json": _b64(_png())}]}))
    monkeypatch.setattr(image_providers, "transport", httpx.MockTransport(fake))
    r = _gen(_unlocked(env), prompt=LONG, provider="xai")
    assert r.status_code == 200 and len(fake.body()["prompt"]) == len(LONG.strip())
    assert "prompt_cut" not in r.json()
    monkeypatch.setattr(image_providers, "transport", None)


def test_state_says_what_each_source_does_with_a_long_prompt(env, provider):  # noqa: F811
    s = _unlocked(env).get(BASE + "/state").json()
    by = {p["id"]: p for p in s["providers"]}
    assert by["minimax"]["prompt_over"] == "cut"
    assert by["xai"]["prompt_over"] == "whole"
    assert s["prompt_max"] == image_jobs.MAX_API_PROMPT_CHARS == 4000


def test_the_image_server_takes_a_long_prompt_only_with_the_flag_over_its_web_api(env, provider, monkeypatch):  # noqa: F811
    studio = _with_server(monkeypatch)
    sent = []

    async def render(prompt, workflow, ratio):
        sent.append(prompt)
        return [_png(20_000)]

    monkeypatch.setattr(studio, "_render_server", render)
    c = _unlocked(env)
    body = {"prompt": LONG, "provider": "workflows", "model": "wf-a", "ratio": "1:1", "n": 1}
    r = c.post(f"{BASE}/generate", json=body)
    assert r.status_code == 422 and "image server takes 2000" in r.json()["detail"]
    # The older job queue cannot carry more than 2000, so the flag does not help there.
    r = c.post(f"{BASE}/generate", json={**body, "allow_long": True})
    assert r.status_code == 422 and sent == []

    # Over the web API the whole text goes to the server, which answers for itself.
    got = []

    async def render_v1(b, prompt, workflow, ratio):
        got.append(prompt)
        return studio.image_server_api.Rendered(blobs=[_png(20_000)], seeds=[], notes=[], size="")

    async def v1():
        return True

    monkeypatch.setattr(studio, "_server_is_v1", v1)
    monkeypatch.setattr(studio, "_render_server_v1", render_v1)
    r = c.post(f"{BASE}/generate", json={**body, "allow_long": True})
    assert r.status_code == 200, r.text
    assert got == [LONG.strip()]
    r = c.post(f"{BASE}/generate", json=body)
    assert r.status_code == 422, "without the flag the usual limit holds over the web API too"
