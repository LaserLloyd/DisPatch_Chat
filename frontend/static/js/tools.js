// Tools — the rail group, the generic full-page tool pane, and Settings → Tools.
//
// Contract: docs/design/2026-09-25-tools-plugins.md. A tool is an entry in the
// data dir's tools.yaml (never in git); the server lists them at /api/tools,
// serves a static tool's pages at /tools/<id>/ and runs its optional refresh.
//
// Four kinds, one rail:
//   builtin — the panes main.js already owns (Harness, StudioForge,
//             Emails, Clients) and the tiles an installed EXTENSION registers
//             through its shell (js/ext-sdk.js `tools.register` — the voice
//             add-on's Voice cloning, Built-in voices and Voice lab; opt-in:
//             off unless tools.yaml switches them on). This module only draws
//             their tile and calls the opener it was handed; their views are
//             someone else's.
//   app     — a trusted package under apps/<id>/ (docs/design/2026-09-25-
//             apps.md): its page is framed from /apps/<id>/ with NO sandbox —
//             it is repo code on our own origin and calls its own API with the
//             session cookie. It talks to the shell only through postMessage
//             (js/app-sdk.js); the listener below accepts nothing that is not
//             from our origin AND from the frame on screen.
//   static  — a directory on the host, framed from /tools/<id>/ with NO
//             allow-same-origin: the page may run its own JS but cannot touch
//             DisPatch's cookies or DOM (the server's CSP says the same).
//   url     — someone else's page, framed as-is. Loopback addresses only load
//             when DisPatch itself was opened on the host (the Harness rule).
//
// How a tool opens (`open`, from the server's row): 'frame' — the pane — or
// 'window', its own browser tab. Some pages refuse every embed (StudioForge's
// panel sends X-Frame-Options: DENY + frame-ancestors 'none', so framed it can
// only ever be an empty rectangle); for those a click LAUNCHES the page
// instead of opening a blank pane, and the StudioForge builtin defaults to it.
// A launch needs a user gesture (a popup blocker is right to refuse anything
// else), so a hash-restore of such a tool opens the pane with a card and one
// button. A framed tool that turns out to be unembeddable, unreachable, empty
// or stuck gets the same themed card with "Open in a new window" rather than
// a blank pane. `open` only moves WHERE a page opens: every gate on WHO
// may open it (the profile's permissions, the loopback rule) runs first, unchanged.
//
// The four builtin panes put `tool-full` on <body>: the thread column goes away
// and the pane owns the content area; their close hands the previous selection
// back to main.js.
//
// Every app / static / url tool opens in a WINDOW instead (js/appwin.js, docs/
// design/app-windows.md): float, dock left/right beside the chat, full, or a
// sheet on a phone; Back to chat turns it into a pill in a tray at the bottom
// of the chat column and keeps its frame alive. The chat's selection is never
// taken over by a window. (This replaced the split view and the phone return
// chip of the same day.)
//
// Pure-ish module: no side effects at import time (it is in sw.js SHELL and
// imported by main.js). main.js injects everything app-shaped via wireTools().

import { api } from './api.js?v=40';
import { SOURCE_URL } from './about.js?v=28';
import { t, relTimeLong } from './i18n.js?v=5';
import { el, railIcon, RAIL_ICONS, spriteIcon } from './util.js?v=24';
import { card, row as setRow, toggle, check, actions, button, more } from './settings-ui.js?v=1';
import {
  setHost as winSetHost, openWindow as winOpen, minimizeWindow as winMinimize, closeWindow as winClose,
  closeAll as winCloseAll, setProfile as winSetProfile, syncKnown as winSyncKnown, setLive as winSetLive,
  setTitle as winSetTitle, visibleId as winVisibleId, visibleLayout as winVisibleLayout,
  coversChat as winCoversChat, repaintAll as winRepaint, isMinimized as winIsMinimized, wireAppWindows, afterHistory as winAfterHistory,
  recordFor as winRecord, windowIds as winIds, retryLoad as winRetryLoad,
} from './appwin.js?v=4';

// Builtin ids are the pseudo-bot ids main.js has always used, in rail order.
// `icon` names a RAIL_ICONS entry: a builtin tile is chrome, so it is drawn in
// the same currentColor line art as the gear row, never a platform emoji.
// `paths` draws a line icon that is not in RAIL_ICONS (an extension's tiles
// carry their own). `optIn`: off unless tools.yaml has a row with
// `enabled: true`. `owner`/`open`: an extension's tile (registerExtTiles).
const BUILTINS = [
  { id: 'deepseek-harness', feature: 'harness', icon: 'terminal', name: 'harness.name', aria: 'harness.sidebar_aria' },
  { id: 'studioforge-panel', feature: 'studioforge', icon: 'tools', name: 'studioforge.name', aria: 'studioforge.sidebar_aria' },
  { id: 'mail-panel', feature: 'mail', icon: 'mail', name: 'mail.name', aria: 'mail.sidebar_aria' },
  { id: 'clients-panel', feature: 'practice', icon: 'users', name: 'clients.name', aria: 'clients.sidebar_aria' },
];
const BUILTIN_BY_ID = new Map();
const BUILTIN_BY_FEATURE = new Map();
function indexBuiltins() {
  BUILTIN_BY_ID.clear();
  BUILTIN_BY_FEATURE.clear();
  for (const b of BUILTINS) { BUILTIN_BY_ID.set(b.id, b); BUILTIN_BY_FEATURE.set(b.feature, b); }
}
indexBuiltins();

const TILE_ID_RE = /^[a-z0-9-]{1,40}$/;
const TILE_FEATURE_RE = /^[a-z][a-z0-9_]{0,40}$/;

/**
 * An extension's rail tiles (js/ext-sdk.js `shell.tools.register`). Each is
 * `{ id, feature, iconPaths, nameKey, ariaKey, open(id) }`: the id and feature
 * of the builtin row the extension's backend registered, the line icon, its
 * own locale keys, and the opener. Opt-in like every extension tool. Returns
 * dispose(). An id or feature a core tile owns is refused.
 */
export function registerExtTiles(owner, tiles) {
  const added = [];
  for (const tile of Array.isArray(tiles) ? tiles : []) {
    const id = tile && tile.id;
    const feature = tile && tile.feature;
    if (!TILE_ID_RE.test(String(id || '')) || !TILE_FEATURE_RE.test(String(feature || ''))) {
      throw new Error(`tools.register: bad id/feature ${id}/${feature}`);
    }
    const cur = BUILTIN_BY_ID.get(id) || BUILTIN_BY_FEATURE.get(feature);
    if (cur && cur.owner !== owner) throw new Error(`tools.register: ${id} is taken`);
    if (cur) BUILTINS.splice(BUILTINS.indexOf(cur), 1);
    const b = {
      id, feature, icon: id, owner,
      paths: Array.isArray(tile.iconPaths) && tile.iconPaths.length ? tile.iconPaths.slice(0, 12) : null,
      name: String(tile.nameKey || ''), aria: String(tile.ariaKey || tile.nameKey || ''),
      optIn: true, open: typeof tile.open === 'function' ? tile.open : null,
    };
    BUILTINS.push(b);
    added.push(b);
  }
  indexBuiltins();
  if (deps) { renderToolRail(); if (toolsLoaded) winSyncKnown(); winRetryLoad(); }
  return () => {
    for (const b of added) {
      const i = BUILTINS.indexOf(b);
      if (i >= 0) BUILTINS.splice(i, 1);
    }
    indexBuiltins();
    if (deps) renderToolRail();
  };
}

/** Is `feature` an extension tile's? (main.js builtinOn asks.) */
export function isExtFeature(feature) {
  const b = BUILTIN_BY_FEATURE.get(feature);
  return !!(b && b.owner);
}

// A tools.yaml `icon` is what a person typed: usually one emoji. The handful
// below are the emoji people reach for when they mean a piece of CHROME (a
// report, a console, a mailbox), and the rail draws those in the theme's line
// art so a manifest tool sits beside the builtins and the gear row as one
// family. A RAIL_ICONS name (`icon: chart`) works too. Anything else is the
// person's own choice and is shown as typed — content, not chrome (see the
// note on RAIL_ICONS in util.js) — centred in the same themed tile.
const ICON_ALIASES = {
  '📊': 'chart', '📈': 'chart', '📉': 'chart',  // forgeui: allow-icons
  '🎛': 'tools', '🎚': 'tools',  // forgeui: allow-icons
  '💻': 'terminal', '🖥': 'terminal', '⌨': 'terminal',  // forgeui: allow-icons
  '✉': 'mail', '📧': 'mail', '📨': 'mail', '📬': 'mail',  // forgeui: allow-icons
  '👥': 'users', '👤': 'user',  // forgeui: allow-icons
  '💼': 'jobs', '📋': 'jobs',  // forgeui: allow-icons
  '🔗': 'link', '📁': 'folder', '📂': 'folder', '⚙': 'gear',  // forgeui: allow-icons
  '🔍': 'search', '🔎': 'search', '🗄': 'database', '💾': 'disk',  // forgeui: allow-icons
};
// Word names people (and app manifests) use for an icon the set already has
// under another name. `icon: clipboard` is the contract's own example.
const NAME_ALIASES = { clipboard: 'jobs', briefcase: 'jobs', report: 'chart', console: 'terminal' };

/** The RAIL_ICONS name a tool is drawn with, or null for a typed glyph. */
export function toolIconName(tool) {
  const b = tool && tool.kind === 'builtin' ? builtinOf(tool) : null;
  if (b) return b.icon;
  const raw = String((tool && tool.icon) || '').trim();
  if (!raw) return null;
  if (Object.prototype.hasOwnProperty.call(RAIL_ICONS, raw) && /^[a-z-]+$/.test(raw)) return raw;
  if (Object.prototype.hasOwnProperty.call(NAME_ALIASES, raw)) return NAME_ALIASES[raw];
  // U+FE0F (emoji presentation) is optional in YAML: 🎛 and 🎛️ are one icon.
  return ICON_ALIASES[raw.replace(/\uFE0F/g, '')] || null;
}

/** The glyph node for a tool: a line icon, or the typed emoji as text. */
export function toolGlyph(tool) {
  // A folded add-on group carries its first tab's line icon (an extension's
  // tile ids are not RAIL_ICONS names, so the lookup below would print one).
  if (tool && Array.isArray(tool.iconPaths) && tool.iconPaths.length) return railIcon(tool.iconPaths);
  const b = tool && tool.kind === 'builtin' ? builtinOf(tool) : null;
  if (b && b.paths) return railIcon(b.paths);
  const name = toolIconName(tool);
  if (name && RAIL_ICONS[name]) return railIcon(RAIL_ICONS[name]);
  const typed = (tool && String(tool.icon || '').trim()) || '';
  if (!typed) return spriteIcon('puzzle', 18);          // no icon given: the puzzle piece
  return el('span', { class: 'tool-glyph-text', text: typed });
}

/** The rounded tile a tool's glyph sits in — the bot tile's geometry, the
 *  theme's surface and border. `extra` adds size variants (Settings rows). */
export function toolTile(tool, extra = '') {
  const icon = !!toolIconName(tool) || !String((tool && tool.icon) || '').trim();
  return el('span', {
    class: 'bot-avatar tool-avatar ' + (icon ? 'tool-avatar-icon' : 'tool-avatar-glyph') + (extra ? ' ' + extra : ''),
    'aria-hidden': 'true',
  }, [toolGlyph(tool)]);
}

// Literal keys (not t(`tools.kind_${k}`)) so the i18n key scan can see them.
const KIND_LABEL = { builtin: 'tools.kind_builtin', app: 'tools.kind_app', static: 'tools.kind_static', url: 'tools.kind_url' };

// Same shape the server enforces. Checked here only to give a faster, inline
// answer — the server's 422 is the real gate.
const ID_RE = /^[a-z0-9-]{1,40}$/;

// The sandbox a static page gets. url tools add allow-same-origin: they are a
// different origin anyway, and most real web apps refuse to run without their
// own storage.
const SANDBOX_STATIC = 'allow-scripts allow-forms allow-popups';
const SANDBOX_URL = 'allow-scripts allow-forms allow-popups allow-same-origin';

// Fields the manifest schema accepts. Everything else in a ToolOut
// (has_refresh, builtin_feature) is output-only and must not be sent back —
// the schema is closed and would 422 it.
const WRITABLE = ['id', 'title', 'icon', 'kind', 'root', 'entry', 'url', 'remote_url', 'enabled', 'refresh', 'open', 'window'];

// A framed page that has not fired `load` by now gets the "not finished
// loading" card (the frame keeps loading underneath and is shown if it lands).
export const FRAME_TIMEOUT_MS = 20000;

let deps = null;
let tools = null;        // null = never loaded / API absent; [] = loaded, none
let toolsPath = '';
let toolsLoaded = false; // /api/tools answered at least once (windows may come back)
let prev = null;         // {botId, threadId} a BUILT-IN pane hands back on close

// Settings draft
let draft = null;        // working copy while Settings → Tools is open
let draftDirty = false;
let addOpen = false;
let awayOpen = false;        // the tools this install cannot run, shown or folded
let addStep = 'choose';   // 'choose' | 'url' | 'static' | 'app'
let settingsHost = null;
let settingsOpts = null;     // { toolSettings(feature, host) }: a built-in tool's own settings
const openGears = new Set(); // built-in features whose gear settings row is open
let saveTimer = null;

const $ = (id) => document.getElementById(id);

/** A builtin tool's metadata, by tool id. */
function builtinOf(tool) {
  if (!tool) return null;
  if (tool.builtin_feature && BUILTIN_BY_FEATURE.has(tool.builtin_feature)) {
    return BUILTIN_BY_FEATURE.get(tool.builtin_feature);
  }
  return BUILTIN_BY_ID.get(tool.id) || null;
}

