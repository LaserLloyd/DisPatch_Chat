#!/usr/bin/env python3
"""Who comes first on a shared GPU server, seen from the server's side.

A fake GPU server (chat completions, a lease book, the image server's MCP tools) and two fake command
line tools record what a scratch DisPatch (_scratch.py, invented data) sends while a person types in a
headless browser and a program posts with the API key:

    typed       a picture in the reply to a typed message is priority 1; the model call says who we are
    program     a program's post is 3, its /api/image-jobs without a priority is 2
    refill      the room-making before a pool picture unloads the background model only (not the one
                the page just chatted with, loaded as background too), and the Test button's picture
                is priority 1

    cd backend && uv run --with playwright python ../tests/e2e/rig_priority.py

Nothing here talks to a real GPU server. Exit 1 when a check fails.
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _scratch import DEFAULT_DATA_ROOT, LLMStub, Scratch, _StubHandler, find_headless_shell, free_port  # noqa: E402

PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000" "1f15c489"
                    "0000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082")

GPU_CLI = """#!{py}
import json, sys
log, state = {log!r}, {state!r}
a = sys.argv[1:]
open(log, "a").write(json.dumps(a) + "\\n")
gone = open(state).read().split() if __import__("os").path.exists(state) else []
rows = [("e2e-stub-model", 3), ("companion", 1), ("agent-work", 2), ("shelf-filler", 3), ("no-tier", None)]
if a[0] == "status":
    print(json.dumps({{"gpus": [{{"index": 0, "free_bytes": 20e9 if gone else 2e9}}], "loaded": [
        {{"model_id": m, "active_requests": 0, **({{"priority": p}} if p else {{}})}} for m, p in rows if m not in gone]}}))
elif a[1] == "settings":
    print(json.dumps({{"pinned": False}}))
elif a[1] == "unload":
    open(state, "a").write(a[-1] + "\\n")
    print(json.dumps({{"unloaded": True}}))
"""

IMAGE_CLI = """#!{py}
import json, sys, pathlib
a = sys.argv[1:]
open({log!r}, "a").write(json.dumps(a) + "\\n")
if a == ["--status"]:
    print(json.dumps({{"comfy": {{"running": False, "gpu_selected": 0}}, "idle_unload": {{"minutes": 5}}}}))
else:
    out = pathlib.Path(a[a.index("--output") + 1]) / "made.png"
    out.write_bytes(bytes.fromhex({png!r}) + b"\\0" * 20000)
    print(json.dumps({{"status": "ok", "files": [str(out)]}}))
"""


class Rig(_StubHandler):
    """The LLM stub plus a lease book and the image server's MCP endpoint; everything recorded."""

    chats: list[tuple[str, dict]] = []      # noqa: RUF012 - one server per run
    pictures: list[dict] = []               # noqa: RUF012

    def do_GET(self):
        if self.path.startswith("/api/leases"):
            return self._json(200, {"leases": []})
        return super().do_GET()

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n)
        if self.path.startswith("/mcp"):
            return self._mcp(json.loads(raw))
        if self.path.endswith("/chat/completions"):
            self.chats.append((self.headers.get("X-SF-Client", ""), json.loads(raw)))
        import io
        self.rfile = io.BufferedReader(io.BytesIO(raw))
        self.close_connection = True
        return super().do_POST()

    def _mcp(self, msg):
        out = {"jsonrpc": "2.0", "id": msg.get("id"), "result": {}}
        if msg["method"] == "tools/call":
            name, args = msg["params"]["name"], msg["params"]["arguments"]
            res = {"schema_version": 1, "can_render": True, "can_render_reason": "ready"}
            if name == "generate_image":
                self.pictures.append(args)
                res = {"job_id": f"job-{len(self.pictures)}"}
            elif name == "get_job":
                res = {"state": "running", "done": False}
            out["result"] = {"content": [{"type": "text", "text": json.dumps(res)}]}
        raw = f"event: message\ndata: {json.dumps(out)}\n\n".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("mcp-session-id", "fake")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


FAILED: list[str] = []


def check(name: str, ok: bool, detail: object = "") -> None:
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"   {detail}"), flush=True)
    if not ok:
        FAILED.append(name)


def until(what, seconds: float = 25):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if got := what():
            return got
        time.sleep(0.2)
    return what()


def tool(path: Path, text: str, **kw) -> str:
    path.write_text(text.format(py=sys.executable, **kw))
    path.chmod(0o755)
    return str(path)


