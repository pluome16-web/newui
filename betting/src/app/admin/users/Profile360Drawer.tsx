'use client';
import { fmtUsd, useAdminTime, StatusTag, userStatusKey, fundsHoldStatusKey } from '@/components/admin';
import { formatUsd } from '@/lib/money';
import { roundNoText } from '@/lib/adminRoundSpec';
import { rateBpsPct, xpDisplay, WEEKDAY_CN, REWARD_LABEL, rewardStatusText, VIP_REWARD_HISTORY_MAX, stipendGateText } from '@/lib/playerRewardsSpec';
import { countryName } from '@/lib/geoTiers';
import { useEffect, useState } from 'react';
import { Alert, App, Button, Collapse, Descriptions, Drawer, Input, Modal, Select, Space, Tabs, Tag, Tooltip, Typography } from 'antd';
import { InfoCircleOutlined } from '@ant-design/icons';
import { TELEGRAM_MAX } from '@/lib/identitySpec';
import { DIMENSION_DICT, LIFECYCLE_DICT, VALUE_BAND_DICT, type LifecycleKey, type ValueBand } from '@/lib/profileEngine';
import { MemberFundsSummary } from './MemberFundsSummary';
import { factorUnavailableText } from './profileFactorText';
import { TIER_LABEL, TIER_SHORT, TIER_SERVICE, TIER_COLOR, type Tier } from '@/lib/scoringSpec';

const { Text, Title } = Typography;

/** AI 摘要的展示形状。**分点是结构化的**,不是一段 markdown 文本 —— antd 不解析 markdown。 */
interface SummaryView {
  points: { label: string; text: string }[];
  generatedAt: string;
  cached: boolean;
}

// 用户 360 抽屉(PRD §3.5):五轴 SVG 雷达 + 生命周期状态卡 + 标签卡 + 因子明细。
// 实时算(打开时请求),与列表物化列同算法不同时效;安全轴下钻走既有风险画像抽屉。

interface AxisFactor { metric: string; label: string; raw: string; achievedBps: number; weight: number; points: number; noData: boolean }
interface Axis { dimension: string; score: number | null; band?: ValueBand; state: 'ok' | 'noData' | 'insufficient'; factors: AxisFactor[] }
interface P360 {
  axes: Axis[];
  lifecycle: { key: LifecycleKey; at: string | null };
  cards: {
    preference: { label: string; turnoverCents: string }[];
    referral: { count: number; isPro: boolean };
    tags: string[];
  };
  churn: { score: number | null; band: 'high' | 'medium' | 'low' | null; factors: { label: string; points: number }[]; reason: string | null; modelVersion: number; trained: boolean };
  bandHistory: { day: string; band: string | null; score: number | null }[];
  meta: { valueBandAt: string | null; configInvalid: boolean };
}

const STATE_LABEL = { noData: '无数据', insufficient: '数据不足' } as const;

// 风险档的文案与颜色 —— 用户列表的「风险画像」抽屉与本抽屉「风险」一格共用这一份(2026-10-04 起风险列从列表收进本抽屉)。
export type RiskBand = 'low' | 'medium' | 'high';
export const RISK_BAND_LABEL: Record<RiskBand, string> = { low: '低', medium: '中', high: '高' };
export const RISK_BAND_COLOR: Record<RiskBand, string | undefined> = { low: undefined, medium: 'gold', high: 'red' };
// 金额一律走共用件(2026-09-01 后台金额普查):此前这里是私有的 `Number(cents)/100`,
// **浮点参与金额换算**,而资金规范第一条就禁止它;大额还会掉精度。`fmtUsd` 走 BigInt。
const usd = (cents: string) => fmtUsd(cents);

/** 基本信息区消费的列表行字段(列表接口本来就返回,零新查询 —— 整行传进来直接渲染)。 */
/** 归属地展示:主字段是**注册地**;最近登录地不同才补一句,相同就不啰嗦。 */
function geoText(country?: string | null, lastCountry?: string | null): string {
  if (!country && !lastCountry) return '—';
  if (!country) return `最近登录 ${countryName(lastCountry!)}`;
  if (!lastCountry || lastCountry === country) return countryName(country);
  return `${countryName(country)} · 最近登录 ${countryName(lastCountry)}`;
}

export interface BasicUserInfo {
  username: string;
  /** 玩家编号(10 位)。`null` = 存量账号在回填脚本跑过之前没有。 */
  playerNo: string | null;
  displayName: string | null;
  telegram: string | null;
  status: string;
  /** 资金保护态(PRD §3.3)。`null` = 没挂。三列一起给:放行前要核「什么时候冻的、谁冻的」。 */
  fundsHoldReason: string | null;
  fundsHoldAt: string | null;
  fundsHoldBy: string | null;
  country?: string | null;
  lastCountry?: string | null;
  twoFactorEnabled: boolean;
  emailVerified: boolean;
  hasEmail: boolean;
  /** 打码后的邮箱(`ab…@example.com`);完整邮箱只经「查看」接口取(先落审计)。 */
  emailMasked: string | null;
  vip: string;
  createdAt: string;
  balances: { currency: string; balance: string }[];
  role: string;
  depositAddresses: { family: string; address: string }[];
  // ── 以下四样 2026-10-04 起从列表收进本抽屉(PRD 2026-10-04-user-list-funds §3.3),列表行里本来就有 ──
  /** 上级(推广邀请他的人)的展示名;`null` = 没有上级。 */
  referrerName: string | null;
  riskScore: number;
  riskBand: RiskBand;
  /** 客户等级(生效档)。**null = 还没算过**,不是「待观察」。 */
  customerTier: Tier | null;
  /** 最后一次登录。`null` 不等于"没登录过" —— 几乎总是记录已过保留期被清理。 */
  lastLogin: { ip: string | null; at: string; country: string | null } | null;
}

function dictOf(dim: string) {
  return DIMENSION_DICT[dim as keyof typeof DIMENSION_DICT];
}

// ── 轻量 SVG 雷达:轴数自适应;无数据轴灰显、不画 0(顶点跳过)────────────────────
function RadarSVG({ axes }: { axes: Axis[] }) {
  const size = 300, cx = size / 2, cy = size / 2, R = 100;
  const n = axes.length;
  const angle = (i: number) => (-90 + (i * 360) / n) * (Math.PI / 180);
  const pt = (i: number, r: number) => [cx + r * Math.cos(angle(i)), cy + r * Math.sin(angle(i))];
  const ring = (level: number) => axes.map((_, i) => pt(i, (R * level) / 100).join(',')).join(' ');
  const okPts = axes.map((a, i) => (a.state === 'ok' && a.score != null ? pt(i, (R * a.score) / 100) : null));
  const polygon = okPts.filter(Boolean) as number[][];
  return (
    <svg viewBox={`0 0 ${size} ${size}`} width="100%" style={{ maxWidth: 320, display: 'block', margin: '0 auto' }}>
      {[25, 50, 75, 100].map((l) => (
        <polygon key={l} points={ring(l)} fill="none" stroke="#e5e5e5" strokeWidth={1} />
      ))}
      {axes.map((a, i) => {
        const [x, y] = pt(i, R);
        return <line key={a.dimension} x1={cx} y1={cy} x2={x} y2={y} stroke={a.state === 'ok' ? '#d0d0d0' : '#ececec'} strokeWidth={1} />;
      })}
      {polygon.length >= 3 && (
        <polygon points={polygon.map((p) => p.join(',')).join(' ')} fill="rgba(22,119,255,0.18)" stroke="#1677ff" strokeWidth={2} strokeLinejoin="round" />
      )}
      {okPts.map((p, i) => p && <circle key={i} cx={p[0]} cy={p[1]} r={3} fill="#1677ff" />)}
      {axes.map((a, i) => {
        const [x, y] = pt(i, R + 24);
        const d = dictOf(a.dimension);
        const ok = a.state === 'ok';
        return (
          <text key={a.dimension} x={x} y={y} textAnchor="middle" dominantBaseline="middle"
            fontSize={12} fill={ok ? '#333' : '#bbb'}>
            {d.label}{ok ? ` ${a.score}` : ''}
          </text>
        );
      })}
    </svg>
  );
}


/**
 * 三方注单明细(2026-08-03,PRD `2026-08-03-cryptogame-order-ingest.md`)。
 *
 * 补的是这个空白:此前客服面对玩家投诉,只能说「您这局扣了 X」,说不出他押的是什么。
 *
 * **覆盖面不对称必须写在脸上**:这里只有 cryptogame 与 EliteHubz 两家的注单 —— 各由一条每日任务
 * (`cryptogame-order-pull` / `elitehubz-betdata-pull`)拉回前一天的单子落进 `ProviderBetOrder`;
 * 自研游戏与六合彩不进这张表,当天下的注也要次日才拉得到。
 * 不写的话,运营看到一个只玩自研或今天才玩的玩家这里空着,会以为数据坏了 ——
 * 与漏斗「只看自研会让只玩三方的玩家整批显示为流失」同类。
 */