// ---------- one rail entry per ADD-ON (tabs inside) ----------
//
// An extension may register several tools — the voice add-on registers Voice
// cloning, Built-in voices and Voice lab — and three tiles for one feature set
// is clutter. They become ONE rail entry ("Speech") whose pane carries a TAB
// per tool. The grouping key is the OWNER the tiles were registered with (and
// the server now repeats on the row), never a hardcoded list of ids: the
// add-on registers its builtins at runtime and its ids are its own.
//
// A single enabled tool keeps its own tile — a tab strip with one tab is noise.
const GROUP_PREFIX = 'group:';
/** A voice add-on's group reads as "Speech", whatever its package is called. */
const SPEECH_RE = /voice|speech/i;
/** owner -> the tab id last opened, so returning to the group lands there. */
const groupTab = new Map();

function isGroupId(id) { return String(id || '').startsWith(GROUP_PREFIX); }

/** The folded entry for one owner, or null when there is nothing to fold. */
function groupMeta(id) {
  if (!isGroupId(id) || !deps) return null;
  const owner = String(id).slice(GROUP_PREFIX.length);
  const members = BUILTINS.filter((b) => b.owner === owner
    && deps.builtinOn(b.feature)
    && (findTool(b.id) || {}).enabled !== false);
  if (members.length < 2) return null;
  const first = findTool(members[0].id) || {};
  const ownerTitle = String(first.owner_title || '');
  return {
    id,
    kind: 'builtin',
    title: SPEECH_RE.test(ownerTitle + ' ' + owner) ? t('tools.speech') : (ownerTitle || owner),
    owner,
    iconPaths: Array.isArray(members[0].paths) ? members[0].paths : null,
    groupOrder: BUILTINS.indexOf(members[0]),
    tabs: members.map((b) => ({ id: b.id, title: toolTitle(findTool(b.id) || { id: b.id, kind: 'builtin' }) })),
  };
}

/** The open group for a tab (main.js paints its tab strip), else null. */
export function groupFor(id) {
  if (!id) return null;
  if (isGroupId(id)) return groupMeta(id);
  const tool = allTools().find((x) => x.id === id);
  const b = tool && tool.kind === 'builtin' ? builtinOf(tool) : null;
  return b && b.owner ? groupMeta(GROUP_PREFIX + b.owner) : null;
}

/** The rail row an id belongs to: a grouped tab reports its group's row. */
function rowIdFor(id) {
  const g = groupFor(id);
  return g ? g.id : id;
}

function isLoopbackHost(h) {
  h = String(h || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]'
    || h.startsWith('127.');
}
/** Is THIS browser on the host (so a loopback URL means the same machine)? */
export function onHost() { return isLoopbackHost(location.hostname); }

/** The address a url tool is framed from in THIS browser: its `url` on the
 *  host, its optional `remote_url` anywhere else (a phone on the tailnet),
 *  falling back to `url` — whose loopback rule in loadFrame still applies. */
export function toolUrl(tool) {
  if (!tool) return '';
  if (!onHost() && tool.remote_url) return tool.remote_url;
  return tool.url || '';
}

function parseHttpUrl(u) {
  try {
    const url = new URL(String(u || ''));
    return (url.protocol === 'http:' || url.protocol === 'https:') ? url : null;
  } catch { return null; }
}

/** 'window' when this tool launches in its own tab, else 'frame'. Only kinds
 *  that are a page at an address can: an app never does (its frame is our
 *  own code behind the message bridge), a native builtin never does. */
export function openMode(tool) {
  if (!tool || tool.open !== 'window') return 'frame';
  if (tool.kind === 'static' || tool.kind === 'url') { warmHandoff(); return 'window'; }
  if (tool.kind === 'builtin' && Object.prototype.hasOwnProperty.call(tool, 'open_url')) return 'window';
  return 'frame';
}

// Launch tickets (handoff.js) are not needed for the first screen, so the module
// stays out of the startup graph: it is fetched once, the first time a tool that
// opens in a tab is drawn, and used from then on. A click must open its tab
// synchronously, so a click that arrives before the module has (first paint,
// offline) opens the address the plain way; that page then offers the sign-in
// portal instead of arriving signed in.
let handoffMod = null;
let handoffAsked = false;
export function warmHandoff() {
  if (handoffAsked) return;
  handoffAsked = true;
  import('./handoff.js?v=1').then((m) => { handoffMod = m; }, () => { handoffAsked = false; });
}

/** The address this tool opens at in a tab from THIS browser, or '' when it
 *  cannot be opened here (a loopback address seen from another device — the
 *  same rule the pane applies — or no address at all). */
export function windowUrl(tool) {
  if (!tool) return '';
  let raw = '';
  if (tool.kind === 'static') raw = new URL(`/tools/${encodeURIComponent(tool.id)}/`, location.href).href;
  else if (tool.kind === 'url') raw = toolUrl(tool);
  else if (tool.kind === 'builtin') raw = (!onHost() && tool.open_remote_url) || tool.open_url || '';
  const u = parseHttpUrl(raw);
  if (!u) return '';
  if (tool.kind !== 'static' && isLoopbackHost(u.hostname) && !onHost()) return '';
  return u.href;
}

/** Does this call run inside a user gesture (so a new tab is not a popup a
 *  blocker should refuse)? Browsers without the API: assume yes. */
function hasGesture() {
  const ua = typeof navigator !== 'undefined' ? navigator.userActivation : null;
  return ua ? !!ua.isActive : true;
}

/** Open `tool` in its own tab. noopener: the page never gets a handle on
 *  DisPatch's window (so it cannot navigate it). False when there is no
 *  usable address from this browser. A DisPatch app or tool page at ANOTHER
 *  address of this install (a url tool pointed at `/apps/<id>/` under the
 *  tailnet name, say) goes through a launch ticket, so the tab arrives signed
 *  in (handoff.js); every other address opens exactly as before. */
export function launchWindow(tool) {
  const url = windowUrl(tool);
  if (!url) return false;
  if (handoffMod) {
    if (handoffMod.openWithHandoff(url) === 'failed') return false;
  } else {
    try { window.open(url, '_blank', 'noopener,noreferrer'); } catch { return false; }
  }
  if (deps && typeof deps.toast === 'function') deps.toast(t('tools.opened_window', { name: toolTitle(tool) }));
  return true;
}

function normalize(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((x) => x && typeof x === 'object' && typeof x.id === 'string' && x.id);
}

/** Is `tool` an app package row? */
function isApp(tool) { return !!tool && tool.kind === 'app'; }

/** Every tool the API knows, or — before/without the API — the builtins the
 *  feature probes found, so an older backend loses nothing. */
function allTools() {
  if (tools) return tools;
  // An opt-in builtin is off until the server's list says otherwise.
  return BUILTINS.map((b) => ({ id: b.id, kind: 'builtin', enabled: !b.optIn, builtin_feature: b.feature }));
}

export function findTool(id) {
  if (isGroupId(id)) return groupMeta(id);
  return allTools().find((x) => x.id === id) || null;
}

/** Does `id` name a tool (so selectBot must route it here, not to a bot)? */
export function isToolId(id) {
  if (!id) return false;
  if (isGroupId(id)) return !!groupMeta(id);
  return BUILTIN_BY_ID.has(id) || !!(tools && tools.some((x) => x.id === id));
}

/** A tool's display name. Builtins use their existing locale key. */
export function toolTitle(tool) {
  const b = tool && tool.kind === 'builtin' ? builtinOf(tool) : null;
  if (b) return t(b.name);
  return (tool && (tool.title || tool.id)) || '';
}

/** The enabled app row whose roster bot is `botId` — the app that owns that
 *  bot's threads (and may hook them). */
export function appForBot(botId) {
  if (!botId || !tools) return null;
  for (const x of tools) {
    if (!isApp(x) || x.enabled === false || !x.bot_id) continue;
    if (String(x.bot_id).toLowerCase() !== String(botId).toLowerCase()) continue;
    return x;
  }
  return null;
}

/** Apps in rail order: manifest `order`, then id. */
function byAppOrder(a, b) {
  const oa = Number.isFinite(a.order) ? a.order : 1000;
  const ob = Number.isFinite(b.order) ? b.order : 1000;
  return oa - ob || String(a.id).localeCompare(String(b.id));
}

/** The tiles the rail should draw: builtins, then apps, then static/url. */
export function railEntries() {
  if (!deps) return [];
  const builtins = [];
  const apps = [];
  const others = [];
  // Fold each add-on's tools into one entry: tile id -> its group.
  const tileGroup = new Map();
  for (const owner of new Set(BUILTINS.filter((b) => b.owner).map((b) => b.owner))) {
    const g = groupMeta(GROUP_PREFIX + owner);
    if (g) for (const tab of g.tabs) tileGroup.set(tab.id, g);
  }
  const seenGroups = new Set();
  for (const tool of allTools()) {
    if (tool.enabled === false) continue;
    if (tool.kind === 'builtin') {
      // Only when the pane's own probe found it on.
      const b = builtinOf(tool);
      if (!b || !deps.builtinOn(b.feature)) continue;
      const g = tileGroup.get(tool.id) || tileGroup.get(b.id);
      if (g) {
        if (!seenGroups.has(g.id)) { seenGroups.add(g.id); builtins.push(g); }
        continue;
      }
      builtins.push(tool);
    } else if (isApp(tool)) {
      apps.push(tool);
    } else if (tool.kind === 'static' || tool.kind === 'url') {
      others.push(tool);
    }
  }
  const order = (x) => (Number.isFinite(x.groupOrder) ? x.groupOrder : BUILTINS.indexOf(builtinOf(x)));
  builtins.sort((a, b) => order(a) - order(b));
  apps.sort(byAppOrder);
  return builtins.concat(apps, others);
}

// ===================== Loading =====================

/** Fetch /api/tools and repaint the rail. Never throws. */
export async function loadTools() {
  let answered = false;
  try {
    const r = await api.tools();
    tools = normalize(r && r.tools);
    toolsPath = (r && typeof r.path === 'string') ? r.path : '';
    answered = true;
  } catch (e) {
    // 404: a backend without the tools feature — keep the builtin fallback.
    // 401/403: this tier may see none.
    if (e && e.status === 404) { tools = null; answered = true; }
    else if (e && (e.status === 401 || e.status === 403)) { tools = []; answered = true; }
    // Anything else (network): keep whatever we had.
  }
  renderToolRail();
  // Windows of tools this session may no longer open go; after a reload the
  // saved ones come back (js/appwin.js). Only against a list the server gave
  // THIS profile: an offline boot or the previous profile's list would drop
  // (and save away) windows that are still fine.
  if (answered) { toolsLoaded = true; winSyncKnown(); }
  return tools;
}

// ===================== Rail =====================
//
// Two layouts, one control (2026-09-26):
//   desktop         — the rail is a 72px column shared with the roster, and a
//                     56px tile per tool pushed the bots off it. The group is
//                     ONE rail button ("Tools", nine-dot line icon, worst-of
//                     status dot) that opens a popup menu: one row per enabled
//                     tool, then the bots parked from Settings → Bots under a
//                     separator.
//   phone Bots page — the rail IS the page, and DisPatch is a chat app: the
//                     roster is the page and the tools are add-ons. So the
//                     group is ONE quiet full-width row under the roster (the
//                     same button, drawn as a list row), and the same menu
//                     opens as a bottom sheet over a scrim. A tile grid of
//                     tools used to sit there at the bots' own 84px size.
// With no tools but some parked bots, the one control is "More bots".

// The nine-dot "apps launcher" glyph, drawn like every RAIL_ICONS entry
// (24-unit box, currentColor stroke). Nine dots, not four squares: the theme
// button right below it in the gear row is a four-square swatch, and two
// look-alike glyphs stacked in one rail read as one control. Local to this
// module on purpose: it is the one place that draws it, and util.js is
// imported by a dozen modules whose cache-busting versions would all have to
// move for one icon.
const APPS_ICON = [
  'M6 4.6a1.4 1.4 0 1 1 0 2.8a1.4 1.4 0 1 1 0-2.8Z', 'M12 4.6a1.4 1.4 0 1 1 0 2.8a1.4 1.4 0 1 1 0-2.8Z', 'M18 4.6a1.4 1.4 0 1 1 0 2.8a1.4 1.4 0 1 1 0-2.8Z',
  'M6 10.6a1.4 1.4 0 1 1 0 2.8a1.4 1.4 0 1 1 0-2.8Z', 'M12 10.6a1.4 1.4 0 1 1 0 2.8a1.4 1.4 0 1 1 0-2.8Z', 'M18 10.6a1.4 1.4 0 1 1 0 2.8a1.4 1.4 0 1 1 0-2.8Z',
  'M6 16.6a1.4 1.4 0 1 1 0 2.8a1.4 1.4 0 1 1 0-2.8Z', 'M12 16.6a1.4 1.4 0 1 1 0 2.8a1.4 1.4 0 1 1 0-2.8Z', 'M18 16.6a1.4 1.4 0 1 1 0 2.8a1.4 1.4 0 1 1 0-2.8Z',
];

// Bots parked in the menu (menubots.js decides WHICH; main.js hands the rows
// over on every sidebar repaint via setParkedBots): [{id, name, avatar(),
// dot, active, open()}].
let parked = [];
let menuOpen = false;
let menuMode = 'tools';     // 'tools' (tools + parked) | 'bots' (parked only — no tools to list)
let lastCompact = null;

/** main.js: the parked-bot rows for the popup. */
export function setParkedBots(list) {
  parked = Array.isArray(list) ? list.filter((b) => b && typeof b.id === 'string') : [];
}

/** Desktop layout? (the one-button rail). */
function compactRail() { return !!deps && !deps.isMobile(); }

function visibleParked() {
  return parked;
}

// The static rail buttons the person moved into this popup (js/railmenu.js puts
// the real elements into #tools-more). Only the visible ones count: a button
// hidden for this profile stays hidden wherever it sits.
function moreItems() {
  const host = $('tools-more');
  if (!host) return [];
  return [...host.children].filter((b) => !b.classList.contains('hidden') && !b.hidden);
}
function moreCount() { return moreItems().length; }
/** The button's and the menu's name: "Tools & more" once rail buttons live here. */
function groupLabel(mode) {
  if (mode !== 'tools') return t('tools.more_bots');
  return moreCount() ? t('nav.tools_more') : t('nav.tools');
}

