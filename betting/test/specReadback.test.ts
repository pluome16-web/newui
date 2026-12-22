import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RuleSpec } from '../src/lib/promoRules';
import { CONDITION_FIELDS } from '../src/lib/promoFields';
import {
  ACTION_PARAM_META, CONDITION_FIELD_META, WAGERING_BASIS_OPTIONS, WAGERING_SCOPE_OPTIONS,
  optionLabel,
} from '../src/lib/specFieldMeta';
import { readbackSpec, type ReadbackSpec } from '../src/lib/specReadback';

// 活动配置的**人话回读**。运营在确认页按下「保存」时,他核对的就是这些行 ——
// 所以这份测试要钉两件事:
//   ① **DSL 的每个字段都有落点**(少一个 = 运营确认了一个他没看见的资金参数)
//   ② 翻出来的话是对的(喂真实 spec 跑,不是 grep 源码)

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/** `RuleSpec` 必须能直接喂给回读器 —— 编译期断言。
 *  回读器刻意不 import `RuleSpec`(依赖链上有 node:crypto,客户端打不进),
 *  于是"两个形状会不会分家"没有类型保护;这一行就是那个保护。 */
const _acceptsRuleSpec: (s: RuleSpec) => ReadbackSpec = (s) => s;
void _acceptsRuleSpec;

// ── ① 结构守卫:DSL 字段 → 回读落点 ──────────────────────────────────────────

test('**DSL 的每个字段都要在回读里有落点**(漏一个 = 确认页上看不见的资金参数)', () => {
  const src = read('src/lib/promoRules.ts');
  // 只取 DSL schema 那一段(从金额公式到 RuleSpec 类型),避免把解析/版本那些辅助字段算进来
  const from = src.indexOf('export const FormulaSchema');
  const to = src.indexOf('export type RuleSpec');
  assert.ok(from > 0 && to > from, '前置断言:没定位到 DSL schema 段(promoRules 结构变了)');
  const region = src.slice(from, to);

  // **只认真正的 schema 构造器**:第一版写成 `(\w+): z\.` ,把 superRefine 里
  // `ctx.addIssue({ code: z.ZodIssueCode.custom, … })` 的 `code` 也算成了 DSL 字段,
  // 守卫红在一段完全正确的代码上 —— 而红在正确代码上的守卫最终会被人关掉。
  const keys = new Set<string>();
  const ZOD_CTORS = 'string|number|boolean|object|enum|array|literal|union|discriminatedUnion|record|unknown|null|any';
  for (const m of region.matchAll(new RegExp(`^\\s{2,}(\\w+): z\\.(?:${ZOD_CTORS})\\b`, 'gm'))) keys.add(m[1]);
  // 用了本文件内的 zod 别名(如 `cents` / `percent`)的字段也要算进来,
  // 否则「金额类字段」会整批漏掉 —— 而那恰恰是最该被运营看见的一类。
  for (const m of region.matchAll(/^\s{2,}(\w+): (?:cents|percent)\b/gm)) keys.add(m[1]);
  assert.ok(keys.size >= 15, `前置断言:应解析出 ≥15 个 DSL 字段,实际 ${keys.size}(解析写法失效了)`);

  const readback = read('src/lib/specReadback.ts');
  // 这几个是 zod 的内部构造字段,不是运营要核对的东西 —— 显式豁免,别偷偷跳过
  const exempt = new Set([
    'kind',        // 判别式,已由各块的「触发方式/金额怎么算/发什么」承载
    'type',        // 同上(动作判别式)
    'minCents', 'bonusCents', // tiered 档位的内部字段,整体渲染成一行「满 X 送 Y」
  ]);
  const missing = [...keys].filter((k) => !exempt.has(k) && !readback.includes(k));
  assert.deepEqual(missing, [], `这些 DSL 字段在回读里没有落点:${missing.join(', ')}`);
});

test('条件字段元数据与白名单**双向一致**(一边多一个都是漂移)', () => {
  const meta = Object.keys(CONDITION_FIELD_META).sort();
  const white = [...CONDITION_FIELDS].sort();
  assert.deepEqual(meta, white,
    '有字段只在一边:白名单里有而元数据没有 → 回读显示裸字段名;反过来 → 界面给了一个配不出来的选项');
});

