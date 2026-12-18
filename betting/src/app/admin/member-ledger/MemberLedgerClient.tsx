'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { App, Button, Card, Segmented, Select, Space, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ProFormDateRangePicker } from '@ant-design/pro-components';
import { queryDateRange } from '@/lib/adminQuerySpec';
import { COL, COL_TEXT } from '@/lib/adminColumnWidths';
import {
  AdminEmpty, AdminPageHeader, AdminQueryFilter, AdminTable, FilterBar, StatusTag, fmtUsd, usdCell, useAdminTime,
  useServerPage, serverPagination, applyPageParams,
} from '@/components/admin';
import { LEDGER_CATEGORIES, type LedgerCategory } from '@/lib/ledgerCategorySpec';
import { MEMBER_LEDGER_EXPORT_MAX } from '@/lib/memberLedgerSpec';
import { refCellOf, type RefKind } from '@/lib/walletRefCell';

const { Text } = Typography;

// 后台「会员账变」(PRD 2026-10-03-member-funds-and-ledger §3.2)。
// 每一行带变动前后余额;类型分组与玩家端「交易记录」同一份(`ledgerCategorySpec`)。

interface Member { id: string; username: string; playerNo: string | null }
interface Row {
  id: string;
  createdAt: string;
  kind: string;
  amountCents: string;
  balanceBeforeCents: string;
  balanceAfterCents: string;
  refKind: string;
  refValue: string | null;
  status: string;
  note: string | null;
}
interface LedgerData { member: Member; rows: Row[]; total: number; page: number; pageSize: number }

type Cat = '' | LedgerCategory;
const CAT_OPTIONS: { label: string; value: Cat }[] = [{ label: '全部', value: '' }, ...LEDGER_CATEGORIES.map((c) => ({ label: c.label, value: c.key }))];

const memberLabel = (m: Member) => (m.playerNo ? `${m.username} · ${m.playerNo}` : m.username);
// 单号格截断显示、复制全串(与交易记录页同一写法)。提现单号是 36 位 UUID,不截的话在 160 宽里折成两行,
// 同一张表行高不齐;注单号本身一行放得下,不截。
const short = (s: string, head = 8, tail = 6) => (s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s);

