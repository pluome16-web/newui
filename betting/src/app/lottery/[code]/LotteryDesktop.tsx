'use client';
import { useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Modal } from '@/components/ui/Modal';
import { formatUsdCents } from '@/lib/money';
import { drawDateLabel, hms, type lotteryPlayerPhase } from '@/lib/lotteryPlayerPhase';
import {
  PLAY_BY_CODE, colorOf, zodiacOf, isBig, isOdd, lianOdds, bigRoad, formatOddsMilli,
  ZODIAC_LABEL, ZODIAC_RING, WUXING_LABEL, COLOR_LABEL, NUMBER_OPTIONS,
  type Zodiac, type RoadCell, type RoadKind,
} from '@/lib/lotteryRules';
import type { ComboState, Config, Data, Item, Recent, Section } from './LotteryPlay';

/**
 * 六合彩投注页 · **电脑端**(≥1024px)版面 —— 照 NFGG PC 原型
 * `~/Downloads/pc 端修复归档/NFGG-PC-六合彩.html`(PRD 2026-09-23-pc-nfgg-desktop §3.2-11)。
 *
 * **只做展示层**(PO 2026-09-23:逻辑一律不改):
 * · 状态(已选注单 `picks` / 玩法 / 每单金额 / 组合选号)、投注(`submit`)、撤单、阶段与倒计时
 *   全部由 `LotteryPlay` 持有,这里只拿 props 画出来 —— 手机那一份读的是同一组状态;
 * · 盘面原料是同一份 `tabSections` 的产出(`sections`),不在这里另生成选项;
 * · 「我的投注」与走势卡片仍是 `LotteryPlay.tsx` 里的 `MyBets` / `SideBoard`(完整档),由插槽递进来。
 *
 * 版面:主栏(头卡 · 玩法胶囊 + 号码盘 · 近期开奖/路单 · 我的投注)+ 右侧 336px 常驻注单栏(≤1180 收成 300)。
 * 样式全在 `src/styles/pc/lottery.css`(整份包在 `min-width:1024px` 里,类名 `pc-` 前缀)。
 */

type Phase = ReturnType<typeof lotteryPlayerPhase>;
type Tab = { code: string; label: string; short: string; plays: string[] };

const pad = (n: number) => String(n).padStart(2, '0');
const oddsX = formatOddsMilli;
const cents = (v: string | number) => formatUsdCents(v);
const ballCls = (n: number) => { const c = colorOf(n); return c === 'RED' ? 'pc-r' : c === 'BLUE' ? 'pc-b' : 'pc-g'; };

/** 电脑端快捷金额(PO 2026-09-23 第 6 条:电脑端 10 / 50 / 100 / 500;手机那一排不变)。 */
export const PC_QUICK_AMOUNTS = [10, 50, 100, 500] as const;

function PcBall({ n, sm, zodiac }: { n: number; sm?: boolean; zodiac?: string }) {
  return (
    <span className={`pc-lball ${ballCls(n)}${sm ? ' pc-sm' : ''}`}>
      {pad(n)}{zodiac && <i className="pc-z">{zodiac}</i>}
    </span>
  );
}

/**
 * 「我的投注」表格的投注项(原型 `.tbl` 那一列:`特码 <球>` / `三中二 <球><球><球>`):号码类玩法把号码画成小球,
 * 其余照原文。原料是服务端给的同一句 `desc`(`describeBet`),这里只换画法。
 */
const BALL_PLAYS = new Set(['tema', 'zhengma', 'zhengmate', 'lianma']);
export function PcBetDesc({ play, desc }: { play: string; desc: string }) {
  if (!BALL_PLAYS.has(play)) return <>{desc}</>;
  const parts = desc.split(' ');
  const nums = (t: string) => (/^\d{1,2}(,\d{1,2})*$/.test(t) ? t.split(',').map(Number) : null);
  if (!parts.some((t) => { const ns = nums(t); return ns && ns.every((n) => n >= 1 && n <= 49); })) return <>{desc}</>;
  return (
    <>{parts.map((t, i) => {
      const ns = nums(t);
      return ns && ns.every((n) => n >= 1 && n <= 49)
        ? <span key={i}>{ns.map((n, j) => <PcBall key={j} n={n} sm />)}</span>
        : <span key={i}>{t}{i < parts.length - 1 ? ' ' : ''}</span>;
    })}</>
  );
}

