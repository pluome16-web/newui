'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Input, Segmented, Select, Space, Spin, Table, Tabs, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AdminEmpty, AdminPageHeader, AdminTable, FilterBar, fmtUsd, serverPagination, useAdminTime, useServerPage, usdCell,
  type ServerPageState,
} from '@/components/admin';
import { COL, COL_NAME, COL_TEXT } from '@/lib/adminColumnWidths';
import { ADMIN_PREFIX } from '@/lib/adminSides';
import { PLAYS, PLAY_FAMILY_LABEL, type PlayFamily } from '@/lib/lotteryRules';
import { HeatCell } from '../lottery/HeatCell';
import { STATUS as DRAW_STATUS } from '../lottery/LotteryShared';

// 盘中敞口看板(PRD docs/prd/2026-09-17-lottery-exposure-by-family.md)。
// 口径全在 `lib/lotteryExposureSpec`,这里只渲染。金额一路按分传到底(见 HeatCell 头注)。
// 只读:任何「处理」都跳到对应页面去做(PO 2026-09-17 定先只读)。

const { Text } = Typography;
const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;
const n2 = (n: number) => String(n).padStart(2, '0');
const AUTO_REFRESH_MS = 60_000;

type Cents = string;
interface DrawRef { id: string; issue: string; status: string; closeAt: string }
interface HeatRow { special: number; payoutCents: Cents; netCents: Cents }
interface OptionRow {
  play: string; playLabel: string; family: PlayFamily; option: string; optionLabel: string;
  stakeCents: Cents; maxPayoutCents: Cents; capCents: Cents; capUsedBps: number; bettors: number;
}
interface NormalHit { position: number; number: number; zhengmaCents: Cents; zhengmateCents: Cents }
interface FamilySummary {
  family: PlayFamily; label: string; stakeCents: Cents; shareBps: number;
  worstPayoutCents: Cents | null; worstNetCents: Cents | null; worstSpecial: number | null; worstNormals: NormalHit[] | null;
  topItem: OptionRow | null; topCapItem: OptionRow | null;
}
type AlertKind = 'capNearFull' | 'concentrated' | 'surge';
interface ExposureAlertRow {
  play: string; option: string; optionLabel: string; kinds: AlertKind[];
  maxPayoutCents: Cents; capUsedBps: number; capRemainCents: Cents; topShareBps: number; topUsername: string | null; recentStakeCents: Cents;
}
interface ExposureData {
  draws: DrawRef[];
  defaultDrawId: string | null;
  unavailable: { drawId: string; issue: string | null; status: string | null; message: string } | null;
  computedAt: string;
  draw: (DrawRef & { betCount: number; bettors: number }) | null;
  totalStakeCents?: Cents;
  families?: FamilySummary[];
  special?: { stakeCents: Cents; heat: HeatRow[]; byPlay: { play: string; label: string; stakeCents: Cents; heat: HeatRow[] }[]; worst: HeatRow | null; worstNumbers: HeatRow[] };
  normal?: { stakeCents: Cents; zhengma: Cents[]; zhengmate: Cents[][]; worst: { payoutCents: Cents; netCents: Cents; numbers: number[]; hits: NormalHit[] } | null };
  combo?: { count: number; top: OptionRow[] };
  alerts?: ExposureAlertRow[];
}

const statusTag = (s: string) => {
  const st = DRAW_STATUS[s];
  const text = s === 'CLOSED' ? '已封盘待开奖' : s === 'OPEN' ? '在售' : (st?.t ?? s);
  return <Tag color={st?.c}>{text}</Tag>;
};
const netText = (v: Cents | null) => {
  if (v === null) return <Text type="secondary">—</Text>;
  const neg = BigInt(v) < 0n;
  return <Text type={neg ? 'danger' : undefined} style={{ fontVariantNumeric: 'tabular-nums' }}>{neg ? '' : '+'}{fmtUsd(v)}</Text>;
};
const POS = ['正一', '正二', '正三', '正四', '正五', '正六'];
// 最坏开法只列真的要赔钱的那几位(补位号不列):押了正码特的号带位置,只押了正码的号不分位置。
const hitsText = (hits: NormalHit[]) =>
  hits.map((h) => (BigInt(h.zhengmateCents) > 0n ? `${POS[h.position - 1]} ${n2(h.number)}` : n2(h.number))).join(' · ');
const capText = (r: OptionRow | null) => (r ? `${r.optionLabel} · ${pct(r.capUsedBps)}` : '不限');

