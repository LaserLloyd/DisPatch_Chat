// Trusted Types: the one door DisPatch writes HTML through.
//
// The server sends `require-trusted-types-for 'script'; trusted-types dispatch-html
// dompurify` (report-only for now; see docs/design/trusted-types.md). Under it a page
// may not put a plain string into innerHTML or insertAdjacentHTML: it must be a
// TrustedHTML made by a named policy. This module owns
// the `dispatch-html` policy; DOMPurify owns `dompurify`.
//
// The HTML policy passes its input through: what makes it safe is WHO calls it. Every
// caller hands it either renderMarkdown's output (DOMPurify-sanitized) or a template
// whose every variable is escaped (escapeHtml / tHtml). tests/trusted-types.test.js
// keeps every HTML sink in the converted modules on this door, so a new raw sink fails
// a test instead of slipping in.
//
// In a browser without Trusted Types the helpers return the plain string, exactly
// what the code did before.

const tt = typeof window !== 'undefined' ? window.trustedTypes : undefined;

let policy = null;
try {
  if (tt && typeof tt.createPolicy === 'function') {
    policy = tt.createPolicy('dispatch-html', { createHTML: (s) => s });
  }
} catch { policy = null; }   // a second createPolicy (a duplicate module copy) is refused

// Not exported: setHTML / insertHTML are the only ways in, so every use is a sink call
// the scan in tests/trusted-types.test.js can count.
function trustedHTML(s) {
  const str = s == null ? '' : String(s);
  return policy ? policy.createHTML(str) : str;
}

/** node.innerHTML = html, through the policy. */
export function setHTML(node, html) {
  node.innerHTML = trustedHTML(html);
}

/** node.insertAdjacentHTML(where, html), through the policy. */
export function insertHTML(node, where, html) {
  node.insertAdjacentHTML(where, trustedHTML(html));
}
