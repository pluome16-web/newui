'use client';

import { useState } from 'react';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
import { NfggGiftOutlined, NfggTaskOutlined } from '@/components/ui/icons';
import { formatUsdCents } from '@/lib/money';
import { PcPromoDemo } from './PcPromoDemo';

type DemoKey = 'tasks' | 'records' | 'savings' | 'credit';
type PeriodKey = 'daily' | 'weekly' | 'monthly';
type TaskState = 'claim' | 'claimed' | 'go';

const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: 'daily', label: '每日' }, { key: 'weekly', label: '每周' }, { key: 'monthly', label: '每月' },
];

const TASKS: Record<PeriodKey, {
  label: string; done: number; total: number; reset: string;
  chests: { at: number; cents: string; claimed: boolean }[];
  tasks: { name: string; note: string; progress: number; required: number; cents: string; state: TaskState }[];
}> = {
  daily: {
    label: '每日任务', done: 3, total: 6, reset: '08:24:11',
    chests: [{ at: 2, cents: '50', claimed: true }, { at: 4, cents: '120', claimed: false }, { at: 6, cents: '300', claimed: false }],
    tasks: [
      { name: '完成 1 次充值', note: '任意金额', progress: 1, required: 1, cents: '30', state: 'claim' },
      { name: '游戏投注满 $50', note: '不限厅', progress: 50, required: 50, cents: '25', state: 'claimed' },
      { name: '每日签到', note: '连签有加成', progress: 1, required: 1, cents: '20', state: 'claimed' },
      { name: '体验 3 款新游戏', note: '首页「最新」里挑', progress: 1, required: 3, cents: '40', state: 'go' },
      { name: '真人厅投注满 $100', note: '任意真人桌', progress: 0, required: 100, cents: '60', state: 'go' },
      { name: '分享一次邀请链接', note: '好友点开即计', progress: 0, required: 1, cents: '15', state: 'go' },
    ],
  },
  weekly: {
    label: '每周任务', done: 1, total: 4, reset: '3天 05:09',
    chests: [{ at: 2, cents: '200', claimed: false }, { at: 4, cents: '800', claimed: false }],
    tasks: [
      { name: '本周累计充值满 $300', note: '累计，不要求单笔', progress: 300, required: 300, cents: '150', state: 'claim' },
      { name: '连续签到 5 天', note: '断签重算', progress: 3, required: 5, cents: '120', state: 'go' },
      { name: '本周投注满 $2,000', note: '全厅合计', progress: 840, required: 2000, cents: '200', state: 'go' },
      { name: '成功邀请 1 位好友', note: '好友需完成首充', progress: 0, required: 1, cents: '500', state: 'go' },
    ],
  },
  monthly: {
    label: '每月任务', done: 0, total: 3, reset: '9天 02:00',
    chests: [{ at: 1, cents: '500', claimed: false }, { at: 3, cents: '3000', claimed: false }],
    tasks: [
      { name: '本月充值满 $2,000', note: '累计', progress: 640, required: 2000, cents: '800', state: 'go' },
      { name: '本月投注满 $20,000', note: '全厅合计', progress: 5200, required: 20000, cents: '1500', state: 'go' },
      { name: '当月 VIP 等级提升 1 级', note: '到 VIP 3 即达成', progress: 0, required: 1, cents: '2000', state: 'go' },
    ],
  },
};

const RECORDS = [
  { source: '返水', title: '返水领取 · 电子 / 真人', cents: '2500', date: '2026-09-21 09:12', status: '已到账' },
  { source: '任务', title: '每日任务 · 完成 1 次充值', cents: '30', date: '2026-09-21 08:40', status: '已到账' },
  { source: '签到', title: '签到 · 第 4 天', cents: '180', date: '2026-09-21 08:39', status: '已到账' },
  { source: '活动', title: '周亏损救援金 · 第 38 周', cents: '2380', date: '2026-09-21 00:05', status: '处理中' },
  { source: 'VIP', title: 'VIP 2 周礼金', cents: '600', date: '2026-09-15 00:02', status: '已到账' },
  { source: '小游戏', title: '幸运转盘 · 第 3 次', cents: '88', date: '2026-09-14 21:33', status: '已到账' },
  { source: '任务', title: '每周任务 · 连续签到 5 天', cents: '120', date: '2026-09-14 00:00', status: '已过期' },
  { source: '返水', title: '返水领取 · 全厅', cents: '1860', date: '2026-09-13 10:20', status: '已到账' },
  { source: 'VIP', title: 'VIP 2 升级礼金', cents: '1888', date: '2026-09-08 16:44', status: '已到账' },
  { source: '活动', title: '新玩家首存礼', cents: '50000', date: '2026-09-01 12:08', status: '已到账' },
];

