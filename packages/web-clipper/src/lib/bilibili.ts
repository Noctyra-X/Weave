import type { ClipData } from './types';

export interface BilibiliSubtitleItem {
  from: number;
  to: number;
  content: string;
}

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38,
  41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
];

/** 纯 TS RFC 1321 MD5（用于 B 站 WBI 签名，零外部依赖） */
export function md5(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 8) >> 6) * 64 + 64;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, bitLen >>> 0, true);
  view.setUint32(padLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;

  for (let offset = 0; offset < padLen; offset += 64) {
    const M = new Uint32Array(16);
    for (let i = 0; i < 16; i++) M[i] = view.getUint32(offset + i * 4, true);

    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let i = 0; i < 64; i++) {
      let F: number;
      let g: number;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      const sum = (A + F + K[i] + M[g]) >>> 0;
      const rot = ((sum << S[i]) | (sum >>> (32 - S[i]))) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rot) >>> 0;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true);
  ov.setUint32(4, b0, true);
  ov.setUint32(8, c0, true);
  ov.setUint32(12, d0, true);
  return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function getMixinKey(imgKey: string, subKey: string): string {
  const orig = imgKey + subKey;
  return MIXIN_KEY_ENC_TAB.map((i) => orig[i] || '')
    .join('')
    .slice(0, 32);
}

