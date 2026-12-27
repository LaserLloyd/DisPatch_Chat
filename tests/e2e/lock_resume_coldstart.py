#!/usr/bin/env python3
"""Headless check: a held browser whose FIRST status check fails still gets the split lock screen.

A phone that opens the app before its radio or VPN is up fails the first GET /api/auth/status; the page
starts as "nobody" and asks again a few seconds later. When that answer says `resumable`, the split lock
screen (docs/design/lock-resume.md) must come up, on a default-profile install and on a profile-list one.

Also the cover of a wake check: a signed-in page that comes back from the background is covered until the
server has answered, and an open picture, the palette, a menu or the voice chat must not stay above it.

    cd backend && uv run --with playwright python ../tests/e2e/lock_resume_coldstart.py \
        --port 18863 --data /var/tmp/dp-lock-cold
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _scratch import Scratch, find_headless_shell
from image_viewer import COLOURS, png, upload
from lock_resume import RESULTS, Dev, check, set_security
from playwright.sync_api import sync_playwright


def cold_open(d: Dev, base: str, fail_first: int, wait_ms: int) -> int:
    """Open the app in a new tab of the same browser; the first `fail_first` status checks fail."""
    page = d.ctx.new_page()
    seen = {"n": 0}

    def flaky(route):
        seen["n"] += 1
        if seen["n"] <= fail_first:
            route.abort("internetdisconnected")
        else:
            route.continue_()

    page.route("**/api/auth/status", flaky)
    d.page.close()
    d.page = page
    page.goto(base + "/")
    page.wait_for_timeout(wait_ms)
    return seen["n"]


#: What of `sel` can be seen: a box, computed visibility of it or of anything inside, its backdrop.
SEEN = """(sel) => [...document.querySelectorAll(sel)].some((n) => n.getClientRects().length
  && ([n, ...n.querySelectorAll('*')].some((x) => getComputedStyle(x).visibility === 'visible')
      || (n.matches('dialog') && getComputedStyle(n, '::backdrop').visibility === 'visible')))"""
#: Does a tap in the middle of the screen reach `sel`?
HIT = """(sel) => { const at = document.elementFromPoint(innerWidth / 2, innerHeight / 2); return !!(at && at.closest(sel)); }"""


def wake_cover(d: Dev, s: Scratch, w: str) -> str:
    """Things open on a page that comes back while the server cannot be asked, then can."""
    pg, api = d.page, s.api("User")
    bots = api.ok("GET", "/api/bots")
    bot = (bots.get("bots", bots) if isinstance(bots, dict) else bots)[0]["id"]
    tid = api.ok("POST", "/api/threads", {"bot_id": bot, "title": "Two pictures"})["id"]
    for n in (1, 2):
        up = upload(api, f"p{n}.png", png(480, 360, COLOURS[n], (255, 255, 255), str(n)))
        api.ok("POST", f"/api/threads/{tid}/messages", {"role": "user", "content": f"![picture {n}]({up['url']})"})
    pg.goto(f"{s.base}/?thread={tid}")
    pg.wait_for_selector("#messages .msg img[src*='/media/']", state="visible")
    pg.wait_for_timeout(800)
    away = {"down": True, "locked": False}

    def status(route):
        if away["down"]:
            route.abort("internetdisconnected")
        elif away["locked"]:
            got = route.fetch()
            route.fulfill(response=got, json={**got.json(), "signed_in": False})
        else:
            route.continue_()

    def leave_and_return():
        away["down"] = True
        pg.route("**/api/auth/status", status)
        pg.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")
        pg.wait_for_timeout(300)

    def answer(ms=900):
        away["down"] = False
        pg.evaluate("() => window.dispatchEvent(new Event('online'))")
        pg.wait_for_function("() => !document.body.classList.contains('revalidating')", timeout=15000)
        pg.wait_for_timeout(ms)
        pg.unroute("**/api/auth/status")

    def picture():
        pg.locator("#messages .msg img[src*='/media/']").first.click()
        pg.wait_for_selector("dialog[open] img", state="visible")
        pg.wait_for_timeout(500)

    def palette():
        pg.keyboard.press("Control+k")
        pg.wait_for_selector("dialog[open]", state="visible")

    shown = "() => [...document.querySelectorAll('dialog[open]')].map((x) => x.textContent + [...x.querySelectorAll('img')].map((i) => i.src + i.getBoundingClientRect().x)).join()"
    for what, opened in (("a picture", picture), ("the palette", palette)):
        opened()
        before = pg.evaluate(shown)
        check(f"{w}: {what} is there before", pg.evaluate(SEEN, "dialog[open]") and pg.evaluate(HIT, "dialog"))
        leave_and_return()
        check(f"{w}: the cover hides {what}", not pg.evaluate(SEEN, "dialog[open]") and not pg.evaluate(HIT, "dialog"))
        for key in ("ArrowRight", "+", "i", "d", "x", "Enter", "Escape"):
            pg.keyboard.press(key)
        pg.wait_for_timeout(300)
        check(f"{w}: {what} took no key", pg.evaluate(shown) == before)
        answer()
        check(f"{w}: still signed in, {what} is back as it was",
              pg.evaluate(SEEN, "dialog[open]") and pg.evaluate(HIT, "dialog") and pg.evaluate(shown) == before)
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(500)
        check(f"{w}: ... and Escape closes it again", pg.locator("dialog[open]").count() == 0)
    # A menu closes; the voice chat's screen (an add-on's, high above the page) and a popover are hidden.
    pg.locator("#thread-menu-btn").click()
    pg.wait_for_selector(".ui-menu:popover-open", state="visible")
    pg.evaluate("""() => { const v = document.createElement('div'); v.className = 'drive-overlay e2e-high'; v.tabIndex = -1;
      v.style.cssText = 'position:fixed;inset:0;z-index:1000;background:teal'; v.innerHTML = '<b style="visibility:visible">talk</b>';
      const p = document.createElement('div'); p.className = 'e2e-high'; p.popover = 'manual'; p.textContent = 'note';
      document.body.append(v, p); p.showPopover(); v.focus(); }""")
    leave_and_return()
    check(f"{w}: the cover hides a menu, a popover and the voice screen",
          not pg.evaluate(SEEN, ".ui-menu:popover-open, .e2e-high") and not pg.evaluate(HIT, ".e2e-high"))
    answer()
    check(f"{w}: ... and gives the screen its focus back",
          pg.evaluate("() => document.activeElement.classList.contains('drive-overlay')"))
    pg.evaluate("() => document.querySelectorAll('.e2e-high').forEach((n) => n.remove())")
    # The answer is "locked": no frame in between shows the picture or the chat.
    picture()
    leave_and_return()
    pg.evaluate("""() => { window.__peek = 0; const look = () => { if (!document.body.classList.contains('revalidating')
      && [...document.querySelectorAll('dialog[open], #messages img')].some((n) => n.getClientRects().length
          && !document.querySelector('#lock-screen:not(.hidden)'))) window.__peek += 1; requestAnimationFrame(look); }; look(); }""")
    away["locked"] = True
    away["down"] = False
    pg.evaluate("() => window.dispatchEvent(new Event('online'))")
    pg.wait_for_function("() => !document.body.classList.contains('revalidating')", timeout=20000)
    pg.wait_for_timeout(800)
    pg.unroute("**/api/auth/status")
    check(f"{w}: locked: no picture left, and not one frame of it or the chat",
          pg.locator("dialog[open]").count() == 0 and pg.evaluate("() => window.__peek") == 0, f"frames={pg.evaluate('() => window.__peek')}")
    check(f"{w}: locked: the split screen is up with the focus in its field",
          d.split_shown() and pg.evaluate("() => document.activeElement.id") == "lks-field", pg.evaluate("() => document.activeElement.id"))
    d.pad(d.seed["profiles"]["User"]["pin"])
    check(f"{w}: the PIN resumes after it", d.signed_in_as("User"))
    return tid


#: Frames in which the last person's picture or chat could be seen, from now on.
PEEK = """() => { window.__peek = 0; const look = () => {
  if (!document.body.classList.contains('revalidating') && !document.querySelector('#lock-screen:not(.hidden)')
      && [...document.querySelectorAll('dialog[open], #messages img')].some((n) => n.getClientRects().length)) window.__peek += 1;
  requestAnimationFrame(look); }; look(); }"""


def second_check(d: Dev, w: str, gate: bool, tid: str) -> None:
    """The session is gone when the page comes back. While the page is still being taken down (slowed),
    a second check starts: it must not take the cover off. Then the sign-in tiles have the focus."""
    pg = d.page
    pg.goto(f"{d.base}/?thread={tid}")
    pg.wait_for_selector("#messages .msg img[src*='/media/']", state="visible")
    pg.wait_for_timeout(800)
    pg.locator("#messages .msg img[src*='/media/']").first.click()
    pg.wait_for_selector("dialog[open] img", state="visible")
    # The first question is answered at once; then the lock, or the gate's own question, is slow.
    pg.evaluate("""(status) => { const real = window.fetch; window.__asked = 0;
      window.fetch = async (u, o) => { const at = String((u && u.url) || u); let ms = 0;
        if (at.includes('/api/auth/lock')) ms = 1500;
        if (at.includes('/api/auth/status')) ms = status[window.__asked++] || 0;
        if (ms) await new Promise((r) => setTimeout(r, ms));
        return real(u, o); }; }""", [0, 2000, 0] if gate else [])
    d.ctx.clear_cookies()
    pg.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")
    pg.evaluate(PEEK)
    pg.wait_for_timeout(500)
    covered = pg.evaluate("() => document.body.classList.contains('revalidating')")
    pg.evaluate("() => window.dispatchEvent(new Event('online'))")
    pg.wait_for_timeout(400)
    still = pg.evaluate("() => document.body.classList.contains('revalidating')")
    pg.wait_for_function("() => !document.body.classList.contains('revalidating')", timeout=20000)
    pg.wait_for_timeout(1200)
    check(f"{w}: a second check during the lock leaves the cover on", covered and still, f"{covered} {still} asked={pg.evaluate('() => window.__asked')}")
    check(f"{w}: ... and shows not one frame of the old chat or picture", pg.evaluate("() => window.__peek") == 0, f"frames={pg.evaluate('() => window.__peek')}")
    check(f"{w}: ... which are gone afterwards", pg.locator("dialog[open], #messages img[src*='/media/']").count() == 0)
    if gate:
        # One check alone: the sign-in screen opens under the cover, where nothing can take the focus.
        d.sign_in("User")
        d.dismiss()
        d.ctx.clear_cookies()
        pg.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")
        pg.wait_for_selector(".signin-tile", state="visible")
        pg.wait_for_function("() => !document.body.classList.contains('revalidating')")
        pg.wait_for_timeout(500)
        check(f"{w}: the first sign-in tile has the focus after a covered check",
              pg.evaluate("() => !!document.activeElement.closest('.signin-tile')"), pg.evaluate("() => document.activeElement.tagName"))


def run(args) -> int:
    with Scratch(args.port, Path(args.data), fresh=True) as s:
        seed = s.seed()
        chrome = find_headless_shell()
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, **({"executable_path": chrome} if chrome else {}))
            for target in ("default_profile", "profile_list"):
                set_security(s, lock_timeout_seconds=600, remember_device_days=30, lock_target=target)
                s.restart()
                for phone in (True, False):
                    w = f"{target}, {'phone' if phone else 'desktop'}"
                    d = Dev(browser, s.base, seed, phone=phone)
                    d.open()
                    d.sign_in("User")
                    d.dismiss()
                    d.lock()
                    check(f"{w}: lock shows the split screen", d.split_shown())
                    n = cold_open(d, s.base, 1, 9000)
                    check(f"{w}: the server still offers the resume", d.status().get("resumable") is True, f"status calls={n}")
                    check(f"{w}: first check failed, the split screen comes up after the retry", d.split_shown())
                    n = cold_open(d, s.base, 2, 17000)
                    check(f"{w}: two failed checks, the split screen comes up after the retries", d.split_shown(), f"status calls={n}")
                    d.pad(seed["profiles"]["User"]["pin"])
                    check(f"{w}: the PIN on that pad resumes the session", d.signed_in_as("User"))
                    d.dismiss()
                    tid = wake_cover(d, s, w)
                    second_check(d, w, target == "profile_list", tid)
                    d.close()
            browser.close()
    bad = [r for r in RESULTS if not r[1]]
    print(f"{len(RESULTS) - len(bad)} passed, {len(bad)} failed")
    return 1 if bad else 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=18863)
    ap.add_argument("--data", default="/var/tmp/dp-lock-cold")
    sys.exit(run(ap.parse_args()))
