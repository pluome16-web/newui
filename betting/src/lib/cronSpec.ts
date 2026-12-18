/**
 * 定时任务健康度的**口径层**(无 IO,可直接喂数据跑)。
 *
 * ── 为什么单独成层 ────────────────────────────────────────────────────────
 * 与 `analyticsSpec` / `cashbackPeriods` / `approvalSpec` 同一模式:判定口径抽成纯函数,
 * 断言写在**行为**上,而不是 grep 源码里出现过某个符号(纪律 ②ˣ)。
 * 这里判的是「这条任务算不算还在正常跑」—— 判错的形态是**界面绿着而任务早停了**,
 * 没有任何报错,正是本项目反复栽的那一类。
 *
 * ── 这一层存在的直接原因(2026-08-03 盘点)──────────────────────────────
 * 服务状况页的标题写着「后台定时任务与外部依赖的运行状态」,而它的数据源只有四个常驻进程,
 * **21 条定时任务一条都没看过**。更糟的是页面里那句「没有已注册的定时任务」其实是
 * 租户列表的空态 —— 运营看到的是一句关于定时任务的肯定结论,而依据与定时任务无关。
 * 与 `central-recon` 那条假绿同形,范围更大:调度器一停,20 多条任务全停,
 * 而这一页会继续显示一切正常。
 */

/** 与 `serviceHealth` 共用的四态。 */
export type CronStatus = 'up' | 'warn' | 'down' | 'na';

// ── 「这一轮没跑,而且不跑是对的」(2026-09-04,供应商接入面 task-05)─────────────
//
// 供应商在后台被关闭后,玩法侧的定时任务(目录同步 / 在线拨测)不该再出站。这是**运营主动
// 决定的正常状态**,不是故障:按 degraded 标黄会让那几行**永远**黄着,而一页里只要有一行
// 永远黄的,整页就没人看了(cronDegraded 文件头的原话)。所以另立一档:`skipped`,
// 页面渲成灰色「未启用」,说明列写清是哪家供应商、为什么。
// 结清侧(注单拉取 / 孤儿退款 / 日对账)**不走这一档**:它们关闭后照常跑,判据在
// `providerIntegrationSpec.OUTBOUND_CLASS`,这里只负责把调度器写下的结果渲成人话。

/** 玩法侧任务因供应商开不了新局而跳过。`CronOutcome.skipped` 目前唯一的取值。 */
export const PROVIDER_SKIPPED = 'provider_disabled';
/**
 * 调度器**在库里认「上一轮是不是因供应商关闭而跳过」**用的子串(`SystemState.value` 是 JSON 文本)。
 * 供应商重新开启时,调度器据它把那条任务提前认领一次 —— 否则运营开了开关,目录要等到
 * 下一个自然周期(24 小时)才同步。与 `JSON.stringify` 的键序绑定:`skipped` 必须是 outcome
 * 里靠前的键、且值不带空格;`test/schedulerOutbound.test.ts` 用真实 outcome 形状钉住这一点。
 */
export const PROVIDER_SKIPPED_MARKER = `"skipped":"${PROVIDER_SKIPPED}"`;

/** 调度器写进 `SystemState['cron:<key>'].value` 的形状。 */
export interface CronOutcome {
  ok: boolean;
  ranAt?: string;
  summary?: unknown;
  error?: string;
  /**
   * 「跑完了,但没干成事」的一句人话(2026-08-06 加)。
   *
   * ── 为什么必须有这个字段 ──────────────────────────────────────────────
   * `ok` 只回答「run() 有没有抛异常」。而本项目**几乎所有**周期任务都刻意不让局部失败
   * 冒泡 —— 那是对的:一天拉不到不该打断另外六天,拉取挂了不该连带停掉保留期清理。
   * 代价是失败被降级成 summary 里的一个计数,而**没有任何东西在读那个计数**。
   *
   * 实测(2026-08-06 三方游戏盘点):
   * • `cryptogame-order-pull` 两段各自 catch 成 `{error}` 返回 → 外层恒记 `ok: true`。
   *   对方接口挂一个月,注单表一条不涨,服务状况页一直是绿的。
   * • `sweepDailyStatements` 逐日失败计进 `res.failed` 后正常返回 → 同上。
   * • `promoSweepExecutor.failed` 的字段注释原文写着「>0 = 有人该拿没拿到,且不会自动补
   *   —— **必须有人看**」,而在此之前没有任何东西在看。
   *
   * 所以判据是:**局部失败照旧不冒泡,但任务要自己说出来**。由 `Job.degradedOf` 从
   * summary 里读出这句话,`classifyCron` 把它渲成黄灯。绿灯骗人比红灯误报糟得多。
   */
  degraded?: string;
  /**
   * 这一轮**没跑,而且不跑是对的**(见文件上方那段)。值 = 原因码(`PROVIDER_SKIPPED`);
   * 与 `degraded` 互斥 —— 没跑就谈不上「跑完了但没干成」。`summary` 此时是
   * `{ provider, state }`(哪家、四态里的哪一态),说明列据此措辞。
   */
  skipped?: string;
}