test('打码基准/范围的可选值与 zod 枚举一致(界面给的选项必须存得进去)', () => {
  const src = read('src/lib/promoRules.ts');
  const basis = /wageringBasis: z\.enum\(\[([^\]]+)\]\)/.exec(src);
  const scope = /wageringScope: z\.enum\(\[([^\]]+)\]\)/.exec(src);
  assert.ok(basis && scope, '前置断言:没在 zod 里找到这两个枚举');
  const vals = (m: RegExpExecArray) => m[1].split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean).sort();
  assert.deepEqual(WAGERING_BASIS_OPTIONS.map((o) => o.value).sort(), vals(basis));
  assert.deepEqual(WAGERING_SCOPE_OPTIONS.map((o) => o.value).sort(), vals(scope));
});

test('积木台的表单选项与回读用的是**同一份**标签(不许各写一遍)', () => {
  // 2026-09-11 随积木台重写:原来钉的是四步向导那个文件,它已退役。
  // **钉的东西没变**:配置界面与回读必须共用同一份枚举标签 ——
  // 各写一份的形态是「配的时候叫 A、确认页叫 B」,而运营会以为那是两个不同的东西。
  const blocks = read('src/lib/promoBlocks.ts');
  assert.match(blocks, /import \{[\s\S]*?WAGERING_BASIS_OPTIONS[\s\S]*?\} from '\.\/specFieldMeta'/,
    '积木台没引用共享选项 —— 两处各写一份必然漂');
  assert.match(blocks, /options: WAGERING_BASIS_OPTIONS/, '积木台没用共享的打码基准选项');
  assert.match(blocks, /options: WAGERING_SCOPE_OPTIONS/, '积木台没用共享的打码范围选项');
});

// ── ② 行为:喂真实 spec 跑 ──────────────────────────────────────────────────

const DEPOSIT: ReadbackSpec = {
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: '2026-08-31T23:59:59.999Z' },
  conditions: [{ field: 'event.usdCents', op: 'gte', value: 2000 }],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent: 100, capCents: '50000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 1, period: 'lifetime' } },
  budgetRef: { kind: 'rule', mode: 'strict' },
};

const block = (spec: ReadbackSpec, key: string) => readbackSpec(spec, 0).find((b) => b.key === key);
const values = (spec: ReadbackSpec, key: string) => (block(spec, key)?.lines ?? []).map((l) => `${l.label}:${l.value}`);

test('充值活动:每一块都翻成人话', () => {
  assert.deepEqual(values(DEPOSIT, 'trigger'), ['触发方式:按事件触发', '触发时机:玩家充值到账时']);
  assert.deepEqual(values(DEPOSIT, 'conditions'), ['本次充值金额:2000']); // 比较词在 op 字段,不在 value
  // 批 1 起多一行「限领按谁算」。**它恒出**,不是「配了才出」——
  // 按账号与按身份对一条注册送体验金的差别是整条活动的成败,而口径不写在确认页上,
  // 运营就只能凭记忆核对(见 `specReadback.limitsBlock` 那段说明)。
  assert.deepEqual(values(DEPOSIT, 'limits'), ['每人限领:1 次', '限领周期:终身累计', '限领按谁算:按账号(一个账号算一个人)']);
  assert.deepEqual(values(DEPOSIT, 'window'), ['开始时间:2026-08-01', '结束时间:2026-08-31']);
  assert.deepEqual(values(DEPOSIT, 'reward'), ['发什么:发锁定奖金(需打码才能提)', '金额怎么算:按比例(封顶)', '比例:100', '单笔封顶:50000']);
});

// ── **实机验收查出的白屏**(2026-08-08):条件行写成「不低于 1000」还标着 money,
// 渲染层 fmtUsd → BigInt('不低于 1000') 抛异常 → **整个营销活动页白屏**。
// 1187 条单测全绿 —— 因为当时的断言只核了拼出来的字符串,没核「money 行的值能不能解析」。
// 这条改成**对每一块的每一行**都验(②⁷:一条断言盖一个落点,别的落点照样错)。
test('**每一个 money 行的值都必须能直接转成数**(转不了 = 页面白屏,不是少显示一行)', () => {
  const specs: ReadbackSpec[] = [DEPOSIT, {
    ...DEPOSIT,
    trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY', minBasisCents: '1000' },
    conditions: [
      { field: 'event.usdCents', op: 'gte', value: 2000 },
      { field: 'event.betUsdCents', op: 'lte', value: 500 },
    ],
    actions: [{ type: 'grantLockedBonus', amount: { kind: 'tiered', of: 'event.usdCents', tiers: [{ minCents: 100, bonusCents: 50 }] }, params: DEPOSIT.actions[0].params }],
  }];
  let checked = 0;
  for (const spec of specs) {
    for (const b of readbackSpec(spec, 0)) {
      for (const l of b.lines) {
        if (l.kind !== 'money') continue;
        checked++;
        assert.doesNotThrow(() => BigInt(l.value),
          `「${b.title} · ${l.label}」的值是「${l.value}」—— money 行混进了非数字字符,页面会白屏`);
      }
    }
  }
  assert.ok(checked >= 5, `前置断言:应检到 ≥5 个金额行,实际 ${checked}(用例没覆盖到金额行,这条等于空转)`);
});

