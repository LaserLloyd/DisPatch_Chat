#!/usr/bin/env python3
"""What an open page does when something under it breaks.

Each check injects one fault into a scratch instance (_scratch.py, invented data) and asks the same
questions: is the person told in plain words, is anything they wrote lost or sent twice, and does the
page come back without a reload.

    restart       the server stops and starts under an open page, with a half-typed message
    kill          the server dies in the middle of a reply (SIGKILL), and comes back
    drop          the websocket is cut and returns; a message sent in between arrives once
    cut           a reply fails half-way; the reason and Retry are still there after a reload
    offline       the app is opened with no network at all (service worker)
    update        a new version arrives while a message is being typed
    huge          a chat with thousands of messages
    hostile       markup, a huge code block, a thousand pictures, deep nesting
    tabs          two tabs of the same profile
    storage       localStorage and IndexedDB blocked, then full
    slow          a slow phone on a slow network
    nolib         the theme library is blocked: a dangerous action still asks first
    pagetool      a real full-page tool on a tablet, and the way back

    cd backend && uv run --with playwright python ../tests/e2e/resilience.py --fresh [--only a,b]

Exit 1 when any check fails. Data goes under DISPATCH_E2E_DATA (default ~/.cache/dispatch-e2e).
"""
from __future__ import annotations

import argparse
import os
import shutil
import signal
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _scratch import DEFAULT_DATA_ROOT, REPO, STUB_REPLY, LLMStub, Scratch, find_headless_shell, free_port  # noqa: E402
from ui_fit import DESKTOP, PHONE, TABLET, Page, check, seed_content  # noqa: E402

KINDS = {"phone": PHONE, "tablet": TABLET, "desktop": DESKTOP}


def context(browser, s, kind="desktop", profile="Owner", init="", **kw):
    ctx = browser.new_context(**{**KINDS[kind], **kw})
    ctx.add_init_script("try{localStorage.setItem('dispatch-lang','en')}catch(e){}" + init)
    if profile:
        ctx.add_cookies(s.api(profile).cookies_for_playwright(s.base))
    return ctx


def open_page(ctx, s, errors=None):
    pg = ctx.new_page()
    pg.set_default_timeout(15000)
    if errors is not None:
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
    return pg


def open_thread(pg, title, phone=False):
    if phone and pg.locator("#mobile-tabs .tab[data-view=bots]").is_visible():
        pg.locator("#mobile-tabs .tab[data-view=bots]").click()
    pg.locator("#bot-list .bot-btn[aria-label='Atlas']").first.click()
    pg.locator("#threads .thread-item", has_text=title).first.click()
    pg.wait_for_selector("#messages .msg", state="visible")
    pg.wait_for_timeout(700)


def new_thread(s, title, *messages):
    o = s.api("Owner")
    bots = o.ok("GET", "/api/bots")
    bots = bots.get("bots", bots) if isinstance(bots, dict) else bots
    atlas = next(b["id"] for b in bots if b["name"] == "Atlas")
    tid = o.ok("POST", "/api/threads", {"bot_id": atlas, "title": title})["id"]
    for role, text in messages:
        o.ok("POST", f"/api/threads/{tid}/messages", {"role": role, "content": text})
    return tid


def kill(s):
    """The process dies as a power cut or the OOM killer would end it: nothing gets to clean up."""
    p, s.proc = s.proc, None
    os.killpg(p.pid, signal.SIGKILL) if os.name == "posix" else p.kill()
    p.wait(timeout=20)


def connected(pg, timeout=40000):
    pg.wait_for_function("() => document.getElementById('reconnect')?.classList.contains('hidden') !== false"
                         " && !document.querySelector('.reconnect-overlay:not(.hidden)')", timeout=timeout)


MSGS = "() => [...document.querySelectorAll('#messages .msg')].map((m) => m.className + '|' + (m.querySelector('.bubble')?.innerText || '').trim())"


def count(pg, text, cls="user"):
    return sum(1 for m in pg.evaluate(MSGS) if cls in m.split("|")[0].split() and text in m)


