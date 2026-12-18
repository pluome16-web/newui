'use client';
import { Space, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { StatusTag, fmtUsd, usdCell } from '@/components/admin';
import { COL } from '@/lib/adminColumnWidths';

// 期次数据报表两页(总览 / 单期复盘)共用的展示件。PRD 2026-09-17-lottery-draw-report §3.5。
// 玩法表的列、号码球、盈亏着色、两个判定只在这里写一份 —— 两页各写一遍的话,
// 同一个玩法在总览与单期页上会长得不一样(或判定文案对不上)。

const { Text } = Typography;

// 数据形状与 `lib/lotteryDrawReport.ts` 的返回值一一对应(经 `toJsonSafe` / `jsonOk`:BigInt → 字符串)。
// **不许从那个文件 `import type`**:客户端打包守卫按引用闭包走,会顺着它走到 `server-only`。
export interface PlayRowView {
  play: string; playLabel: string; family: string; familyLabel: string;
  draws: number; bets: number; stakeCents: string; payoutCents: string; pnlCents: string; actualBps: number;
  theoryBps: number | null; lowBps: number | null; highBps: number | null;
  oddsVerdict: string; deviationVerdict: string;
}
export type BallJson = { n: number; color: string; zodiac: string };

/** 页头固定说明(§3.2)。两页都用这一句。 */
export const REPORT_NOTE = '账面盈亏 = 有效投注 − 派彩,未扣返水与推广佣金;按开奖日期(香港)归属。';

const BALL_COLOR: Record<string, string> = { RED: 'red', BLUE: 'blue', GREEN: 'green' };

export function Balls({ normals, special }: { normals: BallJson[]; special: BallJson | null }) {
  if (!special && normals.length === 0) return <Text type="secondary">—</Text>;
  const ball = (b: BallJson, key: string) => (
    <Tooltip key={key} title={b.zodiac ? `${String(b.n).padStart(2, '0')} · ${b.zodiac}` : undefined}>
      <Tag color={BALL_COLOR[b.color]} style={{ marginInlineEnd: 2, paddingInline: 4, fontVariantNumeric: 'tabular-nums' }}>
        {String(b.n).padStart(2, '0')}
      </Tag>
    </Tooltip>
  );
  return (
    <span style={{ whiteSpace: 'nowrap' }}>
      {normals.map((b, i) => ball(b, `n${i}`))}
      {special && <><Text type="secondary" style={{ marginInline: 2 }}>+</Text>{ball(special, 's')}</>}
    </span>
  );
}

/** 盈亏的方向:负 / 零 / 正。**零不上色** —— 2026-09-17 在 :3000 实机撞到「$0.00」显示成绿色,看着像赚了。
 *  两页的汇总卡、表格格子、行内文字都走它,不各判一次(各判的形态正是这次:表格判了零、汇总卡没判)。 */
export const pnlSign = (cents: string): -1 | 0 | 1 => (cents.startsWith('-') ? -1 : /^0+$/.test(cents) ? 0 : 1);

/** 庄家视角的金额:正绿负红零中性。`null` 占位「—」。 */
export function PnlText({ cents }: { cents: string | null | undefined }) {
  if (cents == null) return <Text type="secondary">—</Text>;
  const sign = pnlSign(cents);
  return (
    <Text type={sign < 0 ? 'danger' : sign === 0 ? undefined : 'success'}
      style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontVariantNumeric: 'tabular-nums', display: 'block', textAlign: 'right' }}>
      {fmtUsd(cents)}
    </Text>
  );
}

export const fmtBps = (bps: number | null | undefined) => (bps == null ? '—' : `${(bps / 100).toFixed(2)}%`);
const MONO_RIGHT = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontVariantNumeric: 'tabular-nums', display: 'block', textAlign: 'right' } as const;
export const BpsCell = ({ bps }: { bps: number | null | undefined }) => <span style={MONO_RIGHT}>{fmtBps(bps)}</span>;

