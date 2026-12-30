#!/usr/bin/env python3
"""Headless-Chromium measurements that pin the 2026-12 UI fit fixes.

Each check below is a geometry or state claim about one screen, measured in a real
browser on a scratch instance (``_scratch.Scratch``) seeded with invented content:

    focus       a phone conversation has no tab bar, the composer at the bottom edge (also
                with the keyboard up), tools in the ⋯ menu, Reconnecting clear of the name
    enter       on a touch-only phone Enter is a new line and Send sends; with a mouse Enter sends
    rhythm      a thread opens on its New messages line; one time per run; touch actions quiet but
                operable, shown on a tap or focus, ⋯ as a bottom sheet; press and hold left to the
                system; a reply's measure <= 80ch at 1440 px
    nohas       with every :has() rule removed (older engines): no tab bar in a chat, a tap and focus
                still show a message's actions
    search      the message-search dialog does not move while results arrive, change
                to "no results" or clear (the field stays put; no layout shift)
    composer    while a reply runs Stop stands in Send's place (Send returns beside it when a
                follow-up is typed), the bot's status shows in words, a stopped reply says so;
                the phone composer's hint fits
                the field on one line, at 320 and 390 px; the normal hint returns after
    notices     System-thread notice rows are a finger high on a phone (>= 44 px) and
                stay compact on a desktop
    doc         a document-only message draws no empty bubble; the card's icon and edges
                are the download link, a finger high on a phone; preview stays its own link
    code        a code block's Wrap and Copy are >= 44 px on a phone
    tabs        on a phone an open chat marks Chats as current, never the New chat action
    settings    Settings controls are >= 44 px on a touch screen (the section search, Edit
                buttons, filter chips, "N more", Other choices, actions) and keep their
                desktop size with a mouse
    settings-search  typing in the Settings search box moves nothing: the box stays put, the column does
                not slide sideways, and every result is inside the window and on top, at the
                default size, dragged small, and in Arabic
    profile-menu  the profile menu opens beside its chip: inside the viewport, over neither
                the chip, Switch, Sign out nor the phone tab bar; Escape returns focus
    bot-names   every desktop rail bot shows its name on hover (native title), and the
                clipped styled tip is gone
    scroll-button  the jump-to-bottom button stays above the composer with an empty
                composer, a long draft and a pending attachment
    small-actions  "Delete this & older" in Files and a stopped reply's Retry are >= 44 px
                on a phone
    search-text search excerpts show words, not markdown, with the match highlighted; the
                field is named "Search messages" and is 16px on a phone
    captions    the phone tab-bar and account-row captions are >= 12px, in English and German,
                inside their tabs, and the tab bar stays 56px
    paths       server paths in Settings (recovery note, tools pointer) are readable size
    signin      the sign-in card says the step on screen (no repeated prompt; "Enter your PIN"
                on the PIN step, kept after a wrong PIN, back after Back); tiles in a row end
                together; Forgot PIN and Cancel are >= 44px on a phone
    health-bar  Settings -> System on a phone: "updated ..." gets its own line
    menus       message ⋯ menu rows are >= 44px on a phone and the menu fits the screen
    cards       a first-run card on a fresh desktop browser does not cover the chat header
    rtl         in Arabic the same navigation buttons show as in English, mirrored

Run it against this checkout, or against another static tree to see it fail there
(``git archive <base> frontend/static | tar -x -C DIR``, then ``--static DIR/frontend/static``):

    cd backend && uv run --with playwright python ../tests/e2e/ui_fit.py --fresh
    cd backend && uv run --with playwright python ../tests/e2e/ui_fit.py --fresh --only search,tabs

Exit 1 when any check fails. No screenshots (see mobile_layout.py for why). Fixed argv
only; no shell=True. Data goes under DISPATCH_E2E_DATA (default ~/.cache/dispatch-e2e).
"""
from __future__ import annotations

import argparse
import os
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _scratch import DEFAULT_DATA_ROOT, LLMStub, STUB_REPLY, Scratch, find_headless_shell, free_port  # noqa: E402