def c_restart(browser, s, fails):
    for kind in ("desktop", "phone"):
        ctx = context(browser, s, kind)
        errors = []
        pg = open_page(ctx, s, errors)
        open_thread(pg, "Quick question", kind == "phone")
        loads = []
        pg.on("load", lambda *_: loads.append(1))
        words = f"half typed before the restart on a {kind}"
        pg.locator("#input").fill(words)
        s.stop()
        pg.wait_for_timeout(2500)
        told = pg.evaluate("() => { const o = document.querySelector('.reconnect-overlay, #reconnect'); return !!o && !o.classList.contains('hidden') && o.innerText.trim(); }")
        check(bool(told), f"restart/{kind}: nothing says the connection is gone", fails)
        check(pg.locator("#input").input_value() == words, f"restart/{kind}: the half-typed message is gone while the server is down", fails)
        # it is finished and sent while the server is still away: it stays, on its way or in the box
        pg.locator("#input").fill(words + ", finished")
        pg.keyboard.press("Enter") if kind == "desktop" else pg.locator("#send").click()
        pg.wait_for_timeout(600)
        shown = count(pg, "finished") or "finished" in pg.locator("#input").input_value()
        check(bool(shown), f"restart/{kind}: a message sent while the server is away disappears", fails)
        s.start()
        connected(pg)
        pg.wait_for_timeout(1500)
        if "finished" in pg.locator("#input").input_value():
            pg.keyboard.press("Enter") if kind == "desktop" else pg.locator("#send").click()
        pg.wait_for_function("(t) => document.getElementById('messages').innerText.includes(t)", arg=STUB_REPLY.split(".")[0], timeout=30000)
        pg.wait_for_timeout(1500)
        check(count(pg, words) == 1, f"restart/{kind}: the message shows {count(pg, words)} times after the restart", fails)
        left = pg.locator("#input").input_value()
        check(left == "", f"restart/{kind}: the sent text is still in the box ({left!r})", fails)
        check(not loads, f"restart/{kind}: the page had to reload", fails)
        check(not errors, f"restart/{kind}: page errors {errors[:2]}", fails)
        ctx.close()


def c_kill(browser, s, fails):
    tid = new_thread(s, "Killed reply", ("user", "Earlier question"), ("assistant", "Earlier answer."))
    ctx = context(browser, s)
    pg = open_page(ctx, s)
    open_thread(pg, "Killed reply")
    s.stub._srv.word_delay = 0.7
    pg.locator("#input").fill("Tell me about the garden")
    pg.keyboard.press("Enter")
    pg.wait_for_selector("#messages .msg.streaming", timeout=20000)
    pg.wait_for_timeout(1500)
    kill(s)
    pg.wait_for_timeout(1500)
    s.stub._srv.word_delay = 0.0
    s.start()
    connected(pg)
    pg.wait_for_timeout(2500)
    check(count(pg, "Tell me about the garden") == 1, f"kill: the question shows {count(pg, 'Tell me about the garden')} times", fails)
    alive = pg.evaluate("() => ({cursor: !!document.querySelector('#messages .stream-cursor'), stop: !document.getElementById('stop').classList.contains('hidden')})")
    check(not alive["cursor"] and not alive["stop"], f"kill: the page still thinks a reply is coming ({alive})", fails)
    again = pg.locator("#messages .retry-btn:visible")
    check(again.count() == 1, f"kill: {again.count()} Retry buttons for the lost reply", fails)
    if again.count():
        again.first.click()
        pg.wait_for_function("(t) => document.getElementById('messages').innerText.includes(t)", arg=STUB_REPLY.split(".")[0], timeout=30000)
        check(count(pg, "Tell me about the garden") == 1, "kill: Retry sent the question a second time", fails)
        check(pg.locator("#messages .retry-btn:visible").count() == 0, "kill: Retry stays after the reply arrived", fails)
    s.api("Owner").ok("DELETE", f"/api/threads/{tid}")
    ctx.close()


