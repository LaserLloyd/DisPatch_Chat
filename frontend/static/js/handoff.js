// Launch tickets: open a DisPatch page that lives at ANOTHER address of this
// install in its own tab, already signed in.
//
// The session cookie is host-only and SameSite=Strict, so a tab opened at the
// tailnet name carries no session when you signed in on `localhost` (or on an
// IP, or over http). The server side is backend/app/app_signin.py; this is the
// launcher half:
//
//   1. open the tab at once, inside the click (a fetch first would end the
//      user gesture and the popup blocker would eat the tab);
//   2. cut the opener link (the page never gets a handle on DisPatch's window);
//   3. ask the server for a ticket: 60 seconds, single use, bound to this
//      profile, that page and that exact origin;
//   4. send the tab to `<origin>/auth/handoff?next=...#ticket=...`. The ticket
//      rides in the fragment, which no server or proxy log ever sees.
//
// When the server refuses (not a page of this install, an address it does not
// answer to, a locked session) or the request fails, the tab simply goes to the
// page itself, where the sign-in portal asks for the PIN with this profile
// preselected. Nothing here is a credential path: no ticket, no shortcut.
//
// No imports on purpose: links.js and tools.js both use it, and the pure parts
// are tested under plain node.

/** The pages a ticket can be for: an app's or a static tool's own page tree. */
const PAGE_RE = /^\/(apps|tools)\/[a-z0-9-]{1,40}\//;

/** The query key that preselects a profile tile on the sign-in portal. */
export const HINT_PARAM = 'dp_profile';

const MINT_TIMEOUT_MS = 8000;

/** `url` as a URL when it is a DisPatch app/tool page on an origin OTHER than
 *  `base`'s, else null (same origin: the cookie already goes there; anything
 *  else: not ours to sign in to). */
export function handoffCandidate(url, base) {
  let u; let here;
  try {
    here = new URL(String(base));
    u = new URL(String(url), here);
  } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.origin === here.origin) return null;
  if (u.username || u.password) return null;
  return PAGE_RE.test(u.pathname) ? u : null;
}

/** `url` with the profile hint added (the portal preselects that tile). */
export function withHint(url, profileId) {
  if (!profileId) return String(url);
  try {
    const u = new URL(String(url));
    u.searchParams.set(HINT_PARAM, String(profileId));
    return u.href;
  } catch { return String(url); }
}

/** Ask this origin's server for a ticket for `url`.
 *  Resolves {ok: true, url} (the handoff address, ticket in the fragment) or
 *  {ok: false, profileId, reason}. The server names the profile only when the
 *  address is one of its own; a `reason` (not a page, an unknown origin) means
 *  the address is not this install's to sign in to. Never rejects. */
export async function mintTicket(url, { fetchImpl = globalThis.fetch, timeoutMs = MINT_TIMEOUT_MS } = {}) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl('/api/auth/handoff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ url: String(url) }),
      signal: ctl ? ctl.signal : undefined,
    });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    const reason = (body && typeof body.reason === 'string') ? body.reason : '';
    // Never tell an address that is not ours who is signed in here.
    const profileId = (!reason && body && typeof body.profile_id === 'string') ? body.profile_id : '';
    if (!res.ok || !body || typeof body.ticket !== 'string' || typeof body.handoff_url !== 'string') {
      return { ok: false, profileId, reason };
    }
    // The server built the address; it must still be the origin we asked for.
    const want = new URL(String(url));
    const land = new URL(body.handoff_url);
    if (land.origin !== want.origin || land.hash) return { ok: false, profileId: '', reason: 'bad_answer' };
    return { ok: true, url: `${land.href}#ticket=${encodeURIComponent(body.ticket)}`, profileId };
  } catch {
    return { ok: false, profileId: '', reason: 'failed' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Open `url` in its own tab. A DisPatch page at another address of this
 *  install goes through a launch ticket; everything else opens exactly as
 *  before (noopener, noreferrer).
 *
 *  Returns 'plain' (opened the old way), 'handoff' (tab opened, ticket on its
 *  way), 'blocked' (the browser refused the blank tab; the plain open was
 *  tried instead) or 'failed' (nothing could be opened). `done`, when given,
 *  is called once the tab has been sent somewhere: done('ticket' | 'portal'). */
export function openWithHandoff(url, { win = globalThis.window, fetchImpl, done = null } = {}) {
  const plain = () => {
    try { win.open(String(url), '_blank', 'noopener,noreferrer'); return true; } catch { return false; }
  };
  const target = win && win.location ? handoffCandidate(url, win.location.href) : null;
  if (!target) return plain() ? 'plain' : 'failed';
  let tab = null;
  // No `noopener` here: it makes window.open return null, and the tab could
  // not be steered once the ticket arrives. The opener link is cut by hand.
  try { tab = win.open('about:blank', '_blank'); } catch { tab = null; }
  if (!tab) return plain() ? 'blocked' : 'failed';
  try { tab.opener = null; } catch { /* some browsers refuse the write; the page is still ours */ }
  const send = (href, how) => {
    try { tab.location.replace(href); } catch { try { tab.close(); } catch { /* gone */ } }
    if (typeof done === 'function') done(how);
  };
  mintTicket(target.href, { fetchImpl: fetchImpl || win.fetch.bind(win) }).then(
    (r) => (r.ok ? send(r.url, 'ticket') : send(withHint(target.href, r.profileId), 'portal')),
    () => send(target.href, 'portal'),
  );
  return 'handoff';
}

/** A plain primary click (no modifier keys, left button)? Middle-click,
 *  ctrl-click and friends keep the browser's own behaviour: they open the
 *  page itself, which then offers the sign-in portal. */
export function plainClick(ev) {
  return !!ev && !ev.defaultPrevented && (ev.button === 0 || ev.button === undefined)
    && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !ev.altKey;
}
