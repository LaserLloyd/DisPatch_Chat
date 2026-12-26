# What's new

Every release is in [CHANGELOG.md](../CHANGELOG.md). Older summaries from the README:

## Coming in the next release

Changes on phones you will notice, listed as they land:

- **A bot can have a talking character,** and shows it in its chat: it waits, thinks while the reply is made and
  talks while it arrives. Press the picture at the top of the chat to hide or show it (the picture itself is now
  **Show picture** in the ⋯ menu), or turn it off under Settings -> Appearance.
- **An open chat uses the whole phone screen.** The Bots / Chats / New chat bar hides while you are in a
  conversation; Back takes you to the list, where it is. Tools & more moved into the chat's ⋯ menu.
- **On a phone or tablet, Enter starts a new line;** the Send button sends, and so does Ctrl+Enter (⌘+Enter on an
  iPad) on a keyboard. With a mouse or trackpad, Enter sends as before.
- **While a bot answers, Stop takes the Send button's place,** and a line beside the bot says what it is doing
  ("Working…", "Using web search…"). Stop now also stops the bots that answer directly (an API or advisor
  bot, Atlas for one), keeping what they had written, and says "Reply stopped."
- **Tap a message to show its Copy and ⋯ buttons; ⋯ opens everything you can do with it** (Copy, 👍 👎, Reply,
  Edit, Delete…) in a sheet at the bottom of the screen. The newest reply always has them. Press and hold selects
  text, as in any app. A chat you have not read opens at a "New messages" line, and a run of messages shows its
  time once.
- **A new chat you leave without writing in no longer stays in the list** as "No messages yet". It comes back
  with its first message. Searching finds the same words once per chat, with "N more like this", and a kids'
  profile shows a small "Kids" label in the chat header.
- **On a phone with DisPatch installed, press and hold its icon** for New chat and Search. The icon shows how
  many chats are waiting for you, the app reconnects as soon as you come back to it, and after an update it says
  "DisPatch was updated."
- **Four themes look a little different:** Glacier, Midnight Gold and Forest colour their main buttons, Paper's
  accent is ink blue, and buttons and boxes are a little taller and easier to tap.
- **Tablets show your chats and the conversation side by side.** Tap the bot's name at the top of the
  chat list to switch bots or reach Settings. On a computer, Settings, Switch profile and Sign out are
  now in the menu of your profile picture at the foot of the bar.
- **Delete and rename questions have a fresh look,** and on a phone they rise from the bottom of the screen
  where your thumb is. Delete starts on Cancel, so a stray Enter keeps the chat.
- **Bigger text and less motion, per device:** Settings → Appearance → Text size (Standard, Large, Larger) and
  Motion (Reduce turns off the sliding and fading). Notes in a reply (Note, Tip, Warning…) are easier to read on
  the light themes.
- **Give any of your bots a picture from its Details,** agent bots included: Settings → Characters → the bot →
  Details → Picture has Upload picture (you place the square over the face) and Remove picture.
- **Pictures open in one viewer everywhere,** in a chat and in Image Studio, also when Studio is in its own
  window. Swipe sideways (the picture follows your finger) or use the arrows to go to the next one; pinch,
  double-tap or the mouse wheel to zoom. Swipe up, or scroll down past the picture, for its options: Studio's
  Send to chat, Set as avatar and Use as reference are there, with Copy prompt and Download. Pull the picture
  down, press Back or Esc to close.
- **Image Studio can send a prompt longer than the picture service takes.** Over the limit, a note says
  what that service will do with the extra text (MiniMax uses the first 1,500 characters) and a "Send
  anyway" box appears; tick it to send. Image Studio still sends at most 4,000 characters.
- **Regenerate, then Stop, brings the old reply back.** It used to be gone. Regenerate and Edit also work on Atlas and
  on every bot you make in the app.
- **A chat tells you when an answer was cut off:** at the length limit, by a lost connection, or because DisPatch
  restarted before it could answer. When an AI service has a problem, the message says what to do instead of naming keys.
- **A question that got no answer keeps its Retry button,** also after you reload the page, or when DisPatch restarted while it was
  answering.
- **Signing in on a phone with a PIN that has letters:** tap "My PIN has letters" under the field.
- **The setup wizard ends with three offers** (remember devices, daily encrypted backups, only known addresses). Nothing
  changes unless you tick it.

## What's new in 4.4

