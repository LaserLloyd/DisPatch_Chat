"""The image server's web API in Image Studio: its workflow list, the render
settings, its options and each profile's pins (mock transport only; nothing
here reaches a real server)."""
from __future__ import annotations

import asyncio
import base64
import json
from dataclasses import replace

import httpx
import pytest
from fastapi import HTTPException

from app import image_access, image_server_api, settings_store
from tests.test_image_jobs import _png

BASE = "/api/apps/imagestudio"
URL = "http://rig.example/mcp"
TOKEN = "ctl-test-TOKEN-0123456789"   # scrub-ok: test fixture
VENDOR = "renderhost"                 # the key a server names its own block with
PW = "pw-pass-1234"                   # scrub-ok: throwaway test password


def _err(status, code, message, headers=None):
    return httpx.Response(status, headers=headers or {}, json={
        "error": {"message": f"[{code}] {message}", "type": "invalid_request_error",
                  "param": None, "code": code}})


class FakeServer:
    """An image server with the web API: two picture workflows and a video one,
    a blocking render, and an options list whose presses need the control token."""

    def __init__(self):
        self.calls: list[tuple[str, str, str, dict | None]] = []
        self.pinned = False
        self.has_api = True
        self.render_answer: httpx.Response | None = None
        self.picture = _png(22_000)
        self.previews: dict | None = None

    def presses(self):
        return [c for c in self.calls if c[0] == "POST" and c[1].startswith("/api/options/")]

    def _model(self, name, **x):
        return {"id": name, "object": "model", "created": 1, "owned_by": VENDOR,
                "type": x.pop("type", "image"), "capabilities": ["text-to-image"], VENDOR: x}

    def _models(self):
        return {"object": "list", "data": [
            self._model("wf-a", display_name="Workflow A", description="General <b>purpose</b>.",
                        is_default=True, default_size="1024x1536",
                        aspect_ratios={"1:1": "1216x1216", "2:3": "1024x1536"},
                        defaults={"steps": 8, "cfg": 1.0},
                        preview_url="http://203.0.113.9:9/files/_previews/wf-a.png"),
            self._model("wf-b", display_name="Workflow B", aspect_ratios={},
                        preview_url="http://203.0.113.9:9/somewhere/else.png"),
            self._model("wf-video", type="video", display_name="A film"),
            self._model("bad/name", display_name="Not a workflow name"),
        ], VENDOR: {"read_timeout_s": 300, "max_n": 8, "options_url": "/api/options"}}

    def _option(self, oid, label, *, active=False, available=True, reason=None,
                interrupts=True, params=None, path=None, method="POST"):
        return {"id": oid, "object": "option", "type": "action", "group": oid.split(".")[0],
                "label": label, "description": f"{label}: what it does.",
                "state": {"active": active, "available": available, "reason": reason,
                          "invokable": False},
                "requires": "control", "interrupts_render": interrupts,
                "params": params or {"type": "object", "properties": {}},
                "invoke": {"method": method, "path": path or f"/api/options/{oid}"},
                VENDOR: {"action": "x"}}

    def _rows(self):
        fit = {"type": "object", "required": ["workflow"], "properties": {
            "workflow": {"type": "string", "description": "Workflow to fit the GPU to.",
                         "enum": ["wf-a", "wf-b"]}}}
        return [
            self._option("backend.free_memory", "Free memory", interrupts=False),
            self._option("gpu.pin.1x-card-a", "Run on card A", active=self.pinned,
                         available=not self.pinned,
                         reason="Already on this card set." if self.pinned else None),
            self._option("gpu.reset", "Reset to normal", active=not self.pinned,
                         available=self.pinned,
                         reason=None if self.pinned else "Already on the usual placement."),
            self._option("gpu.fit_workflow", "Fit GPU to a workflow", params=fit),
            # Rows this box must never offer or call:
            self._option("gpu.elsewhere", "Elsewhere", path="http://evil.example/api/options/x"),
            self._option("gpu.offroute", "Off route", path="/ui/api/control"),
            self._option("gpu.getter", "A GET", method="GET"),
            self._option("gpu.shape", "Needs a shape", params={
                "type": "object", "required": ["shape"],
                "properties": {"shape": {"type": "object"}}}),
        ]

    def _options(self):
        return {"object": "list", "data": self._rows(), VENDOR: {
            "refresh_after_s": 15, "invokable": False,
            "groups": {"gpu": "Where the server renders.", "backend": "Process control."},
            "status": {"can_render": True, "can_render_reason": None,
                       "gpu": {"index": 1, "name": "Card A"}}}}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        body = json.loads(request.content) if request.content else None
        self.calls.append((request.method, path, request.headers.get("authorization", ""), body))
        if not self.has_api:
            return httpx.Response(404, json={"detail": "Not Found"})
        if request.method == "GET" and path == "/v1/models":
            return httpx.Response(200, json=self._models())
        if request.method == "GET" and path == "/api/options":
            return httpx.Response(200, json=self._options())
        if request.method == "GET" and path == "/ui/api/previews" and self.previews is not None:
            return httpx.Response(200, json=self.previews)
        if request.method == "POST" and path == "/v1/images/generations":
            if self.render_answer is not None:
                return self.render_answer
            return httpx.Response(200, json={
                "created": 1, "data": [{"b64_json": base64.b64encode(self.picture).decode()}],
                "output_format": "png", "size": "1024x1536",
                VENDOR: {"job_id": "j1", "workflow": body["model"], "seeds": [4242],
                         "files_rel": ["x.png"],
                         "warnings": ["size mapped to the 2:3 ratio"]}})
        if request.method == "POST" and path.startswith("/api/options/"):
            if request.headers.get("authorization") != f"Bearer {TOKEN}":
                return _err(403, "not_privileged", "invoking needs the control token")
            oid = path.rsplit("/", 1)[1]
            if oid == "gpu.pin.1x-card-a":
                changed, self.pinned = not self.pinned, True
            elif oid == "gpu.reset":
                changed, self.pinned = self.pinned, False
            elif oid == "gpu.fit_workflow":
                changed = True
            else:
                return _err(409, "option_unavailable", "Free memory: nothing is loaded.")
            return httpx.Response(200, json={"ok": True, "id": oid, "action": "x",
                                             "changed": changed, "result": {"ok": True},
                                             "options": self._rows()})
        return httpx.Response(404, json={"detail": "Not Found"})


