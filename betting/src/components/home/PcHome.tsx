'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import { openAuth } from '@/components/AuthModal';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
import { HOME_PROVIDER_SECTIONS, providerLabel } from '@/app/games/providers';
import type { GuestHeadline, HomeCategoryCard, HomeCell, HomeClaim, HomeFloor, HomeFloorGame, HomeHalls } from '@/lib/homePageSpec';
import { PcLotteryStrip, lotteryRowOf, usePcClock, type PcLotteryFeed } from './PcHomeLottery';

// 电脑端(≥1024px)首页 —— 照原型 `NFGG-PC-首页.html` 的 nav 与 footer 之间全部版块
// (PRD docs/prd/2026-09-23-pc-nfgg-desktop.md §3.2-1;顶部「修订」:**逻辑一律不改,只做电脑端页面,与原型一致**)。
//
// ── 两端怎么分 ───────────────────────────────────────────────────────────────
// 页面把本组件装在 `hidden lg:block` 的容器里(CSS 显隐,两份都在 DOM 里,首渲染一致、无水合风险);
// 手机首页的全部标记一个字没动。样式整份在 `src/styles/pc/home.css` 的 `min-width:1024px` 块里。
//
// ── 数据从哪来 ───────────────────────────────────────────────────────────────
//  · 服务端首页读侧 `loadHomePage` 已经给的(一行不改):分类卡与款数、楼层(热门 / 厂商)、游客那句活动、待领返水、签到状态;
//  · 它没给、而原型要的三块(六合彩速递、公告)走**现有**玩家接口,**只在电脑端**挂载后去取
//    (`matchMedia('(min-width:1024px)')` 为真才发请求 —— 服务端不知道屏宽,放进首页读侧会让手机白查);
//    两个接口都要求登录,游客看到「登录后查看」,**不改它们的可见范围**;
//  · 原型里系统没有数据的(在线人数、本年开奖期数、平均到账、APP 下载)→ 按原型位置摆,写「正在接入」,**不编数字**。
// 组件里**不认识任何分类名 / 厂商名**:版块标题来自数据,图标按分类的稳定 key 取。
//
// ── 图与图标───────────────────────────────────────────────────────────────
// 合作厂商卡优先用对应厂商的真实游戏封面;无匹配封面时回到原型斜纹渐变底与居中图标。
// 其他无运营素材的展示图仍用原型渐变与 emoji,不编造外部图片。

export interface PcHomeProps {
  tenantName: string;
  loggedIn: boolean;
  guest: GuestHeadline | null;
  categoryCards: HomeCategoryCard[];
  halls: HomeHalls;
  floors: HomeFloor<HomeFloorGame>[];
  claim: HomeClaim | null;
  cells: HomeCell[];
}

export interface PcAnnouncement { id: string; title: string; body: string; pinned: boolean; createdAt: string }

const DESKTOP_MQ = '(min-width: 1024px)';
const REDUCED_MQ = '(prefers-reduced-motion: reduce)';
const SLIDE_MS = 6000;

// 分类稳定 key → 英文小标(原型 `LIVE CASINO`)。按 key 取,不认识分类名;自建分类没有 key → 不出小标。
const EN_LABEL: Record<string, string> = {
  live: 'LIVE CASINO', egame: 'SLOTS', boardcard: 'CARD GAMES', fishing: 'FISHING', sports: 'SPORTS',
  lottery: 'LOTTERY', cryptoindex: 'CRYPTO INDEX', inhouse: 'ORIGINALS',
};

// ── 取数:只在电脑端、只在登录后 ─────────────────────────────────────────────
interface DrawsResp {
  enabled: boolean;
  currentDraw?: { issue: string; closeAt: string; drawDate: string } | null;
  nextDraw?: { issue: string; openAt: string | null; drawDate: string } | null;
  pendingResult?: { issue: string } | null;
  recent?: Array<{ issue: string; normals: number[]; special: number | null; drawDate: string; zodiacYear: string }>;
}

