import { MarkdownView, TFile, setIcon } from 'obsidian';
import type { NoteContext, WeaveAction } from './core';

const FAB_CLASS = 'weave-fab';

export type BannerActionHandler = (file: TFile, action: WeaveAction, view: MarkdownView) => Promise<void>;

function statusMeta(ctx: NoteContext): { text: string; tone: string } {
  if (ctx.status === 'ready') return { text: '待入库', tone: 'green' };
  if (ctx.zone === 'inbox') {
    if (ctx.status === 'learning') return { text: '待移入', tone: 'orange' };
    return ctx.needsTriage ? { text: '待摘要', tone: 'muted' } : { text: '收件箱', tone: 'blue' };
  }
  if (ctx.status === 'learning' || ctx.type === 'source') return { text: '学习中', tone: 'orange' };
  return { text: '草稿', tone: 'purple' };
}

interface ButtonSpec {
  action: WeaveAction;
  label: string;
  icon: string;
  primary?: boolean;
}

function buttonsFor(ctx: NoteContext): ButtonSpec[] {
  if (ctx.zone === 'inbox') {
    if (ctx.status === 'ready') {
      return [{ action: 'revert', label: '撤回', icon: 'rotate-ccw' }];
    }
    if (ctx.status === 'learning') {
      return [
        { action: 'move-to-workbench', label: '移入工作台', icon: 'folder-input', primary: true },
        { action: 'mark-ready', label: '入库', icon: 'archive' },
        { action: 'revert', label: '撤回', icon: 'rotate-ccw' },
      ];
    }
    return [
      { action: 'start-learning', label: '学习', icon: 'book-open', primary: ctx.aiRecommend !== 'skip' },
      { action: 'mark-ready', label: '入库', icon: 'archive', primary: ctx.aiRecommend === 'skip' },
    ];
  }

  if (ctx.status === 'ready') {
    return [{ action: 'revert', label: '继续编辑', icon: 'rotate-ccw' }];
  }
  return [{ action: 'mark-ready', label: '待入库', icon: 'check', primary: true }];
}

export function removeBanner(view: MarkdownView): void {
  const existing = view.containerEl.querySelectorAll(`.${FAB_CLASS}, .weave-banner`);
  existing.forEach((node) => node.remove());
}

/** 在 Inbox / Workbench 笔记右下角渲染极简毛玻璃悬浮操作胶囊（零 emoji，不打断顶部阅读留白） */
export function renderBanner(
  view: MarkdownView,
  file: TFile | null,
  ctx: NoteContext | null,
  onAction: BannerActionHandler,
): void {
  removeBanner(view);
  if (!file || !ctx) return;

  const contentEl = view.containerEl.querySelector('.view-content');
  if (!contentEl) return;

  const fab = document.createElement('div');
  fab.className = FAB_CLASS;

  // 状态小圆点 + 极简标签
  const meta = statusMeta(ctx);
  const statusEl = document.createElement('span');
  statusEl.className = 'weave-fab-status';

  const dot = document.createElement('span');
  dot.className = `weave-fab-dot is-tone-${meta.tone}`;
  statusEl.appendChild(dot);

  const label = document.createElement('span');
  label.textContent = meta.text;
  statusEl.appendChild(label);

  if (ctx.zone === 'inbox' && ctx.status !== 'ready' && ctx.aiRecommend) {
    const recText = ctx.aiRecommend === 'learn' ? 'AI 推荐学' : 'AI 建议跳过';
    statusEl.title = ctx.aiReason ? `${recText}：${ctx.aiReason}` : recText;
  }
  fab.appendChild(statusEl);

  const divider = document.createElement('span');
  divider.className = 'weave-fab-sep';
  fab.appendChild(divider);

  // 紧凑单色 Lucide 按钮
  for (const spec of buttonsFor(ctx)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = spec.primary ? 'weave-fab-btn is-primary' : 'weave-fab-btn';

    const ico = document.createElement('span');
    ico.className = 'weave-fab-ico';
    setIcon(ico, spec.icon);
    btn.appendChild(ico);

    const text = document.createElement('span');
    text.textContent = spec.label;
    btn.appendChild(text);

    btn.addEventListener('click', (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      btn.disabled = true;
      void onAction(file, spec.action, view).finally(() => {
        btn.disabled = false;
      });
    });
    fab.appendChild(btn);
  }

  contentEl.appendChild(fab);
}