@pytest.fixture
def rig(world, monkeypatch):
    """An install with an image server that has the web API, an Owner, an Admin
    and a User who may both use the image server, and a User who may not."""
    import dispatch_app_imagestudio as studio
    fake = FakeServer()
    monkeypatch.setattr(image_server_api, "transport", httpx.MockTransport(fake))
    monkeypatch.setattr(studio, "SETTINGS", replace(
        studio.SETTINGS, image_server_url=URL, image_server_control_token=TOKEN))
    monkeypatch.setattr(studio, "_server_state", dict(studio._server_state, url="", v1=None))
    monkeypatch.setattr(studio, "_options_cache", {"url": "", "at": 0.0, "doc": None})
    monkeypatch.setattr(studio, "_workflows", [])
    owner = world.create_owner()
    ada_id = world.person(owner, "Ada", "admin", password=PW)["id"]
    uma_id = world.person(owner, "Uma", "user", pin="1357")["id"]
    world.person(owner, "Ned", "user", pin="2468")
    settings_store.set_many({image_access.SERVER_PROFILES_KEY: [ada_id, uma_id]})
    people = {}
    for name, how in (("Ada", {"password": PW}), ("Uma", {"pin": "1357"}), ("Ned", {"pin": "2468"})):
        c = world.client()
        assert world.login(c, name=name, **how).status_code == 200
        people[name] = c

    class Rig:
        pass
    r = Rig()
    r.fake, r.studio, r.owner = fake, studio, owner
    r.ada, r.uma, r.ned = people["Ada"], people["Uma"], people["Ned"]
    return r


