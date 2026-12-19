'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { V2AuthLayer, useV2Action, useV2Surfaces } from '@/components/v2/common/V2Surfaces';
import { v2Login, v2Register, V2_CAPTCHA_URL } from '@/lib/v2/api';
import { normalizeReferralCodeInput } from '@/lib/referralCodeSpec';
import {
  v2AfterAuthHref, v2LoginRequest, v2LoginStep, v2RegisterBody, v2RegisterProblem, v2RegisterStep, type V2AuthStep,
} from './authFlow';
import AuthMobile from './AuthMobile';
import AuthPc from './AuthPc';

/**
 * /v2 登录 / 注册(P1)。表单状态与提交只有这一份;画面按外壳给的 `wide` 分两种画法(只按它分岔,不读屏宽):
 * · 手机(`wide !== true`,含服务端直出与水合首帧):设计稿 login / register 模板,渲染在 `#stage`(`AuthMobile`);
 * · 宽屏(`wide === true`):设计稿 `pc-h5.html` 演示脚本 `pcAuth()` 拼的 `.pc-dialog`,渲染进外壳的登录层 `#auth-layer`
 *   (`V2AuthLayer` → `AuthPc`)。拉宽拉窄只换画法,输入中的内容在这里、不丢。
 * 交互一律 `data-action` 交外壳分派:`submit` · `eye/*` · `check/*` · `login` / `register`(切页签,带上 next)由本组件注册;
 * `close-auth` 手机由 `AuthMobile` 注册、宽屏由 `V2AuthLayer` 接;`info/*` 归外壳的「暂未开放」。
 */

export type V2AuthMode = 'login' | 'register';

export type AuthUi = {
  mode: V2AuthMode;
  username: string;
  password: string;
  confirmPassword: string;
  telegram: string;
  captcha: string;
  refCode: string;
  token: string;
  recoveryCode: string;
  needTwoFactor: boolean;
  showPass: boolean;
  showAgain: boolean;
  remember: boolean;
  agreed: boolean;
  busy: boolean;
  /** 出错提示(接口 message 原文,或本地检查的中文提示);null = 不显示。 */
  error: string | null;
  /** 每出一次错 +1,用作提示框的 key(重新播放出现动画)。 */
  errorSeq: number;
  /** 验证码图地址;挂载前为 null(首渲染不出图,水合安全,也不会两棵树各出一张题)。 */
  captchaSrc: string | null;
  set: (field: AuthTextField, value: string) => void;
};

export type AuthTextField = 'username' | 'password' | 'confirmPassword' | 'telegram' | 'captcha' | 'refCode' | 'token' | 'recoveryCode';

/** 「记住账号」只记账号名,不记密码。 */
const REMEMBER_KEY = 'w2:remember-user';

/** 切页签时保留回跳地址(只带判过的 next)。 */
function tabHref(mode: V2AuthMode, next: string | null): string {
  const base = `/v2/${mode}`;
  return next ? `${base}?next=${encodeURIComponent(v2AfterAuthHref(next))}` : base;
}