/** The dot class for the one rail button: the builtins' worst-of state when
 *  there is one, else the parked bots' (thinking beats unread). */
function groupDotClass(mode, bots) {
  if (mode === 'tools') {
    const g = typeof deps.groupState === 'function' ? deps.groupState() : '';
    if (g) return 'bot-status-dot terminal-sidedot tools-sidedot ' + g;
  }
  const d = bots.some((b) => b.dot === 'thinking') ? 'thinking'
    : (bots.find((b) => b.dot) || {}).dot || '';
  return 'bot-status-dot' + (d ? ' ' + d : '');
}

/** The rail button that opens the popup. `mode` 'tools' on the desktop,
 *  'bots' for the phone's parked-bots tile. */
function menuButton(entries, bots, mode) {
  const st = deps.state;
  const active = (mode === 'tools' && (entries.some((x) => x.id === rowIdFor(st.selectedBotId)) || !!winVisibleId()))
    || bots.some((b) => b.active);
  const label = groupLabel(mode);
  const btn = el('button', {
    class: 'bot-btn tool-btn tools-menu-btn' + (active ? ' active' : ''),
    id: 'tools-menu-btn',
    type: 'button',
    dataset: { menu: mode },
    // The visible label IS the name (aria-haspopup says it opens a menu): a longer aria-label
    // ("Tools and more — open the menu") left the visible "Tools & more" out of the name, so a
    // speech-input user's "Tools & more" missed it (axe label-content-name-mismatch).
    'aria-label': label,
    // On the desktop rail the button is an icon: its name on hover is the native
    // tooltip (the styled tip it carried was clipped and never showed).
    title: label,
    'aria-description': mode === 'tools' ? (moreCount() ? t('nav.tools_more_aria') : t('tools.menu_aria')) : t('tools.more_bots_aria'),
    'aria-haspopup': 'menu',
    'aria-controls': 'tools-menu',
    'aria-expanded': menuOpen ? 'true' : 'false',
    draggable: 'false',
  });
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    // e.detail 0 = keyboard (Enter/Space): land on the first row, as a menu
    // button should. A pointer click leaves focus on the button.
    toggleToolsMenu(mode, { focus: e.detail === 0 ? 'first' : null });
  });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      openToolsMenu(mode, { focus: e.key === 'ArrowDown' ? 'first' : 'last' });
    }
  });
  btn.append(el('span', { class: 'bot-avatar tool-avatar tool-avatar-icon', 'aria-hidden': 'true' }, [railIcon(APPS_ICON)]));
  btn.append(el('span', { class: 'bot-name-label', text: label }));
  btn.append(el('span', { class: groupDotClass(mode, bots) }));
  // Phone row only (CSS hides it on the rail): the "opens more" affordance.
  btn.append(el('span', { class: 'tools-menu-chevron', 'aria-hidden': 'true' }, [spriteIcon('chevron-right', 16)]));
  return btn;
}

/** Draw the Tools group into #tool-list. Cheap; main.js calls it on every
 *  sidebar repaint so active state and feature flags never go stale. */
export function renderToolRail() {
  const host = $('tool-list');
  if (!host || !deps) return;
  const entries = railEntries();
  const bots = visibleParked();
  const compact = compactRail();
  lastCompact = compact;
  const ae = document.activeElement;
  const focused = ae && host.contains(ae)
    ? (ae.id === 'tools-menu-btn' ? '#menu' : ae.closest('[data-tool]')?.dataset.tool) : null;
  host.textContent = '';
  host.classList.toggle('tool-list-compact', compact);
  host.classList.toggle('tool-list-row', !compact);
  const extra = moreCount();
  const mode = entries.length || extra ? 'tools' : 'bots';
  const empty = !entries.length && !bots.length && !extra;
  host.hidden = empty;
  paintChatLauncher(!empty && mode === 'tools');
  // A window restored before its pane's probe answered loads now (the rail is
  // repainted whenever a probe lands).
  winRetryLoad();
  if (empty) { closeToolsMenu(); return; }
  host.append(menuButton(entries, bots, mode));
  // A menu opened in the other layout (or for rows that are gone) closes;
  // an open one is repainted in place so its dots and active row stay true.
  if (menuOpen) {
    if (menuMode !== mode || !$('tools-menu-btn')) closeToolsMenu();
    else paintMenu();
  }
  if (focused === '#menu') {
    const b = $('tools-menu-btn');
    if (b) b.focus({ preventScroll: true });
  } else if (focused) {
    const again = host.querySelector(`[data-tool="${CSS.escape ? CSS.escape(focused) : focused}"]`);
    if (again) again.focus({ preventScroll: true });
  }
}

/** Phone: the chat screen's own way to the tools (one tap to the list). The
 *  rail's Tools button lives on the Bots page; this one sits in the chat
 *  header and opens the same menu as a bottom sheet. CSS shows it on a phone
 *  only. */
function paintChatLauncher(on) {
  const head = document.querySelector('#chatview .chat-header');
  if (!head) return;
  let b = $('ch-tools-btn');
  if (!b) {
    b = el('button', { type: 'button', id: 'ch-tools-btn', class: 'icon-btn ghost ch-tools-btn', title: t('tools.menu_aria'), 'aria-label': t('tools.menu_aria'), 'aria-haspopup': 'menu', 'aria-controls': 'tools-menu', 'aria-expanded': 'false' });
    b.append(spriteIcon('wrench', 18));
    b.addEventListener('click', () => {
      const open = toggleToolsMenu('tools');
      b.setAttribute('aria-expanded', String(!!open));
    });
    const info = head.querySelector('.ch-info');
    if (info) info.after(b); else head.append(b);
  }
  const label = t('tools.menu_aria');
  b.setAttribute('aria-label', label);
  b.setAttribute('title', label);
  b.hidden = !on;
}

/** main.js: repaint just the rail button's worst-of dot (a service changed). */
export function paintToolsGroupDot() {
  const btn = $('tools-menu-btn');
  if (!btn || !deps) return;
  const dot = btn.querySelector('.bot-status-dot');
  if (dot) dot.className = groupDotClass(btn.dataset.menu, visibleParked());
}

/** The dot for a builtin, for main.js to patch in place: its phone tile, or
 *  its row in the open popup. */
export function railToolDot(id) {
  // A grouped tab has no row of its own: its dot lives on the group's row.
  const rowId = rowIdFor(id) || id;
  for (const hostId of ['tool-list', 'tools-menu-tools']) {
    const host = $(hostId);
    if (!host) continue;
    for (const b of host.querySelectorAll('[data-tool]')) {
      if (b.dataset.tool === rowId) return b.querySelector('.bot-status-dot');
    }
  }
  return null;
}

// ----- The popup -----

function menuRow(tool) {
  const st = deps.state;
  const b = tool.kind === 'builtin' ? builtinOf(tool) : null;
  const title = toolTitle(tool);
  // A grouped tab's id selects its group's row (the row is what was clicked).
  const active = rowIdFor(st.selectedBotId) === tool.id || winVisibleId() === tool.id;
  // A tool waiting in the tray: a quiet marker, and the click brings it back.
  const parked = !active && winIsMinimized(tool.id);
  const row = el('button', {
    class: 'tools-item' + (active ? ' active' : '') + (parked ? ' parked' : ''),
    type: 'button',
    role: 'menuitem',
    tabindex: '-1',
    dataset: { tool: tool.id },
    'aria-label': (b ? t(b.aria) : title) + (openMode(tool) === 'window' ? ' — ' + t('tools.opens_window') : '')
      + (parked ? ' — ' + t('win.minimized') : ''),
  });
  if (active) row.setAttribute('aria-current', 'page');
  row.addEventListener('click', () => { closeToolsMenu(); openTool(tool.id); });
  row.append(toolTile(tool, 'tool-avatar-row'));
  row.append(el('span', { class: 'tools-item-label', text: title }));
  // The "leaves DisPatch" affordance, the same external-link icon the pane header uses.
  if (openMode(tool) === 'window') row.append(el('span', { class: 'muted tools-item-ext', 'aria-hidden': 'true' }, [spriteIcon('external-link', 14)]));
  if (parked) row.append(el('span', { class: 'tools-item-parked', 'aria-hidden': 'true' }));
  if (b) {
    const dot = deps.builtinDot(b.feature);
    if (dot) row.append(el('span', { class: 'bot-status-dot terminal-sidedot ' + dot }));
  }
  return row;
}

function botRow(bot) {
  const row = el('button', {
    class: 'tools-item' + (bot.active ? ' active' : ''),
    type: 'button',
    role: 'menuitem',
    tabindex: '-1',
    dataset: { bot: bot.id },
  });
  row.addEventListener('click', () => { closeToolsMenu(); if (typeof bot.open === 'function') bot.open(); });
  const av = typeof bot.avatar === 'function' ? bot.avatar() : null;
  if (av) row.append(av);
  row.append(el('span', { class: 'tools-item-label', text: bot.name || bot.id }));
  row.append(el('span', { class: 'bot-status-dot' + (bot.dot ? ' ' + bot.dot : '') }));
  return row;
}

function menuItems() {
  const menu = $('tools-menu');
  return menu ? [...menu.querySelectorAll('[role="menuitem"]')]
    .filter((r) => !r.classList.contains('hidden') && !r.hidden) : [];
}

/** Fill the popup for the current mode, keeping keyboard focus on the same row. */
function paintMenu() {
  const menu = $('tools-menu');
  const toolsHost = $('tools-menu-tools');
  const botsHost = $('tools-bots');
  if (!menu || !toolsHost || !botsHost) return 0;
  const ae = document.activeElement;
  const keep = ae && menu.contains(ae) ? { tool: ae.dataset.tool, bot: ae.dataset.bot } : null;
  toolsHost.textContent = '';
  botsHost.textContent = '';
  for (const tool of railEntries()) toolsHost.append(menuRow(tool));
  for (const bot of visibleParked()) botsHost.append(botRow(bot));
  const sep = $('tools-bots-sep');
  if (sep) sep.hidden = !(toolsHost.childElementCount && botsHost.childElementCount);
  const extra = moreCount();
  const moreSep = $('tools-more-sep');
  if (moreSep) moreSep.hidden = !(extra && (toolsHost.childElementCount || botsHost.childElementCount));
  const arrange = $('tools-arrange');
  if (arrange) {
    const can = !!(deps && typeof deps.arrangeRail === 'function');
    arrange.hidden = !can;
    // A menu item only while it is offered (a hidden row must not count as one).
    if (can) arrange.setAttribute('role', 'menuitem'); else arrange.removeAttribute('role');
    arrange.textContent = t('rail.arrange');
  }
  const label = groupLabel(menuMode);
  menu.setAttribute('aria-label', label);
  const title = $('tools-menu-title');
  if (title) title.textContent = label;
  if (keep) {
    const again = menuItems().find((r) => (keep.tool && r.dataset.tool === keep.tool) || (keep.bot && r.dataset.bot === keep.bot));
    if (again) again.focus({ preventScroll: true });
  }
  return toolsHost.childElementCount + botsHost.childElementCount + extra;
}

/** Anchor the fixed popup beside the button, on the rail's inline-end side,
 *  clamped to the viewport (RTL: the rail is on the right, so open leftwards). */
