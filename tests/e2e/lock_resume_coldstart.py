#!/usr/bin/env python3
"""Headless check: a held browser whose FIRST status check fails still gets the split lock screen.

A phone that opens the app before its radio or VPN is up fails the first GET /api/auth/status; the page
starts as "nobody" and asks again a few seconds later. When that answer says `resumable`, the split lock
screen (docs/design/lock-resume.md) must come up, on a default-profile install and on a profile-list one.

    cd backend && uv run --with playwright python ../tests/e2e/lock_resume_coldstart.py \
        --port 18863 --data /var/tmp/dp-lock-cold
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _scratch import Scratch, find_headless_shell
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
