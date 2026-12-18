'use client';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Card, Col, Divider, Drawer, Radio, Row, Space, Spin, Statistic, Tag, Typography } from 'antd';
import { AdminEmpty, fmtUsd } from '@/components/admin';
// 后台时间一律走这个 hook:它按**租户时区**算,而不是 Node 进程时区 ——
// 各写一份的形态是同一页上两个时刻不是一个钟(那一族老函数就是这么被替换掉的)。
import { useAdminTime } from '@/components/admin/adminTime';
import { BonusGrants } from './BonusGrants';

const { Text, Paragraph } = Typography;

// 单条活动的**数据下钻**(PRD 2026-08-08 §3.3,批 2 界面)。
//
// 运营在活动列表点开一条,想知道的是「这个活动到底怎么样」。在此之前这些数只在
// 全部活动一览的报表里有,而那张表一行一条活动 —— 想看单条的历史趋势只能自己按天翻。
//
// ── 两种钱分两块,永远不给合计 ────────────────────────────────────────────
// 锁定奖金的「名义发放」要玩家打够码转真金才成为成本;现金是发出去就是真金。
// 页面上给一个「总共发了 X」会得到一个对应不上账本任何一笔的数,
// 而它看起来最像运营想要的那个数 —— 所以刻意不给。

interface Stats {
  ruleId: string; displayName: string; status: string; triggerKind: string;
  window: { days: number | null; fromIso: string | null };
  locked: {
    grants: number; players: number; grantedCents: string; convertedCents: string;
    forfeitedCents: string; wageringCents: string; completed: number; active: number;
    forfeitedCount: number; costRateBps: number; completionBps: number;
  };
  cash: { grants: number; players: number; amountCents: string };
  inProgressUsers: number | null;
  /** 报名情况(2026-09-13 报名制)。**null = 这条活动不要求报名**,不是 0 人 —— 两者含义完全不同。 */
  optIn: {
    enrolled: number;
    enrolledNotGranted: number;
    recent: Array<{ userId: string; playerNo: string | null; username: string; enrolledAtIso: string }>;
    recentLimit: number;
  } | null;
  budget: {
    kind: string; mode: string | null; configured: boolean;
    budgetCents: string | null; grantedCents: string; remainingCents: string | null; exhausted: boolean;
  };
  trend: Array<{ day: string; lockedCents: string; lockedGrants: number; cashCents: string; cashGrants: number }>;
  trendDays: number;
  windowOptions: number[];
}

const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;

/** 迷你柱状趋势。**不引图表库** —— 一条活动的 30 天投放节奏用色块就够看,
 *  为它拉一个图表库进后台包不划算(而且这一页目前只有这一处要画图)。 */
function MiniTrend({ trend }: { trend: Stats['trend'] }) {
  const max = trend.reduce((m, p) => Math.max(m, Number(p.lockedCents) + Number(p.cashCents)), 0);
  if (max <= 0) {
    return <AdminEmpty text="近 30 天没有发放 —— 活动可能还没启用,或者条件没人满足" />;
  }
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 96, overflowX: 'auto' }}>
      {trend.map((p) => {
        const locked = Number(p.lockedCents);
        const cash = Number(p.cashCents);
        const total = locked + cash;
        // 高度按当日合计取比例;**没发放的那天也占一格**(零填充在服务端做了)——
        // 空日子从图上消失的话,相邻两天会被连成一段斜线,看着像"一直在缓慢发放"。
        const h = total > 0 ? Math.max(3, Math.round((total / max) * 88)) : 1;
        const lockedH = total > 0 ? Math.round((locked / total) * h) : 0;
        return (
          <div key={p.day} title={`${p.day}\n锁定奖金 ${fmtUsd(p.lockedCents)}(${p.lockedGrants} 笔)\n现金 ${fmtUsd(p.cashCents)}(${p.cashGrants} 笔)`}
            style={{ width: 10, minWidth: 10, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
            <div style={{ height: h - lockedH, background: total > 0 ? '#cf1322' : '#f0f0f0' }} />
            <div style={{ height: lockedH, background: total > 0 ? '#1677ff' : '#f0f0f0' }} />
          </div>
        );
      })}
    </div>
  );
}

