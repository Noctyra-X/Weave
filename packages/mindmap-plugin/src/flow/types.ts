export type FlowShape =
  | 'rect'
  | 'pill'
  | 'diamond'
  | 'subprocess'
  | 'parallelogram'
  | 'document'
  | 'multidoc'
  | 'manual'
  | 'hexagon'
  | 'delay'
  | 'circle'
  | 'doublecircle'
  | 'trapezoid'
  | 'triangle'
  | 'cylinder'
  | 'cloud'
  | 'queue'
  | 'actor'
  | 'card'
  | 'group'
  | 'swimlane'
  | 'note'
  | 'text';

export function isContainerShape(shape: FlowShape): boolean {
  return shape === 'group' || shape === 'swimlane';
}
export type FlowPort = 'top' | 'right' | 'bottom' | 'left';
export type FlowRouting = 'ortho' | 'bezier' | 'straight';
export type FlowColor = 'default' | 'blue' | 'violet' | 'emerald' | 'amber' | 'rose' | 'slate';

export interface FlowNode {
  id: string;
  shape: FlowShape;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color: FlowColor;
}

export interface FlowEdge {
  id: string;
  from: string;
  fromPort: FlowPort;
  to: string;
  toPort: FlowPort;
  label?: string;
  routing?: FlowRouting;
  dashed?: boolean;
  animate?: boolean;
  color?: FlowColor;
  /** 正交折线中段手动拖拽偏移量（px，undefined = 自动路由） */
  bendOffset?: number;
}

