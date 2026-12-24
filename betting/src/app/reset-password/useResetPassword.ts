'use client';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';

// 设置新密码的**流程**(不含外观):旧站 `ResetClient` 与新版 `/v2/reset-password` 共用这一份。
// 只有一种进入方式:链接带 `?token=`;不带就直接告诉他从哪里进来,没有手输框(来历见 `ResetClient` 文件头)。

const NO_TOKEN = '请从重置邮件里的链接打开本页,或先在「找回密码」验证身份。';

export const PASSWORD_MIN = 8;

export function useResetPassword(initialToken: string) {
  const token = initialToken;
  // 带 token 进来的先探一次「这个码还有效吗」,免得他填完密码才被告知链接过期。
  const [probe, setProbe] = useState<{ state: 'idle' | 'checking' | 'ok' | 'bad'; message?: string; viaLabel?: string }>(
    initialToken ? { state: 'checking' } : { state: 'bad', message: NO_TOKEN },
  );
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ message: string; cooldownNotice: string | null } | null>(null);

  useEffect(() => {
    if (!initialToken) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/auth/reset-password?token=${encodeURIComponent(initialToken)}`);
        const j = await res.json();
        if (!alive) return;
        if (!res.ok) setProbe({ state: 'bad', message: j.error ?? '链接无效' });
        else setProbe({ state: 'ok', viaLabel: j.data?.viaLabel });
      } catch {
        // 探测失败不该挡住他提交 —— 网络抖一下就让人重新申请一次链接太苛刻了。
        if (alive) setProbe({ state: 'idle' });
      }
    })();
    return () => { alive = false; };
  }, [initialToken]);

  const pwOk = password.length >= PASSWORD_MIN;
  const matchOk = password === confirmPassword && confirmPassword.length > 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!token) { setError(NO_TOKEN); return; }
    if (!pwOk) { setError(`新密码至少 ${PASSWORD_MIN} 位`); return; }
    if (!matchOk) { setError('两次密码不一致'); return; }
    setLoading(true);
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password, confirmPassword }),
      });
      const j = await res.json();
      if (!res.ok) { setError(j.error ?? '重置失败'); return; }
      setDone({ message: j.data.message, cooldownNotice: j.data.cooldownNotice });
    } catch {
      setError('网络错误,请重试');
    } finally {
      setLoading(false);
    }
  }

  return { probe, password, setPassword, confirmPassword, setConfirmPassword, showPw, setShowPw, loading, error, done, submit };
}
