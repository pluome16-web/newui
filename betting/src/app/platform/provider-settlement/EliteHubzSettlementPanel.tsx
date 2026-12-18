'use client';
import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Card, Descriptions, Space, Statistic, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, StatusTag, useAdminTime } from '@/components/admin';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';

const { Text, Paragraph } = Typography;

// 结算页的 **EliteHubz** 档(T14,PRD §3.7 B3)。
//
// 与 cryptogame 那一档**刻意长得不一样**,因为两家手上的东西不一样:
//   · cryptogame:对方给日对账单 + 月度结算单 → 有「我方 vs 对方」逐日比对、月度应付、成本分摊
//   · EliteHubz :对方只给注单明细 → 日汇总由**我方逐笔勾对**算出来,**没有月单**
// 硬做成同一种形状的代价是要给 EliteHubz 补一堆恒 0 的月度字段 —— 而「应付 $0.00」
// 与「我们还没有这个接口」在页面上长得一模一样,前者会被当成真数(绿灯骗人)。
// 所以月度那一档在这里是**一句话**,见 `monthlyUnavailableReason`。
//
// 金额从接口拿到的是「分」的字符串(BigInt 安全序列化),这里只展示、不做金额运算。

interface EhDailyRow {
  id: string; settleDate: string; diffFlag: string;
  pulledAt: string | null;
  resolvedAt: string | null; resolvedBy: string | null; resolveNote: string | null;
  tamperCount: number; reconciled: boolean;
  oursBetCents: string; oursPayoutCents: string; oursGgrCents: string;
  theirsBetCents: string; theirsPayoutCents: string; theirsGgrCents: string;
  ourRoundCount: number;
  counts: {
    matched: number; theirsOnly: number; oursOnly: number; amountDiff: number;
    theirsZeroAmount: number; keyRelaxed: number; txAnchorMismatch: number; otherLegs: number;
  };
  payableCents: string | null;
  evidenceTruncated: number;
  outOfWindow: boolean;
}
interface EhStaleRow {
  settleDate: string; key: string; gameCode: string | null; roundRef: string | null;
  tenantId: string | null; userId: string | null;
  betCents: string; payoutCents: string; hasOtherLegs: boolean; ageDays: number;
}
export interface EhData {
  provider: 'elitehubz';
  settleTz: string;
  daily: EhDailyRow[];
  monthlyUnavailableReason: string;
  revShareBp: number | null;
  payableTotalCents: string | null;
  ggrTotalCents: string;
  staleUnmatched: EhStaleRow[];
  staleTruncatedDays: number;
  lookbackDays: number;
  lastPulledAt: string | null;
  staleDays: number | null;
}

const usd = (cents: string | number | null | undefined) => {
  const n = BigInt(cents ?? 0);
  const neg = n < 0n; const abs = neg ? -n : n;
  return `${neg ? '-' : ''}$${(abs / 100n).toLocaleString()}.${String(abs % 100n).padStart(2, '0')}`;
};

/** 未配分成率时,「应付」那一格显示的东西。**单源** —— 表格与合计卡说同一句话。 */
const NO_RATE = '未配分成率';

