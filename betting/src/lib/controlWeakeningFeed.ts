import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { weakenedPathLabel } from './controlRelaxSpec';

// 审批页告警条的**读侧**(战役「风控与审计整改」T13b,PRD §3.3「审批页告警条」)。
//
// ── 它替掉的是什么 ────────────────────────────────────────────────────────────
// 原来告警条只读**最近一条** `approval.config` 审计的 `weakened` —— 下一次正常保存就把它盖掉。
// 于是「上周三谁把自动放行额度调高了」在页面上看不见,而那正是这条告警条存在的理由
// (闸在防的那个人手里就有关闸的开关,自举无解,只能让绕过变成一件被记录且**显眼**的事)。
//
// 现在读**近 7 天所有放松过管控的配置保存**,三种动作名都算:
//  · `approval.config`        —— 审批设置本身(关总开关 / 调低人数);
//  · `tenant.limits.update`   —— 动了资金闸的租户配置保存;
//  · `tenant.update`          —— 没动资金闸但仍判出放松的那一档(例如只改了审批配置路径的审批执行)。
// 判据不是动作名而是 **metadata 里的 `weakened: true`**(动作名只用来把查询收窄);
// 经审批生效的那些由执行器写,形状相同,所以这里一并读得到。

/** 告警条里的一条。`at` 直接给前端按租户时区渲染。 */
export interface WeakeningEntry {
  by: string | null;
  at: Date;
  action: string;
  /** 放松了哪几项(中文名,口径与审计同一份)。 */
  labels: string[];
  /** 是不是经审批批出来的(直接生效的那些没有这个标)。 */
  viaApproval: boolean;
  /** 是不是走了「再也凑不齐」的单人出口(这一档要额外显眼:它绕过了审批)。 */
  soloExit: boolean;
}

/** 告警条看多久以内的。7 天 —— PRD §3.3 原文。 */
export const WEAKENING_WINDOW_DAYS = 7;

/** 一次最多列几条(告警条是提示不是列表;要查全的去审计页按动作筛)。 */
const MAX_ENTRIES = 20;

/**
 * 扫描面。**判据仍然是 `metadata.weakened === true`**,动作名只用来把查询收窄 ——
 * 但收窄是有代价的:**新来源的动作名漏登记 = 那一类放松在告警条上整类不可见**,而页面看起来一切正常。
 * T13c 加的四个(六合彩模板 / 本期赔率 / 托管四个动作各自的动作名)就在这里,
 * `test/controlRelax.test.ts` 逐条钉着它们在表里。
 */
const WEAKENED_ACTIONS = [
  'approval.config', 'tenant.limits.update', 'tenant.update',
  // 六合彩赔率与限额(T13c):模板 / 本期各一个动作名(`publish` 带赔率时写的也是 `lottery.publish`)。
  'lottery.saveConfig', 'lottery.setDrawOdds', 'lottery.publish',
  // 托管四个动作(T13c):国库地址 / 出款密钥 / 最小充值 / 出款模式。
  'custody.setTreasury', 'custody.setPayoutSecret', 'custody.setMinDeposit', 'custody.setPayoutMode',
];

/** 近 7 天里放松过管控的配置保存。**租户作用域来自调用方的会话**,不接受传参污染。 */
export async function recentWeakenings(tenantId: string, now = new Date()): Promise<WeakeningEntry[]> {
  const since = new Date(now.getTime() - WEAKENING_WINDOW_DAYS * 24 * 3_600_000);
  const rows = await prisma.auditLog.findMany({
    where: {
      tenantId,
      createdAt: { gte: since },
      action: { in: WEAKENED_ACTIONS },
      // 判据是这一条,不是动作名 —— 动作名只用来把扫描面收窄。
      metadata: { path: ['weakened'], equals: true } as Prisma.JsonFilter,
    },
    orderBy: { createdAt: 'desc' },
    take: MAX_ENTRIES,
    select: { actorLabel: true, createdAt: true, action: true, metadata: true },
  });
  return rows.map((r) => {
    const meta = (r.metadata ?? {}) as Record<string, unknown>;
    const paths = Array.isArray(meta.weakenedPaths) ? (meta.weakenedPaths as unknown[]).map(String) : [];
    // **写入时记下来的人话名优先**:六合彩本期那一档的名字里有期号,而路径里只有 drawId ——
    // 只靠 `weakenedPathLabel` 的话,告警条会显示一串没人认得的 id 尾巴。没记的(存量行)照旧翻路径。
    const recorded = Array.isArray(meta.weakenedLabels) ? (meta.weakenedLabels as unknown[]).map(String) : [];
    return {
      by: r.actorLabel,
      at: r.createdAt,
      action: r.action,
      labels: recorded.length === paths.length && recorded.length > 0 ? recorded : paths.map(weakenedPathLabel),
      viaApproval: meta.via === 'approval',
      soloExit: false,
    };
  });
}

/** 单人锁死出口那几条(动作名是它自己的,与上面那三种分开 —— 它绕过了审批,要单独说)。 */
export async function recentSoloExits(tenantId: string, now = new Date()): Promise<WeakeningEntry[]> {
  const since = new Date(now.getTime() - WEAKENING_WINDOW_DAYS * 24 * 3_600_000);
  const rows = await prisma.auditLog.findMany({
    where: { tenantId, createdAt: { gte: since }, action: 'approval.solo_relax_exit' },
    orderBy: { createdAt: 'desc' },
    take: MAX_ENTRIES,
    select: { actorLabel: true, createdAt: true, action: true, metadata: true },
  });
  return rows.map((r) => {
    const meta = (r.metadata ?? {}) as Record<string, unknown>;
    const paths = Array.isArray(meta.paths) ? (meta.paths as unknown[]).map(String) : [];
    return {
      by: r.actorLabel, at: r.createdAt, action: r.action,
      labels: paths.map(weakenedPathLabel), viaApproval: false, soloExit: true,
    };
  });
}
