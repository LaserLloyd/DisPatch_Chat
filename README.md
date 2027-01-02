# DisPatch Chat

A self-hosted chat app that puts your AI setup behind one sign-in: the model services you use, agent runtimes such as OpenClaw, a file server, and the dashboards and tools you build yourself.

[![CI](https://github.com/LaserLloyd/DisPatch_Chat/actions/workflows/ci.yml/badge.svg)](https://github.com/LaserLloyd/DisPatch_Chat/actions/workflows/ci.yml)

<img src="docs/screenshots/readme/chat.png" alt="DisPatch Chat in the Daylight theme on a desktop: bots in the left rail, four household chats with Atlas, and a meat-free dinner plan as a table with a shopping list" width="80%" />

**Current release: 4.4.0** (December 2026) · [what changed](CHANGELOG.md#440---2026-12-03). The `dev` branch and the pictures here include [changes not yet released](CHANGELOG.md#unreleased).

## Why DisPatch Chat

- One app instead of a row of browser tabs: chats with your models, agent tasks, your own dashboards and your files open in the same window, on a desktop or on your phone away from home, without opening a port to the internet.
- You pick the AI and mix freely: hosted APIs, model servers on your own GPUs and agent runtimes side by side, each bot with its own connection and model.
- Your own tools get DisPatch's sign-in: every tool page and app API sits behind the DisPatch session, and each profile opens only what it was granted.
- A household or a small team can share the install, and each person's chats and bots stay private to their profile.
- It is one process and one SQLite file. No Redis, no Postgres, no cloud account, no telemetry.

## Features

**Your own dashboards, inside the chat app.** An app is a folder with a backend, a full-page screen and, if it needs one, a bot of its own. A website (a status board, an agent runtime's own console) or a folder of pages becomes a tool with one row of settings. Tools float, dock beside the chat or fill the screen. DisPatch is their sign-in: there is no anonymous route to a tool, and you grant an app to one profile at a time. The author runs a benchmark admin console and a website statistics dashboard this way (neither is in this repository); Image Studio ships as the working example. See [docs/apps.md](docs/apps.md) and [docs/custom-tools.md](docs/custom-tools.md).

<img src="docs/screenshots/readme/tools.png" alt="The Glacier theme with a weekend chores checklist in the chat, two items ticked, and a household board of dinners, chores, savings and garden jobs docked beside it" width="80%" />

**The AI services you use, and agents that do the work.** A connection holds one model server or API key, such as MiniMax, OpenAI, xAI Grok, OpenRouter, DeepSeek, Anthropic, any other OpenAI-compatible API, or a server on your own GPUs. Each bot picks its connection, its model and its personality. Agent bots hand a task to OpenClaw, the Claude Agent SDK or a command-line program the Owner chooses, and the task's timeline, approvals and result land in the chat. For the Owner, a coding pane embeds the DeepSeek Harness web UI. See [docs/connections.md](docs/connections.md) and [docs/agents.md](docs/agents.md).

**File Server.** A drop box for files you want your bots to see. Basic profiles can only upload; Users also list and download their own files. See [docs/security.md](docs/security.md).

**Additionally:**

- Image Studio: pictures on demand from MiniMax, OpenAI, xAI Grok, Civitai or your own OpenAI-compatible image server, saved to a gallery: [docs/apps.md](docs/apps.md)
- Scripts and cron jobs post into a thread over HTTP and can ping your phone; their notices stay in their own section of the chat list: [docs/agents.md](docs/agents.md#pushing-messages-in-from-outside-the-machine-api)
- Profiles and roles (Owner, Admin, User, Basic) with optional PINs or passwords, or sign-in through your own OpenID Connect provider: [docs/accounts.md](docs/accounts.md), [docs/oidc.md](docs/oidc.md)
- A personality and avatar for every bot, reaction pictures and a starter pack of assistants: [docs/characters.md](docs/characters.md)
- Web search, weather, Wikipedia and more for the default bot; voice chat through the DisPatch Voice add-on: [docs/web-search.md](docs/web-search.md), [docs/voice.md](docs/voice.md)
- Installs as a phone or desktop web app with push notifications; thirteen themes, three text sizes, reduced motion, eight languages
- Encrypted scheduled backups and a health dashboard that says when a backup failed: [docs/backups.md](docs/backups.md), [docs/dashboard.md](docs/dashboard.md)
- Every key in one place, in Settings or with `python -m app keys list` (run from `backend/`): [docs/keys.md](docs/keys.md)

The full list: [docs/features.md](docs/features.md) and [docs/overview.md](docs/overview.md).

On a phone, the chat list and an open conversation each get the whole screen. More pictures: [docs/gallery.md](docs/gallery.md).

<img src="docs/screenshots/readme/phone.png" alt="Two phone screens: the chat list in the Daylight theme, and the chores checklist conversation in the dark Glacier theme" width="60%" />

## Quick start

```bash
git clone https://github.com/LaserLloyd/DisPatch_Chat.git
cd DisPatch_Chat
docker compose up -d
docker compose logs app | grep "SETUP TOKEN"
curl --retry 30 --retry-connrefused -s http://localhost:8765/api/health
```

Open <http://localhost:8765> and follow the setup wizard to create the first Admin account. The wizard asks for the setup token from the log if you open it from another device. Then add an API key or point DisPatch at a local model server, and Atlas, the default bot, answers.

Other install paths (Windows, Linux with uv, systemd, Raspberry Pi, macOS): [docs/install.md](docs/install.md).

To reach it from outside your home, use Tailscale first (`tailscale serve --bg 8765`), then a reverse proxy with your own domain, or a VPN tunnel: [docs/remote-access.md](docs/remote-access.md).

## Requirements

- Docker with Compose, or Python 3.12 and `uv`. No GPU and no account needed.
- A model: an API key from any OpenAI-compatible provider, or a local model server such as LM Studio, Ollama or [StudioForge](https://github.com/LaserLloyd/StudioForge).
- Works with: [DisPatch Voice](https://github.com/LaserLloyd/DisPatch_Voice), [MailForge](https://github.com/LaserLloyd/MailForge), [InfoForge](https://github.com/LaserLloyd/InfoForge). All optional; see [docs/integrations.md](docs/integrations.md).

## Documentation

| Topic | Where |
|---|---|
| Install, every platform | [docs/install.md](docs/install.md), [Docker](docs/deploy-docker.md), [Raspberry Pi](docs/deploy-raspberry-pi.md), [Windows](docs/deploy-windows.md), [bare metal](docs/deploy-bare-metal.md) |
| First run and settings | [docs/first-run.md](docs/first-run.md), [docs/settings.md](docs/settings.md), [docs/configuration.md](docs/configuration.md) |
| Models and connections | [docs/llm-providers.md](docs/llm-providers.md), [docs/connections.md](docs/connections.md) |
| API keys: where they are, setting and replacing them | [docs/keys.md](docs/keys.md) |
| Accounts and lockout recovery | [docs/accounts.md](docs/accounts.md), [commands](docs/lockout-recovery.md) |
| Security, privacy, data | [docs/security.md](docs/security.md), [SECURITY.md](SECURITY.md), [docs/privacy.md](docs/privacy.md), [docs/about.md](docs/about.md) |
| Features and add-ons | [docs/features.md](docs/features.md), [docs/overview.md](docs/overview.md), [docs/extensions.md](docs/extensions.md) |
| Screenshots | [docs/gallery.md](docs/gallery.md) |
| Development and translating | [CONTRIBUTING.md](CONTRIBUTING.md), [docs/development.md](docs/development.md), [docs/i18n.md](docs/i18n.md) |
| Changes | [CHANGELOG.md](CHANGELOG.md), [docs/whats-new.md](docs/whats-new.md) |

## How it compares

As of December 2026, from each project's own documentation.

| | DisPatch Chat | Open WebUI | LibreChat | Rocket.Chat |
|---|---|---|---|---|
| Self-hosted | Yes | Yes | Yes | Yes, also offered as cloud hosting |
| Licence | MIT-0 | BSD-3-Clause based, with a branding clause | MIT | MIT for most of the code; its `ee` directories have their own licence |
| What the server needs | One process and one SQLite file | Not found in the pages we read | MongoDB, Meilisearch and a RAG API with PostgreSQL in its default Docker Compose file | MongoDB, installed and maintained separately |
| Several users with roles | Yes: Owner, Admin, User, Basic, with private chats | Yes: roles, groups, per-resource permissions | Yes: sign-in by email, OAuth2 or LDAP | Yes: roles and permissions for a workspace |
| Any OpenAI-compatible provider | Yes | Yes | Yes | Its AI app (beta, marked Premium) takes a self-hosted model with an OpenAI-compatible deployment |
| Agent runtimes as bots | OpenClaw, the Claude Agent SDK, command-line programs; a task's timeline and approvals show in the chat | Connects outside agents such as Codex, Hermes Agent and OpenClaw through the Agent Client Protocol | Its own agents; an admin can require approval before certain tools run | Not found in the pages we read |
| Your own pages and dashboards inside it | Apps, page folders and framed websites, as windows beside the chat and behind its sign-in | Not found in the pages we read; it previews web projects and runs Python tools in the chat | Not found in the pages we read; agents render artifacts in a side panel | Apps built on its Apps-Engine, with UI Kit elements |
| Image generation | Image Studio and in-chat pictures | Yes, several providers | Yes, several providers | Not found in the pages we read |
| Extensibility | Apps that run inside the server, with their own pages and bots | Python tools, functions, MCP, OpenAPI servers | Agents and MCP tools | Marketplace apps, your own apps on its Apps-Engine, a REST API |

Open WebUI and LibreChat are the better pick when you want document search over knowledge bases, more ways to extend it, or enterprise sign-in options (LDAP, OAuth2). DisPatch is the better pick when you run your own AI setup on a box you control and want one app in front of it: your model services, your agents, your files and your own dashboards behind one sign-in, for yourself, a household or a small team, under a permissive licence.

[Rocket.Chat](https://github.com/RocketChat/Rocket.Chat) calls itself a communications platform, and [Mattermost](https://github.com/mattermost/mattermost) a collaboration platform that offers chat and workflow automation. They are the better pick when the main job is people messaging each other across a team; Mattermost's Agents also connect to local and cloud models through OpenAI-compatible APIs. DisPatch is built around each person's own chats with AI bots.

ChatGPT Business is a shared ChatGPT workspace with admin controls for users, roles and access, plus GPTs, Projects and Apps ([its overview](https://help.openai.com/en/articles/8792828-what-is-chatgpt-team)). It is the better pick when your team wants ChatGPT itself.

<!-- themeforge:start -->
## Interface

The look, the controls and some of the scripts come from [CoreForge](https://github.com/LaserLloyd/CoreForge) and are committed here, so nothing has to be downloaded. How the interface works and how to change it: [docs/UI.md](docs/UI.md).
<!-- themeforge:end -->

## License and contact

MIT No Attribution ([MIT-0](LICENSE)). Vendored libraries keep their own licences; see [docs/about.md](docs/about.md#license). Report problems through [GitHub issues](https://github.com/LaserLloyd/DisPatch_Chat/issues); security reports follow [SECURITY.md](SECURITY.md).

## Recent updates

- **2027-01-02:** A dropped connection no longer empties a chat; read and unread agree on all your devices.
- **2027-01-02:** A chest with one half in front moves as two layers; the maker shows whether a picture is a drawing or a photo, and it can be changed there.
- **2027-01-02:** Talking characters keep braces and fangs while they talk and move through a head turn; older ones say when saving again or starting over helps.
- **2027-01-02:** The character maker no longer stops at 24 pictures a day.
- **2027-01-02:** Talking characters: a wide grin talks with one mouth, shut eyes are drawn on the spot, and the maker asks about fangs or braces first.
- **2027-01-02:** The character maker can draw a talking character's faces on your own image server, free; you pick the way, and a failed face has its own retry.
- **2027-01-01:** The character maker says how long its pictures take, and says plainly when your image server is busy or was restarted.
- **2027-01-01:** A view of a talking character that is framed past the edge of its picture no longer shows a dark strip.
- **2027-01-01:** "Let it talk" in the character maker draws all of its pictures again, several at a time.
- **2027-01-01:** In the character maker you drag the frame of each view yourself, and turn what each half of a chest hangs from.
- **2027-01-01:** While a character that is shown as a whole picture thinks, its frame stands still and only the gap in it moves.
- **2027-01-01:** What lies under a character's chest can be drawn by your own image server, from a few words for what is worn there.
- **2027-01-01:** In the character maker the halves of a chest meet at a line or one lies in front of the other, each on a layer of its own, and "Try it" lets you press them right there.
- **2027-01-01:** A talking character's chest moves when it talks, breathes and turns, and reacts when it is poked with a finger or the mouse.
- **2027-01-01:** The character maker shows the face close up, turns an eye, has a preview of its own, and Edit opens everything a character has. A chest moves with the cloth over it.
- **2027-01-01:** A talking character has a Test in its bot's Details: everything it can do, one thing at a time, with a result for each and a summary.
- **2027-01-01:** A talking character has a Preview in its bot's Details, an Edit button that opens it in the maker again, and a choice of how much of the figure shows.
- **2027-01-01:** A talking character made from one picture moves its mouth when it talks; a bot's Details have the choice to keep it shut. In Image Studio every workflow can be reached again.
- **2027-01-01:** A talking character can be shown as a whole picture instead of in a circle, where a circle would cut it off. The character maker has a field for its name and lets you hear it speak.
- **2027-01-01:** A talking character's first turn of the head is smooth. In the character maker a chest can be shown to move with its own weight; it is off until you tap it.
- **2027-01-01:** Making a talking character: "Save to DisPatch" stands at the top as soon as there is something to save, also for a character from a file.
- **2027-01-01:** The interface kit is CoreForge 3.0.0 (a development build until its release), the new name of ThemeForge. The bar with Save stands at the top of what you are changing.
- **2027-01-01:** Save no longer hides at the end of a long form: change something in a bot's Details, a person, an agent or a connection and a bar with Save stays in view.
- **2027-01-01:** The talking character has a fixed place beside the chat and stays while you scroll: at the foot of the chat list, on a phone in the chat's header (tap it for a larger one). One button puts it away and the same place brings it back.
- **2027-01-01:** Your bots, Settings and Sign out are directly on the left again, on a small window or a tablet too, not behind another menu.
- **2026-12-31:** Hear what a bot writes: with an up-to-date DisPatch Voice add-on, a speaker button in the chat reads the replies aloud in the bot's voice while they arrive, and its talking character says them.
- **2026-12-31:** Talking characters move like someone who is there: they turn their head, look around, their hair swings, and the mouth goes from one shape to the next instead of jumping. In a voice chat, with an up-to-date DisPatch Voice add-on, it follows the words that are spoken. A character that was made elsewhere comes in with "Choose a file" beside "Make one" (Settings, Characters, Details).

  <img src="docs/screenshots/readme/talking-character.png" alt="A chat with the made-up bot Nova: a drawn girl with purple hair speaks in a round picture above the message column while the reply about a pear cake arrives" width="720">
- **2026-12-31:** The interface kit is on its release 2.6.2. When the last file of a message is taken away, one can go on typing at once.
- **2026-12-31:** The message box got better with files: they upload while you go on writing, with progress and "try again", and stay with their chat when you look into another one. Type / for the quick actions and @ for an agent.
- **2026-12-31:** Speak into the message box instead of typing: a microphone beside Send, with an up-to-date DisPatch Voice add-on. The words appear while you talk and go in at the cursor; you send them yourself.
- **2026-12-31:** Change one part of a picture in Image Studio: press "Change a part" on any picture (or upload one), paint over the spot and say what should be there. Only that spot is drawn anew, the rest stays exactly as it was, and you can hold before and after against each other and go on from the result. It needs an image server with a workflow for it, or OpenAI.
- **2026-12-31:** Restarting DisPatch no longer waits while it draws spare pictures.
- **2026-12-31:** When an agent asks for permission, the card shows everything it wants to do, and a change to a file as a before and after. You can say no and tell the agent why. Formulas in messages are drawn as formulas, while the reply arrives too, and prices like $5 stay prices.
- **2026-12-31:** Image Studio shows its pictures in a new grid: choose several to send or download together, compare two with a divider, and cut a bot's avatar with zoom, turn and light. The reference picture can be edited first.
- **2026-12-31:** Settings, Appearance has new theme cards you can try on before choosing, a theme made from a colour of your own, separate day and night themes, and reading settings (text size, spacing, font, density, contrast, motion). The talking character maker now finds the face in your picture by itself, on your device, and a chat character thinks, works and talks along with the reply.
- **2026-12-31:** What a model thinks before it answers is shown in a box above the reply, folded to one line with its time when it is done (Settings, Appearance, Thinking), and each bot can have its own text style: standard, role play, or your own rules.
- **2026-12-30:** Messages are drawn by the shared interface kit: a long reply is formatted to its end, and tables, pictures and code take shape while the answer is still arriving.
- **2026-12-30:** Every file opens in the same full-screen viewer as the chat pictures, with the same keys, zoom and buttons: on the File Server page a text file, a song, a video or a picture opens in place (arrows step through the list), and an Admin's local files do too. A PDF can be read there instead of only downloaded, and the eye on a document in a chat opens the same viewer.
- **2026-12-30:** After an update, a browser that already had DisPatch open loads every changed file fresh, so it can no longer start with a mix of old and new ones. The menus, viewer and talking characters are on the newest shared interface kit (ThemeForge 2.4.4).
- **2026-12-27:** Image Studio in a window of its own now follows your sign-in. Come back to it and it stays covered until DisPatch has checked who you are; lock DisPatch in another tab and the Studio window closes its pictures too and asks for the sign-in where one is needed.
- **2026-12-27:** Bots can come alive. Make a talking character from a bot's picture in Settings, by hand or, if you wish, with help from a picture service; the Animal Friends have theirs already. In the chat it looks around, listens while you type, thinks while the reply is made and talks while it arrives. It stays out of the way of what you are reading, and one press on the picture at the top of the chat hides it.
- **2026-12-26:** Menus, the command palette, the picture viewer, file choosing and the line that says what a reply is doing now come from the same shared interface kit as the rest of the app, so they look and behave alike on desktop and phone. A menu, the palette or an open picture closes when the app locks. Add-ons can bring their own model files.
- **2026-12-24:** Moving the data folder is safer: coding jobs and agent calls no longer inherit its path, the nightly script follows `DISPATCH_DATA_DIR`, and a `.live-data` file in it keeps test runs out.
- **2026-12-24:** Settings is easier to find your way in, the conversation sits in a centred column on a wide screen, and the empty chat screen offers your bots.
- **2026-12-24:** Pictures with spaces, brackets, plus signs or non-Latin letters in their names are no longer cleaned up while a chat shows them, and files dropped into the File Server folder (sub-folders too) are added to its list instead of being binned.
- **2026-12-24:** New pictures of the app as it is now (desktop and phone, light and dark, a tool docked beside a chat), and the feature list brought up to date.
- **2026-12-24:** On a shared GPU server, what you are using comes first. Refilling the picture sets makes room by unloading idle background models only, and keeps the one a direct chat is using. A picture you asked for in a chat starts before background ones.
- **2026-12-23:** A failed reply says why and keeps its Retry button, also after a reload. Settings shows when a scheduled backup failed or the bot list is damaged, the setup wizard ends with three safety offers, and a PIN with letters can be typed on a phone.

Older changes are in the [changelog](CHANGELOG.md).
