// The text of a message, as DisPatch shows it. The Markdown itself (reading, cleaning, code blocks,
// tables, callouts, footnotes, formulas, speech and asides in colour) is the kit's `markdown` part
// (ui-theme/parts/ui-markdown.js). Here is only what is DisPatch's own: the [[media:]], [[doc:]] and
// [[view:]] directives, paths on the DisPatch host, its media addresses, checklists, folded JSON and
// the plain-text user bubble.
//
// marked, DOMPurify and the part load with the document (ui-theme/vendor/); highlight.js is fetched
// on demand (see ensureHighlighter). The module is pure at eval time, so node can import it.
import { loadScript, loadStyle, escapeHtml } from './util.js?v=25';
import { t } from './i18n.js?v=5';
import { setHTML } from './trusted-html.js?v=1';

export { escapeHtml };

/** Markdown -> a one-line plain-text summary, for the thread-list preview.
 *
 *  The preview is a TEXT node (thread rows never render markup), so pasting the
 *  raw source in showed the reader the syntax instead of the message: rows read
 *  "```python", "**Done** - [x] deploy", "![](/media/…)". This is a small
 *  reducer, not a parser — it strips the markers a preview would otherwise
 *  show and keeps the words, in the source order they appear.
 *
 *  Deliberately NOT `marked.parse()` + textContent: that pulls the whole parser
 *  (and a DOM) onto the thread-list paint path, which runs on every WS frame.
 */
