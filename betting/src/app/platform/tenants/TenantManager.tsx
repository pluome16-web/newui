'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { COL, COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';
import {
  App,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AdminTable, AdminEmpty, AdminPageHeader, FilterBar, StatusTag, tenantStatusKey } from '@/components/admin';
import { isLaunched, launchGapLabel, pendingLaunchSteps } from '@/lib/tenantLaunch';
import { playerSiteUrl, type SiteOrigin } from '@/lib/adminSiteUrl';
import { TZ_OPTIONS } from '@/lib/tenantTimezone';
import { ACCOUNT_CURRENCY } from '@/lib/money';

interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: string;
  // 已不由表单填写(固定 USD),保留字段是为了提交体的形状不变
  defaultCurrency?: string;
  userCount: number;
  domains: string[];
  /** 已上架游戏数(租户的动作) */
  publishedGames: number;
  /** **平台已授权**游戏数 —— 与 domains、publishedGames 一起决定「开张了没有」 */
  allowedGames: number;
  config?: Record<string, unknown> | null;
}

interface CreateValues {
  slug: string;
  name: string;
  defaultCurrency: string;
  adminEmail: string;
  adminPassword: string;
  /** 结算时区(UTC 偏移分钟)。**必填**,见弹窗里的说明。 */
  timezone: number;
}



