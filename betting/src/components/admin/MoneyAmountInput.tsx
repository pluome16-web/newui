'use client';
import { useState } from 'react';
import { Input } from 'antd';
import { centsToAmount } from './usdFormat';
import { toMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';

/**
 * 后台的**金额输入框**(2026-09-20)。界面单位是美元,存下去是**分**。
 *
 * ── 为什么要有这个组件(它修的是一个实撞的缺陷)────────────────────────────
 * 运营报「金额只能填个位数」。原因不是哪里写了上限,是**两件各自都对的事撞在一起**:
 *
 *   ① 受控值一直是**格式化后的**金额(`centsToAmount` 恒产出两位小数);
 *   ② `onChange` 拿**整串文本**去校验 `/^\d+(\.\d{0,2})?$/`,不匹配就直接 return。
 *
 * 于是:输入 `1` → 存成 100 分 → 框里立刻变成 `1.00`、光标跳到末尾 →
 * 再输入 `0` → 整串是 `1.000` → **三位小数,被正则挡掉** → 什么都没发生。
 * 运营只能把光标手动挪到小数点前面一位一位插,才填得出 `10000`。
 * 两处代码单看都对,typecheck 与单测都看不见 —— **只有真的在框里打字才撞得到**。
 *
 * 这个写法此前被抄了 **4 份**(积木编辑器的金额框、分档表的两个框、总量上限的每日上限),
 * 正是本仓库「同一个视觉元素必须收进一个共用组件」那条规矩要防的形态。
 *
 * ── 修法:打字时不格式化,失焦才格式化 ────────────────────────────────────
 * 聚焦期间用本地草稿字符串,原样回显运营打的东西;失焦时才按分回填成 `X.YY`。
 * **绝不在每次按键后重写输入框内容** —— 那正是上面那个缺陷的成因。
 *
 * ⚠️ **换算只走 `toMinorUnits`(十进制 BigInt)**,这里一个 `* 100` 都没有 ——
 * 金额红线:发钱的地方不许出现浮点。
 */
export function MoneyAmountInput({
  cents, onChangeCents, prefix = '$', placeholder = '0.00', disabled, style, allowEmpty = true,
}: {
  /** 当前值,**单位是分**;`null` / `undefined` / `''` = 没有值。 */
  cents: string | number | null | undefined;
  /** 回调给出的也是**分**(字符串);清空时给 `''`。 */
  onChangeCents: (cents: string) => void;
  prefix?: string;
  placeholder?: string;
  disabled?: boolean;
  style?: React.CSSProperties;
  /** 清空时给 `''`(默认)。分档表那种「清空当 0」的口径传 false。 */
  allowEmpty?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (cents === null || cents === undefined || cents === '' ? '' : centsToAmount(String(cents)));
  return (
    <Input
      prefix={prefix}
      style={style}
      disabled={disabled}
      placeholder={placeholder}
      value={shown}
      onFocus={() => setDraft(shown)}
      onBlur={() => setDraft(null)}
      onChange={(e) => {
        const raw = e.target.value.trim();
        // **`\d*` 不是 `\d+`**:打到一半的 `.`、`.5`、空串都要放行,
        // 否则「先打小数点」这条路又会被挡住(与本文件头那个缺陷同源)。
        if (raw !== '' && !/^\d*(\.\d{0,2})?$/.test(raw)) return;
        setDraft(raw);
        if (raw === '' || raw === '.') { onChangeCents(allowEmpty ? '' : '0'); return; }
        onChangeCents(toMinorUnits(raw, ACCOUNT_CURRENCY).toString());
      }}
    />
  );
}
