'use client';

import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { useV2Action } from '@/components/v2/common/V2Surfaces';
import type { AuthTextField, AuthUi } from './V2AuthView';
import { V2_AUTH_TEXT, V2_USERNAME_MAX } from './authFlow';

/**
 * 手机画面:设计稿 `templates/view-login.html` · `view-filled.html` · `view-error.html` · `view-register.html`,渲染在 `#stage`。
 * 类名照搬;`data-n` 不搬;设计稿「填入账号」按钮与演示邀请码不搬。三态(空 / 已填 / 出错)按设计稿 `data-screen` 切。
 *
 * 设计稿里登录是盖在上一页上的 `#auth-layer`;这里按任务卡放在 `#stage`,于是有几处只能用行内样式摆回设计稿的位置
 * (差异与理由逐条在 `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P1.md`):
 * · 底板:高度 = 一屏减底栏(底栏 124 设计像素),内容超高时随内容长高、整页可滚(设计稿在 `#auth-layer` 里靠 sheet 自身滚动);
 * · 底卡:在底板里按文档流贴底(设计稿是绝对定位贴底);有补出的输入行(两步验证、注册验证码)时高度随内容;
 * · 出错提示:居中、可换行(接口原文长短不一,设计稿那句固定文案是左 239 定宽)。
 * 设计稿没有、接口必需的三处 —— 两步验证输入、注册验证码、邀请码可改 —— 用同类输入行类名(`f183 field-row` · `f184 field-label` · `entry`)拼。
 */

const asset = (file: string) => `/v2/assets/${file}`;

// 设计稿在 `#auth-layer` 里用 `.w2 #auth-layer .auth-sheet{background-image:…-30.351%…!important}` 盖掉模板行内那份(30.351% 会出一道硬边);
// 这里在 `#stage`,那条选择器够不着,直接用它的值。
const SHEET_BG = 'linear-gradient(180deg, rgba(3, 181, 181, 0.2) -30.351%, rgba(255, 255, 255, 0.2) 17.761%), linear-gradient(90deg, rgb(255, 255, 255) 0%, rgb(255, 255, 255) 100%)';
const BOARD_STYLE: CSSProperties = {
  display: 'flex', flexDirection: 'column', justifyContent: 'flex-end',
  minHeight: 'calc(var(--design-height) - 124px)', height: 'auto', paddingBottom: 0,
};
// 标志旁的标语:设计稿 17.687 设计像素(375 宽渲染 8.8px)低于 12px 下限 → 写 24(渲染 12px);放大后向右伸出,不压标志图。
const SLOGAN_STYLE: CSSProperties = { fontSize: 24, right: 'auto' };
const ERROR_STYLE: CSSProperties = {
  top: 'auto', bottom: 'calc(min(453px, var(--design-height) * .4) - 124px)', left: '50%', transform: 'translateX(-50%)',
  maxWidth: 'calc(100% - 64px)', zIndex: 3, pointerEvents: 'none',
};

type InputProps = {
  ui: AuthUi;
  field: AuthTextField;
  dataField: string;
  label: string;
  type?: 'text' | 'password';
  placeholder: string;
  autoComplete: string;
  maxLength?: number;
  inputMode?: 'text' | 'numeric';
  onEnter: (e: KeyboardEvent<HTMLInputElement>) => void;
};

function Entry({ ui, field, dataField, label, type = 'text', placeholder, autoComplete, maxLength = 64, inputMode = 'text', onEnter }: InputProps) {
  return (
    <input
      className="entry"
      data-field={dataField}
      aria-label={label}
      autoComplete={autoComplete}
      spellCheck={false}
      inputMode={inputMode}
      maxLength={maxLength}
      type={type}
      placeholder={placeholder}
      value={ui[field] as string}
      onChange={(e) => ui.set(field, e.target.value)}
      onKeyDown={onEnter}
    />
  );
}

/** 普通输入行(设计稿账号行 `f183 field-row`)。 */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="f183 field-row">
      <p className="f184 field-label">{label}</p>
      {children}
    </div>
  );
}

/** 带眼睛的密码行(设计稿 `f185 field-row` > `f186` + `f187 eye-toggle`)。 */
function SecretRow({ ui, field, dataField, label, shown, eye, placeholder, autoComplete, onEnter }: {
  ui: AuthUi; field: AuthTextField; dataField: string; label: string; shown: boolean; eye: string; placeholder: string; autoComplete: string;
  onEnter: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="f185 field-row">
      <div className="f186">
        <p className="f184 field-label">{label}</p>
        <Entry ui={ui} field={field} dataField={dataField} label={label} type={shown ? 'text' : 'password'} placeholder={placeholder} autoComplete={autoComplete} onEnter={onEnter} />
      </div>
      <div className="f187 eye-toggle" data-action={eye} role="button" tabIndex={0} aria-label={`显示或隐藏${label}`} aria-pressed={shown}>
        <div className="f188">
          <img alt="" className="f6" src={asset('02ff7.svg')} draggable={false} decoding="async" />
        </div>
      </div>
    </div>
  );
}

