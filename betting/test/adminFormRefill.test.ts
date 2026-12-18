import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';

/**
 * 后台配置页「表单回填的时机」(2026-09-09)。
 *
 * ── 缺陷长什么样 ──────────────────────────────────────────────────────────
 * 这些页是同一个形状:`<Card loading>` 在加载期渲染骨架屏,数据回来后才渲染
 * `<Form form={form}>`,而回填走 `form.setFieldsValue(...)`。把回填写在**取数那一步里**,
 * 那一刻 `<Form>` 还没挂 —— rc-field-form 会在控制台留一条
 * 「Instance created by `useForm` is not connected to any Form element」。
 *
 * ── 为什么它值得一条守卫 ──────────────────────────────────────────────────
 * 它**时有时无**:那条检查排在 `setTimeout(0)` 上,React 的重渲染排在调度器队列上,
 * 谁先到不确定(本机 `/admin/config` 实测改前 5/5 出现)。时有时无的报错最难处理 ——
 * 上一单就因为拿不到稳定证据、又找错了文件(grep `useForm(` 漏了带类型参数的
 * `Form.useForm<FormValues>()`),把一个没修到点子上的改动连同守卫一起退回了。
 *
 * 值本身不会丢(store 先存着,Form 挂上时接管),所以它只是一条报错 ——
 * 而一条常驻报错会把这一页上别人的真报错埋掉(「零 console 报错」那条验收判据)。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const HOOK = 'src/components/admin/isomorphicLayoutEffect.ts';

/** 改过的两页,**逐个钉**(合并成一条的话,改坏其中一个照样绿)。 */
const PAGES: Array<{ file: string; loader: [string, string]; label: string }> = [
  {
    file: 'src/app/admin/settings/SettingsForm.tsx',
    // 取数函数从 `async function load()` 到它下面那个「挂载时调一次」的 useEffect。
    loader: ['async function load()', 'useEffect(() => {'],
    label: '系统配置 · 站点基础',
  },
  {
    file: 'src/app/admin/config/MailForm.tsx',
    loader: ['const load = useCallback', 'useEffect(() => { load(); }'],
    label: '系统配置 · 邮件服务',
  },
  {
    file: 'src/app/admin/support/SupportForm.tsx',
    loader: ['const load = useCallback', 'useEffect(() => { load(); }'],
    label: 'AI 客服',
  },
];

test('① 取数那一步里不许回填 —— 那时 <Form> 还没挂', () => {
  for (const { file, loader, label } of PAGES) {
    const src = read(file);
    const body = regionFrom(src, loader[0], loader[1], `${label} 的取数函数`);
    assert.ok(!body.includes('setFieldsValue'),
      `${label}:回填又写回取数函数里了 —— Card 骨架屏期间 Form 没挂,控制台会留一条「useForm 未连接」`);
  }
});

test('② 回填在 layout effect 里,并且等 loading 翻成 false —— 逐页钉', () => {
  for (const { file, label } of PAGES) {
    const src = read(file);
    assert.match(src, /useIsomorphicLayoutEffect\(\(\) => \{/,
      `${label}:回填不在 layout effect 里`);
    // `loading` 闸有两个作用:等 Form 真的渲染出来;以及万一将来两个 setState 不再同批,
    // 它会等到 loading 真的翻成 false 再写,而不是赌它们仍然被 React 合成一次提交。
    assert.match(src, /if \(![a-zA-Z]+ \|\| loading\) return;/,
      `${label}:回填没等 loading 翻成 false`);
    assert.match(src, /\}, \[[a-zA-Z]+, loading, form\]\);/,
      `${label}:effect 依赖里少了 loading —— 它翻面时不会补回填`);
  }
});

