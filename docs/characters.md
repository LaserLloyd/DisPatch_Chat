# Characters

A **character** is who you talk to: a name, an emoji or picture, a personality, an answering engine (a
[connection](connections.md) and model, or an agent), and a voice. It is what 2.x called a *bot*; the app shows
both words. Nothing was moved: `config.yaml` is still the roster and every existing bot, personality preset, avatar,
reaction pool and avatar pool is simply a character. The API and the words changed; `/api/bots*` keeps working
as thin aliases of `/api/characters*`, with the same permissions. Since 4.3 the writing ones (`POST /api/bots`,
`PATCH/DELETE /api/bots/{id}`, `/api/bots/personas`, `/api/bots/order`) answer with `Deprecation: true` and a `Link`
to their `/api/characters` successor; `GET /api/bots` and `/api/bots/all` are not deprecated.

## Fields

| Field | Meaning |
|---|---|
| `id`, `name`, `emoji`, `avatar`, `color`, `description` | identity; the description is one line for the picker |
| `scope` | `household` (managed by Admins, available to profiles per their `household_bots` list) or `personal` (made by one profile, private to it: `owner_profile`). `cloned_from` names the household bot a personal copy came from |
| `hidden` | an Admin's "keep it off the rail" switch. Display only: the bot still opens by link, and a profile whose explicit household list names it still sees it |
| `backend` | `{kind: direct \| agent, connection, model, agent}`. A direct character answers through a connection; an agent character through the agent runtime |
| `personality` | `{preset, custom, text}`; pick a preset (`default`, `warm-friend`, `tutor`, ...) or write your own |
| `voice`, `voice_rp` | owned by the voice add-on, which validates them; see below |
| `pack` | the starter pack it came from |
| `text_style` | how its messages are drawn: `"standard"`, `"roleplay"`, or a rule set of its own in JSON (`frontend/static/ui-theme/parts/markdown.rules.md`); checked for its shape only |
| flags | `reactions`, `reaction_autopilot`, `avatar_pool`, `image_jobs`, `quick_actions`, `tools` (built-in lookups), `hidden` |

There is no audience, Restricted or Safe Mode setting any more. The 3.x keys `audience`, `safe`, `hide_unlocked`,
`visible` and a per-character `profiles` list are **inert legacy data**: they stay in an old `config.yaml` and are
round-tripped, nothing reads them, and the API refuses them (`422`). Migration 010 turned `hide_unlocked` into `hidden`
and folded a character's `profiles` list into each profile's `household_bots`.

## Who sees what

Every new profile that can own bots (an Admin or a User, apart from the first Admin of a fresh install) gets its own
**Atlas**, a personal copy of the shipped direct-API character. Beyond that:

| | Household characters | Personal characters |
|---|---|---|
| **Admin** | all of them, and manages them | only its own |
| **User** | all of them, or only the ones its `household_bots` list names (an Admin chooses; default all) | only its own |
| **Basic** | only the ones its `household_bots` list names; `"all"` gives a Basic profile nothing, an Admin picks | none (a Basic profile cannot own bots) |

An agent-backed household character (a bot whose turns run an agent on the host) also needs the `dispatch_agents`
permission for anyone but an Admin, and an app's own bot is Admin-only. A personal character is
private to its owner, **Admins included**. A machine (the API key) sees the household characters and the first
Admin's personal ones.

`GET /api/characters` returns the characters the caller may talk to; one it may not use answers like one that does
not exist. `GET /api/characters/all` (with `manage_characters`) returns every **household** character with its
settings. A profile's own characters are not in that list for anyone else.

**Live updates follow the same rule.** The list, a chat, the first WebSocket frame (`hello`) and every later
broadcast on an open WebSocket are narrowed per connection to the characters that profile may use
(`main.scope_frame_for_principal`, installed as `ConnectionManager.scoper`). A profile never receives a character's
name, avatar or threads unless it may use it.

## Your own characters

A User (and an Admin) can make characters of their own under **Settings → Characters → Mine** (`/api/me/characters`):
by hand, or by describing it to an AI (`POST /api/me/characters/draft`). The permission is `create_characters`. A User
picks the answering engine only among the household [connections](connections.md) an Admin allows for that profile
(`choose_backend`); the API keys behind them are household property and are never shown. Everything about a personal
character is private to its owner, and **deleting the profile deletes them**.