Settings rebuilt to one standard, pictures from the service you choose, and the Job Board
moved out of DisPatch. The full list, with the upgrade notes, is in the
[changelog](../CHANGELOG.md#440---2026-12-03).

- **Settings follow one standard:** the same rows, switches and cards on every page, at
  every width. Add-on panes can use the same builders (`shell.ui`, [docs/extensions.md](extensions.md)).
- **What is set up:** AI & Connections opens with each job (chat, pictures, reaction and
  avatar pictures, web search, voice and more), the service doing it and where to change it.
- **Web search providers:** DuckDuckGo with no key by default, or DeepSeek, Brave Search,
  Tavily or your own SearXNG server ([docs/web-search.md](web-search.md)).
- **Reaction and avatar pictures from any picture service,** per household or per bot; a
  service that may bill asks first. Picture spending has no limits until you set some.
- **Tools and Help tabs** in Settings; Help puts Tailscale first for reaching DisPatch from
  anywhere ([docs/remote-access.md](remote-access.md)).
- **Characters:** Move or Clone a bot to the household, and a Who gets which grid.
- **Image Studio** speaks the image server's web API (render settings, server options with
  per-profile pins), keeps your form per profile, and adds Civitai.
- **Tool windows:** apps and tools float, dock beside the chat or fill the screen, and shrink
  to pills. **Lock and resume:** a lock keeps the session for a limited time (12 hours unless the install sets another value).
- **For app authors:** `ctx.on_startup` and `ctx.add_maintenance_step` ([docs/apps.md](apps.md)).
  The Job Board is no longer shipped with DisPatch.

## What's new in 4.3

