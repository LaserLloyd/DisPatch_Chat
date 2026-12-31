"""Image Studio's edits over HTTP, against the stand-in image server (fake_image_server.py)."""
from __future__ import annotations

import base64
import io
import json
import time
from dataclasses import replace

import httpx
import pytest
from PIL import Image, ImageChops

from app import config, image_providers, image_server_api
from fake_image_server import FakeImageServer
from tests.test_image_edits import noise, painted
from tests.test_image_jobs import _unlocked
from tests.test_image_jobs import env as env

BASE = "/api/apps/imagestudio"


def url(png: bytes) -> str:
    return "data:image/png;base64," + base64.b64encode(png).decode()


@pytest.fixture
def world(env, tmp_path, monkeypatch):
    import dispatch_app_imagestudio as studio
    from dispatch_app_imagestudio import edits
    fake = FakeImageServer(tmp_path / "server")
    wire = httpx.ASGITransport(app=fake)
    monkeypatch.setattr(image_server_api, "transport", wire)
    monkeypatch.setattr(studio, "SETTINGS", replace(studio.SETTINGS, image_server_url="http://images.test/mcp"))
    monkeypatch.setattr(studio, "_server_client", None)
    studio._server().transport = wire
    monkeypatch.setattr(edits, "AWAY_S", 0.05)
    monkeypatch.setattr(edits, "LOOK_S", 0.02)
    monkeypatch.setattr(studio.EDITS, "_known", {"base": None, "at": 0.0, "rows": {}, "ways": []})
    studio._inflight.clear()
    c = _unlocked(env)
    c.fake, c.studio = fake, studio
    return c


PICTURE = noise((600, 400))
MASK = painted((600, 400), (100, 100, 250, 250))


def edit(c, **over):
    r = c.post(BASE + "/generate", json={"prompt": "a red ball", "provider": "workflows",
                                         "reference": {"kind": "data_url", "data": url(PICTURE)}, "mask": url(MASK), **over})
    return r


