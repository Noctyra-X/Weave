#!/usr/bin/env python3
"""asr_sensevoice.py — 基于 sherpa-onnx + SenseVoice-small (int8) 的纯 CPU 轻量离线语音识别。"""

from __future__ import annotations

import array
import argparse
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.parse
import urllib.request
import wave
from pathlib import Path


MODEL_DIR_NAME = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17'
DEFAULT_MODEL_URL = (
    'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/'
    'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2'
)


def default_models_root() -> Path:
    return Path(__file__).resolve().parent.parent / 'models'


def format_ts(seconds: float) -> str:
    sec = max(0, int(seconds))
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    return f'{h:02d}:{m:02d}:{s:02d}' if h else f'{m:02d}:{s:02d}'


def timestamp_link(seconds: int, url: str, platform: str) -> str:
    label = format_ts(seconds)
    if not url or platform not in {'youtube', 'bilibili'}:
        return f'[{label}]'
    parsed = urllib.parse.urlsplit(url)
    qs = urllib.parse.parse_qs(parsed.query)
    qs['t'] = [str(seconds)]
    target = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urllib.parse.urlencode(qs, doseq=True), ''))
    return f'[{label}]({target})'


def ensure_model(models_root: Path | None = None) -> tuple[Path, Path]:
    """确保 SenseVoice-small int8 模型已下载并解压，返回 (model_onnx, tokens_txt)。"""
    root = models_root or default_models_root()
    model_dir = root / MODEL_DIR_NAME
    model_file = model_dir / 'model.int8.onnx'
    tokens_file = model_dir / 'tokens.txt'
    if model_file.exists() and tokens_file.exists():
        return model_file, tokens_file

    root.mkdir(parents=True, exist_ok=True)
    url = os.environ.get('SENSEVOICE_MODEL_URL') or DEFAULT_MODEL_URL
    archive = root / f'{MODEL_DIR_NAME}.tar.bz2'
    part = root / f'{MODEL_DIR_NAME}.tar.bz2.part'

    print(f'正在下载 SenseVoice-small int8 模型（约 160MB）...', file=sys.stderr, flush=True)
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=300) as resp, part.open('wb') as f:
        total = int(resp.headers.get('Content-Length') or 0)
        done = 0
        last_pct = -10
        while True:
            chunk = resp.read(256 * 1024)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            if total > 0:
                pct = int(done * 100 / total)
                if pct >= last_pct + 20:
                    last_pct = pct
                    print(f'  下载进度：{pct}% ({done // (1024*1024)}/{total // (1024*1024)} MB)', file=sys.stderr, flush=True)
    part.replace(archive)

    print('正在解压模型...', file=sys.stderr, flush=True)
    with tarfile.open(archive, 'r:bz2') as tar:
        tar.extractall(path=root)
    archive.unlink(missing_ok=True)

    if not (model_file.exists() and tokens_file.exists()):
        raise RuntimeError(f'解压后缺少模型文件：{model_file}')
    return model_file, tokens_file


def read_wav_float32(wav_path: Path) -> tuple[int, list[float]]:
    with wave.open(str(wav_path), 'rb') as wf:
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)
    pcm = array.array('h')
    pcm.frombytes(raw)
    if sys.byteorder == 'big':
        pcm.byteswap()
    return sr, [x / 32768.0 for x in pcm]


def split_audio_to_wavs(audio_path: Path, chunks_dir: Path, segment_seconds: int = 25) -> list[Path]:
    chunks_dir.mkdir(parents=True, exist_ok=True)
    pattern = str(chunks_dir / 'seg_%04d.wav')
    cmd = [
        'ffmpeg',
        '-y',
        '-i',
        str(audio_path),
        '-vn',
        '-ar',
        '16000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        '-f',
        'segment',
        '-segment_time',
        str(segment_seconds),
        pattern,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=300)
    if proc.returncode != 0:
        raise RuntimeError(f'ffmpeg 切片音频失败：{proc.stderr[-300:]}')
    return sorted(chunks_dir.glob('seg_*.wav'))


def transcribe_audio(
    audio_path: Path,
    url: str = '',
    platform: str = 'generic',
    segment_seconds: int = 25,
    models_root: Path | None = None,
    num_threads: int | None = None,
) -> dict:
    """使用 SenseVoice-small 纯 CPU 转写任意音视频文件，返回带时间戳 Markdown 文稿。"""
    import sherpa_onnx  # 延迟导入，避免不需要 ASR 时报错

    if not audio_path.exists():
        raise FileNotFoundError(f'找不到音视频文件：{audio_path}')

    t0 = time.time()
    model_file, tokens_file = ensure_model(models_root)
    threads = num_threads or max(2, min(os.cpu_count() or 4, 8))

    recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(model_file),
        tokens=str(tokens_file),
        num_threads=threads,
        use_itn=True,
        debug=False,
    )

    tmp_dir = Path(tempfile.mkdtemp(prefix='weave_asr_'))
    try:
        chunks = split_audio_to_wavs(audio_path, tmp_dir, segment_seconds=segment_seconds)
        if not chunks:
            raise RuntimeError('ffmpeg 未生成任何音频切片')

        paragraphs: list[str] = []
        for idx, wav_path in enumerate(chunks):
            sr, samples = read_wav_float32(wav_path)
            if not samples:
                continue
            stream = recognizer.create_stream()
            stream.accept_waveform(sr, samples)
            recognizer.decode_stream(stream)
            text = (stream.result.text or '').strip()
            if text:
                start_sec = idx * segment_seconds
                paragraphs.append(f'{timestamp_link(start_sec, url, platform)} {text}')

        elapsed = round(time.time() - t0, 2)
        transcript = '\n\n'.join(paragraphs) + ('\n' if paragraphs else '')
        return {
            'transcript': transcript,
            'segments': len(chunks),
            'elapsedSeconds': elapsed,
            'model': MODEL_DIR_NAME,
            'threads': threads,
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser(description='SenseVoice-small (sherpa-onnx) 纯 CPU 离线转写 / 模型准备')
    parser.add_argument('audio', nargs='?', help='音视频文件路径；传入 --ensure-model 可只下载模型')
    parser.add_argument('--ensure-model', action='store_true', help='仅下载并校验模型')
    parser.add_argument('--segment-seconds', type=int, default=25, help='每片时长（秒，默认 25）')
    args = parser.parse_args()

    try:
        if args.ensure_model:
            m, t = ensure_model()
            print(json.dumps({'ok': True, 'model': str(m), 'tokens': str(t)}, ensure_ascii=False, indent=2))
            return 0
        if not args.audio:
            parser.error('请提供音视频文件路径，或使用 --ensure-model')
        res = transcribe_audio(Path(args.audio), segment_seconds=args.segment_seconds)
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0
    except Exception as e:
        print(f'错误: {e}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
