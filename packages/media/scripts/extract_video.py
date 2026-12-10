#!/usr/bin/env python3
"""extract_video.py — 提取视频/播客/本地文件的元数据、章节、带时间戳文稿（字幕优先，无字幕自动降级纯 CPU SenseVoice-small）及可选关键帧拼图。"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import asr_sensevoice  # noqa: E402


UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
DEFAULT_LANGS = ['zh-Hans', 'zh-CN', 'zh', 'ai-zh', 'zh-Hant', 'zh-TW', 'en', 'en-US', 'en-GB', 'en-orig']
SUBTITLE_EXTS = {'.vtt', '.srt', '.json3'}
MEDIA_EXTS = {'.mp4', '.mkv', '.mov', '.webm', '.avi', '.flv', '.mp3', '.m4a', '.wav', '.aac', '.ogg'}
VIDEO_EXTS = {'.mp4', '.mkv', '.mov', '.webm', '.avi', '.flv'}


def load_env(env_path: Path) -> None:
    if not env_path.exists():
        return
    for raw in env_path.read_text(encoding='utf-8').splitlines():
        line = raw.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        k, v = line.split('=', 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k and k not in os.environ:
            os.environ[k] = v


def slugify(name: str) -> str:
    s = re.sub(r'[\\/:*?"<>|\s]+', '_', name).strip('_')
    return (s or 'video')[:48]


def format_ts(seconds: float) -> str:
    sec = max(0, int(seconds))
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    return f'{h:02d}:{m:02d}:{s:02d}' if h else f'{m:02d}:{s:02d}'


def parse_ts(raw: str) -> float:
    raw = raw.strip().replace(',', '.')
    parts = raw.split(':')
    if len(parts) == 3:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
    if len(parts) == 2:
        return int(parts[0]) * 60 + float(parts[1])
    return 0.0


def timestamp_link(seconds: int, url: str, platform: str) -> str:
    label = format_ts(seconds)
    if not url or platform not in {'youtube', 'bilibili'}:
        return f'[{label}]'
    parsed = urllib.parse.urlsplit(url)
    qs = urllib.parse.parse_qs(parsed.query)
    qs['t'] = [str(seconds)]
    new_query = urllib.parse.urlencode(qs, doseq=True)
    target = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, new_query, ''))
    return f'[{label}]({target})'


def clean_cue_text(text: str) -> str:
    t = re.sub(r'<[^>]+>', '', text)
    t = re.sub(r'\{[^}]+\}', '', t)
    t = html.unescape(t)
    t = re.sub(r'\s+', ' ', t).strip()
    return t


def parse_vtt_or_srt(content: str) -> list[tuple[float, str]]:
    content = content.lstrip('\ufeff')
    blocks = re.split(r'\r?\n\r?\n+', content)
    cues: list[tuple[float, str]] = []
    time_re = re.compile(r'(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3})')

    for block in blocks:
        lines = [l.strip() for l in block.splitlines() if l.strip()]
        if not lines or lines[0].startswith(('WEBVTT', 'NOTE', 'STYLE', 'Kind:', 'Language:')):
            continue
        ts_idx = -1
        start_sec = 0.0
        for i, line in enumerate(lines):
            m = time_re.search(line)
            if m:
                ts_idx = i
                start_sec = parse_ts(m.group(1))
                break
        if ts_idx == -1:
            continue
        text_lines = [clean_cue_text(l) for l in lines[ts_idx + 1 :]]
        text = ' '.join(l for l in text_lines if l)
        if text:
            cues.append((start_sec, text))
    return cues


def parse_json3(content: str) -> list[tuple[float, str]]:
    data = json.loads(content)
    cues: list[tuple[float, str]] = []
    for ev in data.get('events', []):
        segs = ev.get('segs')
        if not segs:
            continue
        start_sec = (ev.get('tStartMs') or 0) / 1000.0
        text = clean_cue_text(''.join(str(s.get('utf8', '')) for s in segs))
        if text:
            cues.append((start_sec, text))
    return cues


def dedupe_and_merge_cues(
    cues: list[tuple[float, str]],
    url: str = '',
    platform: str = 'generic',
    bucket_seconds: int = 30,
) -> str:
    deduped: list[tuple[float, str]] = []
    prev_norm = ''
    for ts, text in cues:
        norm = re.sub(r'\s+', ' ', text).strip()
        if not norm or norm == prev_norm:
            continue
        if prev_norm and norm.startswith(prev_norm):
            extra = norm[len(prev_norm) :].strip()
            if not extra:
                continue
            deduped.append((ts, extra))
            prev_norm = norm
            continue
        if prev_norm and norm in prev_norm:
            continue
        deduped.append((ts, norm))
        prev_norm = norm

    if not deduped:
        return ''

    paragraphs: list[str] = []
    cur_start = deduped[0][0]
    cur_parts: list[str] = []
    cur_len = 0

    for ts, text in deduped:
        if cur_parts and (ts - cur_start >= bucket_seconds or cur_len >= 220):
            paragraphs.append(f'{timestamp_link(int(cur_start), url, platform)} {" ".join(cur_parts)}')
            cur_start = ts
            cur_parts = [text]
            cur_len = len(text)
        else:
            cur_parts.append(text)
            cur_len += len(text)

    if cur_parts:
        paragraphs.append(f'{timestamp_link(int(cur_start), url, platform)} {" ".join(cur_parts)}')

    return '\n\n'.join(paragraphs) + '\n'


def detect_platform(target: str) -> str:
    lower = target.lower()
    if 'youtube.com' in lower or 'youtu.be' in lower:
        return 'youtube'
    if 'bilibili.com' in lower or 'b23.tv' in lower:
        return 'bilibili'
    if 'douyin.com' in lower or 'iesdouyin.com' in lower:
        return 'douyin'
    if 'xiaoyuzhoufm.com' in lower:
        return 'xiaoyuzhou'
    if 'podcasts.apple.com' in lower:
        return 'apple-podcasts'
    return 'web'


def pick_best_lang(subtitles: dict, auto_captions: dict, preferred: list[str]) -> tuple[str | None, bool]:
    for is_auto, pool in [(False, subtitles or {}), (True, auto_captions or {})]:
        keys = list(pool.keys())
        for pref in preferred:
            if pref in pool:
                return pref, is_auto
            for k in keys:
                if k.lower().startswith(pref.lower() + '-'):
                    return k, is_auto
    return None, False


def probe_duration(media_path: Path) -> float:
    proc = subprocess.run(
        ['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', str(media_path)],
        capture_output=True,
        text=True,
    )
    try:
        return float((proc.stdout or '').strip())
    except ValueError:
        return 0.0


def extract_keyframes_montage(video_path: Path, out_jpg: Path, duration: float = 0.0, cols: int = 4, rows: int = 4) -> tuple[str | None, list[str]]:
    """均匀抽取 16 帧拼成 4×4 高清拼图，并返回每格对应的时间戳列表。"""
    dur = duration or probe_duration(video_path)
    total_frames = cols * rows
    if dur <= 0:
        dur = 60.0
    step = dur / total_frames
    fps_expr = f'{total_frames}/{dur:.3f}'
    times = [format_ts(step * (i + 0.5)) for i in range(total_frames)]

    vf = f'fps={fps_expr},scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2,tile={cols}x{rows}'
    cmd = ['ffmpeg', '-y', '-i', str(video_path), '-vf', vf, '-frames:v', '1', '-q:v', '3', str(out_jpg)]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=180)
    if proc.returncode == 0 and out_jpg.exists() and out_jpg.stat().st_size > 1000:
        return str(out_jpg.resolve()), times
    return None, []


def is_sparse_transcript(transcript: str, duration: float = 0.0) -> bool:
    """判断转写文稿是否极少（常见于无人声 / 纯 BGM / 画面硬字幕教程视频）。"""
    text = re.sub(r'\[\d{1,2}:\d{2}(?::\d{2})?\](?:\([^)]*\))?', ' ', transcript or '')
    text = re.sub(r'[\s\W_]+', '', text)
    if len(text) < 25:
        return True
    if duration >= 30 and len(text) < max(30, int(duration * 0.35)):
        return True
    return False


def detect_scene_timestamps(
    video_path: Path,
    threshold: float = 0.25,
    min_gap: float = 2.0,
    max_frames: int = 24,
    duration: float = 0.0,
) -> list[float]:
    """用 ffmpeg 场景变化检测找出每次换页/切画面后的稳定可读时间点。"""
    dur = duration or probe_duration(video_path)
    if dur <= 0:
        dur = 60.0
    cmd = [
        'ffmpeg',
        '-v',
        'info',
        '-i',
        str(video_path),
        '-vf',
        f"select='gt(scene,{threshold})',showinfo",
        '-vsync',
        'vfr',
        '-f',
        'null',
        '-',
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=180)
    raw_cuts = [0.0]
    for m in re.finditer(r'pts_time:([0-9]+(?:\.[0-9]+)?)', proc.stderr or ''):
        try:
            t = float(m.group(1))
            if 0.0 < t < dur:
                raw_cuts.append(t)
        except ValueError:
            continue

    # 合并过密切换点，防止转场动画刷屏
    filtered: list[float] = []
    for t in sorted(raw_cuts):
        if not filtered or (t - filtered[-1]) >= min_gap:
            filtered.append(t)

    # 每个切换点往后偏移 0.6s（但不越过下一个切换点中点），避开淡入转场，落在清晰文字帧
    sample_times: list[float] = []
    for i, start in enumerate(filtered):
        end = filtered[i + 1] if i + 1 < len(filtered) else dur
        span = max(0.0, end - start)
        offset = min(0.6, span * 0.4)
        sample_times.append(min(max(0.0, start + offset), max(0.0, dur - 0.1)))

    if len(sample_times) > max_frames:
        step = (len(sample_times) - 1) / (max_frames - 1)
        sample_times = [sample_times[round(i * step)] for i in range(max_frames)]
    return sample_times


def extract_scene_frames(
    video_path: Path,
    out_dir: Path,
    threshold: float = 0.25,
    min_gap: float = 2.0,
    max_frames: int = 24,
    duration: float = 0.0,
    max_width: int = 1280,
) -> list[dict]:
    """按场景切换抓取高清独立帧，适合纯 BGM / 画面硬字幕 / PPT 翻页视频。"""
    times = detect_scene_timestamps(video_path, threshold=threshold, min_gap=min_gap, max_frames=max_frames, duration=duration)
    return capture_video_frames(video_path, times, out_dir, max_width=max_width)


def download_audio_ytdlp(url: str, work_dir: Path, cookie_args: list[str]) -> Path:
    for old in work_dir.glob('audio.*'):
        old.unlink(missing_ok=True)
    cmd = [
        'yt-dlp',
        '--no-playlist',
        '--no-warnings',
        '-f',
        'bestaudio[ext=m4a]/bestaudio/best',
        '-o',
        str(work_dir / 'audio.%(ext)s'),
        *cookie_args,
        url,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=300)
    if proc.returncode != 0:
        raise RuntimeError(f'下载音轨失败：{(proc.stderr or proc.stdout).strip()[:300]}')
    files = [p for p in work_dir.glob('audio.*') if p.is_file() and not p.name.endswith('.part')]
    if not files:
        raise RuntimeError('yt-dlp 未输出音轨文件')
    return files[0]


def download_lowres_video_ytdlp(url: str, work_dir: Path, cookie_args: list[str], max_height: int = 480) -> Path | None:
    for old in work_dir.glob('kf_video.*'):
        old.unlink(missing_ok=True)
    cmd = [
        'yt-dlp',
        '--no-playlist',
        '--no-warnings',
        '-f',
        f'bestvideo[height<={max_height}]/best[height<={max_height}]/worst',
        '-o',
        str(work_dir / 'kf_video.%(ext)s'),
        *cookie_args,
        url,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=300)
    if proc.returncode != 0:
        return None
    files = [p for p in work_dir.glob('kf_video.*') if p.is_file() and not p.name.endswith('.part')]
    return files[0] if files else None


def parse_capture_times(raw: str) -> list[float]:
    times: list[float] = []
    seen: set[int] = set()
    for token in re.split(r'[,，\s]+', raw.strip()):
        if not token:
            continue
        if ':' in token:
            sec = parse_ts(token)
        else:
            try:
                sec = float(token)
            except ValueError as e:
                raise ValueError(f'无法解析时间点：{token!r}') from e
        key = max(0, int(round(sec)))
        if key not in seen:
            seen.add(key)
            times.append(max(0.0, sec))
    if not times:
        raise ValueError('未提供有效的截图时间点')
    return times


def capture_video_frames(video_path: Path, timestamps: list[float], out_dir: Path, max_width: int = 1280) -> list[dict]:
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob('cap_*.jpg'):
        old.unlink(missing_ok=True)
    results: list[dict] = []
    for idx, sec in enumerate(timestamps, start=1):
        label = format_ts(sec)
        safe_ts = label.replace(':', '-')
        out_img = out_dir / f'cap_{idx:02d}_{safe_ts}.jpg'
        cmd = [
            'ffmpeg',
            '-y',
            '-v',
            'error',
            '-ss',
            f'{sec:.3f}',
            '-i',
            str(video_path),
            '-frames:v',
            '1',
            '-vf',
            f"scale='min({max_width},iw)':-2",
            '-q:v',
            '2',
            str(out_img),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=30)
        if proc.returncode == 0 and out_img.exists() and out_img.stat().st_size > 0:
            results.append({
                'index': idx,
                'seconds': int(round(sec)),
                'time': label,
                'path': str(out_img.resolve()),
            })
    return results


def capture_for_target(
    target: str,
    timestamps: list[float],
    out_dir: Path,
    cookie_browser: str | None = None,
    cookies_file: str | None = None,
) -> dict:
    if not re.match(r'^https?://', target, re.I):
        fp = Path(target).expanduser()
        if not fp.exists():
            raise FileNotFoundError(f'本地视频不存在：{fp}')
        work_dir = out_dir / f'local_{slugify(fp.stem)}' / 'captures'
        caps = capture_video_frames(fp, timestamps, work_dir)
        return {'ok': True, 'target': str(fp.resolve()), 'captures': caps}

    platform = detect_platform(target)
    if platform == 'douyin':
        raise RuntimeError('抖音网页端有登录/验证限制，请提供本地抖音视频路径再截帧')
    cookie_args: list[str] = []
    if platform == 'bilibili':
        if cookies_file and Path(cookies_file).exists():
            cookie_args = ['--cookies', cookies_file]
        elif cookie_browser:
            cookie_args = ['--cookies-from-browser', cookie_browser]

    meta_cmd = ['yt-dlp', '--dump-single-json', '--skip-download', '--no-playlist', '--no-warnings', *cookie_args, target]
    proc = subprocess.run(meta_cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=60)
    vid = slugify(target)
    if proc.returncode == 0:
        try:
            vid = str(json.loads(proc.stdout).get('id') or vid)
        except Exception:
            pass
    work_dir = out_dir / f'{platform}_{slugify(vid)}'
    work_dir.mkdir(parents=True, exist_ok=True)
    vid_file = download_lowres_video_ytdlp(target, work_dir, cookie_args, max_height=720)
    if not vid_file:
        raise RuntimeError('未能下载视频流用于截帧')
    try:
        caps = capture_video_frames(vid_file, timestamps, work_dir / 'captures')
    finally:
        vid_file.unlink(missing_ok=True)
    return {'ok': True, 'target': target, 'captures': caps}


def extract_xiaoyuzhou(url: str, out_dir: Path, enable_asr: bool = True) -> dict:
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9'})
    with urllib.request.urlopen(req, timeout=15) as resp:
        page_html = resp.read().decode('utf-8', errors='replace')

    title = ''
    author = ''
    description = ''
    duration = 0
    audio_url = ''
    eid = slugify(url.rstrip('/').split('/')[-1])

    m_next = re.search(r'<script id="__NEXT_DATA__" type="application/json">([\s\S]*?)</script>', page_html)
    if m_next:
        try:
            nd = json.loads(m_next.group(1))
            ep = nd.get('props', {}).get('pageProps', {}).get('episode') or {}
            title = str(ep.get('title') or '').strip()
            author = str((ep.get('podcast') or {}).get('title') or '').strip()
            description = clean_cue_text(str(ep.get('shownotes') or ep.get('description') or ''))
            duration = int(ep.get('duration') or 0)
            audio_url = str((ep.get('enclosure') or {}).get('url') or (ep.get('media') or {}).get('source', {}).get('url') or '')
        except Exception:
            pass

    if not title:
        m_t = re.search(r'<meta property="og:title" content="([^"]+)"', page_html)
        title = html.unescape(m_t.group(1)).strip() if m_t else url
    if not description:
        m_d = re.search(r'<meta property="og:description" content="([^"]+)"', page_html)
        description = html.unescape(m_d.group(1)).strip() if m_d else ''

    transcript_path: str | None = None
    transcript_chars = 0
    transcript_method = ''
    asr_seconds = None
    note = ''

    if enable_asr and audio_url:
        work_dir = out_dir / f'xiaoyuzhou_{eid}'
        work_dir.mkdir(parents=True, exist_ok=True)
        audio_file = work_dir / 'episode.m4a'
        try:
            a_req = urllib.request.Request(audio_url, headers={'User-Agent': UA})
            with urllib.request.urlopen(a_req, timeout=180) as r, audio_file.open('wb') as f:
                while True:
                    chunk = r.read(256 * 1024)
                    if not chunk:
                        break
                    f.write(chunk)
            asr = asr_sensevoice.transcribe_audio(audio_file, url=url, platform='xiaoyuzhou')
            if asr['transcript'].strip():
                out_path = work_dir / 'transcript.md'
                out_path.write_text(asr['transcript'], encoding='utf-8')
                transcript_path = str(out_path.resolve())
                transcript_chars = len(asr['transcript'])
                transcript_method = 'asr-sensevoice'
                asr_seconds = asr['elapsedSeconds']
        except Exception as e:
            note = f'播客离线转写失败（已保留 Shownotes）：{e}'
        finally:
            audio_file.unlink(missing_ok=True)
    elif not audio_url:
        note = '未找到公开音频直链，仅提取了单集元数据与 Shownotes'
    else:
        note = '已关闭离线转写（--no-asr），仅返回 Shownotes'

    return {
        'platform': 'xiaoyuzhou',
        'url': url,
        'title': title,
        'author': author,
        'duration': duration,
        'durationText': format_ts(duration) if duration else '',
        'chapters': [],
        'description': description,
        'hasTranscript': bool(transcript_path),
        'transcriptMethod': transcript_method,
        'transcriptPath': transcript_path,
        'transcriptChars': transcript_chars,
        'asrSeconds': asr_seconds,
        'note': note,
    }


def extract_local(
    file_path: Path,
    out_dir: Path,
    enable_asr: bool = True,
    keyframes: bool = False,
    scene_frames: bool = False,
    scene_threshold: float = 0.25,
    scene_max: int = 24,
) -> dict:
    if not file_path.exists():
        raise FileNotFoundError(f'找不到本地文件：{file_path}')

    ext = file_path.suffix.lower()
    work_dir = out_dir / slugify(file_path.stem)
    work_dir.mkdir(parents=True, exist_ok=True)
    sub_file: Path | None = None

    if ext in SUBTITLE_EXTS:
        sub_file = file_path
    elif ext in MEDIA_EXTS:
        for cand_ext in ('.srt', '.vtt', '.zh.srt', '.zh.vtt', '.en.srt', '.en.vtt'):
            cand = file_path.with_name(file_path.stem + cand_ext)
            if cand.exists():
                sub_file = cand
                break
        if not sub_file:
            embedded = work_dir / 'embedded.vtt'
            proc = subprocess.run(
                ['ffmpeg', '-y', '-i', str(file_path), '-map', '0:s:0', str(embedded)],
                capture_output=True,
                text=True,
                encoding='utf-8',
                errors='replace',
            )
            if proc.returncode == 0 and embedded.exists() and embedded.stat().st_size > 20:
                sub_file = embedded

    kf_path: str | None = None
    kf_times: list[str] = []
    sc_frames: list[dict] = []
    duration = probe_duration(file_path) if ext in MEDIA_EXTS else 0.0
    if keyframes and ext in VIDEO_EXTS:
        kf_path, kf_times = extract_keyframes_montage(file_path, work_dir / 'keyframes.jpg', duration=duration)
    if scene_frames and ext in VIDEO_EXTS:
        sc_frames = extract_scene_frames(file_path, work_dir / 'scenes', threshold=scene_threshold, max_frames=scene_max, duration=duration)

    if sub_file:
        raw = sub_file.read_text(encoding='utf-8', errors='replace')
        cues = parse_json3(raw) if sub_file.suffix.lower() == '.json3' else parse_vtt_or_srt(raw)
        transcript = dedupe_and_merge_cues(cues, platform='local')
        out_path = work_dir / 'transcript.md'
        out_path.write_text(transcript, encoding='utf-8')
        return {
            'platform': 'local',
            'url': str(file_path.resolve()),
            'title': file_path.stem,
            'author': '',
            'duration': int(duration),
            'durationText': format_ts(duration) if duration else '',
            'chapters': [],
            'description': '',
            'hasTranscript': bool(transcript.strip()),
            'transcriptMethod': 'subtitle',
            'transcriptPath': str(out_path.resolve()),
            'transcriptChars': len(transcript),
            'subtitleSource': str(sub_file.resolve()),
            'keyframesPath': kf_path,
            'keyframeTimes': kf_times,
            'sceneFrames': sc_frames,
        }

    if ext in MEDIA_EXTS and enable_asr:
        asr = asr_sensevoice.transcribe_audio(file_path, platform='local')
        out_path = work_dir / 'transcript.md'
        out_path.write_text(asr['transcript'], encoding='utf-8')
        sparse = is_sparse_transcript(asr['transcript'], duration)
        note = ''
        if sparse and ext in VIDEO_EXTS:
            if not kf_path:
                kf_path, kf_times = extract_keyframes_montage(file_path, work_dir / 'keyframes.jpg', duration=duration)
            if not sc_frames:
                sc_frames = extract_scene_frames(file_path, work_dir / 'scenes', threshold=scene_threshold, max_frames=scene_max, duration=duration)
            note = '语音内容极少（疑似纯 BGM / 画面硬字幕视频），已自动触发关键帧拼图与场景切换抽帧'
        return {
            'platform': 'local',
            'url': str(file_path.resolve()),
            'title': file_path.stem,
            'author': '',
            'duration': int(duration),
            'durationText': format_ts(duration) if duration else '',
            'chapters': [],
            'description': '',
            'hasTranscript': bool(asr['transcript'].strip()),
            'sparseTranscript': sparse,
            'transcriptMethod': 'asr-sensevoice',
            'transcriptPath': str(out_path.resolve()),
            'transcriptChars': len(asr['transcript']),
            'asrSeconds': asr['elapsedSeconds'],
            'keyframesPath': kf_path,
            'keyframeTimes': kf_times,
            'sceneFrames': sc_frames,
            'note': note,
        }

    return {
        'platform': 'local',
        'url': str(file_path.resolve()),
        'title': file_path.stem,
        'author': '',
        'duration': int(duration),
        'durationText': format_ts(duration) if duration else '',
        'chapters': [],
        'description': '',
        'hasTranscript': False,
        'transcriptMethod': '',
        'transcriptPath': None,
        'transcriptChars': 0,
        'keyframesPath': kf_path,
        'keyframeTimes': kf_times,
        'sceneFrames': sc_frames,
        'note': '未找到字幕文件且已关闭离线转写（--no-asr）',
    }


def extract_with_ytdlp(
    url: str,
    platform: str,
    out_dir: Path,
    preferred_langs: list[str],
    cookie_browser: str | None = None,
    cookies_file: str | None = None,
    enable_asr: bool = True,
    force_asr: bool = False,
    keyframes: bool = False,
    scene_frames: bool = False,
    scene_threshold: float = 0.25,
    scene_max: int = 24,
) -> dict:
    cookie_args: list[str] = []
    if platform == 'bilibili':
        if cookies_file and Path(cookies_file).exists():
            cookie_args = ['--cookies', cookies_file]
        elif cookie_browser:
            cookie_args = ['--cookies-from-browser', cookie_browser]

    meta_cmd = ['yt-dlp', '--dump-single-json', '--skip-download', '--no-playlist', '--no-warnings', *cookie_args, url]
    proc = subprocess.run(meta_cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=60)
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout).strip()
        raise RuntimeError(f'yt-dlp 获取视频信息失败：{err[:400]}')

    info = json.loads(proc.stdout)
    vid = str(info.get('id') or slugify(url))
    title = str(info.get('title') or vid).strip()
    author = str(info.get('uploader') or info.get('channel') or '').strip()
    webpage_url = str(info.get('webpage_url') or url)
    # 去掉 B 站分享跟踪参数 vd_source
    if platform == 'bilibili':
        sp = urllib.parse.urlsplit(webpage_url)
        qs = urllib.parse.parse_qs(sp.query)
        qs.pop('vd_source', None)
        webpage_url = urllib.parse.urlunsplit((sp.scheme, sp.netloc, sp.path, urllib.parse.urlencode(qs, doseq=True), ''))

    duration = int(info.get('duration') or 0)
    description = str(info.get('description') or '').strip()
    chapters = [
        {
            'start': int(ch.get('start_time') or 0),
            'time': format_ts(ch.get('start_time') or 0),
            'title': str(ch.get('title') or '').strip(),
        }
        for ch in (info.get('chapters') or [])
        if ch.get('title')
    ]

    subtitles = info.get('subtitles') or {}
    auto_captions = info.get('automatic_captions') or {}
    lang, is_auto = (None, False) if force_asr else pick_best_lang(subtitles, auto_captions, preferred_langs)

    work_dir = out_dir / f'{platform}_{slugify(vid)}'
    work_dir.mkdir(parents=True, exist_ok=True)

    transcript_path: str | None = None
    transcript_chars = 0
    transcript_method = ''
    asr_seconds = None
    note = ''

    # 1. 优先拉取平台字幕（零算力）
    if lang:
        for old in work_dir.glob('sub.*'):
            old.unlink(missing_ok=True)
        sub_flag = '--write-auto-subs' if is_auto else '--write-subs'
        sub_cmd = [
            'yt-dlp',
            '--skip-download',
            '--no-playlist',
            '--no-warnings',
            sub_flag,
            '--sub-langs',
            lang,
            '--sub-format',
            'vtt/srt/json3/best',
            '-o',
            str(work_dir / 'sub.%(ext)s'),
            *cookie_args,
            url,
        ]
        sub_proc = subprocess.run(sub_cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=60)
        sub_files = [p for p in work_dir.glob('sub.*') if p.suffix.lower() in SUBTITLE_EXTS]
        if sub_proc.returncode == 0 and sub_files:
            sf = sub_files[0]
            raw = sf.read_text(encoding='utf-8', errors='replace')
            cues = parse_json3(raw) if sf.suffix.lower() == '.json3' else parse_vtt_or_srt(raw)
            transcript = dedupe_and_merge_cues(cues, url=webpage_url, platform=platform)
            if transcript.strip():
                out_path = work_dir / 'transcript.md'
                out_path.write_text(transcript, encoding='utf-8')
                transcript_path = str(out_path.resolve())
                transcript_chars = len(transcript)
                transcript_method = 'subtitle'

    # 2. 无字幕时自动降级到纯 CPU 离线 SenseVoice-small 转写
    if not transcript_path and enable_asr:
        audio_file: Path | None = None
        try:
            print('未找到现成字幕，正在下载音轨并用 SenseVoice-small 纯 CPU 离线转写...', file=sys.stderr, flush=True)
            audio_file = download_audio_ytdlp(url, work_dir, cookie_args)
            asr = asr_sensevoice.transcribe_audio(audio_file, url=webpage_url, platform=platform)
            if asr['transcript'].strip():
                out_path = work_dir / 'transcript.md'
                out_path.write_text(asr['transcript'], encoding='utf-8')
                transcript_path = str(out_path.resolve())
                transcript_chars = len(asr['transcript'])
                transcript_method = 'asr-sensevoice'
                asr_seconds = asr['elapsedSeconds']
        except Exception as e:
            note = f'离线转写失败：{e}'
        finally:
            if audio_file:
                audio_file.unlink(missing_ok=True)
    elif not transcript_path:
        if platform == 'bilibili' and not cookie_args:
            note = '未检测到公开字幕（已关闭离线转写 --no-asr）；可在浏览器用 Weave 剪藏扩展一键抓 B 站字幕，或去掉 --no-asr 启用离线转写'
        else:
            note = '该视频无可用字幕轨（已关闭离线转写 --no-asr）'

    # 3. 检测无人声/纯 BGM 兜底 + 关键帧拼图 + 场景切换高清帧
    transcript_text = Path(transcript_path).read_text(encoding='utf-8', errors='replace') if transcript_path else ''
    sparse = (not transcript_path) or is_sparse_transcript(transcript_text, duration)
    auto_visual = enable_asr and sparse and transcript_method in {'', 'asr-sensevoice'}
    need_kf = keyframes or auto_visual
    need_scene = scene_frames or auto_visual

    kf_path: str | None = None
    kf_times: list[str] = []
    sc_frames: list[dict] = []
    if need_kf or need_scene:
        if auto_visual and not (keyframes or scene_frames):
            print('检测到语音内容极少（疑似纯 BGM / 画面硬字幕视频），自动切换视觉抽帧...', file=sys.stderr, flush=True)
        kf_vid = download_lowres_video_ytdlp(url, work_dir, cookie_args, max_height=720 if need_scene else 480)
        if kf_vid:
            try:
                if need_kf:
                    kf_path, kf_times = extract_keyframes_montage(kf_vid, work_dir / 'keyframes.jpg', duration=duration)
                if need_scene:
                    sc_frames = extract_scene_frames(
                        kf_vid,
                        work_dir / 'scenes',
                        threshold=scene_threshold,
                        max_frames=scene_max,
                        duration=duration,
                    )
            finally:
                kf_vid.unlink(missing_ok=True)
        if auto_visual and (kf_path or sc_frames):
            note = '语音内容极少（疑似纯 BGM / 画面硬字幕视频），已自动触发关键帧拼图与场景切换高清抽帧，请结合画面提取字幕与要点'

    return {
        'platform': platform,
        'url': webpage_url,
        'title': title,
        'author': author,
        'duration': duration,
        'durationText': format_ts(duration) if duration else '',
        'uploadDate': str(info.get('upload_date') or ''),
        'chapters': chapters,
        'description': description[:2000],
        'subtitleLang': lang,
        'subtitleAuto': is_auto if lang else None,
        'availableSubLangs': sorted(set(list(subtitles.keys()) + list(auto_captions.keys())))[:20],
        'hasTranscript': bool(transcript_path),
        'sparseTranscript': sparse,
        'transcriptMethod': transcript_method,
        'transcriptPath': transcript_path,
        'transcriptChars': transcript_chars,
        'asrSeconds': asr_seconds,
        'keyframesPath': kf_path,
        'keyframeTimes': kf_times,
        'sceneFrames': sc_frames,
        'note': note,
    }


def main() -> int:
    pkg_root = Path(__file__).resolve().parent.parent
    load_env(pkg_root / '.env')

    parser = argparse.ArgumentParser(description='提取视频/播客/本地文件的元数据、时间戳文稿（字幕优先 + 离线 SenseVoice 兜底）及可选关键帧拼图')
    parser.add_argument('target', help='视频 / 播客 URL 或本地视频/字幕路径')
    parser.add_argument('--langs', default=','.join(DEFAULT_LANGS), help='字幕语言优先级，逗号分隔')
    parser.add_argument('--out-dir', default=None, help='临时输出目录（默认 packages/media/tmp）')
    parser.add_argument('--no-asr', action='store_true', help='禁用无字幕时的 SenseVoice 离线转写')
    parser.add_argument('--asr', action='store_true', help='强制使用 SenseVoice 离线转写（忽略平台字幕）')
    parser.add_argument('--keyframes', action='store_true', help='额外生成 4×4 关键帧拼图（适合摄影教学 / PPT 视频）')
    parser.add_argument('--scene-frames', action='store_true', help='按画面场景切换自动截取高清独立帧（适合纯 BGM / 硬字幕 / PPT 翻页视频）')
    parser.add_argument('--scene-threshold', type=float, default=0.25, help='场景切换灵敏度阈值（默认 0.25，越小抓得越细）')
    parser.add_argument('--scene-max', type=int, default=24, help='场景切换最多截取帧数（默认 24）')
    parser.add_argument('--capture', default=None, help='仅按指定时间点（逗号分隔，如 "01:30,02:47,05:56"）截取 720p 高清配图帧')
    parser.add_argument('--cookie-browser', default=os.environ.get('BILI_COOKIE_BROWSER') or None, help='B 站读取浏览器 Cookie（chrome / edge）')
    parser.add_argument('--cookies', default=os.environ.get('BILI_COOKIES_FILE') or None, help='Netscape 格式 cookies.txt 路径')
    args = parser.parse_args()

    out_dir = Path(args.out_dir) if args.out_dir else pkg_root / 'tmp'
    target = args.target.strip()
    langs = [x.strip() for x in args.langs.split(',') if x.strip()]
    enable_asr = not args.no_asr

    try:
        if args.capture:
            ts_list = parse_capture_times(args.capture)
            result = capture_for_target(
                target=target,
                timestamps=ts_list,
                out_dir=out_dir,
                cookie_browser=args.cookie_browser,
                cookies_file=args.cookies,
            )
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 0
        if not re.match(r'^https?://', target, re.I):
            result = extract_local(
                Path(target),
                out_dir,
                enable_asr=enable_asr,
                keyframes=args.keyframes,
                scene_frames=args.scene_frames,
                scene_threshold=args.scene_threshold,
                scene_max=args.scene_max,
            )
        else:
            platform = detect_platform(target)
            if platform == 'douyin':
                result = {
                    'platform': 'douyin',
                    'url': target,
                    'title': '',
                    'author': '',
                    'hasTranscript': False,
                    'transcriptMethod': '',
                    'transcriptPath': None,
                    'transcriptChars': 0,
                    'note': '抖音网页端有登录/验证限制，不做反爬绕过；把保存好的本地抖音视频路径发给我即可用 SenseVoice 离线转写总结，或直接贴文案',
                }
            elif platform == 'xiaoyuzhou':
                result = extract_xiaoyuzhou(target, out_dir, enable_asr=enable_asr)
            else:
                result = extract_with_ytdlp(
                    url=target,
                    platform=platform,
                    out_dir=out_dir,
                    preferred_langs=langs,
                    cookie_browser=args.cookie_browser,
                    cookies_file=args.cookies,
                    enable_asr=enable_asr,
                    force_asr=args.asr,
                    keyframes=args.keyframes,
                    scene_frames=args.scene_frames,
                    scene_threshold=args.scene_threshold,
                    scene_max=args.scene_max,
                )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except Exception as e:
        print(f'错误: {e}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
