// DisPatch thread list — Today / System notices / Older section bucketing.
//
// Split a bot's thread list into three visible sections so the eye can park on
// what was just touched while machine-made threads stay out of the way until
// a person is needed. The rules live in this single file so they are
// auditable and unit-testable in isolation — main.js is allowed to be a
// controller, this file is allowed to be a function.
//
// Bucketing rules:
//
//   System notices := kind === 'system' AND not pinned AND no attention_since.
//   Today          := pinned, OR attention_since is set, OR updated_at is
//                     within local-today, OR latest-message role is 'user'
//                     within the last 7 days (when role data is supplied).
//   Older          := everything else.
//
// Note on the role rule: a thread whose latest message is from the user and
// updated within the last 7 days is Today. That needs the role of the latest
// message, which the threads endpoint does not return yet, so the criterion
// is parked as an open issue. bucketThreads already takes a
// `lastMessageRoleById` map, so flipping it on later is a small change once
// the backend exposes role on threads.
//
// Sort within the list: pinned first (in the order the backend gave them —
// sortThreads() upstream already preserves that), then by updated_at
// descending, with system threads last. Pinned system threads and system
// threads with attention_since follow the normal Today/Older placement.
//
// The System notices section is collapsed by default; the caller owns the
// persisted open state and passes it to the DOM builder. `visibleOrder` maps
// the buckets plus that flag to the ids actually painted in DOM order.
//
// Pure: same inputs → same outputs. No DOM, no state, no globals. The DOM
// builders live at the bottom and are the only place this file touches
// `document`, so the bucketing tests can run under plain node without jsdom.

// ===================== System threads =====================

// `kind` is the server's contract: "system" for a thread made by a program,
// "chat" (or absent) for an ordinary conversation. `attention_since` marks
// the oldest unread message that needs a person; a system thread carrying it
// is allowed back into Today, because the machine is asking for attention.
// There is no id-pattern guessing: the kind decides.

/** True iff the thread object is a system thread. */
export function isSystemThread(th) {
  return !!th && th.kind === 'system';
}

/** True iff `tid` is a system thread according to a thread-id → kind map. */
export function isSystemId(tid, kindMap) {
  if (!tid || !kindMap) return false;
  return (typeof kindMap.get === 'function' ? kindMap.get(tid) : kindMap[tid]) === 'system';
}

/** The order of the chat list: pinned first, then most recent — and system
 *  threads LAST.
 *
 *  The server sends the same order (ORDER BY is_pinned DESC, updated_at DESC),
 *  so this comparator is what keeps a freshly loaded list and a re-sorted one
 *  identical. System threads are the exception on purpose: their machine
 *  updates would otherwise push them to the top of the rail.
 */
export function compareThreads(a, b) {
  return (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0)
    || (isSystemThread(a) ? 1 : 0) - (isSystemThread(b) ? 1 : 0)
    || (b.updated_at || '').localeCompare(a.updated_at || '');
}

// ===================== Date helpers =====================

/** Local midnight for `now`, in epoch ms. `tzOffsetMin` is "minutes east of UTC"
 *  in the same convention Intl.DateTimeFormat uses: JST = +540, PDT = -420,
 *  UTC-8 (PST) = -480. This is the OPPOSITE sign of Date.getTimezoneOffset(),
 *  which returns minutes WEST. The caller converts at the call site — keeping
 *  the conversion out of the helper means the function is sign-stable for tests.
 *
 *  Worked: PST user, tzOffsetMin = -480, now = 2026-09-15T15:30 PST.
 *    - now + tzOffsetMin*60_000 = local-equivalent UTC = 2026-09-15T15:30Z
 *    - mod 86_400_000 = 55_800_000 (15.5 h past UTC midnight)
 *    - now - 55_800_000 = 2026-09-15T08:00Z = 2026-09-15T00:00 PST  ✓
 *
 *  Edge: tzOffsetMin = 0 against a UTC clock yields UTC midnight, which is what
 *  tests typically want.
 */
export function localMidnight(now, tzOffsetMin) {
  const ms = now + tzOffsetMin * 60_000;
  return now - (ms % 86_400_000);
}

