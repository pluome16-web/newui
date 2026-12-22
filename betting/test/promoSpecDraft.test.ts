import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
import {
  TRIGGER_EVENTS_2A, EVENT_FIELDS_BY_TRIGGER, CONDITION_FIELDS,
  RULE_ACTIONS_2A, parseRuleSpec,
} from '../src/lib/promoRules';
import { PROGRESS_KINDS } from '../src/lib/promoProgress';
import { CHALLENGE_ALL_GAMES } from '../src/lib/promoBlocks';
import {
  buildSpecKnowledgeCard, validateSpecDraft, classifyIssues, canRepair,
  buildRepairMessage, classifyExhausted, wageringDemand, wageringDemandIssue,
  CARD_EXAMPLES, CARD_DEFAULTS, MAX_REPAIR_ROUNDS, NAME_MAX, cardWindowExample, cardExampleSpec,
} from '../src/lib/promoSpecDraft';
import { knownPath, ACTION_PARAM_META } from '../src/lib/specFieldMeta';
import { windowFromDays } from '../src/lib/promoWindowDays';

// AI 直接生成活动配置的纯层。这份测试钉三件事:
//   ① 知识卡与 DSL 注册表**双向一致** —— 漂了的形态是「AI 说做不到,可系统明明能做」
//      或「AI 按一个不存在的字段配,每次都被拒」;
//   ② 范例是**真的能用的配置**(逐条过 zod),而不是照着记忆写的样子;
//   ③ 红线类报错**不许自修** —— 判定喂真实的违规配置跑真的 zod,不 grep 源码。

const CTX = { today: '2026-08-08', tzOffsetMin: 480 };
const card = buildSpecKnowledgeCard(CTX);

/**
 * 取知识卡的某一节(从该标题到下一个标题为止)。
 *
 * **为什么不能对整张卡做 `includes`**:证伪当场撞到 —— 把 `event.multiplier` 从条件字段
 * 清单里删掉,守卫**照样绿**,因为这个字段名在下方的完整范例 JSON 里也出现过。
 * 断言要证明的是「清单里枚举了它」,`includes` 只能证明「卡里某处提过它」,
 * 而运营真正会丢掉的正是清单那一处(模型只照清单知道自己能用什么)。
 */
function section(heading: string): string {
  const lines = card.split('\n');
  const from = lines.findIndex((l) => l.startsWith(heading));
  assert.notEqual(from, -1, `前置:知识卡里找不到「${heading}」这一节 —— 标题改了,守卫已失去目标`);
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => l.startsWith('## '));
  return (to === -1 ? rest : rest.slice(0, to)).join('\n');
}

// ── ① 知识卡:正向(注册表里有的,卡里必须有)──────────────────────────────

test('知识卡带今天的日期 —— 没有它模型只能猜年份,活动会被配到去年', () => {
  assert.ok(card.includes('2026-08-08'));
});

test('知识卡:条件字段清单枚举了白名单里的每一条', () => {
  assert.ok(CONDITION_FIELDS.length >= 10, `前置:白名单只有 ${CONDITION_FIELDS.length} 条,夹具不足`);
  const s = section('## 条件(');
  for (const f of CONDITION_FIELDS) {
    assert.ok(s.includes(`- ${f}(`), `条件字段 ${f} 没进清单 —— 模型不会知道能用它`);
  }
});

test('知识卡:每个触发事件都列出了它自己的事件字段', () => {
  const s = section('## 触发方式');
  for (const ev of TRIGGER_EVENTS_2A) {
    const line = s.split('\n').find((l) => l.includes(`- ${ev} 提供的事件字段`));
    assert.ok(line, `触发事件 ${ev} 没有「它提供哪些字段」那一行`);
    for (const f of EVENT_FIELDS_BY_TRIGGER[ev]) {
      assert.ok(line.includes(f), `${ev} 的事件字段 ${f} 没列出来 —— 模型写别的字段会被拒`);
    }
  }
});

test('知识卡:发放动作那一节把两种动作都列了', () => {
  const s = section('## 发放动作');
  for (const a of RULE_ACTIONS_2A) assert.ok(s.includes(a), `动作 ${a} 没进发放动作那一节`);
});

