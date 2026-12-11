#!/usr/bin/env python3
"""packages/media 单元测试：PDF 提取（文字版 + 扫描页）、字幕清洗、本地文件与规范写入。"""

from __future__ import annotations

import datetime as dt
import json
import shutil
import sys
import tempfile
from pathlib import Path

import pymupdf

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'scripts'))

import extract_pdf  # noqa: E402
import extract_video  # noqa: E402
import asr_sensevoice  # noqa: E402
import write_note  # noqa: E402


passed = 0
failed = 0


def test(name: str):
    def wrap(fn):
        global passed, failed
        try:
            fn()
            passed += 1
            print(f'  ✔ {name}')
        except Exception as e:
            failed += 1
            print(f'  ✘ {name}\n    {e}')
        return fn
    return wrap


print('packages/media 单元测试')


@test('extract_pdf：混合版 PDF（第 1 页文字 + 第 2 页扫描图）自动识别并渲染扫描页')
def _():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        pdf_path = tmp / 'sample.pdf'
        doc = pymupdf.open()
        # 第 1 页：文字页
        p1 = doc.new_page()
        p1.insert_text((72, 72), 'Chapter 1: AI Agent Architecture. ' * 8, fontsize=12)
        # 第 2 页：无文字的图形页（模拟扫描页）
        p2 = doc.new_page()
        p2.draw_rect(pymupdf.Rect(50, 50, 200, 200), color=(0, 0, 1), fill=(0.9, 0.9, 1))
        doc.set_toc([[1, 'Chapter 1', 1], [1, 'Scanned Appendix', 2]])
        doc.set_metadata({'title': 'Agent Paper', 'author': 'Alice'})
        doc.save(str(pdf_path))
        doc.close()

        res = extract_pdf.extract_pdf(pdf_path, tmp / 'out')
        assert res['mode'] == 'mixed', res['mode']
        assert res['textPages'] == 1
        assert res['scannedPages'] == [2]
        assert res['title'] == 'Agent Paper'
        assert res['author'] == 'Alice'
        assert len(res['toc']) == 2
        assert len(res['renderedImages']) == 1
        assert res['renderedImages'][0]['page'] == 2
        assert Path(res['renderedImages'][0]['path']).exists()
        text = Path(res['textFile']).read_text(encoding='utf-8')
        assert 'AI Agent Architecture' in text
        assert '## Page 2' in text


@test('extract_pdf：超过 20 页纯扫描 PDF 默认提示指定页码范围，不盲目全量渲染')
def _():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        pdf_path = tmp / 'big_scan.pdf'
        doc = pymupdf.open()
        for _ in range(25):
            doc.new_page()
        doc.save(str(pdf_path))
        doc.close()

        res1 = extract_pdf.extract_pdf(pdf_path, tmp / 'out1')
        assert res1['mode'] == 'scanned'
        assert res1['needsPageRange'] is True
        assert res1['renderedImages'] == []

        res2 = extract_pdf.extract_pdf(pdf_path, tmp / 'out2', pages_spec='1-3')
        assert res2['needsPageRange'] is False
        assert len(res2['renderedImages']) == 3


@test('extract_video：VTT 滚动字幕去重 + 可点击 YouTube/B 站时间戳链接')
def _():
    vtt = """WEBVTT
Kind: captions
Language: en

00:00:01.000 --> 00:00:03.000
Hello everyone

00:00:03.000 --> 00:00:05.000
Hello everyone <00:00:03.500><c>welcome to this demo</c>

00:00:35.000 --> 00:00:38.000
Now let's look at the architecture.
"""
    cues = extract_video.parse_vtt_or_srt(vtt)
    merged = extract_video.dedupe_and_merge_cues(cues, url='https://www.youtube.com/watch?v=abc123', platform='youtube')
    assert merged.count('Hello everyone') == 1, merged
    assert 'welcome to this demo' in merged
    assert '[00:01](https://www.youtube.com/watch?v=abc123&t=1)' in merged
    assert '[00:35](https://www.youtube.com/watch?v=abc123&t=35)' in merged

    bili_link = extract_video.timestamp_link(125, 'https://www.bilibili.com/video/BV1xx411c7mD', 'bilibili')
    assert bili_link == '[02:05](https://www.bilibili.com/video/BV1xx411c7mD?t=125)'


