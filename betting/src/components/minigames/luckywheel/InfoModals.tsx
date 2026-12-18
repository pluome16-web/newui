'use client';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Modal } from '@/components/ui/Modal';
import { formatUsd } from '@/lib/money';
import {
  MinigameApiError, rotateSeed, verifyRound,
  type RoundView, type SeedView, type WheelConfigView, type WheelParamsView, type WheelResultView, type WheelTierView,
} from '@/components/minigames/api';
import { bpsPct, cents, multiplier, ratioPct, yuan } from './engine/wheelMath';
import * as sfx from './engine/audio';
import { copyText } from '@/components/ui/clipboard';
import { formatRoundNo } from '@/lib/roundNoSpec';

// 规则 / 赔率 / 公平性三个说明弹窗,走平台 ui/Modal(portal 挂在 body 上)。
// 内容外面包一层 .lw-root.lw-portal,作用域样式才匹配得上。

export type WheelRound = RoundView<WheelParamsView, WheelResultView>;

function minMax(prizes: string[]): { lo: bigint; hi: bigint } {
  const cs = prizes.map(cents);
  return {
    lo: cs.reduce((m, x) => (x < m ? x : m), cs[0] ?? 0n),
    hi: cs.reduce((m, x) => (x > m ? x : m), 0n),
  };
}

function Scope({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className="lw-root lw-portal">
      <div className={`lw-sheet ${className}`}>{children}</div>
    </div>
  );
}

export function HelpModal({ open, onClose, config }: { open: boolean; onClose: () => void; config: WheelConfigView }) {
  const modes = config.times.map((t) => (t === 1 ? '抽1次' : `${t}连抽`)).join(' / ');
  return (
    <Modal open={open} onClose={onClose} title="活动规则" maxWidth="max-w-md">
      <Scope className="lw-sheet-help">
        <ol className="lw-help-list">
          <li>选一档转盘,每抽一次按该档单价扣款;中奖金额<b>直接进余额</b>,无需领取。</li>
          <li>转盘上的十个格子全是奖额,<b>每一抽都有奖</b>。三档的单价与奖额区间:</li>
        </ol>
        <ul className="lw-help-tiers">
          {config.tiers.map((t) => {
            const { lo, hi } = minMax(t.prizes);
            return (
              <li key={t.id} className={`lw-help-tier lw-tone-${t.id}`}>
                <span className="lw-help-tier-name">{t.name}</span>
                <span className="lw-help-tier-cost">{formatUsd(t.cost)} / 次</span>
                <span className="lw-help-tier-range">{formatUsd(yuan(lo))} ~ {formatUsd(yuan(hi))}</span>
              </li>
            );
          })}
        </ul>
        <ol className="lw-help-list" start={3}>
          <li>可选 {modes};本次扣款 = 单价 × 抽数,连抽逐抽结算,结果一次性公布。</li>
          <li>理论返还率(长期平均值,单局结果随机):</li>
        </ol>
        <ul className="lw-help-rtp">
          {config.tiers.map((t) => (
            <li key={t.id}>
              {t.name}
              <b>{bpsPct(t.rtpBps)}</b>
            </li>
          ))}
        </ul>
        <ol className="lw-help-list" start={5}>
          <li>
            可证明公平:每一局的结果由服务器种子、你的客户端种子与局序号(nonce)共同算出。
            下注前公示服务器种子的哈希;轮换种子后公开种子原文,任何人都能用它复算每一局、核对哈希。
            查看与验证请打开「公平性」。
          </li>
        </ol>
        <button type="button" className="lw-cap lw-sheet-ok" onClick={onClose}>
          知道了
        </button>
      </Scope>
    </Modal>
  );
}

