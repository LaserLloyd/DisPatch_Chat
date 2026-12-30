"""Headless-Chromium drive of the picture viewer (ThemeForge's UIComponents.viewer through
js/gallery.js), the way people open it.

Image Studio is used three ways, and each is driven here:

    window   Studio on its own at /apps/imagestudio/ (the tool's "Open in a new window", or a
             tool set to open in a window): the page opens the viewer itself
    shell    Studio inside DisPatch (the tool window): the page asks the shell for its viewer
    chat     a picture in a conversation: the shell's viewer with the thread's pictures

A scratch instance (``_scratch.Scratch``) is seeded with invented content: twelve small
pictures drawn here (coloured fields with a number; square, wide, tall, a very wide and a very
tall one) written into the Owner's Studio gallery the way the app stores them (the media
folder + ``apps-data/imagestudio/images.jsonl``), and one chat thread with three pictures. No
image provider is called.

The checks (each one a claim measured in the browser; exit 1 on any failure):

    keys        ← / → step (mirrored in Arabic), + - 0 zoom, I opens the options, the counter
                and the spoken position follow, the arrows hide at the ends
    buttons     the side arrows, + / − / percentage, Options; every control is named
    wheel       wheel up zooms about the pointer, down zooms out, at fit size scrolling on down
                brings the options; a zoomed picture cannot be panned off the screen
    swipe       a finger moving sideways moves the picture with it and the next one settles in;
                past the last it springs back; zoomed in, a drag pans instead
    pinch       two fingers spreading zoom in (CDP touch points), double tap toggles zoom
    sheet       a finger moving up brings the options, pulling the sheet down puts it away,
                pulling the picture down closes the viewer
    back        Esc and Back close the sheet first, then the viewer, and never leave the page;
                the focus returns to the tile; the page's own Esc does not fire
    actions     Studio's own actions are in the sheet and run the page's own dialogs
    motion      with reduced motion nothing slides
    chat        the chat's viewer: every picture of the thread, the same controls
    tt          no Trusted Types report from the viewer in the shell

    cd backend && uv run --with playwright python ../tests/e2e/image_viewer.py --fresh \
        --data /var/tmp/dispatch-e2e-run --shots DIR

``--shots DIR`` also writes screenshots of the viewer (and its options) at phone, tablet and
desktop sizes and at the two separate-window sizes (480x720, 900x700), in light, dark and
high-contrast themes and in Arabic. Fixed argv only.
"""
from __future__ import annotations

import argparse
import json
import os
import struct
import sys
import time
import uuid
import zlib
from datetime import UTC, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _scratch import LLMStub, Scratch, find_headless_shell, free_port  # noqa: E402

# ----------------------------------------------------------------------------- pictures

SEG = {  # seven segments a..g for each digit
    "0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc", "5": "afgcd",
    "6": "afgedc", "7": "abc", "8": "abcdefg", "9": "abcdfg",
}


def png(w: int, h: int, bg: tuple, fg: tuple, text: str) -> bytes:
    """A w x h PNG: a coloured field, a lighter frame, and `text` in big seven-segment digits."""
    px = bytearray(bg * (w * h))

    def rect(x0, y0, x1, y1, col):
        x0, y0, x1, y1 = max(0, int(x0)), max(0, int(y0)), min(w, int(x1)), min(h, int(y1))
        for y in range(y0, y1):
            row = y * w
            for x in range(x0, x1):
                i = (row + x) * 3
                px[i:i + 3] = bytes(col)
    edge = max(4, min(w, h) // 30)
    frame = tuple(min(255, c + 70) for c in bg)
    rect(0, 0, w, edge, frame); rect(0, h - edge, w, h, frame)
    rect(0, 0, edge, h, frame); rect(w - edge, 0, w, h, frame)
    dh = min(h * 0.5, w * 0.8 / max(1, len(text)) * 1.6)
    dw = dh * 0.55
    t = max(3, dh / 9)
    x = (w - len(text) * (dw + t * 2)) / 2
    y = (h - dh) / 2
    for ch in text:
        segs = SEG.get(ch, "")
        if "a" in segs: rect(x, y, x + dw, y + t, fg)
        if "g" in segs: rect(x, y + dh / 2 - t / 2, x + dw, y + dh / 2 + t / 2, fg)
        if "d" in segs: rect(x, y + dh - t, x + dw, y + dh, fg)
        if "f" in segs: rect(x, y, x + t, y + dh / 2, fg)
        if "e" in segs: rect(x, y + dh / 2, x + t, y + dh, fg)
        if "b" in segs: rect(x + dw - t, y, x + dw, y + dh / 2, fg)
        if "c" in segs: rect(x + dw - t, y + dh / 2, x + dw, y + dh, fg)
        x += dw + t * 2
    raw = b"".join(b"\x00" + bytes(px[r * w * 3:(r + 1) * w * 3]) for r in range(h))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))


SHAPES = [(600, 600), (800, 450), (450, 800), (1600, 300), (300, 1600), (640, 480),
          (480, 640), (700, 700), (900, 400), (400, 900), (500, 500), (1200, 600)]
