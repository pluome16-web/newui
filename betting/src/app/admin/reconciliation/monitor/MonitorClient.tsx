'use client';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Col, Row, Statistic, Table, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { COL } from '@/lib/adminColumnWidths';
import { AdminPageHeader, AdminEmpty, AdminBlockErrorBoundary, useAdminTime, StatusTag, fuelLevelKey } from '@/components/admin';
import { formatUsd } from '@/lib/money';
import { lagPhrase } from '@/lib/chainLagSpec';

const { Text } = Typography;

// 「资金监控」页(T2,PRD 2026-09-22-reconciliation-system §5.1;战役「对账优化」T29)。
// 回答运营一个问题:**现在**有没有钱卡住?链、签名器、燃料够不够?
//
// 从旧的租户对账页顶部「资金对账与监控」搬来(不复制):卡单三线 · 各链扫描与落后 ·
// 扫链心跳 · 签名器 · 外部净头寸 · 「需要关注」提醒对应部分。偿付 / 账本 T28 起在
// 「资金安全」页(`/admin/reconciliation/safety`)。

interface KV { id: string; usd: string; network: string | null; minutes: number }
interface StuckQueued extends KV { payoutStatus: string; addressUrl: string | null; anchorSource: 'firstClaimed' | 'updatedAt' }
interface StuckSent extends KV { payoutStatus: string; txUrl: string | null; note: string | null }
interface LongConfirming { id: string; network: string | null; txUrl: string | null; minutes: number }

interface ChainRow {
  network: string; label: string; lastScannedBlock: number | null; advancedAt: string | null; advancedStaleMin: number | null;
  attemptedAt: string | null; outcome: string | null; detail: string | null; lagSec: number | null; lagStatus: 'up' | 'warn' | 'down' | null;
}

interface FuelRow { network: string; label: string; family: 'EVM' | 'TRON'; level: 'red' | 'yellow' | 'green' | 'unknown'; queuedCount: number; predictedTxCount24h: number; nativeBalance: string | null }

interface MonitorData {
  externalBalance: string; externalAsOf: string | null;
  anomalies: { stuckQueued: StuckQueued[]; stuckQueuedTotal: number; stuckSent: StuckSent[]; stuckSentTotal: number; longConfirming: LongConfirming[]; longConfirmingTotal: number };
  sweep: { mismatchCount: number };
  health: {
    watcherLastTick: string | null; watcherStale: boolean; chains: ChainRow[];
    signerConfigured: boolean;
    signerHeartbeat: { state: 'unconfigured' | 'ok' | 'stale'; lastSeenAt: string | null };
    thresholds: { stuckQueuedMin: number; stuckSentMin: number; watchStaleMin: number; signerStaleMs: number };
  };
  fuel: FuelRow[];
}

type MonitorState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; reason: string }
  | { kind: 'error'; reason: string }
  | { kind: 'ready'; data: MonitorData };

/** 原生币最小单位 → 小数字符串,纯展示用(不参与任何判定,判定已在服务端用 BigInt 算完)。
 *  EVM 原生币(ETH 系)18 位、TRON(TRX/sun)6 位 —— 字符串手算避免大数过 `Number` 精度丢失。 */
function formatNativeMinor(raw: string | null, family: 'EVM' | 'TRON'): string {
  if (raw === null) return '—';
  const decimals = family === 'EVM' ? 18 : 6;
  const neg = raw.startsWith('-');
  const digits = (neg ? raw.slice(1) : raw).padStart(decimals + 1, '0');
  const intPart = digits.slice(0, digits.length - decimals) || '0';
  const fracPart = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return `${neg ? '-' : ''}${intPart}${fracPart ? `.${fracPart}` : ''}`;
}

