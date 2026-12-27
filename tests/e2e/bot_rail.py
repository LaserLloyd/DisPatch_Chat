"""Headless-Chromium drive of the bar of bots (js/bot-rail.js on ThemeForge's picker).

A scratch instance (``_scratch.Scratch``), made-up data only, at 1366x900, 820x1180 (the tablet's
drawer) and 390x844 with touch, as Owner, User and Basic. Read from the page: headings, bots and
their order, names, marks, dots, faces, sizes and Tab stops; then select, drag, Alt+arrows, the make
tile, a drag that a lock cuts short, and the cover of a wake check.

``--base-static DIR`` serves an older ``frontend/static`` first (``git archive <commit>
frontend/static``) and compares what both say about the same data.

    cd backend && uv run --with playwright python ../tests/e2e/bot_rail.py --data DIR [--shots DIR] [--base-static DIR]

Exit 1 when any check fails. Fixed argv only.
"""
from __future__ import annotations

import argparse
import json
import struct
import sys
import uuid
import zlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _scratch import Scratch, find_headless_shell, free_port  # noqa: E402

SIZES = {
    "desktop": dict(viewport={"width": 1366, "height": 900}),
    "tablet": dict(viewport={"width": 820, "height": 1180}, is_mobile=True, has_touch=True),
    "phone": dict(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True),
}
KEEP_SOCKET = """(() => { const W = window.WebSocket;
  window.WebSocket = function (...a) { const s = new W(...a); window.__ws = s; return s; };
  window.WebSocket.prototype = W.prototype;
  Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }); })()"""

# What a person sees and hears of the bar, in words both versions of it can answer.
LOOK = """() => {
  const list = document.querySelector('#bot-list'), row = list.querySelector('.ui-picker__row') || list;
  const r = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round); };
  const seen = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const bots = [], order = [];
  for (const n of row.children) {
    if (n.matches('.rail-first-hint')) { if (seen(n)) order.push('hint'); continue; }
    if (n.getAttribute('role') === 'heading') { order.push('# ' + n.textContent); continue; }
    order.push((n.matches('.bot-make-btn') ? '+ ' : '') + n.getAttribute('aria-label'));
    if (!n.matches('.bot-btn')) continue;
    const face = n.querySelector('.bot-avatar'), dot = n.querySelector('.bot-status-dot'), name = n.querySelector('.bot-name-label');
    bots.push({ id: n.dataset.id, name: n.getAttribute('aria-label'), title: n.title, box: r(n),
      active: n.classList.contains('active') || n.getAttribute('aria-pressed') === 'true',
      face: seen(face) ? [face.tagName, face.dataset.letter || '', r(face), getComputedStyle(face).borderColor, getComputedStyle(face).opacity] : null,
      dot: [dot.className.replace('bot-status-dot', '').trim(), r(dot), getComputedStyle(dot).backgroundColor],
      label: seen(name) ? [name.textContent, getComputedStyle(name).color, getComputedStyle(name).fontSize, r(name)] : null });
  }
  const make = row.querySelector('.bot-make-btn');
  return { order, bots, make: make ? r(make) : null, rail: r(document.querySelector('#sidebar')), list: r(list),
    chat: r(document.querySelector('#chatview')), wide: document.documentElement.scrollWidth > innerWidth,
    over: row.scrollWidth - row.clientWidth };
}"""

# A long bar of its own on the page, scrolled away from the chosen bot, whose mark is then taken away.
CLEAR = """async () => {
  const src = [...document.scripts].find((n) => n.src.includes('js/main.js')).src;
  const v = (await (await fetch(src)).text()).match(/bot-rail\\.js\\?v=(\\d+)/)[1];
  const { createBotRail } = await import('/static/js/bot-rail.js?v=' + v);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:0;left:0;height:200px;width:80px';
  document.body.append(host);
  const face = () => { const n = document.createElement('span'); n.style.cssText = 'display:block;height:40px;width:40px'; return n; };
  const bar = createBotRail(host, { UI: () => window.UIComponents, face, dot: face, hue: () => 1 });
  const entries = [...Array(30)].map((_, i) => ({ bot: { id: 'x' + i, name: 'X' + i }, group: '', state: '', movable: false }));
  const o = { label: 'x', orientation: 'vertical', make: null, entries };
  bar.draw({ ...o, value: 'x0' });
  const row = host.querySelector('.ui-picker__row');
  await new Promise((r) => setTimeout(r, 300));
  row.scrollTop = 300;
  bar.draw({ ...o, value: null });
  const at = row.scrollTop;
  await new Promise((r) => setTimeout(r, 900));
  const out = [at, row.scrollTop, host.querySelectorAll('[aria-pressed="true"]').length];
  host.remove();
  return out;
}"""

