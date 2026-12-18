import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import {
  requiresReview, allowsSelfApply, applicationStaleVerdict, canRequireReview,
  selfApplyBlockReason, APPLICATION_EXPIRY_MS,
} from '../src/lib/promoApplicationSpec';
import { PROMO_APPLICATION_STATUSES, PROMO_APPLICATION_STATUS_TEXT, isApplicationInFlight } from '../src/lib/promoApplicationStates';
import { sweepCandidateVerdict } from '../src/lib/promoSweepSpec';
import { APPROVAL_EXPIRY_MS, MIN_APPROVERS_TO_ENABLE } from '../src/lib/approvalSpec';
import { compileGraph, decompileSpec, emptyGraph } from '../src/lib/promoBlocks';
import { parseRuleSpec, type RuleSpec } from '../src/lib/promoRules';

// 人工审核 / 申请制(批 3,PRD `docs/prd/2026-09-18-promo-p0-coverage.md` §3.3C)。
//
// 两半都钉:**判定对不对**(纯层,喂真实数据跑)与**接在了该接的地方**(接线)。
// 少任一半故障形态一模一样 —— 函数写对、接错地方(纪律 ②⁗)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释:负向断言命中注释就是永远为真的空转(本项目踩过三次)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

// ── ① 纯判据 ────────────────────────────────────────────────────────────────
test('① 有 review 块就是要审核;selfApply 才是申请制(两者刻意分开)', () => {
  assert.equal(requiresReview(null), false);
  assert.equal(requiresReview({}), false);
  assert.equal(requiresReview({ review: {} }), true, '空对象也算 —— 与 optIn 同一条口径');
  assert.equal(allowsSelfApply({ review: {} }), false, '没写 selfApply = 系统发起,玩家页不该出申请按钮');
  assert.equal(allowsSelfApply({ review: { selfApply: true } }), true);
  // `selfApply` 不为 true 的一切写法都当系统发起 —— 玩家页多出一颗必然被拒的按钮比没有更糟。
  assert.equal(allowsSelfApply({ review: { selfApply: false } }), false);
});

test('② 超时作废沿用审批闸那一份 7 天,不另起一个常量', () => {
  assert.equal(APPLICATION_EXPIRY_MS, APPROVAL_EXPIRY_MS,
    '各写一个数的形态是「申请 7 天作废、而它派生出的审批请求 5 天过期」,运营只看到「这笔怎么没了」');
});

test('③ 惰性过期:只判 PENDING,7 天是「超过」不是「满」', () => {
  const now = new Date('2026-09-18T00:00:00Z');
  const at = (ms: number) => new Date(now.getTime() - ms);
  assert.equal(applicationStaleVerdict({ status: 'PENDING', createdAt: at(APPLICATION_EXPIRY_MS) }, now), null,
    '刚好 7 天不该作废 —— 边界判错会让运营那一天的队列凭空少一批');
  const v = applicationStaleVerdict({ status: 'PENDING', createdAt: at(APPLICATION_EXPIRY_MS + 1) }, now);
  assert.equal(v?.status, 'EXPIRED');
  assert.match(v!.failReason, /不顺延|不自动/, '作废原因要说清「不顺延、不自动放行」—— 那是 PO 拍板的口径');
  // **已经提交审批的那一张不归这里判**:审批闸自己有过期判定,两边各判一次的形态是
  // 同一笔被两个口径同时落终态,而它们写的原因不一样。
  assert.equal(applicationStaleVerdict({ status: 'SUBMITTED', createdAt: at(APPLICATION_EXPIRY_MS * 10) }, now), null);
});

test('④ 防锁死:审核人 < 2 配不成「要审核」(阈值是 2,不是 0)', () => {
  assert.equal(canRequireReview(0).ok, false);
  assert.equal(canRequireReview(1).ok, false, '只有 1 个人时他提交的没人能批 —— 阈值写 0 或 1 都会把租户锁死');
  assert.equal(canRequireReview(MIN_APPROVERS_TO_ENABLE).ok, true);
  // 拒绝要说得出自救路径,否则运营只知道「配不了」。
  assert.match(canRequireReview(1).reason!, /操作员管理|添加|授权/);
});