# ---- the workflow list ------------------------------------------------------- #

def test_workflows_come_from_the_web_api_with_their_own_ratios_and_default(rig):
    r = rig.owner.get(BASE + "/workflows")
    assert r.status_code == 200, r.text
    doc = r.json()
    rows = {w["name"]: w for w in doc["workflows"]}
    assert list(rows) == ["wf-a", "wf-b"]            # no video, no unusable name
    a = rows["wf-a"]
    assert a["display_name"] == "Workflow A" and a["is_default"] is True
    assert a["ratios"] == ["1:1", "2:3"] and a["sizes"]["2:3"] == "1024x1536"
    assert a["default_size"] == "1024x1536" and a["steps"] == 8 and a["cfg"] == 1.0
    # A preview is a PATH under the picture area, whatever host the server wrote.
    assert a["thumb"] == "/files/_previews/wf-a.png"
    assert rows["wf-b"]["thumb"] == "" and rows["wf-b"]["ratios"] == []
    assert doc["options"] is True
    assert doc["supports"] == {"reference": False, "optimizer": True, "seed": True,
                               "negative": True, "steps": True, "cfg": True,
                               "max_n": 10, "batch": False}
    assert "203.0.113.9" not in r.text and "rig.example" not in r.text


def test_a_small_thumbnail_from_the_preview_list_replaces_the_full_size_preview(rig):
    rig.fake.previews = {"previews": [
        {"workflow": "wf-a", "thumb": "/ui/api/image?f=_previews/wf-a.png&w=384", "state": "ready"},
        {"workflow": "wf-b", "thumb": "http://evil.example/x.png", "stale": True},
        {"workflow": "wf-unknown", "thumb": "/files/x.png"}]}
    rows = {w["name"]: w for w in rig.owner.get(BASE + "/workflows").json()["workflows"]}
    assert rows["wf-a"]["thumb"] == "/ui/api/image?f=_previews/wf-a.png&w=384"
    assert rows["wf-a"]["state"] == "ready"
    assert rows["wf-b"]["thumb"] == "" and rows["wf-b"]["stale"] is True
    assert list(rows) == ["wf-a", "wf-b"]


def test_state_follows_what_the_server_said(rig):
    row = lambda: next(p for p in rig.owner.get(BASE + "/state").json()["providers"]   # noqa: E731
                       if p["id"] == "workflows")
    assert row()["supports"]["seed"] is False          # not asked yet
    rig.owner.get(BASE + "/workflows")
    got = row()
    assert got["supports"]["seed"] is True and got["supports"]["negative"] is True
    assert got["models"] == ["wf-a", "wf-b"]


def test_an_older_server_keeps_the_old_lists_and_the_job_queue(rig, monkeypatch):
    rig.fake.has_api = False

    async def gallery(path):
        return ({"workflows": [{"name": "wf-old", "display_name": "Old"}]}
                if path.endswith("/meta") else {"previews": []})

    async def render(prompt, workflow, ratio):
        return [_png(21_000)]

    monkeypatch.setattr(rig.studio, "_gallery_get", gallery)
    monkeypatch.setattr(rig.studio, "_render_server", render)
    doc = rig.owner.get(BASE + "/workflows").json()
    assert [w["name"] for w in doc["workflows"]] == ["wf-old"]
    assert "supports" not in doc and "options" not in doc
    assert rig.owner.get(BASE + "/server-options").json() == {"available": False}
    r = rig.owner.post(f"{BASE}/generate", json={"prompt": "a kettle", "provider": "workflows",
                                                 "model": "wf-old", "ratio": "1:1"})
    assert r.status_code == 200, r.text
    assert not [c for c in rig.fake.calls if c[1] == "/v1/images/generations"]


# ---- one render --------------------------------------------------------------- #