function placeMenu(menu, btn) {
  const sheet = !compactRail();
  menu.classList.toggle('tools-sheet', sheet);
  document.body.classList.toggle('tools-sheet-open', sheet);
  if (sheet) {
    // The phone's bottom sheet is placed by CSS; clear any desktop anchor.
    menu.style.left = '';
    menu.style.top = '';
    return;
  }
  const r = btn.getBoundingClientRect();
  const mw = menu.offsetWidth || 240;
  const mh = menu.offsetHeight || 200;
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const rtl = document.documentElement.dir === 'rtl';
  const beside = rtl ? r.left - mw - 8 : r.right + 8;
  const fits = rtl ? beside >= 8 : beside + mw <= vw - 8;
  const left = fits ? beside : Math.min(r.left, vw - mw - 8);
  // CSSOM, not a style="" attribute: the page's CSP blocks the latter.
  menu.style.left = Math.max(8, Math.min(left, vw - mw - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(r.top, vh - mh - 8)) + 'px';
}

function focusItem(which) {
  const items = menuItems();
  if (!items.length) return;
  const i = which === 'last' ? items.length - 1 : 0;
  items[i].focus({ preventScroll: true });
}

export function openToolsMenu(mode = menuMode, { focus = null } = {}) {
  const menu = $('tools-menu');
  const btn = $('tools-menu-btn');
  if (!menu || !btn || !deps) return false;
  menuMode = mode;
  if (!paintMenu()) { closeToolsMenu(); return false; }   // never an empty menu
  menu.hidden = false;
  menuOpen = true;
  btn.setAttribute('aria-expanded', 'true');
  placeMenu(menu, btn);
  // Capture phase, added on open and removed on close: sees the click before
  // any handler on the way down can stop it.
  document.addEventListener('click', onOutside, true);
  // Escape from anywhere (focus may still be on the button after a pointer
  // click), not only from inside the menu.
  document.addEventListener('keydown', onEscape, true);
  if (focus) focusItem(focus);
  return true;
}

/** Close the popup. `focusButton` hands keyboard focus back to the rail button. */
export function closeToolsMenu({ focusButton = false } = {}) {
  const wasOpen = menuOpen;
  menuOpen = false;
  document.removeEventListener('click', onOutside, true);
  document.removeEventListener('keydown', onEscape, true);
  const menu = $('tools-menu');
  if (menu) { menu.hidden = true; menu.classList.remove('tools-sheet'); }
  if (typeof document !== 'undefined') document.body.classList.remove('tools-sheet-open');
  const btn = $('tools-menu-btn');
  const chatBtn = $('ch-tools-btn');
  if (chatBtn) chatBtn.setAttribute('aria-expanded', 'false');
  if (btn) {
    btn.setAttribute('aria-expanded', 'false');
    if (wasOpen && focusButton) {
      btn.focus({ preventScroll: true });
      // In a phone's chat the rail button is not on screen: the ⋯ button that led here takes the focus.
      if (document.activeElement !== btn) $('thread-menu-btn')?.focus({ preventScroll: true });
    }
  }
}

export function toggleToolsMenu(mode = menuMode, opts = {}) {
  if (menuOpen) { closeToolsMenu(); return false; }
  return openToolsMenu(mode, opts);
}

export function toolsMenuOpen() { return menuOpen; }

/** The open popups that belong to a button in #tools-more (named by its
 *  aria-controls, or the profile chip's #profile-menu), as [button, popup]. */
function ownedPopups() {
  const more = $('tools-more');
  if (!more) return [];
  const out = [];
  for (const b of more.querySelectorAll('[aria-haspopup]')) {
    const id = b.getAttribute('aria-controls') || (b.id === 'profile-chip' ? 'profile-menu' : '');
    const pop = id ? $(id) : null;
    if (pop && !pop.hidden) out.push([b, pop]);
  }
  return out;
}

/** Is `node` inside one of those popups? */
function ownedPopupContains(node) {
  return !!node && ownedPopups().some(([, pop]) => pop.contains(node));
}

/** Put those popups away too: the scrim tap that dismisses the sheet must not
 *  leave a menu opened from inside it floating over the page, still usable. */
function closeOwnedPopups() {
  for (const [b, pop] of ownedPopups()) {
    pop.hidden = true;
    b.setAttribute('aria-expanded', 'false');
  }
}

function onOutside(e) {
  const btn = $('tools-menu-btn');
  const menu = $('tools-menu');
  // position:fixed puts the menu outside the button's box — check both. Their
  // own listeners handle clicks on them.
  if ((btn && btn.contains(e.target)) || (menu && menu.contains(e.target))) return;
  // A popup opened FROM a rail button parked in this menu (the profile chip's
  // Switch profile / Lock menu): its own handlers must get this tap. Swallowing it
  // here (the phone sheet's scrim rule below) made "Lock" only close the sheet.
  // Let the tap through, then put the sheet away once it has been handled.
  if (ownedPopupContains(e.target)) {
    setTimeout(() => closeToolsMenu(), 0);
    return;
  }
  // The phone sheet sits over a scrim: a tap on the scrim only dismisses it.
  // Without this the same tap would land on whatever bot tile is under it.
  if (menu && menu.classList.contains('tools-sheet')) {
    e.preventDefault(); e.stopPropagation();
    // The swallowed tap never reaches the popup's own outside-click handler.
    closeOwnedPopups();
  }
  closeToolsMenu();
}

function onEscape(e) {
  if (!menuOpen || e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();     // one Escape closes the popup, not the pane under it too
  closeToolsMenu({ focusButton: true });
}

function onMenuKey(e) {
  if (!menuOpen) return;
  const items = menuItems();
  const i = items.indexOf(document.activeElement);
  switch (e.key) {
    case 'Tab':
      closeToolsMenu({ focusButton: true });
      return;
    case 'ArrowDown':
      e.preventDefault();
      if (items.length) items[(i + 1) % items.length].focus();
      return;
    case 'ArrowUp':
      e.preventDefault();
      if (items.length) items[(i - 1 + items.length) % items.length].focus();
      return;
    case 'Home':
      e.preventDefault(); focusItem('first'); return;
    case 'End':
      e.preventDefault(); focusItem('last'); return;
    default:
  }
}

// ===================== Pane =====================

/** Where an app's page lives. Always under /apps/<id>/ on THIS origin: an
 *  `entry` from the server that points anywhere else is ignored, because the
 *  frame is unsandboxed and must only ever hold our own code. */
function appSrc(tool) {
  const base = `/apps/${encodeURIComponent(tool.id)}/`;
  const e = typeof tool.entry === 'string' ? tool.entry : '';
  return e.startsWith(base) && !e.includes('..') && !e.includes('//', 1) ? e : base;
}

function frameSrc(tool) {
  if (isApp(tool)) return appSrc(tool);
  if (tool.kind === 'static') return `/tools/${encodeURIComponent(tool.id)}/`;
  const u = parseHttpUrl(toolUrl(tool));
  return u ? u.href : '';
}

/** Unload a frame. Removing `src` alone does NOT navigate an iframe — the old
 *  document keeps running (scripts, sockets, timers) in a hidden element.
 *  Navigating to about:blank first is what actually tears it down. */
function unloadFrame(frame) {
  frame.classList.add('hidden');
  frame.src = 'about:blank';
  frame.removeAttribute('src');
}

// ===================== Tool windows =====================
// Every framed tool (app / static / url) opens in a WINDOW (js/appwin.js draws
// the chrome, the pills, float / dock / full / the phone sheet; docs/design/
// app-windows.md). This module fills each window's body with a PANE: the
// tool's frame (cloned from <template id="tool-window-tpl">, whose iframe
// carries the strict sandbox until loadFrame decides otherwise), its card, its
// error strip, its refresh button and its status bookkeeping. One pane per
// window, several alive at once: everything below takes the pane it works on,
// and every message from a frame is routed by `event.source` to the pane that
// owns that frame.

const panes = new Map();     // tool id -> pane

function isFramed(tool) { return !!tool && (tool.kind === 'static' || tool.kind === 'url' || isApp(tool)); }

function paneBySource(src) {
  if (!src) return null;
  for (const p of panes.values()) if (p.frame && p.frame.contentWindow === src) return p;
  return null;
}

function makePane(rec) {
  const tpl = $('tool-window-tpl');
  if (tpl && tpl.content) rec.body.append(tpl.content.cloneNode(true));
  const q = (c) => rec.body.querySelector(c);
  const p = {
    id: rec.id, rec,
    frame: q('.tool-frame'), note: q('.tool-note'), noteText: q('.tool-note-text'), noteHint: q('.tool-note-hint'),
    err: q('.tool-error'), errSummary: q('.tool-error-summary'), errText: q('.tool-error-text'),
    timer: null, loaded: false, card: null, refreshing: false, seq: 0,
  };
  // The tool's own buttons in the window's bar: "Updated …", Refresh, Open in a new tab.
  p.upd = el('span', { class: 'appwin-updated muted', 'aria-live': 'polite' });
  p.refreshBtn = el('button', { type: 'button', class: 'btn-secondary tool-refresh hidden', title: t('tools.refresh_title'), 'aria-label': t('tools.refresh') });
  p.refreshBtn.append(spriteIcon('refresh-cw', 14), el('span', { class: 'tool-refresh-label', text: t('tools.refresh') }));
  p.refreshBtn.addEventListener('click', () => doRefresh(p));
  p.openLink = el('a', { class: 'icon-btn ghost appwin-btn tool-open', target: '_blank', rel: 'noopener noreferrer', title: t('tools.open_tab'), 'aria-label': t('tools.open_tab') });
  p.openLink.append(spriteIcon('external-link', 18));
  rec.slot.append(p.upd, p.refreshBtn, p.openLink);
  if (p.frame) {
    p.frame.addEventListener('load', () => onPaneLoad(p));
    // 4.4 (docs/design/lock-resume.md): use of a tool window is use of the app. The pointer
    // entering ANY tool's frame (a url tool, someone else's site, included) counts; what
    // happens inside it is counted below (an app: its real input events; static and url
    // frames: focus moving into them).
    p.frame.addEventListener('pointerenter', (ev) => frameActivity(ev));
  }
  panes.set(rec.id, p);
  const tool = findTool(rec.id);
  if (tool) {
    const src = frameSrc(tool);
    p.openLink.classList.toggle('hidden', !src);
    if (src) p.openLink.setAttribute('href', src);
    paintRefreshBtn(p, tool);
  }
  return p;
}

function clearFrameTimer(p) {
  if (p.timer) { clearTimeout(p.timer); p.timer = null; }
}

/** The card's action row, created once inside the pane's note. */
function noteActions(p) {
  if (!p.note) return null;
  let box = p.note.querySelector('.tool-note-actions');
  if (!box) {
    box = el('div', { class: 'tools-add-actions tool-note-actions' });
    p.note.append(box);
  }
  return box;
}

/** Show the themed card instead of the frame. `actions`: 'window' (Open in
 *  a new window — only offered when this browser has an address to open) and
 *  'retry'. `keepFrame`: leave the frame loading underneath (the slow case —
 *  if it lands after all, onFrameLoad swaps it back in). */
function showNote(p, textKey, hintKey, { actions = [], vars = {}, keepFrame = false, why = 'note' } = {}) {
  if (p.frame) {
    if (keepFrame) p.frame.classList.add('hidden');
    else { clearFrameTimer(p); unloadFrame(p.frame); }
  }
  if (!p.note) return;
  p.card = why;
  p.noteText.textContent = t(textKey, vars);
  p.noteHint.textContent = hintKey ? t(hintKey, vars) : '';
  const box = noteActions(p);
  if (box) {
    box.textContent = '';
    const tool = findTool(p.id);
    if (tool && actions.includes('window') && windowUrl(tool)) {
      box.append(el('button', {
        type: 'button', class: 'btn-primary tool-note-window', text: t('tools.open_window'),
        onclick: () => { const cur = findTool(p.id); if (cur) launchWindow(cur); },
      }));
    }
    if (tool && actions.includes('retry')) {
      box.append(el('button', {
        type: 'button', class: 'btn-secondary tool-note-retry', text: t('tools.retry'),
        onclick: () => { const cur = findTool(p.id); if (cur) { loadFrame(p, cur); refreshStatus(p, cur); } },
      }));
    }
    box.hidden = !box.childElementCount;
  }
  p.note.classList.remove('hidden');
}

function hideNote(p) {
  p.card = null;
  if (p.note) p.note.classList.add('hidden');
}

/** The pane's frame fired `load`. Cross-origin, that proves little (a
 *  browser's own error page fires it too — the status probe covers what the
 *  headers say); what it does prove is that the page is not stuck. */
function onFrameLoad(p) {
  p.loaded = true;
  clearFrameTimer(p);
  if (p.card === 'slow') {
    hideNote(p);
    if (p.frame) p.frame.classList.remove('hidden');
  }
}

function armFrameTimer(p, tool) {
  clearFrameTimer(p);
  p.loaded = false;
  p.timer = setTimeout(() => {
    p.timer = null;
    if (!panes.has(p.id) || p.loaded || p.card) return;
    showNote(p, 'tools.slow_text', 'tools.slow_hint', { actions: ['window', 'retry'], keepFrame: true, why: 'slow' });
  }, FRAME_TIMEOUT_MS);
}

function loadFrame(p, tool) {
  const frame = p.frame;
  if (!frame) return;
  const src = frameSrc(tool);
  if (!src) { showNote(p, 'tools.bad_url_text', 'tools.location_hint'); return; }
  if (tool.kind === 'url' && isLoopbackHost(new URL(src).hostname) && !onHost()) {
    showNote(p, 'tools.loopback_text', 'tools.loopback_hint');
    return;
  }
  // A window-mode tool reached without a click (a #tool= restore): the pane
  // says where it lives and offers the one button a popup blocker allows.
  if (openMode(tool) === 'window') {
    showNote(p, 'tools.window_text', 'tools.window_hint', { actions: ['window'], vars: { name: toolTitle(tool) }, why: 'window' });
    return;
  }
  hideNote(p);
  // Sandbox BEFORE src: the attribute is read when the navigation starts.
  // An app is trusted repo code on our own origin and needs the session
  // cookie for its own API, so its frame has NO sandbox attribute at all —
  // and nothing else is ever framed without one.
  if (isApp(tool)) frame.removeAttribute('sandbox');
  else frame.setAttribute('sandbox', tool.kind === 'url' ? SANDBOX_URL : SANDBOX_STATIC);
  frame.setAttribute('title', t('tools.frame_title', { name: toolTitle(tool) }));
  frame.classList.remove('hidden');
  armFrameTimer(p, tool);
  frame.setAttribute('src', src);
}

function toIso(mtime) {
  if (mtime == null || mtime === '') return null;
  if (typeof mtime === 'number') return new Date(mtime < 1e12 ? mtime * 1000 : mtime).toISOString();
  return String(mtime);
}

function paintRefreshBtn(p, tool) {
  const btn = p.refreshBtn;
  if (!btn) return;
  const show = !!(tool && tool.has_refresh);
  btn.classList.toggle('hidden', !show);
  btn.disabled = p.refreshing;
  const lbl = btn.querySelector('.tool-refresh-label');
  if (lbl) lbl.textContent = p.refreshing ? t('tools.refreshing') : t('tools.refresh');
  btn.setAttribute('aria-busy', p.refreshing ? 'true' : 'false');
}

function hideError(p) {
  if (p.err) { p.err.classList.add('hidden'); p.err.open = false; }
}
function showError(p, summary, detail) {
  if (!p.err) return;
  p.errSummary.textContent = summary;
  p.errText.textContent = detail || '';
  p.err.open = false;             // collapsed: the summary says enough
  p.err.classList.remove('hidden');
}

/** Ask the server about a pane's tool: mtime, reachability, refresh state. */
async function refreshStatus(p, tool) {
  const seq = ++p.seq;
  let st = null;
  try { st = await api.toolStatus(tool.id); } catch { /* status is decoration */ }
  if (seq !== p.seq || panes.get(tool.id) !== p) return;
  const iso = st ? toIso(st.mtime) : null;
  p.upd.textContent = iso ? t('tools.updated', { when: relTimeLong(iso) }) : '';
  if (st && st.refreshing && !p.refreshing) {
    // Another tab (or the server) is mid-run: reflect it, poll until done.
    p.refreshing = true;
    paintRefreshBtn(p, tool);
    setTimeout(() => {
      if (panes.get(tool.id) !== p) return;
      p.refreshing = false;
      refreshStatus(p, tool);
    }, 3000);
    return;
  }
  paintRefreshBtn(p, tool);
  // The card, not an empty frame, whenever the server already knows the
  // frame cannot show the page. A card that is already up (the loopback
  // rule, a window-mode tool) is more specific and stays.
  if (st && !p.card && openMode(tool) === 'frame') {
    if (tool.kind === 'url' && st.reachable === false) {
      showNote(p, 'tools.unreachable_text', 'tools.unreachable_hint', { actions: ['window', 'retry'], why: 'unreachable' });
    } else if (tool.kind === 'url' && st.framable === false) {
      // Its server forbids embedding: no browser will draw it in the frame.
      showNote(p, 'tools.refuses_text', 'tools.refuses_hint', { actions: ['window'], why: 'refuses' });
    } else if (tool.kind === 'static' && Object.prototype.hasOwnProperty.call(st, 'mtime') && st.mtime == null) {
      // The entry file does not resolve: the frame would show a bare 404.
      showNote(p, 'tools.missing_text', 'tools.missing_hint', { actions: ['retry'], why: 'missing' });
    }
  }
  // An app whose backend failed to import/build: the page may load, its API
  // will not. Say which half is missing.
  if (isApp(tool) && st && st.mounted === false) {
    showError(p, t('tools.app_unmounted_text'), t('tools.app_unmounted_hint'));
  }
}

async function doRefresh(p) {
  const tool = findTool(p.id);
  if (!tool || p.refreshing) return;
  p.refreshing = true;
  hideError(p);
  paintRefreshBtn(p, tool);
  try {
    const r = await api.toolRefresh(p.id);
    if (panes.get(p.id) !== p) return;
    const rc = r && typeof r.rc === 'number' ? r.rc : -1;
    if (rc === 0) {
      if (p.frame && p.frame.getAttribute('src')) { armFrameTimer(p, tool); p.frame.setAttribute('src', frameSrc(tool)); }
      deps.toast(t('tools.refresh_ok'));
    } else {
      showError(p, t('tools.refresh_failed', { rc: String(rc) }),
        (r && (r.stderr_tail || r.stdout_tail)) || '');
    }
  } catch (e) {
    if (panes.get(p.id) !== p) return;
    if (e && e.status === 409) deps.toast(t('tools.refresh_busy'), true);
    else showError(p, t('tools.refresh_error', { error: (e && e.message) || '' }), '');
  } finally {
    p.refreshing = false;
    if (panes.get(p.id) === p) { paintRefreshBtn(p, tool); refreshStatus(p, tool); }
  }
}

/** Unload a pane's frame (a pill past the live limit, keep_alive: false). */
function unloadPane(p) {
  p.seq += 1;
  p.refreshing = false;
  if (p.frame) unloadFrame(p.frame);
  clearFrameTimer(p);
  hideNote(p);
  hideError(p);
  p.loaded = false;
}

function setHash(id) {
  try {
    const url = location.pathname + location.search + (id ? '#tool=' + encodeURIComponent(id) : '');
    history.replaceState(history.state, '', url);
  } catch { /* not fatal */ }
}

/** Remember the chat a BUILT-IN pane is replacing, so its ✕ can hand it back.
 *  Called by main.js's builtin openers; a no-op when hopping tool to tool. */
export function rememberPrev() {
  const st = deps && deps.state;
  if (!st || isToolId(st.selectedBotId)) return;
  prev = { botId: st.selectedBotId, threadId: st.activeThreadId };
}

// ---------- built-in panes in windows ----------
//
// ONE window system: the four core panes (Harness, StudioForge, Mail, Clients)
// and every add-on pane live in a tool window too, with the same bar, pill,
// layouts and persistence. A core pane's view element moves into the window's
// body (it holds no live frame while it is unloaded, so the move reloads
// nothing) and main.js shows / hides it without touching the chat. An add-on
// gets one window per ADD-ON: its tools are tabs inside it (the window id is
// the group's id when it has two or more tools).

let openingExt = false;

/** The builtin (b) behind a window id, or null. */
function builtinFor(id) {
  if (isGroupId(id)) return null;
  const tool = findTool(id);
  return BUILTIN_BY_ID.get(id) || (tool && tool.kind === 'builtin' ? builtinOf(tool) : null);
}

/** The window an add-on tool's pane lives in: its group's, else its own. */
/** One rule with windowedIds(): an add-on tool lives in its group's window
 *  when the server lists two or more of that owner's tools, else its own. */
function winIdFor(id, owner = null) {
  const b = builtinFor(id);
  const row = findTool(id);
  const own = owner || (b && b.owner) || (row && row.owner) || null;
  if (own && windowedIds().includes(GROUP_PREFIX + own)) return GROUP_PREFIX + own;
  return id;
}

/** Server rows that can be windows: framed tools, then enabled + available
 *  builtins (an add-on with two or more becomes one group window). From the
 *  rows, not the probes or the registered tiles: a reload restores the pills
 *  before either has answered. */
function windowedIds() {
  const list = allTools();
  const out = list.filter((x) => isFramed(x) && x.enabled !== false).map((x) => x.id);
  const byOwner = new Map();
  for (const x of list) {
    if (x.kind !== 'builtin' || x.enabled === false || x.available === false) continue;
    if (x.owner) { if (!byOwner.has(x.owner)) byOwner.set(x.owner, []); byOwner.get(x.owner).push(x.id); } else out.push(x.id);
  }
  for (const [owner, ids] of byOwner) out.push(...(ids.length >= 2 ? [GROUP_PREFIX + owner] : ids));
  return out;
}

function groupInfo(id) {
  const g = groupMeta(id);
  if (g) return { title: g.title, glyph: () => toolGlyph(g) };
  const owner = String(id).slice(GROUP_PREFIX.length);
  const row = allTools().find((x) => x.owner === owner);
  if (!row) return null;
  const title = SPEECH_RE.test(String(row.owner_title || '') + ' ' + owner) ? t('tools.speech') : (row.owner_title || owner);
  return { title, glyph: () => toolGlyph(row) };
}

function mountBuiltin(rec) {
  const b = builtinFor(rec.id);
  const pane = b && !b.owner && deps && deps.panes ? deps.panes[b.feature] : null;
  if (pane) {
    const view = pane.el();
    if (view) {
      rec.pane = pane;
      rec.paneHome = { parent: view.parentNode, next: view.nextSibling };
      view.classList.add('hidden');
      rec.body.append(view);
    }
    return;
  }
  // An add-on (one tool or a group): a box for its tabs and its root.
  rec.extBox = el('div', { class: 'appwin-ext ext-tool-body' });
  rec.extRoot = el('div', { class: 'ext-tool-root' });
  rec.extBox.append(rec.extRoot);
  rec.body.append(rec.extBox);
}

/** false = not ready (the feature's probe has not said yes, or the add-on's
 *  tiles are not registered yet): appwin tries again on retryLoad(). */
function loadBuiltin(rec) {
  if (rec.pane) {
    const b = builtinFor(rec.id);
    if (b && deps && typeof deps.builtinOn === 'function' && !deps.builtinOn(b.feature)) return false;
    rec.pane.show();
    return true;
  }
  if (!rec.extRoot) return false;
  if (openingExt) return true;
  let tabId = rec.id;
  if (isGroupId(rec.id)) {
    const g = groupMeta(rec.id);
    if (!g || !g.tabs.length) return false;
    const want = groupTab.get(g.owner);
    tabId = (g.tabs.find((x) => x.id === want) || g.tabs[0]).id;
  }
  const b = builtinFor(tabId);
  if (!b || typeof b.open !== 'function') return false;
  rec.tab = tabId;
  b.open(tabId);
  return true;
}

function unloadBuiltin(rec) {
  if (rec.pane) { rec.pane.hide(); return; }
  if (!rec.extRoot) return;
  const entry = rec.extRoot._entry;
  rec.extRoot._entry = null;
  rec.extRoot.replaceChildren();
  const strip = rec.extBox && rec.extBox.querySelector('.ext-tool-tabs');
  if (strip) strip.remove();
  rec.tab = null;
  if (entry && entry.onClose) { try { entry.onClose(); } catch (e) { console.warn('[ext] tool pane onClose failed', e); } }
}

function destroyBuiltin(rec) {
  unloadBuiltin(rec);
  const view = rec.pane && rec.pane.el();
  if (view && rec.paneHome && rec.paneHome.parent) {
    view.classList.add('hidden');
    rec.paneHome.parent.insertBefore(view, rec.paneHome.next && rec.paneHome.next.parentNode === rec.paneHome.parent ? rec.paneHome.next : null);
  }
}

/** main.js openToolPane: the root an add-on tool's pane renders into — its
 *  window's (opened now when it has none) — or null for a pane with no tool
 *  row behind it (the legacy full pane). */
export function extWindowRoot(id) {
  if (!id || !findTool(id) || isFramed(findTool(id))) return null;
  const wid = winIdFor(id);
  let rec = winRecord(wid);
  if (!rec || !rec.loaded) {
    // An add-on opened its pane itself: open the window WITHOUT calling its
    // opener again (this call is the opener's).
    openingExt = true;
    let ok = false;
    try { ok = winOpen(wid); } finally { openingExt = false; }
    if (!ok) return null;
    rec = winRecord(wid);
  } else if (winVisibleId() !== wid) winOpen(wid);
  if (!rec || !rec.extRoot) return null;
  const b = builtinFor(id);
  if (b && b.owner) groupTab.set(b.owner, b.id);
  rec.tab = id;
  return rec.extRoot;
}

/** main.js: bring back the window a pane already lives in (never a full pane). */
export function showToolWindow(id) { return winOpen(winIdFor(id)); }

/** Close the window an add-on tool lives in (its dispose, or its tile went). */
export function closeExtWindow(id, owner = null) {
  const ids = new Set([winIdFor(id, owner), id]);
  if (owner) ids.add(GROUP_PREFIX + owner);
  for (const x of ids) if (winRecord(x)) winClose(x, { force: true });
}

/** Text typed into a page (or a built-in pane) that an unload would lose.
 *  Only what this document can see: a sandboxed cross-origin frame tells us
 *  through the SDK's `unsaved` instead. */
function typedIn(rec) {
  const has = (root) => !!root && [...root.querySelectorAll('textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], [contenteditable="true"]')]
    .some((x) => String(x.isContentEditable ? x.textContent : x.value || '').trim());
  if (has(rec.body)) return true;
  const p = panes.get(rec.id);
  let doc = null;
  try { doc = p && p.frame ? p.frame.contentDocument : null; } catch { doc = null; }
  return has(doc);
}

/** The window manager's view of the tools (js/appwin.js host contract). */
const winHost = {
  ready: () => toolsLoaded,
  info(id) {
    if (isGroupId(id)) return windowedIds().includes(id) ? groupInfo(id) : null;
    const tool = findTool(id);
    if (!tool || tool.enabled === false) return null;
    // layout_auto (a sibling of the row's window block): the tool named no layout.
    const window = tool.window ? { ...tool.window, layout_auto: tool.layout_auto === true } : null;
    if (isFramed(tool)) return { title: toolTitle(tool), glyph: () => toolGlyph(tool), window };
    if (tool.kind === 'builtin' && tool.available !== false && windowedIds().includes(id)) {
      return { title: toolTitle(tool), glyph: () => toolGlyph(tool), window };
    }
    return null;
  },
  knownIds: () => windowedIds(),
  mount: (rec) => { if (isFramed(findTool(rec.id))) makePane(rec); else mountBuiltin(rec); },
  load(rec) {
    const p = panes.get(rec.id);
    if (!p) return loadBuiltin(rec);
    const tool = findTool(rec.id);
    if (!tool) return;
    hideError(p);
    loadFrame(p, tool);
    refreshStatus(p, tool);
  },
  unload(rec) { const p = panes.get(rec.id); if (p) unloadPane(p); else unloadBuiltin(rec); },
  destroy(rec) {
    const p = panes.get(rec.id);
    if (p) { unloadPane(p); panes.delete(rec.id); } else destroyBuiltin(rec);
  },
  typed: (rec) => typedIn(rec),
  stateChanged(rec, s) {
    const p = panes.get(rec.id);
    if (p) postWindowState(p, s);
    if (s.state === 'open' && p) notifyPane(p, deps && deps.state.activeThreadId);
  },
  visibleChanged(id) {
    setHash(id);
    if (deps) renderToolRail();
  },
};

/** The window state, to a pane's frame (apps and static pages alike; it says
 *  nothing but "open/min" and the layout). */
function postWindowState(p, s) {
  const tool = findTool(p.id);
  if (!tool || !p.frame || !p.frame.contentWindow || !p.frame.getAttribute('src')) return false;
  try { p.frame.contentWindow.postMessage({ type: 'dispatch:window-state', state: s.state, layout: s.layout }, stateTarget(tool)); return true; } catch { return false; }
}

function currentWinState(id) {
  const vis = winVisibleId() === id;
  return { state: vis ? 'open' : 'min', layout: vis ? (winVisibleLayout() || 'float') : 'min' };
}

/** Open a tool by id. Builtins go to their own opener; static/url/app tools
 *  open (or come back) in their window. A window-mode tool opened by a click
 *  launches in its own tab and leaves the current view exactly as it was. */
export function openTool(id, { launch = true } = {}) {
  if (!deps || !id) return false;
  // A folded add-on: open the tab it was last on (or its first one). The tab's
  // own opener draws the pane; main.js puts the tab strip above it.
  if (isGroupId(id)) {
    const g = groupMeta(id);
    if (!g || !g.tabs.length) return false;
    const want = groupTab.get(g.owner);
    const tab = g.tabs.find((x) => x.id === want) || g.tabs[0];
    return openTool(tab.id, { launch });
  }
  // `launch: false` (a #tool= restore) never opens a tab by itself: Chromium
  // counts a typed or reloaded URL as user activation, so the gesture check
  // alone would pop the page again on every reload.
  launch = launch && hasGesture();
  const st = deps.state;
  const tool = findTool(id);
  const b = BUILTIN_BY_ID.get(id) || (tool && tool.kind === 'builtin' ? builtinOf(tool) : null);
  if (b) {
    if (tool && tool.enabled === false) return false;
    if (b.owner) groupTab.set(b.owner, b.id);   // remember the group's tab
    const opener = b.open ? () => b.open(b.id) : (deps.openers && deps.openers[b.feature]);
    if (typeof opener !== 'function') return false;
    // Only once the pane's own probe found the feature on (the rail's rule):
    // the tab is another way into the SAME gated page, never a way
    // around its gate. No address from here (loopback seen off the host) →
    // the pane, whose notes explain why.
    if (tool && openMode(tool) === 'window' && deps.builtinOn(b.feature)
        && launch && launchWindow(tool)) return true;
    // Its tool window (one system for every tool). A pane already showing in
    // that window only needs its tab switched.
    // (A core pane needs main.js's adapter; without one it keeps its full pane.)
    if (!b.owner && !(deps.panes && deps.panes[b.feature])) { opener(); return true; }
    const wid = b.owner ? winIdFor(b.id) : b.id;
    const rec = winRecord(wid);
    const wasLoaded = !!(rec && rec.loaded);
    if (typeof deps.closeToolPanes === 'function') deps.closeToolPanes('tool');
    if (isToolId(st.selectedBotId) && typeof deps.restoreView === 'function') {
      const p = prev;
      prev = null;
      deps.restoreView(p, { stay: true });
    }
    if (!winOpen(wid)) { opener(); return true; }   // no row for it (an old backend): the full pane
    if (wasLoaded && b.owner && rec.tab !== b.id) { rec.tab = b.id; opener(); }
    return true;
  }
  if (!isFramed(tool) || tool.enabled === false) return false;
  if (openMode(tool) === 'window' && launch && launchWindow(tool)) return true;
  // A built-in pane on screen goes (it is not a window) and the chat it
  // covered comes back under the window.
  deps.closeToolPanes('tool');
  if (isToolId(st.selectedBotId)) {
    const p = prev;
    prev = null;
    deps.restoreView(p, { stay: true });
  }
  return winOpen(id);
}

/** main.js's closeToolPanes(): a built-in pane is opening, or the chat must be
 *  seen. The window on screen goes to the tray; nothing is closed. */
export function closeTool() {
  const id = winVisibleId();
  if (id) winMinimize(id);
}

/** A lock or a profile switch: every window is torn down at once. */
export function closeAllTools() {
  toolsLoaded = false;   // the next session's list decides what comes back
  winCloseAll();
  setHash(null);
}

/** Which profile is using the app (its windows are its own, on this device). */
export function setToolProfile(profileId) {
  const next = typeof profileId === 'string' && profileId ? profileId : null;
  if (next !== toolProfile) { toolProfile = next; toolsLoaded = false; }
  winSetProfile(profileId);
}
let toolProfile;

/** The tool window on screen, or null. */
export function toolOpen() { return winVisibleId(); }

/** Does the tool window on screen hide the chat (full, or a phone sheet)? */
export function toolCoversChat() { return winCoversChat(); }

/** main.js calls this when the chat's open thread changes. An APP whose window
 *  floats or docks beside the chat hears about it; nothing goes to a static or
 *  url tool, or to a window that covers the chat or is a pill. */
export function notifyActiveThread(threadId) {
  const id = winVisibleId();
  const p = id ? panes.get(id) : null;
  return p ? notifyPane(p, threadId) : false;
}

function notifyPane(p, threadId) {
  if (winVisibleId() !== p.id || !['float', 'left', 'right'].includes(winVisibleLayout())) return false;
  if (!p.loaded || typeof threadId !== 'string' || !THREAD_ID_RE.test(threadId)) return false;
  return postToApp(p, { type: 'dispatch:active-thread', threadId });
}

// ===================== Apps: shell ⇄ frame messaging =====================
// An app's frame is unsandboxed and same-origin, so it could reach into the
// shell directly; the contract says it does not, and the shell holds up its
// half by acting ONLY on messages that (a) come from our own origin and (b)
// come from the frame of a live window that holds an app. The window is found
// by `event.source`, so a message from one tool's frame can only ever act on
// that tool's window. Anything else — another window, a closed one, a static
// tool (opaque origin), a url tool (someone else's origin) — is ignored.
//
// Shell → app messages: dispatch:theme, dispatch:lang, dispatch:frame (live
// `app:<id>:*` frames) and dispatch:window-state to EVERY live window of that
// app (a pill included, so its progress keeps arriving), and
//   {type:'dispatch:active-thread', threadId}   the chat beside it,
// only to the window on screen while it floats or docks.

const THREAD_ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;

/** Post to an app pane's frame. Same origin only. */
function postToApp(p, msg) {
  const tool = findTool(p.id);
  if (!isApp(tool) || !p.frame || !p.frame.contentWindow || !p.frame.getAttribute('src')) return false;
  try { p.frame.contentWindow.postMessage(msg, location.origin); return true; } catch { return false; }
}

/** The shell's theme, as its runtime stamped it on <html>. */
function shellTheme() {
  const root = document.documentElement;
  return {
    type: 'dispatch:theme',
    palette: root.getAttribute('data-palette'),
    theme: root.getAttribute('data-theme'),
    contrast: root.getAttribute('data-contrast-profile'),
    textSize: root.getAttribute('data-text-size'),
    motion: root.getAttribute('data-motion'),
  };
}

function syncPane(p) {
  postToApp(p, shellTheme());
  postToApp(p, { type: 'dispatch:lang', lang: document.documentElement.getAttribute('lang') || 'en' });
}

/** Tell every live app window the shell's theme and language, and relabel the
 *  window chrome. main.js calls this on a language switch; the theme runtime's
 *  'ui-theme-change' event calls it too. */
export function syncAppFrame() {
  winRepaint();
  for (const p of panes.values()) {
    if (p.rec) {
      p.refreshBtn.title = t('tools.refresh_title');
      p.openLink.title = t('tools.open_tab');
      p.openLink.setAttribute('aria-label', t('tools.open_tab'));
      paintRefreshBtn(p, findTool(p.id));
    }
    syncPane(p);
  }
}

/** A live `app:<id>:*` WebSocket frame: hand it to that app's window, on screen
 *  or a pill. Returns true when it was posted. */
export function forwardAppFrame(frame) {
  if (!frame || typeof frame.type !== 'string') return false;
  let sent = false;
  for (const p of panes.values()) {
    const tool = findTool(p.id);
    if (!isApp(tool) || !frame.type.startsWith(`app:${tool.id}:`)) continue;
    sent = postToApp(p, { type: 'dispatch:frame', frame }) || sent;
  }
  return sent;
}

/** A pane's frame finished loading: its theme, language, saved layout, window
 *  state and (beside the chat) the chat's thread. */
function onPaneLoad(p) {
  if (!p.frame || !p.frame.getAttribute('src')) return;
  watchAppFrame(p);
  onFrameLoad(p);
  syncPane(p);
  pushToolState(p);
  postWindowState(p, currentWinState(p.id));
  notifyPane(p, deps && deps.state.activeThreadId);
}

/** 'section' or 'section#anchor' (lower case, a few safe characters, short). */
export const SETTINGS_TARGET_RE = /^[a-z][a-z-]{1,30}(#[a-z0-9:._-]{1,80})?$/;

function onAppMessage(ev) {
  if (!deps) return;
  const p = paneBySource(ev.source);
  const tool = p ? findTool(p.id) : null;
  // Both checks, always: origin says "our code", source says "this window's
  // frame" (not a popup it opened, not a frame left over from a close).
  if (!p || !isApp(tool) || ev.origin !== location.origin) return;
  const msg = ev.data;
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
  switch (msg.type) {
    case 'dispatch:open-thread': {
      const id = typeof msg.threadId === 'string' ? msg.threadId : '';
      if (!THREAD_ID_RE.test(id)) return;
      let hint = null;
      if (msg.hint && typeof msg.hint === 'object') {
        // A hint is data for the app's own thread hook: small, and plain JSON.
        try { const s = JSON.stringify(msg.hint); if (s.length <= 2048) hint = JSON.parse(s); } catch { /* dropped */ }
      }
      // Only the window on screen may move the chat: a pill (or a page left
      // live behind another window) asking would switch the chat unasked.
      if (winVisibleId() !== p.id) return;
      const opts = { botId: tool.bot_id || null, hint, appId: tool.id };
      // Beside the chat (float / dock): the thread opens there and the window
      // stays. Covering it (full, a phone sheet): the window goes to the tray.
      if (winVisibleId() === p.id && ['float', 'left', 'right'].includes(winVisibleLayout())
          && typeof deps.openThreadInSplit === 'function') {
        deps.openThreadInSplit(id, opts);
        return;
      }
      winMinimize(p.id);
      // A phone sheet gives back its history entry (async): navigate after it.
      if (typeof deps.openThread === 'function') winAfterHistory(() => deps.openThread(id, opts));
      return;
    }
    case 'dispatch:lightbox': {
      if (winVisibleId() !== p.id) return;   // a pill never pops a viewer over the chat
      // A picture set (Image Studio results) for the shell's own viewer. The
      // shell validates it (same-origin paths only, capped) before it opens.
      // Its actions come back to the same frame as ids only (dispatch:lightbox-action): the
      // page runs its own code with its own session, so the viewer adds no new power.
      const frameWin = ev.source;
      const reply = (m) => { try { frameWin.postMessage(m, location.origin); } catch { /* frame gone */ } };
      if (typeof deps.lightbox === 'function') deps.lightbox({ items: msg.items, index: msg.index, actions: msg.actions }, reply);
      return;
    }
    case 'dispatch:open-settings': {
      if (winVisibleId() !== p.id) return;   // only from the window on screen
      // An app's "set this up" button (Image Studio's empty state): open Settings on
      // a section, never anything else. The shell decides what this session may see.
      const target = String(msg.target == null ? '' : msg.target);
      if (!SETTINGS_TARGET_RE.test(target)) return;
      if (typeof deps.openSettings === 'function') deps.openSettings(target);
      return;
    }
    case 'dispatch:close':
      // The app asked to close itself: no "are you sure", it knows.
      winClose(p.id, { force: true });
      return;
    case 'dispatch:toast': {
      if (winVisibleId() !== p.id) return;   // a pill speaks through its status line
      const text = String(msg.text == null ? '' : msg.text).slice(0, 500);
      if (text) deps.toast(text, !!msg.error);
      return;
    }
    case 'dispatch:set-title':
      winSetTitle(p.id, String(msg.text == null ? '' : msg.text).slice(0, 120));
      return;
    default:
  }
}

/** The window SDK (app-sdk.js `win`, or the same message from a static page):
 *  status, badge, attention, busy, unsaved, minimize. Routed by source to that
 *  tool's window; the origin must be one that frame can have. */
const WINDOW_OPS = new Set(['status', 'badge', 'attention', 'busy', 'unsaved', 'minimize']);
function onWindowMessage(ev) {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object' || msg.type !== 'dispatch:window' || !WINDOW_OPS.has(msg.op)) return;
  const p = paneBySource(ev.source);
  const tool = p ? findTool(p.id) : null;
  // Apps and static pages only: a url tool is someone else's site, and must not
  // write under our title, hold Close behind a question or ask for attention.
  if (!p || !tool || !(isApp(tool) || tool.kind === 'static') || !stateOriginOk(tool, ev.origin)) return;
  winSetLive(p.id, msg.op, msg.op === 'attention' || msg.op === 'minimize' ? true : msg.value);
}

// ===================== Activity inside tool windows (4.4) =====================
// The idle auto-lock listens on the shell's own window, and an iframe's keys and pointer
// never reach it: ten minutes of typing in Image Studio looked idle and the device locked
// under the person's fingers. Every kind of frame now reports use, throttled by the shell's
// bumpIdle (deps.activity): nothing else is ever done with it.
//   app     same origin, no sandbox: the shell listens on the frame's own window and counts
//           only TRUSTED events (a real key or touch; a script's dispatchEvent is not use).
//   static, url   sandboxed / someone else's: only focus moving into the frame and the
//           pointer entering it, seen from the shell. Their messages are never trusted to
//           keep a session unlocked (4.4 review: a setInterval posting "activity" would
//           hold off the idle lock forever, Basic's included).
const ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'wheel', 'input', 'touchstart', 'scroll'];

function frameActivity(ev) {
  if (ev && ev.isTrusted === false) return;
  if (deps && typeof deps.activity === 'function') deps.activity();
}

function watchAppFrame(p) {
  const tool = findTool(p.id);
  if (!isApp(tool) || !p.frame) return;
  let w = null;
  try { w = p.frame.contentWindow; void w.document; } catch { return; }   // not same-origin: skip
  if (!w || w.__dispatchActivity) return;
  try {
    w.__dispatchActivity = true;
    for (const ev of ACTIVITY_EVENTS) w.addEventListener(ev, frameActivity, { passive: true, capture: true });
  } catch { /* a frame that went away mid-load */ }
}

/** Focus moved from the shell into a tool's frame (the shell's window blurs and the
 *  frame is the active element): a person clicked or tabbed into it. */
function onShellBlur() {
  setTimeout(() => {
    const a = document.activeElement;
    if (a && a.tagName === 'IFRAME' && [...panes.values()].some((p) => p.frame === a)) frameActivity();
  }, 0);
}

// ===================== Tool layout state (static / url / app frames) =====================
// A tool page may keep its viewer's layout (columns, sort, filters…) in the
// shell. A static tool runs sandboxed WITHOUT allow-same-origin, so its own
// localStorage throws; this bridge is the one thing the shell does for it:
//
//   frame → shell  {type:'dispatch:tool-state', op:'get'}
//   frame → shell  {type:'dispatch:tool-state', op:'set', state:<JSON, ≤16 KB>}
//   shell → frame  {type:'dispatch:tool-state', state:<obj|null>[, ok:false]}
//                  in reply to `get`, as the ack of a `set` (ok:false = refused:
//                  not JSON or over the cap; `state` is then what is still
//                  stored), and once after the frame's `load` event.
//
// Stored in THIS browser's localStorage['dispatch-tool-state:<toolId>'] —
// per viewer, per device, never sent to the server. Accepted ONLY from the
// frame of a live window (`event.source` names the window) of a static, url or
// app tool, and only with the origin that frame can have: 'null' (the opaque
// origin of a sandboxed page) for static and url tools, the url's own origin
// for a url tool (it has allow-same-origin), our own origin for an app. A
// static frame's origin is opaque, so replies to it must target '*'; the
// payload is the viewer's own layout, nothing else is ever posted to one.

const TOOL_STATE_TYPE = 'dispatch:tool-state';
const TOOL_STATE_PREFIX = 'dispatch-tool-state:';
export const TOOL_STATE_MAX = 16 * 1024;

function urlOrigin(tool) {
  const u = parseHttpUrl(toolUrl(tool));
  return u ? u.origin : null;
}

function stateOriginOk(tool, origin) {
  if (isApp(tool)) return origin === location.origin;
  if (origin === 'null') return true;
  return tool.kind === 'url' && origin === urlOrigin(tool);
}

/** Where a push to this tool's frame is addressed: an app → our origin, a url
 *  tool → its own origin, a static tool (opaque origin) → '*'. */
function stateTarget(tool, origin = null) {
  if (isApp(tool)) return location.origin;
  if (origin && origin !== 'null') return origin;
  if (tool.kind === 'url' && origin !== 'null') return urlOrigin(tool) || '*';
  return '*';
}

function byteLength(s) {
  try { return new TextEncoder().encode(s).length; } catch { return s.length; }
}

/** The stored state for a tool id, or null (missing, unreadable, no storage). */
export function readToolState(id) {
  try {
    const raw = window.localStorage.getItem(TOOL_STATE_PREFIX + id);
    return raw == null ? null : JSON.parse(raw);
  } catch { return null; }
}

/** Store (or, with null, forget) a tool's state. False = refused: undefined,
 *  not JSON-serialisable, over TOOL_STATE_MAX bytes, or storage unavailable. */
function writeToolState(id, state) {
  try {
    if (state === null) { window.localStorage.removeItem(TOOL_STATE_PREFIX + id); return true; }
    const json = JSON.stringify(state);
    if (typeof json !== 'string' || byteLength(json) > TOOL_STATE_MAX) return false;
    window.localStorage.setItem(TOOL_STATE_PREFIX + id, json);
    return true;
  } catch { return false; }
}

function postToolState(tool, frame, target, extra = null) {
  if (!frame || !frame.contentWindow) return false;
  const msg = { type: TOOL_STATE_TYPE, state: readToolState(tool.id), ...(extra || {}) };
  try { frame.contentWindow.postMessage(msg, target); return true; } catch { return false; }
}

/** Push a pane's stored state to its frame (the frame's `load`). */
export function pushToolState(p) {
  const tool = p ? findTool(p.id) : null;
  if (!isFramed(tool) || !p.frame || !p.frame.getAttribute('src')) return false;
  return postToolState(tool, p.frame, stateTarget(tool));
}

function onToolStateMessage(ev) {
  if (!deps) return;
  const msg = ev.data;
  if (!msg || typeof msg !== 'object' || msg.type !== TOOL_STATE_TYPE) return;
  const p = paneBySource(ev.source);
  const tool = p ? findTool(p.id) : null;
  if (!p || !isFramed(tool) || !p.frame.contentWindow) return;
  if (!stateOriginOk(tool, ev.origin)) return;
  const target = stateTarget(tool, ev.origin);
  if (msg.op === 'get') { postToolState(tool, p.frame, target); return; }
  if (msg.op === 'set') {
    const ok = Object.prototype.hasOwnProperty.call(msg, 'state') && writeToolState(tool.id, msg.state);
    postToolState(tool, p.frame, target, ok ? null : { ok: false });
  }
}

/** `#tool=<id>` → that tool's id, or null. */
export function hashToolId(hash = location.hash) {
  const m = /^#tool=([^&]+)$/.exec(hash || '');
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

/** Open the tool named in the URL hash, if any (the tool's own gate still applies). */
export function openFromHash() {
  const id = hashToolId();
  if (!id || !deps) return false;
  if (winVisibleId() === id) return true;
  const ok = openTool(id, { launch: false });
  if (!ok) deps.toast(t('tools.not_found'), true);
  return ok;
}

// ===================== Settings → Tools =====================

function cloneTools(list) {
  return (list || []).map((x) => JSON.parse(JSON.stringify(x)));
}

/** What goes over the wire: builtins carry only id/kind/enabled (the only
 *  fields the manifest honours for them), the rest only schema fields. */
export function serializeTools(list) {
  return (list || []).map((x) => {
    if (x.kind === 'builtin') {
      const out = { id: x.id, kind: 'builtin', enabled: x.enabled !== false };
      if (x.open === 'window' || x.open === 'frame') out.open = x.open;
      return out;
    }
    // An app row may only carry id/kind/enabled (+ trusted, for an add-on in
    // the data dir) — its package on disk owns everything else.
    if (isApp(x)) {
      const out = { id: x.id, kind: 'app', enabled: x.enabled !== false };
      if (x.trusted === true) out.trusted = true;
      return out;
    }
    const out = {};
    for (const k of WRITABLE) {
      if (x[k] === undefined || x[k] === null || x[k] === '') continue;
      out[k] = x[k];
    }
    out.enabled = x.enabled !== false;
    return out;
  });
}

function sortedDraft() {
  // Builtins, then apps (by manifest order), then static/url — the rail's order.
  const order = (x) => {
    if (x.kind === 'builtin') return BUILTINS.indexOf(builtinOf(x));
    if (isApp(x)) return 100 + (Number.isFinite(x.order) ? Math.min(Math.max(x.order, 0), 800) : 800);
    return 1000;
  };
  return draft.map((x, i) => [x, i]).sort((a, b) => order(a[0]) - order(b[0]) || a[1] - b[1]);
}

function settingsError(msg, badIdx = null) {
  const box = $('tools-settings-error');
  if (box) {
    box.textContent = msg || '';
    box.classList.toggle('hidden', !msg);
  }
  if (settingsHost) {
    settingsHost.querySelectorAll('.tools-row.invalid').forEach((r) => r.classList.remove('invalid'));
    if (badIdx != null) {
      const row = settingsHost.querySelector(`.tools-row[data-idx="${badIdx}"]`);
      if (row) row.classList.add('invalid');
    }
  }
}

function locationText(tool) {
  if (tool.kind === 'static') return [tool.root, tool.entry || 'index.html'].filter(Boolean).join(' → ');
  if (tool.kind === 'url') return tool.url || '';
  return '—';
}

function toolRow(tool, idx) {
  const name = toolTitle(tool);
  // An app's title and icon come from its package (app.yaml), like a
  // builtin's from the code: only the switch is the operator's here.
  const builtin = tool.kind === 'builtin' || isApp(tool);
  const row = el('tr', { class: 'tools-row', dataset: { idx: String(idx) } });
  // Each cell names its column, so the row reads as a card at narrow widths (data-narrow="cards").
  const td = (cls, col, kids) => el('td', { class: cls, 'data-label': col ? t(`tools.col_${col}`) : null }, kids);

  // Icon
  const iconCell = td('tools-cell-icon', 'icon');
  if (builtin) {
    iconCell.append(toolTile(tool));
  } else {
    const inp = el('input', {
      type: 'text', class: 'tools-input tools-input-icon', maxlength: '16',
      'aria-label': t('tools.field_icon'), value: tool.icon || '',
    });
    // A live preview: the tile the rail will draw for what is typed.
    let preview = toolTile(tool);
    inp.addEventListener('input', () => {
      draft[idx].icon = inp.value.trim(); draftDirty = true;
      const next = toolTile(draft[idx]);
      preview.replaceWith(next); preview = next;
    });
    inp.addEventListener('change', () => saveSoon());
    iconCell.append(el('div', { class: 'tools-icon-edit' }, [preview, inp]));
  }
  row.append(iconCell);

  // Title
  const tbox = el('div');
  const titleCell = td('tools-cell-title', 'title', [tbox]);
  if (builtin) {
    tbox.append(el('span', { text: name }));
    if (isApp(tool)) tbox.append(el('div', { class: 'muted tools-id', text: tool.id }));
  }
  else {
    const inp = el('input', {
      type: 'text', class: 'tools-input', maxlength: '80',
      'aria-label': t('tools.field_title'), value: tool.title || '',
    });
    inp.addEventListener('input', () => { draft[idx].title = inp.value; draftDirty = true; });
    inp.addEventListener('change', () => saveSoon());
    tbox.append(inp, el('div', { class: 'muted tools-id', text: tool.id }));
  }
  row.append(titleCell);

  row.append(td('tools-cell-kind', 'kind', [t(KIND_LABEL[tool.kind] || 'tools.kind_static')]));

  // Location (read-only by design: paths and refresh live in tools.yaml)
  // One box per cell, so a narrow card shows the column name and the whole value side by side.
  const box = el('div');
  const loc = td('tools-cell-loc', 'location', [box]);
  if (isApp(tool)) {
    box.append(el('code', { class: 'tools-loc', dir: 'ltr', text: appSrc(tool) }));
  } else if (!builtin) {
    box.append(el('code', { class: 'tools-loc', dir: 'ltr', text: locationText(tool) }));
    if (tool.has_refresh || tool.refresh) box.append(el('span', { class: 'tools-badge', text: t('tools.has_refresh') }));
  } else if (tool.available === false) {
    // The switch is what gets saved; the feature itself is off on this install.
    box.append(el('span', { class: 'muted', text: t('tools.not_installed') }));
  } else {
    box.append(el('span', { class: 'muted tools-loc-none', text: '—' }));
  }
  // How it opens: only where a tab is a real alternative (a page at an
  // address — static, url, or a builtin the server gave an address field).
  const windowable = tool.kind === 'static' || tool.kind === 'url'
    || (tool.kind === 'builtin' && Object.prototype.hasOwnProperty.call(tool, 'open_url'));
  if (windowable) {
    // A tick with its word; the long name says which tool for a screen reader.
    box.append(el('div', {}, [check({ label: t('tools.col_open'), aria: t('tools.open_window_aria', { name }),
      checked: tool.open === 'window',
      onChange: (on) => { draft[idx].open = on ? 'window' : 'frame'; draftDirty = true; saveSoon(); } })]));
  }
  row.append(loc);

  // Enabled
  const onCell = td('tools-cell-on', 'enabled', [toggle({ label: t('tools.enabled_aria', { name }), checked: tool.enabled !== false,
    onChange: (v) => { draft[idx].enabled = v; draftDirty = true; saveSoon(); } })]);
  row.append(onCell);
  // The last cell holds the row's icon buttons: ⚙ for a built-in, the bin for a tool of your own.
  const rmCell = td('tools-cell-rm');

  // A built-in tool's own settings (address, folder, port: schema rows the
  // caller draws), under a ⚙ button that opens a row below this one (3.2).
  const bi = tool.kind === 'builtin' ? builtinOf(tool) : null;
  if (bi && settingsOpts && typeof settingsOpts.toolSettings === 'function'
      && (settingsOpts.features || []).includes(bi.feature)) {
    const gear = el('button', {
      type: 'button', class: 'icon-btn ghost tools-gear', 'aria-expanded': String(openGears.has(bi.feature)),
      'aria-label': t('tools.settings_aria', { name }), title: t('tools.settings_aria', { name }),
      dataset: { feature: bi.feature },
    }, [railIcon(RAIL_ICONS.gear)]);
    gear.addEventListener('click', () => {
      if (openGears.has(bi.feature)) openGears.delete(bi.feature); else openGears.add(bi.feature);
      renderSettings();
    });
    rmCell.append(gear);
  }

  // Remove
  if (!builtin) {
    rmCell.append(el('button', {
      type: 'button', class: 'icon-btn ghost tools-remove',
      'aria-label': t('tools.remove', { name }), title: t('tools.remove', { name }),
      onclick: () => { draft.splice(idx, 1); draftDirty = true; renderSettings(); saveSoon(); },
    }, [railIcon(RAIL_ICONS.trash)]));
  }
  row.append(rmCell);
  return row;
}

/** Where the guide for building a tool lives (docs/custom-tools.md in the source tree). */
export const GUIDE_URL = `${SOURCE_URL}/blob/main/docs/custom-tools.md`;

function guideLink() {
  return el('a', {
    class: 'set-link tools-guide-link', href: GUIDE_URL, target: '_blank', rel: 'noopener noreferrer',
    text: t('plugins.guide'),
  });
}

const closeAdd = () => { addOpen = false; addStep = 'choose'; renderSettings(); };
const back = () => { addStep = 'choose'; renderSettings(); };

/** Step 1 of "Add a tool": four cards, one per kind of thing you can add. */
function addChoices() {
  const owner = !!(settingsOpts && settingsOpts.isProtected);
  const card = (key, title, hint, onclick, disabled = false) => el('button', {
    type: 'button', class: 'tools-choice', dataset: { choice: key }, onclick,
    ...(disabled ? { disabled: '', 'aria-disabled': 'true' } : {}),
  }, [
    el('strong', { class: 'tools-choice-title', text: title }),
    el('span', { class: 'tools-choice-hint', text: hint }),
  ]);
  const go = (step) => () => { addStep = step; renderSettings(); const f = $('tools-add-id'); if (f) f.focus(); };
  return el('div', { class: 'tools-add-choose', id: 'tools-add-choose' }, [
    el('h4', { class: 'set-card-title', text: t('plugins.add_choose') }),
    el('div', { class: 'tools-choices' }, [
      card('url', t('plugins.add_site'), t('plugins.add_site_hint'), go('url')),
      card('shortcut', t('plugins.add_shortcut'), t('plugins.add_shortcut_hint'), () => {
        addOpen = false; addStep = 'choose'; renderSettings();
        const host = document.getElementById('plugins-shortcuts');
        if (host && host.scrollIntoView) { try { host.scrollIntoView({ block: 'start' }); } catch { /* ignore */ } }
        const f = host && host.querySelector('.bm-links-in-label');
        const form = f && f.closest && f.closest('details');
        if (form) form.open = true;
        if (f) f.focus();
      }),
      card('static', t('plugins.add_folder'),
        owner ? t('plugins.add_folder_hint') : t('plugins.add_folder_owner'), go('static'), !owner),
      card('app', t('plugins.add_app'), t('plugins.add_app_hint'), go('app')),
    ]),
    actions(guideLink(), button({ text: t('common.cancel'), onClick: closeAdd })),
  ]);
}

function addForm() {
  if (addStep === 'choose') return addChoices();
  if (addStep === 'app') {
    return el('div', { class: 'tools-add-app', id: 'tools-add-app' }, [
      el('h4', { class: 'set-card-title', text: t('plugins.add_app') }),
      el('p', { class: 'dev-group-hint', text: t('plugins.add_app_hint') }),
      actions(guideLink(), button({ text: t('common.back'), onClick: back })),
    ]);
  }
  const form = el('form', { id: 'tools-add-form', novalidate: 'novalidate', 'aria-label': t(addStep === 'static' ? 'plugins.add_folder' : 'plugins.add_site') });
  const kind = { value: addStep === 'static' ? 'static' : 'url' };
  const field = (key, id, attrs = {}) => {
    const input = el('input', { type: 'text', class: 'ui-input', id, autocomplete: 'off', spellcheck: 'false', ...attrs });
    return [setRow({ label: t(key), control: input }), input];
  };
  const [fId, iId] = field('tools.field_id', 'tools-add-id', { maxlength: '40', dir: 'ltr' });
  const [fTitle, iTitle] = field('tools.field_title', 'tools-add-title', { maxlength: '80' });
  const [fIcon, iIcon] = field('tools.field_icon', 'tools-add-icon', { maxlength: '16' });
  const [fRoot, iRoot] = field('tools.field_root', 'tools-add-root', { dir: 'ltr', placeholder: '/abs/path' });
  const [fEntry, iEntry] = field('tools.field_entry', 'tools-add-entry', { dir: 'ltr', placeholder: 'index.html' });
  const [fUrl, iUrl] = field('tools.field_url', 'tools-add-url', { dir: 'ltr', placeholder: 'https://' });
  const syncKind = () => {
    const isUrl = kind.value === 'url';
    fRoot.classList.toggle('hidden', isUrl);
    fEntry.classList.toggle('hidden', isUrl);
    fUrl.classList.toggle('hidden', !isUrl);
  };
  syncKind();
  form.append(el('h4', { class: 'set-card-title', text: form.getAttribute('aria-label') }),
    card(fId, fTitle, fIcon, fRoot, fEntry, fUrl),
    actions(el('button', { type: 'submit', class: 'btn-primary', text: t('tools.add_confirm') }),
      button({ text: t('common.back'), onClick: back }), button({ text: t('common.cancel'), onClick: closeAdd })));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = iId.value.trim();
    if (!ID_RE.test(id)) { settingsError(t('tools.id_invalid')); iId.focus(); return; }
    if (draft.some((x) => x.id === id) || (deps && deps.isBotId && deps.isBotId(id))) {
      settingsError(t('tools.id_taken')); iId.focus(); return;
    }
    if (!iTitle.value.trim()) { settingsError(t('tools.title_required')); iTitle.focus(); return; }
    const tool = { id, title: iTitle.value.trim(), kind: kind.value, enabled: true };
    if (iIcon.value.trim()) tool.icon = iIcon.value.trim();
    if (kind.value === 'static') {
      const root = iRoot.value.trim();
      if (!root.startsWith('/')) { settingsError(t('tools.root_required')); iRoot.focus(); return; }
      tool.root = root;
      if (iEntry.value.trim()) tool.entry = iEntry.value.trim();
    } else {
      if (!parseHttpUrl(iUrl.value.trim())) { settingsError(t('tools.url_invalid')); iUrl.focus(); return; }
      tool.url = iUrl.value.trim();
    }
    draft.push(tool);
    draftDirty = true;
    addOpen = false;
    addStep = 'choose';
    settingsError('');
    renderSettings();
    saveSoon();
  });
  return form;
}

function renderSettings() {
  const host = settingsHost;
  if (!host) return;
  host.textContent = '';
  host.append(el('div', { class: 'tools-settings-error hidden', id: 'tools-settings-error', role: 'alert' }));
  if (!draft) {
    host.append(el('p', { class: 'muted', text: t('common.loading') }));
    return;
  }
  const rows = sortedDraft();
  if (!rows.length) host.append(el('p', { class: 'muted', text: t('tools.empty') }));
  else {
    const table = el('table', { class: 'ui-table ui-table--compact' });
    table.append(el('thead', {}, [el('tr', {}, [
      el('th', { scope: 'col', text: t('tools.col_icon') }),
      el('th', { scope: 'col', text: t('tools.col_title') }),
      el('th', { scope: 'col', text: t('tools.col_kind') }),
      el('th', { scope: 'col', text: t('tools.col_location') }),
      el('th', { scope: 'col', text: t('tools.col_enabled') }),
      el('th', { scope: 'col' }, [el('span', { class: 'sr-only', text: t('common.delete') })]),
    ])]));
    const body = el('tbody');
    // What this install cannot run goes last, under one line that opens it: a switch there
    // changes nothing you can see. Kept in the same table, so every tool stays reachable.
    const missing = (tool) => tool.kind === 'builtin' && tool.available === false;
    const here = rows.filter(([tool]) => !missing(tool));
    const away = rows.filter(([tool]) => missing(tool));
    const fold = here.length > 0 && away.length > 0;
    for (const [tool, idx] of fold ? [...here, null, ...away].map((r) => r || [null, -1]) : rows) {
      if (!tool) {
        const b = el('button', { type: 'button', class: 'tools-away-toggle', 'aria-expanded': String(awayOpen),
          onclick: () => { awayOpen = !awayOpen; renderSettings(); settingsHost.querySelector('.tools-away-toggle')?.focus(); } },
        [spriteIcon(awayOpen ? 'chevron-down' : 'chevron-right', 14), el('span', { text: `${t('tools.not_installed')} (${away.length})` })]);
        body.append(el('tr', { class: 'tools-away-row' }, [el('td', { colspan: '6' }, [b])]));
        if (!awayOpen) break;
        continue;
      }
      body.append(toolRow(tool, idx));
      const bi = tool.kind === 'builtin' ? builtinOf(tool) : null;
      if (bi && openGears.has(bi.feature) && settingsOpts && settingsOpts.toolSettings) {
        const holder = el('div', { class: 'tools-settings-rows' }, [el('p', { class: 'muted', text: t('common.loading') })]);
        body.append(el('tr', { class: 'tools-settings-row', dataset: { feature: bi.feature } }, [
          el('td', { colspan: '6' }, [holder])]));
        Promise.resolve(settingsOpts.toolSettings(bi.feature, holder)).then((r) => {
          if (!r) holder.replaceChildren(el('p', { class: 'muted', text: t('tools.settings_none') }));
        });
      }
    }
    table.append(body);
    // A record table: one card per tool at narrow widths (UI-STANDARD 4).
    host.append(el('div', { class: 'ui-table-wrap', 'data-narrow': 'cards' }, [table]));
  }
  const addArea = el('div', { class: 'tools-add-area', dataset: { anchor: 'add' } });
  if (addOpen) addArea.append(addForm());
  else {
    addArea.append(el('button', {
      type: 'button', class: 'btn-secondary', id: 'tools-add',
      onclick: () => {
        addOpen = true; addStep = 'choose'; renderSettings();
        const c = document.querySelector('#tools-add-choose .tools-choice:not([disabled])');
        if (c) c.focus();
      },
    }, [spriteIcon('plus', 14), ` ${t('tools.add')}`]));
  }
  host.append(addArea);
  // The operator's pointer to tools.yaml: where the paths a row only shows are edited.
  host.append(more({ title: t('settings.advanced') }, el('p', { class: 'dev-group-hint tools-path-note' }, [
    `${t('tools.settings_path')} `,
    el('code', { class: 'tools-path', dir: 'ltr', text: toolsPath || 'tools.yaml' }),
    ` ${t('tools.location_hint')}`,
  ])));
}

/** Settings → Tools was activated. Loads a fresh list into a draft. */
export async function mountToolsSettings(pane, opts = {}) {
  settingsHost = pane;
  settingsOpts = opts || {};
  draft = null;
  draftDirty = false;
  addOpen = false;
  addStep = 'choose';
  renderSettings();
  try {
    const r = await api.tools();
    tools = normalize(r && r.tools);
    toolsPath = (r && typeof r.path === 'string') ? r.path : '';
    draft = cloneTools(tools);
  } catch (e) {
    draft = cloneTools(tools || []);
    renderSettings();
    settingsError(t('tools.load_failed', { error: (e && e.message) || '' }));
    return;
  }
  renderSettings();
}

export function toolsSettingsDirty() { return !!draftDirty; }

/** Pull an offending row index out of a 422 body, whatever shape it has. */
function errorIndex(body) {
  // The tools API puts it at the top level: {detail, index, field, message}.
  if (body && typeof body.index === 'number') return body.index;
  const d = body && (body.detail !== undefined ? body.detail : body);
  const look = (o) => {
    if (!o || typeof o !== 'object') return null;
    if (typeof o.index === 'number') return o.index;
    if (Array.isArray(o.loc)) { const n = o.loc.find((x) => typeof x === 'number'); if (n != null) return n; }
    return null;
  };
  if (Array.isArray(d)) { for (const x of d) { const n = look(x); if (n != null) return n; } return null; }
  return look(d) ?? look(d && d.errors);
}

/** A row changed: save the table shortly (3.2: no Save button; a burst of
 *  changes is one request). */
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; saveToolsSettings(); }, 250);
}

