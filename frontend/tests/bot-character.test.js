// A bot's talking character (js/bot-character.js): which one it has, loading the ThemeForge parts,
// the Details row, the maker page, the service job, the words and the wiring into Settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { domSkip } from './_require-dom.js';
import { loadMarkdown as kitInto } from './helpers/kit.js';
import { startupGraph } from '../scripts/startup-graph.mjs';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (rel) => readFileSync(join(STATIC, rel), 'utf8');
const LOCALES = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt', 'zh'];
const EN = JSON.parse(read('locales/en.json'));

const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* DOM tests skip */ }
const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed') };

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 10) => { for (let i = 0; i < n; i += 1) await tick(); };

const mem = new Map();
globalThis.localStorage ??= {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k),
};
const C = await import('../static/js/bot-character.js?v=3');

const ownRig = { kind: 'saved', source: 'own', url: '/api/bots/robin/rig?v=1-2' };
const PNG = 'data:image/png;base64,AAAA';
const bot = (rig) => ({ id: 'robin', name: 'Robin', avatar: '/api/bots/robin/avatar?v=1', rig });

/** A stand-in for the loaded kit: records what was asked of it. */
function fakeKit({ check = (r) => ({ rig: { ...r, checked: true } }), rigs = { owl: { n: 'owl' }, frog: { n: 'frog' } } } = {}) {
  const asked = [];
  const stages = [];
  const ui = {
    stage: Object.assign((host, o) => {
      const s = { host, o, gone: false, destroy() { s.gone = true; } };
      stages.push(s);
      return s;
    }, { check, rigs, views: () => ['face', 'shoulders', 'whole'] }),
  };
  return { asked, stages, ui, load: async (name) => { asked.push(name); return ui; } };
}

// ------------------------------------------------------------------ characterFor

test('No-Image Mode: no character and nothing at all is asked for', async () => {
  const kit = fakeKit();
  let fetched = 0;
  const got = await C.characterFor(bot(ownRig), { noImages: () => true, loadKit: kit.load, fetchRig: async () => { fetched += 1; return {}; } });
  assert.equal(got, null);
  assert.equal(fetched, 0);
  assert.deepEqual(kit.asked, []);
});

test('a saved character is fetched and checked; a ready animal comes from its part', async () => {
  const kit = fakeKit();
  const urls = [];
  const deps = { noImages: () => false, loadKit: kit.load, fetchRig: async (u) => { urls.push(u); return { images: { a: PNG } }; } };
  const saved = await C.characterFor(bot(ownRig), deps);
  assert.deepEqual(urls, [ownRig.url]);
  assert.equal(saved.source, 'own');
  assert.equal(saved.rig.checked, true);
  assert.equal(saved.view, '', 'as its file says');
  const owl = await C.characterFor(bot({ kind: 'animal', source: 'pack', name: 'owl' }), deps);
  assert.deepEqual([owl.rig.n, owl.source], ['owl', 'pack']);
  await C.characterFor(bot({ kind: 'animal', source: 'pack', name: 'frog' }), deps);
  assert.deepEqual(kit.asked, ['stage', 'animals', 'rigs'], 'the frog is in rigs, the others in animals');
  assert.equal(urls.length, 1, 'an animal fetches no file');
  const whole = await C.characterFor(bot(ownRig), { ...deps, fetchRig: async () => ({ shape: 'full' }) });
  assert.equal(whole.view, 'whole');
  const near = await C.characterFor(bot(ownRig), { ...deps, fetchRig: async () => ({ shape: 'full', view: 'face' }) });
  assert.equal(near.view, 'face', 'what was chosen comes before the shape');
});

test('any failure is null: no rig, a bad address, a linked picture, a refused package, a dead fetch, an unknown animal', async () => {
  const kit = fakeKit();
  const base = { noImages: () => false, loadKit: kit.load, fetchRig: async () => ({ images: {} }) };
  assert.equal(await C.characterFor(bot(null), base), null);
  assert.equal(await C.characterFor(undefined, base), null);
  assert.equal(await C.characterFor(bot({ kind: 'saved', source: 'own', url: 'https://elsewhere.example/x' }), base), null);
  assert.equal(await C.characterFor(bot(ownRig), { ...base, fetchRig: async () => { throw new Error('offline'); } }), null);
  const refusing = fakeKit({ check: () => { throw new Error('not a character package'); } });
  assert.equal(await C.characterFor(bot(ownRig), { ...base, loadKit: refusing.load }), null);
  assert.equal(await C.characterFor(bot({ kind: 'animal', source: 'pack', name: 'constructor' }), base), null);
  assert.equal(await C.characterFor(bot({ kind: 'other' }), base), null);
});

test('a stored character whose picture is not inside it is refused by the kit\'s own check', { ...dom }, async () => {
  const win = new jsdom.JSDOM('<body></body>', { runScripts: 'outside-only', url: 'http://127.0.0.1:18765/' }).window;
  kitInto(win);
  new Function('window', 'document', 'globalThis', 'self', read('ui-theme/parts/ui-stage.js'))(win, win.document, win, win);
  const rig = (src) => ({ format: 'forge-rig', version: 1, size: [10, 10], images: { a: src }, parts: [{ id: 'head', art: { image: 'a' } }] });
  const got = (src) => C.characterFor(bot(ownRig), { noImages: () => false, loadKit: async () => win.UIComponents, fetchRig: async () => rig(src) });
  assert.ok(await got(PNG), 'a picture inside the package is taken');
  const warn = console.warn;
  const lines = [];
  console.warn = (...a) => lines.push(a.join(' '));
  try {
    // the same origin too: only what is in the package
    for (const src of ['/avatars/a.png', 'https://elsewhere.example/a.png', 'data:image/svg+xml;base64,AAAA']) assert.equal(await got(src), null, src);
  } finally { console.warn = warn; }
  assert.equal(lines[0], '[character] cannot be drawn: avatar address');
});

