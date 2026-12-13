// Behavioural tests for the markdown pipeline.
//
// Split in two halves, on purpose:
//
//   1. toPlainPreview() is pure string work and runs everywhere. The thread
//      list is a TEXT node, so raw markdown used to be shown to the reader as
//      syntax — rows read "```python", "**Done**", "![](/media/…)".
//
//   2. The SANITIZER can only be tested against a real DOM, because that is
//      what DOMPurify is: a parser plus a walk. Those tests need jsdom, which
//      this repo deliberately does not vendor (no build step, no node_modules).
//      They therefore SKIP cleanly when jsdom is absent — `node --test tests/`
//      stays green on a clean checkout and in CI — and run for anyone who has
//      it:
//
//        mkdir /tmp/jsdom && cd /tmp/jsdom && npm i --no-save jsdom
//        NODE_PATH=/tmp/jsdom/node_modules node --test frontend/tests/
//
//      A skipped security test is not a passing one. If you are changing the
//      sanitizer, install jsdom and watch these run.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { domSkip } from './_require-dom.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, '..', 'static');

// markdown.js guards its module-scope `window` access, so it imports under
// plain node. Only the sanitize path needs a DOM.
const { toPlainPreview, renderMarkdown } = await import(pathToFileURL(join(STATIC, 'js', 'markdown.js')).href);

// ---------------------------------------------------------------------------
// 1. Thread-list previews
// ---------------------------------------------------------------------------

test('toPlainPreview strips the markdown a preview would otherwise show', () => {
  const cases = [
    ['```python\nprint(1)\n```', 'print(1)'],
    ['# Heading\n\nbody', 'Heading body'],
    ['**Done**', 'Done'],
    ['*emphasis*', 'emphasis'],
    ['__strong__ and _em_', 'strong and em'],
    ['~~struck~~', 'struck'],
    ['`inline code`', 'inline code'],
    ['> quoted line', 'quoted line'],
    ['- one\n- two', 'one two'],
    ['1. first\n2. second', 'first second'],
    ['- [x] done\n- [ ] todo', 'done todo'],
    ['[label](https://example.com)', 'label'],
    ['![alt text](/media/a.png)', 'alt text'],
    ['---', ''],
    ['| a | b |\n| --- | --- |\n| 1 | 2 |', 'a b 1 2'],
    ['<https://example.com>', 'https://example.com'],
    ['[[doc:12|notes.txt]]', 'notes.txt'],
    ['[[media:/tmp/a.png]]', '\u{1F5BC}\uFE0F'],
    ['[[media:/media/a.png|a red boat]]', 'a red boat'],
    ['[[image:/tmp/a.png]]', '\u{1F5BC}\uFE0F'],
    ['line one\n\nline two', 'line one line two'],
  ];
  for (const [input, want] of cases) {
    assert.equal(toPlainPreview(input), want, `preview of ${JSON.stringify(input)}`);
  }
});

test('toPlainPreview leaves ordinary prose alone', () => {
  assert.equal(toPlainPreview('Deploy finished at 14:05 — 3 files changed.'),
                              'Deploy finished at 14:05 — 3 files changed.');
  // Intraword underscores are NOT emphasis in markdown, and a preview that ate
  // them would rename every identifier the agents talk about.
  assert.equal(toPlainPreview('see snake_case_name in main_module.py'),
                              'see snake_case_name in main_module.py');
});

// Message search shows its excerpts through toPlainPreview (main.js renderSearchResults):
// the server's snippet is a fragment of the raw markdown, with each match wrapped in
// U+E000/U+E001. The reducer must drop the syntax and keep those markers where they are.
test('toPlainPreview cleans a search excerpt and keeps its match markers', () => {
  const O = '\ue000', C = '\ue001';
  assert.equal(toPlainPreview(`…| Valley trail | 24 km | ${O}River${C} Cabin |\n\nThe **Valley trail** follows the ${O}river${C}.`),
    `… Valley trail 24 km ${O}River${C} Cabin The Valley trail follows the ${O}river${C}.`);
  assert.equal(toPlainPreview(`The **${O}river${C} crossing** at km 9`), `The ${O}river${C} crossing at km 9`);
  assert.equal(toPlainPreview(`|---|---:|\n| Lakeside | ${O}river${C} |`), `Lakeside ${O}river${C}`);
  // Literal text survives: spaced asterisks, a URL, HTML-like text (it lands in a text node).
  assert.equal(toPlainPreview(`5 * 3 = 15 by the ${O}river${C}`), `5 * 3 = 15 by the ${O}river${C}`);
  assert.equal(toPlainPreview(`see https://example.org/${O}river${C}-map`), `see https://example.org/${O}river${C}-map`);
  assert.equal(toPlainPreview(`<b>${O}river${C}</b>`), `<b>${O}river${C}</b>`);
});

test('toPlainPreview never returns null/undefined', () => {
  assert.equal(toPlainPreview(null), '');
  assert.equal(toPlainPreview(undefined), '');
  assert.equal(toPlainPreview(''), '');
});

// ---------------------------------------------------------------------------
// 2. The sanitizer (jsdom)
// ---------------------------------------------------------------------------

// createRequire, not `import('jsdom')`: jsdom ships as CommonJS, and require()
// honours NODE_PATH while ESM resolution does not — which is what lets the
// one-liner in the header point at a scratch install outside this repo.
const require = createRequire(import.meta.url);
let jsdom = null;
try { jsdom = require('jsdom'); } catch { /* not installed — tests skip */ }

const dom = { skip: domSkip(jsdom ? false : 'jsdom is not installed (see the header of this file)') };