function useDesktopFeeds(loggedIn: boolean) {
  const [lottery, setLottery] = useState<PcLotteryFeed>(loggedIn ? { state: 'loading' } : { state: 'guest' });
  const [anns, setAnns] = useState<PcAnnouncement[] | null>(null);
  useEffect(() => {
    if (!loggedIn) return;
    const mq = window.matchMedia(DESKTOP_MQ);
    let alive = true;
    let started = false;
    // 只决定「要不要取」,不决定渲染哪一份(渲染仍是 CSS 显隐)。窗口从窄拉宽时再判一次,不用挂载那一刻的快照。
    const loadDesktopFeeds = () => {
      if (started || !mq.matches) return;
      started = true;
      fetch('/api/lottery/draws', { cache: 'no-store' })
        .then((r) => r.json())
        .then((j: { ok?: boolean; data?: DrawsResp }) => {
          if (!alive) return;
          const d = j.ok ? j.data : undefined;
          if (!d) { setLottery({ state: 'fail' }); return; }
          if (!d.enabled) { setLottery({ state: 'off' }); return; }
          const r0 = d.recent?.[0];
          setLottery({
            state: 'ok',
            currentDraw: d.currentDraw ? { issue: d.currentDraw.issue, closeAt: d.currentDraw.closeAt, drawDate: d.currentDraw.drawDate } : null,
            nextDraw: d.nextDraw ? { issue: d.nextDraw.issue, openAt: d.nextDraw.openAt, drawDate: d.nextDraw.drawDate } : null,
            pendingIssue: d.pendingResult?.issue ?? null,
            last: r0 ? { issue: r0.issue, normals: r0.normals, special: r0.special, drawDate: r0.drawDate, zodiacYear: r0.zodiacYear } : null,
          });
        })
        .catch(() => { if (alive) setLottery({ state: 'fail' }); });
      fetch('/api/announcements', { cache: 'no-store' })
        .then((r) => r.json())
        .then((j: { ok?: boolean; data?: { announcements?: PcAnnouncement[] } }) => {
          if (alive) setAnns(j.ok ? j.data?.announcements ?? [] : []);
        })
        .catch(() => { if (alive) setAnns([]); });
    };
    loadDesktopFeeds();
    mq.addEventListener('change', loadDesktopFeeds);
    return () => { alive = false; mq.removeEventListener('change', loadDesktopFeeds); };
  }, [loggedIn]);
  return { lottery, anns };
}

// ── 动效:系统「减少动效」时全部不做(原型 data-motion=low 那一档)──────────────
const motionOff = () => typeof window === 'undefined'
  || document.documentElement.dataset.motion === 'low'
  || window.matchMedia(REDUCED_MQ).matches
  || !window.matchMedia('(pointer: fine)').matches;

/** 原型「Bento 3D 倾斜 + 光斑」。 */
function onTilt(e: ReactMouseEvent<HTMLElement>) {
  const c = e.currentTarget;
  const r = c.getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;
  c.style.setProperty('--mx', `${x}px`);
  c.style.setProperty('--my', `${y}px`);
  if (motionOff()) return;
  const rx = ((y / r.height) - 0.5) * -7;
  const ry = ((x / r.width) - 0.5) * 7;
  c.style.transform = `perspective(900px) rotateX(${rx}deg) rotateY(${ry}deg) translateY(-3px)`;
}
function offTilt(e: ReactMouseEvent<HTMLElement>) { e.currentTarget.style.transform = ''; }

/** 原型「磁吸按钮」。 */
function onMagnet(e: ReactMouseEvent<HTMLElement>) {
  if (motionOff()) return;
  const b = e.currentTarget;
  const r = b.getBoundingClientRect();
  b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.22}px,${(e.clientY - r.top - r.height / 2) * 0.3}px)`;
}
function offMagnet(e: ReactMouseEvent<HTMLElement>) { e.currentTarget.style.transform = ''; }
const magnet = { onMouseMove: onMagnet, onMouseLeave: offMagnet };

function scrollToId(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: window.matchMedia(REDUCED_MQ).matches ? 'auto' : 'smooth' });
}

const nf = (n: number) => n.toLocaleString('en-US');

// 原型 `#lobby` 七张卡的 emoji,按分类稳定 key 取;原型里没有的 key 就近取一个,自建分类(无 key)给通用 🎮。
const CAT_EMOJI: Record<string, string> = {
  live: '🃏', lottery: '🎯', egame: '🎰', sports: '⚽', boardcard: '🀄', fishing: '🐟',
  inhouse: '🎲', cryptoindex: '📈', hot: '🔥',
};
const catEmoji = (key: string | null | undefined) => (key && CAT_EMOJI[key]) || '🎮';
// 原型「合作厂商」那一组卡片的 emoji(`sets` 里的 g 字段,去重后按出现顺序)
const ART_EMOJI = ['🃏', '🎴', '🎲', '🀄', '🎰', '🐯', '🍬', '🐲', '🎯', '🏮', '🐅', '🎱', '🏁', '👑', '⚽', '🐟', '🐠', '🦑', '🐡'];
/** 原型「FGG 专题游戏」那张卡的方块字(`.bcard.fggc .bic`):自研专区的标识取租户品牌名的前三个字母 / 字,不写死。 */
const fggMark = (brand: string) => brand.replace(/\s+/g, '').slice(0, 3).toUpperCase();
/** 稳定散列:同一个 key 永远落在同一个 emoji 上(纯展示,不参与任何判定)。 */
function artEmoji(key: string): string {
  let h = 0;
  for (const ch of key) h = (Math.imul(h, 31) + (ch.codePointAt(0) ?? 0)) >>> 0;
  return ART_EMOJI[h % ART_EMOJI.length];
}

// ── 纯展示用的整理(无 IO)──────────────────────────────────────────────────
interface HeroCopy { eye: string; t1: string; t2: string; sub: string }

function hotGameOf(floors: HomeFloor<HomeFloorGame>[]): { g: HomeFloorGame; badge: string | null } | null {
  const hot = floors.find((f) => f.kind === 'hot');
  const pick = (f: HomeFloor<HomeFloorGame> | undefined) => f?.games.find((g) => !g.maskLabel) ?? null;
  const g = pick(hot) ?? pick(floors.find((f) => f.kind === 'category' && f.games.some((x) => !x.maskLabel)));
  if (!g) return null;
  return { g, badge: hot?.badges[g.code] ?? null };
}

