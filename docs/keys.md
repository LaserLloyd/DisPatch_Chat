# Keys: where they are, and how to set, test or replace one

DisPatch holds two kinds of key: one of its own, which scripts and agents show to DisPatch, and the ones it
shows to other services. This page says where each is kept and the quickest way to change it. In the app only an Admin
sees these pages, and a stored key is never shown again.

| Key | What uses it | Set or replace it in the app | Kept in |
| --- | --- | --- | --- |
| Connection keys (OpenAI, Anthropic, OpenRouter, DeepSeek, StudioForge, ...) | the bots on that connection | Settings → AI & Connections | the secret store |
| Claude Agent (Anthropic Console key) | agent bots on the Claude Agent backend | Settings → AI & Connections → Agents | the secret store |
| Image generation | pictures from an online provider | Settings → AI & Connections → Pictures (Civitai: Other keys) | `image.yaml` (Civitai: the secret store) |
| Brave Search, Tavily | web search | Settings → AI & Connections → Web search | the secret store |
| Backup passphrase | the encrypted archives | Settings → System → Encrypted backups | the secret store (keep your own copy) |
| Outside sign-in client secret | [OpenID Connect sign-in](oidc.md) | Settings → System → Outside sign-in | the secret store |
| **The machine API key** (`X-API-Key`; "Access key" in the app) | OpenClaw, crons and scripts calling DisPatch | Settings → AI & Connections → Access for programs | `security.yaml` |

**The secret store** is the system keyring when there is a usable one, otherwise `agents/secrets.json` in the
[data folder](configuration.md#where-your-data-lives), readable by the account DisPatch runs as and nobody else.
`DISPATCH_SECRET_STORE=file` always uses the file. An add-on keeps its own keys in `ext/<id>/secrets.json`. None of these files
belongs in a repository or a chat; what a backup holds is in [backups.md](backups.md).

A key saved with the older **Connect an AI** form sits in `config.yaml` beside its bot until DisPatch next starts, which
moves it into the secret store.

## From the command line

Run these on the computer DisPatch lives on, from `backend/` (in Docker: `docker compose exec app python -m app ...`). A running
DisPatch uses a new key from the next request on.

```bash
python -m app keys list                     # every key: set or not, its last four characters, where it is kept
python -m app keys set <name>               # asks for the value; replaces an old one
python -m app keys test connection.<id>     # asks the service whether the key works
python -m app keys remove <name>            # asks first
python -m app token rotate                  # a new machine API key; the old one stops at once
python -m app token rotate --keep-old-hours 24
```

`<name>` is what `keys list` prints, for example `connection.openai` or `setting.tools.search_brave_key`. The value is never an
argument, because it would stay in the shell history: type it at the prompt, or pass `--password-stdin` or
`--password-env VAR`.

`--keep-old-hours` (at most 168) leaves the replaced machine key working for that long, so you can change your scripts one by
one. DisPatch keeps only its hash. Do not use it for a key that leaked.

## When a key is missing or refused

The bot that needed it says so in the chat, and Settings → AI & Connections shows the last test's result on the
connection. Everything else goes on working. "The key could not be saved or removed" means DisPatch could not write to its data
folder: check the free space and the folder's owner.
