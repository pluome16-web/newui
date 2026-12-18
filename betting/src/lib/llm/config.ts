import 'server-only';
import { type Tenant } from '@prisma/client';
import { encryptSecret, decryptSecret } from '../secretBox';
import { writeAudit } from '../audit';
import { PROVIDERS, isLlmProvider, type LlmProvider } from './providers';
// 写入统一走它(行锁内读改写)—— 缓存失效也由它承担,这里不再各自 bump
import { updateTenantConfig } from '../tenant';

// 租户的大模型配置(2026-08-02,PRD §3.2)。
//
// ── 存法沿用既有范式,不发明第二种 ────────────────────────────────────────
// 密钥经 `secretBox` 加密后进 `Tenant.config.llm` —— 与托管 xpub / RPC / 出款密钥
// 完全一样的存法(`custody.ts`)。**不新增 schema**。
//
// ── 谁能读到这把 key ──────────────────────────────────────────────────────
// **没有人。** 平台超管也读不到明文:本模块只导出 `llmView`(返回"已配置/未配置")
// 和内部用的 `apiKeyFor`(只给 client.ts 发请求用),**没有任何函数把明文返回给接口层**。
// 理由:这把 key 花的是租户自己的钱,平台没有读它的业务理由;
// 而"技术上能读"迟早会变成"某个页面顺手回显了"。
//
// ── 改动要留痕 ────────────────────────────────────────────────────────────
// 设置 / 更换 / 清除都写审计(**不含密钥内容**)。这是一个能直接产生账单的凭据,
// 换了没有痕迹的话,月底对不上账时无从查起。

export interface LlmConfig {
  provider?: LlmProvider;
  apiKey?: string;   // 密文(secretBox)
  model?: string;
  maxCallsPerMonth?: number;
  maxTokensPerMonth?: number;
  /** 最后一次改密钥的时间,给运营看"这把 key 是什么时候换的" */
  keyUpdatedAt?: string;
}

function readLlm(tenant: Tenant): LlmConfig {
  const cfg = tenant.config as Record<string, unknown> | null;
  const llm = cfg?.llm;
  return (llm && typeof llm === 'object' ? llm : {}) as LlmConfig;
}

/** 给接口层看的视图。**永远不含密钥**,只有"配没配"。 */
export function llmView(tenant: Tenant) {
  const c = readLlm(tenant);
  return {
    provider: c.provider ?? null,
    model: c.model ?? (c.provider ? PROVIDERS[c.provider].defaultModel : null),
    configured: !!c.apiKey,
    keyUpdatedAt: c.keyUpdatedAt ?? null,
    maxCallsPerMonth: c.maxCallsPerMonth ?? null,
    maxTokensPerMonth: c.maxTokensPerMonth ?? null,
  };
}

/** 租户配好了吗。没配好时 AI 功能必须显式显示「未配置」,**不许静默失灵**。 */
export function isLlmReady(tenant: Tenant): boolean {
  const c = readLlm(tenant);
  return !!c.apiKey && !!c.provider;
}

/** 取解密后的调用参数。**只给 `client.ts` 用** —— 不要在接口层调它。 */
export function llmCredentials(tenant: Tenant): { provider: LlmProvider; model: string; apiKey: string } | null {
  const c = readLlm(tenant);
  if (!c.apiKey || !c.provider || !isLlmProvider(c.provider)) return null;
  return {
    provider: c.provider,
    model: c.model || PROVIDERS[c.provider].defaultModel,
    apiKey: decryptSecret(c.apiKey),
  };
}

