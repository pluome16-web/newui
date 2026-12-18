import 'server-only';
import { Prisma, type ProviderIntegration as IntegrationRow } from '@prisma/client';
import { prisma } from './prisma';
import { encryptSecret, decryptSecret } from './secretBox';
import { isEncrypted } from './secretBoxSpec';
import { writeAudit } from './audit';
import { bumpCatalogCacheInTx, invalidateLocalCatalogCache } from './catalogCache';
import {
  PROVIDER_FIELDS, isRegisteredProvider, missingRequired, integrationState, canOpenNewRounds,
  validateToggle, redactConfig,
  type IntegrationState, type ProviderIntegrationConfig, type RedactedField,
} from './providerIntegrationSpec';

/**
 * 游戏供应商接入面的**唯一读写模块**(task-02,PRD `2026-09-03-provider-integration-console.md` §3.2)。
 *
 * 全项目只有这个文件碰 `ProviderIntegration` 表:三家适配器换源(task-03)、开局闸(task-04)、
 * 调度器分流(task-05)、后台页与接口(task-06)全部只调这里导出的函数。
 * 守卫 `test/providerIntegration.test.ts` 扫全部 `src/`:`.providerIntegration.` 只许出现在本文件。
 *
 * ── 为什么这张表不带 tenantId(隔离守卫为何扫不到它)──────────────────────────
 * 供应商是**平台级商务关系**:凭据是平台与对方签的,一份凭据服务全部租户;租户级的只有
 * 「上不上架」(`TenantGame`)。表上没有 `tenantId` 列,`tenantScopeGuard` 按「模型有没有 tenantId」
 * 取扫描面,所以它不在守卫范围内 —— **这是设计,不是漏登记**,故也不进 `crossTenantSweeps.ts`
 *(那张表登记的是"带 tenantId 却要跨租户扫"的任务)。判据:这一行读出来的东西会不会只给某一个租户看?
 * 不会 —— 三家的配置对所有租户是同一份。
 *
 * ── 写:回调,不收整包 ──────────────────────────────────────────────────────
 * 2026-09-01 资金盘点 #2:调用方在锁外读出子对象、改一格、再把整个对象传进去写,同一顶层键内部
 * 互相覆盖,零报错。所以 `updateProviderIntegration` 收的是**回调**,回调拿到的 `draft` 是
 * 事务内 `FOR UPDATE` 之后刚读出来的值(照 `tenant.ts` 的 `updateTenantConfig`)。
 * 密钥字段:回调里赋**明文**,写入口负责经 `secretBox` 加密;没动的密钥项在 draft 里是密文(不可读),
 * 原样写回。判定「动没动」用 `isEncrypted` —— 一段真正的供应商密钥不可能长成 `v2:iv:tag:enc` 的形状。
 * 目录缓存的 bump 与行写入**同一事务**(PRD R4):不然关掉开关后游戏还在大厅挂十秒以上。
 *
 * ── 读:进程内缓存 + 5 秒 TTL + 写时失效 ────────────────────────────────────
 * 四条硬口径(PRD §3.2,每条都有单测钉着):
 *  1. **fail-closed**:库不可达 / 解密失败 / 未配置 → `configured=false`、取值为空串、四态为「未配置」。
 *     回调面若在读不出密钥时放行,等于任何人都能伪造派彩。
 *  2. **没有「取不到就用别的」的兜底**:本文件代码里不出现 `||`;`??` 右边只许是空串 / null / false。
 *  3. **首次读取时自愈导入(R5)**:行不存在时从 env 导入一次、`configSource='env-migrated'`、写一条审计;
 *     之后再不读 env。这不构成双源 —— 只在「行不存在」这一个瞬间发生一次。
 *  4. **缓存里存的是明文密钥,有意的取舍**:每笔回调都解密一次会把 AES 解密放进热路径;进程内存里的
 *     明文与 `process.env` 里的明文是同一个暴露面。⚠️ 代价:**多实例下换密钥后最长 5 秒可能有实例
 *     仍用旧密钥签名 → 间歇性签名失败。** 5 秒是可接受窗口,再长不行(间歇性失败最难查)。
 *
 * ── 同步取值怎么可能读库(给 task-03 的话)────────────────────────────────────
 * 三家现有取值函数(`cgSecretKey()` / `ehApiUrl()` / `secretKey()`)全是**同步**的,而库只能异步读。
 * 所以同步取值(`providerConfigValue` / `providerConfigured`)读的是**进程内快照**:
 *  · 快照新鲜(<5s)→ 直接返回;
 *  · 快照过期 → 返回旧值,同时在后台刷新(stale-while-revalidate;严格 5 秒边界由异步入口保证);
 *  · **没有快照(进程刚起)→ 返回空串 / false(fail-closed),同时触发后台加载。**
 * 第三条意味着:**每个异步入口(路由 / 适配器的 async 函数)要先 `await ensureProviderIntegration(p)`**
 * 再调同步取值,否则进程启动后的第一笔回调会被拒一次。要么就直接用异步的 `getProviderIntegration`。
 * 任务单原文写「三家现有取值函数全是同步的,所以换源是安全的」—— 那句话只在快照已热时成立,
 * 这里把条件写明,免得 task-03 以为不用加 await。
 *
 * ── 服务器总闸 `PROVIDER_FORCE_OFF` ─────────────────────────────────────────
 * 逗号分隔收三家,**只能关不能开**,所以不构成双源。判定用 `providerIntegrationSpec.integrationState`,
 * 本文件不写第二份四档字面量。
 */