**Copying.** A User copies a household character into their own profile
(`POST /api/characters/{id}/clone`), and an Admin can copy one into any User or Admin profile
(`POST /api/characters/{id}/clone-to/{profile}`; the Admin cannot see or edit the copy). A copy takes the **setup only**:
name, picture, personality, voice, backend. **Chats are never copied.** Agent characters cannot be copied. A copy keeps
the source's voice only if the new owner may use it.

**Reset this profile** (**Settings → Account**, or an Admin from People, who never sees the contents) deletes every
custom character and every chat in the profile, then gives an Admin or User a fresh Atlas and a Basic profile its
assigned household characters again. The confirmation names the counts first, and cloned voices are kept. Any profile
can reset itself, **the shared DisPatch profile included**.

**Order and the rail (4.3).** Mine lists your bots in your own order. Drag a bot by its grip, or use **Move up** and
**Move down** in its ☰ menu (keyboard and screen readers hear the new position); with a filter or search on, a hint
says to clear it first. `PUT /api/me/characters/order {ids}` (permission `use_chat`) reorders only your own bots
(your copies and your own bots; the Owner's agent bots for the Owner): they keep the roster slots they already hold,
so no other profile's bot moves. An id that is not yours is 404 `bot_not_found`, a duplicate 422 `order_invalid`.
Dragging bots on the rail uses the same route, for every signed-in profile. A Basic profile also gets Characters →
Mine to put its bots in order. **Show in Tools & more only (this device)** in the ☰ menu moves a bot off the rail on
this device (an "In Tools & more" tag marks it), and **Show on the rail again (this device)** brings it back.

## Changing a character

**Settings -> Characters -> Details** on a row, or `PATCH /api/characters/{id}`:

```json
{"connection": "studioforge", "model": "qwen3-8b", "personality": "tutor",
 "hidden": false, "description": "Helps with homework"}
```

`connection: null` detaches the character (its inline provider stays; the key does not come back). Choosing a
connection for an agent character is refused (`character_invalid`).

**Details** is one form: cards of rows (Identity, How it answers, Abilities, Who can use it), every switch at the
end of its row, and one **Save details** button that sends only what changed. **Abilities** has the **Reactions**
and **New picture each chat** switches where the bot supports them (`actions.reactions`, `actions.avatar_pool` on the
`GET /api/characters/manage` row), **React by itself** (`reaction_autopilot`: when a reply carries no reaction of
its own, the server picks one that fits; needs Reactions on), and the voice add-on's row when
`actions.voice_extras` is true. An add-on that returns a settings row (`.ui-setting`) sits in the Abilities card as
is and replaces the plain Voice button; an older add-on keeps its own slot.

**Reaction pictures** (4.4). Once Reactions is saved on, anyone who may manage characters gets a **Reaction
pictures** drop-down under the switch. It loads only when opened and edits **this bot's own set**: every request
carries the bot id (`GET/PUT /api/reactions/prompts?bot_id=`, `GET/PUT /api/reactions/pool`), so two bots keep
two sets. In it:

- **Look**: who is in the picture (starts from the bot's name and description) and an art style (four plain
  presets or your own words).
- **Moods**: tick the moods to keep. **Change what a mood shows** picks one mood and edits its picture lines and
  expressions (`{expr}` in a line takes one at random); edits are kept per mood and saved with Save. An empty set
  offers **Start with the standard moods**; **Add a mood** adds your own.
- **How many**: pictures kept ready per mood and fresh ones per day; Advanced holds the refill hour, the most
  per round, refilling used pictures and per-mood numbers.
- **Pictures come from**: the household's choice or a named source (`GET /api/pool-pictures/sources`).
  "Automatic" means the picture tool, else the image server, else nothing: never a service or an address that
  may bill. With a source that may bill (`may_bill`: a picture service, or your own picture address, which
  DisPatch cannot price), "Add fresh ones each day" is greyed out (only used pictures are replaced), 4 per mood
  is suggested, and the note names whose daily limits the pictures count toward.
- **Preview**: up to three example requests and the counts, built from the unsaved form
  (`POST /api/pool-pictures/preview`). **Make one test picture** shows one without adding it to the set; it
  counts toward the daily limits of the person who presses it, and a second one within a few seconds (or while
  the picture tool is busy) is refused with the server's sentence.
- When the set cannot be filled (no source, a source not set up, a payer who may not use it), **Fill now** and
  the test picture are disabled and the server's reason is shown. A stored problem code (for example the picture
  tool not set up) is shown in plain words.