export interface CronVerdict {
  status: CronStatus;
  /** 正在跑(value === 'running' 且租约未过期) */
  running: boolean;
  /** null = 从来没跑过 */
  ok: boolean | null;
  /**
   * 非 null = 这一轮**跑完了但没干成事**,内容是给运营看的原因。
   *
   * 与 `ok: false` 分开表达是刻意的:`ok: false` 是「炸了」,运营该去看日志;
   * 这个是「没炸,但该做的事没做成」,运营该去看的是对方接口/预算/凭据。
   * 合并成一个的话,前者的排查方向会把后者带偏。
   */
  degraded: string | null;
  /** 最近一次运行(或认领)的时刻;null = 从没跑过 */
  lastRunAt: string | null;
  /** 一句人话,直接显示给运营 */
  detail: string;
}

/**
 * 「跑得还算准时」的宽限。
 *
 * 判据不能是「age > intervalMs 就算逾期」:任务由扫链 tick(~15s)驱动,认领本身有抖动,
 * 一个 15s 的任务偶尔慢一拍是常态。留两个周期 + 60 秒的余量,超过六个周期算停了。
 * 这两个倍数是**可以被证伪的**(见 `test/cronSpec.test.ts`),不要改成"感觉差不多"的值。
 */
export const OVERDUE_FACTOR = 2;
export const DEAD_FACTOR = 6;
const GRACE_MS = 60_000;

/** 与 scheduler 的运行租约同值 —— 超过它还挂着 `running`,持有进程多半已经死了。 */
export const RUNNING_LEASE_MS = 60 * 60_000;

/**
 * 判定一条定时任务的健康度。
 *
 * @param row     `SystemState['cron:<key>']` 行;null = 这条任务从来没被认领过
 * @param intervalMs 该任务声明的运行间隔
 * @param now     判定时刻(毫秒)
 */