// ── 依赖注入(只为单测;生产路径用默认值)─────────────────────────────────────

/** 本模块用到的那几个 Prisma 入口。收窄成接口是为了单测能喂一个内存假库进来。 */
export interface IntegrationDb {
  $transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
  providerIntegration: {
    findUnique(args: { where: { provider: string } }): Promise<IntegrationRow | null>;
    create(args: { data: Prisma.ProviderIntegrationCreateInput }): Promise<IntegrationRow>;
  };
}

interface Deps {
  db: IntegrationDb;
  audit: typeof writeAudit;
  now: () => number;
}

const DEFAULT_DEPS: Deps = { db: prisma, audit: writeAudit, now: () => Date.now() };
let deps: Deps = DEFAULT_DEPS;

/** 测试后门:换掉库 / 审计 / 时钟。传 null 恢复默认。 */
export function _setProviderIntegrationDepsForTest(next: Partial<Deps> | null): void {
  deps = next ? { ...DEFAULT_DEPS, ...next } : DEFAULT_DEPS;
}

/** 测试后门:清空进程内快照。 */
export function _clearProviderIntegrationCacheForTest(): void {
  cache.clear();
  inflight.clear();
}

// ── 快照 ────────────────────────────────────────────────────────────────────

export const PROVIDER_INTEGRATION_TTL_MS = 5_000;

/** `config` jsonb 里的保留键:密钥项各自最后一次被改的时间(给后台显示「已配置(最后更新 …)」)。 */
const META_KEY = '_meta';
interface ConfigMeta { secretUpdatedAt?: Record<string, string> }

interface Snapshot {
  provider: string;
  /** 原始行(解密前)。库不可达 / 行建不出来时为 null。视图函数从它做脱敏。 */
  row: IntegrationRow | null;
  /** 读失败的**人话**原因;null = 读到了且全部解得开。非 null 时下面全部 fail-closed。 */
  readError: string | null;
  /** 明文取值(含密钥)。**只给适配器**;读失败时是空对象。 */
  values: Record<string, string>;
  /** 缺的必填项键名;读失败时 = 全部必填项。 */
  missing: string[];
  loadedAt: number;
}