fails: list[str] = []


def check(ok: object, what: str) -> None:
    print(("ok   " if ok else "FAIL ") + what, flush=True)
    if not ok:
        fails.append(what)


def png(rgb: tuple[int, int, int]) -> bytes:
    def part(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = (b"\0" + bytes(rgb) * 64) * 64
    return (b"\x89PNG\r\n\x1a\n" + part(b"IHDR", struct.pack(">IIBBBBB", 64, 64, 8, 2, 0, 0, 0))
            + part(b"IDAT", zlib.compress(rows)) + part(b"IEND", b""))


def give_picture(api, bot: str) -> None:
    b = "----botrail" + uuid.uuid4().hex
    body = (f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"face.png\"\r\n"
            "Content-Type: image/png\r\n\r\n").encode() + png((40, 120, 160)) + f"\r\n--{b}--\r\n".encode()
    api.ok("POST", f"/api/me/characters/{bot}/avatar", raw=body, headers={"Content-Type": f"multipart/form-data; boundary={b}"})


class Page:
    def __init__(self, browser, s: Scratch, role: str, size: str, store: dict | None = None):
        self.s, self.role, self.size, self.base = s, role, size, s.base
        self.ctx = browser.new_context(**SIZES[size])
        self.ctx.add_cookies(s.api(role).cookies_for_playwright(s.base))
        self.ctx.add_init_script(KEEP_SOCKET)
        for k, v in (store or {}).items():
            self.ctx.add_init_script(f"localStorage.setItem({json.dumps(k)}, {json.dumps(v)})")
        self.pg = self.ctx.new_page()
        self.pg.set_default_timeout(8000)
        self.errors: list[str] = []
        self.asked: list[str] = []
        self.pg.on("console", lambda m: m.type == "error" and self.errors.append(m.text))
        self.pg.on("pageerror", lambda e: self.errors.append(str(e)))
        self.pg.on("request", lambda r: self.asked.append(f"{r.method} {r.url.replace(s.base, '')}"))
        self.pg.goto(s.base + "/")
        self.pg.wait_for_selector("#bot-list .bot-btn", state="attached")
        self.pg.wait_for_timeout(900)
        for _ in range(6):
            card = self.pg.locator(".privacy-card-ok, .privacy-card-later").first
            if not card.is_visible():
                break
            card.click()
            self.pg.wait_for_timeout(200)
        self.pg.evaluate("() => document.querySelectorAll('.notice-stack').forEach((n) => n.remove())")

    def show(self) -> None:
        """The bar on screen: open the drawer, or go back to the phone's Bots page."""
        if self.size == "tablet" and not self.pg.evaluate("() => document.querySelector('#app').classList.contains('rail-open')"):
            self.pg.locator("#tl-bot-switch").click()
        if self.size == "phone":
            if self.pg.evaluate("() => document.querySelector('#app').dataset.view") == "chat":
                self.pg.locator("#back-btn").click()
                self.pg.wait_for_timeout(300)
            self.pg.locator("#mobile-tabs .tab[data-view=bots]").click()
        self.pg.mouse.move(700 if self.size != "phone" else 200, 1)
        self.pg.wait_for_timeout(500)

    def look(self) -> dict:
        return self.pg.evaluate(LOOK)

    def frame(self, data: dict) -> None:
        self.pg.evaluate("d => window.__ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(d) }))", data)

    def bot(self, name: str):
        return self.pg.locator(f"#bot-list .bot-btn[aria-label='{name}']").first

    def names(self) -> list[str]:
        return [b["name"] for b in self.look()["bots"]]

    def drag(self, name: str, to: str, *, drop: bool = True) -> None:
        a, b = self.bot(name).bounding_box(), self.bot(to).bounding_box()
        m = self.pg.mouse
        m.move(a["x"] + a["width"] / 2, a["y"] + a["height"] / 2)
        m.down()
        m.move(a["x"] + a["width"] / 2, a["y"] + a["height"] / 2 + 12, steps=3)
        m.move(b["x"] + b["width"] / 2, b["y"] + b["height"] - 3, steps=8)
        self.pg.wait_for_timeout(200)
        if drop:
            m.up()
            self.pg.wait_for_timeout(500)

    def close(self, what: str) -> None:
        check(not self.errors, f"{what}: no console errors {self.errors[:3]}")
        self.ctx.close()


def groups(browser, s: Scratch, shots: Path | None, tag: str) -> dict:
    """A bar with both headings: the roster a server would send, some of it the household's."""
    out = {}
    for size in SIZES:
        for style, store in (("", None), ("no-images", {"dispatch-nim": "1"})):
            key = " ".join(filter(None, (size, "groups", style)))
            p = Page(browser, s, "Owner", size, store)
            p.frame({"type": "bots", "bots": crowd(s, 3)})
            p.pg.wait_for_timeout(300)
            p.show()
            out[key] = {"rest": p.look()}
            if shots:
                p.pg.screenshot(path=str(shots / f"{tag}-{key.replace(' ', '-')}.png"))
            p.close(f"{tag}: {key}")
    return out


def crowd(s: Scratch, house_bots: int = 20) -> list[dict]:
    """The Owner's own bots between some of the household's."""
    own = s.api("Owner").ok("GET", "/api/bots")["bots"]
    house = [{**{k: v for k, v in own[-1].items() if k not in ("owner_profile_id", "cloned_from", "avatar_url")},
              "id": f"house-{i}", "name": f"House {i}", "scope": "household"} for i in range(house_bots)]
    return [house[0], own[0], house[1], *own[1:], *house[2:]]


def survey(browser, s: Scratch, threads: dict, shots: Path | None, tag: str) -> dict:
    """The bar at rest, with marks, with a tool open and without pictures, per role and size."""
    out = {}
    for size in SIZES:
        for role in ("Owner", "User", "Basic"):
            for style, store in (("", None), ("minimal", {"dispatch-avatar-style": "minimal"}), ("no-images", {"dispatch-nim": "1"})):
                if style and role != "Owner":
                    continue
                key = " ".join(filter(None, (size, role, style)))
                p = Page(browser, s, role, size, store)
                p.show()
                rest = p.look()
                first = rest["bots"][0]["name"]
                p.bot(first).click()
                p.pg.wait_for_timeout(1000)
                p.show()
                if role == "Owner":
                    p.frame({"type": "thinking", "thread_id": threads["Nova"], "status": "started"})
                    p.pg.wait_for_timeout(300)
                marked = p.look()
                pictures = [r for r in p.asked if "/avatar" in r and "/api/bots" in r]
                stops = p.pg.evaluate("""() => [...document.querySelectorAll('#bot-list button')].filter((b) => b.tabIndex === 0 && b.getClientRects().length).length""")
                out[key] = {"rest": rest, "marked": marked, "pictures": bool(pictures), "stops": stops}
                if shots:
                    p.pg.screenshot(path=str(shots / f"{tag}-{key.replace(' ', '-')}.png"))
                p.close(f"{tag}: {key}")
    out.update(groups(browser, s, shots, tag))
    return out


def near(a, b, by: int = 1) -> bool:
    if isinstance(a, dict):
        return isinstance(b, dict) and a.keys() == b.keys() and all(near(a[k], b[k], by) for k in a)
    if isinstance(a, list):
        return isinstance(b, list) and len(a) == len(b) and all(near(x, y, by) for x, y in zip(a, b))
    if isinstance(a, int) and not isinstance(a, bool):
        return isinstance(b, int) and abs(a - b) <= by
    return a == b


def differs(a, b, at: str = "") -> list[str]:
    if isinstance(a, dict) and isinstance(b, dict):
        return [d for k in a for d in differs(a[k], b.get(k), f"{at}.{k}")]
    if isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        return [d for i, (x, y) in enumerate(zip(a, b)) for d in differs(x, y, f"{at}[{i}]")]
    return [] if near(a, b) else [f"{at}: {a} -> {b}"]


def touch(p: Page, name: str, to: str) -> None:
    """A finger rests on a bot, moves it beside another and lets go."""
    a, b = p.bot(name).bounding_box(), p.bot(to).bounding_box()
    at = [a["x"] + a["width"] / 2, a["y"] + a["height"] / 2]
    end = [b["x"] + b["width"] - 4, b["y"] + b["height"] - 6]
    cdp = p.ctx.new_cdp_session(p.pg)
    send = lambda kind, xy: cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [{"x": xy[0], "y": xy[1]}] if xy else []})  # noqa: E731
    send("touchStart", at)
    p.pg.wait_for_timeout(400)
    for i in range(1, 9):
        send("touchMove", [at[0] + (end[0] - at[0]) * i / 8, at[1] + (end[1] - at[1]) * i / 8])
        p.pg.wait_for_timeout(30)
    p.pg.wait_for_timeout(150)
    send("touchEnd", None)
    p.pg.wait_for_timeout(600)


