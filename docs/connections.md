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

## Services

The **Services** section lists every connection in one card, one item per service:

- **Title**: the service's name. Its **type** is a neutral pill when the name does not already say it.
- **Status**, as a pill with a word and an icon: *Connected* (the last Test worked), *Not checked yet* (never
  tested) or *Needs attention* (the last Test failed, or the server answered but listed no models). Under a
  *Needs attention* card one line says why.
- The **address**, then **one metrics line** from the last Test: how long the model list took, how many models
  it listed, and when it was checked. DisPatch does not meter tokens or cost per connection, so the card does
  not show them.
- **In use for**: the jobs this service does now (*Chat*, *Pictures in chat*, *Knowledge search* ...), read from
  the same `GET /api/setup/overview` document as the *What is set up* table above, so the two never disagree.
  The card listens for the `cxn:overview` event that table dispatches on the page; until it arrives, the line is
  not shown. A service that only *could* do a job is not listed here.
- The key state (*Key saved*, *Key on the computer (NAME)* or *No key*) and **Used by**: the household bots that
  name it, and a count of personal bots.
- The **model list**: how many, when it was refreshed, where the list came from, and the first names.
- Buttons: **Test**, **Refresh models**, **Edit** and **Delete** (last).
- **Advanced → Offer this service for.** "Allow everything this service offers" is on by default. Untick it to
  choose single capabilities; each tick is saved at once (`PATCH /api/connections/{id}` with `capabilities`).
  This decides what the service is offered for in the pickers (personal bots, for example). It is **not a
  permission**: who may use a connection is set per profile in People and per bot by its audience. Every model a
  service lists can be picked for a bot; there is no per-model allow-list.

Above the list: **Add a service** (MiniMax, Grok and the other listed services, or any OpenAI-compatible
server), **Find servers**, **Refresh available models** and **Move keys into connections** (for bots that still
keep their own key; after a run that finds nothing to move, the button goes away for that visit). "Also search
my home network" is a tick under the buttons; it widens Find servers.

**Add a service** and **Edit** open one form card: type, name, address, key (or, Owner only, the name of an
environment variable that holds it), "Remove the saved key" when one is saved, default model and what it can do.
**Add and save** (or **Save changes**) is the one button that saves; **Test** checks the unsaved form first and
offers the models it found to pick from; **Cancel** closes the form. Nothing in the form saves by itself.

## Other keys

Below the services, **Other keys** holds the keys that are not a chat connection:

- **Civitai**: pictures from Civitai in Image Studio, billed in Buzz on the Civitai account. The key is the
  `connections.image_civitai_key` setting (secret; only the Owner may set it, because Civitai bills the Owner).
  While no Civitai key is set, the "who may make Civitai pictures" rows under Images are hidden.
- **Access for programs**: a key DisPatch makes for scripts and other programs (not people) that call DisPatch,
  for example a home-automation job that posts a message. It is not a key for any AI service. "What programs may
  do" lists, in words, what whoever holds it may do: one phrase per machine scope (*Post messages into chats*,
  *Ask for pictures*, *Read the health checks* ...); the scope's id (`machine:inject`) is only in the tooltip.
  The key is shown once with a Copy button and never again. Only the Owner may make or replace it and turn
  **Trust programs on this computer** on or off; a second Admin sees both disabled, each with an *Owner only*
  badge. This card used to be on People; the routes are unchanged (`GET`/`POST /api/auth/api-token`), and its
  settings (`people.machine_*`) now show here.

## Add a custom key

**Add a custom key** (near the bottom of the page) is one form card that takes one key and shows what it turns
on before you save it:

1. Pick the **kind of key**: every listed service that takes a key and has none yet, DeepSeek, Civitai (Owner
   only), or **Other service** (any OpenAI-compatible server; it asks for the address).
2. "This turns on" shows what that service brings (MiniMax: Chat, Pictures, Tools); the "Where do I get a key?"
   link opens the provider's key page.
3. Paste the key and press **Save key**.

