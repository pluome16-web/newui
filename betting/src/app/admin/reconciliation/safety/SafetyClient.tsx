'use client';
import { useCallback, useState, type ReactNode } from 'react';
import { Alert, Button, Card, Col, Descriptions, Row, Space, Statistic, Table, Tag, Tooltip, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { COL, COL_BRIEF, COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';
import { AdminPageHeader, AdminEmpty, AdminBlockErrorBoundary, SnapshotAt, AuditTag } from '@/components/admin';
import { formatUsd } from '@/lib/money';
import { LEDGER_AUDIT_PERIOD_MS, SOLVENCY_CHECK_PERIOD_MS } from '@/lib/reconciliationPeriods';
import { solvencyLevelLabel } from '@/lib/solvencySpec';
import { OUTCOME_TEXT, SHEET_OUTCOMES } from '@/lib/reconBalanceSheetViewSpec';
import {
  SAFETY_API_PATH, SAFETY_DETAIL_LIMIT, SOLVENCY_ASSET_NOTE, LEDGER_AUDIT_TAG, solvencyLevelTagColor,
  type CrossTenantRow, type DriftRow, type DuplicateRow, type FrozenLineView, type LedgerCategoryView,
  type SafetyPageData, type SolvencySnapshotView, type UnbalancedRow,
} from '@/lib/reconSafetyViewSpec';

const { Text, Paragraph } = Typography;

// 「资金安全」页(T6,PRD 2026-09-22-reconciliation-system §5.1;战役「对账优化」T28)。回答运营三个问题:
// **付不付得出钱 · 账本自洽吗 · 账实相符吗**。只读:偿付读每天一轮的快照(与平台偿付页同一份),
// 账本四类读差错单计数 + 实时明细,单据↔凭证闭合与资产端账实相符只给计数与深链(明细在差错台 / 余额调节页,不画第二份)。
// 从旧「对账管理」页的「偿付与账本」卡搬来(不复制,旧页那张卡已删,只留一行跳转提示)。

type LoadState = { kind: 'ready'; data: SafetyPageData } | { kind: 'error'; reason: string; data: SafetyPageData };

const mono = { fontFamily: 'monospace' } as const;
const dash = <Text type="secondary">—</Text>;
const money = (v: string | null | undefined) => (v != null ? <span style={mono}>{formatUsd(v)}</span> : dash);
const shortId = (v: string) => <Text copyable={{ text: v }} style={{ ...mono, fontSize: 12 }}>{v.length > 12 ? `${v.slice(0, 10)}…` : v}</Text>;

export function SafetyClient({ initial }: { initial: SafetyPageData }) {
  const [state, setState] = useState<LoadState>({ kind: 'ready', data: initial });
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(SAFETY_API_PATH);
      const json = await res.json() as { ok: boolean; data?: SafetyPageData; error?: string };
      setState((s) => (json.ok && json.data ? { kind: 'ready', data: json.data } : { kind: 'error', reason: json.error ?? '刷新失败', data: s.data }));
    } catch {
      setState((s) => ({ kind: 'error', reason: '网络错误,请重试', data: s.data }));
    } finally {
      setLoading(false);
    }
  }, []);
  const d = state.data;

  return (
    <div>
      <AdminPageHeader
        title="资金安全"
        desc="付不付得出钱 · 账本自洽吗 · 账实相符吗。偿付与账本读每天一轮的核对结果(不现算),与平台看到的是同一份;对不上的那几笔去差错台处理。"
        extra={<Button onClick={load} loading={loading}>刷新</Button>}
      />
      {state.kind === 'error' && (
        <Alert type="error" showIcon style={{ marginBottom: 16 }} message="刷新失败,下面仍是上一次取到的数" description={state.reason} />
      )}
      <Attention d={d} />
      <AdminBlockErrorBoundary label="偿付能力">
        <SolvencyCard s={d.solvency} />
      </AdminBlockErrorBoundary>
      <AdminBlockErrorBoundary label="账本自洽">
        <LedgerCard ledger={d.ledger} />
      </AdminBlockErrorBoundary>
      <AdminBlockErrorBoundary label="单据与凭证 · 资产端账实">
        <Row gutter={16}>
          <Col xs={24} xl={12}><LinkClosureCard v={d.linkClosure} /></Col>
          <Col xs={24} xl={12}><AssetMatchCard v={d.assetMatch} /></Col>
        </Row>
      </AdminBlockErrorBoundary>
    </div>
  );
}

