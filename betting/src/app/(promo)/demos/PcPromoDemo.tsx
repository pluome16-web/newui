'use client';

import { useState } from 'react';
import Link from 'next/link';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
import { formatUsdCents } from '@/lib/money';

type DemoKey = 'tasks' | 'records' | 'savings' | 'credit';
type Period = 'daily' | 'weekly' | 'monthly';
type TaskState = 'claim' | 'claimed' | 'go';
type Task = { name: string; note: string; current: number; required: number; cents: number; state: TaskState; icon: string; art: string };
type Chest = { at: number; cents: number; claimed: boolean };

const ART = ['linear-gradient(140deg,#2F6BFF,#22B8E6)', 'linear-gradient(140deg,#7B5CFF,#C7407F)', 'linear-gradient(140deg,#F59E0B,#EF4444)', 'linear-gradient(140deg,#0E9F6E,#5BD99A)'];
const TASKS: Record<Period, { reset: string; done: number; total: number; chests: Chest[]; tasks: Task[] }> = {
  daily: { reset: '08:24:11', done: 3, total: 6, chests: [{ at: 2, cents: 50, claimed: true }, { at: 4, cents: 120, claimed: false }, { at: 6, cents: 300, claimed: false }], tasks: [
    { name: '完成 1 次充值', note: '任意金额', current: 1, required: 1, cents: 30, state: 'claim', icon: '💳', art: ART[0] },
    { name: '游戏投注满 $50', note: '不限厅', current: 50, required: 50, cents: 25, state: 'claimed', icon: '🪙', art: ART[2] },
    { name: '每日签到', note: '连签有加成', current: 1, required: 1, cents: 20, state: 'claimed', icon: '📅', art: ART[1] },
    { name: '体验 3 款新游戏', note: '首页「最新」里挑', current: 1, required: 3, cents: 40, state: 'go', icon: '🎮', art: ART[3] },
    { name: '真人厅投注满 $100', note: '任意真人桌', current: 0, required: 100, cents: 60, state: 'go', icon: '🃏', art: 'linear-gradient(140deg,#E5397A,#F0902B)' },
    { name: '分享一次邀请链接', note: '好友点开即计', current: 0, required: 1, cents: 15, state: 'go', icon: '🔗', art: 'linear-gradient(140deg,#0891B2,#38BDF8)' },
  ] },
  weekly: { reset: '3天 05:09', done: 1, total: 4, chests: [{ at: 2, cents: 200, claimed: false }, { at: 4, cents: 800, claimed: false }], tasks: [
    { name: '本周累计充值满 $300', note: '累计，不要求单笔', current: 300, required: 300, cents: 150, state: 'claim', icon: '💳', art: ART[0] },
    { name: '连续签到 5 天', note: '断签重算', current: 3, required: 5, cents: 120, state: 'go', icon: '📅', art: ART[1] },
    { name: '本周投注满 $2,000', note: '全厅合计', current: 840, required: 2000, cents: 200, state: 'go', icon: '🪙', art: ART[2] },
    { name: '成功邀请 1 位好友', note: '好友需完成首充', current: 0, required: 1, cents: 500, state: 'go', icon: '🔗', art: 'linear-gradient(140deg,#0891B2,#38BDF8)' },
  ] },
  monthly: { reset: '9天 02:00', done: 0, total: 3, chests: [{ at: 2, cents: 800, claimed: false }, { at: 3, cents: 2000, claimed: false }], tasks: [
    { name: '本月累计充值满 $2,000', note: '累计', current: 620, required: 2000, cents: 600, state: 'go', icon: '💳', art: ART[0] },
    { name: '本月投注满 $10,000', note: '全厅合计', current: 3400, required: 10000, cents: 900, state: 'go', icon: '🪙', art: ART[2] },
    { name: '本月连签 20 天', note: '断签不重算，累计', current: 3, required: 20, cents: 500, state: 'go', icon: '📅', art: ART[1] },
  ] },
};
const SOURCES = [
  { key: 'all', label: '全部', icon: '', art: '' },
  { key: 'promo', label: '活动', icon: '🎁', art: ART[1] },
  { key: 'rebate', label: '返水', icon: '🪙', art: ART[2] },
  { key: 'vip', label: 'VIP', icon: '👑', art: 'linear-gradient(140deg,#F5A524,#D97706)' },
  { key: 'task', label: '任务', icon: '✅', art: ART[3] },
  { key: 'checkin', label: '签到', icon: '📅', art: 'linear-gradient(140deg,#EC4899,#8B5CF6)' },
  { key: 'wheel', label: '小游戏', icon: '🎡', art: 'linear-gradient(140deg,#0891B2,#38BDF8)' },
];
type Status = 'CREDITED' | 'PENDING' | 'EXPIRED';
const RECORDS: { source: string; title: string; cents: number; date: string; status: Status }[] = [
  { source: 'rebate', title: '返水领取 · 电子 / 真人', cents: 2500, date: '2026-09-21 09:12', status: 'CREDITED' },
  { source: 'task', title: '每日任务 · 完成 1 次充值', cents: 30, date: '2026-09-21 08:40', status: 'CREDITED' },
  { source: 'checkin', title: '签到 · 第 4 天', cents: 180, date: '2026-09-21 08:39', status: 'CREDITED' },
  { source: 'promo', title: '周亏损救援金 · 第 38 周', cents: 2380, date: '2026-09-21 00:05', status: 'PENDING' },
  { source: 'vip', title: 'VIP 2 周礼金', cents: 600, date: '2026-09-15 00:02', status: 'CREDITED' },
  { source: 'wheel', title: '幸运转盘 · 第 3 次', cents: 88, date: '2026-09-14 21:33', status: 'CREDITED' },
  { source: 'task', title: '每周任务 · 连续签到 5 天', cents: 120, date: '2026-09-14 00:00', status: 'EXPIRED' },
  { source: 'rebate', title: '返水领取 · 全厅', cents: 1860, date: '2026-09-13 10:20', status: 'CREDITED' },
  { source: 'vip', title: 'VIP 2 升级礼金', cents: 1888, date: '2026-09-08 16:44', status: 'CREDITED' },
  { source: 'promo', title: '新玩家首存礼', cents: 50000, date: '2026-09-01 12:08', status: 'CREDITED' },
];
const money = (cents: number | bigint) => formatUsdCents(BigInt(cents));
function prompt(feature: string) {
  openComingSoon({ feature, description: `${feature}正在接入；当前为原型演示数据，不会执行领取或资金操作。`, alternativeLabel: '先看已上线活动', alternativeHref: '/promotions' });
}

