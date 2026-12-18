'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { App, Button, Card, Input, Select, Space, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { sumColumnWidths } from '@/lib/adminColumnWidths';
import { AdminTable, AdminEmpty, FilterBar, ReasonConfirmModal, StatusTag, usdCell, useAdminTime, fmtUsd, useServerPage, serverPagination, applyPageParams, pageBeyondEnd } from '@/components/admin';

const { Text } = Typography;

// 奖金发放记录(2026-07-25 从已删除的旧「营销活动」页搬来)。
//
// 为什么搬而不是一起删:那一页的另一半(活动档案)确实死透了 —— 旧活动体系已退役、
// 生产 Campaign 零行、只读列表永远是空的。但**这一半是活的**:它是全站**唯一**能看奖金
// 发放历史、也是**唯一**能取消进行中奖金的入口。取消是「奖金管理」动作(收回锁定金额),
// 不是营销发放,和规则引擎正交。
//
// **文件留在 promo-rules/ 目录,但页面已独立**:同日先搬进营销活动页当 Tab,随后拆成
// `/admin/bonus-grants`(营销管理下的独立菜单项)—— 配活动与看发放是两件事,塞一页会让
// 两边都不好找。这里是唯一消费方,路径没跟着挪是刻意的:挪目录会让 git 历史断掉。

interface Grant {
  id: string; username: string; sourceName: string;
  amountCents: string; progressCents: string; requiredCents: string; convertedCents: string;
  status: string; expiresAt: string;
}

// 状态色与文案出自共享注册表(`STATUS_TAGS`),页面里不再自备色表 —— 自备色表正是
// 「同一状态在 A 页蓝色叫打码中、在 B 页别的样」的来源。这里只做**本域命名的映射**:
// 奖金的 ACTIVE 指「打码中」,与用户的 ACTIVE(启用)不是一回事,所以映射到 WAGERING。
// ⚠️ **键必须是 `BonusGrantStatus` 的枚举值**(ACTIVE / COMPLETED / EXPIRED / CANCELLED)。
// 2026-08-08 查出:这里原来写的是 `CONVERTED`,而库里根本没有这个值(打码完成落的是
// `COMPLETED`)。后果是筛选框里的「已转入」**永远返回空**,而空态说的是
// 「没有匹配当前筛选的奖金,试试放宽条件」—— 运营会据此认为"没有奖金转入过"。
// 状态列反而没露馅:`STATUS_KEY['COMPLETED']` 取不到时回退成 `COMPLETED`,而共享注册表
// 里恰好有这个键(显示成「已完成」),于是列是对的、筛选是死的,两处还各说各话。
const STATUS_KEY: Record<string, string> = {
  ACTIVE: 'WAGERING', COMPLETED: 'CONVERTED', EXPIRED: 'EXPIRED', CANCELLED: 'CANCELLED',
};

const STATUS_OPTIONS = [
  { value: 'ACTIVE', label: '打码中' }, { value: 'COMPLETED', label: '已转入' },
  { value: 'EXPIRED', label: '已过期' }, { value: 'CANCELLED', label: '已取消' },
];

/**
 * @param ruleId 只看这条活动的发放记录(活动数据下钻用)。**过滤在服务端做** ——
 *   前端筛的话,一条发得少的活动会被别的活动挤出"最近 200 笔",显示成「没有发放记录」。
 *   **同一个组件两处用,不复制一份**:弹窗/抽屉里抄一遍表格是本项目钉过的形态
 *   (`test/memberCenter.test.ts` ④),抄完两边就开始各自演化。
 */