export function toPlainPreview(md) {
  let s = String(md == null ? '' : md);
  // Fenced code: keep the code, drop the fence lines (and the language tag).
  s = s.replace(/^[ \t]*(?:```|~~~)[^\n]*$/gm, ' ');
  // Our own directives: a document shows its name, a picture its caption —
  // or a frame glyph when it has none. A picture that showed NOTHING left a
  // thread whose newest row is an image (every agent-fired image job) reading
  // "No messages yet" in the list, under a picture that plainly exists.
  s = s.replace(/\[\[(?:doc|media|image|view):[^\]|]*\|([^\]]*)\]\]/g, '$1');
  s = s.replace(/\[\[(?:media|image):[^\]]*\]\]/g, ' \u{1F5BC}\uFE0F ');
  s = s.replace(/\[\[doc:[^\]]*\]\]/g, ' ');
  // A viewer card with no label shows the path \u2014 the preview must never show
  // the reader `[[view:` itself.
  s = s.replace(/\[\[view:([^\]]*)\]\]/g, '$1');
  // Images before links — ![alt](url) would otherwise leave a stray "!".
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  // Reference-style links and bare autolinks.
  s = s.replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1');
  s = s.replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1');
  // Block markers at the start of a line: heading, quote, list bullet,
  // ordered-list number, task-list checkbox, horizontal rule.
  s = s.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
  // A callout marker is a LABEL, not words: `> [!WARNING]` on its own line
  // left the preview reading "[!WARNING] Deploying this…", which is the
  // syntax the bubble now renders as a panel. Drop the marker here too, or
  // the thread list keeps showing the reader the markup.
  s = s.replace(/^[ \t]*>[ \t]*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/gim, ' ');
  s = s.replace(/^[ \t]*>[ \t]*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*/gim, '');
  s = s.replace(/^[ \t]*>[ \t]?/gm, '');
  s = s.replace(/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, '');
  s = s.replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, ' ');
  // Table pipes and the |---|---| separator row.
  s = s.replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*$/gm, ' ');
  s = s.replace(/[ \t]*\|[ \t]*/g, ' ');
  // Inline: code spans, bold/italic/strike. Emphasis runs are unwrapped rather
  // than deleted wholesale so "**Done**" reads "Done", not "".
  s = s.replace(/`+([^`]*)`+/g, '$1');
  s = s.replace(/\*\*\*(\S(?:[\s\S]*?\S)?)\*\*\*/g, '$1');
  s = s.replace(/\*\*(\S(?:[\s\S]*?\S)?)\*\*/g, '$1');
  s = s.replace(/\*(\S(?:[\s\S]*?\S)?)\*/g, '$1');
  // Underscore emphasis only at word boundaries — markdown itself does not
  // emphasise intraword underscores, and eating them turns snake_case_name
  // into snakecasename in the preview.
  s = s.replace(/(^|[^\w`])(___|__|_)(\S(?:[\s\S]*?\S)?)\2(?!\w)/g, '$1$3');
  s = s.replace(/~~(\S(?:[\s\S]*?\S)?)~~/g, '$1');
  // Escaped punctuation: \* was never meant to be seen.
  s = s.replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, '$1');
  return s.replace(/\s+/g, ' ').trim();
}

// Plain text (a user or system bubble) into HTML: bare http(s) URLs become links, quotations and
// parenthetical asides get the colours they have in a reply. The text is cut into pieces BEFORE
// escaping, so an entity inside a URL cannot split a match.
const BARE_URL_RE = /https?:\/\/[^\s<>"']+/g;
const SPEECH_OR_ASIDE_RE = /(["“][^"“”\n]{0,500}[^"“”\s][^"“”\n]{0,500}["”])|(\((?=[^()\n]*\p{L})[^()\s][^()\n]*\s[^()\n]*\))/gu;
function colourPlain(piece) {
  let out = '', last = 0;
  for (const m of piece.matchAll(SPEECH_OR_ASIDE_RE)) {
    out += `${escapeHtml(piece.slice(last, m.index))}<span class="${m[1] ? 'ui-md-speech' : 'ui-md-aside'}">${escapeHtml(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + escapeHtml(piece.slice(last));
}
export function linkifyPlain(text) {
  const s = String(text ?? '');
  let out = '', last = 0, m;
  BARE_URL_RE.lastIndex = 0;
  while ((m = BARE_URL_RE.exec(s))) {
    let url = m[0];
    // Trailing punctuation belongs to the sentence, not the URL. A closing
    // paren is only trimmed when the URL itself has no opening one, so
    // wiki-style /Foo_(bar) links survive while "(see http://x)" doesn't
    // swallow the paren.
    let trimmed = url.replace(/[.,;:!?…]+$/, '');
    while (trimmed.endsWith(')') && !trimmed.includes('(')) trimmed = trimmed.slice(0, -1);
    out += colourPlain(s.slice(last, m.index));
    out += `<a href="${trimmed.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" target="_blank" rel="noopener noreferrer">${escapeHtml(trimmed)}</a>`;
    last = m.index + trimmed.length;
  }
  return out + colourPlain(s.slice(last));
}

// --- text-level cleanup (ported) -------------------------------------------
// Search-result citation markers: private-use delimiters (U+E200 open, U+E202
// separator, U+E201 close) the models emit around a citation.
const CITATION_LINE_RE = /[ \t]*cite(?:[^]*)?(?=\r?\n|$)/g;
const CITATION_RE = /cite(?:[^]*)?/g;
function stripCitations(text) {
  return text.replace(CITATION_LINE_RE, '').replace(CITATION_RE, '');
}

// Internal runtime scaffolding — a defense-in-depth mirror of the backend's
// openclaw_text sanitizer. The backend already strips this before storing new
// content, so this only fires for content stored RAW before that existed (e.g.
// the pre-mirror history of a native thread) or any path that reaches the
// browser unsanitized. Matches what the OpenClaw Control UI shows: the gateway
// strips these server-side, so its chat never renders them.
const RC_BEGIN = '<<<BEGIN_OPENCLAW_INTERNAL_CONTEXT>>>';
const RC_END = '<<<END_OPENCLAW_INTERNAL_CONTEXT>>>';
const RC_NOTICE = 'This context is runtime-generated, not user-authored. Keep internal details private.';
const LEGACY_HEADER = `OpenClaw runtime context (internal):\n${RC_NOTICE}\n\n`;
const LEGACY_EVENT = '[Internal task completion event]';
const SCAFFOLD_BLOCK_RE = /<\s*(system-reminder|previous_response)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const SCAFFOLD_TAG_RE = /<\s*\/?\s*(?:system-reminder|previous_response)\b[^>]*>/gi;

function standaloneLine(token) {
  return new RegExp(`(?:^|\\r?\\n)[ \\t]*${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*(?=\\r?\\n|$)`, 'g');
}
function stripDelimitedBlock(text, begin, end) {
  const closed = new RegExp(`${standaloneLine(begin).source}[\\s\\S]*?${standaloneLine(end).source}`, 'g');
  const unmatched = new RegExp(`${standaloneLine(begin).source}[\\s\\S]*$`, 'g');
  return text.replace(closed, '').replace(unmatched, '').replace(standaloneLine(end), '');
}
function stripLegacyInternalContext(text) {
  let out = text;
  for (let guard = 0; guard < 50; guard++) {
    const h = out.indexOf(LEGACY_HEADER);
    if (h === -1) break;
    const evStart = h + LEGACY_HEADER.length;
    if (!out.startsWith(LEGACY_EVENT, evStart)) { out = out.slice(0, h) + out.slice(evStart); continue; }
    const para = out.indexOf('\n\n', evStart + LEGACY_EVENT.length);
    const end = para === -1 ? out.length : para;
    const before = out.slice(0, h).replace(/\s+$/, '');
    const after = out.slice(end).replace(/^\s+/, '');
    out = before && after ? `${before}\n\n${after}` : `${before}${after}`;
  }
  return out;
}
function stripInternalScaffolding(text) {
  if (!text) return text;
  let out = stripDelimitedBlock(text, RC_BEGIN, RC_END);
  out = stripLegacyInternalContext(out);
  out = out.replace(SCAFFOLD_BLOCK_RE, '').replace(SCAFFOLD_TAG_RE, '');
  return out;
}

// --- block art (ported) ----------------------------------------------------
// Half-block box drawing: markdown would shred the alignment, so it is shown as code.
const BLOCK_ART_LINE_RE = /^[\t  ▀▄█]+$/u;
const BLOCK_ART_CHAR_RE = /[▀▄█]/u;
export function isBlockArt(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim().length > 0);
  if (lines.length < 2) return false;
  let count = 0;
  for (const line of lines) {
    if (!BLOCK_ART_LINE_RE.test(line) || !BLOCK_ART_CHAR_RE.test(line)) return false;
    count += [...line].filter((ch) => BLOCK_ART_CHAR_RE.test(ch)).length;
  }
  return count >= 8;
}

// Normalize a media reference into a browser-loadable URL.
// Local absolute paths are served through the backend's validated /api/media.
export function normalizeMediaUrl(src) {
  if (!src) return src;
  if (/^(https?:|data:|blob:)/.test(src)) return src;
  if (src.startsWith('/media/') || src.startsWith('/static/') || src.startsWith('/api/media')) return src;
  if (src.startsWith('file://')) src = src.slice(7);
  if (src.startsWith('/')) return `/api/media?path=${encodeURIComponent(src)}`;
  return src;
}

// Video formats rendered as <video> (gifs stay <img> — they self-animate).
const VIDEO_RE = /\.(mp4|webm|mov|m4v|ogv|ogg|mkv|avi)(\?|#|$)/i;
export function isVideoUrl(url) {
  if (!url) return false;
  // /api/media?path=... — test the encoded path too.
  try {
    const u = String(url);
    if (VIDEO_RE.test(u)) return true;
    const m = u.match(/[?&]path=([^&]+)/);
    return m ? VIDEO_RE.test(decodeURIComponent(m[1])) : false;
  } catch { return false; }
}

// Strip media from the markdown SOURCE — for No-Image Mode. Removing media before
// parsing matters: assigning innerHTML containing an <img> starts the network
// fetch immediately, even on a detached node, so post-render removal would
// still hit the server / disk cache.
//
// Three spellings, not one. The inline form `![alt](url)` is the common case,
// but markdown also has REFERENCE-style images — `![cat][c]` (or the collapsed
// `![cat][]` / shortcut `![cat]`) paired with a `[c]: /media/cat.png`
// definition line somewhere else in the message. Missing those was not a fetch
// bug (DOMPurify still drops the <img> that marked builds from them), but
// isMediaOnly() reads the STRIPPED text to decide whether a row is nothing but
// picture: an image-only message written in reference style kept its leftover
// `![cat][c]` and its definition line, read as "has text", and rendered in NIM
// as an empty bubble instead of dropping the row entirely.
//
// The definition half is filtered by URL rather than stripped wholesale: a
// `[docs]: https://example.com` link definition is NOT media and removing it
// would break a working link.
const MEDIA_SRC_RE = /!\[[^\]]*\]\([^)]*\)|!\[[^\]]*\](?:\[[^\]]*\])?|\[\[media:[^\]]*\]\]/g;
const MEDIA_EXT = 'png|jpe?g|gif|webp|avif|bmp|ico|svgz?|mp4|webm|mov|m4v|ogv|ogg';
const MEDIA_REF_DEF_RE = new RegExp(
  `^[ \\t]{0,3}\\[[^\\]\\n]+\\]:[ \\t]*<?(?:/media/[^\\s<>]*|[^\\s<>]*\\.(?:${MEDIA_EXT})(?:[?#][^\\s<>]*)?)>?[^\\n]*$`,
  'gim');
export function stripMediaSource(text) {
  return (text || '').replace(MEDIA_SRC_RE, '').replace(MEDIA_REF_DEF_RE, '');
}

// --- file links (ported) ---------------------------------------------------
// Inline code that is recognisably a file path becomes a file link, matching
// the Control UI. Upstream's path grammar, condensed to the same shape.
const FL_SEG = '[A-Za-z0-9_.@#+-]+';
const FL_EXT = '[A-Za-z0-9]{1,8}';
const FL_LINE = ':\\d{1,6}(?::\\d{1,6})?';
const FL_FILE = `${FL_SEG}\\.${FL_EXT}`;
const FL_ROOTED = `(?:~\\/|\\.\\.\\/|\\.\\/|\\/)(?:${FL_SEG}\\/)*${FL_FILE}`;
const FL_RELATIVE = `${FL_SEG}(?:\\/${FL_SEG})*\\/${FL_FILE}`;
const FL_PATH_RE = new RegExp(`^(?:${FL_ROOTED}|${FL_RELATIVE})(?:${FL_LINE})?$`);
const FL_BARE_RE = new RegExp(`^${FL_SEG}\\.(${FL_EXT})${`(?:${FL_LINE})?`}$`);
const FL_LINE_SUFFIX_RE = /:(\d{1,6})(?::\d{1,6})?$/;
const FL_BARE_EXTS = new Set(('astro.bash.c.cc.cfg.cjs.conf.cpp.cs.css.diff.fish.go.h.hpp.htm.html.ini.java.js.json.jsonc.jsx.kt.kts.less.lock.log.markdown.md.mdx.mjs.patch.plist.proto.py.rb.rs.scss.sh.sql.svelte.svg.swift.toml.ts.tsx.txt.vue.xml.yaml.yml.zsh').split('.'));

function splitFileLine(value) {
  const m = FL_LINE_SUFFIX_RE.exec(value);
  return m ? { path: value.slice(0, m.index), line: Number.parseInt(m[1], 10) }
           : { path: value, line: null };
}
function isBareFilename(value) {
  if (value.includes('/') || value.includes('\\')) return false;
  const m = FL_BARE_RE.exec(value);
  return !!(m && m[1] && FL_BARE_EXTS.has(m[1].toLowerCase()));
}
export function parseFilePath(value) {
  // Not `t` — that name is the i18n import at module scope. Harmless here (this
  // function doesn't call it), but keeping zero bare-`t` locals makes the
  // shadow invariant absolute and the static guard simple.
  const trimmed = (value || '').trim();
  if (!FL_PATH_RE.test(trimmed) && !isBareFilename(trimmed)) return null;
  return splitFileLine(trimmed);
}

// --- local paths (the Local Viewer affordance) -----------------------------
// A path on the DisPatch HOST that the operator can open in-app. Three
// spellings become a file link: a bare path in prose, `[[view:/p|label]]`, and
// a markdown link whose href is a local path.
//
// ADMINS ONLY. `noLocal` (renderMarkdown/enhanceContent option, set for anyone
// but an Admin) is the client half of the gate; the server 403s every viewer
// route for a non-Admin independently. Neither half is sufficient — and a
// local href left in place would navigate the APP's own origin, which is why
// the suppressed form is plain text/span rather than "a link that 404s".
const LOCAL_ROOTS = 'var|home|tmp|mnt|opt|srv|media|run\\/media|Users|root';
// Roots the design allows, as one token. The trailing character class is what
// bounds the path: whitespace, angle brackets, quotes, a backtick, a pipe, `]`
// or `)` all belong to the sentence (or to the markdown around it), not to the
// filename. Trailing sentence punctuation is trimmed afterwards.
const LOCAL_PATH_SRC =
  `(?:file:\\/\\/)?(?:~|\\/(?:${LOCAL_ROOTS}))\\/[^\\s<>"'\`|\\]\\)]*`;
// `/media` is a real Linux mount point AND the app's own media route; the app
// wins. `/api/…`, `/media/…` and `/static/…` are DisPatch URLs, never disk.
const APP_PATH_RE = /^(?:file:\/\/)?\/(?:api|media|static)\//;
const LOCAL_HREF_RE = new RegExp(`^(?:file:\\/\\/)?(?:~|\\/(?:${LOCAL_ROOTS}))\\/`);
// A rooted DIRECTORY: no file extension, and either a trailing slash or at
// least two segments (so `/var` and `~` alone are prose, `~/Projects` is not).
const LOCAL_DIR_RE = new RegExp(`^(?:~|\\/(?:${LOCAL_ROOTS}))(?:\\/${FL_SEG})*\\/?$`);

// Trailing punctuation belongs to the sentence, not the path.
const LOCAL_TRAIL_RE = /[.,;:!?)'"]+$/;
// A bare local path in prose, not inside a longer word or address.
const BARE_PATH_RE = new RegExp(`(?<![^\\s(\\[{"'])${LOCAL_PATH_SRC}`);

function stripFileScheme(value) {
  return value.startsWith('file://') ? value.slice(7) : value;
}

// The label a `[[view:]]` card falls back to. `~` EXPANSION is the server's
// job (it knows the home directory); this only shortens for DISPLAY, and the
// data-file-path always carries the path verbatim.
function shortenHome(path) {
  return path.replace(/^(?:\/var)?\/home\/[^/]+(?=\/|$)/, '~')
             .replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
}

/** A rooted directory reference, or null. Used for code spans, where
 *  parseFilePath (which requires a file extension) has already declined. */
export function parseLocalDir(value) {
  const trimmed = (value || '').trim();
  if (!trimmed || APP_PATH_RE.test(trimmed) || !LOCAL_DIR_RE.test(trimmed)) return null;
  const segs = trimmed.replace(/\/+$/, '').split('/').filter(Boolean);
  if (!segs.length) return null;
  if (/\.[A-Za-z0-9]{1,8}$/.test(segs[segs.length - 1])) return null;  // that's a file
  if (segs.length < 2 && !trimmed.endsWith('/')) return null;
  return { path: trimmed, line: null };
}

/** A bare local path, or null. `value` is one whitespace-delimited token. */
export function parseLocalPath(value) {
  const raw = stripFileScheme((value || '').trim());
  // Trailing punctuation belongs to the sentence. A directory's trailing
  // slash does not, so it is trimmed only when punctuation follows it.
  const trimmed = raw.replace(LOCAL_TRAIL_RE, '');
  if (!trimmed || !LOCAL_HREF_RE.test(trimmed) || APP_PATH_RE.test(trimmed)) return null;
  const { path, line } = splitFileLine(trimmed);
  if (!LOCAL_HREF_RE.test(path)) return null;
  return { path, line };
}

// --- loopback links, retargeted at the device that is reading ---------------
// An agent writes `http://127.0.0.1:8777/` because that is where the thing is
// FROM THE BOX. On the box that link works. On a phone reading the same chat
// over the tailnet, `127.0.0.1` is the phone — so the tab opens and connects to
// nothing. That is not an exotic case: half the links the bots post are a
// local service's address, and every one of them was dead on every device
// except the host.
//
// So a loopback host is rewritten to whatever host the READER reached the app
// on, keeping the scheme, port, path and query. Read the app at
// `http://homeserver:8765/` and `http://127.0.0.1:8777/x` becomes
// `http://homeserver:8777/x`; read it at `http://127.0.0.1:8765/` and nothing is
// rewritten, because there is nothing better to point at.
//
// Deliberately NOT rewritten: a private LAN address (`192.168.x`, `10.x`). It
// is a different machine, and this app has no idea what that machine is called
// on the tailnet — guessing would turn a link that is merely unreachable into
// one that points somewhere real and wrong. A rewrite also cannot make a
// loopback-BOUND service (one listening on 127.0.0.1 only) reachable; it can
// only stop the ones bound to 0.0.0.0 from being wrongly unreachable.
//
// The original address is kept in the title, so a dead link is still
// diagnosable rather than quietly a different address than the text says.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0']);

function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase();
  return LOOPBACK_HOSTS.has(h) || h.endsWith('.localhost') || /^127\./.test(h);
}

/** The host to retarget loopback links at, or null when there is no better
 *  answer than the one already written (the reader IS on the box, or the page
 *  has no usable host — a `file://` open, say). */
export function retargetHost() {
  try {
    const here = location.hostname;
    if (!here || isLoopbackHost(here)) return null;
    return here;
  } catch { return null; }
}

/** Rewrite one href's loopback host, or return null when it is left alone.
 *
 *  Absolute URLs only — parsed with no base on purpose. A relative href is an
 *  app route (`/api/…`, `#x`), already on the right host by construction, and
 *  resolving it against the page would only invite rewriting our own links. */
export function retargetLoopbackHref(href, host) {
  if (!host || !href) return null;
  let u;
  try { u = new URL(String(href)); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!isLoopbackHost(u.hostname)) return null;
  u.hostname = host;
  return u.href;
}

/** Point every loopback link in a rendered container at the host this device
 *  reached the app on. Called from enhanceContent (agent messages) and from
 *  the plain-text user-bubble path — a pasted `http://127.0.0.1:…` is exactly
 *  as dead on a phone as an agent's, and it is a link either way.
 *
 *  Idempotent by construction: a rewritten anchor no longer has a loopback
 *  host, so a second pass finds nothing to do. Runs AFTER the local-path pass
 *  in enhanceContent, where a file link has already lost its href. */
export function retargetLinks(container) {
  if (!container) return;
  const host = retargetHost();
  if (!host) return;
  container.querySelectorAll('a[href]').forEach((a) => {
    const was = a.getAttribute('href');
    const now = retargetLoopbackHref(was, host);
    if (!now) return;
    a.setAttribute('href', now);
    a.dataset.originalHref = was;
    const title = a.getAttribute('title');
    if (!title || title === was) a.setAttribute('title', t('msg.link_retargeted', { url: was }));
    // A bare autolink shows its own URL as the text. Left at the written
    // address, that is a link visibly saying one host and going to another —
    // so when the text IS the address, it moves too. A link with words for
    // text keeps its words; only the title records where it was pointed.
    if (a.textContent.trim() === was) a.textContent = now;
  });
}

// --- links to the host's files ----------------------------------------------
// The part knows http, mailto and tel. A path on the DisPatch host travels through it as
// `#dp-file=<path>` and becomes a path link (no href: it is not navigable) afterwards.
const FILE_HREF = '#dp-file=';
const fileHref = (value) => FILE_HREF + encodeURIComponent(value);
const isLocalHref = (url) => LOCAL_HREF_RE.test(url) && !APP_PATH_RE.test(url);
const targetOf = (a) => splitFileLine(stripFileScheme(decodeURIComponent(a.getAttribute('href').slice(FILE_HREF.length))));

function fileLink(a, path, line) {
  a.classList.add('markdown-file-link');
  a.dataset.filePath = path;
  if (line !== null) a.dataset.fileLine = String(line);
  for (const name of ['href', 'title', 'target', 'rel']) a.removeAttribute(name);
  return a;
}

// --- what the part is told --------------------------------------------------
const MODE = { extends: 'standard', rules: [{ name: 'speech', on: true }, { name: 'aside', on: true }] };
// A bot's `text_style`: 'standard' (or none), 'roleplay', or a rule set of its own.
const plain = (style) => !style || style === 'standard';
const mediaUrl = (url) => {
  const u = normalizeMediaUrl(url);
  return /^(?:https?:|blob:|data:(?:image|video|audio)\/|\/(?!\/)|[.#?])/i.test(u) ? u : '';
};

function directives({ noMedia, noLocal }) {
  const node = (...args) => window.UIComponents.node(...args);
  const icon = (more = '') => node('span', { class: `md-doc-icon${more}`, 'aria-hidden': 'true' });
  const list = [
    { pattern: /\[\[media:([^\]|]+)(?:\|([^\]]*))?\]\]/, render: ([, path, cap = '']) => {
      const src = noMedia ? '' : mediaUrl(path.trim());
      if (!src) return cap.trim();
      return node('span', { class: 'md-media' }, isVideoUrl(src)
        ? node('video', { src, preload: 'metadata', muted: true, loop: true, playsinline: true, 'aria-label': cap.trim() || null })
        : node('img', { src, alt: cap.trim(), loading: 'lazy', 'data-full': src }));
    } },
    // encodeURIComponent: an id is ONE path segment. A crafted `[[doc:../../api/export?format=json]]`
    // otherwise builds a card whose download link walks out of /api/files/.
    { pattern: /\[\[doc:([^\]|]+)(?:\|([^\]]*))?\]\]/, render: ([, id, name]) => {
      const fid = id.trim(), fname = (name || fid).trim(), base = `/api/files/${encodeURIComponent(fid)}`;
      return node('span', { class: 'doc-card' },
        node('a', { class: 'doc-link doc-target', href: `${base}/download`, download: fname, target: '_blank', rel: 'noopener noreferrer' },
          icon(), node('span', { class: 'doc-name', text: fname })),
        node('a', { class: 'doc-preview-link', href: `${base}/raw`, target: '_blank', rel: 'noopener noreferrer', title: t('msg.view_raw'), 'aria-label': t('msg.view_raw') },
          icon(' eye-icon')));
    } },
    // Without the right to open host files a viewer card is its label, not raw syntax.
    { pattern: /\[\[view:([^\]|]+)(?:\|([^\]]*))?\]\]/, render: ([, p, label]) => {
      const path = stripFileScheme(p.trim()), shown = (label || '').trim() || shortenHome(path);
      if (noLocal) return shown;
      return node('span', { class: 'doc-card view-card' }, icon(' eye-icon'),
        fileLink(node('a', { class: 'doc-link', text: shown }), path, null));
    } },
  ];
  // A bare path in prose. The look-behind keeps `https://example.com/var/home/x` a website.
  if (!noLocal) {
    list.push({ pattern: BARE_PATH_RE, render: ([raw]) => {
      const found = parseLocalPath(raw);
      if (!found) return null;
      // The punctuation that ends the sentence stays outside the link.
      const shown = raw.replace(LOCAL_TRAIL_RE, '');
      return node('span', null, fileLink(node('a', null, node('code', { text: shown })), found.path, found.line), raw.slice(shown.length));
    } });
  }
  return list;
}