test('No-Image Mode switched on while the file was on its way still gives nothing', async () => {
  let on = false;
  const got = await C.characterFor(bot(ownRig), { noImages: () => on, loadKit: fakeKit().load, fetchRig: async () => { on = true; return {}; } });
  assert.equal(got, null);
});

// ------------------------------------------------------------------ loading the parts

test('loadKit: stage first, sheets before ui-theme.css, once each, and a failed load can be tried again', { ...dom }, async () => {
  const win = new jsdom.JSDOM('<head><link rel="stylesheet" href="/static/ui-theme/ui-theme.css"></head>').window;
  win.UIComponents = {};
  const loaded = [];
  let broken = true;
  const deps = {
    win, doc: win.document,
    style: async (href) => { loaded.push(href); },
    load: async (url) => {
      loaded.push(url);
      if (url.includes('ui-stage')) win.UIComponents.stage = { check() {}, rigs: {} };
      if (url.includes('ui-maker')) { if (broken) throw new Error('offline'); win.UIComponents.maker = {}; }
    },
  };
  await assert.rejects(C.loadKit('maker', deps), /offline/);
  assert.deepEqual(loaded.map((u) => u.split('/').pop()), ['ui-stage.css', 'ui-stage.js', 'ui-maker.css', 'ui-maker.js']);
  broken = false;
  loaded.length = 0;
  await Promise.all([C.loadKit('maker', deps), C.loadKit('maker', deps)]);
  assert.deepEqual(loaded.map((u) => u.split('/').pop()), ['ui-maker.css', 'ui-maker.js?retry=1'], 'once, at a new address');
  await assert.rejects(C.loadKit('nothing', deps), /no such part/);
});

test('the real stylesheet link goes before ui-theme.css', { ...dom }, async () => {
  const win = new jsdom.JSDOM('<head><link rel="stylesheet" href="/static/ui-theme/ui-theme.css"></head>').window;
  win.UIComponents = {};
  const doc = win.document;
  C.loadKit('stage', { win, doc, load: async () => { win.UIComponents.stage = { check() {} }; } }).catch(() => {});
  await tick();
  const hrefs = [...doc.querySelectorAll('link')].map((l) => l.getAttribute('href'));
  assert.deepEqual(hrefs, ['/static/ui-theme/parts/ui-stage.css', '/static/ui-theme/ui-theme.css']);
  doc.querySelector('link').onload();
});

// ------------------------------------------------------------------ the drawing job

function jobServer(states, { post = async () => ({ job: 'j1' }) } = {}) {
  const log = [];
  const call = async (method, url, o) => {
    log.push(`${method} ${url}`);
    if (method === 'POST') return post(o);
    if (method === 'DELETE') return {};
    const next = states.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { log, call, args: { call, url: '/api/bots/robin/rig', pictures: [PNG], prompt: 'p', aspect: '1:1', wait: async () => {} } };
}
const posts = (log) => log.filter((l) => l.startsWith('POST')).length;
const deletes = (log) => log.filter((l) => l.startsWith('DELETE'));

test('edit: one POST, polled until done, the job deleted; a dropped connection repeats only the asking', async () => {
  const s = jobServer([{ state: 'running' }, new Error('network'), { state: 'done', picture: PNG }]);
  assert.equal(await C.editPicture({ ...s.args, signal: new AbortController().signal }), PNG);
  assert.equal(posts(s.log), 1);
  assert.deepEqual(deletes(s.log), ['DELETE /api/bots/robin/rig/edit/j1']);
});

test('edit: the server\'s own words on failure; a refusal to answer ends it; never a second POST', async () => {
  const f = jobServer([{ state: 'failed', message: 'Your plan is used up.' }]);
  await assert.rejects(C.editPicture({ ...f.args, signal: new AbortController().signal }), /Your plan is used up\./);
  const gone = Object.assign(new Error('no such job'), { status: 404 });
  const g = jobServer([gone]);
  await assert.rejects(C.editPicture({ ...g.args, signal: new AbortController().signal }), /no such job/);
  const refused = jobServer([], { post: async () => { throw new Error('502: the service is down'); } });
  await assert.rejects(C.editPicture({ ...refused.args, signal: new AbortController().signal }), /service is down/);
  assert.deepEqual([posts(f.log), posts(g.log), posts(refused.log)], [1, 1, 1]);
});

test('edit: Stop deletes the job, also when pressed before its number arrived', async () => {
  const ctl = new AbortController();
  const s = jobServer([]);
  const run = C.editPicture({ ...s.args, signal: ctl.signal, wait: (ms, signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('stopped')))) });
  await settle(2);
  ctl.abort();
  await assert.rejects(run, /stopped/);
  assert.deepEqual(deletes(s.log), ['DELETE /api/bots/robin/rig/edit/j1']);

  const early = new AbortController();
  const e = jobServer([], { post: async () => { early.abort(); return { job: 'j2' }; } });
  await assert.rejects(C.editPicture({ ...e.args, signal: early.signal }));
  assert.deepEqual(deletes(e.log), ['DELETE /api/bots/robin/rig/edit/j2']);
});

