#!/usr/bin/env python3
"""write_note.py — 统一将 PDF / 视频总结按 AGENTS.md 规范写入 vault/Inbox/ 并备份原档与日志。"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shutil
import sys
from pathlib import Path


ILLEGAL_CHARS = re.compile(r'[\\/:*?"<>|#^[\]\x00-\x1f]')


def sanitize_filename(title: str, max_len: int = 60) -> str:
    s = ILLEGAL_CHARS.sub(' ', title)
    s = re.sub(r'\s+', ' ', s).strip().strip('.').strip()
    return s[:max_len].strip()


def yaml_str(val: str) -> str:
    escaped = str(val or '').replace('\\', '\\\\').replace('"', '\\"').replace('\r', ' ').replace('\n', ' ').strip()
    return f'"{escaped}"'


DEFAULT_VAULT_CONFIG = {
    'inbox_folder': 'Assets/Inbox',
    'workbench_folder': 'Workbench',
    'notes_folder': 'Notes',
    'attachments_folder': 'Assets/Attachments',
    'clips_folder': 'Assets/Attachments/Clips',
    'pdf_folder': 'Assets/Attachments/PDF',
    'logs_folder': 'Assets/System/Logs',
    'attachment_bucket': 'month',
    'summary_max_chars': 80,
}


def _norm_dir(val: str, fallback: str) -> str:
    s = str(val or '').strip().replace('\\', '/').strip('/')
    return s or fallback


def load_vault_config(vault_dir: Path) -> dict:
    cfg = dict(DEFAULT_VAULT_CONFIG)
    cfg_file = vault_dir / 'Assets' / 'System' / 'Config.md'
    if not cfg_file.exists():
        return cfg
    text = cfg_file.read_text(encoding='utf-8', errors='replace')
    if not text.startswith('---'):
        return cfg
    end = text.find('\n---', 3)
    if end == -1:
        return cfg
    raw: dict[str, str] = {}
    for line in text[text.find('\n') + 1 : end].splitlines():
        m = re.match(r'^([a-zA-Z0-9_]+)\s*:\s*(.+)$', line)
        if m:
            raw[m.group(1)] = m.group(2).strip().strip('"').strip("'")
    for k in ('inbox_folder', 'workbench_folder', 'notes_folder', 'attachments_folder', 'clips_folder', 'pdf_folder', 'logs_folder'):
        if k in raw:
            cfg[k] = _norm_dir(raw[k], cfg[k])
    bucket = raw.get('attachment_bucket', '').lower()
    if bucket in {'month', 'flat'}:
        cfg['attachment_bucket'] = bucket
    try:
        n = int(raw.get('summary_max_chars', ''))
        if n >= 20:
            cfg['summary_max_chars'] = n
    except ValueError:
        pass
    return cfg


def load_legal_tags(vault_dir: Path) -> set[str]:
    tax = vault_dir / 'Assets' / 'System' / 'Taxonomy.md'
    if not tax.exists():
        return set()
    tags: set[str] = set()
    for line in tax.read_text(encoding='utf-8').splitlines():
        m = re.match(r'^\s*-\s+`([^`]+)`', line)
        if m:
            tags.add(m.group(1).strip())
    return tags


def exists_in_notes(vault_dir: Path, notes_folder: str, filename: str) -> bool:
    notes_dir = vault_dir / Path(*notes_folder.split('/'))
    if not notes_dir.exists():
        return False
    return any(p.is_file() for p in notes_dir.rglob(filename))


def unique_name(vault_dir: Path, cfg: dict, base: str, origin: str) -> str:
    inbox_dir = vault_dir / Path(*cfg['inbox_folder'].split('/'))
    pdf_dir = vault_dir / Path(*cfg['pdf_folder'].split('/'))
    clips_dir = vault_dir / Path(*cfg['clips_folder'].split('/'))
    for i in range(1, 51):
        name = base if i == 1 else f'{base} ({i})'
        if (inbox_dir / f'{name}.md').exists():
            continue
        if exists_in_notes(vault_dir, cfg['notes_folder'], f'{name}.md'):
            continue
        if origin == 'pdf' and (pdf_dir / f'{name}.pdf').exists():
            continue
        if origin == 'video' and (clips_dir / f'{name}-transcript.md').exists():
            continue
        return name
    raise RuntimeError(f'同名文件过多：{base}')


def append_log(vault_dir: Path, cfg: dict, date_str: str, time_str: str, skill: str, entry: str) -> None:
    log_dir = vault_dir / Path(*cfg['logs_folder'].split('/'))
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / f'{date_str}.md'
    block = f'\n## {time_str} {skill}\n- {entry}\n'
    if not log_file.exists():
        log_file.write_text(f'# AI 日志 {date_str}\n{block}', encoding='utf-8')
    else:
        with log_file.open('a', encoding='utf-8') as f:
            f.write(block)


def write_media_note(plan: dict, vault_dir: Path, dry_run: bool = False, now: dt.datetime | None = None) -> dict:
    origin = str(plan.get('origin') or '').strip()
    if origin not in {'pdf', 'video'}:
        raise ValueError(f'plan.origin 必须是 "pdf" 或 "video"，当前为：{origin!r}')

    cfg = load_vault_config(vault_dir)
    now = now or dt.datetime.now()
    date_str = now.strftime('%Y-%m-%d')
    time_str = now.strftime('%H:%M')

    title = str(plan.get('title') or '').strip()
    if not title:
        raise ValueError('plan.title 不能为空')

    base_name = sanitize_filename(title) or f'未命名{origin} {date_str}'
    name = unique_name(vault_dir, cfg, base_name, origin)
    note_rel = f'{cfg["inbox_folder"]}/{name}.md'

    legal = load_legal_tags(vault_dir)
    raw_tags = [str(t).lstrip('#').strip() for t in (plan.get('tags') or []) if str(t).strip()]
    valid_tags = [t for t in raw_tags if not legal or t in legal][:4]
    dropped_tags = [t for t in raw_tags if legal and t not in legal]

    summary = str(plan.get('summary') or '').strip()[: int(cfg['summary_max_chars'])]
    highlights = [str(h).strip() for h in (plan.get('highlights') or []) if str(h).strip()][:5]
    source = str(plan.get('source') or '').strip()
    author = str(plan.get('author') or '').strip()
    ai_rec = str(plan.get('ai_recommend') or '').strip()
    if ai_rec not in {'learn', 'skip'}:
        ai_rec = ''
    ai_reason = str(plan.get('ai_reason') or '').strip()[:50]
    body = str(plan.get('body') or '').strip()

    original_rel = ''
    pdf_file = Path(plan['pdfFile']) if plan.get('pdfFile') else None
    transcript_file = Path(plan['transcriptFile']) if plan.get('transcriptFile') else None

    if origin == 'pdf' and pdf_file and pdf_file.exists():
        original_rel = f'{cfg["pdf_folder"]}/{name}.pdf'
    elif origin == 'video' and transcript_file and transcript_file.exists():
        original_rel = f'{cfg["clips_folder"]}/{name}-transcript.md'

    # 规划配图（默认按 YYYY-MM 分桶，Config.md 设 attachment_bucket: flat 时直接平铺）
    month_str = now.strftime('%Y-%m')
    img_dir_rel = cfg['attachments_folder'] if cfg['attachment_bucket'] == 'flat' else f'{cfg["attachments_folder"]}/{month_str}'
    stamp = now.strftime('%Y%m%d-%H%M%S')
    planned_images: list[tuple[Path, str, str]] = []
    for idx, item in enumerate(plan.get('images') or [], start=1):
        if isinstance(item, str):
            src_str, placeholder = item.strip(), f'{{{{IMG_{idx}}}}}'
        elif isinstance(item, dict):
            src_str = str(item.get('src') or item.get('path') or '').strip()
            placeholder = str(item.get('placeholder') or f'{{{{IMG_{idx}}}}}').strip()
        else:
            continue
        if not src_str:
            continue
        src_p = Path(src_str)
        if not src_p.exists():
            continue
        ext = (src_p.suffix or '.jpg').lower()
        img_rel = f'{img_dir_rel}/{stamp}-{idx:02d}{ext}'
        planned_images.append((src_p, img_rel, placeholder))

    if dry_run:
        return {
            'ok': True,
            'dryRun': True,
            'path': note_rel,
            'title': title,
            'original': original_rel,
            'images': [rel for _, rel, _ in planned_images],
            'tags': valid_tags,
            'droppedTags': dropped_tags,
        }

    # 1. 备份原档与配图（只复制，绝不删改原文件）
    if origin == 'pdf' and pdf_file and pdf_file.exists():
        dst = vault_dir / Path(*original_rel.split('/'))
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(pdf_file, dst)
    elif origin == 'video' and transcript_file and transcript_file.exists():
        dst = vault_dir / Path(*original_rel.split('/'))
        dst.parent.mkdir(parents=True, exist_ok=True)
        raw_t = transcript_file.read_text(encoding='utf-8', errors='replace').strip()
        header = f'# {title}（字幕原稿）\n\n- 来源：{source}\n- 作者：{author}\n- 归档日期：{date_str}\n\n---\n\n'
        dst.write_text(header + raw_t + '\n', encoding='utf-8')

    saved_images: list[str] = []
    unplaced_embeds: list[str] = []
    for src_p, img_rel, placeholder in planned_images:
        dst_img = vault_dir / img_rel
        dst_img.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_p, dst_img)
        saved_images.append(img_rel)
        embed = f'![[{img_rel}]]'
        if placeholder and placeholder in body:
            body = body.replace(placeholder, embed)
        else:
            unplaced_embeds.append(embed)
    if unplaced_embeds:
        body = (body + '\n\n' + '\n\n'.join(unplaced_embeds)).strip()

    # 2. 按 AGENTS.md 第 2 节字段顺序写 frontmatter
    fm_lines = [
        '---',
        'type: source',
        f'origin: {origin}',
        'status: inbox',
        f'created: {date_str}',
        f'updated: {date_str}',
        f'tags: [{", ".join(valid_tags)}]',
        f'summary: {yaml_str(summary)}',
        f'source: {yaml_str(source)}',
        f'author: {yaml_str(author)}',
        f'original: {yaml_str(f"[[{original_rel}]]") if original_rel else chr(34) + chr(34)}',
        'related: []',
        f'ai_recommend: {ai_rec if ai_rec else chr(34) + chr(34)}',
        f'ai_reason: {yaml_str(ai_reason)}',
        '---',
    ]

    abstract_lines = ['> [!abstract] AI 摘要']
    if summary:
        abstract_lines.append(f'> {summary}')
        if highlights:
            abstract_lines.append('>')
            abstract_lines.append('> 要点：')
            for idx, h in enumerate(highlights, start=1):
                abstract_lines.append(f'> {idx}. {h}')
    else:
        abstract_lines.append('> （待 AI 填写）')

    note_text = '\n\n'.join(
        [
            '\n'.join(fm_lines),
            '\n'.join(abstract_lines),
            '## 我的笔记',
            f'## 正文\n\n{body}' if body else '## 正文',
        ]
    ) + '\n'

    note_path = vault_dir / Path(*note_rel.split('/'))
    note_path.parent.mkdir(parents=True, exist_ok=True)
    note_path.write_text(note_text, encoding='utf-8')

    # 3. 写 AI 日志
    skill_name = f'weave-{origin}'
    tag_info = f'，标签 {", ".join(valid_tags)}' if valid_tags else ''
    append_log(vault_dir, cfg, date_str, time_str, skill_name, f'[[{name}]]：{ai_rec or "inbox"}{tag_info}')

    return {
        'ok': True,
        'dryRun': False,
        'path': note_rel,
        'title': title,
        'original': original_rel,
        'images': saved_images,
        'tags': valid_tags,
        'droppedTags': dropped_tags,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description='按 Weave 规范写入 PDF / 视频总结到 Weave/Inbox/')
    parser.add_argument('--plan', required=True, help='JSON 计划文件路径')
    parser.add_argument('--vault', default=None, help='Vault 目录（默认仓库里的 vault/）')
    parser.add_argument('--dry-run', action='store_true', help='预览模式，不写文件')
    args = parser.parse_args()

    pkg_root = Path(__file__).resolve().parent.parent
    repo_root = pkg_root.parent.parent
    user_cfg_vault = None
    try:
        user_cfg_file = Path.home() / '.weave' / 'config.json'
        if user_cfg_file.exists():
            user_cfg = json.loads(user_cfg_file.read_text(encoding='utf-8'))
            if isinstance(user_cfg, dict) and str(user_cfg.get('vaultPath', '')).strip():
                user_cfg_vault = Path(str(user_cfg['vaultPath']).strip())
    except Exception:
        user_cfg_vault = None
    default_vault = user_cfg_vault or (
        repo_root / 'Weave' if (repo_root / 'Weave').exists() else (
            repo_root / 'vault' if (repo_root / 'vault').exists() else repo_root / 'Weave'
        )
    )
    vault_dir = Path(args.vault or os.environ.get('WEAVE_VAULT') or os.environ.get('PKM_VAULT') or default_vault).resolve()

    try:
        plan = json.loads(Path(args.plan).read_text(encoding='utf-8'))
        res = write_media_note(plan, vault_dir, dry_run=args.dry_run)
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0
    except Exception as e:
        print(f'错误: {e}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