/**
 * LLM 配置的**唯一写入口**:读改写整段在行锁内(2026-09-01 盘点 #2)。
 *
 * ⚠️ 勘误:原注释写「读-改-写:**必须重读当前 config**,不能拿调用方手里的旧快照覆盖
 * 勘误 —— 那是本项目栽过的『tenant.config 丢更新』(#224)」。**这个结论是错的** ——
 * 勘误 它确实重读了,但**没有上锁**,而不上锁的重读只是把窗口变窄,并不解决丢更新:
 * 勘误 两个并发写者仍会各读到同一份、各写回自己那版,后提交的整包覆盖前者。
 *
 * 正确的做法是走 `updateTenantConfig`(事务内 `FOR UPDATE` 后读),
 * 且**回调收到的 `c` 必须是锁内读出来的** —— 只把写搬进锁内、读还在锁外的话,
 * `llm` 这一格内部照样互相覆盖。
 *
 * 返回改动**之前**的值:调用方要用它写审计(「首次设置」还是「替换」)。
 * 那个判断必须基于锁内看到的旧值,否则并发时会把 replace 记成 set。
 */
async function patchLlm(tenantId: string, mutate: (c: LlmConfig) => void): Promise<LlmConfig> {
  let before: LlmConfig = {};
  await updateTenantConfig(tenantId, (cfg) => {
    const c = ((cfg.llm as LlmConfig | undefined) ?? {}) as LlmConfig;
    before = { ...c };
    mutate(c);
    cfg.llm = c;
  });
  return before;
}

/** 设置供应商与模型(不碰密钥)。 */
export async function setLlmProvider(tenantId: string, provider: string, model: string, actor?: string | null): Promise<void> {
  if (!isLlmProvider(provider)) throw new Error(`未知供应商:${provider}`);
  await patchLlm(tenantId, (c) => {
    c.provider = provider;
    c.model = model.trim() || PROVIDERS[provider].defaultModel;
  });
  await writeAudit({
    tenantId, actorLabel: actor, action: 'llm.provider.set',
    targetType: 'Tenant', targetId: tenantId,
    metadata: { provider, model: model.trim() || PROVIDERS[provider].defaultModel },
  });
}

/**
 * 设置或清除 API Key。
 *
 * 传空串 = 清除。审计里**只记动作,不记密钥** —— 审计日志是给人查的,
 * 把密钥抄进去就等于多了一个明文副本,而且是在一张谁都能读的表里。
 */
export async function setLlmApiKey(tenantId: string, apiKey: string, actor?: string | null): Promise<void> {
  const key = apiKey.trim();
  // `before` 是**锁内**看到的旧值 —— 「首次设置」与「替换」的区分要基于它,
  // 拿锁外快照判的话并发时会把 replace 记成 set。
  const before = await patchLlm(tenantId, (c) => {
    if (key) {
      c.apiKey = encryptSecret(key);
      c.keyUpdatedAt = new Date().toISOString();
    } else {
      delete c.apiKey;
      delete c.keyUpdatedAt;
    }
  });
  await writeAudit({
    tenantId, actorLabel: actor,
    action: key ? (before.apiKey ? 'llm.key.replace' : 'llm.key.set') : 'llm.key.clear',
    targetType: 'Tenant', targetId: tenantId,
    metadata: { provider: before.provider ?? null }, // 注意:没有 key 本身
  });
}

/** 设置月度上限。`null` = 恢复平台默认;`0` = 明确不限(口径见 usage.ts)。 */
export async function setLlmCaps(tenantId: string, calls: number | null, tokens: number | null, actor?: string | null): Promise<void> {
  let applied: { maxCallsPerMonth?: number; maxTokensPerMonth?: number } = {};
  await patchLlm(tenantId, (c) => {
    if (calls == null) delete c.maxCallsPerMonth; else c.maxCallsPerMonth = Math.max(0, Math.floor(calls));
    if (tokens == null) delete c.maxTokensPerMonth; else c.maxTokensPerMonth = Math.max(0, Math.floor(tokens));
    applied = { maxCallsPerMonth: c.maxCallsPerMonth, maxTokensPerMonth: c.maxTokensPerMonth };
  });
  await writeAudit({
    tenantId, actorLabel: actor, action: 'llm.caps.set',
    targetType: 'Tenant', targetId: tenantId,
    metadata: { maxCallsPerMonth: applied.maxCallsPerMonth ?? null, maxTokensPerMonth: applied.maxTokensPerMonth ?? null },
  });
}