function ProviderOrders({ userId }: { userId: string | null }) {
  const T = useAdminTime();
  const [d, setD] = useState<{
    orders: Array<{ orderId: string; roundRef: string; gameCode: string; betType: string | null; betValue: string | null; result: string | null; betAmount: string; payout: string; odds: string | null; betTime: string; roundNo: string | null }>;
    coverageNote: string;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    setD(null); setErr(null);
    fetch(`/api/admin/users/${encodeURIComponent(userId)}/orders`)
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok || !j?.ok) throw new Error(j?.error ?? `加载失败(${r.status})`);
        setD(j.data);
      })
      .catch((e: Error) => setErr(e.message));
  }, [userId]);

  if (err) return <Alert type="error" showIcon style={{ marginTop: 16 }} message="三方注单加载失败" description={err} />;
  if (!d) return null;

  return (
    <div style={{ marginTop: 16 }}>
      <Title level={5} style={{ marginBottom: 8 }}>三方注单明细</Title>
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>{d.coverageNote}</Text>
      {d.orders.length === 0
        ? <Text type="secondary" style={{ fontSize: 12 }}>这位玩家在 cryptogame、EliteHubz 两家都没有注单记录 —— 也可能他只玩了自研游戏或六合彩(不在本表),或者是今天才下的注(每天拉回前一天的注单)。</Text>
        : (
          <Space direction="vertical" size={2} style={{ width: '100%' }}>
            {d.orders.slice(0, 20).map((o) => (
              <div key={o.orderId} style={{ fontSize: 12 }}>
                <Text type="secondary">{T.dateTime(o.betTime)}</Text>{' '}
                {/* 注单号(T06):经我方下注记录对到那一局的号(D-133);对不上显示占位,不拿对方单号顶上 */}
                <Text copyable={o.roundNo ? { text: roundNoText(o.roundNo) } : false} type={o.roundNo ? undefined : 'secondary'}
                  style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}>{roundNoText(o.roundNo)}</Text>{' '}
                <Text strong>{o.gameCode}</Text>{' '}
                {/* 押注内容原样显示 —— 取值集合尚未从对方拿到(r14 Q3),
                    认不出的一律照显,不猜含义、不显示成空白 */}
                <Text>{o.betType ?? '(押注类型未提供)'}{o.betValue ? ` / ${o.betValue}` : ''}</Text>{' '}
                {o.odds && <Text type="secondary">@{o.odds}</Text>}{' '}
                <Text type="secondary">投 {fmtUsd(o.betAmount)} · 派 {fmtUsd(o.payout)}</Text>
                {o.result && <Text type="secondary"> · {o.result}</Text>}
              </div>
            ))}
            {d.orders.length > 20 && <Text type="secondary" style={{ fontSize: 12 }}>仅显示最近 20 条(共 {d.orders.length} 条)</Text>}
          </Space>
        )}
    </div>
  );
}

/**
 * 单个玩家的行为时间线(2026-08-02 埋点查询面)。
 *
 * 三种"没有内容"的原因**必须分开说**,否则运营看到的都是一片空白:
 *   · 没有 `analytics.view` 权限 → 说"需要单独授权",而不是显示空列表
 *     (空列表会让人以为"这个人没行为",那是完全不同的结论);
 *   · 平台侧不给单人明细(口径⑤)→ 说是有意的边界;
 *   · 真的没数据 → 说清埋点是哪天开始收的。
 */
function UserTimeline({ userId }: { userId: string | null }) {
  const T = useAdminTime();
  const [rows, setRows] = useState<Array<{ id: string; typeLabel: string; occurredAt: string; summary: string }> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    setRows(null); setErr(null);
    fetch(`/api/admin/analytics/timeline?userId=${encodeURIComponent(userId)}&days=30`)
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok || !j?.ok) throw new Error(j?.error ?? `加载失败(${r.status})`);
        setRows(j.data.rows);
      })
      .catch((e: Error) => setErr(e.message));
  }, [userId]);

  return (
    <div>
      <Title level={5} style={{ marginBottom: 8 }}>行为时间线</Title>
      {/* **说清这条流筛掉了什么**(2026-09-02 盘点 #2)。心跳每 5 分钟一条,占整张事件表的 61%;
          实测有玩家最近 50 条里 49 条是心跳,而他另有 187 条有用记录被挤在窗口外。
          默认排除之后必须写出来 —— 不写的话,运营会把「筛过的一段」读成「他就干了这些」,
          那比噪音更糟。想看在线情况去「行为数据 · 行为概览」的在线时长分布。 */}
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
        不含「在线心跳」(每 5 分钟一条,会淹掉其余行为);在线时长看「行为数据 · 行为概览」
      </Text>
      {err ? (
        <Text type="secondary" style={{ fontSize: 12 }}>{err}</Text>
      ) : rows === null ? (
        <Text type="secondary" style={{ fontSize: 12 }}>加载中…</Text>
      ) : rows.length === 0 ? (
        <Text type="secondary" style={{ fontSize: 12 }}>
          最近 30 天没有行为记录 —— 行为埋点自 2026-08-02 起才开始收集。
        </Text>
      ) : (
        <Space direction="vertical" size={2} style={{ width: '100%' }}>
          {rows.map((r) => (
            <div key={r.id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
              <Text type="secondary" style={{ minWidth: 128 }}>{T.dateTime(new Date(r.occurredAt))}</Text>
              <Tag>{r.typeLabel}</Tag>
              {r.summary ? <Text type="secondary">{r.summary}</Text> : null}
            </div>
          ))}
        </Space>
      )}
    </div>
  );
}

/**
 * 「奖励」分块(2026-09-05,审计 #7):这个玩家的**返水 / VIP 礼金 / 签到**。
 *
 * 存在的理由:四条发钱路径里只有返佣有专属后台面,另外三条运营只能看配置页和汇总报表 ——
 * 玩家来问「我的返水为什么是这个数」「月礼金怎么没到」,客服只能去翻数据库。
 *
 * **一个数都不在这里算。** 接口那侧直接调玩家自己看的那三个读函数
 * (`rebateOverview` / `vipCenterView` / `getCheckinStatus`),后台原样端上来 ——
 * 客服拿着一个玩家看不到的数去解释,比不显示更糟(admin-design.md 那条,2026-08-16 实撞)。
 * 展示写法(百分比 / 经验 / 星期)也是与玩家端**同一份**实现,见 `playerRewardsSpec`。
 *
 * 空态一律说清**是哪一步没做**:「租户没开 VIP」要去翻开关,「这个玩家没打码」要去看下注 ——
 * 两件事去的是完全不同的页面,合并成「暂无数据」等于什么都没说。
 */
interface RewardsView {
  rebate: {
    totalCents: string; claimedCents: string; claimableCents: string; minClaimCents: string;
    canClaim: boolean; accrualStopped: boolean;
    /** 次日场馆「今日打码」与阶梯比例的取数状态(返水第二期):`failed` 时两格写「取数失败」。 */
    liveStatus: 'ok' | 'skipped' | 'failed';
    /** 玩家返水中心那张三层表,摊平成一列;**每行带着它属于哪个一级类别**。 */
    rates: {
      categoryKey: string; categoryLabel: string;
      venueKey: string; venueName: string; ruleLabel: string;
      priced: boolean; mode: string; pricing: string;
      myRateBps: number | null; todayTurnoverCents: string | null;
    }[];
    empty: { step: string; text: string } | null;
  };
  vip:
    | { enabled: false; empty: { step: string; text: string } }
    | {
      enabled: true; level: number; levelName: string | null; xpCents: string;
      nextTier: { level: number; name: string; xpThresholdCents: string } | null;
      toNextXpCents: string | null;
      gifts: { key: string; label: string; amountCents: string; wagerX: number; expiryDays: number }[];
      stipend: { weeklyStipendDay: number; monthlyStipendDay: number; birthdayMinSetDays: number; weeklyEnabled: boolean; monthlyEnabled: boolean };
      /** 周/月礼金双门槛(经验 ∨ 充值,0 = 不启用)。值与玩家 VIP 页同源,说法走 `stipendGateText`。 */
      stipendGate: {
        weekly: { xpThresholdCents: string; depositCents: string };
        monthly: { xpThresholdCents: string; depositCents: string };
      };
    };
  /** 已发放的礼金流水(T14)。**不挂在 vip 底下** —— VIP 关掉不没收已发的,见取数层注释。 */
  grants: {
    rows: {
      type: string; tierLevel: number; amountCents: string; periodKey: string; createdAt: string;
      status: string; progressCents: string | null; requiredCents: string | null; convertedCents: string | null;
    }[];
    empty: { step: string; text: string } | null;
  };
  checkin: {
    streak: number; nextDay: number; canClaim: boolean;
    schedule: { day: number; amount: string; claimed: boolean; isNext: boolean }[];
    empty: { step: string; text: string } | null;
  };
}