def c_drop(browser, s, fails):
    new_thread(s, "Dropped line", ("user", "Hello"), ("assistant", "Hello."))
    ctx = context(browser, s, "phone")
    pg = open_page(ctx, s)
    open_thread(pg, "Dropped line", True)
    for i in range(3):
        ctx.set_offline(True)
        pg.evaluate("() => window.dispatchEvent(new Event('offline'))")
        pg.wait_for_timeout(1500)
        pg.locator("#input").fill(f"Sent without a network {i}")
        pg.locator("#send").click()
        pg.wait_for_timeout(500)
        ctx.set_offline(False)
        pg.wait_for_function("(t) => [...document.querySelectorAll('#messages .msg.user:not(.pending)')].some((m) => m.innerText.includes(t))",
                             arg=f"Sent without a network {i}", timeout=40000)
        pg.wait_for_function("() => document.getElementById('stop').classList.contains('hidden')", timeout=40000)
        pg.wait_for_timeout(500)
        check(count(pg, f"Sent without a network {i}") == 1, f"drop: message {i} shows {count(pg, f'Sent without a network {i}')} times", fails)
    pg.reload()   # lands on the start page
    pg.wait_for_selector("#bot-list .bot-btn", state="attached", timeout=30000)
    pg.wait_for_timeout(800)
    open_thread(pg, "Dropped line", True)
    pg.wait_for_timeout(1500)
    for i in range(3):
        check(count(pg, f"Sent without a network {i}") == 1, f"drop: after a reload message {i} shows {count(pg, f'Sent without a network {i}')} times", fails)
    ctx.close()


def c_cut(browser, s, fails):
    new_thread(s, "Failed reply", ("user", "Hello"), ("assistant", "Hello."))
    ctx = context(browser, s)
    pg = open_page(ctx, s)
    open_thread(pg, "Failed reply")
    s.stub._srv.fail = True
    pg.locator("#input").fill("This one will fail")
    pg.keyboard.press("Enter")
    pg.wait_for_selector("#messages .msg.error", timeout=60000)
    pg.wait_for_timeout(400)
    toast = pg.evaluate("() => { const t = document.getElementById('toast'); return !!t && !t.classList.contains('hidden') ? t.innerText : ''; }")
    check(not toast, f"cut: the failure is shown in the chat and again as a toast ({toast!r})", fails)
    why = pg.locator("#messages .msg.error").inner_text()
    pg.reload()   # lands on the start page
    pg.wait_for_selector("#bot-list .bot-btn", state="attached", timeout=30000)
    pg.wait_for_timeout(800)
    open_thread(pg, "Failed reply")
    pg.wait_for_timeout(1500)
    n = pg.locator("#messages .msg.error .retry-btn:visible").count()
    check(n == 1, f"cut: after a reload there are {n} Retry buttons for the failed reply (it said {why!r})", fails)
    s.stub._srv.fail = False
    if n:
        pg.locator("#messages .retry-btn:visible").click()
        pg.wait_for_function("(t) => document.getElementById('messages').innerText.includes(t)", arg=STUB_REPLY.split(".")[0], timeout=30000)
        check(pg.locator("#messages .msg.error").count() == 0, "cut: the failure stays after Retry worked", fails)
        check(count(pg, "This one will fail") == 1, "cut: Retry repeated the question", fails)
    # Regenerate that fails: the old answer is back, and nothing offers to ask again
    s.stub._srv.fail = True
    pg.locator("#messages .msg.assistant").last.hover()
    pg.locator("#messages .msg.assistant").last.locator(".msg-actions button[aria-haspopup]").click()
    pg.get_by_role("menuitem", name="Regenerate").first.click()
    pg.wait_for_function("() => /previous one is back|previous reply is back/.test(document.getElementById('toast')?.innerText || '')", timeout=60000)
    pg.wait_for_timeout(800)
    check(pg.locator("#messages .msg.error").count() == 0, "cut: a failed Regenerate leaves a failure card beside the old answer", fails)
    check(STUB_REPLY.split(".")[0] in pg.locator("#messages .msg.assistant").last.inner_text(), "cut: the old answer is not back after a failed Regenerate", fails)
    ctx.close()
    # on a phone, back on the list when it fails: a toast says so, and the card waits in the chat
    ctx = context(browser, s, "phone")
    pg = open_page(ctx, s)
    s.stub._srv.fail = False
    open_thread(pg, "Failed reply", True)
    s.stub._srv.delay, s.stub._srv.fail = 2.5, True
    pg.locator("#input").fill("Failing while I look elsewhere")
    pg.locator("#send").click()
    pg.wait_for_timeout(500)
    pg.locator("#back-btn").click()
    pg.wait_for_function("() => { const t = document.getElementById('toast'); return t && !t.classList.contains('hidden') && /error|problem|fail|wrong/i.test(t.innerText); }", timeout=60000)
    s.stub._srv.delay, s.stub._srv.fail = 0.0, False
    pg.locator("#threads .thread-item", has_text="Failed reply").first.click()
    pg.wait_for_selector("#messages .msg.error .retry-btn", state="visible")
    ctx.close()