test('比较词走 `op` 字段,不许拼进 value(拼进去就是上面那个白屏)', () => {
  const cond = readbackSpec(DEPOSIT, 0).find((b) => b.key === 'conditions')!.lines[0];
  assert.equal(cond.value, '2000', 'value 必须是纯粹的分');
  assert.equal(cond.op, '不低于', '比较词要单独带出来');
});

test('**金额行带的是分,不是拼好的 $**(展示层用共享的 fmtUsd,不许有第二套格式化)', () => {
  const cap = block(DEPOSIT, 'reward')!.lines.find((l) => l.label === '单笔封顶')!;
  assert.equal(cap.kind, 'money');
  assert.equal(cap.value, '50000', '带 $ 或已除以 100 的话,页面上的金额就有两套算法了');
  for (const b of readbackSpec(DEPOSIT, 0)) {
    for (const l of b.lines) assert.ok(!l.value.includes('$'), `「${l.label}」自己拼了 $:${l.value}`);
  }
});

test('打码块逐项都在,且 `不设上限` 如实说出来(空白会让人以为漏配了)', () => {
  assert.deepEqual(values(DEPOSIT, 'wagering'), [
    '打码倍数:3倍', '打码基准:按奖金 × 倍数', '打码贡献范围:全部游戏 100% 计入',
    '奖金有效期:7天', '最多能转成真金:不设上限',
  ]);
});

test('**免打码现金要有醒目提示** —— 它发出即可提,与锁定奖金不是一回事', () => {
  const cash: ReadbackSpec = {
    ...DEPOSIT,
    trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY', minBasisCents: '1000' },
    conditions: [],
    actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '10000' }, params: {} }],
  };
  assert.match(block(cash, 'reward')!.warn ?? '', /发出即可提现/);
  assert.equal(block(cash, 'wagering'), undefined, '现金档没有打码块');
  assert.deepEqual(values(cash, 'trigger'), ['触发方式:按周期批量结算', '人群来源:按周期净亏损', '结算周期:每周结算', '参与门槛:1000']);
});