def actions(browser, s: Scratch, size: str, shots: Path | None) -> None:
    p = Page(browser, s, "Owner", size)
    p.show()
    pg, mine = p.pg, p.names()
    # Drag: the first bot under the last; the order is saved and stays after a reload.
    if size != "phone":
        p.asked.clear()
        p.drag(mine[0], mine[-1])
        want = [*mine[1:], mine[0]]
        check(p.names() == want, f"{size}: a drag moves a bot {p.names()}")
        check(any(r.startswith("PUT /api/me/characters/order") for r in p.asked), f"{size}: the order is saved")
        check(pg.evaluate("() => !document.querySelector('.ui-sort__ghost, .ui-sort__marker')"), f"{size}: nothing of the drag is left")
        pg.reload()
        pg.wait_for_selector("#bot-list .bot-btn", state="attached")
        pg.wait_for_timeout(900)
        p.show()
        check(p.names() == want, f"{size}: the order is there after a reload")
        p.bot(mine[0]).focus()
        pg.keyboard.press("Alt+Home")
        pg.wait_for_timeout(500)
        check(p.names() == mine, f"{size}: Alt+Home puts it first again")
        check(pg.evaluate("() => document.activeElement.dataset.id") == p.look()["bots"][0]["id"], f"{size}: the focus stays on it")
    # Tab: every bot is a stop, in order.
    p.bot(mine[0]).focus()
    walked = [mine[0]]
    for _ in mine[1:]:
        pg.keyboard.press("Tab")
        walked.append(pg.evaluate("() => document.activeElement.getAttribute('aria-label')"))
    check(walked == mine, f"{size}: Tab reaches every bot {walked}")
    pg.keyboard.press("Enter")
    pg.wait_for_timeout(900)
    check(pg.locator("#tl-botname").text_content() == walked[-1], f"{size}: Enter opens it")
    # A roster that is longer than the bar: only what is yours moves, and a finger can do it.
    p.frame({"type": "bots", "bots": crowd(s)})
    pg.wait_for_timeout(300)
    p.show()
    had = p.names()
    p.asked.clear()
    if size == "desktop":
        p.drag("House 2", "House 4")
    else:
        touch(p, "House 0", "House 1")
    check(p.names() == had and not any("order" in r for r in p.asked), f"{size}: a household bot stays")
    pg.route("**/api/me/characters/order", lambda r: r.fulfill(json={}))       # the made-up roster is not saved
    if size == "desktop":
        p.drag("Nova", "Helper")
    else:
        touch(p, "Nova", "Helper")
    now = p.names()
    check(now != had and now[4:] == had[4:] and now[:2] == ["Scribe", "Helper"], f"{size}: {'the mouse' if size == 'desktop' else 'a finger'} moves your own {now[:5]}")
    p.frame({"type": "bots", "bots": crowd(s)})
    pg.wait_for_timeout(300)
    pg.evaluate("() => { const r = document.querySelector('#bot-list .ui-picker__row'); r.scrollTop = 200; }")
    top = pg.evaluate("() => document.querySelector('#bot-list .ui-picker__row').scrollTop")
    p.frame({"type": "bots", "bots": crowd(s)})
    pg.wait_for_timeout(300)
    check(top > 0 and pg.evaluate("() => document.querySelector('#bot-list .ui-picker__row').scrollTop") == top, f"{size}: a new roster does not move the bar ({top})")
    # A lock in the middle of a drag.
    if size == "desktop":
        # A frame between the press and the first move: the bar waits, and nobody is lost or doubled.
        pg.evaluate("() => { document.querySelector('#bot-list .ui-picker__row').scrollTop = 0; }")
        had, box = p.names(), p.bot("Nova").bounding_box()
        pg.mouse.move(box["x"] + 20, box["y"] + 20)
        pg.mouse.down()
        p.frame({"type": "bots", "bots": [b for b in crowd(s) if b["name"] != "House 9"]})
        pg.wait_for_timeout(200)
        check(p.names() == had, f"{size}: a frame during a press waits")
        to = p.bot("Helper").bounding_box()
        pg.mouse.move(to["x"] + 20, to["y"] + to["height"] - 3, steps=8)
        pg.wait_for_timeout(200)
        pg.mouse.up()
        pg.wait_for_timeout(500)
        now = p.names()
        check(sorted(now) == sorted(n for n in had if n != "House 9"), f"{size}: then it is drawn, everyone once ({len(now)})")
        # No bot chosen any more: the bar stays where it was scrolled to.
        stay = pg.evaluate(CLEAR)
        check(stay[0] == 300 and stay[1] == 300 and stay[2] == 0, f"{size}: clearing the mark does not scroll the bar {stay}")
        p.bot("Scribe").focus()
        pg.keyboard.press("Tab")
        ring = pg.evaluate("() => { const c = getComputedStyle(document.activeElement); return [c.outlineStyle, c.outlineWidth, c.outlineOffset]; }")
        check(ring == ["solid", "2px", "2px"], f"{size}: the focus ring stands outside the picture {ring}")
        if shots:
            pg.screenshot(path=str(shots / f"{size}-focus.png"))
        pg.set_viewport_size({"width": 1366, "height": 200})
        check(p.look()["list"][3] >= 56, f"{size}: a very low window leaves the bar {p.look()['list'][3]} px")
        pg.set_viewport_size({"width": 1366, "height": 900})
        pg.evaluate("() => { document.querySelector('#bot-list .ui-picker__row').scrollTop = 0; }")
        p.drag("Nova", "Atlas", drop=False)
        check(pg.locator(".ui-sort__ghost").count() == 1, f"{size}: the bot is under the pointer")
        if shots:
            pg.screenshot(path=str(shots / f"{size}-drag.png"))
        hidden = pg.evaluate("""() => { document.body.classList.add('revalidating');
          const v = getComputedStyle(document.querySelector('.ui-sort__ghost')).visibility; document.body.classList.remove('revalidating'); return v; }""")
        check(hidden == "hidden", f"{size}: the wake check's cover hides it")
        under = pg.evaluate("""() => { const r = document.querySelector('#bot-list .bot-btn').getBoundingClientRect();
          document.body.classList.add('revalidating');
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); document.body.classList.remove('revalidating');
          return !hit?.closest('#bot-list'); }""")
        check(under, f"{size}: the wake check's cover lies over the bar")
        pg.evaluate("() => (document.querySelector('#lock-now')).click()")
        pg.wait_for_timeout(1500)
        left = pg.evaluate("""() => ({ lock: !document.querySelector('#lock-screen').classList.contains('hidden'),
          ghost: document.querySelectorAll('.ui-sort__ghost, .ui-sort__marker').length, inert: !!document.querySelector('#bot-list').closest('[inert]'),
          names: [...document.querySelectorAll('#bot-list .bot-btn')].map((n) => n.getAttribute('aria-label')) })""")
        pg.mouse.up()
        check(left["lock"] and not left["ghost"] and left["inert"], f"{size}: locked: no copy left, the bar cannot be reached {left}")
        hit = pg.evaluate("""() => { const r = document.querySelector('#bot-list').getBoundingClientRect();
          return !!document.elementFromPoint(r.left + r.width / 2, r.top + 40)?.closest('#lock-screen'); }""")
        check(hit, f"{size}: the lock screen lies over the bar")
    p.close(f"{size}: actions")
    # The make tile.
    p = Page(browser, s, "Owner", size)
    p.show()
    p.pg.locator("#bot-list .bot-make-btn").click()
    p.pg.wait_for_timeout(1200)
    check(p.pg.locator("#botmanager").is_visible() and p.pg.locator("#chars-page-host").is_visible(), f"{size}: the make tile opens the Characters page")
    p.close(f"{size}: make tile")


