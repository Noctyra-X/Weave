#!/usr/bin/env python3
"""extract_pdf.py — 使用 pymupdf 提取 PDF 目录、分页纯文本，并自动检测/渲染扫描页（零本地 GPU）。"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

import pymupdf


MIN_TEXT_CHARS_PER_PAGE = 30
MAX_AUTO_RENDER_SCANS = 20


def slugify(name: str) -> str:
    s = re.sub(r'[\\/:*?"<>|\s]+', '_', name).strip('_')
    return (s or 'pdf')[:48]


def sha256_short(file_path: Path) -> str:
    h = hashlib.sha256()
    with file_path.open('rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()[:16]


def parse_page_ranges(spec: str, total: int) -> list[int]:
    """解析 1-based 页码范围，如 '1-5,8,10-12' -> 升序去重列表。"""
    pages: set[int] = set()
    for part in spec.split(','):
        part = part.strip()
        if not part:
            continue
        if '-' in part:
            a_str, b_str = part.split('-', 1)
            a = max(1, int(a_str.strip()))
            b = min(total, int(b_str.strip()))
            if a <= b:
                pages.update(range(a, b + 1))
        else:
            p = int(part)
            if 1 <= p <= total:
                pages.add(p)
    return sorted(pages)


def extract_pdf(
    pdf_path: Path,
    out_dir: Path,
    pages_spec: str | None = None,
    render_scans: bool = True,
    render_all: bool = False,
    dpi: int = 150,
) -> dict:
    if not pdf_path.exists():
        raise FileNotFoundError(f'找不到 PDF 文件：{pdf_path}')

    file_hash = sha256_short(pdf_path)
    work_dir = out_dir / f'{slugify(pdf_path.stem)}_{file_hash[:8]}'
    work_dir.mkdir(parents=True, exist_ok=True)

    doc = pymupdf.open(str(pdf_path))
    try:
        total = len(doc)
        meta = doc.metadata or {}
        raw_toc = doc.get_toc(simple=True) or []
        toc = [{'level': int(lvl), 'title': str(t).strip(), 'page': int(pg)} for lvl, t, pg in raw_toc if str(t).strip()]

        selected = parse_page_ranges(pages_spec, total) if pages_spec else list(range(1, total + 1))
        if not selected:
            raise ValueError(f'无效的页码范围：{pages_spec}（总页数 {total}）')

        scanned_pages: list[int] = []
        text_pages = 0
        chunks: list[str] = []
        total_chars = 0

        for pno in selected:
            page = doc[pno - 1]
            text = (page.get_text('text') or '').strip()
            clean_len = len(re.sub(r'\s+', '', text))
            total_chars += clean_len
            if clean_len < MIN_TEXT_CHARS_PER_PAGE:
                scanned_pages.append(pno)
                chunks.append(f'## Page {pno}\n\n（扫描页 / 几乎无内嵌文字，已标记为待看图）')
            else:
                text_pages += 1
                chunks.append(f'## Page {pno}\n\n{text}')

        if text_pages == 0 and scanned_pages:
            mode = 'scanned'
        elif scanned_pages:
            mode = 'mixed'
        else:
            mode = 'text'

        text_file = work_dir / 'text.md'
        text_content = '\n\n'.join(chunks) + '\n'
        text_file.write_text(text_content, encoding='utf-8')

        # 扫描页 / 指定页面渲染为 PNG，供多模态 Agent 直接通过 read_file 读图（零本地 OCR 算力）
        pages_to_render: list[int] = []
        needs_page_range = False
        if render_all:
            if len(selected) > MAX_AUTO_RENDER_SCANS and not pages_spec:
                needs_page_range = True
            else:
                pages_to_render = selected
        elif render_scans and scanned_pages:
            if len(scanned_pages) > MAX_AUTO_RENDER_SCANS and not pages_spec:
                needs_page_range = True
            else:
                pages_to_render = scanned_pages

        rendered_images: list[dict] = []
        if pages_to_render:
            zoom = dpi / 72.0
            mat = pymupdf.Matrix(zoom, zoom)
            for pno in pages_to_render:
                pix = doc[pno - 1].get_pixmap(matrix=mat, alpha=False)
                img_path = work_dir / f'page-{pno:03d}.png'
                pix.save(str(img_path))
                rendered_images.append({'page': pno, 'path': str(img_path.resolve())})

        title = (meta.get('title') or '').strip() or pdf_path.stem
        author = (meta.get('author') or '').strip()

        return {
            'path': str(pdf_path.resolve()),
            'filename': pdf_path.name,
            'sha256': file_hash,
            'title': title,
            'author': author,
            'pageCount': total,
            'selectedCount': len(selected),
            'mode': mode,
            'textPages': text_pages,
            'scannedPages': scanned_pages,
            'totalChars': total_chars,
            'toc': toc[:80],
            'textFile': str(text_file.resolve()),
            'renderedImages': rendered_images,
            'needsPageRange': needs_page_range,
            'preview': text_content[:800],
        }
    finally:
        doc.close()


def main() -> int:
    parser = argparse.ArgumentParser(description='提取 PDF 目录、分页纯文本与扫描页图片')
    parser.add_argument('pdf', help='本地 PDF 文件路径')
    parser.add_argument('--pages', default=None, help='页码范围（1-based），例如 1-15,20')
    parser.add_argument('--no-render-scans', action='store_true', help='不渲染扫描页为 PNG')
    parser.add_argument('--render-all', action='store_true', help='将选定页全部渲染为 PNG（适合图表密集的论文）')
    parser.add_argument('--dpi', type=int, default=150, help='渲染 PNG 的 DPI（默认 150）')
    parser.add_argument('--out-dir', default=None, help='临时输出目录（默认 packages/media/tmp）')
    args = parser.parse_args()

    pkg_root = Path(__file__).resolve().parent.parent
    out_dir = Path(args.out_dir) if args.out_dir else pkg_root / 'tmp'

    try:
        result = extract_pdf(
            pdf_path=Path(args.pdf),
            out_dir=out_dir,
            pages_spec=args.pages,
            render_scans=not args.no_render_scans,
            render_all=args.render_all,
            dpi=args.dpi,
        )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except Exception as e:
        print(f'错误: {e}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