// ── 需要关注 ──────────────────────────────────────────────────────────────────

function Attention({ d }: { d: SafetyPageData }) {
  const s = d.solvency;
  const ledgerOpen = d.ledger.categories.filter((c) => c.count > 0);
  const items: ReactNode[] = [];
  // 资不抵债与账本对不上并列最重:一个是"钱不在",一个是"账不对"。
  if (s?.level === 'insolvent') items.push(<li key="insolvent">🔴 {s.detail}</li>);
  if (d.ledger.audit?.level === 'critical') items.push(<li key="audit">🔴 {d.ledger.audit.detail}</li>);
  // 「核对压根没跑」和「核对跑出问题」都要说:没有已知地址时偿付核对整条不生效,而判定层刻意不报警。
  if (s?.unverifiedReason === 'no_known_addresses') items.push(<li key="nokey">偿付能力核对当前<b>不生效</b> —— {s.detail}</li>);
  if (s?.unverifiedReason === 'fiat_deposits' || s?.unverifiedReason === 'partial_chains') items.push(<li key="uv">{s.detail}</li>);
  for (const c of ledgerOpen) items.push(<li key={c.kind}>账本:{c.label} {c.count} 条未关闭 —— <a href={c.deepLink}>去差错台</a></li>);
  if (d.linkClosure.openCount > 0) items.push(<li key="d20">单据↔凭证断链 {d.linkClosure.openCount} 张未关闭 —— <a href={d.linkClosure.deepLink}>去差错台</a></li>);
  if (d.assetMatch.counts.UNBALANCED > 0) items.push(<li key="d22">{d.assetMatch.latestDay} 有 {d.assetMatch.counts.UNBALANCED} 个通道余额调节不平 —— <a href={d.assetMatch.outcomeLinks.UNBALANCED}>去余额调节</a></li>);
  if (items.length === 0) return null;
  const severe = s?.level === 'insolvent' || d.ledger.audit?.level === 'critical' || ledgerOpen.length > 0
    || d.linkClosure.openCount > 0 || d.assetMatch.counts.UNBALANCED > 0;
  return (
    <Alert type={severe ? 'warning' : 'info'} showIcon style={{ marginBottom: 16 }} message="需要关注"
      description={<ul style={{ margin: 0, paddingLeft: 18 }}>{items}</ul>} />
  );
}

// ── ① 偿付能力 ────────────────────────────────────────────────────────────────

const FROZEN_COLUMNS: ColumnsType<FrozenLineView> = [
  { title: '链', dataIndex: 'networkLabel', width: COL.chain },
  { title: '地址', dataIndex: 'addressShort', width: COL.shortId, render: (v: string) => <span style={{ ...mono, fontSize: 12 }}>{v}</span> },
  { title: '代币', dataIndex: 'symbol', width: COL.tag },
  { title: '冻结金额', dataIndex: 'usd', width: COL.money, align: 'right', render: (v: string | null) => money(v) },
];