def c_offline(browser, s, fails):
    ctx = context(browser, s, "phone")
    pg = open_page(ctx, s)
    open_thread(pg, "Quick question", True)
    pg.wait_for_function("() => navigator.serviceWorker && navigator.serviceWorker.controller", timeout=40000)
    pg.wait_for_timeout(1500)
    pg.close()
    s.stop()
    ctx.set_offline(True)
    pg = ctx.new_page()
    pg.set_default_timeout(15000)
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
    pg.goto(s.base + "/", wait_until="domcontentloaded")
    pg.wait_for_timeout(9000)
    seen = pg.evaluate("() => ({text: document.body.innerText.replace(/\\s+/g, ' ').trim().slice(0, 300), styled: getComputedStyle(document.body).backgroundColor,"
                       " veil: (() => { const v = document.getElementById('boot-veil'); return v ? v.className + getComputedStyle(v).opacity : ''; })()})")
    check(len(seen["text"]) > 20, f"offline: the app opens to an empty screen ({seen})", fails)
    told = pg.evaluate("() => /offline|reach|connect|network/i.test(document.body.innerText)")
    check(told, f"offline: nothing says there is no connection ({seen['text'][:160]!r})", fails)
    ctx.set_offline(False)
    s.start()
    try:
        pg.wait_for_selector("#bot-list .bot-btn", state="attached", timeout=45000)
        ok = True
    except Exception:
        ok = False
    check(ok, "offline: the app does not come back by itself when the server is there again", fails)
    check(not errors, f"offline: page errors {errors[:2]}", fails)
    ctx.close()


def c_update(browser, s, fails):
    new = s.data.parent / "resilience-newer" / "frontend" / "static"
    shutil.rmtree(new.parent.parent, ignore_errors=True)
    shutil.copytree(REPO / "frontend" / "static", new)
    sw = (new / "sw.js").read_text(encoding="utf-8")
    import re
    (new / "sw.js").write_text(re.sub(r"const CACHE = 'local-chat-v(\d+)'", lambda m: f"const CACHE = 'local-chat-v{int(m.group(1)) + 1000}'", sw, count=1), encoding="utf-8")
    ctx = context(browser, s)
    pg = open_page(ctx, s)
    open_thread(pg, "Quick question")
    pg.wait_for_function("() => navigator.serviceWorker && navigator.serviceWorker.controller", timeout=40000)
    words = "typed while the update arrives"
    pg.locator("#input").fill(words)
    s.restart(static_dir=new)
    connected(pg)
    pg.evaluate("async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); }")
    pg.wait_for_timeout(6000)
    pg.wait_for_selector("#input", state="visible")
    pg.wait_for_timeout(1500)
    got = pg.locator("#input").input_value()
    check(got == words, f"update: the half-typed message became {got!r}", fails)
    check(pg.locator("#messages .msg").count() > 0, "update: the open chat is gone", fails)
    ctx.close()
    s.restart(static_dir=None)


