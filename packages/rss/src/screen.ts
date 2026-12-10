import type { CandidateSummary, ImportPlan, SelectedPlanItem, SkippedPlanItem } from './types';
import type { TaxonomyTag } from './vault-meta';

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  minScore?: number;
  maxSelect?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface RawLlmItem {
  idx: number;
  score?: number;
  keep?: boolean;
  title?: string;
  tags?: string[];
  summary?: string;
  highlights?: string[];
  ai_recommend?: string;
  ai_reason?: string;
  skip_reason?: string;
}

function stripJsonFence(text: string): string {
  const t = text.trim();
  const m = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return m ? m[1].trim() : t;
}

/**
 * 调用 OpenAI 兼容接口（云端 API 或本地 Ollama / LM Studio）对候选 RSS 文章打分筛选。
 */
export async function screenWithLlm(
  candidates: CandidateSummary[],
  prefs: string,
  taxonomy: TaxonomyTag[],
  cfg: LlmConfig,
): Promise<ImportPlan> {
  if (!candidates.length) return { selected: [], skipped: [] };
  if (!cfg.baseUrl || !cfg.model) {
    throw new Error('缺少 LLM_BASE_URL 或 LLM_MODEL，请在 packages/rss/.env 中配置');
  }

  const minScore = cfg.minScore ?? 4;
  const maxSelect = cfg.maxSelect ?? 5;
  const timeoutMs = cfg.timeoutMs ?? 90000;
  const fetchImpl = cfg.fetchImpl || fetch.bind(globalThis);
  const legalTags = new Set(taxonomy.map((t) => t.tag));

  const taxonomyText = taxonomy.map((t) => `- ${t.tag}: ${t.description}`).join('\n');
  const listText = candidates
    .map((c, i) => `[${i}] 来源=${c.feed} | 日期=${c.published} | 标题=${c.title}\n    简介=${c.snippet}`)
    .join('\n');

  const systemPrompt = [
    '你是个人知识工作流 Weave（思纬）的 RSS 筛选助手。',
    '请根据用户的「偏好与关注题材」和「合法标签词表」，对每条候选文章打 1~5 分，并决定是否收入 Inbox。',
    `规则：`,
    `1. 只有 score >= ${minScore} 的文章设 keep: true，总数最多 ${maxSelect} 篇（择优）。`,
    '2. tags 只能从合法标签词表中选 1~3 个最具体的标签，绝对不要自造标签。',
    '3. summary 用中文写一句话结论（≤ 80 字），不要以"本文介绍了…"开头；highlights 写 2~4 条要点（仅依据标题与简介，不编造）。',
    '4. ai_recommend 只能是 "learn"（值得精读学习）或 "skip"（留存参考即可），ai_reason ≤ 45 字。',
    '5. 严格输出纯 JSON，不要附加任何解释：',
    '{"items":[{"idx":0,"score":5,"keep":true,"title":"可选中文标题","tags":["topic/ai/agent"],"summary":"...","highlights":["..."],"ai_recommend":"learn","ai_reason":"..."},{"idx":1,"score":2,"keep":false,"skip_reason":"快讯"}]}',
  ].join('\n');

  const userPrompt = [
    '## 用户偏好与关注题材',
    prefs || '（未设置，默认关注 AI Agent、大模型工程实践、摄影、效率工具深度内容，过滤水文快讯）',
    '',
    '## 合法标签词表',
    taxonomyText || '（无）',
    '',
    `## 候选文章（共 ${candidates.length} 篇）`,
    listText,
  ].join('\n');

  const endpoint = cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new Error(`调用 LLM 接口失败（${endpoint}）：${e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`LLM 接口返回 ${res.status}：${detail.slice(0, 300)}`);
  }

  const payload = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = payload.choices?.[0]?.message?.content || '';
  let parsed: { items?: RawLlmItem[] };
  try {
    parsed = JSON.parse(stripJsonFence(content)) as { items?: RawLlmItem[] };
  } catch {
    throw new Error(`LLM 返回的内容不是合法 JSON：${content.slice(0, 300)}`);
  }

  const byIdx = new Map<number, RawLlmItem>();
  for (const it of parsed.items || []) {
    if (typeof it.idx === 'number' && it.idx >= 0 && it.idx < candidates.length) {
      byIdx.set(it.idx, it);
    }
  }

  const keptRaw = [...byIdx.values()]
    .filter((it) => it.keep && (it.score ?? minScore) >= minScore)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .slice(0, maxSelect);
  const keptSet = new Set(keptRaw.map((it) => it.idx));

  const selected: SelectedPlanItem[] = keptRaw.map((it) => {
    const c = candidates[it.idx];
    const tags = (it.tags || []).map((t) => String(t).replace(/^#/, '').trim()).filter((t) => legalTags.has(t)).slice(0, 4);
    const rec = it.ai_recommend === 'learn' || it.ai_recommend === 'skip' ? it.ai_recommend : 'learn';
    return {
      key: c.key,
      title: it.title?.trim() || undefined,
      tags,
      summary: (it.summary || '').trim().slice(0, 80),
      highlights: (it.highlights || []).map((h) => String(h).trim()).filter(Boolean).slice(0, 5),
      ai_recommend: rec,
      ai_reason: (it.ai_reason || '').trim().slice(0, 50),
      score: it.score,
    };
  });

  const skipped: SkippedPlanItem[] = [];
  candidates.forEach((c, idx) => {
    if (keptSet.has(idx)) return;
    const it = byIdx.get(idx);
    skipped.push({
      key: c.key,
      reason: it?.skip_reason?.trim() || (typeof it?.score === 'number' ? `score=${it.score}` : 'not-selected'),
    });
  });

  return { selected, skipped };
}
