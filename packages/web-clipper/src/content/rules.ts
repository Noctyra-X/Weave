/**
 * 站点规则：命中规则且找到 content 元素时，直接用它作为正文；否则交给 Readability。
 * 以后哪个网站提取得不好，在这里加一条即可。
 */
export interface SiteRule {
  name: string;
  match: (url: URL) => boolean;
  /** 正文容器，按顺序尝试 */
  content?: string[];
  /** 标题，按顺序尝试（取 textContent） */
  title?: string[];
  /** 作者，按顺序尝试（meta 取 content，其它取 textContent） */
  author?: string[];
  /** 在正文里删除的元素 */
  remove?: string[];
  /** 网页标题里要去掉的后缀 */
  titleSuffix?: RegExp;
  /** 一个页面有多篇文章（信息流、多个回答）时：取用户正在看的那一篇 */
  items?: {
    /** 每篇文章的容器 */
    selector: string;
    /** 容器内的正文 */
    content: string[];
    title?: string[];
    author?: string[];
    /** 这篇文章自己的链接（meta 取 content，a 取 href） */
    url?: string[];
    /** 容器里存在这个元素说明还没展开 */
    collapsed?: string;
    /** 容器上的 JSON 属性（知乎的 data-zop 里有 title、authorName） */
    jsonAttr?: string;
  };
}

const host = (u: URL, ...hosts: string[]) => hosts.some((h) => u.hostname === h || u.hostname.endsWith('.' + h));

export const SITE_RULES: SiteRule[] = [
  {
    name: 'wechat',
    match: (u) => u.hostname === 'mp.weixin.qq.com',
    content: ['#js_content', '.rich_media_content'],
    title: ['#activity-name', '.rich_media_title'],
    author: ['#js_name', '.rich_media_meta_nickname', 'meta[name="author"]'],
    remove: ['.code-snippet__line-index', '#js_pc_qr_code', '.qr_code_pc', '.reward_area', '#js_tags', 'mp-style-type', '.js_uneditable.custom_select_card'],
  },
  {
    // 首页信息流、问题页、回答页：都可能同时展开多个回答，取正在看的那个
    name: 'zhihu',
    match: (u) => u.hostname === 'www.zhihu.com',
    items: {
      selector: '.ContentItem.AnswerItem, .ContentItem.ArticleItem, .ContentItem.PinItem',
      content: ['.RichContent-inner .RichText', '.RichContent .RichText', '.RichText'],
      title: ['.ContentItem-title'],
      author: ['.AuthorInfo meta[itemprop="name"]', '.AuthorInfo-name'],
      url: ['meta[itemprop="url"]', '.ContentItem-title a'],
      collapsed: '.RichContent.is-collapsed',
      jsonAttr: 'data-zop',
    },
    content: ['.QuestionAnswer-content .RichText', '.AnswerCard .RichText'],
    title: ['.QuestionHeader-title'],
    author: ['.QuestionAnswer-content .AuthorInfo meta[itemprop="name"]', '.QuestionAnswer-content .AuthorInfo-name'],
    remove: ['.ContentItem-expandButton', '.RichContent-actions', '.ContentItem-actions', '.Reward', '.ztext-empty-paragraph'],
    titleSuffix: /\s*[-_|]\s*知乎\s*$/,
  },
  {
    name: 'zhihu-zhuanlan',
    match: (u) => u.hostname === 'zhuanlan.zhihu.com',
    content: ['.Post-RichText', '.RichText.ztext'],
    title: ['.Post-Title'],
    author: ['.AuthorInfo meta[itemprop="name"]', '.AuthorInfo-name'],
    remove: ['.ContentItem-expandButton', '.Reward', '.ztext-empty-paragraph'],
    titleSuffix: /\s*[-_|]\s*知乎\s*$/,
  },
  {
    name: 'juejin',
    match: (u) => host(u, 'juejin.cn') && u.pathname.startsWith('/post/'),
    content: ['.article-content .markdown-body', '#article-root .markdown-body', '.markdown-body'],
    title: ['.article-title'],
    author: ['.author-info-box .username .name', '.author-name .name', '.username .name'],
    remove: ['.copy-code-btn', '.code-block-extension-header', 'style'],
    titleSuffix: /\s*[-_|]\s*掘金\s*$/,
  },
  {
    name: 'csdn',
    match: (u) => u.hostname === 'blog.csdn.net' || u.hostname.endsWith('.blog.csdn.net'),
    content: ['#content_views', '.article_content'],
    title: ['#articleContentId', '.title-article'],
    author: ['.follow-nickName', '.profile-intro-name-boxTop a .name', '#uid .name'],
    remove: ['.hide-preCode-box', '.pre-numbering', '.hljs-button', '.signin', '.code-tool', '.look-more-preCode'],
    titleSuffix: /[-_]\s*CSDN博客\s*$/,
  },
  {
    // 少数派的正文 Readability 识别得很好，这里只去掉文章栏和分享面板
    name: 'sspai',
    match: (u) => host(u, 'sspai.com') && u.pathname.startsWith('/post/'),
    remove: ['.article__header', '.el-popover', '.article__bar', '.article__share__panel', '.article-footer', '.ss-comment'],
    titleSuffix: /\s*[-_|]\s*少数派\s*$/,
  },
];

export function findRule(url: string): SiteRule | undefined {
  try {
    const u = new URL(url);
    return SITE_RULES.find((r) => r.match(u));
  } catch {
    return undefined;
  }
}

/** 所有正文都要去掉的元素 */
export const GENERIC_REMOVE = [
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'form',
  'button',
  'input',
  'select',
  'textarea',
  'link',
  'meta',
  'dialog',
  'svg',
  // 代码块上方的语言标签、复制按钮（MDN、Prism、各类博客）
  '.example-header',
  '.code-example-header',
  '.code-toolbar > .toolbar',
  '.copy-code-button',
  '.code-copy-btn',
  '.copy-btn',
];