export function OddsModal({ open, onClose, config, tierId }: {
  open: boolean; onClose: () => void; config: WheelConfigView; tierId: WheelTierView['id'];
}) {
  const [active, setActive] = useState(tierId);
  useEffect(() => {
    if (open) setActive(tierId);
  }, [open, tierId]);
  const current = config.tiers.find((t) => t.id === active) ?? config.tiers[0];
  const total = BigInt(config.weights.reduce((a, b) => a + b, 0));

  return (
    <Modal open={open && !!current} onClose={onClose} title="赔率 · 返还率" maxWidth="max-w-md">
      {current ? (
        <Scope className="lw-sheet-odds">
          <div className="lw-odds-hero">
            <span className="lw-odds-hero-tag">{current.name} 理论返还率</span>
            <strong className="lw-odds-hero-rtp">{bpsPct(current.rtpBps)}</strong>
            <span className="lw-odds-hero-edge">平台优势 {bpsPct(10000 - current.rtpBps)}</span>
          </div>
          <div className="lw-odds-tabs" role="tablist" aria-label="选择档位">
            {config.tiers.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                className={`lw-odds-tab ${t.id === current.id ? 'is-on' : ''}`}
                aria-selected={t.id === current.id}
                onClick={() => setActive(t.id)}
              >
                {t.name.replace('转盘', '')}
              </button>
            ))}
          </div>
          <div className="lw-odds-table" role="table">
            <div className="lw-odds-head" role="row">
              <span>奖额</span>
              <span>概率</span>
              <span>倍率</span>
            </div>
            {current.prizes.map((p, i) => {
              const prize = cents(p);
              const cost = cents(current.cost);
              return (
                <div key={i} className={`lw-odds-row ${prize > cost ? 'is-win' : 'is-lose'}`} role="row">
                  <span>{formatUsd(p)}</span>
                  <span>{ratioPct(BigInt(config.weights[i] ?? 0), total, 3)}</span>
                  <span>{multiplier(prize, cost)}</span>
                </div>
              );
            })}
          </div>
          <p className="lw-odds-note">
            三档共用同一组权重,10 连 / 50 连与单抽的返还率相同。每一局都能在「公平性」里复算核对。
          </p>
          <button type="button" className="lw-cap lw-sheet-ok" onClick={onClose}>
            知道了
          </button>
        </Scope>
      ) : null}
    </Modal>
  );
}


type Verdict = { kind: 'busy' } | { kind: 'ok' } | { kind: 'bad'; why: string } | { kind: 'error'; msg: string };

function drawsKey(r: WheelResultView | undefined): string {
  return (r?.draws ?? []).map((d) => `${d.sector}:${d.prizeCents}`).join(',');
}

