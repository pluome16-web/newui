'use client';
import { useEffect, useRef } from 'react';

// 6 格支付密码输入(2026-08-05 用户要求)。**全站唯一一份。**
//
// ── 为什么必须是共用基元,不是各页各写 ────────────────────────────────────
// 支付密码有**四个**输入点:安全中心设置 · 提现授权 · 绑定收款地址 · 忘记密码找回。
// 各写一遍的结果在改之前就已经能看到了:安全中心用 `tracking-[0.4em]` 假装分格、
// 地址簿是个普通密码框、找回页又是另一种 —— 同一个东西在四个地方长得都不一样,
// 而且**粘贴、退格、移动端数字键盘这些行为各有各的坑**,修好一处不代表修好四处。
//
// ── 口径不是这个组件定的 ──────────────────────────────────────────────────
// 「支付密码 = 6 位数字」是**后端既定的**(`api/account/payment-password` 的
// zod 是 `/^\d{6}$/`)。所以本组件是让界面**对齐**既有口径,不是改口径 ——
// 存量玩家设的本来就只能是 6 位数字,不存在输不进去的老数据。
// 要改位数得先改后端那条 zod,再改这里的 `LEN`,两处同批。
//
// ── 几个必须做对、做错了只有真人用才发现的行为 ────────────────────────────
// ① **粘贴**:玩家从密码管理器/短信里复制的是一整串「123456」。只认单字符输入的话,
//    粘贴会只进第一格 —— 而这在开发者自己敲键盘测试时完全不会遇到。
// ② **退格**:空格上按退格要跳回上一格并清掉它,否则玩家会卡在一个删不掉的格子里。
// ③ **移动端键盘**:`inputMode="numeric"` 才弹数字键盘;不给的话弹全键盘,
//    玩家要自己切到数字页。
// ④ **自动填充要挡掉**:密码管理器会把登录密码塞进这六个格子。
//    ⚠️ `autoComplete="off"` **对密码框是没用的** —— Chrome 明确忽略它(理由是"用户
//    应该始终能用保存的密码"),这条只挡得住普通文本框。挡密码框要用
//    `autoComplete="new-password"`:那是"这是在设新密码"的语义,浏览器于是不填旧的。
//    2026-08-10 实机拍到:提现页六格里第一格被填了保存的登录密码,同时**金额框**
//    被填成了用户名 —— 因为浏览器把「文本框 + 密码框」整体认成了登录表单。
//    所以两边都要挡:这里挡密码那一半,表单里的金额框挡用户名那一半。

const LEN = 6;

export function PinInput({
  value, onChange, autoFocus = false, disabled = false, id, placeholder, className,
  ariaLabel = '6 位支付密码', masked = true,
}: {
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
  disabled?: boolean;
  id?: string;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  /**
   * 遮成圆点。**支付密码要遮(默认),两步验证动态码不遮。**
   * 动态码 30 秒就换一个,遮起来没有任何安全收益,只会让人输错了也看不出来 ——
   * 而输错动态码的代价是等下一个 30 秒。
   */
  masked?: boolean;
}) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = value.padEnd(LEN, ' ').slice(0, LEN).split('');

  useEffect(() => {
    if (autoFocus) refs.current[0]?.focus();
  }, [autoFocus]);

  /** 把新值写回去,并把焦点移到「下一个该填的格子」。 */
  function commit(next: string, focusIdx: number) {
    onChange(next.slice(0, LEN));
    const i = Math.max(0, Math.min(LEN - 1, focusIdx));
    refs.current[i]?.focus();
    refs.current[i]?.select();
  }

  function onInput(idx: number, raw: string) {
    // 只留数字。**取最后一位** —— 格子里已有值时再输一个,玩家的意思是"改成新的"
    const d = raw.replace(/\D/g, '');
    if (!d) return;
    if (d.length > 1) {
      // 一次进来多位 = 粘贴或输入法整串上屏:从当前格开始铺开
      const arr = value.split('');
      for (let i = 0; i < d.length && idx + i < LEN; i++) arr[idx + i] = d[i];
      commit(arr.join('').slice(0, LEN), Math.min(idx + d.length, LEN - 1));
      return;
    }
    const arr = value.padEnd(LEN, ' ').split('');
    arr[idx] = d;
    commit(arr.join('').trimEnd(), idx + 1);
  }

  function onKeyDown(idx: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace') {
      e.preventDefault();
      const arr = value.padEnd(LEN, ' ').split('');
      if (arr[idx] !== ' ' && arr[idx] !== undefined) {
        // 本格有值:清掉它,焦点不动
        arr[idx] = ' ';
        commit(arr.join('').trimEnd(), idx);
      } else if (idx > 0) {
        // 本格已空:退回上一格并清掉 —— 少了这一支,玩家会卡在空格子上删不动
        arr[idx - 1] = ' ';
        commit(arr.join('').trimEnd(), idx - 1);
      }
      return;
    }
    if (e.key === 'ArrowLeft' && idx > 0) { e.preventDefault(); refs.current[idx - 1]?.focus(); }
    if (e.key === 'ArrowRight' && idx < LEN - 1) { e.preventDefault(); refs.current[idx + 1]?.focus(); }
  }

  function onPaste(idx: number, e: React.ClipboardEvent<HTMLInputElement>) {
    const d = e.clipboardData.getData('text').replace(/\D/g, '');
    if (!d) return;
    e.preventDefault();
    const arr = value.padEnd(LEN, ' ').split('');
    for (let i = 0; i < d.length && idx + i < LEN; i++) arr[idx + i] = d[i];
    commit(arr.join('').trimEnd(), Math.min(idx + d.length, LEN - 1));
  }

  return (
    <div className={`flex gap-2${className ? ` ${className}` : ''}`} role="group" aria-label={ariaLabel}
      data-placeholder={placeholder || undefined} data-filled={value.length > 0 ? 'true' : 'false'}>
      {Array.from({ length: LEN }, (_, i) => {
        const ch = digits[i] === ' ' ? '' : digits[i];
        return (
          <input
            key={i}
            id={i === 0 ? id : undefined}
            ref={(el) => { refs.current[i] = el; }}
            // 遮蔽用 password(圆点);不遮时用 text —— 但仍要 inputMode=numeric 弹数字键盘
            type={masked ? 'password' : 'text'}
            inputMode="numeric"
            // new-password 而不是 off:见文件头 ④,off 对密码框会被 Chrome 忽略
            autoComplete="new-password"
            // 密码管理器会把登录密码塞进来 —— 这三个属性是既有代码里已经在用的挡法
            data-1p-ignore
            data-lpignore="true"
            data-form-type="other"
            maxLength={1}
            disabled={disabled}
            aria-label={`${ariaLabel} 第 ${i + 1} 位`}
            value={ch}
            onChange={(e) => onInput(i, e.target.value)}
            onKeyDown={(e) => onKeyDown(i, e)}
            onPaste={(e) => onPaste(i, e)}
            onFocus={(e) => e.target.select()}
            className="au-input h-12 flex-1 px-0 text-center font-mono text-lg tabular-nums"
          />
        );
      })}
    </div>
  );
}
