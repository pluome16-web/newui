'use client';

import { FORGOT_TABS, MAIL_PENDING, useForgotPassword } from '@/app/forgot-password/useForgotPassword';
import { V2_CAPTCHA_URL } from '@/lib/v2/api';
import { V2_SUPPORT_ACTION } from '@/lib/v2/entries';
import { useV2Surfaces } from '../../common/V2Surfaces';
import { V2Subpage } from '../../common/V2Subpage';
import { V2Button, V2Card, V2Field, V2Filters, V2Tip } from '../../common/V2Kit';

const WAYS = FORGOT_TABS.map((t) => ({ v: t.key, l: t.label }));

/**
 * 找回密码(T03)。流程与旧站是同一份(`useForgotPassword`):三种方式全部列出、不预先判断账号设过哪种;
 * 只多带一个来源标记,让邮件里的链接回到新版。没接邮件的站点,邮箱那一栏只写说明,不给走不通的表单。
 */
export function ForgotPage({ mailReady, supportWidget }: { mailReady: boolean; supportWidget: boolean }) {
  const { wide, notice } = useV2Surfaces();
  const f = useForgotPassword({ mailReady, from: 'v2', onMailPending: () => notice(MAIL_PENDING) });
  const email = f.tab === 'email';
  const totp = f.tab === 'totp';
  return (
    <V2Subpage title="找回密码">
      <V2Card>
        {f.done ? (
          <div className="v2s-state" role="status">
            <b>已提交</b>
            <p>{f.done}</p>
            <V2Button tone="secondary" onClick={f.again}>换一种方式找回</V2Button>
          </div>
        ) : (
          <>
            <p className="v2s-pw-lead">选一种你设置过的方式验证身份，然后设置新密码。</p>
            <V2Filters label="验证方式" items={WAYS} value={f.tab} onChange={f.switchTab} />
            <V2Tip>{FORGOT_TABS.find((t) => t.key === f.tab)!.hint}</V2Tip>
            {email && !mailReady ? <p className="v2s-pw-note">{MAIL_PENDING}</p> : (
              <form className="v2s-pw-form" onSubmit={f.submit}>
                {email ? (
                  <V2Field label="邮箱" type="email" autoComplete="email" required maxLength={254} value={f.email} onChange={(e) => f.setEmail(e.target.value)} />
                ) : (
                  <>
                    <V2Field label="账号" autoComplete="username" autoCapitalize="none" required value={f.username} onChange={(e) => f.setUsername(e.target.value)} />
                    {/* 动态码不遮蔽(30 秒就换,遮了只会输错),支付密码遮蔽 —— 同旧站 */}
                    <V2Field key={f.tab} label={totp ? '6 位动态码' : '支付密码'} type={totp ? 'text' : 'password'} inputMode="numeric"
                      autoComplete={totp ? 'one-time-code' : 'off'} required maxLength={6}
                      value={f.code} onChange={(e) => f.setCode(e.target.value.replace(/\D/g, ''))} />
                  </>
                )}
                <div className="v2s-pw-captcha">
                  <V2Field label="图形验证码" autoComplete="off" required maxLength={16} value={f.captcha} onChange={(e) => f.setCaptcha(e.target.value)} />
                  {/* 宽度判定之后才出图:题号在 cookie 里、后出的覆盖先出的,判定前后各出一张会对不上 */}
                  {wide === null ? null : (
                    <button type="button" onClick={f.refreshCaptcha} aria-label="换一张验证码">
                      <img draggable={false} src={`${V2_CAPTCHA_URL}?ts=${f.captchaNonce}`} alt="图形验证码" />
                    </button>
                  )}
                </div>
                {f.error ? <p className="v2s-pw-note" data-tone="bad" role="alert">{f.error}</p> : null}
                <V2Button type="submit" busy={f.loading}>{f.loading ? '处理中…' : email ? '发送重置邮件' : '验证并继续'}</V2Button>
              </form>
            )}
          </>
        )}
      </V2Card>
      <V2Tip>
        以上方式都不可用?目前没有其他找回渠道。不确定自己设置过哪一种,可以{supportWidget
          ? <button type="button" className="v2s-pw-link" data-action={V2_SUPPORT_ACTION}>联系在线客服</button>
          : '联系本站客服'}帮你确认。
      </V2Tip>
      <button type="button" className="v2s-link v2s-pw-back" data-action="login">返回登录</button>
    </V2Subpage>
  );
}
