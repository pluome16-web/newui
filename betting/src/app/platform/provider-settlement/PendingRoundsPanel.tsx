'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Card, Descriptions, Input, Modal, Space, Statistic, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, AdminTable, RefreshButton, useAdminTime } from '@/components/admin';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';

const { Text, Paragraph } = Typography;

// 结算页的「悬单」档(T09,PRD §3.4)。**平台侧**:作废是平台↔游戏方的商务动作,
// 租户运营不给 —— 页面挂在 `/platform/*` 下,接口另有 `isPlatform` + `providers.void` 两道闸。
//
// ── 这一档回答的问题与旁边那两档都不一样 ─────────────────────────────────────
//   · 逐日汇总 / 陈年未对上(T14):**对方认不认这笔账**(拿我方的局比对方的注单明细)
//   · 悬单(这里)      :**我方这一注有没有下文**(只看我方账本:有 BET,没有任何下文)
// 同一局可以同时上两张表,也可以只上一张。所以它们是两张表,不是一张表的两个筛选。
//
// 金额从接口拿到的是「分」的字符串(BigInt 安全序列化),这里只展示、不做金额运算。

interface PendingRow {
  key: string;
  provider: string; providerName: string;
  tenantId: string; tenantName: string;
  userId: string; username: string;
  gameCode: string | null; gameName: string | null;
  /** 定位这一局的两段:有局号按局号查,没有局号按第一笔下注的单号查。**不许在这里猜** —— 
   *  展示用的 `roundId` 是 `roundRef ?? txRef`,拿它回传就分不出该按哪一列查了。 */
  roundRef: string | null; txRef: string;
  roundId: string;
  betCents: string; betCount: number;
  firstBetAt: string; pendingHours: number;
}
interface TouchedRow {
  key: string; provider: string; providerName: string;
  tenantId: string; tenantName: string; userId: string; username: string;
  roundId: string; voidedAt: string; laterTypes: string[];
}
interface Data {
  pendingRoundHours: number;
  windowDays: number;
  from: string; cutoff: string;
  rows: PendingRow[];
  byProvider: Array<{ provider: string; name: string; rounds: number; betCents: string }>;
  truncatedTotal: number | null;
  voidedThenTouched: TouchedRow[];
  overflow: string | null;
  error: string | null;
  canVoid: boolean;
}

const usd = (cents: string | number | null | undefined) => {
  const n = BigInt(cents ?? 0);
  const neg = n < 0n; const abs = neg ? -n : n;
  return `${neg ? '-' : ''}$${(abs / 100n).toLocaleString()}.${String(abs % 100n).padStart(2, '0')}`;
};

