import 'server-only';
import { DomainError } from './domainError';
import { headers } from 'next/headers';
import { prisma } from './prisma';
import { Prisma, type Tenant } from '@prisma/client';
// 时区兜底的**唯一定义**在纯层(客户端 Provider 也要用它);这里只转出去,不再抄一个数。
export { DEFAULT_TZ_OFFSET_MIN } from './reportWindow';
import { DEFAULT_TZ_OFFSET_MIN } from './reportWindow';
import { SWITCH_OFF_LOG_KEY, switchStatesOf, nextSwitchOffLog } from './switchOffSpec';
import { cachedTenantByHost, cachedTenantBySlug, cachedTenantById, bumpTenantCache } from './tenantCache';

// Resolve the active tenant for the current request.
//   1. Match the request host against TenantDomain.
//   2. Fall back to DEFAULT_TENANT_SLUG (useful on localhost / single-brand).
//
// ⚠️ **不要用 React `cache()` 包这个函数。** 一次页面渲染里 layout、标题、顶栏、页面
// 各自都会调它(4 次同样的查询)—— 但 `cache` 只存在于 React 的 server 条件导出里,
// 本仓库的测试跑在 tsx/CJS 下取到 undefined。2026-08-08 实测:包上之后 typecheck 全绿,
// 而**19 个测试文件在 import 阶段整个中止**,汇总行只掉了 131 条断言。
// 去重现在由 `tenantCache`(进程内 Map + SystemState 版本号,§3.3)承担 ——
// 它在 RSC 与 tsx/CJS 下都活着,这正是不用 React cache 的原因。
//
// ⚠️ **缓存行不许喂给停用闸**:配置类字段 10 秒生效窗口可接受,停用闸不是 ——
// 判停用一律走下方 *Fresh 系列(直读 status),守卫钉着调用面。
export async function resolveTenant(): Promise<Tenant | null> {
  const hostHeader = headers().get('host') ?? '';
  const host = hostHeader.split(':')[0].toLowerCase();

  if (host) {
    // 停用(SUSPENDED)租户**放行**(批五,2026-08-25,方案 B):停用的语义是
    // 「只关下注/充值,保留提现」—— 玩家必须进得来才取得走钱。此前这里直接返回
    // null,效果是"玩家的钱被无限期扣在一个打不开的网站里",那不是谁的设计,
    // 是没人定义过。资金闸不在这儿,在各资金入口(assertTenantOperationalFresh)。
    const tenant = await cachedTenantByHost(host);
    if (tenant) return tenant;
  }

  const fallbackSlug = process.env.DEFAULT_TENANT_SLUG || 'demo';
  // 回退租户同样放行 SUSPENDED —— 两条解析路径必须同一个口径,否则
  // 绑了域名的停用租户能提现、走回退域名的不能,同一状态两种行为。
  return cachedTenantBySlug(fallbackSlug);
}

// ── 租户停用语义(批五,2026-08-25,用户拍板方案 B)──────────────────────────
//
// 停用 = 只关「进钱和玩钱」的门,保留「出钱」的门:
//   关:下注(自研/三方三家/六合彩)· 新充值(地址/订单)· 注册
//   留:登录 · 看余额 · 申请提现 · 后台审批 · **在途充值照常入账**
//     (链上已经打出来的钱拒收 = 玩家的钱消失,所以确认/入账路径不设闸)
//
// 每个资金入口自己调这道闸 —— 不做在 resolveTenant 里,因为那会把提现一起关死。

export class TenantSuspendedError extends DomainError {
  constructor() {
    super('本站已停止运营,余额可正常提现');
    this.name = 'TenantSuspendedError';
  }
}

export function tenantSuspended(tenant: Pick<Tenant, 'status'> | null | undefined): boolean {
  return tenant?.status === 'SUSPENDED';
}

/** 收钱/玩钱入口的闸。三方钱包不用它(要按各家契约回错误码),用谓词。 */
export function assertTenantOperational(tenant: Pick<Tenant, 'status'> | null | undefined): void {
  if (tenantSuspended(tenant)) throw new TenantSuspendedError();
}

// ── 停用闸的**实时**入口(§3.3 v2 裁定)────────────────────────────────────────
// 租户行进缓存后,行上的 status 可能滞后最多 10s —— 对停用闸这不可接受(停用后还能
// 下注 10 秒)。所以判停用一律走这两个函数:**每次直读 status 一列**(PK 查询,极轻),
// 绝不用调用方手里那份(可能来自缓存的)行。守卫钉住:资金入口不许再用行版判停用。
export async function tenantSuspendedFresh(tenantId: string): Promise<boolean> {
  const row = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { status: true } });
  // 查无此租户按"已停用"处理(fail-closed):一个不存在的租户不该能收钱。
  return !row || row.status === 'SUSPENDED';
}

export async function assertTenantOperationalFresh(tenantId: string): Promise<void> {
  if (await tenantSuspendedFresh(tenantId)) throw new TenantSuspendedError();
}

