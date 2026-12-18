// 出款广播前失败的重试/退避/判死口径(PRD 2026-09-03 payout-reliability)。
// 无 IO、无 server-only —— 决定钱能不能继续发的判定必须可单测(纪律 ②ᶜ)。
//
// 只管**广播前**的失败(签名器 release):钱没动,重试安全。
// 已广播(SENT)的单永不走这里 —— 自动重发是双付线,PRD 非目标里写死。

/** 广播前失败重试上限;耗尽转 STALLED(待运营处理,钱未动、未退款)。 */
export const MAX_PAYOUT_ATTEMPTS = 5;

/** 退避基数:第 n 次失败后等 5min × n 再可被领取(2026-09-03 PO 调:5min × 最多 5 次 → 约 20 分钟判死)。 */
export const PAYOUT_RETRY_BASE_MS = 5 * 60_000;

/**
 * 一次 release 之后这笔单该变成什么。
 * - 没耗尽:attempts+1,退避到点前不再被领取(retryAt);
 * - 耗尽:转 STALLED(retryAt 清空 —— STALLED 不靠时间自愈,靠人)。
 */
export function releaseOutcome(prevAttempts: number, nowMs: number): {
  attempts: number; stalled: boolean; retryAt: Date | null;
} {
  const attempts = prevAttempts + 1;
  const stalled = attempts >= MAX_PAYOUT_ATTEMPTS;
  return { attempts, stalled, retryAt: stalled ? null : new Date(nowMs + PAYOUT_RETRY_BASE_MS * attempts) };
}

/**
 * 签名器自报的失败原因 —— **是数据不是指令**(S6):截断落库、展示时由 React 转义,
 * 不参与任何判定。没带原因的旧签名器照常工作(兼容,PRD 决定 2)。
 */
export function sanitizeReleaseReason(reason: unknown): string {
  const s = typeof reason === 'string' ? reason.trim() : '';
  return s ? s.slice(0, 300) : '签名器释放(未说明原因)';
}

/**
 * 金库出款资金预警的口径(§3.5)。**只算 QUEUED**(S5):SENT 已广播,不再占余额。
 * 原生币按「队列笔数 × 单笔手续费上限」比,出款币按「应付净额合计」比。
 * 上限是**保守常量**(宁可让运营多备一点,也不要在真缺钱时不响):
 * - TRON:fee_limit 兜底燃烧上限,与签名器默认一致(100 TRX);
 * - EVM:120k gas × ~33 gwei ≈ 0.004 ETH(L2 上远用不到,主网高峰也够)。
 */
export const PAYOUT_FEE_CAP: Record<'EVM' | 'TRON', bigint> = {
  EVM: 4_000_000_000_000_000n, // 0.004 ETH (wei)
  TRON: 100_000_000n, // 100 TRX (sun)
};

export function payoutFundsShortfall(args: {
  family: 'EVM' | 'TRON';
  queuedCount: number;
  queuedNetBaseUnits: bigint; // 该链 QUEUED 单的应付净额合计(token base units)
  nativeBalance: bigint | null; // 金库原生币余额;null = 本轮没查到(不下结论)
  tokenBalance: bigint | null; // 金库出款币余额;null 同上
}): string | null {
  const needNative = PAYOUT_FEE_CAP[args.family] * BigInt(args.queuedCount);
  if (args.nativeBalance !== null && args.nativeBalance < needNative) {
    return `金库${args.family === 'TRON' ? ' TRX ' : '原生币'}不足:有 ${args.nativeBalance},队列 ${args.queuedCount} 笔预计需 ${needNative}(最小单位)`;
  }
  if (args.tokenBalance !== null && args.tokenBalance < args.queuedNetBaseUnits) {
    return `金库出款币不足:有 ${args.tokenBalance},队列应付净额合计 ${args.queuedNetBaseUnits}(token 最小单位)`;
  }
  return null;
}

/**
 * 「资金监控」页 · 燃料水位判定(T29,战役「对账优化」,D-516 PO 选方案 A)。
 * **扩展本文件既有的 `payoutFundsShortfall`,不另写一份燃料换算** —— 红档直接复用它
 * 「原生币不足以覆盖当前排队」那条腿的同一口径(`PAYOUT_FEE_CAP[family] × queuedCount`);
 * 黄档在此基础上把「未来 24 小时预计出款 + 归集笔数」也算进去,笔数由调用方按近 7 日
 * 日均算好传进来(IO 在 `fuelMonitor.ts`,这里只做无 IO 的判定,可单测)。
 *
 * 四格:
 * - `nativeBalance === null`(取数失败/无金库地址)→ **不下结论**,返回 `'unknown'`,
 *   不许当 0(当 0 会把「查不了」误判成「红」,天天误报)。
 * - 余额 < 当前排队所需(`payoutFundsShortfall` 的原生币那条腿)→ `'red'`。
 * - 否则,余额 < 未来 24 小时预计需求(`PAYOUT_FEE_CAP × ceil(predictedTxCount24h)`)→ `'yellow'`。
 * - 否则 → `'green'`。
 *
 * 红档判定天然蕴含在黄档判定之前(红档条件更紧),不需要额外取 max —— 见文件头「怎么用」。
 */
export type FuelLevel = 'red' | 'yellow' | 'green' | 'unknown';

export function fuelLevel(args: {
  family: 'EVM' | 'TRON';
  /** 当前 QUEUED(待打款)笔数 —— 与 `payoutFundsShortfall` 的 `queuedCount` 同一口径。 */
  queuedCount: number;
  /** 未来 24 小时预计出款 + 归集笔数(近 7 日该链日均,调用方算好传入)。 */
  predictedTxCount24h: number;
  /** 金库原生币余额;null = 本轮没查到,不下结论。 */
  nativeBalance: bigint | null;
}): FuelLevel {
  if (args.nativeBalance === null) return 'unknown';
  const cap = PAYOUT_FEE_CAP[args.family];
  const needNow = cap * BigInt(args.queuedCount);
  if (args.nativeBalance < needNow) return 'red';
  const needFuture = cap * BigInt(Math.max(0, Math.ceil(args.predictedTxCount24h)));
  if (args.nativeBalance < needFuture) return 'yellow';
  return 'green';
}
