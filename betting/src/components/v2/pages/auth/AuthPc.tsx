'use client';

import { useEffect, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import type { AuthTextField, AuthUi } from './V2AuthView';
import { V2_AUTH_TEXT, V2_USERNAME_MAX } from './authFlow';

/**
 * 宽屏画面:照设计稿 `pc-h5.html` 演示脚本 `pcAuth()` 拼的 `.pc-dialog`(宽屏没有模板),由 `V2AuthLayer` 渲染进 `#auth-layer`。
 * 不搬:「恢复默认 / 填入示例」按钮(`.demo-fill`,演示用)与写死的邀请码。
 * 设计稿没有、接口必需的输入行(两步验证、注册验证码)照同一种 `.pc-field` 拼;差异见 `closing-diff-P1.md`。
 */

const asset = (file: string) => `/v2/assets/${file}`;

type Field = {
  key: AuthTextField;
  id: string;
  dataField: string;
  label: string;
  placeholder: string;
  autoComplete: string;
  secret?: 'pass' | 'again';
  maxLength?: number;
  inputMode?: 'text' | 'numeric';
};

const LOGIN_FIELDS: readonly Field[] = [
  { key: 'username', id: 'pc-user', dataField: 'user', label: '账号', placeholder: '请输入账号', autoComplete: 'username' },
  { key: 'password', id: 'pc-pass', dataField: 'pass', label: '密码', placeholder: '请输入密码', autoComplete: 'current-password', secret: 'pass' },
];
const TWO_FACTOR_FIELDS: readonly Field[] = [
  { key: 'token', id: 'pc-token', dataField: 'token', label: '动态码', placeholder: '6 位动态验证码', autoComplete: 'one-time-code', maxLength: 8, inputMode: 'numeric' },
  { key: 'recoveryCode', id: 'pc-recovery', dataField: 'recovery', label: '恢复码', placeholder: '没有动态码时填备用恢复码', autoComplete: 'off', maxLength: 32 },
];
const REGISTER_FIELDS: readonly Field[] = [
  { key: 'username', id: 'pc-user', dataField: 'user', label: '账号', placeholder: V2_AUTH_TEXT.usernameHint, autoComplete: 'username', maxLength: V2_USERNAME_MAX },
  { key: 'password', id: 'pc-pass', dataField: 'pass', label: '密码', placeholder: V2_AUTH_TEXT.passwordHint, autoComplete: 'new-password', secret: 'pass' },
  { key: 'confirmPassword', id: 'pc-again', dataField: 'again', label: '确认密码', placeholder: '请再次输入密码', autoComplete: 'new-password', secret: 'again' },
  { key: 'telegram', id: 'pc-tg', dataField: 'tg', label: 'TG账号', placeholder: '请填写您的TG账号', autoComplete: 'off' },
  { key: 'refCode', id: 'pc-invite', dataField: 'invite', label: '邀请码', placeholder: '没有可不填', autoComplete: 'off', maxLength: 16 },
  { key: 'captcha', id: 'pc-captcha', dataField: 'captcha', label: '验证码', placeholder: '请输入右侧验证码', autoComplete: 'off', maxLength: 16 },
];

export default function AuthPc({ ui, onEnter }: { ui: AuthUi; onEnter: (e: KeyboardEvent<HTMLInputElement>) => void }) {
  const login = ui.mode === 'login';
  const sheet = useRef<HTMLElement>(null);
  useEffect(() => { sheet.current?.focus({ preventScroll: true }); }, []);
  const fields = login ? (ui.needTwoFactor ? [...LOGIN_FIELDS, ...TWO_FACTOR_FIELDS] : LOGIN_FIELDS) : REGISTER_FIELDS;

  return (
    <>
      <button type="button" data-action="close-auth" className="auth-shade" aria-label="关闭弹窗" />
      <section ref={sheet} tabIndex={-1} className="auth-sheet pc-dialog" role="dialog" aria-modal="true" aria-label={login ? '登录' : '注册'}>
        <div className="pc-dialog-head">
          <img draggable={false} className="" src={asset('logo.webp')} alt="W国际" />
          <button type="button" aria-label="关闭" data-action="close-auth">×</button>
        </div>
        <img draggable={false} className="pc-dialog-banner" src={asset('9c0ea.webp')} alt="街机捕鱼" />
        <div className="pc-dialog-nav">
          <button type="button" data-action="login" aria-pressed={login}>登录</button>
          <button type="button" data-action="register" aria-pressed={!login}>注册</button>
        </div>
        <div className="pc-fields">
          {fields.map((f) => {
            const shown = f.secret === 'pass' ? ui.showPass : f.secret === 'again' ? ui.showAgain : false;
            return (
              <div className="pc-field" key={f.id}>
                <label htmlFor={f.id}>{f.label}</label>
                <input
                  id={f.id}
                  data-field={f.dataField}
                  type={f.secret && !shown ? 'password' : 'text'}
                  autoComplete={f.autoComplete}
                  maxLength={f.maxLength ?? 64}
                  inputMode={f.inputMode}
                  placeholder={f.placeholder}
                  value={ui[f.key]}
                  onChange={(e) => ui.set(f.key, e.target.value)}
                  onKeyDown={onEnter}
                />
                {f.secret ? (
                  <button type="button" data-action={`eye/${f.secret}`} aria-pressed={shown} aria-label={`显示${f.label}`}>
                    <img draggable={false} className="" src={asset('02ff7.svg')} alt="" />
                  </button>
                ) : null}
                {f.key === 'captcha' && ui.captchaSrc ? (
                  <img draggable={false} src={ui.captchaSrc} width={93} height={30} alt="验证码,点击换一张" data-action="captcha-refresh" role="button" tabIndex={0} />
                ) : null}
              </div>
            );
          })}
        </div>
        <div className="pc-check">
          <button type="button" role="checkbox" aria-checked={login ? ui.remember : ui.agreed} data-action={login ? 'check/remember' : 'check/terms'}>
            <i />{login ? '记住密码' : '我已阅读并同意'}
          </button>
          {login ? (
            <button type="button" data-action="info/忘记密码">忘记密码？</button>
          ) : (
            <>
              <button type="button" data-action="info/相关条款">相关条款</button> 和 <button type="button" data-action="info/隐私政策">隐私政策</button>
            </>
          )}
        </div>
        <button type="button" data-action="submit" className={`pc-submit ${login ? '' : 'pc-gloss'}`} aria-disabled={ui.busy}>{login ? '登录' : '注册'}</button>
        <button type="button" data-action="info/联系客服" className="pc-help">联系客服</button>
        {ui.error ? <div key={ui.errorSeq} className="pc-error" role="alert">{ui.error}</div> : null}
      </section>
    </>
  );
}
