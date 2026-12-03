# Install


Pick your platform below. Methods are listed simplest first, and each block runs top to bottom on a
fresh machine. DisPatch is one Python process with one SQLite file; it needs no GPU and no account.

**Ports:** `8765` (DisPatch: web UI, REST and WebSocket). It is the only port DisPatch opens. Everything
else in the [Ports](#ports) table is something it connects to.

A fresh install is closed to the network until the first Admin account exists. From the machine DisPatch runs
on, open <http://localhost:8765> and the setup wizard asks for nothing. From any other device, and from
a browser talking to a container, the wizard asks for the one-time **setup token** that the server
prints in its log as `SETUP TOKEN: ...`; each block below says where to read it.

### Windows

The easiest way is the Windows installer; see [docs/deploy-windows.md](deploy-windows.md).

#### 1. Docker Desktop (simplest)

Choose this for a PC you can leave signed in. Docker Desktop installs the container runtime, and the
data lives on a volume that survives updates.

```powershell
winget install --id Git.Git -e
winget install --id Docker.DockerDesktop -e
```

Start Docker Desktop once and accept its first-run prompts (WSL 2 backend), then open a new PowerShell
window:

```powershell
git clone https://github.com/LaserLloyd/DisPatch_Chat.git
cd DisPatch_Chat
docker compose up -d
docker compose ps
docker compose logs app | Select-String "SETUP TOKEN"
curl.exe -s http://localhost:8765/api/health
```

The first `up` builds the image from the checkout (two to five minutes, depending on your network and
Docker's cache) and the container reaches `healthy` within 90 seconds. Open <http://localhost:8765> and paste the token into the setup wizard. No
`.env` key is required: an empty one starts a usable server. Optional keys are in `.env.example`
(`HOST_PORT`, `BIND_ADDR=127.0.0.1` to keep it to this PC, `VOICE=1`, `DATA_PATH`). The compose file
publishes the port on all interfaces by default, so a phone on your network can reach it once Windows
Firewall allows port 8765 ([docs/deploy-windows.md](deploy-windows.md)). The compose file fixes the
container name (`dispatch`) and the volume name (`dispatch-data`), so a second copy on the same Docker
host needs different names.

| Pros | Cons |
| --- | --- |
| Data on a named volume; image is rebuilt or replaced without touching it | Image is about 840 MB (about 1.7 GB with voice); Docker Desktop must be running |
| Upgrade is `git pull` then `up -d --build`; rollback is `git checkout` | Neither Docker Desktop nor WSL 2 starts before a Windows sign-in, so it is not an unattended server |
| Same setup as Linux | Agent and host-control features cannot see the Windows host from inside the container |

#### 2. Native, with uv (experimental)

Choose this to try or develop DisPatch without Docker. The server imports and runs on Windows, but the
full backend test suite runs on Linux (WSL on Windows), not natively, so treat this as experimental.

```powershell
winget install --id Git.Git -e
winget install --id astral-sh.uv -e
```

Close PowerShell and open a new window so `git` and `uv` are on `PATH`, then:

```powershell
git clone https://github.com/LaserLloyd/DisPatch_Chat.git
cd DisPatch_Chat\backend
uv sync
uv run uvicorn app.main:app --port 8765
```

`uv` fetches a Python for you (`backend\.python-version` pins 3.12 to 3.14). In a second window:

```powershell
curl.exe -s http://localhost:8765/api/health
```

Open <http://localhost:8765> on this PC and follow the wizard; it needs no token from this machine.

| Pros | Cons |
| --- | --- |
| Smallest install and fastest edit-and-reload loop | Experimental on Windows; no service wrapper, so it stops when you close the window |
| Sees the host, so agent and file features work | You manage updates; data is in `.local\share\local-chat` under your user folder |

### Linux

On a bare Ubuntu or Debian image `git` and `curl` are missing, so the blocks install them first.

#### 1. Docker Compose (simplest)

Choose this for a home server or Raspberry Pi 4/5. Images build for amd64 and arm64.

```bash
sudo apt-get update && sudo apt-get install -y git curl ca-certificates
curl -fsSL https://get.docker.com | sh
git clone https://github.com/LaserLloyd/DisPatch_Chat.git
cd DisPatch_Chat
sudo docker compose up -d
sudo docker compose ps
sudo docker compose logs app | grep "SETUP TOKEN"
curl --retry 30 --retry-connrefused -s http://localhost:8765/api/health
```

Open <http://localhost:8765> (or `http://<this-machine>:8765` from another device) and paste the token
into the wizard. Skip the second line if Docker is already installed; add your user to the `docker`
group to drop `sudo`. No `.env` key is required. To keep it to this machine only, put
`BIND_ADDR=127.0.0.1` in `.env` before `up`. To add voice chat, see [Add voice chat](#add-voice-chat).
If you run your own fork, one line repoints
every image label, the in-app source link and the issue links:

```bash
grep -rlE 'LaserLloyd/DisPatch_Chat|ghcr.io/laserlloyd/' --exclude-dir=.git . \
  | xargs sed -i -e 's|LaserLloyd/DisPatch_Chat|myuser/DisPatch_Chat|g' -e 's|ghcr.io/laserlloyd/|ghcr.io/myuser/|g'
```

| Pros | Cons |
| --- | --- |
| Data on the `dispatch-data` volume, read-only image, a backup before each migration | Image is about 840 MB (about 1.7 GB with voice) |
| Starts at boot (`restart: unless-stopped`) with no unit files | Agent and host-control features cannot see the host from inside the container |
| Upgrade and rollback are one command each | Compose published on all interfaces by default; set `BIND_ADDR` if you do not want that |

#### 2. Native, with uv from a clone (hackable)

Choose this to read or change the code, or to run it in a terminal.

```bash
sudo apt-get update && sudo apt-get install -y git curl ca-certificates
curl -LsSf https://astral.sh/uv/install.sh | sh
source "$HOME/.local/bin/env"
git clone https://github.com/LaserLloyd/DisPatch_Chat.git
cd DisPatch_Chat/backend
uv sync
uv run uvicorn app.main:app --port 8765
```

In a second terminal: `curl -s http://localhost:8765/api/health`. The server binds loopback, so the
wizard needs no token from this machine. Add `--host 0.0.0.0` to reach it from other devices (then the
wizard on those devices asks for the token printed in this terminal).

| Pros | Cons |
| --- | --- |
| Smallest and fastest: reload on change, run the tests | Stops when the terminal closes; no autostart |
| Sees the host, so agents and file features work | You manage uv, Python and updates |

#### 3. Native, as a systemd user service

Choose this for an always-on box where DisPatch should reach things in your home directory (an agent
CLI, for example). It is method 2 plus a unit.

```bash
sudo apt-get update && sudo apt-get install -y git curl ca-certificates
curl -LsSf https://astral.sh/uv/install.sh | sh
source "$HOME/.local/bin/env"
git clone https://github.com/LaserLloyd/DisPatch_Chat.git ~/dispatch
cd ~/dispatch/backend
uv sync --frozen --no-dev
mkdir -p ~/.config/systemd/user
sed "s#__APP_DIR__#$HOME/dispatch#g" ~/dispatch/deploy/systemd/dispatch-user.service > ~/.config/systemd/user/dispatch.service
systemctl --user daemon-reload
systemctl --user enable --now dispatch
sudo loginctl enable-linger "$USER"
curl --retry 30 --retry-connrefused -s http://localhost:8765/api/health
journalctl --user -u dispatch | grep "SETUP TOKEN"
```

`enable-linger` is the step people forget: without it the service stops when your last session ends and
does not start at boot. The unit binds `0.0.0.0`, so paste the token printed by the last command into the wizard.
For a locked-down system service run by its own account, see
[docs/deploy-bare-metal.md](deploy-bare-metal.md).

| Pros | Cons |
| --- | --- |
| Autostart, restart on failure, logs in `journalctl` | Needs systemd and the linger step; no container isolation |
| Agent and host features work | You update it by hand (`git pull`, `uv sync`, restart) |

#### 4. Docker stack with StudioForge (a local model server)

Choose this when you want DisPatch and a local GPU model server (StudioForge) on one private network,
with DisPatch's first connection already pointing at it. It needs an NVIDIA GPU and the
[NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html).

```bash
git clone https://github.com/LaserLloyd/DisPatch_Chat.git
cd DisPatch_Chat
cp deploy/compose/stack.env.example deploy/compose/stack.env
sed -i 's/^STACK_MODEL=.*/STACK_MODEL=your-model-id/' deploy/compose/stack.env
P="sudo docker compose -f deploy/compose/stack.yml --env-file deploy/compose/stack.env"
$P up -d
$P ps
$P logs dispatch | grep "SETUP TOKEN"
```

Replace `your-model-id` with the model you will load in StudioForge. `STACK_MODEL` is the one key to
set; add `SF_OWNER_PASSWORD` (10 or more characters) to `stack.env` to choose the StudioForge owner
password, otherwise one is generated into `/data/owner-password.initial` on its volume. Put your GGUF
files in `deploy/compose/models/`, load one at <http://localhost:8080>, and give the DisPatch
connection a StudioForge key (see [docs/deploy/stack.md](deploy/stack.md)). Podman, AMD and
no-GPU variants, and the optional offline-Wikipedia profile are in the same page.

| Pros | Cons |
| --- | --- |
| Chat and model server wired together, volumes for both | Needs an NVIDIA GPU and the container toolkit |
| One command to start, update and stop both | Larger download; StudioForge builds its engine on first use |

### macOS

Not tested by us and not part of CI. Docker Desktop for Mac should run Docker method 1 as written
(`brew install git` and `brew install --cask docker`, then the same `git clone`, `docker compose up -d`
and `docker compose logs app | grep "SETUP TOKEN"` lines without `sudo`). The native method should work
with `brew install git uv`, then Linux method 2 from the `git clone` line.

### Add voice chat

Voice is the separate [DisPatch_Voice](https://github.com/LaserLloyd/DisPatch_Voice) add-on. In Docker,
build the image with it and ffmpeg and libopus included (about 1.7 GB, and the build takes up to five minutes), then press **Download** under Settings, Voice:

```bash
echo "VOICE=1" >> .env
sudo docker compose up -d --build
```

On a native install, install the add-on into DisPatch's own environment and the two system programs, then
restart DisPatch and use Settings, Voice (details: [docs/voice.md](voice.md)). Run the last line from your DisPatch clone's top folder. A later `uv sync` removes a pip-installed add-on, so repeat it after one:

```bash
sudo apt-get update && sudo apt-get install -y ffmpeg libopus0
git clone https://github.com/LaserLloyd/DisPatch_Voice.git ~/DisPatch_Voice
cd backend && uv pip install --python .venv/bin/python ~/DisPatch_Voice
```

### Upgrade and uninstall

| Method | Upgrade | Uninstall |
| --- | --- | --- |
| Docker Compose | `git pull`, then `docker compose up -d --build` (or `docker compose pull && docker compose up -d` if you set `IMAGE` to a published image). The first start of a new version copies the databases to `/data/backups/<version>-<time>/` and keeps the newest 5. Roll back with `git checkout <tag>` and the same command | `docker compose down` keeps the `dispatch-data` volume; `docker compose down -v` deletes your chats |
| Native (uv, systemd) | `git pull`, `cd backend && uv sync` (add `--frozen --no-dev` for the service), then restart | Remove the unit (`systemctl --user disable --now dispatch`) and the clone; your data stays in `~/.local/share/local-chat` |
| Stack | Same as Docker Compose, with the `-f deploy/compose/stack.yml --env-file deploy/compose/stack.env` flags | `down` keeps the four volumes; `down -v` deletes them |

Back up a Docker install with the app stopped:
`docker run --rm -v dispatch-data:/data:ro -v "$PWD":/backup alpine tar czf /backup/dispatch-data.tgz -C /data .`
and restore by extracting into a fresh volume, then `chown -R 1000:1000 /data`
([docs/deploy-docker.md](deploy-docker.md)). `down -v` and `docker volume rm` are the only ways to
lose the data by accident.

### First run

The wizard has six short steps: the first Admin account, a model server (it looks for StudioForge, LM Studio
and Ollama, or takes an API key), voice, people (User and Basic profiles), network exposure, and a checklist. Every step is also available from the command line
([docs/first-run.md](first-run.md)). After that, everything is in the gear menu, in nine sections with one search box: **AI & Connections**
(the services you use, with **What is set up** at the top: one row per job, the service doing it now and
whether it works), **Characters**, **People & Access**, **Tools**, **System** (health and backups), **Help** and the rest ([docs/settings.md](settings.md),
[docs/connections.md](connections.md), [docs/characters.md](characters.md),
[docs/backups.md](backups.md)).

### Ports

| Port | Who | Notes |
|---|---|---|
| **8765** | DisPatch (this app: web UI, REST and the WebSocket) | The only port to expose. Loopback unless you say otherwise (`--host`; in Docker see the bind-address note below). |
| 1234 | StudioForge's OpenAI-compatible gateway, or LM Studio | Where the wizard looks first. A connection to it, not something DisPatch opens. |
| 8080 | StudioForge's control panel, or a llama.cpp server | Optional pane (`connections.studioforge_panel`). |
| 1235 | StudioForge's watchdog sidecar (MCP and `/health`) | Published by the Docker stack (`deploy/compose/stack.yml`), not opened by DisPatch. |
| 11434 | Ollama | Found by the wizard. |
| 8090 | InfoForge's offline-Wikipedia server (`kiwix-serve`) | Only the `infoforge` command talks to it; see [docs/integrations.md](integrations.md). |
| 3080 | `dsh web` (the optional coding-agent pane) | Loopback only. |

DisPatch never opens another port. Everything above except 8765 is somewhere you
*connect to*.

Bind address in Docker: the plain `docker-compose.yml` publishes 8765 on `0.0.0.0` by default
(reachable from your LAN; set `BIND_ADDR=127.0.0.1` to keep it to this host), while the
[stack](deploy/stack.md) (`deploy/compose/stack.yml`) publishes every port on `127.0.0.1` by default.