test('知识卡:进度机制那一节把每种玩法都列了', () => {
  const s = section('## 需要跨多注累计');
  for (const k of PROGRESS_KINDS) assert.ok(s.includes(`- ${k}(`), `进度机制 ${k} 没进清单`);
});

test('知识卡:游戏清单枚举了每一个游戏码(与向导同一份常量)', () => {
  assert.ok(CHALLENGE_ALL_GAMES.length >= 4, '前置:游戏清单为空,夹具不足');
  const s = section('## `event.game` 能取的值');
  for (const g of CHALLENGE_ALL_GAMES) {
    assert.ok(s.includes(`- ${g.value} = `), `游戏码 ${g.value} 没进清单`);
  }
});

// ── ① 反向(卡里有的,注册表里必须有)────────────────────────────────────
// 只做正向的话,手写进卡里的一个不存在的字段永远不会被发现 ——
// 而它的形态是模型照着配、每次都被 zod 拒,运营看到的是「AI 老是配不出来」。

test('知识卡:出现的每个 event.* 字段都是白名单里真有的', () => {
  const found = [...new Set(card.match(/event\.[a-zA-Z]+/g) ?? [])];
  assert.ok(found.length >= 4, `前置:只扫到 ${found.length} 个事件字段,正则没匹配上`);
  for (const f of found) {
    assert.ok(
      (CONDITION_FIELDS as readonly string[]).includes(f),
      `知识卡里写了 ${f},但它不在条件字段白名单里 —— 模型照它配会被 zod 拒`,
    );
  }
});

test('知识卡:三方游戏一个都没混进游戏清单', () => {
  const codes = new Set(CHALLENGE_ALL_GAMES.map((g) => g.value));
  const listed = [...section('## `event.game` 能取的值').matchAll(/^ {2}- ([a-z0-9:_-]+) = /gm)].map((m) => m[1]);
  assert.ok(listed.length >= 4, `前置:游戏清单段没扫到(只有 ${listed.length} 行)`);
  for (const c of listed) {
    assert.ok(codes.has(c), `知识卡列了游戏 ${c},但它不在 CHALLENGE_ALL_GAMES 里`);
  }
});

// ── ② 范例:必须是真能用的配置 ──────────────────────────────────────────
// 逐个断言(不合并成一条循环里的 every):一条断言盖三个范例时,
// 坏掉其中一个照样可能被别的掩盖,而运营拿到的正是被照抄的那一个。

const exampleEntries = Object.entries(CARD_EXAMPLES);

test('知识卡范例:数量与预期一致(少一个 = 有一类玩法没有样板)', () => {
  assert.equal(exampleEntries.length, 3, '范例应覆盖充值 / 投注 / 返现各一');
});

for (const [desc, spec] of exampleEntries) {
  test(`知识卡范例过 zod:${desc}`, () => {
    const r = parseRuleSpec(spec);
    assert.equal(r.ok, true, r.ok ? '' : `范例本身非法:${r.issues.join(' | ')}`);
  });
}

test('知识卡范例全都出现在卡里(写了范例却没渲染 = 白写)', () => {
  for (const [desc] of exampleEntries) assert.ok(card.includes(desc), `范例「${desc}」没进卡`);
});

// ── ② 金额单位:v2 的教训,原样继承 ────────────────────────────────────

test('知识卡明说金额是「分」并给了换算,不是只写一句「单位是分」', () => {
  assert.ok(card.includes('"500"'), '要给出 $5 → "500" 的具体换算,只说「单位是分」不够');
  assert.ok(card.includes('"20000"'));
  assert.ok(/不设上限[\s\S]{0,40}null/.test(card), '要说明「不设上限写 null 而不是 0」—— 0 表示一分不发');
});

// ── ② 默认值:2026-08-08 实机撞出来的那条 ────────────────────────────────
// 提示词说「拿不准的放进 questions」,而 DSL 要求这些字段必须有值 —— 两条互相矛盾。
// 模型完全照前一条做了,于是**最常见的那类活动(首充送 100%)三轮全废**。
// 判据:凡是「必填且运营多半不会提」的字段,知识卡都得给出默认值,否则模型只能问,
// 而问了就意味着这份配置永远过不了校验。

