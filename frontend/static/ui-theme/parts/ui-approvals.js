/* GENERATED part ui-approvals.js: ThemeForge 2.6.2, drop-in bundle (ui-theme/).
   https://github.com/LaserLloyd/ThemeForge . Do not edit this copy: update the whole
   folder (python ui-theme/update.py) and keep app styles in the app.
   body sha256: 910a423a531d0311 */
/* ui-approvals.js: what an agent wants to do, for a person to allow or not (optional part of ThemeForge; needs ui-components.js
   and ui-approvals.css; a change of a file is drawn by ui-diff.js when that is there). Directions: docs/parts/approvals.md

     const asks = UIComponents.approvals(host, { onAnswer: (request, answer) => post(request.id, answer) });
     asks.add({ id: 'r1', tool: 'shell', title: 'Run the tests', command: 'npm test' });

   Everything a request holds is shown as text. */
(function (global) {
  'use strict';
  const UI = global.UIComponents;
  if (!UI || !UI.node) { global.console.error('ui-approvals.js needs ui-components.js of the same release before it'); return; }
  if (UI.approvals) return;
  const doc = global.document;
  const { node, t } = UI;
  const boxes = new WeakMap();
  let count = 0;
  const DONE = { allowed: ['check', 'approvalDidAllow'], denied: ['x', 'approvalDidDeny'], expired: ['clock', 'approvalDidExpire'] };

  /* approvals(host, { items, scopes, all, label, onAnswer, onExpire }) */
  function approvals(host, options = {}) {
    if (boxes.has(host)) return boxes.get(host);
    const o = Object.assign({ scopes: ['once', 'always'], all: true }, options), cards = new Map(), own = 'ui-approval-' + (++count) + '-';
    const bar = node('div', { class: 'ui-approvals__bar' }), list = node('div', { class: 'ui-approvals__list' }), root = node('section', { class: 'ui-approvals' }, bar, list);
    let clock = 0;
    const waiting = () => [...cards.values()].filter((c) => c.r.state === 'waiting');

    const mine = () => waiting().filter((c) => c.r.answer !== false);          // those this person can answer

    // The app's own word for how long an answer holds stands beside it, and nothing here says more than that word.
    const ownWord = (r) => (r.scopes || o.scopes).some((x) => typeof x === 'object' && x.id === r.scope && x.label);
    /* ---- What is asked ---- */
    const nameOf = (r) => r.title || r.tool || '';
    /* What came of it, as a sentence. A title that was a question ("Allow Bash?") is none any more: then the tool stands for it, and `line`
       is the first line of what it was about. */
    function told(r) {
      const asked = /[?\uff1f\u061f]\s*$/.test(r.title || ''), name = (asked && r.tool) || nameOf(r), about = r.command || r.target || (typeof r.args === 'string' ? r.args : '');
      const title = r.titleDone || t(r.state === 'allowed' && r.scope === 'always' && !ownWord(r) ? 'approvalDidAlways' : (DONE[r.state] || DONE.expired)[1], host, { name });
      return { title, tool: r.tool && r.tool !== name && !asked, line: asked && !r.titleDone ? String(about).trim().split('\n')[0] : '' };
    }
    const plain = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));
    // Long ones scroll, and are then a stop for Tab.
    const code = (text, label, cls) => node('pre', { class: 'ui-approval__code' + (cls ? ' ' + cls : ''), tabindex: '0', role: 'group', 'aria-label': label, dir: 'ltr', text });

    function facts(args) {
      if (typeof args !== 'object' || Array.isArray(args)) return code(plain(args), t('approvalArgs', host));
      return node('dl', { class: 'ui-approval__facts' }, Object.entries(args).map(([k, v]) => { const s = String(plain(v)); return node('div', null, node('dt', { text: k }), node('dd', null, s.includes('\n') || s.length > 160 ? code(s, k) : node('code', { dir: 'auto', text: s }))); }));
    }
    function body(c) {
      const r = c.r, parts = [];
      if (r.target) parts.push(node('p', { class: 'ui-approval__target' }, UI.icon(r.targetIcon || 'arrow-right'), node('code', { dir: 'auto', text: r.target })));
      if (r.command) parts.push(code(r.command, t('approvalCommand', host), 'ui-approval__command'));
      if (r.args !== undefined && r.args !== null && r.args !== '') parts.push(facts(r.args));
      if (r.diff) {
        const at = node('div', { class: 'ui-approval__diff' }), d = typeof r.diff === 'string' ? { patch: r.diff } : r.diff;
        if (UI.diff) { if (c.diff) c.diff.destroy(); c.diff = UI.diff(at, Object.assign({ height: 320 }, d)); } else at.append(code(d.patch || d.after || '', t('approvalChange', host)));
        parts.push(at);
      }
      return parts;
    }

    // "2 minutes" while there is time, seconds towards the end.
    const left = (r) => { const ms = new Date(r.expires).getTime() - Date.now(); return ms > 0 ? t('approvalLeft', host, { time: UI.duration(ms > 90000 ? Math.ceil(ms / 60000) * 60000 : Math.ceil(ms / 1000) * 1000) }) : ''; };

    function paint(c) {
      const r = c.r, open = r.state === 'waiting', title = node('strong', { class: 'ui-approval__title', id: c.el.id + '-t', dir: 'auto', text: nameOf(r) });
      const tool = r.title && r.tool ? node('code', { class: 'ui-approval__tool', text: r.tool }) : null;
      c.el.dataset.uiState = r.state; c.el.toggleAttribute('data-ui-danger', !!r.danger);
      // What it is about is drawn once: a change that is scrolled or opened stays so while the card is painted again.
      const key = JSON.stringify([r.target, r.command, r.args, r.diff]); if (c.key !== key) { c.key = key; c.body = node('div', { class: 'ui-approval__body' }, body(c)); }
      if (!open) {
        const icon = (DONE[r.state] || DONE.expired)[0], scope = r.state === 'allowed' && r.scope && (!WORDS[r.scope] || ownWord(r)) ? scopeOf(r, r.scope).label : '', now = told(r); title.textContent = now.title;
        const when = r.time ? node('time', { datetime: new Date(r.time).toISOString(), text: UI.timeAgo(r.time), 'data-ui-ago': true }) : null;
        const was = c.el.querySelector('details'), inner = node('details', { class: 'ui-approval__past', open: !!was && was.open },
          node('summary', null, node('span', { class: 'ui-approval__mark' }, UI.icon(icon)), title, now.tool && tool, now.line && node('code', { class: 'ui-approval__about', dir: 'ltr', text: now.line }), node('span', { class: 'ui-approval__state' }, [scope, r.by && node('bdi', { text: r.by }), when].filter(Boolean).flatMap((x, i) => (i ? [' \u00b7 ', x] : [x])))), r.why && node('p', { class: 'ui-approval__why', dir: 'auto', text: r.why }), c.body);
        c.el.replaceChildren(...[inner, r.reason && node('p', { class: 'ui-approval__reason', dir: 'auto', text: r.reason })].filter(Boolean));
        UI.init(c.el); return;
      }
      const from = r.agent ? node('span', { class: 'ui-approval__who' }, r.agent.image && node('img', { class: 'ui-avatar ui-avatar--sm', src: r.agent.image, alt: '' }), t('approvalAsks', host, { name: r.agent.name || r.agent })) : r.answer === false ? null : node('span', { class: 'ui-approval__who', text: t('approvalNeeds', host) });
      c.time = r.expires ? node('span', { class: 'ui-approval__left', role: 'timer', text: left(r) }) : null;
      const typed = c.el.querySelector('.ui-approval__field'), text = typed ? typed.value : '', act = doc.activeElement && c.el.contains(doc.activeElement) ? doc.activeElement.dataset.act : null, within = c.el.contains(doc.activeElement) && doc.activeElement !== c.el;
      const top = [node('div', { class: 'ui-approval__head' }, node('span', { class: 'ui-approval__mark' }, UI.icon(r.icon || (r.danger ? 'triangle-alert' : 'shield'))), node('div', { class: 'ui-approval__names' }, from, node('span', { class: 'ui-approval__line' }, title, tool)), c.time),
        r.why && node('p', { class: 'ui-approval__why', dir: 'auto', text: r.why })].filter(Boolean);
      const end = [r.note && node('p', { class: 'ui-approval__note', dir: 'auto', text: r.note }), r.answer === false ? null : c.asking ? why(c, text) : buttons(c), c.error && node('p', { class: 'ui-error', role: 'alert' }, t('approvalFailed', host), c.error.why && [' ', node('bdi', { text: c.error.why })])].filter(Boolean);
      // The body is left where it is when it is there already.
      if (c.body.parentNode === c.el) { [...c.el.childNodes].forEach((n) => { if (n !== c.body) n.remove(); }); c.body.before(...top); c.body.after(...end); } else c.el.replaceChildren(...top, c.body, ...end);
      if (act) { const b = c.el.querySelector(`[data-act="${act}"]`); if (b && !b.disabled) b.focus({ preventScroll: true }); else if (within) c.el.focus({ preventScroll: true }); }
    }

    function tick() {
      global.clearTimeout(clock); let soon = Infinity;
      waiting().forEach((c) => {
        if (!c.r.expires || c.busy) return;
        const ms = new Date(c.r.expires).getTime() - Date.now();
        if (ms <= 0) { global.setTimeout(() => { if (c.r.state === 'waiting') { put({ id: c.id, state: 'expired' }); if (o.onExpire) o.onExpire(Object.assign({}, c.r)); } }, 0); return; }
        if (c.time) c.time.textContent = left(c.r); soon = Math.min(soon, ms > 100000 ? 10000 : 1000);
      });
      if (soon < Infinity) clock = global.setTimeout(tick, soon);
    }
    function drawBar() {
      const n = mine().length; bar.hidden = n < 2; if (n < 2) { bar.replaceChildren(); return; }
      bar.replaceChildren(node('strong', { text: t('approvalWaiting', host, { count: n }) }), ...(o.all ? [node('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: t('approvalAllowAll', host), on: { click: () => every(true) } }), node('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: t('approvalDenyAll', host), on: { click: () => every(false) } })] : []));
    }
    /* ---- The answer ---- */
    const WORDS = { once: 'approvalOnce', always: 'approvalAlways' };
    const scopeOf = (r, id) => { const s = (r.scopes || o.scopes).map((x) => (typeof x === 'string' ? { id: x } : x)).find((x) => x.id === id) || { id }; return Object.assign({ label: WORDS[s.id] ? t(WORDS[s.id], host) : s.id }, s); };

    function buttons(c) {
      const scopes = (c.r.scopes || o.scopes).map((s) => scopeOf(c.r, typeof s === 'string' ? s : s.id));
      const b = (act, text, run, cls, keys, hint) => node('button', { class: 'ui-btn' + (cls ? ' ' + cls : ''), type: 'button', 'data-act': act, disabled: !!c.busy && c.busy !== act, 'aria-busy': c.busy === act ? 'true' : null, 'aria-keyshortcuts': keys, title: hint, text, on: { click: () => { if (!c.busy) run(); } } });
      return node('div', { class: 'ui-approval__acts' }, scopes.map((s, i) => b('allow-' + s.id, s.label, () => say(c, { allow: true, scope: s.id }, 'allow-' + s.id), i ? '' : 'ui-btn--primary', i === 0 ? 'y' : s.id === 'always' ? 'a' : null, s.hint)),
        node('span', { class: 'ui-approval__no' }, b('deny', t('approvalNo', host), () => say(c, { allow: false }, 'deny'), '', 'n'), b('why', t('approvalNoWhy', host), () => { c.asking = true; c.error = ''; paint(c); c.el.querySelector('textarea').focus(); }, 'ui-btn--ghost')));
    }
    function why(c, text) {
      const f = node('textarea', { class: 'ui-textarea ui-textarea--auto ui-approval__field', rows: '2', dir: 'auto', 'aria-label': t('approvalReason', host), placeholder: t('approvalReason', host), 'data-act': 'reason', disabled: !!c.busy }); f.value = text;
      const back = () => { c.asking = false; paint(c); c.el.querySelector('[data-act="why"]').focus(); }, go = () => { if (!c.busy) say(c, Object.assign({ allow: false }, f.value.trim() && { reason: f.value.trim() }), 'send'); };
      f.addEventListener('keydown', (e) => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); back(); } else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } });
      return node('div', { class: 'ui-approval__reply' }, f, node('div', { class: 'ui-approval__acts' }, node('button', { class: 'ui-btn ui-btn--primary', type: 'button', 'data-act': 'send', 'aria-busy': c.busy ? 'true' : null, text: t('approvalNo', host), on: { click: go } }), node('button', { class: 'ui-btn ui-btn--ghost', type: 'button', disabled: !!c.busy, text: t('back', host), on: { click: back } })));
    }

    // It counts once onAnswer is through with it; what the promise gives may say more, such as { by }.
    async function say(c, answer, act) {
      if (c.r.state !== 'waiting' || c.busy) return;
      c.busy = act; c.error = ''; paint(c);
      let more; try { more = o.onAnswer ? await o.onAnswer(Object.assign({}, c.r), answer) : null; } catch (e) {
        c.busy = ''; if (c.r.state !== 'waiting' || !cards.has(c.id)) return;
        global.console.error('UIComponents.approvals: onAnswer failed', e); c.error = { why: typeof e === 'string' ? e : (e && e.message) || '' }; paint(c); tick(); const b = c.el.querySelector(`[data-act="${act}"]`); if (b && (doc.activeElement === doc.body || doc.activeElement === c.el)) b.focus({ preventScroll: true }); return;
      }
      c.busy = ''; if (c.r.state !== 'waiting' || !cards.has(c.id)) return;             // answered somewhere else meanwhile
      put(Object.assign({ id: c.id, state: answer.allow ? 'allowed' : 'denied', time: Date.now() }, answer.scope && { scope: answer.scope }, answer.reason && { reason: answer.reason }, more && typeof more === 'object' ? more : null, { id: c.id }));
      UI.announce(told(c.r).title, root);
    }
    const every = (allow) => { const all = mine().filter((c) => !c.busy); all.forEach((c) => { const first = (c.r.scopes || o.scopes)[0]; say(c, allow ? { allow, scope: typeof first === 'string' ? first : first.id } : { allow }, allow ? 'allow-' + (typeof first === 'string' ? first : first.id) : 'deny'); }); };
    // To the next one that waits, else to the card that was answered.
    function onward(c) { const all = [...cards.values()], i = all.indexOf(c), next = all.slice(i + 1).concat(all.slice(0, i)).find((x) => x.r.state === 'waiting' && x.r.answer !== false); (next || c).el.focus({ preventScroll: !next }); }

    list.addEventListener('keydown', (e) => {
      const el = e.target.closest('.ui-approval'), c = el && [...cards.values()].find((x) => x.el === el);
      if (!c || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, textarea, select, .ui-diff')) return;
      const act = c.r.state === 'waiting' && !c.asking && [...el.querySelectorAll('[aria-keyshortcuts]')].find((b) => b.getAttribute('aria-keyshortcuts') === e.key.toLowerCase());
      if (act) { e.preventDefault(); act.click(); return; }
      const all = [...cards.values()].map((x) => x.el), to = e.target === el && all[all.indexOf(el) + ({ ArrowDown: 1, ArrowUp: -1 }[e.key] || NaN)]; if (to) { e.preventDefault(); to.focus(); }
    });

    function put(request) {
      const id = String(request.id), had = cards.get(id), r = Object.assign({ state: 'waiting' }, had && had.r, request, { id });
      const c = had || { el: node('article', { class: 'ui-approval', tabindex: '-1', id: own + id, 'aria-labelledby': own + id + '-t' }), id };
      const fresh = !had, was = had && had.r.state; c.r = r; if (fresh) { cards.set(id, c); list.append(c.el); }
      if (r.state !== 'waiting') { c.asking = false; c.busy = ''; c.error = ''; }
      const held = c.el.contains(doc.activeElement);
      paint(c); drawBar(); tick();
      if (held && was === 'waiting' && r.state !== 'waiting') onward(c);
      return fresh;
    }
    const me = {
      node: root,
      get items() { return [...cards.values()].map((c) => Object.assign({}, c.r)); },
      set items(next) { const ids = next.map((r) => String(r.id)); cards.forEach((c, id) => { if (!ids.includes(id)) me.remove(id); }); next.forEach(put); list.append(...ids.map((id) => cards.get(id).el).filter((n, i) => list.children[i] !== n)); },
      get waiting() { return mine().length; },
      add(request) { if (put(request) && cards.get(String(request.id)).r.state === 'waiting' && request.answer !== false) UI.announce(t('approvalNew', host, { name: nameOf(request) }), root); },
      update(id, more) { if (cards.has(String(id))) put(Object.assign({}, more, { id })); },
      remove(id) { const c = cards.get(String(id)); if (!c) return; if (c.diff) c.diff.destroy(); c.el.remove(); cards.delete(c.id); drawBar(); tick(); },
      focus(id) { const c = id === undefined ? mine()[0] : cards.get(String(id)); if (c) c.el.focus(); },
      destroy() { global.clearTimeout(clock); doc.removeEventListener('ui-strings', words); cards.forEach((c) => { if (c.diff) c.diff.destroy(); }); root.remove(); boxes.delete(host); }
    };
    const words = () => { root.setAttribute('aria-label', o.label || t('approvalsLabel', host)); cards.forEach(paint); drawBar(); };
    doc.addEventListener('ui-strings', words);
    host.append(root); boxes.set(host, me);
    words(); (o.items || []).forEach(put);
    return me;
  }

  UI.approvals = approvals;
  UI.approvals.of = (host) => boxes.get(host) || null;
  UI.part('approvals', /*@version*/'2.6.2', true);
})(window);
