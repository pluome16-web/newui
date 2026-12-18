'use client';
import { useState } from 'react';
import { App, Alert, Button, Card, Form, Input, Modal, Popconfirm, Select, Tooltip, Typography } from 'antd';
import { AdminTable, AdminEmpty, useAdminTime } from '@/components/admin';
import { COL, COL_NAME, COL_TEXT, COL_ADDRESS } from '@/lib/adminColumnWidths';
import { auditActionLabel } from '@/lib/auditActionLabels';

const { Title, Text } = Typography;

/**
 * 「收款地址黑名单」一节(2026-09-21,T51;PRD `2026-09-20-withdrawal-address-controls` §3.2)。
 *
 * **它不属于上面那张表单的「保存」**:添加 / 移除是**立即生效**的一次动作(各自打接口),
 * 所以它是独立的一张卡,而不是塞进「保存提现规则」那个按钮管辖的范围 —— 放进去的话运营会以为
 * 「加了地址还要再点保存」,或者以为保存按钮会顺带存它。
 *
 * 口径(原因必填 / 网络识别 / 规范化 / 重复添加)全在服务端,这里**不判任何一条**:
 * 客户端拿不到规范化函数(它要 `node:crypto`),抄一份必漂 —— 页面只做两件事:
 * 原因为空时把「添加」置灰并说清为什么,其余一律把服务端的话原样交给运营。
 */
export interface BlockedAddressItem {
  id: string;
  family: string;
  address: string;
  reason: string;
  createdById: string;
  /** 操作员邮箱;操作员已被删除时为 null。 */
  createdByLabel: string | null;
  createdAt: string;
}

interface AddForm { address?: string; family?: string; reason?: string }

const FAMILY_LABEL: Record<string, string> = { EVM: 'EVM(以太坊系)', TRON: 'Tron' };