Security fixes from the 3.0 review, agent schedules, and outside sign-in. The full list,
with the upgrade notes, is in the [changelog](../CHANGELOG.md#430---2026-11-01).

- **Only the Owner runs host-level things.** The Owner is the first, protected Admin. Other
  Admins still run the household (People, Characters, backups, network, plugins), but the
  coding harness, the local file viewer, agent shell and file tools, server environment
  keys on connections, outside sign-in and showing the backup recovery key are the Owner's
  alone. An install with one Admin sees no change. The table is in
  [docs/security.md](security.md#what-only-the-owner-can-do).
- **Safer sign-in.** An install nobody has claimed answers only a browser on the same
  computer. One throttle covers every PIN and password, and your own remembered device can
  still sign in while someone else is guessing. Forwarded headers are believed only from
  a proxy you name (`trusted_proxies`, `DISPATCH_TRUSTED_PROXIES`). A brand-new install
  asks programs on the same computer for the API key too.
- **Agent schedules.** Tasks → Schedules repeats a task every N minutes, every day or every
  week ([docs/agents.md](agents.md#schedules)).
- **Agent limits by default.** Each agent task gets $2.00 and 60 turns, and $10.00 per agent
  per day, unless the agent has its own limits. Chat turns are never limited by them. An
  approval nobody answers in 30 minutes is a No.
- **Shell commands that may run without asking:** a per-agent list of command prefixes
  (only the Owner adds to it). Every file path an agent touches must be inside its working
  folder.
- **Animal Friends starter pack and an Add-a-pack dialog:** eight gentle animal bots for small children, each with a picture and a voice; pick which bots to add, or add all (Settings → Characters → Household).
- **Two new agent backends,** both off until set up: command-line programs the Owner
  chooses, and Claude Managed Agents (not verified against the live service).
- **Outside sign-in** (OpenID Connect), off by default: link a profile to an account at
  your own identity provider ([docs/oidc.md](oidc.md)).
- **Backups** carry every stored key, a restore lists the keys you must type again, and the
  Owner can show the generated recovery key again.
- **Characters → Mine keeps your order:** drag a bot by its grip or use Move up / Move down.
  Settings links (`#settings/<section>`) open Settings at that place.
- A Windows installer (built on Windows runners), a read-only container root with `HOME`
  on the data volume, and an optional Claude Agent build (`AGENTS_CLAUDE=1`).

## What's new in 4.2

One owner per bot. The full list is in the [changelog](../CHANGELOG.md#420---2026-10-26).

- **Every bot has one owner.** Nobody shares a bot, or its chats, with another profile.
  Agent bots belong to the Owner.
- **Household bots are templates.** Nobody chats with the household version. Each profile
  it is given to gets its own copy, which follows the household version except for what
  that person changed; **Reset to household version** puts it back.
- **Characters has its own page** (Settings → Characters): **Mine** for your own bots and
  **Household** for Admins, with **Who can use it**, **Share with household** and **Stop
  sharing**.
- `GET /api/health/invariants` checks the data rules at every start.
- A resizable Settings window, and Image Studio with newest first, delete by age and
  several generations at once.

## What's new in 4.1

Managed bots. The full list is in the [changelog](../CHANGELOG.md#410--2026-10-25).

- **A household bot keeps its copies up to date:** name, picture, personality, quick
  actions and lookups follow it, except what a copy's owner changed. Atlas ships this way,
  with its guide chats.
- Deleting your Atlas and adding it back gives a real Atlas again, guide chats included.

## What's new in 4.0

Chat-first profiles. The full list is in the [changelog](../CHANGELOG.md#400--2026-10-23).

- **Three roles: Admin, User, Basic.** The first Admin is protected (it cannot be demoted or
  deleted). A User makes their own bots (by hand or described to an AI), copies household
  bots and picks backends from the connections an Admin allows. A Basic profile gets only the
  household bots an Admin adds. PINs and passwords are optional.
- **Private chats.** A chat belongs to the profile it was had in; other profiles, Admins
  included, cannot open it in the app. The exception is the shared **DisPatch** profile.
- **DisPatch, the shared default profile.** Locked and unsigned devices land on it (or on
  the profile list, if you choose that). A profile button switches to your own profile.
  A sign-in popup says what is shared and what is private.
- **Every new profile gets its own Atlas**, and **Reset to default** (Settings → You →
  Account) wipes a profile's bots and chats and starts it over.
- **Copying bots** copies setup only (name, picture, personality, voice, backend), never
  chats. API keys are household connections that every profile's bots may use.
- **Per-profile voice clones** with DisPatch Voice 1.6 or later.
- **No Restricted tier, no Safe Mode, no supervision, no daily limits.** A check for
  two image hard lines (adult-only depictions; no sexual imagery of real, identifiable people) is included and
  off by default; see [docs/security.md](security.md#image-generation-hard-lines).
- **Built for a year of use.** A daily maintenance task prunes old activity rows, tidies the
  database and the disk, and an Admin setting keeps generated images forever (the default)
  or for N months ([docs/maintenance.md](maintenance.md)).
- A new icon set (ThemeForge 2.0).

## What's new in 3.1

- **Accounts from the command line, and a way back in.** `python -m app users list | add | passwd | delete`,
  `admin reset` and `token show | rotate` work on the data directory, locally or with
  `docker compose exec app ...`; a `RESET_LOGIN` file or `DISPATCH_RESET_OWNER` is read once at start for
  someone who only has the files. A running server follows a command-line change within a second. See
  [Accounts and lockout recovery](lockout-recovery.md).

## What's new in 3.0

- **Closed until it has an owner.** A fresh install answers only the machine it runs on until
  an owner exists; any other machine finishes setup only with the one-time setup token printed
  in the server log (`docker compose logs app` in Docker). An install that already has a PIN is
  unaffected.
- **Profiles and roles.** Owner, Admin, Member and Restricted replaced "PIN or Safe Mode" (4.0
  renamed them Admin, User and Basic and removed the limited tier). Each profile has its own PIN or
  password and session timeout, and every route declares the permission it needs.
- **One settings store.** Every user-facing setting is described once (64 documented keys, see
  [docs/settings.md](settings.md)), kept in `chats.db`, overridable by environment variable
  and editable in its **Settings** section (or found with the search box) or over `GET`/`PATCH /api/settings`.
- **Connections.** One record per model server, keys in the secret store, an actionable **Test**
  and **Find servers**. StudioForge is recognised automatically and sent its bearer key
  ([docs/connections.md](connections.md)).
- **Agents and tasks.** Owners and Admins publish configured agents (OpenClaw or Claude Agent);
  people dispatch tasks with a live timeline, approvals for destructive tools, budgets and an
  audit row ([docs/agents.md](agents.md)).
- **Backups you can trust.** Scheduled encrypted archives (AES-256-GCM), a restore that checks
  first, and an automatic backup plus `--dry-run` before any database migration
  ([docs/backups.md](backups.md)).
- **A Docker stack.** `deploy/compose/stack.yml` runs DisPatch with StudioForge, and optionally
  InfoForge, on one private network ([docs/deploy/stack.md](deploy/stack.md)).
- **The first-run wizard and settings are driveable over the API** (`/api/wizard/*`,
  `/api/people*`, `/api/settings`), and the backend now runs on native Windows. The full list,
  with the breaking changes, is in [CHANGELOG.md](../CHANGELOG.md).

## What's new in 2.3

- **A default bot that just needs a key.** Atlas is the new first bot: a direct-API
  assistant with lookups. Two chats on first run explain Atlas and the app.
- **Connect an AI now connects a bot.** The AI models tab writes the provider into
  Atlas (or any direct-API bot, or a new one); the Bots tab can add, edit and
  remove bots.
- **Quick actions** on desktop, and a **Plugins tab** with room for add-ons' own
  Settings tabs. Settings is reordered by how often you use each tab.
- **Tool packages**: add-ons can register their own lookups.
- **2.3.4, voice on locked devices:** a limited-tier device could talk to a `safe` bot
  by voice (gone in 4.0, along with the tier: every profile with `use_voice` can call
  the bots it may use).
- **2.3.6, Personality:** a preset picker and prompt editor per bot, in
  Settings → Characters (ten presets in `backend/app/personas/`).
- **2.3.7, integrations:** pictures from MiniMax, OpenAI or xAI Grok; one key
  sets up chat and pictures together; a *Works with DisPatch* catalog in
  Settings → Plugins & Apps; a "Set up add-ons" guide chat; see
  [docs/integrations.md](integrations.md).
- **2.3.8:** Settings is laid out for a 360px phone.
- **2.3.9, pictures:** Image Studio, and a lightbox gallery with arrow keys, side
  buttons and swipe.
- **2.4.0, hide on unlocked devices:** a bot could be kept off the rail; 4.0 keeps the idea as
  an Admin's `hidden` switch (display only).
- Web Push pings, real streaming for legacy `api:` bots and advisors
  arrived on the way; the [changelog](../CHANGELOG.md) has all of it.

## What's new in 2.2

- **Voice chat is an add-on.** Talking to a thread hands-free now lives in a
  separate MIT package, [DisPatch Voice](https://github.com/LaserLloyd/DisPatch_Voice):
  DisPatch itself ships no speech code and installs no speech software.
  Without the add-on, Settings → Voice explains what voice chat is and gives
  the three commands to add it (install, fetch the models, restart — then
  **Check again**). See [docs/extensions.md](extensions.md#voice).
- **An extension host** any add-on can plug into: discovered through a Python
  entry point, version-checked, and handed a small context (thread turns, a
  gated websocket, its own frontend assets, tools rows, per-bot fields) while
  every security gate stays in DisPatch. A broken add-on is a state in
  Settings, never a failed boot. See [docs/extensions.md](extensions.md).
- **Upgrading with voice in use:** install the add-on (or add
  `--with-editable` to your `uv run` line, with `--offline` and
  `--ws-max-size 262144`), warm it once, restart. The old
  `uv run --group voice` line still boots. Details in the
  [changelog](../CHANGELOG.md).

## What's new in 2.1

- **Advisor bots.** A bot with an `advisor:` block answers straight from a model
  API with real token streaming and a cloud-then-local fallback chain, knows you
  from a folder of Markdown notes (keyword plus optional embedding search), and
  hands work to your agents: research runs automatically, actions wait for a
  Send tap. Reports are saved back into the notes and a nightly digest keeps
  its memory current. See [docs/advisor.md](advisor.md).
- **Voice ("Drive mode" in 2.1).** Talk to a thread hands-free: DisPatch
  hears when you have finished, transcribes on the CPU, sends it like a typed
  message, and reads the reply back as it streams. Since 2.2 this is the
  separate DisPatch Voice add-on — see [What's new in 2.2](#whats-new-in-22).

## What's new in 2.0

2.0.0 is the first tagged release and rolls up everything since the August
1.0.0 tree. The headlines (the full list is in the [changelog](../CHANGELOG.md)):

- **Replies arrive live and are never dropped.** Turns go over the gateway's
  open socket (about a second faster per reply), text streams as the model
  writes it, a Stop button aborts a run, and every accepted run is settled even
  across a restart.
- **A real conversation toolkit.** Regenerate with alternates, edit-and-rerun,
  quote/reply, thumbs, per-thread model and thinking overrides, a context meter,
  drafts and an offline outbox.
- **Tools and apps.** Embed your own projects as switchable panels — a static
  folder, a URL, or a trusted app package with its own backend, UI and bot —
  from one Tools button.
- **Ten themes** from a shared theme package, replacing the light/dark switch.
- **Local viewer, image jobs, checklist tables, calmer message rows**, and
  machine notices that collapse to one muted line.
- **Removed:** the coding-terminal pane. The
  licence is **MIT-0** (MIT from 2026-08-30, MIT-0 from the 4.3.0 release; it was AGPL-3.0 before).