// ONE window for the whole file, memoised. markdown.js registers its DOMPurify
// hooks once per module (ensureHooks), so a second window would get a
// hook-less sanitizer and the tests below would "pass" against unprotected
// output — the exact failure this test exists to catch.
let _win = null;
async function withDom() {
  if (_win) return _win;
  const { JSDOM } = jsdom;
  // runScripts:'outside-only' is what makes window.eval real — without it the
  // vendored bundles evaluate into nothing and every render silently takes the
  // fail-closed plain-text path, which looks like a passing XSS test.
  const win = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://127.0.0.1:8765/',
    runScripts: 'outside-only',
  }).window;
  // The app loads its sanitizer and parser as vendored globals; do the same.
  const run = (file) => {
    const code = readFileSync(join(STATIC, 'vendor', file), 'utf8');
    win.eval(code);
  };
  run('purify.min.js');
  run('marked.min.js');
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.DOMPurify = win.DOMPurify;
  globalThis.marked = win.marked;
  // markdown.js calls the bare globals `marked` / `DOMPurify` (they are
  // vendored <script> tags in the browser), so both realms have to see them.
  assert.ok(globalThis.DOMPurify, 'purify.min.js did not define DOMPurify');
  assert.ok(globalThis.marked, 'marked.min.js did not define marked');
  _win = win;
  return win;
}

test('sanitizer: no script survives', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('<script>window.pwned = 1</script>hello');
  assert.ok(!/<script/i.test(out), out);
  assert.ok(!/pwned/.test(out) || !/<script/i.test(out));
});

// Raw HTML in agent/tool text is ESCAPED by the renderer (the Control UI does
// the same), so an event handler never becomes an attribute in the first place
// — it is shown as the text it was. Assert the escaping, not the absence of the
// word: `&lt;img … onerror=&quot;…&quot;&gt;` is the correct, inert output.
test('sanitizer: raw HTML is escaped, not parsed', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('<img src="/x.png" onerror="alert(1)">');
  assert.ok(!/<img/i.test(out), out);
  assert.match(out, /&lt;img/);
});

// …and if raw HTML ever does reach the sanitizer (a future renderer change),
// DOMPurify itself must still drop the handler. Sanitize directly to pin that.
test('sanitizer: DOMPurify drops event handlers', { skip: dom.skip }, async () => {
  const win = await withDom();
  const out = win.DOMPurify.sanitize('<img src="/x.png" onerror="alert(1)">');
  assert.ok(!/onerror/i.test(out), out);
});

// M3. Media/doc directives inside a code span are QUOTED text: expanding them
// there would paste an image (or doc card) into someone's quoted JSON/curl
// example — and because the expansion inserts blank lines it also BREAKS the
// backtick span, so the image actually renders. That is how an agent's
// inject-result echoes used to leak pictures into the gateway mirror thread:
// the directive must stay visible as text instead.
test('media directive inside a code span is not expanded', { skip: dom.skip }, async () => {
  await withDom();
  const md = '**Injection Result:**\n`{"content":"I am yours. [[media:/media/685bfa8b.png|I am yours.]]","id":"x"}`';
  const out = renderMarkdown(md);
  assert.ok(!/<img/.test(out), out);
  assert.match(out, /\[\[media:\/media\/685bfa8b\.png/);
  // fenced blocks are equally off-limits
  const fenced = '```\n  1701017 [[media:/media/c2fe4877.png]]\n```';
  assert.ok(!/<img/.test(renderMarkdown(fenced)), fenced);
  // …while a directive in plain prose still renders
  assert.match(renderMarkdown('here [[media:/media/b.png|y]] ok'), /\/media\/b\.png/);
});

// M12. The fence guard has to hold for the WHOLE fence, not just its first
// content line. CODE_SPAN_RE's end-of-fence alternation once used a bare `$`
// under /m, which matches the end of ANY line — so the lazy body stopped after
// line 1 and every later line was treated as prose. The test above only ever
// exercised a one-line fence, which is precisely the case the bug did not hit.
//
// Two consequences are asserted here. The obvious one: quoted directives on
// line 2+ got expanded, so an agent explaining the syntax had its example
// silently rewritten (and an unterminated ```python fence leaked a resolved
// /api/media?path=… for whatever path it quoted). The structural one: expansion
// parks raw HTML behind a placeholder, and restore() substitutes that HTML
// wherever the token landed — inside a fence the token ends up in the copy
// button's data-code attribute, where the `"` in class="doc-card" closes the
// attribute early and a doc-card <a> or an autoplaying <video> becomes a DOM
// child of <button class=code-block-copy>. Nothing escapes into chrome now.
test('directives stay verbatim on every line of a fence, not just the first', { skip: dom.skip }, async () => {
  await withDom();

  const multi = [
    '```',
    'line1 [[media:/media/a.png|first]]',
    'line2 [[media:/media/b.png|second]]',
    'line3 [[doc:someid|quoted-doc.txt]]',
    'line4 [[media:/tmp/fake.mp4|quoted-video]]',
    '```',
  ].join('\n');
  const out = renderMarkdown(multi);
  assert.ok(!/<img/.test(out), out);
  assert.ok(!/<video/.test(out), out);
  assert.ok(!/doc-card/.test(out), out);
  for (const raw of ['[[media:/media/b.png|second]]', '[[doc:someid|quoted-doc.txt]]',
                     '[[media:/tmp/fake.mp4|quoted-video]]']) {
    assert.ok(out.includes(escapeForHtml(raw)), `${raw} was rewritten: ${out}`);
  }
  // The parked-HTML placeholder must never reach the copy button's payload.
  const copy = out.match(/data-code="([^"]*)"/);
  if (copy) {
    assert.ok(!/<(a|video|div)\b/i.test(copy[1]), copy[1]);
    assert.ok(!/doc-card|api\/media/.test(copy[1]), copy[1]);
  }

  // An UNTERMINATED fence runs to end of string, like the backend's \Z — it
  // must not decay to "protects line 1 only".
  const open = '```python\nprint(1)\nx = "[[media:/etc/hostname]]"\n';
  const openOut = renderMarkdown(open);
  assert.ok(!/api\/media/.test(openOut), openOut);
  assert.ok(openOut.includes(escapeForHtml('[[media:/etc/hostname]]')), openOut);

  // Tilde fences take the same path.
  const tilde = '~~~\na [[media:/media/a.png]]\nb [[media:/media/b.png]]\n~~~';
  assert.ok(!/<img/.test(renderMarkdown(tilde)), tilde);

  // …and text AFTER a closed fence is still ordinary prose.
  assert.match(renderMarkdown('```\nq [[media:/media/a.png]]\nr [[media:/media/b.png]]\n```\n\nafter [[media:/media/c.png|cap]] ok'),
               /\/media\/c\.png/);
});

// M13. Collapsing an untagged fence behind a "JSON" <details> on brace-matching
// alone hid ordinary code: a bash block that opens with `{`, a function body
// pasted without its signature, array-shaped output. All of it rendered folded
// and mislabelled. An untagged fence must PARSE as JSON to be treated as JSON;
// a lang-tagged ```json fence still folds on the tag, malformed or not.
test('only real JSON collapses behind the JSON details widget', { skip: dom.skip }, async () => {
  await withDom();
  const fence = (body, lang = '') => `\`\`\`${lang}\n${body}\n\`\`\``;

  // Not JSON, must NOT collapse.
  for (const body of ['{\n  echo hi\n  ls -la\n}', '{\n  return a + b;\n}',
                      '[\n  ok\n  also ok\n]', '{ this is not json }']) {
    const out = renderMarkdown(fence(body));
    assert.ok(!/json-collapse/.test(out), `collapsed non-JSON: ${body}\n${out}`);
  }

  // Real JSON in an untagged fence still collapses.
  assert.match(renderMarkdown(fence('{\n  "a": 1,\n  "b": [2, 3]\n}')), /json-collapse/);
  assert.match(renderMarkdown(fence('[\n  {"a": 1},\n  {"b": 2}\n]')), /json-collapse/);

  // A lang-tagged json fence collapses on the tag alone, even truncated.
  assert.match(renderMarkdown(fence('{ "a": 1,', 'json')), /json-collapse/);

  // A bare scalar is valid JSON but is not an object/array — no widget.
  assert.ok(!/json-collapse/.test(renderMarkdown(fence('42'))));
});

// Fences render their body HTML-escaped; compare against the same encoding.
function escapeForHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
}

