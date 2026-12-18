'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { COL, COL_NAME, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import { LIST_PAGINATION } from '@/lib/adminTableSpec';
import { App, Card, Checkbox, Input, Space, Tabs, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AdminTable, AdminEmpty, AdminPageHeader, FilterBar, useAdminTime, usdCell,
  useServerPage, serverPagination, applyPageParams,
} from '@/components/admin';
import { ReferralFunnel } from './ReferralFunnel';

const { Paragraph, Text } = Typography;

/** 新规则按天明细的一行(PRD 2026-09-17-referral-turnover-commission §3.7)。 */
interface DailyRecord {
  id: string;
  dateKey: string;
  referrer: string;
  referee: string;
  level: number;
  venueName: string;
  categoryLabel: string;
  currency: string;
  turnoverCents: string;
  rateLabel: string;
  amountCents: string;
  /** 为什么是 0(人话);有钱的行为 null。 */
  zeroReason: string | null;
}

/** 旧规则(按净亏逐局,2026-09-17 之前)的一行。只读保留(PO 8A)。 */
interface LegacyRecord {
  id: string;
  referrer: string;
  referee: string;
  level: number;
  roundId: string | null;
  currency: string;
  amount: string;
  basisBps: number;
  ratePct: number;
  createdAt: string;
  amountCents: string;
}

interface ReferralSummary {
  referrer: string;
  currency: string;
  total: string;
  totalCents: string;
}

interface ListData<R> {
  records: R[];
  summary: ReferralSummary[];
  /** 明细在当前筛选下的**真总数**(不是这一页的条数)。 */
  total: number;
}

type Kind = 'daily' | 'legacy';

/**
 * 明细表(新按天 / 旧逐局共用同一套筛选、分页、取数)。两种明细的列不同,取数是同一个接口 `?kind=`。
 * 分页与两个筛选都在服务端(2026-09-11,返佣盘点 #6)。
 */
