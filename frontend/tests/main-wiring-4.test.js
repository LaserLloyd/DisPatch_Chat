// main.js wiring that 4.0 changed: role words, the No-Image Mode ratchet on the rail, and the
// first-password form. Source checks (main.js boots a whole app, so these pin the call sites).
//
// Run: node --test frontend/tests/

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const MAIN = readFileSync(join(HERE, '..', 'static', 'js', 'main.js'), 'utf8');

test('4.0 sends no "owner" role: main.js never compares with it or falls back to it', () => {
  assert.doesNotMatch(MAIN, /state\.role === 'owner'/);
  assert.doesNotMatch(MAIN, /state\.role \|\| 'owner'/);
});

test('a pinned No-Image Mode button keeps the same ratchet as the Settings row', () => {
  const at = MAIN.indexOf("renderPinnedRail(document.getElementById('gear-row')");
  assert.ok(at > 0);
  assert.match(MAIN.slice(at, at + 400), /locked: nimLocked\(\)/);
});

test('the first password asks for the PIN this Admin signs in with (install PIN for the main Admin, else its own)', () => {
  assert.match(MAIN, /needsPin: accountChoice === 'pw_set' && \(ownerAccountView\(\) \? a\.pinSet : selfHasPin\(\)\)/);
  assert.match(MAIN, /const selfHasPin = \(\) => \/pin\/\.test\(selfCredential\(\)\);/);
  const fn = MAIN.slice(MAIN.indexOf('function selfCredential()'), MAIN.indexOf('function selfCredential()') + 300);
  assert.match(fn, /String\(me\.credential/);
});

test('a profile with no credential sets its first PIN without a "current" one', () => {
  assert.match(MAIN, /out\.push\(selfCredential\(\) === 'none' \? 'my_pin_set' : 'my_pin'\);/);
  assert.match(MAIN, /const needCurrent = accountChoice !== 'pin_set' && accountChoice !== 'my_pin_set';/);
  assert.match(MAIN, /accountChoice !== 'pin_set' && accountChoice !== 'my_pin_set' && !cur/);
  assert.match(MAIN, /selfCredential\(\) === 'none' \? 'acct\.status_no_pin' : 'acct\.status_member'/);
});

test('Settings shell: voice status bar, connections overview, characters reactions drawer and hook deps are wired', () => {
  // The band says what is true while the add-on does not run (voice-absent.js voiceBand); none once it runs.
  assert.match(MAIN, /const next = voiceBand\(currentVoiceState\(\)\);/);
  assert.doesNotMatch(MAIN, /voicebar\.found/);
  assert.match(MAIN, /import\('\.\/cxn-overview\.js\?v=3'\)/);
  assert.match(MAIN, /ov\.mountCxnOverview\(pane, \{[\s\S]*?voiceState: \(\) => currentVoiceState\(\)/);
  assert.match(MAIN, /pane, isProtected: !!state\.auth\.protected, mountSchema: \(el\) => mountSchemaHosts\(el\)/);
  assert.match(MAIN, /mountReactions: \(h\) => mountReactionManager\(h\), unmountReactions: \(\) => unmountReactionManager\(\)/);
  assert.match(MAIN, /canManageReactions: canAdmin\(\)/);
  assert.doesNotMatch(MAIN, /chars-reactions/);
  assert.match(MAIN, /runSectionHooks\(id, pane, \{[^}]*admin: canAdmin\(\), openTab/);
});