def c_huge(browser, s, fails):
    import sqlite3
    tid = new_thread(s, "Huge chat", ("user", "First"), ("assistant", "First answer."))
    s.stop()
    db = next(p for p in s.data.glob("*.db") if "chats" in p.name)
    con = sqlite3.connect(db)
    cols = [r[1] for r in con.execute("PRAGMA table_info(messages)")]
    row = dict(zip(cols, con.execute("SELECT * FROM messages WHERE thread_id=? ORDER BY rowid DESC LIMIT 1", (tid,)).fetchone()))
    for i in range(6000):
        r = {**row, "id": f"huge{i:06d}", "role": "assistant" if i % 2 else "user",
             "content": f"Row {i}. " + "Some words about the garden. " * (1 + i % 9), "created_at": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(1790000000 + i * 60)) + "+00:00"}
        con.execute(f"INSERT INTO messages ({','.join(r)}) VALUES ({','.join('?' * len(r))})", list(r.values()))
    con.commit()
    con.close()
    s.start()
    ctx = context(browser, s, "phone")
    pg = open_page(ctx, s)
    pg.locator("#mobile-tabs .tab[data-view=bots]").click()
    pg.locator("#bot-list .bot-btn[aria-label='Atlas']").first.click()
    t0 = time.monotonic()
    pg.locator("#threads .thread-item", has_text="Huge chat").first.click()
    pg.wait_for_function("() => document.getElementById('messages').innerText.includes('Row 5999')", timeout=30000)
    took = time.monotonic() - t0
    nodes = pg.evaluate("() => document.querySelectorAll('#messages .msg').length")
    check(took < 6, f"huge: opening 6,000 messages took {took:.1f}s", fails)
    check(nodes <= 400, f"huge: {nodes} rows are in the page at once", fails)
    for _ in range(6):
        pg.evaluate("() => { document.getElementById('messages').scrollTop = 0; }")
        pg.wait_for_timeout(700)
    older = pg.evaluate("() => { const m = /Row (\\d+)\\./.exec(document.getElementById('messages').innerText); return m ? +m[1] : null; }")
    check(older is not None and older < 5900, f"huge: scrolling up does not load older messages (the first is row {older})", fails)
    ctx.close()


HOSTILE = [
    "<script>window.__pwned = 1</script><img src=x onerror=\"window.__pwned = 2\"><svg onload=\"window.__pwned = 3\"></svg>",
    "[click](javascript:window.__pwned=4) <a href=\"javascript:window.__pwned=5\">x</a> <iframe src=\"javascript:parent.__pwned=6\"></iframe>",
    "<style>#app{display:none!important}</style><form action=\"https://example.com\"><input name=q><button>Go</button></form>",
    "![a](x\" onerror=\"window.__pwned=7) <details open ontoggle=\"window.__pwned=8\">d</details> <math><mi xlink:href=\"javascript:window.__pwned=9\">m</mi></math>",
    "> " * 400 + "deep", "- " * 300 + "deep list", "*" * 5000 + "a" + "*" * 5000, "`" * 3000, "[" * 4000, "| a " * 2000 + "|\n" + "|---" * 2000 + "|",
]