export function FairnessModal({ open, onClose, seed, history, tiers, onReload }: {
  open: boolean;
  onClose: () => void;
  seed: SeedView | null;
  history: WheelRound[];
  tiers: WheelTierView[];
  onReload: () => Promise<void>;
}) {
  const [rotating, setRotating] = useState(false);
  const [revealed, setRevealed] = useState<{ serverSeed: string; serverSeedHash: string } | null>(null);
  const [msg, setMsg] = useState('');
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});

  useEffect(() => {
    if (!open) return;
    setMsg('');
    setRevealed(null);
    setVerdicts({});
    onReload().catch(() => undefined);
    // 每次打开重取一次:承诺、nonce 与最近局都以服务端此刻为准
  }, [open]);

  const tierName = (id: string) => tiers.find((t) => t.id === id)?.name ?? id;

  async function rotate() {
    sfx.click();
    setRotating(true);
    setMsg('');
    try {
      const r = await rotateSeed();
      setRevealed({ serverSeed: r.revealed.serverSeed, serverSeedHash: r.revealed.serverSeedHash });
      await onReload();
    } catch (e) {
      setMsg(e instanceof MinigameApiError ? e.message : '轮换失败,请稍后重试');
    } finally {
      setRotating(false);
    }
  }

  async function verify(r: WheelRound) {
    if (!r.serverSeed) return;
    sfx.click();
    setVerdicts((v) => ({ ...v, [r.id]: { kind: 'busy' } }));
    try {
      const res = await verifyRound<WheelResultView>('luckywheel', {
        serverSeed: r.serverSeed,
        clientSeed: r.clientSeed,
        nonce: r.nonce,
        params: { tier: r.params.tier, times: r.params.times, paytableVersion: r.params.paytableVersion },
      });
      const hashOk = res.serverSeedHash === r.serverSeedHash;
      const drawsOk = drawsKey(res.result) === drawsKey(r.result);
      const v: Verdict = hashOk && drawsOk
        ? { kind: 'ok' }
        : { kind: 'bad', why: !hashOk ? '种子原文与下注前公示的哈希对不上' : '复算出的落点与记录不一致' };
      setVerdicts((m) => ({ ...m, [r.id]: v }));
    } catch (e) {
      setVerdicts((m) => ({ ...m, [r.id]: { kind: 'error', msg: e instanceof MinigameApiError ? e.message : '验证失败,请稍后重试' } }));
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="公平性 · 可复算验证" maxWidth="max-w-md">
      <Scope className="lw-fair">
        <ol className="lw-fair-steps">
          <li><b>下注前先承诺</b>:每一局都由服务器种子、客户端种子与 nonce 算出落点;服务器种子的哈希在下注前就公示给你。</li>
          <li><b>轮换后公开原文</b>:点「轮换种子」,当前服务器种子的原文随即公开,并换上一颗新的。</li>
          <li><b>任何人可复算</b>:用公开的原文重算每一局,核对哈希与落点 —— 任一对不上即说明被篡改。</li>
        </ol>

        <div className="lw-fair-section">当前种子</div>
        {seed ? (
          <div className="lw-fair-block">
            <div className="lw-fair-kv">
              <div className="lw-fair-kv-row">
                <span>服务器种子哈希</span>
                <button type="button" className="lw-fair-copy" onClick={() => copyText(seed.serverSeedHash)}>复制</button>
              </div>
              <code>{seed.serverSeedHash}</code>
            </div>
            <div className="lw-fair-kv">
              <div className="lw-fair-kv-row">
                <span>客户端种子</span>
                <button type="button" className="lw-fair-copy" onClick={() => copyText(seed.clientSeed)}>复制</button>
              </div>
              <code>{seed.clientSeed}</code>
            </div>
            <div className="lw-fair-kv">
              <div className="lw-fair-kv-row">
                <span>下一局 nonce</span>
                <code>{seed.nonce + 1}</code>
              </div>
            </div>
          </div>
        ) : (
          <p className="lw-fair-dim">种子信息加载中…</p>
        )}

        <div className="lw-fair-actions">
          <button type="button" className="lw-fair-btn" disabled={rotating || !seed} onClick={rotate}>
            {rotating ? '轮换中…' : '轮换种子'}
          </button>
        </div>

        {revealed ? (
          <div className="lw-fair-kv">
            <div className="lw-fair-kv-row">
              <span>刚公开的服务器种子原文</span>
              <button type="button" className="lw-fair-copy" onClick={() => copyText(revealed.serverSeed)}>复制</button>
            </div>
            <code>{revealed.serverSeed}</code>
            <span>对应哈希</span>
            <code>{revealed.serverSeedHash}</code>
          </div>
        ) : null}
        {msg ? <p className="lw-fair-msg is-bad">{msg}</p> : null}

        <div className="lw-fair-section">最近的局</div>
        {history.length === 0 ? (
          <p className="lw-fair-dim">还没有抽奖记录。</p>
        ) : (
          <div className="lw-fair-history">
            <ul>
              {history.map((r) => {
                const v = verdicts[r.id];
                return (
                  <li key={r.id}>
                    <span className="lw-fair-round">
                      <span>{r.roundNo ? formatRoundNo(r.roundNo) : `nonce ${r.nonce}`} · {tierName(r.params.tier)} ×{r.params.times}</span>
                      <em>扣款 {formatUsd(r.betAmount)} · 获得 {formatUsd(r.payoutAmount)}</em>
                    </span>
                    {r.serverSeed ? (
                      <button type="button" disabled={v?.kind === 'busy'} onClick={() => verify(r)}>
                        {v?.kind === 'busy' ? '验证中…' : '验证'}
                      </button>
                    ) : (
                      <span className="lw-fair-dim">轮换种子后可验证</span>
                    )}
                    {v && v.kind === 'ok' ? <span className="lw-fair-verdict is-ok">一致:种子哈希与落点都对得上</span> : null}
                    {v && v.kind === 'bad' ? <span className="lw-fair-verdict is-bad">不一致:{v.why}</span> : null}
                    {v && v.kind === 'error' ? <span className="lw-fair-verdict is-bad">{v.msg}</span> : null}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </Scope>
    </Modal>
  );
}
