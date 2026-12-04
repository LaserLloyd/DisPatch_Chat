# DisPatch Chat

A self-hosted chat app for a household or small team: everyone gets their own profile and their own AI bots, and it works with any OpenAI-compatible model provider, hosted or local.

[![CI](https://github.com/LaserLloyd/DisPatch_Chat/actions/workflows/ci.yml/badge.svg)](https://github.com/LaserLloyd/DisPatch_Chat/actions/workflows/ci.yml)

<img src="docs/screenshots/readme/chat.png" alt="DisPatch Chat on the Glacier theme: a conversation with Atlas, the default bot, planning dinners for the week" width="80%" />

**Current release: 4.4.0** (December 2026) · [what changed](CHANGELOG.md#440---2026-12-03)

## Why DisPatch Chat

- Your family or team shares one install, and each person's chats and bots stay private to their profile.
- You pick the AI: a hosted API, a model server on your own GPU, or both. Switching is a settings change.
- It is one process and one SQLite file. No Redis, no Postgres, no cloud account, no telemetry.
- You can reach it from your phone, away from home, without opening a port to the internet.

## Features

**Custom Apps.** Build your own tools and run them inside the chat app. An app is a folder with a backend, a full-page screen in the Tools rail and, if it needs one, a bot of its own. Simpler shortcuts, page folders and URLs are also supported. See [docs/apps.md](docs/apps.md) and [docs/custom-tools.md](docs/custom-tools.md).

**Image Studio.** An app that makes pictures on demand from MiniMax, OpenAI, xAI Grok, Civitai or your own OpenAI-compatible image server. The form is saved per profile and every picture lands in a gallery. See [docs/apps.md](docs/apps.md).

**File Server.** A drop box for files you want your bots to see. Basic profiles can only upload; Users also list and download their own files. See [docs/security.md](docs/security.md).

**Additionally:**

- Profiles and roles (Owner, Admin, User, Basic) with optional PINs or passwords: [docs/accounts.md](docs/accounts.md)
- A personality and avatar for every bot, reaction pictures, and a starter pack of assistants: [docs/characters.md](docs/characters.md)
- Web search, weather, Wikipedia and more built in for the default bot: [docs/web-search.md](docs/web-search.md)
- Voice chat through the DisPatch Voice add-on: [docs/voice.md](docs/voice.md)
- Installs as a phone or desktop web app, with push notifications; thirteen themes, eight languages
- Encrypted scheduled backups and a health dashboard: [docs/backups.md](docs/backups.md)
- Agent bots with tasks and approval cards: [docs/agents.md](docs/agents.md)
- The full list: [docs/features.md](docs/features.md) and [docs/overview.md](docs/overview.md)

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
| Several users with roles | Yes: Owner, Admin, User, Basic, with private chats | Yes: roles, groups, per-resource permissions | Yes: sign-in by email, OAuth2 or LDAP | Yes: roles and permissions for a workspace |
| Any OpenAI-compatible provider | Yes | Yes | Yes | Its AI app (beta, marked Premium) takes a self-hosted model with an OpenAI-compatible deployment |
| Image generation | Image Studio and in-chat pictures | Yes, several providers | Yes, several providers | Not found in the pages we read |
| Extensibility | Apps that run inside the server, with their own pages and bots | Python tools, functions, MCP, OpenAPI servers | Agents and MCP tools | Marketplace apps, your own apps on its Apps-Engine, a REST API |

Open WebUI and LibreChat are the better pick when you want document search over knowledge bases, more ways to extend it, or enterprise sign-in options (LDAP, OAuth2). DisPatch is the better pick when the users are one household or a small team on a box you control, and you want per-person private bots and a permissive licence.

[Rocket.Chat](https://github.com/RocketChat/Rocket.Chat) calls itself a communications platform, and [Mattermost](https://github.com/mattermost/mattermost) a collaboration platform that offers chat and workflow automation. They are the better pick when the main job is people messaging each other across a team; Mattermost's Agents also connect to local and cloud models through OpenAI-compatible APIs. DisPatch is built around each person's own chats with AI bots.

ChatGPT Business is a shared ChatGPT workspace with admin controls for users, roles and access, plus GPTs, Projects and Apps ([its overview](https://help.openai.com/en/articles/8792828-what-is-chatgpt-team)). It is the better pick when your team wants ChatGPT itself.

## License and contact

MIT No Attribution ([MIT-0](LICENSE)). Vendored libraries keep their own licences; see [docs/about.md](docs/about.md#license). Report problems through [GitHub issues](https://github.com/LaserLloyd/DisPatch_Chat/issues); security reports follow [SECURITY.md](SECURITY.md).