/** PUT the draft. Inline error on a 422; rail re-rendered on success. */
export async function saveToolsSettings() {
  if (!draft) return false;
  settingsError('');
  // Send in the displayed order (builtins first) so a 422's index points at
  // the row the user sees.
  const ordered = sortedDraft().map(([x]) => x);
  try {
    const r = await api.toolsSave(serializeTools(ordered));
    tools = normalize(r && r.tools);
    draft = cloneTools(tools);
    draftDirty = false;
    renderSettings();
    renderToolRail();
    if (deps) {
      deps.toast(t('tools.saved'));
      // A builtin switched on/off changes a server feature flag — let the
      // pane probes catch up.
      if (typeof deps.onSaved === 'function') deps.onSaved();
      winSyncKnown();     // a window whose tool was switched off goes
    }
    return true;
  } catch (e) {
    const idx = e && e.status === 422 ? errorIndex(e.body) : null;
    const b = e && e.body;
    // Prefer the structured {field, message} the tools API sends; the flat
    // detail repeats the index we already print.
    const msg = (b && typeof b.message === 'string' && b.message)
      ? (b.field ? `${b.field}: ${b.message}` : b.message)
      : String((e && e.message) || '').replace(/^\d{3}:\s*/, '');
    // idx is into `ordered`; map it back to the draft index the rows carry.
    const draftIdx = idx != null && ordered[idx] ? draft.indexOf(ordered[idx]) : null;
    settingsError(idx != null
      ? t('tools.error_at', { n: String(idx + 1), error: msg })
      : t('tools.save_failed', { error: msg }), draftIdx);
    return false;
  }
}