def test_a_render_carries_every_setting_and_never_the_control_token(rig):
    rig.owner.get(BASE + "/workflows")
    r = rig.owner.post(f"{BASE}/generate", json={
        "prompt": "a lighthouse at dusk", "provider": "workflows", "model": "wf-a",
        "ratio": "2:3", "seed": 7, "optimizer": True,
        "negative": " fog ", "steps": 12, "cfg": 2.5})
    assert r.status_code == 200, r.text
    sent = next(c for c in rig.fake.calls if c[1] == "/v1/images/generations")
    assert sent[3] == {"model": "wf-a", "prompt": "a lighthouse at dusk", "n": 1,
                       "response_format": "b64_json", "priority": 1, "aspect_ratio": "2:3",
                       "negative_prompt": "fog", "seed": 7, "steps": 12, "cfg_scale": 2.5,
                       "enhance": True, "client": "dispatch-image-studio"}
    assert all(c[2] == "" for c in rig.fake.calls)       # no token on a list or a render
    out = r.json()
    assert out["notes"] == ["size mapped to the 2:3 ratio"]
    img = out["images"][0]
    assert img["size"] == "1024x1536" and img["seed"] == 4242     # what the server used
    assert img["negative"] == "fog" and img["steps"] == 12 and img["cfg"] == 2.5
    last = rig.owner.get(BASE + "/last").json()["last"]
    assert (last["negative"], last["steps"], last["cfg"]) == ("fog", "12", "2.5")


def test_a_ratio_the_workflow_does_not_name_goes_as_a_size_and_none_when_it_has_one_size(rig):
    rig.owner.get(BASE + "/workflows")
    for model, ratio in (("wf-a", "16:9"), ("wf-b", "16:9")):
        r = rig.owner.post(f"{BASE}/generate", json={
            "prompt": "a kettle", "provider": "workflows", "model": model, "ratio": ratio})
        assert r.status_code == 200, r.text
    a, b = [c[3] for c in rig.fake.calls if c[1] == "/v1/images/generations"]
    assert a["size"] == "2048x1152" and "aspect_ratio" not in a
    assert "size" not in b and "aspect_ratio" not in b
    assert "seed" not in a and "negative_prompt" not in a and "enhance" not in a


def test_the_first_generate_after_a_restart_asks_the_server_which_api_it_has(rig):
    r = rig.owner.post(f"{BASE}/generate", json={
        "prompt": "a kettle", "provider": "workflows", "model": "wf-a", "ratio": "1:1"})
    assert r.status_code == 200, r.text
    assert [c[1] for c in rig.fake.calls] == ["/v1/models", "/v1/images/generations"]


def test_an_unknown_workflow_is_refused_before_any_render(rig):
    rig.owner.get(BASE + "/workflows")
    r = rig.owner.post(f"{BASE}/generate", json={
        "prompt": "a kettle", "provider": "workflows", "model": "wf-gone", "ratio": "1:1"})
    assert r.status_code == 422
    assert not [c for c in rig.fake.calls if c[1] == "/v1/images/generations"]


@pytest.mark.parametrize("answer, status, needle", [
    (_err(503, "gpu_leased", "another tenant holds the cards", {"Retry-After": "40"}),
     409, "Try again in about 40 seconds"),
    (_err(400, "insufficient_vram", "this workflow needs 30 GB"), 422, "fits the GPU"),
    (_err(429, "client_quota", "over the limit", {"Retry-After": "5"}), 429, "over the limit"),
    (httpx.Response(200, json={"created": 1, "data": [{"b64_json": base64.b64encode(
        b"<html>not a picture</html>").decode()}]}), 502, "not a picture"),
    (httpx.Response(200, json={"created": 1, "data": []}), 502, "no picture"),
])
def test_a_refused_render_says_why_and_stores_nothing(rig, answer, status, needle):
    rig.owner.get(BASE + "/workflows")
    rig.fake.render_answer = answer
    r = rig.owner.post(f"{BASE}/generate", json={
        "prompt": "a kettle", "provider": "workflows", "model": "wf-a", "ratio": "1:1"})
    assert r.status_code == status, r.text
    assert needle in r.json()["detail"]
    assert "[" not in r.json()["detail"]                 # the server's code prefix is not shown
    assert rig.owner.get(BASE + "/images").json()["images"] == []
    assert rig.owner.get(BASE + "/state").json()["in_flight"] == 0   # the slot came back