test('edit: a paid drawing outlasts a long dropped line and 5xx, for as long as the server keeps it', async () => {
  const down = () => Object.assign(new Error('bad gateway'), { status: 502 });
  let time = 0;
  const clock = { now: () => time, wait: async () => { time += 60000; } };
  const back = jobServer([...Array.from({ length: 15 }, down), ...Array.from({ length: 4 }, () => new Error('network')), { state: 'done', picture: PNG }]);
  assert.equal(await C.editPicture({ ...back.args, ...clock, signal: new AbortController().signal }), PNG);
  assert.equal(posts(back.log), 1);

  const never = jobServer(Array.from({ length: 100 }, down));
  await assert.rejects(C.editPicture({ ...never.args, ...clock, signal: new AbortController().signal }), /bad gateway/);
  assert.equal(never.log.filter((l) => l.startsWith('GET')).length, 22, 'gives up once 20 minutes of failures have passed');
  assert.equal(posts(never.log), 1);
});

// ------------------------------------------------------------------ words

test('every word of the kit\'s maker is translated in all eight languages, placeholders kept', { ...dom }, () => {
  const win = new jsdom.JSDOM('<body></body>', { runScripts: 'outside-only' }).window;
  kitInto(win);
  for (const f of ['ui-stage.js', 'ui-maker.js']) {
    new Function('window', 'document', 'globalThis', 'self', read(`ui-theme/parts/${f}`))(win, win.document, win, win);
  }
  const words = win.UIComponents.maker.words;
  assert.ok(Object.keys(words).length > 30);
  const marks = (s) => [...String(s).matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();
  for (const lang of LOCALES) {
    const mine = JSON.parse(read(`locales/${lang}.json`)).rig;
    for (const [key, english] of Object.entries(words)) {
      assert.ok(mine.maker[key], `${lang}: rig.maker.${key}`);
      assert.deepEqual(marks(mine.maker[key]), marks(english), `${lang}: placeholders of ${key}`);
    }
    assert.deepEqual(Object.keys(mine.maker).sort(), Object.keys(words).sort(), `${lang}: no dead rig.maker key`);
    for (const key of Object.keys(EN.rig)) assert.ok(mine[key], `${lang}: rig.${key}`);
    const all = Object.values(mine).flatMap((v) => (typeof v === 'string' ? [v] : Object.values(v))).join(' ');
    assert.doesNotMatch(all, /\brig\b/i, `${lang}: "rig" is never read by a person`);
  }
});

// ------------------------------------------------------------------ DOM: the row and the maker page

function page() {
  const win = new jsdom.JSDOM('<body><div id="host"></div></body>', { url: 'http://127.0.0.1:18765/' }).window;
  for (const k of ['window', 'document', 'Node', 'HTMLElement', 'HTMLInputElement']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? win : win[k] || win, configurable: true, writable: true });
  }
  return { win, host: win.document.getElementById('host') };
}

async function english() {
  if (!globalThis.document) page();
  const i18n = await import('../static/js/i18n.js?v=5');
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => EN });
  await i18n.init('en');
  globalThis.fetch = real;
}

function rowFor(rig, extra = {}) {
  const { host } = page();
  const kit = fakeKit();
  const calls = [];
  const said = [];
  const made = [];
  const h = C.characterRow({
    row: bot(rig), base: '/api/me/characters/robin/rig',
    call: async (m, u) => { calls.push(`${m} ${u}`); return { ok: true, rig: null }; },
    say: (m) => said.push(m), confirm: async () => extra.answer !== false, onMake: (r) => made.push(r.id),
    deps: { loadKit: kit.load, characterFor: async (b) => (extra.broken ? null : { rig: b.rig, source: b.rig.source }) },
    ...extra.args,
  });
  host.append(h.node);
  const q = (s) => h.node.querySelector(s);
  return { h, q, kit, calls, said, made, text: () => [...h.node.querySelectorAll('.ui-setting__desc')].filter((p) => !p.hidden).map((p) => p.textContent).join(' ') };
}

test('row: none, own, the household bot\'s, a ready animal and a broken one', { ...dom }, async () => {
  await english();
  const none = rowFor(null);
  await settle();
  assert.match(none.text(), /No talking character yet/);
  assert.equal(none.q('.cp-rig-make').textContent, 'Make one');
  assert.equal(none.q('.cp-rig-remove').hidden, true);
  none.q('.cp-rig-make').click();
  assert.deepEqual(none.made, ['robin']);

  const own = rowFor(ownRig);
  await settle();
  assert.equal(own.kit.stages.length, 1, 'a live circle');
  assert.equal(own.q('.cp-rig-make').textContent, 'Make a new one');
  assert.equal(own.q('.cp-rig-make').hidden, false, 'Edit cannot open this one');
  assert.equal(own.q('.cp-rig-remove').hidden, false);
  assert.equal(own.text(), '', 'its own character needs no line about where it comes from');
  own.h.destroy();
  assert.equal(own.kit.stages[0].gone, true);

  const tpl = rowFor({ ...ownRig, source: 'template' });
  const pack = rowFor({ kind: 'animal', source: 'pack', name: 'owl' });
  await settle();
  assert.match(tpl.text(), /household bot/);
  assert.equal(tpl.q('.cp-rig-remove').hidden, true, 'only an own saved character is removed');
  assert.match(pack.text(), /ready-made animal/);
  assert.equal(pack.q('.cp-rig-remove').hidden, true);

  const bad = rowFor(ownRig, { broken: true });
  await settle();
  assert.match(bad.text(), /could not be shown/);
  assert.equal(bad.q('.cp-rig-main').hidden, true);
});

