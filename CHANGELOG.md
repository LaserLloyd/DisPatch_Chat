# Changelog

All notable changes to DisPatch Chat are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Preview of a talking character.** In a bot's Details, **Preview** plays it as it will look beside the chat, at the same size: at rest, talking a line in the bot's own voice, turning its head,
  laughing, surprised. **Larger** shows it big.
- **Test** goes through everything a talking character can do, one thing at a time: breathing, eyes, each mouth, talking, each face, head, ring, soft parts, and its size in each place. Each line says whether it
  plays, is not there and which step of Edit adds it, or failed and why; what the character cannot report is left to the eye. It changes nothing.
- **Set what a view shows:** in the character maker's preview the frame of each view is dragged and resized by hand; the chat, Details and a voice chat show it so. The mark a half of a chest hangs from is turned round it.
- **A chest in layers.** In the character maker: where its halves meet, on a line or one in front of the other, what is worn over it, what is underneath (also drawn, by your own image server where there is one, else by the picture service, with its price, and in the colour of the cloth around it), and "Try it" at the picture itself.
- **Poke it.** A mouse or a finger on a soft part of a character moves it: beside the chat, in a bot's Details, in the Test and in the maker. On a phone that is the larger one under the header; a tap anywhere else on it makes it small
  again, as before. In the maker "How much it moves" sets how lively a chest is.
- **Edit** opens the character maker with the character as it is, all of it: its picture, marks, drawn faces and the pictures between them, a chest, name and view.
- **In the character maker:** a close look at the face, a handle that turns each eye, a clearer chest step, a preview of its own in the frame the chat has, and three ways for a mouth that is not drawn: have it drawn, bend the
  one of the picture, or keep it shut. The same choice stands in the bot's Details.
- What a character was made from stays with who made it: the whole picture that was brought is left out of a file saved from the maker, of an export, of a copy shared with the household, and of what others who use the bot are sent.
- **How much shows:** face, head and shoulders, to the waist, or the whole picture, as far as the picture goes. It changes at once, everywhere the character is shown.
- Add-ons can give a bot's voice for such a line (`bots.voiceSample`).

### Changed

- "Make again" is called **Make a new one**: it starts from the bare picture. Settings give the focus back to the button that opened them.

### Fixed

- **A talking character made from one picture moves its mouth.** It was saved with its mouth shut unless a picture service had drawn one, and nothing said so. It
  talks with the mouth of its picture now. A bot's Details say how its character speaks, and a character of one picture has the choice: mouth moves, or stays shut.
- **A view framed past the edge of a character's picture** ends there with the plain backdrop; a dark strip showed before.
- **After a dropped connection:** a chat stays on screen when its messages cannot be fetched, and messages deleted on another device disappear. A reply you watched being written counts as read on all your devices; a page in the background no longer marks anything read.
- **A chest with one half in front:** each half is a layer of its own. A poke or a drag moves one half and not the other, and each swings in its own time. Open an older character in the maker and save it once to get the new picture under the front half.
- **Talking characters made earlier:** opened in the maker, one says what it gains by being saved again, asks whether its picture is a drawing or a photo when it does not know, and offers "Start over from the picture" for doubled mouths. A wide grin with braces or fangs keeps them while it talks; a head moves through a turn and keeps its mouth.
- **No picture limit in the character maker.** It stopped at 24 pictures a person a day; that is gone. Your picture service's own plan and the spending limits you set yourself still count.
- **Character maker, faces:** your own image server can draw them now, free: only mouth and eyes change. The picture service redraws the whole picture, which suits a wide grin. With both, you pick; one is suggested. The maker asks whether the picture is a drawing or a photo, and what is special about the mouth, such as fangs. Shut eyes of a drawing are made on the spot, free. A face that failed shows why and has its own retry.
- **Character maker:** it says how long the pictures take before you press. When your own image server is busy or was restarted, it says so in plain words.
- **"Let it talk" draws all its pictures.** DisPatch let each person have one drawing at a time and refused the others the character maker asks for beside it, so one picture came and the rest failed.
- **Image Studio:** a workflow without a picture no longer covers the list and the form.
- **A character shown as a whole picture thinks without its frame turning:** the frame stands still and the gap runs along it.
- **A chest moves when the character talks, breathes, turns its head or changes its mood,** also in a character saved before.
- **A chest moves as it was made, the cloth over it too.** One saved before is put right when it is read.

### Changed (the talking character)

- **Opening a chat with a talking character no longer stops the page** for a moment: the graphics card is woken once, when DisPatch has started and nobody waits for it, and the character is worked out in pieces.
- **The first turn of a head no longer stops the page** for a moment.
- **Soft parts of a character** move a little further in a laugh than before at the same setting, and go on moving while the head turns.
- **A character can be shown whole.** Where a circle would cut off what moves, the character maker takes the whole picture in a frame, and it is shown so in its settings and beside its chat.
- **The character maker** has a field for the character's name and a button to hear it speak.
- **A chest can move with its own weight:** in the character maker under "What else moves", off until you tap it.

### Changed (making a talking character)

- **"Save to DisPatch" stands at the top of the character maker** as soon as there is a character, and stays there while you scroll. It says when it is saving, and why when it did
  not work. "Start again" puts the character aside; "Bring it back" returns it. A character from a file is saved by the same bar.

### Changed (the interface kit)

- **The shared parts come from CoreForge 3.0.0** (a development build until its release), the kit that was called ThemeForge. The save bar of a long form stands at its top and stays there.
- **Close settings is the kit's standard button**, the same in every app that uses it. Closing Settings, or opening another section, keeps what you typed and had
  not saved: the fields and the bar are there when you come back. A lock or another profile clears it.
- **What you typed in a bot's Details is kept** when the bot changes somewhere else at the same time; it used to be thrown away with the old panel.
- **A character in the small place** beside a chat (a phone, a chat in its own window) is drawn at the full rate while it moves, and so is a turn of the head in the large one.

### Changed (saving)

- **Save stays in view.** A bot's Details, the bot editor, a person, an agent and a connection show a bar with Save and Discard as soon as something
  is changed; it stays on the screen while you scroll and says when saving failed and why. The button used to be at the end of the form.
- **A talking character from a file** has its own page with Save at the top.

### Changed (the talking character's place)

- **It has one fixed place beside the chat** and stays there while you scroll: at the foot of the chat list; on a phone, or with the list folded
  away, in the chat's header, one press larger in a band under it. It used to stand over the messages and leave whenever it was in the way.
- **✕ puts it away**, for every chat on the device, and the same place brings it back. Put away it is not drawn.
- An add-on's button for it stands beside it (`shell.replies.addControl`): DisPatch Voice's speaker button does.

### Fixed (the bar on the left)

- **Settings, Switch profile and Sign out stand on the bar again** instead of inside the profile button's menu, and from 600 to 1023 px the whole bar
  with its bots is there again instead of behind the bot's name. The phone is as it was.

### Added (talking characters)

- **Replies read aloud.** With an up-to-date DisPatch Voice add-on a chat has a speaker button: the replies are heard in the bot's voice while they
  arrive, and its talking character says them, its mouth on the sound. Off until pressed, remembered for each chat.
- **`shell.replies`** for add-ons: what happens to a reply in the open chat, and the character that says it (docs/extensions.md).
- **A character from a file.** Settings, Characters, Details has **Choose a file** beside **Make one**: the character is shown first and kept by
  *Use this one*, exactly as the file has it. Same rights and same check as for one made here.
- **Livelier characters** (ThemeForge 2.6.3): a head that is drawn from several sides turns while it waits, listens and thinks, and speaks from the
  front; mouths and lids go through drawn in-between pictures; hair and ears swing. Characters that were saved before play as they did.
- **Drawn more often only while something moves:** 25 pictures a second then, 12 at rest as before, 8 in the header picture.
- **An add-on's web worker may load the add-on's own scripts** (`script-src 'self'` on `/ext/` files). DisPatch Voice needs it to hear mouth shapes.

### Changed (the message box)

- **Files upload while you write**, each with its progress and a button to try again. A message sent before they are there waits for them and then
  goes by itself. Files stay with their chat when you open another one; they used to be dropped.
- **Type `/`** at the start for the quick actions and **`@`** for the agents you may give a task. Paths and addresses stay plain text.
- **Writing Japanese.** In Safari the Enter that ends a word no longer sends the message. Words you speak wait until the word you are writing has ended;
  before, they took its place.
- **On a phone** the keyboard stays up after Send. A phone's hint that needs two lines is shown whole.
- **Someone else's words** no longer stand in the greyed-out box after a lock or a change of profile, and a message copied into the box is kept as a draft.
- The box is the shared interface kit's (`composer`), set up in `js/message-box.js`. Keys, drafts in the profile's own store, Stop, the outbox and
  `shell.composer` are as before.

### Added (speaking into the message box)

- **A place for a microphone in the message box.** With an up-to-date DisPatch Voice add-on there is a microphone beside Send: speak, and the words go
  in at the cursor. Nothing is sent by itself. Without the add-on, or with voice off, the box is as before.
- **`shell.composer`** for add-ons: a button beside Send, a line over the row, the text field, and the unsent words of a chat (docs/extensions.md).

### Added (Image Studio: change a part of a picture)

- **"Change a part"** on every picture in the results and in its viewer, and for an upload or a picture from a chat: paint
  over a spot, say what should be there, and only that spot is drawn anew. Outside it every pixel is the original again, at
  the original's size, whatever the drawer sent back; the edge is soft. "Before and after" compares both, and the result can
  be changed again, sent to a chat or used like any other picture.
- **Who draws it** is read from the image server's own list of workflows (`/v1/workflows`): those that take a mask, and
  those that change a picture by instruction. One counts as working while the model
  files it names are there (`/ui/api/catalog`; a file under another folder or with a date in front of its name is found too) and it was not
  refused lately for something that is not installed. An edit that is refused for that goes on by itself with the next best one, and its tile says so. "Automatic"
  takes the one that fits the picture's style (from the workflow or words it was made with, the bot whose chat it is from,
  or a camera's mark in the file); you can name another. The dialog says when a photo's new part would look drawn. OpenAI's picture models (`gpt-image-*`) are a second source, within
  the daily spend cap. The button is there only while one of them can do it (`supports.mask` in `/state`).
- **An edit is a job of its own.** It waits in the image server's queue for as long as it takes, shows its place and how
  far it is, can be stopped and begun again, and goes on after DisPatch was restarted without drawing anything twice.
  `POST /api/apps/imagestudio/generate` with `mask` starts one; `GET /edits` lists them.
- An uploaded reference picture opens in the editor without an error in the browser's console.

### Fixed (stopping, sign-in)

- **DisPatch stops at once** while it draws spare pictures for a bot's shelf. The picture that is being made is given up and no other is begun; before,
  the round went on after everything else had shut down, and the service manager ended the process after 45 seconds.
- **The limit on wrong PINs across the whole install** counts its ten minutes from the first wrong PIN. They used to begin with the start of the
  computer, so the count could begin again in the middle.

### Changed (shared interface kit 2.6.1)

- **Approval cards** come from the kit. A card shows all of what an agent asks for, not the first 300 characters: the
  command, the file, and a change to a file as a diff with the changed words marked. It says how long there is left to
  answer (for profiles that know the timeout), Y, A and N answer from the keyboard, and an answered card folds to one line.
- **No, with a reason.** "No, and say why" denies the call and tells the agent the reason, as a steering message sent just
  before the answer. When the agent cannot be told, the answer still counts and a notice says so.
- **Formulas.** TeX in a message (`$a^2$`, `$$ … $$`, `\( … \)`, `\[ … \]`, a `math` code block) is drawn as a formula, also
  while the reply arrives. Prices such as "$5 to $10" stay text. The library (Temml) and its font are fetched with the first
  formula and then work offline.

### Changed (shared interface kit 2.6.0)

- **Appearance.** Theme cards with trying on, a theme from your own colour, "Match system" with a day and a night theme,
  and text size, line spacing, font, density, contrast, motion and solid surfaces. What you had chosen is kept. Add-on
  pages load the same theme runtime, so they follow all of it.
- **Image Studio.** Results can be chosen together (the button, a tick, Ctrl, Shift or a long press) and sent to a chat or
  downloaded in one go; two of them can be compared with a divider, side by side or by turns. "Set as bot avatar" has a real
  picture editor: move, zoom, turn, straighten, light and colours. The reference picture can be cut and changed before it is sent.
- **Talking characters.** A new maker: the picture itself moves, the face is found in the browser (nothing is uploaded
  for that), and pieces such as ears or a hat can be added. Saved characters play as before. With the subscription
  service it can also draw a character from words. In chats the character thinks, works, talks and reacts with the reply.

### Added

- **What a model thinks, in a box above its reply.** While it thinks the box is alive, and it folds to one quiet line
  with the time and the tokens when the answer starts; open it at any time. It comes from the API's own field, from marks
  inside the text (`<think>`, channels and others) and from OpenClaw agents, and is stored beside the message
  (`metadata.reasoning`), never in its text: search, previews, speech and what goes back to a model are as before.
  A reply that was only thinking keeps its error and shows the box. Settings, Appearance, Thinking: Collapsed, Open or Hidden.
- **A text style per bot:** Standard, Role play, or rules of your own in JSON, with a sample and the mistakes shown while
  you type (Settings, Bots, Details; `text_style` in the API).

### Changed

- **Message text is drawn by the shared interface kit.** Replies look and work as before, with a few differences: a
  reply that is still arriving shows its tables, pictures and code as they grow; long replies are formatted to the end
  instead of turning into plain text or being cut off; `> [!DANGER]` and `> [!INFO]` are note boxes too; a footnote's
  number is a button that jumps to the note and back; tables sort and resize with the kit's own controls.

### Changed

- **One viewer for every file.** The File Server and the Local Viewer open pictures, video, sound, text, markdown and
  other files in the same full-screen viewer as the chat, with zoom, next and previous (File Server), Download and Back.
  Folders and web pages stay in the Local Viewer. A text or song on the File Server no longer opens a new browser tab,
  the eye on a chat's document card opens the viewer too, and `/api/files/{id}/raw` now serves PDF inline so it can be read.

### Fixed

- **Image Studio in its own window ignored the lock.** Its pictures and an open viewer stayed readable after a lock, a
  sign-out or a switch to another profile, and on coming back to the window. It is now covered on return until the server
  has answered, and a lock or switch in another tab of the same browser reaches it at once (without such a tab, within
  half a minute). Other app pages can use the same with one line (`ownWindow()`, docs/apps.md).
- **Coming back to DisPatch could show what lay above the cover.** An open picture, the command palette or the voice chat
  stayed readable while the page checked whether you are still signed in, and the last chat could show for a moment
  before a lock was finished.
- **Two labels say what they mean.** The Clients page heads its links "Preview links", and the Agents setting speaks of
  the advisor's hand-offs.
- **The clean-up could bin files that were still in use.** A picture whose name had a space, a bracket, a `+` or non-Latin letters looked unused, to the nightly clean-up and to the backup mirror's guard; so did a file dropped into a File Server sub-folder, or dropped since the last restart. Names are now read in full, a doubtful one keeps the file, and dropped files are added to the File Server list instead of being binned.

### Added

- **Talking characters.** Settings, Characters, Details has a new row that turns a bot's picture into a character that moves
  and talks. You put boxes on the eyes, brows and mouth and see it move at once; nothing leaves the device. With a MiniMax
  key that somebody has confirmed as part of a subscription, it can also find the face and draw better parts: each press
  says first how many pictures go where, there is a daily number per person, and the household's picture limits count.
  Nothing is saved before "Use this one", the picture itself is kept, and removing the character brings it back. Bots with
  an Animal Friends picture have a ready character. Whoever may see a bot's picture may see its character, and whoever may
  change the one may change the other. Backups and your own export include it.
- **The character in the chat.** It waits, listens while you type, thinks while the reply is made, talks while it arrives
  and shows a failed reply for a moment. When it would cover what you are reading, and on a phone once the chat is
  scrolled, it moves into the picture at the top. That picture is now its switch; the picture itself opens with Show
  picture in the chat's menu. Appearance has a setting to turn it off on a device. It is never there in No-Image Mode or
  on a locked screen. Voice chat, with the add-on, shows the same character.
- **Choose which character keeps the system notices.** The weekly System thread (`channel: "system"`) always sat in the
  lead character's chat list, so machine notices looked like that character's own messages. The setting
  `system.notices_character` (Settings, System; `DISPATCH_NOTICES_CHARACTER`) names another character to keep it. The
  thread's id and history stay the same, so programs that post or read it need no change; the current week moves with
  the next notice. Empty, or an id nobody here has, means the lead character. Pushes and the unread rules are unchanged.
- **Text size and Motion in Settings → Appearance** (per device). Text size: Standard, Large (112.5 %) or Larger
  (125 %) of the browser's own size, in DisPatch and in the tool pages that take its theme (Image Studio; a page
  of someone else's keeps its own size); Motion: "As the device is set" or Reduce, which
  stops sliding and fading here even when the device allows it. Both are attributes on `<html>`
  (`data-text-size`, `data-motion`) set by the new `js/display-prefs.js` and by the `<head>` no-FOUC script
  before first paint (its CSP hash moved). Every font-size and line-height in the app's stylesheets is now rem,
  and the root keeps the reader's size (it no longer takes the type scale's fluid step, which made a rem 1 to
  6 % larger than the reader's size). App text set in px before draws at exactly the same size; text the
  library sizes in rem (theme card names, a few labels) is up to 1 px smaller on wide screens, as the library
  designs it (`frontend/tests/type-scale.test.js`, `display-prefs.test.js`).
- **System notices: threads made by programs stay out of the way.** A thread now has a `kind`, `chat` (default) or
  `system`. A program using the API key marks its own threads with `POST /api/threads {"kind": "system"}` (or later
  with `PATCH /api/threads/<id> {"kind": ...}`); the weekly System thread (`channel: "system"`) is one, and existing
  weekly threads are marked at start-up. Only the API key may set or clear the kind: a signed-in person of any
  profile gets 403 `thread_kind_machine_only`. In the chat list, system threads sit in a **System notices** section
  below Today, collapsed by default, with a count and a quiet "N new"; the open state is remembered per profile on
  each device. They wear a fixed gear icon, never draw from the avatar pool, post no greeting and fire no reaction
  (markers are stripped, the autopilot stays off, `/api/reactions/fire` answers 409). A post that needs a person (an
  inject that pushes, or an error notice) gives the thread `attention_since`: it shows in Today with the normal
  unread dot and lights the character's dot until read. Thread payloads and `/api/unread` rows carry `kind` and
  `attention_since`.
- **How long a locked session can be resumed is an install setting.** `resume_hold_hours` in `security.yaml`
  (whole hours, 1 to 168; default 12, also used when the value is missing or invalid) sets how long **Resume
  previous session** stays available after a lock or an idle lock. Resuming still needs the profile's own PIN or
  password, with its own throttle and the drop after five wrong tries; past the window the session is dropped with
  its remembered device, as before.
- **MiniMax setup offers the models the plan serves today.** The MiniMax preset (Connect an AI, one-key setup and
  the connection card) suggests `MiniMax-M3.1-Flash`, `MiniMax-M4` and `DeepSeek-Flash` (DeepSeek V4.1-Flash-1214 on
  the same subscription) instead of the old `MiniMax-M3`. It no longer sends `thinking: disabled`, which M3.1-Flash
  and M4 refuse with a 400; the reasoning comes back separately (`reasoning_split`) and is never shown in a reply.
  DeepSeek suggests `deepseek-flash` (the id its model list shows; the older Pro id is no longer suggested) and
  Anthropic the 5.5 generation (`claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`).
- **An app or tool page opened in its own tab lands in the page, at any address.** DisPatch's session cookie
  belongs to one exact address, so a link to `/apps/<id>/` under another name of the same install (the tailnet
  name instead of `localhost`, an IP, https instead of http) used to end on a "needs another profile" page whose
  only exit was DisPatch's home. Now a refused page navigation goes to a sign-in page **on that address**
  (`/auth/portal`): profile tiles, PIN or password through the existing sign-in, then straight to the page. A
  link can preselect the profile with `?dp_profile=<id or name>`, so only the PIN is typed.
- **No PIN when you are already signed in.** A link button or a URL tool that opens a DisPatch page at another
  address of this install from a signed-in tab arrives signed in as the same profile, through a launch ticket
  (single use, 60 seconds, bound to profile, page and origin, carried in the URL fragment). The first time on an
  address the page asks "Continue as <name>?" once; a browser signed in there as someone else is never switched
  by a ticket. If the ticket cannot be had or used, the tab falls back to the sign-in page with your profile
  preselected. Details and limits:
  [docs/apps.md](docs/apps.md), "An app in its own tab, at any address".

- **Keys from the command line.** `python -m app keys list | set | test | remove` names every key DisPatch holds: whether
  it is set, its last four characters, where it is kept and how its last test went. A value is asked for or read from
  standard input, never an argument and never printed. The page for people is [docs/keys.md](docs/keys.md).
- **Replacing the machine API key can leave the old one working for a while.** `overlap_hours` on `POST /api/auth/api-token`,
  or `python -m app token rotate --keep-old-hours N` (0 to 168), so that scripts can be changed one by one. Off by
  default: the old key stops at once. Only its hash is kept.
- **A damaged database says what to do.** When `chats.db` cannot be opened, the last line of the log names the newest copy
  that works and the command that puts it back; `python -m app.backups restore` takes a snapshot or a copy's folder too.

- **Three offers on the last page of the setup wizard,** each off unless ticked: remember devices for 90 days
  (notifications need remembered devices), daily encrypted backups, and answering only at known addresses. The address in
  use goes on the list before the list counts, so ticking the last one cannot shut its owner out.
- **Settings shows what the server knows.** Backups says when and why the last scheduled backup failed, or why a restore
  did not happen at the last start. Characters says when the bot list file is damaged, before anyone tries a change. Tools
  says that some panes need the Owner's PIN when there is none. **Access for programs** offers to keep the replaced key
  working for an hour, a day or a week, and shows until when.
- **`tests/e2e/resilience.py`** breaks something under an open page (server stopped or killed, link cut, reply failed,
  no network, storage blocked or full, a hostile chat, a slow phone, 13 checks) and asks whether the person is told, whether
  anything is lost or doubled, and whether the page recovers by itself.

### Security

- The new routes (`GET /auth/portal`, `GET /auth/handoff`, `POST /api/auth/handoff`,
  `POST /api/auth/handoff/redeem`) add no second credential path, set no cookie `Domain` and keep
  `SameSite=Strict`. The portal's return target is validated on the server (an app or tool path on the same
  origin); tickets are minted only for a live, unlocked session that could open the page, only towards an
  origin that is exactly this install (no look-alike name, other port or downgrade to plain http), and redeeming
  one is throttled like a PIN. See
  [docs/security.md](docs/security.md), "Signing in on another address".
- **Trusted Types, report-only, and a Permissions-Policy on the shell.** `/` and `/static/index.html` now send
  `Content-Security-Policy-Report-Only: require-trusted-types-for 'script'; trusted-types dispatch-html dompurify`
  and a `Permissions-Policy` that turns off geolocation, payment, USB, serial, HID, MIDI and screen capture for
  the shell and its frames, and the camera for its frames (`camera=(self)`: a photo from the phone's camera picker
  is never at stake; the microphone stays with the voice add-on). Both are added on top; the enforced
  CSP, cookies, CSRF and WebSocket checks are unchanged. Every HTML write in the chat code now goes through one
  policy module (`js/trusted-html.js`), and clearing writes use `replaceChildren()`. Nothing is enforced yet: the
  report-only drive still shows the service-worker registration and the vendor script loader, listed in
  [docs/design/trusted-types.md](docs/design/trusted-types.md) with what enforcing needs.

- **The server's own Anthropic credential stays on the server.** A Test of an Anthropic connection without a key let the SDK
  find one by itself (`ANTHROPIC_API_KEY` and others) and send it to the address in the form, which any Admin may type.
  It is refused now, the key never follows a redirect, and `ANTHROPIC_CUSTOM_HEADERS` goes to Anthropic's own address
  only.
- **The gate, the add-on routes and the sign-in page read the same path as the router.** A `%3F` or `%23` in an id cut the
  path short in the gate, so the route's permission and its upload limit were skipped (the handlers' own checks held).