// ── 加载中 / 未开放(原型 `.st-loading` / `.st-idle`)──────────────────────────
export function LotteryDesktopLoading() {
  return (
    <div className="pc-lotto"><div className="pc-wrap">
      <h1 className="sr-only">香港六合彩</h1>
      <div className="pc-lskel" />
      <div className="pc-lskel" style={{ height: 420, marginTop: 14 }} />
    </div></div>
  );
}

/** 租户没开六合彩。原型这张卡上还有「查看开奖结果 / 我的投注」两颗按钮 —— 没开就没有开奖与投注数据,不画。 */
export function LotteryDesktopUnopened() {
  return (
    <div className="pc-lotto"><div className="pc-wrap">
      <div className="pc-lcard pc-idle" style={{ maxWidth: 640, margin: '40px auto' }}>
        <div className="pc-eg">🎯</div>
        <h1>六合彩暂未开放</h1>
        <p>敬请期待</p>
      </div>
    </div></div>
  );
}

// ── 近期开奖 / 路单走势卡(由 `SideBoard` 完整档渲染)──────────────────────────
function zsText(d: Recent) {
  const s = d.special;
  const bs = s === 49 ? '和局' : `${isBig(s) ? '大' : '小'}${isOdd(s) ? '单' : '双'}`;
  return `特${ZODIAC_LABEL[zodiacOf(s, d.zodiacYear)]} · ${bs} · ${COLOR_LABEL[colorOf(s)]}`;
}

function HistRow({ d }: { d: Recent }) {
  return (
    <tr>
      <td className="pc-iss">{d.issue}</td>
      <td><div className="pc-balls">{d.normals.map((n) => <PcBall key={n} n={n} sm />)}<span className="pc-sp">+</span><PcBall n={d.special} sm /></div></td>
      <td className="pc-zs">{zsText(d)}</td>
    </tr>
  );
}

/** 原型路单:每条路一张 10 列 × 5 行的小卡(列 = 大路的一列)。只放得下最近 10 列 —— 取**最新**的 10 列。 */
const ROAD_COLS = 10;
const ROAD_ROWS = 5;
function RoadCard({ title, cells }: { title: string; cells: RoadCell[] }) {
  const cols = bigRoad(cells, ROAD_ROWS).slice(-ROAD_COLS);
  const grid: ReactNode[] = [];
  for (let r = 0; r < ROAD_ROWS; r++) for (let c = 0; c < ROAD_COLS; c++) {
    const x = cols[c]?.[r];
    grid.push(<i key={`${r}-${c}`} className={x ? (x.side === 'A' ? 'pc-a' : 'pc-b') : undefined}>{x?.label ?? ''}</i>);
  }
  return <div className="pc-rc"><h5>{title}</h5><div className="pc-cells">{grid}</div></div>;
}