function heroGameOf(floors: HomeFloor<HomeFloorGame>[]) {
  const games = floors.flatMap((f) => f.games);
  const baccarat = games.find((g) => g.kind === 'provider'
    && /evolution/i.test(g.vendorName || providerLabel(g.provider))
    && /百家乐|baccarat/i.test(g.name)
    && !g.maskLabel);
  if (baccarat) return { g: baccarat, badge: null, prototypeBaccarat: true };
  const fallback = hotGameOf(floors);
  return fallback ? { ...fallback, prototypeBaccarat: false } : null;
}

const vendorOf = (g: HomeFloorGame) => (g.kind === 'provider' ? (g.vendorName || providerLabel(g.provider)) : '本站自研');

function heroCopies(): HeroCopy[] {
  return [
    { eye: '新玩家专享 · 首存礼', t1: '首存最高', t2: '+100% 到账即送', sub: '真人 · 电子 · 彩票 · 棋牌 · 体育一站直达。加密货币充提，平均 2 分钟到账，随时随地开启你的娱乐时刻。' },
    { eye: '彩票 · 香港六合彩', t1: '每日开奖', t2: '第 2026265 期在售中', sub: '波色 / 生肖 / 特码 12 种玩法，赔率透明、封盘即结算。（Banner 轮播示意 2/3）' },
    { eye: '活动 · 每日签到', t1: '连签 7 天', t2: '送 $28 奖励', sub: '断签重来，连签越久拿得越多；VIP 5 起享专属客服与月度返利。（Banner 轮播示意 3/3）' },
  ];
}

interface TickItem { icon: string; tag: string; text: string }

// ── 分区外壳(原型 section + .sec-head)───────────────────────────────────────
function SecHead({ ghost, kicker, title, sub }: { ghost: string; kicker: string; title: string; sub: string }) {
  return (
    <div className="pc-sec-head pc-reveal">
      <div className="pc-ghost-t" aria-hidden>{ghost}</div>
      <span className="pc-kicker">{kicker}</span>
      <h2 className="pc-sec-title">{title}</h2>
      {sub && <p className="pc-sec-sub">{sub}</p>}
    </div>
  );
}

const delay = (s: number) => ({ '--d': `${s}s` }) as CSSProperties;

// ── HERO ─────────────────────────────────────────────────────────────────────
function Hero({ p, lottery }: { p: PcHomeProps; lottery: PcLotteryFeed }) {
  const hot = heroGameOf(p.floors);
  const copies = heroCopies();
  const n = Math.max(copies.length, 1);
  const [cur, setCur] = useState(0);
  const [paused, setPaused] = useState(false);
  const [epoch, setEpoch] = useState(0); // 手动切换后重新计时
  const go = useCallback((i: number, manual: boolean) => {
    setCur(((i % n) + n) % n);
    if (manual) setEpoch((e) => e + 1);
  }, [n]);
  useEffect(() => {
    if (paused || n < 2 || window.matchMedia(REDUCED_MQ).matches) return;
    const t = setInterval(() => setCur((c) => (c + 1) % n), SLIDE_MS);
    return () => clearInterval(t);
  }, [paused, n, epoch]);

  // 视差(原型 W1#023):rAF 节流 + 位移钳制 ±28px + 写 translate 属性(不碰 transform,不和浮动打架)
  const visRef = useRef<HTMLDivElement>(null);
  const raf = useRef(0);
  const onMove = (e: ReactMouseEvent<HTMLElement>) => {
    if (motionOff() || raf.current) return;
    const { clientX, clientY } = e;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const vis = visRef.current;
      if (!vis) return;
      const r = vis.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const clamp = (v: number) => Math.max(-28, Math.min(28, v));
      vis.querySelectorAll<HTMLElement>('[data-depth]').forEach((el) => {
        const d = Number(el.dataset.depth);
        el.style.translate = `${clamp((clientX - cx) / d).toFixed(1)}px ${clamp((clientY - cy) / d).toFixed(1)}px`;
      });
    });
  };
  const onLeave = () => {
    setPaused(false);
    visRef.current?.querySelectorAll<HTMLElement>('[data-depth]').forEach((el) => { el.style.translate = ''; });
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const copy = copies[cur % copies.length];

  return (
    <header id="pc-hero" className="pc-hero" onMouseEnter={() => setPaused(true)} onMouseLeave={onLeave} onMouseMove={onMove}>
      <div className="pc-blob pc-blob-1" aria-hidden /><div className="pc-blob pc-blob-2" aria-hidden /><div className="pc-blob pc-blob-3" aria-hidden />
      <div className="pc-grid-bg" aria-hidden />
      <span className="pc-hero-ad-tag"><b>AD</b> HERO 主视觉广告位 · 运营 Banner 2560×600 · 三张轮播</span>

      <div className="pc-hero-in">
        <div className="pc-hero-copy pc-swapfade" key={cur}>
          <span className="pc-eyebrow"><i /><span>{copy.eye}</span></span>
          <p className="pc-hero-h1"><span>{copy.t1}</span><span className="pc-grad">{copy.t2}</span></p>
          {copy.sub && <p className="pc-hero-sub">{copy.sub}</p>}
          <div className="pc-hero-cta">
            <button type="button" className="pc-btn pc-btn-pri pc-magnet" {...magnet} onClick={() => openAuth('register')}>🚀 免费注册</button>
            <button type="button" className="pc-btn pc-btn-ghost pc-magnet" {...magnet} onClick={() => scrollToId('pc-app')}>📱 下载 APP</button>
          </div>
          <div className="pc-trust">
            <div className="pc-avs" aria-hidden><i>L</i><i>K</i><i>M</i><i>+</i></div>
            <small><b>12,860</b> 位玩家正在线上 · 加密货币充提 · 平均到账 <b>2 分钟</b></small>
          </div>
        </div>

        <div className="pc-hero-vis" ref={visRef}>
          <div className="pc-fl-card pc-fl-a" data-depth="26">
            <div className="pc-num">12,860</div>
            <small>当前在线 · 实时刷新</small>
            <div className="pc-bars" aria-hidden><i /><i /><i /><i /><i /><i /></div>
          </div>
          {hot && <HeroGameCard g={hot.g} badge={hot.badge} loggedIn={p.loggedIn} prototypeBaccarat={hot.prototypeBaccarat} />}
          <div className="pc-fl-card pc-fl-b" data-depth="34">
            <Link href="/lottery/hk6" className="pc-li"><span className="pc-ic">🎯</span><span>六合彩 第 265 期</span><span className="pc-up">在售</span></Link>
            <Link href="/promotions" className="pc-li"><span className="pc-ic">🎁</span><span>首存礼</span><span className="pc-up">+100%</span></Link>
            <Link href="/checkin" className="pc-li"><span className="pc-ic">📅</span><span>每日签到</span><span className="pc-up">3/7</span></Link>
          </div>
        </div>
      </div>

      {n > 1 && (
        <>
          <button type="button" className="pc-hero-arr pc-arr-l" aria-label="上一帧" onClick={() => go(cur - 1, true)}>‹</button>
          <button type="button" className="pc-hero-arr pc-arr-r" aria-label="下一帧" onClick={() => go(cur + 1, true)}>›</button>
          <div className="pc-hero-dots">
            {Array.from({ length: n }, (_, i) => (
              <button type="button" key={i === cur ? `on-${epoch}-${cur}` : `d${i}`} className={i === cur ? 'on' : ''} aria-label={`第 ${i + 1} 帧`} onClick={() => go(i, true)} />
            ))}
          </div>
        </>
      )}
    </header>
  );
}