/** 赔率判定:只有「理论不赚钱」上色;赚钱的不标(不设经验阈值),组合族「不计算」。 */
export function OddsVerdictTag({ v }: { v: string }) {
  if (v === 'losing') return <Tooltip title="按这组赔率,庄家理论上不赚钱 —— 期数越多亏得越稳,去核对赔率配置"><span><StatusTag status="LOTTERY_REPORT_ODDS_LOSING" /></span></Tooltip>;
  if (v === 'na') return <StatusTag status="LOTTERY_REPORT_NA" />;
  return <Text type="secondary">—</Text>;
}

/** 偏离判定:在运气可解释范围内不上色。 */
export function DeviationVerdictTag({ v }: { v: string }) {
  const map: Record<string, { key: string; tip?: string }> = {
    normal: { key: 'LOTTERY_REPORT_DEV_NORMAL' },
    high: { key: 'LOTTERY_REPORT_DEV_HIGH', tip: '实际派彩高出理论值太多,纯靠运气越过这条线的概率不到 1% —— 核对结算与异常投注' },
    low: { key: 'LOTTERY_REPORT_DEV_LOW', tip: '实际派彩低出理论值太多,纯靠运气越过这条线的概率不到 1% —— 核对是否少派' },
    na: { key: 'LOTTERY_REPORT_NA' },
  };
  const m = map[v] ?? map.na;
  const tag = <StatusTag status={m.key} />;
  return m.tip ? <Tooltip title={m.tip}><span>{tag}</span></Tooltip> : tag;
}

/** 玩法表的列。`withDraws` = 区间页多一列「有投注期数」。 */
export function playColumns(withDraws: boolean): ColumnsType<PlayRowView> {
  const cols: ColumnsType<PlayRowView> = [
    { title: '玩法', dataIndex: 'playLabel', width: COL.tag, fixed: 'left' },
    { title: '所属族', dataIndex: 'familyLabel', width: COL.num },
    ...(withDraws ? [{ title: '有投注期数', dataIndex: 'draws', width: COL.num, align: 'right' as const }] : []),
    { title: '注数', dataIndex: 'bets', width: COL.num, align: 'right' },
    { title: '有效投注', dataIndex: 'stakeCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '派彩', dataIndex: 'payoutCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '账面盈亏', dataIndex: 'pnlCents', width: COL.money, align: 'right', render: (v: string) => <PnlText cents={v} /> },
    { title: '实际派彩率', dataIndex: 'actualBps', width: COL.num + 20, align: 'right', render: (v: number) => <BpsCell bps={v} /> },
    { title: '理论派彩率', dataIndex: 'theoryBps', width: COL.num + 20, align: 'right', render: (v: number | null) => <BpsCell bps={v} /> },
    { title: '赔率判定', dataIndex: 'oddsVerdict', width: COL.tag, render: (v: string) => <OddsVerdictTag v={v} /> },
    {
      title: '正常波动范围', key: 'range', width: COL.chain, align: 'right',
      render: (_: unknown, r: PlayRowView) => (r.theoryBps == null ? <Text type="secondary">—</Text>
        : <span style={MONO_RIGHT}>{fmtBps(r.lowBps)} ~ {fmtBps(r.highBps)}</span>),
    },
    { title: '偏离判定', dataIndex: 'deviationVerdict', width: COL.chain, render: (v: string) => <DeviationVerdictTag v={v} /> },
  ];
  return cols;
}
export const scrollXOf = (cols: ColumnsType<never> | ColumnsType<PlayRowView>) =>
  (cols as { width?: unknown }[]).reduce((a, c) => a + (typeof c.width === 'number' ? c.width : 0), 0);

export const PLAY_TABLE_NOTE = '理论值只算特码类与正码类;正常波动范围保证纯靠运气越界的概率不到 1%,期数少时会很宽,这是对的。';

export function NoteLine({ items }: { items: (string | false | null | undefined)[] }) {
  const shown = items.filter(Boolean) as string[];
  if (!shown.length) return null;
  return <Space split="·" wrap>{shown.map((s) => <Text key={s} type="secondary">{s}</Text>)}</Space>;
}