A service key creates a connection (`POST /api/connections`), a DeepSeek key goes to the DeepSeek box
(`PUT /api/deepseek`, chat and web search left as they are), and a Civitai key is saved as the
`connections.image_civitai_key` setting. The key is never shown again; the list then says "key saved". A kind
that already has a key leaves the list; when every listed service has one, the box says so.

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

## What is set up

The top of **Settings -> AI & Connections** is one table: a row for each job DisPatch can do, a column for each
connection and one more for the other services (picture services, search engines, the voice add-on, agent programs,
the built-in live lookups). It reads `GET /api/setup/overview` (Admins with `manage_connections` only; it carries
names, states and setting keys, never a key, a key hint or a file path).

| Job | Comes from | Changed with |
|---|---|---|
| Chat | `connections.default` | the box in the row |
| Pictures in chat | the picture service (see Pictures) | **Open Pictures** |
| Reaction and avatar pictures | `connections.image_pool_source` (Automatic never picks a paid service) | the box in the row |
| Web search | `tools.web_search_provider` | the box in the row |
| Voice | the voice add-on | **Open Voice** |
| Knowledge search | the bots that use an embedding model | **Set up a service** |
| Agents | the agent programs found on this computer | **Open Agents** |
| Live lookups | built in | **Open Tools** |

The **Using now** cell says the state in words (Working, In use, not checked, Has a problem, Not set up), the service and,
when something is wrong or missing, the reason. Each other cell is a mark: in use and working, in use but not checked
yet, in use with a problem, ready but not chosen, needs a key, needs setting up; a blank cell is a service that cannot do
that job. The words of every mark are in the line under the table and in each mark's own label. Clicking a mark goes to
where it changes: a ready service focuses the box of that row, a missing key focuses the key field, the rest open the
right section.

A box offers only what can work: a service that is not ready is listed with what it needs ("<name> (needs a key)",
"<name> (needs setting up)") and cannot be picked. Services with nothing set up at all (no key, no address, never
chosen) are folded into one "N more can be added" link at the end of the Other cell; services that are chosen, ready or
half set up are always named. Every reason the overview writes carries a `reason_code`, so the page shows it in the
reader's language; a connection's own test message or a provider's message is shown as it came. A choice saves at once through `PATCH /api/settings` (the call every other setting uses), the table reloads and
the row flashes; a refused change goes back and the reason appears under the box. A chat connection is "not checked"
until its **Test** passes; a failed test turns the row into "Has a problem" with the test's message. At a narrow width
each row becomes a card with every cell labelled. If the overview is refused, the table is hidden.

## Pictures

One form card picks the service that draws pictures in chat: Automatic, None, the image server (when one is set), or an
API preset (MiniMax, OpenAI, xAI Grok, a custom OpenAI-compatible server), with its model, key and the price per picture.
**Test** draws one small picture with what is in the form and shows it under the card; **Save** is the one button that
stores it. A key is sent once and never comes back. Bots send pictures only when Pictures in chat is on in their Details;
paid services charge per picture, and reaction and avatar pictures use a paid one only when it is chosen in What is set up.

On the Owner's page only, **Who else can use the image server** lists the other profiles as ticks. Each tick saves on
its own (`connections.image_access.server_profiles`) and flashes; a refused save puts the tick back and says why. No
other page asks for that list.

## Web search

The Web search section lists each search engine with its state (In use, Ready, Needs a key, Needs an address), when it
was last used and whether that worked, and a **Test** button that runs one search through it (only for an engine that
is ready). The engine in use is chosen in the Web search row of What is set up; each engine's own key or address is a
setting in the same section. How each engine is set up, and what it sends where: [Web search](web-search.md).

The DeepSeek box no longer switches web search on or off: it holds the key and the chat choice, and its **Choose the
web search engine** button goes to the Web search row.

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

The Spending card has one row for the limits (`None` until a limit is set, then for example `$5.00 per person,
$10.00 for everyone a day`) and, below it, today's use as rows: one per counter for everyone and for each person, each in
its own unit (`MiniMax pictures: $1.50 of $10.00`, `OpenAI pictures: 12 pictures of no limit`). A request that would
pass a limit is refused before anything is bought, and a notice appears at 80 percent. Chat use is billed by each service
and is not limited here.
