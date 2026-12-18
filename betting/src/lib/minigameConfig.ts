// 营销小游戏的**租户开关**与名录。纯函数、无 IO、无 `server-only`(理由同 `checkinConfig.ts`:
// 这个开关决定收不收钱,长在 server-only 文件里等于零单测且不报错)。
//
// ── 键住在哪 ──────────────────────────────────────────────────────────────
// `Tenant.config.minigames.{luckywheel,chohan}`(布尔),写入走租户配置接口 `PUT /api/admin/tenant`
// → `updateTenantConfig`(锁内读改写),两条路径登记在 `configAudit.GATES`(资金闸)。
//
// ── 默认方向 ──────────────────────────────────────────────────────────────
// **未配 = 关**(与 `vip.enabled` 同口径,不是签到那种「未配 = 开」):小游戏是新上的真金玩法,
// 存量租户升级那一刻不许自动开张(PRD `2026-09-19-minigames-wheel-chohan` §3.3)。

import { LUCKYWHEEL_CODE } from '@/games/minigames/luckywheel';
import { CHOHAN_CODE } from '@/games/minigames/chohan';

export type MinigameCode = typeof LUCKYWHEEL_CODE | typeof CHOHAN_CODE;

export interface MinigameMeta {
  code: MinigameCode;
  name: string;
  /** 列表卡片上的一句玩法。 */
  blurb: string;
}

/** 名录顺序即列表页、后台开关卡的展示顺序。 */
export const MINIGAMES: readonly MinigameMeta[] = [
  { code: LUCKYWHEEL_CODE, name: '幸运转盘', blurb: '三档转盘,可单抽或连抽,每一抽都有奖' },
  { code: CHOHAN_CODE, name: '猜单双', blurb: '两颗骰子,押单或押双,中了 1.95 倍' },
];

export function isMinigameCode(code: string): code is MinigameCode {
  return MINIGAMES.some((m) => m.code === code);
}

export function minigameMeta(code: string): MinigameMeta | undefined {
  return MINIGAMES.find((m) => m.code === code);
}

function minigamesCfg(tenantConfig: unknown): Record<string, unknown> {
  const cfg = tenantConfig as Record<string, unknown> | null;
  const v = cfg?.minigames;
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

/** 这个租户开着这款小游戏吗?**未配 = 关**,只认 `=== true`。 */
export function minigameEnabled(tenantConfig: unknown, code: string): boolean {
  if (!isMinigameCode(code)) return false;
  return minigamesCfg(tenantConfig)[code] === true;
}

/** 开着的那几款(按名录顺序)。优惠中心的两个游戏标签各自按 `minigameEnabled` 显隐。 */
export function enabledMinigames(tenantConfig: unknown): MinigameMeta[] {
  return MINIGAMES.filter((m) => minigameEnabled(tenantConfig, m.code));
}

/** 关着时给玩家看的那句话 —— 下注拒绝与游戏页兜底共用这一份。 */
export const MINIGAME_DISABLED_MSG = '该小游戏暂未开放';