const SOURCES = ['全部', '活动', '返水', 'VIP', '任务', '签到', '小游戏'];

function usd(cents: string): string {
  return formatUsdCents(BigInt(cents));
}

function action(feature: string) {
  const description = feature === '任务奖励'
    ? '任务奖励正在接入，现有活动不受影响。'
    : `${feature}正在接入；当前页面仅供原型预览，按钮不会执行资金操作。`;
  openComingSoon({
    feature,
    description,
    alternativeLabel: '先看已上线活动',
    alternativeHref: '/promotions',
  });
}

export function PromoDemoPage({ demo }: { demo: DemoKey }) {
  return (
    <><div className="mx-auto grid w-full max-w-3xl gap-3 pb-[var(--nfgg-mobile-nav-clearance)] lg:hidden">
      <div className="rounded-2xl border px-3 py-2 text-center text-xs" style={{ borderColor: 'var(--au-brd)', background: 'var(--au-chip)', color: 'var(--au-sub)' }}>
        原型演示数据 · 不代表真实账户或可领取金额
      </div>
      {demo === 'tasks' && <TaskDemo />}
      {demo === 'records' && <RecordDemo />}
      {demo === 'savings' && <SavingsDemo />}
      {demo === 'credit' && <CreditDemo />}
    </div><div className="hidden lg:block"><PcPromoDemo demo={demo} /></div></>
  );
}

function TaskDemo() {
  const [period, setPeriod] = useState<PeriodKey>('daily');
  const data = TASKS[period];
  const pct = Math.round((data.done / data.total) * 100);
  return <>
    <div className="au-chiprow w-full" role="tablist" aria-label="任务周期">
      {PERIODS.map((item) => <button key={item.key} type="button" role="tab" aria-selected={period === item.key} data-active={period === item.key} className="au-seg flex-1" onClick={() => setPeriod(item.key)}>{item.label}</button>)}
    </div>
    <section className="rounded-2xl border p-4" style={{ borderColor: 'var(--au-brd)', background: 'var(--au-glass-solid)' }}>
      <div className="flex items-center gap-2 text-sm font-bold" style={{ color: 'var(--au-ink)' }}><span>本期进度</span><b style={{ color: 'var(--au-tag)' }}>{data.done}</b><span style={{ color: 'var(--au-sub)' }}>/ {data.total}</span><span className="ml-auto text-[11px] font-normal" style={{ color: 'var(--au-sub)' }}>完成任务可解锁宝箱</span></div>
      <Progress value={pct} />
      <div className="mt-3 grid grid-cols-3 gap-2">
        {data.chests.map((chest) => {
          const unlocked = data.done >= chest.at;
          return <div key={chest.at} className="rounded-xl border p-2 text-center" style={{ borderColor: 'var(--au-brd)', background: 'var(--au-chip)', opacity: unlocked ? 1 : 0.65 }}>
            <span className="mx-auto mb-1 grid h-8 w-8 place-items-center rounded-xl" style={{ background: 'var(--au-chip)', color: 'var(--au-tag)' }}><NfggGiftOutlined /></span><b className="block text-[11px]" style={{ color: 'var(--au-ink)' }}>完成 {chest.at} 条</b><span className="block font-mono text-xs tabular-nums" style={{ color: 'var(--au-tag)' }}>{usd(chest.cents)}</span>
            {chest.claimed ? <small style={{ color: 'var(--au-sub)' }}>已领取</small> : <button type="button" disabled={!unlocked} className="mt-1 min-h-11 px-2 text-xs font-bold disabled:opacity-50" style={{ color: 'var(--au-tag)' }} onClick={() => action('任务奖励')}>{unlocked ? '领取' : '未解锁'}</button>}
          </div>;
        })}
      </div>
      <p className="mt-3 text-right text-xs" style={{ color: 'var(--au-sub)' }}>本期剩余　{data.reset}</p>
    </section>
    <h2 className="px-1 text-base font-extrabold" style={{ color: 'var(--au-ink)' }}>{data.label}<span className="ml-2 text-xs font-normal" style={{ color: 'var(--au-sub)' }}>完成一条领一条</span></h2>
    <div className="grid gap-2">
      {data.tasks.map((task) => <section key={task.name} className="rounded-2xl border p-3" style={{ borderColor: 'var(--au-brd)', background: 'var(--au-glass-solid)' }}>
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl" style={{ background: 'var(--au-chip)', color: 'var(--au-tag)' }}><NfggTaskOutlined /></span>
          <div className="min-w-0 flex-1"><b className="block truncate text-sm" style={{ color: 'var(--au-ink)' }}>{task.name}</b><small style={{ color: 'var(--au-sub)' }}>{task.note}</small><Progress value={Math.min(100, Math.round((task.progress / task.required) * 100))} /><small style={{ color: 'var(--au-sub)' }}>{task.progress} / {task.required}</small></div>
          <div className="text-right"><b className="block font-mono text-sm tabular-nums" style={{ color: 'var(--au-tag)' }}>{usd(task.cents)}</b><button type="button" className="au-ghost mt-1 min-h-11 px-2.5 text-xs font-bold" style={{ color: 'var(--au-ink)', background: task.state === 'claim' ? 'var(--au-tag)' : 'var(--au-chip)' }} onClick={() => task.state !== 'claimed' && action('任务奖励')}>{task.state === 'claim' ? '领取' : task.state === 'claimed' ? '已领取' : '去完成'}</button></div>
        </div>
      </section>)}
    </div>
    <section className="grid gap-2 rounded-2xl border p-3 text-xs leading-relaxed" style={{ borderColor: 'var(--au-brd)', background: 'var(--au-glass-solid)', color: 'var(--au-sub)' }}>
      <p>① 任务按自然周期刷新：每日、每周一、每月初，按站点时区结算。</p><p>② 周期内没领取的奖励会在刷新后失效。</p><p>③ 宝箱奖励独立于单条任务奖励。</p>
    </section>
  </>;
}