// M2. `[/.#?]` in ALLOWED_URI_REGEXP accepted a bare leading '/', which also
// matched the PROTOCOL-RELATIVE form `//host/path` — a message could therefore
// fetch from an arbitrary third-party host (a tracking beacon in a chat).
test('sanitizer: protocol-relative URLs are rejected', { skip: dom.skip }, async () => {
  await withDom();
  for (const md of ['![x](//evil.example/beacon.gif)', '[x](//evil.example/page)']) {
    const out = renderMarkdown(md);
    assert.ok(!/\/\/evil\.example/.test(out), `${md} -> ${out}`);
  }
  // …while ordinary root-relative and absolute URLs still work.
  assert.match(renderMarkdown('![x](/media/a.png)'), /\/media\/a\.png/);
  assert.match(renderMarkdown('[x](https://example.com/a)'), /https:\/\/example\.com\/a/);
});

// L1. ADD_DATA_URI_TAGS lets data: through on img/video/source. That switch is
// per-TAG, not per-TYPE: `data:text/html,<script>…` in an <img src> is still a
// document, and DisPatch copies src into data-full for the lightbox.
test('sanitizer: data: URIs are confined to real media types', { skip: dom.skip }, async () => {
  await withDom();
  const bad = renderMarkdown('![x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)');
  assert.ok(!/data:text\/html/i.test(bad), bad);
  const good = renderMarkdown('![x](data:image/png;base64,iVBORw0KGgo=)');
  assert.match(good, /data:image\/png/);
});

test('sanitizer: javascript: URLs never reach an href', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('[click](javascript:alert(1))');
  assert.ok(!/javascript:/i.test(out), out);
});

test('sanitizer: links open in a new tab with rel=noreferrer', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('[x](https://example.com/)');
  assert.match(out, /rel="noreferrer noopener"/);
  assert.match(out, /target="_blank"/);
});

// ---------------------------------------------------------------------------
// 3. Tables: alignment survives the sanitizer; headers sort and resize
// ---------------------------------------------------------------------------

test('table column alignment and h5/h6 headings survive sanitization', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |');
  assert.match(out, /<th align="center">b<\/th>/, out);
  assert.match(out, /<td align="right">3<\/td>/, out);
  const heads = renderMarkdown('##### five\n###### six');
  assert.match(heads, /<h5>five<\/h5>/, heads);
  assert.match(heads, /<h6>six<\/h6>/, heads);
});

