import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// 后台金额输入框(2026-09-20)。**运营实撞:金额只能填个位数。**
//
// 成因不是哪里写了上限,是两件各自都对的事撞在一起:
//   ① 受控值一直是**格式化后的**金额(恒两位小数);
//   ② onChange 拿**整串文本**校验 `/^\d+(\.\d{0,2})?$/`,不匹配就 return。
// 输入 `1` → 框里变成 `1.00` → 再输入 `0` → 整串 `1.000` → 三位小数被挡 → 什么都没发生。
//
// **typecheck 与单测都看不见**(两处代码单看都对),只有真的在框里打字才撞得到。
// 这个写法此前被抄了 4 份 —— 所以下面钉的是「**只许有一份实现**」。

test('后台金额输入只有一个实现(裸 Input + 格式化受控值的写法不许回来)', () => {
  const files = repoFiles(/^src\/(app\/admin|components\/admin)\/.*\.tsx$/);
  assert.ok(files.length >= 20, `前置:只扫到 ${files.length} 个后台组件文件,扫描面可能塌了`);

  const offenders: string[] = [];
  for (const f of files) {
    if (f.endsWith('MoneyAmountInput.tsx')) continue; // 扫全仓的守卫要排除自己
    const src = read(f);
    // 命中形态:同一个文件里既有「把分格式化成金额当受控值」又有那条小数校验正则。
    const formattedValue = /value=\{[^}]*centsToAmount\(/.test(src);
    const strictDecimalGuard = /\\d\{0,2\}/.test(src);
    if (formattedValue && strictDecimalGuard) offenders.push(f);
  }
  assert.deepEqual(offenders, [],
    '这些文件又出现了「受控值是格式化后的金额 + 整串小数校验」的写法 —— '
    + '那让金额只填得进个位数(运营 2026-09-20 实撞)。用 `MoneyAmountInput`,'
    + `理由写在它的文件头:${JSON.stringify(offenders)}`);
});

test('共用组件在,而且**打字期间不重写输入框内容**', () => {
  const p = 'src/components/admin/MoneyAmountInput.tsx';
  assert.ok(existsSync(join(ROOT, p)), '共用金额输入组件不见了 —— 四处又会各抄一份');
  const src = read(p);
  assert.match(src, /const \[draft, setDraft\] = useState/,
    '没有本地草稿 —— 没有它就必然在每次按键后把输入框重写成格式化值,缺陷原样复发');
  assert.match(src, /onFocus=\{\(\) => setDraft\(shown\)\}/, '聚焦时没接管成草稿');
  assert.match(src, /onBlur=\{\(\) => setDraft\(null\)\}/, '失焦时没交回格式化值');
  assert.match(src, /\/\^\\d\*\(/,
    '校验用的是 `\\d+` 而不是 `\\d*` —— 打到一半的 `.` / `.5` 会被挡掉,'
    + '「先打小数点」那条路又不通了');
});

test('金额换算只走 toMinorUnits(十进制 BigInt),组件里不许出现 *100', () => {
  const src = read('src/components/admin/MoneyAmountInput.tsx');
  assert.match(src, /toMinorUnits\(raw, ACCOUNT_CURRENCY\)/, '没走统一换算');
  // ⚠️ **先滤掉注释再扫**:本组件的文件头里写着「这里一个 `* 100` 都没有」,
  // 不滤的话守卫会命中自己那句**解释**,而不是真的浮点运算 ——
  // 纪律 ②ʸ:扫描器分不出「主张」与「对主张的引用」。(第一版就栽在这。)
  const code = src.split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
  assert.ok(code.length > 400, `前置:滤完注释只剩 ${code.length} 字,滤法可能过头了`);
  assert.doesNotMatch(code, /\*\s*100|parseFloat|Number\(raw\)/,
    '金额换算走了浮点 —— 金额红线:发钱的地方不许有浮点');
});
