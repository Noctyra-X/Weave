export type LayoutDirection =
  | 'both'
  | 'right'
  | 'left'
  | 'down'
  | 'catalog'
  | 'timeline-down'
  | 'timeline'
  | 'timeline-v-right'
  | 'timeline-v'
  | 'fishbone'
  | 'fishbone-left'
  | 'tree-table';
export type EdgeCurveStyle = 'bezier' | 'orthogonal' | 'straight';
export type BackgroundGridStyle = 'dots' | 'grid' | 'none';
export type EdgeGlowSize = 'auto' | 'thin' | 'medium' | 'wide';
export type ShatterBurstStyle = 'cross' | 'ring' | 'diamond' | 'fracture' | 'circle';
export type EmbedAspectRatio = '16/9' | '16/10' | '3/2' | '4/3' | '2/1';
export type BranchSide = 'left' | 'right' | 'down' | 'up';

export interface MindMapNodeImage {
  /** Vault 相对路径（如 Assets/Attachments/2026-12/xxx.png）或外链 URL */
  path: string;
  /** 期望显示宽度（默认 180） */
  width?: number;
  /** 期望显示高度（默认按原图比例自动算，兜底 110） */
  height?: number;
}

export interface MindMapNode {
  id: string;
  text: string;
  parentId: string | null;
  children: string[];
  /** 仅用于无父节点（根/自由分支）的锚点世界坐标 */
  rootX: number;
  rootY: number;
  /** 在双向导图（both）里，一级子节点所属侧（left | right） */
  side?: 'left' | 'right';
  collapsed?: boolean;
  /** 可选预设色名或 hex，空串代表自动按主题/分支色 */
  color?: string;
  /** 可选节点自定义文字颜色（空串跟随主题） */
  textColor?: string;
  /** 可选关联的 Obsidian 笔记或附件路径（[[笔记名]] / PDF 等） */
  noteLink?: string;
  /** 可选节点内嵌图片 */
  image?: MindMapNodeImage;
}

export interface MindMapDocument {
  version: 1;
  layout: LayoutDirection;
  roots: string[];
  nodes: Record<string, MindMapNode>;
}

export interface NodeLayoutBox {
  id: string;
  /** 当前用于绘制的世界坐标（带弹簧插值过渡） */
  x: number;
  y: number;
  /** 布局引擎算出的目标世界坐标 */
  targetX: number;
  targetY: number;
  width: number;
  height: number;
  depth: number;
  branchIndex: number;
  side: BranchSide;
  visible: boolean;
  hiddenDescendantCount: number;
}

export interface MindMapSettings {
  enableEffects: boolean;
  enableSound: boolean;
  enableShakeDetach: boolean;
  enableRightClickCut: boolean;
  defaultLayout: LayoutDirection;
  edgeStyle: EdgeCurveStyle;
  backgroundGrid: BackgroundGridStyle;
  autoFoldIndicator: boolean;
  historyLimit: number;
  /** 当前选中的主题预设 ID（空串或 weave-default 代表默认） */
  themePresetId: string;
  /** 自定义画布背景色（空串跟随 Obsidian 主题） */
  canvasBgColor: string;
  /** 自定义中心根节点颜色（空串使用主题默认深墨灰） */
  rootColor: string;
  /** 是否开启彩虹分支连线色（关闭时使用统一 edgeColor） */
  rainbowEdges: boolean;
  /** 统一连线颜色（rainbowEdges=false 时生效） */
  edgeColor: string;
  /** 连线基础粗细（1.5 ~ 3.5） */
  edgeWidth: number;
  /** 右键划动光刃颜色 */
  bladeColor: string;
  /** 光刃命中连线/节点时的强调颜色 */
  bladeHitColor: string;
  /** 光刃外层光晕范围（0 = 关闭光晕，1 ~ 20 柔和扩散） */
  bladeGlowSize: number;
  /** 光刃内部刀芯颜色（空串 = 关闭内芯，默认纯白 #ffffff） */
  bladeCoreColor: string;
  /** 边缘受击 / 撤销内发光宽度模式 */
  edgeGlowSize: EdgeGlowSize;
  /** 节点切碎中心爆点预设风格 */
  shatterBurstStyle: ShatterBurstStyle;
  /** 连线切断（划断/甩断）中心爆点预设风格 */
  edgeCutBurstStyle: ShatterBurstStyle;
  /** 新建 .mindmap 文件的默认保存目录（留空自动存到 Assets/MindMaps） */
  defaultFolder: string;
  /** 新建 .flow 流程图文件的默认保存目录（留空自动存到 Assets/Diagrams） */
  flowDefaultFolder: string;
  /** 笔记内嵌导图是否自动宽屏展开（超出正文缩减行宽时居中拓宽） */
  embedWideMode: boolean;
  /** 笔记内嵌导图宽高比（随笔记宽度自动等比缩放） */
  embedAspectRatio: EmbedAspectRatio;
  /** 笔记内嵌导图默认画布高度（0 = 跟随 embedAspectRatio） */
  embedHeight: number;
  /** 是否同时注册通用 ```mindmap 简写标识（与其他导图插件冲突时可关闭） */
  enableMindmapAlias: boolean;
  /** 笔记内嵌导图右下角拖拽缩放步进（px，默认 50） */
  embedResizeStep: number;
}

