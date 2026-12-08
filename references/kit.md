# The UI kit

The kit in `film/` draws the GitHub Copilot desktop app on a Windows 11 desktop, measured from
the real app (within about 1 px of the screenshots). Read the module before drawing anything: the
screen you need is probably here or in `examples/`.

## A different app

Only the kit is about one app. Everything else is the engine and works unchanged:
`motion.mjs`, `camera.mjs`, `input.mjs` (pointer, clicks, typing), `timeline.mjs`, `said.mjs`,
`graphics.mjs` (title cards and charts), `film.js`, and the render, compose, preview, caption
and sound tools.

To make a kit for another app:

1. Keep the DOM helpers and `loadAssets` in `kit.mjs`. Replace its sizes, colors and names with
   the new app's, measured as in "Adding a screen that is not here" below.
2. Write one module per surface in place of `app.mjs` and `session.mjs` (the window and its
   navigation, each page, each menu or dialog). Every builder takes its text as arguments and
   returns the nodes a scene poses. Keep `buildStage`, `buildCursor` and `film(stage, shot)` from
   `app.mjs`: the desktop, the pointer and the camera transform are not about the app.
3. Keep `windows.mjs` if the app is shown on a Windows desktop. For a web app, the "window" is a
   browser frame or the page alone; for a phone app, a device frame on a plain board.
4. Swap `assets/` (icon, wallpaper, fonts, logos) for the new app's.
5. Build the first screen, compare it with its screenshot until it is within 2 px, then build
   the rest.

The scenes in `examples/` then serve as choreography to copy (how a menu opens, how typing is
paced, where the camera goes), not as screens.

When the app's interface is a web page and its source is at hand, do not redraw it at all: run
its own render code in frames, one per state. `examples/web-frontend-kit/` is that kit.

## What is where

