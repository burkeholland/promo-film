---
name: promo-film
description: >-
  Make a realistic app promo, demo or announcement video from a talk track, with or without screenshots. The app
  is rebuilt in HTML so every label, name and state can change, animated like a real screen
  recording (pointer, typing, menus, slow camera), synced to the spoken words and cut against a
  talking head. Use when the user asks for a "promo video", "social video", "product demo video",
  "announcement video", "motion design video", "animated screen recording", a video "from a talk
  track / voiceover / audio file and screenshots", a clip or GIF of an app feature, or follows up
  with "new audio", "re-cut", "they renamed it", "update the video", "say the new name in my
  voice", "that pause is too long", "a word is cut off", "clean up the audio". Works for any app
  with screenshots to measure. Ships a live preview with review notes, 20 second draft cuts, cues
  that follow the words through a new take, tools to see sound without hearing it, and one ready
  UI kit as the worked example (the GitHub Copilot app on a Windows 11 desktop).
---

# Promo film

## Goal

A video that looks like a clean screen recording of the real app, in time with the voice, built
whole from the script in one go, and that can change in minutes when the script, a name or the
audio changes. Speed of each review round matters more than polish on any one round.

## How it works

- **Scenes are code.** A scene (`film/scenes/<name>.mjs`) builds the app from a UI kit and returns
  `pose(t)`: what the screen looks like at second `t`. Nothing is recorded, so any text can change.
- **The edit is a list.** `film/edit.mjs` lists the parts of the finished video: `camera` parts show
  the talking head, `film` parts show a scene over the same sound. The recording's sound is the
  master track, so picture and voice cut together.
- **Cues name words.** `cut('for instance')` and `T.said('set to [auto-routing]')` look the time up
  in the transcript. A new take needs a new transcript, not new numbers.
- **Three ways to look**, cheapest first: a contact sheet (seconds), the live preview (instant, with
  sound), a draft cut (about as long as the video itself). The full render is only for delivery.
- **An engine and a kit.** The engine (motion, camera, pointer and typing, timeline, word cues,
  render, compose, preview) knows nothing about any app. The kit is one app's screens as
  builders. The kit that ships draws the GitHub Copilot app on Windows 11; another app needs its
  own kit, measured from its screenshots ([references/kit.md](references/kit.md)).
- **Sound is checked by sight.** The agent cannot hear, so it reads where sound starts and stops
  and looks at the waveform and spectrogram (`tools/wave.py`) before it touches the voice.

## Using this skill (for the person asking)

**Hand over**, in one message if you can:

1. The recording: a talking head video, or just the voiceover's sound. Its sound is used as is.
2. Screenshots, if you have them: any screen you talk about, at 100% zoom, plus a short screen
   recording of anything that moves (menus, hovers). They are optional. Without them the agent
   draws each screen from the kit and examples to match the real app, and lists what it drew.
3. Anything that must be different from the screenshots: names, model lists, things to hide.
   The app always runs Copilot Fusion. Its effort level is the one the source article sets for what
   is on screen (High when no article sets one), unless you name another model.

**Say** what you want in plain words. These all work:

- "Make a promo video from this talk track and these screenshots."
- "Make a promo video from this script." (no screenshots)
- "Here's new audio. Update the video."
- "They renamed X to Y. Fix it everywhere."
- "Give me a 4K clip of just the part where the local model runs." (or "as a GIF")
- "Too much zoom in the automations part, and the cut at 1:12 is harsh."

**Review** in the live preview (the agent gives you a link). The Caption box below the picture
edits the caption at the playhead and pauses playback on the first keystroke. Space plays, the
arrow keys step a frame (Shift for a second), `[` and `]` jump between parts, L loops the part
you are in, and **N writes a note at the frame you are on**. `?` lists every key. Press **Submit**
to send all unsent caption edits and comments to the agent. In a plain browser they are saved in
`review/` but not sent; open the Promo Film Review canvas to deliver them to this session.

**You get** `build/<name>.mp4` (1920 x 1080, 30 fps, H.264, sound at -14 LUFS), `build/<name>.srt`
captions, and a list of everything that was made up, so nothing false ships by accident. The
preview's **Download** button links directly to the newest video (or draft) in `build/`.