/** 悬了多久,写成人话。列宽只有一档 `COL.num`,所以「3 天 4 小时」这种两段的写法放不下。 */
function ageText(hours: number): string {
  if (hours < 48) return `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}

export function PendingRoundsPanel() {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [d, setD] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  /** 正在确认作废的那一行;null = 弹窗关着。**原因存在 state 里**,因为空时按钮要真禁用,
   *  而 `modal.confirm` 的内容是静态的、拿不到输入的当前值(那正是「点了没反应」的来源)。 */
  const [voiding, setVoiding] = useState<PendingRow | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/admin/provider-settlement/pending', { cache: 'no-store' });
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

  const submitVoid = useCallback(async () => {
    if (!voiding || !reason.trim()) return;
    setSubmitting(true);
    try {
      const r = await fetch('/api/admin/provider-settlement/pending', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider: voiding.provider, tenantId: voiding.tenantId, userId: voiding.userId,
          gameCode: voiding.gameCode, roundRef: voiding.roundRef, txRef: voiding.txRef,
          reason,
        }),
      });
      const j = await r.json();
      // 失败必须透出对方给的原因,不吞(「这一局已经不是悬单了」正是运营需要看到的那句)。
      if (!r.ok) { message.error(j?.error ?? '作废失败'); return; }
      message.success(`已作废并退回 ${usd(j?.data?.refundedCents ?? voiding.betCents)}`);
      setVoiding(null); setReason('');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '作废失败');
    } finally {
      setSubmitting(false);
    }
  }, [voiding, reason, message, load]);

  // ⚠️ 每一列都写 width、且都取自档位常量;`scroll.x` = 各列宽之和(admin-design)。
  // 不写 width 的列会吞掉大屏上多出来的全部宽度;`scroll.x` 与列宽和对不上时,
  // `fixed:'right'` 会盖住它左边那一列 —— 两件事都只有打开浏览器才看得见。
  const cols: ColumnsType<PendingRow> = useMemo(() => [
    { title: '供应商', dataIndex: 'providerName', width: COL.tag, fixed: 'left' },
    { title: '租户', dataIndex: 'tenantName', width: COL_NAME, ellipsis: true },
    { title: '玩家', dataIndex: 'username', width: COL_NAME, ellipsis: true },
    {
      title: '游戏', dataIndex: 'gameName', width: COL_NAME, ellipsis: true,
      // 一格恒定一个元素(规范:元素数量随数据变 = 行高逐行不同)。目录里查不到名字时
      // 退回平台游戏码,再查不到给「—」—— 不是让这一格消失。
      render: (v: string | null, r) => v || r.gameCode || '—',
    },
    { title: '局号', dataIndex: 'roundId', width: COL.shortId, ellipsis: true },
    {
      title: '下注额', dataIndex: 'betCents', width: COL.money, align: 'right',
      render: (v: string, r) => (r.betCount > 1
        ? <Tooltip title={`${r.betCount} 笔下注的合计`}><Text strong>{usd(v)}</Text></Tooltip>
        : <Text strong>{usd(v)}</Text>),
    },
    { title: '下注时刻', dataIndex: 'firstBetAt', width: COL.datetime, render: (v: string) => T.dateTime(v) },
    {
      title: '悬了多久', dataIndex: 'pendingHours', width: COL.num, align: 'right',
      render: (v: number) => <Text type="danger">{ageText(v)}</Text>,
    },
    {
      title: '操作', key: 'act', width: COL.ops(1), fixed: 'right',
      render: (_: unknown, r) => (d?.canVoid
        ? <Button size="small" danger onClick={() => { setVoiding(r); setReason(''); }}>作废退回</Button>
        // 没有权限时说清是**权限**不够,而不是让这一格空着 —— 空格看起来像「这行不能操作」。
        : <Tooltip title="需要「作废三方悬单并退回本金」权限"><Text type="secondary">—</Text></Tooltip>),
    },
  ], [T, d?.canVoid]);
  const SCROLL_X = COL.tag + COL_NAME * 3 + COL.shortId + COL.money + COL.datetime + COL.num + COL.ops(1);

  const touchedCols: ColumnsType<TouchedRow> = [
    { title: '供应商', dataIndex: 'providerName', width: COL.tag, fixed: 'left' },
    { title: '租户', dataIndex: 'tenantName', width: COL_NAME, ellipsis: true },
    { title: '玩家', dataIndex: 'username', width: COL_NAME, ellipsis: true },
    { title: '局号', dataIndex: 'roundId', width: COL.shortId, ellipsis: true },
    { title: '作废于', dataIndex: 'voidedAt', width: COL.datetime, render: (v: string) => T.dateTime(v) },
    {
      title: '之后对方又发了', dataIndex: 'laterTypes', width: COL_NAME,
      render: (v: string[]) => <Space size={4} wrap>{v.map((t) => <Tag key={t} color="orange">{t}</Tag>)}</Space>,
    },
  ];
  const TOUCHED_X = COL.tag + COL_NAME * 2 + COL.shortId + COL.datetime + COL_NAME;

  const total = useMemo(
    () => (d?.byProvider ?? []).reduce((s, p) => s + BigInt(p.betCents), 0n).toString(),
    [d],
  );

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Paragraph type="secondary" style={{ marginBottom: 0 }}>
        {/* 文案里绝不写 markdown 的 `**` —— antd 的 Text 原样显示成字面星号(实机验收撞过) */}
        这里收的是<Text strong>我方账本上有下注、却一直没有下文的局</Text>:既没有派彩,也没有退款,
        也没有「局已完结」。玩家的钱卡在对方那儿,而账面是平的、一句报错都没有。
        判定是超过 <Text strong>{d?.pendingRoundHours ?? 24} 小时</Text>(平台级,在供应商卡上配),
        只看最近 <Text strong>{d?.windowDays ?? 90} 天</Text>内开出的局。
      </Paragraph>
      <Paragraph type="secondary" style={{ marginBottom: 0, fontSize: 13 }}>
        与上面「陈年未对上」<Text strong>不是同一件事</Text>:那一档问的是「对方认不认这笔账」
        (拿我方的局去比对方给的注单明细),这一档问的是「我方这一注有没有下文」(只看我方账本)。
        同一局可能同时出现在两张表里,也可能只出现在其中一张。
      </Paragraph>
      {/* D-112(2026-09-08 PO 接受):这段是「表里没有 ≠ 没问题」那句话的 cryptogame 版。
          不写出来的话,运营会把「这张表是空的」读成「cryptogame 一切正常」。 */}
      <Paragraph type="secondary" style={{ marginBottom: 0, fontSize: 13 }}>
        <Text strong>cryptogame 的局基本不会出现在这张表里</Text>,这是<Text strong>正常的</Text>:
        那家的结算消息只在派彩时发,<Text strong>全输的局天然一行都不产生</Text> ——
        所以「没有下文」在它那里就是「输了」,不是卡住了。它的局只在对方给的
        预定结算时刻还没到时才算还在等,而那通常远短于上面那个阈值。
        对方<Text strong>真丢了派彩</Text>的极少数局请走上面的「结算缺口」,用人工调额处理,
        <Text strong>不要在这里作废</Text> —— 输局的本金退回去就是退了一笔不该退的钱。
      </Paragraph>

      {d?.error && (
        <Alert type="error" showIcon message="悬单没有取出来" description={
          <span>{d.error} —— <Text strong>这不代表没有悬单</Text>。请先排查数据库连接,再刷新本页。</span>
        } />
      )}
      {d?.overflow && (
        <Alert type="warning" showIcon message="超出扫描上限,本次不出数" description={
          <span>{d.overflow}。半截的悬单表会让人以为剩下的都结清了,所以这里一条都不列。
            处置是缩短窗口天数,或把按局折叠下推进数据库 —— 请找技术。</span>
        } />
      )}
      {!!d?.truncatedTotal && (
        <Alert type="warning" showIcon
          message={`一共 ${d.truncatedTotal} 条悬单,下面只列了悬得最久的 ${d.rows.length} 条`}
          description="先处理这一批,处理完刷新会露出后面的。" />
      )}

      <Card size="small">
        <Space size="large" wrap>
          <Statistic title="悬单局数" value={d?.byProvider.reduce((s, p) => s + p.rounds, 0) ?? 0} />
          <Statistic title="卡住的下注额" value={d ? usd(total) : '—'} />
          <Statistic title="判定阈值" value={d ? `${d.pendingRoundHours} 小时` : '—'} />
          <Statistic title="扫描窗口" value={d ? `${d.windowDays} 天` : '—'} />
        </Space>
      </Card>

      {!!d?.byProvider.length && (
        <Card size="small" title="按供应商">
          <Space size="large" wrap>
            {d.byProvider.map((p) => (
              <Statistic key={p.provider} title={p.name} value={`${p.rounds} 局 · ${usd(p.betCents)}`} />
            ))}
          </Space>
        </Card>
      )}

      <Card size="small" title="悬单明细" extra={<RefreshButton onClick={load} loading={loading} />}>
        <AdminTable<PendingRow>
          ghost rowKey="key" loading={loading} columns={cols}
          dataSource={d?.rows ?? []} scroll={{ x: SCROLL_X }}
          pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
          locale={{
            emptyText: (
              <AdminEmpty text={
                `没有悬单 —— 最近 ${d?.windowDays ?? 90} 天内开出的三方局,`
                + `超过 ${d?.pendingRoundHours ?? 24} 小时还没有派彩、退款或完结的一局都没有。`
              } />
            ),
          }} />
      </Card>

      {!!d?.voidedThenTouched.length && (
        <Card size="small" extra={<RefreshButton onClick={load} loading={loading} />} title="作废之后对方又动了这一局">
          <Paragraph type="secondary" style={{ fontSize: 13 }}>
            我方作废等于对这一局下了结论并把本金退了。对方后来又动了这一局,
            说明<Text strong>两边对同一局的结论分叉了</Text>。作废之后再来的派彩、完结、重新结算会被
            <Text strong>拒收、不入账</Text>,不会出现在这里(拒收时另有风控标记与运营通知);
            对方发来的退款按已冲抵合计判,已经退过的本金不会再退第二次。
            这里列的是作废之后真正落了行的动作(如调整、重开局),以及拒收上线之前就已入账的记录 ——
            都要有人拿着局号去找对方核实。
          </Paragraph>
          <AdminTable<TouchedRow>
            ghost rowKey="key" loading={loading} columns={touchedCols}
            dataSource={d.voidedThenTouched} scroll={{ x: TOUCHED_X }}
            pagination={{ pageSize: 20, hideOnSinglePage: true }} />
        </Card>
      )}

      {/* ── 二次确认:动钱 / 不可逆 → Modal + 关键数字回显 + 原因必填(admin-design 弹层选型表)──
          用受控 Modal 而不是 `modal.confirm`:原因空时按钮要**真 disabled**,
          而 confirm 的内容是静态的,拿不到输入框的当前值。 */}
      <Modal
        open={!!voiding}
        title="作废这一局并把本金退回玩家?"
        okText="确认作废并退回"
        cancelText="取消"
        okButtonProps={{ danger: true, disabled: !reason.trim(), loading: submitting }}
        onOk={submitVoid}
        onCancel={() => { setVoiding(null); setReason(''); }}
        destroyOnHidden
      >
        {voiding && (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Descriptions size="small" column={1} bordered>
              <Descriptions.Item label="退回金额">
                <Text strong style={{ fontSize: 16 }}>{usd(voiding.betCents)}</Text>
                {voiding.betCount > 1 && <Text type="secondary">（{voiding.betCount} 笔下注的合计）</Text>}
              </Descriptions.Item>
              <Descriptions.Item label="退给">{voiding.username}（{voiding.tenantName}）</Descriptions.Item>
              <Descriptions.Item label="供应商 / 游戏">{voiding.providerName} · {voiding.gameName || voiding.gameCode || '—'}</Descriptions.Item>
              <Descriptions.Item label="局号"><Text code>{voiding.roundId}</Text></Descriptions.Item>
              <Descriptions.Item label="已悬">{ageText(voiding.pendingHours)}</Descriptions.Item>
            </Descriptions>
            <Alert type="warning" showIcon message="这一步会真的动钱,而且不能撤销"
              description="本金原路退回玩家余额,这一注产生的打码、VIP 经验、推广返佣、返水会一并回退。作废之后对方再发派彩、完结或重新结算,会被拒收、不入账(另落风控标记并通知运营);对方发来的退款按已冲抵合计判,已经退过的本金不会再退第二次;作废之后真正落了行的动作(如调整、重开局)会出现在下方「作废之后对方又动了这一局」里。" />
            <div>
              <Paragraph type="secondary" style={{ marginBottom: 4 }}>
                作废原因(必填)—— 事后要向游戏方追这笔钱时,唯一能问的就是它。
              </Paragraph>
              <Input.TextArea rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder="例如:对方 2026-09-05 邮件确认该局未成局,同意我方退回本金" />
            </div>
          </Space>
        )}
      </Modal>
    </Space>
  );
}