// Load a tenant by id — the authoritative source for an AUTHENTICATED user's
// tenant (use user.tenantId, never the request Host, once logged in).
export async function tenantById(id: string): Promise<Tenant | null> {
  return cachedTenantById(id);
}

export async function requireTenant(): Promise<Tenant> {
  const tenant = await resolveTenant();
  if (!tenant) throw new Error('未找到匹配的租户 (tenant)');
  return tenant;
}

// Tenant timezone offset in minutes (config.timezone, default +480 = UTC+8). Used
// for calendar-day boundaries (VIP 返水日结/周月礼金/生日). General tenant key.
export function tenantTzOffsetMin(tenant: Tenant): number {
  return tzOffsetFromConfig(tenant.config);
}

/**
 * 同上,但只要 `config` —— 有些调用点手里只有 config、没有整个 Tenant 行
 * (签到就是:接口层已经把 `tenant.config` 传进来了,再查一次库是白查)。
 *
 * **`tenantTzOffsetMin` 转发到这里,不是各写一遍** —— 两处默认值一旦分叉,
 * 同一个租户在两条路径上会归到不同的日,而这不会报错(ADR-42)。
 */
export function tzOffsetFromConfig(config: unknown): number {
  return rawTzOffsetMin(config) ?? DEFAULT_TZ_OFFSET_MIN;
}

/**
 * 租户**真的配过**的时区,没配返回 null(不兜底)。
 *
 * 结算一律用上面那个带兜底的版本 —— 结算不能有「不知道」这个状态。
 * 这个原始值只给**展示**:平台租户档案要能区分「运营选了 UTC+8」和
 * 「开户时没人选,现在按平台默认在跑」。兜底之后两者长得一模一样,
 * 而后者是 ADR-42 批五之前建的存量租户,恰恰是最该被看见的那一批。
 */
export function rawTzOffsetMin(config: unknown): number | null {
  const cfg = config as Record<string, unknown> | null;
  const v = cfg && typeof cfg.timezone === 'number' ? cfg.timezone : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : null;
}

// 「大奖」倍率阈值:实时投注流大奖 Tab / 服务端筛选(/api/feed?big=1)用。
// 租户可在 系统配置→基础设置 调整;默认 ×50(与改版前前端写死的常量一致)。
export function tenantBigWinMultiplier(tenant: Tenant): number {
  const cfg = tenant.config as Record<string, unknown> | null;
  const v = cfg && typeof cfg.bigWinMultiplier === 'number' ? cfg.bigWinMultiplier : undefined;
  return typeof v === 'number' && Number.isFinite(v) && v >= 2 ? Math.floor(v) : 50;
}

// The brand name shown to players (top-left logo, hero, etc.): the tenant's
// configured brandName, falling back to its name.
export function tenantBrandName(tenant: Tenant | null): string {
  const cfg = tenant?.config as Record<string, unknown> | null;
  return (cfg?.brandName?.toString() || tenant?.name || '博彩平台').trim();
}

// 【已退役 2026-09-19】`tenantScheme()`(租户后台「玩家端配色」→ `<html data-scheme>`)。
// 玩家端配色只认前台换肤面板,见 `skinSpec.ts` 与 PRD 2026-09-19-player-skin-switcher §3.2。

// 【已退役 2026-08-10】`tenantSupportContact` / `supportContactHref` 随「客服联系方式」
// 这个配置项一起删除。玩家端的客服入口改为全局的 AI 客服悬浮球(见 supportIntegration.ts),
// 四处「请联系客服」的文案改指站内的在线客服。不要再加回来 ——
// 两个客服入口并存的结果是玩家不知道该点哪个,而运营要维护两处。
// 【勘误 2026-09-05,FP-04】原文写的是「改指右下角按钮」,那是**一条会把人带回缺陷里的指示**:
// 悬浮球只在 ≥1024px 存在,移动端右下角是底部 Tab 的「我的」。玩家文案一律**不指方位**。

// 顶栏的两个 logo 槽,**按屏宽分工**:wide = 长方形,Web(桌面)顶栏用(建议 240×64);
// mark = 正方形,移动端顶栏用(建议 64×64)。消费方只有 `TopBar`(`hidden lg:inline-flex`
// 对 wide,`lg:hidden` 对 mark)。勘误(2026-08-31):原文写「桌面侧栏 · 展开态 / 收起态」——
// 那个侧栏 2026-07-25 已删,两个槽从那时起就是两端各一个,不是同一处的两种形态。
// 图片复用 GameImage 通用存储,config 里只存 id。
// 任一槽未配置 → 玩家端回退到品牌名文字(Web)/ 品牌名首字母方块(移动)。
export function tenantLogoUrls(tenant: Tenant | null): { wide: string | null; mark: string | null } {
  const cfg = tenant?.config as Record<string, unknown> | null;
  const url = (v: unknown) => (typeof v === 'string' && v ? `/api/games/image/${v}` : null);
  return { wide: url(cfg?.logoWideId), mark: url(cfg?.logoMarkId) };
}