def c_hostile(browser, s, fails):
    big = "```python\n" + "\n".join(f"value_{i} = {i} * 2  # {'x' * 60}" for i in range(700)) + "\n```"
    pics = "\n".join(f"![p{i}](https://example.com/{i}.png)" for i in range(1000))
    tid = new_thread(s, "Hostile", *[("assistant", h) for h in HOSTILE], ("assistant", big), ("assistant", pics),
                     ("assistant", "```python\nx = '" + "long " * 60 + "'\n```"), ("assistant", "The last word."))
    ctx = context(browser, s)
    asked = []
    ctx.on("request", lambda r: asked.append(r.url) if not r.url.startswith((s.base, "data:", "blob:")) else None)
    errors = []
    pg = open_page(ctx, s, errors)
    pg.locator("#bot-list .bot-btn[aria-label='Atlas']").first.click()
    t0 = time.monotonic()
    pg.locator("#threads .thread-item", has_text="Hostile").first.click()
    pg.wait_for_function("() => document.getElementById('messages').innerText.includes('The last word.')", timeout=45000)
    pg.wait_for_timeout(1500)
    took = time.monotonic() - t0
    check(took < 15, f"hostile: the chat took {took:.1f}s to show", fails)
    t0 = time.monotonic()
    pg.locator("#input").fill("still answers")
    pg.evaluate("() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))")
    check(time.monotonic() - t0 < 2, f"hostile: typing took {time.monotonic() - t0:.1f}s", fails)
    check(pg.evaluate("() => window.__pwned") is None, f"hostile: script from a message ran ({pg.evaluate('() => window.__pwned')})", fails)
    bad = pg.evaluate("() => ['script', 'iframe', 'form', 'style', 'object', 'embed', 'input:not([type=checkbox])'].filter((x) => document.querySelector('#messages .bubble ' + x))")
    check(not bad, f"hostile: a message drew {bad}", fails)
    pg.locator("#messages pre").last.scroll_into_view_if_needed()   # off screen it is not laid out yet
    pg.wait_for_timeout(600)
    check(pg.locator("#messages :is(pre, pre > code)[tabindex='0'][role=region]").count() > 0, "hostile: a code block wider than its box is no Tab stop", fails)
    check(pg.locator("#app").is_visible(), "hostile: a message's style hid the app", fails)
    print("      outside requests:", len(asked), asked[:1], f"open {took:.1f}s")
    check(not errors, f"hostile: page errors {errors[:2]}", fails)
    s.api("Owner").ok("DELETE", f"/api/threads/{tid}")
    ctx.close()


def c_tabs(browser, s, fails):
    new_thread(s, "Two tabs", ("user", "Hello"), ("assistant", "Hello."))
    ctx = context(browser, s)
    a, b = open_page(ctx, s), open_page(ctx, s)
    for pg in (a, b):
        open_thread(pg, "Two tabs")
    b.locator("#input").fill("typed in the second tab")
    a.locator("#input").fill("sent from the first tab")
    a.keyboard.press("Enter")
    for pg, name in ((a, "first"), (b, "second")):
        pg.wait_for_function("(t) => document.getElementById('messages').innerText.includes(t)", arg=STUB_REPLY.split(".")[0], timeout=30000)
        pg.wait_for_timeout(900)
        check(count(pg, "sent from the first tab") == 1, f"tabs: the {name} tab shows the message {count(pg, 'sent from the first tab')} times", fails)
        n = sum(1 for m in pg.evaluate(MSGS) if STUB_REPLY.split('.')[0] in m)
        check(n == 1, f"tabs: the {name} tab shows the reply {n} times", fails)
    check(b.locator("#input").input_value() == "typed in the second tab", f"tabs: the second tab's text became {b.locator('#input').input_value()!r}", fails)
    ctx.close()


BLOCKED = """(() => { const no = () => { throw new DOMException('denied', 'SecurityError'); };
  for (const k of ['localStorage', 'sessionStorage', 'indexedDB']) Object.defineProperty(window, k, { get: no, configurable: true }); })();"""
FULL = """(() => { const real = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new DOMException('full', 'QuotaExceededError'); };
  const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException('full', 'QuotaExceededError'); }; })();"""


