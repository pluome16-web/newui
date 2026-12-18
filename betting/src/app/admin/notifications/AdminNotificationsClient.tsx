'use client';
import { AdminTable, AdminEmpty, AdminPageHeader, RefreshButton, fmtUsd, useAdminTime } from '@/components/admin';
import { COL, COL_NAME, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Form, Input, InputNumber, Popconfirm, Select, Space, Switch, Tabs, Tag, Typography } from 'antd';
import { SEGMENT_DIMS, describeSegment, type Segment, type SegmentDim } from '@/lib/segmentSpec';
import { randomId } from '@/components/ui/randomId';
import type { ColumnsType } from 'antd/es/table';

const { Title, Paragraph, Text } = Typography;

interface Announcement { id: string; title: string; body: string; published: boolean; pinned: boolean; createdAt: string }

export function AdminNotificationsClient({ isPlatform, tenants }: { isPlatform: boolean; tenants: { id: string; name: string }[] }) {
  return (
    <div>
      <AdminPageHeader
        title={isPlatform ? '通知租户' : '消息中心'}
        desc={isPlatform
          ? '给租户运营发平台公告与通知。发出后对方在自己后台看到。'
          : '给玩家发站内信与公告。可按玩家维度圈人定向发送 —— 与「营销活动」用同一套圈人条件。'}
      />
      {isPlatform ? (
        <>
          <Paragraph type="secondary">向租户后台操作员发送站内信(可选单个租户或全部租户)。</Paragraph>
          <Card><PlatformSend tenants={tenants} /></Card>
        </>
      ) : (
        <Tabs
          // 操作员自己的收件箱(原「平台通知」页签)已搬去「我的通知」(`/admin/inbox`,头像菜单里):
          // 它装的是发给**你这个账号**的通知,与「给玩家发站内信与公告」不是一件事,也不该要发信权限才够得着。
          items={[
            { key: 'send', label: '发送站内信', children: <Card><TenantSend /></Card> },
            { key: 'ann', label: '公告管理', children: <Announcements /> },
          ]}
        />
      )}
    </div>
  );
}

// ---- platform -> tenant operators ----------------------------------------
function PlatformSend({ tenants }: { tenants: { id: string; name: string }[] }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [scope, setScope] = useState<'tenant' | 'all'>('tenant');
  const [sending, setSending] = useState(false);

  async function submit(v: { scope: string; tenantId?: string; title: string; body: string }) {
    setSending(true);
    try {
      const res = await fetch('/api/admin/notifications', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: v.scope, tenantId: v.tenantId, title: v.title, body: v.body }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '发送失败');
      message.success(`已发送给 ${json.data.sent} 个租户`);
      form.resetFields();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '发送失败');
    } finally {
      setSending(false);
    }
  }

  return (
    <Form form={form} layout="vertical" initialValues={{ scope: 'tenant' }} onFinish={submit} style={{ maxWidth: 560 }}>
      <Form.Item name="scope" label="范围">
        <Select onChange={(v) => setScope(v)} options={[{ value: 'tenant', label: '指定租户' }, { value: 'all', label: '全部租户' }]} />
      </Form.Item>
      {scope === 'tenant' && (
        <Form.Item name="tenantId" label="租户" rules={[{ required: true, message: '请选择租户' }]}>
          <Select showSearch optionFilterProp="label" options={tenants.map((t) => ({ value: t.id, label: t.name }))} />
        </Form.Item>
      )}
      <Form.Item name="title" label="标题" rules={[{ required: true }]}><Input maxLength={120} /></Form.Item>
      <Form.Item name="body" label="内容" rules={[{ required: true }]}><Input.TextArea rows={4} maxLength={2000} /></Form.Item>
      <Button type="primary" htmlType="submit" loading={sending}>发送</Button>
    </Form>
  );
}

