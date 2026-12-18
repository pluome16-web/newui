'use client';
// 猜单双 · 玩法说明(原「玩法说明」与「赔率 · 返还率」两个弹层合成一个)。
// 赔率、返还率一律取服务端 config;可证明公平的口径与公平性弹窗同一套。

import { Modal } from '@/components/ui/Modal';
import type { ChohanConfigView } from '@/components/minigames/api';
import { BET_ORDER, fmtBps, fmtWays, waysOf, SIDE_META } from './chohanView';

export function RulesModal({ open, onClose, config }: { open: boolean; onClose: () => void; config: ChohanConfigView | null }) {
  return (
    <Modal open={open} onClose={onClose} title="玩法说明" maxWidth="max-w-md">
      <div className="ch-root">
        <div className="ch-info">
          <p className="ch-info-note">
            两颗六面骰扣在盅里摇开。押<b>单(奇数)</b>或<b>双(偶数)</b>,揭盅后看两点之和,猜对按赔率派彩,猜错不返还注额。
          </p>
          <div className="ch-info-section">怎么玩</div>
          <p className="ch-info-note">
            1. 选一枚筹码。<br />
            2. 点「押单」或「押双」:立刻盖盅摇晃,揭开后猜对派彩,猜错吞注。
          </p>
          <div className="ch-pay-grid">
            {BET_ORDER.map((s) => (
              <div className="ch-pay-row" key={s.id}>
                <span className="ch-pay-name">{s.zh}({s.hint})· {s.examples}</span>
              </div>
            ))}
          </div>

          {config ? (
            <>
              <div className="ch-odds-hero">
                <span className="ch-odds-hero-tag">理论返还率</span>
                <strong className="ch-odds-hero-rtp">{fmtBps(config.rtpBps)}</strong>
                <span className="ch-odds-hero-edge">
                  猜对按 {config.odds} 倍返还(含本金)· 平台优势 {fmtBps(10000 - config.rtpBps)}
                </span>
              </div>
              <div className="ch-info-section">两骰之和 · 36 种等可能</div>
              <div className="ch-odds-table">
                <div className="ch-odds-head">
                  <span>押面</span>
                  <span>组合</span>
                  <span>概率</span>
                </div>
                {(['even', 'odd'] as const).map((id) => (
                  <div className="ch-odds-row" key={id}>
                    <span className="ch-odds-name">{SIDE_META[id].zh}</span>
                    <span>{waysOf(id)}</span>
                    <span>{fmtWays(waysOf(id))}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="ch-info-note dim">赔率加载中…</p>
          )}

          <div className="ch-info-section">可证明公平</div>
          <p className="ch-info-note dim">
            下注前公示服务器种子的哈希;轮换种子后公开种子原文,任何人都可以用原文、客户端种子和 nonce 复算每一局的骰点。在「公平性」里可以轮换种子并逐局验证。
          </p>
        </div>
      </div>
    </Modal>
  );
}