def c_storage(browser, s, fails):
    new_thread(s, "Storage", ("user", "Hello"), ("assistant", "Hello."))
    for name, init in (("blocked", BLOCKED), ("full", FULL)):
        ctx = context(browser, s, init=init)
        errors = []
        try:
            pg = open_page(ctx, s, errors)
            open_thread(pg, "Storage")
            pg.locator("#input").fill(f"with storage {name}")
            pg.keyboard.press("Enter")
            pg.wait_for_function("(t) => [...document.querySelectorAll('#messages .msg.user:not(.pending)')].some((m) => m.innerText.includes(t))", arg=f"with storage {name}", timeout=20000)
            pg.wait_for_function("() => document.getElementById('stop').classList.contains('hidden')", timeout=20000)
            pg.locator("#profile-chip").click()
            pg.locator("#profile-menu [data-act='settings']").click()
            pg.wait_for_selector("#botmanager", state="visible")
            pg.locator("#stab-appearance").click()
            pg.locator("[data-ui-themes] .ui-theme-card[data-slug='daylight']").click()
            pg.wait_for_timeout(300)
            check(pg.evaluate("() => document.documentElement.getAttribute('data-palette')") == "daylight", f"storage/{name}: a theme cannot be picked", fails)
        except Exception as e:
            fails.append(f"storage/{name}: {str(e).splitlines()[0][:200]}")
        check(not errors, f"storage/{name}: page errors {errors[:3]}", fails)
        ctx.close()