- **Nothing one person sends can stop the app for everybody:** a message of unfinished markers, a search of hundreds of
  short words, an animated profile picture, a very large request body (now 64 KB for sign-in and 8 MB for the rest; an
  app's routes 64 MB, uploads keep their own limits), a PDF that unpacks to gigabytes, a long export; a fetched page can no
  longer choose a slow text decoder, and what a page, a provider or a picture link sends compressed is unpacked in bounded
  pieces. A validation error no longer sends a long input back.
- **Addresses:** a bot's inline address and "Connect an AI" get the same check as a connection (no link-local or cloud
  metadata address), and a picture provider on the internet can no longer point DisPatch at the home network.
- A `[[doc:id]]` reference reads only files of the chat's owner; an avatar has one address, so another spelling no longer
  skips the character check; only the Owner makes agent bots through the old `POST /api/bots` too; a research request
  copied from a page fetched in the same turn is ignored; an open tab follows a change of its profile's bot list at once.
- The chat database, its snapshots and the mirror of pictures and files are readable by DisPatch's own account only. On
  Windows the files that hold a credential get an owner-only ACL, and the dashboard names any that others can read.
- `SECURITY.md` said that `[[media:/path]]` in a machine's message reads from the media folders only. It reads any picture
  or video outside the refused folders; the text says so now.

### Changed

- **Menus, the command palette, the picture viewer, file choosing and the reply's waiting line are ThemeForge 2.4's own parts.**
  Every action, word and role rule stays as it was; the app's own versions of these are gone. The File Server's drop and the
  pasted pictures use the same part. A menu never opens over the sign-in screen, and a lock closes an open menu, the palette
  and the viewer. The viewer's "details stay open" choice carries over.
- **An add-on may serve a `.bin` file** (`application/octet-stream`), so a library it carries can fetch its own model.
- **Work on a shared GPU server is ordered by who is waiting.** Three bands: 1 a person is using it, 2 automated work
  somebody waits for, 3 background.
  - Refilling a picture set (`DISPATCH_POOL_FREE_VRAM=1`) unloads only idle models the server reports at priority 3. It
    used to unload every idle, unpinned model, the one a person was chatting with included. A model a person's direct
    chat used in the last half hour is kept whatever priority it was loaded with; when a name used in that
    time matches no loaded model (it may be an alias or a preset of one), none is unloaded.
  - A picture in a bot's reply to a typed or spoken message is sent at 1 (it was 3); one in a program's post, or in a
    turn a program started, stays at 3. `POST /api/image-jobs` without a `priority` means 1 for a signed-in person and
    2 for the API key (it was 1 for both). The reaction **Generate** and picture-set **Test** buttons send 1. Who started
    a turn comes from the server's own sign-in, never from the request, and changes no permission.
  - DisPatch's own picture queue starts the best band first, then the oldest. The oldest picture
    that has waited half its time limit goes first, and one past it is ended even while the queue is full.
  - Model calls: a person's turn asks at 1 unless the bot's settings state another `priority` (it said nothing, which the
    server reads as background), a turn a program started through an app at 2, the nightly advisor digest at 3, the AI bot
    builder at 1. These are sent only to a StudioForge server (a connection of that type, or the server in `DISPATCH_GPU_LEASE_URL`) or where the
    bot's `extra_body` already states a `priority`. StudioForge calls also carry `X-SF-Client: dispatch-chat`.
  - Replies fetched whole (the bot builder, a speculative voice reply) now honour the entry's `extra_body`.
