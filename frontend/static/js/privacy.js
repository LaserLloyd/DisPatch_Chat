// Privacy mode — make this device hold nothing locally.
//
// For a shared tablet, or a phone that travels. When it is on, the client keeps
// no application cache, no preferences that survive the tab, no drafts, and no
// persistent session cookie.
//
// What it deliberately does NOT do: hide anything from the server. The server
// still stores the full history — deleting that is what the delete controls are
// for. Claiming otherwise would be the dishonest version of this feature.
//
// The setting itself is the one thing that must persist, or turning it on would
// forget itself on reload and the device would silently start caching again.
// It is stored alone, under a key that reveals nothing about the account.

import { row, toggle } from './settings-ui.js?v=2';

const FLAG_KEY = 'dispatch-privacy';

// Databases wiped alongside the keys. localStorage is no longer the only thing
// this app keeps: js/store.js holds drafts, a queued outbox and the tail of
// recently-opened threads in IndexedDB, and a privacy mode that cleared the
// preferences while leaving the actual message text behind would be the
// dishonest version of this feature twice over.
//
// DERIVE THIS LIST TOO. frontend/tests/privacy-keys.test.js reads every
// `export const DB_NAME = '...'` in js/ and every literal passed to
// indexedDB.open / deleteDatabase, and fails on anything missing here.
export const APP_DATABASES = [
  'dispatch-store',           // store.js (drafts, outbox, cached messages)
];

// App keys wiped when the tab goes away. Anything the app persists belongs
// here; a key not listed simply survives, which is the failure this list
// exists to prevent.
//
// DERIVE THIS LIST, DO NOT GUESS AT IT. Before editing, run:
//
//     grep -rn "localStorage.setItem" frontend/static/js frontend/static/index.html
//
// and reconcile — every key that appears there except FLAG_KEY belongs below.
// The list had drifted both ways: three keys that nothing has ever written
// (dispatch-draft, dispatch-thread-collapsed, dispatch-last-bot) padded it out
// while two real ones were missing, so they survived the purge — including
// `lc-remember`, the remembered-unlock preference, which is the single worst
// thing to leave behind on a shared tablet.
// It drifted AGAIN after that, which is why frontend/tests/privacy-keys.test.js
// now derives the writer list mechanically and fails on anything missing:
// pins.js shipped 'dispatch-pinned-settings' and nobody added it here, so a
// wiped device still advertised which settings the last user had pinned.
export const APP_KEYS = [
  'dispatch-palette',         // ui-theme.js (Settings → Appearance → Theme)
  'ui-comfort',               // ui-theme.js (Settings → Appearance: text, spacing, motion…)
  'ui-own-theme',             // ui-theme.js (a person's own colour)
  'dispatch-avatar-style',    // main.js (Settings → Appearance → Avatar style)
  'dispatch-lang',            // i18n.js
  'dispatch-text-size',       // before the kit's comfort took it over
  'dispatch-motion',          // before the kit's comfort took it over
  'dispatch-thinking',        // markdown.js (Settings → Appearance → Thinking)
  'dispatch-chat-character',        // chat-character-gate.js (Appearance → Talking character in chats)
  'dispatch-chat-character-hidden', // chat-character-gate.js (put away)
  'dispatch-chat-character-large',  // chat-dock.js (a phone: larger, under the header)
  'dispatch-keep-unlocked-offered', // main.js (4.4: the one-time "Keep this device unlocked" offer was shown)
  'dispatch-pinned-settings', // pins.js (which settings are on the rail)
  // pins.js (default-on pins the user turned OFF — e.g. the 🎨 theme button).
  // Wiping it restores the shipped rail, which is what "keep nothing" means
  // here: it is a display preference, with no gate behind it to reopen.
  'dispatch-unpinned-defaults',
  'dispatch-custom-links',    // links.js (custom link buttons on the rail)
  'dispatch-menu-bots',       // menubots.js (which bots were parked in the ⌥ menu)
  'dispatch-last-character',  // newchat.js (the character the phone New chat tab goes to)
  'dispatch-imagestudio-sort', // apps/imagestudio studio.js (the results grid's order)
  'dispatch-imagestudio-pay',  // apps/imagestudio studio.js (which Buzz pays for a Civitai picture)
  'dispatch-rail-layout',     // railmenu.js (which rail buttons sit in Tools & more)
  'dispatch-settings-size',   // settings-resize.js (the Settings window's size on this device)
  'dispatch-settings-last',   // main.js (the Settings section this device opened last)
  'dispatch-settings-adv',    // main.js (which Settings "Advanced" disclosures were left open)
  'dispatch-viewer-recent',   // main.js (recent local-viewer paths in the palette)
  'ui-commands:v1',           // ThemeForge ui-menus.js (the palette's recently used actions)
  'ui-viewer-details',        // ThemeForge ui-viewer.js (the picture viewer's options were left open)
  'tl-collapsed',             // main.js (thread list collapsed, desktop)
  'lc-remember',              // main.js (sign-in keypad "keep this device signed in")
  'dp-firstrun-dismissed',    // main.js (the "create the first Admin account" card was put away here)
  'dispatch-signin-notice-day',    // host-notice.js (the day the security notice last showed here)
  'dispatch-signin-notice-resets', // host-notice.js (PIN-reset notices this device has shown)
  'dispatch-password-card',        // host-notice.js (the "set a password" card showed on this device)
  // DELIBERATELY ABSENT: 'dispatch-nim'. No-Image Mode is a RATCHET — once on,
  // a signed-out device cannot turn it off (js/nim.js canDisableNim). Wiping it here
  // would make "clear this device" a one-click way around that gate on a
  // handed-over tablet, which is the exact scenario NIM exists for. It is not
  // an oversight; do not "fix" it by adding the key.
];