// ---- tenant -> its users -------------------------------------------------
function TenantSend() {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [target, setTarget] = useState<'all' | 'user' | 'segment'>('all');
  const [sending, setSending] = useState(false);
  // 群发提交幂等锚:切到 segment 时生成一次,发送成功才换新 —— 双击/重试都带同一个值。
  const [opRef, setOpRef] = useState('');
  const [batches, setBatches] = useState<BatchRow[]>([]);
  // 限制说明由服务端给(单源),客户端不另写一份 —— 两处各写必然漂
  const [notes, setNotes] = useState<{ notCausal: string; readerBias: string } | null>(null);

  const loadBatches = useCallback(async () => {
    const json = await fetch('/api/admin/notifications?batches=1').then((r) => r.json());
    if (json.ok) { setBatches(json.data.batches); setNotes(json.data.notes ?? null); }
  }, []);

  async function submit(v: { target: string; username?: string; title: string; body: string; segment?: Segment }) {
    setSending(true);
    try {
      const res = await fetch('/api/admin/notifications', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          target: v.target, username: v.username, title: v.title, body: v.body,
          ...(v.target === 'segment' ? { segment: cleanSegment(v.segment), opRef } : {}),
        }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '发送失败');
      if (json.data.duplicated) { message.warning('这批已发送过(重复提交被拦截)'); return; }
      message.success(v.target === 'segment' ? `已发送给 ${json.data.sent} 名玩家(高风险与非正常状态已自动剔除)` : '已发送');
      form.resetFields();
      setTarget('all');
      setOpRef(randomId());
      if (v.target === 'segment') loadBatches();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '发送失败');
    } finally {
      setSending(false);
    }
  }

  return (
    <Form form={form} layout="vertical" initialValues={{ target: 'all' }} onFinish={submit} style={{ maxWidth: 560 }}>
      <Form.Item name="target" label="接收对象">
        <Select
          onChange={(v) => { setTarget(v); if (v === 'segment') { setOpRef(randomId()); loadBatches(); } }}
          options={[
            { value: 'all', label: '全体用户' },
            { value: 'user', label: '指定用户' },
            { value: 'segment', label: '按玩家维度圈人(与营销活动同一套条件)' },
          ]}
        />
      </Form.Item>
      {target === 'user' && (
        <Form.Item name="username" label="用户名" rules={[{ required: true, message: '请填写用户名' }]}><Input /></Form.Item>
      )}
      {target === 'segment' && <SegmentFields />}
      <Form.Item name="title" label="标题" rules={[{ required: true }]}><Input maxLength={120} /></Form.Item>
      <Form.Item name="body" label="内容" rules={[{ required: true }]}><Input.TextArea rows={4} maxLength={2000} /></Form.Item>
      <Button type="primary" htmlType="submit" loading={sending}>发送站内信</Button>
      {target === 'segment' && batches.length > 0 && <BatchHistory batches={batches} notes={notes} />}
    </Form>
  );
}

// ---- 圈人条件(2026-08-05 与营销活动合流)---------------------------------
//
// **控件由维度注册表生成,页面里不写死任何一个维度**。写死的代价刚在这一批兑现:
// 营销活动能按流失分圈人,站内信不能 —— 而两边圈的是同一批玩家、用的是同一批物化列,
// 差别只是这个文件里少写了几个 `<Form.Item>`。运营的绕法是去用户列表筛出来一个个发。
//
// 前两个维度(价值档 / 生命周期)常用,直接铺开;其余收在「更多条件」里,
// 免得一个发消息的表单一上来就是九个筛选框。

/**
 * 提交前清掉空条件。留着的话它们会原样进 `NotificationBatch.conditions` ——
 * 那是一条**永久记录**,事后翻查「这批发给了谁」时,一堆 `{}` 只会让人以为条件丢了。
 * (功能上无所谓:服务端的 where 构建对空值一律跳过。)
 */
function cleanSegment(seg: Segment | undefined): Segment {
  const out: Record<string, unknown> = {};
  for (const d of SEGMENT_DIMS) {
    const v = (seg ?? {})[d.key];
    if (v == null) continue;
    if (d.kind === 'multi') {
      if (Array.isArray(v) && v.length) out[d.key] = v;
    } else {
      const r = v as { min?: number | null; max?: number | null };
      const kept: Record<string, number> = {};
      if (r.min != null) kept.min = r.min;
      if (r.max != null) kept.max = r.max;
      if (Object.keys(kept).length) out[d.key] = kept;
    }
  }
  return out as Segment;
}

function SegmentFields() {
  const [more, setMore] = useState(false);
  const [primary, rest] = [SEGMENT_DIMS.slice(0, 2), SEGMENT_DIMS.slice(2)];
  return (
    <>
      {primary.map((d) => <DimField key={d.key} dim={d} />)}
      {more
        ? rest.map((d) => <DimField key={d.key} dim={d} />)
        : (
          <Button type="link" size="small" style={{ padding: 0, marginBottom: 12 }} onClick={() => setMore(true)}>
            更多条件({rest.map((d) => d.label).join(' / ')})
          </Button>
        )}
      {/* 组合语义与两道红线。红线**不做成开关** —— 能勾掉的红线不是红线。 */}
      <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 12 }}>
        多个条件之间是「且」,同一条件内多选是「或」,留空表示不限。按发送那一刻的画像快照圈人,
        一次性发出(之后画像变化不追发)。<b>封禁/冻结账号与风控高风险玩家一律剔除,不可关闭</b>。
        画像口径见「画像维度配置」页;这些条件与「营销活动」的圈人条件是同一套。
      </Typography.Paragraph>
    </>
  );
}