**The model.** All generation runs on Claude Opus 5.5 with reasoning set to High: the outline,
the kit, the scenes, the cuts, the sound and every reply. In the GitHub Copilot app or CLI, pick
Claude Opus 5.5 and set its reasoning effort to High. If you are running on another model, say so
in your first reply and ask the person to switch. The work is long (hundreds of steps), it reads
screenshots, stills and spectrograms, and small misjudgments (a cue 0.2 s off, a cut inside a
word) are what a person notices. Jobs that only run a command and report what it printed
(delivering, drafting, staleness checks, finding a phrase, copying files back) generate nothing, so
they can go to a small, fast helper such as Claude Haiku 5.5 when the harness has one:
[references/models.md](references/models.md) says which jobs and how to hand one over.

**Listen yourself.** The agent cannot hear. It checks sound by transcript and waveform and tells
you which moments to listen to. Do listen to those.

## Rules

Each of these cost a round of review, or a day, the first time.

1. **Reuse before rebuilding.** The kit in `film/` already draws the Copilot app's window, home
   page, model picker, session view, toast and a Windows taskbar, and `examples/` has dialogs,
   settings, charts and title cards. Read [references/kit.md](references/kit.md) before drawing
   anything. A new screen goes into a kit module as a builder, never inside one scene.
2. **Look the cheap way.** Sheet, then preview, then draft, then final. Never render full quality
   to check something. Never send the person a file when a preview link will do. The link is the
   one `node preview.mjs` prints, with the video's name in it, copied from its output.
3. **Cues name words, and everything else hangs off a cue.** No recording times in scenes. A move
   that leads to a click is timed back from the click (`[SEND - .5, SEND - .02]`), not from the
   start of the scene, so a cut that moves a frame breaks nothing.
4. **Animate the app, not the camera.** At most one camera move per scene, never above about 1.6x,
   never in and back out. If a scene is a still with a zoom on it, it is not done: something in
   the app should be moving (typing, a menu, rows arriving, a spinner).
5. **Names are data.** A product or model name lives in one constant in `film/kit.mjs`. Internal
   or unreleased things in the screenshots (staff labels, internal nav items) come out at the kit.
   The model the app is on is one of those constants, `DEFAULT_MODEL`, and it is always Copilot
   Fusion. Its effort level is `FUSION.effort`: the level the source article sets for the
   automations, tasks or agents on screen, or High when no article sets one. If the article sets
   different levels for different steps, use the level of the step the video shows. The composer's
   chip (the GitHub mark, then "Copilot Fusion · <effort>"), the CLI's footer, the picker's Model
   and Effort rows, the checked row in the list and any run footers all
   follow it. Fusion's reasoning levels are Standard, High and Max; a reasoning menu lists all three.
   Show another model only when the person names one (a model in their screenshots does not
   count), and change it there, never in a scene. The picker shows every model in `MODELS`,
   but never an EAP model (any name with "EAP" in it) or GPT-5.6 Sol Fast: both are internal
   only. If a screenshot shows one, leave it out of `MODELS`.
6. **Build the whole video.** Go from the script to every scene, end to end, then hand over the
   preview link. Do not stop at the outline or the opening to wait for a yes, and do not wait for
   screenshots: a screen with none is drawn from the kit and examples to match the real app, and
   tagged `DRAWN` (rule 7).
7. **Say what you made up.** Every screen, number, name or flow that did not come from the person
   is tagged where it is defined, with a comment that has the word `DRAWN` in it and says what is
   made up (`// DRAWN: the trip, the amounts and the replies.`). `node tools/madeup.mjs` collects
   them into the list that goes with each delivery, so nothing false ships by accident.
8. **Deliver files that play.** H.264 MP4. ProRes only when asked, for an editor: Windows' own
   player cannot open it.
9. **Look at sound before cutting it.** Never cut the voice at "the quietest point". A gap inside
   a word is a consonant, and quiet low endings (M, N, NG, L) belong to the word. Read the runs
   and the spectrogram (`python tools/wave.py`), keep whole words, and report the pauses in
   seconds. [references/audio.md](references/audio.md) before any change to the voice.
10. **Take time out in the edit, never by moving sound.** A pause that is too long or a dropped
   line is a part that ends early and a next part that starts later. Cues are times in the
   recording, so nothing after it moves.
11. **Cleaned-up sound gets one gain and no limiter**, and a cleanup tool never runs on a finished
   cut. compose prints the setting.
12. **When the script drops a claim, the screen drops it too.** Search every scene's on-screen
   text for the same promise, remove it, and say so.
