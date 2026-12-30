# Connect an AI — direct LLM providers

The other way to get replies in DisPatch Chat. Where [agents.md](agents.md) describes
an agent *runtime* on the same machine, this page describes pointing a bot
straight at a model provider's HTTP API — LM Studio on the same box, OpenAI,
Anthropic, or anything OpenAI-compatible.

Nothing is installed and no CLI is involved. Two fields and you have an
assistant.

## The two-step version

1. Sign in as an Admin and open **⚙ Settings → AI & Connections**. Press **Add a
   service** under **Services** (or **Use one service for everything**).
2. Pick a provider, paste a key if it needs one (or enter a local server's
   address), press **Test**, pick a model from the list it returns, and **Save**.
3. In **Settings → Characters**, open the bot's **Details** (Atlas, or any other
   direct-API bot) and choose that connection. A **Lookups** switch in the same
   Details turns the bot's web, weather and other lookups on or off.

The bot keeps its threads and history; choosing another connection later updates
its `advisor:` block in `config.yaml` and leaves its other settings alone.

Since 2.3 this is the *direct-API* backend, the same one described in
[advisor.md](advisor.md), so a connected bot streams, can use lookups and can
take a second provider as a fallback. The older `api:` block described in the
rest of this page still works for bots that already have one.

## What you get, and what you do not

A connected provider gives you a **conversational assistant**. It sees the
recent messages in the thread and replies. A direct-API bot can also use the
built-in read-only lookups (search, weather, a page, and so on); a legacy `api:`
bot cannot.

It is not an agent. There is no file access, no shell, no ability to
act on your machine — and no attachments or images sent to the model (v1). If
you want a thing that can *do* something, you want an agent backend
([agents.md](agents.md)); if you want something to talk to, this is simpler,
safer, and works everywhere DisPatch works.

## Providers

| Provider | Base URL | Key | Notes |
|---|---|---|---|
| **LM Studio** | `http://127.0.0.1:1234/v1` | none | Start its local server first |
| **Ollama** | `http://127.0.0.1:11434/v1` | none | Must be running; models are whatever you have pulled |
| **Local server (llama.cpp / StudioForge)** | `http://127.0.0.1:8080/v1` | none | llama.cpp's `llama-server` (port 8080), or [StudioForge](https://github.com/LaserLloyd/StudioForge) (port 1234), which loads models just in time and unloads them when idle |
| **OpenAI** | `https://api.openai.com/v1` | `OPENAI_API_KEY` | |
| **Anthropic (Claude)** | `https://api.anthropic.com` | `ANTHROPIC_API_KEY` | Uses the official `anthropic` SDK, not raw HTTP; suggested `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5` |
| **DeepSeek** | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` | Suggested `deepseek-flash` (the id `GET /v1/models` lists) |
| **Groq** | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` | |
| **OpenRouter** | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | One key, many models |
| **Mistral** | `https://api.mistral.ai/v1` | `MISTRAL_API_KEY` | |
| **xAI (Grok)** | `https://api.x.ai/v1` | `XAI_API_KEY` | Suggested model `grok-4.7` |
| **MiniMax** | `https://api.minimax.io/v1` | `MINIMAX_API_KEY` | `MiniMax-M3.1-Flash`, `MiniMax-M4` or `DeepSeek-Flash` (DeepSeek V4.1-Flash-1214 on the same plan); reasoning comes back separately and is shown in a box above the reply; one key also draws pictures |
| **Together AI** | `https://api.together.xyz/v1` | `TOGETHER_API_KEY` | |
| **Custom** | you supply it | optional | Anything speaking OpenAI's `/chat/completions` |

For pictures, embeddings and the one-key setup that configures them together,
see [integrations.md](integrations.md).

The Base URL column is the default the panel pre-fills. It is editable for every
provider — a proxy or a self-hosted gateway in front of a vendor is a normal
thing to have, and the app should not argue with you about it.

### The local ones (LM Studio, Ollama)

No key, no account, nothing leaves the machine. The one thing that catches
people out is that **the server has to already be running**:

