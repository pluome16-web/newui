// 大模型供应商注册表(2026-08-02)。**单一事实源**,与 `eventTypes` / `networks` 同一范式。
//
// 加一家 = 加一条,**不改调用方**。三家的能力面是一致的(对话补全 + 用量回报),
// 差异只在请求形状与用量字段名上,所以差异全部收在这张表的适配函数里。
//
// ── base URL 是常量,不是配置项 ────────────────────────────────────────────
// PRD §3.3:租户**不能**填 base URL。租户填什么、服务器就请求什么 = SSRF,
// 他可以让我方服务器去打云元数据地址或任意内网。真有自建代理需求走平台侧环境变量
// (部署方可控、租户不可控)。这里的 `baseUrl` 就是那个唯一来源。

import { assertSafeOutboundUrl } from '../outboundUrl';

export const LLM_PROVIDERS = ['openai', 'claude', 'openrouter'] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompleteRequest {
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  temperature?: number;
}

/** 归一化后的用量口径 —— 三家字段名不同,**在这里统一,不在消费侧各判一次**。 */
export interface NormalizedUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderDef {
  label: string;
  /** 官方地址,**常量**;自建代理走平台 env(见文件头) */
  baseUrl: string;
  /** 补全接口的路径 */
  path: string;
  /** 建议模型清单(只是建议 —— 模型名是自由文本,理由见下) */
  suggestedModels: string[];
  defaultModel: string;
  /** 鉴权头 */
  headers: (apiKey: string) => Record<string, string>;
  /** 请求体 */
  body: (req: CompleteRequest) => unknown;
  /** 从响应里取正文与用量 */
  parse: (json: unknown) => { text: string; usage: NormalizedUsage };
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export const PROVIDERS: Record<LlmProvider, ProviderDef> = {
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com',
    path: '/v1/chat/completions',
    suggestedModels: ['gpt-4o', 'gpt-4o-mini'],
    defaultModel: 'gpt-4o-mini',
    headers: (k) => ({ Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' }),
    body: (r) => ({
      model: r.model, messages: r.messages,
      max_tokens: r.maxTokens, temperature: r.temperature ?? 0.7,
    }),
    parse: (j) => {
      const o = j as { choices?: Array<{ message?: { content?: string } }>; usage?: Record<string, unknown> };
      return {
        text: o.choices?.[0]?.message?.content ?? '',
        usage: { inputTokens: num(o.usage?.prompt_tokens), outputTokens: num(o.usage?.completion_tokens) },
      };
    },
  },

  claude: {
    label: 'Claude(Anthropic)',
    baseUrl: 'https://api.anthropic.com',
    path: '/v1/messages',
    suggestedModels: ['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5-20251001'],
    defaultModel: 'claude-sonnet-5',
    headers: (k) => ({ 'x-api-key': k, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' }),
    body: (r) => {
      // Anthropic 的 system 是**顶层字段**,不在 messages 里 —— 混在 messages 里会被拒。
      // 这正是"差异收在适配层"的意思:调用方永远只用统一的 messages 形状。
      const system = r.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const rest = r.messages.filter((m) => m.role !== 'system');
      return {
        model: r.model, max_tokens: r.maxTokens, temperature: r.temperature ?? 0.7,
        ...(system ? { system } : {}), messages: rest,
      };
    },
    parse: (j) => {
      const o = j as { content?: Array<{ type?: string; text?: string }>; usage?: Record<string, unknown> };
      return {
        text: (o.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join(''),
        usage: { inputTokens: num(o.usage?.input_tokens), outputTokens: num(o.usage?.output_tokens) },
      };
    },
  },

  openrouter: {
    label: 'OpenRouter(转发层)',
    baseUrl: 'https://openrouter.ai',
    path: '/api/v1/chat/completions',
    // **OpenRouter 是转发层**:同一个 key 后面可以是任意供应商的任意模型。
    // 所以模型名**不能做成枚举**,只能是自由文本 + 一份建议清单 ——
    // 做成枚举的话,对方上新模型我们就得跟着发版,而这正是租户选它的理由。
    suggestedModels: ['openai/gpt-4o-mini', 'anthropic/claude-sonnet-4', 'google/gemini-flash-1.5'],
    defaultModel: 'openai/gpt-4o-mini',
    headers: (k) => ({ Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' }),
    body: (r) => ({ model: r.model, messages: r.messages, max_tokens: r.maxTokens, temperature: r.temperature ?? 0.7 }),
    parse: (j) => {
      const o = j as { choices?: Array<{ message?: { content?: string } }>; usage?: Record<string, unknown> };
      return {
        text: o.choices?.[0]?.message?.content ?? '',
        usage: { inputTokens: num(o.usage?.prompt_tokens), outputTokens: num(o.usage?.completion_tokens) },
      };
    },
  },
};

export function isLlmProvider(v: unknown): v is LlmProvider {
  return typeof v === 'string' && (LLM_PROVIDERS as readonly string[]).includes(v);
}

/**
 * 拼出最终请求地址。
 *
 * `LLM_BASE_URL_<PROVIDER>` 环境变量可以覆盖(自建代理用)——
 * **这是部署方的开关,不是租户的**。覆盖值同样要过出站地址闸:
 * 部署方可信不等于部署方不会写错,而写错的形态是我方服务器去请求一个内网地址。
 */
/**
 * 自建代理的地址覆盖。**必须逐个静态写出来,不能拼变量名。**
 *
 * 第一版用模板字符串按供应商名拼出变量名 —— 看着更"聪明",但**动态拼出来的变量名
 * 对所有源码扫描都是隐形的**:部署指南的配置清单是扫源码里的环境变量读取点生成的,
 * 于是这三个开关在指南里根本不存在;而部署清单的对账守卫反过来会报「清单里有、代码不读」。
 * `test/deploymentConfig.test.ts` 当场抓住了这一点。
 * 写死三行,少一点聪明,换来"配置面是可枚举的"。
 */
function baseUrlOverride(provider: LlmProvider): string | undefined {
  // 穷举 switch:加一家供应商时**编译期**就会提醒这里也要加一行,
  // 而不是等到某天发现"那家的代理开关一直不生效"。
  switch (provider) {
    case 'openai': return process.env.LLM_BASE_URL_OPENAI;
    case 'claude': return process.env.LLM_BASE_URL_CLAUDE;
    case 'openrouter': return process.env.LLM_BASE_URL_OPENROUTER;
  }
}

export function endpointFor(provider: LlmProvider): string {
  const def = PROVIDERS[provider];
  const override = baseUrlOverride(provider);
  const base = (override || def.baseUrl).replace(/\/$/, '');
  const url = `${base}${def.path}`;
  if (!(isLoopback(url) && process.env.LLM_E2E_ALLOW_LOCAL === '1')) assertSafeOutboundUrl(url);
  return url;
}

/**
 * 仅回环地址(127.0.0.1 / ::1 / localhost)。
 *
 * ── 为什么要有这个口子,以及为什么它只开这么大 ────────────────────────────
 * E2E 要用一个**可控的假供应商**验证请求形状、流水、限额、红线 —— 假服务只能起在本机,
 * 而出站闸禁止内网地址。所以需要一个测试用的口子。
 *
 * **但绝不能做成"关掉出站闸"的总开关**:那样一来,生产上误设一个环境变量,
 * 租户/攻击者就能让服务器去打云元数据地址(`169.254.169.254`)或内网任意主机 ——
 * 一个为了测试而留的后门,变成了这批要堵的那个洞本身。
 *
 * 所以口子收窄到**只有回环**:回环只能打到这台机器自己,打不到内网里的任何别的主机。
 * 私网段(10./192.168./172.16-31.)、链路本地(169.254.)、唯一本地(fc00::/7)
 * **即使开了这个旗也照样被拦**。`test/llmPipeline.test.ts` 钉住这一点。
 */
function isLoopback(raw: string): boolean {
  try {
    const h = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return h === '127.0.0.1' || h === '::1' || h === 'localhost';
  } catch { return false; }
}