export function EliteHubzSettlementPanel() {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [d, setD] = useState<EhData | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/admin/provider-settlement?provider=elitehubz', { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error ?? '加载失败');
      setD(j.data ?? j);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message]);
  useEffect(() => { void load(); }, [load]);

  // ⚠️ 每一列都写 width、且都取自档位常量;`scroll.x` = 各列宽之和(admin-design)。
  // 不写 width 的列会吞掉大屏上多出来的全部宽度;`scroll.x` 与列宽和对不上时,
  // `fixed:'right'` 会盖住它左边那一列 —— 两件事都只有打开浏览器才看得见。
  // 列多放不下就**横滚**,不撤列(规范 2026-08-24 勘误:撤列是拿信息换宽度)。
  const dailyCols: ColumnsType<EhDailyRow> = [
    { title: '结算日', dataIndex: 'settleDate', width: COL.tag, fixed: 'left' },
    { title: '局数', dataIndex: 'ourRoundCount', width: COL.num, align: 'right' },
    { title: '我方下注', dataIndex: 'oursBetCents', width: COL.money, align: 'right', render: usd },
    { title: '我方派彩', dataIndex: 'oursPayoutCents', width: COL.money, align: 'right', render: usd },
    { title: '我方 GGR', dataIndex: 'oursGgrCents', width: COL.money, align: 'right', render: usd },
    { title: '对方下注', dataIndex: 'theirsBetCents', width: COL.money, align: 'right', render: usd },
    { title: '对方派彩', dataIndex: 'theirsPayoutCents', width: COL.money, align: 'right', render: usd },
    {
      // **未配费率时这一格给一句话,不给 0** —— 0 会被当成「这天不用付钱」。
      title: '应付', dataIndex: 'payableCents', width: COL.money, align: 'right',
      render: (v: string | null) => (v === null
        ? <Tooltip title="平台后台 EliteHubz 卡上的「游戏方分成率(基点)」还没填,所以这里不算应付,只显示 GGR。"><Text type="secondary">{NO_RATE}</Text></Tooltip>
        : <Text strong>{usd(v)}</Text>),
    },
    {
      title: '勾对', dataIndex: 'diffFlag', width: COL.tag,
      // 「还没勾对过」不能显示成相符 —— 与「拉不到对方单落 CLEAN」是同一类绿灯骗人。
      render: (v: string, r) => (r.reconciled
        ? <StatusTag status={v} />
        : <Tooltip title="这一天还没跑过逐笔勾对(拉取或勾对任务没跑成)。这不是「相符」。"><Tag>未勾对</Tag></Tooltip>),
    },
    {
      // 一格恒定一个元素(规范:元素数量随数据变 = 行高逐行不同,眼睛找不到行节奏)。
      title: '差异局数', key: 'diffCount', width: COL.num, align: 'right',
      render: (_: unknown, r) => {
        const n = r.counts.theirsOnly + r.counts.oursOnly + r.counts.amountDiff;
        return n ? <Text type="danger">{n}</Text> : <Text type="secondary">—</Text>;
      },
    },
    {
      title: '处置', key: 'resolve', width: COL.tag,
      render: (_: unknown, r) => (r.resolvedAt
        ? <Tooltip title={`${r.resolvedBy ?? ''}:${r.resolveNote ?? ''}`}><Text type="success">已核实 ✓</Text></Tooltip>
        : r.diffFlag === 'DIFF' ? <Text type="secondary">待处置</Text> : <Text type="secondary">—</Text>),
    },
  ];
  const DAILY_X = COL.tag + COL.num + COL.money * 6 + COL.tag + COL.num + COL.tag + COL.select;

  const staleCols: ColumnsType<EhStaleRow> = [
    { title: '结算日', dataIndex: 'settleDate', width: COL.tag, fixed: 'left' },
    {
      title: '已陈', dataIndex: 'ageDays', width: COL.num, align: 'right',
      render: (v: number) => <Text type="danger">{v} 天</Text>,
    },
    { title: '游戏', dataIndex: 'gameCode', width: COL_NAME, ellipsis: true, render: (v: string | null) => v || '—' },
    { title: '局号', dataIndex: 'roundRef', width: COL.shortId, ellipsis: true, render: (v: string | null) => v || '—' },
    { title: '租户', dataIndex: 'tenantId', width: COL.shortId, ellipsis: true, render: (v: string | null) => v || '—' },
    { title: '玩家', dataIndex: 'userId', width: COL.shortId, ellipsis: true, render: (v: string | null) => v || '—' },
    { title: '我方下注', dataIndex: 'betCents', width: COL.money, align: 'right', render: usd },
    { title: '我方派彩', dataIndex: 'payoutCents', width: COL.money, align: 'right', render: usd },
    {
      title: '退款腿', dataIndex: 'hasOtherLegs', width: COL.tag,
      render: (v: boolean) => (v
        ? <Tooltip title="这一局还有退款族的腿(退本金 / 收回派彩),金额构成要人工看过再去找对方"><Tag color="orange">有</Tag></Tooltip>
        : <Text type="secondary">—</Text>),
    },
  ];
  const STALE_X = COL.tag + COL.num + COL_NAME + COL.shortId * 3 + COL.money * 2 + COL.tag;

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Paragraph type="secondary" style={{ marginBottom: 0 }}>
        {/* 文案里绝不写 markdown 的 `**` —— antd 的 Text 原样显示成字面星号(实机验收撞过) */}
        EliteHubz 的日汇总由<Text strong>我方逐笔勾对</Text>算出来:归日一律按对方的
        <Text strong> 结算日 SettleDate(GMT+0)</Text> —— 与 CryptoGame 的 UTC+8
        <Text strong>不是同一把尺子</Text>,两边的「某月 GGR」不能直接互相比对。
        <Text strong>本页不产生任何资金动作。</Text>
      </Paragraph>

      {d?.staleDays != null && d.staleDays >= 2 && (
        <Alert type="error" showIcon message={`注单拉取已中断约 ${d.staleDays} 天`}
          description="下面的数字可能不是最新的。先查对方 Bet Data 接口是否可达(报表接口地址 / 密钥 / IP 白名单),再看调度器是否在跑。" />
      )}

      {d && d.revShareBp === null && (
        // 假配置面的反面:字段空着**必须说出来**,否则页面上只是少了一列,没人知道为什么。
        <Alert type="warning" showIcon message="还没有分成率,所以不算应付额"
          description={
            <span>
              平台后台「供应商接入 → EliteHubz」卡上的<Text strong>「游戏方分成率(基点)」</Text>还没填
              (对方尚未答复分成率 / 结算周期 / 汇率口径)。在填上之前,这一档
              <Text strong>只显示 GGR,不算「该付多少」</Text> —— 拿一个猜的费率算出来的应付额,
              和真数在页面上长得一模一样。
            </span>
          } />
      )}

      {/* 「本家没有月单」:一句话,**不是一张写着 $0.00 的月度卡片**(PRD §3.7 B3,Q5=A) */}
      <Alert type="info" showIcon message="本家没有月度结算单"
        description={d?.monthlyUnavailableReason ?? '对方是否提供月度结算接口尚未答复。'} />

      <Card size="small">
        <Space size="large" wrap>
          <Statistic title={`近 ${d?.daily.length ?? 0} 天 GGR`} value={d ? usd(d.ggrTotalCents) : '—'} />
          <Statistic
            title="近期应付合计"
            valueRender={() => (d?.payableTotalCents == null
              ? <Text type="secondary" style={{ fontSize: 20 }}>{NO_RATE}</Text>
              : <>{usd(d.payableTotalCents)}</>)}
            value=" " />
          <Statistic title="分成率" value={d?.revShareBp == null ? '未配置' : `${(d.revShareBp / 100).toFixed(2)}%`} />
          <Statistic title="最后成功拉取" value={d?.lastPulledAt ? T.dateTime(d.lastPulledAt) : '尚未拉取'} />
        </Space>
      </Card>

      <Card size="small" title="逐日汇总(勾对结果)">
        <Table<EhDailyRow> rowKey="id" size="small" loading={loading} columns={dailyCols}
          dataSource={d?.daily ?? []} pagination={{ pageSize: 31, hideOnSinglePage: true }}
          scroll={{ x: DAILY_X }}
          locale={{ emptyText: <AdminEmpty text="还没有日汇总 —— 每日拉回对方注单并逐笔勾对后出现在这里" /> }}
          expandable={{
            columnWidth: COL.select,
            expandedRowRender: (r) => (
              <Descriptions size="small" column={2} bordered>
                <Descriptions.Item label="对上了">{r.counts.matched} 局</Descriptions.Item>
                <Descriptions.Item label="金额不等">{r.counts.amountDiff ? <Text type="danger">{r.counts.amountDiff} 局</Text> : '—'}</Descriptions.Item>
                <Descriptions.Item label="对方有我方没有">{r.counts.theirsOnly ? <Text type="danger">{r.counts.theirsOnly} 局</Text> : '—'}</Descriptions.Item>
                <Descriptions.Item label="我方有对方没有">{r.counts.oursOnly ? <Text type="warning">{r.counts.oursOnly} 局</Text> : '—'}</Descriptions.Item>
                <Descriptions.Item label="对方账上金额全 0">{r.counts.theirsZeroAmount || '—'}</Descriptions.Item>
                <Descriptions.Item label="靠局号松匹配">{r.counts.keyRelaxed || '—'}</Descriptions.Item>
                <Descriptions.Item label="交易号连不上">{r.counts.txAnchorMismatch || '—'}</Descriptions.Item>
                <Descriptions.Item label="带退款腿(勾对不作数)">{r.counts.otherLegs || '—'}</Descriptions.Item>
                <Descriptions.Item label="还会不会被重对">
                  {r.outOfWindow
                    ? <Text type="warning">不会了 —— 已滑出 {d?.lookbackDays ?? 3} 天回看窗口</Text>
                    : `会 —— 还在 ${d?.lookbackDays ?? 3} 天回看窗口内,在途局会自愈`}
                </Descriptions.Item>
                <Descriptions.Item label="差异清单是否完整">
                  {r.evidenceTruncated
                    ? <Text type="warning">不完整:另有 {r.evidenceTruncated} 条未留证(超出当日留证上限)</Text>
                    : '完整'}
                </Descriptions.Item>
                <Descriptions.Item label="下一步" span={2}>
                  {r.diffFlag === 'DIFF'
                    ? `按局号找对方核这一天(SettleDate=${r.settleDate},GMT+0)。「我方有对方没有」在回看窗口内多为在途局,会自愈;窗口外的见下方「陈年未对上」。`
                    : '无需处理。'}
                </Descriptions.Item>
              </Descriptions>
            ),
          }} />
      </Card>

      <Card size="small" title="陈年未对上(我方有真金、对方不认)">
        <Paragraph type="secondary" style={{ fontSize: 13 }}>
          这里只收<Text strong>已经滑出 {d?.lookbackDays ?? 3} 天勾对回看窗口</Text>、却仍然「我方有对方没有」的局。
          窗口内的<Text strong>不在这里</Text> —— 那多半是对方还没结清的在途局,下一轮勾对会自愈,
          报出来会天天有人,而永远有人的清单没人看。滑出窗口之后这一天再也不会被重对,
          所以剩下的这些不可能是在途:<Text strong>我方账上有这笔钱,对方不认这一局。</Text>
        </Paragraph>
        {!!d?.staleTruncatedDays && (
          <Alert type="warning" showIcon style={{ marginBottom: 8 }}
            message={`有 ${d.staleTruncatedDays} 天的差异清单超出了当日留证上限,下面这份是下限、不是全量`}
            description="要拿全量得按那几天的 SettleDate 重跑一次勾对,或直接查当日注单表。" />
        )}
        <Table<EhStaleRow> rowKey={(r) => `${r.settleDate}:${r.key}`} size="small" loading={loading}
          columns={staleCols} dataSource={d?.staleUnmatched ?? []}
          pagination={{ pageSize: 20, hideOnSinglePage: true }} scroll={{ x: STALE_X }}
          locale={{ emptyText: <AdminEmpty text="没有陈年未对上的局 —— 回看窗口外的账两边都认" /> }} />
      </Card>
    </Space>
  );
}
