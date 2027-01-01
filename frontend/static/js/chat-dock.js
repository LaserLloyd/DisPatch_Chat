// The fixed place of a talking character beside its chat. It belongs to the page, not to the
// messages, so scrolling never moves it or takes it away:
//
//   column   at the foot of the chat list, wherever that list is on the screen
//   header   on a phone, or with the list folded away: where the chat's picture is; a press makes it
//   band     a larger one under the header, another press small again; a press on a soft part of the
//            character pokes it instead (the stage does that, and says so: `poked()`)
//
// It can be put away; the same place then offers it back. This file knows only places and buttons:
// what is drawn in `face` and what the character does is js/chat-character.js.

import { t } from './i18n.js?v=5';
import { el, railIcon, RAIL_ICONS } from './util.js?v=25';

export const LARGE_KEY = 'dispatch-chat-character-large';     // '1' = the band, where there is no list

const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key, on) => { try { if (on) localStorage.setItem(key, '1'); else localStorage.removeItem(key); } catch { /* private mode */ } };

/** Where it stands. `list`: the chat list is on the screen; `keyboard`: the phone's keyboard is up. */
export const placeFor = ({ list, large, keyboard }) => (list ? 'column' : large && !keyboard ? 'band' : 'header');

/**
 * `list`, `header` = the page's two homes (`phone()`: the list is a screen of its own there), `picture()` = the header's picture (main.js replaces it at
 * times). `onAway(away)` = its button was pressed. `onControls(node)` = where a control of the
 * character belongs now, or null: beside the header's other buttons.
 */
export function createChatDock({ list, header, picture, phone, onAway, onControls = () => {} }) {
  const face = el('div', { class: 'chat-dock__face', 'aria-hidden': 'true' });
  const size = el('button', { type: 'button', class: 'chat-dock__size' });
  const hide = el('button', { type: 'button', class: 'icon-btn ghost chat-dock__hide', title: t('chat.character_hide'), 'aria-label': t('chat.character_hide'),
    onclick: () => onAway(true) }, [railIcon(RAIL_ICONS.close)]);
  const controls = el('div', { class: 'chat-dock__controls' }, [hide]);
  const back = el('button', { type: 'button', class: 'chat-dock__back', onclick: () => onAway(false) }, [railIcon(RAIL_ICONS.eye), el('span', {})]);
  const node = el('div', { class: 'chat-dock', role: 'group' }, [face, size, controls, back]);
  let place = '';
  let away = false;
  let poke = false;
  const other = () => { write(LARGE_KEY, place !== 'band'); api.update(); };
  size.addEventListener('click', other);
  // In the band the button lets the pointer through to the character (app.css); the keyboard still has it.
  face.addEventListener('pointerdown', () => { poke = false; }, true);
  face.addEventListener('click', () => { if (place === 'band' && !poke) other(); });

  function words() {
    node.setAttribute('aria-label', t('chat.character'));
    for (const [button, key] of [[hide, 'chat.character_hide'], [back, 'chat.character_show'], [size, place === 'band' ? 'chat.character_small' : 'chat.character_large']]) {
      button.title = t(key);
      button.setAttribute('aria-label', t(key));
    }
    back.lastChild.textContent = t('chat.character_show');
  }

  const api = {
    node,
    face,
    get place() { return place; },
    /** The press that is going on landed on a soft part. */
    poked() { poke = true; },
    /** Put away or not: which of its buttons has the keyboard goes along. */
    setAway(on) {
      const focused = node.contains(node.ownerDocument.activeElement);
      away = on;
      node.toggleAttribute('data-away', on);
      api.update();
      if (focused) (on ? back : hide).focus({ preventScroll: true });
    },
    /** Stand where the page has room for it now. */
    update({ keyboard = false } = {}) {
      const next = placeFor({ list: !phone() && list.getClientRects().length > 0, large: read(LARGE_KEY) === '1' && !away, keyboard });
      if (next !== place || !node.isConnected) {
        place = next;
        node.dataset.place = place;
        if (place === 'column') list.append(node);
        else if (place === 'band') header.after(node);
        else picture().after(node);
      }
      words();
      onControls(place === 'header' || away ? null : controls);
    },
    destroy() { onControls(null); node.remove(); },
  };
  return api;
}
