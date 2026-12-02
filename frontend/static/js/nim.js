// No-Image Mode — render the app with no pictures at all.
//
// Not dimmed, not placeholdered, not lazy-loaded: OMITTED. Chat media, avatars
// and reaction images are all absent, and a message whose only content was a
// picture leaves no row behind.
//
// The important half is that nothing is FETCHED. A CSS `display: none` would
// hide every image while still downloading it, which for a feature whose whole
// claim is "these are not here" would be the dishonest implementation. So NIM
// rides the markdown chokepoint — renderMarkdown's `noMedia`, which
// strips media from the markdown SOURCE before any innerHTML assignment — and
// the browser never issues the request.
//
// What it deliberately does NOT do: hide anything from the server, or from
// anyone who opens devtools. See canDisableNim() below.

import { row, toggle } from './settings-ui.js?v=1';

const FLAG_KEY = 'dispatch-nim';

// The live answer, mirrored in memory.
//
// localStorage can REFUSE a write — a browser with site data blocked for this
// origin throws on setItem — and the catch below cannot un-apply the CSS that
// has already been applied. That left the worst possible state: data-nim="on"
// hiding every picture while nimEnabled() read false, so every image was still
// FETCHED and merely hidden. Exactly the dishonest implementation this module
// exists to avoid. The mirror is the truth for this session; storage is how it
// survives a reload, and initNim() reconciles the two on the way in.
let active = null;

export function nimEnabled() {
  if (active !== null) return active;
  try { return localStorage.getItem(FLAG_KEY) === '1'; } catch { return false; }
}

/** Turn it on or off.
 *
 *  Enabling never needs a reload: the strip happens at render time, so the
 *  caller re-rendering the open thread is enough. Disabling is the same in
 *  reverse. The <html> attribute drives the CSS half (avatars) and is also
 *  what the no-FOUC <head> script sets, so the two paths agree.
 */
export function setNim(on) {
  active = !!on;
  try { localStorage.setItem(FLAG_KEY, on ? '1' : '0'); } catch { /* storage off */ }
  applyNim(active);
}

/** Set the two <html> attributes NIM drives.
 *
 *  NIM subsumes the Minimal-avatars setting by borrowing its ATTRIBUTE rather
 *  than duplicating ~20 CSS selectors (including the mobile-rail block inside a
 *  media query, which a copy would silently miss). The stored preference key is
 *  never written, so switching NIM off restores whatever the user actually
 *  chose — which is the whole reason to drive the attribute and not the key.
 */
function applyNim(on) {
  const html = document.documentElement;
  if (on) {
    html.setAttribute('data-nim', 'on');
    html.setAttribute('data-avatar-style', 'minimal');
    return;
  }
  html.removeAttribute('data-nim');
  let pref = null;
  try { pref = localStorage.getItem('dispatch-avatar-style'); } catch { /* storage off */ }
  if (pref === 'minimal') html.setAttribute('data-avatar-style', 'minimal');
  else html.removeAttribute('data-avatar-style');
}

// ---- Minimal avatars ------------------------------------------------------
// The device preference that data-avatar-style stores. It lives HERE, not in
// main.js, because NIM borrows the same attribute (applyNim above) and the two
// must agree on who owns it: while NIM is on, minimal avatars are FORCED and
// the preference is read-only — the Settings checkbox shows this ticked and
// disabled, and a pinned rail button reports blocked instead of toggling.

/** Are avatars minimal right now — by preference, or forced by NIM? */
export function minimalAvatarsEnabled() {
  if (nimEnabled()) return true;
  try { return localStorage.getItem('dispatch-avatar-style') === 'minimal'; } catch { return false; }
}

/** Write the preference and apply it. Refuses while NIM owns the attribute —
 *  same rule the Settings checkbox enforces (see syncMinimalAvatarRow). */
export function setMinimalAvatars(on) {
  if (nimEnabled()) return;
  const html = document.documentElement;
  if (on) html.setAttribute('data-avatar-style', 'minimal');
  else html.removeAttribute('data-avatar-style');
  try {
    if (on) localStorage.setItem('dispatch-avatar-style', 'minimal');
    else localStorage.removeItem('dispatch-avatar-style');
  } catch { /* private mode */ }
}

/** Apply the stored flag to the DOM. The <head> script already did this before
 *  first paint; this exists so a storage-disabled browser still converges, and
 *  so boot order can't leave the attribute and the key disagreeing. */
export function initNim() {
  active = null;                 // re-read storage: a new page load is the
  const on = nimEnabled();       // only moment storage can be authoritative
  active = on;
  applyNim(on);
  return on;
}

/** May this session switch NIM OFF?
 *
 *  The point of the ratchet: enable NIM, hand someone the tablet, and no
 *  picture can come back without signing in. Turning it ON is always allowed —
 *  a control that refuses to make things stricter would be absurd.
 *
 *  `locked` is main.js's nimLocked(): the install has a lock and nobody is
 *  signed in on this device (the shared default profile an unsigned device
 *  lands on counts as nobody). A signed-in profile may disable — being signed
 *  in IS the credential, no second prompt — and a device with no lock at all
 *  may disable (there is no credential to demand).
 *
 *  This is a UX gate, NOT a security boundary. The flag is localStorage and
 *  anyone with devtools can flip it. It stops a handed-over tablet; it does not
 *  stop a determined adult, and the UI copy must never imply otherwise.
 */
