'use client';
// 猜单双 · 公平性弹窗。本平台口径:下注前公示服务器种子的哈希;轮换种子后公开原文,任何人可复算。
// 单局验证是无状态重算:拿已公开的种子原文 + 客户端种子 + nonce 让复算接口重算,比对骰点与记录。
// Modal 挂在 body 下、不在游戏根节点里,所以内容外面再包一层 `ch-root`,作用域样式才匹配得上。

import { useEffect, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { rotateSeed, verifyRound, MinigameApiError, type ChohanResultView, type SeedView } from '@/components/minigames/api';
import * as sfx from './audio';
import { SIDE_META, shortHash, type ChohanRound } from './chohanView';
import { copyText } from '@/components/ui/clipboard';
import { formatRoundNo } from '@/lib/roundNoSpec';

interface Verdict {
  roundId: string;
  hashOk: boolean;
  diceOk: boolean;
  dice: [number, number];
  sum: number;
}

function messageOf(e: unknown, fallback: string) {
  return e instanceof MinigameApiError || e instanceof Error ? e.message || fallback : fallback;
}


function HashLine({ label, value }: { label: string; value: string }) {
  return (
    <button type="button" className="ch-fair-hash" onClick={() => copyText(value)} title="点击复制">
      <span>{label}</span>
      <code>{shortHash(value)}</code>
    </button>
  );
}

function CheckRow({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <div className={`ch-fair-check ${ok ? 'is-ok' : 'is-bad'}`}>
      <span className="ch-fair-check-mark">{ok ? '✓' : '✗'}</span>
      <span>
        <strong>{label}</strong>
        <em>{detail}</em>
      </span>
    </div>
  );
}

export function FairnessModal({ open, onClose, seed, rounds, onRotated }: {
  open: boolean;
  onClose: () => void;
  seed: SeedView | null;
  rounds: ChohanRound[];
  onRotated: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'bad' | '' }>({ text: '', tone: '' });
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [revealed, setRevealed] = useState<{ serverSeed: string; serverSeedHash: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setMsg({ text: '', tone: '' });
    setVerdict(null);
  }, [open]);

  const rotate = async () => {
    sfx.click();
    setBusy(true);
    setMsg({ text: '', tone: '' });
    try {
      const r = await rotateSeed();
      setRevealed({ serverSeed: r.revealed.serverSeed, serverSeedHash: r.revealed.serverSeedHash });
      await onRotated();
      setMsg({ text: '已轮换:旧种子原文已公开,用它下的各局现在可以验证。', tone: 'ok' });
    } catch (e) {
      setMsg({ text: messageOf(e, '轮换失败,请稍后重试'), tone: 'bad' });
    } finally {
      setBusy(false);
    }
  };

  const verify = async (r: ChohanRound) => {
    if (!r.serverSeed) return;
    sfx.click();
    setBusy(true);
    setMsg({ text: '', tone: '' });
    try {
      const out = await verifyRound<ChohanResultView>('chohan', {
        serverSeed: r.serverSeed,
        clientSeed: r.clientSeed,
        nonce: r.nonce,
        params: { ...r.params },
      });
      const hashOk = out.serverSeedHash === r.serverSeedHash;
      const diceOk = out.result.dice[0] === r.result.dice[0] && out.result.dice[1] === r.result.dice[1]
        && out.result.sum === r.result.sum && out.result.parity === r.result.parity;
      setVerdict({ roundId: r.id, hashOk, diceOk, dice: out.result.dice, sum: out.result.sum });
      setMsg(hashOk && diceOk
        ? { text: '验证通过:复算的骰点与记录一致,种子与当局公示的哈希吻合。', tone: 'ok' }
        : { text: '验证未通过:请保留截图并联系在线客服。', tone: 'bad' });
    } catch (e) {
      setVerdict(null);
      setMsg({ text: messageOf(e, '复算失败,请稍后重试'), tone: 'bad' });
    } finally {
      setBusy(false);
    }
  };

  const list = rounds.slice(0, 10);

  return (
    <Modal open={open} onClose={onClose} title="公平性 · 可复算" maxWidth="max-w-md">
      <div className="ch-root">
        <div className="ch-info ch-fair">
          <ol className="ch-fair-steps">
            <li><b>点数与押注无关</b>:骰点只由服务器种子、你的客户端种子和 nonce 决定,与押单还是押双无关。</li>
            <li><b>先公示、后公开</b>:下注前公示服务器种子的哈希;轮换种子后公开种子原文。</li>
            <li><b>任何人可复算</b>:用公开的原文重算,骰点应与记录一致,原文的哈希应与当局公示的一致。</li>
          </ol>

          <div className="ch-info-section">当前种子</div>
          {seed ? (
            <div className="ch-fair-block">
              <HashLine label="服务器种子哈希" value={seed.serverSeedHash} />
              <HashLine label="客户端种子" value={seed.clientSeed} />
              <p className="ch-info-note dim">下一局 nonce:{seed.nonce + 1}</p>
            </div>
          ) : (
            <p className="ch-info-note dim">种子信息加载中…</p>
          )}

          <div className="ch-fair-actions">
            <button type="button" className="ch-fair-btn" disabled={busy || !seed} onClick={rotate}>
              {busy ? '处理中…' : '轮换种子'}
            </button>
          </div>

          {revealed && (
            <div className="ch-fair-block">
              <p className="ch-info-note dim">刚公开的旧种子原文(哈希 {shortHash(revealed.serverSeedHash)}):</p>
              <code className="ch-fair-seed">{revealed.serverSeed}</code>
            </div>
          )}

          <div className="ch-info-section">最近开盅</div>
          {list.length === 0 ? (
            <p className="ch-info-note dim">还没有开盅记录。</p>
          ) : (
            <div className="ch-fair-history">
              <ul>
                {list.map((r) => (
                  <li key={r.id}>
                    <span>
                      {r.roundNo ? formatRoundNo(r.roundNo) : `nonce ${r.nonce}`} · {r.result.dice[0]}+{r.result.dice[1]}={r.result.sum} · 开{SIDE_META[r.result.parity].zh}
                    </span>
                    {r.serverSeed ? (
                      <button type="button" disabled={busy} onClick={() => verify(r)}>验证</button>
                    ) : (
                      <em>轮换后可验证</em>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {verdict && (
            <div className="ch-fair-result">
              <div className={`ch-fair-banner ${verdict.hashOk && verdict.diceOk ? 'is-ok' : 'is-bad'}`}>
                {verdict.hashOk && verdict.diceOk ? '验证通过' : '验证失败'} · 复算 {verdict.dice[0]}+{verdict.dice[1]}={verdict.sum}
              </div>
              <CheckRow ok={verdict.hashOk} label="种子哈希" detail="公开原文的哈希 = 当局公示的哈希" />
              <CheckRow ok={verdict.diceOk} label="骰点" detail="复算的两颗骰点 = 记录的骰点" />
            </div>
          )}

          {msg.text && <p className={msg.tone ? 'ch-fair-msg is-' + msg.tone : 'ch-fair-msg'} role="status">{msg.text}</p>}
        </div>
      </div>
    </Modal>
  );
}