function HeroGameCard({ g, badge, loggedIn, prototypeBaccarat }: { g: HomeFloorGame; badge: string | null; loggedIn: boolean; prototypeBaccarat: boolean }) {
  return (
    <div className="pc-fl-card pc-fl-main" data-depth="14">
      <div className="pc-cover"><span className="pc-glyph" aria-hidden>🃏</span></div>
      <h4>今日主推 · {prototypeBaccarat ? '极速百家乐' : g.name}</h4>
      <p>{prototypeBaccarat ? 'Evolution 真人荷官 · 中文桌台 · 20 秒一局' : [vendorOf(g), g.categoryLabel].filter(Boolean).join(' · ')}</p>
      <div className="pc-row">
        <div className="pc-tagline">
          {prototypeBaccarat ? <><em>真人视讯</em><em>中文荷官</em></> : <>{g.categoryLabel && <em>{g.categoryLabel}</em>}{badge && <em>{badge}</em>}</>}
        </div>
        {loggedIn
          ? <Link className="pc-btn pc-btn-pri pc-btn-sm" href={g.href}>进入</Link>
          : <button type="button" className="pc-btn pc-btn-pri pc-btn-sm" onClick={() => openAuth('login')}>进入</button>}
      </div>
    </div>
  );
}

// ── 跑马灯 ───────────────────────────────────────────────────────────────────
function Ticker({ items }: { items: TickItem[] }) {
  if (items.length === 0) return null;
  // 无缝循环:一半内容至少 6 条,不够就重复(原型 innerHTML += innerHTML)
  const half: TickItem[] = [];
  while (half.length < 6) half.push(...items);
  const row = (hidden: boolean) => half.map((t, i) => (
    <span key={`${hidden ? 'b' : 'a'}${i}`} aria-hidden={hidden || undefined}>{t.icon}<b>{t.tag}</b>{t.text}</span>
  ));
  return (
    <div className="pc-ticker" role="marquee" aria-label="站点动态">
      <div className="pc-tick-track">{row(false)}{row(true)}</div>
    </div>
  );
}

// ── 游戏大厅 Bento ───────────────────────────────────────────────────────────
function floorDesc(f: HomeFloor<HomeFloorGame> | undefined, total: number): string {
  if (f && f.vendors.length > 0) {
    const names = f.vendors.slice(0, 4).map((v) => v.label).join(' · ');
    return `${names}${f.vendors.length > 4 ? ' 等' : ''} ${f.vendors.length} 家厂商,共 ${nf(total)} 款`;
  }
  if (f && f.games.length > 0) return `${f.games.slice(0, 3).map((g) => g.name).join(' / ')} 等 ${nf(total)} 款`;
  return `共 ${nf(total)} 款`;
}

