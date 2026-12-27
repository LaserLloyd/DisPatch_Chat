# Configuration

Two places, with a clear split:

- **Environment variables** — where things live, what ports, what limits.
  Read once at startup. Full annotated list in [`.env.example`](../.env.example).
- **`config.yaml`** in your data directory — the bot roster and per-bot
  settings. Created on first run and **hot-reloaded**, so you can edit it while
  the app is running.

Credentials live in neither. They are set through the app and stored hashed.

**3.0: every setting is described once.** [settings.md](settings.md) lists every setting - key,
type, default, range, whether it needs a restart, and the environment variable that overrides it - and
Settings draws each one in the section it belongs to (the *Shown in* column), rarely used ones under that section's
**Advanced**, and its search box finds any of them by name. Values live in the
`settings` table of `chats.db`; an environment variable still wins and the page shows *Set by environment*.
Provider keys are kept by [connections](connections.md), not in `config.yaml`. The rest of this page is still the
reference for what each variable does.

## Where your data lives

```
DISPATCH_DATA_DIR=~/.local/share/local-chat     # the default
```

The default follows the XDG spec (`$XDG_DATA_HOME/local-chat`, falling back to
`~/.local/share/local-chat`). The Docker images set it to `/data` and mount a
volume there, so in a container this is already handled.

Every setting also answers to a legacy `LOCAL_CHAT_` prefix — the project was
called local-chat first, and existing service units still use those names.
`DISPATCH_` wins where both are set. Only the `DISPATCH_` names are documented.

Everything is under here — database, media, file blobs, backups, config,
generated assets. Back it up by copying the directory; move hosts by moving it;
delete it and DisPatch Chat starts fresh. There is no hidden state elsewhere.

```
data/
├── chats.db             # SQLite (WAL): messages, threads, profiles, settings, connections
├── chats.db-wal         # write-ahead log; folded in on clean shutdown
├── media/               # inline images and video
├── files/               # file-server attachments
├── backups/             # rotating snapshots, encrypted archives, pre-upgrade copies (docs/backups.md)
├── logs/
├── config.yaml          # bot roster (hot-reloaded)
└── .instance.lock       # single-process guard; ignore it
```

## Network

```
DISPATCH_HOST=127.0.0.1     # the default
DISPATCH_PORT=8765
```

Loopback is the default deliberately: the app ships with no credential set, so
a wider default would expose every message on a machine with a port forward
before the operator had finished reading this page. Bind wider only when something in front is
terminating TLS — see [remote-access.md](remote-access.md). If you bind to
`0.0.0.0` with no account configured, the app warns loudly at startup and the
dashboard raises a finding, because at that point everyone on the network has
full access.

**Do not pass `--workers`.** Sessions, WebSocket connections, rate limiters and
background loops are in-process state. The app takes an exclusive lock on its
data directory and refuses to start twice against it, so this fails loudly
rather than producing an app that half-works.

## Limits

**Every numeric setting is a plain integer.** There are no `20GB` / `6h`
suffixes anywhere — a suffixed value is a startup crash, not a rounding error.
Sizes are bytes, durations are seconds.

A server-wide ceiling across all stored blobs (chat media + file server):

```
DISPATCH_FILES_TOTAL_MAX=21474836480    # bytes; 20 GiB, the default. 0 disables
```

The per-file ceiling is fixed at 4 GiB and is not configurable.

There are no per-profile daily budgets, quiet hours or time limits (removed in 4.0). One byte guard remains, as
plumbing rather than a limit on people: a *machine* caller (an agent or cron handing a document back with
`POST /api/upload`) shares a daily upload allowance so a looping agent cannot fill the disk:

```
DISPATCH_MACHINE_UPLOAD_QUOTA=209715200   # bytes a machine may upload per day (200 MB, the default)
```

The old `DISPATCH_DECOY_*` variables are ignored. Each message to a bot can spawn an agent turn or a paid model
call, so decide which [connections](connections.md) a profile's bots may use (an Admin allows them per profile) and
who gets agent bots at all.

Access settings (environment; `security.yaml` keys are in [security.md](security.md)):

```
DISPATCH_ALLOW_OPEN_INSTALL=0   # 1 = keep the 2.x "open to the LAN until a PIN is set" behaviour
DISPATCH_RESET_OWNER=           # set to any value (not 0/false/off) for ONE start: clear the owner's sign-in and open setup (accounts.md)
DISPATCH_ARGON2_MEMORY_KIB=19456  # tests only: lower the PIN/password hash cost
DISPATCH_ARGON2_PASSES=2          # tests only
DISPATCH_TRUSTED_PROXIES=         # comma-separated addresses/CIDRs of reverse proxies whose X-Forwarded-* to believe (4.3)
DISPATCH_PUBLIC_PORT=             # the host port a container is published on; the setup banner prints http://localhost:<port> (4.3)
```

