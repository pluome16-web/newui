'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { sfx } from '@/lib/sound';
import { Modal } from '@/components/ui/Modal';
import { CopyButton } from '@/components/ui/CopyButton';
import { GameHeader } from '@/components/games/GameHeader';
import { GameWallet } from '@/components/games/GameWallet';
import { readFresh, sendPlay, UNKNOWN_BET_TEXT, type PlayResult, type RecheckState } from '@/components/games/playRequest';
import { SoundToggle } from '@/components/SoundToggle';
import { openWallet } from '@/components/WalletModals';
import { PLINKO_TABLES, type PlinkoRisk } from '@/games/plinkoTables';
import { CountUp } from './CountUp';
import {
  PlinkoCanvas, DiceCanvas, LimboCanvas, CoinflipCanvas,
  prefersReducedMotion, type PlinkoDrop,
} from './GameCanvases';
import { useSiteTime } from '@/components/aurora/SiteTime';
// 可验证窗口:承诺天数与归档口径同源(detailRetention 无 IO,可进客户端包)
import { VERIFY_WINDOW_DAYS } from '@/lib/detailRetention';
import { formatUsd } from '@/lib/money';
import { formatRoundNo } from '@/lib/roundNoSpec';
import { LeftOutlined, SafetyOutlined, WalletOutlined } from '@/components/ui/icons';
import { openComingSoon } from '@/components/aurora/MobileFeedback';

// ---------- types ----------
interface SeedInfo { serverSeedHash: string; clientSeed: string; nonce: number }
interface HistoryRow {
  id: string; nonce: number; currency: string; betAmount: string; payoutAmount: string;
  params: Record<string, unknown>; result: Record<string, unknown>;
  clientSeed: string; serverSeedHash: string; serverSeed: string | null; createdAt: string;
}
interface Props { gameCode: string; gameName: string; emoji: string; houseEdgeBps: number; vipTag?: string | null; wagerTag?: string | null }