export function TenantManager({ initialTenants, siteOrigin }: {
  // **首屏租户列表,服务端直出**(2026-08-27)。新建/停用之后照常重新拉。
  initialTenants?: Tenant[];
  /**
   * 玩家站地址的协议与端口,**由服务端从本次请求算好传下来**。
   * 不许在这里读 `window.location` —— 服务端拿不到,两边算出的字符串不同 = 水合失败
   * (2026-08-27 就是这么炸的一次,见 `lib/adminSiteUrl` 的说明)。
   */
  siteOrigin: SiteOrigin;
}) {
  const router = useRouter();
  const { message, modal } = App.useApp();
  const [form] = Form.useForm<CreateValues>();
  const [tenants, setTenants] = useState<Tenant[]>(initialTenants ?? []);
  const [loading, setLoading] = useState(!initialTenants);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/tenants');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setTenants(json.data.tenants as Tenant[]);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message]);

  // 首屏已由服务端直出,挂载时**不再重复拉一次**;新建/停用之后照常 `load()`。
  const seeded = useRef(!!initialTenants);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    load();
  }, [load]);

  async function onCreate(values: CreateValues) {
    setCreating(true);
    try {
      const body: Record<string, unknown> = {
        slug: values.slug.trim(),
        name: values.name.trim(),
        // 币种不由表单决定 —— 见上面那段说明。服务端同样只认 USD。
        defaultCurrency: ACCOUNT_CURRENCY,
        adminEmail: values.adminEmail.trim(),
        adminPassword: values.adminPassword,
        timezone: values.timezone,
      };
      const res = await fetch('/api/admin/tenants', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '创建失败');
      setOpen(false);
      form.resetFields();
      await load();
      // ── 开完户**不是**能用了 ────────────────────────────────────────────
      // 此前这里只弹一句「已创建租户 X,管理员账号:Y」,读起来像已经能用了。
      // 实际上新租户零域名、零上架,而**没绑域名时那个租户的管理员无处可登**
      // (后台按域名分离)—— 平台侧此前没有任何地方说过这件事。
      // 所以改成一个必须读一下的落点:待办 + 直达入口。判定与文案来自 `tenantLaunch.ts`,
      // 与列表那一列、详情页那条提示同一份。
      const steps = pendingLaunchSteps({ domains: 0, allowedGames: 0, publishedGames: 0 });
      const newId = json.data?.id as string | undefined;
      modal.success({
        title: `租户「${values.name.trim()}」已创建`,
        width: 560,
        okText: newId ? '去完成开张设置' : '知道了',
        onOk: () => { if (newId) router.push(`/platform/tenants/${newId}`); },
        ...(newId ? { cancelText: '稍后再说', okCancel: true } : {}),
        content: (
          <div>
            <Typography.Paragraph style={{ marginBottom: 8 }}>
              管理员账号 <Typography.Text code>{values.adminEmail.trim()}</Typography.Text> 已开通,
              <strong>该账号首次登录会被要求修改密码</strong>。
            </Typography.Paragraph>
            <Typography.Paragraph type="warning" style={{ marginBottom: 8 }}>
              还差 {steps.length} 步这个租户才能用:
            </Typography.Paragraph>
            <ol style={{ paddingLeft: 20, margin: 0 }}>
              {steps.map((x) => (
                <li key={x.key} style={{ marginBottom: 6 }}>
                  <strong>{x.label}</strong>
                  <div style={{ fontSize: 12, color: '#8c8c8c' }}>{x.why}</div>
                </li>
              ))}
            </ol>
          </div>
        ),
      });
    } catch (e) {
      message.error(e instanceof Error ? e.message : '创建失败');
    } finally {
      setCreating(false);
    }
  }

  async function toggleStatus(t: Tenant) {
    const next = t.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    try {
      const res = await fetch(`/api/admin/tenants/${t.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: next }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      message.success(next === 'SUSPENDED' ? '已停用租户' : '已启用租户');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    }
  }

  const columns: ColumnsType<Tenant> = [
    { title: '名称', width: COL_NAME, dataIndex: 'name', key: 'name' },
    { title: '租户编号', width: COL.shortId, dataIndex: 'slug', key: 'slug', render: (v: string) => <Typography.Text type="secondary">{v}</Typography.Text> },
    { title: '币种', width: COL.num, dataIndex: 'defaultCurrency', key: 'defaultCurrency' },
    { title: '用户数', width: COL.num, dataIndex: 'userCount', key: 'userCount', align: 'right' },
    {
      title: '前台访问地址',
      width: COL_NAME + 60,
      dataIndex: 'domains',
      key: 'domains',
      render: (domains: string[]) =>
        domains?.length ? (
          <Space direction="vertical" size={0}>
            {domains.map((h) => (
              <Typography.Link key={h} href={playerSiteUrl(h, siteOrigin)} target="_blank" rel="noreferrer" style={{ fontFamily: 'monospace' }}>
                {playerSiteUrl(h, siteOrigin)}
              </Typography.Link>
            ))}
          </Space>
        ) : (
          <Typography.Text type="secondary">未绑定 —— 点「详情」进去绑定</Typography.Text>
        ),
    },
    {
      // 「开张」与「状态」是**两件事**,不能合成一列:状态说的是平台有没有把它关掉,
      // 开张说的是这个租户到底能不能用。一个刚开完户的租户状态是「运营中」而实际
      // 谁也进不去 —— 那正是这一列存在的理由(2026-08-27 逐模块盘点)。
      title: '开张',
      key: 'launch',
      // 120 = COL.tag:标签本身 3 个字,下面那行「缺:域名、上架」12px 约 96px,放得下。
      // 给到 150 会把表宽推到 1200,在 1350 屏上多压出一截横滚 —— 横滚是允许的,
      // 但不该由一列冗余宽度换来。
      width: COL.tag,
      render: (_: unknown, t: Tenant) => {
        const st = { domains: t.domains?.length ?? 0, allowedGames: t.allowedGames ?? 0, publishedGames: t.publishedGames ?? 0 };
        if (isLaunched(st)) return <Tag color="green">已开张</Tag>;
        return (
          <Space direction="vertical" size={0}>
            <Tag color="orange">未开张</Tag>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{launchGapLabel(st)}</Typography.Text>
          </Space>
        );
      },
    },
    {
      title: '状态',
      width: COL.tag,
      dataIndex: 'status',
      key: 'status',
      render: (v: string) => <StatusTag status={tenantStatusKey(v)} fallback={v} />,
    },
    {
      // (2026-07-31 批 5)原来这里是「配置」「配置游戏」两个按钮,各开一层抽屉,
      // 而配置抽屉里还能再开游戏抽屉 —— 现在统一进详情页,一个租户的全貌在一个地址上。
      title: '操作',
      key: 'action',
      width: 170,
      fixed: 'right',
      render: (_: unknown, t: Tenant) => (
        <Space size={4}>
          <Link href={`/platform/tenants/${t.id}`}><Button size="small" type="link">详情</Button></Link>
          <Popconfirm
            title={t.status === 'ACTIVE' ? '停用该租户?' : '启用该租户?'}
            description={t.status === 'ACTIVE' ? '停用后该租户的玩家将无法访问站点。' : undefined}
            okText="确定"
            cancelText="取消"
            onConfirm={() => toggleStatus(t)}
          >
            <Button size="small" type="link" danger={t.status === 'ACTIVE'}>
              {t.status === 'ACTIVE' ? '停用' : '启用'}
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const shown = tenants.filter((t) => !q
    || t.name.toLowerCase().includes(q.toLowerCase())
    || t.slug.toLowerCase().includes(q.toLowerCase()));

  return (
    <div>
      <AdminPageHeader
        title="租户管理"
        desc="平台开通与管理白标租户。点「详情」进租户档案:概览与配置、游戏授权、计费。"
      />

      <Card>
        <FilterBar>
          <Input.Search placeholder="搜索租户名 / 编号…" allowClear enterButton="搜索" style={{ width: 300 }}
            value={q} onChange={(e) => setQ(e.target.value)} onSearch={setQ} />
        </FilterBar>
        {/* 新建类主操作在列表工具栏左侧(2026-09-08 全后台统一,见 admin-design)。 */}
        <AdminTable<Tenant> ghost reload={load}
          headerTitle={<Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>新建租户</Button>}
          rowKey="id"
          columns={columns}
          dataSource={shown}
          loading={loading}
          scroll={{ x: sumColumnWidths(columns) }}
          pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
          locale={{ emptyText: <AdminEmpty text={q
            ? '没有匹配的租户,试试别的关键词'
            : '还没有开通任何租户 —— 点「新建租户」开通第一个'} /> }}
        />
      </Card>

      <Modal
        title="新建租户"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={creating}
        okText="新建租户"
        cancelText="取消"
        destroyOnHidden
      >
        <Form<CreateValues>
          form={form}
          layout="vertical"
          onFinish={onCreate}
          preserve={false}
        >
          <Form.Item
            label="租户编号"
            name="slug"
            rules={[{ required: true, message: '请输入租户编号' }]}
            extra="租户唯一英文编号:小写字母、数字、连字符,创建后不建议修改"
          >
            <Input placeholder="brand-a" />
          </Form.Item>
          <Form.Item
            label="名称"
            name="name"
            rules={[{ required: true, message: '请输入名称' }]}
          >
            <Input placeholder="品牌 A" />
          </Form.Item>
          {/* ── 币种不是一个可选项(2026-08-27 用户拍板)────────────────────────
              原来这里是个四选一的下拉,而 `tenant.defaultCurrency` **不驱动任何东西**:
              业务层零消费,玩家端零引用,余额/下注/派彩/账本一律 `ACCOUNT_CURRENCY = 'USD'`。
              也就是说运营选成 BTC,界面显示 BTC,而实际全是 USD —— 一个**假配置面**,
              比「少两个选项」糟得多(选了会让人以为余额真的按那个币种记)。
              产品口径:记账本位只有 USD,USDT/USDC 按 1:1 折算入账(见 `lib/rates.ts`)。
              以后真要多币种,是先让业务层读得懂它,再把这里放开 —— 不是反过来。 */}
          <Form.Item label="结算币种">
            <Input value="USD" disabled />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              全平台以 USD 记账。玩家充 USDT / USDC 等稳定币按 1:1 折成 USD 入账;充人民币按下单时锁定的牌价折算,牌价由租户在自己的后台填。
              目前不支持按租户选别的记账币种。
            </Typography.Text>
          </Form.Item>
          {/* **结算时区必填**(ADR-42 批五)。此前建租户落的是空配置,于是每个新品牌都
              静默继承平台默认 UTC+8 —— 开户的人从没被问过这个问题,而它决定这个品牌的
              「一天」从几点开始,并且**首笔真实充值之后就冻结了**,事后改要走平台强改。
              必填是唯一能保证「有人真的做过这个决定」的做法。 */}
          <Form.Item
            label="结算时区"
            name="timezone"
            rules={[{ required: true, message: '请选择结算时区' }]}
            extra="决定这个品牌的「一天」从几点开始:日结返水、签到、亏损返现、每日提现额度、全部报表都按它切。首笔真实充值后会冻结,请与客户确认后再选。"
          >
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="请选择(多数亚洲品牌用 UTC+8)"
              options={TZ_OPTIONS.map((o) => ({ value: o.minutes, label: `${o.label} · ${o.hint}` }))}
            />
          </Form.Item>

          <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
            租户管理员账号(平台为该租户开通,首位管理员可登录租户后台并自行新增其他角色账号)
          </Typography.Text>
          <Form.Item
            label="管理员邮箱(登录账号)"
            name="adminEmail"
            rules={[
              { required: true, message: '请输入管理员邮箱' },
              { type: 'email', message: '邮箱格式不正确' },
            ]}
          >
            <Input placeholder="admin@brand-a.com" autoComplete="off" />
          </Form.Item>
          <Form.Item
            label="管理员密码"
            name="adminPassword"
            rules={[
              { required: true, message: '请输入管理员密码' },
              { min: 8, message: '密码至少 8 位' },
            ]}
          >
            <Input.Password placeholder="至少 8 位" autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>

    </div>
  );
}