`DISPATCH_TRUSTED_PROXIES` is added to `trusted_proxies` in `security.yaml` (a list, default `[]`, e.g.
`["192.0.2.0/24"]`). Loopback is always trusted and is never listed. The Caddy compose profile sets it to Caddy's one
address. `machine_loopback_trust` (also in `security.yaml`) is `false` on a fresh 4.3 install. Both are explained in
[security.md](security.md#reverse-proxies-and-forwarded-headers).

The first-run banner prints `DISPATCH_PUBLIC_URL` when it is set, else `http://localhost:$DISPATCH_PUBLIC_PORT`, else
the port DisPatch is bound to (compose passes `DISPATCH_PUBLIC_PORT: ${HOST_PORT:-8765}`).

## Agents

```
OPENCLAW_BIN=openclaw            # path to the agent CLI; unset/missing = no
                                 # agent backend (fully supported)
DISPATCH_AGENT_TIMEOUT=900       # seconds per turn
DISPATCH_MAX_CONCURRENCY=3
```

`OPENCLAW_BIN` is the one setting here that does **not** take the `DISPATCH_`
prefix — it is read straight from the environment under that exact name,
because it is the agent runtime's own variable. Use an absolute path under
systemd: a unit does not source your shell profile.

`DISPATCH_MAX_CONCURRENCY` caps simultaneous agent turns. Keep it low if the
agent runs a local model — three concurrent turns against one GPU is usually
three slow turns. See [agents.md](agents.md).

The agent-task settings (`agents.max_concurrent`, the default task limits
`agents.default_max_usd` / `default_max_turns` / `default_max_usd_per_day`,
`agents.approval_timeout_s`, `agents.managed.enabled`) live in the agents' own store
and are edited in Settings → AI & Connections → Agents or with
`PUT /api/agents/settings`; see [agents.md](agents.md#default-limits-and-approvals-43).

## Direct LLM providers

There are no environment variables for these. A bot connected through **Connect
an AI** (Settings → AI & Connections) is configured in `config.yaml` in the data directory,
under its own `api` block — provider, base URL, model, and either a stored key
or the *name* of an environment variable holding one:

```yaml
  api:
    provider: openai
    base_url: https://api.openai.com/v1
    model: gpt-4o-mini
    api_key_env: OPENAI_API_KEY     # or api_key: sk-… , stored in this file
```

`config.yaml` is written `0600` because it can hold credentials. Full reference,
including every provider's defaults and the key-storage trade-off:
[llm-providers.md](llm-providers.md).

A bot can also carry an `advisor:` block instead: a direct-API chat partner with
a provider fallback chain, a knowledge corpus and agent handoffs. See
[advisor.md](advisor.md).

## Backups

```
DISPATCH_BACKUP_INTERVAL=21600   # seconds between snapshots (6 h, the default)
                                 # 0 disables the loop; manual export still works
DISPATCH_BACKUP_KEEP=12          # how many rotated snapshots to keep (default)
```

Rotating online snapshots (`VACUUM INTO`, so they are consistent), integrity
checked, kept in `data/backups/`.

**These are snapshots of the database only.** Media and file blobs are not in
them. A real backup copies the whole data directory, off this machine, and you
have restored one at least once.

## The bot roster

`config.yaml`, hot-reloaded:

```yaml
bots:
  - id: assistant
    name: Assistant
    emoji: "✨"
    avatar: assistant.png
    order: 0
    hidden: false        # keep it off the rail (an Admin's switch)
    scope: household     # household (default) | personal (one profile's own bot)
```

Who may use a bot is **not** a field on the bot any more. A household bot is available to a User by
default (or per its `household_bots` list), to a Basic profile only when an Admin adds it; a personal bot belongs to
`owner_profile` alone. See [characters.md](characters.md). The 3.x keys `audience`, `safe`, `hide_unlocked`, `visible`
and `profiles` are **inert legacy data**: an old `config.yaml` keeps them, nothing reads them, and
`python -m app.migrate` (step 010) turned `hide_unlocked` into `hidden`. A `hidden` bot is still on the roster and
its chats still open by link.

Other per-bot fields: `color` (pins the letter-block avatar colour),
`reactions` (may this bot fire reaction images — off for every shipped bot),
`reaction_autopilot`, `avatar_pool`, `image_jobs` (may this bot ask for a
generated picture — also off for every shipped bot), `image_workflow` (the
image-server workflow its pictures use when a request names none; empty means
the server's own default), and an `api:` block for a
direct LLM provider. See [agents.md](agents.md) and [llm-providers.md](llm-providers.md).

## Quick actions

One-tap prompt templates for the composer (ported from ChatForge): twelve
built in (`proof`, `improve`, `check`, `insight`, `summarize`, `reply`,
`explain`, `factcheck`, `shorter`, `professional`, `todo`, `translate`). On
desktop they are chips on an empty chat; everywhere, the bolt button in the
composer opens them as a menu. Picking one puts a pill in the composer, and the
next message goes out with that action: the chat keeps what you typed (with a
small tag showing the action), while the bot is sent the action's instructions
plus your text between `<text>` tags. Every backend gets the same prompt.

Customise them in `<DATA_DIR>/quick-actions.yaml` (read by modification time, no
restart):

```yaml
hidden: [insight, translate]        # built-in ids to remove
actions:
  - id: proof                       # a built-in id overrides that action;
    label: Proofread                #   empty fields keep the built-in's
    instructions: Fix only spelling and grammar.
  - label: Haiku                    # any other entry is a custom action
    instructions: Rewrite the text as a haiku.
    hint: Paste the text...         # placeholder once picked (optional)
    tools: false                    # informational: the action may use lookups
```

Limits: at most 50 entries, label 40 characters, instructions 4000, hint 120.
An entry over a limit is skipped with a log line; an unreadable file means the
defaults. Custom ids are `custom-<slug>`. `GET /api/quick-actions` returns the
list in use (every signed-in profile). A send, retry or resend with an
unknown or hidden `action` id is refused with `bad_action`.

## Posting in from outside

```bash
curl -X POST http://127.0.0.1:8765/api/inject \
  -H 'Content-Type: application/json' \
  -d '{"bot_id": "assistant", "content": "Backup finished."}'
```

The field is `content` (`text` is accepted as an alias, because every other
chat transport calls it that — an empty message is refused rather than posted
as a blank bubble). Callers send `X-API-Key` (an on-box caller may skip it only
while `machine_loopback_trust` is on; turn that off once your crons send it). Use `thread_id` to target a specific conversation, or `bot_id`
(case-insensitive; the canonical roster id is used) to find-or-create that
bot's daily thread.

## Feature switches

```
DISPATCH_MIRROR=0       # import an agent runner's own conversations
```

**Read the default carefully: in the code it is ON (`1`).** It is a
host-install feature, so what actually turns it off for most people is the
shipping configuration rather than the code — the container image and
`.env.example` set it to `0`. On a bare-metal install started by hand it is on.

**The harness pane stays unavailable (403) until a PIN is set** — it runs code,
and with no credential there is no signed-in Admin for the gate to check. It
is gated on an Admin session — which means **setting a PIN is a
precondition, not an afterthought**. Set the PIN before you turn it on.

Only `0`, `false`, `False` and empty read as off. `no` and `off` read as **on**;
write `0` when you mean off.

### Local viewer

The local viewer opens a file, folder or static site from the **host's disk**
inside the app, for an Admin session only. It is **off until you give it
a root**: with no roots configured every route answers
`404 {"detail": "Local viewer is off — add a root in Settings"}`.

Configure it from **Settings → System → Advanced → Local viewer**, which writes
`<data>/local-viewer.yaml` (0600, atomic):

```yaml
roots:                      # absolute or ~-prefixed directories; empty = OFF
  - ~/Projects
  - /srv/reports
deny:                       # extra always-denied prefixes or globs, merged
  - ~/Projects/private      #   with the built-in list (below)
show_hidden: false          # dot-components BELOW a root are refused unless true
max_text_bytes: 2000000     # in-app text render cap; larger files download only
```

A malformed file turns the feature **off** and logs one error — it does not
guess. Changes are picked up without a restart (the file is mtime-cached).

For containers and images, where there is no Settings pane on first boot, the
roots can be seeded from the environment. It is only read when
`local-viewer.yaml` is **absent**; once the file exists, the file wins:

```
DISPATCH_VIEWER_ROOTS=/srv/reports:/srv/site    # os.pathsep-separated
```

**What it will never serve, whatever you put in `roots` or `deny`:** `~/.ssh`,
`~/.gnupg`, `~/.config/secrets`, `~/.openclaw/{secrets,agents}`,
`~/.openclaw/gateway.systemd.env`, `~/.config/systemd`, `/etc`, `/proc`, `/sys`,
`/dev`, this app's own `security.yaml`, `trusted-devices.yaml`,
`RECOVERY-CODE.txt`, `chats.db*`, `backups/` and `local-viewer.yaml` — plus any
file matching `*.env .env* *.pem *.key *.p12 *.pfx id_* *.kdbx *.gpg *.asc
known_hosts authorized_keys *.sqlite *.db`. Denied paths, hidden paths and paths
outside every root all answer the same `403 Not served by the local viewer`, so
the surface cannot be used to probe the disk. Refusals are logged and counted as
`viewer_denied_24h` in `/api/health`.

The routes are **browser-only on purpose**: they are not on the machine-inbound
surface, so an `X-API-Key` holder (an on-box cron, a GPU rig) is refused
here even on loopback. See [security.md](security.md).

### Agent image jobs

```
DISPATCH_IMAGE_SERVER_URL=         # the image server's MCP endpoint, e.g.
                                #   http://192.0.2.5:8700/mcp
DISPATCH_IMAGE_SERVER_FILES_URL=   # optional; defaults to /files/ on the same host
DISPATCH_IMAGE_SERVER_CONTROL_TOKEN=  # optional secret; lets Image Studio press the
                                #   image server's own options (see below)
DISPATCH_CALLBACK_BASE=         # optional; DisPatch's own origin AS THE RIG
                                #   SEES IT, e.g. http://192.0.2.37:8765
DISPATCH_IMAGE_JOBS=auto        # auto (default) | 1 | 0
```

Lets a bot ask for a generated picture without its turn hanging behind the
render: `POST /api/image-jobs` returns immediately, a placeholder message
appears in the thread, and DisPatch rewrites that message into the picture (or
into a visible failure line) when the render lands. There is deliberately **no
default endpoint** — the address of a GPU box is site configuration — and
`auto` therefore means "on iff `DISPATCH_IMAGE_SERVER_URL` is set" — or, since
2.3.7, iff an image API provider is chosen in Settings → AI & Connections → Image
generation (`<data>/image.yaml`; see [integrations.md](integrations.md#image-api)).
`0` switches both off.

Two switches have to agree before anything happens: this one, and
`image_jobs: true` on the individual bot in `config.yaml`. It is off for every
shipped bot, for the same reason reactions are — it spends shared GPU time and
puts a picture into a family conversation.

`DISPATCH_IMAGE_SERVER_CONTROL_TOKEN` is for Image Studio only. An image server
that lists its own options at `GET /api/options` (run on a particular GPU, reset
to its usual placement, free memory) has them shown in Image Studio, where a
profile can pin the ones it uses. Seeing the list needs access to the image
server in Image Studio; pressing an option also needs the permission to manage
connections, because an option can restart a render backend other people share.
An image server on another machine takes a press only with its control token:
set it here, in the service environment (it is a secret: never in a config
file, never shown in Settings, sent to the image server alone and only with a
press). Without it the options are listed and cannot be pressed.

**`DISPATCH_CALLBACK_BASE` is an optimisation, not a requirement.** Set it and
each submitted job carries a `callback_url` plus a per-job token, so the image
server can say "this one is finished" instead of DisPatch noticing on its next
poll — terminal transitions land in about a second rather than within five. It
cannot be derived, because it is what *the image server* has to dial to reach
this box; leave it empty (the default) and the worker polls exactly as before.
The callback route (`POST /api/image-jobs/<job_id>/callback`) authenticates on
that per-job token alone, **discards the request body**, and re-polls the rig
itself, so a forged call can at worst cost one wasted poll. The safety net is
unchanged either way: every job still has a ten-minute deadline, and the sweep
still runs on its own cadence.

Every job tells the image server how urgent it is: `1` a person is waiting for
it, `2` automated work somebody waits for, `3` background. A picture in a bot's
reply to something a person typed or said goes at `1`; one in a program's post,
or in a turn a program started, at `3`. `POST /api/image-jobs` accepts an
explicit `priority`; without one, a signed-in person's request is `1` and the API
key's is `2`. Reaction- and avatar-pool refills go at `3`, the **Generate** and
**Test** buttons at `1`. DisPatch's own waiting jobs start in the same order,
oldest first within a band.

A render can also end as **cancelled** — DisPatch withdraws one that has passed
its deadline or whose thread was deleted, and an operator interrupting the job
on the rig produces the same thing. That is its own visible ending ("✋ The
image was cancelled on the rig."), not counted as a failure in `/api/health`.

**When the image server cannot be reached**, the placeholder says so —
"🖼️ Waiting for the image server (ConnectError)…" — and goes back to the plain
placeholder the moment the server answers again; the job itself keeps its
ten-minute deadline. DisPatch keeps one MCP session open to the server and
reuses it (a server that forgets the session gets one fresh handshake and the
call repeated), and a server that refuses connections is left alone for
fifteen seconds before the next attempt, so a rack of queued jobs fails fast
instead of each waiting out its own connect timeout. `GET /api/health` reports
this as `image_rig`: `{"reachable": true|false|null, "unreachable_for_s": …,
"last_error": "…"}` (`null` = image jobs are not configured).

The expected server speaks MCP over streamable HTTP and offers
`generate_image` (with `wait: false`), `get_job`, `cancel_job` and a
`/files/<path>` route. Nothing else
is assumed: DisPatch validates the returned bytes are a real image over 10 KB
before any of it reaches a chat window.

Both routes are on the machine surface (loopback free while `machine_loopback_trust` is on, remote needs the API
key). See
[agents.md](agents.md#asking-for-a-generated-image) for the agent-facing side.

### DeepSeek Harness (`dsh`)

```
DISPATCH_HARNESS=auto           # auto (default) | 1 | 0
DISPATCH_HARNESS_UNIT=dsh-web.service
DISPATCH_HARNESS_PORT=3080
DSH_HOME=~/.dsh                 # dsh's own home (settings.yaml, .credentials.yaml)
```

A coding-agent pane for
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
(`npm i -g @deepseek-ai/dsh`). `auto` turns the pane on only when a `dsh`
binary is found at boot, so an install without it never grows a stray
sidebar entry. The pane is **admin-only** — a headless job is code
execution — and no other role sees it or its state frames.

What it does:

* **Embeds the `dsh web` UI** (loopback only; the frame renders when DisPatch
  itself is opened on the host — remote tabs get an explanation instead) and
  **controls its systemd `--user` unit** (`DISPATCH_HARNESS_UNIT`, expected to
  bind `127.0.0.1:DISPATCH_HARNESS_PORT`). A sample unit:

  ```ini
  [Service]
  WorkingDirectory=%h
  Environment=DSH_HOME=%h/.dsh
  # `dsh` on PATH, or the absolute path your install put it at — a user unit
  # does not read your shell profile, so PATH is whatever the unit says.
  ExecStart=/usr/local/bin/dsh web --host 127.0.0.1 --port 3080
  Restart=on-failure
  [Install]
  WantedBy=default.target
  ```

* **Default-model switch** — rewrites `agent-default-model` in
  `$DSH_HOME/settings.yaml`, which dsh hot-reloads for the next new session
  (Web UI and headless alike). The picker lists dsh's DeepSeek route plus every
  `llm-pi-ai.providers.*` route in that file, so a local OpenAI-compatible
  server appears once you add it there. Credentials never pass through
  DisPatch: dsh resolves `apiKeyEnv` references from its own
  `.credentials.yaml`.
* **Headless jobs** — `POST /api/harness/jobs {task, cwd?}` runs
  `dsh --profile headless "<task>"` (fixed argv, no shell; `cwd` must be an
  existing directory under `$HOME`), one at a time, and keeps a short in-memory
  history with the final answer. `harness_state` WS frames announce start/end.
* **Live sessions** — `GET|POST /api/harness/sessions` runs several
  `dsh --profile headless` jobs at once (cap 4) and lets an operator watch each
  one while it goes. Every session gets its own scratch `DSH_HOME` under
  `<data-dir>/harness-sessions/<id>`: the shared `settings.yaml` copied with only
  `agent-default-model` replaced (so an optional per-session
  `{model: "provider/model"}` never rewrites the shared file) and the credentials
  **symlinked**, never copied. dsh writes its session log incrementally, so
  `GET /api/harness/sessions/{id}?after=N` streams a projected event view (turn,
  step, tool call, tool result, assistant text, model, end reason) from a
  still-running process; the list is broadcast to open tabs as a
  `harness_sessions` WS frame. `POST .../{id}/stop` SIGTERMs the process and
  **removes the session from the list** — there is no resume, and the scratch home
  goes with it. `POST .../{id}/dismiss` clears a finished one and is refused
  (409) while it is still running. Source: `backend/app/harness_sessions.py`.

Routes: `GET /api/harness/status`, `POST /api/harness/{start,stop,restart}`,
`GET /api/harness/models`, `POST /api/harness/model`, `GET|POST
/api/harness/jobs`, `POST /api/harness/jobs/cancel`, `GET
/api/harness/jobs/<id>`, `GET|POST /api/harness/sessions`, `GET
/api/harness/sessions/<id>`, `POST
/api/harness/sessions/<id>/{stop,dismiss}`. All 403 for anyone but an Admin; 404 when
disabled. None is on the machine-inbound surface, so an on-box agent without an
Admin session is refused too — the session API is operator-browser-only.

### StudioForge control panel

```
DISPATCH_STUDIOFORGE=0          # 0 (default, off) | 1
DISPATCH_STUDIOFORGE_URL=       # no default — e.g. http://192.0.2.5:8080
```

An **embed** of an LLM rig's own web control panel, as a pane beside the
harness, so an operator can watch the rig without keeping a second tab open.
Off by default and off until you name an address: there is no default URL,
because the address of somebody's GPU box is site configuration, not something
to ship. An invalid URL (a scheme other than `http`/`https`, no host, or
credentials in it) is logged and treated as unset.

DisPatch **manages nothing here**. The rig is a different machine — often a
different operating system — so unlike the harness there is no service control
and no jobs pane. The whole feature is: a frame, an `↗` link, and a cached
15-second `GET` of the panel URL to answer "did it respond". Nothing else on
the rig is ever contacted: no inference port, no admin API, no GPU lease.

**It is deliberately not a reverse proxy.** With an iframe, the *viewing
device* must itself be able to reach the rig's network, so the rig's exposure
is unchanged. Proxied through DisPatch, every device on the LAN port and
everything behind a remote front door would inherit whatever access the panel
grants — and a panel like this typically has no password of its own. If the
frame does not load, the honest answer is the note and the link, not a proxy.

Admin-only, twice over: the rail button never renders for another role, and
`/api/studioforge/*` 403s it independently. With no PIN set the
feature stays off entirely.

Route: `GET /api/studioforge/status` → `{url, reachable, checked_at}`.
403 for anyone but an Admin or with no PIN; 404 when disabled or unconfigured.

### Tools (`<DATA_DIR>/tools.yaml`)

Pages of your own in the left rail's **Tools** group, opened full-page. The
file lives in the data dir (never in git); absent = no extra tools, malformed =
logged and ignored (the app keeps running with the builtins only). The schema
is closed — an unknown key rejects the file.

```yaml
tools:
  - id: benchmark            # [a-z0-9-]{1,40}, unique, not a bot id
    title: Benchmark Board
    icon: 📊
    kind: static             # static | url | builtin | app
    root: /abs/path/results  # served read-only at /tools/<id>/
    entry: report.html       # default index.html
    enabled: true            # default true
    safe: false              # legacy 3.x flag: kept, never read
    refresh:                 # optional, static only; FILE-ONLY
      argv: [uv, run, crucibleforge, report]   # fixed argv, never a shell string
      cwd: /abs/path         # default: root
      timeout_s: 600         # default 300, max 3600 (timeout → rc 124)
  - id: rig-panel
    title: Rig
    kind: url
    url: http://192.0.2.5:8080/   # framed by the client; http(s) only
    remote_url: https://host.example.ts.net:8452/   # optional: framed instead
                             # when DisPatch is NOT opened on the host (a phone
                             # on the tailnet). Without it a loopback url shows
                             # a "host only" note off the host.
  - id: deepseek-harness     # builtins: deepseek-harness, studioforge-panel,
    kind: builtin            #   mail-panel, clients-panel
    enabled: false           # switches the builtin OFF (its routes 404)
  - id: voice-lab            # a builtin an EXTENSION provides (the voice add-on:
    kind: builtin            #   voice-cloning, voice-builtin, voice-lab) —
    enabled: true            #   opt-in, OFF without a row like this one
  - id: imagestudio          # an APP (a package under apps/<id>/)
    kind: app
    enabled: false           # switches the app OFF (its routes and page 404)
  - id: my-addon             # an app package in <DATA_DIR>/apps/my-addon/
    kind: app
    trusted: true            # FILE-ONLY: loads its Python into the server
```

- **livetools** (top-level key, beside `tools:`): `livetools: {enabled: false}`
  switches the lookups — the eight built-in ones (web and news search, page fetch,
  weather, Wikipedia, exchange rates, the time, a calculator) and any an add-on
  registered — off for every bot at once.
  Absent or `enabled: true` leaves each bot's own `advisor.tools` setting in
  charge. Settings → Tools → Built-in lookups writes it, and saving the
  Tools table never drops it.
- **builtin** entries for the four original panes can only switch a pane
  *off*; no entry (or `enabled: true`) leaves the env flags in charge.
- **Extension tools** (the voice add-on's `voice-cloning`, `voice-builtin`,
  `voice-lab` — see [extensions.md](extensions.md#voice)) are builtins an
  installed extension registers, and usually **opt-in**: a tool is on only
  with a row saying `enabled: true`. Settings → Tools (Your tools) can switch them on and
  off, and a save never leaves `enabled: false` rows for them behind. Like
  every builtin they are Admin-only (`use_tools`) and never listed or served to
  another role. When the extension is NOT installed, its rows are **dormant**:
  kept verbatim through every load and save, never listed, logged once —
  they work again the day it is back (until 2.2.0 such a row invalidated the
  whole file).
- **open**: `frame` (the default) or `window`. `window` opens the tool in a
  new browser tab instead of framing it — for pages that send
  `X-Frame-Options`/`frame-ancestors` and refuse embedding. Allowed on static
  and url tools and on the `studioforge-panel` / `deepseek-harness` builtins;
  `studioforge-panel` defaults to `window`. A value equal to the default is
  never written back to the file.
- **icon**: the rail draws every tool in a tile the size and shape of a bot
  tile, on the theme's own surface, so it re-colours with each palette. The
  builtins use the app's line icons. A manifest `icon` may name one of those
  line icons (`icon: chart`), and the emoji people use for chrome are drawn as
  the matching line icon (📊📈📉 chart, 🎛 sliders, 💻🖥⌨ console, ✉📧📨📬
  envelope, 👥 people, 💼📋 clipboard, 🔗 link, 📁 folder, ⚙ gear, 🔍 search,
  🗄 database, 💾 disk). Any other emoji or glyph is shown as typed, centred in
  the same tile. Up to 16 characters.
- **static** serving refuses anything outside the resolved root (symlinks
  included), dotfiles, secret-shaped names (the Local Viewer's deny list) and
  files over 64 MB — all as one uniform 404. HTML runs under `sandbox
  allow-scripts allow-forms allow-popups` (no `allow-same-origin`). With a PIN
  set, an Admin's browser asking for a page is redirected to a short-lived,
  client-bound `/tools/_t/<ticket>/…` URL so the sandboxed page's own
  stylesheets and scripts (which carry no cookie) still load.
- **refresh** runs only for an Admin (`POST
  /api/tools/<id>/refresh`, 409 while running), `shell=False`, with every
  `*_KEY`/`*_TOKEN`/`*_SECRET`/`*_PIN`/`*_PASSWORD` env name removed. The
  Settings tab can edit titles/icons/enabled and add or remove static/url
  tools, but can never introduce or change a `refresh` block.
- Tool panels are Admin-only; another role gets 403 for every tool id, and an app
  is available to a profile that holds the permission its manifest names. The
  `safe` flag is legacy data and is never read.
- **app** rows carry only `id, kind, enabled, trusted`. An app's title, icon,
  order and so on come from its own `app.yaml` — see [apps.md](apps.md).
  Repo apps (`apps/<id>/` in the install) are loaded and **on by default**; a
  row with `enabled: false` turns one off. An app package in
  `<DATA_DIR>/apps/<id>/` is loaded only when its row says `trusted: true`,
  because loading it runs its code inside DisPatch. Like a `refresh` argv,
  `trusted` can only be written by editing this file — `PUT /api/tools`
  refuses to introduce or change it, and never removes an app row.

Routes: `GET /api/tools`, `PUT /api/tools` (operator), `GET
/api/tools/<id>/status`, `POST /api/tools/<id>/refresh` (operator), `GET
/tools/<id>/{path}`. Full contract: `docs/design/2026-09-25-tools-plugins.md`.

**Saved layout (tool state bridge).** A static page has no `localStorage` of
its own (no `allow-same-origin`), so the shell keeps a small layout for it —
the Benchmark Board saves its columns, sort and filters this way. The page
talks to its parent with `postMessage`:

| Direction | Message |
|---|---|
| page → shell | `{type: 'dispatch:tool-state', op: 'get'}` |
| page → shell | `{type: 'dispatch:tool-state', op: 'set', state: <JSON, ≤ 16 KB>}` (`state: null` forgets it) |
| shell → page | `{type: 'dispatch:tool-state', state: <object or null>}` — the reply to `get`, the ack of `set` (with `ok: false` and the still-stored state when the set was refused), and once after the frame's `load` |

The shell stores it in the viewing browser's
`localStorage['dispatch-tool-state:<tool id>']` — per viewer and per device,
never sent to the server. It acts only on a message whose `source` is the
tool frame on screen, from the origin that frame can have: `'null'` (the
sandbox's opaque origin) for static and url tools, the url's own origin for a
url tool, DisPatch's own origin for an app. Replies to an opaque-origin frame
must be addressed to `'*'`, so a page should post nothing but its own layout.
A page opened outside DisPatch gets no reply and should fall back to its own
storage.

#### Apps (`kind: app`)

An app (a package under `apps/<id>/`, or a trusted one under
`<DATA_DIR>/apps/<id>/`; see [apps.md](apps.md)) is not a builtin. A repo app is
**on by default**; `{id: <id>, kind: app, enabled: false}` in `tools.yaml` turns
it off, and then every route answers 404 at `/api/apps/<id>` and at its legacy
prefix, if it has one, and `/apps/<id>/` stops serving its page.

**An app's bot row.** An app whose manifest has a `bot:` gets that row added to
`config.yaml` on startup if it is missing (hidden unless the manifest says
`visible: true`, with the manifest's `agent:` and avatar); DisPatch never edits a
row that already exists, so an operator's changes stand. The bot is still
resolved by id everywhere the app needs it (threads, avatar, agent routing).

## Everything else the code reads

Rarely-touched settings, listed so that the documented set and the set the code
actually reads are the same set.

| Variable | Default | What it does |
|---|---|---|
| `DISPATCH_DATA_DIR` | XDG path | Where all state lives (see the top of this page). If you develop on the same machine, put an empty file `.live-data` in it: the test suite then refuses to open a database there. Commands you run by hand (`python -m app.cli`, `scripts/dispatch-avatar-rotate`, `scripts/repair_swept_duplicates.py`) do not see the service's setting: pass their data or database option, or export the variable for that command. |
| `DISPATCH_GREETING` | `0` | Show a canned greeting in a brand-new thread (no model call). |
| `DISPATCH_LOG_FILE` | unset | Also write the log to this file, and tell the dashboard's log viewer where to tail. |
| `DISPATCH_PUBLIC_URL` | unset | The address people type to reach this install, scheme included. Declares that something in front terminates TLS. Also printed by the first-run banner, and required (https) for [outside sign-in](oidc.md). |
| `DISPATCH_BEHIND_TLS` | unset | The same declaration without naming a URL. Any value but `0`/`false`/`no` means yes. |
| `DISPATCH_MIRROR_POLL` | `4` | Mirror poll cadence, seconds. |
| `DISPATCH_MIRROR_IDLE_MAX` | `60` | Ceiling the idle mirror poll ramps up to, seconds. |
| `DISPATCH_MIRROR_HORIZON_H` | `72` | A transcript already older than this when first seen is tailed from EOF, not imported. |
| `DISPATCH_MIRROR_KINDS` | `webchat,main` | Which session kinds to mirror. `other` adds scripted/watchdog sessions. |
| `DISPATCH_GATEWAY_WS` | unset (off) | Native agent-gateway WebSocket transport: unset/`0` off, `shadow` connects and logs what it *would* deliver, `1` live. |
| `DISPATCH_TURN_TRANSPORT` | `auto` | How a turn is *sent* (the WS transport above is how the reply comes back): `auto` = over the gateway socket when one is connected, else spawn `openclaw agent`; `1` = socket only (a turn with no socket fails instead of quietly costing ~1.1 s more); `0` = the per-turn CLI spawn. |
| `OPENCLAW_GATEWAY_URL` | `ws://127.0.0.1:18789` | Where that transport connects. |
| `OPENCLAW_GATEWAY_TOKEN` | unset | Its auth token. There is **no** loopback exemption on the gateway side. |
| `DISPATCH_HARNESS` | `auto` | Coding-agent harness pane: `auto` = on iff a `dsh` binary is found at boot, `1` forces on, `0` off + 404. |
| `DISPATCH_HARNESS_UNIT` | `dsh-web.service` | The systemd `--user` unit that runs `dsh web`. |
| `DISPATCH_HARNESS_PORT` | `3080` | The loopback port that unit binds. |
| `DISPATCH_STUDIOFORGE` | `0` | StudioForge panel pane: `1` on, anything else off + 404. Needs a URL too. |
| `DISPATCH_STUDIOFORGE_URL` | unset | The rig panel's address, scheme included. Empty = the feature is off whatever the flag says. |
| `DISPATCH_HARNESS_REMOTE_URL` | unset | Where a browser that is **not** on the host frames the `dsh` Web UI, e.g. an HTTPS `tailscale serve` port in front of `127.0.0.1:3080`. Unset = the Web UI tab says "host only" off the host; the Sessions and Headless-jobs tabs work from anywhere either way. `dsh web` has no password of its own — exposing it gives everyone who can reach that address a coding agent on this machine. |
| `DISPATCH_STUDIOFORGE_REMOTE_URL` | unset | The panel's address for browsers off the host — typically an HTTPS front for an `http://` panel, so DisPatch's HTTPS front door does not refuse it as mixed content. Its origin joins the shell CSP's `connect-src` beside the primary one. |
| `DISPATCH_MAIL_REMOTE_URL` | unset | MailForge's UI base (`scheme://host[:port]`) for browsers off the host; `/launch?k=<key>` is appended per request. MailForge refuses any `Host` but `127.0.0.1:<port>`/`localhost:<port>`, so this only works once MailForge also accepts that host. Off the host with none set, `/api/mail/status` returns `host_only: true` and no launch key. |
| `DSH_HOME` | `~/.dsh` | `dsh`'s own home — read straight from the environment under that name, because it is `dsh`'s variable, not ours. |
| `DISPATCH_PBKDF2_ITERATIONS` | `200000` | PBKDF2 rounds for the PIN hash. Lower it only on hardware that genuinely cannot afford the default, and know what you are trading. |
| `TMPDIR` | system | Where multipart uploads spool. Keep it on real disk on the data volume — on a tmpfs a 4 GiB upload is a 4 GiB RAM allocation. |

### Optional image-host integration

These drive the picture tool branch of the reaction and avatar pools. Every one of
them is optional; with no CLI configured the pools use the image server or a picture
service someone chose (`connections.image_pool_source`, or a set's own source in the
bot's Details), and with none of those they never refill on their own. All accept both spellings (`DISPATCH_` preferred, `LOCAL_CHAT_`
legacy), like everything else in this file.

| Variable | Default | What it does |
|---|---|---|
| `DISPATCH_IMAGE_CLI` | the image CLI named by `DISPATCH_IMAGE_CLI` | Path to the image-generation CLI used to top up the pools. |
| `DISPATCH_IMAGE_CLI_TIMEOUT` | `300` | Seconds one generation may take (a cold model load is slow). |
| `DISPATCH_PROMPT_HELPER` | unset | Executable that prints a character's Tier 1 / Tier 2 / negative prompt strings, for avatar banks set to `identity_source: prompt-helper`. Unset means no helper; such a bank then fails loudly instead of composing. |
| `DISPATCH_GPU_CLI` | unset (guard off) | A GPU-host companion CLI that answers `status --json`, `models settings --json -- <id>` and `models unload --json -- <id>`. Only needed when the image host's GPUs are shared with an LLM server. Never guessed from PATH — set it explicitly. |
| `DISPATCH_MINT_MIN_FREE_GB` | `10` | Free VRAM (GiB) the image host must have before a refill is attempted; below it the refill backs off instead of tight-looping refused calls. |
| `DISPATCH_POOL_FREE_VRAM` | `0` | `1` lets the guard unload idle, non-pinned **background** LLM models (load priority 3) on the image host to make room. A model at priority 1 or 2, or whose priority the host does not report, is never unloaded, nor one a person's direct chat used in the last half hour (if the name that chat used matches no loaded model, none is). Leave at `0` when those GPUs belong to someone else — the headroom check and back-off still run, nothing is evicted. |
| `DISPATCH_GLYPH_FONTS` / `DISPATCH_TEXT_FONTS` | built-in search path | `:`-separated font files for the starter reaction cards (pictograms / captions). Overrides the built-in Linux/macOS list; Pillow's bitmap font is the last resort. |
| `DISPATCH_DSH_BIN` | unset | Explicit path to `dsh` for the coding-agent harness when it is installed outside the service's `PATH` (a user-local npm prefix, say). |

Both integrations are entirely optional: with neither CLI present the pools
fall back to the other sources above, and nothing else changes.

### Avatar prompt banks

One yaml per bot, `avatar-prompts-<bot>.yaml` in the data directory, also
reachable at `GET`/`PUT /api/avatar-pool/<bot>/prompts`. It is what the nightly
avatar-pool top-up generates from, and it is deliberately data — no deploy is
needed to change how a bot looks.

```yaml
version: 5
base: "the character itself — prefixed to every prompt"
suffix: ""                  # optional detail fragment, carried with `base`
identity_source: bank       # bank (default) | prompt-helper
negative: ""                # optional, for the full render
workflow: ""                # image-CLI knobs; the pool config's workflow wins
ratio: "1:1"
background: clean simple background, soft studio lighting
crop_size: 1024             # crop knobs for the face half of the pair
face_percent: 0.55
face_y_percent: 0.45
categories:                 # required — one is picked at random per pair
  neutral:
    label: Neutral
    expressions:            # wins over `prompts` when both are present
      - neutral expression, calm gaze level with the camera
```

A composed prompt is `base, suffix, <one expression>, background`. Keep the
identity in `base` and the expression lines about face and pose only, so one
bank change restyles every mood at once.

`identity_source` says where the character comes from. The default, `bank`,
reads it from this file, which is the only way each bot gets its own face. A
bank with an empty `base` names nobody, so it falls back to the external prompt
helper named by `DISPATCH_PROMPT_HELPER`; `identity_source: prompt-helper` makes that
fallback explicit and permanent for banks whose `base` holds only part of what
the helper emits. A bank's own `negative` always wins, and the helper's — which
names specific hair, eyes and species — is only ever sent alongside the
identity it belongs to.

A category needs at least one non-empty `expressions` or `prompts` entry, and a
bank with no usable category is refused (`400`) rather than saved as something
that would generate base-only output. No value may start with `-`: it would be
read as an option by the image CLI.

## Files for the platform features

Three small files in the data directory switch the 2.3 platform features. Each
is optional; a missing file means the defaults.

### `extensions.yaml`

Turns installed add-ons off without uninstalling them. Settings → Tools → Add-ons writes
it for you.

```yaml
disabled: [voice]     # extension ids; takes effect at the next restart
```

### `tools.yaml`: `livetools`

An install-wide switch for the lookups — the eight built-in ones (web and news
search, page fetch, weather, Wikipedia, exchange rates, time, calculator) and any
an add-on registered — next to the `tools:` list
described above:

```yaml
livetools:
  enabled: false      # default true; false offers no lookups to any bot, at once
```

### `quick-actions.yaml`

Hides or changes the desktop quick actions, or adds your own.

```yaml
hidden: [translate]               # built-in ids to leave out
actions:
  - id: eli5                      # a built-in id overrides that action
    label: Explain simply
    instructions: Explain the following as if to a ten-year-old.
    hint: Paste something you want explained
    tools: false                  # true = this action may use lookups
```

Up to 50 entries; a label is at most 40 characters and instructions at most 4000.