def main() -> int:
    from playwright.sync_api import sync_playwright
    root = Path(os.environ.get("DISPATCH_E2E_DATA") or DEFAULT_DATA_ROOT)
    tools = root / "rig-tools"
    tools.mkdir(parents=True, exist_ok=True)
    gpu_log, img_log, state = tools / "gpu.log", tools / "img.log", tools / "gone"
    for f in (gpu_log, img_log, state):
        f.unlink(missing_ok=True)
    stub = LLMStub()
    stub._srv.RequestHandlerClass = Rig
    stub._srv.reply = "Here you are. [[pic:a blue teapot|the teapot]]"
    stub.start()
    host = stub.url.removesuffix("/v1")
    env = {"DISPATCH_IMAGE_SERVER_URL": host + "/mcp", "DISPATCH_GPU_LEASE_URL": host + "/api/leases",
           "DISPATCH_POOL_FREE_VRAM": "1",
           "DISPATCH_GPU_CLI": tool(tools / "gpu", GPU_CLI, log=str(gpu_log), state=str(state)),
           "DISPATCH_IMAGE_CLI": tool(tools / "img", IMAGE_CLI, log=str(img_log), png=PNG.hex())}
    with Scratch(free_port(18890, 18920), root / "rig-priority", fresh=True, stub=stub, env=env,
                 fake_voice=False) as s, sync_playwright() as p:
        s.seed()
        cfg = s.data / "config.yaml"
        s.stop()
        import yaml
        doc = yaml.safe_load(cfg.read_text())
        for b in doc["bots"]:
            b["image_jobs"] = True
        cfg.write_text(yaml.safe_dump(doc, allow_unicode=True, sort_keys=False))
        s.start()
        owner = s.api("Owner")
        bots = owner.ok("GET", "/api/bots")
        bots = bots.get("bots", bots) if isinstance(bots, dict) else bots
        atlas = next(b["id"] for b in bots if b["name"] == "Atlas")
        owner.ok("POST", "/api/threads", {"bot_id": atlas, "title": "Teapots"})

        browser = p.chromium.launch(executable_path=find_headless_shell())
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        ctx.add_cookies(owner.cookies_for_playwright(s.base))
        errors: list[str] = []
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
        pg.goto(s.base + "/", wait_until="domcontentloaded")
        pg.wait_for_selector("#bot-list .bot-btn", state="attached", timeout=60000)
        pg.wait_for_timeout(1000)
        for _ in range(5):
            card = pg.locator(".privacy-card-ok, .privacy-card-later").first
            if not card.is_visible():
                break
            card.click()
            pg.wait_for_timeout(250)
        pg.locator("#bot-list .bot-btn[aria-label='Atlas']").first.click()
        pg.locator("#threads .thread-item", has_text="Teapots").first.click()
        pg.wait_for_timeout(700)
        Rig.chats.clear()
        pg.locator("#input").fill("show me a teapot")
        pg.keyboard.press("Enter")
        got = until(lambda: Rig.pictures[:])
        check("typed: the picture is priority 1", [a["priority"] for a in got] == [1], got)
        check("typed: the model call names us", bool(Rig.chats) and Rig.chats[-1][0] == "dispatch-chat", Rig.chats[-1:])
        check("typed: the page shows the picture's placeholder",
              bool(until(lambda: pg.get_by_text(re.compile("Generating")).count(), 10)))

        program = s.machine()
        t2 = program.ok("POST", "/api/threads", {"bot_id": "main", "title": "From a program"})["id"]
        program.ok("POST", "/api/inject", {"thread_id": t2, "role": "assistant", "content": "[[pic:a kettle]] done"})
        got = until(lambda: Rig.pictures[1:])
        check("program: a posted marker is priority 3", [a["priority"] for a in got] == [3], got)
        t3 = program.ok("POST", "/api/threads", {"bot_id": "scribe", "title": "Another"})["id"]
        program.ok("POST", "/api/image-jobs", {"bot_id": "scribe", "thread_id": t3, "prompt": "a cup"})
        got = until(lambda: Rig.pictures[2:])
        check("program: an image job that says nothing is priority 2", [a["priority"] for a in got] == [2], got)

        code, out = owner.call("POST", "/api/pool-pictures/test", {
            "kind": "reactions", "bot_id": "main"}, timeout=60)
        gpu = [json.loads(x) for x in gpu_log.read_text().splitlines()] if gpu_log.exists() else []
        img = [json.loads(x) for x in img_log.read_text().splitlines()] if img_log.exists() else []
        unloads = [a[-1] for a in gpu if a[:2] == ["models", "unload"]]
        check("refill: only the background model was unloaded", unloads == ["shelf-filler"], (code, str(out)[:200], unloads))
        made = [a for a in img if "--output" in a]
        check("refill: the Test button's picture is priority 1",
              [a[a.index("--priority") + 1] for a in made] == ["1"], (code, str(out)[:300], img))
        check("no page errors", not errors, errors)
        browser.close()
    stub.stop()
    print("FAILED: " + ", ".join(FAILED) if FAILED else "all checks passed")
    return 1 if FAILED else 0


if __name__ == "__main__":
    raise SystemExit(main())