export function MemberLedgerClient({ initialMember, initialRange, initialData }: {
  /** 地址栏 `?userId=` 带来的会员(服务端在本租户内查好);没带 / 查不到 = null */
  initialMember: Member | null;
  /** 默认时间范围(最近 30 天,按站点时区算好的 `YYYY-MM-DD`) */
  initialRange: { from: string; to: string };
  /** 带了会员时首屏直出的第一页 */
  initialData: LedgerData | null;
}) {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [member, setMember] = useState<Member | null>(initialMember);
  const [data, setData] = useState<LedgerData | null>(initialData ?? null);
  const [cat, setCat] = useState<Cat>('');
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState<Member[]>(initialMember ? [initialMember] : []);
  const [searching, setSearching] = useState(false);
  const { state: page, setState: setPage } = useServerPage({
    total: initialData?.total ?? 0, from: initialRange.from, to: initialRange.to,
  });

  const load = useCallback(async (m: Member | null, c: Cat, pg = page) => {
    if (!m) { setData(null); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams({ userId: m.id });
      if (c) params.set('category', c);
      applyPageParams(params, pg);
      const j = await fetch(`/api/admin/member-ledger?${params}`).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '加载失败');
      setData(j.data as LedgerData);
      setPage((s) => ({ ...s, total: j.data.total ?? 0 }));
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message, page, setPage]);

  // 首屏已由服务端直出(带会员时),挂载时不重复拉;换类型档回第一页重拉。
  const seeded = useRef(true);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    const next = { ...page, page: 1 };
    setPage(next);
    void load(member, cat, next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cat]);

  // 选人框:按用户名 / 完整玩家编号查,最多 10 个(接口按「查看交易」权限,不按邮箱查)。
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function onSearch(q: string) {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    if (!q.trim()) return;
    searchTimer.current = setTimeout(async () => {
      setSearching(true);
      try {
        const j = await fetch(`/api/admin/member-ledger/members?q=${encodeURIComponent(q.trim())}`).then((r) => r.json());
        if (j.ok) setOptions(j.data.members as Member[]);
      } finally {
        setSearching(false);
      }
    }, 300);
  }

  function pick(id: string | undefined) {
    const m = id ? options.find((o) => o.id === id) ?? null : null;
    setMember(m);
    const next = { ...page, page: 1 };
    setPage(next);
    void load(m, cat, next);
  }

  const exportParams = () => {
    const p = new URLSearchParams({ userId: member?.id ?? '' });
    if (cat) p.set('category', cat);
    if (page.from) p.set('from', page.from);
    if (page.to) p.set('to', page.to);
    return p.toString();
  };
  const total = data?.total ?? 0;
  const tooMany = total > MEMBER_LEDGER_EXPORT_MAX;

  const columns: ColumnsType<Row> = [
    { title: '时间', dataIndex: 'createdAt', key: 'createdAt', width: COL.datetime, render: (v: string) => T.cell(v) },
    { title: '类型', dataIndex: 'kind', key: 'kind', width: COL.tag, ellipsis: true },
    {
      title: '变动金额', dataIndex: 'amountCents', key: 'amountCents', width: COL.money, align: 'right',
      render: (v: string) => (
        <Text style={{ fontFamily: 'ui-monospace, Menlo, monospace', color: BigInt(v) >= 0n ? '#16a34a' : '#ef4444' }}>
          {BigInt(v) > 0n ? '+' : ''}{fmtUsd(v)}
        </Text>
      ),
    },
    { title: '变动前余额', dataIndex: 'balanceBeforeCents', key: 'balanceBeforeCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '变动后余额', dataIndex: 'balanceAfterCents', key: 'balanceAfterCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    {
      title: '关联单号', key: 'ref', width: COL.shortId,
      render: (_, r) => {
        const cell = refCellOf({ refKind: r.refKind as RefKind, refValue: r.refValue });
        if (!cell) return <Text type="secondary">—</Text>;
        return (
          <Tooltip title={cell.label ? `${cell.label} ${cell.copy ?? cell.text}` : undefined}>
            <Text style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }} copyable={cell.copy ? { text: cell.copy } : false}>
              {r.refKind === 'round' ? cell.text : short(cell.text)}
            </Text>
          </Tooltip>
        );
      },
    },
    { title: '状态', dataIndex: 'status', key: 'status', width: COL.tag, render: (s: string) => <StatusTag status={s} /> },
    { title: '备注', dataIndex: 'note', key: 'note', width: COL_TEXT, ellipsis: { showTitle: true }, render: (v: string | null) => v ?? <Text type="secondary">—</Text> },
  ];

  return (
    <>
      <AdminPageHeader
        title="会员账变"
        desc="按会员查看余额的每一笔变动:充值、提现、投注、派彩、返水、奖金、人工调整……每一行都带变动前后的余额。"
      />
      <Card>
        {/* 选人与导出:选人是这一页的主语,放在最上面;导出读当前筛选。 */}
        <FilterBar>
          <Select<string>
            showSearch allowClear filterOption={false} style={{ width: 320 }}
            placeholder="输入会员用户名或玩家编号"
            value={member?.id}
            onSearch={onSearch}
            onChange={pick}
            loading={searching}
            notFoundContent={searching ? '查找中…' : '输入用户名或完整玩家编号'}
            options={options.map((m) => ({ value: m.id, label: memberLabel(m) }))}
          />
          <Tooltip title={tooMany ? `当前筛选有 ${total.toLocaleString()} 条,超过导出上限 ${MEMBER_LEDGER_EXPORT_MAX.toLocaleString()} 条,请缩小时间范围` : undefined}>
            <Button href={member && !tooMany && total > 0 ? `/api/admin/member-ledger/export?${exportParams()}` : undefined}
              disabled={!member || tooMany || total === 0}>导出 CSV</Button>
          </Tooltip>
        </FilterBar>
        {!member ? (
          <AdminEmpty text="账变按会员查看:在上面输入会员用户名或玩家编号,选中后列出他的每一笔余额变动(变动前后余额要从这个会员的第一笔流水算起)。" />
        ) : (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            {/* 主筛选(类型档)留在查询表单外、一次点击即生效。 */}
            <Segmented<Cat> options={CAT_OPTIONS} value={cat} onChange={(v) => setCat(v)} />
            {/* 日期是 `YYYY-MM-DD`,由后端按**站点时区**换算(ADR-42);取值统一走 `queryDateRange`。
                默认最近 30 天直接显示在框里 —— 运营看得见自己在筛哪段时间。 */}
            <AdminQueryFilter
              onRefresh={() => load(member, cat)} refreshing={loading}
              onQuery={(v) => {
                const [from, to] = queryDateRange(v.range);
                const next = { ...page, from, to, page: 1 };
                setPage(next);
                void load(member, cat, next);
              }}
              onReset={() => {
                const next = { ...page, from: initialRange.from, to: initialRange.to, page: 1 };
                setPage(next);
                void load(member, cat, next);
              }}
            >
              <ProFormDateRangePicker name="range" label="日期" initialValue={[initialRange.from, initialRange.to]}
                fieldProps={{ allowEmpty: [true, true] }} />
            </AdminQueryFilter>
            <AdminTable<Row> ghost
              rowKey="id"
              columns={columns}
              dataSource={data?.rows ?? []}
              loading={loading}
              scroll={{ x: COL.datetime + COL.tag + COL.money * 3 + COL.shortId + COL.tag + COL_TEXT }}
              locale={{ emptyText: <AdminEmpty text="这段时间里这个会员没有这一类账变 —— 换个类型或放宽时间范围试试" /> }}
              pagination={serverPagination(page, (p, ps) => {
                setPage((s) => ({ ...s, page: p, pageSize: ps }));
                void load(member, cat, { ...page, page: p, pageSize: ps });
              })}
            />
          </Space>
        )}
      </Card>
    </>
  );
}
