'use client';
import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Form, Input, Modal, Space, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, AdminTable, StatusTag, merchantWithdrawalStatusKey } from '@/components/admin';
import { TenantDateTimePicker } from '@/components/admin/TenantDateTimePicker';
import { COL, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import { TimeCell, minorText, mono } from './fiatRunsShared';

const { Text } = Typography;

// 「余额粗核」页签里的**商户出金登记**(T10e 第②段,战役「对账优化」,台账 D-556 / D-562 / D-563)。
// 运营从通道商户余额提钱后在这里登记一笔 → 提交审批 → 另一人在审批中心批准后「已生效」→ 余额粗核判定时
// 从差额里扣掉。登记错了不改:让审批人驳回,再用同一个出金单号重新登记(旧的那条显示「已作废」)。
// 状态词只取全后台登记表 `STATUS_TAGS` 的 `MWR_*`(经 `merchantWithdrawalStatusKey`),不另写。

interface RegRow {
  id: string; channel: string; amountMinor: string; currency: string; withdrawnAt: string; externalRef: string;
  note: string | null; registeredByLabel: string; status: string; approvalRequestId: string | null;
  createdAt: string; confirmedAt: string | null;
}
interface ListData { rows: RegRow[]; total: number; page: number; pageSize: number }

const PAGE_SIZE = 10;
const AMOUNT_RE = /^\d+(\.\d{1,2})?$/;

/** 来得及 / 来不及(任务卡第 1 节第 5 条):登记表单旁固定写明这句时限。 */
export const DEADLINE_TEXT = '出金后第二个通道日切 + 30 分钟之前批准的登记,会在该窗口判定时自动扣掉、不建单;'
  + '晚于这个时刻才批准的,该窗口已建出「余额少了」的差错单 —— 到差错台用「登记为商户出金」关单,登记合计与差额在容差内时一人即可关。';

function columnsOf(): ColumnsType<RegRow> {
  return [
    { title: '出金时刻', dataIndex: 'withdrawnAt', width: COL.datetime, render: (v: string) => <TimeCell v={v} /> },
    { title: '金额', key: 'amount', width: COL.money, align: 'right' as const, render: (_: unknown, r) => mono(minorText(r.amountMinor, r.currency)) },
    { title: '出金单号', dataIndex: 'externalRef', width: COL.shortId, ellipsis: { showTitle: true }, render: (v: string) => mono(v) },
    { title: '状态', dataIndex: 'status', width: COL.tag, render: (v: string) => <StatusTag status={merchantWithdrawalStatusKey(v)} fallback={v} /> },
    { title: '登记人', dataIndex: 'registeredByLabel', width: COL.shortId, ellipsis: { showTitle: true } },
    {
      title: '审批单', key: 'approval', width: COL.shortId,
      render: (_: unknown, r) => (r.approvalRequestId
        ? <Tooltip title="到审批中心查看(待批的在「待我审」,已处理的在「历史」)"><a href="/admin/approvals">{mono(r.approvalRequestId.slice(-8))}</a></Tooltip>
        : <Text type="secondary">—</Text>),
    },
    { title: '备注', dataIndex: 'note', width: COL_TEXT, ellipsis: { showTitle: true }, render: (v: string | null) => v ?? <Text type="secondary">—</Text> },
  ];
}

interface FormValues { amount: string; withdrawnAt: string; externalRef: string; note?: string }

export function MerchantWithdrawalPanel({ channel, currency, onChanged }: { channel: string; currency: string; onChanged: () => void }) {
  const { message } = App.useApp();
  const [data, setData] = useState<ListData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm<FormValues>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ channel, page: String(page), pageSize: String(PAGE_SIZE) });
      const res = await fetch(`/api/admin/reconciliation/fiat/merchant-withdrawals?${q.toString()}`);
      const json = await res.json().catch(() => null) as { ok: boolean; data?: ListData; error?: string } | null;
      if (json?.ok && json.data) { setData(json.data); setError(null); } else setError(json?.error ?? `加载失败(${res.status})`);
    } catch {
      setError('网络错误,请重试');
    } finally {
      setLoading(false);
    }
  }, [channel, page]);
  useEffect(() => { void load(); }, [load]);

  const submit = async () => {
    let v: FormValues;
    try {
      v = await form.validateFields();
    } catch {
      return; // 校验没过:错误已标在各格下面,不再往外抛(否则控制台一条未处理的拒绝)
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/reconciliation/fiat/merchant-withdrawals', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel, currency, amount: v.amount.trim(), withdrawnAt: v.withdrawnAt, externalRef: v.externalRef, note: v.note ?? null }),
      });
      const json = await res.json().catch(() => null) as { ok: boolean; data?: { approverHint?: string }; error?: string } | null;
      if (!json?.ok) { message.error(json?.error ?? `提交失败(${res.status})`); return; }
      message.success(`已提交审批,另一人批准后生效${json.data?.approverHint ? `(${json.data.approverHint})` : ''}`);
      // 趁表单还挂着清空:不能只靠 destroyOnHidden(关闭动画没跑完时弹窗不卸载,再打开会带着上一笔);
      // 也别在弹窗关着时清(那时表单没连上,antd 会报「useForm 未连接」)。
      form.resetFields();
      setOpen(false);
      setPage(1);
      void load();
      onChanged();
    } catch {
      message.error('网络错误,请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const columns = columnsOf();
  return (
    <div style={{ marginBottom: 16 }}>
      <Space style={{ marginBottom: 8 }} wrap>
        <Button type="primary" onClick={() => setOpen(true)}>登记出金</Button>
        <Text type="secondary" style={{ fontSize: 12 }}>从通道商户余额提走的钱先登记,另一人批准后,余额粗核会从差额里扣掉这笔。</Text>
      </Space>
      {error && (
        <Alert type="error" showIcon style={{ marginBottom: 8 }} message="出金登记加载失败" description={error}
          action={<Button size="small" onClick={() => void load()}>重试</Button>} />
      )}
      <AdminTable<RegRow> ghost reload={load} rowKey="id" loading={loading} dataSource={data?.rows ?? []} columns={columns}
        headerTitle="出金登记"
        pagination={{ current: page, pageSize: PAGE_SIZE, total: data?.total ?? 0, hideOnSinglePage: true, showSizeChanger: false, onChange: setPage }}
        locale={{ emptyText: <AdminEmpty text="这个通道还没有登记过商户出金" /> }}
        scroll={{ x: sumColumnWidths(columns) }} />

      <Modal title="登记商户出金" open={open} onOk={() => void submit()} onCancel={() => setOpen(false)}
        confirmLoading={submitting} okText="提交审批" cancelText="取消" destroyOnHidden>
        <Alert type="info" showIcon style={{ marginBottom: 12 }} message="来得及 / 来不及" description={DEADLINE_TEXT} />
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item label={`金额(${currency})`} name="amount"
            extra="填商户余额实际少掉的数(通道若另收出金手续费,也算在里面)。"
            rules={[
              { required: true, message: '请填写出金金额' },
              { validator: (_, v: string) => (!v || (AMOUNT_RE.test(v.trim()) && !/^0+(\.0+)?$/.test(v.trim()))
                ? Promise.resolve() : Promise.reject(new Error('金额要大于 0,最多两位小数'))) },
            ]}>
            <Input placeholder="如 500.00" inputMode="decimal" style={{ fontFamily: 'monospace' }} />
          </Form.Item>
          <Form.Item label="出金时刻" name="withdrawnAt" rules={[{ required: true, message: '请选择出金时刻' }]}
            extra="按租户时区填写;不能晚于现在。">
            <TenantDateTimePicker disableFuture style={{ width: '100%' }} placeholder="选择出金时刻" />
          </Form.Item>
          <Form.Item label="出金单号" name="externalRef" rules={[{ required: true, whitespace: true, message: '请填写通道侧的出金单号' }]}
            extra="同一个单号只能有一笔待批或已生效的登记;被驳回后可以用同一个单号重新登记。">
            <Input placeholder="通道侧的出金 / 提现单号" style={{ fontFamily: 'monospace' }} maxLength={128} />
          </Form.Item>
          <Form.Item label="备注" name="note">
            <Input.TextArea rows={2} maxLength={500} placeholder="选填" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
