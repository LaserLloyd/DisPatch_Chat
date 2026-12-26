// Drop files on an open chat: choose "Insert into chat" or "Upload to File Server".
//
// Dragging FILES (never text or a link) over the chat view shows an overlay with
// two targets. "Insert into chat" is the paperclip's flow (main.js handleFiles:
// the same caps, the upload, the composer preview; the person still presses
// send). "Upload to File Server" is the File Server's own upload for a profile
// that has it. A target the profile may not use is not drawn; with
// neither there is no overlay at all. Dropping anywhere but on a target, or
// Escape, cancels.
//
// Flicker: dragenter/dragleave fire for every child the pointer crosses, so the
// overlay counts them (a depth counter) instead of trusting one dragleave.
// Touch screens never drag files, so phones see nothing new.
//
// The other ways a file comes in (the paperclip, a picture pasted into the box, the File
// Server's Upload button and its drop) are ThemeForge's (UIComponents.dropZone,
// ui-theme/parts/ui-files.js): catchFiles() below. This overlay stays the app's own: the part's
// `targets` have a word each (no icon, second line, hint or Escape) and give a drop beside them
// to the first one. guardFileDrops() stays too: UIComponents.dropGuard() lets a dragged link
// fall on the File Server, which would leave the app.

import { el, railIcon, RAIL_ICONS } from './util.js?v=24';
import { t } from './i18n.js?v=5';

/** Is this a drag of files (not text, a link or an element of the page)? */
export function dragHasFiles(e) {
  const types = e && e.dataTransfer && e.dataTransfer.types;
  if (!types) return false;
  return Array.from(types).includes('Files');
}

/** Which targets to draw: ['insert'] / ['server'] / both / []. */
export function dropTargets({ canInsert, canServer }) {
  return [canInsert ? 'insert' : null, canServer ? 'server' : null].filter(Boolean);
}

/**
 * opts:
 *   host         the chat view element the overlay covers
 *   canInsert()  may files be attached here now (a thread is open, upload allowed)
 *   canServer()  'fileserver' | 'send' | '' -- which store-on-host path this profile has
 *   onInsert(files), onServer(files)
 */
export function createChatDrop({ host, canInsert, canServer, onInsert, onServer }) {
  let depth = 0;
  let overlay = null;
  let cancelled = false;
  let hot = null;

  const hide = () => {
    if (overlay) { overlay.remove(); overlay = null; }
    hot = null;
  };
  const reset = () => { depth = 0; cancelled = false; hide(); };

  const target = (kind, server) => {
    const isInsert = kind === 'insert';
    const send = !isInsert && server === 'send';
    const title = t(isInsert ? 'chatdrop.insert_title' : send ? 'chatdrop.send_title' : 'chatdrop.server_title');
    const sub = t(isInsert ? 'chatdrop.insert_sub' : send ? 'chatdrop.send_sub' : 'chatdrop.server_sub');
    return el('div', { class: `chat-drop-target chat-drop-${kind}`, dataset: { dropTarget: kind }, role: 'group', 'aria-label': title }, [
      el('span', { class: 'chat-drop-icon', 'aria-hidden': 'true' }, [railIcon(isInsert ? RAIL_ICONS.attach : RAIL_ICONS.folder)]),
      el('strong', { class: 'chat-drop-title', text: title }),
      el('span', { class: 'chat-drop-sub', text: sub }),
    ]);
  };

  const show = () => {
    if (overlay) return true;
    const server = canServer() || '';
    const kinds = dropTargets({ canInsert: !!canInsert(), canServer: !!server });
    if (!kinds.length) return false;
    overlay = el('div', { class: 'chat-drop', role: 'region', 'aria-label': t('chatdrop.region'), 'aria-live': 'polite' }, [
      el('div', { class: 'chat-drop-targets' }, kinds.map((k) => target(k, server))),
      el('p', { class: 'chat-drop-hint', text: t('chatdrop.cancel_hint') }),
    ]);
    host.append(overlay);
    return true;
  };

  const mark = (e) => {
    if (!overlay) return;
    const tgt = e.target && e.target.closest ? e.target.closest('[data-drop-target]') : null;
    if (tgt === hot) return;
    if (hot) hot.classList.remove('is-hot');
    hot = tgt;
    if (hot) hot.classList.add('is-hot');
  };

  host.addEventListener('dragenter', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    depth += 1;
    if (!cancelled) show();
    mark(e);
  });
  host.addEventListener('dragover', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();       // or the browser opens the file in the tab
    if (e.dataTransfer) {
      const tgt = overlay && e.target.closest ? e.target.closest('[data-drop-target]') : null;
      try { e.dataTransfer.dropEffect = tgt ? 'copy' : 'none'; } catch { /* read-only in some engines */ }
    }
    mark(e);
  });
  host.addEventListener('dragleave', (e) => {
    if (!dragHasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) reset();
  });
  host.addEventListener('drop', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    const tgt = overlay && e.target.closest ? e.target.closest('[data-drop-target]') : null;
    const kind = tgt ? tgt.dataset.dropTarget : null;
    const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
    reset();
    if (!files.length || !kind) return;          // outside both targets = cancel
    if (kind === 'insert') onInsert(files);
    else onServer(files);
  });
  const onKey = (e) => {
    if (e.key !== 'Escape' || !overlay) return;
    e.preventDefault();
    e.stopPropagation();
    cancelled = true;     // the rest of this drag stays cancelled
    hide();
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('dragend', reset);
  window.addEventListener('drop', () => { if (depth) reset(); });

  return { isOpen: () => !!overlay, reset };
}

/**
 * Hand the chooser buttons, the composer's paste and the File Server's drop to the kit. It only
 * catches files; `onAttach` (main.js handleFiles) and `onShare` (uploadToFileServer) decide what
 * is allowed and send them. Returns { chooseAttachment() }.
 */
export function catchFiles({ attachHost, attachButton, pasteHost, input, fsModal, fsButton, onAttach, onShare }) {
  const zone = (...args) => window.UIComponents?.dropZone?.(...args);
  // The two composer hosts are empty, hidden elements: nothing is ever dragged onto them, so
  // the chat's overlay above stays the only drop target there.
  const chooser = zone(attachHost, { button: attachButton, onFiles: onAttach });
  // Only pictures come in by paste, as before; pasted text never reaches onFiles.
  zone(pasteHost, {
    paste: input,
    onFiles: (files) => {
      const pictures = files.filter((f) => f.type.startsWith('image/'));
      if (pictures.length) onAttach(pictures);
    },
  });
  zone(fsModal, { button: fsButton, onFiles: onShare });
  return { chooseAttachment: () => chooser?.choose() };
}

/**
 * A drop that nothing took must not leave the app: without this the browser opens the file in
 * place of DisPatch (over the rail, the list, Settings, a dialog, the sign-in screen). Over the
 * File Server a dropped link is stopped too. A visible file field keeps its own drop.
 */
export function guardFileDrops(win = window) {
  const stop = (e) => {
    if (e.defaultPrevented) return;                       // a target has it
    const at = e.target && e.target.closest ? e.target : null;
    if (at && at.closest('input[type="file"]')) return;
    const link = at && at.closest('.fs-modal') && [...(e.dataTransfer?.types || [])].includes('text/uri-list');
    if (!dragHasFiles(e) && !link) return;
    e.preventDefault();
    if (e.type === 'dragover') { try { e.dataTransfer.dropEffect = 'none'; } catch { /* read-only */ } }
  };
  win.addEventListener('dragover', stop);
  win.addEventListener('drop', stop);
}
