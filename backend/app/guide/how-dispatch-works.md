## What DisPatch is

DisPatch is a private chat app for your own AI. You run it on one machine, protect it with a password, and everyone you add opens it from their own phone, tablet or laptop with a profile of their own. The conversations live in one SQLite file on your server, and the AI behind each bot is whatever you choose to connect. Nothing here needs an account with us, and nothing is sent anywhere you did not point it.

![The Meet Atlas chat on a new install](/static/guide/welcome.png)

Turn it on: you already have. Add a PIN under Settings → Account if you want a quicker sign-in.

## Bots and backends

Every conversation partner is a bot, and every bot has a backend that decides where its answers come from.

A **direct API** bot talks to a model API itself: any OpenAI-compatible service, the Anthropic API, or a model server on your own network such as LM Studio, Ollama or StudioForge. It streams replies, can use lookups, and can fall back to a second model if the first fails. Atlas is one of these. An **agent** bot hands the turn to an agent runtime on the same machine, such as an OpenClaw gateway or a command-line agent, and can use tools, files and long jobs. An **app** bot belongs to an app package. The older `api:` block still works and is shown as a legacy direct API bot, without lookups.

![Settings → Characters, the Mine tab](/static/guide/bots-tab.png)

Turn it on: Settings → Characters lists your own bots on **Mine** and the household's on **Household**. Add one there (**New bot**, or **New household bot** on Household), rename it in its **Details**, or delete it from its ☰ menu. DisPatch asks first: deleting a bot deletes its chats too, except an agent bot's, which stay but can't be continued.

## Connect an AI

Atlas works the moment she has a model behind her.

1. Open Settings → AI & Connections and, under **Services**, press **Add a service**.
2. Choose a provider. For a local server, enter its address instead of a key.
3. Paste the API key if the provider wants one, press Test, pick a model from the list that comes back and Save.
4. Choose that connection for Atlas: your own Atlas in **Settings → Characters**, on the **Mine** tab (**Details**); the household Atlas on the **Household** tab.

