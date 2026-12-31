// DisPatch Chat — frontend controller.
// One cohesive module: state, rendering, events, and WebSocket dispatch.
// Leaf modules (util/api/ws/markdown) hold no app state, so there are no cycles.

import { api, setOnLocked, setOnSignInRequired } from './api.js?v=41';
import { ChatSocket } from './ws.js?v=11';
import { renderMarkdown, markdownStream, thinkingEl, thinkingPref, setThinkingPref, enhanceContent, normalizeMediaUrl, isVideoUrl, installMarkdownHandlers, linkifyPlain, retargetLinks, stripMediaSource, toPlainPreview } from './markdown.js?v=47';
import { installChecklists, applyChecklistState } from './checklist.js?v=27';
import { classifyNotice, noticeHeadline } from './notice.js?v=5';
import { acquireInert, el, escapeHtml, glyphless, iconLabel, isMixedContent, loadScript, loadStyle, railIcon, releaseInert, spriteIcon, toastText, RAIL_ICONS, ICON_MAP } from './util.js?v=25';
import { row as setRow, band as setBand, toggle as setToggle } from './settings-ui.js?v=2';
// The formatters come from i18n.js now, not util.js: they need the active
// locale (Intl) and translatable unit labels, which the old hand-rolled 'en-US'
// helpers could never provide. `fmtSize` was renamed `fileSize` on the way over.
import {
  t, tHtml, init as i18nInit, onChange as onI18nChange, languageSelect, localeLoadFailed, hasDictionary,
  relTime, clockTime, dayLabel, dayKey, fileSize,
  n as fmtNumber, percent as fmtPercent, mergeBundle, removeBundle, lang as i18nLang, LANGUAGES,
} from './i18n.js?v=5';
import {
  initReactions, loadReactions, resetReactions, handleReactionFrame, handlePoolFrame,
  mountManager as mountReactionManager, closeManager as unmountReactionManager,
  managerOpen as reactionManagerOpen, repaintManager as repaintReactionManager,
  reactionMessageEl,
} from './reactions.js?v=40';
import { mountDashboard, unmountDashboard, repaintDashboard } from './dashboard.js?v=16';
import { initClients, showClientsTab, clientsTabNav, stopClientsPolling } from './clients.js?v=21';
import {
  initLlmPanel, activateLlmPanel, repaintLlmPanel,
  firstRunCard,
} from './llm.js?v=25';
import { initPrivacy, privacyRow, allowsPersistentSession, privacyEnabled, wipeStudioKeys } from './privacy.js?v=32';
import {
  loadActions as loadQuickActions, currentAction as currentQuickAction,
  clearComposerAction as clearQuickAction, welcomeChips as quickWelcomeChips, actionTagEl,
  wireQuickActions, repaintQuickActions, placeholderOverride as quickPlaceholder,
  setAllowed as setQuickAllowed, setUpload as setQuickUpload, getActions as quickActionList,
} from './quick-actions.js?v=13';
import { initNim, nimEnabled, setNim, canDisableNim, shouldDropMessage, nimRow, setMinimalAvatars } from './nim.js?v=10';
import { renderPinnedRail, pinToggle } from './pins.js?v=41';
// Extensions (docs/extensions.md): installed add-ons — voice chat is the
// DisPatch Voice add-on — mounted into the shell by the loader, through the
// SDK's frozen shell object. With none installed, Settings → Voice explains
// how to add it (voice-absent.js).
import { createLoader, createPaneHost, createAddinTabs } from './extensions.js?v=5';
import {
  EXT_API, installShell, createShell, disposeExtension, emitLocale, emitLocked, emitThreadChange,
} from './ext-sdk.js?v=39';
import { renderVoiceHeard } from './voice-heard.js?v=3';
import {
  maybeShowSignInNotice, armSignInNotice, paintDisclosure, showLandingBanner, landingText, maybeShowPasswordCard,
  noticeStack,
} from './host-notice.js?v=10';
import { renderLockSplit } from './lock-split.js?v=4';
import { createChatDrop, catchFiles } from './chatdrop.js?v=10';
// 4.0 scale round: the rail pages by cursor, a long thread is windowed, and the clean-up cards.
import {
  ThreadPager, showMoreRow, MessageWindow, renderArchiveControl, WINDOW_MAX, MESSAGE_PAGE,
} from './thread-pager.js?v=5';
import { renderStorageCard, renderRetentionCard } from './storage-card.js?v=4';
import { renderOidcCard, linkButtonFor as oidcLinkButtonFor, defaultRequest as oidcRequest } from './oidc-settings.js?v=4';
import { installExpiredImages } from './media-expired.js?v=2';
import { activeLayout, applyLayout, moveItem, saveLayout, wireRailDrag, openArrangeDialog } from './railmenu.js?v=9';
import { renderVoiceAbsent, voiceState, voiceBand } from './voice-absent.js?v=27';
import { mountPluginsSettings, pluginsPaneStale } from './plugins.js?v=36';
import { addBotRow } from './bots-edit.js?v=12';
// 3.0: connections, the schema-driven settings page, character details + starter packs, the
// first-run wizard. Their REST calls live in w5-api.js (api.js is imported at one ?v= by too many
// modules to extend without a cascade).
import { setOnLocked as w5SetOnLocked, failure as w5Failure, w5 as schemaApi, errorText as w5ErrorText } from './w5-api.js?v=8';
// 3.2: the Settings sections, the old tab ids that lead to them, and the settings search.
import {
  SECTIONS, SECTION_IDS, RESERVED_TAB_IDS, resolveSettingsTarget, buildSearchIndex, mountSettingsSearch, createRevealer,
  runSectionHooks, settingsHashRoute, charactersSectionAllowed,
} from './settings-nav.js?v=28';
import { mountSettingsResize } from './settings-resize.js?v=3';
import { mountSettingsHead } from './settings-head.js?v=2';
import { mountConnections } from './connections.js?v=13';
import { mountSchemaRows, invalidateSchema, applyDeviceDefaults } from './settings_schema.js?v=16';
// thread-sections.js owns the Today / System notices / Older bucketing + section-header DOM.
// See the module's top comment for the rule set; this file only decides WHEN
// to render headers (suppressed while search is open) and WHERE the buckets
// go in the threads list.
import {
  bucketThreads, compareThreads, filterSignature, isSystemThread, isSystemId,
  shouldShowThreadSections, threadSectionHeadEl, systemSectionHeadEl, visibleOrder,
} from './thread-sections.js?v=5';
import { isMenuBot, toggleMenuBot, pruneMenuBots, menuBotIds, setMenuScope } from './menubots.js?v=4';
import {
  loadTools, renderToolRail, openTool, closeTool, wireTools, isToolId, railToolDot,
  openFromHash, mountToolsSettings, rememberPrev,
  toolCoversChat, closeAllTools, setToolProfile, notifyActiveThread,
  appForBot, forwardAppFrame, syncAppFrame, setParkedBots, paintToolsGroupDot,
  onHost, toolOpen, findTool, toolGlyph, registerExtTiles, isExtFeature,
  openToolsMenu, closeToolsMenu, toolsMenuOpen, groupFor, extWindowRoot, closeExtWindow, showToolWindow,
} from './tools.js?v=46';
// The app SDK (docs/design/2026-09-25-apps.md). main.js uses one thing from
// it: forApp(id), the bound {api, t} an app's thread hook is mounted with.
import { forApp, api as appApi } from './app-sdk.js?v=17';
import { renderLinkRail, linksSection } from './links.js?v=15';
import { normalizeGalleryRequest, generatedInfo, openGallery, adoptDetailsChoice } from './gallery.js?v=3';
// The local viewer owns its own overlay (built like openLightbox, closed by the
// same closeAllOverlays route). main.js only decides WHEN it may open: host paths
// are an Admin surface, so refuse() is a live callback ("not an Admin") rather than a boolean.
import { openViewer, installViewerHandlers, closeViewer, viewerOpen, textNode } from './viewer.js?v=23';
import { aboutRow } from './about.js?v=28';
// Profiles (Admin / User / Basic): pure decisions (profiles.js), the sign-in /
// setup DOM (signin.js) and Settings -> People (people.js).
import { newChatAllowed, pickNewChatTarget, latestByBot, currentCharacter, reusableEmptyThread, readLastCharacter, rememberCharacter } from './newchat.js?v=4';
import { normalizeRole, isAdminRole, signInMode, avatarSpec, markNode, railGroups, isMineBot } from './profiles.js?v=6';
import {
  renderSignIn, renderSetup, setupPage, renderPasswordForm, paintChip, chipLabel, attachChipMenu, recoverPlan,
} from './signin.js?v=22';
// 3.0 agents: the Tasks page, Assign task / @agent, inline task cards (tasks.js, task_card.js,
// approval_card.js) and Settings -> Agents (agents.js). The server decides who may do what.
import { createTasksUi } from './tasks.js?v=11';
// 4.0 chat-first profiles (Foundation scaffolding: wired once here, filled by the My bots and People
// modules).
import { createWakeCover, refocus, announceSession } from './wake-cover.js?v=1';
import { createTurnLine } from './turn-wait.js?v=4';
import { createCharacterGate, settingOn, setSetting, switchHidden } from './chat-character-gate.js?v=1';
import { openMenu, closeMenu, menuOpen, afterMenu, setScreenTest as setMenuScreenTest } from './menu.js?v=4';
import { createBotRail, reorderRoster } from './bot-rail.js?v=1';
import { initMyBots, copyMenuItem } from './my-bots.js?v=15';
import { initCharactersPage, mountCharactersPage, refreshCharactersPage, unmountCharactersPage, charactersMe, railDragAllowed, saveRailOrder } from './characters-page.js?v=27';
import { packDialog } from './pack-dialog.js?v=4';
import { initBotEditor } from './bot-editor.js?v=8';
import { initAccountReset } from './account-reset.js?v=10';
import { initProfilePicture } from './profile-picture.js?v=12';
import { initPeoplePerms } from './people-perms.js?v=14';
import { mountAgentsSettings } from './agents.js?v=10';
import { pushRow, rebindPushAfterResume } from './push.js?v=7';
import { imageJobMessageEl } from './imagejobs.js?v=10';
import { handoffBodyMarkdown, handoffStripEl } from './advisor.js?v=7';
import { setHTML } from './trusted-html.js?v=1';
import {
  THINKING_LEVELS, normalizeModelOptions, meterText, prefsPatchFrom, latestContextBudget,
} from './modelchip.js?v=3';
import {
  createStore, createCachePainter, TIER_FULL, MESSAGE_CACHE_ROWS,
} from './store.js?v=3';

// ===================== Popout mode =====================
// /?popout=1&thread=<id>&bot=<botId> boots straight into ONE conversation with
// all navigation chrome hidden — the target of the chat-header ⧉ button, so
// several conversations can run side by side in their own windows. The class
// goes on <body> before the first render so the rails never flash into view.
const POPOUT_PARAMS = new URLSearchParams(location.search);
const POPOUT = POPOUT_PARAMS.get('popout') === '1';
if (POPOUT) document.body.classList.add('popout');

// ===================== State =====================
const state = {
  bots: [],
  selectedBotId: null,
  threads: [],
  activeThreadId: null,
  activeThread: null,
  messages: [],
  thinking: {},        // thread_id -> bool
  threadBot: {},       // thread_id -> bot_id (for sidebar dots across bots)
  threadKind: {},      // thread_id -> 'chat' | 'system' (also for unloaded threads)
  attention: {},       // thread_id -> ISO time of oldest unread needing a person, or null
  connected: false,
  attachments: [],     // [{url, name}]
  hasMoreOlder: false, // active thread has older pages to scroll back into
  loadingOlder: false, // a "Load earlier" request is in flight
  threadsView: 'chats', // the rail shows 'chats' or the 'archived' view of the selected character
  streamingIds: new Set(), // message ids currently being streamed
  failed: {},          // thread_id -> why its last question got no answer (paintFailure)
  unread: {},          // thread_id -> ISO time of oldest unread bot message
  progress: {},        // thread_id -> live working items (thinking/tool calls)
  turnPhase: {},       // thread_id -> gateway phase string ('starting_model', 'tool:brave_search', …)
  turnSince: {},       // thread_id -> when the running turn began, by this page's clock (ms)
  // thread_id -> the gateway's own refusal sentence (AgentRefused), while it
  // stands. Set when an 'error' frame carries `refused: true`; cleared when a
  // new turn starts on that thread (a resend/correction is underway) or when
  // the operator applies a change from the picker. The preference itself is
  // never touched by this — see run_agent_turn's AgentRefused handling.
  modelChipWarn: {},
  scrollPositions: {}, // thread_id -> last scrollTop when user navigated away
  drafts: new Set(),   // thread ids with unsent composer text (the "Draft" label)
  auth: { pinSet: false, authenticated: false, lockTimeout: 600, minPin: 4, recoveryPath: '', configPath: '', rememberDays: 0, remembered: false, trustedDevices: 0,
    claimed: false, ownerExists: false, setupRequired: false, signedIn: false, role: 'admin', protected: false, profile: null, needsPassword: false, profiles: [],
    lockTarget: 'profile_list', defaultProfile: null },
  role: 'admin',       // 4.0: admin | user | basic (an open install, with nobody to sign in, acts as admin)
  started: false,      // app has booted (bots loaded, socket connected)
  harnessEnabled: false, // server-side feature flag (DISPATCH_HARNESS); full-session only
  // DeepSeek Harness pane: last /api/harness/status payload (service + models),
  // the headless-job ledger the server broadcasts, and the LIVE SESSION list
  // (launched sessions; one leaves the list when it is stopped).
  harness: {
    status: null,
    jobs: { running: false, current: null, history: [] },
    sessions: { sessions: [], running: 0, limit: 4 },
  },
  mailEnabled: false, // server-side feature flag (mail_available()); full-session only
  clientsEnabled: false, // server-side feature flag (practice_available()); full-session only
  studioforgeEnabled: false, // server-side feature flag (DISPATCH_STUDIOFORGE + a URL); full-session only
  // StudioForge pane: last /api/studioforge/status payload, plus whether THIS
  // browser could reach the panel (a separate question from whether the server
  // could — see studioforgeProbe).
  studioforge: { status: null, clientReachable: null },
  // Today / System notices / Older section bucketing — cached across repaints. The signature
  // captures everything that can move a thread between buckets, so a WS frame
  // that doesn't change `state.threads` (the common heartbeat) skips
  // re-bucketing. Cleared implicitly when state.threads is reassigned
  // (different array reference → different signature by construction).
  _lastSectionSig: null,
  _lastSections: null,
  _renderedIds: [],    // thread ids painted by the last renderThreads(), in DOM order
  // threadId → 'user' | 'assistant' | 'system'. Currently unused for
  // bucketing — the backend does not expose role on the thread row — but the
  // map is wired in so the (b) "user-message within 7 days" rule can be
  // turned on by populating it from the WS message frames. See the open issue
  // in the report.
  lastMessageRole: new Map(),
  // The message a "Reply" tap has staged for the NEXT send, or null. Cleared
  // on send and on a real thread switch (see openThread) — a quote must not
  // silently follow the composer into a different conversation.
  // {id, role, text} — `text` is a client-side PREVIEW (see quotePreview);
  // the canonical reply_excerpt is computed server-side once the message
  // that quotes it actually exists.
  replyTarget: null,
};

// The DeepSeek Harness (dsh) pane is rendered as a pseudo-bot in the sidebar
// (Admins only). Its id never collides with a real OpenClaw agent id.
const HARNESS_ID = 'deepseek-harness';
// And for the StudioForge control panel (the LLM rig's own web UI, embedded).
const STUDIOFORGE_ID = 'studioforge-panel';
// Emails tab (MailForge dashboard, embedded via its own launch URL).
const MAIL_ID = 'mail-panel';
// Clients tab (a client pipeline on this computer, native UI).
const CLIENTS_ID = 'clients-panel';
// Which bots a profile sees is decided SERVER-side (its own bots, plus the household bots it may
// use): /api/bots and the WS hello already carry exactly that list, so state.bots is the right one.

// ===================== Unread tracking =====================
// An unread dot auto-dismisses once its triggering response is older than this:
// a pending dot that's been sitting for over a day has clearly been seen (or no
// longer matters), so it clears itself instead of lingering indefinitely.
const UNREAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;   // unread >24h -> dot turns off

function isFreshUnread(iso) {
  if (!iso) return false;
  return (Date.now() - new Date(iso).getTime()) <= UNREAD_MAX_AGE_MS;
}

function unreadDotClass(iso) {
  return isFreshUnread(iso) ? ' unread' : '';
}

function currentProfileId() {
  const p = state.auth && state.auth.profile;
  if (typeof p === 'string') return p || 'default';
  return (p && p.id) || 'default';
}

function systemNoticesKey() {
  return `dp-sysnotices-open:${currentProfileId()}`;
}

function isSystemNoticesOpen() {
  try { return localStorage.getItem(systemNoticesKey()) === '1'; } catch { return false; }
}

function setSystemNoticesOpen(open) {
  try { localStorage.setItem(systemNoticesKey(), open ? '1' : '0'); } catch {}
}

function syncUnreadFromThread(t) {
  if (!t || !t.id) return;
  if (t.unread_since && t.id !== state.activeThreadId) state.unread[t.id] = t.unread_since;
  else delete state.unread[t.id];
}

function oldestUnreadByBot() {
  const map = {};
  for (const [tid, since] of Object.entries(state.unread)) {
    // A stale unread (>24h) no longer lights its bot dot — but a fresher unread
    // on the SAME bot still does, so skip stale entries rather than the whole bot.
    if (!isFreshUnread(since)) continue;
    // A system thread's unread must not keep this bot's dot lit — that dot is
    // the one signal that says "this bot needs you" — unless the thread is
    // carrying attention_since, which means a person is actually needed.
    if (isSystemId(tid, state.threadKind) && !state.attention[tid]) continue;
    const b = state.threadBot[tid];
    if (!b) continue;
    if (!map[b] || since < map[b]) map[b] = since;
  }
  return map;
}

function markThreadRead(id) {
  if (!id) return;
  const had = !!state.unread[id] || !!state.attention[id];
  delete state.unread[id];
  delete state.attention[id];
  for (const th of state.threads) {
    if (th && th.id === id && th.attention_since) th.attention_since = null;
  }
  if (state.activeThread && state.activeThread.id === id && state.activeThread.attention_since) {
    state.activeThread.attention_since = null;
  }
  api.markRead(id).catch(() => {});
  if (had) { renderSidebar(); renderThreads(); }
}

// Pull the cross-bot unread map (sidebar dots need threads we haven't loaded).
async function refreshUnread() {
  try {
    const r = await api.unread();
    state.unread = {};
    for (const u of (r.unread || [])) {
      if (u.thread_id === state.activeThreadId) continue;
      state.unread[u.thread_id] = u.unread_since;
      state.threadKind[u.thread_id] = u.kind || 'chat';
      state.attention[u.thread_id] = u.attention_since || null;
      if (!state.threadBot[u.thread_id]) state.threadBot[u.thread_id] = u.bot_id;
    }
    renderSidebar(); renderThreads();
  } catch { /* non-critical */ }
}

const $ = (id) => document.getElementById(id);
const dom = {};
['app', 'sidebar', 'bot-list', 'manage-bots', 'theme-toggle', 'tl-bot-switch', 'tl-switch-dot', 'rail-scrim',
 'tl-avatar', 'tl-botname', 'tl-model', 'new-chat',
 'threads', 'back-btn', 'ch-avatar', 'ch-title', 'ch-sub', 'ch-model', 'popout-btn', 'thread-menu-btn',
 'messages', 'chat-empty', 'scroll-bottom', 'composer', 'input', 'send', 'stop',
 // Per-thread model/thinking override chip + its picker (Feature 7).
 'ch-modelchip', 'ch-modelchip-label', 'model-picker', 'mp-model', 'mp-thinking-row',
 'mp-thinking', 'mp-context', 'mp-warning', 'mp-reset', 'mp-apply',
 'char-count', 'waiting', 'attach-btn', 'attach-preview', 'mobile-tabs',
 'app-thread-host',
 'retry-chip', 'retry-chip-btn', 'quick-btn',
 'reply-chip', 'reply-chip-label', 'reply-chip-excerpt', 'reply-chip-cancel',
 'botmanager-backdrop', 'botmanager', 'bm-close', 'toast', 'reconnect',
 'collapse-threads', 'expand-threads', 'crop-backdrop', 'crop-img', 'crop-box',
 'crop-stage', 'crop-size', 'crop-save', 'crop-close', 'crop-title', 'crop-discard', 'crop-retry',
 'fs-chip', 'fileserver-backdrop', 'fs-list', 'fs-upload-btn', 'fs-close',
 
 // Settings (3.2): the section nav, its search and back button, the seven panes.
 'settings-tabs', 'settings-back', 'settings-title-pane', 'settings-search', 'settings-search-results',
 'spane-appearance', 'spane-account', 'spane-voice', 'spane-characters', 'spane-connections',
 'spane-people', 'spane-plugins', 'spane-system', 'sfoot-health', 'avatar-pool-panel',
 // Extensions: the chat-header action slot, the Settings → Voice tab and its body.
 'chat-actions-ext', 'composer-ext', 'composer-ext-bar', 'stab-voice', 'ext-pane-voice',
 // Sign-in / lock / security
 'lock-screen', 'lock-title', 'lock-sub', 'lock-dots', 'lock-error', 'keypad',
 'lock-submit', 'lock-forgot', 'lock-cancel', 'lock-recover', 'lock-recover-hint', 'recover-code', 'recover-new-pin',
 'recover-cancel', 'recover-submit', 'lock-now', 'bm-lock',
 'sec-current-wrap', 'sec-current', 'sec-new',
 'sec-new-label', 'sec-confirm', 'sec-error', 'sec-save', 'sec-remove',
 'sec-status-line',
 // The recovery note is rendered as ONE interpolated HTML string, so the two
 // <code> path elements inside it are created by the translation, not held here.
 'sec-note',
 'lock-remember-row', 'lock-remember',
 'lock-nim-row', 'lock-nim',
 // 3.0 profiles: tiles host, rail chip + menu, setup/notice overlays, first-run card, account block
 'lock-tiles', 'lock-split', 'dev-body-device', 'profile-chip', 'switch-profile', 'setup-screen', 'setup-card',
 'firstrun-card', 'firstrun-open', 'firstrun-dismiss', 'sec-account',
 'acct-change', 'acct-change-row', 'acct-password-host', 'acct-who', 'sec-pin-form', 'sec-cancel',
 'bm-avatar-select', 'bm-avatar-style-row', 'bm-lang-row',
 // Redesign 2026: status, search, recovery, transcript bridge, a11y
 'conn-dot', 'sb-count', 'sr-live', 'sr-status', 'sr-alert', 'search-btn',
 'search-backdrop', 'search-close', 'search-input', 'search-results',
 'open-recovery', 'recover-backdrop', 'recover-close', 'recover-all',
 'browse-sessions', 'recover-result', 'recover-done',
 'tx-backdrop', 'tx-close', 'tx-title', 'tx-summary', 'tx-filter',
 'tx-import', 'tx-list',
 // DeepSeek Harness pane
 'harness-view', 'harness-back', 'harness-subtitle', 'harness-tab-ui', 'harness-tab-jobs',
 'harness-open', 'harness-pane-ui', 'harness-pane-jobs', 'harness-frame', 'harness-note',
 'harness-note-text', 'harness-note-hint', 'harness-job-form', 'harness-task', 'harness-cwd',
 'harness-run', 'harness-cancel', 'harness-jobs', 'harness-dot', 'harness-status-label',
 'harness-tab-sessions', 'harness-pane-sessions', 'harness-session-form',
 'harness-session-task', 'harness-session-cwd', 'harness-session-model',
 'harness-session-run', 'harness-sessions',
 'harness-model', 'harness-sf-link', 'harness-start', 'harness-restart', 'harness-stop',
 // StudioForge panel pane
 'studioforge-view', 'studioforge-back', 'studioforge-subtitle', 'studioforge-open',
 'studioforge-pane', 'studioforge-frame', 'studioforge-note', 'studioforge-note-text',
 'studioforge-note-hint', 'studioforge-dot', 'studioforge-status-label', 'studioforge-url',
 // Emails tab pane
 'mail-view', 'mail-back', 'mail-subtitle', 'mail-open', 'mail-pane', 'mail-frame',
 'mail-note', 'mail-note-text', 'mail-note-hint', 'mail-dot', 'mail-status-label',
 // Clients tab pane
 'clients-view', 'clients-back', 'clients-subtitle', 'clients-tabnav', 'clients-root',
 'clients-job-strip',
 // An extension's tool pane (shell.tools.openPane — the voice add-on's tools)
 'ext-tool-view', 'ext-tool-back', 'ext-tool-icon', 'ext-tool-title',
 'ext-tool-subtitle', 'ext-tool-root',
].forEach((id) => { dom[id] = $(id); });

const botById = (id) => state.bots.find((b) => b.id === id);
// Phone (one pane, tab bar) to 599px, tablet (two panes) to 1023px, then the desktop's rail; as app.css.
const PHONE_MQ = '(max-width: 599px)';
const isMobile = () => window.matchMedia(PHONE_MQ).matches;
const TABLET_MQ = '(min-width: 600px) and (max-width: 1023px)';
const isTablet = () => window.matchMedia(TABLET_MQ).matches;
const lessMotion = () => !!window.UIComponents?.still?.();
const touchOnly = () => window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(any-pointer: fine)').matches;

// ===================== i18n helpers =====================
// One gigabyte figure, formatted by the locale (so 12.3 reads 12,3 in de/fr).
const gb = (bytes) => fmtNumber(bytes, { maximumFractionDigits: 1 });

/** Point a static node at a translation key AND write the text in one step.
 *
 *  Used wherever a node's key is STATE-dependent — Pin/Unpin, Transcript vs
 *  "<bot> — agent sessions", New PIN vs Create PIN. Writing bare text would work
 *  until the next language switch, when i18n's DOM pass re-renders the node from
 *  whichever key the markup shipped with and silently reverts the state. Moving
 *  the key instead keeps that pass correct forever.
 */
function setI18nText(node, key, vars) {
  if (!node) return;
  node.setAttribute('data-i18n', key);
  if (vars) node.setAttribute('data-i18n-vars', JSON.stringify(vars));
  else node.removeAttribute('data-i18n-vars');
  node.textContent = t(key, vars);
}

/** The same for the two strings that carry our own markup. */
function setI18nHtml(node, key, vars) {
  if (!node) return;
  node.setAttribute('data-i18n-html', key);
  if (vars) node.setAttribute('data-i18n-vars', JSON.stringify(vars));
  else node.removeAttribute('data-i18n-vars');
  // tHtml escapes the vars (see i18n.js), so call sites pass RAW values.
  setHTML(node, tHtml(key, vars));
}

// ===================== Avatars / bots helpers =====================
// state.bots is exactly what the server lists for this profile: its own characters,
// plus the household characters it may use and that are not hidden from its rail (a hidden
// one is listed only when the profile's own list names it). What the rail and Ctrl-K draw is
// this, minus the household characters the profile owns a copy of, with its own first
// (profiles.js railGroups): one name, one button.
function visibleBots() {
  const g = railGroups(state.bots);
  return [...g.mine, ...g.household];
}

function botLetter(bot) {
  const n = (bot && bot.name ? bot.name : '?').trim();
  return (n.charAt(0) || '?').toUpperCase();
}

// Deterministic hue per character so letter-block avatars read as distinct
// (each bot gets a stable colour from its id/name instead of one flat grey).
function letterAvatarHue(bot) {
  const s = String((bot && (bot.id || bot.name)) || '?');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 360;
}

// Colour a bot's NAME by its first letter (minimal-avatar mode). Mnemonic where a
// colour name exists (B→Blue, C→Cyan, F→Fuchsia, G→Green, R→Red, Y→Yellow…), a
// spread hue otherwise. Bots sharing a first letter share a hue by design ("go by
// first letter"). The returned hue feeds a light-dark() pair in CSS, so contrast
// holds in both themes (see app.css --name-hue). Non-A–Z names fall back to the
// id-hash hue so they still read as distinct.
const LETTER_HUE = {
  A: 25, B: 220, C: 190, D: 280, E: 150, F: 325, G: 130, H: 255,
  I: 245, J: 165, K: 50, L: 95, M: 305, N: 235, O: 35, P: 285,
  Q: 200, R: 0, S: 210, T: 175, U: 240, V: 270, W: 15, X: 315,
  Y: 55, Z: 110,
};
function nameHue(bot) {
  const L = botLetter(bot);
  return Object.prototype.hasOwnProperty.call(LETTER_HUE, L) ? LETTER_HUE[L] : letterAvatarHue(bot);
}
// A name <span> tinted by its first-letter hue (CSS reads --name-hue).
function nameSpan(cls, text, bot) {
  const s = el('span', { class: cls, text });
  s.style.setProperty('--name-hue', nameHue(bot));
  return s;
}
// A bot may pin an explicit avatar colour (config `color`, any CSS colour). When
// set it overrides the id-derived hue — used to pull a character clear of a
// neighbour it would otherwise clash with. Returns {base, dark, border}.
function avatarPalette(bot) {
  const custom = bot && typeof bot.color === 'string' ? bot.color.trim() : '';
  if (custom) {
    return {
      base: custom,
      dark: `color-mix(in srgb, ${custom}, #000 28%)`,
      border: `color-mix(in srgb, ${custom}, #fff 22%)`,
    };
  }
  const hue = letterAvatarHue(bot);
  return {
    base: `hsl(${hue} 55% 45%)`,
    dark: `hsl(${(hue + 38) % 360} 58% 32%)`,
    border: `hsl(${hue} 45% 55%)`,
  };
}
// Paint a letter-block <div> with its character colour. Inline styles override
// the flat .letter-avatar CSS default. Returns the node for chaining.
function tintLetterAvatar(node, bot) {
  const p = avatarPalette(bot);
  node.style.background = `linear-gradient(135deg, ${p.base}, ${p.dark})`;
  node.style.color = '#fff';
  node.style.borderColor = p.border;
  return node;
}
// The letter is drawn by CSS (.letter-avatar[data-letter]::before), not a text node: it is
// decoration next to the name, and as text it joined the name of every rail button and thread
// row ("N Nova"), so a control's visible words no longer matched its accessible name (axe
// label-content-name-mismatch; a speech-input user saying "Nova" has to hit the button).
function letterAvatarNode(bot, baseClass) {
  return tintLetterAvatar(
    el('div', { class: `${baseClass} letter-avatar`, dataset: { letter: botLetter(bot) }, 'aria-hidden': 'true' }), bot);
}

// An avatar node for a bot: the bot's avatar image, with a coloured letter-block
// fallback if there's no URL or the image fails to load. The server only lists
// the bots this profile may use and serves only their avatar files.
function systemAvatarNode() {
  return el('span', {
    class: 'thread-avatar thread-avatar--system',
    role: 'img',
    'aria-label': t('threads.section.system'),
  }, [railIcon(RAIL_ICONS.gear)]);
}

/** The avatar for a THREAD row — the face the bot had when this chat started.
 *
 *  Avatars can rotate (this install swaps daily), so rendering every row
 *  against the CURRENT picture makes a month of conversations look identical.
 *  A thread carries `avatar_url` when the server captured a snapshot at
 *  creation; older threads have none and fall back to the live avatar, which
 *  is exactly what they showed before the feature existed.
 *
 *  NIM is honoured by delegating: no snapshot <img> is built when pictures are
 *  off, so nothing is fetched — same rule, one place.
 */
function threadAvatarNode(th, bot) {
  if (isSystemThread(th)) return systemAvatarNode();
  if (!th || !th.avatar_url || nimEnabled()) return avatarNode(bot, 'thread-avatar');
  // The thread's OWN historical avatar, full-resolution — not the bot's
  // current one. Clicking a chat from June must not open today's face.
  const img = el('img', {
    class: 'thread-avatar', src: th.avatar_url, alt: '', draggable: 'false',
    loading: 'lazy',
  });
  setFullRes(img, `${th.avatar_url}${th.avatar_url.includes('?') ? '&' : '?'}full=1`);
  // A snapshot can go missing (pruned, or the data dir moved). Fall back to
  // the live avatar rather than leaving a broken image in the list.
  img.addEventListener('error', () => {
    if (img.isConnected) img.replaceWith(avatarNode(bot, 'thread-avatar'));
  });
  return img;
}

// The face a thread WEARS, as opposed to the face its bot wears today.
//
// A conversation is a moment. Repainting it with the bot's current avatar
// rewrites that moment every time the picture changes — open a thread from
// June and it is wearing today's face, in the header and against every line
// the agent said. The thread list already pinned its snapshot; the chat did
// not, so entering a thread silently undid it.
//
// Returns null when there is no snapshot (or in No-Image Mode), which means
// "fall back to the live avatar" — the ordinary path for a new thread.
function threadFaceUrl(th) {
  if (!th || !th.avatar_url || nimEnabled()) return null;
  return th.avatar_url;
}

function threadFaceFullUrl(th) {
  const u = threadFaceUrl(th);
  return u ? `${u}${u.includes('?') ? '&' : '?'}full=1` : null;
}

function avatarNode(bot, baseClass, thread) {
  // A message avatar belongs to the conversation it is in, not to the roster.
  // `thread` is passed by the in-chat call sites; the left rail passes nothing
  // and keeps showing the bot's current face, which is what the rail is for.
  const pinned = thread ? threadFaceUrl(thread) : null;
  const url = pinned || (bot ? bot.avatar_url : '');
  // No avatar URL at all → letter block straight away (avoids an empty <img>
  // that fires a spurious error).
  if (!url) return letterAvatarNode(bot, baseClass);
  // No-Image Mode: return the letter block instead of an <img>. The CSS would
  // hide the picture either way, but building the <img> DOWNLOADS it — caught
  // by the end-to-end network assertion, which saw three avatar fetches on a
  // screen showing no avatars. Hiding a picture you already fetched is exactly
  // the dishonest implementation this feature is supposed to avoid, so the
  // element must never be created.
  if (nimEnabled()) return letterAvatarNode(bot, baseClass);
  // A thread row is named by its own words; the bot's name as alt text would only lead them.
  const img = el('img', { class: baseClass, src: url, alt: bot && baseClass !== 'thread-avatar' ? bot.name : '', draggable: 'false' });
  // Every SHOWN avatar opens its full-res original; the left rail is the one
  // exception (those avatars ARE the button that opens the chat — navigation,
  // not subject).
  if (bot && baseClass !== 'bot-avatar') {
    setFullRes(img, pinned ? threadFaceFullUrl(thread)
                           : `/api/bots/${encodeURIComponent(bot.id)}/avatar/full`);
  }
  // Fall back to a letter block only on a genuine load failure of a still-mounted
  // node. An aborted load from a re-render (node detached) must NOT downgrade —
  // the fresh render already created a new <img>, so acting here would be wrong.
  img.addEventListener('error', () => {
    if (img.isConnected) img.replaceWith(letterAvatarNode(bot, baseClass));
  });
  return img;
}

// Header avatars are fixed elements referenced by id. They render as an <img>
// with a letter <div> only as a no-URL fallback. The click-to-zoom handler is
// re-attached whenever we (re)create the <img> (replaceWith() discards the
// listener wired at startup).
function headerAvatarClickBot(key) {
  return key === 'ch-avatar'
    ? (state.activeThread?.bot_id || state.selectedBotId)
    : state.selectedBotId;
}
function paintHeaderAvatar(key, bot, thread) {
  const cur = dom[key];
  if (!cur) return;
  const baseClass = cur.classList[0] || key;
  if (key === 'ch-avatar' && isSystemThread(thread)) {
    moodHeaderEpoch += 1;
    if (cur.tagName !== 'SPAN' || !cur.classList.contains('thread-avatar--system') || !cur.firstChild) {
      const icon = el('span', {
        id: cur.id,
        class: `${baseClass} thread-avatar--system`,
        role: 'img',
        'aria-label': t('threads.section.system'),
      }, [railIcon(RAIL_ICONS.gear)]);
      cur.replaceWith(icon);
      dom[key] = icon;
    } else {
      cur.setAttribute('aria-label', t('threads.section.system'));
    }
    return;
  }
  // Any REAL repaint of the chat header (thread switch, avatar change, a NIM
  // toggle) must invalidate a mood-face flash's pending restore — see
  // flashHeaderMoodFace. Bumping here, unconditionally, means the restore
  // timer only ever fires when nothing legitimate has repainted the header
  // since it started, whether that something was another mood flash or this
  // ordinary paint.
  // `thread` is passed only by the CHAT header. The thread-list header sits
  // above every thread at once, so it keeps showing the bot's current face.
  const pinned = thread ? threadFaceUrl(thread) : null;
  // NIM takes the no-URL branch: a letter <div>, never an <img>. Same reason as
  // avatarNode — an <img> is a download, and CSS hiding it afterwards does not
  // un-send the request.
  const url = (bot && !nimEnabled()) ? (pinned || bot.avatar_url) : '';
  // A mood face is showing and this paint would put the SAME base picture
  // back: keep the face. Every live reply is followed by a thread_update,
  // which repaints the header — so the 30 s face lasted 1–2 ms (measured:
  // avatar → face → avatar within one frame). Only a real change of picture
  // (thread switch, avatar change, NIM) ends it early.
  const keepMood = key === 'ch-avatar' && cur.tagName === 'IMG' && !!url
    && cur._moodActive && cur.dataset.base === url;
  if (key === 'ch-avatar' && !keepMood) moodHeaderEpoch += 1;
  // Inside the bot switcher <button> only phrasing content belongs: a <span>.
  const letterTag = key === 'tl-avatar' ? 'SPAN' : 'DIV';
  if (!url) {
    if (cur.tagName !== letterTag) {
      const d = el(letterTag.toLowerCase(), { id: cur.id, class: `${baseClass} letter-avatar` });
      cur.replaceWith(d);
      dom[key] = d;
    }
    dom[key].textContent = botLetter(bot);
    tintLetterAvatar(dom[key], bot);
  } else {
    if (cur.tagName !== 'IMG') {
      const img = el('img', { id: cur.id, class: baseClass, alt: bot ? bot.name : '' });
      cur.replaceWith(img);
      dom[key] = img;
    }
    // Click-to-zoom. Re-pointed on EVERY paint, not latched behind a flag: the header is
    // reused across threads, so a one-shot wiring would leave the previous thread's
    // picture behind the click.
    setFullRes(dom[key], pinned ? threadFaceFullUrl(thread)
      : `/api/bots/${encodeURIComponent(headerAvatarClickBot(key) || '')}/avatar/full`);
    dom[key].dataset.base = url;
    if (!keepMood) dom[key].src = url;
  }
}

// ===================== Mood face (feature 22) =====================
// A reply that earned metadata.mood (see _prepare_persist / avatar_pool.
// has_mood_face) swaps the header avatar and that bubble's own avatar to the
// mood's face for a short window, then reverts. Two DOM targets, one rule:
// never touch anything until the picture is confirmed to load — the ordinary
// avatar <img>s already carry an `error` handler that permanently downgrades
// them to a letter block on a genuine failure (see avatarNode / the
// `cur.tagName !== 'IMG'` branch above), and a missing mood face must not
// trip that and cost the bot its real picture. Preloading with a throwaway
// Image() means `.src` on the visible element is only ever set to a URL that
// is already known good.
const MOOD_FACE_MS = 30000;
let moodHeaderEpoch = 0;

// Applies to ONE message's own bubble avatar. Independent per element — each
// bubble is built once for that message, so there is nothing to invalidate
// beyond "is this node still on screen".
function flashBubbleMoodFace(imgEl, url) {
  const probe = new Image();
  probe.onload = () => {
    if (!imgEl.isConnected) return;
    const original = imgEl.src;
    imgEl.src = probe.src;
    setTimeout(() => {
      if (imgEl.isConnected && imgEl.src === probe.src) imgEl.src = original;
    }, MOOD_FACE_MS);
  };
  probe.src = url;
}

// Applies to the CHAT header, which is a fixed element reused across threads
// (paintHeaderAvatar repaints it in place). moodHeaderEpoch is what keeps a
// slow-arriving restore from a PREVIOUS mood flash — or from one whose
// message has scrolled out of relevance — clobbering whatever legitimately
// owns the header now: every real repaint AND every new flash bumps it, and
// a pending restore only acts while its own epoch is still current.
function flashHeaderMoodFace(hdr, url, threadId) {
  const probe = new Image();
  probe.onload = () => {
    // The header may belong to a different thread, or a different <img>
    // entirely (paintHeaderAvatar swaps DIV<->IMG), by the time this lands.
    if (dom['ch-avatar'] !== hdr || !hdr.isConnected) return;
    if (state.activeThreadId !== threadId) return;
    const original = hdr.src;
    const epoch = (moodHeaderEpoch += 1);
    hdr._moodActive = true;
    hdr.src = probe.src;
    setTimeout(() => {
      hdr._moodActive = false;
      // Restore to the picture the header WANTS now (dataset.base), which a
      // kept-through paint may have re-pointed, not the one from 30 s ago.
      if (epoch === moodHeaderEpoch && hdr.isConnected) hdr.src = hdr.dataset.base || original;
    }, MOOD_FACE_MS);
  };
  probe.src = url;
}

// Entry point: called once, right when a live reply lands in view — never
// from a full re-render (reopening an old thread must not re-flash a mood
// face that fired minutes or days ago). `rowEl` is the message's own DOM
// node, already in the document.
//
// Gated on NIM only, matching avatarNode/paintHeaderAvatar's own avatar-
// visibility rule — the server route enforces the actual per-bot check and
// simply refuses otherwise, which the probe's onerror (a no-op: nothing was
// ever touched) absorbs.
function maybeFlashMoodFace(msg, rowEl) {
  if (!msg || !msg.metadata || !msg.metadata.mood) return;
  if (nimEnabled() || !rowEl) return;
  const url = `/api/messages/${encodeURIComponent(msg.id)}/mood-face`;
  const avatarEl = rowEl.querySelector ? rowEl.querySelector('.msg-avatar') : null;
  if (avatarEl && avatarEl.tagName === 'IMG') flashBubbleMoodFace(avatarEl, url);
  if (msg.thread_id === state.activeThreadId) {
    const hdr = dom['ch-avatar'];
    if (hdr && hdr.tagName === 'IMG') flashHeaderMoodFace(hdr, url, msg.thread_id);
  }
}

// ===================== Toast / overlay =====================
let toastTimer;
function toast(msg, isError = false, { undo = null, ms = 0 } = {}) {
  // Behind the sign-in gate every failing call is just "sign in first"; the
  // screen already says so, and a red toast under it helps nobody.
  if (isError && (gateBusy || gateOverlayOpen())) return;
  // Callers pass e.message straight through; it starts with "409: ".
  msg = toastText(msg);
  dom.toast.textContent = msg;
  dom.toast.className = 'toast' + (isError ? ' error' : '');
  // 3.2: a setting that applied at once can be taken back for a few seconds.
  if (typeof undo === 'function') {
    const b = el('button', { type: 'button', class: 'toast-undo', text: t('common.undo') });
    b.addEventListener('click', () => { dom.toast.classList.add('hidden'); undo(); });
    dom.toast.append(' ', b);
    dom.toast.classList.add('has-action');
  }
  clearTimeout(toastTimer);
  // ms: a shorter life for a toast that only confirms (4.3: "Signed in as ..." sat over
  // the phone's Settings rows for 4 s).
  toastTimer = setTimeout(() => dom.toast.classList.add('hidden'), ms > 0 ? ms : (typeof undo === 'function' ? 6000 : 4000));
  // Toasts carry nearly every failure in the app (upload, delete, rename,
  // "not connected"). Route them to the live regions too, errors assertively,
  // or they are invisible to assistive tech.
  announce(msg, isError);
}

function setConnected(ok) {
  state.connected = ok;
  // A reply in the making when the link broke: if it is not there when the link is back, say so.
  if (!ok) for (const [tid, on] of Object.entries(state.thinking)) if (on) state.failed[tid] ||= { text: t('msg.unanswered') };
  dom.reconnect.classList.toggle('hidden', ok);
  const dot = dom['conn-dot'];
  if (dot) {
    // Grey "offline" when the browser knows there's no network; amber pulse
    // while actively reconnecting on a live network.
    const offline = !ok && navigator.onLine === false;
    dot.classList.toggle('reconnecting', !ok && !offline);
    dot.classList.toggle('offline', offline);
    dot.title = t(ok ? 'conn.connected' : offline ? 'conn.offline' : 'conn.reconnecting');
    // role="img" (index.html): the name says the state too, not only "Connection status".
    dot.setAttribute('aria-label', `${t('conn.aria')}: ${dot.title}`);
  }
  if (state.started) reflectComposerState();
}

// Screen-reader announcements: new/streamed messages politely, errors assertively.
function announce(text, assertive = false, region = 'sr-live') {
  const node = assertive ? dom['sr-alert'] : dom[region];
  if (!node || !text) return;
  // Toggling content forces AT to re-read even on identical text.
  node.textContent = '';
  setTimeout(() => { node.textContent = String(text).slice(0, 220); }, 30);
}

function announceMessage(msg) {
  if (!msg || msg.role === 'user' || (msg.metadata && msg.metadata.sub)) return;
  const bot = botById(state.threadBot[msg.thread_id]) || botById(state.activeThread?.bot_id);
  const who = (bot && bot.name) ? bot.name : t('common.assistant');
  const body = (msg.content || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (body) announce(t('msg.announce_reply', { name: who, text: body }));
}

// ===================== Mobile view switching =====================
function setView(view) {
  const left = dom.app.dataset.view === 'chat' && view !== 'chat';
  dom.app.dataset.view = view;
  if (left && isMobile()) renderThreads();   // an empty chat just left is no longer listed
  // The phone hides its tab bar in a conversation by this class (app.css), not by
  // body:has(): a browser without :has() must never get the bar over the composer.
  document.body.classList.toggle('view-chat', view === 'chat');
  dom['mobile-tabs'].querySelectorAll('.tab').forEach((t) => {
    // The New chat tab is an action, not a view, so it is never "current": lit
    // while an existing chat was open, it told people they were in a new one.
    // An open chat belongs to Chats, where it was picked from.
    const on = t.dataset.view === (view === 'chat' ? 'threads' : view);
    t.classList.toggle('active', on);
    if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
}

// History-aware navigation (mobile only). The bots screen is the root of the
// history stack, so the browser/hardware Back button walks chat → threads →
// bots instead of exiting the app. The stack always mirrors view depth:
// [bots, threads, chat][0..depth]. Desktop shows all panels — no history.
const VIEW_DEPTH = { bots: 0, threads: 1, chat: 2 };
const VIEW_AT_DEPTH = ['bots', 'threads', 'chat'];

function navigate(view) {
  if (!isMobile()) { setView(view); return; }
  // A closed viewer can leave its own entry on top (a framed page that
  // navigated added joint entries its close() could not count). Reclaim it
  // as the view we are actually showing so the depth arithmetic stays true.
  if (history.state?.viewer && !viewerOpen()) {
    history.replaceState({ view: dom.app.dataset.view || 'bots' }, '');
  }
  const cur = VIEW_DEPTH[history.state?.view] ?? 0;
  const target = VIEW_DEPTH[view] ?? 0;
  if (target === cur) {
    history.replaceState({ view }, '');
    setView(view);
  } else if (target > cur) {
    // Push every intermediate level so Back never skips a screen
    // (e.g. a deep link or the Back stack jumping bots → chat through threads).
    for (let d = cur + 1; d <= target; d++) {
      history.pushState({ view: VIEW_AT_DEPTH[d] }, '');
    }
    setView(view);
  } else {
    // Go shallower by popping real entries; the popstate handler renders.
    history.go(target - cur);
  }
}

window.addEventListener('popstate', (e) => {
  if (!isMobile()) return;
  // Landed on a viewer entry with no viewer open: a stale one left behind by
  // a framed page's own navigations. Step over it instead of painting "bots".
  if (e.state?.viewer) { if (!viewerOpen()) history.back(); return; }
  // An extension's entry (its overlay pushed one): js handles it below.
  if (e.state?.ext) return;
  // An entry left by a screen that no longer exists (an old app build's own
  // view name) lands on the root instead of on nothing.
  const v = e.state?.view;
  const view = v in VIEW_DEPTH ? v : 'bots';
  // Back out of a full-page tool: the tool closes, exactly as its ‹ does.
  // Opened from the Bots page it pushed [threads, chat]; stopping on the
  // threads entry would show the tool's "open full-width" placeholder with
  // the tool still up underneath, so step on through to Bots.
  if (view !== 'chat' && anyToolPaneOpen()) {
    leaveToolPanes({ navigateTo: null });
    if (view === 'threads') { history.back(); return; }
  }
  setView(view);
});

/** Is any full-page tool (builtin or generic) on screen? */
function anyToolPaneOpen() {
  // A tool WINDOW (js/appwin.js) is not a pane: its phone sheet owns its own
  // history entry, so Back minimises it there and never lands here.
  return (harnessOpen && !winPanes.has('harness')) || (studioforgeOpen && !winPanes.has('studioforge'))
    || (mailOpen && !winPanes.has('mail')) || (clientsOpen && !winPanes.has('practice'));
}

/** Built-in panes living in a tool WINDOW (js/appwin.js via tools.js): the
 *  feature names. Such a pane is the window's: closeToolPanes leaves it alone,
 *  it never takes the chat's selection, the thread list or `tool-full`. */
const winPanes = new Set();

/** Leave whatever tool pane is up for the Bots page (the phone's ‹ on every
 *  tool, and hardware Back). The pane is torn down — a hidden frame keeps its
 *  sockets — and the thread list gets its own header back instead of the
 *  tool's placeholder. `navigateTo: null` = the caller moves the view. */
function leaveToolPanes({ navigateTo = 'bots' } = {}) {
  const wasTool = isToolId(state.selectedBotId);
  closeToolPanes(null);
  if (wasTool) restoreAfterTool(null, { stay: true });
  if (navigateTo) navigate(navigateTo);
}

// ===================== Sidebar =====================
/** Who the rail drag works for (characters-page.js decides): every signed-in profile moves its
 *  own bots; an install nobody has claimed keeps the household's Admin-only order. */
const railAuth = () => ({ claimed: !!state.auth.claimed, signedIn: !!state.auth.signedIn, profile: state.auth.profile, admin: canAdmin() });

async function persistSidebarOrder() {
  // 4.3: a signed-in profile saves its own order (PUT /api/me/characters/order); only an
  // unclaimed install still writes the household roster through api.saveOrder.
  try { await saveRailOrder(state.bots, railAuth(), { saveOrder: (payload) => api.saveOrder(payload) }); }
  catch (e) { toast(e.message, true); }
}


/** Preserve scroll offset and keyboard focus across a full list repaint.
 *
 *  `wrap.innerHTML = ''` collapses the scroll height, which clamps scrollTop to
 *  0, and moves focus to <body>. Both are user-visible: the list jumps to the
 *  top and the keyboard user loses their place. Restoring is cheap next to
 *  making these renderers incremental, and it keeps one behaviour for the many
 *  call sites (heartbeat, unread sweep, and most WS frames).
 */
function repaintPreserving(wrap, focusSelector, paint) {
  const top = wrap.scrollTop;
  const active = document.activeElement;
  const keep = active && wrap.contains(active)
    ? active.closest(focusSelector)?.dataset.id : null;
  paint();
  if (top && wrap.scrollHeight > wrap.clientHeight) wrap.scrollTop = top;
  if (keep) {
    const again = wrap.querySelector(`${focusSelector}[data-id="${CSS.escape(keep)}"]`);
    if (again) again.focus({ preventScroll: true });
  }
}

/** May this profile make bots of its own, and is there somewhere to do it (Settings -> My bots)? */
const MY_BOTS_SECTION = 'characters#mine';
function canMakeBots() {
  return sessionCan('create_characters') && SECTION_IDS.includes('characters');
}
/** The bar itself: the kit's picker behind js/bot-rail.js. Made on the first draw. */
let botRailCtl = null;
const botRail = () => (botRailCtl ||= createBotRail(dom['bot-list'], {
  UI: uiKit,
  face: (bot) => avatarNode(bot, 'bot-avatar'),
  dot: (cls) => el('span', { class: 'bot-status-dot' + cls }),
  hue: nameHue,
  makeIcon: () => el('span', { class: 'bot-make-icon' }, [railIcon(RAIL_ICONS.plus)]),
  onPick: selectBot,
  onMake: () => openSettingsTab(MY_BOTS_SECTION),
  onOrder: (ids) => { state.bots = reorderRoster(state.bots, ids); renderSidebar(); persistSidebarOrder(); },
  onIdle: () => renderSidebar(),
  load: () => Promise.all(['lists', 'picker'].map((p) => loadScript(`/static/ui-theme/parts/ui-${p}.js?again`))),
}));

// On a phone the "make a bot" tile is the LAST tile of the grid (of the Mine group when there
// are two), not a lone button above it. The desktop rail keeps it at the top.
function railPhoneLayout() {
  try { return window.matchMedia(PHONE_MQ).matches; } catch { return false; }
}
try {
  window.matchMedia(PHONE_MQ).addEventListener('change', () => renderSidebar());
} catch { /* old engine */ }

function renderSidebar() {
  renderSidebarInner();
  paintSwitchDot();
  syncAppBadge();
  refreshHome();
}

// The installed app's icon shows how many chats wait for you: the threads that light a
// bot's dot (fresh, and not a system thread unless a person is needed). Feature-detected;
// a browser without the Badging API does nothing.
function unreadBadgeCount() {
  let n = 0;
  for (const [tid, since] of Object.entries(state.unread)) {
    if (!isFreshUnread(since)) continue;
    if (isSystemId(tid, state.threadKind) && !state.attention[tid]) continue;
    n += 1;
  }
  return n;
}
let appBadgeShown = -1;
function syncAppBadge() {
  if (typeof navigator.setAppBadge !== 'function') return;
  // A popout is a second window of the same app (it would fight the main one), and in
  // privacy mode nothing about the conversations is left on the device, the icon included.
  const n = state.started && !POPOUT && !privacyEnabled() ? unreadBadgeCount() : 0;
  if (n === appBadgeShown) return;
  appBadgeShown = n;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}
function renderSidebarInner() {
  const thinkingBots = new Set(
    Object.entries(state.thinking).filter(([, v]) => v).map(([tid]) => state.threadBot[tid])
  );
  const unreadBots = oldestUnreadByBot();
  const allVisible = visibleBots();
  // Placement is per-device (see menubots.js): a bot parked in the Tools popup leaves the rail.
  pruneMenuBots(state.bots.map((b) => b.id));
  const menuIds = menuBotIds();
  let bots = allVisible.filter((b) => !menuIds.has(b.id));
  const menuBots = allVisible.filter((b) => menuIds.has(b.id));
  // Mine / Household: two labelled groups when both exist, or when the profile has none of
  // its own yet but may make some. A profile with only one kind sees a plain rail.
  const hasMine = bots.some(isMineBot);
  const hasHousehold = bots.some((b) => !isMineBot(b));
  // A profile that may make bots always gets the "+" tile, however many it has already.
  const offerMake = canMakeBots();
  const showGroups = hasHousehold && (hasMine || offerMake);
  // Mine first, so each label appears once.
  if (showGroups) bots = [...bots.filter(isMineBot), ...bots.filter((b) => !isMineBot(b))];
  const phone = railPhoneLayout();
  const auth = railAuth();
  const mineLabel = t('profiles.rail_mine');
  const makeName = t('profiles.rail_make_bot');
  botRail().draw({
    label: t('nav.tab_bots'),
    orientation: phone ? 'grid' : 'vertical',
    value: state.selectedBotId,
    noImages: nimEnabled(),
    entries: bots.map((bot) => ({
      bot,
      group: !showGroups ? '' : isMineBot(bot) ? mineLabel : t('profiles.rail_household'),
      state: thinkingBots.has(bot.id) ? ' thinking' : unreadDotClass(unreadBots[bot.id]),
      // Your own bots' order is yours (any signed-in profile); unclaimed = the Admin's.
      movable: railDragAllowed(bot, auth),
    })),
    make: offerMake ? {
      name: makeName,
      // "You haven't made any bots yet" only while that is true.
      label: hasMine ? makeName : `${t('profiles.rail_mine_empty')} ${makeName}`,
      group: showGroups ? mineLabel : '',
      at: !phone ? 0 : showGroups ? bots.filter(isMineBot).length : bots.length,
    } : null,
    // A phone that never opened a chat: two tiles and an empty page say nothing about what to do.
    hint: bots.length && phone && !readLastCharacter() ? t('threads.first_hint', { name: bots[0].name }) : '',
  });

  // Bots parked from Settings → Bots are rows in the Tools popup (js/tools.js
  // draws it: under the tools on the desktop, a "More bots" tile on the phone).
  setParkedBots(parkedBotRows(menuBots, thinkingBots, unreadBots));
  // The Tools group (#tool-list) sits under the roster and is repainted with
  // it, so its active state and feature-gated builtins never go stale.
  renderToolRail();
}

/** The parked bots as popup rows. Computed from the same snapshot the rail
 *  uses, so the two can never disagree about thinking/unread. */
function parkedBotRows(menuBots, thinkingBots, unreadBots) {
  return menuBots.map((bot) => ({
    id: bot.id,
    name: bot.name,
    avatar: () => avatarNode(bot, 'bot-avatar'),
    dot: thinkingBots.has(bot.id) ? 'thinking' : unreadDotClass(unreadBots[bot.id]).trim(),
    active: bot.id === state.selectedBotId,
    open: () => selectBot(bot.id),
  }));
}

/** The status-dot class for a builtin tool's tile or popup row ('' = no dot).
 *  renderHarness/renderStudioForge keep patching it in place. */
function builtinDot(feature) {
  if (feature === 'harness') return 'harness-sidedot harness-' + harnessServiceState();
  if (feature === 'studioforge') return 'studioforge-sidedot studioforge-' + studioforgeState();
  return '';
}

/** Is that builtin tool's pane available to this session right now? */
function builtinOn(feature) {
  if (feature === 'harness') return !!state.harnessEnabled;
  if (feature === 'studioforge') return !!state.studioforgeEnabled;
  if (feature === 'mail') return !!state.mailEnabled;
  if (feature === 'practice') return !!state.clientsEnabled;
  if (isExtFeature(feature)) return extToolOn(feature);
  return false;
}

/** Worst-of the builtin services, for the desktop Tools button's one dot.
 *  Same buckets the per-row dots colour: red (failed/down) beats amber
 *  (starting/checking/unreachable) beats green; '' = nothing to report. */
function toolsGroupState() {
  const states = [];
  if (builtinOn('harness')) states.push(harnessServiceState());
  if (builtinOn('studioforge')) states.push(studioforgeState());
  if (states.some((s) => s === 'failed' || s === 'down')) return 'error';
  if (states.some((s) => s === 'starting' || s === 'checking' || s === 'unreachable')) return 'starting';
  return states.some((s) => s === 'running' || s === 'up' || s === 'blocked') ? 'running' : '';
}

/** Put the selection back after the generic tool pane closes (✕ / back).
 *  The chat pane was only covered, never torn down, so this is a repaint of
 *  the rail and thread list, not a reload. */
function restoreAfterTool(prev, { stay = false } = {}) {
  const botId = prev && prev.botId && !isToolId(prev.botId) && botById(prev.botId) ? prev.botId : null;
  if (!botId) {
    state.selectedBotId = null;
    renderSidebar();
    clearChatView();
    // updateThreadListHeader() paints nothing without a bot, so the tool's
    // placeholder header would stay; put the boot-time text back.
    dom['tl-botname'].textContent = t('app.name');
    dom['tl-model'].textContent = t('threads.pick_bot');
    renderThreads();
    return;
  }
  if (state.threads.some((th) => th.bot_id && th.bot_id !== botId)) {
    // The list belongs to someone else (it should not, but never show it
    // under the wrong bot) — reload properly.
    selectBot(botId);
    return;
  }
  state.selectedBotId = botId;
  renderSidebar();
  updateThreadListHeader();
  renderThreads();
  if (isMobile() && !stay) navigate(prev.threadId && state.activeThreadId === prev.threadId ? 'chat' : 'threads');
}

// ===================== Thread list =====================
/** Which bots' VISIBLE identity changed between two roster snapshots.
 *
 *  Only the fields that are painted somewhere: everything else on a bot is
 *  either invisible or already covered by renderSidebar(). Returns null when
 *  there is nothing to compare against (the first frame) — callers read that
 *  as "assume everything changed" and repaint exactly as they used to.
 */
function changedBotLooks(prev, next) {
  if (!Array.isArray(prev) || !prev.length) return null;
  const key = (b) => [b.avatar_url, b.name, b.emoji, b.model_hint, b.avatar_style, b.color, JSON.stringify(b.text_style)].join(' ');
  const before = new Map(prev.map((b) => [b.id, key(b)]));
  const changed = new Set();
  for (const b of next) {
    if (!before.has(b.id) || before.get(b.id) !== key(b)) changed.add(b.id);
  }
  return changed;
}

function updateThreadListHeader() {
  const bot = botById(state.selectedBotId);
  if (!bot) return;
  paintHeaderAvatar('tl-avatar', bot);
  dom['tl-botname'].textContent = bot.name;
  dom['tl-model'].textContent = botModelLine(bot);
  paintSwitchDot();
}

/** Tablet: the drawer hides the rail's dots, so its button carries them (another bot, Tasks). */
function paintSwitchDot() {
  const dot = dom['tl-switch-dot'];
  if (!dot) return;
  const tasks = document.getElementById('tasks-btn');
  const count = tasks && !tasks.classList.contains('hidden') ? Number(tasks.dataset.waiting) || 0 : 0;
  dot.hidden = !count && !Object.keys(oldestUnreadByBot()).some((id) => id !== state.selectedBotId);
  dot.classList.toggle('waiting', count > 0);
  setI18nText(dot.firstElementChild, count ? 'tasks.nav_aria_waiting' : 'threads.unread_others', count ? { count } : undefined);
}

/** The model id under a bot's name: useful to an Admin, noise to everyone else. */
function botModelLine(bot) {
  return bot && bot.model_hint && state.role === 'admin' ? bot.model_hint : '';
}

function threadTitle(thread) {
  if (thread.title && thread.title.trim()) return thread.title;
  return t('threads.untitled');
}

function renderThreads() {
  repaintPreserving(dom['threads'], '.thread-item', () => renderThreadsInner());
}
function threadSectionsVisible() {
  return shouldShowThreadSections({
    isMobile: isMobile(),
    // The search modal sits over the threads list, so a ranked hit could
    // otherwise appear under a misleading section header. Hide the chrome
    // while the modal is up; it returns when the user closes search.
    searchOpen: !!(dom['search-backdrop'] && !dom['search-backdrop'].classList.contains('hidden')),
  });
}
// A chat nobody wrote in ("New chat" and left) is not listed: it piled up as rows of
// "No messages yet". The open chat, a pinned one and one a bot is working in stay.
// Nothing is deleted; the row comes back with its first message.
function listedThreads() {
  // On a phone the list is a screen of its own: the empty chat you just went Back from is not open.
  const openId = isMobile() && dom.app.dataset.view !== 'chat' ? null : state.activeThreadId;
  return state.threads.filter((th) => th.last_message || th.message_count > 0 || th.id === openId
    || th.is_pinned || state.thinking[th.id] || state.drafts.has(th.id) || state.threadsView === 'archived');
}

function renderThreadsInner() {
  const wrap = dom['threads'];
  wrap.replaceChildren();
  state._renderedIds = [];
  const bot = botById(state.selectedBotId);
  if (!bot) {
    wrap.append(el('div', { class: 'empty-list' }, [
      el('div', { class: 'empty-emoji' }, [railIcon(RAIL_ICONS.bots)]),
      el('p', { text: t('threads.empty_no_bot') }),
    ]));
    return;
  }
  const archivedView = state.threadsView === 'archived';
  if (archivedView) wrap.append(archivedHeadEl());
  if (!state.threads.length && archivedView) {
    wrap.append(el('div', { class: 'empty-list' }, [
      el('div', { class: 'empty-emoji' }, [railIcon(RAIL_ICONS.archive)]),
      el('p', { text: t('archive.empty') }),
    ]));
    return;
  }
  if (!listedThreads().length && threadPager.hasMore) {   // a page of empty chats: offer the next
    appendThreadsMore(wrap);
    return;
  }
  if (!listedThreads().length) {          // none, or only chats nobody wrote in
    wrap.append(el('div', { class: 'empty-list' }, [
      el('div', { class: 'empty-emoji' }, [railIcon(RAIL_ICONS.messages)]),
      el('p', { text: t('threads.empty_no_threads', { name: bot.name }) }),
      el('button', { class: 'btn-primary', text: t('threads.empty_cta'), onclick: newChat }),
    ]));
    return;
  }
  // Split into Today / System notices / Older (suppressed while search is
  // open — see shouldShowThreadSections). The pure bucketing function lives
  // in thread-sections.js; this caller is just a controller.
  const showSections = threadSectionsVisible();
  if (!showSections) {
    // `th`, not `t`: the translator is imported under that name and a thread
    // variable called `t` would shadow it for the whole loop body.
    const listed = listedThreads();
    for (const th of listed) wrap.append(threadRowEl(th, bot));
    state._renderedIds = listed.map((th) => th.id);
    appendThreadsMore(wrap);
    return;
  }
  const now = Date.now();
  const listed = listedThreads();
  // -new Date().getTimezoneOffset() is the convention thread-sections.js uses
  // for "minutes east of UTC" (the opposite sign of JS Date's API).
  const tzOffsetMin = -new Date().getTimezoneOffset();
  // Cache the bucketing across repaints that would produce the same buckets.
  // The full repaint fires on every WS frame; bucketThreads over 200 threads
  // is wasted work if the inputs haven't moved.
  const sig = `${filterSignature(listed, now, tzOffsetMin, state.lastMessageRole)}|${state.activeThreadId}`;
  let sections;
  if (state._lastSectionSig === sig && state._lastSections) {
    sections = state._lastSections;
  } else {
    sections = bucketThreads(listed, now, tzOffsetMin, state.lastMessageRole);
    state._lastSectionSig = sig;
    state._lastSections = sections;
  }
  const sysOpen = isSystemNoticesOpen();
  for (const section of sections) {
    if (!section.items.length) continue;     // empty sections: no header, no list
    if (section.name === 'system') {
      let fresh = 0;
      for (const th of section.items) {
        if (isFreshUnread(state.unread[th.id])) fresh += 1;
      }
      wrap.append(systemSectionHeadEl({
        count: section.items.length,
        fresh,
        open: sysOpen,
        t,
        onToggle: (next) => {
          setSystemNoticesOpen(!!next);
          renderThreads();
          const head = dom['threads'].querySelector('.thread-section-head--system');
          if (head) head.focus({ preventScroll: true });
        },
      }));
      if (sysOpen) {
        for (const th of section.items) wrap.append(threadRowEl(th, bot));
      }
    } else {
      wrap.append(threadSectionHeadEl(section.name, t));
      for (const th of section.items) wrap.append(threadRowEl(th, bot));
    }
  }
  state._renderedIds = visibleOrder(sections, sysOpen);
  appendThreadsMore(wrap);
}

// ---- Paging the rail (js/thread-pager.js): page one is 50 threads plus the pinned ones,
// "Show more" (or scrolling to it) fetches the next page by cursor.
const threadPager = new ThreadPager(() => Promise.resolve({ threads: [], next_cursor: null }));

/** Point the pager at the selected character's chats or archived chats and forget its cursor. */
function aimThreadPager(botId, view) {
  threadPager.reset();
  threadPager.fetchPage = (cursor) => api.threads(botId, { cursor, archived: view === 'archived' });
}

/** Everything a freshly listed thread row has to register (unread dot, thinking flag, bot map). */
function absorbThreadRows(rows) {
  rows.forEach((th) => {
    state.threadBot[th.id] = th.bot_id;
    state.threadKind[th.id] = th.kind || 'chat';
    state.attention[th.id] = th.attention_since || null;
    syncUnreadFromThread(th);
    // Reconcile authoritative "thinking" state from the server thread status (so a stuck
    // optimistic flag clears, e.g. after a WS reconnect).
    if (th.status === 'thinking') { state.thinking[th.id] = true; noteTurnStart(th.id, th.turn_ms); }
    else delete state.thinking[th.id];
  });
}

function appendThreadsMore(wrap) {
  if (!threadPager.hasMore && !threadPager.loading) return;
  wrap.append(showMoreRow({ t, el, loading: threadPager.loading, onMore: loadMoreThreads }));
}

async function loadMoreThreads() {
  const botId = state.selectedBotId;
  if (!botId || !threadPager.hasMore || threadPager.loading) return;
  const pending = threadPager.loadMore(state.threads);
  renderThreads();                       // the row turns into "Loading…"
  let rows = null;
  try { rows = await pending; } catch (e) { toast(cleanErr(e), true); }
  if (state.selectedBotId !== botId) return;
  if (rows) { absorbThreadRows(rows); state.threads = rows; sortThreads(); }
  renderThreads();
}

function archivedHeadEl() {
  return el('div', { class: 'archived-head' }, [
    el('button', { type: 'button', class: 'ui-btn archived-back', onclick: () => showThreadsView('chats') }, [
      railIcon(RAIL_ICONS.back), document.createTextNode(` ${t('archive.back')}`),
    ]),
    el('h3', { class: 'archived-title', text: t('archive.view') }),
  ]);
}

/** Switch the rail between the selected character's chats and its Archived view. */
async function showThreadsView(view) {
  const botId = state.selectedBotId;
  if (!botId || isToolId(botId) || state.threadsView === view && view === 'chats') return;
  state.threadsView = view;
  aimThreadPager(botId, view);
  paintArchivedButton();
  state.threads = [];
  renderThreads();
  try {
    const rows = await threadPager.loadFirst([]);
    if (state.selectedBotId !== botId || state.threadsView !== view) return;
    if (rows) { absorbThreadRows(rows); state.threads = rows; sortThreads(); }
  } catch (e) { toast(cleanErr(e), true); }
  if (state.selectedBotId !== botId || state.threadsView !== view) return;
  renderThreads();
  if (isMobile()) navigate('threads');
}

async function unarchiveThread(id) {
  try {
    await api.unarchive(id);
    state.threads = state.threads.filter((x) => x.id !== id);
    toast(t('archive.moved_back'));
    renderThreads();
  } catch (e) { toast(cleanErr(e), true); }
}

function paintArchivedButton() {
  const b = document.getElementById('archived-btn');
  if (!b) return;
  const on = state.threadsView === 'archived';
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.classList.toggle('active', on);
}

/** The Archived button in the thread list's header (next to search and New chat). */
function wireArchivedButton() {
  if (document.getElementById('archived-btn')) return;
  const newBtn = dom['new-chat'];
  if (!newBtn || !newBtn.parentNode) return;
  const b = el('button', {
    type: 'button', class: 'icon-btn ghost', id: 'archived-btn',
    title: t('archive.view'), 'aria-label': t('archive.view'), 'aria-pressed': 'false',
  }, [spriteIcon('archive', 18)]);
  b.addEventListener('click', () => showThreadsView(state.threadsView === 'archived' ? 'chats' : 'archived'));
  newBtn.parentNode.insertBefore(b, newBtn);
}

/** Build ONE thread row.
 *
 *  Extracted so a single changed thread can be repainted without rebuilding
 *  the list. Measured before this existed: one incoming message produced SIX
 *  full rebuilds (thinking x2, thread_update x3, message x1) — 107ms of
 *  blocking JS at 207 threads on a desktop, ~220ms on a 4x-slower tablet, plus
 *  a forced synchronous layout per repaint because repaintPreserving reads
 *  scrollTop right after innerHTML=''.
 *
 *  Deliberately the SAME function the full render uses. The obvious cheap fix
 *  is to poke the changed row's text nodes, but that hand-maintains row
 *  identity — active/pinned classes, the unread dot, the thinking preview, the
 *  aria-label, both listeners — in a second place that will drift from this
 *  one. Rebuilding a row through the identical code cannot drift, and is still
 *  O(1) against the list's O(n).
 */
function threadRowEl(th, bot) {
  {
    const thinking = !!state.thinking[th.id];
    const inSystemSection = isSystemThread(th) && !th.is_pinned && !th.attention_since;
    // The row is a TEXT node, so the raw source would show the reader the
    // syntax instead of the message ("```python", "**Done**", "![](/media/…)").
    // toPlainPreview() reduces markdown to its words; it already collapses
    // whitespace, so only the length cap is left to apply here.
    const preview = thinking ? t('threads.preview_thinking')
      : (th.last_message ? (toPlainPreview(th.last_message).slice(0, 80) || t('threads.preview_empty'))
                         : t('threads.preview_empty'));
    const titleEl = el('div', { class: 'thread-title' });
    if (th.is_pinned) {
      titleEl.append(el('span', { class: 'thread-pin-icon', role: 'img', title: t('threads.pinned_mark'), 'aria-label': t('threads.pinned_mark') }, [railIcon(RAIL_ICONS.pin)]));
    }
    // Own span so ONLY the text ellipsizes — a long title must not push the
    // unread dot outside the clipped title box.
    // dir="auto" — see the note on .ch-title in index.html. A thread title is
    // whatever the conversation opened with, so an English title in an Arabic
    // session must not be bidi-reordered (and the truncation ellipsis has to
    // land at the end of the TEXT, not at the end of the interface).
    titleEl.append(el('span', { class: 'thread-title-text', dir: 'auto', text: threadTitle(th) }));
    const unreadCls = unreadDotClass(state.unread[th.id]);
    if (unreadCls) titleEl.append(el('span', {
      class: (inSystemSection ? 'thread-unread-dot quiet' : 'thread-unread-dot') + unreadCls,
      role: 'img', title: t('threads.unread_mark'), 'aria-label': t('threads.unread_mark'),
    }));

    // "Draft" sits in front of the preview rather than replacing it: which
    // conversation the unsent words belong to is the useful half, and the last
    // message is what identifies the conversation.
    const previewEl = el('div', { class: 'thread-preview' + (thinking ? ' thinking' : ''), dir: 'auto' });
    if (!thinking && state.drafts.has(th.id)) {
      previewEl.append(el('span', { class: 'thread-draft', text: t('threads.draft') }));
    }
    previewEl.append(document.createTextNode(preview));

    const row = el('div', {
      class: 'thread-item' + (inSystemSection ? ' system' : '')
        + (th.id === state.activeThreadId ? ' active' : '') + (th.is_pinned ? ' pinned' : ''),
      dataset: { id: th.id },    // lets repaintPreserving restore keyboard focus
      // Named by its content (title, time, draft mark, preview): an aria-label of the title alone
      // left the visible words out of the name (axe label-content-name-mismatch).
      tabindex: '0', role: 'button',
      onclick: () => openThread(th.id),
      onkeydown: (e) => {
        if (e.target !== row) return;     // the Move back button handles its own keys
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openThread(th.id); }
      },
    }, [
      threadAvatarNode(th, bot),
      el('div', { class: 'thread-main' }, [
        el('div', { class: 'thread-top' }, [
          titleEl,
          el('div', { class: 'thread-time', text: relTime(th.updated_at) }),
        ]),
        previewEl,
        state.threadsView === 'archived'
          ? el('button', { type: 'button', class: 'thread-unarchive', text: t('archive.unarchive'),
            onclick: (e) => { e.stopPropagation(); unarchiveThread(th.id); } })
          : null,
      ].filter(Boolean)),
    ]);
    return row;
  }
}

/** Repaint just the row for `threadId`, or fall back to the whole list.
 *
 *  Falls back when the list SHAPE could have changed — the row is not on
 *  screen yet, or the new values would move it under sortThreads(). Getting
 *  that wrong is how pinned threads sink, which this file's own comments
 *  record as a real past bug, so the check is on position, not on a guess
 *  about which fields matter.
 *
 *  Returns true if it patched, false if it did a full render.
 */
function patchThreadRow(threadId) {
  const wrap = dom['threads'];
  const bot = botById(state.selectedBotId);
  if (!bot || !wrap) return false;

  const idx = state.threads.findIndex((x) => x.id === threadId);
  if (idx < 0) { renderThreads(); return false; }

  const existing = wrap.querySelector(`.thread-item[data-id="${CSS.escape(threadId)}"]`);
  if (!existing) { renderThreads(); return false; }

  // The rendered order must still match the DOM order the last render painted.
  // The flat list (search open) has no sections; otherwise compare the current
  // sections + pressed open state against the recorded rendered ids.
  let order;
  if (threadSectionsVisible()) {
    const now = Date.now();
    const tzOffsetMin = -new Date().getTimezoneOffset();
    const listed = listedThreads();
    const sig = `${filterSignature(listed, now, tzOffsetMin, state.lastMessageRole)}|${state.activeThreadId}`;
    const sections = state._lastSectionSig === sig && state._lastSections
      ? state._lastSections
      : bucketThreads(listed, now, tzOffsetMin, state.lastMessageRole);
    order = visibleOrder(sections, isSystemNoticesOpen());
  } else {
    order = listedThreads().map((th) => th.id);
  }
  const rendered = state._renderedIds || [];
  if (order.length !== rendered.length || order.some((id, i) => id !== rendered[i])) {
    renderThreads();
    return false;
  }

  // Position must be unchanged: same index in the visible order AND in the DOM.
  const pos = order.indexOf(threadId);
  const rows = wrap.querySelectorAll('.thread-item');
  if (pos < 0 || rows.length !== order.length || rows[pos] !== existing) {
    renderThreads();
    return false;
  }

  const hadFocus = document.activeElement === existing;
  const fresh = threadRowEl(state.threads[idx], bot);
  existing.replaceWith(fresh);
  if (hadFocus) fresh.focus();
  return true;
}

/** Repaint one thread's row, but ONLY when that thread is in the list on
 *  screen. patchThreadRow() falls back to a full renderThreads() for a thread
 *  it cannot find, which is right when the row *should* be there and wrong
 *  here: a background bot's turn would rebuild the list you are reading (the
 *  107ms-at-207-threads repaint threadRowEl exists to avoid) for a row that is
 *  not even displayed. Nothing to repaint is not a reason to repaint
 *  everything. Returns true if a row was patched or the list was rebuilt.
 */
function touchThreadRow(threadId) {
  if (!threadId) return false;
  if (!state.threads.some((x) => x.id === threadId)) return false;
  patchThreadRow(threadId);
  return true;
}

// Pinned-first, then most-recent — the SAME order the server uses
// (ORDER BY is_pinned DESC, updated_at DESC). Every client-side re-sort must
// go through here, or pinned threads sink on the next thread_update.
//
// System threads sort LAST (compareThreads, thread-sections.js): their
// machine updates are frequent, so "most recent first" would put a machine
// line at the top of the rail — the very noise the System notices section was
// made to move out of the way.
function sortThreads() {
  state.threads.sort(compareThreads);
}

function upsertThread(t) {
  if (!t) return;
  state.threadBot[t.id] = t.bot_id;
  state.threadKind[t.id] = t.kind || 'chat';
  state.attention[t.id] = t.attention_since || null;
  syncUnreadFromThread(t);
  if (t.bot_id !== state.selectedBotId) return;
  const idx = state.threads.findIndex((x) => x.id === t.id);
  // The Archived view lists archived chats only: a live update neither adds a row to it nor
  // keeps one that is no longer archived.
  if (state.threadsView === 'archived') {
    if (idx >= 0 && t.is_archived === false) state.threads.splice(idx, 1);
    else if (idx >= 0) state.threads[idx] = { ...state.threads[idx], ...t };
    return;
  }
  if (t.is_archived) { if (idx >= 0) state.threads.splice(idx, 1); return; }
  if (idx >= 0) state.threads[idx] = { ...state.threads[idx], ...t };
  else state.threads.unshift(t);
  sortThreads();
}

function removeThread(id) {
  state.threads = state.threads.filter((x) => x.id !== id);
  delete state.thinking[id];
  delete state.threadBot[id];
  delete state.threadKind[id];
  delete state.attention[id];
  delete state.scrollPositions[id];
  delete state.unread[id];
  delete state.progress[id];
  delete state.failed[id];
  renderSidebar();
  if (state.activeThreadId === id) clearChatView();
}

async function deleteMessage(msgId, threadId) {
  // Deleting a message is permanent with no undo — confirm, matching the
  // chat-delete pattern (was previously a silent one-tap loss).
  if (!await uiConfirm(t('msg.delete_confirm'), { danger: true, okText: t('common.delete') })) return;
  try {
    await api.deleteMessage(msgId);
    // WS broadcast handles DOM + state update
  } catch (e) { toast(e.message, true); }
}

// ===================== Chat view =====================
function clearChatView() {
  state.activeThreadId = null;
  state.activeThread = null;
  syncAppHook();
  chatCharacter.sync();
  emitThreadChange(null);
  state.messages = [];
  state.hasMoreOlder = false;
  clearAttachments();
  dom['ch-title'].textContent = t('chat.select');
  dom['ch-sub'].textContent = '';
  dom['ch-model'].hidden = true;
  // No thread → the header's thread actions are dead weight; hide them.
  dom['popout-btn'].hidden = true;
  dom['thread-menu-btn'].hidden = true;
  dom['ch-modelchip'].hidden = true;
  toggleModelPicker(false);
  // The header avatar may be a letter <div> instead of an <img>; clear whichever it is.
  // The full-res pointer goes too — leaving it made the empty header open the
  // PREVIOUS thread's picture on a click.
  if (dom['ch-avatar'].tagName === 'IMG') dom['ch-avatar'].removeAttribute('src');
  else dom['ch-avatar'].textContent = '';
  delete dom['ch-avatar'].dataset.full;
  dom['ch-avatar']._zoomWired = null;
  dom['messages'].replaceChildren();
  const first = offerFirstRun();
  dom['messages'].append(el('div', { class: 'empty-state', id: 'chat-empty', 'data-home': first ? null : '' },
    first ? [firstRunCard(() => openLlm())] : homeParts()));
  reflectComposerState();
}

/** The chat area with no chat open: a bot is chosen and has none yet = one button to begin;
 *  no bot chosen = the bots themselves, so the first step is here and not only on the bar. */
function homeParts() {
  homeSeen = homeKey();
  const icon = el('div', { class: 'empty-emoji' }, [railIcon(RAIL_ICONS.messages)]);
  const say = el('p', { text: t('chat.empty') });
  const bots = visibleBots();
  if (!bots.length || isMobile()) return [icon, say];
  const picked = botById(state.selectedBotId);
  if (picked) {
    const face = [avatarNode(picked, 'bot-avatar'), el('p', { dir: 'auto', text: picked.name })];
    if (homeLoading === picked.id) return face;   // it may have chats: no "New chat" until that is known
    return [...face,
      el('button', { type: 'button', class: 'btn-secondary home-new', text: t('nav.tab_new_chat'), onclick: () => newChat() })];
  }
  return [say, el('div', { class: 'home-bots' }, bots.map((b) => el('button', {
    type: 'button', class: 'home-bot', 'data-id': b.id, onclick: () => selectBot(b.id),
  }, [avatarNode(b, 'bot-avatar'), el('span', { class: 'home-bot-name', dir: 'auto', text: b.name })])))];
}

/** Repaint that screen when a bot was added, renamed, hidden or given a picture, or pictures were
 *  switched off. Only then: the bar repaints far more often than its bots change. */
let homeSeen = '';
let homeLoading = null;                 // the bot whose list of chats is on its way
function homeKey() {
  return JSON.stringify([state.selectedBotId, homeLoading, isMobile(), nimEnabled(), visibleBots().map((b) => [b.id, b.name, b.avatar_url])]);
}
function refreshHome() {
  const box = document.getElementById('chat-empty');
  if (!box || state.activeThread || !('home' in box.dataset) || offerFirstRun()) return;
  const key = homeKey();
  if (key === homeSeen) return;
  homeSeen = key;
  repaintPreserving(box, '.home-bot', () => box.replaceChildren(...homeParts()));
}

// Should the empty chat area offer the "Connect an AI" card instead of the
// ordinary "pick a bot" prompt?
//
// Two states qualify, and both mean the same thing to the person looking at
// the screen: nothing here can answer you.
//   1. No bots at all — an emptied roster, nothing to even select.
//   2. Bots exist, but there is no agent CLI on the host AND no provider has
//      been connected — so every one of them is a thread that will never reply.
// Anything else (an agent backend is present, or a provider is already
// connected) is a working install and must not be nagged.
//
// Only an Admin sees setup UI: the routes behind the card are Admin-only.
// `features` is absent for a profile that may not use them and unknown until /api/auth/status
// has answered — in both cases the honest answer is "don't offer", because
// guessing wrong here means showing a setup card to a working install.
function offerFirstRun() {
  if (!state.bots.length) return true;
  const f = state.auth.features;
  if (!f || typeof f.agent === 'undefined') return false;
  return !f.agent && !(f.api_bots > 0);
}

function renderChatHeader() {
  const th = state.activeThread;
  if (!th) return;
  const bot = botById(th.bot_id) || botById(state.selectedBotId);
  if (bot || isSystemThread(th)) paintHeaderAvatar('ch-avatar', bot, th);
  // An app's bot row is usually hidden (the app tile is its front door), so
  // its thread has no roster entry to name it — name it after the app.
  const app = bot ? null : appForBot(th.bot_id);
  dom['ch-title'].textContent = bot ? bot.name : (app ? (app.title || app.id) : t('common.chat'));
  // A Basic profile (the family-safe tier) wears a calm "Kids" chip, so a grown-up
  // glancing at the screen knows which profile is in use. Display only.
  dom['ch-sub'].replaceChildren(...(state.role === 'basic'
    ? [el('span', { class: 'kids-chip', text: t('chip.kids') }), ' '] : []), threadTitle(th));
  // Model badge: latest assistant message's actual model, else the bot's hint.
  const withModel = [...state.messages].reverse().find((m) => m.metadata && m.metadata.model);
  const model = (withModel && withModel.metadata.model) || (bot && bot.model_hint) || '';
  dom['ch-model'].textContent = model;
  dom['ch-model'].hidden = !model;
  // ⧉ only makes sense on a real open thread — and never inside a popout,
  // which would just spawn windows from windows.
  dom['popout-btn'].hidden = POPOUT || !th;
  dom['thread-menu-btn'].hidden = false;
  renderModelChip();
  syncAppHook();
  chatCharacter.sync();
  emitThreadChange(th);
  // A popout window titles itself after its conversation, so several of them
  // are tellable apart in the task bar / window switcher.
  if (POPOUT) document.title = `${threadTitle(th)} — ${bot ? bot.name : 'DisPatch Chat'}`;
}

// Images decode after layout; if the user was at the bottom, stay there.
let pinRaf = 0;
function pinOnImageLoad(scope) {
  scope.querySelectorAll('img').forEach((im) =>
    im.addEventListener('load', () => {
      // Coalesce every decode in this frame into ONE instant pin. The smooth
      // variant fought itself once several images landed together.
      if (pinRaf) return;
      pinRaf = requestAnimationFrame(() => {
        pinRaf = 0;
        if (isNearBottom(300)) scrollToBottom(true);
      });
    }, { once: true }));
}

// Build a clickable media element (image or video) for a normalized URL.
function mediaThumbEl(url) {
  // User attachments reach here as normalized URLs, NOT as markdown, so the
  // noMedia source-strip never sees them. Without this guard a NIM device
  // still downloads every pasted image. Returning null is what lets the
  // caller omit the node entirely rather than leave an empty box.
  if (nimEnabled()) return null;
  if (isVideoUrl(url)) {
    const v = el('video', { src: url, muted: '', loop: '', playsinline: '', preload: 'metadata' });
    v.muted = true;
    v.play().catch(() => {});
    v.addEventListener('click', () => openLightbox(url, { video: true }));
    return v;
  }
  // Chat media is stored once, so the thumbnail and the full view are the same
  // URL — the principle still holds, the "original" is simply itself.
  return setFullRes(el('img', { src: url, alt: t('msg.image_alt'), title: t('msg.open_picture'), loading: 'lazy' }), url);
}

// User messages are plain text, but attachments travel inline as markdown
// images / [[media:...]] / [[doc:...]] directives. Pull those out so they
// render as real thumbnails / file cards instead of raw markdown source.
const USER_MEDIA_RE = /!\[[^\]]*\]\(([^)\s]+)\)|\[\[media:([^\]|]+)(?:\|[^\]]*)?\]\]/g;
const USER_DOC_RE = /\[\[doc:([^\]|]+)(?:\|([^\]]*))?\]\]/g;
function splitUserContent(content) {
  const media = [];
  const docs = [];
  let text = (content || '').replace(USER_MEDIA_RE, (_, mdUrl, dirPath) => {
    media.push(normalizeMediaUrl((mdUrl || dirPath || '').trim()));
    return '';
  });
  text = text.replace(USER_DOC_RE, (_, id, name) => {
    docs.push({ id: id.trim(), name: (name || id).trim() });
    return '';
  }).trim();
  return { text, media, docs };
}

// Themed in-app dialogs (replace native prompt()/confirm(), which look broken
// in an installed PWA). Return a Promise; Esc / backdrop / Cancel resolve to
// the negative result. Built on the native <dialog> for free focus-trap + a11y.
/** A page of the app that is not needed to chat, fetched when it is opened. One that cannot be fetched
 *  says so where it would have been (`host`) and offers another try; resolves to null then. */
const lazyModules = {};
async function lazy(name, load, host) {
  try { return await (lazyModules[name] ||= load()); } catch (e) {
    delete lazyModules[name];
    console.warn('[lazy]', name, e);
    if (host) {
      host.replaceChildren(el('div', { class: 'empty-state' }, [el('p', { role: 'alert', text: t('settings.part_failed') }),
        el('button', { type: 'button', class: 'btn-secondary', text: t('settings.part_reload'), onclick: () => location.reload() })]));
    }
    return null;
  }
}
// Confirm and prompt are ThemeForge's (named, IME-safe, Cancel first when dangerous, a sheet on a
// phone), with DisPatch's words; the browser's own when ui-components.js did not load.
const uiKit = () => (typeof window !== 'undefined' && window.UIComponents) || null;
// The library's own words (Close, Copied...) follow the reader's language.
const syncKitWords = () => { uiKit()?.loadLocale?.(document.documentElement.lang || 'en'); };
document.addEventListener('i18n:change', syncKitWords);
syncKitWords();
/** A press outside the box cancels: both its ends, so a selection dragged out of the field does not. */
function cancelOnBackdrop(answer) {
  const dlg = [...document.querySelectorAll('dialog.ui-dialog[open]')].pop();
  if (!dlg) return answer;
  const outside = (e) => {
    const r = dlg.getBoundingClientRect();
    return e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  let down = false;
  dlg.addEventListener('pointerdown', (e) => { down = outside(e); });
  dlg.addEventListener('click', (e) => { if (down && outside(e)) dlg.close('cancel'); });
  return answer;
}
function uiConfirm(message, opts = {}) {
  const okText = opts.okText || t('common.confirm');
  const kit = uiKit();
  if (kit && typeof kit.confirm === 'function') {
    return cancelOnBackdrop(kit.confirm({ title: opts.title, label: opts.title || t('common.confirm'), message, danger: !!opts.danger, confirmLabel: okText, cancelLabel: t('common.cancel') }));
  }
  return Promise.resolve(window.confirm([opts.title, message].filter(Boolean).join('\n\n')));
}
function uiPrompt(title, defaultValue = '') {
  const kit = uiKit();
  if (kit && typeof kit.prompt === 'function') {
    return cancelOnBackdrop(kit.prompt({ title, value: defaultValue, confirmLabel: t('common.save'), cancelLabel: t('common.cancel') }));
  }
  return Promise.resolve(window.prompt(title, defaultValue));
}

// `regenerate`, not `retry`. They are two different things and both exist:
// retry re-asks inside the session already there (the button under a failed
// reply still sends it); regenerate rewinds
// the session past the previous answer first, so the model is not writing a
// variation on the text it just wrote. Rewinding deletes rows, so it is
// a history mutation, not conversation.
function regenerateLast() {
  const tid = state.activeThreadId;
  if (tid && socket && socket.send) socket.send({ type: 'regenerate', thread_id: tid });
}

// The newest USER row, which is the only one the gateway can be rewound to:
// rewind addresses a session by the entry id of a user turn, and that is the
// one turn DisPatch can identify without guessing. Mirrors the server's
// get_last_user_message gate so the button is not offered where it 403s.
function isLastUserMessage(msg) {
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    if (state.messages[i].role === 'user') return state.messages[i].id === msg.id;
  }
  return false;
}

// Is this thread's bot a direct-provider ("Connect an AI") bot? Hide-from-
// context is offered for those ONLY. For a gateway bot the transcript lives
// in the gateway and DisPatch cannot edit it, so the button would hide a row
// from view while the agent still remembered it — a control that reports
// success and does nothing, which is the exact defect class this app keeps
// getting burned by.
function threadIsApiBot(threadId) {
  const bot = botById(state.threadBot[threadId] || state.activeThread?.bot_id);
  return !!(bot && bot.api_provider);
}

async function toggleMessageHidden(msg, hidden) {
  try {
    await api.editMessage(msg.id, { hidden });
  } catch (e) { toast(e.message, true); }
}

/** Edit a message in place, optionally re-running the turn it started.
 *
 *  Save alone rewrites the row (and stamps the "edited" marker server-side).
 *  Save and rerun goes over the socket instead, because it is a turn: the
 *  server rewinds the session, drops the superseded reply and asks again.
 */
function openMessageEditor(msg, node) {
  const col = node.querySelector('.msg-col');
  const bubble = node.querySelector('.bubble');
  if (!col || !bubble || col.querySelector('.msg-editor')) return;
  const ta = el('textarea', { class: 'msg-editor-input', rows: '3', 'aria-label': t('msg.edit') });
  ta.value = msg.content || '';
  const close = () => { box.remove(); bubble.hidden = false; };
  const save = el('button', { class: 'msg-act-btn', text: t('common.save') });
  const rerun = isLastUserMessage(msg)
    ? el('button', { class: 'msg-act-btn', text: t('msg.save_rerun'),
                     title: t('msg.save_rerun_title') })
    : null;
  const cancel = el('button', { class: 'msg-act-btn', text: t('common.cancel') });
  save.addEventListener('click', async () => {
    const text = ta.value.trim();
    if (!text) return;
    try {
      await api.editMessage(msg.id, { content: text });
      // The message_update broadcast repaints the row; close explicitly too,
      // so a dropped socket does not leave the editor standing over a message
      // that was already saved.
      close();
    } catch (e) { toast(e.message, true); }
  });
  if (rerun) {
    rerun.addEventListener('click', () => {
      const text = ta.value.trim();
      if (!text) return;
      const ok = !!(socket && socket.send({
        type: 'edit_rerun', thread_id: msg.thread_id,
        message_id: msg.id, content: text,
      }));
      if (!ok) { toast(t('msg.edit_offline'), true); return; }
      close();
    });
  }
  cancel.addEventListener('click', close);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  const box = el('div', { class: 'msg-editor' }, [
    ta,
    el('div', { class: 'msg-editor-row' }, [save, rerun, cancel].filter(Boolean)),
  ]);
  bubble.hidden = true;
  bubble.after(box);
  ta.focus();
  try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch { /* ignore */ }
}

/** The ‹ n/m › pager over a reply's superseded generations.
 *
 *  The LIVE reply is the last page — the one on screen when nothing has been
 *  clicked — and the alternates are the older answers in the order they were
 *  generated. Paging is a view, not a write: nothing is persisted, so a
 *  reload lands back on the live answer.
 */
function altPagerEl(msg, bubble, mdOpts) {
  const alts = (msg.metadata && Array.isArray(msg.metadata.alternates))
    ? msg.metadata.alternates : [];
  if (!alts.length) return null;
  const pages = alts.concat([{ content: msg.content || '', reasoning: msg.metadata.reasoning }]);
  let idx = pages.length - 1;
  const label = el('span', { class: 'alt-pos' });
  const prev = el('button', { class: 'alt-btn', type: 'button', title: t('msg.alt_prev'), 'aria-label': t('msg.alt_prev') }, [spriteIcon('chevron-left', 14)]);
  const next = el('button', { class: 'alt-btn', type: 'button', title: t('msg.alt_next'), 'aria-label': t('msg.alt_next') }, [spriteIcon('chevron-right', 14)]);
  const paint = () => {
    // What Copy reads: the page on screen, not always the live reply.
    msg._shownContent = pages[idx].content || '';
    setHTML(bubble, renderMarkdown(pages[idx].content || '', mdOpts));
    enhanceContent(bubble, { noLocal: noLocalPaths() });
    const thought = thinkingEl(pages[idx].reasoning);
    if (thought) bubble.prepend(thought);
    label.textContent = t('msg.alt_pos', { n: idx + 1, total: pages.length });
    prev.disabled = idx === 0;
    next.disabled = idx === pages.length - 1;
  };
  prev.addEventListener('click', (e) => {
    e.stopPropagation(); if (idx > 0) { idx -= 1; paint(); }
  });
  next.addEventListener('click', (e) => {
    e.stopPropagation(); if (idx < pages.length - 1) { idx += 1; paint(); }
  });
  paint();
  return el('div', { class: 'alt-pager' }, [prev, label, next]);
}

function editUserMessage(msg) {
  const inp = dom['input'];
  if (!inp) return;
  inp.value = msg.content || '';
  autosize(); updateSendEnabled(); inp.focus();
  try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch { /* ignore */ }
}

// ===================== Reply / quote (Feature 5) =====================
// A client-side PREVIEW only — a rough echo of the server's own media/doc
// strip (_strip_media_text / _quote_excerpt in main.py), used solely to show
// something sensible in the chip BEFORE the quoting message exists. The
// canonical reply_excerpt the server stores (and every OTHER device renders)
// is computed once, server-side, when the reply is actually sent — the two
// never need to match byte-for-byte.
const QUOTE_PREVIEW_MAX = 160;
function quotePreview(content) {
  let s = (content || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[\[media:[^\]|]+(\|[^\]]*)?\]\]/g, '')
    .replace(/\[\[doc:[^\]|]+(\|[^\]]*)?\]\]/g, '')
    .trim();
  if (s.length > QUOTE_PREVIEW_MAX) s = `${s.slice(0, QUOTE_PREVIEW_MAX).trimEnd()}…`;
  return s;
}

function replyWhoLabel(role) {
  if (role === 'user') return t('common.you');
  const bot = botById(state.threadBot[state.activeThreadId])
    || botById(state.activeThread?.bot_id) || botById(state.selectedBotId);
  return (bot && bot.name) || t('common.assistant');
}

function renderReplyChip() {
  const chip = dom['reply-chip'];
  if (!chip) return;
  const target = state.replyTarget;
  chip.classList.toggle('hidden', !target);
  if (!target) return;
  dom['reply-chip-label'].textContent = t('composer.reply_label', { name: replyWhoLabel(target.role) });
  dom['reply-chip-excerpt'].textContent = toPlainPreview(target.text);
}

// Nothing worth quoting (a media-only message, say) silently declines rather
// than staging an empty chip nobody could make sense of.
function setReplyTarget(msg) {
  if (!msg || !msg.id) return;
  const preview = quotePreview(msg.content);
  if (!preview) return;
  state.replyTarget = { id: msg.id, role: msg.role, text: preview };
  renderReplyChip();
  dom['input'].focus();
}

function clearReplyTarget() {
  if (!state.replyTarget) return;
  state.replyTarget = null;
  renderReplyChip();
}

// A quoted row that is not currently painted (an older page not yet loaded,
// or the quote survives a delete) simply cannot be jumped to — silent no-op,
// same tolerance the rest of this feature gives a quote that no longer
// resolves to anything.
function jumpToMessage(id) {
  let target = dom['messages'].querySelector(`[data-id="${CSS.escape(id)}"]`);
  if (!target) {
    // In a long thread the quoted row may be loaded but not painted: paint a window around it.
    const idx = state.messages.findIndex((m) => m.id === id);
    if (idx < 0) return;
    messageWindow().showIndex(idx);
    target = dom['messages'].querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!target) return;
  }
  target.scrollIntoView({ block: 'center', behavior: lessMotion() ? 'auto' : 'smooth' });
  target.classList.add('flash');
  setTimeout(() => target.classList.remove('flash'), 1000);
}

function quoteBlockEl(meta) {
  const targetId = meta.reply_to;
  return el('div', {
    class: 'quote-block', role: 'button', tabindex: '0',
    title: t('msg.reply_jump_title'),
    onclick: () => jumpToMessage(targetId),
    onkeydown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jumpToMessage(targetId); }
    },
  }, [
    el('div', { class: 'quote-block-label', text: replyWhoLabel(meta.reply_role) }),
    el('div', { class: 'quote-block-excerpt', text: toPlainPreview(meta.reply_excerpt) }),
  ]);
}

// ===================== Feedback (Feature 28) =====================
// Fixed vocabulary, matching MessageFeedbackIn.reason server-side exactly —
// there is no free-text path from this UI to the prompt.
const FEEDBACK_REASONS = ['inaccurate', 'unhelpful', 'too_long', 'off_topic', 'tone', 'other'];

async function sendFeedback(msg, vote, reason) {
  try {
    const body = reason ? { vote, reason } : { vote };
    const r = await api.messageFeedback(msg.id, body);
    if (!r || !r.feedback) return;
    const idx = state.messages.findIndex((m) => m.id === msg.id);
    const nextMsg = idx >= 0
      ? { ...state.messages[idx], metadata: { ...(state.messages[idx].metadata || {}), feedback: r.feedback } }
      : { ...msg, metadata: { ...(msg.metadata || {}), feedback: r.feedback } };
    if (idx >= 0) state.messages[idx] = nextMsg;
    const oldEl = dom['messages'].querySelector(`[data-id="${CSS.escape(msg.id)}"]`);
    if (oldEl) {
      const nextEl = messageEl(nextMsg);
      if (nextEl) {
        if (oldEl.classList.contains('grouped')) nextEl.classList.add('grouped');
        oldEl.replaceWith(nextEl);
      }
    }
    toast(t('msg.feedback_sent'));
  } catch {
    toast(t('msg.feedback_failed'), true);
  }
}

// The ⋯ menu's feedback entries. 👍 sends at once; 👎 opens the
// fixed reason list (Skip sends a bare down-vote), so no reason row is ever
// left sitting under the message.
function feedbackMenuItems(msg) {
  const current = ((msg.metadata || {}).feedback || {}).vote || null;
  const reasons = () => [
    ...FEEDBACK_REASONS.map((reason) => ({
      label: t(`msg.feedback_reason_${reason}`),
      fn: () => sendFeedback(msg, 'down', reason),
    })),
    { label: t('msg.feedback_reason_skip'), muted: true, fn: () => sendFeedback(msg, 'down') },
  ];
  return [
    { icon: 'thumbsup', label: t('msg.feedback_good'), title: t('msg.feedback_up_title'), quick: true,
      checkable: true, active: current === 'up', fn: () => sendFeedback(msg, 'up') },
    { icon: 'thumbsdown', label: t('msg.feedback_bad'), title: t('msg.feedback_down_title'), quick: true,
      checkable: true, active: current === 'down', fn: Object.assign(() => {}, { more: reasons }) },
  ];
}

// Copy is the one action left on screen, as an icon: a word under every
// bubble is exactly the clutter the ⋯ menu exists to remove.
function copyMsgBtn(msg) {
  const b = el('button', {
    class: 'msg-act-btn msg-icon-btn', type: 'button',
    title: t('msg.copy_title'), 'aria-label': t('msg.copy_title'),
  }, [railIcon(RAIL_ICONS.copy)]);
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    // Reached while quiet (touch, a screen reader): show the row so the ✓ is seen.
    b.closest('.msg')?.classList.add('acts-open');
    try {
      await navigator.clipboard.writeText(
        (msg._shownContent != null ? msg._shownContent : msg.content) || '');
      b.replaceChildren(railIcon(RAIL_ICONS.tick)); b.classList.add('ok');
      setTimeout(() => { b.replaceChildren(railIcon(RAIL_ICONS.copy)); b.classList.remove('ok'); }, 1200);
    } catch { /* clipboard unavailable */ }
  });
  return b;
}

function copyMsgText(msg) {
  navigator.clipboard?.writeText((msg._shownContent != null ? msg._shownContent : msg.content) || '')
    .then(() => toast(t('msg.copied')), () => {});
}

function moreMsgBtn(items) {
  const b = el('button', {
    class: 'msg-act-btn msg-icon-btn msg-more-btn', type: 'button',
    title: t('msg.more'), 'aria-label': t('msg.more'),
    'aria-haspopup': 'menu', 'aria-expanded': 'false',
  }, [spriteIcon('ellipsis', 16)]);  // ⋯, the same glyph as the chat header's menu (≡ read as "list")
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    // Touch: every action of the message (Copy and 👍 👎 included) as a sheet at the bottom edge.
    const row = b.closest('.msg');
    if (row && row._sheetItems && window.matchMedia('(hover: none)').matches) openMsgMenu(b, row._sheetItems(), { sheet: true });
    else openMsgMenu(b, items);
  });
  return b;
}

// Every message's ⋯ is one kit menu. An item's fn may return another item list, which opens in
// place as a second level (👎 → reasons). On touch it is the part's sheet, which stands above a
// keyboard that shrinks only the visual viewport; app.css .msg-sheet adds the two columns that
// make the quick pair (👍 👎) one row at the top.
function openMsgMenu(anchor, items, { sheet = false } = {}) {
  const made = (list) => {
    const out = [];
    const rows = sheet ? [...list.filter((it) => it.quick), ...list.filter((it) => !it.quick)] : list;
    rows.forEach((it, i) => {
      if (it.sep && i > 0) out.push('-');
      const row = {
        label: it.label, icon: it.icon && ICON_MAP[it.icon], title: it.title, danger: it.danger,
        data: { ...(it.quick && { quick: '' }), ...(it.muted && { muted: '' }) },
      };
      if (it.checkable) row.checked = !!it.active;
      const next = it.checkable ? it.fn.more : null;
      if (next) row.items = made(next());
      else row.run = () => it.fn();
      out.push(row);
    });
    return out;
  };
  openMenu(made(items), { at: anchor, label: t('msg.more'), sheet, className: sheet ? 'msg-menu msg-sheet' : 'msg-menu' });
}
/** The ⋯ menu goes when its row does. */
function closeMsgMenu() {
  const btn = document.querySelector('.msg-more-btn[aria-expanded="true"]');
  if (btn) closeMenu(btn);
}

// Touch: a tap on a message shows its Copy and ⋯ (quiet otherwise, so a thread is not a
// column of icons); the ⋯ opens every action as a sheet. The system's long press is left to
// the system: press and hold selects text, as in any app. A tap that ends a text selection,
// or lands on a link, picture, code block or control inside the message, is not ours.
function wireMessageTouch(box) {
  let hadSelection = false;
  const skip = (t) => t.closest('a, button, input, textarea, select, label, summary, video, img, pre, '
    + '[role="button"], [contenteditable], .msg-actions');
  const selectionIn = () => {
    const sel = window.getSelection();
    return !!(sel && !sel.isCollapsed && sel.anchorNode && box.contains(sel.anchorNode));
  };
  box.addEventListener('pointerdown', () => { hadSelection = selectionIn(); }, { passive: true });
  box.addEventListener('click', (e) => {
    const wasSelecting = hadSelection; hadSelection = false;
    if (!window.matchMedia('(hover: none)').matches || skip(e.target) || wasSelecting || selectionIn()) return;
    const row = e.target.closest('.msg[data-id]');
    box.querySelectorAll('.msg.acts-open').forEach((r) => { if (r !== row) r.classList.remove('acts-open'); });
    if (row) row.classList.toggle('acts-open');
  });
}

// The ONE place that decides whether pictures render. Two reasons to hide
// them, one answer: No-Image Mode (a device preference). Everything downstream —
// markdown's noMedia strip, the reaction trace thumb, media-only row dropping —
// asks this and nothing else, so the pieces can never drift apart.
function mediaHidden() { return nimEnabled(); }
/** How message text is drawn in a chat: what this profile may see, and the bot's own text style. */
function messageTextOptions(threadId) {
  const bot = botById(state.threadBot[threadId]) || botById(state.activeThread?.bot_id) || botById(state.selectedBotId);
  const opts = { noMedia: mediaHidden(), noLocal: noLocalPaths(), style: bot?.text_style };
  if (styled(opts) && bot.color) opts.voices = { [bot.name]: bot.color };
  return opts;
}
const styled = ({ style }) => !!style && style !== 'standard';

function messageEl(msg) {
  // NIM drops a picture-only message ENTIRELY: no bubble, no sender, no
  // timestamp. An empty bubble is still a visible trace of the image, which is
  // exactly what "omit completely" rules out. Returns null; renderMessages
  // skips it.
  if (nimEnabled() && shouldDropMessage(msg, stripMediaSource)) return null;
  const role = msg.role === 'user' ? 'user' : (msg.role === 'system' ? 'system' : 'assistant');

  // A reaction trace renders as a compact centred row that carries both the
  // collapsed chip and the embedded picture — a reaction lives in the chat,
  // pops up for its duration, then collapses back to the chip.
  //
  // Decided BEFORE the avatar is built, and that order is load-bearing:
  // avatarNode() constructs an <img>, which starts a network request the
  // moment it gets a src. Building it first and then returning the trace row
  // threw the node away but not the fetch — every reaction trace in a thread
  // pulled the bot's avatar for a row that never showed one.
  const trace = reactionMessageEl(msg, { noImage: nimEnabled() });
  if (trace) return trace;

  // Machine-posted alerts (failed runs, watchdogs, missed pictures) collapse
  // to one quiet line — see notice.js. Also decided before the avatar, for
  // the same wasted-fetch reason as the trace row above.
  const notice = classifyNotice(msg);
  if (notice) return noticeMessageEl(msg, notice);

  // Nothing but reasoning: the model never got to an answer. The row is the box (the error card
  // says what went wrong), and with the box hidden there is no row.
  const thought = msg.metadata?.reasoning;
  const onlyThought = !!thought && !!msg.metadata.sub && !(msg.content || '').trim();
  if (onlyThought && thinkingPref() === 'hidden') return null;

  const wrap = el('div', { class: `msg ${role}`, dataset: { id: msg.id } });

  if (role !== 'user') {
    const bot = botById(state.threadBot[msg.thread_id]) || botById(state.activeThread?.bot_id) || botById(state.selectedBotId);
    const av = avatarNode(bot, 'msg-avatar', state.activeThread);
    wrap.append(av);
  }

  const col = el('div', { class: 'msg-col' });
  const isSub = !!(msg.metadata && msg.metadata.sub) && !onlyThought;
  // Full-width assistant rows get a small name header; the model still shows in
  // the time line below. User / system / sub messages keep their compact look.
  if (role === 'assistant' && !isSub) {
    const hbot = botById(state.threadBot[msg.thread_id]) || botById(state.activeThread?.bot_id) || botById(state.selectedBotId);
    col.append(el('div', { class: 'msg-head' }, [
      nameSpan('msg-name', (hbot && hbot.name) ? hbot.name : t('common.assistant'), hbot),
    ]));
  }
  // Feature 5 (quote/reply): a message that quotes another renders a small
  // tappable block above its own bubble. reply_excerpt is ALREADY computed
  // and stored server-side (composer send or the gateway's own directive —
  // see main.py's _quote_excerpt), so this is a pure read, no client-side
  // lookup of the (possibly unloaded, possibly unsafe-bot) original.
  if (msg.metadata && msg.metadata.reply_to && msg.metadata.reply_excerpt) {
    col.append(quoteBlockEl(msg.metadata));
  }
  // Quick action: the message went out with one ("Proof this"); the bubble
  // keeps the typed text and carries the action's label above it.
  if (role === 'user') {
    const tag = actionTagEl(msg.metadata);
    if (tag) col.append(tag);
  }
  // dir="auto" on the bubble, not on the app: message text is CONTENT and picks
  // its own direction. In an Arabic session English prose was being reordered by
  // the bidi algorithm — trailing periods jumped to the front (".Server's up"),
  // "~1 minute" rendered "minute 1~" — because the paragraph inherited the RTL
  // base direction of the UI. dir="auto" maps to unicode-bidi: plaintext, so
  // EVERY bidi paragraph inside the bubble is resolved from its own first strong
  // character; one attribute covers markdown, streaming updates and quoted text
  // alike. Layout is untouched: the [dir="rtl"] rules all key off <html>.
  const bubble = el('div', { class: 'bubble' + (isSub ? ' sub' : ''), dir: 'auto' });
  let userMedia = [];
  // No-Image Mode renders with noMedia: media is stripped from the markdown SOURCE (so the
  // browser never even requests it) and img/video tags are forbidden in sanitization; it
  // covers sub bubbles too. noLocal: local-path affordances (bare paths, [[view:]] cards,
  // local markdown links) open files on the DisPatch host, which only an Admin may do.
  const mdOpts = messageTextOptions(msg.thread_id);
  if (isSub) {
    // Intermediate / working output: collapsed by default, click to expand.
    wrap.classList.add('sub-msg');
    const details = el('details', { class: 'sub-details' });
    // The row's own first line is its summary ("🛠️ Exec failed: …", a
    // demoted narration) — a fixed "Working…" on every collapsed row made them
    // indistinguishable. "Working…" stays only for a row with no text.
    details.append(el('summary', { dir: 'auto', text: subSummary(msg.content) }));
    const inner = el('div', { class: 'sub-content' });
    setHTML(inner, renderMarkdown(msg.content || '', mdOpts));
    enhanceContent(inner, { noLocal: noLocalPaths() });
    details.append(inner);
    bubble.append(details);
  } else if (role === 'assistant') {
    // A picture the bot asked for but has not received yet (or never will):
    // a distinct card in place of the body. A FINISHED image job returns null
    // here on purpose and falls through to the markdown path below — its body
    // is an ordinary media directive, and rendering it any other way would
    // fork the lightbox / No-Image-Mode rules.
    const jobCard = imageJobMessageEl(msg);
    if (jobCard) {
      bubble.classList.add('image-job-bubble');
      bubble.append(jobCard);
    } else {
      // An advisor's "hand this to an agent?" card renders its brief from the
      // server-stamped metadata, not the body (see advisor.js), so what you
      // read is exactly what Send approves.
      const handoffMd = handoffBodyMarkdown(msg);
      // A reply the listener talked over in a voice chat shows what they never
      // heard, muted behind a mic-off mark (js/voice-heard.js).
      const drewVoice = handoffMd == null && renderVoiceHeard(bubble, msg.content || '', msg.metadata, {
        render: (md) => renderMarkdown(md, mdOpts),
        enhance: (node) => enhanceContent(node, { noLocal: noLocalPaths() }),
        el, railIcon, t,
      });
      if (!drewVoice) {
        setHTML(bubble, renderMarkdown(handoffMd ?? (msg.content || ''), mdOpts));
        enhanceContent(bubble, { noLocal: noLocalPaths() });
      }
      // ...plus its state and, while it is still a proposal, Send / Dismiss.
      const handoff = handoffStripEl(msg, {
        send: (rid, mid) => api.advisorSend(rid, mid),
        dismiss: (rid, mid) => api.advisorDismiss(rid, mid),
      });
      if (handoff) bubble.append(handoff);
      const box = thinkingEl(thought, { only: onlyThought });
      if (box) bubble.prepend(box);
    }
  } else {
    // User / system: plain text with preserved line breaks; attachments
    // extracted and rendered as thumbnails below the bubble.
    const { text, media, docs } = splitUserContent(msg.content);
    userMedia = media;
    // Plain text with line breaks — but a pasted URL becomes a real link
    // (linkifyPlain escapes everything else exactly as escapeHtml did).
    if (role === 'user' && text && styled(mdOpts)) {      // role play: "*waves*" is an action here too
      setHTML(bubble, renderMarkdown(text, mdOpts));
      enhanceContent(bubble, mdOpts);
    } else {
      setHTML(bubble, linkifyPlain(text).replace(/\n/g, '<br>'));
      retargetLinks(bubble);
    }
    // A message that is only attachments has no text to frame: without this a
    // document-only message drew an empty bubble under its card.
    if (!text && (media.length || (docs && docs.length))) bubble.classList.add('media-only');
    // Render document cards below the bubble.
    for (const doc of (docs || [])) {
      const name = doc.name || doc.id || t('common.file');
      // Percent-encode: an id is ONE path segment, never a path. Interpolated
      // raw, a crafted `[[doc:../../api/export?format=json]]` built a card
      // whose "download" link walked out of /api/files/ and fetched a full
      // chat export instead. Same fix as markdown.js's expandDocDirectives.
      const did = encodeURIComponent(doc.id);
      // The icon and the name are one download link, padded to the card's
      // height: a finger on the card's icon or edge opens the file, not just
      // one on the 15px line of text. Preview stays its own sibling link.
      const card = el('div', { class: 'doc-card' }, [
        el('a', { class: 'doc-link doc-target', href: `/api/files/${did}/download`, download: name, target: '_blank' }, [
          el('span', { class: 'doc-icon' }, [fileIcon()]),
          el('span', { class: 'doc-name', text: name }),
        ]),
        el('a', { class: 'doc-preview-link', href: `/api/files/${did}/raw`, target: '_blank', title: t('msg.view_raw'), 'aria-label': t('msg.view_raw') }, [railIcon(RAIL_ICONS.eye)]),
      ]);
      col.append(card);
    }
  }
  col.append(bubble);

  // No media thumbnails at all in safe view — or in NIM, where mediaThumbEl
  // returns null and the wrapper is skipped entirely rather than appended
  // empty (an empty .msg-media still reserves layout, which would show as a
  // gap exactly where the picture was).
  if (!mediaHidden()) {
    if (msg.media_url) userMedia.push(normalizeMediaUrl(msg.media_url));
    for (const url of userMedia) {
      if (!url) continue;
      const thumb = mediaThumbEl(url);
      if (!thumb) continue;
      const media = el('div', { class: 'msg-media' });
      media.append(thumb);
      col.append(media);
    }
  }

  const meta = msg.metadata || {};
  const timeText = clockTime(msg.created_at) + (meta.model ? ` · ${meta.model}` : '');
  const timeLine = el('div', { class: 'msg-time', text: timeText });
  // A transcript that can be rewritten in place and shows no sign of it is a
  // transcript that lies. The marker is the feature, not decoration — and the
  // pre-edit text is what it shows on hover, which is the only thing
  // `metadata.original` is kept for.
  if (meta.edited_at) {
    timeLine.append(el('span', {
      class: 'msg-edited',
      title: meta.original
        ? t('msg.edited_was', { text: String(meta.original).slice(0, 200) })
        : t('msg.edited_title'),
      text: ` · ${t('msg.edited')}`,
    }));
  }
  // The kept part of a reply the composer's Stop cut short (the server's `stopped`).
  if (meta.stopped) timeLine.append(el('span', { class: 'msg-stopped', text: ` · ${t('turn.stopped')}` }));
  if (meta.hidden) {
    wrap.classList.add('ctx-hidden');
    timeLine.append(el('span', {
      class: 'msg-ctx-hidden', title: t('msg.hidden_title'),
      text: ` · ${t('msg.hidden_marker')}`,
    }));
  }
  // Time and the Copy/⋯ buttons share one line: a separate action row
  // cost every message an extra line of height for two small icons.
  const foot = el('div', { class: 'msg-foot' }, [timeLine]);
  col.append(foot);

  // Superseded generations, if this reply replaced one.
  if (role === 'assistant' && !isSub && !onlyThought && !bubble.classList.contains('image-job-bubble')) {
    const pager = altPagerEl(msg, bubble, mdOpts);
    if (pager) col.append(pager);
  }

  // Action row: Copy + a ⋯ menu, nothing else on screen. Every other action
  // lives in the menu (openMsgMenu below) so a long thread is not a wall of
  // buttons — on a phone the row is always visible, so each button costs a
  // line under EVERY message. Revealed on hover (desktop), always
  // tap-reachable (touch).
  const actions = el('div', { class: 'msg-actions' });
  const items = [];
  if (role !== 'system' && !onlyThought) actions.append(copyMsgBtn(msg));   // the box has its own Copy
  // Reply/quote (Feature 5) and thumbs feedback (Feature 28) are conversation, so neither sits
  // inside the mutations block below.
  if (!isSub && !onlyThought) {
    if (role !== 'system' && quotePreview(msg.content)) {
      items.push({ icon: 'reply', label: t('msg.reply'), title: t('msg.reply_action_title'), fn: () => setReplyTarget(msg) });
    }
    if (role === 'assistant') items.push(...feedbackMenuItems(msg));
  }
  const mut = [];
  if (role === 'assistant' && !isSub && !onlyThought && state.messages[state.messages.length - 1]?.id === msg.id) {
    mut.push({ icon: 'regenerate', label: t('msg.regenerate'), title: t('msg.regenerate_title'), fn: () => regenerateLast() });
  }
  if (role === 'user') {
    // Edit rewrites the stored row; the newest user message can also be
    // re-run from inside the editor. Distinct from the item below it,
    // whose honest label says it only prefills the composer — sending that
    // creates a NEW message and the original stays untouched.
    mut.push({ icon: 'rename', label: t('msg.edit'), title: t('msg.edit_title'), fn: () => openMessageEditor(msg, wrap) });
    mut.push({ icon: 'forward', label: t('msg.to_composer'), title: t('msg.to_composer_title'), fn: () => editUserMessage(msg) });
  }
  // API bots only — see threadIsApiBot.
  if (role !== 'system' && threadIsApiBot(msg.thread_id)) {
    const hidden = !!meta.hidden;
    mut.push({
      icon: 'eye',
      label: hidden ? t('msg.show_context') : t('msg.hide_context'),
      title: hidden ? t('msg.show_context_title') : t('msg.hide_context_title'),
      fn: () => toggleMessageHidden(msg, !hidden),
    });
  }
  mut.push({ icon: 'trash', label: t('msg.delete'), title: t('msg.delete_title'), danger: true, sep: true,
    fn: () => deleteMessage(msg.id, msg.thread_id) });
  items.push(...mut);
  if (items.length) actions.append(moreMsgBtn(items));
  if (role !== 'system' && !onlyThought) wrap._sheetItems = () => [{ icon: 'copy', label: t('msg.copy'), fn: () => copyMsgText(msg) }, ...items];
  if (actions.childElementCount) foot.append(actions);

  wrap.append(col);

  // click-to-zoom for inline videos. Images are NOT wired here any more:
  // markdown gives every inline <img> a data-full, and the one delegated
  // lightbox listener owns that attribute. Wiring both opened TWO stacked
  // lightboxes per click — closing one revealed the other.
  bubble.querySelectorAll('video').forEach((v) =>
    v.addEventListener('click', () => openLightbox(v.getAttribute('src'), { video: true })));
  pinOnImageLoad(wrap);
  // Interactive ```checklist tables: inject checkboxes + persistence.
  installChecklists(wrap, { message: msg });
  return wrap;
}

// A collapsed sub row's one-line summary: its first line, plain, capped.
const SUB_SUMMARY_MAX = 120;
function subSummary(content) {
  const line = noticeHeadline(content);
  if (!line) return glyphless(t('msg.working'));
  return line.length > SUB_SUMMARY_MAX ? `${line.slice(0, SUB_SUMMARY_MAX - 1).trimEnd()}…` : line;
}

// One collapsed line for a system notice: a level dot, the headline and the
// time; the full text (rendered markdown) only when opened. No avatar, no
// name, no bubble — status, not conversation. Copy/Delete live inside the
// opened body so the closed row stays a single line.
function noticeMessageEl(msg, notice) {
  const wrap = el('div', { class: `msg notice notice-${notice.level}`, dataset: { id: msg.id } });
  const details = el('details', { class: 'notice-details' });
  const time = clockTime(msg.created_at);
  details.append(el('summary', { class: 'notice-summary' }, [
    // Warnings and errors carry a shape and a word, not only a colour (a dot in a
    // colour is all a colour-blind reader got); the rest keep the quiet dot and say
    // their level to screen readers.
    ...(notice.level === 'warn' || notice.level === 'error' ? [
      el('span', { class: 'notice-level' }, [
        spriteIcon(notice.level === 'error' ? 'circle-x' : 'triangle-alert', 13),
        el('span', { text: t(`msg.notice_level_${notice.level}`) }),
      ]),
    ] : [
      el('span', { class: 'notice-dot', 'aria-hidden': 'true' }),
      el('span', { class: 'sr-only', text: t(`msg.notice_level_${notice.level}`) }),
    ]),
    el('span', { class: 'notice-text', dir: 'auto', text: notice.headline || t('msg.notice') }),
    time ? el('span', { class: 'notice-time', text: time }) : null,
  ]));
  const body = el('div', { class: 'notice-body', dir: 'auto' });
  // Filled on first open: a thread full of closed notices renders no markdown.
  details.addEventListener('toggle', () => {
    if (!details.open || body.dataset.filled) return;
    body.dataset.filled = '1';
    setHTML(body, renderMarkdown(msg.content || '', { noMedia: mediaHidden(), noLocal: noLocalPaths() }));
    enhanceContent(body, { noLocal: noLocalPaths() });
    const actions = el('div', { class: 'msg-actions notice-actions' }, [copyMsgBtn(msg)]);
    actions.append(moreMsgBtn([{ icon: 'trash', label: t('msg.delete'), title: t('msg.delete_title'),
      danger: true, fn: () => deleteMessage(msg.id, msg.thread_id) }]));
    body.append(actions);
  });
  details.append(body);
  wrap.append(details);
  // A task assigned from this chat: the line above is its (collapsed) announcement, and its live
  // card - timeline, approvals, Stop - sits right under it. Only the assigning line carries one.
  const taskCard = tasksUi.cardForMessage(msg);
  if (taskCard) wrap.append(taskCard);
  return wrap;
}

// Consecutive same-sender rows group: hide the repeated avatar/name + tighten
// the gap (iMessage/Slack feel). Only within ~5 min and the same calendar day.
function isGrouped(prev, msg) {
  if (!prev || !msg || prev.role !== msg.role) return false;
  // A collapsed notice shows no avatar, so a reply after it must show its own.
  if (classifyNotice(prev) || classifyNotice(msg)) return false;
  if ((msg.metadata && msg.metadata.sub) || (prev.metadata && prev.metadata.sub)) return false;
  if (dayKey(prev.created_at) !== dayKey(msg.created_at)) return false;
  return Math.abs(new Date(msg.created_at) - new Date(prev.created_at)) <= 5 * 60 * 1000;
}

function refreshQuickActions() {
  loadQuickActions(api.quickActions).then(() => {
    if (dom['messages'] && dom['messages'].querySelector('.empty-state.welcome')
        && state.activeThreadId && !state.messages.length) renderMessages(false);
  });
}

function prefillComposer(text) {
  const inp = dom['input'];
  if (!inp) return;
  inp.value = text;
  autosize(); updateSendEnabled(); inp.focus();
  try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch { /* ignore */ }
}

// Shimmer placeholder rows while a thread's history loads (no blank flash).
function renderSkeleton() {
  const box = dom['messages'];
  box.replaceChildren();
  const wrap = el('div', { class: 'skeleton-wrap' });
  const rows = [
    { me: false, w: ['62%', '40%'] }, { me: true, w: ['70%'] },
    { me: false, w: ['52%', '74%', '36%'] }, { me: true, w: ['48%'] },
  ];
  for (const r of rows) {
    wrap.append(el('div', { class: 'sk-row' + (r.me ? ' me' : '') }, [
      r.me ? null : el('div', { class: 'sk-av' }),
      el('div', { class: 'sk-lines' }, r.w.map((w) => {
        const l = el('div', { class: 'sk-line' }); l.style.width = w; return l;
      })),
    ].filter(Boolean)));
  }
  box.append(wrap);
}

// A bot with `quick_actions: false` gets no chips, pill or composer button, and none of the
// generic suggestion chips either.
function syncQuickAllowed() {
  const b = botById(state.activeThread?.bot_id) || botById(state.selectedBotId);
  setQuickAllowed(!(b && b.quick_actions === false));
  return !(b && b.quick_actions === false);
}

/** The DOM nodes for state.messages[from, to): date separators and message rows.
 *  `lead`: the first row gets its date separator (a whole list, or a window's first row);
 *  without it the run continues the previous message's day and grouping (rows added at the end). */
function buildMessageNodes(from, to, { lead = true } = {}) {
  const out = [];
  let lastDay = '';
  let prev = null;
  if (!lead && from > 0) {
    prev = state.messages[from - 1];
    lastDay = dayKey(prev.created_at) || '';
  }
  for (let i = from; i < to; i += 1) {
    const msg = state.messages[i];
    // Build the row BEFORE the date separator. In NIM a picture-only message
    // renders as null, and a day whose every message was a picture must not
    // leave a dangling "Tuesday" heading with nothing under it — so the
    // separator is only emitted once we know something will follow it.
    const node = messageEl(msg);
    // null = NIM dropped a picture-only row. Skip it WITHOUT touching `prev`,
    // so the dropped message can't break the grouping run either side of it —
    // two texts from the same sender with an image between them should still
    // read as one grouped run once the image is gone.
    if (!node) continue;
    const dk = dayKey(msg.created_at);
    if (dk && dk !== lastDay) {
      const sep = el('div', { class: 'date-sep', text: dayLabel(msg.created_at) });
      sep.dataset.day = dk;
      out.push(sep);
      lastDay = dk;
      prev = null;   // a date break ends a run, so the next row shows identity
    }
    if (isGrouped(prev, msg)) node.classList.add('grouped');
    out.push(node);
    prev = msg;
  }
  return out;
}

// The windowed message list (js/thread-pager.js MessageWindow): created once, reads the live
// state.messages and the live #messages box.
let msgWindow = null;
function messageWindow() {
  if (!msgWindow || msgWindow.box !== dom['messages']) {
    msgWindow = new MessageWindow({
      box: dom['messages'],
      getMessages: () => state.messages,
      build: buildMessageNodes,
      getMore: () => ({ has: state.hasMoreOlder, loading: state.loadingOlder, onClick: loadOlderMessages }),
      t, el,
    });
  }
  return msgWindow;
}

function renderMessages(stick = true) {
  closeMsgMenu();
  const quickOk = syncQuickAllowed();
  const box = dom['messages'];
  box.replaceChildren();   // takes any cached-tail rows with it
  cachedPainted.delete(state.activeThreadId);
  if (!state.messages.length) {
    const wbot = botById(state.activeThread?.bot_id) || botById(state.selectedBotId);
    const welcome = el('div', { class: 'empty-state welcome' }, [
      avatarNode(wbot, 'welcome-avatar'),
      el('h2', { class: 'welcome-title', text: wbot ? t('welcome.with_bot', { name: wbot.name }) : t('welcome.generic') }),
      el('p', { class: 'welcome-sub', text: botModelLine(wbot) ? `${wbot.emoji || ''} ${botModelLine(wbot)}`.trim() : t('welcome.say_hi') }),
    ]);
    // Suggestion chips prefill the composer (no auto-send — consistent with the
    // no-slash-command design).
    // Desktop shows the quick actions instead (js/quick-actions.js; a click
    // puts the action's pill in the composer). Mobile and a server
    // that served no actions keep the three suggestions.
    const quick = (!isMobile()) ? quickWelcomeChips() : [];
    if (quick.length) {
      welcome.append(el('div', { class: 'welcome-quick' }, quick));
    }
    // With no served actions the quick block is the upload chip alone; the three
    // suggestions still belong under it.
    if ((!quick.length || !quickActionList().length) && quickOk) {
      // welcome.chip_search keeps a TRAILING SPACE on purpose: the chip prefills
      // the composer and leaves the caret after it, ready for the query.
      const chips = [t('welcome.chip_help'), t('welcome.chip_summary'), t('welcome.chip_search')];
      welcome.append(el('div', { class: 'welcome-chips' }, chips.map((c) =>
        el('button', { class: 'welcome-chip', text: c.trim(), onclick: () => prefillComposer(c) }))));
    }
    box.append(welcome);
  } else {
    // At most about WINDOW_MAX rows are painted (js/thread-pager.js): the newest window of a
    // long thread, with a spacer standing in for the rest.
    messageWindow().render();
  }
  if (state.thinking[state.activeThreadId]) box.append(typingEl());
  else paintFailure();
  restoreStreams();

  // Bug 1: Restore saved scroll position if available (and user wasn't at the
  // bottom), otherwise scroll to bottom if stick is true.
  const savedPos = state.scrollPositions[state.activeThreadId];
  if (savedPos !== undefined && !stick) {
    // Re-apply the saved offset until the layout settles — a single assignment
    // clamps to 0 while the rebuilt thread's height is still growing.
    settleScroll(() => savedPos);
  } else if (stick) {
    // Pin to the bottom until the thread's layout settles (see settleScrollBottom)
    // — a single jump lands short while images/code/fonts keep growing the height.
    settleScrollBottom();
  }
  // Clear consumed saved position so future renders (e.g. pagination) don't
  // re-apply a stale value.
  delete state.scrollPositions[state.activeThreadId];
}

function appendMessageToView(msg) {
  if (state.messages.some((m) => m.id === msg.id)) return;
  state.messages.push(msg);
  const box = dom['messages'];
  const win = messageWindow();
  if (!win.atTail()) {
    // Reading far back in a long thread: the newest rows are not painted. Your own message
    // takes you to the end; someone else's only counts toward the jump-to-new badge.
    if (msg.role === 'user') { win.ensureTail(); scrollToBottom(true); return; }
    win.noteLiveAppend();
    showScrollButton(true);
    bumpUnseen();
    announceMessage(msg);
    return;
  }
  const emptyState = box.querySelector('.empty-state');
  if (emptyState) emptyState.remove();
  // Build the row first: in NIM a picture-only message renders as null, and
  // there is no point emitting a date separator for a row that will not exist.
  const node = messageEl(msg);
  if (!node) return;
  // Day separator if needed.
  const last = state.messages[state.messages.length - 2];
  const dk = dayKey(msg.created_at);
  const sameDay = last && dayKey(last.created_at) === dk;
  if (!sameDay) {
    box.insertBefore(el('div', { class: 'date-sep', text: dayLabel(msg.created_at) }), box.querySelector('.typing'));
  }
  // Group consecutive same-sender rows live too (matches the full re-render),
  // so a second reply doesn't show a redundant avatar/name until the next render.
  if (sameDay && isGrouped(last, msg)) node.classList.add('grouped');
  const typing = box.querySelector('.typing');
  if (typing) box.insertBefore(node, typing); else box.append(node);
  win.afterLiveAppend();             // over the cap at the end of the list: drop rows from the top
  if (isNearBottom()) scrollToBottom();
  else { showScrollButton(true); if (msg.role !== 'user') bumpUnseen(); }
  if (msg.role !== 'user') announceMessage(msg);
}

// Whether the live "working" panel inside the typing bubble is expanded.
// Module-level so it survives typing-element re-renders during a turn.
let progressOpen = false;

function typingEl() {
  const bot = botById(state.activeThread?.bot_id) || botById(state.selectedBotId);
  const bubble = el('div', { class: 'bubble typing-bubble', title: t('progress.title') }, [
    el('span', { class: 'dots' }, [el('span'), el('span'), el('span')]),
    el('span', { class: 'typing-hint' }, [t(progressOpen ? 'progress.hint_hide' : 'progress.hint_show'), ' ', spriteIcon(progressOpen ? 'chevron-down' : 'chevron-right', 12)]),
  ]);
  const panel = el('div', { class: 'progress-panel' });
  if (!progressOpen) panel.hidden = true;
  bubble.addEventListener('click', () => {
    progressOpen = !progressOpen;
    panel.hidden = !progressOpen;
    bubble.querySelector('.typing-hint').replaceChildren(t(progressOpen ? 'progress.hint_hide' : 'progress.hint_show'), ' ', spriteIcon(progressOpen ? 'chevron-down' : 'chevron-right', 12));
    if (progressOpen) renderProgressPanel();
  });
  const wrap = el('div', { class: 'typing' }, [
    avatarNode(bot, 'msg-avatar', state.activeThread),
    el('div', { class: 'typing-col' }, [bubble, panel]),
  ]);
  if (progressOpen) setTimeout(renderProgressPanel, 0);
  return wrap;
}

// Live "what the model is doing" list inside the typing indicator.
function renderProgressPanel() {
  const panel = dom['messages'].querySelector('.progress-panel');
  if (!panel || panel.hidden) return;
  const items = state.progress[state.activeThreadId] || [];
  if (!items.length) {
    panel.replaceChildren(el('div', { class: 'progress-item idle', text: t('progress.idle') }));
    panel._painted = 0;
    return;
  }
  // Append-only: rebuilding all 200 rows per frame was the single biggest cost
  // on a tool-heavy turn. `_painted` tracks how many rows are already on screen;
  // a shrink (thread switch, reset) falls back to a full repaint.
  let from = panel._painted || 0;
  if (from > items.length || panel.querySelector('.progress-item.idle')) {
    panel.replaceChildren();
    from = 0;
  }
  if (from === items.length) return;
  const frag = document.createDocumentFragment();
  for (const it of items.slice(from)) {
    const icon = it.kind === 'tool' ? RAIL_ICONS.tools : (it.kind === 'thinking' ? RAIL_ICONS.brain : RAIL_ICONS.messages);
    const label = it.kind === 'tool' ? `${it.name}  ${it.text}` : it.text;
    frag.append(el('div', { class: `progress-item ${it.kind}` }, [railIcon(icon), document.createTextNode(` ${label}`)]));
  }
  panel.append(frag);
  panel._painted = items.length;
  panel.scrollTop = panel.scrollHeight;
}

// ===================== Turn status (gateway phase) =====================
// The gateway reports what a turn is DOING before any token exists —
// preparing context, loading a model, running a tool. On a cold local model
// that is a minute of animated dots saying nothing; this turns it into a line
// that says which minute it is.
//
// Literal keys, not t('turn.phase_' + phase): the phase strings come off the
// wire, so a concatenated lookup would let the server name any key in the
// catalogue (and tests/i18n-keys.test.js could not see which keys are live).
// An unknown phase falls back to the generic label rather than rendering the
// server's own word for it.
const TURN_PHASE_KEYS = {
  preparing_context: 'turn.phase_preparing_context',
  preparing_workspace: 'turn.phase_preparing_workspace',
  starting_model: 'turn.phase_starting_model',
  loading_model: 'turn.phase_starting_model',
  waiting_model: 'turn.phase_waiting_model',
  streaming: 'turn.phase_streaming',
  finishing: 'turn.phase_finishing',
};

function turnPhaseText(phase) {
  if (!phase || typeof phase !== 'string') return '';
  if (phase.startsWith('tool:')) {
    const name = phase.slice(5).trim();
    // A tool name is server-supplied text in a UI string — el()/textContent
    // escape it, and the cap stops one long name from pushing the layout.
    if (name) return t('turn.phase_tool', { name: name.slice(0, 40) });
  }
  const key = TURN_PHASE_KEYS[phase];
  return key ? t(key) : t('turn.phase_generic');
}

const turnLine = createTurnLine();   // js/turn-wait.js: the kit's waiting line inside .turn-phase

// The bot's talking character in the open chat (js/chat-character*.js). Every call into it is
// harmless when it is absent or broken.
const chatCharacter = createCharacterGate({
  thread: () => (state.activeThreadId && state.activeThread?.id === state.activeThreadId ? state.activeThread : null),
  bot: () => botById(state.activeThread?.bot_id) || null,
  noImages: () => nimEnabled(),
  signedIn: () => !gateActive(),
  room: (on) => setCharacterRoom(on),
  // A browser remembers a failed import() by its address: another try gets another one.
  make: (tries) => (tries ? import(`./chat-character.js?retry=${tries}`) : import('./chat-character.js?v=5')).then((m) => m.createChatCharacter({
    app: dom.app, messages: dom['messages'], header: dom['messages'].parentElement.querySelector('.chat-header'),
    input: dom['input'], picture: () => dom['ch-avatar'], isMobile: () => isMobile(),
    wait: () => turnLine.current(), onToggle: () => chatCharacter.toggle(), onFail: () => chatCharacter.fail(),
  })),
});

/** The space above the first message that keeps a short chat clear of the character. Adding or
 *  taking it away moves nobody: a reader at the end stays there, one further up keeps their place. */
function setCharacterRoom(on) {
  const box = dom['messages'];
  if (!box || box.classList.contains('has-character') === on) return;
  const atEnd = isNearBottom(40);
  const flip = () => box.classList.toggle('has-character', on);
  if (atEnd || !box.scrollTop) flip(); else messageWindow()._keepAnchor(flip);
  if (atEnd && box.scrollHeight > box.clientHeight) {
    const prev = box.style.scrollBehavior;
    box.style.scrollBehavior = 'auto';
    box.scrollTop = box.scrollHeight;
    box.style.scrollBehavior = prev;
  }
}

/** Paint (or clear) the active thread's phase line.
 *
 *  It rides the typing indicator until the first token arrives, then the
 *  streaming bubble — the typing indicator is REMOVED at stream_start, so a
 *  line parented to it would vanish exactly when a tool call mid-reply makes
 *  it most useful.
 */
function paintTurnPhase() {
  const box = dom['messages'];
  if (!box) return;
  const phase = state.activeThreadId ? state.turnPhase[state.activeThreadId] : null;
  // No named phase (a direct model) still says it is working, in words. While the thinking box
  // is all there is of the reply it says that itself: then only a tool is worth a line.
  const thinks = !!box.querySelector('.msg.streaming.thinks') && !String(phase || '').startsWith('tool:');
  const text = thinks ? '' : turnPhaseText(phase) || (box.querySelector('.typing-col, .msg.streaming.waits') ? t('turn.phase_generic') : '');
  const host = box.querySelector('.msg.streaming .msg-col') || box.querySelector('.typing-col');
  let line = box.querySelector('.turn-phase');
  if (!state.thinking[state.activeThreadId]) delete state.turnSince[state.activeThreadId];
  if (!text || !host) { turnLine.drop(); if (line) line.remove(); return; }
  // The typing element is rebuilt wholesale by refreshTyping(), and the
  // streaming bubble replaces it — so re-home the line rather than assuming
  // the node it was appended to still exists.
  if (!line || line.parentElement !== host) {
    const pinned = isNearBottom(220);
    if (line) line.remove();
    line = el('div', { class: 'turn-phase' });
    host.append(line);
    if (pinned) scrollToBottom(true);   // the new line stays in view, not under the composer
  }
  turnLine.show(line, { phase, text, since: state.turnSince[state.activeThreadId] });
}

/** The server says how long a turn has run (`turn_ms`), not a time of day: this device's clock may be
 *  wrong. A known start is only corrected when it is off by more than the way here can explain. */
function noteTurnStart(threadId, ms) {
  if (!Number.isFinite(ms)) return;
  const since = Date.now() - ms;
  if (!(Math.abs((state.turnSince[threadId] || 0) - since) < 2000)) state.turnSince[threadId] = since;
}

function setTurnPhase(threadId, phase) {
  if (!threadId) return;
  if (phase) state.turnPhase[threadId] = phase;
  else delete state.turnPhase[threadId];
  if (threadId !== state.activeThreadId) return;
  paintTurnPhase();
  if (phase) chatCharacter.call('phase', phase);
}

function refreshTyping() {
  const box = dom['messages'];
  const existing = box.querySelector('.typing');
  // Never show the dots while a reply is actively streaming in.
  const want = !!state.thinking[state.activeThreadId] && !box.querySelector('.msg.streaming');
  if (want && !existing) {
    box.append(typingEl());
    if (isNearBottom()) scrollToBottom();
    // The animated dots are the sighted reader's "it heard you". Nothing said
    // so for a screen reader: the next announcement was the finished reply,
    // which for a slow local model is a minute of silence after pressing
    // send. Its own short announcement, separate from the reply's — WCAG
    // 4.1.3, and the reason the content region is NOT reused for it.
    announceResponding();
  } else if (!want && existing) {
    existing.remove();
    // Empty the status region when the wait ends, so a reader who tabs back to
    // it later is not told something is still in progress that finished long
    // ago. aria-atomic + empty text announces nothing.
    if (dom['sr-status']) dom['sr-status'].textContent = '';
  }
  // Either branch can leave the phase line parented to a node that just went
  // away (or arrive at a fresh typing bubble that needs it back).
  paintTurnPhase();
}

// A stopped reply leaves one quiet, unstored line (and a screen-reader status).
function noteReplyStopped(threadId) {
  const box = dom['messages'];
  if (!box || threadId !== state.activeThreadId) return;
  box.querySelector('.turn-stopped')?.remove();
  box.append(el('div', { class: 'turn-stopped', text: t('turn.stopped') }));
  if (isNearBottom()) scrollToBottom();
  announce(t('turn.stopped'), false, 'sr-status');
}

function announceResponding() {
  const bot = botById(state.activeThread?.bot_id) || botById(state.selectedBotId);
  const who = (bot && bot.name) ? bot.name : t('common.assistant');
  // 'sr-status', not the message log: this is a transient state, and
  // filing it into the transcript region leaves a reader re-reading
  // "X is responding" between every pair of real messages.
  announce(t('msg.announce_responding', { name: who }), false, 'sr-status');
}

/** The last thing said in the open chat, past tool lines and system notices. */
function lastSaid() {
  return [...state.messages].reverse().find((m) => !(m.metadata && m.metadata.sub) && !classifyNotice(m));
}
// The server's line after a restart that took a question with it. By its code; the sentence is for a
// server that does not send one.
const isRestartNotice = (m) => (m.metadata?.notice?.code === 'restart_lost')
  || (!!m.metadata?.notice && /^DisPatch restarted before it could answer/.test(m.content || ''));

/** The open chat's last question got no answer: say so, with Retry. Known from the error frame, from the
 *  chat's own status after a reload, or because the link broke while the bot was at work. */
function paintFailure({ live = false } = {}) {
  const tid = state.activeThreadId;
  dom['messages'].querySelector('.msg.error')?.remove();
  if (!tid || state.thinking[tid] || pendingFor(tid)) return;
  const last = lastSaid();
  if (!last || last.role !== 'user') { delete state.failed[tid]; return; }
  const row = state.threads.find((x) => x.id === tid) || state.activeThread;
  const lost = state.messages.some((m) => isRestartNotice(m) && m.created_at >= last.created_at);
  const why = state.failed[tid] || (lost || (row && row.status === 'error') ? { text: t('msg.unanswered') } : null);
  if (why) appendErrorBubble(why, tid, live);
}

/** Is the open chat what the person is looking at? A phone's list, Settings and a full-page tool cover it. */
function chatOnScreen() {
  return !settingsOpen() && !document.body.classList.contains('tool-full')
    && (!isMobile() || dom.app.dataset.view === 'chat');
}

/** `live`: it failed just now, so a reader at the end stays at the end. A repaint moves nobody. */
function appendErrorBubble(why, threadId, live = false) {
  const { text, detail = '' } = why;
  const follow = live && isNearBottom();
  const box = dom['messages'];
  const bubble = el('div', { class: 'bubble', dir: 'auto' });   // see renderMessage: content picks its own direction
  bubble.append(el('span', { class: 'bubble-error-text' }, iconLabel(RAIL_ICONS.alert, text)));
  if (detail) bubble.append(el('span', { class: 'bubble-error-detail', text: detail }));
  const tid = threadId || state.activeThreadId;
  const retryBtn = el('button', { class: 'retry-btn', text: t('msg.retry') });
  retryBtn.addEventListener('click', () => {
    if (!tid) return;
    const ok = !!(socket && socket.send({ type: 'retry', thread_id: tid }));
    if (ok) {
      delete state.failed[tid];
      node.remove();
      state.thinking[tid] = true;
      reflectComposerState();
    } else toast(t('toast.offline'), true);
  });
  bubble.append(retryBtn);

  const node = el('div', { class: 'msg error' }, [
    el('div', { class: 'msg-col' }, [bubble]),
  ]);
  box.append(node);
  if (follow) scrollToBottom();
}

// ===================== Scroll handling =====================
function isNearBottom(px = 140) {
  const b = dom['messages'];
  return b.scrollHeight - b.scrollTop - b.clientHeight < px;
}
function scrollToBottom(instant = false) {
  // A reply arriving while a menu is up: scrolling would close it, so the list follows afterwards.
  if (menuOpen()) { afterMenu(() => scrollToBottom(instant)); return; }
  const b = dom['messages'];
  // A long thread read far back: paint the newest rows first, and jump (a smooth scroll over that
  // distance would run through the spacer while the window moves under it).
  if (messageWindow().ensureTail()) instant = true;
  if (instant) {
    // Temporarily override CSS scroll-behavior: smooth for an immediate jump.
    b.style.scrollBehavior = 'auto';
    b.scrollTop = b.scrollHeight;
    // Re-apply across the next couple of frames. On a fresh thread open the
    // avatar images and highlighted code blocks decode AFTER this first paint
    // and grow the scroll height — a single assignment lands short of the true
    // bottom (the reported "doesn't open at the bottom" bug). Mirrors the second
    // pass the smooth path already does.
    requestAnimationFrame(() => {
      b.scrollTop = b.scrollHeight;
      requestAnimationFrame(() => {
        b.scrollTop = b.scrollHeight;
        b.style.scrollBehavior = '';
      });
    });
  } else {
    // Use the standard scrollTo API for a smooth scroll that reliably reaches
    // the absolute bottom. A second rAF pass catches any layout shifts from
    // lazy-loaded images or code blocks that change height after the first frame.
    b.scrollTo({ top: b.scrollHeight, behavior: lessMotion() ? 'auto' : 'smooth' });
    requestAnimationFrame(() => {
      b.scrollTo({ top: b.scrollHeight, behavior: lessMotion() ? 'auto' : 'smooth' });
    });
  }
  showScrollButton(false);
}

// Open-a-thread scroll settle: re-apply a target scroll position across frames
// until the layout stops growing (or a deadline). A freshly rendered thread keeps
// growing for many frames — images decode, code highlights, web fonts swap — so a
// one-shot assignment lands short (stick) or clamps to 0 (restore, when the saved
// offset briefly exceeds the still-small scrollHeight). targetFn(box) returns the
// desired scrollTop each frame. The settle is cancelled the instant the user
// scrolls/keys with intent, so it never fights someone reading back up the thread.
let settleToken = 0;
function settleScroll(targetFn, maxMs = 1600) {
  const b = dom['messages'];
  const token = ++settleToken;             // supersede any in-flight settle
  const start = performance.now();
  let lastH = -1, stable = 0, done = false;
  b.style.scrollBehavior = 'auto';
  const finish = () => {
    if (done) return;
    done = true;
    b.style.scrollBehavior = '';
    b.removeEventListener('wheel', onUser);
    b.removeEventListener('touchstart', onUser);
    b.removeEventListener('keydown', onUser);
    showScrollButton(!isNearBottom());
  };
  const onUser = () => finish();           // user takes over → stop pinning
  b.addEventListener('wheel', onUser, { passive: true });
  b.addEventListener('touchstart', onUser, { passive: true });
  b.addEventListener('keydown', onUser);
  const step = () => {
    if (done || token !== settleToken) { finish(); return; }
    b.scrollTop = targetFn(b);
    const h = b.scrollHeight;
    stable = (h === lastH) ? stable + 1 : 0;
    lastH = h;
    // Four stable frames (~64ms) or the deadline ends the settle.
    if (stable >= 4 || performance.now() - start > maxMs) { finish(); return; }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function settleScrollBottom(maxMs = 1600) { settleScroll((b) => b.scrollHeight, maxMs); }
let unseenCount = 0;
function updateScrollBadge() {
  const b = dom['sb-count'];
  if (!b) return;
  if (unseenCount > 0) { b.textContent = unseenCount > 99 ? '99+' : String(unseenCount); b.classList.remove('hidden'); }
  else b.classList.add('hidden');
}
function bumpUnseen() { unseenCount += 1; updateScrollBadge(); }
function resetUnseen() { unseenCount = 0; updateScrollBadge(); }
// The jump-to-bottom button floats just above the composer, wherever its top is.
// A fixed offset (96px, 110px on a phone) assumed an empty one-line composer: a
// long draft, a pending attachment or a reply chip grew the composer up and over
// the button. The offset is measured instead, as the minimised-tool tray does.
function trackComposerForScrollButton() {
  const sb = dom['scroll-bottom'];
  const comp = dom['composer'];
  const box = sb && sb.offsetParent;
  if (!sb || !comp || typeof ResizeObserver !== 'function') return;
  const place = () => {
    const host = sb.offsetParent || box;
    if (!host || comp.offsetParent === null) return;
    const gap = host.getBoundingClientRect().bottom - comp.getBoundingClientRect().top;
    if (gap > 0) sb.style.setProperty('--sb-bottom', `${Math.round(gap + 12)}px`);
  };
  new ResizeObserver(place).observe(comp);
  window.addEventListener('resize', place);
  place();
}
function showScrollButton(show) {
  dom['scroll-bottom'].classList.toggle('hidden', !show);
  if (!show) resetUnseen();
}

// ===================== Composer =====================
function reflectComposerState() {
  const thinking = !!state.thinking[state.activeThreadId];
  const noThread = !state.activeThreadId;
  const offline = state.started && !state.connected;
  dom['input'].disabled = noThread;
  // With no thread open the composer was already INERT (the input is disabled
  // above, sendMessage() bails on !state.activeThreadId, and updateSendEnabled
  // keeps ↑ disabled) — it just didn't LOOK it: a full-strength row inviting a
  // click that does nothing. Say so instead: dim the whole row and swap the
  // placeholder for one that names the missing step. The attach ＋ is disabled
  // for the same reason — an attachment with nowhere to go is a dead end, and
  // sendMessage() would refuse it anyway.
  dom['composer'].classList.toggle('no-thread', noThread);
  dom['attach-btn'].disabled = noThread;
  reflectPlaceholder();
  syncQuickAllowed();
  dom['quick-btn'].disabled = noThread;
  // The reply's status lives beside the bot's dots (paintTurnPhase); the foot keeps offline only.
  dom['waiting'].hidden = !offline;
  dom['waiting'].textContent = t('composer.offline');
  dom['waiting'].classList.toggle('offline-note', offline);
  updateSendEnabled();
  reflectStopButton();
  refreshTyping();
}

// ===================== Stop (abort a running turn) =====================
// Which thread has an abort in flight. One at a time is enough: the button
// belongs to the active thread and the state clears the moment the turn does.
let stopRequestedThread = null;
// The newest message when Stop was pressed: a turn that then ends with a new row (a reply that
// finished anyway, or the kept part, which carries its own "Reply stopped." stamp) needs no line.
let stopRequestedLastId = null;

function clearStopRequest(threadId) {
  if (!threadId || stopRequestedThread !== threadId) return;
  stopRequestedThread = null;
  reflectStopButton();
}

// Stop is offered while the open chat is working.
function canStopReply() {
  return !!(state.activeThreadId && state.thinking[state.activeThreadId]);
}

function stopReply() {
  if (!canStopReply()) return;
  const tid = state.activeThreadId;
  const ok = !!(socket && socket.send({ type: 'abort', thread_id: tid }));
  if (!ok) { toast(t('toast.offline'), true); return; }
  stopRequestedThread = tid;
  stopRequestedLastId = state.messages[state.messages.length - 1]?.id ?? null;
  chatCharacter.call('stopped');
  reflectStopButton();
}

// The composer's hint. While Stop sits beside Send on a phone the field is
// about half as wide, and "Type a message…" wrapped onto a second line that the
// one-line field cut off; the short form (the field's own accessible name)
// fits. A picked quick action keeps its own hint.
function reflectPlaceholder() {
  const noThread = !state.activeThreadId;
  const text = (!noThread && quickPlaceholder())
    || t(noThread ? 'composer.placeholder_no_thread' : 'composer.placeholder');
  if (dom['input'].getAttribute('placeholder') === text) return;
  dom['input'].setAttribute('placeholder', text);
  // The field's height follows its content, and an empty field's scrollHeight
  // is the placeholder's: measure again or it keeps the old hint's height.
  if (!dom['input'].value) autosize();
}

function reflectStopButton() {
  const btn = dom['stop'];
  if (!btn) return;
  const show = canStopReply();
  btn.classList.toggle('hidden', !show);
  reflectSendSlot();
  reflectPlaceholder();
  if (!show) { btn.disabled = false; return; }
  // Disabled until the turn actually ends (or the server refuses, which comes
  // back as an 'error' frame and releases it) — a second click would only
  // send a duplicate abort for a turn already being torn down.
  const pending = stopRequestedThread === state.activeThreadId;
  btn.disabled = pending;
  btn.setAttribute('aria-label', t(pending ? 'composer.stopping' : 'composer.stop'));
  btn.title = t(pending ? 'composer.stopping' : 'composer.stop');
}

// Send and Stop share a slot: Stop stands in Send's place while the field is empty;
// typed text brings Send back beside it (sends queue server-side during a reply).
function reflectSendSlot() {
  const hasContent = dom['input'].value.trim().length > 0 || state.attachments.length > 0;
  const hide = canStopReply() && !hasContent;
  if (dom['send'].classList.contains('hidden') === hide) return;
  dom['send'].classList.toggle('hidden', hide);
  if (!dom['input'].value) autosize();   // the field's width changed, and an empty field is as tall as its hint
}

function updateSendEnabled() {
  // Multiple messages may be queued while a reply is pending — the server
  // serialises turns per thread — so we do NOT disable on "thinking".
  const hasContent = dom['input'].value.trim().length > 0 || state.attachments.length > 0;
  dom['send'].disabled = !hasContent || !state.activeThreadId;
  reflectSendSlot();
}

function autosize() {
  const ta = dom['input'];
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, 150) + 'px';
  const n = ta.value.length;
  dom['char-count'].hidden = n <= 4000;
  if (n > 4000) dom['char-count'].textContent = t('composer.chars', { count: n });
}

function sendMessage() {
  const text = dom['input'].value.trim();
  if ((!text && !state.attachments.length) || !state.activeThreadId) return;
  // `@agent do the thing` is an Assign task request: confirm it in the dialog instead of sending
  // it as chat. Anything that is not a mention of an agent you may use sends as before.
  if (!state.attachments.length && tasksUi.interceptSend(text, state.activeThreadId)) return;
  const draftThread = state.activeThreadId;   // the thread this text belongs to
  // Note: intentionally NOT blocked while a reply is pending — queued sends are
  // serialised server-side, so the user can fire off several in a row.

  let full = text;
  if (state.attachments.length) {
    // Images as markdown; videos as [[media:...]]; documents as [[doc:...]].
    const refs = state.attachments.map((a) => {
      if (a.kind === 'document') return `[[doc:${a.id}|${a.name}]]`;
      if (a.kind === 'video') return `[[media:${a.url}|${a.name}]]`;
      return `![${a.name}](${a.url})`;
    }).join('\n');
    full = text ? `${text}\n\n${refs}` : refs;
  }
  if (full.length > 65536) { toast(t('toast.too_long'), true); return; }
  const frame = { type: 'send', thread_id: state.activeThreadId, text: full, client_msg_id: newClientMsgId() };
  // Included in the frame itself (not a separate call) so a reconnect replay
  // — which resends this exact object unchanged — carries the quote too.
  if (state.replyTarget) frame.reply_to = state.replyTarget.id;
  // Quick action picked in the composer: the id rides in the frame (so a
  // reconnect replay carries it); the server expands it into the prompt and
  // stores the typed text with metadata.action.
  const quickAction = currentQuickAction();
  if (quickAction) frame.action = quickAction.id;
  const ok = !!(socket && socket.send(frame));
  if (!ok) { toast(t('toast.offline'), true); return; }
  trackPendingSend(frame);
  // Show what was just sent, immediately. Before this the composer emptied and
  // nothing appeared until the server's broadcast came back — on a slow link
  // (or a stalled turn) that reads as "my message was eaten", and the Retry
  // chip fired 20s later against a chat that showed no trace of it.
  showOptimisticSend(frame.client_msg_id, state.activeThreadId, full,
    quickAction ? { action: { id: quickAction.id, label: quickAction.label } } : {});

  dom['input'].value = '';
  // The words are in the outbox now, so the draft copy of them is no longer a
  // safety net — it is a second copy that would reappear in the composer the
  // next time this thread is opened.
  clearDraftFor(draftThread);
  clearAttachments();
  clearReplyTarget();
  clearQuickAction();
  autosize();
  // Optimistic "thinking" — shows the typing bubble + waiting label right away
  // (the composer itself stays usable for queued follow-up messages).
  state.thinking[state.activeThreadId] = true;
  state.turnSince[state.activeThreadId] ||= Date.now();
  reflectComposerState();
}

// ===================== Local store (drafts / outbox / offline reading) ======
// js/store.js keeps three things in IndexedDB: the composer text you never
// sent, the sends the server has not acked, and the tail of the threads you
// opened. All three are conveniences; none of them is authoritative.
//
// TIER. The store is scoped to the tier this session is running in, and the
// instance is REBUILT whenever that changes. A lock or a profile switch deletes
// the cache outright (lockToTarget), so nobody inherits another profile's rows.
let localStore = null;
let cachePainter = null;
// Thread ids whose cached tail actually reached the screen. Only used to
// decide whether a FAILED fetch may leave those rows up instead of replacing a
// readable history with an empty state.
const cachedPainted = new Set();

function ensureLocalStore() {
  const tier = TIER_FULL;
  if (localStore && localStore.tier === tier) return localStore;
  if (localStore) localStore.close();
  localStore = createStore({ tier });
  cachePainter = createCachePainter({
    store: localStore,
    // "Nothing real is on screen" — state.messages is reassigned per thread, so
    // an empty one means the fetch has not landed and no live frame has been
    // appended.
    isEmpty: (tid) => tid === state.activeThreadId && !state.messages.length,
    paint: paintCachedMessages,
  });
  cachedPainted.clear();
  return localStore;
}

/** Load what this tier persisted. Called at boot BEFORE the socket connects, so
 *  restored outbox frames are in pendingSends by the time the first 'open'
 *  fires and the normal replay path carries them — no second send mechanism,
 *  and no window where a queued message is neither on screen nor in flight. */
async function restoreLocalState() {
  const store = ensureLocalStore();
  state.drafts = new Set();
  try {
    for (const id of await store.draftThreadIds()) state.drafts.add(id);
  } catch { /* storage refused — the app works, the drafts are gone */ }
  try {
    for (const row of await store.listOutbox()) {
      const cmid = row.frame && row.frame.client_msg_id;
      if (!cmid || pendingSends.has(cmid)) continue;
      // sentAt is stamped NOW, not when it was typed: it measures how long this
      // has been waiting on THIS socket, and a frame queued yesterday would
      // otherwise raise the Retry chip before a socket had even opened.
      pendingSends.set(cmid, {
        frame: row.frame, thread_id: row.thread_id, text: row.text, sentAt: Date.now(),
      });
    }
  } catch { /* same */ }
  if (pendingSends.size && !pendingSweepTimer) {
    pendingSweepTimer = setInterval(updateRetryChip, 5000);
  }
  updateRetryChip();
  renderThreads();
}

// -- drafts ------------------------------------------------------------------
const DRAFT_DEBOUNCE_MS = 400;
let draftTimer = null;
let draftPending = null;   // {tid, text} — the thread it was TYPED in

function scheduleDraftSave() {
  const tid = state.activeThreadId;
  if (!tid) return;
  // The thread id is captured here rather than read inside the timeout: a
  // switch during the debounce window would otherwise file one thread's words
  // under another thread's name.
  draftPending = { tid, text: dom['input'].value };
  clearTimeout(draftTimer);
  draftTimer = setTimeout(flushDraft, DRAFT_DEBOUNCE_MS);
}

function flushDraft() {
  clearTimeout(draftTimer); draftTimer = null;
  const p = draftPending; draftPending = null;
  if (p) saveDraft(p.tid, p.text);
}

function saveDraft(tid, text) {
  if (!tid) return;
  const has = !!(text && text.trim());
  const changed = has !== state.drafts.has(tid);
  if (has) state.drafts.add(tid); else state.drafts.delete(tid);
  if (changed) touchThreadRow(tid);
  ensureLocalStore().setDraft(tid, has ? text : '').catch(() => {});
}

/** Drop every local write still waiting on a timer. Called the moment the
 *  profile leaves (lockToTarget) and on reboot: a write that was scheduled for one
 *  profile must never land for the next. */
function cancelLocalWrites() {
  clearTimeout(draftTimer); draftTimer = null; draftPending = null;
  clearTimeout(cacheRefreshTimer); cacheRefreshTimer = null;
}

function clearDraftFor(tid) {
  if (!tid) return;
  clearTimeout(draftTimer); draftTimer = null; draftPending = null;
  const had = state.drafts.delete(tid);
  if (had) touchThreadRow(tid);
  ensureLocalStore().clearDraft(tid).catch(() => {});
}

/** Put a thread's saved draft back in the composer, unless the user has already
 *  started typing into it while the read was in flight. */
async function restoreDraft(threadId) {
  let text = '';
  try { text = await ensureLocalStore().getDraft(threadId); } catch { return; }
  if (!text) return;
  if (state.activeThreadId !== threadId) return;   // switched away mid-read
  if (dom['input'].value) return;                  // already typing — never clobber
  dom['input'].value = text;
  autosize(); updateSendEnabled();
}

// -- offline reading ---------------------------------------------------------

/** Paint cached rows. DOM ONLY — nothing here enters state.messages.
 *
 *  Same reasoning as the optimistic send bubbles: a row in state.messages needs
 *  a real message id (Delete, Regenerate and the "is this the last message"
 *  check all key off it), and a cached row may since have been deleted on the
 *  server. So the id is stripped, the action row is removed, and the next
 *  renderMessages() clears the box out from under all of it.
 */
function paintCachedMessages(threadId, rows) {
  if (threadId !== state.activeThreadId) return;
  const box = dom['messages'];
  if (!box) return;
  const frag = document.createDocumentFragment();
  let painted = 0;
  for (const m of rows) {
    const node = messageEl(m);
    if (!node) continue;              // NIM dropped a picture-only row
    delete node.dataset.id;           // never addressable as a live message
    node.dataset.cached = '1';
    const acts = node.querySelector('.msg-actions');
    if (acts) acts.remove();
    frag.append(node);
    painted += 1;
  }
  if (!painted) return;
  box.replaceChildren();                 // replaces the shimmer
  box.append(frag);
  cachedPainted.add(threadId);
  scrollToBottom();
}

/** Ask the cache to paint, if the network has not already spoken. Never
 *  awaited by its caller: a slow disk must not hold up the fetch. */
function paintCachedIfUseful(threadId) {
  ensureLocalStore();
  return cachePainter.paintCached(threadId).catch(() => false);
}

// The cached tail is refreshed on a short timer rather than on every frame:
// a thread being read live can take a burst of messages, and the useful thing
// to keep is where the conversation GOT to, not each step on the way.
const CACHE_REFRESH_MS = 1200;
let cacheRefreshTimer = null;

/** Re-cache the active thread's tail after it changes.
 *
 *  Without this the cache only ever holds what a thread looked like when it
 *  was OPENED, so the messages you just read — the ones you would most want to
 *  see again on a dead connection — are exactly the ones missing from it.
 */
function scheduleCacheRefresh(threadId) {
  if (!threadId || threadId !== state.activeThreadId) return;
  clearTimeout(cacheRefreshTimer);
  cacheRefreshTimer = setTimeout(() => {
    cacheRefreshTimer = null;
    const tid = state.activeThreadId;
    if (!tid || tid !== threadId) return;
    const rows = state.messages.filter((m) => m.thread_id === tid);
    ensureLocalStore().cacheMessages(tid, rows.slice(-MESSAGE_CACHE_ROWS)).catch(() => {});
  }, CACHE_REFRESH_MS);
}

/** The network answered for this thread — well or badly — so the cache is now
 *  behind and must never paint for it again.
 *
 *  Goes through ensureLocalStore() rather than touching cachePainter directly:
 *  openThread() is reachable from an app pane before the first startApp()
 *  has built either, and a bare `cachePainter.markFresh(...)` would throw on
 *  exactly the path that has no cache to worry about.
 */
function markThreadFresh(threadId) {
  if (!threadId) return;
  ensureLocalStore();
  cachePainter.markFresh(threadId);
}

// ===================== WS send-ack (guaranteed delivery) =====================
// socket.send() "succeeds" on a half-open TCP connection while frames vanish
// silently until the liveness watchdog fires (65–95s). Every 'send' carries a
// client_msg_id and stays in pendingSends until the server acks it (or its
// persisted broadcast echoes the id back). Pending frames are replayed
// unchanged on reconnect (server dedups by id), and anything undelivered >20s
// on a supposedly-open socket surfaces a Retry chip that restores the text.
const pendingSends = new Map();   // client_msg_id -> {frame, thread_id, text, sentAt}
const PENDING_RETRY_MS = 20000;
const pendingFor = (tid) => [...pendingSends.values()].some((p) => p.thread_id === tid);
let pendingSweepTimer = null;
let restoredComposerText = null;  // text the Retry chip put back — auto-removed on delivery

function newClientMsgId() {
  try { return 'c-' + crypto.randomUUID(); }
  catch { return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }
}

function socketOpen() {
  return !!(socket && socket.ws && socket.ws.readyState === WebSocket.OPEN);
}

// ===================== Optimistic user bubbles =====================
// client_msg_id -> { el, threadId, text, at }. DOM-only on purpose: these rows
// are NOT pushed into state.messages. A row there needs a real message id —
// Delete, Regenerate and the "is this the last message" check all key off it —
// and a placeholder id would either 404 against the API or survive into the
// next full render as a duplicate of the persisted message. The node carries
// data-cmid instead of data-id, so nothing that addresses messages by id can
// ever find it.
const optimisticSends = new Map();

function showOptimisticSend(cmid, threadId, text, metadata = {}) {
  if (!cmid || !threadId) return;
  const box = dom['messages'];
  if (!box) return;
  const node = messageEl({
    id: '', thread_id: threadId, role: 'user', content: text,
    created_at: new Date().toISOString(), metadata,
  });
  // NIM returns null for a picture-only message — it has no row when it is
  // persisted either, so there is nothing to preview.
  if (!node) return;
  delete node.dataset.id;              // never addressable as a message
  node.dataset.cmid = cmid;
  node.classList.add('pending');
  // The action row acts on a message id this row does not have.
  const acts = node.querySelector('.msg-actions');
  if (acts) acts.remove();
  const emptyState = box.querySelector('.empty-state');
  if (emptyState) emptyState.remove();
  const typing = box.querySelector('.typing');
  if (typing) box.insertBefore(node, typing); else box.append(node);
  optimisticSends.set(cmid, { el: node, threadId, text, at: Date.now() });
  if (isNearBottom()) scrollToBottom();
}

function dropOptimistic(cmid) {
  const entry = optimisticSends.get(cmid);
  if (!entry) return false;
  optimisticSends.delete(cmid);
  if (entry.el && entry.el.isConnected) entry.el.remove();
  return true;
}

function clearOptimisticSends() {
  for (const cmid of [...optimisticSends.keys()]) dropOptimistic(cmid);
}

/** Reconcile a persisted 'message' frame against an optimistic bubble.
 *
 *  The server echoes client_msg_id on the frame it broadcasts for the send it
 *  just persisted, so that is the identity used. The content fallback exists
 *  because the persist chokepoint can REWRITE the text on the way through (a
 *  typed `:react:x:` marker is stripped), and because an older server build
 *  may not echo the id at all — in which case the only thing left is "same
 *  thread, same author, same words, just now".
 */
function reconcileOptimistic(frame) {
  const msg = frame && frame.message;
  if (!msg || msg.role !== 'user') return;
  const cmid = frame.client_msg_id || msg.client_msg_id;
  if (cmid && dropOptimistic(cmid)) return;
  if (!optimisticSends.size) return;
  const body = (msg.content || '').trim();
  for (const [key, entry] of optimisticSends) {
    // A node wiped by a full re-render (thread switch, avatar repaint) is not
    // a bubble any more; matching against it would consume the entry and leave
    // the real pending one on screen.
    if (!entry.el || !entry.el.isConnected) { optimisticSends.delete(key); continue; }
    if (entry.threadId !== frame.thread_id) continue;
    const mine = (entry.text || '').trim();
    // startsWith, not equality: the marker strip only ever SHORTENS the text.
    if (!(mine === body || (body && mine.startsWith(body)))) continue;
    // "Recent" is measured against OUR OWN clock — how long this bubble has
    // been waiting — never against msg.created_at. The server stamps that, and
    // this app is reached from tablets over Tailscale whose clocks drift by
    // minutes; comparing the two made the fallback fail exactly when the two
    // machines disagreed, which is a condition the user cannot see and cannot
    // fix. The window is only here to stop a much older pending send matching
    // an unrelated identical message.
    if (Date.now() - entry.at > 120000) continue;
    dropOptimistic(key);
    return;
  }
}

// A bubble whose send has been pending too long is marked, not removed: the
// text stays on screen (it is the only copy the user can see) and the existing
// Retry chip is the affordance. Also prunes entries whose node was wiped by a
// full re-render — a thread switch, for instance.
function sweepOptimistic() {
  const now = Date.now();
  for (const [cmid, entry] of [...optimisticSends]) {
    if (!entry.el || !entry.el.isConnected) { optimisticSends.delete(cmid); continue; }
    const stale = pendingSends.has(cmid) && now - entry.at > PENDING_RETRY_MS;
    entry.el.classList.toggle('failed', stale);
  }
}

function trackPendingSend(frame) {
  const entry = {
    frame, thread_id: frame.thread_id, text: frame.text, sentAt: Date.now(),
  };
  pendingSends.set(frame.client_msg_id, entry);
  // ...and on disk, so a reload does not lose it. Keyed by the SAME
  // client_msg_id the server dedups on, which is what lets the restored frame
  // be replayed unchanged: a duplicate is re-acked, never stored twice.
  ensureLocalStore().queueSend(entry).catch(() => {});
  if (!pendingSweepTimer) pendingSweepTimer = setInterval(updateRetryChip, 5000);
  updateRetryChip();
}

// Clear on ack OR on seeing our id in the persisted-message broadcast. Unknown
// ids (other tabs' sends) are ignored silently. Returns the entry, if any.
function clearPendingSend(clientMsgId) {
  if (!clientMsgId) return null;
  const p = pendingSends.get(clientMsgId);
  if (!p) return null;
  pendingSends.delete(clientMsgId);
  ensureLocalStore().dropSend(clientMsgId).catch(() => {});
  if (!pendingSends.size) {
    clearInterval(pendingSweepTimer); pendingSweepTimer = null;
    // Everything delivered: if the Retry chip restored this text and the user
    // hasn't typed over it, take it back out of the composer.
    if (restoredComposerText !== null && dom['input'].value === restoredComposerText) {
      dom['input'].value = ''; autosize(); updateSendEnabled();
    }
    restoredComposerText = null;
  }
  updateRetryChip();
  return p;
}

// Lock / profile switch: a frame queued for one profile must never be replayed on the
// next profile's socket, and restored text must not linger into the next composer.
//
// IN MEMORY ONLY, on purpose. The persisted outbox is partitioned by tier, so
// the frames this drops are not reachable from the session that replaces this
// one anyway; and on a LOCK they are deleted outright a moment earlier by
// lockToTarget's wipe. Clearing the store here as well would mean a plain sign-in —
// which is not a privacy event — silently threw away a device's queued messages.
function dropAllPendingSends() {
  pendingSends.clear();
  clearOptimisticSends();
  clearInterval(pendingSweepTimer); pendingSweepTimer = null;
  restoredComposerText = null;
  updateRetryChip();
}

function updateRetryChip() {
  sweepOptimistic();
  const chip = dom['retry-chip'];
  if (!chip) return;
  const now = Date.now();
  let stale = false;
  for (const p of pendingSends.values()) {
    if (now - p.sentAt > PENDING_RETRY_MS) { stale = true; break; }
  }
  // Only while the socket CLAIMS to be open — a visibly-down socket already
  // shows the reconnect overlay, and reconnect replays pendings automatically.
  chip.classList.toggle('hidden', !(stale && socketOpen()));
}

// Reconnect replay: identical frames (same client_msg_id) so the server dedups.
function resendPendingSends() {
  for (const p of pendingSends.values()) {
    p.sentAt = Date.now();
    if (socket) socket.send(p.frame);
  }
  updateRetryChip();
}

// Retry chip click: restore the text to the composer (so it cannot be lost)
// and re-send the frames unchanged. If delivery then confirms, the restored
// text is auto-removed (see clearPendingSend).
function retryPendingSends() {
  const now = Date.now();
  const stale = [...pendingSends.values()].filter((p) => now - p.sentAt > PENDING_RETRY_MS);
  if (!stale.length) { updateRetryChip(); return; }
  if (!dom['input'].value.trim()) {
    const text = stale.map((p) => p.text).join('\n\n');
    dom['input'].value = text;
    restoredComposerText = text;
    autosize(); updateSendEnabled();
  }
  for (const p of stale) { p.sentAt = now; if (socket) socket.send(p.frame); }
  updateRetryChip();
}

function handleSendRejected(p, reason) {
  toast((!reason) ? t('toast.not_sent') : t('toast.not_sent_reason', { reason }), true);
  // The message was refused, so its optimistic bubble is a lie. Dropped by id
  // rather than left to the renderMessages() below: that call only happens for
  // the ACTIVE thread, and an entry whose node is gone but whose text is still
  // in the map is exactly what makes a later reconcile match the wrong send.
  if (p && p.frame) dropOptimistic(p.frame.client_msg_id);
  // Undo the optimistic "thinking" flag. No turn started, so nothing else will
  // ever clear it.
  const tid = p && p.thread_id;
  if (tid) {
    delete state.thinking[tid];
    renderSidebar(); renderThreads();
    if (tid === state.activeThreadId) { renderMessages(false); reflectComposerState(); }
  }
  // The composer cleared optimistically — put the text back so nothing is lost.
  if (p && p.text && !dom['input'].value.trim()) {
    dom['input'].value = p.text;
    autosize(); updateSendEnabled();
    dom['input'].focus();
  }
}

// ===================== Attachments =====================
function renderAttachments() {
  const p = dom['attach-preview'];
  p.replaceChildren();
  p.classList.toggle('hidden', state.attachments.length === 0);
  state.attachments.forEach((a, i) => {
    let thumb;
    const previewSrc = a.previewUrl || a.url;
    // The composer was the last surface still building an <img>/<video> in
    // No-Image Mode. Every other one guards (mediaThumbEl, the Characters page,
    // the File Server, reactions) — this one drew a real thumbnail
    // of the picture you had just attached, on a device whose whole claim is
    // that it shows none. A local object URL fetches nothing over the network,
    // but "nothing is downloaded" is only half the promise: NIM says pictures
    // are OMITTED, and one on screen is one on screen. So an image/video chip
    // degrades to exactly what a document chip already is — a file-type glyph
    // plus the filename, which still tells you what is queued to send.
    const asFile = a.kind === 'document' || nimEnabled();
    if (asFile) {
      thumb = el('span', { class: 'chip-doc-icon' }, [fileIcon()]);
    } else if (a.kind === 'video') {
      thumb = el('video', { src: previewSrc, muted: '', loop: '', playsinline: '' });
      thumb.muted = true; thumb.play().catch(() => {});
    } else {
      thumb = el('img', { src: previewSrc, alt: a.name });
    }
    const label = asFile
      ? el('span', { class: 'chip-label', text: a.name.slice(0, 30) })
      : null;
    const children = [thumb];
    if (label) children.push(label);
    // The glyph is aria-hidden (railIcon marks it so), which left this button
    // with no accessible name at all — a screen reader announced "button" and
    // nothing else, and with several files queued there was no way to tell
    // which one it removed. The file name goes in the label for that reason.
    children.push(el('button', {
      class: 'rm',
      'aria-label': t('composer.remove_attachment', { name: a.name || t('composer.attachment') }),
      title: t('composer.remove_attachment', { name: a.name || t('composer.attachment') }),
      onclick: () => { const [rm] = state.attachments.splice(i, 1); if (rm && rm.previewUrl) URL.revokeObjectURL(rm.previewUrl); renderAttachments(); updateSendEnabled(); },
    }, [railIcon(RAIL_ICONS.close)]));
    const chip = el('div', { class: 'chip' + (asFile ? ' doc-chip' : '') }, children);
    p.append(chip);
  });
}
function clearAttachments() {
  state.attachments.forEach((a) => { if (a.previewUrl) URL.revokeObjectURL(a.previewUrl); });
  state.attachments = [];
  renderAttachments();
}

async function handleFiles(files) {
  for (const file of files) {
    const isImage = file.type.startsWith('image/');
    const isVideo = file.type.startsWith('video/');
    // Anything that isn't a renderable image/video is shared as a downloadable
    // file (the "＋" accepts any file type).
    const isDoc = !isImage && !isVideo;
    // Reject oversize files BEFORE uploading (server enforces the same caps).
    const maxMB = isImage ? 25 : isVideo ? 200 : 50;
    if (file.size > maxMB * 1024 * 1024) {
      // {kind} is a separate key so translators can inflect it to fit the
      // carrier sentence rather than having three near-duplicate sentences.
      toast(t('files.too_large', {
        name: file.name,
        limit: maxMB,
        kind: t(isImage ? 'files.kind_images' : isVideo ? 'files.kind_videos' : 'files.kind_files'),
      }), true);
      continue;
    }
    try {
      const r = await api.upload(file);
      state.attachments.push({
        url: r.url,
        // Local object URL for the composer thumbnail, so the preview needs no request. Revoked on clear.
        previewUrl: (isImage || isVideo) ? URL.createObjectURL(file) : null,
        name: file.name || t(isDoc ? 'common.file' : isVideo ? 'common.video' : 'common.image'),
        kind: r.kind || (isDoc ? 'document' : isVideo ? 'video' : 'image'),
        id: r.id,
        mime: r.mime,
        size: r.size,
      });
    } catch (e) { toast(t('files.upload_failed', { error: e.message }), true); }
  }
  renderAttachments();
  updateSendEnabled();
}

// ===================== Lightbox =====================
// The picture viewer is ThemeForge's (UIComponents.viewer; gallery.js hands it DisPatch's
// pictures), one for the chat, the File Server, avatars and Image Studio. main.js decides what
// it shows: a chat picture brings every picture of the open thread (chatGalleryFor), an app
// page (Image Studio) sends its own set through `dispatch:lightbox`, and No-Image Mode never
// gets a gallery at all, so nothing is fetched for a neighbour.
function openLightbox(src, { video = false, downloadUrl = null, downloadName = null,
                             gallery = null, index = 0, info = null, actions = null, onAction = null } = {}) {
  closeMenu();
  const useGallery = Array.isArray(gallery) && gallery.length > 0 && !nimEnabled();
  const items = useGallery ? gallery : [{ src, video, downloadUrl, downloadName, info: info || {} }];
  openGallery({ items, index: useGallery ? index : 0, actions: actions || [], onAction },
    { t, isVideoUrl, hidden: nimEnabled(), onHidden: () => toast(t('lightbox.nim_blocked')) });
}

// Full-resolution avatar viewer (click any bot avatar).
// ===================== Thumbnails and their full-resolution originals =====
//
// CORE PRINCIPLE: every thumbnail in this app is a VIEW of a larger image, and
// clicking it opens THAT image at full resolution. Not today's version of it,
// not a similar one — the same picture.
//
// It is enforced by convention rather than by remembering: a thumbnail carries
// `data-full="<url>"`, and ONE delegated listener below opens the lightbox. No
// call site wires its own handler, so a new thumbnail cannot be added with the
// click quietly missing — which is exactly how thread avatars shipped
// unclickable, and how a restored avatar came to show a DIFFERENT image at full
// size (the restore wrote the face crop and left the previous avatar's
// full-resolution file in place).
//
// A thumbnail with no larger version simply omits the attribute and is inert.
// frontend/tests/thumbnails.test.js asserts every producer here sets it.

function setFullRes(node, url) {
  if (node && url) node.dataset.full = url;
  return node;
}

/** One listener for every thumbnail, present and future.
 *
 * CAPTURE phase, and that is load-bearing: a document-level bubble listener is
 * the LAST stop on the propagation path, so its stopPropagation() cancelled
 * nothing — a thread row's own click handler had already fired and the app
 * both opened the conversation AND showed the picture. Capturing runs this
 * before any bubble handler on the row (or on the image itself), so a click on
 * a thumbnail means "show me the picture" and nothing else.
 */
function installThumbnailLightbox() {
  document.addEventListener('click', (e) => {
    const thumb = e.target.closest?.('[data-full]');
    if (!thumb) return;
    // Belt to the braces above: if a thumbnail ever ends up inside a control
    // whose own job is to navigate, the control wins. A picture that is a
    // button is a button.
    if (thumb.closest('.bot-btn')) return;
    // A File Server thumbnail opens itself: it knows the file's real name for Download.
    if (thumb.closest('.fs-thumb')) return;
    e.preventDefault();
    e.stopPropagation();
    const url = thumb.dataset.full;
    if (!url) return;
    const chat = chatGalleryFor(thumb);
    openLightbox(url, chat ? { video: false, ...chat } : { video: isVideoUrl(url) });
  }, true);
}

/** The pictures of the open thread, in message order (oldest -> newest), for a
 *  chat image that was clicked; null for anything else (avatars, reaction
 *  shelves, No-Image Mode). Only URLs are collected. The viewer loads the original
 *  of the picture on screen only; a neighbour shows `thumb`, the copy this list has
 *  already loaded (none when it has not), and its original is fetched when the
 *  person moves to it or starts a swipe toward it. */
function chatGalleryFor(thumb) {
  if (nimEnabled() || thumb.tagName !== 'IMG') return null;
  const root = thumb.closest('#messages');
  if (!root) return null;
  const nodes = [...root.querySelectorAll('.msg-media img[data-full], .bubble img[data-full]')]
    .filter((n) => n.dataset.full && !isVideoUrl(n.dataset.full));
  const index = nodes.indexOf(thumb);
  if (index < 0) return null;
  return {
    gallery: nodes.map((n) => ({ src: n.dataset.full, thumb: listCopy(n), video: false, downloadUrl: n.dataset.full, downloadName: null,
      caption: chatImageCaption(n), info: chatImageInfo(n) })),
    index,
  };
}

/** The URL a list picture has already loaded (so a preview of it costs nothing), or ''. */
function listCopy(img) {
  return img && img.complete && img.naturalWidth > 0 ? (img.getAttribute('src') || '') : '';
}

/** A chat picture's own caption (its alt text, from `[[media:…|caption]]` or Markdown), never
 *  the generic "Full-size image" fallback. */
function chatImageCaption(node) {
  const alt = String(node.getAttribute('alt') || '').trim();
  return alt && alt !== t('msg.fullsize_alt') && alt !== t('common.image') ? alt : '';
}

/** What the details panel can say about a chat picture: when, which bot, and for a generated
 *  one its prompt, workflow and seed (the image-job metadata on the message). */
function chatImageInfo(node) {
  const id = node.closest('.msg')?.dataset.id;
  const msg = id ? state.messages.find((m) => m.id === id) : null;
  if (!msg) return {};
  const meta = msg.metadata || {};
  const bot = botById(state.threadBot[msg.thread_id]) || botById(state.activeThread?.bot_id);
  const info = { source: t(msg.role === 'user' ? 'lightbox.src_you' : 'lightbox.src_chat') };
  if (bot && msg.role !== 'user') info.bot = bot.name;
  if (msg.created_at) {
    const d = new Date(msg.created_at);
    if (!Number.isNaN(d.getTime())) info.created = d.toLocaleString();
  }
  const made = generatedInfo(meta);
  if (made) {
    Object.assign(info, made);
    if (info.optimizer) { info.model = [info.model, t('lightbox.optimizer_on')].filter(Boolean).join(' · '); delete info.optimizer; }
    if (meta.kind === 'image_job') info.source = t('lightbox.src_generated');
  }
  return info;
}

/** An app page's picture set (Image Studio), already validated by
 *  normalizeGalleryRequest. The same viewer as the chat's. */
function openAppGallery(req, reply) {
  if (nimEnabled()) { toast(t('lightbox.nim_blocked')); return; }
  const g = normalizeGalleryRequest(req);
  if (!g) return;
  openLightbox(g.items[g.index].src, {
    video: false,
    gallery: g.items.map((it) => ({ ...it, video: false })),
    index: g.index,
    // The page's own actions (Studio: reference, send, avatar, delete from here): the viewer
    // closes and hands the chosen action and the picture's id back to that page, which runs
    // its own code and its own server checks. Only ids cross; nothing new is allowed.
    actions: typeof reply === 'function' ? g.actions : [],
    onAction: (action, item) => { if (typeof reply === 'function' && item && item.id) reply({ type: 'dispatch:lightbox-action', action, id: item.id }); },
  });
}

// ===================== Actions =====================
async function selectBot(id) {
  if (!id) return;
  // Every tool — the four builtins and anything in tools.yaml — opens
  // through tools.js, which routes builtins back to their own openers.
  if (isToolId(id)) { openTool(id); return; }
  // Leaving a tool pane for a real bot tears a built-in pane down; a tool
  // WINDOW stays where it is beside the chat (float / dock) and goes to the
  // tray when it covers the chat (full) - never closed, never reloaded.
  closeToolPanes(toolCoversChat() ? undefined : 'tool');
  // Chosen by keyboard on the home screen: that button is about to go, so its place is handed on below.
  const byKeyboard = !!document.activeElement?.matches?.('.home-bot:focus-visible');
  state.selectedBotId = id;
  homeLoading = id;
  state.threadsView = 'chats';
  paintArchivedButton();
  renderSidebar();
  updateThreadListHeader();
  aimThreadPager(id, 'chats');
  try {
    const rows = await threadPager.loadFirst([]);
    if (state.selectedBotId !== id || rows === null) return;   // user switched while loading
    state.threads = rows;
    absorbThreadRows(rows);
    sortThreads();
  } catch (e) {
    if (state.selectedBotId !== id) return;   // stale failure — don't clobber
    state.threads = []; toast(e.message, true);
  } finally {
    if (homeLoading === id) homeLoading = null;
  }
  if (state.selectedBotId !== id) return;
  renderThreads();
  renderSidebar();
  if (!isMobile() && state.threads.length) openThread(state.threads[0].id);
  else { clearChatView(); if (isMobile()) navigate('threads'); }
  if (byKeyboard && document.activeElement === document.body) {
    (document.querySelector('.home-new') || dom['input'])?.focus({ preventScroll: true });
  }
}

// `background: true` refreshes a thread in place (reconnect re-sync) without
// stealing the view, focus, or the user's scroll position.
let suppressScrollSave = false;
// Released on a later frame so the programmatic scrolls this function performs
// aren't recorded as the user's position. Must run on EVERY exit path: the flag
// used to be cleared only on the happy path, so a thread switch that landed on
// one of the "switched away while loading" early returns stuck it TRUE for the
// rest of the session — scroll positions silently stopped being saved and every
// thread reopened at the bottom.
function releaseScrollSave() {
  requestAnimationFrame(() => setTimeout(() => { suppressScrollSave = false; }, 0));
}
async function openThread(id, { background = false, botId = null } = {}) {
  const switching = state.activeThreadId !== id;
  // Where the unread part begins (the server's oldest unread reply), read before
  // markThreadRead below clears it: the thread opens on that line, not past it.
  const unreadSince = switching && !background ? (state.unread[id] || state.attention[id] || null) : null;
  // Whatever is half-typed belongs to the thread being LEFT. Flush it before
  // the active id moves, or the debounce timer files it under the new one.
  if (switching && !background) flushDraft();
  if (!background && !lockBusy) chatCharacter.lift();   // a chat the person opened: the lock is behind them
  suppressScrollSave = true;
  // The jump-to-new counter is per-view: a real switch starts it fresh so it
  // never carries thread A's count into thread B (which restores above-bottom).
  if (switching && !background) resetUnseen();
  // Save the outgoing thread's scroll position before switching — but only if it
  // was scrolled UP. At/near the bottom we clear instead (mirroring the scroll
  // handler), so reopening sticks to the latest messages rather than restoring a
  // stale offset. Without this, a thread you last viewed at the bottom would
  // reopen part-way up (the reported "doesn't open at the bottom" bug).
  if (state.activeThreadId) {
    if (isNearBottom()) delete state.scrollPositions[state.activeThreadId];
    else state.scrollPositions[state.activeThreadId] = dom['messages'].scrollTop;
  }
  const t = state.threads.find((x) => x.id === id);
  state.activeThreadId = id;
  notifyActiveThread(id);   // split view: an app in the pane hears which chat is beside it
  state.activeThread = t || state.activeThread;
  // From an app pane (or any other path that hands a thread_id without first
  // calling selectBot()): state.threads only holds the previously-selected
  // bot's threads, so `t` is undefined and state.activeThread would stay
  // null — the header would name nothing and no app thread hook would mount.
  // Callers that know the owner pass `botId`, so stub the minimum, then fill
  // in the real row (title, avatar_snapshot) from GET /api/threads/<id>
  // without blocking the first paint. Threads reached through selectBot()
  // always find `t` and never take this branch. (`t` shadows the i18n t()
  // here, hence the empty title rather than a translated placeholder.)
  if (!t && botId) {
    state.activeThread = { id, bot_id: botId, title: '' };
    api.thread(id).then((row) => {
      if (state.activeThreadId !== id || !row || row.id !== id) return;
      state.activeThread = { ...state.activeThread, ...row };
      renderChatHeader();
    }).catch(() => {});
  }
  // One-directional reconcile from the LOCAL cache: only ever SET the flag.
  // Clearing here could race a just-sent message (the cached status lags the
  // server); clears come from thinking/stopped events and server-fetched
  // reconciliation in selectBot()/resync().
  if (t && t.status === 'thinking') state.thinking[id] = true;
  if (!background) rememberCharacter((t && t.bot_id) || botId || state.selectedBotId);
  if (switching && !background) {
    clearAttachments();
    clearReplyTarget();
    clearQuickAction();
    // The composer belongs to a thread now. Empty it and put this thread's own
    // draft back (asynchronously — a slow disk must not delay the first paint,
    // and restoreDraft re-checks that we are still here and still empty).
    dom['input'].value = '';
    autosize(); updateSendEnabled();
    void restoreDraft(id);
  }
  renderThreads();
  renderChatHeader();
  // Paint shimmer placeholders while the history request is in flight (only on a
  // real switch — a background re-sync must not blow away the current view).
  if (switching && !background) {
    renderSkeleton();
    // ...and, if we have read this thread before, put the cached tail up in
    // place of the shimmer. Not awaited: the fetch below is the real answer and
    // must not wait on a disk read. The painter refuses to paint once that
    // fetch has resolved, including when it resolves mid-read.
    void paintCachedIfUseful(id);
  }

  const box = dom['messages'];
  const wasNearBottom = isNearBottom();
  const savedTop = box.scrollTop;

  let keptCachedView = false;
  const profileAtFetch = profileKey();
  let streams = null;
  const since = (sinceFetch = {});
  try {
    const r = await api.messages(id);
    streams = r.streams;
    if (state.activeThreadId !== id) { releaseScrollSave(); return; }   // switched away
    // A lock or a profile switch during the fetch: these rows belong to the previous
    // profile and must not be painted or cached for the next one.
    if (profileKey() !== profileAtFetch) { releaseScrollSave(); return; }
    // The network has spoken: from here the cache is behind by definition and
    // must never paint for this thread again.
    markThreadFresh(id);
    const fetched = r.messages || [];
    // Merge, don't replace: keep any live WS messages that landed while the
    // fetch was in flight (they may post-date the HTTP snapshot).
    const ids = new Set(fetched.map((m) => m.id));
    const extras = state.messages.filter((m) => m.thread_id === id && !ids.has(m.id));
    state.messages = fetched.concat(extras)
      .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
    state.hasMoreOlder = !!r.has_more;
    // Keep the tail for the next cold open. These are the rows THE SERVER SENT
    // TO THIS PROFILE.
    ensureLocalStore().cacheMessages(id, fetched.slice(-MESSAGE_CACHE_ROWS)).catch(() => {});
  } catch (e) {
    if (state.activeThreadId !== id) { releaseScrollSave(); return; }
    toast(e.message, true);
    // The thread's state is emptied either way: leaving the PREVIOUS thread's
    // messages in state.messages while showing this one is how a cached row
    // and a live row end up disagreeing about which conversation you are in.
    state.messages = []; state.hasMoreOlder = false;
    // A failed fetch is NOT fresh data — it is NO data, which is the one
    // moment the cache is allowed to be the answer rather than a preview. So
    // markThreadFresh is deliberately NOT called here: the door stays open for
    // the cache now, and for the first live frame or a later retry to close it
    // properly. Awaited, unlike the optimistic paint above, because nothing is
    // waiting on us any more and an offline open should land on a readable
    // thread rather than an empty state.
    if (cachedPainted.has(id) || await paintCachedIfUseful(id)) keptCachedView = true;
  }
  // Bug 1: Don't scroll to bottom if we have a saved position for the target
  // thread — restore that instead.
  const hasSavedPos = state.scrollPositions[id] !== undefined;
  if (!keptCachedView) {
    // A refresh under someone reading far back in a long thread keeps their place instead of
    // repainting the newest window.
    if (background && !wasNearBottom && messageWindow().isWindowed()) messageWindow().repaintKeeping();
    else renderMessages((!background || wasNearBottom) && !hasSavedPos);
  }
  resumeStreams(streams, since);
  if (sinceFetch === since) sinceFetch = null;
  restoreStreams();
  if (background && !wasNearBottom) box.scrollTop = savedTop;
  // Let the swap-induced scroll events (clamp + restore/stick) flush before
  // re-enabling position saving.
  releaseScrollSave();
  if (unreadSince && !keptCachedView) placeUnreadDivider(unreadSince);
  renderChatHeader();        // refresh model pill now that messages are loaded
  reflectComposerState();
  markThreadRead(id);        // opening a thread clears its unread indicator
  if (!background) {
    if (isMobile()) navigate('chat');
    setTimeout(() => dom['input'].focus(), 50);
  }
}

// Whether the end of the chat was in view at the last scroll (kept there on a resize).
let msgAtEnd = true;

// "New messages": a line above the first unread reply, and the thread opens on it
// when the unread part is taller than the view (else the bottom already shows it).
function placeUnreadDivider(since) {
  const box = dom['messages'];
  const first = state.messages.find((m) => m.role !== 'user' && (m.created_at || '') >= since);
  const row = first && box.querySelector(`.msg[data-id="${CSS.escape(first.id)}"]`);
  if (!row) return;
  box.querySelector('.unread-sep')?.remove();
  const sep = el('div', { class: 'unread-sep', role: 'separator', text: t('msg.unread_divider') });
  // Above the day's line when the unread part starts a day (the pager pairs a row with the
  // separator right before it), and the first unread reply shows who wrote it.
  const day = row.previousElementSibling;
  (day && day.classList.contains('date-sep') ? day : row).before(sep);
  row.classList.remove('grouped');
  const top = () => sep.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 8;
  if (box.scrollHeight - top() > box.clientHeight) { msgAtEnd = false; settleScroll(top); }
}

// "Load earlier": the previous page of the open thread (keyset on the oldest message we hold),
// from the button at the top of the list or when the reader scrolls up to it. The row the reader
// was looking at stays where it was.
async function loadOlderMessages() {
  const id = state.activeThreadId;
  if (!id || state.loadingOlder || !state.hasMoreOlder || !state.messages.length) return;
  const win = messageWindow();
  if (win.gap('top')) return;          // older rows are already loaded, just not painted: scrolling brings them
  state.loadingOlder = true;
  win._syncLoadEarlier();              // the button reads "Loading…"
  const anchor = win._anchorNode();
  const anchorId = anchor ? anchor.dataset.id : null;
  try {
    const r = await api.messages(id, state.messages[0].id, MESSAGE_PAGE);
    if (state.activeThreadId !== id) return;
    const older = r.messages || [];
    state.hasMoreOlder = !!r.has_more;
    if (older.length) {
      const ids = new Set(state.messages.map((m) => m.id));
      state.messages = older.filter((m) => !ids.has(m.id)).concat(state.messages);
      // Drop any saved scroll offset first: with it set, renderMessages(false) would re-pin the
      // viewport near the top every frame and re-trigger this in a runaway cascade.
      delete state.scrollPositions[id];
      win.repaintKeeping(anchorId);
    }
  } catch (e) { toast(e.message, true); }
  finally {
    state.loadingOlder = false;
    if (state.activeThreadId === id) win._syncLoadEarlier();
  }
}

// Re-sync everything after a dropped+restored WebSocket connection.
async function resync() {
  const botId = state.selectedBotId;
  if (!botId) return;
  try {
    // Page one again; pages already scrolled in are kept where older (no duplicate rows).
    threadPager.fetchPage = (cursor) => api.threads(botId, { cursor, archived: state.threadsView === 'archived' });
    const rows = await threadPager.loadFirst(state.threads);
    if (state.selectedBotId !== botId || rows === null) return;   // selection changed mid-resync
    state.threads = rows;
    absorbThreadRows(rows);
    sortThreads();
  } catch { return; /* will retry on next reconnect */ }
  if (state.selectedBotId !== botId) return;
  renderThreads();
  renderSidebar();
  if (state.activeThreadId && state.threads.find((t) => t.id === state.activeThreadId)) {
    await openThread(state.activeThreadId, { background: true });
  } else {
    reflectComposerState();
  }
}

async function newChat() {
  if (!state.selectedBotId) return;
  try {
    const t = await api.createThread(state.selectedBotId);
    upsertThread(t);
    renderThreads();
    await openThread(t.id);
  } catch (e) { toast(e.message, true); }
}

/** The phone "New chat" tab: a new thread with the character on screen (the open
 *  thread's, else the selected one), else the one this device used last, else the
 *  most recent among the rail's characters, else the character picker (the Bots
 *  screen). The server's roster decides what is usable, not this device's rail.
 *  An empty newest thread is reused. openThread() shows the chat view and
 *  focuses the composer. */
let newChatTabBusy = false;
async function newChatFromTab() {
  if (newChatTabBusy || !newChatAllowed(state.auth && state.auth.permissions)) return;
  newChatTabBusy = true;
  try {
    const usableIds = state.bots.filter((b) => !isToolId(b.id)).map((b) => b.id);
    const currentId = currentCharacter({
      view: dom.app.dataset.view,
      activeBotId: state.activeThreadId && state.activeThread && state.activeThread.bot_id,
      selectedId: state.selectedBotId,
    });
    const lastId = readLastCharacter();
    const base = { currentId, usableIds, lastId };
    let pick = pickNewChatTarget(base);
    if (pick.via === 'picker' || pick.via === 'offline') {
      // Nothing to go on yet: ask each character on this device's rail for its
      // threads (the list is per character) and take the newest updated_at.
      const recentIds = visibleBots().map((b) => b.id).filter((id) => usableIds.includes(id));
      const snap = [state.selectedBotId, state.activeThreadId];
      const lists = {};
      let failed = 0;
      await Promise.all(recentIds.map(async (id) => {
        try { lists[id] = (await api.threads(id)).threads || []; } catch { failed++; }
      }));
      if (state.selectedBotId !== snap[0] || state.activeThreadId !== snap[1]) return;   // the user moved on
      pick = pickNewChatTarget({ ...base, recentIds, latest: latestByBot(lists), attempted: recentIds.length, failed });
    }
    if (pick.via === 'offline') { toast(t('toast.offline'), true); return; }
    if (!pick.botId) { navigate('bots'); return; }
    if (pick.botId !== state.selectedBotId) await selectBot(pick.botId);
    if (state.selectedBotId !== pick.botId) return;     // the user moved on meanwhile
    // selectBot() just loaded this character's list (or it was already current).
    const empty = reusableEmptyThread(state.threads.filter((th) => th.bot_id === pick.botId));
    if (empty) await openThread(empty.id);
    else await newChat();
  } finally { newChatTabBusy = false; }
}
/** Hide the tab when this profile may not start chats (the server decides; this
 *  only avoids offering a button that could only 403). */
function syncNewChatTab() {
  const b = document.getElementById('tab-new-chat');
  if (b) b.classList.toggle('hidden', !newChatAllowed(state.auth && state.auth.permissions));
}

// ===================== Thread menu (rename / archive / delete) =====================
/** The chat header's ⋯ menu, for the profile and the chat on screen. */
function threadMenuItems() {
  const act = (name, label, icon, extra = {}) => ({
    label, icon, data: { act: name }, run: () => threadAction(name), ...extra,
  });
  // Phone: the header's tools launcher lives here (app.css hides it in the header).
  const toolsBtn = document.getElementById('ch-tools-btn');
  const pinned = !!(state.activeThread && state.activeThread.is_pinned);
  return [
    isMobile() && toolsBtn && !toolsBtn.hidden && act('tools', t('nav.tools_more'), 'wrench'),
    // "Model & thinking" reads the bot's model list, which only a character manager may.
    sessionCan('manage_characters') && act('model', t('chat.model_chip'), ICON_MAP.chip, {
      // The picker this opens closes on any document click, this one included, unless it stops here.
      run: (e) => { e.stopPropagation(); threadAction('model'); },
    }),
    tasksUi.access.dispatch && act('assign', t('tasks.menu_assign'), ICON_MAP.forward),
    act('pin', t(pinned ? 'chat.unpin' : 'chat.pin'), ICON_MAP.pin),
    act('rename', t('chat.rename'), ICON_MAP.rename),
    // With a talking character the header picture is its switch, so the picture opens from here.
    ...(chatCharacter.menu() ? [
      dom['ch-avatar'].dataset.full && act('picture', t('chat.show_picture'), 'image'),
      act('character', t(switchHidden() ? 'chat.character_show' : 'chat.character_hide'), switchHidden() ? 'eye' : 'eye-off'),
    ] : []),
    // Host maintenance (re-pull a transcript from the agent runtime) is an Admin surface.
    canAdmin() && act('sync', t('chat.sync'), 'download'),
    canAdmin() && act('transcript', t('chat.transcript'), ICON_MAP.history),
    threadCopyItem(),
    act('archive', t('chat.archive'), ICON_MAP.archive),
    act('delete', t('chat.delete_thread'), ICON_MAP.trash, { danger: true }),
  ].filter(Boolean);
}
/** "Make my own copy" (my-bots.js): offered for a household bot this profile may copy, never for an
 *  agent bot, a personal bot or a profile without create_characters (copyMenuItem returns null). */
function threadCopyItem() {
  const bot = state.activeThread && botById(state.activeThread.bot_id);
  if (!bot) return null;
  return copyMenuItem(bot, { state, toast }, {
    mine: state.bots.filter(isMineBot),
    onDone: async () => { try { const r = await api.bots(); state.bots = r.bots || []; renderSidebar(); } catch { /* the roster frame follows */ } },
  });
}
async function threadAction(act) {
  const id = state.activeThreadId;
  if (!id) return;
  try {
    if (act === 'tools') {
      // After this click has finished: the tools sheet closes on an outside click.
      setTimeout(() => document.getElementById('ch-tools-btn')?.click(), 0);
    } else if (act === 'model') {
      openModelPicker();
    } else if (act === 'picture') {
      openLightbox(dom['ch-avatar'].dataset.full, { video: false });
    } else if (act === 'character') {
      chatCharacter.toggle();
    } else if (act === 'assign') {
      await tasksUi.openAssign({ threadId: id });
    } else if (act === 'pin') {
      const pinned = !(state.activeThread && state.activeThread.is_pinned);
      await api.pin(id, pinned);
      // Optimistic update — WS thread_update will confirm
      if (state.activeThread) state.activeThread.is_pinned = pinned;
      const th = state.threads.find((x) => x.id === id);
      if (th) th.is_pinned = pinned;
      sortThreads();
      renderThreads();
    } else if (act === 'rename') {
      const cur = state.activeThread ? threadTitle(state.activeThread) : '';
      const title = await uiPrompt(t('chat.rename_title'), cur);
      if (title && title.trim()) { await api.rename(id, title.trim()); }
    } else if (act === 'sync') {
      await syncThreadFromOpenClaw(id);
    } else if (act === 'transcript') {
      await openThreadTranscript(id);
    } else if (act === 'archive') {
      // Archiving hides the chat from the list (it isn't deleted). There's no
      // in-app "archived" view yet, so confirm + acknowledge rather than let it
      // silently vanish like a delete.
      if (await uiConfirm(t('chat.archive_confirm'), { okText: t('chat.archive') })) {
        await api.archive(id);
        toast(t('chat.archived'));
      }
    } else if (act === 'delete') {
      if (await uiConfirm(t('chat.delete_confirm'), { danger: true, okText: t('common.delete') })) await api.remove(id);
    }
  } catch (e) { toast(e.message, true); }
}

// ===================== Model / thinking chip (Feature 7) =====================
// A thread's per-bot model+thinking override, plus a context-used meter, both
// read from data the app already has (state.activeThread.prefs arrives on
// every thread_update; the meter comes off the latest assistant message's
// metadata — see modelchip.js's latestContextBudget). Opening the picker is
// the only time this fetches anything, and that fetch (the allowed model
// list) is answered from the SERVER's own short cache, not re-issued here.

function toggleModelPicker(show) {
  const menu = dom['model-picker'];
  if (!menu) return;
  const wasOpen = !menu.hidden;
  menu.hidden = show === undefined ? !menu.hidden : !show;
  const btn = dom['ch-modelchip'];
  if (btn) btn.setAttribute('aria-expanded', String(!menu.hidden));
  if (!menu.hidden) {
    // A dialog that opens without taking focus is invisible to a keyboard.
    const first = menu.querySelector('select, button, input');
    if (first) first.focus({ preventScroll: true });
  } else if (wasOpen && menu.contains(document.activeElement)) {
    // Hand focus back to whichever control opened it (the chip when it is
    // showing, else the thread ⋯ button).
    const back = (btn && !btn.hidden) ? btn : dom['thread-menu-btn'];
    if (back) back.focus({ preventScroll: true });
  }
}

// Rebuilds the chip label + warning state from state alone — no request.
// Called from renderChatHeader() (thread open, thread_update) and from the
// WS 'error'/'thinking' handlers that flip state.modelChipWarn.
function renderModelChip() {
  const btn = dom['ch-modelchip'];
  if (!btn) return;
  const th = state.activeThread;
  const bot = th && (botById(th.bot_id) || botById(state.selectedBotId));
  if (!th || !bot) {
    btn.hidden = true;
    toggleModelPicker(false);
    return;
  }
  const prefs = th.prefs || {};
  const meter = meterText(latestContextBudget(state.messages));
  const parts = [prefs.model, prefs.thinking, meter].filter(Boolean);
  dom['ch-modelchip-label'].textContent = parts.join(' · ');
  const warn = state.modelChipWarn[th.id];
  // The chip only takes header room when it has something to SAY — an
  // override, a context reading or a refusal. Otherwise the picker is one
  // tap away in the ⋯ thread menu ("Model & thinking"), and a bare icon in
  // the header was just one more thing squeezing the bot's name.
  btn.hidden = !(parts.length || warn);
  btn.classList.toggle('warning', !!warn);
  btn.title = warn || t('chat.model_chip');
}

// Fills the two <select>s from the bot's allowed-model list + the thread's
// current prefs, and the warning box from any standing refusal. Runs every
// open — the model list is server-cached briefly (see main.py's
// _BOT_MODELS_CACHE), so this is cheap on the common "open it again" path.
async function openModelPicker() {
  const th = state.activeThread;
  const bot = th && (botById(th.bot_id) || botById(state.selectedBotId));
  if (!th || !bot) return;
  if (!sessionCan('manage_characters')) return;   // an Admin's setting
  toggleModelPicker(true);

  const prefs = th.prefs || {};
  const modelSel = dom['mp-model'];
  const thinkingSel = dom['mp-thinking'];
  modelSel.disabled = true;
  modelSel.replaceChildren(el('option', { value: '', text: t('common.loading') }));

  // An API bot (Connect an AI) or an advisor has no reasoning-effort concept — the OpenClaw
  // gateway is what "thinking" means, and a direct-provider bot never talks
  // to it. Hiding the row rather than disabling it: an option nothing will
  // ever read is worse than one that is not offered.
  const isApiBot = !!bot.api_provider || !!bot.advisor;
  dom['mp-thinking-row'].hidden = isApiBot;

  thinkingSel.replaceChildren(
    el('option', { value: '', text: t('chat.thinking_default') }),
    ...THINKING_LEVELS.map((lvl) => el('option', { value: lvl, text: t(`chat.thinking_${lvl}`) })));
  thinkingSel.value = prefs.thinking || '';

  const warn = state.modelChipWarn[th.id];
  dom['mp-warning'].hidden = !warn;
  dom['mp-warning'].textContent = warn || '';

  const meter = meterText(latestContextBudget(state.messages));
  dom['mp-context'].hidden = !meter;
  dom['mp-context'].textContent = meter ? t('chat.model_picker_context', { used: meter }) : '';

  try {
    const { models } = await api.botModels(bot.id);
    // The thread may have navigated away (or the picker closed) while this
    // was in flight — a stale response must not repaint a picker for the
    // WRONG thread, or fill in a model that got applied to nobody sees.
    if (state.activeThreadId !== th.id || dom['model-picker'].hidden) return;
    const options = normalizeModelOptions(models);
    modelSel.replaceChildren(
      el('option', { value: '', text: t('chat.model_picker_bot_default') }),
      ...options.map((m) => el('option', { value: m.id, text: m.label })));
    // The saved model might not be in the (possibly since-narrowed) allowed
    // list — offer it anyway rather than silently dropping the operator's
    // choice back to blank, which would look like Apply had cleared it.
    if (prefs.model && !options.some((m) => m.id === prefs.model)) {
      modelSel.append(el('option', { value: prefs.model, text: prefs.model }));
    }
    modelSel.value = prefs.model || '';
  } catch (e) {
    if (state.activeThreadId !== th.id || dom['model-picker'].hidden) return;
    modelSel.replaceChildren(el('option', { value: prefs.model || '', text: prefs.model || t('chat.model_picker_bot_default') }));
    toast(e.message, true);
  } finally {
    if (state.activeThreadId === th.id) modelSel.disabled = false;
  }
}

async function applyModelPicker() {
  const th = state.activeThread;
  if (!th) return;
  const patch = prefsPatchFrom(dom['mp-model'].value, dom['mp-thinking'].value);
  try {
    await api.setThreadPrefs(th.id, patch);
    // Optimistic — the WS thread_update confirms and repaints the chip for
    // real, but the picker should not sit on stale values until it arrives.
    state.activeThread.prefs = { ...(state.activeThread.prefs || {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete state.activeThread.prefs[k];
      else state.activeThread.prefs[k] = v;
    }
    // Applying is how a refusal gets "corrected" — clear the warning now
    // rather than waiting for the next turn to prove the new choice works,
    // so the chip does not keep showing a sentence about the OLD choice.
    delete state.modelChipWarn[th.id];
    renderModelChip();
    toggleModelPicker(false);
  } catch (e) { toast(e.message, true); }
}

function wireModelChip() {
  dom['ch-modelchip'].addEventListener('click', (e) => {
    e.stopPropagation();
    if (dom['model-picker'].hidden) openModelPicker(); else toggleModelPicker(false);
  });
  // Clicks inside the panel (the <select>s especially) must not bubble to the
  // document-level "close any open menu" listener below — that listener is
  // what makes clicking elsewhere close it, and without this guard the SAME
  // click that opens a native <select> dropdown would also hide the panel
  // it belongs to.
  dom['model-picker'].addEventListener('click', (e) => e.stopPropagation());
  dom['mp-apply'].addEventListener('click', () => { applyModelPicker(); });
  dom['mp-reset'].addEventListener('click', () => {
    dom['mp-model'].value = '';
    dom['mp-thinking'].value = '';
    applyModelPicker();
  });
  document.addEventListener('click', () => toggleModelPicker(false));
}

// ===================== Settings: device rows =====================
// Appearance, Account and System. The panes are static markup of titled groups (index.html,
// #dev-group-*); this mounts the rows other modules build into those groups.
// Everything here is a device preference: it applies instantly and stays
// outside the Save/dirty flow. Rebuilt on every Device-tab open (and on a
// language switch) so each row reflects the CURRENT profile — NIM's ratchet,
// the Admin-only rows — never the one it was first built in.
//
// (The function keeps its old name, mountLanguagePicker: three call sites and a locale hook know it.)
// The rows Settings builds in JS for this device, by section (3.2): `section`
// 'appearance' | 'account' | 'system', or null for all of them (a language switch).
function mountLanguagePicker(section = null) {
  const row = dom['bm-lang-row'];
  if (!row) return;
  const want = (s) => !section || section === s;
  const body = (id) => document.getElementById(id);
  const picturesBody = body('dev-body-pictures');
  const barBody = body('dev-body-bar');
  const filesBody = body('dev-body-files');
  const aboutBody = body('dev-body-about');

  if (want('appearance')) {
    // Language: the <select> is built by i18n.js rather than declared in markup,
    // so the option list can never drift from the locales that actually ship. It
    // is rebuilt on every open because it reflects the active language at
    // construction time. It goes AFTER the text: every row reads name-then-control.
    row.querySelector('.lang-select')?.remove();
    row.append(languageSelect({ id: 'bm-lang' }));
  }

  if (want('appearance')) {
    document.getElementById('chat-character-row')?.remove();
    const cRow = setRow({ id: 'bm-chat-character', label: t('settings.chat_character'), hint: t('settings.chat_character_desc'),
      control: setToggle({ label: t('settings.chat_character'), checked: settingOn(), onChange: (on) => { setSetting(on); chatCharacter.sync(); } }) });
    cRow.id = 'chat-character-row';
    cRow.dataset.anchor = 'chat-character';
    document.getElementById('bm-avatar-style-row')?.after(cRow);
    document.getElementById('thinking-row')?.remove();
    const sel = el('select', { class: 'ui-select', id: 'bm-thinking' }, [['closed', t('settings.thinking_closed')],
      ['open', t('settings.thinking_open')], ['hidden', t('settings.thinking_hidden')]].map(([value, text]) => el('option', { value, text })));
    sel.value = thinkingPref();
    sel.addEventListener('change', () => { setThinkingPref(sel.value); if (state.activeThreadId) renderMessages(false); });
    const tRow = setRow({ label: t('settings.thinking'), hint: t('settings.thinking_desc'), control: sel });
    tRow.id = 'thinking-row';
    tRow.dataset.anchor = 'thinking';
    cRow.before(tRow);
  }

  if (want('account')) {
    // 4.4: "Keep this device unlocked" heads This device (rebuilt on each open: it follows
    // the CURRENT session).
    document.querySelector('.keep-unlocked-wrap')?.remove();
    const ku = keepUnlockedRow();
    const devBody = dom['dev-body-device'];
    if (ku && devBody) devBody.prepend(ku);
    // Pictures & privacy. No-Image Mode first — it is the one a parent reaches
    // for — then Privacy mode. nimRow is rebuilt on each open so the ratchet's
    // disabled state reflects the CURRENT session: a device that has since
    // locked must not still offer an operable switch.
    document.getElementById('privacy-row')?.remove();
    document.getElementById('nim-row')?.remove();
    const nr = nimRow(t, { locked: nimLocked(), pinSet: !!state.auth.pinSet, onChange: applyNimChange });
    nr.id = 'nim-row';
    const pr = privacyRow(t);
    pr.id = 'privacy-row';
    if (picturesBody) picturesBody.append(nr, pr);
    else row.after(nr, pr);
    // The Pin pill on each pinnable row puts that switch on the menu bar. It
    // lives on the row (before its switch) rather than in a list of its own, so the
    // thing you pin and the pin control are the same object: nothing to keep in step.
    for (const [r, pinId] of [[pr, 'privacy'], [nr, 'nim']]) {
      const pin = pinToggle(pinId, { t, onChange: renderPins });
      if (pin) r.querySelector('.ui-setting__control').prepend(pin);
    }
  }

  if (want('appearance')) {
    // Minimal avatars is pinnable too. Its row is static markup (unlike the two
    // built above), so the pill from the previous mount must go first.
    const avRow = dom['bm-avatar-style-row'];
    if (avRow) {
      avRow.querySelector('.pin-toggle')?.remove();
      const avPin = pinToggle('avatars', { t, onChange: renderPins });
      if (avPin) avRow.append(avPin);
    }

    // Menu bar shortcut: the 🎨 rail button (a row whose ONLY control is its
    // pin: pinned = on the bar, not pinned = in Tools & more). The website
    // shortcuts (custom link buttons) are in Tools.
    document.getElementById('theme-pin-row')?.remove();
    document.getElementById('links-row')?.remove();
    const tPin = pinToggle('theme', { t, onChange: () => { renderPins(); applyRailLayout(); } });
    const tRow = setRow({ label: t('settings.theme_button'), hint: t('settings.theme_button_desc'), control: tPin });
    tRow.id = 'theme-pin-row';
    if (barBody) barBody.append(tRow);
    const barGroup = document.getElementById('dev-group-bar');
    if (barGroup) barGroup.hidden = false;
  }

  if (want('account')) {
    // Notifications (Web Push).
    document.getElementById('push-row')?.remove();
    const notifyGroup = document.getElementById('dev-group-notify');
    // 4.3: ask the server only when it can answer yes (the profile may use notifications
    // and this device is a remembered one); otherwise say why, or hide the card quietly.
    const pushEl = pushRow(t, {
      onToast: toast,
      allowed: sessionCan('use_notifications'),
      remembered: state.auth.pinSet ? !!state.auth.remembered : null,
      rememberDays: state.auth.rememberDays || 0,
    });
    if (notifyGroup) notifyGroup.hidden = !pushEl;
    if (pushEl) document.getElementById('dev-body-notify')?.append(pushEl);
  }

  if (want('system')) {
    // Local viewer roots: same rules, rebuilt on every open so its contents
    // reflect the current profile and server config. Host tier only (GET /api/local/roots).
    document.getElementById('viewer-row')?.remove();
    const filesGroup = document.getElementById('dev-group-files');
    if (filesGroup) filesGroup.hidden = !isHostRole();
    // The local viewer is the host tier's (4.3: a second Admin would get 403 host_owner_only).
    if (isHostRole() && filesBody) filesBody.append(viewerSection());
  }

  if (want('account')) {
    // About: version + the source link. In the Device pane on purpose — every
    // profile can open it, so everyone using the running program can see what it
    // is, not just an Admin. LAST: it is reference
    // information, not a control. Its own title duplicates the group's, so the
    // group heading is the one that shows.
    document.getElementById('about-row')?.remove();
    const ab = aboutRow(t);
    ab.id = 'about-row';
    ab.classList.add('dev-row', 'dev-row-block');
    ab.querySelector('.about-title')?.remove();
    (aboutBody || dom['spane-account']).append(ab);
  }
}

/** Settings → Device: the local viewer's served roots.
 *
 *  Built here rather than in viewer.js because it is a settings control, not
 *  part of the overlay — viewer.js stays the module that shows files, and this
 *  is the module that decides which files it may show.
 *
 *  Admins only. Not "disabled": not built at all, since the server 403s the
 *  routes for anyone else and a built-but-empty section would only be a broken
 *  control that leaks which folders of the host this app can serve.
 *
 *  Every change saves immediately (PUT /api/local/config) — same instant-apply
 *  contract as the rest of the pane, nothing to press Save on.
 */
function viewerSection() {
  // The group heading (index.html #dev-h-files) is the title; the row carries
  // only the explanation, so the name is not said twice.
  const wrap = el('div', { class: 'bm-links bm-viewer dev-row dev-row-block', id: 'viewer-row' });
  wrap.append(el('span', { class: 'dev-row-text' }, [
    el('span', { class: 'dev-row-hint', text: t('viewer.settings_hint') }),
  ]));

  const list = el('div', { class: 'bm-links-list' });
  const status = el('p', { class: 'muted bm-viewer-status' });
  const err = el('p', { class: 'bm-links-error', role: 'alert', hidden: '' });
  const showErr = (msg) => { err.textContent = msg || ''; err.hidden = !msg; };

  // Last loaded server state. The pane is a view of it; a failed save leaves
  // this untouched so the next edit is not built on a value the server refused.
  let cfg = { roots: [], show_hidden: false, enabled: false };

  const hidden = el('input', { type: 'checkbox', id: 'viewer-show-hidden' });
  const path = el('input', {
    class: 'bm-links-in-url', type: 'text', id: 'viewer-root-input',
    placeholder: t('viewer.root_path'), 'aria-label': t('viewer.root_path'),
    autocomplete: 'off', spellcheck: 'false',
  });

  const paint = () => {
    list.replaceChildren();
    for (const root of cfg.roots) {
      list.append(el('div', { class: 'bm-links-item' }, [
        el('span', { class: 'bm-links-glyph', 'aria-hidden': 'true' }, [railIcon(RAIL_ICONS['viewer-folder'])]),
        // The path is the whole row: no label to give it, and truncating it
        // would hide exactly the segment that decides what is served.
        el('span', { class: 'bm-links-url', text: root.path }),
        el('button', {
          type: 'button',
          class: 'bm-links-remove',
          title: t('viewer.remove_root'),
          'aria-label': `${t('viewer.remove_root')}: ${root.path}`,
          onclick: () => save({ roots: cfg.roots.filter((r) => r.path !== root.path).map((r) => r.path) }),
        }, [railIcon(RAIL_ICONS.close)]),
      ]));
    }
    hidden.checked = !!cfg.show_hidden;
    const n = cfg.roots.length;
    // Both `n` (the {n} placeholder) and `count` (which form i18n picks) —
    // pass only `n` and every locale falls back to its plural `other`.
    status.textContent = n ? t('viewer.roots_count', { n, count: n }) : t('viewer.roots_none');
  };

  /** Send a config change and adopt whatever the server says the state now is.
   *  `patch` carries only what changed; the rest is re-sent from `cfg`. */
  async function save(patch) {
    showErr('');
    const body = {
      roots: patch.roots !== undefined ? patch.roots : cfg.roots.map((r) => r.path),
      show_hidden: patch.show_hidden !== undefined ? patch.show_hidden : !!cfg.show_hidden,
    };
    try {
      cfg = await api.saveLocalConfig(body);
      paint();
      return true;
    } catch (e) {
      // 400 is the server's one specific verdict — a root that is not an
      // existing folder, or one the built-in deny list always refuses. It
      // deliberately does not say WHICH, so neither do we.
      const msg = e.status === 400 ? t('viewer.bad_root') : t('viewer.save_failed', { error: e.message });
      showErr(msg);
      toast(msg, true);
      paint();          // the checkbox must snap back to the saved value
      return false;
    }
  }

  hidden.addEventListener('change', () => save({ show_hidden: hidden.checked }));

  const addRoot = async () => {
    const value = path.value.trim();
    if (!value) { path.focus(); return; }
    const ok = await save({ roots: [...cfg.roots.map((r) => r.path), value] });
    if (ok) path.value = '';
  };
  path.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); addRoot(); } });

  wrap.append(
    list,
    el('div', { class: 'bm-links-addrow' }, [
      path,
      el('button', { type: 'button', class: 'btn-secondary bm-links-add', text: t('viewer.add_root'), title: t('viewer.add_root'), 'aria-label': t('viewer.add_root'), onclick: addRoot }),
    ]),
    el('label', { class: 'bm-links-viewer-toggle bm-viewer-hidden' }, [
      hidden, el('span', { text: t('viewer.show_hidden') }),
    ]),
    status,
    err,
  );

  // Async load after the section is in the DOM: the pane must not wait on a
  // request to appear, and a failure here leaves the honest "off" state up
  // rather than an empty box.
  api.localRoots().then((r) => { cfg = r; paint(); }).catch((e) => {
    showErr(t('viewer.save_failed', { error: e.message }));
  });
  paint();
  return wrap;
}

// Keep the avatar-style control honest about who is driving it.
//
// NIM implies minimal avatars, so the select shows "Names only" AND is locked
// while NIM is on, with the reason spelled out — a control that silently
// ignores you is worse than one that explains why it cannot move.
function syncMinimalAvatarRow() {
  const sel = dom['bm-avatar-select'];
  if (!sel) return;
  const nim = nimEnabled();
  const minimal = nim || document.documentElement.getAttribute('data-avatar-style') === 'minimal';
  sel.value = minimal ? 'minimal' : 'rich';
  sel.disabled = nim;
  const row = dom['bm-avatar-style-row'];
  if (row) {
    row.classList.toggle('is-forced', nim);
    let note = row.querySelector('.bm-forced-note');
    if (nim && !note) {
      note = el('span', { class: 'bm-forced-note', text: t('nim.controls_avatars') });
      row.querySelector('.dev-row-text, span')?.append(note);
    } else if (!nim && note) {
      note.remove();
    }
  }
}

// Re-render everything NIM touches. Called from both controls so the lock
// screen and Settings can never diverge in what they refresh.
function applyNimChange() {
  // Every surface NIM touches, rebuilt in place so toggling it takes effect
  // without a reload.
  //
  // This function used to call renderBots() and renderThreadList(), NEITHER OF
  // WHICH EXISTS — the real names are renderSidebar() and renderThreads(). It
  // therefore threw ReferenceError on its first line and re-rendered NOTHING;
  // the flag and the CSS applied, so a reload looked correct and every
  // end-to-end test passed, because every test reloaded. Toggling NIM in a
  // live session did nothing until the next refresh.
  renderSidebar();
  renderThreads();
  renderChatHeader();
  // #tl-avatar has exactly one painter, and it is not any of the above. Without
  // this the thread-list header kept whatever it was last painted with: turning
  // NIM OFF left the letter block sitting there until an unrelated repaint (a
  // bot select, a bots WS frame) happened to come along. Same omission this
  // function's own comment records for renderBots/renderThreadList.
  updateThreadListHeader();
  // Composer chips are painted once, when a file is attached — so a NIM flip
  // with something already queued left its thumbnail on screen. Same class of
  // omission as #tl-avatar above.
  renderAttachments();
  if (state.activeThreadId) renderMessages(false);
  // Settings is built once when the modal opens and has no tab-change rebuild, so a
  // NIM flip from Appearance left pictures live on the Characters page of the SAME
  // modal. Refresh it while it is open (a no-op when the page is not mounted).
  if (!dom['botmanager-backdrop'].classList.contains('hidden')) { paintSettingsSummaries(); refreshCharactersPage(); }
  if (reactionManagerOpen()) repaintReactionManager();
  syncMinimalAvatarRow();
  syncLockNimRow();
  // The rail too: a pinned 🙈 changes state, and a pinned 👤 flips between
  // operable and "No-Image Mode controls this" when NIM claims the attribute.
  renderPins();
}

// The sign-in-screen row. Always shown (anyone must be able to turn pictures
// OFF without signing in); disabled only when NIM is already on and this
// session cannot turn it off — showing it checked-and-dimmed explains the
// missing pictures, where hiding the row would just look like a bug.
function syncLockNimRow() {
  const row = dom['lock-nim-row'];
  const box = dom['lock-nim'];
  if (!row || !box) return;
  const on = nimEnabled();
  const locked = on && !canDisableNim(nimLocked());
  box.checked = on;
  box.disabled = locked;
  row.classList.toggle('is-locked', locked);
  const span = row.querySelector('span');
  if (span) {
    const key = locked ? 'nim.lock_locked' : 'nim.lock_label';
    span.setAttribute('data-i18n', key);
    span.textContent = t(key);
  }
}

// ===================== Settings sections =====================
// 3.2: seven sections in two groups (js/settings-nav.js SECTIONS) instead of a
// tab strip (3.1). Desktop shows a side nav beside the open section; a
// phone opens on the nav as a list and drills into one section at a time.
// Every id the old strip had is an alias (TAB_ALIASES), so a pinned Theme
// button, the voice add-on's settings.open('voice') and an old deep link all
// land in the section that holds those controls now; 'section#anchor' opens a
// subsection.
//
// A section OWNS its pane's lifecycle: activating mounts, leaving unmounts.
// That matters for the health dashboard (it polls every 5s) and the reaction
// manager, and the leave path has to fire on every way out of the modal,
// which is why deactivation hangs off a MutationObserver on the backdrop.
const SETTINGS_TABS = [...SECTION_IDS];          // add-in tabs are pushed in after these
const CORE_SETTINGS_TABS = RESERVED_TAB_IDS;     // sections + every old id: no add-in may take one
// The household sections: the Owner and Admins (canAdmin). A Member is signed in but
// must not be offered sections that can only 403. Add-in tabs join unless public.
const ADMIN_TABS = SECTIONS.filter((s) => s.perm === 'admin').map((s) => s.id);
// Since 2026-10-19 voice is a Member's too: the Voice section shows for an Owner/Admin
// always (the absent page explains how to add the add-on) and for anyone else who
// holds use_voice once the add-on has mounted its pane.
// Sections that need host control (admin_system) on top of being an admin. Since
// 2026-10-19 an Admin holds every permission the Owner has, so this is empty.
const OWNER_TABS = [];
let settingsTab = 'appearance';
// Phone: true while the section LIST is on screen (no pane open).
let settingsListView = false;
/** The host tier (4.3): the protected Admin, or anyone on an open install (the server reports
 *  `protected: true` there). The local viewer, the harness and the Owner-only agent controls are
 *  theirs; a second Admin gets 403 host_owner_only from those routes, so it is never offered. */
const isHostRole = () => canAdmin() && !!state.auth.protected;
/** Where Settings opens when no section (or one this profile cannot have) is asked for. */
const homeSettingsTab = () => 'appearance';     // the first section, everyone's
/** Does this session hold `perm`? From /api/auth/status `permissions` (["*"] on an open install);
 *  an older server without the field answers by role. */
const sessionCan = (perm) => {
  const ps = state.auth && state.auth.permissions;
  if (Array.isArray(ps)) return ps.includes('*') || ps.includes(perm);
  return canAdmin();
};
/** May this session see Settings -> Voice? */
const voiceTabAllowed = () => (canAdmin() || (sessionCan('use_voice') && !!(paneHost('voice') && paneHost('voice').owned())));
/** Settings -> Characters (Mine | Household) is for a profile that may make bots of its own or
 *  manage the household's. */
function syncMyBotsTab() {
  const b = document.getElementById('stab-characters');
  // Basic profiles too (use_chat): Characters -> Mine is where they reorder their own bots (4.3 FX1).
  const ok = charactersSectionAllowed(sessionCan);
  if (b) b.classList.toggle('hidden', !ok);
  const h = document.getElementById('snav-h-bots');
  if (h) h.classList.toggle('hidden', !ok);
}
function syncVoiceTab() {
  const b = document.getElementById('stab-voice');
  if (b) b.classList.toggle('hidden', !voiceTabAllowed());
  if (settingsTab === 'voice' && !voiceTabAllowed() && settingsOpen()) setSettingsTab(homeSettingsTab());
}

const settingsTabBtn = (id) => document.getElementById(`stab-${id}`);
const settingsPane = (id) => dom[`spane-${id}`] || document.getElementById(`spane-${id}`);
/** Is the side nav a list of its own (phone width) rather than a column beside the pane? */
const settingsCompact = () => {
  try { return window.matchMedia('(max-width: 899px)').matches; } catch { return isMobile(); }
};

/** Is the Settings modal open, on section `id` (or on any, if `id` is null)? Old ids count. */
function settingsOpen(id = null) {
  if (dom['botmanager-backdrop'].classList.contains('hidden')) return false;
  if (id === null) return true;
  return !settingsListView && settingsTab === resolveSettingsTarget(id).id;
}

/** Tear down whatever the ACTIVE section has running. Idempotent by design: it is
 *  called on every switch, on Back to the list, and again when the modal closes. */
// Deep links (settings-nav.js createRevealer): a newer section change voids an older
// one still mounting, and a section no longer on screen (closed, another section,
// the phone list) is never scrolled. A section change and closing end the follow.
const revealer = createRevealer({
  isActive: (pane, id) => settingsOpen() && !settingsListView && settingsTab === id
    && !!pane && !pane.classList.contains('hidden'),
});
function endReveal() { revealer.end(); }
function deactivateSettingsTab() {
  endReveal();
  if (settingsTab === 'system') unmountDashboard();
  if (settingsTab === 'characters') { unmountReactionManager(); unmountCharactersPage(); }
  if (settingsTab === 'voice' && voicePaneHost) voicePaneHost.hide();
  const addin = addinTabs && addinTabs.host(settingsTab);
  if (addin) addin.hide();
}

// ---- per-device memory: the last section, and which Advanced disclosures are open ----
const SETTINGS_LAST_KEY = 'dispatch-settings-last';
const SETTINGS_ADV_KEY = 'dispatch-settings-adv';
function rememberSection(id) {
  try { localStorage.setItem(SETTINGS_LAST_KEY, id); } catch { /* private mode */ }
}
function lastSection() {
  try { return localStorage.getItem(SETTINGS_LAST_KEY) || ''; } catch { return ''; }
}
function advOpenSet() {
  try {
    const v = JSON.parse(localStorage.getItem(SETTINGS_ADV_KEY) || '[]');
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch { return new Set(); }
}
function setAdvOpen(id, open) {
  const s = advOpenSet();
  if (open) s.add(id); else s.delete(id);
  try { localStorage.setItem(SETTINGS_ADV_KEY, JSON.stringify([...s])); } catch { /* private mode */ }
}

/** Phone: show the list (pane = false) or the open section (pane = true). Desktop
 *  always shows both, so this only moves the data-view attribute and the header. */
let settingsHeadUi = null;
const settingsHead = () => (settingsHeadUi ||= mountSettingsHead({
  title: document.getElementById('settings-pane-title'), toc: document.getElementById('settings-toc'),
}));
let settingsPaneHistoryPop = null;
function showSettingsView(pane) {
  const modal = dom['botmanager'];
  if (!modal) return;
  const compact = settingsCompact();
  settingsListView = compact && !pane;
  modal.dataset.view = settingsListView ? 'list' : 'pane';
  const back = dom['settings-back'];
  if (back) back.hidden = !(compact && pane);
  const title = dom['settings-title-pane'];
  if (title) {
    const btn = settingsTabBtn(settingsTab);
    const label = btn && btn.querySelector('.stab-label');
    title.textContent = label ? label.textContent : '';
    title.hidden = !(compact && pane);
    modal.querySelector('.settings-title-root')?.toggleAttribute('hidden', compact && pane);
  }
  settingsHead().show(settingsListView ? null : settingsPane(settingsTab),
    settingsTabBtn(settingsTab)?.querySelector('.stab-label'));
  // Hardware Back on a phone returns to the list instead of closing Settings.
  if (compact && pane && !settingsPaneHistoryPop) {
    settingsPaneHistoryPop = historyPush(null, 'settings-pane', () => {
      settingsPaneHistoryPop = null;
      backToSettingsList({ fromHistory: true });
    });
  } else if (!(compact && pane) && settingsPaneHistoryPop) {
    const pop = settingsPaneHistoryPop;
    settingsPaneHistoryPop = null;
    pop();
  }
}

/** Phone: leave the open section for the list (the header ‹, or Back). */
function backToSettingsList({ fromHistory = false } = {}) {
  if (fromHistory) settingsPaneHistoryPop = null;
  deactivateSettingsTab();
  for (const tab of SETTINGS_TABS) settingsPane(tab)?.classList.add('hidden');
  showSettingsView(false);
  settingsRoute.opened(null);
  paintSettingsSummaries();
  const btn = settingsTabBtn(settingsTab);
  if (btn) { try { btn.focus({ preventScroll: true }); } catch { /* ignore */ } }
}

/** Bring `target` on screen: 'appearance', an old id ('theme', 'bots') or
 *  'section#anchor'. Swaps the tablist state and the panes, then lets the
 *  section's modules take over, then opens and scrolls to the anchor. */
async function setSettingsTab(target, { focusTab = false } = {}) {
  const ticket = revealer.begin();
  let { id, anchor } = resolveSettingsTarget(target);
  if (!id || !SETTINGS_TABS.includes(id)) { id = homeSettingsTab(); anchor = ''; }
  // A hidden section (a Member's household one) is not a destination. Resolve the
  // button AFTER that swap, or focus and scroll would aim at the refused one.
  let btn = settingsTabBtn(id);
  if (!btn || btn.classList.contains('hidden')) { id = homeSettingsTab(); anchor = ''; btn = settingsTabBtn(id); }
  const fresh = id !== settingsTab || settingsListView;
  if (id !== settingsTab) deactivateSettingsTab();
  settingsTab = id;
  rememberSection(id);
  settingsRoute.opened(id, anchor);

  for (const tab of SETTINGS_TABS) {
    const b = settingsTabBtn(tab);
    const p = settingsPane(tab);
    const on = tab === id;
    if (b) {
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      // Roving tabindex: one stop for the whole tablist, arrows do the rest.
      b.tabIndex = on ? 0 : -1;
    }
    if (p) p.classList.toggle('hidden', !on);
  }
  showSettingsView(true);
  if (focusTab && btn) { try { btn.focus(); } catch { /* ignore */ } }

  // Arriving halfway down the previous section's scroll offset reads as a broken page.
  const pane = settingsPane(id);
  if (pane && fresh) pane.scrollTop = 0;

  switch (id) {
    case 'appearance':
      mountLanguagePicker('appearance');
      // Reflect the LIVE attribute, not just localStorage (see syncMinimalAvatarRow:
      // No-Image Mode BORROWS that attribute, and this control must not claim it).
      syncMinimalAvatarRow();
      paintAppearanceAdvanced();
      break;
    case 'account':
      mountLanguagePicker('account');
      activateSecurityPane({ focusField: false });
      paintAccountWho();
      mountOwnOidcLink();
      break;
    case 'voice':
      // The add-on's own pane when it is mounted; otherwise how to add it.
      showVoiceTab();
      break;
    case 'characters':
      mountCharactersSection(pane, anchor);
      break;
    case 'connections':
      await mountConnectionsSection(pane);
      break;
    case 'help':
      paintHelpPane();
      break;
    case 'people': {
      const people = await lazy('people', () => import('./people.js?v=27'), pane);
      if (people) await people.mountPeopleSettings(pane, {
        toast, confirm: (msg, o) => uiConfirm(msg, o), role: state.role, chooseFace,
        extraGroups: () => peopleRuleGroups(),
        collapseActivity: true,
        // A profile added, removed or renamed, or a new Default profile: the rail's Switch
        // profile and "Go to <default profile>" buttons read the auth state, so read it again.
        onChanged: async () => { if (await refreshAuthQuiet()) { paintProfileChrome(); paintLockButton(); } },
      });
      mountSchemaHosts(pane);
      break;
    }
    case 'plugins':
      // plugins.js builds the groups; the tools table inside it is tools.js's.
      await mountPluginsSettings(pane, {
        canAdmin: canAdmin(), isProtected: !!state.auth.protected,
        links: () => linksSection(t, { onChange: renderPins }),
        openTab: (tab) => setSettingsTab(tab),
        mountTools: (host, o) => mountToolsSettings(host, o),
        toolSettingsFeatures: ['harness', 'studioforge', 'mail', 'practice'],
        toolSettings: (feature, host) => mountSchemaRows(host, {
          section: 'plugins', anchor: `tool:${feature}`, role: state.role, protected: !!state.auth.protected, toast,
        }),
        toast,
        onGuide: () => resync(),
      });
      if (canAdmin()) mountSchemaHosts(pane);
      // The coding, mail, clients and model-server panes open with the Owner's PIN.
      pane.querySelector('.tools-need-pin')?.remove();
      if (isHostRole() && state.auth.claimed && !state.auth.pinSet) pane.prepend(el('p', { class: 'dev-group-hint tools-need-pin', text: t('tools.need_pin') }));
      break;
    case 'system':
      mountLanguagePicker('system');   // the local viewer row lives under System -> Advanced
      await mountSystemSection(pane);
      break;
    default: {
      // An add-in's own tab: its pane host fires the add-in's onShow.
      const addin = addinTabs && addinTabs.host(id);
      if (addin) addin.show();
    }
  }
  // 4.0: what the profile modules add to this section (settings-nav.js SECTION_HOOKS).
  runSectionHooks(id, pane, { toast, confirm: (msg, o) => uiConfirm(msg, o), role: state.role, admin: canAdmin(), openTab: (tab) => setSettingsTab(tab), archiveRow });
  wireAdvancedDisclosures(pane);
  if (anchor) revealer.reveal(ticket, pane, anchor, id);
}

/** Account > My data: "Archive chats older than", the caller's own setting (thread-pager.js
 *  builds the select and saves it on change), as a row of the My data card (account-reset.js). */
function archiveRow() {
  const group = renderArchiveControl(el('div'), { api, t, el, toast, can: () => sessionCan('manage_history') });
  if (!group) return null;
  const would = group.querySelector('.archive-would');
  if (would) would.className = 'ui-setting__desc archive-would';
  const r = setRow({ id: 'archive-after-months', label: t('archive.older_than'), hint: t('archive.hint'), control: group.querySelector('select') });
  if (would) r.querySelector('.ui-setting__text').append(would);
  r.dataset.anchor = 'archive-after';
  return r;
}

/** Advanced ▸ disclosures remember, per device, whether they were left open. */
function wireAdvancedDisclosures(root) {
  if (!root) return;
  const open = advOpenSet();
  for (const d of root.querySelectorAll('details.settings-adv[data-adv]')) {
    if (!d._advWired) {
      d._advWired = true;
      d.open = open.has(d.dataset.adv);
      d.addEventListener('toggle', () => setAdvOpen(d.dataset.adv, d.open));
    }
  }
}

/** The one-line summaries the phone list shows under each section name. */
function paintSettingsSummaries() {
  const put = (id, text) => { const n = document.getElementById(`ssum-${id}`); if (n && text) n.textContent = text; };
  try {
    const slug = document.documentElement.getAttribute('data-palette') || '';
    const ui = window.UITheme;
    const theme = ui && typeof ui.list === 'function' ? ui.list().find((x) => x && x.slug === slug) : null;
    const language = LANGUAGES.find((l) => l.code === i18nLang());
    put('appearance', [(theme && theme.name) || slug, language && language.native].filter(Boolean).join(' · '));
  } catch { /* summaries are decoration */ }
  const prof = state.auth && state.auth.profile;
  const roleName = t(`role.${state.role || 'admin'}`);
  put('account', prof && prof.name && prof.name !== roleName ? `${prof.name} · ${roleName}` : roleName);
  // The Characters summary stays the tab's own line (cpage.sum), worded for who can see the
  // Household tab (the page replaces it with the count once it loads).
  const csum = document.getElementById('ssum-characters');
  if (csum && !csum.dataset.counted) {
    const key = state.role === 'admin' ? 'cpage.sum' : 'cpage.sum_mine';
    csum.setAttribute('data-i18n', key);   // a language switch repaints the same line
    csum.textContent = t(key);
  }
}

let settingsSearch = null;
function wireSettingsTabs() {
  const list = dom['settings-tabs'];
  wireAddinTabs();
  list.querySelectorAll('.settings-tab').forEach((b) => {
    b.addEventListener('click', () => setSettingsTab(b.dataset.tab));
  });
  // The mic glyph is the voice add-on's own icon, not a RAIL_ICONS entry.
  const mic = list.querySelector('.stab-glyph-mic');
  if (mic && !mic.querySelector('svg')) mic.replaceChildren(railIcon(MIC_ICON));
  iconifyDataIcons(dom['botmanager']);
  // Arrow keys over the VISIBLE sections only: a Member's household ones are not
  // rendered, and stepping onto one would be a dead stop.
  list.addEventListener('keydown', (e) => {
    const keys = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const tabs = Array.from(list.querySelectorAll('.settings-tab'))
      .filter((b) => !b.classList.contains('hidden'));
    if (!tabs.length) return;
    const cur = Math.max(0, tabs.findIndex((b) => b.dataset.tab === settingsTab));
    const rtl = document.documentElement.getAttribute('dir') === 'rtl';
    const fwd = (e.key === 'ArrowDown') || (e.key === (rtl ? 'ArrowLeft' : 'ArrowRight'));
    const back = (e.key === 'ArrowUp') || (e.key === (rtl ? 'ArrowRight' : 'ArrowLeft'));
    let next = cur;
    if (fwd) next = (cur + 1) % tabs.length;
    else if (back) next = (cur - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    e.preventDefault();
    setSettingsTab(tabs[next].dataset.tab, { focusTab: true });
  });
  if (dom['settings-back']) dom['settings-back'].addEventListener('click', () => backToSettingsList());
  // Crossing the phone breakpoint with Settings open: re-derive list vs pane.
  try {
    window.matchMedia('(max-width: 899px)').addEventListener('change', () => {
      if (!settingsOpen()) return;
      if (settingsCompact()) showSettingsView(true);
      else setSettingsTab(settingsTab);
    });
  } catch { /* old engine */ }

  settingsSearch = mountSettingsSearch({
    input: dom['settings-search'],
    results: dom['settings-search-results'],
    t,
    index: async () => {
      let schema = null;
      if (sessionCan('manage_settings') && canAdmin()) {
        try { schema = await schemaApi.settingsSchema(); } catch { schema = null; }
      }
      return buildSearchIndex({
        t, schema,
        allowed: (section, perm) => {
          const b = settingsTabBtn(section);
          if (!b || b.classList.contains('hidden')) return false;
          if (perm === 'manage_characters') return sessionCan('manage_characters');   // the Household tab's own gate
          return perm !== 'admin' || canAdmin();
        },
        sectionLabel: (sid) => t((SECTIONS.find((s) => s.id === sid) || {}).label || sid),
      });
    },
    go: (e) => setSettingsTab(e.anchor ? `${e.section}#${e.anchor}` : e.section),
  });

  // The one place deactivation is wired, so no exit path can leak the
  // dashboard's 5s poll: closeAllOverlays(), a failed-save hide, the File
  // Server takeover and reboot() all hide this backdrop directly.
  new MutationObserver(() => {
    if (dom['botmanager-backdrop'].classList.contains('hidden')) {
      deactivateSettingsTab();
      if (settingsPaneHistoryPop) { const pop = settingsPaneHistoryPop; settingsPaneHistoryPop = null; pop(); }
      if (settingsSearch) settingsSearch.close();
      settingsRoute.closed();
    }
  }).observe(dom['botmanager-backdrop'], { attributes: true, attributeFilter: ['class'] });
}

async function openBotManager(tab = null) {
  // 4.3: no roster fetch on open. The Characters page (js/characters-page.js) loads its own
  // rows when it mounts, for every profile; Appearance, Account and Voice need none.
  paintSettingsSummaries();
  refreshCharactersPage();
  if (settingsSearch) settingsSearch.reset();
  invalidateSchema();
  dom['botmanager-backdrop'].classList.remove('hidden');
  paintSettingsSummaries();
  // After the reveal: a pane that measures itself (the dashboard's cards) needs a
  // laid-out box. No section asked for: a phone shows the list, a desktop the
  // section this device used last.
  if (!tab && settingsCompact()) {
    settingsListView = true;
    for (const t2 of SETTINGS_TABS) settingsPane(t2)?.classList.add('hidden');
    for (const t2 of SETTINGS_TABS) {
      const b = settingsTabBtn(t2);
      if (b) { b.classList.remove('active'); b.setAttribute('aria-selected', 'false'); b.tabIndex = -1; }
    }
    const first = Array.from(dom['settings-tabs'].querySelectorAll('.settings-tab')).find((b) => !b.classList.contains('hidden'));
    if (first) first.tabIndex = 0;
    showSettingsView(false);
    settingsRoute.opened(null);
    return;
  }
  await setSettingsTab(tab || lastSection() || homeSettingsTab());
}
// Every change applies when it is made, so closing never discards anything.
/** Counts the closings of Settings and the locks: a menu asked for before one is not opened after it. */
let overlayGen = 0;
async function closeBotManager() {
  overlayGen += 1;
  dom['botmanager-backdrop'].classList.add('hidden');   // observer deactivates
}
/** Open Settings straight onto a section (or an old tab id). This is what the
 *  modules' legacy entry points (openManager / openDashboard / openLlmPanel),
 *  the pins and the first-run card route through. */
function openSettingsTab(tab) {
  if (settingsOpen() || (!dom['botmanager-backdrop'].classList.contains('hidden'))) { setSettingsTab(tab); return; }
  openBotManager(tab);
}
// #settings, #settings/<section>[/<anchor>] (4.3 #27): opened after the hello frame,
// written with replaceState while Settings is open, removed when it closes.
const settingsRoute = settingsHashRoute({
  open: (target) => openSettingsTab(target),
  close: () => closeBotManager(),
  isSignedIn: () => state.started && !gateActive(),
  allowed: (id) => { const b = settingsTabBtn(id); return !!b && !b.classList.contains('hidden'); },
  notify: () => toast(t('settings.link_unknown'), true),
});
/** Characters became the open section: the page, the Add menu, the reactions and
 *  avatar-pool subsections. */
/** Admins: the server cannot read the bot list file, so every change to a bot would be refused. Said
 *  before they try (GET /api/health, `roster_ok`; a server without the field says nothing). */
async function warnDamagedRoster(pane) {
  const h = await api.health().catch(() => null);
  pane.querySelector('.roster-damaged')?.remove();
  if (h && h.roster_ok === false) {
    const note = setBand({ state: 'bad', text: t('chars.roster_damaged') });
    note.classList.add('roster-damaged');
    note.setAttribute('role', 'alert');
    pane.prepend(note);
  }
}

function mountCharactersSection(pane, anchor = '') {
  if (!pane) return;
  wireCharactersToolbar();
  paintSettingsSummaries();
  refreshCharactersPage();
  // 4.2: the rows are js/characters-page.js's (Mine | Household tabs). Reactions, avatar pools and
  // the schema rows below are the household manager's.
  mountCharactersPage(document.getElementById('chars-page-host'), { anchor, deps: { openTab: (tab) => setSettingsTab(tab), botRowExtrasFor, isMenuBot, toggleMenuBot, renderSidebar,
    isShared: () => !!(state.auth && state.auth.profile && state.auth.profile.shared),
    // The reaction images live in a character's Details (characters-page.js); the manager is still reactions.js's.
    mountReactions: (h) => mountReactionManager(h), unmountReactions: () => unmountReactionManager(),
    canManageReactions: canAdmin() } });
  const manager = canAdmin();
  if (manager) warnDamagedRoster(pane);
  for (const sel of ['.settings-adv[data-adv="characters"]']) {
    const n = pane.querySelector(sel);
    if (n) n.hidden = !manager;
  }
  // Picture sets and the shared reaction cards: for whoever may manage characters.
  mountPicturePools(pane);
  mountSharedReactionCards(pane);
  if (!manager) return;
  mountSchemaHosts(pane);
}

/** Characters > Picture sets (#chars-pools): pool-setup.js's overview of every bot whose avatar
 *  changes. Loaded on demand; a missing module or a failed mount shows nothing, never an error. */
let poolOverviewSeq = 0;
async function mountPicturePools(pane) {
  const pools = pane.querySelector('#chars-pools');
  const host = pane.querySelector('#avatar-pool-panel');
  if (!pools || !host) return;
  const mine = ++poolOverviewSeq;
  pools.hidden = true;
  if (!sessionCan('manage_characters')) { host.replaceChildren(); return; }
  try {
    const mod = await import('./pool-setup.js?v=3');
    if (mine !== poolOverviewSeq || typeof mod.mountPoolOverview !== 'function') return;
    await mod.mountPoolOverview(host, {
      toast, confirm: (msg, o) => uiConfirm(msg, o), openTab: (tab) => setSettingsTab(tab),
      openDetails: (botId) => openCharacterDetails(botId),
    });
    if (mine === poolOverviewSeq) pools.hidden = false;
  } catch (e) {
    if (mine === poolOverviewSeq) { host.replaceChildren(); pools.hidden = true; }
    console.warn('[settings] picture sets', e);
  }
}

/** Open one bot's Details on Characters > Household (Picture sets' "Set up" links land here). */
async function openCharacterDetails(botId) {
  await setSettingsTab('characters#household');
  const sel = `#chars-page-host li.cp-row[data-bot="${CSS.escape(String(botId || ''))}"]`;
  for (let i = 0; i < 30; i += 1) {
    const li = document.querySelector(sel);
    const btn = li && li.querySelector('.cp-details-btn');
    if (btn) {
      if (btn.getAttribute('aria-expanded') !== 'true') btn.click();
      li.scrollIntoView({ block: 'nearest' });
      return true;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/** Characters > Shared reaction cards (#chars-pack): the reaction manager, mounted while the
 *  drop-down is open and unmounted when it closes. */
function mountSharedReactionCards(pane) {
  const pack = pane.querySelector('#chars-pack');
  const host = pane.querySelector('#chars-pack-host');
  if (!pack || !host) return;
  const may = sessionCan('manage_characters');
  pack.hidden = !may;
  if (!may) { if (pack.open) pack.open = false; host.replaceChildren(); return; }
  if (!pack._wired) {
    pack._wired = true;
    pack.addEventListener('toggle', () => {
      if (pack.open) mountReactionManager(host);
      else unmountReactionManager();
    });
  }
  if (pack.open) mountReactionManager(host);
}

let charsToolbarWired = false;
function wireCharactersToolbar() {
  if (charsToolbarWired) return;
  const add = document.getElementById('chars-add');
  if (!add) return;
  charsToolbarWired = true;
  // The list is fetched before the menu opens, so the press that closes the menu must not fetch
  // and open it again: the state is read when the press begins.
  let wasOpen = false;
  add.addEventListener('pointerdown', () => { wasOpen = add.getAttribute('aria-expanded') === 'true'; });
  add.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (wasOpen) { wasOpen = false; closeMenu(add); return; }
    // Starter packs are part of the Add menu: one item per pack, then a confirm
    // sheet that asks which connection the new characters use.
    const asked = overlayGen;
    let packs = [];
    let conns = [];
    try {
      const [p, c] = await Promise.all([schemaApi.starterPacks(), schemaApi.connections().catch(() => ({ connections: [] }))]);
      packs = p.packs || []; conns = c.connections || [];
    } catch { packs = []; }
    // A lock, or Settings closed, while the list was on its way: nothing to open any more.
    if (asked !== overlayGen || signInUp()) return;
    const items = [{ label: t('chars.add_blank'), run: () => showAddCharacter() }];
    for (const pk of packs) {
      items.push({
        label: pk.installed ? t('chars.add_pack_installed', { name: pk.name }) : t('chars.add_pack', { name: pk.name }),
        run: () => showPackSheet(pk, conns),
      });
    }
    openMenu(items, { at: add, label: t('chars.add_menu_aria'), className: 'chars-add-menu' });
  });
}

function showAddCharacter() {
  const host = document.getElementById('chars-add-host');
  if (!host) return;
  const row = addBotRow({
    toast,
    openAi: () => setSettingsTab('connections'),
    canCreateAgent: !!(charactersMe() || {}).protected,
    onAdded: (r) => { onCharacterAdded(r); host.replaceChildren(); },
  });
  host.replaceChildren(row);
  const open = row.querySelector('[data-bm="add-open"]');
  if (open) open.click();
  row.querySelector('.bm-add-form .btn-secondary')?.addEventListener('click', () => host.replaceChildren());
}

async function showPackSheet(pk, conns) {
  // 4.4: a real dialog per pack (js/pack-dialog.js): pick the bots, or Add all.
  const r = await packDialog(pk, {
    connections: conns, toast, errorText: w5ErrorText,
    install: (id, body) => schemaApi.installPack(id, body),
  });
  if (!r) return;
  paintSettingsSummaries();
  refreshCharactersPage();
}

/** A character the Add form created: the rail has it at once (the bots frame that follows
 *  confirms it) and the page shows it. */
function onCharacterAdded(row) {
  if (row && row.id && !state.bots.some((x) => x.id === row.id)) state.bots.push(row);
  renderSidebar();
  paintSettingsSummaries();
  refreshCharactersPage();
}
// ---- Household bot names (connections' "Used by"; Picture sets is pool-setup.js's) ----

/** Names for household bots (templates are not in state.bots, which holds this profile's own
 *  copies). One targeted fetch for a session that manages characters; anyone else, or a failed
 *  fetch, gets an empty map and the callers fall back to state.bots, then the id. */
async function householdNames() {
  if (!sessionCan('manage_characters')) return new Map();
  try {
    const r = await api.allBots();
    return new Map(((r && r.bots) || []).map((b) => [b.id, b.name]));
  } catch { return new Map(); }
}
const botNameOf = (id, names) => (names && names.get(id)) || (botById(id) || {}).name || id;
// ---- Settings: schema rows inside the sections (js/settings_schema.js) ----
/** Fill every `.schema-host[data-schema]` slot in `pane`. A slot names
 *  'section#anchor'; one without an anchor (under Advanced) takes the section's
 *  remaining rows. Only for a session that may change settings. */
function mountSchemaHosts(pane, { force = false } = {}) {
  if (!pane || !canAdmin() || !sessionCan('manage_settings')) {
    if (pane) for (const h of pane.querySelectorAll('.schema-host')) h.hidden = true;
    return;
  }
  const hosts = [...pane.querySelectorAll('.schema-host[data-schema]')];
  const claimed = new Map();
  const claim = (sec, anchor) => { if (!claimed.has(sec)) claimed.set(sec, new Set()); claimed.get(sec).add(anchor); };
  for (const h of hosts) {
    const [sec, anchor] = h.dataset.schema.split('#');
    if (anchor) claim(sec, anchor);
    // Anchors drawn somewhere this pane does not hold a slot for (a tool's ⚙ row).
    for (const a of (h.dataset.schemaClaims || '').split(/\s+/).filter(Boolean)) claim(sec, a);
  }
  let banner = pane.querySelector(':scope > .schema-restart-banner');
  if (!banner) {
    banner = el('p', { class: 'schema-restart-banner', role: 'status', hidden: '' });
    pane.prepend(banner);
  }
  const onRestart = (n) => {
    banner.hidden = !n;
    banner.textContent = n ? t('schema.restart_banner', { count: n }) : '';
  };
  hosts.forEach((h, i) => {
    const [sec, anchor = ''] = h.dataset.schema.split('#');
    mountSchemaRows(h, {
      section: sec, anchor, claimed: claimed.get(sec) || new Set(), role: state.role,
      protected: !!state.auth.protected, toast, onRestart,
      force: force && i === 0,
    }).then(() => {
      // An Advanced disclosure with nothing left inside it goes away.
      const adv = h.closest('details.settings-adv');
      if (adv && adv.dataset.adv !== 'appearance') {
        const anyRows = adv.querySelector('.schema-host:not([hidden]) .ui-setting, .dev-group-body:not(:empty), .dev-group:not([hidden]) .dev-row');
        adv.hidden = !anyRows;
      }
    });
  });
}

/** Appearance -> Advanced: the Owner's and Admins' (show hidden characters on
 *  this device, and the defaults a new device starts with). */
function paintAppearanceAdvanced() {
  const adv = document.getElementById('app-adv');
  if (!adv) return;
  adv.hidden = !canAdmin();
  if (canAdmin()) mountSchemaHosts(settingsPane('appearance'));
}

/** AI & Connections: the servers, quick setup (the empty state when there are
 *  none), image generation, agents (on open) and the advanced rows. */
async function mountConnectionsSection(pane) {
  const host = document.getElementById('cxn-host');
  let count = 0;
  if (host) {
    const names = await householdNames();   // "Used by" lists household bots, not this profile's copies
    const ctl = await mountConnections(host, {
      toast, confirm: (msg, o) => uiConfirm(msg, o), openTab: (tab) => setSettingsTab(tab),
      botName: (id) => botNameOf(id, names),
      onChanged: () => {},
      pane, isProtected: !!state.auth.protected, mountSchema: (el) => mountSchemaHosts(el),
    });
    count = (ctl && typeof ctl.count === 'function') ? ctl.count() : 0;
  }
  await activateLlmPanel({ ...llmCtx(), quickOpen: count === 0 });
  // The overview rows (Discover, Routing, Permissions, Spending, Notices) are cxn-overview.js's.
  // A dynamic import, guarded: a missing module or export must never break the page.
  try {
    const ov = await import('./cxn-overview.js?v=4');
    if (ov && typeof ov.mountCxnOverview === 'function') {
      await ov.mountCxnOverview(pane, {
        toast, confirm: (msg, o) => uiConfirm(msg, o), openTab: (tab) => setSettingsTab(tab),
        isProtected: !!state.auth.protected, voiceState: () => currentVoiceState(),
        mountSchema: (el) => mountSchemaHosts(el),
      });
    }
  } catch (e) { console.warn('settings: connections overview failed', e); }
  const agents = document.getElementById('cxn-agents');
  if (agents && !agents._wired) {
    agents._wired = true;
    agents.addEventListener('toggle', () => {
      if (agents.open && settingsOpen('connections')) mountAgentsHere();
    });
  }
  if (agents && agents.open) mountAgentsHere();
  mountSchemaHosts(pane);
}
async function mountAgentsHere() {
  const host = document.getElementById('cxn-agents-host');
  if (!host) return;
  if (!host.querySelector('.agents-mount')) {
    host.replaceChildren(el('div', { class: 'agents-mount' }),
      el('div', { class: 'schema-host', dataset: { schema: 'connections#agents' } }));
  }
  await mountAgentsSettings(host.querySelector('.agents-mount'), {
    toast, confirm: (msg, o) => uiConfirm(msg, o), isOwner: isHostRole(),
    openTasks: () => { closeBotManager(); tasksUi.openPage(); },
  });
  mountSchemaHosts(settingsPane('connections'));
}

/** People: the groups main.js adds to people.js's page — the sign-in rules (schema
 *  rows), with "Forget remembered devices" beside the remember-device row. */
function peopleRuleGroups() {
  const forget = el('button', { type: 'button', class: 'btn-secondary sec-forget', id: 'sec-forget-devices',
    hidden: (state.auth.trustedDevices || 0) > 0 ? null : '',
    text: t('security.forget_devices', { count: state.auth.trustedDevices || 0 }) });
  forget.addEventListener('click', async () => {
    if (!await uiConfirm(t('security.forget_confirm'), { danger: true })) return;
    try {
      await api.forgetDevices();
      state.auth.remembered = false;
      state.auth.trustedDevices = 0;
      forget.hidden = true;
      armIdleTimer();   // this session is now a normal idle-expiring one
      toast(t('security.forgotten'));
    } catch (e) { toast(cleanErr(e), true); }
  });
  const rules = el('section', { class: 'dev-group', id: 'people-rules', 'data-anchor': 'signin-rules', 'aria-labelledby': 'people-rules-h' }, [
    el('h3', { class: 'dev-group-title', id: 'people-rules-h', text: t('people.rules_title') }),
    el('p', { class: 'dev-group-hint', text: t('people.rules_hint') }),
    el('div', { class: 'schema-host', dataset: { schema: 'people#signin-rules' } }),
    el('div', { class: 'bm-actions people-forget-row' }, [forget]),
  ]);
  const adv = el('details', { class: 'settings-adv', dataset: { adv: 'people', anchor: 'advanced' } }, [
    el('summary', { text: t('settings.advanced') }),
    el('div', { class: 'schema-host', dataset: { schema: 'people' } }),
  ]);
  return { afterDevices: [rules], end: [adv] };
}

/** System: the health summary (the dashboard opens in place), backups, network
 *  and the advanced rows. The dashboard polls only while System is open. */
async function mountSystemSection(pane) {
  const host = document.getElementById('sys-health-host');
  const box = document.getElementById('sys-health');
  const toggle = document.getElementById('sys-dash-toggle');
  if (toggle && !toggle._wired) {
    toggle._wired = true;
    toggle.addEventListener('click', () => {
      const open = !box.classList.contains('open');
      box.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', String(open));
      setI18nText(toggle, open ? 'settings.health_close' : 'settings.health_open');
      setAdvOpen('system-dashboard', open);
    });
  }
  const open = advOpenSet().has('system-dashboard');
  if (box) box.classList.toggle('open', open);
  if (toggle) { toggle.setAttribute('aria-expanded', String(open)); setI18nText(toggle, open ? 'settings.health_close' : 'settings.health_open'); }
  if (host) await mountDashboard(host, dom['sfoot-health'], dashCtx());
  // Admin only: disk use, the nightly clean-up and the Generated images retention setting.
  if (canAdmin()) {
    const backups = document.getElementById('sys-backups');
    let cleanup = document.getElementById('sys-cleanup');
    if (!cleanup && backups && backups.parentNode) {
      cleanup = el('div', { id: 'sys-cleanup', class: 'sys-cleanup' });
      backups.parentNode.insertBefore(cleanup, backups);
    }
    if (cleanup) {
      renderStorageCard(cleanup, { api, t, el, toast });
      renderRetentionCard(cleanup, { api, t, el, toast });
      // 4.3 (#24): outside sign-in (OIDC) is host-level: the protected Admin's card only.
      if (state.auth.protected) renderOidcCard(cleanup, { t, el, toast, me: { profile: state.auth.profile } });
    }
  }
  const bk = document.getElementById('sys-backups-host');
  if (bk) lazy('backup', () => import('./backup.js?v=11'), bk).then((m) => m && m.mountBackups(bk, { toast, confirm: (msg, o) => uiConfirm(msg, o), role: state.role, isProtected: !!state.auth.protected }));
  mountSchemaHosts(pane);
}

// 4.3 (#24): Settings -> Account -> Sign-in: link this profile to the outside sign-in (when the
// Owner switched it on). Nothing shows when it is off or the links cannot be read.
async function mountOwnOidcLink() {
  const group = document.getElementById('acct-signin');
  if (!group) return;
  let row = document.getElementById('acct-oidc');
  const me = state.auth.profile;
  let info = null;
  if (me && state.auth.oidc && state.auth.oidc.enabled) {
    try { info = await oidcRequest('GET', '/api/oidc/links'); } catch { info = null; }
  }
  const btn = info ? oidcLinkButtonFor(me, {
    me: { profile: me }, enabled: !!info.enabled, links: info.links || [], t, el, toast,
    onChange: () => mountOwnOidcLink(),
  }) : null;
  if (!btn) { if (row) row.remove(); return; }
  const next = setRow({ label: t('oidc.title'), hint: state.auth.oidc.label || '', control: btn });
  next.id = 'acct-oidc';
  if (row) row.replaceWith(next); else group.append(next);
}

// ===================== Thread list collapse (desktop) =====================
function setThreadListCollapsed(collapsed) {
  dom.app.classList.toggle('tl-collapsed', collapsed);
  dom['expand-threads'].hidden = !collapsed;
  try { localStorage.setItem('tl-collapsed', collapsed ? '1' : '0'); } catch {}
}

// ===================== Avatar crop modal =====================
// Crop state: displayed image rect + a draggable square. Fractions of the
// source image are sent to the server, which crops from the full-res original.
// Save hands the fractions back to chooseFace(); its caller (the profile picture, the
// character editor) uploads them.
const crop = { file: null, boxX: 0, boxY: 0, boxSize: 0, resolve: null, returnFocus: null };

function openCropModal(file, name, hint, generated = false) {
  crop.file = file;
  const who = name || '';
  dom['crop-title'].textContent = who ? t('crop.title_for', { name: who }) : t('crop.title');
  // A profile picture keeps only the square, so it says so instead of "the original is saved too".
  const hintEl = dom['crop-backdrop'].querySelector('.modal-hint');
  if (hintEl) hintEl.textContent = hint || t('crop.hint');
  // An AI picture can be thrown away or rendered again right here (chooseFace mode only).
  dom['crop-discard'].hidden = dom['crop-retry'].hidden = !generated;
  const url = URL.createObjectURL(file);
  dom['crop-img'].onload = () => {
    URL.revokeObjectURL(url);
    initCropBox();
  };
  dom['crop-img'].src = url;
  dom['crop-backdrop'].classList.remove('hidden');
  // Focus moves into the dialog (it is modal): Esc then reaches the picker, not the editor
  // under it (the own-bot editor and Settings both close on an Esc that reaches them).
  crop.returnFocus = document.activeElement;
  try { dom['crop-save'].focus({ preventScroll: true }); } catch { /* ignore */ }
}

function imgRect() {
  // The displayed image rect, relative to the stage.
  const stage = dom['crop-stage'].getBoundingClientRect();
  const img = dom['crop-img'].getBoundingClientRect();
  return { left: img.left - stage.left, top: img.top - stage.top, w: img.width, h: img.height };
}

function initCropBox() {
  const r = imgRect();
  const frac = dom['crop-size'].value / 100;
  crop.boxSize = Math.min(r.w, r.h) * frac;
  crop.boxX = r.left + (r.w - crop.boxSize) / 2;
  crop.boxY = r.top + (r.h - crop.boxSize) / 2;
  applyCropBox();
}

function applyCropBox() {
  const b = dom['crop-box'];
  b.style.width = b.style.height = `${crop.boxSize}px`;
  b.style.left = `${crop.boxX}px`;
  b.style.top = `${crop.boxY}px`;
}

function clampCropBox() {
  const r = imgRect();
  crop.boxSize = Math.min(crop.boxSize, Math.min(r.w, r.h));
  crop.boxX = Math.max(r.left, Math.min(crop.boxX, r.left + r.w - crop.boxSize));
  crop.boxY = Math.max(r.top, Math.min(crop.boxY, r.top + r.h - crop.boxSize));
}

function wireCropModal() {
  const box = dom['crop-box'];
  let dragging = false, lx = 0, ly = 0;
  const down = (x, y) => { dragging = true; lx = x; ly = y; };
  const move = (x, y) => {
    if (!dragging) return;
    crop.boxX += x - lx; crop.boxY += y - ly; lx = x; ly = y;
    clampCropBox(); applyCropBox();
  };
  box.addEventListener('mousedown', (e) => { e.preventDefault(); down(e.clientX, e.clientY); });
  window.addEventListener('mousemove', (e) => move(e.clientX, e.clientY));
  window.addEventListener('mouseup', () => { dragging = false; });
  box.addEventListener('touchstart', (e) => { if (e.touches.length === 1) down(e.touches[0].clientX, e.touches[0].clientY); }, { passive: true });
  box.addEventListener('touchmove', (e) => { if (e.touches.length === 1) { e.preventDefault(); move(e.touches[0].clientX, e.touches[0].clientY); } }, { passive: false });
  box.addEventListener('touchend', () => { dragging = false; });

  dom['crop-size'].addEventListener('input', () => {
    const r = imgRect();
    const cx = crop.boxX + crop.boxSize / 2, cy = crop.boxY + crop.boxSize / 2;
    crop.boxSize = Math.min(r.w, r.h) * (dom['crop-size'].value / 100);
    crop.boxX = cx - crop.boxSize / 2; crop.boxY = cy - crop.boxSize / 2;
    clampCropBox(); applyCropBox();
  });

  const closeCrop = closeCropModal;
  dom['crop-close'].addEventListener('click', closeCrop);
  // Only a click that STARTED on the backdrop closes it: dragging the square and letting go
  // outside the card fires a click on the backdrop too, and must not throw the picture away.
  let cropDownOnBackdrop = false;
  dom['crop-backdrop'].addEventListener('pointerdown', (e) => { cropDownOnBackdrop = e.target === dom['crop-backdrop']; });
  dom['crop-backdrop'].addEventListener('click', (e) => {
    const start = cropDownOnBackdrop; cropDownOnBackdrop = false;
    if (e.target === dom['crop-backdrop'] && start) closeCrop();
  });

  // Discard / Try again (an AI picture in chooseFace mode): the caller gets the word back.
  for (const [id, answer] of [['crop-discard', 'discard'], ['crop-retry', 'retry']]) {
    dom[id].addEventListener('click', () => {
      if (!crop.resolve) return;
      const done = crop.resolve; crop.resolve = null;
      done(answer);
      closeCrop();
    });
  }

  dom['crop-save'].addEventListener('click', async () => {
    if (!crop.file) return;
    const r = imgRect();
    // Fractions of the source image (same for displayed and natural size).
    const fx = (crop.boxX - r.left) / r.w;
    const fy = (crop.boxY - r.top) / r.h;
    const fs = crop.boxSize / Math.min(r.w, r.h);
    // 4.3: the face picker only answers chooseFace() (profile and character pictures upload
    // what it hands back); the old roster's direct household upload went with the roster.
    if (crop.resolve) {
      const done = crop.resolve; crop.resolve = null;
      done({ x: fx, y: fy, size: fs });
      closeCrop();
    }
  });
}

/** Close the face picker. Every way out (✕, a click outside, Esc, a lock) comes here, so a
 *  waiting chooseFace() always settles: null = closed without saving. */
function isCropOpen() { return !!dom['crop-backdrop'] && !dom['crop-backdrop'].classList.contains('hidden'); }
function closeCropModal() {
  const wasOpen = isCropOpen();
  if (dom['crop-backdrop']) dom['crop-backdrop'].classList.add('hidden');
  if (dom['crop-discard']) dom['crop-discard'].hidden = dom['crop-retry'].hidden = true;
  crop.file = null;
  const back = crop.returnFocus; crop.returnFocus = null;
  if (wasOpen && back && back.isConnected && typeof back.focus === 'function') {
    try { back.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
  const r = crop.resolve; crop.resolve = null;
  if (r) r(null);
}

/** Let the user place the face square on `file` (a Blob) and resolve to the crop fractions
 *  `{x, y, size}`, or null when they close the dialog. Nothing is uploaded. `hint` replaces the
 *  dialog's line under the title. `generated` (an AI picture) adds Discard and Try again, which
 *  resolve to 'discard' / 'retry'. */
function chooseFace(file, name, { hint = '', generated = false } = {}) {
  if (crop.resolve) { const r = crop.resolve; crop.resolve = null; r(null); }
  // Every caller lives in Settings: once it has closed (Esc, a lock, a profile switch) a late
  // answer - a generated picture arriving afterwards - opens nothing, on nobody's screen.
  if (!dom['botmanager-backdrop'] || dom['botmanager-backdrop'].classList.contains('hidden')) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    crop.resolve = resolve;
    openCropModal(file, name, hint, generated);
  });
}

// ===================== File Server =====================
// A single generic file glyph in currentColor — replaced the per-extension
// colour-emoji map (📦📕📝🎵💻💿🤖⚙️📄, once kept in sync with markdown.js's
// old _DOC_ICONS) on 2026-09-18. See markdown.js's expandDocDirectives for
// the fuller reasoning: the filename next to it already says the type.
function fileIcon() { return railIcon(RAIL_ICONS['viewer-file']); }

function openFileServer() {
  dom['botmanager-backdrop'].classList.add('hidden');
  dom['fileserver-backdrop'].classList.remove('hidden');
  renderFileServer();
}

async function renderFileServer() {
  const list = dom['fs-list'];
  list.replaceChildren();
  let files = [];
  // Upload only (a Basic profile): there is no list to read, so none is asked for.
  if (!sessionCan('files_read')) {
    list.append(el('div', { class: 'empty-list' }, [
      el('div', { class: 'empty-emoji' }, [railIcon(RAIL_ICONS.folder)]),
      el('p', { text: t('files.upload_only') }),
    ]));
    return;
  }
  try { files = (await api.files()).files || []; }
  catch (e) { toast(e.message, true); return; }

  if (!files.length) {
    list.append(el('div', { class: 'empty-list' }, [
      el('div', { class: 'empty-emoji' }, [railIcon(RAIL_ICONS.folder)]),
      el('p', { text: t('files.empty') }),
    ]));
    return;
  }

  // Group by local day, newest first (API already sorts created_at DESC).
  const groups = [];
  for (const f of files) {
    const key = dayKey(f.created_at);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) { g = { key, label: dayLabel(f.created_at), files: [] }; groups.push(g); }
    g.files.push(f);
  }

  // Every file of the list opens in the one viewer, and next/previous go through them.
  const rowImages = new Map();
  const openFile = (file) => {
    closeMenu();
    openGallery({ items: files.map((f) => fileViewerItem(f, rowImages.get(f.id))), index: files.indexOf(file) },
      { t, isVideoUrl, hidden: nimEnabled(), onHidden: () => toast(t('lightbox.nim_blocked')) });
  };

  groups.forEach((g, gi) => {
    // Count this group + all older groups for the wipe button.
    const olderCount = groups.slice(gi).reduce((n, x) => n + x.files.length, 0);
    // Cutoff = the newest timestamp in this group (inclusive wipe).
    const cutoff = g.files[0].created_at;
    const wipe = el('button', {
      class: 'fs-wipe-btn',
      title: t('files.wipe_title'),
      onclick: async () => {
        if (!await uiConfirm(t('files.wipe_confirm', { count: olderCount, day: g.label }), { danger: true })) return;
        try {
          const r = await api.wipeFiles(cutoff);
          toast(t('files.deleted', { count: r.deleted }));
          renderFileServer();
        } catch (e) { toast(e.message, true); }
      },
    }, iconLabel(RAIL_ICONS.trash, t('files.wipe_button', { count: olderCount })));
    list.append(el('div', { class: 'fs-day' }, [
      el('span', { class: 'fs-day-label', text: g.label }),
      wipe,
    ]));

    for (const f of g.files) {
      const mime = f.mime || '';
      const isImage = mime.startsWith('image/') && mime !== 'image/svg+xml';
      const isVideo = mime.startsWith('video/');
      const rawUrl = `/api/files/${f.id}/raw`;
      const dlUrl = `/api/files/${f.id}/download`;

      // No-Image Mode must download NOTHING image-like, so an image/video record
      // falls back to a file-type icon instead of building an <img>/<video> whose
      // src fetches on construction. Download links still work — NIM omits
      // pictures, it doesn't lock the drive.
      let thumb;
      if (isImage && !nimEnabled()) {
        const img = el('img', { src: rawUrl, alt: f.name, title: t('msg.open_picture'), loading: 'lazy' });
        rowImages.set(f.id, img);
        thumb = el('div', { class: 'fs-thumb' }, [setFullRes(img, rawUrl)]);
        thumb.style.cursor = 'zoom-in';
      } else if (isVideo && !nimEnabled()) {
        thumb = el('div', { class: 'fs-thumb' }, [el('video', { src: rawUrl, muted: '', playsinline: '', preload: 'metadata' })]);
        thumb.style.cursor = 'zoom-in';
      } else {
        thumb = el('div', { class: 'fs-thumb fs-thumb-icon' }, [fileIcon()]);
        thumb.style.cursor = 'pointer';
      }
      thumb.onclick = () => openFile(f);

      const actions = [el('button', { class: 'fs-act-btn', type: 'button', title: t('files.view'), 'aria-label': t('files.view'), onclick: () => openFile(f) }, [railIcon(RAIL_ICONS.eye)])];
      actions.push(el('a', { class: 'fs-act-btn', title: t('files.download'), 'aria-label': t('files.download'), href: dlUrl, download: f.name }, [railIcon(RAIL_ICONS['viewer-download'])]));
      actions.push(el('button', {
        class: 'fs-del-btn', title: t('files.delete'), 'aria-label': t('files.delete'),
        onclick: async () => {
          try { await api.deleteFile(f.id); renderFileServer(); }
          catch (e) { toast(e.message, true); }
        },
      }, [railIcon(RAIL_ICONS.trash)]));

      const row = el('div', { class: 'fs-row' }, [
        thumb,
        el('div', { class: 'fs-info' }, [
          el('div', { class: 'fs-name', text: f.name, title: f.name }),
          el('div', { class: 'fs-detail', text: `${fileSize(f.size)} · ${clockTime(f.created_at)}${mime ? ' · ' + mime : ''}` }),
        ]),
        el('div', { class: 'fs-actions' }, actions),
      ]);
      list.append(row);
    }
  });
}

/** One file of /api/files as the viewer's item. `raw` serves pictures, video and
 *  PDF inline; sound and text are read from the download address, which sends
 *  the bytes under the same rules. A record without a type goes by its name. */
function fileViewerItem(f, img) {
  const ext = /\.([a-z0-9]+)$/i.exec(f.name)?.[1].toLowerCase();
  const mime = (f.mime || EXT_MIME[ext] || '').split(';')[0].trim().toLowerCase();
  const rawUrl = `/api/files/${f.id}/raw`;
  const dlUrl = `/api/files/${f.id}/download`;
  const item = { src: dlUrl, downloadUrl: dlUrl, downloadName: f.name, mime, size: f.size, type: 'file' };
  const picture = mime.startsWith('image/') && mime !== 'image/svg+xml';
  if (picture || mime.startsWith('video/')) {
    if (nimEnabled()) return { ...item, note: t('viewer.nim_hidden') };
    item.src = rawUrl;
    item.type = picture ? 'image' : 'video';
    // The neighbour's preview, only when the row has loaded it.
    if (picture && img?.complete && img.naturalWidth) item.thumb = rawUrl;
    if (picture) item.info = { source: t('files.title') };
  } else if (mime === 'application/pdf') {
    // Open shows it in the browser's reader; Download still saves it, by name.
    item.src = item.downloadUrl = rawUrl;
    item.type = 'pdf';
  } else if (mime.startsWith('audio/')) {
    item.type = 'audio';
  } else if (mime.startsWith('text/') || /\.(txt|md|markdown|log|csv|json|ya?ml|xml|py|js|ts|sh|c|cpp|rs|go|java|html|css)$/i.test(f.name)) {
    const markdown = /\.(md|markdown)$/i.test(f.name) || mime.includes('markdown');
    item.type = 'view';
    item.render = () => textNode(dlUrl, { markdown, noMedia: mediaHidden(), noLocal: noLocalPaths() });
  }
  return item;
}

/** What a name says about its type, for a file that carries none. */
const EXT_MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  bmp: 'image/bmp', svg: 'image/svg+xml', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  ogv: 'video/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav',
  flac: 'audio/flac', aac: 'audio/aac', opus: 'audio/opus', pdf: 'application/pdf',
};

/** The eye on a document card opens the file in the viewer, like a File Server
 *  row. The card knows only an id and a label, so the download address is asked
 *  for one byte: its headers give the file's real name and size. */
function installDocPreview() {
  document.addEventListener('click', async (e) => {
    const link = e.target.closest?.('a.doc-preview-link');
    if (!link || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const id = link.getAttribute('href').split('/')[3];
    const asked = overlayGen;
    const r = await fetch(`/api/files/${id}/download`, { credentials: 'same-origin', headers: { Range: 'bytes=0-0' } });
    if (asked !== overlayGen) return;       // locked or signed out meanwhile
    const said = r.headers.get('content-disposition') || '';
    const utf8 = /filename\*=utf-8''([^;]+)/i.exec(said)?.[1];
    const name = utf8 ? decodeURIComponent(utf8) : /filename="([^"]*)"/i.exec(said)?.[1]
      || link.closest('.doc-card').querySelector('.doc-name').textContent;
    const size = Number(r.headers.get('content-range')?.split('/')[1]) || undefined;
    closeMenu();
    openGallery({ items: [fileViewerItem({ id, name, size })] },
      { t, isVideoUrl, hidden: nimEnabled(), onHidden: () => toast(t('lightbox.nim_blocked')) });
  });
}

async function uploadToFileServer(files) {
  let done = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const label = files.length > 1
      ? t('files.upload_progress_label', { index: i + 1, total: files.length, name: f.name })
      : f.name;
    try {
      // Live per-file progress. toast() resets its own auto-hide timer on every
      // call, so the bar stays visible for the whole (possibly long) upload.
      await api.uploadFile(f, (loaded, total) => {
        const pct = total ? Math.floor((loaded / total) * 100) : 0;
        toast(t('files.uploading', { name: label, percent: fmtPercent(pct) }));
      });
      done++;
    } catch (e) { toast(t('files.named_error', { name: f.name, error: e.message }), true); }
  }
  if (done) toast(t('files.uploaded', { count: done }));
  renderFileServer();
}

function wireFileServer() {
  dom['fs-chip'].addEventListener('click', openFileServer);
  dom['fs-close'].addEventListener('click', () => dom['fileserver-backdrop'].classList.add('hidden'));
  dom['fileserver-backdrop'].addEventListener('click', (e) => {
    if (e.target === dom['fileserver-backdrop']) dom['fileserver-backdrop'].classList.add('hidden');
  });
}

/** Make sure `state.auth.features` describes the session we are actually in.
 *
 *  The server discloses the optional-subsystem inventory only to a FULL
 *  session, so a locked landing gets `{}` — present, truthy, and empty. Every
 *  probe below reads it as "not disclosed" and asks the endpoint instead,
 *  which is right when the answer is genuinely unknown and wrong the moment
 *  the profile has since signed in: reboot() goes straight to startApp(),
 *  so nothing had re-read /api/auth/status and the stale `{}` survived.
 *
 *  One cheap request, and only when the inventory is missing or empty.
 *  Never throws — an unreachable status endpoint just leaves us probing, which
 *  is the old behaviour.
 */
async function ensureFeatures() {
  const f = state.auth.features;
  // The locked inventory is `{extensions: n}` since 2.3.4 — not empty, but
  // still not the full one (`tools` is in every full inventory).
  if (f && Object.keys(f).length && 'tools' in f) return;
  try {
    const s = await api.authStatus();
    if (s && s.features && Object.keys(s.features).length) state.auth.features = s.features;
  } catch { /* fall back to probing */ }
}

// ===================== DeepSeek Harness (dsh) =====================
// dsh ships no TUI, so this pane is not a PTY: it embeds the
// `dsh web` UI (loopback :3080, controlled as a systemd --user unit), offers the
// default-model switch (settings.yaml, hot-reloaded by dsh) and runs one-shot
// headless jobs whose final answer is shown in a short history. Full-session
// only — the pseudo-bot renders for Admins and every route 403s for anyone else.
let harnessOpen = false;
let harnessTab = 'ui';          // 'ui' | 'jobs'
let harnessTick = null;         // 1s repaint while a job runs (elapsed seconds)
let harnessBusy = false;        // a service op is in flight (buttons disabled)

function harnessServiceState() {
  const st = state.harness.status;
  if (!st) return 'unknown';
  if (st.installed === false) return 'not_installed';
  if (harnessBusy) return 'starting';
  if (st.healthy) return 'running';
  const a = st.unit && st.unit.active_state;
  if (a === 'activating') return 'starting';
  if (a === 'failed') return 'failed';
  return 'stopped';
}

// Where THIS browser can load the dsh Web UI from, or '' for nowhere. On the
// host: the loopback URL (dsh binds 127.0.0.1 only, on purpose). Anywhere else
// (a phone on the tailnet / LAN): only the operator's DISPATCH_HARNESS_REMOTE_URL
// — e.g. an HTTPS Tailscale Serve port — and never an http:// one under an
// https:// page (mixed content: the frame would be refused and draw nothing).
// '' makes the pane show its "host only" note; the Sessions and Headless-jobs
// tabs are API-backed and work from anywhere regardless.
function harnessFrameUrl() {
  const st = state.harness.status;
  const port = (st && st.port) || 3080;
  if (onHost()) return (st && st.url) || `http://127.0.0.1:${port}/`;
  const remote = st && st.remote_url;
  if (!remote || isMixedContent(window.location.href, remote)) return '';
  return remote;
}

async function refreshHarnessFeature() {
  if (!canAdmin()) { state.harnessEnabled = false; return; }   // host tools are an Admin surface
  if (state.auth.features && state.auth.features.harness === false) {
    state.harnessEnabled = false; return;
  }
  try {
    const st = await api.harnessStatus();
    state.harnessEnabled = true;
    applyHarnessStatus(st);
  } catch (e) {
    if (e.status === 404 || e.status === 403) state.harnessEnabled = false;
  }
  renderSidebar();
}

function applyHarnessStatus(st) {
  if (!st || typeof st !== 'object') return;
  state.harness.status = st;
  if (st.jobs) state.harness.jobs = st.jobs;
  if (st.sessions) state.harness.sessions = st.sessions;
  renderHarness();
}

function applyHarnessFrame(data) {
  if (data.jobs) state.harness.jobs = data.jobs;
  if (data.sessions) state.harness.sessions = data.sessions;
  if (data.service) state.harness.status = Object.assign({}, state.harness.status || {}, data.service);
  if (data.models && state.harness.status) state.harness.status.models = data.models;
  renderHarness();
}

function renderHarnessSessionPanel() {
  dom['tl-botname'].textContent = t('harness.name');
  dom['tl-model'].textContent = t('harness.session_panel_title');
  const wrap = dom['threads'];
  wrap.replaceChildren();
  wrap.append(el('div', { class: 'empty-list terminal-session-note' }, [
    el('div', { class: 'empty-emoji', text: 'dsh' }),
    el('p', { text: t('harness.session_panel_heading') }),
    el('p', { class: 'muted', text: t('harness.session_panel_body') }),
  ]));
}

/** Close whichever tool pane is open, whoever is about to open one.
 *
 *  The four panes are mutually exclusive — they share the same slot and the
 *  same z-index, so two painted at once means the later sibling wins and the
 *  other is invisible but still "open": its flag stays true, its polling keeps
 *  running, and state.selectedBotId names a pane you cannot see. Harness and
 *  StudioForge each closed only ONE of the other three, so Clients -> Harness
 *  and Mail -> Harness both stacked.
 *
 *  `except` keeps an opener from closing itself when it is already open, which
 *  is the re-entrant case (selectBot on the pane you are looking at).
 */
function closeToolPanes(except) {
  if (except !== 'tool') closeTool({ restore: false });
  if (harnessOpen && except !== 'harness' && !winPanes.has('harness')) closeHarnessView();
  if (studioforgeOpen && except !== 'studioforge' && !winPanes.has('studioforge')) closeStudioForgeView();
  if (mailOpen && except !== 'mail' && !winPanes.has('mail')) closeMailView();
  if (clientsOpen && except !== 'clients' && !winPanes.has('practice')) closeClientsView();
  if (extToolOpen && except !== 'exttool') closeExtToolView();
}

/** `win`: the pane is drawn inside its tool window (tools.js adapter): only the
 *  pane itself is shown; the chat, its selection and the thread list stay. */
function openHarnessView({ win = false } = {}) {
  // Already in its window: the full pane would stack on it (tool-full stuck).
  if (!win && winPanes.has('harness')) { showToolWindow(HARNESS_ID); return; }
  if (!state.harnessEnabled) return;
  if (win) winPanes.add('harness');
  else {
    closeToolPanes('harness');
    rememberPrev();   // before the selection changes: ✕ in a later tool lands here
    state.selectedBotId = HARNESS_ID;
  }
  harnessOpen = true;
  if (!win) { renderSidebar(); renderHarnessSessionPanel(); }
  dom['harness-view'].classList.remove('hidden');
  if (!win) { document.body.classList.add('tool-full'); if (isMobile()) navigate('chat'); }
  renderHarness();
  // Fresh facts on open (the WS only carries deltas).
  api.harnessStatus().then(applyHarnessStatus).catch(() => {});
}

function closeHarnessView() {
  harnessOpen = false;
  if (!winPanes.delete('harness')) document.body.classList.remove('tool-full');
  dom['harness-view'].classList.add('hidden');
  // Unload the frame: a hidden iframe keeps dsh's websocket + HMR stream alive.
  if (dom['harness-frame']) { dom['harness-frame'].classList.add('hidden'); dom['harness-frame'].removeAttribute('src'); }
  if (harnessTick) { clearInterval(harnessTick); harnessTick = null; }
  stopHarnessSessionPoll();
}

function setHarnessTab(tab) {
  harnessTab = (tab === 'jobs' || tab === 'sessions') ? tab : 'ui';
  const tabs = [['ui', 'harness-tab-ui', 'harness-pane-ui'],
                ['jobs', 'harness-tab-jobs', 'harness-pane-jobs'],
                ['sessions', 'harness-tab-sessions', 'harness-pane-sessions']];
  for (const [name, tabId, paneId] of tabs) {
    if (!dom[tabId] || !dom[paneId]) continue;
    const on = harnessTab === name;
    dom[tabId].classList.toggle('active', on);
    dom[tabId].setAttribute('aria-selected', on ? 'true' : 'false');
    dom[paneId].classList.toggle('hidden', !on);
  }
  if (harnessTab !== 'sessions') stopHarnessSessionPoll();
  renderHarness();
  if (harnessTab === 'jobs' && dom['harness-task']) dom['harness-task'].focus();
  if (harnessTab === 'sessions' && dom['harness-session-task']) dom['harness-session-task'].focus();
}

// Paints everything from state: bar (dot/label/buttons/model select), the
// UI pane (frame vs. note) and the jobs pane. Cheap; called on every change.
function renderHarness() {
  const st = state.harness.status;
  const svc = harnessServiceState();
  // Sidebar dot.
  const sd = railToolDot(HARNESS_ID);
  if (sd) sd.className = 'bot-status-dot terminal-sidedot harness-sidedot harness-' + svc;
  paintToolsGroupDot();
  if (!harnessOpen) return;
  const url = harnessFrameUrl();
  // Plain words; the address and port live in the pane's ⚙ settings only.
  if (dom['harness-subtitle']) dom['harness-subtitle'].textContent = t('harness.subtitle');
  if (dom['harness-open']) {
    if (url) dom['harness-open'].href = url; else dom['harness-open'].removeAttribute('href');
    dom['harness-open'].classList.toggle('hidden', !url || svc !== 'running');
  }
  // Bar.
  if (dom['harness-dot']) dom['harness-dot'].className = 'terminal-dot harness-' + svc;
  if (dom['harness-status-label']) dom['harness-status-label'].textContent = t('harness.state_' + svc);
  const running = svc === 'running';
  const installed = !(st && st.installed === false);
  if (dom['harness-start']) dom['harness-start'].disabled = harnessBusy || running || !installed;
  if (dom['harness-stop']) dom['harness-stop'].disabled = harnessBusy || !running;
  if (dom['harness-restart']) dom['harness-restart'].disabled = harnessBusy || !installed;
  renderHarnessModelSelect();
  // UI pane: frame when reachable + running; otherwise an explanatory note.
  const frame = dom['harness-frame'], note = dom['harness-note'];
  if (frame && note) {
    let noteKey = null;
    if (!installed) noteKey = 'not_installed';
    else if (!url) noteKey = 'remote';
    else if (!running) noteKey = 'stopped';
    if (noteKey) {
      if (!frame.classList.contains('hidden')) { frame.classList.add('hidden'); frame.removeAttribute('src'); }
      dom['harness-note-text'].textContent = t(`harness.${noteKey}_text`);
      dom['harness-note-hint'].textContent = t(`harness.${noteKey}_hint`);
      note.classList.remove('hidden');
    } else {
      note.classList.add('hidden');
      if (harnessTab === 'ui') {
        if (frame.getAttribute('src') !== url) frame.setAttribute('src', url);
        frame.classList.remove('hidden');
      }
    }
  }
  renderHarnessJobs();
  renderHarnessSessions();
}

function renderHarnessModelSelect() {
  const sel = dom['harness-model'];
  if (!sel) return;
  const models = state.harness.status && state.harness.status.models;
  const cur = models && models.current;
  const curKey = cur ? `${cur.provider} ${cur.model}` : '';
  sel.replaceChildren();
  if (!models || !Array.isArray(models.providers)) { sel.disabled = true; return; }
  let matched = false;
  let hasStudioForge = false;   // scrub-ok: public project, article live on laserlloyd.com
  for (const pr of models.providers) {
    if (!pr || !Array.isArray(pr.models) || !pr.models.length) continue;
    // The house LLM server gets a ★ — and it unhides the docs link below.
    const sf = /studioforge/i.test(`${pr.name || ''} ${pr.id || ''}`);   // scrub-ok: public project name
    if (sf) hasStudioForge = true;
    const grp = el('optgroup', { label: `${sf ? '★ ' : ''}${pr.name || pr.id}` });
    for (const m of pr.models) {
      const key = `${pr.id} ${m.id}`;
      // Live state from the server's /models decoration (StudioForge / LM
      // Studio dialect): ● resident now, ◌ mid-load. No badge = cold, and
      // picking it is legitimate — the first request just pays the load.
      const badge = m.state === 'loaded' ? ' ●' : m.state === 'loading' ? ' ◌' : '';
      const label = m.name && m.name !== m.id ? m.name : m.id;
      const opt = el('option', { value: key, text: `${label}${badge}` });
      opt.title = `${pr.id} / ${m.id}`
        + (m.state === 'loaded' ? ` — ${t('harness.model_loaded')}${m.ctx ? ` (ctx ${m.ctx.toLocaleString()})` : ''}`
          : m.state === 'loading' ? ` — ${t('harness.model_loading')}` : '');
      if (key === curKey) { opt.selected = true; matched = true; }
      grp.append(opt);
    }
    sel.append(grp);
  }
  if (dom['harness-sf-link']) dom['harness-sf-link'].hidden = !hasStudioForge;
  // A current default that is not in any catalog (hand-edited settings) still
  // shows up, so the picker never lies about what dsh will use.
  if (cur && !matched) {
    const opt = el('option', { value: curKey, text: `${cur.provider} / ${cur.model}` });
    opt.selected = true; sel.prepend(opt);
  }
  sel.disabled = harnessBusy || !sel.options.length;
}

function fmtHarnessWhen(ts) {
  if (!ts) return '';
  try { return new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}

function harnessJobLabel(j) {
  const secs = j.duration_s != null ? Math.round(j.duration_s) : 0;
  switch (j.state) {
    case 'running': return t('harness.job_running', { secs });
    case 'done': return t('harness.job_done', { secs });
    case 'failed': return t('harness.job_failed', { code: j.exit_code, secs });
    case 'cancelled': return t('harness.job_cancelled');
    case 'timeout': return t('harness.job_timeout');
    default: return t('harness.job_queued');
  }
}

// The jobs ledger from the server holds summaries (no bodies); bodies for the
// visible history are fetched lazily and cached per job id.
const harnessJobBodies = new Map();
let harnessJobFetch = null;

function renderHarnessJobs() {
  const wrap = dom['harness-jobs'];
  if (!wrap || harnessTab !== 'jobs') return;
  const jobs = state.harness.jobs || { running: false, history: [] };
  const running = !!jobs.running;
  if (dom['harness-run']) dom['harness-run'].disabled = running;
  if (dom['harness-cancel']) dom['harness-cancel'].classList.toggle('hidden', !running);
  if (dom['harness-task']) dom['harness-task'].disabled = running;
  if (dom['harness-cwd']) dom['harness-cwd'].disabled = running;
  // Elapsed-seconds ticker while something runs.
  if (running && !harnessTick) {
    harnessTick = setInterval(() => {
      if (harnessOpen && harnessTab === 'jobs') renderHarnessJobs();
      else if (harnessTick) { clearInterval(harnessTick); harnessTick = null; }
    }, 1000);
  }
  if (!running && harnessTick) { clearInterval(harnessTick); harnessTick = null; }
  const list = jobs.history || [];
  wrap.replaceChildren();
  if (!list.length) {
    wrap.append(el('div', { class: 'empty-list' }, [el('p', { class: 'muted', text: t('harness.job_empty') })]));
    return;
  }
  // Fetch bodies for finished jobs we have not seen yet (one request).
  const missing = list.filter((j) => j.state !== 'running' && j.state !== 'queued' && !harnessJobBodies.has(j.id));
  if (missing.length && !harnessJobFetch) {
    harnessJobFetch = api.harnessJobs().then((r) => {
      for (const j of (r.jobs || [])) if (j.state !== 'running' && j.state !== 'queued') harnessJobBodies.set(j.id, j);
    }).catch(() => {}).finally(() => { harnessJobFetch = null; if (harnessOpen) renderHarnessJobs(); });
  }
  for (const j of list) {
    // Elapsed for a running job is computed client-side from started_at.
    const view = Object.assign({}, j);
    if (j.state === 'running' && j.started_at) view.duration_s = Math.max(0, Date.now() / 1000 - j.started_at);
    const body = harnessJobBodies.get(j.id);
    const dotCls = j.state === 'running' ? 'harness-running'
      : j.state === 'done' ? 'running'
      : (j.state === 'failed' || j.state === 'timeout') ? 'harness-failed' : 'stopped';
    const card = el('div', { class: 'harness-job harness-job-' + j.state });
    card.append(el('div', { class: 'harness-job-head' }, [
      el('span', { class: 'terminal-dot ' + dotCls }),
      el('span', { class: 'harness-job-state', text: harnessJobLabel(view) }),
      el('span', { class: 'harness-job-cwd', text: t('harness.job_cwd', { cwd: shortHome(j.cwd) }) }),
      el('span', { class: 'harness-job-when', text: fmtHarnessWhen(j.started_at) }),
    ]));
    card.append(el('div', { class: 'harness-job-task', text: j.task }));
    if (body) {
      const out = (body.output || '').trim();
      const outEl = el('div', { class: 'harness-job-out markdown-body' + (out ? '' : ' empty') });
      // noMedia like every other renderMarkdown call site (messageEl, the sub
      // bubble, the streaming painter). This one was missed, so a dsh answer
      // containing an image built a real <img> and fetched it on a No-Image
      // device — the one surface where the source-strip chokepoint was bypassed.
      if (out) { setHTML(outEl, renderMarkdown(out, { noMedia: mediaHidden(), noLocal: noLocalPaths() })); enhanceContent(outEl, { noLocal: noLocalPaths() }); }
      else outEl.textContent = '(no output)';
      card.append(outEl);
      if ((body.error || '').trim()) {
        card.append(el('details', { class: 'harness-job-err' }, [
          el('summary', { text: t('harness.job_show_stderr') }),
          el('pre', { text: body.error.trim().slice(-4000) }),
        ]));
      }
    }
    wrap.append(card);
  }
}

function shortHome(p) {
  if (!p) return '~';
  const dshHome = state.harness.status && state.harness.status.home;
  const home = dshHome ? dshHome.replace(/[/\\]\.dsh$/, '') : null;
  if (home && p.startsWith(home)) return '~' + p.slice(home.length) || '~';
  return p;
}

async function harnessServiceAction(action) {
  if (harnessBusy) return;
  harnessBusy = true; renderHarness();
  try {
    const st = await api.harnessAction(action);
    harnessBusy = false;
    applyHarnessStatus(Object.assign({}, state.harness.status || {}, st));
    toast(t('harness.toast_' + (action === 'start' ? 'started' : action === 'stop' ? 'stopped' : 'restarted')));
  } catch (e) {
    harnessBusy = false;
    toast(cleanErr(e), true);
    api.harnessStatus().then(applyHarnessStatus).catch(() => {});
  }
}

async function harnessSaveModel() {
  const sel = dom['harness-model'];
  if (!sel || !sel.value) return;
  const [provider, model] = sel.value.split(' ');
  try {
    const r = await api.harnessSetModel(provider, model);
    if (state.harness.status) state.harness.status.models = r.models;
    toast(t('harness.model_saved', { model }));
  } catch (e) {
    toast(cleanErr(e), true);
  }
  renderHarness();
}

async function harnessSubmitJob(ev) {
  if (ev) ev.preventDefault();
  const task = (dom['harness-task'].value || '').trim();
  if (!task) { dom['harness-task'].focus(); return; }
  const cwd = (dom['harness-cwd'].value || '').trim();
  try {
    await api.harnessSubmitJob(task, cwd || null);
    dom['harness-task'].value = '';
    toast(t('harness.toast_job_started'));
    // The server broadcasts harness_state on start; pull once too in case the
    // socket is mid-reconnect.
    api.harnessStatus().then(applyHarnessStatus).catch(() => {});
  } catch (e) {
    toast(e.status === 409 ? t('harness.job_busy') : cleanErr(e), true);
  }
}

async function harnessCancelJob() {
  try { await api.harnessCancelJob(); toast(t('harness.toast_job_cancelled')); }
  catch (e) { toast(cleanErr(e), true); }
}

// ===================== DeepSeek Harness — live sessions =====================
// The Jobs tab runs ONE task and only shows the answer once it has ended. This
// tab runs several at once and shows them WHILE they work: dsh writes its
// session log incrementally and the server projects that into a small event
// stream (tool calls, tool results, assistant text, step boundaries), which
// this pane polls for whichever session you have open. Polling with `after=<n>`
// ships only what is new, so an open session costs a few hundred bytes a second.
//
// Stopping is the only correction dsh offers — there is no resume and no
// mid-flight steering — so Stop kills the process and the row leaves the list.
// A session that finishes on its own stays until Clear, so the last thing it
// said is still readable.
let harnessSessionId = null;      // the session whose live log is expanded
let harnessSessionEvents = [];
let harnessSessionNext = 0;
let harnessSessionTimer = null;   // in-flight poll (setTimeout chain)
let harnessSessionTick = null;    // 1s elapsed-time repaint while any is live
let harnessSessionBusy = false;   // a launch is in flight

function stopHarnessSessionPoll() {
  if (harnessSessionTimer) { clearTimeout(harnessSessionTimer); harnessSessionTimer = null; }
  if (harnessSessionTick) { clearInterval(harnessSessionTick); harnessSessionTick = null; }
  // Clearing the timers is not enough: a request already in flight re-arms
  // from its own callback, and the only thing those callbacks check is whether
  // harnessSessionId still matches. Nulling it is what makes the stop stick.
  harnessSessionId = null;
}

// State labels reuse the service-state and job keys — 'running' and 'finished'
// already have translated strings, and inventing a parallel set would be eight
// more keys per language for no new meaning.
function harnessSessionLabel(s) {
  const secs = s.duration_s != null ? Math.round(s.duration_s) : 0;
  switch (s.state) {
    case 'starting': return t('harness.state_starting');
    case 'running': return t('harness.job_running', { secs });
    case 'stopping': return t('harness.state_stopped');
    case 'exited': return t('harness.job_done', { secs });
    case 'failed': return t('harness.job_failed', { code: s.exit_code, secs });
    case 'stopped': return t('harness.state_stopped');
    default: return t('harness.state_unknown');
  }
}

// The optional per-session model. Empty means "whatever the Model select says".
// The server applies a chosen one through a per-session scratch DSH_HOME, so it
// never rewrites the shared settings.yaml.
function renderHarnessSessionModelSelect() {
  const sel = dom['harness-session-model'];
  if (!sel) return;
  const keep = sel.value;
  const models = state.harness.status && state.harness.status.models;
  sel.replaceChildren();
  sel.append(el('option', { value: '', text: t('harness.session_model_default') }));
  if (models && Array.isArray(models.providers)) {
    for (const pr of models.providers) {
      if (!pr || !Array.isArray(pr.models) || !pr.models.length) continue;
      const grp = el('optgroup', { label: pr.name || pr.id });
      for (const m of pr.models) {
        grp.append(el('option', {
          value: `${pr.id}/${m.id}`,
          text: (m.name && m.name !== m.id) ? m.name : m.id,
        }));
      }
      sel.append(grp);
    }
  }
  if (keep) sel.value = keep;
}

function sessionEventEl(ev) {
  switch (ev.k) {
    case 'tool':
      return el('div', { class: 'hs-ev hs-tool' }, [
        el('span', { class: 'hs-ev-tag' }, [railIcon(RAIL_ICONS.tools), document.createTextNode(` ${ev.name}`)]),
        el('span', { class: 'hs-ev-text', text: ev.args || '' }),
      ]);
    case 'result':
      return el('div', { class: 'hs-ev ' + (ev.ok ? 'hs-ok' : 'hs-err') }, [
        el('span', { class: 'hs-ev-tag', text: ev.ok ? '↳ ok' : '↳ error' }),
        el('span', { class: 'hs-ev-text', text: ev.text || '' }),
      ]);
    case 'say':
      return el('div', { class: 'hs-ev hs-say', text: ev.text });
    case 'step':
      return el('div', { class: 'hs-ev hs-step' }, [spriteIcon('chevron-right', 12), ` step ${ev.step}`]);
    case 'end':
      return el('div', { class: 'hs-ev hs-end', text: `— ${ev.reason}` });
    case 'model':
      return el('div', { class: 'hs-ev hs-model', text: `${ev.provider} / ${ev.model}` });
    default:
      return null;      // title/user are already on the card
  }
}

function harnessSessionCard(s) {
  const live = s.state === 'running' || s.state === 'starting';
  const dotCls = live ? 'harness-running'
    : s.state === 'failed' ? 'harness-failed' : 'stopped';
  const card = el('div', { class: 'harness-job harness-session harness-session-' + s.state });
  card.append(el('div', { class: 'harness-job-head' }, [
    el('span', { class: 'terminal-dot ' + dotCls }),
    el('span', { class: 'harness-job-state', text: harnessSessionLabel(s) }),
    el('span', { class: 'harness-job-cwd', text: t('harness.job_cwd', { cwd: shortHome(s.cwd) }) }),
    el('span', { class: 'harness-job-when', text: fmtHarnessWhen(s.started_at) }),
  ]));
  card.append(el('div', { class: 'harness-job-task', text: s.title || s.task }));
  const actions = el('div', { class: 'harness-session-actions' });
  if (s.active) {
    const stop = el('button', { class: 'btn-secondary danger-text', type: 'button' }, [spriteIcon('square', 14), ` ${t('harness.stop')}`]);
    stop.addEventListener('click', () => harnessStopSession(s.id));
    actions.append(stop);
  } else {
    const clear = el('button', { class: 'btn-secondary', type: 'button', text: t('common.close') });
    clear.addEventListener('click', () => harnessClearSession(s.id));
    actions.append(clear);
  }
  const open = el('button', { class: 'btn-secondary', type: 'button', text: t('harness.session_open') });
  open.addEventListener('click', () => harnessOpenSession(s.id));
  actions.append(open);
  card.append(actions);
  if (harnessSessionId === s.id) {
    const log = el('div', { class: 'harness-job-out harness-session-log' });
    if (!harnessSessionEvents.length) {
      log.append(el('div', { class: 'muted', text: t('harness.session_waiting') }));
    } else {
      for (const ev of harnessSessionEvents) {
        const row = sessionEventEl(ev);
        if (row) log.append(row);
      }
    }
    card.append(log);
  }
  return card;
}

function renderHarnessSessions() {
  const wrap = dom['harness-sessions'];
  if (!wrap || harnessTab !== 'sessions') return;
  renderHarnessSessionModelSelect();
  const box = state.harness.sessions || { sessions: [], running: 0, limit: 4 };
  const list = box.sessions || [];
  const full = box.running >= box.limit;
  if (dom['harness-session-run']) dom['harness-session-run'].disabled = harnessSessionBusy || full;
  for (const id of ['harness-session-task', 'harness-session-cwd', 'harness-session-model']) {
    if (dom[id]) dom[id].disabled = harnessSessionBusy;
  }
  // Elapsed seconds tick while anything is live; the timer also dies with the
  // pane so a closed tab is not polling forever.
  const anyLive = list.some((s) => s.active);
  if (anyLive && !harnessSessionTick) {
    harnessSessionTick = setInterval(() => {
      if (harnessOpen && harnessTab === 'sessions') renderHarnessSessions();
      else stopHarnessSessionPoll();
    }, 1000);
  }
  if (!anyLive && harnessSessionTick) { clearInterval(harnessSessionTick); harnessSessionTick = null; }
  wrap.replaceChildren();
  if (!list.length) {
    wrap.append(el('div', { class: 'empty-list' }, [
      el('p', { class: 'muted', text: t('harness.session_empty') }),
    ]));
    return;
  }
  for (const s of list) wrap.append(harnessSessionCard(s));
}

function harnessOpenSession(id) {
  if (harnessSessionId === id) {          // clicking Open again collapses it
    harnessSessionId = null;
    stopHarnessSessionPoll();
    renderHarnessSessions();
    return;
  }
  harnessSessionId = id;
  harnessSessionEvents = [];
  harnessSessionNext = 0;
  stopHarnessSessionPoll();
  renderHarnessSessions();
  harnessSessionPoll();
}

function harnessSessionPoll() {
  const id = harnessSessionId;
  if (!id) return;
  api.harnessSession(id, harnessSessionNext).then((d) => {
    if (harnessSessionId !== id) return;
    if (!harnessOpen) return;          // pane closed while this was in flight
    if (Array.isArray(d.events) && d.events.length) {
      harnessSessionEvents = harnessSessionEvents.concat(d.events).slice(-500);
      harnessSessionNext = d.next || harnessSessionNext;
    }
    renderHarnessSessions();
    harnessSessionTimer = d.active ? setTimeout(harnessSessionPoll, 1000) : null;
  }).catch((e) => {
    if (harnessSessionId !== id) return;
    if (!harnessOpen) return;          // pane closed while this was in flight
    // 403 alongside 404: a profile that may not use the harness gets a refusal from every
    // harness route, and retrying it every 2s for the rest of the session is exactly the
    // loop the Clients poll had.
    // Both are terminal for this session, and both are worth SHOWING rather
    // than leaving the card spinning on a request that will never succeed.
    if (e && (e.status === 404 || e.status === 403)) {
      harnessSessionId = null;
      harnessSessionTimer = null;
      renderHarnessSessions();
      return;
    }
    harnessSessionTimer = setTimeout(harnessSessionPoll, 2000);
  });
}

async function harnessLaunchSession(ev) {
  if (ev) ev.preventDefault();
  if (harnessSessionBusy) return;
  const task = (dom['harness-session-task'].value || '').trim();
  if (!task) { dom['harness-session-task'].focus(); return; }
  const cwd = (dom['harness-session-cwd'].value || '').trim();
  const model = (dom['harness-session-model'].value || '').trim();
  harnessSessionBusy = true;
  renderHarnessSessions();
  try {
    const s = await api.harnessSessionLaunch(task, cwd || null, model || null);
    dom['harness-session-task'].value = '';
    harnessSessionBusy = false;
    toast(t('harness.session_launched'));
    if (s && s.id) harnessOpenSession(s.id);
  } catch (e) {
    harnessSessionBusy = false;
    toast(e.status === 409 ? t('harness.session_busy') : cleanErr(e), true);
  }
  refreshHarnessSessions();
  renderHarnessSessions();
}

// The server broadcasts on every launch/stop/finish, but a socket mid-reconnect
// would miss it — so an action always pulls the list once too.
function refreshHarnessSessions() {
  api.harnessSessions().then((d) => {
    state.harness.sessions = d;
    renderHarness();
  }).catch(() => {});
}

async function harnessStopSession(id) {
  if (harnessSessionBusy) return;
  harnessSessionBusy = true;
  renderHarnessSessions();
  try {
    await api.harnessSessionStop(id);
    if (harnessSessionId === id) { harnessSessionId = null; stopHarnessSessionPoll(); }
    toast(t('harness.session_stopped'));
  } catch (e) {
    toast(cleanErr(e), true);
  }
  harnessSessionBusy = false;
  refreshHarnessSessions();
  renderHarnessSessions();
}

async function harnessClearSession(id) {
  try {
    await api.harnessSessionDismiss(id);
    if (harnessSessionId === id) { harnessSessionId = null; stopHarnessSessionPoll(); }
    toast(t('harness.session_cleared'));
  } catch (e) {
    toast(cleanErr(e), true);
  }
  refreshHarnessSessions();
  renderHarnessSessions();
}

function wireHarnessView() {
  if (!dom['harness-view']) return;
  dom['harness-back'].addEventListener('click', () => leaveToolPanes());
  dom['harness-tab-ui'].addEventListener('click', () => setHarnessTab('ui'));
  dom['harness-tab-jobs'].addEventListener('click', () => setHarnessTab('jobs'));
  dom['harness-tab-sessions'].addEventListener('click', () => setHarnessTab('sessions'));
  dom['harness-start'].addEventListener('click', () => harnessServiceAction('start'));
  dom['harness-stop'].addEventListener('click', () => harnessServiceAction('stop'));
  dom['harness-restart'].addEventListener('click', () => harnessServiceAction('restart'));
  dom['harness-model'].addEventListener('change', harnessSaveModel);
  dom['harness-job-form'].addEventListener('submit', harnessSubmitJob);
  dom['harness-cancel'].addEventListener('click', harnessCancelJob);
  // Ctrl/Cmd+Enter submits from the textarea.
  dom['harness-task'].addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); harnessSubmitJob(); }
  });
  dom['harness-session-form'].addEventListener('submit', harnessLaunchSession);
  dom['harness-session-task'].addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); harnessLaunchSession(); }
  });
}

// ===================== StudioForge control panel =====================
// The LLM rig's own web UI, embedded. DisPatch manages nothing here: the rig is
// a separate machine, so there is no service control, no jobs pane and no
// credential — a frame, a link and two reachability facts.
//
// There are TWO reachability questions and they have different answers. The
// server's (/api/studioforge/status) says the panel is up at all. The client's
// says whether THIS device can get to it, which depends on the device being on
// the rig's network — a phone on mobile data cannot, while the host can. Only
// the client's answer decides whether the frame is worth loading, and it cannot
// be guessed from the hostname. It also cannot be read off the iframe: `onload`
// fires for the browser's own error page too, and the document is cross-origin
// and unreadable. So we probe with fetch() first and only then set src.
//
// Deliberately NOT built: a reverse proxy or a socket relay. Framed, the viewer
// must already be able to reach the rig; proxied, every device on the LAN port
// and everything behind the Tailscale-Serve front door would inherit admin on a
// panel that has no password of its own.
let studioforgeOpen = false;
let studioforgeProbing = false;

/** Would the browser refuse this URL purely because of how DisPatch itself was
 *  loaded? An HTTPS document may not embed — or even fetch — an http:// origin.
 *
 *  This is THE failure mode over Tailscale and it used to be invisible.
 *  Tailscale Serve fronts DisPatch over HTTPS on a tailnet name while the rig is
 *  configured as a bare http:// address, so the iframe is blocked as mixed
 *  content and the pane drew an empty rectangle. Reached over plain http on
 *  the LAN the very same build works, which is exactly why it reads as
 *  "typically does not load over Tailscale".
 *
 *  Checked BEFORE the network probe because no probe can see it: the browser
 *  blocks mixed content at the fetch layer and a no-cors fetch still resolves
 *  (see probeStudioForgeFromClient), so the request "succeeds" having fetched
 *  nothing. */
function studioforgeInsecure(url) {
  return isMixedContent(window.location.href, url);
}

/** The panel address for THIS browser: DISPATCH_STUDIOFORGE_URL on the host,
 *  and off it DISPATCH_STUDIOFORGE_REMOTE_URL when the operator gave one (an
 *  HTTPS Tailscale Serve port, so the tailnet front door is not refused it as
 *  mixed content), else the same address — whose note says why it cannot. */
function studioforgeUrl() {
  const st = state.studioforge.status;
  if (!st) return '';
  if (!onHost() && st.remote_url) return st.remote_url;
  return st.url || '';
}

function studioforgeState() {
  const st = state.studioforge.status;
  if (!st) return 'unknown';
  // Ahead of `checking`: a scheme mismatch is a certainty, not a measurement,
  // so there is nothing to wait for and no point spinning.
  const url = studioforgeUrl();
  if (url && studioforgeInsecure(url)) return 'insecure';
  if (studioforgeProbing) return 'checking';
  if (st.reachable === false) return 'down';
  if (state.studioforge.clientReachable === false) return 'unreachable';
  // Reachable, but it will not be framed. Distinct from 'up' because it is a
  // permanent property of the panel, not a network condition — and it is the
  // state the panel has ALWAYS been in (StudioForge sends X-Frame-Options:
  // DENY), which is why the embedded pane only ever drew an empty rectangle.
  if (st.framable === false) return 'blocked';
  return 'up';
}

async function refreshStudioForgeFeature() {
  if (!canAdmin()) { state.studioforgeEnabled = false; return; }   // host tools are an Admin surface
  if (state.auth.features && state.auth.features.studioforge === false) {
    state.studioforgeEnabled = false; return;
  }
  try {
    const st = await api.studioforgeStatus();
    state.studioforgeEnabled = true;
    applyStudioForgeStatus(st);
  } catch (e) {
    // 404 = the feature is off or has no address configured; 403 = this profile may
    // not use it. Either way there is nothing to show and no reason to retry.
    if (e.status === 404 || e.status === 403) state.studioforgeEnabled = false;
  }
  renderSidebar();
}

function applyStudioForgeStatus(st) {
  if (!st || typeof st !== 'object') return;
  state.studioforge.status = st;
  renderStudioForge();
}

function renderStudioForgeSessionPanel() {
  dom['tl-botname'].textContent = t('studioforge.name');
  dom['tl-model'].textContent = t('studioforge.session_panel_title');
  const wrap = dom['threads'];
  wrap.replaceChildren();
  wrap.append(el('div', { class: 'empty-list terminal-session-note' }, [
    el('div', { class: 'empty-emoji', text: 'SF' }),
    el('p', { text: t('studioforge.session_panel_heading') }),
    el('p', { class: 'muted', text: t('studioforge.session_panel_body') }),
  ]));
}

function openStudioForgeView({ win = false } = {}) {
  // Already in its window: the full pane would stack on it (tool-full stuck).
  if (!win && winPanes.has('studioforge')) { showToolWindow(STUDIOFORGE_ID); return; }
  if (!state.studioforgeEnabled) return;
  if (win) winPanes.add('studioforge');
  else {
    closeToolPanes('studioforge');
    rememberPrev();   // before the selection changes: ✕ in a later tool lands here
    state.selectedBotId = STUDIOFORGE_ID;
  }
  studioforgeOpen = true;
  if (!win) { renderSidebar(); renderStudioForgeSessionPanel(); }
  dom['studioforge-view'].classList.remove('hidden');
  if (!win) { document.body.classList.add('tool-full'); if (isMobile()) navigate('chat'); }
  renderStudioForge();
  api.studioforgeStatus().then((st) => {
    applyStudioForgeStatus(st);
    probeStudioForgeFromClient();
  }).catch(() => {});
}

function closeStudioForgeView() {
  studioforgeOpen = false;
  if (!winPanes.delete('studioforge')) document.body.classList.remove('tool-full');
  dom['studioforge-view'].classList.add('hidden');
  // Unload the frame: the panel holds a live socket.io telemetry stream, and a
  // hidden iframe would keep it (and the rig's per-view session) alive.
  const f = dom['studioforge-frame'];
  if (f) { f.classList.add('hidden'); f.removeAttribute('src'); }
}

// Can THIS browser reach the panel? A no-cors GET tells us nothing about the
// response body — that is fine, we only want "did the request go out, or did
// the network refuse it". Short timeout so a black-holed address does not
// leave the pane spinning.
//
// KNOWN LIMIT, and the reason for the guard below: a no-cors fetch yields an
// OPAQUE response, and an opaque response RESOLVES in cases where nothing was
// actually retrieved. Measured on this build: from an https:// origin, a
// no-cors fetch of the http:// rig resolves while DevTools logs the request as
// blocked mixed content (net::ERR_ABORTED). Trusting it set clientReachable =
// true, every note branch was skipped, and the blocked iframe painted an empty
// box. So the scheme case is decided before we get here and the probe is not
// run at all; what remains is a genuine network question.
async function probeStudioForgeFromClient() {
  const st = state.studioforge.status;
  const url = studioforgeUrl();
  if (!url) return;
  // Nothing to measure: the browser will refuse this URL whatever the network
  // says, and a probe would answer "fine" (see above).
  if (studioforgeInsecure(url)) { state.studioforge.clientReachable = null; renderStudioForge(); return; }
  studioforgeProbing = true;
  renderStudioForge();
  let ok = false;
  try {
    await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(5000) });
    ok = true;
  } catch (e) {
    ok = false;
  }
  studioforgeProbing = false;
  // The user may have left the pane while the probe was in flight.
  state.studioforge.clientReachable = ok;
  renderStudioForge();
}

function renderStudioForge() {
  const st = state.studioforge.status;
  const sv = studioforgeState();
  const sd = railToolDot(STUDIOFORGE_ID);
  if (sd) sd.className = 'bot-status-dot terminal-sidedot studioforge-sidedot studioforge-' + sv;
  paintToolsGroupDot();
  if (!studioforgeOpen) return;
  const url = studioforgeUrl();
  if (dom['studioforge-dot']) dom['studioforge-dot'].className = 'terminal-dot studioforge-' + sv;
  if (dom['studioforge-status-label']) dom['studioforge-status-label'].textContent = t('studioforge.state_' + sv);
  // The address is shown, not hidden: it is the one fact an operator needs when
  // the frame will not load, and this pane is Admin-only anyway.
  if (dom['studioforge-url']) dom['studioforge-url'].textContent = url;
  if (dom['studioforge-open']) {
    if (url) dom['studioforge-open'].href = url; else dom['studioforge-open'].removeAttribute('href');
    dom['studioforge-open'].classList.toggle('hidden', !url);
  }
  const frame = dom['studioforge-frame'], note = dom['studioforge-note'];
  if (!frame || !note) return;
  let noteKey = null;
  if (!url) noteKey = 'unconfigured';
  // First, because it is the only one that is certain rather than measured,
  // and because every other branch below would misdiagnose it: the server can
  // reach the rig (it is on the same tailnet over plain http), the client
  // probe resolves, `framable` may well be true — and the frame is still
  // refused, by this page's own origin.
  else if (sv === 'insecure') noteKey = 'insecure';
  else if (sv === 'checking') noteKey = 'checking';
  // Server first: if DisPatch's own host cannot reach the panel either, the rig
  // is down — a stronger and more useful signal than "this device can't". The
  // client-network answer is only the right one when the server CAN reach it.
  else if (st && st.reachable === false) noteKey = 'down';
  else if (state.studioforge.clientReachable === false) noteKey = 'unreachable';
  // Last, because it is the least urgent of the four: the panel is up and this
  // device can reach it — only the frame is refused, and the ↗ link above works.
  else if (st && st.framable === false) noteKey = 'blocked';
  if (noteKey) {
    if (!frame.classList.contains('hidden')) { frame.classList.add('hidden'); frame.removeAttribute('src'); }
    dom['studioforge-note-text'].textContent = t(`studioforge.${noteKey}_text`);
    dom['studioforge-note-hint'].textContent = t(`studioforge.${noteKey}_hint`);
    note.classList.remove('hidden');
  } else {
    note.classList.add('hidden');
    // sandbox/referrerpolicy are already on the element in the markup — set
    // BEFORE src, which is the whole point of not writing src there too.
    if (frame.getAttribute('src') !== url) frame.setAttribute('src', url);
    frame.classList.remove('hidden');
  }
}

function wireStudioForgeView() {
  if (!dom['studioforge-view']) return;
  dom['studioforge-back'].addEventListener('click', () => leaveToolPanes());
}

// ===================== Emails tab (MailForge dashboard) =====================
// See backend/app/mailforge_bridge.py for why this is an iframe pointed at
// MailForge's own launch URL rather than a same-origin reverse proxy.
let mailOpen = false;

async function refreshMailFeature() {
  if (!canAdmin()) { state.mailEnabled = false; return; }   // host tools are an Admin surface
  if (state.auth.features && state.auth.features.mail === false) {
    state.mailEnabled = false; return;
  }
  try {
    await api.mailStatus();
    state.mailEnabled = true;
  } catch (e) {
    if (e.status === 404 || e.status === 403) state.mailEnabled = false;
  }
  renderSidebar();
}

function renderMailSessionPanel() {
  dom['tl-botname'].textContent = t('mail.name');
  dom['tl-model'].textContent = t('mail.session_panel_title');
  const wrap = dom['threads'];
  wrap.replaceChildren();
  wrap.append(el('div', { class: 'empty-list terminal-session-note' }, [
    el('div', { class: 'empty-emoji' }, [spriteIcon('mail', 60)]),
    el('p', { text: t('mail.session_panel_heading') }),
    el('p', { class: 'muted', text: t('mail.session_panel_body') }),
  ]));
}

function openMailView({ win = false } = {}) {
  // Already in its window: the full pane would stack on it (tool-full stuck).
  if (!win && winPanes.has('mail')) { showToolWindow(MAIL_ID); return; }
  if (!state.mailEnabled) return;
  if (win) winPanes.add('mail');
  else {
    closeToolPanes('mail');
    rememberPrev();   // before the selection changes: ✕ in a later tool lands here
    state.selectedBotId = MAIL_ID;
  }
  mailOpen = true;
  if (!win) { renderSidebar(); renderMailSessionPanel(); }
  dom['mail-view'].classList.remove('hidden');
  if (!win) { document.body.classList.add('tool-full'); if (isMobile()) navigate('chat'); }
  renderMail();
}

function closeMailView() {
  mailOpen = false;
  if (!winPanes.delete('mail')) document.body.classList.remove('tool-full');
  dom['mail-view'].classList.add('hidden');
  const f = dom['mail-frame'];
  if (f) { f.classList.add('hidden'); f.removeAttribute('src'); }
}

async function renderMail() {
  const note = dom['mail-note'];
  const frame = dom['mail-frame'];
  const dot = dom['mail-dot'];
  const label = dom['mail-status-label'];
  if (!note || !frame) return;
  dot.className = 'terminal-dot';
  label.textContent = t('mail.checking');
  let st;
  try {
    st = await api.mailStatus();
  } catch (e) {
    dot.classList.add('stopped');
    label.textContent = t('mail.state_unreachable');
    note.classList.remove('hidden');
    frame.classList.add('hidden');
    frame.removeAttribute('src');
    dom['mail-note-text'].textContent = t('mail.unreachable_text');
    dom['mail-note-hint'].textContent = t('mail.unreachable_hint');
    return;
  }
  if (!st.installed) {
    dot.classList.add('stopped');
    label.textContent = t('mail.state_not_installed');
    note.classList.remove('hidden');
    frame.classList.add('hidden');
    frame.removeAttribute('src');
    dom['mail-note-text'].textContent = t('mail.not_installed_text');
    dom['mail-note-hint'].textContent = t('mail.not_installed_hint');
    return;
  }
  // Which launch URL THIS browser can use. The server already picks by the
  // Host this page was loaded under (the loopback one only on the host, the
  // operator's DISPATCH_MAIL_REMOTE_URL elsewhere); the client re-checks, so a
  // loopback address is never framed off the host — on a phone it is the
  // phone's own loopback, where nothing listens, and the pane went blank.
  let launch = st.launch_url || st.remote_launch_url || null;
  if (launch && !onHost()) {
    let h = '';
    try { h = new URL(launch).hostname; } catch { launch = null; }
    if (h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h.startsWith('127.')) launch = null;
  }
  if (launch && isMixedContent(window.location.href, launch)) launch = null;
  if (st.reachable && !launch && (st.host_only || !onHost())) {
    // MailForge is up — just not reachable from this device.
    dot.classList.add('running');
    label.textContent = t('mail.state_host_only');
    note.classList.remove('hidden');
    frame.classList.add('hidden');
    frame.removeAttribute('src');
    dom['mail-open'].removeAttribute('href');
    dom['mail-open'].classList.add('hidden');
    dom['mail-note-text'].textContent = t('mail.remote_text');
    dom['mail-note-hint'].textContent = t('mail.remote_hint');
    return;
  }
  if (!st.reachable || !launch) {
    dot.classList.add('stopped');
    label.textContent = t('mail.state_down');
    note.classList.remove('hidden');
    frame.classList.add('hidden');
    frame.removeAttribute('src');
    dom['mail-note-text'].textContent = t('mail.down_text');
    dom['mail-note-hint'].textContent = t('mail.down_hint');
    return;
  }
  dot.classList.add('running');
  label.textContent = t('mail.state_running');
  note.classList.add('hidden');
  // Hidden without a URL, the way the StudioForge pane's own link is. The
  // markup ships href="#" target="_blank", so when MailForge answers without a
  // launch_url the arrow opened a second, blank copy of DisPatch in a new tab
  // — an affordance that looks like it works and does something unrelated.
  dom['mail-open'].href = launch;
  dom['mail-open'].classList.remove('hidden');
  if (frame.getAttribute('src') !== launch) frame.setAttribute('src', launch);
  frame.classList.remove('hidden');
}

function wireMailView() {
  if (!dom['mail-view']) return;
  dom['mail-back'].addEventListener('click', () => leaveToolPanes());
}

// ===================== Clients tab =====================
// Native DisPatch UI against the clients service's API, proxied
// through /api/practice/*. All rendering lives in js/clients.js.
let clientsOpen = false;

async function refreshClientsFeature() {
  if (!canAdmin()) { state.clientsEnabled = false; return; }   // host tools are an Admin surface
  if (state.auth.features && state.auth.features.practice === false) {
    state.clientsEnabled = false; return;
  }
  try {
    await api.practiceGet('board');
    state.clientsEnabled = true;
  } catch (e) {
    if (e.status === 404 || e.status === 403 || e.status === 502) state.clientsEnabled = false;
  }
  renderSidebar();
}

function renderClientsSessionPanel() {
  dom['tl-botname'].textContent = t('clients.name');
  dom['tl-model'].textContent = t('clients.session_panel_title');
  const wrap = dom['threads'];
  wrap.replaceChildren();
  wrap.append(el('div', { class: 'empty-list terminal-session-note' }, [
    el('div', { class: 'empty-emoji' }, [spriteIcon('users', 60)]),
    el('p', { text: t('clients.session_panel_heading') }),
    el('p', { class: 'muted', text: t('clients.session_panel_body') }),
  ]));
}

function openClientsPanel({ win = false } = {}) {
  // Already in its window: the full pane would stack on it (tool-full stuck).
  if (!win && winPanes.has('practice')) { showToolWindow(CLIENTS_ID); return; }
  if (!state.clientsEnabled) return;
  if (win) winPanes.add('practice');
  else {
    closeToolPanes('clients');
    rememberPrev();   // before the selection changes: ✕ in a later tool lands here
    state.selectedBotId = CLIENTS_ID;
  }
  clientsOpen = true;
  if (!win) { renderSidebar(); renderClientsSessionPanel(); }
  dom['clients-view'].classList.remove('hidden');
  if (!win) { document.body.classList.add('tool-full'); if (isMobile()) navigate('chat'); }
  initClients(dom['clients-root'], dom['clients-job-strip']);
  showClientsTab('overview');
}

function closeClientsView() {
  clientsOpen = false;
  if (!winPanes.delete('practice')) document.body.classList.remove('tool-full');
  dom['clients-view'].classList.add('hidden');
  // Hiding the view is not stopping it: the job poll reschedules itself, so
  // without this it kept polling the clients service for the rest of the session
  // — including after a lock or a profile switch, where the pane it would report
  // into no longer exists.
  stopClientsPolling();
}

function wireClientsView() {
  if (!dom['clients-view']) return;
  dom['clients-back'].addEventListener('click', () => leaveToolPanes());
  clientsTabNav(dom['clients-tabnav']);
  window.addEventListener('clients:open-thread', (ev) => {
    const threadId = ev && ev.detail && ev.detail.threadId;
    if (!threadId) return;
    // In a window: it goes to the tray and the chat opens beside / under it.
    if (winPanes.has('practice')) closeTool({ restore: false }); else closeClientsView();
    openThread(threadId);
  });
}

// ===================== App thread hooks =====================
// docs/design/2026-09-25-apps.md: an app whose row names a `bot_id` and a
// `thread_hook` gets a say in that bot's threads. When such a thread is on
// screen, its module is imported (plain dynamic import, ?v= from the row's
// `hook_version`) and mount({threadEl, headerEl, thread, api, t, openThread,
// hint}) renders into #app-thread-host; leaving the thread calls the
// unmount() it returned. The module imports nothing from the shell but
// js/app-sdk.js. A hook that fails to import or throws is logged and the
// thread works exactly as it would without it — never fatal.
let appHook = null;       // {key, appId, threadId, unmount, onFrame} while mounted
let appHookSeq = 0;       // bumped on every (un)mount; a slow import that lost the race never mounts
const pendingHints = new Map();   // `${appId}|${threadId}` -> hint from the app that opened it
// Keyed by app AND thread: two apps may serve the same bot, and a hint is data
// for the hook of the app that sent it — app B's hook must never consume it.
const hintKey = (appId, threadId) => `${appId}|${threadId}`;

function hookUrl(app) {
  const url = typeof app.thread_hook === 'string' ? app.thread_hook : '';
  // Our own origin, under the app's own path, or nothing: this module runs in
  // the shell with full access, so it can only ever be the package's code.
  if (!url.startsWith(`/apps/${app.id}/`) || url.includes('..') || url.includes('//')) return null;
  if (app.hook_version == null || app.hook_version === '') return url;
  return `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(String(app.hook_version))}`;
}

function unmountAppHook() {
  appHookSeq += 1;
  const h = appHook;
  appHook = null;
  const host = dom['app-thread-host'];
  if (h && typeof h.unmount === 'function') {
    try { h.unmount(); } catch (e) { console.error('[apps] thread hook unmount failed', h.appId, e); }
  }
  if (host) { host.replaceChildren(); host.classList.add('hidden'); }
}

/** Mount or unmount the app hook so it matches the thread on screen. Cheap
 *  when nothing changed; renderChatHeader() and clearChatView() call it. */
function syncAppHook() {
  const th = state.activeThread;
  const app = th ? appForBot(th.bot_id) : null;
  const url = app && app.thread_hook ? hookUrl(app) : null;
  const key = url ? `${app.id}|${th.id}|${url}` : null;
  const hint = key ? pendingHints.get(hintKey(app.id, th.id)) : undefined;
  if (key && appHook && appHook.key === key && hint === undefined) return;
  if (!key && !appHook) return;
  unmountAppHook();
  if (!key) return;
  pendingHints.delete(hintKey(app.id, th.id));
  const seq = appHookSeq;
  const host = dom['app-thread-host'];
  const threadId = th.id;
  appHook = { key, appId: app.id, threadId, unmount: null, onFrame: null };
  (async () => {
    const mod = await import(/* @vite-ignore */ url);
    if (typeof mod.mount !== 'function') throw new Error(`${url} exports no mount()`);
    const sdk = forApp(app.id);
    await sdk.ready(document.documentElement.getAttribute('lang') || undefined);
    if (seq !== appHookSeq || state.activeThreadId !== threadId) return;
    // A fresh slot per mount, never the host itself: a mount that was still
    // running when the thread changed must only ever clear ITS OWN slot, not
    // the panel the next thread's hook has already put up.
    const slot = el('div', { class: 'app-thread-slot' });
    host.replaceChildren(slot);
    host.classList.remove('hidden');
    const ret = await mod.mount({
      threadEl: slot,
      headerEl: document.querySelector('#chatview .chat-header'),
      thread: { ...state.activeThread },
      api: sdk.api,
      t: sdk.t,
      dateTime: sdk.dateTime,
      hint: hint || null,
      openThread: (id, opts = {}) => openThreadFromApp(id, { botId: app.bot_id || null, hint: opts.hint || null, appId: app.id }),
      toast,
    });
    if (seq !== appHookSeq) {
      // Unmounted (or replaced) while mount() was running: undo it now.
      try { if (ret && typeof ret.unmount === 'function') ret.unmount(); } catch { /* best effort */ }
      return;
    }
    if (ret && typeof ret.unmount === 'function') appHook.unmount = ret.unmount;
    if (ret && typeof ret.onFrame === 'function') appHook.onFrame = ret.onFrame;
  })().catch((e) => {
    console.error('[apps] thread hook failed to load', app.id, e);
    if (seq === appHookSeq && host) { host.replaceChildren(); host.classList.add('hidden'); }
  });
}

/** A live `app:<id>:*` frame: to the open app pane and to a mounted hook. */
function dispatchAppFrame(frame) {
  forwardAppFrame(frame);
  const h = appHook;
  if (h && typeof h.onFrame === 'function' && frame.type.startsWith(`app:${h.appId}:`)) {
    try { h.onFrame(frame); } catch (e) { console.error('[apps] thread hook onFrame', h.appId, e); }
  }
}

/** An app asked for one of its threads (the pane's openThread(), or a hook's).
 *  tools.js has already closed the pane and handed the previous chat back;
 *  this opens the thread over it, with the app's hint for its hook. */
function openThreadFromApp(id, { botId = null, hint = null, appId = null } = {}) {
  if (!id) return;
  // The server answers 404 for a thread this profile does not own, so there is nothing to pre-check.
  const owner = appId || (botId && appForBot(botId) ? appForBot(botId).id : null);
  if (owner) {
    if (hint) pendingHints.set(hintKey(owner, id), hint);
    else pendingHints.delete(hintKey(owner, id));
  }
  // Already on screen: openThread() will not re-render the header, so ask
  // the hook to pick the hint up directly.
  if (state.activeThreadId === id) syncAppHook();
  openThread(id, { botId });
  if (isMobile()) navigate('chat');
}

/** A tool window beside the chat (float / dock): open a thread in the chat and
 *  leave the window alone. selectBot() keeps such a window, so the bot switch is safe. */
async function openThreadInSplit(id, { botId = null, hint = null, appId = null } = {}) {
  try {
    if (botId && state.selectedBotId !== botId && botById(botId)) await selectBot(botId);
  } catch { /* the thread opens below regardless */ }
  openThreadFromApp(id, { botId, hint, appId });
}

// ===================== Live streaming render =====================
// Render the accumulating reply as MARKDOWN while it streams (rAF-coalesced),
// so it looks identical to the finalized row — no plain-text→formatted snap.
const streamBuffers = {};
// Beside it, by the same id: the reasoning so far, and whether it is what is coming now.
const streamThoughts = {};
const streamThread = {};        // id -> the thread it is written in
/** A reply's stream is over: forget it. */
function dropStream(id) {
  streamWriters.get(streamNode(id))?.writer.end();
  state.streamingIds.delete(id);
  delete streamBuffers[id];
  delete streamThoughts[id];
  delete streamThread[id];
  streamPainted.delete(id);
}
const streamNode = (id) => dom['messages']?.querySelector(`[data-id="${CSS.escape(id)}"] .stream-md`);
// Ids whose stream_done already landed. A late stream_start/stream_chunk for
// one of these (the router's terminal flush racing the persisted row) must
// NOT rebuild the bubble the stream_done just retired — that is exactly the
// duplicate, cursor-bearing copy of a reply seen on staging. Bounded so a
// long session cannot grow it; 64 covers any plausible in-flight overlap.
const settledStreamIds = [];
const SETTLED_STREAM_CAP = 64;
function markStreamSettled(id) {
  if (!id) return;
  const at = settledStreamIds.indexOf(id);
  if (at !== -1) settledStreamIds.splice(at, 1);
  settledStreamIds.push(id);
  while (settledStreamIds.length > SETTLED_STREAM_CAP) settledStreamIds.shift();
}
function streamIsSettled(id) { return settledStreamIds.includes(id); }
const streamPending = new Set();
let streamRaf = 0;
const STREAM_PAINT_MS = 100;      // ~10 repaints/sec: reads as smooth, costs 6x less
const STREAM_PAINT_CHARS = 160;  // …but a burst that big repaints immediately
// id -> { at, len } of the last paint. Pruned wherever streamBuffers and
// state.streamingIds are (stream_done, stream error, reboot) — it is paint
// bookkeeping for a message id that no longer exists, and a long-lived tab
// otherwise accumulates one small entry per reply, forever.
const streamPainted = new Map();
function scheduleStreamRender(id) {
  streamPending.add(id);
  if (streamRaf) return;
  streamRaf = requestAnimationFrame(() => {
    streamRaf = 0;
    const now = Date.now();
    const ids = [...streamPending]; streamPending.clear();
    for (const sid of ids) {
      const last = streamPainted.get(sid) || { at: 0, len: 0 };
      const len = (streamBuffers[sid] || '').length + (streamThoughts[sid]?.text.length || 0);
      if (now - last.at < STREAM_PAINT_MS && len - last.len < STREAM_PAINT_CHARS) {
        // Too soon and too little new text — keep it queued rather than drop it,
        // or a stream that ends inside the window would never paint its tail.
        streamPending.add(sid);
        continue;
      }
      streamPainted.set(sid, { at: now, len });
      renderStreamMarkdown(sid);
    }
    if (streamPending.size) setTimeout(() => scheduleStreamRender([...streamPending][0]), STREAM_PAINT_MS);
  });
}
/** Open a streaming bubble for `id` in the ACTIVE thread.
 *
 *  `id` may be a provisional "run:<runId>" — the live token stream starts
 *  before any row is persisted — or a real message id (a chunked replay of a
 *  row that already exists). Nothing here cares which: it is a DOM key and a
 *  buffer key, and stream_done says which persisted message finally replaces
 *  it. It is deliberately NOT put in state.messages.
 *
 *  Extracted from the stream_start handler so a stream_chunk that arrives
 *  with no start (reconnect mid-turn) can open the same bubble, built by the
 *  same code, instead of a hand-rolled second version that would drift.
 */
function beginStream(id) {
  const box = dom['messages'];
  if (!box) return;
  // Already open (a duplicate start, or a chunk racing its own start).
  if (id in streamBuffers && streamNode(id)) return;
  state.streamingIds.add(id);
  streamBuffers[id] ??= '';
  streamThoughts[id] ??= { text: '', live: false };
  streamThread[id] = state.activeThreadId;
  // Remove the typing indicator — streaming is the new visual feedback.
  const typing = box.querySelector('.typing');
  const bot = botById(state.activeThread?.bot_id) || botById(state.selectedBotId);
  const av = avatarNode(bot, 'msg-avatar', state.activeThread);
  const contentDiv = el('div', { class: 'stream-md' });
  // dir="auto" here too, or a streaming reply flips direction the moment it
  // is replaced by the final persisted bubble (which has it).
  const streamBubble = el('div', { class: 'bubble', dir: 'auto' }, [contentDiv, el('span', { class: 'stream-cursor' })]);
  const msgEl = el('div', { class: 'msg assistant streaming waits', dataset: { id } }, [
    av,
    el('div', { class: 'msg-col' }, [
      el('div', { class: 'msg-head' }, [
        nameSpan('msg-name', (bot && bot.name) ? bot.name : t('common.assistant'), bot),
      ]),
      streamBubble,
      el('div', { class: 'msg-time stream-time', text: clockTime(new Date().toISOString()) }),
    ]),
  ]);
  if (typing) { box.insertBefore(msgEl, typing); typing.remove(); }
  else box.append(msgEl);
  // The phase line was parented to the typing indicator that just went away.
  paintTurnPhase();
  // Instant snap to the streaming bubble — smooth would be cancelled by
  // the first chunk arriving on the next rAF.
  if (isNearBottom()) scrollToBottom(true);
  else { showScrollButton(true); bumpUnseen(); }
}

// .stream-md node -> {optKey, writer}: one writer of message text per streaming bubble (a WeakMap:
// it leaves with the node when stream_done swaps in the final message).
const streamWriters = new WeakMap();
function renderStreamMarkdown(id, ended = '') {
  const md = streamNode(id);
  if (!md) return;
  // noMedia in No-Image Mode (same as the final render). Code is coloured at stream_done
  // (messageEl + enhanceContent) — too costly per frame.
  const opts = messageTextOptions(streamThread[id]);
  const optKey = JSON.stringify([opts, thinkingPref()]);
  let stream = streamWriters.get(md);
  if (stream?.optKey !== optKey) {
    stream?.writer.end();
    md.replaceChildren();
    stream = { optKey, writer: markdownStream(md, opts) };
    streamWriters.set(md, stream);
  }
  const text = streamBuffers[id] || '', thought = streamThoughts[id] || { text: '', live: false };
  const boxed = stream.writer.set(text, { thinking: thought.text, live: thought.live, ended });
  // Until there are words: `thinks` with the box to look at, `waits` with nothing.
  const row = md.closest('.msg'), was = row.className;
  row.classList.toggle('thinks', boxed && !text.trim());
  row.classList.toggle('waits', !boxed && !text.trim());
  if (row.className !== was) paintTurnPhase();
  // Instant scroll — smooth would fight itself across rapid streaming frames.
  if (isNearBottom(220)) scrollToBottom(true);
}

function addThought({ message_id: id, text, reasoning, reasoning_replace: whole }) {
  const thought = streamThoughts[id];
  if (typeof reasoning === 'string') {
    thought.text = whole ? reasoning : thought.text + reasoning;
    thought.live = true;
  }
  if (text) thought.live = false;
}

// A chat that is opened (or fetched again after a lost connection) while a reply is being written:
// the server's answer carries the reply so far. What came over the socket since the question was
// asked is kept beside it, for the two overlap.
let sinceFetch = null;
function noteWhileFetching({ message_id: id, text = '', replace, reasoning = '', reasoning_replace: whole }) {
  if (!sinceFetch) return;
  const s = (sinceFetch[id] ||= { text: '', thought: '', whole: false });
  s.text = replace ? text : s.text + text;
  s.thought = whole ? reasoning : s.thought + reasoning;
  s.whole ||= !!replace;
}
/** `now` plus the end of `since` that is not in it yet. */
function catchUp(now, since) {
  let k = Math.min(now.length, since.length);
  while (k > 0 && !now.endsWith(since.slice(0, k))) k -= 1;
  return now + since.slice(k);
}
function resumeStreams(frames, since) {
  for (const f of frames || []) {
    const id = f.message_id, late = since[id] || { text: '', thought: '' };
    if (f.type !== 'stream_chunk' || late.whole || streamIsSettled(id) || state.messages.some((m) => m.id === id)) continue;
    beginStream(id);
    streamBuffers[id] = catchUp(f.text || '', late.text);
    streamThoughts[id] = { text: catchUp(f.reasoning || '', late.thought), live: !streamBuffers[id] };
  }
}
/** The replies being written here, drawn again after the list was rebuilt. */
function restoreStreams() {
  for (const id of state.streamingIds) {
    if (streamThread[id] !== state.activeThreadId) continue;
    beginStream(id);
    renderStreamMarkdown(id);
  }
}

// A push ping names a thread - or, for an agent task, `task:<id>`, which opens the Tasks page on it
// (4.3: `schedule:<id>`, a schedule that was skipped or switched off, opens the Tasks page too).
function openFromPing(id) {
  if (id.startsWith('task:')) tasksUi.openPage({ focusTask: id.slice(5) });
  else if (id.startsWith('schedule:')) tasksUi.openPage();
  else openThreadFromApp(id);
}

// ===================== Agents and tasks =====================
// One instance for the page: it owns the Tasks dialog, the Assign dialog, the inline task cards and
// the routing of `task.*` frames. Built lazily-safe: nothing touches the network until the
// auth chrome asks it who may do what.
const tasksUi = createTasksUi({
  toast: (m, bad) => toast(m, bad),
  confirm: (msg, o) => uiConfirm(msg, o),
  announce: (m, assertive) => announce(m, assertive),
  sessionKey: () => profileKey(),
  currentThreadId: () => state.activeThreadId || null,
  openSettings: (target) => openSettingsTab(target),
  navButton: document.getElementById('tasks-btn'),
  onAssigned: (_task, { fromComposer } = {}) => {
    // A mention in the composer became a task: the words are in the task now, not a draft.
    if (fromComposer) {
      const draftThread = state.activeThreadId;
      dom['input'].value = '';
      if (draftThread) clearDraftFor(draftThread);
      autosize();
      updateSendEnabled();
    }
  },
});
if (document.getElementById('tasks-btn')) {
  document.getElementById('tasks-btn').addEventListener('click', () => tasksUi.openPage());
  new MutationObserver(paintSwitchDot).observe(document.getElementById('tasks-btn'), { attributeFilter: ['data-waiting', 'class'] });
}

// ===================== WebSocket dispatch =====================
function handleWs(data) {
  // An app's own live frames (`app:<id>:…`, the only shape an app backend may
  // broadcast): to that app's open pane and to its mounted thread hook. The
  // shell itself never acts on them.
  if (typeof data.type === 'string' && data.type.startsWith('app:')) { dispatchAppFrame(data); return; }
  // Agent tasks: a task's timeline and approval cards go only to the people allowed to see it.
  if (typeof data.type === 'string' && data.type.startsWith('task.')) { tasksUi.onFrame(data); return; }
  switch (data.type) {
    case 'hello':
      state.turnSince = {};   // frames were missed: no start time is better than an old one
    case 'bots':
      if (data.type === 'hello') {
        // The hello frame names who this socket belongs to. If that is no longer who the page
        // thinks is using it (a session ended or a profile switched in another tab), start over.
        const sockProfile = data.profile ? data.profile.id : null;
        const pageProfile = state.auth.profile ? state.auth.profile.id : null;
        if (state.started && sockProfile !== pageProfile) { reconcileIdentity(); break; }
        if (typeof data.role === 'string' && data.role !== state.role) {
          state.role = data.role; state.auth.role = data.role;
          applyAuthChrome();
        }
        settingsRoute.apply();
      }
      if (Array.isArray(data.bots)) {
        // state.bots is exactly what the server lists for this profile; mine and household are
        // told apart by each record's `scope`.
        const prevBots = state.bots;
        state.bots = data.bots;
        // The server changed a character (here or in another tab): the open Characters page
        // refetches (debounced; a no-op when it is not mounted). 4.3: the old roster did this.
        refreshCharactersPage();
        const vb = visibleBots();
        // Only repair the selection if one existed and its bot vanished —
        // never auto-select on a fresh landing (the bots list IS the landing).
        // A TOOL is never in the roster, so it never "vanished": without the
        // isToolId guard every bots frame (the hello on connect, an avatar
        // change) threw an open tool — builtin or tools.yaml — back to a bot.
        // Against state.bots, not the drawn rail: a bot hidden on this device
        // whose thread was opened by URL has not "vanished".
        if (state.selectedBotId && !isToolId(state.selectedBotId)
            && !state.bots.find((b) => b.id === state.selectedBotId)) {
          if (vb.length) selectBot(vb[0].id);
          else { state.selectedBotId = null; state.threads = []; renderSidebar(); renderThreads(); clearChatView(); }
        } else {
          renderSidebar();
          // An avatar change broadcasts through here — and everything painted
          // from bot.avatar_url must follow, not just the rail. Repainting only
          // the sidebar left the headers' thumbnails on the OLD ?v= URL while
          // their data-full pointed at the (unversioned) new full-res: click a
          // header and the lightbox opened a different picture than the thumb.
          //
          // …but ONLY for the bots whose look actually changed. This frame is
          // re-broadcast for every bot edit on the box (a model hint, a safe
          // flag, another bot's nightly avatar draw), and it was repainting the
          // thread list AND every message in the open chat each time. `changed`
          // is computed against the roster we were holding a moment ago; on the
          // first frame (nothing to compare with) it is null and everything
          // repaints, which keeps the boot path exactly as it was.
          const changed = changedBotLooks(prevBots, state.bots);
          if (changed === null || changed.has(state.selectedBotId)) {
            updateThreadListHeader();
            // Thread-list ROWS too: a snapshotless thread (every pre-feature
            // one) renders the live avatar in its row, so its thumbnail must
            // repaint or it drifts from its own (no-cache) full-res the same
            // way the header did. Rows with a pinned snapshot are immune.
            renderThreads();
          }
          const activeBotId = state.activeThread?.bot_id || state.selectedBotId;
          if (changed === null || changed.has(activeBotId)) {
            renderChatHeader();
            // Message avatars in a SNAPSHOTLESS thread render the live avatar
            // too. Threads with a pin are immune — their faces are frozen.
            // Only the OPEN thread's own bot can change them, so another bot's
            // nightly avatar draw no longer rebuilds this transcript.
            const textOf = (bots) => { const b = bots.find((x) => x.id === activeBotId); return b && JSON.stringify([b.text_style, b.color]); };
            if (state.activeThread && (!state.activeThread.avatar_snapshot || textOf(prevBots) !== textOf(state.bots))) {
              renderMessages(false);
            }
          }
        }
        chatCharacter.sync();   // a bot's character may have been made, changed or removed
      }
      break;
    case 'thread_created':
      if (!data.thread) break;
      upsertThread(data.thread);
      if (data.thread.bot_id === state.selectedBotId) renderThreads();
      break;
    case 'thread_update':
      if (!data.thread) break;
      upsertThread(data.thread);
      // upsertThread() has already re-sorted, so patchThreadRow's position
      // check is the authority on whether this was a cheap change (title,
      // preview, updated_at while the row was already on top) or one that
      // moves the row — it rebuilds the list itself in that case. A plain
      // renderThreads() here was one of six full repaints per incoming
      // message; threadRowEl's own comment measures what that cost.
      if (data.thread.bot_id === state.selectedBotId) patchThreadRow(data.thread.id);
      if (data.thread.id === state.activeThreadId) {
        state.activeThread = { ...state.activeThread, ...data.thread };
        renderChatHeader();
      }
      break;
    case 'thread_deleted':
      removeThread(data.thread_id);
      renderThreads();
      break;
    case 'ack': {
      // Server ack for a 'send' we originated. Unknown ids (other tabs,
      // already-cleared duplicates) are ignored silently.
      const p = clearPendingSend(data.client_msg_id);
      if (p && data.status === 'rejected') handleSendRejected(p, data.reason);
      break;
    }
    case 'message': {
      if (!data.message) break;
      // A live frame is fresher than anything on disk, so the cache must not
      // paint over it — including a cache read that is in flight right now.
      markThreadFresh(data.thread_id);
      // Secondary ack: our own send echoed back as the persisted broadcast.
      clearPendingSend(data.client_msg_id || data.message.client_msg_id);
      // …and take down the optimistic bubble BEFORE appendMessageToView runs,
      // or the day separator and the consecutive-sender grouping below would
      // both be computed around a row that is about to disappear.
      reconcileOptimistic(data);
      const isFinalReply = data.message.role === 'assistant'
        && !(data.message.metadata && data.message.metadata.sub);
      // A delivered reply ends the visible "working" state immediately —
      // don't keep the typing bubble up waiting for the stopped event.
      if (isFinalReply && !data.message.metadata?.notice) delete state.failed[data.thread_id];
      if (isFinalReply && state.thinking[data.thread_id]) {
        state.thinking[data.thread_id] = false;
        setTurnPhase(data.thread_id, null);
        renderSidebar(); touchThreadRow(data.thread_id);
      }
      if (data.thread_id === state.activeThreadId) {
        appendMessageToView(data.message);
        // An answer takes the failure's card away (a late one, or the reply that a failed Regenerate put
        // back). A notice is not an answer: the card stays.
        if (isFinalReply) paintFailure({ live: true });
        scheduleCacheRefresh(data.thread_id);
        if (isFinalReply) {
          reflectComposerState();
          const rowEl = dom['messages'].querySelector(`[data-id="${CSS.escape(data.message.id)}"]`);
          maybeFlashMoodFace(data.message, rowEl);
          chatCharacter.call('reply', data.message);
        }
        // Reading it live — keep the server's read marker current.
        if (data.message.role !== 'user' && document.visibilityState === 'visible') {
          api.markRead(data.thread_id).catch(() => {});
        }
      } else if (data.message.role !== 'user') {
        // Background-bot reply: remember which bot owns this thread so the
        // sidebar unread dot can resolve (oldestUnreadByBot needs threadBot).
        // The frame always carries bot_id; guard mirrors refreshUnread().
        if (data.bot_id && !state.threadBot[data.thread_id]) state.threadBot[data.thread_id] = data.bot_id;
        if (!state.unread[data.thread_id]) {
          state.unread[data.thread_id] = data.message.created_at;
          renderSidebar(); touchThreadRow(data.thread_id);
        }
      }
      break;
    }
    case 'thinking': {
      if (!data.thread_id) break;
      const on = data.status === 'started';
      state.thinking[data.thread_id] = on;
      if (on) { delete state.failed[data.thread_id]; if (data.thread_id === state.activeThreadId) dom['messages'].querySelector('.msg.error')?.remove(); }
      if (on) state.progress[data.thread_id] = [];   // fresh turn, fresh log
      if (data.thread_id === state.activeThreadId) {
        if (on) { chatCharacter.call('turn'); chatCharacter.call('phase', 'thinking'); } else chatCharacter.call('settle');
      }
      // A fresh turn is a fresh attempt — drop any standing warning from a
      // PREVIOUS refusal on this thread now rather than let the chip keep
      // showing a sentence about a choice that may no longer even be active.
      if (on && state.modelChipWarn[data.thread_id]) {
        delete state.modelChipWarn[data.thread_id];
        if (data.thread_id === state.activeThreadId) renderModelChip();
      }
      // A finished turn has no phase; a starting one has not reported its
      // first phase yet, and the previous turn's must not be left standing.
      if (on) { noteTurnStart(data.thread_id, data.turn_ms); state.turnSince[data.thread_id] ||= Date.now(); }
      else delete state.turnSince[data.thread_id];
      setTurnPhase(data.thread_id, null);
      if (!on && stopRequestedThread === data.thread_id
        && (state.messages[state.messages.length - 1]?.id ?? null) === stopRequestedLastId) noteReplyStopped(data.thread_id);
      if (!on) clearStopRequest(data.thread_id);
      renderSidebar();
      // Only repaint the thread list when the turn belongs to the bot whose
      // list is on screen. A background agent's turn used to rebuild the list
      // you were reading — measured at ~7ms per repaint at 207 threads, twice
      // per turn (start and stop), for a thread not even shown.
      if (state.threadBot[data.thread_id] === state.selectedBotId
          || state.activeThreadId === data.thread_id) {
        // One thread's preview flipped to "thinking" — patch that row, and
        // let patchThreadRow fall back to a full render if the list shape
        // could have moved.
        patchThreadRow(data.thread_id);
      }
      if (data.thread_id === state.activeThreadId) reflectComposerState();
      break;
    }
    case 'turn_status': {
      // What the gateway is doing right now, before (and between) tokens.
      // Kept per-thread so a background bot's phase does not paint into the
      // chat you are reading, and dropped for a thread that is not working —
      // a phase line under nothing would outlive its turn.
      // No "is this thread working" guard is needed: paintTurnPhase only
      // renders where a typing indicator or a streaming bubble exists, so a
      // phase for a finished (or background) turn has nowhere to land.
      if (!data.thread_id) break;
      setTurnPhase(data.thread_id, data.phase || null);
      break;
    }
    case 'progress': {
      if (!data.thread_id || !data.item) break;
      const list = (state.progress[data.thread_id] = state.progress[data.thread_id] || []);
      list.push(data.item);
      if (list.length > 200) list.shift();
      if (data.thread_id === state.activeThreadId) renderProgressPanel();
      break;
    }
    case 'error': {
      let turnFailed = false;
      if (data.code === 'bad_action') {
        // The action was hidden or renamed since this tab loaded the list.
        clearQuickAction();
        refreshQuickActions();
        toast(t('quick.rejected'), true);
        announce(t('quick.rejected'), true);
        break;
      }
      if (data.code === 'permission_denied') {
        toast(t('people.err_denied'), true);
        announce(t('people.err_denied'), true);
      } else if (/previous reply is back/.test(data.message || '')) {
        // Regenerate was stopped, or failed: the chat is as it was, so a quiet line is enough.
        toast(t(/^Stopped/.test(data.message) ? 'msg.previous_back' : 'msg.previous_back_failed'));
        if (data.thread_id) delete state.failed[data.thread_id];
      } else {
        announce(data.message, true);
        // A failed turn, or a refusal ("only the newest message can be edited") that has nothing to retry?
        const open = data.thread_id && data.thread_id === state.activeThreadId;
        turnFailed = !!data.thread_id && (!!state.thinking[data.thread_id] || !open || lastSaid()?.role === 'user');
        if (turnFailed) state.failed[data.thread_id] = { text: data.message, detail: data.detail || '' };
        // The failure is a card with Retry where the person can see it; a toast would say it twice.
        if (!turnFailed || !open || !chatOnScreen() || !isNearBottom()) toast(data.message + (data.detail ? ` (${data.detail})` : ''), true);
      }
      // AgentRefused — a verdict on the thread's model/thinking choice, not
      // an outage (see main.py's err_frame['refused']). The preference is
      // untouched server-side; this just puts the chip in its warning state
      // so the operator notices and can open the picker to correct it.
      if (data.thread_id && data.refused) {
        state.modelChipWarn[data.thread_id] = data.message;
        if (data.thread_id === state.activeThreadId) renderModelChip();
      }
      // Freeze any half-streamed bubble for this thread: keep the partial text,
      // drop the blinking cursor so it doesn't sit "alive" above the error.
      if (data.thread_id === state.activeThreadId) {
        dom['messages'].querySelectorAll('.msg.streaming').forEach((m) => {
          renderStreamMarkdown(m.dataset.id, 'failed');
          m.classList.remove('streaming');
          const c = m.querySelector('.stream-cursor'); if (c) c.remove();
          // No stream_done will follow this turn — release the buffer now.
          dropStream(m.dataset.id);
        });
      }
      // Clear the working state for ANY thread — a background-thread error
      // would otherwise leave that bot's sidebar dot pulsing forever.
      if (data.thread_id && state.thinking[data.thread_id]) {
        state.thinking[data.thread_id] = false;
        renderSidebar(); touchThreadRow(data.thread_id);
      }
      // A refused/failed abort must give the button back rather than leaving
      // it disabled until the next turn.
      clearStopRequest(data.thread_id || state.activeThreadId);
      setTurnPhase(data.thread_id || state.activeThreadId, null);
      if (data.thread_id === state.activeThreadId) {
        reflectComposerState();
        paintFailure({ live: true });
        // Something was written before it failed: the card stands under it all the same.
        if (turnFailed && !dom['messages'].querySelector('.msg.error')) appendErrorBubble({ text: data.message, detail: data.detail || '' }, data.thread_id, true);
        if (turnFailed) chatCharacter.call('failed');   // after the waiting line is gone
      }
      break;
    }
    case 'stream_start': {
      if (!data.thread_id || !data.message_id) break;
      if (data.thread_id !== state.activeThreadId) break;
      if (streamIsSettled(data.message_id)) break;
      beginStream(data.message_id);
      chatCharacter.call('start', data.message_id);
      break;
    }
    case 'stream_chunk': {
      if (!data.thread_id || !data.message_id) break;
      if (data.thread_id !== state.activeThreadId) break;
      if (streamIsSettled(data.message_id)) break;
      // A chunk for an id we never saw start is a reconnect landing in the
      // middle of a live turn: the stream_start went to a socket that no
      // longer exists. Build the bubble now rather than dropping every token
      // until the turn ends — the old code silently discarded the whole reply
      // and only the final persisted message appeared, all at once.
      if (!(data.message_id in streamBuffers)) beginStream(data.message_id);
      // `replace` carries the FULL text so far (the server re-sends the whole
      // buffer when it cannot know what this client already has — a resumed
      // stream, a repaired truncation). Appending it would duplicate
      // everything before the gap.
      if (data.replace) streamBuffers[data.message_id] = data.text || '';
      else streamBuffers[data.message_id] += data.text || '';
      addThought(data);
      noteWhileFetching(data);
      scheduleStreamRender(data.message_id);
      if (data.reasoning) chatCharacter.call('think', data.message_id);
      if (data.text || data.replace) chatCharacter.call('delta', data.message_id, data.text || '', !!data.replace);
      break;
    }
    case 'stream_done': {
      // The bubble on screen is keyed by whatever id its chunks arrived
      // under: a PROVISIONAL "run:<id>" while the reply was only tokens in
      // flight, or the real message id for a replayed/chunked persisted row.
      // provisional_id is how the server says "the row you have been painting
      // is this one, and its real id is message_id".
      const streamId = data.provisional_id || data.message_id;
      if (!streamId) break;
      const fullMsg = data.message || null;
      // Release BOTH ids: message_id is unused as a buffer key in the
      // provisional case, but a defensive delete costs nothing and a leaked
      // streamPainted entry is exactly the per-reply leak its comment warns of.
      for (const id of new Set([streamId, data.message_id].filter(Boolean))) {
        dropStream(id);
        markStreamSettled(id);
      }
      setTurnPhase(data.thread_id, null);
      const stoppedByUser = !fullMsg && stopRequestedThread === data.thread_id;
      clearStopRequest(data.thread_id);
      if (fullMsg) { announceMessage(fullMsg); delete state.failed[data.thread_id]; }
      // Streamed reply delivered — clear the working state right away.
      if (state.thinking[data.thread_id]) {
        state.thinking[data.thread_id] = false;
        renderSidebar(); touchThreadRow(data.thread_id);
        if (data.thread_id === state.activeThreadId) reflectComposerState();
      }
      if (data.thread_id === state.activeThreadId) {
        const existingEl = dom['messages'].querySelector(`[data-id="${CSS.escape(streamId)}"]`);
        if (!fullMsg) {
          // Aborted or errored run: there is no persisted row to swap in, and
          // half a sentence left sitting under a live cursor reads as a reply
          // still arriving. Take the placeholder away; if the server made a
          // failed-reply row it arrives on its own as an ordinary 'message'.
          if (existingEl) existingEl.remove();
          if (stoppedByUser) noteReplyStopped(data.thread_id);
          chatCharacter.call('stopped');
          refreshTyping();
          break;
        }
        if (existingEl) {
          // Only the ACTIVE thread's array gets the message — pushing a
          // background thread's reply here would bleed it into this chat on the
          // next full re-render. Push BEFORE building the node: messageEl only
          // offers "Regenerate" when the message is the last one in state.
          // Note the id used here is the REAL one (fullMsg.id / message_id) —
          // a provisional id must never reach state.messages.
          if (!state.messages.some((m) => m.id === fullMsg.id)) {
            state.messages.push(fullMsg);
            state.messages.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
          }
          // messageEl wires its own image-load scroll pinning.
          // NIM: a picture-only final message has no row. Drop the streaming
          // placeholder rather than replacing it with nothing.
          const finalEl = messageEl(fullMsg);
          chatCharacter.call('streamDone', streamId, fullMsg.id);
          if (finalEl) {
            // Somebody is reading the thinking: it stays open.
            const box = finalEl.querySelector('.ui-think');
            if (box && existingEl.querySelector('.ui-think')?.open) box.open = true;
            existingEl.replaceWith(finalEl);
            maybeFlashMoodFace(fullMsg, finalEl);
          } else {
            existingEl.remove();
          }
          // The final rendered message may be taller than the streaming
          // placeholder (syntax-highlighted code blocks, full markdown).
          if (isNearBottom()) scrollToBottom(true);
        } else {
          // Missed stream_start (reconnect mid-stream) — treat like a new
          // message (appendMessageToView pushes into state.messages itself).
          appendMessageToView(fullMsg);
          const rowEl = dom['messages'].querySelector(`[data-id="${CSS.escape(fullMsg.id)}"]`);
          maybeFlashMoodFace(fullMsg, rowEl);
          chatCharacter.call('reply', fullMsg, streamId);
        }
        paintFailure();
      } else if (fullMsg && fullMsg.role !== 'user' && !state.unread[data.thread_id]) {
        // Streamed reply landed in a background thread — mark it unread, same
        // as the plain 'message' path does. Backfill threadBot first so the
        // sidebar dot resolves for bots whose threads we never loaded.
        if (data.bot_id && !state.threadBot[data.thread_id]) state.threadBot[data.thread_id] = data.bot_id;
        state.unread[data.thread_id] = fullMsg.created_at;
        renderSidebar(); touchThreadRow(data.thread_id);
      }
      break;
    }
    case 'message_deleted': {
      const mid = data.message_id;
      if (!mid) break;
      state.messages = state.messages.filter((m) => m.id !== mid);
      if (data.thread_id === state.activeThreadId) {
        const msgEl = dom['messages'].querySelector(`[data-id="${CSS.escape(mid)}"]`);
        queueMicrotask(() => messageWindow().resync());
        if (msgEl) {
          // Remove an orphaned date separator that immediately preceded this message.
          const prev = msgEl.previousElementSibling;
          msgEl.remove();
          if (prev && prev.classList.contains('date-sep')) {
            const next = prev.nextElementSibling;
            if (!next || next.classList.contains('date-sep') || !next.dataset?.id) {
              prev.remove();
            }
          }
        }
      }
      break;
    }
    case 'message_update': {
      // A message that is already on screen has been rewritten server-side —
      // today, an image job's placeholder becoming the picture or the ⚠️ line.
      // Replace the node rather than appending: the id is unchanged, and a
      // second bubble would read as the bot saying it twice.
      const mid = data.message_id || (data.message && data.message.id);
      if (!mid || !data.message) break;
      const idx = state.messages.findIndex((x) => x.id === mid);
      if (idx >= 0) state.messages[idx] = data.message;
      if (data.thread_id !== state.activeThreadId) break;
      const oldEl = dom['messages'].querySelector(`[data-id="${CSS.escape(mid)}"]`);
      if (!oldEl) break;
      const stick = isNearBottom();
      const nextEl = messageEl(data.message);
      if (!nextEl) {
        // No-Image Mode: the finished picture is a media-only row, which NIM
        // omits entirely. The placeholder that stood in for it has to go with
        // it — leaving "Generating an image…" behind would be a permanent
        // trace of exactly the thing NIM removed.
        oldEl.remove();
        break;
      }
      if (oldEl.classList.contains('grouped')) nextEl.classList.add('grouped');
      oldEl.replaceWith(nextEl);
      pinOnImageLoad(nextEl);
      if (stick) scrollToBottom();
      break;
    }
    case 'checklist_update': {
      // Another device checked/unchecked a row. Update the in-memory message
      // (so a re-render keeps the state) and repaint the live widget.
      const mid = data.message_id;
      if (!mid) break;
      const m = state.messages.find((x) => x.id === mid);
      if (m) m.metadata = { ...(m.metadata || {}), checklist: data.checklist };
      if (data.thread_id === state.activeThreadId) {
        const msgEl = dom['messages'].querySelector(`[data-id="${CSS.escape(mid)}"]`);
        if (msgEl) applyChecklistState(msgEl, data.checklist);
      }
      break;
    }
    case 'message_feedback': {
      // Feature 28: another device (or this one's own request — the sender
      // already updated its local state in sendFeedback, so this is a no-op
      // there beyond a harmless re-render) rated a reply. Same
      // update-state-then-repaint shape as checklist_update above.
      const mid = data.message_id;
      if (!mid || !data.feedback) break;
      const idx = state.messages.findIndex((x) => x.id === mid);
      if (idx >= 0) {
        state.messages[idx] = { ...state.messages[idx],
          metadata: { ...(state.messages[idx].metadata || {}), feedback: data.feedback } };
      }
      if (data.thread_id === state.activeThreadId && idx >= 0) {
        const oldEl = dom['messages'].querySelector(`[data-id="${CSS.escape(mid)}"]`);
        if (oldEl) {
          const nextEl = messageEl(state.messages[idx]);
          if (nextEl) {
            if (oldEl.classList.contains('grouped')) nextEl.classList.add('grouped');
            oldEl.replaceWith(nextEl);
          }
        }
      }
      break;
    }
    case 'locked':
      // The session ended server-side (or the lock target changed): land on the lock target.
      handleLocked();
      break;
    case 'harness_state': {
      // Admin only — other profiles never receive this frame (the server
      // drops it). Carries whichever slice changed: jobs /
      // service / models.
      applyHarnessFrame(data);
      break;
    }
    case 'harness_sessions': {
      // The live-session LIST (launch / stop / finish). Events are not
      // broadcast: the open session polls its own endpoint for those.
      applyHarnessFrame(data);
      break;
    }
    // A reaction overlay: transient, broadcast to every device, never stored.
    case 'reaction':
      handleReactionFrame(data);
      break;

    case 'reaction_pool':
      handlePoolFrame(data);
      break;

    // Avatar-pool telemetry: Picture sets (pool-setup.js) reads the pools when it opens.
    case 'avatar_pool':
      break;

    case 'pong':
      break;
  }
}

// ===================== Event wiring =====================
// ---- Modal focus management (a11y) ----
// The custom .modal-backdrop dialogs (unlike the native <dialog> palette/prompt)
// neither trap focus nor restore it on close. Centralize both: while any modal
// backdrop is open, mark the main app + tab bar `inert` (so Tab can't escape
// behind it), move focus into the modal, and return focus to the trigger when
// the last modal closes. Hidden backdrops are display:none, so only genuinely
// open ones matter — no per-open-function changes required.
let modalFocusReturn = null;
function modalFocusables(root) {
  return Array.from(root.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )).filter((elm) => elm.offsetParent !== null || elm === document.activeElement);
}
function focusIntoModal(backdrop) {
  const foci = modalFocusables(backdrop);
  // A modal opened straight onto a tab (Settings → Voice from the voice chat
  // quick sheet, → Device from the palette) lands on THAT tab, the roving tabindex's
  // one stop. Focusing the first tab instead also scrolled the phone's tab
  // strip back to its start, hiding the tab that had just been opened.
  const activeTab = foci.find((f) => f.getAttribute('role') === 'tab' && f.getAttribute('aria-selected') === 'true');
  if (activeTab) { try { activeTab.focus(); } catch { /* ignore */ } return; }
  // Settings opened on its section list (a phone): the first section, never the
  // search box, which would throw the keyboard over the list on a touch screen.
  const firstTab = foci.find((f) => f.getAttribute('role') === 'tab' && f.tabIndex === 0);
  if (firstTab) { try { firstTab.focus(); } catch { /* ignore */ } return; }
  // Skip a leading Close/Dismiss ✕ so the user doesn't land on "close".
  // aria-label is translated now, so it cannot be string-matched. The element id
  // and the translation KEY are the two identifiers that survive a locale switch.
  const target = foci.find((f) => !/close|dismiss/i.test(f.id || '')
      && !/=common\.(close|dismiss)\b/.test(f.getAttribute('data-i18n-attr') || ''))
    || foci[0];
  if (target) { try { target.focus(); } catch { /* ignore */ } return; }
  const modal = backdrop.querySelector('.modal') || backdrop;
  modal.setAttribute('tabindex', '-1');
  try { modal.focus(); } catch { /* ignore */ }
}
function initModalFocusGuard() {
  // The lock screen belongs in this set, not in a second implementation of it.
  // It is a role="dialog" aria-modal="true" surface shown by toggling .hidden,
  // exactly like the backdrops — and aria-modal is a promise the markup cannot
  // keep: without inert, Tab walks out of the PIN card into the roster and the
  // gear behind it, on an app nobody has signed in to.
  //
  // It has to be the SAME owner as the backdrops: a second owner would race this observer, which
  // could lift the inert the other had just set.
  const backdrops = Array.from(document.querySelectorAll('.modal-backdrop, .lock-screen'));
  if (!backdrops.length) return;
  const isOpen = (b) => !b.classList.contains('hidden');
  const anyOpen = () => backdrops.some(isOpen);
  const shown = new WeakMap();
  backdrops.forEach((b) => shown.set(b, isOpen(b)));
  // One hold for "some watched surface is open", taken and released through
  // the shared counter so the lightbox and any other overlay can hold their own
  // at the same time. Writing the attribute directly here is what let a
  // backdrop closing anywhere strip another surface's trap.
  let guardToken = null;
  const setInert = (on) => {
    if (on && !guardToken) guardToken = acquireInert();
    else if (!on && guardToken) { releaseInert(guardToken); guardToken = null; }
  };
  const obs = new MutationObserver((records) => {
    let opened = null, changed = false;
    for (const r of records) {
      const b = r.target, now = isOpen(b);
      if (now === shown.get(b)) continue;
      shown.set(b, now); changed = true;
      if (now) opened = b;
    }
    if (!changed) return;
    if (anyOpen()) {
      if (modalFocusReturn == null) modalFocusReturn = document.activeElement;
      setInert(true);
      if (opened) focusIntoModal(opened);
    } else {
      setInert(false);
      const ret = modalFocusReturn; modalFocusReturn = null;
      if (ret && ret.focus && ret.isConnected && !ret.closest('[inert]')) { try { ret.focus(); } catch { /* ignore */ } }
    }
  });
  backdrops.forEach((b) => obs.observe(b, { attributes: true, attributeFilter: ['class'] }));
}

function wireEvents() {
  initModalFocusGuard();
  dom['send'].addEventListener('click', sendMessage);
  dom['stop'].addEventListener('click', stopReply);
  dom['retry-chip-btn'].addEventListener('click', retryPendingSends);
  dom['reply-chip-cancel'].addEventListener('click', clearReplyTarget);
  dom['input'].addEventListener('input', () => {
    autosize(); updateSendEnabled(); scheduleDraftSave();
  });
  dom['input'].addEventListener('keydown', (e) => {
    // isComposing: Enter that confirms an input-method word (Japanese, Chinese…) is not a send.
    if (e.key !== 'Enter' || e.isComposing) return;
    // With a mouse or trackpad: Enter sends, Ctrl/Cmd+Enter inserts a new line, Shift+Enter is
    // the textarea's own new line. Touch-only (docs/design/conversation-2026-12.md): Enter is a
    // new line and Ctrl/Cmd+Enter sends, so a tablet with a keyboard and no trackpad has a key.
    const touch = touchOnly();
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      if (touch) { sendMessage(); return; }
      const ta = dom['input'];
      ta.setRangeText('\n', ta.selectionStart, ta.selectionEnd, 'end');
      autosize();
      updateSendEnabled();
      return;
    }
    if (e.shiftKey) return;
    // Touch-only (no Shift+Enter on a screen keyboard): Enter is a new line, Send sends.
    if (touch) return;
    e.preventDefault();
    sendMessage();
  });
  dom['input'].setAttribute('enterkeyhint', touchOnly() ? 'enter' : 'send');
  dom['new-chat'].addEventListener('click', newChat);
  wireArchivedButton();
  // Settings.
  dom['manage-bots'].addEventListener('click', () => { openBotManager(); });
  // The rail's theme button is a shortcut straight to Settings → Theme, the
  // ONE place a palette can be changed. It used to cycle Dark/Light itself;
  // that switch is gone (a theme is now a single fixed palette, not a pair).
  // Wired here rather than in theme.js because opening Settings is main.js's
  // job — theme.js stays a self-contained appearance module.
  dom['theme-toggle'].addEventListener('click', () => openSettingsTab('appearance#theme'));

  // Collapse / expand the thread list (desktop).
  dom['collapse-threads'].addEventListener('click', () => setThreadListCollapsed(true));
  dom['expand-threads'].addEventListener('click', () => setThreadListCollapsed(false));

  // Header avatar click-to-zoom is wired exclusively by paintHeaderAvatar —
  // wiring it here too double-opened the lightbox.

  wireCropModal();
  wireSettingsTabs();
  wireFileServer();
  wireRailLayout();
  wireRailDrawer();
  wireTools({
    state,
    // 4.4: use inside a tool window (its frame) is use of the app: the idle lock waits.
    activity: () => bumpIdle(),
    // "Arrange the bar…" in the Tools & more popup (js/railmenu.js).
    arrangeRail: openRailArrange,
    openers: {
      harness: openHarnessView,
      studioforge: openStudioForgeView,
      mail: openMailView,
      practice: openClientsPanel,
    },
    // The same four panes inside a tool window (tools.js moves the view into
    // the window's body; show/hide never touch the chat or its selection).
    panes: {
      harness: { el: () => dom['harness-view'], show: () => openHarnessView({ win: true }), hide: () => { if (harnessOpen) closeHarnessView(); } },
      studioforge: { el: () => dom['studioforge-view'], show: () => openStudioForgeView({ win: true }), hide: () => { if (studioforgeOpen) closeStudioForgeView(); } },
      mail: { el: () => dom['mail-view'], show: () => openMailView({ win: true }), hide: () => { if (mailOpen) closeMailView(); } },
      practice: { el: () => dom['clients-view'], show: () => openClientsPanel({ win: true }), hide: () => { if (clientsOpen) closeClientsView(); } },
    },
    // An app pane asked for one of its threads (open-thread postMessage).
    openThread: openThreadFromApp,
    // An app's window beside the chat: its thread opens in the chat, the window stays.
    openThreadInSplit,
    // Tool windows (js/appwin.js): the phone sheet's Back entry, the screen
    // reader line for "finished while minimised", where F6 / a closed window
    // hands focus back, and whether a pill may be dragged away (not on a
    // Basic profile, a child's phone: the ✕ only).
    historyPush,
    announce: (text) => announce(text),
    focusChat: () => { const i = dom['input']; if (i && i.offsetParent !== null && !i.disabled) i.focus(); else { const r = document.querySelector('.sidebar button'); if (r) r.focus(); } },
    canDragClose: () => state.role !== 'basic',
    // The phone's "Back to chat" on a window opened from the bot list: the open
    // chat comes up. Called before the sheet gives back its history entry, so
    // wait for that pop to land before stepping forward to the chat.
    backToChat: () => {
      if (!isMobile() || !state.activeThreadId || dom.app.dataset.view === 'chat') return;
      const go = () => { if (state.activeThreadId) navigate('chat'); };
      if (history.state && history.state.ext === 'appwin') window.addEventListener('popstate', () => setTimeout(go, 0), { once: true });
      else go();
    },
    // An app pane asked to show a picture set in the shell's own lightbox.
    lightbox: openAppGallery,
    // An app's "set this up" button: Settings on that section (the section
    // controller refuses one this session cannot see and opens the first one).
    openSettings: (target) => openSettingsTab(target),
    closeToolPanes,
    builtinOn,
    builtinDot,
    groupState: toolsGroupState,
    restoreView: restoreAfterTool,
    paintPlaceholder: (title, glyph) => {
      dom['tl-botname'].textContent = title;
      dom['tl-model'].textContent = t('tools.session_panel_title');
      const wrap = dom['threads'];
      wrap.replaceChildren();
      wrap.append(el('div', { class: 'empty-list terminal-session-note' }, [
        el('div', { class: 'empty-emoji' }, [glyph]),
        el('p', { text: t('tools.session_panel_body') }),
      ]));
    },
    renderSidebar,
    isMobile,
    navigate,
    toast,
    isBotId: (id) => !!botById(id),
    // A builtin switched on/off in Settings → Tools flips its server feature
    // flag; re-probe so the rail and panes agree with the server.
    onSaved: () => {
      state.auth.features = null;
      ensureFeatures().finally(() => {
        refreshHarnessFeature();
        refreshStudioForgeFeature();
        refreshMailFeature();
        refreshClientsFeature();
      });
      // An extension's tool switched off while its pane is open: close it.
      if (extToolOpen && !extToolStillOn(extToolOpen.id)) leaveToolPanes();
    },
  });

  // Foldable / rotation: when the viewport crosses the mobile breakpoint
  // (fold/unfold), normalize the view so panels don't vanish or stack oddly.
  let wasMobile = isMobile();
  window.addEventListener('resize', () => {
    const nowMobile = isMobile();
    if (nowMobile === wasMobile) return;
    wasMobile = nowMobile;
    if (nowMobile) {
      navigate(state.activeThreadId ? 'chat' : 'threads');
    } else {
      setThreadListCollapsed(dom.app.classList.contains('tl-collapsed'));
    }
  });
  dom['bm-close'].addEventListener('click', () => closeBotManager());
  // The desktop window can be dragged larger or smaller and maximized (settings-resize.js).
  mountSettingsResize({ modal: dom['botmanager'], maxBtn: document.getElementById('bm-max'), tabs: dom['settings-tabs'] });
  // Avatar style: a pure CSS attribute swap, applies instantly; a device
  // preference, not roster state. Same keys the no-FOUC <head> script reads.
  dom['bm-avatar-select'].addEventListener('change', () => {
    // Belt to syncMinimalAvatarRow's braces: `disabled` is a DOM property anyone
    // can clear, and this handler writes a stored preference. setMinimalAvatars
    // refuses under NIM for the same reason.
    if (nimEnabled()) { syncMinimalAvatarRow(); return; }
    setMinimalAvatars(dom['bm-avatar-select'].value === 'minimal');
    renderPins();   // a pinned avatars button shows the same state this select writes
  });
  dom['botmanager-backdrop'].addEventListener('click', (e) => {
    if (e.target === dom['botmanager-backdrop']) closeBotManager();
  });

  dom['back-btn'].addEventListener('click', () => navigate('threads'));
  dom['scroll-bottom'].addEventListener('click', () => scrollToBottom());
  trackComposerForScrollButton();
  // The chat's height changes when the on-screen keyboard opens or closes: if the
  // newest message was in view it stays in view (the list kept its top, which hid
  // the end of the conversation behind the keyboard).
  dom['messages'].addEventListener('scroll', () => { msgAtEnd = isNearBottom(); }, { passive: true });
  new ResizeObserver(() => { if (msgAtEnd && !menuOpen()) dom['messages'].scrollTop = dom['messages'].scrollHeight; }).observe(dom['messages']);
  wireMessageTouch(dom['messages']);
  dom['messages'].addEventListener('scroll', () => {
    showScrollButton(!isNearBottom());
    if (dom['messages'].scrollTop < 80) loadOlderMessages();
    messageWindow().onScroll();       // a long thread: bring rows in ahead of the reader, drop the far ones
    // Bug 1: Save scroll position on user scroll so it's restored on return.
    // Suppressed while openThread() swaps content (the innerHTML wipe clamps
    // scrollTop to 0 and would record a bogus position for the NEW thread).
    // At/near the bottom we clear instead of save: reopening should stick to
    // the latest messages, not a stale offset above replies that arrived since.
    if (!suppressScrollSave && state.activeThreadId) {
      if (isNearBottom()) delete state.scrollPositions[state.activeThreadId];
      else state.scrollPositions[state.activeThreadId] = dom['messages'].scrollTop;
    }
  });

  // ⧉ pops the current conversation into its own window. The window is NAMED
  // per thread, so clicking again re-targets the existing popout instead of
  // stacking duplicates; several different threads = several windows.
  dom['popout-btn'].addEventListener('click', () => {
    const th = state.activeThread;
    if (!th) return;
    const url = `/?popout=1&thread=${encodeURIComponent(th.id)}`
      + `&bot=${encodeURIComponent(th.bot_id || state.selectedBotId || '')}`;
    window.open(url, `dispatch-pop-${th.id}`, 'popup=yes,width=560,height=760');
  });

  dom['thread-menu-btn'].addEventListener('click', (e) => {
    e.stopPropagation();
    toggleModelPicker(false);
    openMenu(threadMenuItems(), { at: dom['thread-menu-btn'], id: 'thread-menu', label: t('chat.menu') });
  });
  wireModelChip();
  wireQuickActions({ announce });
  // The password fields' wrapper <form>s exist only so the browser treats them
  // as form fields; Enter in one must never submit (= reload) the page.
  document.querySelectorAll('form[data-no-submit]').forEach((f) =>
    f.addEventListener('submit', (e) => e.preventDefault()));

  // The paperclip, a pasted picture and the File Server's Upload button and drop are caught by
  // the kit (js/chatdrop.js catchFiles); handleFiles() and uploadToFileServer() send them.
  const files = catchFiles({
    attachHost: $('composer-files'), attachButton: dom['attach-btn'], pasteHost: $('composer-paste'), input: dom['input'],
    fsModal: dom['fileserver-backdrop'].querySelector('.fs-modal'), fsButton: dom['fs-upload-btn'],
    onAttach: (list) => handleFiles(list),
    onShare: (list) => { uploadToFileServer(list); },
  });
  // The ⚡ menu's "Upload a file" and the empty chat's "Upload to chat" chip are
  // this same picker (js/quick-actions.js folds the paperclip into ⚡ while ⚡
  // is shown, and leaves it where ⚡ is hidden, e.g. quick_actions: false).
  setQuickUpload(() => { if (!dom['attach-btn'].disabled) files.chooseAttachment(); });
  // ⚡ pack curation, 🩺 host dashboard and 🔌 Connect an AI are Settings tabs
  // now — see wireSettingsTabs() and openSettingsTab().

  // Drop files on the chat view: an overlay offers "Insert into chat" (the
  // paperclip's flow) and "Upload to File Server"; js/chatdrop.js.
  createChatDrop({
    host: $('chatview'),
    canInsert: () => !!state.activeThreadId && !dom['attach-btn'].disabled,
    canServer: () => (!dom['fs-chip'].classList.contains('hidden') ? 'fileserver' : ''),
    onInsert: (files) => handleFiles(files),
    onServer: (files) => { uploadToFileServer(files); },
  });

  dom['mobile-tabs'].querySelectorAll('.tab').forEach((t) =>
    t.addEventListener('click', () => {
      if (t.dataset.action === 'new-chat') newChatFromTab();
      else navigate(t.dataset.view);
    }));

  window.addEventListener('keydown', (e) => {
    // The sign-in overlay owns the keyboard while it's open (handled elsewhere).
    if (!dom['lock-screen'].classList.contains('hidden')) return;
    // One Esc closes one layer: a native dialog on top (a confirm, the Ctrl+K palette) takes
    // this Esc itself, and a layer that already handled it says so with preventDefault.
    if (e.key === 'Escape' && (e.defaultPrevented || document.querySelector('dialog[open]'))) return;
    if (e.key === 'Escape') {
      const lb = [...document.querySelectorAll('.lightbox')].at(-1);
      // Route through the ✕ button so the lightbox's own close() runs
      // (pauses video, detaches its window pan listeners).
      if (lb) { const x = lb.querySelector('.lightbox-close'); if (x) x.click(); else lb.remove(); return; }
      // The face picker opens over Settings (Characters, My bots, Account, People): Esc closes
      // the picker alone, never the Settings under it, and settles a waiting chooseFace().
      if (isCropOpen()) { closeCropModal(); return; }
      closeBotManager();   // closes Settings (an open own-bot editor's unsaved edits go with it)
      dom['fileserver-backdrop'].classList.add('hidden');
      dom['search-backdrop'].classList.add('hidden');
      dom['recover-backdrop'].classList.add('hidden');
      dom['tx-backdrop'].classList.add('hidden');
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); }
  });
}

// ===================== Connect an AI =====================
// The panel module owns its own fetches; this is the whole of its coupling to
// the app — the hooks it needs to answer "am I allowed?", "what happens after
// a provider is saved?" and, since it became a Settings tab, "where do I live?".
function llmCtx() {
  return {
    toast,
    onLocked: () => handleLocked(),
    onConnected: (bot) => afterProviderConnected(bot),
    openSettingsTab,
    closeSettings: () => closeBotManager(),
    settingsTabActive: (tab) => settingsOpen(tab),
    isProtected: !!state.auth.protected,
  };
}

// Same idea for the host dashboard: hooks in, no app state out.
function dashCtx() {
  return {
    t,
    toast,
    onLocked: () => handleLocked(),
    openSettingsTab,
  };
}

// The first-run "Connect an AI" card in an empty chat, and anything else that
// wants provider setup: one door, Settings -> AI & Connections (quick setup).
function openLlm() {
  openSettingsTab('connections#quick-setup');
}

// A connected provider is a real bot, so finish the job the way a person would
// expect: it appears in the sidebar, it is selected, and there is a chat open
// with the cursor in it. Landing back on an empty screen after "Save & chat"
// would make the whole flow feel like it had not worked.
async function afterProviderConnected(bot) {
  if (!bot || !bot.id) return;
  // Keep the first-run test honest without another round trip to
  // /api/auth/status: we know a provider now exists because we just made one.
  if (state.auth.features) state.auth.features.api_bots = (state.auth.features.api_bots || 0) + 1;
  try {
    const r = await api.bots();
    state.bots = r.bots || [];
  } catch { /* non-fatal: the server's own `bots` WS frame catches us up */ }
  renderSidebar();
  await selectBot(bot.id);
  // selectBot opens the newest existing thread on desktop; a brand-new bot has
  // none, so make one rather than leaving the operator on the empty state.
  if (!state.activeThreadId) await newChat();
  if (isMobile()) navigate('chat');
  try { dom['input'].focus(); } catch { /* focus is best-effort */ }
}

// ===================== Lock / PIN / sign-in socket =====================
let socket = null;

function getSocket() {
  if (!socket) {
    socket = new ChatSocket({
      onMessage: handleWs,
      onStatus: (ok) => setConnected(ok),
      // Every open, first connect included — that is what carries the outbox
      // restored from disk at boot, which onReconnect would never see.
      onOpen: () => resendPendingSends(),
      // A /ws closed with 1008 means nobody is signed in and there is no landing profile.
      onSignInRequired: () => onSocketPolicyClose(),
      onReconnect: () => {
        toast(t('toast.reconnected')); resync(); refreshUnread();
        chatCharacter.retry();
      },
    });
  }
  return socket;
}

// The lock button shows only for a signed-in profile (there is nothing to lock on the shared
// landing: its profile button switches instead); the attach "＋" shows for every profile.
function applyAuthChrome() {
  tasksUi.refreshAccess();     // who may assign tasks / see the Tasks button (debounced inside)
  // The reaction pack is per profile, so drop it (and any overlay mid-flight) whenever a
  // different profile takes over. It is NOT re-fetched here: the full pack is ~1 MB on a
  // big pool, nothing on the first screen shows it, and it used to cost every app start
  // that download. The manager, the first reaction event and a test fire load it
  // (reactions.js loadReactions).
  if (applyAuthChrome._lastWho !== profileKey()) {
    applyAuthChrome._lastWho = profileKey();
    // Tool windows are per profile on this device (js/appwin.js).
    setToolProfile(state.auth.profile ? state.auth.profile.id : null);
    resetReactions();
  }
  paintLockButton();         // also Settings -> Account's button (4.3: same name, same rule)
  dom['attach-btn'].classList.remove('hidden');
  // The File Server button follows the File Server permissions: upload for everyone, listing and
  // download of your own files for a User or Admin (the server decides what it answers).
  dom['fs-chip'].classList.toggle('hidden', !sessionCan('files_upload'));
  // 🎨 is never hidden: its pin (pins.js `kind: 'rail'`) moves it between the bar and Tools & more.
  // The admin Settings tabs — characters, connections, people, plugins, system — are for
  // Admins only (the server 403s them for anyone else). A profile change can land while
  // Settings is open, and "hidden" has to mean not-in-the-tab-order too. Hence: hide, then
  // fall back to a tab that is still there.
  for (const tab of ADMIN_TABS) {
    const b = document.getElementById(`stab-${tab}`);
    if (b) b.classList.toggle('hidden', !canAdmin() || (OWNER_TABS.includes(tab) && !isHostRole()));
  }
  // The Household heading carries Tools for everyone: an Admin sees the household's sections
  // under it, anyone else sees it as "Tools" (their one tab here), so no tab sits without a heading.
  paintHouseholdHeading();
  syncVoiceTab();
  syncMyBotsTab();
  syncNewChatTab();
  if (!canAdmin()) unmountDashboard();     // Health is every Admin's (admin_system)
  if (!canAdmin()) {
    unmountReactionManager();
    if (settingsOpen() && (ADMIN_TABS.includes(settingsTab) || (settingsTab === 'voice' && !voiceTabAllowed()))) {
      setSettingsTab(homeSettingsTab());
    }
  } else if (settingsOpen() && OWNER_TABS.includes(settingsTab) && !isHostRole()) {
    setSettingsTab(homeSettingsTab());
  }
  // Tools is everyone's tab, built differently for an Admin (tools table, lookups, add-ons) and
  // anyone else (this device's shortcuts). A profile change while it is open rebuilds it.
  if (settingsOpen('plugins') && pluginsPaneStale(settingsPane('plugins'), canAdmin())) {
    setSettingsTab('plugins');
  }
  // Pinned settings live on the same rail: rebuilt whenever a different profile takes over.
  renderPins();
  // Extensions follow the profile: unmounted (and every slot they filled emptied) the
  // moment a different profile takes over, mounted again for the new one.
  syncExtensions();
  // 3.0: the rail chip, the first-run card, the account block.
  paintProfileChrome();
}

// ===================== Extensions =====================
// Installed add-ons (docs/extensions.md). The loader (js/extensions.js) mounts
// each one's frontend through its own frozen shell (js/ext-sdk.js); this is
// the shell's implementation: the slots an add-on may fill, and the Voice
// tab, which shows the voice add-on's own pane once it is mounted and
// js/voice-absent.js (what voice chat is, how to add it) until then.
// A different profile taking over tears the mounts down and mounts them again.

const MIC_ICON = [
  'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z',
  'M19 11a7 7 0 0 1-14 0',
  'M12 18v3',
];

// Pane id -> its host (js/extensions.js createPaneHost). The Voice tab is the
// one pane an extension may take over; until it does, the absent page shows.
let voicePaneHost = null;
function paneHost(id) {
  if (id !== 'voice') return null;
  if (!voicePaneHost && dom['ext-pane-voice']) {
    voicePaneHost = createPaneHost(dom['ext-pane-voice'], () => paintVoiceAbsent());
  }
  return voicePaneHost;
}
// Add-in Settings tabs (js/extensions.js createAddinTabs), built once the DOM
// is there (wireSettingsTabs). Null before that: no extension mounts earlier.
let addinTabs = null;
function wireAddinTabs() {
  // Add-in tabs form a third nav group, "Add-ons", after the household sections.
  const paintAddonsHeading = () => {
    const h = document.getElementById('snav-h-addons');
    if (h) h.hidden = !(addinTabs && addinTabs.ids().length);
  };
  addinTabs = createAddinTabs({
    doc: document,
    tablist: dom['settings-tabs'],
    beforeTab: document.getElementById('snav-addons-end'),
    beforePane: null,
    reserved: CORE_SETTINGS_TABS,
    t,
    isLocked: () => false,
    onTab: (id) => setSettingsTab(id),
    onAdd: (id, { public: isPublic }) => {
      SETTINGS_TABS.push(id);
      if (!isPublic) ADMIN_TABS.push(id);
      // createAddinTabs appends the pane beside the tablist; it belongs with the others.
      const pane = document.getElementById(`spane-${id}`);
      const panes = document.getElementById('settings-panes');
      if (pane && panes && pane.parentNode !== panes) panes.append(pane);
      queueMicrotask(paintAddonsHeading);
    },
    onRemove: (id) => {
      const i = SETTINGS_TABS.indexOf(id);
      if (i >= 0) SETTINGS_TABS.splice(i, 1);
      const j = ADMIN_TABS.indexOf(id);
      if (j >= 0) ADMIN_TABS.splice(j, 1);
      if (settingsTab === id && settingsOpen()) setSettingsTab(homeSettingsTab());
      queueMicrotask(paintAddonsHeading);
    },
  });
}
const botRowExtras = [];            // { owner, fn }
const extHistory = [];              // { seq, onBack, active }
let extHistorySeq = 0;
let extToolOpen = null;             // { id, owner, title, subtitle, iconPaths, render }
const extTileIds = new Set();       // tool ids extensions registered rail tiles for
let voiceCheck = { busy: false, notYet: false };

const extLoader = createLoader({
  EXT_API,
  fetchJson: (path) => appApi(path),
  importModule: (url) => import(url),
  loadStyle,
  mergeBundle,
  removeBundle,
  lang: () => i18nLang(),
  features: () => state.auth.features || {},
  isLocked: () => false,
  shellFor: (id) => createShell(id),
  disposeExtension,
  emitLocale,
  onChange: () => { renderVoicePane(); syncVoiceTab(); },
});

/** Is the extension tool with this feature switched on (tools.yaml) and
 *  installed (its probe) for this session? */
function extToolOn(feature) {
  const row = findToolByFeature(feature);
  return !!(row && row.enabled === true && row.available !== false);
}

function findToolByFeature(feature) {
  for (const id of extTileIds) {
    const row = findTool(id);
    if (row && row.builtin_feature === feature) return row;
  }
  return null;
}

function extToolStillOn(id) {
  const row = findTool(id);
  return !row || row.kind !== 'builtin' || (row.enabled === true && row.available !== false);
}

/** Mount every extension for the profile that is using the app. A different person
 *  (a lock, a profile switch) must not inherit what an add-on was holding for the
 *  previous one: the mount is told it is locked, torn down, and mounted again. */
let extMountedFor = null;
function syncExtensions() {
  const who = profileKey();
  if (extMountedFor !== null && extMountedFor !== who) {
    emitLocked();
    extLoader.unmountAll();
    closeExtToolView();
  }
  extMountedFor = who;
  if (!state.started) { renderVoicePane(); return; }
  extLoader.refresh().catch(() => {});
}

/** The Voice tab came on screen. */
function showVoiceTab() {
  const host = paneHost('voice');
  if (!host) return;
  host.show();
  if (host.owned()) return;
  // A fresh read every time the tab opens: the add-on may have been
  // installed (and DisPatch restarted) since the last look.
  extLoader.refresh({ force: true }).catch(() => {}).finally(renderVoicePane);
}

/** Paint the absent page into the Voice pane — unless the add-on owns it. */
function renderVoicePane() {
  const host = paneHost('voice');
  if (host) host.showAbsent();
  paintVoiceStatus();
}

function paintHouseholdHeading() {
  const hh = document.getElementById('snav-h-household');
  if (!hh) return;
  hh.hidden = false;
  hh.textContent = t(canAdmin() ? 'settings.group_household' : 'settings.group_tools');
  // The Tools line under it: apps, links and lookups for an Admin; anyone else has shortcuts only.
  const sum = document.getElementById('ssum-plugins');
  if (sum) {
    const key = canAdmin() ? 'settings.sum_plugins' : 'plugins.shortcuts_title';
    sum.setAttribute('data-i18n', key);   // a language switch repaints the same line
    sum.textContent = t(key);
  }
}

/** Help: the address this page is open at, with a Copy button; the "this computer's own address"
 *  note shows only on localhost, 127.x and ::1. */
function paintHelpPane() {
  const addr = document.getElementById('help-address');
  if (!addr) return;
  addr.textContent = location.origin;
  const host = location.hostname || '';
  const local = host === 'localhost' || host.startsWith('127.') || host === '::1' || host === '[::1]';
  const note = document.querySelector('#spane-help [data-i18n="help.address_local"]');
  if (note) note.hidden = !local;
  const btn = document.getElementById('help-address-copy');
  if (btn && !btn._wired) {
    btn._wired = true;
    btn.addEventListener('click', async () => {
      const text = location.origin;
      let ok = false;
      try { await navigator.clipboard.writeText(text); ok = true; } catch { /* no clipboard: select it instead */ }
      if (!ok) {
        try {
          const range = document.createRange();
          range.selectNodeContents(addr);
          const sel = window.getSelection();
          sel.removeAllRanges(); sel.addRange(range);
        } catch { /* nothing to select */ }
        return;
      }
      toast(t('help.copied'));
    });
  }
}

/** The voice add-on's state for the status bar and the connections overview. */
function currentVoiceState() {
  const snap = extLoader.snapshot();
  const cl = snap.client.get('voice');
  const info = voiceState(snap.list, snap.mode,
    cl && (cl.state === 'failed' || cl.state === 'incompatible') ? cl : null);
  const row = Array.isArray(snap.list) ? snap.list.find((e) => e && e.id === 'voice') : null;
  return { state: info.state, name: (row && (row.name || row.title)) || 'DisPatch Voice', version: (row && row.version) || '' };
}

/** The Voice page's status band: what is true while the add-on is not running here (not
 *  installed; installed but not running). None while it runs: the add-on shows its own. */
function paintVoiceStatus() {
  const bar = document.getElementById('voice-status');
  if (!bar) return;
  const next = voiceBand(currentVoiceState());
  if (next) next.id = 'voice-status';
  else bar.hidden = true;
  if (next) bar.replaceWith(next);
}

function paintVoiceAbsent() {
  const root = dom['ext-pane-voice'];
  if (!root) return;
  paintVoiceStatus();
  const snap = extLoader.snapshot();
  const cl = snap.client.get('voice');
  const info = voiceState(snap.list, snap.mode,
    cl && (cl.state === 'failed' || cl.state === 'incompatible') ? cl : null);
  renderVoiceAbsent(root, info, {
    busy: voiceCheck.busy, notYet: voiceCheck.notYet,
    clientDetail: cl && cl.detail,
    onCheckAgain: checkVoiceAgain,
  });
}

/** "Check again": re-read /api/extensions and mount the add-on without a
 *  reload (after the operator installed it and restarted DisPatch). */
async function checkVoiceAgain() {
  if (voiceCheck.busy) return;
  voiceCheck = { busy: true, notYet: false };
  renderVoicePane();
  try {
    state.auth.features = null;          // the count may have changed
    await ensureFeatures();
    await extLoader.refresh({ force: true });
  } catch { /* the page says what it can */ }
  voiceCheck = { busy: false, notYet: !extLoader.isMounted('voice') };
  renderVoicePane();
}


// ---- The shell's implementation (js/ext-sdk.js installShell) ----

function addTo(slot, owner, node) {
  if (!slot || !(node instanceof Node)) return () => {};
  node.dataset.extOwner = owner || '';
  slot.append(node);
  slot.hidden = false;
  return () => {
    node.remove();
    slot.hidden = !slot.childElementCount;
  };
}

// One slot today, placed before #thread-menu-btn in the markup.
const addHeaderAction = (owner, node) => addTo(dom['chat-actions-ext'], owner, node);

// The message box: a button beside Send, a line over the row, and the words kept for a chat.
const addComposerAction = (owner, node) => addTo(dom['composer-ext'], owner, node);
const addComposerBar = (owner, node) => addTo(dom['composer-ext-bar'], owner, node);

/** `change(text)` gives the new unsent text of a chat: in the box when that chat is open, else in its draft. */
async function editDraft(threadId, change) {
  let text = '';
  if (threadId !== state.activeThreadId) text = await ensureLocalStore().getDraft(threadId).catch(() => '') || '';
  if (threadId !== state.activeThreadId) { saveDraft(threadId, change(text)); return; }
  // Open, or opened while its draft was read (the box may still wait for the same words).
  dom['input'].value = change(dom['input'].value || text);
  dom['input'].dispatchEvent(new Event('input', { bubbles: true }));
}

function extSettingsPane(owner, id, spec = {}) {
  // Settings change server state: an add-on claim without a pane host is a
  // quiet no-op (it gets a disposer like any other), never a throw.
  const host = paneHost(id);
  // Not a pre-declared pane: the shell makes the tab (docs/extensions.md,
  // "Settings panes"). A core tab id, or a malformed one, throws. So does a
  // claim before the Settings DOM is wired (wireSettingsTabs) — a real error
  // the loader records as the add-on's `failed` detail, not a TypeError.
  if (!host) {
    if (!addinTabs) throw new Error(`settings.pane: "${id}" claimed before the Settings tabs exist`);
    return addinTabs.claim(owner, id, spec);
  }
  if (host.owned() && host.ownerId() !== owner) throw new Error(`settings.pane: "${id}" is taken`);
  const dispose = host.claim(owner, spec);
  syncVoiceTab();                     // a User's Voice tab appears once the add-on owns the pane
  return () => { if (typeof dispose === 'function') dispose(); syncVoiceTab(); };
}

function botRowExtra(owner, fn) {
  if (typeof fn !== 'function') return () => {};
  const entry = { owner, fn };
  botRowExtras.push(entry);
  refreshCharactersPage({ extras: true });   // 4.3: Details -> Abilities shows the add-on's control
  return () => {
    const i = botRowExtras.indexOf(entry);
    if (i >= 0) botRowExtras.splice(i, 1);
    refreshCharactersPage({ extras: true });
  };
}

/** The add-ons' rows for a bot's Details. The third argument says where it is drawn, so an
 *  add-on can return a standard .ui-setting row (docs/extensions.md, "Settings pane kit"). */
const ROW_EXTRA_CTX = Object.freeze({ surface: 'character-details' });
function botRowExtrasFor(bot, onChange) {
  // Every bot: the voice is set here too. The Bots tab itself is Admin-only.
  if (!bot) return [];
  const out = [];
  for (const { fn } of botRowExtras) {
    try {
      const node = fn({ ...bot }, onChange, ROW_EXTRA_CTX);
      if (node instanceof Node) out.push(node);
    } catch (e) { console.warn('[ext] bots.rowExtra failed', e); }
  }
  return out;
}

function registerTools(owner, tiles) {
  const dispose = registerExtTiles(owner, tiles);
  const ids = (Array.isArray(tiles) ? tiles : []).map((x) => x.id);
  ids.forEach((id) => extTileIds.add(id));
  renderToolRail();
  return () => {
    // Windows first, while the tiles still say which window is the add-on's.
    ids.forEach((id) => closeExtWindow(id, owner));
    dispose();
    ids.forEach((id) => extTileIds.delete(id));
    if (extToolOpen && ids.includes(extToolOpen.id)) leaveToolPanes();
    renderToolRail();
  };
}

function openToolPane(owner, { id, title, subtitle, iconPaths, render, onClose } = {}) {
  if (typeof render !== 'function') return () => {};
  // A registered tool's pane lives in its tool window (one per add-on: its
  // tools are tabs in it), like every other tool. The legacy full pane below
  // stays only for a pane with no tool row behind it.
  const winRoot = extWindowRoot(String(id || ''));
  if (winRoot) {
    const entry = { id: String(id || ''), owner, title, subtitle, iconPaths, render,
                    onClose: typeof onClose === 'function' ? onClose : null };
    const prior = winRoot._entry;
    winRoot._entry = entry;
    if (prior && prior !== entry && prior.onClose) { try { prior.onClose(); } catch (e) { console.warn('[ext] tool pane onClose failed', e); } }
    winRoot.scrollTop = 0;
    winRoot.replaceChildren();
    try { render(winRoot); } catch (e) { console.warn('[ext] tool pane render failed', e); }
    paintExtToolTabs(winRoot.parentElement, entry, winRoot);
    return () => { if (winRoot._entry === entry) closeExtWindow(entry.id); };
  }
  closeToolPanes('exttool');
  rememberPrev();   // before the selection changes: ✕ in a later tool lands here
  // `onClose` (optional): told whenever the shell closes the
  // pane for any reason — back, ✕, another tool, lock — so a tool can stop
  // its recording or its poll.
  const entry = { id: String(id || ''), owner, title, subtitle, iconPaths, render,
                  onClose: typeof onClose === 'function' ? onClose : null };
  extToolOpen = entry;
  if (findTool(entry.id)) state.selectedBotId = entry.id;
  renderSidebar();
  paintExtToolHead(entry);
  dom['tl-botname'].textContent = String(title || '');
  dom['tl-model'].textContent = t('tools.session_panel_title');
  dom['threads'].replaceChildren(el('div', { class: 'empty-list terminal-session-note' }, [
    el('div', { class: 'empty-emoji' }, [extToolGlyph(entry)]),
    el('p', { text: t('tools.session_panel_body') }),
  ]));
  dom['ext-tool-view'].classList.remove('hidden');
  document.body.classList.add('tool-full');
  if (isMobile()) navigate('chat');
  dom['ext-tool-root'].scrollTop = 0;
  dom['ext-tool-root'].replaceChildren();
  try { render(dom['ext-tool-root']); } catch (e) { console.warn('[ext] tool pane render failed', e); }
  paintExtToolTabs(dom['ext-tool-root'].parentElement, entry);
  return () => { if (extToolOpen === entry) leaveToolPanes(); };
}

/** The TAB STRIP above an add-on's tool pane.
 *
 *  One add-on can own several tools (the voice add-on registers Voice cloning,
 *  Built-in voices and Voice lab). tools.js folds those tiles into ONE rail
 *  entry; this draws the tabs that take you between them inside the pane it
 *  already had. Each tab opens its tool the normal way (openTool → the tile's
 *  own opener), so every gate, permission and onClose hook stays exactly as it
 *  was. No group → nothing drawn, which is every core builtin.
 */
function paintExtToolTabs(host, entry, root = dom['ext-tool-root']) {
  if (!host) return;
  const old = host.querySelector('.ext-tool-tabs');
  const g = groupFor(entry.id);
  if (!g || !g.tabs || g.tabs.length < 2) { if (old) old.remove(); return; }
  const strip = old || el('div', { class: 'ext-tool-tabs', role: 'tablist' });
  strip.setAttribute('aria-label', g.title);
  const activeId = entry.id;
  strip.replaceChildren(...g.tabs.map((tab) => {
    const on = tab.id === activeId;
    const btn = el('button', {
      type: 'button', role: 'tab', class: 'ext-tool-tab' + (on ? ' active' : ''),
      'aria-selected': String(on), tabindex: on ? '0' : '-1', text: tab.title,
      dataset: { extTab: tab.id },
    });
    btn.addEventListener('click', () => { if (!on) openTool(tab.id, { launch: false }); });
    return btn;
  }));
  // Arrow keys move between tabs (role="tab" convention): the strip is one
  // tab stop, the selected tab.
  strip.onkeydown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const tabs = g.tabs;
    const i = Math.max(0, tabs.findIndex((x) => x.id === activeId));
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    if (next && next.id !== activeId) openTool(next.id, { launch: false });
  };
  if (!old) host.insertBefore(strip, root);
}

function extToolGlyph(entry) {
  const tool = findTool(entry.id);
  if (tool) return toolGlyph(tool);
  return railIcon(Array.isArray(entry.iconPaths) && entry.iconPaths.length ? entry.iconPaths : RAIL_ICONS.tools);
}

function paintExtToolHead(entry) {
  dom['ext-tool-title'].textContent = String(entry.title || '');
  dom['ext-tool-subtitle'].textContent = String(entry.subtitle || '');
  dom['ext-tool-icon'].replaceChildren(extToolGlyph(entry));
}

function closeExtToolView() {
  if (!extToolOpen) return;
  const entry = extToolOpen;
  extToolOpen = null;
  document.body.classList.remove('tool-full');
  dom['ext-tool-view'].classList.add('hidden');
  dom['ext-tool-root'].replaceChildren();
  const strip = dom['ext-tool-root'].parentElement
    && dom['ext-tool-root'].parentElement.querySelector('.ext-tool-tabs');
  if (strip) strip.remove();
  if (entry.onClose) {
    try { entry.onClose(); } catch (e) { console.warn('[ext] tool pane onClose failed', e); }
  }
}

function wireExtToolView() {
  if (!dom['ext-tool-view']) return;
  dom['ext-tool-back'].addEventListener('click', () => leaveToolPanes());
}

// history.back() calls of ours (an overlay that closed by itself) whose popstate has not
// landed yet, and the pushes waiting for them: an overlay opened in the same task as another
// closed must not have its fresh entry popped by that close's back.
let extBacks = 0;
let extPushQueue = [];
function flushExtPushes() { const q = extPushQueue; extPushQueue = []; q.forEach((f) => f()); }
function extBack() {
  extBacks += 1;
  history.back();
  setTimeout(() => { if (extBacks) { extBacks = 0; flushExtPushes(); } }, 400);   // a browser that never pops
}

/** Run fn once our own backs have landed (one still on its way would pop an entry fn pushes). */
function afterBacks(fn) { if (extBacks) extPushQueue.push(fn); else fn(); }

function historyPush(owner, tag, onBack) {
  const entry = { seq: ++extHistorySeq, onBack, active: true, owner, pushed: false };
  const doPush = () => {
    if (!entry.active) return;
    history.pushState({ ...(history.state || {}), ext: String(tag || owner || 'ext'), extSeq: entry.seq }, '');
    entry.pushed = true;
  };
  extHistory.push(entry);
  if (extBacks) extPushQueue.push(doPush); else doPush();
  return () => {
    if (!entry.active) return;
    entry.active = false;
    const i = extHistory.indexOf(entry);
    if (i >= 0) extHistory.splice(i, 1);
    if (entry.pushed && history.state && history.state.extSeq === entry.seq) extBack();
  };
}

// Back (any width): the newest active extension entry that is no longer the
// current history entry was popped — tell its owner. Landing FORWARD onto a
// stale extension entry (its overlay is long closed) steps back over it.
window.addEventListener('popstate', (e) => {
  const cur = e.state && e.state.extSeq;
  if (extBacks > 0) {
    // Our own back landed: nobody is told (the overlay closed itself); a stale entry it
    // landed on is stepped over as below, and waiting pushes go once all have landed.
    extBacks -= 1;
    if (cur && !extHistory.some((x) => x.seq === cur && x.pushed)) { extBack(); return; }
    if (!extBacks) flushExtPushes();
    return;
  }
  for (let i = extHistory.length - 1; i >= 0; i--) {
    const entry = extHistory[i];
    if (!entry.pushed) continue;
    if (entry.seq === cur) break;
    if (entry.seq > (cur || 0)) {
      extHistory.splice(i, 1);
      entry.active = false;
      try { entry.onBack && entry.onBack(); } catch (err) { console.warn('[ext] onBack failed', err); }
    }
  }
  if (cur && !extHistory.some((x) => x.seq === cur)) extBack();
});

// Settings opened OVER an extension's overlay (voice chat's "All settings…")
// takes a history entry of its own, so the phone's Back closes Settings and
// leaves the overlay — and its call — alone. Back routes to
// the topmost entry only; with no overlay open Settings adds no entry, as
// before.
let settingsHistoryPop = null;
function syncSettingsHistory() {
  const open = !!dom['botmanager-backdrop'] && !dom['botmanager-backdrop'].classList.contains('hidden');
  if (open && !settingsHistoryPop && extHistory.some((x) => x.active && x.owner)) {
    settingsHistoryPop = historyPush(null, 'settings', async () => {
      settingsHistoryPop = null;
      await closeBotManager();
      // Kept open (unsaved edits, "Keep editing"): the entry comes back.
      syncSettingsHistory();
    });
  } else if (!open && settingsHistoryPop) {
    const pop = settingsHistoryPop;
    settingsHistoryPop = null;
    pop();
  }
}
if (dom['botmanager-backdrop']) {
  new MutationObserver(syncSettingsHistory)
    .observe(dom['botmanager-backdrop'], { attributes: true, attributeFilter: ['class'] });
}

installShell({
  isMobile: () => isMobile(),
  activeThread: () => state.activeThread || null,
  bots: () => state.bots.slice(),
  botById: (id) => botById(id) || null,
  // The full roster is the character editor's (manage_characters). Anyone else - a User using
  // voice - gets the roster this session may see instead of a 403.
  allBots: () => (sessionCan('manage_characters')
    ? api.allBots().then((r) => (r && r.bots) || [])
    : Promise.resolve(state.bots.slice())),
  isLocked: () => false,
  can: (perm) => sessionCan(String(perm || '')),
  features: () => ({ ...(state.auth.features || {}) }),
  threadFace: (thread, bot) => {
    const own = bot ? botById(bot.id) : null;   // the shell's roster: an add-on may hold an older record
    return {
      src: (bot && !nimEnabled()) ? (threadFaceUrl(thread) || bot.avatar_url || '') : '',
      letter: botLetter(bot),
      // The bot's talking character and this page's one stage (the add-on draws it in a voice chat).
      rig: nimEnabled() ? null : (own ? own.rig || null : undefined),
      loadStage: () => import('./bot-character.js?v=4').then((m) => m.loadKit('stage')),
    };
  },
  toast: (text, isError) => toast(text, isError),
  confirm: (text) => uiConfirm(text),
  prompt: (text, def) => uiPrompt(text, def),
  navigate: (view) => navigate(view),
  openSettings: (id) => openSettingsTab(id),
  closeSettings: () => { if (settingsOpen()) closeBotManager(); },
  addHeaderAction, addComposerAction, addComposerBar, composerField: () => dom['input'], editDraft,
  settingsPane: extSettingsPane, botRowExtra, registerTools, openToolPane,
  historyPush,
  // An extension whose use makes no touches (a voice chat) keeps the idle
  // auto-lock from firing mid-conversation; bumpIdle's own rules apply (only
  // while signed in, never on a remembered device, throttled to once per 5 s).
  activity: () => bumpIdle(),
});

// Draw the pinned settings onto the rail. Kept as one call site so every
// path that changes a pinned setting, pins one, or crosses the lock boundary
// repaints the same way.
function renderPins() {
  // 🎨 is drawn by the markup, not by renderPinnedRail; its pin is the rail
  // layout, which applyRailLayout() (end of this function) applies.
  renderPinnedRail(document.getElementById('gear-row'), {
    // A device nobody signed in on (the shared landing included) may not turn No-Image Mode
    // off from the rail either: the same ratchet as the Settings row.
    locked: nimLocked(),
    t,
    onChange: (id) => {
      // A pinned toggle changes the same device setting the Settings pane
      // shows, so anything open must be repainted or the two disagree.
      if (id === 'nim') applyNimChange(nimEnabled());
      // A rail toggle of minimal avatars must repaint its Settings checkbox
      // (the CSS attribute swap itself needs no re-render).
      if (id === 'avatars') syncMinimalAvatarRow();
      if (document.getElementById('nim-row')) mountLanguagePicker();
    },
  });
  // Custom link buttons share the rail and the rebuild-on-profile-change rule, but not the registry.
  renderLinkRail(document.getElementById('gear-row'), { openViewer });
  applyRailLayout();
}

// ---- The bar vs "Tools & more" (js/railmenu.js) ----
// Which static rail buttons sit on the bar and which in the Tools popup, per device.
function applyRailLayout() {
  applyLayout(activeLayout(), {
    rail: document.getElementById('gear-row'),
    menu: document.getElementById('tools-more'),
  });
  paintRailFold();
  renderToolRail();
}

// Desktop: Settings, Switch profile and Sign out fold into the profile button (app.css .rail-folded),
// while there is one on the bar ("Arrange the bar" can move it).
function paintRailFold() {
  const chip = dom['profile-chip'];
  dom.app?.classList.toggle('rail-folded', !!chip && !chip.classList.contains('hidden') && !!chip.closest('#gear-row'));
}

function moveRailButton(id, zone, beforeId) {
  saveLayout(moveItem(activeLayout(), id, zone, beforeId));
  applyRailLayout();
  if (zone === 'menu' && !toolsMenuOpen()) openToolsMenu('tools');
}

function railButtonLabel(id) {
  const b = document.getElementById(id);
  return (b && (b.dataset.menuLabel || b.dataset.label || b.getAttribute('aria-label') || b.title)) || id;
}

function openRailArrange() {
  openArrangeDialog({
    t, el, labelOf: railButtonLabel,
    visible: (id) => { const b = document.getElementById(id); return !!b && !b.classList.contains('hidden'); },
    onChange: () => applyRailLayout(),
  });
}

function wireRailLayout() {
  wireRailDrag({
    rail: document.getElementById('gear-row'),
    menu: document.getElementById('tools-more'),
    toolList: document.getElementById('tool-list'),
    openMenu: () => { if (!toolsMenuOpen()) openToolsMenu('tools'); },
    onMove: moveRailButton,
  });
}

// ===================== Profiles, roles and sign-in =====================
// Three profile types: admin | user | basic (one Admin is the protected first Admin).
// A device either has a session, or lands on the lock target: the shared default
// profile ("DisPatch", status.profile.shared) or, when the install lists its profiles,
// the sign-in screen with nothing behind it (the gate). Nobody is ever half signed in.
//
// None of this is a security boundary: the server enforces every role and permission. It
// decides what the UI OFFERS, so nobody is shown a button that could only 403.

/** Does this install have a lock at all? (A claimed install, or a 2.x PIN.) */
const hasLock = () => !!(state.auth.claimed || state.auth.pinSet);
/** May this profile see the admin surfaces (People, Plugins, ...)? */
const canAdmin = () => isAdminRole(state.role);
/** Local-path affordances (bare paths, [[view:]] cards, the local viewer) open files on the
 *  DisPatch host, which only an Admin may do. */
const noLocalPaths = () => !canAdmin();
/** Nobody is signed in and there is no default profile to land on: only the sign-in screen. */
const gateActive = () => !!(state.auth.claimed && !state.auth.signedIn && !state.auth.profile);
/** Who is using the app, as a string. It changes when a different profile takes over. */
const profileKey = () => `${state.role}|${(state.auth.profile && state.auth.profile.id) || ''}`;
/** The No-Image Mode ratchet is locked on a device nobody has signed in on (the shared
 *  landing included): turning pictures back on takes a sign-in. */
const nimLocked = () => !!(state.auth.claimed && !state.auth.signedIn);

/** The sign-in notice (js/host-notice.js): once per sign-in, when the app is on a
 *  normal page: booted, not gated, no lock / setup screen and no wizard up. */
function showSignInNoticeWhenReady() {
  const p = state.auth.profile;
  maybeShowSignInNotice({
    ready: () => state.started && !gateActive()
      && dom['lock-screen'].classList.contains('hidden')
      && !(dom['setup-screen'] && !dom['setup-screen'].classList.contains('hidden') && !dom['setup-screen'].hidden)
      && !document.querySelector('.wizard-backdrop'),
    who: `${state.role || 'none'}:${(p && p.id) || ''}`,
    shared: !!(p && p.shared),
    // 4.3: the shared-profile card also says where Switch profile is (when it is on the bar).
    switchHint: (!!(p && p.shared) && !!dom['switch-profile'] && !dom['switch-profile'].classList.contains('hidden'))
      && switchHintWhere(),
    notices: state.auth.notices,
    disclosure: state.auth.disclosure,
  });
}

/** 4.3: the Owner signed in with the install PIN and has no password. Once per device, a
 *  card with a "Set password" button (Settings -> Account) -- it was a toast on every sign-in that
 *  covered the phone's bottom rows and could not be acted on. Never over the sign-in screen. */
function showPasswordCardWhenReady() {
  if (!(state.auth.needsPassword && canAdmin())) return;
  maybeShowPasswordCard({
    ready: () => state.started && !gateActive() && dom['lock-screen'].classList.contains('hidden'),
    onSet: () => openSettingsTab('account'),
  });
}

/** Fold a GET /api/auth/status body into state. One place, so boot, the retry
 *  after a failed boot, and every sign-in/out read it the same way. */
function applyAuthStatus(s, { keepFeatures = false } = {}) {
  const prev = state.auth || {};
  state.auth = {
    pinSet: !!s.pin_set,
    lockTimeout: s.lock_timeout_seconds || 600,
    // 4.3: the idle sign-out THIS profile's tab arms (its own override, else its role's
    // session length, else the Admin lock_timeout); 0 = none (no session, remembered device).
    idleTimeout: s.idle_timeout_seconds || 0,
    minPin: s.min_pin_length || 4,
    recoveryPath: s.recovery_path || '',
    // What this profile may do (the server's matrix; ["*"] = an open install).
    permissions: Array.isArray(s.permissions) ? s.permissions : null,
    configPath: s.config_path || '',
    rememberDays: s.remember_days || 0,
    remembered: !!s.remembered,
    // 4.4 (docs/design/lock-resume.md): this device is exempt from the idle lock; this profile
    // may turn that on; this browser holds a locked session a credential can resume (one
    // bit: the server never says whose).
    keepUnlocked: !!s.keep_unlocked,
    keepUnlockedAllowed: !!s.keep_unlocked_allowed,
    resumable: !!s.resumable,
    trustedDevices: s.trusted_devices || 0,
    // Optional subsystems this build has on. Absent for a profile that may not use
    // them, which the probes treat as "unknown" and fall back to asking.
    features: s.features || (keepFeatures ? prev.features || null : null),
    claimed: !!s.claimed,
    ownerExists: !!s.owner_exists,
    setupRequired: !!s.setup_required,
    signedIn: !!s.signed_in,
    role: normalizeRole(s),
    protected: !!s.protected,
    profile: s.profile || null,
    needsPassword: !!s.needs_password,
    // 4.3 (#24): {enabled, label} for the "Sign in with ..." button; null when the server has none.
    oidc: s.oidc || null,
    profiles: Array.isArray(s.profiles) ? s.profiles : [],
    notices: Array.isArray(s.notices) ? s.notices : [],
    // Where a lock and an unsigned device land (Settings -> People): 'default_profile' | 'profile_list'.
    lockTarget: s.lock_target === 'default_profile' ? 'default_profile' : 'profile_list',
    defaultProfile: s.default_profile || null,
    // What an Admin can see about this (non-Admin) profile: the sign-in popup and the
    // Settings -> Account notice say it. Null for an Admin.
    disclosure: (s.disclosure_code || s.disclosure)
      ? { disclosure_code: s.disclosure_code || null, disclosure: s.disclosure || null } : null,
  };
  state.role = state.auth.role;
  paintDisclosure(document.getElementById('host-notice-disclosure'),
    state.auth.profile && state.auth.profile.shared ? null : state.auth.disclosure);
  setMenuScope(state.auth.profile ? state.auth.profile.id : '');
}

/** Re-read the auth state after a sign-in / sign-out. True when it worked. */
async function refreshAuthQuiet() {
  try { applyAuthStatus(await api.authStatus(), { keepFeatures: false }); return true; }
  catch { return false; }
}

// ---- Sign-in screen (the lock overlay, in tiles mode) ----
let lockMode = 'keypad';                           // 'keypad' | 'tiles'
let lockCtx = { switching: false, gate: false };
let signInCtl = null;
let gateBusy = false;
let gateRun = null;       // the work of signInRequired() while it lasts

const gateOverlayOpen = () => lockCtx.gate && !dom['lock-screen'].classList.contains('hidden');

/** Sign in as `profile` with the credential its tile asked for. Throws on
 *  failure so the tile UI can show the message / start the retry countdown. */
async function signInWith(profile, opts) {
  const call = state.auth.signedIn ? api.switchProfile : api.login;
  const r = await call(profile.id, opts);
  await finishSignIn(r);
}

async function finishSignIn(r) {
  // A different person is about to see this browser. The previous session's
  // cache (drafts, queued sends, cached rows) must not outlive it -- lockToTarget
  // does the same on a lock.
  cancelLocalWrites();
  try { await ensureLocalStore().wipeTier(TIER_FULL); } catch { /* best effort */ }
  wipeStudioKeys();
  hideSignInOverlay({ force: true });
  hideSetup();
  await refreshAuthQuiet();
  state.auth.remembered = !!(r && r.remembered);
  if (r && r.profile && !state.auth.profile) state.auth.profile = r.profile;
  armSignInNotice();   // a sign-in: the notice shows again once the app is up
  await reboot();
  armIdleTimer();
  const name = (state.auth.profile && state.auth.profile.name) || '';
  toast(name ? t('signin.welcome', { name }) : t(state.auth.remembered ? 'lock.unlocked_remembered' : 'lock.unlocked'), false, { ms: 2500 });
  showPasswordCardWhenReady();
  maybeOfferKeepUnlocked();
}

/** Show the sign-in screen. gate: nothing behind it (the install lists its profiles and nobody is
 *  signed in), so it cannot be dismissed. switching: a person picking another profile. */
function showSignInScreen({ gate = false, switching = false } = {}) {
  lockCtx = { gate, switching };
  showSignInOverlay();
}

function enterGate() {
  closeAllOverlays();
  showSignInScreen({ gate: true });
  dismissBootVeil();
}

/** A 401 "signin_required" from any call, or a /ws closed with 1008: there is no session and
 *  no profile to land on. Read who we are again and start over (the gate, or the landing). */
function signInRequired() {
  if (gateBusy) return gateRun;                 // a second caller waits for the same work
  if (gateOverlayOpen()) return undefined;      // done already
  gateBusy = true;
  cancelLocalWrites();
  gateRun = (async () => {
    try { await ensureLocalStore().wipeTier(TIER_FULL); } catch { /* best effort */ }
    wipeStudioKeys();
    if (!await refreshAuthQuiet()) { state.auth.claimed = true; state.auth.signedIn = false; state.auth.profile = null; }
    await reboot();
  })().finally(() => { gateBusy = false; gateRun = null; });
  return gateRun;
}

/** The /ws closed with 1008: confirm it is the sign-in gate before acting on
 *  it, and otherwise try again slowly (never in a tight loop). */
async function onSocketPolicyClose() {
  let s = null;
  try { s = await api.authStatus(); } catch { /* offline: fall through to a slow retry */ }
  if (s && s.claimed && !s.signed_in && !s.profile) { signInRequired(); return; }
  setTimeout(() => { if (state.started && socket) socket.connect(); }, 15000);
}

// ---- First-run setup ----
function showSetupPage() {
  setupPage(dom['setup-card'], {
    setupRequired: state.auth.setupRequired,
    onSubmit: createOwner,
  });
  dom['setup-screen'].classList.remove('hidden');
  dismissBootVeil();
}
function hideSetup() { if (dom['setup-screen']) dom['setup-screen'].classList.add('hidden'); }

/** POST /api/auth/setup: creates the Owner and signs in. */
async function createOwner(vals) {
  await api.setupOwner(vals);
  announceSession();
  const wasStarted = state.started;
  hideSetup();
  await refreshAuthQuiet();
  state.auth.signedIn = true;
  armSignInNotice();
  if (wasStarted) await reboot(); else { await startApp(); showSignInNoticeWhenReady(); }
  armIdleTimer();
  toast(t('setup.done'));
}

let firstRunDismissed = false;
function paintFirstRun() {
  const card = dom['firstrun-card'];
  if (!card) return;
  let stored = false;
  try { stored = localStorage.getItem('dp-firstrun-dismissed') === '1'; } catch { /* private mode */ }
  const show = !state.auth.claimed && !state.auth.pinSet && !state.auth.setupRequired && !firstRunDismissed && !stored && state.started;
  card.hidden = !show;
}

// ---- Settings -> Account: the account block ----
// Above the sign-in "Change" select: "Create owner account" while nobody has
// claimed the install, or a dismissible nudge to set a password after a PIN
// sign-in. The nudge is only a button now (it opens the Set a password form
// below): a second password form here was the page's second "Current PIN" box.
let passwordPromptDismissed = false;
function paintAccountBlock() {
  const host = dom['sec-account'];
  if (!host) return;
  const a = state.auth;
  // Rebuild only when what it shows changes: applyAuthChrome runs on every
  // hello frame, and a rebuild would wipe a half-typed form.
  const sig = [a.claimed, a.setupRequired, canAdmin(), a.needsPassword, passwordPromptDismissed, a.pinSet, i18nLang()].join();
  if (host._sig === sig) return;
  host._sig = sig;
  host.replaceChildren();
  // The host is a row of the Sign-in card: the prompt is label + hint + its two buttons; the
  // first-account form is a block row (label, hint, then the form).
  host.classList.remove('dev-row-block', 'sec-prompt');
  host.removeAttribute('role');
  host.removeAttribute('aria-label');
  if (!a.claimed && !a.pinSet && !a.setupRequired) {
    host.classList.add('dev-row-block');
    host.append(
      el('span', { class: 'dev-row-text' }, [
        el('strong', { text: t('setup.card_title') }),
        el('span', { class: 'dev-row-hint', text: t('setup.settings_hint') }),
      ]),
      renderSetup({ setupRequired: false, onSubmit: createOwner, idPrefix: 'sec-setup' }).form,
    );
  } else if (a.claimed && canAdmin() && a.needsPassword && !passwordPromptDismissed) {
    const go = el('button', { type: 'button', class: 'btn-primary', text: t('acct.opt_pw_set') });
    go.addEventListener('click', () => openAccountForm('pw_set'));
    const later = el('button', { type: 'button', class: 'btn-secondary', text: t('setup.not_now') });
    later.addEventListener('click', () => { passwordPromptDismissed = true; paintAccountBlock(); });
    host.classList.add('sec-prompt');
    host.setAttribute('role', 'region');
    host.setAttribute('aria-label', t('password.prompt_title'));
    host.append(
      el('span', { class: 'dev-row-text' }, [
        el('strong', { text: t('password.prompt_title') }),
        el('span', { class: 'dev-row-hint', text: t('password.prompt_body') }),
      ]),
      el('div', { class: 'set-actions acct-prompt-actions' }, [go, later]),
    );
  }
  host.hidden = !host.childNodes.length;
}

// ---- Tablet: the rail is a drawer (js/rail-drawer.js, loaded the first time) ----
let railDrawer = null;
let railTries = 0;       // failed loads: a browser remembers one per address, so a retry changes it
function setRailOpen(open, opts) { if (railDrawer) railDrawer.setOpen(open, opts); else if (!open) plainRail(false); }
function leaveRail(fn) { setRailOpen(false, { focus: false }); afterBacks(fn); }
/** The module did not load: the button still opens the rail, without focus or Back handling. */
function plainRail(on) {
  dom.app?.classList.toggle('rail-open', on);
  dom['tl-bot-switch']?.setAttribute('aria-expanded', String(on));
  if (dom['rail-scrim']) dom['rail-scrim'].hidden = !on;
}
async function loadRailDrawer() {
  if (railDrawer || !isTablet()) return;
  try {
    const m = await (railTries ? import(`./rail-drawer.js?v=3&retry=${railTries}`) : import('./rail-drawer.js?v=3'));
    railDrawer ||= m.createRailDrawer({
      app: dom.app, sidebar: dom.sidebar, scrim: dom['rail-scrim'], btn: dom['tl-bot-switch'], list: dom['bot-list'],
      isTablet, mq: TABLET_MQ, historyPush, afterBacks, closeMenus: () => { closeToolsMenu(); chipMenuCtl?.close(); },
    });
  } catch (e) {
    railTries += 1;
    dom['tl-bot-switch'].disabled = false;
    console.warn('[rail]', e);
  }
}
function wireRailDrawer() {
  const b = dom['tl-bot-switch'];
  if (!b) return;
  loadRailDrawer();
  b.addEventListener('click', async () => {
    if (railDrawer) return;
    const on = b.getAttribute('aria-expanded') !== 'true';
    if (on) await loadRailDrawer();
    if (railDrawer) setRailOpen(on); else plainRail(on);
  });
  dom.app.addEventListener('click', (e) => { if (!railDrawer && !e.target.closest('#tl-bot-switch, [aria-haspopup]')) plainRail(false); });
  // The profile menu is placed once: a rotation would leave it behind.
  let width = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === width) return;
    width = window.innerWidth;
    chipMenuCtl?.close();
    if (railDrawer) return;
    plainRail(false);
    b.disabled = !isTablet() || !railTries;
    loadRailDrawer();
  });
}

/** Where Switch profile is in this layout, for the shared profile's first-visit card. */
function switchHintWhere() {
  if (isMobile()) return true;
  if (isTablet()) return 'host_notice.shared_switch_drawer';
  return dom.app?.classList.contains('rail-folded') ? 'host_notice.shared_switch_menu' : true;
}

// ---- Rail chip ----
let chipMenuCtl = null;
function wireProfileChip() {
  if (chipMenuCtl || !dom['profile-chip']) return;
  chipMenuCtl = attachChipMenu(dom['profile-chip'], {
    header: () => chipLabel(state.auth.profile, state.role),
    items: () => {
      const items = [{ act: 'settings', label: t('nav.settings'), onSelect: () => dom['manage-bots']?.click() }];
      if (state.auth.claimed && signInMode(state.auth) === 'tiles') {
        items.push({ act: 'switch', label: t('chip.switch'), onSelect: () => leaveRail(() => openSwitcher()) });
      }
      // The rail lock button's rule and name (paintLockButton).
      if (lockOffered()) items.push({ act: 'lock', label: lockLabel('chip.lock'), onSelect: () => leaveRail(() => lockNow()) });
      return items;
    },
  });
}

/** Where the rail's lock button takes you. When a lock lands on the shared default profile it is
 *  a "Sign out to <that profile>" button (a sign-out arrow), hidden while that profile is already the one in
 *  use; when a lock lands on the profile list it stays a plain Lock. */
function lockGoesHome() {
  const d = state.auth.defaultProfile;
  return state.auth.lockTarget === 'default_profile' && d && d.id ? d : null;
}
/** Is a lock (or "Go to <default profile>") on offer: signed in, and not already on the profile
 *  a lock lands on. The rail button, the profile chip's menu and the command palette share it. */
function lockOffered() {
  const home = lockGoesHome();
  const here = !!(home && state.auth.profile && state.auth.profile.id === home.id);
  return hasLock() && state.auth.signedIn && !here;
}
/** The lock action's full name: "Go to <default profile>", or `lockKey`'s plain Lock. */
function lockLabel(lockKey = 'nav.lock_now') {
  const home = lockGoesHome();
  return home ? t('nav.to_default', { name: home.name || t('nav.label_default') }) : t(lockKey);
}
function paintLockButton() {
  const btn = dom['lock-now'];
  if (!btn) return;
  const home = lockGoesHome();
  btn.classList.toggle('hidden', !lockOffered());
  btn.classList.toggle('to-default', !!home);
  const label = lockLabel();
  btn.setAttribute('aria-label', label);
  btn.title = label;
  // data-label is the phone bar's short caption; a row in the Tools & more popup (and the
  // Arrange dialog) prints the full name instead -- "Home" alone in a menu says nothing.
  btn.setAttribute('data-menu-label', label);
  if (hasDictionary()) btn.setAttribute('data-label', t(home ? 'nav.label_default' : 'nav.label_lock'));
  paintAccountLockButton(home, label);
}
/** Settings -> Account's sign-out button: the rail button's name, glyph and rule (hidden on the
 *  default profile itself, where the rail hides its button too). */
function paintAccountLockButton(home, label) {
  const b = dom['bm-lock'];
  if (!b) return;
  b.classList.toggle('hidden', !lockOffered());
  const text = b.querySelector('.bm-lock-label');
  if (text && hasDictionary()) text.textContent = label;
  const lockG = b.querySelector('.bm-lock-glyph');
  const homeG = b.querySelector('.bm-home-glyph');
  if (lockG) lockG.hidden = !!home;
  if (homeG) homeG.hidden = !home;
}

/** The rail's Switch profile button: only where there is another profile to pick. */
function paintSwitchButton() {
  const btn = dom['switch-profile'];
  if (!btn) return;
  const others = state.auth.profiles.filter((p) => !state.auth.profile || p.id !== state.auth.profile.id);
  const show = !!(state.auth.claimed && state.auth.profile && !gateActive()
    && signInMode(state.auth) === 'tiles' && others.length);
  btn.classList.toggle('hidden', !show);
}

function paintProfileChrome() {
  wireProfileChip();
  paintSwitchButton();
  const chip = dom['profile-chip'];
  const p = state.auth.profile;
  const showChip = !!(chip && state.auth.claimed && p && !gateActive());
  if (chip) {
    chip.classList.toggle('hidden', !showChip);
    if (showChip) {
      paintChip(chip, p, state.role);
      // 4.3: on the shared default profile the chip says so (on a desktop it is only a logo).
      if (p.shared) { const tip = t('chip.shared_title', { name: p.name }); chip.title = tip; chip.setAttribute('aria-label', tip); }
    }
    else if (chipMenuCtl) chipMenuCtl.close();
  }
  paintRailFold();
  // The sign-in notice says what others can see (js/host-notice.js); there is no permanent strip.
  paintFirstRun();
  paintAccountBlock();
}

// ---- Idle auto-lock (a signed-in profile only → lands on the lock target) ----
// 4.3: the timer is THIS profile's own (status idle_timeout_seconds: a User gets the User
// session length, not the Admin's lock_timeout). The tab is the authority while it is open: it
// re-arms on a person's input, and tells the server about input that sends nothing (reading,
// scrolling) with an "active" frame, at most once a minute; the server never counts the tab's
// own polls as use, so a closed or idle tab's session ends on the same clock.
let idleTimer = null;
let lastBump = 0;
let lastUse = Date.now();
let lastActiveSent = 0;
const idleSeconds = () => state.auth.idleTimeout > 0 ? state.auth.idleTimeout : (state.auth.lockTimeout || 600);
function armIdleTimer() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  lastUse = Date.now();
  if (!hasLock() || !state.auth.signedIn) return;   // only while signed in (the shared landing has no session to expire)
  if (state.auth.keepUnlocked) return;   // "Keep this device unlocked" (4.4): no auto-lock
  const ms = Math.max(30, idleSeconds()) * 1000;
  idleTimer = setTimeout(() => lockNow('idle'), ms);
}
function bumpIdle() {
  if (!hasLock() || !state.auth.signedIn || !state.started) return;
  const now = Date.now();
  lastUse = now;
  if (now - lastBump < 5000) return;   // throttle re-arming
  lastBump = now;
  armIdleTimer();
  if (now - lastActiveSent >= Math.min(60000, idleSeconds() * 1000 / 3) && socket && socket.send({ type: 'active' })) {
    lastActiveSent = now;
  }
}

// ---- 4.4: held sessions, the split lock screen, "Keep this device unlocked" ----
// docs/design/lock-resume.md. These calls go straight to fetch (not js/api.js) on purpose:
// they are few, and api.js's 401 handler would treat a wrong resume as a session that ended.

/** POST a small JSON body to an /api/auth route. Never throws: {ok, status, body}. */
async function authPost(path, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(path, {
      method: 'POST', credentials: 'same-origin', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    let b = null;
    try { b = await r.json(); } catch { /* empty */ }
    return { ok: r.ok, status: r.status, body: b };
  } catch {
    return { ok: false, status: 0, body: null };
  } finally { clearTimeout(timer); }
}

/** The browser-storage traces that would point at the profile that just locked (the
 *  owner said exact resume is not wanted, so nothing of its place is kept): its window
 *  layout key and the last-used character. Tool layout state and the theme are this
 *  device's, not a profile's. */
function forgetHeldTraces() {
  // The live regions and the toast keep their last text ("Signed in as <name>."): screen
  // readers re-read a log region, and a hidden toast is still in the DOM.
  for (const id of ['sr-live', 'sr-status', 'sr-alert']) if (dom[id]) dom[id].textContent = '';
  const toastEl = document.getElementById('toast');
  if (toastEl) { toastEl.textContent = ''; toastEl.classList.add('hidden'); }
  try {
    const drop = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      // Image Studio's per-profile draft keys are a hash of the (public) profile id: they
      // would name the held profile to anyone who hashes the sign-in tiles' ids.
      if (k && (k.startsWith('dispatch-appwin:') || k === 'dispatch-last-character'
        || k.startsWith('dispatch-imagestudio-draft:') || k.startsWith('dispatch-imagestudio-last-dismissed:')
        // The System notices open state is keyed by profile id, so it would name the profile too.
        || k.startsWith('dp-sysnotices-open:'))) drop.push(k);
    }
    for (const k of drop) localStorage.removeItem(k);
  } catch { /* storage off */ }
}

let splitCtl = null;
/** The split lock screen (main on top, an anonymous resume below). False when this browser
 *  holds nothing a credential can resume. */
function showLockSplit() {
  if (!state.auth.resumable) return false;
  if (signInCtl) { signInCtl.destroy(); signInCtl = null; }
  const ls = dom['lock-screen'];
  const host = dom['lock-split'];
  if (!ls || !host) return false;
  lockCtx = { gate: gateActive(), switching: false };
  ls.classList.add('lock-mode-split');
  ls.classList.remove('lock-mode-tiles');
  ls.removeAttribute('aria-labelledby');
  ls.removeAttribute('aria-describedby');
  ls.setAttribute('aria-label', t('lockr.screen_label'));
  host.hidden = false;
  const main = state.auth.lockTarget === 'default_profile' && state.auth.defaultProfile ? state.auth.defaultProfile : null;
  splitCtl = renderLockSplit(host, {
    main,
    resumable: true,
    onMain: () => goToMain(),
    onOthers: () => { hideLockSplit(); showSignInScreen({ gate: gateActive(), switching: !gateActive() }); },
    onResume: (secret) => resumeWith(secret),
  });
  ls.classList.remove('hidden');
  dismissBootVeil();
  setTimeout(() => { if (splitCtl) splitCtl.focus(); }, 0);
  return true;
}

function hideLockSplit() {
  const ls = dom['lock-screen'];
  const host = dom['lock-split'];
  if (splitCtl) { splitCtl.destroy(); splitCtl = null; }
  if (host) host.hidden = true;
  if (!ls || !ls.classList.contains('lock-mode-split')) return;
  ls.classList.remove('lock-mode-split');
  ls.removeAttribute('aria-label');
  ls.setAttribute('aria-labelledby', 'lock-title');
  ls.setAttribute('aria-describedby', 'lock-sub');
  ls.classList.add('hidden');
  lockCtx = { gate: false, switching: false };
}

/** "Go to main": the device stays on the main profile (the held session stays resumable,
 *  invisibly). An install with no default profile shows its profile list instead. */
function goToMain() {
  hideLockSplit();
  if (gateActive()) enterGate();
}

/** Switch profile / the landing banner: while a held session exists, the split screen comes
 *  back (that is the way back to a resume); otherwise the normal sign-in tiles. */
async function openSwitcher() {
  // Re-read the one bit first: a hold whose short throttle cooldown has passed is offered
  // again, and one that expired or was dropped is not (the cached answer may be minutes old).
  if (!state.auth.signedIn) await refreshAuthQuiet();
  if (!state.auth.signedIn && state.auth.resumable && showLockSplit()) return;
  showSignInScreen({ switching: true });
}

async function resumeWith(secret) {
  const r = await authPost('/api/auth/resume', { secret });
  if (!r.ok || !(r.body && r.body.ok)) {
    // Wrong, refused or throttled: go to main. No "try again", nothing that says whose.
    await refreshAuthQuiet();
    goToMain();
    return false;
  }
  hideLockSplit();
  cancelLocalWrites();
  try { await ensureLocalStore().wipeTier(TIER_FULL); } catch { /* the main profile's tier */ }
  wipeStudioKeys();
  await refreshAuthQuiet();
  armSignInNotice();     // only dismisses the landing banner and any popup (it shows nothing)
  rebindPushAfterResume().catch(() => {});   // a lock unbound this device's pings: hand them back (best effort)
  landHome();
  await reboot({ resumed: true });
  armIdleTimer();
  return true;
}

/** Settings -> This device: "Keep this device unlocked". */
function keepUnlockedRow() {
  const a = state.auth;
  if (!a.signedIn || !a.keepUnlockedAllowed || !allowsPersistentSession()) return null;
  const box = el('input', { type: 'checkbox', id: 'keep-unlocked', role: 'switch' });
  box.checked = !!a.keepUnlocked;
  const label = el('label', { class: 'dev-row-text', for: 'keep-unlocked' }, [
    el('strong', { text: t('lockr.keep_title') }),
    el('span', { class: 'dev-row-hint', text: t('lockr.keep_hint') }),
  ]);
  const confirm = el('div', { class: 'keep-unlocked-confirm', hidden: '' });
  const row = el('div', { class: 'dev-row keep-unlocked-row', id: 'keep-unlocked-row' }, [label, box]);
  const wrap = el('div', { class: 'keep-unlocked-wrap' }, [row, confirm]);
  const done = async (r) => {
    if (r.ok) {
      await refreshAuthQuiet();
      if (state.auth.keepUnlocked && idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      else armIdleTimer();
      toast(t(state.auth.keepUnlocked ? 'lockr.keep_on' : 'lockr.keep_off'), false, { ms: 2500 });
    } else {
      toast((r.body && r.body.detail) || t('lockr.keep_failed'), true);
    }
    box.checked = !!state.auth.keepUnlocked;
  };
  box.addEventListener('change', async () => {
    confirm.hidden = true;
    confirm.replaceChildren();
    if (!box.checked) { await done(await authPost('/api/auth/keep-unlocked', { on: false })); return; }
    let r = await authPost('/api/auth/keep-unlocked', { on: true });
    if (r.ok || r.status !== 401) { await done(r); return; }
    // Not a remembered device yet and not right after a sign-in: your PIN or password first.
    const field = el('input', { type: 'password', class: 'keep-unlocked-secret', autocomplete: 'off', maxlength: '256', 'aria-label': t('lockr.keep_secret') });
    const ok = el('button', { type: 'button', class: 'btn-primary', text: t('lockr.keep_confirm') });
    const send = async () => {
      const v = field.value; field.value = '';
      r = await authPost('/api/auth/keep-unlocked', { on: true, secret: v });
      confirm.hidden = true; confirm.replaceChildren();
      await done(r);
    };
    ok.addEventListener('click', send);
    field.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
    confirm.append(el('span', { class: 'dev-row-hint', text: t('lockr.keep_secret') }), field, ok);
    confirm.hidden = false;
    box.checked = false;
    field.focus();
  });
  return wrap;
}

/** Once per device, right after a sign-in: offer "Keep this device unlocked" (owner's
 *  phone: it opens straight into his session from then on). Never for Basic, never on a
 *  privacy device, never twice. */
const KEEP_OFFER_KEY = 'dispatch-keep-unlocked-offered';
function maybeOfferKeepUnlocked() {
  const a = state.auth;
  if (!a.signedIn || a.keepUnlocked || !a.keepUnlockedAllowed || !allowsPersistentSession()) return;
  try { if (localStorage.getItem(KEEP_OFFER_KEY)) return; localStorage.setItem(KEEP_OFFER_KEY, '1'); } catch { return; }
  const yes = el('button', { type: 'button', class: 'btn-primary', text: t('lockr.offer_yes') });
  const later = el('button', { type: 'button', class: 'btn-secondary privacy-card-later', text: t('setup.not_now') });
  const card = el('section', { class: 'privacy-card keep-unlocked-card', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'keep-offer-title' }, [
    el('h2', { class: 'privacy-card-title', id: 'keep-offer-title', text: t('lockr.keep_title') }),
    el('p', { text: t('lockr.offer_body') }),
    el('div', { class: 'privacy-card-foot' }, [later, yes]),
  ]);
  const close = () => card.remove();
  later.addEventListener('click', close);
  card.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  yes.addEventListener('click', async () => {
    close();
    const r = await authPost('/api/auth/keep-unlocked', { on: true });
    if (r.ok) {
      await refreshAuthQuiet();
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      toast(t('lockr.keep_on'), false, { ms: 2500 });
    } else toast(t('lockr.keep_failed'), true);
  });
  noticeStack().append(card);
}

// ---- Lock screen + PIN entry ----
let lockPin = '';

function renderLockDots() {
  const d = dom['lock-dots'];
  d.replaceChildren();
  const n = lockPin.length;
  for (let i = 0; i < Math.max(n, 4); i++) {
    d.append(el('span', { class: 'lock-dot' + (i < n ? ' filled' : '') }));
  }
}
function setLockError(m) {
  dom['lock-error'].textContent = m || '';
  dom['lock-error'].hidden = !m;
  // Wrong-PIN shake on the dots row (CSS no-ops it under reduced motion).
  if (m) {
    const d = dom['lock-dots'];
    d.classList.remove('shake');
    void d.offsetWidth;   // restart the animation on repeated errors
    d.classList.add('shake');
    setTimeout(() => d.classList.remove('shake'), 400);
  }
}
function cleanErr(e) { return (e && e.message ? e.message : String(e)).replace(/^\d+:\s*/, ''); }

// The sign-in card is used for two different jobs — "Locked" (a profile just
// locked) and "Sign in" (deliberate PIN entry) — so its heading pair is state, not
// markup. Move the keys rather than the text; see setI18nText.
function setLockScreenLabels(titleKey, subKey) {
  setI18nText(dom['lock-title'], titleKey);
  setI18nText(dom['lock-sub'], subKey);
}

// The sign-in overlay floats over the running app (no teardown). With more than the
// protected Admin's PIN on the install it shows profile TILES and asks for the credential the
// tile says; the 2.x keypad stays for an install whose only profile is that Admin with a PIN.
// lockCtx says why it is open: gate = nobody signed in and no landing profile (nothing behind
// it, cannot be dismissed), switching = a person picking another profile.
function showSignInOverlay() {
  hideLockSplit();
  lockPin = '';
  renderLockDots();
  setLockError('');
  hideRecover();
  lockMode = signInMode(state.auth);
  if (lockMode === 'keypad' && lockCtx.switching) { lockCtx = { gate: false, switching: false }; return; }
  const tiles = lockMode === 'tiles';
  dom['lock-screen'].classList.toggle('lock-mode-tiles', tiles);
  dom['lock-tiles'].hidden = !tiles;
  dom['lock-cancel'].hidden = lockCtx.gate;
  if (tiles) {
    setLockScreenLabels(lockCtx.switching ? 'signin.switch_title' : 'signin.title', 'signin.sub');
  } else {
    setLockScreenLabels('lock.unlock_title', 'lock.unlock_sub');
  }
  // Remember-this-device: only offered when the server has the feature on;
  // the checkbox re-arms to this device's last choice.
  const offer = (state.auth.rememberDays || 0) > 0 && allowsPersistentSession();
  dom['lock-remember-row'].classList.toggle('hidden', !offer);
  if (offer) {
    let pref = false;
    try { pref = localStorage.getItem('lc-remember') === '1'; } catch {}
    dom['lock-remember'].checked = pref;
  }
  syncLockNimRow();
  dom['lock-screen'].classList.remove('hidden');
  if (tiles) {
    if (signInCtl) signInCtl.destroy();
    signInCtl = renderSignIn(dom['lock-tiles'], {
      profiles: state.auth.profiles,
      currentId: state.auth.profile ? state.auth.profile.id : null,
      remember: () => {
        const on = !dom['lock-remember-row'].classList.contains('hidden') && dom['lock-remember'].checked;
        try { localStorage.setItem('lc-remember', on ? '1' : '0'); } catch {}
        return on;
      },
      onSubmit: signInWith,
      oidc: state.auth.oidc,
      // The card's sub-heading names the step on screen: "Pick your profile" over the
      // tiles (no second prompt line), the credential once a profile is picked.
      prompt: false,
      onStep: (step, mode) => setI18nText(dom['lock-sub'],
        step === 'tiles' ? 'signin.sub' : (mode === 'password' ? 'signin.enter_password' : 'lock.enter_pin')),
    });
  }
  // Focus and inert are NOT set here. initModalFocusGuard watches this element
  // alongside the .modal-backdrop set and owns both: a second owner here would
  // race the guard's observer, which could lift the inert this function had just set.
}
function hideSignInOverlay({ force = false } = {}) {
  // 4.4: Escape / the backdrop on the split lock screen = Go to main.
  if (dom['lock-screen'].classList.contains('lock-mode-split')) { goToMain(); return; }
  // The sign-in gate has nothing behind it: Escape / the backdrop must not close it.
  if (lockCtx.gate && !force) return;
  dom['lock-screen'].classList.add('hidden');
  dom['lock-screen'].classList.remove('lock-mode-tiles');
  dom['lock-tiles'].hidden = true;
  dom['lock-cancel'].hidden = false;
  if (signInCtl) { signInCtl.destroy(); signInCtl = null; }
  lockCtx = { gate: false, switching: false };
  lockMode = 'keypad';
  setLockScreenLabels('lock.locked', 'lock.enter_pin');
  lockPin = '';
  renderLockDots();
  setLockError('');
  hideRecover();
}

// Close every overlay that can float above the app — locking must never leave
// Settings avatars, File Server thumbnails, or a lightboxed image on screen.
function closeAllOverlays() {
  // The talking character goes first, and stays away until the person opens a chat.
  try { chatCharacter.drop(); } catch (e) { console.warn('[lock]', e); }
  setRailOpen(false, { focus: false });   // the next person starts with the drawer shut
  overlayGen += 1;   // a menu still being fetched is not opened after this
  botRailCtl?.dropDrag();
  // What the kit has over the page (the picture viewer, menus) closes first, as a lock must.
  // A part that did not load must not stop the lock: the rest of this function still runs.
  turnLine.drop();
  try { window.UIComponents?.layers?.closeAll?.(); } catch (e) { console.warn('[lock]', e); }
  // Settings carries Security, Reactions, Health and AI models as tabs now, so
  // hiding its one backdrop closes all five — the tab observer stops whatever
  // the active pane had running.
  ['botmanager-backdrop', 'fileserver-backdrop',
   'search-backdrop', 'recover-backdrop', 'tx-backdrop']
    .forEach((k) => dom[k] && dom[k].classList.add('hidden'));
  closeCropModal();          // settles a waiting face picker too
  // The tool panes are Admin-only — never leave a view alive across a lock or
  // a profile switch.
  //
  // All FOUR of them. Mail and Clients were missing here while selectBot()
  // (which closes the same set on an ordinary view change) already listed
  // them, so a session that locked with the Emails or Clients
  // tab open kept that pane painted — an iframe of the MailForge dashboard,
  // or the client pipeline, still on screen on a device that has just been
  // locked. The panes' own APIs refuse once the profile is gone, so nothing new could be
  // fetched, but the last frame stayed visible, which is exactly what Safe
  // Mode exists to prevent.
  closeToolPanes();
  // Every tool window (open or a pill) goes too: the next person sees none of them.
  closeAllTools();
  tasksUi.closeAll();
  // An app's thread hook (a detail panel, say) is operator UI
  // painted into the chat: a lock takes it down with the panes
  // above rather than leaving it on a device that has just been locked.
  unmountAppHook();
  // Never n.remove() a lightbox directly: that skips pausing the video and
  // unbinding its window-level pan listeners.
  document.querySelectorAll('.lightbox').forEach((n) => {
    if (typeof n._close === 'function') n._close(); else n.remove();
  });
  // The viewer IS a .lightbox and the sweep above closes it — this is the
  // belt-and-braces half: if its node ever left the DOM by another route, the
  // module would still hold it as the open overlay (and keep app.inert set).
  // A no-op when nothing is open.
  closeViewer();
  // Native <dialog>s (rename/confirm prompts, Cmd+K palette) live in the
  // browser top layer, above everything — they too must never survive a lock.
  document.querySelectorAll('dialog[open]').forEach((d) => { try { d.close(); } catch { /* ignore */ } });
  closeMenu();

  // Hiding a backdrop is not emptying it. Every panel above keeps its content
  // in the DOM and its data in a module-level cache, so a lock left full-access
  // material one `classList.remove('hidden')` — or one devtools inspection —
  // away: transcript lines, search snippets with message text, the file list,
  // harness job output, avatar-pool status. The roster (state.bots) goes in
  // reboot(), before the next profile's app starts. Same posture as the lightbox
  // teardown above: assume a frame slips through and leave nothing behind it.
  for (const k of ['tx-list', 'search-results', 'fs-list', 'harness-jobs', 'avatar-pool-panel']) {
    if (dom[k]) dom[k].replaceChildren();
  }
  txState = { items: [], filter: null, threadId: null, sessionKey: null, botId: null, missing: 0 };
  searchHits = [];
  harnessJobBodies.clear();
  const searchBox = dom['search-input'];
  if (searchBox) searchBox.value = '';

  // A key typed into Settings (the quick setup, an image-provider key) is a secret
  // sitting in an input value, exactly like the PIN and the recovery code — both
  // wiped after use for this reason. It must not survive a lock behind the lock
  // screen (or into the next screenshot or bug report).
  for (const id of ['qs-key', 'img-key']) {
    const k = document.getElementById(id);
    if (k) k.value = '';
  }
}

// Rebuild the app for the current mode: drop the socket + sensitive caches and
// reconnect, so the WebSocket re-handshakes at the right access level and
// messages are re-fetched (full or redacted accordingly).
async function reboot({ resumed = false } = {}) {
  announceSession();       // an app's page in its own window asks who this is now (app-sdk.js)
  state.started = false;
  cancelLocalWrites();
  if (socket) { socket.stop(); socket = null; }
  // A session change invalidates unacked sends — never replay them on
  // the new profile's socket.
  dropAllPendingSends();
  // The profile may have changed under us; drop the store and the paint gate so
  // the next startApp() rebuilds both for the profile that is in charge now.
  if (localStore) { localStore.close(); localStore = null; cachePainter = null; }
  cachedPainted.clear();
  state.drafts = new Set();
  state.messages = []; state.threads = [];
  // The roster is the signed-in profile's own (the hello frame lists it): the next profile
  // never starts with the last one's bots (the old Settings roster was wiped for the same reason).
  state.bots = [];
  state.activeThreadId = null; state.activeThread = null;
  state.unread = {}; state.thinking = {}; state.turnSince = {}; state.progress = {}; state.failed = {};
  // A lock, a sign-out or a profile switch takes the last profile's count off the icon.
  appBadgeShown = -1; syncAppBadge();
  state.streamingIds = new Set();
  // Partial reply text must not survive a lock or a profile switch.
  for (const kept of [streamBuffers, streamThoughts, streamThread]) Object.keys(kept).forEach((k) => delete kept[k]);
  streamPending.clear();
  streamPainted.clear();
  progressOpen = false;
  closeAllOverlays();
  clearChatView();
  if (gateActive()) { enterGate(); return; }   // nobody signed in, no landing profile: nothing to start
  await startApp();
  // A sign-in (or a switch to another profile) rebuilds the app like a page load:
  // a device that first opened on the sign-in screen sees the sign-in notice here.
  // 4.4: NOT on a resume: unlocking your own session on this device is not a new sign-in
  // (docs/design/lock-resume.md, "Notices on resume").
  if (!resumed) showSignInNoticeWhenReady();
}

/** The page and the server disagree about who is using this socket (a session ended or a profile was
 *  switched in another tab, or the first Admin was just created): read the status again and, if a
 *  different profile is in charge now, start over for it. Never signs anybody out. */
let reconcileBusy = false;
let reconcileRun = null;
function reconcileIdentity() {
  reconcileRun ||= runReconcile().finally(() => { reconcileRun = null; });
  return reconcileRun;
}
async function runReconcile() {
  if (reconcileBusy) return;
  reconcileBusy = true;
  try {
    const before = profileKey();
    const wasSignedIn = !!state.auth.signedIn && !state.auth.remembered;
    const idleFor = (Date.now() - lastUse) / 1000;
    const idleS = idleSeconds();
    if (!await refreshAuthQuiet()) return;
    if (profileKey() === before && !gateActive()) { applyAuthChrome(); return; }
    cancelLocalWrites();
    try { await ensureLocalStore().wipeTier(TIER_FULL); } catch { /* best effort */ }
    wipeStudioKeys();
    armSignInNotice();
    // Another profile is in charge now: start on Home. A kept selection "vanished" from the new
    // roster and the first bot's newest chat opened with the composer ready (4.3).
    landHome();
    await reboot();
    // The session lapsed while the socket was down (a reconnect's hello names the shared profile).
    if (wasSignedIn && !state.auth.signedIn) {
      forgetHeldTraces();
      if (state.auth.resumable && showLockSplit()) return;   // 4.4: the split lock screen
      showLanding(idleFor >= idleS - 60 ? 'idle' : 'lapsed', idleS);
    }
  } finally { reconcileBusy = false; }
}

// Sign out of this device and land on the lock target: the shared default profile, or the
// sign-in screen. A manual lock, the idle auto-lock and a server-signalled expiry all end here.
let lockBusy = false;
let lockRun = null;
/** An expiring session fires several triggers at once: one lock runs, and every caller gets its
 *  promise, so nobody takes it for done before it is. */
function lockToTarget(options) {
  lockRun ||= runLock(options).finally(() => { lockRun = null; });
  return lockRun;
}
/** Resolves when no lock, sign-in gate or change of profile is still taking the page down. */
const sessionSettled = () => Promise.all([lockRun, gateRun, reconcileRun]);
/** reason: 'idle' | 'manual' | 'lapsed' (a signed-in session ended) | 'default' (this device was
 *  on the shared profile and the server ended that) | '' (say nothing). */
async function runLock({ reason = '' } = {}) {
  if (lockBusy) return;
  lockBusy = true;
  try {
    // 4.4: the tab's own idle timer asks the server first. Another tab or window of this
    // browser (or a tool window this tab could not see) may have been in use: the server
    // knows (its idle clock) and refuses, and nothing is torn down. A manual lock is never
    // refused; a request that fails falls through to the lock (fail closed).
    let held = false;
    if (reason === 'idle') {
      const r = await authPost('/api/auth/lock', { reason: 'idle' });
      if (r.ok && r.body && r.body.ok === false && r.body.active) {
        if (r.body.idle_timeout_seconds) state.auth.idleTimeout = r.body.idle_timeout_seconds;
        armIdleTimer();
        return;
      }
      held = r.ok;
    }
    armSignInNotice();   // a lock: take down the previous session's popup and banner
    const p0 = state.auth.profile;
    const wasShared = !state.auth.signedIn && p0 && p0.shared ? { id: p0.id, name: p0.name } : null;
    const idleS = idleSeconds();   // the clock of the profile that is leaving, not the landing's
    // A draft debounce or cache refresh armed for this profile must not write after it left.
    cancelLocalWrites();
    // The profile's local cache goes with its session: drafts, queued sends and cached rows must
    // stop existing on a device somebody else is about to use.
    try { await ensureLocalStore().wipeTier(TIER_FULL); } catch { /* best effort */ }
    wipeStudioKeys();
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    closeAllOverlays();
    // 4.4: the session is HELD (locked, resumable with its credential), not ended.
    if (!held) await authPost('/api/auth/lock', { reason: reason || 'manual' });
    forgetHeldTraces();
    // Ask where the server landed us. If we cannot ask, fail closed: the sign-in screen.
    if (!await refreshAuthQuiet()) { state.auth.signedIn = false; state.auth.profile = null; }
    state.auth.remembered = false;
    // Land on Home: nothing selected, so no chat opens and no composer waits on the shared
    // profile. A kept selection "vanished" from the new roster and selectBot() opened the first
    // bot's newest chat (4.3: a User's next message went into the shared profile's chat).
    landHome();
    await reboot();
    // 4.4: this browser holds a session a credential can resume: the split lock screen.
    if (state.auth.resumable && showLockSplit()) return;
    if (reason !== 'default') { showLanding(reason, idleS); return; }
    // This device was on the shared profile and the server ended that: say what happened.
    if (!wasShared) return;
    const a = state.auth;
    const off = a.lockTarget === 'default_profile' && a.defaultProfile && a.defaultProfile.id === wasShared.id
      && !a.profiles.some((x) => x.id === wasShared.id);
    showLandingBanner({ text: landingText(off ? 'default_disabled' : 'default_changed', { name: wasShared.name }) });
  } finally { lockBusy = false; }
}

/** Start the next profile on Home: no bot selected and the thread list's boot-time header (the
 *  last profile's bot name and picture must not stay above an empty list). */
function landHome() {
  state.selectedBotId = null;
  dom['tl-botname'].textContent = t('app.name');
  dom['tl-model'].textContent = t('threads.pick_bot');
  const av = dom['tl-avatar'];
  if (av && av.tagName === 'IMG') av.removeAttribute('src');
  else if (av) av.textContent = '';
}

/** The banner that says why this device is on the shared profile now (stays until dismissed). */
function showLanding(reason, seconds) {
  const landed = state.auth.profile;
  if (!reason || !landed || !landed.shared || gateActive()) return;
  const canSwitch = !!dom['switch-profile'] && !dom['switch-profile'].classList.contains('hidden');
  showLandingBanner({
    text: landingText(reason, { name: landed.name, seconds }),
    onSwitch: canSwitch ? () => openSwitcher() : null,
  });
}

async function lockNow(reason = 'manual') {
  if (!hasLock() || !state.auth.signedIn) return;
  await lockToTarget({ reason });
}

/** The server says this device's session (or its shared profile) ended. */
function handleLocked() {
  if (!hasLock()) return undefined;
  if (!state.auth.signedIn) return lockToTarget({ reason: 'default' });
  if (state.auth.remembered) return lockToTarget({ reason: 'lapsed' });
  // Nobody used this tab for about its idle time: the idle sign-out. Otherwise something else
  // ended it (an Admin changed the profile, another tab signed out).
  const idleFor = (Date.now() - lastUse) / 1000;
  return lockToTarget({ reason: idleFor >= idleSeconds() - 60 ? 'idle' : 'lapsed' });
}

function keypadPress(k) {
  setLockError('');
  if (k === 'back') lockPin = lockPin.slice(0, -1);
  else if (k === 'clear') lockPin = '';
  else if (/^[0-9]$/.test(k) && lockPin.length < 32) lockPin += k;
  renderLockDots();
}

async function submitPin() {
  if (!lockPin) return;
  dom['lock-submit'].disabled = true;
  try {
    const remember = (state.auth.rememberDays || 0) > 0
      && allowsPersistentSession()          // never persist on a privacy device
      && dom['lock-remember'].checked;
    try { localStorage.setItem('lc-remember', remember ? '1' : '0'); } catch {}
    const r = await api.unlock(lockPin, remember);
    state.auth.remembered = !!(r && r.remembered);
    lockPin = '';
    hideSignInOverlay({ force: true });
    armSignInNotice();   // a sign-in: the notice shows again once the app is up
    // 3.0: the install PIN signs in as the Owner -- learn the role/profile, and
    // whether the Owner still has to set a password.
    if (await refreshAuthQuiet()) state.auth.remembered = !!(r && r.remembered);
    await reboot();
    armIdleTimer();
    toast(t(state.auth.remembered ? 'lock.unlocked_remembered' : 'lock.unlocked'), false, { ms: 2500 });
    showPasswordCardWhenReady();
  } catch (e) {
    lockPin = '';
    renderLockDots();
    setLockError(cleanErr(e) || t('lock.wrong_pin'));
  } finally {
    dom['lock-submit'].disabled = false;
  }
}

function showRecover() {
  // The recovery code resets the MAIN Admin's (install) PIN. Someone on another profile's
  // tile is told who can help instead, with no code fields to fill in. 4.3: with the
  // tiles up and none picked, ask for the profile first (it opened the Owner's form before).
  const p = signInCtl && signInCtl.picked ? signInCtl.picked() : null;
  const plan = recoverPlan({ tiles: lockMode === 'tiles', picked: p });
  if (plan === 'pick_first') {
    if (signInCtl && signInCtl.notice) signInCtl.notice(t('lock.recover_pick_first'));
    else setLockError(t('lock.recover_pick_first'));
    return;
  }
  setLockError('');
  const other = !!(p && !p.protected);
  dom['lock-recover'].classList.remove('hidden');
  // One form at a time: the PIN form (tiles or keypad) and "Forgot PIN?" step aside, so the
  // recovery form's Back is the only Back on screen.
  setPinFormAside(true);
  let title = document.getElementById('lock-recover-title');
  if (!title) {
    title = document.createElement('h3');
    title.id = 'lock-recover-title';
    title.className = 'lock-recover-title';
    dom['lock-recover'].prepend(title);
  }
  title.textContent = other ? t('lock.forgot') : t('lock.recover_owner_title');
  for (const id of ['recover-code', 'recover-new-pin', 'recover-submit']) dom[id].hidden = other;
  if (other) {
    dom['lock-recover-hint'].textContent = t('lock.recover_ask_admin');
    setTimeout(() => dom['recover-cancel'].focus(), 30);
    return;
  }
  dom['lock-recover-hint'].textContent =
    t('lock.recover_hint', { path: state.auth.recoveryPath || 'RECOVERY-CODE.txt' });
  dom['recover-code'].value = '';
  dom['recover-new-pin'].value = '';
  setTimeout(() => dom['recover-code'].focus(), 30);
}
/** Hide (or bring back) the PIN form behind the recovery form: inline display only, so the
 *  tiles/keypad mode's own hidden attributes and classes are left alone. */
function setPinFormAside(aside) {
  for (const id of ['lock-tiles', 'lock-dots', 'keypad', 'lock-submit', 'lock-forgot']) {
    if (dom[id]) dom[id].style.display = aside ? 'none' : '';
  }
}
function hideRecover() {
  dom['lock-recover'].classList.add('hidden');
  for (const id of ['recover-code', 'recover-new-pin', 'recover-submit']) dom[id].hidden = false;
  setPinFormAside(false);
}

// POST /api/auth/recover with the optional new PIN (3.0). Kept here rather than in api.js so
// the dozen api.js importers keep their ?v=; errors carry the 3.0 envelope via w5's failure().
async function postRecover(code, newPin) {
  const r = await fetch('/api/auth/recover', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(newPin ? { code, new_pin: newPin } : { code }),
  });
  if (!r.ok) throw await w5Failure(r, '/api/auth/recover');
  return r.json();
}

async function submitRecover() {
  const code = dom['recover-code'].value.trim();
  const newPin = dom['recover-new-pin'].value.trim();
  if (!code) return;
  dom['recover-submit'].disabled = true;
  try {
    const res = await postRecover(code, newPin);
    state.auth.pinSet = !!(res && res.pin_set);
    hideSignInOverlay({ force: true });
    await refreshAuthQuiet();
    await reboot();
    toast(t('lock.pin_reset'));
  } catch (e) {
    setLockError(cleanErr(e) || t('lock.wrong_code'));
    if (e && e.code === 'recovery_needs_new_pin') {
      // The code was right; only the new PIN is missing. Keep the code, ask for the PIN.
      dom['recover-submit'].disabled = false;
      setTimeout(() => dom['recover-new-pin'].focus(), 30);
      return;
    }
  } finally {
    dom['recover-submit'].disabled = false;
  }
  // Never leave the secret sitting in the DOM: a recovery code is single-use
  // and one-shot, and the field is otherwise still populated behind the lock
  // screen (and in the next screenshot / bug report).
  dom['recover-code'].value = '';
  dom['recover-new-pin'].value = '';
}

// ---- Settings -> Account: sign-in (set / change / remove PIN, password) ----
function setSecError(m) { dom['sec-error'].textContent = m || ''; dom['sec-error'].hidden = !m; }

/** Is this the protected first Admin (whose PIN is the install PIN), or an install nobody has claimed yet? */
const ownerAccountView = () => !state.auth.claimed || state.auth.protected;
/** What the signed-in profile signs in with, from its own sign-in tile: 'pin', 'password',
 *  'pin_or_password' or 'none' ('' when unknown). */
function selfCredential() {
  const a = state.auth;
  const me = a.profile && (a.profiles || []).find((p) => p.id === a.profile.id);
  return me ? String(me.credential || '') : '';
}
/** Does the signed-in profile have a PIN of its own? */
const selfHasPin = () => /pin/.test(selfCredential());

// Every string in the sign-in card that depends on server state, split out of
// activateSecurityPane() so a language switch repaints it without re-running the
// focus/value side effects.
function renderSecurityStrings() {
  const a = state.auth;
  const pinSet = a.pinSet;
  const owner = ownerAccountView();
  let key;
  if (owner) {
    if (!pinSet) key = 'security.status_none';
    else if (a.claimed && a.needsPassword) key = 'acct.status_pin_only';
    else key = a.claimed ? 'acct.status_pin_password' : 'security.status_set';
  } else if (state.role === 'admin') key = a.needsPassword ? 'acct.status_admin_nopw' : 'acct.status_admin';
  // The shared default profile cannot give itself a PIN (only an Admin can, in People & Access).
  else if (a.profile && a.profile.shared) key = 'acct.status_shared';
  else key = selfCredential() === 'none' ? 'acct.status_no_pin' : 'acct.status_member';
  setI18nText(dom['sec-status-line'], key);
  if (a.remembered) dom['sec-status-line'].append(' ', t('acct.status_remembered'));
  // The recovery note names two files on the host. Only the Owner can use them, and
  // nobody else should be shown where they are (3.8).
  const note = dom['sec-note'];
  if (note) {
    const lost = document.getElementById('sec-lost');
    if (lost) lost.hidden = !(owner && pinSet);
    if (owner && pinSet) {
      setI18nHtml(note, 'security.recovery_note', {
        recoveryPath: a.recoveryPath || 'RECOVERY-CODE.txt',
        configPath: a.configPath || 'security.yaml',
      });
    }
  }
  paintAccountChoices();
}

/** The "Change" select: one entry per thing this profile may change about how it
 *  signs in. Picking one opens exactly that form. */
function accountChoices() {
  const a = state.auth;
  const out = [];
  if (ownerAccountView()) {
    out.push(a.pinSet ? 'pin_change' : 'pin_set');
    if (a.claimed) out.push(a.needsPassword ? 'pw_set' : 'pw_change');
    if (a.pinSet) out.push('pin_remove');
  } else if (!(a.profile && a.profile.shared)) {
    // Another Admin has a password; every profile may set a PIN of its own, except the
    // shared landing profile, whose PIN only an Admin sets (People).
    if (state.role === 'admin') out.push(a.needsPassword ? 'pw_set' : 'pw_change');
    // No credential at all: the first PIN needs no "current" one (the server agrees).
    out.push(selfCredential() === 'none' ? 'my_pin_set' : 'my_pin');
  }
  return out;
}
let accountChoice = '';
function paintAccountChoices() {
  const sel = dom['acct-change'];
  const row = dom['acct-change-row'];
  if (!sel || !row) return;
  const choices = accountChoices();
  row.hidden = !choices.length;
  if (!choices.includes(accountChoice)) accountChoice = '';
  const optText = (c) => t(c === 'my_pin_set' ? 'acct.opt_pin_set' : `acct.opt_${c}`);
  sel.replaceChildren(
    el('option', { value: '', text: t('acct.change_choose') }),
    ...choices.map((c) => el('option', { value: c, text: optText(c) })));
  sel.value = accountChoice;
  // 4.3: one thing to change is a plain button ("Change my PIN"), not a one-item list.
  let one = document.getElementById('acct-change-one');
  if (!one) {
    one = el('button', { type: 'button', class: 'btn-secondary acct-change-one', id: 'acct-change-one' });
    one.addEventListener('click', () => openAccountForm(one.dataset.choice || ''));
    sel.after(one);
  }
  const single = choices.length === 1;
  one.hidden = !single;
  sel.hidden = single;
  const hint = row.querySelector('.dev-row-hint');
  if (hint) hint.hidden = single;
  if (single) { one.dataset.choice = choices[0]; one.textContent = optText(choices[0]); }
}

/** Show the form for `choice` ('' = none) and nothing else. */
function openAccountForm(choice, { focus = true } = {}) {
  accountChoice = choice || '';
  if (dom['acct-change']) dom['acct-change'].value = accountChoice;
  const pinForm = dom['sec-pin-form'];
  const pwHost = dom['acct-password-host'];
  const pinModes = ['pin_change', 'pin_set', 'pin_remove', 'my_pin', 'my_pin_set'];
  pinForm.hidden = !pinModes.includes(accountChoice);
  pwHost.hidden = !accountChoice.startsWith('pw_');
  pwHost.replaceChildren();
  setSecError('');
  dom['sec-current'].value = dom['sec-new'].value = dom['sec-confirm'].value = '';
  if (pinModes.includes(accountChoice)) {
    const needCurrent = accountChoice !== 'pin_set' && accountChoice !== 'my_pin_set';
    const needNew = accountChoice !== 'pin_remove';
    dom['sec-current-wrap'].hidden = !needCurrent;
    dom['sec-new'].closest('form').hidden = !needNew;
    dom['sec-confirm'].closest('form').hidden = !needNew;
    dom['sec-remove'].hidden = accountChoice !== 'pin_remove';
    dom['sec-save'].hidden = accountChoice === 'pin_remove';
    setI18nText(dom['sec-new-label'], needCurrent ? 'security.new_pin' : 'security.create_pin');
    setI18nText(dom['sec-save'], needCurrent ? 'security.change_pin' : 'security.set_pin');
    if (focus) setTimeout(() => (needCurrent ? dom['sec-current'] : dom['sec-new']).focus(), 40);
  } else if (accountChoice.startsWith('pw_')) {
    const a = state.auth;
    const form = renderPasswordForm({
      mode: accountChoice === 'pw_set' ? 'first' : 'change',
      // The first password is confirmed with the PIN this Admin signs in with: the install PIN
      // for the main Admin, its own PIN for another Admin (the server asks for the same).
      needsPin: accountChoice === 'pw_set' && (ownerAccountView() ? a.pinSet : selfHasPin()),
      idPrefix: accountChoice === 'pw_set' ? 'sec-pwfirst' : 'sec-pwchange',
      onSubmit: async (v) => {
        await api.changePassword(v);
        a.needsPassword = false;
        passwordPromptDismissed = true;
        toast(t('password.saved'));
        openAccountForm('', { focus: false });
        paintAccountBlock();
        renderSecurityStrings();
      },
      onDismiss: () => openAccountForm('', { focus: false }),
    }).form;
    pwHost.replaceChildren(form);
    if (focus) setTimeout(() => form.querySelector('input')?.focus(), 40);
  }
}

// The Account section came on screen: populate, clear, no focus stealing (a
// touch screen would throw the keyboard over the pane you just opened).
function activateSecurityPane() {
  renderSecurityStrings();
  openAccountForm(accountChoice, { focus: false });
  paintAccountBlock();
}

/** Who you are: picture, name, role. */
function paintAccountWho() {
  const host = dom['acct-who'];
  if (!host) return;
  const prof = state.auth && state.auth.profile;
  const spec = avatarSpec(prof || { name: t(`role.${state.role || 'admin'}`) }, { noImages: nimEnabled() });
  host.replaceChildren(
    spec.kind === 'mark' ? markNode('acct-avatar') : spec.kind === 'img'
      ? el('img', { class: 'acct-avatar', src: spec.src, alt: '', draggable: 'false' })
      : el('span', { class: 'acct-avatar acct-avatar-text', 'aria-hidden': 'true', text: spec.text }),
    el('span', { class: 'acct-who-text' }, [
      el('strong', { class: 'acct-name', text: (prof && prof.name) || t(`role.${state.role || 'admin'}`) }),
      el('span', { class: `people-role people-role-${state.role || 'admin'}`, text: t(`role.${state.role || 'admin'}`) }),
    ]),
  );
}

async function saveSecurity() {
  const cur = dom['sec-current'].value;
  const np = dom['sec-new'].value;
  const cf = dom['sec-confirm'].value;
  const minPin = state.auth.minPin || 4;
  if (accountChoice !== 'pin_set' && accountChoice !== 'my_pin_set' && !cur) { setSecError(t('security.need_current_any')); dom['sec-current'].focus(); return; }
  if (np.length < minPin) { setSecError(t('security.too_short', { count: minPin })); return; }
  if (np !== cf) { setSecError(t('security.mismatch')); return; }
  dom['sec-save'].disabled = true;
  try {
    if (accountChoice === 'my_pin' || accountChoice === 'my_pin_set') {
      // A profile changes its own PIN (the current credential confirms it), or sets its first.
      await appApi('/api/auth/pin', { method: 'POST', body: { current: cur, new: np } });
      openAccountForm('', { focus: false });
      toast(t('acct.my_pin_saved'));
      await refreshAuthQuiet();      // its tile now asks for a PIN: the choices and status follow
      renderSecurityStrings();
      return;
    }
    await api.setupPin(np, cur);
    // A new full session cookie was just issued; reconnect so the live socket
    // uses it (the old session was revoked) and the idle timer (re)starts.
    state.auth.pinSet = true;
    accountChoice = '';
    dom['botmanager-backdrop'].classList.add('hidden');
    await refreshAuthQuiet();      // 3.0: claimed / role / needs_password changed with the PIN
    await reboot();
    armIdleTimer();
    toast(t('security.saved'));
  } catch (e) {
    setSecError(cleanErr(e));
  } finally {
    // PINs do not linger in input values, success or failure.
    dom['sec-current'].value = dom['sec-new'].value = dom['sec-confirm'].value = '';
    dom['sec-save'].disabled = false;
  }
}

async function removePin() {
  const cur = dom['sec-current'].value;
  if (!cur) { setSecError(t('security.need_current')); return; }
  if (!await uiConfirm(t('security.remove_confirm'), { danger: true })) return;
  dom['sec-remove'].disabled = true;
  try {
    await api.setupPin('', cur);   // empty new PIN = remove the lock
    state.auth.pinSet = false;
    accountChoice = '';
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    dom['botmanager-backdrop'].classList.add('hidden');
    await refreshAuthQuiet();
    await reboot();                // reconnect cleanly with the lock gone
    toast(t('security.removed'));
  } catch (e) {
    setSecError(cleanErr(e));
  } finally {
    dom['sec-current'].value = dom['sec-new'].value = dom['sec-confirm'].value = '';
    dom['sec-remove'].disabled = false;
  }
}

function wireAuthEvents() {
  // Keypad + lock screen
  dom['keypad'].querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', () => keypadPress(b.dataset.k)));
  dom['lock-submit'].addEventListener('click', submitPin);
  // NIM from the lock screen. Enabling is always allowed; the disabled state
  // (set by syncLockNimRow) is what stops a device nobody is signed in on turning it back off,
  // and the guard below repeats that check because `disabled` is a DOM
  // property anyone can clear from devtools — cheap, and keeps the rule in one
  // place rather than trusting the markup.
  dom['lock-nim'].addEventListener('change', () => {
    const want = dom['lock-nim'].checked;
    if (!want && !canDisableNim(nimLocked())) { syncLockNimRow(); return; }
    setNim(want);
    applyNimChange();
  });
  dom['lock-forgot'].addEventListener('click', showRecover);
  dom['lock-cancel'].addEventListener('click', hideSignInOverlay);
  dom['recover-cancel'].addEventListener('click', hideRecover);
  dom['recover-submit'].addEventListener('click', submitRecover);
  dom['recover-code'].addEventListener('keydown', (e) => { if (e.key === 'Enter') submitRecover(); });
  // Click the dark area (outside the card) or press Esc to dismiss the sign-in.
  dom['lock-screen'].addEventListener('click', (e) => { if (e.target === dom['lock-screen']) hideSignInOverlay(); });
  window.addEventListener('keydown', (e) => {
    if (dom['lock-screen'].classList.contains('hidden')) return;
    if (e.key === 'Escape') { hideSignInOverlay(); return; }
    if (lockMode === 'tiles') return;                                // typing into the tile's own field
    if (!dom['lock-recover'].classList.contains('hidden')) return;  // typing a code
    if (/^[0-9]$/.test(e.key)) keypadPress(e.key);
    else if (e.key === 'Backspace') { e.preventDefault(); keypadPress('back'); }
    else if (e.key === 'Enter') submitPin();
  });

  // 3.0 first-run card: open Settings -> Security (the Create owner account
  // form), or put it away on this browser.
  dom['firstrun-open'].addEventListener('click', () => { dom['firstrun-card'].hidden = true; openSettingsTab('account#signin'); });
  dom['firstrun-dismiss'].addEventListener('click', () => {
    firstRunDismissed = true;
    dom['firstrun-card'].hidden = true;
    try { localStorage.setItem('dp-firstrun-dismissed', '1'); } catch { /* private mode */ }
  });

  // Lock / logout buttons
  dom['lock-now'].addEventListener('click', () => lockNow());
  dom['switch-profile'].addEventListener('click', () => openSwitcher());
  dom['bm-lock'].addEventListener('click', () => lockNow());

  // Settings -> Account -> Sign-in: the Change select opens one form; its own
  // buttons save. The section controller activates it like every other pane.
  dom['acct-change'].addEventListener('change', () => openAccountForm(dom['acct-change'].value));
  dom['sec-cancel'].addEventListener('click', () => openAccountForm('', { focus: false }));
  dom['sec-save'].addEventListener('click', saveSecurity);
  dom['sec-remove'].addEventListener('click', removePin);
  [dom['sec-current'], dom['sec-new'], dom['sec-confirm']].forEach((inp) =>
    inp.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (accountChoice === 'pin_remove') removePin(); else saveSecurity();
    }));

  // Idle auto-lock activity
  ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel'].forEach((ev) =>
    window.addEventListener(ev, bumpIdle, { passive: true }));
  // Coming back to a backgrounded app.
  //
  // The idle-lock timer is a plain setTimeout, and browsers freeze those on a
  // backgrounded tab — so on a phone it commonly never fires and this check is
  // the ONLY thing that re-validates a signed-in session against the server's
  // own idle clock. It used to do that with the previous session still painted:
  // thread list, message text, avatars, whatever was open when the phone went
  // into a pocket, readable by whoever picked it up, for as long as the request
  // took. `.catch(() => {})` meant a network error on the first tick of a radio
  // reconnect left it there indefinitely.
  //
  // Now: cover first, synchronously, before anything is awaited. Then a
  // time-boxed check. Then fail CLOSED — a check that did not succeed is
  // treated as locked, because the alternative is treating "I could not ask"
  // as "yes, still signed in".
  //
  // 4.4 (docs/design/lock-resume.md, cause c): "fail closed" means the COVER stays, not that
  // the device signs itself out. A phone that wakes before its radio does (or while the
  // server restarts) used to land here and POST /api/auth/lock, which ended the session
  // and forgot the remembered device. Now only the server's answer decides; until it
  // answers, the cover stays up and the check retries (2 s doubling to 30 s, and at once
  // when the browser says it is online again).
  const wake = createWakeCover({
    ask: () => api.authStatus(),
    inPage: '#app',
    before: () => { closeMenu(); return splitCtl; },   // a menu lies above the cover
    // Locked: the cover stays until the last person's things are down, also when an earlier check
    // or another trigger began that.
    settled: async (s) => {
      if (s.claimed && !s.signed_in && !s.profile) await signInRequired();
      else if (state.auth.signedIn && !s.signed_in) await handleLocked();
      await sessionSettled();
    },
    // What was hidden lost the focus: the picture's keys, the voice chat, the PIN field.
    focus: (hadSplit, had) => {
      const screen = dom['lock-screen'].classList.contains('hidden') ? null : dom['lock-screen'];
      if (splitCtl && splitCtl !== hadSplit) { splitCtl.focus(); return; }
      if (!screen || screen.contains(had)) refocus(null, had);
      if (screen && document.activeElement === document.body) focusIntoModal(screen);   // a profile's tile
    },
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!(hasLock() && state.started)) return;
    wake.check();
  });
}

// Coming back to the page reconnects at once: a page restored from the back-forward
// cache (pageshow persisted), a phone that woke the app, a network that returned.
function wireWake() {
  const wake = () => { if (state.started && socket) socket.wake(); };
  window.addEventListener('pageshow', (e) => { if (e.persisted) wake(); });
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
}

// ===================== Boot =====================

// The rail, tab bar, chat header and composer ship their line icons in index.html. Two
// controls still ship a text arrow in the markup (the thread list's collapse and expand
// handles); they get the shared line icon here. Re-running this is a no-op.
function iconifyChrome() {
  for (const [sel, icon] of [
    ['#expand-threads', RAIL_ICONS.forward],
    ['#collapse-threads', RAIL_ICONS.back],
  ]) {
    const host = document.querySelector(sel);
    if (!host || !icon || host.querySelector('svg')) continue;
    host.replaceChildren(railIcon(icon));
  }
}

// A `<span data-icon="pin">` anywhere in `root` gets that RAIL_ICONS entry: no id list to
// keep in sync, so a new menu item just needs the attribute. Safe to call again on freshly
// inserted DOM (a modal's contents, say): already-filled spans are skipped.
function iconifyDataIcons(root = document) {
  for (const host of root.querySelectorAll('[data-icon]')) {
    const icon = RAIL_ICONS[host.dataset.icon];
    if (!icon || host.querySelector('svg')) continue;
    host.replaceChildren(railIcon(icon));
  }
}

async function startApp() {
  if (state.started) return;
  state.started = true;
  iconifyChrome();
  iconifyDataIcons();
  // A picture the retention setting removed answers 410: show "image expired", not a broken image.
  installExpiredImages({ t, el, icon: spriteIcon });
  // Delegated code-block / file-path copy handlers (idempotent, survives
  // re-render + streaming since it binds on document, not per message).
  // A plain click on a file path opens it in the local viewer; Shift/Alt-click
  // and a long-press still copy the path (markdown.js owns that split). Only an Admin
  // may open host paths: the check is belt-and-braces, since a non-Admin render never
  // produces a file link in the first place.
  installMarkdownHandlers(toast, {
    onOpenFile: (path) => { if (canAdmin()) openViewer({ path }); },
  });
  // Stale unread dots (>24h) auto-dismiss at render time; navigation and WS
  // events already re-render, but a re-paint on an idle, untouched tab lets a
  // dot that has just crossed the 24h line clear itself without interaction.
  // Only fires while something is actually unread, so an idle app stays quiet.
  if (!state.staleUnreadTimer) {
    state.staleUnreadTimer = setInterval(() => {
      if (Object.keys(state.unread).length) { renderSidebar(); renderThreads(); }
    }, 15 * 60 * 1000);
  }
  try {
    const r = await api.bots();   // the server lists exactly what this profile may use
    state.bots = r.bots || [];
  } catch (e) {
    // A 401 means the session ended under us: the WS `hello` (or the 401 handler) will sort out
    // who we are now. Never leave the app dead with no socket.
    if (e.status !== 401) toast(t('toast.bots_failed', { error: e.message }), true);
  }
  // Quick actions. Non-blocking; when the list
  // lands over an empty-thread welcome block, repaint that block so its chips
  // appear without waiting for a thread switch.
  refreshQuickActions();
  // Feature flags. reboot() re-runs startApp() after a sign-in or a switch. NON-BLOCKING: the status
  // probe shells out to systemctl server-side and can take seconds on a slow
  // boot — it must never hold the first paint (and the boot veil) hostage.
  // Refresh the feature inventory FIRST, and only then probe. reboot() calls
  // startApp() directly rather than refreshAuthAndBoot(), so after an unlock
  // `state.auth.features` was still the LOCKED payload — `{}`, which is
  // truthy but says nothing. `features.harness === false` was therefore
  // false, the probes ran, and an install with the harness switched off
  // answered 404 on every unlock. The requests are
  // harmless; the console errors the browser writes for them are not — they
  // are the first thing anyone looks at when something else breaks.
  ensureFeatures().finally(async () => {
    // Still non-blocking for first paint (this whole chain is detached);
    // awaited only so a `#tool=<id>` deep link to a builtin sees its
    // feature flag before it tries to open it.
    await Promise.allSettled([
      refreshHarnessFeature(),
      refreshStudioForgeFeature(),
      refreshMailFeature(),
      refreshClientsFeature(),
      loadTools(),
    ]);
    // The app rows are in now: a thread already on screen that belongs to
    // an app's bot gets its name and its hook.
    if (state.activeThread) renderChatHeader();
    // The feature inventory is in: mount the installed extensions (their
    // tiles join the rail, so before a #tool= deep link resolves).
    await extLoader.refresh().catch(() => {});
    openFromHash();
  });
  applyAuthChrome();
  renderSidebar();
  // Land on the bots list — nothing preselected; chats load when the user
  // picks a bot.
  clearChatView();
  renderThreads();

  // A device that boots already signed out (session cookie gone, server session expired) never went
  // through lockToTarget, so the last profile's drafts, queued sends and cached rows would stay on
  // disk indefinitely. Same promise as a lock: a device nobody is signed in on keeps none of it.
  if (hasLock() && !state.auth.signedIn) {
    try { await ensureLocalStore().wipeTier(TIER_FULL); } catch { /* best effort */ }
    wipeStudioKeys();
  }
  // BEFORE the socket: restored outbox frames have to be in pendingSends by the
  // time the first 'open' fires, so the ordinary replay path sends them and
  // nothing needs a second delivery mechanism.
  await restoreLocalState();

  getSocket().connect();

  if (POPOUT) {
    await bootPopout();
  } else {
    // Anchor the history root on the bots screen (the app's main screen) so
    // Back from deeper views never leaves the app in one step.
    history.replaceState({ view: 'bots' }, '');
    if (isMobile()) setView('bots');
    // /?thread=<id>: a tapped push notification opening a fresh window. Drop
    // the query from the address bar, then open the thread by the same rules
    // an app's open-thread uses (the server refuses a thread this profile does not own).
    const linked = POPOUT_PARAMS.get('thread');
    if (linked) {
      history.replaceState({ view: 'bots' }, '', '/');
      openFromPing(linked);
    }
    // /?shortcut=new|search: the home-screen icon's shortcuts (manifest.webmanifest).
    // Once per launch: startApp runs again after an unlock, and must not make another chat.
    const shortcut = POPOUT_PARAMS.get('shortcut');
    POPOUT_PARAMS.delete('shortcut');
    if (shortcut) {
      history.replaceState({ view: 'bots' }, '', '/');
      if (shortcut === 'new') void newChatFromTab();
      else if (shortcut === 'search') openSearch();
    }
  }
  noteIfUpdated();
  // A tapped notification while the app is already open (sw.js
  // notificationclick focuses this window and posts the thread id).
  navigator.serviceWorker?.addEventListener('message', (ev) => {
    const d = ev.data;
    if (d && d.type === 'dispatch:open-thread' && typeof d.thread_id === 'string') {
      openFromPing(d.thread_id);
    }
  });
  try { setThreadListCollapsed(localStorage.getItem('tl-collapsed') === '1'); } catch {}
  refreshUnread();
  armIdleTimer();
  dismissBootVeil();   // first real render is on screen — fade the veil away
}

// An open app reloads itself onto a new version while hidden (index.html, controllerchange).
// Say so once when it comes back, so a changed screen is not a surprise. The flag is set
// here, not in the inline script (its hash is pinned in the CSP).
function watchForUpdate() {
  const sw = navigator.serviceWorker;
  if (!sw || !sw.controller) return;               // first install: nothing was replaced
  sw.addEventListener('controllerchange', () => {
    if (performance.now() < 15000) return;         // a cold start does not reload (index.html)
    try { sessionStorage.setItem('dispatch-updated', '1'); } catch {}
  });
}
function noteIfUpdated() {
  let was = false;
  try { was = sessionStorage.getItem('dispatch-updated') === '1'; sessionStorage.removeItem('dispatch-updated'); } catch {}
  if (!was) return;
  toast(t('toast.updated'));   // toast() announces it: one announcement, not three
}

// The boot veil (index.html) hides the assembling UI until the first real
// render. Fades out via the .gone transition, then leaves the DOM entirely.
// Safe to call repeatedly (reboot() re-runs startApp after lock/unlock).
function dismissBootVeil() {
  // Tells the index.html fail-safe that boot reached its end, so it stops
  // watching and never uncovers a half-built shell.
  window.__bootDone = true;
  const v = document.getElementById('boot-veil');
  if (!v) return;
  v.classList.add('gone');
  setTimeout(() => v.remove(), 500);
}

// Popout boot: open exactly the requested conversation. The window is narrow,
// so the mobile view logic kicks in — pin the view to the chat pane; the
// popout CSS hides every other affordance. The popout inherits whatever
// profile this device's session has.
async function bootPopout() {
  const botId = POPOUT_PARAMS.get('bot');
  const threadId = POPOUT_PARAMS.get('thread');
  if (botId) await selectBot(botId);
  if (threadId && state.threads.some((th) => th.id === threadId)) {
    await openThread(threadId);
  } else if (threadId) {
    // Thread gone (deleted, or a stale link) — selectBot already landed on the
    // bot's newest chat on desktop; say why this isn't the one asked for.
    toast(t('chat.popout_gone'));
  }
  if (isMobile()) setView(state.activeThreadId ? 'chat' : 'threads');
  history.replaceState({ view: 'chat' }, '');
}

/** Re-ask for the auth state shortly, after a failed check.
 *
 *  A failed check assumed "signed out", which is the safe direction but also the wrong one for a
 *  person whose network merely blinked -- without this they would sit at the sign-in screen until
 *  something else happened to re-check. One delayed retry (repeated while the network is down);
 *  if the answer is that someone may be using the app after all, the app starts.
 */
let _authRecheckTimer = null;
function authRecheckSoon(delayMs = 3000) {
  if (_authRecheckTimer) return;
  _authRecheckTimer = setTimeout(async () => {
    _authRecheckTimer = null;
    let s;
    try { s = await api.authStatus(); } catch { authRecheckSoon(8000); return; }
    applyAuthStatus(s, { keepFeatures: true });
    // The first check of this page load failed (a phone's cold start: its radio or VPN was not up
    // yet) and the real answer says this browser holds a locked session: the split lock screen,
    // exactly as the boot path shows it. Without this the page settled on the main profile and the
    // way back to "Resume previous session" was hidden behind Switch profile.
    if (state.auth.resumable && !state.auth.signedIn) {
      forgetHeldTraces();
      if (gateActive()) { closeAllOverlays(); dismissBootVeil(); showLockSplit(); return; }
      hideSignInOverlay({ force: true });
      await reboot();
      showLockSplit();
      return;
    }
    if (gateActive()) { showSignInScreen({ gate: true }); return; }   // repaint with the real tiles
    hideSignInOverlay({ force: true });
    await reboot();
  }, delayMs);
}

async function refreshAuthAndBoot() {
  let s;
  try { s = await api.authStatus(); }
  catch (e) {
    // No status = nothing answered: say that, not the browser's "Failed to fetch".
    toast(e.status ? t('toast.auth_failed', { error: e.message }) : t('toast.offline'), true);
    // FAIL CLOSED. This used to synthesise "there is no PIN anywhere and you are fully
    // signed in" -- the most permissive answer available, chosen for the one case where we know
    // the least. On an Android cold start the radio is often still reconnecting, so this is the
    // ordinary path, not an exotic one. The server never trusted any of it (every route and every
    // broadcast gates on the real session cookie); what was wrong was the CHROME.
    //
    // Assume nobody is signed in instead, and let the retry below correct it.
    s = { pin_set: true, claimed: true, signed_in: false, profile: null };
    authRecheckSoon();
  }
  applyAuthStatus(s);
  // First run on a network install: the first Admin is created with the setup token
  // from the server log, before anything else works. Nothing to start yet.
  if (!state.auth.claimed && state.auth.setupRequired) { showSetupPage(); return; }
  // 4.4: this browser holds a locked session (it was signed in and is locked now): the split
  // lock screen, over the main profile (or over the profile list on a gated install).
  if (state.auth.resumable && !state.auth.signedIn) {
    forgetHeldTraces();
    if (gateActive()) { closeAllOverlays(); dismissBootVeil(); showLockSplit(); return; }
    await startApp();
    showLockSplit();
    return;
  }
  // Nobody signed in and no landing profile (the install lists its profiles): the sign-in screen.
  if (gateActive()) { enterGate(); return; }
  // Otherwise the app starts: signed in, or on the shared default profile an unsigned device lands on.
  await startApp();
}

// ===================== Search messages =====================
let searchTimer = null;
let searchHits = [];
function openSearch() {
  dom['search-backdrop'].classList.remove('hidden');
  dom['search-input'].value = '';
  dom['search-results'].replaceChildren();
  dom['search-results'].append(el('div', { class: 'cmdk-empty', text: t('search.prompt') }));
  searchHits = [];
  // Suppress the section heads while the search modal is up (the threads
  // list is visible behind it on desktop, so a single hit could otherwise
  // appear under a misleading section header).
  if (dom['threads']) renderThreads();
  setTimeout(() => dom['search-input'].focus(), 30);
}
function closeSearch() {
  dom['search-backdrop'].classList.add('hidden');
  // The thread list is visible behind the search modal on wide viewports,
  // and section heads are suppressed while the modal is open. Re-render now
  // so the heads return the moment the user closes search — without this,
  // the list stays flat until the next WS frame or user action repaints it.
  if (dom['threads']) renderThreads();
}
let searchSeq = 0;
async function runSearch(q) {
  q = (q || '').trim();
  // Sequence token: a slow earlier query resolving after a newer one must not
  // overwrite the newer results (Enter would then open a hit from stale text).
  const seq = ++searchSeq;
  const box = dom['search-results'];
  box.replaceChildren();
  if (!q) { box.append(el('div', { class: 'cmdk-empty', text: t('search.prompt') })); return; }
  try {
    const r = await api.search(q);
    if (seq !== searchSeq) return;
    searchHits = r.results || [];
    renderSearchResults(q);
  } catch (e) { if (seq === searchSeq) box.append(el('div', { class: 'cmdk-empty', text: e.message })); }
}
// Backend wraps FTS matches with the U+E000 / U+E001 Private Use markers
// (database.py FTS_MARK_OPEN/CLOSE); turn them into <mark>. These replaced the
// old U+2068/U+2069 bidi isolates, which carried real directional semantics and
// would have misrendered right-to-left search results.
function highlightSnippet(snippet) {
  const span = el('span');
  String(snippet || '').split(/[\ue000\ue001]/).forEach((p, i) => {
    if (i % 2 === 1) span.append(el('mark', { text: p }));
    else span.append(document.createTextNode(p));
  });
  return span;
}
function renderSearchResults(q) {
  const box = dom['search-results']; box.replaceChildren();
  if (!searchHits.length) { box.append(el('div', { class: 'cmdk-empty', text: t('search.no_results', { query: q }) })); return; }
  // The same words found again in the same chat (a repeated answer) are one row with
  // a count: six identical "Route Distance Hut…" rows could not be told apart.
  const groups = new Map();
  for (const h of searchHits) {
    const key = `${h.thread_id}\u0000${toPlainPreview(h.snippet)}`;
    if (groups.has(key)) groups.get(key).more.push(h);
    else groups.set(key, { h, more: [] });
  }
  const hitRow = (h) => {
    const bot = botById(h.bot_id);
    const row = el('div', { class: 'search-hit', tabindex: '0', role: 'button' }, [
      el('div', { class: 'sh-top' }, [
        el('span', { class: 'sh-bot', text: (bot && bot.name) || h.bot_id }),
        el('span', { text: t('search.hit_meta', { title: h.title || t('cmdk.sub_chat'), when: relTime(h.created_at) }) }),
      ]),
      // The excerpt is a fragment of the stored markdown: shown raw it read
      // "**Valley trail**" and "| 24 km |". The thread-list reducer drops the
      // syntax and keeps the words (and the match markers) in order.
      el('div', { class: 'sh-snip' }, [highlightSnippet(toPlainPreview(h.snippet))]),
    ]);
    row.addEventListener('click', () => openSearchHit(h));
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSearchHit(h); }
    });
    return row;
  };
  for (const { h, more } of groups.values()) {
    box.append(hitRow(h));
    if (!more.length) continue;
    const all = el('button', { type: 'button', class: 'sh-more', text: t('search.more_same', { count: more.length }) });
    all.addEventListener('click', () => { const rows = more.map(hitRow); all.replaceWith(...rows); rows[0].focus(); });
    box.append(all);
  }
}
async function openSearchHit(h) {
  closeSearch();
  if (state.selectedBotId !== h.bot_id) await selectBot(h.bot_id);
  await openThread(h.thread_id);
}

// ===================== Recovery & Export =====================
function openRecovery() {
  dom['botmanager-backdrop'].classList.add('hidden');
  dom['recover-result'].textContent = '';
  // Restoring from the agent runtime's transcripts reads session stores outside the data folder:
  // host tier, the Owner's alone since 4.3 (the routes answer 403 host_owner_only to a second
  // Admin). Everyone exports their own chats.
  const adminPart = document.getElementById('recover-admin');
  if (adminPart) adminPart.hidden = !isHostRole();
  dom['recover-backdrop'].classList.remove('hidden');
}
function closeRecovery() { dom['recover-backdrop'].classList.add('hidden'); }
function doExport(fmt) {
  // Content-Disposition makes this download without navigating away.
  window.location.href = api.exportUrl(fmt);
}
async function doRecoverAll() {
  dom['recover-result'].textContent = t('recovery.scanning');
  try {
    const r = await api.recoverAll();
    dom['recover-result'].textContent =
      t('recovery.recovered_summary', { count: r.recovered, threads: r.threads_scanned });
    if (r.recovered && state.selectedBotId) await resync();
  } catch (e) { dom['recover-result'].textContent = e.message; }
}

// ===================== Transcript bridge (raw viewer + session browser) =====================
// [kind, translation key] — the chip labels are resolved at render time so a
// language switch repaints them without rebuilding this table.
const TX_KINDS = [['text', 'transcript.filter_text', RAIL_ICONS.messages], ['note', 'transcript.filter_note', RAIL_ICONS.rename],
  ['user', 'transcript.filter_user', RAIL_ICONS.user], ['tool', 'transcript.filter_tool', RAIL_ICONS.tools],
  ['tool_result', 'transcript.filter_tool_result', RAIL_ICONS['viewer-download']],
  ['thinking', 'transcript.filter_thinking', RAIL_ICONS.brain]];
let txState = { items: [], filter: null, threadId: null, sessionKey: null, botId: null, missing: 0 };
function txDefaultFilter() { return new Set(TX_KINDS.map(([k]) => k)); }

async function openThreadTranscript(threadId) {
  const th = state.threads.find((x) => x.id === threadId) || state.activeThread;
  const botId = (th && th.bot_id) || state.selectedBotId;
  setI18nText(dom['tx-title'].querySelector('[data-i18n]') || dom['tx-title'], 'transcript.title');
  dom['tx-import'].hidden = true;
  dom['tx-filter'].replaceChildren();
  dom['tx-list'].replaceChildren();
  dom['tx-list'].append(el('div', { class: 'cmdk-empty', text: t('transcript.loading') }));
  dom['tx-backdrop'].classList.remove('hidden');
  try {
    const r = await api.ocTranscript({ botId, threadId });
    txState = { items: r.items || [], filter: txDefaultFilter(), threadId,
      sessionKey: r.session_key, botId, missing: r.missing_from_dispatch || 0 };
    renderTranscript(r);
  } catch (e) {
    dom['tx-list'].replaceChildren();
    dom['tx-list'].append(el('div', { class: 'cmdk-empty', text: e.message }));
  }
}
function renderTranscript(meta) {
  dom['tx-summary'].textContent = meta.found
    ? t('transcript.summary', { items: txState.items.length, missing: meta.missing_from_dispatch || 0 })
    : t('transcript.none');
  const fwrap = dom['tx-filter']; fwrap.replaceChildren();
  for (const [k, labelKey, icon] of TX_KINDS) {
    const chip = el('button', { class: 'tx-chip' + (txState.filter.has(k) ? ' on' : '') }, iconLabel(icon, t(labelKey)));
    chip.addEventListener('click', () => {
      if (txState.filter.has(k)) txState.filter.delete(k); else txState.filter.add(k);
      chip.classList.toggle('on'); renderTxList();
    });
    fwrap.append(chip);
  }
  const imp = dom['tx-import'];
  if (txState.threadId && txState.missing > 0) { imp.hidden = false; setI18nText(imp.querySelector('[data-i18n]') || imp, 'transcript.import_count', { count: txState.missing }); }
  else imp.hidden = true;
  renderTxList();
}
function renderTxList() {
  const box = dom['tx-list']; box.replaceChildren();
  const items = txState.items.filter((it) => txState.filter.has(it.kind));
  if (!items.length) { box.append(el('div', { class: 'cmdk-empty', text: t('transcript.filter_empty') })); return; }
  for (const it of items) {
    const deliverable = it.kind === 'text' || it.kind === 'note';
    const head = el('div', { class: 'tx-head' }, [
      el('span', { class: `tx-kind ${it.kind}`, text: it.kind.replace('_', ' ') }),
      it.name ? el('span', { text: it.name }) : null,
      (deliverable && !it.in_db)
        ? el('span', { class: 'tx-badge-new', text: t('transcript.not_saved'), title: t('transcript.not_saved_title') })
        : null,
    ].filter(Boolean));
    box.append(el('div', {
      class: 'tx-item' + (it.kind === 'text' ? ' is-text' : '') + (it.in_db ? ' indb' : ''),
    }, [head, el('div', { class: 'tx-body', text: it.text || '' })]));
  }
}
function closeTx() { dom['tx-backdrop'].classList.add('hidden'); }
async function txImportMissing() {
  if (!txState.threadId) return;
  dom['tx-import'].disabled = true;
  try {
    const r = await api.recoverThread(txState.threadId);
    toast(r.recovered ? t('transcript.imported', { count: r.recovered }) : t('transcript.nothing_missing'));
    if (r.recovered && txState.threadId === state.activeThreadId) {
      await openThread(txState.threadId, { background: true });
    }
    await openThreadTranscript(txState.threadId);   // refresh flags
  } catch (e) { toast(e.message, true); }
  finally { dom['tx-import'].disabled = false; }
}
async function syncThreadFromOpenClaw(threadId) {
  toast(t('recovery.pulling'));
  try {
    const r = await api.recoverThread(threadId);
    toast(r.recovered ? t('recovery.recovered', { count: r.recovered }) : t('recovery.up_to_date'));
    if (r.recovered && threadId === state.activeThreadId) {
      await openThread(threadId, { background: true });
    }
  } catch (e) { toast(e.message, true); }
}

// Session browser: lists ALL of an agent's OpenClaw sessions — including cron /
// subagent / dashboard / main sessions DisPatch never created — and lets you
// view or import any of them. The doorway to messages that never reach DisPatch.
async function openSessionBrowser() {
  const botId = state.selectedBotId;
  if (!botId) { toast(t('sessions.pick_bot_first'), true); return; }
  dom['recover-backdrop'].classList.add('hidden');
  const bot = botById(botId);
  setI18nText(dom['tx-title'].querySelector('[data-i18n]') || dom['tx-title'], 'sessions.title', { name: (bot && bot.name) || botId });
  dom['tx-summary'].textContent = t('sessions.summary');
  dom['tx-filter'].replaceChildren();
  dom['tx-import'].hidden = true;
  dom['tx-list'].replaceChildren();
  dom['tx-list'].append(el('div', { class: 'cmdk-empty', text: t('sessions.loading') }));
  dom['tx-backdrop'].classList.remove('hidden');
  try {
    const r = await api.ocSessions(botId);
    renderSessionList(botId, r.sessions || []);
  } catch (e) {
    dom['tx-list'].replaceChildren();
    dom['tx-list'].append(el('div', { class: 'cmdk-empty', text: e.message }));
  }
}
function renderSessionList(botId, sessions) {
  const box = dom['tx-list']; box.replaceChildren();
  if (!sessions.length) { box.append(el('div', { class: 'cmdk-empty', text: t('sessions.empty') })); return; }
  for (const s of sessions) {
    let when = '';
    try { when = relTime(new Date(s.mtime * 1000).toISOString()); } catch { /* ignore */ }
    const head = el('div', { class: 'tx-head' }, [
      el('span', { class: `tx-kind ${(s.kind === 'thread' || s.kind === 'daily') ? 'text' : 'tool'}`, text: s.kind }),
      el('span', { text: t('sessions.meta', { when, size: fileSize(s.size) }) }),
      // Classes, not an inline `style` attribute: those are blocked by the
      // page's CSP (style-src 'self', no 'unsafe-inline'). See index.html.
      el('span', { class: `tx-badge-new${s.in_dispatch ? ' is-saved' : ''}`,
        text: t(s.in_dispatch ? 'transcript.saved' : 'transcript.not_saved'),
        title: t(s.in_dispatch ? 'transcript.saved_title' : 'transcript.not_saved_title') }),
    ]);
    const actions = el('div', { class: 'recover-row tx-item-actions' }, [
      el('button', { class: 'btn-secondary', text: t('sessions.view'), onclick: () => viewSession(botId, s.session_key) }),
      s.in_dispatch ? null
        : el('button', { class: 'btn-primary', text: t('sessions.import'), onclick: () => importSession(botId, s.session_key) }),
    ].filter(Boolean));
    box.append(el('div', { class: 'tx-item' },
      [head, el('div', { class: 'tx-body', text: s.session_key }), actions]));
  }
}
async function viewSession(botId, sessionKey) {
  dom['tx-import'].hidden = true;
  dom['tx-list'].replaceChildren();
  dom['tx-list'].append(el('div', { class: 'cmdk-empty', text: t('transcript.loading') }));
  try {
    const r = await api.ocTranscript({ botId, sessionKey });
    txState = { items: r.items || [], filter: txDefaultFilter(), threadId: null, sessionKey, botId, missing: 0 };
    renderTranscript(r);
  } catch (e) {
    dom['tx-list'].replaceChildren();
    dom['tx-list'].append(el('div', { class: 'cmdk-empty', text: e.message }));
  }
}
async function importSession(botId, sessionKey) {
  try {
    const r = await api.importSession(botId, sessionKey);
    toast(t('sessions.imported', { count: r.imported }));
    if (botId === state.selectedBotId) await resync();
    closeTx();
  } catch (e) { toast(e.message, true); }
}

// The search button advertises the chord for THIS platform — ⌘ doesn't exist off
// macOS/iOS. The chord itself is syntax; only the sentence around it is
// translated, so the title is rebuilt from JS instead of by the DOM pass.
let searchIsApple = false;
function applySearchShortcutTitle() {
  const btn = dom['search-btn'];
  if (!btn) return;
  btn.title = t('threads.search_shortcut', { shortcut: (searchIsApple ? '⌘' : 'Ctrl+') + '/' });
}

// ===================== Gear-rail labels (phone "Bots" page) =====================
// On phones the gear rail becomes a stack of full-width buttons and each one
// grows a text label beside its glyph. Those labels used to be hard-coded
// ENGLISH strings in app.css (`content: "Settings"`) — untranslatable by
// construction, and two buttons (⚡ Reactions, 🩺 Dashboard) never got one at
// all, so they read as bare glyphs next to six labelled neighbours.
//
// The CSS now renders `content: attr(data-label)`; this is what fills that
// attribute in, from the same locale files as everything else. It runs on boot
// and again on every language switch (reRenderForLocale), so the labels track
// the picker. Desktop pays nothing: the ::after is only shown by the phone
// media query, but the attribute is harmless there.
// Two of these reuse a key that already says exactly the right word in all
// eight locales (nav.settings "Settings", nav.theme "Theme") — a second key
// with identical text is just another thing to keep translated. The rest are
// new nav.label_* keys, short on purpose.
const RAIL_LABELS = {
  'manage-bots': 'nav.settings',
  'theme-toggle': 'nav.theme',
  'switch-profile': 'nav.label_switch',
  'fs-chip': 'nav.label_files',
  // The popup rows (js/railmenu.js) print data-label, so Tasks needs one too.
  'tasks-btn': 'tasks.nav_title',
  // (⚡ 🩺 🔌 left the rail for Settings sections; their old label keys are gone.)
};
function applyRailLabels() {
  // No dictionary at all (both fetches failed) => leave the buttons as their
  // glyphs. t() would hand back humanized keys — "Label send file" — which is
  // worse than the unlabelled state these buttons shipped with.
  if (!hasDictionary()) return;
  for (const [id, key] of Object.entries(RAIL_LABELS)) {
    const btn = dom[id] || document.getElementById(id);
    if (btn) btn.setAttribute('data-label', t(key));
  }
  // The popup row and the Arrange dialog name Switch profile in full; the bar says "Switch".
  if (dom['switch-profile']) dom['switch-profile'].setAttribute('data-menu-label', t('chip.switch'));
  paintLockButton();   // its label depends on where a lock lands
}

function wireRecoveryUi() {
  searchIsApple = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
  applySearchShortcutTitle();
  dom['search-btn'].addEventListener('click', openSearch);
  dom['search-close'].addEventListener('click', closeSearch);
  dom['search-backdrop'].addEventListener('click', (e) => { if (e.target === dom['search-backdrop']) closeSearch(); });
  dom['search-input'].addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch(dom['search-input'].value), 220);
  });
  dom['search-input'].addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && searchHits.length) openSearchHit(searchHits[0]);
  });
  dom['open-recovery'].addEventListener('click', openRecovery);
  dom['recover-close'].addEventListener('click', closeRecovery);
  dom['recover-done'].addEventListener('click', closeRecovery);
  dom['recover-backdrop'].addEventListener('click', (e) => { if (e.target === dom['recover-backdrop']) closeRecovery(); });
  dom['recover-all'].addEventListener('click', doRecoverAll);
  dom['browse-sessions'].addEventListener('click', openSessionBrowser);
  dom['recover-backdrop'].querySelectorAll('[data-export]').forEach((b) =>
    b.addEventListener('click', () => doExport(b.dataset.export)));
  dom['tx-close'].addEventListener('click', closeTx);
  dom['tx-backdrop'].addEventListener('click', (e) => { if (e.target === dom['tx-backdrop']) closeTx(); });
  dom['tx-import'].addEventListener('click', txImportMissing);
}

// ===================== Command palette (Cmd/Ctrl+K) =====================
// The kit's palette (UIComponents.commands): jump to bots and chats and run app actions. Never
// sends model commands (DisPatch has no slash-command bot triggers by design).

// Paths the operator has opened in the local viewer, newest first, so the
// second visit to a report is a keystroke instead of a retyped path. Per
// device (like every other preference here) and on the privacy wipe list —
// a list of host paths says plenty about what this machine does.
const VIEWER_RECENT_KEY = 'dispatch-viewer-recent';
const VIEWER_RECENT_MAX = 8;
function viewerRecent() {
  // Only an Admin reads it back: the palette entry does not exist for anyone else,
  // and nobody else may surface host paths from storage.
  try {
    const raw = JSON.parse(localStorage.getItem(VIEWER_RECENT_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((p) => typeof p === 'string' && p).slice(0, VIEWER_RECENT_MAX) : [];
  } catch { return []; }
}
function rememberViewerPath(path) {
  const p = String(path || '').trim();
  if (!p) return;
  const next = [p, ...viewerRecent().filter((x) => x !== p)].slice(0, VIEWER_RECENT_MAX);
  try { localStorage.setItem(VIEWER_RECENT_KEY, JSON.stringify(next)); } catch { /* storage off */ }
}
/** Ask for a path, remember it, open it. Shared by the palette entry and its
 *  recent-path rows so "remember" can never be attached to one and not the other. */
async function openLocalPath(path) {
  let target = path;
  if (!target) {
    target = await uiPrompt(t('cmdk.open_local_prompt'));
    if (!target) return;
  }
  target = String(target).trim();
  if (!target) return;
  rememberViewerPath(target);
  openViewer({ path: target });
}
const PALETTE_MAX = 40;
const signInUp = () => !!(dom['lock-screen'] && !dom['lock-screen'].classList.contains('hidden'));

/** The palette's actions. `when` is read each time the palette opens or a key is pressed. */
function paletteCommands() {
  const act = (id, icon, label, run, when) => ({ id: `app.${id}`, icon, label, run, when, group: t('cmdk.group_actions') });
  return [
    act('new-chat', 'plus', t('cmdk.action_new_chat'), () => newChat()),
    act('theme', ICON_MAP.palette, t('cmdk.action_theme'), () => openSettingsTab('appearance#theme')),
    // ⌘/ (or Ctrl+/) opens message search, from a text field and over a dialog too.
    { ...act('search', ICON_MAP.search, t('cmdk.action_search'), () => { if (!signInUp()) openSearch(); }), keys: ['mod+/'], typing: true, over: true },
    act('recovery', ICON_MAP.lifering, t('cmdk.action_recovery'), () => openRecovery(), () => canAdmin()),
    act('settings', ICON_MAP.gear, t('cmdk.action_settings'), () => openSettingsTab(null)),
    act('health', ICON_MAP.pulse, t('cmdk.action_health'), () => openSettingsTab('system#health'), () => canAdmin()),
    act('archived', ICON_MAP.archive, t('archive.view'), () => showThreadsView('archived'), () => !!state.selectedBotId && !isToolId(state.selectedBotId)),
    act('files', ICON_MAP.folder, t('cmdk.action_files'), () => openFileServer(), () => sessionCan('files_upload')),
    // Open a path on the DisPatch host in the viewer: Admins only.
    act('open-local', ICON_MAP.eye, t('cmdk.open_local'), () => openLocalPath(), () => canAdmin()),
    // canStopReply() already carries the "is anything running" rule, so the palette cannot offer a
    // Stop the composer would not.
    act('stop', ICON_MAP.stop, t('cmdk.action_stop'), () => stopReply(), () => canStopReply()),
    act('lock', ICON_MAP.lock, lockLabel('cmdk.action_lock'), () => lockNow(), () => lockOffered()),
  ];
}
/** What the palette finds beyond its actions: recent viewer paths, bots, this bot's chats. */
function paletteSource(q) {
  const ql = (q || '').toLowerCase();
  const m = (s) => !ql || (s || '').toLowerCase().includes(ql);
  const items = [];
  // The paths are not commands: they never enter the kit's "recently used" list in storage.
  for (const p of (canAdmin() ? viewerRecent() : [])) {
    if (m(p)) items.push({ icon: ICON_MAP.eye, label: p, hint: t('cmdk.open_local'), group: t('cmdk.group_actions'), run: () => openLocalPath(p) });
  }
  for (const b of visibleBots()) if (m(b.name)) items.push({ icon: ICON_MAP.bots, picture: b.emoji ? () => el('span', { 'aria-hidden': 'true', text: b.emoji }) : undefined, label: b.name, hint: botModelLine(b), group: t('cmdk.group_bots'), run: () => selectBot(b.id) });
  // threadTitle() so untitled threads read 'New Chat' here too: the palette
  // must name a thread exactly like the thread list does.
  for (const th of state.threads) { const title = threadTitle(th); if (m(title)) items.push({ icon: ICON_MAP.messages, label: title, hint: t('cmdk.sub_chat'), group: t('cmdk.group_chats'), run: () => openThread(th.id) }); }
  return items.slice(0, PALETTE_MAX);
}
/** (Re)register the commands: their words follow the language and where a lock lands. */
function syncCommands() {
  const commands = window.UIComponents && window.UIComponents.commands;
  if (!commands) return;
  commands.add(paletteCommands());
  // The kit's own two, after the app's actions, for its translated "Keyboard shortcuts"; ours then
  // take their places.
  commands.standard();
  const help = commands.list().find((c) => c.id === 'ui-shortcuts');
  commands.add([
    // Ctrl+K and ⌘K both, from a text field and over a dialog. Never over the sign-in overlay:
    // its actions would act on the profile behind it.
    { id: 'ui-palette', label: t('cmdk.aria'), keys: 'mod+k', hidden: true, typing: true, over: true, run: () => openPalette() },
    { id: 'ui-palette-alt', label: '', keys: [searchIsApple ? 'ctrl+k' : 'meta+k', 'mod+shift+k'], hidden: true, typing: true, over: true, run: () => openPalette() },
    { id: 'ui-search-alt', label: '', keys: searchIsApple ? 'ctrl+/' : 'meta+/', hidden: true, typing: true, over: true, run: () => { if (!signInUp()) openSearch(); } },
    { id: 'ui-shortcuts', label: help ? help.label : '?', icon: 'circle-question-mark', keys: '?', when: () => !signInUp(), run: () => { syncCommands(); commands.help(); } },
  ]);
}
function openPalette() {
  if (signInUp() || document.querySelector('.ui-pick[open]')) return;
  syncCommands();
  // recent: false = no "Recent" list: the actions stay in their own groups.
  window.UIComponents.commands.open({ label: t('cmdk.aria'), placeholder: t('cmdk.placeholder'), source: paletteSource, recent: false });
}

// ===================== Locale change =====================
/** Repaint everything this module BUILT after a language switch.
 *
 *  i18n's own DOM pass has already re-translated the static markup by the time
 *  this runs — but every node main.js created holds a plain string that was
 *  resolved once, and nothing would ever revisit it. This also puts back the
 *  handful of STATIC nodes whose text is really owned by JS (the chat header,
 *  the thread-list header, the search shortcut): the pass has just reset them to
 *  their markup key, and the renderers below are what make them right again.
 *
 *  Open panels are repainted only while open — rebuilding a hidden File Server
 *  would fire an API request nobody asked for.
 */
function reRenderForLocale() {
  applySearchShortcutTitle();
  paintHouseholdHeading();
  paintProfileChrome();
  // Sections built by modules from server data rebuild in the new language.
  for (const id of ['people', 'connections', 'plugins', 'system', 'help']) {
    if (settingsOpen(id)) { setSettingsTab(id); break; }
  }
  applyRailLabels();
  setConnected(state.connected);
  renderSidebar();
  updateThreadListHeader();
  renderThreads();
  // An app's thread hook was mounted with a t() bound to the old language:
  // remount it (renderChatHeader re-syncs) so it reads the new strings.
  unmountAppHook();
  if (state.activeThreadId) { renderChatHeader(); renderMessages(false); }
  else clearChatView();
  reflectComposerState();
  repaintQuickActions();
  // And an open app page gets the new language (and theme) posted to it.
  syncAppFrame();
  if (harnessOpen) { if (!winPanes.has('harness')) renderHarnessSessionPanel(); renderHarness(); }
  const open = (id) => dom[id] && !dom[id].classList.contains('hidden');
  // Settings repaints per TAB: only the visible pane's renderer has anything to
  // put back, and running the others would fetch for a screen nobody is on.
  if (open('botmanager-backdrop')) {
    paintSettingsSummaries();
    refreshCharactersPage();
    if (settingsSearch) settingsSearch.reset();
    if (['appearance', 'account', 'system'].includes(settingsTab)) mountLanguagePicker(settingsTab);
    if (settingsTab === 'appearance') syncMinimalAvatarRow();
    if (settingsTab === 'voice') renderVoicePane();
    if (settingsTab === 'account') { renderSecurityStrings(); paintAccountWho(); }
    if (settingsTab === 'characters') mountSchemaHosts(settingsPane('characters'), { force: true });
    if (settingsTab === 'appearance') mountSchemaHosts(settingsPane('appearance'), { force: true });
    // The Health dashboard is built inside dashboard.js (same story as the Reaction
    // Manager): nothing in `dom` describes its labels, so it repaints itself.
    if (settingsTab === 'system') repaintDashboard();
    showSettingsView(!settingsListView);
  }
  // Extensions: re-merge their strings for the new language, then let each
  // repaint what it built; the Voice tab's absent page is ours to repaint.
  extLoader.onLanguage(i18nLang()).catch(() => {});
  if (extToolOpen) paintExtToolHead(extToolOpen);
  if (open('fileserver-backdrop')) renderFileServer();
  // The Reaction Manager's contents are built inside reactions.js, so nothing
  // in `dom` describes them and the open() helper above cannot see them —
  // which is exactly how ~40 strings kept sitting there in the previous
  // language while every other open modal repainted.
  if (reactionManagerOpen()) repaintReactionManager();
  // Same story for Connect an AI: its labels come from the DOM pass, but the
  // key placeholder and the two state-dependent notes are written from JS.
  repaintLlmPanel();
  closeMenu();
  syncCommands();
}

async function init() {
  // Before anything else, the sign-in screen included: a dropped file never replaces the app.
  // A file or a link that nothing takes must not open in place of the app.
  window.UIComponents?.dropGuard?.({ links: true });
  // No menu opens over the sign-in or setup screen, or over the cover of a wake check.
  setMenuScreenTest(() => signInUp()
    || !!(dom['setup-screen'] && !dom['setup-screen'].classList.contains('hidden'))
    || document.body.classList.contains('revalidating'));
  // Translations FIRST: every renderer below reads t() synchronously, so the
  // dictionaries have to be in memory before the first paint. i18n.init() is
  // time-boxed internally, so a hung fetch degrades to English rather than
  // holding the boot veil up.
  await i18nInit();
  onI18nChange(reRenderForLocale);
  applyRailLabels();
  // Privacy mode, if this device has it on: drop the offline cache, unregister
  // the service worker, and arm the on-close wipe. Must run before anything
  // re-registers the worker or persists a preference.
  await initPrivacy();
  initNim();
  adoptDetailsChoice();
  installThumbnailLightbox();
  installDocPreview();
  wireEvents();
  syncCommands();
  // Reactions hold no app state of their own — everything they need about the
  // current view is read back through these hooks.
  initReactions({
    toast,
    confirm: (msg) => uiConfirm(msg),
    threadCtx: () => ({
      thread_id: state.activeThreadId || null,
      bot_id: state.activeThread?.bot_id || state.selectedBotId || null,
    }),
    // Reaction pictures open in the same lightbox as chat media.
    lightbox: (src) => openLightbox(src),
    // Pack curation lives in Settings; this is how the module's own
    // openManager() gets there.
    openSettingsTab,
  });
  initLlmPanel(llmCtx());
  // The local viewer, same shape: it holds no app state, it just needs the
  // app's toast and a live read of the tier. The default fetch-based api is
  // fine — /api/local/{stat,ls} are plain GETs with no client-side state.
  installViewerHandlers({ onToast: toast, refuse: () => !canAdmin() });
  // The viewer's feature-off pane offers a way to Settings rather than telling
  // the operator to go find it. It cannot import openSettingsTab (that would be
  // a cycle back into main.js), so it asks by event and this is the answer.
  document.addEventListener('dispatch:open-settings', (ev) => {
    const tab = (ev.detail && ev.detail.tab) || 'system#viewer';
    closeViewer();          // Settings is a modal too — do not stack them
    openSettingsTab(tab);
  });
  wireAuthEvents();
  wireWake();
  watchForUpdate();
  wireHarnessView();          // harness pane buttons (start/stop/restart/model/jobs) — orphaned by the 2026-09-10 terminal-pane removal
  wireStudioForgeView();      // sister: studioforge-back button. same regression. wired here so neither pane is read-only.
  wireMailView();
  wireClientsView();
  wireExtToolView();
  wireRecoveryUi();
  setOnLocked(() => handleLocked());
  w5SetOnLocked(() => handleLocked());
  setOnSignInRequired(() => signInRequired());
  // Periodic re-render: unread dots flip red at the 24h mark, and the thread
  // list's relative timestamps ("5m") drift.
  let lastTick = '';
  setInterval(() => {
    if (!state.started) return;
    // Only repaint when something a repaint would CHANGE has changed. The
    // timer exists for two drifting things — relative timestamps and the 24h
    // unread colour — so hash exactly those. An idle tab used to pay a full
    // double repaint (plus a forced layout) every minute, forever, on every
    // open device.
    const tick = state.threads.map((t) =>
      `${t.id}:${relTime(t.updated_at)}:${t.unread_since || ''}`).join('|');
    if (tick !== lastTick) {
      lastTick = tick;
      renderSidebar();
      renderThreads();
    }
  }, 60_000);
  // 4.0 chat-first profiles: the new modules get the shell's helpers once (no-ops for now).
  const profileDeps = {
    t, toast, confirm: (msg, o) => uiConfirm(msg, o), api, state, chooseFace,
    // A new profile picture: learn it from the server, then repaint the chip and the Account card.
    onProfileChanged: async () => { await refreshAuthQuiet(); paintProfileChrome(); paintAccountWho(); },
  };
  for (const init of [initMyBots, initCharactersPage, initBotEditor, initAccountReset, initPeoplePerms, initProfilePicture]) {
    // 4.3: the Characters page also gets the add-on slot and the Tools & more toggle.
    const deps = init === initCharactersPage ? { ...profileDeps, botRowExtrasFor, isMenuBot, toggleMenuBot, renderSidebar } : profileDeps;
    try { init(deps); } catch (e) { console.warn('profiles module init failed', e); }
  }
  await refreshAuthAndBoot();
  // 3.0: the server's default theme / language / avatar style for a device that has none of its
  // own, and - on an install that is not set up - the first-run wizard (it can be put off for the session).
  applyDeviceDefaults();
  // Fetched only where setup is not finished (the server sends the steps to whoever may finish it).
  const setup = await schemaApi.wizard().catch(() => null);
  const setupModule = setup?.needed && Array.isArray(setup.steps) ? await lazy('wizard', () => import('./wizard.js?v=14')) : null;
  if (setup?.needed && Array.isArray(setup.steps) && !setupModule) toast(t('settings.part_failed'), true);
  const wizard = await setupModule?.maybeStartWizard({
    toast, openTab: (tab) => openSettingsTab(tab),
    // The first Admin was just created (and signed in) from inside the wizard: learn who we are.
    onAccountCreated: async () => { await refreshAuthQuiet(); armSignInNotice(); applyAuthChrome(); },
    onFinished: async () => {
      if (!state.started) { await refreshAuthAndBoot(); return; }
      await refreshAuthQuiet();      // the default profile and the lock target exist now
      applyAuthChrome();
    },
    // Finished or "Set up later": the card follows the wizard right away, never
    // from a timer in the middle of a session.
    onClosed: () => showSignInNoticeWhenReady(),
  });
  // The sign-in notice (js/host-notice.js): on the first normal page of a tab,
  // never over the wizard, the lock screen or setup.
  if (!wizard) showSignInNoticeWhenReady();

  // Say it out loud when NO dictionary loaded at all. i18n keeps the shipped
  // English markup in that case (applyDom declines to run), which is the right
  // degradation but is indistinguishable from "the language picker is broken"
  // if nobody mentions it. Toasted here, after boot, because anything raised
  // during init() would be painted behind the boot veil.
  if (localeLoadFailed()) toast(t('error.locale_load'), true);
}

init();
