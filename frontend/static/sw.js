// Minimal service worker: network-first with a cached app-shell fallback.
// Only registers on secure contexts (https / localhost); over plain LAN http
// the app still works fully — this just enables PWA install + cold-start
// resilience where the context allows it.
const CACHE = 'local-chat-v309';  // v309: interface kit CoreForge 7ba62e1: what is drawn under a chest takes the colour of the cloth around it.
// v308: interface kit CoreForge 20589fa: frames of the views set by hand, a turnable mark for a chest.
// v307: interface kit CoreForge 818d8db: the frame of a whole picture stands still while it thinks.
// v306: interface kit CoreForge ccff3e9; what lies under a chest is drawn by the image server (js/bot-character.js).
// v305: interface kit CoreForge ceefc8e: a chest in layers in the character maker.
// v304: interface kit CoreForge a71953e; a character can be poked (js/chat-dock.js, js/character-test.js).
// v303: interface kit CoreForge 28db62d; Edit opens a character whole, views by the kit's names (js/character-carry.js is gone).
// v302: Test for a talking character (new js/character-test.js).
// v301: preview, Edit and how much shows for a talking character (new js/character-kit.js, js/character-carry.js).
// v300: a talking character made from one picture moves its mouth (js/bot-character.js).
// v299: the shared parts are refreshed; a character saved as a whole picture is shown whole.
// v298: the shared parts are refreshed; the first turn of a head no longer stops the page.
// v297: the character maker saves by the kit's bar at its top.
// v296: the shared parts are CoreForge 3.0.0; the save bar stands at the top.
// v295: the talking character has a fixed place beside the chat (new js/chat-dock.js; js/chat-character.js); long forms save by a bar that stays in view (new js/save-bar.js).
// v294: Settings, Switch profile and Sign out stand on the bar again, and the bar from 600px up (js/rail-drawer.js is gone).
// v293: replies read aloud (shell.replies; js/ext-sdk.js, js/chat-character.js, js/chat-character-gate.js).
// v292: ThemeForge 2.6.3, livelier characters, a character from a file (js/bot-character.js, js/chat-character.js).
// v291: ThemeForge 2.6.2 as released (ui-components.js, parts/ui-composer.js, parts/ui-files.js).
// v290: the message box is ThemeForge's (parts/ui-composer.* and new js/message-box.js join SHELL).
// v289: the message box has a place for an add-on's button and line (shell.composer).
// v287: ThemeForge 2.6.0: the kit's theme cards, a colour of one's own and reading settings in Appearance (display-prefs.js is gone), the new character maker and its face finder, a chat character driven by the reply.
// v286: v286: a model's reasoning in a box above its reply, and a text style per bot (new js/text-style.js joins SHELL; markdown.js, main.js, characters-page.js and what imports them).
// v285: message text is the kit's markdown part (ui-markdown, ui-thinking; marked, DOMPurify and highlight.js now under ui-theme/vendor/).
// v284: every file opens in the kit's one viewer (ThemeForge 2.5.0): the File Server list and the Local Viewer hand it their files (gallery.js?v=2->3, viewer.js?v=19->20, main.js?v=243->244, app.css?v=164->165).
// v283: every module and stylesheet the wording pass touched has its own new ?v= (and so has each file that imports one), so a warm browser cannot mix old and new files.
// v282: neutral wording for the Clients preview links and the advisor's hand-offs (clients.js?v=20->21, main.js?v=241->242, locales).
// v281: the kit copy moved to the fixed 2.4.4 (a rest is not counted as speech).
// v280: ThemeForge 2.4.4: menus and the character lean on it; the waiting line's clock goes on after a reload.
// v279: the bar of bots is ThemeForge's picker (parts/ui-lists.*, ui-picker.* and new js/bot-rail.js join SHELL).
// v278: the cover of a wake check is js/wake-cover.js + wake-cover.css, shared with an app's page in its own window (Image Studio).
// v277: the cover also waits for a lock that another check began, and gives the sign-in tiles the focus.
// v276: the cover of a wake check also hides an open picture, the palette and the voice chat, and stays until a lock is done.
// v275: the kit copy is ThemeForge 2.4.3 (fixes in menus, the picture viewer and the character), without its lock part.
// v274: a newer ThemeForge takes more over: the drop guard and the character package check; maker words in every language.
// v273: menu rows and resizing are the kit's alone (menu.js keyboard wait and row walk are gone; app.css, locales cmdk.group_actions). The talking character is in the chat (new js/chat-character-gate.js and chat-character.js, on demand).
// v272: a bot's talking character (new js/bot-character.js; parts/ui-stage.*, ui-rigs.js, ui-animals.js, ui-maker.* join SHELL, loaded on demand).
// v271: no menu opens over the sign-in screen or for a hidden button; the palette matches labels only; a picture opens in a tab if the viewer did not load.
// v270: the reply's waiting line is ThemeForge's (parts/ui-waits.* join SHELL; new js/turn-wait.js). The kit copy is ThemeForge 2.4.0 since b0f32e4, which changed its files without a new cache name.
// v269: the file choosers, paste and File Server drop are ThemeForge's (parts/ui-files.* join SHELL).
// v268: the picture viewer is ThemeForge's (parts/ui-viewer.*, ui-layers.js; new js/gallery.js; image-viewer.js and lightbox-nav.js are gone).
// v267: the hand-written menus and command palette are ThemeForge's menus part (new js/menu.js; parts/ui-menus.* join SHELL).
// v266: Settings look and layout - section titles in sentence case, the open section's name and links to its parts above the page (new settings-head.js joins SHELL), More themes and Add a shortcut in drop-downs; a centred chat column from 900px; the bots on the empty chat screen
// v265: a failed reply keeps its card with Retry after a reload, pages that are not needed to chat load when opened (people, backup, wizard), three offers on the last setup page, a letters keyboard for a PIN, a plain line when nothing answers at start, long code blocks scroll by keyboard
// v264: confirm and rename dialogs centred from 600px up (app.css); the tablet rail opens without rail-drawer.js, and Tasks' waiting dot on the Switch bot button (main.js)
// v263: a click that leaves the tablet drawer waits for its history entry (rail-drawer.js, main.js)
// v262: small text back above 4.5:1 in Daylight, LaserLloyd Light and Night Red (app.css, dashboard.css)
// v261: tablet drawer fixes (new js/rail-drawer.js, loaded on a tablet only); Text size and Motion reach tool pages (theme.css, app-sdk.js); the library's words in the app's language
// v260: tablet: the bot switcher has the list header's first row; the profile menu opens above its button below 1024px (app.css; signin.js and its importers)
// v259: the library's confirm and rename dialogs keep their padding (app.css .ui-dialog.dp-dialog; main.js, railmenu.js and its importer pins.js)
// v258: the delete confirm is named in the reader's language (main.js)
// v257: S9: tablets 600-1023px get two panes with the rail as a drawer behind the list header's Switch bot button (phone layout ends at 599px); the desktop rail's foot folds Settings, Switch profile and Sign out into the profile button; the shared profile's card says where Switch profile is per layout
// v256: S8 slices 1, 3-5: ThemeForge 2.1 vendored (layers off; app look kept), rem type scale with Text size and Motion settings (new js/display-prefs.js), z-index ladder, status colours, confirm/prompt through UIComponents, Purple card by its own palette block
// v255: Image viewer: one viewer for the shell and Image Studio's own window. New js/image-viewer.js and image-viewer.css join SHELL (main.js?v=217->219 loads the viewer on the first picture; Studio loads it in its own tab); the picture follows a sideways swipe and settles, a finger moving up (the wheel scrolling on down) brings the options sheet up, a finger pulling down closes, pinch zooms about the fingers, Back closes the sheet then the viewer; app actions in the sheet (app-sdk.js lightbox(.., {actions}) and its importers ext-sdk.js, main.js; tools.js answers dispatch:lightbox-action); lightbox-nav.js gesture verdicts; the old viewer rules leave app.css; locales lightbox.options/hide_options/position/dialog
// v254: A character's Details pane gets a Picture row (upload, change, remove with a confirm) for every character whose picture its owner may change, agent and app bots included: profile-picture.js?v=9->10 (pictureRow kind 'bot') and its importers people.js, settings-nav.js, characters-page.js, main.js; locales cpage.picture_saved, cpage.picture_formats
// v253: Fixes: on touch-only Ctrl/Cmd+Enter sends and an input-method Enter never does; press and hold is left to the system (text selection), a tap shows a message's actions and ⋯ opens them as a sheet; quiet actions stay operable and in the accessibility tree, the rules without :has() work without it; the phone tab bar hides by body.view-chat; Reply stopped only when nothing came back; one updated announcement; streaming renders an HTML comment whole (app.css, markdown.js?v=41->42 and importers checklist.js, viewer.js, main.js)
// v252: Trusted Types groundwork: new js/trusted-html.js (the dispatch-html policy) joins SHELL; every HTML write in main.js, markdown.js, viewer.js, voice-heard.js, clients.js goes through it and every clearing write is replaceChildren() (dashboard.js, reactions.js too): markdown.js?v=40->41 and importers checklist.js, viewer.js, clients.js, dashboard.js, reactions.js, voice-heard.js, main.js
// v251: PWA polish: home-screen shortcuts New chat and Search (manifest.webmanifest, no share target), the app badge counts waiting chats, coming back reconnects at once (ws.js?v=10->11 wake), one 'DisPatch was updated.' note after the hidden reload (main.js, locales toast.updated)
// v250: small polish: the Purple card paints its own dark tokens under a light theme (theme.js?v=26->27), warning and error notices say their level beside an icon, a chat nobody wrote in leaves the list, identical search hits fold into one row, a Basic profile's chat header shows Kids (main.js, app.css, locales search.more_same, chip.kids)
// v249: stream render: finished blocks render once, only the open tail re-renders per frame (markdown.js?v=39->40 streamSplit, importers checklist.js, viewer.js, main.js; app.css)
// v248: message rhythm (S3): a thread opens on a New messages line above its first unread reply, one time per run of messages, touch shows a message's actions on a tap and all of them as a bottom sheet on a long press (the newest reply keeps them), a reply's text keeps about 72 characters a line above 900 px (main.js, app.css, thread-pager.js?v=3->4 clears the line with the list, locales msg.unread_divider)
// v247: status line and one send/stop slot (S2): the working bot always says what it is doing in words, Stop stands in Send's place while the field is empty (Send returns beside it for a queued follow-up), a stopped reply says so, Enter is a new line on a touch-only device (main.js, app.css, index.html, locales turn.stopped)
// v246: a phone conversation is a focused screen - no tab bar inside a chat, the composer on the gesture inset, tools in the chat's menu, Reconnecting under the header (app.css?v=138->139, main.js?v=208->209).
// v245: System notices - machine-made threads (kind "system") are grouped in a collapsible System notices section below Today, collapsed by default, with a gear icon instead of an avatar; one that needs a person shows in Today until read (thread-sections.js?v=3->4, main.js?v=207->208, app.css?v=137->138, index.html, locales threads.section.system*).
// v244: after a lock-screen resume the device's existing push subscription is handed back to the server (push.js?v=5->6, main.js?v=206->207), so a phone resumed every morning keeps its pings.
// v243: a cold start whose first sign-in check failed (a phone whose radio or VPN is not up yet) now shows the split lock screen once the check gets through, when this browser holds a locked session; before, the page settled on the main profile and Resume was only reachable through Switch profile (main.js?v=205->206, index.html).
// v242: local fit fixes - search excerpts show words, not markdown; 12px phone navigation captions; 13px server paths; the sign-in card names the step on screen (no repeated prompt, Enter your PIN / password on the credential step) and tiles in a row end together; System health's updated line gets its own line on a narrow pane; 44px message-menu rows and Forgot PIN / Cancel on a phone; the search field is named by its heading and 16px on a phone; first-run cards start under the desktop chat header; RTL mirroring no longer shows Back on a desktop or the list collapse button on a phone; app.css?v=136->137, profiles.css?v=14->15, signin.js?v=12->13 (and portal-page.js's import), main.js?v=204->205, index.html, locales signin.enter_password.
// v241: controls and navigation fit fixes - Settings controls are 44px on a touch screen, the profile menu opens beside its chip (above it on a phone), desktop rail bots and the Tools button name themselves on hover (native title; the clipped styled tip is gone), the jump-to-bottom button follows the composer's height, Delete this & older and Retry are 44px on a phone; app.css?v=135->136, settings.css?v=1->2, signin.js?v=11->12 (and portal-page.js's import), tools.js?v=34->35, main.js?v=203->204, index.html.
// v240: daily-chat fit fixes - the message search dialog keeps one height, the phone composer hint fits beside Stop, System notices and code-block Wrap/Copy are finger-sized on a phone, a document card is one download target with no empty bubble under it, an open chat marks Chats in the phone tab bar; app.css?v=134->135, markdown.js?v=38->39 and its importers checklist.js?v=18->19, viewer.js?v=13->14, main.js?v=202->203, index.html.
// v239: an app or tool page opened in its own tab at another address of this install arrives signed in - new js/handoff.js (launch tickets, fetched on demand, not a startup module), js/portal-page.js and js/handoff-page.js join SHELL, tools.js?v=33->34, links.js?v=12->13, main.js?v=201->202, index.html; the sign-in portal (/auth/portal: js/portal-page.js, portal.css) and the ticket landing page (/auth/handoff: js/handoff-page.js) are pages of their own, not shell.
// v238: 4.4.0 - APP_VERSION 4.4.0: about.js?v=27->28 and its importers ext-sdk.js?v=29->30, voice-absent.js?v=25->26, plugins.js?v=32->33, tools.js?v=32->33, main.js?v=200->201, index.html.
// v237: Settings follow one standard - one row, switch, checkbox and title look on every page (new settings.css and js/settings-ui.js join SHELL), What is set up shows each job and its service, reaction and avatar pictures from any picture service with a named confirmation before a set bills (new js/pool-setup.js joins SHELL), web search providers, Tailscale first in Help; dead CSS and legacy looks removed; every module whose content changed since v236 moved its own ?v= and every importer's (main.js?v=199->200, api.js?v=38->39, app.css?v=133->134 and 42 more), index.html, locales.
// v236: app-neutral wording - the shell no longer names a specific app (util.js?v=23->24, api.js?v=37->38, main.js?v=198->199 comments, index.html comment) and every importer's ?v= moved with them (50 modules, app-sdk.js?v=8->9 and Image Studio studio.js?v=33->34, studio.css?v=19->20).
// v235: settings overhaul - Connections cards, overview and Access for programs (new js/cxn-overview.js, js/machine-access.js join SHELL), People list first, Tools and Help tabs, Characters Clone/Move and Who gets which; settings-nav.js?v=17->18, connections.js?v=8->9, wizard.js?v=9->10, integrations.js?v=11->12, llm.js?v=21->22, settings_schema.js?v=11->12, people.js?v=19->20, people-perms.js?v=9->10, bot-kits.js?v=10->11, characters-page.js?v=11->12, plugins.js?v=29->30, tools.js?v=29->30, pins.js?v=30->31, railmenu.js?v=5->6, account-reset.js?v=6->7, backup.js?v=6->7, main.js?v=197->198, app.css?v=132->133, w5.css?v=4->5, profiles.css?v=12->13, index.html, locales.
// v234: Image Studio shows the image server's options (status, pinned buttons, full list), the workflow default and per-workflow ratios, and negative prompt, steps and CFG (studio.js?v=32->33, studio.css?v=17->19, studio-logic.js?v=16->17). v233: Settings -> AI & Connections gains a DeepSeek box - one key for chat (Atlas on deepseek-v4-flash), the web and news search lookups, or both; Test checks the key and the balance (integrations.js?v=10->11 and importers llm.js?v=20->21, plugins.js?v=28->29, main.js?v=196->197, index.html, locales integrations.ds_*). v232: the weekly System thread (the machine's one thread of the week) sorts LAST in the chat list, its row shows a fixed 'System notices' line instead of the last watch line, and its unread no longer lights the character's dot (main.js?v=195->196, index.html, locales threads.system_preview). v231: the Sign out button matches its neighbours on the phone and the rail's larger items on desktop (app.css?v=131->132, index.html). v230: the rail's Sign out / Lock button is the last item, a subdued red from the theme's danger tokens at 1.5x size (app.css?v=130->131, index.html). v229: first-load round (docs/design/first-load.md) - the worker registers after boot instead of during parsing, precaches each versioned file at the exact ?v= URL the page used (generated VERSIONS table, frontend/scripts/startup-graph.mjs), every entry revalidated with no-cache (a 304 when the page just fetched it) instead of cache: 'reload' on bare paths (a second full download), answers a file at the version it precached from its own cache with no network, and never writes another version under that path; the reaction pack is no longer fetched at every start (main.js?v=194->195, reactions.js?v=32->33), index.html (deferred registration, CSP hash).
// v228: lock and resume (docs/design/lock-resume.md) - a lock HOLDS the session and a browser that holds one gets the split lock screen (main profile on top, an anonymous Resume previous session pad below; new js/lock-split.js joins SHELL), Settings -> This device gains Keep this device unlocked (+ a one-time offer after a sign-in), a phone waking offline keeps its cover and retries instead of signing out, use inside a tool window (app frames, static tools' dispatch:activity, focus into a url frame) re-arms the idle lock (tools.js?v=28->29, privacy.js?v=23->24 wipes the offer flag and its importer pins.js?v=29->30, their importer main.js?v=193->194), app.css?v=129->130, index.html, locales lockr.* + lock.remember.
// v227: Image Studio keeps its form on the server per profile (no draft stays in the browser after a switch, lock or sign-out) and paid picture providers have a daily spend cap with an 80% notice and today's use in Settings (studio.js?v=31->32, studio-logic.js?v=15->16, privacy.js?v=22->23 and importer pins.js?v=28->29, integrations.js?v=9->10 and importers llm.js?v=19->20, plugins.js?v=27->28, main.js?v=192->193, index.html, locales spend.*, integrations.spend_*). v226: tool windows fix round - the built-in panes (Harness, StudioForge, Mail, Clients) and every add-on pane live in tool windows too (one per add-on, its tools as tabs); pills keep first-open order, scroll sideways on a phone and close only by an upward drag or the X; a phone sheet sits on a solid tray strip with the tab bar hidden; floats, full windows and sheets stop above the tray wherever it is; a dock without room for the thread list gets a Show chat list button; a phone chat header gets a Tools button; finished-while-minimised tints the pill and survives a reload; unloaded pills say Asleep and typed text is spared (5 live pages on a desktop); a requested size wins up to a margin; below 1600 px a tool that named no layout docks (appwin-state.js?v=1->2 and its importer appwin.js?v=1->2 and its importer tools.js?v=27->28 and its importer main.js?v=191->192, app.css?v=128->129, index.html, locales win.asleep*).
// v225: tool windows - every app / static / url tool opens in a window that floats, docks left or right beside the chat (draggable divider), fills the screen or (phone) is a sheet; Back to chat turns it into a pill in a tray above the composer and keeps its page alive (new js/appwin.js + js/appwin-state.js join SHELL, js/toolsplit.js leaves it; tools.js?v=26->27, app-sdk.js?v=7->8 (the win SDK) and importers ext-sdk.js?v=26->27, main.js, Image Studio studio.js?v=30->31, the first app's board.js / thread.js; privacy.js?v=21->22 (dispatch-appwin: keys wiped) and importers pins.js?v=27->28, main.js?v=190->191, app.css?v=127->128, index.html, locales win.*).
// v224: Image Studio keeps its form per profile on this device (Reset, pictures still being made, Reload last generation from the server record) and the tool pane can sit beside the chat (split view, draggable divider, phone quick switch); new js/toolsplit.js joins SHELL (studio.js?v=26->30, studio-logic.js?v=13->15, studio.css?v=15->17, tools.js?v=23->26, privacy.js?v=20->21 and importers pins.js?v=26->27, main.js?v=187->190, app.css?v=125->127, index.html, locales).
// v223: Image Studio - the tall portrait is a plain name in every language and the page imports only what it uses (studio.js?v=25->26, locales).
// v222: Image Studio - a wheel over a list inside the controls column scrolls that list (the workflow gallery, the model list, the picker grid, the browse list, the recent prompts) instead of being swallowed by the column (studio.js?v=24->25, studio-logic.js?v=12->13, index.html).
// v221: Image Studio - the form follows the provider (a dropdown of names, the card for a long list), the image server makes one job per picture, the picture opens in this page outside the shell and the results keep scrolling (studio.js?v=23->24, studio.css?v=14->15, studio-logic.js?v=11->12, index.html, locales).
// v220: Image Studio - the phone arrow is a thumb-sized tap target (the phone rule out-specifies the base rule) (studio.css?v=13->14, index.html).
// v219: Image Studio - the header's chosen workflow follows a name typed by hand, a workflow name never travels to another provider, and the count line waits for the list (studio.js?v=22->23, index.html).
// v218: Image Studio - the example gallery is a closed section with a small arrow (the header keeps the count and the chosen workflow), Generate rides in a sticky bar at the bottom of the form, and switching provider clears the picker's filter (studio.js?v=21->22, studio.css?v=12->13, index.html, locales).
// v217: Image Studio - the phone picker rule really applies (two columns, its own 300px scroll) and a failed workflow load leaves no error in another provider's card (studio.js?v=20->21, studio.css?v=11->12, index.html).
// v216: Image Studio - the image server's workflows are ONE searchable picker under the Model field (no wall of pills, no second gallery) (studio.js?v=19->20, studio.css?v=10->11, index.html, locales).
// v215: the image server in Image Studio - the Owner's allowlist, the workflow gallery and the model names (integrations.js?v=8->9, llm.js?v=18->19, plugins.js?v=26->27, connections.js?v=7->8, wizard.js?v=8->9, characters-page.js?v=10->11, settings_schema.js?v=10->11, main.js?v=186->187, studio.js?v=18->19, studio.css?v=9->10, index.html, locales).
// v214: image server wording - integrations.js?v=7->8 (state.image_server, provider id server), llm.js?v=17->18, plugins.js?v=25->26, main.js?v=185->186, index.html. v213: available-models second fix pass - honest refresh results (never "updated" when nothing was; integrations.js?v=7, connections.js?v=7, studio.js?v=18, studio-logic.js?v=11, llm.js, plugins.js, main.js, wizard.js importers, locales). v212: available-models fix pass - image-only refresh (integrations.js?v=6), H3 hint + docs-date notes (studio.js?v=17, studio-logic.js?v=10, locales). v211: available models - Refresh available models in Settings -> AI models (per-connection model lists with their source), bot editor and image provider form model lists, Image Studio refresh button + MiniMax H3 Image (studio.js?v=17, studio-logic.js?v=10, studio.css?v=9; w5-api.js?v=4, connections.js?v=6, characters-page.js?v=10, integrations.js?v=6, main.js?v=185 and importers, locales). v210: Image Studio - each provider carries its own prompt limit (MiniMax 1500, xAI/OpenAI/Civitai 4000), so long prompts reach Grok (studio.js?v=15->16). v209: v209: per-bot picture control in Settings -> Characters -> a bot's editor can CHANGE its picture (the general /api/bots route, so an Admin can set a household bot's, not only their own copy) and REMOVE it entirely (new DELETE /api/bots/{id}/avatar: face+full+thumb deleted, config cleared, the old face kept in /avatar/history; bot-editor.js?v=5->6 and its importers, profiles.css, locales); the voice add-on's three tiles fold into ONE "Speech" tool whose pane carries a tab per tool (tools.js?v=22->23, main.js, app.css, locales; server rows now carry owner/owner_title). v208: phone Bots tab - Make a bot is the last tile of the grid (a labelled tile, or a row in No-Image Mode) instead of a lone button above it, No-Image names are tidy 52px rows with the status dot beside the name, Tools & more follows the roster (main.js?v=182->183, profiles.css?v=9->11, index.html). v207: Image Studio Civitai - pick a model from Civitai's popular lists (Browse), pay with Blue or Yellow Buzz, Buzz balance with a Refresh button (studio.js?v=13->14, studio-logic.js?v=7->8, studio.css?v=6->7, locales; privacy.js?v=19->20 wipes dispatch-imagestudio-pay, importers pins.js?v=25->26 and main.js?v=181->182, index.html). v206: Civitai - the estimate line shows the server's own sentence, result tiles show the checkpoint's name, one moderated picture no longer drops its batch (studio.js?v=12->13, studio-logic.js?v=6->7). v205: Image Studio Civitai provider - studio.js?v=12, studio-logic.js?v=6, locales; who may make pictures + the Civitai key are host-tier (settings_schema.js?v=8->9 HOST_KEYS, main.js?v=180->181, index.html). v204: the D-with-house mark reaches installed apps and phones that still showed the pufferfish - icon URLs ?v=2->3 (manifest.webmanifest icons, index.html icon + apple-touch-icon), push notification icon/badge versioned, the install precache fetches with cache: 'reload' so a stale HTTP-cached icon never re-enters the shell cache. v203: 4.3.0 relicense to MIT-0 - about.js?v=26->27 (comment + fallback licence text) and its importers ext-sdk.js?v=25->26, voice-absent.js?v=22->23, main.js?v=179->180, plugins.js?v=23->24 (voice-absent importer), index.html; locales about.license. v202: 4.3 packs round - Settings -> Characters tabs are a full-width bar of two big choices with icon, count and hint (characters-page.js?v=7->8, profiles.css?v=8->9), starter packs open a real dialog with a checkbox per bot, Select all, Add selected (N) / Add all (new js/pack-dialog.js joins SHELL; main.js?v=178->179 drops the inline pack sheet, app.css?v=123->124 drops its rule) and show as cards on Household; the Animal Friends pack; locales packs.*. v201: 4.3.0 fixes - plain-language scrub of every Settings label, hint, toast and guide (Owner, profile, bot, the bar, the DisPatch computer, Sign out to <name>; locales), every icon-only control carries a tooltip + name (static sweep guards it; index.html, main.js, markdown.js, viewer.js, tasks.js, apps), the idle sign-out uses the caller's own timeout and lands on Home with a banner (main.js, host-notice.js, notice.js, app.css), Forgot PIN / Account Sign out / People order + Default profile picker above the list / quick-switch 429 wording / push card (signin.js, people.js, people-perms.js, push.js, backup.js), the shared default profile never gets a PIN (people.js), the machine key and loopback trust are the Owner's (settings_schema.js HOST_KEYS), the Host allow-list card (settings_schema.js), toasts without HTTP codes (util.js, api.js), agent editor notes per backend + empty state (agents.js), Tasks empty states + Schedules links (tasks.js, connections.js), Characters shared/Basic wording + Admin Get my copy (characters-page.js), lightbox controls shown on open (lightbox-nav.js), paperclip attach (quick-actions.js), archive plurals (thread-pager.js), Image Studio cost note + plain errors (studio.js/studio.css), the first app's tap areas (board.js/board.css); every module whose content changed since v200 moved its own ?v= and every importer's (main.js?v=176->178, app.css?v=122->123, util.js?v=22->23, host-notice.js?v=5->7, people.js?v=15->17, 52 modules in all). v200: 4.3.0 fixes - the agent form keeps backend options per backend (agents.js?v=4->5), the second-Admin host-tier settings list gains the practice/mail addresses (settings_schema.js?v=6->7), no wizard for a caller who cannot finish it (wizard.js?v=5->6), no OIDC Link button where the server refuses one (oidc-settings.js?v=1->2), a new schedule defaults to the open chat (main.js?v=175->176), a stale comment (people-perms.js?v=6->7), and the importers bot-kits.js?v=6->7, characters-page.js?v=5->6, people.js?v=14->15, settings-nav.js?v=13->14, tasks.js?v=4->5. v199: 4.3.0 (one central ?v= pass over the whole round): sign-in Host/Origin gate, one credential throttle, session caps, trusted proxies, the host tier (Owner-only harness, local viewer, host settings), agent limits / approvals / schedules / CLI presets / Claude routes UI (agents.js, tasks.js, task_card.js, connections.js, tasks.css), OIDC sign-in (new js/oidc-settings.js joins SHELL; signin.js, people.js), backup recovery-key reveal (backup.js), Characters parity (reorder, Reactions/Avatar pool switches, voice add-on slot, Tools & more park; characters-page.js), Settings deep links (settings-nav.js #settings/<section>), the old Settings roster removed (personality.js and characters.js leave SHELL, new js/bot-ids.js joins it; main.js, bots-edit.js, my-bots.js and others), dead CSS removed (app.css, w5.css, profiles.css); every module whose content changed since v198 moved its own ?v= and every importer's (main.js?v=171->175, about.js?v=25->26 (APP_VERSION) and its importers ext-sdk.js, voice-absent.js, plugins.js, api.js?v=36->37, app.css?v=120->122 and the rest; the accessibility fixes (settings tablist headings, connection dot, tools button and rail bot names, toast leaves the tree when hidden, lock labels, Image Studio primary button): tools.js?v=19->21, settings_schema.js?v=4->6, Image Studio studio.css?v=4->5; the schedule editor's Post results in picker: tasks.js?v=2->4, tasks.css?v=2->4), about.js APP_VERSION 4.3.0, Image Studio studio.js, the first app's board.js, index.html, locales. v198: merge of the two v197 rounds (app.css?v=119->120, main.js?v=170->171). v197 (a): Switch profile is a half-height bar like Settings on the desktop rail (app.css?v=118->119); Go to <default profile> becomes Sign out to <default profile> with a sign-out arrow instead of a house (index.html, main.js?v=169->170 comment, locales nav.to_default + nav.label_default). v197 (b): rail test pass - the profile chip's menu and the command palette name the lock "Go to <default profile>" and drop it on that profile, like the rail button; the rail repaints after a Settings -> People change (new Default profile, a profile added or removed); Settings stays pinned above Switch profile when the desktop column scrolls; the phone's Switch caption lines up with its neighbours; popup rows read Switch profile / Go to <name> in full; Default profile hint names the no-Admin rule; the landing toast names Switch profile: main.js?v=169->170, app.css?v=118->119, index.html, locales. Earlier in v196: rail - Lock, profile and Settings are half-height bars on the desktop rail (Tools keeps its tile), a Switch profile tile the size of the roster's + at the foot (a labelled button on the phone row), Lock becomes Go to <default profile> (a house) and hides while that profile is in use; the sign-in security notice shows at most once a day per device (a new PIN reset still shows), the lock-target setting is titled Default profile: host-notice.js?v=3->4, railmenu.js?v=2->3, people.js?v=12->13, main.js?v=167->169, privacy.js?v=17->18 (the notice's two keys are wiped by privacy mode) and importer pins.js?v=22->23, app.css?v=117->118, index.html, locales. Earlier in v195: Settings label scrub (Characters in its own Bots & characters nav group, readable i18n keys, plain wording, storage step labels; i18n-scrub test) - Characters is a Settings group of its own, Bots & characters, between You and Household - index.html, settings-nav.js?v=11->12, main.js?v=166->167; every Characters label renamed to a plain key and reworded - household bot instead of template, Direct / Agent / App / Older API, How it answers, Follows <bot> - characters-page.js?v=3->4, give-to.js?v=2->3, people-perms.js?v=4->5 and importers bot-kits.js?v=4->5, characters.js?v=8->9, my-bots.js?v=7->8, people.js?v=11->12; the Storage card's clean-up steps read in plain words and hide steps that found nothing - storage-card.js?v=1->2; profiles.css?v=6->7 (the household Add button no longer indented, an agent's note reads as a hint); locales; a key scrub test that fails on any label that would fall back to a humanized key). Earlier in v194: unversioned shell files (locales, guide pictures, ui-theme) are fetched with cache: 'no-cache' so a warm client never keeps an old en.json (4.2.0 labels showed as humanized keys); the server sends no-cache for /static/locales/ and /static/guide/. v193: 4.2.0 - Settings -> Characters is one page with Mine | Household tabs (new js/characters-page.js and js/give-to.js join SHELL; household templates and live copies; the My bots section folds into Mine: settings-nav.js?v=8->9, alias mybots -> characters#mine; People -> a profile's household bots use give_to: people-perms.js?v=2->3, people.js?v=9->10; characters.js?v=5->6, bot-kits.js?v=1->2, my-bots.js?v=4->5), the desktop Settings window resizes (new js/settings-resize.js joins SHELL; privacy.js?v=16->17 and importers pins.js?v=21->22, main.js; app.css?v=115->116), Image Studio newest-first / delete / hotkeys / parallel generations / prompt Details (apps/imagestudio studio.js?v=7->8, studio-logic.js?v=3->4, studio.css?v=3->4; lightbox-nav.js?v=3->4 generatedInfo), main.js?v=162->164, about.js?v=24->25 and importers, profiles.css?v=2->4, about.js APP_VERSION 4.2.0, index.html, locales; second fix pass: characters-page.js?v=1->2 (Household Add toolbar survives a remount, Get my copy button, Details rebuilt after a refresh), bot-kits.js?v=2->3 ("New profiles get a copy", a chat save never sends auto_clone) and importer characters.js?v=6->7, my-bots.js?v=5->6, lightbox-nav.js?v=4->5 (optimizer flag in Details), settings-nav.js?v=9->10, main.js?v=164->165, profiles.css?v=4->5, Image Studio studio.js?v=8->9 + studio-logic.js?v=4->5, locales; fix pass: Settings Appearance/Account/Voice use a two-column grid instead of CSS columns, the search stays as an icon in the narrow nav, resize margin 12 and Restore from a maximum goes to the default size (settings-resize.js?v=1->2, app.css?v=116->117), give-to.js?v=1->2 (leaving Everyone is warned), characters-page.js?v=2->3 (Get my copy call-to-action, no Hide on templates, template Delete = Stop sharing, Owner agent Delete, Everyone chip wording), bot-kits.js?v=3->4 (chats-only panel), bots-edit.js?v=5->6 (Agent backend only for the Owner), people-perms.js?v=3->4 + people.js?v=10->11 (household picker wording, Everyone templates pre-ticked), importers characters.js?v=7->8, my-bots.js?v=6->7, settings-nav.js?v=10->11, main.js?v=165->166, profiles.css?v=5->6, real plurals + new strings in all locales, whats-new-4.2.0.md rewritten. v192: home-screen icons pick up the D mark - the icon URLs carry ?v=2 (manifest.webmanifest icons, index.html icon + apple-touch-icon links) so an installed phone re-reads them, icon-maskable-512.png + apple-touch-icon.png join SHELL; the Using DisPatch guide gains screenshots (frontend/static/guide/*.png); the default profile wears the DisPatch mark until it has a picture: profiles.js?v=4->5 (markNode, avatarSpec kind 'mark') and its importers signin.js?v=6->7, people.js?v=8->9, profile-picture.js?v=3->4 (importers people.js, settings-nav.js?v=7->8), main.js?v=161->162, app.css?v=114->115 (svg.profile-mark), index.html. v191: 4.1.0 managed bots - new js/bot-kits.js joins SHELL (Settings -> Characters -> Details -> Copies & chats: give every profile a copy, the household chats every copy gets, Push to copies now); characters.js?v=4->5 and its importers my-bots.js?v=3->4 (Kept up to date by your household, Reset to default, Add to my bots) and settings-nav.js?v=6->7; about.js?v=23->24 (APP_VERSION 4.1.0) and its importers ext-sdk.js?v=20->21, voice-absent.js?v=17->18, plugins.js?v=18->19; main.js?v=160->161, profiles.css?v=1->2 (.chr-kit), index.html; locales kits.*, mybots.managed/reset/reset_confirm/reset_done/add. v190: an AI-made character picture can be thrown away or rendered again - Discard and Try again in the face picker and under the editor's preview: bot-editor.js?v=2->3 and its importers account-reset.js, my-bots.js, profile-picture.js (v=2->3), people.js?v=7->8, settings-nav.js?v=5->6, main.js?v=159->160 (chooseFace generated mode), app.css?v=113->114 (.crop-footer), index.html (crop-discard, crop-retry), locales (crop.discard, crop.retry). v189: the new DisPatch mark - a speech-bubble "D" holding a lit house (favicon.svg, favicon.ico, favicon-32/icon-192/icon-512.png, index.html's inline boot logo and apple-touch-icon link, manifest maskable icon-maskable-512.png, app.css?v=112->113 night-profile rules). v188: any user changes their own profile picture (the shared default profile included) and No-Image Mode (the ratchet is gone); profile pictures may be a GIF or short video, stored as a small looping WebP: nim.js?v=6->7, profile-picture.js?v=1->2 and importers main.js, people.js, pins.js, reactions.js, settings-nav.js, signin.js, viewer.js, index.html, locales (nim.hint*, picture.*). v187: 4.0.0 profile pictures (js/profile-picture.js joins SHELL; the face picker for profile and own-bot pictures), the lightbox toolbar + zoom + Details panel (lightbox-nav.js?v=3, privacy.js?v=16 dispatch-lightbox-details), Atlas guide and What's new fixes, more fixes: main.js?v=157->158, app.css?v=111->112, app-sdk.js?v=4->5, bot-editor.js?v=1->2, my-bots.js?v=1->2, people.js?v=5->6, pins.js?v=19->20, profiles.js?v=3->4, settings-nav.js?v=3->4, signin.js?v=4->5, account-reset.js?v=1->2, ext-sdk.js?v=19->20, Image Studio studio-logic.js?v=2->3 + studio.js?v=6->7, the first app's board.js?v=4->5, index.html, locales. v186: 4.0.0 - people-perms.js?v=1->2 (the lock-screen picker offers only profiles the server accepts: no PIN or password; a refusal reads as one sentence) and its importers characters.js, main.js, people.js, settings-nav.js; locales people.lock_pin_hint. v185: 4.0.0 - i18n.js?v=4->5 (35 importers) and newchat.js?v=2->3; host-notice.js?v=2->3 (the disclosure line in the sign-in popup and Settings -> Account), main.js, people.js, connections.js, settings-nav.js, signin.js, pins.js, nim.js, account-reset.js, wizard.js and comment-only edits elsewhere, index.html, locales. v184: 4.0.0 chat-first profiles (one central ?v= pass over the whole branch): new js/thread-pager.js, js/storage-card.js, js/media-expired.js join SHELL (rail paging, Archived view, Load earlier + windowing, Storage and Generated images cards, the image-expired placeholder); every module whose content changed since v183 moved its own ?v= and every importer's (main.js?v=155->156, api.js?v=35->36, util.js?v=20->21, app-sdk.js?v=3->4, about.js?v=22->23 APP_VERSION 4.0.0, app.css?v=110->111 and 50 more), Image Studio studio.js?v=5->6 + studio.css?v=2->3, the first app's board.js?v=3->4, index.html, locales. v183: New chat tab fixes - newchat.js?v=1->2 (current character from the open thread and the server roster, last-used character, empty-thread reuse), privacy.js?v=13->14 (dispatch-last-character) and its importers pins.js?v=17->18, main.js?v=154->155, index.html. v182: the phone Messages tab becomes New chat - new js/newchat.js (joins SHELL), main.js?v=153->154, index.html, locales nav.tab_new_chat. v181: round-3 fixes - a later deep link wins over one still mounting and a closed Settings arms none (settings-nav.js createRevealer, main.js), every note in the backups card at card size (app.css). v180: more fixes - deep links keep one follow and track a re-rendered row (settings-nav.js revealAnchor, main.js), the deep-link follow and the card-note size rule (app.css). v179: fixes - the local viewer's Open settings goes to system#viewer (viewer.js?v=6->7), Who can see it undoes by character id (characters.js setWho), a deleted default connection shows as missing (settings_schema.js), schema.missing_connection in the locales. v178: 3.2 Settings redesign - seven sections (Appearance, Account, Voice; Characters, AI & Connections, People & Access, Plugins & Apps, System) in a side nav on a desktop and a drill-in list on a phone, one search box, every old tab id an alias (js/settings-nav.js, new, joins SHELL; js/tabstrip.js leaves it), schema rows in their sections with duration/size dropdowns and instant save (settings_schema.js?v=2->3), Characters rows with Who can see it + Details + a menu (characters.js?v=1->2), the reaction pack as a grid (reactions.js?v=27->28), Plugins & Apps per-row saves and tool settings (plugins.js?v=16->17, tools.js?v=17->18, integrations.js?v=1->2, llm.js?v=12->13 without the per-bot form), connections.js?v=1->2 (names, 0-model warning), people.js?v=2->3, agents.js?v=1->2, wizard.js?v=2->3, signin.js?v=2->3 (who can see what), theme.js?v=20->21 (palette icon), main.js?v=152->153, app.css?v=109->110, w5.css?v=1->2, index.html, locales.
// v177: quick-actions.js?v=4 (a comment reworded) and its importer main.js. v176: more fixes (none of v175 shipped): tools.js (a tap in the profile chip's menu inside the phone sheet reaches it), railmenu.js (a private drag MIME), quick-actions.js (the upload chip without served actions), wizard.js?v=1->2 (onClosed, so the card follows the wizard and never a timer), privacy.js (dispatch-privacy-ack exempt from the wipe), main.js (card on boot/sign-in/wizard close only), index.html (chip aria-controls), locales restricted.banner / host_notice.card_chats / chats_body say who can read a chat (characters.may_use), Image Studio studio.js?v=3->4 (the confirmed count, 409 re-count).
// v175: Image Studio sort + Clear from here down (apps, network-only), the host-storage notice in Settings -> Security + a one-time card (new js/host-notice.js, imported by main.js only), Tools & more on the rail (new js/railmenu.js, tools.js?v=16->17), upload in the quick-actions menu (quick-actions.js?v=2->3), drop files on a chat (new js/chatdrop.js), privacy.js?v=11->12 (new APP_KEYS) and its importer pins.js?v=15->16, main.js?v=150->151, app.css?v=108->109, index.html, locales host_notice.*, rail.*, chatdrop.*, quick.upload*, nav.tools_more*, restricted.banner.
// v174: 3.1.0 - APP_VERSION 3.1.0: about.js?v=21->22 and its importers ext-sdk.js?v=17->18, voice-absent.js?v=15->16, plugins.js?v=15->16, main.js?v=149->150 (the accounts command line and lock-out recovery are server side; no other shell change).
// v173: permission changes of 2026-10-19 - main.js?v=149 (Admins get every tab: Health, the local viewer, host-control settings rows, Backups; a Member gets Settings -> Voice once the add-on owns the pane, and no 403s for the full roster or avatar pools), profiles.js?v=2 + signin.js?v=2 + people.js?v=2 (an Admin manages every profile but the Owner's, adds Admins, sets their passwords, has Machine access), settings_schema.js?v=2, backup.js?v=2, ext-sdk.js?v=17 (shell.can), index.html (Voice tab is not admin-only); locales agents/people/schema/bkp owner wording. v172: post-3.0 ops-check fixes - main.js?v=148 (Settings for Admins and Members, recovery asks for a new PIN), app.css?v=108, dashboard.js?v=10 (a 403 on Health no longer drops an Admin to Restricted). v171: v171: the 3.0 importers of api.js?v=35 get their own bump in main.js (bots-edit 3->4, checklist 12->13, clients 12->13, pins 14->15, plugins 14->15, reactions 26->27, tools 15->16) so a warm client fetches them. v170: v170: 3.0 merge of the settings and agents work (one bump over v168/v169): union of the two shell additions. voice-absent.js?v=14->15 (the models are fetched from the add-on's own Voice page, no shell step) and its importers main.js, plugins.js; w5-api.js imports api.js?v=35. 3.0 agents and tasks - new js/tasks.js (Tasks page, Assign task, @agent, inline task cards), js/task_card.js (live timeline), js/approval_card.js and js/agents.js (Settings -> Agents) join SHELL with tasks.css; api.js?v=34->35 (agents/tasks/approvals calls) and its importers bots-edit.js, checklist.js, clients.js, people.js, plugins.js, reactions.js, tools.js; locales tasks.*, approval.*, agents.*. Settings from one schema, Connections, character details + starter packs, the first-run wizard, encrypted backups: new js/w5-api.js, js/settings_schema.js, js/connections.js, js/characters.js, js/wizard.js, js/backup.js and w5.css join SHELL; main.js?v=147 (Connections and All settings tabs, Details per Bots row, starter packs, wizard + device defaults at boot, Tasks and Agents); index.html (tabs, panes, w5.css, tasks.css); locales schema.*, cxn.*, chars.*, wiz.*, bkp.*, settings.tab_connections, settings.tab_all (see locales/I18N-TODO.md).
// v168: ForgeUI 1.2.0 vendored whole (forgeui.json; docs/development.md, "Themes"): SHELL gains ui-theme/ui-components.css + ui-components.js + locales/en.json + locales/ja.json and adapters/dispatch-compat.css becomes adapters/dispatch-extra.css (the app-owned overlay); index.html links the component layer and adds slate, high-contrast and high-contrast-light to the picker; theme.js?v=19->20 (revision line reads UITheme.version), app-sdk.js?v=2->3 (overlay path, contrast profile from themes.json) and every importer: main.js?v=144->145, ext-sdk.js?v=15->16, the first app's board.js?v=2->3, apps/imagestudio studio.js?v=1->2.
// v167: 3.0 profiles, roles and policy - new js/profiles.js (pure helpers), js/signin.js (profile tiles, first-run setup, Restricted strip, rail chip) and js/people.js (Settings -> People & Profiles) join SHELL; api.js?v=33->34 (me/login/switchProfile/setupOwner/people/devices/..., error.code/fix/retryAfter on thrown errors, signin_required + time_limit/quiet_hours hooks) and its importers bots-edit.js, checklist.js, clients.js, plugins.js, reactions.js, tools.js; ws.js?v=9->10 (a 1008 close stops the reconnect loop); about.js?v=20->21 (APP_VERSION 3.0.0) and its importers ext-sdk.js, voice-absent.js; privacy.js?v=10->11 (APP_KEYS: dp-firstrun-dismissed) and its importer pins.js; main.js?v=143->144, app.css?v=106->107, index.html; locales role.*, signin.*, setup.*, password.*, people.*, restricted.*, notice.*, chip.*, Safe Mode -> Restricted wording (see locales/I18N-TODO.md).
// v166: 2.4.2 — Settings → Bots visibility is two switches, Show locked (safe) and Show unlocked (!hide_unlocked); neither = Hidden (dimmed row, shown on no device); the old visible switch is folded in server-side: main.js?v=142→143, app.css?v=105→106 (.bm-hidden-tag, .bm-row--hidden), about.js?v=19→20 (APP_VERSION 2.4.2) and its importers ext-sdk.js?v=14→15, voice-absent.js?v=13→14, plugins.js?v=13→14; locales settings.show_locked_*, show_unlocked_*, hidden_* (replace safe_badge/safe_title/hide_unlocked_*/show_in_sidebar), settings.show_hidden_desc.
// v165: 2.4.1 — a bot can opt out of quick actions (bot.quick_actions=false): quick-actions.js?v=1→2 (setAllowed), about.js?v=18→19 (APP_VERSION 2.4.1) and its importers ext-sdk.js?v=13→14, voice-absent.js?v=12→13, plugins.js?v=12→13, main.js?v=141→142.
// v164: 2.4.0 — bots hidden on unlocked devices: menubots.js?v=2→3 (hiddenHere, the per-device "show hidden bots" switch), privacy.js?v=9→10 (wipes that key) and its importer pins.js?v=13→14, about.js?v=17→18 (APP_VERSION 2.4.0) and its importers ext-sdk.js?v=12→13, voice-absent.js?v=11→12, plugins.js?v=11→12, main.js?v=140→141; locales settings.hide_unlocked_*, settings.show_hidden*.
// v163: 2.3.9 — Image Studio (apps/imagestudio) and a better lightbox: new js/lightbox-nav.js joins SHELL (gallery stepping, auto-hiding chrome), main.js?v=139→140, tools.js?v=14→15 (the dispatch:lightbox message), app-sdk.js?v=1→2 (lightbox()) and its importers ext-sdk.js, the first app's board.js/thread.js (and index.html board.js?v=1→2), app.css?v=104→105, about.js?v=16→17 (APP_VERSION 2.3.9) and its importers ext-sdk.js?v=11→12, voice-absent.js?v=10→11, plugins.js?v=10→11; locales lightbox.* and the 2.3.7 translations merged from main (ar, de, es, fr, ja, pt, zh).
// v162: 2.3.8 — Settings on a phone: compact Bots rows, the Plugins tools table as cards, wrapping server paths, a full-width Reactions describe box; tools.js?v=13→14, app.css?v=103→104, about.js?v=15→16 (APP_VERSION 2.3.8) and its importers ext-sdk.js?v=10→11, voice-absent.js?v=9→10, plugins.js?v=9→10, main.js?v=138→139; locales tools.settings_path (replaces tools.settings_hint), reactions.generate_placeholder.
// v161: merge of the 2.3.6 fixes (personality.js?v=1→2 draft survives rebuilds, legacy bots skip the advisor default, focus returns; tabstrip.js?v=1→2 arrow click keeps tablist focus; bots-edit.js?v=2→3) onto 2.3.7; main.js?v=137→138.
// v160: 2.3.7 — integrations: new js/integrations.js joins SHELL (one-key setup, Image generation, the Works with DisPatch catalog), llm.js?v=11→12, plugins.js?v=8→9, reactions.js?v=25→26 (needs-line for an unset image tool), push.js?v=1→2 (neutral example name), about.js?v=14→15 (APP_VERSION 2.3.7) and its importers ext-sdk.js?v=9→10, voice-absent.js?v=8→9, main.js?v=136→137, app.css?v=102→103; locales integrations.*, settings.pics_*, settings.pool_needs_cli, reactions.pool_needs_cli.
// v159: 2.3.6 — Settings → Bots → Personality: new js/personality.js joins SHELL (preset picker + system-prompt editor), bots-edit.js?v=1→2, llm.js?v=10→11 (the Connect field reads the bot's persona), app.css?v=101→102, about.js?v=13→14 and its importers ext-sdk.js?v=8→9, voice-absent.js?v=7→8, plugins.js?v=7→8, main.js?v=135→136; locales persona.*.
// v158: 2.3.5 — the Settings tab strip shows and reaches every tab: new js/tabstrip.js joins SHELL (edge buttons, wheel), app.css?v=100→101, about.js?v=12→13 and its importers ext-sdk.js?v=7→8, voice-absent.js?v=6→7, plugins.js?v=6→7, main.js?v=134→135, index.html, locales (settings.tabs_prev, settings.tabs_next).
// v157: 2.3.4 — voice on locked devices: extensions.js?v=2→3 (a locked device mounts add-ons, told it is locked), about.js?v=11→12 and its importers ext-sdk.js?v=6→7, voice-absent.js?v=5→6, plugins.js?v=5→6, main.js?v=133→134.
// v156: 2.3.3 — about.js?v=10→11 and its importers ext-sdk.js?v=5→6, voice-absent.js?v=4→5, plugins.js?v=4→5, main.js?v=132→133 (the reaction pool's daily run never mints into a full shelf; locales reactions.pool_daily_add_hint).
// v155: 2.3.2 — about.js?v=9→10 and its importers ext-sdk.js?v=4→5, voice-absent.js?v=3→4, plugins.js?v=3→4, main.js?v=131→132 (fixes).
// v154: 2.3.1 — llm.js?v=9→10 (Test connection sends target + api_key_env so a connected bot's saved key is used), plugins.js?v=2→3 (restart hint follows the server's rule for failed/incompatible add-ons), main.js?v=130→131 (settings.pane guard before the tabs exist).
// v153: 2.3.1 — about.js?v=8→9 and its importers ext-sdk.js?v=3→4, voice-absent.js?v=2→3, plugins.js?v=1→2, main.js?v=129→130 (version 2.3.1; extension websockets accept a safe bot's thread, voice for Safe-Mode bots).
// v152: 2.3.0 — quick actions (js/quick-actions.js), Settings → Plugins (js/plugins.js) and Bots-tab editing (js/bots-edit.js) join SHELL; the Tools tab folds into Plugins; add-in tabs; main.js?v=128→129, api.js?v=32→33, extensions.js?v=1→2, ext-sdk.js?v=2→3, voice-absent.js?v=1→2, llm.js?v=8→9, tools.js?v=12→13, app.css?v=99→100, index.html, locales (quick.*, plugins.*, bots_edit.*).
// v151: Web Push — js/push.js joins SHELL (Settings → Device → Notifications), this worker gains push + notificationclick (ping only: a title, never message text); main.js?v=127→128, index.html, locales (push.*).
// v150: password fields wrapped in <form data-no-submit> (Chromium form warning), advisor bots hide the thinking row; main.js?v=126→127, index.html.
// v149: 2.2.0 — js/voice-heard.js joins SHELL (the chat marks what a voice-chat listener did not hear); ext-sdk.js?v=1→2 (shell.activity), main.js?v=125→126, app.css?v=98→99, index.html, locales (msg.not_heard, msg.voice_cut).
// v148: 2.2.0 — voice chat is an add-on. drive.js, voice-worklet.js, voice.css, drive-settings.js, voices.js, voice-tools.js leave SHELL; js/extensions.js, js/ext-sdk.js, js/voice-absent.js join it; /ext/ is network-only; i18n.js?v=3→4 (mergeBundle) and every importer's ?v, tools.js?v=11→12, about.js?v=6→7 (APP_VERSION 2.2.0), main.js, app.css, index.html, locales.
// v147: voice is optional (Settings → Voice on/off switch) and its advanced pieces are opt-in tools; new js/voice-tools.js joins SHELL; drive-settings.js?v=3→4, voices.js?v=3→4, drive.js?v=5→6, voice.css?v=3→4, tools.js?v=10→11, about.js?v=5→6 (VOICE_REPO_URL), main.js?v=123→124, app.css?v=96→97, index.html, locales.
// v146: Drive settings move to their own Settings → Voice tab; drive-settings.js?v=2→3, voices.js?v=2→3, drive.js?v=4→5, voice.css?v=2→3, main.js?v=122→123, app.css?v=95→96, index.html, locales.
// v145: neutral example names in drive-settings.js + locales; drive-settings.js?v=1→2, voices.js?v=1→2, drive.js?v=3→4, main.js?v=121→122, index.html.
// v144: Drive mode v2 — drive.js?v=2→3, voice-worklet.js?v=1→2, voice.css?v=1→2,
// new js/drive-settings.js + js/voices.js join SHELL; main.js?v=120→121, app.css?v=94→95, index.html, locales.
// v143: 2.1.0 — checklist/clients/reactions/tools ?v bumps (api.js v32 import). v142: 2.1.0 RC — drive.js
// reconnect gives up after repeated 1013s (drive.js?v=1→2), Drive-mode
// strings localised; main.js?v=118→119, index.html, locales.
// v141: Drive mode — drive.js,
// voice-worklet.js and voice.css join SHELL; main.js?v=117→118, index.html.
// v140: release 2.1.0 — about.js shows
// APP_VERSION 2.1.0. about.js?v=4→5, main.js?v=116→117, index.html.
// v139: release 2.0.0 — about.js shows
// APP_VERSION 2.0.0. about.js?v=3→4, main.js?v=114→115, index.html.
// v138: public-repo scrub — notice.js
// flags any sender metadata block carrying failure:true (no sender named),
// about.js points at the DisPatch_Chat repo. notice.js?v=3→4,
// about.js?v=2→3, main.js?v=113→114, index.html.
// v137: tool fallback
// card buttons / menu ↗ / Settings "New window" switch get their CSS, dead
// locale keys (settings.language_hint, settings.minimal_avatars_hint,
// pins.theme_hint) removed from all eight locales, an unused variable in
// main.js. index.html + main.js?v=112→113 + app.css?v=92→93 + locales.
// v136: settings modal fixed size, Device tab
// cards, pin pills, tools open:window + fallback card, clients site links.
// index.html + main.js?v=111→112 + app.css?v=91→92 + api.js?v=30→31 +
// tools.js?v=8→9 + clients.js?v=8→9 + pins.js?v=12→13 + checklist/reactions
// (import bump only). v135: tools are add-ons on the phone —
  // the Bots page shows ONE quiet "Tools" row under the roster (no tile grid)
  // that opens the tools + parked bots as a bottom sheet; hardware Back and
  // every builtin ‹ close a full-page tool; off the host the Harness /
  // StudioForge / Emails / url tools use their optional remote address or say
  // "host only" instead of framing a loopback URL. tools.js 7→8, main.js
  // 110→111, app.css 90→91, index.html, locales (mail.*).
  // v134: per-tool layout state bridge —
  // a framed static/url/app tool may post {type:'dispatch:tool-state',
  // op:'get'|'set'} and the shell keeps its state in this browser's
  // localStorage (a sandboxed static page cannot); privacy mode wipes that
  // key family (privacy.js APP_KEY_PREFIXES). tools.js 6→7, privacy.js 8→9
  // (so pins.js 11→12), main.js 109→110, index.html.
  // v133: apps — an app's
  // thread hint is keyed by app AND thread (app B's hook can no longer eat
  // app A's hint), and in Safe Mode an app's open-thread is ignored unless
  // the thread's bot is in the session's (safe) roster. main.js 108→109,
  // index.html.
  // v132: the desktop rail's Tools group
  // is ONE button with a popup menu (a row per tool, then the parked bots
  // under a rule); the phone Bots page keeps the tile grid. The old ⌥
  // parked-bots button is gone — its #tools-menu is now that popup.
  // tools.js 5→6, menubots.js 1→2 (comments), main.js 107→108, app.css
  // 89→90, index.html, every locale (tools.menu_aria).
  // v131: apps — trusted add-on packages
  // under apps/<id>/ (docs/design/2026-09-25-apps.md). New module
  // js/app-sdk.js (in SHELL: main.js imports it); the first app moved out of
  // the shell into its own package (js/jobs.js and js/job-thread.js are gone
  // from SHELL, its CSS left app.css, its strings left every locale), and
  // /apps/* is network-only here. api.js 29→30 (jobs calls out, thread(id)
  // in) and so every importer moved: checklist 7→8, clients 7→8,
  // reactions 20→21, tools 4→5; main.js 106→107, app.css 88→89, index.html
  // (the first app's pane is gone, #app-thread-host is new), all eight locales.
  // v130: tool tiles are the bot tile's
  // shape on the theme's surface with line icons (util.js 19→20 gained
  // terminal/mail/users/chart, so every util.js importer moved: viewer 4→5,
  // theme 17→18, reactions 19→20, pins 10→11, markdown 32→33, checklist 6→7,
  // llm 6→7, links 6→7, job-thread 10→11, jobs 9→10, imagejobs 4→5,
  // dashboard 8→9, clients 6→7), and the first app is a builtin tool
  // (tools.js 3→4, main.js 105→106, app.css 87→88, index.html: the board is a
  // tool pane, the mobile Jobs tab is gone; all eight locales).
  // v129: a builtin tool's Settings toggle
  // saves the manifest switch, not the resolved state (tools.js 2→3).
  // v128: Tools — tools.js
  //   1→2: a tool frame is unloaded via about:blank (a bare removeAttribute
  //   kept the old document running), and entry into ANY tool — builtin
  //   panes included, via rememberPrev() — records the chat to return to, so
  //   ✕ on a generic tool opened over a builtin lands on the last real chat.
  //   main.js 103→104, index.html.
  // v127: metadata.notice is the one
  //   collapse convention for machine events — an explicit notice renders as
  //   a one-line notice even when the server also set `sub` (notice.js 2→3),
  //   a plain sub row shows its own first line instead of "Working…", an
  //   info-level dot. main.js 102→103, app.css 86→87, index.html.
  // v126: Tools — new module js/tools.js (in
  //   SHELL): a Tools group in the rail (#tool-list), a generic full-page tool
  //   window (js/appwin.js; it was the #tool-view pane until v225), Settings → Tools, `body.tool-full` on every tool
  //   opener; the ⌥ menu keeps only parked bots. main.js 101→102, api.js
  //   28→29 (and every importer: checklist 5→6, reactions 18→19, clients
  //   5→6, jobs 8→9, job-thread 9→10), app.css 85→86, index.html, every locale.
  // v125: the per-bot scene backdrop tint is
  //   off (owner request: "just use standard") — the message pane uses the theme's own
  //   background. main.js 100→101, app.css 84→85.
  // v124: (2026-09-24) the header mood
  //   face survives the thread_update repaint, an offline boot reboots into
  //   the real tier on the first hello, quote excerpts render as plain text,
  //   Copy copies the alternate on screen, an injected post needs a failure
  //   word to collapse (notice.js 1→2), main.js 99→100.
  // v123: (2026-09-24) js/store.js was the one
  //   module missing from SHELL, so an offline cold start whose HTTP cache had
  //   lost it got the worker's 503 and the boot veil never came down — the
  //   exact case the offline-reading feature exists for. Also main.js 98→99,
  //   store.js, modelchip.js, index.html, theme.css, locales.
  // v122: machine-posted alerts (failed runs,
  //   watchdogs, missed pictures, failed image jobs) collapse to one muted
  //   line — new module js/notice.js (in SHELL), main.js 97→98, app.css 83→84,
  //   all eight locales (msg.notice).
  // v121: calmer chat. Each message shows only
  //   a Copy icon and a ⋯ menu on its timestamp line; Reply, thumbs, Regenerate,
  //   Edit, Copy to composer, Hide from context and Delete moved into the menu.
  //   "Model & thinking" moved into the header ⋯ (the chip only shows when it
  //   has something to say; the model pill is hidden on phones). Settings →
  //   Bots "Change photo" is an icon. main.js 96→97, app.css 82→83,
  //   util.js 18→19, and every module whose import line that changed moved
  //   one ?v= too (clients, dashboard, imagejobs, job-thread, jobs, links,
  //   llm, markdown, checklist, pins, reactions, theme, viewer), index.html
  //   + all eight locales.
  // v120: the theme is now a drop-in folder,
  //   static/ui-theme/ (runtime, tokens, adapters), replacing the two loose
  //   files ui-theme.js / ui-theme.css. Served no-cache with no ?v=, so a
  //   later theme update is "replace the folder" and needs NO bump here: this
  //   worker is network-first, and the shell below is only the offline copy.
  //   This bump is for the path change itself (SHELL entries moved).
  // v119: the first app's detail opens at once
  //   with a loading card, and a second click (or a double-click) while a job
  //   is loading replaces the pending detail instead of stacking a second
  //   overlay that outside-click and Escape could not remove.
  //   job-thread.js 7→8, main.js 95→96 (its importer), app.css 81→82.
  // v118: themes come from the shared theme
  //   package — ten themes (the six DisPatch shipped plus Electric Yellow,
  //   LaserLloyd, LaserLloyd Light and Night Red). Two NEW vendored files,
  //   ui-theme.js (the blocking runtime, first script in <head>) and
  //   ui-theme.css (tokens + the DisPatch adapter), both at ?v=20260922 and
  //   both in SHELL below — without them an offline cold start paints an
  //   unthemed page. theme.css 5→6 (palette blocks removed; DisPatch-only
  //   tokens and the night profile), app.css 80→81, dashboard.css 5→6,
  //   theme.js 15→16 (gallery from UITheme.list()), every locale (theme
  //   revision line + the "More themes" rule), index.html (runtime script,
  //   trimmed pre-paint script and its CSP hash).
  // v117: the feature wave — regenerate with
  //   alternates, edit-and-rerun, quote/reply, a per-thread model and thinking
  //   override with a context meter, the mood-driven header face, scene
  //   backdrops, drafts with a persisted outbox and offline reading, and thumbs
  //   feedback that reaches the agent. Built as five parallel groups and merged
  //   here, which is why this one bump covers them all.
  //   Cache-correctness note, the same trap v114 documents: six modules had
  //   their CONTENT changed by a later group while keeping the ?v= an earlier
  //   group had already assigned — a warm client would have loaded new main.js
  //   beside its stale copy of them. checklist 3→4, clients 3→4, job-thread
  //   6→7, jobs 6→7, privacy 7→8, reactions 16→17. Also in this wave:
  //   api 27→28, app.css 79→80, main 94→95, ws 8→9, and two new modules,
  //   modelchip.js and store.js, at v=1.
  // v116: the cold-start flash, and a resume
  //   that left the last session on screen. The flash was THIS FILE: every
  //   deploy bumps CACHE, so the first reopen of the installed PWA installed a
  //   new worker, clients.claim() fired controllerchange on an already-painted
  //   page, and index.html reloaded it -- paint, tear down, repaint. The fetch
  //   handler is network-first, so that navigation had already brought down
  //   current bytes and the reload bought nothing. It is skipped on a fresh
  //   document now and deferred to hidden otherwise. Separately: returning to
  //   a backgrounded app now covers the screen before re-checking the session,
  //   the check is time-boxed and fails CLOSED, the shared fetch wrapper has a
  //   ceiling at last, and the boot veil re-checks instead of tearing open at
  //   9s over a half-built shell. index.html + main.js?v=93→94 +
  //   app.css?v=78→79 + api.js?v=26→27.
  // v115: the Today/Older split in the thread
  //   list now shows on the PHONE. It shipped "first-cut desktop-only" and the
  //   CSS hid the headers under 769px — a scoping decision that switched the
  //   feature off for the device the list is mostly read on. Search still
  //   suppresses it, because results are ranked by relevance and date buckets
  //   would fight that order. main.js?v=92→93 + app.css?v=77→78 +
  //   thread-sections.js?v=1→2.
  // v114: the hardening round, and a
  //   cache-correctness fix that is the reason this bump matters more than
  //   most. Nine modules had their IMPORT lines rewritten by the previous
  //   round (api.js?v and util.js?v moved) without their OWN ?v= changing, so
  //   a warm client could load new main.js beside stale reactions.js and end
  //   up running two api.js/util.js instances — the split-brain assets.test.js
  //   documents. Every module that differs from the deployed copy is now
  //   bumped: api 26, checklist 3, clients 3, dashboard 7, imagejobs 3,
  //   job-thread 6, jobs 6, links 5, llm 5, main 92, markdown 31, pins 9,
  //   reactions 16, theme.js 15, util 18, viewer 3, app.css 77, theme.css 5.
  //   Behaviour in this round: the job detail modal and the Clients confirm
  //   dialog close on a drop to Safe Mode; tool panes no longer stack; the
  //   Harness session poll stops with its pane; `inert` is ref-counted so
  //   overlapping overlays cannot lift each other's focus trap; job-board
  //   failures keep the rows and a vote never re-fetches; status dots use the
  //   per-palette *-text tokens so they are visible on Paper and Daylight.
  // v113: the Clients job poll now stops when
  //   the pane closes (it rescheduled itself and kept talking to the clients
  //   box for the rest of the session, including after a drop to Safe Mode),
  //   the lock screen is a real labelled dialog that takes and traps focus
  //   through the app's ONE inert owner, the file-drop tick uses --success
  //   instead of an --ok token that has never existed, and the three
  //   admin-only settings tabs are marked as a group. main.js?v=90→91 +
  //   app.css?v=75→76 + clients.js?v=1→2 + index.html changed.
  // v112: the
  //   Emails and Clients panes now close on a drop to Safe Mode (they were
  //   missing from closeAllOverlays and stayed painted on a locked device),
  //   the thinking dot moved to --warning-text (the raw --warning measured
  //   1.02:1 on Paper — a yellow dot on cream), the job detail modal makes the
  //   page behind it inert so Tab cannot walk out of an aria-modal dialog, the
  //   composer's attachment-remove button and the two PIN error lines are no
  //   longer silent to a screen reader, markdown degrades instead of throwing
  //   without a DOM, and the StudioForge "insecure" state got the dot colour
  //   it was missing. main.js?v=89→90 + app.css?v=74→75 + markdown.js?v=29→30
  //   + job-thread.js?v=4→5 + all eight locales changed.
  // v111: the first app's board stopped re-fetching
  //   and rebuilding itself. Filtering and sorting were already happening
  //   client-side in render(), and the toolbar ALSO sent them to the server
  //   and refetched, then replaced the whole board — including the <select>
  //   you had just used — with a "Loading" line. The toolbar is now built once
  //   and never destroyed, filters are pure operations on the list already in
  //   memory, a superseded request cannot win (AbortController), and a
  //   job_updated frame patches one row using the job the server already sent
  //   instead of re-fetching the board on every connected tab.
  //   jobs.js?v=4→5 + job-thread.js?v=3→4 + api.js?v=24→25 + main.js?v=88→89
  //   + app.css?v=73→74 changed; api.js moved, so every module importing it
  //   moved with it.
  // v110: Android-PWA viewport contract
  //   (interactive-widget=resizes-content, so the on-screen keyboard shrinks
  //   the layout viewport instead of hiding the composer under the keys),
  //   the notification-contrast pair (--notify / --dot-idle in every palette,
  //   replacing an unread dot that was DARKER than the resting one), the
  //   markdown sub/superscript whitespace guard (`2^10 = 1024 and x^n` no
  //   longer superscripts the middle of the sentence), and the StudioForge
  //   "insecure" state that finally explains the blank pane over Tailscale.
  //   index.html + main.js?v=87→88 + util.js?v=15→16 + markdown.js?v=28→29 +
  //   app.css?v=72→73 + theme.css?v=3→4 changed, and every module that
  //   imports util.js moved with it — a warm cache holding BOTH util.js
  //   versions would run two copies of RAIL_ICONS.
  // v109: Emails tab (MailForge dashboard,
  //   embedded via its own launch URL — /api/mail/status) and Clients tab
  //   (Overview/Active/Completed/12-step detail against the
  //   clients service's API via /api/practice/* — new module
  //   js/clients.js). Both
  //   unlocked-session only, gated the same way as Harness/StudioForge.
  //   index.html + main.js?v=86→87 + api.js?v=23→24 + app.css?v=71→72 +
  //   en.json + ja.json changed, and clients.js is new — an installed
  //   client MUST pick up a new cache or the new rail buttons 404 on their
  //   module import.
  // v108: the mark's second pass — the
  //   first one read as an ordinary fish (shallow bumps, big tail fan).
  //   Seven real spines on one contour, a small tail, and a simplified
  //   5-spine drawing for the 16px layer of the .ico, where the detailed
  //   one mushes. All five icon files plus the inline .boot-logo.
  // v107: the mark is a pufferfish drawn in
  //   the app's own icon language — white line art on a black tile, no fill
  //   and no colour, replacing the cartoon orange fish. favicon.svg,
  //   favicon.ico, favicon-32/icon-192/icon-512.png and index.html's inline
  //   .boot-logo all carry the same paths. The shell caches the icons by
  //   PATH, so without this bump an installed client keeps the old fish.
  // v106: one icon language, everywhere. The
  //   mobile tab bar, the settings tab strip, the chat header, the composer,
  //   the Bot Manager badges and the lock face were still colour emoji (the
  //   platform's own palette, not this app's) — they're line-icon <svg> now,
  //   in currentColor, like the rail. util.js gained iconLabel()+more
  //   RAIL_ICONS entries; main.js's iconifyChrome() does the swap at start
  //   and locale strings keep their emoji only as the no-JS fallback (stripped
  //   at render via glyphless()). util.js?v=14→15, main.js?v=85→86, llm.js
  //   ?v=3→4, app.css?v=70→71, index.html (all 11 util.js importers moved
  //   together). The shell is cached by PATH, so
  //   without this bump an installed client keeps painting the old emoji.
  // v105: the two big empty-state emoji (no bot picked, no chat picked) plus
  //   the "no threads yet", file-server-empty and "connect an AI" glyphs are
  //   line-icon <svg>, not colour emoji — they take the panel's own
  //   --text-secondary, so they theme like the rest of the app. util.js
  //   ?v=13→14 (all eleven importers), llm.js?v=2→3, main.js?v=84→85,
  //   app.css?v=69→70.
  // v104: the PIN screen follows the theme.
  //   The lock face was pinned to the purple palette (data-palette in
  //   index.html + color-scheme: dark in app.css); its backdrop now derives
  //   from --bg-primary so it wears the active palette like every other
  //   surface. index.html + app.css?v=68→69 + theme.css?v=2→3.
  // v103: tablet rail overflow — the rail's
  //   button group (pins, custom links, ⚙) is a scrolling column above the
  //   phone breakpoint and a WRAPPING row below it, so buttons no longer fall
  //   off the bottom of a landscape tablet or off both edges of the Bots page.
  //   app.css?v=67→v=68 + index.html. Shell is cached by PATH, so without this
  //   bump an installed tablet keeps painting the broken layout.
  // v102: the first app's detail-panel rewrite —
  //   real modal CSS (scroll fix, dark/light token colours, full-screen
  //   sheet ≤640px, corrected z-index stack), single-render job-thread.js
  //   (feedback-for-Scout, activity log, server-truth vote state), the
  //   applied-endpoint fix, thumbnail emoji fallback, and board auto-
  //   refresh after a vote. index.html + main.js + api.js + jobs.js +
  //   job-thread.js + app.css + every locale changed, so an installed
  //   client MUST pick up a new cache.
  // v101: DeepSeek Harness live sessions pane (third tab: launch several dsh
  //   runs at once, watch each one's live event stream, Stop to make it
  //   disappear). index.html + main.js + api.js + app.css + every locale
  //   changed, so an installed client MUST pick up a new cache.
  // v100: appearance is a fixed palette, not a dark/light pair. theme.css?v=1→v=2 (six [data-palette] blocks; light-dark() and the data-theme selectors are gone), app.css?v=64→v=65 (the Settings → Theme gallery), theme.js?v=13→v=14 (palette persistence + picker; the rail button now opens Settings → Theme), main.js?v=81→v=82 (theme tab + rail wiring). The shell is cached by PATH, so without this bump an installed client would keep serving itself the old theme.css and paint an unstyled page.