/**
 * 礼金状态的**颜色**(文案在 `rewardStatusText`,与玩家页同一份)。
 *
 * ⚠️ 这一档**没有走 `StatusTag`**,是有意的:注册表里的 `COMPLETED/EXPIRED/CANCELLED`
 * 说的是「已完成 / 已过期 / 已取消」,而玩家在 VIP 中心看到的是「已转可提现 / 已过期作废 / 已取消」——
 * 走注册表就等于客服念的词和玩家看的词不是一个,那正是这一单要消灭的东西。
 * 而且「打码中 $80.00/$136.00」带着进度,静态注册表本来也放不下。
 */
const GIFT_TAG_COLOR: Record<string, string> = {
  DIRECT: 'green', COMPLETED: 'green', ACTIVE: 'gold', EXPIRED: 'red', CANCELLED: 'default',
};

const row = { display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12, flexWrap: 'wrap' } as const;

function PlayerRewards({ userId }: { userId: string | null }) {
  const T = useAdminTime();
  const [d, setD] = useState<RewardsView | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    setD(null); setErr(null);
    fetch(`/api/admin/users/${encodeURIComponent(userId)}/rewards`)
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok || !j?.ok) throw new Error(j?.error ?? `加载失败(${r.status})`);
        setD(j.data as RewardsView);
      })
      .catch((e: Error) => setErr(e.message));
  }, [userId]);

  return (
    <div>
      <Title level={5} style={{ marginBottom: 8 }}>奖励</Title>
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
        与玩家自己看到的是同一份数据(返水中心 / VIP 俱乐部 / 每日签到),逐位相同 —— 可以照着念给玩家听。
      </Text>
      {err ? (
        <Text type="secondary" style={{ fontSize: 12 }}>{err}</Text>
      ) : !d ? (
        <Text type="secondary" style={{ fontSize: 12 }}>加载中…</Text>
      ) : (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          {/* ── 返水 ───────────────────────────────────────────────────── */}
          <div>
            <Text strong style={{ fontSize: 13 }}>返水</Text>
            {/* 说的是**返水自己那个开关**(PRD D-1,战役 T04/T07)——原文写「VIP 已关闭」,
                而 VIP 关着的租户返水照常计提,客服照它去翻 VIP 开关只会白跑一趟。 */}
            {d.rebate.accrualStopped && (
              <Alert
                type="warning" showIcon style={{ marginTop: 4, fontSize: 12 }}
                message="返水开关已关闭:不再产生新的返水。已经挣到的照常显示,玩家也仍然能领 —— 开关只停计提,不没收。"
              />
            )}
            <div style={{ ...row, marginTop: 4 }}>
              <Text type="secondary">累计计提</Text><Text strong>{fmtUsd(d.rebate.totalCents)}</Text>
              <Text type="secondary">已领取</Text><Text>{fmtUsd(d.rebate.claimedCents)}</Text>
              <Text type="secondary">可领取</Text><Text strong>{fmtUsd(d.rebate.claimableCents)}</Text>
            </div>
            <div style={row}>
              <Text type="secondary">领取门槛 {fmtUsd(d.rebate.minClaimCents)}</Text>
              {d.rebate.canClaim
                ? <Tag color="green">此刻可领</Tag>
                : <Tag>此刻领不了(没到门槛或无可领)</Tag>}
            </div>
            {d.rebate.empty && (
              <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>{d.rebate.empty.text}</Text>
            )}
            {d.rebate.rates.length > 0 && (
              <Space direction="vertical" size={2} style={{ width: '100%', marginTop: 6 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>他现在的返水比例(按场馆定价,与玩家返水中心那张表逐行同源):</Text>
                {d.rebate.rates.map((g) => (
                  <div key={g.venueKey} style={row}>
                    <Tag style={{ marginInlineEnd: 0 }}>{g.categoryLabel}</Tag>
                    <Text strong>{g.venueName}</Text>
                    <Text type="secondary">{g.ruleLabel}</Text>
                    {/* 「还没设比例」与「比例是 0%」是两回事:前者整个不计提,玩家在那儿打的流水
                        连「今日已打」都不会记。写成 0% 会让客服对玩家说「你那档就是 0」,而真相是
                        运营还没给这一行填价 —— 两句话指向完全不同的下一步。 */}
                    {g.priced
                      ? (g.myRateBps != null
                        ? <Text style={{ fontFamily: 'monospace' }}>{rateBpsPct(g.myRateBps)}</Text>
                        : <Text type="danger">当前档取数失败</Text>)
                      : <Tag color="orange">还没设比例(不计提)</Tag>}
                    <Text type="secondary">{g.mode === 'realtime' ? '实时' : '日结'}{g.pricing === 'tiered' ? ' · 阶梯' : ''}</Text>
                    {/* 次日场馆的今日打码是实时汇总(返水第二期);取不到时**写取不到,不写 $0** ——
                        客服照着 $0 会告诉玩家「你今天没打」(PRD §3.8)。阶梯比例同理,见上一格。 */}
                    {g.todayTurnoverCents != null
                      ? <Text type="secondary">今日打码 {fmtUsd(g.todayTurnoverCents)}</Text>
                      : <Text type="danger">今日打码{d.rebate.liveStatus === 'failed' ? '取数失败' : '未计算'}</Text>}
                  </div>
                ))}
              </Space>
            )}
          </div>

          {/* ── VIP 礼金 ────────────────────────────────────────────────── */}
          <div>
            <Text strong style={{ fontSize: 13 }}>VIP 礼金</Text>
            {!d.vip.enabled ? (
              <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>{d.vip.empty.text}</Text>
            ) : (
              <Space direction="vertical" size={2} style={{ width: '100%', marginTop: 4 }}>
                <div style={row}>
                  <Tag color="gold">V{d.vip.level}{d.vip.levelName ? ` · ${d.vip.levelName}` : ''}</Tag>
                  <Text type="secondary">经验 {xpDisplay(d.vip.xpCents)}</Text>
                  {d.vip.nextTier
                    ? <Text type="secondary">
                      离 V{d.vip.nextTier.level}({d.vip.nextTier.name})还差 {fmtUsd(d.vip.toNextXpCents)} 加权打码
                    </Text>
                    : <Text type="secondary">已是最高档</Text>}
                </div>
                {d.vip.gifts.map((g) => (
                  <div key={g.key} style={row}>
                    <Text type="secondary" style={{ minWidth: 56 }}>{g.label}</Text>
                    <Text strong>{fmtUsd(g.amountCents)}</Text>
                    <Text type="secondary">
                      {g.wagerX > 0 ? `需打码 ${g.wagerX} 倍 · ${g.expiryDays} 天到期` : '免打码,直入余额'}
                    </Text>
                  </div>
                ))}
                <Text type="secondary" style={{ fontSize: 12 }}>
                  周礼金每周{WEEKDAY_CN[d.vip.stipend.weeklyStipendDay - 1]}结算上周期(门槛:{stipendGateText(d.vip.stipendGate.weekly)}){d.vip.stipend.weeklyEnabled ? '' : ' · 本站已暂停周礼金'};
                  月礼金每月 {d.vip.stipend.monthlyStipendDay} 日结算(门槛:{stipendGateText(d.vip.stipendGate.monthly)}){d.vip.stipend.monthlyEnabled ? '' : ' · 本站已暂停月礼金'};
                  生日礼金需提前 {d.vip.stipend.birthdayMinSetDays} 天设置生日。
                </Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  「周/月礼金没到账」最常见的原因就是上一句里的<Text strong>两个门槛都没过</Text>(本周期经验、本周期到账充值,满足任一即发;门槛 0 = 那条不启用)—— 先对一下他上周期的投注与充值。
                </Text>
              </Space>
            )}
          </div>

          {/* ── 已发放礼金(T14:客服要的「发了没 / 打码走到哪 / 转没转成可提现」)── */}
          <div>
            <Text strong style={{ fontSize: 13 }}>已发放礼金</Text>
            <Text type="secondary" style={{ fontSize: 12, marginInlineStart: 8 }}>
              最近 {VIP_REWARD_HISTORY_MAX} 条,与玩家 VIP 中心「礼金记录」是同一份数据
            </Text>
            {d.grants.empty && (
              <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>{d.grants.empty.text}</Text>
            )}
            {d.grants.rows.length > 0 && (
              <div style={{ marginTop: 4, maxHeight: 220, overflowY: 'auto' }}>
                {d.grants.rows.map((r, i) => (
                  <div key={`${r.type}-${r.periodKey}-${i}`} style={row}>
                    <Text type="secondary" style={{ fontFamily: 'monospace' }}>{T.date(r.createdAt)}</Text>
                    <Text style={{ minWidth: 56 }}>{REWARD_LABEL[r.type] ?? r.type}</Text>
                    <Tag style={{ marginInlineEnd: 0 }}>V{r.tierLevel}</Tag>
                    <Text strong>{fmtUsd(r.amountCents)}</Text>
                    <Tag color={GIFT_TAG_COLOR[r.status] ?? 'default'} style={{ marginInlineEnd: 0 }}>{rewardStatusText(r)}</Tag>
                    {r.status === 'COMPLETED' && (
                      <Text type="secondary">已转 {fmtUsd(r.convertedCents)}</Text>
                    )}
                    <Text type="secondary">期次 {r.periodKey}</Text>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ── 签到 ───────────────────────────────────────────────────── */}
          <div>
            <Text strong style={{ fontSize: 13 }}>签到</Text>
            <div style={{ ...row, marginTop: 4 }}>
              <Text type="secondary">连签</Text><Text strong>{d.checkin.streak} 天</Text>
              <Text type="secondary">下一次落在第 {d.checkin.nextDay} 档</Text>
              {d.checkin.canClaim ? <Tag color="green">今天还没签</Tag> : <Tag>今天已签</Tag>}
            </div>
            {d.checkin.empty && (
              <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>{d.checkin.empty.text}</Text>
            )}
            <Space size={[4, 4]} wrap style={{ marginTop: 4 }}>
              {d.checkin.schedule.map((s) => (
                <Tag key={s.day} color={s.isNext ? 'blue' : s.claimed ? 'green' : undefined}>
                  第{s.day}天 {formatUsd(s.amount)}
                </Tag>
              ))}
            </Space>
          </div>
        </Space>
      )}
    </div>
  );
}

/**
 * 近期登录(异地/新设备提醒批,2026-08-06)。
 *
 * 存在的理由很具体:客服一定会被问「我收到一条提醒,这是我吗」——
 * 那一刻运营要能看到**和玩家完全一样的那份记录**。所以两边走同一个服务层函数,
 * 不各写一份查询;各写一份的结果是客服和玩家对着两份对不上的记录说话,
 * 而那正是玩家最需要相信我们的时刻。
 *
 * 唯一的差别是这里多一列 IP。
 *
 * ⚠️ **勘误(2026-09-06,PO 拍板)**:本行原写「脱敏 IP(`203.0.113.*`)—— 完整 IP 根本没落库」。
 * 那个口径已被推翻:完整 IP 现在落 `LoginEvent.ip`,这一列显示的是完整值;
 * **只有存量行**(改动之前发生的登录)仍是脱敏形态 —— 它们的原始值从没存过,补不回来。
 * 玩家侧那一半没变:安全中心的登录历史不给 IP,在线会话给的仍是脱敏值。
 */
function LoginEvents({ userId }: { userId: string | null }) {
  const T = useAdminTime();
  const [rows, setRows] = useState<Array<{
    id: string; at: string; countryName: string | null; deviceLabel: string;
    newDevice: boolean; newCountry: boolean; notified: boolean; ip?: string | null;
  }> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    setRows(null); setErr(null);
    fetch(`/api/admin/users/${encodeURIComponent(userId)}/login-events`)
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok || !j?.ok) throw new Error(j?.error ?? `加载失败(${r.status})`);
        setRows(j.data.events);
      })
      .catch((e: Error) => setErr(e.message));
  }, [userId]);

  return (
    <div>
      <Title level={5} style={{ marginBottom: 8 }}>近期登录</Title>
      {err ? (
        <Text type="secondary" style={{ fontSize: 12 }}>{err}</Text>
      ) : rows === null ? (
        <Text type="secondary" style={{ fontSize: 12 }}>加载中…</Text>
      ) : rows.length === 0 ? (
        <Text type="secondary" style={{ fontSize: 12 }}>
          还没有登录记录 —— 登录判定自 2026-08-06 起才开始记录。
        </Text>
      ) : (
        <Space direction="vertical" size={2} style={{ width: '100%' }}>
          {rows.map((r) => (
            <div key={r.id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, flexWrap: 'wrap' }}>
              <Text type="secondary" style={{ minWidth: 128 }}>{T.dateTime(new Date(r.at))}</Text>
              <Text>{r.deviceLabel}</Text>
              <Text type="secondary">{r.countryName ?? '未知地点'}</Text>
              <Text type="secondary" style={{ fontFamily: 'monospace' }}>{r.ip ?? '—'}</Text>
              {r.newDevice && <Tag color="orange">新设备</Tag>}
              {r.newCountry && <Tag color="orange">新地点</Tag>}
              {r.notified && <Tag color="blue">已提醒</Tag>}
            </div>
          ))}
        </Space>
      )}
    </div>
  );
}

