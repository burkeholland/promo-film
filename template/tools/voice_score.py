"""Score every take from tools/voice_clone.py against the speaker's real recording,
then pick the best take for each line. Runs with the Whisper Python (the one
tools/transcribe.py uses), after `voice_clone.py takes` and `similarity`.

    python tools/voice_score.py measure --real assets/video/take.m4a --keep 0-11.25,32.2-75
    python tools/voice_score.py pick

measure  For each take: did Whisper hear every word (WER), pitch (median, and how far
         it moves), pitch jumps (a jittery, warbly word scores high), tone (spectral
         centroid) and pace (words a second). The same for the real voice over the
         --keep stretches. Writes assets/voice/takes/prosody.json; run again with
         --only to add takes.
pick     Per line, a take must say every word (WER 0). Among those, each measure is
         ranked: fewest pitch jumps, pitch level and movement closest to the real
         voice, then tone, pace and speaker similarity (similarity.json). The ranks
         are summed and the lowest total wins. Prints the table, writes best.json.

Pitch is tracked in a range around the speaker's own (found from the real voice),
so octave errors do not pass for jumps. --rate sets the speaker's pace by hand;
otherwise it is measured the same way as a take's: words from the first to the
last word, pauses included. transcript/vocabulary.txt is the Whisper prompt.
"""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
VOICE = ROOT / 'assets' / 'voice'
SR = 16000


def spans(text):
    return [tuple(float(v) for v in part.split('-', 1)) for part in text.split(',')] if text else [(None, None)]