export function LotteryDesktopDraws({ recent, roads, onHistory }: {
  recent: Recent[]; roads: Record<RoadKind, RoadCell[]>; onHistory: () => void;
}) {
  const [tab, setTab] = useState<'recent' | 'road'>('recent');
  return (
    <div className="pc-lcard">
      <div className="pc-rtabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'recent'} className={tab === 'recent' ? 'pc-lon' : undefined} onClick={() => setTab('recent')}>近期开奖</button>
        <button type="button" role="tab" aria-selected={tab === 'road'} className={tab === 'road' ? 'pc-lon' : undefined} onClick={() => setTab('road')}>路单走势</button>
      </div>
      {tab === 'recent' ? (
        <div>
          <table className="pc-hist"><tbody>
            {recent.length === 0
              ? <tr><td className="pc-hist-empty">暂无开奖记录</td></tr>
              : recent.slice(0, 5).map((d) => <HistRow key={d.issue} d={d} />)}
          </tbody></table>
          {recent.length > 0 && <div className="pc-hist-more"><button type="button" onClick={onHistory}>查看更多历史开奖 ›</button></div>}
        </div>
      ) : (
        <div>
          {recent.length === 0 ? <p className="pc-road-empty">暂无开奖数据</p> : (
            <div className="pc-road">
              <RoadCard title="大小路" cells={roads.size} />
              <RoadCard title="单双路" cells={roads.parity} />
              <RoadCard title="家野肖" cells={roads.home} />
            </div>
          )}
          <p className="pc-road-note">按特码统计,旧→新;同结果向下堆叠,变则换列。开 49 为和局,不计入大小/单双路。</p>
        </div>
      )}
    </div>
  );
}

// ── 注单栏里的一行(原型 `.pick`)────────────────────────────────────────────
// 金额框自己留一份草稿:玩家清空框子重打时,不能因为那一拍的 0 把这张注单从栏里删掉。
function PickRow({ title, sub, amount, onAmount, onRemove }: {
  title: string; sub: ReactNode; amount: number; onAmount: (v: number) => void; onRemove: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="pc-pick">
      <div className="pc-pl"><b title={title}>{title}</b><small>{sub}</small></div>
      <input inputMode="decimal" aria-label={`${title} 金额`} value={draft ?? String(amount)}
        onChange={(e) => { const t = e.target.value; setDraft(t); const v = Number(t); if (v > 0) onAmount(v); }}
        onBlur={() => setDraft(null)} />
      <button type="button" className="pc-x" aria-label={`移除 ${title}`} onClick={onRemove}>✕</button>
    </div>
  );
}

export interface LotteryDesktopProps {
  data: Data; cfg: Config | undefined; phase: Phase; openMs: number | null; open: boolean; pendingCount: number;
  tabs: Tab[]; tab: string; onTab: (code: string) => void;
  sections: Section[]; picks: Record<string, number>; onToggle: (k: string) => void; onAmount: (k: string, v: number) => void;
  pos: number; onPos: (p: number) => void;
  combo: ComboState; setCombo: Dispatch<SetStateAction<ComboState>>;
  toggleNum: (k: 'nums' | 'tails', v: number) => void; toggleZ: (z: string) => void;
  lianTiers: { kind: 'LX' | 'LW'; n: number; label: string }[]; lianmaSubs: { k: string; l: string }[];
  unit: number; onUnit: (v: number) => void; betUnits: number; totalCents: number; profit: number;
  onClear: () => void; balance: string; msg: { t: 'ok' | 'err'; m: string } | null; submitBtn: ReactNode;
  onBack: () => void; onRules: () => void; onDeposit: () => void;
  /** 走势卡(`SideBoard` 完整档);参数是本组件的「打开历史开奖」。 */
  board: (onHistory: () => void) => ReactNode;
  /** 「我的投注」(`MyBets` 完整档)。 */
  myBets: ReactNode;
}

