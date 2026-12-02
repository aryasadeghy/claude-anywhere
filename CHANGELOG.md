# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html) — while the major is
0, a minor bump may change behaviour.

## [Unreleased]

### Added

- **The iOS Simulator, on a Mac.** The Remote desktop pane lists your simulators next to the Android
  emulator ("iPhone 16 Pro · iOS 18.2"); picking one boots it and shows it live, and a click is a tap, a
  drag a swipe, typing types. Claude gets `ios_simulator` to boot one, install the `.app` it built, launch
  it, open a link, take screenshots, tap, swipe and type while you watch. It uses Xcode's `simctl`, and
  Facebook's idb for touch and keys; without idb the simulator can be watched and the pane says how to
  install it. Anywhere but a Mac nothing changes.

## [0.16.2] — 2026-12-01

### Fixed

- **The model menu fits the window.** With every model Claude Code offers (fourteen) it ran off the top of
  the screen; like Desktop's it lists the first four and puts the rest under "More models".
- **The sidebar's colour** is Claude's own #1f1f1f beside the conversation's #191919 (it was lighter,
  measured from a Mac screen where the wallpaper tints Desktop's sidebar).

### Fixed

- **The phone as the iOS app.** The drawer follows Group by (it showed a flat Recents whatever was ticked);
  menus are iOS's: one short row per choice, a check, no keyboard shortcuts, wide enough that nothing wraps
  (the session menu wrapped every word); Settings' panes are grouped cards with filled buttons; the avatar
  and New sit on one row; pulling at the top no longer drags the whole page.

## [0.16.1] — 2026-11-30

### Fixed

- **Search, Artifacts, Plugins and the menus at Desktop's sizes**, measured against its screens: a 540px
  search window whose All tab shows Recents and Actions until you type, pages without a bar above their
  title, smaller menus. On a phone the menu button is two lines and a message's Rewind to here comes with
  a tap on it, as in the iOS app. The notification test opens the now-closed Servers section first (main's
  check failed on it).
- **The phone after the new look**: the drawer's footer (avatar and New) stays at the foot of the drawer over
  a fade instead of landing in the middle of a long list; a Persian title starts by its icon; a date a week
  old reads "Nov 22", not "Nov 22 ago"; the desktop's "What's new" and panel button stay off the phone's bar.
- **Desktop's colours and sizes, measured from its own screens.** The dark window now takes the colours
  sampled from Claude Desktop (the conversation #191919, the sidebar #252525, the box, menus and your
  bubble #303030, a picked row #4a4a4a) instead of ones picked by eye, and the sizes from the same screens:
  a 240px sidebar, a 36px box near the foot of the window, the start card in the middle with "Choose
  environment", "This computer ⌄  garden ⌄" under the box and "Opus 5.5 Extra" beside it. Effort is a row
  in the model menu with Desktop's list beside it. A project's chevron sits by its name, a row's menu is
  "⋯", and the trash list no longer comes back over the search window.
- **The permission-mode menu opens inside the window.** With its button moved to the right of the row
  under the box, the menu still hung from its left edge and ran off the window.

## [0.16.0] — 2026-11-30

### Added

- **Desktop's sidebar list and search window.** On a desktop-width window the sidebar leads with New,
  Search, Artifacts, Plugins and More, as Claude Desktop does, and Ctrl+K (Cmd+K) opens a search window
  over sessions, transcripts, artifacts, projects and scheduled tasks, with Desktop's tabs and keys.
- **Artifacts and Plugins as pages of their own** (`#/artifacts`, `#/plugins`). Artifacts: type pills,
  search, sort, grid or list, "Make something new" tiles that start a chat with the request begun, and cards
  with a live preview. Plugins: search, All / Connectors / Skills, Enabled only, an Add menu, and a row with a
  menu for each connector, plugin and skill. A phone keeps the drawer's Artifacts list and the Settings sheet.
- **The Browser as Desktop draws it.** Tabs (each a page of its own in the real browser), an empty tab that
  says "Browse the web", an expand toggle, and a "⋯" menu with Open in browser, Copy link, Save screenshot,
  Add screenshot to message, Viewport (Responsive, Desktop, Tablet, Phone) and Clear browsing data.
- **The session title is a menu**: Open in, Rename, Fork, Copy link, Transcript view, Archive and Delete,
  with their keys working while it is open.

### Changed

- **The desktop window as Claude Desktop draws it now**, matched against its screens: the sidebar a step
  lighter than the conversation with sessions grouped by project (the new default) and no ring before an
  idle one; the box one slim row (+, the words, the microphone, the arrow once there is something to send);
  under it the computer and folder on the left and the model, mode and context ring on the right; a new Code
  session shows a card for where it runs instead of the greeting, with "What's new" at the top; one panel
  button lists the panes; menus and the search window are raised sheets.
- The command palette moved from Ctrl+K to Ctrl+Shift+P on desktop (Ctrl+K still opens it on a phone);
  Scheduled and the group, sort and filter menu are under More. The Browser's Home, Open in browser, Phone
  size and Capture buttons moved into its "⋯" menu. The topbar is 44px on a desktop-width window.

## [0.15.4] — 2026-11-29

### Added

- **Chat and Code, Claude's two places.** A Chat | Code switch in the sidebar's title strip: Chat lists the
  chats with no folder and New starts one, Code lists the sessions in a project. On a phone the drawer's
  Chats and Code rows are the switch.

## [0.15.3] — 2026-11-29

### Fixed

- **No download prompt for a window that did not change.** Every release bumps the version inside the
  window program, so a computer whose code updated itself still showed "Download" for an identical
  window. The app now asks GitHub what changed in the window program between the two versions and
  offers the download only when something besides the version number did.

## [0.15.2] — 2026-11-29

### Fixed

- **A chat holding a very long line opens again.** A line longer than 4 MB in a transcript (a large
  picture, a huge tool output) sent the history reader round forever - the chat said "Loading…" on
  every device, reload or not. It now reads further back until it finds where the line begins.

## [0.15.1] — 2026-11-29

## [0.15.0] — 2026-11-29

### Added

- **The phone's drawer and Settings look and work like the Claude iOS app.** Below 860 px the sidebar
  is a serif "Claude" header with round search and filter buttons, a Projects / Code / Artifacts /
  Scheduled list, collapsible Pinned and one flat Recents (a `</>` or a chat bubble per session), the
  avatar and a floating New session. Artifacts lists what every session made (`GET /api/artifacts`);
  Settings is a full-height sheet of grouped rows that push each pane. Wide screens are unchanged.
- **The chat on a phone looks and works like the Claude iOS app's Claude Code view.** A glass bar
  floats over the thread: ☰, the title over its project, and a pill with the usage ring (with its
  number), ••• and the panes. Each step is one line with an icon by kind; a tap opens a sheet with the
  group's steps on a timeline, and each step's input and output. "··· Working… · 1 running task" opens
  the Tasks pane. The composer is one pill (+, the box, the microphone, send / stop), and holding the
  microphone records until you let go. + opens Add context (Photos, Camera, Add files, Permission, Model,
  Connectors); the ring opens Usage (a forecast for the week, the weekly and 5-hour limits with their
  resets, the context window). All of them are one bottom sheet you can swipe down. Wide windows are unchanged.
- **Per-model weekly limits** ("Fable only") are read from the account's usage, where Claude reports them.
- **Relaunch to update, in the title bar, on every device.** A newer release is downloaded in the
  background (resumable, size-checked, never run half-written) and a persistent button replaces the
  dismissible banner. Its popover shows both versions and the notes, and offers Relaunch now
  (Relaunch Claude? / Relaunch anyway when chats are working) or Relaunch when Claude is done, which
  waits for no chat to be busy and can be cancelled.
- **Quitting the app installs a downloaded update** (Windows).
- **A server running from a git checkout updates too**: fast-forward to the release tag on main,
  `npm install` when dependencies moved, restart; refused with a reason when off main, dirty or diverged.
- **Claude in Chrome.** Settings › General has "Use your Chrome" (off by default) and a card that says whether Chrome,
  Anthropic's extension and the connection to Claude Code are in place, with Get the extension, Connect (registers the
  native host the way the CLI does) and Check again. A session's menu has its own switch. When on, runs start Claude
  Code with `--chrome`, Claude is told when to use your Chrome and when the Browser pane, and its calls read in the
  transcript as "Opened mail.example.com", "Took a screenshot of the page", "Read the page".
