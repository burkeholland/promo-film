"""Splice new lines (from tools/voice_clone.py) into the speaker's recording, so they
sound like the same take. Writes a new recording; set it as RECORDING in
film/edit.mjs, then run tools/transcribe.py and node captions.mjs.

    python tools/voice_splice.py assets/voice/plan.json

The plan (paths are from the project folder; times are seconds of that source):

    {
      "take": "assets/video/take.m4a",
      "out": "assets/video/take-v2.wav",
      "room": [75.05, 75.9],
      "pieces": [
        ["take", 0.00, 11.25],
        0.12,
        ["assets/voice/takes/intro-s3.wav", 3.27, 4.72],
        0.70,
        ["take", 32.22, 35.22]
      ]
    }

A list is a piece of the take or of a cloned take, a number is a pause. Every
from and to is on silence between whole words (tools/wave.py, never "the
quietest point"). Pauses match the speaker's own (references/audio.md, Rhythm).
"room" is a stretch of steady background noise in the take, not a word's tail:
it is looped under every pause and every clone, so the background never drops
out. Each clone is EQ'd to the take's tone (octave bands, zero phase) and set to
its speech level, its tail fades 15 ms, and every seam is a 30 ms equal-power
crossfade. It prints where each piece starts in the new file (and its frame at
30 fps), so the edit's frame numbers can move by exactly as much as a piece grew
or shrank.
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SR = 48000
FPS = 30
XF = 0.03
BANDS = [63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]


def path_of(name: str) -> Path:
    p = Path(name)
    return p if p.is_absolute() else ROOT / p


def load(path: Path) -> np.ndarray:
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path), '-ac', '1', '-ar', str(SR),
                          '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)


def speech(x: np.ndarray) -> np.ndarray:
    """The 20 ms frames that are speech (within 30 dB of the loudest)."""
    n = SR // 50
    f = x[: len(x) // n * n].reshape(-1, n)
    db = 10 * np.log10((f ** 2).mean(1) + 1e-12)
    return f[db > db.max() - 30]


def level(x: np.ndarray) -> float:
    return float(np.sqrt((speech(x) ** 2).mean()))


def bands(x: np.ndarray) -> np.ndarray:
    f = speech(x)
    spec = (np.abs(np.fft.rfft(f * np.hanning(f.shape[1]), axis=1)) ** 2).mean(0)
    freqs = np.fft.rfftfreq(f.shape[1], 1 / SR)
    return np.array([spec[(freqs >= b / 2 ** .5) & (freqs < b * 2 ** .5)].mean() for b in BANDS])


def eq(x: np.ndarray, gains_db: np.ndarray) -> np.ndarray:
    n = 1 << int(np.ceil(np.log2(len(x) + SR)))
    spec = np.fft.rfft(x, n)
    freqs = np.maximum(np.fft.rfftfreq(n, 1 / SR), 1)
    g = np.interp(np.log2(freqs), np.log2(BANDS), gains_db)
    return np.fft.irfft(spec * 10 ** (g / 20), n)[: len(x)]


def ramps(n: int) -> tuple[np.ndarray, np.ndarray]:
    t = np.linspace(0, np.pi / 2, n)
    return np.sin(t), np.cos(t)


def bed(seconds: float, tone: np.ndarray) -> np.ndarray:
    """Room tone of any length: the stretch looped with 0.1 s crossfades, so no loop point clicks.
    Only the overlaps are ramped, so the bed is at full level from its first sample (the seam's
    own 30 ms crossfade does the edges)."""
    n = int(round(seconds * SR))
    k = min(int(.1 * SR), len(tone) // 2)
    up, down = ramps(k)
    out = np.zeros(n + len(tone))
    pos = 0
    while pos < n:
        piece = tone.copy()
        if pos > 0:
            piece[:k] *= up
        if pos + len(tone) - k < n:
            piece[-k:] *= down
        out[pos: pos + len(piece)] += piece
        pos += len(tone) - k
    return out[:n]


def check_room(tone: np.ndarray) -> None:
    n = SR // 20
    if len(tone) < .4 * SR:
        print(f'warning: "room" is only {len(tone) / SR:.2f} s. Pick 0.4 s or more of even background noise.')
        if len(tone) < n:
            raise SystemExit('"room" must be at least 0.05 s of background noise.')
    f = tone[: len(tone) // n * n].reshape(-1, n)
    db = 10 * np.log10((f ** 2).mean(1) + 1e-15)
    if db.min() < -110 or db.max() - db.min() > 10:
        print(f'warning: "room" is not steady background ({db.min():.0f} to {db.max():.0f} dB in 50 ms steps). '
              'Pick 0.4 s or more of even noise with tools/wave.py, not the tail of a word or digital silence.')


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    plan = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    take = load(path_of(plan['take']))
    out_path = path_of(plan['out'])
    clip = lambda x, a, b: x[int(a * SR): int(b * SR)]
    steps = plan['pieces']
    clones = {s[0]: load(path_of(s[0])) for s in steps if isinstance(s, list) and s[0] != 'take'}

    ref = take[: int(60 * SR)]
    pieces = [clip(clones[s[0]], s[1], s[2]) for s in steps if isinstance(s, list) and s[0] != 'take']
    gains = np.zeros(len(BANDS))
    if pieces:
        gains = 10 * np.log10(bands(ref) / bands(np.concatenate(pieces)))
        # The clone is made at 24 kHz, so there is nothing above 12 kHz to lift.
        gains = np.clip(gains - np.median(gains), -4, 4)
        gains[-1] = gains[-2]
        print('EQ (dB):', ' '.join(f'{b}:{g:+.1f}' for b, g in zip(BANDS, gains)))
    target = level(ref)

    tone = clip(take, *plan['room'])
    check_room(tone)
    x = int(XF * SR)
    up, down = ramps(x)
    total = sum(s if not isinstance(s, list) else s[2] - s[1] for s in steps) + 1
    out = np.zeros(int((total + XF * (len(steps) + 2)) * SR))
    seams, pos, timeline = [], 0, []
    for step in steps:
        timeline.append((pos / SR, step))
        if not isinstance(step, list):
            # a pause: its last 30 ms sit under the next piece's fade-in
            piece = bed(step + XF, tone)
        elif step[0] == 'take':
            piece = clip(take, step[1], step[2] + XF)
        else:
            voice = eq(clip(clones[step[0]], step[1], step[2]), gains)
            voice = voice * target / level(voice)
            # the trim is on silence, but a faint tail can still click if it stops dead
            f = int(.015 * SR)
            voice[-f:] *= np.linspace(1, 0, f)
            piece = np.concatenate([voice + bed(len(voice) / SR, tone), bed(XF, tone)])
            seams.append((pos / SR, (pos + len(voice)) / SR, step[0], np.abs(piece).max()))
        piece = piece.copy()
        piece[:x] *= up
        piece[-x:] *= down
        out[pos: pos + len(piece)] += piece
        pos += len(piece) - x
    track = out[: pos + x]
    peak = np.abs(track).max()
    if peak > 0.98:
        track *= 0.98 / peak
    pcm = (np.clip(track, -1, 1) * 32767).astype('<i2').tobytes()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(['ffmpeg', '-y', '-v', 'error', '-f', 's16le', '-ar', str(SR), '-ac', '1', '-i', '-',
                    str(out_path)], input=pcm, check=True)
    print(f'Wrote {out_path}  {len(track) / SR:.2f}s  peak {20 * np.log10(peak):.1f} dBFS'
          + ('  (scaled to -0.2 dBFS)' if peak > 0.98 else ''))
    for a, b, name, p in seams:
        print(f'  clone {Path(name).name:20s} {a:7.2f} - {b:7.2f}  peak {20 * np.log10(p):.1f} dBFS')
    print('timeline (start in the new file, piece):')
    for at, step in timeline:
        what = f'pause {step:.2f}' if not isinstance(step, list) else f'{step[0]} {step[1]:.2f} - {step[2]:.2f}'
        print(f'  {at:7.2f}  frame {round(at * FPS):5d}  {what}')


if __name__ == '__main__':
    main()