def main() -> int:
    from playwright.sync_api import sync_playwright
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", required=True)
    ap.add_argument("--shots", type=Path)
    ap.add_argument("--base-static")
    a = ap.parse_args()
    if a.shots:
        a.shots.mkdir(parents=True, exist_ok=True)
    chrome = find_headless_shell()
    with Scratch(free_port(18870, 18889), a.data, fresh=True, static_dir=a.base_static) as s, sync_playwright() as pw:
        s.seed()
        api = s.api("Owner")
        bots = {b["name"]: b["id"] for b in api.ok("GET", "/api/bots")["bots"]}
        threads = {n: api.ok("POST", "/api/threads", {"bot_id": i, "title": f"With {n}"})["id"] for n, i in bots.items()}
        for tid in threads.values():
            api.ok("POST", f"/api/threads/{tid}/messages", {"role": "user", "content": "Hi"})
        api.ok("POST", f"/api/threads/{threads['Scribe']}/messages", {"role": "assistant", "content": "Hello"})   # unread
        give_picture(api, bots["Scribe"])
        browser = pw.chromium.launch(headless=True, **({"executable_path": chrome} if chrome else {}))
        old = None
        if a.base_static:
            old = survey(browser, s, threads, a.shots, "before")
            s.restart(static_dir=None)
        new = survey(browser, s, threads, a.shots, "after")
        for key, now in new.items():
            if "groups" in key:
                order = now["rest"]["order"]
                own = [n for n in ("Nova", "Scribe", "Helper", "Atlas")]
                want = ["# Mine", *(["+ Make a bot", *own] if "phone" not in key else [*own, "+ Make a bot"]), "# Household"]
                check([o for o in order if o != "hint"][:7] == want, f"{key}: headings, tile and bots in order {order[:8]}")
                if old:
                    d = differs(old[key], now)
                    check(not d, f"{key}: as before {d[:6]} ({len(d)})")
                continue
            r = now["marked"]
            check(not r["wide"] and r["over"] <= 0, f"{key}: nothing wider than its place")
            check([b["active"] for b in r["bots"]].count(True) == 1, f"{key}: one bot is marked")
            check(all(b["name"] and b["title"] == b["name"] for b in r["bots"]), f"{key}: every bot has its name")
            if "Owner" in key:
                states = {b["name"]: b["dot"][0] for b in r["bots"]}
                check(states["Nova"] == "thinking" and states["Scribe"] == "unread", f"{key}: the dots {states}")
                check(any(b["face"] and b["face"][0] == "IMG" for b in r["bots"]) == (key in ("desktop Owner", "tablet Owner", "phone Owner", "phone Owner minimal")), f"{key}: pictures only where they are wanted")
            if "no-images" in key:
                check(not now["pictures"], f"{key}: no picture was asked for")
            if old:
                d = differs(old[key], now)
                check(not d, f"{key}: as before {d[:6]} ({len(d)})")
        for size in SIZES:
            actions(browser, s, size, a.shots)
        browser.close()
    print(f"{len(fails)} failed")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