export const DEFAULT_MINDMAP_SETTINGS: MindMapSettings = {
  enableEffects: true,
  enableSound: true,
  enableShakeDetach: true,
  enableRightClickCut: true,
  defaultLayout: 'both',
  edgeStyle: 'bezier',
  backgroundGrid: 'dots',
  autoFoldIndicator: true,
  historyLimit: 60,
  themePresetId: 'weave-default',
  canvasBgColor: '',
  rootColor: '',
  rainbowEdges: true,
  edgeColor: '#64748b',
  edgeWidth: 2.2,
  bladeColor: '#ef4444',
  bladeHitColor: '#ef4444',
  bladeGlowSize: 8,
  bladeCoreColor: '#ffffff',
  edgeGlowSize: 'auto',
  shatterBurstStyle: 'cross',
  edgeCutBurstStyle: 'cross',
  defaultFolder: '',
  flowDefaultFolder: '',
  embedWideMode: false,
  embedAspectRatio: '16/9',
  embedHeight: 0,
  enableMindmapAlias: true,
  embedResizeStep: 50,
};

export interface PaletteColorOption {
  id: string;
  label: string;
  hex: string;
}

export const NODE_COLOR_PALETTE: PaletteColorOption[] = [
  { id: '', label: '默认', hex: '' },
  { id: '#1f2937', label: '墨岩', hex: '#1f2937' },
  { id: '#64748b', label: '云灰', hex: '#64748b' },
  { id: '#ef4444', label: '绯红', hex: '#ef4444' },
  { id: '#f97316', label: '橘橙', hex: '#f97316' },
  { id: '#e58e26', label: '琥珀', hex: '#e58e26' },
  { id: '#eab308', label: '明黄', hex: '#eab308' },
  { id: '#84cc16', label: '青柠', hex: '#84cc16' },
  { id: '#16a37f', label: '翠绿', hex: '#16a37f' },
  { id: '#0d9488', label: '松石', hex: '#0d9488' },
  { id: '#0ea5b7', label: '青碧', hex: '#0ea5b7' },
  { id: '#0284c7', label: '晴蓝', hex: '#0284c7' },
  { id: '#4f7df3', label: '海蓝', hex: '#4f7df3' },
  { id: '#6366f1', label: '靛蓝', hex: '#6366f1' },
  { id: '#7c6cf0', label: '紫罗兰', hex: '#7c6cf0' },
  { id: '#a855f7', label: '丁香紫', hex: '#a855f7' },
  { id: '#db5c8a', label: '玫粉', hex: '#db5c8a' },
  { id: '#92400e', label: '焦糖棕', hex: '#92400e' },
];

export const CANVAS_BG_PALETTE: PaletteColorOption[] = [
  { id: '', label: '跟随主题', hex: '' },
  { id: '#ffffff', label: '纯白', hex: '#ffffff' },
  { id: '#faf8f3', label: '暖纸', hex: '#faf8f3' },
  { id: '#f4f6f9', label: '冷灰', hex: '#f4f6f9' },
  { id: '#eefbf9', label: '薄荷', hex: '#eefbf9' },
  { id: '#eff7f3', label: '护眼绿', hex: '#eff7f3' },
  { id: '#fdf2f4', label: '樱粉', hex: '#fdf2f4' },
  { id: '#f5f3ff', label: '浅薰衣草', hex: '#f5f3ff' },
  { id: '#18191d', label: '暗夜', hex: '#18191d' },
  { id: '#0f172a', label: '深海', hex: '#0f172a' },
  { id: '#111a17', label: '夜林', hex: '#111a17' },
];