// ── 取数 ──────────────────────────────────────────────────────────────────
function useExposure() {
  const [data, setData] = useState<ExposureData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  // 正在看的期次记在 ref:刷新按它取数、不重套默认规则(PRD §3.1「刷新锁定当前期次」)。
  const selected = useRef<string | null>(null);

  const load = useCallback(async (drawId?: string | null) => {
    if (drawId !== undefined) selected.current = drawId;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ view: 'exposure' });
      if (selected.current) qs.set('drawId', selected.current);
      const j = await fetch(`/api/admin/lottery/reports?${qs}`).then((r) => r.json());
      if (!j?.ok) throw new Error(j?.error || '取数失败');
      const d = j.data as ExposureData;
      selected.current = d.draw?.id ?? d.unavailable?.drawId ?? null;
      setData(d);
      setError(null);
      setRefreshKey((k) => k + 1);
    } catch (e) {
      // 失败**不许**落成空态:保留上次数据,状态条标「刷新失败」;第一次就失败则整页显示错误 + 重试。
      setError(e instanceof Error ? e.message : '取数失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // 在售期 + 标签页可见时每 60 秒自动刷新;看已封盘期不刷新(注单不会再变)。
  const status = data?.draw?.status;
  useEffect(() => {
    if (status !== 'OPEN') return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, AUTO_REFRESH_MS);
    return () => clearInterval(t);
  }, [status, load]);

  return { data, error, loading, refreshKey, load };
}