| Module | Draws |
| --- | --- |
| `kit.mjs` | Sizes (`DW`, `DH`, `WIN`, `W`, `H`), the app's colors, **the model list, every model name and `DEFAULT_MODEL`** (the model the app is on), DOM helpers (`h`, `place`, `label`, `value`, `icon`, `logo`, `image`, `rect`, `inside`, `mix`), `loadAssets(icons, pictures)`, `imagesDecoded()` |
| `app.mjs` | The desktop, the window and sidebar, the home page and composer, the model picker (menu, Auto switch and levels, model list, details card), a Windows toast, the arrow and I-beam pointers, popup motion, and `film(stage, shot)` |
| `cli.mjs` | The Copilot CLI in Windows Terminal, measured from a screenshot: the tab strip, the Current / Sessions / Issues / Pull requests / Gists tabs, the banner with the mascot, the Run on line, the input bar and an idle footer with `DEFAULT_CHIP`. `buildCli(parent, { x, y, scale })` returns `content` (rows go here), `typed`, `caret` and `scroll(v)`. Load `CLI_ICONS` first. |
| `home.mjs` | The app's home page with no sidebar (the mark, the composer, the Computer / Chat / model / Autopilot row and three suggestions), measured from a screenshot, for small panels. `buildAppHome(parent, { x, y, scale })`. Load `HOME_ICONS` first. |
| `session.mjs` | The session page: header, composer with stop button, and the timeline (tool rows, model changes, sub agents, user bubbles, streamed markdown replies, the working spinner, auto scroll) |
| `automations.mjs` | A populated Automations gallery with source filters, automation cards and recent runs. Source-informed layout, not yet screenshot-matched. New running entries preserve previous completed runs. |
| `automation-dialog.mjs` | A source-informed creation dialog and reusable menus, including multi-select check marks. Local and cloud controls share a stable footer. |
| `automation-run.mjs` | A source-informed cloud run conversation, revision, narrow timeline lane, and sidebar status badges. Run steps and counts are passed in, not built into the screen. |
| `windows.mjs` | The Windows 11 taskbar that slides up, and the quick settings flyout (Wi-Fi, Bluetooth, Airplane mode) |
| `edge.mjs` | Microsoft Edge on Windows 11 (light): one tab, toolbar and address bar, drawn, not screenshot-matched. `buildEdge(parent, { x, y, w, h })`, then `pose({ title, url, focus, selected, closing })` each frame; the page inside is the caller's, built into the returned `view`. Load `EDGE_ICONS`. |
| `minimize.mjs` | The app minimizing to its taskbar button and coming back, drawn. `buildMinimize(win)` and `poseMinimize(...)` (the button lights, the window shrinks away), `poseRestore(...)` (it grows back). |
| `mesh-dots.mjs` | The app's image generation placeholder ("Organic Bloom"), ported from its source and stepped once at build, so a frame depends only on t. `buildMeshDots(parent, { w, h, seed, ink, seconds, lead, size })`, then `pose(t)`. `litAt(t)` scores a seed. |
| `imagegen.mjs` | A generated image in the thread, from source: `buildImageRow(tl, { src, start, land, seed })` (the shimmering label, the dots, the crossfade) and `buildImageGroup(tl, { srcs, start, times })` (several at once: one shared placeholder and pictures that arrive one by one). Load `IMAGE_ICONS`. |
| `preview-dialog.mjs` | The full-size image preview, from source: the app's fit, Previous and Next, the zoom pill, the growth from the thumbnail and the double click zoom. `buildPreview(pops, { srcs, natural })`, then `pose(t, { from, open, shut, index, over, zoom })`. Load `PREVIEW_ICONS`. |
| `browser-panel.mjs` | The app's browser panel, from source, with a live HTML page in an iframe. `await buildBrowserPanel(parent, { x, y, w, h, url, title, src })`, then `pose({ scroll, over })`. Load `BROWSER_ICONS`. |
| `settings.mjs` | The Settings dialog on its Sessions page, with the app's nav and words, down to the "Made with AI" switch and the rows under it. The page scrolls: `buildSettings(win, { handle })`, then `setScroll(y)` and `setSwitch(u)`, with `toggleAt(y)` for where the switch is at a scroll. Load `SETTINGS_ICONS`. |
| `graphics.mjs` | A dark GitHub board for title cards and charts: Mona Sans, grain, glow, SVG helpers, `arrive()` |
| `card.mjs` | Title and end cards from data: `card(name, { blocks })` is the whole scene (see `references/scenes.md`). Blocks are `{ app }`, `{ words }`, `{ setting }` and `{ automation }` (an automation as a card that shows running, then what it did); any block takes `move: { at, dy, dur }` to slide down or up from `at`. |
| `slide.mjs` | A slide set like a title card: the app's loading dots over a line or two, on from the first frame. `export default slide('name', ['First line', 'second line'], { seed, lead })` is the whole scene, and the SRT gets the lines as one. Needs `mesh-dots.mjs`. |
| `film.css` | Every class the builders use. Fonts follow the app: Segoe UI for text, Monaspace Neon (bundled, as the app ships it) for code in tool rows and Settings, Consolas for code in chat replies and the ask card, and Cascadia Mono in the terminal. |
| `assets/` | Wallpaper, app icon, avatar, provider logos, fonts, and Lucide icons in `icons/`. Name any Lucide icon and it is downloaded the first time it is asked for (or ahead of time: `node tools/icons.mjs NAME ...`). |

## Builders

Each returns the nodes a scene poses. All positions are window px unless it says desktop.

