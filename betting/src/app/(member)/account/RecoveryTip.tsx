'use client';
import { useEffect, useState } from 'react';

import { recoveryNudgeText, type RecoveryNudge } from '@/lib/recoveryPathSpec';

// 「忘记密码找不回来」的补填提示条(2026-08-05,用户拍板 B:只提示、不卡任何操作)。
//
// ── 为什么必须有它 ────────────────────────────────────────────────────────
// 上线时库里**零个已验证邮箱**,这套找回能力对所有现存玩家默认不可用 ——
// 而他们不会知道,直到某天忘记密码。覆盖率靠自愿,那就至少得让他们看见一次。
//
// ── 三条不许改的口径 ──────────────────────────────────────────────────────
// ① **不卡提现、不卡任何操作**(用户拍板 B)。它只是一条可关闭的提示。
// ② **两条路并列引导**,别只推邮箱 —— 开了两步验证的人同样能自助找回,
//    只推邮箱会让他被反复催一件他已经不需要的事。
// ③ 租户没配邮件时**照常显示**,只是退化成只推两步验证。
//    (第六轮复审:PRD §3.6 曾写「没配邮件时提示条也不显示」,与 §3.7 打架 ——
//    以「退化」为准。整条藏掉的话,没配邮件的租户里,玩家连「你可以开两步验证」
//    这句提醒都收不到。)

const KEY = 'bs_recovery_tip_dismissed_at';
const HIDE_DAYS = 30;

// `variant="pc"`:电脑端原型 `.tip` 那一条(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 12 条),渲染在余额卡下面;
// 默认那一支是手机的,只加了 `lg:hidden`。两支共用同一份文案口径与同一个「以后再说」存储键 —— 在哪一端关掉,两端都不再出现。
export function RecoveryTip({ nudge, mailReady, variant }: { nudge: RecoveryNudge; mailReady: boolean; variant?: 'pc' }) {
  // 服务端不知道玩家关没关过 —— 关闭状态存在 localStorage(这是提示不是合规告知,
  // 不值得为它在 User 表上加一列)。**先不渲染,读完再决定**,否则会闪一下。
  const [show, setShow] = useState(false);

  useEffect(() => {
    try {
      const at = Number(localStorage.getItem(KEY) ?? 0);
      setShow(!(at && Date.now() - at < HIDE_DAYS * 86_400_000));
    } catch {
      // localStorage 不可用(隐私模式)时照常显示 —— 宁可多提醒一次
      setShow(true);
    }
  }, []);

  const text = recoveryNudgeText(nudge, mailReady);
  if (!show || !text) return null;

  function dismiss() {
    try { localStorage.setItem(KEY, String(Date.now())); } catch { /* 忽略 */ }
    setShow(false);
  }

  if (variant === 'pc') {
    return (
      <div className="pc-ac-tip">
        <span aria-hidden>💡</span>
        <span><b>{text.lead}</b>{text.rest}</span>
        <a href="/account/security" className="pc-ac-go">去设置</a>
        <button type="button" onClick={dismiss} className="pc-ac-later">以后再说</button>
      </div>
    );
  }

  return (
    <div className="glass-thin flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 lg:hidden">
      <div className="min-w-0 flex-1 text-xs leading-relaxed" style={{ color: 'var(--au-sub)' }}>
        {/* 文案由口径层给,**页面不自己拼** —— 它有「一条都没有」与「只有支付密码」两档,
            在这里拼的话必然有一处漏掉分档,而漏掉的那一档会对玩家说假话。 */}
        <span className="font-semibold" style={{ color: 'var(--au-ink)' }}>{text.lead}</span>
        {text.rest}
      </div>
      <a href="/account/security" className="au-btn shrink-0 px-3 py-1.5 text-xs">去设置</a>
      <button type="button" onClick={dismiss}
        className="shrink-0 px-2 py-1 text-xs" style={{ color: 'var(--au-sub)' }}>
        以后再说
      </button>
    </div>
  );
}
