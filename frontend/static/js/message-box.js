// The message box: ThemeForge's part `composer` (ui-theme/parts/ui-composer.js) on the elements
// index.html has for it, so #input, #send, #stop and #attach-btn are there before any script runs.
//
// The part owns the keys (input methods too), the height, the files of each chat with their
// progress and Retry, the words of each chat, the menus for "/" and "@", and which of Stop and
// Send stands in the row. This module says how DisPatch wants it: the sizes, what a file becomes
// in the message, where the unsent words are kept. main.js decides what sending does.
//
// Around the box, in #composer, stay DisPatch's own lines: a message that was not delivered, the
// reply's quote, the picked quick action, an add-on's bar and the foot (js/main.js, js/quick-actions.js).

import { t } from './i18n.js?v=5';

const MB = 1024 * 1024;
const KINDS = {
  image: { mb: 25, kind: 'files.kind_images', name: 'common.image' },
  video: { mb: 200, kind: 'files.kind_videos', name: 'common.video' },
  document: { mb: 50, kind: 'files.kind_files', name: 'common.file' },
};
/** 'image', 'video', or 'document': anything the chat cannot draw is shared as a download. */
export const kindOf = (file) => /^(image|video)\//.exec(file.type)?.[1] || 'document';

/** What the files are in the text of a message: pictures as markdown, films as [[media:...]], the rest as [[doc:...]]. */
export function fileRefs(files) {
  return files.map(({ kind, url, name, id }) => (
    kind === 'document' ? `[[doc:${id}|${name}]]` : kind === 'video' ? `[[media:${url}|${name}]]` : `![${name}](${url})`
  )).join('\n');
}

/** Entries with a word that starts with what was typed. Not "contains": a path like /etc/hosts must stay a path.
 *  Japanese and Chinese put no blank between words, so there any place in the name counts. */
const starting = (items, typed) => items.filter(({ label }) => (/[^\u0000-\u024f]/.test(typed)
  ? label.includes(typed)
  : label.toLowerCase().split(/[\s-]+/).some((w) => w.startsWith(typed.toLowerCase()))));

/**
 * host        where the box stands
 * use         { field, attach, send, stop }: its elements; start, voice: what stands beside the field
 * fileHost    a hidden element for the chooser: the chat's own overlay (js/chatdrop.js) takes the drops
 * upload(file, onProgress, signal)   the server's answer { url, kind, id }
 * drafts      { get, set, clear }: the unsent words of a chat
 * actions()   the quick actions for "/"; agents()  those one may give a task, for "@"
 * onSend({ text, files }), onStop(), onInput(text)
 */
export function createMessageBox({
  host, use, start, voice, fileHost, upload, noPictures, toast, touchOnly, drafts, actions, onAction, agents, onSend, onStop, onInput,
}) {
  const inPage = host.firstElementChild;      // the same box, standing there until now
  const box = window.UIComponents.composer(host, {
    use, start, voice, drafts, onStop, onInput, layout: 'line', queue: true, modEnter: 'line',
    files: {
      zone: fileHost,
      pasteAccept: 'image/*',
      maxSize: (file) => KINDS[kindOf(file)].mb * MB,
      onRefused: (list) => list.forEach(({ file }) => {
        const { mb, kind } = KINDS[kindOf(file)];
        toast(t('files.too_large', { name: file.name, limit: mb, kind: t(kind) }), true);
      }),
      thumbs: () => (noPictures() ? false : 'films'),
      async send(file, { progress, signal }) {
        const kind = kindOf(file);
        const r = await upload(file, (loaded, total) => progress(loaded / total), signal);
        return { url: r.url, id: r.id, kind: r.kind || kind, name: file.name || t(KINDS[kind].name) };
      },
      failed: (e) => t('files.upload_failed', { error: e.message }),
    },
    menus: {
      '/': {
        label: () => t('quick.title'),
        items: (typed) => starting(actions(), typed).map((a) => ({ label: a.label, hint: a.hint, icon: 'zap', run: () => onAction(a) })),
      },
      '@': {
        label: () => t('tasks.menu_assign'), first: true,
        items: (typed) => starting(agents(), typed).map((a) => ({ label: a.label, hint: a.hint, icon: 'bot', insert: `@${a.name}` })),
      },
    },
    onSend: ({ text, files }) => onSend({ text, files: files.map((f) => f.result) }),
  });
  inPage.remove();
  // Alt and Enter sends too where Enter does.
  box.field.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing || e.keyCode === 229 || touchOnly()) return;
    e.preventDefault();
    box.send();
  });
  return box;
}