// ---------- helpers ----------
function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
function str(v: unknown, fallback = ''): string { return typeof v === 'string' ? v : fallback; }
function fmtMult(n: number): string {
  return `×${n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;
}
export function GamePlay({ gameCode, gameName, emoji, houseEdgeBps, vipTag, wagerTag }: Props) {
  const t = useSiteTime();

  const router = useRouter();
  const edge = houseEdgeBps;

  const [amount, setAmount] = useState('10');
  const [balance, setBalance] = useState<string>('');
  const [seed, setSeed] = useState<SeedInfo | null>(null);
  const [history, setHistory] = useState<HistoryRow[] | null>(null); // null = 加载中
  const [playing, setPlaying] = useState(false);
  const [settling, setSettling] = useState(false); // 演绎动画中(Plinko)
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<PlayResult | null>(null);
  // 上一注没收到结果(可能已成局、已扣款):非 null 时投注区显示核对提示,值 = 重新取数走到哪一步。
  const [unknownBet, setUnknownBet] = useState<RecheckState | null>(null);
  // 重取与下一注的先后闸:玩家又下了一注时,先发的那次重取晚回来也不许盖掉新余额。
  const recheckRun = useRef(0);
  const historyRef = useRef<HTMLDivElement>(null);
  const [roundKey, setRoundKey] = useState(0);
  const [fairOpen, setFairOpen] = useState(false);
  const [nextClientSeed, setNextClientSeed] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  // 电脑端(≥1024px)右侧 300px 侧板(原型 `NFGG-PC-自研游戏.html` 的 `.side`):投注 / 自动 / 记录 三个页签,
  // <1280 折成 52px 竖条、点开浮出。**纯展示状态** —— 投注表单与「我的投注」还是下面那两块原有的 DOM,
  // 电脑端只按页签给它们加 `lg:hidden`;手机上这两个 state 不影响任何东西。
  const [pcTab, setPcTab] = useState<'bet' | 'auto' | 'log'>('bet');
  const [pcSideOpen, setPcSideOpen] = useState(false);
  // 电脑端游戏头「▤」钮(原型 `#sideBtn` 切 `data-side`):整块侧板收起 / 放回,各屏宽同一语义。只影响电脑端显示,不碰下注状态。
  const [pcSideOff, setPcSideOff] = useState(false);

  // per-game params
  const [diceTarget, setDiceTarget] = useState(50);
  const [diceDir, setDiceDir] = useState<'over' | 'under'>('over');
  const [limboTarget, setLimboTarget] = useState('2');
  const [coinSide, setCoinSide] = useState<'heads' | 'tails'>('heads');
  const [plinkoRows, setPlinkoRows] = useState<8 | 12 | 16>(12);
  const [plinkoRisk, setPlinkoRisk] = useState<PlinkoRisk>('medium');

  /** 重取余额。返回取没取到;`current` 说「已过时」时丢掉这次结果。 */
  const loadWallet = useCallback(async (current: () => boolean = () => true) => {
    const data = await readFresh<{ display: string }>('/api/wallet');
    if (data && current()) setBalance(data.display);
    return data !== null;
  }, []);

  /** 重取种子与「我的投注」。返回取没取到。 */
  const loadState = useCallback(async (current: () => boolean = () => true) => {
    const data = await readFresh<{ seed: SeedInfo; history?: HistoryRow[] }>(`/api/games/${gameCode}/state`);
    if (!current()) return data !== null;
    if (data) { setSeed(data.seed); setHistory(data.history ?? []); }
    else setHistory((h) => h ?? []);
    return data !== null;
  }, [gameCode]);

  useEffect(() => { loadWallet(); loadState(); }, [loadWallet, loadState]);

  /** 上一注结果不明时重新取余额和「我的投注」。只读,绝不重发下注。 */
  const recheck = useCallback(async () => {
    const run = ++recheckRun.current;
    const current = () => run === recheckRun.current;
    setUnknownBet('checking');
    const [gotBalance, gotState] = await Promise.all([loadWallet(current), loadState(current)]);
    if (!current()) return;
    setUnknownBet(gotBalance && gotState ? 'fresh' : 'stale');
    if (gotBalance) window.dispatchEvent(new Event('wallet:changed')); // 游戏头的余额是另一份,一起更新
  }, [loadWallet, loadState]);

  // 还没取到最新的:网络一恢复就自动再取一次(按钮仍在,不只靠这个事件)。
  useEffect(() => {
    if (unknownBet !== 'stale') return;
    const onOnline = () => void recheck();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [unknownBet, recheck]);

  // ---------- derived stats ----------
  const amtNum = Number(amount);
  const balNum = Number(balance);
  const stats = useMemo(() => {
    switch (gameCode) {
      case 'dice': {
        const chance = diceDir === 'over' ? 100 - diceTarget : diceTarget;
        const mult = chance > 0 ? Math.floor((100 / chance) * (1 - edge / 10000) * 10000) / 10000 : 0;
        return { chance: `${chance.toFixed(0)}%`, mult, multLabel: fmtMult(mult), potential: amtNum * mult, potentialLabel: '可赢' };
      }
      case 'limbo': {
        const t = Number(limboTarget) || 0;
        const chance = t >= 1.01 ? Math.floor((1 / t) * (1 - edge / 10000) * 10000) / 100 : 0;
        return { chance: `${chance.toFixed(2)}%`, mult: t, multLabel: t >= 1.01 ? fmtMult(t) : '—', potential: t >= 1.01 ? amtNum * t : NaN, potentialLabel: '可赢' };
      }
      case 'coinflip': {
        const mult = Math.floor(2 * (1 - edge / 10000) * 10000) / 10000;
        return { chance: '50%', mult, multLabel: fmtMult(mult), potential: amtNum * mult, potentialLabel: '可赢' };
      }
      case 'plinko': {
        const top = Math.max(...PLINKO_TABLES[plinkoRisk][plinkoRows]);
        return { chance: '—', mult: top, multLabel: fmtMult(top), potential: amtNum * top, potentialLabel: '最高可赢' };
      }
      default:
        return { chance: '—', mult: 0, multLabel: '—', potential: NaN, potentialLabel: '可赢' };
    }
  }, [gameCode, diceTarget, diceDir, limboTarget, plinkoRows, plinkoRisk, edge, amtNum]);

  const amountValid = Number.isFinite(amtNum) && amtNum > 0;
  const insufficient = amountValid && Number.isFinite(balNum) && balNum < amtNum;
  const checking = unknownBet === 'checking'; // 核对期间(至多几秒)先不收下一注:余额还是旧的
  const busy = playing || settling || checking;
  const gameSub = [vipTag, wagerTag].filter(Boolean).join(' · ') || '原创游戏';

  function buildParams(): Record<string, unknown> {
    switch (gameCode) {
      case 'dice': return { target: diceTarget, direction: diceDir };
      case 'limbo': return { target: Number(limboTarget) };
      case 'coinflip': return { side: coinSide };
      case 'plinko': return { rows: plinkoRows, risk: plinkoRisk };
      default: return {};
    }
  }

  const play = useCallback(async () => {
    if (busy || !amountValid || insufficient) return;
    setError(null);
    setUnknownBet(null);
    recheckRun.current += 1;
    setPlaying(true);
    sfx.bet();
    try {
      const reply = await sendPlay(gameCode, { amount, params: buildParams() });
      if (reply.kind === 'rejected') { setError(reply.message); return; }
      if (reply.kind === 'unknown') {
        setLast(null); // 画面上还留着更早那一局的「赢了 / 未中奖」,不能让它看起来像这一注的结果
        // 电脑端侧板可能收着或停在别的页签(空格也能下注),提示得让玩家看得见。
        setPcTab('bet'); setPcSideOff(false); setPcSideOpen(true);
        void recheck();
        return;
      }
      const data = reply.data;
      setLast(data);
      setRoundKey((k) => k + 1);
      if (gameCode === 'plinko' && !prefersReducedMotion()) setSettling(true); // 等小球落槽再放胜负音
      else { if (data.win) sfx.win(); else sfx.lose(); }
      setBalance(data.balanceAfter);
      await loadState();
      window.dispatchEvent(new Event('wallet:changed'));
      router.refresh();
    } finally {
      setPlaying(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, amountValid, insufficient, amount, gameCode, diceTarget, diceDir, limboTarget, coinSide, plinkoRows, plinkoRisk]);

  // 空格快速下注(G3;输入框聚焦时除外)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const tag = (document.activeElement?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      // 焦点在「结果不明」提示的按钮上时,空格是按那个按钮,不许变成又下一注。
      if (document.activeElement?.closest('[data-unknown-bet]')) return;
      e.preventDefault();
      play();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [play]);

  /** 去「我的投注」:电脑端是侧板里的一个页签,手机是页面里的一块。两步都做,各自在另一种宽度下没有效果。 */
  function showMyBets() {
    setPcTab('log');
    historyRef.current?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  }

  async function rotateSeed() {
    setError(null);
    try {
      const res = await fetch('/api/games/seed/rotate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(nextClientSeed ? { clientSeed: nextClientSeed } : {}),
      });
      const json = await res.json();
      if (!json.ok) { setError(json.error || '轮换种子失败'); return; }
      setNextClientSeed('');
      await loadState();
    } catch { setError('网络错误,请重试'); }
  }

  // ---------- canvas result adapters ----------
  const r = last?.result ?? {};
  const plinkoDrop: PlinkoDrop | null = last && gameCode === 'plinko'
    ? { path: (r.path as number[]) ?? [], bucket: num(r.bucket), multiplier: num(r.multiplier), win: last.win, roundKey }
    : null;

  const recent = (history ?? []).slice(0, 5);

  return (
    <div id="inhouse-game" className="nfgg-inhouse-game space-y-4 pc-gpage pc-own" data-pc-side={pcSideOff ? 'off' : pcSideOpen ? 'open' : undefined}>
      {/* header(统一游戏头组件:自研/三方/分类页共用)—— 只保留返回/名称/分类,
          RTP/抽水与公平验证按钮移到「我的投注」区块头(见下方)。 */}
      <div className="nfgg-inhouse-mobile-head lg:hidden">
        <Link href="/games" aria-label="返回游戏厅" className="nfgg-inhouse-back"><LeftOutlined /></Link>
        <div className="nfgg-inhouse-title">
          <h1><span aria-hidden>{emoji}</span>{gameName}</h1>
          <p>{gameSub}</p>
        </div>
        <div className="nfgg-inhouse-head-balance" aria-label="余额">
          <span>余额</span><b>{balance ? formatUsd(balance) : '…'}</b>
        </div>
        <button type="button" className="nfgg-inhouse-wallet-button" aria-label="充值" onClick={() => openWallet('deposit')}><WalletOutlined /></button>
      </div>
      <div className="hidden lg:block pc-own-head">
        <GameHeader backHref="/games" icon={emoji} name={gameName} sub={gameSub} right={<GameWallet fullscreenTargetId="inhouse-game" pcSide={{ on: !pcSideOff, onToggle: () => { setPcSideOpen(false); setPcSideOff((o) => !o); } }} />} pc={{ vendor: '本站自研' }} />
      </div>

      {/* ===== 电脑端侧板外框(≥1024px):折叠竖条 + 页签条。三个页签的内容见下面各自那块 ===== */}
      <aside className="pc-side hidden lg:flex" aria-label="投注面板">
        <div className="pc-fold">
          <button type="button" data-fold title={pcSideOpen ? '收起' : '展开投注面板'} aria-label={pcSideOpen ? '收起投注面板' : '展开投注面板'}
            onClick={() => setPcSideOpen((o) => !o)}>🎯</button>
          {!pcSideOpen && (
            <button type="button" title="记录" aria-label="展开记录" onClick={() => { setPcTab('log'); setPcSideOpen(true); }}>🧾</button>
          )}
        </div>
        <div className="pc-sh" role="tablist">
          {([['bet', '投注'], ['auto', '自动'], ['log', '记录']] as const).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={pcTab === k} className={pcTab === k ? 'on' : undefined} onClick={() => setPcTab(k)}>{label}</button>
          ))}
        </div>
      </aside>
      {/* 「自动」页签:系统还没有自动投注 → 照原型画出来,按钮走「正在接入」,不下注、不扣款。输入框不预填任何数字。 */}
      {pcTab === 'auto' && (
        <div className="pc-side-pane pc-auto hidden lg:flex">
          <div className="pc-lab"><span>自动投注</span><span className="pc-soon">正在接入</span></div>
          <label className="pc-auto-row">局数<input disabled placeholder="—" /><small>局</small></label>
          <label className="pc-auto-row">赢后停止<input disabled placeholder="—" /><small>USD</small></label>
          <label className="pc-auto-row">输后停止<input disabled placeholder="—" /><small>USD</small></label>
          <button type="button" className="pc-go" onClick={() => openComingSoon({ feature: '自动投注', description: '自动投注正在接入,目前请在「投注」页签手动下注。' })}>开始自动投注</button>
          <p className="pc-rules">自动投注接入后,沿用「投注」页签的金额与玩法设置。</p>
        </div>
      )}

      <div className="nfgg-inhouse-game-layout grid grid-cols-1 gap-3.5 lg:grid-cols-[330px_1fr]">
        {/* ===== bet panel(移动端吸底) ===== */}
        {/* 面板高度(~470px)吸底会盖住画布,移动端保持文档流:画布在上完整可见,下滑即达面板 */}
        <div className={`nfgg-inhouse-bet glass order-2 flex flex-col gap-3.5 rounded-3xl p-4 lg:order-1 pc-side-pane${pcTab !== 'bet' ? ' lg:hidden' : ''}`}>
          <div>
            <div className="mb-2 flex items-baseline justify-between">
              <span className="text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>投注金额 · USD</span>
              <span className="font-mono text-xs font-bold tabular-nums">余额 {balance ? formatUsd(balance) : '…'}</span>
            </div>
            <div className="flex gap-2">
              <input
                className="min-w-0 flex-1 rounded-xl border px-3 py-2.5 font-mono text-sm font-bold tabular-nums outline-none transition-shadow focus:ring-2 focus:ring-[color:var(--au-ring)]"
                style={{ background: 'var(--au-chip)', borderColor: 'var(--au-hair)', color: 'var(--au-ink)' }}
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                aria-label="投注金额"
              />
              <button className="au-seg" data-outline="true" onClick={() => { sfx.click(); setAmount((a) => String((Number(a) || 0) / 2)); }}>½</button>
              <button className="au-seg" data-outline="true" onClick={() => { sfx.click(); setAmount((a) => String((Number(a) || 0) * 2)); }}>2×</button>
              <button className="au-seg" data-outline="true" onClick={() => { sfx.click(); if (Number.isFinite(balNum) && balNum > 0) setAmount(String(balNum)); }}>最大</button>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {[10, 50, 100].map((v) => (
                <button key={v} className="au-seg" data-outline="true" data-active={amtNum === v} onClick={() => { sfx.click(); setAmount(String(v)); }}>{formatUsd(v)}</button>
              ))}
            </div>
          </div>

          {/* per-game controls */}
          <div className="border-t pt-3.5" style={{ borderColor: 'var(--au-hair)' }}>
            {gameCode === 'dice' && (
              <div className="space-y-3.5">
                <div className="grid grid-cols-2 gap-2">
                  <button className={diceDir === 'under' ? 'au-btn au-btn-sm' : 'au-ghost au-btn-sm'} onClick={() => { sfx.click(); setDiceDir('under'); }}>买小 · 低于</button>
                  <button className={diceDir === 'over' ? 'au-btn au-btn-sm' : 'au-ghost au-btn-sm'} onClick={() => { sfx.click(); setDiceDir('over'); }}>买大 · 高于</button>
                </div>
                <div>
                  <div className="mb-1.5 flex justify-between text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>
                    <span>目标值</span><span className="font-mono tabular-nums" style={{ color: 'var(--au-ink)' }}>{diceTarget}</span>
                  </div>
                  <input type="range" min={2} max={98} value={diceTarget} onChange={(e) => setDiceTarget(Number(e.target.value))} className="w-full" style={{ accentColor: 'var(--au-acc-from)' }} aria-label="目标值" />
                </div>
              </div>
            )}
            {gameCode === 'limbo' && (
              <div className="space-y-2">
                <span className="text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>目标倍数</span>
                <input
                  className="w-full rounded-xl border px-3 py-2.5 font-mono text-sm font-bold tabular-nums outline-none"
                  style={{ background: 'var(--au-chip)', borderColor: 'var(--au-hair)', color: 'var(--au-ink)' }}
                  inputMode="decimal" value={limboTarget} onChange={(e) => setLimboTarget(e.target.value)} placeholder="1.01 ~ 1000000" aria-label="目标倍数"
                />
                <div className="grid grid-cols-4 gap-2">
                  {['1.5', '2', '5', '100'].map((v) => (
                    <button key={v} className="au-seg" data-outline="true" data-active={limboTarget === v} onClick={() => { sfx.click(); setLimboTarget(v); }}>×{v}</button>
                  ))}
                </div>
              </div>
            )}
            {gameCode === 'coinflip' && (
              <div className="grid grid-cols-2 gap-2">
                <button className={coinSide === 'heads' ? 'au-btn au-btn-sm' : 'au-ghost au-btn-sm'} onClick={() => { sfx.click(); setCoinSide('heads'); }}>正面</button>
                <button className={coinSide === 'tails' ? 'au-btn au-btn-sm' : 'au-ghost au-btn-sm'} onClick={() => { sfx.click(); setCoinSide('tails'); }}>反面</button>
              </div>
            )}
            {gameCode === 'plinko' && (
              <div className="space-y-3">
                <div>
                  <p className="mb-1.5 text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>风险</p>
                  <div className="grid grid-cols-3 gap-2">
                    {(['low', 'medium', 'high'] as const).map((k) => (
                      <button key={k} className="au-seg" data-outline="true" data-active={plinkoRisk === k} onClick={() => { sfx.click(); setPlinkoRisk(k); }}>
                        {k === 'low' ? '低' : k === 'medium' ? '中' : '高'}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="mb-1.5 text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>排数</p>
                  <div className="grid grid-cols-3 gap-2">
                    {([8, 12, 16] as const).map((k) => (
                      <button key={k} className="au-seg" data-outline="true" data-active={plinkoRows === k} onClick={() => { sfx.click(); setPlinkoRows(k); }}>{k}</button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* stats */}
          <div className="grid grid-cols-3 gap-2">
            <StatBox label="胜率" value={stats.chance} />
            <StatBox label={gameCode === 'plinko' ? '顶格赔率' : '赔率'} value={stats.multLabel} />
            <StatBox label={stats.potentialLabel} value={amountValid ? formatUsd(stats.potential) : '—'} up />
          </div>

          {error && (
            <p className="rounded-xl px-3 py-2 text-xs font-semibold" style={{ background: 'rgba(255,125,156,.12)', color: 'var(--au-down)' }} role="alert">{error}</p>
          )}

          {unknownBet && (
            <div data-unknown-bet={unknownBet} className="space-y-2 rounded-xl px-3 py-2.5" style={{ background: 'rgba(255,125,156,.12)' }}>
              <p className="text-xs font-semibold leading-relaxed" style={{ color: 'var(--au-down)' }} role="alert">{UNKNOWN_BET_TEXT[unknownBet]}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="au-ghost au-btn-sm" disabled={checking} onClick={() => void recheck()}>
                  {checking ? '读取中…' : '刷新余额和投注'}
                </button>
                <button type="button" className="au-ghost au-btn-sm" onClick={showMyBets}>查看我的投注</button>
              </div>
            </div>
          )}

          {insufficient ? (
            <button className="au-btn w-full !h-12" onClick={() => openWallet('deposit')}>余额不足 · 去充值</button>
          ) : (
            <button className="au-btn w-full !h-12 flex-col !gap-0.5" disabled={busy || !amountValid} onClick={play}>
              <span className="text-[15px]">{checking ? '核对中…' : busy ? '开奖中…' : amountValid ? `投注 ${formatUsd(amtNum)}` : '输入金额'}</span>
              {!busy && <span className="hidden font-mono text-[9px] font-semibold opacity-70 lg:block">SPACE 快速下注</span>}
            </button>
          )}
        </div>

        {/* ===== canvas ===== */}
        <div className="nfgg-inhouse-stage glass relative order-1 flex min-h-[232px] flex-col rounded-3xl p-4 pb-6 lg:order-2 lg:min-h-[380px] pc-own-stage">
          {/* 电脑端舞台右上角的公平性入口(原型 `.stage .fair`):点开就是下面那个「可证明公平」弹窗,下一局 Nonce 取自真实种子状态。 */}
          <button type="button" className="pc-fair hidden lg:flex" onClick={() => { sfx.click(); setFairOpen(true); }}>
            公平性 <b>✓ 可验证</b>{seed ? <> · 下一局 Nonce <span>#{seed.nonce}</span></> : null}
          </button>
          {/* 「最近结果」角标**保留** —— 设计稿那一版把它整块删掉了,而它是玩家判断手气的唯一即时信息。 */}
          {recent.length > 0 && (
            <div className="absolute right-3.5 top-3.5 z-[3] flex gap-1.5 pc-ghist" aria-label="最近结果">
              {recent.map((h) => {
                const win = Number(h.payoutAmount) > 0;
                return (
                  <span key={h.id} className="rounded-pill px-2 py-1 font-mono text-[10px] font-extrabold"
                    style={{ background: 'var(--au-chip)', color: win ? 'var(--au-up)' : 'var(--au-sub)' }}>
                    {resultShort(gameCode, h.result)}
                  </span>
                );
              })}
            </div>
          )}

          <div className="flex flex-1 items-center justify-center">
            {gameCode === 'plinko' && (
              <PlinkoCanvas rows={plinkoRows} risk={plinkoRisk} drop={plinkoDrop}
                onSettled={() => { setSettling(false); if (last) { if (last.win) sfx.win(); else sfx.lose(); } }} />
            )}
            {gameCode === 'dice' && (
              <DiceCanvas target={diceTarget} dir={diceDir} onTarget={setDiceTarget}
                result={last ? { roll: num(r.roll), win: last.win, roundKey } : null} />
            )}
            {gameCode === 'limbo' && (
              <LimboCanvas target={Number(limboTarget) || 0}
                result={last ? { crash: num(r.crash), win: last.win, roundKey } : null} />
            )}
            {gameCode === 'coinflip' && (
              <CoinflipCanvas side={coinSide}
                result={last ? { landed: str(r.landed) === 'tails' ? 'tails' : 'heads', win: last.win, roundKey } : null} />
            )}
          </div>

          {recent.length > 0 && (
            <div className="nfgg-inhouse-recent no-scrollbar flex gap-1.5 pc-ghist-m" aria-label="最近结果">
              {recent.map((h) => {
                const win = Number(h.payoutAmount) > 0;
                return (
                  <span key={h.id} className="rounded-full px-2 py-1 font-mono text-[9.5px] font-extrabold"
                    style={{ background: 'var(--au-chip)', color: win ? 'var(--au-up)' : 'var(--au-sub)' }}>
                    {resultShort(gameCode, h.result)}
                  </span>
                );
              })}
            </div>
          )}

          {/* result strip:结果一行 + 注单号一行(T07)。两样并成一行在 375px 放不下
              (约需 420px、画布内宽约 310px),所以注单号单独一行;每一行自己都不折、不撑宽。 */}
          {last && !settling && (
            <div key={`res-${roundKey}`} className={`mt-2 border-t pt-3 ${last.win ? 'animate-win-pop' : 'animate-shake'}`} style={{ borderColor: 'var(--au-hair)' }}>
              <div className="flex items-baseline justify-center gap-3">
                <span className="font-mono text-2xl font-extrabold tabular-nums" style={{ color: last.win ? 'var(--au-up)' : 'var(--au-down)' }}>
                  <CountUp target={last.multiplier} ms={prefersReducedMotion() ? 0 : 500} format={fmtMult} />
                </span>
                <span className="text-sm font-bold" style={{ color: last.win ? 'var(--au-up)' : 'var(--au-sub)' }}>
                  {last.win ? `赢了 +${formatUsd(last.payout)}` : '未中奖'}
                </span>
              </div>
              {last.roundNo && (
                <div className="mt-1.5 flex min-w-0 items-center justify-center gap-1.5 text-xs" style={{ color: 'var(--au-sub)' }} data-testid="settle-round-no">
                  <span className="shrink-0">注单号</span>
                  <span className="min-w-0 truncate font-mono tabular-nums" style={{ color: 'var(--au-ink)' }}>{formatRoundNo(last.roundNo)}</span>
                  <CopyButton value={formatRoundNo(last.roundNo)} className="shrink-0" />
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ===== history ===== */}
      <div ref={historyRef} className={`nfgg-inhouse-history glass overflow-hidden rounded-3xl pc-side-pane pc-log${pcTab !== 'log' ? ' lg:hidden' : ''}`}>
        <div className="nfgg-inhouse-history-head flex flex-wrap items-center gap-2 px-4 pb-1 pt-3">
          <h2 className="flex-1 text-sm font-extrabold">我的投注</h2>
          <span className="au-cap !py-1.5 text-xs" style={{ color: 'var(--au-sub)' }}>
            RTP {(100 - edge / 100).toFixed(2)}% · 抽水 {(edge / 100).toFixed(2)}%
          </span>
          <span className="hidden lg:inline-flex"><SoundToggle /></span>
          <button className="nfgg-inhouse-fair au-ghost au-btn-sm shrink-0" onClick={() => { sfx.click(); setFairOpen(true); }}><SafetyOutlined /> 可证明公平</button>
        </div>
        <div className="hidden grid-cols-[.6fr_.9fr_1.2fr_1fr_.5fr] gap-2 px-4 py-2 font-mono text-[10px] font-semibold uppercase tracking-[.12em] lg:grid" style={{ color: 'var(--au-sub)' }}>
          <span>Nonce</span><span>投注</span><span>结果</span><span className="text-right">派彩</span><span className="text-right">验证</span>
        </div>
        {history === null ? (
          <div className="space-y-2 px-4 pb-4">{[0, 1, 2].map((i) => <div key={i} className="au-skel h-8" />)}</div>
        ) : history.length === 0 ? (
          <p className="px-4 pb-6 pt-2 text-center text-sm" style={{ color: 'var(--au-sub)' }}>还没有记录,打出你的第一局</p>
        ) : (
          history.slice(0, 20).map((h) => {
            const win = Number(h.payoutAmount) > 0;
            const open = expanded === h.id;
            return (
              <div key={h.id} className="border-t" style={{ borderColor: 'var(--au-hair)' }}>
                <button
                  className="nfgg-inhouse-history-row w-full px-4 py-2.5 text-left font-mono text-xs font-semibold transition-colors hover:bg-[var(--au-navon)]"
                  onClick={() => setExpanded(open ? null : h.id)}
                  aria-expanded={open}
                >
                  <span className="nfgg-inhouse-history-mobile lg:hidden">
                    <span className="nfgg-inhouse-history-primary"><i>#{h.nonce}</i><b>{describeResult(gameCode, h.result)}</b><strong data-win={win}>{win ? `+${formatUsd(h.payoutAmount)}` : `−${formatUsd(h.betAmount)}`}</strong></span>
                    <span className="nfgg-inhouse-history-meta"><i>投注 {formatUsd(h.betAmount)}</i><i>{t.dateTimeSec(h.createdAt)}</i><em>{open ? '收起 ▴' : '展开 ▾'}</em></span>
                  </span>
                  <span className="hidden grid-cols-[.6fr_.9fr_1.2fr_1fr_.5fr] items-center gap-2 lg:grid">
                    <span style={{ color: 'var(--au-sub)' }}>#{h.nonce}</span>
                    <span>{formatUsd(h.betAmount)}</span>
                    <span style={{ color: win ? 'var(--au-up)' : 'var(--au-sub)' }}>{describeResult(gameCode, h.result)}</span>
                    <span className="text-right tabular-nums" style={{ color: win ? 'var(--au-up)' : 'var(--au-sub)' }}>{win ? `+${formatUsd(h.payoutAmount)}` : `−${formatUsd(h.betAmount)}`}</span>
                    <span className="text-right" style={{ color: 'var(--au-tag)', fontFamily: 'var(--font-body)' }}>{open ? '收起 ▴' : '展开 ▾'}</span>
                  </span>
                </button>
                {open && (
                  <div className="grid gap-2 px-4 pb-3 sm:grid-cols-2">
                    <SeedField label="服务器种子哈希(下注前承诺)" value={h.serverSeedHash} />
                    <SeedField label="服务器种子(轮换后揭示)" value={h.serverSeed ?? '轮换种子后可见'} copy={!!h.serverSeed} />
                    <SeedField label="客户端种子" value={h.clientSeed} />
                    <SeedField label={`Nonce / 时间`} value={`${h.nonce} · ${t.dateTimeSec(h.createdAt)}`} copy={false} />
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* ===== fair modal ===== */}
      <Modal open={fairOpen} onClose={() => setFairOpen(false)} title="🛡 可证明公平" maxWidth="max-w-xl">
        <div className="space-y-3">
          <p className="text-xs leading-relaxed" style={{ color: 'var(--au-sub)' }}>
            每局结果 = HMAC-SHA256(服务器种子, 客户端种子:Nonce)。服务器种子的哈希在下注前公示(承诺),轮换后揭示原文,任何人可复算历史局。历史局的验证数据(种子/参数)自结算起至少保留 {VERIFY_WINDOW_DAYS} 天。
          </p>
          <SeedField label="服务器种子哈希" value={seed?.serverSeedHash ?? '—'} />
          <SeedField label="客户端种子" value={seed?.clientSeed ?? '—'} />
          <SeedField label="Nonce(下一局)" value={seed ? String(seed.nonce) : '—'} copy={false} />
          <div className="flex flex-col gap-2 border-t pt-3 sm:flex-row" style={{ borderColor: 'var(--au-hair)' }}>
            <input
              className="min-w-0 flex-1 rounded-xl border px-3 py-2 font-mono text-xs outline-none"
              style={{ background: 'var(--au-chip)', borderColor: 'var(--au-hair)', color: 'var(--au-ink)' }}
              placeholder="自定义新客户端种子(可选)"
              value={nextClientSeed}
              onChange={(e) => setNextClientSeed(e.target.value)}
            />
            <button className="au-btn au-btn-sm shrink-0" onClick={rotateSeed}>轮换种子</button>
          </div>
          <p className="text-xs" style={{ color: 'var(--au-sub)' }}>轮换后,上一个服务器种子会在「我的投注」每行展开处揭示。</p>
        </div>
      </Modal>
    </div>
  );
}

// ---------- small pieces ----------
function StatBox({ label, value, up }: { label: string; value: string; up?: boolean }) {
  return (
    <div className="rounded-xl px-2.5 py-2" style={{ background: 'var(--au-chip)' }}>
      <p className="text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>{label}</p>
      <p className="mt-1 truncate font-mono text-sm font-extrabold tabular-nums" style={{ color: up ? 'var(--au-up)' : 'var(--au-ink)' }}>{value}</p>
    </div>
  );
}

function SeedField({ label, value, copy = true }: { label: string; value: string; copy?: boolean }) {
  return (
    <div className="rounded-xl px-3 py-2.5" style={{ background: 'var(--au-chip)' }}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>{label}</span>
        {copy && value !== '—' && <CopyButton value={value} label="" className="!px-1.5" />}
      </div>
      <p className="truncate font-mono text-xs" title={value}>{value}</p>
    </div>
  );
}

function describeResult(gameCode: string, result: Record<string, unknown>): string {
  switch (gameCode) {
    case 'dice': return `掷出 ${num(result.roll).toFixed(2)}`;
    case 'limbo': return `崩盘 ×${num(result.crash).toFixed(2)}`;
    case 'coinflip': return result.landed === 'heads' ? '正面' : '反面';
    case 'plinko': return `${fmtMult(num(result.multiplier))} · 槽 ${num(result.bucket)}`;
    default: return '—';
  }
}

function resultShort(gameCode: string, result: Record<string, unknown>): string {
  switch (gameCode) {
    case 'dice': return num(result.roll).toFixed(0);
    case 'limbo': return `×${num(result.crash).toFixed(1)}`;
    case 'coinflip': return result.landed === 'heads' ? '正' : '反';
    case 'plinko': return fmtMult(num(result.multiplier));
    default: return '·';
  }
}