function SolvencyCard({ s }: { s: SolvencySnapshotView | null }) {
  if (!s) {
    // 快照缺失 ≠ 0:还没核对过时不给任何金额,免得「$0」被读成「没钱了」或「不欠钱」。
    return (
      <Card title="偿付能力" style={{ marginBottom: 16 }}>
        <Alert type="info" showIcon message="还没核对过" description="偿付能力每天核对一轮;核对过一次之后,这里显示负债、可用资产、冻结资产与结论。" />
      </Card>
    );
  }
  const partial = s.failedNetworks.length > 0;
  const liabParts = [
    ['玩家余额', s.playerBalanceUsd], ['未决提现', s.pendingWithdrawalUsd],
    ['待领返佣', s.pendingReferralUsd], ['待领返水', s.pendingRebateUsd],
  ] as const;
  return (
    <Card
      title={<Space>偿付能力<Tag color={solvencyLevelTagColor(s.level, s.unverifiedReason)}>{solvencyLevelLabel(s.level, s.unverifiedReason)}</Tag></Space>}
      extra={<SnapshotAt label="截至" at={s.at} periodMs={SOLVENCY_CHECK_PERIOD_MS} />}
      style={{ marginBottom: 16 }}
    >
      <Row gutter={32} wrap>
        <Col>
          <Statistic title="欠玩家(负债)" value={s.liabilitiesUsd != null ? formatUsd(s.liabilitiesUsd) : '—'} />
        </Col>
        <Col>
          <Statistic
            title="可用链上资产(已扣冻结)"
            // 有链没查到时这个数是下界 —— 前面加 ≥;没有已知地址时是「—」,不显示 $0。
            value={s.assetsUsd != null ? `${partial ? '≥ ' : ''}${formatUsd(s.assetsUsd)}` : '—'}
          />
          {partial && <div><Text type="warning" style={{ fontSize: 12 }}>{s.failedNetworks.join('、')} 本轮没查到,这个数少算了它们</Text></div>}
        </Col>
        <Col>
          {/* 冻结资产单列:被发行方冻结、转不出去,不计入可用资产(PRD §3.15 · D-570 · D-576)。 */}
          <Statistic title="冻结资产" value={s.frozenUsd != null ? formatUsd(s.frozenUsd) : '—'} />
          <Text type="secondary" style={{ fontSize: 12 }}>不计入可用资产</Text>
        </Col>
        <Col>
          <Statistic title="或有负债(锁定奖金)" value={s.lockedBonusUsd != null ? formatUsd(s.lockedBonusUsd) : '—'} />
          <Text type="secondary" style={{ fontSize: 12 }}>完成流水才兑付,不参与判定</Text>
        </Col>
        {s.hasFiatDeposits && (
          <Col>
            <Statistic title="法币累计净入金" value={s.fiatNetDepositUsd != null ? formatUsd(s.fiatNetDepositUsd) : '—'} />
            <Text type="secondary" style={{ fontSize: 12 }}>仅供参考,不参与判定</Text>
          </Col>
        )}
      </Row>
      <Descriptions size="small" column={{ xs: 1, md: 2, xl: 4 }} style={{ marginTop: 16 }} title={<Text type="secondary" style={{ fontSize: 13, fontWeight: 'normal' }}>负债分项</Text>}>
        {liabParts.map(([k, v]) => <Descriptions.Item key={k} label={k}>{money(v)}</Descriptions.Item>)}
      </Descriptions>
      {liabParts.some(([, v]) => v == null) && (
        <Text type="secondary" style={{ fontSize: 12 }}>这条快照早于分项口径,只有合计;下一轮核对后会有分项。</Text>
      )}
      {/* 待归集含被冻结、仍在充值地址上的币,所以它可能大于可用资产(D-576)—— 不写「其中」。 */}
      {s.unsweptUsd != null && s.unsweptUsd !== '0.00' && (
        <div style={{ marginTop: 8 }}>
          <Text type="warning" style={{ fontSize: 12 }}>
            <Tooltip title="含被发行方冻结、仍在充值地址上的币,可能大于可用资产">
              <span style={{ borderBottom: '1px dashed currentColor', cursor: 'help' }}>充值地址上待归集 {formatUsd(s.unsweptUsd)}</span>
            </Tooltip>
            {' · '}<a href="/admin/sweep">按链明细 →</a>
          </Text>
        </div>
      )}
      <div style={{ marginTop: 12 }}>
        <Text strong>判定说明</Text>
        <Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>{s.detail || '—'}</Paragraph>
      </div>
      <div style={{ marginTop: 12 }}>
        <Text strong>冻结明细</Text>
        {s.frozenLines.length === 0
          ? <Text type="secondary">:没有被发行方冻结的币</Text>
          : (
            <Table<FrozenLineView>
              size="small" pagination={false} rowKey={(l) => `${l.network}|${l.addressShort}|${l.symbol}`}
              style={{ marginTop: 6, maxWidth: sumColumnWidths(FROZEN_COLUMNS) }}
              columns={FROZEN_COLUMNS} dataSource={s.frozenLines} scroll={{ x: sumColumnWidths(FROZEN_COLUMNS) }}
              locale={{ emptyText: <AdminEmpty text="没有被发行方冻结的币" /> }}
            />
          )}
      </div>
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 12 }}>{SOLVENCY_ASSET_NOTE}</Text>
    </Card>
  );
}

