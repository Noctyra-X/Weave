import { encodeVaultPath } from './filename';

export class VaultError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

/**
 * Obsidian Local REST API 客户端
 * https://github.com/coddingtonbear/obsidian-local-rest-api
 */
export class VaultClient {
  private base: string;

  constructor(apiUrl: string, private apiKey: string, private fetchImpl: typeof fetch = fetch.bind(globalThis)) {
    this.base = apiUrl.replace(/\/+$/, '');
  }

  private async request(method: string, path: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.base + path, {
        ...init,
        method,
        headers: { Authorization: `Bearer ${this.apiKey}`, ...(init.headers || {}) },
      });
    } catch {
      throw new VaultError('连不上 Obsidian：请确认 Obsidian 已打开、Local REST API 已启用、接口地址正确');
    }
    if (res.status === 401 || res.status === 403) throw new VaultError('API Key 不对', res.status);
    return res;
  }

  /** 检查连接和 API Key */
  async status(): Promise<{ authenticated: boolean; service?: string; versions?: unknown }> {
    const res = await this.request('GET', '/');
    if (!res.ok) throw new VaultError(`接口返回 ${res.status}`, res.status);
    const data = await res.json();
    if (!data.authenticated) throw new VaultError('API Key 不对', 401);
    return data;
  }

  async exists(vaultPath: string): Promise<boolean> {
    const res = await this.request('GET', `/vault/${encodeVaultPath(vaultPath)}`, { headers: { Accept: 'text/markdown' } });
    if (res.status === 404) return false;
    if (res.ok) return true;
    throw new VaultError(`检查文件 ${vaultPath} 时接口返回 ${res.status}`, res.status);
  }

  async getText(vaultPath: string): Promise<string | null> {
    const res = await this.request('GET', `/vault/${encodeVaultPath(vaultPath)}`, { headers: { Accept: 'text/markdown' } });
    if (res.status === 404) return null;
    if (res.ok) return await res.text();
    throw new VaultError(`读取文件 ${vaultPath} 时接口返回 ${res.status}`, res.status);
  }

  async putText(vaultPath: string, text: string): Promise<void> {
    // 文本统一用 text/markdown，接口只按类型选择解析方式，写入内容不变
    await this.put(vaultPath, text, 'text/markdown');
  }

  async putBinary(vaultPath: string, data: ArrayBuffer): Promise<void> {
    await this.put(vaultPath, data, 'application/octet-stream');
  }

  private async put(vaultPath: string, body: BodyInit, contentType: string): Promise<void> {
    const res = await this.request('PUT', `/vault/${encodeVaultPath(vaultPath)}`, {
      headers: { 'Content-Type': contentType },
      body,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new VaultError(`写入 ${vaultPath} 失败（${res.status}）${detail ? '：' + detail.slice(0, 200) : ''}`, res.status);
    }
  }
}