export function PcPromoDemo({ demo }: { demo: DemoKey }) {
  return <div className="pc-demo">
    <p className="pc-demo-disclaimer">原型演示数据 · 不代表真实账户或可领取金额</p>
    {demo === 'tasks' && <TaskPage />}
    {demo === 'records' && <RecordPage />}
    {demo === 'savings' && <SavingsPage />}
    {demo === 'credit' && <CreditPage />}
  </div>;
}

function TaskPage() {
  const [period, setPeriod] = useState<Period>('daily');
  const data = TASKS[period];
  return <>
    <div className="pc-demo-segs" role="tablist" aria-label="任务周期">{(['daily', 'weekly', 'monthly'] as const).map((key) => <button key={key} type="button" role="tab" aria-selected={period === key} data-active={period === key} onClick={() => setPeriod(key)}>{({ daily: '每日', weekly: '每周', monthly: '每月' })[key]}</button>)}</div>
    <div className="pc-demo-tprog"><div className="pc-demo-tp"><div className="pc-demo-pl"><span>本期进度 · <b>{data.done} / {data.total}</b></span><span>完成得宝箱，宝箱另算</span></div><div className="pc-demo-bar"><i style={{ width: `${Math.round(data.done / data.total * 100)}%` }} />{data.chests.map((chest) => <button key={chest.at} type="button" aria-label={`完成 ${chest.at} 条任务，${chest.claimed ? '已领取' : data.done >= chest.at ? '可领取' : '未解锁'} ${money(chest.cents)}`} className="pc-demo-chest" data-state={chest.claimed ? 'done' : data.done >= chest.at ? 'ready' : 'locked'} style={{ left: `${Math.round(chest.at / data.total * 100)}%` }} onClick={() => prompt('任务宝箱')}>🎁</button>)}</div></div><div className="pc-demo-countdown">本期剩余<b>{data.reset}</b></div></div>
    <div className="pc-demo-task-list">{data.tasks.map((task) => <div className="pc-demo-task" key={task.name}><span className="pc-demo-task-icon" style={{ background: task.art }}>{task.icon}</span><div className="pc-demo-task-copy"><b>{task.name}</b><small>{task.note} · {task.current} / {task.required}</small><div className="pc-demo-mini-bar"><i style={{ width: `${Math.min(100, task.current / task.required * 100)}%` }} /></div></div><span className="pc-demo-reward">+{money(task.cents)}</span><button type="button" className="pc-demo-task-action" data-state={task.state} disabled={task.state === 'claimed'} onClick={() => prompt('任务奖励')}>{({ claim: '领取', claimed: '已领取', go: '去完成' })[task.state]}</button></div>)}</div>
    <div className="pc-demo-rules pc-demo-task-rules">做完一条领一条，不用等全做完。任务按<b>自然周期</b>刷新：每日 00:00、每周一 00:00、每月 1 日 00:00，按站点时区结算。周期内<b>没领的奖励作废</b>，刷新后不补发 —— 所以进度条右边那个倒计时是真的有用。宝箱是<b>额外</b>的：任务奖励照领，达到对应完成数再多拿一份。</div>
  </>;
}