# ---- the options -------------------------------------------------------------- #

def test_the_options_list_is_shaped_for_the_page_and_holds_no_address_or_token(rig):
    r = rig.owner.get(BASE + "/server-options")
    assert r.status_code == 200, r.text
    doc = r.json()
    assert doc["available"] is True and doc["can_invoke"] is True and doc["invoke_note"] == ""
    # The group this page knows first; rows the box must not call are gone.
    assert [o["id"] for o in doc["rows"]] == [
        "gpu.pin.1x-card-a", "gpu.reset", "gpu.fit_workflow", "backend.free_memory"]
    assert [g["id"] for g in doc["groups"]] == ["gpu", "backend"]
    assert doc["groups"][0]["description"] == "Where the server renders."
    reset = doc["rows"][1]
    assert reset == {"id": "gpu.reset", "group": "gpu", "label": "Reset to normal",
                     "description": "Reset to normal: what it does.", "active": True,
                     "available": False, "reason": "Already on the usual placement.",
                     "interrupts": True, "params": []}
    assert doc["rows"][2]["params"] == [{
        "name": "workflow", "label": "Workflow to fit the GPU to.", "type": "string",
        "required": True, "choices": ["wf-a", "wf-b"]}]
    assert doc["status"] == {"can_render": True, "reason": "", "gpu": "Card A"}
    assert doc["refresh_s"] == 15 and doc["pins"] == [] and doc["pins_max"] == 12
    for secret in (TOKEN, "rig.example", "/api/options", "evil.example"):
        assert secret not in r.text


def test_who_may_see_and_who_may_press(rig):
    assert rig.ned.get(BASE + "/server-options").status_code == 403      # not ticked
    assert rig.ned.put(BASE + "/server-options/pins", json={"ids": []}).status_code == 403
    assert rig.ned.post(BASE + "/server-options/invoke", json={"id": "gpu.reset"}).status_code == 403
    uma = rig.uma.get(BASE + "/server-options").json()                   # ticked, a User
    assert uma["can_invoke"] is False and "manages connections" in uma["invoke_note"]
    assert rig.uma.post(BASE + "/server-options/invoke",
                        json={"id": "gpu.pin.1x-card-a"}).status_code == 403
    assert rig.ada.get(BASE + "/server-options").json()["can_invoke"] is True   # an Admin
    assert world_anonymous_is_refused(rig)
    assert rig.fake.presses() == []                      # nobody refused here reached the server


def world_anonymous_is_refused(rig) -> bool:
    import dispatch_app_imagestudio  # noqa: F401  (the app is mounted)
    from fastapi.testclient import TestClient
    anon = TestClient(rig.owner.app, base_url="http://testserver")
    return (anon.get(BASE + "/server-options").status_code in (401, 403)
            and anon.post(BASE + "/server-options/invoke",
                          json={"id": "gpu.reset"}).status_code in (401, 403))


def test_a_press_sends_the_token_to_the_listed_path_and_answers_the_fresh_list(rig):
    r = rig.ada.post(BASE + "/server-options/invoke", json={"id": "gpu.pin.1x-card-a"})
    assert r.status_code == 200, r.text
    doc = r.json()
    assert doc["ok"] is True and doc["changed"] is True and doc["label"] == "Run on card A"
    rows = {o["id"]: o for o in doc["rows"]}
    assert rows["gpu.pin.1x-card-a"]["active"] is True and rows["gpu.reset"]["available"] is True
    assert rig.fake.presses() == [
        ("POST", "/api/options/gpu.pin.1x-card-a", f"Bearer {TOKEN}", {"params": {}})]
    assert TOKEN not in r.text
    # Pressing what is already so is a quiet no-op.
    again = rig.ada.post(BASE + "/server-options/invoke", json={"id": "gpu.pin.1x-card-a"}).json()
    assert again["ok"] is True and again["changed"] is False