test('③ 那个别名必须是「浏览器用 layout、服务端退回 useEffect」', () => {
  const src = read(HOOK);
  // 三个方向都要钉住,少一个都会静默退化:
  //  · 改成裸 useEffect  → 回填挪到绘制之后,闪一帧空输入框(LimitsForm 早写过这条);
  //  · 改成裸 useLayoutEffect → 服务端渲染时 React 报「在服务端什么也不做」;
  //  · 判据换成别的(比如 NODE_ENV)→ 两边都可能拿错分支。
  assert.match(src, /typeof window === 'undefined' \? useEffect : useLayoutEffect/,
    '别名不再是按「有没有 window」分支 —— 服务端会拿到 layout effect,或浏览器会拿到普通 effect');
  assert.match(src, /import \{ useEffect, useLayoutEffect \} from 'react'/, '两个 effect 没有都引进来');
});

test('④ `LimitsForm` 那条相反的设计不许被顺手抹平', () => {
  // 它**故意不做**挂载后回填:首屏由服务端直出 + `initialValues` 进 HTML,
  // 因为那一页空输入框的含义是「留空 = 用平台默认」,闪一下说的是反话。
  // 本单的改法与它并不冲突(那两页加载期是骨架屏、不是空表单),但两种写法并存时
  // 很容易有人来「统一」—— 统一掉的那一半没有任何东西会响。
  const src = read('src/app/admin/limits/LimitsForm.tsx');
  assert.match(src, /initialValues=\{/, 'LimitsForm 不再用 initialValues 直出首屏值');
  assert.match(src, /seeded\.current/, 'LimitsForm 的「首屏已直出、别再取一次」那道闸没了');
});

// ───────────────────────────────────────────────────────────────────────────
// 弹窗类的那一半(2026-09-09,T99-2)
//
// 上面三页是**页面级**形状(骨架屏 → Form)。弹窗是**另一种子形状**:回填挂在
// 「打开弹窗」那个动作上,而弹窗里的 `<Form>` 那一刻还没挂(四个 Modal 全是
// `destroyOnHidden`,关一次销毁一次)—— 同一场与 `setTimeout` 的竞速。
//
// T99 实测(CDP 逐弹窗点开看控制台):**五条路径里四条真的会报**,
// 而**表单值五条全对** —— 所以修的是噪音不是数据。修它的理由是「零 console 报错」
// 那条验收判据:一条常驻报错会把这一页上别人的真报错埋掉。
// ───────────────────────────────────────────────────────────────────────────

/** 四条改过的弹窗路径,**逐条钉**(合并成一条的话,漏掉其中一个照样绿 —— 纪律 ②⁷)。 */
const MODALS: Array<{ file: string; state: string; form: string; label: string }> = [
  { file: 'src/app/admin/banners/BannersClient.tsx', state: 'editing', form: 'form', label: 'Banner 配置 · 编辑' },
  { file: 'src/app/admin/users/UsersManager.tsx', state: 'adjustUser', form: 'adjustForm', label: '用户列表 · 调整余额' },
  { file: 'src/app/admin/withdrawals/WithdrawalsManager.tsx', state: 'rejectRow', form: 'rejectForm', label: '提现审核 · 拒绝' },
  { file: 'src/app/admin/withdrawals/WithdrawalsManager.tsx', state: 'sendRow', form: 'sendForm', label: '提现审核 · 回填打款哈希' },
];

test('⑤ 「打开弹窗」那个动作里不许回填 —— 那时弹窗里的 <Form> 还没挂', () => {
  for (const { file, state, label } of MODALS) {
    for (const line of read(file).split('\n')) {
      // 同一行里既设了「哪一行被点开」又回填 = 又写回 onClick 里了。
      if (!new RegExp(`set${state[0].toUpperCase()}${state.slice(1)}\\(`).test(line)) continue;
      assert.ok(!/setFieldsValue|resetFields/.test(line),
        `${label}:回填又写回打开弹窗那个动作里了 —— Form 还没挂,控制台会留一条「useForm 未连接」\n    ${line.trim()}`);
    }
  }
});

test('⑥ 每个弹窗各有一条 layout effect,按自己那个状态触发 —— 逐条钉', () => {
  for (const { file, state, form, label } of MODALS) {
    const src = read(file);
    // **先按依赖数组把那一条 effect 切出来,再对它的体断言** —— 分成三条各扫全文件的话,
    // 「effect 存在」「体里回填了这个 form」可以各自为真而接的是**不同的两条** effect
    // (纪律 ②⁗:纯函数/片段写对、接错地方,故障形态一模一样)。
    const block = new RegExp(
      `useIsomorphicLayoutEffect\\(\\(\\) => \\{([\\s\\S]*?)\\}, \\[${state}, ${form}\\]\\);`,
    ).exec(src);
    assert.ok(block,
      `${label}:没有一条依赖正好是 [${state}, ${form}] 的 layout effect —— 依赖漏了状态,重开弹窗不会重新回填`);
    assert.match(block[1], new RegExp(`if \\(!${state}\\) return;`),
      `${label}:那条 effect 没有先判 ${state} —— 弹窗没开时也会去动表单`);
    // 允许 `setFieldsValue` 或 `resetFields`:Banner 的「新建」那一支本来就该 reset
    // (`editing === 'new'` 是合法值,不是空态),强行统一成一种反而是改坏它。
    assert.match(block[1], new RegExp(`${form}\\.(setFieldsValue|resetFields)\\(`),
      `${label}:那条 effect 里没有回填 ${form} —— effect 接到别的表单上了`);
  }
});

test('⑦ `VenuesClient` 的回填:位置本来就对,时机 T100 补齐 —— 两样都不许被顺手改坏', () => {
  // 四处里**唯一一开始就写对的**:回填不在点击处,而在弹窗组件 `VenueModal` 自己的 effect 里
  // —— 那时 `<Form>` 已经挂好了,所以它既不报错、值也对(T99 实测 name/sortOrder 都正确)。
  // 它与上面那四条并不冲突,但两种写法并存时很容易有人来「统一」。
  //
  // ⚠️ **勘误(2026-09-09 T100)**:上面那句「本来就对」只在**位置**这一维成立。
  // 原文(与 admin-design.md 的表)据此把它整个记成「不报错、值也对 → 本来就对,别去改」,
  // 而**时机**那一维是错的:它用的是普通 `useEffect`,在**绘制之后**才跑 ——
  // 点「编辑」会闪一帧空的「展示名」(四处弹窗里除 Banner 外唯一回填真实数据的就是它)。
  // 「不报 console 错」当时被当成了「这一处没问题」,而闪帧根本不走 console。
  // 已改成 `useIsomorphicLayoutEffect`,本条守卫同批**收紧**:
  // 位置那一维原样保留(下面第 ② 条一个字没动),另加时机那一维的正反两条(① 与 ③)。
  const src = read('src/app/admin/venues/VenuesClient.tsx');
  const body = regionFrom(src, 'function VenueModal(', 'async function submit()', 'VenueModal 的组件体');
  // ① 位置 + 时机:回填长在组件体自己的 effect 里,**且那条 effect 是 layout effect**。
  assert.match(body, /useIsomorphicLayoutEffect\(\(\) => \{\s*form\.setFieldsValue\(row/,
    'VenuesClient:回填不再长在 VenueModal 自己的 layout effect 里了 —— 挪到点击处会复现「useForm 未连接」,退回普通 useEffect 会闪一帧空的「展示名」');
  // ② 位置(原样保留):不许挪到「点开编辑」那个动作上。
  assert.ok(!/setEditing\(r\)[^\n]*setFieldsValue/.test(src),
    'VenuesClient:回填被挪到「点开编辑」那个动作上了');
  // ③ 时机的**反向**:组件体里不许再出现「普通 useEffect 直接回填」这个形状。
  //    没有这一条的话,「①② 都绿而同时还留着一条普通 useEffect 回填」是过得去的 ——
  //    而那正是有人「改了一半 / 退回一半」的形态。这条禁的正是本守卫改前所要求的那个写法。
  assert.ok(!/useEffect\(\(\) => \{\s*form\.setFieldsValue/.test(body),
    'VenuesClient:VenueModal 体内又出现了用普通 useEffect 回填 —— 普通 effect 在绘制之后才跑,点「编辑」会闪一帧空输入框');
});
