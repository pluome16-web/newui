'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, AdminPageHeader, SnapshotAt, AuditTag } from '@/components/admin';
import { COL, COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';
import { formatUsd } from '@/lib/money';
import { SOLVENCY_CHECK_PERIOD_MS } from '@/lib/reconciliationPeriods';
import { solvencyLevelLabel, type SolvencyLevel, type SolvencyUnverifiedReason } from '@/lib/solvencySpec';

const { Text, Paragraph } = Typography;

// 平台侧的跨租户偿付能力总览(2026-09-01 资金板块盘点 F3)。
//
// 补的缺口:偿付能力核对是**全平台逐租户跑**的,结果却只有租户自己的对账页看得到
// (那一页按隔离原则拒绝平台身份)。唯一的跨租户出口是一个**可选**的告警 webhook ——
// 没配就等于这个信号不存在,某个租户资不抵债时平台零感知。
//
// 这一页**不展示任何玩家级数据**,只回答「这个租户付不付得出钱」——
// 在平台托管形态下那是**平台自己的风险**。

interface FrozenLine { network: string; networkLabel: string; addressShort: string; symbol: string; usd: string | null }

interface Row {
  tenantId: string; slug: string; name: string;
  solvency: { level: SolvencyLevel; unverifiedReason: SolvencyUnverifiedReason | null; detail: string; at: string | null;
    /** 可用资产(已扣冻结,2026-09-28 起)。 */
    assetsUsd: string | null; liabilitiesUsd: string | null; unsweptUsd: string | null;
    /** 哪几条链本轮没查到(2026-09-02 #4)。非空 = 资产是**下界**,不是完整值。 */
    failedNetworks?: string[];
    // 分项(2026-09-28 T13b)。旧快照没有这些字段 → null,显示「—」。
    playerBalanceUsd?: string | null; pendingWithdrawalUsd?: string | null;
    pendingReferralUsd?: string | null; pendingRebateUsd?: string | null;
    lockedBonusUsd?: string | null; frozenUsd?: string | null; frozenLines?: FrozenLine[];
    hasFiatDeposits?: boolean | null; fiatNetDepositUsd?: string | null } | null;
  ledger: { level: string; detail: string; at: string | null; accountsChecked?: number | null } | null;
}

// 级别 → 颜色(2026-09-28 D-570)。文字走纯层 `solvencyLevelLabel`,与判定同一份词表。
// **「核不了」一律不许绿**:部分链没查到 = 橙(节点故障,要修);有法币入账 = 蓝(常态口径,链上看不到法币那半);
// 没有已知地址 = 灰(原 skipped,常态)。
function solvencyTagColor(level: SolvencyLevel, reason: SolvencyUnverifiedReason | null): string {
  if (level === 'ok') return 'green';
  if (level === 'insolvent') return 'red';
  if (reason === 'fiat_deposits') return 'blue';
  if (reason === 'no_known_addresses') return 'default';
  return 'orange';
}
const LEDGER_TAG: Record<string, { color: string; text: string }> = {
  ok: { color: 'green', text: '自洽' },
  warn: { color: 'orange', text: '需注意' },
  critical: { color: 'red', text: '有异常' },
};

const mono = { fontFamily: 'monospace' } as const;
const dash = <Text type="secondary">—</Text>;
const money = (v: string | null | undefined) => (v != null ? <span style={mono}>{formatUsd(v)}</span> : dash);

// 展开行:判定文案全文 + 冻结明细(链 / 地址缩写 / 代币 / 金额)+ 没查到的链。
const FROZEN_COLUMNS: ColumnsType<FrozenLine> = [
  { title: '链', dataIndex: 'networkLabel', width: COL.chain },
  { title: '地址', dataIndex: 'addressShort', width: COL.shortId, render: (v: string) => <span style={{ ...mono, fontSize: 12 }}>{v}</span> },
  { title: '代币', dataIndex: 'symbol', width: COL.tag },
  { title: '冻结金额', dataIndex: 'usd', width: COL.money, align: 'right', render: (v: string | null) => money(v) },
];

/** 两行列头:主词一行、补充说明一行小字(130 宽放不下「或有负债(锁定奖金)」,让它自己折行会断在括号中间)。 */
function HeadWithNote({ head, note }: { head: string; note: string }) {
  return <Space direction="vertical" size={0} style={{ lineHeight: 1.3 }}><span>{head}</span><Text type="secondary" style={{ fontSize: 12, fontWeight: 'normal' }}>{note}</Text></Space>;
}

function SolvencyDetail({ r }: { r: Row }) {
  const s = r.solvency;
  if (!s) return null;
  const lines = s.frozenLines ?? [];
  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      <div><Text strong>判定说明</Text><Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>{s.detail || '—'}</Paragraph></div>
      {(s.failedNetworks?.length ?? 0) > 0 && (
        <div><Text strong>本轮没查到的链</Text>:<Text type="warning">{s.failedNetworks?.join('、')}</Text>(可用资产少算了它们,是下界)</div>
      )}
      <div>
        <Text strong>冻结明细</Text>
        {lines.length === 0
          ? <Text type="secondary">:没有被发行方冻结的币</Text>
          : (
            <Table<FrozenLine>
              size="small" pagination={false} rowKey={(l) => `${l.network}|${l.addressShort}|${l.symbol}`}
              style={{ marginTop: 6, maxWidth: sumColumnWidths(FROZEN_COLUMNS) }}
              columns={FROZEN_COLUMNS} dataSource={lines} scroll={{ x: sumColumnWidths(FROZEN_COLUMNS) }}
              locale={{ emptyText: <AdminEmpty text="没有被发行方冻结的币" /> }}
            />
          )}
      </div>
    </Space>
  );
}