/**
 * **刻意不给默认值的动作参数**,每条带理由。
 *
 * 上面那条判据(「必填就得有默认值」)的前提是「运营多半不会提」。加成那两个参数不是 ——
 * 它们**直接决定多给多少钱**,而本仓库的家法是「不猜金额:这个系统没有资格建议发多少钱」
 * (与积木台「新拖进来的奖励积木金额一律留空」同一条)。运营没说清就该追问,
 * 追问在这里是**正确**行为,不是配不出来。
 *
 * `boostDays` 不在表里是另一回事:它 zod 上就是可选的(省略 = 90 天),本来就不必默认。
 */
const NO_CARD_DEFAULT: Readonly<Record<string, string>> = {
  boostKind: '加返水还是加返佣,运营一定会说;猜错就是加错了地方',
  boostBps: '直接决定多给多少钱 —— 系统没有资格建议一个比例',
};

/**
 * zod 里标了 `.optional()` 的动作参数 —— 它们**本来就不必有默认值**。
 *
 * 这条判据原来是「`ACTION_PARAM_META` 里的每一个」,而那等于假设**所有**动作参数都必填 ——
 * 在批 4b 之前恰好成立,加成带进来第一个可选参数(`boostDays`,省略 = 90 天)时它就红了。
 * 从 zod 源码里推,而不是再手抄一张清单:手抄的那份下次加可选参数时同样会红。
 */
function optionalActionParams(): Set<string> {
  const src = readFileSync(join(ROOT, 'src/lib/promoRules.ts'), 'utf8');
  const out = new Set<string>();
  for (const m of src.matchAll(/^\s{2}(\w+):\s*z\.[^\n]*\.optional\(\)/gm)) out.add(m[1]);
  return out;
}

test('每个必填的打码参数都在默认值表里 —— 少一个,模型就只能问,而问了就永远配不出来', () => {
  const optional = optionalActionParams();
  assert.ok(optional.size >= 1, '前置:一个可选动作参数都没解析出来 —— 下面的过滤在空转');
  const required = Object.keys(ACTION_PARAM_META).filter((k) => !(k in NO_CARD_DEFAULT) && !optional.has(k));
  assert.ok(required.length >= 5, `前置:必填参数只有 ${required.length} 个,夹具不足`);
  for (const k of required) {
    assert.ok(CARD_DEFAULTS.some((d) => d.path.endsWith(`.${k}`)),
      `${k} 没有默认值 —— 运营不提时模型只能放进追问,而带追问的配置过不了校验`);
  }
  // 豁免表要**自清洁**:登记的键真的从参数表里消失时这条会红,提示把它删掉 ——
  // 陈旧的豁免会静默扩大成「这一类参数都不用给默认值」。
  for (const k of Object.keys(NO_CARD_DEFAULT)) {
    assert.ok(k in ACTION_PARAM_META, `豁免表里的 ${k} 已经不是动作参数了 —— 把这条登记删掉`);
    assert.ok(!CARD_DEFAULTS.some((d) => d.path.endsWith(`.${k}`)),
      `${k} 登记着「刻意不给默认值」,而默认值表里有它 —— 两处说法相反,以哪个为准?`);
  }
  // 预算档同理:它也是必填,而运营嘴里不会说「严格还是宽松」
  assert.ok(CARD_DEFAULTS.some((d) => d.path === 'budgetRef'), 'budgetRef 没有默认值');
});

test('默认值真的写进了知识卡,并明说「填上不等于替运营定了」', () => {
  const s = section('## 发放动作');
  for (const d of CARD_DEFAULTS) {
    assert.ok(s.includes(d.path), `默认值 ${d.path} 没进知识卡 —— 表里有、卡里没有等于没有`);
  }
  assert.match(s, /没提就直接用默认值填上,不要放进 questions/, '没告诉模型「别拿默认值项去问」');
  // **两句话缺一不可**:只说「填上」的话,模型会为了「不替运营做主」而留空(实机撞过,
  // 留空的配置整份被拒);只说「会让运营确认」的话,它不知道自己该不该填。
  assert.match(s, /系统都会单独摆给他逐条确认/, '没告诉模型「填上的每一项运营还会逐条确认」');
  // 反向:金额类**不许**被写成有默认值 —— 那是「猜一个发多少钱」
  assert.ok(!CARD_DEFAULTS.some((d) => /capCents|percent|amountCents/.test(d.path)),
    '把金额类写进了默认值表 —— 决定发多少钱的字段缺了必须问,不许猜');
});

