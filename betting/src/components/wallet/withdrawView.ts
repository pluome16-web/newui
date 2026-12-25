// 提现页的**显示口径与话**(v2-features T08):旧站 `WithdrawForm.tsx` 与新版 `/v2/withdraw` 共用,只有字、没有外观。
import { computeWithdrawalFee } from '@/lib/fundsMath';
import { toMinorUnits, fromMinorUnits, formatUsd, ACCOUNT_CURRENCY } from '@/lib/money';
import { famOf, type NetworkOpt } from './fields';
import type { WithdrawOrder, WithdrawRules, WithdrawState } from './withdrawFlow';

/** 费率说成人话:`1.5% + $2.00`;不收 → null。 */
export function feeText(rules: WithdrawRules): string | null {
  return [rules.feePercent > 0 ? `${rules.feePercent}%` : '', rules.feeFixedUsd > 0 ? formatUsd(rules.feeFixedUsd) : '']
    .filter(Boolean).join(' + ') || null;
}

/** 规则一行。**只说真的有的**(0 = 不限,说了反而是噪音)。 */
export function rulesLine(rules: WithdrawRules | null): string | null {
  if (!rules) return null;
  const fee = feeText(rules);
  const parts = [fee ? `手续费 ${fee}` : '免手续费'];
  if (rules.minUsd > 0) parts.push(`单笔最低 ${formatUsd(rules.minUsd)}`);
  if (rules.maxUsd > 0) parts.push(`单笔最高 ${formatUsd(rules.maxUsd)}`);
  if (rules.dailyMaxUsd > 0) parts.push(`每日最多 ${formatUsd(rules.dailyMaxUsd)}`);
  if (rules.dailyMaxCount > 0) parts.push(`每日最多 ${rules.dailyMaxCount} 笔`);
  return parts.join(' · ');
}

/**
 * 手续费与到账的**实时预估**;金额认不出、或不大于 0 → null。走后端同一个纯函数 `computeWithdrawalFee` ——
 * 在前端重写一份的形态是「页面说到账 95,实际到账 94.5」,而两边代码单看都对。
 */
export function withdrawPreview(amount: string, rules: WithdrawRules | null): { fee: string; net: string; hasFee: boolean } | null {
  if (!rules) return null;
  let cents: bigint;
  try { cents = toMinorUnits(amount.trim(), ACCOUNT_CURRENCY); } catch { return null; }
  if (cents <= 0n) return null;
  const { feeCents, netCents } = computeWithdrawalFee(cents, rules);
  return { fee: fromMinorUnits(feeCents, ACCOUNT_CURRENCY), net: fromMinorUnits(netCents, ACCOUNT_CURRENCY), hasFee: feeCents > 0n };
}

export const WITHDRAW_RATIOS = [[1, 4], [1, 2], [1, 1]] as const;
export const ratioLabel = (num: number, den: number): string => (den === 1 ? '最大' : `${(num / den) * 100}%`);
/**
 * 比例按钮要填的金额。走**分的整数运算**,不碰浮点(金额红线):`Number(balance) * 0.25` 再 toFixed
 * 会在某些余额上四舍五入到**比例之上**(如 $10.10 的 25% 算出 $2.53),而「最大」一旦向上进位就是提超余额、当场被拒。
 * 余额串形不对(加载中的占位)时当 0。
 */
export function ratioAmount(balance: string, num: number, den: number): string {
  let balanceCents = 0n;
  try { balanceCents = toMinorUnits(balance, ACCOUNT_CURRENCY); } catch { /* 当 0 */ }
  return fromMinorUnits(balanceCents * BigInt(num) / BigInt(den), ACCOUNT_CURRENCY);
}

/** 网络名。测试网 label 本身多半已带「(测试网)」,带了就不再补。 */
export const networkName = (n: NetworkOpt): string => `${n.label}${n.isTestnet && !n.label.includes('测试') ? ' (测试网)' : ''}`;

/**
 * 从状态推出来的几样。出款币由选中的那条链带出来 —— 不另存一份:另存的形态是换链之后币没跟着换。
 * `needSetup`:本站要求支付密码而玩家还没设,先引去设置(判据是服务端下发的规则 + 玩家自己的状态)。
 */
export function withdrawFacts(s: WithdrawState) {
  return {
    closed: s.loaded && s.networks.length === 0,
    net: s.networks.find((n) => n.network === s.network) ?? null,
    family: famOf(s.network),
    needSetup: !!s.rules?.requirePaymentPassword && !s.hasPin,
  };
}

/** 单子建好之后走到哪一步。 */
export function withdrawProgress(status: string): string {
  return status === 'PROCESSING' ? '已放行,打款中(链上确认后到账)' : status === 'COMPLETED' ? '已自动放行,处理中' : '等待审核';
}
/** 这张单收没收手续费(服务端给的字串)。 */
export const chargedFee = (d: Pick<WithdrawOrder, 'fee'>): boolean => !!d.fee && Number(d.fee) > 0;
/** 旧站的成功句。 */
export function doneLine(d: WithdrawOrder): string {
  const feeNote = chargedFee(d) ? `(手续费 ${formatUsd(d.fee)} USD,实付 ${formatUsd(d.net)} USD)` : '';
  return `提现申请已提交:${formatUsd(d.usd)} USD${feeNote} → 约 ${d.payoutAmount} ${d.payoutCurrency},${withdrawProgress(d.status)}`;
}

const REVIEW = '小额自动放行,大额/风险提现需人工审核,链上确认后到账。';
export const WITHDRAW_TEXT = {
  intro: `选择网络并填写你的收款地址。${REVIEW}`,
  review: REVIEW,
  closedSafe: '你的余额不受影响,开放后可正常提现。',
  wrongChain: '⚠️ 请填对应链的地址,转错链/错址不可追回。',
  pinPlaceholder: '请输入支付密码以授权提现',
  pinNeeded: '该账户已设置支付密码,提现需验证。',
  setupTitle: '本站提现需要支付密码',
  setupText: ',你还没有设置。设置之后才能提现 —— 它也是忘记登录密码时的找回方式之一。',
  setupAct: '去设置支付密码',
} as const;
/** 新收款地址冷静期的事前提示,三段(中间那段旧站加粗)。小时数来自接口,**别写死**;为 0 / 没读到时不出这句。 */
export const newAddressWait = (hours: number) => ({
  before: '首次使用的新收款地址需等待一段时间后才能提现(', hours: `${hours} 小时`, after: '); 已经提现成功过的老地址不受影响。',
});
export const whitelistEmptyText = (family: string): string => `本站仅允许提现到已绑定地址,请先添加一个 ${family} 收款地址。`;
export const addressPlaceholder = (family: string): string => (family === 'TRON' ? 'T… (Tron 地址)' : '0x… (对应网络)');