// Key FAMILIES wiped the same way: every key that starts with one of these.
// tools.js keeps a framed tool's saved layout (column choice, sort, filters)
// under 'dispatch-tool-state:<tool id>' — one key per tool, so it cannot be
// named in APP_KEYS. frontend/tests/privacy-keys.test.js resolves a
// `setItem(SOMETHING_PREFIX + …)` writer against this list.
export const APP_KEY_PREFIXES = [
  'dispatch-tool-state:',     // tools.js (per-tool layout state bridge)
  // The Image Studio form lives on the server now (nothing writes `dispatch-imagestudio-draft:`
  // any more); an old per-profile copy is deleted by the page and by wipeStudioKeys().
  // apps/imagestudio studio.js: "Not now" on the Reload last generation bar (a timestamp), per profile.
  'dispatch-imagestudio-last-dismissed:',
  // js/appwin-state.js: which tool windows a profile has open or minimised, and
  // each tool's layout (float rect, dock side and share), per profile id.
  'dispatch-appwin:',
];

export function privacyEnabled() {
  try { return localStorage.getItem(FLAG_KEY) === '1'; } catch { return false; }
}

/** Drop the offline application cache and stop the service worker.
 *
 *  The worker only ever caches the app shell (never messages or media — see
 *  sw.js), but the shell still shows that DisPatch was used on this device,
 *  and an installed PWA keeps working offline, which is itself a trace.
 */
async function purgeServiceWorker() {
  try {
    if ('caches' in window) {
      const names = await caches.keys();
      await Promise.all(names.map((n) => caches.delete(n)));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
  } catch { /* best effort: a browser that refuses is not a reason to fail */ }
}

/** Image Studio's old per-device form (and its "Not now" marks) is one key per profile; the form
 *  now lives on the server. A different person is about to use this browser (sign-in, lock,
 *  profile change, sign-out), so none of those keys may outlive the session. */
export function wipeStudioKeys() {
  try {
    const drop = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('dispatch-imagestudio-draft:') || k.startsWith('dispatch-imagestudio-last-dismissed:'))) drop.push(k);
    }
    for (const k of drop) localStorage.removeItem(k);
  } catch { /* storage disabled entirely: nothing to wipe */ }
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith('dispatch-imagestudio-')) sessionStorage.removeItem(k);
    }
  } catch { /* nothing */ }
}