test('范例里被默认值覆盖的字段,取值必须等于默认值 —— 同一张卡里两处说法不一致,模型会摇摆', () => {
  // 2026-08-09 一致性实测:首充范例写 DEPOSIT_PLUS_BONUS、默认值表写 BONUS,
  // 同一句话跑 5 次两种都出现过 —— 对玩家是**差一倍**的打码要求。范例照抄率更高。
  const byKey = new Map(CARD_DEFAULTS.map((d) => [d.path.split('.').pop()!, d.value.replace(/^"|"$/g, '')]));
  assert.ok(byKey.size >= 5, `前置:默认值表只有 ${byKey.size} 项,夹具不足`);
  let checked = 0;
  for (const [desc, spec] of Object.entries(CARD_EXAMPLES)) {
    for (const a of (spec as { actions?: Array<{ params?: Record<string, unknown> }> }).actions ?? []) {
      for (const [k, v] of Object.entries(a.params ?? {})) {
        const want = byKey.get(k);
        if (want === undefined) continue;
        checked += 1;
        const got = v === null ? 'null' : String(v);
        assert.equal(got, want,
          `范例「${desc}」的 ${k} 是 ${got},默认值表说 ${want} —— 一张卡里两处说法不一致,模型会在两者间摇摆`);
      }
    }
  }
  assert.ok(checked >= 8, `只对照了 ${checked} 个字段 —— 范例里的 params 没被扫到,守卫在空转`);
});

// ── ③ 输出契约的校验 ────────────────────────────────────────────────────

const OK_SPEC = CARD_EXAMPLES['首充 100% 送锁定奖金,封顶 $200,3 倍打码,7 天有效'];

test('做不到排在一切校验之前 —— 没给配置也要正常回 cantDo', () => {
  const r = validateSpecDraft({ cantDo: '系统没有「推荐好友」这个触发点', spec: null });
  assert.equal(r.ok, 'cantDo');
  assert.equal(r.ok === 'cantDo' && r.cantDo, '系统没有「推荐好友」这个触发点');
});

test('连配置都没有时给一句能操作的话,而不是静默失败', () => {
  const r = validateSpecDraft({ name: '啥也没有' });
  assert.equal(r.ok, false);
});

test('合法配置:名字与可见性收下,contentHash 一并带出', () => {
  const r = validateSpecDraft({ spec: OK_SPEC, name: '首充豪礼', visible: true });
  assert.equal(r.ok, true);
  if (r.ok !== true) return;
  assert.equal(r.draft.name, '首充豪礼');
  assert.equal(r.draft.visible, true);
  assert.ok(r.draft.contentHash.length > 0);
  assert.equal(r.draft.notes.length, 0);
});

test('活动名太长不截断,退回给运营自己填', () => {
  const r = validateSpecDraft({ spec: OK_SPEC, name: 'x'.repeat(NAME_MAX + 1) });
  assert.equal(r.ok, true);
  if (r.ok !== true) return;
  assert.equal(r.draft.name, '', '截出来的名字看着像运营自己起的,而它不是');
  assert.ok(r.draft.notes.some((n) => n.path === 'name'));
});

test('看不懂「是否展示」时落到不展示,并留一条提示', () => {
  const r = validateSpecDraft({ spec: OK_SPEC, name: 'A', visible: '是' });
  assert.equal(r.ok, true);
  if (r.ok !== true) return;
  assert.equal(r.draft.visible, false, '多展示一条活动是对外承诺,拿不准要往不对外那一侧落');
  assert.ok(r.draft.notes.some((n) => n.path === 'visible'));
});

