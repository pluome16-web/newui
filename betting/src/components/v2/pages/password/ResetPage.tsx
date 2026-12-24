'use client';

import { PASSWORD_MIN, useResetPassword } from '@/app/reset-password/useResetPassword';
import { resetCooldownNotice } from '@/lib/passwordResetSpec';
import { V2Subpage } from '../../common/V2Subpage';
import { V2Button, V2Card, V2Field, V2Loading } from '../../common/V2Kit';

/**
 * 设置新密码(T03)。流程与旧站是同一份(`useResetPassword`)。
 * 「去登录」用真链接整页跳:重设会吊销全部会话,整页重载后外壳才知道这台设备也退出了。
 */
export function ResetPage({ initialToken, cooldownHours }: { initialToken: string; cooldownHours: number }) {
  const r = useResetPassword(initialToken);
  const { probe, done } = r;
  const pwType = r.showPw ? 'text' : 'password';
  return (
    <V2Subpage title="设置新密码">
      <V2Card>
        {done ? (
          <div className="v2s-state" role="status">
            <b>{done.message}</b>
            {done.cooldownNotice ? <p>{done.cooldownNotice}</p> : null}
            <a className="v2s-btn primary" href="/v2/login">去登录</a>
          </div>
        ) : probe.state === 'checking' ? <V2Loading />
          : probe.state === 'bad' ? (
            <div className="v2s-state" role="alert">
              <b>这个链接用不了</b>
              <p>{probe.message ?? '链接无效'}</p>
              <a className="v2s-btn primary" href="/v2/forgot-password">重新申请</a>
            </div>
          ) : (
            <form className="v2s-pw-form" onSubmit={r.submit}>
              <p className="v2s-pw-lead">
                {probe.state === 'ok' && probe.viaLabel ? `身份已通过「${probe.viaLabel}」验证,请设置新密码。` : '验证身份后在这里设置新密码。'}
              </p>
              <V2Field label="新密码" type={pwType} autoComplete="new-password" required hint={`至少 ${PASSWORD_MIN} 位。`}
                value={r.password} onChange={(e) => r.setPassword(e.target.value)} />
              <V2Field label="确认新密码" type={pwType} autoComplete="new-password" required
                value={r.confirmPassword} onChange={(e) => r.setConfirmPassword(e.target.value)} />
              <button type="button" className="v2s-pw-link" aria-pressed={r.showPw} onClick={() => r.setShowPw((v) => !v)}>{r.showPw ? '隐藏密码' : '显示密码'}</button>
              <p className="v2s-pw-note">
                重置成功后,你在<strong>所有设备</strong>上的登录都会失效,需要用新密码重新登录。{resetCooldownNotice(cooldownHours)}开了两步验证的话,登录时仍然要输动态码。
              </p>
              {r.error ? <p className="v2s-pw-note" data-tone="bad" role="alert">{r.error}</p> : null}
              <V2Button type="submit" busy={r.loading}>{r.loading ? '提交中…' : '设置新密码'}</V2Button>
            </form>
          )}
      </V2Card>
      {done ? null : <a className="v2s-link v2s-pw-back" href="/v2/forgot-password">换一种方式找回</a>}
    </V2Subpage>
  );
}
