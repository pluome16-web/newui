'use client';
import { useEffect, useRef, useState } from 'react';
import { App, Button, Descriptions, Divider, Form, Input, Modal, Select, Space, Tooltip, Typography } from 'antd';
import { usdCell, useAdminTime } from '@/components/admin';
import type { ReconExceptionRow } from './types';

const { Text, Paragraph } = Typography;

/** 置灰按钮的悬停说明。**必须包一层可交互容器**——`<Tooltip><Button disabled /></Tooltip>`
 *  本身不弹提示(disabled 元素不触发鼠标事件),写法与理由见 `.claude/rules/admin-design.md`
 *  「反馈」节,先例 `src/app/admin/lottery/LotteryClient.tsx` 的同名组件。 */
export function DisabledWithReason({ reason, children }: { reason: string; children: React.ReactNode }) {
  return (
    <Tooltip title={reason}>
      <span style={{ display: 'inline-block', cursor: 'not-allowed' }}>{children}</span>
    </Tooltip>
  );
}

interface ClaimContext {
  claimable: boolean;
  refusal: string | null;
  facts: { network: string; txHash: string; logIndex: number; from: string; to: string; tokenSymbol: string; amount: string; valueBaseUnits: string } | null;
  diffUsdCents: string | null;
  arrivedAt: string | null;
  blockNumber: number | null;
  firstSeenAt: string;
}
interface PlayerOption { id: string; playerNo: string | null; username: string; displayName: string | null; status: string }

async function fetchJson(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || '操作失败');
  return json.data;
}

const mono = { fontFamily: 'ui-monospace, monospace', fontSize: 12 } as const;
const USER_STATUS_WORD: Record<string, string> = { SUSPENDED: '已停用', CLOSED: '已注销' };

/**
 * 差错台详情抽屉 ·「不明来款处置」一组(T12a,战役「对账优化」,D-586 / D-588)。
 * 认领给玩家(弹窗同屏核对发送方地址 · 交易哈希 · 到账时间;金额 / 代币只读、取自链上快照;选玩家只搜本租户;原因必填)
 * · 挂账 / 取消挂账(原因必填)。**不放「原路退回」**(一期不做,D-588)。确认不追回仍走「关闭」弹窗。
 */
