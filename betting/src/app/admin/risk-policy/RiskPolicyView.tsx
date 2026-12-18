'use client';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { Alert, Card, Space, Tooltip, Typography } from 'antd';
import { AdminEmpty, AdminTable, StatusTag } from '@/components/admin';
import { COL, COL_TEXT } from '@/lib/adminColumnWidths';
// 类型只从零依赖叶子取:判定层的闭包连着 `node:crypto`,客户端组件不许沾(`clientBundleSafety`)。
import type { PolicyEntry, PolicyStatus, RiskPolicyView as RiskPolicyViewData } from '@/lib/riskPolicyTypes';

const { Text, Paragraph } = Typography;

// 风控策略总览的展示层(T41)。**只读**:整页没有任何写操作(没有表单、没有开关、没有 fetch),
// 改配置一律跳回原来的配置页。判定与分组在 `lib/riskPolicySpec.ts`(纯层),这里只渲染。

/** 状态 → 注册表键(`STATUS_TAGS` 的 `POLICY_*`,页面不自配色)。 */
const STATUS_KEY: Record<PolicyStatus, string> = {
  open: 'POLICY_OPEN',
  closed: 'POLICY_CLOSED',
  released: 'POLICY_RELEASED',
  info: 'POLICY_INFO',
};

/**
 * 点不动的入口必须说得出为什么(admin-design「点不动的按钮必须说得出为什么」,先例 LotteryClient 的 `DisabledWithReason`):
 * `disabled` 的元素不触发鼠标事件,Tooltip 要包在外层可交互的容器上。
 */
function DisabledWithReason({ reason, children }: { reason: string; children: ReactNode }) {
  return (
    <Tooltip title={reason}>
      <span style={{ display: 'inline-block', cursor: 'not-allowed' }}>{children}</span>
    </Tooltip>
  );
}

// 每列都写宽度,`scroll.x` = 各列宽之和(admin-design)。一格一个元素:没有值时占位「—」,行高逐行一致。
// 「关卡」列 = `COL_TEXT`:最长的一条(带供应商名的三方资金闸)实机量过放得下,不截断 —— 运营要读完整句才知道是哪一闸。
const W = { gate: COL_TEXT, value: COL.money, status: COL.tag, page: COL.tag, go: COL.ops(1) } as const;
const SCROLL_X = W.gate + W.value + W.status + W.page + W.go;

const COLUMNS = [
  {
    title: '关卡', dataIndex: 'label', width: W.gate,
    render: (v: string) => <span>{v}</span>,
  },
  {
    // 「配置值」(原「当前值」,2026-09-21 T-tw78 #38):这一列说的是这一项**配的是什么**
    // (开/关/数字),不是它此刻管不管用 —— 两者常常指向相反方向,页面顶部有图例与例子。
    title: '配置值', dataIndex: 'valueText', width: W.value, align: 'right' as const,
    render: (v: string) => (
      <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontVariantNumeric: 'tabular-nums' }}>{v}</span>
    ),
  },
  {
    // 「管控状态」(原「状态」,2026-09-21 T-tw78 #38):这一列说的是这一项此刻**管不管用**
    // (开着 = 在拦 / 关着 = 没在拦 / 已放行),不是它配的是开还是关。
    title: '管控状态', dataIndex: 'status', width: W.status,
    render: (_: PolicyStatus, e: PolicyEntry) => (
      <Tooltip title={e.why}>
        <span style={{ display: 'inline-block' }}><StatusTag status={STATUS_KEY[e.status]} /></span>
      </Tooltip>
    ),
  },
  { title: '配置页面', dataIndex: 'pageLabel', width: W.page, render: (v: string) => <span>{v}</span> },
  {
    title: '操作', key: 'go', width: W.go, fixed: 'right' as const,
    render: (_: unknown, e: PolicyEntry) => {
      if (e.href === null) return <Text type="secondary">—</Text>;
      if (!e.canOpen) {
        return (
          <DisabledWithReason reason={e.blockedReason ?? '当前账号打不开这个配置页'}>
            <Text type="secondary">去配置</Text>
          </DisabledWithReason>
        );
      }
      return <Link href={e.href}>去配置</Link>;
    },
  },
];

export function RiskPolicyView({ view }: { view: RiskPolicyViewData }) {
  if (view.total === 0) {
    return <AdminEmpty text="这里会列出各道风控关卡的开关状态,目前一道也没有登记。" />;
  }
  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {/* 图例(2026-09-21 T-tw78 #38):「配置值」与「管控状态」有时指向相反方向 ——
          「提现自动放行」这一项配成「关」,含义是走人工审核,而人工审核正在管着,
          所以「管控状态」是「开着」。两列不是同一件事的两种写法,分开看才不会读反。 */}
      <Paragraph type="secondary" style={{ marginBottom: 0 }}>
        「配置值」是这一项配的是什么(开/关/数字);「管控状态」是它此刻管不管用(开着/关着/已放行)——
        两者可能指向相反方向,例如「提现自动放行」配置为「关」,意味着走人工审核,这时「管控状态」是「开着」。
      </Paragraph>
      {view.relaxed > 0 ? (
        <Alert
          type="warning" showIcon
          message={`共 ${view.total} 道关卡,其中 ${view.relaxed} 道关着或已放行`}
          description="红色的每一行都是已经放松到极端的关卡:保护开关关掉了、上限取消了、下限调到了 0 的写「关着」,放行类开关打开的写「已放行」。营销开关与收费类参数只显示当前值,不算在内。悬停「状态」可看判断依据。"
        />
      ) : (
        <Alert
          type="success" showIcon
          message={`共 ${view.total} 道关卡,其中 ${view.relaxed} 道关着或已放行`}
          description="每一道关卡都在起作用,没有被放松到极端的项。"
        />
      )}
      {view.groups.map((g) => (
        <Card
          key={g.key}
          title={g.label}
          extra={<Text type={g.relaxed > 0 ? 'danger' : 'secondary'}>{`${g.entries.length} 道,${g.relaxed} 道关着或已放行`}</Text>}
        >
          <AdminTable<PolicyEntry>
            ghost
            rowKey="path"
            columns={COLUMNS}
            dataSource={g.entries}
            pagination={false}
            scroll={{ x: SCROLL_X }}
          />
        </Card>
      ))}
    </Space>
  );
}