function kitOptions({ noMedia, noLocal, style, voices }) {
  return {
    mode: plain(style) ? MODE : style, voices, breaks: true, html: false, images: true, thinking: 'text',
    // false: no link. A string: that address. Nothing: the part's own rule (http, mailto, tel).
    link: (url) => {
      if (url.startsWith(FILE_HREF)) return noLocal ? false : url;
      if (isLocalHref(url)) return noLocal ? false : fileHref(url);
      return /^(?:\/(?!\/)|[.#?])/.test(url) ? url : undefined;
    },
    media: noMedia ? () => '' : mediaUrl,
    embeds: directives({ noMedia, noLocal }),
  };
}

// What has to happen to the source before the part reads it.
function prepare(text, noMedia) {
  let src = stripInternalScaffolding(stripCitations(String(text || ''))).replace(/\r\n?/g, '\n');
  // No-Image Mode: media leaves the SOURCE, so nothing is ever requested.
  if (noMedia) src = stripMediaSource(src);
  if (!src.trim()) return '';
  if (isBlockArt(src)) return `\`\`\`\n${src}\n\`\`\``;
  // In a table row, the `|` before a directive's label is not a column border.
  return src.replace(/^\|.*$/gm, (row) => row.replace(/(\[\[(?:media|doc|view):[^\]|\\]*)\|/g, '$1\\|'));
}

// --- what is changed on the finished HTML -----------------------------------
// Cheap shape check first so a large non-JSON block never reaches JSON.parse.
function isParseableJson(trimmed) {
  if (!/^(?:\{[\s\S]*\}|\[[\s\S]*\])$/.test(trimmed)) return false;
  try { return JSON.parse(trimmed) !== null; } catch { return false; }
}

function finish(root, opts) {
  root.querySelectorAll(`a[href^="${FILE_HREF}"]`).forEach((a) => {
    const { path, line } = targetOf(a);
    fileLink(a, path, line);
  });
  // Inline code that names a file or a folder opens it.
  if (!opts.noLocal) {
    root.querySelectorAll('code').forEach((code) => {
      if (code.closest('pre, a')) return;
      const f = parseFilePath(code.textContent) || parseLocalDir(code.textContent);
      if (!f) return;
      const a = document.createElement('a');
      code.replaceWith(a);
      a.append(code);
      fileLink(a, f.path, f.line);
    });
  }
  root.querySelectorAll('.ui-md-nolink').forEach((n) => n.removeAttribute('title'));
  // A picture opens in DisPatch's own lightbox (data-full), not in the part's viewer link.
  root.querySelectorAll('a.ui-md-media').forEach((a) => {
    const item = a.querySelector('img, video');
    if (item.tagName === 'IMG') item.dataset.full = item.getAttribute('src');
    else item.setAttribute('loop', '');
    a.replaceWith(item);
  });
  root.querySelectorAll('figure.ui-codeblock').forEach((fig) => {
    const code = fig.querySelector('pre > code');
    const lang = code.className.replace('language-', '');
    if (lang === 'checklist') {
      // A ```checklist fence is a table the reader ticks (checklist.js), with its own sort.
      const box = document.createElement('div');
      box.className = 'checklist-widget';
      setHTML(box, renderMarkdown(code.textContent, opts));
      box.querySelectorAll('.ui-table__sort').forEach((b) => b.replaceWith(...[...b.childNodes].filter((n) => n.nodeName !== 'svg')));
      box.querySelectorAll('.ui-md-grip').forEach((g) => g.remove());
      fig.replaceWith(box);
    } else if (lang === 'json' || (!lang && isParseableJson(code.textContent.trim()))) {
      // JSON folds: a lang-tagged fence on the tag alone, an untagged one only when it parses.
      const lines = code.textContent.split('\n').length;
      const details = document.createElement('details');
      details.className = 'json-collapse';
      const summary = document.createElement('summary');
      summary.textContent = lines > 1 ? `JSON · ${lines} lines` : 'JSON';
      fig.replaceWith(details);
      details.append(summary, fig);
    }
  });
}

export function renderMarkdown(text, { noMedia = false, noLocal = false, style, voices } = {}) {
  const src = prepare(text, noMedia);
  if (!src) return '';
  const opts = { noMedia, noLocal, style, voices };
  const host = document.createElement('div');
  window.UIComponents.markdown(host, kitOptions(opts)).set(src);
  // A formula travels as its source and is drawn where it is put (enhanceContent). As HTML it would
  // carry style attributes, which the page's policy refuses, and it could not see how wide its place is.
  host.querySelectorAll('.ui-maths[data-ui-state="done"]').forEach((m) => {
    m.dataset.uiState = 'waiting';
    m.replaceChildren(window.UIComponents.node('code', { dir: 'ltr', text: m.dataset.raw || m.dataset.tex }));
  });
  const box = document.createElement('template');
  setHTML(box, host.innerHTML);
  finish(box.content, opts);
  return box.innerHTML;
}

/** A reply while it arrives: set() takes the whole text so far; only what changed is redrawn.
 *  `thinking` is the reasoning so far; it has the box above the text. `live`: it is what is coming
 *  now. `ended`: 'failed' or 'stopped', nothing more comes. */
export function markdownStream(el, { noMedia = false, noLocal = false, style, voices } = {}) {
  const writer = window.UIComponents.markdown(el, kitOptions({ noMedia, noLocal, style, voices }));
  let box = null;
  return {
    set(text, { thinking = '', live = false, ended = '' } = {}) {
      if (thinking && !box && thinkingPref() !== 'hidden') el.before((box = thinkingBox()).el);
      if (box) box.set({ text: thinking, state: live && ended ? ended : live ? 'live' : 'done', only: !!ended && !text.trim() });
      writer.set(prepare(text, noMedia), !ended);
      return !!box;
    },
    end() { box?.destroy(); },
  };
}

// --- a model's reasoning ----------------------------------------------------
// It comes beside the answer (`metadata.reasoning`, `reasoning` of a stream frame), so the text is
// not searched for it here ('text' above) and the box is the kit's, put above an answer that is
// drawn as ever. How it starts is a preference of this device.
export const THINKING_KEY = 'dispatch-thinking';
const THINKING = ['closed', 'open', 'hidden'];
export function thinkingPref() {
  let v = null;
  try { v = localStorage.getItem(THINKING_KEY); } catch { /* private mode */ }
  return THINKING.includes(v) ? v : 'closed';
}
export function setThinkingPref(v) {
  try { if (v === 'closed') localStorage.removeItem(THINKING_KEY); else localStorage.setItem(THINKING_KEY, v); } catch { /* private mode */ }
}

function thinkingBox() {
  let pen = null;
  return window.UIComponents.thinkingBox({
    open: thinkingPref() === 'open',
    write(body, text, live) {
      if (!pen) {
        const host = document.createElement('div');
        body.append(host);
        pen = window.UIComponents.markdown(host, { ...kitOptions({ noMedia: true, noLocal: true }), images: false, embeds: [] });
      }
      pen.set(prepare(text, true), live);
    },
  });
}

/** The box for a stored message's reasoning, or null: there is none, or it is not to be shown.
 *  `only`: the model never got to an answer, so the box starts open. */
export function thinkingEl(reasoning, { only = false } = {}) {
  if (!reasoning?.text || thinkingPref() === 'hidden') return null;
  const box = thinkingBox();
  box.set({ text: reasoning.text, seconds: reasoning.seconds, tokens: reasoning.tokens, state: 'done', only });
  return box.el;
}

// --- code colours -----------------------------------------------------------
// An untagged fence is auto-detected only among these, so it cannot come out as something exotic.
const HLJS_SUBSET = ['bash', 'cpp', 'css', 'diff', 'go', 'java', 'javascript',
  'json', 'markdown', 'python', 'rust', 'typescript', 'xml', 'yaml'];

let _hljsPromise = null;
/** Fetch highlight.js the first time a code block needs it. Resolves to the
 *  library, or null if it could not be loaded. */
export function ensureHighlighter() {
  if (window.hljs) return Promise.resolve(window.hljs);
  if (!_hljsPromise) {
    _hljsPromise = Promise.all([
      loadStyle('/static/vendor/github-dark.min.css'),
      loadScript('/static/ui-theme/vendor/highlight/highlight.min.js'),
    ]).then(() => window.hljs || null).catch(() => null);
  }
  return _hljsPromise;
}

// The part colours a tagged block when highlight.js is there; this colours what it could not.
function colourCode(hljs, code) {
  if (code.firstElementChild) return;
  const lang = code.className.replace('language-', '').toLowerCase();
  const text = code.textContent;
  let found = null;
  if (lang) {
    if (hljs.getLanguage(lang)) found = hljs.highlight(text, { language: lang, ignoreIllegals: true });
  } else {
    const auto = hljs.highlightAuto(text, HLJS_SUBSET.filter((l) => hljs.getLanguage(l)));
    if (auto.relevance >= 2) {
      found = auto;
      // A guess is labelled as one.
      const label = code.closest('figure').querySelector('.ui-codeblock__bar > span');
      label.textContent = auto.language;
      label.className = 'md-lang-detected';
      label.title = t('msg.code_lang_detected');
    }
  }
  // hljs escapes its input and adds only its own spans.
  if (found) setHTML(code, found.value);
}

// What needs the nodes on the page.
export function enhanceContent(container, { noLocal = false } = {}) {
  if (!container) return;
  window.UIComponents?.init(container);   // Copy's word, and a Tab stop for what scrolls sideways
  // A navigable link to a host path (HTML that did not come from renderMarkdown).
  container.querySelectorAll('a').forEach((a) => {
    const href = a.getAttribute('href') || '';
    const local = isLocalHref(href);
    if (!local && !a.hasAttribute('data-file-path')) return;
    if (noLocal) {
      const span = document.createElement('span');
      span.textContent = a.textContent || '';
      a.replaceWith(span);
    } else if (local) {
      const { path, line } = splitFileLine(stripFileScheme(href));
      fileLink(a, path, line);
    }
  });
  retargetLinks(container);
  container.querySelectorAll('img').forEach((img) => { if (img.dataset.full && !img.title) img.title = t('msg.open_picture'); });
  // Inline videos get the gif treatment; sound and controls live in the lightbox.
  container.querySelectorAll('video').forEach((v) => {
    v.muted = true; v.loop = true; v.playsInline = true;
    v.play().catch(() => {});
  });
  const blocks = container.querySelectorAll('.ui-codeblock pre:not([data-md-art]) > code');
  if (blocks.length) ensureHighlighter().then((h) => { if (h) blocks.forEach((c) => colourCode(h, c)); });
}

// Table cells as numbers (currency, separators, units) or words; blanks last. checklist.js sorts with these.
const NUMERIC_RE = /^[-+]?[$€£¥]?\s*(\d{1,3}(?:[,\s]\d{3})+|\d+)?(\.\d+)?\s*(%|[a-zA-Z]{1,4})?$/;
// Exported so checklist.js reuses the ONE comparator (numbers with currency /
// units / separators sort numerically, blanks last) instead of drifting its own.
export function cellSortValue(text) {
  const s = (text || '').trim();
  if (!s) return { num: null, str: '' };
  if (NUMERIC_RE.test(s)) {
    const n = Number.parseFloat(s.replace(/[$€£¥,\s]/g, ''));
    if (Number.isFinite(n)) return { num: n, str: s };
  }
  return { num: null, str: s.toLowerCase() };
}
export function compareCells(a, b) {
  if (!a.str && !b.str) return 0;
  if (!a.str) return 1;   // blanks last regardless of direction…
  if (!b.str) return -1;
  if (a.num !== null && b.num !== null) return a.num - b.num;
  if (a.num !== null) return -1;   // …numbers before words
  if (b.num !== null) return 1;
  return a.str.localeCompare(b.str, undefined, { numeric: true, sensitivity: 'base' });
}

// Path links: one delegated handler, so streamed and re-rendered content is covered. (The part
// handles its own buttons in the same way.)
const PATH_LINK = 'a[data-file-path], a[href^="#dp-file="]';
let _delegatedReady = false;
export function installMarkdownHandlers(onToast, { onOpenFile } = {}) {
  if (_delegatedReady) return;
  _delegatedReady = true;
  // A long press is the touch equivalent of Shift-click: it keeps the old
  // copy-to-clipboard behaviour when the primary action became "open". Measured
  // on touchend rather than by a timer, so the copy fires with the same click
  // the finger produces instead of racing it.
  let touchStartedAt = 0;
  let longPress = false;
  const LONG_PRESS_MS = 500;
  document.addEventListener('touchstart', (e) => {
    if (!e.target.closest?.(PATH_LINK)) return;
    touchStartedAt = Date.now();
    longPress = false;
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!e.target.closest?.(PATH_LINK)) return;
    longPress = touchStartedAt > 0 && (Date.now() - touchStartedAt) >= LONG_PRESS_MS;
    touchStartedAt = 0;
  }, { passive: true });
  document.addEventListener('click', async (e) => {
    // A plain click OPENS the path (Local Viewer); Shift/Alt-click or a long press copies it.
    // Without an onOpenFile (a non-Admin) copying stays the only behaviour.
    const link = e.target.closest?.(PATH_LINK);
    if (!link) return;
    e.preventDefault();
    // A reply still streaming has not had its links finished yet.
    const { path, line } = link.dataset.filePath
      ? { path: link.dataset.filePath, line: link.dataset.fileLine ? Number(link.dataset.fileLine) : null }
      : targetOf(link);
    const full = line ? `${path}:${line}` : path;
    const wantCopy = e.shiftKey || e.altKey || longPress;
    longPress = false;
    if (onOpenFile && !wantCopy) {
      onOpenFile(path, line, e);
      return;
    }
    try {
      await navigator.clipboard.writeText(full);
      onToast?.(t('viewer.copied', { path: full }));
    } catch { /* clipboard unavailable */ }
  });
}