// ── ② 账本自洽 ────────────────────────────────────────────────────────────────

const DRIFT_COLUMNS: ColumnsType<DriftRow> = [
  { title: '账户', dataIndex: 'accountId', width: COL.shortId, render: (v: string) => shortId(v) },
  { title: '类型', dataIndex: 'type', width: COL.tag },
  { title: '币种', dataIndex: 'currency', width: COL.tag },
  { title: '玩家', dataIndex: 'userId', width: COL.shortId, render: (v: string | null) => (v ? shortId(v) : '—') },
  // 接口下发**美元小数串**(`fromMinorUnits` 的产物),渲染必须用 `formatUsd`(喂小数串),不许用 `fmtUsd`(喂分)。
  { title: '缓存余额', dataIndex: 'balanceUsd', width: COL.money, align: 'right', render: (v: string) => <span style={mono}>{formatUsd(v)}</span> },
  { title: '分录求和', dataIndex: 'postingsSumUsd', width: COL.money, align: 'right', render: (v: string) => <span style={mono}>{formatUsd(v)}</span> },
  { title: '差额', dataIndex: 'diffUsd', width: COL.money, align: 'right', render: (v: string) => <Text type="danger" style={mono}>{formatUsd(v)}</Text> },
];
const UNBALANCED_COLUMNS: ColumnsType<UnbalancedRow> = [
  { title: '凭证', dataIndex: 'entryId', width: COL.shortId, render: (v: string) => shortId(v) },
  // 一条凭证的腿理论上可能跨币种(这正是这条检查要防的形态之一),不猜单位、不换算美元。
  // 这一列由表头定宽(admin-design「有的列由表头定宽」):金额档 130 实机把这九个字折成两行,取名称档 180。
  { title: '各腿合计(最小单位)', dataIndex: 'sumMinor', width: COL_NAME, align: 'right', render: (v: string) => <Text type="danger" style={mono}>{v}</Text> },
];
const CROSS_COLUMNS: ColumnsType<CrossTenantRow> = [
  { title: '凭证', dataIndex: 'entryId', width: COL.shortId, render: (v: string) => shortId(v) },
  { title: '本租户是哪一方', dataIndex: 'side', width: COL_NAME, render: (v: CrossTenantRow['side']) => (v === 'own_entry' ? '本租户的凭证' : '本租户的账户被牵连') },
  {
    title: '本租户这一侧', key: 'mine', width: COL_BRIEF,
    // 只列本租户自己的事实:凭证方只知道牵连了几个外部租户;被牵连方只看自己的账户腿。对方租户的信息一个都不出。
    render: (_: unknown, r: CrossTenantRow) => (r.side === 'own_entry'
      ? <Text>牵连了 {r.foreignTenantCount ?? 0} 个外部租户的账户</Text>
      : <Space direction="vertical" size={0}>{r.legs.map((l) => (
        <Text key={l.accountId} style={{ fontSize: 12 }}>{shortId(l.accountId)} {l.accountType} · {l.accountCurrency} · <span style={mono}>{l.amountMinor}</span>(最小单位)</Text>
      ))}</Space>),
  },
];
const DUPLICATE_COLUMNS: ColumnsType<DuplicateRow> = [
  { title: '类型', dataIndex: 'type', width: COL.tag },
  { title: '币种', dataIndex: 'currency', width: COL.tag },
  { title: '重复的账户', dataIndex: 'accountIds', width: COL_BRIEF, render: (v: string[]) => <Space size={4} wrap>{v.map((id) => <span key={id}>{shortId(id)}</span>)}</Space> },
];

