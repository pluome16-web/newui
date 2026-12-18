import 'server-only';
import type { Tenant } from '@prisma/client';
import { PROVIDERS, endpointFor, type ChatMessage } from './providers';
import { llmCredentials, isLlmReady } from './config';
import { assertOutboundClean } from './redact';
import { checkCaps, recordUsage, type LlmFeature } from './usage';

// 大模型调用的**唯一出口**(2026-08-02,PRD §3.1)。
//
// 所有 AI 功能都经这一个函数出去。红线判定、限额、流水全部挂在这里,
// **不挂在调用方** —— 挂在调用方就等于第 6 个功能一定会忘掉其中一条,
// 而忘掉的那条是哪一条,要等出事才知道。
//
// ── 这个函数不做重试 ──────────────────────────────────────────────────────
// 重试一次就是**再花一次租户的钱**。该不该重试是调用方的业务判断
// (草稿生成值得重试,批量摘要不值得),不是管道该替它决定的。

/** 30 秒。**不可配** —— 可配的超时会变成"某个租户配了 5 分钟然后请求堆死连接池"。 */
const TIMEOUT_MS = 30_000;

export type LlmFailure =
  | { kind: 'not-configured' }          // 租户没配 —— **常态,不是异常**
  | { kind: 'cap-exceeded'; message: string }
  | { kind: 'redline'; message: string }
  | { kind: 'provider'; message: string; status?: number };

export type LlmResult =
  | { ok: true; text: string; provider: string; model: string; inputTokens: number; outputTokens: number; ms: number }
  | { ok: false; failure: LlmFailure };

export interface CompleteArgs {
  tenant: Tenant;
  feature: LlmFeature;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
}

/**
 * 发一次补全。
 *
 * 返回值是**判别联合**而不是抛错:「租户没配」在本产品里是常态
 * (只有租户自带 key),用异常表达常态会让每个调用方都写一个 try/catch,
 * 而漏写的那个就会把「没配置」显示成「系统错误」。
 */
export async function complete(args: CompleteArgs): Promise<LlmResult> {
  const { tenant, feature } = args;

  // ① 没配置 —— 明确返回,调用方据此显示「未配置 + 配置入口」,不许静默失灵
  if (!isLlmReady(tenant)) return { ok: false, failure: { kind: 'not-configured' } };
  const cred = llmCredentials(tenant);
  if (!cred) return { ok: false, failure: { kind: 'not-configured' } };

  // ② 数据红线(兜底闸)。在**花钱之前**扫,不是发出去之后才后悔。
  //    主闸是 redact.ts 的构建器;这里抓的是"有人绕过构建器手拼了字符串"。
  try {
    for (const m of args.messages) assertOutboundClean(m.content);
  } catch (e) {
    return { ok: false, failure: { kind: 'redline', message: (e as Error).message } };
  }

  // ③ 月度上限
  const cap = await checkCaps(tenant);
  if (!cap.ok) return { ok: false, failure: { kind: 'cap-exceeded', message: cap.reason! } };

  const def = PROVIDERS[cred.provider];
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(endpointFor(cred.provider), {
      method: 'POST',
      headers: def.headers(cred.apiKey),
      body: JSON.stringify(def.body({
        model: cred.model, messages: args.messages,
        maxTokens: args.maxTokens ?? 1024, temperature: args.temperature,
      })),
      signal: ctrl.signal,
    });
    const ms = Date.now() - started;
    const raw = await res.text();

    if (!res.ok) {
      // **错误原样透出**:「密钥无效」和「余额不足」是两件事,
      // 合并成"连接失败"运营就无从下手。状态码一并带上。
      const message = `${res.status} ${raw.slice(0, 300)}`;
      await recordUsage({ tenantId: tenant.id, provider: cred.provider, model: cred.model, feature, ms, ok: false, error: message });
      return { ok: false, failure: { kind: 'provider', message, status: res.status } };
    }

    let parsed: { text: string; usage: { inputTokens: number; outputTokens: number } };
    try {
      parsed = def.parse(JSON.parse(raw));
    } catch {
      const message = `响应解析失败(供应商返回了非预期的结构):${raw.slice(0, 200)}`;
      await recordUsage({ tenantId: tenant.id, provider: cred.provider, model: cred.model, feature, ms, ok: false, error: message });
      return { ok: false, failure: { kind: 'provider', message } };
    }

    await recordUsage({
      tenantId: tenant.id, provider: cred.provider, model: cred.model, feature, ms, ok: true,
      inputTokens: parsed.usage.inputTokens, outputTokens: parsed.usage.outputTokens,
    });
    return {
      ok: true, text: parsed.text, provider: cred.provider, model: cred.model,
      inputTokens: parsed.usage.inputTokens, outputTokens: parsed.usage.outputTokens, ms,
    };
  } catch (e) {
    const ms = Date.now() - started;
    const aborted = (e as Error).name === 'AbortError';
    const message = aborted ? `请求超时(${TIMEOUT_MS / 1000} 秒未返回)` : `请求失败:${(e as Error).message}`;
    // 超时也记流水:**请求已经发出去了,租户很可能已经被计费**。
    // 不记的话账面上这次调用不存在,而账单上它存在。
    await recordUsage({ tenantId: tenant.id, provider: cred.provider, model: cred.model, feature, ms, ok: false, error: message });
    return { ok: false, failure: { kind: 'provider', message } };
  } finally {
    clearTimeout(timer);
  }
}

/** 给人看的失败文案(后台统一用它,别各页各写一遍)。 */
/**
 * 失败翻人话。**每一种都要说得出「下一步做什么」** ——
 * 只说「怎么了」不说「怎么办」,运营就只能来问人。
 *
 * `cap-exceeded` 尤其要区分出来(2026-08-03 自审):它既不是模型的问题、也不是
 * 运营输入的问题,而是**这个月的额度用完了**。混进「大模型没能回答」里的话,
 * 运营会去查供应商状态、换个说法重试,而真正要做的是去配置页调高上限或等下个月
 * —— 与红线那条被误报成「出现了手机号」是同一类错误:说错原因,把排查引向错误方向。
 */
export function failureText(f: LlmFailure): string {
  switch (f.kind) {
    case 'not-configured': return '尚未配置大模型供应商与密钥';
    case 'cap-exceeded': return `${f.message}。可在「AI 供应商」页(/admin/llm)调高本月上限,或等下个月自动重置`;
    case 'redline': return f.message;
    case 'provider': return f.message;
  }
}
