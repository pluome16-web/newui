'use client';
import { AdminEmpty, AdminPageHeader, StatusTag, useAdminTime } from '@/components/admin';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Card, Collapse, Descriptions, Input, Modal, Segmented, Space, Statistic, Table, Tabs, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { SETTLEMENT_PROVIDERS, settlementProviderOf, type SettlementProviderKey } from '@/lib/providerSettlementSpec';
import { COL, COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';
import { EliteHubzSettlementPanel } from './EliteHubzSettlementPanel';
import { PendingRoundsPanel } from './PendingRoundsPanel';

const { Text, Paragraph } = Typography;

/** 某月的分租户成本分摊(接口 `?alloc=yyyy-MM`)。金额是「分」的字符串。 */
interface AllocRow { tenantId: string; name: string; slug: string; ggrCents: string; allocCents: string }
interface Alloc {
  period: string;
  tenants: AllocRow[];
  allocSumCents: string;
  periodTotalPayableCents: string | null;
  roundingDiffCents: string | null;
  gapCostCents: string | null;
  gapDays: { settleDate: string; oursGgrCents: string; costCents: string | null }[];
  insufficientReason?: string;
}

// 游戏方结算报表。**只读聚合 + 一个写操作**(月单状态标记)。
// 金额从接口拿到的是「分」的字符串(BigInt 安全序列化),展示时才转 —— 不在这里做金额运算。

interface DailyRow {
  id: string; settleDate: string;
  statementId: string | null; version: number; frozen: boolean;
  oursTurnoverCents: string; oursPayoutCents: string; oursGgrCents: string;
  oursBetCount: number; oursPlayerCount: number;
  theirTurnoverCents: string; theirPayoutCents: string; theirGgrCents: string; providerShareCents: string;
  orphanRefundCents: string; orphanRefundCount: number;
  unattributedCents: string; unattributedCount: number;
  lateRollbackCents: string; lateRollbackCount: number;
  diffFlag: 'CLEAN' | 'DIFF' | 'UNRESOLVABLE' | 'UNCHECKED';
  /** 这一天**曾**发生过几次冻结违约。红旗自愈时不清零 —— 曾被动过手脚是要留下的事实。 */
  tamperCount: number;
  resolvedAt: string | null; resolvedBy: string | null; resolveNote: string | null;
  pulledAt: string | null;
}
interface MonthlyRow {
  id: string; period: string;
  payableCents: string; providerShareCents: string; adjustmentsCents: string;
  // **可空,且 null ≠ 0**:null = 覆盖不全/缺费率,根本没复算出来。
  recomputedShareCents: string | null; ourPayableCents: string | null; ourAdjustmentCents: string;
  recomputeMeta: {
    coveredDays?: number; periodDays?: number; missingRateDays?: number; insufficientReason?: string | null;
    lateRollbackCount?: number;
    adjustmentMatch?: { matched: number; mismatched: { transactionId: string; reason: string }[];
      onlyOurs: string[]; onlyTheirs: string[]; manualCorrections: number; unknownTypes: number };
  } | null;
  status: 'DRAFT' | 'CONFIRMED' | 'PAID'; voucherRef: string | null;
  confirmNote: string | null; confirmedAt: string | null; paidAt: string | null;
  /** 实付金额。**可与应付不等**(汇款手续费/汇率/少付多付),null = 还没填。 */
  paidAmountCents: string | null;
  disputeState: 'NONE' | 'OPEN' | 'HOLD' | 'RESOLVED';
  disputeReason: string | null; disputeAt: string | null; disputeResolvedAt: string | null;
}
interface Data {
  daily: DailyRow[]; monthly: MonthlyRow[]; lastPulledAt: string | null; staleDays: number | null; overdueUnfrozen: string[];
  health?: {
    state: { fails: number; downSince: string | null; lastOkAt: string | null; lastError: string | null };
    healthAlert: string | null; gameSyncAlert: string | null;
    epochAlert: string | null; upstreamDisabled: string[];
  };
}

const usd = (cents: string | number | null | undefined) => {
  const n = BigInt(cents ?? 0);
  const neg = n < 0n; const abs = neg ? -n : n;
  return `${neg ? '-' : ''}$${(abs / 100n).toLocaleString()}.${String(abs % 100n).padStart(2, '0')}`;
};

// 对账状态(CLEAN/DIFF/UNRESOLVABLE/UNCHECKED)与结算状态(DRAFT/CONFIRMED/PAID)
// 都出自共享注册表 `STATUS_TAGS`,页面不再自备色表。
// 其中「未核对」**不是绿灯** —— 从未拉到对方单 = 根本没核对过,注册表里它是灰色,
// 与「相符」的绿色在视觉上明确分开。这条语义靠注册表保证,不靠各页自觉。

export function ProviderSettlementClient() {
  const T = useAdminTime();
  const { message, modal } = App.useApp();
  const [d, setD] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  // 当前看的是哪一家。回落判定与接口那边**同一个函数**(`settlementProviderOf`),
  // 各判一遍的形态是「页面显示 A 家、接口返回 B 家的数」。
  const [provider, setProvider] = useState<SettlementProviderKey>(() => settlementProviderOf('cryptogame'));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/admin/provider-settlement', { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error ?? '加载失败');
      setD(j.data ?? j);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { void load(); }, [load]);

  const mark = useCallback((period: string, status: 'CONFIRMED' | 'PAID') => {
    let voucher = '';
    let paidAmount = '';
    modal.confirm({
      title: status === 'CONFIRMED' ? `确认 ${period} 的对账结果?` : `标记 ${period} 已打款?`,
      content: (
        <div>
          <Paragraph type="secondary" style={{ marginBottom: 8 }}>
            {status === 'PAID'
              ? '打款是线下动作,这里只留痕。凭证号必填 —— 事后追责唯一能问的就是它。'
              : '表示我方已线下核对通过。状态只能前进,标了不能撤。'}
          </Paragraph>
          <Input placeholder={status === 'PAID' ? '打款凭证号(必填)' : '核对备注(可选)'} onChange={(e) => { voucher = e.target.value; }} />
          {status === 'PAID' && (
            <>
              <Paragraph type="secondary" style={{ margin: '8px 0 4px' }}>
                实付金额(可选,留空表示与应付一致)。实付与应付不等是常态 —— 汇款手续费、
                汇率、少付多付都要能记下来,而不是让系统替你假设两者相同。
              </Paragraph>
              <Input placeholder="实付金额,如 789.00" onChange={(e) => { paidAmount = e.target.value; }} />
            </>
          )}
        </div>
      ),
      okText: '确定', cancelText: '取消',
      onOk: async () => {
        const r = await fetch('/api/admin/provider-settlement', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            period, status,
            voucherRef: status === 'PAID' ? voucher : undefined,
            confirmNote: status === 'CONFIRMED' ? voucher : undefined,
            paidAmount: paidAmount || undefined,
          }),
        });
        const j = await r.json();
        if (!r.ok) { message.error(j?.error ?? '操作失败'); throw new Error(j?.error ?? '操作失败'); }
        message.success('已记录');
        await load();
      },
    });
  }, [modal, message, load]);

  /** 通用动作(重拉/处置/争议)。失败必须透出对方给的原因,不吞。 */
  const act = useCallback(async (body: Record<string, unknown>, okMsg: string) => {
    const r = await fetch('/api/admin/provider-settlement', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok) { message.error(j?.error ?? '操作失败'); throw new Error(j?.error ?? '操作失败'); }
    message.success(okMsg);
    await load();
  }, [message, load]);

  const repull = useCallback((settleDate: string) => {
    modal.confirm({
      title: `重新拉取 ${settleDate} 的对账单?`,
      content: <Paragraph type="secondary">每小时的任务只回看 7 天。对方接口挂得更久时,那些日子会永远停在「没核对过」,而月度复算要求覆盖全月 —— 该月就永远签不了核。这个按钮是唯一的补救手段。</Paragraph>,
      okText: '重新拉取', cancelText: '取消',
      onOk: () => act({ action: 'repull', settleDate }, '已重新拉取'),
    });
  }, [modal, act]);

  const resolveDay = useCallback((settleDate: string) => {
    let note = '';
    modal.confirm({
      title: `标记 ${settleDate} 已与对方核实?`,
      content: (
        <div>
          <Paragraph type="secondary" style={{ marginBottom: 8 }}>
            这不会改变差异标志 —— 差异是事实,「已核实」是你对这个事实的处置,两者不互相抹掉。
            核实结果必填:替系统背书的动作,不写清楚等于没核。
          </Paragraph>
          <Input.TextArea rows={3} placeholder="与对方核实的结果(必填)" onChange={(e) => { note = e.target.value; }} />
        </div>
      ),
      okText: '记录', cancelText: '取消',
      onOk: () => act({ action: 'resolve', settleDate, note }, '已记录处置'),
    });
  }, [modal, act]);

  const setDispute = useCallback((period: string, to: 'OPEN' | 'HOLD' | 'RESOLVED') => {
    let reason = '';
    const label = { OPEN: '标记争议中', HOLD: '暂缓付款', RESOLVED: '解除争议' }[to];
    modal.confirm({
      title: `${label} · ${period}`,
      content: (
        <div>
          <Paragraph type="secondary" style={{ marginBottom: 8 }}>
            {to === 'HOLD'
              ? '暂缓付款会挡住「标记已打款」,直到解除为止。核对流程不受影响 —— 有争议照样可以先把账核清楚。'
              : to === 'RESOLVED'
                ? '解除之后仍会留下「本月曾有争议」的痕迹,不会回到无争议状态。'
                : '仅标记,不挡任何流程。'}
          </Paragraph>
          <Input.TextArea rows={3} placeholder="原因(必填)" onChange={(e) => { reason = e.target.value; }} />
        </div>
      ),
      okText: '确定', cancelText: '取消',
      onOk: () => act({ action: 'dispute', period, dispute: to, reason }, '已记录'),
    });
  }, [modal, act]);

  // 分摊按月懒加载(展开时才拉)。undefined = 没拉过,null = 拉失败。
  const [allocs, setAllocs] = useState<Record<string, Alloc | null>>({});
  const loadAlloc = useCallback(async (period: string) => {
    setAllocs((m) => (period in m ? m : { ...m, [period]: null }));
    try {
      const res = await fetch(`/api/admin/provider-settlement?alloc=${period}`);
      const j = await res.json();
      setAllocs((m) => ({ ...m, [period]: j.data ?? null }));
    } catch { setAllocs((m) => ({ ...m, [period]: null })); }
  }, []);

  const current = d?.monthly[0];
  const hasDiff = useMemo(() => (d?.daily ?? []).some((r) => r.diffFlag !== 'CLEAN'), [d]);

  const dailyCols: ColumnsType<DailyRow> = [
    { title: '结算日', dataIndex: 'settleDate', width: 110, fixed: 'left' },
    { title: '注数', dataIndex: 'oursBetCount', width: 80, align: 'right' },
    { title: '玩家', dataIndex: 'oursPlayerCount', width: 70, align: 'right' },
    { title: '我方流水', dataIndex: 'oursTurnoverCents', width: 120, align: 'right', render: usd },
    { title: '我方派彩', dataIndex: 'oursPayoutCents', width: 120, align: 'right', render: usd },
    { title: '我方 GGR', dataIndex: 'oursGgrCents', width: 120, align: 'right', render: usd },
    { title: '对方 GGR', dataIndex: 'theirGgrCents', width: 120, align: 'right', render: usd },
    { title: '对方应得分成', dataIndex: 'providerShareCents', width: 130, align: 'right', render: usd },
    {
      title: '核对', dataIndex: 'diffFlag', width: 150,
      // **拉到了、但对方还没定版** = 结论只是暂时的,不能和「已定版且相符」同样显示绿色。
      // 上一次修的是「从没拉到过却标相符」(UNCHECKED),这是同一类错误的第二个变种。
      render: (v: DailyRow['diffFlag'], r) => {
        const tag = <StatusTag status={v} />;
        if (!r.pulledAt || r.frozen) return tag;
        return (
          <Space direction="vertical" size={0}>
            <Tag color="gold">暂定 · 对方未定版</Tag>
            <Text type="secondary" style={{ fontSize: 11 }}>当前比对:<StatusTag status={v} /></Text>
          </Space>
        );
      },
    },
    // 「孤儿退款 / 未归日 / 超窗回滚 / 对账单号」四列 2026-08-24 撤进展开行(用户拍板)。
    // 这张日表原来 15 列、列宽和 1768 > 可用 983 —— 横滚超出近一屏的 80%,
    // 运营要左右拖才能看全一天。这四项都是**排查时才看**的,不是逐行扫读要的。
    //
    // ⚠️ 撤之前先放开了展开条件:原来 `rowExpandable: r.diffFlag !== 'CLEAN'`,
    // **只有对账有差异的行才展得开** —— 直接撤进去的话,干净的日子这四项就永远看不到了
    // (孤儿退款完全可能发生在对账干净的那天,对账单号更是每天都有)。
    // 现在所有行都可展开,四项在展开行里各有落点,信息一处不丢(规范:撤列丢信息是截肢)。
    {
      // **违约留痕单独一列**:对方把数字改回去时上面的比对会变绿,而「这天曾被动过手脚」
      // 必须仍然看得见 —— 否则只有翻数据库的 JSON 才知道(2026-08-07 盘点查出)。
      title: '处置', key: 'resolve', width: 200,
      render: (_: unknown, r) => (
        <Space direction="vertical" size={0}>
          {r.tamperCount > 0 && (
            <Tooltip title="对方改动过这一天已冻结的内容。即使现在比对相符,这个事实也要留着。">
              <Text type="danger">曾违约 {r.tamperCount} 次</Text>
            </Tooltip>
          )}
          {r.resolvedAt
            ? <Tooltip title={`${r.resolvedBy ?? ''}:${r.resolveNote ?? ''}`}><Text type="success">已核实 ✓</Text></Tooltip>
            : (r.diffFlag !== 'CLEAN' || r.tamperCount > 0) && <Text type="secondary">待处置</Text>}
        </Space>
      ),
    },
    {
      title: '操作', key: 'act', width: 170, fixed: 'right',
      render: (_: unknown, r) => (
        <Space size="small">
          {/* 用四个字而不是「重拉」:antd 会给**正好两个汉字**的按钮自动插一个空格,
              实机上显示成「重 拉」。这类只有肉眼看得见的毛病 typecheck 与单测都不响。 */}
          <Button size="small" onClick={() => repull(r.settleDate)}>重新拉取</Button>
          {(r.diffFlag !== 'CLEAN' || r.tamperCount > 0) && !r.resolvedAt && (
            <Button size="small" onClick={() => resolveDay(r.settleDate)}>已核实</Button>
          )}
        </Space>
      ),
    },
  ];

  const monthlyCols: ColumnsType<MonthlyRow> = [
    { title: '月份', dataIndex: 'period', width: 100, fixed: 'left' },
    { title: '对方应得分成', dataIndex: 'providerShareCents', width: 130, align: 'right', render: usd },
    { title: '调整', dataIndex: 'adjustmentsCents', width: 110, align: 'right', render: usd },
    { title: '应付合计', dataIndex: 'payableCents', width: 130, align: 'right', render: (v: string) => <Text strong>{usd(v)}</Text> },
    {
      // **我方独立复算** = Σ(我方各日 GGR × 该日对方费率) + Σ(本月超窗回滚的分成影响)。
      // 与旧实现的区别:旧的是 Σ 对方日单的分成额 —— 两个数都来自对方,验不出对方算错。
      title: '我方独立复算', dataIndex: 'ourPayableCents', width: 210, align: 'right',
      render: (v: string | null, r) => {
        // **算不出来 ≠ 零差异。** 覆盖不全时给个数字,就是 2026-07-30 那个 $16.50 假红灯
        // (拿 9 天的和去比全月)。这里明确显示「不足以复算」,并说清差几天。
        if (v === null) {
          const m = r.recomputeMeta ?? {};
          return (
            <Text type="secondary">
              不足以复算
              {m.coveredDays != null && m.periodDays != null ? `（已核对 ${m.coveredDays}/${m.periodDays} 天` : '（'}
              {m.missingRateDays ? ` · ${m.missingRateDays} 天缺费率` : ''}）
            </Text>
          );
        }
        const drift = BigInt(r.payableCents) - BigInt(v);
        if (drift !== 0n) return <Text type="danger">{usd(v)}（差 {usd(drift.toString())}）</Text>;
        // **总额相等但逐笔对不上 → 不给绿灯。**
        // 那种情况比总额不等**更可疑**(多笔差异互相抵消才凑成零差),而绿色对勾是
        // 「可以签字了」的信号。2026-07-30 实机验收看出来的:同一行左边绿勾、右边红字,
        // 运营看见勾就不会再往右读了。
        const m = r.recomputeMeta?.adjustmentMatch;
        const itemsBad = m ? m.mismatched.length + m.onlyOurs.length + m.onlyTheirs.length : 0;
        return itemsBad
          ? <Text type="warning">{usd(v)}（总额相符,但逐笔有差异 →）</Text>
          : <Text type="success">{usd(v)} ✓</Text>;
      },
    },
    {
      // 逐笔勾对:我方判出的超窗回滚 ↔ 对方月单 adjustmentItems,按交易号对
      // 金额 + 应付影响 + 原结算日三者。只对金额的话,口径混淆会一路绿灯流到打款。
      title: '调整逐笔勾对', key: 'adjMatch', width: 230,
      render: (_: unknown, r) => {
        const m = r.recomputeMeta?.adjustmentMatch;
        if (!m) return <Text type="secondary">—</Text>;
        const bad = m.mismatched.length + m.onlyOurs.length + m.onlyTheirs.length;
        if (!bad && !m.manualCorrections && !m.unknownTypes) {
          return m.matched
            ? <Text type="success">{m.matched} 笔全对上 ✓</Text>
            : <Text type="secondary">本月无调整项</Text>;
        }
        return (
          <Space direction="vertical" size={0}>
            {!!m.matched && <Text type="success">{m.matched} 笔对上</Text>}
            {!!m.mismatched.length && (
              <Tooltip title={m.mismatched.map((x) => `${x.transactionId}: ${x.reason}`).join('\n')}>
                <Text type="danger">{m.mismatched.length} 笔内容不符</Text>
              </Tooltip>
            )}
            {!!m.onlyOurs.length && <Text type="danger">{m.onlyOurs.length} 笔我方有对方无</Text>}
            {!!m.onlyTheirs.length && <Text type="danger">{m.onlyTheirs.length} 笔对方有我方无</Text>}
            {!!m.manualCorrections && <Text type="warning">{m.manualCorrections} 笔人工纠错(需线下核)</Text>}
            {!!m.unknownTypes && <Text type="warning">{m.unknownTypes} 笔未知类型</Text>}
          </Space>
        );
      },
    },
    { title: '状态', dataIndex: 'status', width: 100, render: (v: MonthlyRow['status']) => <StatusTag status={v} /> },
    {
      // 争议是**旁挂标志**,与状态正交 —— 所以单独一列,不混进状态列。
      title: '争议', dataIndex: 'disputeState', width: 130,
      render: (v: MonthlyRow['disputeState'], r) => {
        if (v === 'NONE') return <Text type="secondary">—</Text>;
        const tag = { OPEN: <Tag color="orange">争议中</Tag>, HOLD: <Tag color="red">暂缓付款</Tag>, RESOLVED: <Tag>曾有争议</Tag> }[v];
        return <Tooltip title={r.disputeReason ?? ''}>{tag}</Tooltip>;
      },
    },
    {
      // 「谁付的/什么时候/付了多少」原来一个都看不到(2026-08-07 盘点查出)。
      title: '核对与打款', key: 'paid', width: 230,
      render: (_: unknown, r) => (
        <Space direction="vertical" size={0}>
          {r.confirmedAt && <Text type="secondary" style={{ fontSize: 12 }}>核对 {T.dateTime(r.confirmedAt)}</Text>}
          {r.paidAt && <Text style={{ fontSize: 12 }}>打款 {T.dateTime(r.paidAt)}</Text>}
          {r.paidAmountCents != null && (
            <Text type={BigInt(r.paidAmountCents) === BigInt(r.payableCents) ? 'secondary' : 'warning'} style={{ fontSize: 12 }}>
              实付 {usd(r.paidAmountCents)}
              {BigInt(r.paidAmountCents) !== BigInt(r.payableCents) ? '(与应付不等)' : ''}
            </Text>
          )}
          {!r.confirmedAt && !r.paidAt && <Text type="secondary">—</Text>}
        </Space>
      ),
    },
    { title: '凭证号', dataIndex: 'voucherRef', width: 160, render: (v: string | null) => v || '—' },
    {
      title: '操作', key: 'act', width: 190, fixed: 'right',
      render: (_: unknown, r) => (
        <Space size="small">
          {r.status === 'DRAFT' && <Button size="small" onClick={() => mark(r.period, 'CONFIRMED')}>标记已核对</Button>}
          {r.status === 'CONFIRMED' && <Button size="small" type="primary" onClick={() => mark(r.period, 'PAID')}>标记已打款</Button>}
          {r.status === 'PAID' && <Text type="secondary">已完成</Text>}
          {/* **已打款之后不再给「暂缓付款」** —— 钱付完了再标暂缓没有意义,
              而一个点了没有实际效果的按钮比没有按钮更糟(实机验收看出来的)。
              已打款但仍挂着争议时,「解除争议」要留着 —— 那笔争议还需要有人了结。 */}
          {r.disputeState === 'OPEN' || r.disputeState === 'HOLD'
            ? <Button size="small" onClick={() => setDispute(r.period, 'RESOLVED')}>解除争议</Button>
            : r.status !== 'PAID' && <Button size="small" danger onClick={() => setDispute(r.period, 'HOLD')}>暂缓付款</Button>}
        </Space>
      ),
    },
  ];

  return (
    <div>
      {/* 页头在 Space 之外(规范:页头自带 16px 下边距,放进 Space 会叠) */}
      <AdminPageHeader
        title="游戏方结算"
        desc="平台与游戏方之间的商务结算核对(平台付给游戏方的成本分摊),以及玩家的钱卡在对方那儿、迟迟没有下文的那些局。向租户收取的计费分成是另一笔账,目前留位未上线。"
      />
      {/* ── 两个页签(2026-09-06,T09)────────────────────────────────────────
          放在同一页,是因为运营找它们的路径是同一条(「这一家的账」);
          **不能并成一张表**,是因为它们回答的问题不同:
            · 结算核对:**对方认不认这笔账**(拿我方的局比对方给的对账单 / 注单明细)
            · 悬单    :**我方这一注有没有下文**(只看我方账本:有下注,没有任何下文)
          同一局可以同时上两张表,也可以只上一张。
          悬单那一档是**跨供应商**的,所以页签在供应商切换的**上一层** ——
          长在某一家的档里的话,另外两家的悬单就没有落点。
          「结算核对」只读留痕;「悬单」里有一个**会动钱**的动作,权限另有一把钥匙。 */}
      <Tabs
        items={[
          { key: 'settlement', label: '结算核对', children: (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {/* ── 供应商切换 ─────────────────────────────────────────────────────────
          主筛选(一眼可见、一次点击)**留在表单外、即时生效**(admin-design)。
          清单来自 `SETTLEMENT_PROVIDERS`,页面不许写死两个名字 —— 写死的话接第三家时
          会漏掉这一处,而表现只是「新那家的账没有任何界面在显示」。
          日界写在标签上:两家不是同一把尺子,不写出来运营必然拿两边的数互相比对。 */}
      <Segmented<SettlementProviderKey>
        value={provider}
        onChange={setProvider}
        options={SETTLEMENT_PROVIDERS.map((p) => ({
          value: p.key,
          label: `${p.label}（结算日 ${p.settleTz}）`,
        }))} />

      {provider === 'elitehubz' ? <EliteHubzSettlementPanel /> : (
      <>
      <Paragraph type="secondary" style={{ marginBottom: 0 }}>
        平台↔游戏方的商务结算。归日按该局<Text strong>预定结算时刻</Text>(UTC+8),金额 USD,
        分成比例以对方对账单为准。<Text strong>本页不产生任何资金动作</Text> —— 公司间打款线下进行,这里只做核对与留痕。
      </Paragraph>

      {/* ── 状态告警区(2026-08-24 改成「标题平铺 + 说明折叠」)──────────────────
          改前:8 条告警**各自摊开长说明**,同时命中 4 条时占 450px ——
          实测这一页首屏被占 **86%**,运营打开要往下滚才看得到能操作的东西。

          改法尊重下面那条既有约定(「各自独立成条 —— 合在一起会让其中一个在
          另一个不成立时消失」):**每条仍然独立判断、标题一条不少地平铺可见**,
          只把长说明收进可折叠区。所以:
          · 有几个问题、分别是什么 —— **不点开就能看全**(不会漏看)
          · 处置步骤 —— 点开即得,一个字没删
          这比「合并成一条摘要」安全:那样问题标题会被藏起来。 */}
      {(() => {
        const 条目: { 级: 'error' | 'warning' | 'info'; 题: string; 详: React.ReactNode }[] = [];
        if (d?.staleDays != null && d.staleDays >= 2) 条目.push({
          级: 'error', 题: `对账单拉取已中断约 ${d.staleDays} 天`,
          详: '结算数字可能不是最新的。先查游戏方对账接口是否可达(凭据/IP 白名单/网络),再看调度器是否在跑。' });
        if (d && d.daily.length === 0 && !loading) 条目.push({
          级: 'info', 题: '还没有对账单',
          详: '联调完成、对方对账接口可达后,调度器会自动逐日补齐。' });
        // 「未定版」与「有差异」是两件事,各自独立成条 —— 合在一起会让其中一个在另一个不成立时消失
        if (d?.health?.healthAlert) 条目.push({
          级: 'error', 题: '游戏方不可用(状态页拨测连续失败)',
          详: `${d.health.healthAlert} —— 此期间对账拉取失败属预期;玩家下注走对方回调我方,不经此通道。恢复后此告警自动消除。` });
        if (d?.health?.upstreamDisabled?.length) 条目.push({
          级: 'warning', 题: `对方已下架 ${d.health.upstreamDisabled.length} 款游戏(玩家端已自动隐藏)`,
          详: `${d.health.upstreamDisabled.join('、')} —— 这是对方侧状态,与我方运营的上下架开关互不覆盖;对方恢复上架后自动重新可见。` });
        if (d?.health?.gameSyncAlert) 条目.push({
          级: 'warning', 题: '游戏目录与对方不对齐(未自动改动,需人工核)', 详: d.health.gameSyncAlert });
        // 纪元告警(2026-08-06 补):此前写进库里就没人读了 —— 而它代表的是「唯一会
        // 自动给玩家退钱的机制已经停了」。解除动作要写出来,否则运营看到也不知道该干什么。
        if (d?.health?.epochAlert) 条目.push({
          级: 'error', 题: '对方账本已重置 —— 孤儿扣款自动退款已全部停止',
          详: `${d.health.epochAlert} —— 这道闸是防止对方清库后把窗口内所有下注误退给玩家。请先人工核对这段时间的注单,确认无误后由技术删除 SystemState 的 cryptogame:ledgerEpoch:alert 与 cryptogame:ledgerEpoch 两行,自动退款才会恢复。` });
        if (d?.overdueUnfrozen?.length) 条目.push({
          级: 'error', 题: `有 ${d.overdueUnfrozen.length} 天该定版却仍未定版`,
          详: `${d.overdueUnfrozen.join('、')} —— 游戏方应在该日之后第 2 天 00:05 主动定版,至今仍是未定版。这些天的「相符 / 有差异」都只是暂时结论,不能据此签核。请联系游戏方检查其定版任务。` });
        if (hasDiff) 条目.push({
          级: 'warning', 题: '有日期需要处理',
          详: '红色「有差异」= 我方与对方的日汇总对不上,需逐笔勾对;橙色「对方单被改」= 对方修改了已冻结的历史对账单,原存档已保留作证据,需人工找对方核实;灰色「未核对」= 该日从未拉到对方对账单(接口故障/网络中断),我方数字仅供参考,并不代表已核对通过,需查明拉取失败原因后重拉。' });

        if (!条目.length) return null;
        const 最高 = 条目.some((x) => x.级 === 'error') ? 'error' : 条目.some((x) => x.级 === 'warning') ? 'warning' : 'info';
        return (
          <Alert
            type={最高}
            showIcon
            message={`${条目.length} 件事需要处理`}
            description={
              <Collapse ghost size="small" style={{ marginTop: 4 }}
                items={条目.map((x, i) => ({
                  key: String(i),
                  label: (
                    <Text style={{ fontSize: 13 }}>
                      <Tag color={x.级 === 'error' ? 'red' : x.级 === 'warning' ? 'orange' : 'blue'} style={{ marginInlineEnd: 6 }}>
                        {x.级 === 'error' ? '需处理' : x.级 === 'warning' ? '需留意' : '提示'}
                      </Tag>
                      {x.题}
                    </Text>
                  ),
                  children: <div style={{ fontSize: 13 }}>{x.详}</div>,
                }))} />
            } />
        );
      })()}

      <Card size="small">
        <Space size="large" wrap>
          <Statistic title="最近月份应付" value={current ? usd(current.payableCents) : '—'} />
          <Statistic title="最近月份状态" valueRender={() => current ? <StatusTag status={current.status} /> : <>—</>} value=" " />
          <Statistic title="最后成功拉取" value={d?.lastPulledAt ? T.dateTime(d.lastPulledAt) : '尚未拉取'} />
        </Space>
      </Card>

      <Card size="small" title="月度结算单">
        {/* ⚠️ 两句边界说明,**都不许省**。运营手上有三个都叫「租户 GGR」的数,
            不写清楚必然拿去互相比对,而它们口径不同、每个都对。
            **2026-08-24 改成默认收起**(内容一字未删):这一页首屏被说明和告警占了 86%,
            运营打开要往下滚才看得到能操作的东西。而这条是**纯使用说明、永远不会消失**,
            凭什么常驻 98px。判据句(「这是成本,不是收费」)留在收起状态就能看见,
            两条细则点开即得 —— 需要它的人是「第一次用/来核对口径」,不是每天扫一眼的人。 */}
        <Collapse ghost size="small" style={{ marginBottom: 4 }}
          items={[{
            key: 'note',
            label: <Text type="secondary" style={{ fontSize: 13 }}>展开某个月可以看到各租户分摊了多少 —— <b>这是成本,不是收费</b></Text>,
            children: (
              <div style={{ fontSize: 13 }}>
                <div>① 本表是<b>平台为各租户付给游戏方的成本</b>,不是平台向租户收的费。后者见报表页「月度可结算 GGR」。</div>
                <div>② 报表页「平台毛利桥」的运营毛利<b>不含这笔成本</b>(它只从账本算,而三方成本不进账本)—— 三方占比高的租户,那里的毛利偏高,差额就是本表这个数。</div>
              </div>
            ),
          }]} />
        <Table<MonthlyRow> rowKey="id" size="small" loading={loading} columns={monthlyCols}
          dataSource={d?.monthly ?? []} pagination={false} scroll={{ x: sumColumnWidths(monthlyCols, COL.select) }}
          expandable={{
            columnWidth: COL.select,
            onExpand: (open, r) => { if (open) void loadAlloc(r.period); },
            expandedRowRender: (r) => <AllocPanel period={r.period} alloc={allocs[r.period]} />,
          }}
          locale={{ emptyText: <AdminEmpty text="还没有月度结算单 —— 每月定版后生成" /> }} />
      </Card>

      <Card size="small" title="逐日对账">
        <Table<DailyRow> rowKey="id" size="small" loading={loading} columns={dailyCols}
          dataSource={d?.daily ?? []} pagination={{ pageSize: 31, hideOnSinglePage: true }}
          scroll={{ x: sumColumnWidths(dailyCols, COL.select) }} locale={{ emptyText: <AdminEmpty text="还没有日对账单 —— 拉取游戏方日对账后出现在这里" /> }}
          expandable={{
            columnWidth: COL.select,
            // **所有行都可展开**(2026-08-24 改):原来限定 `diffFlag !== 'CLEAN'`,
            // 而四列撤进来之后,干净的行也必须能展开 —— 否则那四项对它们就是消失了。
            expandedRowRender: (r) => (
              <Descriptions size="small" column={2} bordered>
                <Descriptions.Item label="我方流水 / 对方流水">{usd(r.oursTurnoverCents)} / {usd(r.theirTurnoverCents)}</Descriptions.Item>
                <Descriptions.Item label="我方派彩 / 对方派彩">{usd(r.oursPayoutCents)} / {usd(r.theirPayoutCents)}</Descriptions.Item>
                <Descriptions.Item label="我方 GGR / 对方 GGR">{usd(r.oursGgrCents)} / {usd(r.theirGgrCents)}</Descriptions.Item>
                <Descriptions.Item label="对方单是否冻结">{r.frozen ? '是' : '否'}（版本 v{r.version}）</Descriptions.Item>
                <Descriptions.Item label="对账单号">{r.statementId ? <Text code>{r.statementId}{r.version > 1 ? ` (v${r.version})` : ''}</Text> : <Text type="secondary">未拉取</Text>}</Descriptions.Item>
                <Descriptions.Item label="孤儿退款">{r.orphanRefundCount ? <Text type="warning">{usd(r.orphanRefundCents)}（{r.orphanRefundCount} 笔）</Text> : '—'}</Descriptions.Item>
                <Descriptions.Item label="未归日">{r.unattributedCount ? <Text type="warning">{usd(r.unattributedCents)}（{r.unattributedCount} 笔）</Text> : '—'}</Descriptions.Item>
                {/* 超窗回滚:这一天发生的回滚,但到得太晚(超过对方 D+2 00:00 的冻结时刻),
                    已归入落库当月的调整项。**不扣本日流水** —— 扣了就与对方永久差一截。 */}
                <Descriptions.Item label="超窗回滚">{r.lateRollbackCount ? <Text type="warning">{usd(r.lateRollbackCents)}（{r.lateRollbackCount} 笔 · 已转月单）</Text> : '—'}</Descriptions.Item>
                <Descriptions.Item label="下一步" span={2}>
                  {r.diffFlag === 'UNRESOLVABLE'
                    ? '对方改了已冻结的历史单。原存档已保留,请把两版数字一起发给对方核实,不要自行以任一版为准。'
                    : `用对账 CLI 拉当日逐笔流水勾对(settleDate=${r.settleDate}),定位到具体交易号后按对方补推/调整流程处理。`}
                </Descriptions.Item>
              </Descriptions>
            ),
          }} />
      </Card>
      </>
      )}
    </Space>
          ) },
          { key: 'pending', label: '悬单', children: <PendingRoundsPanel /> },
        ]} />
    </div>
  );
}

