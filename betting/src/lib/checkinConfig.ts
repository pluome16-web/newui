// 每日签到的**租户开关**。纯函数、无 IO、无 `server-only` —— 单测在 `test/checkinSwitch.test.ts`。
//
// ── 为什么不长在 `checkin.ts` 里 ──────────────────────────────────────────
// 那个文件顶上是 `import 'server-only'`,在 `tsx --test` 下 import 它会让**整个测试文件
// 中止**,而汇总只报 fail 数、看不出来(纪律 ②ᶜ)。这个开关**决定发不发钱**,
// 写在那边等于零覆盖且不报错 —— 与 `checkinDays.ts` 当年拆出来是同一个理由。
//
// ── 键住在哪 ──────────────────────────────────────────────────────────────
// `Tenant.config.checkinEnabled`(顶层),与 `config.checkinSchedule` 同一层、
// 同一个后台页(`/admin/checkin`)写 —— 配置入口长在它所属的对象上。
// 写入只能经 `updateTenantConfig`(锁内读改写),见 money-and-ledger 那条。

/**
 * 这个租户开着每日签到吗?**未配 = 开**。
 *
 * `?? true` 这个方向是承重的:存量租户的 config 里没有这个键,而把默认写成"关"
 * 会让**所有**租户在升级那一刻静默停发签到 —— 而"停发"这件事没有任何界面
 * 会主动告诉运营。与 `referralEnabled` / `loginAlert.enabled` 同一口径。
 *
 * 收 `config` 而不是 `Tenant`:签到的读侧一路传的都是 `tenant.config`
 * (`getCheckinStatus` / `claimCheckin` / `checkinSchedule` 全是),
 * 收 Tenant 会逼调用方多拿一次租户。
 */
export function checkinEnabled(tenantConfig: unknown): boolean {
  const cfg = tenantConfig as Record<string, unknown> | null;
  const v = cfg?.checkinEnabled;
  return typeof v === 'boolean' ? v : true;
}

/**
 * 关闭时给玩家看的那句话。**只有一份** —— 服务端拒绝、`/checkin` 兜底页、
 * AI 客服三处说的必须是同一句,各写一遍必漂,而漂的表现是"三个地方三种说法"。
 */
export const CHECKIN_DISABLED_MSG = '本站每日签到暂未开放';
