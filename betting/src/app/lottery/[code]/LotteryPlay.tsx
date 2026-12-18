'use client';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { openWallet } from '@/components/WalletModals';
import { Modal } from '@/components/ui/Modal';
import { TrophyOutlined, LeftOutlined, RightOutlined, NfggCheckOutlined, NfggCloseOutlined, NfggClockOutlined, NfggDocumentOutlined } from '@/components/ui/icons';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { formatUsd, formatUsdCents } from '@/lib/money';
import { CopyButton } from '@/components/ui/CopyButton';
import { LotteryDesktop, LotteryDesktopDraws, LotteryDesktopLoading, LotteryDesktopUnopened, PcBetDesc } from './LotteryDesktop';
// 玩法规则的渲染配置全仓一份(后台预览也渲染它),这里只给外层样式 `au-prose`。
import { LotteryRuleMarkdown } from '@/lib/lotteryRuleMarkdown';
import { formatRoundNo } from '@/lib/roundNoSpec';
// 占位文案「编号未分配」与后台同一个出处(纯层,无 IO)—— 两边各写一句必然漂。
import { roundNoText } from '@/lib/adminRoundSpec';
import {
  lotteryPlayerPhase, openInMs, shouldPollLottery, lockedBetLabel, drawDateLabel, hms, LOTTERY_IDLE_POLL_MS,
} from '@/lib/lotteryPlayerPhase';
import { LOTTERY_BET_STATUS_LABEL, LOTTERY_BET_VIEW_KEYS } from '@/lib/lotteryBetStatus';
import {
  PLAYS, PLAY_BY_CODE, colorOf, LIANGMIAN_LABEL, ZODIAC_LABEL, ZODIAC_RING, WUXING_LABEL, COLOR_LABEL,
  NUMBER_OPTIONS, TOUWEI_OPTIONS, BANBO_OPTIONS, LIANGMIAN_OPTIONS, WUXING_KEYS,
  TIER_CN, lianOdds, roadCells, bigRoad, wuxingOfNumber, formatOddsMilli, type Zodiac, type RoadCell,
} from '@/lib/lotteryRules';

// ── 类型 ────────────────────────────────────────────────
type PlayConfig = { enabled: boolean; odds: Record<string, number>; minCents: number; maxCents: number };
export interface Config {
  plays: Record<string, PlayConfig>; zodiacYear: string;
  wuxing: Record<string, number[]>; zodiacNumbers: Record<string, number[]>; maxSelections: number;
}
export interface Data {
  enabled: boolean; config?: Config;
  currentDraw?: { id: string; issue: string; closeAt: string; drawDate: string } | null;
  /** 排队等开盘的下一期(草稿期不算)。没有在卖期时据它分「即将开盘」与「暂无下期」。 */
  nextDraw?: { issue: string; openAt: string | null; drawDate: string } | null;
  pendingResult?: { issue: string } | null; // 上一期开奖中(未结算)→ 上期位置显示待开奖
  recent?: Recent[];
  /** 租户配没配玩法规则(T16)。false = 标题旁的「玩法规则」入口不渲染;原文点开时另取。 */
  hasRules?: boolean;
}
interface MyBet {
  id: string; play: string; desc: string; issue: string; status: string; statusLabel: string;
  /** 给人看的状态档(含从「作废」里分出来的冲正);筛选与状态色按它。 */
  statusKey: string;
  amountCents: string; payoutCents: string; oddsMilli: number; createdAt: string;
  canCancel: boolean; special: number | null;
  /** 注单号(原始 16 位;同一次提交各注同号)。没有 = null,显示「编号未分配」。 */
  roundNo: string | null;
}
// 一个投注项:归属玩法 + 选项键 + 展示 + 本期赔率(毫)
export type Item = {
  play: string; key: string; label: ReactNode; odds: number;
  // ── NFGG 手机盘面用的**结构化**字段(2026-09-23)──────────────────────────
  // 桌面那一行仍然用 `label`(现成的 ReactNode)。手机那一版要把号码画成球、
  // 球下写生肖·五行、赔率单独成章,拿不动一个已经拼好的 ReactNode,所以这里补原料。
  // **两端读同一份 `tabSections`** —— 各写一份 sections 的形态是
  // 「手机上少一个玩法选项 / 赔率对不上」,而两处代码单看都对。
  ball?: number;       // 号码类:球面数字
  text?: string;       // 固定类:主文字(大/小/鼠/金/1 头 …)
  dotColor?: string;   // 色波 / 半波:那一点真实波色
  hint?: string;       // 小字(号码类是「生肖·五行」,固定类目前不用)
};
// 一组(可带小标题)+ 移动定列 mcols + 桌面每行最多列数 max + 每格最小列宽 min(px)。
// 桌面在 max 列上限内按可用宽度自动增减列数,窄屏减列且不挤压重叠。
export type Section = {
  title?: string; mcols: number; max: number; min: number; items: Item[];
  /** NFGG 手机盘面的列数。号码类固定 6 列(设计稿 `.numgrid`),固定类 3–5 列各玩法不同。 */
  cols?: number;
};

// 口径单源(2026-08-30)。原来是 `$${(Number(v)/100).toFixed(2)}` —— 走浮点、没有千分位。
const cents = (v: string | number) => formatUsdCents(v);
const oddsX = formatOddsMilli;
const BALL_BG: Record<string, string> = { RED: '#ef4444', BLUE: '#3b82f6', GREEN: '#16a34a' };
const pad = (n: number) => String(n).padStart(2, '0');
function nComb(n: number, k: number): number { if (k > n || k < 0) return 0; let r = 1; for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1); return Math.round(r); }

// 连肖连尾子档
const LIAN_TIERS: { kind: 'LX' | 'LW'; n: number; label: string }[] = [
  ...[1, 2, 3, 4, 5].map((n) => ({ kind: 'LX' as const, n, label: `${TIER_CN[n - 1]}肖` })),
  ...[1, 2, 3, 4, 5].map((n) => ({ kind: 'LW' as const, n, label: `${TIER_CN[n - 1]}尾` })),
];
// 玩家端 tab:色波与半波合并为「特码色波」;连肖与连尾合并为「连肖连尾」。
// short = 移动端左栏竖排用的短名(去「特码」前缀,左轨才放得下)。
const TABS: { code: string; label: string; short: string; plays: string[] }[] = [
  { code: 'tema', label: '特码', short: '特码', plays: ['tema'] },
  { code: 'liangmian', label: '特码两面', short: '两面', plays: ['liangmian'] },
  { code: 'texiao', label: '特肖', short: '特肖', plays: ['texiao'] },
  { code: 'touwei', label: '特码头尾', short: '头尾', plays: ['touwei'] },
  { code: 'wuxing', label: '特码五行', short: '五行', plays: ['wuxing'] },
  { code: 'sebo', label: '特码色波', short: '色波', plays: ['sebo', 'banbo'] },
  { code: 'zhengma', label: '正码', short: '正码', plays: ['zhengma'] },
  { code: 'zhengmate', label: '正码特', short: '正码特', plays: ['zhengmate'] },
  { code: 'lianma', label: '连码', short: '连码', plays: ['lianma'] },
  { code: 'lianxiaowei', label: '连肖连尾', short: '连肖连尾', plays: ['lianxiao', 'lianwei'] },
];
const COMBO_TABS = new Set(['lianma', 'lianxiaowei']);
// 玩法三族(设计稿 `PLAYS[].fam` / `FAM_LABEL` / `FAM_WHY`):三族的输赢判据完全不同,手机玩法条上用竖线隔开。
type Fam = 'special' | 'normal' | 'combo';
const TAB_FAM: Record<string, Fam> = {
  tema: 'special', liangmian: 'special', texiao: 'special', touwei: 'special', wuxing: 'special', sebo: 'special',
  zhengma: 'normal', zhengmate: 'normal', lianma: 'combo', lianxiaowei: 'combo',
};
const FAM_LABEL: Record<Fam, string> = { special: '特码族', normal: '正码族', combo: '组合族' };
const FAM_WHY: Record<Fam, ReactNode> = {
  special: <>输赢只看<b>特码</b>那一个号</>,
  normal: <>输赢只看开出的 <b>6 个正码</b></>,
  combo: <>要<b>多个号同时开出</b>才算中</>,
};

function Ball({ n, small }: { n: number; small?: boolean }) {
  const sz = small ? 24 : 34;
  return (
    <span className="font-mono tabular-nums inline-flex items-center justify-center"
      style={{ width: sz, height: sz, borderRadius: '50%', color: '#fff', fontWeight: 700, fontSize: small ? 12 : 14, background: BALL_BG[colorOf(n)], flexShrink: 0 }}>
      {pad(n)}
    </span>
  );
}

/**
 * NFGG 手机盘面的一格(2026-09-23 设计稿 `numberHtml` / `fixedHtml`)。
 *
 * **与桌面那一行(`ItemCard`)是两种画法,同一份数据** —— 原料都来自 `tabSections`,
 * 各写一份 sections 的形态是「手机上少一个玩法选项、或者赔率对不上」,而两处代码单看都对。
 *
 * 选中态**只在球/卡自己身上做文章**(设计稿注释里写明的取舍):球外套一圈环 + 右上角一个勾,
 * 格子不加底色、不加边框、球不位移 —— 三层叠一起会让 49 个球看上去没对齐。
 * 环与角旗是**形状**不是颜色:灰度截图与色觉障碍下照样成立。
 */
function NfggCell({ item, on, onToggle }: { item: Item; on: boolean; onToggle: () => void }) {
  if (item.ball !== undefined) {
    return (
      <button type="button" className="nfgg-lo-nball" data-on={on} onClick={onToggle}
        aria-pressed={on} aria-label={`${pad(item.ball)}${item.hint ? ` ${item.hint}` : ''} 赔率 ${oddsX(item.odds)}`}>
        <span className="bh">
          <NfggBall n={item.ball} />
          <span className="tick" aria-hidden><NfggCheckOutlined /></span>
        </span>
        {item.hint && <span className="zw">{item.hint}</span>}
        <span className="od">{oddsX(item.odds)}</span>
      </button>
    );
  }
  return (
    <button type="button" className="nfgg-lo-bopt" data-on={on} onClick={onToggle}
      aria-pressed={on} aria-label={`${item.text ?? ''} 赔率 ${oddsX(item.odds)}`}>
      <span className="hd">
        {item.dotColor && <span className="dot" style={{ background: item.dotColor }} aria-hidden />}
        <b>{item.text}</b>
      </span>
      <span className="od">{oddsX(item.odds)}</span>
    </button>
  );
}