export function BlockedAddressesSection({ initialItems }: { initialItems: BlockedAddressItem[] }) {
  const { message } = App.useApp();
  const T = useAdminTime();
  const [items, setItems] = useState<BlockedAddressItem[]>(initialItems);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [form] = Form.useForm<AddForm>();
  // 输入框里**这一刻**的值 —— 「添加」的置灰只认它,不认组件自己的 state 镜像。
  const address = Form.useWatch('address', form);
  const reason = Form.useWatch('reason', form);
  const addressBlank = !String(address ?? '').trim();
  const reasonBlank = !String(reason ?? '').trim();
  const blocked = addressBlank || reasonBlank;

  async function reload() {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/withdrawal-rules/blocked-addresses');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setItems(json.data.items);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }

  async function submit() {
    const v = form.getFieldsValue();
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/withdrawal-rules/blocked-addresses', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          address: String(v.address ?? '').trim(),
          reason: String(v.reason ?? ''),
          ...(v.family && v.family !== 'AUTO' ? { family: v.family } : {}),
        }),
      });
      const json = await res.json();
      // 失败必须透出原因(重复添加 / 识别不出网络 / 地址格式不对……都是服务端的话)。
      if (!json.ok) throw new Error(json.error || '添加失败');
      setItems(json.data.items);
      setOpen(false);
      message.success(`已加入黑名单:${json.data.added.address}`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '添加失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function remove(row: BlockedAddressItem) {
    setRemovingId(row.id);
    try {
      const res = await fetch(`/api/admin/withdrawal-rules/blocked-addresses?id=${encodeURIComponent(row.id)}`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '移除失败');
      setItems(json.data.items);
      message.success(`已移出黑名单:${row.address}`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '移除失败');
      void reload();
    } finally {
      setRemovingId(null);
    }
  }

  const columns = [
    {
      title: '收款地址', dataIndex: 'address', key: 'address', width: COL_ADDRESS,
      render: (v: string) => <Text copyable={{ text: v }} style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 }}>{v}</Text>,
    },
    { title: '网络', dataIndex: 'family', key: 'family', width: COL.tag, render: (v: string) => FAMILY_LABEL[v] ?? v },
    {
      title: '原因', dataIndex: 'reason', key: 'reason', width: COL_TEXT, ellipsis: true,
      render: (v: string) => <Tooltip title={v}><span>{v}</span></Tooltip>,
    },
    {
      title: '谁加的', dataIndex: 'createdByLabel', key: 'createdBy', width: COL_NAME, ellipsis: true,
      render: (v: string | null) => v ?? <Text type="secondary">已删除的操作员</Text>,
    },
    { title: '添加时间', dataIndex: 'createdAt', key: 'createdAt', width: COL.datetime, render: (v: string) => T.cell(v) },
    {
      title: '操作', key: 'ops', width: COL.ops(1), fixed: 'right' as const,
      render: (_: unknown, row: BlockedAddressItem) => (
        <Popconfirm
          title="确定把这个地址移出黑名单?"
          description="移出后,这个租户的玩家又可以提现到它、也可以把它绑进地址簿。这一步会留审计。"
          okText="移出" okButtonProps={{ danger: true, loading: removingId === row.id }} cancelText="取消"
          onConfirm={() => remove(row)}
        >
          <Button type="link" danger size="small" loading={removingId === row.id}>移除</Button>
        </Popconfirm>
      ),
    },
  ];
  const scrollX = COL_ADDRESS + COL.tag + COL_TEXT + COL_NAME + COL.datetime + COL.ops(1);

  const addButton = (
    <Button type="primary" disabled={blocked} loading={submitting}
      style={blocked ? { pointerEvents: 'none' } : undefined} onClick={submit}>
      加入黑名单
    </Button>
  );

  return (
    <Card style={{ marginTop: 16 }}>
      <Title level={5} style={{ marginTop: 0 }}>收款地址黑名单</Title>
      <Alert
        type="info" showIcon style={{ marginBottom: 16 }}
        message="发现被盗币 / 洗钱的收款地址时,在这里拉黑"
        description={
          <>拉黑后,<b>本租户任何玩家</b>都提现不到这个地址、也绑不进地址簿;玩家看到的是「该收款地址暂时无法使用,请联系在线客服」,
          不会告诉他这是黑名单。<b>每次都要写原因</b>,添加与移除都会留审计,被拦下的提现尝试也会在审计里留一条(操作类型显示为「{auditActionLabel('withdrawal.address_block.rejected')}」)。<b>没有到期时间</b>:移除才恢复。已经提交待审核的提现不会被追溯拦下。</>}
      />
      <AdminTable<BlockedAddressItem> ghost reload={reload}
        headerTitle={<Button type="primary" onClick={() => setOpen(true)}>添加地址</Button>}
        rowKey="id" loading={loading} columns={columns} dataSource={items}
        scroll={{ x: scrollX }}
        pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
        locale={{ emptyText: <AdminEmpty text="还没有拉黑任何收款地址 —— 发现可疑地址时,点「添加地址」" /> }}
      />

      <Modal
        open={open} title="把收款地址加入黑名单" destroyOnHidden onCancel={() => setOpen(false)}
        footer={[
          <Button key="cancel" onClick={() => setOpen(false)}>取消</Button>,
          blocked
            ? (
              <Tooltip key="ok" title={addressBlank ? '请先填写收款地址' : '请先填写拉黑原因 —— 事后能回答「这条为什么在这儿」的只有它'}>
                <span style={{ display: 'inline-block', cursor: 'not-allowed', marginInlineStart: 8 }}>{addButton}</span>
              </Tooltip>
            )
            : <span key="ok" style={{ display: 'inline-block', marginInlineStart: 8 }}>{addButton}</span>,
        ]}
      >
        {/* 每次打开都是一份**全新**的表单:弹窗 `destroyOnHidden`(关一次销毁一次)+ `preserve={false}`,
            初值走 `initialValues`,不写「打开时 setFieldsValue」—— 那一刻 <Form> 还没挂,值会丢
            (实机:网络下拉打开是空的),也会留一条 useForm 未连接的控制台报错。 */}
        <Form form={form} layout="vertical" preserve={false} initialValues={{ address: '', family: 'AUTO', reason: '' }}>
          <Form.Item name="address" label="收款地址" required extra="EVM 地址不分大小写,系统会统一格式后再记录;重复添加同一个地址不会产生第二条。">
            <Input placeholder="0x…(EVM)或 T…(Tron)" maxLength={120} autoComplete="off" />
          </Form.Item>
          <Form.Item name="family" label="网络" extra="一般不用选:系统按地址格式自动识别,识别不了时会提示你手动选。">
            <Select options={[
              { value: 'AUTO', label: '自动识别' },
              { value: 'EVM', label: FAMILY_LABEL.EVM },
              { value: 'TRON', label: FAMILY_LABEL.TRON },
            ]} />
          </Form.Item>
          <Form.Item name="reason" label="原因" required extra="内部留档,不会展示给玩家。">
            <Input.TextArea rows={3} maxLength={200} showCount placeholder="例如:被盗币地址,来自 XX 案件" />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
