#!/usr/bin/env python3
"""Image Studio in a window of its own is tied to the DisPatch sign-in (js/app-sdk.js, ownWindow).

Its page is covered when it comes back from the background until the server has said who this is; a lock,
a sign-out or another profile never lets the old pictures or an open viewer be seen again, and leads to
the server's own sign-in page. Framed in the shell the page does nothing of its own.

    cd backend && uv run --with playwright python ../tests/e2e/studio_own_window.py --data /var/tmp/dp-studio-own
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _scratch import Scratch, find_headless_shell
from image_viewer import seed_studio
from lock_resume import RESULTS, Dev, check, set_security
from lock_resume_coldstart import HIT, SEEN
from playwright.sync_api import sync_playwright

STUDIO = "/apps/imagestudio/"
COVERED = "() => document.body.classList.contains('revalidating')"
OLD = "dialog[open], .ui-gallery__tile"
#: Frames of the old pictures or viewer once the cover has been up. Kept over a reload.
PEEK = """() => { sessionStorage.setItem('peek', 'never covered'); let seen = false; const look = () => {
  const on = document.body.classList.contains('revalidating');
  if (on && !seen) { seen = true; sessionStorage.setItem('peek', '0'); }
  if (seen && !on
      && [...document.querySelectorAll('dialog[open], .ui-gallery__tile img')].some((n) => n.getClientRects().length && getComputedStyle(n).visibility === 'visible'))
    sessionStorage.setItem('peek', String(+sessionStorage.getItem('peek') + 1));
  requestAnimationFrame(look); }; look(); }"""


def studio(d: Dev, viewer: bool = True):
    """Studio on its own with its pictures, and one of them open."""
    pg = d.ctx.new_page()
    pg.goto(d.base + STUDIO)
    pg.wait_for_selector(".ui-gallery__tile .ui-gallery__pic", state="visible")
    pg.wait_for_timeout(700)
    if viewer:
        pg.locator(".ui-gallery__tile .ui-gallery__face").first.click()
        pg.wait_for_selector("dialog[open] img", state="visible")
        pg.wait_for_timeout(500)
    return pg


def back(pg):
    pg.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")


def without_the_sheet(d: Dev, w: str) -> None:
    """The cover's stylesheet did not load: nothing of the page may be drawn all the same."""
    pg = d.ctx.new_page()
    pg.route("**/wake-cover.css*", lambda r: r.abort("connectionfailed"))
    pg.goto(d.base + STUDIO)
    pg.wait_for_selector(".ui-gallery__tile .ui-gallery__pic", state="visible")
    pg.locator(".ui-gallery__tile .ui-gallery__face").first.click()
    pg.wait_for_selector("dialog[open] img", state="visible")
    pg.route("**/api/auth/status", lambda r: r.abort("internetdisconnected"))
    back(pg)
    pg.wait_for_timeout(300)
    check(f"{w}: without its stylesheet the cover hides everything too", pg.evaluate(COVERED) and not pg.evaluate(SEEN, OLD))
    pg.unroute("**/api/auth/status")
    pg.evaluate("() => window.dispatchEvent(new Event('online'))")
    pg.wait_for_function("() => !document.body.classList.contains('revalidating')", timeout=15000)
    check(f"{w}: ... and gives it back", pg.evaluate(SEEN, "dialog[open]"))
    pg.close()


def gone(pg, w: str, what: str, portal: bool) -> None:
    if portal:
        pg.wait_for_url("**/auth/portal**", timeout=15000)
        pg.wait_for_selector(".signin-tile", state="visible", timeout=15000)
    else:
        pg.wait_for_function("() => !document.querySelector('dialog[open]') && !document.querySelector('.ui-gallery__tile')", timeout=15000)
    pg.wait_for_timeout(700)
    check(f"{w}: {what}: {'on the sign-in page' if portal else 'loaded again for who is there now'}, not one frame of the old pictures",
          pg.evaluate("() => sessionStorage.getItem('peek')") == "0" and pg.locator(OLD).count() == 0,
          f"frames={pg.evaluate('() => sessionStorage.getItem(chr)'.replace('chr', repr('peek')))}")