/**
 * **租户 config 的唯一安全写入口**(审查 #224)。
 *
 * `Tenant.config` 是一个整包 jsonb,而它有多个互不知情的写者:租户设置页、平台代管配置页、
 * 托管配置、以及 `promoCutover` 的切换/回退开关。它们此前一律是**事务外读 → spread → 整包写**,
 * 于是任意两个写者交错就会丢更新。最坏的一种:
 *   (下面这个实例用的是已退役的 promoRulesV2 开关,留作丢更新问题的示意)
 *   T1 运营打开「租户设置」保存(已读到 config,其中没有 promoRulesV2)
 *   T2 cutover 提交(冻结活动 + 搬运预算 + 写入 promoRulesV2=true)
 *   T3 设置保存落地,写回**不含 promoRulesV2 的旧包** → 开关静默消失
 * 结果:预算已搬进 RewardBudget、活动已 frozenAt,而旧路径恢复发放并读**已被搬走**的
 * `Campaign.grantedCents` —— 两套计数分家,且连 rollback 的反向搬运都没发生过。零信号。
 * 反向也成立:一个 stale 的设置保存把 `promoRulesV2:true` 写回去 = 无声重返 L3。
 *
 * 修法是让所有写者**在同一把行锁下读改写**。`FOR UPDATE` 必须在**读之前**取 ——
 * rollback 原本已有 `Tenant FOR UPDATE`,但那只能让写-写排队,挡不住"别人在事务外先读了"。
 */
export async function updateTenantConfig(
  tenantId: string,
  mutate: (cfg: Record<string, unknown>) => void | Promise<void>,
): Promise<Tenant> {
  const updated = await prisma.$transaction((tx) => updateTenantConfigInTx(tx, tenantId, mutate));
  // 缓存失效(§3.3):提交后 bump,全实例 ≤2s 重载(丢了也有 10s TTL 兜底)。
  await bumpTenantCache().catch(() => {});
  return updated;
}

/**
 * 同一个安全写入口的**事务内形态** —— 调用方已经开着事务,要让配置改动与别的写入同成同败时用
 * (删分类 / 删二级:分类、场馆行、配置键在一个事务里,PRD `2026-09-14-category-delete-venue-cleanup` §3.3)。
 *
 * 锁与读的顺序与 `updateTenantConfig` 完全相同(那个函数就是调它)。
 * ⚠️ **这里不 bump 缓存**:事务还没提交,bump 了别的实例会立刻重载到旧值,之后要等 TTL 才对。
 * 提交之后由调用方调 `tenantCache.bumpTenantCache()`。
 */
export async function updateTenantConfigInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  mutate: (cfg: Record<string, unknown>) => void | Promise<void>,
): Promise<Tenant> {
  // 先锁后读 —— 顺序不能换,否则这个函数自己就是个丢更新。
  await lockTenantConfigInTx(tx, tenantId);
  const row = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { config: true } });
  const cfg = { ...((row.config as Record<string, unknown> | null) ?? {}) };
  // 推广返佣 / 返水开关的关闭记录(PRD `2026-09-17-switch-off-no-backfill` §3.1)。
  // **改前状态与旧记录必须在调用方修改之前取**:调用方会原地改嵌套对象(`cfg.loyalty.referralEnabled = …`),
  // 事后再读就分不出改前改后。记录只由这里写 —— 调用方塞进来的值一律作废,
  // 否则一次整包保存就能把历史冲掉,关闭期间的投注在下一轮结算里被补发。
  const beforeStates = switchStatesOf(cfg);
  const beforeLog = cfg[SWITCH_OFF_LOG_KEY] === undefined ? undefined : structuredClone(cfg[SWITCH_OFF_LOG_KEY]);
  await mutate(cfg);
  const nextLog = nextSwitchOffLog(beforeLog, beforeStates, switchStatesOf(cfg), new Date());
  if (nextLog) cfg[SWITCH_OFF_LOG_KEY] = nextLog;
  else if (beforeLog === undefined) delete cfg[SWITCH_OFF_LOG_KEY];
  else cfg[SWITCH_OFF_LOG_KEY] = beforeLog;
  return tx.tenant.update({ where: { id: tenantId }, data: { config: cfg as Prisma.InputJsonValue } });
}

/**
 * 拿「租户配置」这把行锁(所有配置写者共用的那一把)。**锁行语句全仓只此一份**。
 *
 * 单独导出给要「先锁、再算、再写」的事务型写者:删分类 / 删二级要在锁住受影响租户之后
 * 重算计划再比指纹(PRD `2026-09-14-category-delete-venue-cleanup` §3.4)。
 * 多个租户时**按 id 升序**逐个拿,防止与另一个同样跨租户的事务交错成死锁。
 */
export async function lockTenantConfigInTx(tx: Prisma.TransactionClient, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE`;
}


// 【已退役 2026-08-14】`tenantHasRealDeposit` 随「时区首充后冻结」一起删除:
// 时区改成建租户时定死、此后谁都不能改,于是「有没有真实充值」不再决定任何事。
// 别为了别的用途把它加回来叫同一个名字 —— 它当年只服务于那一道闸。