interface HoldRow {
  id: string; kind: string; status: string; ruleId: string; ruleName: string;
  requiredCents: string | null; countFrom: string | null; opensAt: string | null;
  expiresAt: string | null; createdAt: string;
}

/** 费率加成额度(2026-09-12,积木台批 4b)。金额一律**字符串的分**,前端不碰 BigInt。 */
interface BoostRow {
  id: string; kind: string; status: string; ruleId: string; ruleName: string;
  boostBps: number; quotaCents: string; usedCents: string; remainingCents: string;
  expiresAt: string; closedAt: string | null; createdAt: string;
  revokedBy: string | null; revokeReason: string | null;
  /** 「比例 / 额度 / 已用 / 剩余」那一句,**由服务端的纯层给** —— 前端自己拼的形态是
   *  同一笔加成在两处显示两套数(与美元符号五种写法同一条教训)。 */
  line: string;
}

const BOOST_KIND_LABEL: Record<string, string> = { rebate: '返水加成', referral: '返佣加成' };
/** 四档各说各的 —— 「用完了」「过期了」「被撤了」事后追责是三件事,合并了查不出。 */
const BOOST_STATUS_LABEL: Record<string, { text: string; color?: string }> = {
  OPEN: { text: '生效中', color: 'green' },
  USED: { text: '额度已用完' },
  EXPIRED: { text: '已到期作废' },
  REVOKED: { text: '运营已撤销', color: 'orange' },
};

const HOLD_KIND_LABEL: Record<string, string> = {
  review: '人工稽核', wagering: '打码倍数', timeLock: '时间锁',
};
/** 四档各说各的 —— 「自己满足了」「到期了」「被运营解除了」是三件事,合并了事后查不出。 */
const HOLD_STATUS_LABEL: Record<string, { text: string; color?: string }> = {
  OPEN: { text: '生效中', color: 'red' },
  CLEARED: { text: '已满足' },
  EXPIRED: { text: '已到期' },
  RELEASED: { text: '运营已解除', color: 'orange' },
};