/** 值集 → 占位符。太长就截断 —— 占位符是提示,不是清单(清单在下拉里)。 */
function placeholderOf(options: { value: string; label: string }[]): string {
  const s = options.map((o) => o.label).join(' / ');
  return s.length <= 26 ? s : `${s.slice(0, 25)}…`;
}

function DimField({ dim }: { dim: SegmentDim }) {
  const label = <span>{dim.label} <Text type="secondary" style={{ fontWeight: 400, fontSize: 12 }}>留空 = 不限</Text></span>;
  if (dim.kind === 'multi') {
    return (
      <Form.Item name={['segment', dim.key]} label={label} extra={dim.hint}>
        {/* 无固定值集的维度(注册地/标签)用 tags 模式:运营直接敲进去 */}
        {/* 占位符用**中文标签**,不用枚举值 —— 2026-08-05 实机验收当场看到的:
            生命周期那栏显示成 `new / inactive / churned …`,运营不认识这些词。
            单测、typecheck、E2E 全绿也发现不了,只有打开页面才看得见。 */}
        <Select
          mode={dim.options ? 'multiple' : 'tags'} allowClear
          placeholder={dim.options ? placeholderOf(dim.options) : '输入后回车'}
          options={dim.options}
        />
      </Form.Item>
    );
  }
  return (
    <Form.Item label={label} extra={dim.hint} style={{ marginBottom: 24 }}>
      <Space>
        <Form.Item name={['segment', dim.key, 'min']} noStyle>
          <InputNumber min={dim.numMin} max={dim.numMax} placeholder="最少" style={{ width: 110 }} addonAfter={dim.unit} />
        </Form.Item>
        <Text type="secondary">—</Text>
        <Form.Item name={['segment', dim.key, 'max']} noStyle>
          <InputNumber min={dim.numMin} max={dim.numMax} placeholder="最多" style={{ width: 110 }} addonAfter={dim.unit} />
        </Form.Item>
      </Space>
    </Form.Item>
  );
}

// ---- 群发效果归因(2026-08-02)---------------------------------------------
//
// 运营发完消息就在**同一个地方**看结果,不用换页面。
//
// ⚠️ 两句限制文案**必须显示**,不是免责声明是防止误读:
// 一个看起来像因果的数字,会让人据此加大群发力度,而实际可能毫无作用。
// 文案从服务端来(`broadcastAttribution.ts` 单源),客户端不另写一份 —— 两处各写会漂。

interface BatchRow {
  id: string; title: string; createdAt: string; matchedCount: number;
  /** 条件快照。2026-08-05 起是维度键;更早的批次是旧的复数键 —— `describeSegment` 认两种。 */
  conditions: unknown;
  phase: 'collecting' | 'closed'; daysLeft: number;
  readUsers: number; readRate: number | null;
  recipientDepositUsers: number; recipientDepositCents: string;
  readerDepositUsers: number; readerDepositCents: string;
}

const pct = (r: number | null) => (r === null ? '—' : `${(r * 100).toFixed(0)}%`);

