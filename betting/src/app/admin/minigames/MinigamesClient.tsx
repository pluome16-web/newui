'use client';
import { useCallback, useState } from 'react';
import { Card, Segmented, Space, Switch, Typography, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, AdminPageHeader, AdminTable, RefreshButton, fmtUsd, usdCell } from '@/components/admin';
import { COL } from '@/lib/adminColumnWidths';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';
import { MinigameRoundsTable, type Round } from './MinigameRoundsTable';

const { Text } = Typography;

type Game = { code: string; name: string };
type StatRow = { day: string; game: string; gameName: string; players: number; rounds: number; bet: string; payout: string; ggr: string; rtpBps: number | null };
type TotalRow = Omit<StatRow, 'day'>;
type Stats = { days: number; since: string; daily: StatRow[]; totals: TotalRow[] };

const MONO = { fontFamily: 'ui-monospace, Menlo, monospace' } as const;

function rtpText(bps: number | null): string {
  return bps === null ? '—' : `${(bps / 100).toFixed(2)}%`;
}

const STAT_COLUMNS: ColumnsType<StatRow> = [
  { title: '日期', dataIndex: 'day', width: COL.tag, render: (v: string) => <span style={MONO}>{v}</span> },
  { title: '游戏', dataIndex: 'gameName', width: COL.tag },
  { title: '人数', dataIndex: 'players', width: COL.num, align: 'right' },
  { title: '注数', dataIndex: 'rounds', width: COL.num, align: 'right' },
  { title: '投注额', dataIndex: 'bet', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
  { title: '派彩', dataIndex: 'payout', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
  { title: '毛利', dataIndex: 'ggr', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
  { title: '实际返还率', dataIndex: 'rtpBps', width: COL.tag, align: 'right', render: (v: number | null) => <span style={MONO}>{rtpText(v)}</span> },
];
const STAT_SCROLL_X = STAT_COLUMNS.reduce((a, c) => a + (typeof c.width === 'number' ? c.width : 0), 0);

export function MinigamesClient({ initialSwitches, initialStats, initialRounds, games }: {
  initialSwitches: Record<string, boolean>;
  initialStats: Stats | null;
  initialRounds: { total: number; items: Round[] };
  games: Game[];
}) {
  // ── 开关 ────────────────────────────────────────────────────────────────
  const [switches, setSwitches] = useState(initialSwitches);
  const [saving, setSaving] = useState<string | null>(null);
  async function toggle(g: Game, on: boolean) {
    setSaving(g.code);
    try {
      // 走租户配置接口(与每日签到同一个写入口):写入、审计、配置键守卫都是现成的。
      const res = await fetch('/api/admin/tenant', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ minigames: { [g.code]: on } }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      // 这两个开关是**资金闸**(`configAudit` 里 `minigames.*` 登记为 `dir: 'on'`,打开 = 放开一条收钱路径)——
      // 审批闸开着时,打开的那一下会被转成「放松管控」审批单、**这一刻并没有真的开**(T13b)。
      // 所以开关位置要按服务端回的那一份回读,提示也走共用的那一个(写死 `已开启` 会对运营说假话)。
      const backTo = ((json.data?.config ?? {}) as { minigames?: Record<string, unknown> }).minigames ?? {};
      const back = () => setSwitches((s) => ({ ...s, [g.code]: backTo[g.code] === true }));
      back();
      notifyTenantSave(json.data, `已${on ? '开启' : '关闭'} ${g.name}`, back);
    } catch (e) {
      notifyTenantSaveError(e);
    } finally {
      setSaving(null);
    }
  }

  // ── 按天数据 ────────────────────────────────────────────────────────────
  const [days, setDays] = useState(initialStats?.days ?? 7);
  const [stats, setStats] = useState<Stats | null>(initialStats);
  const [statsLoading, setStatsLoading] = useState(false);
  const loadStats = useCallback(async (d: number) => {
    setStatsLoading(true);
    try {
      const res = await fetch(`/api/admin/minigames/stats?days=${d}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setStats(json.data as Stats);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setStatsLoading(false);
    }
  }, []);

  return (
    <div>
      <AdminPageHeader title="小游戏" desc="幸运转盘、猜单双两款营销小游戏:玩家用余额直接玩。这里开关每一款,并查看投注与派彩。小游戏的下注不计打码、VIP 经验、返水、推广返佣,也不触发营销活动。" />
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        <Card title="开关">
          <Space direction="vertical" size="middle">
            {games.map((g) => (
              <Space key={g.code}>
                <Switch checked={!!switches[g.code]} loading={saving === g.code} onChange={(on) => void toggle(g, on)} />
                <Text strong>{g.name}</Text>
              </Space>
            ))}
            <Text type="secondary">关掉后玩家看不到入口、不能再下注;已有的记录与交易流水保留。新站点默认全部关闭。</Text>
          </Space>
        </Card>

        <Card title="数据" extra={
          <Space size={8}>
            <Segmented value={days} options={[7, 30, 90, 180].map((d) => ({ label: `近 ${d} 天`, value: d }))}
              onChange={(v) => { const d = Number(v); setDays(d); void loadStats(d); }} />
            <RefreshButton onClick={() => loadStats(days)} loading={statsLoading} />
          </Space>
        }>
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Space wrap size="large">
              {(stats?.totals ?? []).length === 0 ? <Text type="secondary">这段时间还没有人玩过小游戏</Text> : null}
              {(stats?.totals ?? []).map((r) => (
                <Text key={r.game}>
                  <Text strong>{r.gameName}</Text>:{r.players} 人 · {r.rounds} 注 · 投注 {fmtUsd(r.bet)} · 派彩 {fmtUsd(r.payout)} · 毛利 {fmtUsd(r.ggr)} · 实际返还率 {rtpText(r.rtpBps)}
                </Text>
              ))}
            </Space>
            <AdminTable<StatRow> ghost rowKey={(r) => `${r.day}-${r.game}`} columns={STAT_COLUMNS} dataSource={stats?.daily ?? []}
              loading={statsLoading} scroll={{ x: STAT_SCROLL_X }}
              locale={{ emptyText: <AdminEmpty text="这段时间还没有人玩过小游戏。按租户时区按天汇总;「人数」是当天玩过的玩家数。" /> }} />
          </Space>
        </Card>

        <MinigameRoundsTable games={games} initial={initialRounds} />
      </Space>
    </div>
  );
}