```js
const stage = buildStage();                       // the desktop and wallpaper
const { ui, pops, session, showSession, navHover } =
  buildWindow(stage, { active: 0, session: { project: 'local-auto', name: 'New session' }, projects });
//  ui: the page layer   pops: the layer menus go on   showSession(on): the sidebar's session row
//  showSession(true, false): the session is listed, but the highlight stays on the page the app is on
//  navRect(i): where sidebar row i is

// The model the app is on is kit.mjs's DEFAULT_MODEL (Copilot Fusion) wherever a scene does not
// pass one: buildHome's and buildSession's chip (DEFAULT_CHIP, "Copilot Fusion · <effort>", drawn
// by modelChip with the GitHub mark first), buildMenu's second argument and buildList's third.
const home = buildHome(ui, { chip, project, branch, mode });
//  home.page  home.composer  home.chip  home.send  home.cards
showText(home, text, caretOn, home.send);         // typed text, caret, and the send button's state

const picker = buildMenu(pops);                   // { menu, menuHl, below, levels, toggle }
const { fly, flyHl, rows } = buildList(pops, [[COPILOT, MODELS], [OTHERS, LOCAL]]);
const { card, show } = buildCard(pops);           // show(model) fills the details card
const L = layoutPicker({ chip: home.chip, menu: picker.menu, fly, card, rows });
//  L.chip  L.menu  L.fly  L.rowMid(i)  L.cardX  L.cardTop(i)
//  Omit card when no model details should be displayed.
setAuto(picker, autoState(t, false, [[clickTime, true]]));   // the Auto switch and its levels
menuRowAt(L, p)  autoRowAt(L, p)  listRowAt(L, p)            // which row the pointer is on (desktop p)
placeMenuHl(picker.menuHl, row)  placeListHl(flyHl, L, row)  // the hover highlight
//  Hide the highlight for row -1; only call its placement helper with a valid row.
popIn(node, t, start, .2)   popInOut(node, t, start, end)    // menus open and close like the app's

// commit: 0 and merge: false: no Commit button (the app shows it only with uncommitted changes)
// and no Agent merge (only on a pull request). S.setCommit(n) brings Commit up as files change.
const S = buildSession(ui, { title, chip, mode, commit, merge });
//  S.page  S.composer.running(on)  S.rename(text)  S.setCommit(n)  S.tl
const tl = S.tl;
const item = tl.row({ icon: 'search', text: 'Searched src/**/date*' });   // also: code, took, diff: [86, 0], detail, nest
tl.model(AION, 'Local');            // "Model changed to ... · Local"
tl.agent({ ... });                  // a sub agent; later rows with nest: 1 hang under it
tl.bubble('the prompt');            // the user's message
tl.stream(tl.md('A **reply**'), t0, t1, seed);   // markdown that arrives in bursts
item.at = time;                     // when an item appears. Set it on every item.
tl.work.from = open; tl.work.to = idle;          // the spinner row and its clock
tl.finish(DURATION);                // call once all times are set: works out the scrolling
tl.pose(t);                         // in pose
tl.where(item, t);                  // an item's box on screen, for the camera

const note = buildToast(stage, cursor, { title, body, status, value, progress });
const done = buildToast(stage, cursor, { title, body });   // no progress: the app's own plain notification, body cut at three lines
const T = buildTaskbar(stage);  poseTaskbar(T, { up, hover, down, open, airplane });
const Q = buildQuickSettings(stage);  poseQuickSettings(Q, { open, on: { wifi, airplane }, hover });

// Modes (kit.mjs: INTERACTIVE, PLAN, AUTOPILOT, each with its label, menu line and placeholders)
const built = buildModeMenu(pops);                 // the menu from the mode chip: { menu, hl, rows, w, h }
const M = layoutModeMenu(home.mode, built);        // M.chip  M.menu  M.rowAim(i): a point on row i, off its words
modeRowAt(M, p)  placeModeHl(built.hl, M, row)     // hover, with the pointer in desktop px
showMode(home, AUTOPILOT, 'home');                 // chip name, placeholder and Autopilot's green edge ('session' for S.composer)
paintSend(home.send, AUTOPILOT, { ready, over, down });   // the send button in that mode's color

// Copilot stopping to ask (session.mjs). Interactive mode only: in Autopilot it never asks.
const Q = buildQuestion(S.page, { question, choices });   // the card over the composer: Q.card  Q.boxes  Q.lift  Q.mark(selected, hover)
const asked = tl.ask(question);  asked.answered(on);      // the "Asking user:" row, then "Asked user:"
tl.answer(text);                                          // the "Answer:" row under it
tl.finish(DURATION, { endAt: t => tl.end(t) + Q.lift * shown(t) });   // the thread scrolls clear of the card

// A film with no voice (graphics.mjs)
const caption = buildCaptions([{ from, to, parts: ['lit from the start, ', ['lit at 2.4 s', 2.4]] }]);   // caption(t) in pose; left and bottom (CSS lengths) move one caption, \n breaks its line
const line = words(card, 'Words that [rise]', { size, weight, accent });  rise(line, t, start, step);     // title cards
```