function RecordPage() {
  const [source, setSource] = useState('all');
  const rows = RECORDS.filter((row) => source === 'all' || row.source === source);
  const total = rows.filter((row) => row.status === 'CREDITED').reduce((sum, row) => sum + BigInt(row.cents), 0n);
  return <>
    <div className="pc-demo-filters" role="tablist" aria-label="领取记录来源">{SOURCES.map((item) => <button key={item.key} type="button" role="tab" aria-selected={source === item.key} data-active={source === item.key} onClick={() => setSource(item.key)}>{item.label}</button>)}</div>
    <div className="pc-demo-record-summary">全部奖励金累计到账 <b>{money(total)}</b> · 记录条数 <b>{rows.length}</b><span>这一页是<b>所有奖励金的总账</b> —— 活动、返水、VIP 礼金、任务、签到、小游戏，钱到没到只看这里一页。</span></div>
    {rows.length > 0 ? <div className="pc-demo-record-list">{rows.map((row) => { const s = SOURCES.find((item) => item.key === row.source); return <div className="pc-demo-record" key={`${row.date}-${row.title}`}><span className="pc-demo-record-icon" style={{ background: s?.art }}>{s?.icon}</span><div className="pc-demo-record-copy"><b>{row.title}</b><small>{row.date} · 站点时间</small></div><span className="pc-demo-record-amount" data-status={row.status}>+{money(row.cents)}</span><span className="pc-demo-record-status" data-status={row.status}>{({ CREDITED: '已到账', PENDING: '处理中', EXPIRED: '已过期' })[row.status]}</span></div>; })}</div> : <div className="pc-demo-empty"><span>🧾</span><h2>这个筛选下还没有记录。</h2><p>换个来源看看，或者先去做两条任务。</p><Link href="/tasks">去做任务</Link></div>}
  </>;
}

function SavingsPage() {
  return <><div className="pc-demo-big3"><div className="pc-demo-stat pc-demo-main"><small>余额宝本金</small><b>{money(128640)}</b><small>可随时转出，不锁仓</small><div className="pc-demo-actions"><button type="button" onClick={() => prompt('余额宝转入')}>转入</button><button type="button" onClick={() => prompt('余额宝转出')}>转出到余额</button></div></div><div className="pc-demo-stat"><small>累计收益</small><b className="pc-demo-green">{money(3412)}</b><small>昨日 +{money(24)} · 每日 00:30 结算</small></div><div className="pc-demo-stat"><small>当前年化</small><b>7.00%</b><small>基础 3.00% · VIP 3 最高 12.00%</small></div></div><div className="pc-demo-rule-card"><h2>规则</h2><div className="pc-demo-rules">最低转入 <b>{money(1000)}</b>，转入与转出<b>都不收手续费</b>。收益<b>按日计息</b>，每日 00:30 结算到本金。余额宝里的本金<b>不计入投注</b>，也不产生返水与经验 —— 要打码请先转出。年化随 <b>VIP 等级</b>浮动，升级后<b>次日</b>生效。</div></div></>;
}

function CreditPage() {
  return <><div className="pc-demo-big3"><div className="pc-demo-stat pc-demo-main"><small>可用额度</small><b>{money(32000)}</b><small>总额度 {money(50000)}</small><div className="pc-demo-actions"><button type="button" onClick={() => prompt('信用金借款')}>借款</button><button type="button" onClick={() => prompt('信用金还款')}>还款</button></div></div><div className="pc-demo-stat"><small>待还款</small><b className="pc-demo-amber">{money(18000)}</b><small>到期 2026-09-30 · 最低还款 {money(1000)}</small></div><div className="pc-demo-stat"><small>额度使用</small><b>36%</b><div className="pc-demo-mini-bar"><i style={{ width: '36%' }} /></div><small>利息 <strong>0 利息</strong>，按期归还即可</small></div></div><div className="pc-demo-rule-card"><h2>规则</h2><div className="pc-demo-rules">额度由 <b>VIP 等级</b>与历史存提记录决定，升级后自动提额。借出的信用金<b>只能用于投注</b>，不可直接提现；赢的部分可提。逾期只停借款<b>不停还款</b>，也不影响已有余额与提现。</div></div></>;
}