function RecordDemo() {
  const [source, setSource] = useState('全部');
  const rows = RECORDS.filter((row) => source === '全部' || row.source === source);
  const total = rows.filter((row) => row.status === '已到账').reduce((sum, row) => sum + BigInt(row.cents), 0n);
  const pending = rows.filter((row) => row.status === '处理中').length;
  return <>
    <section className="rounded-2xl border p-4" style={{ borderColor: 'var(--au-brd)', background: 'var(--au-glass-solid)' }}>
      <small style={{ color: 'var(--au-sub)' }}>{source === '全部' ? '累计到账' : `${source} · 累计到账`}</small><b className="mt-1 block font-mono text-3xl tabular-nums" style={{ color: 'var(--au-ink)' }}>{usd(total.toString())}</b>
      <div className="mt-3 flex gap-8 text-xs"><span style={{ color: 'var(--au-sub)' }}>记录条数 <b style={{ color: 'var(--au-ink)' }}>{rows.length}</b></span><span style={{ color: 'var(--au-sub)' }}>处理中 <b style={{ color: 'var(--au-ink)' }}>{pending}</b></span></div>
    </section>
    <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="领取记录来源">{SOURCES.map((item) => <button key={item} type="button" role="tab" aria-selected={source === item} data-active={source === item} className="au-seg shrink-0" onClick={() => setSource(item)}>{item}</button>)}</div>
    <div className="grid gap-2">{rows.map((row, index) => <section key={`${row.date}-${index}`} className="flex items-center gap-3 rounded-2xl border p-3" style={{ borderColor: 'var(--au-brd)', background: 'var(--au-glass-solid)' }}>
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-sm font-bold" style={{ background: 'var(--au-chip)', color: 'var(--au-tag)' }}>{row.source.slice(0, 1)}</span>
      <div className="min-w-0 flex-1"><b className="block truncate text-sm" style={{ color: 'var(--au-ink)' }}>{row.title}</b><small style={{ color: 'var(--au-sub)' }}>{row.date}</small></div>
      <div className="text-right"><b className="block font-mono text-sm tabular-nums" style={{ color: row.status === '已到账' ? 'var(--au-up)' : 'var(--au-sub)' }}>{row.status === '已到账' ? '+' : ''}{usd(row.cents)}</b><small style={{ color: 'var(--au-sub)' }}>{row.status}</small></div>
    </section>)}</div>
    {rows.length === 0 && <p className="py-10 text-center text-sm" style={{ color: 'var(--au-sub)' }}>暂无{source}领取记录</p>}
    <p className="py-2 text-center text-xs" style={{ color: 'var(--au-sub)' }}>已显示全部演示记录</p>
  </>;
}