test('row: Remove asks first; a new picture is said in one line, for an own character only', { ...dom }, async () => {
  await english();
  const no = rowFor(ownRig, { answer: false });
  no.q('.cp-rig-remove').click();
  await settle();
  assert.deepEqual(no.calls, []);

  let changed = 0;
  const yes = rowFor(ownRig, { args: { onChanged: async () => { changed += 1; } } });
  yes.q('.cp-rig-remove').click();
  await settle();
  assert.deepEqual(yes.calls, ['DELETE /api/me/characters/robin/rig']);
  assert.equal(changed, 1);

  const stale = rowFor(ownRig, { args: { row: { ...bot(ownRig), rig_stale: true } } });
  assert.equal(stale.q('.cp-rig-stale').hidden, false, 'the server says so, also after leaving Settings');
  stale.h.update({ ...bot(ownRig), rig_stale: false });
  assert.equal(stale.q('.cp-rig-stale').hidden, true);
  assert.equal(rowFor(ownRig).q('.cp-rig-stale').hidden, true);
});

test('row: "removed" is said only when something was removed or no own character is left', { ...dom }, async () => {
  await english();
  const after = async (answer) => {
    let changed = 0;
    const r = rowFor(ownRig, { args: { call: async () => { if (answer instanceof Error) throw answer; return answer; }, onChanged: async () => { changed += 1; } } });
    r.q('.cp-rig-remove').click();
    await settle();
    return { said: r.said, changed };
  };
  assert.deepEqual((await after({ ok: true, removed: true, rig: null })).said, ['Talking character removed.']);
  assert.deepEqual((await after({ ok: true, removed: false, rig: null })).said, ['Talking character removed.']);
  assert.deepEqual(await after({ ok: true, removed: false, rig: ownRig }), { said: [], changed: 1 });
  assert.deepEqual(await after(new Error('403: Not yours to change.')), { said: ['Not yours to change.'], changed: 0 });
});

test('a character from a file: shown, and kept as the file has it by the Save at the top', { ...dom }, async () => {
  await english();
  const chosen = [];
  const r = rowFor(ownRig, { args: { onFile: (row, file) => chosen.push([row.id, file.name]) } });
  const input = r.q('input[type=file]');
  Object.defineProperty(input, 'files', { value: [{ name: 'nova.json' }] });
  input.dispatchEvent(new window.Event('change'));
  assert.deepEqual(chosen, [['robin', 'nova.json']]);

  const open = async (text, put, over) => {
    const { host } = page();
    const kit = fakeKit(over);
    const sent = [];
    const said = [];
    const api = C.openImport({ host, row: bot(null), base: '/api/me/characters/robin/rig', file: { name: 'nova.json', text: async () => text },
      call: async (method, url, o) => { sent.push([method, url, o.json]); return put(); }, say: (m) => said.push(m), deps: { loadKit: kit.load } });
    await settle();
    return { host, kit, sent, said, api, save: host.querySelector('.cp-rig-save'), bar: host.querySelector('.ui-savebar'), problem: host.querySelector('.ui-error') };
  };
  const raw = { format: 'forge-rig', later: { field: 1 } };
  let answer = () => { throw new Error('422: That talking character has no proper size.'); };
  const p = await open(JSON.stringify(raw), () => answer());
  assert.equal(p.bar.hidden, false);
  assert.equal(p.save.textContent, 'Save to DisPatch', 'the words of the maker');
  assert.match(p.bar.textContent, /“Robin” is not saved yet/);
  assert.equal(p.kit.stages.length, 1);
  p.save.click();
  assert.match(p.bar.textContent, /Saving “Robin”/);
  await settle();
  assert.equal(p.bar.dataset.state, 'error');
  assert.match(p.bar.textContent, /not saved: That talking character has no proper size\. Nothing is lost/);
  answer = () => ({ ok: true });
  p.save.click();
  assert.deepEqual(await p.api.done, { ok: true });
  assert.deepEqual(p.sent.at(-1), ['PUT', '/api/me/characters/robin/rig', raw]);
  assert.deepEqual(p.said, ['Talking character saved.']);

  const bad = await open('not json', () => ({}));
  assert.match(bad.problem.textContent, /not a talking character/);
  assert.equal(bad.bar.hidden, true, 'nothing to save');
});

/** openMaker with a stand-in maker: what it is given, and what it sends. */
async function makerPage({ service, mayUseImages = true, row = bot(null), from = null, put = async () => ({ ok: true, rig: ownRig }) } = {}) {
  await english();
  const { host } = page();
  const kit = fakeKit();
  const built = [];
  const calls = [];
  const services = Array.isArray(service) ? [...service] : [service];
  kit.ui.maker = Object.assign((box, options) => {
    const m = { options, box, opened: [], gone: false, ready: Promise.resolve(true), open(rig) { m.opened.push(rig); return Promise.resolve(true); }, destroy() { m.gone = true; } };
    built.push(m);
    return m;
  }, { words: { use: 'Save character', cost: '{usd}', chin: 'Chin' } });
  kit.ui.finder = (where) => ({ where });
  const call = async (method, url, o) => {
    calls.push({ key: `${method} ${url}`, json: o && o.json });
    if (url.endsWith('/rig/service')) return services.length > 1 ? services.shift() : services[0];
    if (method === 'PUT' && url.endsWith('/rig')) return put();
    return { ok: true, text: 'looked' };
  };
  const said = [];
  const api = C.openMaker({ host, row, base: '/api/me/characters/robin/rig', call, say: (m) => said.push(m), from, mayUseImages, deps: { loadKit: kit.load } });
  await settle();
  return { host, api, built, calls, said, kit };
}

const AVAILABLE = { available: true, reason: '', price: 0.043, provider: 'MiniMax' };