export function BonusGrants({ ruleId }: { ruleId?: string } = {}) {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [rows, setRows] = useState<Grant[]>([]);
  const [loading, setLoading] = useState(true);
  // 搜索框里正在打的字(`qInput`)与**已提交的搜索词**(`q`)是两件事。
  // 合成一个的话,搜索改到服务端之后每敲一个字母就是一次请求。
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<string | undefined>();
  const { state: page, setState: setPage } = useServerPage();

  /** 换筛选条件要**回第一页** —— 不回的话会停在新条件下不存在的页码上,列表空着。 */
  const firstPage = useCallback(() => setPage((s) => ({ ...s, page: 1 })), [setPage]);

  // **默认页取自 ref,不取闭包**:`page` 不在下面那个 useCallback 的依赖里,
  // 直接写 `pg = page` 会在筛选态变化触发的那次取数里拿到旧页码(与充值列表同一条口径)。
  const pageRef = useRef(page); pageRef.current = page;
  const load = useCallback(async (pg = pageRef.current) => {
    setLoading(true);
    try {
      const fetchPage = async (p: typeof pg) => {
        const qs = new URLSearchParams();
        if (ruleId) qs.set('ruleId', ruleId);
        if (q) qs.set('q', q);
        if (status) qs.set('status', status);
        // 分页(2026-09-09,A1-01):改之前是服务端 `take: 200` + 前端翻页器,
        // 翻到第 10 页就到底,而"到底"看起来就是"全部就这些"。
        applyPageParams(qs, p);
        const res = await fetch(`/api/admin/bonus-grants?${qs.toString()}`);
        const json = await res.json();
        return json.ok ? (json.data as { grants: Grant[]; total?: number }) : null;
      };
      let data = await fetchPage(pg);
      // 取消奖金会让这一行离开「打码中」筛选;恰好是末页最后一行时退到新的末页 ——
      // 否则表格是空的、空态说「没有匹配当前筛选的奖金」,页脚却还写着「共 N 条」(2026-09-11)。
      const back = data ? pageBeyondEnd(pg, data.total ?? 0) : null;
      if (back !== null) data = await fetchPage({ ...pg, page: back });
      const got = data;
      if (got) {
        setRows(got.grants);
        setPage((s) => ({ ...s, ...(back !== null ? { page: back } : {}), total: got.total ?? 0 }));
      }
    } finally {
      setLoading(false);
    }
  }, [ruleId, q, status, setPage]);
  useEffect(() => { void load(); }, [load]);

  // **原因必填**(T19,2026-09-19):撤销奖金是从玩家名下没收锁定奖金的人工动作,
  // 原来只有一个 `Popconfirm`、不收原因 —— 事后追责无从问起。服务端现在也拒空原因。
  const [cancelFor, setCancelFor] = useState<Grant | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);

  async function cancel(id: string, reason: string) {
    setCancelBusy(true);
    try {
      const res = await fetch(`/api/admin/bonus-grants/${id}`, {
        method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason }),
      });
      const json = await res.json();
      if (!json.ok) { message.error(json.error || '取消失败'); return; }
      message.success('已取消,锁定金额已收回');
      setCancelFor(null);
      await load();
    } finally {
      setCancelBusy(false);
    }
  }

  const columns: ColumnsType<Grant> = [
    { title: '用户', dataIndex: 'username', width: 160 },
    // 来源名由接口按「规则名 > 活动名 > sourceType 标签」解析(`bonusGrantSource.ts`),这里只渲染。
    // ⚠️ 别退回按 `campaignName` 读:规则发的奖金那一列全是 null,整屏会写成「里程碑奖励」。
    { title: '来源', dataIndex: 'sourceName', width: 200, render: (v: string | null) => v ?? <Text type="secondary">—</Text> },
    { title: '奖金', dataIndex: 'amountCents', width: 110, align: 'right', render: (v: string) => usdCell(v) },
    { title: '打码进度', key: 'progress', width: 190, align: 'right', render: (_, r) => (
      <Space direction="vertical" size={0} style={{ width: '100%' }}>
        {usdCell(r.progressCents)}
        <Text type="secondary" style={{ fontSize: 12, display: 'block', textAlign: 'right' }}>需 {fmtUsd(r.requiredCents)}</Text>
      </Space>
    ) },
    { title: '已转入', dataIndex: 'convertedCents', width: 110, align: 'right', render: (v: string) => usdCell(v) },
    { title: '状态', dataIndex: 'status', width: 100, render: (s: string) => <StatusTag status={STATUS_KEY[s] ?? s} fallback={s} /> },
    { title: '到期', dataIndex: 'expiresAt', width: 150, render: (v: string) => T.cell(v) },
    {
      title: '操作', key: 'ops', width: 90, fixed: 'right', render: (_, r) => (
        r.status === 'ACTIVE'
          ? <Button size="small" type="link" danger onClick={() => setCancelFor(r)}>取消</Button>
          : <Text type="secondary">—</Text>
      ),
    },
  ];

  // ⚠️ **搜索与状态筛选都在服务端**(2026-09-09,A1-01)。留在前端的话它筛的是
  // 「当前这一页」,而页脚写着「共 N 条」—— 运营搜一个名字得到空结果,而那个人在第 3 页。
  // 服务端分页与前端筛选**不能并存**:这是同一个改动的两半,少一半比不改更糟。
  //
  // 搜索面 = **屏幕上那两列**(用户 / 来源)。来源列写的主要是规则名,所以接口那边
  // 必须按规则名解析关键字 —— 看得见的名字搜不出来,就是「筛选静默返回空」。
  return (
    <Card>
      <FilterBar onRefresh={load} refreshing={loading}>
        {/* 搜索**按回车/点按钮才发**,不是每敲一个字母发一次。
            清空(allowClear 的 ×)只走 onChange,所以那一条要单独接:
            不接的话运营点了 × 看着框空了,列表还筛着上一个词。 */}
        <Input.Search placeholder="搜索用户 / 来源…" allowClear enterButton="搜索" style={{ width: 300 }}
          value={qInput}
          onChange={(e) => { setQInput(e.target.value); if (!e.target.value) { setQ(''); firstPage(); } }}
          onSearch={(v) => { setQ(v.trim()); firstPage(); }} />
        <Select placeholder="状态" allowClear style={{ width: 130 }} value={status}
          options={STATUS_OPTIONS} onChange={(v) => { setStatus(v); firstPage(); }} />
      </FilterBar>
      <AdminTable<Grant> ghost
        rowKey="id" loading={loading} dataSource={rows} columns={columns}
        pagination={serverPagination(page, (p, ps) => {
          const next = { ...page, page: p, pageSize: ps };
          setPage(next); void load(next);
        })}
        scroll={{ x: sumColumnWidths(columns) }}
        locale={{ emptyText: <AdminEmpty text={q || status
          ? '没有匹配当前筛选的奖金,试试放宽条件'
          : '还没有奖金发放记录 —— 活动发出奖金后会出现在这里'} /> }}
      />
      <ReasonConfirmModal
        open={!!cancelFor} title={`撤销奖金 · ${cancelFor?.username ?? ''}`} okText="确认撤销"
        submitting={cancelBusy}
        onCancel={() => setCancelFor(null)} onOk={(reason) => { if (cancelFor) void cancel(cancelFor.id, reason); }}
        reasonLabel="撤销原因" maxLength={300}
        placeholder="例:风控复核确认为同一人多开小号领取,按活动条款撤销"
        extra="只给内部看(不发给玩家),但它会进审计流水 —— 事后查「这笔奖金为什么被撤销」只能靠它。"
      >
        将没收 <b>{cancelFor?.username}</b> 名下这笔来自「<b>{cancelFor?.sourceName ?? '—'}</b>」的锁定奖金
        {' '}<b>{fmtUsd(cancelFor?.amountCents ?? 0)}</b>(已打码 {fmtUsd(cancelFor?.progressCents ?? 0)} /
        需 {fmtUsd(cancelFor?.requiredCents ?? 0)}),锁定金额原路收回平台。
        <b>不动玩家的真金余额</b>;已转成真金的部分不追讨。此操作不可撤销。
      </ReasonConfirmModal>
    </Card>
  );
}
