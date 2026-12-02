# Voice chat: install, data and what is left

Voice chat is the separate **[DisPatch Voice](https://github.com/LaserLloyd/DisPatch_Voice)**
add-on (MIT). DisPatch is the host: it loads the add-on, gates its routes and
sockets, and gives it folders, a credential store and a settings writer
([extensions.md](extensions.md#host-services-folders-credentials-settings)). The
add-on's own documentation (`docs/voice-chat/`) covers how a conversation works.
This page is about getting it running, where its data lives, and how many things a
person has to touch.

## Docker: one build flag, then one Settings page

```bash
# .env:  VOICE=1        (optional: VOICE_REF=refs/tags/v1.6.0 once that is released)
docker compose up -d --build
```

Then, in the app, **Settings → Voice**: switch voice on and press **Download**.
That is the whole setup. There is no terminal step after the image is built and no
restart after the download: the add-on registers its speech engine as soon as the
models are on disk.

What `VOICE=1` puts in the image:

| | |
|---|---|
| the add-on | installed from `VOICE_REF` (default: `refs/heads/main` of the add-on, the 1.6.0 line; the moving `v1` tag still names 1.5.0), or from a local directory (`VOICE_SRC=local` with `--build-context voice-src=<dir>`, see [extensions.md](extensions.md#1-install-it)) |
| `ffmpeg` | decodes the clip you upload to clone a voice |
| `libopus0` | the codec of the low-bandwidth voice link (without it the link stays on raw PCM) |
| the models | **not** baked in; the page downloads them into the data volume |

With Podman on an SELinux host (Fedora, RHEL), label a local `--build-context`
directory for containers first, or the build cannot read it:
`chcon -R -t container_file_t <dir>`.

`ffmpeg` is the expensive part: on Debian it brings a long list of libraries with
it, so a `VOICE=1` image is about 0.84 GB larger than the base image (measured on
the 3.0 refactor build: 872 MB without, 1.71 GB with). A leaner ffmpeg (a pinned
static build copied in from another stage) would cut most of it; that is a choice
about a third-party binary, so it is left to a decision.

### Where the data lives (all under `/data`, nothing in the image layer)

| path | what | survives an image update |
|---|---|---|
| `/data/models/speech/`, `/data/models/chatterbox/` | the downloaded models (~1.4 GB) | yes |
| `/data/voice.yaml` | the add-on's settings | yes |
| `/data/voices/` | recorded and cloned voices | yes |
| `/data/ext/voice/secrets.json` (0600) | the GPU-rig token, in the host credential store | yes |
| `/data/ext/voice/cursor.sqlite` | what each voice chat has submitted | yes |

`/data/models` was `/data/speech-models` before 3.0. DisPatch moves the old folder
at start, once and without overwriting; see
[extensions.md → The models folder](extensions.md#the-models-folder).

The container runs with a read-only root (`read_only: true`, `/tmp` on tmpfs): the
token, the settings and the models are all under `/data`, and nothing writes to the
home folder.

## Without Docker

```bash
uv pip install --python .venv/bin/python "dispatch-voice @ git+https://github.com/LaserLloyd/DisPatch_Voice@v1"
# restart DisPatch, then Settings → Voice → switch on → Download
```

You also need `ffmpeg` (voice cloning) and, optionally, libopus on the host; Settings
→ Voice names what is missing, with the install command for your system.

## The status bar

At the top of Settings → Voice, a one-line bar says what DisPatch found while the add-on is not
running. Once the add-on runs, the bar goes and the add-on's own page (with its own status line)
takes its place.

| Bar | Meaning |
|---|---|
| Voice chat is not installed. It is an add-on; how to add it is below. | The add-on is not installed. The install steps are below the bar. |
| The voice add-on is installed but not running. The reason is below. | It is installed but failed to start, does not match this DisPatch, or is switched off. The reason is below the bar. |

After installing, restart DisPatch and press **Check again** on the page; no browser reload is needed.

## Who can use it

| Who | What |
|---|---|
| Admin | Everything: the switch, server settings, household voices, the lab, the GPU rig, models. |
| User | Voice calls with the characters they can chat with, Settings → Voice (once the add-on is installed), the voice list and samples (`use_voice`), and cloning their own voices (`voice_lab`). Changing the server's voice setup is refused (`manage_plugins`). |
| Basic | Voice calls (`use_voice`), the built-in voices and samples. Cloning (`voice_lab`) is off until an Admin switches it on. |
| The shared DisPatch profile (what a locked or unsigned device lands on) | Voice calls and the built-in voices. Voice cloning is never effective there, whatever its role says. |

Voice has no quiet hours or minute limits any more: nothing is metered per profile.

### Whose voice is it (per-profile clones)

With **DisPatch Voice 1.6.0 or later**, a cloned voice belongs to the profile that made it (older add-ons
keep every clone route Admin-only, so nobody can create a household-wide clone by accident). DisPatch gates the
coarse permission and hands the add-on who is calling; the add-on enforces ownership.

| Action | Who |
|---|---|
| List, pick, hear a sample | household voices and your own clones; never another profile's, not even an Admin's |
| Create | a profile with `voice_lab`; the clone is yours (an Admin can make one household-wide) |
| Rename, delete, try a line | the owner; Admins for household voices; anyone else gets a 404 |
| Household <-> personal | Admins only |
| Default voice, narrator voice | household voices, set by an Admin |
| Download the recordings | the owner; Admins for household voices |
| Speak as a bot's voice | household voices for any bot; a personal clone only for a personal bot owned by the same profile |
| Profile deleted, or User -> Basic | its clones are deleted; **Reset to default keeps them** |

A bot copied into another profile keeps the source's voice only if the new owner may use it. The details and the
host hooks (`ctx.caller`, `ctx.register_voice_access`, `ctx.register_profile_data`) are in
[extensions.md](extensions.md#voice) and the add-on's own documentation.

## Touch points for CPU voice

One thing a person has to *do*, counted from a fresh install in the order they happen.
A restart counts, a click on the first page counts. The audit started at 4 (install
the package, fetch the models, restart, switch on) and the 1.6.0 review at 4 again
(install, restart, one Settings page, a second restart after the download).

| install | touch points now |
|---|---|
| **Docker, image built with `VOICE=1`** | **1**: Settings → Voice (switch on, Download). The build flag belongs to building the image; there is no step after it. |
| Docker, image built without voice | 2: rebuild with `VOICE=1`, then Settings → Voice |
| `uv` on a host | 3: install the package, restart, Settings → Voice |
| a GPU rig on top | the address and the token are two more fields on the same Settings page |

What was exercised on a `VOICE=1` image (a scratch volume, port 18765, read-only
root): the voice status, settings schema, providers and `/ext/voice/*` assets; a
model download started and cancelled with no partial file left; the rig token saved
under the read-only root; a setting changed; the container removed and started again
on the same volume with the token, the setting and the downloaded file intact; and a
volume carrying the old `speech-models` folder, which moved to `models`. Nobody was
timed, and the full 1.4 GB download was not run.

### What is left

1. **The `VOICE=1` choice is made when the image is built.** The published image has
   no voice add-on and a read-only image cannot install one at run time. Installing
   the add-on from Settings → Tools (and shipping a voice image variant) is the
   plugin work, not this one.
2. **Cloned-voice management still waits for one restart** if the models were
   downloaded *after* DisPatch started: the `/api/voice/profiles` router is sealed
   when the add-on sets up. Speaking replies, in the stock voice, works without it;
   the page says so after the download.
3. **The image size** above. And the first download needs the network from inside the
   container (GitHub and Hugging Face).
4. **The add-on pin.** `VOICE_REF` points at `main` until 1.6.0 is tagged; the `v1`
   install command on the "add voice" page installs 1.5.0 until the tag moves. Both
   are one-line changes at release (the TODO in the Dockerfile and `VOICE_TAG` in
   `js/voice-absent.js`).
5. **Two status hints still name the terminal** (`dispatch-voice fetch-models` in the
   add-on's `missing` list). They are hints beside a working button, not steps.
6. **The first-run Admin account** is DisPatch's own step, not voice's.

## Related

- [extensions.md](extensions.md): the host side of every extension, including the
  folders, the credential store and the settings writer used above.
- [deploy-docker.md](deploy-docker.md): the compose setup, volumes and backups.
- [voice-drive-mode.md](voice-drive-mode.md): the old name.
