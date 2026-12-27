# Apps — trusted add-on packages

An **app** is a self-contained package that adds a whole feature to DisPatch:
a backend API, a full-page UI in the left rail's **Tools** group, an optional
panel inside a bot's chat threads, its own translated strings and, if it needs
one, its own roster bot. The shell only needs a loader; everything specific to
the feature lives in the package.

Apps are the opposite of [tools](configuration.md#tools-data_dirtoolsyaml) (`kind: static`
/ `url`), which are deliberately powerless sandboxed pages. An app's code runs
**inside the DisPatch server process** and its page runs **on DisPatch's own
origin with the operator's session**. That is why only trusted code is ever
loaded as an app (see [Where apps come from](#where-apps-come-from)).

For the choice between a shortcut, a website, a page folder and an app, and what
DisPatch guarantees for each, start with [custom-tools.md](custom-tools.md).

Image Studio (`apps/imagestudio/`) is the app that ships in the repository and
the working example. The design contract is `docs/design/2026-09-25-apps.md`.
An app that is not part of DisPatch (a private or third-party package) is
installed into the data dir (see [Where apps come from](#where-apps-come-from)).

Apps are listed in **Settings → Tools**, under "Your tools", together with
your other tools, and each has the same on/off switch as in `tools.yaml`.

## Package layout

```
apps/<id>/                      # repo-shipped apps live here (deployed with DisPatch)
  app.yaml                      # the manifest (below)
  backend.py                    # def build(ctx: AppContext) -> fastapi.APIRouter
  *.py                          # optional sibling modules (imported relatively)
  static/
    index.html                  # the full-page panel (framed, same-origin, trusted)
    *.js, *.css                 # the app's own assets, served at /apps/<id>/…
    thread.js                   # OPTIONAL chat-side hook (ES module, see below)
  locales/<lang>.json           # OPTIONAL, same 8 languages as the shell, flat keys
  tests/test_*.py               # pytest (collected by `cd backend && uv run pytest`)
  tests/*.test.js               # node --test
<DATA_DIR>/apps/<id>/            # add-on apps NOT in git — same layout; loaded only
                                # when tools.yaml carries {id, kind: app, trusted: true}
```

## Where apps come from

- **Repo apps** — every `apps/<id>/app.yaml` next to `backend/` is loaded at
  startup and is **on by default**. `{id: <id>, kind: app, enabled: false}` in
  `<DATA_DIR>/tools.yaml` turns one off (its API, its page and its tile 404).
- **Data-dir apps** — a package in `<DATA_DIR>/apps/<id>/` is loaded **only**
  when `tools.yaml` has `{id: <id>, kind: app, trusted: true}`. Loading one
  runs its Python in the server, so that grant lives in the operator's own file:
  `PUT /api/tools` (the tools table in Settings → Tools) can switch an app on and off but
  can never introduce or change `trusted`. A data-dir package can never shadow
  a repo app of the same id.

Load order is the manifest's `order`, then `id`. A package that fails to load
— bad manifest, import error, `build()` raising or not returning a router — is
logged and skipped. **The shell never fails to boot because of an app.**
Apps are loaded once at startup; changing a backend means restarting
`local-chat.service`.

## The manifest (`app.yaml`)

```yaml
id: tracker                    # [a-z0-9-]{1,40}; must equal the directory name
title: Tracker                 # rail label (default: the id)
icon: clipboard                 # a shell line-icon name, or an emoji (≤16 chars)
permission: use_tools           # the permission a profile needs (default use_tools = Admin only)
host: false                     # true = the app acts on this computer: the Owner only (see "Host apps")
safe: false                     # legacy 3.x key: accepted, never read
order: 50                       # rail order among apps (default 100)
api:
  legacy_prefix: /api/tracker   # OPTIONAL: mount the router here TOO, unchanged
bot:                            # OPTIONAL: a roster bot the app needs to exist
  id: tracker
  name: Tracker
  emoji: "🎯"
  avatar: tracker-face.png      # a filename in the avatar dir; absent = letter block
  agent: helper                 # OpenClaw agent id the bot's threads dispatch to
  visible: false                # default false: the app tile is the front door
thread_hook: true               # static/thread.js exists; mount it in that bot's threads
env:                            # OPTIONAL: env var names the backend may read
  - SOME_SETTING
window:                         # OPTIONAL: window options (all keys optional)
  layout: float                 # float | left | right | full (default float)
  width: 1100                   # first-open float width, 320..3840
  height: 800                   # 240..2160
  min_width: 400                # default 360, 240..1600
  min_height: 360               # default 320, 200..1200
  dockable: true                # default true
  keep_alive: true              # default true
```

The schema is **closed**: an unknown key anywhere (top level, `api`, `bot`)
refuses the manifest, so a typo never silently means "default". Other rules:

- `id` must be unique across tools, bots and apps — except that an app may
  share its id with **its own** `bot.id`.
- `api.legacy_prefix` must be an `/api/<segment>[/…]` path of lowercase
  segments; `/api/apps`, `/api/tools`, `/api/auth`, `/api/local`, `/api/media`
  and `/api/files` are reserved. If it collides with a route that already
  exists, the legacy mount is skipped (logged) and the app is served at
  `/api/apps/<id>` only.
- `thread_hook: true` needs a `bot:` and an existing `static/thread.js`.
- `window` is a closed mapping (see `docs/design/app-windows.md` section 6):
  unknown keys, non-integer sizes (a bool is not an integer), out-of-range
  values, or `min_width > width` / `min_height > height` refuse the manifest.
  `GET /api/tools` always carries the normalized block on the app's row.
- `env` is a list of up to 32 `UPPER_CASE` names; only those reach
  `ctx.env`.
- `host` is `true` or `false` (default `false`); see [Host apps](#host-apps-host-true).

## The backend: `build(ctx)`

`backend.py` is imported as the package `dispatch_app_<id>` (dashes become
underscores) whose search path is the app directory, so sibling modules import
relatively (`from . import jobs_score`). It must define:

```python
from fastapi import APIRouter, Depends, Request

router = APIRouter()          # prefix-less: the loader decides where it lives

def build(ctx) -> APIRouter:
    @router.get("/items")
    def items(request: Request):
        ctx.require_access(request)          # operator or on-box machine
        return {"items": []}

    @router.post("/settings", dependencies=[Depends(ctx.require_operator)])
    def save(body: dict):
        ...
    return router
```

The router is mounted at **`/api/apps/<id>`** and, when the manifest names one,
at **`api.legacy_prefix`** as well — the same router twice, so both prefixes
answer identically. Route paths are relative (`""`, `"/items"`).

### `AppContext`

Everything an app gets from the shell, and all of it:

| Field | What it is |
|---|---|
| `app_id` | the manifest id |
| `data_dir` | `<DATA_DIR>/apps-data/<id>/`, created `0700` on first use — the app's own files |
| `db` | the shared `Database` (the shell's SQLite handle) |
| `config` | the shell's `config` module (`config.get_bot(...)`, `config.DATA_DIR`, …) |
| `require_operator` | dependency/callable: a person holding the app's `permission` (or a no-PIN install); **never** the machine tier. Put it on person-only routes. |
| `require_access` | dependency/callable: a person holding the app's `permission` **or** an authenticated on-box machine (loopback, or a remote caller with the `api_token`). What agents and crons use. |
| `broadcast(frame)` | `async`: WebSocket broadcast to operator clients. `frame["type"]` **must** start with `app:<id>:` (anything else raises `ValueError`); the frame is delivered only to sockets of profiles that may see it. |
| `bot_id` | the manifest's `bot.id`, or `None` |
| `env` | `{name: value}` for the manifest's `env` names that are set |
| `log` | a `logging.Logger` named `local-chat.app.<id>` |
| `broadcast_message(thread_id, bot_id, message)` | `async`: the shell's own `message` frame for a message the app stored with `ctx.db.add_message`, so open chats show it live |
| `dispatch_turn(thread_id, bot_id, text)` | start that bot's agent turn for `text` (fire-and-forget); `False` when there is nothing to dispatch to |

| `on_startup(fn)` | register `fn()` (async or plain) to run each time the server starts, **after** the database is connected and before requests are served |
| `add_maintenance_step(name, fn)` | register `fn(mctx) -> (rows, bytes)` with the nightly maintenance run, as `app:<id>:<name>` |
| `session_live(ws)` | an app WebSocket's re-check: the `Principal` the socket runs as **now**, or `None` once it must end (see [WebSocket routes](#websocket-routes)) |

`broadcast_message` and `dispatch_turn` exist because posting into a thread and
starting a bot's turn are shell behaviours an app must not reimplement. `require_operator` / `require_access` refuse with the same
`403 permission_denied` body the rest of DisPatch sends a profile that lacks the permission.

An app should import nothing else from the shell.

### The app's own tables: `ctx.on_startup`

`build(ctx)` runs when the server module is imported, **before** the database is
open, so it must not touch `ctx.db`. An app that keeps data in the shared
SQLite file creates and migrates its own tables from a startup hook:

```python
def build(ctx):
    async def ensure_tables():
        await ctx.db.db.executescript("CREATE TABLE IF NOT EXISTS tracker_items (...);")
        await ctx.db.db.commit()
    ctx.on_startup(ensure_tables)
    return router
```

The shell's lifespan runs every mounted app's hooks, in load order, right after
`Database.connect()`. Use `CREATE ... IF NOT EXISTS` and guarded `ALTER`s: the
hook runs on every start, so an install that already has the tables keeps them
and their rows; a DisPatch without the app never has them. The core never
declares, migrates or indexes an app's tables. **If a hook raises, that app is
unmounted** for the life of the process (its API, page and tile answer 404 for
everyone, machines included, and it is not listed in `GET /api/tools`); the error
is logged, other apps and the shell are unaffected. A table that names
`threads(id)` with `ON DELETE CASCADE` follows its thread as usual.

### Housekeeping: `ctx.add_maintenance_step`

`ctx.add_maintenance_step(name, fn)` (`name`: `[a-z][a-z0-9_]{0,39}`; anything
else raises `ValueError`, and a `build()` that raises is not mounted) adds
`app:<id>:<name>` to the nightly maintenance run (`docs/maintenance.md`). App steps
run after the core prune steps and before `archive_chats`, in the maintenance
task's own SQLite connection, and only while the app is mounted **and** switched
on in `tools.yaml` (otherwise the step records `0` rows and the app's code is not
called). `fn` gets the run context `mctx` and nothing more: `mctx.con` (sqlite3),
`mctx.dry` (a dry run must change nothing), `mctx.cutoff_iso(days)`,
`mctx.cutoff_day(days)`, `mctx.table_exists(name)` and
`mctx.delete_batches(table, where, params)` (bounded batches; on a dry run, the
count). It returns `(rows, bytes)`. A step cannot replace or reorder a core step
(its name is always namespaced), and `POST /api/maintenance/run` accepts it by
its full name. Retention days an app wants the operator to set are best declared
as manifest `env` names (they then appear in Settings under `tools.<id>.*`).

## Gating

Three layers, each sufficient on its own to keep out a profile that lacks the app's permission:

1. **The auth gate.** Every mounted app's API (both prefixes) is on the
   machine-inbound surface: an on-box agent reaches it without a session from
   loopback while `machine_loopback_trust` is on, a remote caller needs the
   `api_token` (401 without), and a browser never takes that branch. A browser
   caller is checked against the permission the manifest names (`permission`,
   default `use_tools`, which only an Admin holds), before any app code runs.
2. **The router gate** the loader adds to every route: the same uniform
   `403 permission_denied` whether or not the app exists, then **404 when the app
   is switched off** in `tools.yaml` (for everyone, machines included — the
   switch turns the feature off).
3. **Per route**, the app's own `ctx.require_access` / `ctx.require_operator`.

Image Studio, for example, names `use_images`, so every profile holding it can open the
app; an app naming `manage_agents` (a personal tracker, say) is Admin-only. The 3.x
`safe: true` key is legacy data and is never read.

### WebSocket routes

An app's router may declare WebSocket routes the usual FastAPI way. The loader's
gates run on the handshake (they are typed on `HTTPConnection`, so `ctx.require_access`
and `ctx.require_operator` work on a `WebSocket` too), and the shell's HTTP auth gate,
which never sees a socket, is replaced by these handshake checks:

- `Origin` is **required** and must equal the `Host` the client used (the comparison
  the shell's own sockets use). A socket is for the app's own page only.
- The caller comes from the **session cookie only**. A socket never runs as the machine
  API key, and a handshake that carries an `X-API-Key` or `Authorization` header is
  refused even when it also has a valid cookie. An unsigned device is never the
  lock-target default profile here: no session, no socket.
- Then the app's permission, `host: true`, and the `tools.yaml` switch, as for HTTP.
- Every refusal closes the handshake with **1008 before it is accepted**, with no reason
  text: a refused caller learns nothing about why.

```python
from fastapi import WebSocket, WebSocketDisconnect

def build(ctx):
    @router.websocket("/live")
    async def live(ws: WebSocket):
        await ws.accept()
        try:
            while True:
                msg = await ws.receive_text()
                if ctx.session_live(ws) is None:     # signed out, revoked, permission gone
                    await ws.close(code=4001)
                    return
                await ws.send_text(msg)
        except WebSocketDisconnect:
            return
    return router
```

A socket can stay open for hours, so the handshake verdict is not enough: call
`ctx.session_live(ws)` between frames, and on a timer if the socket mostly sends. It
returns `None` once the session ended (sign-out, lock, idle hold, revoked, the profile
disabled or changed), the profile lost the app's permission, a host app's caller is no
longer the Owner, or the app was switched off; close the socket then. The page opens the
socket with a relative URL (`new WebSocket(location.origin.replace(/^http/, "ws") +
"/api/apps/<id>/live")`); the browser sends the cookie and the `Origin` itself.

There is nothing to declare in `route_policy.py`: an app socket counts as declared
because it is a route of a mounted app that carries the loader's gates.
`tests/test_route_table.py` fails a WebSocket route under `/api/apps/` that does not.

### Host apps (`host: true`)

An app that runs programs, reads files or otherwise acts on the computer DisPatch runs
on sets `host: true`. It then gets the shell's host tier, enforced centrally on every
route (you do not have to remember a per-route check):

- **No machine surface.** None of its paths (API, legacy prefix, static page, sockets)
  accept the machine API key, whatever scopes the key holds; `machine_loopback_trust`
  does not apply either. A keyed caller is judged as an unsigned device and refused.
  A request that carries an `X-API-Key` or `Authorization` header is refused on every
  surface (page, API, socket) even when it also has a valid Owner cookie: only an
  interactive browser session reaches a host app.
- **The Owner only.** The auth gate, the router gate, `ctx.require_access`,
  `ctx.require_operator` and the static page all refuse anyone who is not the Owner
  (the protected first Admin): a second Admin gets `403 host_owner_only`, a User or
  Basic profile `403`, a socket 1008. The manifest `permission` still applies on top.
- **Listed to the Owner only.** Its tile is left out of `GET /api/tools` and the
  plugins list for every other profile and for a machine caller, `GET
  /api/tools/<id>/status` is `403` for them, a second Admin cannot switch it on or off
  in Settings, and its `app:<id>:*` live frames reach only the Owner's sockets.

The default is `false`; an app without the key behaves exactly as before.

## Static serving

`/apps/<id>/` serves `static/index.html`; `/apps/<id>/{path}` serves any file
under `static/`; `/apps/<id>/locales/<lang>.json` serves `locales/<lang>.json`
(the locale files live beside `static/`, not in it). The guards are the same as
static tools: strict resolution, no `..` or symlink escape, no dotfiles, the
Local Viewer's secret-shaped name deny list, files over 64 MB refused — every
refusal the same 404. `GET` and `HEAD` only.

Headers:

- HTML: `Content-Security-Policy: default-src 'self'; script-src 'self';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src
  'self'; frame-ancestors 'self'` — a **first-party** policy with **no
  `sandbox`**: the page is trusted code and needs the session cookie to call
  its own API. No inline scripts; put code in files.
- Everything: `X-Content-Type-Options: nosniff`, `Referrer-Policy:
  same-origin`, `X-Robots-Tag: noindex`.
- Cache: assets `private, max-age=0, must-revalidate`; `index.html` (and the
  bare `/apps/<id>/`) `private, no-cache`. `?v=` cache-busting of the app's own
  assets is the app's business — bump it when a file changes (the deploy
  tool refuses a changed asset whose `?v=` did not move).

## An app in its own tab, at any address

An app page is a normal page of DisPatch (`/apps/<id>/`), so it can be opened in a tab of
its own: a link button, a bookmark, or a URL tool that points at it
([custom-tools.md](custom-tools.md)). DisPatch's session cookie is host-only and
`SameSite=Strict`, which means a browser is signed in **per address**: signed in on
`http://localhost:8765`, it carries no session to `https://dispatch-host.example.ts.net`, to the
machine's IP, or from http to https. Two things make such a link land in the app anyway.
Both are generic: they live in DisPatch's gate and launcher, an app does nothing for them.

**The sign-in portal.** When a person opens an app or tool page in a tab and the gate
refuses it (no session on this address, or a profile that may not open the page), the
browser goes to `/auth/portal` **on the same address**: the profile tiles, then the PIN or
password, then straight on to the page. It is DisPatch's own sign-in (the same routes, the
same throttle), and the page it returns to is checked by the server: a path under `/apps/<id>/`
or `/tools/<id>/` on that address, nothing else. A link may name the profile to preselect, so
only the PIN is typed:

```text
https://dispatch-host.example.ts.net/apps/board/?dp_profile=<profile id or name>
```

The hint only picks a tile. It is never a credential, and a profile without a PIN is never
picked by a link. Scripts, asset requests and a page framed inside DisPatch's own pane keep
their old answers (the JSON refusal, the short "needs another profile" note).

If the browser *is* signed in on that address and only the cookie did not travel (a link
clicked on another site never carries a `SameSite=Strict` cookie), the portal page notices
and opens the page itself, with nothing to type. A link that carries a query string waits
for one press on "Continue to the page" instead, so another site cannot make your browser
load a signed-in page with input of its choosing.

**Launch tickets.** Opening such a link *from a signed-in DisPatch tab* (a link button on
the rail, a URL tool set to `open: window`) needs no PIN at all. The tab asks the server for
a ticket and opens the page through `/auth/handoff` on the target address, which signs that
address in as the same profile and moves on to the page. A ticket is 256 random bits, kept
hashed, single use, valid 60 seconds, and bound to the profile, the page and the exact
target origin. It is only given

- to a live, unlocked session that could open the page right now;
- for an app or tool page (never DisPatch's home, never another site);
- towards an address that is **exactly** this install:
  - `localhost` / `127.0.0.1` on DisPatch's own port, for a browser on the DisPatch computer
    itself (on a phone, `localhost` is the phone);
  - the machine's own hostname or one of its IP addresses, over https, or over plain http
    on DisPatch's own port when the tab asking is itself on plain http;
  - a name listed exactly under Settings > System > Network, "Other addresses for DisPatch"
    (`allowed_hosts`; a `*.name` pattern does not count), or the public URL;
  - another port on one of those names, where an Admin pointed a URL tool at a DisPatch page
    there (a URL tool never adds a name: a tool pointed at another server gets no ticket);
  - any address where the same profile is already signed in (it proved itself there).

  A Tailscale name (`dispatch-host.example.ts.net`) is not guessed from the machine's name:
  another tailnet can hold a machine with the same name. It counts once you have signed in
  there, or when it is listed under "Other addresses for DisPatch".

On the target address the landing page then does one of three things:

- the browser is already that profile there: straight to the page;
- the browser holds that profile's locked session there, or is its remembered device: it is
  signed in and goes to the page;
- otherwise it asks **"Continue as <name>?"** once. A ticket is a link, and a link can be
  passed on: without the question, opening someone else's ticket link would sign you in as
  them. A browser signed in there as a *different* profile is never switched by a ticket.

The ticket travels in the URL fragment, which no server or proxy log records. If anything
fails (expired, already used, another address), the tab ends on the portal with the profile
preselected: a failed ticket never does worse than asking for the PIN.

What this does not cover: a page served by **another program** (a URL tool pointing at some
other server, even on the same machine). DisPatch cannot sign a browser in to a server that
is not DisPatch.

## The bot

If the manifest has `bot:`, DisPatch makes sure the roster has that id on
startup: if it is **absent**, the row is appended to `config.yaml` (through the
same serializer as every other roster write) with the manifest's fields and its
`visible` (default `false`); if it is **present**, nothing about it is changed —
the operator owns it. One log line when a row is added. `GET /api/bots` is
unchanged (a hidden bot is left out of it but resolved by id everywhere).

A bot with `agent:` dispatches its threads' turns as
`agent:<agent>:<thread_id>` — that is ordinary bot behaviour, not app-specific.

## The legacy prefix

`api.legacy_prefix` exists so an app can take over an API that external
callers already use (a CLI, an agent's brief, a cron that call it sessionless
from loopback), and they do not have to change. Both mounts share one router,
one gate and one on/off switch.

## In the rail: `/api/tools`

`GET /api/tools` lists apps after the builtins and before static/url tools, by
`order` then id:

```json
{"id": "tracker", "title": "Tracker", "icon": "clipboard", "kind": "app",
 "enabled": true, "safe": false, "order": 50, "has_refresh": false,
 "bot_id": "tracker", "thread_hook": "/apps/tracker/thread.js",
 "entry": "/apps/tracker/", "hook_version": "3f2a…"}
```

`enabled` is the `tools.yaml` switch; `bot_id` is present only with a bot;
`thread_hook` is `null` without one; `hook_version` (only with a hook) changes
when `thread.js` does. Only apps that loaded are listed.
`GET /api/tools/<id>/status` → `{id, kind: "app", enabled, mounted}`.

An app row never carries `open`: an app is our own code framed with the
message bridge (`app-sdk.js`), so it always opens in the pane. `open: window`
on an app row is refused as an unknown key; the `open` field is for static,
url and window-capable builtin tools (see the tools design doc's
2026-09-26 `open: window` addendum).

`PUT /api/tools` accepts app rows of `{id, kind: "app", enabled}`. The
package-owned fields `GET` returned may be sent back unchanged (they are
dropped); changing one — or sending any other key — is a 422. `trusted` keeps
what the file holds. App rows are never removed through the API.

## Frontend: the SDK

An app page imports **only** `/static/js/app-sdk.js` from the shell:

- `api(path, {method, body, query})` → JSON. Same-origin `fetch` with
  `credentials: 'same-origin'`. A `403` throws `DecoyError` (the 3.x
  name kept; show "You do not have permission"); other 4xx/5xx throw with the server's `detail`.
  Call your own API as `/api/apps/<id>/…`.
- `t(key, vars)` / `ready()` / `has(key)`: loads
  `/apps/<id>/locales/<lang>.json` for the shell's current language (the same
  localStorage key the shell uses, then `navigator.language`, then `en`), with
  English as the fallback.
- `theme()`: applies the shell's palette and dark/light mode to
  `document.documentElement` (the same localStorage keys the shell's no-FOUC
  script reads) and links the theme stylesheets the way `index.html` does;
  listens for `storage` events so a palette change in the shell re-themes the
  app. It also carries the device's Text size and Motion settings
  (`data-text-size`, `data-motion`; the rules are in `theme.css`): size your text
  in `rem` and it follows.
- `ownWindow()`: one line at the start of your page ties it to the DisPatch sign-in when it is
  opened in a tab or window of its own. Coming back to it, or a lock, sign-out or profile switch in
  another tab, covers the page until the server has said who this is. The same profile sees it again
  as it was; for anybody else the page is loaded again, and the server sends whoever may not open it
  to the sign-in page. It asks again every half minute while in view. Framed in the shell it does
  nothing: the shell covers the whole page.
- `openThread(threadId)`, `close()`, `toast(text)`, `setTitle(text)`: post
  `{type: 'dispatch:<name>', …}` to the parent shell, same origin only.
- `onMessage(fn)`: messages from the shell (`dispatch:theme`, `dispatch:lang`).
- `win`: the tool window (see `docs/design/app-windows.md`, sections 6 and 9).
  Frame to shell `{type: 'dispatch:window', op, value}`; shell to frame
  `{type: 'dispatch:window-state', state: 'open'|'min', layout: 'float'|'left'|'right'|'full'|'sheet'}`.
  Every call is a quiet no-op when the page is not framed.
  - `win.setStatus(text)`: short status on the pill and under the title (40 chars max, `''` clears).
  - `win.setBadge(n)`: a count on the pill (`null` or 0 clears).
  - `win.attention()`: a dot on the pill while minimised; cleared on restore.
  - `win.setUnsaved(bool)`: Close asks first while true.
  - `win.setBusy(n)`: running jobs (0 = idle); Close asks first while busy.
  - `win.minimize()`: the app's own "back to chat".
  - `win.onState(fn)`: `fn({state, layout})` on every change and once after load; returns an unsubscribe.
  - `win.state()`: the last known `{state, layout}`, or `null`.

The shell accepts messages only when `event.origin === location.origin` and
`event.source` is the open app frame, and handles `open-thread` (closes the
app pane and opens the thread), `close`, `toast` and `set-title`.

The app opens in the shell's tool pane, full-page, framed at `/apps/<id>/`
**without** a `sandbox` attribute (same-origin, trusted). The tile draws like a
builtin's (line icon by name, or the emoji). `#tool=<id>` deep-links to it.

### The thread hook

When a thread whose `bot_id` equals an app's `bot_id` is opened and the app has
`thread_hook`, the shell lazy-imports `/apps/<id>/thread.js` (with
`?v=<hook_version>`) and calls

```js
export async function mount({ threadEl, headerEl, thread, api, t, openThread }) {
  // … render into the thread …
  return { unmount() { /* remove what you added */ } };
}
```

and calls the returned `unmount()` when the thread is left. The module must
not import from the shell except `app-sdk.js`. (A tracker's per-item detail
panel inside its bot's thread is the typical use.)

The service worker never precaches `/apps/*` (network-only).

## Tests

- Python: `apps/<id>/tests/test_*.py`. `backend/pyproject.toml` collects
  `../apps`, so `cd backend && uv run pytest` runs them with everything else.
  `apps/conftest.py` gives them the backend suite's hermetic fixtures (a
  throwaway `DATA_DIR`, the synthetic roster, the cheap KDF) and imports the
  shell, which mounts every repo app — so a test can simply
  `import dispatch_app_<id>` and call its handlers, or drive `app.main.app`
  with a `TestClient` at either prefix. Name test files uniquely across the
  whole repo (`test_<id>_*.py`): pytest imports them by basename.
- JavaScript: `apps/<id>/tests/*.test.js` (`node --test`).
- The loader itself is covered by `backend/tests/test_apps_loader.py`.

## Deploy

The deploy tool's file allowlist (and `scripts/sync_from_live.py`'s `ALLOW`,
the other way) carry
`apps/conftest.py` and, recursively, each app's `app.yaml`, `*.py`,
`static/**`, `locales/*.json` and `tests/**` — never `__pycache__`, `*.pyc` or
dot-paths. `sync_from_live.py` copies only the packages the repo already
ships: an app installed into an install separately (a private or third-party
package) is never pulled into the public tree. The stale-`?v=` check also covers `apps/<id>/static/*.js|*.css`
referenced from the app's own pages. A backend change needs
`systemctl --user restart local-chat.service` (never automatic); a
static-only change needs only a reload.