test('**危险的"没设置"都要出警示**:无条件 / 不限次 / 无结束时间 / 预算另配', () => {
  const loose: ReadbackSpec = {
    trigger: { kind: 'invocation' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [{ type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '1000' }, params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' } }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'soft' },
  };
  assert.match(block(loose, 'conditions')!.warn ?? '', /没有任何条件/);
  assert.match(block(loose, 'limits')!.warn ?? '', /不限|反复/);
  assert.match(block(loose, 'window')!.warn ?? '', /没有结束时间/);
  assert.match(block(loose, 'budget')!.warn ?? '', /没配额度的活动一分都不会发/);
  assert.match(block(loose, 'trigger')!.warn ?? '', /不会自动发/, '手动发放不会自己跑,必须说');
});

test('挑战类:玩法说明取自机制注册表(不在这里再抄一遍)', () => {
  const chal: ReadbackSpec = {
    ...DEPOSIT,
    trigger: { kind: 'event', event: 'bet.settled' },
    conditions: [
      { field: 'event.game', op: 'in', value: ['dice', 'limbo'] },
      { field: 'event.betUsdCents', op: 'gte', value: 100 },
      { field: 'event.multiplier', op: 'gte', value: 5 },
    ],
    progress: { kind: 'winStreak', target: 3 },
  };
  assert.deepEqual(values(chal, 'progress'), ['玩法:连续猜中', '达标目标:3次']);
  assert.match(block(chal, 'progress')!.lines[0].note ?? '', /连续赢够指定次数/);
  // 多游戏 / 赔率倍数都要说给运营听(这两种正是模板放不下、AI 会产出的组合)
  assert.deepEqual(values(chal, 'conditions'), ['游戏:dice、limbo', '本注投注额:100', '本注赔付倍数:5倍']); // 比较词在 op
});

test('累计类:窗口与口径都要翻(按天/按周 × 按次数/按金额)', () => {
  const sum: ReadbackSpec = {
    ...DEPOSIT, trigger: { kind: 'event', event: 'bet.settled' }, conditions: [],
    progress: { kind: 'periodSum', target: 50000, period: 'week', basis: 'amount' },
  };
  assert.deepEqual(values(sum, 'progress'), ['玩法:周期累计', '达标目标:50000', '累计窗口:按周', '累计口径:按投注金额']);
});

test('分档 / 递减两种公式都翻得出来(漏一档 = 运营看到空白的「发多少」)', () => {
  const tiered: ReadbackSpec = {
    ...DEPOSIT,
    actions: [{ type: 'grantLockedBonus', amount: { kind: 'tiered', of: 'event.usdCents', tiers: [{ minCents: 10000, bonusCents: 2000 }, { minCents: 50000, bonusCents: 15000 }] }, params: DEPOSIT.actions[0].params }],
  };
  assert.match(values(tiered, 'reward').join('|'), /满 100\.00 送 20\.00;满 500\.00 送 150\.00/);
  const ladder: ReadbackSpec = {
    ...DEPOSIT,
    actions: [{ type: 'grantLockedBonus', amount: { kind: 'ladder', byIndex: 'event.depositIndex', percents: [100, 50, 25] }, params: DEPOSIT.actions[0].params }],
  };
  assert.match(values(ladder, 'reward').join('|'), /第 1 笔 100%、第 2 笔 50%、第 3 笔 25%/);
});

test('**加了新公式档而没接住时,要显式说出来**(不许留空白)', () => {
  const weird = { ...DEPOSIT, actions: [{ type: 'grantLockedBonus', amount: { kind: 'brandNew' }, params: DEPOSIT.actions[0].params }] } as ReadbackSpec;
  assert.match(values(weird, 'reward').join('|'), /暂时无法翻译的金额算法/);
});

test('取不到标签时回退成原始值,而不是空字符串(裸字段名也比空白强)', () => {
  assert.equal(optionLabel(WAGERING_BASIS_OPTIONS, 'BONUS'), '按奖金 × 倍数');
  assert.equal(optionLabel(WAGERING_BASIS_OPTIONS, 'UNKNOWN_X'), 'UNKNOWN_X');
});

test('动作参数元数据覆盖 zod 里**每一种**动作的全部参数', () => {
  const src = read('src/lib/promoRules.ts');
  // 批 4b 起有两组带参数的动作(`creditCash` 的 params 恒为空对象)。
  // **逐组解析再合并** —— 只对着 grantLockedBonus 比的话,加成那三个参数
  // 漏掉元数据也照样绿,而漏掉的形态是回读里显示裸参数名。
  const segOf = (from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to));
  const parse = (seg: string) => [...seg.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]);
  // 这里**不能只认 `z.`**:`maxConvertCents: cents.nullable()` 走的是文件内的别名,
  // 只匹配 z. 会少数一个 —— 前置断言当场喊出来的正是这个(解析出 4 个,实际 5 个)。
  const locked = parse(segOf('const GrantLockedBonusParams', '// creditCash = '));
  const boost = parse(segOf('const GrantRateBoostParams', 'const ActionSchema'));
  assert.ok(locked.length >= 5, `前置断言:锁定奖金应解析出 ≥5 个参数,实际 ${locked.length}`);
  assert.ok(boost.length >= 3, `前置断言:加成应解析出 ≥3 个参数,实际 ${boost.length}`);
  assert.deepEqual(Object.keys(ACTION_PARAM_META).sort(), [...locked, ...boost].sort());
});

// ── 「按什么算」必须由触发方式决定(2026-08-14 修 · AI 建活动未做项①)──────────
//
// 原写法只看 `amount.of`,于是**定时返现的活动右栏写着「按本次充值额计算」** ——
// 配置合法、发钱也对,只有运营读到的这句是错的。它能错这么久,正是因为
// 原来这个文件里**没有一条用例覆盖定时返现的金额行**(修完 17 条全绿就是证据)。
//
// 判据是「执行器实际喂进公式的基数是什么」,不是 DSL 里写了什么:
//   事件触发 → 真的看 amount.of · 定时返现 → 人群提供者的量 · 手动发放 → 0