/**
 * 手机号码球(设计稿 `.ball`):按波色的立体球 —— 球色是**真数据不是装饰**(结算判定读的就是这组固定号码集)。
 * 电脑端有自己的 `PcBall`;这颗只在手机那棵树里用,样式在 globals.css 的 <1024px 块(`.nfgg-lo-ball`)。
 */
function NfggBall({ n, sm }: { n: number; sm?: boolean }) {
  return <i className={`nfgg-lo-ball${sm ? ' sm' : ''}`} data-c={colorOf(n)}>{pad(n)}</i>;
}

/** 开奖号 + 下面一行「生肖·五行」(按**这一期自己的**年份;五行取不到写「—」,不回退默认表)。 */
function NfggBallW({ n, zodiacYear, wuxing }: { n: number; zodiacYear: string; wuxing: Record<string, number[]> | null }) {
  const wx = wuxingOfNumber(n, wuxing);
  return (
    <span className="ballw">
      <NfggBall n={n} sm />
      <span className="zw">{ZODIAC_LABEL[zodiacOfClient(n, zodiacYear)]}·{wx ? WUXING_LABEL[wx] : '—'}</span>
    </span>
  );
}

function NfggDrawRow({ d }: { d: Recent }) {
  return (
    <span className="nfgg-lo-drawrow">
      {d.normals.map((n) => <NfggBallW key={n} n={n} zodiacYear={d.zodiacYear} wuxing={d.wuxing} />)}
      <span className="plus">+</span>
      <NfggBallW n={d.special} zodiacYear={d.zodiacYear} wuxing={d.wuxing} />
    </span>
  );
}

// ── 期次卡(手机,设计稿 `issueHtml`)─────────────────────────────────
type Phase = ReturnType<typeof lotteryPlayerPhase>;

/**
 * 四个阶段**整块换形态**(2026-09-17 PO 定的四阶段,判定口径在 `lotteryPlayerPhase`,这里只画):
 *   open —— 渐变卡:第 N 期 · 开奖日 / 投注中 / 距封盘倒计时(最后 5 分钟闪);
 *   closed / upcoming / idle —— 换成玻璃卡,说清为什么不能投、下一期什么时候,底下两颗跳转。
 * 按钮的词三个阶段各不同(`lockedBetLabel`):只有 closed 说「已封盘」。
 * ⚠️ 设计稿那条进度条(距封盘 ÷ 整期时长)**没画**:接口不给当前期的开盘时间,补它要改接口(PO 定逻辑不改)。
 */
function NfggIssueCard({ phase, openMs, pendingCount, pendingResult, last }: {
  phase: Phase; openMs: number | null; pendingCount: number;
  pendingResult: { issue: string } | null; last: Recent | null;
}) {
  const lastRow = (pendingResult || last) && (
    <div className="last">
      {/* 已开奖、下一期还没开时,这一行是「刚开出的那期」,叫「上期」不对 —— 那两个阶段叫「最新」。 */}
      <span className="lb">{phase.kind === 'upcoming' || phase.kind === 'idle' ? '最新' : '上期'} {pendingResult ? pendingResult.issue : last!.issue}</span>
      {pendingResult
        ? <span className="pend"><i aria-hidden />开奖中，待开奖…</span>
        : <NfggDrawRow d={last!} />}
    </div>
  );
  // 两个真落点(页内锚点),不按屏宽写 JS 分岔。
  const act = (
    <div className="act">
      <a href="#my-bets-m">看我的投注{pendingCount > 0 ? `(${pendingCount} 注待开奖)` : ''}</a>
      <a href="#recent-m">近期开奖</a>
    </div>
  );
  if (phase.kind === 'open') {
    const day = drawDateLabel(phase.current.drawDate);
    return (
      <section className="nfgg-lo-issue" data-p="open">
        <div className="top">
          <div className="m"><div className="k">第 {phase.current.issue} 期{day ? ` · 开奖 ${day}` : ''}</div><div className="no">投注中</div></div>
          <div className="cd"><div className="k">距封盘</div><div className="t" data-warn={phase.closeInMs < 5 * 60 * 1000}>{hms(phase.closeInMs)}</div></div>
        </div>
        {lastRow}
      </section>
    );
  }
  if (phase.kind === 'closed') {
    const day = drawDateLabel(phase.current.drawDate);
    const nx = phase.next;
    const nxDay = nx ? drawDateLabel(nx.drawDate) : null;
    return (
      <section className="nfgg-lo-issue" data-p="closed">
        <div className="top">
          <div className="m">
            <div className="k">第 {phase.current.issue} 期</div>
            <div className="no">已封盘 · 等待开奖</div>
            <div className="k k2">{day ? `开奖日 ${day}` : '等待开奖'}{nx ? ` · 下一期 ${nx.issue}${nxDay ? ` 于 ${nxDay} 开奖` : ''}` : ' · 下一期还没排'}</div>
          </div>
          <div className="cd"><NfggClockOutlined aria-hidden /></div>
        </div>
        {act}
        {lastRow}
      </section>
    );
  }
  if (phase.kind === 'upcoming') {
    const day = drawDateLabel(phase.next.drawDate);
    return (
      <section className="nfgg-lo-issue" data-p="upcoming">
        <div className="top">
          <div className="m"><div className="k">下一期 {phase.next.issue}{day ? ` · 开奖 ${day}` : ''}</div><div className="no">{openMs === null ? '即将开盘' : '等待开盘'}</div></div>
          <div className="cd">{openMs !== null && <div className="k">距开盘</div>}<div className="t">{openMs === null ? '即将' : hms(openMs)}</div></div>
        </div>
        {act}
        {lastRow}
      </section>
    );
  }
  return (
    <section className="nfgg-lo-issue" data-p="idle" role="status">
      <div className="top">
        <div className="m">
          <div className="k">暂无在售期次</div>
          <div className="no">开盘时间待公布</div>
          <div className="k k2">本期已开奖，下一期还没排。开盘后这里会自己更新，不用刷新。</div>
        </div>
        <div className="cd"><NfggClockOutlined aria-hidden /></div>
      </div>
      {act}
      {lastRow}
    </section>
  );
}

// 按 tab 生成分区与投注项(固定列数)。
function tabSections(tab: string, cfg: Config, pos: number): Section[] {
  const O = (p: string) => cfg.plays[p]?.odds ?? {};
  const fl: Record<string, string> = { BIG: '大', SMALL: '小', ODD: '单', EVEN: '双' };
  // 号码球下面那行「生肖·五行」的反查表。**从期次快照 `cfg` 里反推**,不另算一份 ——
  // 生肖/五行一律取期次快照(结算判定读的就是它),玩家看到的必须与结算同一份。
  const zOf = new Map<number, string>();
  for (const [z, ns] of Object.entries(cfg.zodiacNumbers ?? {})) for (const n of ns ?? []) zOf.set(n, ZODIAC_LABEL[z as keyof typeof ZODIAC_LABEL] ?? z);
  const wOf = new Map<number, string>();
  for (const [w, ns] of Object.entries(cfg.wuxing ?? {})) for (const n of ns ?? []) wOf.set(n, WUXING_LABEL[w as keyof typeof WUXING_LABEL] ?? w);
  const hintOf = (n: number) => [zOf.get(n), wOf.get(n)].filter(Boolean).join('·') || undefined;
  switch (tab) {
    case 'tema':
    case 'zhengma':
      return [{ mcols: 2, max: 5, min: 165, cols: 6, items: NUMBER_OPTIONS.map((k) => ({ play: tab, key: k, label: <Ball n={parseInt(k, 10)} small />, odds: O(tab)[k] ?? 0, ball: parseInt(k, 10), hint: hintOf(parseInt(k, 10)) })) }];
    case 'liangmian':
      return [{ mcols: 2, max: 4, min: 150, cols: 4, items: LIANGMIAN_OPTIONS.map((k) => ({ play: 'liangmian', key: k, label: <span className="font-medium">{LIANGMIAN_LABEL[k]}</span>, odds: O('liangmian')[k] ?? 0, text: LIANGMIAN_LABEL[k] })) }];
    case 'texiao':
      return [{ mcols: 1, max: 2, min: 300, cols: 4, items: ZODIAC_RING.map((z) => ({
        play: 'texiao', key: z, odds: O('texiao')[z] ?? 0, text: ZODIAC_LABEL[z],
        label: <><span className="font-medium mr-1">{ZODIAC_LABEL[z]}</span>{(cfg.zodiacNumbers[z] ?? []).map((n) => <Ball key={n} n={n} small />)}</>,
      })) }];
    case 'touwei':
      return [
        { title: '头数', mcols: 2, max: 5, min: 150, cols: 5, items: TOUWEI_OPTIONS.filter((k) => k.startsWith('H')).map((k) => ({ play: 'touwei', key: k, label: <span className="font-medium">{k.slice(1)} 头</span>, odds: O('touwei')[k] ?? 0, text: `${k.slice(1)}头` })) },
        { title: '尾数', mcols: 2, max: 5, min: 150, cols: 5, items: TOUWEI_OPTIONS.filter((k) => k.startsWith('T')).map((k) => ({ play: 'touwei', key: k, label: <span className="font-medium">{k.slice(1)} 尾</span>, odds: O('touwei')[k] ?? 0, text: `${k.slice(1)}尾` })) },
      ];
    case 'wuxing':
      return [{ mcols: 1, max: 1, min: 320, cols: 5, items: WUXING_KEYS.map((k) => ({
        play: 'wuxing', key: k, odds: O('wuxing')[k] ?? 0, text: WUXING_LABEL[k],
        label: <><span className="font-medium mr-1">{WUXING_LABEL[k]}</span><span className="au-cap font-mono">{(cfg.wuxing[k] ?? []).map(pad).join(' ')}</span></>,
      })) }];
    case 'sebo': // 色波 + 半波合并
      return [
        { title: '特波', mcols: 2, max: 4, min: 150, cols: 3, items: (['RED', 'BLUE', 'GREEN'] as const).map((k) => ({ play: 'sebo', key: k, label: <span className="font-medium" style={{ color: BALL_BG[k] }}>{COLOR_LABEL[k]}</span>, odds: O('sebo')[k] ?? 0, text: COLOR_LABEL[k], dotColor: BALL_BG[k] })) },
        { title: '半波(波色 + 大小单双)', mcols: 2, max: 4, min: 150, cols: 4, items: BANBO_OPTIONS.map((k) => { const [c, f] = k.split('_'); return {
          play: 'banbo', key: k, odds: O('banbo')[k] ?? 0,
          text: `${COLOR_LABEL[c as keyof typeof COLOR_LABEL].slice(0, 1)}${fl[f]}`, dotColor: BALL_BG[c],
          label: <span className="font-medium" style={{ color: BALL_BG[c] }}>{COLOR_LABEL[c as keyof typeof COLOR_LABEL]}{fl[f]}</span>,
        }; }) },
      ];
    case 'zhengmate':
      return [{ mcols: 2, max: 5, min: 165, cols: 6, items: NUMBER_OPTIONS.map((k) => ({ play: 'zhengmate', key: `P${pos}:${k}`, label: <Ball n={parseInt(k, 10)} small />, odds: O('zhengmate')[`P${pos}:${k}`] ?? 0, ball: parseInt(k, 10), hint: hintOf(parseInt(k, 10)) })) }];
    default:
      return [];
  }
}

