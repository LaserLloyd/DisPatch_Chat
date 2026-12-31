// Approval cards: an agent asks before it uses a tool, and a person answers here.
//
// The server emits an `approval_request` event (and a `task.approval` frame) whenever a tool
// call needs a person. Destructive tools - a shell, a file writer, anything that sends, posts,
// deletes or creates - ask EVERY time and only offer "once": the card hides "for this task"
// when the request's `scopes` do not include it, and the server refuses it anyway.
//
// The card is ThemeForge's (UIComponents.approvals, with UIComponents.diff for a changed file);
// this module says what a request is about in the kit's words. What the agent wants to do comes
// from the event's `input`, already redacted by the server, or from the short `args_summary` of
// an approval row when there is no event. The kit shows all of it as text, never as markup.
//
// Pure DOM, no network: the caller passes `onAnswer(decision, scope, reason)`.

import { el } from './util.js?v=25';
import { t } from './i18n.js?v=5';

/** Normalise a server approval (an `approvals` row, or a `task.approval` frame) for rendering. */
export function approvalView(a) {
  const scopes = Array.isArray(a && a.scopes) && a.scopes.length ? a.scopes : ['once'];
  const state = a && (a.state || a.decision) ? String(a.state || a.decision) : 'pending';
  const id = String((a && (a.request_id || a.id)) || '');
  const args = String((a && (a.args_summary ?? a.args)) || '');
  // The result is itself a valid input (idempotent): the card re-normalises what the model stores.
  return {
    id, request_id: id,
    tool: String((a && (a.tool || a.tool_name)) || ''),
    args, args_summary: args,
    input: a && a.input && typeof a.input === 'object' && Object.keys(a.input).length ? a.input : null,
    scopes,
    canTask: scopes.includes('task'),
    state: ['pending', 'allow', 'deny', 'expired'].includes(state) ? state : 'pending',
    scope: a && a.scope ? String(a.scope) : '',
    decided_by: (a && a.decided_by) || '',
    decided_at: (a && a.decided_at) || '',
    expires: (a && a.expires) || null,
  };
}

// ---- what a request is about ----

const isText = (v) => typeof v === 'string';
const PATCH = /^(?:@@|--- |diff --git |\*\*\* (?:Begin|Update|Add|Delete) )/m;
const PATHS = ['file_path', 'notebook_path', 'path'];

// One changed place of a file, as a patch without line numbers: where in the file it is, is not known.
function placePatch(before, after) {
  const { compare, patchOf } = window.UIComponents.diff.sums;
  // Both end in the middle of the file: that neither has a line break at its end says nothing.
  const cut = before && after && !before.endsWith('\n') && !after.endsWith('\n') ? '\n' : '';
  return patchOf([compare(before + cut, after + cut, {})]).split('\n').slice(2, -1).map((l) => l.replace(/^@@ .*? @@/, '@@')).join('\n');
}

/** The arguments of a tool call in the kit's words: { command, target, diff, args }. Whatever has
 *  no place of its own stays in `args`, so nothing the agent asked for is left out. */
export function askedFor(view) {
  let input = view.input;
  if (!input) {
    try { input = JSON.parse(view.args); } catch { /* a text, or a summary that was cut */ }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { args: view.args };
  }
  const rest = { ...input }, out = {};
  const take = (names) => {
    const name = names.find((n) => isText(rest[n]));
    if (name === undefined) return undefined;
    const v = rest[name];
    delete rest[name];
    return v;
  };
  out.command = take(['command']);
  out.target = take(PATHS);
  const title = out.target || '';
  const places = Array.isArray(rest.edits) && rest.edits.length && rest.edits.every((e) => e && isText(e.old_string) && isText(e.new_string))
    ? rest.edits : isText(rest.old_string) && isText(rest.new_string) ? [rest] : null;
  if (places) {
    out.diff = { patch: [`--- ${title}`, `+++ ${title}`, ...places.map((e) => placePatch(e.old_string, e.new_string))].join('\n') };
    if (places.some((e) => e.replace_all)) rest.replace_all = true;
    for (const k of ['old_string', 'new_string', 'edits']) delete rest[k];
  } else if (title && isText(rest.content)) {
    out.diff = { before: '', after: take(['content']), title };
  } else {
    const name = ['patch', 'diff'].find((k) => isText(rest[k]) && PATCH.test(rest[k]));
    if (name) out.diff = { patch: take([name]) };
  }
  if (out.diff && title) delete out.target;      // the change has the file's name over it
  if (Object.keys(rest).length) out.args = rest;
  return out;
}

