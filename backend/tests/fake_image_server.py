"""A stand-in for an image server with typed workflows: the calls Image Studio's edits make, with
the answers in the shape of a real one. It draws at once or slowly, keeps its jobs in a file (so it
"survives" a restart as the real one does) and paints the WHOLE picture over, so that only what
DisPatch puts back can be the original.

In a test: ``httpx.ASGITransport(app=FakeImageServer(folder))``. By hand:
``python fake_image_server.py <folder> <port> [seconds a drawing takes] [a workflow to refuse]``.
"""
from __future__ import annotations

import base64
import io
import json
import sys
import time
import uuid
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse
from starlette.routing import Route

ACCEPTS = ["upload_id", "base64", "path", "url"]
PROMPT = {"name": "prompt", "type": "text", "required": True, "multiline": True}
SEED = {"name": "seed", "type": "seed", "required": False, "default": -1}


def model(name: str) -> dict:
    return {"name": "model", "type": "model", "required": False, "default": name, "folder": "diffusion_models"}


def workflow(wid: str, kind: str, title: str, says: str, *inputs: dict) -> dict:
    return {"id": wid, "object": "workflow", "kind": kind, "output": "image", "display_name": title,
            "description": says, "runnable": True, "problems": [], "learned": [], "inputs": list(inputs)}


WORKFLOWS = [
    workflow("plain", "t2i", "Plain pictures", "Detailed realistic photo shots", PROMPT, SEED),
    workflow("mask-drawn", "inpaint", "Masked edit", "Repaint what the mask covers in a drawn picture.", PROMPT,
             {"name": "image", "type": "image", "required": True, "accepts": ACCEPTS, "mode": "base64"},
             {"name": "mask", "type": "mask", "required": True, "accepts": ACCEPTS, "match": "image",
              "description": "A picture the same size as `image`: white where it should be repainted, black elsewhere."},
             {"name": "denoise", "type": "float", "required": False, "default": 0.6, "min": 0.0, "max": 1.0},
             SEED, model("drawn.safetensors")),
    workflow("mask-photo", "inpaint", "Inpaint, photo realistic", "Redraws the area around the mask.",
             {"name": "image", "type": "image", "required": True, "accepts": ACCEPTS, "mode": "upload"},
             {"name": "mask", "type": "mask", "required": False, "accepts": ACCEPTS, "match": "image",
              "description": "White = repaint. Without it the picture's own alpha is the mask."},
             PROMPT, SEED, {"name": "context", "type": "int", "required": False, "default": 256},
             model("photo.safetensors")),
    workflow("by-words", "edit", "Edit by instruction", "Change one thing in a picture, no mask.", PROMPT,
             {"name": "images", "type": "images", "required": True, "min": 1, "max": 3, "accepts": ACCEPTS, "fit": "cropped"},
             SEED, {"name": "custom_size", "type": "bool", "required": False, "default": False},
             {"name": "width", "type": "int", "required": False, "default": 1328},
             {"name": "height", "type": "int", "required": False, "default": 752}, model("words.safetensors")),
]


