#!/usr/bin/env python3
"""Screenshot every palette on a fixed set of surfaces, for before/after diffs.

The move onto the shared theme package (ui-theme.css / ui-theme.js) promises
that the core palettes look the SAME afterwards, apart from two documented
deltas (Purple adopts the contract Purple; Paper's --text-muted is slightly
darker). Token-level parity is pinned by
frontend/tests/fixtures/palette-parity-2026-09.json; this script is the other
half — it opens the real app and captures the same surfaces, the same way, so
two runs (one on the BEFORE tree, one on the AFTER tree) can be diffed pixel by
pixel.

Everything that could make two runs differ for reasons that are not the theme
is pinned: DPR 1, reduced motion, animations disabled at capture, caret hidden,
a fixed wall clock (so "2 days ago" and time-of-day scene backdrops agree),
`dispatch-lang=en`, and the palette stamped into localStorage before any page
script runs. Point both runs at IDENTICAL seeded data dirs (copies of one
template) or the diff measures the data, not the theme.

Surfaces (each at 1280x800 and 390x844):

    chat       an open thread scrolled to its TOP: assistant markdown (em,
               strong, quote, mark, inline code, callouts) and a user message
    chat-end   the same thread at its natural bottom: table, fenced code,
               task list, the composer
    appearance Settings -> Appearance (the palette gallery, text size, motion)
    people     Settings -> People (cards, chips, switches)
    system     Settings -> System — its numbers are LIVE host stats, so expect
               small diffs in the figures themselves
    lock       the sign-in tiles, as a browser nobody signed in on shows them
    minimal    the chat surface with minimal avatars (dispatch-avatar-style)
    dialog     a themed ui-dialog (the in-app confirm/prompt), built with the
               app's own markup and classes so it is painted by app.css
    cmdk       the command palette (Ctrl+K)

Besides the pictures it measures two things a palette can get wrong on each
surface: the page really wears the palette asked for (its --surface-0 differs
from every other palette's), and the text of the surface keeps its contrast
(4.5:1, large text 3:1, against the first opaque background behind it).

It starts its own scratch instance with invented data (_scratch.py), signs in as
its Owner and never talks to a running install. A surface that cannot be reached
is a failure: exit 1 when anything was skipped, a page threw, or a check failed.

    cd backend && uv run --with playwright python ../tests/e2e/theme_parity.py --fresh --out <dir>
    ... --static <another frontend/static tree>     # the BEFORE run
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _scratch import DEFAULT_DATA_ROOT, LLMStub, Scratch, find_headless_shell, free_port  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402
from ui_fit import seed_content  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO / ".screenshots-local" / "theme-parity"
PALETTES = json.loads((REPO / "forgeui.json").read_text(encoding="utf-8"))["settings"]["themes"]
SURFACES = ["chat", "chat-end", "appearance", "people", "system", "lock", "minimal", "dialog", "cmdk"]
VIEWPORTS = [(1280, 800), (390, 844)]
# 2026-09-23 03:00 UTC. Anything after the seeded data works; it only has to be
# the SAME in both runs.
FIXED_CLOCK_MS = 1790132400000
# Assistant markdown with everything a palette colours: emphasis, a quote, a mark, code, the five
# callouts, a link, a table and a task list.
SAMPLE = """Here is *a plan* with **three steps**, ==one to remember== and `make tea`.

> Water in the morning, not in the evening.

> [!NOTE]
> The beds get morning sun.

> [!TIP]
> Water before nine.

> [!IMPORTANT]
> Tomatoes need a stake.

> [!WARNING]
> Frost is possible until May.

> [!CAUTION]
> Slug pellets harm hedgehogs.

| Bed | Plant |
|---|---|
| Left | Tomato |
| Right | Basil |

```python
for bed in ("left", "right"):
    print(f"water {bed}")  # twice a week
```

- [x] Clear the beds
- [ ] Sow lettuce