export function SolvencyOverviewClient() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/platform/solvency', { cache: 'no-store' });
      const json = await res.json();
      if (!json.ok) { message.error(json.error || '读取失败'); return; }
      setRows(json.data.tenants as Row[]);
    } catch {
      message.error('读取失败');
    } finally { setLoading(false); }
  }, [message]);

  useEffect(() => { void load(); }, [load]);

  const columns: ColumnsType<Row> = [
    // 租户列与展开列固定在左边:表格在 1350 / 1440 宽下要横滚,固定列让展开区(判定说明 / 冻结明细)
    // 按可见宽度排版(antd 只在有固定列时给展开区加 sticky 宽度),不然长文案要横拖才看得全。
    { title: '租户', dataIndex: 'slug', width: COL_NAME, fixed: 'left',
      render: (_, r) => <Space direction="vertical" size={0}>
        <Text strong>{r.name}</Text><Text type="secondary" style={{ fontSize: 12 }}>{r.slug}</Text>
      </Space> },
    { title: '结论', width: 170,
      render: (_, r) => {
        // **「还没核对过」与「核过了没问题」必须分得开** —— 显示成绿的会让平台
        // 以为已经核过,而那正是这一页要消灭的那种假绿。
        if (!r.solvency) return <Tag>还没核对过</Tag>;
        return <Tag color={solvencyTagColor(r.solvency.level, r.solvency.unverifiedReason)}>
          {solvencyLevelLabel(r.solvency.level, r.solvency.unverifiedReason)}
        </Tag>;
      } },
    { title: '负债合计', width: COL.money, align: 'right',
      // 悬停看四项(PRD §3.15:玩家余额 + 未决提现 + 待领返佣 + 待领返水)。旧快照没有分项时只显示合计。
      render: (_, r) => {
        const s = r.solvency;
        if (s?.liabilitiesUsd == null) return dash;
        const parts = [
          ['玩家余额', s.playerBalanceUsd], ['未决提现', s.pendingWithdrawalUsd],
          ['待领返佣', s.pendingReferralUsd], ['待领返水', s.pendingRebateUsd],
        ] as const;
        const tip = parts.every(([, v]) => v != null)
          ? <div>{parts.map(([k, v]) => <div key={k}>{k} {formatUsd(v ?? '0')}</div>)}</div>
          : '这条快照早于分项口径,只有合计';
        return <Tooltip title={tip}><span style={{ ...mono, borderBottom: '1px dashed currentColor', cursor: 'help' }}>{formatUsd(s.liabilitiesUsd)}</span></Tooltip>;
      } },
    { title: <HeadWithNote head="或有负债" note="锁定奖金" />, width: COL.money, align: 'right',
      render: (_, r) => money(r.solvency?.lockedBonusUsd) },
    { title: '可用资产', width: COL.money, align: 'right',
      // 已扣冻结(2026-09-28)。有链没查到时这个数是下界 —— 前面加 ≥。
      render: (_, r) => (r.solvency?.assetsUsd != null
        ? <span style={mono} title={(r.solvency.failedNetworks?.length ?? 0) > 0
            ? `${r.solvency.failedNetworks?.join('、')} 本轮没查到,这个数少算了它们` : undefined}>
            {(r.solvency.failedNetworks?.length ?? 0) > 0 ? '≥ ' : ''}{formatUsd(r.solvency.assetsUsd)}
          </span>
        : dash) },
    { title: '冻结资产', width: COL.money, align: 'right',
      render: (_, r) => (r.solvency?.frozenUsd != null && r.solvency.frozenUsd !== '0.00'
        ? <Text type="warning" style={mono}>{formatUsd(r.solvency.frozenUsd)}</Text>
        : r.solvency?.frozenUsd != null ? money(r.solvency.frozenUsd) : dash) },
    { title: <HeadWithNote head="法币累计净入金" note="仅供参考" />, width: COL.money, align: 'right',
      // 只在有过法币入账时有意义;不参与判定(D-570 ②)。
      render: (_, r) => (r.solvency?.hasFiatDeposits ? money(r.solvency.fiatNetDepositUsd) : dash) },
    { title: '待归集', width: COL.money, align: 'right',
      render: (_, r) => (r.solvency?.unsweptUsd != null && r.solvency.unsweptUsd !== '0.00'
        ? <Text type="warning" style={{ fontFamily: 'monospace' }}>{formatUsd(r.solvency.unsweptUsd)}</Text>
        : <Text type="secondary">—</Text>) },
    { title: '账本自洽', width: 110,
      // 三态标签原语(T17 #10):对象数为 0 的租户(刚开通、还没人注册)不许显示绿色
      // 「自洽」—— 那与"核过了都对"不是一回事,改「无对象」(灰)。
      render: (_, r) => <AuditTag level={r.ledger?.level} accountsChecked={r.ledger?.accountsChecked} mapping={LEDGER_TAG} /> },
    { title: '最后核对', width: 150,
      render: (_, r) => <SnapshotAt at={r.solvency?.at ?? null} periodMs={SOLVENCY_CHECK_PERIOD_MS} /> },
  ];
  // 第二个参数 = 展开列(`expandable.columnWidth`)。
  const scrollX = sumColumnWidths(columns, COL.select);

  const bad = rows.filter((r) => r.solvency?.level === 'insolvent' || r.ledger?.level === 'critical');

  return (
    <Card>
      <AdminPageHeader
        title="偿付能力总览"
        desc="每个租户付不付得出钱、账本自不自洽。只看资金安全,不含任何玩家数据。"
        extra={<Button onClick={load} loading={loading}>刷新</Button>}
      />
      {bad.length > 0 && (
        <Paragraph>
          <Text type="danger" strong>{bad.length} 个租户需要处理:</Text>
          <ul style={{ marginTop: 6, fontSize: 13 }}>
            {bad.map((r) => (
              <li key={r.tenantId}>
                <Text strong>{r.name}</Text> —— {r.solvency?.level === 'insolvent' ? r.solvency.detail : r.ledger?.detail}
              </li>
            ))}
          </ul>
        </Paragraph>
      )}
      <Table<Row>
        rowKey="tenantId" size="small" columns={columns} dataSource={rows}
        loading={loading} pagination={false} scroll={{ x: scrollX }}
        expandable={{
          columnWidth: COL.select, fixed: 'left',
          rowExpandable: (r) => r.solvency !== null,
          expandedRowRender: (r) => <SolvencyDetail r={r} />,
        }}
        locale={{ emptyText: <AdminEmpty text="还没有启用中的租户" /> }}
      />
      <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 12 }}>
        资产口径 = 国库地址(签名器自报 + 后台登记)<b>与真的收到过钱的充值地址</b>的链上稳定币余额,
        <b>被发行方冻结的那部分单列「冻结资产」、不计入可用资产</b>。
        负债 = 玩家余额 + 未决提现 + 待领返佣 + 待领返水(悬停「负债合计」看分项);锁定奖金是或有负债,不参与判定。
        有过法币入账的租户资产不足时判「核不了 · 有法币入账」,法币累计净入金仅供参考。
        「待归集」是还散在充值地址里的那部分(含被冻结的币)。核对每天一轮,点行首展开看判定说明与冻结明细;
        「还没核对过」与「核过了没问题」是两回事,不要把前者读成后者。
      </Paragraph>
    </Card>
  );
}