test('追问:认得出的字段带 path,认不出的落纯文本但不丢掉问题', () => {
  const r = validateSpecDraft({
    spec: OK_SPEC, name: 'A',
    questions: [
      { path: 'actions.params.expiryDays', question: '有效期几天?' },
      { path: '编出来的字段', question: '这个活动要不要限地区?' },
      { path: null, question: '' },
    ],
  });
  assert.equal(r.ok, true);
  if (r.ok !== true) return;
  assert.equal(r.draft.questions.length, 2, '空问题丢掉,认不出 path 的要留下');
  assert.equal(r.draft.questions[0].path, 'actions.params.expiryDays');
  assert.equal(r.draft.questions[1].path, null);
});

test('模型只问一句金额(没给配置)→ 是「在问你」,不是「回答用不了」', () => {
  // 2026-08-09 真实语料实测:20 句里 3 句走这条路,而它们原来全被判成失败,
  // 运营看到「模型的回答用不了,请把想做的活动再说一遍」—— 而他说得一点问题都没有。
  const r = validateSpecDraft({
    spec: null, name: '首充翻倍奖励',
    questions: [{ path: 'spec.actions[0].amount.capCents', question: '封顶多少?' }],
  });
  assert.equal(r.ok, 'ask', '模型在问运营,却被判成了失败');
  if (r.ok !== 'ask') return;
  assert.equal(r.questions.length, 1);
  assert.equal(r.questions[0].path, 'spec.actions[0].amount.capCents', '路径要留着 —— 界面据它渲染金额输入框');
  assert.equal(r.name, '首充翻倍奖励', '它已经想好的活动名不该丢');
});

test('没给配置**也没问问题** → 才算「回答用不了」', () => {
  // 反向必须钉:少了它,「ask 优先」会把一切 spec 缺失都吞成「在问你」,
  // 而界面上那一栏会是空的 —— 运营点不了任何东西,也不知道发生了什么。
  const r = validateSpecDraft({ spec: null, name: 'x', questions: [] });
  assert.equal(r.ok, false);
});

test('「运营自己说过的」原样收下,路径认不认得都不过滤 —— 判真伪是界面那一层的事', () => {
  const r = validateSpecDraft({
    spec: OK_SPEC, name: 'A',
    stated: [
      { path: 'conditions[0]', quote: '首充' },          // 条件路径里没有字段名,knownPath 一律认不出
      { path: 'actions[0].amount.capCents', quote: '封顶 200 刀' },
      { path: 'window.endsAt', quote: '' },              // 没有原话 = 没法核对,丢掉
      { path: '', quote: '随便' },
    ],
  });
  assert.equal(r.ok, true);
  if (r.ok !== true) return;
  assert.deepEqual(r.draft.stated, [
    { path: 'conditions[0]', quote: '首充' },
    { path: 'actions[0].amount.capCents', quote: '封顶 200 刀' },
  ], '条件路径被 knownPath 过滤掉了 —— 那样每条条件都要运营重新确认一遍');
});

test('模型不给 stated 时,一项都不算「运营说过」—— 缺省往「还要确认」那一侧落', () => {
  const r = validateSpecDraft({ spec: OK_SPEC, name: 'A' });
  assert.equal(r.ok, true);
  if (r.ok !== true) return;
  assert.deepEqual(r.draft.stated, []);
});

test('knownPath 认得动作参数的完整路径与条件字段', () => {
  assert.equal(knownPath('actions.params.wageringMultiplier'), true);
  // 模型给的路径形态五花八门(实机见过这两种)。认不出来的后果是**每条追问都退化成
  // 纯文本输入** —— 该给按钮的地方给了个空框,而这条退化是静默的。
  assert.equal(knownPath('spec.actions[0].params.expiryDays'), true, '带 spec. 前缀与 [0] 下标的没认出来');
  assert.equal(knownPath('spec.actions.0.params.expiryDays'), true, '带 .0. 下标的没认出来');
  assert.equal(knownPath('spec.budgetRef.mode'), true);
  assert.equal(knownPath('event.betUsdCents'), true);
  assert.equal(knownPath('budgetRef.mode'), true);
  assert.equal(knownPath('随便编的'), false);
});

// ── ③ 自修判定:喂真实的违规配置跑真的 zod(不 grep 源码)──────────────────
// ②ˣ:源码守卫证明不了「这个标志词此刻指的是什么」。所以每条红线都造一份真的会被
// zod 拒的配置,跑一遍 parseRuleSpec,再断言它被分到哪一类 —— 报错文案改了会当场红。