test('maker: by hand without the permission or the service, and the service\'s own line is shown', { ...dom }, async () => {
  const none = await makerPage({ mayUseImages: false });
  assert.deepEqual(none.calls, [], 'no permission: the service is not asked about');
  const o = none.built[0].options;
  assert.equal(o.look, undefined);
  assert.equal(o.edit, undefined);
  assert.equal(o.picture, '/api/bots/robin/avatar/full');
  assert.equal(o.words.use, 'Save character');
  assert.equal(o.words.chin, 'Chin');
  assert.deepEqual(o.finder.where, { from: '/static/ui-theme/vendor/face-finder/', pets: '/static/ui-theme/vendor/pet-finder/' });
  assert.equal(o.create, undefined);
  assert.equal(o.templates, undefined);
  assert.equal(document.activeElement.className.includes('cp-rig-heading'), true);

  const off = await makerPage({ service: { available: false, reason: 'no_service', message: 'No picture service is set up.' } });
  assert.match(off.host.textContent, /No picture service is set up\./);
  assert.equal(off.host.querySelector('.cp-rig-service p').className, 'ui-setting__desc', 'as quiet as the rows');
  assert.equal(off.built[0].options.edit, undefined);
  assert.equal(off.host.querySelector('.cp-rig-plan'), null);

  const emoji = await makerPage({ mayUseImages: false, row: { ...bot(null), avatar: '🦉' } });
  assert.equal(emoji.built[0].options.picture, '', 'no picture: the person chooses one');
});

test('maker: with the service, and the subscription question for who may answer it', { ...dom }, async () => {
  const on = await makerPage({ service: AVAILABLE });
  const o = on.built[0].options;
  assert.deepEqual([o.price, o.plan, o.provider, typeof o.look, typeof o.edit, typeof o.create], [0.043, true, 'MiniMax', 'function', 'function', 'function']);
  assert.equal(await o.look({ picture: PNG, prompt: 'p', signal: new AbortController().signal }), 'looked');
  assert.deepEqual(on.calls.at(-1), { key: 'POST /api/bots/robin/rig/look', json: { picture: PNG, prompt: 'p' } });

  const ask = await makerPage({ service: [{ available: false, reason: 'confirm_plan', may_confirm: true, message: 'm' }, AVAILABLE] });
  assert.equal(ask.built[0].options.edit, undefined);
  assert.equal(ask.host.querySelector('.cp-rig-service p').className, 'ui-setting__desc');
  ask.host.querySelector('.cp-rig-plan').click();
  await settle();
  assert.ok(ask.calls.some((c) => c.key === 'PUT /api/llm/image/plan-key'));
  assert.equal(ask.built[0].gone, true);
  assert.equal(typeof ask.built[1].options.edit, 'function');
  assert.equal(ask.host.querySelector('.cp-rig-plan'), null);

  const member = await makerPage({ service: { available: false, reason: 'confirm_plan', may_confirm: false, message: 'An Admin has to confirm it.' } });
  assert.equal(member.host.querySelector('.cp-rig-plan'), null);
  assert.match(member.host.textContent, /An Admin has to confirm it/);
});

test('maker: nothing is saved before Save, which sends the checked character and hands the kit its promise', { ...dom }, async () => {
  const p = await makerPage({ mayUseImages: false });
  assert.equal(p.calls.filter((c) => c.key.startsWith('PUT')).length, 0);
  assert.equal(p.built[0].options.app, 'DisPatch');
  const kept = p.built[0].options.onAccept({ rig: { n: 1 } });
  assert.equal(typeof kept.then, 'function');
  assert.deepEqual((await p.api.done).rig, ownRig);
  await kept;
  assert.deepEqual(p.calls, [{ key: 'PUT /api/me/characters/robin/rig', json: { n: 1 } }]);
  assert.deepEqual(p.said, ['Talking character saved.']);
  assert.equal(p.built[0].gone, true);

  const whole = await makerPage({ mayUseImages: false });
  await whole.built[0].options.onAccept({ rig: { n: 1, shape: 'full', maker: { whole: 'W', view: { name: 'whole' } } } });
  assert.deepEqual(whole.calls.at(-1).json, { n: 1, shape: 'full', view: 'whole', maker: { whole: 'W', view: { name: 'whole' } } }, 'all of it, the view by its name');
});

test('maker: what lies under a chest goes to the image server with its mask and words, and the mouths stay with the service', { ...dom }, async () => {
  const none = await makerPage({ service: AVAILABLE });
  assert.equal(none.built[0].options.under, undefined, 'no image server: whoever draws the mouths');
  const p = await makerPage({ service: { ...AVAILABLE, fill: true } });
  const { under, price, provider } = p.built[0].options;
  assert.deepEqual([price, provider, under.price, under.can], [0.043, 'MiniMax', undefined, { edit: true, mask: true }]);
  const asked = under.edit({ name: 'under', image: PNG, mask: PNG, prompt: 'flat torso, a red top', worn: 'a red top', avoid: 'bust', strength: 1, signal: AbortSignal.abort() });
  await assert.rejects(asked, { name: 'AbortError' });
  under.edit({ image: PNG, mask: PNG, prompt: 'flat torso, a red top', worn: 'a red top', avoid: 'bust', strength: 1, style: 'comic', signal: new AbortController().signal }).catch(() => {});
  await settle();
  const sent = p.calls.find((c) => c.key === 'POST /api/bots/robin/rig/fill');
  assert.deepEqual(sent.json, { picture: PNG, mask: PNG, prompt: 'flat torso, a red top', avoid: 'bust', strength: 1, style: 'comic' }, 'as the maker says it');
});

