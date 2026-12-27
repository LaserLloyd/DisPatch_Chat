// The page a launch ticket lands on (GET /auth/handoff, backend/app/app_signin.py).
//
// The ticket is in the URL fragment. This script takes it out of the address
// bar at once (so a reload or the history never presents it twice), posts it to
// the redeem route of THIS origin, and then, as the server says:
//
//   ok              this browser is (now) that profile here: on to the page;
//   confirm         this browser is not known as that profile's, so the person
//                   is asked "Continue as <name>?" first. A ticket is a link
//                   somebody could pass on: without the question, opening one
//                   would sign you in as whoever made it;
//   anything else   (expired, used, another origin, a browser signed in here
//                   as someone else) the sign-in portal, profile preselected.
//
// `next` and the portal address come from the server-rendered data attributes:
// the server validated them, this script never builds a destination from the URL.

import { init as initI18n, t } from './i18n.js?v=5';
import { announceSession } from './wake-cover.js?v=1';

const TICKET_RE = /(?:^#|&)ticket=([A-Za-z0-9_%-]{20,300})(?:&|$)/;

/** The ticket in a location hash, or ''. */
export function ticketFrom(hash) {
  const m = TICKET_RE.exec(String(hash || ''));
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return ''; }
}

/** How long the "Continue as" button stays dead after it appears. A page that opened this
 *  one in a popup can ask for "one more click" or "press Enter" and time it to land here;
 *  a button that is not focused and not live yet takes neither. */
export const ARM_DELAY_MS = 700;

/** Redeem and move on. Resolves 'page' | 'portal' (where the tab was sent); with a
 *  confirmation pending it resolves once the person has chosen. */
export async function run({
  doc = globalThis.document, win = globalThis.window, fetchImpl = null, i18n = initI18n, armDelayMs = ARM_DELAY_MS,
} = {}) {
  const root = doc.getElementById('handoff');
  const next = (root && root.dataset.next) || '';
  const portal = (root && root.dataset.portal) || '/auth/portal';
  const go = (href) => win.location.replace(href);
  const ticket = ticketFrom(win.location.hash);
  try { win.history.replaceState(null, '', win.location.pathname + win.location.search); } catch { /* not vital */ }
  if (!next || !ticket) { go(portal); return 'portal'; }
  const send = fetchImpl || win.fetch.bind(win);
  const redeem = async (confirmed) => {
    try {
      const res = await send('/api/auth/handoff/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify(confirmed ? { ticket, next, confirmed: true } : { ticket, next }),
      });
      const got = res.ok ? await res.json() : null;
      if (got && got.ok === true) announceSession();   // this browser may be somebody else now
      return got;
    } catch { return null; }
  };
  const first = await redeem(false);
  if (first && first.ok === true && first.next === next) { go(next); return 'page'; }
  const name = first && first.confirm === true && first.next === next && first.profile
    && typeof first.profile.name === 'string' ? first.profile.name : '';
  const actions = doc.getElementById('handoff-actions');
  if (!name || !actions) { go(portal); return 'portal'; }

  // Ask. The name is the server's (the ticket's own profile), never the link's.
  try { await i18n(); } catch { /* the shipped English stays */ }
  const note = doc.getElementById('handoff-note');
  if (note) note.textContent = t('portal.continue_sub');
  const yes = doc.createElement('button');
  yes.type = 'button';
  yes.className = 'btn-primary portal-continue';
  yes.id = 'handoff-continue';
  // The name must be on the button even when no locale file could be loaded.
  const label = t('portal.continue_as', { name });
  yes.textContent = label.includes(name) ? label : `${label} ${name}`;
  const other = doc.createElement('a');
  other.id = 'handoff-other';
  other.href = portal;
  other.textContent = t('portal.other_profile');
  // Not focused, and dead for a moment: only a deliberate press on a button the person
  // has had time to read says yes.
  yes.disabled = true;
  actions.replaceChildren(yes, other);
  actions.hidden = false;
  setTimeout(() => { yes.disabled = false; }, armDelayMs);
  return new Promise((resolve) => {
    yes.addEventListener('click', async () => {
      if (yes.disabled) return;
      yes.disabled = true;
      const second = await redeem(true);
      if (second && second.ok === true && second.next === next) { go(next); resolve('page'); return; }
      go(portal);
      resolve('portal');
    }, { once: true });
  });
}

if (typeof document !== 'undefined' && document.getElementById('handoff')
    && !globalThis.__DISPATCH_TEST__) {
  run();
}