PHONE = dict(viewport={"width": 390, "height": 844}, device_scale_factor=1, is_mobile=True, has_touch=True)
DESKTOP = dict(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
TABLET = dict(viewport={"width": 820, "height": 1180}, device_scale_factor=1, is_mobile=True, has_touch=True)
TABLET_WIDTHS = (600, 744, 820, 1023)     # both edges of the two-pane layout, and two real portrait tablets

# Cumulative layout shift, summed by the page itself; read and reset by cls().
INIT_JS = """
(() => {
  window.__cls = 0;
  try {
    new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; })
      .observe({type: 'layout-shift', buffered: true});
  } catch (e) {}
})();
"""
RECT = "e => { const r = e.getBoundingClientRect(); return {x: r.left, y: r.top, w: r.width, h: r.height}; }"

TABLE = ("| Route | Distance | Hut |\n|---|---:|---|\n| Lakeside loop | 28 km | Pine Hut |\n"
         "| Valley trail | 24 km | River Cabin |\n\nThe **Valley trail** follows the river.")
CODE = "A small script:\n\n```python\nfor km in (5.0, 5.2):\n    print(f'{km:>4} km')\n```\n"


class Fail(Exception):
    pass


def check(cond: bool, msg: str, fails: list[str]) -> None:
    if not cond:
        fails.append(msg)


# --------------------------------------------------------------------------- #
# seeding (through the API, as a person or the test machine key would)
# --------------------------------------------------------------------------- #

def upload(api, name: str, data: bytes, ctype: str) -> dict:
    b = "----uifit" + uuid.uuid4().hex
    body = (f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
            f"Content-Type: {ctype}\r\n\r\n").encode() + data + f"\r\n--{b}--\r\n".encode()
    return api.ok("POST", "/api/upload", raw=body, headers={"Content-Type": f"multipart/form-data; boundary={b}"})


def seed_content(s: Scratch) -> dict:
    o = s.api("Owner")
    bots = o.ok("GET", "/api/bots")
    bots = bots.get("bots", bots) if isinstance(bots, dict) else bots
    ids = {b["name"]: b["id"] for b in bots}
    atlas = ids["Atlas"]

    def thread(title):
        return o.ok("POST", "/api/threads", {"bot_id": atlas, "title": title})["id"]

    def post(tid, role, content):
        o.ok("POST", f"/api/threads/{tid}/messages", {"role": role, "content": content})

    t = thread("Trail notes")
    for i in range(12):
        post(t, "user", f"Question {i} about the river trail?")
        post(t, "assistant", TABLE if i % 2 else CODE)
    doc = upload(o, "soup-recipe.txt", b"Lentil soup: onion, carrots, lentils, stock.\n", "text/plain")
    d = thread("Soup recipe")
    post(d, "user", "Can you turn this into a shopping list?")
    post(d, "user", f"[[doc:{doc['id']}|{doc['name']}]]")
    post(d, "assistant", "Shopping list:\n\n- onion\n- carrots\n- lentils")
    q = thread("Quick question")
    post(q, "user", "How many grams in a cup of flour?")
    post(q, "assistant", "About 125 g for plain flour.")
    m = s.machine()
    for level in ("info", "ok", "warn", "error", "info"):
        m.ok("POST", "/api/inject", {"channel": "system", "content": f"A {level} notice.\n\nDetails here.",
                                     "metadata": {"notice": {"level": level}}})
    return {"atlas": atlas, "names": ids}


# --------------------------------------------------------------------------- #
# browser helpers
# --------------------------------------------------------------------------- #

class Page:
    def __init__(self, browser, s: Scratch, kind: str, *, width: int | None = None, profile: str | None = "Owner",
                 lang: str = "en", path: str = "/", init: str = ""):
        opts = dict({"phone": PHONE, "tablet": TABLET}.get(kind, DESKTOP))
        if width:
            opts["viewport"] = {"width": width, "height": opts["viewport"]["height"]}
        self.phone = kind == "phone"
        self.ctx = browser.new_context(**opts)
        self.ctx.add_init_script(INIT_JS)
        self.ctx.add_init_script(f"try{{localStorage.setItem('dispatch-lang','{lang}')}}catch(e){{}}")
        if init:
            self.ctx.add_init_script(init)
        if profile:     # None: a fresh browser, which lands on the shared default profile
            self.ctx.add_cookies(s.api(profile).cookies_for_playwright(s.base))
        self.pg = self.ctx.new_page()
        self.pg.set_default_timeout(15000)
        self.errors: list[str] = []
        self.pg.on("pageerror", lambda e: self.errors.append(str(e)[:200]))
        self.pg.goto(s.base + path)
        self.pg.wait_for_function("() => document.readyState === 'complete'")
        self.pg.wait_for_selector("#bot-list .bot-btn", state="attached")
        self.wait(1000)
        if profile is None:
            return      # the first-run cards stay up: c_cards measures them
        for _ in range(5):
            if not self.click_if(".privacy-card-ok, .privacy-card-later"):
                break

    def wait(self, ms: int = 300) -> None:
        self.pg.wait_for_timeout(ms)

    def visible(self, sel: str) -> bool:
        try:
            return self.pg.locator(sel).first.is_visible()
        except Exception:
            return False

    def click_if(self, sel: str) -> bool:
        if self.visible(sel):
            self.pg.locator(sel).first.click()
            self.wait(300)
            return True
        return False

    def bots_view(self) -> None:
        # S9: from 600 to 1023px the rail is a drawer behind the list header's bot switcher
        if not self.phone and self.pg.evaluate(
                "() => { const b = document.getElementById('tl-bot-switch'); return !!b && !b.disabled"
                " && !document.getElementById('app').classList.contains('rail-open'); }"):
            self.pg.locator("#tl-bot-switch").click()
            self.wait(400)
            return
        if self.phone:
            self.click_if("#mobile-tabs .tab[data-view=bots]")
            if not self.visible("#bot-list") and self.visible("#back-btn"):
                self.pg.locator("#back-btn").click()
                self.wait(300)
                self.click_if("#mobile-tabs .tab[data-view=bots]")

    def rail_item(self, sel: str, act: str) -> None:
        """Press a rail-foot button. On a desktop with a profile in use Settings, Switch profile and
        Sign out are folded into the profile button's menu (S9): use the menu item then."""
        self.bots_view()
        if self.visible(sel):
            self.pg.locator(sel).click()
            return
        self.pg.locator("#profile-chip").click()
        self.pg.wait_for_selector(f"#profile-menu [data-act='{act}']", state="visible")
        self.pg.locator(f"#profile-menu [data-act='{act}']").click()

    def open_settings(self) -> None:
        self.rail_item("#manage-bots", "settings")
        self.pg.wait_for_selector("#botmanager", state="visible")

    def open_bot(self, name: str) -> None:
        self.bots_view()
        self.pg.locator(f"#bot-list .bot-btn[aria-label='{name}']").first.click()
        self.wait(700)
        if self.phone and not self.visible("#threads .thread-item"):
            self.click_if("#mobile-tabs .tab[data-view=threads]")

    def open_thread(self, bot: str, title: str) -> None:
        self.open_bot(bot)
        if self.pg.locator("#threads .thread-item", has_text=title).count() == 0:
            # machine-made threads sit in the collapsed "System notices" section (v245)
            self.click_if(".thread-section-head--system[aria-expanded='false']")
        self.pg.locator("#threads .thread-item", has_text=title).first.click()
        self.pg.wait_for_selector("#messages .msg", state="visible")
        self.wait(900)

    def cls(self) -> float:
        return self.pg.evaluate("() => { const v = window.__cls || 0; window.__cls = 0; return v; }")

    def close(self) -> None:
        self.ctx.close()


# --------------------------------------------------------------------------- #
# the checks
# --------------------------------------------------------------------------- #

def c_search(browser, s, fails):
    for kind in ("phone", "desktop"):
        p = Page(browser, s, kind)
        p.open_bot("Atlas")
        p.pg.locator("#search-btn").click()
        p.pg.wait_for_selector("#search-input", state="visible")
        p.wait(700)
        p.cls()
        tops, shift = [], 0.0
        for q in (None, "river", "zebra crossing violin", ""):
            if q is not None:
                p.pg.fill("#search-input", q)
                p.wait(1200)
            tops.append(p.pg.eval_on_selector("#search-input", RECT)["y"])
            shift += p.cls()
        hits = p.pg.locator("#search-results .search-hit").count()
        check(max(tops) - min(tops) <= 1, f"search/{kind}: the field moved {max(tops) - min(tops):.0f}px while typing ({tops})", fails)
        check(shift < 0.01, f"search/{kind}: layout shift {shift:.3f} while results changed", fails)
        p.pg.fill("#search-input", "river")
        p.wait(1200)
        hits = p.pg.locator("#search-results .search-hit").count()
        check(hits > 0, f"search/{kind}: no hits for 'river' (the seed has them)", fails)
        p.close()


def c_composer(browser, s, fails):
    for width in (320, 390):
        s.stub._srv.delay = 30.0
        p = Page(browser, s, "phone", width=width)
        try:
            p.open_thread("Atlas", "Quick question")
            # Keyboard-up height: the thread is taller than the view, so the status line has to
            # be scrolled into view when it appears.
            p.pg.set_viewport_size({"width": width, "height": 508})
            p.pg.fill("#input", "One more thing")
            p.pg.locator("#input").dispatch_event("input")
            idle = p.pg.eval_on_selector("#send", RECT)
            p.pg.locator("#send").click()
            p.pg.wait_for_selector("#stop:not(.hidden)", state="visible")
            p.wait(600)
            m = p.pg.evaluate("""() => { const ta = document.getElementById('input');
                return {ph: ta.getAttribute('placeholder'), client: ta.clientHeight, scroll: ta.scrollHeight,
                        h: ta.getBoundingClientRect().height, value: ta.value}; }""")
            check(m["value"] == "", f"composer/{width}: the field was not cleared after Send", fails)
            # An empty textarea's scrollHeight is its placeholder's height in Chromium: a hint
            # that wraps either grows the field to two lines or is cut off inside one.
            check(m["h"] <= 46, f"composer/{width}: the field grew to {m['h']:.0f}px for its hint ({m['ph']!r})", fails)
            check(m["scroll"] <= m["client"] + 1,
                  f"composer/{width}: the hint {m['ph']!r} needs {m['scroll']}px in a {m['client']}px field", fails)
            # One slot: with nothing typed Stop stands where Send was; typing brings Send back beside it.
            check(p.visible("#stop") and not p.visible("#send"), f"composer/{width}: with an empty field Stop and Send both show", fails)
            st = p.pg.eval_on_selector("#stop", RECT)
            check(abs((st["x"] + st["w"]) - (idle["x"] + idle["w"])) <= 2,
                  f"composer/{width}: Stop is not in Send's place (stop right {st['x'] + st['w']:.0f}, send right {idle['x'] + idle['w']:.0f})", fails)
            line = p.pg.evaluate("() => (document.querySelector('#messages .typing .turn-phase .ui-wait__text') || {}).textContent || ''")
            check(line == "Working…", f"composer/{width}: the working bot shows no status line in words ({line!r})", fails)
            vis = p.pg.evaluate("""() => { const l = document.querySelector('#messages .typing .turn-phase'), m = document.getElementById('messages');
                return {ok: !!l && l.getBoundingClientRect().bottom <= m.getBoundingClientRect().bottom + 1,
                        line: l && Math.round(l.getBoundingClientRect().bottom), box: Math.round(m.getBoundingClientRect().bottom),
                        gap: Math.round(m.scrollHeight - m.scrollTop - m.clientHeight)}; }""")
            check(vis["ok"], f"composer/{width}: the status line is below the visible part of the chat ({vis})", fails)
            check(not p.visible("#waiting"), f"composer/{width}: the composer foot still repeats the waiting note", fails)
            p.pg.fill("#input", "and a follow-up")
            p.pg.locator("#input").dispatch_event("input")
            p.wait(200)
            check(p.visible("#stop") and p.visible("#send"), f"composer/{width}: a typed follow-up does not bring Send back", fails)
            p.pg.fill("#input", "")
            p.pg.locator("#input").dispatch_event("input")
        finally:
            s.stub._srv.delay = 0.0
        t0 = time.monotonic()
        p.click_if("#stop")
        p.pg.wait_for_selector("#stop.hidden", state="attached", timeout=40000)
        took = time.monotonic() - t0
        # The stub was holding its reply for 30 s: a Stop that works ends the turn at once.
        check(took < 8, f"composer/{width}: Stop did not stop the direct bot's reply (the turn ran {took:.0f}s more)", fails)
        p.wait(500)
        p.wait(800)
        # Text already shown is kept and its time line says so; with nothing shown, a line stands in for it.
        note = p.pg.evaluate("() => (document.querySelector('#messages .turn-stopped, #messages .msg:last-of-type .msg-stopped') || {}).textContent || ''")
        check("Reply stopped." in note, f"composer/{width}: a stopped reply left no word in the chat ({note!r})", fails)
        cut = p.pg.locator("#messages .msg-voice-cut").count()
        check(cut == 0, f"composer/{width}: a typed chat's stopped reply reads as cut off in voice chat", fails)
        ph = p.pg.eval_on_selector("#input", "e => e.getAttribute('placeholder')")
        check(ph == "Type a message…", f"composer/{width}: the normal hint did not return after the reply ({ph!r})", fails)
        p.close()


def c_notices(browser, s, fails):
    for kind in ("phone", "desktop"):
        p = Page(browser, s, kind)
        p.open_thread("Nova", "System")
        rows = p.pg.eval_on_selector_all("summary.notice-summary", "es => es.map(e => e.getBoundingClientRect().height)")
        check(len(rows) >= 5, f"notices/{kind}: expected 5 notice rows, saw {len(rows)}", fails)
        if kind == "phone":
            check(min(rows or [0]) >= 44, f"notices/phone: rows {min(rows or [0]):.0f}px high (< 44)", fails)
        else:
            check(max(rows or [99]) < 30, f"notices/desktop: rows grew to {max(rows or [99]):.0f}px (desktop stays compact)", fails)
        p.close()


def c_doc(browser, s, fails):
    for kind in ("phone", "desktop"):
        p = Page(browser, s, kind)
        p.open_thread("Atlas", "Soup recipe")
        m = p.pg.evaluate("""() => {
            const msg = [...document.querySelectorAll('#messages .msg.user')].find(x => x.querySelector('.doc-card'));
            if (!msg) return null;
            const b = msg.querySelector('.bubble').getBoundingClientRect();
            const card = msg.querySelector('.doc-card'), r = card.getBoundingClientRect();
            const link = card.querySelector('a[href$="/download"]'), prev = card.querySelector('a[href$="/raw"]');
            const at = (x, y) => { const e = document.elementFromPoint(x, y); return e && e.closest('a'); };
            return {bubble: b.width * b.height, link_h: link.getBoundingClientRect().height,
                    prev_h: prev.getBoundingClientRect().height, prev_w: prev.getBoundingClientRect().width,
                    icon_hits_link: at(r.left + 18, r.top + r.height / 2) === link,
                    edge_hits_link: at(r.left + 30, r.top + 2) === link,
                    end_hits_preview: at(r.right - 8, r.top + r.height / 2) === prev}; }""")
        if not m:
            fails.append(f"doc/{kind}: the document message did not render")
            p.close()
            continue
        check(m["bubble"] == 0, f"doc/{kind}: an empty bubble ({m['bubble']:.0f} px^2) under the document card", fails)
        check(m["icon_hits_link"], f"doc/{kind}: a tap on the card's icon does not reach the download link", fails)
        check(m["edge_hits_link"], f"doc/{kind}: a tap on the card's top edge does not reach the download link", fails)
        check(m["end_hits_preview"], f"doc/{kind}: the card's end is not the preview link", fails)
        check(m["prev_w"] >= 16 and m["prev_h"] >= 16, f"doc/{kind}: the preview link is {m['prev_w']:.0f}x{m['prev_h']:.0f}", fails)
        if kind == "phone":
            check(m["link_h"] >= 44, f"doc/phone: the download link is {m['link_h']:.0f}px high (< 44)", fails)
            check(m["prev_h"] >= 44, f"doc/phone: the preview link is {m['prev_h']:.0f}px high (< 44)", fails)
        p.close()


def c_code(browser, s, fails):
    p = Page(browser, s, "phone")
    p.open_thread("Atlas", "Trail notes")
    p.pg.evaluate("() => document.querySelector('#messages .ui-codeblock').scrollIntoView({block: 'center'})")
    p.wait(400)
    for sel in ('.ui-codeblock__button[data-md-do="wrap"]', ".ui-codeblock__button:not([data-md-do])"):
        r = p.pg.eval_on_selector(f"#messages {sel}", RECT)
        check(round(r["w"]) >= 44 and round(r["h"]) >= 44, f"code/phone: {sel} is {r['w']:.0f}x{r['h']:.0f} (< 44)", fails)
    over = p.pg.evaluate("() => document.documentElement.scrollWidth - innerWidth")
    check(over <= 0, f"code/phone: the page scrolls sideways by {over}px", fails)
    p.close()


def c_tabs(browser, s, fails):
    p = Page(browser, s, "phone")
    cur = "() => [...document.querySelectorAll('#mobile-tabs .tab.active')].map(t => t.dataset.view || t.dataset.action)"
    aria = "() => [...document.querySelectorAll('#mobile-tabs .tab[aria-current]')].map(t => t.dataset.view || t.dataset.action)"
    p.bots_view()
    check(p.pg.evaluate(cur) == ["bots"], f"tabs: on the roster {p.pg.evaluate(cur)} is current, not bots", fails)
    p.open_thread("Atlas", "Quick question")
    check(p.pg.evaluate(cur) == ["threads"] and p.pg.evaluate(aria) == ["threads"],
          f"tabs: in an open chat {p.pg.evaluate(cur)} is current, not Chats", fails)
    # The tab bar hides inside a conversation (c_focus): Back to the list, where it is.
    p.pg.locator("#back-btn").click()
    p.wait(500)
    p.pg.locator("#tab-new-chat").click()
    p.wait(900)
    check("new-chat" not in p.pg.evaluate(cur), "tabs: the New chat action is marked current", fails)
    p.close()


def c_settings(browser, s, fails):
    sizes = """(sel) => [...document.querySelectorAll(sel)].filter(e => { const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; })
        .map(e => [Math.round(e.getBoundingClientRect().height), (e.innerText || e.getAttribute('aria-label') || e.id).trim().slice(0, 30)])"""
    probes = [(None, "#settings-search"), ("people", "#spane-people .btn-secondary"),
              ("characters", "#spane-characters .cp-chip"), ("connections", "#spane-connections button.cxn-mx-more"),
              ("connections", "#spane-connections .cxn-mxn-job > .set-more > summary"),
              ("system", "#spane-system :is(.btn-primary, .btn-secondary)")]
    for kind in ("phone", "desktop"):
        p = Page(browser, s, kind)
        p.open_settings()
        p.wait(800)
        seen = 0
        for sec, sel in probes:
            if sec:
                if p.phone:
                    p.click_if("#settings-back")
                p.pg.locator(f"#stab-{sec}").click()
                p.wait(1200)
            got = p.pg.evaluate(sizes, sel)
            seen += len(got)
            for h, what in got:
                if kind == "phone":
                    check(h >= 44, f"settings/phone: {sel} '{what}' is {h}px high (< 44)", fails)
                else:
                    check(h <= 40, f"settings/desktop: {sel} '{what}' grew to {h}px (desktop keeps its size)", fails)
        check(seen >= 8, f"settings/{kind}: only {seen} controls found to measure", fails)
        p.close()


def c_settings_search(browser, s, fails):
    state = """() => { const R = (e) => { const r = e.getBoundingClientRect();
                return {l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom)}; };
            const list = document.getElementById('settings-search-results');
            const top = (e) => { const r = e.getBoundingClientRect(); const y = r.top + r.height / 2;
                return [r.left + 6, r.right - 6].every((x) => e.contains(document.elementFromPoint(x, y))); };
            const lr = list.getBoundingClientRect();
            const rows = [...list.children].filter((e) => { const r = e.getBoundingClientRect(); return r.top >= lr.top && r.bottom <= lr.bottom; });
            return {box: R(document.getElementById('settings-search')), nav: R(document.getElementById('settings-nav')),
                slid: document.getElementById('settings-nav').scrollLeft, dialog: R(document.getElementById('botmanager')),
                dialogScroll: [document.getElementById('botmanager').scrollLeft, document.getElementById('botmanager').scrollTop],
                list: list.hidden ? null : R(list), rows: rows.length, covered: rows.filter((e) => !top(e)).length}; }"""
    for size, lang in ((None, "en"), ((660, 430), "en"), (None, "ar")):
        init = f"try{{localStorage.setItem('dispatch-settings-size', JSON.stringify({{w:{size[0]},h:{size[1]}}}))}}catch(e){{}}" if size else ""
        p = Page(browser, s, "desktop", lang=lang, init=init)
        p.pg.set_viewport_size({"width": 1440, "height": 900})
        p.open_settings()
        p.wait(800)
        tag = f"settings-search/{'small' if size else 'default'}/{lang}"
        p.pg.locator("#settings-search").focus()
        p.wait(200)
        before = p.pg.evaluate(state)
        p.pg.keyboard.type("a", delay=40)
        p.wait(600)
        for step in range(14):
            m = p.pg.evaluate(state)
            if not m["list"]:
                fails.append(f"{tag}: no results opened")
                break
            check(m["box"] == before["box"], f"{tag}: the box moved from {before['box']} to {m['box']} (step {step})", fails)
            check(m["slid"] == 0 and m["dialogScroll"] == [0, 0], f"{tag}: the window slid {m['slid']} {m['dialogScroll']} (step {step})", fails)
            d, li = m["dialog"], m["list"]
            check(li["l"] >= d["l"] and li["r"] <= d["r"] and li["t"] >= d["t"] and li["b"] <= d["b"],
                  f"{tag}: the results {li} leave the window {d}", fails)
            check(m["rows"] >= 2 and m["covered"] == 0, f"{tag}: {m['covered']} of {m['rows']} results are covered", fails)
            p.pg.keyboard.press("ArrowDown")
            p.wait(60)
        p.close()


def c_profile_menu(browser, s, fails):
    for kind, size, lang in (("phone", None, "en"), ("desktop", None, "en"), ("desktop", (1000, 420), "en"),
                             ("phone", None, "ar"), ("desktop", None, "ar")):
        p = Page(browser, s, kind, lang=lang)
        if size:
            p.pg.set_viewport_size({"width": size[0], "height": size[1]})
            p.wait(400)
        p.bots_view()
        p.pg.locator("#profile-chip").click()
        p.wait(500)
        m = p.pg.evaluate("""() => { const R = (id) => { const e = document.getElementById(id); if (!e || e.hidden) return null;
                const s = getComputedStyle(e); if (s.display === 'none') return null; const r = e.getBoundingClientRect();
                return r.width ? {l: r.left, t: r.top, r: r.right, b: r.bottom} : null; };
            return {menu: R('profile-menu'), chip: R('profile-chip'), sw: R('switch-profile'), lock: R('lock-now'),
                    tabs: R('mobile-tabs'), vw: innerWidth, vh: innerHeight}; }""")
        tag = f"profile-menu/{kind}{'-short' if size else ''}/{lang}"
        mn = m["menu"]
        if not mn:
            fails.append(f"{tag}: the menu did not open")
            p.close()
            continue
        inter = lambda a, b: bool(a and b and a["l"] < b["r"] - 1 and b["l"] < a["r"] - 1 and a["t"] < b["b"] - 1 and b["t"] < a["b"] - 1)
        check(mn["l"] >= 7 and mn["t"] >= 7 and mn["r"] <= m["vw"] - 7 and mn["b"] <= m["vh"] - 7, f"{tag}: the menu leaves the viewport {mn}", fails)
        for name in ("chip", "sw", "lock", "tabs"):
            check(not inter(mn, m[name]), f"{tag}: the menu covers {name}", fails)
        p.pg.keyboard.press("Escape")
        p.wait(300)
        check(p.pg.evaluate("() => document.activeElement && document.activeElement.id") == "profile-chip",
              f"{tag}: Escape does not return focus to the chip", fails)
        p.close()


def c_bot_names(browser, s, fails):
    p = Page(browser, s, "desktop")
    btns = p.pg.evaluate("""() => [...document.querySelectorAll('#bot-list .bot-btn')].map(b =>
        ({name: b.getAttribute('aria-label'), title: b.getAttribute('title'), tip: !!b.querySelector('.bot-name-tip')}))""")
    check(len(btns) >= 3, f"bot-names: only {len(btns)} bots on the rail", fails)
    for b in btns:
        check(bool(b["name"]) and b["title"] == b["name"], f"bot-names: {b['name']!r} has no hover name (title {b['title']!r})", fails)
        check(not b["tip"], f"bot-names: {b['name']!r} still carries the clipped styled tip", fails)
    over = p.pg.evaluate("() => { const l = document.querySelector('#bot-list .ui-picker__row'); return l.scrollWidth - l.clientWidth; }")
    check(over <= 0, f"bot-names: the rail's content overflows it sideways by {over}px", fails)
    p.close()


def c_scroll_button(browser, s, fails):
    place = """() => { const sb = document.getElementById('scroll-bottom'), c = document.getElementById('composer');
        return {shown: !sb.classList.contains('hidden'), gap: c.getBoundingClientRect().top - sb.getBoundingClientRect().bottom}; }"""
    mid = "() => { const m = document.getElementById('messages'); m.scrollTop = m.scrollHeight / 3; }"
    for kind in ("phone", "desktop"):
        p = Page(browser, s, kind)
        p.open_thread("Atlas", "Trail notes")
        for state in ("empty", "long draft", "attachment"):
            if state == "long draft":
                p.pg.fill("#input", "line\n" * 8 + "end")
                p.pg.locator("#input").dispatch_event("input")
            if state == "attachment":
                p.pg.fill("#input", "")
                p.pg.locator("#input").dispatch_event("input")
                p.pg.set_input_files("#composer-files input[type=file]", files=[{"name": "note.txt", "mimeType": "text/plain", "buffer": b"a note"}])
            p.wait(700)
            p.pg.evaluate(mid)
            p.wait(600)
            m = p.pg.evaluate(place)
            check(m["shown"], f"scroll-button/{kind}/{state}: not shown while scrolled up", fails)
            check(m["gap"] >= 8, f"scroll-button/{kind}/{state}: {-m['gap']:.0f}px over the composer (gap {m['gap']:.0f})", fails)
        p.close()


def c_small_actions(browser, s, fails):
    p = Page(browser, s, "phone")
    p.bots_view()
    p.pg.locator("#tools-menu-btn").click()
    p.wait(400)
    p.pg.locator("#tools-menu #fs-chip, #tools-menu .tools-item:has-text('Files')").first.click()
    p.pg.wait_for_selector(".fs-wipe-btn", state="visible")
    p.wait(500)          # the pane scales in: measure it at rest (43.4 px mid-animation)
    r = p.pg.eval_on_selector(".fs-wipe-btn", RECT)
    why = p.pg.eval_on_selector(".fs-wipe-btn", "e => { const c = getComputedStyle(e); return [c.minHeight, c.height, c.fontSize, innerWidth, matchMedia('(max-width: 768px)').matches, matchMedia('(pointer: coarse)').matches, e.getBoundingClientRect().height]; }")
    check(round(r["h"]) >= 44, f"small-actions: 'Delete this & older' is {r['h']:.0f}px high (< 44) {why}", fails)
    p.close()
    # A failed reply carries Retry. (Stopping a reply used to be the way to get one, while
    # Stop could not stop a direct bot; it now does, and keeps the reply.)
    s.stub._srv.fail = True
    p = Page(browser, s, "phone")
    try:
        p.open_thread("Atlas", "Quick question")
        p.pg.fill("#input", "And one more?")
        p.pg.locator("#input").dispatch_event("input")
        p.pg.locator("#send").click()
        p.pg.wait_for_selector("#messages .retry-btn", state="visible", timeout=40000)
    finally:
        s.stub._srv.fail = False
    r = p.pg.eval_on_selector("#messages .retry-btn", RECT)
    check(round(r["h"]) >= 44, f"small-actions: Retry is {r['h']:.0f}px high (< 44)", fails)
    p.close()


def c_search_text(browser, s, fails):
    p = Page(browser, s, "desktop")
    p.open_bot("Atlas")
    p.pg.locator("#search-btn").click()
    p.pg.wait_for_selector("#search-input", state="visible")
    named = p.pg.get_by_role("textbox", name="Search messages", exact=True).count()
    check(named == 1, "search-text: the search field's accessible name is not 'Search messages' (it leaned on the placeholder)", fails)
    p.pg.fill("#search-input", "river")
    p.wait(1200)
    snips = p.pg.eval_on_selector_all("#search-results .sh-snip", "es => es.map(e => [e.innerText, e.querySelectorAll('mark').length])")
    check(len(snips) > 0, "search-text: no hits for 'river'", fails)
    for text, marks in snips:
        check("**" not in text and "|" not in text, f"search-text: raw markdown in an excerpt: {text[:80]!r}", fails)
        check(marks > 0, f"search-text: the match is not highlighted in {text[:60]!r}", fails)
    check(p.pg.locator("#search-input").get_attribute("aria-labelledby") == "search-title", "search-text: no aria-labelledby", fails)
    p.close()
    p = Page(browser, s, "phone")
    p.open_bot("Atlas")
    p.pg.locator("#search-btn").click()
    fs = p.pg.eval_on_selector("#search-input", "e => parseFloat(getComputedStyle(e).fontSize)")
    check(fs >= 16, f"search-text/phone: the field's text is {fs}px (iOS zooms the page below 16px)", fails)
    p.close()


def c_captions(browser, s, fails):
    for width in (320, 390):
        for lang in ("en", "de"):
            p = Page(browser, s, "phone", width=width, lang=lang)
            p.bots_view()
            m = p.pg.evaluate("""() => ({
                tabs: [...document.querySelectorAll('#mobile-tabs .tab')].map(t => parseFloat(getComputedStyle(t.querySelector('.tab-label')).fontSize)),
                gear: [...document.querySelectorAll('.app[data-view="bots"] .gear-btn[data-label]')].filter(b => b.getBoundingClientRect().width > 0)
                        .map(b => parseFloat(getComputedStyle(b, '::after').fontSize)),
                bar: document.getElementById('mobile-tabs').getBoundingClientRect().height,
                labels: [...document.querySelectorAll('#mobile-tabs .tab-label')].map(l => { const r = l.getBoundingClientRect(), t = l.closest('.tab').getBoundingClientRect(); return r.left >= t.left - 1 && r.right <= t.right + 1; })})""")
            tag = f"captions/{lang}/{width}"
            check(min(m["tabs"]) >= 12, f"{tag}: tab-bar captions are {min(m['tabs'])}px (< 12)", fails)
            check(bool(m["gear"]) and min(m["gear"]) >= 12, f"{tag}: account-row captions are {min(m['gear'] or [0])}px (< 12)", fails)
            check(abs(m["bar"] - 56) <= 1, f"{tag}: the tab bar is {m['bar']}px high (56 expected)", fails)
            check(all(m["labels"]), f"{tag}: a tab caption runs outside its tab", fails)
            p.close()


def c_paths(browser, s, fails):
    for kind in ("phone", "desktop"):
        p = Page(browser, s, kind)
        p.open_settings()
        p.wait(600)
        found = 0
        for sec in ("account", "plugins"):
            if p.phone:
                p.click_if("#settings-back")
            p.pg.locator(f"#stab-{sec}").click()
            p.wait(1200)
            sizes = p.pg.evaluate("""() => [...document.querySelectorAll('#sec-note .sec-path, .tools-path-note .tools-path')]
                .filter(e => e.getBoundingClientRect().width > 0).map(e => parseFloat(getComputedStyle(e).fontSize))""")
            found += len(sizes)
            for fs in sizes:
                check(fs >= 12.5, f"paths/{kind}/{sec}: a server path is set at {fs}px", fails)
            over = p.pg.evaluate("() => document.documentElement.scrollWidth - innerWidth")
            check(over <= 0, f"paths/{kind}/{sec}: the page scrolls sideways by {over}px", fails)
        check(found >= 2, f"paths/{kind}: found {found} server paths to measure", fails)
        p.close()


def c_signin(browser, s, fails):
    owner = s.seed()["profiles"]["Owner"]
    for kind in ("phone", "desktop"):
        p = Page(browser, s, kind, profile=None)
        for _ in range(5):
            if not p.click_if(".privacy-card-ok, .privacy-card-later"):
                break
        p.rail_item("#switch-profile", "switch")
        p.pg.wait_for_selector("#lock-tiles .signin-tile", state="visible")
        p.wait(400)
        say = """() => ({sub: document.getElementById('lock-sub').innerText.trim(),
                         prompts: document.querySelectorAll('#lock-tiles .signin-prompt').length})"""
        picker = p.pg.evaluate(say)
        check(picker["prompts"] == 0 and picker["sub"] == "Pick your profile to continue.",
              f"signin/{kind}: the picker repeats its instruction or lost it ({picker})", fails)
        rows = p.pg.evaluate("""() => { const by = {}; for (const b of document.querySelectorAll('#lock-tiles .signin-tile')) {
                const r = b.getBoundingClientRect(); (by[Math.round(r.top)] = by[Math.round(r.top)] || []).push(Math.round(r.bottom)); }
            return Object.values(by).map(v => Math.max(...v) - Math.min(...v)); }""")
        check(max(rows or [0]) <= 1, f"signin/{kind}: tiles in one row end {max(rows or [0])}px apart", fails)
        p.pg.locator(f".signin-tile[data-profile='{owner['id']}']").click()
        p.pg.wait_for_selector("#signin-secret", state="visible")
        cred = p.pg.evaluate(say)
        check(cred["sub"] == "Enter your PIN", f"signin/{kind}: the PIN step still says {cred['sub']!r}", fails)
        p.pg.fill("#signin-secret", "0000")
        p.pg.locator(".signin-go").click()
        p.pg.wait_for_selector("#signin-cred-error:not([hidden])", state="visible")
        check(p.pg.evaluate(say)["sub"] == "Enter your PIN", f"signin/{kind}: a wrong PIN changed the step's instruction", fails)
        if kind == "phone":
            for bid in ("lock-forgot", "lock-cancel"):
                h = p.pg.eval_on_selector(f"#{bid}", "e => e.getBoundingClientRect().height")
                check(round(h) >= 44, f"signin/phone: #{bid} is {h:.0f}px high (< 44)", fails)
        p.pg.locator(".signin-back").click()
        p.wait(400)
        back = p.pg.evaluate(say)
        check(back["sub"] == "Pick your profile to continue.", f"signin/{kind}: Back left the instruction at {back['sub']!r}", fails)
        p.close()


def c_health_bar(browser, s, fails):
    for width in (320, 390):
        p = Page(browser, s, "phone", width=width)
        p.open_settings()
        p.click_if("#settings-back")
        p.pg.locator("#stab-system").click()
        p.pg.wait_for_selector(".sys-health-bar .dash-updated", state="attached")
        p.wait(1500)
        m = p.pg.evaluate("""() => { const u = document.querySelector('.sys-health-bar .dash-updated'), bar = u.parentElement;
            return {w: u.getBoundingClientRect().width, h: u.getBoundingClientRect().height, bar: bar.getBoundingClientRect().width, text: u.innerText}; }""")
        check(m["w"] >= m["bar"] * 0.9 and m["h"] <= 20, f"health-bar/{width}: the timestamp is squeezed to {m['w']:.0f}x{m['h']:.0f} ({m['text']!r})", fails)
        p.close()


STREAM_REPLY = ("Here is the plan for the beds this spring, in order.\n\n## Steps\n\n"
                "1. Clear the beds and add compost.\n2. Sow lettuce and radish.\n3. Plant tomatoes once nights stay mild.\n\n"
                "> Water in the morning, not the evening.\n\n```python\nfor bed in ('north', 'south'):\n    print(bed)\n```\n\n"
                "That is all for now. Ask again in April.")


def c_stream(browser, s, fails):
    """A streamed reply: a finished block keeps its node frame after frame, nothing shows twice,
    and the end matches."""
    srv = s.stub._srv
    srv.reply, srv.word_delay = STREAM_REPLY, 0.04
    try:
        p = Page(browser, s, "desktop")
        p.open_thread("Atlas", "Quick question")
        p.pg.locator("#input").fill("What goes in the beds?")
        p.pg.locator("#send").click()
        samples = p.pg.evaluate("""async () => {
            const out = []; let tagged = null;
            for (let i = 0; i < 80; i += 1) {
                await new Promise((r) => setTimeout(r, 60));
                const md = document.querySelector('#messages .stream-md');
                if (!md) { if (out.length) break; continue; }
                const done = md.querySelector('.ui-markdown');
                const first = done && done.children.length > 1 && done.firstElementChild;
                if (first && !tagged) { tagged = first; first.dataset.probe = '1'; }
                out.push({ done: done ? done.children.length : -1,
                           kept: tagged ? (tagged.isConnected && tagged.dataset.probe === '1') : null,
                           h2: md.querySelectorAll('h2').length, li: md.querySelectorAll('li').length,
                           pre: md.querySelectorAll('pre').length });
            }
            return out;
        }""")
        p.wait(1500)
        final = p.pg.evaluate("""() => { const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
            const md = m && m.querySelector('.md, .bubble'); if (!md) return null;
            return {h2: md.querySelectorAll('h2').length, li: md.querySelectorAll('li').length, pre: md.querySelectorAll('pre').length,
                    quote: md.querySelectorAll('blockquote').length, streamLeft: !!document.querySelector('#messages .stream-md')}; }""")
        p.close()
    finally:
        srv.reply, srv.word_delay = STUB_REPLY, 0.0
    check(len(samples) >= 5, f"stream: too few frames seen while streaming ({len(samples)})", fails)
    if samples:
        check(max(x["done"] for x in samples) >= 3, f"stream: the reply did not grow block by block ({samples[-3:]})", fails)
        tagged = [x["kept"] for x in samples if x["kept"] is not None]
        check(tagged and all(tagged), "stream: a finished block was re-rendered during the stream", fails)
        check(max(x["h2"] for x in samples) <= 1 and max(x["li"] for x in samples) <= 3 and max(x["pre"] for x in samples) <= 1,
              f"stream: something showed twice while streaming ({max(samples, key=lambda x: x['li'])})", fails)
    check(final == {"h2": 1, "li": 3, "pre": 1, "quote": 1, "streamLeft": False}, f"stream: the finished reply is wrong ({final})", fails)



def c_polish(browser, s, fails):
    """Small polish: the Purple card keeps its own dark preview under a light theme, warning and
    error notices say their level in a word, an empty chat leaves the list once you leave it,
    identical search hits in one chat are one row, and a Basic profile sees a Kids chip."""
    o = s.api("Owner")
    bots = o.ok("GET", "/api/bots")
    atlas = next(b["id"] for b in (bots.get("bots", bots) if isinstance(bots, dict) else bots) if b["name"] == "Atlas")
    rt = o.ok("POST", "/api/threads", {"bot_id": atlas, "title": "Repeat answers"})["id"]
    o.ok("POST", f"/api/threads/{rt}/messages", {"role": "user", "content": "Say it three times."})
    for _ in range(3):
        o.ok("POST", f"/api/threads/{rt}/messages", {"role": "assistant", "content": "The marigold bed goes by the gate."})

    # 1. theme cards under a light theme
    p = Page(browser, s, "desktop")
    p.pg.evaluate("() => localStorage.setItem('dispatch-palette', 'daylight')")
    p.pg.reload(); p.pg.wait_for_function("() => document.readyState === 'complete'"); p.wait(1500)
    m = p.pg.evaluate("""() => { const v = (sel) => { const e = document.querySelector(sel); return e ? getComputedStyle(e).getPropertyValue('--bg-primary').trim().toLowerCase() : null; };
        return {page: getComputedStyle(document.documentElement).getPropertyValue('--bg-primary').trim().toLowerCase(),
                purple: v('.theme-card[data-palette="purple"]'), daylight: v('.theme-card[data-palette="daylight"]'),
                glacier: v('.theme-card[data-palette="glacier"]')}; }""")
    check(m["purple"] is not None, "polish: no Purple theme card in the gallery", fails)
    if m["purple"] is not None:
        check(m["purple"] not in (m["page"], m["daylight"]), f"polish: the Purple card shows the active light theme ({m})", fails)
        check(m["purple"] != m["glacier"], f"polish: the Purple card took another theme's colours ({m})", fails)
    # with the system asking for more contrast the Purple card's lines step up like every other card's
    try:
        p.pg.emulate_media(contrast="more")
        p.pg.reload(); p.pg.wait_for_function("() => document.readyState === 'complete'"); p.wait(1500)
        hc = p.pg.evaluate("""() => { const c = document.querySelector('.theme-card[data-palette="purple"]'); if (!c) return null;
            const st = getComputedStyle(c); return {border: st.getPropertyValue('--border').trim(), strong: st.getPropertyValue('--border-strong').trim()}; }""")
        check(hc is not None and hc["border"] == hc["strong"], f"polish: under prefers-contrast: more the Purple card keeps quiet lines ({hc})", fails)
    except TypeError:
        pass   # an older Playwright without the contrast emulation
    p.pg.evaluate("() => localStorage.removeItem('dispatch-palette')")
    p.close()

    # 2. notice levels in words
    p = Page(browser, s, "desktop")
    p.open_thread("Nova", "System")
    lv = p.pg.evaluate("""() => [...document.querySelectorAll('#messages .msg.notice')].map((n) => {
        const l = n.querySelector('.notice-level'); return {cls: n.className, word: l ? l.textContent.trim() : null,
        icon: !!(l && l.querySelector('svg')), shown: !!(l && l.getBoundingClientRect().width > 0)}; })""")
    warn = [x for x in lv if "notice-warn" in x["cls"]]
    err = [x for x in lv if "notice-error" in x["cls"]]
    info = [x for x in lv if "notice-info" in x["cls"]]
    check(warn and all(x["word"] == "Warning" and x["icon"] and x["shown"] for x in warn), f"polish: a warning notice does not say Warning ({warn})", fails)
    check(err and all(x["word"] == "Error" and x["icon"] and x["shown"] for x in err), f"polish: an error notice does not say Error ({err})", fails)
    check(info and all(x["word"] is None for x in info), f"polish: an info notice grew a level word ({info})", fails)

    # 3. an empty chat is listed while open, gone once you leave it, and back with its first message
    p.open_bot("Atlas")
    before = p.pg.locator("#threads .thread-item").count()
    p.pg.locator("#new-chat").click(); p.wait(1200)
    open_now = p.pg.locator("#threads .thread-item").count()
    p.pg.locator("#threads .thread-item", has_text="Quick question").first.click(); p.wait(1000)
    after = p.pg.locator("#threads .thread-item").count()
    check(open_now == before + 1, f"polish: the new chat is not listed while open ({before} -> {open_now})", fails)
    check(after == before, f"polish: an empty chat stayed in the list after leaving it ({before} -> {after})", fails)

    # 4. search: three identical hits in one chat are one row with a count
    p.pg.locator("#search-btn").click()
    p.pg.wait_for_selector("#search-input", state="visible")
    p.pg.locator("#search-input").fill("marigold"); p.wait(1200)
    hits = p.pg.evaluate("""() => [...document.querySelectorAll('#search-results .search-hit')].map((h) => ({
        more: h.nextElementSibling && h.nextElementSibling.matches('.sh-more') ? h.nextElementSibling.textContent : null}))""")
    check(len(hits) == 1 and hits[0]["more"] == "2 more like this in this chat", f"polish: identical hits were not folded ({hits})", fails)
    p.pg.keyboard.press("Escape")
    p.close()

    # 5. a Basic profile's chat header says Kids; an Owner's does not
    b = s.api("Basic")
    bb = b.ok("GET", "/api/bots")
    bb = bb.get("bots", bb) if isinstance(bb, dict) else bb
    if not bb:
        fails.append("polish: the Basic profile sees no bot to open a chat with")
        return
    tid = b.ok("POST", "/api/threads", {"bot_id": bb[0]["id"], "title": "Drawing ideas"})["id"]
    b.ok("POST", f"/api/threads/{tid}/messages", {"role": "user", "content": "Can we draw a dragon?"})
    p = Page(browser, s, "phone", profile="Basic")
    p.open_thread(bb[0]["name"], "Drawing ideas")
    chip = p.pg.evaluate("() => { const c = document.querySelector('#ch-sub .kids-chip'); return c ? {text: c.textContent, w: c.getBoundingClientRect().width} : null; }")
    check(chip is not None and chip["text"] == "Kids" and chip["w"] > 0, f"polish: no Kids chip in a Basic profile's chat header ({chip})", fails)
    p.close()
    p = Page(browser, s, "phone")
    p.open_thread("Atlas", "Quick question")
    check(p.pg.locator("#ch-sub .kids-chip").count() == 0, "polish: an Owner's chat header shows the Kids chip", fails)
    p.close()



def c_search_rtl(browser, s, fails):
    """In Arabic the search field sits inside the search dialog (it ran off the left edge)."""
    p = Page(browser, s, "phone", lang="ar")
    p.open_bot("Atlas")
    p.pg.locator("#search-btn").click()
    p.pg.wait_for_selector("#search-input", state="visible")
    p.pg.locator("#search-input").fill("trail"); p.wait(900)
    m = p.pg.evaluate("""() => { const i = document.getElementById('search-input').getBoundingClientRect();
        const box = document.querySelector('#search-backdrop .modal, #search-backdrop > *').getBoundingClientRect();
        return {il: i.left, ir: i.right, bl: box.left, br: box.right, vw: innerWidth}; }""")
    check(m["il"] >= m["bl"] - 0.5 and m["ir"] <= m["br"] + 0.5 and m["il"] >= 0,
          f"search-rtl: the search field leaves the dialog ({m})", fails)
    p.close()



BADGE_JS = """
(() => { window.__badge = [];
  navigator.setAppBadge = (n) => { window.__badge.push(n); return Promise.resolve(); };
  navigator.clearAppBadge = () => { window.__badge.push(0); return Promise.resolve(); }; })();
"""


def c_pwa(browser, s, fails):
    """Home-screen shortcuts open New chat / Search, the app badge shows the waiting chats,
    and the first start after a hidden update says "DisPatch was updated." once."""
    p = Page(browser, s, "phone", path="/?shortcut=search", init=BADGE_JS)
    p.wait(1200)
    m = p.pg.evaluate("""() => ({search: !document.getElementById('search-backdrop').classList.contains('hidden'),
        url: location.pathname + location.search, badge: window.__badge})""")
    check(m["search"], "pwa: the Search shortcut did not open search", fails)
    check(m["url"] == "/", f"pwa: the shortcut stayed in the address bar ({m['url']})", fails)
    check(bool(m["badge"]) and m["badge"][-1] > 0, f"pwa: the app badge was not set for waiting chats ({m['badge']})", fails)
    p.close()

    p = Page(browser, s, "phone", path="/?shortcut=new")
    p.wait(1500)
    m = p.pg.evaluate("""() => ({view: document.getElementById('app').dataset.view, url: location.pathname + location.search,
        empty: !!document.querySelector('#messages .empty-state, #chat-empty:not(.hidden)'),
        composer: document.activeElement && document.activeElement.id})""")
    check(m["view"] == "chat", f"pwa: the New chat shortcut did not open a chat ({m})", fails)
    check(m["url"] == "/", f"pwa: the New chat shortcut stayed in the address bar ({m['url']})", fails)
    p.close()

    once = "try{if(!sessionStorage.getItem('__seen')){sessionStorage.setItem('__seen','1');sessionStorage.setItem('dispatch-updated','1')}}catch(e){}"
    p = Page(browser, s, "desktop", init=once)
    p.wait(600)
    m = p.pg.evaluate("""() => ({toast: document.getElementById('toast').textContent,
        sr: (document.getElementById('sr-status') || {}).textContent, left: sessionStorage.getItem('dispatch-updated')})""")
    check("DisPatch was updated." in (m["toast"] or "") or "DisPatch was updated." in (m["sr"] or ""),
          f"pwa: no updated note after an update ({m})", fails)
    check(m["left"] is None, "pwa: the updated flag was not cleared (it would show again)", fails)
    p.pg.reload(); p.pg.wait_for_function("() => document.readyState === 'complete'"); p.wait(1500)
    again = p.pg.evaluate("() => document.getElementById('toast').textContent")
    check("updated" not in (again or ""), f"pwa: the updated note showed twice ({again})", fails)
    p.close()



TT_JS = """
(() => { window.__ttv = [];
  document.addEventListener('securitypolicyviolation', (e) => {
    if (!/trusted-types/.test(e.violatedDirective || e.effectiveDirective || '')) return;
    window.__ttv.push({d: e.effectiveDirective || e.violatedDirective, sample: (e.sample || '').slice(0, 60),
                       src: (e.sourceFile || '').replace(location.origin, ''), line: e.lineNumber});
  }); })();
"""
# Raw sinks still open (docs/design/trusted-types.md): the service worker registration in
# index.html's inline script, the on-demand vendor script loader (util.js loadScript) and
# i18n.js's data-i18n-html.
TT_KNOWN = (("/", "ServiceWorkerContainer register|/static/sw.js"),
            ("/static/js/util.js", "HTMLScriptElement src|/static/ui-theme/vendor/"),
            ("/static/js/i18n.js", "Element innerHTML|"))


def c_tt(browser, s, fails):
    """Report-only Trusted Types: walk the main flows and list every report. Only the known
    open sinks may report; anything else is a raw HTML write that slipped past js/trusted-html.js."""
    seen = []
    p = Page(browser, s, "desktop", init=TT_JS)
    p.open_thread("Atlas", "Trail notes")                     # markdown, tables, code (highlight.js on demand)
    p.wait(1500)
    p.pg.locator("#input").fill("Tell me about the beds")
    p.pg.locator("#send").click(); p.wait(2500)                # a streamed reply
    p.open_thread("Nova", "System")
    p.pg.locator("summary.notice-summary").first.click(); p.wait(500)   # a notice body renders on open
    p.pg.locator("#search-btn").click(); p.pg.locator("#search-input").fill("trail"); p.wait(1200)
    p.pg.keyboard.press("Escape"); p.wait(300)
    p.open_settings(); p.wait(1200)
    p.pg.keyboard.press("Escape"); p.wait(300)
    seen += p.pg.evaluate("() => window.__ttv")
    p.close()
    p = Page(browser, s, "phone", init=TT_JS)
    p.open_thread("Atlas", "Quick question")
    p.wait(800)
    seen += p.pg.evaluate("() => window.__ttv")
    p.close()
    other = [v for v in seen if not any((v.get("src") or "") == src and (v.get("sample") or "").startswith(pre)
                                        for src, pre in TT_KNOWN)]
    check(not other, f"tt: Trusted Types reports from a sink that should go through js/trusted-html.js: {other[:5]}", fails)
    if os.environ.get("UI_FIT_TT_LIST"):
        print("tt reports:", sorted({(v.get("src"), v.get("line"), v.get("sample")) for v in seen}))



NO_HAS_JS = """() => { let n = 0;
    const strip = (c) => { for (let i = c.cssRules.length - 1; i >= 0; i--) { const r = c.cssRules[i];
        if (r.selectorText !== undefined) { if (r.selectorText.includes(':has(')) { c.deleteRule(i); n++; } }
        else if (r.cssRules && c.deleteRule) strip(r); } };
    for (const sh of document.styleSheets) { try { strip(sh); } catch (e) {} } return n; }"""


def c_nohas(browser, s, fails):
    """An engine without :has() (Safari < 15.4, Firefox < 121) drops every rule that uses it.
    Remove those rules and drive the phone: the tab bar must still hide in a chat, and a tap
    and keyboard focus must still show a message's actions."""
    o = s.api("Owner")
    bots = o.ok("GET", "/api/bots")
    atlas = next(b["id"] for b in (bots.get("bots", bots) if isinstance(bots, dict) else bots) if b["name"] == "Atlas")
    tid = o.ok("POST", "/api/threads", {"bot_id": atlas, "title": "Older browser"})["id"]
    o.ok("POST", f"/api/threads/{tid}/messages", {"role": "user", "content": "Two things, please."})
    for i in range(2):
        o.ok("POST", f"/api/threads/{tid}/messages", {"role": "assistant", "content": f"Thing {i + 1}: water the beds."})
    o.ok("POST", f"/api/threads/{tid}/read", None)
    p = Page(browser, s, "phone")
    p.open_thread("Atlas", "Older browser")
    n = p.pg.evaluate(NO_HAS_JS)
    check(n > 0, "nohas: found no :has() rules to drop (the check would prove nothing)", fails)
    tabs = p.pg.evaluate("() => { const t = document.getElementById('mobile-tabs'); return getComputedStyle(t).display !== 'none' && t.getBoundingClientRect().height > 0; }")
    check(not tabs, "nohas: without :has() the tab bar shows inside a conversation (over the composer)", fails)
    p.pg.locator("#messages .msg.assistant .bubble").first.tap()
    p.wait(300)
    o = p.pg.evaluate("() => +getComputedStyle(document.querySelector('#messages .msg.assistant .msg-act-btn')).opacity")
    check(o > .5, f"nohas: without :has() a tap does not show a message's actions (opacity {o})", fails)
    f = p.pg.evaluate("""() => { const r = document.querySelectorAll('#messages .msg.assistant')[1]; r.classList.remove('acts-open');
        const c = r.querySelector('.msg-act-btn'); c.focus(); return document.activeElement === c ? +getComputedStyle(c).opacity : -1; }""")
    p.wait(200)
    check(f > .5, f"nohas: without :has() keyboard focus does not show a message's actions ({f})", fails)
    p.pg.locator("#back-btn").click()
    p.wait(500)
    tabs = p.pg.evaluate("() => getComputedStyle(document.getElementById('mobile-tabs')).display !== 'none'")
    check(tabs, "nohas: the tab bar does not come back on the list", fails)
    p.close()


def c_menus(browser, s, fails):
    p = Page(browser, s, "phone")
    p.open_thread("Atlas", "Trail notes")
    p.pg.evaluate("() => { const m = document.getElementById('messages'); m.scrollTop = m.scrollHeight; }")
    p.wait(500)
    for who in ("assistant", "user"):
        # On touch a message's ⋯ shows once you tap the message (the newest reply always has it).
        p.pg.locator(f"#messages .msg.{who}").last.locator(".bubble").tap()
        p.wait(300)
        p.pg.locator(f"#messages .msg.{who}").last.locator(".msg-more-btn").click()
        p.wait(400)
        m = p.pg.evaluate("""() => { const m = document.querySelector('.msg-menu'); if (!m) return null; const r = m.getBoundingClientRect();
            return {top: r.top, bottom: r.bottom, vh: innerHeight, rows: [...m.querySelectorAll('button')].map(b => b.getBoundingClientRect().height)}; }""")
        if not m:
            fails.append(f"menus/{who}: the ⋯ menu did not open")
            continue
        check(min(m["rows"]) >= 43.5, f"menus/{who}: menu rows {min(m['rows']):.0f}px high (< 44)", fails)
        check(m["top"] >= 0 and m["bottom"] <= m["vh"], f"menus/{who}: the menu leaves the viewport ({m['top']:.0f}-{m['bottom']:.0f})", fails)
        p.pg.keyboard.press("Escape")
        p.wait(300)
    p.close()


def c_cards(browser, s, fails):
    p = Page(browser, s, "desktop", profile=None)
    p.wait(800)
    m = p.pg.evaluate("""() => { const st = document.querySelector('.notice-stack'), h = document.querySelector('#chatview .chat-header');
        if (!st || !st.children.length || !h) return null; const a = st.getBoundingClientRect(), b = h.getBoundingClientRect();
        return {cards: st.children.length, overlap: a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom, top: a.top, hb: b.bottom}; }""")
    if not m:
        fails.append("cards: no first-run card on a fresh desktop browser to measure")
    else:
        check(not m["overlap"], f"cards: a first-run card covers the chat header (stack top {m['top']:.0f}, header bottom {m['hb']:.0f})", fails)
    p.close()


def c_rtl(browser, s, fails):
    shown = """() => Object.fromEntries(['back-btn', 'collapse-btn', 'expand-btn'].map(c => { const e = document.querySelector('.' + c);
        return [c, !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0]; }))"""
    for kind in ("phone", "desktop"):
        seen = {}
        for lang in ("en", "ar"):
            p = Page(browser, s, kind, lang=lang)
            p.open_bot("Atlas")
            seen[lang] = {"list": p.pg.evaluate(shown)}
            p.pg.locator("#threads .thread-item", has_text="Quick question").first.click()
            p.wait(900)
            seen[lang]["chat"] = p.pg.evaluate(shown)
            if lang == "ar":
                flips = p.pg.evaluate("""() => [...document.querySelectorAll('.back-btn, .collapse-btn')]
                    .filter(e => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0)
                    .map(e => getComputedStyle(e).transform)""")
                check(all(f.startswith("matrix(-1") for f in flips), f"rtl/{kind}: a visible directional button is not mirrored ({flips})", fails)
            p.close()
        check(seen["en"] == seen["ar"], f"rtl/{kind}: Arabic shows other navigation buttons than English ({seen})", fails)


def c_focus(browser, s, fails):
    """A phone conversation is a focused screen: no tab bar, the composer at the bottom edge,
    the transcript gets the room (also with the keyboard up), the tools launcher is in ⋯,
    and Reconnecting never covers the bot's name."""
    p = Page(browser, s, "phone")
    p.open_thread("Atlas", "Quick question")
    for h in (844, 508):        # 508: Android's resizes-content with the keyboard up
        p.pg.set_viewport_size({"width": 390, "height": h})
        p.pg.locator("#input").focus()
        p.wait(500)
        m = p.pg.evaluate("""() => { const tabs = document.getElementById('mobile-tabs'), c = document.getElementById('composer'),
            ms = document.getElementById('messages'); const tr = tabs.getBoundingClientRect();
            const hh = document.querySelector('#chatview .chat-header').getBoundingClientRect().height;
            return {tabs: getComputedStyle(tabs).display !== 'none' && tr.height > 0, cb: c.getBoundingClientRect().bottom,
                    mh: ms.getBoundingClientRect().height, vh: innerHeight, room: innerHeight - hh - c.getBoundingClientRect().height}; }""")
        check(not m["tabs"], f"focus/{h}: the tab bar shows inside a conversation", fails)
        check(abs(m["cb"] - m["vh"]) <= 1, f"focus/{h}: the composer ends at {m['cb']:.0f}, not the bottom edge {m['vh']}", fails)
        check(m["mh"] >= m["room"] - 2, f"focus/{h}: the transcript gets {m['mh']:.0f}px of the {m['room']:.0f}px between header and composer", fails)
    p.pg.set_viewport_size({"width": 390, "height": 844})
    p.wait(300)
    check(not p.visible("#ch-tools-btn"), "focus: the tools launcher still takes header width on a phone", fails)
    p.pg.locator("#thread-menu-btn").click()
    p.wait(300)
    if p.visible("#thread-menu [data-act='tools']"):
        p.pg.locator("#thread-menu [data-act='tools']").click()
        p.wait(500)
        check(p.visible("#tools-menu"), "focus: ⋯ → Tools & more did not open the tools sheet", fails)
        p.pg.keyboard.press("Escape")
        p.wait(300)
    else:
        fails.append("focus: the ⋯ menu has no Tools & more on a phone")
    ov = p.pg.evaluate("""() => { const o = document.getElementById('reconnect'); o.classList.remove('hidden');
        const a = o.querySelector('.reconnect-card').getBoundingClientRect(), b = document.getElementById('ch-title').getBoundingClientRect();
        o.classList.add('hidden'); return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom; }""")
    check(not ov, "focus: the Reconnecting card covers the bot's name", fails)
    p.close()


def c_enter(browser, s, fails):
    """Enter on a touch-only phone is a new line (Send sends); with a mouse it sends."""
    for kind in ("phone", "desktop"):
        p = Page(browser, s, kind)
        p.open_thread("Atlas", "Quick question")
        n = p.pg.eval_on_selector_all("#messages .msg.user", "es => es.length")
        p.pg.locator("#input").click()
        p.pg.keyboard.type("line one")
        p.pg.keyboard.press("Enter")
        p.wait(800)
        v = p.pg.input_value("#input")
        n2 = p.pg.eval_on_selector_all("#messages .msg.user", "es => es.length")
        hint = p.pg.get_attribute("#input", "enterkeyhint")
        if kind == "phone":
            check(v == "line one\n" and n2 == n, f"enter/phone: Enter did not make a new line (value {v!r}, {n2 - n} sent)", fails)
            check(hint == "enter", f"enter/phone: enterkeyhint is {hint!r}", fails)
            p.pg.locator("#send").click()
            p.wait(800)
            check(p.pg.input_value("#input") == "", "enter/phone: Send did not send the two-line message", fails)
            # a tablet with a keyboard and no trackpad is touch-only too: Ctrl+Enter sends there
            n3 = p.pg.eval_on_selector_all("#messages .msg.user", "es => es.length")
            p.pg.locator("#input").click()
            p.pg.keyboard.type("from the keyboard")
            p.pg.keyboard.press("Control+Enter")
            p.wait(800)
            n4 = p.pg.eval_on_selector_all("#messages .msg.user", "es => es.length")
            v = p.pg.input_value("#input")
            check(v == "" and n4 == n3 + 1, f"enter/phone: Ctrl+Enter did not send on a touch-only device (value {v!r}, {n4 - n3} sent)", fails)
        else:
            check(v == "" and n2 == n + 1, f"enter/desktop: Enter did not send (value {v!r}, {n2 - n} sent)", fails)
            check(hint == "send", f"enter/desktop: enterkeyhint is {hint!r}", fails)
            # Enter that confirms an input-method word (Japanese, Chinese) is not a send
            p.pg.locator("#input").fill("にほんご")
            sent = p.pg.evaluate("""() => { const i = document.getElementById('input');
                const e = new KeyboardEvent('keydown', {key: 'Enter', isComposing: true, bubbles: true, cancelable: true});
                i.dispatchEvent(e); return e.defaultPrevented; }""")
            p.wait(500)
            check(not sent and p.pg.input_value("#input") == "にほんご", "enter/desktop: an input-method Enter sent the message", fails)
            p.pg.locator("#input").fill("")
        p.close()


def c_rhythm(browser, s, fails):
    """Message rhythm: a thread opens on its unread line, one time per run, touch actions on
    demand (tap, long press as a sheet), a readable reply measure on a wide screen."""
    o = s.api("Owner")
    bots = o.ok("GET", "/api/bots")
    atlas = next(b["id"] for b in (bots.get("bots", bots) if isinstance(bots, dict) else bots) if b["name"] == "Atlas")
    tid = o.ok("POST", "/api/threads", {"bot_id": atlas, "title": "Run of replies"})["id"]
    o.ok("POST", f"/api/threads/{tid}/messages", {"role": "user", "content": "Three things, please."})
    for i in range(3):
        o.ok("POST", f"/api/threads/{tid}/messages", {"role": "assistant", "content": f"Thing {i + 1}: water the beds."})
    o.ok("POST", f"/api/threads/{tid}/read", None)
    lt = o.ok("POST", "/api/threads", {"bot_id": atlas, "title": "Long reply"})["id"]
    o.ok("POST", f"/api/threads/{lt}/messages", {"role": "assistant", "content": " ".join(["The beds want compost in March, and the tomatoes go in once nights stay mild."] * 8)})
    # 1. unread line: Trail notes has never been opened, 12 unread replies, taller than the screen
    p = Page(browser, s, "phone")
    p.open_thread("Atlas", "Trail notes")
    m = p.pg.evaluate("""() => { const d = document.querySelector('#messages .unread-sep'), box = document.getElementById('messages');
        if (!d) return null; const r = d.getBoundingClientRect(), b = box.getBoundingClientRect();
        return {text: d.textContent, inview: r.top >= b.top - 1 && r.bottom <= b.bottom + 1,
                next: d.nextElementSibling && d.nextElementSibling.classList.contains('assistant'),
                atBottom: box.scrollHeight - box.scrollTop - box.clientHeight < 4}; }""")
    check(m is not None, "rhythm: a thread with unread replies has no New messages line", fails)
    if m:
        check(m["text"] == "New messages" and m["next"], f"rhythm: the line is wrong ({m})", fails)
        check(m["inview"] and not m["atBottom"], f"rhythm: the thread did not open on the New messages line ({m})", fails)
    p.close()
    # 2. one time per run, 3. touch actions
    p = Page(browser, s, "phone")
    p.open_thread("Atlas", "Run of replies")
    times = p.pg.evaluate("""() => [...document.querySelectorAll('#messages .msg.assistant')].map(r => {
        const t = r.querySelector('.msg-time'); return t.getBoundingClientRect().width > 2; })""")
    rows = p.pg.evaluate("""() => { let n = -1; try { n = document.querySelectorAll('.msg:has(+ .msg.grouped) .msg-time:not(:has(.msg-edited, .msg-ctx-hidden))').length; } catch (e) { n = String(e); }
        const t = document.querySelector('#messages .msg.assistant .msg-time');
        return [...document.getElementById('messages').children].map(e => e.className).join(' | ') + ' sel=' + n + ' pos=' + getComputedStyle(t).position + ' w=' + t.getBoundingClientRect().width; }""")
    check(times == [False, False, True], f"rhythm: a run of three replies shows its time as {times} (want only the last; rows: {rows})", fails)
    # quiet, not hidden: Copy transparent, ⋯ faint; both operable, focusable, in the accessibility tree
    q = p.pg.evaluate("""() => [...document.querySelectorAll('#messages .msg.assistant')].map(r => {
        const c = r.querySelector('.msg-actions .msg-act-btn:not(.msg-more-btn)'), m = r.querySelector('.msg-more-btn');
        const cs = (e) => getComputedStyle(e);
        return {copy: +cs(c).opacity, more: +cs(m).opacity, pe: cs(c).pointerEvents + '/' + cs(m).pointerEvents,
                vis: cs(c).visibility + '/' + cs(m).visibility, hidden: !!(c.closest('[aria-hidden="true"]') || m.closest('[aria-hidden="true"]'))}; })""")
    check(q[0]["copy"] == 0 and 0 < q[0]["more"] < .75 and q[-1]["copy"] > .5,
          f"rhythm/touch: quiet actions {q} (want Copy transparent and ⋯ faint, the newest reply shown)", fails)
    check(all(r["pe"] == "auto/auto" and r["vis"] == "visible/visible" and not r["hidden"] for r in q),
          f"rhythm/touch: a quiet action is not operable or not in the accessibility tree ({q})", fails)
    f = p.pg.evaluate("""() => { const c = document.querySelector('#messages .msg.assistant .msg-act-btn'); c.focus();
        const r = {focused: document.activeElement === c, op: +getComputedStyle(c).opacity}; c.blur(); return r; }""")
    check(f["focused"] and f["op"] > .5, f"rhythm/touch: a quiet Copy cannot take focus or stays invisible with it ({f})", fails)
    # a keyboard walk: Tab moves through every row's Copy and ⋯, each shown while it has focus
    p.pg.evaluate("() => document.querySelector('#messages .msg.assistant .msg-act-btn').focus()")
    walk = []
    for _ in range(3):
        p.pg.keyboard.press("Tab")
        p.wait(150)
        walk.append(p.pg.evaluate("""() => { const a = document.activeElement; const row = a.closest('.msg');
            return {btn: a.classList.contains('msg-act-btn'), row: row ? [...document.querySelectorAll('#messages .msg.assistant')].indexOf(row) : -2,
                    op: +getComputedStyle(a).opacity}; }"""))
    check(all(w["btn"] and w["op"] > .5 for w in walk) and walk[1]["row"] == 1,
          f"rhythm/touch: a Tab walk does not reach the next rows' actions visibly ({walk})", fails)
    p.pg.evaluate("() => document.activeElement.blur()")
    p.pg.locator("#messages .msg.assistant .bubble").first.tap()
    p.wait(300)
    o0 = p.pg.evaluate("() => +getComputedStyle(document.querySelector('#messages .msg.assistant .msg-act-btn')).opacity")
    check(o0 > .5, "rhythm/touch: a tap on a reply does not show its actions", fails)
    # press and hold belongs to the system: no sheet, and the system's menu that follows is not cancelled
    box = p.pg.eval_on_selector("#messages .msg.assistant .bubble", RECT)
    x, y = box["x"] + 20, box["y"] + box["h"] / 2
    p.pg.evaluate("""([x, y]) => { const t = document.elementFromPoint(x, y);
        t.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, pointerType: 'touch', clientX: x, clientY: y})); }""", [x, y])
    p.wait(700)
    check(p.pg.evaluate("() => !document.querySelector('.msg-menu.msg-sheet')"),
          "rhythm/touch: holding a finger on a message still opens a sheet", fails)
    cm = p.pg.evaluate("""([x, y]) => { const t = document.elementFromPoint(x, y);
        const e = new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: x, clientY: y}); t.dispatchEvent(e);
        t.dispatchEvent(new PointerEvent('pointerup', {bubbles: true, pointerType: 'touch', clientX: x, clientY: y}));
        return e.defaultPrevented; }""", [x, y])
    check(not cm, "rhythm/touch: the system's long-press menu is cancelled (text selection lost on Android)", fails)
    p.pg.keyboard.press("Escape")
    p.wait(300)
    # a tap that ends a text selection does not toggle the actions; a plain tap on the same row does
    tap_at = """(sel) => { const r = document.querySelectorAll('#messages .msg.assistant')[1]; r.classList.remove('acts-open');
        const b = r.querySelector('.bubble'); getSelection().removeAllRanges();
        if (sel) { const range = document.createRange(); range.selectNodeContents(b.querySelector('p') || b); getSelection().addRange(range); }
        const rc = b.getBoundingClientRect(); return {x: rc.x + 10, y: rc.y + rc.height / 2}; }"""
    opened = "() => document.querySelectorAll('#messages .msg.assistant')[1].classList.contains('acts-open')"
    for sel in (False, True):
        pt = p.pg.evaluate(tap_at, sel)
        p.pg.touchscreen.tap(pt["x"], pt["y"])
        p.wait(300)
        got = p.pg.evaluate(opened)
        if sel:
            check(not got, "rhythm/touch: a tap that ends a text selection toggled the actions", fails)
        else:
            check(got, "rhythm/touch: a plain tap on a reply did not toggle its actions (the selection check would prove nothing)", fails)
    p.pg.evaluate("() => { getSelection().removeAllRanges(); document.querySelectorAll('#messages .msg.acts-open').forEach(r => r.classList.remove('acts-open')); }")
    # ⋯ on touch opens every action as a bottom sheet
    p.pg.locator("#messages .msg.assistant .bubble").first.tap()
    p.wait(300)
    p.pg.locator("#messages .msg.assistant .msg-more-btn").first.click()
    p.wait(500)
    sh = p.pg.evaluate("""() => { const m = document.querySelector('.msg-menu.msg-sheet'); if (!m) return null;
        const r = m.getBoundingClientRect(); return {bottom: innerHeight - r.bottom, w: r.width, quick: m.querySelectorAll('[data-quick]').length,
        oneRow: new Set([...m.querySelectorAll('[data-quick]')].map((q) => Math.round(q.getBoundingClientRect().top))).size === 1,
        first: (m.querySelector(':scope > .ui-menu__item:not([data-quick])') || {}).textContent || ''}; }""")
    check(sh is not None, "rhythm/touch: ⋯ on a phone does not open the actions sheet", fails)
    if sh:
        check(sh["w"] >= 360 and sh["bottom"] < 20, f"rhythm/touch: the sheet is not a bottom sheet ({sh})", fails)
        check(sh["quick"] == 2 and sh["oneRow"] and "Copy" in sh["first"], f"rhythm/touch: the sheet lacks the 👍 👎 row or Copy ({sh})", fails)
    p.pg.keyboard.press("Escape")
    p.close()
    # 4. measure at 1440
    p = Page(browser, s, "desktop")
    p.open_thread("Atlas", "Long reply")
    r = p.pg.evaluate("""() => { const c = document.querySelector('#messages .msg.assistant .msg-col');
        const probe = document.createElement('span'); probe.textContent = '0'.repeat(100); probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap';
        c.querySelector('.bubble').append(probe); const ch = probe.getBoundingClientRect().width / 100; probe.remove();
        return {w: c.querySelector('.bubble').getBoundingClientRect().width, ch}; }""")
    check(r["w"] <= 80 * r["ch"], f"rhythm/desktop: a reply's text is {r['w'] / r['ch']:.0f} characters wide at 1440 px (> 80)", fails)
    p.close()


def c_tablet(browser, s, fails):
    """600 to 1023px: the chat list and the chat side by side, the bot rail a drawer. A tool opened from
    the drawer is reachable and leaves the chat a usable width, Back and Tab stay in the drawer, a
    sign-out shuts it, and another bot's news shows on the button."""
    o = s.api("Owner")
    bots = o.ok("GET", "/api/bots")
    bots = bots.get("bots", bots) if isinstance(bots, dict) else bots
    scribe = next(b["id"] for b in bots if b["name"] == "Scribe")
    news = o.ok("POST", "/api/threads", {"bot_id": scribe, "title": "Tablet news"})["id"]
    rail_open = "() => document.getElementById('app').classList.contains('rail-open')"
    width_of = "(id) => Math.round(document.getElementById(id).getBoundingClientRect().width)"

    for width, lang in [(w, "en") for w in TABLET_WIDTHS] + [(820, "ar")]:
        tag = f"tablet/{width}/{lang}"
        p = Page(browser, s, "tablet", width=width, lang=lang)
        p.open_thread("Atlas", "Quick question")
        m = p.pg.evaluate("""() => ({list: document.getElementById('threadlist').getBoundingClientRect().width,
            chat: document.getElementById('messages').getBoundingClientRect().width, over: document.documentElement.scrollWidth - innerWidth})""")
        check(m["list"] >= 240 and m["chat"] >= 300, f"{tag}: not two usable panes ({m})", fails)
        check(m["over"] <= 0, f"{tag}: the page scrolls sideways by {m['over']}px", fails)

        # another bot has news: the button says so, and stops once it is read
        dot = "() => { const d = document.getElementById('tl-switch-dot'); return !!d && !d.hidden && d.getBoundingClientRect().width > 0; }"
        o.ok("POST", f"/api/threads/{news}/messages", {"role": "assistant", "content": f"News {width}"})
        p.wait(900)
        check(p.pg.evaluate(dot), f"{tag}: another bot's new message does not show on the Switch bot button", fails)
        o.ok("POST", f"/api/threads/{news}/read")
        p.wait(900)

        # an approval waiting in Tasks shows there too, in words as well (tasks.js paintNav sets the count)
        wait_n = p.pg.evaluate("""async () => { const t = document.getElementById('tasks-btn'), d = document.getElementById('tl-switch-dot');
            const was = [d.hidden, t.dataset.waiting]; t.classList.remove('hidden'); t.dataset.waiting = '2'; await new Promise((r) => setTimeout(r, 100));
            const on = [d.hidden, d.textContent.trim()]; t.dataset.waiting = '0'; await new Promise((r) => setTimeout(r, 100));
            return {was, on, off: d.hidden}; }""")
        check(wait_n["on"][0] is False and "2" in wait_n["on"][1] and wait_n["off"] == wait_n["was"][0],
              f"{tag}: an approval waiting in Tasks does not show on the Switch bot button ({wait_n})", fails)

        # Tab stays inside the open drawer
        p.bots_view()
        out = []
        for _ in range(30):
            p.pg.keyboard.press("Tab")
            where = p.pg.evaluate("""() => { const a = document.activeElement;
                return !a || a === document.body || a.closest('#sidebar') ? '' : (a.id || a.className || a.tagName); }""")
            if where:
                out.append(where)
        check(not out, f"{tag}: Tab leaves the open drawer for {out[:3]}", fails)

        # Back closes the drawer and stays in the app
        if not p.pg.evaluate(rail_open):
            p.bots_view()
        url = p.pg.url
        try:
            p.pg.go_back()
        except Exception:      # it left the page: the url below says so
            pass
        p.wait(700)
        here = p.pg.url == url
        check(here, f"{tag}: Back with the drawer open leaves the app ({p.pg.url})", fails)
        if not here:
            p.close()
            p = Page(browser, s, "tablet", width=width, lang=lang)
            p.open_thread("Atlas", "Quick question")
        check(not p.pg.evaluate(rail_open), f"{tag}: Back does not close the drawer", fails)

        # Settings from the drawer opens and stays (its own history entry is not taken by the drawer's)
        for how in ("tile", "menu"):
            p.bots_view()
            if how == "menu":
                p.pg.locator("#profile-chip").click()
                p.wait(300)
            p.pg.locator("#manage-bots" if how == "tile" else "#profile-menu [data-act='settings']").click()
            p.wait(1200)
            check(p.visible("#botmanager"), f"{tag}: Settings from the drawer ({how}) does not open", fails)
            check(not p.pg.evaluate(rail_open), f"{tag}: the drawer stays open under Settings ({how})", fails)
            if p.visible("#botmanager"):
                p.pg.locator("#bm-close").click()
                p.wait(500)

        # a tool from Tools & more: on top, opens, the drawer shuts, the chat keeps its room
        p.bots_view()
        p.pg.locator("#tools-menu-btn").click()
        p.wait(400)
        hit = p.pg.evaluate("""() => { const r = document.querySelector("#tools-menu [data-tool*='imagestudio']");
            if (!r) return null; const b = r.getBoundingClientRect(), x = b.x + b.width / 2, y = b.y + b.height / 2;
            const top = document.elementFromPoint(x, y); return {x, y, on: r.contains(top), top: top && (top.id || top.className)}; }""")
        check(hit is not None, f"{tag}: Image Studio is not in Tools & more", fails)
        if hit:
            check(hit["on"], f"{tag}: a tool's row is covered by '{hit['top']}'", fails)
            if hit["on"]:
                p.pg.mouse.click(hit["x"], hit["y"])
            else:                   # opened from script, so the layout is still measured
                p.pg.evaluate("() => document.querySelector(\"#tools-menu [data-tool*='imagestudio']\").click()")
            p.wait(1500)
            check(not p.pg.evaluate(rail_open), f"{tag}: the drawer stays open over the tool", fails)
            w = p.pg.evaluate("""() => { const a = [...document.querySelectorAll('.appwin')].find((e) => e.getBoundingClientRect().width > 0);
                const cs = getComputedStyle(document.getElementById('chatview')), c = document.getElementById('chatview').getBoundingClientRect();
                const r = a && a.getBoundingClientRect();
                return {win: r ? [Math.round(r.left), Math.round(r.right)] : null, chat: Math.round(document.getElementById('messages').getBoundingClientRect().width),
                        input: Math.round(document.getElementById('input').getBoundingClientRect().width), vw: innerWidth, cl: Math.round(c.left), cr: Math.round(c.right),
                        docked: document.body.className.includes('appwin-dock'), pad: cs.paddingLeft + '/' + cs.paddingRight}; }""")
            check(bool(w["win"]), f"{tag}: the tool did not open", fails)
            if w["win"]:
                check(w["win"][0] >= -1 and w["win"][1] <= w["vw"] + 1, f"{tag}: the tool leaves the screen ({w})", fails)
                check(w["chat"] >= 260 and w["input"] >= 80, f"{tag}: with the tool open the chat is {w['chat']}px and its box {w['input']}px wide ({w})", fails)
        p.close()

        # a full-page tool (the class the built-in panes put on <body>) gives the page the whole width
        p = Page(browser, s, "tablet", width=width, lang=lang)
        p.open_thread("Atlas", "Quick question")
        p.pg.evaluate("() => document.body.classList.add('tool-full')")
        p.wait(200)
        got = p.pg.evaluate(width_of, "chatview")
        check(got >= width - 2, f"{tag}: a full-page tool gets {got}px of {width}", fails)
        p.pg.evaluate("() => document.body.classList.remove('tool-full')")

        # the profile menu does not stay behind when the window changes size, and sign-out shuts the drawer
        p.bots_view()
        p.pg.locator("#profile-chip").click()
        p.wait(300)
        p.pg.set_viewport_size({"width": 1180, "height": 820})
        p.wait(400)
        check(not p.visible("#profile-menu"), f"{tag}: the profile menu stays where it was after a rotation", fails)
        if p.visible("#profile-menu"):
            p.pg.keyboard.press("Escape")
        p.pg.set_viewport_size({"width": width, "height": 1180})
        p.wait(400)
        p.bots_view()
        p.pg.locator("#profile-chip").click()
        p.pg.wait_for_selector("#profile-menu [data-act='lock']", state="visible")
        p.pg.locator("#profile-menu [data-act='lock']").click()
        p.wait(2500)
        check(not p.pg.evaluate(rail_open), f"{tag}: the drawer is still open for the next profile after Sign out", fails)
        p.close()


def c_textsize(browser, s, fails):
    """Text size: Larger reaches a tool window of ours too, at once and after a reload; and the
    library's own words are in the reader's language."""
    p = Page(browser, s, "desktop", lang="ar", init="try{localStorage.setItem('dispatch-text-size','larger')}catch(e){}")
    words = p.pg.evaluate("() => window.UIComponents.strings()")
    check(words["close"] == "إغلاق" and words["copied"] != "Copied", f"textsize: the library still speaks English in Arabic ({words['close']}, {words['copied']})", fails)
    p.pg.locator("#tools-menu-btn").click()
    p.pg.locator("#tools-menu [data-tool*='imagestudio']").first.click()
    p.wait(2500)
    fr = next((f for f in p.pg.frames if "/apps/imagestudio" in f.url), None)
    check(fr is not None, "textsize: Image Studio did not open", fails)
    if fr:
        size = "() => [getComputedStyle(document.documentElement).fontSize, getComputedStyle(document.querySelector('.st-page')).fontSize]"
        check(fr.evaluate(size) == ["20px", "17.5px"], f"textsize: Image Studio draws at {fr.evaluate(size)}, not 125 %", fails)
        p.pg.evaluate("""async () => { const s = document.getElementById('bm-text-size'); s.value = 'standard'; s.dispatchEvent(new Event('change')); }""")
        p.wait(600)
        check(fr.evaluate(size) == ["16px", "14px"], f"textsize: back to Standard, Image Studio stays at {fr.evaluate(size)}", fails)
    p.close()


def c_dialogs(browser, s, fails):
    """The real rename and delete dialogs: centred on a tablet and a desktop (also right to left), a
    sheet on the bottom edge of a phone."""
    for kind, width, lang in (("tablet", 600, "en"), ("tablet", 820, "en"), ("tablet", 820, "ar"),
                              ("desktop", 1440, "en"), ("desktop", 1440, "ar"), ("phone", 390, "en")):
        p = Page(browser, s, kind, width=width, lang=lang)
        p.open_thread("Atlas", "Quick question")
        for act in ("rename", "delete"):
            tag = f"dialogs/{width}/{lang}/{act}"
            p.pg.locator("#thread-menu-btn").click()
            p.pg.locator(f"#thread-menu [data-act='{act}']").click()
            p.pg.wait_for_selector("dialog.ui-dialog[open]", state="visible")
            p.wait(700)       # it slides in
            b = p.pg.evaluate("""() => { const r = document.querySelector('dialog.ui-dialog[open]').getBoundingClientRect();
                return {l: r.left, r: innerWidth - r.right, t: r.top, b: innerHeight - r.bottom}; }""")
            if kind == "phone":
                check(abs(b["b"]) <= 1 and b["l"] <= 1 and b["r"] <= 1, f"{tag}: not a sheet on the bottom edge ({b})", fails)
            else:
                check(abs(b["l"] - b["r"]) <= 3 and abs(b["t"] - b["b"]) <= 3, f"{tag}: not centred ({b})", fails)
            p.pg.keyboard.press("Escape")
            p.wait(400)
        p.close()


def c_rail_blocked(browser, s, fails):
    """js/rail-drawer.js cannot be fetched on a tablet: the button still opens the rail, everything in
    it works, and the first press after the file is back gets the real drawer."""
    ctx = browser.new_context(**{**TABLET, "service_workers": "block"})
    ctx.add_cookies(s.api("Owner").cookies_for_playwright(s.base))
    pg = ctx.new_page()
    pg.set_default_timeout(8000)
    blocked = []
    pattern = "**/js/rail-drawer.js*"
    pg.route(pattern, lambda route: (blocked.append(route.request.url), route.abort()))
    pg.goto(s.base + "/")
    pg.wait_for_selector("#bot-list .bot-btn", state="attached")
    pg.wait_for_timeout(1500)
    for _ in range(5):
        card = pg.locator(".privacy-card-ok, .privacy-card-later").first
        if not card.is_visible():
            break
        card.click()
        pg.wait_for_timeout(200)
    is_open = "() => document.getElementById('app').classList.contains('rail-open')"
    check(bool(blocked), "rail-blocked: nothing was blocked, the check proves nothing", fails)
    try:
        pg.locator("#tl-bot-switch").click()
        pg.wait_for_timeout(600)
        check(pg.evaluate(is_open), "rail-blocked: the button does not open the rail", fails)
        pg.locator("#rail-scrim").click(position={"x": 700, "y": 500})
        pg.wait_for_timeout(300)
        check(not pg.evaluate(is_open), "rail-blocked: the scrim does not close it", fails)
        pg.locator("#tl-bot-switch").click()
        pg.wait_for_timeout(600)
        pg.locator("#bot-list .bot-btn[aria-label='Atlas']").click()
        pg.wait_for_timeout(700)
        check(not pg.evaluate(is_open) and pg.locator("#tl-botname").inner_text() == "Atlas", "rail-blocked: picking a bot does not work", fails)
        pg.locator("#tl-bot-switch").click()
        pg.wait_for_timeout(600)
        pg.locator("#manage-bots").click()
        pg.wait_for_selector("#botmanager", state="visible")
        pg.locator("#bm-close").click()
        pg.wait_for_timeout(400)
        pg.unroute(pattern)
        pg.locator("#tl-bot-switch").click()
        pg.wait_for_timeout(900)
        check(pg.evaluate(is_open) and pg.evaluate("() => document.getElementById('chatview').hasAttribute('inert')"),
              "rail-blocked: with the file back, a press does not get the real drawer", fails)
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(400)
        check(not pg.evaluate(is_open), "rail-blocked: the real drawer does not close on Escape", fails)
    finally:
        ctx.close()


CHECKS = {"tablet": c_tablet, "dialogs": c_dialogs, "rail-blocked": c_rail_blocked, "textsize": c_textsize, "focus": c_focus, "enter": c_enter, "rhythm": c_rhythm, "stream": c_stream, "polish": c_polish, "search-rtl": c_search_rtl, "pwa": c_pwa, "tt": c_tt, "nohas": c_nohas, "search": c_search, "composer": c_composer, "notices": c_notices, "doc": c_doc,
          "code": c_code, "tabs": c_tabs, "settings": c_settings, "settings-search": c_settings_search, "profile-menu": c_profile_menu,
          "bot-names": c_bot_names, "scroll-button": c_scroll_button, "small-actions": c_small_actions,
          "search-text": c_search_text, "captions": c_captions, "paths": c_paths, "signin": c_signin,
          "health-bar": c_health_bar, "menus": c_menus, "cards": c_cards, "rtl": c_rtl}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=0, help="a free loopback port (default: one is picked)")
    ap.add_argument("--data", default=str(DEFAULT_DATA_ROOT / "ui-fit"))
    ap.add_argument("--fresh", action="store_true", help="delete the data dir first")
    ap.add_argument("--static", default=None, help="serve this frontend/static tree instead of the checkout's")
    ap.add_argument("--only", default="", help="comma list of checks: " + ",".join(CHECKS))
    a = ap.parse_args()
    from playwright.sync_api import sync_playwright

    names = [n for n in (a.only.split(",") if a.only else CHECKS) if n]
    unknown = [n for n in names if n not in CHECKS]
    if unknown:
        ap.error(f"unknown check(s): {unknown}")
    stub = LLMStub().start()
    fails: list[str] = []
    try:
        with Scratch(a.port or free_port(), a.data, fresh=a.fresh, stub=stub, fake_voice=False,
                     static_dir=a.static) as s:
            s.seed()
            seed_content(s)
            with sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=find_headless_shell())
                for n in names:
                    before = len(fails)
                    t0 = time.monotonic()
                    try:
                        CHECKS[n](browser, s, fails)
                    except Exception as e:     # a screen that could not be reached is a failure too
                        fails.append(f"{n}: {type(e).__name__}: {str(e).splitlines()[0][:200]}")
                        if os.environ.get("UI_FIT_TRACE"):
                            import traceback; traceback.print_exc()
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