export interface FlowDocument {
  version: 1;
  defaultRouting: FlowRouting;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface FlowRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SnapGuide {
  axis: 'x' | 'y';
  pos: number;
  from: number;
  to: number;
}

export interface FlowColorToken {
  id: FlowColor;
  label: string;
  swatch: string;
  light: { fill: string; stroke: string; text: string; groupFill: string };
  dark: { fill: string; stroke: string; text: string; groupFill: string };
}

/** Figma / FigJam 风格精调矢量色板（自动适配 Obsidian 明暗双主题） */
export const FLOW_COLORS: FlowColorToken[] = [
  {
    id: 'default',
    label: '纯净白',
    swatch: '#e4e4e7',
    light: { fill: '#ffffff', stroke: '#d4d4d8', text: '#18181b', groupFill: 'rgba(244, 244, 245, 0.55)' },
    dark: { fill: '#232329', stroke: '#3f3f46', text: '#f4f4f5', groupFill: 'rgba(39, 39, 42, 0.42)' },
  },
  {
    id: 'blue',
    label: 'Figma 蓝',
    swatch: '#3b82f6',
    light: { fill: '#eff6ff', stroke: '#60a5fa', text: '#1e3a8a', groupFill: 'rgba(239, 246, 255, 0.52)' },
    dark: { fill: '#172554', stroke: '#3b82f6', text: '#dbeafe', groupFill: 'rgba(30, 58, 138, 0.22)' },
  },
  {
    id: 'violet',
    label: '丁香紫',
    swatch: '#8b5cf6',
    light: { fill: '#f5f3ff', stroke: '#a78bfa', text: '#4c1d95', groupFill: 'rgba(245, 243, 255, 0.52)' },
    dark: { fill: '#2e1065', stroke: '#8b5cf6', text: '#ede9fe', groupFill: 'rgba(76, 29, 149, 0.22)' },
  },
  {
    id: 'emerald',
    label: '薄荷绿',
    swatch: '#10b981',
    light: { fill: '#ecfdf5', stroke: '#34d399', text: '#065f46', groupFill: 'rgba(236, 253, 245, 0.52)' },
    dark: { fill: '#064e3b', stroke: '#10b981', text: '#d1fae5', groupFill: 'rgba(6, 78, 59, 0.22)' },
  },
  {
    id: 'amber',
    label: '暖琥珀',
    swatch: '#f59e0b',
    light: { fill: '#fffbeb', stroke: '#fbbf24', text: '#78350f', groupFill: 'rgba(255, 251, 235, 0.56)' },
    dark: { fill: '#451a03', stroke: '#f59e0b', text: '#fef3c7', groupFill: 'rgba(120, 53, 15, 0.24)' },
  },
  {
    id: 'rose',
    label: '珊瑚红',
    swatch: '#f43f5e',
    light: { fill: '#fff1f2', stroke: '#fb7185', text: '#881337', groupFill: 'rgba(255, 241, 242, 0.52)' },
    dark: { fill: '#4c0519', stroke: '#f43f5e', text: '#ffe4e6', groupFill: 'rgba(136, 19, 55, 0.22)' },
  },
  {
    id: 'slate',
    label: '石墨深',
    swatch: '#27272a',
    light: { fill: '#18181b', stroke: '#18181b', text: '#fafafa', groupFill: 'rgba(24, 24, 27, 0.06)' },
    dark: { fill: '#fafafa', stroke: '#e4e4e7', text: '#09090b', groupFill: 'rgba(250, 250, 250, 0.06)' },
  },
];

export const FLOW_COLOR_MAP: Record<FlowColor, FlowColorToken> = Object.fromEntries(
  FLOW_COLORS.map((c) => [c.id, c]),
) as Record<FlowColor, FlowColorToken>;

export interface FlowShapeMeta {
  w: number;
  h: number;
  label: string;
  defaultText: string;
  defaultColor: FlowColor;
  keywords?: string;
}

export const FLOW_SHAPE_DEFAULTS: Record<FlowShape, FlowShapeMeta> = {
  // 1. 基础流程（ISO 标准）
  rect: { w: 164, h: 52, label: '步骤', defaultText: '处理步骤', defaultColor: 'default', keywords: '矩形 process step' },
  pill: { w: 140, h: 46, label: '起止', defaultText: '开始', defaultColor: 'slate', keywords: '开始 结束 胶囊 start end' },
  diamond: { w: 152, h: 86, label: '判断', defaultText: '条件判断？', defaultColor: 'amber', keywords: '菱形 分支 decision if' },
  subprocess: { w: 172, h: 54, label: '子流程', defaultText: '预定义子流程', defaultColor: 'blue', keywords: '调用 模块 subprocess' },
  parallelogram: { w: 172, h: 54, label: '输入输出', defaultText: '输入 / 输出', defaultColor: 'violet', keywords: '平行四边形 数据 data io' },
  document: { w: 160, h: 64, label: '单文档', defaultText: '文档报告', defaultColor: 'default', keywords: '文件 波浪 doc file' },
  multidoc: { w: 164, h: 68, label: '多文档', defaultText: '批量文档', defaultColor: 'default', keywords: '多文件 归档 docs' },
  manual: { w: 168, h: 54, label: '人工操作', defaultText: '人工审核', defaultColor: 'amber', keywords: '倒梯形 手动 manual' },

  // 2. 逻辑与控制
  hexagon: { w: 160, h: 58, label: '准备', defaultText: '初始化准备', defaultColor: 'violet', keywords: '六边形 预处理 prepare' },
  delay: { w: 152, h: 52, label: '等待延迟', defaultText: '等待 / 超时', defaultColor: 'rose', keywords: '延时 阻塞 delay wait' },
  circle: { w: 68, h: 68, label: '节点圆', defaultText: '节点', defaultColor: 'blue', keywords: '圆形 连接点 状态 state' },
  doublecircle: { w: 68, h: 68, label: '终态圆', defaultText: '终态', defaultColor: 'emerald', keywords: '双环 结束 事件 end' },
  trapezoid: { w: 168, h: 54, label: '汇总', defaultText: '归并汇总', defaultColor: 'blue', keywords: '正梯形 循环 loop merge' },
  triangle: { w: 112, h: 82, label: '合并提取', defaultText: '合并', defaultColor: 'amber', keywords: '三角形 提取 extract' },

  // 3. 系统与架构
  cylinder: { w: 148, h: 68, label: '数据库', defaultText: '数据存储', defaultColor: 'emerald', keywords: '圆柱 db storage' },
  cloud: { w: 168, h: 82, label: '云服务', defaultText: '外部云服务', defaultColor: 'blue', keywords: '云端 第三方 cloud api' },
  queue: { w: 164, h: 54, label: '消息队列', defaultText: '消息队列 MQ', defaultColor: 'violet', keywords: '管道 缓冲 queue kafka' },
  actor: { w: 108, h: 92, label: '用户角色', defaultText: '用户', defaultColor: 'slate', keywords: '人物 参与者 user role' },
  card: { w: 184, h: 66, label: '服务卡片', defaultText: '核心服务', defaultColor: 'blue', keywords: '微服务 模块 架构 service' },

  // 4. 容器与标注
  group: { w: 340, h: 220, label: '分组容器', defaultText: '模块分组', defaultColor: 'blue', keywords: '框 区域 section frame' },
  swimlane: { w: 320, h: 360, label: '泳道', defaultText: '角色 / 部门泳道', defaultColor: 'default', keywords: '跨部门 泳道图 lane' },
  note: { w: 176, h: 74, label: '便签', defaultText: '补充说明…', defaultColor: 'amber', keywords: '注释 备注 sticky comment' },
  text: { w: 152, h: 38, label: '纯文本', defaultText: '标题或说明', defaultColor: 'default', keywords: '文字 标题 label title' },
};

export interface FlowShapeCategory {
  id: string;
  label: string;
  shapes: FlowShape[];
}

export const FLOW_SHAPE_CATEGORIES: FlowShapeCategory[] = [
  {
    id: 'basic',
    label: '基础流程',
    shapes: ['rect', 'pill', 'diamond', 'subprocess', 'parallelogram', 'document', 'multidoc', 'manual'],
  },
  {
    id: 'logic',
    label: '逻辑与控制',
    shapes: ['hexagon', 'delay', 'circle', 'doublecircle', 'trapezoid', 'triangle'],
  },
  {
    id: 'arch',
    label: '系统与架构',
    shapes: ['cylinder', 'cloud', 'queue', 'actor', 'card'],
  },
  {
    id: 'container',
    label: '容器与标注',
    shapes: ['group', 'swimlane', 'note', 'text'],
  },
];

export function getFlowPalette(color: FlowColor | undefined, isDark: boolean) {
  const token = FLOW_COLOR_MAP[color || 'default'] || FLOW_COLOR_MAP.default;
  return isDark ? token.dark : token.light;
}