const SHELL = [
  '/',
  // The theme runtime, tokens and the DisPatch adapter (the drop-in folder,
  // v120). The runtime is the first script in <head> and paints the theme
  // before anything else, so an offline start without it has no theme at all.
  '/static/ui-theme/ui-theme.js', '/static/ui-theme/ui-theme.css',
  '/static/ui-theme/adapters/dispatch-extra.css',
  // ThemeForge component layer (v168): index.html links the sheet and
  // defers the script; the string tables are fetched on demand by
  // UIComponents.loadLocale(), so an offline switch of language still works.
  '/static/ui-theme/ui-components.css', '/static/ui-theme/ui-components.js',
  // ThemeForge 2.0 icon sprite: railIcon()/uiIcon() draw every chrome icon from it.
  '/static/ui-theme/icons.svg',
  // The ThemeForge menus part (menus and the command palette) and the app door to it.
  '/static/ui-theme/parts/ui-menus.css', '/static/ui-theme/parts/ui-menus.js', '/static/js/menu.js',
  '/static/ui-theme/locales/en.json', '/static/ui-theme/locales/ja.json',
  '/static/ui-theme/locales/ar.json', '/static/ui-theme/locales/de.json', '/static/ui-theme/locales/es.json', '/static/ui-theme/locales/fr.json', '/static/ui-theme/locales/pt.json', '/static/ui-theme/locales/zh.json',
  '/static/theme.css',
  '/static/app.css', '/static/wake-cover.css', '/static/js/wake-cover.js',
  '/static/dashboard.css', '/static/w5.css', '/static/tasks.css',
  // 2026-12: the one picture viewer (main.js imports it; Image Studio loads it in its own window).
  '/static/ui-theme/parts/ui-viewer.css', '/static/ui-theme/parts/ui-viewer.js', '/static/ui-theme/parts/ui-layers.js',
  '/static/ui-theme/parts/ui-files.css', '/static/ui-theme/parts/ui-files.js',
  '/static/ui-theme/parts/ui-composer.css', '/static/ui-theme/parts/ui-composer.js', '/static/js/message-box.js',
  '/static/ui-theme/parts/ui-waits.css', '/static/ui-theme/parts/ui-waits.js',
  '/static/js/turn-wait.js',
  '/static/ui-theme/parts/ui-lists.css', '/static/ui-theme/parts/ui-lists.js',
  '/static/ui-theme/parts/ui-picker.css', '/static/ui-theme/parts/ui-picker.js', '/static/js/bot-rail.js',
  // The talking character: loaded when first needed (never at start), cached so it works offline.
  '/static/js/bot-character.js', '/static/js/character-test.js', '/static/js/character-kit.js', '/static/js/chat-character-gate.js', '/static/js/chat-character.js', '/static/js/chat-dock.js',
  '/static/ui-theme/parts/ui-stage.css', '/static/ui-theme/parts/ui-stage.js', '/static/ui-theme/parts/ui-rigs.js',
  '/static/ui-theme/parts/ui-animals.js', '/static/ui-theme/parts/ui-maker.css', '/static/ui-theme/parts/ui-maker.js',
  '/static/ui-theme/parts/ui-finder.js',
  '/static/ui-theme/parts/ui-colour.css', '/static/ui-theme/parts/ui-colour.js', '/static/ui-theme/parts/ui-comfort.css', '/static/ui-theme/parts/ui-comfort.js',
  '/static/ui-theme/parts/ui-themes.css', '/static/ui-theme/parts/ui-themes.js',
  '/static/js/gallery.js',
  // 4.0 chat-first profiles: one sheet, a section per frontend package.
  '/static/profiles.css',
  // 4.4 settings standard: the Settings looks (settings.css) and their builders (settings-ui.js).
  '/static/settings.css', '/static/js/settings-ui.js',
  '/static/js/main.js', '/static/js/api.js', '/static/js/ws.js',
  '/static/js/markdown.js', '/static/js/text-style.js', '/static/js/checklist.js', '/static/js/util.js', '/static/js/theme.js',
  '/static/js/reactions.js', '/static/js/i18n.js',
  '/static/js/dashboard.js', '/static/js/privacy.js', '/static/js/llm.js',
  '/static/js/nim.js', '/static/js/about.js', '/static/js/pins.js',
  '/static/js/imagejobs.js', '/static/js/advisor.js', '/static/js/links.js', '/static/js/handoff.js', '/static/js/handoff-page.js', '/static/js/portal-page.js', '/static/js/viewer.js',
  '/static/js/menubots.js', '/static/js/integrations.js',
  // The app SDK (2026-09-25): statically imported by main.js, so a cold
  // offline start needs it. The apps themselves (/apps/*) are never cached.
  '/static/js/app-sdk.js',
  // Emails + Clients tabs (added 2026-09-19). clients.js is a pure module —
  // no side effects at import time — but it MUST be in SHELL so the cold
  // offline start resolves the import main.js now carries. The Emails pane
  // has no module of its own (its logic lives in main.js next to Harness/
  // StudioForge), so there is nothing else to add here for it.
  '/static/js/clients.js',
  // Thread list Today/Older bucketing (added 2026-09-15). Pure module —
  // no side effects at import time — but it MUST be in SHELL so the cold
  // offline start resolves the import that main.js now carries.
  '/static/js/thread-sections.js',
  // Per-thread model/thinking override chip (Feature 7, added 2026-09-20).
  // Pure module, no side effects at import time — same reasoning as
  // thread-sections.js just above: it MUST be in SHELL or a cold offline
  // start has the import main.js carries but not the file behind it.
  '/static/js/modelchip.js',
  // System-notice classifier (2026-09-24): pure module, imported by main.js.
  '/static/js/notice.js',
  // Drafts / outbox / offline reading (IndexedDB). Statically imported by
  // main.js — tests/shell-modules.test.js now asserts every js/*.js is here.
  '/static/js/store.js',
  // Tools rail group + generic tool pane + Settings → Tools (2026-09-25).
  // Pure module, statically imported by main.js.
  '/static/js/tools.js',
  // Tool windows: the manager and its pure state/geometry (statically imported by tools.js).
  '/static/js/appwin.js',
  '/static/js/appwin-state.js',
  // Extensions (2.2.0): the loader, the SDK shell object and the page the
  // Voice tab shows while the voice add-on is absent, all statically imported
  // by main.js. An add-on (/ext/<id>/…) is NEVER cached here: see the fetch
  // handler. (Voice chat itself left the shell in 2.2.0.)
  '/static/js/extensions.js', '/static/js/ext-sdk.js', '/static/js/voice-absent.js',
  '/static/js/plugins.js', '/static/js/bots-edit.js',
  // What a voice-chat listener did not hear of a reply (2.2.0): pure module,
  // statically imported by the message renderer in main.js.
  '/static/js/voice-heard.js',
  // Web Push settings row (2026-10-12): pure module, statically imported by
  // main.js.
  '/static/js/push.js', '/static/js/quick-actions.js',
  // 2.3.5: the edge buttons + wheel of the Settings tab strip (main.js imports it).
  // 3.0 profiles, roles and policy: pure helpers, the sign-in / setup DOM and
  // Settings -> People & Access, all statically imported by main.js.
  '/static/js/profiles.js', '/static/js/newchat.js', '/static/js/signin.js', '/static/js/lock-split.js', '/static/js/people.js',
  // 3.0: Connections, the schema-driven settings page, backups, character details and the
  // first-run wizard, all statically imported by main.js, plus the REST calls they share.
  '/static/js/w5-api.js', '/static/js/settings_schema.js', '/static/js/connections.js',
  '/static/js/wizard.js', '/static/js/backup.js',
  '/static/js/tasks.js', '/static/js/task_card.js', '/static/js/approval_card.js', '/static/js/agents.js',
  // The one-time "stored on the host computer" card, imported by main.js only (the
  // full notice is static markup in index.html, Settings -> Security).
  '/static/js/host-notice.js',
  // The bar vs the Tools & more popup (which static rail buttons sit where), main.js.
  '/static/js/railmenu.js',
  // 3.2: the Settings sections, the old tab ids (aliases) and the settings search.
  '/static/js/settings-nav.js', '/static/js/settings-resize.js', '/static/js/settings-head.js',
  // 4.0 chat-first profiles (Foundation scaffolding): My bots, the bot editor, Reset to
  // default and People permissions, statically imported by main.js and settings-nav.js.
  '/static/js/my-bots.js', '/static/js/bot-editor.js', '/static/js/account-reset.js', '/static/js/profile-picture.js',
  '/static/js/people-perms.js',
  // 4.1 managed bots: the Copies and chats panel, statically imported by characters-page.js.
  '/static/js/bot-kits.js',
  '/static/js/characters-page.js', '/static/js/save-bar.js',
  '/static/js/pack-dialog.js',
  // 4.3: isHidden + voiceHash, what was left of characters.js (characters-page.js imports it).
  '/static/js/bot-ids.js',
  '/static/js/give-to.js',
  // Drop files on a chat: Insert into chat / Upload to File Server (main.js).
  '/static/js/chatdrop.js',
  // 4.0 scale round: rail paging and the windowed message list, the Storage and image cards, the "image expired" placeholder.
  '/static/js/thread-pager.js', '/static/js/storage-card.js', '/static/js/media-expired.js',
  // Trusted Types: the dispatch-html policy every HTML write goes through (2026-12 UI round, S5).
  '/static/js/trusted-html.js',
  // 4.3: the outside sign-in (OIDC) card for the Owner and the People/Account link buttons.
  '/static/js/oidc-settings.js',
  // 4.4 settings: the Connections overview (cxn-overview.js) and Access for programs (machine-access.js), both lazy.
  '/static/js/cxn-overview.js', '/static/js/machine-access.js',
  // 4.4 settings: the picture set editor for reaction and avatar sets, lazy.
  '/static/js/pool-setup.js',
  // Install metadata + icons. These were missing, so a cold offline start had
  // the shell but no manifest and no icon — the PWA that is the whole reason
  // this worker exists degraded to an unnamed, iconless page.
  '/static/manifest.webmanifest',
  // Bare paths like the rest of SHELL (the fetch handler keys by pathname, so the
  // ?v=3 icon URLs in index.html and the manifest land on these same entries).
  '/static/favicon.svg', '/static/icon-192.png', '/static/icon-512.png',
  '/static/icon-maskable-512.png', '/static/apple-touch-icon.png',
  // Every locale, not just the active one: the language picker switches without
  // a reload, so an offline user must be able to pick any of them. English is
  // load-bearing beyond its own locale — it is the per-key fallback dictionary,
  // so a missing en.json degrades EVERY language, not just en.
  '/static/locales/en.json', '/static/locales/ar.json', '/static/locales/de.json',
  '/static/locales/es.json', '/static/locales/fr.json', '/static/locales/ja.json',
  '/static/locales/pt.json', '/static/locales/zh.json',
  '/static/ui-theme/parts/ui-thinking.css', '/static/ui-theme/parts/ui-thinking.js',
  '/static/ui-theme/parts/ui-markdown.css', '/static/ui-theme/parts/ui-markdown.js',
  '/static/ui-theme/parts/ui-maths.css', '/static/ui-theme/parts/ui-maths.js',
  '/static/ui-theme/parts/ui-diff.css', '/static/ui-theme/parts/ui-diff.js',
  '/static/ui-theme/parts/ui-approvals.css', '/static/ui-theme/parts/ui-approvals.js',
  '/static/ui-theme/vendor/marked/marked.umd.js', '/static/ui-theme/vendor/dompurify/purify.min.js',
  '/static/ui-theme/vendor/highlight/highlight.min.js', '/static/vendor/github-dark.min.css',
];