function LedgerCard({ ledger }: { ledger: SafetyPageData['ledger'] }) {
  const a = ledger.audit;
  return (
    <Card
      // 「账本自洽」整体标签走三态原语:核了 0 个对象时不许绿,改「无对象」。
      title={<Space>账本自洽<AuditTag level={a?.level} accountsChecked={a?.accountsChecked} mapping={LEDGER_AUDIT_TAG} /></Space>}
      extra={a ? <SnapshotAt label="核对于" at={a.ranAt} periodMs={LEDGER_AUDIT_PERIOD_MS} /> : <Text type="secondary" style={{ fontSize: 12 }}>每天核对一次</Text>}
      style={{ marginBottom: 16 }}
    >
      {a?.level === 'critical' && a.driftUsd && <Paragraph><Text type="danger">漂移差额合计 {formatUsd(a.driftUsd)}</Text></Paragraph>}
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        {ledger.categories.map((c) => <LedgerCategory key={c.kind} c={c} />)}
      </Space>
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 12 }}>
        每类标题的数字是本租户还没关闭的差错单张数(每条严重项一张,处置 = 转技术);下面的明细是打开页面时实时查的,最多列 {SAFETY_DETAIL_LIMIT} 条,
        可能与每天一轮的核对差一轮。事实源是分录:缓存余额对不上、凭证不相抵、跨租户、系统账户重复,都说明有绕过记账函数的写入。
      </Text>
    </Card>
  );
}

const DETAIL_EMPTY_TEXT = '实时查询没有查到 —— 可能已在上一轮核对后修复,以差错台为准';

function LedgerCategory({ c }: { c: LedgerCategoryView }) {
  const head = (
    <Space>
      <Text strong>{c.label}</Text>
      <Tag color={c.count > 0 ? 'red' : 'default'}>{c.count} 条</Tag>
      <a href={c.deepLink}>去差错台</a>
    </Space>
  );
  if (c.count === 0) return <div>{head}<Text type="secondary" style={{ marginLeft: 8 }}>没有未关闭的差错单</Text></div>;
  const note = c.rows.length < c.count
    ? <Text type="secondary" style={{ fontSize: 12 }}>实时查到 {c.rows.length} 条{c.rows.length === SAFETY_DETAIL_LIMIT ? `(最多列 ${SAFETY_DETAIL_LIMIT} 条)` : ',其余可能已在上一轮核对后修复'},完整清单以差错台为准</Text>
    : null;
  return (
    <div>
      {head}
      {note && <div>{note}</div>}
      <AdminBlockErrorBoundary label={`${c.label}明细`}>
        {c.kind === 'ledger_drifted_account' && (
          <Table<DriftRow> size="small" pagination={false} rowKey="accountId" style={{ marginTop: 6 }}
            columns={DRIFT_COLUMNS} dataSource={c.rows as DriftRow[]} scroll={{ x: sumColumnWidths(DRIFT_COLUMNS) }} locale={{ emptyText: <AdminEmpty text={DETAIL_EMPTY_TEXT} /> }} />
        )}
        {c.kind === 'ledger_unbalanced_entry' && (
          <Table<UnbalancedRow> size="small" pagination={false} rowKey="entryId" style={{ marginTop: 6, maxWidth: sumColumnWidths(UNBALANCED_COLUMNS) }}
            columns={UNBALANCED_COLUMNS} dataSource={c.rows as UnbalancedRow[]} scroll={{ x: sumColumnWidths(UNBALANCED_COLUMNS) }} locale={{ emptyText: <AdminEmpty text={DETAIL_EMPTY_TEXT} /> }} />
        )}
        {c.kind === 'ledger_cross_tenant_entry' && (
          <Table<CrossTenantRow> size="small" pagination={false} rowKey="entryId" style={{ marginTop: 6, maxWidth: sumColumnWidths(CROSS_COLUMNS) }}
            columns={CROSS_COLUMNS} dataSource={c.rows as CrossTenantRow[]} scroll={{ x: sumColumnWidths(CROSS_COLUMNS) }} locale={{ emptyText: <AdminEmpty text={DETAIL_EMPTY_TEXT} /> }} />
        )}
        {c.kind === 'ledger_duplicate_system_account' && (
          <Table<DuplicateRow> size="small" pagination={false} rowKey={(r) => `${r.type}|${r.currency}`} style={{ marginTop: 6, maxWidth: sumColumnWidths(DUPLICATE_COLUMNS) }}
            columns={DUPLICATE_COLUMNS} dataSource={c.rows as DuplicateRow[]} scroll={{ x: sumColumnWidths(DUPLICATE_COLUMNS) }} locale={{ emptyText: <AdminEmpty text={DETAIL_EMPTY_TEXT} /> }} />
        )}
      </AdminBlockErrorBoundary>
    </div>
  );
}