export function classifyCron(
  row: { updatedAt: Date; value: string | null } | null,
  intervalMs: number,
  now: number,
): CronVerdict {
  // **从来没跑过**。这不是「暂时没数据」——调度器载体是 worker 进程,它没起来的话
  // 全部任务都是这个状态。所以文案要直接指向那件事,而不是「暂无数据」。
  //
  // 文案**刻意写短**(2026-08-03 实机验收改):调度器整体没跑时,22 行会显示同一句话 ——
  // 逐行重复一段长解释没有信息量,反而把真正有信息的行淹没,还撑出横向滚动条。
  // 完整的「为什么全都没跑」由页面顶部的横幅说一次。
  if (!row) {
    return {
      status: 'down', running: false, ok: null, degraded: null, lastRunAt: null,
      detail: '从未运行过 —— 需要 worker 进程(npm run worker)在跑',
    };
  }

  const age = now - row.updatedAt.getTime();
  const lastRunAt = row.updatedAt.toISOString();

  if (row.value === 'running') {
    if (age > RUNNING_LEASE_MS) {
      return {
        status: 'down', running: false, ok: null, degraded: null, lastRunAt,
        detail: `已标记「运行中」超过 ${Math.round(age / 60_000)} 分钟 —— 上一次执行多半是崩了,租约过期后会被重新认领`,
      };
    }
    return { status: 'up', running: true, ok: null, degraded: null, lastRunAt, detail: '正在运行' };
  }

  let outcome: CronOutcome | null = null;
  try {
    const v = JSON.parse(row.value ?? '') as CronOutcome;
    if (v && typeof v.ok === 'boolean') outcome = v;
  } catch { outcome = null; }

  // 有行、但内容读不出来。既不能说它成功,也不能说它失败 —— 说不知道。
  if (!outcome) {
    return {
      status: 'warn', running: false, ok: null, degraded: null, lastRunAt,
      detail: '上一次的运行结果读不出来(记录已损坏或被截断)',
    };
  }

  if (!outcome.ok) {
    return {
      status: 'down', running: false, ok: false, degraded: null, lastRunAt,
      detail: `上一次执行失败:${outcome.error ?? '(未记录原因)'}`,
    };
  }

  // 空串不算降级信号 —— 谓词写成 `x > 0 ? msg : ''` 时不该把「一切正常」渲成黄灯。
  const degraded = typeof outcome.degraded === 'string' && outcome.degraded.trim() ? outcome.degraded : null;

  const overdue = intervalMs * OVERDUE_FACTOR + GRACE_MS;
  const dead = intervalMs * DEAD_FACTOR + GRACE_MS;
  // **已停止时不透传 `degraded`**(2026-09-18 战役「六合彩结算吞吐」T10,PRD cron-visibility-by-deploy-mode §11 ③ = A)。
  // 原来这里把上一轮的降级原因原样带出去,而页面的状态标签按「有 degraded 就写『没干成』」渲染 ——
  // 于是同一行标签写「没干成」、说明写「已停止」,自相矛盾(D-306 ④)。任务已经停了,
  // 「上一轮没干成」是过期信息;该说的只有「停了」。标签与说明因此都说「停止」。
  // 选「不透传」而不是「标签跟着说明走」:判定在这一处改一次,读 `degraded` 的所有消费方
  // (服务状况页标签 · 概览「N 条降级」)一起说对;后者要每个消费方各改一遍,漏一处就又对不上。
  if (age > dead) {
    return {
      status: 'down', running: false, ok: true, degraded: null, lastRunAt,
      detail: `已停止:上一次成功执行在 ${fmtAgo(age)}前,而它应当每 ${fmtEvery(intervalMs)}跑一次`,
    };
  }
  // **降级压过「延迟」**:两者都是黄灯,但「没干成事」比「慢了一拍」可操作得多 ——
  // 延迟会自愈,降级不会。把可操作的那句话放在运营眼前。
  if (degraded) {
    return {
      status: 'warn', running: false, ok: true, degraded, lastRunAt,
      detail: `跑完了但没干成:${degraded}(上一次在 ${fmtAgo(age)}前)`,
    };
  }
  if (age > overdue) {
    return {
      status: 'warn', running: false, ok: true, degraded: null, lastRunAt,
      detail: `延迟:上一次成功执行在 ${fmtAgo(age)}前,超过了 ${fmtEvery(intervalMs)}的运行间隔`,
    };
  }
  // **跳过压在「延迟 / 停止」之后**:上面两条问的是「调度器还在不在跑这条」——供应商关着时
  // 调度器仍每个周期认领它一次并写下 skipped,所以调度器一死这一行照样会变黄变红。
  // 只有「调度器活着、这一轮是有意不跑」才到这里,渲成灰,不占绿也不占黄。
  if (outcome.skipped) {
    return {
      status: 'na', running: false, ok: true, degraded: null, lastRunAt,
      detail: `${skipReason(outcome)}(上一次检查在 ${fmtAgo(age)}前)`,
    };
  }
  return {
    status: 'up', running: false, ok: true, degraded: null, lastRunAt,
    detail: `正常:每 ${fmtEvery(intervalMs)}运行一次,上一次在 ${fmtAgo(age)}前`,
  };
}

/**
 * 「跑完了、报告的事实是坏的」这一类任务(T31,#16 另一半;T32 扩到第三条)。**登记这三条**:
 * 账本自洽核对(`ledger-audit`)、偿付能力核对(`solvency-check`)、备份看门狗(`backup-watchdog`)——
 * 都是「任务本身没错,它核对出来的事实是坏的」,写「没干成」读起来像任务坏了,而其实是它查出了问题。
 * `backup-watchdog` 已于 2026-09-24 由 PO 定改(D-442,T32);同一形态若再出现其他任务,仍由 PO 定要不要扩(范围是产品决定)。
 * 降级信号本身(哪些任务算降级、黄不黄、告不告警)一条都不受这张表影响,只改标签词。
 */