13. **Words follow the voice in one or two short places, not everywhere.** A headline whose words
   rise as they are said is a device for a title's name or the first few words of the end card.
   Every other line on a card or graphic is a short summary that comes in as one piece, and no
   card repeats the whole sentence being spoken ([references/direction.md](references/direction.md),
   "Words on screen").
14. **Answer before working.** A note from the person gets a one line reply saying what you will
   do, then the work. Each delivery says what changed, what you decided on your own, and what
   you could not check.
15. **Captions say what "it" is.** Never a bare "it" in a caption or on a card. The viewer may have
   missed the shot before, so name the thing: "Copilot generates the image right in the session",
   not "Copilot generates it right in the session".

## Workflow

`SKILL` below is the folder this file is in. Commands run from the project folder.

### 0. Start

First, every time, check the tools the skill needs and install whatever is missing:

```
node SKILL/scripts/setup.mjs
```

It checks Node 22+, Edge (or another Chromium browser), ffmpeg, Python with faster-whisper,
numpy and matplotlib (an x64 Python on Windows on Arm, since faster-whisper has no Arm build),
Git and the GitHub CLI. It installs what's missing with winget, Homebrew, apt or dnf, and takes
a few seconds when nothing is. Its last line names the Python to use: use that one wherever a
command below says `python`. On Windows, if it says new programs aren't on the terminal's PATH
yet, start every PowerShell command with the refresh line it prints until the app restarts.
If Node itself is missing or older than 22, install it with the
system's package manager first (`winget install OpenJS.NodeJS.LTS`, `brew install node`, or
https://nodejs.org). If something still can't be installed, the script says what to do; tell
the person, and keep building whatever doesn't need it.

Then make the project:

```
node SKILL/scripts/new-project.mjs <folder> --name <video-name>
```

Copies the whole toolkit (`SKILL/template`) so the project stands alone.

### 1. Take in the material (no stops)

1. Put the recording in `assets/video/`, name it as `RECORDING` in `film/edit.mjs`.
2. Put product names in `transcript/vocabulary.txt`, then `python tools/transcribe.py`. Read
   `transcript/<name>.txt`. Fix what Whisper misheard in `transcript/fixes.txt` and run it again
   (seconds: the listening is cached).
   No recording, only a script: make a silent track of the target length and time the edit with
   `frame(n)` ("A film with no voice" in [references/kit.md](references/kit.md)), and put the
   script's lines on screen ("No voiceover" in [references/direction.md](references/direction.md)).
3. View every screenshot there is. List each screen the script talks about and mark it: in the
   kit, in `examples/`, in a screenshot, or to draw.
4. Do not stop for what is missing. Draw a screen with no screenshot in the app's language from
   the nearest kit screen or example, and tag it `DRAWN`. Pick tone, length and format from the
   script, and say what you picked when you hand over the link. Ask only when there is nothing to
   build from at all (no script and no recording).

### 2. Outline

Write `outline.md` (the template has the shape): one row per beat with the words, what is on
screen, and whether it exists. Mark camera parts where the speaker looks into the lens and film
parts where they describe the product. The outline is a plan, not a stop: write it, then keep
building. See
[references/direction.md](references/direction.md) for pacing, cuts and camera.

### 3. Edit

Fill `PARTS` in `film/edit.mjs` using `cut('words')`. `node tools/said.mjs "words"` finds a
phrase, `node tools/said.mjs 60 75` lists the words in a stretch. A film that is not built yet can
be a copy of `demo.mjs` so the edit plays end to end from the first hour.

### 4. Build scenes (the inner loop)

Start `node preview.mjs` once and keep it running. The link to hand over (once every scene is
built) is the one it prints on its `Preview:` line. Every video being previewed is a path on one port
(`http://127.0.0.1:4747/<name>/`, where `<name>` is `NAME` in `film/edit.mjs`), so an address names
its video. Read the address from that line every time. Never type it from memory or from the last
project: another project's preview may be the one answering. Saving a file in `film/` updates the
open page in place and playback keeps going; saving `lib/preview.html` reloads it at the same
moment. For each scene:

1. Copy the closest scene (`film/scenes/demo.mjs`, `SKILL/examples/said-cues/routed.mjs`, or one in
   `SKILL/examples/local-models/scenes/`) and change it. [references/scenes.md](references/scenes.md)
   has the contract, the APIs and a skeleton. A title or end card is data, not code:
   `film/card.mjs` turns a list of blocks (the app's name, lines of rising words, a settings row
   whose switch turns on) into a scene ([examples/computer-use/scenes/title.mjs](examples/computer-use/scenes/title.mjs)).
   Any Lucide icon can be named: a missing one is downloaded the first time it is asked for.
2. `node render.mjs --scene <name> --sheet` and view `build/stills/<name>-sheet.png`: 12 frames on
   one picture in about 10 seconds. Add `--stills 3.2,3.4,3.6` to look at exact moments. Every
   render also checks the layout and prints a `warning:` for text cut off by its box or the frame
   and for a caption over the pointer. Fix each one (or put `data-clip` on a box that is meant to
   cut its text).
3. Fix and repeat. The sheet shows framing and state; it cannot show motion, so judge easing and
   timing by the numbers in the scene's `info` and leave the feel to the person in the preview.

A scene that throws ("A click happens while the pointer moves", "is said 2 times") is telling
you which rule above it broke. Fix the cause, do not pad the time.

### 5. Review with the person

1. Send the preview link, the one `node preview.mjs` printed (add `#t=72.4` to open at a moment,
   `?scene=<name>` for one scene: `http://127.0.0.1:4747/<name>/?scene=<scene>#t=3`).
2. In Copilot, open the `promo-film-review` canvas with the Preview URL printed above:
   `open_canvas({ canvasId: "promo-film-review", instanceId: "film-review", input: { previewUrl: "<Preview URL>" } })`.
   The canvas embeds that local preview and routes submitted feedback to this session. To add the
   canvas at user scope, install the published `extensions/promo-film-review` folder; installing
   an extension reloads the canvas registry, so the current session does not need a restart.
3. Edit the caption in the box below the picture. Edits save to `review/captions.json` and follow
   the caption's stable scene ID if its timing changes or another caption has the same text.
   Submit sends changed captions and comments together. Each item includes its cut time, frame,
   scene, scene time, and old and new text. A plain browser saves submissions to
   `review/submissions.json` but cannot deliver them to the agent without the canvas.
4. Read `review/notes.md`. Each note has the time in the cut, the frame, the scene and the scene's
   own time, for example `1:12.40 (frame 2172) automations @ 3.25s: cut is harsh`.
5. Fix, tick the box (`- [x]`), answer in a sentence per note. If a note is vague, translate it
   with the table in [references/direction.md](references/direction.md) before guessing.

When they want a file instead: **Quick draft** in the preview, or `node deliver.mjs --draft`
(`render --all --draft`, then `compose --draft`), makes `build/<name>-draft.mp4`, and the preview's
**Download** link points straight to that MP4. Only changed films render again.

