"""Headless-Chromium drive of a bot's talking character in its chat (js/chat-character.js).

A scratch instance (``_scratch.Scratch``) is seeded with invented chats for the Owner's Atlas,
which gets the kit's frog as its saved character. The model is the local stub, made to answer
slowly and at length where a reply has to be watched arriving. No model or service is called.

Where the character stands is read from its box against the boxes of the page. The checks (exit
1 on any failure), at 1366x900 and at 390x844 with touch:

    place      a desk: at the foot of the chat list; a phone: small in the header, over no message
    larger     (phone) a press makes it larger under the header; not with the keyboard up
    still      scrolled up and down, and while a reply longer than the screen arrives: the very same place
    away       put away it is not drawn; the same place brings it back; the reader is not moved
    folded     (desk) the list folded away: in the header
    arabic     on the list's side, over no message
    settings   covered: not drawn; back after the reply ended: it says nothing old
    lock       gone, and a later bots frame draws nothing
    no-images  nothing of it, and nothing of it is asked for
    no-script  the stage part does not load: nothing appears, the chat is as with the setting off

    cd backend && uv run --with playwright python ../tests/e2e/chat_character.py --fresh \\
        --data /var/tmp/dispatch-e2e-character --shots DIR

``--shots DIR`` also writes screenshots. Fixed argv only.
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _scratch import Scratch, find_headless_shell, free_port  # noqa: E402

LONG = " ".join(["This is a long made-up answer about the garden beds and what to plant in them."] * 45)

# Keeps the chat's socket in reach, to hand it frames the server would send (a lock).
KEEP_SOCKET = """(() => { const W = window.WebSocket;
  window.WebSocket = function (...a) { const s = new W(...a); window.__ws = s; return s; };
  window.WebSocket.prototype = W.prototype;
  Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }); })()"""

# Two frames first, so the page has placed it for what is on screen now.
LOOK = """async () => {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect();
    return r.width && r.height ? { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height } : null; };
  const list = document.querySelector('#messages');
  const lb = list.getBoundingClientRect();
  const clip = (b) => (b && b.b > lb.top && b.t < lb.bottom ? { ...b, t: Math.max(b.t, lb.top), b: Math.min(b.b, lb.bottom) } : null);
  const said = (row) => clip(box(row && (row.querySelector('.msg-col, .typing-col') || row)));
  const rows = [...list.querySelectorAll(':scope > .msg, :scope > .typing')];
  const face = document.querySelector('.chat-dock__face');
  const shown = face && getComputedStyle(face).visibility !== 'hidden' ? box(face) : null;
  const pic = box(document.querySelector('#ch-avatar'));
  return {
    face: shown, pic, drawn: !!document.querySelector('.chat-dock canvas'), dock: document.querySelector('.chat-dock')?.dataset.place || null,
    state: document.querySelector('.chat-dock .ui-stage')?.dataset.uiState || null,
    list: box(list), composer: box(document.querySelector('#composer')),
    column: box(list.querySelector('.msg.assistant .msg-col'))?.w || null,
    newest: said(rows.at(-1)), asked: said(rows.filter((n) => n.classList.contains('user')).at(-1)),
    all: rows.map(said).filter(Boolean),
    first: box(rows[0])?.t ?? null,
    end: list.scrollHeight - list.scrollTop - list.clientHeight < 40,
    wider: document.documentElement.scrollWidth > innerWidth,
  };
}"""

fails: list[str] = []


def check(ok: object, what: str) -> None:
    print(("ok   " if ok else "FAIL ") + what, flush=True)
    if not ok:
        fails.append(what)


def hits(a: dict, b: dict | None) -> bool:
    return bool(b) and a["l"] < b["r"] - 1 and a["r"] > b["l"] + 1 and a["t"] < b["b"] - 1 and a["b"] > b["t"] + 1


def clear(st: dict) -> bool:
    return bool(st["face"]) and not any(hits(st["face"], m) for m in st["all"])


class Chats:
    """The Owner's side of the scratch instance: chats to look at."""

    def __init__(self, s: Scratch):
        self.api = s.api("Owner")
        self.atlas = next(b["id"] for b in self.api.ok("GET", "/api/bots")["bots"] if b["name"] == "Atlas")

    def make(self, title: str, messages: int = 1) -> str:
        tid = self.api.ok("POST", "/api/threads", {"bot_id": self.atlas, "title": title})["id"]
        for i in range(messages):
            text = "Hi" if messages == 1 else f"Message {i}. " + "The beds need compost and some shade. " * (4 if i % 2 else 1)
            self.api.ok("POST", f"/api/threads/{tid}/messages",
                        {"role": "user" if i % 2 == 0 else "assistant", "content": text})
        return title


