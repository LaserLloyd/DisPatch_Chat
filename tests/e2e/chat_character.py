"""Headless-Chromium drive of a bot's talking character in its chat (js/chat-character.js).

A scratch instance (``_scratch.Scratch``) is seeded with invented chats for the Owner's Atlas,
which gets the kit's frog as its saved character. The model is the local stub, made to answer
slowly and at length where a reply has to be watched arriving. No model or service is called.

Where the character stands is read from its box against the boxes of the messages, not from
class names. "In the picture" below means its box is the header picture's box. The checks (exit
1 on any failure), at 1366x900 and at 390x844 with touch:

    short      a new chat: large, inside the list, over no message
    widths     the list, the message column and the composer are as wide as with the setting off
    switch     the header switch hides and shows it without moving the reader
    long       a long chat at its end: in the picture, or clear of the last exchange
    up         scrolled up: in the picture, or over no message at all (a phone: in the picture)
    stream     a reply longer than the screen: never over the question or the answer, at any sample
    keyboard   (phone) the field focused and the view short: in the picture; large again after
    arabic     at the left of the list, over no message
    names      "Names only": large in a short chat; steps aside where it would go into the picture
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
  const face = document.querySelector('.chat-character__face');
  const shown = face && getComputedStyle(face).visibility !== 'hidden' ? box(face) : null;
  const pic = box(document.querySelector('#ch-avatar'));
  return {
    face: shown, pic, drawn: !!document.querySelector('.chat-character'),
    switch: !!document.querySelector('.ch-character-switch'),
    state: document.querySelector('.chat-character .ui-stage')?.dataset.uiState || null,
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


def in_picture(st: dict) -> bool:
    face, pic = st["face"], st["pic"]
    return bool(face and pic) and all(abs(face[k] - pic[k]) < 2 for k in ("l", "t", "w", "h"))


def large(st: dict, size: int) -> bool:
    return bool(st["face"]) and abs(st["face"]["w"] - size) < 1


def clear_of_exchange(st: dict) -> bool:
    return in_picture(st) or st["face"] is None or not (hits(st["face"], st["newest"]) or hits(st["face"], st["asked"]))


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
        self.phone, self.size, self.shots, self.base = phone, 96 if phone else 148, shots, s.base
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
    tag, size = p.tag, p.size
    short = chats.make(f"Short {tag}")
    long = chats.make(f"Long {tag}", 30)

    p.open(short)
    st = p.look()
    check(large(st, size) and st["switch"], f"{tag}: short chat: large, with the switch {st['face']}")
    check(st["face"] and st["face"]["l"] >= st["list"]["l"] and st["face"]["r"] <= st["list"]["r"]
          and st["face"]["t"] >= st["list"]["t"] and not any(hits(st["face"], m) for m in st["all"]),
          f"{tag}: short chat: inside the list, over no message")
    check(not st["wider"], f"{tag}: nothing wider than the window")
    p.shot("short")

    p.open(long)                              # read once: an unread chat opens at its new messages
    p.store("dispatch-chat-character", "off")
    p.open(long)
    off = p.look()
    check(not off["drawn"] and not off["switch"], f"{tag}: setting off: nothing")
    p.store("dispatch-chat-character", None)
    p.open(long)
    on = p.look()
    for key in ("list", "composer"):
        check(on[key]["l"] == off[key]["l"] and on[key]["w"] == off[key]["w"],
              f"{tag}: {key} width unchanged ({off[key]['w']} -> {on[key]['w']})")
    check(on["column"] == off["column"], f"{tag}: message column unchanged ({off['column']} -> {on['column']})")
    check(on["end"] and off["end"], f"{tag}: long chat opens at its end either way")
    check(clear_of_exchange(on), f"{tag}: long chat at the end: in the picture or clear of the last exchange")
    check(in_picture(on) if phone else large(on, size) or in_picture(on), f"{tag}: long chat at the end: placed")
    p.shot("long-end")

    p.scroll(900)
    st = p.look()
    check(in_picture(st) or (not phone and st["face"] and not any(hits(st["face"], m) for m in st["all"])),
          f"{tag}: scrolled up: in the picture, or over no message")
    p.shot("long-up")

    where = """() => Math.round([...document.querySelectorAll('#messages .msg')]
      .find((n) => n.textContent.includes('Message 15.')).getBoundingClientRect().top)"""
    p.pg.evaluate("""() => [...document.querySelectorAll('#messages .msg')]
      .find((n) => n.textContent.includes('Message 15.')).scrollIntoView()""")
    p.pg.wait_for_timeout(500)
    before = p.pg.evaluate(where)
    for wanted in ("hidden", "shown"):
        button = p.pg.locator(".ch-character-switch")
        button.tap() if phone else button.click()
        p.pg.wait_for_timeout(900)
        st = p.look()
        check(st["drawn"] == (wanted == "shown"), f"{tag}: the header switch: {wanted}")
        check(abs(p.pg.evaluate(where) - before) <= 2, f"{tag}: the reader is not moved when it is {wanted}")

    # A reply longer than the screen, looked at all the way down.
    p.open(chats.make(f"Stream {tag}"))
    stub.reply, stub.word_delay, stub.delay = LONG, 0.02, 0.8
    p.send("Tell me about the beds")
    samples, bad, states, last = 0, 0, set(), None
    until = time.monotonic() + 40
    while time.monotonic() < until:
        st = p.look()
        samples += 1
        states.add(st["state"])
        if not clear_of_exchange(st):
            bad += 1
            last = (st["face"], st["asked"], st["newest"])
        if samples > 8 and p.pg.locator("#stop").is_hidden():
            break
        p.pg.wait_for_timeout(250)
    check(bad == 0, f"{tag}: a long reply: never over the question or the answer ({bad} of {samples} samples) {last or ''}")
    check("talking" in states, f"{tag}: it talks as the reply arrives ({sorted(map(str, states))})")
    st = p.look()
    check(in_picture(st) if phone else clear_of_exchange(st), f"{tag}: after the long reply: placed")
    p.shot("streamed")

    if phone:
        p.open(chats.make("Keys"))
        check(large(p.look(), size), "phone: large before the keyboard")
        p.pg.locator("#input").tap()
        p.pg.set_viewport_size({"width": 390, "height": 500})
        p.pg.wait_for_timeout(900)
        check(in_picture(p.look()), "phone: keyboard height: in the picture")
        p.shot("keyboard")
        p.pg.evaluate("() => document.activeElement.blur()")
        p.pg.set_viewport_size({"width": 390, "height": 844})
        p.pg.wait_for_timeout(900)
        check(large(p.look(), size), "phone: large again without the keyboard")

    stub.reply, stub.word_delay, stub.delay = "Short.", 0.0, 0.0
    arabic = chats.make(f"Arabic {tag}")
    p.store("dispatch-lang", "ar")
    p.open(arabic)
    st = p.look()
    check(large(st, size) and st["face"]["r"] < st["list"]["l"] + st["list"]["w"] / 2
          and not any(hits(st["face"], m) for m in st["all"]), f"{tag}: Arabic: at the left, over no message")
    p.shot("arabic")
    p.store("dispatch-lang", "en")

    names = chats.make(f"Names {tag}")
    p.store("dispatch-avatar-style", "minimal")
    p.open(names)
    st = p.look()
    check(st["pic"] is None and large(st, size), f"{tag}: Names only: large, no header picture")
    p.open(long)
    p.scroll(900)
    st = p.look()
    check(st["face"] is None or not (phone or any(hits(st["face"], m) for m in st["all"])),
          f"{tag}: Names only: steps aside where it would cover")
    p.shot("names-only")
    p.store("dispatch-avatar-style", None)

    # Settings over a reply: not drawn, and nothing old afterwards.
    p.open(chats.make(f"Covered {tag}"))
    stub.reply, stub.word_delay = " ".join(LONG.split()[:150]), 0.02
    p.send("Say it")
    p.pg.wait_for_function("() => document.querySelector('.chat-character .ui-stage')?.dataset.uiState === 'talking'")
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
    check(not st["drawn"] and not st["switch"], f"{tag}: No-Image Mode: nothing")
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
    check(not st["drawn"] and not st["switch"], f"{tag}: lock, then a bots frame: nothing drawn")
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
    check(not st["drawn"] and not st["switch"] and st["pic"], f"{tag}: no stage script: nothing appears, the picture stays")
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
