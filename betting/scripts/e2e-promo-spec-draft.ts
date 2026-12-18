// AI 直接生成活动配置 E2E(PRD 2026-08-08 批 4)。**betting_test 专用**。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-spec-draft.ts
//
// 单测钉的是「模型说的话怎么核对」(纯层,喂固定 JSON)。这里钉的是**编排**,
// 而编排里最承重的是**模型被调了几次** —— 这一批有两条主张全靠次数才能证明:
//   · 撞产品红线 **不重试**(重试会让模型改掉运营的本意,且没有任何信号)
//   · 自修 **最多 2 轮**(每一轮都花租户自己的钱)
// 两条都只能靠计数断言。只断言「最后返回了什么」的话,
// 一个偷偷重试 10 次的实现照样全绿 —— 而账单是租户付。
//
// 大模型全程被桩掉:不花钱、不依赖真实密钥、不受供应商抖动影响。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import {
  draftSpec, specDraftFailureText, type CompleteFn, type SpecDraftOutcome,
} from '../src/lib/promoSpecDraftService';
import { CARD_EXAMPLES, MAX_REPAIR_ROUNDS } from '../src/lib/promoSpecDraft';
import { parseRuleSpec } from '../src/lib/promoRules';
import { setLlmProvider, setLlmApiKey } from '../src/lib/llm/config';
import type { Tenant } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

/** 收窄到「产出了配置」。`ok` 是四态,'cantDo'/'redline' 也是 truthy —— 必须显式挑。 */
function hasDraft(r: SpecDraftOutcome): asserts r is Extract<SpecDraftOutcome, { ok: true }> {
  assert.equal(r.ok, true, `期望产出配置,实际:${JSON.stringify(r)}`);
}

/**
 * 桩:按顺序吐出给定的几段文本,并**记录被调了几次**。
 *
 * 次数是这份 E2E 的主角,所以计数器就挂在桩上 —— 挂在别处的话,
 * 「这一轮到底调了几次」还要靠推断,而推断出来的数字证明不了任何事。
 */
function stub(...texts: string[]) {
  const state = { calls: 0, lastMessages: [] as Array<{ role: string; content: string }> };
  const fn: CompleteFn = async (args) => {
    state.lastMessages = args.messages;
    const text = texts[Math.min(state.calls, texts.length - 1)];
    state.calls += 1;
    return { ok: true, text, provider: 'stub', model: 'stub-1', inputTokens: 10, outputTokens: 20, ms: 1 };
  };
  return { fn, state };
}

const OK_SPEC = CARD_EXAMPLES['首充 100% 送锁定奖金,封顶 $200,3 倍打码,7 天有效'];

/** 比例发放漏了封顶 —— 典型的「写错了,可以让它重写」。 */
const BROKEN_SPEC = {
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
};

/**
 * 每注结算送锁定奖金、却按**充值额**算打码 —— 撞经济不变量③,**不许自修**。
 *
 * ⚠️ **2026-09-19 换过一次夹具。** 原来这里是「充值送免打码现金」(`deposit.credited` +
 * `creditCash`),那是被 ADR-24 禁掉的形状;红线①′ 撤销之后它**是合法配置**了,
 * 于是这条用例开始断言一件不再成立的事。换成不变量③ 是因为**它还活着** ——
 * 没有充值上下文的触发下,按 DEPOSIT 基数算打码会算出 0 打码,等于直接发无打码现金。
 * 换夹具而不是删用例:要钉的「撞红线不许自修」这条编排主张一个字没变,
 * 变的只是「今天还有哪些红线」。**下面 ③′ 补的是反方向** —— 老形状现在必须走得通。
 */
const REDLINE_SPEC = {
  trigger: { kind: 'event', event: 'bet.settled' },
  // 投注触发要求有开始时间、且必须限领次数 —— **两样都配齐是故意的**:
  // 夹具只该带一处毛病,否则红了也说不清是哪一条判定拦的(纪律 ②ᵉ)。
  window: { startsAt: '2026-09-20T00:00:00.000Z', endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '500' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'DEPOSIT', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 1, period: 'lifetime' } },
  budgetRef: { kind: 'rule', mode: 'strict' },
};

/**
 * 充值送免打码现金 —— **红线①′ 撤销之后这是合法配置**(2026-09-19,PO 拍板)。
 * 这份夹具存在的唯一理由:让「撤销真的到达了 AI 起草这一层」成为一件会红的事。
 */
const WAS_REDLINE_SPEC = {
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '500' }, params: {} }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
};

const say = (o: unknown) => JSON.stringify(o);