class Page:
    def __init__(self, browser, s: Scratch, phone: bool, shots: Path | None, **kw):
        opts = (dict(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
                if phone else dict(viewport={"width": 1366, "height": 900}))
        self.phone, self.shots, self.base = phone, shots, s.base
        self.tag = "phone" if phone else "desktop"
        self.ctx = browser.new_context(**opts, **kw)
        self.ctx.add_cookies(s.api("Owner").cookies_for_playwright(s.base))
        self.ctx.add_init_script(KEEP_SOCKET)
        self.pg = self.ctx.new_page()
        self.errors: list[str] = []
        self.pg.on("console", lambda m: m.type == "error" and self.errors.append(m.text))
        self.pg.on("pageerror", lambda e: self.errors.append(str(e)))
        self.load()

    def load(self) -> None:
        self.pg.goto(self.base + "/")
        self.pg.wait_for_selector("#bot-list .bot-btn", state="attached")
        self.pg.wait_for_timeout(700)
        self.pg.evaluate("() => document.querySelectorAll('.notice-stack').forEach((n) => n.remove())")

    def store(self, key: str, value: str | None) -> None:
        self.pg.evaluate("([k, v]) => v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v)", [key, value])
        self.load()

    def open(self, title: str) -> None:
        pg = self.pg
        if self.phone and pg.evaluate("() => document.querySelector('#app').dataset.view") == "chat":
            pg.locator("#back-btn").click()
            pg.wait_for_timeout(300)
        pg.locator("#bot-list .bot-btn[aria-label='Atlas']").first.evaluate("e => e.click()")
        pg.wait_for_timeout(600)
        if self.phone and not pg.locator("#threads .thread-item").first.is_visible():
            pg.locator("#mobile-tabs .tab[data-view=threads]").click()
        pg.locator("#threads .thread-item", has_text=title).first.click()
        pg.wait_for_timeout(1500)

    def look(self) -> dict:
        return self.pg.evaluate(LOOK)

    def scroll(self, top: int) -> None:
        self.pg.evaluate("y => { const m = document.querySelector('#messages'); m.style.scrollBehavior = 'auto'; m.scrollTop = y; }", top)
        self.pg.wait_for_timeout(500)

    def send(self, text: str) -> None:
        self.pg.fill("#input", text)
        self.pg.locator("#input").dispatch_event("input")
        self.pg.locator("#send").click()

    def shot(self, name: str) -> None:
        if self.shots:
            self.pg.screenshot(path=str(self.shots / f"chat-character-{self.tag}-{name}.png"))

    def close(self) -> None:
        check(not self.errors, f"{self.tag}: no console errors {self.errors[:4]}")
        self.ctx.close()


def give_frog(browser, s: Scratch, bot: str) -> None:
    ctx = browser.new_context()
    ctx.add_cookies(s.api("Owner").cookies_for_playwright(s.base))
    pg = ctx.new_page()
    pg.goto(s.base + "/")
    pg.wait_for_selector("#bot-list .bot-btn", state="attached")
    status = pg.evaluate("""async (id) => {
      const src = document.querySelector('script[src*="js/main.js"]').src;
      const main = await (await fetch(src)).text();
      const mod = await import('/static/js/bot-character.js?v=' + main.match(/bot-character\\.js\\?v=(\\d+)/)[1]);
      const ui = await mod.loadKit('rigs');
      const res = await fetch(`/api/me/characters/${id}/rig`, { method: 'PUT',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ui.stage.rigs.frog) });
      return res.status; }""", bot)
    ctx.close()
    if status != 200:
        raise RuntimeError(f"the frog was not saved: {status}")


def drive(browser, s: Scratch, chats: Chats, phone: bool, shots: Path | None) -> None:
    stub = s.stub._srv
    stub.reply, stub.word_delay, stub.delay = "Short.", 0.0, 0.0
    p = Page(browser, s, phone, shots)
    tag, home = p.tag, "header" if phone else "column"
    short = chats.make(f"Short {tag}")
    long = chats.make(f"Long {tag}", 30)

    p.open(short)
    st = p.look()
    check(st["dock"] == home and clear(st), f"{tag}: short chat: in its place, over no message ({st['dock']}, {st['face']})")
    check(not st["wider"], f"{tag}: nothing wider than the window")
    p.shot("short")

    p.open(long)                              # read once: an unread chat opens at its new messages
    p.store("dispatch-chat-character", "off")
    p.open(long)
    off = p.look()
    check(not off["dock"], f"{tag}: setting off: nothing")
    p.store("dispatch-chat-character", None)
    p.open(long)
    on = p.look()
    for key in ("list", "composer"):
        check(on[key]["l"] == off[key]["l"] and on[key]["w"] == off[key]["w"],
              f"{tag}: {key} width unchanged ({off[key]['w']} -> {on[key]['w']})")
    check(on["column"] == off["column"], f"{tag}: message column unchanged ({off['column']} -> {on['column']})")
    check(on["end"] and off["end"], f"{tag}: long chat opens at its end either way")
    for top in (900, 0):
        p.scroll(top)
        st = p.look()
        check(st["face"] == on["face"] and st["drawn"], f"{tag}: scrolled to {top}: the same place ({on['face']} -> {st['face']})")
    p.shot("long-up")

    where = """() => Math.round([...document.querySelectorAll('#messages .msg')]
      .find((n) => n.textContent.includes('Message 15.')).getBoundingClientRect().top)"""
    if phone:
        p.pg.locator(".chat-dock__size").tap()
        p.pg.wait_for_timeout(600)
        st = p.look()
        check(st["dock"] == "band" and clear(st) and st["face"]["w"] > 90, f"{tag}: a press makes it larger ({st['dock']}, {st['face']})")
        p.shot("larger")
        p.pg.locator("#input").tap()
        p.pg.set_viewport_size({"width": 390, "height": 500})
        p.pg.wait_for_timeout(900)
        check(p.look()["dock"] == "header", f"{tag}: the keyboard is up: small in the header")
        p.pg.evaluate("() => document.activeElement.blur()")
        p.pg.set_viewport_size({"width": 390, "height": 844})
        p.pg.wait_for_timeout(900)
        check(p.look()["dock"] == "band", f"{tag}: large again without the keyboard")
    p.pg.evaluate("""() => [...document.querySelectorAll('#messages .msg')]
      .find((n) => n.textContent.includes('Message 15.')).scrollIntoView()""")
    p.pg.wait_for_timeout(500)
    before = p.pg.evaluate(where)
    for sel, shown in ((".chat-dock__hide", False), (".chat-dock__back", True)):
        p.pg.locator(sel).click()
        p.pg.wait_for_timeout(900)
        st = p.look()
        check(st["drawn"] == shown and st["dock"], f"{tag}: {'brought back' if shown else 'put away'}: drawn {st['drawn']}")
        if not phone:
            check(abs(p.pg.evaluate(where) - before) <= 2, f"{tag}: the reader is not moved by it")
    if phone:
        p.pg.locator(".chat-dock__size").tap()
        p.pg.wait_for_timeout(400)

    # A reply longer than the screen, looked at all the way down.
    p.open(chats.make(f"Stream {tag}"))
    first = p.look()["face"]
    stub.reply, stub.word_delay, stub.delay = LONG, 0.02, 0.8
    p.send("Tell me about the beds")
    moved, states = [], set()
    until = time.monotonic() + 40
    while time.monotonic() < until:
        st = p.look()
        states.add(st["state"])
        if st["face"] != first:
            moved.append(st["face"])
        if len(states) > 1 and p.pg.locator("#stop").is_hidden():
            break
        p.pg.wait_for_timeout(250)
    check(not moved, f"{tag}: a long reply: it stays where it is ({first} -> {moved[:1]})")
    check("talking" in states, f"{tag}: it talks as the reply arrives ({sorted(map(str, states))})")
    p.shot("streamed")

    if not phone:
        p.pg.locator("#collapse-threads").click()
        p.pg.wait_for_timeout(700)
        check(p.look()["dock"] == "header", f"{tag}: the list folded away: in the header")
        p.pg.locator("#expand-threads").click()
        p.pg.wait_for_timeout(700)
        check(p.look()["dock"] == "column", f"{tag}: the list is back: at its foot")

    stub.reply, stub.word_delay, stub.delay = "Short.", 0.0, 0.0
    arabic = chats.make(f"Arabic {tag}")
    p.store("dispatch-lang", "ar")
    p.open(arabic)
    st = p.look()
    check(st["dock"] == home and clear(st), f"{tag}: Arabic: in its place, over no message")
    p.shot("arabic")
    p.store("dispatch-lang", "en")

    # Settings over a reply: not drawn, and nothing old afterwards.
    p.open(chats.make(f"Covered {tag}"))
    stub.reply, stub.word_delay = " ".join(LONG.split()[:150]), 0.02
    p.send("Say it")
    p.pg.wait_for_function("() => document.querySelector('.chat-dock .ui-stage')?.dataset.uiState === 'talking'")
    p.pg.locator("#manage-bots").evaluate("e => e.click()")
    p.pg.wait_for_timeout(600)
    check(p.look()["face"] is None, f"{tag}: Settings open: not drawn")
    p.pg.wait_for_function("() => !document.querySelector('#messages .msg.streaming')", timeout=40000)
    p.pg.wait_for_timeout(500)
    p.pg.locator("#bm-close").evaluate("e => e.click()")
    seen = []
    for _ in range(8):
        p.pg.wait_for_timeout(150)
        seen.append(p.look()["state"])
    check(p.look()["face"] and "talking" not in seen, f"{tag}: back from Settings: no old words ({sorted(set(map(str, seen)))})")
    stub.reply, stub.word_delay = "Short.", 0.0

    # No-Image Mode.
    asked: list[str] = []
    p.pg.on("request", lambda r: asked.append(r.url))
    p.store("dispatch-nim", "1")
    p.open(short)
    st = p.look()
    check(not st["dock"], f"{tag}: No-Image Mode: nothing")
    check(not [u for u in asked if any(w in u for w in ("/rig", "chat-character.js", "ui-stage", "ui-rigs"))],
          f"{tag}: No-Image Mode: nothing of it is asked for")
    p.store("dispatch-nim", None)

    p.open(short)
    check(p.look()["drawn"], f"{tag}: drawn before the lock")
    bots = p.pg.evaluate("async () => (await (await fetch('/api/bots')).json()).bots")
    frame = "(d) => window.__ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(d) }))"
    p.pg.evaluate(frame, {"type": "locked"})
    p.pg.wait_for_timeout(1200)
    p.pg.evaluate(frame, {"type": "bots", "bots": bots})
    p.pg.wait_for_timeout(800)
    st = p.look()
    check(not st["dock"], f"{tag}: lock, then a bots frame: nothing drawn")
    p.close()

    # The stage part does not load.
    p = Page(browser, s, phone, shots, service_workers="block")
    p.pg.route("**/parts/ui-stage.js*", lambda route: route.abort())
    again = chats.make(f"Bare {tag}")
    p.store("dispatch-chat-character", "off")
    p.open(again)
    off = p.look()
    p.store("dispatch-chat-character", None)
    p.open(again)
    st = p.look()
    check(not st["dock"] and st["pic"], f"{tag}: no stage script: nothing appears, the picture stays")
    check(st["first"] == off["first"] and st["list"] == off["list"], f"{tag}: no stage script: the chat is as before")
    p.errors = [e for e in p.errors if "ERR_FAILED" not in e]
    p.close()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", required=True, help="scratch data directory (never a real one)")
    ap.add_argument("--fresh", action="store_true")
    ap.add_argument("--shots", help="directory for screenshots")
    ap.add_argument("--port", type=int, default=0)
    args = ap.parse_args()
    shots = Path(args.shots) if args.shots else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)

    from playwright.sync_api import sync_playwright

    with Scratch(args.port or free_port(), args.data, fresh=args.fresh, fake_voice=False) as s, sync_playwright() as pw:
        chats = Chats(s)
        browser = pw.chromium.launch(executable_path=find_headless_shell())
        give_frog(browser, s, chats.atlas)
        for phone in (False, True):
            try:
                drive(browser, s, chats, phone, shots)
            except Exception as e:  # one size failing to drive must not hide the other
                check(False, f"{'phone' if phone else 'desktop'}: stopped: {str(e)[:600]}")
        browser.close()
    print(f"{len(fails)} failure(s)")
    for f in fails:
        print(" -", f)
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
