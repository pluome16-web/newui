'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App, Card, Input, Modal, Segmented, Space, Typography } from 'antd';
import {
  AdminEmpty, AdminTable, RefreshButton, StatusTag, usdCell, useAdminTime,
  useServerPage, serverPagination, applyPageParams, pageBeyondEnd,
} from '@/components/admin';
import { COL, COL_NAME, COL_TEXT } from '@/lib/adminColumnWidths';
import { PROMO_APPLICATION_STATUSES } from '@/lib/promoApplicationStates';

const { Text } = Typography;

// 「活动审核」队列(批 3)。**只做两个动作**:提交审批 / 拒绝。
//
// ⚠️ 「批准发放」这颗按钮**不发钱** —— 它把这张单提交进统一审批闸,由另一个人在
// 「审批待办」里批准之后才发。按钮文案必须说出这一点,否则运营点完会以为钱已经出去了。

interface Row {
  id: string;
  ruleId: string;
  ruleName: string;
  username: string;
  origin: 'PLAYER' | 'SYSTEM';
  status: string;
  periodKey: string;
  amountCents: string;
  basisCents: string;
  failReason: string | null;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

// 主筛选是「看待处理的」那一档,**留在表单外、一次点击即时生效**(后台规范:
// 折进查询表单会把它从一次点击变成两次)。
const TABS = [
  { label: '待处理', value: 'PENDING' },
  { label: '等第二个人批', value: 'SUBMITTED' },
  { label: '全部', value: 'ALL' },
] as const;

export function PromoApplications({ initialRows, initialTotal }: {
  /** **首屏流水,服务端直出** —— 省掉「挂载 → useEffect → 打接口」那一整个往返。 */
  initialRows?: Row[];
  /** 首屏的**全集**条数;不带它的话分页器一开始显示「只有一页」。 */
  initialTotal?: number;
} = {}) {
  const T = useAdminTime();
  const { message, modal } = App.useApp();
  const [status, setStatus] = useState<string>('PENDING');
  const [rows, setRows] = useState<Row[]>(initialRows ?? []);
  const [loading, setLoading] = useState(false);
  const { state: page, setState: setPage } = useServerPage({ total: initialTotal ?? 0 });

  const load = useCallback(async (st: string, pg = page) => {
    setLoading(true);
    try {
      const fetchPage = async (p: typeof pg) => {
        const params = new URLSearchParams({ status: st });
        applyPageParams(params, p);
        const res = await fetch(`/api/admin/promo-applications?${params}`);
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '加载失败');
        return json.data as { rows: Row[]; total?: number };
      };
      let data = await fetchPage(pg);
      // 批准 / 拒绝会让这一行离开「待处理」筛选;恰好是末页最后一行时退到新的末页 ——
      // 否则表格是空的、空态说「现在没有待处理的……」,页脚却还写着「共 N 条」。
      const back = pageBeyondEnd(pg, data.total ?? 0);
      if (back !== null) data = await fetchPage({ ...pg, page: back });
      setRows(data.rows);
      setPage((s) => ({ ...s, ...(back !== null ? { page: back } : {}), total: data.total ?? 0 }));
    } catch (e) {
      // **失败要透出原因**,不静默 —— 空表格与「加载失败」在屏幕上长得一模一样。
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message, page, setPage]);

  // **进页即加载第一页**(后台规范:「打开是空的要点搜索」是被点名的反模式)。
  // ⚠️ 首屏已由服务端直出,**挂载时不再重复拉一次** —— 拉了就把直出省下的那一个往返赔回去,
  // 而且会让首屏闪一下(同一份数据画两遍)。换筛选档时照常拉。
  const seeded = useRef(!!initialRows);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    const next = { ...page, page: 1 };
    setPage(next);
    void load(status, next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  async function act(id: string, action: 'submit' | 'reject', reason?: string) {
    try {
      const res = await fetch('/api/admin/promo-applications', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, id, reason }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      message.success(action === 'submit'
        ? `已提交审批,还需要另外 ${json.data.requiredCount} 个人批准才会发放`
        : '已拒绝');
      void load(status);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    }
  }

  function askReject(r: Row) {
    let reason = '';
    modal.confirm({
      title: `拒绝给 ${r.username} 发放「${r.ruleName}」`,
      // **关键数字回显**:拒的是哪一笔、多少钱,而不是一个只有 id 的确认框。
      content: (
        <Space direction="vertical" style={{ width: '100%' }}>
          <Text type="secondary">周期 {r.periodKey} · 金额 {usdCell(r.amountCents)}</Text>
          <Input.TextArea rows={3} placeholder="拒绝原因(必填,会留在这张单上)"
            onChange={(e) => { reason = e.target.value; }} />
        </Space>
      ),
      okButtonProps: { danger: true },
      okText: '确认拒绝',
      onOk: async () => {
        // 原因服务端也校验一次 —— 只在前端拦等于没拦。
        if (!reason.trim()) { message.error('请填写拒绝原因'); throw new Error('reason required'); }
        await act(r.id, 'reject', reason.trim());
      },
    });
  }

  const columns = useMemo(() => ([
    { title: '活动', dataIndex: 'ruleName', width: COL_NAME, ellipsis: true },
    { title: '玩家', dataIndex: 'username', width: COL_NAME, ellipsis: true },
    {
      title: '谁发起的', dataIndex: 'origin', width: COL.tag,
      render: (v: string) => (v === 'PLAYER' ? '玩家申请' : '系统算出'),
    },
    { title: '周期', dataIndex: 'periodKey', width: COL.shortId, ellipsis: true },
    { title: '发多少', dataIndex: 'amountCents', width: COL.money, render: usdCell },
    { title: '本期净亏', dataIndex: 'basisCents', width: COL.money, render: usdCell },
    {
      title: '状态', dataIndex: 'status', width: COL.tag,
      // 前缀 `PROMOAPP_`:这张表里的 `APPROVED` 是「已发放」,与通用那档的「已通过」不是一回事。
      render: (v: string) => <StatusTag status={`PROMOAPP_${v}`} fallback={v} />,
    },
    {
      title: '说明', dataIndex: 'failReason', width: COL_TEXT, ellipsis: true,
      // **没有值时渲染「—」,不让这一格消失** —— 一格里元素的数量随数据变,
      // 是「整页看着乱」的头号根因(后台规范)。
      render: (v: string | null) => v || '—',
    },
    { title: '提交时间', dataIndex: 'createdAt', width: COL.datetime, render: (v: string) => T.time(v) },
    {
      title: '操作', width: COL.ops(2), fixed: 'right' as const,
      render: (_: unknown, r: Row) => (r.status !== 'PENDING' ? '—' : (
        <Space size={4}>
          <a onClick={() => {
            modal.confirm({
              title: `批准给 ${r.username} 发放「${r.ruleName}」`,
              content: (
                <Text type="secondary">
                  周期 {r.periodKey} · 金额 {usdCell(r.amountCents)}。
                  点确认只是提交审批 —— 还要另一个人在「审批待办」里批准,钱才会发出去(不能批准自己提交的申请)。
                </Text>
              ),
              okText: '提交审批',
              onOk: () => act(r.id, 'submit'),
            });
          }}>批准发放</a>
          <a style={{ color: 'var(--ant-color-error)' }} onClick={() => askReject(r)}>拒绝</a>
        </Space>
      )),
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ]), [T, status]);

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {/* 刷新挂在页签这一行最右端,表格不再单独占一行放它(2026-09-30,见 `RefreshButton`)。 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Segmented
          options={[...TABS]}
          value={status}
          onChange={(v) => setStatus(String(v))}
        />
        <RefreshButton onClick={() => load(status)} loading={loading} />
      </div>
      <Card>
        <AdminTable
          ghost
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          // 总宽 = 各列宽之和(后台规范:写 `max-content` 会让表格不跟容器走)。
          scroll={{ x: COL_NAME * 2 + COL.tag * 2 + COL.shortId + COL.money * 2 + COL_TEXT + COL.datetime + COL.ops(2) }}
          locale={{
            emptyText: (
              <AdminEmpty text={status === 'PENDING'
                ? '现在没有待处理的活动发放申请 —— 配了「发放前人工审核」的活动到了结算周期,或者玩家点了「申请领取」之后,单子会出现在这里。'
                : '这一档下没有记录。'}
              />
            ),
          }}
          pagination={serverPagination(page, (p, ps) => {
            setPage((s) => ({ ...s, page: p, pageSize: ps }));
            void load(status, { ...page, page: p, pageSize: ps });
          })}
        />
      </Card>
      <Text type="secondary" style={{ fontSize: 12 }}>
        状态一共 {PROMO_APPLICATION_STATUSES.length} 档。超过 7 天没人处理的会自动作废 ——
        作废的钱不会发,也不会顺延到下一期,需要的话请在作废前处理完。
      </Text>
    </Space>
  );
}