function ReferralDetail<R extends { id: string }>({ kind, columns, initial, onSummary, filterReferrer }: {
  kind: Kind;
  columns: ColumnsType<R>;
  initial?: ListData<R> | null;
  onSummary?: (s: ReferralSummary[]) => void;
  /** 汇总里点了某个推荐人 → 用他筛明细。 */
  filterReferrer?: { name: string; seq: number } | null;
}) {
  const { message } = App.useApp();
  const [records, setRecords] = useState<R[]>(initial?.records ?? []);
  const [loading, setLoading] = useState(!initial);
  // 搜索框里正在打的字与**已提交的筛选词**是两件事 —— 合成一个的话每敲一个字母就是一次请求。
  const [referrerInput, setReferrerInput] = useState('');
  const [referrer, setReferrer] = useState('');
  const [refereeInput, setRefereeInput] = useState('');
  const [referee, setReferee] = useState('');
  const [zeroOnly, setZeroOnly] = useState(false);
  const { state: page, setState: setPage } = useServerPage({ total: initial?.total ?? 0 });
  /** 换筛选条件要**回第一页** —— 不回的话会停在新条件下不存在的页码上,列表空着。 */
  const firstPage = useCallback(() => setPage((s) => ({ ...s, page: 1 })), [setPage]);
  const pageRef = useRef(page); pageRef.current = page;

  const load = useCallback(async (pg = pageRef.current) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ kind });
      if (referrer) qs.set('referrer', referrer);
      if (referee) qs.set('referee', referee);
      if (zeroOnly) qs.set('zeroOnly', '1');
      applyPageParams(qs, pg);
      const res = await fetch(`/api/admin/referrals?${qs.toString()}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setRecords(json.data.records);
      onSummary?.(json.data.summary);
      setPage((s) => ({ ...s, total: json.data.total ?? 0 }));
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [kind, referrer, referee, zeroOnly, setPage, message, onSummary]);

  // 首屏已由服务端直出,挂载时**不再重复拉一次**;筛选变了、手动刷新才走接口。
  const seeded = useRef(!!initial);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    void load();
  }, [load]);

  useEffect(() => {
    if (!filterReferrer) return;
    setReferrerInput(filterReferrer.name);
    setReferrer(filterReferrer.name);
    firstPage();
  }, [filterReferrer, firstPage]);

  const filtering = !!(referrer || referee || zeroOnly);
  return (
    <>
      {/* 按回车 / 点按钮才发;清空(×)只走 onChange,单独接,否则框空了列表还筛着上一个词。 */}
      <FilterBar onRefresh={load} refreshing={loading}>
        <Input.Search placeholder="推荐人:账号 / 昵称 / 玩家编号" allowClear enterButton="搜索" style={{ width: 300 }}
          value={referrerInput}
          onChange={(e) => { setReferrerInput(e.target.value); if (!e.target.value) { setReferrer(''); firstPage(); } }}
          onSearch={(v) => { setReferrer(v.trim()); firstPage(); }} />
        <Input.Search placeholder="被推荐人:账号 / 昵称 / 玩家编号" allowClear enterButton="搜索" style={{ width: 300 }}
          value={refereeInput}
          onChange={(e) => { setRefereeInput(e.target.value); if (!e.target.value) { setReferee(''); firstPage(); } }}
          onSearch={(v) => { setReferee(v.trim()); firstPage(); }} />
        {kind === 'daily' && (
          <Checkbox checked={zeroOnly} onChange={(e) => { setZeroOnly(e.target.checked); firstPage(); }}>只看没给佣金的</Checkbox>
        )}
      </FilterBar>
      <AdminTable<R> ghost
        rowKey="id"
        loading={loading}
        dataSource={records}
        columns={columns}
        locale={{ emptyText: <AdminEmpty text={filtering
          ? '没有匹配当前筛选的记录,试试放宽条件'
          : kind === 'daily' ? '还没有按天结算的佣金 —— 新规则生效后,下线的投注次日结算后出现在这里' : '没有旧规则的返佣记录'} /> }}
        pagination={serverPagination(page, (p, ps) => {
          const next = { ...page, page: p, pageSize: ps };
          setPage(next); void load(next);
        })}
        // scroll.x 由本组件按传进来的列求和。原先由两个调用方各手抄一串加法,
        // 按天明细加了「有效投注返佣比例」列后那串没改,少算 30(2026-09-24 横滚排查)。
        scroll={{ x: sumColumnWidths(columns) }}
      />
    </>
  );
}

export function ReferralsClient({ initialData }: {
  /** **首屏数据服务端直出**(2026-08-27):新规则按天明细 + 汇总。 */
  initialData?: ListData<DailyRecord> | null;
}) {
  const T = useAdminTime();
  const [summary, setSummary] = useState<ReferralSummary[]>(initialData?.summary ?? []);
  const [pick, setPick] = useState<{ name: string; seq: number } | null>(null);

  const summaryColumns: ColumnsType<ReferralSummary> = [
    {
      title: '推荐人', dataIndex: 'referrer', width: COL_NAME, ellipsis: true,
      render: (v: string) => <a onClick={() => setPick((p) => ({ name: v, seq: (p?.seq ?? 0) + 1 }))} title="查看他的佣金明细"><Text strong>{v}</Text></a>,
    },
    { title: '币种', dataIndex: 'currency', width: COL.num, render: (v: string) => <Text type="secondary">{v}</Text> },
    { title: '累计返佣', width: COL.money, dataIndex: 'total', align: 'right', render: (_: string, r) => usdCell(r.totalCents) },
  ];

  const dailyColumns: ColumnsType<DailyRecord> = [
    { title: '结算日', dataIndex: 'dateKey', width: COL.tag, render: (v: string) => <Text style={{ fontFamily: 'monospace' }}>{v}</Text> },
    { title: '推荐人', dataIndex: 'referrer', width: COL_NAME, ellipsis: true, render: (v: string) => <Text strong>{v}</Text> },
    { title: '被推荐人', dataIndex: 'referee', width: COL_NAME, ellipsis: true, render: (v: string) => <Text type="secondary">{v}</Text> },
    {
      title: '层级 · 场馆', key: 'venue', width: COL_TEXT, ellipsis: true,
      render: (_: unknown, r) => <Text type="secondary">{r.level} 级 · {r.categoryLabel} / {r.venueName}</Text>,
    },
    { title: '有效投注', dataIndex: 'turnoverCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    {
      title: '有效投注返佣比例', dataIndex: 'rateLabel', width: 160, align: 'right', // 表头定宽(金额档 130 放不下)
      render: (v: string) => <Text type="secondary" style={{ fontFamily: 'monospace' }}>{v}</Text>,
    },
    { title: '佣金', dataIndex: 'amountCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    {
      // 一格恒定一个元素:没给的写原因,给了的写「—」(admin-design:一格元素数不随数据变)。
      title: '未计原因', dataIndex: 'zeroReason', width: 170,
      render: (v: string | null) => (v ? <Tag style={{ marginInlineEnd: 0 }}>{v}</Tag> : <Text type="secondary">—</Text>),
    },
  ];

  const legacyColumns: ColumnsType<LegacyRecord> = [
    { title: '推荐人', dataIndex: 'referrer', width: COL_NAME, ellipsis: true, render: (v: string) => <Text strong>{v}</Text> },
    { title: '被推荐人', dataIndex: 'referee', width: COL_NAME, ellipsis: true, render: (v: string) => <Text type="secondary">{v}</Text> },
    { title: '层级', dataIndex: 'level', width: COL.num, align: 'right', render: (v: number) => <Text type="secondary">{v} 级</Text> },
    { title: '金额', width: COL.money, dataIndex: 'amount', align: 'right', render: (_: string, r) => usdCell(r.amountCents) },
    {
      title: '费率', width: COL.num, dataIndex: 'ratePct', align: 'right',
      render: (v: number) => <Text type="secondary" style={{ fontFamily: 'monospace' }}>{v.toFixed(2)}%</Text>,
    },
    {
      // 局号(盘点 #6):对账时追到「哪一局产生的这笔佣金」。长,按中位给宽、悬停看全。
      title: '局号', width: COL_TEXT, dataIndex: 'roundId', ellipsis: true,
      render: (v: string | null) => (v ? <Text type="secondary" style={{ fontFamily: 'monospace' }}>{v}</Text> : <Text type="secondary">—</Text>),
    },
    { title: '时间', width: COL.datetime, dataIndex: 'createdAt', render: (v: string) => T.cell(v) },
  ];

  const recordsView = (
    <Space direction="vertical" size={16} style={{ display: 'flex' }}>
      <Card title="返佣汇总">
        <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 0 }}>
          「累计返佣」是<b>该推荐人全部历史佣金的数据库求和</b>:新规则按天结算的佣金 + 新规则生效前按净亏逐局算的旧佣金
          (与玩家自己看到的、与转化漏斗页签同源,三处必然一致)。点推荐人的名字可以看他的佣金明细。
        </Paragraph>
        <AdminTable<ReferralSummary> ghost
          rowKey={(r) => `${r.referrer}-${r.currency}`}
          dataSource={summary}
          columns={summaryColumns}
          locale={{ emptyText: <AdminEmpty text="还没有返佣记录 —— 被推广人产生流水后会出现在这里" /> }}
          pagination={LIST_PAGINATION}
          scroll={{ x: COL_NAME + COL.num + COL.money }}
        />
      </Card>

      <Card title="佣金明细(按天)">
        <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 0 }}>
          一行 = 某推荐人某天从某个下线、某个场馆、第几级算出来的佣金。<b>没给佣金的行也列出来</b>,「未计原因」说明为什么
          (下线未达有效门槛 / 推荐人账号不可用 / 该场馆未配比例 / 投注太小 / 已达封顶)。
        </Paragraph>
        <ReferralDetail<DailyRecord> kind="daily" columns={dailyColumns} initial={initialData}
          onSummary={setSummary} filterReferrer={pick} />
      </Card>
    </Space>
  );

  const legacyView = (
    <Card title="旧规则明细(只读)">
      <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 0 }}>
        新规则生效前按被推荐人<b>每局净亏</b>计佣的记录,仅供查询。新规则生效后不再产生这类记录;
        这些佣金已计入上面的「累计返佣」,已算出的待领佣金玩家仍可照常领取。
      </Paragraph>
      <ReferralDetail<LegacyRecord> kind="legacy" columns={legacyColumns} />
    </Card>
  );

  return (
    <div>
      <AdminPageHeader title="推广返佣" desc="查看返佣汇总、按天明细、旧规则明细与转化漏斗;比例与门槛在「返佣设置」页配置。" />

      <Tabs
        items={[
          { key: 'records', label: '返佣记录', children: recordsView },
          { key: 'legacy', label: '旧规则明细', children: legacyView },
          { key: 'funnel', label: '转化漏斗', children: <ReferralFunnel /> },
        ]}
      />
    </div>
  );
}