export const DEGRADED_FACT_KEYS: readonly string[] = ['ledger-audit', 'solvency-check', 'backup-watchdog'];

/**
 * 定时任务表「状态」那一格的标签词(2026-09-18 T10 从 `ServicesClient` 搬进纯层,好让「标签与说明用同一个词」能真跑着断)。
 *
 * 顺序承重:
 * ① 行自带的 `statusLabel` 最先 —— 目前只有中心托管租户那一行六合彩会带(「待录号」「卡住」「取不到」…),
 *    它的说明列说的是本租户的期次,标签必须跟着说同一件事;
 * ② 正在跑 →「运行中」;
 * ③ 有降级原因 → `DEGRADED_FACT_KEYS` 里的任务写「核出问题」,其余任务写「没干成」
 *    (T31:「没干成」读起来像任务本身坏了,而账本核对/偿付能力核对这两条是任务跑成功了、
 *    只是核出来的事实不好看 —— 与说明列「跑完了但没干成:…」用词不一致时以这里为准,
 *    说明列文案不受这张表影响,仍是「跑完了但没干成」)。已停止的行不会走到这里:
 *    `classifyCron` 在已停止时不透传 `degraded`(上面那条);
 * ④ 其余按四态:正常「运行中」· 跑晚了「延迟」· 停了「停止」· 跳过「未启用」。
 */
export function cronStatusLabel(r: { key?: string; status: CronStatus; running: boolean; degraded: string | null; statusLabel?: string | null }): string {
  if (r.statusLabel) return r.statusLabel;
  if (r.running) return '运行中';
  if (r.degraded) return r.key && DEGRADED_FACT_KEYS.includes(r.key) ? '核出问题' : '没干成';
  return CRON_STATUS_WORD[r.status];
}
const CRON_STATUS_WORD: Record<CronStatus, string> = { up: '运行中', warn: '延迟', down: '停止', na: '未启用' };

/** 四态里「开不了新局」的三态怎么对运营说。`enabled` 不会出现在这里(开着就不会跳过)。
 *  导出给 `providerProbeSpec`(服务状况页拨测行)共用 —— 同一个状态在两张表里必须是同一句话。 */
export const CLOSED_STATE_LABEL: Record<string, string> = {
  disabled: '后台连接开关已关闭',
  unconfigured: '接入凭据未配齐',
  'forced-off': '被服务器总闸 PROVIDER_FORCE_OFF 强制关闭',
};

function skipReason(outcome: CronOutcome): string {
  if (outcome.skipped !== PROVIDER_SKIPPED) return `已跳过(${outcome.skipped})`;
  const s = (outcome.summary ?? {}) as { provider?: unknown; state?: unknown };
  const provider = typeof s.provider === 'string' ? s.provider : '(未知)';
  const state = typeof s.state === 'string' ? s.state : '';
  const why = CLOSED_STATE_LABEL[state] ?? '供应商开不了新局';
  return `已跳过:供应商 ${provider} ${why} —— 玩法侧任务不再出站;重新开启后下一轮自动补跑一次`;
}

export function fmtEvery(ms: number): string {
  if (ms >= 24 * 3_600_000) return `${Math.round(ms / (24 * 3_600_000))} 天`;
  if (ms >= 3_600_000) return `${Math.round(ms / 3_600_000)} 小时`;
  if (ms >= 60_000) return `${Math.round(ms / 60_000)} 分钟`;
  return `${Math.round(ms / 1000)} 秒`;
}

export function fmtAgo(ms: number): string {
  if (ms >= 24 * 3_600_000) return `${Math.floor(ms / (24 * 3_600_000))} 天`;
  if (ms >= 3_600_000) return `${Math.floor(ms / 3_600_000)} 小时`;
  if (ms >= 60_000) return `${Math.floor(ms / 60_000)} 分钟`;
  return `${Math.max(1, Math.floor(ms / 1000))} 秒`;
}