COLOURS = [(37, 99, 235), (220, 38, 38), (22, 163, 74), (217, 119, 6), (147, 51, 234), (8, 145, 178),
           (190, 24, 93), (71, 85, 105), (13, 148, 136), (202, 138, 4), (79, 70, 229), (234, 88, 12)]
PROMPTS = ["a blue square with the number one", "a red landscape field, number two", "a green portrait card, three",
           "a very wide amber banner, four", "a very tall purple ribbon, five", "a teal photo-sized card, six",
           "a pink portrait card, seven", "a slate square, eight", "a sea-green wide card, nine",
           "a mustard tall card, ten", "an indigo square, eleven", "an orange wide card, twelve"]


def seed_studio(s: Scratch) -> list[dict]:
    """Twelve pictures in the Owner's Image Studio gallery, stored the way the app stores them."""
    me = s.api("Owner").ok("GET", "/api/auth/me")
    owner = (me.get("profile") or {}).get("id") or me.get("profile_id") or me.get("id")
    assert owner, f"no profile id in /api/auth/me: {list(me)}"
    media = s.data / "media"
    media.mkdir(parents=True, exist_ok=True)
    ledger = s.data / "apps-data" / "imagestudio"
    ledger.mkdir(parents=True, exist_ok=True)
    rows = []
    base = datetime.now(UTC) - timedelta(hours=2)
    for i, ((w, h), col, prompt) in enumerate(zip(SHAPES, COLOURS, PROMPTS, strict=True)):
        iid = uuid.uuid4().hex
        (media / f"{iid}.png").write_bytes(png(w, h, col, (255, 255, 255), str(i + 1)))
        at = base + timedelta(minutes=i)
        rows.append({"id": iid, "url": f"/media/{iid}.png", "prompt": prompt, "provider": "minimax",
                     "model": "image-01", "ratio": f"{w}:{h}", "seed": 1000 + i, "optimizer": False,
                     "reference": False, "batch": "seed", "created_at": at.isoformat(timespec="seconds"),
                     "day": at.date().isoformat(), "owner_profile_id": owner})
    with (ledger / "images.jsonl").open("a", encoding="utf-8") as f:
        f.write("".join(json.dumps(r) + "\n" for r in rows))
    return rows


def upload(api, name: str, data: bytes) -> dict:
    boundary = uuid.uuid4().hex
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
            f"Content-Type: image/png\r\n\r\n").encode() + data + f"\r\n--{boundary}--\r\n".encode()
    return api.ok("POST", "/api/upload", raw=body, headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})


def seed_chat(s: Scratch) -> str:
    o = s.api("Owner")
    bl = o.ok("GET", "/api/bots")
    bl = bl.get("bots", bl) if isinstance(bl, dict) else bl
    atlas = next(b["id"] for b in bl if b.get("name") == "Atlas")
    tid = o.ok("POST", "/api/threads", {"bot_id": atlas, "title": "Viewer pictures"})["id"]
    for n, (w, h) in enumerate([(640, 480), (480, 640), (800, 400)], start=1):
        up = upload(o, f"chat-{n}.png", png(w, h, COLOURS[n], (255, 255, 255), str(20 + n)))
        o.ok("POST", f"/api/threads/{tid}/messages", {"role": "user", "content": f"Picture {n}\n\n![chat picture {n}]({up['url']})"})
    return tid


# ----------------------------------------------------------------------------- browser

TT_JS = """
window.__tt = [];
document.addEventListener('securitypolicyviolation', (e) => window.__tt.push(e.violatedDirective + ' ' + (e.sample || '').slice(0, 80)));
"""


