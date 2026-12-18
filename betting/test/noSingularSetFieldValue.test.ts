import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

/**
 * `src/` 里不许出现**单数**的 antd / rc-field-form `setFieldValue`(2026-09-13,方案戊 · 台账 D-213)。
 * 派单:`docs/campaigns/2026-09-13-循环引用告警/task-01-表单循环引用误报.md` §8。
 *
 * ── 为什么禁单数、不禁复数 ────────────────────────────────────────────────
 * 单数 `setFieldValue(name, v)` 在 rc-field-form 2.7.1 里是
 * `setFields([{ name, value: v, errors: [], warnings: [] }])` —— 传进两个**新**空数组。
 * 而字段从没校验过时,旧 meta 的 `errors` 与 `warnings` 共用同一个 `EMPTY_ERRORS`。
 * `Field.triggerMetaEvent` 用 rc-util 的 `isEqual` 比新旧 meta:比 errors 时把 `EMPTY_ERRORS`
 * 记进 refSet(那个集合只加不删),比 warnings 时又遇到它 → 判成「循环引用」:
 * 控制台打 `There may be circular references`,并且 `isEqual` 返回 false → **多触发一次 meta 事件**。
 * 复数 `setFieldsValue` 走另一支(`Field.js:140`),把新 meta 两项都设回 `EMPTY_ERRORS`,结构上走不到。
 * 2026-09-13 实机:10 个用复数回填的后台页 0 条;唯一会打的是六合彩建期弹窗那一处单数。
 *
 * 这条告警只在开发构建里打,而「零 console 报错」是后台的收尾判据 —— 一条常驻误报会把
 * 同页别人的真报错埋掉(`.claude/rules/admin-design.md`「console 噪音」)。
 *
 * ── 什么时候可以删掉这份守卫 ──────────────────────────────────────────────
 * 上游已修(react-component/field-form PR #650,新增 `EMPTY_WARNINGS`),但只进了 antd 6 用的
 * `@rc-component/form`;antd 5 线的 `rc-field-form` 2.7.1 没有。**升到 antd 6 后按退休条款 ① 删掉。**
 *
 * ⚠️ 不钉「每处都改成复数」:单数零处才是要守的事实。改成复数会把字段标成 touched
 * (antd 据此给表单项挂 `has-success` 类)—— 那是逐处的行为判断,不是机械替换。
 */

const ROOT = join(__dirname, '..');
const TARGET = 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx';

/** 单数写法的判定。用词边界:`setFieldsValue` 不含 `setFieldValue` 这个子串,不会误中;解构取出来再裸调也算。 */
const SINGULAR = /\bsetFieldValue\b/;

/** 只看代码:整行注释滤掉,行尾 `//` 注释截掉(前面要有空白,免得截到 `https://`)。 */
export function singularHits(src: string): number[] {
  const lines: number[] = [];
  src.split('\n').forEach((raw, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(raw)) return;
    const code = raw.replace(/\s\/\/.*$/, '');
    if (SINGULAR.test(code)) lines.push(i + 1);
  });
  return lines;
}

test('① 扫描面没塌:src 下的 .ts/.tsx 有下限,且六合彩期次页在集合里', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length >= 800, `扫描面只有 ${files.length} 个文件 —— 取数方式坏了,下面的「零命中」会空转`);
  assert.ok(files.includes(TARGET), `${TARGET} 不在扫描面里 —— 唯一出过事的那一页没被扫`);
});

test('② src 里零处单数 setFieldValue', () => {
  const offenders: string[] = [];
  for (const f of repoFiles(/^src\/.*\.tsx?$/)) {
    for (const line of singularHits(readFileSync(join(ROOT, f), 'utf8'))) offenders.push(`${f}:${line}`);
  }
  assert.deepEqual(
    offenders, [],
    `出现了单数 setFieldValue:\n  ${offenders.join('\n  ')}\n` +
    '用 setFieldsValue({ … }) —— 单数会让 rc-field-form 误报「There may be circular references」并多触发一次 meta 事件,' +
    '理由见 docs/campaigns/2026-09-13-循环引用告警/task-01-表单循环引用误报.md §8',
  );
});

test('③ 判定口径:代码里的单数必中,复数与注释里的单数不中', () => {
  // 必中
  assert.deepEqual(singularHits("form.setFieldValue('drawDate', v);"), [1]);
  assert.deepEqual(singularHits("x();\n  form?.setFieldValue('a', 1);"), [2]);
  assert.deepEqual(singularHits('const { setFieldValue } = form;'), [1], '解构出来再裸调同样会走 setFields');
  // 不中
  assert.deepEqual(singularHits('form.setFieldsValue({ drawDate: v });'), [], '复数被误中 —— 词边界写坏了');
  assert.deepEqual(singularHits("// 这里不用 form.setFieldValue('drawDate', v)"), [], '整行 // 注释被当成代码');
  assert.deepEqual(singularHits(' * 单数 `setFieldValue` 会误报'), [], '块注释行被当成代码');
  assert.deepEqual(singularHits('/* setFieldValue */'), [], '单行块注释被当成代码');
  assert.deepEqual(singularHits("form.setFieldsValue({ a }); // 别换回 setFieldValue"), [], '行尾注释被当成代码');
  assert.deepEqual(singularHits("const u = 'https://x.test/setFieldsValue';"), [], '截行尾注释时截到了 https://');
});

test('④ 接线:建期弹窗用复数带出开奖日期', () => {
  const src = readFileSync(join(ROOT, TARGET), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  // 只钉「开奖日期仍然被带出」这件事还在 —— 零处单数(②)不等于这一处的功能还在(删掉整行也零处)。
  assert.match(code, /form\.setFieldsValue\(\{\s*drawDate:\s*lotteryDayOf\(/, '建期弹窗不再按截止时间带出开奖日期了');
});