export const BLADE_COLOR_PALETTE: PaletteColorOption[] = [
  { id: '#ef4444', label: '绯红', hex: '#ef4444' },
  { id: '#f43f5e', label: '玫瑰红', hex: '#f43f5e' },
  { id: '#f97316', label: '烈焰橙', hex: '#f97316' },
  { id: '#eab308', label: '鎏金', hex: '#eab308' },
  { id: '#84cc16', label: '荧光绿', hex: '#84cc16' },
  { id: '#10b981', label: '极光绿', hex: '#10b981' },
  { id: '#06b6d4', label: '赛博青', hex: '#06b6d4' },
  { id: '#3b82f6', label: '电光蓝', hex: '#3b82f6' },
  { id: '#6366f1', label: '星靛蓝', hex: '#6366f1' },
  { id: '#a855f7', label: '霓虹紫', hex: '#a855f7' },
  { id: '#ec4899', label: '樱粉', hex: '#ec4899' },
];

export interface MindMapThemePreset {
  id: string;
  name: string;
  category: 'rainbow' | 'minimal' | 'dark';
  canvasBgColor: string;
  rootColor: string;
  rainbowEdges: boolean;
  edgeColor: string;
  branchColors: string[];
  previewBg: string;
  previewRoot: string;
  previewLine: string;
  previewBranchBg: string;
  previewDark?: boolean;
}