test('⑤ 玩家能不能点「申请领取」—— 每一档都要给得出原因', () => {
  const base = { allowsSelfApply: true, loggedIn: true, inFlightStatus: null, amountCents: 100n } as const;
  assert.equal(selfApplyBlockReason(base), null);
  assert.match(selfApplyBlockReason({ ...base, allowsSelfApply: false })!, /不需要申请/);
  assert.match(selfApplyBlockReason({ ...base, loggedIn: false })!, /登录/);
  assert.match(selfApplyBlockReason({ ...base, inFlightStatus: 'PENDING' })!, /审核中/);
  assert.match(selfApplyBlockReason({ ...base, inFlightStatus: 'SUBMITTED' })!, /审核中/);
  assert.match(selfApplyBlockReason({ ...base, inFlightStatus: 'APPROVED' })!, /已经发给你/);
  // **算出来是 0 就不许申请** —— 让他提一张必然被拒的单,是把「条件不满足」
  // 翻译成「运营拒绝了你」,而后者会变成客诉。
  assert.match(selfApplyBlockReason({ ...base, amountCents: 0n })!, /还没有可申请/);
  // 被拒 / 撤回 / 作废之后**可以再申请**(PRD 验收标准明写)。
  for (const s of ['REJECTED', 'CANCELLED', 'EXPIRED', 'FAILED'] as const) {
    assert.equal(selfApplyBlockReason({ ...base, inFlightStatus: s }), null, `${s} 之后应当还能再申请`);
  }
});

test('⑥ 超时作废的笔数在后台说得出来,且与「等人处理」分开说', () => {
  // **判据钉在真正渲染给运营看的那一处**,不是钉一个纯函数 —— 纯函数看不见界面,
  // 而「有没有人在读它」正是这条要防的东西(假配置面)。
  const src = code(read('src/app/admin/promo-rules/PromoRulesClient.tsx'));
  // ⚠️ **钉的是那两句话本身,不是 `reviewExpired > 0` 这个表达式** ——
  // 它在横幅的显示条件里也出现一次,拿它当锚的话把整句渲染删掉照样绿(证伪时当场撞到)。
  assert.match(src, /笔活动奖励挂在「活动审核」等人处理/, '「挂着等人处理」那一档没有信号');
  // **两句必须分开**:前者还来得及,后者那笔钱已经不会发了、也不会顺延到下一期。
  // 合成一句的形态正是这套机制自己要防的「静默挂到过期」。
  assert.match(src, /笔活动奖励因为超过 7 天没人审核已经作废/, '超时作废的笔数没有单独说出来');
  assert.match(src, /这些钱没有发出去,也不会自动补/, '没说清这钱不会自动补 —— 运营会以为系统之后会补上');
  // **只在非零时出现**:常年挂着一个 0 的横幅,下次真的非零时没人会注意到。
  assert.match(src, /noEnrollRules\.length \+ reviewPending \+ reviewExpired > 0/,
    '两个新数字没有进横幅的显示条件 —— 非零时横幅不会出现');
  // 取数侧:两个数都要真的从接口拿(接口不下发就是横幅恒为 0)。
  const api = code(read('src/app/api/admin/promo-rules/route.ts'));
  assert.match(api, /applicationCounts\(/, '接口没有下发审核笔数');
  assert.match(api, /reviews: reviewRuleIds\.map/, '审核笔数没有进响应体 —— 变量算了没人用');
});

test('⑦ 在途 = PENDING / SUBMITTED 两档,别的都不占位', () => {
  const inFlight = PROMO_APPLICATION_STATUSES.filter(isApplicationInFlight);
  assert.deepEqual([...inFlight], ['PENDING', 'SUBMITTED'],
    '在途清单变了 —— 它同时决定「同一期只能有一张」和玩家页的「审核中」那一档');
  for (const s of PROMO_APPLICATION_STATUSES) {
    assert.ok(PROMO_APPLICATION_STATUS_TEXT[s], `${s} 没有给运营看的文案`);
  }
});

// ── ② 候选人判定(申请制与定时结算必须同一份)────────────────────────────────
const sweepSpec = (over: Partial<RuleSpec> = {}): RuleSpec => {
  const parsed = parseRuleSpec({
    trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '100000' }, params: {} }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
    ...over,
  });
  assert.ok(parsed.ok, `夹具 spec 解析失败:${parsed.ok ? '' : parsed.issues.join(';')}`);
  return parsed.spec;
};

const facts = (over: Partial<Parameters<typeof sweepCandidateVerdict>[1]> = {}) => ({
  riskBand: null, basisCents: 10_000n,
  periodStart: new Date('2026-09-07T00:00:00Z'), asOf: new Date('2026-09-14T00:00:00Z'),
  enrolledAt: null, player: undefined, accountState: undefined,
  ...over,
});

