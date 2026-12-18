'use client';
import Link from 'next/link';
import { Card, Typography } from 'antd';
import { AdminEmpty, AdminPageHeader, fmtUsd, fmtUsdWhole } from '@/components/admin';
import { TrendChart } from '@/components/charts/TrendChart';
// 从**口径纯层**取类型,不从取数层 —— 取数层顶上有 `server-only`,
// 而 `test/clientBundleSafety.test.ts` 按引用闭包判定,不认 `import type` 的擦除。
import type { TenantDashboard } from '@/lib/dashboardSpec';

const { Text } = Typography;

/**
 * 租户后台「概览」。**严格照 `docs/prototypes/2026-08-11-tenant-dashboard.html` v5 落地**,
 * 骨架类名与原型一一对应(映射表在 `globals.css` 那个块的头部)。
 *
 * 顺序就是运营早上打开这一页的动作顺序:
 *   ① 今天的生意怎么样 → ② 有什么等我处理 → ③ 系统有没有事 → ④⑤ 最近的势头。
 * 一切「要下钻」的都走链接去它自己的页面 —— 概览不做第二个报表页。
 */
export function TenantDashboardView({ d }: { d: TenantDashboard }) {
  return (
    <div>
      <AdminPageHeader
        title={<>概览<span className="db-online"><span className="pd" />在线 {d.onlineCount} 人</span></>}
        desc="今天的生意、等你处理的事、系统健康 —— 想细看趋势去「报表分析」。"
        extra={
          <Text type="secondary" style={{ fontSize: 12, lineHeight: 1.7, textAlign: 'right', display: 'block' }}>
            今日口径:租户时区 {d.tzText}<br />环比 = vs 昨天同时段(截至 {d.asOf})
          </Text>
        }
      />

      {/* ① 今日六格 */}
      <div className="db-strip">
        <div className="db-stat hero">
          <div className="lb">今日盈亏(GGR)</div>
          <div className="v db-num">{fmtUsd(d.ggr.cents)}</div>
          <span className={`db-delta ${d.ggr.delta.tone}`}>{d.ggr.delta.text} vs 昨天同时段</span>
          <div className="cost">
            <span>已发营销 <b className="db-num">{fmtUsdWhole(d.ggr.marketingCents)}</b></span>
            <span>毛利 <b className="db-num">{fmtUsdWhole(d.ggr.marginCents)}</b></span>
          </div>
        </div>
        <div className="db-stat">
          <div className="lb">今日充值</div>
          <div className="v db-num">{fmtUsdWhole(d.deposit.cents)}<small>· {d.deposit.count} 笔</small></div>
          <span className={`db-delta ${d.deposit.delta.tone}`}>{d.deposit.delta.text}</span>
        </div>
        <div className="db-stat">
          <div className="lb">今日提现</div>
          <div className="v db-num">{fmtUsdWhole(d.withdrawal.cents)}<small>· {d.withdrawal.count} 笔</small></div>
          {/* 恒中性:玩家取得出钱是信任,标红会让运营去「管住」它 */}
          <span className={`db-delta ${d.withdrawal.delta.tone}`}>{d.withdrawal.delta.text}</span>
        </div>
        <div className="db-stat">
          <div className="lb">今日净存款</div>
          <div className="v db-num">{fmtUsdWhole(d.netDeposit.cents)}</div>
          <span className={`db-delta ${d.netDeposit.delta.tone}`}>{d.netDeposit.delta.text}</span>
        </div>
        <div className="db-stat">
          <div className="lb">今日活跃玩家</div>
          <div className="v db-num">{d.active.players}<small>· {d.active.bets} 笔</small></div>
          <span className={`db-delta ${d.active.delta.tone}`}>{d.active.delta.text}</span>
        </div>
        <div className="db-stat money">
          <div className="lb">资金敞口 · 要付出去的钱</div>
          <div className="mr"><span className="k">待付提现</span><b className="db-num att">{fmtUsdWhole(d.exposure.pendingPayoutCents)}</b></div>
          <div className="mr"><span className="k">彩票在售</span><b className="db-num">{fmtUsdWhole(d.exposure.lotteryOpenCents)}</b></div>
        </div>
      </div>

      {/* ② 三栏等高:待办 | 动态 | 输赢榜 */}
      <div className="db-row2">
        <Card title="待你处理" extra={<Text type="secondary" style={{ fontSize: 11.5 }}>点击直达</Text>} styles={{ body: { padding: 0 } }}>
          <div className="db-todo">
            {d.todos.length === 0
              ? <AdminEmpty text="没有需要你处理的事 —— 提现、活动额度、开奖、风控、审批都是干净的" />
              : d.todos.map((t) => (
                <Link key={t.key} href={t.href}>
                  <span className={`n ${t.tone} db-num`}>{t.count}</span>
                  <span className="t"><b>{t.label}</b><span>{t.hint}</span></span>
                  <span className="go">›</span>
                </Link>
              ))}
          </div>
        </Card>

        <Card title="今日动态" extra={<Text type="secondary" style={{ fontSize: 11.5 }}>大奖 · 充值 · 首充 · 注册</Text>} styles={{ body: { padding: 0 } }}>
          <div className="db-feed">
            {d.feed.length === 0
              ? <AdminEmpty text="今天还没有玩家动作 —— 有人中大奖、充值或注册时会出现在这里" />
              : d.feed.map((f, i) => (
                <div className="it" key={`${f.kind}-${i}`}>
                  <span className={`db-tag ${f.kind}`}>{TAG_TEXT[f.kind]}</span>
                  <span className="tx">
                    {f.who ? <span className="who">{f.who}</span> : null} {f.text}
                    {f.cents ? <> <b className="db-num">{fmtUsd(f.cents)}</b></> : null}
                  </span>
                  <span className="tm">{f.at}</span>
                </div>
              ))}
          </div>
        </Card>

        <Card title="今日输赢榜" extra={<Text type="secondary" style={{ fontSize: 11.5 }}>点击看画像</Text>} styles={{ body: { padding: 0 } }}>
          <div className="db-top">
            {d.top.length === 0
              ? <AdminEmpty text="今天还没有已结算的输赢 —— 有人下注结算后这里按净额排前五" />
              : <>
                {d.top.map((r) => (
                  <Link key={r.userId} href={`/admin/users?userId=${r.userId}`}>
                    <span className="av">{r.who.slice(0, 1).toUpperCase()}</span>
                    <span className="u"><b>{r.who}</b><span>{r.note}</span></span>
                    <span className={`amt ${r.playerWon ? 'pw' : 'pl'} db-num`}>
                      {r.playerWon ? '+' : '−'}{fmtUsd(r.netCents.replace('-', ''))}
                    </span>
                  </Link>
                ))}
                <div className="note">红 = 玩家净赢(我们付) · 绿 = 玩家净输(我们赚)</div>
              </>}
          </div>
        </Card>
      </div>

      {/* ③ 系统健康横条 */}
      <div className="db-row3">
        <Card styles={{ body: { padding: 0 } }}>
          <div className="db-strip-bar">
            <span className="sl">系统健康</span>
            {d.health.map((h) => (
              <span className="db-hi" key={h.name}><span className={`db-dot ${h.tone}`} /><b>{h.name}</b> {h.text}</span>
            ))}
            <Link className="lk" href="/admin/services">服务状况 →</Link>
          </div>
        </Card>
      </div>

      {/* ④ 近 14 天盈亏 */}
      <Card
        className="db-chart"
        style={{ marginBottom: 12 }}
        title="近 14 天盈亏(GGR)"
        extra={<Text type="secondary" style={{ fontSize: 11.5 }}>按租户时区 {d.tzText} 归日 · 悬停看每日数字</Text>}
        styles={{ body: { padding: 0 } }}
      >
        <TrendChart days={d.ggrChart.days} series={d.ggrChart.series} height={170} />
      </Card>

      {/* ⑤ 近 14 天充值 vs 提现 */}
      <Card className="db-chart" title="近 14 天充值 vs 提现" styles={{ body: { padding: 0 } }}>
        <div className="db-legend">
          {d.fundChart.series.map((s) => (
            <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>
          ))}
        </div>
        <TrendChart days={d.fundChart.days} series={d.fundChart.series} height={150} />
      </Card>
    </div>
  );
}

const TAG_TEXT: Record<string, string> = { win: '大奖', dep: '充值', first: '首充', reg: '注册' };
