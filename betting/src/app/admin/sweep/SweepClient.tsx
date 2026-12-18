'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { App, Alert, Button, Card, Col, Form, Input, Modal, Row, Select, Space, Statistic, Table, Tag, Tooltip, Typography } from 'antd';
import { QuestionCircleOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { AdminTable, AdminEmpty, AdminPageHeader, StatusTag, useAdminTime } from '@/components/admin';
import { COL, COL_NAME, COL_NOTE, sumColumnWidths } from '@/lib/adminColumnWidths';
import { formatUsd } from '@/lib/money';

const { Text } = Typography;

/**
 * 「验真」三态的人话说明(2026-09-03 用户提出:运营不知道验真是什么意思)。
 * **单源**:批次表表头、明细弹窗表头、记录卡图例三处都从这里取,别各写一份。
 * 验真 = 签名器说"我把这笔归进国库了",系统再去链上核对这句话是不是真的。
 */
const SWEEP_VERIFY_HELP: ReadonlyArray<{ status: string; label: string; meaning: string; action: string }> = [
  { status: 'PENDING', label: '待验真', meaning: '签名器刚回报,系统还没去链上核对这笔转账', action: '每日核对轮自动核,不用处理' },
  { status: 'VERIFIED', label: '已验真', meaning: '链上确实有这笔转账,金额与收款方都与回报一致', action: '无需处理' },
  { status: 'MISMATCH', label: '验真失败', meaning: '链上找不到这笔,或金额/收款方与回报不符 —— 可能是签名器报错了、也可能是签名器密钥出了问题', action: '逐笔对着区块浏览器核实;点「处置」选原因并填写说明(会经差错台走完整流程,原因严重的要另一人复核批准),告警才会清;若怀疑密钥泄露先换密钥' },
];

/** 表头「验真」+ 问号悬浮说明。两张表共用,保证解释同一份。 */
function VerifyHeader() {
  return (
    <Tooltip
      title={(
        <div style={{ fontSize: 12, lineHeight: 1.6 }}>
          <div style={{ marginBottom: 4 }}>验真 = 系统去链上核对签名器回报的每一笔归集是不是真的:</div>
          {SWEEP_VERIFY_HELP.map((h) => <div key={h.status}><b>{h.label}</b>:{h.meaning};{h.action}</div>)}
        </div>
      )}
    >
      <span>验真 <QuestionCircleOutlined style={{ color: 'rgba(0,0,0,.45)' }} /></span>
    </Tooltip>
  );
}

// 「资金归集」页(PRD 2026-09-02-sweep-ops-page,grilling 七问 + 二轮自审 S1–S8)。
// 三块:按链待归集(唯一展示源 = sweep-bychain 快照)· 归集状态与处置(全站唯一处置落点)·
// 历次归集记录(服务端分页)。
//
// 地址视角只有这一处(2026-09-03):托管页曾有一张「全量已分配地址」清单,
// 用户拍板删除 —— 本页的下钻(有钱的 top50)是地址维度唯一的运营落点。

interface TopAddr { address: string; usd: string; explorerUrl: string; tokens: Array<{ symbol: string; usd: string }> }
interface ChainRow {
  network: string; label: string;
  /** null = 骨架行:这条链**还没查过**(≠ 0 —— 部署首日/新开的链),重查照常可点 */
  unsweptUsd: string | null; addressCount: number | null;
  top: TopAddr[]; dustCount: number; dustUsd: string | null;
  disabled: boolean; failed: boolean; failReason: string | null; at: string | null;
  rescanAllowed: boolean; rescanRemainSec: number;
}
interface Mismatch {
  id: string; network: string | null; txUrl: string | null; txHash: string; usd: string; note: string | null; at: string;
  /** T35:关联的 D03 差错单(找到或建出前为 null,归集页仍能显示 —— 点按钮时会自动补建)。 */
  exceptionId: string | null;
  /** 严重单提交复核后为真:`acknowledgedAt` 仍空(还没真正关),但已经不是「未处置」的原意了。 */
  exceptionPendingReview: boolean;
}
interface Overview {
  hasSnapshot: boolean; totalUnsweptUsd: string; chains: ChainRow[];
  swept: { sweptUsd: string; sweptCount: number; lastSweptAt: string | null; pendingCount: number; mismatches: Mismatch[] };
}
/** 批次行(2026-09-03 用户拍板):一趟归集(runId × 链)一条;'__none__' = 未分批次组。 */
interface BatchRow {
  runId: string; isBatch: boolean; network: string; label: string;
  count: number; usd: string; firstAt: string; lastAt: string;
  pending: number; mismatch: number; verified: number; chainSourced: number;
}
interface DetailRow {
  id: string; tokenSymbol: string; usd: string;
  fromAddress: string; toAddress: string; txHash: string; txUrl: string;
  status: string; source: string; verifyNote: string | null; acknowledgedAt: string | null; at: string;
  /** T35:MISMATCH 行关联的 D03 差错单(其余状态恒为 null)。 */
  exceptionId: string | null;
}

/** 归集页按钮的三个判断型原因(与 `sweep-ack` 路由 `SWEEP_ACK_REASONS` 一一对应)。 */
const SWEEP_ACK_REASON_OPTIONS = [
  { value: 'CONFIRMED_NO_ACTION', label: '确认无需处理' },
  { value: 'ESCALATED_TO_TECH', label: '已转技术处理' },
  { value: 'CONFIRMED_UNRECOVERABLE', label: '确认不追回' },
];

const NETWORK_OPTIONS = [
  { value: '', label: '全部链' },
];

export function SweepClient() {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [ov, setOv] = useState<Overview | null>(null);
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [recTotal, setRecTotal] = useState(0);
  const [recPage, setRecPage] = useState(1);
  const [recPageSize, setRecPageSize] = useState(20);
  const [recNetwork, setRecNetwork] = useState('');
  // 按链待归集的地址明细弹窗(2026-09-03 用户拍板:与批次明细同风格)。
  // 数据就是快照里的 top50(overview 已带),不打新接口 —— 搜索在前端过滤。
  const [chainDetail, setChainDetail] = useState<ChainRow | null>(null);
  const [chainDetailQ, setChainDetailQ] = useState('');

  // 批次明细弹窗(2026-09-03 用户拍板:明细可能很多,弹窗 + 服务端分页 + 按 txHash/地址查)。
  const [detailBatch, setDetailBatch] = useState<BatchRow | null>(null);
  const [detailRows, setDetailRows] = useState<DetailRow[]>([]);
  const [detailTotal, setDetailTotal] = useState(0);
  const [detailPage, setDetailPage] = useState(1);
  const [detailPageSize, setDetailPageSize] = useState(20);
  const [detailQ, setDetailQ] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  // 重查中的链(前端轮询直到该链的 at 变新或超时)
  const [rescanning, setRescanning] = useState<Record<string, boolean>>({});
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  // 验真失败处置弹窗(T35:改经差错服务关单,选原因 + 填说明,替代旧版一键「已核实,知悉」)。
  const [ackTarget, setAckTarget] = useState<Mismatch | null>(null);
  const [ackSubmitting, setAckSubmitting] = useState(false);
  const [ackForm] = Form.useForm<{ reason: string; note: string }>();

  const loadOverview = useCallback(async (): Promise<Overview | null> => {
    try {
      const res = await fetch('/api/admin/sweep/overview');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setOv(json.data as Overview);
      return json.data as Overview;
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
      return null;
    }
  }, [message]);

  const loadRecords = useCallback(async (p = 1, ps = 20, network = '') => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ page: String(p), pageSize: String(ps) });
      if (network) q.set('network', network);
      const res = await fetch(`/api/admin/sweep/records?${q}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setBatches(json.data.batches ?? []);
      setRecTotal(json.data.total ?? 0);
      setRecPage(p); setRecPageSize(ps);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message]);

  /** 明细弹窗取数(服务端分页 + 按 txHash/地址查)。 */
  const loadDetail = useCallback(async (b: BatchRow, p = 1, ps = 20, q = '') => {
    setDetailLoading(true);
    try {
      const params = new URLSearchParams({ detail: '1', network: b.network, runId: b.runId, page: String(p), pageSize: String(ps) });
      if (q.trim()) params.set('q', q.trim());
      const res = await fetch(`/api/admin/sweep/records?${params}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setDetailRows(json.data.rows ?? []);
      setDetailTotal(json.data.total ?? 0);
      setDetailPage(p); setDetailPageSize(ps);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '明细加载失败');
    } finally {
      setDetailLoading(false);
    }
  }, [message]);

  function openDetail(b: BatchRow) {
    setDetailBatch(b);
    setDetailRows([]); setDetailTotal(0); setDetailPage(1); setDetailQ('');
    loadDetail(b, 1, detailPageSize, '');
  }

  // 进页即加载(后台规范:「打开是空的要先点一下」是点名的反模式)
  useEffect(() => { loadOverview(); loadRecords(); }, [loadOverview, loadRecords]);
  useEffect(() => () => { if (pollTimer.current) clearInterval(pollTimer.current); }, []);

  /** 重查一条链:异步触发(S2),轮询该链 at 变新;90 秒没变提示仍在后台跑。 */
  async function rescan(network: string, prevAt: string | null) {
    try {
      const res = await fetch('/api/admin/sweep/rescan', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ network }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '触发失败');
      setRescanning((s) => ({ ...s, [network]: true }));
      const started = Date.now();
      if (pollTimer.current) clearInterval(pollTimer.current);
      pollTimer.current = setInterval(async () => {
        const next = await loadOverview();
        const row = next?.chains.find((c) => c.network === network);
        const done = row && (row.at !== prevAt || row.failReason);
        if (done || Date.now() - started > 90_000) {
          if (pollTimer.current) clearInterval(pollTimer.current);
          setRescanning((s) => ({ ...s, [network]: false }));
          if (!done) message.info('重查还在后台跑(链上查询较慢),稍后刷新查看');
          else if (row?.failed) message.warning(`重查失败:${row.failReason ?? '未知原因'}(显示的仍是上次的数)`);
          else message.success('已更新为刚查到的链上数据');
        }
      }, 3000);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '触发失败');
    }
  }

  /**
   * 验真失败处置(T35 起改经差错服务关单):选原因 + 填说明,提交后一般单直接关闭、
   * 严重单转去要第二个人批准(与差错台「关闭」同一套判定,归集页这颗按钮只是它的壳)。
   */
  async function submitAck() {
    if (!ackTarget) return;
    const v = await ackForm.validateFields();
    setAckSubmitting(true);
    try {
      const res = await fetch('/api/admin/reconciliation/sweep-ack', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: ackTarget.id, reason: v.reason, note: v.note }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '处置失败');
      message.success(json.data?.closedDirectly
        ? '已关闭(记录保留,告警恢复)'
        : '已提交复核,等待另一位运营批准后才会真正关闭');
      setAckTarget(null);
      ackForm.resetFields();
      await loadOverview();
      await loadRecords(recPage, recPageSize, recNetwork);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '处置失败');
    } finally {
      setAckSubmitting(false);
    }
  }

  const chainCols: ColumnsType<ChainRow> = [
    { title: '链', dataIndex: 'label', key: 'label', width: COL_NAME,
      render: (v: string, r) => (<Space size={6}>
        <span>{v}</span>
        {r.disabled && <Tag color="orange">已停用 · 存量仍归</Tag>}
        {r.failed && <Tag color="red">没查到</Tag>}
      </Space>) },
    { title: '待归集', dataIndex: 'unsweptUsd', key: 'unswept', width: COL.money, align: 'right',
      // 「没查到」的链显示的是**上次查到的数**,别让它长得像新数 —— 打上前缀说清。
      // 骨架行(还没查过)不显示 0 —— 0 和「没查过」是两回事。
      render: (v: string | null, r) => (v === null
        ? <Text type="secondary">还没查过</Text>
        : <Text style={{ fontFamily: 'monospace' }} type={r.failed ? 'secondary' : undefined}>
            {r.failed ? '上次 ' : ''}{formatUsd(v)}
          </Text>) },
    { title: '地址数', dataIndex: 'addressCount', key: 'count', width: COL.num, align: 'right',
      render: (v: number | null) => v ?? '—' },
    { title: '截至', dataIndex: 'at', key: 'at', width: COL.datetime, render: (v: string | null) => (v ? T.cell(v) : '—') },
    { title: '操作', key: 'ops', width: 240,
      render: (_, r) => (
        <Space size={8}>
          {/* 骨架行(还没查过)没有明细可看 */}
          {r.at !== null && (r.top.length > 0 || r.dustCount > 0 || r.failReason) && (
            <Button size="small" onClick={() => { setChainDetail(r); setChainDetailQ(''); }}>查看明细</Button>
          )}
          <Button size="small" loading={!!rescanning[r.network]} disabled={!r.rescanAllowed && !rescanning[r.network]}
            onClick={() => rescan(r.network, r.at)}>
            {r.rescanAllowed || rescanning[r.network] ? '重查这条链' : `${r.rescanRemainSec}s 后可再查`}
          </Button>
        </Space>
      ) },
  ];

  const sw = ov?.swept;
  // 历次归集记录:scroll.x 按列求和。原先手抄 6 项加法,加「操作」列时漏改,少算 110(2026-09-24 横滚排查)。
  const batchCols: ColumnsType<BatchRow> = [
    { title: '时间', dataIndex: 'lastAt', key: 'at', width: COL.datetime,
      render: (v: string, r) => (
        <span>
          {T.cell(v)}
          {/* 一趟通常几分钟;跨度只在悬停语义里没必要,起止不同分钟才补一行 */}
          {r.firstAt.slice(0, 16) !== r.lastAt.slice(0, 16) && (
            <div><Text type="secondary" style={{ fontSize: 12 }}>起 {T.time(r.firstAt, '—')}</Text></div>
          )}
        </span>) },
    { title: '链', dataIndex: 'label', key: 'label', width: COL.tag },
    { title: '笔数', dataIndex: 'count', key: 'count', width: COL.num, align: 'right' },
    { title: '归集金额', dataIndex: 'usd', key: 'usd', width: COL.money, align: 'right',
      render: (v: string) => <span style={{ fontFamily: 'monospace' }}>{formatUsd(v)}</span> },
    { title: <VerifyHeader />, key: 'verify', width: COL_NAME,
      // 三态分开说,不折成一个数(K 类):全绿才叫已验真。
      render: (_, r) => (
        <Space size={4} wrap>
          {r.mismatch > 0 && <Tag color="red">{r.mismatch} 笔失败</Tag>}
          {r.pending > 0 && <Tag color="gold">{r.pending} 笔待验</Tag>}
          {r.mismatch === 0 && r.pending === 0 && <Tag color="green">已验真</Tag>}
        </Space>) },
    { title: '批次', key: 'batch', width: COL.tag,
      render: (_, r) => (r.isBatch
        ? <Tag>签名器一趟</Tag>
        : <Tag color="geekblue">未分批次{r.chainSourced > 0 ? ' · 含补录' : ''}</Tag>) },
    { title: '操作', key: 'ops', width: 110,
      render: (_, r) => <Button size="small" onClick={() => openDetail(r)}>查看明细</Button> },
  ];
  // 待归集明细弹窗里的地址表。
  const addrCols: ColumnsType<TopAddr> = [
    { title: '充值地址', dataIndex: 'address', key: 'address', width: 400,
      render: (a: string, r) => (
        <Text copyable={{ text: a }} style={{ fontFamily: 'monospace', fontSize: 12 }}>
          {a}{' '}<a href={r.explorerUrl} target="_blank" rel="noreferrer">浏览器</a>
        </Text>) },
    { title: '待归集', dataIndex: 'usd', key: 'usd', width: COL.money, align: 'right',
      render: (v: string) => (
        <Text strong={Number(v) >= 20} type={Number(v) < 20 ? 'secondary' : undefined} style={{ fontFamily: 'monospace' }}>
          {formatUsd(v)}
        </Text>) },
    { title: '构成', key: 'tokens', width: COL_NAME + 60,
      render: (_, r) => (
        <Space size={4} wrap>
          {r.tokens.map((t) => <Tag key={t.symbol}>{t.symbol} {formatUsd(t.usd)}</Tag>)}
          {Number(r.usd) < 20 && <Tag color="default">低于参考门槛</Tag>}
        </Space>) },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <AdminPageHeader
        title="资金归集"
        desc="玩家充值地址上的钱要定期归进国库。这里回答三件事:哪条链上堆着多少没归、上次归的结果链上对不对得上、历史上归过哪些。归集本身由你在自己机器上跑 npm run sweep:signer 完成(怎么跑见「资金托管 → 归集」)。"
      />

      <Card title={<Space>按链待归集{ov?.hasSnapshot && <Text type="secondary" style={{ fontSize: 13, fontWeight: 400 }}>合计 {formatUsd(ov.totalUnsweptUsd)}</Text>}</Space>}>
        {ov && ov.chains.length === 0 ? (
          // 空态(S5):连候选链都没有(没开链、也没有玩家充值过)。
          // 「开了链但还没查过」不走这里 —— 那种情况列骨架行(还没查过 + 可点重查),
          // 2026-09-03 实撞:重查按钮长在链行上,没行就没按钮,首日只能干等每日轮。
          <AdminEmpty text="这里还没有链 —— 先在「资金托管 → 充值」开链,有玩家充值后,每条链会在这里出现;每日核对轮自动查余额,也可以按链手动重查。" />
        ) : (
          <>
            <Table
              rowKey="network" size="middle"
              scroll={{ x: COL_NAME + COL.money + COL.num + COL.datetime + 240 }}
              columns={chainCols} dataSource={ov?.chains ?? []} loading={!ov}
              pagination={false}
            />
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
              「低于参考门槛」按签名器默认门槛 $20 标注(gas 比钱多,不值得归);你若在签名器机器上改过
              <Text code>SWEEP_MIN_USD</Text>,以你机器上的为准 —— 平台读不到那个配置。
            </Text>
          </>
        )}
      </Card>

      <Card title="归集状态">
        <Row gutter={24} wrap>
          <Col>
            <Statistic title="累计已归集" value={sw ? formatUsd(sw.sweptUsd) : '—'} />
            <Text type="secondary" style={{ fontSize: 12 }}>
              {sw && sw.sweptCount > 0
                ? <>{sw.sweptCount} 笔{sw.lastSweptAt ? ` · 最后一次 ${T.time(sw.lastSweptAt, '—')}` : ''}</>
                : '还没归集过'}
            </Text>
          </Col>
          <Col>
            <Statistic title="待链上验真" value={sw?.pendingCount ?? 0} suffix="笔" />
            <Text type="secondary" style={{ fontSize: 12 }}>每日核对轮自动验,不用处理</Text>
          </Col>
          <Col>
            <Statistic title="验真失败(未处置)" value={sw?.mismatches.length ?? 0} suffix="笔"
              valueStyle={sw && sw.mismatches.length > 0 ? { color: '#ff4d4f' } : undefined} />
            <Text type="secondary" style={{ fontSize: 12 }}>链上对不上签名器的回报,要人核实后处置</Text>
          </Col>
        </Row>
        {sw && sw.mismatches.length > 0 && (
          <ul style={{ marginTop: 12, fontSize: 13 }}>
            {sw.mismatches.map((m) => (
              <li key={m.id}>
                <span style={{ fontFamily: 'monospace' }}>{formatUsd(m.usd)}</span> · {m.network}
                {' '}{m.txUrl && <a href={m.txUrl} target="_blank" rel="noreferrer">tx</a>} · {T.time(m.at, '—')}
                {/* T35:关联差错单号,点得到差错台(存量行还没建单时不显示链接)。 */}
                {m.exceptionId && (
                  <>
                    {' · '}
                    <a href="/admin/reconciliation/exceptions" target="_blank" rel="noreferrer">
                      差错单 {m.exceptionId.slice(0, 8)}…
                    </a>
                  </>
                )}
                {m.exceptionPendingReview && <Tag color="gold" style={{ marginLeft: 4 }}>已提交复核</Tag>}
                {m.note && <div style={{ color: '#d4380d', marginLeft: 8 }}>↳ {m.note}</div>}
                {!m.exceptionPendingReview && (
                  <Button size="small" style={{ marginLeft: 8 }} onClick={() => { setAckTarget(m); ackForm.resetFields(); }}>
                    处置
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="历次归集记录">
        {/* 验真图例(2026-09-03 用户提出):三态各一句,与表头问号同一份文案。 */}
        <Alert type="info" showIcon style={{ marginBottom: 12 }}
          message="「验真」是什么"
          description={(
            <span style={{ fontSize: 12 }}>
              签名器每归集一笔会向平台回报;系统随后到链上核对这笔转账是不是真的存在、金额与收款方对不对。
              {SWEEP_VERIFY_HELP.map((h) => <span key={h.status}>{' '}<Tag style={{ marginInlineEnd: 2 }}>{h.label}</Tag>{h.meaning},{h.action}。</span>)}
            </span>
          )} />
        <Space style={{ marginBottom: 12 }}>
          <Select style={{ width: 160 }} value={recNetwork}
            options={[...NETWORK_OPTIONS, ...(ov?.chains ?? []).map((c) => ({ value: c.network, label: c.label }))]}
            onChange={(v) => { setRecNetwork(v); loadRecords(1, recPageSize, v); }} />
        </Space>
        {/* 批次视图(2026-09-03 用户拍板):一趟归集一条,展开看该批每一笔。
            批次是真事实(签名器随回报上传 runId),不是按时间猜的。 */}
        <AdminTable<BatchRow> ghost
          rowKey={(r) => `${r.network}:${r.runId}`} loading={loading}
          scroll={{ x: sumColumnWidths(batchCols) }}
          columns={batchCols}
          dataSource={batches}
          pagination={{ current: recPage, pageSize: recPageSize, total: recTotal, showSizeChanger: true, hideOnSinglePage: true,
            onChange: (p, ps) => loadRecords(p, ps ?? recPageSize, recNetwork) }}
          locale={{ emptyText: <AdminEmpty text="还没有归集记录 —— 签名器每跑一趟归集,这里就多一条批次记录,「查看明细」可看该批每一笔(链上补录捕回的历史归在「未分批次」组)。" /> }}
        />
      </Card>

      {/* 按链待归集的地址明细弹窗(与批次明细同风格)。数据 = 快照 top50 + 灰尘汇总,
          搜索前端过滤(数据都在手里,不打接口);金额倒序;低于门槛标灰。 */}
      <Modal
        open={chainDetail !== null}
        onCancel={() => setChainDetail(null)}
        footer={null}
        width={960}
        title={chainDetail && (
          <Space size={8}>
            <span>待归集明细 · {chainDetail.label}</span>
            {chainDetail.disabled && <Tag color="orange">已停用 · 存量仍归</Tag>}
            <Text type="secondary" style={{ fontSize: 13, fontWeight: 400 }}>
              {chainDetail.failed ? '上次 ' : ''}{chainDetail.unsweptUsd != null ? formatUsd(chainDetail.unsweptUsd) : '—'} · {chainDetail.addressCount ?? 0} 个地址 · 截至 {chainDetail.at ? T.time(chainDetail.at, '—') : '—'}
            </Text>
          </Space>
        )}
      >
        {chainDetail?.failed && chainDetail.failReason && (
          <Alert type="warning" showIcon style={{ marginBottom: 12 }}
            message={`本轮没查到:${chainDetail.failReason} —— 下面显示的是上次查到的数`} />
        )}
        <Input.Search
          allowClear
          placeholder="按地址查(支持片段,不分大小写)"
          style={{ width: 320, marginBottom: 12 }}
          value={chainDetailQ}
          onChange={(e) => setChainDetailQ(e.target.value)}
        />
        <Table<TopAddr>
          rowKey="address" size="middle"
          scroll={{ x: sumColumnWidths(addrCols) }}
          columns={addrCols}
          dataSource={(chainDetail?.top ?? []).filter((a) => !chainDetailQ.trim() || a.address.toLowerCase().includes(chainDetailQ.trim().toLowerCase()))}
          pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
          locale={{ emptyText: <AdminEmpty text={chainDetailQ ? '没有匹配的地址 —— 试试更短的片段' : '这条链上没有待归集的地址'} /> }}
        />
        {(chainDetail?.dustCount ?? 0) > 0 && (
          <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
            另有 {chainDetail!.dustCount} 个地址合计 {chainDetail!.dustUsd != null ? formatUsd(chainDetail!.dustUsd) : '—'}(金额太小未列出;这里只列金额最大的前 50 个)
          </Text>
        )}
      </Modal>

      {/* 批次明细弹窗(2026-09-03 用户拍板:明细可能很多 —— 弹窗 + 服务端分页 + 查询)。
          查询按 txHash 或地址(from/to)子串匹配,大小写不敏感(浏览器复制的常是小写)。 */}
      <Modal
        open={detailBatch !== null}
        onCancel={() => setDetailBatch(null)}
        footer={null}
        width={1300}
        title={detailBatch && (
          <Space size={8}>
            <span>归集明细 · {detailBatch.label}</span>
            {detailBatch.isBatch ? <Tag>签名器一趟</Tag> : <Tag color="geekblue">未分批次</Tag>}
            <Text type="secondary" style={{ fontSize: 13, fontWeight: 400 }}>
              共 {detailBatch.count} 笔 {formatUsd(detailBatch.usd)} · {T.time(detailBatch.lastAt, '—')}
            </Text>
          </Space>
        )}
      >
        <Input.Search
          allowClear
          placeholder="按 txHash 或地址查(支持片段,不分大小写)"
          style={{ width: 360, marginBottom: 12 }}
          value={detailQ}
          onChange={(e) => setDetailQ(e.target.value)}
          onSearch={(v) => detailBatch && loadDetail(detailBatch, 1, detailPageSize, v)}
        />
        <Table<DetailRow>
          rowKey="id" size="middle" loading={detailLoading}
          // 备注列**不截断**(2026-09-04 用户实机指出「备注被省略了」):这一列装的是
          // 「为什么验真失败」,而那正是运营打开这个抽屉要读的唯一一句话 —— 截断它等于
          // 把这一列的用途取消掉。给足宽度让它换行,别人一律照常。
          // `scroll.x` = 各列宽之和(admin-design 规则:写和,不写 'max-content')。
          scroll={{ x: COL.datetime + COL.tag + COL.money + 260 + COL.tag + COL.tag + COL_NOTE }}
          columns={[
            { title: '时间', dataIndex: 'at', key: 'at', width: COL.datetime, render: (v: string) => T.cell(v) },
            { title: '币', dataIndex: 'tokenSymbol', key: 'token', width: COL.tag },
            { title: '金额', dataIndex: 'usd', key: 'usd', width: COL.money, align: 'right', render: (v: string) => <span style={{ fontFamily: 'monospace' }}>{formatUsd(v)}</span> },
            { title: '从 → 国库', key: 'route', width: 260, render: (_, x) => (
              <Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
                <Text copyable={{ text: x.fromAddress }} style={{ fontFamily: 'monospace', fontSize: 12 }}>{x.fromAddress.slice(0, 10)}…</Text>
                {' → '}{x.toAddress.slice(0, 10)}…{' '}<a href={x.txUrl} target="_blank" rel="noreferrer">tx</a>
              </Text>) },
            { title: <VerifyHeader />, dataIndex: 'status', key: 'status', width: COL.tag, render: (v: string) => <StatusTag status={`SWEEP_${v}`} /> },
            { title: '来源', dataIndex: 'source', key: 'source', width: COL.tag, render: (v: string) => (v === 'chain' ? <Tag color="geekblue">链上补录</Tag> : <Tag>签名器回报</Tag>) },
            { title: '备注', key: 'note', width: COL_NOTE, render: (_, x) => (
              x.verifyNote
                ? (
                  <Text type="danger" style={{ fontSize: 12, whiteSpace: 'normal' }}>
                    {x.verifyNote}{x.acknowledgedAt ? '(已核实)' : ''}
                    {/* T35:关联差错单号,点得到差错台。 */}
                    {x.exceptionId && (
                      <>
                        {' · '}
                        <a href="/admin/reconciliation/exceptions" target="_blank" rel="noreferrer">
                          差错单 {x.exceptionId.slice(0, 8)}…
                        </a>
                      </>
                    )}
                  </Text>
                )
                : '—') },
          ]}
          dataSource={detailRows}
          pagination={{ current: detailPage, pageSize: detailPageSize, total: detailTotal, showSizeChanger: true, hideOnSinglePage: true,
            onChange: (p, ps) => detailBatch && loadDetail(detailBatch, p, ps ?? detailPageSize, detailQ) }}
          locale={{ emptyText: <AdminEmpty text={detailQ ? '这个批次里没有匹配的 txHash / 地址 —— 试试更短的片段' : '这个批次里没有记录'} /> }}
        />
      </Modal>

      {/* 验真失败处置弹窗(T35):选原因 + 填说明,替代旧版一键「已核实,知悉」——
          经差错服务关单,严重单要第二个人批准(admin-design 规则:弹窗里写明)。 */}
      <Modal
        title="处置验真失败" open={ackTarget !== null} destroyOnHidden width={480}
        onCancel={() => { setAckTarget(null); ackForm.resetFields(); }}
        confirmLoading={ackSubmitting}
        onOk={submitAck}
        okText="提交"
      >
        {ackTarget && (
          <>
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 12 }}>
              tx <Text code>{ackTarget.txHash.slice(0, 18)}…</Text> {formatUsd(ackTarget.usd)} · {ackTarget.network}
              {ackTarget.note && <div style={{ marginTop: 4, color: '#d4380d' }}>↳ {ackTarget.note}</div>}
            </Text>
            <Alert
              type="warning" showIcon style={{ marginBottom: 12 }}
              message="「链上核不到」这一类按严重处理,需要另一位运营批准才会真正关闭;「金额不符」按一般处理,提交后直接关闭。"
            />
            <Form form={ackForm} layout="vertical" preserve={false}>
              <Form.Item name="reason" label="处置原因" rules={[{ required: true, message: '请选择处置原因' }]}>
                <Select placeholder="选择处置原因" options={SWEEP_ACK_REASON_OPTIONS} />
              </Form.Item>
              <Form.Item name="note" label="说明" rules={[{ required: true, whitespace: true, message: '请填写说明' }]}>
                <Input.TextArea rows={3} maxLength={500} showCount placeholder="写清楚你查过什么、为什么下这个判断" />
              </Form.Item>
            </Form>
          </>
        )}
      </Modal>
    </Space>
  );
}