@test('extract_video：SRT 与 JSON3 解析 + 本地字幕文件提取')
def _():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        srt = tmp / 'demo.srt'
        srt.write_text('1\n00:00:02,000 --> 00:00:05,000\n第一句话\n\n2\n00:00:40,000 --> 00:00:45,000\n第二段内容\n', encoding='utf-8')
        res = extract_video.extract_local(srt, tmp / 'out')
        assert res['hasTranscript'] is True
        text = Path(res['transcriptPath']).read_text(encoding='utf-8')
        assert '[00:02] 第一句话' in text
        assert '[00:40] 第二段内容' in text

        j3 = json.dumps({'events': [{'tStartMs': 5000, 'segs': [{'utf8': 'JSON3 '}, {'utf8': '字幕'}]}]})
        cues = extract_video.parse_json3(j3)
        assert cues == [(5.0, 'JSON3 字幕')]


@test('write_note：PDF 与视频规范写入、过滤非法标签、备份原档、防重名、dry-run 与日志')
def _():
    with tempfile.TemporaryDirectory() as td:
        vault = Path(td) / 'vault'
        (vault / 'Assets' / 'System').mkdir(parents=True)
        (vault / 'Assets' / 'System' / 'Taxonomy.md').write_text('- `topic/ai/agent` — Agent\n- `topic/productivity` — 效率\n', encoding='utf-8')

        src_pdf = Path(td) / 'orig.pdf'
        src_pdf.write_bytes(b'%PDF-1.4 sample')
        src_tr = Path(td) / 'tr.md'
        src_tr.write_text('[00:00] 字幕正文\n', encoding='utf-8')

        now = dt.datetime(2026, 12, 3, 10, 0)

        # dry-run 不写文件
        dry = write_note.write_media_note(
            {'origin': 'pdf', 'title': '测试论文', 'tags': ['topic/ai/agent', 'bad/tag'], 'summary': '一句话。', 'pdfFile': str(src_pdf)},
            vault,
            dry_run=True,
            now=now,
        )
        assert dry['dryRun'] is True
        assert dry['droppedTags'] == ['bad/tag']
        assert not (vault / 'Assets' / 'Inbox' / '测试论文.md').exists()

        # 正式写入 PDF
        r1 = write_note.write_media_note(
            {
                'origin': 'pdf',
                'title': '测试论文',
                'source': 'orig.pdf',
                'author': 'Alice',
                'tags': ['topic/ai/agent', 'illegal/tag'],
                'summary': '提出了一种高效工作流。',
                'highlights': ['要点一', '要点二'],
                'ai_recommend': 'learn',
                'ai_reason': '核心方法值得学习',
                'body': '### 第一章（p. 1）\n内容',
                'pdfFile': str(src_pdf),
            },
            vault,
            now=now,
        )
        assert r1['path'] == 'Assets/Inbox/测试论文.md'
        assert (vault / 'Assets' / 'Attachments' / 'PDF' / '测试论文.pdf').exists()
        assert src_pdf.exists(), '原 PDF 不应被删除'
        note1 = (vault / r1['path']).read_text(encoding='utf-8')
        assert 'origin: pdf\nstatus: inbox\ncreated: 2026-12-03\n' in note1
        assert 'tags: [topic/ai/agent]' in note1
        assert 'original: "[[Assets/Attachments/PDF/测试论文.pdf]]"' in note1
        assert '> 1. 要点一' in note1

        # 验证 Notes/ 分类子目录里的同名笔记也会触发防重名
        (vault / 'Notes' / 'AI').mkdir(parents=True, exist_ok=True)
        (vault / 'Notes' / 'AI' / '测试论文 (2).md').write_text('filed', encoding='utf-8')

        # 同名视频写入防重名 + 字幕备份 + 配图复制与占位符替换
        img1 = Path(td) / 'cap1.jpg'
        img2 = Path(td) / 'cap2.png'
        img1.write_bytes(b'\xff\xd8\xff\xe0fakejpg')
        img2.write_bytes(b'\x89PNG\r\n\x1a\nfakepng')
        r2 = write_note.write_media_note(
            {
                'origin': 'video',
                'title': '测试论文',
                'source': 'https://youtu.be/xyz',
                'author': 'Bob',
                'tags': ['topic/productivity'],
                'summary': '视频拆解了测试论文。',
                'ai_recommend': 'skip',
                'ai_reason': '已看原论文',
                'body': '- [00:00](https://youtu.be/xyz?t=0) 开头\n\n{{IMG_1}}',
                'images': [str(img1), str(img2)],
                'transcriptFile': str(src_tr),
            },
            vault,
            now=now,
        )
        assert r2['path'] == 'Assets/Inbox/测试论文 (3).md'
        assert (vault / 'Assets' / 'Attachments' / 'Clips' / '测试论文 (3)-transcript.md').exists()
        assert len(r2['images']) == 2, r2['images']
        assert r2['images'][0] == 'Assets/Attachments/2026-12/20261203-100000-01.jpg'
        assert r2['images'][1] == 'Assets/Attachments/2026-12/20261203-100000-02.png'
        assert (vault / r2['images'][0]).exists() and (vault / r2['images'][1]).exists()
        note2 = (vault / r2['path']).read_text(encoding='utf-8')
        assert f'![[{r2["images"][0]}]]' in note2
        assert f'![[{r2["images"][1]}]]' in note2
        assert '{{IMG_1}}' not in note2
        log = (vault / 'Assets' / 'System' / 'Logs' / '2026-12-03.md').read_text(encoding='utf-8')
        assert 'weave-pdf' in log and 'weave-video' in log

        # 验证 Config.md 覆盖 attachment_bucket: flat 与 summary_max_chars
        (vault / 'Assets' / 'System' / 'Config.md').write_text(
            '---\nattachment_bucket: flat\nsummary_max_chars: 25\n---\n',
            encoding='utf-8',
        )
        r3 = write_note.write_media_note(
            {
                'origin': 'video',
                'title': '平铺配图测试',
                'summary': '这是一段超过二十五个字的测试摘要内容用来验证截断生效。',
                'body': '{{IMG_1}}',
                'images': [str(img1)],
            },
            vault,
            now=now,
        )
        assert r3['images'] == ['Assets/Attachments/20261203-100000-01.jpg'], r3['images']
        note3 = (vault / r3['path']).read_text(encoding='utf-8')
        assert 'summary: "这是一段超过二十五个字的测试摘要内容用来验证截断生"' in note3