The key is kept in your computer's keyring when one is available, otherwise in a file only the DisPatch user can read (mode 0600). It is not encrypted, and it is never shown again or sent back to the browser. If you would rather keep it out of both, name an environment variable and DisPatch reads the key from there. A connection belongs to the whole household: every profile's bots can use it, and only an Admin ever sees it. Details per provider are in [llm-providers.md](https://github.com/LaserLloyd/DisPatch_Chat/blob/main/docs/llm-providers.md).

![Settings → AI & Connections, What is set up](/static/guide/ai-models.png)

Turn it on: Settings → AI & Connections, add a service and Test it; then pick it in the Details of Atlas or another direct API bot (Settings → Characters: Mine for your own, Household for the household's).

Quickest of all: Settings → AI & Connections → **Use one service for everything**. Pick MiniMax, OpenAI or xAI, paste one key, press **Set up**, and chat, pictures and (where the provider has it) knowledge search are set up and tested in one go.

At the top of the same page, **What is set up** has one row per job (chat, pictures, reaction and avatar pictures, web search, voice, knowledge search, agents, lookups): the service doing it now, whether it works, and the other services that could. Where one setting decides it, you change it right there.

## Lookups

A direct API bot on an OpenAI-compatible provider can look things up while it answers. There are eight: web search, news search, a page fetch, weather, Wikipedia, exchange rates, the current time and a calculator. They only read; none of them can run a program or touch your machine, and the page fetch refuses private and local addresses. Each lookup that runs leaves a small notice row before the answer.

Lookups are on or off per bot, and every profile can use them. An install-wide switch, **Live lookups**, lives in Settings → Tools. Web and news search use DuckDuckGo unless an Admin picks another engine under Settings → AI & Connections → **Web search**: DeepSeek, Brave Search or Tavily (each with its own key), or your own SearXNG server (its address, which only the Owner can set). If the chosen engine is not ready or fails, the search uses DuckDuckGo and says so.

Turn it on: Settings → Characters, open the bot's Details and switch Lookups on.

## Quick actions

On a desktop, an empty thread offers a row of ready-made prompts such as Summarize, Translate, Proof this or Explain this. Pick one and a small pill appears in the composer; whatever you type next is sent through that action. The message you see in the thread is still just your own words. The same actions work with every kind of bot.

![Quick actions](/static/guide/quick-actions.png)

You can hide the built-in ones or add your own in `quick-actions.yaml` in the data directory.

Turn it on: nothing to do on desktop; open an empty thread. Edit `quick-actions.yaml` to change the list.

## Profiles and the PIN

DisPatch has three kinds of profile. An **Admin** runs the install: settings, connections, agents, backups, the other profiles. A **User** makes their own bots, copies the household ones and picks what answers for them. A **Basic** profile gets only the household bots an Admin adds. PINs and passwords are optional. The first Admin is the **Owner**: it can't be made a lower type or deleted, so you can't shut yourself out.

Chats are private. A chat belongs to the profile it was had in, and nobody else can open it in the app, Admins included. The exception is **DisPatch**, the shared profile with no PIN that a signed-out device lands on (or the sign-in screen, if an Admin chooses that under Settings → People & Access → Default profile): everyone who uses it shares its bots and chats. It can never run agents or clone voices.

Every new Admin and User profile gets its own Atlas (a Basic profile uses the household bots an Admin picks for it). **Reset this profile** (Settings → Account) deletes a profile's own bots and chats and starts it over; copying a bot copies its setup, never its chats. There are no daily limits. Images are unrestricted as installed. A check for two hard lines (adult-only depictions, and no sexual imagery of real, identifiable people) is included, and whoever runs the server can switch it on.

You can mark a device as remembered so it stays signed in for a while. Forgetting it, or signing out, sends the device back to the shared DisPatch profile (or to the sign-in screen, if an Admin chose that).

Turn it on: Settings → Account to set your PIN; Settings → People & Access to add profiles and choose the Default profile.

## Reactions and pictures

Reactions are small pictures a bot can attach to a message to show a mood, drawn from a pack you build; the built-in pack works with nothing else installed. Pictures on request use the `[[pic:…]]` marker: the bot writes a description, a placeholder appears at once, and the image replaces it when it is ready. DisPatch does not draw anything itself. It sends the request to an image API (MiniMax, OpenAI, xAI Grok, or any host with the OpenAI images endpoint) or to your own image server. API pictures are billed per image, and DisPatch makes one per request.

Reaction pictures and a bot's picture set are filled by your own picture tool (`DISPATCH_IMAGE_CLI`), the image server, or a picture service. **Automatic**, the default, never uses a service that bills. A service that bills per picture fills a set only when someone chooses that service for it and confirms the fill, which names how many pictures and what they may cost; after that, DisPatch by itself only replaces pictures that were used. A bot's own reaction pictures and picture set (the look, the moods, how many, where they come from, a preview and a test picture) are set up in its **Details**.

Turn it on: Settings → AI & Connections → **Pictures**, choose the image provider, press Test, Save; then switch Pictures in chat on in a bot's Details (Settings → Characters). The "Set up add-ons" chat and [integrations.md](https://github.com/LaserLloyd/DisPatch_Chat/blob/main/docs/integrations.md) cover every option.

## Voice chat

Talking to a thread hands-free is an add-on, not part of DisPatch. The package is [DisPatch_Voice](https://github.com/LaserLloyd/DisPatch_Voice). Install it into DisPatch's environment and restart; its speech models download from Settings → Voice:

```
uv pip install --python .venv/bin/python "dispatch-voice @ git+https://github.com/LaserLloyd/DisPatch_Voice@v1"
```

Speech recognition and voices then run on the same machine. A separate GPU machine can take over for faster, better voices, but it is optional.

![Voice](/static/guide/voice-screen.png)

Turn it on: install the add-on, restart, then open Settings → Voice, switch it on and press Download.

## Apps and tools

**Tools & more** holds pages and small apps you add yourself: a static folder, a web address, or an app package with its own backend, page and bot. They are listed in `tools.yaml` and in the `apps/<id>/` folder of your install. Settings → Tools shows all of it in one place: your tools and apps, the built-in lookups, and installed add-ons with an on/off switch. An add-on can also add a tab of its own to Settings.

![Settings → Tools, the Add-ons section](/static/guide/plugins-tab.png)

Turn it on: Settings → Tools; see [apps.md](https://github.com/LaserLloyd/DisPatch_Chat/blob/main/docs/apps.md) and [extensions.md](https://github.com/LaserLloyd/DisPatch_Chat/blob/main/docs/extensions.md) to write your own.

## Agents

An agent bot connects DisPatch to a runtime that can act: read and write files, run commands, work for an hour on a task. DisPatch speaks to an OpenClaw gateway over its WebSocket, or runs an agent command-line tool. Because agents act on real machines, they are off for Users and Basic profiles until an Admin switches them on, and never available to the shared DisPatch profile. An app can bring a bot of its own that works through an agent.

Turn it on: add an agent bot in Settings → Characters (**New bot**, or on Household **New household bot** → **New bot**), choose **Agent** as its type, and name the agent; see [agents.md](https://github.com/LaserLloyd/DisPatch_Chat/blob/main/docs/agents.md).

## Remote access

Out of the box DisPatch listens only on the computer it runs on (the Docker compose file opens it to your home network). To use it from other devices or away from home, put it behind Tailscale Serve (the simplest way), a reverse proxy with a real certificate, or a small VPS tunnel. Docker, a Raspberry Pi, Windows and bare Linux all have a guide. Notifications and installing on a phone's home screen need the https address.

Turn it on: pick a route in [remote-access.md](https://github.com/LaserLloyd/DisPatch_Chat/blob/main/docs/remote-access.md), then follow the deploy guide for your platform.

## Where things live

Everything is in one data directory, `~/.local/share/local-chat` by default or `/data` in the container images. It holds `chats.db` (every message), `config.yaml` (your bots and connection settings), `tools.yaml`, `extensions.yaml` and `quick-actions.yaml` when you use them, media folders, and `backups/`, where rotating snapshots are kept. Copy the folder to back it up; move it to change machines.

Turn it on: nothing to do. Settings → System shows backups and storage.
