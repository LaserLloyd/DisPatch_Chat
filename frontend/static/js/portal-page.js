// The sign-in page of an app's own address (GET /auth/portal,
// backend/app/app_signin.py).
//
// A browser that opens an app or tool page at an address where it is not
// signed in (or is signed in as a profile that may not open the page) lands
// here instead of on a dead end. It shows the same profile tiles and PIN /
// password form as DisPatch's own sign-in (signin.js), signs in through the
// same routes (POST /api/auth/login, or /api/auth/switch when this browser
// already has a session here) and then goes on to the page.
//
// Where it goes on to is `data-next`, which the SERVER validated before it
// printed it (a path on this origin under an app or tool prefix). This script
// never reads a destination from the URL. `data-profile` is a hint that only
// preselects a tile; it is never a credential.
//
// Two cases need no sign-in at all:
//   - the browser IS signed in here, but the link came from another site, so
//     the Strict session cookie was not sent with that first request. From
//     this page (same origin) it is: try the page once, and only show the
//     tiles if the gate still refuses. A plain page path is opened at once; a
//     link that carries a query string waits for a press on "Continue to the
//     page", because SameSite=Strict exists so that another site cannot make
//     this browser load a signed-in page with input of that site's choosing.
//   - the page is inside a frame (DisPatch's own pane on a browser that sends
//     no fetch metadata). A frame never gets a sign-in: it gets the short
//     note and a link that opens the page in a tab of its own.

import { init as initI18n, t } from './i18n.js?v=5';
import { api } from './api.js?v=40';
import { renderSignIn } from './signin.js?v=20';
import { announceSession } from './wake-cover.js?v=1';

/** Session-storage key: the page this tab already retried with its cookie. */
export const TRIED_KEY = 'dp-portal-tried';

/** The tile a hint names: by id, else by name (case-insensitive), else null. */
export function hintedProfile(profiles, hint) {
  const h = String(hint || '').trim();
  if (!h || !Array.isArray(profiles)) return null;
  return profiles.find((p) => p && p.id === h)
    || profiles.find((p) => p && typeof p.name === 'string' && p.name.toLowerCase() === h.toLowerCase())
    || null;
}

/** The texts of the page for this visit. */
export function portalTexts({ code, page }) {
  if (!page) return { title: t('portal.title_home'), sub: t('portal.sub_home') };
  return {
    title: t('portal.title'),
    sub: t(code === 'permission_denied' ? 'portal.sub_denied' : 'portal.sub'),
  };
}

function isFramed(win) {
  try { return !!win && win.top !== win.self; } catch { return true; }
}

/**
 * Build the page.
 *   doc       the document holding #portal
 *   apiImpl   {authStatus, login, switchProfile} (tests stub it)
 *   navigate  (href) -> void, how the page leaves after a sign-in
 *   framed    is this page inside a frame? (default: asked of the window)
 *   storage   where "already retried" is remembered (default: sessionStorage)
 * Resolves the sign-in control (renderSignIn's), or null when no sign-in was drawn.
 */
export async function start({
  doc = globalThis.document, apiImpl = api, navigate = null, i18n = initI18n,
  framed = isFramed(globalThis.window), storage = undefined,
} = {}) {
  const root = doc.getElementById('portal');
  if (!root) return null;
  const next = root.dataset.next || '/';
  const page = !!root.dataset.page;
  const go = navigate || ((href) => globalThis.location.replace(href));
  let store = storage;
  if (store === undefined) { try { store = globalThis.sessionStorage; } catch { store = null; } }
  const tried = () => { try { return store ? store.getItem(TRIED_KEY) : null; } catch { return null; } };
  const setTried = (v) => { try { if (store) { if (v) store.setItem(TRIED_KEY, v); else store.removeItem(TRIED_KEY); } } catch { /* storage off */ } };
  try { await i18n(); } catch { /* the shipped English stays */ }
  const title = doc.getElementById('portal-title');
  const sub = doc.getElementById('portal-sub');
  const home = doc.getElementById('portal-home');
  const host = doc.getElementById('portal-tiles');
  doc.title = t('portal.doc_title');
  if (home) home.textContent = t('portal.open_dispatch');

  if (framed) {
    // Never a sign-in inside a frame: the note, and a way out to a real tab.
    if (title) title.textContent = t('portal.title');
    if (sub) sub.textContent = t('portal.framed');
    const open = doc.createElement('a');
    open.id = 'portal-open-tab';
    open.className = 'btn-primary portal-open-tab';
    open.href = next;
    open.target = '_blank';
    open.rel = 'noopener';
    open.textContent = t('portal.open_tab');
    if (host) host.replaceChildren(open);
    return null;
  }

  const texts = portalTexts({ code: root.dataset.code, page });
  if (title) title.textContent = texts.title;
  if (sub) sub.textContent = texts.sub;

  let status;
  try {
    status = await apiImpl.authStatus();
  } catch {
    if (sub) sub.textContent = t('portal.unreachable');
    return null;
  }
  // Signed in here already (the cookie just did not travel with a link from
  // another site): this same-origin page can open the page. Once per page; if
  // the gate still refuses, the tiles below are for switching profile.
  const current = status.signed_in && status.profile ? status.profile.id : null;
  if (current && page && tried() !== next) {
    const onward = () => { setTried(next); if (sub) sub.textContent = t('portal.going'); go(next); };
    if (!next.includes('?')) { onward(); return null; }
    const name = (status.profile && status.profile.name) || '';
    if (sub) sub.textContent = t('portal.signed_in_as', { name });
    const cont = doc.createElement('button');
    cont.type = 'button';
    cont.id = 'portal-continue';
    cont.className = 'btn-primary portal-continue';
    cont.textContent = t('portal.continue_page');
    cont.addEventListener('click', () => { cont.disabled = true; onward(); }, { once: true });
    if (host) host.replaceChildren(cont);
    return null;
  }
  setTried(null);
  if (current && page && sub) sub.textContent = t('portal.sub_denied');

  const profiles = Array.isArray(status.profiles) ? status.profiles : [];
  if (!profiles.length) {
    // Nothing to pick here (an install without profiles yet): DisPatch itself knows what to do.
    if (sub) sub.textContent = t('portal.no_profiles');
    return null;
  }
  // A browser already signed in on this origin as someone who may not open the
  // page SWITCHES (the old session ends); otherwise it is a plain sign-in.
  const ctl = renderSignIn(host, {
    profiles,
    currentId: current,
    onSubmit: async (profile, opts) => {
      const send = current ? apiImpl.switchProfile : apiImpl.login;
      await send(profile.id, { pin: opts.pin, password: opts.password });
      announceSession();        // other windows of this browser ask who this is now
      if (sub) sub.textContent = t('portal.going');
      go(next);
    },
    remember: () => false,
  });
  const hinted = hintedProfile(profiles, root.dataset.profile);
  // Preselect only a tile that asks for something: picking a tile with no PIN
  // IS the sign-in, and a link must never sign anybody in by itself.
  if (hinted && hinted.id !== current && hinted.credential && hinted.credential !== 'none') ctl.pick(hinted.id);
  return ctl;
}

if (typeof document !== 'undefined' && document.getElementById('portal')
    && !globalThis.__DISPATCH_TEST__) {
  start();
}
