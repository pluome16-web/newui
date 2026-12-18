// 定时任务 → 业务域。**纯层:无 IO、无 `server-only`,所以有行为断言。**
//
// ── 为什么要有这一份(2026-09-12,PO 定)────────────────────────────────────
// 服务状况页上那张「定时任务调度循环」卡片,说明原来是**手写**的一句
// 「驱动全部定时任务(返水/返佣/对账/审计等)」—— 那个「等」字底下压着 42 条任务,
// 而手抄的清单必然漂(本仓库为此立过规矩:可推导的事实一律从注册表算,别在文档/文案里手写)。
//
// 更贵的是它**答不出运营真正要问的那句话**:这个进程停了,我的哪块业务会停?
// 2026-09-12 实撞:worker 没起,玩家返水一整天没计提 —— 而返水靠的是一条叫
// `promo-dispatch`(活动事件投递)的任务,名字里既没有「返水」也没有「计提」。
// 运营就算打开了这一页、就算看见那张卡是红的,也连不起来「它红 = 返水不发」。
//
// 所以这里做的是**把 42 条任务归到运营认得的业务域上**,让卡片能算出
// 「返水与优惠 11 条 · 三方游戏 8 条 · …」,并让任务表能按业务列一列。
//
// ⚠️ **归属是查表,不是从 key 前缀猜。** 猜的话 `promo-dispatch` 会被归进「优惠」,
//    而它真正承载的是**实时返水** —— 那正是这次踩坑的原因,拿它当判据等于把坑固化。
//
// ⚠️ **表里每个 key 都必须是真任务,每条任务都必须在表里**(`test/jobAreas.test.ts` 两个方向都钉)。
//    漏登记的形态是「新任务不出现在任何业务里」—— 不报错,只是那条任务在卡片的分业务
//    计数里凭空消失,而总数对不上这件事没有人会去核。

/** 业务域 → 运营看得懂的名字。**顺序就是展示顺序**(按「玩家的钱」到「内部维护」排)。 */
export const JOB_AREAS = {
  rewards: '返水与优惠',
  funds: '充值与提现',
  ledger: '账本与对账',
  provider: '三方游戏',
  lottery: '六合彩',
  risk: '风控与安全',
  upkeep: '数据维护',
} as const;

export type JobArea = keyof typeof JOB_AREAS;

/** 展示顺序(对象键序在 TS 里是稳定的,但显式写一份,免得有人重排 `JOB_AREAS` 时无意改了页面)。 */
export const AREA_ORDER = Object.keys(JOB_AREAS) as JobArea[];

/**
 * job key → 业务域。**这是唯一事实源**,加一条任务就要在这里加一行(守卫会红)。
 *
 * 归属判据是「**它停了,运营会说哪块业务坏了**」,不是「代码放在哪个文件里」:
 * `promo-dispatch` 落在「返水与优惠」而不是别处,因为它一停,玩家的实时返水就不计提了。
 */
