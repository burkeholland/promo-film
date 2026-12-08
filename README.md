# promo-film

Two things that work together:

- **The promo-film skill.** An agent skill that makes a realistic app promo video from a talk
  track and screenshots. It rebuilds the app's screens in HTML, animates them like a clean screen
  recording, times every action to your words, and cuts that against your talking head. Because
  the screens are code, any name, label or state can change in minutes.
- **Promo Studio.** A web app where a team reviews those videos together: a live preview, notes
  pinned to frames, versions, and MCP tools so an agent can pick up a note and fix it.

**All generation runs on Claude Opus 5.5 with reasoning set to High.** In the GitHub Copilot app
or CLI, pick Claude Opus 5.5 and set its reasoning effort to High before you start. (The model
*shown inside* the videos is a different thing: the app on screen always runs Copilot Fusion, at
the effort level the source article sets, or High when there is no article.)


Built and used on Windows. Commands below work in PowerShell.

## 1. The skill

### What you need

Just Git and Node 22 or newer. The skill sets up the rest itself: the first thing it does is
run `scripts/setup.mjs`, which checks for and installs what's missing:

- Microsoft Edge (or another Chromium browser; the renderer drives the installed browser)
- ffmpeg and ffprobe
- Python 3 with faster-whisper, numpy and matplotlib (an x64 Python on Windows on Arm, since
  faster-whisper has no Arm build; when the system Python won't take packages it makes a
  `.venv` in the skill folder)
- the GitHub CLI (`gh`), which you sign in to before publishing to Studio

It uses winget, Homebrew, apt or dnf. To see what's there without installing anything:

```
node "$HOME/.copilot/skills/promo-film/scripts/setup.mjs" --check
```

The kit draws the app with Segoe UI, so stills on macOS and Linux can measure text slightly
differently unless those fonts are installed. On a machine that blocks the public package
registries, the script sends pip through `gh detour` when it's installed.

### Install

Clone this repo into your skills folder under the name `promo-film`:

```
git clone https://github.com/burkeholland/promo-film "$HOME/.copilot/skills/promo-film"
```

Later, `git -C "$HOME/.copilot/skills/promo-film" pull` updates it.

### Make a video

Ask in plain words, for example "Make a promo video from this talk track and these screenshots."
Screenshots are optional. The agent starts a project folder, writes a short outline, builds the
whole video, and gives you a live preview link. `SKILL.md` is what the agent
reads: the rules, the workflow and every command.

To start a project by hand:

```
node "$HOME/.copilot/skills/promo-film/scripts/new-project.mjs" my-video
cd my-video
node preview.mjs                     # live preview with sound, prints its link
node render.mjs --scene demo --sheet # one scene as a contact sheet in build/stills/
```

It prints the next steps: put your recording in `assets/video/`, then
`python tools/transcribe.py` times every word.

In the preview, Space plays, the arrow keys step a frame, `[` and `]` jump between parts, and
**N writes a note at the frame you're on**.

### Render the MP4

Once the edit has parts and a recording, rendering runs on your machine with Edge and ffmpeg:

```
node deliver.mjs --draft     # quick review cut, build/<name>-draft.mp4, about real time
node deliver.mjs             # final: build/<name>.mp4 (1920 x 1080, 30 fps, H.264) and .srt
```

The final render takes about 3x the film's length, and only for scenes that changed.

### Voice

The agent can't hear, so it checks sound by transcript and waveform and tells you which moments to
listen to. Replacing a word in your voice uses a take where you said it
([references/audio.md](references/audio.md)). New lines that no take has can be made with a local
voice model, below.

### Local voice model (optional)

Only for a machine powerful enough to run it. Without one, skip this: everything else works, and
new lines get re-recorded instead.

`template/tools/voice_clone.py` clones the speaker with
[Qwen3-TTS 1.7B Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-Base), `voice_score.py`
picks the best of several takes, and `voice_splice.py` lays them into the recording so they sound
like the same take. The steps and settings are in [references/audio.md](references/audio.md),
"Making new lines in the speaker's voice".

**What it needs.** An NVIDIA GPU with CUDA. The weights are about 4 GB in bf16, so plan on a card
with 8 GB of VRAM or more; that figure is an estimate, not tested. It has only been run on an
NVIDIA RTX Spark (Windows on Arm, Blackwell GPU with about 110 GB of shared memory). It has not
been tried on a CPU or a Mac.

**Install.** In its own Python, apart from the Whisper one:

```
pip install torch     # a CUDA build for your card: pytorch.org lists the command
pip install qwen-tts librosa soundfile
huggingface-cli download Qwen/Qwen3-TTS-12Hz-1.7B-Base --local-dir D:\models\Qwen3-TTS-12Hz-1.7B-Base
```

On Windows on Arm, PyTorch and qwen-tts have no official wheels; a community portable pack
(Python, CUDA PyTorch and qwen-tts together) is what it ran on. Point the tools at the local
weights with a settings file, `{"model": "D:/models/Qwen3-TTS-12Hz-1.7B-Base"}`, and keep them
offline:

```
set HF_HUB_OFFLINE=1
set TRANSFORMERS_OFFLINE=1
```

**Run**, from the project folder (`TTS` is the voice model's Python, `WHISPER` the one
`transcribe.py` uses):

```
TTS     tools/voice_clone.py takes --ref assets/video/take.m4a --span 55.4-75.0 --ref-text "..." --settings voice.json
TTS     tools/voice_clone.py similarity --ref assets/video/take.m4a --keep 0-11.2,32.2-75 --settings voice.json
WHISPER tools/voice_score.py measure --real assets/video/take.m4a --keep 0-11.2,32.2-75
WHISPER tools/voice_score.py pick
WHISPER tools/voice_splice.py assets/voice/plan.json
```

Cloning someone's voice needs their consent. Keep the reference, the takes and the weights out of
any public repo.

## 2. Promo Studio, locally

```
git clone https://github.com/burkeholland/promo-film
cd promo-film
npm ci
cp .env.example .env
npm run dev
```

Open http://localhost:3000, type `burkeholland` in the login field and choose **Sign in locally**.
Admins can create projects, and the admins are the logins in `PROMO_ADMIN_LOGINS` in `.env`. Put
your own GitHub login there to use it instead.

- **Database.** With `DATABASE_URL` blank it uses PGlite, an embedded PostgreSQL saved in
  `.data/pglite`. Migrations run on start. For a real PostgreSQL, set `DATABASE_URL`.
- **Preview.** The isolated video preview runs in the same process on its own origin,
  http://127.0.0.1:3001. Nothing else to start.
- **GitHub.** To try Studio without GitHub, uncomment `GITHUB_MOCK=1` in `.env`: every project
  reads a built-in sample film. To review your real repos, put the output of `gh auth token` in
  `GITHUB_TOKEN`, or set `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` for a GitHub App installed
  on them. GitHub sign-in needs an OAuth app with the callback
  `http://localhost:3000/api/auth/callback/github` in `AUTH_GITHUB_ID` and
  `AUTH_GITHUB_SECRET`; it asks for no scopes.
- **Agents (MCP).** In Studio, **Connect agent** makes a key and shows the MCP config to paste
  into your agent. It points at `http://localhost:3000/api/mcp`. For a stdio server instead, run
  `npm run mcp` with `PROMO_STUDIO_TOKEN` set to that key.

Checks: `npm run lint`, `npm run typecheck`, `npm test` and `npm run test:e2e` (uses Edge).
`npm run mcp:smoke` checks a running Studio and needs `PROMO_STUDIO_TOKEN` set to a key.

`docker compose up --build` runs the production image with PostgreSQL on http://localhost:8080.
It has no local sign-in, so it needs a GitHub OAuth app (callback
`http://localhost:8080/api/auth/callback/github`) in `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`.
[deploy/README.md](deploy/README.md) covers hosting on Azure Container Apps.

## 3. Publish a video to Studio

From a video's project folder:

```
node publish.mjs                # commit the folder to <you>/promo-videos, print the Studio link
node publish.mjs --milestone    # also upload build/<name>.mp4 as a version
```

GitHub holds every source file, recordings included (Git LFS for files over 95 MB). Studio
stores only the rendered MP4, which you render locally first, or with **Render MP4** in the
project's MP4 menu. That renders the version you're looking at on a server and adds it as an
MP4, with its captions. The first run opens Studio in the
browser to sign in, and saves the key in `~/.promo-studio/config.json`.

It publishes to https://studio.postrboard.com. To use a local Studio instead:

```
node publish.mjs --studio http://localhost:3000
```

After you sign in to a local Studio, plain `node publish.mjs` keeps going there. Add
`--studio https://studio.postrboard.com` to publish to the live one. A local Studio shows your published folder only with `GITHUB_TOKEN` set and
`GITHUB_MOCK` off.

## What's in here

```
SKILL.md                  what the agent reads
references/               scenes, the UI kit, direction, audio, models, troubleshooting
scripts/new-project.mjs   starts a video project: a full copy of template/
template/                 the toolkit a project is made of (render, compose, preview,
                          deliver, publish, the engine and the Copilot app kit)
examples/                 finished scenes and edits to learn from
src/ server/ mcp/         Promo Studio
deploy/                   hosting notes
```

## Limits

- The included kit draws one app (the GitHub Copilot app on Windows 11). Another app needs its
  own kit, measured from its screenshots ([references/kit.md](references/kit.md)).
- Rendering uses the installed Edge. To use another Chromium browser, set `PROMO_FILM_BROWSER`
  to its path. The kit is measured against Windows fonts (Segoe UI and friends), so a render on
  another system needs those fonts installed.

## Assets and license

- `template/film/assets/wallpaper.jpg` and `template/assets/sounds/notify.wav` are a Windows
  wallpaper and notification sound, and `app-icon.png` and the provider logos belong to their
  owners. Replace them or confirm they can be shared.
- `template/film/assets/fonts/monaspace-neon/` is Monaspace Neon by GitHub, under the SIL Open
  Font License (its `LICENSE` file is next to the fonts).
- There is no license file yet.
