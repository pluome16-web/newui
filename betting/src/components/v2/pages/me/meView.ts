// /v2 个人中心(P4)的展示口径 —— 纯函数、无 IO、无 server-only(服务端页面调,单测直接跑)。

/** 一个时刻在给定时区偏移下的日期键 `YYYY-MM-DD`(纯算术,不碰本地时区 API;同 `statsDateKey` / `rebateDateKey` 的算法)。 */
function dayKey(at: Date, offsetMin: number): string {
  return new Date(at.getTime() + offsetMin * 60_000).toISOString().slice(0, 10);
}

/**
 * 「加入第 N 天」(PO D-673 ⑤):按**租户时区**(`tenantTzOffsetMin(tenant)`)切日,注册当天算第 1 天。
 * 取的是两个日期键之间差几个自然日 + 1,不是「过了几个 24 小时」—— 晚上 23 点注册的人,第二天早上就是第 2 天。
 */
export function v2JoinDay(createdAt: Date, now: Date, offsetMin: number): number {
  const a = Date.parse(`${dayKey(createdAt, offsetMin)}T00:00:00Z`);
  const b = Date.parse(`${dayKey(now, offsetMin)}T00:00:00Z`);
  return Math.max(1, Math.round((b - a) / 86_400_000) + 1);
}

/** 设计稿那句「加入W国际的第88天」,站名换成租户自己的站名(`tenantBrandName`,旧站根布局同一取法)。 */
export function v2JoinNote(brandName: string, day: number): string {
  return `加入${brandName}的第${day}天`;
}

/** VIP 卡要的几样(服务端从 `vipCenterView` 取,VIP 中心同一口径)。VIP 没开 → 整块不画(null)。 */
export type V2MeVip = {
  current: string;
  /** 下一级的名字;已是最高级 = null。 */
  next: string | null;
  /** 进度条百分比 0–100(旧 VIP 中心 `VipCenter.tsx` 同一算法,单测对拍)。 */
  percent: number;
  /** 「距离 VIP3 仅差 300 经验值」拆三段(设计稿三个 span);最高级时只有 `text`。 */
  line: { before: string; value: string; after: string } | { text: string };
};

/**
 * VIP 卡的数。入参都来自 `vipCenterView`(等级、经验、各档门槛、到下一级还差多少);这里**不另算口径**,
 * 只把旧 VIP 中心页面里那几行展示算法搬过来:进度 = (经验 − 本级门槛) / (下一级门槛 − 本级门槛),夹在 0–100;
 * 经验值显示走 `xpDisplay`(调用方传进来,保证与 VIP 中心同一个函数)。
 */
export function v2MeVip(a: {
  level: number;
  xpCents: bigint;
  currentThresholdCents: bigint;
  nextTier: { level: number; xpThresholdCents: bigint } | null;
  toNextXpCents: bigint | null;
  xpDisplay: (cents: bigint) => string;
}): V2MeVip {
  const cur = Number(a.xpCents);
  const base = Number(a.currentThresholdCents);
  const nextThr = a.nextTier ? Number(a.nextTier.xpThresholdCents) : null;
  const span = nextThr !== null ? Math.max(1, nextThr - base) : 1;
  const percent = nextThr !== null ? Math.min(100, Math.max(0, ((cur - base) / span) * 100)) : 100;
  const next = a.nextTier ? `VIP${a.nextTier.level}` : null;
  return {
    current: `VIP${a.level}`,
    next,
    percent,
    line: a.nextTier && a.toNextXpCents !== null
      ? { before: `距离 ${next} 仅差`, value: ` ${a.xpDisplay(a.toNextXpCents)} `, after: '经验值' }
      : { text: '已达最高等级' },
  };
}

/** 余额遮挡时显示的点(设计稿 `balanceHidden ? '••••••'`)。 */
export const V2_BALANCE_MASK = '••••••';

/** 数据概览三个周期(设计稿按钮文字原样)。 */
export const V2_ME_PERIODS = ['今日', '近3天', '近7天'] as const;