const hint = (spec: ReadbackSpec, label: string) =>
  (block(spec, 'reward')?.lines ?? []).find((l) => l.label === label)?.note ?? '(没有这一行)';

const SWEEP_CASHBACK: ReadbackSpec = {
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{
    type: 'creditCash',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '30000' },
    params: {},
  }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
};

test('**定时返现不许说「按本次充值额」** —— 执行器喂的是人群提供者算出来的量', () => {
  const h = hint(SWEEP_CASHBACK, '比例');
  assert.ok(!h.includes('充值'), `定时返现的比例行写着「${h}」—— 运营会以为这是充值活动`);
  assert.match(h, /净亏损/, '要说清按什么算;这句取自人群提供者的显示名,加了新提供者会自动跟着对');
});

test('**事件触发仍按 amount.of 区分充值额 / 投注额**(这一半原来就是对的,不许改坏)', () => {
  assert.match(hint(DEPOSIT, '比例'), /本次充值额/);
  const bet: ReadbackSpec = {
    ...DEPOSIT,
    trigger: { kind: 'event', event: 'bet.settled' },
    conditions: [],
    actions: [{
      ...DEPOSIT.actions[0],
      amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 3, capCents: '5000' },
    }],
  };
  assert.match(hint(bet, '比例'), /本注投注额/);
});

test('**手动发放配比例会算出 0 —— 回读必须说死**,不能只换个措辞', () => {
  // 这不是措辞问题:`promoInvocationExecutor` 传 basisCents=0n,发出来就是 0 元。
  const manual: ReadbackSpec = { ...SWEEP_CASHBACK, trigger: { kind: 'invocation' } };
  const h = hint(manual, '比例');
  assert.match(h, /0/, `手动发放的比例行写着「${h}」—— 运营看不出这条活动一分钱发不出去`);
  assert.ok(!h.includes('充值'), '更不能说成按充值额');
});

test('**数同类:分档与逐笔比例这两句也要跟着触发方式走**', () => {
  // 原来这两句同样写死了「充值」:
  //   tiered → 「按本次充值额取命中的最高一档」· ladder → 「超出档位数的充值不再发放」
  const tiered: ReadbackSpec = {
    ...SWEEP_CASHBACK,
    actions: [{ ...SWEEP_CASHBACK.actions[0], amount: { kind: 'tiered', of: 'event.usdCents', tiers: [{ minCents: 1000, bonusCents: 100 }] } }],
  };
  assert.ok(!hint(tiered, '金额档位').includes('充值'),
    '分档那句还写着「充值」—— 与比例那句同病,修一处不数同类等于没修');
  const ladder: ReadbackSpec = {
    ...SWEEP_CASHBACK,
    actions: [{ ...SWEEP_CASHBACK.actions[0], amount: { kind: 'ladder', percents: [50, 30] } }],
  };
  assert.ok(!hint(ladder, '逐笔比例').includes('充值'), '逐笔比例那句还写着「充值」');
});

test('**定时返现那句必须取自人群提供者注册表,不许写死**(行为断言钉不住,只能钉接线)', () => {
  // 上面那条行为断言有个盲区:把 `optionLabel(POPULATION_OPTIONS, …)` 换成写死的
  // 「按周期净亏损计算」,**测试照样全绿** —— 因为当前只有一个提供者,字面量恰好同名。
  // 这正是纪律「纯函数守卫不覆盖接线」的形态:等加了第二个提供者(如「按周期投注额」),
  // 写死的那句会对新提供者说错话,而那时没有任何东西会红。
  //
  // 所以这里钉**接线**:那句话必须由注册表算出来。
  const src = read('src/lib/specReadback.ts');
  const from = src.indexOf('function basisNote');
  assert.ok(from > 0, '前置断言:没找到 basisNote —— 这条守卫的锚点丢了,不是「没问题」');
  const body = src.slice(from, src.indexOf('\n}', from));
  assert.match(body, /optionLabel\(POPULATION_OPTIONS/,
    '定时返现那句写死了 —— 加第二个人群提供者时它会对新提供者说错话,且没有任何东西会红');
});