/** 勾选框的两种画法(设计稿 view-login 未勾 / view-filled 已勾)。 */
function CheckIcon({ on }: { on: boolean }) {
  return on ? (
    <>
      <div className="f192"><div className="f209" /></div>
      <div className="f210"><div className="f211"><div className="f212"><img alt="" className="f6" src={asset('c0291.svg')} draggable={false} decoding="async" /></div></div></div>
    </>
  ) : (
    <div className="f192"><div className="f193" /></div>
  );
}

function Heading() {
  return (
    <>
      <div className="f165 grabber" />
      <div className="f166 auth-heading">
        <div className="f10">
          <div className="f11"><img alt="W国际" className="f12" src={asset('910b0.webp')} draggable={false} decoding="async" /></div>
          <div className="f167" style={SLOGAN_STYLE}><p className="f14">小梦想 大乐透</p></div>
          <div className="f168">
            <div className="f16"><p className="f14">博千万</p></div>
            <div className="f17"><p className="f14">2U</p></div>
          </div>
          <div className="f18"><div className="f19"><div className="f20"><div className="f21"><img alt="" className="f22" src={asset('897d1.svg')} draggable={false} decoding="async" /></div></div></div></div>
        </div>
        <div className="f169" data-action="close-auth" role="button" tabIndex={0} aria-label="关闭">
          <div className="f170"><div className="f171"><div className="f172"><img alt="" className="f22" src={asset('cbfc9.svg')} draggable={false} decoding="async" /></div></div></div>
        </div>
      </div>
      <div className="f24">
        <div className="f25"><img alt="街机捕鱼" className="f26" src={asset('9c0ea.webp')} draggable={false} decoding="async" /></div>
        <div className="f173">
          <div className="f174" /><div className="f175" /><div className="f174" /><div className="f174" /><div className="f174" />
        </div>
      </div>
    </>
  );
}

function Tabs({ login }: { login: boolean }) {
  // 选中页签用 f177 / f178,未选中用 f179 / f180(两份模板互换)。
  return (
    <div className="f176">
      <div className={login ? 'f177' : 'f179'} data-action="login" role="button" tabIndex={0} aria-label="登录选项卡" aria-pressed={login}>
        <p className={login ? 'f178' : 'f180'} style={{ lineHeight: '50.0px' }}>登录</p>
      </div>
      <div className={login ? 'f179' : 'f177'} data-action="register" role="button" tabIndex={0} aria-label="注册选项卡" aria-pressed={!login}>
        <p className={login ? 'f180' : 'f178'} style={{ lineHeight: '50.0px' }}>注册</p>
      </div>
    </div>
  );
}

function Help() {
  return (
    <div className="f201">
      <div className="f202">
        <div className="f203" data-action="info/联系客服" role="button" tabIndex={0} aria-label="联系客服">
          <p className="f14" style={{ lineHeight: '39.0px' }}>联系客服</p>
        </div>
      </div>
    </div>
  );
}

