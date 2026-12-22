// 新版玩家前端(`/v2`)的**租户开关**与路径判据。纯函数、无 IO、无 `server-only`
// (理由同 `minigameConfig.ts`:长在 server-only 文件里等于零单测且不报错)。
//
// ── 键住在哪 ──────────────────────────────────────────────────────────────
// `Tenant.config.playerUiV2`(布尔),写入走租户配置接口 `PUT /api/admin/tenant` → `updateTenantConfig`,
// 后台入口是「系统配置 → 站点基础」里的开关(PRD `2026-12-19-new-ui-v2-integration` §3.4 · §11 D)。
//
// ── 默认方向 ──────────────────────────────────────────────────────────────
// 未配 = 关,只认 `=== true`(PRD §-1 第 5 问:fail-closed)。字符串 `"true"`、`1`、`null`、
// 缺键、整个 config 不是对象,一律关 —— 存量租户升级那一刻 `/v2` 不许自动对外开张。
// 本函数对任何输入都返回布尔、不抛;「读取异常按关处理并写服务端日志」的日志落在调用方
// (`src/app/v2/gate.ts`),因为这里不许有 IO。
//
// ── 消费方 ────────────────────────────────────────────────────────────────
// `playerUiV2Enabled` 有两处调用:
//   · 开关闸 `src/app/v2/gate.ts` 的 `requirePlayerUiV2`:关着 → `notFound()`,`/v2` 下任何地址都是 404。
//     `src/app/v2/` 下每个 layout.tsx 与 page.tsx 第一句都调它(为什么不只放布局一处,见 gate.ts 文件头);
//   · 后台「系统配置 → 站点基础」`src/app/admin/settings/SettingsForm.tsx`:显示开关当前是开是关。
// 勘误(X22):这里原写「唯一读取方是 `/v2` 的路由布局 `src/app/v2/layout.tsx`」,闸抽进 gate.ts、后台页接上之后不再成立。

/** 这个租户开着新版玩家前端吗?未配 = 关,只认 `=== true`。 */
export function playerUiV2Enabled(config: unknown): boolean {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) return false;
  return (config as Record<string, unknown>).playerUiV2 === true;
}

/** `/v2` 的地址前缀。 */
export const PLAYER_UI_V2_PREFIX = '/v2';

/**
 * 这个地址属于新版玩家前端吗?判据是「等于 `/v2` 或以 `/v2/` 开头」——
 * 不能写成 `startsWith('/v2')`,那会把将来的 `/v2x`、`/v2025` 这类旧站地址也当成 `/v2`,
 * 让它们丢掉旧玩家外壳(根布局 `isBare` 读它)。
 */
export function isPlayerUiV2Path(pathname: string): boolean {
  return pathname === PLAYER_UI_V2_PREFIX || pathname.startsWith(`${PLAYER_UI_V2_PREFIX}/`);
}