// ---- the card ----

const STATES = { pending: 'waiting', allow: 'allowed', deny: 'denied', expired: 'expired' };

function requestOf(a, { canAnswer, agent }) {
  const v = approvalView(a);
  const waiting = v.state === 'pending';
  const task = { id: 'always', label: t(waiting ? 'approval.allow_task' : 'approval.allowed_for_task') };
  return {
    // Waiting, the title names the tool; answered, the kit makes a sentence of the tool ("Allowed: Bash").
    id: v.id, title: t('approval.title', { tool: v.tool }), tool: waiting ? undefined : v.tool, agent: agent || undefined,
    command: undefined, target: undefined, diff: undefined, args: undefined, ...askedFor(v),
    scopes: v.canTask ? ['once', task] : ['once'],
    state: STATES[v.state], scope: v.scope === 'task' ? 'always' : v.scope || undefined,
    time: v.decided_at || undefined, expires: v.expires, answer: canAnswer,
    note: !canAnswer ? t('approval.waiting_for_admin') : v.canTask ? undefined : t('approval.asks_every_time'),
  };
}

/**
 * One approval card.
 *   approval   an approval row / frame (see approvalView); `expires`: when its time is over
 *   canAnswer  false for a person who may see the task but not answer it (no
 *              approve_agent_actions): the buttons are replaced by a sentence
 *   agent      the name of who asks
 *   onAnswer   async (decision 'allow'|'deny', scope 'once'|'task', reason) => what to add to the card
 *   onExpire   () => void - its time is over on this page
 * Returns the element; call `el.update(newApproval)` to repaint in place, `el.destroy()` to end it.
 */
export function approvalCardEl(approval, { canAnswer = true, agent = '', onAnswer = async () => {}, onExpire } = {}) {
  const root = el('div', { class: 'approval-card' });
  const who = { canAnswer, agent };
  let answering = false, news = null;

  const show = (a) => {
    root.dataset.state = approvalView(a).state;
    return requestOf(a, who);
  };
  const first = show(approval);
  root.dataset.requestId = first.id;
  const asks = window.UIComponents.approvals(root, {
    items: [first],
    async onAnswer(request, { allow, scope, reason }) {
      answering = true;
      let more;
      try {
        more = await onAnswer(allow ? 'allow' : 'deny', scope === 'always' ? 'task' : 'once', reason);
      } catch (e) {
        answering = false;
        // The server's own sentence beside the kit's "did not get through".
        asks.update(first.id, news || { note: String((e && (e.userMessage || e.message)) || e) });
        news = null;
        throw e;
      }
      answering = false;
      const got = { scopes: requestOf({ ...approval, state: allow ? 'allow' : 'deny' }, who).scopes, ...news, ...more };
      news = null;
      root.dataset.state = allow ? 'allow' : 'deny';
      return got;
    },
    onExpire: () => { root.dataset.state = 'expired'; if (onExpire) onExpire(); },
  });
  // What the server says while this person's own answer is on its way is part of that answer.
  root.update = (a) => {
    const next = show(a);
    if (answering && next.state !== 'waiting') news = next;
    else asks.update(first.id, next);
  };
  root.destroy = () => asks.destroy();
  return root;
}