- **Settings is calmer and quicker to find your way in.** Every setting is where it was; what changed is how a page
  reads. The window opens larger (1120 by 860, still resizable). A fixed line above the page names the open section
  and, on a long page, links to each of its parts, with the one you are reading marked (`js/settings-head.js`; the
  links are read from the page, so an add-on's parts get one too). Section titles are sentence case at text size, card
  outlines are quieter, and a phone's section list is a plain list instead of a stack of boxes. Appearance: the opt-in
  themes wait behind **More themes**, which names them and starts open when one is in use. Account: your picture's
  buttons sit in the card that shows it, and the recovery steps wait behind **Lost your PIN?**. Tools: the household's
  tools come first; the shortcut form, the tools this install cannot run and the path to `tools.yaml` each wait behind
  one line. Characters: a row's buttons lose their boxes until you point at them. People on a phone: one line per
  person.
- **Chat on a wide screen: one centred column.** From 900 px the conversation and the message box share a column of at
  most 864 px, so your messages sit near the replies they answer. The column that was removed on 2026-09-04 sat at the
  left edge; this one is centred. Phones are unchanged.
- **The empty chat screen shows your bots** as buttons on a desktop, and a **New chat** button when the chosen bot has
  no chat yet, instead of a line telling you to pick a bot.
- **Less to load before the first chat.** Settings → People and Backups are fetched when they are opened, the setup wizard only where setup is not finished;
  one that cannot be fetched says so and offers to load again. All are still kept for offline use.

- **Tablets get two panes (600 to 1023 px):** the chat list and the chat side by side, where a tablet
  in portrait used to get the phone's one-pane layout with a tab bar (up to 768 px) or a squeezed
  three-column desktop. The bot rail is a drawer there: the list header (the bot's picture and name)
  is a "Switch bot" button that slides in every bot with its name, the tools and the rail's buttons
  as captioned 56 px tiles, over a scrim; picking a bot, a scrim tap or Esc closes it, and focus goes
  in and comes back. On a tablet the switcher has the list header's first row to itself and the
  header's buttons take the second (beside them it had about 70 px and the name was cut), and the
  profile menu opens above the profile button, as on a phone (beside it, it covered the next tile).
  The phone layout now ends at 599 px (`PHONE_MQ` in `main.js`, the same edge in `app.css` and
  `profiles.css`); `--sidebar-width` is 0 on a tablet (`theme.css`), so
  window docking and the collapsed list need no rules of their own
  (`frontend/tests/tablet-rail.test.js`, `tests/e2e/ui_fit.py --only tablet` at 600, 744, 820 and
  1023 px). While the drawer is open the page behind it is inert and Back closes it; Tools & more
  opens above it; a profile change shuts it; and a dot on the button (with words for a screen
  reader) says when another bot has a new message. The drawer is its own module
  (`js/rail-drawer.js`), loaded only on a tablet. `roles_axe.py` signs in and works at the four
  tablet widths too.
- **The desktop rail's foot is one profile button.** With a profile in use, Profile, Settings, Switch
  profile and Sign out (four 26 to 38 px bars) fold into the 44 px profile button; its menu has
  Settings, Switch profile and Sign out (menu items carry `data-act`). With no profile, Settings keeps
  its own button. The shared profile's first-visit card says where Switch profile is in each layout
  (two new strings in eight locales). The e2e helpers learned the fold and the drawer
  (`ui_fit.Page.rail_item` / `open_settings`, `roles_axe`, `theme_parity`).
- **Confirm and rename dialogs are ThemeForge's** (`UIComponents.confirm` / `.prompt`, through `uiConfirm` and
  `uiPrompt`, with DisPatch's own words). They are named by their title and described by their message for a
  screen reader, a dangerous confirm (Delete chat) starts on Cancel, the Enter that finishes a Japanese or Chinese
  IME word no longer submits a rename, focus returns where it was, and on a phone they are a bottom sheet. The
  app's own dialog is gone (the browser's stands in if the library did not load). A press outside the box cancels, as before. The library's
  own words (Close, Copied, Dismiss) follow the app's language. Kept as DisPatch's, because the library's are not equal for these
  uses: the counted confirm with a third button (People, Characters), the toast (one line spoken through the
  app's live region; the library's toast region is no longer a live region), the menus (their own placement and
  the phone sheet) and the settings switches (`frontend/tests/forgeui-dialogs.test.js`).
- **The Purple theme card previews itself through ThemeForge 2.1's own `[data-palette="purple"]` block;** the S7
  work-around that copied the `:root` tokens onto the card through the CSSOM is gone (`polish.test.js`,
  `ui_fit.py --only polish`).
- **One z-index ladder.** The 21 loose stacking numbers in four stylesheets are named once in `theme.css`
  (`--dp-z-raised` up to `--dp-z-wizard`) with the values they had, so nothing moves
  (`frontend/tests/z-ladder.test.js`).
- **Status colours from the theme.** Chat callouts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`,
  `[!CAUTION]`) and the System dashboard's levels use the theme's status text colours (ThemeForge 2.1
  `--info-text`, `--success-text`, `--warning-text`, `--danger-text`, and `--text-link` for Important) instead of
  fixed hues: the warning label was amber on white on the light themes (about 2.3:1)
  (`frontend/tests/status-colours.test.js`).
- **ThemeForge 2.1.0** (`forgeui.json` pin 2.1, `frontend/static/ui-theme/` refreshed by `python -m forgeui vendor`,
  never by hand). What changes on screen comes from the library: Glacier, Midnight Gold and Forest fill the main
  button with their own colour and a dark label, Paper's accent is ink blue, the black (OLED) themes raise their
  cards a step, buttons and fields are about 4 px taller with 14 px text, and a text field on a phone uses 16 px
  so the phone does not zoom in on it. DisPatch's own text scale is unchanged: its `--step-*` values moved from
  `theme.css` to the overlay (`frontend/overlays/dispatch-extra.css`), which loads after the bundle. Since 2.1
  the sprite symbols carry no `style` (strict CSP); `.rail-icon > use` takes the theme's stroke width so the
  rail and header icons keep their weight. The two new optional files `ui-layered.css` and `ui-icon-masks.css`
  are vendored but not loaded yet (`frontend/tests/forgeui-21.test.js`, `theme-palettes.test.js`).
- **Phone: an open conversation is a focused screen.** Inside a chat the tab bar hides, the chat takes the full
  height and the composer sits on the gesture inset (with the on-screen keyboard up the bar used to leave about
  190 px of a 508 px screen for the messages). The header's tools launcher moved into the chat's ⋯ menu as
  **Tools & more**, so the bot's name keeps the header, and **Reconnecting…** shows under the header instead of
  over the name. `tests/e2e/ui_fit.py --only focus` measures it.
- **The reply's status and one Send/Stop slot.** While a bot works, a line beside its dots always says what it is
  doing (the server's phase, or "Working…" when it names none; the composer foot no longer repeats "Waiting for
  response…"). Stop stands in Send's place while the field is empty; typing a follow-up brings Send back beside it,
  because sends still queue while a reply runs. A stopped reply says **Reply stopped.** (`turn.stopped`, all eight
  locales). On a touch-only device Enter is a new line, Send sends and so does Ctrl/Cmd+Enter (a tablet with a
  keyboard and no trackpad); `enterkeyhint` follows. Enter that confirms an input-method word never sends. Why
  there is no hardware-keyboard guess: [docs/design/conversation-2026-12.md](docs/design/conversation-2026-12.md).
  `ui_fit.py --only composer,enter` measures it.
- **Message rhythm.** A thread with unread replies opens on a **New messages** line above the first of them
  (`msg.unread_divider`, all eight locales) instead of past them at the bottom. A run of messages from one sender
  within five minutes shows its time once, on the last (screen readers still hear every time). On touch, a
  message's Copy and ⋯ show when you tap it, on keyboard focus and always on the newest reply, and its ⋯ opens
  every action as a sheet at the bottom edge, 👍 👎 as one row on top. Press and hold is left to the system: it
  selects text as in any app. The quiet actions stay operable and in the accessibility tree (⋯ faintly visible on
  every row), and every rule that does not need `:has()` works without it; the phone's tab bar hides in a
  conversation by a `body.view-chat` class. A reply's text keeps about 72 characters a line above 900 px (it ran past 140 at 1440 px).
  `ui_fit.py --only rhythm` measures it; swipe-to-reply was left out.
- **Installed app.** The home-screen icon offers two shortcuts, **New chat** and **Search** (`manifest.webmanifest`
  `shortcuts`, `/?shortcut=new|search`, handled at the end of boot and dropped from the address bar). The icon
  shows how many chats wait for you (`navigator.setAppBadge`, the same threads that light a bot's dot; cleared at
  zero; nothing where the Badging API is missing). Coming back to the app (a back-forward-cache restore, the phone
  waking it, the network returning) reconnects at once instead of after the backoff, and a socket that stayed
  silent while asleep is replaced (`ChatSocket.wake`). After the silent reload onto a new version the app says
  "DisPatch was updated." once (`toast.updated`, all eight locales). A share target was left out: a share is an
  OS-started navigation, the session cookie is `SameSite=Strict`, and whether it arrives could not be shown on a
  real phone; `SameSite` is not relaxed for it. `ui_fit.py --only pwa` drives the rest.
- **Small polish.** Settings -> Theme: the **Purple** card shows its own dark preview under a light theme (its
  tokens are the `:root` defaults, so the card inherited the active palette; `theme.js` now gives it the `:root`
  tokens from the stylesheet). A warning or error notice says **Warning** / **Error** beside its own icon, not only
  as a coloured dot. A chat nobody wrote in is not listed once you leave it (the open one, pinned ones, one a bot
  is working in and the Archived view still show; nothing is deleted, and New chat still reuses it). Search folds
  identical hits in one chat into one row with "N more like this in this chat" (`search.more_same`). A Basic
  profile's chat header shows a **Kids** chip (`chip.kids`; display only, nothing enforced changes).
  `ui_fit.py --only polish` drives all five. In Arabic the search field no longer runs off the left edge of the
  search dialog (`ui_fit.py --only search-rtl`).
- **A long streamed reply no longer re-renders from the top on every frame.** The finished blocks of a reply
  (paragraphs, headings, lists, quotes, closed code blocks) are rendered once and kept; only the block still being
  written is rendered again (`streamSplit` in `markdown.js`). It never cuts inside a code fence, a `$$` block or an
  open `\[`, `\(` or `[[` pair, between two items of one list or two quotes, before an indented continuation, or
  anywhere in a text with link reference definitions, raw HTML or plain-text length; a whole-text `replace` frame,
  a cut that moves back or a No-Image Mode change starts over. In jsdom a 20,000-character reply
  took about 0.3 s of rendering instead of 7.3 s; `ui_fit.py --only stream` checks that a kept block stays the
  same node while the reply arrives and that the finished reply is unchanged.

- **DeepSeek's flash model is called `deepseek-flash`.** DeepSeek's model list shows only that id; `deepseek-v4-flash`
  is now an alias of the same model at the same price. The DeepSeek box (Atlas's chat and a new DeepSeek connection)
  and the DeepSeek Harness pane's default catalog use `deepseek-flash`, as dsh's own catalog does. A character or
  connection that still names `deepseek-v4-flash` on DeepSeek's API keeps working: the request is sent as
  `deepseek-flash` and the stored setting is left as it is. Other hosts' ids (OpenRouter's `deepseek/...`) are
  not touched.
- A refused navigation to an app or tool **page** in a tab of its own answers `303` to `/auth/portal` instead of
  the `401`/`403` HTML note. Scripts, assets and a page framed in DisPatch's pane answer as before.

### Fixed

- **A question that got no answer keeps its card with Retry,** also after a reload, after the connection broke, or when a
  server restart took the question with it (one that had failed before the restart loses it). The failure is no longer shown twice (in the chat and as a toast), and Regenerate followed by Stop
  ends in a quiet line instead of an error.
- **The page starts in a browser that blocks storage.** Reading `sessionStorage` threw there and ended the start half-way.
  A chat opened on a slow connection waits up to a minute for its messages instead of showing as empty after 20 seconds.
  With no network, the start page says "Not connected" instead of "Failed to fetch".
- **A PIN with letters can be typed on a phone:** the sign-in form offers "My PIN has letters". The card about adding a
  password no longer speaks of a shared PIN.
- **Keyboard and phone details.** A code block wider than its box takes focus and scrolls with the arrow keys. Identical
  search hits unfold, so each can be opened. Closing Tools on a phone gives the focus back to the ⋯ button. A phone that has
  never opened a chat says what to tap, and an empty chat just left is gone from the list at once.
- **The image pool guard no longer takes one graphics card's free memory for another's:** when the selected card reports
  no figure, the answer is "unknown".

- **An agent or app bot's picture can be changed again.** Settings → Characters → Details had no Picture field,
  and the full editor (which has one) is not offered for agent and app bots, so their owner had no way to upload
  one. The Identity group now starts with a Picture row (Upload / Change picture through the face picker, Remove
  picture after a confirm) on every row whose picture the signed-in profile may change: a personal bot it owns,
  with `actions.reorder` and `actions.edit`, never a template. The row uses the existing owner route
  `POST`/`DELETE /api/me/characters/{id}/avatar`; no permission changed (`frontend/tests/characters-page.test.js`,
  `backend/tests/test_characters_manage.py::test_picture_row_rule_matches_the_avatar_route_for_every_kind`).
- **The end of a chat stays in view when the keyboard opens.** The message list kept its top when its height
  shrank, so the newest messages and the bot's status line went behind the on-screen keyboard; it now stays at
  the end when it was there (`ui_fit.py --only focus,enter,composer`).
- **Stop works on direct (API and advisor) bots.** The composer's Stop sent every bot's abort to the agents'
  gateway, where a direct bot's turn does not run: the reply carried on (or, with no gateway, Stop answered 503).
  It now cancels the turn holding the thread and keeps the text already shown, by the same rule as a voice
  barge-in (`backend/tests/test_composer_stop.py`).

- **Daily chat, small fit fixes.** The message search dialog keeps one height, so the field you type in no longer
  jumps when results arrive or run out. On a phone, the composer's hint fits on one line while Stop sits beside
  Send; System notice rows, a code block's Wrap and Copy, and document cards are a finger high; a document card's
  icon and edges download the file, its preview eye shows again, and a document-only message no longer draws an
  empty bubble under the card. An open chat marks **Chats** in the phone tab bar instead of New chat.
- **Controls and navigation.** On a touch screen, Settings buttons, fields, filter chips and disclosures are 44px
  high (a rule meant to do this lost to more specific ones and left them at 36px). The profile menu opens next to
  its chip (above it on a phone) instead of over it, the Switch and Sign out buttons and the tab bar. On the
  desktop rail, a bot's name shows on hover again (the styled tip was clipped by the rail and never appeared).
  The jump-to-bottom button stays above the composer however tall a draft or attachment makes it. In Files,
  "Delete this & older", and Retry on a stopped reply, are a finger high on a phone.
- **Local refinements.** Message search excerpts show the words, not the markdown around them (`**`, table
  pipes), with the match still highlighted. The search field is named by its heading for screen readers and is
  16px on a phone, so iOS no longer zooms the page. The phone tab bar and account row captions are 12px, and
  server paths in Settings 13px. The sign-in card says what to do on the step on screen: no repeated "Choose a
  profile" under "Pick your profile", and "Enter your PIN" (or password) on the credential step; tiles in a row
  end together. On a phone, message menu rows and Forgot PIN / Cancel are 44px, and the System health bar's
  "updated" line gets a line of its own. On the desktop, first-run cards start under the chat header. In Arabic,
  the mirrored buttons no longer show Back on the desktop or the list collapse button on a phone.
- **One typo or one failed read no longer costs the bots, the sign-ins or the keys.** A `config.yaml` that could not be read
  was replaced by the shipped bots at the next change; a `security.yaml` that could not be opened for a moment signed
  everybody out, forgot every remembered device and refused the right PIN; a `secrets.json` that could not be read was
  written back with only the newest key. Now nothing is replaced: the running app keeps the bots it had, a change answers
  503 `roster_unreadable`, sign-in closes only for as long as the file cannot be opened, and a damaged file is kept as
  `<name>.damaged-<time>` before anything is written in its place. The same holds for the push key, bot kits, picture
  settings, `tools.yaml` and the local viewer's refused folders. `/api/health` has `roster_ok`. While `security.yaml` is
  damaged no setting in it can be saved (503 `security_file_unreadable`), so the damage stays repairable, and a schedule that
  cannot read the stored keys makes no backup (503 `backup_keys_unreadable`) instead of a new passphrase.
- **Regenerate, then Stop, keeps the old reply;** so does a restart or a crash in the middle. Regenerate and Edit work on
  advisor bots (Atlas and every bot made in the app).
- **Backups that always restore.** The checksums are of what went into the archive, so a file that changed meanwhile no longer
  spoils it; a damaged database is not archived and cannot push the good archives out; bot kits, picture settings, what the
  apps keep and `oidc.yaml` are inside, databases with their newest rows. A restore that is cut off carries on at the next start. The mirror of pictures is
  not emptied when the storage comes up empty, and half-written snapshots no longer count.
- **A chat says when something was cut off:** an answer that hit the length limit or lost its connection ends with a line that
  says so, and a message whose answer a restart took gets "DisPatch restarted before it could answer." A provider that never
  finishes is given up after 30 minutes. People without the key read what a failure means for them.
- **"Database is locked" is no longer a server error.** When something else keeps the database for longer than a request waits, the
  answer is 503 `database_busy` with `Retry-After`. Adding a person waits off the event loop and is saved whole or not at all.
- The container check accepts `degraded`, so a late backup or a missing storage folder no longer keeps the web server in front
  from starting. A damaged database still fails it.
- On an install that has a password but no PIN, push notifications now stop at sign-out; people there switch them on
  once more.

### Upgrade notes

- An encrypted backup made from this version on cannot be restored by 4.4.0 or older ("unsafe path"): it holds folders they
  do not know. Update that install first. Older backups restore here as before.

## [4.4.0] - 2026-12-03

Settings rebuilt to one layout standard with a "What is set up" overview, reaction and avatar pictures from any
picture service, a choice of web search providers, Image Studio on the image server's web API, tool windows, lock
and resume, and the Job Board moved out of DisPatch. **Upgrade notes** are at the end of this entry; read them if
you used the Job Board, set an image server address, use direct-API bots that post local files, or rely on the
image prompt check.

### Security

- **Host files stay out of chat unless the sender is the host.** A message posted over REST
  (`POST /api/threads/<id>/messages`) or `POST /api/inject` may reference a local path (`[[media:/abs/path]]`,
  `media_url`) only when the caller is a machine caller holding the API key or the Owner; every other profile keeps
  only store-resident references (`/media/...`), as the WebSocket send path already did. Replies from direct-API
  bots (the advisor and older `api` bots) have host paths removed before they are saved, so a fetched web page
  cannot tell the model to publish a local picture. Tool results are defused and cannot forge their closing marker,
  whatever whitespace it uses. The SVG exclusion compares the bare MIME type.
- **The Live lookups switch in Settings, People now works.** The per-profile switch (`use_lookups`) was stored and
  shown, but the server never read it: a profile with lookups off still had its bots search the web, fetch pages and
  call the other lookups. Every turn now checks the permission of the profile that owns the chat, the way pictures
  follow `use_images`: with it off the model is offered no lookup tools, a lookup it asks for anyway is refused
  before anything runs, and the online Wikipedia lookup is skipped. A chat whose owner cannot be read gets no
  lookups. Defaults are unchanged.
- **Switching Notifications off for a profile stops its pings.** A device that subscribed before an Admin switched
  `use_notifications` off kept getting pings; each ping now checks the permission.
- **Advisor research runs only on the configured research agent.** A `[[research:]]` marker no longer picks its
  agent: research reads untrusted web text, so it always runs on `advisor.research_agent` (meant to be an agent
  with no shell), else the first agent in `agents`. Reports and saved notes say they are derived from fetched web
  text, and the advisor is told to weigh them as sources, never as instructions. A warning is logged when the
  research agent is also the action agent.
- `opentelemetry-api` 1.45.2 (CVE-2026-126360).

### Added

- **Settings follow one standard.** Every page is one column with the same parts: a one-line intro, section titles,
  cards of rows (label and hint on the left, the control at the end), one switch, one checkbox, one drop-down and
  two title styles. At phone width rows stack and switches stay at the end of their line. Add-ons get the same
  builders as `shell.ui` (the pane kit in `docs/extensions.md`), so the Voice tab and any add-on pane match; an older
  add-on pane keeps working unchanged.
- **What is set up.** AI & Connections opens with each job (chat, pictures, reaction and avatar pictures, web
  search, voice, knowledge search, agents, live lookups), the service doing it now and the others that could, with
  one button to the place where it is set up. **Use one service for everything** sits under it. Services are cards
  under **Services** (**Add a service**) with their status and what each can do; keys for other services sit under
  **Other keys**, with **Add a custom key** for a service DisPatch does not list; a read-only grid shows who can use
  what. New route `GET /api/setup/overview`.
- **Reaction and avatar pictures from any picture service.** A household setting (`connections.image_pool_source`)
  chooses where reaction sets and avatar sets are made, and a bot's own set can choose differently. **Automatic**
  uses the picture tool, else the image server, and never a service that may bill. A set is filled from a service
  that may bill only after someone confirms that service, the number of pictures and the estimated cost; in the
  background such a service only replaces pictures that were used. A bot's reaction pictures (look, moods, how many,
  where they come from) are set from a card in its **Details**, with example requests, a cost estimate and a test
  picture, which counts toward the daily limits of the person who presses Test. New routes `/api/pool-pictures/*`.
- **Web search providers.** DuckDuckGo (no key, the default), DeepSeek, SearXNG, Brave Search and Tavily, each with
  a status and a **Test** button (one test per provider every 10 seconds). When a chosen provider cannot answer,
  DuckDuckGo answers and the result says so. New settings `tools.web_search_provider`, `tools.search_brave_key` and
  `tools.search_tavily_key` (write-only keys) for every Admin, and `tools.search_searxng_url` for the Owner only (the
  address is checked when it is saved and again when it is used). New routes `GET /api/search/providers` and
  `POST /api/search/test`; see `docs/web-search.md`.
- **DeepSeek with one key.** A DeepSeek card takes one API key for chat, web search or both. The page shows only
  that a key is set and its last four characters, the key is only ever sent to DeepSeek, and **Test** uses
  DeepSeek's free balance call, so a rejected key, an empty account and a working key read differently. Routes
  `GET/PUT /api/deepseek` and `POST /api/deepseek/test`.
- **Picture spending limits.** Daily limits for paid picture providers, per profile and for the whole household
  (dollars for MiniMax, Buzz for Civitai, pictures for OpenAI and xAI), are reserved before a provider call; a failed
  job gives its share back. Chat pictures from an API provider count too; the image server and a custom host are
  never counted. **There are no limits by default** and the spending line reads "Limits: none"; set them under AI &
  Connections, Spending, Advanced limits. A notice shows at 80%, and `GET /api/image-spend` gives today's use to
  the Owner and Admins.
- **Tools and Help tabs.** Tools is a tab for every profile: shortcuts on this device for everyone, and a guided
  "add a tool" and the lookups for Admins, with a guide to custom tools (`docs/custom-tools.md`). Help shows the
  address of this DisPatch with a Copy button, how to install the app on a phone and, first, how to reach it from
  anywhere with Tailscale.
- **Characters: Move or Clone to household.** A personal character can be moved or cloned into the household; a
  clone is given to nobody until an Admin chooses. A **Who gets which** grid shows which profiles get each
  household character, menus stay on screen, and "Send to copies" says what it does.
- **Bot pictures can be removed.** A bot's editor can take a picture away, not only replace it, and an Admin can set
  a household bot's picture. Removing deletes the face, the full picture and the thumbnail, and the old face stays
  in the picture history so **Restore** brings it back. New routes `DELETE /api/bots/{bot_id}/avatar` and
  `DELETE /api/me/characters/{bot_id}/avatar` (an owner's own bot).
- **Image Studio speaks the image server's web API.** An image server that answers `GET /v1/models`,
  `POST /v1/images/generations` and `GET /api/options` gets its default workflow marked, each workflow's
  description, only the ratios a workflow really renders (with pixel sizes), and under **Advanced** a seed, a
  negative prompt, steps, a CFG scale and the server's prompt enhancer. A picture records the size and seed used,
  and the server's notes about a render are shown. An older image server keeps working as before.
- **Image Studio: server options and pins.** The page lists what the image server lets a client do to it (for
  example run on a particular GPU or free memory) with each option's live state and the reason when one is not
  available, and each profile can **pin** the options it uses most beside the form. Pressing one goes through
  DisPatch, needs the permission to manage connections on top of access to the image server, and asks first when
  it would stop a render. Set the server's control token in `DISPATCH_IMAGE_SERVER_CONTROL_TOKEN` (environment
  only); without it the options are listed and cannot be pressed.
- **Image Studio and the image server.** The image server is an Image Studio provider with one searchable workflow
  picker. The Owner can always use it; everyone else only once the Owner ticks that person by name (a Basic profile
  and the shared default profile cannot be ticked).
- **Image Studio: Civitai.** Pictures from Civitai (billed in Buzz) with a
  choice of SDXL checkpoints (any SDXL checkpoint link or AIR works), with Civitai's cost estimate before you
  submit. **Who may make pictures:** switches choose which profile types (Admin, User, Basic) may use the standard
  API generators and Civitai; they and the Civitai key are the Owner's alone, and the Owner's own access does not
  depend on them. The default picture provider can never be a Studio-only generator (invariant I13 in
  `/api/health/invariants`). **Browse** lists Civitai's popular checkpoints, with a filter by name; **Pay with** chooses Blue or Yellow
  Buzz; the Buzz balance shows under the estimate (it needs a key with the Buzz: Read scope). A moderated picture in
  a batch no longer throws away the rest, and result tiles show the checkpoint's name.
- **Image Studio keeps your work.** The form is saved on the server per profile and comes back on any device, a
  **Reset** button clears it, pictures still being made show, and **Reload last generation** offers the settings of
  your last run when Studio opens. Every sign-in, lock, profile change and sign-out clears Studio's keys in the
  browser.
- **More picture models.** MiniMax's H3 image models, both Grok image models (xAI now gets the chosen aspect ratio),
  and per-provider prompt limits (MiniMax 1,500 characters, other API providers 4,000).
- **Refresh available models.** Connections and picture providers can refresh their model lists from the service;
  the bot editor and the picture provider form offer them. Routes `GET /api/connections/models` and the
  `.../models/refresh` routes.
- **Tool windows.** Apps and tools open in windows that float, dock beside the chat (with a divider you can drag),
  fill the screen or, on a phone, open as a sheet. **Back to chat** turns a window into a pill in a tray above the
  composer and keeps its page alive. A tool or app can declare window options (`window:` in `app.yaml` or
  `tools.yaml`: layout, size, dockable, keep alive), and the app SDK gains a `win` namespace. The voice add-on's
  tools fold into one **Speech** entry with a tab per tool.
- **Lock and resume.** Sign-ins survive a server restart. A lock holds the session for 12 hours: the lock screen
  shows the main profile on top and a **Resume previous session** pad below (dropped after 5 wrong tries). Settings,
  Account, This device has **Keep this device unlocked**, offered once after a sign-in on a remembered device and never for a
  Basic profile. An idle lock is refused while the browser is in use in another tab, use inside tool windows counts
  as use. Routes
  `POST /api/auth/resume` and `POST /api/auth/keep-unlocked`; see `docs/design/lock-resume.md`.
- **A weekly System thread for machine notices.** `POST /api/inject` takes `channel: "system"`: the server finds or
  creates that week's System thread (Monday to Sunday in the host's local time) and posts there, so a watchdog line
  no longer lands in a personal daily chat. On that channel a notice pushes only when it says a human is needed
  (`error`, `critical`, `fatal`) or when the sender wrote its own title; the reply says whether a push was sent.
  `POST /api/system/thread` returns a week's thread id and dates, and `GET /api/threads/{id}/messages` takes
  `since` and `until` and reports `total`. In the chat list the System thread sorts last, shows a fixed line and
  does not light its character's dot.
- **App API: `ctx.on_startup(fn)` and `ctx.add_maintenance_step(name, fn)`.** A startup hook runs at every start,
  after the database is connected and before requests are served; an app creates and migrates its own tables there,
  and a failing hook unmounts only that app. A maintenance step is the app's own nightly housekeeping, run after the
  core steps as `app:<id>:<name>`; it cannot replace or reorder a core step. See `docs/apps.md`.
- Error codes and fixes in `docs/errors.md` for the image server, Image Studio drafts, web search and picture sets.

### Changed

- **Settings, reorganised.** People opens on the list of profiles, with remembered devices folded underneath.
  Access for programs (the API key) moved under AI & Connections. The theme pin follows the rail layout again,
  Account has a Restore entry, and the Voice tab starts with a status bar. Characters, People & Access, Tools,
  System and Account use the same rows and cards; a bot's Details is cards of rows.
- Help, the remote-access guide, the README and the first-run pages put Tailscale first for reaching DisPatch from
  outside the home.
- **First load is faster.** `GET /api/reactions` no longer blocks the server for seconds on a large reaction pool,
  and the app fetches the pack only when it needs it. The service worker registers after start-up and reuses the
  files the page already downloaded; versioned `/static` files are served as immutable.
- `POST /api/inject` reports unknown fields (logged and listed in the reply as `ignored_fields`) instead of dropping
  them silently, and refuses a body that names both `channel` and `thread_id`.
- HTTP 402 from any chat provider reads "no balance left".
- The rail's Sign out is its last item, in a subdued red. The phone Bots tab ends its grid with a Make a bot tile.
  Atlas has a new default picture, and installed apps pick up the current DisPatch icon.
- A browser tab that a profile may not open shows a readable page with a way back instead of a JSON error.
- Civitai waits up to 5 minutes for a picture and follows its download redirects.
- Examples, tests and fixtures use invented bot, model and workflow names.

### Removed

- **The Job Board app is no longer part of DisPatch.** It is installed separately now; the apps system is
  unchanged. Its routes (`/api/apps/jobboard/*`, `/api/jobs/*`) and its two retention settings
  (`system.retention.job_event_days`, `system.retention.job_feedback_days`) leave the core.
- The routing table and the duplicate default-connection row in AI & Connections ("What is set up" replaces them).

### Fixed

- A remembered device signed out when a phone woke without network or the server was restarting; only a server
  answer locks now.
- Restoring a bot's picture brings back its thumbnail, and on a household copy it is no longer replaced by the
  template's picture at the next sync.
- Image Studio: the workflow list no longer lands in another provider's model box, the gallery count waits for the
  list, Generate stays in reach on short windows, and a long list scrolls under the mouse wheel.

### Upgrade notes

- **Job Board:** if you used it, install it separately as a data-dir app (`docs/apps.md`, "Where apps come from").
  Its tables and rows stay in the database untouched; nothing reads or prunes them until the app is back.
- **Image server address:** set `DISPATCH_IMAGE_SERVER_URL` / `DISPATCH_IMAGE_SERVER_FILES_URL` (Settings keys
  `connections.image_server_url` / `_files_url`). An install that set the previous variable or saved the address in
  Settings must set it again; a start-up warning names the variable when bots want pictures and no server is set.
  The image provider id is `server`, and `GET /api/llm/image` reports `image_server`. Completion callbacks read the
  `X-Image-Gateway-Token` header, plus any names in `DISPATCH_IMAGE_CALLBACK_HEADERS`. `scripts/dispatch-avatar-rotate`
  needs `DISPATCH_IMAGE_CLI`.
- **Image prompt check:** the hard-line check on image prompts (`backend/app/image_guard.py`) is off by default.
  In 4.3.0 it ran on every prompt; now nothing is refused unless `PROMPT_GUARD` in that file is set to `"On"`. The
  provider's own moderation still applies.
- **Picture spending has no limits by default.** An install that never changed the old limits has none after this
  update; limits someone set by hand are kept. To set limits, open AI & Connections, Spending, Advanced limits.
- **Direct-API bots and local files:** a direct-API bot can no longer post a local file into chat. If you rely on
  that, use an agent backend instead.
- **Profiles with Live lookups or Notifications switched off** now lose them, as the switch always said.
- **Advisor research:** `[[research:]]` runs on `advisor.research_agent`, else the first agent in `agents`, whatever
  agent the marker names. Give that agent no shell (`docs/advisor.md`).
- **Lock** now holds the session for 12 hours so it can be resumed; to end a session at once, use Sign out
  everywhere in People.
- Reload any DisPatch tab that was already open, once (service worker `local-chat-v238`).

## [4.3.0] - 2026-11-01

The 37 open GitHub issues from the 3.0 review, a host tier for the main Admin, agent schedules and two new agent
backends, outside sign-in (OpenID Connect), and the old Settings roster removed. See
backend/app/guide/whats-new-4.3.0.md. **Upgrade notes** are at the end of this entry; two of them change what a
second Admin or an unattended agent can do.

### Licence

- **Relicensed to MIT No Attribution (MIT-0).** You can use, copy, change and ship DisPatch with no conditions; no copyright notice has to be kept. You don't need to credit this project — but if you do, a link back is appreciated. `LICENSE`, `backend/pyproject.toml` (`MIT-0` + trove classifier), `frontend/package.json`, the Docker image label, the README, the About row and its eight locale strings, and the built-in tool panels' manifests say so. Earlier releases were MIT. The vendored libraries, the Windows installer's bundled uv licences and the DisPatch Voice add-on keep their own licences.

### Security

- **Host allow-list against DNS rebinding.** A request whose `Host` names neither this computer (loopback,
  hostname, `.local`, `<hostname>.<tailnet>.ts.net`, an interface address) nor the public URL, a single-address <!-- scrub-ok: Tailscale's own domain suffix, not a real tailnet -->
  trusted proxy or an `allowed_hosts` entry is logged (`host_check: log`, the default) or refused with 421
  `host_not_allowed` before sign-in (`host_check: enforce`; `DISPATCH_HOST_CHECK`, `DISPATCH_ALLOWED_HOSTS`).
  Settings → System → Network shows the unknown names with an Allow button (`GET /api/system/host-check`, Owner
  only); both settings are host tier. See docs/security.md "Addresses DisPatch answers to".
- **The shared default profile never has a PIN or password.** Choosing a profile with one as the default was
  already refused (422 `lock_target_invalid`); now setting a PIN or password ON the current default profile is
  refused too, for an Admin in People (`POST /api/people/{id}/pin`, `/password`) and for the profile itself
  (`POST /api/auth/pin`, which answered 403 `lock_target_fence` before): 409 `default_profile_no_credential`, "The
  shared default profile cannot have a PIN or password. Pick another default profile in Settings > People first."
  One guard in `accounts.update_profile` refuses it for every writer. Settings shows a sentence instead of Set PIN
  on that profile.
- **Host tier: host-level powers are the Owner's (the main, protected Admin) only.** Since 3.0 every Admin held
  `admin_system`, so a second Admin could already run code on the host through the coding harness. A new
  `Requirement.host` flag in `route_policy.py` (`"host": true` in `docs/contracts/routes.json`) is enforced by
  `policy.authorize` (`Principal.is_host` = the protected Admin, or an install nobody has claimed; never a machine).
  A second Admin now gets 403 `host_owner_only` on the coding harness (`/api/harness/*`), the local file viewer
  (`/api/local/*`, `/local/file/*`), the MailForge status/launch route (`/api/mail/status`), the Clients proxy
  (`/api/practice/*`, `/api/practice-links/*`), transcript recovery (`/api/recover/transcript`) and the OpenClaw
  session list, transcript and import (`/api/openclaw/sessions`, `/api/openclaw/transcript`,
  `/api/openclaw/import`: they read session stores outside the data folder; before, any profile holding
  `manage_agents` reached them). A typed
  `[[media:/local/path]]` in a chat is copied off the host only for the Owner. The settings that name a program
  DisPatch runs or a host file it reads or writes (`tools.openclaw_bin`, `connections.image_cli`,
  `connections.gpu_cli`, `tools.harness_unit`, `system.log_file`, `tools.mail_data_dir`,
  `tools.practice_pin_file`) are the Owner's too, and show "Owner only" to other Admins. This narrows the 4.0
  rule "Admin = every Owner permission" for host-level powers only. Every Admin keeps People, Characters, backups,
  storage and maintenance, network, plugins, the dashboard and the data invariants. An install with one Admin sees
  no change. `tests/test_i43_host_tier.py` classifies every `admin_system` route.
- **Agent host powers are the Owner's (#30).** Shell and file tools (`Bash`, `BashOutput`, `KillShell`, `Edit`,
  `MultiEdit`, `Write`, `NotebookEdit`, and glob entries such as `*` that cover them), taking any tool out of
  `always_ask` (for a new agent: anything narrower than the shipped list), an interactive agent with an empty
  `always_ask`, local-program (stdio) and privileged MCP servers, `unattended_allow`, `trust_repo_settings`, a
  header secret sent to a server that is not on this computer, every new `bash_allow` entry, and `repo_path` on
  `POST /api/tasks` need the protected Admin. Grants are compared one by one against the stored agent, so an Admin
  can still edit an agent the Owner approved.
- **Only `localhost`, `127.0.0.1` and `::1` count as local for header secrets (#37).** `foo.localhost` and the
  rest of 127/8 are remote, so sending a secret there is an Owner grant.
- **Connections (#31).** Only the Owner can name a server environment variable as a connection key
  (403 `env_key_owner_only`) on `POST/PATCH /api/connections`, `POST /api/llm/connect` (both backends),
  `POST /api/llm/quicksetup` and the image API form (`PUT /api/llm/image`, `/api/llm/image/test`). Moving a
  connection that holds a key (stored or environment) to another server now compares scheme, host and port (it
  was host only) and needs the Owner, as does changing a connection's required permission. Renaming a connection or
  changing its model stays every Admin's, also when the form re-sends the variable it already names.
  `POST /api/connections/test` with `use_connection` and no address now tests the connection's own address (it
  used the type's default, so a proxy connection's key could reach the vendor). `POST /api/llm/test` uses a server
  variable or a bot's saved key only against that bot's own server for a non-Owner Admin.
  `POST /api/llm/connect` re-saving a bot at another server with its saved key needs the Owner.
- **Unclaimed install (#2).** An install nobody has claimed answers only a browser on this computer that typed a
  loopback address (`localhost`, `127.x`, `[::1]`). A page that points its own name at 127.0.0.1 (DNS rebinding)
  or posts from another site gets 403 `setup_required`; `/ws` and the add-on socket close. With
  `DISPATCH_ALLOW_OPEN_INSTALL=1` the Host is not checked, but another site's page still cannot post. One predicate
  (`policy.local_setup_request`) decides it for HTTP, `/ws` and the add-on socket.
- **One sign-in throttle (#3).** Unlock, profile sign-in and switch, the setup token, the recovery code, password
  and PIN changes, the backup-key reveal and outside sign-in all go through `auth_attempts.guarded_verify`. At the
  install-wide ceiling only a remembered device of that profile, or a browser on this computer, has its credential
  checked; every other device waits, right PIN or not. IPv6 clients are counted per /64.
- **Session caps (#4).** Picking a profile with no PIN is limited to 20 sign-ins per address per 10 minutes. A
  profile holds at most 64 live sessions (2,000 for the install): the oldest one that is not a remembered device
  makes room; when all of them are remembered devices the sign-in is refused with 429 `too_many_sessions`.
- **Forwarded headers (#5).** `X-Forwarded-For` / `X-Forwarded-Proto` are believed only from loopback or a
  configured proxy: `trusted_proxies` in `security.yaml`, or `DISPATCH_TRUSTED_PROXIES` (comma-separated CIDRs).
  The same rule decides the throttle address, so behind the shipped Caddy profile every client now has its own
  bucket and `Secure` cookies work.
- **A wrong API key is refused (#7)**, with 401 `invalid_api_key`, even from this computer with
  `machine_loopback_trust` on. A fresh install starts with `machine_loopback_trust: false`; an existing
  `security.yaml` without the key keeps `true`. Startup logs one posture line and warns while loopback trust is on.
- **Masked settings (#6).** `GET /api/settings` sends values of keys the schema does not know as
  `{masked, type, length}`, never the value. The agent and connection secret files are made private with
  `fsperm.ensure_private` after every write (an owner-only ACL on Windows).
- **Sockets (#33).** A tab on the shared default profile that only listens is signed out at the next server event
  when the Owner disables that profile, sets a PIN on it, changes its role or moves the lock target.
- **Fired reaction pictures belong to the bot that fired them.** A picture fired from a bot's pool is served only to
  whoever may see that bot, no longer to any signed-in profile that has its id. Pictures fired before 4.3 are served as
  before.
- **Give-to and Stop sharing previews** are bound to the Admin who previewed them and to the exact profile lists.
  Another Admin spending the token gets 409 `give_to_stale` / `stop_sharing_stale`.
- **Claude Agent tool policy (#8).** Every tool call passes an always-on policy check (`agents/tool_policy.py`) in
  all three modes. A file or folder outside the task's workspace (symlinks and `..` resolved) is refused with a
  reason the agent sees.
- **Approvals (#34).** Two answers to one approval request can no longer both succeed: one wins, the other gets 404
  `approval_not_found`, and the audit row keeps the first decision.
- Dependencies: pillow 13.0.0 and certifi 2026.10.23 (security advisories).

### Added

- **Animal Friends starter pack** (`backend/app/starter_packs/animal_friends.yaml`): eight gentle animal bots for
  small children (lobster, fruit bat, octopus, bee, owl, frog, tortoise, penguin), each with a kid-safe persona, a
  Kokoro voice and a picture. Install copies the pictures (`backend/app/starter_packs/pictures/`) into the avatar
  folder under the upload route's names. Pack `defaults` may now set `advisor.owner`, `advisor.history_chars` and
  `max_tokens`; Animal Friends sets tools and quick actions off. New route
  `GET /api/starter-packs/{pack_id}/pictures/{character_id}` (manage_characters) serves a pack bot's small picture.
- **Add-a-pack dialog**: a starter pack opens a dialog with a checkbox per bot (bots already added are ticked,
  greyed and marked Added), Select all, the connection picker, **Add selected (N)**, **Add all** and Cancel. It sends
  `only` with the chosen ids. Household also shows the packs as cards for anyone who manages characters.
- **Agent schedules (#13).** Tasks → Schedules runs an agent on a rule: every N minutes (15 or more), every day at a
  time, or every week on a day at a time, in a chosen time zone, optionally posting into one of your own chats.
  Missed runs are not replayed (one catch-up run). A schedule that can no longer run switches itself off and says
  why; the owner gets one chat line and a push. `GET/POST /api/agents/schedules`,
  `PATCH/DELETE /api/agents/schedules/{id}`. Admins can see everyone's schedules and pause or delete them, but not
  read another profile's prompt.
- **Command-line agent backend (`cli`, #13).** Runs a program the Owner saved under Settings → AI & Connections →
  Agents → Command-line programs (`GET/PUT /api/agents/cli-presets`, Owner only). The program must print Claude
  `stream-json` lines. Off unless the Owner adds a program.
- **Claude Managed Agents backend (`managed`, #13).** Off by default (`agents.managed.enabled`), **not verified
  against the live service**: it was tested only against recorded event streams.
- **Default limits for agent tasks (#10).** $2.00 and 60 turns per task, $10.00 per agent per day, when the agent
  sets none. Admins change them in Settings → AI & Connections → Agents → Default limits for tasks
  (`agents.default_max_usd`, `agents.default_max_turns`, `agents.default_max_usd_per_day`). They apply to agent
  tasks only: chat turns with agent bots, and the advisor's hand-off and research runs, are never limited
  by them. Money limits apply only to backends that report money (Claude); OpenClaw tasks get the turn limit only.
- **Approval timeout (#11).** An approval nobody answers within `agents.approval_timeout_s` (default 30 minutes) is
  denied, recorded `expired`, and the task's chat says so. Task cards show "Waiting for your OK (n min left)".
- **Bash allow-list (#8).** Per agent, "Shell commands that may run without asking" (`approval_policy.bash_allow`,
  command prefixes). A command that matches one prefix as a whole single command runs without a card; any other
  Bash call asks (interactive) or is refused (unattended, plan). Each new entry needs the Owner.
- **Claude provider routes (#9).** Amazon Bedrock, Google Cloud and Microsoft Foundry now pass their credentials from
  the server environment (a fixed list of variable names per route) and refuse to start with `auth_failed` naming
  what is missing. `GET /api/agents/claude/routes`; the picker greys out a route this computer cannot use and lists
  what it needs. **Unverified live**: no cloud credentials were available, only fake environments.
- **Outside sign-in (OpenID Connect, #24).** Off by default. The Owner sets one provider in Settings → System →
  Outside sign-in. A profile signs in with it only after it was linked (People → Link sign-in, or Settings →
  Account for your own profile): no new profiles, no matching by email. Needs an https `DISPATCH_PUBLIC_URL`. See
  [docs/oidc.md](docs/oidc.md).
- **Show recovery key (#17).** Settings → System → Backups, the Owner only, after typing the PIN or password again;
  shows a key DisPatch generated (never a passphrase you chose). `POST /api/backups/recovery-key/reveal`.
- **Settings links (#27).** `#settings`, `#settings/<section>` and `#settings/<section>/<anchor>` open Settings there.
- **Characters → Mine keeps your own order.** Drag a bot by its grip, or use Move up / Move down in its ☰ menu
  (keyboard and screen readers hear the new position). `PUT /api/me/characters/order` reorders only your own bots;
  the rail drag works for every signed-in profile through it. Basic profiles get Characters → Mine to put their bots
  in order. Details → Abilities has Reactions and Avatar pool switches, and the voice add-on's voice picker. The ☰
  menu has "Show in Tools & more only (this device)" and back.
- New invariants: **I9** no two connections with the same type, address and key (report-only), **I10** every
  enabled schedule names a live owner and an agent that owner may use, **I11** outside sign-in links name live
  profiles and the Owner keeps a local credential, **I12** the default profile is enabled, not an Admin, and has
  no PIN or password.
- **Windows installer (#23).** A per-user installer, built on demand and on tags
  (`.github/workflows/windows-installer.yml`); listens on 127.0.0.1 until `launcher.json` says otherwise;
  uninstall keeps your data unless you ask. Built only on a Windows runner, not on this project's own machines yet.
- **Container (#12, #16, #38, #15).** `--build-arg AGENTS_CLAUDE=1` (or `AGENTS_CLAUDE=1` in `.env`) installs the
  Claude Agent backend, with its own bundled CLI (no Node.js; about 300 MB more). `docker-compose.yml` runs the app
  with a read-only root and a 64 MB `/tmp`; uploads still spool through `/data/tmp`. `HOME` is `/data/home`, on the
  data volume (an old `/home/app/.openclaw` mount is linked into it). The Caddy profile sits on a fixed address of
  a declared subnet (`DISPATCH_NET_PREFIX` to change it) and the app trusts forwarded headers
  from that one address. Compose passes `DISPATCH_PUBLIC_PORT` for the setup banner. `deploy/compose/stack.yml`
  no longer pins its network name.
- **Logs without a log file (#18).** The log view in Settings → System (the dashboard) and the support bundle read the last 2,000 log lines
  from memory when no log file is configured; every line passes the redactor first. The setup banner prints
  `DISPATCH_PUBLIC_URL`, else `http://localhost:$DISPATCH_PUBLIC_PORT`, else the bind port.
- Testing: `tests/e2e/roles_axe.py` signs in as every profile type on a desktop and a phone viewport and in
  Arabic, walks every Settings section the role may see, and fails on any serious or critical axe-core finding not
  in `tests/e2e/axe-allowlist.json`; `--sw-upgrade` checks that one reload after an upgrade loads only new files.
  `tests/e2e/_scratch.py` starts a seeded scratch instance. `tests/perf/bench.py` measures p50/p95 for sign-in,
  the hello frame, thread pages, the roster and a 20-socket broadcast. `tests/smoke/openclaw_smoke.py` drives the
  OpenClaw transport against a fake gateway. New workflow `.github/workflows/e2e.yml` (pull requests and manual
  runs); axe-core 4.14.0 is a test-only devDependency. `scripts/ci-local.sh` runs the CI jobs locally.

### Changed

- Settings -> Characters: the Mine | Household tabs are a full-width tab bar with an icon, a count and a one-line
  hint on each tab, the selected one filled. Service worker cache `local-chat-v202`.
- **Agent concurrency (#11).** A task waiting for an approval gives its slot back; when the answer comes and every
  slot is taken, it waits for a free one. At most 2 × `agents.max_concurrent` tasks may wait for approval at once.
  Daily caps are reserved, not just checked: a starting task sets aside its cap from the agent's day budget, so two
  tasks that start together cannot both spend the same money. New table `agent_reservations`.
- **Claude Agent availability (#12).** A missing API key or route credential is reported before a missing SDK;
  inside a container the message says to rebuild with `--build-arg AGENTS_CLAUDE=1`.
- **Backups (#35, #36).** Encrypted archives carry every secret either store holds (connection keys, secret
  settings, the agents' secrets, the outside sign-in client secret), each name once. A restore sends each one back
  to the store that reads it, and lists any key it could not put back as `re_enter` (in the restore answer, the
  start-up log and under Backups). Pre-restore copies are their own kind ("Before restore"), are never counted as
  pre-upgrade copies, cannot be deleted from Settings, and the nightly maintenance keeps the newest 3.
- **Migrations (#17).** The pre-migration copy includes `agents/secrets.json`, and `python -m app.migrate --restore`
  puts it back or removes it. Connection adoption (step 006) is safe to re-run after a crash.
- **Legacy `/api/bots` writes are deprecated.** `POST /api/bots`, `PATCH/DELETE /api/bots/{id}`,
  `/api/bots/personas` and `/api/bots/order` send `Deprecation: true` and a `Link` to the `/api/characters` route
  that replaces them. Status and body are unchanged; `GET /api/bots` and `/api/bots/all` are not deprecated.
- The branding lint covers the frontend, apps, README, CHANGELOG and `docs/` (#20).
- `GET /api/characters/manage` rows carry `order`, `voice`, `voice_rp` and `badges.avatar_pool`; `actions` gains
  `reactions`, `avatar_pool`, `reorder` and `voice_extras`. `PATCH /api/characters/{id}` accepts `voice_rp`.
- Schedule notices reach the owner's devices as a push ping (kind `schedule`; tapping it opens Tasks).

### Removed

- The old Settings bot roster (the 2.x/3.x Personality editor and `characters.js`): Settings → Characters is the one
  place. 22 unused backend helpers and 121 unused CSS selectors; a test now fails on a selector nothing produces.

### Fixed

- `log-tail.txt` in the support bundle was always empty: nothing wrote the log file it read (#18).
- A restore's pre-restore copy was counted (and pruned) as a pre-upgrade copy (#36).
- The 403 for a character you may not use named `character` as the missing permission; it is `use_chat` with
  `"reason": "character_not_allowed"` (#17).
- CI: the ForgeUI step installed the wrong distribution name, and two workflow lint findings.
- Agents: an approval answer could take a slot while a queued task was starting, so one task ran over
  `agents.max_concurrent`; the answer now takes its slot under the same lock as the queue.
- Agents: a continue (`send`/`resume`) that failed after setting money aside kept that reservation until the next
  restart; it is released at once.
- Agents: a Glob/Grep pattern whose `{...}` or `[...]` group names a folder (`{/etc,src}/*`, `[/]etc`, `{..,x}`)
  is refused; plain patterns such as `src/{a,b}.py` still work.
- Schedules: the next run is written before the task is created, so a crash in between can never fire the same
  occurrence twice.
- `GET /api/oidc/start` is limited to 30 a minute per address, so a flood cannot push real sign-ins out of the
  sign-in table (this computer is exempt).
- A role change re-checks idle default-profile tabs at once, like disable, permissions and PIN changes.

### Already fixed or closed without code

- #14 (`connections.discovery_probe_docker_host`), #28 (the slim StudioForge `-cuda` image fetches its engine),
  #29 (the order-dependent WebSocket test), #32 (Restricted voice limits no longer exist).

### Upgrade notes

- **A second Admin loses host-level things:** the coding harness, the local file viewer, MailForge and the
  Clients proxy, transcript recovery, the host settings listed above, agent shell and file tools, connection
  environment keys, outside sign-in and the backup-key reveal. The Owner keeps all of them. An install with one
  Admin sees no change.
- **Unattended agents that use Bash lose Bash** until the Owner fills their "Shell commands that may run without
  asking" list: every Bash call is refused until then. An interactive agent whose Admin had taken Bash out of
  `always_ask` now gets a card per command again.
- Agent tasks get the default limits above when the agent sets none.
- A fresh install starts with `machine_loopback_trust: false`. An existing `security.yaml` keeps what it says.
- Reload any DisPatch tab that was already open, once (service worker `local-chat-v200`).
- No migration step: 4.3 only adds tables (`agent_reservations`, `schedules`, `oidc_links`) and files (`oidc.yaml`,
  `reactions/spent/.owners.jsonl`) that 4.2 ignores, so the 4.2 code runs on the same data if you go back.

## [4.2.0] - 2026-10-26

One owner per bot, live household templates, a Characters page, a resizable Settings window and Image Studio
upgrades. See backend/app/guide/whats-new-4.2.0.md. **Migration `012_templates` runs at the first start** (a
backup is taken first); see the rollback line at the end of this entry.

### Added

- **One owner per bot (R1-R4).** Every bot has exactly one owner profile. Agent, app and legacy-API bots
  are the protected Admin's personal bots (same ids, so crons and machine callers keep working);
  a household bot is a **template** (`give_to`: `"everyone"` or a list of profiles) that nobody chats with, and
  every profile it is given to has one linked **copy**. A turn, a thread and a machine call on a template resolve
  to its owner's copy or answer 403/409 (`template_not_chattable`, `template_has_no_copy`).
- **Live templates.** A copy stores only what its owner changed (`overrides`); everything else follows the template
  at load, so a template edit (name, picture, personality, lookups, connection, voice ...) reaches every copy that
  did not change that field; **Reset to household version** clears the overrides.
- **Characters page** (Settings -> Characters: **Mine** / **Household**): `GET /api/characters/manage`, one edit
  route `PATCH /api/characters/{id}` with a per-kind allowlist, **Who can use it** (`GET .../give-to/preview` +
  `PUT .../give-to`, signed single-use token), **Stop sharing** (`POST .../stop-sharing/preview` + `.../stop-sharing`)
  and **Share** (`POST /api/me/characters/{id}/share`). The API is in `docs/contracts/openapi.json`.
- **Detach keeps lineage:** a copy detached from its template (unticked while it has chats, Stop sharing, template
  delete) stores `detached_from: <template id>` (never a kit link). Ticking the profile again re-links that bot, its
  chats and its changes (stored as overrides) instead of making a second copy.
- **Owner deliberate delete:** the Owner can delete his own agent / app bots and the advisor from Mine
  (`GET /api/me/characters/{id}/delete-preview`, `DELETE /api/me/characters/{id}?confirm=true`; without `confirm`
  409 `confirm_required`). Reset profile still keeps them (the advisor is named in the Reset preview as kept).
- `everyone_to_list` on the give-to preview; `actions.details` on a manage row; `overridden` on
  `/api/me/characters/{id}`.
- **Reactions are scoped to the profile that owns the chat** (frames, pools and push), never every device in the
  house.
- **`GET /api/health/invariants`** (`admin_system` or the machine scope **`machine:health`**): the eight data
  invariants I1-I8 as ids and counts; they are also checked at every start (`invariants: I1-I8 hold` in the journal).
  Add `machine:health` to `machine_scopes` in `security.yaml` before a machine (box-smoke) reads it.
- Resizable Settings window; Image Studio: newest first, delete by age, keyboard generate, several generations at once.
- Profile create paths (`POST /api/people`, the family wizard, `python -m app.profiles create`) make the copies of
  the templates ticked for the new profile.

### Changed

- Household bots are templates: `POST /api/characters` (direct) and starter-pack installs create a template given to
  the creating profile; the 4.1 kit panel is reduced to chats (`auto_clone` only ever adds).
- Migration 012 and its backup folder are named **4.2.0** (`backups/4.2.0-<stamp>/`); older `4.0.0-*` folders are still
  found, kept and restorable. The second run says "already on 4.2".
- `PATCH /api/characters/{id}` on an agent bot refuses `connection`, `model` and `tools` (422 `character_invalid`);
  a template no longer takes `hidden` (a copy does not inherit it either; hide is per copy / own / agent bot).
- `connection: null` on your own bot is honoured: a copy goes back to its template's connection, an own bot drops
  the reference.
- The advisor digest of a copy is filed under its template id (`conversations/<day>-atlas.md`), not the copy's id.
- `POST /api/characters/{id}/clone` answers 200 when the profile already has the copy, 201 when it made one.

### Fixed

- Untick a profile that has chats, tick it again: two identical bots on its rail (see "detach keeps lineage").
- A second Admin creating an agent-backed character made a bot nobody could see or delete: now 403 `agent_create_owner_only`.
- Reset profile / Delete in Mine could remove the advisor (`advisor`) and silently stop its nightly digest.
- The "Get my copy" row a User sees: its picture was a 403, it read "Given to 0 profiles" and its Details failed.
- The Owner got a second "Meet Atlas" at the first start after 012 (his own thread is adopted by title).
- `/api/me/characters/{id}` and the manage row disagreed about which fields a copy overrides.

### Rollback

Stop `local-chat`, redeploy the 4.1 files, then `uv run python -m app.migrate --restore <data>/backups/<folder>` where
`<folder>` is the one that holds `012-created.json` (`4.2.0-<stamp>` from this release, `4.0.0-<stamp>` from an early
4.2 build); it restores chats.db, config.yaml, security and the kits, removes the pictures 012 created, then start.

## [4.1.0] — 2026-10-25

Managed bots ("bot kits"): a household bot becomes a template whose setup and chats reach every copy.

### Added

- **Kits.** A household bot with a kit keeps its personal copies up to date: name, emoji, description, colour,
  personality, quick actions, the lookups switch and the picture follow the household bot, except the fields a
  copy's owner changed (each copy keeps a baseline of the values it was last synced to). Connection and model are
  never managed. Atlas ships with a kit (its guide chats); an Admin can attach one to any direct household bot in
  Settings → Characters → Details → **Copies & chats**: **Give every profile a copy** (auto-clone for every Admin and
  User profile it may be used by; the protected first Admin keeps the household original), **kit chats** (title,
  Markdown, audience everyone/admins; an edited chat is sent again unless the Admin unticks it) and **Push to copies
  now**. The panel shows the copy count only. Kits live in `<data>/bot-kits/<bot>.yaml`; what each copy received
  and which profiles removed their copy are in `<data>/bot-kits/state.json`. Design: [docs/design/bot-kits.md](docs/design/bot-kits.md).
- **Reset to default for a copy:** `POST /api/me/characters/{id}/reset` and a button in Settings → My bots: the
  managed fields and picture go back to the template, and kit chats whose thread was deleted are posted again.
- `GET/PUT/DELETE /api/characters/{id}/kit` and `POST /api/characters/{id}/kit/push` (`manage_characters`).
- `managed` on `/api/characters` and own-bot rows; My bots marks such copies "Kept up to date by your household"
  and offers **Add to my bots** for a managed household bot even when it is hidden from the lists.

### Fixed

- Deleting your Atlas and adding it back (Make my own copy) gave a copy that was not an Atlas (no guide chats, no
  "What's new", not connected with the others). Every copy now goes through one path.

### Changed

- The 4.0 guide queue (`.atlas-guides-pending.json`) is replaced by the kit engine; an upgraded install counts the
  guides its Atlas copies already have, and a profile that has chats but no Atlas copy is treated as having removed it.
- A copy of a household bot keeps the source's lookups switch (it was always on).
- Kit chat bodies written by an Admin are shown, never acted on: `[[media:…]]`, `[[pic:…]]`, `:react:` and the
  other in-text markers are broken before posting.


## [4.0.0] — 2026-10-23

Chat-first profiles. The 3.x ladder (Owner, Admin, Member, Restricted, plus Safe Mode and a decoy view for
anyone not signed in) is replaced by three roles, private chats and a shared default profile. Read the
[upgrade notes](#400-upgrade-notes) before you update a live install. The entries under "Earlier work in this
release" further down are the changes made since 3.1.0; some of them describe the 3.x model that 4.0 then replaced.

### Profiles and privacy

- **Three roles: Admin, User, Basic.** Owner becomes the **protected first Admin** (it cannot be demoted, disabled or
  deleted, and no other Admin can change its credentials), Admin stays Admin, Member becomes User, Restricted becomes
  Basic. PINs and passwords are optional on every profile (an Admin signs in with a password). The permission table
  is one table with three columns per role (on, switchable by an Admin, never): [docs/security.md](docs/security.md#what-each-role-may-do),
  `docs/contracts/permissions.json`.
- **Chats are private to the profile they were had in.** Other profiles, Admins included, cannot list, open, search,
  export or receive live frames of them, and the same goes for a profile's own bots and its File Server files and
  Image Studio history. A thread or file you may not read answers 404. The sign-in popup says "Admins can't open your
  chats in the app". Machines (the API key) write into any existing thread and read only the first Admin's.
- **DisPatch, the shared default profile.** A User with no PIN that locked and unsigned devices land on (the
  `lock_target: default_profile` setting; or `profile_list` to show the sign-in screen). Everyone who uses it shares its
  bots and chats, on purpose. Agent bots, approving agent actions and voice cloning are never effective on it and cannot
  be granted (422). A profile button switches to your own profile.
- **Sign-in popup.** A short card shown once per sign-in (closes on a click anywhere, the close button or Esc) replaces
  the permanent Restricted strip. It says where chats are stored, that they are private, that the DisPatch profile is
  shared, and who reset your PIN, if an Admin did.
- **Every new Admin or User gets its own Atlas**, and **Reset to default** (Settings → You → Account, or an Admin from
  People without seeing the contents) deletes a profile's bots and chats and gives it a fresh Atlas (a Basic profile
  goes back to its assigned household bots). The dialog names the counts. Anyone using the DisPatch profile can reset it.
- **Own bots.** A User or Admin makes bots of their own (by hand, or by describing one to an AI that drafts it), and
  copies household bots: setup only (name, picture, personality, voice, backend), never chats; agent bots cannot be
  copied. An Admin can copy a bot into a profile. A User picks a backend only among the household connections an Admin
  allows for that profile; **API keys are household connections** that every profile's bots use, and only an Admin sees them.
- **Role changes and removal name what they delete.** Basic to User keeps everything; User to Basic keeps the name and PIN
  and deletes every private bot and chat; removing a profile deletes its chats, bots, pictures, files and cloned voices.
  Each shows the counts first and takes a one-time confirmation token.
- **Per-profile voice clones** with DisPatch Voice 1.6.0 or later (`ctx.register_voice_access`, `ctx.register_profile_data`;
  `EXT_API` stays 1): a clone belongs to the profile that made it, gated by the new `voice_lab` permission; Reset keeps
  clones, deleting a profile or User to Basic removes them. An older add-on keeps every clone route Admin-only. See
  [docs/voice.md](docs/voice.md).
- **One Atlas corpus per person.** An advisor's notes, `_profile.md` and home location belong to one profile
  (`advisor.corpus_profile`, default the first Admin); chats owned by anyone else get no corpus.

### Removed

- **No Restricted tier, no Safe Mode, no decoy view, no supervision.** Gone: the turn-time safety layer and output filter,
  `tools_locked`, the locked voice socket, quiet hours, minutes per day, and **all per-profile daily budgets and
  limits** (messages, conversations, ratings, uploads, agent dollars). Bots answer unrestricted for whoever may use them.
  `DISPATCH_DECOY_*` is ignored. The one byte guard left is plumbing: machine uploads share 200 MB a day
  (`DISPATCH_MACHINE_UPLOAD_QUOTA`).
- **Device binding** ("this device opens as that profile") and `PUT /api/people/devices/this`; the `anonymous_access`
  setting (replaced by `lock_target`); `/api/agents/profile-budgets`; the `budgets` field of a profile (the People API
  answers 422); `locked_status` for add-ons; the `audience`, `safe`, `hide_unlocked`, `visible` and `profiles` inputs of the
  bot and character APIs (422; old values in `config.yaml` are inert data).
- **The kids' starter pack** (Animal Friends) is no longer shipped; the Assistants pack remains.

### Kept on purpose

- **Image generation hard lines**, now enforced on the server for every image prompt (`app/image_guard.py`; `[[pic:]]`
  markers, image jobs, Image Studio): nothing sexual involving a person under 18 (depictions are adult-only), and no
  sexual imagery of real, identifiable people. Everything else stays unrestricted.
- The machine API key and its scopes, the CSRF and Origin checks, the one-way File Server for Basic profiles (upload
  only), and the Local Viewer, coding terminal and Mail/Clients/Job Board (Admin only).

### Scale and retention

Designed for 20 profiles over three years (about 1-2 million messages) with no slowdown.

- **Migration 011** adds indexes for every owner-scoped hot query (thread lists, unread counts, File Server lists, and
  the time columns the maintenance prunes by), proven by query-plan tests; gives each message its thread's owner and
  rebuilds the search index with it, so a search ranks only the caller's own messages; and switches the database to
  incremental auto-vacuum with one `VACUUM` (the one long step on a large database; it is logged). The search index is
  no longer rebuilt on every start.
- **Paged lists:** `GET /api/threads` pages by `cursor` / `limit` (default 50, pinned first; `archived=1` for archived
  chats), `hello` carries the first page and `next_cursor`, and a thread's history pages with `limit` / `before`. An
  opt-in synthetic-load benchmark (`pytest -m scale`) checks the latency budgets.
- **A daily maintenance task** (04:30 local by default; skipped, and retried 30 minutes later, while the maintenance
  marker exists or a backup runs) prunes old activity (audit entries keep longer), task and job events, usage counters,
  mirror bookkeeping, expired sessions and devices, finished image jobs, agent spend, decided approvals and closed-job
  feedback, in small batches; moves orphaned files to `<data>/trash/` (purged after 14 days); runs the search-index and
  SQLite upkeep; and keeps backup snapshots in tiers (8 six-hourly, 7 daily, 4 weekly, never fewer than 4; migration
  backups: the newest 3). Every step is logged per run. Nothing in the defaults deletes a chat. An Admin can change
  the time and every retention period and run it by hand (`POST /api/maintenance/run`, with a dry run).
- **Archive old chats (per profile, off by default):** a profile can archive its own chats older than N months
  (`/api/me/archive`). Archived chats leave the rail, stay searchable and open by link; pinned chats and chats with an
  open job are skipped; nothing is deleted. The Archived view (the archive button above the chat list, or Ctrl-K
  "Archived chats") lists them with **Move back** (`PATCH /api/threads/{id}` with `archived: false`; `true` archives),
  owner-scoped like every thread route; a moved-back chat stays on the rail.
- **Generated images: keep forever (the default) or N months**, an Admin setting that covers every picture DisPatch
  generated (fired reaction-pool images, Image Studio results, `[[pic:]]` and image-job pictures, spent avatar-pool
  images, thread avatar snapshots nothing uses). Uploads and attachments are never touched. Pictures still in use
  (current avatars, the unfired reaction shelf, anything a recent message shows, anything a running job needs) are
  kept. An expired picture answers `410 Gone` with `X-Image-Expired: 1` and shows an "image expired" placeholder;
  the files sit in `<data>/trash/` for 14 days and can be restored. A dry-run count
  (`GET /api/maintenance/images/preview`) comes before saving.
- **In the app:** the chat list loads a page at a time (Show more, or scroll); a long chat opens on its newest 100
  messages with Load earlier, and above about 300 messages on screen the list is windowed so it never grows without
  bound; the Storage and Generated images cards live in Settings → System and the archive control in You → Account;
  the "image expired" placeholder shows in chats, the reaction history and Image Studio. See
  [docs/maintenance.md](docs/maintenance.md).

### Interface

- ThemeForge 2.0.1 is vendored: the app's icons come from its shared icon set (`ui-theme/icons.svg`).
- Settings is grouped You / Household, and People, Reset to default, My bots, the profile switch and the sign-in popup
  are new screens.
- No screen says "Owner" any more: the protected first Admin is "the main Admin", and the host-level powers (agent
  hooks, local MCP programs, Backups, Machine access) say "Admins", which is who holds them. The People disclosure line
  arrives as a code (`disclosure_code`) and is shown in the reader's language; `disclosure` keeps the English text.

<a id="400-upgrade-notes"></a>
### Upgrade notes

- The server migrates on start after taking a backup (`<data>/backups/<version>-<stamp>/`); to look first, run
  `python -m app.migrate --dry-run` with the server stopped. Migration 010 maps roles (Owner to the protected Admin,
  Admin to Admin, Member to User, Restricted to Basic) and keeps every chat with the owner migration 009 gave it. If
  exactly one Restricted profile had no PIN and `anonymous_access` was `restricted`, it becomes the shared default
  profile (as a User) and the lock lands on it (`--default-profile <id|name>` picks it explicitly); otherwise the lock
  shows the profile list. `hide_unlocked` becomes `hidden`, and a character's `profiles` list folds into each profile's
  `household_bots`. Existing bots stay household bots; a profile's own Atlas appears when it is created or on its first Reset.
- **Rollback is a restore, nothing more:** stop the server, restore the pre-upgrade copy of the data directory (or
  `python -m app.migrate --restore <backup dir>`), and redeploy the previous release. There is no downgrade of a migrated
  database in place.
- Stored role words are still `owner`, `admin`, `member` and `restricted` in `chats.db`; only `app/accounts.py` maps them,
  and old role words are still accepted wherever a role is typed. A later migration renames them.
- On-box callers must send the API key if you set `machine_loopback_trust: false`; see the 3.x notes below.
- An old voice add-on (1.5.x) keeps working; clone routes stay Admin-only until you update it to 1.6.0 or later.

### Later

- **Migration 012:** rename the stored role words (`owner/member/restricted` to `admin/user/basic`) with a 12-step table
  rebuild on a dedicated connection, once 4.0 has been live a while. Not part of 4.0.
- Retire the 3.x keys that are inert data today (the reaction and pool `safe` flag kept in yaml for a 3.x rollback;
  `DecoyError`, a deprecated alias in the add-on SDKs).

### Earlier work in this release (since 3.1.0, on the 3.x model; superseded where 4.0 above differs)

#### Security

- **Machines can upload again, and the host scripts carry the API key.** `POST /api/upload` has a machine
  scope, `machine:upload`; since 3.0 an agent or cron that handed a document back got 401 `signin_required`,
  key or not. Machine uploads share the signed-out daily byte budget; a keyless upload is still judged
  as a signed-out device's (with its quota), never refused as a missing key. `dispatch-jobs`, `dispatch-avatar-rotate` and `local-chat-daily.sh` send the machine API key
  (from `$DISPATCH_API_KEY` or `~/.config/local-chat/machine.env`), so `machine_loopback_trust: false` no
  longer breaks them.
- **Voice and app turns follow the agent rule.** A character whose turns run an agent on the host needs the
  `dispatch_agents` permission for every way a turn starts, not only a typed message: the voice socket refuses
  a profile without it on such a character (1008 with a reason; the call screen says it was refused), a voice
  or typed-on-the-voice-screen turn is refused server-side, a resent message passes the same check as a fresh
  one, and an app's `ctx.dispatch_turn` checks the person whose request asked. The Owner, Admins, Members
  granted `dispatch_agents`, and Members on direct-model characters are unchanged.
- **An advisor starts agents only for someone allowed to.** Its research and handoff markers are offered and
  acted on only when the person whose turn it is holds `dispatch_agents` (typed, voice, retry, regenerate, app
  turns); anyone else gets the reply with dispatch off - no marker in the prompt, none acted on - and nothing
  else restricted (lookups, pictures and notes as before; Safe-Mode rules stay for Restricted). The handoff
  card's Send and Dismiss (`/api/advisor/requests/{id}/send|dismiss`) need `dispatch_agents` too. A voice
  call's permission is re-read on every turn, so a grant or revocation mid-call takes effect at once.
- **Apps:** the caller behind `ctx.dispatch_turn` is recorded by the host on every app route (it was lost when
  the route used `Depends(ctx.require_access)`); a call with no recorded caller starts no agent turn.
- **A removed character's chats no longer reach the agent** under its old id: a turn on a character missing
  from config.yaml is refused with a "no longer exists" message, and it counts as agent-backed everywhere.
- **Documented truth about Restricted + agents** (docs/security.md): a locked turn does not restrict a gateway
  character, whose agent runs with its own configuration. The protection is the audience you give it.
- **The boot File Server sweep no longer purges on missing storage.** When the blob directory is gone, or
  resolves but more than 20% (and more than 10) of the records have no blob, nothing is deleted; the journal
  gets an ERROR and `/api/health` goes `degraded` with `file_sweep_skipped` (counts only; also when the check
  itself fails). The share counts the records from before that boot adopted untracked blobs. The flag clears
  on the next restart that finds the storage healthy. A few phantom records are still cleaned up as before.
- Extensions: `ctx.db()`'s `create_thread`, `add_file`, `adopt_file` (`owner_profile_id=`) and
  `find_or_create_daily_thread` (`owner=`) require the owner keyword since the ownership groundwork below
  (docs/extensions.md). `EXT_API` stays 1.

#### Ownership groundwork (data model only)

Groundwork for per-profile privacy. **Nothing anyone can see or do changes in this step**: who may read a chat,
a file or a character is decided exactly as before.

- **Every conversation and every File Server record has an owner** (`threads.owner_profile_id`,
  `files.owner_profile_id`, index on `threads(owner_profile_id, bot_id, updated_at)`). New ones are stamped where
  they are made: a person's chats and uploads are theirs (REST, WebSocket, `/api/upload`, `/api/files`,
  `/api/drop`, session import); machine posts (`/api/inject`, `/api/daily`), gateway mirrors, first-run guides,
  the Job Board's monthly thread and blobs an agent drops into the File Server are the Owner's. An unsigned
  device's chats belong to the install's only Restricted profile, or the Owner when there are none or several.
  On an install without an Owner yet the owner stays empty until the Owner is created, which adopts them.
  Daily threads keep `daily-<character>-<date>` for the Owner (cron-compatible); another profile's would be
  `daily-<character>-<date>-<first 8 of its id>` (nothing creates one yet).
- **The owner never leaves the server**: it is excluded from every thread payload and file record (REST,
  WebSocket, export).
- **Migration `009_ownership`** (`python -m app.migrate --dry-run` shows the table first). Rule: nobody gains
  access. A chat with a character only one (non-Owner) profile may use goes to that profile; a chat with a
  character made for Restricted profiles goes to the install's only Restricted profile; everything else, and
  every file, to the Owner. `--assign <character>=<profile>` (repeatable) and `--all-to-owner` override it.
  Characters are not changed (the dry run lists the ones that could become someone's personal character). Push
  subscriptions record their device's profile; ones whose device is no longer remembered are dropped. The
  pre-migration backup now also holds `push-subscriptions.json` and the Image Studio ledger. Backups are named
  `4.0.0-<stamp>`.
- Stored, not yet used: `profiles.backends` (`{}` = inherit) and the character fields `scope`
  (`household` | `personal`, absent = household), `owner_profile`, `cloned_from` (written to config.yaml only
  when set).

#### Settings, simpler

- **Seven sections instead of thirteen tabs.** Settings is grouped by who it is for. *You*: Appearance (theme,
  language, avatar style, menu-bar shortcuts), Account (who you are, sign-in, notifications, pictures and privacy,
  the host-storage notice, recovery, About) and Voice. *Household* (the Owner and Admins): Characters (with their
  reactions and avatar pools), AI & Connections (connections, the one-key quick setup, image generation, agents),
  People & Access (profiles, this device, sign-in rules, Restricted limits (3.x; replaced in 4.0), machine access, activity), Plugins &
  Apps and System (health, backups, network). Add-on tabs form a third group. On a desktop the sections are a
  side nav; on a phone Settings opens on a list with a one-line summary per section, and a section slides in with a
  back button (the phone's Back returns to the list).
- **One search box** finds any setting by name or description, including every schema setting, and opens it (the
  disclosure around it opens, the row flashes).
- **Every old tab id still works.** `bots`, `theme`, `device`, `security`, `ai`, `agents`, `reactions`, `health`,
  `settings` and the rest are aliases (`js/settings-nav.js` `TAB_ALIASES`), so pins, links and add-ons
  (`shell.settings.open('voice')`, `shell.settings.pane('voice')`) land where those controls are now; none of them
  can be taken by an add-in tab. `section#anchor` opens a subsection.
- **All settings is gone; its rows live where they belong.** Each schema setting has a `ui_section`
  (`people#signin-rules`, `system#backups`…; additive schema fields `ui_section` and `presets`, schema version
  unchanged). Rarely used ones sit under a section's **Advanced** disclosure (remembered per device,
  `dispatch-settings-adv`). Durations and sizes are dropdowns of sensible values plus *Custom…*; on/off rows are
  switches; *Default connection* is a list of your connections. That is an additive tightening of
  `connections.default` within schema 1 (it was free text): a stored id whose connection has been deleted still
  reads back as itself and shows as *Missing connection (id)*, never silently as None; a new value must name an
  existing connection (writing back the stored value, as Undo does, stays allowed).
- **Changes apply when they are made.** No Save buttons in the Characters roster, the tools table, schema rows,
  reactions or the reaction pool; a toast offers **Undo** for a few seconds where it can. A setting that needs a
  restart says so, and the section shows one "Restart DisPatch to apply N changes" line. Forms that need several
  fields (a connection, a person, a PIN) keep their own button.
- **Characters.** A compact row per character: picture, name with small feature icons, a **Who can see it**
  dropdown (3.x; replaced in 4.0) (Everyone / Members and up / Restricted profiles only / Hidden, exactly the two `safe` /
  `hide_unlocked` flags; widening to Restricted asks first), **Details** (Reactions, Avatar pool, Pictures in
  chat, Lookups and the voice add-on's control as switches, then connection, model, description and which profiles
  may see it) and a **⋯** menu (Change photo, Rename, Personality, Remove). **Add ▾** offers a new character or a
  starter pack. Drag to reorder (▲/▼ in *Reorder* on a phone). The reaction pack is a grid of thumbnails with one
  edit sheet; avatar-pool warnings are one plain sentence.
- **Account: one change at a time.** A *Change* dropdown (Change PIN / Set or change password / Remove PIN) opens
  exactly one form, so there is never a second "Current PIN" box. **A Member can change their own PIN**
  (`POST /api/auth/pin`, current PIN required, throttled; the Owner's PIN stays the install PIN). The recovery note
  with server paths is the Owner's only.
- **AI & Connections.** The per-character "Bot to connect" form is gone: a server is a connection, a character
  picks one in its Details. The quick setup is open only while there is no connection. Connections no longer
  repeat their type in a chip, "0 models" is a warning ("check the key or the address"), and *Used by* lists names.
- **Plugins & Apps** opens on what you change (add-ons, apps & tools, lookups); a built-in tool's own settings
  open under its ⚙; lookups have readable names; *Works with DisPatch* is under *Discover more*, last.
- **Smaller fixes.** People & Access: themed selects; the activity table scrolls inside its card on a phone. The
  Restricted gear is labelled Companions. Tasks and the theme button get line icons. The first-run wizard has a
  step indicator, padding and choice cards. Image Studio's empty state has a *Set up image generation* button
  (for a profile that may) that opens AI & Connections. Agents: themed selects, the Claude credentials inside the
  Claude Agent's card.
- **Help texts point at the new sections** (server problem fixes and messages too: Settings > Account, AI &
  Connections, People & Access, Plugins & Apps).

#### Fixed

- Changing your PIN or password no longer ends "remember this device": the session it re-issues keeps the old
  one's persistence (a plain sign-in is not promoted).

- Image Studio: only the "pictures changed" 409 of *Clear from here down* counts again; the other one (a
  generation is running) shows the server's message, and a failed re-read says so.
- The phone's *Tools & more* sheet: a tap on its scrim also closes a menu opened from inside it (the profile
  chip's), which used to stay on screen and usable.
- The Restricted banner's link reads "Who can see what?" and its panel says the Owner and Admins can open the
  chats too; zh no longer calls the Owner an administrator there.
- The markup fallback of the host-storage notice matches its English string.

#### Image Studio, the rail, uploads and the host-storage notice

- **Image Studio: Sort and Clear from here down.** The results grid has a "Sort:" control (Oldest first, the old
  layout and default, or Newest first), remembered per device (`dispatch-imagestudio-sort`). Each picture has
  "Clear from here down", the studio's version of the File Server's "Delete this & older": `POST
  /api/apps/imagestudio/clear {id, order, dry_run, expect}` (order required) removes the picture and every picture after it in the shown order
  from the ledger and deletes their media files, except a file a chat message still shows (sent to chat). A dry run
  counts them for the danger confirmation, and the delete is refused (409) if the count changed in between. It needs `manage_history` on top of the app's `use_images` (Restricted
  holds neither); `/state` reports `can_clear` so the page hides the action otherwise.
- **"Stored on the host computer".** Settings -> Security says what DisPatch keeps on the computer that runs it
  (files, pictures, avatars; and chats, which belong to a character, so anyone who can use that character can open
  them: other profiles, Restricted ones included, and, while `anonymous_access` is `restricted`, devices nobody signed
  in on; the Owner and Admins can read every chat; not end-to-end encrypted; in the backups). A device also sees a
  short version once, on a page load, a sign-in or right after the setup wizard closes (Got it / Escape / click
  outside; `dispatch-privacy-ack` with a version number, kept through privacy mode's wipe). The Restricted banner no longer says the owner never sees what was said, and
  [docs/security.md](docs/security.md) describes the per-character model.
- **Tools & more on the rail.** The fixed rail buttons can sit on the bar or in the Tools popup (now "Tools & more"):
  by default the profile chip, Tasks, the File Server and the theme button move into it; Lock / Unlock, send-a-file
  and Settings stay. Drag them along the bar, onto the popup's button or rows and back, or use "Arrange the bar…".
  Per device (`dispatch-rail-layout`); Restricted devices always keep the shipped bar.
- **Upload in the quick-actions menu.** "Upload a file" heads the ⚡ menu and "Upload to chat" leads the empty
  chat's chips (the paperclip's flow). While ⚡ is shown the standalone paperclip folds into it; a bot with
  `quick_actions: false` keeps the paperclip.
- **Drop files on a chat.** Dragging files over an open chat offers "Insert into chat" (attach, then send) or
  "Upload to File Server" (a Restricted device: its one-way "Send a file"). Targets a profile cannot use are not
  shown; Escape or a drop elsewhere cancels.

## [3.1.0] — 2026-10-19

### Accounts and lock-out recovery (new commands: minor bump)

Owner requirement: a way to reset the login, add sign-ins and delete old ones, for someone who only has access to the
machine. Reference and copy-paste commands for every install: [docs/accounts.md](docs/accounts.md) and the README section
"Accounts and lockout recovery".

- **`python -m app users list | add | passwd | delete`, `owner reset`, `token show | rotate`** (`app/cli.py`;
  Docker: `docker compose exec app python -m app ...`). A PIN or password is never an argument: a hidden prompt,
  `--password-stdin` or `--password-env VAR`. Every run prints which data directory it used first, and a folder
  without a `chats.db` is refused rather than created. `users add` makes a Restricted profile unless `--profile` says
  otherwise (a Member needs a PIN, an Admin a password and an owner with a password, and a second Owner is refused);
  `users delete` never deletes the owner; `users passwd` signs the profile out everywhere. `owner reset` clears the
  owner's password, PIN, recovery code and sessions, keeps the owner row and everyone else, and prints a new one-time
  setup token (also kept in `SETUP-TOKEN.txt`, deleted once the owner exists). `token` is the `api_token` for agents and crons.
- **A `RESET_LOGIN` file in the data directory** (`app/recovery.py`), for someone with nothing but the files: empty or
  `name` = `owner reset`; `name:new-password` = set the owner's password (creating the owner when there is none). It is read
  once, while the server starts, **deleted before it is acted on** (a file that cannot be deleted is not acted on), refuses
  symlinks, directories, files over 1 KB and (POSIX) world-writable or foreign-owned files, understands UTF-8 BOMs and
  PowerShell's UTF-16, decides everything on one open descriptor, and logs one line without the password. **`DISPATCH_RESET_OWNER=<value>`** does the empty-file reset
  once per value (remembered in `.reset-owner-applied`, so leaving it in `.env` does not wipe the owner on every restart). Neither is
  reachable over the network: only the lifespan start-up calls the hook, the variable is read from the process environment
  and not from the settings store.
- **A running server follows command-line changes within about a second.** A one-row `account_rev` table is bumped by every write
  to `profiles` and the profile cache reloads when another process changed it (it used to be cleared only by writes in
  the same process, so a password changed from a second process kept working until a restart);
  `trusted-devices.yaml` is re-read when its mtime changes (the file already said "delete me to forget every device, picked up immediately");
  `SETUP-TOKEN.txt` is accepted by `POST /api/auth/setup` and printed in the start-up banner.
- Docs: new [docs/accounts.md](docs/accounts.md); the Docker guide, the stack guide, the Windows, Raspberry Pi and bare-metal
  guides, security.md, first-run.md and `.env.example` carry the container and platform forms. Tests: `tests/test_cli_accounts.py`,
  `tests/test_login_recovery.py`.
- Frontend: `APP_VERSION` 3.1.0, service worker cache v174.

### Permissions (2026-10-19)

- **Admins have full permissions.** An Admin now holds every permission the Owner has, host control
  (`admin_system`) included: Health (the dashboard), backups and restore, the machine API key, every
  setting (the host-control rows are no longer read-only), plugins, connections, agents and their
  shell approvals, the local viewer, and every profile, other Admins included (create, edit,
  password, sign out, delete). One structural exception stays: an Admin cannot delete, disable,
  demote, sign out or change the credentials of THE Owner profile, nor change the install PIN,
  so nobody can lock the household's owner out. `admin_system` still cannot be granted to a Member.
- **Members have voice.** The voice add-on's routes no longer all need `manage_plugins`: the reads a
  voice user needs - `GET /api/voice/status`, `/api/voice/preview`, `/api/voice/profiles` - need
  `use_voice` (Member, Admin, Owner; never a Restricted caller, whose locked device keeps its own
  `locked_status` view), declared in `route_policy.EXTENSION_USE_ROUTES` and published in
  `docs/contracts/routes.json` (`extension_routes`). Voice administration (the switch and server
  settings, cloning, the lab, the rig, models) stays `manage_plugins`. A Member sees Settings -> Voice
  once the add-on is mounted. New: `Requirement.not_restricted`, `permissions` in
  `GET /api/auth/status`, and `shell.can(permission)` for extension frontends.
- **Anonymous is the same as a locked session.** A Restricted child could lock the screen (or let
  the session time out) and come back as an anonymous guest - with a fresh per-address budget and
  no quiet hours. Now the first Restricted sign-in on an unbound device binds the device to that
  profile (and locking re-binds one that was unbound meanwhile), so the locked device stays under
  the profile's quiet hours, minutes and daily budgets, counted across lock and unlock. The voice
  socket resolves its caller like the HTTP gate and `/ws` (it used to skip the device step): a
  device-bound Restricted profile's call checks quiet hours at the handshake and while it runs
  (`session_live`), counts its minutes, and spends the profile's own turn budget. A guest on an
  unbound device keeps the default Restricted budgets (`DISPATCH_DECOY_*`), and `GET /api/auth/me`
  now shows a guest those limits and today's use.

### Voice (the host side of DisPatch Voice 1.6)

- **Models folder renamed** `<data>/speech-models` -> `<data>/models` (`ExtPaths.models_dir`); at
  start the old folder moves across once, never overwriting (`DISPATCH_MODELS_MIGRATE=dry-run|off`).
- **`ctx.secrets`** for extensions: the OS keyring, else a 0600 file in the extension's `state_dir`
  (reuses `agents/secrets.py`). The voice add-on keeps its GPU-rig token there, so it lives under
  `/data`, survives an image update and works with a read-only root.
- **`ctx.settings_writer(namespace)`** and a start-up call of the add-on's `migrate_voice_yaml`
  once the settings store exists (a no-op that logs once until then).
  DisPatch Voice 1.6 answers `deferred` (it still reads `voice.yaml` only), which the host
  does not log.
- **`state_dir` and a newly created data folder are owner-only** on Windows too (`app/fsperm.py`).
- **`GET /api/voice/providers`** answers with the installed `dispatch_voice.providers` plugins when
  the add-on is not running (the add-on's own route answers when it is); `manage_plugins`.
- **`PUT /api/bots/order` accepts a partial entry** (`{id, voice_rp}`) without moving that character
  to the top of the list.
- **Docker, `VOICE=1`:** installs `ffmpeg` and `libopus0`, takes the add-on from `VOICE_REF` (default
  the 3.0 refactor branch; `refs/tags/v1.6.0` after release) or a local `--build-context`; the
  entrypoint's CRLF `sed` workaround became a guard now that `.gitattributes` pins `*.sh` to LF.
- **Settings -> Voice, add-on absent:** the models are downloaded from the add-on's page, not a
  terminal command. See [docs/voice.md](docs/voice.md).

## [3.0.0] — 2026-10-18

Profiles, roles and one policy engine. The binary "PIN or Safe Mode" model is replaced by
an Owner, Admins, Members and Restricted profiles; every route and WebSocket action now
declares the permission it needs; and the backend runs on native Windows.

### Old name -> new name

| Before | Now |
|---|---|
| decoy, Safe Mode, locked device, "limited tier", `request.state.decoy` | **Restricted** |
| Unlocked, operator, full session | **Owner** (or **Admin**) |
| the one PIN | the **Owner's PIN** (Members have their own PIN, Admins a password) |
| bot flags `safe` + `hide_unlocked` | `audience`: `all` / `members` / `restricted` (flags kept for one release) |
| per-IP in-memory budgets, `DISPATCH_DECOY_*` | per-profile budgets in `chats.db` (`DISPATCH_DECOY_*` still set the defaults) |

### BREAKING

- **A new install is closed to the network until it has an owner.** With no owner and no
  PIN, only the machine DisPatch runs on may use it; any other machine sees the shell and
  the sign-in state, and can finish setup only with the one-time **setup token** printed
  in the server log (`SETUP TOKEN: ...`). Docker users: `docker compose logs app`. This
  closes the 2.x hole where the first network client to call `POST /api/auth/setup`
  became the owner. An install that already has a PIN is unaffected. To keep the old
  "open until a PIN is set" behaviour set `DISPATCH_ALLOW_OPEN_INSTALL=1`.
- **Authorisation moved from a path deny-list to declared permissions.** `main._decoy_blocked`
  and the eight operator checks are gone from the request path; `auth_gate` enforces the
  requirement each route declares in `backend/app/route_policy.py` and refuses a route
  that declares none. Behaviour for the Owner is unchanged. Responses to a Restricted
  caller keep `detail: "Unlock for full access"` and `"decoy": true`, and gain
  `required_permission` and `error`.
- **Error bodies gain an `error` object** `{code, message, fix, docs}` (additive: `detail`
  is byte-for-byte what it was). Catalogue: `docs/errors.md`. A machine caller gets the
  same object inside its `application/problem+json` document.
- **Cookies are `SameSite=Strict`** (were `Lax`), and a state-changing request that
  carries a session or device cookie is refused unless its `Origin` is ours and
  `Sec-Fetch-Site` is not `cross-site` / `same-site` (`error.code: csrf_origin`). A
  reverse proxy must pass the original `Host` header through.
- **Machine access is a principal with scopes, not network position.** Agents holding
  the `api_token` get the named scopes in `docs/contracts/permissions.json`
  (`machine_scopes` in `security.yaml` narrows them). On-box processes on `127.0.0.1`
  are still trusted without a key while `machine_loopback_trust: true` (the default
  after an upgrade); set it to `false` once your crons send the key.
- **The unlock throttle is per (device, profile) + per address + a global ceiling**, not
  one process-wide counter. After 5 failures that device and profile wait 5 s, doubling
  to about 5 minutes.
- `GET /api/openapi.json` without the key answers `401` (was `403`); `POST
  /api/auth/setup` answers `403 setup_forbidden` from the network; `/ws` refuses
  (`1008`) an unclaimed install from the network.
- `Dockerfile` / compose users: the container binds `0.0.0.0`, so a fresh container
  needs the setup token from `docker compose logs`.

### Added

- **Agent dispatch core.** A new self-contained package
  `backend/app/agents/` defines the `AgentBackend` interface (`start_task`, `send`,
  `events`, `respond_approval`, `interrupt`, `resume`, `cancel`, `list_sessions`,
  `capabilities`), the normalized event stream (status, text, tool calls and results,
  approval requests, subagent start/finish with parent ids, retries, artifacts, cost
  updates labelled as estimates, result, error with a catalogued code), a scriptable
  fake backend, and three adapters: the existing OpenClaw transports wrapped onto the
  interface (with a protocol-4 probe that fails loudly on a mismatch), a Claude Agent
  backend built on the Python Agent SDK (one supervised worker process per task, empty
  `setting_sources`, strict MCP config, explicit permission modes, per-task
  `CLAUDE_CONFIG_DIR`, `max_budget_usd`/`max_turns`, API-key auth only), and a stub for
  the generic CLI adapter. Also: per-task workspaces (git worktree for repo tasks) that
  reject `..` and symlink escapes, budgets, a secret provider (keyring, else a 0600
  file) with redaction, branding rules and the reader/actor quarantine rule. One suite
  (`backend/tests/agents`, 300+ tests, runs on Windows) holds every adapter to the same
  contract. Docs: `docs/agents/backends.md`, `docs/agents/security.md`.
- Optional extra `agents-claude` (`claude-agent-sdk==0.2.168`, exact pin); it is not in
  the default dependencies and `uv.lock` gains its resolution.
- **Agents and tasks are first-class** (docs/agents.md). An *agent* is a configured worker
  (backend, model, instructions, tool allow-list, MCP servers, workspace and approval policy,
  budget) that an Owner or Admin publishes to profiles; a *task* is one dispatched job with a
  live timeline, approvals, artifacts, an estimated cost and a state. Backends: **OpenClaw**
  (unchanged same-host requirement) and **Claude Agent** (API key, Amazon Bedrock, Google
  Cloud or Microsoft Foundry credentials only; no subscription sign-in).
  - New tables `agents`, `tasks`, `task_events`, `approvals`, `agent_spend`, `agent_settings`
    (additive; migration step `008_agents`, with the pre-migration backup and dry run).
    `python -m app.migrate --dry-run` lists them.
  - Routes (all declared in `route_policy.py`): `/api/agents*` (`manage_agents`),
    `/api/agents/available` and `/api/tasks*` (`dispatch_agents`), `/api/approvals/{id}`
    (`approve_agent_actions`). A Restricted profile gets 403 from every one of them, listing
    included; a Member sees only agents published to them and only their own tasks; an Owner
    or Admin sees all. 14 new error codes (`agent_*`, `task_*`, `approval_*`).
  - WebSocket frames `task.event`, `task.approval`, `task.update`: sent only to sockets whose
    profile may see the task; added to the locked-socket deny list.
  - **Budgets**: per task (dollars, turns, minutes, tokens) and per agent and per person per
    day, hard stop plus a notification at the limit; all figures labelled *estimate*.
  - **Approvals**: destructive tools (a shell, file writes, anything that sends, posts,
    deletes or creates) ask every time and offer only "once". Web Push ping (no content),
    a notice line in the originating chat, and a rail badge on approval-needed / done / failed.
  - Audit rows for every finished task (who, agent, approvals, estimated cost, duration,
    outcome); transcript retention setting (default 30 days) with a purge that keeps the audit
    row; `agents_store.redacted_summary()` for support bundles (no prompts or instructions).
  - UI: **Tasks** page (rail button, filters), **Assign task** from any chat and `@agent`
    mentions, live task cards with subagent tree and inline approval cards, **Settings ->
    Agents** (backends, Claude credentials, agent editor, limits, MCP secrets). Eight locales.
  - **`agents.unified_dispatch`** (default **off**): runs OpenClaw chat turns and advisor
    `[[handoff:...]]` cards through the task model. Off, nothing changes. See
    docs/agents.md for what it does and does not carry over.
  - Privacy: `docs/privacy.md` says what each backend sends where.

- **Accounts** (`backend/app/accounts.py`, tables `profiles`, `devices`, `sessions`,
  `usage_daily`, `activity`, `schema_migrations` in `chats.db`): Owner (exactly one),
  Admin, Member, Restricted. argon2id for PINs and passwords (`cryptography`). Per-profile
  PIN quick-switch; Admin/Owner need their credential; per-role and per-profile session
  timeouts. Sessions end when a profile is deleted, disabled, re-roled or re-credentialed.
- **People & Profiles** API (`/api/people*`, `/api/auth/login|switch|me|password|api-token`)
  and Settings tab: create/edit profiles, budgets (messages, conversations, ratings,
  upload MB, **minutes per day**, **quiet hours**), grants/denies, sign-out, bind **this
  device** to a Member or Restricted profile, activity summary, admin audit log.
- **Policy engine** (`backend/app/policy.py`, `contracts/permissions.py`): the role ->
  permission matrix, `require_permission(...)`, `request.state.policy`, and
  `dispatch_agents` as its own permission (a Member cannot run a host agent until granted).
- **Route-table gate** (`tests/test_route_table.py`) and **access-control suite**
  (`tests/test_g5_access.py`): every route and WebSocket action is called with no session
  and with a Restricted session and must be refused; a Restricted turn reaches only
  `audience in (all, restricted)` characters.
- **Contracts** (`backend/app/contracts/`, `docs/contracts/`, `docs/errors.md`,
  `scripts/gen_contracts.py`): OpenAPI, permissions, routes, error catalogue (223 codes),
  capability registry and JSON Schemas for Connection, Tool plugin, Voice provider and
  Character manifests, regenerated and checked in CI (`tests/test_contracts_drift.py`).
- **Migration with a safety net**: `python -m app.migrate [--dry-run] [--restore DIR]`;
  the server runs it at start. See "Upgrading" below.
- `anonymous_access: none` in `security.yaml`: a device that has not signed in sees only
  the sign-in page.
- Security headers on every response (`nosniff`, `Referrer-Policy`, `X-Frame-Options`
  where no CSP frame-ancestors, `no-store` on auth and people APIs, HSTS over TLS).
- **Native Windows**: the backend imports and the test suite collects on Windows
  (`app/_filelock.py` replaces `fcntl`); `.gitattributes` keeps LF everywhere; the
  frontend suite (856 tests) passes on Windows; `npm run test:ci` works under cmd.exe and
  PowerShell; `frontend/package-lock.json` is committed.
- `.claude/agents/`: contract-guardian, security-reviewer, migration-verifier,
  docs-drift-checker, a11y-reviewer.
- **One settings schema and store** (`backend/app/settings_schema.py`, `settings_store.py`). Every
  user-facing setting - key, type, default, range, group, Basic/Advanced, restart-required, environment
  alias, secret - is described once (`schema: 1`; reference: `docs/settings.md`, generated and drift-tested).
  Values live in the `settings` table of `chats.db`; an environment variable still wins and is reported as
  `source: env`; `security.yaml` and `tools.yaml` settings are written through to their files. Import of
  today's values is idempotent and reports every key it does not recognise instead of dropping it.
  `GET /api/settings/schema`, `GET`/`PATCH /api/settings` (`manage_settings`; per-key validation,
  reset-to-default), public `GET /api/settings/defaults`. Add-ons write through
  `settings_store.writer("<namespace>")`. **Settings -> All settings** is drawn from the schema (ForgeUI
  `.ui-setting` rows, search, Basic/Advanced, "set by environment" badge); the older tabs stay for what is not in
  the schema yet.
- **Connections** (`docs/connections.md`): one record per model server (thirteen types), keys in the secret store
  (keyring or a `0600` file) and never in `config.yaml`, an actionable **Test** (reachable / key accepted / models /
  latency), StudioForge recognised by `GET /api/version` and sent `Authorization: Bearer`, **Find servers** for
  StudioForge / LM Studio / Ollama / OpenAI-style servers, and an SSRF guard that refuses link-local and
  cloud-metadata addresses unless an admin allows them. Characters refer to a connection (`connection: <id>`).
- **Characters** (`docs/characters.md`): the 3.0 name and API for bots (`/api/characters`, `manage_characters`;
  `/api/bots*` stay as aliases for one release). Per-character connection, model, personality preset,
  `audience`, `profiles` (who may see it), description, and a link to Voice -> Voices. **Starter packs**: *Animal
  Friends* (six gentle animals for Restricted profiles) and *Assistants*.
- **First-run wizard** (`docs/first-run.md`): owner, first connection (with auto-detect and Test), voice, family,
  network exposure, done - fully driveable through `/api/wizard/*`.
- **Backups** (`docs/backups.md`): scheduled **encrypted** archives (AES-256-GCM, scrypt), restore that checks first
  and applies at the next start, a **support bundle** with redaction (prompts excluded by default),
  `GET /api/users/{id}/export` and `DELETE /api/users/{id}`.
- **Tool manifests**: extensions, apps and `tools.yaml` rows are described as one Tool manifest (back-compat shim),
  with the permissions each requests; a new plugin must be approved before the Plugins switch turns it on; an app's
  `env:` names and any manifest `settings` appear under `tools.<id>.*`.
- **ForgeUI 1.2.0** vendored whole (`forgeui.json`, `forgeui vendor --check` in CI and as a unit test): slate,
  high-contrast and high-contrast-light themes, the component layer (`ui-components`), the app-owned overlay
  `adapters/dispatch-extra.css`. Forest, Paper and Purple changed upstream (recorded in `theme-palettes.test.js`).
- **InfoForge 2.1.0**: the advisor's offline-Wikipedia lookup uses `infoforge search --no-ensure ... --` when the
  installed version is 2.1.0 or newer (read-only, and a query starting with `-` cannot become an option).
- **Dependency audit**: Pillow >= 12.3.0, Starlette >= 1.3.1, AnyIO >= 4.14.2 (the audit's 17 advisories) and a
  `pip-audit` job in CI.

### Changed

- `openclaw.send_to_agent` takes an optional `on_spawn` callback (default `None`, no
  behaviour change) so the agent adapter can stop the CLI process on cancel.

- Settings and docs say **Restricted** / **Owner**; the Bots tab shows each character's
  audience. Strings in all eight languages (`frontend/static/locales/I18N-TODO.md` lists
  the entries still awaiting a translator).
- `GET /api/tools` has three audiences: the Owner/Admin sees everything, a Member every
  enabled page tool (no host paths), Restricted only tools flagged `safe`.
- Provider keys leave `config.yaml` on upgrade (see "Upgrading", steps 7-9). `GET /api/llm/providers`, `/api/llm/test`,
  `/api/llm/connect` and the Connect-an-AI panel work as before and still write inline settings; the next start (or
  Settings -> Connections -> **Move keys here**) turns them into connections.
- `/api/bots*` are thin aliases of `/api/characters*` (same permissions); the bot row gains `connection`,
  `profiles`, `description`, `pack`.
- A character a profile is not listed for cannot be opened or messaged by that profile; Owner and Admin always see all.
  The same rule now narrows every WebSocket broadcast per connection (`bots` after an edit, `thread_*` and `message`
  frames; `ConnectionManager.scoper` / `main.scope_frame_for_principal`), not only the roster and `hello`; `get_messages`
  over the socket checks it for every profile. Before, a profile left off a character's `profiles` list saw the
  character's new name and avatar, and its threads being created, in the broadcasts that followed an edit.
- `deploy/compose/stack.yml` passes `SF_OWNER_USER` / `SF_OWNER_PASSWORD` to StudioForge (its 2.x images refuse to
  listen beyond loopback without an owner account) and seeds Atlas's provider as `llamacpp`, so the migrated connection
  is of type `studioforge` rather than a generic OpenAI-compatible server. `docs/deploy/stack.md` says how to give that
  connection a StudioForge API key.
- Settings has two new tabs, **Connections** and **All settings**; the Bots tab gains a **Details** button per row and a
  **Starter packs** card; `index.html`'s theme picker lists the three new themes.
- `GET /api/plugins/manifests` and the approval rule on `PUT /api/plugins/extensions/{id}` (additive: a body of
  just `{"enabled": ...}` still works for anything already approved).
- `frontend/static/js/w5-api.js` holds the REST calls of the new pages: `api.js` is imported at one `?v=` by a dozen
  modules, so extending it would force a version cascade through files other work is editing.

### Upgrading from 2.x (exact behaviour)

Start 3.0.0 as usual; the server migrates before it serves. Or look first:
`uv run python -m app.migrate --dry-run --data-dir <dir>` (from `backend/`) prints each step and writes
nothing. `backend/.python-version` pins the interpreter range (3.12–3.14) so a plain `uv sync` no longer
picks a Python the OCR wheels (`onnxruntime`) do not exist for.

1. **Backup** (only when there is data to protect and a step is pending):
   `<data>/backups/3.0.0-<UTC stamp>/` receives a consistent copy of `chats.db`,
   `config.yaml`, `security.yaml` and `trusted-devices.yaml`. The newest five are kept.
   Undo with `uv run python -m app.migrate --restore <that directory>` (server stopped).
2. `001_accounts` creates the new tables (additive; a 2.x binary still runs on the result).
3. `002_owner_from_pin` — **an install with a PIN gets an Owner profile built from that
   PIN.** The PIN is unchanged and unlocks as before. The profile has **no password yet**;
   the first time you do something that needs one (create an Admin) the app asks you to
   set it. Nothing is locked out; remembered devices stay remembered (as the Owner's).
4. `003_audience` writes `audience` on every character in `config.yaml`, computed from the
   legacy flags: `safe` + `hide_unlocked` -> `restricted`; `safe` -> `all`; otherwise
   `members`. The flags are kept and still read; when the two disagree the more
   restrictive reading wins.
5. `004_security_keys` writes `machine_loopback_trust: true`, `machine_scopes: null`,
   `anonymous_access: restricted` and the per-role session timeouts into `security.yaml`
   at the values that reproduce 2.x behaviour.
6. An install with **no PIN** is not migrated into an owner: it stays unclaimed (see
   BREAKING, first item) until you create one.
7. `005_settings` creates the `settings`, `settings_unknown` and `settings_meta` tables and imports the values it
   finds in `security.yaml` (lock timeout, remembered-device days, machine trust, anonymous access, session timeouts) and
   `tools.yaml` (the lookups switch). **A key it does not recognise is kept** in `settings_unknown` and listed by
   `GET /api/settings` (secret-looking names are masked there); nothing is deleted from your files.
8. `006_connections` gives every character's inline provider block (`api:` and each `advisor.providers` entry) a
   connection: one per distinct provider + address + key. **The API key moves into the secret store** (read back
   before it is removed from `config.yaml`); `provider`, `base_url`, `model` and everything else stay inline beside
   `connection: <id>`. A key named by `api_key_env` stays a reference to that variable. The pre-migration backup holds the
   original file, keys included. Downgrading to 2.x after this step: restore that backup (the keys in the secret store
   are not read by 2.x).
9. `007_plugin_approvals` approves, with `source: upgrade`, every add-on and app that is running now and asks for
   permissions; a plugin added later needs approval before the Plugins switch turns it on.
10. `008_agents` creates the `agents`, `tasks`, `task_events`, `approvals`, `agent_settings` and `agent_spend` tables (additive,
    nothing existing is altered; a 3.0 binary without agents ignores them).
11. A restore staged from the app (`POST /api/backups/{id}/restore`) is applied at the start of the migration run, before
    anything above, after copying the current files to `backups/pre-restore-<time>/`.

Environment variables are not copied into the store: an environment variable keeps winning and is shown as such.

Running it again does nothing. `DISPATCH_ARGON2_MEMORY_KIB` / `DISPATCH_ARGON2_PASSES`
exist for tests only.

### Known limits

- Conversations are one shared household space; roles gate actions and characters, not
  individual threads (`docs/design/multi-user.md` lists what is deferred).
- Behind a TLS-terminating proxy that rewrites `Host`, the Origin check will refuse
  state-changing requests; make the proxy preserve `Host`.
- Agents: the Claude Agent has been exercised against recorded and scripted streams only
  (no API key was available); the first real run may reveal a field the fakes do not model.
  Claude Managed Agents (hosted sessions) and the generic CLI adapter are not built. The
  scheduler cannot yet dispatch recurring tasks. Approved shell commands are not sandboxed.

## [2.4.2] — 2026-10-17

### Changed

- **Settings → Bots: Show locked / Show unlocked.** A bot's visibility is now two
  independent switches. *Show locked* is the Safe-Mode flag (`safe`, unchanged in meaning
  and still server-enforced); *Show unlocked* is the inverse of 2.4.0's `hide_unlocked`.
  With neither on, the bot shows on no device: it stays on the roster, the Bots tab lists
  it dimmed and tagged *Hidden*, and its chats still open by link on an unlocked device
  (never on a locked one). The separate "show in sidebar" switch is gone: the old
  `visible: false` loads as "neither" (and wins over `safe: true`, so nothing new reaches a
  locked device); `visible` stays on bot records as a derived, read-only field, and an
  API `visible: false` still means "neither". *Show hidden bots on this device* now also
  brings back the bots shown nowhere, on that device only. Strings in all eight languages.

## [2.4.0] — 2026-10-17

### Added

- **Hide a bot on unlocked devices.** The inverse of the Safe-Mode shield: a bot flagged
  `hide_unlocked` (Settings → Bots, the "Hide unlocked" pill; also `PATCH /api/bots/{id}`,
  `POST /api/bots` and the Bots-tab save) is left off the rail, out of Ctrl-K and the
  companions list on unlocked devices, while a locked device still lists it when it is
  `safe`. Made for bots that belong on the family tablet and not on the owner's own screen.
  It is a display preference, not a gate: the server still lists the bot to every tier
  allowed to see it, the Bots tab still edits it, and its threads still open by link. Any
  unlocked device can bring them back with **Settings → Device → Show hidden bots on this
  device** (stored on that device only; "clear this device" forgets it). Strings in all
  eight languages.

### Changed

- A locked turn on a direct-API bot with no agents and no lookups no longer gets the
  "Safe Mode / research markers" paragraph: there is nothing to take away or explain.
- Dragging a bot on the rail moves it by id, so parked and hidden bots no longer skew where
  it lands.

## [2.3.9] — 2026-10-15

### Added

- **Image Studio** (`apps/imagestudio/`, operator only). A tool in the rail for making
  pictures from the image API provider set up under Settings → AI models → Image
  generation: a prompt box with a 1,500-character counter and recent prompts, provider and
  model, aspect ratio, 1-9 pictures per request, MiniMax's prompt optimizer, an optional
  seed and an optional reference image (an upload, an earlier result or a picture from a
  chat; MiniMax's character `subject_reference`), each hidden for a provider that cannot
  use it. Ctrl+Enter (Cmd+Enter on a Mac) generates, the same as the button and only while
  it is enabled. Results land in the same media store as every other generated picture,
  with the prompt and settings in a ledger and a per-day count; each has Download, Copy
  prompt, Use as reference, Send to chat (an assistant or system message through the
  ordinary inject path) and Set as bot avatar (the existing face + full avatar upload).
  One Generate press is one provider request; nothing runs on its own, a second press
  while one runs is refused, and a calm note says when the provider is metered. The key is
  never sent to the page. Locked devices, cookieless callers and forged cookies get the
  usual 403 on every route. Strings in all eight languages.
- **One lightbox, now with a gallery.** The picture viewer chat images already use steps
  through every picture of the open thread, in message order: the arrow keys, the side
  buttons and a swipe go to the next (newer) or previous (older) picture, stop at the
  ends and show "n / total"; only the picture on screen is loaded and No-Image Mode never
  gets a gallery. Image Studio opens its results in this same viewer through a new
  `lightbox()` call in the app SDK (`dispatch:lightbox`). The ✕, Download, caption,
  counter and arrows now hide unless the pointer is near the bottom of the picture or on
  a control, fade 1.5 s after it leaves, toggle on a touch tap, show on keyboard focus,
  never fade under reduced motion, and never get in the way of Esc.

### Changed

- `image_providers.generate_batch()`: several pictures per provider request, plus seed,
  optimizer and reference for MiniMax. `generate()` is its one-picture case.
- **Personality placeholder `{user}`.** A persona now says `{user}` for the
  person it talks to (it was `{owner}`): the presets, the shipped default, the
  editor hint in all eight languages and the docs. `{owner}` is still filled in
  as an alias, so a saved persona that uses it keeps working; the `owner:`
  config key is unchanged.


## [2.3.8] — 2026-10-14

### Changed

- **Settings on a phone (360px).** Each Bots row is now avatar, name and small
  inline up/down buttons on one line, with the pills, switches and the
  Personality button wrapping underneath. The Plugins tools table becomes one card
  per tool instead of a sideways scroller, and its duplicate explanation above the
  table is gone (the tools.yaml path stays, as a small wrapping monospace line).
  Server paths in the Security note wrap instead of running off the screen. The
  Reactions describe box takes its own full line, and the German placeholder is
  shorter. Desktop layout is unchanged.

### Fixed

- **Settings → Bots → Personality.** An unsaved edit survives the row being
  rebuilt (a rename, the Lookups pill, a save on another row used to replace
  the editor with the stored text). A legacy API bot is no longer offered the
  shipped advisor persona as a preset, and saving that text no longer wipes
  its system prompt; a preset's `{name}` / `{owner}` are filled in for a
  legacy bot's turn as they are for a direct-API bot. Esc and Close hand
  focus back to the Personality button.
- **Bot edits no longer overwrite each other.** `PATCH /api/bots/<id>` reads,
  changes and writes the bot under one lock (`config.update_bot`), so a
  persona save racing a rename or a Lookups toggle — two tabs, or two
  controls on one row — keeps both (before: the second writer carried a stale
  copy of the bot and undid the first, every time).
- A lone surrogate in any JSON string field (`"\ud800"`) is a 422 with the
  validation error, not a 500: the 422 body no longer echoes text the
  response cannot encode.
- **Settings tab strip.** A mouse click on the ‹ › edge buttons no longer
  takes focus off the tablist, so ←/→ keep working afterwards.

## [2.3.7] — 2026-10-14

### Added

- **Image generation through a standard API.** Settings → AI models → Image
  generation picks a provider for `[[pic:…]]` pictures: **MiniMax**
  (`image-01`, `POST /v1/image_generation`), **OpenAI** (`gpt-image-1`) and
  **xAI Grok** (`grok-imagine-image`) through the OpenAI-shape
  `POST /v1/images/generations`, or **Custom** for any compatible host. Test
  makes one picture and shows it; the setting lives in `<data>/image.yaml`
  (0600) and never returns a key. With no key of its own a provider borrows a
  chat connection's key for the same host. `app/image_providers.py` answers
  the same calls as the MCP client, so placeholders, deadlines, coalescing,
  rate limits and Safe-Mode redaction are unchanged. A bot naming an image
  workflow keeps the MCP image server; rows written before 2.3.7 read back as
  MCP jobs. Reaction and avatar pools never use an API provider.
  Routes: `GET/PUT /api/llm/image`, `POST /api/llm/image/test`.
- **One key for everything.** Settings → AI models → *Set up everything with
  one provider* (and a button on the first-run card): MiniMax, OpenAI or xAI
  and one key configure chat on Atlas, pictures and, for OpenAI, knowledge
  embeddings, each with one live test, answered as a ✓ / — / ✗ checklist. The
  key is stored once, on the chat connection. `GET/POST /api/llm/quicksetup`
  (`test: false` makes no calls).
- **Works with DisPatch.** Settings → Plugins opens with a card per companion
  (AI providers, image API, MCP image server, StudioForge, OpenClaw, DisPatch
  Voice, a speech server, InfoForge, MailForge, lookups, a benchmark, the interface kit):
  what it adds, how it connects, a public repository link where there is one,
  and its live status. Data in `backend/app/catalog.yaml`;
  `GET /api/plugins/catalog`.
- **A third guide chat, "Set up add-ons"**, in the recommended order, seeded on a
  fresh install; *Show setup guide* (or `POST /api/guide/seed?name=…`) posts it
  on an existing one.
- **Pictures switch per bot** in Settings → Bots (`image_jobs`), and
  direct-API bots with it on are told about `[[pic:…]]` when an image
  generator is configured (unless their persona already explains it).
- **`advisor.lookup` kind `wikipedia`**: the online encyclopedia as an
  InfoForge alternative (full-text search + lead summaries).
- Chat presets: **Local server (llama.cpp / StudioForge)**; Grok suggests
  `grok-4.7`.
- `docs/integrations.md`: every companion, image providers, the one-key setup,
  a feature-by-feature matrix of what needs what, how to add an alternative,
  and cost.

### Fixed

- A message to an unconnected Atlas no longer leaves the thread "thinking" with
  Send disabled after a reload.
- A `[[pic:…]]` on an install with no image generator leaves one quiet
  "needs an image generator" line instead of vanishing.
- Health no longer warns "Agent CLI not found, nothing will reply" (and probes
  a gateway) on an install that never configured an agent.
- Reactions and avatar pools say "needs an image tool" instead of "image host
  unreachable", and Refill is disabled without one.
- Public-repo hygiene: neutral sample names and cities in docs, comments and
  tests; the guide's voice screenshot re-shot; guide pictures are now covered
  by the screenshot allowlist (`guide/<file>` in `docs/screenshots/ALLOWED.txt`).

- **Locked voice (2.3.4) follows the chat list and the daily budget.** An
  extension thread websocket from a locked device is admitted only on a
  `safe` bot that is also **listed** (`visible`) — the same rule as a
  Safe-Mode send on the main `/ws`; a hidden safe bot's thread was reachable
  by voice but not by chat. A locked device's voice turns (spoken or typed on
  the call screen) are now charged to the same daily Safe-Mode budget as a
  typed send (`DECOY_TURN_QUOTA` per client) and refused once it is spent —
  they ran unmetered before. The host also refuses a locked thread's turn
  itself when the bot has stopped being safe or listed, under the add-on's
  own `session_live` check. `ThreadSocket` is unchanged; `Hooks` gains
  `client_ip`.

## [2.3.6] — 2026-10-14

### Added

- **Settings → Bots → Personality.** Each direct-API bot (and each legacy
  API bot) has a Personality panel: a preset picker, a system-prompt editor
  with a character count (up to 8,000), Save, Revert and Reset to preset.
  Picking a preset fills the editor; editing it after that makes it Custom.
  Ten presets ship as data in `backend/app/personas/*.md` next to the shipped
  default: Sleek assistant, Cat-girl, Challenger, Contrarian, Warm friend,
  Patient tutor, Blunt critic, Storyteller, Deadpan wit and Hype trainer. A save
  applies from the next reply, no restart. The text is only the first block of
  the prompt: the date, the rules (the locked rules on a Safe-Mode device), the
  lookups and the profile are still added by DisPatch after it. A bot shown on
  family devices says so in the panel. Agent bots get a pointer to their
  OpenClaw workspace instead of an editor.
- `GET /api/bots/personas` (operator only) lists the presets;
  `PATCH /api/bots/<id>` takes `persona` (`""` = back to the default). Rows
  from `/api/bots/all` carry `persona`, `persona_custom` and `persona_kind`;
  the public roster never carries a persona.

### Changed

- The AI models Connect field ("System prompt") shows the picked bot's
  current personality and writes the same field as the Bots tab, so the two
  never disagree. Sending the shipped default text back means "the default".

## [2.3.5] — 2026-10-14

### Fixed

- **Settings shows and reaches every tab.** Ten tabs are wider than the
  desktop dialog as well as a phone, and the strip has no scrollbar, so with a
  mouse there was no way to reach Security and nothing said it was there. The
  strip now has ‹ / › edge buttons that appear only while there are tabs that
  way (right-to-left aware), a mouse wheel scrolls it sideways, and the active
  tab is kept clear of the buttons. Add-in tabs are measured too.
- The Security tab no longer pulls focus into the PIN field when it is reached
  with the arrow keys (the next arrow press moved the caret instead of the
  tab) or on a touch screen (the keyboard covered the pane).
- Settings polish: "Lock now" lines up with the PIN fields, and the lead
  sentence of Security and AI models has room above the first field.

## [2.3.4] — 2026-10-14

### Changed

- **Voice chat works on locked devices too**, on the bots a locked device can
  already chat with (the `safe` ones). Every turn it sends, spoken or typed on
  the call screen, runs exactly like a typed Safe-Mode message: no agent
  hand-offs, only the bot's `tools_locked` lookups, the locked rules in the
  prompt. Voice settings (Settings → Voice, the Bots-tab Voice pill, the voice
  tools) stay unlocked-only, as does every `/api/voice` route. Needs DisPatch
  Voice 1.3.3. For add-on authors: a locked device now reads
  `GET /api/extensions` (mount rows plus each add-on's new `locked_status`) and
  `/ext/<id>/`, mounts the frontend with `locked: true`, and a thread websocket
  from it carries `sock.locked`; the host marks every turn for that thread
  locked itself and refuses speculative starts there.
- The Bots-tab row control an add-on registers now shows on `safe` bots too
  (the docs said so since 2.3.1).

### Fixed

- The reaction fire rate limiter keys the actor case- and space-blind.

## [2.3.3] — 2026-10-14

### Fixed

- **The reaction pool's daily run never mints into a full shelf.** Each mood's
  quota (fresh images plus the ones used since the last run) is capped at the
  room left under its target, so a full shelf costs nothing and a used image
  is replaced the next morning. The target (`per_mood`) is the outage buffer:
  how many unused images stay on hand per mood if the image server is away.
  Until now a full 32-mood shelf with a daily add of 10 rendered about 470
  images a day, retiring an unused one for each.

## [2.3.2] — 2026-10-14

A second pass over 2.3.0/2.3.1.

### Fixed

- The AI models panel's **system prompt** now reaches a direct-API bot
  (`advisor.persona`); a blank field never clears a saved one.
- **Lookups on/off keeps a hand-picked list**: switching a bot's lookups off and
  on again restores the list it had (`advisor.tools_picked`).
- **Test connection** re-tests a connected bot without re-typing its key, and
  only credential-shaped environment names are ever read for a probe.
- Safe-Mode turns: the locked prompt no longer tells the model to answer from
  its own knowledge ahead of the lookups it has.
- Agent ids no longer accept a dot; Settings → Plugins shows the restart hint
  exactly when the server says a restart is pending; an add-in asking for a
  Settings tab before the host exists gets a clear error.
- Docs: the locked-tools default and the add-on tools rule read as the code
  behaves; README names the current release.

## [2.3.1] — 2026-10-14

### Changed

- **Extension websockets accept a `safe` bot's thread.** The voice add-on can
  now serve a bot that locked devices may also talk to (Atlas, a Wikipedia
  bot). The gate is unchanged where it matters: Origin == Host and a live
  unlocked session — a Safe-Mode device never reaches an extension socket.
  Pairs with DisPatch Voice 1.3.1.

## [2.3.0] — 2026-10-14

DisPatch becomes a platform: a default bot that only needs a key, chats that
explain the app on first run, and a Settings dialog that reads in the order you
use it. Voice stays an add-on; tools can now be add-ons too.

### Added

- **Atlas, the default bot.** A fresh install starts with Atlas, a direct-API
  assistant with lookups (Safe-Mode safe), instead of the two agent-CLI bots.
  On an empty database DisPatch seeds two chats on him: "Meet Atlas" and "How
  DisPatch works".
- **Connect an AI connects a bot.** Settings → AI models writes the provider,
  model and key into the chosen bot's `advisor.providers` (Atlas by default, any
  direct-API bot, or a new one), with a Lookups switch. The previous behaviour
  stays available as the legacy `api:` backend.
- **Bots tab editing.** Rename a bot, change its emoji and model hint, switch
  lookups, add a direct-API or agent bot, remove a bot (its threads are kept).
- **Quick actions** (desktop): ChatForge's twelve canned prompts as chips on an
  empty thread and a composer pill that applies one to your next message, for
  every backend. Override or hide them in `quick-actions.yaml`.
- **Plugins tab** in Settings: installed add-ons with an install-wide on/off
  switch (`extensions.yaml`), apps and tools (the old Tools tab), and a switch
  for the built-in lookups (`livetools: {enabled}` in `tools.yaml`).
- **Add-in Settings tabs.** An extension may create a Settings tab of its own
  with any new pane id.
- **`register_live_tools`** on the extension context: a package adds lookups to
  the live-tools registry, usable by the per-bot `tools` and `tools_locked`
  lists.
- **Web Push notifications** (Settings → Device → Push notifications): a
  lock-screen ping when a bot replies, a picture is ready, or a machine post
  asks for one (`/api/inject` `notify`). Pings carry a name-only title and the
  thread id, never message text. Unlocked, remembered devices only; a device
  that is locked, forgotten or expires loses its subscription. Needs the
  https address. New dependency: `pywebpush`.
- `api:` bots stream for real, retry a 429/502/503/504 once before the first
  token, and accept `extra_body`, `max_tokens` and `read_timeout_s`; new
  `minimax` preset.
- **Advisor live tools** (`advisor.tools`): OpenAI tool calling over the
  eight read-only lookups ported from ChatForge (`app/livetools`): web and
  news search (DuckDuckGo), a page fetch (SSRF-hardened), weather
  (Open-Meteo), Wikipedia, exchange rates (ECB), the time and a calculator.
  Each call that ran shows as a collapsible notice row before the answer.
  `tools_locked` names what a Safe-Mode device may trigger (default: all of
  them). New dependency: `ddgs`.
- **Advisor lookup** (`advisor.lookup`): the turn runs `infoforge search
  --json --text` itself and hands the articles to the model as reference
  notes, so a Wikipedia bot answers in about two seconds with a citation.
- The advisor's date line now carries the local time and zone.

### Changed

- **Settings order** is now Bots, Theme, Device, Voice, Plugins, AI models,
  Reactions, Health, Security.
- The **Tools tab is folded into Plugins**; the Tools popup is unchanged.
- **Default roster:** Atlas replaces the `quick` and `smart` agent bots. Existing
  installs keep their own `config.yaml` roster.
- Safe-Mode lookups default to the whole set (`tools_locked` narrows them).
- The reaction pool's daily add defaults to 2 images per mood (was 10: on a full
  shelf that was ~320 renders a day to replace a handful, each retiring an unused
  image).
- **An advisor may be a Safe-Mode bot.** `safe: true` sticks (it used to be
  forced off silently, including from the Bot Manager). What a locked device
  may make it do is decided per turn: a send, retry or resend over a Safe-Mode
  socket runs the turn locked — no research or handoff marker is acted on, the
  prompt says so, and only `tools_locked` are offered.

### Fixed

- Re-connecting an API bot no longer drops its other fields.
- The instance-lock file handle is closed at shutdown (ResourceWarning).

## [2.2.0] — 2026-10-11

Voice chat leaves DisPatch and becomes an add-on: **DisPatch Voice**, a
separate MIT package (github.com/LaserLloyd/DisPatch_Voice). DisPatch itself
ships no speech code and no speech dependency any more; it gains a small,
stable **extension host** that the add-on (and any later one) plugs into.
Guide: [docs/extensions.md](docs/extensions.md).

### Upgrading an install that used voice

- Install the add-on into DisPatch's environment and fetch its models once —
  the Settings → Voice tab shows the exact commands, and
  [docs/extensions.md](docs/extensions.md#voice) has every install mode. With
  `uv run` as the service's start line: add
  `--with-editable /path/to/a-release-checkout-of-DisPatch_Voice` to it (a `git
  worktree` at the release tag — never the checkout you develop in), plus
  `--offline` (boot must never need the network), `--ws-max-size 262144` (the
  voice socket's frame cap; the main `/ws` never sends more than a
  65,536-character message) and `--ws-ping-timeout 60`; better, start it
  through `scripts/local-chat-launch`. Warm the overlay online once before the
  restart.
- The `voice` dependency group is still declared, **empty**, so a 2.1 unit
  drop-in that runs `uv run --group voice …` keeps booting (without the group
  uv exits 2 and the restart loop takes the app down). It is removed in 2.3.0.
- `DISPATCH_VOICE_PKG=<src dir>` (the 2.1 way to find dispatch-voice) is
  honoured for 2.2.x only, logged as deprecated.
- `<data>/voice.yaml`, `<data>/voices/`, the speech-model directories and each
  bot's `voice` keep their names and paths: the add-on reads them as they are.
- `tools.yaml` rows for the voice tools are kept untouched while the add-on is
  missing (see *dormant rows* below) and work again the moment it is back.

### Added

- **Extension host** (`backend/app/extensions.py`). Installed add-ons are found
  through the `dispatch.extensions` entry point group (or
  `DISPATCH_EXTENSIONS=off | module:attr,…`), version-checked against
  `EXT_API = 1` before any of their code beyond the metadata is imported, and
  set up with an `ExtensionContext`: thread turns (submit, speculate, abort
  with or without keeping the spoken part, retract, replies after, heard
  notes), the frame stream of one thread (bounded, never inside a broadcast,
  with a snapshot of any reply still streaming), a gated thread websocket,
  static assets, tools rows, bot-field validators and lifecycle hooks. A
  failing add-on is a state, never a failed boot: its routes are rolled back.
- **Every gate stays in DisPatch.** `/ws/<name>/{thread}` runs Origin==Host →
  an unlocked session → the thread and a non-Safe-Mode bot → per-session
  slots (the oldest is replaced, 4001) → a server-wide cap (`busy`, 1013), all
  before `accept`; refusals are 1008 pre-accept. A name no extension provides
  runs the same gate and answers 1013 "No extension provides …" instead of a
  bare 1006 a client would retry (so does a handler that never accepts). A
  replaced socket is closed in the background, so a phone reconnecting from a
  half-open link is never held up by its own stale socket. An add-on's HTTP
  routes (API routes only — no mounts) all carry the
  operator dependency, live under `/api/<id>`, join the Safe-Mode block list,
  never join the machine-inbound surface, and may declare body ceilings that
  are enforced before the body is read.
- `GET /api/extensions` (operator, or an authenticated on-box machine — the
  deploy check): names, versions, states (`ok` / `incompatible` / `failed` /
  `disabled`), the assets hash — never a path; `detail` for operators only,
  with the home directory shown as `~`. `/api/auth/status.features.extensions`
  counts the `ok` ones, so a fresh install costs no extra request.
- `/ext/<id>/<path>`: an add-on's frontend files, operator only (403 for a
  locked device), an allowlist of asset types (no HTML, SVG or XML document
  is ever served: 404), `nosniff`, a deny-all CSP, `immutable` caching when
  `?v=` matches the content hash and `no-cache` + ETag otherwise. The service
  worker never caches `/ext/`.
- **Frontend loader and SDK** (`js/extensions.js`, `js/ext-sdk.js`): an
  add-on's strings are merged under the shell's (`i18n.mergeBundle` — it can
  never override a shell key), its CSS loaded, its module imported and
  handshaken, then mounted with a frozen `shell` object: the chat-header
  action slot, a Settings pane, a control on each Bots-tab row, rail tiles and
  a native tool pane, Back-button entries that stack (Settings opened over an
  add-on's overlay takes its own Back, so Back never hangs up a call that
  Settings covered). Everything an add-on registered is torn down when the
  device locks or the add-on fails.
- **Settings → Voice without the add-on** (`js/voice-absent.js`): what voice
  chat is, and the three steps to add it (install the latest 1.x release —
  the add-on's moving `v1` tag — fetch the models, restart and **Check
  again**, which mounts it without a reload), with copyable commands, the
  Docker and `uv run` variants and the optional Kokoro plugin; or, when it is
  installed but cannot run, why (incompatible, failed with the server's
  reason, disabled by `DISPATCH_EXTENSIONS`). Eight languages.
- Bots: `voice_rp` (how role-play text is read aloud) joins `voice` as a bot
  field DisPatch stores and the add-on validates. Without the add-on a save
  may only keep a value or clear it.
- Docker: `--build-arg VOICE=1` (or `VOICE=1` in `.env`) builds the image with
  the add-on.
- `scripts/local-chat-launch`: the recommended start command for a `uv run`
  service. It runs DisPatch with the add-on overlay offline after proving, in a
  throwaway process, that the overlay resolves and its host package and native
  libraries import, and falls back to DisPatch without it when they do not (a
  native crash of that probe included), so a cold cache or a broken wheel costs
  voice chat, not the app.
- **The chat shows what a voice-chat listener did not hear.** When someone talks
  over a spoken reply, the part they never heard is drawn muted behind a mic-off
  mark titled "Not heard in voice chat" (`metadata.voice_heard.upto`, cut at a
  markdown-safe point); a reply stored only up to the cut says "Cut off in voice
  chat" (`js/voice-heard.js`, eight languages).
- `shell.activity()` (extension SDK, additive): an extension whose use makes no
  touches — a voice chat — re-arms the shell's idle auto-lock. Before, DisPatch
  locked itself in the middle of a hands-free conversation.
- `BotView.owner` / `BotView.has_persona` (additive): how an advisor's persona
  names its user, and whether a bot has a persona of its own — names and a flag,
  never prompt text.

### Security and robustness

- An extension route that can change something (any method but GET, HEAD,
  OPTIONS) refuses a cross-origin browser request: a present `Origin` must equal
  the `Host` and `Sec-Fetch-Site` must not be cross-site or same-site. A
  raw-body or multipart POST is a CORS "simple" request, so another service on
  the same host name could drive one with the unlocked cookie (a cross-origin
  `POST /api/voice/lab/test` loaded the speech models).
- The thread websocket's server-wide cap holds while a reconnect is evicting
  its predecessor (another session's handshake in that second was admitted:
  three open with a cap of two).
- An extension `setup` that has not returned after 60 s is abandoned (failed,
  routes rolled back, context sealed) instead of keeping the port unbound for
  ever; a start-up that never settles is counted in `<data>/ext/.booting`, and
  after two in a row DisPatch starts without extensions (Settings → Voice says
  why) — the next restart once it has run a minute tries them again.
- `/ext/` assets are cached `private, immutable` (operator-only resources).
- `DISPATCH_EXT_BOOT_MARKER=0` turns the crash-loop marker off; the test suite
  does, so a run with the add-on installed never counts "failed starts" in a
  real data directory.

### Changed

- **Instructions for a spoken turn** reach the model in its own slot: the
  system prompt of advisor and API bots, a short note appended at the END of
  what a gateway agent reads — never prepended to the user's words (which is
  what made bots answer "Hands-free mode, got it").
- **Dormant tools rows.** A `tools.yaml` builtin row whose id no installed
  extension provides is kept verbatim through load and save, never listed and
  logged once. Before, one such row invalidated the whole manifest.
- The user-facing name is **Voice chat** (it was Drive mode).
- Keyboard focus on a language/voice `<select>` shows the app's focus ring (the
  accent border alone was fainter than the resting border on the default
  palette).
- A bot whose avatar file is missing (a roster entry without one gets
  `default.png`; an app bot's face that ships nowhere) is drawn with its letter
  instead of requesting a picture that 404s on every render.
- Service worker cache `local-chat-v149`.

### Removed

- The in-tree voice code: `backend/app/voice/`, `drive.js`,
  `voice-worklet.js`, `voice.css`, `js/drive-settings.js`, `js/voices.js`,
  `js/voice-tools.js`, their tests and 306 locale keys per language — all of it
  moved, unchanged, to DisPatch Voice. The voice section of
  `THIRD_PARTY_NOTICES.md` moved with it. `/api/voices` is gone (the add-on
  serves its voice profiles under `/api/voice/profiles`).

### Voice work after 2.1.0, never released in DisPatch

The notes below describe voice changes made after 2.1.0 that were never part
of a DisPatch release. They ship in DisPatch Voice 1.0.0, together with the
code; they are kept here as history.

#### Changed

- **Voice is optional, with an on/off switch.** Settings → Voice opens with
  *Voice (Drive mode)*, a server-wide switch stored as `enabled` in
  `<data>/voice.yaml` and applied live. It is **off on a fresh install**, even
  when every package and model is present: no microphone button, `/ws/voice`
  refuses with 1013 "Voice is turned off in Settings › Voice", and no speech
  model is loaded at start-up. Turning it off ends open drives and releases
  the loaded models; turning it on prewarms them in the background.
  `DISPATCH_VOICE=1` / `0` still force it on / off (the switch is then locked
  or hidden, and the API answers 409). **Upgrading an install that uses voice:
  add `enabled: true` to `<data>/voice.yaml`** (or flip the switch once);
  `DISPATCH_VOICE=auto` no longer means "on whenever the models are present".
  While voice is off the tab shows only the switch and what turning it on
  needs, with the commands.
- **Settings → Voice holds everyday settings only:** Voice (default voice with
  preview; speaking speed only when built-in voices are installed), Listening,
  Replies, This device. The Advanced group and the Voices manager left the
  tab; *Manage voices* appears only while the Voice cloning tool is on.
- **Voice tools.** The advanced pieces are three opt-in builtin tools, off
  unless `tools.yaml` has their row with `enabled: true` (Settings → Tools can
  switch them), unlocked tier only and never in Safe Mode: **Voice cloning**
  (the Voices manager; the `/api/voices` API now answers 404 while it is off),
  **Built-in voices** (status, install steps and voice list of the optional
  GPL-3.0 `dispatch-voice-kokoro` plugin) and **Voice lab** (engine status,
  turn-merge window and hard end of turn, thinking level, cloud/rig engine
  status, *Show timings on the Drive screen*, and a record-3-seconds quick
  test with latency numbers). A tool whose package is missing opens with
  "not installed" and how to install it. New routes `GET /api/voice/lab` and
  `POST /api/voice/lab/test`; new settings keys `enabled`, `merge_window_s`,
  `hard_silence_s` and `reset`.
- **dispatch-voice is published on its own** at
  github.com/LaserLloyd/DisPatch_Voice (MIT). DisPatch finds it when it is
  simply installed (`uv run --group voice --with "dispatch-voice @
  git+https://github.com/LaserLloyd/DisPatch_Voice" …`); `DISPATCH_VOICE_PKG`
  is now only the override for a local checkout and wins over an installed
  copy. Every setup step in the app and the docs uses that command; the Kokoro
  plugin stays a separately distributed optional GPL-3.0 plugin.
- **Fixes (voice).** Undo is refused once the answer has started
  (it used to delete the question and orphan a fast API/advisor reply), and
  the Drive screen hides it on the first reply audio. A cloned or stock voice
  no longer renders a second set of acknowledgements on every start-up (up to
  ~25 Chatterbox synths). Without a PIN, voice sockets are counted per browser
  (`?d=` device id), so a third family member no longer ends the first drive.
  A hand edit of `enabled` in voice.yaml applies live within 5 s. Switching
  off returns the memory (`malloc_trim`; measured 1.5 GB → 0.16 GB, steady
  across off/on cycles) and calls plugins' release hooks. Previews and the
  lab test wait for idle and run one at a time; a provider's preview failure
  is a JSON 503. Extension API 3: a built-in voices provider describes itself
  (name, licence, steps), so the Built-in voices tool hard-codes no plugin;
  `add_release_hook`. Cache tags are validated and pruned to 8.
- The stock voice shows as "Stock voice" with a **Stock** badge and cannot be
  renamed or deleted in the app; a server with no default voice yet shows
  "Choose a voice" instead of pretending the first one is chosen. The engine
  line tells cloned voices with a built-in fallback, cloned only, and stock
  only apart.
- **Voice licence split.** Drive mode's core install is now entirely
  permissive, so it never changes DisPatch's MIT licence. The Kokoro built-in
  voices moved out into a separately installed, optional plugin,
  **dispatch-voice-kokoro** (GPL-3.0-or-later), because Kokoro's phonemizer
  and espeak-ng are GPL-3.0 and load into the process. `kokoro-onnx` (with
  phonemizer and espeakng-loader) left the `voice` dependency group, and so
  did the unused `soxr`. `python -m app.voice.download` no longer fetches
  Kokoro, so the core download is ~680 MB. The plugin has its own
  `fetch-models [--int8]` and still finds files in
  `$DISPATCH_SPEECH_MODELS/kokoro`. Enable it with
  `DISPATCH_VOICE_EXTENSIONS=dispatch_voice_kokoro:setup`; with it installed
  everything behaves as in 2.1.
- **Default voice without the plugin:** Chatterbox via dispatch-voice speaks
  everything. When no voice is cloned, it uses dispatch-voice's new **stock
  voice** (`stock-host`, built from a bundled clip of synthetic speech, not a
  real person). A `builtin:` voice saved earlier degrades to the default voice
  instead of failing. With no TTS engine at all, `/api/voice/status` says what
  to install and nothing crashes.
- **Engine-neutral extension API (version 2).** `register_engine` takes
  `role="primary"|"fallback"`, `missing=` and `sample_rate=`; new
  `set_builtin_voices_provider(list, preview=)`; engines opt in to the disk
  cache with `cache_tag()` and receive live settings with `apply_settings()`.
  DisPatch no longer names Kokoro anywhere in code.
- **Setting names.** `DISPATCH_VOICE_BUILTIN_VOICE` / `DISPATCH_VOICE_SPEED`
  and `builtin_voice` / `speed` in `voice.yaml` replace the `KOKORO_` names,
  which still work as aliases. The next save rewrites a 2.1 `voice.yaml`.
  `/api/voice/status` drops `kokoro_model`; `builtin_voices` is empty without
  a provider, and `default_voice` can be `""`.

- **Drive mode v2.** The Drive screen follows the active theme and shows the
  bot's avatar inside a state ring, a hint for what a tap does, End drive and
  Pause buttons, live captions with the current sentence highlighted, a
  thinking timer with cancel, and Undo for a misheard sentence. Errors show on
  the Drive screen and failed turns are spoken.
- **Drive settings in the app.** A quick sheet (gear on the Drive screen) and
  a Voice tab in Settings: voice with preview, speaking
  speed, pause before replying, interrupt by talking, reply length, follow-up
  questions, microphone, sounds, screen-on. Each bot can have its own voice
  (Bots tab). Voices are recorded, uploaded, tested and managed inside
  the app (now the Voice cloning tool, above).
- **Protocol.** `start` takes `barge_in`, `reply_style`, `follow_up` and can be
  re-sent mid-drive; new `ping`/`pong`, `ready`, `undo`, `cancel`, `duck`,
  `turn_error` frames; `GET/PATCH /api/voice/settings`, `GET /api/voice/preview`.

#### Fixed

- Drive mode: echo of the reply no longer cuts it off (talking over a reply
  ducks it until the words are confirmed); a dropped phone no longer locks
  Drive mode out (newest socket replaces the oldest, heartbeat); a server
  without speech models says so instead of reconnecting forever; first words
  are no longer lost; speech models load at startup; built-in voice uses the
  fp32 Kokoro model (about 6x faster on CPU than int8; this raised that
  download from the ~810 MB stated for 2.1.0 to ~1 GB, until the licence split
  above moved Kokoro into the plugin).

#### Added

- `THIRD_PARTY_NOTICES.md`: attribution for the Drive-mode models (Parakeet
  CC-BY-4.0 incl. the istupakov ONNX conversion, Silero VAD, Smart Turn,
  Chatterbox) and the runtime libraries of the `voice` group.

## [2.1.0] — 2026-10-09

### Added

- **Advisor bots.** A bot with an `advisor:` block in `config.yaml` answers
  directly from a model API with real token streaming, through an ordered
  provider chain (cloud first, local second; a provider that fails before its
  first word falls through, and a reasoning-only reply does too). Per-provider
  `max_tokens`, `extra_body` (for example to disable thinking) and
  `read_timeout_s`; `<think>` blocks are hidden from the stream.
- **Knowledge corpus.** A directory of Markdown files is the truth; a SQLite
  FTS5 index with optional embeddings from any OpenAI-compatible `/embeddings`
  endpoint gives hybrid ranking. `_profile.md` is always in the prompt, with
  `profile_fallback` files when it is absent.
- **Delegation to agents.** `[[research:<agent>|brief]]` dispatches at once;
  `[[handoff:<agent>|task]]` shows a card with Send and Dismiss and needs a full
  unlocked session, so an agent can never approve its own handoff. Reports are
  saved to `research/` and `actions/` in the corpus and posted into the thread.
  Requests are tracked in `advisor.db` (proposed, running, done, failed,
  dismissed); requests running at a restart are marked failed.
- **Nightly digest.** `POST /api/advisor/digest?day=YYYY-MM-DD[&force=true]`
  writes `conversations/<date>-<bot>.md`; `GET /api/advisor/status` reports
  providers, index and recent requests. Both are machine-inbound. See
  [docs/advisor.md](docs/advisor.md).
- **Drive mode (hands-free voice).** A 🎙 button on a thread opens a voice view:
  speak, and DisPatch detects the end of your turn (Silero VAD + Smart Turn,
  with a turn-merge window for mid-sentence pauses), transcribes it on the CPU
  (Parakeet), sends it through the normal send path tagged `metadata.voice`,
  and speaks the reply sentence by sentence while it streams. Barge-in, echo
  rejection, spoken acknowledgements, Wake Lock and Media Session keys.
  Unlocked tier and non-safe bots only. New endpoints: `/ws/voice/{thread_id}`
  (inline Origin + session gate), `GET /api/voice/status`, and — when the
  optional [`dispatch-voice`](docs/voice-drive-mode.md)
  package is present (`DISPATCH_VOICE_PKG`) — the Voices panel at
  `/api/voices` for cloning a voice from a short clip. Optional `voice`
  dependency group (`uv sync --group voice`, then
  `uv run python -m app.voice.download` for ~810 MB of pinned, sha256-checked
  models, with the int8 Kokoro build this release fetched). Configured by `DISPATCH_VOICE` (`auto` by default: on only when the
  deps and models are present) and the `DISPATCH_VOICE_*` variables. Licence
  note: the Kokoro fallback voice pulls in a **GPL-3.0** phonemizer chain
  (phonemizer + espeak-ng) at runtime through the `voice` group; nothing GPL is
  vendored in this repository. A bot's `voice:` picks its profile. See
  [docs/voice-drive-mode.md](docs/voice-drive-mode.md).

### Changed

- **Default prompt follows the tier.** A direct-API ("Connect an AI") bot with
  no `system_prompt` of its own is no longer told it is in a family chat
  unless it is a Safe-Mode (`safe: true`) bot; unlocked-only bots get a neutral
  default.
- `llm_api` gained `resolve_api`, resolving a provider entry without a bot.
- `config.yaml` bots gain an optional `advisor:` block, omitted when unset;
  admin output redacts its provider and embeddings keys. They also gain an
  optional `voice:` (Drive-mode profile id), shown in admin output only.
- Drive mode is optional at import time: if `app/voice` cannot be imported the
  app starts without it (logged) and `/ws/voice` answers 1013.

## [2.0.0] — 2026-10-09

The first tagged release. It rolls up everything since the 1.0.0 source tree
of August 2026: a socket-first, drop-proof reply path with live streaming, a
conversation toolkit, tools and app packages, ten shared themes, and the
licence change to MIT. Breaking for operators: the coding-terminal pane and its
`DISPATCH_TERMINAL*` switches are gone, and the light/dark switch is replaced
by palettes (a stored `data-theme` choice is not carried over).

### Added

- **Tools and apps.** A Tools group in the rail (one Tools button with a popup
  menu on desktop, a tile grid and bottom sheet on the phone), full-page tool
  panes and **Settings → Tools**. Tools are manifest-driven (`tools.yaml`): a
  static folder, a URL, or a builtin, each switchable, and opening framed or in
  a new window (`open: frame|window`) for pages that refuse framing. **Trusted
  app packages** (`apps/<id>/`) add their own backend routes, static UI, bot
  and thread hook through `AppContext` and the app SDK; the **Job Board** is
  the first one. See [docs/apps.md](docs/apps.md).
- **Conversation toolkit.** Regenerate keeps the alternates, a message can be
  edited and re-run or dropped from the context, quote/reply, thumbs feedback,
  and a per-thread **model and thinking-level override** with a context meter
  — all on one shared turn seam (`TurnOptions`).
- **Drafts, a persisted outbox and offline reading.** An unsent draft is kept
  per thread, a message sent while offline waits in an outbox that survives a
  reload, and threads already opened stay readable offline.
- **Calmer message rows.** Copy and a ⋯ menu, nothing else on screen; machine
  events carry `metadata.notice` and collapse to one muted line.
- **Today / Older section headers** in the thread list, on desktop and phone.
- **Mood-driven header face and a scene backdrop** for bots that have them.
- **Custom link buttons** on the rail, and thin-stroke SVG rail icons.
- **DeepSeek Harness live sessions** — launch, watch and stop a `dsh` run from
  the harness pane (operator-only).
- **StudioForge control panel** as a builtin tool when the LLM rig is present.
- **Inline `[[pic:prompt|caption]]` marker** — a bot's reply can fire an image
  job that lands in place of a placeholder.
- **Clients site links** (Clients tab): editable live/repo/notes links
  per client, stored in the data directory.
- **Live reply streaming.** A reply paints as the gateway produces it: the
  OpenClaw `chat` delta events (per-session `sessions.messages.subscribe`)
  drive `stream_start` / `stream_chunk` / `stream_done` frames, coalesced to
  ~100 ms, and the streaming row swaps to the persisted message on
  `stream_done`. Text appears as soon as the model emits it instead of after
  the run ends. Providers that hand OpenClaw a single block (DeepSeek's
  reasoning models do) still land in one paint — the gateway, not DisPatch,
  decides the granularity.
- **Turn phases.** A status line under the composer names what the run is
  doing (preparing context, loading model, writing, using *tool*, finishing)
  from `turn_status` frames (`turn.phase_*` locale keys, all eight languages).
- **Stop.** A ⏹ button beside Send aborts the in-flight run
  (`{type:"abort"}` over the socket, `POST /api/threads/{id}/abort`);
  unlocked sessions only — Safe Mode gets 403.
- **Optimistic send.** The sent bubble paints immediately and is reconciled
  with the server row when it lands (`provisional_id`).

- **Health → "Live transport" card.** The host dashboard shows the gateway
  socket state, replies delivered live vs backfilled, unrepaired truncation,
  `messageSeq` gaps, turns sent over the socket vs the CLI, image-server
  reachability and 24 h image-job failures — the `/api/health` counters the
  socket turn transport exposes, so "which path did that reply take" is
  answerable from the app.
- **Command palette reaches every rail surface.** Ctrl/⌘-K offers Settings,
  the Health dashboard and the File Server when unlocked, and "Send a file"
  in Safe Mode.

- **Interactive checklist tables**: a ```` ```checklist ```` fenced block posts a
  markdown table that renders as a checkable widget — sortable columns, a
  checkbox per row (completed rows group at the bottom in check order), and
  state persisted on the message so it survives a reload and syncs across
  devices.
- **Image jobs: the placeholder says when the image server is unreachable.**
  A job whose server cannot be reached shows "🖼️ Waiting for the image server
  (ConnectError)…" and reverts to the normal placeholder when the rig answers
  again; `/api/health` gains `image_rig` (`reachable`, `unreachable_for_s`,
  `last_error`).

- **Local viewer.** An unlocked operator taps a path in a message and the
  thing opens inside the app, full-screen: an HTML page or a whole static site
  folder, a PDF, markdown, a log, an image, a video, a directory listing. The
  server reads the bytes, so it works from any device that can reach DisPatch
  — a phone on the sofa opens a file on the host with no filesystem access of
  its own. Three ways in: a bare path in a message (`/var/log/x.log`,
  `~/reports/`), the `[[view:/abs/path|label]]` directive an agent can write,
  and a markdown link whose href is a local path. A gear-rail link button can
  point at a local path (or open an http(s) URL in the viewer instead of a
  tab), and the command palette gains **"Open a local file…"** — type a path,
  and the last eight you opened are offered as rows of their own
  (`dispatch-viewer-recent`, per device and on the privacy wipe list).
  Settings → Device gains a **Local viewer** section that edits the served
  folders: add or remove a root, toggle "show hidden files", each change saved
  straight to the server (`PUT /api/local/config`) like every other preference
  in that pane. Unlocked sessions only — the section is not built in Safe
  Mode.

  It serves **nothing** until you name a folder in Settings → Device, and then
  only what resolves inside it. `~/.ssh`, a folder of secrets, `/etc`, `/proc`,
  the database, the security files, and anything matching `*.env *.pem *.key
  id_* known_hosts …` are refused whatever the roots say; dotfiles below a root
  are refused unless you turn them on. Safe Mode never sees any of it — the
  affordance is not rendered and every route answers 403 — and `/api/health`
  counts refusals as `viewer_denied_24h`. Framed pages run under a sandbox
  with an opaque origin: their own scripts and relative assets work, `fetch()`
  from inside them does not.

### Changed

- **No dropped replies.** Every run the gateway accepts is registered in an
  in-flight table and settled with `agent.wait`, so a reply whose live delta
  stream was cut (socket blip, restart mid-run) still lands as a message —
  recovered on startup for runs that were in flight when the server went
  down. `/api/health` carries `inflight_runs`, `dropped_local`, `tick_closes`
  and `transcript_backstop`.

- **Turn dispatch over the already-open gateway socket.** When the native
  gateway transport (`DISPATCH_GATEWAY_WS=1`) is connected, a user turn is
  sent as a gateway `agent` request on that socket instead of spawning
  `openclaw agent` per message — about 1.1 s of fixed pre-model overhead
  gone from every reply (measured 2259 → 1115 ms). `DISPATCH_TURN_TRANSPORT`
  = `auto` (default: socket when connected, CLI otherwise) / `1` (socket only,
  a turn with no socket fails instead of silently paying the CLI cost) / `0`
  (the old per-turn CLI spawn). Only a run the gateway never accepted is
  retried; an accepted run is never re-sent.

- **Image jobs: faster and cheaper on the wire.** One MCP session is reused
  across calls (a forgotten session is rebuilt once and the call repeated); a
  submit or a rig callback wakes the worker instead of waiting for the next
  5-second tick; the sweep advances up to three jobs at once; an unreachable
  rig trips a 15-second breaker so queued jobs fail fast rather than each
  waiting out a connect timeout in series.

- **Appearance is a palette, not a light/dark pair.** `theme.css` first shipped six
  complete skins selected by `data-palette` on `<html>`: **Glacier** (the
  default), Midnight Gold, Forest, Paper, Daylight and Classic Purple (today's
  purple, frozen to the dark values it shipped). Each block redefines the full
  thematic token set with flat values, so a palette can no longer inherit half
  its colours from the other skin, and each declares the `color-scheme` its
  surfaces need. The rail button and the Cmd/Ctrl-K "Change theme" action open
  **Settings → Theme**: a grid of live miniature previews (the card carries its
  own `data-palette`, so a preview is painted by the real token block, never by
  a copy of the values) with radio-group arrow-key handling. The pick is per
  device, applied by the no-FOUC `<head>` script before first paint, and stored
  as `dispatch-palette` — on privacy mode's wipe list.
  `frontend/tests/theme-palettes.test.js` pins the palette ids across
  `theme.css`, `js/theme.js` and `index.html`, and fails if any palette omits a
  token or redefines a structural one.
  Since 2026-09-22 the palettes come from a shared theme package vendored as
  the drop-in folder `static/ui-theme/` — **ten themes** (adding Electric
  Yellow, Night Red and two LaserLloyd skins), with a "More themes" row.
- **Licence: MIT** (relicensed from AGPL-3.0 on 2026-08-30).
- **Text responses are gzipped** and the thread-list preview is bounded.
- **A failed startup exits** instead of lingering as a zombie process.

### Removed

- **The light/dark theme switch.** `data-theme`, the `light-dark()` pairs in
  `theme.css`, `js/theme.js`'s toggle and the `theme.dark` / `theme.light`
  locale keys are gone — Light and Dark as *choices* are replaced by the Paper
  and Daylight palettes above. `light-dark()` still appears in `app.css` and
  `dashboard.css` for two narrow cases (minimal-avatar name tints, host
  dashboard severities); those resolve per palette through each block's
  `color-scheme`. The lock face carries `data-palette="purple"` so it stays
  dark on a light palette, and the rail's theme shortcut is hidden in Safe Mode
  with the rest of the admin surface (Settings is where a palette is chosen
  now, and Settings is full-session only — the language picker was already
  behind the same door).

- **The coding-terminal pane.** The server-side PTY (`backend/app/terminal.py`,
  `/api/terminal/*`, `WS /ws/terminal`, the `terminal_state` frame), its
  sidebar row, action bar, find box and model picker, the `terminal.*` locale
  namespace in all eight languages, the `DISPATCH_TERMINAL*` /
  `LOCAL_CHAT_TERMINAL` switches and the vendored terminal-emulator bundle
  (six files, 317KB) are gone. The pane existed to host one operator-side
  CLI that is no longer part of the stack; the DeepSeek Harness pane is the
  coding-agent surface. Nothing loosens: the harness and StudioForge routes
  keep their own full-session gates, and the `/api/terminal` prefix is now
  simply unrouted (404) rather than decoy-blocked (403). `features.terminal`
  no longer appears in `/api/auth/status`.

### Fixed

- **First-run "Connect an AI" hero on a socket-only host.** `features.agent`
  keyed off the `openclaw` CLI alone, so a host whose turns run over the
  gateway socket greeted an unlocked admin with the onboarding banner. It now
  reports true when either the CLI or a connected gateway socket can answer a
  turn (`test_agent_operability.py`).
- **Thread `⋯` menu glyphs.** Pin/Rename/Archive/Delete carry an icon like
  Sync and Transcript already did; the Bots pane's "no prompt bank — refills
  generate nothing" now reads "no prompt bank yet — add prompts to enable
  refills".

- **Phantom `messageSeq` gaps no longer trigger a backfill per reply.** The
  gateway folds tool-result rows into the assistant message, so every
  "gap of 2" the router repaired was phantom (32 of 32 in the logs). Gap
  repair is now deferred and coalesced (`GAP_BACKFILL_DELAY_S`), the range
  excludes the just-delivered message, and the health counters count
  deliveries that actually landed rather than offers. Side effect fixed with
  it: the backfill used to deliver the revealing reply first as a `followup`,
  which is what was suppressing one bot's reaction markers.
- **`backup_age_s` in `/api/health` could go negative** — the backup stamp was
  naive local time compared against UTC; it is now `datetime.now(UTC)`.
- **Thread list: a picture-only newest message previews as its caption** (or
  a 🖼️ glyph) instead of "No messages yet", and the row repaints when an
  image job's placeholder is rewritten — it used to sit on "Generating an
  image…" after the picture had landed.
- **Image jobs: a callback and the sweep can no longer advance one job
  twice** (a duplicate enqueue was possible when both arrived together).
- **Image jobs: a file name returned by the image server is checked** for
  `..`, empty segments and embedded schemes before it is fetched.
- **Reaction and avatar ids are anchored with `\A…\Z`**: a trailing newline
  in a `bot_id` or mood name passed `^…$` and became a path component.
- The `image_jobs` loop reported a 20-second period to `/api/health`'s
  loop beats while ticking every 5.
- **The app's own pages now send `Content-Security-Policy: frame-ancestors
  'self'` as a header.** `index.html` said that was the server's job and the
  server never did it, so nothing stopped another site from framing DisPatch.

## [1.0.0] — 2026-08-26

The source tree distributed as a zip in August 2026 (never tagged). The history below is the work that produced it, grouped by
theme rather than by commit.

### Added

- **Chat**: threads with pinning, archiving, rename and full-text search;
  markdown with syntax-highlighted code blocks, copy buttons and collapsible
  JSON; image, video and file attachments with inline previews; streaming
  replies with a collapsible "what the agent is doing" panel; an installable,
  offline-capable PWA.
- **Two access tiers**: a PIN unlocks everything, while a limited no-PIN tier
  can read and send to the bots you mark safe, with media stripped server-side,
  per-device daily budgets and a one-way file drop. The split is enforced on the
  server, never in the interface.
- **Remembered devices**: opt-in, sliding-window trust for a device, stored as
  SHA-256 token hashes only.
- **No-Image Mode**: a device setting that omits every picture — chat media,
  avatars, reactions — and, more importantly, downloads none of them. Available
  on the lock screen, so it works before unlocking.
- **Privacy mode**: a device that holds nothing locally — no offline cache, no
  saved settings, no persistent session.
- **Direct LLM providers**: point a bot at OpenAI, Anthropic, DeepSeek, Groq,
  OpenRouter, Mistral, xAI, Together, LM Studio, Ollama or anything
  OpenAI-compatible, from a panel in the app. No agent runtime, no install.
- **Agent backend**: an adapter that spawns an agent CLI and tails its session
  transcripts, plus a native gateway WebSocket transport with session-scoped
  deduplication, truncation repair and gap backfill. Agents reply into threads
  like any other participant and can push proactive messages.
- **Gateway chat mirror**: an agent runtime's own conversations are tailed into
  DisPatch threads, both directions, with gap-filling for replies that arrive
  after the follower has stopped watching.
- **Coding-agent panes**: an admin-only server-side terminal, and a second
  engine next to it for the DeepSeek Harness (`dsh`) with service control, a
  model switch and one-at-a-time headless jobs.
- **Reaction images**: a named reusable pack plus per-bot one-shot mood pools
  where the filesystem is the manifest; agent-only firing, a visible refusal row
  when a fire is rejected, registry↔disk healing, and a server-side autopilot
  that fires a mood when a bot's reply carries no marker.
- **Avatar pools**: burn-on-use face/full pairs, so a new thread draws a face of
  its own and keeps wearing it; a thread's own snapshot is shown in its header
  and on every message inside it.
- **Host dashboard**: health, storage, database integrity, backup status and a
  findings checklist that says what is misconfigured and how to fix it.
- **Backups**: rotating online snapshots taken with `VACUUM INTO` on a private
  connection, integrity-verified, with crash recovery that reconciles
  interrupted conversations rather than losing them.
- **Internationalisation**: eight languages including full right-to-left layout,
  a locale validator that doubles as an XSS boundary, and no build step.
- **Deployment**: multi-arch container images, a compose stack with an optional
  Caddy profile, system and user systemd units, and guides for Docker, bare
  metal, Raspberry Pi and Windows.
- **Repository tooling**: a scrubber that fails the build on private data (as a
  pre-commit, commit-message and pre-push hook, and in CI), a locale checker, and
  a CI matrix covering both supported Python versions.

### Changed

- Renamed the product to DisPatch Chat. Every setting now answers to both the
  `DISPATCH_` and the legacy `LOCAL_CHAT_` prefix, so existing service units
  keep working; only the `DISPATCH_` names are documented.
- The agent-facing API accepts a case-insensitive `bot_id`, takes `text` as an
  alias for `content`, and exposes thread management to machine callers without
  ever taking the machine branch for a browser-shaped request.
- Markdown rendering and text sanitisation were brought to parity with the
  agent runtime's own renderer; markdown tables now scroll sideways instead of
  collapsing their columns.
- The test suite was restructured to be strictly hermetic — every test gets a
  throwaway database and monkeypatched data directories — and runs several times
  faster as a result.
- Ruff configuration that describes the codebase, with a clean run.

### Fixed

- Message identity is scoped by session: an 8-hex-character upstream id collides
  often enough at household volume to silently drop a reply.
- A reply cut short in transit is repaired rather than delivered truncated, and
  an unrepaired truncation is surfaced as a stop-the-line signal.
- A delegated answer can no longer be lost to a missed follow-up window; a turn
  that errors leaves a visible placeholder instead of silence.
- Reaction markers inside code blocks are quoted, not fired; quoted runtime
  delimiters no longer eat the message.
- Two hazard handlers that were dead on arrival — a deadlock, and a field read
  that always returned nothing — were fixed, along with a live render crash and
  a batch of seam bugs found in review.
- The database backup no longer loses a race with the app's own reads.
- The left rail opens the chat rather than the lightbox; every thumbnail opens
  its own full-resolution original, including images an agent sent.
- Tests no longer write into a live install.

### Security

- Fail-closed authentication throughout: WebSocket routes carry inline auth and
  an `Origin`/`Host` check, mutating endpoints answer 403 to a limited-tier
  session, and the file server is a one-way drop with no download path.
- The scrubber gained more pattern classes and now scans commit messages and
  pushes, not just the working tree.

[Unreleased]: https://github.com/LaserLloyd/DisPatch_Chat/compare/v4.3.0...HEAD
[4.3.0]: https://github.com/LaserLloyd/DisPatch_Chat/releases/tag/v4.3.0
[1.0.0]: https://github.com/LaserLloyd/DisPatch_Chat/releases/tag/v1.0.0
