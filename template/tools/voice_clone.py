"""Make new lines in the speaker's own voice with a local voice model (Qwen3-TTS
1.7B Base, voice cloning), and measure how close each take sounds to the speaker.

Optional, and only for a machine that can run the model (an NVIDIA GPU with
CUDA). Run it with the Python that has qwen-tts installed (README, "Local voice
model"), not the Whisper one.

    python tools/voice_clone.py takes --ref assets/video/take.m4a --span 55.45-74.98 \\
        --ref-text "The exact words said in that stretch."
    python tools/voice_clone.py takes ... --only intro chart      just these lines
    python tools/voice_clone.py similarity --ref assets/video/take.m4a --keep 0-11.25,32.2-75

takes      For every line in assets/voice/lines.json ({"intro": "Whole sentence ..."}),
           makes 5 takes with steady sampling (<line>-s1.wav ...) and 2 with the
           model's own sampling (<line>-d1.wav ...) in assets/voice/takes/. Both
           kinds win lines, so make both. Also writes the reference it used and
           the settings, so a take can be made again.
similarity How close each take's voice is to the speaker's (speaker-embedding cosine,
           about 0.99 for a good take), into assets/voice/takes/similarity.json.
           --keep is the stretches of the recording that stay in the video.

The reference is one clean 15-20 s stretch of the same recording the lines go
into (same mic, room and energy), cut on silence with tools/wave.py, and
--ref-text (or --ref-text-file) must be exactly the words said in it.

Each line is the whole sentence, with the words around the new part, so the
pitch flows the way the speaker's would; tools/voice_splice.py keeps only the
new words. Then score the takes with tools/voice_score.py.

--settings FILE (JSON) overrides any of DEFAULTS below, for example
{"model": "D:/models/Qwen3-TTS-12Hz-1.7B-Base", "steady_takes": 8}.
"""
import argparse
import json
import subprocess
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
VOICE = ROOT / 'assets' / 'voice'
SR = 24000

DEFAULTS = {
    # A Hugging Face id or a local folder with the weights.
    'model': 'Qwen/Qwen3-TTS-12Hz-1.7B-Base',
    'device': 'cuda:0',
    'language': 'English',
    'steady_takes': 5,
    'default_takes': 2,
    'seed': 3000,
    # Steadier than the model's own sampling (temperature .9, top_k 50, top_p 1,
    # subtalker .9), which makes pitch and timing wobble: words sound jittery.
    'steady': {
        'temperature': .6, 'top_k': 30, 'top_p': .85, 'repetition_penalty': 1.05,
        'subtalker_temperature': .7, 'subtalker_top_k': 30, 'subtalker_top_p': .85,
    },
}


def spans(text: str | None) -> list[tuple[float, float]]:
    if not text:
        return []
    return [tuple(float(v) for v in part.split('-', 1)) for part in text.split(',')]


def load(path: Path, start=None, end=None) -> np.ndarray:
    cut = ['-ss', str(start), '-to', str(end)] if start is not None else []
    raw = subprocess.run(['ffmpeg', '-v', 'error', *cut, '-i', str(path), '-ac', '1', '-ar', str(SR),
                          '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


def settings(path: str | None) -> dict:
    s = json.loads(json.dumps(DEFAULTS))
    if path:
        extra = json.loads(Path(path).read_text(encoding='utf-8'))
        s['steady'].update(extra.pop('steady', {}))
        s.update(extra)
    return s


def model(s: dict):
    import torch
    from qwen_tts import Qwen3TTSModel
    local = Path(s['model']).is_dir()
    return Qwen3TTSModel.from_pretrained(s['model'], device_map=s['device'], dtype=torch.bfloat16,
                                         attn_implementation='sdpa', local_files_only=local)


def takes(args) -> None:
    import soundfile as sf
    import torch
    s = settings(args.settings)
    lines = json.loads(Path(args.lines).read_text(encoding='utf-8'))
    text = Path(args.ref_text_file).read_text(encoding='utf-8').strip() if args.ref_text_file else args.ref_text
    if not text:
        raise SystemExit('Give the exact words said in the reference: --ref-text or --ref-text-file.')
    (a, b), = spans(args.span) or [(None, None)]
    ref = load(Path(args.ref), a, b)
    seconds = ref.size / SR
    if not 8 <= seconds <= 30:
        print(f'The reference is {seconds:.1f} s. 15-20 s of clean speech works best.')
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    sf.write(out / 'reference.wav', ref, SR)
    (out / 'settings.json').write_text(json.dumps({**s, 'ref': args.ref, 'span': args.span, 'ref_text': text},
                                                  indent=1), encoding='utf-8')
    m = model(s)
    prompt = m.create_voice_clone_prompt(ref_audio=str(out / 'reference.wav'), ref_text=text, x_vector_only_mode=False)
    names = args.only or list(lines)
    for line in names:
        runs = [(f's{k + 1}', s['steady']) for k in range(s['steady_takes'])] + \
               [(f'd{k + 1}', {}) for k in range(s['default_takes'])]
        for k, (tag, sampling) in enumerate(runs):
            torch.manual_seed(s['seed'] + k)
            parts, rate = m.generate_voice_clone(text=lines[line], language=s['language'],
                                                 voice_clone_prompt=prompt, **sampling)
            audio = np.asarray(parts[0], dtype=np.float32)
            sf.write(out / f'{line}-{tag}.wav', audio, rate)
            print(f'  {line}-{tag}.wav  {audio.size / rate:.2f}s', flush=True)


def embed(m, audio: np.ndarray, sr: int) -> np.ndarray:
    import librosa
    target = m.model.speaker_encoder_sample_rate
    if sr != target:
        audio = librosa.resample(y=audio.astype(np.float32), orig_sr=sr, target_sr=target)
    e = m.model.extract_speaker_embedding(audio=audio, sr=target)
    e = e.float().cpu().numpy().ravel() if hasattr(e, 'cpu') else np.asarray(e, dtype=np.float32).ravel()
    return e / np.linalg.norm(e)


def similarity(args) -> None:
    import soundfile as sf
    m = model(settings(args.settings))
    keep = spans(args.keep) or [(None, None)]
    real = embed(m, np.concatenate([load(Path(args.ref), a, b) for a, b in keep]), SR)
    out = Path(args.out)
    rows = []
    for path in sorted(out.glob('*-*.wav')):
        audio, sr = sf.read(path, dtype='float32')
        rows.append({'take': path.name, 'sim': round(float(embed(m, audio, sr) @ real), 4)})
        print(f"{rows[-1]['sim']:.4f}  {path.name}", flush=True)
    (out / 'similarity.json').write_text(json.dumps(rows, indent=1), encoding='utf-8')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('command', choices=['takes', 'similarity'])
    parser.add_argument('--ref', required=True, help='the recording the new lines go into')
    parser.add_argument('--span', help='takes: the reference stretch, FROM-TO in seconds')
    parser.add_argument('--ref-text', help='takes: exactly the words said in the reference')
    parser.add_argument('--ref-text-file')
    parser.add_argument('--keep', help='similarity: the stretches that stay, FROM-TO,FROM-TO')
    parser.add_argument('--lines', default=str(VOICE / 'lines.json'))
    parser.add_argument('--only', nargs='*', help='takes: only these lines')
    parser.add_argument('--out', default=str(VOICE / 'takes'))
    parser.add_argument('--settings', help='a JSON file that overrides DEFAULTS')
    args = parser.parse_args()
    takes(args) if args.command == 'takes' else similarity(args)


if __name__ == '__main__':
    main()