// ── ③ 单据↔凭证闭合(D20)· ④ 资产端账实相符(D22):只给计数 + 深链 ─────────────────

/** 宽屏下两卡并排,内容多少不同(一张有空态插图)—— 撑满栅格列的高度,两卡底边对齐(实机 1920 px 看到高低不齐)。 */
const SIDE_BY_SIDE_CARD = { marginBottom: 16, height: 'calc(100% - 16px)' } as const;

function LinkClosureCard({ v }: { v: SafetyPageData['linkClosure'] }) {
  const { token } = theme.useToken();
  return (
    <Card title="单据↔凭证闭合" style={SIDE_BY_SIDE_CARD} extra={<a href={v.deepLink}>去差错台</a>}>
      <Statistic title="断链未关闭(张)" value={v.openCount} valueStyle={v.openCount > 0 ? { color: token.colorError } : undefined} />
      <Text type="secondary" style={{ fontSize: 12 }}>
        已入账的充值 / 已出款的提现必须有对应的记账凭证;对不上的由加密 / 法币对账逐笔建单,明细在差错台与两个渠道对账页。
      </Text>
    </Card>
  );
}

function AssetMatchCard({ v }: { v: SafetyPageData['assetMatch'] }) {
  return (
    <Card title="资产端账实相符" style={SIDE_BY_SIDE_CARD} extra={<a href={v.deepLink}>去余额调节</a>}>
      {v.latestDay === null
        ? <AdminEmpty text="还没有调节表 —— 定时任务每小时按通道算一次,第一张出来后这里显示最近一天的结论" />
        : (
          <>
            <Text type="secondary">{v.latestDay} 各通道余额调节结论</Text>
            <Row gutter={24} style={{ marginTop: 8 }}>
              {SHEET_OUTCOMES.map((o) => (
                <Col key={o}>
                  <a href={v.outcomeLinks[o]}><Statistic title={OUTCOME_TEXT[o]} value={v.counts[o]} suffix="个通道" /></a>
                </Col>
              ))}
            </Row>
            <Text type="secondary" style={{ fontSize: 12 }}>
              每个通道「账上应有 ⇔ 链上 / 通道实有」逐项调平;不平已建严重差错单,核不了是有数取不到。逐项明细在余额调节页。
            </Text>
          </>
        )}
    </Card>
  );
}
