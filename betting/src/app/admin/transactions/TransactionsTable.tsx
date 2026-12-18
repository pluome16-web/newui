'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';
import { App, Card, Segmented, Space, Tag, Typography } from 'antd';
import { ProFormDateRangePicker, ProFormText } from '@ant-design/pro-components';
import { queryDateRange, queryText } from '@/lib/adminQuerySpec';
import type { ColumnsType } from 'antd/es/table';
import { AdminQueryFilter, AdminTable, useServerPage, serverPagination, applyPageParams } from '@/components/admin';
import { AdminEmpty, AdminPageHeader, useAdminTime } from '@/components/admin';
import { StatusTag, depositStatusKey } from '@/components/admin';

const { Title, Text, Link } = Typography;

interface Tx {
  id: string;
  kind: 'DEPOSIT' | 'WITHDRAWAL';
  username: string;
  channel: string;
  status: string;
  currency: string;
  amount: string;
  network: string | null;
  networkLabel: string | null;
  txHash: string | null;
  txUrl: string | null;
  createdAt: string;
}

type TypeFilter = '' | 'DEPOSIT' | 'WITHDRAWAL';

const TYPE_OPTIONS: { label: string; value: TypeFilter }[] = [
  { label: '全部', value: '' },
  { label: '充值', value: 'DEPOSIT' },
  { label: '提现', value: 'WITHDRAWAL' },
];

const short = (s: string, head = 8, tail = 6) => (s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s);

