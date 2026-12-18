'use client';
import { useEffect, useRef, useState } from 'react';
import { EyeOutlined, EyeInvisibleOutlined, ReloadOutlined } from '@/components/ui/icons';
import { SupportEntry } from '@/components/aurora/SupportEntry';
import {
  REFERRAL_CODE_LEN, normalizeReferralCodeInput, referralCodeHint, referralCodeLocalState,
  referralCodeSubmittable, type ReferralCodeInputState,
} from '@/lib/referralCodeSpec';

// 后端真实规则(src/app/api/auth/register/route.ts):账号 3–20 位、仅字母数字下划线;
// 密码 ≥ 8 位。前端内联提示 + 提交前拦截,避免用户提交后才知道规则。
const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
const PASSWORD_MIN = 8;

// 登录/注册表单(内嵌在 AuthModal 的玻璃弹窗里,自己不再画卡片外壳)。
// mode 由外部受控:顶部分段切换只切 mode,不关弹窗、不跳页,账号/密码保留。
export function AuthForm({ mode, onModeChange, onSuccess, supportEnabled, brandName, logoMark }: {
  mode: 'login' | 'register';
  /** 电脑端品牌行(原型 `.auth-brand`,`hidden lg:flex`);不传就不画 */
  brandName?: string;
  logoMark?: string | null;
  onModeChange: (m: 'login' | 'register') => void;
  onSuccess: () => void;
  /** 租户开通了 AI 客服吗。**未开通不渲染** —— 点了没反应的入口比没有更糟。 */
  supportEnabled?: boolean;
}) {
  const isLogin = mode === 'login';

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [telegram, setTelegram] = useState('');
  const [email, setEmail] = useState('');
  const [captcha, setCaptcha] = useState('');
  const [token, setToken] = useState('');
  const [needToken, setNeedToken] = useState(false);
  // 计数器而不是 `Date.now()` —— 理由同 `forgot-password/ForgotClient.tsx`。
  // 本组件今天只在弹窗里挂载(挂载时已在浏览器,服务端不渲染),所以此刻还撞不到水合失败;
  // 但「把 `<AuthForm>` 放进某个直出页面」是随时会发生的一步,而那一步不会有任何东西提醒。
  // 两处写法保持一致,`test/hydrationSafety.test.ts` 钉住。
  const [captchaNonce, setCaptchaNonce] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false); // 429:失败过多,账户临时锁定
  const [loading, setLoading] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  // 邀请码(选填)。2026-09-11 起可以**手填**(PO:代理在聊天群里发码,玩家照着输);
  // 邀请链接 /register?ref=CODE 会被重定向到 /?auth=register&ref=CODE,带进来的码预填在框里、可改可清空。
  const [refCode, setRefCode] = useState('');
  const [refFromLink, setRefFromLink] = useState(false);
  // 码是按推广来源自动填的(PO 2026-09-28)。玩家一改就清掉 —— 之后就是他自己填的码。
  // 只用于埋点口径;界面上**不说明码的来处**(PO 同日定:只填上即可)。
  const [refPrefilled, setRefPrefilled] = useState(false);
  const [refState, setRefState] = useState<ReferralCodeInputState>('empty');

  useEffect(() => {
    const fromUrl = normalizeReferralCodeInput(new URLSearchParams(window.location.search).get('ref'));
    if (fromUrl) { setRefCode(fromUrl); setRefFromLink(true); }
  }, []);

  // 地址里没带码时,把**注册时会回落绑上的那个码**预先填进框里(ADR-33 的回落此前对玩家不可见:
  // 框里空着,注册完却有了上级)。只在注册态问一次;玩家已经动过这一栏就不覆盖。
  const prefillAsked = useRef(false);
  const refTouched = useRef(false);
  useEffect(() => {
    if (isLogin || prefillAsked.current) return;
    prefillAsked.current = true;
    if (new URLSearchParams(window.location.search).get('ref')) return;
    // 不做「卸载即作废」的取消:开发模式下副作用会被跑两遍,第一遍被作废、第二遍又被上面的
    // 「只问一次」挡掉,框就永远是空的(2026-09-28 实机撞到)。是否覆盖只看玩家动没动过这一栏。
    (async () => {
      try {
        const res = await fetch('/api/auth/referral-code/prefill', { cache: 'no-store' });
        const json = await res.json();
        const code = json.ok ? normalizeReferralCodeInput(json.data?.code) : '';
        if (!code || refTouched.current) return;
        setRefCode(code);
        setRefFromLink(true);
        setRefPrefilled(true);
      } catch {
        // 预填失败 = 框里空着,注册时服务端照样回落;不提示
      }
    })();
  }, [isLogin]);

  // 框里说「有效」的前提是**服务端查到了人**(返佣盘点 #5:此前地址里带着码就显示「已应用」,
  // 码写错、链接被截断也照说,注册后静默不绑定)。查人与注册接口是同一个函数。
  useEffect(() => {
    const local = referralCodeLocalState(refCode, refFromLink);
    if (local !== 'needsCheck') { setRefState(local); return; }
    setRefState('checking');
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/auth/referral-code?code=${encodeURIComponent(refCode)}`, { cache: 'no-store' });
        const json = await res.json();
        if (!alive) return;
        // 请求本身失败(限流 / 网络)≠ 码不存在:放行,注册时服务端会用同一个函数再核一次。
        setRefState(json.ok ? (json.data?.valid ? 'valid' : 'invalid') : 'unknown');
      } catch {
        if (alive) setRefState('unknown');
      }
    }, 300);
    return () => { alive = false; clearTimeout(timer); };
  }, [refCode, refFromLink]);

  function refreshCaptcha() {
    setCaptchaNonce((n) => n + 1);
    setCaptcha('');
  }

  // 切换登录/注册:保留账号密码,清掉一次性状态(错误、2FA、验证码)。
  function switchMode(m: 'login' | 'register') {
    if (m === mode) return;
    setError(null);
    setLocked(false);
    setNeedToken(false);
    setToken('');
    refreshCaptcha();
    setTouched({});
    onModeChange(m);
  }

  const userOk = USERNAME_RE.test(username);
  const pwOk = password.length >= PASSWORD_MIN;
  const matchOk = password === confirmPassword;
  // 邀请码填了但查不到人 / 格式不对 / 还在核对时,**不许注册**(PO 2026-09-11 定「拦住,提示改正」)。
  // 清空邀请码就能注册 —— 那时仍走 30 天推广来源回落(ADR-33)。
  const canSubmit = isLogin
    ? username.length > 0 && password.length > 0
    : userOk && pwOk && matchOk && captcha.length > 0 && referralCodeSubmittable(refState);
  const refHint = referralCodeHint(refState);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLocked(false);

    if (!isLogin && !canSubmit) {
      setTouched({ username: true, password: true, confirmPassword: true, captcha: true });
      return;
    }

    setLoading(true);
    try {
      let body: Record<string, unknown>;
      if (isLogin) {
        body = { username, password };
        if (needToken && token) body.token = token;
      } else {
        body = { username, password, confirmPassword, captcha };
        if (telegram.trim()) body.telegram = telegram.trim();
        // **表单与 zod 同批交付**:少这一行,玩家填的邮箱会被静默丢掉且不报错。
        if (email.trim()) body.email = email.trim();
        if (refCode) body.ref = refCode;
        if (refCode && refPrefilled) body.refPrefilled = true;
      }

      const res = await fetch(isLogin ? '/api/auth/login' : '/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

      // 428 = 该账户开了 2FA,需要动态码(表单下方追加输入框)。
      if (isLogin && res.status === 428) {
        setNeedToken(true);
        setError('该账户已开启两步验证,请输入动态码');
        return;
      }

      const json = await res.json();
      if (!json.ok) {
        if (res.status === 429) setLocked(true); // 失败过多 → 临时锁定,单独提示
        if (!isLogin) refreshCaptcha();          // 验证码是一次性挑战,失败必须换一张
        setError(json.error || '操作失败');
        return;
      }
      onSuccess();
    } catch {
      if (!isLogin) refreshCaptcha();
      setError('网络错误');
    } finally {
      setLoading(false);
    }
  }

  const sub = { color: 'var(--au-sub)' };
  const blur = (k: string) => () => setTouched((t) => ({ ...t, [k]: true }));

  return (
    // `pc-auth` / `pc-auth-*`:电脑端照原型 `.auth-card` 换皮的挂点,规则只在 ≥1024 的 shell.css 里,手机外观不变
    <div className="pc-auth">
      {brandName && (
        <div className="pc-auth-brand hidden lg:flex">
          <span className="pc-logo-mark">
            {logoMark ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logoMark} alt="" aria-hidden />
            ) : brandName.slice(0, 1).toUpperCase()}
          </span>
          <div><b>{brandName}</b><small>{isLogin ? '欢迎回来' : '创建账户'}</small></div>
        </div>
      )}
      {/* 登录/注册分段切换(不关弹窗、不跳页) */}
      <div className="pc-auth-seg mb-4 flex gap-1 rounded-pill p-1" style={{ background: 'var(--au-chip)', border: '1px solid var(--au-hair)' }}>
        {(['login', 'register'] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => switchMode(m)}
            className="au-seg flex-1 text-center"
            data-active={mode === m}
          >
            {m === 'login' ? '登录' : '注册'}
          </button>
        ))}
      </div>

      <form onSubmit={submit} className="pc-auth-form space-y-4">
        <Field label="账号" hint={isLogin ? undefined : '3–20 位,仅字母、数字、下划线'} bad={!isLogin && touched.username && !userOk}>
          <input
            className="au-input"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            onBlur={blur('username')}
            required
          />
        </Field>

        <Field label="密码" hint={isLogin ? undefined : `至少 ${PASSWORD_MIN} 位`} bad={!isLogin && touched.password && !pwOk}>
          <div className="relative">
            <input
              className="au-input pr-10"
              type={showPw ? 'text' : 'password'}
              autoComplete={isLogin ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onBlur={blur('password')}
              required
            />
            <button
              type="button"
              onClick={() => setShowPw((v) => !v)}
              aria-label={showPw ? '隐藏密码' : '显示密码'}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-sm"
              style={sub}
            >
              {showPw ? <EyeInvisibleOutlined /> : <EyeOutlined />}
            </button>
          </div>
        </Field>

        {/* **「忘记密码?」入口。无条件常驻** —— 显示条件不许是「租户配了邮件没有」:
            两步验证 / 支付密码 / 客服协助这三条路根本不依赖邮件,而 2026-08-05
            第六轮复审正是查出初稿把整个入口挂在了邮件配置上 ——
            那会让没配邮件的租户,玩家连另外三条路都进不去。
            客服那条永远可走 ⇒ 至少有一条路 ⇒ 入口无条件在。 */}
        {isLogin && (
          <div className="-mt-1 text-right">
            <a href="/forgot-password" className="text-xs font-semibold" style={{ color: 'var(--au-tag)' }}>
              忘记密码?
            </a>
          </div>
        )}

        {!isLogin && (
          <>
            <Field label="确认密码" bad={touched.confirmPassword && !matchOk} hint={touched.confirmPassword && !matchOk ? '两次密码不一致' : undefined}>
              <input
                className="au-input"
                type={showPw ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                onBlur={blur('confirmPassword')}
                required
              />
            </Field>

            {/* **选填邮箱**(用户 2026-08-05 拍板 A)。极简注册是转化的关键,
                所以只加一个框、不加验证步骤 —— 代价必须写在界面上:
                **填了 ≠ 能找回密码**,要去安全中心完成邮箱验证才算数。
                不说这句的话,玩家会以为自己已经有找回能力了,而真到忘记密码那天才发现没有。 */}
            <Field label="邮箱(可选)" hint="填了之后请到「安全中心」完成验证 —— 未验证的邮箱不能用于找回密码">
              <input
                className="au-input"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>

            <Field label="Telegram 用户名(可选)">
              <input
                className="au-input"
                type="text"
                placeholder="@yourname"
                value={telegram}
                onChange={(e) => setTelegram(e.target.value)}
              />
            </Field>

            {/* 邀请码(选填)。提示随核对结果变:「有效」只在服务端查到人之后出现,
                查不到 / 格式不对时标红且注册按钮不可点,清空即可按普通注册。 */}
            <Field label="邀请码(选填)" hint={refHint.text} tone={refHint.tone}>
              <input
                className="au-input font-mono uppercase tracking-wider"
                type="text"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={REFERRAL_CODE_LEN}
                placeholder="没有可不填"
                value={refCode}
                onChange={(e) => { refTouched.current = true; setRefFromLink(false); setRefPrefilled(false); setRefCode(normalizeReferralCodeInput(e.target.value)); }}
              />
            </Field>

            <Field label="图形验证码">
              <div className="flex items-center gap-2">
                <input
                  className="au-input flex-1"
                  type="text"
                  autoComplete="off"
                  value={captcha}
                  onChange={(e) => setCaptcha(e.target.value)}
                  required
                />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/captcha?ts=${captchaNonce}`}
                  alt="验证码"
                  className="h-10 w-24 shrink-0 cursor-pointer rounded-lg bg-white"
                  style={{ border: '1px solid var(--au-hair)' }}
                  onClick={refreshCaptcha}
                  title="点击刷新"
                />
                <button type="button" onClick={refreshCaptcha} aria-label="刷新验证码" className="au-icon-btn shrink-0 !h-10 !w-10">
                  <ReloadOutlined />
                </button>
              </div>
            </Field>
          </>
        )}

        {isLogin && needToken && (
          <Field label="动态码(2FA)">
            <input
              className="au-input font-mono tracking-[0.4em]"
              inputMode="numeric"
              maxLength={6}
              placeholder="6 位动态验证码"
              value={token}
              onChange={(e) => setToken(e.target.value.replace(/\D/g, ''))}
              autoFocus
            />
          </Field>
        )}

        {error && (
          <p
            className="pc-aerr rounded-xl px-3 py-2 text-sm"
            data-lock={locked}
            style={locked
              ? { background: 'color-mix(in srgb, var(--au-down) 16%, transparent)', color: 'var(--au-down)', fontWeight: 600 }
              : { background: 'color-mix(in srgb, var(--au-down) 12%, transparent)', color: 'var(--au-down)' }}
          >
            {locked ? '🔒 ' : ''}{error}
          </p>
        )}

        <button className="pc-auth-submit au-btn h-11 w-full" disabled={loading || !canSubmit}>
          {loading ? '处理中…' : isLogin ? '登录' : '注册'}
        </button>
      </form>

      {/* 客服:**未登录玩家没有个人中心**,这里是移动端未登录玩家唯一的门(桌面另有悬浮球,这一行是弹窗盖住球时的第二个门)。
          放在表单之后:先让人完成登录/注册这件主事,解决不了再找人。 */}
      {supportEnabled && <SupportEntry variant="link" />}
    </div>
  );
}

// 表单字段:标签 + 控件 + 规则提示。`bad` / `tone: 'bad'` 转为警示色,`tone: 'good'` 转为涨色。
function Field({ label, hint, bad, tone, children }: {
  label: string; hint?: string; bad?: boolean; tone?: 'good' | 'bad' | 'muted'; children: React.ReactNode;
}) {
  const color = tone === 'good' ? 'var(--au-up)' : bad || tone === 'bad' ? 'var(--au-down)' : 'var(--au-sub)';
  return (
    <div className="pc-af">
      <span className="pc-al mb-1.5 block text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>{label}</span>
      {children}
      {hint && (
        <p className="pc-ah mt-1 text-xs" style={{ color }}>{hint}</p>
      )}
    </div>
  );
}