- **LM Studio** — open it, go to the *Developer* / local-server tab, start the
  server, and load a model. `Test connection` lists whatever is loaded.
- **Ollama** — `ollama serve` (usually already running), and `ollama pull
  <model>` for anything you want to use. `Test connection` lists what you have
  pulled.

If DisPatch is in a container and the model server is on the host,
`127.0.0.1` inside the container is the container. Use the host's LAN address,
or `host.docker.internal` where your runtime provides it.

### Custom / OpenAI-compatible

Point it at any server implementing `POST {base_url}/chat/completions`. That is
llama.cpp's server, vLLM, LocalAI, text-generation-webui's OpenAI extension, a
corporate gateway, and most smaller vendors.

Two things to know:

- The base URL usually ends in `/v1`. Pointing at the web UI's address instead
  of the API's is the single most common mistake, and `Test connection` says so
  explicitly when it happens.
- `GET {base_url}/models` is optional in that ecosystem. If your server does not
  implement it, type the model name into the field yourself — `Test connection`
  then verifies the chat endpoint directly instead, and tells you if that fails.

## Where the API key is stored

In **`config.yaml` in the data directory** (`~/.local/share/local-chat` by
default, `/data` in the container images). A bot connected from Settings → AI &
Connections holds it in its `advisor.providers` list (same fields, same rules); the
example below shows a legacy `api` block:

```yaml
- id: llm-openai
  name: OpenAI
  emoji: 🟢
  model_hint: gpt-4o-mini
  order: 2
  api:
    provider: openai
    base_url: https://api.openai.com/v1
    model: gpt-4o-mini
    api_key: sk-…
```

**Every writer chmods that file to `0600`** — owner read/write only — because it
can hold credentials. Be aware of what that does and does not buy you:

- It stops other *users* on the box reading your key.
- It does **not** encrypt anything. Anyone with your account, or root, or a copy
  of your backups, has the key. That is the same trust boundary as the rest of
  DisPatch (see [security.md](security.md)) — your host is the boundary.
- Back the data directory up as a secret. If you sync it somewhere, the key goes
  with it.

The key is never returned by any endpoint. The API reports `has_key: true` and
nothing else, and `/api/bots` — which every signed-in profile can read — carries only
the provider *id*, not the URL and not the credential.

### Keeping the key out of the file: `api_key_env`

Put the name of an environment variable in the **"…or read it from an
environment variable"** field instead of pasting a key. DisPatch then reads the
key from the process environment at call time and writes no secret to disk:

```yaml
  api:
    provider: openai
    base_url: https://api.openai.com/v1
    model: gpt-4o-mini
    api_key_env: OPENAI_API_KEY
```

Set the variable wherever the service gets its environment — `.env` for Docker
Compose, `Environment=` or `EnvironmentFile=` in the systemd unit.

**If both are set, the environment variable wins.** An operator who configured
both has said which one they trust, and it is not the one on disk.

## Access control

The setup panel and all three routes behind it (`/api/llm/providers`,
`/api/llm/test`, `/api/llm/connect`) are **Admin-only** (`manage_connections`) — another role never sees
Settings → AI & Connections and gets a 403 if it constructs the request by hand. Setting up a
provider spends money and writes a credential; it belongs on the same side of the door
as the dashboard and the harness pane. The key is a household connection: every
profile's bots may use it (an Admin can narrow which connections a profile's own bots
may pick), and nobody but an Admin sees it.

A newly connected household bot is available to Users by default and to a Basic profile
only once an Admin adds it to that profile's household list (Settings → People & Access).
Decide deliberately: anyone who can use the bot spends your tokens.

## Configuration reference

Everything the `api` block accepts:

| Field | Required | Meaning |
|---|---|---|
| `provider` | yes | One of the ids above (`openai`, `anthropic`, `lmstudio`, `custom`, …) |
| `model` | yes | The model id sent to the provider |
| `base_url` | no | Overrides the preset default. Must be `http://` or `https://` |
| `api_key` | no | The key, stored in this file |
| `api_key_env` | no | Name of an environment variable holding the key. Wins over `api_key` |
| `system_prompt` | no | Replaces the default ("You are `<name>`, a friendly assistant in a family chat app called DisPatch Chat…") |
| `max_history_chars` | no | Context budget, default `24000` |
| `extra_body` | no | Extra fields merged into every chat-completions request (OpenAI-shape providers), e.g. `{thinking: {type: disabled}}`. Applied after the preset's own (the `minimax` preset sends `reasoning_split: true` only: MiniMax-M3.1-Flash and M4 answer HTTP 400 to `thinking: {type: disabled}`). A StudioForge is told `priority: 1` for a person's turn unless this field states another; work nobody sits in front of (a program's turn, the nightly digest) always says 2 or 3 |
| `max_tokens` | no | Output cap sent with each request (OpenAI-shape providers) |
| `read_timeout_s` | no | Seconds to wait for the provider between bytes, default `120` |

You can hand-edit this file; DisPatch re-reads it when the mtime changes. Run
the panel again for the same provider and it **updates** that bot rather than
creating a second one — leaving the key field blank keeps the stored key.

## Behaviour and limits

- **History.** The most recent messages are sent, newest-first, up to
  `max_history_chars` (default 24 000). Collapsed working-output and system rows
  are excluded; consecutive same-role turns are merged.
- **Timeouts.** 10 s to connect, 120 s to answer. A local model loading for the
  first time can exceed that — it usually succeeds on the retry, once warm.
- **Streaming.** OpenAI-compatible providers stream token by token into the
  chat. A server that ignores `stream: true` and answers with one JSON body
  still works (the reply is typed out by the app's simulated streaming), and so
  does Anthropic, whose SDK path is fetched whole.
- **One retry.** A `429`, `502`, `503` or `504` that arrives before any text is
  retried once after a short pause (the provider's `Retry-After` if it sent one
  of 5 s or less; a longer one fails the turn straight away). Nothing is
  retried once a word is on screen.
- **Errors are always visible.** A bad key, a missing model, an unreachable
  server, an Anthropic refusal — each produces an error in the thread naming the
  cause. Nothing fails silently, and the thread never stays stuck "thinking".
- **Cost is yours.** DisPatch does not meter, cap, or display spend. A cloud
  provider connected to a bot that every profile can reach is a bill with no
  ceiling; the provider's own dashboard is where you set limits.

## Need streaming, fallbacks or a knowledge base?

Settings → AI & Connections connects one provider per bot. For a cloud-then-local fallback chain,
notes the bot can search and handoffs to your agents, add more entries to the
bot's `advisor:` block: [advisor.md](advisor.md).

## Troubleshooting

| Symptom | Cause |
|---|---|
| "Could not reach the provider" | Server not running, wrong port, or (in Docker) `127.0.0.1` resolving to the container |
| "The provider did not answer with JSON" | Base URL points at a web UI, not the API. Add `/v1` |
| "rejected the API key" | Wrong key, revoked key, or a key for a different provider |
| "could not find that model or endpoint" | Model id not available on this account; press Test to list what is |
| "This server has no model list" | The server does not implement `/models`. Type the model name in and test again |
| "The model replied with nothing" | Usually a reasoning model that spent its whole output budget thinking |
| "The model declined to answer that" | Anthropic returned `stop_reason: refusal`. Nothing is misconfigured |

The host dashboard's **Agent backend** card shows a *Direct providers* row when
any of these are configured — see [dashboard.md](dashboard.md).

## Direct API (the default) and the legacy backend

`POST /api/llm/connect` takes `target` (a bot id, default `atlas`; a new id creates the bot) and
`backend`: `direct` (the default) writes the provider into the bot's `advisor.providers` and
`advisor.tools` (lookups on/off), so the bot streams, falls back across providers and can use the
built-in lookups; `legacy-api` is the older no-tools `api:` backend described above, keyed by
`bot_id`. `/api/llm/test` takes the same body. A key stored in `config.yaml` is never returned.