test('⑧ 风控高风险硬闸:引擎级,不可由规则覆盖', () => {
  const v = sweepCandidateVerdict(sweepSpec(), facts({ riskBand: 'high' }));
  assert.equal(v.ok, false);
  assert.equal(v.ok === false && v.skip, 'risk');
});

test('⑨ 人群门槛判的是「不小于」,不是「大于」', () => {
  const spec = sweepSpec({ trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY', minBasisCents: '10000' } } as never);
  assert.equal(sweepCandidateVerdict(spec, facts({ basisCents: 10_000n })).ok, true, '刚好到门槛要发 —— 判成 > 的话门槛值那一档人永远拿不到');
  const under = sweepCandidateVerdict(spec, facts({ basisCents: 9_999n }));
  assert.equal(under.ok === false && under.skip, 'minBasis');
});

test('⑩ 报名闸:期中报名本期不算,下一期才算', () => {
  const spec = sweepSpec({ optIn: {} } as never);
  const mid = sweepCandidateVerdict(spec, facts({ enrolledAt: new Date('2026-09-10T00:00:00Z') }));
  assert.equal(mid.ok === false && mid.skip, 'optIn');
  assert.equal(sweepCandidateVerdict(spec, facts({ enrolledAt: new Date('2026-09-07T00:00:00Z') })).ok, true, '本期起点当天报名要算');
  const none = sweepCandidateVerdict(spec, facts({ enrolledAt: null }));
  assert.equal(none.ok === false && none.skip, 'optIn', '取不到报名记录一律当没报名(fail-closed)');
});

test('⑪ 算出来是 0 不发', () => {
  const v = sweepCandidateVerdict(sweepSpec(), facts({ basisCents: 0n }));
  assert.equal(v.ok === false && v.skip, 'zero');
});

test('⑫ 够格时给出金额 —— 申请制与定时结算拿到的是同一个数', () => {
  const v = sweepCandidateVerdict(sweepSpec(), facts({ basisCents: 10_000n }));
  assert.equal(v.ok, true);
  assert.equal(v.ok && v.amountCents, 1_000n, '净亏 $100 的 10% = $10');
});

// ── ③ 配置面:DSL 与积木台 ──────────────────────────────────────────────────
test('⑬ 人工审核只放行周期结算类 —— 别的触发配得出来就是假配置面', () => {
  const ev = parseRuleSpec({
    trigger: { kind: 'event', event: 'deposit.credited' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [{ type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '1000' }, params: { wageringMultiplier: 1, expiryDays: 7, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES', maxConvertCents: null } }],
    limits: {}, budgetRef: { kind: 'rule', mode: 'strict' },
    review: {},
  });
  assert.equal(ev.ok, false, '充值触发配上审核被放行了 —— 事件执行器不读这个键,钱照发、审核形同虚设');
  assert.ok(ev.ok === false && /周期结算/.test(ev.issues.join(';')),
    `拒绝理由要说清哪一类才支持,实际:${ev.ok ? '' : ev.issues.join(';')}`);
  assert.equal(parseRuleSpec({
    trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
    window: { startsAt: null, endsAt: null }, conditions: [],
    actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '1000' }, params: {} }],
    limits: {}, budgetRef: { kind: 'rule', mode: 'strict' }, review: { selfApply: true },
  }).ok, true);
});

test('⑭ 不勾就整个不写这个键 —— 写空对象会让存量活动的内容指纹凭空漂一次', () => {
  const g = emptyGraph();
  assert.equal('review' in compileGraph(g), false);
  g.globals.review = true;
  assert.deepEqual((compileGraph(g) as { review?: unknown }).review, {});
  g.globals.reviewSelfApply = true;
  assert.deepEqual((compileGraph(g) as { review?: unknown }).review, { selfApply: true });
  // **不勾审核时 selfApply 一个字都不许写出去** —— 那种形状「玩家能申请、发放却不需要审核」
  // 没有任何代码会读。
  g.globals.review = false;
  assert.equal('review' in compileGraph(g), false);
});

test('⑮ 回读要能把这两项读回来 —— 读不回来的形态是「保存成功、重新打开勾没了」', () => {
  for (const [spec, want] of [
    [{ review: {} }, { review: true, selfApply: false }],
    [{ review: { selfApply: true } }, { review: true, selfApply: true }],
    [{}, { review: false, selfApply: false }],
  ] as const) {
    const r = decompileSpec({
      trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
      window: { startsAt: null, endsAt: null }, conditions: [],
      actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '1000' }, params: {} }],
      limits: {}, budgetRef: { kind: 'rule', mode: 'strict' },
      ...spec,
    });
    assert.ok(r.ok, '回读失败');
    assert.equal(r.graph.globals.review, want.review);
    assert.equal(r.graph.globals.reviewSelfApply, want.selfApply);
  }
});

