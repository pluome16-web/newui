'use client';
import { useState } from 'react';
import Link from 'next/link';
import dayjs, { type Dayjs } from 'dayjs';
import { App, Button, Card, DatePicker, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, AdminPageHeader, AdminTable, FilterBar, fmtUsd } from '@/components/admin';
import { COL } from '@/lib/adminColumnWidths';
import { GAME_REPORT_MAX_DAYS, UNALLOCATED_SUFFIX, bpsPercent } from '@/lib/gameReportSpec';

const { Text } = Typography;

// 「统计报表 → 游戏报表」(PRD 2026-10-05-game-report §3.1)。树形:第一层是组(场馆 / 未归属 / 小游戏 /
// 停用 / 删除 / 旧口径),点开是子游戏;最上面一行全站合计。每一格的算法只在 `gameReportSpec`,这里只画。

/** 接口经 BigInt 安全序列化后,分一律是字符串。 */
interface LineWire {
  id: string; name: string; users: number; bets: number;
  stakeCents: string; payoutCents: string; ggrCents: string; rtpBps: number | null;
  feeCents: string | null; rebateCents: string; commissionCents: string; netCents: string;
  takeRateBps: number | null; feeMissing: boolean;
}
interface GroupWire extends LineWire { kind: string; feeRateBps: number | null; children: LineWire[] }
export interface GameReportWire { from: string; to: string; total: LineWire; groups: GroupWire[] }

type Row = LineWire & { kind?: string; children?: Row[] };

const NAME_W = 240;
const mono = { fontFamily: 'ui-monospace, Menlo, monospace', fontVariantNumeric: 'tabular-nums' } as const;
const signed = (v: string) => <span style={{ ...mono, color: BigInt(v) >= 0n ? '#16a34a' : '#ef4444' }}>{fmtUsd(v)}</span>;
const plain = (v: string) => <span style={mono}>{fmtUsd(v)}</span>;
const pct = (bps: number | null, tone = false) => (bps == null
  ? <Text type="secondary">—</Text>
  : <span style={{ ...mono, color: tone ? (bps >= 0 ? '#16a34a' : '#ef4444') : undefined }}>{bpsPercent(bps)}</span>);

