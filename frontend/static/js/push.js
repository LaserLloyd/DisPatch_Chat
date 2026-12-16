// Web Push — Settings → Device → Notifications.
//
// A ping on this device's lock screen when a bot replies, a picture is ready
// or a scheduled post lands: "Nova replied", never what Nova said. The server
// (backend/app/push.py) only ever sends {kind, thread_id, title}; tapping the
// notification opens the thread (sw.js `notificationclick`).
//
// Rules the row follows:
//   * Signed out: not built at all (the routes refuse anyway).
//   * Push needs a secure context. http://<lan-ip>:8765 is not one, so there
//     the switch is disabled and says to open the https address instead.
//   * The server binds a subscription to a REMEMBERED device; on an ordinary
//     session it answers 403 and the row says how to get one.
//
// DOM through the Settings builders (settings-ui.js) + fetch: the module is precached by sw.js
// like the rest of the shell and can be unit-tested with a fake window.

import { row, toggle } from './settings-ui.js?v=1';

const ENDPOINT = '/api/push';

/** Can this browser, on this address, do push at all?
 *  reason: '' | 'insecure' | 'unsupported' */
export function pushSupport(win = globalThis) {
  if (!win || !win.isSecureContext) return { ok: false, reason: 'insecure' };
  const nav = win.navigator || {};
  if (typeof win.Notification === 'undefined' || !nav.serviceWorker
      || typeof win.PushManager === 'undefined') {
    return { ok: false, reason: 'unsupported' };
  }
  return { ok: true, reason: '' };
}

/** base64url (the VAPID public key) -> the Uint8Array subscribe() wants. */
export function urlBase64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function call(win, method, path, body) {
  const r = await win.fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await r.json(); } catch { /* empty */ }
  if (!r.ok) {
    const err = new Error((data && data.detail) || r.statusText || 'request failed');
    err.status = r.status;
    throw err;
  }
  return data;
}

function withTimeout(promise, ms, what) {
  return Promise.race([promise, new Promise((_, reject) => {
    setTimeout(() => reject(new Error(`${what} timed out`)), ms);
  })]);
}

async function registration(win) {
  // `ready` never settles when no worker is registered (privacy mode never
  // registers one), so it gets a deadline instead of a spinner forever.
  return withTimeout(win.navigator.serviceWorker.ready, 5000, 'service worker');
}

/** Subscribe this device and register it with the server. */
export async function enablePush(win = globalThis) {
  const perm = await win.Notification.requestPermission();
  if (perm !== 'granted') {
    const e = new Error('permission'); e.code = 'denied'; throw e;
  }
  const { public_key: key } = await call(win, 'GET', `${ENDPOINT}/vapid`);
  const reg = await registration(win);
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key),
    });
  }
  await call(win, 'POST', `${ENDPOINT}/subscribe`, sub.toJSON());
  return sub;
}

/** After a lock-screen resume: a lock unbinds this device's subscription on the server, so
 *  hand the browser's EXISTING subscription back (docs/design/lock-resume.md, Push). Only when
 *  notifications are already allowed and a subscription already exists: it never asks, never
 *  creates one, and a refusal (a session that is not a remembered one) or any failure is
 *  silent and changes nothing. Returns true when the server took it. */
export async function rebindPushAfterResume(win = globalThis) {
  try {
    if (!pushSupport(win).ok || win.Notification.permission !== 'granted') return false;
    const sub = await (await registration(win)).pushManager.getSubscription();
    if (!sub) return false;
    await enablePush(win);        // permission is granted (no prompt) and the subscription exists
    return true;
  } catch {
    return false;
  }
}

/** Forget this device's subscription on both ends. */
export async function disablePush(win = globalThis) {
  let sub = null;
  try { sub = await (await registration(win)).pushManager.getSubscription(); } catch { /* none */ }
  const q = sub ? `?endpoint=${encodeURIComponent(sub.endpoint)}` : '';
  await call(win, 'DELETE', `${ENDPOINT}/subscribe${q}`);
  if (sub) { try { await sub.unsubscribe(); } catch { /* already gone */ } }
}

/** The Settings row. `t` is i18n's translate.
 *  allowed       false: the profile may not use notifications -> null (the caller hides the card)
 *  remembered    false: this session is known not to be a remembered one -> the hint, and no
 *                GET /api/push/vapid (it would answer 403 into the console)
 *  rememberDays  0: remembering devices is off on this install -> the hint says who turns it on */
export function pushRow(t, { win = globalThis, onToast, allowed = true, remembered = null, rememberDays = null } = {}) {
  if (allowed === false) return null;
  // A switch row (UI-STANDARD 2): label, the hint that says why it is off, the switch at the end.
  const box = toggle({ id: 'push-toggle' });
  const label = row({ label: t('push.title'), hint: t('push.hint'), control: box });
  label.id = 'push-row';
  const hint = label.querySelector('.ui-setting__desc');
  hint.id = 'push-hint';
  box.setAttribute('aria-describedby', 'push-hint');

  const say = (key) => { hint.textContent = t(key); };
  const support = pushSupport(win);
  if (!support.ok) {
    box.disabled = true;
    say(support.reason === 'insecure' ? 'push.needs_https' : 'push.unsupported');
    label.dataset.state = support.reason;
    return label;
  }
  say('push.hint');
  const rememberKey = rememberDays === 0 ? 'push.needs_remember_off' : 'push.needs_remember';
  if (remembered === false) {
    box.disabled = true;
    say(rememberKey);
    label.dataset.state = 'remember';
    return label;
  }

  // Current state: the server knows whether THIS device is subscribed; the
  // browser's permission can have been revoked since, which wins.
  box.disabled = true;
  (async () => {
    let endpoint = '';
    try {
      const reg = await registration(win);
      const sub = await reg.pushManager.getSubscription();
      endpoint = sub ? sub.endpoint : '';
    } catch { /* no worker yet */ }
    try {
      const q = endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : '';
      const s = await call(win, 'GET', `${ENDPOINT}/vapid${q}`);
      box.checked = Boolean(s.subscribed && endpoint && win.Notification.permission === 'granted');
      box.disabled = false;
    } catch (e) {
      box.checked = false;
      if (e.status === 403 && /remember/i.test(e.message)) {
        say(rememberKey);
        label.dataset.state = 'remember';
      } else {
        box.disabled = false;
      }
    }
  })();

  box.addEventListener('change', async () => {
    const want = box.checked;
    box.disabled = true;
    try {
      if (want) {
        await enablePush(win);
        say('push.hint');
        if (onToast) onToast(t('push.on'));
      } else {
        await disablePush(win);
        if (onToast) onToast(t('push.off'));
      }
    } catch (e) {
      box.checked = !want;
      if (e.code === 'denied') say('push.denied');
      else if (e.status === 403 && /remember/i.test(e.message)) {
        say(rememberKey);
        label.dataset.state = 'remember';
      } else if (onToast) onToast(t('push.failed'));
    } finally {
      box.disabled = label.dataset.state === 'remember';
    }
  });
  return label;
}
