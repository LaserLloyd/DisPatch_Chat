# Connections

A **connection** is one model server DisPatch talks to: an AI provider's API, StudioForge, LM Studio,
Ollama, or any server that speaks the OpenAI chat API. In 2.x the provider, address and API key were
written into every character's own settings, so the same key was pasted once per character and "which
server does this character use?" had no answer you could point at. In 3.0 each server is one record and
a character *refers* to it.

Open **Settings -> AI & Connections** (Admins), or use the API below.

> **Who can do what (4.3).** Every Admin adds, edits and deletes connections with a pasted key, renames them and
> changes their model. **Only the Owner** (the first, protected Admin) can name a server environment variable as a
> connection's key, move a connection that holds a key (stored or environment) to another server (scheme, host or
> port), or change its required permission; anyone else gets 403 `env_key_owner_only` and the form says why. The same
> rule covers the image API form. **Test** never sends a saved key to another address, for anybody.

## The connection cards

Each connection is one card:

- **Status**, as a word with an icon: *Connected* (the last Test worked), *Not checked yet* (never tested) or
  *Needs attention* (the last Test failed, or the server answered but listed no models). The line under it says why.
- **What it does**, as chips: *Chat*, *Pictures*, *Tools*, *Web search*, *Other*. They come from the
  connection's `capabilities` (`tools` or `agent` show as Tools; `vision` or `embeddings` as Other). Web search is
  shown on the DeepSeek connection while DeepSeek's search switch is on. No connection does voice today: the voice
  add-on has its own servers.
- **Metrics** from the last Test: how long the model list took, how many models it listed, and when it was checked.
  DisPatch does not meter tokens or cost per connection, so the card does not show them.
- **Used by**: the household bots that name it, and a count of personal bots.
- **Advanced → Offer this service for.** "Allow everything this service offers" is on by default. Untick it to
  choose single capabilities; each change is saved at once (`PATCH /api/connections/{id}` with `capabilities`).
  This decides what the service is offered for in the pickers (personal bots, for example). It is **not a
  permission**: who may use a connection is set per profile in People and per bot by its audience. Every model a
  service lists can be picked for a bot; there is no per-model allow-list.

The button bar keeps **Add a connection** (MiniMax, Grok and the other listed services, or any OpenAI-compatible
server), **Find servers**, and **Refresh available models**.

## Other keys

Below the cards, **Other keys** holds the keys that are not a chat connection:

- **Civitai**: pictures from Civitai in Image Studio, billed in Buzz on the Civitai account. The key is the
  `connections.image_civitai_key` setting (secret; only the Owner may set it, because Civitai bills the Owner).
  While no Civitai key is set, the "who may make Civitai pictures" rows under Images are hidden.
- **Access for programs**: a key DisPatch makes for scripts and other programs (not people) that call DisPatch,
  for example a home-automation job that posts a message. Whoever holds it gets the access listed on the card
  (`machine_scopes`). It is not a key for any AI service. The key is shown once with a Copy button and never again.
  Only the Owner may make or replace it and change "programs on this computer need no key"; a second Admin sees
  both switched off with "Only the Owner". This card used to be on People; the routes are unchanged
  (`GET`/`POST /api/auth/api-token`), and its settings (`people.machine_*`) now show here.

## Add a custom key

**Add a custom key** (near the bottom of the page) takes one key and shows what it turns on before you save it:

1. Pick the **kind of key**: every listed service that takes a key and has none yet, DeepSeek, Civitai (Owner
   only), or **Other service** (any OpenAI-compatible server; it asks for the address).
2. "This turns on" shows the chips that service brings (MiniMax: Chat, Pictures, Tools).
3. Paste the key and press **Save key**.

A service key creates a connection (`POST /api/connections`), a DeepSeek key goes to the DeepSeek box
(`PUT /api/deepseek`, chat on, web search off), and a Civitai key is saved as the `connections.image_civitai_key`
setting. The key is never shown again; the list then says "key saved". A kind that already has a key leaves the
list; when every listed service has one, the box says so.

## What a connection holds

| Field | Meaning |
|---|---|
| `id` | A short stable name (`openai`, `studioforge`, `lmstudio-2`). Made from the type unless you choose one. |
| `type` | `openai_compatible`, `studioforge`, `lmstudio`, `ollama`, `openai`, `anthropic`, `deepseek`, `xai`, `minimax`, `openrouter`, `groq`, `mistral`, `together`. |
| `base_url` | Where it is, e.g. `http://127.0.0.1:1234/v1`. Checked when saved (see *Safety*). |
| credential | The key lives in the **secret store** (the OS keyring when one is usable, otherwise a `0600` file under `<data>/agents/`), or is read from an **environment variable** you name (`env:OPENAI_API_KEY`) every time it is used. A key is accepted when you save and is **never returned** by any route or written to `config.yaml`. |
| `capabilities` | What it can do: `chat`, `vision`, `images`, `embeddings`, `tools`, `agent`. Defaults come from the type; you can change them. |
| `required_permission` | What a profile needs to change it (`manage_connections`; only the Owner may change this). Connections are **household property**: every profile's bots may use them (an Admin can narrow which ones a profile's own bots may pick), and only an Admin ever sees a key. |
| `default_model`, `models` | The model a character uses when it does not choose one, and the list the last **Test** returned (a cache, not a source of truth). |