test('enhanceContent makes markdown tables sortable (numeric-aware, blanks last) and resizable', { skip: dom.skip }, async () => {
  const win = await withDom();
  const { enhanceContent } = await import(pathToFileURL(join(STATIC, 'js', 'markdown.js')).href);
  const div = win.document.createElement('div');
  div.innerHTML = renderMarkdown('| name | price |\n|---|---|\n| pear | $1,200 |\n| apple | 95 |\n| fig |  |\n| kiwi | 1,050.5 |');
  win.document.body.appendChild(div);
  enhanceContent(div);
  const table = div.querySelector('table');
  assert.equal(table.parentElement.className, 'table-scroll');
  const ths = Array.from(table.tHead.rows[0].cells);
  assert.equal(ths.length, 2);
  assert.ok(ths.every((th) => th.querySelector('.md-th-resize')), 'each header has a grip');
  const names = () => Array.from(table.tBodies[0].rows).map((r) => r.cells[0].textContent);

  // numeric column: 95 < 1,050.5 < $1,200, blank last
  ths[1].click();
  assert.deepEqual(names(), ['apple', 'kiwi', 'pear', 'fig']);
  assert.equal(ths[1].getAttribute('aria-sort'), 'ascending');
  ths[1].click();
  assert.deepEqual(names(), ['pear', 'kiwi', 'apple', 'fig'], 'descending still keeps the blank last');
  assert.equal(ths[1].getAttribute('aria-sort'), 'descending');
  ths[1].click();
  assert.deepEqual(names(), ['pear', 'apple', 'fig', 'kiwi'], 'third click restores authored order');
  assert.equal(ths[1].getAttribute('aria-sort'), null);

  // text column: locale, case-insensitive; sorting one column clears the other
  ths[0].click();
  assert.deepEqual(names(), ['apple', 'fig', 'kiwi', 'pear']);
  assert.equal(ths[0].getAttribute('aria-sort'), 'ascending');
  assert.equal(ths[1].getAttribute('aria-sort'), null);

  // keyboard: Enter on a focused header sorts too
  ths[0].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(ths[0].getAttribute('aria-sort'), 'descending');

  // resize: a 60px drag on the first grip widens that column by 60px and
  // locks the table to fixed layout; the drag does NOT also sort.
  const grip = ths[0].querySelector('.md-th-resize');
  const ptr = (type, x, target) => target.dispatchEvent(new win.MouseEvent(type, { clientX: x, bubbles: true, button: 0 }));
  ptr('pointerdown', 100, grip);
  ptr('pointermove', 160, win.document);
  ptr('pointerup', 160, win.document);
  assert.equal(table.style.tableLayout, 'fixed');
  // jsdom has no layout, so the locked width is the 40px floor; +60 → 100px.
  assert.equal(ths[0].style.width, '100px');
  assert.equal(table.style.width, '140px', 'table width = sum of column widths');
  grip.click();
  assert.equal(ths[0].getAttribute('aria-sort'), 'descending', 'grip click never sorts');
  assert.ok(!table.classList.contains('is-resizing'));
  div.remove();
});

// ---------------------------------------------------------------------------
// 3. GitHub callouts and code-block chrome
// ---------------------------------------------------------------------------

test('a [!WARNING] blockquote renders as a labelled callout', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('> [!WARNING]\n> This deletes the pool.');
  assert.match(out, /class="md-callout md-callout--warning"/,
    'the callout panel was not produced');
  assert.match(out, /md-callout__label/);
  assert.match(out, /This deletes the pool\./);
  // The marker itself must not survive as text — showing `[!WARNING]` to the
  // reader is the bug this replaces.
  assert.ok(!/\[!WARNING\]/.test(out), `the marker leaked into the output: ${out}`);
});

test('every GitHub callout kind is recognised, case-insensitively', { skip: dom.skip }, async () => {
  await withDom();
  for (const kind of ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']) {
    const out = renderMarkdown(`> [!${kind}]\n> body`);
    assert.match(out, new RegExp(`md-callout--${kind.toLowerCase()}`), kind);
  }
  assert.match(renderMarkdown('> [!note]\n> body'), /md-callout--note/);
});

test('an ordinary blockquote is still a blockquote', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('> just a quote\n> [!NOTE] not on the first line');
  assert.match(out, /<blockquote>/);
  assert.ok(!/md-callout/.test(out), out);
});

test('a bracketed word that is not a callout kind does not become one', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('> [!DANGER]\n> body');
  assert.match(out, /<blockquote>/);
  assert.ok(!/md-callout/.test(out), 'an open-ended marker list would let any '
    + 'bracketed first word silently change how a quote renders');
});

test('a callout cannot be used to inject markup', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('> [!NOTE]\n> <img src=x onerror="alert(1)">');
  // Raw model HTML is ESCAPED, never executed — so the text may still contain
  // the word, but there must be no element carrying it.
  assert.ok(!/<img/i.test(out), out);
  assert.match(out, /&lt;img/);
  const out2 = renderMarkdown('> [!NOTE"><script>x</script>]\n> body');
  assert.ok(!/<script/i.test(out2), out2);
});

test('a code block offers a wrap toggle, and block art does not', { skip: dom.skip }, async () => {
  await withDom();
  const code = renderMarkdown('```python\nprint("a very long line")\n```');
  assert.match(code, /class="code-block-wrap"/, 'no wrap toggle on a code block');
  assert.match(code, /aria-pressed="false"/,
    'the toggle shipped without its pressed state — DOMPurify drops any '
    + 'attribute missing from ALLOWED_ATTR, and a button whose state never '
    + 'survives sanitization lies to a screen reader forever');
  assert.match(code, /class="code-block-lang[^"]*">python</);
});

test('the wrap toggle survives sanitization with its state intact', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('```\nplain\n```');
  const win = await withDom();
  const div = win.document.createElement('div');
  div.innerHTML = out;
  const btn = div.querySelector('.code-block-wrap');
  assert.ok(btn, 'the wrap button did not survive the sanitizer');
  assert.equal(btn.getAttribute('aria-pressed'), 'false');
});

test('the thread-list preview drops a callout marker too', () => {
  // The bubble renders `> [!WARNING]` as a panel; if the preview still shows
  // the marker, the thread list is the one place still displaying the syntax.
  assert.equal(toPlainPreview('> [!WARNING]\n> Deploying this restarts it.'),
    'Deploying this restarts it.');
  assert.equal(toPlainPreview('> [!NOTE] label on the same line\n> body'),
    'label on the same line body');
  assert.equal(toPlainPreview('> a plain quote'), 'a plain quote');
});

// ---------------------------------------------------------------------------
// 4. Local viewer: bare paths, [[view:]] cards, local markdown links
//     (design: docs/design/2026-09-03-local-viewer-design.md §4.2)
//
// The affordance is UNLOCKED-ONLY. `noLocal` is the client half of that gate
// (the server 403s the viewer routes for a decoy independently): with it set,
// nothing here may produce a link, a card, or a navigable href — a local path
// left as `<a href="/var/x">` would navigate the app's own origin.
// ---------------------------------------------------------------------------