/** 生成带 WBI 签名的 query 字符串 */
export function signWbi(params: Record<string, string | number>, imgKey: string, subKey: string, wts = Math.floor(Date.now() / 1000)): string {
  const mixinKey = getMixinKey(imgKey, subKey);
  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...params, wts })) {
    merged[k] = String(v).replace(/[!'()*]/g, '');
  }
  const query = Object.keys(merged)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(merged[k])}`)
    .join('&');
  const wRid = md5(query + mixinKey);
  return `${query}&w_rid=${wRid}`;
}

export function parseBilibiliUrl(url: string): { bvid: string; page: number } | null {
  try {
    const u = new URL(url);
    if (!/(?:^|\.)bilibili\.com$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i);
    if (!m) return null;
    const p = Math.max(1, Number(u.searchParams.get('p') || '1') || 1);
    return { bvid: m[1], page: p };
  } catch {
    return null;
  }
}

export function formatTime(seconds: number): string {
  const sec = Math.max(0, Math.floor(seconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${p(h)}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function withTimestamp(baseUrl: string, sec: number): string {
  const u = new URL(baseUrl);
  u.searchParams.set('t', String(Math.floor(sec)));
  return u.toString();
}

/** 将 B 站字幕数组按约 30 秒合并为带可点击时间戳的段落 */
export function mergeBilibiliSubtitles(
  body: BilibiliSubtitleItem[],
  baseUrl: string,
  bucketSeconds = 30,
): { markdown: string; html: string; chars: number } {
  const cleaned = body
    .map((it) => ({ from: Number(it.from || 0), content: String(it.content || '').replace(/\s+/g, ' ').trim() }))
    .filter((it) => it.content);

  if (!cleaned.length) return { markdown: '', html: '', chars: 0 };

  const mdParas: string[] = [];
  const htmlParas: string[] = [];
  let curStart = cleaned[0].from;
  let parts: string[] = [];
  let curLen = 0;

  const flush = () => {
    if (!parts.length) return;
    const text = parts.join(' ');
    const label = formatTime(curStart);
    const link = withTimestamp(baseUrl, curStart);
    mdParas.push(`[${label}](${link}) ${text}`);
    htmlParas.push(`<p><a href="${escapeHtml(link)}">[${label}]</a> ${escapeHtml(text)}</p>`);
  };

  for (const item of cleaned) {
    if (parts.length && (item.from - curStart >= bucketSeconds || curLen >= 200)) {
      flush();
      curStart = item.from;
      parts = [item.content];
      curLen = item.content.length;
    } else {
      parts.push(item.content);
      curLen += item.content.length;
    }
  }
  flush();

  const markdown = mdParas.join('\n\n');
  const html = htmlParas.join('\n');
  const chars = cleaned.reduce((acc, it) => acc + it.content.replace(/\s+/g, '').length, 0);
  return { markdown, html, chars };
}

function keyFromWbiUrl(u: string): string {
  const name = u.split('/').pop() || '';
  return name.split('.')[0] || '';
}

function pickSubtitleTrack(tracks: Array<{ lan?: string; subtitle_url?: string }>): { lan: string; url: string } | null {
  const valid = tracks.filter((t) => t.subtitle_url);
  if (!valid.length) return null;
  const order = ['zh-CN', 'zh-Hans', 'zh', 'ai-zh', 'zh-Hant', 'zh-TW', 'en-US', 'en', 'ai-en'];
  for (const pref of order) {
    const found = valid.find((t) => (t.lan || '').toLowerCase() === pref.toLowerCase());
    if (found) return { lan: found.lan || pref, url: found.subtitle_url! };
  }
  const first = valid[0];
  return { lan: first.lan || 'unknown', url: first.subtitle_url! };
}

/** 复用浏览器当前 B 站登录态拉取视频元数据与 AI/CC 字幕 */
export async function fetchBilibiliClip(url: string, fetchImpl: typeof fetch = fetch.bind(globalThis)): Promise<ClipData> {
  const parsed = parseBilibiliUrl(url);
  if (!parsed) throw new Error('不是有效的 B 站视频页链接');

  const cleanUrl = parsed.page > 1
    ? `https://www.bilibili.com/video/${parsed.bvid}/?p=${parsed.page}`
    : `https://www.bilibili.com/video/${parsed.bvid}/`;

  // 1. 视频基本信息 + cid
  const viewRes = await fetchImpl(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(parsed.bvid)}`, {
    credentials: 'include',
  });
  if (!viewRes.ok) throw new Error(`获取 B 站视频信息失败（HTTP ${viewRes.status}）`);
  const viewJson = (await viewRes.json()) as {
    code: number;
    message?: string;
    data?: {
      title?: string;
      desc?: string;
      duration?: number;
      cid?: number;
      owner?: { name?: string };
      pages?: Array<{ page: number; cid: number; part?: string; duration?: number }>;
    };
  };
  if (viewJson.code !== 0 || !viewJson.data) {
    throw new Error(`获取 B 站视频信息失败：${viewJson.message || viewJson.code}`);
  }

  const info = viewJson.data;
  const pages = info.pages || [];
  const pageInfo = pages.find((p) => p.page === parsed.page) || pages[0];
  const cid = pageInfo?.cid || info.cid;
  if (!cid) throw new Error('未能获取该视频的 cid');

  let title = (info.title || parsed.bvid).trim();
  if (pages.length > 1 && pageInfo?.part && !title.includes(pageInfo.part)) {
    title = `${title} - P${parsed.page} ${pageInfo.part}`;
  }
  const author = (info.owner?.name || '').trim();
  const duration = pageInfo?.duration || info.duration || 0;
  const desc = (info.desc || '').trim();

  // 2. 获取 WBI 签名公钥与登录状态
  const navRes = await fetchImpl('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include' });
  if (!navRes.ok) throw new Error(`获取 B 站签名参数失败（HTTP ${navRes.status}）`);
  const navJson = (await navRes.json()) as {
    data?: { isLogin?: boolean; wbi_img?: { img_url?: string; sub_url?: string } };
  };
  const imgKey = keyFromWbiUrl(navJson.data?.wbi_img?.img_url || '');
  const subKey = keyFromWbiUrl(navJson.data?.wbi_img?.sub_url || '');
  const isLogin = !!navJson.data?.isLogin;
  if (!imgKey || !subKey) throw new Error('未能获取 B 站 WBI 签名公钥');

  // 3. 获取字幕列表
  const signedQuery = signWbi({ bvid: parsed.bvid, cid }, imgKey, subKey);
  const playerRes = await fetchImpl(`https://api.bilibili.com/x/player/wbi/v2?${signedQuery}`, {
    credentials: 'include',
  });
  if (!playerRes.ok) throw new Error(`获取 B 站字幕列表失败（HTTP ${playerRes.status}）`);
  const playerJson = (await playerRes.json()) as {
    code: number;
    message?: string;
    data?: { subtitle?: { subtitles?: Array<{ lan?: string; subtitle_url?: string }> } };
  };
  const tracks = playerJson.data?.subtitle?.subtitles || [];
  const track = pickSubtitleTrack(tracks);

  if (!track) {
    if (!isLogin) {
      throw new Error('浏览器尚未登录 B 站，无法获取 AI 字幕（请先在当前浏览器登录 B 站，或把链接发给 Agent 离线转写）');
    }
    throw new Error('该视频没有可用的 B 站 AI/CC 字幕（可把链接发给 Agent 用离线 SenseVoice 转写）');
  }

  // 4. 下载字幕 JSON
  const subUrl = track.url.startsWith('//') ? 'https:' + track.url : track.url;
  const subRes = await fetchImpl(subUrl, { referrerPolicy: 'no-referrer' });
  if (!subRes.ok) throw new Error(`下载 B 站字幕失败（HTTP ${subRes.status}）`);
  const subJson = (await subRes.json()) as { body?: BilibiliSubtitleItem[] };
  const merged = mergeBilibiliSubtitles(subJson.body || [], cleanUrl);
  if (!merged.markdown) throw new Error('下载到的 B 站字幕为空');

  const metaMd = [
    `- UP 主：${author || '未知'}`,
    duration ? `- 时长：${formatTime(duration)}` : '',
    `- 字幕轨：${track.lan}`,
    desc ? `- 简介：${desc.replace(/\s+/g, ' ').slice(0, 200)}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const markdown = `${metaMd}\n\n### 带时间戳字幕\n\n${merged.markdown}`;
  const html = `<p><strong>UP 主</strong>：${escapeHtml(author || '未知')}${duration ? ` · <strong>时长</strong>：${formatTime(duration)}` : ''} · <strong>字幕</strong>：${escapeHtml(track.lan)}</p>${merged.html}`;

  return {
    url: cleanUrl,
    title,
    author,
    siteName: 'bilibili',
    markdown,
    html,
    images: [],
    excerpt: merged.markdown.slice(0, 140),
    length: merged.chars,
    selectionOnly: false,
    method: 'bilibili',
    origin: 'video',
    transcriptMarkdown: merged.markdown,
  };
}