def c_slow(browser, s, fails):
    ctx = context(browser, s, "phone")
    pg = ctx.new_page()
    cdp = ctx.new_cdp_session(pg)
    cdp.send("Network.enable")
    cdp.send("Network.emulateNetworkConditions", {"offline": False, "latency": 300, "downloadThroughput": 200_000, "uploadThroughput": 90_000})
    cdp.send("Emulation.setCPUThrottlingRate", {"rate": 6})
    pg.set_default_timeout(45000)
    said = []
    pg.on("console", lambda m: said.append(m.text[:200]) if m.type in ("error", "warning") else None)
    pg.on("requestfailed", lambda r: said.append(f"{r.url[len(s.base):][:90]} {r.failure}"))
    t0 = time.monotonic()
    pg.goto(s.base + "/", wait_until="commit")
    pg.wait_for_function("() => document.body && document.body.innerText.trim().length > 0", timeout=60000)
    first = time.monotonic() - t0
    pg.wait_for_selector("#bot-list .bot-btn", state="attached")
    ready = time.monotonic() - t0
    print(f"      first words {first:.1f}s, bots {ready:.1f}s (cold, 1.6 Mbit/s, 300 ms, CPU /6)")
    check(first < 12, f"slow: nothing on screen for {first:.0f}s", fails)
    pg.wait_for_timeout(1500)
    for _ in range(4):
        card = pg.locator(".privacy-card-ok, .privacy-card-later").first
        if not card.is_visible():
            break
        card.click()
        pg.wait_for_timeout(400)
    try:
        open_thread(pg, "Trail notes", True)
    except Exception:
        print("      the page said:", said[-8:])
        raise
    pg.evaluate("() => { window.__lag = []; const i = document.getElementById('input'); i.addEventListener('input', () => { const t = performance.now(); requestAnimationFrame(() => setTimeout(() => window.__lag.push(performance.now() - t), 0)); }); }")
    pg.locator("#input").press_sequentially("typing on a slow phone", delay=60)
    pg.wait_for_timeout(800)
    lag = sorted(pg.evaluate("() => window.__lag"))
    mid, worst = lag[len(lag) // 2], lag[-1]
    print(f"      a key shows after {mid:.0f} ms (median), {worst:.0f} ms (worst)")
    check(mid < 200, f"slow: a typed letter takes {mid:.0f} ms to show", fails)
    ctx.close()


def c_nolib(browser, s, fails):
    tid = new_thread(s, "Keep this chat", ("user", "Hello"), ("assistant", "Hello."))
    ctx = context(browser, s, service_workers="block")
    ctx.route("**/ui-theme/ui-components.js*", lambda r: r.abort())
    pg = open_page(ctx, s)
    check(pg.evaluate("() => !window.UIComponents"), "nolib: the library loaded, the check proves nothing", fails)
    asked = []
    answer = {"ok": False}

    def on_dialog(d):
        asked.append((d.type, d.message))
        d.accept() if answer["ok"] else d.dismiss()
    pg.on("dialog", on_dialog)
    exists = lambda: s.api("Owner").call("GET", f"/api/threads/{tid}")[0] == 200  # noqa: E731
    open_thread(pg, "Keep this chat")
    pg.locator("#thread-menu-btn").click()
    pg.locator("#thread-menu [data-act='delete']").click()
    pg.wait_for_timeout(700)
    check(len(asked) == 1 and exists(), f"nolib: deleting a chat did not ask, or deleted it after No (asked {asked})", fails)
    answer["ok"] = True
    pg.locator("#thread-menu-btn").click()
    pg.locator("#thread-menu [data-act='delete']").click()
    pg.wait_for_timeout(1200)
    check(len(asked) == 2 and not exists(), f"nolib: after Yes the chat is still there (asked {asked})", fails)
    ctx.close()


def c_pagetool(browser, s, fails):
    p = Page(browser, s, "tablet", width=820)
    p.open_thread("Atlas", "Quick question")
    has = p.pg.evaluate("() => typeof window.__e2ePage === 'function'")
    check(has, "pagetool: the test add-on offers no page", fails)
    if has:
        p.pg.evaluate("() => { window.__e2ePage(); }")
        p.wait(1200)
        full = p.pg.evaluate("""() => ({cls: document.body.classList.contains('tool-full'), chat: Math.round(document.getElementById('chatview').getBoundingClientRect().width),
            back: [...document.querySelectorAll('.terminal-view .back-btn')].filter((b) => b.getBoundingClientRect().width >= 40).length,
            rail: document.getElementById('app').classList.contains('rail-open')})""")
        check(full["cls"] and full["chat"] >= 818 and full["back"] == 1 and not full["rail"], f"pagetool: not a full page with one way back ({full})", fails)
        p.pg.locator(".terminal-view .back-btn:visible").first.click()
        p.wait(900)
        after = p.pg.evaluate("() => [document.body.classList.contains('tool-full'), Math.round(document.getElementById('threadlist').getBoundingClientRect().width)]")
        check(not after[0] and after[1] >= 240, f"pagetool: its back button does not bring the chats back ({after})", fails)
    p.close()


CHECKS = {k[2:]: v for k, v in list(globals().items()) if k.startswith("c_")}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--data", default=str(DEFAULT_DATA_ROOT / "resilience"))
    ap.add_argument("--fresh", action="store_true")
    ap.add_argument("--static", default=None, help="serve this frontend/static tree instead of the checkout's")
    ap.add_argument("--only", default="", help="comma list of checks: " + ",".join(CHECKS))
    a = ap.parse_args()
    from playwright.sync_api import sync_playwright
    names = [n for n in (a.only.split(",") if a.only else CHECKS) if n]
    if unknown := [n for n in names if n not in CHECKS]:
        ap.error(f"unknown check(s): {unknown}")
    stub = LLMStub().start()
    fails: list[str] = []
    try:
        with Scratch(a.port or free_port(), a.data, fresh=a.fresh, stub=stub, fake_voice=True, static_dir=a.static) as s:
            s.seed()
            seed_content(s)
            with sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=find_headless_shell())
                for n in names:
                    before, t0 = len(fails), time.monotonic()
                    try:
                        CHECKS[n](browser, s, fails)
                    except Exception as e:
                        fails.append(f"{n}: {type(e).__name__}: {str(e).splitlines()[0][:220]}")
                        for i, pg in enumerate(p for c in browser.contexts for p in c.pages):
                            try:
                                pg.screenshot(path=str(Path(a.data).parent / f"resilience-{n}-{i}.png"), timeout=5000)
                            except Exception:
                                pass
                    for c in browser.contexts:
                        c.close()
                    if s.proc is None:
                        s.start()
                    stub._srv.fail, stub._srv.word_delay = False, 0.0
                    print(f"{'ok  ' if len(fails) == before else 'FAIL'} {n} ({time.monotonic() - t0:.0f}s)", flush=True)
                browser.close()
    finally:
        stub.stop()
    for f in fails:
        print("  -", f)
    print(f"{len(names)} checks, {len(fails)} failure(s)")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
