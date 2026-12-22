# Trusted Types

Status: **report-only** since the 2026-12 UI round. Nothing is blocked yet.

## What is sent

The shell (`/` and `/static/index.html`) carries, on top of its existing policies:

- `Content-Security-Policy-Report-Only: require-trusted-types-for 'script'; trusted-types dispatch-html dompurify`
- `Permissions-Policy: camera=(self), geolocation=(), payment=(), usb=(), serial=(), hid=(), midi=(), display-capture=()`

The enforced meta CSP, `frame-ancestors`, cookies, CSRF and the WebSocket checks are unchanged. The microphone is
not in the Permissions-Policy: the voice add-on owns it. The camera is `(self)`, not `()`: attaching a photo
through the phone's own camera picker is a file input, which browsers do not gate on this policy, but that was
never checked on a real phone, and a broken photo upload would be a real loss in a family chat. `(self)` keeps
the camera for the DisPatch page and still denies it to every frame it holds. There is no report endpoint: a report-only violation shows
in the browser console and as a `securitypolicyviolation` event in the page, which is what the drive reads, and an
unauthenticated report route would be a new way in.

## The one door

`frontend/static/js/trusted-html.js` creates the `dispatch-html` policy and exports `setHTML(node, html)` and
`insertHTML(node, where, html)`. The policy passes its input through; what makes it safe is that every caller hands
it renderMarkdown's output (DOMPurify-sanitized) or a template whose variables are escaped. DOMPurify uses its own
`dompurify` policy. A clearing write is `replaceChildren()`.

`frontend/tests/trusted-types.test.js` fails on any new raw `innerHTML` / `outerHTML` / `insertAdjacentHTML` outside
that module, apart from the known list below. `tests/e2e/ui_fit.py --only tt` walks a chat with markdown, code and
a streamed reply, a system notice, search and Settings on a desktop and a phone, and fails on any report outside
the known list.

## Still open before enforcing

What the drive reports today, each needing its own change:

1. `index.html`'s inline script registers the service worker with a plain string
   (`ServiceWorkerContainer.register`). It needs a `TrustedScriptURL`, which means changing the inline script and its
   CSP hash.
2. `js/util.js` `loadScript` sets `<script src>` for the on-demand vendor bundles (highlight.js). It needs a
   script-URL policy limited to `/static/vendor/`; `util.js` is imported by about 50 modules, so the `?v=` cascade is
   a round of its own.
3. `js/i18n.js` writes `data-i18n-html` strings with `innerHTML` (not reached in the drive, still a raw sink).

Enforcing is then a header change: move the value from `Content-Security-Policy-Report-Only` to the enforced policy,
after a full drive shows no reports.