def load(path: Path, start=None, end=None) -> np.ndarray:
    cut = ['-ss', str(start), '-to', str(end)] if start is not None else []
    raw = subprocess.run(['ffmpeg', '-v', 'error', *cut, '-i', str(path), '-ac', '1', '-ar', str(SR),
                          '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)


def frames(x: np.ndarray, n=int(.04 * SR), hop=int(.01 * SR)) -> np.ndarray:
    idx = np.arange(0, len(x) - n, hop)[:, None] + np.arange(n)
    return x[idx]


def yin(x: np.ndarray, lo_hz: float, hi_hz: float, thresh=.15) -> np.ndarray:
    """Pitch of each loud 40 ms frame (YIN) between lo_hz and hi_hz; NaN where unvoiced."""
    f = frames(x)
    db = 10 * np.log10((f ** 2).mean(1) + 1e-12)
    f = f[db > db.max() - 25]
    f = f - f.mean(1, keepdims=True)
    tmin, tmax = int(SR // hi_hz), int(SR // lo_hz)
    w = f.shape[1] - tmax
    d = np.stack([((f[:, :w] - f[:, tau:tau + w]) ** 2).sum(1) for tau in range(1, tmax + 1)], 1)
    cmnd = d * np.arange(1, tmax + 1) / np.maximum(np.cumsum(d, 1), 1e-12)
    out = np.full(len(f), np.nan)
    for i, row in enumerate(cmnd):
        below = np.where(row[tmin - 1:] < thresh)[0]
        if not below.size:
            continue
        j = below[0] + tmin - 1
        while j + 1 < tmax and row[j + 1] < row[j]:
            j += 1
        a, b, c = row[max(j - 1, 0)], row[j], row[min(j + 1, tmax - 1)]
        shift = .5 * (a - c) / (a - 2 * b + c) if (a - 2 * b + c) else 0
        out[i] = SR / (j + 1 + shift)
    return out


def prosody(x: np.ndarray, lo: float, hi: float) -> dict:
    p = yin(x, lo, hi)
    voiced = ~np.isnan(p)
    st = 12 * np.log2(p[voiced])
    semis = st - np.median(st)
    # Neighbouring voiced frames more than 3 semitones apart, per second of voicing.
    both = voiced[1:] & voiced[:-1]
    d = np.abs(np.diff(12 * np.log2(np.where(voiced, p, 1))))[both]
    f = frames(x)
    db = 10 * np.log10((f ** 2).mean(1) + 1e-12)
    loud = f[db > db.max() - 25]
    spec = (np.abs(np.fft.rfft(loud * np.hanning(loud.shape[1]), axis=1)) ** 2).mean(0)
    freqs = np.fft.rfftfreq(loud.shape[1], 1 / SR)
    return {'f0': round(float(2 ** (np.median(st) / 12)), 1),
            'spread': round(float(np.percentile(semis, 90) - np.percentile(semis, 10)), 2),
            'centroid': round(float((spec * freqs).sum() / spec.sum())),
            'jumps': round(float((d > 3).sum() / max(voiced.sum() * .01, 1e-3)), 2)}


def norm(s: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", s.lower().replace('%', ' percent'))


def wer(ref: list[str], hyp: list[str]) -> float:
    d = np.arange(len(hyp) + 1)
    for i, r in enumerate(ref, 1):
        prev, d[0] = d.copy(), i
        for j, h in enumerate(hyp, 1):
            d[j] = min(prev[j] + 1, d[j - 1] + 1, prev[j - 1] + (r != h))
    return d[-1] / max(len(ref), 1)


def whisper():
    from faster_whisper import WhisperModel
    try:
        model = WhisperModel('large-v3-turbo', device='cuda', compute_type='float16')
        # A missing cuBLAS only shows up on the first transcription, so try one.
        list(model.transcribe(np.zeros(SR, dtype=np.float32), language='en')[0])
        return model
    except Exception as error:
        print(f'No GPU ({str(error).splitlines()[0]}); using the CPU', file=sys.stderr)
        return WhisperModel('large-v3-turbo', device='cpu', compute_type='int8')


def heard(model, audio, prompt):
    segs, _ = model.transcribe(audio.astype(np.float32), language='en', beam_size=5, word_timestamps=True,
                               initial_prompt=prompt or None)
    return [w for s in segs for w in (s.words or [])]


def measure(args) -> None:
    out = Path(args.out)
    lines = json.loads(Path(args.lines).read_text(encoding='utf-8'))
    vocab = ROOT / 'transcript' / 'vocabulary.txt'
    prompt = ' '.join(vocab.read_text(encoding='utf-8').split()) if vocab.exists() else ''
    model = whisper()
    pieces = [load(Path(args.real), a, b) for a, b in spans(args.keep)]
    real = np.concatenate(pieces)
    # The speaker's range: a wide first pass, then about 9 semitones either side.
    guess = np.nanmedian(yin(real, 60, 500))
    lo, hi = guess / 1.7, guess * 1.7
    rate = args.rate
    if rate is None:
        words = span = 0
        for piece in pieces:
            w = heard(model, piece, prompt)
            if len(w) > 1:
                words, span = words + len(w), span + w[-1].end - w[0].start
        rate = round(words / span, 2) if span else float('nan')
    rows = [{'take': 'REAL', **prosody(real, lo, hi), 'rate': rate, 'range': [round(lo), round(hi)]}]
    print(f"REAL f0 {rows[0]['f0']} spread {rows[0]['spread']} jumps {rows[0]['jumps']} "
          f"cent {rows[0]['centroid']} rate {rate}", flush=True)
    paths = sorted(p for p in out.glob('*-*.wav') if not args.only or p.stem.rsplit('-', 1)[0] in args.only)
    for path in paths:
        line = path.stem.rsplit('-', 1)[0]
        if line not in lines:
            continue
        audio = load(path)
        w = heard(model, audio, prompt)
        said = ' '.join(x.word.strip() for x in w)
        length = (w[-1].end - w[0].start) if len(w) > 1 else 1
        rows.append({'take': path.name, 'line': line, **prosody(audio, lo, hi),
                     'rate': round(len(norm(lines[line])) / length, 2),
                     'wer': round(wer(norm(lines[line]), norm(said)), 3), 'heard': said})
        r = rows[-1]
        print(f"{r['take']:<20} wer {r['wer']:.2f} f0 {r['f0']:6.1f} spread {r['spread']:5.2f} "
              f"jumps {r['jumps']:5.2f} cent {r['centroid']:5d} rate {r['rate']:.2f}", flush=True)
    file = out / 'prosody.json'
    old = {r['take']: r for r in json.loads(file.read_text(encoding='utf-8'))} if file.exists() else {}
    old.update({r['take']: r for r in rows})
    file.write_text(json.dumps(list(old.values()), indent=1), encoding='utf-8')


def pick(args) -> None:
    out = Path(args.out)
    rows = {r['take']: r for r in json.loads((out / 'prosody.json').read_text(encoding='utf-8'))}
    sim_file = out / 'similarity.json'
    sims = {r['take']: r['sim'] for r in json.loads(sim_file.read_text(encoding='utf-8'))} if sim_file.exists() else {}
    real = rows.pop('REAL')
    by_line: dict[str, list[dict]] = {}
    for take, r in rows.items():
        by_line.setdefault(r['line'], []).append({**r, 'sim': sims.get(take, np.nan)})
    best = {}
    for line, rs in sorted(by_line.items()):
        ok = [r for r in rs if r['wer'] == 0]
        if not ok:
            print(f'{line}: no take says every word; make more takes or check lines.json')
            ok = rs
        cost = {
            'jumps': [r['jumps'] for r in ok],
            'pitch': [abs(12 * np.log2(r['f0'] / real['f0'])) for r in ok],
            'spread': [abs(r['spread'] - real['spread']) for r in ok],
            'tone': [abs(r['centroid'] - real['centroid']) for r in ok],
            'pace': [abs(r['rate'] - real['rate']) if real['rate'] == real['rate'] else 0 for r in ok],
            'voice': [-(r['sim'] if r['sim'] == r['sim'] else 0) for r in ok],
        }
        total = sum(np.argsort(np.argsort(v)) for v in cost.values())
        order = np.argsort(total, kind='stable')
        print(f'{line}:')
        for i in order:
            r = ok[i]
            print(f"  {total[i]:3d}  {r['take']:<18} wer {r['wer']:.2f} f0 {r['f0']:5.1f} jumps {r['jumps']:5.2f} "
                  f"spread {r['spread']:5.2f} cent {r['centroid']:5d} rate {r['rate']:.2f} sim {r['sim']:.4f}")
        best[line] = ok[order[0]]['take']
    print('best:', json.dumps(best, indent=1))
    (out / 'best.json').write_text(json.dumps(best, indent=1), encoding='utf-8')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('command', choices=['measure', 'pick'])
    parser.add_argument('--real', help='measure: the speaker\'s recording')
    parser.add_argument('--keep', help='measure: the stretches that stay in the video, FROM-TO,FROM-TO')
    parser.add_argument('--rate', type=float, help='measure: the speaker\'s words a second, if known')
    parser.add_argument('--only', nargs='*', help='measure: only these lines')
    parser.add_argument('--lines', default=str(VOICE / 'lines.json'))
    parser.add_argument('--out', default=str(VOICE / 'takes'))
    args = parser.parse_args()
    if args.command == 'measure':
        if not args.real:
            parser.error('measure needs --real')
        measure(args)
    else:
        pick(args)


if __name__ == '__main__':
    main()