function Countdown({ closeAt }: { closeAt: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (now === null) return null;
  const left = Math.max(0, Math.floor((new Date(closeAt).getTime() - now) / 1000));
  if (left === 0) return <Text type="warning">已到封盘时间</Text>;
  const h = Math.floor(left / 3600); const m = Math.floor((left % 3600) / 60); const s = left % 60;
  return <Text>距封盘 <span style={{ fontVariantNumeric: 'tabular-nums' }}>{n2(h)}:{n2(m)}:{n2(s)}</span></Text>;
}

// ── 页面 ──────────────────────────────────────────────────────────────────
export function ExposureBoard() {
  const t = useAdminTime();
  const { data, error, loading, refreshKey, load } = useExposure();

  const header = (
    <AdminPageHeader
      title="盘中敞口看板"
      desc="当前这一期,每一类玩法开出最坏结果时要赔多少、风险集中在哪一项。只读,处理请到对应页面。"
    />
  );

  if (!data) {
    return (
      <>
        {header}
        {error ? (
          <Alert type="error" showIcon message="敞口看板取数失败" description={error}
            action={<Button onClick={() => void load()} loading={loading}>重试</Button>} />
        ) : <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>}
      </>
    );
  }

  const d = data.draw;
  const pendingClosed = data.draws.filter((x) => x.status === 'CLOSED' && x.id !== d?.id);
  const openDraw = data.draws.find((x) => x.status === 'OPEN');

  const drawPicker = data.draws.length > 0 ? (
    <Select
      style={{ width: 240 }}
      // 看的那期已不可看(已录号 / 作废)时不选中任何项:它已不在清单里,antd 会留着旧标签「已封盘待开奖」,与正文矛盾(实机撞到)
      value={d?.id}
      onChange={(v) => void load(v)}
      options={data.draws.map((x) => ({ value: x.id, label: `${x.issue} · ${x.status === 'OPEN' ? '在售' : '已封盘待开奖'}` }))}
      placeholder="选择期次"
    />
  ) : null;

  const stamp = (
    <Text type={error ? 'danger' : 'secondary'}>
      {error ? '刷新失败 · ' : ''}数据截至 {t.time(data.computedAt)}
    </Text>
  );

  return (
    <>
      {header}
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {/* 提示条:常驻、不可关闭 —— 关掉之后再出现新的封盘期没有任何信号 */}
        {d?.status === 'OPEN' && pendingClosed.length > 0 && (
          <Alert type="warning" showIcon
            message={`另有 ${pendingClosed.length} 期已封盘待开奖(敞口已锁定)`}
            action={<Button size="small" onClick={() => void load(pendingClosed[0].id)}>切换到 {pendingClosed[0].issue}</Button>} />
        )}
        {d?.status === 'CLOSED' && openDraw && (
          <Alert type="info" showIcon
            message={`本期已封盘;当前在售期 ${openDraw.issue}`}
            action={<Button size="small" onClick={() => void load(openDraw.id)}>切换</Button>} />
        )}

        <Card size="small">
          <Space wrap size={[16, 8]} style={{ width: '100%', justifyContent: 'space-between' }}>
            <Space wrap size={[16, 8]}>
              {drawPicker}
              {d && statusTag(d.status)}
              {d?.status === 'OPEN' && <Countdown closeAt={d.closeAt} />}
              {d && <Text>本期总注额 <b>{fmtUsd(data.totalStakeCents ?? '0')}</b></Text>}
              {d && <Text type="secondary">{d.betCount} 注 · {d.bettors} 人</Text>}
            </Space>
            <Space>
              {stamp}
              <Button onClick={() => void load()} loading={loading}>刷新</Button>
            </Space>
          </Space>
        </Card>

        {data.unavailable ? (
          <Card>
            <AdminEmpty
              text={`${data.unavailable.issue ? `第 ${data.unavailable.issue} 期:` : ''}${data.unavailable.message}`}
              action={data.defaultDrawId ? () => void load(data.defaultDrawId) : undefined}
              actionLabel="切换到默认期次"
            />
          </Card>
        ) : !d ? (
          <Card><AdminEmpty text="当前没有在售或已封盘待开奖的期次 —— 到「期次管理」建期并开盘后,这里显示盘中敞口" /></Card>
        ) : (
          <BoardBody key={d.id} data={data} drawId={d.id} drawStatus={d.status} refreshKey={refreshKey} />
        )}
      </Space>
    </>
  );
}

function BoardBody({ data, drawId, drawStatus, refreshKey }: { data: ExposureData; drawId: string; drawStatus: string; refreshKey: number }) {
  const families = data.families ?? [];
  const famCols: ColumnsType<FamilySummary> = [
    { title: '玩法族', dataIndex: 'label', width: COL.tag },
    {
      title: '注额 / 占本期', dataIndex: 'stakeCents', width: 170, align: 'right',
      render: (v: Cents, r) => <span>{usdCell(v)}<Text type="secondary" style={{ fontSize: 12 }}>{pct(r.shareBps)}</Text></span>,
    },
    {
      title: '最坏赔付', dataIndex: 'worstPayoutCents', width: COL.money, align: 'right',
      render: (v: Cents | null, r) => (r.family === 'combo'
        ? <Tooltip title="组合太多,不计算最坏情况 —— 看下方「组合族」页签的最危险组合排行"><Text type="secondary">不计算</Text></Tooltip>
        : usdCell(v)),
    },
    { title: '最坏净额(未扣返水)', dataIndex: 'worstNetCents', width: 170, align: 'right', render: (v: Cents | null) => netText(v) },
    {
      title: '最怕开出', key: 'worstDraw', width: 220,
      render: (_: unknown, r) => {
        if (r.worstSpecial !== null) return <span>特码 <b>{n2(r.worstSpecial)}</b></span>;
        if (r.worstNormals && r.worstNormals.length > 0) return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{hitsText(r.worstNormals)}</span>;
        return <Text type="secondary">—</Text>;
      },
    },
    {
      title: '最危险一项(按最高赔付)', key: 'topItem', width: COL_TEXT, ellipsis: true,
      render: (_: unknown, r) => (r.topItem ? <span>{r.topItem.optionLabel} · {fmtUsd(r.topItem.maxPayoutCents)}</span> : <Text type="secondary">—</Text>),
    },
    { title: '上限使用最高的一项', key: 'topCap', width: COL_TEXT, ellipsis: true, render: (_: unknown, r) => capText(r.topCapItem) },
  ];
  const famScrollX = 120 + 170 + 130 + 170 + 220 + 240 + 240;

  return (
    <>
      <Card title="玩法族概览" size="small">
        <Table rowKey="family" size="middle" columns={famCols} dataSource={families} pagination={false} scroll={{ x: famScrollX }}
          locale={{ emptyText: <AdminEmpty text="本期还没有注单 —— 有人下注后这里按玩法族汇总" /> }} />
        <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
          三族的最坏情况不会同时发生,不能相加。净额 = 该族注额 − 该结果下该族赔付,未扣返水 / 返佣。
        </Text>
      </Card>

      <AlertsCard alerts={data.alerts ?? []} />

      <Card>
        <Tabs
          items={[
            { key: 'special', label: '特码族', children: <SpecialTab data={data} /> },
            { key: 'normal', label: '正码族', children: <NormalTab data={data} /> },
            { key: 'combo', label: '组合族', children: <ComboTab data={data} /> },
            { key: 'all', label: '全部投注项', children: <AllOptionsTab drawId={drawId} drawStatus={drawStatus} refreshKey={refreshKey} /> },
          ]}
        />
      </Card>
    </>
  );
}

const KIND_LABEL: Record<AlertKind, string> = { capNearFull: '上限将满', concentrated: '单人集中', surge: '封盘前突增' };

function AlertsCard({ alerts }: { alerts: ExposureAlertRow[] }) {
  const cols: ColumnsType<ExposureAlertRow> = [
    { title: '预警', dataIndex: 'kinds', width: 220, render: (ks: AlertKind[]) => <Space size={4} wrap>{ks.map((k) => <Tag key={k} color="red">{KIND_LABEL[k]}</Tag>)}</Space> },
    { title: '投注项', dataIndex: 'optionLabel', width: COL_NAME, ellipsis: true },
    { title: '最高赔付', dataIndex: 'maxPayoutCents', width: COL.money, align: 'right', render: (v: Cents) => usdCell(v) },
    {
      title: '详情', key: 'detail', width: 320,
      render: (_: unknown, r) => (
        <Space direction="vertical" size={0}>
          {r.kinds.includes('capNearFull') && <span>上限已用 {pct(r.capUsedBps)} · 还剩 {fmtUsd(r.capRemainCents)}</span>}
          {r.kinds.includes('concentrated') && <span>玩家 {r.topUsername} 占 {pct(r.topShareBps)}</span>}
          {r.kinds.includes('surge') && <span>最近 10 分钟 {fmtUsd(r.recentStakeCents)}</span>}
        </Space>
      ),
    },
    {
      title: '去处理', key: 'go', width: 200,
      render: (_: unknown, r) => (
        <Space direction="vertical" size={0}>
          {r.kinds.includes('capNearFull') && <span>单选项上限在 <Link href={`${ADMIN_PREFIX.tenant}/lottery-config`}>六合彩配置</Link> 里设置</span>}
          {r.kinds.includes('surge') && <span>需要时到 <Link href={`${ADMIN_PREFIX.tenant}/lottery-draws`}>期次管理</Link> 封盘</span>}
          {r.kinds.length === 1 && r.kinds[0] === 'concentrated' && <Text type="secondary">—</Text>}
        </Space>
      ),
    },
  ];
  return (
    <Card title={`预警${alerts.length > 0 ? `(${alerts.length})` : ''}`} size="small">
      {alerts.length === 0 ? (
        <Text type="secondary">当前没有需要处理的项</Text>
      ) : (
        <Table rowKey={(r) => `${r.play}|${r.option}`} size="middle" columns={cols} dataSource={alerts}
          pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }} scroll={{ x: 220 + 180 + 130 + 320 + 200 }}
          locale={{ emptyText: <AdminEmpty text="当前没有需要处理的项" /> }} />
      )}
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
        重大项 = 这一项中了本期整体就亏钱(最高赔付 ≥ 本期总注额)。单人集中、封盘前突增只看重大项;上限将满看已用 80% 以上。
      </Text>
    </Card>
  );
}