async function main() {
  const tenant0 = await prisma.tenant.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!tenant0) throw new Error('测试库里没有租户,先跑 seed');

  console.log('\nAI 直接生成活动配置 E2E');

  await setLlmProvider(tenant0.id, 'openai', 'gpt-4o-mini', 'e2e');
  await setLlmApiKey(tenant0.id, 'sk-e2e-not-a-real-key', 'e2e');
  const t = await prisma.tenant.findUnique({ where: { id: tenant0.id } }) as Tenant;

  const rulesBefore = await prisma.promoRule.count({ where: { tenantId: t.id } });
  const cantDoBefore = await prisma.promoCantDo.count({ where: { tenantId: t.id } });

  // ── ① 正常路径:一次调用出一份合法配置 ───────────────────────────────────
  const s1 = stub(say({ spec: OK_SPEC, name: '首充豪礼', visible: true, questions: [], cantDo: null }));
  const r1 = await draftSpec({ tenant: t, description: '首充送 100%,封顶 200 刀', complete: s1.fn });
  hasDraft(r1);
  assert.equal(s1.state.calls, 1, '正常路径不该多调一次');
  assert.equal(r1.rounds, 1, 'rounds 与实际调用次数对不上 —— 界面显示的调用数会骗人');
  assert.equal(r1.draft.name, '首充豪礼');
  assert.ok(parseRuleSpec(r1.draft.spec).ok, '产出的配置过不了 DSL');
  ok('① 一句话 → 一份完整且合法的活动配置(1 次调用)');

  // 知识卡与运营原话真的发出去了(不发的话模型只能瞎猜系统能配什么)
  const sysMsg = s1.state.lastMessages.find((m) => m.role === 'system')!.content;
  const userMsg = s1.state.lastMessages.find((m) => m.role === 'user')!.content;
  assert.ok(sysMsg.includes('event.betUsdCents'), '知识卡没进 system 消息');
  assert.ok(sysMsg.includes('"500"'), '金额单位说明没发出去 —— 那是差 100 倍的那一条');
  assert.ok(userMsg.includes('首充送 100%'), '运营的原话没发出去');
  ok('② 知识卡(含金额单位)与运营原话都真的发出去了');

  // ── ③ 撞产品红线:**恰好 1 次调用**,不自修 ─────────────────────────────
  const s3 = stub(say({ spec: REDLINE_SPEC, name: '充值送现金', questions: [], cantDo: null }));
  const r3 = await draftSpec({ tenant: t, description: '充值就送可直接提现的现金', complete: s3.fn });
  assert.equal(r3.ok, 'redline', `撞红线该单独一路,实际:${JSON.stringify(r3)}`);
  assert.equal(s3.state.calls, 1,
    `撞红线后又调了 ${s3.state.calls} 次 —— 模型会为了通过校验把「送现金」改成「送锁定奖金」,`
    + '而运营拿到的就不是他要的活动了,且没有任何地方会告诉他');
  assert.ok(r3.ok === 'redline' && r3.issues.length > 0, '红线要把原始报错一并带出,否则只剩一句结论');
  assert.ok(r3.ok === 'redline' && /打码/.test(r3.reason), '红线原因没说清为什么不允许');
  ok('③ 撞产品红线 → 恰好 1 次调用,原路退回给人(不自修)');

  // ── ③′ 反方向:**已撤销的那条红线不许还拦着**(红线①′,2026-09-19)──────────
  // ③ 只证明「还有红线的时候会拦」,证明不了「撤掉的那条真的撤了」——
  // 判定层撤了而这一层的 marker 表忘了删的话,运营在 AI 那句话里永远配不出免打码现金,
  // 而积木台里手动摆能配出来。**两条路对同一件事给不同答案,是最难查的那种。**
  const s3b = stub(say({ spec: WAS_REDLINE_SPEC, name: '充值送现金', questions: [], cantDo: null }));
  const r3b = await draftSpec({ tenant: t, description: '充值就送可直接提现的现金', complete: s3b.fn });
  hasDraft(r3b);
  assert.equal(s3b.state.calls, 1, '合法配置不该触发自修');
  assert.ok(r3b.draft.spec.actions.some((a) => a.type === 'creditCash'),
    'AI 起草这一层把免打码现金悄悄换成了别的动作 —— 那正是「模型为了过校验改掉运营本意」的形态');
  ok('③′ 充值送免打码现金现在配得出来(ADR-24 已撤销,2026-09-19)');

  // ── ④ 写错了 → 重写一次就好:**恰好 2 次调用** ──────────────────────────
  const s4 = stub(
    say({ spec: BROKEN_SPEC, name: 'A', questions: [], cantDo: null }),
    say({ spec: OK_SPEC, name: 'A', questions: [], cantDo: null }),
  );
  const r4 = await draftSpec({ tenant: t, description: '首充送 100%', complete: s4.fn });
  hasDraft(r4);
  assert.equal(s4.state.calls, 2, '第一份写错了,应该正好重写一次');
  assert.equal(r4.rounds, 2, 'rounds 没如实反映自修那一轮 —— 那一轮同样花租户的钱');
  // 重写那一轮必须把报错原文带回去,否则模型不知道错在哪,只会再瞎猜一次
  const repairMsg = s4.state.lastMessages.find((m) => m.role === 'user')!.content;
  assert.ok(/capCents|封顶/.test(repairMsg), '重写那轮没带上校验报错 —— 等于让它再猜一次');
  assert.ok(s4.state.lastMessages.some((m) => m.role === 'system' && m.content.includes('event.betUsdCents')),
    '重写那轮丢了知识卡 —— 会越修越离谱');
  ok('④ 配置写错 → 带着报错重写一次(恰好 2 次调用,知识卡与历史都没丢)');

  // ── ⑤ 一直写错:**恰好 1 + MAX_REPAIR_ROUNDS 次**,然后如实说用不了 ──────
  const s5 = stub(say({ spec: BROKEN_SPEC, name: 'A', questions: [], cantDo: null }));
  const r5 = await draftSpec({ tenant: t, description: '首充送 100%', complete: s5.fn });
  assert.equal(r5.ok, false);
  // **字面数字,不写成 `1 + MAX_REPAIR_ROUNDS`** —— 证伪当场撞到:那样写等于
  // 「断言读的正是被测的那个常量」,把上限改成 5 时这条**照样绿**,
  // 而它本该守的就是「一次请求最多花租户 3 次调用」这个成本事实。
  assert.equal(s5.state.calls, 3,
    `自修轮数失控:调了 ${s5.state.calls} 次(应是 3 次:1 次生成 + 2 次重写)—— 花的是租户自己的额度`);
  // 再钉一条「实现真的按常量走」,两条方向不同:上面防常量被改大,这条防循环无视常量
  assert.equal(s5.state.calls, 1 + MAX_REPAIR_ROUNDS, '循环没按 MAX_REPAIR_ROUNDS 走');
  assert.ok(!r5.ok && r5.failure.kind === 'unusable');
  assert.ok(!r5.ok && r5.failure.kind === 'unusable' && (r5.failure.issues?.length ?? 0) > 0,
    '用不了的时候没带上最后一轮的报错 —— 运营与我方都无从查起');
  ok('⑤ 一直写错 → 恰好 3 次调用(1 生成 + 2 重写)后如实说用不了,并带出报错');

  // ── ⑥ 做不到:落台账,且**不是失败** ────────────────────────────────────
  const s6 = stub(say({ spec: null, cantDo: '系统没有「推荐好友注册」这个触发点' }));
  const r6 = await draftSpec({ tenant: t, description: '玩家推荐好友注册就送 10 块', complete: s6.fn });
  assert.equal(r6.ok, 'cantDo');
  assert.equal(s6.state.calls, 1, '「做不到」是有效答复,不该触发重试');
  const rows = await prisma.promoCantDo.findMany({
    where: { tenantId: t.id }, orderBy: { createdAt: 'desc' }, take: 1,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].description, '玩家推荐好友注册就送 10 块', '台账没存运营的原话');
  assert.match(rows[0].cantDo, /推荐好友/, '台账没存 AI 的答复');
  assert.ok(rows[0].promptVersion >= 1, '台账没记提示词版本 —— 回看时对不上当时的行为');
  ok('⑥ 「做不到」→ 有效答复 + 落台账(原话 / 答复 / 提示词版本都在)');

  // ── ⑦ 红线与写错**不落**台账(台账是需求信号,不是错误日志)──────────────
  const cantDoNow = await prisma.promoCantDo.count({ where: { tenantId: t.id } });
  assert.equal(cantDoNow, cantDoBefore + 1,
    `台账多了 ${cantDoNow - cantDoBefore} 条,应该只有「做不到」那一条 —— `
    + '把红线和写错也记进去,台账就从需求信号变成了错误日志,再也没人看');
  ok('⑦ 只有「做不到」进台账,红线与配置写错不进');

  // ── ⑧ 不花钱的拦截:空描述 / 超长描述,一次模型都不许调 ─────────────────
  for (const [name, desc] of [['空描述', '   '], ['超长描述', 'x'.repeat(501)]] as const) {
    const s = stub('never');
    const r = await draftSpec({ tenant: t, description: desc, complete: s.fn });
    assert.ok(!r.ok && r.failure.kind === 'input', `${name}没被判成「你的输入要改」`);
    assert.equal(s.state.calls, 0, `${name}居然调了模型 —— 那是白花租户的钱`);
  }
  ok('⑧ 空 / 超长描述在调模型之前就被拦下(0 次调用)');

  // ── ⑨ 失败形态各自可辨(合并了运营就无从下手)────────────────────────────
  const capStub: CompleteFn = async () => ({
    ok: false, failure: { kind: 'cap-exceeded', message: '本月调用已达上限' },
  });
  const rCap = await draftSpec({ tenant: t, description: '首充送 100%', complete: capStub });
  assert.ok(!rCap.ok && rCap.failure.kind === 'quota',
    '额度用完被归进「大模型没能回答」—— 运营会去查供应商,白折腾一圈');
  const redactStub: CompleteFn = async () => ({
    ok: false, failure: { kind: 'redline', message: '上下文里出现了手机号,不允许发送给大模型。' },
  });
  const rRed = await draftSpec({ tenant: t, description: '给 138 那个玩家发', complete: redactStub });
  assert.ok(!rRed.ok && rRed.failure.kind === 'input');
  assert.match(specDraftFailureText(rRed.failure), /手机号/, '没告诉运营具体是什么东西碍事');
  ok('⑨ 额度用完 / 描述里有隐私 / 供应商挂了,三种失败各自可辨');

  // ── ⑩ 零落库(除台账外)—— 整个功能的设计前提 ───────────────────────────
  const rulesAfter = await prisma.promoRule.count({ where: { tenantId: t.id } });
  assert.equal(rulesAfter, rulesBefore,
    'AI 路径写了活动表。AI 不落活动是这个功能的前提 —— 一旦它能写,预算闸/激活闸就都有了旁路');
  ok('⑩ 跑完全部用例,活动表零新增(只有台账多了一条)');

  // ── ⑪ 自修用尽后撞的还是经济不变量 → 按红线把话说清楚,不是「回答用不了」──────
  // 2026-08-09 对抗探针实测:「玩骰子每注送 5%,不要限领次数」烧了 3 次调用,
  // 最后运营看到的是「可以换个说法再试一次」—— 而换任何说法都不会成功。
  // 立刻判红线又会毁掉「运营只是没提限领」的常见情况(那种模型补一个就好了),
  // 所以判据分两张表:**先给自修机会,用尽了再按 `classifyExhausted` 说清楚**。
  const noLimitSpec = {
    trigger: { kind: 'event', event: 'bet.settled' },
    window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: null },
    conditions: [],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 5, capCents: '5000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: {},                       // ← 运营明确要「不限领」,重写多少次都出不来
    budgetRef: { kind: 'rule', mode: 'strict' },
  };
  // 前置:这份配置**真的**会被 zod 拒,而且拒的就是限领那一条(不然本组在验空气)
  const noLimitCheck = parseRuleSpec(noLimitSpec);
  assert.equal(noLimitCheck.ok, false, '前置:这份配置本该被拒');
  assert.ok(
    noLimitCheck.ok === false && noLimitCheck.issues.some((i) => i.includes('必须设置每人限领次数')),
    '前置:报错里没有限领那一条 —— 本组指着的判据已经不存在了',
  );

  const s11 = stub(say({ spec: noLimitSpec }));
  const r11 = await draftSpec({ tenant: t, description: '玩骰子每注送 5%,不要限领次数', complete: s11.fn });
  assert.equal(s11.state.calls, 3, '应当先给足自修机会(1 生成 + 2 重写)再下结论');
  assert.equal(r11.ok, 'redline',
    '用尽自修后仍撞经济不变量,却告诉运营「换个说法再试一次」—— 换任何说法都不会成功');
  assert.match(r11.ok === 'redline' ? r11.reason : '', /零成本反复下注|必须限领/,
    '红线理由没说清为什么不许 —— 运营只会以为系统坏了');
  ok('⑪ 自修用尽仍撞经济不变量 → 按红线说清楚,而不是「回答用不了」');

  // ── ⑫ 模型只问一句金额 → 把问题转给运营,**不重试**、不记成失败 ─────────────
  // 2026-08-09 真实语料实测:20 句里 3 句走这条路(「首冲送翻倍」「充值就送,送多少你看着办」
  // 「弹珠玩满 7 天送 88」),模型都给了一个**完全合理的问题**,而管道把它丢掉,
  // 运营看到「模型的回答用不了,请把想做的活动再说一遍」—— 他说得一点问题都没有。
  const s12 = stub(say({
    spec: null, name: '首充翻倍奖励',
    questions: [{ path: 'spec.actions[0].amount.capCents', question: '封顶多少?' }],
  }));
  const r12 = await draftSpec({ tenant: t, description: '首冲送翻倍', complete: s12.fn });
  assert.equal(r12.ok, 'ask', '模型在问运营,却被判成了「回答用不了」');
  assert.equal(s12.state.calls, 1, '**问一句不许触发自修** —— 重试一次就是再花一次租户的钱,而它还会问同一个问题');
  assert.equal(r12.ok === 'ask' && r12.questions.length, 1);
  assert.equal(r12.ok === 'ask' && r12.questions[0].path, 'spec.actions[0].amount.capCents',
    '路径丢了 —— 界面就渲染不出金额输入框,只能给个空文本框');
  // 反向:**没给配置也没问问题**才算失败,否则「ask 优先」会把一切缺失都吞成「在问你」
  const s12b = stub(say({ spec: null, name: 'x', questions: [] }));
  const r12b = await draftSpec({ tenant: t, description: '随便说点什么', complete: s12b.fn });
  assert.equal(r12b.ok, false, '没配置也没问题,却被当成「在问你」—— 界面上会是一片空白');
  ok('⑫ 模型只问一句金额 → 转给运营(1 次调用,不自修);没问题才算失败');

  // ── ⑬ 合法但不忠实:说了要打码,配置却发免打码现金 → 喂回去重写 ─────────────
  // 2026-08-09 用户真实模型实测:回答「发需要打码的锁定奖金」,合法草稿仍配了
  // creditCash。纯层的判定单测钉过了;这里钉**接线**(纪律 ②⁗:纯函数写对、
  // 没接进编排,故障形态一模一样 —— 违背原话的配置照样端给运营确认)。
  const CASH_SWEEP = CARD_EXAMPLES['每周把净亏损的 10% 以免打码现金返给玩家,单人封顶 $300,亏损不足 $10 不参与'];
  const LOCKED_SWEEP = {
    ...(CASH_SWEEP as Record<string, unknown>),
    actions: [{
      type: 'grantLockedBonus',
      amount: (CASH_SWEEP as { actions: Array<{ amount: unknown }> }).actions[0].amount,
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 5, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
  };
  const s13 = stub(
    say({ spec: CASH_SWEEP, name: '周亏损返现', visible: true }),   // 第 1 轮:合法但违背原话
    say({ spec: LOCKED_SWEEP, name: '周亏损返现', visible: true }), // 第 2 轮:照原话改对
  );
  const r13 = await draftSpec({
    tenant: t, description: '每周亏损返 10%,发需要打码的锁定奖金', complete: s13.fn,
  });
  hasDraft(r13);
  assert.equal(s13.state.calls, 2, '违背打码原话的合法配置没被喂回去重写');
  assert.equal((r13.draft.spec as { actions: Array<{ type: string }> }).actions[0].type,
    'grantLockedBonus', '最终产出的还是免打码现金');
  const fedBack = s13.state.lastMessages.map((m) => m.content).join('\n');
  assert.ok(fedBack.includes('免打码现金'), '第 2 轮的重写提示里没带上打码不一致的原因');
  ok('⑬ 说了要打码却配免打码现金 → 恰好 2 次调用,按原话改对(合法 ≠ 忠实)');

  // ── ⑭ 重写用尽仍不照原话 → 如实说没配成,绝不端给运营一份违背他原话的配置 ──
  const s14 = stub(say({ spec: CASH_SWEEP, name: '周亏损返现', visible: true }));  // 每轮都固执地给现金
  const r14 = await draftSpec({
    tenant: t, description: '每周亏损返 10%,发需要打码的锁定奖金', complete: s14.fn,
  });
  assert.equal(r14.ok, false, '重写用尽仍违背原话,却把配置端出去了');
  assert.equal(r14.ok === false && r14.failure.kind, 'unusable');
  assert.ok(r14.ok === false && r14.failure.kind === 'unusable'
    && /打码要求/.test(r14.failure.message), '失败文案没说清是打码要求没照办');
  assert.equal(s14.state.calls, 1 + MAX_REPAIR_ROUNDS, '轮数上限没管住这条新路径');
  ok('⑭ 一直不照原话 → 用尽重写后如实说「没按你说的打码要求配」,不静默放行');

  console.log(`\n全绿(${passed} 组)\n`);
}

main()
  .catch((e) => { console.error('\n✗ 失败:', e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
