import { MarkdownView, TFile, setIcon } from 'obsidian';
import type { NoteContext, WeaveAction } from './core';

const FAB_CLASS = 'weave-fab';

export type BannerActionHandler = (file: TFile, action: WeaveAction, view: MarkdownView) => Promise<void>;
export type StudyNoteHandler = (file: TFile, view: MarkdownView) => Promise<void>;

function statusMeta(ctx: NoteContext): { text: string; tone: string } {
  if (ctx.status === 'ready') return { text: '待入库', tone: 'green' };
  if (ctx.zone === 'inbox') {
    if (ctx.status === 'learning') return { text: '待移入', tone: 'orange' };
    return ctx.needsTriage ? { text: '待摘要', tone: 'muted' } : { text: '收集箱', tone: 'blue' };
  }
  if (ctx.status === 'learning' || ctx.type === 'source') return { text: '学习中', tone: 'orange' };
  return { text: '草稿', tone: 'purple' };
}

interface ButtonSpec {
  action: WeaveAction | 'create-study-note';
  label: string;
  icon: string;
  primary?: boolean;
  iconOnly?: boolean;
  tooltip?: string;
}

function buttonsFor(ctx: NoteContext): ButtonSpec[] {
  if (ctx.zone === 'inbox') {
    if (ctx.status === 'ready') {
      return [{ action: 'revert', label: '撤回', icon: 'rotate-ccw', iconOnly: true, tooltip: '撤回待入库' }];
    }
    if (ctx.status === 'learning') {
      return [
        { action: 'move-to-workbench', label: '移入工作台', icon: 'folder-input', primary: true },
        { action: 'mark-ready', label: '入库', icon: 'check', iconOnly: true, tooltip: '标记待入库（ready）' },
        { action: 'revert', label: '撤回', icon: 'rotate-ccw', iconOnly: true, tooltip: '撤回待决定' },
      ];
    }
    return [
      { action: 'start-learning', label: '学习', icon: 'book-open', primary: ctx.aiRecommend !== 'skip' },
      {
        action: 'mark-ready',
        label: '入库',
        icon: 'check',
        iconOnly: true,
        primary: ctx.aiRecommend === 'skip',
        tooltip: '不学，直接标记待入库（ready）',
      },
    ];
  }

  if (ctx.status === 'ready') {
    return [{ action: 'revert', label: '继续编辑', icon: 'rotate-ccw', iconOnly: true, tooltip: '撤回待入库，继续编辑' }];
  }
  return [
    {
      action: 'create-study-note',
      label: '学习笔记',
      icon: 'file-pen-line',
      iconOnly: true,
      tooltip: '新建关联学习笔记（右侧分屏并双链回原笔记）',
    },
    {
      action: 'mark-ready',
      label: '待入库',
      icon: 'check',
      primary: true,
      iconOnly: true,
      tooltip: '标记待入库（ready）',
    },
  ];
}

export function removeBanner(view: MarkdownView): void {
  const existing = view.containerEl.querySelectorAll(`.${FAB_CLASS}, .weave-banner`);
  existing.forEach((node) => node.remove());
}

/** 在 Inbox / Workbench 笔记左下角渲染极简毛玻璃悬浮操作胶囊（零 emoji，不打断顶部阅读留白） */
export function renderBanner(
  view: MarkdownView,
  file: TFile | null,
  ctx: NoteContext | null,
  onAction: BannerActionHandler,
  onCreateStudyNote?: StudyNoteHandler,
): void {
  removeBanner(view);
  if (!file || !ctx) return;

  const contentEl = view.containerEl.querySelector<HTMLElement>('.view-content');
  if (!contentEl) return;

  const fab = contentEl.createDiv({ cls: FAB_CLASS });

  // 状态小圆点 + 极简标签
  const meta = statusMeta(ctx);
  const statusEl = fab.createSpan({ cls: 'weave-fab-status' });
  statusEl.createSpan({ cls: `weave-fab-dot is-tone-${meta.tone}` });
  statusEl.createSpan({ text: meta.text });

  if (ctx.zone === 'inbox' && ctx.status !== 'ready' && ctx.aiRecommend) {
    const recText = ctx.aiRecommend === 'learn' ? 'AI 推荐学' : 'AI 建议跳过';
    statusEl.setAttr('title', ctx.aiReason ? `${recText}：${ctx.aiReason}` : recText);
  }

  fab.createSpan({ cls: 'weave-fab-sep' });

  // 紧凑单色 Lucide 按钮
  for (const spec of buttonsFor(ctx)) {
    if (spec.action === 'create-study-note' && !onCreateStudyNote) continue;
    const cls = [
      'weave-fab-btn',
      spec.primary ? 'is-primary' : '',
      spec.iconOnly ? 'is-icon-only' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const btn = fab.createEl('button', {
      type: 'button',
      cls,
      attr: {
        title: spec.tooltip || spec.label,
        'aria-label': spec.tooltip || spec.label,
      },
    });

    const ico = btn.createSpan({ cls: 'weave-fab-ico' });
    setIcon(ico, spec.icon);
    if (!spec.iconOnly) {
      btn.createSpan({ text: spec.label });
    }

    btn.addEventListener('click', (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      btn.disabled = true;
      const task =
        spec.action === 'create-study-note'
          ? onCreateStudyNote!(file, view)
          : onAction(file, spec.action, view);
      void task.finally(() => {
        btn.disabled = false;
      });
    });
  }
}