function HeatGrid({ children }: { children: React.ReactNode }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(42px, 1fr))', gap: 6 }}>{children}</div>;
}

function SpecialTab({ data }: { data: ExposureData }) {
  const sp = data.special;
  const [play, setPlay] = useState<string>('all');
  if (!sp || sp.stakeCents === '0') return <AdminEmpty text="本期还没有特码族的注单 —— 有人押特码 / 两面 / 特肖 / 头尾 / 五行 / 色波 / 半波后,这里显示开出各号时的庄家净额" />;
  const cur = play === 'all' ? sp.heat : (sp.byPlay.find((p) => p.play === play)?.heat ?? sp.heat);
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Segmented
        value={play}
        onChange={(v) => setPlay(String(v))}
        options={[{ label: '全族合计', value: 'all' }, ...sp.byPlay.map((p) => ({ label: p.label, value: p.play }))]}
      />
      <Text type="secondary">格内是开出该特码时{play === 'all' ? '特码族' : '这个玩法'}的庄家净额:绿 = 赚、红 = 亏(未扣返水)。</Text>
      <HeatGrid>
        {cur.map((h) => <HeatCell key={h.special} n={h.special} netCents={h.netCents} payoutCents={h.payoutCents} />)}
      </HeatGrid>
      {play === 'all' && sp.worstNumbers.length > 0 && (
        <Text>最怕开出:{sp.worstNumbers.map((h) => <Tag key={h.special} color={BigInt(h.netCents) < 0n ? 'red' : 'default'}>{n2(h.special)} {fmtUsd(h.netCents)}</Tag>)}</Text>
      )}
    </Space>
  );
}

