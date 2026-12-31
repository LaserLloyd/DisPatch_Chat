# What you get, add-ons and integrations

## What you get out of the box

- **Atlas**, a general assistant who works as soon as you give him an API key or
  point him at a local model server, with lookups built in: web and news search,
  a page fetch, weather, Wikipedia, exchange rates, the time and a calculator.
  Web search uses DuckDuckGo with no key; an Admin can pick DeepSeek, Brave Search or
  Tavily (each with its own key) or, as the Owner, your own SearXNG server instead.
- **Three first-run chats** that explain the app: one introduces Atlas, one tours
  how DisPatch works, one walks through setting up the add-ons.
- **Quick actions** on desktop: summarise, translate, fix grammar and other
  ready-made prompts, for any bot.
- **A personality for every bot.** Settings → Characters → a bot's Details → Personality has ten presets
  (Sleek assistant, Cat-girl, Warm friend, Patient tutor and more) and an editor;
  `{name}` and `{user}` in the text are filled in for each reply.
- **Profiles and roles.** Admin, User and Basic profiles, each with an optional
  PIN or password and private chats (Admins cannot open them). A User makes their
  own bots, an Admin hands a Basic profile just the household bots it needs, and
  every new profile gets its own Atlas. **DisPatch** is the shared no-PIN profile
  that locked and unsigned devices land on. There are no daily limits or budgets.
- **Thirteen themes**, eight languages, and a phone-installable PWA with push pings.
- **Pictures in chat** from an image API (MiniMax, OpenAI, xAI Grok or any
  OpenAI-compatible images endpoint) or your own image server, and reaction images.
  A bot's reaction pictures and picture set (look, moods, how many, where they come
  from, a preview and a test picture) are set up in its Details. They can come from
  any picture service; **Automatic** never uses one that bills, and a paid service fills
  a set only after a confirmation that names the count and the cost.
  **Image Studio** (an app in the rail) makes pictures on
  demand from the same provider, and the lightbox steps through every picture in
  a thread. **Change a part** paints over a spot of any picture and has only that
  spot drawn anew: by an image server that lists a workflow for it (`/v1/workflows`,
  kind `inpaint` or `edit`), or by OpenAI's picture models. The model behind a
  workflow has a licence of its own, and some allow private use only: look at it
  before you use a result for anything else.
- **One key for everything**: pick MiniMax, OpenAI or xAI, paste one key, and
  chat, pictures and (where offered) knowledge search are set up and tested.
- **Apps** you drop in as folders, and a Settings → Tools section that shows what
  is installed and what each one asks to be allowed to do.
- **Connections and characters.** One record per model server (a key is stored
  once, in your keyring or a 0600 file, never in a chat's settings), characters that
  pick a connection, a model and a personality, and a starter pack of
  general-purpose *Assistants* and an Animal Friends pack of gentle bots for small children. A User can copy a household bot into their own
  profile (its setup only, never its chats).
- **Every setting in one place**, described once (`docs/settings.md`), searchable,
  with Basic and Advanced views and a badge on anything an environment variable sets.
- **Encrypted backups** on a schedule, a restore that checks before it replaces
  anything, a redacted support bundle for bug reports, and export / erase of one
  profile's data.

- **Talking characters.** A bot with a character (one you made from its picture, or a ready animal) is shown in
  its chat, thinking while a reply is made and talking while it arrives. It has its
  place at the foot of the chat list, on a phone in the chat's header, and can be put away there
  ([characters.md](characters.md#talking-character)).

## Add-ons

- **Speaking instead of typing**: a microphone in the message box writes what you say at
  the cursor and sends nothing by itself (with the DisPatch Voice add-on).
- **Voice chat**: talk to a thread hands-free, or type on the call screen while
  replies are still spoken. The separate package
  [DisPatch_Voice](https://github.com/LaserLloyd/DisPatch_Voice); a GPU machine
  for the speech work is optional. Cloned voices belong to the profile that made
  them ([docs/voice.md](voice.md), [docs/extensions.md](extensions.md#voice)).
- **Tool packages**: a package can register more lookups for the bots through
  `register_live_tools` ([docs/extensions.md](extensions.md)).
- **Apps**: trusted packages in `apps/<id>/` with their own page, routes and bot
  ([docs/apps.md](apps.md)).
- **Settings tabs**: an add-on can add a tab of its own to Settings.

## Works with

DisPatch connects to these, all optional. Each one's status shows in
**Settings → AI & Connections → What you can connect**, and
[docs/integrations.md](integrations.md) has the setup for every one, the
alternatives, and a feature-by-feature matrix of what needs what.

| | What it adds | How it connects |
|---|---|---|
| Any AI API (MiniMax, OpenAI, xAI Grok, OpenRouter, DeepSeek, Anthropic…) | chat; pictures and embeddings where offered | Settings → AI & Connections |
| [StudioForge](https://github.com/LaserLloyd/StudioForge) | your own GPUs as an OpenAI-compatible server that loads models just in time and unloads them when idle | Settings → AI & Connections (found automatically; sends your key as a bearer token) |
| [OpenClaw](https://github.com/openclaw/openclaw) | agent bots with tools, files and long jobs | `openclaw` on PATH or its gateway |
| [DisPatch_Voice](https://github.com/LaserLloyd/DisPatch_Voice) | hands-free voice chat | an add-on package |
| [MailForge](https://github.com/LaserLloyd/MailForge) | an Emails tab for a local email assistant that never sends on its own | runs beside DisPatch |
| An MCP image server (ComfyUI-style) | pictures and pools from your own GPU | `DISPATCH_IMAGE_SERVER_URL` |
| Offline Wikipedia ([InfoForge](https://github.com/LaserLloyd/InfoForge)) | cited answers from a local Wikipedia copy; the online `wikipedia` lookup works today | `advisor.lookup` |
