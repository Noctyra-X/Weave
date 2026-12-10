import { extractClip } from './extract';
import { clearFocus, markFocus } from './focus';
import type { ClipData, ExtractOptions } from '../lib/types';

declare global {
  interface Window {
    __weaveExtract?: (opts: ExtractOptions) => ClipData;
    __weaveHasSelection?: () => boolean;
  }
}

function selectionHtml(): string {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return '';
  const div = document.createElement('div');
  for (let i = 0; i < sel.rangeCount; i++) div.appendChild(sel.getRangeAt(i).cloneContents());
  return div.innerHTML;
}

// 内容脚本可能被注入多次，只定义一次
if (!window.__weaveExtract) {
  window.__weaveExtract = (opts: ExtractOptions) => {
    // 多篇文章的页面：先在真实页面上标记出正在看的那一篇
    markFocus(document, location.href);
    try {
      return extractClip(document, location.href, {
        ...opts,
        selectionHtml: opts.selectionOnly ? selectionHtml() : undefined,
      });
    } finally {
      clearFocus(document);
    }
  };
  window.__weaveHasSelection = () => {
    const sel = window.getSelection();
    return !!sel && !sel.isCollapsed && sel.toString().trim().length > 0;
  };
}
