'use client';
import { useState } from 'react';
import { Alert, Descriptions, Form, Input, Modal, Radio, Select, Space, Typography } from 'antd';
import { StatusTag, reconExceptionStatusKey, reconExceptionSeverityKey, useAdminTime } from '@/components/admin';

const { Text, Paragraph } = Typography;

// 「代玩家建单」弹窗(T19b,战役「对账优化」,PRD §4.5 客服侧)。客服填玩家与哈希 / 订单号 → 服务端当场点查一次 →
// 按结论建单(或并进已有的单)→ 这里**原样**显示结论、单号与「对玩家说」那一句。只建单,不入账、不改订单。
// 简单编辑 ≤6 字段用 Modal(admin-design 弹层选型表)。**只在打开时挂载**(调用方 `{open && …}`)+ `initialValues`:
// 每次打开都是新表单,不在点击处回填(admin-design「弹窗是另一种子形状」)。

export interface ReportPrefill {
  method: 'crypto' | 'fiat';
  player: string;
  network: string | undefined;
  txHash: string;
  orderRef: string;
}

interface FormValues {
  method: 'crypto' | 'fiat';
  player: string;
  network?: string;
  txHash?: string;
  orderRef?: string;
  claimedAmount?: string;
  note?: string;
}

export interface ReportResultView {
  outcome: 'credited' | 'not_accepted' | 'created' | 'merged' | 'recurred';
  conclusion: string | null;
  conclusionLabel: string;
  playerReply: string;
  detail: string;
  creditedAt: string | null;
  exception: { id: string; kind: string; kindLabel: string; dimension: string; severity: string; status: string; source: string } | null;
  player: { id: string; username: string };
}

const OUTCOME_TEXT: Readonly<Record<ReportResultView['outcome'], string>> = {
  credited: '这笔我方已入账,没有建单',
  // T8g(PO D-616):清单外代币不建单,「对玩家说」那一句由服务端结论表给。
  // T41:「不建单」的还有「低于最低充值额」一种,那一种的结果写法见 `outcomeText`。
  not_accepted: '这笔转的币本平台不收,没有建单',
  created: '已新建差错单',
  merged: '同一笔已有未关闭的差错单,已并进这张(加了一条反馈笔记),没有另建',
  recurred: '同一笔以前建过单,按原单处理(复现)',
};

/** 结果一栏。「不建单」按结论分两种说法(结论码与服务端结论表 `below_min` 同名)。 */
function outcomeText(r: ReportResultView): string {
  if (r.outcome === 'not_accepted' && r.conclusion === 'below_min') return '低于最低充值额,按规则不入账,没有建单';
  return OUTCOME_TEXT[r.outcome];
}