export function LotteryDesktop(p: LotteryDesktopProps) {
  const { data, cfg, phase, openMs, open, tab, sections, picks, combo } = p;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const recent = data.recent ?? [];
  const latest = recent[0];
  const pk = (it: Item) => `${it.play}|${it.key}`;

  // 号码 → 生肖(期次快照反推,与手机盘面同一口径:结算判定读的就是它)。
  const zOf = useMemo(() => {
    const m = new Map<number, string>();
    for (const [z, ns] of Object.entries(cfg?.zodiacNumbers ?? {})) for (const n of ns ?? []) m.set(n, ZODIAC_LABEL[z as Zodiac] ?? z);
    return m;
  }, [cfg]);

  const issueText = phase.kind === 'open' || phase.kind === 'closed' ? `第 ${phase.current.issue} 期`
    : phase.kind === 'upcoming' ? `第 ${phase.next.issue} 期` : '暂无在售期次';
  const drawDay = phase.kind === 'open' || phase.kind === 'closed' ? drawDateLabel(phase.current.drawDate)
    : phase.kind === 'upcoming' ? drawDateLabel(phase.next.drawDate) : null;

  // ── 注单栏条目:固定玩法 = 每个已选项一张;组合玩法 = 当前这一组(拆成 N 单)──────────
  const zmtName = `正${'一二三四五六'[p.pos - 1]}特`;
  const fixedPicks = sections.flatMap((s) => s.items).filter((it) => (picks[pk(it)] ?? 0) > 0);
  let comboEntry: { title: string; odds: string } | null = null;
  if (cfg && p.betUnits > 0 && tab === 'lianma') {
    const sub = p.lianmaSubs.find((x) => x.k === combo.sub);
    const o = cfg.plays.lianma?.odds ?? {};
    comboEntry = {
      title: `${sub?.l ?? '连码'} ${[...combo.nums].sort((a, b) => a - b).map(pad).join(' ')}`,
      odds: combo.sub === '3OF2' ? `${oddsX(o['3OF2_2'] ?? 0)} / ${oddsX(o['3OF2_3'] ?? 0)}` : oddsX(o[combo.sub] ?? 0),
    };
  } else if (cfg && p.betUnits > 0 && tab === 'lianxiaowei') {
    const isLX = combo.kind === 'LX';
    const members = isLX ? ZODIAC_RING.filter((z) => combo.zs.has(z)).map((z) => ZODIAC_LABEL[z]) : [...combo.tails].sort((a, b) => a - b).map((t) => `${t}尾`);
    const tier = p.lianTiers.find((t) => t.kind === combo.kind && t.n === combo.n);
    comboEntry = { title: `${tier?.label ?? ''} ${members.join(' ')}`, odds: '按最低赔率' };
  }

  const quickOn = (q: number) => custom === '' && p.unit === q;
  const pickQuick = (q: number) => { setCustom(''); p.onUnit(q); };

  return (
    <div className="pc-lotto"><div className="pc-wrap"><div className="pc-lot-in">
      <div className="min-w-0">
        {/* 头卡:返回 · 期号 · 待开奖 · 玩法规则 · 倒计时 · 最新开奖 · 封盘条 */}
        <div className="pc-lcard">
          <div className="pc-lh">
            <button type="button" className="pc-back" aria-label="返回" onClick={p.onBack}>‹</button>
            <div className="pc-ttl">
              <h1>香港六合彩 <span className="pc-iss">{issueText}</span></h1>
              {drawDay && <small>开奖 {drawDay}</small>}
            </div>
            {p.pendingCount > 0 && <a href="#my-bets" className="pc-pend">你有 <b>{p.pendingCount}</b> 注待开奖 · 查看</a>}
            {data.hasRules && <button type="button" className="pc-rules" onClick={p.onRules}>玩法规则</button>}
            <div className="pc-ph">
              {phase.kind === 'open' ? <><small>距封盘</small><b>{hms(phase.closeInMs)}</b></>
                : phase.kind === 'closed' ? <><small>已封盘</small><b className="pc-closed">等待开奖</b></>
                : phase.kind === 'upcoming' ? <><small>{openMs !== null ? '距开盘' : '下一期'}</small><b>{openMs !== null ? hms(openMs) : '即将开盘'}</b></>
                : <><small>下一期</small><b className="pc-soft">开盘时间待公布</b></>}
            </div>
          </div>
          {(data.pendingResult || latest) && (
            <div className="pc-last">
              <span className="pc-lab">{phase.kind === 'upcoming' || phase.kind === 'idle' ? '最新开奖' : '上期'} <b>{data.pendingResult ? data.pendingResult.issue : latest!.issue}</b></span>
              {data.pendingResult ? <span className="pc-pending">{data.pendingResult.issue} 开奖中,待开奖…</span> : (<>
                <div className="pc-balls">
                  {latest!.normals.map((n) => <PcBall key={n} n={n} zodiac={ZODIAC_LABEL[zodiacOf(n, latest!.zodiacYear)]} />)}
                  <span className="pc-plus">+</span>
                  <PcBall n={latest!.special} zodiac={ZODIAC_LABEL[zodiacOf(latest!.special, latest!.zodiacYear)]} />
                </div>
                <span className="pc-zcap">特{ZODIAC_LABEL[zodiacOf(latest!.special, latest!.zodiacYear)]}</span>
              </>)}
              <button type="button" className="pc-lmore" onClick={() => setHistoryOpen(true)}>查看更多</button>
            </div>
          )}
          {(phase.kind === 'closed' || phase.kind === 'upcoming') && (
            // 不挂 role="status":横幅里有逐秒跳的倒计时,挂了读屏会每秒播报一遍(与手机横幅同一条)。
            <div className="pc-locked">
              <span aria-hidden>🔒</span>
              <div>
                {phase.kind === 'closed' ? <b>第 {phase.current.issue} 期已封盘,等待开奖</b> : <b>第 {phase.next.issue} 期开盘后即可投注</b>}<br />
                <small>{!phase.next ? '下一期开盘时间待公布'
                  : <>下一期 <b>{phase.next.issue}</b> {openMs !== null ? <>距开盘 <b>{hms(openMs)}</b></> : '即将开盘'} · 开盘后投注区会自动出现,不用刷新</>}</small>
              </div>
              <a href="#my-bets" className="pc-btn pc-btn-ghost pc-btn-sm">我的投注</a>
            </div>
          )}
        </div>

        {/* 玩法 + 投注面板(不在卖:赔率照常看,但点不进去 —— 处理函数那边也挡着) */}
        {phase.kind === 'idle' ? (
          <div className="pc-lcard pc-idle">
            <div className="pc-eg">🎯</div>
            <div className="pc-idle-t">本期已开奖,下一期开盘时间待公布</div>
            <p>开盘后投注区会自动出现,不用刷新</p>
            <div className="pc-idle-acts">
              <button type="button" className="pc-lghost" onClick={() => setHistoryOpen(true)}>查看开奖结果</button>
              <a href="#my-bets" className="pc-lghost">我的投注</a>
            </div>
          </div>
        ) : (
          <div className={`pc-lcard${open ? '' : ' pc-lot-off'}`} aria-disabled={!open || undefined}>
            <div className="pc-plays">
              {p.tabs.map((t) => (
                <button key={t.code} type="button" className={`pc-lchip${tab === t.code ? ' pc-lon' : ''}`} aria-pressed={tab === t.code} onClick={() => p.onTab(t.code)}>{t.short}</button>
              ))}
            </div>
            {cfg && <Board {...p} zOf={zOf} zmtName={zmtName} />}
          </div>
        )}

        {p.board(() => setHistoryOpen(true))}
        {p.myBets}
      </div>

      {/* 注单栏(右栏 336 常驻,sticky) */}
      <aside className="pc-ldock" aria-label="注单">
        <div className="pc-ldh">
          <b>注单</b><small>已选 {p.betUnits} 单</small>
          <button type="button" className="pc-clr" onClick={p.onClear}>清空已选</button>
        </div>
        <div className="pc-dl">
          {fixedPicks.length === 0 && !comboEntry ? (
            <div className="pc-de"><div className="pc-eg">🎫</div>点左侧号码或选项加入注单<br />每项 = 一张投注单</div>
          ) : comboEntry ? (
            <PickRow title={comboEntry.title} amount={p.unit} onAmount={p.onUnit} onRemove={p.onClear}
              sub={<>赔率 <span className="pc-odd">{comboEntry.odds}</span> · {p.betUnits} 单 × </>} />
          ) : fixedPicks.map((it) => {
            const k = pk(it);
            const name = it.play === 'zhengmate' ? zmtName : (PLAY_BY_CODE.get(it.play)?.label ?? it.play);
            return (
              <PickRow key={k} title={`${name} ${it.ball !== undefined ? `${pad(it.ball)}${zOf.get(it.ball) ?? ''}` : (it.text ?? '')}`}
                amount={picks[k] ?? 0} onAmount={(v) => p.onAmount(k, v)} onRemove={() => p.onAmount(k, 0)}
                sub={<>赔率 <span className="pc-odd">{oddsX(it.odds)}</span> · 每单 </>} />
            );
          })}
        </div>
        <div className="pc-df">
          <div className="pc-sum"><span>每单金额</span><span className="pc-lhint">自定义可逐单改</span></div>
          <div className="pc-amts">
            {PC_QUICK_AMOUNTS.map((q) => <button key={q} type="button" className={quickOn(q) ? 'pc-lon' : undefined} onClick={() => pickQuick(q)}>{q}</button>)}
            <input inputMode="decimal" placeholder="自定义" aria-label="自定义每单金额" value={custom}
              onChange={(e) => { setCustom(e.target.value); p.onUnit(Math.max(0, Number(e.target.value) || 0)); }} />
          </div>
          <div className="pc-sum"><span>已选 <b>{p.betUnits}</b> 单 · 共</span><b>{cents(p.totalCents)}</b></div>
          <div className="pc-win"><small>最高可赢 · 预计盈利</small><b>{cents(Math.max(0, p.profit))}</b></div>
          {p.submitBtn}
          {p.msg && <div className={`pc-msg ${p.msg.t === 'ok' ? 'pc-ok' : 'pc-err'}`} role="status">{p.msg.m}</div>}
          <div className="pc-bal">余额 <b>{cents(p.balance)}</b> · <button type="button" onClick={p.onDeposit}>充值</button></div>
        </div>
      </aside>

      {/* 原型 `.modal .mc.wide`:标题在面板里、底部一颗「收起」,没有右上角 ✕(Esc / 点遮罩仍可关)。 */}
      <Modal open={historyOpen} onClose={() => setHistoryOpen(false)} title="历史开奖" maxWidth="max-w-[720px]" panelClass="pc-lmodal pc-lwide" hideHeader>
        <h3>历史开奖</h3>
        <table className="pc-hist"><tbody>
          {recent.length === 0 ? <tr><td className="pc-hist-empty">暂无开奖记录</td></tr> : recent.map((d) => <HistRow key={d.issue} d={d} />)}
        </tbody></table>
        <div className="pc-modal-acts"><button type="button" className="pc-lghost" onClick={() => setHistoryOpen(false)}>收起</button></div>
      </Modal>
    </div></div></div>
  );
}

