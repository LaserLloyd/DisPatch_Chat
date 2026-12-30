// Trusted Types groundwork (2026-12 UI round, stage S5).
//
// The shell is served with `Content-Security-Policy-Report-Only: require-trusted-types-for
// 'script'; trusted-types dispatch-html dompurify` (backend/app/main.py). These checks keep
// the HTML writes on the one door, js/trusted-html.js, so that enforcing the policy later
// is a header change and not a hunt:
//
//   * no module writes innerHTML / outerHTML / insertAdjacentHTML itself, except the known
//     ones listed below with the reason they are still open;
//   * a clearing write is replaceChildren(), not innerHTML = '';
//   * the policy's name is the one the header allows.
//
// Run: node --test frontend/tests/trusted-types.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, '..', 'static');
const JS = join(STATIC, 'js');
const BACKEND = readFileSync(join(HERE, '..', '..', 'backend', 'app', 'main.py'), 'utf8');

// Still open, each with its reason (docs/design/trusted-types.md lists what enforcing needs):
const KNOWN = {
  // tHtml(): translated strings with markup; i18n.js is imported by 45 modules.
  'i18n.js': 1,
};
const SINK = /\.innerHTML\s*=(?!=)|\.outerHTML\s*=(?!=)|\.insertAdjacentHTML\(|\bdocument\.write(?:ln)?\(|\.srcdoc\s*=(?!=)|createContextualFragment\(|setHTMLUnsafe\(|parseFromString\(/g;
// Who may write HTML through the door, and how often: each call's argument is sanitized
// markdown (renderMarkdown / render), the kit's UIComponents.markdown.html (sanitised there),
// linkifyPlain or tHtml output (escaped), highlight.js
// output, or a template whose variables are escaped (clients.js). A new call changes a count
// here, which is the moment to check what it feeds in.
const DOOR_CALLS = {
  'clients.js': 6, 'main.js': 8, 'markdown.js': 3, 'text-style.js': 1, 'viewer.js': 1, 'voice-heard.js': 2,
};

function code(src) {
  // drop line and block comments so a comment that names a sink is not counted
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

test('every HTML write goes through js/trusted-html.js', () => {
  const found = {};
  for (const f of readdirSync(JS).filter((n) => n.endsWith('.js') && n !== 'trusted-html.js')) {
    const n = (code(readFileSync(join(JS, f), 'utf8')).match(SINK) || []).length;
    if (n) found[f] = n;
  }
  assert.deepEqual(found, KNOWN, 'a raw HTML sink outside the known list: use setHTML / insertHTML or replaceChildren()');
});

test('the HTML door has a fixed set of callers', () => {
  const calls = {};
  for (const f of readdirSync(JS).filter((n) => n.endsWith('.js') && n !== 'trusted-html.js')) {
    const n = (readFileSync(join(JS, f), 'utf8').match(/\b(?:setHTML|insertHTML)\(/g) || []).length;
    if (n) calls[f] = n;
  }
  assert.deepEqual(calls, DOOR_CALLS);
  assert.doesNotMatch(readFileSync(join(JS, 'trusted-html.js'), 'utf8'), /export function trustedHTML/,
    'the raw string -> TrustedHTML step stays private to the module');
});

test('clearing a node is replaceChildren(), not innerHTML = \'\'', () => {
  for (const f of readdirSync(JS).filter((n) => n.endsWith('.js'))) {
    assert.doesNotMatch(code(readFileSync(join(JS, f), 'utf8')), /\.innerHTML\s*=\s*(''|"")/, f);
  }
});

test('the policy name matches the header, and the header is report-only', () => {
  const mod = readFileSync(join(JS, 'trusted-html.js'), 'utf8');
  assert.match(mod, /createPolicy\('dispatch-html', \{ createHTML: \(s\) => s \}\)/);
  assert.match(BACKEND, /SHELL_TRUSTED_TYPES = "require-trusted-types-for 'script'; trusted-types dispatch-html dompurify"/);
  assert.match(BACKEND, /"Content-Security-Policy-Report-Only", SHELL_TRUSTED_TYPES/);
  assert.doesNotMatch(BACKEND, /"Content-Security-Policy", SHELL_TRUSTED_TYPES/, 'enforcing is a later, separate step');
});