function wipeAppKeys() {
  try {
    for (const k of APP_KEYS) localStorage.removeItem(k);
    const family = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && APP_KEY_PREFIXES.some((p) => k.startsWith(p))) family.push(k);
    }
    for (const k of family) localStorage.removeItem(k);
  } catch { /* storage disabled entirely — nothing to wipe */ }
}

/** Drop the IndexedDB databases the app keeps.
 *
 *  Best-effort and asynchronous, which is a real limitation on the `pagehide`
 *  path: a browser tearing a backgrounded tab down may not run the delete to
 *  completion. It is still worth issuing — the request survives into the next
 *  load in every browser that honours it — and the setPrivacy() path, where
 *  the user is sitting there with the tab open, completes normally.
 */
function wipeAppDatabases() {
  try {
    if (!globalThis.indexedDB) return;
    for (const name of APP_DATABASES) {
      try { indexedDB.deleteDatabase(name); } catch { /* one refusal is not the rest */ }
    }
  } catch { /* no IndexedDB at all — nothing to wipe */ }
}

/** Wipe on the way out.
 *
 *  `pagehide` rather than `beforeunload`: it is the only event that reliably
 *  fires when a mobile browser discards a backgrounded tab, which is exactly
 *  how a phone usually "closes" an app. `visibilitychange` would fire on every
 *  app switch and wipe the theme while the user is still using it.
 */
function armWipe() {
  if (armWipe._armed) return;
  armWipe._armed = true;
  window.addEventListener('pagehide', () => { wipeAppKeys(); wipeAppDatabases(); });
}

/** Call once at boot, before anything reads a preference. */
export async function initPrivacy() {
  if (!privacyEnabled()) return false;
  await purgeServiceWorker();
  armWipe();
  document.documentElement.setAttribute('data-privacy', 'on');
  return true;
}

/** Turn it on or off. Returns true when the page must reload to take effect. */
export async function setPrivacy(on) {
  try { localStorage.setItem(FLAG_KEY, on ? '1' : '0'); } catch { return false; }
  if (on) {
    await purgeServiceWorker();
    armWipe();
    wipeAppKeys();          // don't wait for the tab to close to clear history
    wipeAppDatabases();     // ...including the drafts/outbox/message store
    document.documentElement.setAttribute('data-privacy', 'on');
    return false;
  }
  document.documentElement.removeAttribute('data-privacy');
  // Re-registering the worker needs a fresh page load; the caller reloads.
  return true;
}

/** Should this session be remembered across restarts?
 *
 *  Consulted by the unlock flow. In privacy mode a persistent cookie is exactly
 *  the artefact we are avoiding, so the "keep me signed in" option is refused
 *  rather than merely hidden — hiding a control that still works is how a
 *  privacy feature ends up lying.
 */
export function allowsPersistentSession() {
  return !privacyEnabled();
}

const cap = (s) => String(s).charAt(0).toLocaleUpperCase() + String(s).slice(1);

/** The Settings row. Self-contained so it can be appended by the settings
 *  modal without that modal needing to know how any of this works. */
export function privacyRow(t) {
  // A switch row (UI-STANDARD 2): name, what it does, the switch at the end.
  const box = toggle({ id: 'privacy-toggle', checked: privacyEnabled() });
  const label = row({
    label: t ? t('privacy.title') : 'Privacy mode',
    // The locale hint was written to follow the name: on its own line it starts with a capital.
    hint: t ? cap(t('privacy.hint')) : 'Keep nothing on this device: no offline cache, no saved settings,'
      + ' no staying signed in. Slower to start, and no offline access.',
    control: box,
  });
  box.addEventListener('change', async () => {
    const needsReload = await setPrivacy(box.checked);
    if (needsReload) location.reload();
  });
  return label;
}
