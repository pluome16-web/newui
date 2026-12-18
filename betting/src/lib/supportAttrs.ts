/**
 * AI 客服凭条里带给客服的玩家字段 —— **唯一构建口**(PRD 2026-08-10 §3.4,ADR-38)。
 *
 * 形态照抄 `src/lib/llm/redact.ts` 的 `playerContext`,理由一字不改:
 * 出口形态扫描只认正则认得出的东西,「张三」是不是姓名正则永远认不出来,
 * 所以主闸只能是**构建器** —— 产出类型里根本没有被禁字段,调用方传不进去。
 *
 * **它只管 attrs。** 凭条 payload 的 `userId` / `name`(编号与昵称)不走这里,
 * 它们是 ADR-38 的两项**显式例外**,由 `supportIntegration.ts` 直接填。
 * 两处放行的依据不同 —— 例外 vs 白名单 —— 混在一起下一个人就分不清哪个是哪个。
 *
 * **纯层:不 import prisma,不读时钟。** `now` 必须由调用方传进来,
 * 否则「3 天前充值」这种模板没法在测试里钉住边界。
 */

/** ai-support 的 `attrs` 只收字符串(非字符串它会静默丢弃),所以产出全是字符串。 */
export type SupportAttrs = Record<string, string>;

/**
 * 构建器的原始入参:直接传数据库行即可,由构建器负责只挑白名单字段。
 *
 * 下面这些**故意不在** `SupportAttrs` 的产出里:username / displayName / email /
 * phone / telegram / birthday / country / ip / deviceId / depositAddress /
 * txHash / **精确余额** / **tags(运营手打的自由文本)**。
 * 传进来也不会出去 —— 这就是「类型上传不进原始行」的意思。
 */
export interface RawSupportPlayer {
  vipLevel?: number | null;
  /** 注册时刻。产出的是**天数**,不是时间戳 —— 与 ADR-30 的 `tenureDays` 同一口径。 */
  createdAt?: Date | null;
  /** USD 账户余额(分)。**产出只到档位**,精确值不出站。 */
  usdBalanceCents?: bigint | null;
  /** 最近一笔充值的状态与时刻;从未充值传 null。 */
  lastDeposit?: { status: string; createdAt: Date } | null;
  /** 待审核(PENDING)的提现笔数。 */
  pendingWithdrawCount?: number | null;
  /** 已批准、出款中(PROCESSING)的提现笔数。 */
  payingWithdrawCount?: number | null;
  [k: string]: unknown;
}

/**
 * 余额档位。**上界开、下界闭**,相邻档不重叠也不留缝。
 *
 * 为什么给档不给精确值:ai-support 是独立数据库(ADR-02),精确金额进去
 * 就等于在第二个系统里复制了一份资金数据,而客服判断「这人有没有钱」
 * 用档位完全够。精确值等档三接只读 API 时实时查,不落在别人库里。
 */
export const BALANCE_BANDS: readonly { minCents: bigint; label: string }[] = [
  { minCents: 1_000_000n, label: '10000 USD 以上' },
  { minCents: 100_000n, label: '1000–10000 USD' },
  { minCents: 10_000n, label: '100–1000 USD' },
  { minCents: 1n, label: '100 USD 以下' },
  { minCents: 0n, label: '0' },
];

/** 余额落档。负余额(冲正欠款)按 `0` 报 —— 客服看到的是「没钱」,这在业务上是对的。 */
export function balanceBand(cents: bigint): string {
  const v = cents > 0n ? cents : 0n;
  for (const b of BALANCE_BANDS) {
    if (v >= b.minCents) return b.label;
  }
  return '0'; // 不可达(最后一档 minCents=0),留着是为了函数总有返回值
}

const DAY_MS = 86_400_000;

/** 整天差(向下取整)。同一天返回 0。 */
export function daysBetween(from: Date, now: Date): number {
  const d = Math.floor((now.getTime() - from.getTime()) / DAY_MS);
  return d > 0 ? d : 0;
}

/** 「N 天前」/「今天」—— 三条模板共用,措辞只有这一份。 */
function agoLabel(from: Date, now: Date): string {
  const d = daysBetween(from, now);
  return d === 0 ? '今天' : `${d} 天前`;
}

/**
 * 最近充值状态。**固定模板 + 数字**,调用方改不了模板 ——
 * 判据与 ADR-30 放行 `churnFactors` 的那一条完全一致。
 */
export function lastDepositLabel(
  last: { status: string; createdAt: Date } | null | undefined,
  now: Date,
): string {
  if (!last) return '从未充值';
  switch (last.status) {
    case 'COMPLETED':
      return `${agoLabel(last.createdAt, now)}成功`;
    case 'PENDING':
    case 'PROCESSING':
      return '处理中';
    case 'FAILED':
      return `${agoLabel(last.createdAt, now)}失败`;
    case 'CANCELLED':
      return `${agoLabel(last.createdAt, now)}已取消`;
    default:
      // 枚举将来加档时不许静默编一句话出来 —— 说不清就说不清。
      return '状态未知';
  }
}

/**
 * 待处理的提现。两档分开说:**待审核**(等运营点)与**出款中**(已批准、等链上)。
 *
 * 合成一句「有 N 笔待处理」的话,客服没法回答玩家最想问的那句
 *「是你们还没看,还是已经打了?」—— 而这两句的处置动作完全不同。
 */
export function pendingWithdrawLabel(pending: number, paying: number): string {
  const parts: string[] = [];
  if (pending > 0) parts.push(`${pending} 笔待审核`);
  if (paying > 0) parts.push(`${paying} 笔出款中`);
  return parts.length === 0 ? '无' : `有 ${parts.join('、')}`;
}

/**
 * 把一行玩家数据收敛成可出站的客服身份字段。
 *
 * 键名是**对外契约**:ai-support 工作台与它的 prompt 都按这几个键读,
 * 改键名等于让客服身份卡上凭空少一项(而两边代码单看都对)。
 */
export function supportAttrs(raw: RawSupportPlayer, now: Date): SupportAttrs {
  const out: SupportAttrs = {};

  if (typeof raw.vipLevel === 'number' && Number.isFinite(raw.vipLevel)) {
    out.vip = `V${Math.max(0, Math.floor(raw.vipLevel))}`;
  }
  if (raw.createdAt instanceof Date && !Number.isNaN(raw.createdAt.getTime())) {
    out.regDays = String(daysBetween(raw.createdAt, now));
  }
  if (typeof raw.usdBalanceCents === 'bigint') {
    out.balanceBand = balanceBand(raw.usdBalanceCents);
  }
  out.lastDeposit = lastDepositLabel(raw.lastDeposit ?? null, now);
  out.pendingWithdraw = pendingWithdrawLabel(
    Math.max(0, Math.floor(raw.pendingWithdrawCount ?? 0)),
    Math.max(0, Math.floor(raw.payingWithdrawCount ?? 0)),
  );

  return out;
}

/**
 * 允许出站的键的**完整清单**。守卫按它做**白名单**断言 ——
 * 钉黑名单的话,以后谁往构建器里加一个 `email` 字段,守卫照样绿。
 */
export const SUPPORT_ATTR_KEYS: readonly string[] = [
  'vip',
  'regDays',
  'balanceBand',
  'lastDeposit',
  'pendingWithdraw',
];