export function TransactionsTable({ initialRows, initialTotal }: {
  /** **首屏流水,服务端直出**(2026-08-27):省掉「挂载 → useEffect → 打接口」那一整个往返。 */
  initialRows?: Tx[];
  /** 首屏的**全集**条数(2026-08-30)—— 不带它的话分页器一开始显示"只有一页"。 */
  initialTotal?: number;
}) {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [rows, setRows] = useState<Tx[]>(initialRows ?? []);
  const [type, setType] = useState<TypeFilter>('');
  const [userQ, setUserQ] = useState('');
  const [idQ, setIdQ] = useState('');
  const [loading, setLoading] = useState(false);
  const { state: page, setState: setPage } = useServerPage({ total: initialTotal ?? 0 });

  const load = useCallback(
    async (t: TypeFilter, user: string, q: string, pg = page) => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        if (t) params.set('type', t);
        if (user.trim()) params.set('user', user.trim());
        if (q.trim()) params.set('q', q.trim());
        // 分页与日期区间(2026-08-30):改之前这一页硬顶 100 条、无日期筛选、无提示,
        // 运营查三个月前的一笔充值根本够不着。
        applyPageParams(params, pg);
        const res = await fetch(`/api/admin/transactions?${params}`);
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '加载失败');
        setRows(json.data.transactions);
        setPage((s) => ({ ...s, total: json.data.total ?? 0 }));
      } catch (e) {
        message.error(e instanceof Error ? e.message : '加载失败');
      } finally {
        setLoading(false);
      }
    },
    [message, page],
  );

  // Type filter reloads immediately; text search is submit-driven (below).
  // 首屏已由服务端直出,挂载时**不再重复拉一次**;换类型筛选照常拉。
  const seeded = useRef(!!initialRows);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    // 换类型档 = 换筛选条件:回第一页,日期与每页条数保留(2026-09-11)。原来沿用当前页码 ——
    // 在第 3 页切到「提现」取的是提现的第 3 页,不够三页就是一张空表,页码器还停在 3。
    const next = { ...page, page: 1 };
    setPage(next);
    load(type, userQ, idQ, next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type]);

  const columns: ColumnsType<Tx> = [
    // 「用户」是这张表**唯一的弹性列**(用户名长度真的会变),但给了上限(见列宽档位文件)。
    // 改前它是唯一没写 width 的列 —— antd 会让没写 width 的列瓜分剩余空间,
    // 于是 1920 屏下它把多出来的全吃了:宽 617 而只够用 77,白占 540px;
    // 同一张表里「渠道/链」和「单号」却各差 5–7px 放不下。
    { title: '用户', dataIndex: 'username', key: 'username', width: COL_NAME, ellipsis: true },
    {
      title: '类型',
      dataIndex: 'kind',
      key: 'kind',
      width: COL.num,
      render: (t: string) => (t === 'DEPOSIT' ? <Tag color="green">充值</Tag> : <Tag color="blue">提现</Tag>),
    },
    {
      title: '状态', dataIndex: 'status', key: 'status', width: COL.tag,
      // **同一列里有两种状态机**:充值走 DepositOrderStatus、提现走 TransactionStatus。
      // 按行的 kind 选键(2026-08-31 盘点 #7)—— 改之前这里走的那张表里
      // 一个充值状态都没登记,于是充值行显示的是灰色的英文 `CREDITED`/`CONFIRMING`。
      render: (s: string, r: Tx) => <StatusTag status={r.kind === 'DEPOSIT' ? depositStatusKey(s) : s} />,
    },
    {
      title: '金额',
      key: 'amount',
      width: COL.money,
      render: (_, t) => (
        <Space size={6}>
          <Text style={{ fontFamily: 'monospace' }}>{t.amount}</Text>
          <Text type="secondary">{t.currency}</Text>
        </Space>
      ),
    },
    { title: '渠道 / 链', dataIndex: 'channel', key: 'channel', width: COL.chain, render: (c: string) => c || <Text type="secondary">—</Text> },
    {
      title: '单号',
      dataIndex: 'id',
      key: 'id',
      width: COL.shortId,
      render: (id: string) => (
        <Text copyable={{ text: id }} style={{ fontFamily: 'monospace', fontSize: 12 }}>{short(id)}</Text>
      ),
    },
    {
      title: '链上交易',
      key: 'txHash',
      width: COL.shortId,
      render: (_, t) =>
        t.txHash ? (
          t.txUrl ? (
            <Link href={t.txUrl} target="_blank" style={{ fontFamily: 'monospace', fontSize: 12 }}>{short(t.txHash)}</Link>
          ) : (
            <Text copyable={{ text: t.txHash }} style={{ fontFamily: 'monospace', fontSize: 12 }}>{short(t.txHash)}</Text>
          )
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: '时间',
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: COL.datetime,
      render: (createdAt: string) => T.cell(createdAt),
    },
  ];

  return (
    <>
    <AdminPageHeader title="交易记录" desc="按用户查询充值与提现出入金流水(加密充值来自充值订单、提现来自出款交易,已合并展示)。" />
    <Space direction="vertical" size="large" style={{ width: '100%' }}>

      <Card>
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          {/* 主筛选(类型档)留在表单外、一次点击即生效 —— 折进查询表单会把
              「看提现」从一次点击变成两次(试点页 2026-08-09 已定,这里沿用)。 */}
          <Segmented<TypeFilter> options={TYPE_OPTIONS} value={type} onChange={(value) => setType(value)} />
          {/* 其余条件收进查询表单(2026-09-06「二档」):原来每改一个立刻发一次请求,
              设三个条件就是三次往返;现在填完点「查询」发一次。
              ⚠️ 日期仍是 `YYYY-MM-DD`,由后端按**租户时区**换算(ADR-42)——
              在这里换成 ISO 会按浏览器时区算,运营换个时区打开就看到偏移的数据。 */}
          <AdminQueryFilter
            onRefresh={() => load(type, userQ, idQ)} refreshing={loading}
            onQuery={(v) => {
              const [from, to] = queryDateRange(v.range);
              const nu = queryText(v.user); const nq = queryText(v.q);
              const next = { ...page, from, to, page: 1 };   // 换筛选条件要回第一页
              setUserQ(nu); setIdQ(nq); setPage(next);
              void load(type, nu, nq, next);
            }}
            onReset={() => {
              const next = { ...page, from: null, to: null, page: 1 };
              setUserQ(''); setIdQ(''); setPage(next);
              void load(type, '', '', next);
            }}
          >
            <ProFormDateRangePicker name="range" label="日期" fieldProps={{ allowEmpty: [true, true] }} />
            <ProFormText name="user" label="用户名" placeholder="按用户名查询" />
            <ProFormText name="q" label="单号" placeholder="按单号 / txHash 查询" />
          </AdminQueryFilter>
          <AdminTable<Tx> ghost
            rowKey={(r) => `${r.kind}-${r.id}`}
            columns={columns}
            dataSource={rows}
            loading={loading}
            // 总宽写**各列之和**而不是 `max-content`:后者会把表格拉到容器满宽,
            // 多出来的空间**全塞给没写 width 的列**(实测「用户」列因此膨胀到 607px、空闲 530)。
            // 写死之后大屏下表格右侧留白 —— 那是有意的,总比一列白占半屏好。
            scroll={{ x: COL_NAME + COL.num + COL.tag + COL.money + COL.chain + COL.shortId * 2 + COL.datetime }}
            locale={{ emptyText: <AdminEmpty text="没有匹配的流水 —— 换个用户或放宽筛选试试" /> }}
            // **受控的服务端分页**(2026-08-30):换页要回服务端取,不是在本地这 100 条里切。
            pagination={serverPagination(page, (p, ps) => {
              setPage((s) => ({ ...s, page: p, pageSize: ps }));
              void load(type, userQ, idQ, { ...page, page: p, pageSize: ps });
            })}
          />
        </Space>
      </Card>
    </Space>
    </>
  );
}