export function InflowDisposal({ exception: e, onChanged }: { exception: ReconExceptionRow; onChanged: () => Promise<void> }) {
  const { message } = App.useApp();
  const T = useAdminTime();
  const [busy, setBusy] = useState(false);
  const [claimOpen, setClaimOpen] = useState(false);
  const [parkOpen, setParkOpen] = useState(false);
  const [ctx, setCtx] = useState<ClaimContext | null>(null);
  const [ctxError, setCtxError] = useState<string | null>(null);
  const [players, setPlayers] = useState<PlayerOption[]>([]);
  const [searching, setSearching] = useState(false);
  const searchSeq = useRef(0);
  const [claimForm] = Form.useForm<{ userId?: string; reason?: string }>();
  const [parkForm] = Form.useForm<{ reason?: string }>();

  const base = `/api/admin/reconciliation/exceptions/${e.id}`;
  const active = e.status === 'OPEN' || e.status === 'CLAIMED';
  const isCrypto = e.dimension === 'D01';
  const parked = !!e.parkedSince;
  const endedReason = e.status === 'PENDING_REVIEW' ? '已提交复核,复核结果出来前不能处置' : '这张单已经结束(已关闭 / 已自愈)';

  useEffect(() => {
    if (!claimOpen) return;
    setCtx(null); setCtxError(null); setPlayers([]);
    fetchJson(`${base}/claim-inflow`).then((d) => setCtx(d.context)).catch((err) => setCtxError(err instanceof Error ? err.message : '加载失败'));
  }, [claimOpen, base]);

  async function search(q: string) {
    const seq = ++searchSeq.current;
    if (!q.trim()) { setPlayers([]); return; }
    setSearching(true);
    try {
      const d = await fetchJson(`${base}/claim-inflow?q=${encodeURIComponent(q.trim())}`);
      if (seq === searchSeq.current) setPlayers(d.players);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '搜索失败');
    } finally {
      if (seq === searchSeq.current) setSearching(false);
    }
  }

  async function submitClaim() {
    const v = await claimForm.validateFields();
    setBusy(true);
    try {
      const d = await fetchJson(`${base}/claim-inflow`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userId: v.userId, reason: v.reason }),
      });
      if (d.pending) {
        message.success(`已提交审批(待审批)${d.overLimit ? ':超过人工入账单笔上限,必须另一个人批准' : ''}。${d.approverHint ?? ''}`);
      } else if (d.closed) {
        message.success(d.recovered ? '此前已入账,本次已补关差错单' : '已入账给玩家,差错单已按「已补入账」关闭');
      } else {
        message.warning(`已入账给玩家(订单 ${d.orderId}),但差错单关单失败:${d.closeError}。详见时间线,可对同一位玩家重试(不会重复入账)`);
      }
      setClaimOpen(false); // 弹窗 destroyOnHidden + 表单 preserve={false}:关掉即清空,不必再 resetFields(表单未挂载时调它 antd 会报警告)
      await onChanged();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '认领失败');
    } finally {
      setBusy(false);
    }
  }

  async function submitPark() {
    const v = await parkForm.validateFields();
    setBusy(true);
    try {
      await fetchJson(`${base}/park`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: parked ? 'unpark' : 'park', reason: v.reason, version: e.version }),
      });
      message.success(parked ? '已取消挂账' : '已挂账(状态不变,账龄照算;满 90 天自动升为严重)');
      setParkOpen(false);
      await onChanged();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  const claimDisabledReason = !active ? endedReason : !isCrypto ? '法币不明来款一期不支持认领(只支持加密充值链上勾对发现的不明来款)' : null;

  return (
    <>
      <Divider orientation="left" plain>不明来款处置</Divider>
      {parked ? (
        <Paragraph type="warning">
          挂账中(始于 {T.dateTime(e.parkedSince!)}):状态与账龄不变,满 90 天自动升为严重;挂着账也可以直接认领或确认不追回,处置成功会自动清掉挂账标记。
        </Paragraph>
      ) : null}
      <Space wrap style={{ marginBottom: 16 }}>
        {claimDisabledReason ? (
          <DisabledWithReason reason={claimDisabledReason}>
            <Button type="primary" disabled style={{ pointerEvents: 'none' }}>认领给玩家</Button>
          </DisabledWithReason>
        ) : (
          <Button type="primary" onClick={() => setClaimOpen(true)}>认领给玩家</Button>
        )}
        {active ? (
          <Button onClick={() => setParkOpen(true)}>{parked ? '取消挂账' : '挂账'}</Button>
        ) : (
          <DisabledWithReason reason={endedReason}>
            <Button disabled style={{ pointerEvents: 'none' }}>{parked ? '取消挂账' : '挂账'}</Button>
          </DisabledWithReason>
        )}
        <Text type="secondary">查不到是谁的钱先挂账;确实追不回的用上面的「关闭」选「确认不追回」(按门槛进复核)。</Text>
      </Space>

      <Modal
        title="认领给玩家" open={claimOpen} onCancel={() => setClaimOpen(false)} destroyOnHidden width={640}
        okText="提交认领" confirmLoading={busy} okButtonProps={{ disabled: !ctx?.claimable }} onOk={submitClaim}
      >
        {ctxError ? <Paragraph type="danger">{ctxError}</Paragraph> : null}
        {!ctx && !ctxError ? <Paragraph type="secondary">加载链上信息…</Paragraph> : null}
        {ctx ? (
          <>
            {!ctx.claimable ? <Paragraph type="danger">不能认领:{ctx.refusal}</Paragraph> : null}
            {ctx.facts ? (
              <Descriptions column={1} size="small" bordered style={{ marginBottom: 12 }}>
                <Descriptions.Item label="链">{ctx.facts.network}</Descriptions.Item>
                <Descriptions.Item label="交易哈希"><Text copyable style={mono}>{ctx.facts.txHash}</Text>(日志位 {ctx.facts.logIndex})</Descriptions.Item>
                <Descriptions.Item label="发送方地址"><Text copyable style={mono}>{ctx.facts.from || '—'}</Text></Descriptions.Item>
                <Descriptions.Item label="收款地址(本平台)"><Text copyable style={mono}>{ctx.facts.to}</Text></Descriptions.Item>
                <Descriptions.Item label="到账时间">
                  {ctx.arrivedAt ? T.dateTime(ctx.arrivedAt) : `链上时间取不到${ctx.blockNumber !== null ? `(区块 #${ctx.blockNumber})` : ''};首次发现 ${T.dateTime(ctx.firstSeenAt)}`}
                </Descriptions.Item>
                <Descriptions.Item label="金额(只读)">
                  <Text strong>{ctx.facts.amount} {ctx.facts.tokenSymbol}</Text>
                  <span style={{ marginLeft: 8 }}>{usdCell(ctx.diffUsdCents)}</span>
                </Descriptions.Item>
              </Descriptions>
            ) : null}
            <Form form={claimForm} layout="vertical" preserve={false} disabled={!ctx.claimable}>
              <Form.Item name="userId" label="认领给哪位玩家(只搜本租户)" rules={[{ required: true, message: '请选择玩家' }]}>
                <Select
                  showSearch allowClear filterOption={false} loading={searching}
                  placeholder="输入玩家编号(完整 10 位)/ 用户名 / 昵称 / Telegram 搜索"
                  onSearch={(q) => { void search(q); }}
                  notFoundContent={searching ? '搜索中…' : '输入后搜索本租户玩家'}
                  options={players.map((p) => ({
                    value: p.id,
                    label: `${p.username}${p.displayName && p.displayName !== p.username ? `(${p.displayName})` : ''} · 编号 ${p.playerNo ?? '—'}${p.status !== 'ACTIVE' ? ` · ${USER_STATUS_WORD[p.status] ?? p.status}` : ''}`,
                  }))}
                />
              </Form.Item>
              <Form.Item name="reason" label="认领原因" rules={[{ required: true, whitespace: true, message: '请填写认领原因' }]}>
                <Input.TextArea rows={3} maxLength={500} showCount placeholder="例如:玩家提供了转账截图,发送方地址与其历史充值地址一致" />
              </Form.Item>
            </Form>
            <Paragraph type="secondary" style={{ marginBottom: 0 }}>
              金额与代币取自链上记录,不能修改。单笔不超过人工入账单笔上限时按审批总开关处理(关着 = 提交即入账);超过上限一律要另一个人批准。入账后差错单自动以「已补入账」关闭。
            </Paragraph>
          </>
        ) : null}
      </Modal>

      <Modal
        title={parked ? '取消挂账' : '挂账等待'} open={parkOpen} onCancel={() => setParkOpen(false)} destroyOnHidden
        confirmLoading={busy} onOk={submitPark}
      >
        <Form form={parkForm} layout="vertical" preserve={false}>
          {!parked ? (
            <Paragraph type="secondary">挂账只打标记,不改状态、账龄照算;满 90 天自动升为严重并通知。挂着账也能直接认领或确认不追回。</Paragraph>
          ) : (
            <Paragraph type="secondary">只在挂错了时取消;要处置这笔钱直接认领或关闭即可,不必先取消挂账。</Paragraph>
          )}
          <Form.Item name="reason" label={parked ? '取消原因' : '挂账原因'} rules={[{ required: true, whitespace: true, message: '请填写原因' }]}>
            <Input.TextArea rows={3} maxLength={500} showCount />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