export function Profile360Drawer({
  userId, username, user, open, onClose, onOpenRisk, canManage, onTelegramSaved,
  onFundsHoldReleased, canViewLedger,
}: {
  userId: string | null; username: string; user: BasicUserInfo | null;
  open: boolean; onClose: () => void; onOpenRisk: () => void; canManage: boolean;
  /** 存完把新值交回去 —— 这一格的数据来自列表行,不回写的话抽屉里改完、列表还是旧值。 */
  onTelegramSaved: (telegram: string | null) => void;
  /** 解除资金保护之后回写(这一格与列表的「资金保护」列是同一份数据)。 */
  onFundsHoldReleased: () => void;
  /** 有「查看交易」权限才显示「查看账变」—— 列一个点进去会被弹回来的入口比不列更糟。服务端算好传下来。 */
  canViewLedger: boolean;
}) {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [data, setData] = useState<P360 | null>(null);
  const [loading, setLoading] = useState(false);
  // 标签编辑(B2 写入口之一):自由输入 + 本租户已用标签联想;整体替换语义。
  const [tagDraft, setTagDraft] = useState<string[]>([]);
  const [tagOptions, setTagOptions] = useState<string[]>([]);
  const [tagSaving, setTagSaving] = useState(false);
  // Telegram 代改(后台唯一能改的玩家主数据,2026-08-29)。草稿单独存:
  // 直接绑 `user.telegram` 的话,父组件刷新列表会把运营正在输入的内容冲掉。
  const [tgEditing, setTgEditing] = useState(false);
  /** 出款条件义务(2026-09-11,积木台批 2)。**抽屉打开才拉** —— 大多数玩家一条都没有。 */
  const [holds, setHolds] = useState<HoldRow[] | null>(null);
  const [releasing, setReleasing] = useState<HoldRow | null>(null);
  /** 费率加成额度(批 4b)。同样**抽屉打开才拉** —— 大多数玩家一条都没有。 */
  const [boosts, setBoosts] = useState<BoostRow[] | null>(null);
  const [revoking, setRevoking] = useState<BoostRow | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [releaseReason, setReleaseReason] = useState('');
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [tgDraft, setTgDraft] = useState('');
  const [tgSaving, setTgSaving] = useState(false);
  // 解除资金保护(T08)。**唯一能放开 `unanchored_credit` 的入口** —— 那一档永不自动解除。
  const [holdOpen, setHoldOpen] = useState(false);
  const [holdNote, setHoldNote] = useState('');
  const [holdBusy, setHoldBusy] = useState(false);
  // AI 摘要(2026-08-02,第一个 AI 功能)。**打开抽屉不自动生成** ——
  // 每生成一次就是一次真实的大模型调用,花的是租户的钱。
  const [sum, setSum] = useState<SummaryView | null>(null);
  const [sumFail, setSumFail] = useState<string | null>(null);
  const [sumBusy, setSumBusy] = useState(false);
  // 两个页签(PRD 2026-10-03-member-funds-and-ledger §3.1):默认「概览」,换人时回到概览。
  const [tab, setTab] = useState<'overview' | 'profile'>('overview');
  // 完整邮箱:点「查看」才取(接口先写审计再返回)。换人时清掉 —— 否则上一个人的邮箱挂在这个人头上。
  const [revealedEmail, setRevealedEmail] = useState<string | null>(null);
  const [revealBusy, setRevealBusy] = useState(false);

  async function revealEmail() {
    if (!userId) return;
    setRevealBusy(true);
    try {
      const j = await fetch(`/api/admin/users/${userId}/email`, { method: 'POST' }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '查看失败');
      setRevealedEmail(j.data.email ?? '—');
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setRevealBusy(false);
    }
  }

  async function genSummary() {
    if (!userId) return;
    setSumBusy(true); setSumFail(null);
    try {
      const j = await fetch(`/api/admin/users/${userId}/summary`, { method: 'POST' }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '生成失败');
      if (j.data.failure) { setSumFail(j.data.failure.message); setSum(null); }
      else setSum(j.data.summary);
    } catch (e) {
      setSumFail((e as Error).message);
    } finally {
      setSumBusy(false);
    }
  }

  useEffect(() => {
    if (!open || !userId) return;
    setData(null);
    setLoading(true);
    // 换一个人时必须收起编辑态并清草稿 —— 否则上一个人的草稿会挂在这个人的输入框里,
    // 运营点「保存」就把 A 的联系方式写到了 B 头上,而界面看起来完全正常。
    setTgEditing(false); setTgDraft('');
    setTab('overview'); setRevealedEmail(null);
    // **只读缓存,绝不在这里生成** —— 生成是花钱动作,必须由运营显式点击。
    // 读缓存这条路径不花钱,所以打开即读是安全的。
    setSum(null); setSumFail(null);
    fetch(`/api/admin/users/${userId}/summary`)
      .then((r) => r.json())
      .then((j) => { if (j.ok && j.data.summary) setSum(j.data.summary); })
      .catch(() => { /* 摘要读不到不影响画像主体 */ });
    fetch(`/api/admin/users/${userId}/profile360`)
      .then((r) => r.json())
      .then((j) => { if (j.ok) { setData(j.data as P360); setTagDraft((j.data as P360).cards.tags); } })
      .finally(() => setLoading(false));
    fetch('/api/admin/users/tags').then((r) => r.json()).then((j) => { if (j.ok) setTagOptions(j.data.tags); });
    // 出款条件义务:拉不到就当没有,不让整个抽屉失败。
    setHolds(null);
    fetch(`/api/admin/users/${userId}/withdrawal-holds`)
      .then((r) => r.json())
      .then((j) => setHolds(j.ok ? (j.data.holds as HoldRow[]) : []))
      .catch(() => setHolds([]));
    // 费率加成额度:同理拉不到就当没有,不让整个抽屉失败。
    setBoosts(null); setRevoking(null); setRevokeReason('');
    fetch(`/api/admin/users/${userId}/rate-boosts`)
      .then((r) => r.json())
      .then((j) => setBoosts(j.ok ? (j.data.boosts as BoostRow[]) : []))
      .catch(() => setBoosts([]));
  }, [open, userId]);

  /** 解除一条义务。**原因必填** —— 服务端也校验(只在前端拦等于没拦)。 */
  async function doRelease() {
    if (!userId || !releasing) return;
    setReleaseBusy(true);
    try {
      const j = await fetch(`/api/admin/users/${userId}/withdrawal-holds`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ holdId: releasing.id, reason: releaseReason }),
      }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '解除失败');
      message.success('已解除。这条出款条件不再挡这个玩家的提现。');
      setHolds((prev) => (prev ?? []).map((h) => (h.id === releasing.id ? { ...h, status: 'RELEASED' } : h)));
      setReleasing(null);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '解除失败');
    } finally {
      setReleaseBusy(false);
    }
  }

  /** 撤销一条加成。**原因必填** —— 服务端也校验(只在前端拦等于没拦)。 */
  async function doRevoke() {
    if (!userId || !revoking) return;
    setRevokeBusy(true);
    try {
      const j = await fetch(`/api/admin/users/${userId}/rate-boosts`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ boostId: revoking.id, reason: revokeReason }),
      }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '撤销失败');
      message.success('已撤销。这个玩家今后按原本的比例算,已经多给出去的不追回。');
      setBoosts((prev) => (prev ?? []).map((b) => (b.id === revoking.id ? { ...b, status: 'REVOKED' } : b)));
      setRevoking(null);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '撤销失败');
    } finally {
      setRevokeBusy(false);
    }
  }

  async function saveTags() {
    if (!userId) return;
    setTagSaving(true);
    try {
      const j = await fetch('/api/admin/users', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'setTags', userId, tags: tagDraft }),
      }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '保存失败');
      message.success('标签已保存');
      setData((d) => d && ({ ...d, cards: { ...d.cards, tags: j.data.tags } }));
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setTagSaving(false);
    }
  }

  async function releaseFundsHold() {
    if (!userId) return;
    setHoldBusy(true);
    try {
      const j = await fetch('/api/admin/users', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'releaseFundsHold', userId, note: holdNote.trim() }),
      }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '解除失败');
      message.success('已解除资金保护,该玩家可以提现与下注了');
      setHoldOpen(false); setHoldNote('');
      onFundsHoldReleased();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '解除失败');
    } finally {
      setHoldBusy(false);
    }
  }

  async function saveTelegram() {
    if (!userId) return;
    setTgSaving(true);
    try {
      const next = tgDraft.trim() || null;
      const j = await fetch('/api/admin/users', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'setTelegram', userId, telegram: next }),
      }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error || '保存失败');
      message.success(j.data.telegram ? `Telegram 已改为 ${j.data.telegram}` : 'Telegram 已清空');
      onTelegramSaved(j.data.telegram);
      setTgEditing(false);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setTgSaving(false);
    }
  }

  const valueAxis = data?.axes.find((a) => a.dimension === 'value');

  return (
    <Drawer title={`用户 360 · ${username}`} open={open} onClose={onClose} width={480} destroyOnHidden>
      {/* 两个页签(PRD 2026-10-03-member-funds-and-ledger §3.1):客户原话「用户详情显示不够完善也有点复杂」。
          「概览」放客户要的东西(资金汇总 + 基本信息 + 查看账变 + 出款条件),打开即见;
          资金汇总排**第一块**(PRD 2026-10-04-user-list-funds §3.4):排在基本信息下面时 1440×900 要往下滑才看得到;
          「画像与明细」放原来那一长串,**一项不删、顺序不变**。内容留在本文件:十几条守卫按本文件的段落顺序匹配。 */}
      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as 'overview' | 'profile')}
        items={[
          {
            key: 'overview', label: '概览',
            children: (<>
      <MemberFundsSummary userId={userId} open={open} />
      {/* 基本信息:数据来自列表行(零新查询),不等 360 聚合接口 —— 打开即见。 */}
      {user && (
        <Descriptions
          size="small" column={2} bordered style={{ marginBottom: 16 }}
          items={[
            {
              // 玩家编号排**第一格**(2026-08-29):这一格是客服/运营核身的主键 ——
              // 玩家在工单里报的就是它,而它永不变。等宽让 10 位数字一眼能逐位核对。
              // `null` 说清是「未分配」而不是留空:运营需要知道这个人为什么按编号搜不到。
              key: 'no',
              label: '玩家编号',
              // **占整行**(2026-08-29 实机改):两列布局下这一格只有约 110px,
              // 10 位数字会折成两行(实测显示成「932625358 / 4」),而它是要念给客服的。
              // 顺带把单格数量凑回偶数 —— 奇数个单格加上两个整行格,antd 会报
              // 「Sum of column `span` in a line not match」,表现是注册时间独占一行。
              span: 2,
              children: user.playerNo
                ? <Text copyable style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{user.playerNo}</Text>
                : <Text type="secondary">编号未分配(存量账号,跑 playerno:backfill 补)</Text>,
            },
            {
              // 资金保护态(T08)。**整行**:挂着时这一格要放下标签 + 「什么时候、谁挂的」+
              // 解除按钮,两列布局那约 110px 一格放不下(实机验收当场看到挤成三行)。
              //
              // ⚠️ **位置承重**:必须紧跟在同样 `span: 2` 的「玩家编号」之后。antd 把 `span`
              // **夹到当前行剩余的列数**上 —— 排在只占一列的「状态」后面时剩余只有 1 列,
              // 于是 `span: 2` 被静默夹成 1,和状态挤在同一行。不报错、不警告,只是看着挤,
              // typecheck 与单测都看不见,**只有实机截图才发现**。
              key: 'fundsHold', label: '资金保护', span: 2,
              children: user.fundsHoldReason ? (
                <Space size={8} wrap>
                  <StatusTag status={fundsHoldStatusKey(user.fundsHoldReason)} fallback={user.fundsHoldReason} />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {user.fundsHoldAt ? T.dateTime(user.fundsHoldAt) : '—'} · {user.fundsHoldBy ?? '—'}
                  </Text>
                  {canManage && (
                    <Button size="small" type="link" style={{ padding: 0, height: 'auto' }}
                      onClick={() => setHoldOpen(true)}>解除</Button>
                  )}
                </Space>
              ) : <Text type="secondary">—</Text>,
            },
            { key: 'status', label: '状态', children: <StatusTag status={userStatusKey(user.status)} /> },
            { key: 'vip', label: 'VIP', children: user.vip },
            {
              // 风险(2026-10-04 从列表收进来):档位 + 分数,点它打开风险画像 —— 列表上那一列原是风险画像的入口之一,
              // 这一格接替它。打开方式与「画像与明细」里「风险因子明细 →」相同(先收起本抽屉,抽屉里不再开抽屉)。
              key: 'risk', label: '风险',
              children: (
                <Tooltip title="点击查看风险画像">
                  <a onClick={onOpenRisk}>
                    <Tag color={RISK_BAND_COLOR[user.riskBand]} style={{ marginInlineEnd: 4 }}>{RISK_BAND_LABEL[user.riskBand]}</Tag>
                    <Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>{user.riskScore}</Text>
                  </a>
                </Tooltip>
              ),
            },
            {
              // 客户等级(2026-10-04 从列表收进来):显示**生效档**。「—」不是「待观察」:前者是还没进过批算。
              key: 'tier', label: '客户等级',
              children: user.customerTier
                ? (
                  <Tooltip title={`${TIER_LABEL[user.customerTier]} · ${TIER_SERVICE[user.customerTier]}`}>
                    <Tag color={TIER_COLOR[user.customerTier]}>{TIER_SHORT[user.customerTier]}</Tag>
                  </Tooltip>
                )
                : <Tooltip title="还没算过 —— 每日批算会覆盖到他"><Text type="secondary">—</Text></Tooltip>,
            },
            { key: '2fa', label: '2FA', children: user.twoFactorEnabled ? <Tag color="green">已开启</Tag> : <Tag>未开启</Tag> },
            { key: 'geo', label: '归属地', children: geoText(user.country, user.lastCountry) },
            {
              // **后台唯一能改的玩家主数据**(2026-08-29 用户拍板)。账号名/昵称/邮箱都不给改:
              // 前者是登录凭据,后者是找回密码的凭据 —— 后台能改邮箱等于后台能夺号。
              key: 'tg', label: 'Telegram',
              // **编辑走弹窗,不做格内内联**(2026-08-29 实机改):这是两列描述表里的一格,
              // 实测宽约 110px —— 内联的输入框只能露出五六个字符,运营看不见自己在改什么。
              // 与后台弹层选型表一致(简单编辑 ≤6 字段 → Modal)。
              children: (
                <Space size={4}>
                  <span>{user.telegram ?? '—'}</span>
                  {canManage && (
                    <Button
                      size="small" type="link" style={{ padding: 0, height: 'auto' }}
                      onClick={() => { setTgDraft(user.telegram ?? ''); setTgEditing(true); }}
                    >改</Button>
                  )}
                </Space>
              ),
            },
            {
              // **「能不能自助找回密码」是客服最先要判断的事**。
              // 显示的是结论,不是字段:「已填写但没验证」= 找不回,与没填同一个结局,
              // 所以要说成「未验证」而不是「已填写」。
              key: 'mail', label: '邮箱找回',
              children: (
                <Space size={4}>
                  {user.emailVerified
                    ? <Tag color="green">已验证</Tag>
                    : user.hasEmail ? <Tag color="orange">未验证</Tag> : <Tag>未绑定</Tag>}
                </Space>
              ),
            },
            { key: 'role', label: '角色', children: <Tag>{user.role}</Tag> },
            { key: 'reg', label: '注册时间', children: T.dateTime(user.createdAt) },
            {
              // 邮箱(PRD 2026-10-03 §3.1):默认打码,点「查看」才显示完整的,且接口先落一条审计。
              // **占整行**:邮箱长,单格约 110px 放不下;也让上面的单格数保持偶数(见「玩家编号」那条注释)。
              key: 'email', label: '邮箱', span: 2,
              children: !user.hasEmail ? <Text type="secondary">—</Text> : (
                <Space size={8} wrap>
                  <span style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{revealedEmail ?? user.emailMasked ?? '—'}</span>
                  {revealedEmail === null && (
                    <Button size="small" type="link" style={{ padding: 0, height: 'auto' }} loading={revealBusy}
                      onClick={revealEmail}>查看</Button>
                  )}
                </Space>
              ),
            },
            {
              // 上级 = 推广邀请他的那个人(直接推荐人)。2026-10-04 从列表收进来。**占整行**:上面单格保持偶数。
              key: 'referrer', label: '上级', span: 2,
              children: user.referrerName ? <span>{user.referrerName}</span> : <Text type="secondary">—</Text>,
            },
            {
              // 最后登录(2026-10-04 从列表的「最后登录 IP / 时间」「最后登录位置」两列合并收进来)。
              // **「无登录记录」不等于「从没登录过」** —— 注册本身就落一条基线行,所以几乎总是
              // 记录已过保留期被清理(租户可配,默认 180 天)。国家解析不出写「未知」,不猜。
              key: 'lastLogin', label: '最后登录', span: 2,
              children: user.lastLogin ? (
                <Space size={8} wrap>
                  <span style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}>{user.lastLogin.ip ?? '—'}</span>
                  <Text type="secondary" style={{ fontSize: 12 }}>{T.dateTime(user.lastLogin.at)}</Text>
                  {user.lastLogin.country
                    ? <span>{countryName(user.lastLogin.country)}</span>
                    : <Tooltip title="IP 解析不出国家(私网地址,或地理库没有这一段)"><Text type="secondary">未知</Text></Tooltip>}
                </Space>
              ) : <Text type="secondary">无登录记录</Text>,
            },
            {
              key: 'bal', label: '余额', span: 2,
              children: user.balances.length === 0 ? '—' : (
                <Space size={[4, 4]} wrap>
                  {user.balances.map((b) => (
                    <Tag key={b.currency} style={{ fontFamily: 'monospace' }}>{b.currency} {b.balance}</Tag>
                  ))}
                </Space>
              ),
            },
            {
              key: 'addr', label: '充值地址', span: 2,
              children: user.depositAddresses.length === 0 ? '—' : (
                <Space direction="vertical" size={2}>
                  {user.depositAddresses.map((a) => (
                    <Text key={a.family} style={{ fontFamily: 'monospace', fontSize: 12 }} copyable={{ text: a.address }}>
                      <Tag style={{ marginInlineEnd: 4 }}>{a.family}</Tag>{a.address.length > 20 ? `${a.address.slice(0, 10)}…${a.address.slice(-8)}` : a.address}
                    </Text>
                  ))}
                </Space>
              ),
            },
          ]}
        />
      )}
      {canViewLedger && userId && (
        // 「一下就能找到」(PO 2026-10-03):详情里一次点击直达这个会员的账变,账变页打开即已选好人。
        <div style={{ marginBottom: 16 }}>
          <Button href={`/admin/member-ledger?userId=${encodeURIComponent(userId)}`}>查看账变 →</Button>
        </div>
      )}
      {/* ── 出款条件(2026-09-11,积木台批 2)─────────────────────────────────
          **一条都没有是常态**,所以没有时整块不渲染(挂一块空的只会占位置)。
          有的时候它要能回答客服工单里最常见的那一句:「他为什么提不了现」。 */}
      {holds && holds.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <Text strong>出款条件</Text>
          <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>
            参加活动拿到奖励带来的。解除会立刻让这条不再挡他的提现。
          </Text>
          <Space direction="vertical" size={6} style={{ width: '100%', marginTop: 8 }}>
            {holds.map((h) => {
              const st = HOLD_STATUS_LABEL[h.status] ?? { text: h.status };
              return (
                <div key={h.id} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Tag color={st.color}>{st.text}</Tag>
                  <Text>{HOLD_KIND_LABEL[h.kind] ?? h.kind}</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>来自活动「{h.ruleName}」</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {h.kind === 'wagering' && h.requiredCents ? `要打够 ${fmtUsd(h.requiredCents)}` : null}
                    {h.kind === 'timeLock' && h.opensAt ? `${T.dateTime(h.opensAt)} 解锁` : null}
                    {h.kind === 'review' && h.expiresAt ? `${T.dateTime(h.expiresAt)} 到期` : null}
                  </Text>
                  {canManage && h.status === 'OPEN' && (
                    <Button size="small" type="link" style={{ padding: 0, height: 'auto' }}
                      onClick={() => { setReleasing(h); setReleaseReason(''); }}>解除</Button>
                  )}
                </div>
              );
            })}
          </Space>
        </div>
      )}

      {/* ── 费率加成额度(2026-09-12,积木台批 4b)───────────────────────────
          **一条都没有是常态**,所以没有时整块不渲染。
          有的时候它要能回答两句:「他的返水为什么比别人高」「还能多拿多少」。 */}
      {boosts && boosts.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <Text strong>费率加成额度</Text>
          <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>
            参加活动拿到的。额外多给的钱累计到额度就自动结束,不影响他平时的比例。
          </Text>
          <Space direction="vertical" size={6} style={{ width: '100%', marginTop: 8 }}>
            {boosts.map((b) => {
              const st = BOOST_STATUS_LABEL[b.status] ?? { text: b.status };
              return (
                <div key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Tag color={st.color}>{st.text}</Tag>
                  <Text>{BOOST_KIND_LABEL[b.kind] ?? b.kind}</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>来自活动「{b.ruleName}」</Text>
                  {/* 四个数由服务端那一句给,前端不重拼 */}
                  <Text type="secondary" style={{ fontSize: 12 }}>{b.line}</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>{T.dateTime(b.expiresAt)} 前有效</Text>
                  {canManage && b.status === 'OPEN' && (
                    <Button size="small" type="link" style={{ padding: 0, height: 'auto' }}
                      onClick={() => { setRevoking(b); setRevokeReason(''); }}>撤销</Button>
                  )}
                </div>
              );
            })}
          </Space>
        </div>
      )}

            </>),
          },
          {
            key: 'profile', label: '画像与明细',
            children: (<>
      {loading || !data ? (
        <Text type="secondary">加载中…</Text>
      ) : (
        <Space direction="vertical" size="large" style={{ width: '100%' }}>
          {data.meta.configInvalid && (
            <Alert type="error" showIcon message="画像配置解析失败,当前按平台默认口径展示(去「画像维度配置」页修复)" />
          )}

          {/* 雷达 + 轴清单 */}
          <div>
            <RadarSVG axes={data.axes} />
            <Space direction="vertical" size={4} style={{ width: '100%', marginTop: 8 }}>
              {data.axes.map((a) => {
                const d = dictOf(a.dimension);
                return (
                  <div key={a.dimension} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Tag style={{ width: 84, textAlign: 'center' }}>{d.label}</Tag>
                    {a.state === 'ok' ? (
                      <Text style={{ fontFamily: 'monospace' }}>{a.score}</Text>
                    ) : (
                      <Text type="secondary">{STATE_LABEL[a.state]}</Text>
                    )}
                    {a.dimension === 'value' && a.band && (
                      <Tag color={a.band === 'S' ? 'gold' : a.band === 'A' ? 'geekblue' : undefined}>{VALUE_BAND_DICT[a.band].label} 档</Tag>
                    )}
                    <Tooltip title={`${d.question}。${d.scoreMeaning}`}>
                      <InfoCircleOutlined style={{ color: '#bbb' }} />
                    </Tooltip>
                    {a.dimension === 'safety' && (
                      <a onClick={onOpenRisk} style={{ fontSize: 12 }}>风险因子明细 →</a>
                    )}
                  </div>
                );
              })}
              {data.meta.valueBandAt && (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  列表的「价值档」筛选按 {T.dateTime(data.meta.valueBandAt)} 批算的档位;本抽屉为实时计算,两处可能不同。
                </Text>
              )}
            </Space>
          </div>

          {/* 流失风险。**必须说清楚它是什么**:一个没标注来源的分数,运营会当成"模型说的"。 */}
          <div>
            <Title level={5} style={{ marginBottom: 8 }}>流失风险</Title>
            {data.churn.score == null ? (
              <Text type="secondary" style={{ fontSize: 12 }}>{data.churn.reason}</Text>
            ) : (
              <Space direction="vertical" size={4} style={{ width: '100%' }}>
                <Space>
                  <Tag color={{ high: 'red', medium: 'orange', low: 'green' }[data.churn.band!]}>
                    {{ high: '高危', medium: '关注', low: '稳定' }[data.churn.band!]}
                  </Tag>
                  <Text strong>{data.churn.score} 分</Text>
                </Space>
                {data.churn.factors.map((f) => (
                  <div key={f.label} style={{ display: 'flex', gap: 8, fontSize: 12 }}>
                    <Text type="secondary" style={{ minWidth: 32 }}>+{f.points}</Text>
                    <Text type="secondary">{f.label}</Text>
                  </div>
                ))}
              </Space>
            )}
            {!data.churn.trained && (
              <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 6 }}>
                口径 v{data.churn.modelVersion} · <b>基线规则,尚未用真实历史训练</b> ——
                可以用它排序找人,别当成预测概率。
              </Text>
            )}
          </div>

          {/* AI 摘要(2026-08-02,第一个 AI 功能)。
              **位置是定过的**:紧跟在流失风险之下 —— 让人先看到规则算出来的事实,
              再看 AI 说的话。两块的分工也定过:流失块讲流失,摘要只串轴与轴的关系,
              不重新解释流失分。两处讲同一件事而对不上,比只有一处更糟。 */}
          <div>
            <Title level={5} style={{ marginBottom: 8 }}>
              AI 摘要{' '}
              <Text type="secondary" style={{ fontSize: 12, fontWeight: 'normal' }}>
                由大模型生成,可能有误
              </Text>
            </Title>

            {sum ? (
              <Space direction="vertical" size={4} style={{ width: '100%' }}>
                {sum.points.map((pt) => (
                  <div key={pt.label} style={{ display: 'flex', gap: 8, fontSize: 12 }}>
                    <Text strong style={{ minWidth: 56, flexShrink: 0 }}>{pt.label}</Text>
                    <Text>{pt.text}</Text>
                  </div>
                ))}
                <Space size={8} style={{ marginTop: 4 }}>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    生成于 {T.dateTime(sum.generatedAt)}
                  </Text>
                  {canManage && (
                    <Button size="small" type="link" loading={sumBusy} onClick={() => void genSummary()}>
                      重新生成
                    </Button>
                  )}
                </Space>
              </Space>
            ) : sumFail ? (
              // **失败原因原样显示**,不合并成"生成失败" ——「没配供应商」和「余额不足」
              // 是两件事,合并了运营就无从下手。
              <Alert
                type="warning" showIcon style={{ fontSize: 12 }}
                message={sumFail}
                action={canManage ? <Button size="small" loading={sumBusy} onClick={() => void genSummary()}>重试</Button> : null}
              />
            ) : (
              <Space direction="vertical" size={4} style={{ width: '100%' }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  把上面的五轴分数翻成一段人话。<Text strong>点了才会生成</Text>,每次生成会调用一次大模型。
                </Text>
                <Button size="small" loading={sumBusy} disabled={!canManage} onClick={() => void genSummary()}>
                  生成摘要
                </Button>
                {!canManage && (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    你的账号只能查看已有摘要,生成需要用户管理权限。
                  </Text>
                )}
              </Space>
            )}
          </div>

          {/* 行为时间线(2026-08-02 埋点查询面)。
              位置在档位历史之上:先看"他最近做了什么",再看"他的档位怎么变的" ——
              前者是事实,后者是我们对事实的加工。
              **平台侧不显示**(口径⑤):玩家逐条行为是租户数据 + 玩家隐私;
              但显示一句说明而不是整段消失 —— 消失会让人以为功能没做。 */}
          <UserTimeline userId={userId} />

          {/* 近期登录(2026-08-06):客服被问「这是我吗」时的证据面。
              紧跟行为时间线 —— 两者都是"他做了什么",登录是其中最该先看的那一件。 */}
          <LoginEvents userId={userId} />

          {/* 三方注单明细(2026-08-03):客服争议处理的证据面。 */}
          <ProviderOrders userId={userId} />

          {/* 奖励:返水 / VIP 礼金 / 签到(2026-09-05,审计 #7)。
              位置接在三方注单之后 —— 这三块和它是同一类东西:**客服照着念的证据面**,
              不是我们对玩家的判断。数与玩家页同源,见组件头部。 */}
          <PlayerRewards userId={userId} />

          {/* 档位历史(地基批 4:每日快照的可见面)。
              **空态要说明白为什么空** —— 快照从批 4 落地日起攒,之前没有行;
              不说的话运营会以为「这个人一直没变过档」,那是另一个意思。 */}
          <div>
            <Title level={5} style={{ marginBottom: 8 }}>档位历史</Title>
            {data.bandHistory.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                暂无历史 —— 每日画像快照从近期才开始记录,这位玩家还没有产生过变点。
              </Text>
            ) : (
              <Space direction="vertical" size={2} style={{ width: '100%' }}>
                {data.bandHistory.map((h) => (
                  <div key={h.day} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
                    <Text type="secondary" style={{ minWidth: 82 }}>{h.day}</Text>
                    <Tag>{h.band ?? '未评级'}</Tag>
                    {h.score != null && <Text type="secondary">{h.score} 分</Text>}
                  </div>
                ))}
              </Space>
            )}
          </div>

          {/* 生命周期状态卡 */}
          <div>
            <Title level={5} style={{ marginBottom: 8 }}>生命周期</Title>
            <Space>
              <Tag color={{ new: 'green', inactive: undefined, churned: 'red', declining: 'orange', mature: 'geekblue', growing: 'cyan' }[data.lifecycle.key]}>
                {LIFECYCLE_DICT[data.lifecycle.key].label}
              </Tag>
              <Text type="secondary">{LIFECYCLE_DICT[data.lifecycle.key].desc}</Text>
            </Space>
          </div>

          {/* 标签卡:主玩 / 推广达人 / 运营标签 */}
          <div>
            <Title level={5} style={{ marginBottom: 8 }}>标签</Title>
            <Space direction="vertical" size={6} style={{ width: '100%' }}>
              <div>
                <Text type="secondary" style={{ marginRight: 8 }}>近 90 天主玩</Text>
                {data.cards.preference.length === 0
                  ? <Text type="secondary">—</Text>
                  : data.cards.preference.map((p) => (
                      <Tag key={p.label}>{p.label} <Text type="secondary" style={{ fontSize: 12 }}>{usd(p.turnoverCents)}</Text></Tag>
                    ))}
              </div>
              <div>
                <Text type="secondary" style={{ marginRight: 8 }}>推广</Text>
                {data.cards.referral.isPro
                  ? <Tag color="purple">推广达人 · 下线 {data.cards.referral.count} 人</Tag>
                  : <Text type="secondary">下线 {data.cards.referral.count} 人</Text>}
              </div>
              <div>
                <Text type="secondary" style={{ marginRight: 8 }}>运营标签</Text>
                {canManage ? (
                  <Space.Compact style={{ width: '100%', marginTop: 4 }}>
                    <Select
                      mode="tags" style={{ flex: 1 }} placeholder="输入或选择标签(营销条件按标签精确匹配)"
                      value={tagDraft} onChange={setTagDraft} maxCount={20}
                      options={tagOptions.map((t) => ({ value: t, label: t }))}
                      tokenSeparators={[',', ' ']}
                    />
                    <Button loading={tagSaving} onClick={saveTags}>保存</Button>
                  </Space.Compact>
                ) : data.cards.tags.length === 0
                  ? <Text type="secondary">无</Text>
                  : data.cards.tags.map((t) => <Tag key={t}>{t}</Tag>)}
              </div>
            </Space>
          </div>

          {/* 因子明细:答"为什么是这个分" */}
          <Collapse
            size="small"
            items={data.axes.filter((a) => a.factors.length > 0).map((a) => ({
              key: a.dimension,
              label: `${dictOf(a.dimension).label} · 因子明细`,
              children: (
                <Space direction="vertical" size={4} style={{ width: '100%' }}>
                  {a.factors.map((f) => (
                    <div key={f.metric} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <Text type={f.noData ? 'secondary' : undefined}>{f.label}</Text>
                      <Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
                        {f.noData ? factorUnavailableText(a.state, f) : `${f.raw} · 达成 ${(f.achievedBps / 100).toFixed(0)}% · 贡献 ${f.points} 分(权重 ${f.weight})`}
                      </Text>
                    </div>
                  ))}
                </Space>
              ),
            }))}
          />
        </Space>
      )}

            </>),
          },
        ]}
      />

      {/* 撤销确认:**原因必填**。与解除出款条件同一条判据 —— 影响发钱的动作要能追责。 */}
      <Modal
        title={revoking ? `撤销加成 · ${BOOST_KIND_LABEL[revoking.kind] ?? revoking.kind}` : ''}
        open={!!revoking} onCancel={() => setRevoking(null)}
        onOk={doRevoke} confirmLoading={revokeBusy}
        okText="确认撤销" cancelText="取消"
        okButtonProps={{ danger: true, disabled: !revokeReason.trim() }}
        destroyOnHidden
      >
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <Text>
            {/* ⚠️ 这里不许写 markdown 星号 —— antd 的 `<Text>` 不解析,会原样显示成字面星号
                (守卫扫着;本仓库为这类字面星号修过一整页服务状况)。要加粗用 `<b>`。 */}
            撤销之后,这个玩家今后按<b>原本</b>的比例算。
            {' '}<b>已经多给出去的那部分不会追回</b> —— 那些钱已经进了他的可领取余额。
            这个动作会记进审计日志。
          </Text>
          <Input.TextArea
            rows={3} value={revokeReason} maxLength={300}
            placeholder="为什么撤销?(必填 —— 事后追责时要能查到)"
            onChange={(e) => setRevokeReason(e.target.value)}
          />
        </Space>
      </Modal>

      {/* 解除确认:**原因必填** —— 这是把钱放出去的动作,事后追责唯一能问的就是它。 */}
      <Modal
        title={releasing ? `解除出款条件 · ${HOLD_KIND_LABEL[releasing.kind] ?? releasing.kind}` : ''}
        open={!!releasing} onCancel={() => setReleasing(null)}
        onOk={doRelease} confirmLoading={releaseBusy}
        okText="确认解除" cancelText="取消"
        okButtonProps={{ danger: true, disabled: !releaseReason.trim() }}
        destroyOnHidden
      >
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <Text>
            解除之后,这条来自活动「{releasing?.ruleName}」的条件将不再挡这个玩家的提现。
            这个动作会记进审计日志。
          </Text>
          <Input.TextArea
            rows={3} value={releaseReason} maxLength={300}
            placeholder="为什么解除?(必填 —— 事后追责时要能查到)"
            onChange={(e) => setReleaseReason(e.target.value)}
          />
        </Space>
      </Modal>

      {/* Telegram 代改。**后台唯一能改的玩家主数据** —— 见接口那侧的说明。 */}
      <Modal
        title={`修改 Telegram · ${username}`}
        open={tgEditing}
        onCancel={() => setTgEditing(false)}
        onOk={saveTelegram}
        confirmLoading={tgSaving}
        okText="保存" cancelText="取消"
        // antd 5.29 起 `destroyOnClose` 改名 `destroyOnHidden`,旧名在 dev 下是一条 console 报错。
        destroyOnHidden
      >
        <Input
          autoFocus placeholder="@yourname" value={tgDraft} maxLength={TELEGRAM_MAX}
          onChange={(e) => setTgDraft(e.target.value)} onPressEnter={saveTelegram}
        />
        <Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
          留空表示清除。改动会记入审计日志(含改前值)。
        </Text>
      </Modal>
      {/* 解除资金保护。**动钱/不可逆 → Modal 二次确认 + 原因必填**(后台弹层选型表)。
          按钮禁用只是省一次往返 —— 真正的校验在服务端(`releaseFundsHold` 判 trim 后非空),
          只在前端拦等于没拦,而事后追责唯一能问的就是这段话。 */}
      <Modal
        title={`解除资金保护 · ${username}`}
        open={holdOpen}
        onCancel={() => setHoldOpen(false)}
        onOk={releaseFundsHold}
        confirmLoading={holdBusy}
        okText="已核实,解除保护" cancelText="取消"
        okButtonProps={{ danger: true, disabled: !holdNote.trim() }}
        destroyOnHidden
      >
        <Alert
          type="warning" showIcon style={{ marginBottom: 12 }}
          message={user?.fundsHoldReason === 'unanchored_credit'
            ? '这个玩家收到过游戏方凭空发的钱,金额超过了阈值。解除之后他就能把这笔钱提走。'
            : '这个玩家的余额曾跌破欠款阈值。解除之后他就能在没有还清的情况下提现与下注。'}
          description="请先确认对方为什么发这笔钱 / 这笔欠款要怎么处理,再解除。这个动作会记入审计。"
        />
        <Input.TextArea
          rows={3} maxLength={200} showCount
          placeholder="解除原因:你核实了什么?(会记入审计)"
          value={holdNote} onChange={(e) => setHoldNote(e.target.value)}
        />
      </Modal>
    </Drawer>
  );
}