See the [planting calendar](https://example.com/).
"""


def log(msg: str) -> None:
    print(f"[parity] {msg}", flush=True)


def init_script(palette: str, extra: dict[str, str]) -> str:
    store = {"dispatch-palette": palette, "dispatch-lang": "en", **extra}
    return (
        "(() => { try { const s = " + json.dumps(store) + ";"
        " for (const k in s) localStorage.setItem(k, s[k]); } catch (e) {} })();"
    )


def wait_ready(page) -> None:
    page.wait_for_function(
        "() => { const v = document.getElementById('boot-veil');"
        " return !v || v.classList.contains('gone') && getComputedStyle(v).opacity === '0'; }",
        timeout=20000,
    )
    page.evaluate("() => document.fonts.ready.then(() => true)")
    page.wait_for_timeout(400)


def pick_thread(page, thread_id: str, mobile: bool) -> bool:
    if mobile:
        tab = page.query_selector('.mobile-tabs button[data-view="bots"]')
        if tab:
            tab.click()
            page.wait_for_timeout(300)
    bot = page.query_selector("#bot-list .bot-btn[aria-label='Atlas']")
    if bot is None:
        return False
    bot.click()
    page.wait_for_timeout(800)
    row = page.query_selector(f'#threads .thread-item[data-id="{thread_id}"]') if thread_id \
        else page.query_selector("#threads .thread-item[data-id]")
    if row is None:
        return False
    row.click()
    page.wait_for_timeout(1200)
    return page.query_selector("#messages .msg, #messages .message, #messages [data-id]") is not None


def open_settings(page, tab: str) -> bool:
    btn = page.query_selector("#manage-bots")
    if btn is None:
        return False
    if btn.is_visible():
        btn.click()
    else:                       # S9: folded into the profile button's menu on a desktop
        page.click("#profile-chip")
        page.click("#profile-menu [data-act='settings']")
    page.wait_for_timeout(500)
    t = page.query_selector(f"#stab-{tab}")
    if t is None or not t.is_visible():
        return False
    t.click()
    page.wait_for_timeout(1500 if tab == "system" else 700)
    return page.query_selector(f"#spane-{tab}:not(.hidden)") is not None


def open_lock(page) -> bool:
    """The sign-in tiles: Switch profile, on a browser nobody signed in on (the shared profile)."""
    page.evaluate("document.getElementById('switch-profile').click()")
    page.wait_for_timeout(700)
    return page.query_selector("#lock-screen:not(.hidden) .signin-tile") is not None


# WCAG contrast of the visible text, against the first opaque background behind it. Text over a
# picture or a gradient is left out (there is no one background to measure), as is disabled text.
CONTRAST_JS = """
(rootSel) => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', {willReadFrequently: true});
  const rgba = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (f, b) => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
  const lum = (c) => { const v = c.slice(0, 3).map((x) => { x /= 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]; };
  const bad = []; let n = 0;
  for (const root of document.querySelectorAll(rootSel)) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      const e = w.currentNode.parentElement, text = w.currentNode.textContent.trim();
      if (!text || !/[\\p{L}\\p{N}]/u.test(text) || e.closest(':disabled, [aria-disabled="true"], [aria-hidden="true"], .letter-avatar, .bot-avatar, .sr-only, .hljs')) continue;
      const r = e.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth || !e.checkVisibility({opacityProperty: true, visibilityProperty: true})) continue;
      let op = 1, skip = false; const layers = [];
      for (let p = e; p; p = p.parentElement) {
        const cs = getComputedStyle(p); op *= +cs.opacity;
        if (cs.backgroundImage !== 'none') { skip = true; break; }
        const b = rgba(cs.backgroundColor); if (b[3] > 0) layers.push(b); if (b[3] > .99) break;
      }
      if (skip || op < .99) continue;
      let bg = [0, 0, 0, 1]; for (const l of layers.reverse()) bg = over(l, bg);
      const cs = getComputedStyle(e), fg = over(rgba(cs.color), bg), a = lum(fg), b = lum(bg);
      const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05), px = parseFloat(cs.fontSize);
      const need = px >= 24 || (px >= 18.66 && +cs.fontWeight >= 700) ? 3 : 4.5; n += 1;
      if (ratio < need - .05) bad.push([ratio.toFixed(2), text.slice(0, 30), e.className || e.tagName]);
    }
  }
  return {n, bad};
}
"""
# Where the text to measure is, per surface (the rest of the page is under a scrim or repeated).
TEXT_ROOT = {"appearance": "#botmanager", "people": "#botmanager", "system": "#botmanager",
             "lock": "#lock-screen", "dialog": "dialog[open]", "cmdk": "#cmdk"}


DIALOG_JS = """
() => {
  const dlg = document.createElement('dialog');
  dlg.className = 'ui-dialog dp-dialog';
  dlg.innerHTML = '<div class="ui-dialog-body">'
    + '<h3 class="ui-dialog-title">Delete this chat?</h3>'
    + '<p class="ui-dialog-msg">The conversation and its attachments are removed for everyone.</p>'
    + '<input class="ui-dialog-input" type="text" value="Theme parity sample">'
    + '<div class="ui-dialog-foot">'
    + '<button class="ui-dialog-btn">Cancel</button>'
    + '<button class="ui-dialog-btn primary">Rename</button>'
    + '<button class="ui-dialog-btn primary danger">Delete</button>'
    + '</div></div>';
  document.body.append(dlg);
  dlg.showModal();
  dlg.querySelector('.ui-dialog-btn.primary').focus();
  return true;
}
"""


# Pictures a theme does not paint: avatars (letter avatars carry a per-bot
# hue), media, and the emoji glyphs that stand in for icons. A colour audit
# (e.g. "a night theme lights no blue") masks these rectangles out.
MASK_JS = """
() => {
  const sel = 'img, video, canvas, picture, .letter-avatar, .bot-avatar, .msg-avatar,'
    + ' .thread-avatar, .ch-avatar, .tl-avatar, .stab-glyph, .empty-emoji, [data-emoji]';
  return Array.from(document.querySelectorAll(sel)).map((n) => n.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => [Math.floor(r.left), Math.floor(r.top), Math.ceil(r.right), Math.ceil(r.bottom)]);
}
"""


def shoot(page, path: Path) -> list:
    path.parent.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(path), animations="disabled", caret="hide")
    return page.evaluate(MASK_JS)


def seed(s: Scratch) -> str:
    """Atlas gets the shared seed's chats plus one long sample; returns the sample's id."""
    s.seed()
    atlas = seed_content(s)["atlas"]
    o = s.api("Owner")
    tid = o.ok("POST", "/api/threads", {"bot_id": atlas, "title": "Theme sample"})["id"]
    for role, text in (("user", "What should I do in the garden?"), ("assistant", SAMPLE)):
        o.ok("POST", f"/api/threads/{tid}/messages", {"role": role, "content": text})
    return tid


def capture(page, base: str, surface: str, tid: str, mobile: bool) -> str:
    """Put ``surface`` on screen; returns why it could not be reached, or ""."""
    if surface in ("chat", "chat-end", "minimal", "dialog", "cmdk") and not pick_thread(page, tid, mobile):
        return "thread did not open"
    if surface == "chat":
        page.evaluate("() => { document.getElementById('messages').scrollTop = 0; }")
        page.wait_for_timeout(400)
    elif surface in ("appearance", "people", "system"):
        if not open_settings(page, surface):
            return f"Settings -> {surface} not reachable"
    elif surface == "lock":
        if not open_lock(page):
            return "the sign-in tiles did not open"
    elif surface == "dialog":
        page.evaluate(DIALOG_JS)
        page.wait_for_timeout(300)
    elif surface == "cmdk":
        page.keyboard.press("Control+k")
        page.wait_for_timeout(500)
        if not page.evaluate("() => !!document.getElementById('cmdk')?.open"):
            return "Ctrl+K did not open the palette"
    return ""


def run(args, s: Scratch) -> int:
    tid = seed(s)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    palettes = [p.strip() for p in args.palettes.split(",") if p.strip()]
    surfaces = [x.strip() for x in args.surfaces.split(",") if x.strip()]
    captured, skipped, errors, faint = [], [], [], []
    masks: dict[str, list] = {}
    ground: dict[str, str] = {}
    measured = 0
    cookies = s.api("Owner").cookies_for_playwright(s.base)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.chromium_path or find_headless_shell())
        for palette in palettes:
            for (vw, vh) in VIEWPORTS:
                mobile = vw < 600
                for surface in surfaces:
                    tag = f"{palette}/{surface}-{vw}"
                    extra = {"dispatch-avatar-style": "minimal"} if surface == "minimal" else {}
                    ctx = browser.new_context(
                        viewport={"width": vw, "height": vh}, device_scale_factor=1, is_mobile=mobile,
                        has_touch=mobile, reduced_motion="reduce", color_scheme="dark", locale="en-US",
                        timezone_id="UTC")
                    if surface != "lock":       # the sign-in screen is for a browser nobody signed in on
                        ctx.add_cookies(cookies)
                    ctx.clock.set_fixed_time(FIXED_CLOCK_MS)
                    ctx.add_init_script(init_script(palette, extra))
                    page = ctx.new_page()
                    page.set_default_timeout(15000)
                    page.on("pageerror", lambda e, tag=tag: errors.append(f"{tag}: {e}"))
                    try:
                        page.goto(s.base + "/", wait_until="domcontentloaded")
                        wait_ready(page)
                        page.wait_for_selector("#bot-list .bot-btn", state="attached")
                        page.wait_for_timeout(500)
                        for _ in range(5):          # the first-run cards
                            card = page.query_selector(".privacy-card-ok, .privacy-card-later")
                            if card is None or not card.is_visible():
                                break
                            card.click()
                            page.wait_for_timeout(200)
                        worn, tone = page.evaluate(
                            "() => [window.UITheme.current(), ['--surface-0', '--accent', '--text-primary']"
                            ".map((k) => getComputedStyle(document.documentElement).getPropertyValue(k).trim()).join(' ')]")
                        why = "" if worn == palette else f"the page wears {worn!r}"
                        ground[palette] = tone
                        why = why or capture(page, s.base, surface, tid, mobile)
                        if why:
                            skipped.append(f"{tag}: {why}")
                            log(f"SKIP {tag}: {why}")
                            continue
                        page.wait_for_timeout(250)
                        text = page.evaluate(CONTRAST_JS, TEXT_ROOT.get(surface, "#app"))
                        measured += text["n"]
                        if not text["n"]:
                            faint.append(f"{tag}: no text to measure")
                        faint += [f"{tag}: {r}:1 '{t}' ({c})" for r, t, c in text["bad"]]
                        masks[tag] = shoot(page, out / palette / f"{surface}-{vw}.png")
                        captured.append(tag)
                    except Exception as exc:  # one surface never sinks the run
                        skipped.append(f"{tag}: {str(exc).splitlines()[0]}")
                        log(f"SKIP {skipped[-1]}")
                    finally:
                        ctx.close()
            log(f"{palette}: done ({len(captured)} captured so far)")
        browser.close()
    twins = [f"{a} and {b} have the same colours" for i, a in enumerate(palettes) for b in palettes[i + 1:]
             if ground.get(a) and ground.get(a) == ground.get(b)]
    report = {"captured": captured, "skipped": skipped, "page_errors": errors, "contrast": faint, "twins": twins, "masks": masks}
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    for line in sorted({x.split(": ", 1)[0].split("/")[0] + ": " + x.split(": ", 1)[1] for x in faint}):
        log(f"FAINT {line}")
    for line in errors + twins:
        log(f"FAIL {line}")
    log(f"{len(palettes)} themes, {len(captured)} captured, {len(skipped)} skipped, {len(errors)} page errors, "
        f"{len(faint)} of {measured} texts too faint -> {out}")
    return 1 if skipped or errors or faint or twins or not captured else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=0, help="the scratch instance's loopback port (default: a free one)")
    ap.add_argument("--data", default=str(DEFAULT_DATA_ROOT / "theme-parity"), help="its data dir")
    ap.add_argument("--fresh", action="store_true", help="delete the data dir first")
    ap.add_argument("--static", default=None, help="serve this frontend/static tree instead of the checkout's")
    ap.add_argument("--out", default=str(DEFAULT_OUT), help="output root: <out>/<palette>/<surface>-<vw>.png")
    ap.add_argument("--palettes", default=",".join(PALETTES), help="comma list (default: every theme in forgeui.json)")
    ap.add_argument("--surfaces", default=",".join(SURFACES), help="comma list (default: all)")
    ap.add_argument("--chromium-path", default=os.environ.get("E2E_CHROMIUM_PATH"))
    args = ap.parse_args()
    if args.port == 8765:
        print("refusing :8765 — that is the port of an installed DisPatch")
        return 2
    stub = LLMStub().start()
    try:
        with Scratch(args.port or free_port(), args.data, fresh=args.fresh, stub=stub, static_dir=args.static) as s:
            return run(args, s)
    finally:
        stub.stop()


if __name__ == "__main__":
    sys.exit(main())
