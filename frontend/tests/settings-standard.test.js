// The Settings UI standard (UI-STANDARD.md): the builders in js/settings-ui.js,
// the looks in settings.css, and the rules every Settings pane and module follows.
//
// The module lint at the bottom runs ONE SUBTEST PER MODULE on purpose. Each
// package of the Settings rework converts its own modules to the builders, so
// until integration the subtests of modules other packages have not converted
// yet are EXPECTED TO FAIL: each package makes its own modules pass; all pass
// at integration. Everything else in this file must pass at all times.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { domSkip } from './_require-dom.js';
import { blankNonCode } from './_source-scan.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, '..', 'static');
const read = (p) => readFileSync(join(STATIC, p), 'utf8');
const HTML = read('index.html');
const CSS = read('settings.css');

const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };

let ui = null;
async function builders() {
  if (ui) return ui;
  const { JSDOM } = jsdom;
  const win = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:8765/' }).window;
  for (const k of ['window', 'document', 'Node', 'HTMLElement', 'Event']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? win : win[k], configurable: true, writable: true });
  }
  ui = await import('../static/js/settings-ui.js');
  return ui;
}

// ---- Builders --------------------------------------------------------------------------

test('settings-ui.js exports exactly the standard builders and stays small', () => {
  const src = read('js/settings-ui.js');
  const names = [...src.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(names, ['actions', 'band', 'button', 'card', 'check', 'checks', 'choices', 'empty', 'more', 'pill', 'result', 'row', 'section', 'toggle'].sort());
  assert.ok(Buffer.byteLength(src) <= 5120, `settings-ui.js is ${Buffer.byteLength(src)} bytes (budget 5120)`);
  assert.doesNotMatch(src, /from '\.\/i18n\.js/, 'callers pass translated text');
  const imports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(imports.map((p) => p.replace(/\?v=\d+$/, '')), ['./util.js']);
});

test('section(): a titled dev-group labelled by its h3', { skip: dom.skip }, async () => {
  const { section, card } = await builders();
  const s = section({ id: 'demo', anchor: 'demo-anchor', title: 'Demo', hint: 'One line.' }, card());
  assert.equal(s.tagName, 'SECTION');
  assert.ok(s.classList.contains('dev-group'));
  assert.equal(s.dataset.anchor, 'demo-anchor');
  assert.equal(s.getAttribute('aria-labelledby'), 'demo-h');
  assert.equal(s.querySelector('h3.dev-group-title').id, 'demo-h');
  assert.equal(s.querySelector('p.dev-group-hint').textContent, 'One line.');
  assert.ok(s.lastElementChild.classList.contains('ui-settings'));
  assert.equal(section({ title: 'No hint' }).querySelector('.dev-group-hint'), null);
});

test('row(): label for/id and aria-describedby tie the control; a checkbox row is a toggle', { skip: dom.skip }, async () => {
  const { row, toggle, pill } = await builders();
  const sel = document.createElement('select');
  const r = row({ id: 'demo-size', label: 'Size', hint: 'How big.', control: sel, badges: pill('warn', 'Needs a restart') });
  assert.ok(r.classList.contains('ui-setting'));
  const label = r.querySelector('.ui-setting__label > label');
  assert.equal(label.getAttribute('for'), 'demo-size');
  assert.equal(sel.id, 'demo-size');
  assert.equal(sel.getAttribute('aria-describedby'), 'demo-size-desc');
  assert.equal(r.querySelector('p.ui-setting__desc').id, 'demo-size-desc');
  assert.equal(r.querySelector('.ui-setting__control').firstElementChild, sel);
  assert.ok(r.querySelector('.ui-setting__label > .ui-badge'));
  assert.equal(r.dataset.kind, undefined);
  const sw = toggle({ id: 'demo-on', checked: true });
  const t = row({ label: 'On', control: sw });
  assert.equal(t.dataset.kind, 'toggle');
  assert.equal(t.querySelector('label').getAttribute('for'), 'demo-on');
  assert.equal(t.querySelector('.ui-setting__desc'), null);
});

test('toggle(): input[type=checkbox][role=switch], state and change callback', { skip: dom.skip }, async () => {
  const { toggle } = await builders();
  const seen = [];
  const sw = toggle({ id: 'x', checked: false, disabled: false, onChange: (v) => seen.push(v) });
  assert.equal(sw.type, 'checkbox');
  assert.equal(sw.getAttribute('role'), 'switch');
  assert.equal(sw.disabled, false);
  assert.equal(sw.hasAttribute('aria-label'), false, 'inside a row the row label names it');
  document.body.append(sw);
  sw.click();
  assert.deepEqual(seen, [true]);
  assert.equal(toggle({ label: 'Pictures', disabled: true }).getAttribute('aria-label'), 'Pictures');
  assert.equal(toggle({ disabled: true }).disabled, true);
});

test('check() and checks(): the label wraps the box; .input works', { skip: dom.skip }, async () => {
  const { check, checks } = await builders();
  const seen = [];
  const c = check({ id: 'c1', label: 'Admin', hint: 'May use it.', checked: true, value: 'admin', name: 'who', onChange: (v) => seen.push(v) });
  assert.equal(c.tagName, 'LABEL');
  assert.ok(c.classList.contains('ui-check'));
  assert.equal(c.input, c.querySelector('input'));
  assert.ok(c.input.classList.contains('ui-checkbox'));
  assert.equal(c.input.type, 'checkbox');
  assert.equal(c.input.hasAttribute('role'), false);
  assert.equal(c.input.checked, true);
  assert.equal(c.input.value, 'admin');
  assert.equal(c.querySelector('small.ui-check__hint').textContent, 'May use it.');
  document.body.append(c);
  c.input.click();
  assert.deepEqual(seen, [false]);
  const list = checks([c, { label: 'User', value: 'user' }], { inline: true, legend: 'Who' });
  assert.ok(list.classList.contains('set-checks') && list.classList.contains('set-checks--inline'));
  assert.equal(list.getAttribute('role'), 'group');
  assert.equal(list.getAttribute('aria-label'), 'Who');
  assert.equal(list.querySelectorAll('label.ui-check > input.ui-checkbox').length, 2);
  assert.equal(checks([]).classList.contains('set-checks--inline'), false);
});

test('choices(): a radiogroup of ui-radio options sharing one name', { skip: dom.skip }, async () => {
  const { choices } = await builders();
  const seen = [];
  const g = choices({ name: 'mode', legend: 'Mode', value: 'b', onChange: (v) => seen.push(v), options: [
    { value: 'a', label: 'A', hint: 'First' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C', disabled: true }] });
  assert.ok(g.classList.contains('set-choices'));
  assert.equal(g.getAttribute('role'), 'radiogroup');
  assert.equal(g.getAttribute('aria-label'), 'Mode');
  const radios = [...g.querySelectorAll('label.ui-check > input.ui-radio[type="radio"]')];
  assert.equal(radios.length, 3);
  assert.deepEqual([...new Set(radios.map((r) => r.name))], ['mode']);
  assert.deepEqual(radios.map((r) => r.checked), [false, true, false]);
  assert.equal(radios[2].disabled, true);
  document.body.append(g);
  radios[0].click();
  assert.deepEqual(seen, ['a']);
});

test('more(): one class per kind, a summary and a body', { skip: dom.skip }, async () => {
  const { more } = await builders();
  const expect = { sub: 'settings-sub', adv: 'settings-adv', notes: 'settings-notices', more: 'set-more' };
  for (const [kind, cls] of Object.entries(expect)) {
    const d = more({ kind, title: 'T', hint: kind === 'sub' ? 'Hint' : undefined, id: `m-${kind}`, anchor: kind });
    assert.equal(d.tagName, 'DETAILS');
    assert.equal(d.className, cls, kind);
    assert.equal(d.id, `m-${kind}`);
    assert.equal(d.dataset.anchor, kind);
    assert.equal(d.querySelector('summary > span').textContent, 'T');
    assert.equal(d.body.parentElement, d);
    assert.equal(d.body.classList.contains('settings-sub-body'), kind === 'sub');
    assert.equal(!!d.querySelector('summary > .settings-sub-hint'), kind === 'sub');
  }
  assert.equal(more({ title: 'x' }).className, 'set-more');
  assert.equal(more({ kind: 'adv', title: 'x', open: true }).open, true);
});

test('pill(), button(), actions(), result(), empty(), band()', { skip: dom.skip }, async () => {
  const { pill, button, actions, result, empty, band } = await builders();
  const variants = { ok: 'ui-badge--success', warn: 'ui-badge--warning', bad: 'ui-badge--danger', idle: 'ui-badge--idle', info: 'ui-badge--info' };
  for (const [st, cls] of Object.entries(variants)) {
    const p = pill(st, 'Word');
    assert.ok(p.classList.contains('ui-badge') && p.classList.contains(cls), st);
    assert.equal(p.dataset.state, st);
    assert.equal(p.textContent, 'Word');
  }
  assert.equal(pill('other', 'x').className, 'ui-badge');
  let clicks = 0;
  const b = button({ id: 'b1', text: 'Save key', kind: 'primary', onClick: () => clicks++ });
  assert.equal(b.type, 'button');
  assert.equal(b.className, 'btn-primary');
  b.click();
  assert.equal(clicks, 1);
  assert.equal(button({ text: 'Test' }).className, 'btn-secondary');
  assert.equal(button({ text: 'Delete', kind: 'danger' }).className, 'btn-secondary danger');
  assert.equal(button({ text: 'x', disabled: true }).disabled, true);
  const row = actions(b, null, button({ text: 'Test' }));
  assert.equal(row.className, 'set-actions');
  assert.equal(row.children.length, 2);
  const r = result();
  assert.equal(r.getAttribute('role'), 'status');
  assert.equal(r.getAttribute('aria-live'), 'polite');
  r.say('Works', true);
  assert.equal(r.dataset.state, 'ok');
  assert.equal(r.textContent, 'Works');
  r.say('Refused', false);
  assert.equal(r.dataset.state, 'bad');
  r.say('Testing');
  assert.equal(r.hasAttribute('data-state'), false);
  r.say('x', true);
  r.clear();
  assert.equal(r.textContent, '');
  assert.equal(r.hasAttribute('data-state'), false);
  const e = empty({ title: 'No services yet', text: 'Add one to start.', action: button({ text: 'Add a service' }) });
  assert.ok(e.classList.contains('ui-empty'));
  assert.ok(e.querySelector('.ui-empty__title') && e.querySelector('.ui-empty__desc') && e.querySelector('.ui-empty__actions > button'));
  const bd = band({ state: 'warn', text: 'Needs a restart.' });
  assert.ok(bd.classList.contains('set-band'));
  assert.equal(bd.dataset.state, 'warn');
  assert.equal(bd.getAttribute('role'), 'status');
  assert.equal(bd.textContent, 'Needs a restart.');
});

// ---- settings.css --------------------------------------------------------------------------

const CSS_CODE = CSS.replace(/\/\*[\s\S]*?\*\//g, '');

test('settings.css: no colour literal', () => {
  for (const m of CSS_CODE.matchAll(/#([0-9a-fA-F]{3,8})\b/g)) {
    // A hex run is only allowed as part of a selector (an id like #botmanager is not hex).
    const before = CSS_CODE.slice(0, m.index);
    assert.ok(before.lastIndexOf('{') <= before.lastIndexOf('}'), `hex literal #${m[1]} inside a declaration`);
  }
  assert.doesNotMatch(CSS_CODE, /\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/, 'functional colour');
  const NAMED = /\b(white|black|red|green|blue|gray|grey|silver|orange|yellow|purple|pink|brown|navy|teal|maroon|olive|lime|aqua|fuchsia|gold|cyan|magenta)\b/;
  for (const m of CSS_CODE.matchAll(/([a-z-]+)\s*:\s*([^;{}]+)[;}]/g)) {
    if (/^(content)$/.test(m[1])) continue;
    assert.doesNotMatch(m[2], NAMED, `${m[1]}: ${m[2].trim()}`);
  }
});

test('settings.css: font sizes only from --fs-* tokens', () => {
  const sizes = [...CSS_CODE.matchAll(/font-size\s*:\s*([^;}]+)/g)].map((m) => m[1].trim());
  assert.ok(sizes.length > 10);
  for (const v of sizes) assert.match(v, /^(var\(--fs-[a-z0-9]+\)|inherit|1em)$/, v);
  assert.doesNotMatch(CSS_CODE, /(^|[;{\s])font\s*:/, 'no font shorthand (it would carry a size)');
});

// Split a selector list on its top-level commas (not the ones inside :is() / :not()).
function splitTop(sel) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of sel) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

test('settings.css: defines every class the standard names', () => {
  for (const c of ['set-intro', 'set-band', 'set-card-title', 'set-more', 'set-checks', 'set-choices', 'set-actions',
    'set-result', 'set-link', 'set-matrix', 'set-mark', 'set-matrix-legend', 'settings-sub', 'settings-adv', 'settings-notices']) {
    assert.match(CSS_CODE, new RegExp(`\\.${c}(?![\\w-])`), c);
  }
  // looks by meaning: the switch is keyed on role=switch, the box on every other checkbox
  assert.match(CSS_CODE, /input\[type="checkbox"\]\[role="switch"\]/);
  assert.match(CSS_CODE, /input\[type="checkbox"\]:not\(\[role="switch"\]/);
  // every rule is scoped to the Settings window
  const selectors = [...CSS_CODE.replace(/@[^{]+\{/g, '').matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => m[1].trim()).filter(Boolean);
  for (const sel of selectors) {
    for (const part of splitTop(sel)) assert.match(part, /#botmanager/, `unscoped selector: ${part}`);
  }
});

// ---- index.html panes ------------------------------------------------------------------------

function panes() {
  const out = [];
  for (const m of HTML.matchAll(/<section class="settings-pane[^"]*" id="(spane-[a-z]+)"[^>]*>/g)) {
    const start = m.index + m[0].length;
    // Panes sit at one indentation level; the pane's own closing tag is the first at that level.
    const end = HTML.indexOf('\n      </section>', start);
    const body = (HTML.startsWith('</section>', start) ? '' : HTML.slice(start, end)).replace(/<!--[\s\S]*?-->/g, '');
    out.push({ id: m[1], body });
  }
  return out;
}

test('index.html: every details in a pane carries one of the four classes', () => {
  const list = panes();
  assert.ok(list.length >= 9, `found ${list.length} panes`);
  for (const { id, body } of list) {
    for (const d of body.matchAll(/<details\b([^>]*)>/g)) {
      assert.match(d[1], /class="[^"]*\b(settings-sub|settings-adv|settings-notices|set-more)\b/, `${id}: <details${d[1]}>`);
    }
  }
});

test('index.html: no h2/h4/h5 in a pane without set-card-title', () => {
  for (const { id, body } of panes()) {
    for (const h of body.matchAll(/<h([245])\b([^>]*)>/g)) assert.match(h[2], /\bset-card-title\b/, `${id}: <h${h[1]}${h[2]}>`);
  }
});

test('index.html: every pane with static content starts with p.set-intro', () => {
  for (const { id, body } of panes()) {
    const first = body.trim().match(/^<([a-z0-9]+)\b([^>]*)>/);
    if (!first) continue;   // People and Tools are filled by their modules
    assert.equal(first[1], 'p', `${id} starts with <${first[1]}>`);
    assert.match(first[2], /class="set-intro"/, id);
    assert.match(first[2], /data-i18n="settings\.[a-z_]+"/, `${id}: the intro is translated`);
  }
});

test('index.html: settings.css is linked after profiles.css and before ui-theme.css', () => {
  const at = (href) => HTML.indexOf(href);
  const s = at('href="/static/settings.css?v=');
  assert.ok(s > 0);
  assert.ok(at('href="/static/profiles.css?v=') < s);
  assert.ok(s < at('href="/static/ui-theme/ui-theme.css"'));
});

test('index.html: the AI & Connections hosts of the standard', () => {
  const pane = panes().find((p) => p.id === 'spane-connections').body;
  const order = ['class="set-intro"', 'id="cxn-setup"', 'id="cxn-setup-host"', 'id="llm-quick-host"', 'id="cxn-discover"', 'id="cxn-host"',
    'data-schema="connections#list"', 'id="llm-deepseek-host"', 'id="llm-image-host"', 'data-schema="connections#images"', 'id="cxn-search"',
    'id="cxn-search-host"', 'data-schema="connections#search"', 'id="cxn-perms"', 'id="cxn-spending"', 'id="cxn-agents"', 'id="cxn-custom-key"',
    'data-adv="connections"', 'class="settings-notices"'];
  let last = -1;
  for (const key of order) {
    const i = pane.indexOf(key);
    assert.ok(i > last, `${key} in order`);
    last = i;
  }
  assert.match(pane, /<section class="dev-group" id="cxn-setup" data-anchor="setup"/);
  assert.match(pane, /<section class="dev-group" id="cxn-search" data-anchor="search"/);
  assert.match(pane, /id="llm-quick-host"[^>]*data-anchor="quick-setup"/);
  assert.doesNotMatch(HTML, /id="cxn-routing"|id="cxn-routing-host"/);
  const chars = panes().find((p) => p.id === 'spane-characters').body;
  assert.match(chars, /<details class="settings-sub" id="chars-pack" data-anchor="reaction-cards" hidden>/);
  assert.ok(chars.indexOf('id="chars-pools"') < chars.indexOf('id="chars-pack"'));
  assert.match(chars, /id="chars-pack-host"/);
});

test('index.html: Help leads with Tailscale, then the other ways', () => {
  const help = panes().find((p) => p.id === 'spane-help').body;
  const a = help.indexOf('data-i18n="help.anywhere_recommended"');
  const b = help.indexOf('tailscale serve --bg 8765');
  const c = help.indexOf('data-i18n="help.anywhere_other"');
  const d = help.indexOf('id="help-more"');
  assert.ok(a > 0 && a < b && b < c && c < d);
  assert.match(help, /https:\/\/computer-name\.example\.ts\.net/);
  assert.match(help, /<a class="set-link help-more" id="help-more"/);
});

// ---- Settings modules build through the builders -------------------------------------------------
// EXPECTED TO FAIL for modules whose package has not converted them yet (see the top of this file).

const MODULES = ['connections.js', 'cxn-overview.js', 'integrations.js', 'llm.js', 'machine-access.js', 'people.js',
  'people-perms.js', 'plugins.js', 'tools.js', 'links.js', 'agents.js', 'characters-page.js', 'bot-kits.js',
  'reactions.js', 'give-to.js', 'account-reset.js', 'backup.js', 'oidc-settings.js', 'storage-card.js', 'push.js',
  'privacy.js', 'nim.js', 'pins.js', 'voice-absent.js', 'settings_schema.js'];

const HAND_ROLLED = [
  [/\btype\s*:\s*['"](checkbox|radio)['"]/, 'type: \'checkbox\'/\'radio\' literal'],
  [/\.type\s*=\s*['"](checkbox|radio)['"]/, '.type = \'checkbox\'/\'radio\''],
  [/setAttribute\(\s*['"]type['"]\s*,\s*['"](checkbox|radio)['"]/, 'setAttribute(\'type\', \'checkbox\')'],
  [/\bel\(\s*['"]details['"]/, 'el(\'details\''],
  [/createElement\(\s*['"]details['"]/, 'createElement(\'details\')'],
];

test('Settings modules build checkboxes, radios and drop-downs only through settings-ui.js', async (t) => {
  for (const mod of MODULES) {
    await t.test(mod, () => {
      let src;
      try { src = read(`js/${mod}`); } catch { return; }   // a module that no longer exists passes
      const code = blankNonCode(src, { keepStrings: true });
      const hits = [];
      for (const [re, what] of HAND_ROLLED) {
        for (const m of code.matchAll(new RegExp(re.source, 'g'))) {
          hits.push(`${what} at line ${code.slice(0, m.index).split('\n').length}`);
        }
      }
      assert.deepEqual(hits, [], `${mod}: use the builders (check, toggle, choices, more)`);
    });
  }
});
