'use client';
import { Tooltip } from 'antd';
// 格式函数从无依赖的 usdFormat 直接取,**别改成从 `@/components/admin` 取** —— 那个出口拽着 ProComponents,
// 热力格的单测会从约 1 秒退回 11 秒(2026-09-14 从 LotteryReports.tsx 拆出,`test/lotteryExposureHeat.test.ts` 钉住)。
import { fmtUsd, fmtUsdWhole } from '@/components/admin/usdFormat';

// 盘中敞口看板的一格(01–49)。
// 金额**一路按分传到底**,不许先 `/100` 变成美元浮点再 `*100` 交回按分计算的 fmtUsd ——
// 有零头时那一步产出 `146.98 * 100 = 14697.999999999998`,`BigInt()` 当场抛
// `Cannot convert … to a BigInt`,整个看板白屏(2026-07-31 存量,T19 修)。
// 下面的 mag 是**配色强度**不是金额展示,所以它可以走浮点:$500(50000 分)为最深。
//
// 两种显示模式(PRD 2026-09-17-lottery-exposure-by-family §3.5):
//  · `net`(默认,特码族):格内是庄家净额,绿 = 赚、红 = 亏;
//  · `payout`(正码族):格内是「开出要赔多少」,只用红色系 —— 单个正码号没有独立的净额,
//    画成绿红会让人以为它是净额。
//  · `highlight`(2026-09-17,期次数据报表单期复盘):描一圈边标出**本期实际开出的号**,只改边框、不改配色与金额。
export function HeatCell({ n, netCents, payoutCents, mode = 'net', label, highlight = false }: {
  n: number; netCents: string; payoutCents: string; mode?: 'net' | 'payout'; label?: string; highlight?: boolean;
}) {
  const ring = highlight ? { outline: '2px solid currentColor', outlineOffset: 1 } : null;
  const nn = String(n).padStart(2, '0');
  if (mode === 'payout') {
    const p = BigInt(payoutCents);
    const mag = Math.min(1, Number(p) / 50000);
    const bg = p > 0n ? `rgba(220,38,38,${0.08 + mag * 0.6})` : 'rgba(148,163,184,0.10)';
    return (
      <Tooltip title={<span>{label ?? `号码 ${nn}`}<br />开出要赔 {fmtUsd(payoutCents)}</span>}>
        <div style={{ background: bg, borderRadius: 6, padding: '6px 2px', textAlign: 'center', minWidth: 42 }}>
          <div style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{nn}</div>
          <div style={{ fontSize: 11, color: p > 0n ? '#b91c1c' : '#8c8c8c', fontVariantNumeric: 'tabular-nums' }}>{fmtUsdWhole(payoutCents)}</div>
        </div>
      </Tooltip>
    );
  }
  // net>0 庄家盈(绿),net<0 庄家亏(红)。
  const net = BigInt(netCents);
  const mag = Math.min(1, Number(net < 0n ? -net : net) / 50000);
  const bg = net >= 0n
    ? `rgba(22,163,74,${0.10 + mag * 0.55})`
    : `rgba(220,38,38,${0.12 + mag * 0.6})`;
  const sign = net >= 0n ? '+' : '';
  return (
    <Tooltip title={<span>{label ?? `特码 ${nn}`}<br />潜在派彩 {fmtUsd(payoutCents)}<br />庄家净 {sign}{fmtUsd(netCents)}</span>}>
      <div style={{ background: bg, borderRadius: 6, padding: '6px 2px', textAlign: 'center', minWidth: 42, ...ring }}>
        <div style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{nn}</div>
        <div style={{ fontSize: 11, color: net >= 0n ? '#166534' : '#b91c1c', fontVariantNumeric: 'tabular-nums' }}>{sign}{fmtUsdWhole(netCents)}</div>
      </div>
    </Tooltip>
  );
}