function issuesOf(spec: unknown): string[] {
  const r = parseRuleSpec(spec);
  assert.equal(r.ok, false, '前置:这份配置本该被 zod 拒,却通过了 —— 用例失效');
  return r.ok === false ? r.issues : [];
}

// ⚠️ **原「红线①:充值送免打码现金」这条用例已于 2026-09-19 删除** ——
// 那条红线被 PO 拍板撤销(PRD `2026-09-19-uncapped-cash-on-event`),
// 「充值 + 免打码现金」现在是**合法配置**,它不该再被分到 redline。
//
// **删的是样本,不是机制。** 「撞红线不许让 AI 自修、要原路退回给人」这条机制仍然承重,
// 由下面的红线②③继续钉着(投注类打码基数 / 手动发放打码基数)。
// 换成正向断言:这份配置现在必须**不**被分到 redline —— 否则 AI 会把一个合法需求
// 当成红线退回给运营,而运营会以为系统还不支持(与 2026-08-08 那次「AI 说做不到,
// 可向导里明明有」同型)。
test('红线①已撤销:充值送免打码现金现在是合法配置,不许再被当成红线退回', () => {
  // ⚠️ 不能用 `issuesOf` —— 那个辅助函数自带「前置:这份配置本该被 zod 拒」的断言,
  // 而这份配置现在是合法的。直接走 `validateSpecDraft`,它才是 AI 那条路真正的入口。
  const r = validateSpecDraft({
    name: '充值送现金',
    spec: {
      trigger: { kind: 'event', event: 'deposit.credited' },
      window: { startsAt: null, endsAt: null },
      conditions: [],
      actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '500' }, params: {} }],
      limits: {},
      budgetRef: { kind: 'rule', mode: 'strict' },
    },
  });
  assert.notEqual(r.ok, 'redline',
    '合法配置被分到 redline 的话,AI 会把运营的正当需求原路退回,而他会以为系统不支持'
    + '(与 2026-08-08「AI 说做不到,可向导里明明有」同型)');
  assert.equal(r.ok, true, `「充值 + 免打码现金」应该直接通过,实际:${String(r.ok)}`);
});

test('红线②:投注类锁定奖金按充值额算打码 → 不许自修', () => {
  const issues = issuesOf({
    trigger: { kind: 'event', event: 'bet.settled' },
    window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: null },
    conditions: [],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'fixed', amountCents: '500' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'DEPOSIT', wageringScope: 'ALL_GAMES' },
    }],
    limits: { perUser: { max: 1, period: 'day' } },
    budgetRef: { kind: 'rule', mode: 'strict' },
  });
  const c = classifyIssues(issues);
  assert.equal(c.kind, 'redline');
});

test('红线③:定时返现写单笔条件 → 不许自修', () => {
  const issues = issuesOf({
    trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
    window: { startsAt: null, endsAt: null },
    conditions: [{ field: 'event.usdCents', op: 'gte', value: 1000 }],
    actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '500' }, params: {} }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'soft' },
  });
  const c = classifyIssues(issues);
  assert.equal(c.kind, 'redline');
});

test('普通写错(比例发放漏了封顶)→ 可以让模型照报错重写', () => {
  const issues = issuesOf({
    trigger: { kind: 'event', event: 'deposit.credited' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'percentOf', of: 'event.usdCents', percent: 100 },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
  });
  assert.equal(classifyIssues(issues).kind, 'repair');
});

test('投注类漏了限领 → 属于可重写,不是红线(它缺的是一个值,不是想做被禁的事)', () => {
  const issues = issuesOf({
    trigger: { kind: 'event', event: 'bet.settled' },
    window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: null },
    conditions: [],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'fixed', amountCents: '500' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
  });
  assert.equal(classifyIssues(issues).kind, 'repair');
});