export function LotteryPlay({ code }: { code: string }) {
  const router = useRouter();
  const [data, setData] = useState<Data | null>(null);
  // 「我的投注」板块自己管理数据(服务端分页,见 `MyBets` 组件顶部注释);这里只留一个
  // 轻量计数给移动端入口按钮的徽标,和一个版本号 —— 下注/撤单成功后 +1,通知两处
  // `MyBets` 实例(桌面常显 + 移动抽屉)各自重新从第一页拉起。
  const [pendingCount, setPendingCount] = useState(0);
  const [betsVersion, setBetsVersion] = useState(0);
  const [balance, setBalance] = useState<string>('0');
  const [tab, setTab] = useState('tema');
  const [unit, setUnit] = useState<number>(10); // 每单/每项金额(元):固定玩法套到每个已选项,组合玩法用作每单金额
  const [picks, setPicks] = useState<Record<string, number>>({}); // `${play}|${key}` → 该项金额(元);>0 即选中(每项=一张投注单)
  const [pos, setPos] = useState(1); // 正码特位置
  const [combo, setCombo] = useState<{ sub: string; kind: 'LX' | 'LW'; n: number; nums: Set<number>; zs: Set<string>; tails: Set<number> }>({ sub: '2ALL', kind: 'LX', n: 1, nums: new Set(), zs: new Set(), tails: new Set() });
  // 倒计时的「此刻」。**初值必须是 0,不能是 `Date.now()`** —— 本页是服务端直出的,
  // `Date.now()` 服务端与浏览器各取一次、两个值必然不同。今天它碰巧不炸(首渲染
  // `draw` 还是 undefined,`remain` 被 `Math.max(0, …)` 夹成 0,两边都显示 00:00:00),
  // 但那是**下游恰好把差异吃掉了**,不是这里写对了 —— 哪天首屏数据改成服务端直出,
  // 倒计时就会变成一处水合失败,而改动处看不出任何关系。真实时刻由下面的 effect 立刻补上。
  const [now, setNow] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ t: 'ok' | 'err'; m: string } | null>(null);
  const [history, setHistory] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  // 注单栏面额面板两段式展开(移动端)。
  // ⚠️ 走势/近期开奖/我的投注**原来收在底部抽屉里**,2026-09-23 按设计稿改成页面内平铺,
  // 那三档状态随之退役 —— 别再加回来:抽屉与平铺并存就是同一块内容两个入口。
  const [dockFold, setDockFold] = useState(false); // 注单坞收成药丸(纯展示状态)
  const siteTime = useSiteTime();
  // 移动端玩法横条:切玩法后把选中项滚进视野(十二个玩法一行放不下)。
  // **用 scrollLeft 不用 scrollIntoView** —— 后者会把整页也一起推走(设计稿脚本里同一条)。
  const playsRowRef = useRef<HTMLDivElement | null>(null);
  // 坞是 fixed 的,页面最后一块内容会被它压住。**按实测高度留净空,不写经验值** ——
  // 坞有「面额面板展开 / 收起」两种高度,写死一个数必然有一种状态不对。
  const dockRef = useRef<HTMLDivElement | null>(null);
  const [dockH, setDockH] = useState(0);

  const load = useCallback(async () => {
    const [d, p, w] = await Promise.all([
      fetch('/api/lottery/draws').then((r) => r.json()),
      // **只要「待开奖」这一个数,不要行数据**(`limit=0` 让接口跳过 findMany,只做 count)——
      // 这是移动端「我的投注」入口按钮上的徽标,不该为了一个数字把整批投注都拉下来。
      // 「我的投注」板块本身的数据由 `MyBets` 组件自己管理(服务端分页,见该组件注释)。
      fetch('/api/lottery/bets?status=PENDING&limit=0', { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
      fetch('/api/wallet', { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
    ]);
    if (d.ok) setData(d.data);
    if (p?.ok) setPendingCount(p.data.total);
    if (w?.ok) setBalance(w.data.balanceCents ?? w.data.balance ?? '0');
  }, []);
  useEffect(() => { load(); }, [load]);
  // 挂载即先补一次真实时刻(别等第一次 tick):初值 0 的那一拍里若 `data` 已到,
  // `remain` 会算成 `closeAt - 0`(约五十多年),倒计时会闪一个荒唐的数字再跳回正常。
  useEffect(() => { setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { const h = () => load(); window.addEventListener('wallet:changed', h); return () => window.removeEventListener('wallet:changed', h); }, [load]);
  // 玩法横条:把选中那一项滚进视野。十二个玩法一行放不下,靠右的几个默认在屏幕外,
  // 玩家再进来会以为自己没选中。**用 scrollLeft 不用 scrollIntoView** —— 后者会把整页一起推走。
  useEffect(() => {
    const row = playsRowRef.current;
    const active = row?.querySelector<HTMLElement>('[data-active="true"]');
    if (row && active) row.scrollLeft = Math.max(0, active.offsetLeft - 14);
  }, [tab]);

  const cfg = data?.config;
  const draw = data?.currentDraw;
  // 在卖 / 已封盘待开奖 / 即将开盘 / 暂无下期(2026-09-17 PO 定),判定口径在 `lotteryPlayerPhase`。
  const phase = lotteryPlayerPhase({ currentDraw: draw, nextDraw: data?.nextDraw }, now);
  const open = phase.kind === 'open';
  const nextDraw = phase.kind === 'upcoming' || phase.kind === 'closed' ? phase.next : null;
  const openMs = nextDraw ? openInMs(nextDraw, now) : null;

  // 不在卖时自己刷新(PO 4A):开奖结果出来、下一期开盘,玩家停在页面上都要看得到。
  // 标签页在后台时不取,切回来立刻取一次。
  const pollNeeded = !!data?.enabled && shouldPollLottery(phase);
  // 量坞的高度(它自己会随面额面板展开而变高)。ResizeObserver 不回调的环境里,
  // 挂载时那一次同步测量仍然成立 —— 不至于一点净空都没有。
  useEffect(() => {
    const el = dockRef.current;
    if (!el) { setDockH(0); return; }
    const measure = () => setDockH(el.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, dockFold, phase.kind]);
  // 坞的高度同时写给手机客服钮与「演示」按钮(globals.css 的 `--nfgg-dockh`),让它们让到坞上面(设计稿 `--dockh`)。
  // 离开这一页要清掉,否则别的页上这两颗会悬在半空。
  useEffect(() => {
    const root = document.documentElement;
    if (dockH > 0) root.style.setProperty('--nfgg-dockh', `${dockH + 10}px`);
    else root.style.removeProperty('--nfgg-dockh');
    return () => { root.style.removeProperty('--nfgg-dockh'); };
  }, [dockH]);
  useEffect(() => {
    if (!pollNeeded) return;
    const refresh = () => { if (document.visibilityState === 'visible') load().catch(() => { /* 下一轮再取 */ }); };
    const t = setInterval(refresh, LOTTERY_IDLE_POLL_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', refresh); };
  }, [pollNeeded, load]);
  // 两个时刻不等 30 秒那一轮:倒计时归零(封盘)那一秒 · 下一期开盘时间到点那一秒。
  const lastKind = useRef(phase.kind);
  const openingNow = nextDraw !== null && nextDraw.openAt !== null && openMs === null;
  const lastOpeningNow = useRef(openingNow);
  useEffect(() => {
    const closedNow = lastKind.current === 'open' && phase.kind === 'closed';
    const reachedOpenAt = !lastOpeningNow.current && openingNow;
    lastKind.current = phase.kind;
    lastOpeningNow.current = openingNow;
    if (closedNow || reachedOpenAt) load().catch(() => { /* 轮询兜底 */ });
  }, [phase.kind, openingNow, load]);

  const clearPicks = () => { setPicks({}); setCombo((c) => ({ ...c, nums: new Set(), zs: new Set(), tails: new Set() })); };
  const switchTab = (t: string) => { setTab(t); clearPicks(); };
  const pk = (it: Item) => `${it.play}|${it.key}`;
  // 不在卖时投注区只读:面板上挡了点击,这里再挡一次(键盘 / 读屏也点不进去)。
  const setPick = (k: string, v: number) => { if (open) setPicks((p) => ({ ...p, [k]: v })); };
  // 点卡片选中/取消:未选→套用当前每单金额,已选→归零(取消)。
  const toggleItem = (k: string) => { if (open) setPicks((p) => ({ ...p, [k]: (p[k] ?? 0) > 0 ? 0 : unit })); };
  // 改「每单金额」:把所有已选项(金额>0)刷成该额(用户拍板:覆盖单项自定义)。
  // v=0(清空自定义框)只改 unit、不动已选项,避免编辑中途把选择清零。
  const applyAmt = (v: number) => { setUnit(v); if (v > 0) setPicks((p) => Object.fromEntries(Object.entries(p).map(([k, a]) => [k, a > 0 ? v : a]))); };
  const toggleNum = (key: 'nums' | 'tails', v: number) => setCombo((c) => { const n = new Set(c[key]); n.has(v) ? n.delete(v) : n.add(v); return { ...c, [key]: n }; });
  const toggleZ = (z: string) => setCombo((c) => { const n = new Set(c.zs); n.has(z) ? n.delete(z) : n.add(z); return { ...c, zs: n }; });

  const isCombo = COMBO_TABS.has(tab);
  const sections = useMemo(() => (cfg && !isCombo ? tabSections(tab, cfg, pos) : []), [cfg, tab, isCombo, pos]);

  // 已选订单数(betUnits=订单数,非注数)/ 总额 / 预计盈利
  const { betUnits, totalCents, profit } = useMemo(() => {
    if (!cfg) return { betUnits: 0, totalCents: 0, profit: 0 };
    if (tab === 'lianxiaowei') {
      const members = combo.kind === 'LX' ? [...combo.zs] : [...combo.tails].map(String);
      const n = nComb(members.length, combo.n);
      const om = cfg.plays[combo.kind === 'LX' ? 'lianxiao' : 'lianwei']?.odds ?? {};
      let min = 0;
      for (const m of members) { const v = lianOdds(om, combo.kind, combo.n, m); if (v > 0 && (min === 0 || v < min)) min = v; }
      return { betUnits: n, totalCents: Math.round(n * unit * 100), profit: min > 0 ? Math.round(n * unit * 100 * (min / 1000 - 1)) : 0 };
    }
    if (tab === 'lianma') {
      const n = nComb(combo.nums.size, combo.sub === '2ALL' || combo.sub === 'TE2' ? 2 : 3);
      const od = (cfg.plays.lianma?.odds ?? {})[combo.sub === '3OF2' ? '3OF2_2' : combo.sub] ?? 0;
      return { betUnits: n, totalCents: Math.round(n * unit * 100), profit: Math.round(n * unit * 100 * (od / 1000 - 1)) };
    }
    // 固定玩法:每个已选项(金额>0)= 一张投注单,金额即该项金额。订单数=已选项数,总额=Σ各项金额。
    let orders = 0; let cost = 0; let prof = 0;
    for (const s of sections) for (const it of s.items) {
      const a = picks[pk(it)] ?? 0;
      if (a > 0) { orders += 1; cost += a; prof += a * (it.odds / 1000 - 1); }
    }
    return { betUnits: orders, totalCents: Math.round(cost * 100), profit: Math.round(prof * 100) };
  }, [cfg, tab, sections, picks, combo, unit]);

  async function submit() {
    if (!draw || !open || betUnits === 0) return;
    setSubmitting(true); setMsg(null);
    try {
      // 组合玩法:一次一个 play;号码/固定玩法:按投注项归属的 play 分组,每组一次请求
      // (「特码色波」tab 合并了 sebo 与 banbo 两个玩法,可能同时下注)。
      const reqs: { play: string; body: Record<string, unknown> }[] = [];
      if (tab === 'lianma') {
        reqs.push({ play: 'lianma', body: { drawId: draw.id, play: 'lianma', amount: unit, combo: { sub: combo.sub, numbers: [...combo.nums] } } });
      } else if (tab === 'lianxiaowei') {
        const p = combo.kind === 'LX' ? 'lianxiao' : 'lianwei';
        const c = combo.kind === 'LX' ? { n: combo.n, zodiacs: [...combo.zs] } : { n: combo.n, tails: [...combo.tails] };
        reqs.push({ play: p, body: { drawId: draw.id, play: p, amount: unit, combo: c } });
      } else {
        const byPlay = new Map<string, { option: string; amount: number }[]>();
        for (const s of sections) for (const it of s.items) {
          const a = picks[pk(it)] ?? 0;
          if (a > 0) {
            const arr = byPlay.get(it.play) ?? [];
            arr.push({ option: it.key, amount: a }); // 每项金额=该项一张投注单的金额
            byPlay.set(it.play, arr);
          }
        }
        for (const [p, entries] of byPlay) reqs.push({ play: p, body: { drawId: draw.id, play: p, entries } });
      }

      // 下单前按每玩法单注上下限预校验:特码色波 tab 含 sebo+banbo 两个 play,会发两次请求;
      // 若不先整体校验,可能第一个 play 已扣款成功、第二个因限额失败 → 部分提交 + 报错。这里任一越界即整体中止。
      for (const r of reqs) {
        const pc = cfg?.plays[r.play];
        if (!pc) continue;
        const amts = Array.isArray(r.body.entries)
          ? (r.body.entries as { amount: number }[]).map((e) => e.amount)
          : [Number(r.body.amount)];
        const label = PLAY_BY_CODE.get(r.play)?.label ?? r.play;
        for (const a of amts) {
          const c = Math.round(a * 100);
          if (c < pc.minCents) throw new Error(`${label} 单注不低于 ${cents(pc.minCents)}`);
          if (pc.maxCents > 0 && c > pc.maxCents) throw new Error(`${label} 单注不高于 ${cents(pc.maxCents)}`);
        }
      }

      let count = 0; let total = 0;
      for (const r of reqs) {
        const j = await fetch('/api/lottery/bet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(r.body) }).then((x) => x.json());
        if (!j.ok) throw new Error(j.error);
        count += j.data.count; total += Number(j.data.totalCents);
      }
      setMsg({ t: 'ok', m: `投注成功:${count} 项 ${cents(total)}` });
      clearPicks();
      window.dispatchEvent(new Event('wallet:changed'));
      load();
      // 新下的注要出现在「我的投注」第一页顶部 —— 通知两处 `MyBets` 实例重新从头拉起。
      setBetsVersion((v) => v + 1);
      // 投注成功后把刚下的注滚进视野。**不再按屏宽用 JS 分岔**:目标元素本身是 `lg:hidden` 的,
      // 桌面上它 `display:none`,滚过去是空操作 —— 让 CSS 决定,比在运行时量一次屏宽可靠
      //(挂载时量一次的判定会在窗口拉宽后静默失效,本仓库栽过)。
      // 平滑滚动属于动效,要跟着 `prefers-reduced-motion` 关掉。
      const smooth = typeof window !== 'undefined' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      document.getElementById('my-bets-m')?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    } catch (e) { setMsg({ t: 'err', m: e instanceof Error ? e.message : '投注失败' }); }
    finally { setSubmitting(false); }
  }
  // **不再在这里重拉「我的投注」**(2026-09-15):板块自己管理分页数据,父组件只需要
  // 告诉它"这一条记录状态变了、该刷新了"——返回是否成功,`MyBets` 据此决定要不要重拉当前页。
  async function cancel(id: string): Promise<boolean> {
    const j = await fetch(`/api/lottery/bets/${id}/cancel`, { method: 'POST' }).then((r) => r.json());
    if (!j.ok) { setMsg({ t: 'err', m: j.error }); return false; }
    setMsg({ t: 'ok', m: '已撤单退款' });
    window.dispatchEvent(new Event('wallet:changed')); load();
    return true;
  }

  // ⚠️ 页面主标题(h1)必须在**三种状态**里都有:加载中 / 未开放 / 可投注。
  // 只写在「可投注」分支里的话,租户没开六合彩时整页没有 h1 —— 读屏软件播报不出这是哪一页
  // (2026-07-26 阶段 5 走查实测:test1 未开放,页面 h1 为空)。
  // 电脑端(≥1024px,PRD 2026-09-23-pc-nfgg-desktop §3.2-11):三种状态各有一份照原型画的版面,
  // 手机那一份原样保留、只多挂一个 `lg:hidden`(手机上不生效)。
  if (!data) return (<>
    <div className="p-6 lg:hidden">
      <h1 className="sr-only">香港六合彩</h1>
      <div className="au-skel" style={{ height: 200, borderRadius: 20 }} />
    </div>
    <div className="hidden lg:block"><LotteryDesktopLoading /></div>
  </>);
  if (!data.enabled) return (<>
    <div className="mx-auto max-w-2xl p-6 lg:hidden">
      <div className="glass rounded-3xl p-10 text-center">
        <TrophyOutlined style={{ fontSize: 40, color: 'var(--au-tag)' }} />
        <h1 className="mt-3 text-lg font-semibold">六合彩暂未开放</h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--au-sub)' }}>敬请期待</p>
      </div>
    </div>
    <div className="hidden lg:block"><LotteryDesktopUnopened /></div>
  </>);

  const insufficient = totalCents > Number(balance);
  const visibleTabs = TABS.filter((t) => t.plays.some((p) => cfg?.plays[p]?.enabled));

  // 电脑端注单栏底部那颗主按钮(原型 `.dock .go` / `.go.insuf` / `.go-closed`)。
  // 按钮的判定(能不能投 / 余额够不够 / 提交中)留在这里,与手机那颗读同一组状态;
  // 余额不足走游戏内充值弹窗(`openWallet`),不跳页 —— 玩家已经勾好的注单不能丢。
  const submitBtn = (
    phase.kind !== 'open' ? <div className="pc-go-closed">{lockedBetLabel(phase.kind)}{phase.kind === 'closed' ? ' · 等待开奖' : ''}</div>
      : insufficient ? <button type="button" className="pc-go pc-insuf" onClick={() => openWallet('deposit')}>余额不足 · 去充值</button>
      : <button type="button" className="pc-go" disabled={betUnits === 0 || submitting} onClick={submit}>{submitting ? '提交中…' : '立即投注'}</button>
  );

  const fam = TAB_FAM[tab] ?? 'special';
  const limPlay = cfg ? TABS.find((t) => t.code === tab)?.plays.map((p) => cfg.plays[p]).find((pc) => pc?.enabled) : undefined;

  return (<>
    <div className="w-full lg:hidden nfgg-lo-page">
      {/* 页头(2026-09-23 NFGG H5 设计稿 `headHtml`):返回 · 标题 + 一行说明 · 右侧余额。
          玩法规则入口挪到「我的投注」那一行的右端(设计稿同款);租户没配规则时不渲染(D-163)。 */}
      <div className="nfgg-lo-head">
        <button type="button" className="back" onClick={() => router.back()} aria-label="返回"><LeftOutlined /></button>
        <div className="m">
          <h1>香港六合彩</h1>
          <div className="sub">投注池 · 定时开奖 · 站点时间 {siteTime.tzLabel}</div>
        </div>
        <div className="gw"><span className="k">余额</span><b>{cents(balance)}</b></div>
      </div>

      {/* 期次卡(设计稿 `issueHtml`):四个阶段整块换形态,不是加横幅。 */}
      <NfggIssueCard phase={phase} openMs={openMs} pendingCount={pendingCount}
        pendingResult={data.pendingResult ?? null} last={data.recent?.[0] ?? null} />

      {/* 暂无下期(PO 2A):投注区整块不渲染 —— 没有下一期就没有真实赔率。 */}
      {phase.kind !== 'idle' && (<>
        <section className="nfgg-lo-card glass">
          {/* 玩法:顶部横滑条,按「特码族 / 正码族 / 组合族」用竖线隔开(设计稿 `playsHtml`)。
              ⚠️ 选中项要**滚进视野**,用 `scrollLeft` 不用 `scrollIntoView`(后者会把整页推走)。 */}
          <div className="nfgg-lottery-plays nfgg-lo-plays" ref={playsRowRef} role="tablist" aria-label="玩法">
            {visibleTabs.map((t, i) => (
              <Fragment key={t.code}>
                {i > 0 && TAB_FAM[t.code] !== TAB_FAM[visibleTabs[i - 1].code] && <span className="fsep" aria-hidden />}
                <button type="button" role="tab" aria-selected={tab === t.code} data-active={tab === t.code}
                  data-play={t.code} onClick={() => switchTab(t.code)}>{t.label}</button>
              </Fragment>
            ))}
          </div>
          <p className="nfgg-lo-famhint"><b>{FAM_LABEL[fam]}</b> —— {FAM_WHY[fam]}。三族的判据完全不同，所以标签条上用竖线隔开。</p>

          {/* 不在卖:赔率照常看(已封盘看本期、即将开盘看下一期的),但不能点选(2026-09-17 PO 定) */}
          <div className="nfgg-lo-body" aria-disabled={!open || undefined}
            style={open ? undefined : { pointerEvents: 'none', opacity: 0.55 }}>
            {cfg && tab === 'zhengmate' && (
              <div className="nfgg-lo-posbar">
                {[1, 2, 3, 4, 5, 6].map((p) => (
                  <button key={p} type="button" data-active={pos === p}
                    onClick={() => { setPos(p); setPicks({}); }}>正{'一二三四五六'[p - 1]}</button>
                ))}
              </div>
            )}

            {cfg && !isCombo && sections.map((s, si) => (
              <div key={si} className={si > 0 ? 'mt-4' : ''}>
                {s.title && <div className="nfgg-lo-subt">{s.title}</div>}
                {/* 电脑端的盘面在 `LotteryDesktop`(2026-09-23 PC 原型),读的是**同一份 `sections`** ——
                    各生成一份的形态是「一端少一个选项」。 */}
                <div className="nfgg-lo-grid lg:hidden" style={{ '--lo-c': s.cols ?? 4 } as React.CSSProperties}>
                  {s.items.map((it) => (
                    <NfggCell key={pk(it)} item={it} on={(picks[pk(it)] ?? 0) > 0} onToggle={() => toggleItem(pk(it))} />
                  ))}
                </div>
              </div>
            ))}

            {cfg && tab === 'lianma' && (
              <ComboLianma cfg={cfg} combo={combo} setCombo={setCombo} toggleNum={toggleNum} />
            )}
            {cfg && tab === 'lianxiaowei' && (
              <ComboLianXiaoWei cfg={cfg} combo={combo} setCombo={setCombo} toggleNum={toggleNum} toggleZ={toggleZ} />
            )}
          </div>
        </section>

        {/* 注单坞(设计稿 `dockHtml` / `pillHtml`):浮在底部导航之上的玻璃面板,可收成一颗「投注」药丸。
            收起只是看号码盘,不是把钱藏起来 —— 有注时药丸上挂合计金额。
            位置读 `--au-tabbar-b + --au-tabbar-h`(底栏几何的单源),不写经验值;高度实测后给页面留净空。 */}
        <div ref={dockRef} className="nfgg-lottery-dock nfgg-lo-dock" data-folded={dockFold}>
          {dockFold ? (
            <button type="button" className="dpill" onClick={() => setDockFold(false)} aria-label="展开注单栏">
              投注{betUnits > 0 && totalCents > 0 && <span className="amtk">{cents(totalCents)}</span>}
              <span className="cv" aria-hidden><RightOutlined /></span>
            </button>
          ) : (
            <div className="dpanel">
              <button type="button" className="grab" onClick={() => setDockFold(true)} aria-label="收起注单栏" />
              <div className="l1">
                <span className="amtw">
                  <input className="amt2" type="number" inputMode="decimal" min={0} value={unit || ''} placeholder="0.00"
                    aria-label={isCombo ? '每组合金额' : '每单金额'} autoComplete="off"
                    onChange={(e) => applyAmt(Math.max(0, Number(e.target.value) || 0))} />
                  {unit > 0 && <button type="button" className="xin" onClick={() => applyAmt(0)} aria-label="清空金额"><NfggCloseOutlined /></button>}
                </span>
                {[10, 50, 100].map((q) => (
                  <button key={q} type="button" className="q" data-active={unit === q} onClick={() => applyAmt(q)}>{q}</button>
                ))}
                <button type="button" className="fd" onClick={() => setDockFold(true)} aria-label="收起注单栏"><RightOutlined /></button>
              </div>
              <div className="l2">
                <span className="cnt">{betUnits}</span>
                <span className="cntk">注 × {formatUsd(unit)}<b>{cents(totalCents)}</b></span>
                {betUnits > 0 && <button type="button" className="clr" onClick={clearPicks}>清空</button>}
                {profit > 0 && <span className="win"><span>预计盈利</span><b>{cents(profit)}</b></span>}
              </div>
              {limPlay && (
                <div className="lim">单注 {cents(limPlay.minCents)}{limPlay.maxCents > 0 ? `–${cents(limPlay.maxCents)}` : ' 起'}</div>
              )}
              {msg && <div className="msg" data-t={msg.t}>{msg.m}</div>}
              {phase.kind !== 'open' ? (
                <button type="button" className="go" data-off="true" disabled>
                  <span className="s1">{lockedBetLabel(phase.kind)}</span>
                </button>
              ) : insufficient ? (
                <button type="button" className="go" onClick={() => openWallet('deposit')}>
                  <span className="s1">余额不足 · 去充值</span>
                </button>
              ) : (
                <button type="button" className="go" data-off={betUnits === 0 || submitting} disabled={betUnits === 0 || submitting} onClick={submit}>
                  <span className="s1">{submitting ? '提交中…' : betUnits > 0 ? `确认投注 ${cents(totalCents)}` : '请选择投注项'}</span>
                  {!submitting && betUnits > 0 && <span className="s2">{betUnits} 张单 · 同选项重复提交取末次金额</span>}
                </button>
              )}
            </div>
          )}
        </div>
      </>)}

      {/* 移动端:路单 / 近期开奖 / 我的投注**顺序平铺**(2026-09-23 NFGG 设计稿 `pageHtml`)。
          ⚠️ 用的是与桌面**同一个组件**(`SideBoard` / `MyBets` 的 `bare` 档)——
          各写一份的形态是「手机上撤单能点、桌面上不能」,而两处代码单看都对。 */}
      <div className="mt-4 flex flex-col gap-4 lg:hidden">
        <SideBoard recent={data.recent ?? []} bare />
        <div id="my-bets-m" className="scroll-mt-20">
          <MyBets onCancel={cancel} refreshKey={betsVersion} bare pendingCount={pendingCount}
            onRules={data.hasRules ? () => setRulesOpen(true) : undefined} />
        </div>
        <p className="nfgg-lo-tzfoot"><NfggClockOutlined aria-hidden /><span>开奖日与封盘时刻原样显示，不按你的设备时区再换算 · 所有时间按<b>站点时间 {siteTime.tzLabel}</b>显示，不随你的设备时区变</span></p>
      </div>

      <Modal open={history} onClose={() => setHistory(false)} title="历史开奖" maxWidth="max-w-2xl" sheet>
        {data.recent && data.recent.length > 0 ? (
          <div className="flex flex-col gap-2">
            {data.recent.map((d) => (
              <div key={d.issue} className="rounded-xl px-2.5 py-2" style={{ background: 'var(--au-chip)' }}>
                <div className="font-mono text-xs mb-1 flex items-center gap-2" style={{ color: 'var(--au-sub)' }}>
                  <span>{d.issue}</span><span>{d.drawDate}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {d.normals.map((n) => <ResultBall key={n} n={n} zodiacYear={d.zodiacYear} wuxing={d.wuxing} />)}
                  <span style={{ color: 'var(--au-sub)' }}>+</span>
                  <ResultBall n={d.special} zodiacYear={d.zodiacYear} wuxing={d.wuxing} special />
                </div>
              </div>
            ))}
          </div>
        ) : <div className="py-8 text-center text-sm" style={{ color: 'var(--au-sub)' }}>暂无开奖记录</div>}
      </Modal>
      {/* 坞的占位:坞不在文档流里,最后一块内容会被它压住(设计稿 `dockpad` 同理)。
          高度取实测值,坞不渲染时为 0。 */}
      <div className="lg:hidden" style={{ height: dockH }} aria-hidden />
      {data.hasRules && <RulesSheet open={rulesOpen} onClose={() => setRulesOpen(false)} />}
    </div>

    {/* 电脑端(≥1024px):照 NFGG PC 原型(PRD 2026-09-23-pc-nfgg-desktop §3.2-11)。
        **只换展示层**:状态、投注、撤单、倒计时全用上面同一组 —— 这里只把它们递进去。
        「我的投注」与走势仍是同一个 `MyBets` / `SideBoard`(完整档),手机那两个是 `bare` 档。 */}
    <div className="hidden lg:block">
      <LotteryDesktop
        data={data} cfg={cfg} phase={phase} openMs={openMs} open={open} pendingCount={pendingCount}
        tabs={visibleTabs} tab={tab} onTab={switchTab}
        sections={sections} picks={picks} onToggle={toggleItem} onAmount={setPick}
        pos={pos} onPos={(p) => { setPos(p); setPicks({}); }}
        combo={combo} setCombo={setCombo} toggleNum={toggleNum} toggleZ={toggleZ} lianTiers={LIAN_TIERS} lianmaSubs={LIANMA_SUBS}
        unit={unit} onUnit={applyAmt} betUnits={betUnits} totalCents={totalCents} profit={profit}
        onClear={clearPicks} balance={balance} msg={msg} submitBtn={submitBtn}
        onBack={() => router.back()} onRules={() => setRulesOpen(true)} onDeposit={() => openWallet('deposit')}
        board={(onHistory) => <SideBoard recent={data.recent ?? []} onHistory={onHistory} />}
        myBets={<MyBets onCancel={cancel} refreshKey={betsVersion} />}
      />
    </div>
  </>);
}

// 玩法规则弹层(T16):移动端底部抽屉 / 桌面居中。原文**每次点开才取**(首屏接口只带 `hasRules`),
// 所以运营刚改完规则,玩家再点一次看到的就是新的。三态:加载中 / 失败(可重试)/ 空(点开前刚被清空)。
function RulesSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [state, setState] = useState<{ t: 'loading' } | { t: 'error'; m: string } | { t: 'ok'; content: string | null }>({ t: 'loading' });
  const fetchRules = useCallback(async () => {
    setState({ t: 'loading' });
    try {
      const j = await fetch('/api/lottery/rules', { cache: 'no-store' }).then((r) => r.json());
      if (!j.ok) throw new Error(j.error);
      setState({ t: 'ok', content: j.data.content });
    } catch (e) {
      // 断网时浏览器抛的是 TypeError「Failed to fetch」—— 那句英文不给玩家看;接口给的业务原因照原样透出。
      setState({ t: 'error', m: e instanceof Error && !(e instanceof TypeError) ? e.message : '网络不稳定,请检查网络后重试' });
    }
  }, []);
  useEffect(() => { if (open) void fetchRules(); }, [open, fetchRules]);
  return (
    <Modal open={open} onClose={onClose} title="玩法规则" maxWidth="max-w-2xl" panelClass="pc-lmodal pc-lwide" sheet>
      {state.t === 'loading' ? (
        <div className="flex flex-col gap-2.5" aria-busy="true" aria-label="玩法规则加载中">
          <div className="au-skel" style={{ height: 20, width: '40%', borderRadius: 8 }} />
          <div className="au-skel" style={{ height: 14, borderRadius: 6 }} />
          <div className="au-skel" style={{ height: 14, width: '85%', borderRadius: 6 }} />
          <div className="au-skel" style={{ height: 14, width: '70%', borderRadius: 6 }} />
        </div>
      ) : state.t === 'error' ? (
        <div className="py-8 text-center text-sm" role="alert">
          <p style={{ color: 'var(--au-sub)' }}>玩法规则加载失败:{state.m}</p>
          <button type="button" className="au-ghost mt-3" onClick={() => void fetchRules()}>重试</button>
        </div>
      ) : state.content ? (
        <LotteryRuleMarkdown source={state.content} className="au-prose" />
      ) : <div className="py-8 text-center text-sm" style={{ color: 'var(--au-sub)' }}>本站暂未提供玩法规则</div>}
    </Modal>
  );
}

// 号码 + 「生肖/五行」(开奖展示用,2026-09-14 PO 定格式,如马年 11 = 猴/火)。
// 两样都按**这一期自己的**年份:生肖用 `zodiacYear`,五行用这一期的五行号码表 `wuxing`。
// 查不到五行(那一年没配)时占位「—」,不整段省掉 —— 否则同一行里有的球两个字、有的三个字。
function ResultBall({ n, zodiacYear, wuxing, special }: { n: number; zodiacYear: string; wuxing: Record<string, number[]> | null; special?: boolean }) {
  const wx = wuxingOfNumber(n, wuxing);
  return (
    <span className="flex flex-col items-center gap-0.5 shrink-0" style={{ width: 30 }}>
      <Ball n={n} small />
      <span className="text-xs leading-none whitespace-nowrap" style={{ color: special ? 'var(--au-tag)' : 'var(--au-sub)' }}>
        {ZODIAC_LABEL[zodiacOfClient(n, zodiacYear)]}/{wx ? WUXING_LABEL[wx] : '—'}
      </span>
    </span>
  );
}

// ── 右栏:路单图 + 近期开奖 ───────────────────────────────────────────────
// zodiacYear = 这一期**自己的**生肖年(接口按期次快照给);生肖标签与家野肖一律按它,不按当前期的年份。
// `drawDate` = 这一期的开奖日期(`YYYY-MM-DD`,香港时间 UTC+8 的日历日,2026-09-12 T21)。
// 服务端已对存量空值兜底,**这里原样显示、不按玩家所在时区再换算一次**。
// `wuxing` = 这一期自己那一年的五行号码表(null = 这一期拿不到五行,号码下面占位「—」)。
export type Recent = { issue: string; normals: number[]; special: number; settledAt: string; drawDate: string; zodiacYear: string; wuxing: Record<string, number[]> | null };

// ── 走势:路单 + 近期开奖 ────────────────────────────────────────────────
// 路单珠子的两种阵营(A/B)固定用红/蓝 —— 是图表语义(对标彩票站),不随昼夜变,同游戏封面渐变;颜色写在 globals.css 的手机块。
function SideBoard({ recent, bare, onHistory }: {
  recent: Recent[]; bare?: boolean;
  /** 电脑端那张卡的「查看更多历史开奖」(完整档才用)。 */
  onHistory?: () => void;
}) {
  // 手机「近期开奖」先摆 5 期,点「看更早的开奖」每次多 5 期(设计稿 `recentHtml`;数据是首屏同一份 `recent`)。
  const [rn, setRn] = useState(5);
  // recent 是按结算时间倒序的,路单要旧→新;每期带自己的生肖年
  const roads = useMemo(() => roadCells([...recent].reverse().map((d) => ({ special: d.special, zodiacYear: d.zodiacYear }))), [recent]);

  if (bare) return (
    // 手机(2026-09-23 NFGG 设计稿 `pageHtml`):路单与近期开奖**上下平铺**,各带一行分区标题,不再是页签。
    <>
      <div className="nfgg-lo-secthd"><h2>路单</h2><i>按特码统计 · 大路式</i></div>
      {recent.length === 0 ? <div className="nfgg-lo-empty">暂无开奖数据</div> : (
        <div className="nfgg-lo-roads">
          <NfggRoad title="大小路" note="49 和局不计" cells={roads.size} />
          <NfggRoad title="单双路" note="49 和局不计" cells={roads.parity} />
          <NfggRoad title="家野肖路" note="按每期自己的生肖年" cells={roads.home} />
        </div>
      )}
      <div id="recent-m" className="nfgg-lo-secthd scroll-mt-20"><h2>近期开奖</h2><i>共 {recent.length} 期</i></div>
      {recent.length === 0 ? <div className="nfgg-lo-empty">暂无开奖记录</div> : (
        <div className="nfgg-lo-recent">
          {recent.slice(0, rn).map((d) => (
            <div key={d.issue} className="rdrow">
              <div className="rh">
                <b>{d.issue}</b><span>开奖 {drawDateLabel(d.drawDate) ?? d.drawDate}</span>
                {/* 开 49:特码两面十项全部和局(`lotteryRules.ts` 同一条) */}
                {d.special === 49 && <span className="st7" data-s="DRAWN">49 · 十项和局</span>}
                <span className="d">生肖年 {ZODIAC_LABEL[d.zodiacYear as Zodiac] ?? d.zodiacYear}</span>
              </div>
              <NfggDrawRow d={d} />
            </div>
          ))}
          {rn < recent.length && <button type="button" className="more" onClick={() => setRn((v) => v + 5)}>看更早的开奖</button>}
        </div>
      )}
    </>
  );

  // 电脑端(2026-09-23 PC 原型):主栏里一张「近期开奖 / 路单走势」页签卡。
  // 路单原料仍是上面同一份 `roads`(同一个 `roadCells`)—— 两端各算一份的形态是「两边的路对不上」。
  // 原来那条可左右收展的右栏随原型退役(右栏现在是注单栏)。
  return <LotteryDesktopDraws recent={recent} roads={roads} onHistory={onHistory ?? (() => {})} />;
}

/**
 * 手机路单一条(设计稿 `roadHtml`):大路式排布,**从左往右填(旧 → 新)**,渲染后把滚动推到最右 ——
 * 最新那一列一定在视野里。用 `scrollLeft` 不用 `scrollIntoView`(后者会把整页推走)。
 */
function NfggRoad({ title, note, cells }: { title: string; note: string; cells: RoadCell[] }) {
  const cols = bigRoad(cells);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => { const g = ref.current; if (g) g.scrollLeft = g.scrollWidth; }, [cells]);
  return (
    <div className="road">
      <div className="rh"><b>{title}</b><span className="tail">{note}</span></div>
      {cols.length === 0 ? <div className="rempty">暂无数据</div> : (
        <div className="roadgrid" ref={ref}>
          {cols.map((col, i) => (
            <div key={i} className="col">
              {col.map((c, r) => <i key={r} data-s={c.side}>{c.label}</i>)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// 状态筛选是固定清单(不从记录派生):没中过奖时也要能选「已中奖」,否则筛选框形同虚设。
// 清单与说法都取 `lotteryBetStatus`(T10)—— 与接口给的 `statusLabel`、后台注单页、AI 客服同一份。
const STATUS_OPTIONS: [string, string][] = LOTTERY_BET_VIEW_KEYS.map((k) => [k, LOTTERY_BET_STATUS_LABEL[k]]);
// 玩法筛选同理(2026-09-15 盘点 A1-08 附带修):原来从当前已加载的注单里 `Set` 派生,
// 玩家某个玩法最近没下过注(或下过但已经被更晚的注单挤出已加载范围)就选不到 ——
// 缺口覆盖全部 12 个玩法代码,不是某几个固定漏。改成与状态筛选同一个固定清单模式。
const PLAY_OPTIONS: [string, string][] = PLAYS.map((p) => [p.code, p.label]);

/** 每页 / 每批条数,与接口默认值同源。 */
const LOTTERY_BETS_PAGE_SIZE = 20;

interface BetsState { items: MyBet[]; total: number; nextOffset: number | null; loading: boolean; error: string | null }
const EMPTY_BETS: BetsState = { items: [], total: 0, nextOffset: 0, loading: true, error: null };

// 投注记录:期数 / 玩法 / 状态 三个筛选 + 列表 —— **服务端分页**(2026-09-15,盘点 A1-08)。
//
// 原来是父组件一次性拉最近 100 条、组件内对已加载数组做前端筛选。玩家看不到
// 第 101 张之后的自己的注单。scaleGuard 那条判据说得很直白:**服务端分页配前端筛选
// 比不改更糟**——它筛的是"当前这一页",而页脚写着「共 N 注」。所以这里连着筛选一起改:
// 组件自己管理分页/加载状态,三个筛选值都作为查询参数发给 `/api/lottery/bets`。
//
// 桌面(≥lg,`!bare`):**表格 + 传统分页**(上一页/下一页,每次替换当前页数据)。
// 移动(`bare`,底部抽屉):**卡片 + 下滑到底自动加载更多**(数据累积追加,IntersectionObserver
// 哨兵驱动;它在某些环境里一次都不回调,所以留了「加载更多」真按钮兜底 —— 与 `PagedGameGrid`
// 同一条纪律)。两端共用同一份 fetch 逻辑,只是「替换」还是「追加」不同。
function MyBets({ onCancel, refreshKey, bare, pendingCount = 0, onRules }: {
  onCancel: (id: string) => Promise<boolean>; refreshKey: number; bare?: boolean;
  /** 手机分区标题上的「待开奖 N」(父组件已有,不另取)。 */
  pendingCount?: number;
  /** 手机分区标题右端的「玩法规则」;租户没配规则时不传,入口不渲染(D-163)。 */
  onRules?: () => void;
}) {
  const [fIssue, setFIssue] = useState('');
  const [fPlay, setFPlay] = useState('');
  const [fStatus, setFStatus] = useState('');
  const [page, setPage] = useState(0); // 仅桌面(!bare)用:当前第几页(0-based)
  // 电脑端撤单二次确认(原型 `#cancelModal`);手机(`bare`)不走这一步,行为不变。
  const [confirm, setConfirm] = useState<{ bet: MyBet; run: () => void } | null>(null);
  const [st, setSt] = useState<BetsState>(EMPTY_BETS);

  // 三个筛选值换了 = 换了一个查询,状态整份重来(与 `PagedGameGrid` 同一模式)。
  const key = JSON.stringify([fIssue, fPlay, fStatus]);
  const keyRef = useRef(key);
  // **请求的时序闸**:玩家连着切筛选时,先发的请求可能后回来 —— 不挡的话列表会闪成
  // 一个更早的筛选结果,而筛选框显示的是新的那个。
  const runRef = useRef(0);

  const fetchPage = useCallback(async (offset: number, append: boolean) => {
    const run = ++runRef.current;
    const forKey = keyRef.current;
    setSt((p) => ({ ...p, loading: true, error: null }));
    try {
      const url = `/api/lottery/bets?offset=${offset}&limit=${LOTTERY_BETS_PAGE_SIZE}`
        + `&issue=${encodeURIComponent(fIssue)}&play=${encodeURIComponent(fPlay)}&status=${encodeURIComponent(fStatus)}`;
      const res = await fetch(url, { cache: 'no-store' });
      const body = await res.json().catch(() => null);
      if (run !== runRef.current || forKey !== keyRef.current) return; // 已被更新的查询取代
      if (!res.ok || !body?.ok) throw new Error(body?.error || '加载失败');
      const data = body.data as { items: MyBet[]; total: number; nextOffset: number | null };
      setSt((p) => (append
        ? { items: [...p.items, ...data.items], total: data.total, nextOffset: data.nextOffset, loading: false, error: null }
        : { items: data.items, total: data.total, nextOffset: data.nextOffset, loading: false, error: null }));
    } catch (e) {
      if (run !== runRef.current || forKey !== keyRef.current) return;
      setSt((p) => ({ ...p, loading: false, error: e instanceof Error ? e.message : '加载失败' }));
    }
  }, [fIssue, fPlay, fStatus]);

  useEffect(() => {
    keyRef.current = key;
    setPage(0);
    void fetchPage(0, false);
  }, [key, fetchPage]);

  // 下注 / 撤单成功后(父组件传下来的版本号 +1):重新从第一页拉起,不清已选的筛选。
  // 首次挂载不重复触发 —— 上面那个 effect 已经在挂载时拉过一次。
  const mountedForRefresh = useRef(false);
  useEffect(() => {
    if (!mountedForRefresh.current) { mountedForRefresh.current = true; return; }
    setPage(0);
    void fetchPage(0, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  // 桌面:翻页(替换当前页)。
  const goPage = (p: number) => {
    const clamped = Math.max(0, p);
    setPage(clamped);
    void fetchPage(clamped * LOTTERY_BETS_PAGE_SIZE, false);
  };
  const totalPages = Math.max(1, Math.ceil(st.total / LOTTERY_BETS_PAGE_SIZE));

  // 移动:加载更多(追加)。**这只是加速,不是唯一入口**——下面还有真按钮兜底。
  const loadMore = useCallback(() => {
    setSt((p) => {
      if (p.loading || p.nextOffset === null) return p;
      void fetchPage(p.nextOffset, true);
      return p;
    });
  }, [fetchPage]);
  const sentinel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!bare) return; // 桌面走传统分页,不装自动加载
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) loadMore(); }, { rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  }, [bare, loadMore]);

  async function handleCancel(id: string) {
    const ok = await onCancel(id);
    if (!ok) return;
    // 撤单会改这一条的状态(有时也会改它是否还落在当前筛选里),简单可靠的做法是
    // 重新从第一页拉起,不去猜"这一条在当前页/当前批的哪个位置"。
    setPage(0);
    void fetchPage(0, false);
  }

  // 期数选项 = 这个玩家**投注过的全部期数**,单独向服务端要(2026-09-17 PO 提)。
  // 原来从当前已加载的这一页派生:更早投过的期选不到,选中一期后其它期也从下拉里消失。
  // 下注 / 撤单后(`refreshKey` 变)重取 —— 新下注的那一期要能马上选到。
  const [issues, setIssues] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    fetch('/api/lottery/bets/issues', { cache: 'no-store' })
      .then((r) => r.json())
      .then((body) => { if (alive && body?.ok) setIssues(body.data.issues as string[]); })
      .catch(() => { /* 取不到就只剩「全部期数」,列表本身不受影响 */ });
    return () => { alive = false; };
  }, [refreshKey]);
  const rows = st.items;
  const optOf = (b: MyBet) => { const pl = PLAY_BY_CODE.get(b.play)?.label ?? b.play; return { pl, opt: b.desc.startsWith(pl) ? b.desc.slice(pl.length).trim() : b.desc }; };

  const inner = (
    <>
      {/* 手机分区标题(设计稿 `betsHtml`):共 N 注是**服务端真总数**,不是当前批条数(scaleGuard 纪律)。 */}
      <div className="nfgg-lo-secthd">
        <h2>我的投注</h2>
        <i>共 {st.total} 注{pendingCount > 0 ? ` · 待开奖 ${pendingCount}` : ''}</i>
        {onRules && <button type="button" onClick={onRules}><NfggDocumentOutlined aria-hidden /> 玩法规则</button>}
      </div>
      {/* 三个筛选**都进请求**(设计稿只画了状态那一组,另外两个是既有能力,不照着砍 —— test/lotteryMobile B③) */}
      <div className="nfgg-lo-flt">
        <select aria-label="期数" value={fIssue} onChange={(e) => setFIssue(e.target.value)}>
          <option value="">全部期数</option>
          {issues.map((i) => <option key={i} value={i}>{i}</option>)}
        </select>
        <select aria-label="玩法" value={fPlay} onChange={(e) => setFPlay(e.target.value)}>
          <option value="">全部玩法</option>
          {PLAY_OPTIONS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select>
        <select aria-label="状态" value={fStatus} onChange={(e) => setFStatus(e.target.value)}>
          <option value="">全部状态</option>
          {STATUS_OPTIONS.map(([s, label]) => <option key={s} value={s}>{label}</option>)}
        </select>
      </div>

      {st.error && (
        <p className="mb-2 text-center text-xs" style={{ color: 'var(--au-down)' }}>{st.error},可以再点一次</p>
      )}

      {rows.length === 0 && !st.loading ? (
        <div className="nfgg-lo-empty">{st.total === 0 && !fIssue && !fPlay && !fStatus ? '暂无投注' : '没有符合筛选条件的投注'}</div>
      ) : (
        <div className="nfgg-lo-bets">
          {rows.map((b) => {
            const { pl, opt } = optOf(b);
            const won = b.statusKey === 'WON';
            return (
              <div key={b.id} className="nfgg-lo-bet glass">
                <div className="b1">
                  <span className="d">{pl} {opt}</span>
                  <span className="a" data-won={won}>{won ? `+${cents(b.payoutCents)}` : cents(b.amountCents)}</span>
                </div>
                <div className="b2">
                  <i className="st7" data-s={b.statusKey}>{b.statusLabel}</i>
                  <span>{b.issue} 期</span>
                  <span>@{oddsX(b.oddsMilli)}</span>
                  {/* 注单号保留(客服查单靠它,`test/supportRoundNo.test.ts` 钉着);设计稿同一位置 */}
                  <span className="rn">{roundNoText(b.roundNo)}</span>
                  {b.roundNo && <CopyButton value={formatRoundNo(b.roundNo)} className="shrink-0" />}
                  {b.canCancel && <button type="button" className="cx" onClick={() => handleCancel(b.id)}>撤单</button>}
                </div>
                {b.statusKey === 'REVERSED' && (
                  <div className="rev">整期冲正：<b>投注与派彩均已撤销</b>。中了奖的派彩被收回，不是退款。</div>
                )}
              </div>
            );
          })}
          {/* 哨兵放在「加载更多」上方:它进视口时按钮还在屏外,玩家多数时候不用点。 */}
          {bare && <div ref={sentinel} aria-hidden className="h-px" />}
          {bare && st.nextOffset !== null && (
            <div className="flex justify-center pt-1">
              <button type="button" className="au-ghost" onClick={loadMore} disabled={st.loading}>
                {st.loading ? '加载中…' : `加载更多(还有 ${st.total - st.items.length} 注)`}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );

  if (bare) return inner;

  // ── 电脑端(2026-09-23 PC 原型 `.lcard.mb`):筛选三个下拉 + 表格 + 传统分页 + 撤单二次确认 ──
  // 取数、筛选、翻页、撤单全是上面同一套(服务端分页,三个筛选都进请求);这里只换画法。
  // 注单号一列原型没有,**保留**:客服查单靠它(`test/supportRoundNo.test.ts` 钉着),拿掉等于砍能力。
  const betCls = (k: string) => (k === 'PENDING' ? 'pc-wait' : k === 'WON' ? 'pc-win' : k === 'LOST' ? 'pc-lose' : 'pc-void');
  // 原型「玩法」一列写的是玩法页签的短名(两面 / 色波 …),「投注项」是整句投注描述。
  const pcPlay = (play: string) => TABS.find((t) => t.plays.includes(play))?.short ?? PLAY_BY_CODE.get(play)?.label ?? play;
  const sel = (value: string, set: (v: string) => void, all: string, opts: [string, string][], label: string) => (
    <div className="pc-lsort">
      <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
        <option value="">{all}</option>
        {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
  return (
    <div id="my-bets" className="pc-lcard pc-mb">
      <div className="pc-mb-hd"><b>我的投注</b><span>待开奖可撤单</span></div>
      <div className="pc-flt">
        <div className="pc-lsort">
          <select aria-label="期数" value={fIssue} onChange={(e) => setFIssue(e.target.value)}>
            <option value="">全部期数</option>
            {issues.map((i) => <option key={i} value={i}>{i}</option>)}
          </select>
        </div>
        {sel(fPlay, setFPlay, '全部玩法', PLAY_OPTIONS, '玩法')}
        {sel(fStatus, setFStatus, '全部状态', STATUS_OPTIONS, '状态')}
      </div>
      {st.error && <p className="pc-mb-err">{st.error},可以再点一次</p>}
      {/* 桌面:表格 + 传统分页 */}
      <table className="pc-tbl">
        <thead>
          <tr>
            <th className="whitespace-nowrap">期数</th>
            <th className="whitespace-nowrap">玩法</th>
            <th>投注项</th>
            <th className="pc-num">投注额</th>
            <th className="whitespace-nowrap">状态 / 派彩</th>
            <th className="whitespace-nowrap">注单号</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={7} className="pc-tbl-empty">
              {st.loading ? '加载中…' : st.total === 0 && !fIssue && !fPlay && !fStatus ? '暂无投注' : '没有符合筛选条件的投注'}
            </td></tr>
          ) : rows.map((b) => {
            return (
              <tr key={b.id}>
                <td className="whitespace-nowrap">{b.issue}</td>
                <td className="whitespace-nowrap">{pcPlay(b.play)}</td>
                <td><PcBetDesc play={b.play} desc={b.desc} /></td>
                <td className="pc-num">{cents(b.amountCents)}</td>
                <td className="whitespace-nowrap">
                  <span className={`pc-lst ${betCls(b.statusKey)}`}>{b.statusLabel}</span>{' '}
                  {b.statusKey === 'WON' && Number(b.payoutCents) > 0
                    ? <small className="pc-payout">+{cents(b.payoutCents)}</small>
                    : b.statusKey === 'PENDING' && <small className="pc-oddsnote">赔率 {oddsX(b.oddsMilli)}</small>}
                </td>
                <td className="whitespace-nowrap">
                  <span className="inline-flex items-center gap-2">
                    <span className="pc-mono" style={{ color: b.roundNo ? 'var(--txt)' : undefined }}>{roundNoText(b.roundNo)}</span>
                    {b.roundNo && <CopyButton value={formatRoundNo(b.roundNo)} />}
                  </span>
                </td>
                <td className="whitespace-nowrap">
                  {b.canCancel && <button type="button" className="pc-cancel" onClick={() => setConfirm({ bet: b, run: () => handleCancel(b.id) })}>撤单</button>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="pc-pager">
        {/* **服务端真总数**,不是当前页的条数(scaleGuard 纪律)。 */}
        <span>共 {st.total} 条 · 第 {page + 1} / {totalPages} 页</span>
        <div className="flex gap-1.5">
          <button type="button" disabled={page <= 0 || st.loading} onClick={() => goPage(page - 1)}>上一页</button>
          <button type="button" disabled={st.nextOffset === null || st.loading} onClick={() => goPage(page + 1)}>下一页</button>
        </div>
      </div>
      {/* 撤单二次确认(原型 `#cancelModal`):确认后走的仍是同一个 `handleCancel`。 */}
      <Modal open={confirm !== null} onClose={() => setConfirm(null)} title="撤单" panelClass="pc-lmodal" hideHeader>
        <h3>撤单</h3>
        <p className="pc-modal-p">撤单后本金退回可用余额,本期不再计入。注单号 <b>{roundNoText(confirm?.bet.roundNo ?? null)}</b></p>
        <div className="pc-modal-acts">
          <button type="button" className="pc-lghost" onClick={() => setConfirm(null)}>取消</button>
          <button type="button" className="pc-lghost pc-danger" onClick={() => { const c = confirm; setConfirm(null); c?.run(); }}>确认撤单</button>
        </div>
      </Modal>
    </div>
  );
}

function StatusTag({ s, label, payout }: { s: string; label: string; payout: string }) {
  const c = s === 'WON' ? 'var(--au-up)' : s === 'LOST' ? 'var(--au-sub)' : s === 'PENDING' ? 'var(--au-tag)' : 'var(--au-down)';
  return <span className="au-cap" style={{ color: c }}>{label}{s === 'WON' && Number(payout) > 0 ? ` +${cents(payout)}` : ''}</span>;
}

function zodiacOfClient(n: number, zodiacYear: string): Zodiac {
  const base = ZODIAC_RING.indexOf(zodiacYear as Zodiac);
  const b = base < 0 ? ZODIAC_RING.indexOf('HORSE') : base;
  return ZODIAC_RING[(((b - (n - 1)) % 12) + 12) % 12];
}

export type ComboState = { sub: string; kind: 'LX' | 'LW'; n: number; nums: Set<number>; zs: Set<string>; tails: Set<number> };

// 连码四个子玩法。手机(`ComboLianma`)与电脑端(`LotteryDesktop`)读同一份。
const LIANMA_SUBS: { k: string; l: string }[] = [{ k: '2ALL', l: '二全中' }, { k: '3OF2', l: '三中二' }, { k: '3ALL', l: '三全中' }, { k: 'TE2', l: '特串' }];

// 连码:选号自动组合(一行 7 个号码)
function ComboLianma({ cfg, combo, setCombo, toggleNum }: {
  cfg: Config; combo: ComboState; setCombo: React.Dispatch<React.SetStateAction<ComboState>>; toggleNum: (k: 'nums' | 'tails', v: number) => void;
}) {
  const o = cfg.plays.lianma?.odds ?? {};
  const subs = LIANMA_SUBS;
  return (
    <div>
      <div className="flex flex-wrap gap-2 mb-3">
        {subs.map((s) => (
          <button key={s.k} className="au-seg" data-active={combo.sub === s.k} data-outline={combo.sub !== s.k}
            onClick={() => setCombo((c) => ({ ...c, sub: s.k, nums: new Set() }))}>{s.l}</button>
        ))}
      </div>
      {/* 手机:NFGG 六列小球(设计稿 `comboHtml` 里的 `.numgrid`);电脑端的号码盘在 `LotteryDesktop`
          (2026-09-23 PC 原型),遍历的是**同一个 `NUMBER_OPTIONS`**,选中态读的也是同一个 `combo.nums`。 */}
      <div className="nfgg-lo-grid lg:hidden" style={{ '--lo-c': 6 } as React.CSSProperties}>
        {NUMBER_OPTIONS.map((k) => {
          const n = parseInt(k, 10);
          return (
            <button key={k} type="button" className="nfgg-lo-nball" data-on={combo.nums.has(n)}
              aria-pressed={combo.nums.has(n)} aria-label={k} onClick={() => toggleNum('nums', n)}>
              <span className="bh"><Ball n={n} /><span className="tick" aria-hidden><NfggCheckOutlined /></span></span>
            </button>
          );
        })}
      </div>
      <p className="au-cap mt-2">选号自动组合,每组合 1 注。{combo.sub === '3OF2' ? `中二 ${oddsX(o['3OF2_2'] ?? 0)} / 中三 ${oddsX(o['3OF2_3'] ?? 0)}` : `赔率 ${oddsX(o[combo.sub] ?? 0)}`}</p>
    </div>
  );
}

// 连肖连尾:10 子档,每选项各自赔率(一行 4 个)
function ComboLianXiaoWei({ cfg, combo, setCombo, toggleNum, toggleZ }: {
  cfg: Config; combo: ComboState; setCombo: React.Dispatch<React.SetStateAction<ComboState>>;
  toggleNum: (k: 'nums' | 'tails', v: number) => void; toggleZ: (z: string) => void;
}) {
  const isLX = combo.kind === 'LX';
  const om = cfg.plays[isLX ? 'lianxiao' : 'lianwei']?.odds ?? {};
  const sel = (m: string) => (isLX ? combo.zs.has(m) : combo.tails.has(parseInt(m, 10)));
  const toggleM = (m: string) => (isLX ? toggleZ(m) : toggleNum('tails', parseInt(m, 10)));
  const members: { key: string; label: string }[] = isLX
    ? ZODIAC_RING.map((z) => ({ key: z, label: ZODIAC_LABEL[z] }))
    : Array.from({ length: 10 }, (_, d) => ({ key: String(d), label: `${d} 尾` }));
  return (
    <div>
      <div className="flex flex-wrap gap-2 mb-3">
        {LIAN_TIERS.map((t) => (
          <button key={t.label} className="au-seg" data-active={combo.kind === t.kind && combo.n === t.n} data-outline={!(combo.kind === t.kind && combo.n === t.n)}
            onClick={() => setCombo((c) => ({ ...c, kind: t.kind, n: t.n, zs: new Set(), tails: new Set() }))}>{t.label}</button>
        ))}
      </div>
      {/* 手机:NFGG 四列选项卡(设计稿 `.zgrid`);电脑端在 `LotteryDesktop`(2026-09-23 PC 原型)。 */}
      <div className="nfgg-lo-grid lg:hidden" style={{ '--lo-c': 4 } as React.CSSProperties}>
        {members.map((m) => (
          <button key={m.key} type="button" className="nfgg-lo-bopt" data-on={sel(m.key)}
            aria-pressed={sel(m.key)} onClick={() => toggleM(m.key)}>
            <span className="hd"><b>{m.label}</b></span>
            <span className="od">{oddsX(lianOdds(om, combo.kind, combo.n, m.key))}</span>
          </button>
        ))}
      </div>
      <p className="au-cap mt-2">选 ≥{combo.n} 个{isLX ? '生肖' : '尾数'}自动组合,每组合 1 注;组合按成员中最低赔率结算。</p>
    </div>
  );
}