export function MonitorClient() {
  const [state, setState] = useState<MonitorState>({ kind: 'loading' });
  const load = useCallback(async () => {
    let res: Response;
    try {
      res = await fetch('/api/admin/reconciliation/monitor');
    } catch {
      setState({ kind: 'error', reason: '网络错误' });
      return;
    }
    let json: { ok: boolean; data?: MonitorData; error?: string };
    try {
      json = await res.json();
    } catch {
      setState({ kind: 'error', reason: '响应格式异常' });
      return;
    }
    if (json.ok && json.data) { setState({ kind: 'ready', data: json.data }); return; }
    if (res.status === 403) { setState({ kind: 'forbidden', reason: json.error ?? '无权限' }); return; }
    setState({ kind: 'error', reason: json.error ?? '加载失败' });
  }, []);
  // **只在进入页面时取一次 + 手动刷新**(T29 §1 第 7 条:旧页也没有自动轮询,本卡不新增)。
  useEffect(() => { load(); }, [load]);

  return (
    <div>
      <AdminPageHeader title="资金监控" desc="实时监控:卡在半路的出款 / 充值 · 各链扫描落后 · 签名器心跳 · 燃料水位 · 外部资金净头寸。偿付能力与账本自洽在「资金安全」页。" />
      <AdminBlockErrorBoundary label="资金监控">
        {state.kind === 'loading' && <Card loading />}
        {state.kind === 'forbidden' && <Card><Alert type="info" showIcon message="没有权限查看" description={state.reason} /></Card>}
        {state.kind === 'error' && <Card extra={<Button size="small" onClick={load}>重试</Button>}><Alert type="error" showIcon message="加载失败" description={state.reason} /></Card>}
        {state.kind === 'ready' && <MonitorBody data={state.data} onRefresh={load} />}
      </AdminBlockErrorBoundary>
    </div>
  );
}