const cache = new Map<string, Snapshot>();
const inflight = new Map<string, Promise<Snapshot>>();

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isFresh(s: Snapshot): boolean {
  return deps.now() - s.loadedAt < PROVIDER_INTEGRATION_TTL_MS;
}

function allRequired(provider: string): string[] {
  return (isRegisteredProvider(provider) ? PROVIDER_FIELDS[provider] : []).filter((f) => f.required).map((f) => f.key);
}

function failedSnapshot(provider: string, row: IntegrationRow | null, reason: string): Snapshot {
  return { provider, row, readError: reason, values: {}, missing: allRequired(provider), loadedAt: deps.now() };
}

function metaOf(config: ProviderIntegrationConfig): ConfigMeta {
  const m = config[META_KEY];
  return m && typeof m === 'object' && !Array.isArray(m) ? (m as ConfigMeta) : {};
}

/** 把一行解成快照:密钥项解密进 `values`;任一项解不开 → 整份 fail-closed(半份配置比没配置更糟)。 */
function resolveRow(row: IntegrationRow): Snapshot {
  const provider = row.provider;
  if (!isRegisteredProvider(provider)) return failedSnapshot(provider, row, `供应商 ${provider} 未在 PROVIDER_FIELDS 登记`);
  const config = (row.config as ProviderIntegrationConfig | null) ?? {};
  const values: Record<string, string> = {};
  for (const f of PROVIDER_FIELDS[provider]) {
    const raw = config[f.key];
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    if (!f.secret) { values[f.key] = raw; continue; }
    try {
      values[f.key] = decryptSecret(raw);
    } catch (e) {
      return failedSnapshot(provider, row,
        `${f.label}解不开(加密密钥 CUSTODY_ENC_KEY 是不是换过了?轮换要走 npm run secrets:reencrypt):${messageOf(e)}`);
    }
  }
  return { provider, row, readError: null, values, missing: missingRequired(provider, values), loadedAt: deps.now() };
}

// ── 自愈导入(R5):行不存在时从 env 导入一次 ─────────────────────────────────

/**
 * 保证这一行存在。不存在就建:从 env 读一遍 legacy 键(**这是全项目唯一还读那些 env 的地方**),
 * 有值就导入并标 `env-migrated`;一个都没有就建一行空配置(`admin`,等运营来填)。
 * 两个实例同时首读会撞主键 —— 撞了就是别人先建好了,重读即可。
 */
