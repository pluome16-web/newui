'use client';
import { Alert, Space, Table, Tag, Typography } from 'antd';
import { AdminEmpty, fmtUsd } from '@/components/admin';
import { COL_NOTE, sumColumnWidths } from '@/lib/adminColumnWidths';

const { Text } = Typography;

// 试算结果的展示卡。**两个调用方共用**:向导第四步、AI 建活动确认页 ——
// 各写一份的形态是同一次试算在两个地方给出不同口径的数字。
//
// ── 为什么不是一行 Alert ──────────────────────────────────────────────────
// 升级前这里只有一句「预计发放约 $X」,而那个 X 是**上界**(不模拟预算、限领、风控)。
// 现在三道闸真的模拟了,于是最重要的信息不再是那个总额,而是:
//   ① 三道闸各拦掉多少 —— 它正是「上界 vs 估算」的差额,收起来就等于又变回上界;
//   ② 金额分布 —— 「很多人一点点」和「几个人一大笔」总额可以一样,风险完全不同;
//   ③ 数据来自哪个库、截止到什么时候 —— 拿 T-1 的数字当实时用是另一种错。
// 这三样都**默认展开、不许折叠**。运营不会去点开一个他不知道存在的东西。
//
// 文案一律纯文本:antd <Text> 不渲染 markdown,写星号就会显示成星号。

export interface DryRunData {
  hits: number;
  users: number;
  totalCents: string;
  scanned: number;
  notice: string | null;
  caveat: string;
  blocked: {
    risk: { count: number; cents: string };
    perUser: { count: number; cents: string };
    budget: { count: number; cents: string };
  };
  upperBoundCents: string;
  overBudgetCents: string;
  distribution: {
    avgCents: string; medianCents: string; maxCents: string;
    buckets: Array<{ fromCents: string; toCents: string | null; count: number }>;
  };
  source: { kind: 'replica' | 'primary'; label: string };
}

const GATES = [
  { key: 'risk', label: '风控拦截', why: '风险档位为高的玩家一分不发' },
  { key: 'perUser', label: '每人限领', why: '这些人在窗口内已经领满了' },
  { key: 'budget', label: '活动额度用完', why: '额度先到先得,后面的命中发不出来' },
] as const;

export function DryRunCard({ data }: { data: DryRunData }) {
  if (data.notice) return <Alert type="warning" showIcon message={data.notice} />;

  const blockedTotal = GATES.reduce((s, g) => s + data.blocked[g.key].count, 0);
  const rows = GATES.map((g) => ({ ...g, ...data.blocked[g.key] }));

  const gateCols = [
    { title: '被什么拦下', dataIndex: 'label', width: 130 },
    { title: '笔数', dataIndex: 'count', width: 70, align: 'right' as const },
    {
      title: '金额', dataIndex: 'cents', width: 110, align: 'right' as const,
      render: (v: string) => fmtUsd(v),
    },
    // 「为什么」是运营读这张表的目的,换行读全、不截断。
    { title: '为什么', dataIndex: 'why', width: COL_NOTE },
  ];

  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      <Alert
        type="info" showIcon
        message={`预计发放约 ${fmtUsd(data.totalCents)} — 命中 ${data.hits} 人次 / ${data.users} 人(扫过 ${data.scanned} 条历史事件)`}
        description={data.caveat}
      />

      {/* 拦截明细。**没有拦截时也要出现**,写明「一条都没拦」——
          不出现的话运营无法区分「没拦」和「这个功能没算」。 */}
      {blockedTotal > 0 ? (
        <>
          <Text type="secondary" style={{ fontSize: 12 }}>
            不模拟这三道闸的话会虚报成 {fmtUsd(data.upperBoundCents)},差额就在下面:
          </Text>
          <Table
            size="small" pagination={false} rowKey="key" dataSource={rows.filter((r) => r.count > 0)}
            // 空态由结构保证,不靠「这个分支不会空」的推理 —— 外面那个 blockedTotal>0
            // 判断哪天被改动,这里就会露出 antd 默认的「暂无数据」,而那句话什么都没告诉运营。
            locale={{ emptyText: <AdminEmpty text="这三道闸一条都没拦下,命中的都会真发出去。" /> }}
            scroll={{ x: sumColumnWidths(gateCols) }}
            columns={gateCols}
          />
        </>
      ) : (
        <Text type="secondary" style={{ fontSize: 12 }}>
          风控、每人限领、活动额度三道闸一条都没拦下 —— 这个配置下命中的都会真发出去。
        </Text>
      )}

      {data.overBudgetCents !== '0' ? (
        <Alert
          type="warning" showIcon
          message={`按这个配置会超出活动额度 ${fmtUsd(data.overBudgetCents)}`}
          description="这条活动的额度档是宽松档:超了照发,不会自动停。要硬停就把额度改成严格档。"
        />
      ) : null}

      {/* 分布:回答「很多人一点点 vs 几个人一大笔」。总额相同,风险完全不同。 */}
      {data.hits > 0 ? (
        <Space direction="vertical" size={2} style={{ width: '100%' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            单笔金额:人均 {fmtUsd(data.distribution.avgCents)} · 中位 {fmtUsd(data.distribution.medianCents)}
            {' '}· 最大 {fmtUsd(data.distribution.maxCents)}
          </Text>
          <Space wrap size={4}>
            {data.distribution.buckets.map((b) => (
              <Tag key={b.fromCents}>
                {fmtUsd(b.fromCents)}
                {b.toCents ? `–${fmtUsd(b.toCents)}` : ' 以上'} · {b.count} 笔
              </Tag>
            ))}
          </Space>
        </Space>
      ) : null}

      {/* 数据来源常驻。藏起来的形态是运营拿 T-1 的数字当实时用。 */}
      <Text type="secondary" style={{ fontSize: 12 }}>数据来源:{data.source.label}</Text>
    </Space>
  );
}
