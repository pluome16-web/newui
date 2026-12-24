'use client';
import { useState } from 'react';
import type { FormEvent } from 'react';

// 找回密码的**流程**(不含外观):旧站 `ForgotClient` 与新版 `/v2/forgot-password` 共用这一份。
// 三种方式、请求体、出错文案、换验证码的时机都在这里;两边只管画。
//
// ── 三条自助方式对所有人展示,不做「可用性探测」 ──────────────────────────
// 理由见 `ForgotClient` 文件头:先回答「这个账号开没开两步验证」就是在给攻击者名单。

export type ForgotTab = 'email' | 'totp' | 'paymentPin';

export const FORGOT_TABS: { key: ForgotTab; label: string; hint: string }[] = [
  { key: 'email', label: '邮箱', hint: '向你已验证过的邮箱发一条重置链接。注册时填过但没完成验证的邮箱不算。' },
  { key: 'totp', label: '两步验证', hint: '用你的验证器 App(Google Authenticator 等)里的 6 位动态码。' },
  { key: 'paymentPin', label: '支付密码', hint: '用你设置过的 6 位支付密码。连续输错会临时锁定,提现也会一起被锁。' },
];

/** 租户没配邮件时,邮箱那一栏的说明(两边同一句)。 */
export const MAIL_PENDING = '邮件找回正在接入中，入口暂时保留。你可以先切换到两步验证或支付密码。';

/** 重设页只有这两档。邮件链接由服务端自己选(`lib/passwordReset.ts` 的 `resetPagePath`),不读这里。 */
const RESET_PAGE = { old: '/reset-password', v2: '/v2/reset-password' } as const;

export function useForgotPassword({ mailReady, onMailPending, from }: {
  mailReady: boolean;
  /** 租户没配邮件而玩家仍点了提交:不发一个注定收不到的请求,由页面给提示。 */
  onMailPending: () => void;
  /** 从新版发起:请求里带来源标记、验过后去新版的重设页。旧站不传(请求体与原来相同)。 */
  from?: 'v2';
}) {
  const [tab, setTab] = useState<ForgotTab>('email');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [code, setCode] = useState('');
  const [captcha, setCaptcha] = useState('');
  // 验证码图的 URL 后缀。**必须是从 0 起的计数器,不能是 `Date.now()`** ——
  // 本页是服务端直出的,`Date.now()` 在服务端与浏览器各取一次,两个值必然不同,
  // 于是 `<img src>` 服务端与客户端对不上、控制台每次进页都报一次水合失败
  // (2026-08-16 实测:`Server: /api/captcha?ts=1786876791844  Client: …793690`)。
  // 换一张时 +1 即可:URL 变了就是新请求,而 `/api/captcha` 本身是 `no-store`,
  // 这个后缀只是防中间层缓存的第二道保险,不需要真实时间。
  const [captchaNonce, setCaptchaNonce] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function refreshCaptcha() { setCaptchaNonce((n) => n + 1); setCaptcha(''); }

  function switchTab(t: ForgotTab) {
    if (t === tab) return;
    setTab(t); setError(null); setDone(null); setCode(''); refreshCaptcha();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null); setDone(null); setLoading(true);
    try {
      if (tab === 'email') {
        if (!mailReady) { onMailPending(); return; }
        const res = await fetch('/api/auth/forgot-password', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(from ? { email, captcha, from } : { email, captcha }),
        });
        const j = await res.json();
        if (!res.ok) { setError(j.error ?? '提交失败'); refreshCaptcha(); return; }
        setDone(j.data?.message ?? '已提交');
      } else {
        const res = await fetch('/api/auth/recover-by-credential', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, kind: tab, code, captcha }),
        });
        const j = await res.json();
        if (!res.ok) { setError(j.error ?? '验证失败'); refreshCaptcha(); return; }
        // 验过了就直接带令牌去设新密码 —— 中间不必再让他点一次。
        window.location.href = `${RESET_PAGE[from ?? 'old']}?token=${encodeURIComponent(j.data.token)}`;
      }
    } catch {
      setError('网络错误,请重试');
      refreshCaptcha();
    } finally {
      setLoading(false);
    }
  }

  return {
    tab, switchTab, email, setEmail, username, setUsername, code, setCode,
    captcha, setCaptcha, captchaNonce, refreshCaptcha, loading, error, done, submit,
    /** 已提交之后换一种方式:回到表单、换一张验证码。 */
    again: () => { setDone(null); refreshCaptcha(); },
  };
}
