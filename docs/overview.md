# Overview, features and roles

## What it is

DisPatch Chat is a small, fast application you host yourself. It looks and feels
like a normal messaging app — threads, avatars, markdown, file sharing, search,
a phone-installable PWA — and it can talk to AI agents running on your own
machine as well as to the other people in your household.

It is deliberately **one process and one SQLite file**. No Redis, no Postgres,
no message broker, no build step. It runs comfortably on a Raspberry Pi.

**Not** a Slack replacement. **Not** end-to-end encrypted (see
[Security](about.md#security) for exactly what that means). It is a private chat you own.

### The shape of it, honestly

A whole household can use one install. Since 4.0 each profile's chats are its own, and
the bots are the participants, not other people: this is not a place for people to talk to
each other.

It was built first as a **front door to an AI backend** — originally an
agent runtime like [OpenClaw](agents.md) running on your own machine — that
happens to look and feel like the messaging app everyone already knows. The
bots are participants in the threads, not a feature bolted onto a chat app.
If what you want is a private person-to-person messenger, there are better
tools; if what you want is for your family to be able to talk to the thing
running on the box in the cupboard, this is the one.

You no longer need an agent stack for that: **Connect an AI** (below) points a
bot at a model provider's API directly. The agent path is still what you want
if you need a thing that can *use tools and act on the machine*, and it is
still the one that has to run on the same host.

It has **profiles** (Admin, User, Basic), enforced on the server for every route.
A conversation belongs to the profile it was had in and Admins cannot open it; roles decide
what each person can *do* and which bots they can reach. The design history is in
[docs/design/multi-user.md](design/multi-user.md); the upgrade that keeps an existing
install's PIN and history is in [docs/security.md](security.md#upgrading-to-40).

## Features

**Chat**
- Threads per conversation, with pinning, archiving, rename and full-text search
- Markdown with syntax-highlighted code blocks, copy buttons, and collapsible JSON
- Image, video and arbitrary file attachments with inline previews
- Live streaming replies, a status line naming what the run is doing, a
  collapsible "what the agent is doing" panel, and a Stop button
- Regenerate (with the alternates kept), edit-and-rerun, quote/reply, thumbs
  feedback, and dropping a message from the context
- Per-thread model and thinking-level override, with a context meter
- Interactive checklist tables whose ticks persist and sync across devices
- Drafts per thread, a persisted outbox and offline reading — installs to a
  phone home screen as a PWA

**Images & media delivery**
- Agent- and script-posted pictures arrive as an instant placeholder in the
  thread that resolves into the image when the render lands — failures turn
  the placeholder into a visible warning, never silence
- Per-bot avatar pools and one-shot reaction overlays, topped up automatically from your
  picture tool, the image server or a picture service you name (a paid one only replaces
  used pictures; filling a set with it needs your confirmation)
- Every thumbnail opens its full-resolution original in the lightbox, which steps
  through the thread's pictures (arrow keys, side buttons or a swipe)

**Tools & apps (plugins)**
- Embed your own projects as switchable modules: a static directory, a URL, or
  a trusted app package with its own backend routes, UI and bot
  (`apps/<id>/`, [docs/apps.md](apps.md))
- Tools open full-page inside the app — or in a new browser window for pages
  that refuse framing — from one Tools button in the rail
- Installable **extensions** that plug a whole feature in — voice chat is the
  DisPatch Voice add-on — with every security gate kept in DisPatch
  ([docs/extensions.md](extensions.md))

**Access control**
- **Profiles and roles**: Admin, User and Basic; sessions idle-expire per role, and a
  device can be remembered for a sliding window if you choose. The first Admin cannot
  be demoted or deleted
- **Private chats**: a profile's chats and its own bots are visible to that profile
  only, Admins included. The shared **DisPatch** profile is open to anyone who reaches
  the app (it can never run agents or clone voices)
- Every management route and WebSocket action declares the permission it needs and
  answers 403 otherwise; an Admin can switch individual abilities off (or, for the
  few that are off by default, on) per profile
- **File Server**: Basic profiles can upload only; Users also list and download their
  own files

**Operations**
- Built-in **host dashboard**: health, storage, database integrity, backup
  status, and a checklist that tells you what is misconfigured and how to fix it
- Automatic rotating database backups with integrity verification
- Crash recovery that reconciles interrupted conversations rather than losing them
- **Local viewer**: tap a path in a message and the file opens inside the app —
  an HTML page or a whole static site, a PDF, markdown, a log, an image, a
  video, a folder listing. The server reads the bytes, so it works from a phone
  as well as the desktop. It serves nothing until you name a folder, and never
  serves secrets, dotfiles or system paths; the Owner (the main Admin) only

**Interface**
- Eight languages — English, العربية, Deutsch, Español, Français, 日本語,
  Português, 中文 — including full right-to-left layout
- Thirteen built-in themes — Glacier (default), Midnight Gold, Forest, Paper,
  Daylight, Slate, High Contrast, High Contrast Light, Classic Purple, Electric
  Yellow, Night Red and two LaserLloyd skins — picked per device from Settings → Appearance, each
  with a live preview. A theme is one fixed skin; there is no separate
  light/dark switch
- Keyboard-navigable, screen-reader labelled, WCAG AA contrast in every theme

**AI (optional)**
- **Bring your own model provider**: point a bot at OpenAI, Anthropic, LM
  Studio, Ollama or anything OpenAI-compatible, from a panel in the app. No
  agent runtime, no install — see below
- Or use a full **agent backend**: ships with an adapter for
  [OpenClaw](agents.md). Turns go over the gateway's WebSocket when it is
  connected (falling back to spawning its CLI), replies stream in live, and an
  in-flight table plus a transcript sweep make sure an accepted run's reply
  lands even after a dropped socket or a restart. The CLI and the transcripts
  are host-filesystem operations, so *that* backend has to live on the same
  machine. Underneath it now sits an `AgentBackend` interface, and a second
  backend, the **Claude Agent** (Anthropic API key or Bedrock, Google Cloud,
  Foundry credentials), has no such constraint
  ([docs/agents.md](agents.md))
- **Agents and tasks**: an Admin publishes configured agents to profiles that have
  been given the ability (off by default for Users and Basic profiles, never on the
  shared DisPatch profile, with a plain warning that agent bots can run commands on
  this PC and read anyone's chats); people assign them tasks from any chat (or
  `@agent`), watch a live timeline, answer approval cards (destructive tools always
  ask), steer or stop them, and see costs labelled as estimates
- Agents reply into threads like any other participant, and can push proactive
  messages (a morning briefing, a finished job, an alert)
- **Entirely optional** — DisPatch is a perfectly good human-to-human chat with
  neither configured

## Why there are roles

An agent backend is not a chatbot. It runs real commands on the machine it lives
on, with your credentials, because that is the entire point of having one.

Which means a guest with full access could ask it, perfectly politely, to
replace your entire website with pictures of ducks. It would. It would do a
thorough job, and it would tell you cheerfully when it was finished. Nothing in
that request looks different to an agent from "summarise this email", and by the
time you read the message the ducks are live.

So roles are not about keeping people out of the chat. They are about which
half of the app is behind a door:

<div align="center">
  <img src="assets/tiers.svg" width="100%"
       alt="Every role funnels through one server-side gate. A shared tablet that nobody signed in on lands on the shared DisPatch profile, a User with no PIN: chat, voice, lookups, its own bots and pictures, never agents or management routes. An Admin signed in on a phone reaches everything except other profiles' chats." />
</div>

**Basic** gets the household bots an Admin adds, and chat, voice, lookups and file
upload. Images and voice cloning are off until an Admin switches them on. **User**
adds its own bots, copies of household bots, images, voice cloning and a File Server
it can list and download from. **Admin** also runs the household: agents, files, wipe and
export, the host dashboard, backups, connections, plugins and the other profiles. Since 4.3
the things that run code or read files on the host (the coding pane, the local file viewer,
agent shell tools, server environment keys) are the **Owner's** alone: the first,
protected Admin. Running an agent on the host is its own permission
(`dispatch_agents`), off by default for Users and Basic profiles and never available to
the shared DisPatch profile. The full table is in [docs/security.md](security.md#what-each-role-may-do).

The split is enforced on the server, not in the interface — a device that crafts
the request by hand gets the same 403 as one that presses the button.
That is the invariant to protect if you contribute: every route and WebSocket
action declares the permission it needs in `backend/app/route_policy.py`, a test
fails the build if one does not, and a permission problem is never fixed by
loosening it. The generated reference is [docs/contracts/](contracts/).

## Bring your own AI

DisPatch ships with no model and talks to no cloud until you tell it to. Making
it answer takes about a minute and needs no agent stack:

1. Open **⚙ Settings → AI & Connections**.
2. Press **Add a service** (or **Use one service for everything**), pick
   a provider, paste a key if it needs one, press **Test**, pick a model from the
   list and **Save**.
3. In **Settings → Characters**, open Atlas's **Details** (or any other
   direct-API bot's) and pick that connection.

That is it. The bot keeps its threads and history and works like every other
conversation in the app. Behind the scenes this fills in the bot's `advisor:`
block, the direct-API backend: a provider chain with fallback, live lookups and
real streaming ([docs/advisor.md](advisor.md)). Bots that still use the
older `api:` block keep working as they did.

Supported out of the box: **LM Studio** and **Ollama** (on your own machine, no
key, nothing leaves the box), **OpenAI**, **Anthropic**, **DeepSeek**, **Groq**,
**OpenRouter**, **Mistral**, **xAI** and **Together** — plus **Custom**, which
is anything speaking OpenAI's `/chat/completions`, so llama.cpp, vLLM, LocalAI
and most corporate gateways work too.

Two honest caveats:

- **Your key is stored once, in the secret store** — the OS keyring when there
  is one, else a `0600` file under the data directory (`agents/secrets.json`);
  never in `config.yaml` (3.0 moves any key it finds there). Other users on the
  box cannot read it, but it is not encrypted on disk, and anyone with your
  account, root, or a copy of your backups has it. If you would rather it were
  not on disk at all, name an environment variable instead and DisPatch reads
  the key from there; the environment always wins over the store.
- **A direct-API bot is an assistant, not an agent.** Its lookups only read
  (search, weather, a page, and so on); it cannot touch files or run anything
  on your machine. For that you want an
  [agent backend](agents.md), which is a bigger commitment and has to run
  on the same host.

Full setup notes, per provider: [docs/llm-providers.md](llm-providers.md).