async function ensureRow(provider: string): Promise<IntegrationRow> {
  const existing = await deps.db.providerIntegration.findUnique({ where: { provider } });
  if (existing) return existing;
  const fields = PROVIDER_FIELDS[provider];
  if (!fields) throw new Error(`供应商 ${provider} 未在 PROVIDER_FIELDS 登记 —— 接新厂商先登记字段清单`);

  const config: Record<string, unknown> = {};
  const secretUpdatedAt: Record<string, string> = {};
  const imported: string[] = [];
  const nowIso = new Date(deps.now()).toISOString();
  for (const f of fields) {
    // `legacyEnv === null` = 这一项不是从 env 迁来的(接入面之后新加的,如同步周期)——
    // 跳过,不许拿一个占位名去 process.env 里捞。
    if (f.legacyEnv === null) continue;
    const raw = process.env[f.legacyEnv];
    const v = typeof raw === 'string' ? raw.trim() : '';
    if (!v) continue;
    imported.push(f.key);
    if (f.secret) { config[f.key] = encryptSecret(v); secretUpdatedAt[f.key] = nowIso; }
    else config[f.key] = v;
  }
  if (Object.keys(secretUpdatedAt).length > 0) config[META_KEY] = { secretUpdatedAt } satisfies ConfigMeta;
  // 与迁移前行为一致:必填齐了就算接通(那时「配没配」就是开关)
  const enabled = missingRequired(provider, config).length === 0;
  const configSource = imported.length > 0 ? 'env-migrated' : 'admin';

  let row: IntegrationRow;
  try {
    row = await deps.db.providerIntegration.create({
      data: { provider, enabled, config: config as Prisma.InputJsonValue, configSource, updatedBy: null },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const won = await deps.db.providerIntegration.findUnique({ where: { provider } });
      if (won) return won;
    }
    throw e;
  }
  // 审计只记**导了哪些键**,绝不记值。读路径上审计失败不该让取值失败 —— 行本身的 configSource 就是留痕。
  await deps.audit({
    tenantId: null, actorLabel: '系统', action: 'provider_integration.env_migrated',
    targetType: 'ProviderIntegration', targetId: provider,
    metadata: { provider, importedKeys: imported, enabled, configSource },
  }).catch(() => {});
  return row;
}

// ── 读 ──────────────────────────────────────────────────────────────────────

/** 真正去库里读一次(带在途去重)。任何失败都变成 fail-closed 快照,**不抛**。 */
function load(provider: string): Promise<Snapshot> {
  const running = inflight.get(provider);
  if (running) return running;
  const p = (async (): Promise<Snapshot> => {
    let snap: Snapshot;
    try {
      snap = resolveRow(await ensureRow(provider));
    } catch (e) {
      snap = failedSnapshot(provider, null, `供应商配置读取失败:${messageOf(e)}`);
    }
    cache.set(provider, snap);
    return snap;
  })();
  inflight.set(provider, p);
  void p.finally(() => { if (inflight.get(provider) === p) inflight.delete(provider); });
  return p;
}

async function snapshot(provider: string): Promise<Snapshot> {
  const hit = cache.get(provider);
  if (hit && isFresh(hit)) return hit;
  return load(provider);
}

/** 同步看一眼:有快照就给(过期的也给,后台刷新);没有就触发加载并返回 null(调用方按 fail-closed 处理)。 */
function peek(provider: string): Snapshot | null {
  const hit = cache.get(provider);
  if (!hit || !isFresh(hit)) void load(provider);
  return hit ?? null;
}

function stateOf(snap: Snapshot): IntegrationState {
  return integrationState({
    provider: snap.provider,
    enabled: snap.readError ? false : (snap.row?.enabled ?? false),
    config: snap.readError ? null : snap.values,
    forceOffRaw: process.env.PROVIDER_FORCE_OFF,
  });
}

export interface ResolvedIntegration {
  provider: string;
  /** 四态(含服务器总闸)。只有 `enabled` 能开新局。 */
  state: IntegrationState;
  /** 必填项齐、且读得出来。**与开关无关** —— 派彩回调只要它,不要 `state`。 */
  configured: boolean;
  /** 明文取值(含密钥)。**只给适配器签名 / 出站用,不许进接口层或日志。** 读失败时为空对象。 */
  values: Record<string, string>;
  missing: string[];
  disabledReason: string | null;
  readError: string | null;
}

function toResolved(snap: Snapshot): ResolvedIntegration {
  return {
    provider: snap.provider,
    state: stateOf(snap),
    configured: snap.readError === null && snap.missing.length === 0,
    values: snap.values,
    missing: snap.missing,
    disabledReason: snap.row?.disabledReason ?? null,
    readError: snap.readError,
  };
}

/** 异步读(缓存 5s)。适配器里能 await 的地方优先用它。 */
export async function getProviderIntegration(provider: string): Promise<ResolvedIntegration> {
  return toResolved(await snapshot(provider));
}

/** 让快照就位:异步入口先 await 它,后面的同步取值才不会在进程刚起时被 fail-closed 拒一次。 */
export async function ensureProviderIntegration(provider: string): Promise<void> {
  await snapshot(provider);
}

/** 进程启动 / 调度器起来时预热全部已登记供应商(失败不抛,各家自成快照)。 */
export async function warmProviderIntegrations(): Promise<void> {
  await Promise.all(Object.keys(PROVIDER_FIELDS).map((p) => snapshot(p)));
}

/**
 * **同步**取一个配置项的明文。快照缺失 / 读失败 / 未配置 → 空串(fail-closed)。
 * 给三家保持同步签名的取值函数换源用(`cgSecretKey()` 这类)。
 */
export function providerConfigValue(provider: string, key: string): string {
  const snap = peek(provider);
  if (!snap) return '';
  const v = snap.values[key];
  return typeof v === 'string' ? v : '';
}

/** **同步**判「配没配」(必填齐且读得出)。快照缺失 → false。派彩回调面用它,不用 `providerEnabled`。 */
export function providerConfigured(provider: string): boolean {
  const snap = peek(provider);
  return snap !== null && snap.readError === null && snap.missing.length === 0;
}

/** 四态。 */
export async function providerState(provider: string): Promise<IntegrationState> {
  return stateOf(await snapshot(provider));
}

/** 能不能开新局(启动 / 钱包认证 / 下注)。给 task-04 的开局闸用;**派彩 / 结算 / 冲正 / 退款不看它**。 */
export async function providerEnabled(provider: string): Promise<boolean> {
  return canOpenNewRounds(await providerState(provider));
}

/** 此刻能开新局的供应商键清单 —— 给玩家口径的目录 SQL 做 `provider IN (...)`。 */
export async function enabledProviders(): Promise<string[]> {
  const out: string[] = [];
  for (const p of Object.keys(PROVIDER_FIELDS)) if (await providerEnabled(p)) out.push(p);
  return out;
}

// ── 写:唯一写入口 ──────────────────────────────────────────────────────────

export interface IntegrationDraft {
  enabled: boolean;
  disabledReason: string | null;
  /**
   * 字段键 → 值。非密钥项是明文,可读可改;**密钥项是密文,不可读**,要改就赋明文
   *(写入口负责加密),赋空串或 delete = 清除。只许出现 `PROVIDER_FIELDS[provider]` 里的键。
   */
  config: Record<string, string>;
  /** 「测试连接」结果;不动它就原样保留。 */
  lastCheck: { at: Date; ok: boolean; detail: string | null } | null;
}

/**
 * **唯一写入口**。事务内先 `FOR UPDATE` 再读,`patch` 拿到的是锁内刚读出来的值;
 * 密钥经 `secretBox` 加密;目录缓存 bump 在**同一事务**;写完写审计(不含密钥)、刷新本进程快照。
 *
 * 校验(都是人话异常):
 *  · 开着(改完之后 `enabled=true`)必须必填齐 —— 想清空必填项先关闭连接;
 *  · 开关或原因变了要过 `validateToggle`:关闭必填四档之一,开启时原因必须清空;
 *  · `config` 里出现未登记的键直接拒 —— 那多半是接口层拼错了字段名,静默丢掉会表现成「保存了却没生效」。
 */
export async function updateProviderIntegration(
  provider: string,
  patch: (draft: IntegrationDraft) => void | Promise<void>,
  operator: string | null,
): Promise<ResolvedIntegration> {
  if (!isRegisteredProvider(provider)) throw new Error(`供应商 ${provider} 未在 PROVIDER_FIELDS 登记 —— 接新厂商先登记字段清单`);
  const fields = PROVIDER_FIELDS[provider];
  const fieldByKey = new Map(fields.map((f) => [f.key, f] as const));

  await ensureRow(provider);

  interface Outcome {
    row: IntegrationRow;
    audit: Prisma.InputJsonValue;
  }
  const outcome = await deps.db.$transaction(async (tx): Promise<Outcome> => {
    // 先锁后读 —— 顺序不能换,否则这个函数自己就是个丢更新(照 updateTenantConfig)。
    await tx.$executeRaw`SELECT 1 FROM "ProviderIntegration" WHERE "provider" = ${provider} FOR UPDATE`;
    const row = await tx.providerIntegration.findUnique({ where: { provider } });
    if (!row) throw new Error(`供应商 ${provider} 的配置行不存在(刚刚还在)—— 请重试`);

    const oldConfig = (row.config as ProviderIntegrationConfig | null) ?? {};
    const meta = metaOf(oldConfig);
    const secretUpdatedAt: Record<string, string> = { ...(meta.secretUpdatedAt ?? {}) };

    const draft: IntegrationDraft = {
      enabled: row.enabled,
      disabledReason: row.disabledReason,
      config: Object.fromEntries(
        fields.map((f) => [f.key, oldConfig[f.key]]).filter((kv): kv is [string, string] => typeof kv[1] === 'string'),
      ),
      lastCheck: row.lastCheckAt ? { at: row.lastCheckAt, ok: row.lastCheckOk ?? false, detail: row.lastCheckDetail } : null,
    };
    const before = { enabled: draft.enabled, disabledReason: draft.disabledReason, config: { ...draft.config } };

    await patch(draft);

    const unknown = Object.keys(draft.config).filter((k) => !fieldByKey.has(k));
    if (unknown.length > 0) throw new Error(`供应商 ${provider} 没有这些配置项:${unknown.join(', ')}(可配的是 ${fields.map((f) => f.key).join(' / ')})`);

    const newConfig: Record<string, unknown> = {};
    const changedPlain: Record<string, string> = {};
    const secretsSet: string[] = [];
    const secretsCleared: string[] = [];
    const nowIso = new Date(deps.now()).toISOString();
    for (const f of fields) {
      const raw = draft.config[f.key];
      const v = typeof raw === 'string' ? raw.trim() : '';
      const was = before.config[f.key];
      if (!v) {
        const had = typeof was === 'string' && was !== '';
        if (had && f.secret) secretsCleared.push(f.key);
        if (had && !f.secret) changedPlain[f.key] = '';
        delete secretUpdatedAt[f.key];
        continue;
      }
      if (!f.secret) {
        newConfig[f.key] = v;
        if (v !== was) changedPlain[f.key] = v;
        continue;
      }
      if (isEncrypted(v)) { newConfig[f.key] = v; continue; }  // 没动:原密文写回
      newConfig[f.key] = encryptSecret(v);
      secretUpdatedAt[f.key] = nowIso;
      secretsSet.push(f.key);
    }
    if (Object.keys(secretUpdatedAt).length > 0) newConfig[META_KEY] = { secretUpdatedAt } satisfies ConfigMeta;

    const missing = missingRequired(provider, newConfig);
    if (draft.enabled && missing.length > 0) {
      const labels = missing.map((k) => { const f = fieldByKey.get(k); return f ? f.label : k; });
      throw new Error(`供应商连接开着时不能缺必填项(${labels.join('、')})—— 先关闭连接再改,或把它们补齐`);
    }
    if (draft.enabled !== before.enabled || draft.disabledReason !== before.disabledReason) {
      const err = validateToggle({ enabled: draft.enabled, disabledReason: draft.disabledReason });
      if (err) throw new Error(err);
    }

    const configChanged = Object.keys(changedPlain).length + secretsSet.length + secretsCleared.length > 0;
    const updated = await tx.providerIntegration.update({
      where: { provider },
      data: {
        enabled: draft.enabled,
        disabledReason: draft.enabled ? null : draft.disabledReason,
        config: newConfig as Prisma.InputJsonValue,
        lastCheckAt: draft.lastCheck?.at ?? null,
        lastCheckOk: draft.lastCheck ? draft.lastCheck.ok : null,
        lastCheckDetail: draft.lastCheck?.detail ?? null,
        updatedBy: operator,
        ...(configChanged || draft.enabled !== before.enabled ? { configSource: 'admin' } : {}),
      },
    });
    // 与行写入同一事务(R4):关掉开关后大厅目录必须在下一次请求就看不到。
    await bumpCatalogCacheInTx(tx);

    // 审计内容:非密钥项记新值;密钥项**只记键名**(设了 / 清了),绝不记值(明文与密文都不记)。
    const audit: Prisma.InputJsonValue = {
      provider,
      enabled: { before: before.enabled, after: updated.enabled },
      disabledReason: { before: before.disabledReason, after: updated.disabledReason },
      changed: changedPlain,
      secretsSet,
      secretsCleared,
      lastCheck: draft.lastCheck ? { ok: draft.lastCheck.ok } : null,
    };
    return { row: updated, audit };
  });

  invalidateLocalCatalogCache();
  // 本进程立刻拿到新值(不等 TTL);其它实例最长 5 秒后跟上(见头注释第 4 条)。
  cache.set(provider, resolveRow(outcome.row));

  await deps.audit({
    tenantId: null, actorLabel: operator, action: 'provider_integration.update',
    targetType: 'ProviderIntegration', targetId: provider, metadata: outcome.audit,
  });

  return toResolved(cache.get(provider)!);
}

// ── 视图(给 task-06 的 GET):四态 + 非密钥项明文 + 密钥项「已配置 + 掩码 + 最后更新时间」──

export interface ProviderIntegrationFieldView extends RedactedField {
  /** 密钥项:最后一次被改的时间;非密钥项 null。 */
  updatedAt: string | null;
  hint: string | null;
}

export interface ProviderIntegrationView {
  provider: string;
  state: IntegrationState;
  /** 后台开关的库值(与 `state` 分开给:总闸命中时开关可能是开着的,界面要写明「被服务器总闸强制关闭」)。 */
  enabled: boolean;
  disabledReason: string | null;
  configSource: string | null;
  fields: ProviderIntegrationFieldView[];
  missing: string[];
  /** 读失败的人话原因(库不可达 / 解不开)。界面要显示,否则运营只看到「未配置」而不知道为什么。 */
  readError: string | null;
  lastCheckAt: string | null;
  lastCheckOk: boolean | null;
  lastCheckDetail: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

function toView(snap: Snapshot): ProviderIntegrationView {
  const row = snap.row;
  const config = (row?.config as ProviderIntegrationConfig | null) ?? {};
  const meta = metaOf(config);
  const fields = redactConfig(snap.provider, config).map((f): ProviderIntegrationFieldView => ({
    ...f,
    updatedAt: f.secret ? (meta.secretUpdatedAt?.[f.key] ?? null) : null,
    hint: PROVIDER_FIELDS[snap.provider].find((d) => d.key === f.key)?.hint ?? null,
  }));
  return {
    provider: snap.provider,
    state: stateOf(snap),
    enabled: row?.enabled ?? false,
    disabledReason: row?.disabledReason ?? null,
    configSource: row?.configSource ?? null,
    fields,
    missing: snap.missing,
    readError: snap.readError,
    lastCheckAt: row?.lastCheckAt?.toISOString() ?? null,
    lastCheckOk: row?.lastCheckOk ?? null,
    lastCheckDetail: row?.lastCheckDetail ?? null,
    updatedAt: row?.updatedAt?.toISOString() ?? null,
    updatedBy: row?.updatedBy ?? null,
  };
}

/** 后台视图。**绕过 TTL 直读库**(运营刚保存就要看到),永不含密钥明文或密文。 */
export async function providerIntegrationView(provider: string): Promise<ProviderIntegrationView> {
  if (!isRegisteredProvider(provider)) throw new Error(`供应商 ${provider} 未在 PROVIDER_FIELDS 登记`);
  return toView(await load(provider));
}

/** 全部已登记供应商的视图(后台一家一张卡)。 */
export async function listProviderIntegrationViews(): Promise<ProviderIntegrationView[]> {
  return Promise.all(Object.keys(PROVIDER_FIELDS).map((p) => providerIntegrationView(p)));
}