export default function V2AuthView({ mode, next, linkRef }: {
  mode: V2AuthMode;
  /** 地址栏的 `?next=` 原文(未判);用到时一律过 `v2AfterAuthHref`。 */
  next: string | null;
  /** 注册页:服务端从 `?ref=` 读到并规范化过的邀请码。 */
  linkRef?: string;
}) {
  const router = useRouter();
  const { wide } = useV2Surfaces();
  const isLogin = mode === 'login';

  const [fields, setFields] = useState<Record<AuthTextField, string>>({
    username: '', password: '', confirmPassword: '', telegram: '', captcha: '', refCode: linkRef ?? '', token: '', recoveryCode: '',
  });
  const [refPrefilled, setRefPrefilled] = useState(false);
  const refTouched = useRef(false);
  const [needTwoFactor, setNeedTwoFactor] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [showAgain, setShowAgain] = useState(false);
  const [remember, setRemember] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorSeq, setErrorSeq] = useState(0);
  // 计数器而不是时间戳(水合安全,`test/hydrationSafety.test.ts`);0 = 还没挂载,不出图。
  const [captchaNonce, setCaptchaNonce] = useState(0);
  // 同一时刻只许一次提交在路上(连点两次「登录」只发一次请求)。
  const inFlight = useRef(false);

  const fail = useCallback((message: string) => {
    setError(message);
    setErrorSeq((n) => n + 1);
  }, []);

  const set = useCallback((field: AuthTextField, value: string) => {
    if (field === 'refCode') {
      refTouched.current = true;
      setRefPrefilled(false);
      value = normalizeReferralCodeInput(value);
    }
    setFields((f) => ({ ...f, [field]: value }));
    setError(null);
  }, []);

  // 记住的账号名:只在浏览器里补(首渲染不读 localStorage)。
  useEffect(() => {
    if (!isLogin) return;
    try {
      const saved = window.localStorage.getItem(REMEMBER_KEY);
      if (saved) {
        setFields((f) => (f.username ? f : { ...f, username: saved }));
        setRemember(true);
      }
    } catch {
      // 浏览器禁用存储 = 不记,不影响登录
    }
  }, [isLogin]);

  // 验证码:挂载后出第一张;画法切换(拉宽拉窄)时换一张,保证 cookie 里的题就是眼前这张图。
  useEffect(() => {
    if (isLogin || wide === null) return;
    setCaptchaNonce((n) => n + 1);
    setFields((f) => ({ ...f, captcha: '' }));
  }, [isLogin, wide]);

  // 地址里没带邀请码:把注册时会回落绑上的那个码预先填进框里(与旧注册框同一接口、同一口径;玩家动过这一栏就不覆盖)。
  useEffect(() => {
    if (isLogin || linkRef) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch('/api/auth/referral-code/prefill', { credentials: 'same-origin', cache: 'no-store' });
        const json: unknown = await res.json();
        const data = json && typeof json === 'object' && (json as { ok?: unknown }).ok === true ? (json as { data?: { code?: unknown } }).data : null;
        const code = typeof data?.code === 'string' ? normalizeReferralCodeInput(data.code) : '';
        if (!alive || !code || refTouched.current) return;
        setFields((f) => ({ ...f, refCode: code }));
        setRefPrefilled(true);
      } catch {
        // 预填失败 = 框里空着;注册时服务端照样回落,不提示
      }
    })();
    return () => { alive = false; };
  }, [isLogin, linkRef]);

  const refreshCaptcha = useCallback(() => {
    setCaptchaNonce((n) => n + 1);
    setFields((f) => ({ ...f, captcha: '' }));
  }, []);

  const finish = useCallback((step: V2AuthStep) => {
    if (step.kind === 'go') {
      // 去回跳地址,并让外壳(服务端布局)重取会话;保持 busy,免得跳转途中再点一次。
      // 顺序必须是先跳再 refresh:实测「先 refresh 再跳」时 refresh 的请求被随后的跳转顶掉,
      // 落到 /v2 后外壳仍是未登录(底栏充值弹「请先登录」,.tmp 实机日志 e2e-run3)。
      router.replace(step.href);
      router.refresh();
      return true;
    }
    if (step.kind === 'twoFactor') setNeedTwoFactor(true);
    fail(step.message);
    return false;
  }, [router, fail]);

  const submit = useCallback(async () => {
    if (inFlight.current) return;
    if (isLogin) {
      const req = v2LoginRequest({ ...fields, needTwoFactor });
      if ('problem' in req) { fail(req.problem); return; }
      inFlight.current = true;
      setBusy(true);
      const res = await v2Login(req.body);
      if (res.ok) {
        try {
          if (remember) window.localStorage.setItem(REMEMBER_KEY, req.body.username);
          else window.localStorage.removeItem(REMEMBER_KEY);
        } catch {
          // 存不下 = 不记
        }
      }
      if (finish(v2LoginStep(res, next))) return;
    } else {
      const input = { ...fields, ref: fields.refCode, refPrefilled, agreed };
      const problem = v2RegisterProblem(input);
      if (problem) { fail(problem); return; }
      inFlight.current = true;
      setBusy(true);
      const res = await v2Register(v2RegisterBody(input));
      if (finish(v2RegisterStep(res, next))) return;
      // 验证码是一次性的:失败必须换一张。
      refreshCaptcha();
    }
    inFlight.current = false;
    setBusy(false);
  }, [isLogin, fields, needTwoFactor, remember, refPrefilled, agreed, next, fail, finish, refreshCaptcha]);

  useV2Action('submit', () => { void submit(); });
  useV2Action('eye/', (action) => {
    if (action === 'eye/pass') setShowPass((v) => !v);
    else if (action === 'eye/again') setShowAgain((v) => !v);
  });
  useV2Action('check/', (action) => {
    if (action === 'check/remember') setRemember((v) => !v);
    else if (action === 'check/terms') setAgreed((v) => !v);
  });
  useV2Action('captcha-refresh', () => refreshCaptcha());
  useV2Action('login', () => { if (!isLogin) router.replace(tabHref('login', next)); });
  useV2Action('register', () => { if (isLogin) router.replace(tabHref('register', next)); });

  const close = useCallback(() => router.push(v2AfterAuthHref(next)), [router, next]);

  const ui: AuthUi = {
    mode, ...fields, needTwoFactor, showPass, showAgain, remember, agreed, busy, error, errorSeq,
    captchaSrc: captchaNonce > 0 ? `${V2_CAPTCHA_URL}?ts=${captchaNonce}` : null,
    set,
  };
  const onEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); }
  };

  if (wide === true) {
    return (
      <V2AuthLayer onClose={close}>
        <AuthPc ui={ui} onEnter={onEnter} />
      </V2AuthLayer>
    );
  }
  return <AuthMobile ui={ui} onEnter={onEnter} onClose={close} />;
}