/** True iff `iso` (an ISO 8601 timestamp) parses and falls within local today.
 *  Anything that fails to parse is treated as "not today" — a malformed
 *  timestamp must not bounce the thread to the wrong bucket.
 */
export function isToday(iso, now, tzOffsetMin) {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return false;
  const midnight = localMidnight(now, tzOffsetMin);
  return t >= midnight && t < midnight + 86_400_000;
}

/** True iff `iso` is within the last `days` days, anchored to `now`.
 *  Used by the (b) "user-oriented within 7 days" rule when it is wired up —
 *  not exercised today because role data is missing.
 */
export function withinDays(iso, now, days) {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return false;
  return (now - t) <= days * 86_400_000 && t <= now;
}

// ===================== Bucketing =====================

/** Split a thread list into Today / System notices / Older.
 *
 *  @param {Array<object>} threads            — `state.threads` (already
 *                                              backend-sorted: pinned first,
 *                                              then updated_at desc).
 *  @param {number}        now                — epoch ms (callers pass Date.now()).
 *  @param {number}        tzOffsetMin        — minutes east of UTC for the
 *                                              user's local tz. (In production
 *                                              main.js converts from
 *                                              -new Date().getTimezoneOffset().)
 *  @param {Map<string,string>} [lastMessageRoleById]
 *                                            — threadId → 'user' | 'assistant' |
 *                                              'system'. Undefined in the first
 *                                              cut because the backend does not
 *                                              expose role on the thread row;
 *                                              see the module note.
 *  @returns {Array<{name:'today'|'system'|'older', items:Array<object>}>}
 *
 *  Always returns all three sections, in a stable order (today, system,
 *  older). The caller decides which headers to paint — typically "skip the
 *  header when the section is empty".
 */
export function bucketThreads(threads, now, tzOffsetMin, lastMessageRoleById) {
  const today = [];
  const system = [];
  const older = [];
  const roles = lastMessageRoleById || new Map();

  for (const th of threads || []) {
    if (!th) continue;
    const pinned = !!th.is_pinned;
    const attention = !!th.attention_since;
    if (th.kind === 'system' && !pinned && !attention) {
      system.push(th);
      continue;
    }
    const updatedToday = isToday(th.updated_at, now, tzOffsetMin);
    // Rule (b): wired up but inert without role data. Kept here so a future
    // backend change that exposes role can flip it on without re-reading the
    // bucketing logic.
    const lastRole = roles.get(th.id);
    const userOrientedRecently =
      lastRole === 'user' && withinDays(th.updated_at, now, 7);

    if (pinned || attention || updatedToday || userOrientedRecently) {
      today.push(th);
    } else {
      older.push(th);
    }
  }
  // The backend already sorts (is_pinned DESC, updated_at DESC), and
  // sortThreads() in main.js preserves that on upsert. Today's `pinned` items
  // land before non-pinned because of that incoming order — no extra sort
  // needed here. The Today bucket does, however, separate pins from non-pins
  // visually via the .pinned class on each row.
  return [
    { name: 'today', items: today },
    { name: 'system', items: system },
    { name: 'older', items: older },
  ];
}

/** A stable signature for the inputs that change the section layout. Same
 *  signature on consecutive renders means the cached buckets are still valid
 *  and main.js can skip re-bucketing — repaintPreserving rebuilds the DOM
 *  every WS frame, and re-bucketing 200 threads each time is wasted work.
 *
 *  Composed from:
 *    - thread identity + updated_at + is_pinned + kind + attention_since
 *      (anything that moves a row between buckets)
 *    - now (rounded to 60s — finer grain would just thrash the cache)
 *    - tzOffsetMin
 *    - role map size (its content is harder to hash cheaply; size is enough
 *      for the first cut because role data is empty in practice today)
 */
export function filterSignature(threads, now, tzOffsetMin, lastMessageRoleById) {
  const minutes = Math.floor(now / 60_000);
  const head = threads.length + '|' + minutes + '|' + tzOffsetMin + '|';
  const tail = (lastMessageRoleById && lastMessageRoleById.size) || 0;
  let body = '';
  // updated_at, is_pinned, kind and whether attention is set are enough —
  // title / preview / status don't move a thread between buckets. A loop,
  // not a join, keeps it cheap.
  for (let i = 0; i < threads.length; i++) {
    const th = threads[i];
    body += (th.id || '') + ':' + (th.updated_at || '') + ':'
      + (th.is_pinned ? '1' : '0') + ':' + (th.kind || 'chat') + ':'
      + (th.attention_since ? '1' : '0') + ';';
  }
  return head + body + '|' + tail;
}