`film/scenes/demo.mjs` uses most of the picker, session and camera calls in 200 lines. The mode
menu, question card, captions and rising words were built for a 48 s Autopilot promo with no
voiceover: its recording was a silent WAV (`ffmpeg -f lavfi -i anullsrc=r=48000:cl=stereo -t 41.5
assets/video/silence.wav`), its cuts were `frame(n)`, and every word came from the copy it
went out with.

Pages are layers. A scene that goes from the home page to a session builds both and switches
`visibility` in `pose` at the moment the app would. Popups not in use must be hidden.

### Populated Automations gallery

```js
import { AUTOMATION_ICONS, buildAutomationGallery } from './automations.mjs';
await loadAssets(AUTOMATION_ICONS);
const gallery = buildAutomationGallery(ui, { automations, runs });
gallery.pose(t, { runningIds: [], hoverId: null });
```

Each item has `id`, `name`, `description`, `trigger`, `source` (`local` or `cloud`),
`project`, `environment`, `age`, and `duration`. Keep illustrative values in the
project's data constants and tag them `DRAWN`. `runs` defaults to one completed
run per automation. Passing a running ID adds a new live row above that history,
rather than replacing an older run. `cards`, `rows`, and `activeRows` expose the
nodes for measurement and framing. The builder uses the `.ag-*` classes in
`film.css`. Check an installed-build screenshot before claiming an exact match.

### Automation dialog and run details

`buildAutomationDialog(win)` uses `.ad-*` styles. Load `DIALOG_ICONS` first.
Its `pose(t, state)` accepts `visible`, `name`, `prompt`, `project`, `hour`,
`model`, `cloud`, `cloudAt`, `focus` (`name` or `prompt`), `caret`, and `ready`.
It returns the input, schedule controls, cloud switch, composer, model chip,
repository control, and Create split button for measurement. Measure both local
and cloud states before animating: cloud-only rows move the switch but not the footer.

`buildAutomationMenu(parent, items, { width, search, description })` accepts strings
or `{ label, icon, check, checkbox }` items. Call `position(x, y)` and `measure()`
once before posing. `pose(t, start, end, pointer)` animates and highlights the menu;
`rows[i].checkNode` lets multi-select choices change without building DOM in `pose`.
For Daily hours, selecting another hour adds it. Remove the old selection and
close the menu rather than treating it as a single-choice field.

`buildAutomationRun(ui, { automation, run, prompt })` uses `.ar-*` styles and
`RUN_ICONS`. Pass `automation.name` and `automation.trigger`; pass `run.age`,
`duration`, `revision`, `dates`, `reply`, and `steps` (`{ icon, label, detail? }`).
The returned `pose(t, opened)` reveals a completed read-only run.
`buildAutomationNavBadge(ui, { succeeded, failures })` returns `pose(t, state,
showTooltip)`, where state is `running`, `input`, `success`, or `failed`.
The last state shows both counts. Use separate illustrative outcomes, not one
successful run turning into a failure.

## Data to set per video

- `kit.mjs`: `DEFAULT_MODEL`, the model the app is on (the chip, the menu's Model, Effort and
  Context window rows, the check mark in the list). It is always Copilot Fusion. `FUSION.effort`
  is the effort level the source article sets for what is on screen (High when no article sets
  one), and the chip shows the GitHub mark then "Copilot Fusion · <effort>". Change the model only
  when the person names another model for the video.
- `kit.mjs`: `MODELS` never holds an EAP model (any name with "EAP" in it) or GPT-5.6 Sol Fast.
  Both are internal only, so leave them out even when a screenshot shows them.
- `kit.mjs`: `MODELS` and the model constants (name, logo, context, prices), `LOCAL`, `USER` (the
  name in the sidebar; its picture is `assets/avatar.png`), and any product name. One constant
  per name, so a rename is a one line change.
- `app.mjs`: `NAV` (sidebar items; internal ones are already out), `PROJECTS`, the suggestion
  cards, the placeholder text. The user row shows the avatar in `assets/avatar.png`.
- Chip text, session titles, prompts, tool rows and replies are passed in by each scene.

Everything here that the person did not give you gets a comment with the word `DRAWN` in it where
it is defined, saying what is made up (`// DRAWN: the user's name.`). `node tools/madeup.mjs`
turns those comments into the made-up list. A tag on a kit constant covers every scene that uses
it.