test('maker: faces under a mask are the image server\'s, as the drawing or the photo the maker knows it to be', { ...dom }, async () => {
  const p = await makerPage({ service: { ...AVAILABLE, fill: true } });
  const { faces, style, styles } = p.built[0].options;
  assert.deepEqual([style, styles, faces.can, faces.says], [undefined, undefined, { edit: true, mask: true }, 'caption'], 'the maker asks what the picture is');
  for (const known of ['', 'drawn']) {
    p.built[0].style = known;
    faces.edit({ name: 'shut', image: PNG, mask: PNG, prompt: 'closed eyes', avoid: 'iris', strength: 0.9, signal: new AbortController().signal }).catch(() => {});
    await settle();
  }
  assert.deepEqual(p.calls.filter((c) => c.key === 'POST /api/bots/robin/rig/fill').map((c) => c.json.style), ['film', 'drawn']);
  const alone = await makerPage({ service: { available: false, fill: true } });
  assert.equal(typeof alone.built[0].options.faces.edit, 'function', 'without a picture service too');
  assert.deepEqual([alone.built[0].options.styles, alone.built[0].options.style], [false, 'drawn'], 'and nothing is asked that only the service could do');
});

const onePicture = (face) => ({ parts: [{ art: { image: 'picture', face } }] });

test('a character talks from the start, with a service too; what the maker says about its mouth is kept', { ...dom }, async () => {
  for (const service of [null, AVAILABLE]) {
    const p = await makerPage({ service });
    assert.equal(p.built[0].options.bends, true);
    await p.built[0].options.onAccept({ rig: onePicture({ mouth: {}, speaks: 'still' }) });
    assert.equal(p.calls.at(-1).json.parts[0].art.face.speaks, 'still', 'it was chosen there');
  }
});

test('row: how it speaks is said, and a mouth that stays shut is set moving with one press', { ...dom }, async () => {
  await english();
  assert.deepEqual(C.mouthOf(onePicture({ mouth: {}, takes: { mouth: { open: {}, wide: {} } } })), { how: 'drawn', count: 2 });
  assert.equal(C.mouthOf(onePicture({ speaks: 'still' })).how, 'none');
  assert.equal(C.mouthOf({ parts: [{ art: {} }] }), null);
  const stored = onePicture({ mouth: {}, speaks: 'still' });
  const sent = [];
  let changed = 0;
  const r = rowFor(ownRig, { args: {
    call: async (method, url, o) => { sent.push([method, url, o.json]); return { ok: true }; },
    onChanged: async () => { changed += 1; },
    deps: { loadKit: fakeKit().load, characterFor: async () => ({ rig: stored, source: 'own', stored }) } } });
  await settle();
  assert.match(r.text(), /stays shut when it talks/);
  r.q('[data-mouth="bent"]').click();
  await settle();
  assert.deepEqual(sent, [['PUT', '/api/me/characters/robin/rig', onePicture({ mouth: {}, speaks: 'bent' })]]);
  assert.equal(stored.parts[0].art.face.speaks, 'still', 'the one on the screen is not touched');
  assert.equal(changed, 1);
});

test('how much shows, and the mouth: one choice, here and in the maker', async () => {
  const K = await import('../static/js/character-kit.js');
  const old = { size: [800, 1000], shape: 'full', ...onePicture({ mouth: {}, speaks: 'still' }) };
  assert.deepEqual([K.viewOf(old), K.viewOf({}), K.narrowOf(old, ''), K.narrowOf(old, 'face')], ['whole', '', 0.8, 1]);
  const own = { ...old, views: { whole: { x: 300, y: 300, w: 500 } } };
  assert.deepEqual([K.narrowOf(own, ''), K.inRound(own, 'whole')], [1, { x: 300, y: 300, w: 500 }], 'a frame set by hand');
  assert.deepEqual(K.forMaker(K.withView(old, 'face')).maker, { version: 1, view: { name: 'face' } });
  const made = { ...old, maker: { version: 1, view: { name: 'whole', from: 1 }, set: { bends: false, shut: true } } };
  const face = K.withView(made, 'face');
  assert.deepEqual([face.view, face.maker.view, made.maker.view.name], ['face', { name: 'face', from: 1 }, 'whole']);
  assert.equal(K.fromMaker({ ...face, maker: { view: { name: '' } } }).view, undefined, 'set by hand in the maker');
  assert.deepEqual(K.withMouth(made, 'bent').maker.set, { bends: true, shut: false });
});

test('row: Edit opens the maker with this character; a choice is kept at once', { ...dom }, async () => {
  await english();
  const stored = { size: [1024, 1024], ...onePicture({ mouth: {}, head: { x: 500, y: 400, w: 200, h: 240 } }) };
  const sent = [];
  const adjusted = [];
  const r = rowFor(ownRig, { args: {
    call: async (method, url, o) => { if (method === 'PUT') sent.push(o.json); return { ok: true }; }, onAdjust: (row, from) => adjusted.push([row.id, from]),
    deps: { loadKit: fakeKit().load, characterFor: async () => ({ rig: stored, source: 'own', stored }) } } });
  await settle();
  r.q('.cp-rig-edit').click();
  assert.deepEqual(adjusted, [['robin', stored]]);
  r.q('[data-view="face"]').click();
  assert.equal(r.q('[data-view="face"]').getAttribute('aria-pressed'), 'true', 'before the server has answered');
  await settle();
  assert.equal(sent[0].view, 'face');
  const household = rowFor({ ...ownRig, source: 'template' }, { args: { onAdjust: () => {}, deps: { loadKit: fakeKit().load, characterFor: async () => ({ rig: stored, source: 'template', stored }) } } });
  await settle();
  assert.equal(household.q('.cp-rig-edit').hidden, true, 'not this profile\'s to change');
  assert.equal(household.q('[data-view]'), null);
  assert.equal(household.q('.cp-rig-preview').disabled, false, 'but it can be looked at');
});