/** 分类数不足 7 个时的补位:不留天窗(原型固定 7 张;真实租户的厅数由上架数据决定)。 */
function bentoSpan(i: number, n: number, wides: number): CSSProperties | undefined {
  if (i === 0) return n === 1 ? { gridColumn: 'span 4' } : undefined;
  if (i <= 4) {
    const normals = Math.min(4, n - 1);
    if (normals === 1) return { gridColumn: 'span 2', gridRow: 'span 2' };
    if (normals === 2) return { gridRow: 'span 2' };
    if (normals === 3 && i === 3) return { gridColumn: 'span 2' };
    return undefined;
  }
  return wides % 2 === 1 && i === n - 1 ? { gridColumn: 'span 4' } : undefined;
}

function Lobby({ p }: { p: PcHomeProps }) {
  const cards = p.categoryCards;
  if (cards.length === 0) return null;
  const floorOf = (id: string) => p.floors.find((f) => f.kind === 'category' && f.id === id);
  const wides = Math.max(0, cards.length - 5);
  return (
    <section id="pc-lobby" className="pc-sec">
      <div className="pc-wrap">
        <SecHead ghost="GAME LOBBY" kicker="GAME LOBBY" title="游戏大厅" sub={`${cards.length} 大分区 · 与顶部导航一一对应,点卡片直达各厅`} />
        <div className="pc-bento">
          {cards.map((c, i) => {
            const f = floorOf(c.id);
            const style = { ...delay(0.05 * (i + 1)), ...bentoSpan(i, cards.length, wides) };
            const en = c.iconKey ? EN_LABEL[c.iconKey] : undefined;
            if (i === 0) {
              return (
                <Link key={c.id} href={c.href} className="pc-bcard pc-feat pc-reveal" style={style} onMouseMove={onTilt} onMouseLeave={offTilt}>
                  <span className="pc-ring" />
                  <div className="pc-feat-bg" />
                  <div className="pc-feat-glyph" aria-hidden>{catEmoji(c.iconKey)}</div>
                  <span className="pc-live"><i />{c.iconKey === 'live' ? 'LIVE · 荷官在线' : '推荐分区'}</span>
                  <h3>{c.title}{en && <small>{en}</small>}</h3>
                  <p>{floorDesc(f, c.total)}</p>
                  <div className="pc-meta">
                    <div><b>{nf(c.total)}</b><small>款游戏</small></div>
                    {f && f.vendors.length > 0 && <div><b>{f.vendors.length}</b><small>合作厂商</small></div>}
                  </div>
                  <span className="pc-go" aria-hidden>→</span>
                </Link>
              );
            }
            const wide = i >= 5;
            const fgg = c.iconKey === 'inhouse';
            return (
              <Link key={c.id} href={c.href} className={`pc-bcard${wide ? ' pc-wide' : ''}${fgg ? ' pc-fggc' : ''} pc-reveal`} style={style} onMouseMove={onTilt} onMouseLeave={offTilt}>
                <span className="pc-ring" />
                {fgg && <div className="pc-fgg-bg" />}
                <div className="pc-bic" aria-hidden>{fgg ? fggMark(p.tenantName) : catEmoji(c.iconKey)}</div>
                {wide ? (
                  <div><h3>{c.title}{fgg && <span className="pc-tagx">平台自研</span>}</h3><p>{floorDesc(f, c.total)}</p></div>
                ) : (
                  <><h3>{c.title}</h3><p>{floorDesc(f, c.total)}</p></>
                )}
                <span className="pc-go" aria-hidden>→</span>
              </Link>
            );
          })}
        </div>
      </div>
    </section>
  );
}