// Fetched by the page when the first formula is there (ui-maths.js), 730 kB with the font, and kept
// from then on by the fetch handler. An update of the app takes them along, so formulas still
// show offline after it; a device that never saw a formula never loads them.
const KEPT = ['temml.min.js', 'Temml-STIX2.css', 'STIXTwoMath.woff2'].map((f) => `/static/ui-theme/vendor/temml/${f}`);

// The ?v= each versioned shell file is loaded at. GENERATED by
// frontend/scripts/startup-graph.mjs from index.html and js/*.js (re-run it after any
// ?v= bump; tests/startup-graph.test.js fails until you do).
// startup-versions:begin
const VERSIONS = {
  '/static/app.css': '178',
  '/static/apple-touch-icon.png': '3',
  '/static/dashboard.css': '9',
  '/static/favicon.svg': '3',
  '/static/js/about.js': '28',
  '/static/js/account-reset.js': '11',
  '/static/js/advisor.js': '7',
  '/static/js/agents.js': '12',
  '/static/js/api.js': '42',
  '/static/js/app-sdk.js': '19',
  '/static/js/approval_card.js': '8',
  '/static/js/appwin-state.js': '2',
  '/static/js/appwin.js': '10',
  '/static/js/backup.js': '12',
  '/static/js/bot-character.js': '17',
  '/static/js/bot-editor.js': '9',
  '/static/js/bot-ids.js': '1',
  '/static/js/bot-kits.js': '17',
  '/static/js/bot-rail.js': '1',
  '/static/js/bots-edit.js': '13',
  '/static/js/character-kit.js': '5',
  '/static/js/character-test.js': '5',
  '/static/js/characters-page.js': '42',
  '/static/js/chat-character-gate.js': '3',
  '/static/js/chat-character.js': '20',
  '/static/js/chat-dock.js': '3',
  '/static/js/chatdrop.js': '11',
  '/static/js/checklist.js': '28',
  '/static/js/clients.js': '22',
  '/static/js/connections.js': '15',
  '/static/js/cxn-overview.js': '4',
  '/static/js/dashboard.js': '16',
  '/static/js/ext-sdk.js': '42',
  '/static/js/extensions.js': '5',
  '/static/js/gallery.js': '3',
  '/static/js/give-to.js': '3',
  '/static/js/handoff.js': '1',
  '/static/js/host-notice.js': '11',
  '/static/js/i18n.js': '5',
  '/static/js/imagejobs.js': '10',
  '/static/js/integrations.js': '15',
  '/static/js/links.js': '15',
  '/static/js/llm.js': '25',
  '/static/js/lock-split.js': '4',
  '/static/js/machine-access.js': '6',
  '/static/js/main.js': '265',
  '/static/js/markdown.js': '47',
  '/static/js/media-expired.js': '2',
  '/static/js/menu.js': '4',
  '/static/js/menubots.js': '4',
  '/static/js/message-box.js': '1',
  '/static/js/modelchip.js': '3',
  '/static/js/my-bots.js': '16',
  '/static/js/newchat.js': '4',
  '/static/js/nim.js': '10',
  '/static/js/notice.js': '5',
  '/static/js/oidc-settings.js': '4',
  '/static/js/pack-dialog.js': '4',
  '/static/js/people-perms.js': '15',
  '/static/js/people.js': '30',
  '/static/js/pins.js': '42',
  '/static/js/plugins.js': '37',
  '/static/js/pool-setup.js': '4',
  '/static/js/privacy.js': '33',
  '/static/js/profile-picture.js': '13',
  '/static/js/profiles.js': '6',
  '/static/js/push.js': '7',
  '/static/js/quick-actions.js': '14',
  '/static/js/railmenu.js': '9',
  '/static/js/reactions.js': '41',
  '/static/js/save-bar.js': '1',
  '/static/js/settings-head.js': '2',
  '/static/js/settings-nav.js': '30',
  '/static/js/settings-resize.js': '3',
  '/static/js/settings-ui.js': '2',
  '/static/js/settings_schema.js': '17',
  '/static/js/signin.js': '23',
  '/static/js/storage-card.js': '4',
  '/static/js/store.js': '3',
  '/static/js/task_card.js': '8',
  '/static/js/tasks.js': '14',
  '/static/js/text-style.js': '2',
  '/static/js/theme.js': '31',
  '/static/js/thread-pager.js': '5',
  '/static/js/thread-sections.js': '5',
  '/static/js/tools.js': '47',
  '/static/js/trusted-html.js': '1',
  '/static/js/turn-wait.js': '4',
  '/static/js/util.js': '25',
  '/static/js/viewer.js': '23',
  '/static/js/voice-absent.js': '27',
  '/static/js/voice-heard.js': '3',
  '/static/js/w5-api.js': '9',
  '/static/js/wake-cover.js': '1',
  '/static/js/wizard.js': '16',
  '/static/js/ws.js': '11',
  '/static/profiles.css': '30',
  '/static/settings.css': '4',
  '/static/tasks.css': '6',
  '/static/theme.css': '16',
  '/static/w5.css': '8',
  '/static/wake-cover.css': '1',
};
// startup-versions:end

