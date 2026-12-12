# Building your own tools

A **tool** is something you open inside DisPatch: a page, a website or a whole
app. This guide says which kind to pick, what each one needs, and what DisPatch
does and does not do for you. Settings → Tools has an **Add a tool** button that
walks through the same choices.

There are four kinds. Pick the simplest one that does the job.

| You want | Kind | Who can add it | Where it runs |
|---|---|---|---|
| A button to a website, on one device | **Shortcut** (not a tool; see below) | anyone, for their own device | in your browser |
| Another website, inside DisPatch, for everyone | `url` | an Admin | on that site's server |
| A folder of web pages that already sits on the DisPatch computer | `static` | the Owner only | read from disk by DisPatch |
| A feature with its own server code (an API, a database, a bot) | `app` | whoever can install files on the DisPatch computer | inside the DisPatch server |

New **lookups** (the things a bot can call, such as a weather query) are not
tools; they come from extension packages. See
[Lookups](#lookups-for-bots).

## Shortcuts

A shortcut is a button on this device's menu bar that opens a website in a new
tab (or a local file in the viewer). It is stored in the browser, belongs to the
device and never reaches the server. Anyone can add one under Settings → Tools →
Shortcuts on this device. Nothing else on this page applies to it.

## The tools file

Tools are rows in `tools.yaml` in DisPatch's data folder. The Settings table
reads and writes the same file, so you can use either. The file is checked
strictly: an unknown key is refused (a typo never silently means "default"), and
a malformed file is logged and ignored, so a typo cannot take the app down.

Fields every page tool (`static` and `url`) accepts:

| Key | Meaning |
|---|---|
| `id` | Short name: 1 to 40 lower-case letters, digits or hyphens. Unique, and not a bot id. |
| `title` | Label, 1 to 80 characters (default: the id). |
| `icon` | A short glyph, up to 16 characters. |
| `kind` | `static` or `url` (or `builtin` / `app`, below). |
| `enabled` | `true` (default) or `false`. A switched-off tool is hidden and its address answers 404. |
| `open` | `frame` (default: in the full-width pane) or `window` (in its own browser tab). |
| `window` | Optional size and layout hints for when it opens as a window. See `docs/design/app-windows.md`. |
| `safe` | Legacy flag; accepted and never read. |

### A website (`url`)

```yaml
tools:
  - id: status-board
    title: Status board
    icon: 📈
    kind: url
    url: https://status.example.org/
    remote_url: https://dispatch-host.example.net:8452/   # optional
```

- `url` must be `http` or `https` with a host.
- `remote_url` is framed instead when DisPatch is not opened on the DisPatch
  computer itself (a phone, for example). Without it, an address that points at
  the computer's own loopback shows a "host only" note elsewhere.
- DisPatch frames the page; it cannot make a site that forbids framing work. Such
  a page reports that it refuses to be embedded and offers to open in its own
  tab (set `open: window` to make that the default).
- The page is somebody else's. What it does with what you type is up to that
  site.
- A URL tool may also point at one of DisPatch's **own** pages under another
  address, to open an app in its own tab from every device:

  ```yaml
    - id: board-tab
      title: Board
      kind: url
      open: window
      url: http://127.0.0.1:8765/apps/board/
      remote_url: https://dispatch-host.example.ts.net/apps/board/
  ```

  Opened from a signed-in DisPatch tab it arrives signed in as the same profile
  (a launch ticket); opened any other way it asks for the PIN on that address
  and then goes to the page. See [apps.md](apps.md), "An app in its own tab, at
  any address".

### A page folder (`static`)

```yaml
tools:
  - id: team-report
    title: Team report
    kind: static
    root: /srv/dispatch-tools/team-report   # absolute path, must exist
    entry: index.html                        # default index.html
```

- `root` is an absolute directory that exists on the DisPatch computer. DisPatch
  serves it read-only at `/tools/<id>/`.
- `entry` is the start page, a relative path inside `root`, with no `..` and no
  hidden (dot) parts.
- **The root must sit outside DisPatch's own data folder.** A root at or under
  the data folder is refused, because that folder holds chats, files and the
  tools file itself. Folders DisPatch never serves (secrets, key stores) are
  refused too, and the whole filesystem is too broad.
- **Only the Owner can add a page folder or move its root**, in Settings or by
  API. A page folder shows files from the computer's disk, so it is a
  host-level choice. An Admin who is not the Owner sees the choice disabled.
- Requests are resolved strictly: a path that leaves the root, dot-files,
  secret-shaped file names and files over 64 MB all answer the same 404.
- The page is framed in a **sandbox** (scripts, forms and pop-ups allowed; no
  access to DisPatch's cookies or storage). Write it as a normal static site:
  relative links, no server code. Because it is sandboxed, give it its data by
  baking it into the files rather than calling DisPatch's API.
- A page can have a refresh command that regenerates it (a fixed list of
  arguments, never a shell string). It can only be written by editing the file,
  never through Settings:

```yaml
    refresh:
      argv: [python3, build_report.py]
      cwd: /srv/dispatch-tools/team-report    # default: root
      timeout_s: 300                          # default 300, at most 3600
```

### An app (`app`)

An app is a Python package with a backend, a page on DisPatch's own origin, its
own strings and optionally its own bot. It runs inside the DisPatch server with
the signed-in person's session, so only trusted code is ever loaded as one. The
manifest, the `build(ctx)` entry point, gating, static serving and tests are
covered in [apps.md](apps.md).

An app placed in the data folder loads only when you add a row yourself, by
editing the file (Settings can switch an app on and off but never introduces
the trust):

```yaml
tools:
  - id: my-app
    kind: app
    trusted: true
```

After changing an app's backend, restart DisPatch: apps load once at start.

### Lookups for bots

Live lookups are code that a bot's model calls with arguments it chooses, so they
are installed as part of an **extension package**, never pasted in through a
form. See "Live tools from a package" in [extensions.md](extensions.md). The
install-wide switch and the list of lookups are in Settings → Tools. The web
search engine itself is chosen in Settings → AI & Connections.

## What DisPatch guarantees

- **Sign-in comes first.** Every tool page and API is behind the DisPatch
  session. There is no anonymous route to a tool.
- **Who can open what.** Admins can open and configure every tool. Another profile
  sees only what it was granted: the `use_tools` permission opens enabled page
  and website tools; a built-in panel or app can be granted one at a time with
  `use_tools:<id>` in People. An app can name a different permission in its own
  manifest.
- **Who can change what.** Adding, removing or switching tools needs the
  plugins permission (Admin); page folders and the trust flag are narrower, as
  above.
- **Page tickets.** A sandboxed page cannot send the session cookie for its own
  stylesheets and scripts, so DisPatch redirects the framed page to a short-lived
  address scoped to that one tool's folder. Relative links keep working;
  the address stops working after it expires and is useless for any other tool.
- **Apps and page folders run on the DisPatch computer** with that computer's
  access. A website tool runs on someone else's server.

DisPatch does not scan a page folder or an app for what it does. Install only
code you wrote or have read.

## Testing a tool locally

Use a scratch copy of DisPatch so nothing in your real data changes:

```sh
cd backend
export DISPATCH_DATA_DIR="$(mktemp -d)"
uv run uvicorn app.main:app --port 8799
```

Open `http://127.0.0.1:8799/`, sign in, and add the tool from Settings → Tools,
or write a `tools.yaml` into the scratch data folder before starting. Check:

1. The tool appears in the Tools menu and opens.
2. Its start page loads and relative links work inside the frame.
3. A profile without the permission gets a refusal, not the page.
4. The tool is gone after you switch it off.

For an app, run its tests as described in [apps.md](apps.md#tests).
