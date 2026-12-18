/**
 * 行为特征的**数据边界判定**(事件仓一期 批 B,PRD `2026-08-04-event-warehouse.md` §3-B)。
 *
 * **纯函数、零 IO、不挂 `server-only`** —— 与 `acquisitionSpec` / `cashbackPeriods` 同一条理由:
 * 这是本批唯一「错了不报错、只是算出错数」的地方,必须能喂真实参数进去跑(纪律 ②ˣ)。
 *
 * ── 它防的是什么 ────────────────────────────────────────────────────────────
 *
 * 行为特征的原始数据是 `AnalyticsEvent` 里的 telemetry 行,而**它们超过保留期会被归档删除**
 * (`analyticsArchive`,默认 90 天,`ANALYTICS_RETENTION_DAYS` 可配)。
 *
 * 对已经删掉的时间段做「登录了几次」,数据库老老实实返回 **0** ——
 * 与「这个人 90 天没登录过」**一模一样,零报错**。这与流失分那批抓到的
 * `Number(null) === 0` 是同一类缺陷:**把「不知道」当成「没有」**,
 * 而它会进画像、进分层、进训练集,看起来像事实,没人会去怀疑。
 *
 * 更阴的一层:保留期是**环境变量**。运维哪天把它从 90 调成 30,
 * 「最近 90 天登录次数」会静默少算三分之二而看起来完全正常。
 * 所以判定必须**运行时读当前保留期**,不能编译期写死。
 *
 * 判据一句话:**窗口里的原始数据不完整 → 返回「数据不足」,绝不返回 0。**
 */

export const DAY_MS = 86_400_000;

export interface BoundaryInput {
  /** 窗口天数(d30 → 30)。 */
  windowDays: number;
  /** 当前保留期天数 —— **运行时传入**,不是常量(env 可调,调小要立刻生效)。 */
  retentionDays: number;
  /**
   * 该特征的**可用起始日**:这一天之前根本没采集过,查出来必然是 0 而那不是事实。
   * null = 不受此限(事件类型从一开始就有)。
   */
  availableFrom: Date | null;
  /** 算的是哪一刻的值(时点回算传过去的时刻;实时算传 now)。 */
  asOf: Date;
  /** 真实当下 —— 保留期是从**现在**往回算的,不是从 asOf 往回算。 */
  now: Date;
}

export type BoundaryVerdict = { ok: true } | { ok: false; reason: string };

/**
 * 窗口内的原始数据是否完整。
 *
 * 两条规则,**都要过**:
 *
 * ① **保留期**:窗口最早那一刻,到现在为止有没有超过保留期。
 *    注意这里比的是「距**现在**多久」而不是「窗口有多长」——
 *    时点回算到半年前时,即使只要 30 天窗口,那 30 天也早被删光了。
 *    只判 `windowDays > retentionDays` 会漏掉这一整类(实时算时两者等价,
 *    回算时才显出差别 —— 而回算正是训练集导出走的那条路)。
 *
 * ② **可用起始日**:窗口最早那一刻早于该特征开始采集的日子 → 数据天然缺一截。
 */
export function withinDataBoundary(i: BoundaryInput): BoundaryVerdict {
  const windowStart = new Date(i.asOf.getTime() - i.windowDays * DAY_MS);

  // **按整天比,不按毫秒比**(2026-08-04 真跑抓到):`asOf` 与「真实当下」天然差几毫秒
  // (一个是入参、一个是分支里现取的),于是「d90 窗口 + 90 天保留」算出 90.0000001 天,
  // `> 90` 恒成立 —— 那个窗口**永远返回数据不足**,等于白注册了一个用不了的特征。
  // 归档 job 本身也是按天跑的,毫秒级精度在这里没有意义。
  //
  // 接受的代价写明:边界那一天最多少算不到一天的数据(归档 job 与判定同日的时序缝),
  // 这与 PRD §7 登记的残余风险是同一条。
  const ageDays = Math.floor((i.now.getTime() - windowStart.getTime()) / DAY_MS);
  if (ageDays > i.retentionDays) {
    return {
      ok: false,
      reason: `窗口最早处距今 ${Math.floor(ageDays)} 天,超过原始行保留期 ${i.retentionDays} 天(更早的行已被归档删除,数出来会是 0 而不是事实)`,
    };
  }

  if (i.availableFrom && windowStart.getTime() < i.availableFrom.getTime()) {
    return {
      ok: false,
      reason: `窗口最早处早于该特征的可用起始日(${i.availableFrom.toISOString().slice(0, 10)}),那之前没有采集`,
    };
  }

  return { ok: true };
}

/** 窗口标识 → 天数。与 `profileMetrics.sinceOf` 同一口径,**别在别处再写一份**。 */
export function windowDaysOf(window: 'lifetime' | 'd30' | 'd90'): number | null {
  if (window === 'd30') return 30;
  if (window === 'd90') return 90;
  return null; // lifetime:没有窗口下界,不适用于行为特征(它们都是窗口型)
}