export const JOB_AREA: Record<string, JobArea> = {
  // ── 返水与优惠:玩家挣到的钱 ──────────────────────────────────────────
  'promo-dispatch': 'rewards',          // ← 实时返水真正的驱动者(2026-09-12 踩的就是它)
  'promo-dispatch-backfill': 'rewards',
  'promo-emit-backfill': 'rewards',
  'rebate-daily': 'rewards',
  'referral-daily': 'rewards',
  'promo-sweep-settle': 'rewards',
  // 2026-09-12 汇流补登:这两条是远端那条线随积木台批 2 / 批 4b 新挂的,
  // 而本文件是本地这条线当天新建的 —— 对方那边没有这张表,漏登记不是谁的疏忽。
  // 都归「返水与优惠」,按本文件的判据(它停了,运营会说哪块业务坏了):
  //   · `promo-holds-sweep` 停 → **提现照样放行**(判定按现值现算),坏的是
  //     玩家奖金页上那些已经满足的出款条件不落终态、一直挂着;
  //   · `promo-boost-sweep` 停 → 到期的费率加成额度不落终态。
  'promo-holds-sweep': 'rewards',
  'promo-boost-sweep': 'rewards',
  'bonus-expire': 'rewards',
  // 三方输局补计(2026-09-15,T06):它停了,cryptogame/JILI/JDB 的全输局
  // 返佣与「输了才发」类活动就永久拿不到——与 promo-dispatch 同一判据(它停了,
  // 运营会说「返佣与优惠」这块坏了)。
  'provider-loss-accrual': 'rewards',
  'vip-weekly': 'rewards',
  'vip-monthly': 'rewards',
  'vip-birthday': 'rewards',
  'vip-levelup-backfill': 'rewards',
  'referral-milestone-sweep': 'rewards',

  // ── 充值与提现:资金进出(链上扫描不在这里,它是 worker 的另一条循环)──────
  'deposit-expire': 'funds',
  'sgpay-order-poll': 'funds',
  'token-registry': 'funds',            // 代币目录决定玩家能选哪些币充值

  // ── 账本与对账 ───────────────────────────────────────────────────────
  'ledger-audit': 'ledger',
  'solvency-check': 'ledger',
  'system-balance-rollup': 'ledger',
  'central-recon': 'ledger',
  'cryptogame-daily-statement': 'ledger',
  // 差错台升级与告警(T3,战役「对账优化」):它停了,差错单不会按时限升级提醒,
  // 严重差错会被静默拖过处理时限而没人知道——与 ledger-audit/central-recon 同一判据。
  'recon-exception-escalate': 'ledger',
  // 链上独立取数·TRON 同源(T7a,战役「对账优化」):它停了,对账用的链上证据数据
  // 就不再刷新——不影响充值入账(扫链是另一条循环),但核不了新窗口,与 central-recon 同一判据。
  'chain-evidence-tron': 'ledger',
  'crypto-recon-d01': 'ledger',
  'crypto-recon-d04': 'ledger',
  'fiat-recon-d05': 'ledger',
  'fiat-recon-d06': 'ledger',
  // 对账历史回补执行器(T9c 第②段):它停了,运营发起的回补任务一直「排队中」不前进 —— 与其余对账任务同一判据。
  'recon-backfill': 'ledger',
  // 准调节表(T15 第②段):它停了,每通道每天的「账上应有 vs 实际有」没人算、不平也建不了单 —— 与其余对账任务同一判据。
  'recon-balance-sheet': 'ledger',

  // ── 三方游戏:目录、注单、在线探测 ────────────────────────────────────
  'cryptogame-order-pull': 'provider',
  'cryptogame-orphan-sweep': 'provider',
  'cryptogame-status-probe': 'provider',
  'cryptogame-game-sync': 'provider',
  'elitehubz-catalog-sync': 'provider',
  'elitehubz-betdata-pull': 'provider',
  'elitehubz-status-probe': 'provider',
  'catalog-audit': 'provider',

  // ── 六合彩 ───────────────────────────────────────────────────────────
  'lottery-tick': 'lottery',            // 封盘与开奖:它停了就不开奖

  // ── 风控与安全 ───────────────────────────────────────────────────────
  'risk-sweep': 'risk',
  'risk-band-refresh': 'risk',
  'secret-health': 'risk',
  'nonce-cleanup': 'risk',

  // ── 数据维护:归档、清理、水位 ────────────────────────────────────────
  'dispatch-cleanup': 'upkeep',
  'analytics-archive': 'upkeep',
  'llm-usage-archive': 'upkeep',
  'llm-trace-cleanup': 'upkeep',
  'login-event-cleanup': 'upkeep',
  'session-cleanup': 'upkeep',
  'detail-archive': 'upkeep',
  'table-size-watch': 'upkeep',
  'backup-watchdog': 'upkeep',
  'one-time-ops-watch': 'upkeep',
  'profile-refresh': 'upkeep',
  // 客户评级(2026-09-14):与画像批算同一性质 —— 派生的运营数据,不动钱、不发消息。
  // 停摆的后果是等级停在昨天的值,没有任何资金影响(本评级不接发钱路径)。
  'user-scoring-refresh': 'upkeep',
  'user-scoring-review': 'upkeep',
};

/** 一条任务归哪个业务;没登记返回 null(**不给兜底域** —— 兜底会让漏登记永远不被发现)。 */
export function areaOf(jobKey: string): JobArea | null {
  return JOB_AREA[jobKey] ?? null;
}

export interface AreaCount { area: JobArea; label: string; count: number }

/** 按展示顺序给出「每个业务域有几条任务」;**零条的域不出现**。 */
export function areaBreakdown(jobKeys: readonly string[]): AreaCount[] {
  const n = new Map<JobArea, number>();
  for (const k of jobKeys) {
    const a = areaOf(k);
    if (a) n.set(a, (n.get(a) ?? 0) + 1);
  }
  return AREA_ORDER.filter((a) => (n.get(a) ?? 0) > 0)
    .map((a) => ({ area: a, label: JOB_AREAS[a], count: n.get(a) as number }));
}

/**
 * 卡片上那句话:「共 42 条 —— 返水与优惠 11 · 三方游戏 8 · …」。
 * **数字全部算出来,一个都不许手写**(手写的那份必然漂,这正是本文件存在的理由)。
 */
export function areaSummaryText(jobKeys: readonly string[]): string {
  const parts = areaBreakdown(jobKeys).map((a) => `${a.label} ${a.count}`);
  return `共 ${jobKeys.length} 条 —— ${parts.join(' · ')}`;
}