export const MINDMAP_THEME_PRESETS: MindMapThemePreset[] = [
  {
    id: 'weave-default',
    name: '思纬默认',
    category: 'rainbow',
    canvasBgColor: '',
    rootColor: '',
    rainbowEdges: true,
    edgeColor: '#64748b',
    branchColors: ['#4f7df3', '#7c6cf0', '#16a37f', '#e58e26', '#db5c8a', '#0ea5b7', '#e06b4f', '#64748b'],
    previewBg: '#f8fafc',
    previewRoot: '#1f2937',
    previewLine: '#4f7df3',
    previewBranchBg: '#eef4ff',
  },
  {
    id: 'vivid-rainbow',
    name: '鲜明彩虹',
    category: 'rainbow',
    canvasBgColor: '#ffffff',
    rootColor: '#2563eb',
    rainbowEdges: true,
    edgeColor: '#2563eb',
    branchColors: ['#ef4444', '#f97316', '#eab308', '#10b981', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899'],
    previewBg: '#ffffff',
    previewRoot: '#2563eb',
    previewLine: '#f97316',
    previewBranchBg: '#fff3e8',
  },
  {
    id: 'morandi',
    name: '莫兰迪柔彩',
    category: 'rainbow',
    canvasBgColor: '#faf8f4',
    rootColor: '#5c544e',
    rainbowEdges: true,
    edgeColor: '#8c7e73',
    branchColors: ['#7c96ab', '#b7847a', '#8aa68b', '#c6a574', '#9c89a6', '#7ba3a0', '#b5927e', '#8e969e'],
    previewBg: '#faf8f4',
    previewRoot: '#5c544e',
    previewLine: '#7c96ab',
    previewBranchBg: '#eef2f5',
  },
  {
    id: 'mint',
    name: '薄荷清风',
    category: 'minimal',
    canvasBgColor: '#eefbf9',
    rootColor: '#0d9488',
    rainbowEdges: true,
    edgeColor: '#14b8a6',
    branchColors: ['#0d9488', '#0891b2', '#10b981', '#0284c7', '#14b8a6', '#059669'],
    previewBg: '#eefbf9',
    previewRoot: '#0d9488',
    previewLine: '#14b8a6',
    previewBranchBg: '#ffffff',
  },
  {
    id: 'warm-paper',
    name: '暖纸书香',
    category: 'minimal',
    canvasBgColor: '#f9f5eb',
    rootColor: '#92400e',
    rainbowEdges: true,
    edgeColor: '#b45309',
    branchColors: ['#b45309', '#4d7c0f', '#0f766e', '#a16207', '#9a3412', '#6d5d4b'],
    previewBg: '#f9f5eb',
    previewRoot: '#92400e',
    previewLine: '#4d7c0f',
    previewBranchBg: '#fef9e7',
  },
  {
    id: 'sakura',
    name: '樱花粉韵',
    category: 'minimal',
    canvasBgColor: '#fdf2f4',
    rootColor: '#7c3aed',
    rainbowEdges: true,
    edgeColor: '#ec4899',
    branchColors: ['#ec4899', '#8b5cf6', '#f43f5e', '#d946ef', '#fb7185', '#a855f7'],
    previewBg: '#fdf2f4',
    previewRoot: '#7c3aed',
    previewLine: '#ec4899',
    previewBranchBg: '#fce7f3',
  },
  {
    id: 'emerald',
    name: '极简翠绿',
    category: 'minimal',
    canvasBgColor: '#ffffff',
    rootColor: '#16a34a',
    rainbowEdges: false,
    edgeColor: '#475569',
    branchColors: ['#16a34a'],
    previewBg: '#ffffff',
    previewRoot: '#16a34a',
    previewLine: '#475569',
    previewBranchBg: '#f1f5f9',
  },
  {
    id: 'ink-minimal',
    name: '水墨素雅',
    category: 'minimal',
    canvasBgColor: '#f8fafc',
    rootColor: '#0f172a',
    rainbowEdges: false,
    edgeColor: '#64748b',
    branchColors: ['#334155'],
    previewBg: '#f8fafc',
    previewRoot: '#0f172a',
    previewLine: '#64748b',
    previewBranchBg: '#f1f5f9',
  },
  {
    id: 'midnight-neon',
    name: '暗夜流光',
    category: 'dark',
    canvasBgColor: '#14171f',
    rootColor: '#4f46e5',
    rainbowEdges: true,
    edgeColor: '#818cf8',
    branchColors: ['#38bdf8', '#a78bfa', '#34d399', '#fb7185', '#fbbf24', '#22d3ee', '#c084fc'],
    previewBg: '#14171f',
    previewRoot: '#4f46e5',
    previewLine: '#38bdf8',
    previewBranchBg: '#1e2433',
    previewDark: true,
  },
  {
    id: 'deep-ocean',
    name: '深海极光',
    category: 'dark',
    canvasBgColor: '#0f172a',
    rootColor: '#0284c7',
    rainbowEdges: true,
    edgeColor: '#38bdf8',
    branchColors: ['#38bdf8', '#22d3ee', '#60a5fa', '#2dd4bf', '#818cf8', '#0ea5e9'],
    previewBg: '#0f172a',
    previewRoot: '#0284c7',
    previewLine: '#22d3ee',
    previewBranchBg: '#17253d',
    previewDark: true,
  },
  {
    id: 'forest-night',
    name: '夜林翡翠',
    category: 'dark',
    canvasBgColor: '#111a17',
    rootColor: '#059669',
    rainbowEdges: true,
    edgeColor: '#34d399',
    branchColors: ['#34d399', '#2dd4bf', '#a3e635', '#10b981', '#5eead4', '#4ade80'],
    previewBg: '#111a17',
    previewRoot: '#059669',
    previewLine: '#34d399',
    previewBranchBg: '#192923',
    previewDark: true,
  },
  {
    id: 'obsidian-gold',
    name: '黑金雅致',
    category: 'dark',
    canvasBgColor: '#161618',
    rootColor: '#d97706',
    rainbowEdges: false,
    edgeColor: '#d97706',
    branchColors: ['#f59e0b'],
    previewBg: '#161618',
    previewRoot: '#d97706',
    previewLine: '#f59e0b',
    previewBranchBg: '#24201b',
    previewDark: true,
  },
];

export function findThemePreset(id?: string): MindMapThemePreset | undefined {
  if (!id) return undefined;
  return MINDMAP_THEME_PRESETS.find((p) => p.id === id);
}

export const BLADE_CORE_PALETTE: PaletteColorOption[] = [
  { id: '', label: '关闭内芯', hex: '' },
  { id: '#ffffff', label: '纯白', hex: '#ffffff' },
  { id: '#ffe4e6', label: '浅绯', hex: '#ffe4e6' },
  { id: '#fef08a', label: '炽金', hex: '#fef08a' },
  { id: '#cffafe', label: '冰青', hex: '#cffafe' },
  { id: '#f3e8ff', label: '淡紫', hex: '#f3e8ff' },
];

export const BRANCH_ACCENT_COLORS = [
  '#4f7df3',
  '#7c6cf0',
  '#16a37f',
  '#e58e26',
  '#db5c8a',
  '#0ea5b7',
  '#e06b4f',
  '#64748b',
];

export interface ThemePalette {
  isDark: boolean;
  bg: string;
  gridDot: string;
  gridLine: string;
  rootFill: string;
  rootText: string;
  rootBorder: string;
  branchFill: string;
  branchBorder: string;
  leafFill: string;
  leafBorder: string;
  textNormal: string;
  textMuted: string;
  edgeDefault: string;
  accent: string;
  flash: string;
  danger: string;
  success: string;
  shadow: string;
}