`GET /api/connections` also returns the type table: what each type needs (a key, a fixed address) and its
default capabilities. The same table is available as manifests: every type validates against the frozen
`connection` manifest (`docs/contracts/manifests/connection.schema.json`).

## Test

**Test** says what is wrong in words, not codes:

- *reachable* - did anything answer at that address (and, if not, the likely reason: server not started, wrong
  port, a container where `127.0.0.1` is the container itself - use `host.docker.internal`);
- *key accepted* - a rejected key is reported as such, not as "down";
- *models* - how many the server lists, or "connected, but no model list" for servers that only implement chat;
- *latency* - milliseconds for the model-list request;
- *product* - what answered, when it can tell (see StudioForge below).

`POST /api/connections/test` tests the **unsaved** form. If you are editing a saved connection and leave the key
blank, the saved key is used - but only for the same type and address, so a Test can never carry one server's
key to another. With `use_connection` and no address it tests the connection's own address (4.3; it used the type's
default address before).

## Available models

"Refresh available models" re-reads each server's model list and stores it in `<data>/model-catalog.json`
(no keys). A chat connection goes through the same Test as above, so its `models` list (used by the character
model pickers) is updated too. Image providers are listed separately: OpenAI and Custom read `GET {base}/models`,
xAI reads `GET {base}/image-generation-models` (falling back to `/models`). MiniMax and Civitai have no endpoint
that lists image models, so DisPatch shows a documented list marked "from the docs" with the date it was checked.
A provider that can't be read also falls back to that list and says why. Requests go only to the connection's (or
image provider's) own address, time out after 15 s, are capped at 2 MB and 500 ids, and follow no redirects; a
target is refreshed at most once per 20 s. Only people with `manage_connections` may refresh.

## StudioForge

StudioForge is recognised by `GET /api/version` answering `{"product": "StudioForge", ...}`. A StudioForge
connection sends `Authorization: Bearer <key>` from its credential. StudioForge 2.0 requires a key when it is
reached from another machine (and from another container, so in Docker always); on the same computer it does not.
An owner-protected StudioForge answers 401 on `/api/version`, so **Find servers** recognises it by its public
`/health` instead and marks the row `needs_key: true`: add the connection, paste an inference key (StudioForge
panel, Users & Keys) and press Test.

## Finding servers

**Find servers** (`POST /api/connections/discover`) looks for StudioForge, LM Studio, Ollama and OpenAI-style
servers, on ports 1234, 8080 and 11434, in these places:

1. the hosts in the setting **`connections.discovery_targets`** (Settings -> AI & Connections -> Advanced; environment
   `DISPATCH_DISCOVERY_TARGETS`, comma separated). The default is `127.0.0.1`, `studioforge`, `lmstudio` and
   `ollama`: this computer, and the names the compose files give the model servers. A name that does not
   resolve is **skipped** (nothing is sent to it). Write `host:port` (`[::1]:1234` for IPv6) to probe one port
   only; an empty list looks nowhere;
2. the container host (`host.docker.internal`), **only** when DisPatch is running in a container **and**
   **`connections.discovery_probe_docker_host`** is on (the default; environment
   `DISPATCH_DISCOVERY_PROBE_DOCKER_HOST=0` turns it off);
3. any hosts you type into the Find servers dialog, and
4. with **Also search my home network**, the other addresses in this computer's /24.

DisPatch decides it is in a container when `/.dockerenv` exists or `DISPATCH_IN_CONTAINER=1` is set (the older
`DISPATCH_IN_DOCKER` still works). Outside a container `host.docker.internal` is **never** probed, whatever the
settings say, and writing it in `connections.discovery_targets` does nothing there: Docker Desktop adds that name to
its own computer's hosts file, where it points at whatever else runs on the machine (for example a StudioForge
that has nothing to do with this install). **To stop DisPatch looking at the Docker host from a container**, turn
`connections.discovery_probe_docker_host` off; to point it at a model server on the host anyway, add the connection
by hand with the host's address.

**Never probed, in any list and whatever `connections.allow_private_targets` is set to:** cloud metadata names and
addresses (`169.254.169.254`, `metadata.google.internal`, ...), link-local addresses (`169.254.0.0/16`,
`fe80::/10`), `0.0.0.0` and multicast. They are dropped from the list when it is read and refused again by the
address check on every probe.

Each probe is a few short read-only `GET` requests (`/api/version`, `/api/v0/models`, `/api/tags`, `/v1/models`).
Nothing is changed on the servers and nothing is saved until you press **Use this** and then **Add connection**.

## Safety: what addresses are allowed

A connection makes DisPatch send requests to an address a person typed, so the address is checked, and checked
again each time a character uses it:

- only `http://` and `https://`; no user name or password in the address (put the key in the key field);
- the host is resolved and **every** address it resolves to is checked, so a public-looking name that points at an
  internal service is refused too;
