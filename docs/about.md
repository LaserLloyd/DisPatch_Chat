# Deployment, security, data and development

## Deployment

| Platform | Guide | Notes |
|---|---|---|
| Docker / Compose | [docs/deploy-docker.md](deploy-docker.md) | Recommended. amd64 + arm64 |
| Raspberry Pi | [docs/deploy-raspberry-pi.md](deploy-raspberry-pi.md) | Pi 4/5. Read the SD-card section |
| Windows | [docs/deploy-windows.md](deploy-windows.md) | Native (`uv sync` + `uv run uvicorn`, see Install), or Docker Desktop / WSL2 for a 24/7 service |
| Bare Linux | [docs/deploy-bare-metal.md](deploy-bare-metal.md) | systemd unit, system or user |

### Reaching it from outside your house

DisPatch does not depend on any commercial mesh VPN, but a private network is
the simplest way in. The methods, in the order most people should try them, are
in [docs/remote-access.md](remote-access.md):

1. **Tailscale (recommended).** `tailscale serve --bg 8765` gives you a private
   https address for your own devices. No open port, no domain needed.
2. **Reverse proxy with a real certificate** (Caddy + Let's Encrypt). Your own
   domain, and TLS terminates on *your* hardware.
3. **Behind CGNAT?** A cheap VPS forwarding raw TCP to a WireGuard tunnel. Your
   traffic stays encrypted end-to-end past the VPS, which only sees ciphertext.
4. **Home network only.** Perfectly valid. The docs cover getting real
   certificates for a private network so browsers stop complaining.

Passkeys are bound to the hostname you register them on, so pick a name you
will keep. With your own domain you can change how you reach the box without
invalidating every device.

## Security

Read [SECURITY.md](../SECURITY.md) for the reporting process and
[docs/security.md](security.md) for the hardening guide. The short version
of what you are trusting:

- **Your host is the trust boundary.** Anyone with shell access, or read access
  to the data directory, can read everything. The database is not encrypted at
  rest — use full-disk encryption if you need that.
- **Messages are not end-to-end encrypted**, and cannot be while a server stores
  history and hands text to agent backends. Transport is TLS; storage is your
  filesystem. Anyone claiming otherwise about an app shaped like this is
  selling something.
- **Profiles are privacy, not walls.** A profile's chats are private to it, Admins
  included, but an Admin has host access and can download backups, and an
  agent-backed character runs with your user's rights on the host (hence the
  separate `dispatch_agents` permission). See [docs/security.md](security.md).
- **The Owner holds the host.** Things that run code or read files on the host
  computer are the first, protected Admin's alone; other Admins run the household.
  See [docs/security.md](security.md#what-only-the-owner-can-do).
- **Privacy mode** lets a device hold nothing locally: no offline cache, no
  saved settings, no persistent session. See
  [docs/security.md](security.md#privacy-mode).

## Your data

Everything lives in one directory (`~/.local/share/local-chat` by default,
`/data` in the container images, `DISPATCH_DATA_DIR` to move it):

```
data/
├── chats.db                      # SQLite — messages, threads, profiles, devices, sessions, settings, agents
├── media/                        # inline images and video
├── files/                        # file-server attachments
├── avatars/                      # avatar pools drawn by new threads
├── reactions/                    # reaction images: pack, per-bot pools, spent
├── backups/                      # rotating snapshots, integrity-checked
├── logs/
├── config.yaml                   # your bot roster and settings
├── reactions.yaml                # the named, reusable reaction pack
├── reaction-prompts-<bot>.yaml   # per-bot image prompt bank
└── .instance.lock                # single-process guard; ignore it
```

Back it up by copying the directory. Migrate hosts by moving it. Delete it and
DisPatch starts fresh. There is no hidden state anywhere else, and nothing is
transmitted off the machine unless you configure an agent backend that does so.

## Development

```bash
cd backend
uv sync                 # Python 3.12+
uv run pytest           # the test suite (on Linux, or in WSL on Windows)
uv run uvicorn app.main:app --reload --port 8765
```

The full backend suite runs on Linux (use WSL on Windows). Native Windows runs a subset: everything collects and
`-k` or a file path works (`uv run pytest tests/test_route_table.py -q`), but 136 tests fail on a Windows host at
3.0.0 because they depend on POSIX file modes, `/tmp` and process groups. See [docs/development.md](development.md#windows).

The frontend has **no build step** — it is ES modules and CSS served as-is.
Edit a file, reload the page. Cache busting is two moves, not one: bump the
asset's own `?v=N` counter where it is referenced, and bump the `CACHE` constant
in `sw.js` to invalidate the shell.

Before opening a pull request:

```bash
python3 scripts/scrub_check.py      # no private data may enter the repo
uv run --python 3.12 python scripts/check-locales.py   # translations complete, consistent and safe (needs Python 3.12+)
cd backend && uv run pytest -q     # Linux or WSL; on native Windows run a subset (see above)
```

## Roadmap

4.0 shipped the multi-user design as chat-first profiles: private chats per profile,
roles, household and personal bots. 4.3 added agent schedules, a command-line agent
backend and a Claude Managed Agents backend (off by default, not yet verified against the
live service). Designed in detail and not yet built:

- **TOTP and passkeys** ([docs/design/remote-access-and-auth.md](design/remote-access-and-auth.md))
  — a second factor and the honest account of where passkeys help and where they
  cause self-hosting pain. Passwords, PINs and recovery codes exist today.

## Translating

Every string lives in `frontend/static/locales/<lang>.json`. Adding a language
is one file and one line — no code. See [docs/i18n.md](i18n.md).
Translation contributions are very welcome and are the easiest way to help.

## License

Copyright 2026 Laser Lloyd. <!-- scrub-ok: the copyright holder is named on purpose — this line mirrors the notice in LICENSE. -->

MIT No Attribution ([MIT-0](../LICENSE)). You don't need to credit this project — but if you do, a link back is appreciated.
You can run, modify, share and sell it freely, with no notice to keep, and it comes with no warranty.
Earlier releases were MIT.

The vendored third-party libraries in `frontend/static/vendor/` keep their own
licences (MIT, BSD-3-Clause, Apache-2.0/MPL-2.0) — inventory and full licence
texts in
[frontend/static/vendor/README.md](../frontend/static/vendor/README.md).

**Voice chat** is the separate DisPatch Voice add-on (MIT); it carries the
attribution for the speech models and libraries it installs or downloads.
Its optional Kokoro built-in voices are a further plugin licensed
GPL-3.0-or-later. DisPatch itself contains no speech code — see
[docs/extensions.md](extensions.md#voice).