export function ReportMissingModal({ open, prefill, networks, onClose, onDone }: {
  open: boolean;
  prefill: ReportPrefill;
  networks: { value: string; label: string }[];
  onClose: () => void;
  /** 建单成功后:页面按这笔的哈希 / 单号重查,时间线上出现这张单。 */
  onDone: (q: { type: 'hash' | 'order'; q: string }) => void;
}) {
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ view: ReportResultView; q: { type: 'hash' | 'order'; q: string } } | null>(null);
  // 类型切换用本地状态,不用 `Form.useWatch`:结果页那一刻表单已卸载,watch 一个没挂上的实例会在控制台留警告。
  const [method, setMethod] = useState<'crypto' | 'fiat'>(prefill.method);
  const T = useAdminTime();

  const reset = () => { setError(null); setResult(null); setSubmitting(false); };

  async function submit() {
    let v: FormValues;
    try { v = await form.validateFields(); } catch { return; }
    setSubmitting(true);
    setError(null);
    const body = v.method === 'crypto'
      ? { method: 'crypto', player: v.player, network: v.network, txHash: v.txHash, claimedAmount: v.claimedAmount || null, note: v.note || null }
      : { method: 'fiat', player: v.player, orderRef: v.orderRef, claimedAmount: v.claimedAmount || null, note: v.note || null };
    let json: { ok: boolean; data?: ReportResultView; error?: string };
    try {
      const res = await fetch('/api/admin/reconciliation/trace/report', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      json = await res.json();
    } catch {
      setSubmitting(false);
      setError('网络错误或响应格式异常,请重试');
      return;
    }
    setSubmitting(false);
    if (!json.ok || !json.data) { setError(json.error ?? '建单失败'); return; }
    setResult({ view: json.data, q: v.method === 'crypto' ? { type: 'hash', q: (v.txHash ?? '').trim() } : { type: 'order', q: (v.orderRef ?? '').trim() } });
  }

  const finish = () => {
    const q = result?.q;
    onClose();
    reset();
    if (q) onDone(q);
  };

  return (
    <Modal
      open={open} title="代玩家建单(充值未到账)" width={640} destroyOnHidden
      onCancel={result ? finish : () => { onClose(); reset(); }}
      okText={result ? '完成,看这笔的时间线' : '点查并建单'}
      okButtonProps={{ loading: submitting }}
      cancelButtonProps={result ? { style: { display: 'none' } } : undefined}
      onOk={() => { if (result) finish(); else void submit(); }}
    >
      {result ? <ReportResult r={result.view} fmt={(v) => T.dateTime(v)} /> : (
        <Form<FormValues> form={form} layout="vertical" requiredMark={false}
          initialValues={{ method: prefill.method, player: prefill.player, network: prefill.network, txHash: prefill.txHash, orderRef: prefill.orderRef }}>
          <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
            提交后系统会当场向链上 / 通道查一次(最多 8 秒),按结论建差错单,并告诉你该对玩家说哪一句。只建单,不入账、不改订单;
            同一笔已有未关闭的单时不会另建,只在那张单上追加一条反馈(那张单记着的币种本平台不收时不追加,直接告诉你「不收」);
            该玩家这笔已入账时直接告诉你已入账。
          </Text>
          <Form.Item name="method" label="类型">
            <Radio.Group options={[{ value: 'crypto', label: '加密(按交易哈希)' }, { value: 'fiat', label: '法币(按订单号)' }]}
              onChange={(e) => setMethod(e.target.value as 'crypto' | 'fiat')} />
          </Form.Item>
          <Form.Item name="player" label="玩家(用户名或玩家 id)" rules={[{ required: true, whitespace: true, message: '请填写玩家' }]}>
            <Input allowClear placeholder="玩家的用户名或 id" />
          </Form.Item>
          {method === 'crypto' ? (
            <Space.Compact block>
              <Form.Item name="network" label="链" style={{ width: 200 }} rules={[{ required: true, message: '请选择链' }]}>
                <Select placeholder="选择链" options={networks} aria-label="选择链" />
              </Form.Item>
              <Form.Item name="txHash" label="交易哈希" style={{ flex: 1 }} rules={[{ required: true, whitespace: true, message: '请填写交易哈希' }]}>
                <Input allowClear placeholder="玩家给的交易哈希(大小写都行)" style={{ fontFamily: 'monospace' }} />
              </Form.Item>
            </Space.Compact>
          ) : (
            <Form.Item name="orderRef" label="订单号(我方单号或通道单号)" rules={[{ required: true, whitespace: true, message: '请填写订单号' }]}>
              <Input allowClear placeholder="我方单号或通道单号" style={{ fontFamily: 'monospace' }} />
            </Form.Item>
          )}
          <Form.Item name="claimedAmount" label={method === 'crypto' ? '玩家说的金额(币数,选填)' : '玩家说的金额(元,选填)'}
            rules={[{ pattern: /^\d+(\.\d+)?$/, message: '只能填数字(可带小数)' }]}>
            <Input allowClear placeholder="不确定就留空(留空不比对金额)" />
          </Form.Item>
          <Form.Item name="note" label="备注(选填,写进差错单)" rules={[{ max: 500, message: '备注最多 500 字' }]}>
            <Input.TextArea rows={2} placeholder="例如:玩家说 10 点左右转的,截图已存" />
          </Form.Item>
          {error && <Alert type="error" showIcon message="没有建单" description={error} data-report-error />}
        </Form>
      )}
    </Modal>
  );
}

function ReportResult({ r, fmt }: { r: ReportResultView; fmt: (v: string) => string }) {
  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }} data-report-result>
      <Alert
        type={r.outcome === 'credited' ? 'success' : r.outcome === 'not_accepted' ? 'warning' : 'info'} showIcon
        message="对玩家说"
        description={(
          <Paragraph copyable={{ text: r.playerReply }} style={{ margin: 0, fontSize: 15 }} data-report-reply>
            {r.playerReply}{r.outcome === 'credited' && r.creditedAt ? `(入账时间 ${fmt(r.creditedAt)})` : ''}
          </Paragraph>
        )}
      />
      {/* 标签列定宽不折行:实机 1440 下默认宽度把「点查结论」「差错单」折成两行。 */}
      <Descriptions size="small" column={1} bordered styles={{ label: { width: 96, whiteSpace: 'nowrap' } }}>
        <Descriptions.Item label="结果">{outcomeText(r)}</Descriptions.Item>
        <Descriptions.Item label="点查结论">{r.conclusionLabel}</Descriptions.Item>
        <Descriptions.Item label="说明"><span style={{ wordBreak: 'break-all' }}>{r.detail}</span></Descriptions.Item>
        <Descriptions.Item label="玩家">{r.player.username}</Descriptions.Item>
        <Descriptions.Item label="差错单">
          {r.exception ? (
            <Space size={4} wrap>
              <Text copyable={{ text: r.exception.id }} style={{ fontFamily: 'monospace', fontSize: 12 }} data-report-exception-id>{r.exception.id}</Text>
              <StatusTag status={reconExceptionStatusKey(r.exception.status)} fallback={r.exception.status} />
              <StatusTag status={reconExceptionSeverityKey(r.exception.severity)} fallback={r.exception.severity} />
              <Text type="secondary">{r.exception.dimension} · {r.exception.kindLabel}</Text>
            </Space>
          ) : <Text type="secondary">不建单</Text>}
        </Descriptions.Item>
      </Descriptions>
      <Text type="secondary">差错单由对账运营在差错台处理;你这边能在资金追踪的时间线上看到它的状态。</Text>
    </Space>
  );
}
