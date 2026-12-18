// 用户画像 · 指标目录**元数据**(纯层,无 IO —— 批量实现在 profileMetrics.ts)。
// 设计契约见 docs/prd/notes/2026-07-29-user-profile-dimensions-design.md 契约二。
//
// 为什么拆两个文件:配置校验(profileConfig)与求值引擎(profileEngine)都要读指标的
// valueKind/windows 来做合法性判断,而它们必须是**可单测的纯层**;把元数据和 prisma 实现
// 放一个文件,纯层就被拖进 server-only。实现侧用 `Record<MetricKey, …>` 接住本表,
// 加指标漏写实现时 typecheck 红(exhaustive),不会静默缺一个。

/** 指标值形态:决定曲线参数怎么解释、抽屉里怎么格式化展示。
 *  比率一律 **bps 整数**(0-10000),金额一律 cents(bigint)—— 金额与比率运算全程无浮点。 */
export type MetricValueKind = 'cents' | 'days' | 'bps' | 'count'
  /** 类别型(如国家码):不是数值,走 categories 曲线,不能用 linearCap/linearDown/buckets。 */
  | 'category';

export type MetricWindow = 'lifetime' | 'd30' | 'd90';

export const METRIC_KEYS = [
  'netDeposit', 'ggr', 'turnover', 'activeDays', 'recencyDays',
  'bonusCompletion', 'bonusRedeposit', 'bonusDependency',
  'withdrawIntensity', 'withdrawCount', 'balanceRatio',
  // 备选指标:注册进目录、默认无因子引用(因子库 B 方案「其余躺在库里可一键启用」)。
  'depositCount', 'tenureDays',
  // 类别型指标(2026-08-01 IP 地理):唯一一个 valueKind='category' 的指标。
  'geoTier',
  // ── 行为特征(事件仓一期 2026-08-04):唯一一批 source='events' 的指标 ──
  // 与上面 13 个的根本差别:**原始数据会被归档删除**,所以取数前必须过
  // `eventFeatureSpec.withinDataBoundary` —— 窗口超出保留期就返回「数据不足」,
  // 绝不返回 0(删掉的数据被数成 0,与「他没做过」不可分辨)。
  'loginCount', 'visitCount', 'gameLaunchCount',
] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];

export interface MetricMeta {
  key: MetricKey;
  valueKind: MetricValueKind;
  /** 该指标支持的窗口;配置引用越界 = zod 拒绝保存。 */
  windows: readonly MetricWindow[];
  /** 运营可读名(维度字典的指标名部分,配置页/抽屉因子明细共用)。 */
  label: string;
  /** 一句话口径 —— 运营可读性硬需求:每个数字都要能看懂"是什么"。 */
  desc: string;
  /** **血缘**(地基批 4):这个指标的数从哪张底表来。
   *  「改动前先画血缘」这条纪律原来只写在规则文件里,靠人记得;声明出来之后,
   *  改某张底表时可以直接问「哪些特征挂在它上面」,而不是全库找。 */
  source: 'ledger' | 'orders' | 'bets' | 'bonus' | 'users' | 'events';
  /** **能不能回算到过去某个时点**(地基批 4)。
   *  true = 底表只追加,给查询加个时间上界就等于「那一刻的样子」;
   *  false = 该字段只有现值、没有历史(如注册地国家),回算只能用现值并标注。
   *  这个位不是装饰:训练集导出时,false 的特征在历史行上是**近似值**,
   *  不写明就会被当成事实喂进模型。 */
  pointInTimeRecomputable: boolean;
  /**
   * **可用起始日**(事件仓一期 2026-08-04):这一天之前根本没采集过这个量,
   * 查出来必然是 0 —— 而那不是事实,是「还没开始记」。
   *
   * 为什么需要它,而不是靠 `pointInTimeRecomputable: false` 表达:两者是不同的事。
   *   · `pointInTimeRecomputable: false` = **有值但不是历史值**(如注册地国家,只有现值,
   *     回算只能拿现值冒充 → 属「近似」,导出时进近似名单);
   *   · `availableFrom`                  = **那一段压根没有值**(→ 属「缺失」,返回数据不足)。
   * 把缺失当成近似,等于把 0 当成事实喂进模型。
   *
   * 格式 `YYYY-MM-DD`(UTC 日)。不设 = 该指标从一开始就有。
   */
  availableFrom?: string;
}