function MonitorBody({ data: d, onRefresh }: { data: MonitorData; onRefresh: () => void }) {
  const T = useAdminTime();
  const { anomalies: a, health: h } = d;
  const anomalyCount = a.stuckQueuedTotal + a.stuckSentTotal + a.longConfirmingTotal + d.sweep.mismatchCount;
  const fuelBad = d.fuel.filter((f) => f.level === 'red' || f.level === 'yellow');
  const signerBad = h.signerConfigured && h.signerHeartbeat.state === 'stale';
  const needsAttention = h.watcherStale || anomalyCount > 0 || !h.signerConfigured || signerBad || fuelBad.length > 0;

  const moreNote = (total: number, shown: number, what: string) => total > shown
    ? <li key={`more-${what}`} style={{ listStyle: 'none' }}><Text type="secondary" style={{ fontSize: 12 }}>共 {total} 笔,此处按卡住时间从早到晚展示最早 {shown} 笔</Text></li>
    : null;

  const fuelColumns: ColumnsType<FuelRow> = [
    { title: '链', dataIndex: 'label', width: COL.chain },
    { title: '水位', dataIndex: 'level', width: COL.tag, render: (v: FuelRow['level']) => <StatusTag status={fuelLevelKey(v)} /> },
    { title: '待打款', dataIndex: 'queuedCount', width: COL.num, align: 'right' as const },
    { title: '日均笔数', dataIndex: 'predictedTxCount24h', width: COL.num, align: 'right' as const, render: (v: number) => v.toFixed(1) },
    {
      title: '金库原生币余额', key: 'nativeBalance', width: COL.money, align: 'right' as const,
      render: (_: unknown, r: FuelRow) => <span style={{ fontFamily: 'monospace' }}>{formatNativeMinor(r.nativeBalance, r.family)}</span>,
    },
  ];

  return (
    <>
      {needsAttention && (
        <Alert type={h.watcherStale || anomalyCount > 0 || signerBad || fuelBad.length > 0 ? 'warning' : 'info'} showIcon style={{ marginBottom: 16 }} message="需要关注"
          description={<ul style={{ margin: 0, paddingLeft: 18 }}>
            {h.watcherStale && <li>⚠️ 扫链 worker 可能已停(超 {h.thresholds.watchStaleMin} 分钟无心跳)—— 检查 <Text code>npm run worker</Text></li>}
            {a.stuckQueuedTotal > 0 && <li>{a.stuckQueuedTotal} 笔出款卡在「待打款」超 {h.thresholds.stuckQueuedMin} 分钟(已扣款、未打链)</li>}
            {a.stuckSentTotal > 0 && <li>{a.stuckSentTotal} 笔出款已广播超 {h.thresholds.stuckSentMin} 分钟未确认或打款存疑(需核对链上)</li>}
            {a.longConfirmingTotal > 0 && <li>{a.longConfirmingTotal} 笔充值长时间确认中</li>}
            {d.sweep.mismatchCount > 0 && <li>🔴 {d.sweep.mismatchCount} 笔归集回报与链上对不上 —— 去<a href="/admin/sweep">「资金归集」页</a>逐笔核对处置;若签名器密钥可能泄露,先换密钥</li>}
            {!h.signerConfigured && <li>未配置自动出款签名器(提现由运营人工打款后回填交易记录)</li>}
            {signerBad && <li>⚠️ 自动出款签名器已配置,但超过 {Math.round(h.thresholds.signerStaleMs / 1000)} 秒没有领单心跳 —— 检查签名器进程是否还在跑</li>}
            {fuelBad.map((f) => <li key={f.network}>{f.level === 'red' ? '🔴' : '⚠️'} {f.label} 燃料{f.level === 'red' ? '不足以支付当前排队' : '低于未来 24 小时预计需求'} —— 向金库补充原生币</li>)}
          </ul>} />
      )}
      <Row gutter={24} wrap style={{ marginBottom: 16 }}>
        <Col>
          <Statistic title="外部资金净头寸" value={formatUsd(d.externalBalance)} />
          <Text type="secondary" style={{ fontSize: 12 }}>系统账户余额,5 分钟一刷的快照</Text>
        </Col>
        <Col><Statistic title="扫链心跳" valueStyle={{ color: h.watcherStale ? '#ff4d4f' : '#52c41a' }} value={T.dateTime(h.watcherLastTick, '无')} /></Col>
        <Col>
          <Statistic
            title="签名器心跳"
            valueStyle={{ color: h.signerHeartbeat.state === 'stale' ? '#ff4d4f' : h.signerHeartbeat.state === 'ok' ? '#52c41a' : undefined }}
            value={h.signerHeartbeat.state === 'unconfigured' ? '未启用自动出款' : T.dateTime(h.signerHeartbeat.lastSeenAt, '从未领过单')}
          />
          {h.signerHeartbeat.state !== 'unconfigured' && (
            <Text type={h.signerHeartbeat.state === 'stale' ? 'danger' : 'secondary'} style={{ fontSize: 12 }}>
              {h.signerHeartbeat.state === 'stale' ? '停了' : '正常'}
            </Text>
          )}
        </Col>
      </Row>
      <Card title="燃料水位" style={{ marginBottom: 16 }} extra={<Button size="small" onClick={onRefresh}>刷新</Button>}>
        <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
          需求 = 未来 24 小时预计出款 + 归集笔数(近 7 日该链日均)× 单笔燃料上限(按链族保守估计)。
          余额低于「当前排队所需」标红,低于「未来 24 小时预计需求」标黄,取不到余额显示「核不了」(不当 0)。
        </Text>
        <Table<FuelRow> size="small" rowKey="network" pagination={false} dataSource={d.fuel} columns={fuelColumns}
          locale={{ emptyText: <AdminEmpty text="这个租户没有启用任何链" /> }}
          scroll={{ x: COL.chain + COL.tag + COL.num * 2 + COL.money }} />
      </Card>
      <Card title="各链扫描状态" style={{ marginBottom: 16 }}>
        {(h.chains ?? []).length === 0
          ? <div><Text type="secondary">这个租户没有启用任何链 —— 玩家拿不到充值地址</Text></div>
          : (
            <ul style={{ marginTop: 6, fontSize: 13, paddingLeft: 18 }}>
              {(h.chains ?? []).map((c) => {
                const bad = c.outcome === null || c.outcome === 'error' || c.outcome === 'no_rpc' || c.outcome === 'not_allowed';
                const what = c.outcome === null ? '从未扫描'
                  : c.outcome === 'ok' ? '正常'
                    : c.outcome === 'error' ? '扫描报错'
                      : c.outcome === 'no_rpc' ? '没配 RPC'
                        : c.outcome === 'not_allowed' ? '被测试网闸挡住' : c.outcome;
                return (
                  <li key={c.network}>
                    <Text strong>{c.label}</Text>{' '}
                    <Text type={bad ? 'danger' : 'success'}>{bad ? '🔴 ' : '✅ '}{what}</Text>
                    {c.lastScannedBlock !== null && (
                      <Text type="secondary">{' '}· 扫到 #{c.lastScannedBlock}
                        {c.advancedStaleMin !== null && `(${c.advancedStaleMin} 分钟前推进)`}</Text>
                    )}
                    {c.attemptedAt && <Text type="secondary">{' '}· 最近一次尝试 {T.time(c.attemptedAt, '')}</Text>}
                    {c.lagSec !== null
                      ? <Text type={c.lagStatus === 'down' ? 'danger' : c.lagStatus === 'warn' ? 'warning' : 'secondary'}>&nbsp;· {lagPhrase(c.lagSec)}</Text>
                      : <Text type="secondary">&nbsp;· 落后:暂无读数</Text>}
                    {c.detail && <div style={{ marginLeft: 4 }}><Text type="secondary" style={{ fontSize: 12 }}>{c.detail}</Text></div>}
                  </li>
                );
              })}
            </ul>
          )}
      </Card>
      {anomalyCount > 0 && (
        <Card title="异常明细">
          <ul style={{ marginTop: 6, fontSize: 13 }}>
            {a.stuckQueued.map((t) => <li key={t.id}>{t.payoutStatus === 'STALLED' ? '打款失败·待处理' : '待打款'} {t.minutes}min<Text type="secondary" style={{ fontSize: 12 }}>{t.anchorSource === 'firstClaimed' ? '(自首次领取)' : '(自最后变化)'}</Text> · <span style={{ fontFamily: 'monospace' }}>{formatUsd(t.usd)}</span> · {t.network} {t.addressUrl && <><a href={t.addressUrl} target="_blank" rel="noreferrer">地址</a></>} · <Text code>{t.id.slice(0, 10)}</Text></li>)}
            {moreNote(a.stuckQueuedTotal, a.stuckQueued.length, 'stuck-queued')}
            {a.stuckSent.map((t) => <li key={t.id}>{t.payoutStatus === 'DISPUTED' ? '打款存疑·待核实' : '已广播未确认'} {t.minutes}min · <span style={{ fontFamily: 'monospace' }}>{formatUsd(t.usd)}</span> {t.txUrl && <><a href={t.txUrl} target="_blank" rel="noreferrer">tx</a></>} · <Text code>{t.id.slice(0, 10)}</Text>{t.note && <div style={{ color: '#d4380d', marginLeft: 8 }}>↳ {t.note}</div>}</li>)}
            {moreNote(a.stuckSentTotal, a.stuckSent.length, 'stuck-sent')}
            {a.longConfirming.map((x) => <li key={x.id}>充值确认中 {x.minutes}min · {x.network} {x.txUrl && <><a href={x.txUrl} target="_blank" rel="noreferrer">tx</a></>}</li>)}
            {moreNote(a.longConfirmingTotal, a.longConfirming.length, 'long-confirming')}
          </ul>
        </Card>
      )}
    </>
  );
}