def test_a_press_is_looked_up_in_the_servers_own_list(rig):
    for bad in ("gpu.nope", "gpu.elsewhere", "gpu.offroute", "gpu.getter", "../v1/models"):
        r = rig.owner.post(BASE + "/server-options/invoke", json={"id": bad})
        assert r.status_code == 404, (bad, r.text)
    assert rig.fake.presses() == []


def test_settings_are_checked_against_what_the_option_declares(rig):
    post = lambda params: rig.owner.post(BASE + "/server-options/invoke",   # noqa: E731
                                         json={"id": "gpu.fit_workflow", "params": params})
    assert post(None).status_code == 422                       # required
    assert post({"workflow": "wf-zzz"}).status_code == 422     # not one of its choices
    assert post({"workflow": 3}).status_code == 422            # wrong type
    assert post({"workflow": "wf-a", "gpu": "0"}).status_code == 422   # not declared
    assert rig.fake.presses() == []
    assert post({"workflow": "wf-a"}).status_code == 200
    assert rig.fake.presses()[0][3] == {"params": {"workflow": "wf-a"}}


def test_a_refusal_from_the_server_is_shown_in_its_own_words(rig):
    r = rig.owner.post(BASE + "/server-options/invoke", json={"id": "backend.free_memory"})
    assert r.status_code == 409 and r.json()["detail"] == "Free memory: nothing is loaded."


def test_without_a_token_the_list_says_so_and_a_press_is_refused_plainly(rig, monkeypatch):
    monkeypatch.setattr(rig.studio, "SETTINGS", replace(
        rig.studio.SETTINGS, image_server_control_token=""))
    doc = rig.owner.get(BASE + "/server-options").json()
    assert doc["can_invoke"] is False and "control token is not set" in doc["invoke_note"]
    r = rig.owner.post(BASE + "/server-options/invoke", json={"id": "gpu.reset"})
    assert r.status_code == 403 and "control token" in r.json()["detail"]
    assert rig.fake.presses()[0][2] == ""


def test_a_server_that_does_not_answer_is_a_502(rig, monkeypatch):
    def down(request):
        raise httpx.ConnectError("refused")
    monkeypatch.setattr(image_server_api, "transport", httpx.MockTransport(down))
    assert rig.owner.get(BASE + "/server-options").status_code == 502
    assert rig.owner.post(BASE + "/server-options/invoke",
                          json={"id": "gpu.reset"}).status_code == 502


# ---- pins ---------------------------------------------------------------------- #

def test_pins_are_each_profiles_own(rig):
    r = rig.ada.put(BASE + "/server-options/pins",
                    json={"ids": ["gpu.pin.1x-card-a", "gpu.reset"]})
    assert r.status_code == 200 and r.json() == {"pins": ["gpu.pin.1x-card-a", "gpu.reset"]}
    assert rig.ada.get(BASE + "/server-options").json()["pins"] == ["gpu.pin.1x-card-a", "gpu.reset"]
    assert rig.owner.get(BASE + "/server-options").json()["pins"] == []
    # A User who may not press may still keep pins; an id no longer offered may stay.
    assert rig.uma.put(BASE + "/server-options/pins", json={"ids": ["gpu.gone"]}).status_code == 200
    assert rig.uma.get(BASE + "/server-options").json()["pins"] == ["gpu.gone"]
    assert rig.ada.put(BASE + "/server-options/pins", json={"ids": []}).json() == {"pins": []}