/**
 * 月单行展开:各租户分摊多少。
 *
 * 三条在别处最容易做错、这里刻意写死的:
 * ① **舍入差单列一行**,不摊给任何租户 —— 每个租户的数字都要能被他自己复算出来。
 * ② **拆不到租户的日子单列一段**,绝不当 0 混进舍入差 —— 那会让一个几百美元的窟窿
 *    伪装成几分钱的舍入差,而舍入差恰恰是运营被教育「可以忽略」的那一行。
 * ③ **有负 GGR 租户时整列占比显示「—」** —— 负数除以总数可能超 100% 或为负,
 *    宁可不给数,也不给一个看起来像数、实际不能用的数。
 */
function AllocPanel({ period, alloc }: { period: string; alloc: Alloc | null | undefined }) {
  if (alloc === undefined) return <Text type="secondary">加载中…</Text>;
  if (alloc === null) return <Text type="danger">分摊数据加载失败,请刷新重试</Text>;

  const cents = (v: string) => BigInt(v);
  const anyNegative = alloc.tenants.some((t) => cents(t.ggrCents) < 0n);
  const totalGgr = alloc.tenants.reduce((s, t) => s + cents(t.ggrCents), 0n);

  const cols: ColumnsType<AllocRow> = [
    { title: '租户', dataIndex: 'name', width: COL_NAME, render: (v: string, r) => <Space direction="vertical" size={0}><Text strong>{v}</Text><Text type="secondary" style={{ fontSize: 12 }}>{r.slug}</Text></Space> },
    { title: 'GGR', dataIndex: 'ggrCents', width: COL.money, align: 'right', render: (v: string) => usd(v) },
    { title: '分摊额', dataIndex: 'allocCents', width: COL.money, align: 'right', render: (v: string) => usd(v) },
    {
      title: '占比', key: 'pct', width: COL.num, align: 'right',
      render: (_, r) => {
        // 有负 GGR 时占比无意义 —— 显式给「—」并说明,不给一个会误导的百分比
        if (anyNegative || totalGgr === 0n) {
          return <Tooltip title="本月有租户 GGR 为负(玩家赢多了),占比在这种情况下没有意义"><Text type="secondary">—</Text></Tooltip>;
        }
        // 万分比整数先算出来(BigInt),再转成两位小数的百分数 —— 这是**占比不是金额**,
        // 别套 usd();分子分母都是分,单位在相除时已抵消。
        const bp = Number(cents(r.ggrCents) * 10000n / totalGgr);
        return <Text>{(bp / 100).toFixed(2)}%</Text>;
      },
    },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {alloc.insufficientReason && (
        <Alert type="warning" showIcon message="本月我方应付额尚未复算出来,下方分摊仅供参考" description={alloc.insufficientReason} />
      )}
      {alloc.gapDays.length > 0 && (
        // 缺口:绝不当 0 混进舍入差(见组件头注释②)
        <Alert type="warning" showIcon
          message={
            `其中 ${alloc.gapDays.length} 天在本功能上线前存档,无分租户数据,未计入下表`
            + (alloc.gapCostCents === null ? '(且当日无费率,成本也算不出来)' : `,成本 ${usd(alloc.gapCostCents)}`)
          }
          description={alloc.gapDays
            .map((g) => `${g.settleDate}(GGR ${usd(g.oursGgrCents)},成本 ${g.costCents === null ? '算不出' : usd(g.costCents)})`)
            .join('、')} />
      )}
      <Table<AllocRow> rowKey="tenantId" size="small" columns={cols} dataSource={alloc.tenants} pagination={false}
        scroll={{ x: sumColumnWidths(cols) }}
        locale={{ emptyText: <AdminEmpty text="本月没有租户在该游戏方产生流水" /> }}
        summary={() => (
          <Table.Summary>
            <Table.Summary.Row>
              <Table.Summary.Cell index={0}><Text strong>合计</Text></Table.Summary.Cell>
              <Table.Summary.Cell index={1} align="right">{usd(totalGgr.toString())}</Table.Summary.Cell>
              <Table.Summary.Cell index={2} align="right">{usd(alloc.allocSumCents)}</Table.Summary.Cell>
              <Table.Summary.Cell index={3} />
            </Table.Summary.Row>
            {alloc.gapDays.length > 0 && (
              // 缺口日成本自己占一行。**它必须先于舍入差从残差里扣掉** —— 不扣的话,
              // 上面那一行「舍入差」会把一个几百美元的窟窿裹进去(2026-08-06 实机撞到)。
              <Table.Summary.Row>
                <Table.Summary.Cell index={0}>
                  <Tooltip title="这几天的日单在本功能上线前存档,没有分租户数据。钱在月账单总额里,但拆不到任何租户,所以单独列一行,不混进舍入差。">
                    <Text type="warning">缺口日成本({alloc.gapDays.length} 天)</Text>
                  </Tooltip>
                </Table.Summary.Cell>
                <Table.Summary.Cell index={1} />
                <Table.Summary.Cell index={2} align="right">
                  {alloc.gapCostCents === null ? '算不出' : usd(alloc.gapCostCents)}
                </Table.Summary.Cell>
                <Table.Summary.Cell index={3} />
              </Table.Summary.Row>
            )}
            <Table.Summary.Row>
              <Table.Summary.Cell index={0}>
                <Tooltip title="各租户逐日四舍五入后求和,与月账单总额的几分钱差额(已扣掉缺口日成本)。显式列出而不摊给某个租户 —— 那样会让他的数字带一个说不清来源的尾数。">
                  <Text type="secondary">舍入差</Text>
                </Tooltip>
              </Table.Summary.Cell>
              <Table.Summary.Cell index={1} />
              <Table.Summary.Cell index={2} align="right">
                {alloc.roundingDiffCents === null
                  ? <Text type="secondary">尚不可算</Text>
                  : usd(alloc.roundingDiffCents)}
              </Table.Summary.Cell>
              <Table.Summary.Cell index={3} />
            </Table.Summary.Row>
          </Table.Summary>
        )} />
      <Button size="small" href={`/api/admin/provider-settlement?alloc=${period}&export=1`} download>
        导出 CSV
      </Button>
    </Space>
  );
}