/**
 * 电脑端号码盘的分组:原型把「两面」拆成三小节(两面 4 列 · 两面组合 4 列无标题 · 家野肖 2 列),
 * 手机那一份是一整节。这里只把同一份 `sections` 的条目按键重新分组,选项、赔率、顺序都不动。
 */
type PcSection = Section & { pcTitle?: string; pcCols?: number };
const LIANGMIAN_GROUPS: { keys: string[]; title: string; cols: number }[] = [
  { keys: ['BIG', 'SMALL', 'ODD', 'EVEN'], title: '特码两面', cols: 4 },
  { keys: ['BIG_ODD', 'BIG_EVEN', 'SMALL_ODD', 'SMALL_EVEN'], title: '', cols: 4 },
  { keys: ['HOME', 'WILD'], title: '家野肖', cols: 2 },
];
function pcSections(sections: Section[]): PcSection[] {
  return sections.flatMap((s): PcSection[] => {
    if (s.title || !s.items.length || !s.items.every((it) => it.play === 'liangmian')) return [s];
    const used = new Set<string>();
    const out: PcSection[] = LIANGMIAN_GROUPS.map((g) => {
      const items = s.items.filter((it) => g.keys.includes(it.key));
      items.forEach((it) => used.add(it.key));
      return { ...s, items, pcTitle: g.title, pcCols: g.cols };
    }).filter((g) => g.items.length > 0);
    const rest = s.items.filter((it) => !used.has(it.key));
    return rest.length ? [...out, { ...s, items: rest, pcTitle: '', pcCols: 4 }] : out;
  });
}