// Where the install step fetches a SHELL entry from, and how.
//
// A versioned file is fetched at the EXACT URL the page uses (`main.js?v=194`): the copy
// the page itself just downloaded sits in the HTTP cache under that URL, so this costs a
// 304, not a second download. That second download used to be most of the bytes of a
// first visit and of the first open after every deploy, on the same slow link the page
// was booting over (cache: 'reload' on bare paths, which the page never uses).
//
// Every entry is fetched with cache: 'no-cache', i.e. REVALIDATED with the server and
// never trusted blindly from the HTTP cache: a copy picked up while a deploy was half
// written (or an old file answered under a new ?v=) is replaced here instead of being
// pinned into the worker for the life of this CACHE, and a phone that heuristically
// cached the old pufferfish icon-192.png under its bare URL cannot put it back (v204).
//
// The entry is STORED under its bare pathname, the key the fetch handler reads.
function precacheRequest(path) {
  const v = VERSIONS[path];
  return new Request(v ? `${path}?v=${v}` : path, { cache: 'no-cache' });
}

self.addEventListener('install', (e) => {
  // All or nothing, like cache.addAll(): one missing file fails the install and the
  // previous worker (with its complete cache) stays in charge.
  e.waitUntil(caches.open(CACHE)
    .then((c) => Promise.all(SHELL.map((path) => fetch(precacheRequest(path)).then((res) => {
      if (!res.ok) throw new TypeError(`precache ${path}: HTTP ${res.status}`);
      return c.put(path, res);
    }))).then(() => Promise.all(KEPT.map(async (path) => {
      if (!await caches.match(path)) return;
      const res = await fetch(precacheRequest(path));
      if (res.ok) await c.put(path, res);
    }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});


self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Cache ONLY the same-origin app shell. Everything else (API, websocket,
  // media, avatar images, cross-origin embeds) stays strictly network-only —
  // chat media must never persist in Cache Storage (No-Image Mode and
  // per-profile media rely on it),
  // and opaque cross-origin responses bloat the quota.
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const p = url.pathname;
  // Apps (/apps/<id>/…) are network-only, always: an app is served with its
  // own caching rules and its data is gated per session, and a precached
  // copy would outlive an app that was switched off in tools.yaml.
  // Extensions (/ext/<id>/…) likewise: an add-on's code is operator-only,
  // content-hashed (`?v=`) by the server and must never outlive its install
  // — or reach a device after it locked — through a cached copy.
  if (p.startsWith('/apps/') || p.startsWith('/ext/')) return;
  const isShell = p === '/' ||
    (p.startsWith('/static/') && !p.startsWith('/static/avatars/'));
  if (!isShell) return;
  // An unversioned file (no ?v=: locales, guide pictures, the theme folder) must
  // revalidate, never come from the browser's heuristic HTTP cache: 4.2.0 shipped
  // new strings and a warm phone kept its old en.json, so new labels showed as
  // humanized keys. A navigation request cannot be re-made with a cache mode.
  const req = (!url.search && e.request.mode !== 'navigate')
    ? new Request(e.request, { cache: 'no-cache' }) : e.request;
  // A versioned file at the version THIS worker precached (VERSIONS) is answered from
  // this worker's own cache, without touching the network: the ?v= moves whenever the
  // bytes do, so the copy is the file. This is what makes a reopen cost no requests for
  // the 70-odd startup modules. Another version (a page newer or older than this worker,
  // during an update) goes to the network as before, and is NOT written into this cache,
  // so the entry under the bare path always holds exactly VERSIONS[path] and an older
  // tab never gets a newer module under its old URL.
  const v = url.searchParams.get('v');
  const pinned = v !== null && e.request.mode !== 'navigate' && VERSIONS[p] !== undefined;
  if (pinned && VERSIONS[p] === v) {
    e.respondWith(caches.open(CACHE)
      .then((c) => c.match(p))
      .then((hit) => hit || fetch(req)));
    return;
  }
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && !pinned) {
          const copy = res.clone();
          // Key by pathname only (drop ?v=N): the install-time precache
          // (bare paths, see SHELL) and runtime fetches (versioned URLs) must
          // land on the SAME cache entry per logical file, or stale ?v=N
          // variants pile up under distinct keys and an offline fallback
          // match can resolve to any of them instead of the latest one.
          caches.open(CACHE).then((c) => c.put(url.pathname, copy)).catch(() => {});
        }
        return res;
      })
      // Single key per pathname above means an exact match is always the
      // freshest version fetched (or the install-time precache if none was).
      //
      // caches.match resolves to UNDEFINED on a miss, and respondWith(undefined)
      // is a TypeError — the fetch handler rejects and the browser reports a
      // network error whose cause looks like the service worker itself. That is
      // the offline path for anything not in SHELL and not yet fetched (a
      // locale added since install, a vendor file). Answer with a real, minimal
      // 503 instead: a response the caller can see the status of.
      .catch(() => caches.match(url.pathname).then((hit) => hit || new Response(
        'Offline — this file is not in the cache.',
        { status: 503, statusText: 'Offline', headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
      )))
  );
});


// ---------------------------------------------------------------------------
// Web Push (2026-10-12). The server sends a PING — {kind, thread_id, title},
// e.g. "Nova replied" — and never message text, so a lock screen shows that
// something arrived and nothing of what it says. Opening the app decides what
// this device may see, by the usual session rules.
// ---------------------------------------------------------------------------
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = {}; }
  const title = (typeof d.title === 'string' && d.title.trim()) ? d.title.slice(0, 80) : 'DisPatch';
  const thread = typeof d.thread_id === 'string' ? d.thread_id.slice(0, 200) : '';
  e.waitUntil((async () => {
    // The app is open and in front: it is already showing the reply.
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some((c) => c.focused && c.visibilityState === 'visible')) return;
    await self.registration.showNotification(title, {
      // One notification per thread: a newer ping replaces the older one.
      tag: thread ? `thread:${thread}` : 'dispatch',
      // Versioned like the install icons: the browser fetches these itself (no
      // service worker in between), so a bare URL could come from its HTTP cache
      // and show the retired pufferfish on a phone that once cached it.
      icon: '/static/icon-192.png?v=3',
      badge: '/static/icon-192.png?v=3',
      data: { thread_id: thread },
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const thread = (e.notification.data && e.notification.data.thread_id) || '';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((c) => new URL(c.url).origin === location.origin);
    if (win) {
      await win.focus();
      if (thread) win.postMessage({ type: 'dispatch:open-thread', thread_id: thread });
      return;
    }
    await self.clients.openWindow(thread ? `/?thread=${encodeURIComponent(thread)}` : '/');
  })());
});
