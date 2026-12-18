'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { OPT_IN_CTA_TEXT } from '@/lib/promoOptInSpec';

// 「参与活动」按钮(2026-09-13,PRD `2026-09-13-promo-opt-in.md`)。
//
// **单独成一个组件,不写进 `PromotionsClient`** —— 那个文件头写着「只做展示,不发请求」,
// 而这颗按钮要发请求、要有加载态与失败提示。混进去的话那条约定就名存实亡了,
// 下一个人会照着在卡片里再加一个请求。
//
// 三条口径:
// ① **未登录不是禁用、也不是静默失败**,按钮仍然显示,点了去登录页
//    (与玩家端「拒绝要有原因、要能被看见」同一条判据)。做成一个真链接而不是
//    onClick 跳转:它在没有 JS 的情况下也点得动,而且能长按复制/新标签打开。
// ② **成功之后走 `router.refresh()`**,让服务端重算这张卡的状态 ——
//    在本地把 state 改成「已参与」是另一套口径,而卡片上「可参与 / 已参与 / 名额已满」
//    的判定只有服务端那一份(`promoPlayer.ruleToPromo`)。各算一遍必然漂。
// ③ **失败要说出原因**。接口返回的是人话(`DomainError` 的 message),原样显示;
//    只写「操作失败」的话玩家唯一能做的就是反复点。
export function EnrollButton({ ruleId, loggedIn, compact = false }: { ruleId: string; loggedIn: boolean; compact?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!loggedIn) {
    return (
      <div className={compact ? 'nfgg-promo-enroll-compact' : 'mt-3'}>
        <Link href="/login" className={compact ? 'nfgg-promo-action' : 'au-btn text-xs'} data-tone={compact ? 'primary' : undefined}>
          {compact ? '去参加' : OPT_IN_CTA_TEXT}
        </Link>
        {!compact && <p className="mt-1.5 text-[10px]" style={{ color: 'var(--au-sub)' }}>
          需要先登录才能参与。
        </p>}
      </div>
    );
  }

  async function enroll() {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/promotions/enroll', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ruleId }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        setErr(body?.error ?? '参与失败,请稍后再试');
        return;
      }
      router.refresh();
    } catch {
      setErr('网络不太顺,请再试一次');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={compact ? 'nfgg-promo-enroll-compact' : 'mt-3'}>
      <button type="button" className={compact ? 'nfgg-promo-action' : 'au-btn text-xs'} data-tone={compact ? 'primary' : undefined} disabled={busy} onClick={enroll}>
        {busy ? '正在参与…' : compact ? '去参加' : OPT_IN_CTA_TEXT}
      </button>
      {err ? (
        <p className="mt-1.5 text-xs" style={{ color: 'var(--au-down)' }}>{err}</p>
      ) : null}
    </div>
  );
}