class FakeImageServer:
    def __init__(self, folder: Path, seconds: float = 0.0) -> None:
        self.folder, self.seconds = Path(folder), seconds
        self.folder.mkdir(parents=True, exist_ok=True)
        self.workflows = json.loads(json.dumps(WORKFLOWS))
        self.missing: set[str] = set()              # model files that are not there
        self.refuses: set[str] = set()              # workflows that are refused for another reason
        self.says_files = True                      # whether it lists its model files
        self.starts: list[dict] = []                # the bodies of POST /v1/jobs
        self.waiting = 0.0                          # seconds a job waits for a card first
        book = self.folder / "jobs.json"
        self.jobs: dict[str, dict] = json.loads(book.read_text()) if book.exists() else {}
        self.app = Starlette(routes=[
            Route("/v1/models", self.models), Route("/v1/workflows", self.listed), Route("/ui/api/catalog", self.catalog), Route("/v1/jobs", self.recent),
            Route("/v1/jobs", self.start, methods=["POST"]), Route("/v1/jobs/{id}", self.look),
            Route("/v1/jobs/{id}/cancel", self.cancel, methods=["POST"]), Route("/files/{name:path}", self.file)])

    async def __call__(self, scope, receive, send):
        await self.app(scope, receive, send)

    async def models(self, _r: Request):
        rows = [{"id": w["id"], "object": "model", "owned_by": "server", "type": "image",
                 "server": {"display_name": w["display_name"], "description": w["description"], "media": "image",
                            "aspect_ratios": {"1:1": "1024x1024"}, "defaults": {}}}
                for w in self.workflows if w["kind"] == "t2i"]
        return JSONResponse({"object": "list", "data": rows, "server": {"read_timeout_s": 300}})

    async def listed(self, _r: Request):
        return JSONResponse({"object": "list", "data": self.workflows, "kinds": ["t2i", "edit", "inpaint"]})

    async def catalog(self, _r: Request):
        there = [i["default"] for w in self.workflows for i in w["inputs"] if i["type"] == "model" and i["default"] not in self.missing]
        return JSONResponse({"available": self.says_files, "folders": {"diffusion_models": there} if self.says_files else {}})

    async def recent(self, _r: Request):
        rows = sorted(self.jobs.values(), key=lambda j: j["created"], reverse=True)
        return JSONResponse({"object": "list", "waiting": [], "data": [self.view(j) for j in rows]})

    async def start(self, r: Request):
        body = await r.json()
        self.starts.append(body)
        key = body.get("idempotency_key")
        old = next((j for j in self.jobs.values() if key and j["key"] == key), None)
        if old:
            return JSONResponse(self.view(old), 202)
        w = next((w for w in self.workflows if w["id"] == body.get("workflow")), None)
        if w is None:
            return self.no(404, "workflow_not_found", "no such workflow")
        names = {i["name"]: i for i in w["inputs"]}
        for name in body["inputs"]:
            if name not in names:
                return self.no(400, "unknown_input", f"{name} is not an input of this workflow")
        given = body["inputs"].get("image") or (body["inputs"].get("images") or [None])[0]
        mask = body["inputs"].get("mask")
        size = Image.open(io.BytesIO(base64.b64decode(given["base64"]))).size
        if mask and Image.open(io.BytesIO(base64.b64decode(mask["base64"]))).size != size:
            return self.no(400, "invalid_media", "the mask is not the size of the picture")
        jid = uuid.uuid4().hex[:12]
        j = {"id": jid, "key": key, "workflow": w["id"], "created": time.time(), "state": "queued", "code": "", "error": "",
             "client": body.get("client"), "seed": body["inputs"].get("seed"), "ended": 0.0,
             "ready_at": time.time() + self.waiting}
        if names.get("model", {}).get("default") in self.missing:
            j.update(state="failed", code="comfy_rejected", ended=time.time(),
                     error="[comfy_rejected] The graph was refused: Value not in list: 'x' not in (list of length 3)")
        elif w["id"] in self.refuses:
            j.update(state="failed", code="comfy_rejected", ended=time.time(), error="[comfy_rejected] A node needs another input")
        else:
            self.draw(j, given["base64"], mask["base64"] if mask else "", size)
        self.jobs[jid] = j
        self.keep()
        return JSONResponse(self.view(j), 202)

    def draw(self, j: dict, picture: str, mask: str, size) -> None:
        """All of it in other colours, and where the mask is a round thing that was not there."""
        im = ImageOps.invert(Image.open(io.BytesIO(base64.b64decode(picture))).convert("RGB"))
        box = Image.open(io.BytesIO(base64.b64decode(mask))).convert("L").getbbox() if mask else None
        x0, y0, x1, y1 = box or (size[0] // 4, size[1] // 4, 3 * size[0] // 4, 3 * size[1] // 4)
        d = ImageDraw.Draw(im)
        d.rectangle((x0 - 8, y0 - 8, x1 + 8, y1 + 8), fill=(250, 214, 80))
        d.ellipse((x0 + 4, y0 + 4, x1 - 4, y1 - 4), fill=(220, 40, 60), outline=(120, 0, 20), width=4)
        im.save(self.folder / f"{j['id']}.png")

    def view(self, j: dict) -> dict:
        now, percent = time.time(), None
        if j["state"] in ("queued", "running"):
            went = now - j["ready_at"]
            if went >= self.seconds:
                j.update(state="done", ended=now)
                self.keep()
            elif went >= 0:
                j["state"], percent = "running", round(100 * went / self.seconds, 1)
        done = j["state"] in ("done", "failed", "cancelled")
        name = f"{j['id']}.png"
        return {"id": j["id"], "job_id": j["id"], "object": "job", "workflow": j["workflow"], "state": j["state"],
                "done": done, "queue_position": None, "client": j["client"],
                "progress": {"percent": percent, "overall_percent": percent} if percent is not None else None,
                "waiting": {"position": 2, "of": 3, "code": "gpu_leased"} if j["state"] == "queued" else None,
                "finished_at": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(j["ended"])) if done else "",
                "error": j["error"], "error_code": j["code"], "warnings": [], "seeds": [j["seed"]],
                "outputs": [{"kind": "image", "files_rel": name, "url": f"/files/{name}", "mime": "image/png"}]
                if j["state"] == "done" else []}

    async def look(self, r: Request):
        j = self.jobs.get(r.path_params["id"])
        return JSONResponse(self.view(j)) if j else self.no(404, "job_not_found", "no such job")

    async def cancel(self, r: Request):
        j = self.jobs.get(r.path_params["id"])
        if j is None:
            return self.no(404, "job_not_found", "no such job")
        if self.view(j)["state"] in ("queued", "running"):
            j.update(state="cancelled", code="cancelled", error="[cancelled] Cancelled by request.", ended=time.time())
            self.keep()
        return JSONResponse(self.view(j))

    async def file(self, r: Request):
        return FileResponse(self.folder / Path(r.path_params["name"]).name)

    def keep(self) -> None:
        (self.folder / "jobs.json").write_text(json.dumps(self.jobs))

    @staticmethod
    def no(status: int, code: str, says: str):
        return JSONResponse({"error": {"message": f"[{code}] {says}", "code": code}}, status)


if __name__ == "__main__":
    import uvicorn
    fake = FakeImageServer(Path(sys.argv[1]), float(sys.argv[3]) if len(sys.argv) > 3 else 0.0)
    fake.waiting = fake.seconds / 2
    if len(sys.argv) > 4:                           # refuse this workflow, and do not say which files are there
        fake.refuses, fake.says_files = {sys.argv[4]}, False
    uvicorn.run(fake, host="127.0.0.1", port=int(sys.argv[2]), log_level="warning")