/** The ids of the rows painted for these sections, in DOM order. A collapsed
 *  System notices section contributes nothing. Pure: the caller passes the
 *  current sections and the current open flag. */
export function visibleOrder(sections, systemOpen) {
  const ids = [];
  for (const section of sections || []) {
    if (!section) continue;
    if (section.name === 'system' && !systemOpen) continue;
    for (const th of section.items || []) {
      if (th) ids.push(th.id);
    }
  }
  return ids;
}

// ===================== Visibility gate =====================

/** True iff the section headers should render. The desktop binary split is
 *  the whole point of this feature; on mobile the list is intentionally flat.
 *  And while the search modal is open on a wide viewport, the threads list is
 *  visible behind it — a single Older-thread hit could otherwise appear under
 *  a misleading "Older" header.
 */
export function shouldShowThreadSections({ isMobile, searchOpen }) {
  // `isMobile` is deliberately NOT a reason to hide these any more.
  //
  // The split shipped as "first-cut desktop-only", which was a scoping
  // decision rather than a technical one — and it left the feature switched
  // off for the device this app is mostly read on. A phone list is longer in
  // practice, not shorter, so "what did I touch today" is worth MORE there.
  //
  // Search is still a reason: results are ranked by relevance, and bucketing
  // them by date would impose a second, competing order on the same list.
  if (searchOpen) return false;
  return true;
}

// ===================== DOM builder =====================

/** The section header element. Desktop-only: CSS hides it under 600px (see
 *  app.css .thread-section-head + @media). The hairline rule is a CSS
 *  gradient on the parent — there is no separate <hr>.
 *
 *  Uses a placeholder text node when `t` is not provided so a render before
 *  i18n.init() lands still paints something legible (the brief expects this
 *  to never happen — init() resolves before the first render — but a missing
 *  translator would otherwise render blank chrome on a delayed frame).
 */
export function threadSectionHeadEl(name, t) {
  const key = name === 'today' ? 'threads.section.today' : 'threads.section.older';
  const label = (typeof t === 'function') ? t(key) : (name === 'today' ? 'Today' : 'Older');
  const span = document.createElement('span');
  span.className = 'thread-section-head__label';
  span.setAttribute('data-i18n', key);
  span.textContent = label;

  const head = document.createElement('div');
  head.className = 'thread-section-head';
  head.setAttribute('data-section', name);
  head.setAttribute('role', 'presentation');  // chrome, not a heading landmark
  head.appendChild(span);
  return head;
}

/** The collapsible System notices header. Built as a real button so it is
 *  reachable by keyboard; `onToggle` receives the next open state. The label
 *  is static i18n chrome, while the count and the quiet "N new" are dynamic
 *  values painted by the caller. */
export function systemSectionHeadEl({ count = 0, fresh = 0, open = false, t, onToggle } = {}) {
  const tr = typeof t === 'function' ? t : null;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'thread-section-head thread-section-head--system';
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  btn.setAttribute('data-section', 'system');

  const chevron = document.createElement('span');
  chevron.className = 'thread-section-head__chevron';
  chevron.setAttribute('aria-hidden', 'true');

  const label = document.createElement('span');
  label.className = 'thread-section-head__label';
  label.setAttribute('data-i18n', 'threads.section.system');
  label.textContent = tr ? tr('threads.section.system') : 'System notices';

  const countEl = document.createElement('span');
  countEl.className = 'thread-section-head__count';
  countEl.textContent = String(count);

  btn.append(chevron, label, countEl);

  if (fresh > 0) {
    const freshEl = document.createElement('span');
    freshEl.className = 'thread-section-head__new';
    freshEl.textContent = tr ? tr('threads.section.system_new', { n: fresh }) : `${fresh} new`;
    btn.append(freshEl);
  }

  btn.addEventListener('click', () => {
    const next = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (typeof onToggle === 'function') onToggle(next);
  });
  return btn;
}
