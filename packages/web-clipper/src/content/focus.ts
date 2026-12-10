/**
 * 一个页面里有多篇文章时（知乎首页、问题页展开了多个回答），
 * 在真实页面上标记出用户正在看的那一篇：屏幕上露出最多的那篇。
 * 提取在克隆的文档上进行，标记属性会一起被克隆过去。
 */
import { findRule } from './rules';

export const FOCUS_ATTR = 'data-weave-focus';

export function markFocus(doc: Document, url: string): void {
  clearFocus(doc);
  const rule = findRule(url);
  if (!rule?.items) return;
  const items = Array.from(doc.querySelectorAll(rule.items.selector));
  if (items.length === 0) return;

  const vh = doc.defaultView?.innerHeight || 800;
  const center = vh / 2;
  let best: Element | null = null;
  let bestScore = -Infinity;
  for (const item of items) {
    const r = item.getBoundingClientRect();
    const visible = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
    if (visible <= 0) continue;
    const distance = Math.abs((r.top + r.bottom) / 2 - center);
    const collapsed = rule.items.collapsed ? !!item.querySelector(rule.items.collapsed) : false;
    // 露出越多越好；没展开的回答降权
    const score = visible - distance * 0.1 - (collapsed ? vh : 0);
    if (score > bestScore) {
      best = item;
      bestScore = score;
    }
  }
  best?.setAttribute(FOCUS_ATTR, '1');
}

export function clearFocus(doc: Document): void {
  doc.querySelectorAll(`[${FOCUS_ATTR}]`).forEach((el) => el.removeAttribute(FOCUS_ATTR));
}
