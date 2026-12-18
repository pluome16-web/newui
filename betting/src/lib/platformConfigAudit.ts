/**
 * 平台改租户基础配置 → 审计 `metadata`(改前改后)。**纯函数,无 IO**。
 *
 * ── 为什么有这个文件(2026-09-21,战役「风控与审计整改」T32′ · 盘点 #9③)─────────────
 * 平台在「租户管理」里改某个租户的基础配置(`PUT /api/admin/tenants/[id]/config`),
 * 原来审计只记一行 `tenant.config`、metadata 是空的 —— 平台改了租户什么,事后查不到。
 * 租户侧改设置早就带着「改了什么、从多少改到多少」(`configAudit.diffTenantConfig`);平台这一半漏了。
 *
 * ── 不另写第二份 diff ───────────────────────────────────────────────────────────
 * 差异一律经 `configAudit.diffTenantConfig`(与租户侧同一个口径:叶子路径 · 「未设」与 0 分开 ·
 * 排序与截断)。这里只做三件事:① 把租户表的标量列(名称 / 结算币种)与 config 并成一份「视图」再比,
 * 因为平台能改的恰好就是这两样加品牌字段;② 给这几个路径配中文名;③ **脱敏**。
 * 形状与租户侧一致:`{ summary, changes: [{ path, label, from, to, … }] }` ——
 * `from` 是改前、`to` 是改后,**只含本次真的变化的键**;审计页的详情渲染两侧共用一个口径。
 *
 * ── 脱敏(必须)──────────────────────────────────────────────────────────────────
 * 密钥类字段**不许原样进审计**,只记「它被改过」。`configAudit.fmtValue` 已按词形对最后一段脱敏,
 * 但那只看**最后一段**:`custody.rpc.<链名>`(节点 URL 密文,可能内嵌 API key)的最后一段是链名,漏得过去。
 * 所以这里另有一张**登记表**(`SENSITIVE_RULES`,词表来自 `configAudit.SENSITIVE`、在它之上加宽:任意一段命中 ·
 * 再加 `key` / 密文一族 · 整个 `custody` 子树),命中的路径:`from` / `to` 都换成固定文案,
 * 并列进 `redactedPaths`。**先脱敏、再生成 `summary`** —— 摘要文案里也不会有值。
 */

import { SENSITIVE, diffTenantConfig, summarizeChanges, type ConfigChange } from './configAudit';

/** 命中脱敏的路径,`from` / `to` 显示成这个(不带任何原值的信息,连长度都不留)。 */
export const REDACTED_TEXT = '(已修改,内容不记录)';

export interface SensitiveRule {
  /** 这条规则防的是什么(守卫失败时点名用)。 */
  name: string;
  matches: (path: string) => boolean;
}

/**
 * 敏感路径登记表。**任一条命中即脱敏**。加宽比漏掉便宜:误脱敏的代价是运营少看一个值,
 * 漏脱敏的代价是密钥进了审计表 —— 而审计表是「只追加、不可删改」的。
 */
export const SENSITIVE_RULES: readonly SensitiveRule[] = [
  {
    name: '任意一段带 secret / password / token / xpub / apikey 等词(词表来自 configAudit.SENSITIVE,那边只看最后一段,这里看每一段)',
    matches: (path) => path.split('.').some((seg) => SENSITIVE.test(seg)),
  },
  {
    name: '任意一段带 key / cipher / encrypted / seed 字样(密钥的别名:tronApiKey 已被上面那条覆盖,这里防的是 signingKey 一类没进词表的)',
    matches: (path) => path.split('.').some((seg) => /(key|cipher|encrypted|seed)/i.test(seg)),
  },
  {
    // 出款密钥 / xpub / 节点 URL 密文 / 国库地址整个住在 `custody` 下;平台读租户配置时本来就剥掉这一整块
    // (`custody.configWithoutCustody`),审计里同样不许出现它的任何值。
    name: '整个 custody 子树(收款托管:出款密钥 / xpub / 节点 URL / 国库地址)',
    matches: (path) => path === 'custody' || path.startsWith('custody.'),
  },
];

/** 这条配置路径的值要不要脱敏。 */
export function isSensitivePath(path: string): boolean {
  return SENSITIVE_RULES.some((r) => r.matches(path));
}

/**
 * 平台能改的字段的中文名(其余路径沿用 `configAudit` 里登记的名字,再没有就是原始路径)。
 * **只留「租户表的标量列」**(`tenant.*` 不是配置路径,`configAudit` 里没有它们的名字);品牌名 / 主题色这类配置键的名字
 * 只在 `configAudit.PLAIN_LABELS` 有一份(TW1:原先这里另抄了 `brandName` / `primaryColor`,与租户侧那份是同一个词的两份登记)。
 */
export const PLATFORM_FIELD_LABELS: Readonly<Record<string, string>> = {
  'tenant.name': '租户名称',
  'tenant.defaultCurrency': '结算币种',
};

/**
 * 「改前 / 改后」的比对视图:租户表的标量列放在 `tenant.*` 下,config 原样铺在旁边。
 * 平台这条路径能改的是 `name` / `defaultCurrency`(标量列)与 config 里的品牌字段 —— 一并比,才不会漏掉其中一半。
 */
export function platformConfigView(
  tenant: { name: string; defaultCurrency: string },
  config: unknown,
): Record<string, unknown> {
  const cfg = config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : {};
  return { ...cfg, tenant: { name: tenant.name, defaultCurrency: tenant.defaultCurrency } };
}

/** 审计行 `metadata` 的形状(与 `tenant.update` 一致,再多一个脱敏清单)。 */
export interface PlatformConfigAuditMeta {
  summary: string;
  changes: ConfigChange[];
  /** 值被脱敏的路径(只说「改过」,不说改成了什么)。没有就不写这个键。 */
  redactedPaths?: string[];
}

/**
 * 平台改租户基础配置的审计内容。`before` / `after` 是两份**视图**(见 `platformConfigView`),
 * 且必须取自同一把行锁内(否则别人的写入会被算到这次头上 —— 与租户侧 `diffTenantConfig` 同一条要求)。
 */
export function buildPlatformConfigAudit(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): PlatformConfigAuditMeta {
  const redactedPaths: string[] = [];
  const changes = diffTenantConfig(before, after).map((c): ConfigChange => {
    const label = c.label === c.path ? (PLATFORM_FIELD_LABELS[c.path] ?? c.label) : c.label;
    if (!isSensitivePath(c.path)) return { ...c, label };
    redactedPaths.push(c.path);
    return { ...c, label, from: REDACTED_TEXT, to: REDACTED_TEXT };
  });
  return {
    summary: summarizeChanges(changes),
    changes,
    ...(redactedPaths.length > 0 ? { redactedPaths } : {}),
  };
}