test('a bare local path becomes a file link', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('see /var/home/user/site/index.html now');
  assert.match(out, /class="markdown-file-link"/, out);
  assert.match(out, /data-file-path="\/var\/home\/user\/site\/index\.html"/, out);
  assert.match(out, /<code>\/var\/home\/user\/site\/index\.html<\/code>/, out);

  // every documented root spelling
  for (const [src, want] of [
    ['~/reports/x.md', '~/reports/x.md'],
    ['file:///tmp/a.log', '/tmp/a.log'],
    ['/home/user/notes.txt', '/home/user/notes.txt'],
    ['/mnt/backup/x', '/mnt/backup/x'],
    ['/opt/thing/y', '/opt/thing/y'],
    ['/srv/www/z', '/srv/www/z'],
    ['/run/media/user/stick', '/run/media/user/stick'],
    ['/Users/user/a.md', '/Users/user/a.md'],
    ['/root/x', '/root/x'],
    ['~/Projects/foo/', '~/Projects/foo/'],   // a directory keeps its slash
  ]) {
    const o = renderMarkdown(`open ${src} please`);
    assert.match(o, new RegExp(`data-file-path="${want.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"`),
      `${src} -> ${o}`);
  }

  // a line/column suffix travels as data-file-line, like a code-span link
  const lined = renderMarkdown('crash at /var/home/user/app/main.py:412');
  assert.match(lined, /data-file-path="\/var\/home\/user\/app\/main\.py"/, lined);
  assert.match(lined, /data-file-line="412"/, lined);
});

test('trailing sentence punctuation is not part of a bare path', { skip: dom.skip }, async () => {
  await withDom();
  for (const [src, want] of [
    ['open /var/log/syslog.', '/var/log/syslog'],
    ['open /var/log/syslog,', '/var/log/syslog'],
    ['open /var/log/syslog!', '/var/log/syslog'],
    ['(see /var/log/syslog)', '/var/log/syslog'],
    ['"~/a/b.md"', '~/a/b.md'],
  ]) {
    const o = renderMarkdown(src);
    assert.match(o, new RegExp(`data-file-path="${want.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"`),
      `${src} -> ${o}`);
  }
});

test('app URLs and paths inside a URL are never linkified', { skip: dom.skip }, async () => {
  await withDom();
  for (const src of ['GET /api/health returns ok', 'the picture /media/abc123.png',
                     '/static/js/main.js is the bundle',
                     'https://example.com/var/home/x is a website']) {
    const out = renderMarkdown(src);
    assert.ok(!/markdown-file-link/.test(out), `${src} -> ${out}`);
  }
});

test('bare paths inside a fence stay literal', { skip: dom.skip }, async () => {
  await withDom();
  const fenced = '```\ncp /var/home/user/a.txt ~/b.txt\n/var/log/syslog\n```';
  const out = renderMarkdown(fenced);
  assert.ok(!/markdown-file-link/.test(out), out);
  assert.match(out, /\/var\/home\/user\/a\.txt/);
});

test('a rooted directory in a code span becomes a file link', { skip: dom.skip }, async () => {
  await withDom();
  for (const dir of ['~/Projects/dispatch-chat/', '/var/log', '~/Projects', '/var/home/user/site/']) {
    const out = renderMarkdown(`look in \`${dir}\``);
    assert.match(out, /class="markdown-file-link"/, `${dir} -> ${out}`);
    assert.match(out, new RegExp(`data-file-path="${dir.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"`), out);
  }
  // a bare root is not a directory reference, and app paths never are
  for (const notDir of ['/var', '~', '/api/health', '/media/x']) {
    const out = renderMarkdown(`look in \`${notDir}\``);
    assert.ok(!/markdown-file-link/.test(out), `${notDir} -> ${out}`);
  }
});

test('[[view:path|label]] renders a viewer card', { skip: dom.skip }, async () => {
  await withDom();
  const out = renderMarkdown('[[view:/var/home/user/report.html|The report]]');
  assert.match(out, /class="doc-card view-card"/, out);
  // The eye glyph is a CSS `mask-image` icon now (2026-09-18 sweep), not the
  // 👁 emoji — an inline <svg> would just be stripped by DOMPurify's
  // ALLOWED_TAGS (deliberately no svg/path there), so the span stays empty
  // sanitizer-safe markup and app.css draws the icon.
  assert.match(out, /class="md-doc-icon eye-icon" aria-hidden="true"><\/span>/, out);
  assert.match(out, /class="markdown-file-link doc-link" data-file-path="\/var\/home\/user\/report\.html"/, out);
  assert.match(out, />The report</, out);
  // no href at all — a viewer card is not navigable markup
  assert.ok(!/view-card[\s\S]*?<a[^>]*href/.test(out), out);
  // …and it is not a thumbnail, so it must not claim a full-resolution original
  assert.ok(!/data-full/.test(out), out);

  // the label defaults to the ~-shortened path
  const bare = renderMarkdown('[[view:/var/home/user/report.html]]');
  assert.match(bare, /data-file-path="\/var\/home\/user\/report\.html"/, bare);
  assert.match(bare, />~\/report\.html</, bare);
});

test('[[view:]] inside backticks stays literal', { skip: dom.skip }, async () => {
  await withDom();
  const span = renderMarkdown('write `[[view:/var/x.html|x]]` to link it');
  assert.ok(!/doc-card/.test(span), span);
  assert.match(span, /\[\[view:\/var\/x\.html\|x\]\]/, span);
  const fence = renderMarkdown('```\n[[view:/var/x.html|x]]\n```');
  assert.ok(!/doc-card/.test(fence), fence);
});