export function canDisableNim(locked) {   // eslint-disable-line no-unused-vars
  // 4.0 (maintainer, 2026-10-24): "allow any user to change modes". The ratchet stopped
  // the shared PIN-less profile (and a signed-out lock screen) from ever turning
  // NIM back off, which stranded the household tile with no pictures. Anyone may
  // switch it either way now; the parameter stays so the callers read the same.
  return true;
}

/** Is a message nothing but pictures?
 *
 *  Such a row is dropped entirely in NIM — sender, timestamp and all — because
 *  an empty bubble is still a visible trace of the image. The message is of
 *  course still on the server and returns when NIM goes off.
 *
 *  THE SHAPE MATTERS, and the first version of this function got it wrong: it
 *  looked for `msg.attachments` / `msg.metadata.attachments`, and DisPatch has
 *  no such field. MessageOut (backend/app/models.py) is
 *  {id, thread_id, role, content, created_at, media_url, metadata} — media
 *  travels as `media_url` or as `[[media:…]]` / `![](…)` inside `content`.
 *  So the check could never return true and picture-only rows were never
 *  dropped. The unit tests did not catch it because they were written against
 *  the same imagined shape, so they tested a fiction and passed.
 *
 *  A non-image attachment keeps its row: `[[doc:…]]` directives are NOT
 *  stripped by stripMediaSource, so they survive as text and the first check
 *  below returns false — which is the behaviour we want, expressed as a
 *  consequence of how the strip works rather than as a separate special case.
 */
export function isMediaOnly(msg, stripSource) {
  if (!msg) return false;
  const raw = msg.content || '';
  const stripped = stripSource ? stripSource(raw) : raw;
  // Anything readable left over — prose, a [[doc:…]] card, a caption — means
  // this message is not purely a picture.
  if (stripped.trim()) return false;

  // No text. Now require a POSITIVE media signal, so a genuinely empty message
  // is left to whatever already handles empty messages rather than being
  // silently eaten by this feature.
  if (msg.media_url) return true;
  if (stripSource && stripped !== raw) return true;   // had [[media:…]] / ![](…)

  // Forward-compatible: if an attachments array ever appears, honour it.
  const atts = (msg.metadata && msg.metadata.attachments) || msg.attachments || [];
  if (!atts.length) return false;
  return atts.every((a) => {
    const mime = String((a && (a.mime || a.type)) || '');
    return mime.startsWith('image/') || mime.startsWith('video/');
  });
}

/** Should this message leave NO row at all in No-Image Mode?
 *
 *  Two kinds of message are pure image footprint:
 *
 *   - a picture-only message (isMediaOnly above), and
 *   - a REACTION TRACE. A reaction is a picture; its trace message exists only
 *     to caption one. Declining to build the special trace row is not enough —
 *     the message then falls through to ordinary system rendering and shows its
 *     raw content ("⚡ <bot> reacted · Check In") in a bubble, which is exactly
 *     the visible trace NIM removes. That happened in use: the pictures were
 *     gone and their captions were still lining the thread.
 *
 *  One predicate so both callers and the tests agree on what "gone" means.
 */
export function shouldDropMessage(msg, stripSource) {
  if (!msg) return false;
  if (msg.metadata && msg.metadata.kind === 'reaction') return true;
  return isMediaOnly(msg, stripSource);
}

/** The locale hints were written to follow the name on one line; on a line of their own they start with a capital. */
const cap = (s) => String(s).charAt(0).toLocaleUpperCase() + String(s).slice(1);

/** The Settings row. Self-contained, like privacyRow(), so the settings modal
 *  needs to know nothing about how any of this works.
 *
 *  `locked` decides whether the box is operable; `onChange` re-renders. When it
 *  is locked we still show it CHECKED — hiding the control would leave the user
 *  wondering why there are no pictures.
 *
 *  `pinSet` picks the hint. Three states, three sentences: locked ("sign in to turn
 *  this off"), PIN set ("a device nobody is signed in on keeps it on"), and no PIN at
 *  all — where the ratchet is vacuous (canDisableNim returns true with no PIN)
 *  and promising a PIN gate would be a lie. That third string (nim.hint_nopin)
 *  was translated into all eight locales and then never rendered.
 */
export function nimRow(t, { locked: deviceLocked = false, pinSet = true, onChange } = {}) {
  const on = nimEnabled();
  const locked = on && !canDisableNim(deviceLocked);
  const hintKey = locked ? 'nim.hint_locked' : (pinSet ? 'nim.hint' : 'nim.hint_nopin');
  const hintEn = locked
    ? 'Pictures are hidden. Sign in to turn this off.'
    : 'Hide every picture: chat pictures, profile and bot pictures and reactions. Nothing is'
      + ' downloaded.' + (pinSet
        ? ' Once on, a device nobody is signed in on keeps it on until someone signs in.'
        : ' Set a PIN to stop this being switched off.');
  // A switch row (UI-STANDARD 2). Locked = shown ON and disabled, never hidden.
  const box = toggle({ id: 'nim-toggle', checked: on, disabled: locked });
  const label = row({ label: t ? t('nim.title') : 'No-Image Mode', hint: t ? cap(t(hintKey)) : hintEn, control: box });
  box.addEventListener('change', () => {
    setNim(box.checked);
    if (onChange) onChange(box.checked);
  });
  return label;
}