@test('extract_video：parse_capture_times 与 ffmpeg 指定时间点高清截帧')
def _():
    import subprocess

    ts = extract_video.parse_capture_times('00:01, 0:02.5, 1, 3')
    assert [int(round(x)) for x in ts] == [1, 2, 3] or [int(x) for x in ts] == [1, 2, 3], ts

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        vid = tmp / 'demo.mp4'
        proc = subprocess.run(
            ['ffmpeg', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:s=640x360:d=4', '-pix_fmt', 'yuv420p', str(vid)],
            capture_output=True,
            text=True,
        )
        assert proc.returncode == 0 and vid.exists(), proc.stderr
        caps = extract_video.capture_video_frames(vid, [0.5, 2.5], tmp / 'caps')
        assert len(caps) == 2, caps
        assert all(Path(c['path']).exists() and Path(c['path']).stat().st_size > 100 for c in caps)


@test('extract_video：is_sparse_transcript 识别纯 BGM + scene_frames 捕获画面切换帧')
def _():
    import subprocess

    assert extract_video.is_sparse_transcript('[00:00] 音乐', duration=80) is True
    assert extract_video.is_sparse_transcript('[00:00] ' + '今天讲户外闪光灯与自然光混合曝光原理。' * 5, duration=80) is False

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        vid = tmp / 'slides.mp4'
        # 合成 3 页明显切换的彩色片段（0-3s 黑, 3-6s 白, 6-9s 红），验证场景切换检测
        proc = subprocess.run(
            [
                'ffmpeg', '-y', '-v', 'error',
                '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=3',
                '-f', 'lavfi', '-i', 'color=c=white:s=640x360:d=3',
                '-f', 'lavfi', '-i', 'color=c=red:s=640x360:d=3',
                '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
                '-map', '[v]', '-pix_fmt', 'yuv420p', str(vid),
            ],
            capture_output=True,
            text=True,
        )
        assert proc.returncode == 0 and vid.exists(), proc.stderr
        scenes = extract_video.extract_scene_frames(vid, tmp / 'scenes', threshold=0.25, min_gap=1.5, duration=9.0)
        assert len(scenes) >= 3, scenes
        assert all(Path(s['path']).exists() and Path(s['path']).stat().st_size > 100 for s in scenes)


@test('asr_sensevoice：使用自带中文样例音频实测纯 CPU 离线转写')
def _():
    zh_wav = asr_sensevoice.default_models_root() / asr_sensevoice.MODEL_DIR_NAME / 'test_wavs' / 'zh.wav'
    if not zh_wav.exists():
        print('    (跳过：尚未下载模型)')
        return
    res = asr_sensevoice.transcribe_audio(zh_wav, platform='local')
    assert res['transcript'].strip(), res
    assert '[00:00]' in res['transcript'], res['transcript']
    print(f'    → 识别结果（{res["elapsedSeconds"]}s）：{res["transcript"].strip()}')


print(f'\n{passed} 通过，{failed} 失败')
sys.exit(1 if failed else 0)
