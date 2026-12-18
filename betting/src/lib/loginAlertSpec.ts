// 异地/新设备登录提醒的**常量与配置形状**。**零 import 的叶子模块** ——
// 它要能进客户端包(后台「登录提醒」表单是客户端组件)。
//
// ── 为什么从 `loginDeviceSpec` 里搬出来(2026-08-31 资金板块盘点)──────────
// 表单原来自己抄了一份默认值,而这正是 #1 那个 🔴 的形状(两份碰巧一致,
// 直到某天改了服务端没改表单)。改成共用一份时,`clientBundleSafety` 守卫当场红了:
// `loginDeviceSpec` 顶上有 `import { createHash } from 'node:crypto'`(算设备指纹用),
// 浏览器打不进 `node:` 内置模块 —— **只有真构建会红,typecheck 与单测全绿**,
// 而 2026-08-05 那次生产停机就是这么来的。
//
// 守卫的报错自己写了修法:把要共用的纯常量搬进零依赖叶子模块。就是这个文件。
// **这里不许出现任何 import。**

/** 已知设备/地点的回看窗口(天)。一年前用过一次的设备不再算「已知」。 */
export const KNOWN_WINDOW_DAYS_DEFAULT = 90;
/** 滚动 24 小时内最多发几条。0 = 不限。 */
export const ALERT_MAX_PER_DAY_DEFAULT = 3;
/** `LoginEvent` 保留期(天)。 */
export const LOGIN_EVENT_RETENTION_DAYS_DEFAULT = 180;

/**
 * 降噪闸的窗口长度。
 *
 * **是滚动 24 小时,不是自然日。** 自然日要先回答「按谁的时区分日」,
 * 而本项目在时区口径上兑现过一次 P0(亏损返现的周期键锚在「此刻」而不是日历边界,
 * 窗口每天前移、幂等锚全部失配,周返现被按天重发最多 7 次)。
 * 这里根本不需要日界语义:「最近 24 小时内发过几条」是纯计数。**能不引入日界就不引入。**
 */
export const ALERT_WINDOW_MS = 24 * 3_600_000;

// ── 租户配置 ───────────────────────────────────────────────────────────────

export interface LoginAlertConfig {
  /** 默认**开**。保护性通知默认关 = 假配置面(字段在、开关在、谁也没打开过) */
  enabled: boolean;
  /** 滚动 24 小时内最多发几条。0 = 不限 */
  maxPerDay: number;
  /** 已知设备/地点的回看窗口(天) */
  knownWindowDays: number;
  /** `LoginEvent` 保留期(天) */
  retentionDays: number;
}

export const LOGIN_ALERT_DEFAULTS: LoginAlertConfig = {
  enabled: true,
  maxPerDay: ALERT_MAX_PER_DAY_DEFAULT,
  knownWindowDays: KNOWN_WINDOW_DAYS_DEFAULT,
  retentionDays: LOGIN_EVENT_RETENTION_DAYS_DEFAULT,
};