function NormalTab({ data }: { data: ExposureData }) {
  const nm = data.normal;
  const [pos, setPos] = useState(0);
  if (!nm || nm.stakeCents === '0') return <AdminEmpty text="本期还没有正码 / 正码特的注单 —— 有人下注后,这里显示各号开在正码里要赔多少" />;
  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {nm.worst && (
        <Alert type={BigInt(nm.worst.netCents) < 0n ? 'error' : 'success'} showIcon
          message={<span>正码族最怕开出:{hitsText(nm.worst.hits)}(其余正码开什么都不赔)</span>}
          description={<span>这样开要赔 {fmtUsd(nm.worst.payoutCents)},正码族净额 {netText(nm.worst.netCents)}(精确值,未扣返水)</span>} />
      )}
      <div>
        <Typography.Title level={5} style={{ marginTop: 0 }}>正码:开在任一正码位要赔多少</Typography.Title>
        <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>格内是赔付,不是净额 —— 单个正码号没有独立的净额。</Text>
        <HeatGrid>
          {nm.zhengma.map((p, i) => <HeatCell key={i} mode="payout" label={`正码 ${n2(i + 1)}`} n={i + 1} netCents="0" payoutCents={p} />)}
        </HeatGrid>
      </div>
      <div>
        <Typography.Title level={5} style={{ marginTop: 0 }}>正码特:开在指定位置要赔多少</Typography.Title>
        <Segmented value={pos} onChange={(v) => setPos(Number(v))} options={POS.map((l, i) => ({ label: l, value: i }))} style={{ marginBottom: 8 }} />
        <HeatGrid>
          {nm.zhengmate[pos].map((p, i) => <HeatCell key={i} mode="payout" label={`正码特 ${POS[pos]} ${n2(i + 1)}`} n={i + 1} netCents="0" payoutCents={p} />)}
        </HeatGrid>
      </div>
    </Space>
  );
}

function ComboTab({ data }: { data: ExposureData }) {
  const cb = data.combo;
  const cols: ColumnsType<OptionRow> = [
    { title: '玩法', dataIndex: 'playLabel', width: COL.tag },
    { title: '组合', dataIndex: 'optionLabel', width: 220, ellipsis: true },
    { title: '注额', dataIndex: 'stakeCents', width: COL.money, align: 'right', render: (v: Cents) => usdCell(v) },
    { title: '最高赔付', dataIndex: 'maxPayoutCents', width: COL.money, align: 'right', render: (v: Cents) => usdCell(v) },
    { title: '上限使用', dataIndex: 'capUsedBps', width: COL.money, align: 'right', render: (bps: number, r) => (r.capCents === '0' ? <Text type="secondary">不限</Text> : pct(bps)) },
  ];
  if (!cb || cb.count === 0) return <AdminEmpty text="本期还没有连码 / 连肖 / 连尾的注单 —— 有人下注后,这里按最高赔付列出最危险的组合" />;
  return (
    <>
      <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>组合族不计算最坏情况(组合太多),这里按最高赔付列出前 {cb.top.length} 个。三中二按中三档算。</Text>
      <Table rowKey={(r) => `${r.play}|${r.option}`} size="middle" columns={cols} dataSource={cb.top} pagination={false} scroll={{ x: 120 + 220 + 130 * 3 }}
        locale={{ emptyText: <AdminEmpty text="本期还没有组合族的注单" /> }} />
      <Text type="secondary" style={{ display: 'block', marginTop: 8 }}>共 {cb.count} 个组合有注,完整列表见「全部投注项」。</Text>
    </>
  );
}