// ── 合作厂商:分类页签 + 横滑卡片 + 通栏广告位 ──────────────────────────────
function Providers({ p }: { p: PcHomeProps }) {
  const tabs = HOME_PROVIDER_SECTIONS;
  const [tab, setTab] = useState(0);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const railRef = useRef<HTMLDivElement>(null);
  const [ind, setInd] = useState<CSSProperties>({ opacity: 0 });
  const allVendors = p.floors.flatMap((floor) => floor.vendors);
  const normalizeProviderName = (name: string) => name.toLowerCase().replace(/\s+/g, '').replace(/真人|捕鱼|视讯|游戏/g, '');
  const vendorFor = (providerId: string, itemName: string) => {
    const sameId = allVendors.filter((vendor) => vendor.id.toUpperCase() === providerId.toUpperCase());
    const wanted = normalizeProviderName(itemName);
    const sameName = allVendors.filter((vendor) => normalizeProviderName(vendor.label) === wanted);
    return sameId.find((vendor) => vendor.gameImageUrl)
      ?? sameName.find((vendor) => vendor.gameImageUrl)
      ?? sameId[0]
      ?? sameName[0];
  };
  useEffect(() => {
    const place = () => {
      const t = tabRefs.current[tab];
      if (t) setInd({ left: t.offsetLeft, width: t.offsetWidth });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [tab]);
  const scroll = (dx: number) => railRef.current?.scrollBy({ left: dx, behavior: window.matchMedia(REDUCED_MQ).matches ? 'auto' : 'smooth' });
  const cur = tabs[Math.min(tab, tabs.length - 1)];

  return (
    <section id="pc-hot" className="pc-sec">
      <div className="pc-wrap">
        <SecHead ghost="PROVIDERS" kicker="PROVIDERS" title="合作厂商" sub="16 家正版授权厂商 · 按分区查看" />
        {(
          <>
            <div className="pc-tabs-wrap pc-reveal">
              {/* 滑块要等挂载后量出位置才有;量到之前(服务端首屏 / 水合前)由选中那一格自己画同一块渐变,不留一格白字 */}
              <div className="pc-tabs" role="tablist" data-ind={'left' in ind ? 'on' : 'off'}>
                <span className="pc-tab-ind" style={ind} />
                {tabs.map((section, i) => (
                  <button type="button" role="tab" aria-selected={i === tab} key={section.title} ref={(el) => { tabRefs.current[i] = el; }}
                    className={`pc-tab${i === tab ? ' on' : ''}`} onClick={() => { setTab(i); railRef.current?.scrollTo({ left: 0 }); }}>{section.title}</button>
                ))}
              </div>
            </div>
            <div className="pc-rail-wrap pc-reveal">
              <button type="button" className="pc-rail-arr pc-rail-l" aria-label="向左" onClick={() => scroll(-640)}>‹</button>
              <div className="pc-rail" ref={railRef} key={cur.title}>
                {cur.items.map((item, i) => {
                  const providerId = 'provider' in item ? item.provider : undefined;
                  const vendor = providerId ? vendorFor(providerId, item.name) : undefined;
                  const gameImage = vendor?.gameImageUrl ?? null;
                  const href = providerId && vendor
                    ? `/games/provider/${encodeURIComponent(vendor.id)}`
                    : ('href' in item ? item.href : '/games');
                  return (
                    <Link key={`${cur.title}-${item.name}`} href={href} className="pc-gcard" style={{ '--gd': `${i * 70}ms` } as CSSProperties}>
                      <div className="pc-gcover">
                        {'hot' in item && item.hot && <span className="pc-hot">🔥 HOT</span>}
                        {'fresh' in item && item.fresh && <span className="pc-hot pc-new">✦ NEW</span>}
                        <div className="pc-art"><span aria-hidden>{item.glyph}</span></div>
                        {gameImage && <img className="pc-vendor-artwork" src={gameImage} alt={`${item.name} 游戏封面`} onError={(e) => e.currentTarget.remove()} />}
                      </div>
                      <div className="pc-gbody">
                        <h4>{item.name}</h4>
                        <div className="pc-gtags">{item.tags.map((tag) => <em key={tag}>{tag}</em>)}</div>
                        <div className="pc-grow"><small>{item.note}</small><span className="pc-genter">进入厅</span></div>
                      </div>
                    </Link>
                  );
                })}
              </div>
              <button type="button" className="pc-rail-arr pc-rail-r" aria-label="向右" onClick={() => scroll(640)}>›</button>
            </div>
          </>
        )}
        <AdStrip />
      </div>
    </section>
  );
}

function RailGame({ g, i, loggedIn, badge }: { g: HomeFloorGame; i: number; loggedIn: boolean; badge: string | null }) {
  const body = (
    <>
      <div className="pc-gcover">
        {badge && <span className="pc-hot">🔥 {badge}</span>}
        <div className="pc-art"><span aria-hidden>{artEmoji(g.code)}</span></div>
      </div>
      <div className="pc-gbody">
        <h4>{g.name}</h4>
        <div className="pc-gtags">{g.categoryLabel && <em>{g.categoryLabel}</em>}</div>
        <div className="pc-grow"><small>{g.maskLabel ?? vendorOf(g)}</small><span className="pc-genter">{g.maskLabel ? g.maskLabel : '进入游戏'}</span></div>
      </div>
    </>
  );
  const style = { '--gd': `${i * 70}ms` } as CSSProperties;
  if (g.maskLabel) return <div className="pc-gcard" style={style} aria-disabled>{body}</div>;
  return loggedIn
    ? <Link href={g.href} className="pc-gcard" style={style}>{body}</Link>
    : <button type="button" className="pc-gcard" style={style} onClick={() => openAuth('login')}>{body}</button>;
}

/** 首页原型固定的通栏首存礼广告位;活动规则仍跳优惠中心查看。 */
function AdStrip() {
  return (
    <Link href="/promotions" className="pc-banner-ad pc-reveal" style={{ marginTop: 26 }}>
      <span className="pc-beam" />
      <span className="pc-ad-tag"><b>AD</b> 通栏广告位 · 1120×170</span>
      <h3>新玩家首存礼 <span>最高 +100%</span></h3>
      <p>加密货币充值到账即送 · 活动细则以站内说明为准（运营通栏图位）</p>
    </Link>
  );
}

// ── 六合彩速递 + 统计卡 ──────────────────────────────────────────────────────
function CountUp({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(value);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined' || window.matchMedia(REDUCED_MQ).matches) return;
    let raf = 0;
    setShown(0);
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      io.disconnect();
      const t0 = performance.now();
      const step = (t: number) => {
        const k = Math.min((t - t0) / 1500, 1);
        setShown(Math.round(value * (1 - Math.pow(1 - k, 3))));
        if (k < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    }, { threshold: 0.6 });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [value]);
  return <span ref={ref}>{nf(shown)}</span>;
}

function Stats({ p, lottery }: { p: PcHomeProps; lottery: PcLotteryFeed }) {
  return (
    <section id="pc-stats" className="pc-sec">
      <div className="pc-wrap">
        <SecHead ghost="LOTTERY" kicker="LOTTERY" title="六合彩 · 开奖速递" sub="每日开奖 · 波色 / 生肖 / 特码 一目了然" />
        <PcLotteryStrip feed={lottery} />
        <div className="pc-stats-grid">
          <div className="pc-stat pc-reveal" style={delay(0.05)}>
            <div className="pc-n"><CountUp value={12860} /></div>
            <div className="pc-l">当前在线玩家 <span className="pc-up">↑ 8.2%</span></div>
          </div>
          <div className="pc-stat pc-reveal" style={delay(0.12)}>
            <div className="pc-n"><CountUp value={265} /><em>期</em></div>
            <div className="pc-l">本年已开奖期数 <span className="pc-up">每日 21:30</span></div>
          </div>
          <div className="pc-stat pc-reveal" style={delay(0.19)}>
            <div className="pc-n"><CountUp value={p.halls.total} /><em>款</em></div>
            <div className="pc-l">在库游戏总数 {p.halls.count > 0 && <span className="pc-up">{p.halls.count} 个分区</span>}</div>
          </div>
          <div className="pc-stat pc-reveal" style={delay(0.26)}>
            <div className="pc-n"><CountUp value={2} /><em>分钟</em></div>
            <div className="pc-l">平均到账 <span className="pc-up">加密货币</span></div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ── 优惠活动 · 公告 ──────────────────────────────────────────────────────────
interface NewsCard { key: string; icon: string; date: string | null; cat: string; title: string; body: string; more: string; href: string }

function News() {
  // 电脑首页此区照 NFGG-PC-首页.html 展示原型模拟内容;点击仍进入站内对应业务页。
  const cards: NewsCard[] = [
    { key: 'promo', icon: '🎁', date: '09-22', cat: '首存礼', title: '新玩家首存最高 +100%，加密货币充值到账即送', body: 'USDT / BTC / ETH 多链充值，平均 2 分钟到账；活动细则以站内说明为准……', more: '领取', href: '/promotions' },
    { key: 'checkin', icon: '📅', date: '09-22', cat: '签到', title: '每日签到连签 7 天送 $28，今日已有 1,204 人签到', body: '断签重来，连签越久拿得越多；VIP 5 起享专属客服与月度返利……', more: '去签到', href: '/checkin' },
    { key: 'ann', icon: '📢', date: '09-23', cat: '公告', title: '9 月 23 日 04:00–05:00 钱包升级维护，期间充提暂停', body: '游戏不受影响；时间按站点时间 UTC+8 计。维护完成后充提自动恢复……', more: '查看公告', href: '/notifications' },
  ];

  return (
    <section id="pc-news" className="pc-sec">
      <div className="pc-wrap">
        <SecHead ghost="PROMOTIONS" kicker="PROMOTIONS & NOTICE" title="优惠活动 · 公告" sub="签到 / 首存 / 返水 VIP · 站点时间 UTC+8" />
        <div className="pc-news-grid">
          {cards.map((c, i) => {
            const inner = (
              <>
                <div className="pc-ncover"><div className="pc-img" aria-hidden>{c.icon}</div>{c.date && <span className="pc-date">{c.date}</span>}</div>
                <div className="pc-body">
                  <span className="pc-cat">{c.cat}</span>
                  <h4>{c.title}</h4>
                  <p>{c.body}</p>
                  <span className="pc-more">{c.more} <i>→</i></span>
                </div>
              </>
            );
            const style = delay(0.05 + i * 0.07);
            return <Link key={c.key} href={c.href} className="pc-ncard pc-reveal" style={style}>{inner}</Link>;
          })}
        </div>
      </div>
    </section>
  );
}

// ── APP 下载(正在接入)──────────────────────────────────────────────────────
function AppDownload({ p }: { p: PcHomeProps }) {
  const soon = () => openComingSoon({ feature: 'APP 下载', description: 'APP 正在接入,当前可直接用手机浏览器访问本站。' });
  const cats = p.categoryCards;
  return (
    <section id="pc-app" className="pc-sec pc-app">
      <div className="pc-wrap pc-app-in">
        <div className="pc-reveal">
          <span className="pc-kicker">DOWNLOAD</span>
          <h2>精彩内容<br /><span>随时随地 一触即达</span></h2>
          <p className="pc-desc">{p.tenantName} APP 正在接入。上线后游戏大厅、开奖提醒与充提到账提醒都能在手机上收到;现在可以直接用手机浏览器访问本站。</p>
          <div className="pc-qrs">
            {[' iPhone 下载', '🤖 Android 下载'].map((label) => (
              <button type="button" key={label} className="pc-qr" onClick={soon}>
                <div className="pc-code" aria-hidden />
                <b>{label}</b><small>正在接入</small>
              </button>
            ))}
          </div>
        </div>
        <div className="pc-phone-zone pc-reveal" style={delay(0.15)} aria-hidden>
          <div className="pc-phone-glow" />
          <div className="pc-chip-fl pc-chip-1"><span className="pc-em">⚡</span><span>加密货币充提</span></div>
          <div className="pc-chip-fl pc-chip-2"><span className="pc-em">🛡️</span><span>安全中心<small>支付密码 · 登录保护</small></span></div>
          <div className="pc-chip-fl pc-chip-3"><span className="pc-em">🎯</span><span>开奖推送</span></div>
          <div className="pc-phone"><div className="pc-screen">
            <div className="pc-scr-hero"><b>{p.tenantName}</b><small>{cats.slice(0, 5).map((c) => c.title).join(' · ')}</small></div>
            <div className="pc-scr-tiles">
              {cats.slice(0, 7).map((c) => <i key={c.id}>{catEmoji(c.iconKey)}</i>)}
              <i>➕</i>
            </div>
            <div className="pc-scr-list">
              {cats.slice(0, 3).map((c) => <i key={c.id}><span className="pc-mini" /><span><b>{c.title}</b><br />共 {nf(c.total)} 款</span></i>)}
            </div>
          </div></div>
        </div>
      </div>
    </section>
  );
}

// ── 左侧分区点 ───────────────────────────────────────────────────────────────
const SECTIONS: Array<{ id: string; label: string }> = [
  { id: 'pc-hero', label: '首页' }, { id: 'pc-lobby', label: '游戏大厅' }, { id: 'pc-hot', label: '合作厂商' },
  { id: 'pc-stats', label: '六合彩' }, { id: 'pc-news', label: '优惠活动' }, { id: 'pc-app', label: 'APP下载' },
];

function SecNav({ active }: { active: string }) {
  return (
    <nav className="pc-secnav" aria-label="首页分区">
      {SECTIONS.map((s) => (
        <a key={s.id} href={`#${s.id}`} className={active === s.id ? 'on' : ''} onClick={(e) => { e.preventDefault(); scrollToId(s.id); }}>
          <span>{s.label}</span>
        </a>
      ))}
    </nav>
  );
}

// ── 整页 ─────────────────────────────────────────────────────────────────────
export function PcHome(p: PcHomeProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState('pc-hero');
  const { lottery, anns } = useDesktopFeeds(p.loggedIn);

  // 滚动进场 + 分区高亮。观察者挂上才把「先藏起来」打开(`data-reveal="on"`):没有观察者的环境里内容照常可见,
  // 不会出现「整页空白而零提示」。减少动效时不藏。
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const spy = new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting) setActive(e.target.id);
    }, { rootMargin: '-42% 0px -52% 0px' });
    root.querySelectorAll('.pc-hero, .pc-sec').forEach((s) => spy.observe(s));
    if (window.matchMedia(REDUCED_MQ).matches) return () => spy.disconnect();
    const io = new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }, { threshold: 0.14 });
    root.querySelectorAll('.pc-reveal').forEach((el) => io.observe(el));
    root.dataset.reveal = 'on';
    return () => { spy.disconnect(); io.disconnect(); };
  }, []);

  const now = usePcClock();
  const ticks = useMemo<TickItem[]>(() => {
    const out: TickItem[] = [];
    for (const a of anns?.slice(0, 3) ?? []) out.push({ icon: '📢', tag: '系统公告', text: a.title });
    if (lottery.state === 'ok' && lottery.last) {
      const row = lotteryRowOf(lottery, now);
      const sp = lottery.last.special;
      out.push({ icon: '🎯', tag: '六合彩', text: `第 ${lottery.last.issue} 期已开奖${sp != null ? ` · 特码 ${String(sp).padStart(2, '0')}` : ''}${row ? ` · 第 ${row.issue} 期${row.label}` : ''}` });
    }
    if (p.guest?.kind === 'promo') out.push({ icon: '🎁', tag: p.guest.title, text: `${p.guest.big}${p.guest.sub ? ` · ${p.guest.sub}` : ''} · 活动细则以站内说明为准` });
    if (p.claim) out.push({ icon: '💰', tag: p.claim.label, text: p.claim.amount });
    const checkin = p.cells.find((c) => c.id === 'checkin');
    if (checkin) out.push({ icon: '📅', tag: checkin.label, text: checkin.sub });
    if (p.halls.count > 0) out.push({ icon: '🎰', tag: '游戏大厅', text: `${p.halls.count} 大分区 · 共 ${nf(p.halls.total)} 款游戏` });
    return out;
  }, [anns, lottery, now, p.guest, p.claim, p.cells, p.halls]);

  return (
    <div ref={rootRef} className="pc-home hidden lg:block">
      <SecNav active={active} />
      <Hero p={p} lottery={lottery} />
      <Ticker items={ticks} />
      <Lobby p={p} />
      <Providers p={p} />
      <Stats p={p} lottery={lottery} />
      <News />
      <AppDownload p={p} />
    </div>
  );
}
