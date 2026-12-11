export interface ClipImage {
  index: number;
  url: string;
  alt: string;
}

/** 内容脚本提取出来的结果 */
export interface ClipData {
  url: string;
  title: string;
  author: string;
  siteName: string;
  /** Markdown 正文，图片用 ![alt](weave-img://<index>) 占位 */
  markdown: string;
  /** 清理后的正文 HTML，用来保存原档 */
  html: string;
  images: ClipImage[];
  excerpt: string;
  /** 正文字数 */
  length: number;
  selectionOnly: boolean;
  /** 用了哪条站点规则：wechat / zhihu / bilibili / readability / selection / body */
  method: string;
  /** 默认 clip；B 站字幕剪藏为 video */
  origin?: 'clip' | 'video';
  /** 视频剪藏专用：完整带时间戳字幕原稿（保存为 Assets/Attachments/Clips/<标题>-transcript.md） */
  transcriptMarkdown?: string;
}

export interface ExtractOptions {
  selectionOnly?: boolean;
  /** 选中内容的 HTML（由内容脚本从 window.getSelection() 取得） */
  selectionHtml?: string;
}

export interface Settings {
  apiUrl: string;
  apiKey: string;
  inboxFolder: string;
  attachmentsFolder: string;
  clipsFolder: string;
  downloadImages: boolean;
  saveOriginal: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  apiUrl: 'http://127.0.0.1:27123',
  apiKey: '',
  inboxFolder: 'Assets/Inbox',
  attachmentsFolder: 'Assets/Attachments',
  clipsFolder: 'Assets/Attachments/Clips',
  downloadImages: true,
  saveOriginal: true,
};

/** 用户在小窗里可以改的东西 */
export interface ClipRequest {
  title?: string;
  thought?: string;
  selectionOnly?: boolean;
}

export interface ClipResult {
  ok: boolean;
  path?: string;
  title?: string;
  imagesSaved?: number;
  imagesFailed?: number;
  error?: string;
}

/** popup / options 和后台之间的消息 */
export type Message =
  | { type: 'preview'; tabId: number; selectionOnly?: boolean }
  | { type: 'clip'; tabId: number; request: ClipRequest }
  | { type: 'test-connection'; settings: Settings };

export interface PreviewResult {
  ok: boolean;
  error?: string;
  title?: string;
  excerpt?: string;
  length?: number;
  images?: number;
  hasSelection?: boolean;
  method?: string;
  /** 预览用：清理后的正文 HTML */
  html?: string;
  /** 预览用：Markdown（图片还是原链接，保存时才换成本地路径） */
  markdown?: string;
}
