/** Windows / Obsidian 都不允许或会出问题的字符 */
const ILLEGAL = /[\\/:*?"<>|#^[\]\u0000-\u001f]/g;

export function sanitizeFilename(title: string, maxLength = 60): string {
  let name = title
    .replace(ILLEGAL, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim();
  if (name.length > maxLength) name = name.slice(0, maxLength).trim();
  return name;
}

export function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/** 本地时区的 YYYY-MM-DD */
export function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function localTime(d = new Date()): string {
  return `${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/** 本地时区的 YYYYMMDD-HHmmss，用于图片文件名前缀避免跨笔记撞名 */
export function localStamp(d = new Date()): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** 文件名为空时的兜底名字 */
export function fallbackName(d = new Date()): string {
  return `未命名剪藏 ${localDate(d)} ${localTime(d)}`;
}

/** 把 Vault 内路径编码成 URL 路径（逐段编码，保留斜杠；结尾的 / 表示文件夹） */
export function encodeVaultPath(p: string): string {
  const encoded = p.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return p.endsWith('/') ? encoded + '/' : encoded;
}

export function joinPath(...parts: string[]): string {
  return parts
    .map((p) => p.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
}