test('maker with a stored character: it is opened as it was kept, as a drawing; a file of it has no picture it was made from', { ...dom }, async () => {
  const stored = { n: 2, maker: { version: 1, whole: 'W' } };
  const p = await makerPage({ mayUseImages: false, from: stored });
  assert.equal(p.built[0].options.picture, '', 'not the bare picture');
  assert.deepEqual(p.built[0].opened, [{ n: 2, maker: { version: 1, whole: 'W', style: 'drawn' } }], 'from before it was noted what the picture is: a drawing');
  p.built[0].made = { rig: stored };
  const files = [];
  const real = [URL.createObjectURL, URL.revokeObjectURL];
  URL.createObjectURL = (b) => { files.push(b); return 'blob:x'; };
  URL.revokeObjectURL = () => {};
  const link = Object.assign(document.createElement('a'), { href: 'blob:kit', download: 'Robin.json' });
  p.built[0].box.append(link);
  const press = new window.MouseEvent('click', { bubbles: true, cancelable: true });
  link.dispatchEvent(press);
  [URL.createObjectURL, URL.revokeObjectURL] = real;
  assert.equal(press.defaultPrevented, true);
  assert.deepEqual(JSON.parse(await files[0].text()), { n: 2 });
});

test('maker: a refused save rejects with the reason for the bar; Back and destroy() end it and the maker', { ...dom }, async () => {
  const p = await makerPage({ mayUseImages: false, put: async () => { throw new Error('422: That character is too large.'); } });
  await assert.rejects(p.built[0].options.onAccept({ rig: {} }), { message: 'That character is too large.' });
  assert.deepEqual(p.said, []);
  assert.equal(p.built[0].gone, false);
  p.host.querySelector('.cp-rig-back').click();
  assert.equal(await p.api.done, null);
  assert.equal(p.built[0].gone, true);
  assert.equal(p.host.childElementCount, 0);

  const q = await makerPage({ mayUseImages: false });
  q.api.destroy();
  assert.equal(await q.api.done, null);
  assert.equal(q.built[0].gone, true, 'the kit aborts its calls when destroyed');
});

// ------------------------------------------------------------------ Settings -> Characters

const row = (over) => ({
  id: 'robin', name: 'Robin', emoji: '🐦', avatar: '/api/bots/robin/avatar?v=1', kind: 'own', backend_kind: 'agent', badges: {},
  overridden: [], copies: [], give_to: null, rig: ownRig, actions: { edit: true, reorder: true, rig: true }, ...over,
});

async function settingsPage(rows, household = []) {
  await english();
  const { win, host } = page();
  Object.defineProperty(globalThis, 'localStorage', { value: win.localStorage, configurable: true, writable: true });
  kitInto(win);
  const data = { me: { id: 'p1', can_manage_household: true }, profiles: [], mine: rows, household };
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
  const handles = [];
  const makers = [];
  const rigModule = {
    characterRow: (o) => {
      const node = document.createElement('div');
      node.className = 'ui-setting cp-rig';
      const h = { o, node, gone: false, update() {}, focus() {}, destroy() { h.gone = true; } };
      handles.push(h);
      return h;
    },
    openMaker: (o) => {
      let end;
      const m = { o, gone: false, done: new Promise((r) => { end = r; }), destroy() { m.gone = true; end(null); } };
      makers.push(m);
      return m;
    },
  };
  const mod = await import(`../static/js/characters-page.js?t=${Math.random()}`);
  mod.mountCharactersPage(host, {
    rigModule, deps: { toast() {} },
    call: async (m, u) => (u === '/api/characters/manage' ? structuredClone(data) : {}),
  });
  await settle();
  const open = async (id) => { host.querySelector(`.cp-row[data-bot="${id}"] .cp-details-btn`).click(); await settle(); };
  return { win, host, mod, handles, makers, open };
}

test('Details: the row sits under the Picture row, for actions.rig only; templates use the household address', { ...dom }, async () => {
  const p = await settingsPage([row(), row({ id: 'plain', actions: { edit: true, reorder: true } })], [row({ id: 'tpl', kind: 'template', actions: { edit: true, rig: true } })]);
  await p.open('robin');
  const card = p.host.querySelector('[data-group="identity"]');
  assert.deepEqual([...card.children].slice(0, 2).map((n) => n.className.split(' ').at(-1)), ['cp-picture', 'cp-rig']);
  assert.equal(p.handles[0].o.base, '/api/me/characters/robin/rig');
  await p.open('plain');
  assert.equal(p.handles.length, 1);
  p.host.querySelector('[data-tab="household"]').click();
  await p.open('tpl');
  assert.equal(p.handles[1].o.base, '/api/bots/tpl/rig');
  assert.equal(p.host.querySelector('.cp-row[data-bot="tpl"] .cp-picture'), null);
  assert.ok(p.host.querySelector('.cp-row[data-bot="tpl"] .cp-rig'));
  p.mod.unmountCharactersPage();
});

test('Details: the address goes by the list the row is in, not by its kind', { ...dom }, async () => {
  const p = await settingsPage([row({ id: 'mine-tpl', kind: 'template' })], [row({ id: 'old', kind: 'agent' }), row({ id: 'older', kind: 'own' })]);
  await p.open('mine-tpl');
  p.host.querySelector('[data-tab="household"]').click();
  await p.open('old');
  await p.open('older');
  assert.deepEqual(p.handles.map((h) => h.o.base), ['/api/me/characters/mine-tpl/rig', '/api/bots/old/rig', '/api/bots/older/rig']);
  p.mod.unmountCharactersPage();
});