- **link-local** addresses (`169.254.0.0/16`, `fe80::/10`) and **cloud metadata** names and addresses
  (`169.254.169.254`, `metadata.google.internal`, ...) are refused with `connection_blocked_target`, and so is
  `0.0.0.0`;
- loopback and ordinary home-network addresses are allowed: a model server on this computer or the next shelf is
  the point.

An admin who really runs a model server on a link-local address can allow it with the setting
`connections.allow_private_targets` (Settings -> AI & Connections -> Advanced).

## Characters use connections

In **Settings -> Characters -> Details** (or `PATCH /api/characters/{id}` with `connection` and `model`) a character is
pointed at a connection. The turn code resolves the provider, address and key through the connection each time,
so changing a key or address in one place changes it for every character that uses it. A connection that
characters still use cannot be deleted (`connection_in_use`).

## Migrating from 2.x ("Connect an AI")

Nothing breaks. On the first 3.0 start (migration step `006_connections`, after the pre-migration backup) every
character's inline provider block - `api:` or each entry of `advisor.providers` - gets a connection:

- one connection per distinct provider, address and key (two characters using the same OpenAI key share one);
- the **API key moves** into the secret store (read back before it is removed from `config.yaml`); a key named by
  `api_key_env` stays a reference to that variable;
- `provider`, `base_url`, `model` and everything else stay in `config.yaml`, readable, beside a new
  `connection: <id>`; a 2.x reader, or a person with a text editor, still sees what the character uses;
- the old **Connect an AI** panel and `/api/llm/*` routes keep working and keep writing inline settings; the next
  start (or **Settings -> AI & Connections -> Move keys here**, `POST /api/connections/adopt`) turns those into
  connections too.

`uv run python -m app.migrate --dry-run` (from `backend/`; `docker compose run --rm app python -m app.migrate --dry-run`
in Docker) prints exactly which connections would be created.

Adoption is safe to re-run after a crash (4.3): it reuses a connection with the same type, address and key
fingerprint instead of making a second one. Invariant **I9** reports any two connections with the same type, address
and key (report-only; `GET /api/health/invariants`).

If the secret store is unavailable when a connection is used, the character fails with a message that names the
connection; the pre-migration backup in `<data>/backups/3.0.0-<time>/` has the original `config.yaml` with its keys.

## API

All `manage_connections`. Errors carry a catalogued `error.code` (`docs/errors.md`).

| Route | Does |
|---|---|
| `GET /api/connections` | connections (never a key), types, the default connection |
| `POST /api/connections` | `{type, name?, base_url?, api_key? \| api_key_env?, capabilities?, default_model?, id?}` |
| `GET` / `PATCH` / `DELETE /api/connections/{id}` | one connection; `PATCH` takes the same fields plus `clear_key` |
| `POST /api/connections/{id}/test` | Test a saved connection and record the result and model list |
| `POST /api/connections/test` | Test an unsaved form |
| `GET /api/connections/models` | the stored model catalog |
| `POST /api/connections/models/refresh` | refresh every connection and image provider |
| `POST /api/connections/{id}/models/refresh` | refresh one connection: `{connection, catalog}` |
| `POST /api/connections/discover` | `{hosts?: [...], lan?: bool}` |
| `POST /api/connections/adopt` | give every inline provider block a connection now |

## Who does what

The top of **Settings -> AI & Connections** has a small table of the four jobs and the service that does each:

| Job | Where it comes from | Change it |
|---|---|---|
| Chat | the default connection (`connections.default`), a box of the connections that can chat | the box |
| Pictures | the image provider (shown as text) | **Change** opens the Images section |
| Web search | `tools.web_search_provider`: DuckDuckGo, or DeepSeek once a DeepSeek connection holds a key | the box |
| Voice | whether the voice add-on is running | **Change** opens the Voice tab |

The boxes save at once through `PATCH /api/settings` (the same call every other setting uses); the table adds no route
and no new way to send a key. If the settings API refuses the page, the table is hidden.

## Who can use what

A read-only grid of the nine everyday permissions (chat, pictures, live lookups, voice chat, voice cloning, attaching
files, choosing a connection, making bots, agent bots) against Owner, Admin, User and Basic. A tick is on, a hollow
circle is off but an Admin can switch it on for one person, a dash is never. The grid reads `GET /api/people` and
changes nothing: **Change for one person** opens People & Access, where per-person grants already go through the
server's own checks. Editing the role tables themselves is deliberately not offered.

## Spending

**Picture spending has no limits by default.** Every limit (`connections.image_spend.*`: dollars for MiniMax, Buzz for
Civitai, a picture count for OpenAI and xAI Grok, per person and for the whole household) defaults to 0, and 0 means no
limit. An install that never changed the old default limits has none after this update; limits someone set by hand are
kept, and nothing is migrated. To set limits, open **AI & Connections**, **Spending**, **Advanced limits**.

The line under the Spending heading reads `Limits: none` until a limit is set, then for example `Limits: $5.00 per
person, $10.00 for everyone a day`. Today's use sits under the line. A request that would pass a limit is refused before
anything is bought, and a notice appears at 80 percent. Chat use is billed by each service and is not limited here.
