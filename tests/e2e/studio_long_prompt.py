"""Headless-Chromium drive of Image Studio's "Send anyway" for a prompt over the provider's limit.

Driven both ways people use Studio: on its own at /apps/imagestudio/ (the separate window) and
inside DisPatch (the tool window, a frame of the shell).

The scratch instance gets MiniMax as its picture source with a made-up key and an address on
this machine that refuses connections (127.0.0.1, the discard port), so nothing ever leaves the
box: a request the server accepts fails at the connection, and that failure is the proof the
server let the long prompt through (without the flag it answers "takes 1500" before any call).

The checks (exit 1 on any failure):

    note        over 1500 characters a note and an unticked "Send anyway" box appear, in a
                polite live region; Generate and Ctrl+Enter do nothing until it is ticked
    keyboard    the box is reached and ticked from the keyboard; its row is at least 44 px
    send        ticked, the whole text goes out with allow_long; the server accepts it (its
                answer is the connection failure, not the length refusal); the box unticks and
                the prompt is still in the box
    reset       back under the limit the box goes away and unticks
    hard        past 4000 there is no box, only the "too long to send" message

    cd backend && uv run --with playwright python ../tests/e2e/studio_long_prompt.py --fresh \\
        --data /var/tmp/dispatch-e2e-run --shots DIR
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _scratch import LLMStub, Scratch, find_headless_shell, free_port  # noqa: E402
from image_viewer import Run, seed_studio  # noqa: E402

SENTENCE = "a lighthouse on a cliff at dusk, waves below, gulls, warm windows, soft rain. "
LONG = (SENTENCE * 40)[:1800]


def use_local_minimax(s: Scratch) -> None:
    """MiniMax as the source, pointed at a local port that refuses connections."""
    (Path(s.data) / "image.yaml").write_text(
        "provider: minimax\nbase_url: http://127.0.0.1:9/v1\napi_key: test-not-a-real-key\n",
        encoding="utf-8")


class LongRun(Run):
    def drive(self, *, w, h, theme, shell, tag):
        path = "/#tool=imagestudio" if shell else "/apps/imagestudio/"
        ctx, pg = self.page(w=w, h=h, theme=theme, path=path)
        sent: list[dict] = []
        answers: list[tuple[int, str]] = []

        def on_req(req):
            if req.method == "POST" and req.url.endswith("/api/apps/imagestudio/generate"):
                sent.append(req.post_data_json or {})

        def on_resp(resp):
            if resp.request.method == "POST" and resp.url.endswith("/api/apps/imagestudio/generate"):
                try:
                    answers.append((resp.status, resp.json().get("detail", "")))
                except Exception:
                    answers.append((resp.status, ""))

        pg.on("request", on_req)
        pg.on("response", on_resp)
        try:
            if shell:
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
                frame = next(f for f in pg.frames if "/apps/imagestudio/" in f.url)
            else:
                fr = pg
                frame = pg.main_frame
            box, go = fr.locator("#st-prompt"), fr.locator("#st-generate")
            long_ = fr.locator(".st-long")
            ok = fr.locator("#st-long-ok")
            prov = frame.evaluate("() => document.getElementById('st-provider').value")
            self.check(prov == "minimax", f"{tag}: MiniMax is the chosen source ({prov})")

            box.fill(SENTENCE)
            self.check(long_.is_hidden() and go.is_enabled(), f"{tag}: a short prompt shows no note")
            box.fill(LONG)
            pg.wait_for_timeout(150)
            self.check(long_.is_visible(), f"{tag}: over 1500 the note appears")
            note = fr.locator("#st-long-note").inner_text()
            self.check("1,500" in note and "MiniMax" in note, f"{tag}: the note names the source and its limit ({note!r})")
            live = frame.evaluate("() => document.getElementById('st-long-note').closest('[aria-live=polite]') !== null")
            self.check(live, f"{tag}: the note is in a polite live region")
            self.check(not ok.is_checked(), f"{tag}: Send anyway starts unticked")
            self.check(go.is_disabled(), f"{tag}: Generate waits for the box")
            box.focus(); pg.keyboard.press("Control+Enter"); pg.wait_for_timeout(400)
            self.check(not sent, f"{tag}: Ctrl+Enter sends nothing while unticked")
            row_h = frame.evaluate("() => document.querySelector('.st-long-ok').getBoundingClientRect().height")
            self.check(row_h >= 44, f"{tag}: the Send anyway row is a 44 px target ({row_h})")
            self.shot(pg, f"long-{tag}-{w}x{h}-{theme}-over")

            # From the keyboard: Tab from the prompt reaches the box (the counter is text, not a stop).
            box.focus()
            for _ in range(4):
                pg.keyboard.press("Tab")
                if frame.evaluate("() => document.activeElement && document.activeElement.id") == "st-long-ok":
                    break
            on_box = frame.evaluate("() => document.activeElement && document.activeElement.id") == "st-long-ok"
            self.check(on_box, f"{tag}: Tab from the prompt reaches Send anyway")
            pg.keyboard.press("Space"); pg.wait_for_timeout(150)
            self.check(ok.is_checked() and go.is_enabled(), f"{tag}: Space ticks it and Generate opens")
            self.shot(pg, f"long-{tag}-{w}x{h}-{theme}-ticked")

            go.click()
            deadline = time.monotonic() + 20
            while not answers and time.monotonic() < deadline:
                pg.wait_for_timeout(200)
            self.check(len(sent) == 1, f"{tag}: one request ({len(sent)})")
            if sent:
                self.check(len(sent[0].get("prompt", "")) == len(LONG.strip()) and sent[0].get("allow_long") is True,
                           f"{tag}: the whole text goes out with allow_long ({len(sent[0].get('prompt', ''))}, {sent[0].get('allow_long')})")
            self.check(bool(answers), f"{tag}: the server answered the send")
            if answers:
                status, detail = answers[0]
                print(f"    {tag}: server answer {status} {detail[:120]!r}", flush=True)
                self.check(status == 502 and "takes 1500" not in detail,
                           f"{tag}: the server took the long prompt (the call then failed at the local port: {status} {detail!r})")
            pg.wait_for_timeout(400)
            self.check(not ok.is_checked() and go.is_disabled(), f"{tag}: the box unticks after the send")
            self.check(box.input_value() == LONG, f"{tag}: the prompt is still in the box")
            failed = fr.locator('[data-ui-state="failed"] .ui-gallery__words')
            self.check("could not be reached" in fr.locator(".st-results .st-sr[role=alert]").inner_text(), f"{tag}: the failure is spoken")
            fr.locator(".st-results").evaluate("(n) => n.scrollIntoView(false)")      # its tile is the last one (oldest first), and only tiles near the window are in the page
            pg.wait_for_timeout(300)
            self.check(failed.count() >= 1, f"{tag}: the failure is said on the picture's tile")
            box.scroll_into_view_if_needed()

            box.fill(SENTENCE * 10)
            pg.wait_for_timeout(150)
            self.check(long_.is_hidden() and not ok.is_checked(), f"{tag}: under the limit again the box goes away")
            box.fill("x" * 4001)
            pg.wait_for_timeout(150)
            hard = fr.locator("#st-long-note").inner_text()
            self.check(long_.is_visible() and fr.locator(".st-long-ok").is_hidden() and "4,000" in hard and go.is_disabled(),
                       f"{tag}: past 4000 only the too-long message ({hard!r})")
            self.shot(pg, f"long-{tag}-{w}x{h}-{theme}-hard")
            tt = [x for x in pg.evaluate("() => window.__tt") if "ServiceWorkerContainer register" not in x]
            self.check(not tt, f"{tag}: Trusted Types / CSP reports {tt}")
            self.check(not pg.errors, f"{tag}: page errors {pg.errors}")
        finally:
            ctx.close()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--data", required=True, help="scratch data dir (a throwaway; never a live install)")
    ap.add_argument("--fresh", action="store_true")
    ap.add_argument("--shots", default=None, help="write screenshots here")
    a = ap.parse_args()
    from playwright.sync_api import sync_playwright

    shots = Path(a.shots) if a.shots else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    stub = LLMStub().start()
    fails: list[str] = []
    try:
        with Scratch(a.port or free_port(), a.data, fresh=a.fresh, stub=stub, fake_voice=False) as s:
            s.seed()
            seed_studio(s)
            use_local_minimax(s)
            with sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=find_headless_shell())
                r = LongRun(browser, s, fails, shots)
                for kw in (dict(w=480, h=720, theme="daylight", shell=False, tag="window"),
                           dict(w=900, h=700, theme="glacier", shell=False, tag="window"),
                           dict(w=1440, h=900, theme="daylight", shell=True, tag="shell")):
                    t0 = time.monotonic()
                    before = len(fails)
                    try:
                        r.drive(**kw)
                    except Exception as e:
                        fails.append(f"{kw['tag']}: {type(e).__name__}: {str(e).splitlines()[0][:240]}")
                    print(f"{'ok  ' if len(fails) == before else 'FAIL'} {kw['tag']} {kw['w']}x{kw['h']} "
                          f"({time.monotonic() - t0:.0f}s)", flush=True)
                browser.close()
    finally:
        stub.stop()
    for f in fails:
        print("  -", f)
    print(f"{len(fails)} failure(s)")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