## Which example has which screen

In `SKILL/examples/local-models/scenes/`. Copy the builder functions into a kit module when you
need them; do not import from `examples/`.

| Screen or effect | Scene |
| --- | --- |
| Desktop icon, double click, the window's open animation | `opening.mjs` |
| Model picker: hovering models, the details card | `opening.mjs`, `aion-end.mjs` |
| Picking a model, then typing a prompt | `hydra-pick.mjs` |
| Auto switch on and off, local models appearing in the list | `local.mjs` |
| Send a prompt, session opens, model changes, tool rows | `routed.mjs`, `demo.mjs` |
| Sub agent with nested rows | `explore.mjs` |
| A long plan streaming in, scrolling, a hand-off to another model | `plan-handoff.mjs` |
| Automations page and the New automation dialog (with its own picker) | `automations.mjs` |
| A long-running session; the session info popover with credits | `auto-run.mjs` |
| Taskbar, quick settings, Airplane mode, an offline notice in the app | `offline.mjs` |
| Settings dialog: categories, search filter, a switch | `settings-hydra.mjs` |
| Windows toast with a progress bar; I-beam pointer | `install.mjs` |
| A web page (one tall screenshot) with a camera move | `blog-top.mjs` (its picture is not in the template) |
| An animated chart on the dark board | `graphic-67.mjs` |
| A title card: logo pops in, words rise as they are said, a sheen | `aion-title.mjs` |

In `SKILL/examples/computer-use/` (a silent promo, its own `edit.mjs`):

| Screen or effect | File |
| --- | --- |
| Microsoft Edge (tabs, address bar) with a web form inside, a receipt photo | `browser.mjs` (classes in `film-additions.css`) |
| Typing a request on the home page and sending it | `scenes/ask.mjs` |
| The agent reads files, then an approval card over the composer; the person picks Allow | `scenes/allow.mjs` |
| A form filling itself in, field by field, each step a row in the thread | `scenes/fill.mjs` |
| The agent stops and asks before it submits | `scenes/submit.mjs` |
| One task's state (fields, amounts, tool rows) shared by four scenes | `story.mjs` |
| Title and end cards as data, including a settings switch turning on | `scenes/title.mjs`, `scenes/end.mjs` |

In `SKILL/examples/custom-instructions/` (a 65 s promo over a voiceover, cues that name words):

| Screen or effect | File |
| --- | --- |
| A project's right click menu in the sidebar; any menu of icon rows | `project.mjs` `buildRowMenu` (classes in `film-additions.css`) |
| Settings on a project's page: a page that scrolls, the Instructions field with typing, a paste and its own scroll | `project.mjs` `buildProjectSettings`, `scenes/settings.mjs` |
| The Customize page (Featured tab) and its Add menu | `project.mjs` `buildCustomize`, `scenes/work.mjs` |
| A diagram on the dark board: text that types itself, lines that draw out to cards | `scenes/once.mjs` |

## Adding a screen that is not here

1. Use the person's screenshot at 100% zoom and screen recording if they gave them. If the
   app's source is at hand, read sizes and colors from it: it is faster and exact. With neither,
   do not stop to ask: draw it from the nearest real screen (last paragraph below) and skip the
   comparison in step 4.
2. Measure the screenshot with the ui-craft skill (`uicheck.py elements`, `colors`, `bands`). Write
   the numbers down as constants. Do not eyeball.
3. Write a builder in the kit module the screen belongs to (or a new module). It takes its text
   as arguments, places nodes with `place()` and `label()`, and returns the nodes a scene will
   pose. Add its classes to `film.css`.
4. Shoot it (`--stills 0`) at the same state as the screenshot and compare with
   `uicheck.py compare`. Fix the largest difference first. Within 2 px and one shade is done.
5. States the screenshot does not show (hover, pressed, open, disabled) come from the recording
   or the app's source. If you have to invent one, it goes on the made-up list.

A screen with no screenshot, or one that does not exist yet (an unreleased feature), is designed
in the app's language from the nearest real screen, tagged `DRAWN`, and goes on the made-up list.