class Run:
    def __init__(self, browser, s: Scratch, fails: list[str], shots: Path | None):
        self.browser, self.s, self.fails, self.shots = browser, s, fails, shots

    def check(self, cond, msg):
        if not cond:
            self.fails.append(msg)
            print("    FAIL", msg, flush=True)

    def page(self, *, w, h, touch=False, theme="daylight", lang="en", path="/apps/imagestudio/", reduce=False, before=None):
        ctx = self.browser.new_context(viewport={"width": w, "height": h}, device_scale_factor=1,
                                       is_mobile=touch, has_touch=touch,
                                       reduced_motion="reduce" if reduce else "no-preference")
        ctx.add_init_script(TT_JS)
        ctx.add_init_script(f"try{{localStorage.setItem('dispatch-lang','{lang}');localStorage.setItem('dispatch-palette','{theme}');"
                            "localStorage.setItem('dispatch-imagestudio-sort','oldest')}catch(e){}")
        ctx.add_cookies(self.s.api("Owner").cookies_for_playwright(self.s.base))
        if before:
            before(ctx)
        pg = ctx.new_page()
        pg.set_default_timeout(15000)
        pg.errors = []
        pg.on("pageerror", lambda e: pg.errors.append(str(e)[:200]))
        pg.goto(self.s.base + path)
        pg.wait_for_function("() => document.readyState === 'complete'")
        if path.startswith("/apps/imagestudio"):
            pg.wait_for_selector(".ui-gallery__tile .ui-gallery__pic", state="visible")
            pg.wait_for_timeout(500)
        return ctx, pg

    def shot(self, pg, name):
        if self.shots:
            pg.screenshot(path=str(self.shots / f"{name}.png"))

    # ---- helpers on the page ----
    @staticmethod
    def state(pg, frame=None):
        return pg.evaluate("""() => {
          const lb = document.querySelector('.ui-viewer');
          if (!lb) return null;
          const img = lb.querySelector('.ui-viewer-slide-cur .ui-viewer-media');
          const sheet = lb.querySelector('.ui-viewer-sheet');
          return {
            src: img && img.getAttribute('src'), alt: img && img.alt,
            zoom: lb.querySelector('.ui-viewer-zoom-label').textContent,
            counter: (lb.querySelector('.ui-viewer-counter') || {}).textContent || '',
            spoken: (lb.querySelector('[data-ui-live]') || {}).textContent || '',
            sheet: !sheet.hidden, prevHidden: (lb.querySelector('.ui-viewer-prev') || {}).hidden,
            nextHidden: (lb.querySelector('.ui-viewer-next') || {}).hidden,
            focusIn: lb.contains(document.activeElement), chrome: lb.classList.contains('ui-viewer-awake'),
            imgRect: img ? img.getBoundingClientRect().toJSON() : null,
            track: getComputedStyle(lb.querySelector('.ui-viewer-track')).transform,
            acts: [...lb.querySelectorAll('.ui-viewer-sheet .ui-viewer-act')].map((b) => b.textContent),
          };
        }""")

    def unnamed(self, pg):
        return pg.evaluate("""() => [...document.querySelectorAll('.ui-viewer button, .ui-viewer a')]
          .filter((b) => !(b.getAttribute('aria-label') || b.textContent.trim())).map((b) => b.className)""")

    def small_targets(self, pg):
        return pg.evaluate("""() => [...document.querySelectorAll('.ui-viewer button, .ui-viewer a')]
          .filter((b) => b.offsetParent !== null).map((b) => [b.className, b.getBoundingClientRect()])
          .filter(([, r]) => r.width < 44 || r.height < 44).map(([c, r]) => `${c} ${Math.round(r.width)}x${Math.round(r.height)}`)""")

    def touch(self, pg, cdp, kind, pts):
        cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [{"x": x, "y": y, "id": i} for i, (x, y) in enumerate(pts)]})

    def swipe(self, pg, cdp, x0, y0, x1, y1, steps=12, hold_ms=16, mid_check=None):
        self.touch(pg, cdp, "touchStart", [(x0, y0)])
        mid = None
        for k in range(1, steps + 1):
            self.touch(pg, cdp, "touchMove", [(x0 + (x1 - x0) * k / steps, y0 + (y1 - y0) * k / steps)])
            pg.wait_for_timeout(hold_ms)
            if k == steps // 2 and mid_check:
                mid = mid_check()
        self.touch(pg, cdp, "touchEnd", [])
        pg.wait_for_timeout(450)
        return mid

    # ---- the checks ----

    def window_desktop(self, rows, *, w=1440, h=900, theme="daylight", tag="window"):
        ctx, pg = self.page(w=w, h=h, theme=theme)
        try:
            tiles = pg.locator(".ui-gallery__tile .ui-gallery__face")
            tiles.nth(0).focus()
            pg.keyboard.press("Enter")
            pg.wait_for_selector(".ui-viewer", state="visible")
            pg.wait_for_timeout(300)
            st = self.state(pg)
            self.check(st["src"] == rows[0]["url"], f"{tag}: opens on the clicked picture ({st['src']})")
            self.check(st["alt"] == rows[0]["prompt"], f"{tag}: the prompt is the text alternative")
            self.check(st["spoken"] == "1 of 12", f"{tag}: position spoken ({st['spoken']})")
            self.check(st["prevHidden"] is True, f"{tag}: no previous arrow on the first picture")
            self.check(not self.unnamed(pg), f"{tag}: unnamed controls {self.unnamed(pg)}")
            self.shot(pg, f"{tag}-{w}x{h}-{theme}-open")
            pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(400)
            st = self.state(pg)
            self.check(st["src"] == rows[1]["url"] and st["counter"] == "2 / 12", f"{tag}: → steps ({st['counter']})")
            pg.mouse.move(w / 2, h / 2)
            pg.locator(".ui-viewer-next").click(); pg.wait_for_timeout(400)
            pg.locator(".ui-viewer-prev").click(); pg.wait_for_timeout(400)
            self.check(self.state(pg)["src"] == rows[1]["url"], f"{tag}: the side arrows step")
            # zoom by keys and wheel
            pg.keyboard.press("+"); pg.wait_for_timeout(100)
            self.check(self.state(pg)["zoom"] == "125%", f"{tag}: + zooms")
            pg.keyboard.press("0"); pg.wait_for_timeout(100)
            self.check(self.state(pg)["zoom"] == "100%", f"{tag}: 0 fits")
            # Zoom about the pointer: from a picture already larger than the window (while it
            # still fits it stays centred, by rule), a wheel notch keeps the point under the pointer.
            for _ in range(5):
                pg.keyboard.press("+")
            pg.wait_for_timeout(100)
            px, py = w * 0.4, h * 0.4
            pg.mouse.move(px, py)
            r1 = self.state(pg)["imgRect"]
            f1 = ((px - r1["x"]) / r1["width"], (py - r1["y"]) / r1["height"])
            pg.mouse.wheel(0, -100); pg.wait_for_timeout(100)
            st = self.state(pg)
            r2 = st["imgRect"]
            f2 = ((px - r2["x"]) / r2["width"], (py - r2["y"]) / r2["height"])
            self.check(r2["width"] > r1["width"] * 1.1, f"{tag}: wheel up zooms in ({st['zoom']})")
            self.check(abs(f1[0] - f2[0]) < 0.01 and abs(f1[1] - f2[1]) < 0.01,
                       f"{tag}: zoom about the pointer ({f1[0]:.3f},{f1[1]:.3f} -> {f2[0]:.3f},{f2[1]:.3f})")
            # pan far: the picture is never lost
            pg.mouse.move(w / 2, h / 2); pg.mouse.down()
            pg.mouse.move(w / 2 + 3000, h / 2 + 3000, steps=8); pg.mouse.up()
            pg.wait_for_timeout(150)
            r3 = self.state(pg)["imgRect"]
            self.check(r3["x"] <= w / 2 <= r3["x"] + r3["width"] and r3["y"] <= h / 2 <= r3["y"] + r3["height"],
                       f"{tag}: a pan stops before the picture leaves ({r3})")
            self.check(pg.locator(".ui-viewer").count() == 1, f"{tag}: a pan ending on the backdrop does not close")
            pg.mouse.move(w / 2, h / 2)
            for _ in range(16):
                pg.mouse.wheel(0, 100); pg.wait_for_timeout(30)
            self.check(self.state(pg)["zoom"] == "100%", f"{tag}: wheel down zooms back out to fit")
            self.check(not self.state(pg)["sheet"], f"{tag}: a zoom-out that reached fit does not run on into the options")
            pg.wait_for_timeout(400)
            pg.mouse.wheel(0, 120); pg.wait_for_timeout(300)
            st = self.state(pg)
            self.check(st["sheet"], f"{tag}: scrolling on down at fit size brings the options")
            self.check({"Send to chat", "Set as bot avatar"} <= set(st["acts"]) or len(st["acts"]) >= 5, f"{tag}: Studio's actions in the options ({st['acts']})")
            self.shot(pg, f"{tag}-{w}x{h}-{theme}-options")
            # Esc: sheet, then the viewer; the focus returns to the tile
            pg.keyboard.press("Escape"); pg.wait_for_timeout(200)
            st = self.state(pg)
            self.check(st and not st["sheet"], f"{tag}: first Esc puts the options away")
            pg.keyboard.press("Escape"); pg.wait_for_timeout(200)
            self.check(self.state(pg) is None, f"{tag}: second Esc closes")
            self.check(pg.evaluate("() => document.activeElement.classList.contains('ui-gallery__face')"), f"{tag}: the focus returns to the tile")
            # Back: sheet, then viewer, never off the page
            tiles.nth(3).click(); pg.wait_for_selector(".ui-viewer")
            pg.keyboard.press("i"); pg.wait_for_timeout(200)
            pg.go_back(); pg.wait_for_timeout(300)
            st = self.state(pg)
            self.check(st and not st["sheet"], f"{tag}: Back puts the options away first")
            pg.go_back(); pg.wait_for_timeout(300)
            self.check(self.state(pg) is None, f"{tag}: Back again closes the viewer")
            self.check(pg.url.endswith("/apps/imagestudio/"), f"{tag}: Back never leaves the window's page ({pg.url})")
            # the last picture: no next arrow, the key stops
            tiles.nth(0).focus(); pg.keyboard.press("End"); pg.keyboard.press("Enter"); pg.wait_for_selector(".ui-viewer")   # only tiles near the window are in the page
            pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(300)
            st = self.state(pg)
            self.check(st["src"] == rows[11]["url"] and st["nextHidden"] is True, f"{tag}: the end stops, no next arrow")
            # an action: Send opens the page's own dialog
            pg.locator(".ui-viewer-options-toggle").click(); pg.wait_for_timeout(200)
            pg.locator(".ui-viewer-sheet .ui-viewer-act", has_text="Send to chat").click(); pg.wait_for_timeout(600)
            self.check(self.state(pg) is None and pg.locator(".st-dlg[role=dialog]").count() == 1, f"{tag}: Send closes the viewer and opens Studio's Send dialog")
            self.check(not pg.errors, f"{tag}: page errors {pg.errors}")
        finally:
            ctx.close()

    def window_touch(self, rows, *, w=390, h=844, theme="glacier", lang="en", tag="window-phone"):
        ctx, pg = self.page(w=w, h=h, touch=True, theme=theme, lang=lang)
        rtl = lang == "ar"
        try:
            cdp = ctx.new_cdp_session(pg)
            pg.locator(".ui-gallery__tile .ui-gallery__face").nth(1).tap()
            pg.wait_for_selector(".ui-viewer", state="visible"); pg.wait_for_timeout(400)
            st = self.state(pg)
            self.check(st["chrome"], f"{tag}: the controls stay up on a touch screen")
            small = self.small_targets(pg)
            self.check(not small, f"{tag}: targets under 44 px {small}")
            self.shot(pg, f"{tag}-{w}x{h}-{theme}-{lang}-open")
            if rtl:
                pr = pg.locator(".ui-viewer-prev").bounding_box()
                self.check(pr and pr["x"] > w / 2, f"{tag}: in Arabic previous sits on the right")
            cx, cy = w / 2, h * 0.45
            # sideways: the picture follows the finger, then the next settles
            dx = 260 if rtl else -260
            mid = self.swipe(pg, cdp, cx - dx / 2, cy, cx + dx / 2, cy,
                             mid_check=lambda: self.state(pg)["track"])
            self.check(mid and mid != "none", f"{tag}: the picture follows the finger ({mid})")
            st = self.state(pg)
            self.check(st["src"] == rows[2]["url"], f"{tag}: a swipe {'right' if rtl else 'left'} goes to the next picture ({st['counter']})")
            self.check(st["track"] == "none", f"{tag}: and settles ({st['track']})")
            # a short swipe springs back
            self.swipe(pg, cdp, cx, cy, cx + (30 if rtl else -30), cy, steps=4, hold_ms=60)
            self.check(self.state(pg)["src"] == rows[2]["url"], f"{tag}: a short drag springs back")
            # tap toggles the controls
            self.touch(pg, cdp, "touchStart", [(cx, cy)]); self.touch(pg, cdp, "touchEnd", [])
            pg.wait_for_timeout(450)
            self.check(not self.state(pg)["chrome"], f"{tag}: a tap hides the controls")
            self.shot(pg, f"{tag}-{w}x{h}-{theme}-{lang}-clean")
            self.touch(pg, cdp, "touchStart", [(cx, cy)]); self.touch(pg, cdp, "touchEnd", [])
            pg.wait_for_timeout(450)
            self.check(self.state(pg)["chrome"], f"{tag}: a second tap shows them")
            # double tap zooms; then a drag pans and does not step
            for _ in range(2):
                self.touch(pg, cdp, "touchStart", [(cx, cy)]); self.touch(pg, cdp, "touchEnd", [])
                pg.wait_for_timeout(90)
            pg.wait_for_timeout(200)
            z = self.state(pg)["zoom"]
            self.check(z == "250%", f"{tag}: double tap zooms ({z})")
            self.swipe(pg, cdp, cx, cy, cx - 200, cy)
            st = self.state(pg)
            self.check(st["src"] == rows[2]["url"] and st["zoom"] == "250%", f"{tag}: zoomed in, a drag pans instead of stepping")
            for _ in range(2):
                self.touch(pg, cdp, "touchStart", [(cx, cy)]); self.touch(pg, cdp, "touchEnd", [])
                pg.wait_for_timeout(90)
            pg.wait_for_timeout(300)
            self.check(self.state(pg)["zoom"] == "100%", f"{tag}: double tap again fits")
            # pinch: two fingers spreading
            self.touch(pg, cdp, "touchStart", [(cx - 40, cy), (cx + 40, cy)])
            for k in range(1, 11):
                self.touch(pg, cdp, "touchMove", [(cx - 40 - 12 * k, cy), (cx + 40 + 12 * k, cy)])
                pg.wait_for_timeout(16)
            self.touch(pg, cdp, "touchEnd", [])
            pg.wait_for_timeout(300)
            z = int(self.state(pg)["zoom"].rstrip("%"))
            self.check(z > 200, f"{tag}: a pinch zooms in ({z}%)")
            self.shot(pg, f"{tag}-{w}x{h}-{theme}-{lang}-pinched")
            pg.locator(".ui-viewer-zoom-label").tap(); pg.wait_for_timeout(200)
            # finger up: the options
            self.swipe(pg, cdp, cx, cy + 120, cx, cy - 120)
            st = self.state(pg)
            self.check(st["sheet"], f"{tag}: a finger moving up brings the options")
            self.shot(pg, f"{tag}-{w}x{h}-{theme}-{lang}-options")
            head = pg.locator(".ui-viewer-sheet-head").bounding_box()
            self.swipe(pg, cdp, w / 2, head["y"] + 10, w / 2, head["y"] + 220)
            self.check(not self.state(pg)["sheet"], f"{tag}: pulling the sheet down puts it away")
            # finger down on the picture: close
            self.swipe(pg, cdp, cx, cy - 100, cx, cy + 200)
            self.check(self.state(pg) is None, f"{tag}: pulling the picture down closes the viewer")
            self.check(not pg.errors, f"{tag}: page errors {pg.errors}")
        finally:
            ctx.close()

    def reduced_motion(self, rows):
        ctx, pg = self.page(w=820, h=1180, touch=True, reduce=True)
        try:
            pg.locator(".ui-gallery__tile .ui-gallery__face").nth(0).tap()
            pg.wait_for_selector(".ui-viewer")
            pg.locator(".ui-viewer-next").tap()
            st = pg.evaluate("() => getComputedStyle(document.querySelector('.ui-viewer-track')).transitionDuration")
            self.check(st in ("0s", ""), f"motion: nothing slides with reduced motion ({st})")
            self.check(self.state(pg)["src"] == rows[1]["url"], "motion: the step still happens")
        finally:
            ctx.close()

    def shell(self, rows, *, w=1440, h=900, touch=False, theme="daylight", tag="shell"):
        ctx, pg = self.page(w=w, h=h, touch=touch, theme=theme, path="/#tool=imagestudio")
        try:
            pg.wait_for_selector("#bot-list .bot-btn", state="attached")
            pg.wait_for_timeout(800)
            for _ in range(5):     # the first-run cards of a fresh browser
                card = pg.locator(".privacy-card-ok, .privacy-card-later")
                if card.count() and card.first.is_visible():
                    card.first.click(); pg.wait_for_timeout(300)
                else:
                    break
            pg.wait_for_selector("iframe[src*='/apps/imagestudio/']", state="attached", timeout=20000)
            fr = pg.frame_locator("iframe[src*='/apps/imagestudio/']")
            fr.locator(".ui-gallery__tile .ui-gallery__pic").first.wait_for(state="visible")
            pg.wait_for_timeout(600)
            (fr.locator(".ui-gallery__tile .ui-gallery__face").nth(2).tap if touch else fr.locator(".ui-gallery__tile .ui-gallery__face").nth(2).click)()
            pg.wait_for_selector(".ui-viewer", state="visible"); pg.wait_for_timeout(400)
            st = self.state(pg)
            self.check(st and st["src"] == rows[2]["url"], f"{tag}: the shell opens its viewer on Studio's picture")
            self.check(st and st["focusIn"] or pg.evaluate("() => document.activeElement.classList.contains('ui-viewer')"), f"{tag}: the focus is in the viewer")
            pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(400)
            self.check(self.state(pg)["src"] == rows[3]["url"], f"{tag}: keys step in the shell")
            pg.keyboard.press("i"); pg.wait_for_timeout(250)
            st = self.state(pg)
            self.check(st["sheet"] and "Send to chat" in st["acts"], f"{tag}: Studio's actions in the shell's options ({st['acts']})")
            self.shot(pg, f"{tag}-{w}x{h}-{theme}-options")
            pg.go_back(); pg.wait_for_timeout(300)
            st = self.state(pg)
            self.check(st and not st["sheet"], f"{tag}: Back puts the options away first")
            pg.keyboard.press("i"); pg.wait_for_timeout(250)
            pg.locator(".ui-viewer-sheet .ui-viewer-act", has_text="Send to chat").click(); pg.wait_for_timeout(800)
            self.check(self.state(pg) is None, f"{tag}: an action closes the viewer")
            self.check(fr.locator(".st-dlg[role=dialog]").count() == 1, f"{tag}: and Studio opens its own Send dialog")
            # The service worker's registration is the one known report (docs/design/trusted-types.md).
            tt = [x for x in pg.evaluate("() => window.__tt") if "ServiceWorkerContainer register" not in x]
            self.check(not tt, f"tt: Trusted Types / CSP reports in the shell: {tt}")
            self.check(not pg.errors, f"{tag}: page errors {pg.errors}")
        finally:
            ctx.close()

    def chat(self, tid, *, w=1440, h=900, touch=False, tag="chat"):
        ctx, pg = self.page(w=w, h=h, touch=touch, path="/")
        try:
            pg.wait_for_selector("#bot-list .bot-btn", state="attached")
            pg.wait_for_timeout(800)
            for _ in range(5):
                card = pg.locator(".privacy-card-ok, .privacy-card-later")
                if card.count() and card.first.is_visible():
                    card.first.click(); pg.wait_for_timeout(300)
                else:
                    break
            pg.locator("#bot-list .bot-btn[aria-label='Atlas']").first.click(); pg.wait_for_timeout(700)
            pg.locator("#threads .thread-item", has_text="Viewer pictures").first.click()
            pg.wait_for_selector("#messages .msg img", state="visible", timeout=20000)
            pg.wait_for_timeout(600)
            imgs = pg.locator("#messages .msg img[data-full], #messages .bubble img")
            (imgs.nth(1).tap if touch else imgs.nth(1).click)()
            pg.wait_for_selector(".ui-viewer", state="visible"); pg.wait_for_timeout(300)
            st = self.state(pg)
            self.check(st and st["counter"] == "2 / 3", f"{tag}: the thread's pictures, opened on the clicked one ({st and st['counter']})")
            self.check(st and st["alt"] != "", f"{tag}: the picture has a text alternative")
            pg.keyboard.press("ArrowLeft"); pg.wait_for_timeout(400)
            self.check(self.state(pg)["counter"] == "1 / 3", f"{tag}: ← steps back")
            pg.keyboard.press("i"); pg.wait_for_timeout(250)
            st = self.state(pg)
            self.check(st["sheet"] and "Download" in st["acts"] and "Send to chat" not in st["acts"], f"{tag}: the chat's options are the chat's own ({st['acts']})")
            self.shot(pg, f"{tag}-{w}x{h}-options")
            pg.keyboard.press("Escape"); pg.keyboard.press("Escape"); pg.wait_for_timeout(250)
            self.check(self.state(pg) is None, f"{tag}: Esc twice closes")
            # Closed and reopened in one task: the close's own Back must not close the new one.
            imgs.nth(0).click(); pg.wait_for_selector(".ui-viewer", state="visible"); pg.wait_for_timeout(300)
            pg.evaluate("""() => { document.querySelector('.ui-viewer .ui-viewer-close').click();
                document.querySelectorAll('#messages .msg img[data-full], #messages .bubble img')[2].click(); }""")
            pg.wait_for_timeout(700)
            st = self.state(pg)
            self.check(st is not None and st["counter"] == "3 / 3", f"{tag}: a viewer reopened in the same task stays open ({st and st['counter']})")
            pg.keyboard.press("Escape"); pg.wait_for_timeout(300)
            self.check(self.state(pg) is None and pg.evaluate("() => !(history.state && history.state.uiLayers)"),
                       f"{tag}: and Esc then leaves no entry of ours")
            self.check(not pg.errors, f"{tag}: page errors {pg.errors}")
        finally:
            ctx.close()

    def data_use(self, rows, *, w=1440, h=900, tag="data"):
        """Only the picture on screen is downloaded, and a picture that does not load
        says so with Retry (L2). The list loads pictures 1-6; 7-12 are refused while the page
        loads, so their tiles have no copy, and picture 8 stays refused throughout."""
        from urllib.parse import urlparse
        unloaded = {r["url"] for r in rows[6:]}
        broken = rows[7]["url"]
        live = {"block": set(unloaded)}

        def gate(route):
            path = urlparse(route.request.url).path
            route.abort() if path in live["block"] else route.continue_()

        ctx, pg = self.page(w=w, h=h, before=lambda c: c.route("**/media/*", gate))
        try:
            pg.wait_for_timeout(800)
            live["block"] = {broken}
            seen: list[str] = []
            pg.on("request", lambda r: seen.append(urlparse(r.url).path) if "/media/" in r.url else None)
            pg.locator(".ui-gallery__tile .ui-gallery__face").nth(5).click()
            pg.wait_for_selector(".ui-viewer", state="visible"); pg.wait_for_timeout(600)
            self.check(self.state(pg)["src"] == rows[5]["url"], f"{tag}: opens picture 6")
            self.check(rows[6]["url"] not in seen, f"{tag}: the next picture, which the list has not loaded, is not downloaded ({seen})")
            prev = pg.evaluate("() => { const n = document.querySelector('.ui-viewer-slide-prev img'); return n && n.getAttribute('src'); }")
            self.check(prev == rows[4]["url"], f"{tag}: the previous one shows the copy the list has ({prev})")
            nxt = pg.evaluate("() => !!document.querySelector('.ui-viewer-slide-next .ui-viewer-ph')")
            self.check(nxt, f"{tag}: the next one is a placeholder")
            pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(700)
            self.check(self.state(pg)["src"] == rows[6]["url"] and rows[6]["url"] in seen, f"{tag}: moving to it downloads it")
            self.check(rows[7]["url"] not in seen, f"{tag}: and still not the one after ({seen})")
            pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(700)
            err = pg.locator(".ui-viewer-slide-cur .ui-viewer-error")
            self.check(err.count() == 1 and "could not be loaded" in err.inner_text(), f"{tag}: a picture that does not load says so")
            self.check(pg.locator(".ui-viewer-zoom").is_hidden(), f"{tag}: no zoom for it")
            self.shot(pg, f"{tag}-{w}x{h}-error")
            pg.locator(".ui-viewer-retry").click(); pg.wait_for_timeout(700)
            self.check(pg.locator(".ui-viewer-slide-cur .ui-viewer-error").count() == 1 and seen.count(broken) >= 2, f"{tag}: Retry asks again ({seen.count(broken)})")
            pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(700)
            self.check(self.state(pg)["src"] == rows[8]["url"], f"{tag}: the arrows still move on")
            # Closed and reopened in one task, in Studio's own window.
            pg.evaluate("""() => { document.querySelector('.ui-viewer .ui-viewer-close').click();
                document.querySelectorAll('.ui-gallery__tile .ui-gallery__face')[1].click(); }""")
            pg.wait_for_timeout(700)
            st = self.state(pg)
            self.check(st is not None and st["src"] == rows[1]["url"], f"{tag}: a viewer reopened in the same task stays open")
            pg.keyboard.press("Escape"); pg.wait_for_timeout(300)
            self.check(pg.url.endswith("/apps/imagestudio/") and pg.evaluate("() => !(history.state && history.state.uiLayers)"),
                       f"{tag}: Esc then leaves the page as it was")
            self.check(not pg.errors, f"{tag}: page errors {pg.errors}")
        finally:
            ctx.close()

    def matrix_shots(self):
        if not self.shots:
            return
        for (w, h, touch, theme, lang) in [(480, 720, False, "daylight", "en"), (480, 720, False, "glacier", "en"),
                                           (900, 700, False, "daylight", "en"), (900, 700, False, "glacier", "en"),
                                           (390, 844, True, "daylight", "en"), (390, 844, True, "high-contrast", "en"),
                                           (820, 1180, True, "daylight", "en"), (1440, 900, False, "glacier", "en"),
                                           (1440, 900, False, "high-contrast", "en"), (1440, 900, False, "daylight", "ar")]:
            ctx, pg = self.page(w=w, h=h, touch=touch, theme=theme, lang=lang)
            try:
                tile = pg.locator(".ui-gallery__tile .ui-gallery__face").nth(4)
                (tile.tap if touch else tile.click)()
                pg.wait_for_selector(".ui-viewer", state="visible"); pg.wait_for_timeout(500)
                if not touch:
                    pg.mouse.move(w / 2, h / 2); pg.wait_for_timeout(200)
                self.shot(pg, f"matrix-{w}x{h}-{theme}-{lang}-open")
                small = self.small_targets(pg) if touch else []
                self.check(not small, f"matrix {w}x{h}: targets under 44 px {small}")
                pg.keyboard.press("i"); pg.wait_for_timeout(400)
                if not touch:
                    pg.mouse.move(w / 2, h / 2); pg.wait_for_timeout(200)
                over = pg.evaluate("""() => { const s = document.querySelector('.ui-viewer-sheet').getBoundingClientRect();
                  return s.right <= innerWidth + 1 && s.bottom <= innerHeight + 1 && s.left >= -1; }""")
                self.check(over, f"matrix {w}x{h}: the options fit the window")
                self.shot(pg, f"matrix-{w}x{h}-{theme}-{lang}-options")
            finally:
                ctx.close()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--data", required=True, help="scratch data dir (a throwaway; never a live install)")
    ap.add_argument("--fresh", action="store_true")
    ap.add_argument("--static", default=None, help="serve this frontend/static tree instead of the checkout's")
    ap.add_argument("--shots", default=None, help="write screenshots here")
    ap.add_argument("--only", default="", help="comma list: window,touch,arabic,motion,shell,shell-phone,chat,data,shots")
    a = ap.parse_args()
    from playwright.sync_api import sync_playwright

    only = set(filter(None, a.only.split(",")))
    want = lambda n: not only or n in only  # noqa: E731
    shots = Path(a.shots) if a.shots else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    stub = LLMStub().start()
    fails: list[str] = []
    try:
        with Scratch(a.port or free_port(), a.data, fresh=a.fresh, stub=stub, fake_voice=False, static_dir=a.static) as s:
            s.seed()
            rows = seed_studio(s)
            tid = seed_chat(s)
            with sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=find_headless_shell())
                r = Run(browser, s, fails, shots)
                steps = [
                    ("window", lambda: r.window_desktop(rows)),
                    ("window", lambda: r.window_desktop(rows, w=480, h=720, theme="glacier", tag="window-480")),
                    ("window", lambda: r.window_desktop(rows, w=900, h=700, theme="daylight", tag="window-900")),
                    ("touch", lambda: r.window_touch(rows)),
                    ("arabic", lambda: r.window_touch(rows, theme="daylight", lang="ar", tag="window-phone-ar")),
                    ("motion", lambda: r.reduced_motion(rows)),
                    ("shell", lambda: r.shell(rows)),
                    ("shell-phone", lambda: r.shell(rows, w=390, h=844, touch=True, theme="glacier", tag="shell-phone")),
                    ("chat", lambda: r.chat(tid)),
                    ("data", lambda: r.data_use(rows)),
                    ("shots", r.matrix_shots),
                ]
                for name, fn in steps:
                    if not want(name):
                        continue
                    t0 = time.monotonic()
                    before = len(fails)
                    try:
                        fn()
                    except Exception as e:
                        fails.append(f"{name}: {type(e).__name__}: {str(e).splitlines()[0][:240]}")
                        if os.environ.get("IV_TRACE"):
                            import traceback; traceback.print_exc()
                    print(f"{'ok  ' if len(fails) == before else 'FAIL'} {name} ({time.monotonic() - t0:.0f}s)", flush=True)
                browser.close()
    finally:
        stub.stop()
    for f in fails:
        print("  -", f)
    print(f"{len(fails)} failure(s)")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