- **Save**, and **Fill now**. With a source that may bill, Fill now first answers `409 paid_confirm_needed`
  naming the source, the count and the estimate (or none, which reads "DisPatch cannot tell what this service
  charges"). The dialog names the service; nothing is made until you confirm, and the confirmed call adds
  `confirm_paid=<that source id>`. If the source changed in between, a second dialog shows the new numbers;
  after two the server's sentence is shown. Any other refusal shows the server's own sentence.

The shared reaction cards (the pack every bot with reactions can show) are under **Characters → Shared reaction
cards**.

**Picture set** (the **New picture each chat** switch) has the same drop-down under its switch:
the look and background, variations (each a list of lines), how many to keep ready, Advanced (refill hour, most
per round, things to leave out, crop numbers), the source and the same Preview / Save / Fill now. It saves the
version 5 bank (`PUT /api/avatar-pool/{id}/prompts`, categories as a map) and the set's numbers
(`PUT /api/avatar-pool/{id}`). Cropping to the face happens only with the picture tool; a picture service makes one
square portrait used for both. A set whose look comes from the prompt helper says so in place of a description.

## Putting your bot in the household: Move or Clone

An Admin's own direct bot (not an agent bot, not a copy) has two choices in its ☰ menu and under **Who can use it**
in its Details. Both call `POST /api/me/characters/{id}/share` (permission `manage_characters`), with the body
`{"mode": "move" | "clone"}`; no body means `move`, which is what the route did before 4.4.

| | Move to household (`move`) | Clone to household (`clone`) |
|---|---|---|
| The new household bot (a template) | given to you (`give_to: [you]`) | given to **nobody** (`give_to: []`) |
| Your own bot | becomes your linked copy of it (same id, same chats, follows the household one) | stays exactly as it was, unlinked |
| Who gains access | nobody new: you keep chatting through your copy | nobody, until an Admin ticks who gets it |

The same refusals apply to both: an agent bot or a copy is 422 `not_shareable`, someone else's bot (or a missing one)
404 `bot_not_found`, and a caller without `manage_characters` 403. An unknown `mode` is 422. The audit line
`character.share` records the mode and the new template's id.

## Who gets which

Household has two views, **Bots** (the list) and **Who gets which**: a table with the household bots as rows and
the profiles (plus **Everyone**) as columns. The table changes nothing by itself. Ticking or clearing a box runs the
same steps as the chips under **Who can use it**: a preview (`GET /api/characters/{id}/give-to/preview`) that shows
who gets a copy, who keeps theirs as their own bot and who loses theirs, a confirmation, then the `PUT` with the
preview's token. On a phone the table scrolls sideways with the bot names fixed on the left. The page remembers the
chosen view until the app is reloaded.

## Send to copies

A household bot's Details list the chats every copy gets. **Send to copies** explains how they arrive: a new or
changed chat reaches every copy when you save it; **When I save a changed chat, send the new version to everyone**
(on by default) is sent as `resend` with every chat save, so turning it off changes the text for copies made later
without posting the new version to people who already have the chat. **Send now** (`POST /api/characters/{id}/kit/push`)
asks first, with the number of copies, and fills in whatever a copy is missing: each copy gets a chat only once.

## Talking character

A bot can have a talking character: a drawing that moves and speaks, made from its picture in **Details**, or brought in
there with **Choose a file** (it is shown first, and kept by *Use this one*). It is one JSON file per bot (`<data>/bot-rigs/<bot id>.json`); the picture files are never touched, and removing the
character goes back to the picture (or, for a pack animal, to the kit's animal of that name). The roster says what
a bot shows as `rig`: its own saved character, its household bot's (a linked copy without a picture of its own,
not Atlas), a pack animal, or nothing.

A copy that leaves its household bot keeps what it showed; Move / Clone takes the character to the new household
bot; Reset drops the copy's own one; removing a bot removes it. Old chats keep their pinned pictures, but a
character is not pinned: it belongs to the bot as it is now.

Access follows the picture: `GET /api/bots/{id}/rig` for who may use the bot; `PUT` / `DELETE` for who may change
it (`/api/me/characters/{id}/rig` for your own), never a machine key. **Download my chats** includes the whole
saved character of each of your own bots. The server checks everything it is given
(size, parts and shapes, pictures really PNG / JPEG / WebP, no web addresses or code) and checks a file again
before serving it.

### In the chat

A bot with a character is shown beside its open chat, in one fixed place outside the messages, so scrolling never
moves it: at the foot of the chat list; on a phone, or with the list folded away, small in the chat's header, where one
press makes it larger in a band under the header (remembered on the device). It waits and looks around, listens while
you type, thinks while the reply is made, talks while the words arrive (no sound; the mouth keeps a reading pace and
skips code and web addresses) and shows a failed reply for a moment.

**✕** on it puts it away for every chat on this device; then it is not drawn at all, and the same place (in the header
the picture itself) brings it back. The chat's ⋯ menu has **Show picture** and **Show / Hide talking character**.

It is not there:

* for a bot without a character;
* when **Settings -> Appearance -> Talking character in chats** is off on this device;
* in No-Image Mode, on a locked device, and while Settings, the picture viewer or a voice chat is over the chat;
* if its drawing cannot be loaded: then nothing changes.

An older chat shows the character the bot has **today**, although its header and messages keep the picture of then.
The voice add-on is handed the same character. With its speaker button on, a chat's replies are read aloud and the
character says them: its mouth follows the sound then.

### Drawing the parts with a picture service

Making one by hand needs no service. The maker can also ask MiniMax to find the face and to draw the mouths and
closed eyes (`POST .../rig/look`, `POST .../rig/edit`; `POST .../rig/fill` has the image server draw what lies under a chest; a job read with `GET` and stopped with `DELETE`). That
works only when all of this holds, and otherwise the two buttons are not there:

* the MiniMax service has a key and its address is MiniMax's own host over https;
* an Owner or Admin has confirmed that **this very key** belongs to a subscription (`PUT /api/llm/image/plan-key`;
  a different key has to be confirmed again, and so does a restored install). Anything beyond the plan (credits,
  pay by use) is switched on or off in the MiniMax account, not here;
* the person may use the picture service (**Who may make pictures**; not the shared default profile) and may
  change that bot.

How many pictures a person draws is not limited by DisPatch. What counts is the household's daily picture spending limits, where
somebody set them (0.043 dollars a drawing, and 0.002 a look as a high guess). A refusal by the plan is shown as it is and nothing else is
tried. Looking at a picture: one at a time each and four in all, 60 a day each. A drawing that may have been paid for (a timeout, a server error) stays counted.

## Voice

Voices belong to the voice add-on (**Settings -> Voice -> Voices**). A character's `voice` is an opaque id the add-on
validates (for example `builtin:af_sky`); without the add-on installed a save may only keep the value the character
already has. **Details -> Voice -> Voices** opens the Voice tab and sets `location.hash` to `#voice/voices/<character id>`
so the add-on's section can jump to this character.

## Starter packs

`GET /api/starter-packs` lists them; `POST /api/starter-packs/{id}/install` creates the characters
(`{connection?, model?, only?: [ids]}`) as household characters. Installing is idempotent: a character that
already exists is reported as skipped and never overwritten.

| Pack | Characters | For |
|---|---|---|
| `assistants` | four general-purpose assistants: explain, write, code, plan | everyone |
| `animal_friends` | eight gentle animal friends (lobster, fruit bat, octopus, bee, owl, frog, tortoise, penguin) who teach one simple science fact at a time, with pictures and Kokoro voices | small children: give them only to a child's profile |

A pack is a YAML file in `backend/app/starter_packs/` whose entries are **Character manifests**
(`docs/contracts/manifests/character.schema.json`); adding one is adding a file. A pack's `defaults` may set
`tools` and `quick_actions` (on unless the pack says otherwise), `advisor.owner` / `advisor.history_chars`, and
`max_tokens` (the reply cap on the connection entry, when the pack is installed with a connection). A pack may ship
pictures as `backend/app/starter_packs/pictures/<character id>-{face,full,thumb}.png`: install copies them into the
avatar folder under the names the avatar upload route uses, and `GET /api/starter-packs/{id}/pictures/{character_id}`
serves the small one to the Add-a-pack dialog (`manage_characters`).

In Settings -> Characters -> Household, someone who manages characters sees the packs as cards ("Add a ready-made
pack") and in the Add menu. Each opens a dialog listing the pack's bots with a checkbox each: bots already added are
ticked, greyed and marked "Added"; **Add selected (N)** sends `only`, **Add all** adds the rest.

## Migrating from 2.x

No data moves. Step `006_connections` (see [connections.md](connections.md)) adds `connection:` references; the
new fields (`pack`, `description`, `scope`, `hidden`) are written to `config.yaml` only when set, so a roster that does
not use them keeps the file it had. Every existing character stays a household character in 4.0.