When a team reviews it together: `node publish.mjs` puts the video in Promo Studio
(https://studio.postrboard.com by default) and prints the studio link. It pushes the project to
one private repo shared by every video, `<you>/promo-videos`, in a folder named `NAME`
(`--repo owner/name`, `--branch`, `--path` change that), and makes the studio project or reuses
it. GitHub holds every source file, recordings and sounds included: everything under
`assets/video/` and `assets/sounds/` is committed even if `.gitignore` skips it, and files over
95 MB go through Git LFS (install it from https://git-lfs.com). The only file the studio stores
is the rendered MP4: `--milestone` uploads `build/<name>.mp4` as a milestone version. Two
publishes to the same repo take turns, and a push that doesn't land fails loudly. Run it again after
each change: it only sends what changed, and says "Up to date" when nothing did. The first run
opens the studio to Allow it; the key is saved in `~/.promo-studio/config.json`, never in the
project (`PROMO_STUDIO_TOKEN` and `PROMO_STUDIO_URL` override it, for CI). Needs `gh` signed in.
Signing in to the studio needs a person: when it opens the Allow page, tell them.

### 6. Deliver

```
node deliver.mjs             # or Export video in the preview
```

One command, in order: renders what changed at full quality, composes `build/<name>.mp4`, makes
the storyboard sheet (with the layout checks), writes `build/<name>.srt` and collects the made-up
list. It stops at the first step that fails. At the end it writes `build/<name>-delivery.md`: the
video's length and loudness, every layout warning and every made-up thing. This is a job for the
small model ([references/models.md](references/models.md)): it runs it and sends back the summary.

Check before sending: the summary (about -14 LUFS, peak under -1 dBFS, no layout warnings), the
storyboard sheet `build/stills/edit-sheet.png` for every cut (row end to next row start), and one
still of anything that changed late. Then send the path, the length, and the made-up list. If the
last cut is open in a player, compose says so: use `node deliver.mjs --tag v2`.

A video with no voice (music only, or silent) still gets captions: `captions.mjs` makes them from
the lines the films show on screen.

### 7. Changes after delivery

| They say | Do |
| --- | --- |
| "New audio" / a new take | Replace the recording, `python tools/transcribe.py`, open the preview. Cues and cuts that name words have moved already. Each one that fails names the words that changed. Then draft, then final. |
| "They renamed X" | Change the constant in `film/kit.mjs`, grep for the old name in scenes (title cards and toasts may spell it out), `render --all`, compose. Check one still of the picker, the chat and each title card. |
| "Show it on another model" / "the chip should be on X" | Set `DEFAULT_MODEL` in `film/kit.mjs` to that model's constant. A new model needs a constant with its card numbers and a place in `MODELS`. The chip, the picker's Model and Context window rows and the check mark follow. `render --all`, then one still of the home page and one of the open list. |
| "Match the article's effort level" / "show it at Standard" | Set `FUSION.effort` in `film/kit.mjs` to the level the article sets for what is on screen (Standard, High or Max). Grep the scenes and `film/gh.mjs` for a hard-coded effort. `render --all`, then one still showing the chip or a run footer. |
| "A clip of just this part" | `node render.mjs --scene <name> --clip` (add `--scale 2.5` for 4K). For a flow that is not one scene, write a standalone scene like `demo.mjs`: no clock, its own times. |
| "As a GIF" | `ffmpeg -i clip.mp4 -vf "fps=15,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse" out.gif` |
| "Hide this" / "that is internal" | Remove it in the kit module, not the scene, so it is gone everywhere. |
| "I say the old name. Fix it in my voice." | Find the new words in any take they gave you and lay them in: [references/audio.md](references/audio.md), `examples/local-models/audio/voicepatch.py`. Keep the whole word before, start the new words where the old ones started, leave the leftover silence out in the edit, move the cues that named the old words. |
| "Add this line in my voice" (no take has the words) / "the new lines sound generic" | Only on a machine that runs the local voice model (README). Clone from 15-20 s of the same take, 7 takes a line, score, splice: `tools/voice_clone.py`, `voice_score.py`, `voice_splice.py` ([references/audio.md](references/audio.md), "Making new lines"). Name every cloned moment for the person to listen to. |
| "That pause is too long" / "awkward" | `python tools/wave.py <recording> <from> <to>` gives the pause in seconds. Compare it with the same speaker's pauses nearby (a comma is about 0.3 s, a sentence about 0.5 s) and leave the difference out in the edit. |
| "A word is cut off" | A cut or splice landed inside it. Look at the spectrogram around it (`wave.py`, a 1 s stretch), find the word's real end, move the cut. Check the other places the same splice was used. |
| "I re-cut it / reworded a line, here is my file" | `python tools/align.py <take> <their file>` shows what they removed or replaced. Use their sound on the take's timeline, leave the removed stretch out in the edit, re-time the one scene under the new words ([references/audio.md](references/audio.md), `examples/local-models/audio/v6audio.py`). |
| "Clean up the audio" / "run it through Adobe Podcast" / "it does not sound cleaned up" | Clean the recording, never the finished cut, and use one gain with no limiter after. The `adobe-podcast` skill does the cleaning (upload, wait, download, check) and has the steps for rebuilding on the cleaned file. If they cleaned it themselves, use their file's sound. |

## Commands

| Command | Makes | Takes |
| --- | --- | --- |
| `node preview.mjs` | Live player with sound, caption editor, Notes, Submit, Quick draft / Export video / Download, and updates on save without stopping playback. Submit saves to `review/`; the Promo Film Review canvas delivers it to the agent. Every project's preview shares `http://127.0.0.1:4747/`, each under its own name. | instant |
| `node deliver.mjs` | Everything a delivery needs: final video, storyboard, layout checks, captions, made-up list, and `build/<name>-delivery.md` | ~3x real time, seconds if nothing changed |
| `node deliver.mjs --draft` | Review cut with sound, `build/<name>-draft.mp4` | about real time |
| `node publish.mjs [--milestone]` | The video in Promo Studio for team review: commits the folder, recording included, to `<you>/promo-videos` (Git LFS over 95 MB), makes or reuses the studio project, uploads `build/<name>.mp4` with `--milestone`, prints the link. Safe to run again. | seconds, plus upload |
| `node render.mjs --scene S --sheet` | 12 frames of a scene on one picture | ~10 s |
| `node render.mjs --scene S --stills 4,5.5` | Exact moments as PNG (`--sheet` adds the picture) | ~8 s |
| `node render.mjs --all --sheet` | Storyboard: first, middle, last frame of every film | ~5 s a film |
| `node render.mjs --all --draft` | Changed films at 960 x 540, no blur | about real time |
| `node compose.mjs --draft` | Review cut with sound | seconds |
| `node render.mjs --all` | Changed films, full quality | ~3x real time |
| `node compose.mjs [--tag v2]` | The finished video | ~1x real time |
| `node render.mjs --scene S --clip [--scale 2.5] [--prores]` | A clip to share (`build/clips/`) | ~3x, 4K ~10x |
| `node render.mjs --all --check` | Which films are stale | instant |
| `node render.mjs --all --stamp` | Marks every film up to date without rendering. Only after stills prove an engine change did not move a pixel. | instant |
| `node tools/madeup.mjs` | The made-up list from the `DRAWN` tags, `build/<name>-madeup.md` | instant |
| `node tools/icons.mjs NAME ...` | Downloads Lucide icons into `film/assets/icons` (the servers also do it on their own) | seconds |
| `python tools/transcribe.py` | `film/words.mjs` and the script with times | ~1x on CPU, once a take |
| `node tools/said.mjs "words"` | Where a phrase is said | instant |
| `python tools/wave.py FILE FROM TO` | Where sound starts and stops, each pause in seconds, and a waveform and spectrogram picture | seconds |
| `python tools/align.py TAKE RECUT` | Which stretches of someone's re-cut are the take, and what was removed, to the frame | ~10 s |
| `python tools/voice_clone.py takes ...`, `voice_score.py`, `voice_splice.py PLAN` | New lines in the speaker's voice, scored and spliced into the take. Optional: needs the local voice model (README) | minutes |
| `node captions.mjs` | SRT captions through the edit, from the words on screen when there is no voice | instant |

## References

- [references/scenes.md](references/scenes.md): how to write a scene. The contract, a skeleton,
  motion, camera, pointer, typing, word cues, what the checks mean.
- [references/kit.md](references/kit.md): what the UI kit draws, which example has which screen,
  and how to add a screen so it matches the real app.
- [references/direction.md](references/direction.md): camera, pointer, pacing and cut rules, and
  what vague review notes usually mean.
- [references/audio.md](references/audio.md): the voice. Loudness and cleanup, replacing words in
  the speaker's own voice, where a word really ends, how long pauses should be, taking time out,
  and using the person's own re-cut.
- [references/troubleshooting.md](references/troubleshooting.md): errors and traps, each with its
  fix.
- [references/models.md](references/models.md): which jobs a small, fast model can do, how to
  find one in the harness, and how to hand a job over.
- `examples/computer-use/`: a 55 s silent promo where Copilot fills in an expense report in Edge.
  Its title and end cards are data (`film/card.mjs`), `browser.mjs` draws Edge and a web form
  (append `film-additions.css` to `film/film.css` to use it), and `story.mjs` keeps one task's
  state shared by four scenes.
- `examples/local-models/`: a finished 2:33 video's 16 scenes, edit, outline, the two sound
  scripts and the five rounds of notes that followed the first cut. Read and copy from it; it is
  not a project (its cues are hand-timed numbers, the old way).
- `examples/said-cues/`: one of those scenes and a small edit rewritten with word cues.

## Keeping the skill sharp

A project is a copy, so fixes do not flow back on their own. When a project improves a tool
(`render.mjs`, `compose.mjs`, `preview.mjs`, `deliver.mjs`, `lib/`, `tools/`) or adds a builder to
a kit module that another video would use, copy that file back to `SKILL/template` before
finishing (a job for the small model, given the exact list of files). Never copy back the
project's names (`PROJECTS`, `USER` and the like). When a round of review teaches something new,
add one line to the table in `references/direction.md`.

The more of a round that is a command instead of a judgment, the cheaper and steadier it gets.
When you catch yourself doing the same check by eye twice, make it print (like the layout
warnings) and add it to `deliver.mjs`.