def drive(browser, s: Scratch, seed: dict, phone: bool, portal: bool) -> None:
    w = f"{'profile_list' if portal else 'default_profile'}, {'phone' if phone else 'desktop'}"
    d = Dev(browser, s.base, seed, phone=phone)
    d.open()
    d.sign_in("Owner")
    d.dismiss()

    # ---- the same person comes back; the server cannot be asked at first
    pg = studio(d)
    down = {"on": True}
    pg.route("**/api/auth/status", lambda r: r.abort("internetdisconnected") if down["on"] else r.continue_())
    src = "() => document.querySelector('dialog[open] img').src"
    before = pg.evaluate(src)
    back(pg)
    pg.wait_for_timeout(300)
    check(f"{w}: covered on return, the open picture and the grid too",
          pg.evaluate(COVERED) and not pg.evaluate(SEEN, OLD) and not pg.evaluate(HIT, OLD))
    for key in ("ArrowRight", "+", "Enter", "Escape"):
        pg.keyboard.press(key)
    down["on"] = False
    pg.evaluate("() => window.dispatchEvent(new Event('online'))")
    pg.wait_for_function("() => !document.body.classList.contains('revalidating')", timeout=15000)
    pg.wait_for_timeout(500)
    check(f"{w}: the same profile: all is back, and no key had acted", pg.evaluate(SEEN, "dialog[open]")
          and pg.evaluate(HIT, "dialog") and pg.evaluate(src) == before)
    pg.keyboard.press("Escape")
    pg.wait_for_timeout(400)
    check(f"{w}: ... and its keys work again", pg.locator("dialog[open]").count() == 0)
    pg.unroute("**/api/auth/status")
    pg.close()

    without_the_sheet(d, w)

    # ---- a lock in another tab reaches the window while it is in view
    pg = studio(d)
    pg.evaluate(PEEK)
    pg.evaluate("() => { window.__same = true; }")
    d.lock()
    check(f"{w}: the shell is locked", d.split_shown())
    if portal:
        gone(pg, w, "a lock in another tab", True)
    else:
        pg.wait_for_function("() => !window.__same", timeout=15000)
        gone(pg, w, "a lock in another tab", False)
    pg.close()
    d.pad(seed["profiles"]["Owner"]["pin"])
    check(f"{w}: the PIN resumes in the shell", d.signed_in_as("Owner"))

    # ---- the session is gone when the page comes back (no DisPatch tab says so)
    pg = studio(d)
    pg.evaluate(PEEK)
    d.ctx.clear_cookies()
    back(pg)
    gone(pg, w, "signed out while away", portal)
    pg.close()

    # ---- the same, but nobody comes back: the page is in view and asks by itself
    d.page.goto(s.base + "/")
    d.page.wait_for_timeout(1200)
    d.sign_in("Owner")
    d.dismiss()
    pg = d.ctx.new_page()
    pg.clock.install()
    pg.goto(d.base + STUDIO)
    pg.wait_for_selector(".ui-gallery__tile .ui-gallery__pic", state="visible")
    pg.clock.run_for(2000)
    d.ctx.clear_cookies()
    pg.clock.run_for(31000)
    pg.clock.resume()
    if portal:
        pg.wait_for_url("**/auth/portal**", timeout=15000)
    else:
        pg.wait_for_function("() => !document.querySelector('.ui-gallery__tile')", timeout=15000)
    check(f"{w}: signed out while in view: gone within half a minute", True)
    pg.close()

    # ---- another profile
    d.page.goto(s.base + "/")
    d.page.wait_for_timeout(1200)
    d.sign_in("Owner")
    d.dismiss()
    pg = studio(d)
    pg.evaluate(PEEK)
    pg.evaluate("(a) => fetch('/api/auth/switch', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(a)}).then((r) => r.status)",
                {"profile_id": seed["profiles"]["User"]["id"], "pin": seed["profiles"]["User"]["pin"]})
    back(pg)
    pg.wait_for_function("() => document.body.classList.contains('st-ready') && !document.querySelector('.ui-gallery__tile')", timeout=15000)
    check(f"{w}: another profile: Studio is loaded again as theirs, not one frame of the old pictures",
          pg.evaluate("() => sessionStorage.getItem('peek')") == "0")
    pg.close()

    # ---- framed, it leaves the cover to the shell
    pg = d.page
    pg.goto(s.base + "/")
    pg.wait_for_timeout(1500)
    pg.evaluate("(u) => { const f = document.createElement('iframe'); f.src = u; document.body.append(f); }", STUDIO)
    pg.wait_for_timeout(2500)
    inner = next(f for f in pg.frames if STUDIO in f.url)
    asked = []
    pg.on("request", lambda r: asked.append(r.url) if "/api/auth/status" in r.url else None)
    inner.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")
    pg.wait_for_timeout(500)
    check(f"{w}: framed it does nothing of its own", inner.locator(".st-root").count() == 1 and not asked
          and not inner.evaluate(COVERED))
    d.close()


def run(args) -> int:
    with Scratch(args.port, Path(args.data), fresh=True) as s:
        seed = s.seed()
        seed_studio(s)
        chrome = find_headless_shell()
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, **({"executable_path": chrome} if chrome else {}))
            for target in ("default_profile", "profile_list"):
                set_security(s, lock_timeout_seconds=600, remember_device_days=30, lock_target=target)
                s.restart()
                for phone in (True, False):
                    drive(browser, s, seed, phone, target == "profile_list")
            browser.close()
    bad = [r for r in RESULTS if not r[1]]
    print(f"{len(RESULTS) - len(bad)} passed, {len(bad)} failed")
    return 1 if bad else 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=18867)
    ap.add_argument("--data", default="/var/tmp/dp-studio-own")
    sys.exit(run(ap.parse_args()))