function SavingsDemo() {
  return <>
    <section className="rounded-3xl border p-5" style={{ borderColor: 'var(--au-brd)', background: 'linear-gradient(135deg, var(--au-glass-solid), var(--au-chip))' }}>
      <small style={{ color: 'var(--au-sub)' }}>余额宝本金</small><b className="mt-1 block text-3xl" style={{ color: 'var(--au-ink)' }}>{usd('128640')}</b>
      <small className="mt-1 block text-xs" style={{ color: 'var(--au-sub)' }}>可随时转出，不锁仓</small>
      <div className="mt-4 grid grid-cols-2 gap-3"><Stat label="累计收益" value={usd('3412')} /><Stat label="昨日收益" value={`+${usd('24')}`} /></div>
    </section>
    <section className="rounded-2xl border p-4" style={{ borderColor: 'var(--au-brd)', background: 'var(--au-glass-solid)' }}>
      <div className="flex items-center justify-between gap-3"><div><b className="block text-sm" style={{ color: 'var(--au-ink)' }}>当前年化</b><small style={{ color: 'var(--au-sub)' }}>按日计息，00:30 结算前一日收益</small></div><b className="font-mono text-2xl tabular-nums" style={{ color: 'var(--au-gold)' }}>7.00%</b></div>
      <Progress value={58} /><div className="mt-2 flex justify-between text-[11px]" style={{ color: 'var(--au-sub)' }}><span>基础 3.00%</span><span>VIP 3 最高 12.00%</span></div>
    </section>
    <div className="grid grid-cols-2 gap-3"><button type="button" className="au-btn" onClick={() => action('余额宝')}>转入</button><button type="button" className="au-ghost" onClick={() => action('余额宝')}>转出</button></div>
    <section className="grid gap-2 rounded-2xl border p-4 text-sm leading-relaxed" style={{ borderColor: 'var(--au-brd)', background: 'var(--au-glass-solid)', color: 'var(--au-sub)' }}><p>① 最低转入 <b style={{ color: 'var(--au-ink)' }}>$10.00</b>，转入和转出均不收手续费。</p><p>② 收益按日计息，00:30 结算前一日；当天转入当天不计息。</p><p>③ 本金不计入投注，也不产生返水与经验，需使用前先转出。</p><p>④ 年化随 VIP 等级浮动，升级后次日生效。</p></section>
  </>;
}

function CreditDemo() {
  return <>
    <section className="rounded-3xl border p-5" style={{ borderColor: 'var(--au-brd)', background: 'linear-gradient(135deg, var(--au-glass-solid), var(--au-chip))' }}>
      <small style={{ color: 'var(--au-sub)' }}>可用额度</small><b className="mt-1 block text-3xl" style={{ color: 'var(--au-ink)' }}>{usd('32000')}</b>
      <small className="mt-1 block text-xs" style={{ color: 'var(--au-sub)' }}>总额度 {usd('50000')}</small>
      <div className="mt-4 grid grid-cols-2 gap-3"><Stat label="待还款" value={usd('18000')} /><Stat label="到期日" value="2026-09-30" /></div>
    </section>
    <section className="rounded-2xl border p-4" style={{ borderColor: 'var(--au-brd)', background: 'var(--au-glass-solid)' }}>
      <div className="flex items-center justify-between text-sm"><b style={{ color: 'var(--au-ink)' }}>额度使用</b><span style={{ color: 'var(--au-sub)' }}>36% 已占用</span></div>
      <div className="mt-2 h-2 overflow-hidden rounded-full" style={{ background: 'var(--au-chip)' }}><div className="h-full rounded-full" style={{ width: '36%', background: 'var(--au-tag)' }} /></div>
      <div className="mt-2 flex justify-between text-[11px]" style={{ color: 'var(--au-sub)' }}><span>已用 {usd('18000')}</span><span>剩余 {usd('32000')}</span></div>
    </section>
    <div className="grid grid-cols-2 gap-3"><button type="button" className="au-btn" onClick={() => action('信用金')}>借款</button><button type="button" className="au-ghost" onClick={() => action('信用金')}>还款</button></div>
    <section className="grid gap-2 rounded-2xl border p-4 text-sm leading-relaxed" style={{ borderColor: 'var(--au-brd)', background: 'var(--au-glass-solid)', color: 'var(--au-sub)' }}><p>① 额度根据 VIP 等级与历史存提记录演示，升级后会提额。</p><p>② 借出的信用金只能用于投注，不可直接提现；赢的部分可提现。</p><p>③ 本演示不计利息；最低还款金额 $10.00。</p><p>④ 逾期会暂停借款，但还款仍可用，不影响已有余额与提现。</p></section>
  </>;
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl px-3 py-2" style={{ background: 'var(--au-glass-solid)' }}><small className="block" style={{ color: 'var(--au-sub)' }}>{label}</small><b className="mt-1 block text-sm" style={{ color: 'var(--au-ink)' }}>{value}</b></div>;
}

function Progress({ value }: { value: number }) {
  return <div className="mt-2 h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--au-chip)' }}><div className="h-full rounded-full transition-[width]" style={{ width: `${value}%`, background: 'var(--au-tag)' }} /></div>;
}