test('Details: rig_stale updates the row in place, and unsaved fields stay', { ...dom }, async () => {
  const rows = [row({ rig_stale: false })];
  const p = await settingsPage(rows);
  const seen = [];
  await p.open('robin');
  p.handles[0].update = (r) => seen.push(r.rig_stale);
  const name = p.host.querySelector('.cp-detail-body input[type="text"]');
  name.value = 'not saved yet';
  rows[0].rig_stale = true;
  p.mod.refreshCharactersPage();
  await new Promise((r) => setTimeout(r, 200));
  await settle();
  assert.deepEqual(seen, [true]);
  assert.equal(p.handles.length, 1);
  assert.equal(p.host.querySelector('.cp-detail-body input[type="text"]').value, 'not saved yet');
  p.mod.unmountCharactersPage();
});

test('Details: leaving Settings (which is what a lock does) and No-Image Mode destroy the circle and the maker', { ...dom }, async () => {
  const p = await settingsPage([row()]);
  await p.open('robin');
  p.handles[0].o.onMake(p.handles[0].o.row);
  await settle();
  assert.equal(p.makers.length, 1);
  p.mod.unmountCharactersPage();
  assert.equal(p.handles[0].gone, true);
  assert.equal(p.makers[0].gone, true);

  const q = await settingsPage([row()]);
  await q.open('robin');
  q.handles[0].o.onMake(q.handles[0].o.row);
  await settle();
  const nim = await import('../static/js/nim.js?v=10');
  nim.setNim(true);
  try {
    q.mod.refreshCharactersPage();
    assert.equal(q.handles[0].gone, true, 'at once, before the list is fetched again');
    assert.equal(q.makers[0].gone, true);
    await new Promise((r) => setTimeout(r, 200));
    await settle();
    assert.equal(q.host.querySelector('.cp-rig'), null, 'the row is not there at all');
    assert.equal(q.handles.length, 1);
  } finally {
    nim.setNim(false);
    q.mod.unmountCharactersPage();
  }
});

// ------------------------------------------------------------------ offline, and not at start

test('the module and the parts are cached for offline use and are not loaded at start', () => {
  const sw = read('sw.js');
  const shell = sw.slice(sw.indexOf('const SHELL'), sw.indexOf('startup-versions:begin'));
  const html = read('index.html');
  const startup = startupGraph().map((m) => m.path);
  assert.ok(shell.includes('\'/static/js/bot-character.js\''));
  assert.ok(!startup.includes('/static/js/bot-character.js'));
  for (const f of ['ui-stage.js', 'ui-stage.css', 'ui-rigs.js', 'ui-animals.js', 'ui-maker.js', 'ui-maker.css']) {
    assert.ok(shell.includes(`'/static/ui-theme/parts/${f}'`), f);
    assert.ok(!html.includes(f), `${f} is not in index.html`);
  }
});

test('the list of a test comes from what the file has', async () => {
  const { checksOf } = await import('../static/js/character-test.js');
  const keys = (rig) => checksOf(rig).map((c) => [c.key, c.what].filter(Boolean).join(' '));
  const face = (more) => ({ parts: [{ id: 'face', art: { image: 'p', face: { eyes: [{}, {}], mouth: {}, ...more } } }] });
  const drawn = keys(face({ takes: { mouth: { wide: {} }, looks: { sleepy: {} } } }));
  assert.ok(['mouth wide', 'mouth open', 'face sleepy', 'soft', 'place_phone'].every((k) => drawn.includes(k)) && !drawn.includes('bent'));
  const chest = face({ speaks: 'bent', soft: [{ kind: 'bust', name: 'chest-1' }, { kind: 'tail', name: 'brush' }, { kind: 'cloth', cloth: true, name: 'top' }] });
  chest.parts.push({ id: 'chest-1', art: {} }, { id: 'hat', art: {} });
  const got = keys(chest);
  assert.ok(['bent', 'soft_hop chest-1', 'soft_poke chest-1', 'soft_hop brush', 'cloth top', 'part hat'].every((k) => got.includes(k)), got.join());
  assert.ok(!got.includes('part chest-1') && !got.includes('soft'));
});

test('a check joins what the file has with what the stage reports', async () => {
  const { checksOf } = await import('../static/js/character-test.js');
  const list = checksOf({ parts: [{ id: 'face', art: { face: { eyes: [{}], mouth: {}, takes: { mouth: { wide: {} } } } } }] });
  const run = async (what, reports) => {
    const seen = { ch: {}, mouths: new Set(), moods: new Set() };
    return list.find((c) => c.what === what).run({ bot: { viseme() {}, stop() {}, mood() {} }, seen, go: async () => { for (const m of reports) { seen.mouths.add(m); seen.moods.add(m); } } });
  };
  assert.deepEqual(await run('wide', ['closed', 'wide']), { state: 'plays', why: undefined });
  assert.deepEqual(await run('wide', ['closed']), { state: 'failed', why: 'silent' });
  assert.deepEqual(await run('round', ['round']), { state: 'none', why: 'no_mouth_picture' }, 'the stage says round although there is no such picture');
  assert.deepEqual(await run('sad', ['sad']), { state: 'plays', why: 'bent_face' });
});

test('the poke of a test is a real one: what it landed on is said, and nothing is a fault', async () => {
  const { checksOf } = await import('../static/js/character-test.js');
  const soft = [{ kind: 'bust', name: 'chest-1', at: [30, 90] }];
  const check = checksOf({ parts: [{ id: 'face', art: { at: [5, 7, 9, 9], face: { eyes: [{}], soft } } }] }).find((c) => c.key === 'soft_poke');
  const at = [];
  const run = (on) => check.run({ go: async () => {}, bot: { touch: (name, o) => { at.push([name, o.at]); return on; } } });
  assert.deepEqual(await run(['chest']), { state: 'plays', why: 'poked', hit: ['chest'] });
  assert.deepEqual(at[0], ['poke', [35, 97]], 'in the units of the whole picture');
  assert.equal((await run([])).state, 'failed');
});