export default function AuthMobile({ ui, onEnter, onClose }: {
  ui: AuthUi;
  onEnter: (e: KeyboardEvent<HTMLInputElement>) => void;
  onClose: () => void;
}) {
  useV2Action('close-auth', () => onClose());
  const login = ui.mode === 'login';
  const extraRows = login ? ui.needTwoFactor : true;
  // 设计稿三态:空 login / 已填 filled / 出错 error;注册 register。补了输入行时不用设计稿的定高(高度随内容)。
  const screen = !login ? 'register' : ui.error ? 'error' : ui.username || ui.password ? 'filled' : 'login';
  const sheetStyle: CSSProperties = { backgroundImage: SHEET_BG, position: 'relative', bottom: 'auto', ...(extraRows ? { height: 'auto' } : null) };

  return (
    <div className="f162 board auth-board" data-screen={screen} style={BOARD_STYLE}>
      <div className="f163 auth-shade" data-action="close-auth" />
      <div className="f164 auth-sheet" style={sheetStyle} role="dialog" aria-modal="true" aria-label={login ? '登录' : '注册'} tabIndex={-1}>
        <Heading />
        <Tabs login={login} />
        <div className="f181">
          <div className="f182">
            {login ? (
              <>
                <Row label="账号">
                  <Entry ui={ui} field="username" dataField="user" label="账号" placeholder="请输入账号" autoComplete="username" onEnter={onEnter} />
                </Row>
                <SecretRow ui={ui} field="password" dataField="pass" label="密码" shown={ui.showPass} eye="eye/pass" placeholder="请输入密码" autoComplete="current-password" onEnter={onEnter} />
                {ui.needTwoFactor ? (
                  <>
                    <Row label="动态码">
                      <Entry ui={ui} field="token" dataField="token" label="动态码" placeholder="6 位动态验证码" autoComplete="one-time-code" inputMode="numeric" maxLength={8} onEnter={onEnter} />
                    </Row>
                    <Row label="恢复码">
                      <Entry ui={ui} field="recoveryCode" dataField="recovery" label="备用恢复码" placeholder="没有动态码时填备用恢复码" autoComplete="off" maxLength={32} onEnter={onEnter} />
                    </Row>
                  </>
                ) : null}
              </>
            ) : (
              <>
                <Row label="账号">
                  <Entry ui={ui} field="username" dataField="user" label="账号" placeholder={V2_AUTH_TEXT.usernameHint} autoComplete="username" maxLength={V2_USERNAME_MAX} onEnter={onEnter} />
                </Row>
                <SecretRow ui={ui} field="password" dataField="pass" label="密码" shown={ui.showPass} eye="eye/pass" placeholder={V2_AUTH_TEXT.passwordHint} autoComplete="new-password" onEnter={onEnter} />
                <SecretRow ui={ui} field="confirmPassword" dataField="again" label="确认密码" shown={ui.showAgain} eye="eye/again" placeholder="请再次输入密码" autoComplete="new-password" onEnter={onEnter} />
                <Row label="TG账号">
                  <Entry ui={ui} field="telegram" dataField="tg" label="TG账号" placeholder="填写您的TG账号" autoComplete="off" onEnter={onEnter} />
                </Row>
                <Row label="邀请码">
                  <Entry ui={ui} field="refCode" dataField="invite" label="邀请码" placeholder="没有可不填" autoComplete="off" maxLength={16} onEnter={onEnter} />
                </Row>
                <Row label="验证码">
                  <Entry ui={ui} field="captcha" dataField="captcha" label="验证码" placeholder="请输入右侧验证码" autoComplete="off" maxLength={16} onEnter={onEnter} />
                  {ui.captchaSrc ? (
                    <img alt="验证码,点击换一张" src={ui.captchaSrc} width={186} height={60} data-action="captcha-refresh" role="button" tabIndex={0} draggable={false} />
                  ) : null}
                </Row>
              </>
            )}
          </div>
          {login ? (
            <div className="f189">
              <div className="f190 check-control" data-action="check/remember" role="checkbox" tabIndex={0} aria-label="记住账号" aria-checked={ui.remember}>
                <div className="f191 check-icon"><CheckIcon on={ui.remember} /></div>
                <div className="f194"><div className="f195"><p className="f14" style={{ lineHeight: '36.0px' }}>记住密码</p></div></div>
              </div>
              <div className="f196" data-action="info/忘记密码" role="button" tabIndex={0} aria-label="忘记密码">
                <p className="f14" style={{ lineHeight: '36.0px' }}>忘记密码？</p>
              </div>
            </div>
          ) : (
            <div className="f189">
              <div className="f190 check-control">
                <button className="f191 check-icon" type="button" id="w2-consent" data-action="check/terms" role="checkbox" aria-label="同意条款" aria-checked={ui.agreed}>
                  <CheckIcon on={ui.agreed} />
                </button>
                <div className="f194">
                  <div className="f195 terms-copy">
                    <p>
                      <label className="f14" htmlFor="w2-consent">我已阅读并同意 </label>
                      <span className="f220" data-action="info/相关条款" role="button" tabIndex={0}>相关条款</span>
                      <span className="f14"> 和 </span>
                      <span className="f220" data-action="info/隐私政策" role="button" tabIndex={0}>隐私政策</span>
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
        <div className="f197">
          <div className="f198">
            {login ? (
              <div className="f199" data-action="submit" role="button" tabIndex={0} aria-label="登录" aria-disabled={ui.busy}>
                <div className="f200"><p className="f14">登录</p></div>
              </div>
            ) : (
              <div className="f221 register-cta" data-action="submit" role="button" tabIndex={0} aria-label="注册" aria-disabled={ui.busy}>
                <div className="f200"><p className="f14">注册</p></div>
              </div>
            )}
            <Help />
          </div>
        </div>
      </div>
      {ui.error ? (
        <div key={ui.errorSeq} className="f213 auth-error" role="alert" style={ERROR_STYLE}>
          <div className="f214"><img alt="" className="f6" src={asset('ca6c0.svg')} draggable={false} decoding="async" /></div>
          <div className="f215" style={{ whiteSpace: 'normal' }}><p className="f14" style={{ lineHeight: '39.0px' }}>{ui.error}</p></div>
        </div>
      ) : null}
    </div>
  );
}
