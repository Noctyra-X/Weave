export interface RssFeedConfig {
  feedId: string;
  title: string;
  url: string;
  folder?: string;
  mediaType?: string;
  excludeFromRefresh?: boolean;
  items?: RssRawItem[];
}

export interface RssRawItem {
  feedId: string;
  feedTitle: string;
  feedUrl: string;
  folder?: string;
  guid: string;
  title: string;
  link: string;
  author?: string;
  pubDate?: string;
  firstSeenMs?: number;
  summary?: string;
  description?: string;
  content?: string;
  coverImage?: string;
  image?: string;
  mediaType?: string;
}

export interface RssUserState {
  read?: boolean;
  starred?: boolean;
  saved?: boolean;
  tags?: Array<{ name: string; color?: string }>;
}

/** 供 AI 初筛的精简条目（不含大段 HTML，省 token） */
export interface CandidateSummary {
  key: string;
  feed: string;
  folder?: string;
  title: string;
  link: string;
  author: string;
  published: string;
  snippet: string;
  mediaType?: string;
}

/** 带原始内容的完整候选，供入选后本地化写入 */
export interface CandidateItem extends CandidateSummary {
  raw: RssRawItem;
  normUrl: string;
  timestampMs: number;
}

export interface SeenEntry {
  url: string;
  title?: string;
  decision: 'imported' | 'skipped';
  at: string;
  reason?: string;
}

export interface SeenStore {
  version: 1;
  items: Record<string, SeenEntry>;
}

export interface SelectedPlanItem {
  key: string;
  /** 可选：自定义中文标题 */
  title?: string;
  /** 1~4 个来自 Assets/System/Taxonomy.md 的合法标签 */
  tags?: string[];
  /** 一句话中文摘要（≤ 80 字） */
  summary?: string;
  /** 3~5 条要点 */
  highlights?: string[];
  ai_recommend?: 'learn' | 'skip';
  ai_reason?: string;
  score?: number;
}

export interface SkippedPlanItem {
  key: string;
  reason?: string;
}

export interface ImportPlan {
  selected: SelectedPlanItem[];
  skipped?: Array<string | SkippedPlanItem>;
}

export interface IngestedItemResult {
  key: string;
  ok: boolean;
  path?: string;
  title?: string;
  sourceMethod?: 'rss-html' | 'web-fulltext' | 'rss-fallback';
  imagesSaved?: number;
  imagesFailed?: number;
  error?: string;
}
