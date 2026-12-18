// 手机「演示」面板的**租户开关**与两个演示账号槽位(PRD `2026-09-23-mobile-demo-panel` §3)。
// 纯函数、无 IO、无 `server-only`:这几个判定决定「谁能免密登录、谁不能提现」,
// 长在 server-only 文件里等于零单测且不报错(理由同 `minigameConfig.ts`)。
//
// ── 键住在哪 ──────────────────────────────────────────────────────────────
// `Tenant.config.demoMode = { enabled, slot1UserId }`(修订一起只有一个演示账号;存量的 `slot2UserId` 不再读),写入只走
// `PUT /api/admin/demo-mode` → `updateTenantConfig`(锁内读改写),登记在 `configAudit.GATES`。
//
// ── 默认方向 ──────────────────────────────────────────────────────────────
// **未配 = 关**,只认 `enabled === true`:开着的站点上任何访客都能一键进这两个号,
// 存量租户升级那一刻绝不许自动开张。**开关关掉,演示账号就回到普通玩家** ——
// `isDemoAccount` 同样只在开关开着时为真,所以提现 / 改设置的限制随之解除(PRD §3.3)。

/**
 * 面板上「演示 1 / 演示 2」两颗按钮。**修订一(PRD §11,2026-09-23 晚)起两颗登的是同一个演示账号**,
 * 区别只在首页版式:1 = 余额卡版(平常那版)· 2 = 开奖版(余额窄条 + 六合彩开奖卡,原型「登录 2 · 开奖」)。
 */
export type DemoSlot = 1 | 2;

export interface DemoModeCfg {
  enabled: boolean;
  /** 唯一的演示账号。键名沿用 `slot1UserId`(存量配置不用迁);`slot2UserId` 自修订一起不再读。 */
  slot1UserId: string | null;
}

const idOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** 原样读出配置(含关着时的账号 —— 后台页要回显)。 */
export function demoModeCfg(tenantConfig: unknown): DemoModeCfg {
  const raw = (tenantConfig as Record<string, unknown> | null | undefined)?.demoMode;
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return { enabled: o.enabled === true, slot1UserId: idOrNull(o.slot1UserId) };
}

/** 这个站点开着演示模式吗?**未配 = 关**。 */
export function demoModeEnabled(tenantConfig: unknown): boolean {
  return demoModeCfg(tenantConfig).enabled;
}

/** 开着时的演示账号 userId;关着 / 没配 → null。 */
export function demoAccountId(tenantConfig: unknown): string | null {
  const c = demoModeCfg(tenantConfig);
  return c.enabled ? c.slot1UserId : null;
}

/** 某颗按钮要登录的账号 —— 两颗都是同一个(修订一)。演示登录接口从这里取。 */
export function demoSlotUserId(tenantConfig: unknown, _slot: DemoSlot): string | null {
  return demoAccountId(tenantConfig);
}

/** 开着且配了账号时面板出两颗按钮;否则一颗都不出(浮钮也不出)。 */
export function demoSlotsAvailable(tenantConfig: unknown): DemoSlot[] {
  return demoAccountId(tenantConfig) ? [1, 2] : [];
}

/** 这个用户此刻是不是演示账号。**只在开关开着时为真**(关掉即回到普通玩家)。 */
export function isDemoAccount(tenantConfig: unknown, userId: string): boolean {
  const id = demoAccountId(tenantConfig);
  return !!id && id === userId;
}

/** 首页版式标记住在这个 Cookie 里(非敏感显示偏好,不设 httpOnly —— 「未登录」要在前端清掉它)。 */
export const DEMO_HOME_COOKIE = 'nfgg_demo_home';
export const DEMO_HOME_LOTTO = 'lotto';

export type DemoHomeVariant = 'default' | 'lotto';

/**
 * 首页用哪种版式。**三件事同时成立才是开奖版**:开着演示模式 · 当前登录的是演示账号 · Cookie 是 `lotto`。
 * 普通玩家手动塞这个 Cookie 也不生效 —— 正常玩家的手机首页不变(守住 2026-09-20「手机首页删除六合彩开奖卡」)。
 */
export function demoHomeVariant(a: { tenantConfig: unknown; userId: string | null | undefined; cookie: string | null | undefined }): DemoHomeVariant {
  if (!a.userId || !isDemoAccount(a.tenantConfig, a.userId)) return 'default';
  return a.cookie === DEMO_HOME_LOTTO ? 'lotto' : 'default';
}

/** 面板上该高亮哪颗:不是演示账号 → null;是 → 按版式 1 / 2。 */
export function demoActiveSlot(a: { tenantConfig: unknown; userId: string | null | undefined; cookie: string | null | undefined }): DemoSlot | null {
  if (!a.userId || !isDemoAccount(a.tenantConfig, a.userId)) return null;
  return demoHomeVariant(a) === 'lotto' ? 2 : 1;
}

/** 演示账号被拒时给玩家的话(不指方位,FP-04)。 */
export const DEMO_ACCOUNT_SETTINGS_MESSAGE = '演示账号不能修改账户设置';
export const DEMO_ACCOUNT_WITHDRAW_MESSAGE = '演示账号不能提现';
export const DEMO_ACCOUNT_DEPOSIT_MESSAGE = '演示账号不能充值';