export const METRIC_META: Record<MetricKey, MetricMeta> = {
  netDeposit: { key: 'netDeposit', valueKind: 'cents', windows: ['lifetime'], label: '净存款', desc: '累计充值 − 累计提现(USD,账本口径)', source: 'ledger', pointInTimeRecomputable: true },
  ggr: { key: 'ggr', valueKind: 'cents', windows: ['lifetime'], label: 'GGR 贡献', desc: '平台从该玩家净赚(投注 − 派彩);玩家净赢时记 0 分,不扣分', source: 'ledger', pointInTimeRecomputable: true },
  turnover: { key: 'turnover', valueKind: 'cents', windows: ['d30', 'd90'], label: '打码流水', desc: '窗口内投注流水(账本 BET 分录,与报表 GGR 同源)', source: 'ledger', pointInTimeRecomputable: true },
  activeDays: { key: 'activeDays', valueKind: 'count', windows: ['d30'], label: '活跃天数', desc: '窗口内有下注的天数(UTC 归日);新注册用户按注册天数折算满分线', source: 'bets', pointInTimeRecomputable: true },
  recencyDays: { key: 'recencyDays', valueKind: 'days', windows: ['lifetime'], label: '近期性', desc: '距最近一次下注的天数;从未下注 = 无数据', source: 'bets', pointInTimeRecomputable: true },
  bonusCompletion: { key: 'bonusCompletion', valueKind: 'bps', windows: ['lifetime'], label: '奖金完成率', desc: '已到终态的锁定奖金中,打码完成转真金的比例;终态不足 3 笔 = 数据不足', source: 'bonus', pointInTimeRecomputable: true },
  bonusRedeposit: { key: 'bonusRedeposit', valueKind: 'bps', windows: ['lifetime'], label: '拿奖后复充', desc: '收到奖金后 14 天内有再充值的比例;发放不满 14 天的奖金不计入分母', source: 'bonus', pointInTimeRecomputable: true },
  bonusDependency: { key: 'bonusDependency', valueKind: 'bps', windows: ['lifetime'], label: '奖金依赖度', desc: '营销到手金额 ÷(累计充值 + 营销到手);越低越健康(反向计分)', source: 'bonus', pointInTimeRecomputable: true },
  withdrawIntensity: { key: 'withdrawIntensity', valueKind: 'bps', windows: ['lifetime'], label: '提现强度', desc: '累计提现 ÷ 累计充值;越低说明钱留得住(反向计分,不是提现审核依据)', source: 'ledger', pointInTimeRecomputable: true },
  withdrawCount: { key: 'withdrawCount', valueKind: 'count', windows: ['d90'], label: '提现笔数', desc: '窗口内提现申请笔数;越少越黏(反向计分,不是提现审核依据)', source: 'orders', pointInTimeRecomputable: true },
  balanceRatio: { key: 'balanceRatio', valueKind: 'bps', windows: ['lifetime'], label: '在库余额占比', desc: '当前可用现金余额 ÷ 累计充值(不含锁定奖金)', source: 'ledger', pointInTimeRecomputable: true },
  depositCount: { key: 'depositCount', valueKind: 'count', windows: ['d90'], label: '充值笔数', desc: '窗口内成功充值笔数(备选指标,默认未启用)', source: 'orders', pointInTimeRecomputable: true },
  tenureDays: { key: 'tenureDays', valueKind: 'days', windows: ['lifetime'], label: '注册天数', desc: '账龄(备选指标,默认未启用)', source: 'users', pointInTimeRecomputable: true },
  geoTier: {
    key: 'geoTier', valueKind: 'category', windows: ['lifetime'], label: '市场分层',
    desc: '按玩家注册地所在国家给分,分组与达成率由你自定。注意两点:①「从未充值且从未下注」的'
      + '玩家整条价值轴都不计算,所以这个因子对未入金的新注册玩家不生效;② 识别不出国家的玩家'
      + '记「无数据」,不参与权重(不是记 0 分)',
    source: 'users',
    // **唯一一个不可回算的特征**:User.country 是现值,没有历史版本。
    // 回算历史画像时它用的是**今天**的国家 —— 训练集导出必须把这件事说出来,
    // 否则一个「当时其实还没识别出国家」的样本会被当成事实。
    pointInTimeRecomputable: false,
  },
  // ── 行为特征(事件仓一期 2026-08-04)。全部窗口型、全部可回算(事件表只追加),
  //    但**受保留期与可用起始日两道边界约束**,见 eventFeatureSpec。
  //
  // **三个都有 `availableFrom`,不是只有访问次数**(2026-08-05 盘点自查补):
  //   · 登录 / 游戏启动 —— 这两型事件 2026-08-02 才开始入库(commit 54216e0);
  //   · 访问次数       —— 访问标识 2026-08-04 才有。
  // 交付当天只给访问次数加了闸,漏掉另外两个 —— 而三者的失败形态一模一样:
  // 窗口跨到「还没开始记」的日子,COUNT 得到一个**偏小但看起来完整**的数字,
  // 与「这个人不活跃」不可分辨,然后进画像、进分层、进训练集。
  // 判据不是「这个特征新不新」,是「**这段窗口有没有数据**」。 ──
  loginCount: { key: 'loginCount', valueKind: 'count', windows: ['d30', 'd90'], label: '登录次数', desc: '窗口内登录成功的次数(埋点口径,与会话表无关)', source: 'events', pointInTimeRecomputable: true, availableFrom: '2026-08-02' },
  visitCount: { key: 'visitCount', valueKind: 'count', windows: ['d30'], label: '访问次数', desc: '窗口内的去重访问数;一次访问 ≈ 一次打开浏览器的使用', source: 'events', pointInTimeRecomputable: true, availableFrom: '2026-08-04' },
  gameLaunchCount: { key: 'gameLaunchCount', valueKind: 'count', windows: ['d30'], label: '游戏启动次数', desc: '窗口内打开游戏的次数(自研 + 三方,不含下注)', source: 'events', pointInTimeRecomputable: true, availableFrom: '2026-08-02' },
};

/** 指标返回值:标量 / **类别**(国家码等)/ 无数据(灰显,绝不画 0)/ 数据不足(样本太少,不出误导分)。
 *
 *  ⚠️ **加新分支时必须同步改 `profileEngine` 的三处判定**(2026-08-01 PRD 审查查出):
 *  `scoreDimension` 用「有没有数据」决定 noData / 是否累加权重,`formatRaw` 决定明细怎么显示。
 *  只加类型不改那三处的话,新分支会被**静默当成无数据** —— 因子在配置页上好好的、权重也写着,
 *  却一分不贡献,运营完全看不出来。 */
export type MetricValue =
  | { v: bigint | number }
  | { cat: string }
  | { noData: true }
  | { insufficient: true };

/** 值里有没有可用数据(**三处判定的单一来源**,别在各处重写 `'v' in value`)。 */
export const hasMetricData = (value: MetricValue): value is { v: bigint | number } | { cat: string } =>
  'v' in value || 'cat' in value;

export const metricValueKey = (metric: MetricKey, window: MetricWindow) => `${metric}:${window}` as const;