@pytest.mark.parametrize("ids", [
    ["Gpu.Reset"], ["gpu.reset", "gpu.reset"], ["../x"], [""], ["a" * 97],
    [f"gpu.o{i}" for i in range(13)], [3],
])
def test_pins_take_option_ids_only(rig, ids):
    assert rig.owner.put(BASE + "/server-options/pins", json={"ids": ids}).status_code == 422
    assert rig.owner.get(BASE + "/server-options").json()["pins"] == []


# ---- the form ------------------------------------------------------------------ #

def test_the_draft_keeps_the_image_server_settings(rig):
    form = {"provider": "workflows", "model": "wf-a", "prompt": "a kettle", "ratio": "2:3",
            "seed": "7", "n": 2, "optimizer": True, "negative": "fog", "steps": "12",
            "cfg": "2.5", "rev": 1}
    assert rig.owner.put(BASE + "/draft", json=form).status_code == 200
    got = rig.owner.get(BASE + "/draft").json()["draft"]
    assert (got["negative"], got["steps"], got["cfg"]) == ("fog", "12", "2.5")
    assert rig.owner.put(BASE + "/draft", json={**form, "negative": "x" * 1001,
                                                "rev": 2}).status_code == 422


# ---- the client's own reading of a server answer -------------------------------- #

def test_the_vendor_block_is_found_by_shape_not_by_name():
    row = {"id": "wf", "owned_by": "anyname", "type": "image",
           "anyname": {"display_name": "Named by owned_by"}, "other": {"display_name": "no"}}
    assert image_server_api.workflow_rows({"data": [row]})[0]["display_name"] == "Named by owned_by"
    row = {"id": "wf", "type": "image", "whatever": {"display_name": "First object"}}
    assert image_server_api.workflow_rows({"data": [row]})[0]["display_name"] == "First object"
    assert image_server_api.workflow_rows({"data": [{"id": "wf"}]})[0]["display_name"] == "wf"
    assert image_server_api.workflow_rows("junk") == [] and image_server_api.option_rows(None) == []


def test_server_text_is_one_bounded_plain_line():
    rows = image_server_api.option_rows([{
        "id": "gpu.x", "label": "L" * 500, "description": "a\n\tb\x00c",
        "state": {"available": False, "reason": "r" * 900},
        "invoke": {"method": "POST", "path": "/api/options/gpu.x"}}])
    assert len(rows[0]["label"]) == 80 and rows[0]["description"] == "a b c"
    assert len(rows[0]["reason"]) == 300


def test_the_render_wait_is_what_the_server_says_within_bounds():
    facts = lambda v: image_server_api.server_facts({"x": {"read_timeout_s": v}})   # noqa: E731
    assert facts(300)["read_timeout_s"] == 300
    assert facts(5)["read_timeout_s"] == image_server_api.READ_TIMEOUT_MIN_S
    assert facts(5000)["read_timeout_s"] == image_server_api.READ_TIMEOUT_MAX_S
    assert facts("soon")["read_timeout_s"] == image_server_api.READ_TIMEOUT_DEFAULT_S


@pytest.mark.parametrize("ctype,ok", [("image/png", True), ("image/webp; q=1", True),
                                      ("image/svg+xml", False), ("text/html", False)])
def test_a_thumbnail_is_a_picture_that_cannot_run_script(monkeypatch, ctype, ok):
    """The bytes are served from DisPatch's own origin, where an SVG opened as a page would run
    its script as the signed-in person."""
    import dispatch_app_imagestudio as studio

    async def answer(self, request):
        return httpx.Response(200, headers={"content-type": ctype}, content=b"x", request=request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", answer)
    monkeypatch.setattr(studio, "_gallery_base", lambda: "http://rig.example")
    if ok:
        assert asyncio.run(studio._gallery_bytes("/files/a")) == (b"x", ctype.split(";")[0])
    else:
        with pytest.raises(HTTPException) as e:
            asyncio.run(studio._gallery_bytes("/files/a"))
        assert e.value.status_code == 502