test('validateSpecDraft 把红线直接标出来,而不是当成一次重写机会', () => {
  // ⚠️ **样本换了(2026-09-19)**:原来用「充值 + 免打码现金」,那条红线已撤销。
  // 换成仍然存在的红线②(投注触发的锁定奖金打码基数只能 BONUS)——
  // **钉的机制没变**:撞红线要原路退回、并把原始报错一并带出,不是给 AI 一次重写机会。
  const r = validateSpecDraft({
    name: '投注送锁定奖金(按充值额算打码)',
    spec: {
      trigger: { kind: 'event', event: 'bet.settled' },
      window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: null },
      conditions: [],
      actions: [{ type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '500' },
        params: { expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'DEPOSIT', wageringScope: 'ALL_GAMES', maxConvertCents: null } }],
      limits: { perUser: { max: 1 } },
      budgetRef: { kind: 'rule', mode: 'strict' },
    },
  });
  assert.equal(r.ok, 'redline');
  assert.ok(r.ok === 'redline' && r.issues.length > 0, '要把原始报错一并带出,否则运营只看到一句结论');
});

test('自修轮数上限收在一处', () => {
  assert.equal(MAX_REPAIR_ROUNDS, 2);
  assert.equal(canRepair(0), true);
  assert.equal(canRepair(1), true);
  assert.equal(canRepair(2), false, '第 3 轮不许再调模型 —— 花的是租户自己的额度');
});

test('重写提示原样带上报错,并明确禁止「绕开红线硬凑一个能通过的配置」', () => {
  const msg = buildRepairMessage(['actions: 比例发放必须封顶']);
  assert.ok(msg.includes('actions: 比例发放必须封顶'), 'zod 的报错本来就是人话,不要翻译一遍');
  assert.ok(msg.includes('cantDo'));
  assert.ok(/不要绕开|不要绕/.test(msg) || msg.includes('硬凑'), '必须写明不许硬凑');
});

// ── 打码诉求的原话一致性(2026-08-09 用户真实模型实测)────────────────────────
// 他回答「发需要打码的锁定奖金」,合法草稿仍配了免打码现金 —— zod 只守合法性,
// 忠实性要拿原话机械核对。

test('打码诉求识别:否定形态先剥掉,「免打码」不许被判成要打码', () => {
  // 要打码的各种说法
  for (const t of ['发需要打码的锁定奖金', '要 3 倍打码', '打码完成才能提现']) {
    assert.equal(wageringDemand(t), 'wagering', `「${t}」应判成要打码`);
  }
  // 免打码的各种说法 —— 每一句都含「打码」二字,不剥否定就会判反
  for (const t of ['发免打码现金', '不需要打码', '无需打码,直接可提', '奖金不用打码', '免流水直接提']) {
    assert.equal(wageringDemand(t), 'cash', `「${t}」应判成免打码`);
  }
  // 没提 = 不核。裸「流水」是投注流水口径,刻意不当成打码诉求
  for (const t of ['每周亏损返 10%,上限 500 刀', '按流水返 1%', '']) {
    assert.equal(wageringDemand(t), null, `「${t}」不该被判出打码诉求`);
  }
  // 剥完否定还在说打码 = 要打码(「从免打码改成要打码」这类)
  assert.equal(wageringDemand('别发免打码的,要打码的'), 'wagering');
});

test('「锁定奖金」这个词本身就是诉求 —— 2026-08-09 第二轮实测:只答这四个字,闸没触发', () => {
  // 产品里锁定奖金 = 需打码才能提;运营被追问「发什么」时常常只回这一个词
  for (const t of ['锁定奖金', '发锁定奖金', '锁定礼金,5 倍', '给他们锁定彩金']) {
    assert.equal(wageringDemand(t), 'wagering', `「${t}」应判成要打码`);
  }
  // 否定形态先剥:说「不要锁定」= 要现金
  for (const t of ['不要锁定奖金,直接给现金', '不发锁定奖金', '别发锁定的']) {
    assert.equal(wageringDemand(t), 'cash', `「${t}」应判成免打码`);
  }
  // 「锁定奖金」+ creditCash 也要出一致性 issue,且仍是可自修一类
  const issue = wageringDemandIssue('锁定奖金', { actions: [{ type: 'creditCash' }] });
  assert.ok(issue, '答「锁定奖金」却配现金,没被拦下 —— 就是用户第二轮撞到的形态');
  assert.equal(classifyIssues([issue!]).kind, 'repair');
});