- **Notifications on any device.** Settings › Notifications turns on Web Push for a browser or phone
  (Chrome on a Mac, Android, Safari on an iPhone once the app is on the Home Screen): a push arrives
  when a task finishes, when Claude has a question or needs your approval, and when a background task
  ends - not on the device you are looking at. A click opens that session. Push needs https or
  localhost, and the setting says so on plain http; a hidden tab there still gets the in-page
  notification. The encryption (RFC 8291) and VAPID signing use `node:crypto`; no new dependency.
  There is a "Send a test notification" button.
- **An instant reply to a message sent while Claude works.** Desktop's aside: a small fast model answers
  in a line or two, under your message, while the work carries on; Claude reads the message at its next
  step and is told what the aside said. Nothing is shown if it fails or takes more than 8 seconds.
  Settings › General › Quick replies while Claude works turns it off.
- **Keyboard shortcuts** (Ctrl+/ or ⌘/, the command palette, the account menu): every shortcut the app
  has, grouped and searchable.
- **Stop on the Servers card** ends a dev server and what it started, found by its port (netstat on
  Windows, lsof elsewhere), after asking. The app's own ports are refused. The card now lists servers on
  a Mac or Linux machine too.
- **Remote desktop, when you need it.** A Remote desktop pane (the pane buttons, the session menu, or
  Ctrl+K) shows this PC's screen and drives its mouse and keyboard - from the PC itself or a phone,
  where a tap is a click, two fingers scroll and a button brings up the keyboard. Several displays
  each have their own entry; pictures come only when something changed, lighter when the link is
  slow. Nothing runs until the pane opens, and closing it stops. It starts off: "Allow remote
  desktop" (in the pane, or Settings > Remote access) turns it on, and from another device that asks
  for the app password. Ctrl+Alt+Del cannot be sent, and the pane says so. Windows only for now.
- **A banner on the PC while it is controlled.** "This PC is being controlled from claude-anywhere",
  on top of everything, with a Stop that ends every remote view and Claude's control at once.
- **Claude can use this PC (computer use).** With "Let Claude use this PC" on (off until you turn it
  on), Claude has Desktop's computer-use tools: screenshot, zoom, clicks, drag, scroll, type, key,
  open_application, list_apps, switch_display, wait. It asks per app with Desktop's tiers - View
  only, Click only, Full control - through the normal permission card, and the answer holds for the
  session; apps it was not given are painted over in its screenshots before they leave the PC.
  A Stop in the chat or on the banner ends its control immediately.
- **The Android emulator.** Where the Android SDK is on the PC, Claude can list virtual devices, boot
  one, look at it, tap, swipe, type, press keys, install an APK and launch an app (android_control),
  and the same pane shows the emulator. Without an SDK the pane says how to get one.

## [0.14.3] — 2026-11-27

### Fixed

- **Update this computer works on an installed app.** It answered "scripts/update.ps1 is missing": the
  installer carries the server, but not the script that replaces the app. It is in the installer now.
  A computer still on 0.14.2 or older updates once by hand (download the installer from the release
  page); from then on the button works.

## [0.14.2] — 2026-11-26

### Fixed

- **Switching account takes effect in the open chat too.** A chat keeps its Claude Code running for
  ten minutes after each answer, with the login it started on: after a token was revoked, that chat
  kept answering "OAuth token revoked" while new chats worked, and switching back did not help. A
  switch now ends every resting process, a turn under way ends its process when it finishes, and a
  refused login is never reused - the next message starts afresh on the account chosen now.

## [0.14.1] — 2026-11-13

### Fixed

- **A file Claude sent opens in the Browser pane too.** A mockup saved on the Desktop showed in the chat,
  and the Browser pane answered "That file is outside the project folders": the pane asks for a file
  by its path alone and cannot check the chat it came from. The app now remembers the files a session
  sent or showed, and the pane opens those exact files, on any device.

## [0.14.0] — 2026-11-13

### Added

- **Artifacts.** Claude can make a page, a React component, an SVG, a document or a diagram with
  create_artifact and change it with update_artifact; instead of an HTML file and a screenshot you get a
  card in the chat and an Artifacts panel beside it, with a title menu to switch between the session's
  artifacts, every version, Copy, Download, Open in a new tab, a read-only share link
  (`/a/<token>`, no login, "Stop sharing" revokes it) and Delete. Pages are drawn sandboxed, never on
  the app's own origin.