export function GameReportClient({ initial }: { initial: GameReportWire | null }) {
  const { message } = App.useApp();
  const [data, setData] = useState<GameReportWire | null>(initial);
  const [range, setRange] = useState<{ from: string; to: string } | null>(initial ? { from: initial.from, to: initial.to } : null);
  const [loading, setLoading] = useState(false);

  async function load(next: { from: string; to: string }) {
    setLoading(true);
    try {
      const j = await fetch(`/api/admin/game-report?from=${next.from}&to=${next.to}`).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '加载失败');
      setData(j.data as GameReportWire);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }

  // 一组都没有 = 这段时间没有任何投注、也没有任何成本:不画一行全 0 的合计,让空态说清楚是怎么回事。
  const rows: Row[] = data && data.groups.length > 0
    ? [{ ...data.total, kind: 'total' }, ...data.groups.map((g) => ({ ...g, children: g.children }))]
    : [];
  const picked: [Dayjs, Dayjs] | null = range ? [dayjs(range.from), dayjs(range.to)] : null;

  const columns: ColumnsType<Row> = [
    {
      title: '场馆 / 子游戏', dataIndex: 'name', key: 'name', width: NAME_W, ellipsis: true, fixed: 'left' as const,
      render: (name: string, r: Row) => {
        if (r.kind === 'total') return <Text strong>{name}</Text>;
        if (r.kind === 'unassigned') {
          return (
            <Tooltip title="这些游戏没归进任何场馆:不计场馆费、也不返水。去「游戏管理 → 场馆」把它归进一个场馆。">
              <Text strong>{name}</Text>
            </Tooltip>
          );
        }
        if (r.id.endsWith(UNALLOCATED_SUFFIX)) {
          return (
            <Tooltip title="这几笔返水 / 推广佣金记在这一组名下,但那一天这一组在本报表里没有投注,摊不到具体游戏 —— 单列在这里,合计不丢。">
              <Text type="secondary">{name}</Text>
            </Tooltip>
          );
        }
        return r.kind ? <Text strong>{name}</Text> : <span>{name}</span>;
      },
    },
    { title: '投注人数', dataIndex: 'users', key: 'users', width: COL.num, align: 'right', render: (v: number) => <span style={mono}>{v.toLocaleString()}</span> },
    { title: '投注笔数', dataIndex: 'bets', key: 'bets', width: COL.num, align: 'right', render: (v: number) => <span style={mono}>{v.toLocaleString()}</span> },
    { title: '投注额', dataIndex: 'stakeCents', key: 'stake', width: COL.money, align: 'right', render: plain },
    { title: '派彩', dataIndex: 'payoutCents', key: 'payout', width: COL.money, align: 'right', render: plain },
    { title: '平台输赢', dataIndex: 'ggrCents', key: 'ggr', width: COL.money, align: 'right', render: signed },
    { title: 'RTP', dataIndex: 'rtpBps', key: 'rtp', width: COL.num, align: 'right', render: (v: number | null) => pct(v) },
    {
      title: '场馆费', dataIndex: 'feeCents', key: 'fee', width: COL.money, align: 'right',
      render: (v: string | null, r: Row) => {
        if (v == null) {
          return (
            <Tooltip title="这个场馆还没填场馆费率,按 0 计入净收益。去「游戏管理 → 场馆」编辑这一行填上。">
              <Link href="/admin/venues">未填</Link>
            </Tooltip>
          );
        }
        if (r.feeMissing) {
          return <Tooltip title="其中有场馆没填场馆费率(按 0 计)"><span style={mono}>{fmtUsd(v)} *</span></Tooltip>;
        }
        return plain(v);
      },
    },
    { title: '返水', dataIndex: 'rebateCents', key: 'rebate', width: COL.money, align: 'right', render: plain },
    { title: '推广佣金', dataIndex: 'commissionCents', key: 'commission', width: COL.money, align: 'right', render: plain },
    { title: '净收益', dataIndex: 'netCents', key: 'net', width: COL.money, align: 'right', render: signed },
    { title: '抽佣率', dataIndex: 'takeRateBps', key: 'take', width: COL.num, align: 'right', render: (v: number | null) => pct(v, true) },
  ];

  return (
    <>
      <AdminPageHeader
        title="游戏报表"
        desc="按场馆和子游戏看投注、派彩、RTP 与抽佣率。一注的投注和派彩都算在下注那一天(站点时区)。"
      />
      <Card>
        <FilterBar>
          <DatePicker.RangePicker
            allowClear={false}
            value={picked}
            onChange={(v) => {
              if (!v || !v[0] || !v[1]) return;
              const next = { from: v[0].format('YYYY-MM-DD'), to: v[1].format('YYYY-MM-DD') };
              setRange(next);
              void load(next);
            }}
          />
          <Tooltip title={`一次最多 ${GAME_REPORT_MAX_DAYS} 天`}>
            <Button href={range ? `/api/admin/game-report/export?from=${range.from}&to=${range.to}` : undefined} disabled={!range}>导出 CSV</Button>
          </Tooltip>
        </FilterBar>
        {!data ? (
          <AdminEmpty text="游戏报表只在租户后台看 —— 平台账号请切到对应租户的后台。" />
        ) : (
          <AdminTable<Row> ghost
            rowKey="id"
            columns={columns}
            dataSource={rows}
            loading={loading}
            pagination={false}
            expandable={{ indentSize: 16 }}
            locale={{ emptyText: <AdminEmpty text="这段时间没有任何投注 —— 换一段日期试试" /> }}
            scroll={{ x: NAME_W + COL.num + COL.num + COL.money + COL.money + COL.money + COL.num + COL.money + COL.money + COL.money + COL.money + COL.num }}
          />
        )}
        <Text type="secondary" style={{ display: 'block', marginTop: 12, fontSize: 12 }}>
          口径:一注的投注与派彩都算在下注那天;场馆费 = 场馆费率 × 平台输赢(逐款取整,平台输了钱时为负);
          返水用计提额、推广佣金用日结额,按记账时的场馆归组、再按当天投注额摊到子游戏;场馆停用 / 删除或场馆拆分前的旧返水与佣金单列,不丢;
          活动奖金不计入;今天还没结算的注派彩暂记 0,RTP 会暂时偏低。
          这里的场馆费是按本站填写的费率估算的,与游戏商的实际结算单可能有出入(时区、结算日、费率口径不同)。
        </Text>
      </Card>
    </>
  );
}