test('说了要打码却配 creditCash → 出一致性 issue;两边一致 → 不出', () => {
  const cash = { actions: [{ type: 'creditCash' }] };
  const locked = { actions: [{ type: 'grantLockedBonus' }] };
  assert.ok(wageringDemandIssue('发需要打码的锁定奖金', cash), '违背原话的配置没被拦下');
  assert.equal(wageringDemandIssue('发需要打码的锁定奖金', locked), null, '一致的配置不该被拦');
  assert.ok(wageringDemandIssue('发免打码现金', locked), '说了免打码却配锁定奖金,没被拦下');
  assert.equal(wageringDemandIssue('发免打码现金', cash), null);
  assert.equal(wageringDemandIssue('每周亏损返 10%', cash), null, '没提打码不该核');
});

test('一致性 issue 必须落在「可自修」一类 —— 撞了红线/穷尽标志词会被错分成不许重写', () => {
  // 这条 issue 的用途就是喂回模型重写;classifyIssues 按标志词子串匹配,
  // 文案里混进任何标志词都会把它错分成红线(不重写、直接退回给人)。
  // 喂真函数断言,不 grep 文案 —— 标志词表以后扩了,这里会当场红。
  for (const issue of [
    wageringDemandIssue('要打码', { actions: [{ type: 'creditCash' }] })!,
    wageringDemandIssue('免打码', { actions: [{ type: 'grantLockedBonus' }] })!,
  ]) {
    assert.equal(classifyIssues([issue]).kind, 'repair', `被错分成红线:${issue}`);
    assert.equal(classifyExhausted([issue]), null, `被错分进穷尽表:${issue}`);
  }
});

// ── X21 · D-743:知识卡「时间窗」的起止实例 = windowFromDays 现算(Z 串,不带偏移)──────────────
test('X21 知识卡起止实例:+480 / 0 两种租户,实例串逐字等于 windowFromDays 的输出(今天 ~ 7 天后)', () => {
  const cases: Array<[number, string, string]> = [
    [480, '2026-12-08T16:00:00.000Z', '2026-12-16T16:00:00.000Z'],
    [0, '2026-12-09T00:00:00.000Z', '2026-12-17T00:00:00.000Z'],
  ];
  for (const [tz, start, end] of cases) {
    const ctx = { today: '2026-12-09', tzOffsetMin: tz };
    const w = windowFromDays({ startDay: '2026-12-09', endDay: '2026-12-16' }, tz);
    assert.deepEqual(w, { startsAt: start, endsAt: end }, `夹具自检 tz=${tz}`);
    const c = buildSpecKnowledgeCard(ctx);
    assert.ok(c.includes(`"startsAt": "${w.startsAt}"`) && c.includes(`"endsAt": "${w.endsAt}"`),
      `tz=${tz}:知识卡「时间窗」实例不是 windowFromDays 的输出(应为 ${w.startsAt} / ${w.endsAt})`);
    assert.deepEqual(cardWindowExample(ctx).window, w);
    // 范例里有开始时刻的那条(骰子)渲染成同一个起点,不再是 UTC 0 点
    assert.ok(c.includes(`"startsAt": "${w.startsAt}",\n    "endsAt": null`), `tz=${tz}:范例的开始时刻没换成现算值`);
    assert.ok(!c.includes('"startsAt": "2026-08-01T00:00:00.000Z"'), `tz=${tz}:知识卡里还留着 UTC 0 点的旧示例`);
    assert.doesNotMatch(c, /\+08:00"/, '知识卡写了带偏移的串(zod 不收)');
  }
  // 口径句在
  const c = buildSpecKnowledgeCard({ today: '2026-12-09', tzOffsetMin: 480 });
  assert.match(c, /`endsAt` = \*\*结束日的第二天\*\* 00:00/);
});

test('X21 知识卡里的范例(含现算起止)仍逐条过 zod', () => {
  for (const tz of [480, 0, -300]) {
    for (const [desc, spec] of Object.entries(CARD_EXAMPLES)) {
      const r = parseRuleSpec(cardExampleSpec(spec, { today: '2026-12-09', tzOffsetMin: tz }));
      assert.ok(r.ok, `tz=${tz} 范例「${desc}」现算起止后不过 zod:${JSON.stringify(r)}`);
    }
  }
});