// ── 号码盘(原型 `renderPanel`)─────────────────────────────────────────────
function Board(p: LotteryDesktopProps & { zOf: Map<number, string>; zmtName: string }) {
  const { cfg, tab, sections, picks, combo, zOf } = p;
  if (!cfg) return null;
  const tabLabel = p.tabs.find((t) => t.code === tab)?.label ?? '';
  const pk = (it: Item) => `${it.play}|${it.key}`;

  if (tab === 'lianma') {
    const o = cfg.plays.lianma?.odds ?? {};
    const need = combo.sub === '2ALL' || combo.sub === 'TE2' ? 2 : 3;
    return (
      <div>
        <div className="pc-pos">
          {p.lianmaSubs.map((s) => (
            <button key={s.k} type="button" className={combo.sub === s.k ? 'pc-lon' : undefined}
              onClick={() => p.setCombo((c) => ({ ...c, sub: s.k, nums: new Set() }))}>{s.l}</button>
          ))}
        </div>
        <div className="pc-combo-info">
          已选 <b>{combo.nums.size}</b> 个号码 → <b>{p.betUnits}</b> 单（每单 {need} 个号码全组合）
          <span className="pc-odd">赔率 {combo.sub === '3OF2' ? `中二 ${oddsX(o['3OF2_2'] ?? 0)} / 中三 ${oddsX(o['3OF2_3'] ?? 0)}` : oddsX(o[combo.sub] ?? 0)}</span>
        </div>
        <div className="pc-grid5">
          {NUMBER_OPTIONS.map((k) => {
            const n = parseInt(k, 10); const on = combo.nums.has(n);
            return (
              <button key={k} type="button" className={`pc-it${on ? ' pc-lon' : ''}`} aria-pressed={on} onClick={() => p.toggleNum('nums', n)}>
                <span className="pc-lbl"><PcBall n={n} sm /><span className="pc-zd">{zOf.get(n)}</span></span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (tab === 'lianxiaowei') {
    const isLX = combo.kind === 'LX';
    const om = cfg.plays[isLX ? 'lianxiao' : 'lianwei']?.odds ?? {};
    const picked = isLX ? combo.zs.size : combo.tails.size;
    return (
      <div>
        <div className="pc-pos">
          {p.lianTiers.map((t) => {
            const on = combo.kind === t.kind && combo.n === t.n;
            return <button key={t.label} type="button" className={on ? 'pc-lon' : undefined}
              onClick={() => p.setCombo((c) => ({ ...c, kind: t.kind, n: t.n, zs: new Set(), tails: new Set() }))}>{t.label}</button>;
          })}
        </div>
        <div className="pc-combo-info">
          已选 <b>{picked}</b> 个 → <b>{p.betUnits}</b> 单<span className="pc-odd">组合按成员中最低赔率结算</span>
        </div>
        {isLX ? (
          <div className="pc-gridN" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
            {ZODIAC_RING.map((z) => {
              const on = combo.zs.has(z);
              return (
                <button key={z} type="button" className={`pc-it pc-tall${on ? ' pc-lon' : ''}`} aria-pressed={on} onClick={() => p.toggleZ(z)}>
                  <span className="pc-lbl"><span style={{ marginRight: 4 }}>{ZODIAC_LABEL[z]}</span><span className="pc-zb">{(cfg.zodiacNumbers[z] ?? []).map((n) => <PcBall key={n} n={n} sm />)}</span></span>
                  <span className="pc-odd">{oddsX(lianOdds(om, 'LX', combo.n, z))}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="pc-gridN" style={{ gridTemplateColumns: 'repeat(5,1fr)' }}>
            {Array.from({ length: 10 }, (_, d) => {
              const on = combo.tails.has(d);
              return (
                <button key={d} type="button" className={`pc-it${on ? ' pc-lon' : ''}`} aria-pressed={on} onClick={() => p.toggleNum('tails', d)}>
                  <span className="pc-lbl">{d} 尾</span>
                  <span className="pc-odd">{oddsX(lianOdds(om, 'LW', combo.n, String(d)))}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // 固定 / 号码类:原料是 `sections`(与手机同一份 tabSections)。电脑端只在画法上照原型再分组(见 `pcSections`)。
  return (
    <div>
      {tab === 'zhengmate' && (
        <div className="pc-pos">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <button key={n} type="button" className={p.pos === n ? 'pc-lon' : undefined} onClick={() => p.onPos(n)}>正{'一二三四五六'[n - 1]}特</button>
          ))}
        </div>
      )}
      {pcSections(sections).map((s, si) => {
        const isNum = s.items.some((it) => it.ball !== undefined);
        const odds = new Set(s.items.map((it) => it.odds));
        const title = s.pcTitle !== undefined ? s.pcTitle
          : s.title ?? (tab === 'zhengmate' ? `${p.zmtName} · 选号` : tab === 'zhengma' && isNum ? '正码 · 六个正码任一开出即中' : isNum ? `${tabLabel} · 选号（每项 = 一张投注单）` : tabLabel);
        // 原型只在号码盘(特码 / 正码 / 正码特)标题右端写「赔率 x」;固定选项每格自带赔率,不重复写。
        const note = isNum && odds.size === 1 && s.items.length > 0 ? `赔率 ${oddsX(s.items[0].odds)}` : undefined;
        // 列数照原型:号码类 ≤5 列流式;特肖 2 列(带号码球)· 五行 1 列(带号码球);其余按玩法定列。
        const cols = s.pcCols ?? (s.items[0]?.play === 'texiao' ? 2 : s.items[0]?.play === 'wuxing' ? 1 : (s.cols ?? s.max));
        return (
          <div key={si} className="pc-lsec">
            <div className="pc-sh">{title}{note && <small>{note}</small>}</div>
            <div className={isNum ? 'pc-grid5' : 'pc-gridN'} style={isNum ? undefined : { gridTemplateColumns: `repeat(${cols},1fr)` }}>
              {s.items.map((it) => {
                const k = pk(it); const on = (picks[k] ?? 0) > 0;
                const balls = it.play === 'texiao' ? cfg.zodiacNumbers[it.key] : it.play === 'wuxing' ? cfg.wuxing[it.key] : undefined;
                return (
                  <button key={k} type="button" className={`pc-it${on ? ' pc-lon' : ''}${balls ? ' pc-tall' : ''}`} aria-pressed={on} onClick={() => p.onToggle(k)}>
                    <span className="pc-lbl">
                      {it.ball !== undefined ? <><PcBall n={it.ball} sm /><span className="pc-zd">{zOf.get(it.ball)}</span></>
                        : balls ? <><span style={{ marginRight: 4 }}>{it.text ?? (it.play === 'wuxing' ? WUXING_LABEL[it.key as keyof typeof WUXING_LABEL] : it.key)}</span><span className="pc-zb">{balls.map((n) => <PcBall key={n} n={n} sm />)}</span></>
                        : it.play === 'touwei' && it.text ? it.text.replace(/^(\d)([头尾])$/, '$1 $2') : it.text}
                    </span>
                    <span className="pc-odd">{oddsX(it.odds)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