// ===================== Wiring =====================

/** Hand this module the app. `d`:
 *    state            the app state (selectedBotId, activeThreadId)
 *    openers          {harness, studioforge, mail, practice} → the builtin openers
 *    openThread(id, {botId, hint, appId})  an app asked to open one of its threads
 *    closeToolPanes   main.js's pane closer (called with 'tool' before opening)
 *    builtinOn(f)     is that builtin's feature available right now?
 *    builtinDot(f)    the status-dot class for that builtin ('' = no dot)
 *    groupState()     worst-of the builtin services ('error'|'starting'|'running'|'')
 *                     for the desktop Tools button's dot
 *    restoreView(p)   put the selection {botId, threadId} back after a close
 *    paintPlaceholder(title, glyph)  the thread-list stand-in while a tool is up
 *                     (glyph is a node: toolGlyph()'s line icon or typed emoji)
 *    renderSidebar, isMobile, navigate, toast, isBotId, onSaved
 *    openSettings(target)  an app asked for Settings on 'section#anchor'
 */
export function wireTools(d) {
  deps = d;
  winSetHost(winHost);
  wireAppWindows({
    isMobile: d.isMobile,
    historyPush: d.historyPush,
    toast: d.toast,
    announce: d.announce,
    focusChat: d.focusChat,
    canDragClose: d.canDragClose,
    backToChat: d.backToChat,
  });
  window.addEventListener('hashchange', () => { if (hashToolId()) openFromHash(); });
  // Apps: messages from a window's frame, routed by source to that window.
  window.addEventListener('message', onAppMessage);
  // The window SDK (status, badge, attention, busy, unsaved, minimize).
  window.addEventListener('message', onWindowMessage);
  // Every framed tool: its saved layout, on request and once per load.
  window.addEventListener('message', onToolStateMessage);
  // 4.4: use inside a tool window keeps the idle lock away (see watchAppFrame).
  window.addEventListener('blur', onShellBlur);
  document.addEventListener('ui-theme-change', () => { for (const p of panes.values()) syncPane(p); });
  // The Tools popup: its keys, and a re-layout when the viewport crosses the
  // phone breakpoint (one button ⇄ tile grid). Any resize moves the anchor,
  // so an open popup closes rather than floating somewhere stale.
  const menu = $('tools-menu');
  if (menu) menu.addEventListener('keydown', onMenuKey);
  // A rail button parked here does what it does on the bar, then the popup
  // closes -- except one that opens a menu of its own (the profile chip), which
  // would otherwise lose its anchor.
  const more = $('tools-more');
  if (more) {
    more.addEventListener('click', (e) => {
      const b = e.target.closest('button, a');
      if (!b || !more.contains(b) || b.getAttribute('aria-haspopup')) return;
      closeToolsMenu();
    });
  }
  const arrange = $('tools-arrange');
  if (arrange) {
    arrange.addEventListener('click', () => {
      closeToolsMenu();
      if (deps && typeof deps.arrangeRail === 'function') deps.arrangeRail();
    });
  }
  window.addEventListener('resize', () => {
    if (menuOpen) closeToolsMenu();
    if (deps && compactRail() !== lastCompact) renderToolRail();
  });
}