- **Claude knows it is inside claude-anywhere.** Every run (new, continued, a nested session, a /btw
  side chat, a scheduled task) appends the app's own instructions to Claude Code's system prompt, the
  way Claude Desktop does for its Code tab: short progress updates and a full final answer, the plan
  box, the recap card and when a question there ends the turn, artifacts instead of an HTML file and
  a screenshot, the Browser pane to check web work, SendUserFile for finished files, when work
  deserves its own session, scheduled tasks, links to files, terminal tabs and sessions, and the
  app's own controls instead of `/config`. Only the app's tools that are on are named.
- **The live line says what Claude is doing.** While Claude works, the line under the conversation
  shows Claude Code's own one-line label for the work in hand ("Listed project files") with the
  timer, and a finished group of tool calls is titled with those labels ("Listed project files,
  waited for the build"). A `[title](#terminal/<id>)` link in a message opens that terminal tab.

## [0.13.0] — 2026-11-12

### Added

- **Claude's plan works like Desktop's.** The to-do list sits at the end of the conversation with a
  check, a spinner or a dashed circle per step; finished steps fold into "N earlier steps", the title
  bar says "Step 2 of 5", and a step can be commented on in the next message. When a turn ends, a
  recap card gives a short summary and buttons for what to do next (Settings: *Summary and next
  steps*). The Tasks pane lists running and completed work with Agent, Bash and Server labels.
- **A real browser in the Browser pane.** Chrome or Edge runs on this computer and is shown live in
  the pane, so any website opens there, from a phone too, with each session's logins kept apart.
  Claude gets Desktop's browser tools - start the dev server, open, screenshot, read, click, fill,
  console and network - on the same tab you see, and asks before acting on a site outside this
  computer. Without Chrome or Edge the pane works as before (`CLAUDE_ANYWHERE_BROWSER=off` forces it).
- **The session rail.** A column beside the conversation with Environment, Context, Connectors (with
  Reconnect), Outputs, Changes with the pull request, Servers and Background tasks; right-click a
  card's header to choose which show. Pane buttons sit in the title bar, the mode, model and effort,
  and the context ring in a row under the message box.
- **Minimize and split view.** The Terminal and Browser panes shrink to a small live window you can
  move and resize. Alt+click a session, or *Open in split view*, to work in two side by side.
- **Sessions that work together.** Claude can start a task in a session of its own, which appears
  under the original in the sidebar and reports back; one session can list, read, message, stop,
  rename and archive the others. `/btw` asks a side question in a pane of its own without adding it
  to the conversation. The sidebar has sections, Group and sort, and *Load more*.
- **More of Desktop's tools for Claude**: open and close panes, open a file in your editor or the
  file manager, offer choices as buttons, ask for a secret in a masked box, read a pull request's
  checks, turn on Merge when ready and Auto-fix, list and stop terminal tabs.
- **Scheduled tasks.** *Scheduled*, next to New, runs a prompt hourly, daily, on weekdays, weekly or on
  a cron expression, on this computer, with a run history; a run missed while the app was closed runs
  at start-up. Claude can create and run them too.
- **Output styles, saved environments and Customize.** Switch the output style from the session menu
  or `/output-style`; save a session's folder, worktree choice and variables as an environment to
  start from later; Customize lists skills beside connectors and plugins.
- `↵ to send, Ctrl+↵ to queue for later` while Claude works, the `/context` card, and *Read aloud* on
  an answer.

## [0.12.1] — 2026-11-12

### Fixed

- **The server no longer runs itself out of memory on a big file.** Opening an untracked file in
  the Changes panel read it whole and copied it line by line - a crawl's output or a log of a few
  gigabytes took the server past 4 GB and down, and every running turn with it ("This turn stopped
  in the middle of a tool call"). It reads the first megabyte now; Office previews stop at 50 MB.
  The server also writes its memory and its last requests to its log if it ever holds more than
  1.5 GB, so a next time says what it was doing.
- **"This turn stopped" only when it did.** A session at work in another window - Desktop, VS Code,
  a terminal - running one long command writes nothing for minutes, and was called stopped, with a
  *Continue* that would have started a second Claude Code on it. Claude Code keeps a record of every
  running process (`~/.claude/sessions`); the app reads it, and shows *Working in another window*.

## [0.12.0] — 2026-11-10

### Added

- **The message box does what Desktop's does.** Type `/` for a menu of commands — Claude
  Code's own and the app's (`/rename`, `/usage`, `/model`, `/mcp`, `/resume`, `/rewind`) — and
  `@` to mention a file of the project, found as you type. A message that starts with `!` runs
  as a shell command in the session's folder, and its output goes with your next message.
  Ctrl/Cmd+U attaches files, up to 20 pictures a message; a staged picture opens an editor to
  draw on it (pen, boxes, arrows, text, colours) before it is sent; a microphone dictates where
  the browser can; number keys answer Claude's question card.
- **Attach as context.** Select text in the conversation, a file in the Files pane, lines of a
  file, a line of a diff or the terminal's selection, and it rides along with the next message
  as a chip above the box — hover it to see exactly what will be sent.
- **Queued messages have controls.** A message waiting behind the turn can be edited, sent now,
  removed or dragged into another order, and several collapse into one stack. A message sent
  while the plan's limit is reached waits above the box and goes by itself when the limit
  resets.
- **Rewind restores files too.** *Rewind to here* shows which files would change, and rewinds
  the conversation, the code, or both; *Redo rewind* undoes it once. Esc Esc rewinds the last
  message. A message you sent in this visit can be rewound without reloading the page.
- **A turn cut short by sleep picks itself up** when it is safe to; the *Continue* banner is
  left for when it is not.
- **The Files pane is an editor.** A tree beside tabs, fuzzy find by name, `?` to search the
  contents, Ctrl/Cmd+F in a file, dotfiles shown. Files open editable, with auto save; a file
  that changed on disk since you opened it is not overwritten. A + beside a line (or a
  selection) adds a comment that goes with the next message. Word, Excel and PowerPoint files
  preview. An open file refreshes when Claude changes it. *Open in editor* hands a file to VS
  Code, and a `#L5-L20` link in an answer opens the file at those lines.
- **Review comments on a diff** in the Changes panel, sent with the next message, folding away
  once resolved.
- **A terminal pane.** Tabs that show when a command is running, ask before closing one that
  is, and keep a crashed shell's output with *Restart*; Minimize; Copy, Paste and *Attach
  selection as context*; Ctrl+\`; *Open in terminal* on a folder. Claude can open a terminal
  tab itself and run a command there (which asks first).
- **Plans, as Desktop shows them.** When Claude asks to leave plan mode, the plan is a card of its
  own with Desktop's three answers - auto-accept edits, ask before edits, keep planning with
  feedback - and comments on a selection of the plan. While Claude works, its to-do list stays
  above the box, ticked and struck through as it goes.
- **Claude can leave you more than text**: a recap with buttons for the next steps, chapters to
  jump between in a long session, a suggested task to start apart, and a status for the session -
  blocked, ready for review, done - shown in the sidebar (a switch in Settings).
- **Transcript view**: Normal, Thinking or Verbose, from the session menu, with a default in
  Settings. **Math** renders. **API keys and tokens are masked** with an eye to reveal them.
- **Right-click a message** for Copy, Copy as Markdown, Copy link (opens the session at that
  message), Attach as context and Pin as chapter; code blocks get a Copy button and triple-click
  selects one whole; pictures copy and save. **Ctrl/Cmd+F finds in the session**, older pages too.
- **Git from the app.** Commit and push, Commit as WIP and Create draft PR from the Changes panel;
  Mark ready for review and Confirm merge in the PR menu, beside *Merge when ready*, **Auto-fix**
  (Claude is woken to fix failing checks, conflicts and review comments) and auto-archive when the
  PR merges or closes. Related and stacked PRs show together.
- **A session in a worktree of its own**, named from your first message, with its progress and a
  Stop while it is made, `.worktreeinclude` files (an `.env`) copied in, and the worktree removed
  when the session is archived. *Open in editor* opens the session's folder.

### Fixed

- **Pictures and files show on every device.** A picture or file outside the folders sessions work
  in - saved to Downloads, sent from the Desktop - was refused by the server, and anything in a
  hidden folder failed outright, which is every file of a "No folder" chat
  (`~/.claude-anywhere/chats`). A file is now served when its own session names it, and a
  brand-new session's folder is found at once rather than after 15 seconds.
- **A merge can no longer silently switch styles or features off.** A lost brace once disabled
  every style after it, and two page functions with one name made the Browser's × stop closing
  tabs; `npm test` checks for both.
- **A page from the Files tree opens in the Browser**, and `/clear` typed out runs on Enter.

### Changed

- **CI walks the app on three runners**, and every suite runs even after one fails.
- **The Mac installer carries the terminal for both chips.**

## [0.11.0] — 2026-11-07

### Added

- **Fast mode**, as Claude has it: a switch at the foot of the model menu for a model that
  offers it (Opus 5.5 does), *Fast* on the chip while it is on, and remembered per session
  like effort. It reaches Claude Code the one way an SDK session can ask for it, and when it
  cannot serve - no usage credits, a provider in between, an organisation that has it off -
  the chat says so in Claude's words instead of the chip promising a speed the turn did not get.
- **Stop gives back what you typed mid-turn.** A message written while Claude works goes into
  Claude Code at once, so after a Stop it ran anyway, as a turn of its own. Now Stop takes it
  back, the dashed bubble goes, and its words return to the box - as Esc does in the CLI.
- **A question from Claude can go unanswered without being a refusal.** *Skip* used to deny
  the tool, which Claude reads as "no"; now it hears the question was skipped and goes on.
  Writing in the chat while a question is open is the answer, as in Desktop: the card closes
  as *Answered in the chat* and Claude reads the message next.
- **/clear follows Claude Code into its new session.** The page used to stay on the old one
  while the conversation went on in another transcript.
- **The sign-in on this computer is said before it ends.** Claude Code now reports when a
  claude.ai login stops for good; three days ahead the strip above the composer says so,
  because renewing it takes the computer itself (`claude login`), not a phone.

### Changed

- **Claude Code 2.1.319** (Agent SDK 0.3.319), from 2.1.280. The daily job had a branch
  ready for each version since October but could not open the pull request (the repository
  does not let GitHub Actions do that), so the app stayed on September's Claude Code.
- **A background command may be given a day.** Since 2.1.285 Claude Code stops a background
  command at its `timeout` - 30 minutes unless Claude asks for more - in every session but
  Desktop's and VS Code's. The ceiling it may ask for is now a day (`BASH_MAX_TIMEOUT_MS`, unless
  set on the computer), so a dev server for the Browser or a long render can be kept when the
  work needs it; one stopped at its limit says so in the Tasks panel.
- **A "No folder" chat has a folder of its own.** It ran from the home directory, as
  Desktop's do, and everything Claude made there - a page, a CSV, a script - was left in
  the home folder with no way to tell which chat it came from. Each one now works in
  `~/.claude-anywhere/chats/<session id>/` (`CLAUDE_ANYWHERE_CHATS_DIR` moves it): the id
  is chosen before the session starts and handed to the SDK, so folder and session share a
  name. In the sidebar they are one group, *Chats*; the folder chip says *Chats* inside one,
  and New goes back to the folder that was picked rather than into that chat's.

### Fixed

- **A failed turn says what failed.** Every error used to read "Something went wrong.": the
  words are in `errors`, not `result`, on an error result. A Claude Code too old for the
  session offers *Update Claude Code*, and a turn you stopped shows no error at all - the
  Stop was the point.
- **Claude Code's own notices reach the chat** - a hook's reason for blocking a turn, a
  warning - which were all dropped (they are `content`, not `message`). A full disk that cost
  the transcript lines is said too.
- **Ultracode reaches a turn that starts Claude Code.** It was only applied to a session
  already running; picked first and then sent, it was left behind. A session's own Ultracode
  was saved and never read back, so opening the session forgot it.
- **The usage check after each turn no longer reads a week of transcripts** for advice the
  app does not show.
- **Settings › Claude Code's test waits for the app**, not for the "…" the account line starts
  with, which a slower machine clicked through.
- **A file Claude sends opens, whatever it is.** Anything that was not a picture or a
  recording linked to `/api/file`, which serves pictures only, so a sent `.html` opened to
  "Not an image on this PC". Each is now a card saying what it is, and a click opens it the
  way it reads: a page or a PDF in the Browser, Markdown rendered (with *Source*), CSV as a
  table, JSON indented, code as code, a recording playing - and *Download* for all of it,
  including what cannot be shown. `/api/file` hands those out as downloads only, so a page
  never runs on the app's own origin.

## [0.10.5] — 2026-10-02

## [0.10.4] — 2026-10-02

## [0.10.3] — 2026-09-30

## [0.10.2] — 2026-09-29

## [0.10.1] — 2026-09-27

## [0.10.0] — 2026-09-26

### Added

- **Remote access has a proper lock.** *Settings → Remote access* sets the app password
  from the app (kept as an scrypt hash; `REMOTE_PASSWORD` in `.env` still works and wins),
  lists every device signed in with it — each with a token of its own, revocable on its
  own — and shows recent wrong guesses. Five wrong passwords lock that address out for a
  minute, then longer, with a ceiling across all addresses for a guesser behind a proxy.
  Changing the password from a browser signs every other device out and needs the current
  one; the desktop app itself never asks for it, and sets or removes it directly (it opens
  its own server with a local key, `data/local.key`). The token phones and the shell
  derive from a saved password keeps working.
- **Remote access is a switch, and it starts off.** Until it is turned on — which needs an
  app password — only this computer can use the app: another device, a tunnel or a proxy
  gets a page saying remote access is off. Removing the password turns it off. A password
  already in `.env` keeps it on, so nobody is cut off by the update.

## [0.9.5] — 2026-09-25

### Changed

- **The installer brings its own Node.** The app used to open on "Install Node 20 or
  newer" when there was none on `PATH`; now Node 22 ships inside it (`server/runtime/`)
  and the shell runs that one, falling back to a Node on `PATH` only for a build without
  it. On the Mac it is one binary for both chips, like the app.

## [0.9.4] — 2026-09-23

## [0.9.3] — 2026-09-22

## [0.9.2] — 2026-09-22

## [0.9.1] — 2026-09-20

## [0.9.0] — 2026-09-20

### Added

- **Effort is a chip beside the model now, with Claude's slider behind it.** It was a row
  of five buttons inside the model menu. Press *High* and a panel opens: *Faster* on the
  left, *Smarter* on the right, a stop for each level the model actually takes, and a knob
  that travels to the one you pick — by drag, click or arrow key. Above Max sits
  **Ultracode** for a model that takes Extra: xhigh effort plus standing workflow
  orchestration, which is a flag of its own in the CLI and now has a place to be turned on.
  A model with no effort levels has no chip at all.
- **The version is where you can see it**: the sidebar footer says which computer *and*
  which build (`This computer · DESKTOP-JAG2O5O · 0.8.1`), and every row of *Which
  computer?* names the build that machine is on — so "which one is behind" is something
  you can read rather than guess.
- **Check for updates on demand**: in the command palette, and in the tray menu, which
  answers with a notification whether the window is open or not.

### Fixed

- **A new release could go unnoticed for the better part of an hour.** The answer from
  GitHub was kept for an hour, and a check landing five minutes before a release then said
  "up to date" for another fifty-five — which is exactly what happened: 0.8.1 published at
  04:20, the check had run at 04:15. The app asks when it opens, when you ask it to, and
  otherwise at most every five minutes: twelve calls an hour against a limit of sixty,
  shared by every device on that server.
- **Update DESKTOP-… installed, then left no window.** The installer hands off to a second
  stage and returns, so the script started the app on that signal — into a binary that was
  still being written, which opened and died. It now waits for the file on disk to change,
  says which version replaced which, and tries once more if the window does not come up.

## [0.8.1] — 2026-09-20

### Fixed

- **Dropping a file on the Mac app did nothing.** Tauri handles dropped files
  itself unless told not to, and that swallows the `drop` event before the page
  sees it — and the page is where a dropped file becomes an attachment. The window
  is built with `disable_drag_drop_handler()` now, so drag and drop is the
  ordinary HTML5 kind, the same path a browser takes.
- **Rebuild app is offered only when it can do anything.** It compiles into
  `src-tauri/target` and starts what it finds there, so pressing it while an
  installed release is running spent three minutes and changed nothing: the second
  binary started and single-instance closed it again. The button now appears only
  when the running window *is* the checkout's build, and the banner stops pushing
  it at installed apps. In their place the panel says what is true — shell changes
  here arrive in the next release — and *Update DESKTOP-…* is the button that acts.

## [0.8.0] — 2026-09-20

### Added

- **The update banner knows which app it is talking about.** Two can be out of date
  at once and they are different files on different machines: the app in your hands,
  and the app on the computer the window is showing. From a Mac driving the PC, one
  *Download* button handed you the PC's Windows installer. Now the panel offers
  **Download for this Mac** — the file for the device you are actually holding — and
  **Update DESKTOP-…**, which tells that computer to fetch its own installer, close
  its window, install and come back, with the progress streaming into the panel. A
  phone gets the second one only: there is nothing on a phone to install. Refused
  while Claude is working, because the app has to close to be replaced.
- **The README shows the app as it is now**, with the computer list and the model
  menu in it.

## [0.7.1] — 2026-09-20

### Fixed

- **A Mac pointed at another computer showed a white window and nothing else.**
  macOS blocks plain `http` in web content unless the app's bundle says otherwise,
  and Tauri writes no such exception — so `http://100.x.y.z:7777` loaded nothing,
  silently, with no error anywhere and no way back but the menu bar. The bundle now
  carries `NSAllowsArbitraryLoadsInWebContent`: every address this app opens is a
  computer of your own, named by IP, which cannot have a certificate.
- **A computer that will not load never strands the window again.** Before it moves,
  the shell asks that computer whether it is there — *"Switched off is not answering
  — nothing answered at http://…"* appears in the list instead of a blank window.
  And if the address answers but its page never arrives, the window comes back to
  the list by itself after fifteen seconds and says so, with every computer still
  one click away. That was the state the Mac was left in: stuck, then white, then
  white again on every start.
- **The window no longer freezes while it waits for another computer.** A Tauri
  command that is not `async` runs on the main thread, so asking a machine whether
  it is there held the whole window still, with the button stuck on *Opening…* — the
  exact state that check was written to explain. Switching computers, listing them
  and testing one all run off the main thread now, and a connection gets three
  seconds rather than the twenty Windows spends retrying a packet nobody answers.

## [0.7.0] — 2026-09-20

### Added

- **The app tells you what to type on your other device.** *Which computer?* now
  shows the addresses this computer can be reached at — the Tailscale one first,
  because it works from anywhere, then the network one, with a virtual adapter
  (Hyper-V, WSL) dimmed since nothing else can reach it. Click one to copy it. If
  the server is listening on this machine only, it says that instead of showing
  addresses that cannot work, and if there is no app password it says that too:
  anyone who can reach the address can use Claude here.

### Fixed

- **Opening the computer picker blanked the window.** Its URL was read off the
  window straight after building it, which is before there is one — so
  `about:blank` was saved, and *Add or edit computers…* navigated there: a white,
  dead window that looks exactly like a crash. The address is taken when a page has
  actually loaded now, and if it was never taken the platform's own origin is used
  rather than whatever was in the box.
- **A computer that cannot run a server of its own now says which one it wants
  instead of quitting.** A Mac bought into this app purely as a window onto the PC
  has no Node, so starting a local server fails — and the app showed "Claude
  Anywhere could not start" and exited, with no way to reach the list of computers.
  The reason appears on the picker page instead, above the box where you add the
  machine that *can* run it.
- **The example address in the picker was a real one.** It was the Tailscale
  address of the computer this was written on, shipped to everyone who installed
  the app.
- **The picker could not read or save anything.** `http://*` in the new capability
  also matches `http://tauri.localhost`, which is the app's own page on Windows —
  and a page that matches a remote rule keeps only the commands that rule grants.
  The picker therefore lost every command it exists to call and sat on "Loading…".
  It is named explicitly now, and it is the only page allowed near the list, which
  holds the app password of every computer on it.

## [0.6.0] — 2026-09-19

### Added

- **"Which computer?" — the question the window now answers before "which
  account?".** The sidebar names the machine that is answering instead of calling
  it *This computer* whatever it is, a chip appears beside the session title when
  that machine is not this one, and clicking either opens a list of every computer
  you have added: what each one is called, its host name, which Claude account it
  is signed in with, how many turns are running on it, and **Open** to point the
  window at it. A computer that is switched off says so rather than being missing.
  The account dialog is about one named computer now — *Claude Code login on
  DESKTOP-JAG2O5O* — with *Another computer…* as the way out, and the login screen
  offers the same list, since "wrong password for the machine you just chose" used
  to be a dead end with only the tray icon as an exit.
- **One password, set once.** Adding a computer starts with this one's app
  password already filled in, so the usual case is a name and an address.

### Fixed

- **A computer whose password is still `change-me` can be reached at all.** The
  server treats that word as "no password", but the shell hashed it literally, so
  every request to such a machine came back as *the password does not match* — and
  in the new list, as *Not answering*.
- **`connections.json` with a byte-order mark no longer empties your list.** Open
  it in Notepad, save, and serde refused the file: every computer silently
  disappeared.

## [0.5.0] — 2026-09-19

### Added

- **Every merge to `main` becomes a release you can download.** CI goes green and
  the Release workflow works out the next version from the changelog, writes it
  into all four files that carry one, tags it, builds the Windows, macOS and Linux
  installers on their own runners and publishes them — no draft left waiting, no
  installer built on somebody's laptop. A merge that only touched docs is not a
  release, and `[skip release]` in the merged commit's subject stops one outright.
- **The app says which build it is, and when there is a newer one.** *Connectors &
  plugins → App* now reads `Claude Anywhere 0.4.0 · commit adf0332 · built 2 h
  ago`, and a banner offers a published release the moment one is newer than what
  you are running: *Claude Anywhere 0.5.0 is available · you have 0.4.0 · 14 MB*,
  with a Download button that opens the file for your platform. The check is one
  read of the public Releases page, once an hour, shared by every device pointed at
  this server — `CLAUDE_ANYWHERE_UPDATE_CHECK=off` in `.env` turns it off. Nothing
  installs itself; a turn in flight is not something to replace an app under.

### Fixed

- **The model menu and its effort levels are Claude's, not a list we kept here.**
  Four models were hard-coded with hand-written names, and effort was offered as
  Auto / Low / Medium / High for every one of them. The CLI's own answer is what
  the menu draws now — the same rows Claude Code shows this account, with its
  descriptions and prices, the *Default (recommended)* row included — and effort is
  the model's own: **Low, Medium, High** (the default), **Extra, Max**, with Claude's
  warning on Max. Haiku has no effort levels and now shows none; a level the new
  model does not take goes back to the default instead of travelling along unused.
  A saved `claude-sonnet-5` is recognised as the CLI's `sonnet` row, so nothing on
  your device has to be picked again.
- **Restart server works after a rebuild — which is when you need it.** A rebuild
  leaves the running server up on purpose so the turn in flight survives, and the
  app that comes back adopts it instead of starting one of its own. The shell kept
  no way to start a server it had not started, and its watchdog gave up the moment
  it saw an adopted one, so *Restart server* told the server to exit and nothing
  ever put one back: the window sat on "Restarting the server…" until the app was
  quit and opened again — the exact thing the rebuild had just told you to press.
  The shell now remembers how to start a server either way, and watches the port
  rather than only a process handle it may not hold, so one that goes away is back
  in about two seconds.
- **An answered question stops being a form.** The options stayed on screen and
  stayed clickable after you had answered, so the card looked like it had not
  taken. It collapses now: the question, what you chose underneath it, and nothing
  left to press. Answering from another device collapses it here too.
- **Opening a session lands at the end of the chat, not in the middle of it.** The
  bars under the thread arrive after it is drawn — the branch, a running task, the
  update banner — and each one shrinks the window without moving the scroll, which
  on a phone left the last messages 180 to 240 pixels below the fold. The view now
  stays pinned while the page settles, and lets go the moment you scroll away.
- **A question from Claude is a question, not a permission.** `AskUserQuestion`
  arrived as a bare "Claude wants to use AskUserQuestion" with "(no summary)" and
  an Allow button, which meant answering something you were never shown. The card
  now carries the question, its options with their descriptions, and a box for an
  answer that is not on the list; what you pick rides back on the tool’s own
  `answers` field. Multiple questions and multi-select are handled, and the same
  request arriving twice after a reconnect no longer draws two cards.
- **A transcript reads the same here as it does in Claude Desktop.** A file path
  written as inline code is now a link you can click, and a bare file name stays
  plain code: Desktop links `out/clip.mp4` and leaves `check.py` alone, and the
  separator is all there is to the rule. Clicking a picture or a clip opens it
  over the page; anything else opens in the Files panel. A path merely mentioned
  no longer grows a video player underneath the message — which is what made the
  same session look so different in the two apps — and the harness’s own task
  notices are hidden here as they are there.

## [0.4.0] — 2026-09-19

### Added

- **Releases are cut and built on GitHub.** Actions → *Cut a release* takes a
  version, sets it everywhere, moves the changelog under it, tags and pushes;
  the tag builds Windows, both Macs and Linux into one draft whose notes are
  that version’s changelog section. Nothing is published from a laptop.
- **One app, either computer.** The window shows one machine at a time, and which
  one is now a choice: run Claude on this computer, or point the window at
  another that is running Claude Anywhere and drive that one instead. Its
  sessions, its files, its dev servers, its worktrees. There is no separate
  client: the page always comes from the machine that is answering, so a Mac
  used only as a window onto a PC never starts a server and does not need Node.
  Computers are added in the app, switched from the tray, and remembered.
- **Deleting a session puts it aside instead of destroying it.** The transcript
  moves to a trash folder and *Deleted sessions* in the funnel menu puts it back;
  only emptying the trash removes anything. The confirmation now names what is
  about to go and which projects it spans, and a Shift+click range stays inside
  the project it started in rather than sweeping across all of them.
- **Make a folder from the folder picker.** Typing a path that is not there yet
  offers to create it, and a *New folder* button makes one inside the folder you
  are looking at, so starting a new project no longer means creating its folder
  somewhere else first.
- **Several sessions at once.** Shift+click picks a range in the sidebar,
  Ctrl/Cmd+click adds or removes one, and on the phone "Select" in the
  long-press menu turns taps into picks. A bar above the list pins, archives or
  deletes them together (Delete asks once), the right-click menu on a picked row
  acts on all of them, and dragging one picked row moves the whole block within
  its project. Escape clears the pick.
- **Group, sort and filter the session list.** The funnel in the sidebar groups
  by project (your own dragged order, still the default), by date, or by
  activity; sorts manually, by most recent or by name; and can show archived
  sessions alongside the rest. Drag-and-drop belongs to the manual project
  order, so it switches off in the other views instead of quietly doing nothing.
- **Search inside transcripts.** The magnifier still filters titles as you type;
  **Search inside** also reads every transcript on this computer, newest first,
  under a time budget, and says if it ran out of time before the oldest ones.
  Matching sessions show the number of hits and the first one in context.
- **A file browser.** The session menu opens the folder Claude is working in:
  folders, files with sizes, text as text and images as images. Read-only, and
  only inside a folder some session has worked in.
- **Per-session git worktrees.** Make a second checkout of the repository on its
  own branch, beside the repository rather than inside it, and start a session
  there. Removing one leaves the branch alone and refuses while a turn is
  running in it.
- **The pull request for this branch, watched.** Its number, whether the checks
  pass, whether a review asked for changes, whether auto-merge is on — with the
  failing checks each linked to their run, the latest review comments, and a
  switch for *merge when the checks pass*. All of it from the `gh` CLI already
  signed in on this machine; the app holds no GitHub token.
- **Keep this computer awake**, off, while Claude is working, or always. The
  middle one means a long turn started from your phone does not die because the
  PC went to sleep, and the machine sleeps again the moment the turn ends.
- **A command palette and shortcuts.** Ctrl/Cmd+K lists everything the app can
  do, and the sessions themselves, so one box both runs a thing and goes to a
  chat. Ctrl/Cmd+F searches, Ctrl/Cmd+B shows or hides the list, Ctrl/Cmd+N
  starts a session.
- **macOS and Linux builds of the native window.** The shell finds Node where
  those machines actually keep it, keeps the system title bar instead of drawing
  its own, and is built and released for both alongside Windows. They are not
  signed yet, so the first launch needs right-click → Open.
- **The sidebar and the right-hand panels can be dragged wider or narrower.**
  A handle on the sidebar's inner edge and on the inner edge of the Tasks,
  Changes and Preview panels; double-click puts the default back. Remembered
  per device. The phone layout is unchanged.
- **Preview panel.** Whatever the project's dev server is serving, shown inside
  the app and therefore on your phone, which cannot reach the PC's localhost by
  itself. Ports are discovered with the process behind them; everything is
  proxied through the app's own origin so relative and absolute URLs, redirects
  and the hot-reload socket keep working, and frame-busting headers are dropped.
  Localhost only, by construction.

### Fixed

- **The preview panel is a browser now, and its list is useful.** Its server
  picker was a menu that opened upward from the very top of the window, so it
  was drawn off-screen and could not be read at all; and it listed every
  listening port on the machine, which on Windows is thirty of them, so it
  opened on a GPU monitor's web interface instead of the project. Each port is
  now asked once whether it actually serves a page, and the ones that do are
  grouped into the servers behind your projects and the other pages on the
  machine, each labelled with the page's own title. In place of the port chip
  and path box there is a browser bar: back, forward, reload, home and an
  address you can type into.
- **Links inside a previewed page stay in the preview.** A page served at
  `/preview/5173/` that linked to `/about` navigated the frame to this app's
  own `/about`, and the hop after that had nothing left to go on, so the panel
  filled with the app itself. Pages are now rewritten as they pass through:
  links, forms, assets, `history.pushState` and the hot-reload socket all keep
  the preview in front of them. A page that asked for no referer, which used to
  come back blank because its scripts were answered with this app's HTML, works
  too.
- **Opening two sessions in a row could show one under the other's name.**
  Opening a session fetches and renders its whole transcript, which takes
  seconds for a big one; opening another before that finished let the slow one
  land last, so the header, the messages and the live stream belonged to the
  first session while the sidebar and the address bar said the second, and a
  message typed there went to the second. A load now gives up as soon as a newer
  open has started, and a stream never writes into another session's thread.
- **The session list no longer jumps to the top** every time it refreshes.
- **Images in a session open full size again.** They called `window.open`,
  which does nothing inside the app's WebView, so tapping one left it sitting
  there; markdown images had no handler at all. All of them now open in a
  lightbox that scales a small image up to fit (never past 3x), shows it at its
  own size on a second tap, and closes on Escape or a tap outside.
- **The app's own `PORT` no longer leaks into what Claude runs.** A session that
  started a dev server inherited `PORT=7777` and `HOST=0.0.0.0` from the app, so
  the project's dev server took the app's port while the app was closed for a
  rebuild — and the phone's bookmark stopped working. Our variables are stripped
  from the environment Claude Code is given.
- **Rebuild app could never finish, and the reason had no name.** On the GNU
  toolchain tauri-build copies `WebView2Loader.dll` into `target/release` on
  every build; the running app has that DLL loaded, and so does every
  `msedgewebview2.exe` it spawned, which outlive their host by a few seconds.
  Overwriting a loaded DLL is `os error 32`, which tauri-build reports without
  a path — so every build after closing the window failed on a file nobody
  could identify. The rebuild now waits for that file to be writable, and ends
  the leftover webview processes if they are the ones still holding it.
- **A build that worked was announced as a failure.** `Start-Process -PassThru`
  leaves `ExitCode` empty until the process has been waited on, so the script
  read nothing and assumed the worst — while the installer it had just produced
  sat on disk.
- **Rebuild app never started anything.** The server spawned its script with
  `detached: true`, and a detached PowerShell child on Windows gets no console
  and exits immediately, silently — so the panel sat on an empty log, which the
  client rendered as "Waiting…". It is now started through a short-lived
  launcher that hands the script to `Start-Process`, so it both starts and
  outlives the window it closes.
- The App panel says when a rebuild log is from, instead of showing a finished
  log from an hour ago as if it had just happened.
- **Rebuild now waits for the window to actually exit** before compiling, and
  starts whatever binary the build produced instead of a hard-coded name — the
  rename made that name wrong, so a failed build left no window at all. A build
  that fails on a locked file (os error 32, a leftover from the compile before
  it) clears that crate's build directory and goes again once.
- **Restart server queues instead of refusing** while Claude is working: the
  server exits the moment the last turn ends and the window reloads itself. It
  used to answer 409 and leave the update banner up with nothing to press.
- The page retries for 45 seconds while the server is coming back, instead of
  showing "fetch failed" until the whole app was closed and reopened.

## [0.3.0] — 2026-09-18

First public release. The project is called **Claude Anywhere** from this
version; it was `claude-remote` while it was a personal tool. An installation
from before the rename keeps working: the server still accepts the old
`CLAUDE_REMOTE_*` variables and the token they produced, and the app copies its
settings across.

### Added

- **Tasks panel.** Every command, subagent and workflow a turn runs is listed
  with its elapsed time, tool uses, tokens, live output and its own Stop. A
  foreground task can be sent to the background (the CLI's Ctrl+B), and the
  session's process stays alive until background work finishes.
- **Changes panel.** Every file that differs from `HEAD` in the session's
  folder, with per-file counts and a diff with old and new line numbers.
- **Rewind to here** on any earlier message: a fork of the session up to just
  before it, with that message back in the composer.
- **Attention dots** in the sidebar — waiting for approval, failed, or finished
  while you were elsewhere — with *Mark as read* / *Mark as unread*. The unread
  mark survives a restart.
- **A sidebar order that stays put**, changed only by drag and drop (or *Move
  up* / *Move down* on a phone) and shared across devices.
- **The app's own title bar**: no Windows frame, minimise / maximise / close
  drawn by the page, the header row drags the window.

### Changed

- A message typed while Claude works is handed to Claude Code immediately, so
  it is read at the next tool boundary instead of after the whole turn.
- Connectors and plugins moved from the header into the composer's **+** menu,
  where Claude Desktop keeps them.
- *Rebuild app* closes the window, compiles, and opens it again, instead of
  waiting for Claude to be idle first — which never happened when the person
  pressing the button was mid-turn in the app itself. The chat keeps running
  throughout, because the server is a separate process.

### Fixed

- The in-process MCP server is built per run; sharing one instance made the
  second live session report the `claude-anywhere` connector as failed.
- Static files are served `Cache-Control: no-cache`; WebView2 was serving the
  page it first loaded, so restarts looked like they had done nothing.
- Opening a session created a second earlier returned 404 before its transcript
  existed on disk.
- Header icons no longer stack when the window is narrow.
- Untracked files counted one line too many in the diff totals.

## [0.2.0] — 2026-09-17

### Added

- Native Windows shell (Tauri 2 + WebView2) replacing an Electron prototype:
  tray icon, start with Windows, system notifications, a phone-connection
  dialog.
- Account switching between this computer's `claude login` and a pasted token.
- Connectors & plugins panel with per-server switches, and plan usage.
- Model, permission mode and effort remembered per session and changeable
  mid-turn.
- Update banner with *Restart server* and *Rebuild app*, both usable from a
  phone.
- Images: attach, paste and drop; media in answers plays inline; `SendUserFile`
  cards.
- Phone layout: one-row top bar, long-press menus as sheets, Add to Home
  Screen.

### Fixed

- Restarts no longer kill a running turn: a busy server stays up and the next
  app instance adopts it.

## [0.1.0] — 2026-09-17

- First working version: list, read and continue local Claude Code sessions
  from a browser, with live streaming, permission prompts and a new-session
  flow.

[Unreleased]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.16.2...HEAD
[0.16.2]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.16.1...v0.16.2
[0.16.1]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.16.0...v0.16.1
[0.16.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.15.4...v0.16.0
[0.15.4]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.15.3...v0.15.4
[0.15.3]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.15.2...v0.15.3
[0.15.2]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.15.1...v0.15.2
[0.15.1]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.15.0...v0.15.1
[0.15.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.14.3...v0.15.0
[0.14.3]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.14.2...v0.14.3
[0.14.2]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.14.1...v0.14.2
[0.14.1]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.14.0...v0.14.1
[0.14.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.12.1...v0.13.0
[0.12.1]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.10.5...v0.11.0
[0.10.5]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.10.4...v0.10.5
[0.10.4]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.10.3...v0.10.4
[0.10.3]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.10.2...v0.10.3
[0.10.2]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.9.5...v0.10.0
[0.9.5]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.9.4...v0.9.5
[0.9.4]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.9.3...v0.9.4
[0.9.3]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/aryasadeghy/claude-anywhere/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/aryasadeghy/claude-anywhere/releases/tag/v0.3.0
[0.2.0]: https://github.com/aryasadeghy/claude-anywhere/releases/tag/v0.2.0
[0.1.0]: https://github.com/aryasadeghy/claude-anywhere/releases/tag/v0.1.0
