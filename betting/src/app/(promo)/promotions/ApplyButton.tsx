'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { APPLY_CTA_TEXT, APPLY_CANCEL_CTA_TEXT } from '@/lib/promoApplicationStates';

// 「申请领取」/「撤回申请」按钮(批 3,PRD `2026-09-18-promo-p0-coverage.md` §3.3C)。
//
// **单独成一个组件,不写进 `PromotionsClient`** —— 那个文件头写着「只做展示,不发请求」。
// 三条口径与 `EnrollButton` 逐条对齐(它是先例,别在这里发明第二套):
// ① 未登录不是禁用、也不是静默失败,按钮仍在,点了去登录页(真链接,无 JS 也点得动);
// ② 成功之后 `router.refresh()` 让**服务端**重算这张卡的状态 —— 在本地把状态改成
//    「审核中」是第二套口径,而判定只有服务端那一份(`promoPlayer.ruleToPromo`);
// ③ 失败要说出原因(接口返回的是 `DomainError` 的人话 message),原样显示。
export function ApplyButton({ ruleId, loggedIn }: { ruleId: string; loggedIn: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!loggedIn) {
    return (
      <div className="mt-3">
        <Link href="/login" className="au-btn text-xs">{APPLY_CTA_TEXT}</Link>
        <p className="mt-1.5 text-xs" style={{ color: 'var(--au-sub)' }}>需要先登录才能申请。</p>
      </div>
    );
  }

  async function apply() {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/promotions/apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ruleId }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        setErr(body?.error ?? '申请失败,请稍后再试');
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
    <div className="mt-3">
      <button type="button" className="au-btn text-xs" disabled={busy} onClick={apply}>
        {busy ? '正在提交…' : APPLY_CTA_TEXT}
      </button>
      {err ? <p className="mt-1.5 text-xs" style={{ color: 'var(--au-down)' }}>{err}</p> : null}
    </div>
  );
}

/** 已经交了单的那一档:告诉他在审、并给一颗可以撤回的按钮。 */
export function CancelApplyButton({ applicationId }: { applicationId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function cancel() {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/promotions/apply', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ applicationId }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        setErr(body?.error ?? '撤回失败,请稍后再试');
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
    <div className="mt-3">
      <button type="button" className="au-ghost text-xs" disabled={busy} onClick={cancel}>
        {busy ? '正在撤回…' : APPLY_CANCEL_CTA_TEXT}
      </button>
      {err ? <p className="mt-1.5 text-xs" style={{ color: 'var(--au-down)' }}>{err}</p> : null}
    </div>
  );
}