// ── ④ 接线(逐处各钉一条,不合并成「至少有一处」—— 纪律 ②⁷)────────────────
test('⑯ 定时结算:配了审核就不发钱,改落申请单', () => {
  const src = code(read('src/lib/promoSweepExecutor.ts'));
  const loop = regionFrom(src, 'const sourceRef = `${batch.periodKey}', 'const res = await grantSweepAward', '周期结算的审核分叉');
  assert.match(loop, /if \(requiresReview\(spec\)\)/, '定时结算没有问「这条活动要不要审」—— 配了审核照样直接发钱');
  assert.match(loop, /ensureApplication\(/, '要审的活动没落申请单 —— 那笔钱既没发也没人知道');
  assert.match(loop, /summary\.heldForReview \+= 1/, '挂起的笔数没计数 —— 运营看到「本轮发了 N 笔」而实际一分没发');
  assert.doesNotMatch(loop, /summary\.granted/, '挂起被算进了已发放 —— 钱还没出去');
});

test('⑰ 发钱只有一个实现:定时结算与审批通过后走同一个函数', () => {
  const sweep = code(read('src/lib/promoSweepExecutor.ts'));
  const exec = code(read('src/lib/promoApplicationExec.ts'));
  assert.match(sweep, /grantSweepAward\(\{/, '定时结算没走共用发放函数');
  assert.match(exec, /grantSweepAward\(\{/, '审批通过后没走共用发放函数 —— 两条路发出去的钱会长得不一样');
  // 两个调用点各钉一条(合并的话删掉其中一个照样绿),并且**不许有第三份同形代码**:
  // 发钱那段在这个文件里只应出现一次。
  const core = code(read('src/lib/promoGrantCore.ts'));
  assert.equal((core.match(/prisma\.\$transaction\(/g) ?? []).length, 1);
});

test('⑱ 审批通过后发的钱 = 审批人看到的那个数(快照,不是现算)', () => {
  const exec = code(read('src/lib/promoApplicationExec.ts'));
  assert.match(exec, /row\.amountCents !== a\.amountCents/,
    '没有比对「批的钱」与「单上的钱」—— 那正是「审的是 A、发的是 B,而且不报错」');
  assert.match(exec, /amountCents: row\.amountCents/, '发的不是单上那个快照金额');
  // **风控在执行那一刻复查**:挂起期间玩家可能已经变成高风险。
  assert.match(exec, /riskBandBlocks\(riskBand\)/, '执行前没复查风控档');
  // 判据直接用那个谓词,**不许借 `sweepCandidateVerdict` 喂假值去撞它的第一档** ——
  // 那种写法在判定顺序一变就静默失效。
  assert.doesNotMatch(exec, /sweepCandidateVerdict/);
});

test('⑲ 执行失败时申请单要跟着落终态 —— 否则玩家永远看到「审核中」', () => {
  // **这一段用原文切,不剥注释** —— 收尾锚点就是那行注释;剥掉之后锚点消失,
  // `regionFrom` 会直接失败(它两个锚点任一找不到都断言失败,不会静默切出空串)。
  const seg = regionFrom(read('src/lib/approvalActions.ts'), 'const promoApplicationApprove', '// ── 注册表', '活动发放执行器');
  assert.match(seg, /executeApprovedApplication\(/);
  assert.match(seg, /failApplication\(/, '执行被业务拦住时没把原因写回申请单');
  assert.match(seg, /applicationRuleFingerprint/, '没接内容指纹 —— 挂起期间活动被改了照样发');
});

test('⑳ 提交审批走统一闸,且这一类不受租户总开关影响', () => {
  const src = code(read('src/lib/promoApplications.ts'));
  assert.match(src, /requireApproval\(\{/, '「批准发放」没进统一审批闸 —— 一个人就把钱发了');
  assert.match(src, /actionKey: 'promo\.applicationApprove'/);
  // `requireApproval` 返回 null = 不需要审批。这一类结构上不可能走到那里,
  // 真走到了说明下限被拆了 —— **必须报错,不许直接发钱**。
  assert.match(src, /if \(!res\) throw/, '闸没受理时没有停下来');
});

test('㉑ 防锁死接在「保存 / 新建 / 启用」三处,逐处各一条', () => {
  const src = code(read('src/lib/promoRuleAdmin.ts'));
  for (const [anchor, end, label] of [
    ['export async function savePromoRuleSpec', 'const hash = contentHashOf', '保存'],
    ['export async function createPromoRule', 'const triggerKind =', '新建'],
    ['export async function transitionPromoRule', 'const row = await prisma.$transaction', '启用'],
  ] as const) {
    const seg = regionFrom(src, anchor, end, `防锁死(${label})`);
    assert.match(seg, /assertReviewConfigurable\(/, `${label} 这一处没校验审核人数 —— 配得成的话那些钱永远批不出去`);
  }
});

test('㉑′ 重复申请要说人话,不许静默成功', () => {
  const src = code(read('src/lib/promoApplications.ts'));
  const fn = regionFrom(src, 'export async function applySelf', 'export async function cancelSelf', '玩家申请');
  // `ensureApplication` 撞上在途单时只返回 `created: false`,接口照样 200 ——
  // 玩家那边什么都没变,他会以为自己交了两张。
  assert.match(fn, /selfApplyBlockReason\(\{/, '重复申请没有走拒绝判定 —— 会静默成功');
  assert.match(fn, /if \(blocked\) throw/, '算出了拒绝原因却没有拒绝');
  // **已经超过 7 天的那张不算在途**:不先判一次的话,一张早该作废的单会把这个玩家
  // 永久挡在门外,而页面上只写着「审核中」。
  assert.match(fn, /applicationStaleVerdict\(existing, new Date\(\)\)/, '没先判一次死活就当成在途');
});

test('㉒ 新增的 review 字段真的有人读 —— 消费方逐个点名', () => {
  const consumers = [
    'src/lib/promoSweepExecutor.ts',        // 发放路径:配了就不直接发
    'src/lib/promoPlayer.ts',               // 玩家卡片状态
    'src/lib/promoPlayerTerms.ts',          // 玩家条款那一句
    'src/lib/specReadback.ts',              // 后台提交前回读
    'src/lib/promoBlocks.ts',               // 积木台编译 / 回读
    'src/app/admin/promo-rules/PromoBuilder.tsx', // 运营点得到的那个框
    'src/lib/promoRuleAdmin.ts',            // 防锁死
  ];
  for (const f of consumers) {
    assert.match(code(read(f)), /requiresReview|allowsSelfApply|globals\.review|spec\.review|review:/, `${f} 没有读这个字段 —— 假配置面`);
  }
});

test('㉓ 玩家页:可申请 / 审核中 两档各有落点,撤回只在还没提交审批时给', () => {
  const card = code(read('src/app/(promo)/promotions/PromotionsClient.tsx'));
  // 逐档各钉一条:合成「至少画了一档」的话,删掉其中一档照样绿,而那一档的玩家
  // 看到的是一张什么都点不了的卡。
  assert.match(card, /p\.state === 'applicable' \? <ApplyButton/, '「可申请」那一档没有按钮 —— 玩家永远拿不到这笔钱');
  assert.match(card, /p\.state === 'reviewing'/, '「审核中」那一档没有任何说明 —— 玩家会以为申请没交上去');
  assert.match(card, /p\.application\.status === 'PENDING' \? <CancelApplyButton/,
    '撤回按钮没有限定在「还没提交审批」那一档 —— 点了只会拿到一句报错');
});

test('㉔ 玩家条款里必须说出「不会自动到账」,两种发起方式各一句', () => {
  const terms = code(read('src/lib/promoPlayerTerms.ts'));
  assert.match(terms, /allowsSelfApply\(spec\)\) out\.push\(SELF_APPLY_TERM_TEXT\)/);
  assert.match(terms, /requiresReview\(spec\)\) out\.push\(REVIEW_TERM_TEXT\)/);
});

test('㉕ 运营点得到:有菜单项、有图标、有页面', () => {
  assert.match(read('src/lib/permissions.ts'), /path: '\/admin\/promo-applications'/, '没有菜单入口 —— 后端放开了动作,后台却没有对应按钮');
  assert.match(read('src/app/admin/AdminShell.tsx'), /'\/promo-applications':/, '菜单项没登记图标 —— 侧栏里它会比别人矮半格');
  assert.match(read('src/app/admin/promo-applications/page.tsx'), /listApplications\(/, '页面没有首屏直出');
});