test('a markdown link whose href is a local path becomes a file link', { skip: dom.skip }, async () => {
  await withDom();
  for (const [src, want] of [
    ['[the report](~/x.md)', '~/x.md'],
    ['[a](/var/home/user/y.txt)', '/var/home/user/y.txt'],
    ['[b](file:///tmp/z.log)', '/tmp/z.log'],
  ]) {
    const out = renderMarkdown(src);
    assert.match(out, new RegExp(`data-file-path="${want.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"`),
      `${src} -> ${out}`);
    assert.ok(!/<a[^>]*href/.test(out), `${src} kept a navigable href: ${out}`);
  }
  // ordinary links are untouched
  assert.match(renderMarkdown('[c](https://example.com/)'), /href="https:\/\/example\.com\/"/);
  // …and an app-relative link stays a link
  assert.match(renderMarkdown('[d](/api/files/1/download)'), /href="\/api\/files\/1\/download"/);
});

test('noLocal suppresses every local affordance', { skip: dom.skip }, async () => {
  await withDom();
  const cases = [
    'see /var/home/user/site/index.html now',
    '[[view:/var/home/user/report.html|The report]]',
    '[the report](~/x.md)',
    'look in `~/Projects/dispatch-chat/`',
    'crash at `/var/home/user/app/main.py:412`',
  ];
  for (const md of cases) {
    const out = renderMarkdown(md, { noLocal: true });
    assert.ok(!/markdown-file-link/.test(out), `${md} -> ${out}`);
    assert.ok(!/data-file-path/.test(out), `${md} -> ${out}`);
    assert.ok(!/doc-card/.test(out), `${md} -> ${out}`);
  }
  // the directive degrades to its label, not to raw syntax
  const card = renderMarkdown('[[view:/var/home/user/report.html|The report]]', { noLocal: true });
  assert.ok(!/\[\[view:/.test(card), card);
  assert.match(card, /The report/, card);
  // a local markdown link keeps its words and loses its href
  const link = renderMarkdown('[the report](~/x.md)', { noLocal: true });
  assert.ok(!/href/.test(link), link);
  assert.match(link, /the report/, link);
  // and the ordinary affordances are unaffected
  assert.match(renderMarkdown('[c](https://example.com/)', { noLocal: true }), /href="https:\/\/example\.com\/"/);
});

test('enhanceContent rewrites a local href, and removes it under noLocal', { skip: dom.skip }, async () => {
  const win = await withDom();
  const { enhanceContent } = await import(pathToFileURL(join(STATIC, 'js', 'markdown.js')).href);

  const div = win.document.createElement('div');
  div.innerHTML = '<p><a href="/var/home/user/a.md">a</a> <a href="/api/files/1/raw">keep</a></p>';
  win.document.body.appendChild(div);
  enhanceContent(div);
  const a = div.querySelector('a[data-file-path]');
  assert.ok(a, `no file link produced: ${div.innerHTML}`);
  assert.equal(a.getAttribute('data-file-path'), '/var/home/user/a.md');
  assert.equal(a.getAttribute('href'), null, 'a local path must not stay navigable');
  assert.ok(a.classList.contains('markdown-file-link'));
  assert.equal(div.querySelector('a[href="/api/files/1/raw"]')?.tagName, 'A', 'app links untouched');
  div.remove();

  const safe = win.document.createElement('div');
  safe.innerHTML = '<p><a href="/var/home/user/a.md">a</a><a class="markdown-file-link" data-file-path="~/b.md">b</a></p>';
  win.document.body.appendChild(safe);
  enhanceContent(safe, { noLocal: true });
  assert.equal(safe.querySelector('a[href^="/var/"]'), null, safe.innerHTML);
  assert.equal(safe.querySelector('[data-file-path]'), null, safe.innerHTML);
  assert.match(safe.textContent, /a/);
  assert.match(safe.textContent, /b/);
  safe.remove();
});

test('the thread preview shows a [[view:]] label, never the syntax', () => {
  assert.equal(toPlainPreview('[[view:/var/home/user/report.html|The report]]'), 'The report');
  assert.equal(toPlainPreview('[[view:/var/home/user/report.html]]'), '/var/home/user/report.html');
  assert.equal(toPlainPreview('here [[view:~/a.md|notes]] ok'), 'here notes ok');
});

// ---------------------------------------------------------------------------
// 3. Loopback links, retargeted at the reading device
// ---------------------------------------------------------------------------
// Agents write `http://127.0.0.1:8777/` because that is the address on the box.
// Read the same chat on a phone over the tailnet and 127.0.0.1 is the PHONE, so
// the link opens a tab that connects to nothing. Every one of these is about
// which links may be moved and which must be left exactly as written.

const { retargetLoopbackHref } = await import(pathToFileURL(join(STATIC, 'js', 'markdown.js')).href);

test('a loopback host becomes the host the reader reached the app on', () => {
  for (const [href, want] of [
    ['http://127.0.0.1:8777/', 'http://homeserver:8777/'],
    ['http://localhost:8099/a/b?x=1#f', 'http://homeserver:8099/a/b?x=1#f'],
    ['http://0.0.0.0:8765/', 'http://homeserver:8765/'],
    ['http://127.0.1.1:9000/', 'http://homeserver:9000/'],
    ['https://localhost:8443/panel', 'https://homeserver:8443/panel'],
  ]) {
    assert.equal(retargetLoopbackHref(href, 'homeserver'), want, href);
  }
});

test('the port, path, query, fragment and scheme all survive the move', () => {
  assert.equal(
    retargetLoopbackHref('http://127.0.0.1:1234/v1/models?q=a%20b#top', 'homeserver.example.ts.net'),
    'http://homeserver.example.ts.net:1234/v1/models?q=a%20b#top');
});

test('anything that is not a loopback http(s) URL is left alone', () => {
  for (const href of [
    'http://192.0.2.10:8700/',         // a different machine — we cannot name it
    'http://203.0.113.8:8080/',        // some other host, already addressable
    'https://example.com/',
    'mailto:someone@example.com',
    'ftp://127.0.0.1/x',               // loopback, but not a scheme we retarget
    '/api/threads',                    // our own route, relative
    '#section',
    '',
    'not a url',
  ]) {
    assert.equal(retargetLoopbackHref(href, 'homeserver'), null, href);
  }
});

test('with no better host to offer, nothing is rewritten', () => {
  // retargetHost() returns null when the reader IS on the box; every call site
  // is gated on that, and the rewriter refuses a falsy host on its own too.
  assert.equal(retargetLoopbackHref('http://127.0.0.1:8777/', null), null);
  assert.equal(retargetLoopbackHref('http://127.0.0.1:8777/', ''), null);
});

test('rewriting is idempotent — a moved link has no loopback host left', () => {
  const once = retargetLoopbackHref('http://127.0.0.1:8777/x', 'homeserver');
  assert.equal(retargetLoopbackHref(once, 'homeserver'), null);
});

test('the plain-text user bubble retargets too, not just rendered markdown', () => {
  // A pasted `http://127.0.0.1:8765/` is exactly as dead on a phone as an
  // agent's, and the user path does not go through enhanceContent — so it has
  // to call the retargeter itself. A silent removal here would look like
  // "only some links get fixed", which is worse than none of them.
  const MAIN = readFileSync(join(STATIC, 'js', 'main.js'), 'utf8');
  assert.match(MAIN, /linkifyPlain\(text\)[\s\S]{0,120}retargetLinks\(bubble\)/,
    'main.js no longer retargets links in the plain-text (user) bubble');
});

// ---------------------------------------------------------------------------
// 4. Quoted speech (needs a DOM — markSpeech walks and splits Text nodes)
// ---------------------------------------------------------------------------
// The colouring itself is one CSS rule; everything worth testing is about
// WHERE it refuses to fire. A JSON blob in a code block is the case that
// matters most: it is nothing but quote marks, and none of them are speech.

const { markSpeech } = await import(pathToFileURL(join(STATIC, 'js', 'markdown.js')).href);

function speechOf(html) {
  const { JSDOM } = jsdom;
  const d = new JSDOM(`<div id="c">${html}</div>`);
  const c = d.window.document.getElementById('c');
  markSpeech(c);
  return [...c.querySelectorAll('.md-speech')].map((s) => s.textContent);
}

test('a plain quotation is marked, quote marks included', dom, () => {
  assert.deepEqual(speechOf('<p>She said "hello there" and left.</p>'),
    ['"hello there"']);
});

test('curly quotes count too', dom, () => {
  assert.deepEqual(speechOf('<p>He answered “not yet”.</p>'), ['“not yet”']);
});

test('two quotations in one paragraph are two marks', dom, () => {
  assert.deepEqual(speechOf('<p>"first" then "second"</p>'), ['"first"', '"second"']);
});

test('a quotation spans inline markup instead of giving up', dom, () => {
  // Three pieces of one quotation. Colour-only styling makes them read as one.
  assert.deepEqual(speechOf('<p>"he said <strong>run</strong> now"</p>').join(''),
    '"he said run now"');
});

test('code, pre and kbd are left completely alone', dom, () => {
  assert.deepEqual(speechOf('<p><code>{"a": "b"}</code></p>'), []);
  assert.deepEqual(speechOf('<pre><code>x = "y"</code></pre>'), []);
  assert.deepEqual(speechOf('<p><kbd>"q"</kbd></p>'), []);
});

test('a quote mark inside code does not pair with one in the prose', dom, () => {
  // The dangerous shape: the code span is skipped, so the two surviving quote
  // marks must NOT find each other across it.
  assert.deepEqual(speechOf('<p>set <code>a="b"</code> then "real speech" ok</p>'),
    ['"real speech"']);
});

test('link text and callout labels keep their own colour', dom, () => {
  assert.deepEqual(speechOf('<p><a href="https://example.com">"docs"</a></p>'), []);
  assert.deepEqual(
    speechOf('<div class="md-callout"><p class="md-callout__label">"Warning"</p></div>'), []);
});

test('a quotation never crosses a block boundary or a <br>', dom, () => {
  assert.deepEqual(speechOf('<p>opens "here</p><p>closes" there</p>'), []);
  assert.deepEqual(speechOf('<p>opens "here<br>closes" there</p>'), []);
});

test('an unclosed quote is a stray character, not a quotation', dom, () => {
  assert.deepEqual(speechOf('<p>the 6" pipe fits</p>'), []);
});

test('two quote marks with only spaces between them are not a quotation', dom, () => {
  assert.deepEqual(speechOf('<p>a "   " b</p>'), []);
});

test('marking twice does not nest or double-wrap', dom, () => {
  const { JSDOM } = jsdom;
  const d = new JSDOM('<div id="c"><p>She said "hello" twice.</p></div>');
  const c = d.window.document.getElementById('c');
  markSpeech(c);
  markSpeech(c);
  assert.equal(c.querySelectorAll('.md-speech').length, 1);
  assert.equal(c.textContent, 'She said "hello" twice.');
});

test('the text of the message is never changed, only wrapped', dom, () => {
  const { JSDOM } = jsdom;
  const src = 'A "quoted" bit, <strong>bold</strong>, and a 6" pipe.';
  const d = new JSDOM(`<div id="c"><p>${src}</p></div>`);
  const c = d.window.document.getElementById('c');
  const before = c.textContent;
  markSpeech(c);
  assert.equal(c.textContent, before);
});

// ---------------------------------------------------------------------------
// 5. The markdown models actually write
// ---------------------------------------------------------------------------
// Measured against the live renderer before any of this existed: `[^1]` showed
// as literal text with the definition line as a stray paragraph, every `$…$`
// showed its own LaTeX source, `\(a \ne b\)` arrived mangled as `(a \ne b)`
// because markdown read `\(` as an escaped parenthesis, and `H~2~O` rendered
// as a STRUCK-THROUGH 2 — GFM reads a single tilde as strikethrough, so a
// chemical formula came out looking retracted.

const stripTags = (html) => html.replace(/<[^>]*>/g, '');

// These six call renderMarkdown(), which needs marked and DOMPurify — so they
// need the DOM the rest of this file's section 2 declares. They never said so,
// and without jsdom they did not SKIP, they FAILED: renderMarkdown used to
// throw a bare ReferenceError on `window`, and once that was fixed to degrade
// gracefully it returned escaped plain text that these assertions then
// rejected. Either way they were red on any machine without the dev
// dependency, including CI. Same gate as their neighbours.

test('LaTeX commands become the Unicode they stand for', { skip: dom.skip }, () => {
  const html = renderMarkdown('The error is $\\pm 0.5$ and $\\alpha \\approx 0.7$, so $x \\rightarrow y$.');
  const text = stripTags(html);
  assert.match(text, /± 0\.5/);
  assert.match(text, /α ≈ 0\.7/);
  assert.match(text, /x → y/);
  assert.doesNotMatch(text, /\\/, 'a backslash command survived');
  assert.doesNotMatch(text, /\$/, 'a maths delimiter survived');
});

test('the \\( \\) form is read before markdown calls it an escaped paren', { skip: dom.skip }, () => {
  assert.match(stripTags(renderMarkdown('Also written \\(a \\ne b\\) here.')), /a ≠ b/);
});

test('scripts and fractions reduce to Unicode', { skip: dom.skip }, () => {
  const text = stripTags(renderMarkdown('$x^{2}$ and $H_2O$ and $\\frac{a}{b}$ and $\\frac{x+1}{2}$'));
  assert.match(text, /x²/);
  assert.match(text, /H₂O/);
  assert.match(text, /a\/b/);
  assert.match(text, /\(x\+1\)\/2/, 'a compound numerator lost its brackets');
});

test('MONEY IS NOT MATHS — the case that must never regress', () => {
  for (const src of ['It costs $5 and then $10 total.', 'From $5 - $10 depending.',
    'Budget: $55/mo for the plan.']) {
    assert.equal(stripTags(renderMarkdown(src)).trim(), src,
      `rewrote a sentence about money: ${src}`);
  }
});

test('LaTeX with no Unicode equivalent is left exactly as written', () => {
  assert.match(stripTags(renderMarkdown('Unsupported $\\iiint_V f$ stays put.')), /\\iiint/);
});

test('maths inside code is source, and stays source', { skip: dom.skip }, () => {
  assert.match(renderMarkdown('In code: `$\\alpha$` stays raw.'), /<code>\$\\alpha\$<\/code>/);
});

test('a footnote renders as a marker plus a list, not as its own plumbing', { skip: dom.skip }, () => {
  const html = renderMarkdown('Claim.[^1]\n\n[^1]: The source, [linked](https://example.com).');
  assert.match(html, /<sup class="md-fn-ref"[^>]*>1<\/sup>/);
  assert.match(html, /<div class="md-footnotes"><ol><li>/);
  assert.doesNotMatch(stripTags(html), /\[\^1\]/, 'the raw footnote syntax is still visible');
  // The tooltip cannot render markdown, so it carries the plain text.
  assert.match(html, /title="The source, linked\."/);
});

test('a footnote marker with no definition stays prose', () => {
  assert.match(stripTags(renderMarkdown('A marker with no note [^9] here.')), /\[\^9\]/);
});

test('H~2~O is a subscript, not a retraction', { skip: dom.skip }, () => {
  const html = renderMarkdown('H~2~O and x^2^ and ~~struck~~');
  assert.match(html, /H<sub>2<\/sub>O/);
  assert.match(html, /x<sup>2<\/sup>/);
  assert.match(html, /<s>struck<\/s>/, 'double-tilde strikethrough was captured by the new rule');
});

// --- parenthetical asides ---------------------------------------------------

function parensOf(html) {
  const { JSDOM } = jsdom;
  const d = new JSDOM(`<div id="c">${html}</div>`);
  const c = d.window.document.getElementById('c');
  markSpeech(c);           // speech runs first in enhanceContent
  markParens(c);
  return [...c.querySelectorAll('.md-paren')].map((s) => s.textContent);
}

const { markParens } = await import(pathToFileURL(join(STATIC, 'js', 'markdown.js')).href);

test('a parenthetical aside is marked', dom, () => {
  assert.deepEqual(parensOf('<p>The run finished (about 12 minutes) and passed.</p>'),
    ['(about 12 minutes)']);
});

test('inline list markers and bare values are not asides', dom, () => {
  // `(1)`, `(a)`, `(i)` are markers people write in prose; `(42)`, `(3 + 4)`
  // and `(2026-09-10)` are values. None of them is an aside.
  assert.deepEqual(parensOf('<p>Item (1) and option (a) and (i) and (42) and (3 + 4).</p>'), []);
  assert.deepEqual(parensOf('<p>Shipped (2026-09-10) today.</p>'), []);
});

test('a single token in brackets is not an aside', dom, () => {
  // `(x+1)` came out muted inside `$\\frac{x+1}{2}$` on the first cut — a
  // formula that read as a rendering fault. An aside is prose, so it has to be
  // more than one word.
  assert.deepEqual(parensOf('<p>Use (x+1)/2 and call retargetLinks(container) on (v2).</p>'), []);
});

test('code, links and quotations keep parentheses to themselves', dom, () => {
  assert.deepEqual(parensOf('<p><code>fn(some arg)</code></p>'), []);
  assert.deepEqual(parensOf('<p><a href="https://example.com">docs (v2)</a></p>'), []);
  // Inside a quotation the speech colour already applies; a second one on top
  // would read as a rendering fault.
  assert.deepEqual(parensOf('<p>She said "the run (mostly judge) was clean" today.</p>'), []);
});

test('an aside never crosses a line or a block', dom, () => {
  assert.deepEqual(parensOf('<p>opens (here</p><p>closes) there</p>'), []);
});