export function RuleStatsDrawer({ ruleId, name, onClose }: {
  ruleId: string | null; name: string; onClose: () => void;
}) {
  const t = useAdminTime();
  const [days, setDays] = useState<number | null>(null); // null = 全期(默认口径)
  const [data, setData] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    if (!ruleId) return;
    setLoading(true); setErr('');
    try {
      const qs = days === null ? '' : `?days=${days}`;
      const r = await fetch(`/api/admin/promo-rules/${ruleId}/stats${qs}`);
      const j = await r.json();
      if (j.ok) setData(j.data);
      else { setErr(j.error || '读取失败'); setData(null); }
    } catch {
      setErr('读取失败');
    } finally {
      setLoading(false);
    }
  }, [ruleId, days]);

  useEffect(() => { void load(); }, [load]);
  // 换一条活动时窗口回到默认(全期)—— 不重置的话,上一条选的 7 天会跟着带过来,
  // 而标题已经换成新活动名了,运营会以为这就是新活动的全部数据。
  useEffect(() => { setDays(null); }, [ruleId]);

  const b = data?.budget;
  return (
    <Drawer title={`活动数据:${name}`} width={780} open={!!ruleId} onClose={onClose} destroyOnHidden>
      {loading && !data ? <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div> : null}
      {err ? <Alert type="error" showIcon message={err} /> : null}
      {data ? (
        <Space direction="vertical" style={{ width: '100%' }} size={14}>
          <Space wrap>
            <Text type="secondary" style={{ fontSize: 12 }}>统计范围</Text>
            <Radio.Group size="small" value={days} onChange={(e) => setDays(e.target.value)}
              options={[{ label: '全期', value: null }, ...data.windowOptions.map((d) => ({ label: `近 ${d} 天`, value: d }))]}
              optionType="button" />
            <Text type="secondary" style={{ fontSize: 12 }}>
              {days === null ? '这个活动从上线至今的总账' : '与报表页「活动 ROI」同窗口,两处数字应当一致'}
            </Text>
          </Space>

          {/* ── ① 锁定奖金 ───────────────────────────────────────────────── */}
          <Card size="small" title="锁定奖金(需打码才能提)">
            <Row gutter={[12, 12]}>
              <Col xs={12} md={6}><Statistic title="名义发放" value={fmtUsd(data.locked.grantedCents)} /></Col>
              <Col xs={12} md={6}><Statistic title="实际成本(转真金)" value={fmtUsd(data.locked.convertedCents)} valueStyle={{ color: '#cf1322' }} /></Col>
              <Col xs={12} md={6}><Statistic title="未兑付节省" value={fmtUsd(data.locked.forfeitedCents)} valueStyle={{ color: '#3f8600' }} /></Col>
              <Col xs={12} md={6}><Statistic title="驱动打码" value={fmtUsd(data.locked.wageringCents)} /></Col>
            </Row>
            <Divider style={{ margin: '12px 0' }} />
            <Space wrap size={16}>
              <Text type="secondary" style={{ fontSize: 12 }}>发放 {data.locked.grants} 笔 / {data.locked.players} 人</Text>
              <Text type="secondary" style={{ fontSize: 12 }}>打码中 {data.locked.active} · 已转入 {data.locked.completed} · 已没收 {data.locked.forfeitedCount}</Text>
              <Text type="secondary" style={{ fontSize: 12 }}>成本率 {pct(data.locked.costRateBps)} · 完成率 {pct(data.locked.completionBps)}</Text>
            </Space>
          </Card>

          {/* ── ② 现金 ──────────────────────────────────────────────────── */}
          <Card size="small" title="即时现金(免打码,发出即真金)">
            <Row gutter={[12, 12]}>
              <Col xs={12} md={8}><Statistic title="已发放" value={fmtUsd(data.cash.amountCents)} valueStyle={{ color: '#cf1322' }} /></Col>
              <Col xs={12} md={8}><Statistic title="笔数" value={data.cash.grants} /></Col>
              <Col xs={12} md={8}><Statistic title="覆盖玩家" value={data.cash.players} /></Col>
            </Row>
            <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
              现金与上面的锁定奖金<b>是两种钱,不要相加</b>:锁定奖金要玩家打够码转成真金才算花出去,
              而现金发出去就是真金。所以这里不给「合计发放」——那个数对应不上账本里的任何一笔。
            </Paragraph>
          </Card>

          {data.inProgressUsers !== null ? (
            <Card size="small">
              <Statistic title="进度进行中的玩家" value={data.inProgressUsers} suffix="人"
                formatter={(v) => <span>{v}</span>} />
              <Text type="secondary" style={{ fontSize: 12 }}>已经攒了进度但还没达标发放的人;达标发出后计数归零。</Text>
            </Card>
          ) : null}

          {/* ── 报名情况(2026-09-13 报名制)。**不要求报名的活动整块不渲染** ——
                 渲染成「0 人」会让运营以为「这活动要报名但没人来」,而它压根不用报名。 */}
          {data.optIn ? (
            <Card size="small" title="谁参与了这条活动">
              <Row gutter={16}>
                <Col xs={12} md={8}>
                  <Statistic title="已报名" value={data.optIn.enrolled} suffix="人"
                    formatter={(v) => <span>{v}</span>} />
                </Col>
                <Col xs={12} md={8}>
                  <Statistic title="报了名还没拿到钱" value={data.optIn.enrolledNotGranted} suffix="人"
                    formatter={(v) => <span>{v}</span>} />
                </Col>
              </Row>
              {/* 这两个数各自都答不了问题,必须放在一起看 —— 所以把怎么读写出来。 */}
              <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 8 }}>
                {data.optIn.enrolled === 0
                  ? '一个人都没报名 —— 这条活动现在一分也发不出去。先去把活动推出去,而不是改条件。'
                  : '「报了名还没拿到钱」是这两个数的差:他们已经点过「参与活动」,只是还没满足条件。'
                    + '这个数一直不降,通常是条件配得太紧,而不是没人来。'}
              </Paragraph>
              {data.optIn.recent.length > 0 ? (
                <>
                  <Divider style={{ margin: '8px 0' }} />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    最近报名的 {data.optIn.recent.length} 人(只显示最近 {data.optIn.recentLimit} 条,不是全部):
                  </Text>
                  <div style={{ marginTop: 6, maxHeight: 220, overflowY: 'auto' }}>
                    {data.optIn.recent.map((r) => (
                      <div key={r.userId} style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
                        <Text style={{ fontSize: 12 }}>{r.playerNo ? `#${r.playerNo} · ` : ''}{r.username}</Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>{t.dateTime(r.enrolledAtIso)}</Text>
                      </div>
                    ))}
                  </div>
                </>
              ) : null}
            </Card>
          ) : null}

          {/* ── ③ 趋势 ──────────────────────────────────────────────────── */}
          <Card size="small" title={`近 ${data.trendDays} 天投放节奏`}>
            <MiniTrend trend={data.trend} />
            <Space size={12} style={{ marginTop: 8 }}>
              <Text type="secondary" style={{ fontSize: 12 }}><span style={{ display: 'inline-block', width: 8, height: 8, background: '#1677ff', marginRight: 4 }} />锁定奖金</Text>
              <Text type="secondary" style={{ fontSize: 12 }}><span style={{ display: 'inline-block', width: 8, height: 8, background: '#cf1322', marginRight: 4 }} />现金</Text>
              <Text type="secondary" style={{ fontSize: 12 }}>按你所在租户的时区归日;鼠标悬停看当日明细。<b>趋势固定看近 30 天</b>,不随上面的统计范围变化。</Text>
            </Space>
          </Card>

          {/* ── ④ 预算 ──────────────────────────────────────────────────── */}
          <Card size="small" title="预算消耗">
            {b && !b.configured ? (
              <Alert type="error" showIcon message="没有配预算 —— 这个活动一分都不会发"
                description="在「营销预算」页给它配一个额度(可以配成不限额),否则即使状态是生效中也不会发放。" />
            ) : b ? (
              <Row gutter={[12, 12]}>
                <Col xs={12} md={8}><Statistic title="额度" value={b.budgetCents === null ? '不限额' : fmtUsd(b.budgetCents)} /></Col>
                <Col xs={12} md={8}><Statistic title="已用" value={fmtUsd(b.grantedCents)} /></Col>
                <Col xs={12} md={8}>
                  <Statistic title="剩余" value={b.remainingCents === null ? '—' : fmtUsd(b.remainingCents)}
                    valueStyle={b.exhausted ? { color: '#cf1322' } : undefined} />
                </Col>
              </Row>
            ) : null}
            {b ? (
              <Space wrap style={{ marginTop: 8 }}>
                <Tag>{b.mode === 'strict' ? '严格:额度用完立即停发' : b.mode === 'soft' ? '宽松:超了仍发,只记录告警' : '未知模式'}</Tag>
                {b.exhausted ? <Tag color="red">额度已用完 · 停发中</Tag> : null}
                {b.kind === 'campaign' ? <Tag color="orange">额度挂在旧活动档案上(迁移产物)</Tag> : null}
              </Space>
            ) : null}
          </Card>

          {/* ── ⑤ 逐笔发放记录:**同一个组件,传 ruleId**,不抄一份 ────────── */}
          <Card size="small" title="锁定奖金逐笔记录" bodyStyle={{ padding: 0 }}>
            <BonusGrants ruleId={data.ruleId} />
          </Card>
          <Text type="secondary" style={{ fontSize: 12 }}>
            逐笔记录只含锁定奖金 —— 现金发放不产生奖金行(直接入账),要逐笔核对请查交易记录。
          </Text>
        </Space>
      ) : null}
    </Drawer>
  );
}