def until(what, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        got = what()
        if got:
            return got
        time.sleep(0.03)
    raise AssertionError("it did not happen")


def jobs(c):
    return c.get(BASE + "/edits").json()["jobs"]


def images(c):
    return c.get(BASE + "/images").json()["images"]


def test_an_edit_is_drawn_stored_and_can_be_edited_again(world):
    c = world
    assert [s["id"] for s in c.get(BASE + "/edits").json()["sources"]] == ["workflows"]
    assert next(p for p in c.get(BASE + "/state").json()["providers"] if p["id"] == "workflows")["supports"]["mask"] is True
    r = edit(c)
    assert r.status_code == 200 and r.json()["job"]["state"] == "queued", r.text
    row = until(lambda: images(c))[0]
    assert jobs(c) == [] and row["edit_id"] == r.json()["job"]["id"] and row["size"] == "600x400"
    new = Image.open(config.MEDIA_DIR / row["url"].split("/")[-1]).convert("RGB")
    before = c.get(row["before"])
    assert before.content == PICTURE and new.size == (600, 400)
    was = ImageChops.difference(Image.open(io.BytesIO(PICTURE)).convert("RGB"), new).getbbox()
    assert 85 <= was[0] <= 100 and 250 <= was[2] <= 266
    # On from the result: the "before" is now that picture.
    edit(c, reference={"kind": "result", "id": row["id"]}, model="mask-photo", prompt="a blue ball")
    two = until(lambda: images(c)[1:])[0]
    assert two["before"] == row["url"] and two["model"] == "mask-photo" and c.fake.starts[-1]["workflow"] == "mask-photo"
    assert not list((c.studio._dir() / "edits" / two["edit_id"]).glob("*"))
    assert c.studio._inflight == {}
    # Cleared: the uploaded picture goes with its row.
    n = c.post(BASE + "/clear", json={"since": "all"}).json()
    assert n["deleted"] == 2 and c.get(row["before"]).status_code == 404
    assert not list((c.studio._dir() / "edits").glob("*"))


def test_wait_cancel_retry_dismiss(world):
    c = world
    c.fake.waiting = 60
    jid = edit(c).json()["job"]["id"]
    j = until(lambda: [j for j in jobs(c) if j["position"] == 2])[0]
    assert j["state"] == "queued"
    assert c.post(f"{BASE}/edits/{jid}/cancel").json()["job"]["state"] == "cancelled"
    assert [x["state"] for x in c.fake.jobs.values()] == ["cancelled"]
    c.fake.waiting, c.fake.seconds = 0, 60
    assert c.post(f"{BASE}/edits/{jid}/retry").json()["job"]["state"] == "queued"
    until(lambda: [j for j in jobs(c) if j["state"] == "running" and j["percent"] is not None])
    assert c.delete(f"{BASE}/edits/{jid}").status_code == 200 and jobs(c) == [] and images(c) == []
    assert c.fake.starts[0]["idempotency_key"] != c.fake.starts[1]["idempotency_key"]
    assert not (c.studio._dir() / "edits" / jid).exists()


def ways(c):
    return {w["id"]: w["works"] for w in c.get(BASE + "/edits").json()["sources"][0]["ways"]}


def look_again(c):
    c.studio.EDITS._known["at"] = 0.0


def test_a_workflow_without_its_files_is_left_out_and_comes_back_with_them(world):
    c = world
    c.fake.missing = {"photo.safetensors"}
    assert ways(c) == {"mask-drawn": True, "mask-photo": False, "by-words": True}
    who = c.post(BASE + "/edits/who", json={"reference": {"kind": "data_url"}}).json()
    assert who == {"style": "", "way": "mask-drawn"}
    edit(c, prompt="a photo of a ball")
    assert until(lambda: images(c))[0]["model"] == "by-words"
    c.fake.missing = set()
    look_again(c)
    assert ways(c)["mask-photo"] is True
    assert c.post(BASE + "/edits/who", json={"reference": {"kind": "data_url"}}).json()["way"] == "mask-photo"
    c.fake.workflows = []
    look_again(c)
    assert c.get(BASE + "/edits").json()["sources"] == []
    assert edit(c).status_code == 409


def test_a_refused_edit_goes_on_with_another_and_says_so(world, monkeypatch):
    from dispatch_app_imagestudio import edits
    c = world
    c.fake.refuses, c.fake.says_files = {"mask-photo"}, False
    edit(c, prompt="a photo of a ball", model="mask-photo")
    row = until(lambda: images(c))[0]
    assert row["model"] == "by-words" and row["instead_of"] == "Inpaint, photo realistic"
    assert [b["workflow"] for b in c.fake.starts] == ["mask-photo", "by-words"]
    assert ways(c)["mask-photo"] is False and c.studio._inflight == {}
    # Nothing says whether it was repaired: after a while the next edit tries it again.
    monkeypatch.setattr(edits, "REFUSAL_LASTS_S", 0.0)
    look_again(c)
    assert ways(c)["mask-photo"] is True
    # When no other is left the edit fails, with the reason.
    c.fake.refuses = {"mask-photo", "by-words", "mask-drawn"}
    edit(c, prompt="a photo of a ball")
    j = until(lambda: [j for j in jobs(c) if j["state"] == "failed"])[0]
    assert "not installed" in j["error"] and "[" not in j["error"] and len(c.fake.starts) == 5


def test_a_restart_in_the_middle_goes_on_with_the_same_job(world, env):
    c = world
    c.fake.seconds = 60
    jid = edit(c).json()["job"]["id"]
    until(lambda: [j for j in jobs(c) if j["state"] == "running"])
    c.__exit__(None, None, None)
    kept = json.loads((c.studio._dir() / "edits" / jid / "job.json").read_text())
    assert kept["state"] == "running" and kept["remote"]
    c.fake.seconds = 0
    c.__enter__()
    assert until(lambda: images(c))[0]["edit_id"] == jid
    assert len(c.fake.starts) == 1 and jobs(c) == []


def test_an_answer_that_was_lost_draws_nothing_twice(world, monkeypatch):
    c = world
    real, lost = image_server_api.start_job, []

    async def start(base, body):
        doc = await real(base, body)
        if not lost:
            lost.append(1)
            raise image_server_api.ServerError("The image server did not answer")
        return doc
    monkeypatch.setattr(image_server_api, "start_job", start)
    edit(c)
    until(lambda: images(c))
    assert len(c.fake.starts) == 2 and len(c.fake.jobs) == 1


def test_what_cannot_be_used_is_said_before_anything_is_drawn(world):
    c = world
    assert "does not fit" in edit(c, mask=url(painted((400, 600), (9, 9, 99, 99)))).json()["detail"]
    from app import image_edits
    assert "Paint over" in edit(c, mask=url(image_edits.png(Image.new("L", (600, 400), 0)))).json()["detail"]
    assert edit(c, reference=None).status_code == 422
    assert edit(c, provider="minimax").status_code in (409, 422)
    assert c.fake.starts == []


def test_openai_draws_the_painted_part(world, monkeypatch):
    c, sent = world, []

    def service(request):
        body = json.loads(request.content)
        sent.append((str(request.url), body))
        return httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(noise((1536, 1024))).decode()}]})
    monkeypatch.setattr(image_providers, "transport", httpx.MockTransport(service))
    image_providers.save_config({"provider": "openai", "api_key": "sk-test-not-a-key-0123456789"})
    source = next(s for s in c.get(BASE + "/edits").json()["sources"] if s["id"] == "openai")
    assert source["price_note"]
    assert edit(c, provider="openai").status_code == 200
    row = until(lambda: images(c))[0]
    address, body = sent[0]
    assert address.endswith("/images/edits") and body["size"] == "1536x1024" and row["provider"] == "openai"
    mask = Image.open(io.BytesIO(base64.b64decode(body["mask"]["image_url"].split(",")[1])))
    assert mask.size == (1536, 1024) and mask.getpixel((5, 5))[3] == 255 and mask.getpixel((448, 448))[3] == 0
    assert row["size"] == "600x400" and row["seed"] is None


def test_a_cleared_profile_leaves_no_picture_behind(world):
    from app import profiles_service
    root = world.studio._dir() / "edits"
    for n, owner in (("a" * 32, "p1"), ("b" * 32, "p2")):
        (root / n).mkdir(parents=True)
        (root / n / "job.json").write_text(json.dumps({"id": n, "owner": owner}))
        (root / n / "picture.png").write_bytes(PICTURE)
    profiles_service._drop_owned_edits("p1")
    assert [p.name for p in root.iterdir()] == ["b" * 32]


def test_only_a_chat_of_ones_own_says_how_its_bot_draws(world, monkeypatch):
    from types import SimpleNamespace as N

    from app import ownership
    c = world
    who = {"owner": None}

    async def get_thread(tid):
        return N(id=tid, bot_id="painter")

    async def thread_owner(tid):
        return who["owner"]
    monkeypatch.setattr(c.studio, "CTX", N(db=N(get_thread=get_thread, thread_owner=thread_owner),
                                           config=N(load_bots=lambda: [N(id="painter", image_workflow="mask-photo")])))

    def style():
        return c.post(BASE + "/edits/who", json={"reference": {"kind": "media", "url": "/media/x.png", "thread": "t1"}}).json()["style"]
    who["owner"] = ownership.protected_admin_id()
    assert style() == "photo"
    who["owner"] = "somebody-else"
    assert style() == ""