function AllOptionsTab({ drawId, drawStatus, refreshKey }: { drawId: string; drawStatus: string; refreshKey: number }) {
  const t = useAdminTime();
  const { state: page, setState: setPage } = useServerPage();
  // 页码记在 ref、每次渲染同步:取数回来写总数会换一个新的 page 对象,load 若依赖 page 就会无限重取。
  const pageRef = useRef<ServerPageState>(page);
  pageRef.current = page;
  const [family, setFamily] = useState<string>('');
  const [play, setPlay] = useState<string>('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'maxPayout' | 'stake'>('maxPayout');
  const [rows, setRows] = useState<OptionRow[]>([]);
  const [computedAt, setComputedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ view: 'exposure-options', drawId, page: String(pageRef.current.page), pageSize: String(pageRef.current.pageSize), sort });
      if (family) qs.set('family', family);
      if (play) qs.set('play', play);
      if (q.trim()) qs.set('q', q.trim());
      const j = await fetch(`/api/admin/lottery/reports?${qs}`).then((r) => r.json());
      if (!j?.ok) throw new Error(j?.error || '取数失败');
      if (j.data.unavailable) throw new Error(j.data.unavailable.message);
      setRows(j.data.rows);
      setComputedAt(j.data.computedAt);
      setPage((s) => ({ ...s, total: j.data.total }));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '取数失败');
    } finally {
      setLoading(false);
    }
  }, [drawId, family, play, q, sort, setPage]);

  // refreshKey:页面上半部分每刷新一次,这张表跟着取一次(两次取数各自标「数据截至」)。
  useEffect(() => { void load(); }, [load, refreshKey, page.page, page.pageSize]);

  const toFirst = () => setPage((s) => ({ ...s, page: 1 }));
  const playOptions = PLAYS.filter((p) => !family || p.family === family).map((p) => ({ value: p.code, label: p.label }));

  const cols: ColumnsType<OptionRow> = [
    { title: '玩法族', dataIndex: 'family', width: COL.tag, render: (f: PlayFamily) => PLAY_FAMILY_LABEL[f] },
    { title: '玩法', dataIndex: 'playLabel', width: COL.tag },
    { title: '选项', dataIndex: 'optionLabel', width: COL_NAME, ellipsis: true },
    { title: '注额', dataIndex: 'stakeCents', width: COL.money, align: 'right', render: (v: Cents) => usdCell(v) },
    { title: '最高赔付', dataIndex: 'maxPayoutCents', width: COL.money, align: 'right', render: (v: Cents) => usdCell(v) },
    {
      title: '上限使用', dataIndex: 'capUsedBps', width: COL.money, align: 'right',
      render: (bps: number, r) => (r.capCents === '0' ? <Text type="secondary">不限</Text> : <Tag color={bps >= 8000 ? 'red' : bps >= 5000 ? 'orange' : 'default'}>{pct(bps)}</Tag>),
    },
    { title: '下注人数', dataIndex: 'bettors', width: COL.num, align: 'right' },
  ];

  return (
    <>
      <FilterBar onRefresh={load} refreshing={loading}>
        <Select style={{ width: 130 }} value={family} onChange={(v) => { setFamily(v); setPlay(''); toFirst(); }}
          options={[{ value: '', label: '全部族' }, ...(['special', 'normal', 'combo'] as PlayFamily[]).map((f) => ({ value: f, label: PLAY_FAMILY_LABEL[f] }))]} />
        <Select style={{ width: 130 }} value={play} onChange={(v) => { setPlay(v); toFirst(); }} options={[{ value: '', label: '全部玩法' }, ...playOptions]} />
        <Select style={{ width: 130 }} value={sort} onChange={(v) => { setSort(v); toFirst(); }}
          options={[{ value: 'maxPayout', label: '按最高赔付' }, { value: 'stake', label: '按注额' }]} />
        <Input.Search style={{ width: 320 }} allowClear placeholder="搜选项,如 07、马、三中二" onSearch={(v) => { setQ(v); toFirst(); }} />
        {computedAt && <Text type="secondary">数据截至 {t.time(computedAt)}</Text>}
      </FilterBar>
      {error && <Alert type="error" showIcon style={{ marginBottom: 12 }} message={`取数失败:${error}`} action={<Button size="small" onClick={() => void load()}>重试</Button>} />}
      <AdminTable<OptionRow>
        ghost
        rowKey={(r) => `${r.play}|${r.option}`}
        columns={cols}
        dataSource={rows}
        loading={loading}
        scroll={{ x: 120 + 120 + 180 + 130 * 3 + 90 }}
        pagination={{ ...serverPagination(page, (p, pageSize) => setPage((s) => ({ ...s, page: p, pageSize }))), showTotal: (n: number) => `共 ${n} 项` }}
        locale={{ emptyText: <AdminEmpty text={drawStatus === 'OPEN' ? '没有符合条件的投注项 —— 换个筛选,或等有人下注' : '没有符合条件的投注项'} /> }}
      />
    </>
  );
}