function BatchHistory({ batches, notes }: { batches: BatchRow[]; notes: { notCausal: string; readerBias: string } | null }) {
  const T = useAdminTime();
  const cols: ColumnsType<BatchRow> = [
    { title: '时间', width: COL.datetime, dataIndex: 'createdAt', render: (v: string) => T.cell(new Date(v)) },
    { title: '标题', width: COL_NAME + 60, dataIndex: 'title' },
    {
      title: '圈人条件',
      width: COL_TEXT,
      // 与审批摘要共用同一个渲染函数 —— 审批时看到的条件与事后记录必须是同一句话
      render: (_, b) => describeSegment(b.conditions),
    },
    { title: '圈中', width: COL.num, dataIndex: 'matchedCount', align: 'right' },
    {
      title: '已读',
      width: COL.num,
      align: 'right',
      // 分母是圈中人数的**快照** —— 即使将来删了私信行,历史已读率也不会诡异地上升
      render: (_, b) => (b.matchedCount === 0 ? '—' : `${b.readUsers} (${pct(b.readRate)})`),
    },
    {
      title: '7 天内充值 · 收件人',
      width: COL.money,
      align: 'right',
      render: (_, b) => `${b.recipientDepositUsers} 人 / ${fmtUsd(BigInt(b.recipientDepositCents))}`,
    },
    {
      title: '7 天内充值 · 已读者',
      width: COL.money,
      align: 'right',
      // 已读者档只算「读了之后」的充值 —— 先充后读的那笔不是消息带来的
      render: (_, b) => `${b.readerDepositUsers} 人 / ${fmtUsd(BigInt(b.readerDepositCents))}`,
    },
    {
      title: '状态',
      // 「统计中 · 还剩 N 天」一个标签就比 `COL.tag` 长,单档放不下。
      width: COL.tag + 40,
      // **必须区分** —— 否则运营会拿一个还在涨的数字,去和一个已经固定的数字比
      render: (_, b) => (b.phase === 'closed'
        ? <Tag>已结束</Tag>
        : <Tag color="blue">统计中 · 还剩 {b.daysLeft} 天</Tag>),
    },
  ];

  return (
    <div style={{ marginTop: 20 }}>
      <Text strong style={{ fontSize: 13 }}>群发历史与效果</Text>
      {notes && (
        <Alert
          type="info" showIcon style={{ margin: '8px 0' }}
          message={notes.notCausal}
          description={notes.readerBias}
        />
      )}
      <AdminTable ghost
        rowKey="id" scroll={{ x: sumColumnWidths(cols) }} dataSource={batches}
        pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
        columns={cols}
        // 空态说清**为什么**空 —— 裸「暂无数据」让人分不出"还没发过"和"发过但没记上"
        locale={{ emptyText: <AdminEmpty text="还没有按档群发过。发一批之后,这里会显示它的已读率与 7 天内充值。" /> }}
      />
      <Text type="secondary" style={{ fontSize: 12 }}>
        2026-08-02 之前发出的群发没有批次标识,无法归因,不出现在这里。
      </Text>
    </div>
  );
}

// ---- announcements (公告) -------------------------------------------------
function Announcements() {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [rows, setRows] = useState<Announcement[]>([]);
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/announcements');
    const json = await res.json();
    if (json.ok) setRows(json.data.announcements);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function create(v: { title: string; body: string; pinned?: boolean }) {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/announcements', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: v.title, body: v.body, pinned: v.pinned ?? false }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '发布失败');
      message.success('已发布');
      form.resetFields();
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '发布失败');
    } finally {
      setSaving(false);
    }
  }

  async function patch(id: string, data: Record<string, unknown>) {
    try {
      const res = await fetch(`/api/admin/announcements/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    }
    await load();
  }
  async function remove(id: string) {
    await fetch(`/api/admin/announcements/${id}`, { method: 'DELETE' });
    await load();
  }

  const columns: ColumnsType<Announcement> = [
    { title: '标题', width: COL_NAME + 60, dataIndex: 'title', render: (v, r) => <span>{r.pinned && <Tag color="gold">置顶</Tag>}<Text strong>{v}</Text></span> },
    { title: '状态', width: COL.tag, dataIndex: 'published', render: (p: boolean, r) => <Switch checked={p} checkedChildren="已发布" unCheckedChildren="下架" onChange={(v) => patch(r.id, { published: v })} /> },
    { title: '置顶', width: COL.num, dataIndex: 'pinned', render: (p: boolean, r) => <Switch checked={p} onChange={(v) => patch(r.id, { pinned: v })} /> },
    { title: '时间', width: COL.datetime, dataIndex: 'createdAt', render: (v: string) => T.cell(v) },
    { title: '操作', width: COL.ops(2), key: 'ops', render: (_, r) => <Popconfirm title="删除该公告?" onConfirm={() => remove(r.id)}><Button size="small" type="link" danger>删除</Button></Popconfirm> },
  ];

  return (
    <Space direction="vertical" style={{ width: '100%' }} size="large">
      <Card title="发布公告(所有用户可见)">
        <Form form={form} layout="vertical" onFinish={create} style={{ maxWidth: 560 }}>
          <Form.Item name="title" label="标题" rules={[{ required: true }]}><Input maxLength={120} /></Form.Item>
          <Form.Item name="body" label="内容" rules={[{ required: true }]}><Input.TextArea rows={4} maxLength={4000} /></Form.Item>
          <Form.Item name="pinned" label="置顶" valuePropName="checked"><Switch /></Form.Item>
          <Button type="primary" htmlType="submit" loading={saving}>发布公告</Button>
        </Form>
      </Card>
      <Card title="已有公告" extra={<RefreshButton onClick={load} />}>
        <AdminTable<Announcement> ghost rowKey="id" dataSource={rows} columns={columns} scroll={{ x: sumColumnWidths(columns) }} pagination={{ pageSize: 10 }} locale={{ emptyText: <AdminEmpty text="还没有发过公告 —— 公告会显示在玩家端首页" /> }} />
      </Card>
    </Space>
  );
}
