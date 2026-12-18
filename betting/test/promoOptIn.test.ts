import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  requiresOptIn, eventCountsForEnrollment, periodCountsForEnrollment,
  enrolledNoteText, optInActivationWarning, enrollmentHealthText,
  OPT_IN_TERM_TEXT, OPT_IN_CTA_TEXT,
} from '../src/lib/promoOptInSpec';
import { PROMO_STATES, type PromoState } from '../src/lib/promoStates';
import { CAMPAIGN_STATUS_LABEL, campaignStatusLabel } from '../src/lib/supportDataShape';
import { RuleSpecSchema } from '../src/lib/promoRules';
import { compileGraph, decompileSpec, emptyGraph } from '../src/lib/promoBlocks';
import { regionFrom } from './sliceAt';

// 活动报名制的守卫(2026-09-13,PRD `2026-09-13-promo-opt-in.md`)。
//
// 分两半,**两半缺一不可**(纪律 ②⁗:纯函数守卫不覆盖接线):
//   ① 判据本身 —— 喂真实时刻进纯层跑,不 grep 源码;
//   ② 接线 —— 四条发放路径真的调了那个判据,而且调在对的位置。
// 函数写对、接错地方,故障形态一模一样(玩家该拿的钱不发,零报错)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 源码守卫一律先滤掉注释行 —— 注释里写着要守的那个名字,不滤的话断言恒真(纪律 ②′)。 */
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

// ───────────────────────────────────────────────────────────────────────────
// ① 判据本身:喂真实时刻
// ───────────────────────────────────────────────────────────────────────────

test('①「要不要报名」只看有没有这个块 —— 块是空的也算', () => {
  assert.equal(requiresOptIn({ optIn: {} }), true);
  assert.equal(requiresOptIn({}), false);
  assert.equal(requiresOptIn(null), false);
  assert.equal(requiresOptIn(undefined), false);
});

test('②事件类:没报名一律不算 —— 方向是收紧(fail-closed)', () => {
  const now = new Date('2026-09-13T10:00:00Z');
  assert.equal(eventCountsForEnrollment(null, now), false, '没报名 → 不算');
  assert.equal(eventCountsForEnrollment(undefined, now), false, '取不到报名记录 → 不算(不是放行)');
});

test('③事件类:先充值后报名那一笔不算 —— 这是整个需求的核心', () => {
  const enrolled = new Date('2026-09-13T10:00:00Z');
  const before = new Date('2026-09-13T09:59:59Z');
  const after = new Date('2026-09-13T10:00:01Z');
  assert.equal(eventCountsForEnrollment(enrolled, before), false, '报名之前发生的不算');
  assert.equal(eventCountsForEnrollment(enrolled, after), true, '报名之后发生的算');
});

test('④事件类:同一时刻**算参加** —— 点完立刻去充值,时间戳可能同秒', () => {
  const t = new Date('2026-09-13T10:00:00.000Z');
  assert.equal(eventCountsForEnrollment(t, new Date(t.getTime())), true);
  // 差 1 毫秒的两个方向各钉一条,免得「相等」那一条被边界外的行为顶过去(纪律 ②⁶)
  assert.equal(eventCountsForEnrollment(t, new Date(t.getTime() - 1)), false);
  assert.equal(eventCountsForEnrollment(t, new Date(t.getTime() + 1)), true);
});

test('⑤周期类:期中报名本期不算,下一期才算', () => {
  const periodStart = new Date('2026-09-07T00:00:00Z');
  const beforePeriod = new Date('2026-09-06T23:59:59Z');
  const midPeriod = new Date('2026-09-09T12:00:00Z');
  assert.equal(periodCountsForEnrollment(beforePeriod, periodStart), true, '本期开始前就报名 → 本期算');
  assert.equal(periodCountsForEnrollment(midPeriod, periodStart), false, '期中报名 → 本期不算');
  assert.equal(periodCountsForEnrollment(periodStart, periodStart), true, '正好卡在起点 → 算');
  assert.equal(periodCountsForEnrollment(null, periodStart), false, '没报名 → 不算');
});

test('⑥两条判据的方向是相反的 —— 写反了就是「报名之后反而不算」', () => {
  // 事件类要「晚于」报名,周期类要「早于」周期起点。同一个函数名下写反一次,
  // 表现是玩家报完名反而什么都拿不到,而两条单看都像在做正确的比较。
  const t0 = new Date('2026-09-01T00:00:00Z');
  const t1 = new Date('2026-09-10T00:00:00Z');
  assert.equal(eventCountsForEnrollment(t0, t1), true, '事件晚于报名 → 算');
  assert.equal(periodCountsForEnrollment(t1, t0), false, '报名晚于周期起点 → 不算');
});

test('⑦那行报名日期按租户时区算,且不碰本地时区', () => {
  // UTC 15:30 在 +8 区已经是第二天 —— 差一天就是文案说错日子。
  const t = new Date('2026-09-13T15:30:00Z');
  assert.equal(enrolledNoteText(t, 480), '你已于 9 月 13 日参与本活动', '+8 区:23:30,仍是 13 日');
  const late = new Date('2026-09-13T16:30:00Z');
  assert.equal(enrolledNoteText(late, 480), '你已于 9 月 14 日参与本活动', '+8 区:次日 00:30');
  assert.equal(enrolledNoteText(late, 0), '你已于 9 月 13 日参与本活动', 'UTC 区仍是 13 日');
  assert.equal(enrolledNoteText(null, 480), null, '没报名 → 不出这句话');
});

test('⑧给既有活动加报名要出红字;新建的不出(否则噪音多了真警告没人看)', () => {
  const on = { optInBefore: false, optInAfter: true };
  assert.ok(optInActivationWarning({ ruleExisted: true, ...on }), '既有活动 + 这次勾上 → 要出');
  assert.equal(optInActivationWarning({ ruleExisted: false, ...on }), null, '新建活动 → 不出');
  assert.equal(optInActivationWarning({ ruleExisted: true, optInBefore: true, optInAfter: true }), null,
    '本来就要求报名 → 不是新加的,不出');
  assert.equal(optInActivationWarning({ ruleExisted: true, optInBefore: true, optInAfter: false }), null,
    '这次是取消报名 → 不出(那是放宽,不停发)');
});

test('⑨判据是「以前就有」而不是「此刻生效中」—— 照后者判这行红字一次都不会出现', () => {
  // 服务层写着「生效中的规则不可直接编辑 —— 请先『暂停』再改」,所以勾上那一刻
  // 状态必然是草稿。这条钉住那句话还在,它一旦没了,本判据要回来重新评估。
  assert.match(code(read('src/lib/promoRuleAdmin.ts')), /生效中的规则不可直接编辑/,
    '这条闸没了的话,`optInActivationWarning` 的判据要重新评估');
});

test('⑩「0 人报名」那一档必须说得出下一步做什么', () => {
  const zero = enrollmentHealthText(0);
  assert.match(zero, /还没有人报名/);
  assert.match(zero, /推广/, '只说「0 人」的话运营不知道该干什么');
  assert.match(enrollmentHealthText(3), /3 人已报名/);
});

// ───────────────────────────────────────────────────────────────────────────
// ② DSL:真跑 zod,不 grep
// ───────────────────────────────────────────────────────────────────────────

// ⚠️ 事件触发的夹具**必须用 `grantLockedBonus`**:zod 另有一条闸禁止 `creditCash`
// 绑事件触发(免打码现金只许 sweep / invocation,经济不变量②)。用错动作的话
// 下面每条断言都会红,而红的原因与报名毫无关系(纪律 ②ᵉ:看到了错误 ≠ 看到了你要的那个错误)。
const LOCKED = {
  type: 'grantLockedBonus',
  amount: { kind: 'fixed', amountCents: '1000' },
  params: {
    maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1,
    wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES',
  },
} as const;

const baseSpec = (over: Record<string, unknown> = {}) => ({
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [LOCKED],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
  ...over,
});

test('⑪手动发放配报名 → zod 直接拒(玩家看不到这类活动,没有可点「参与」的地方)', () => {
  const manual = RuleSpecSchema.safeParse(baseSpec({
    trigger: { kind: 'invocation' },
    actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '1000' }, params: {} }],
    optIn: {},
  }));
  assert.equal(manual.success, false, '手动发放 + 报名必须被拒');
  const msg = manual.success ? '' : manual.error.issues.map((i) => i.message).join(';');
  assert.match(msg, /看不到|永远发不出|不能要求玩家报名/, '拒绝要说得出为什么');

  // **对照组**:同一形状去掉 optIn 必须放行 —— 否则上面那条红的原因可能与报名无关(纪律 ②ᵉ)。
  // 手动发放配 `creditCash`(免打码现金)是合法的,这里正好用它。
  const ok = RuleSpecSchema.safeParse(baseSpec({
    trigger: { kind: 'invocation' },
    actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '1000' }, params: {} }],
  }));
  assert.equal(ok.success, true, ok.success ? '' : JSON.stringify(ok.error.issues));
});

test('⑫事件 / 周期触发配报名是放行的', () => {
  assert.equal(RuleSpecSchema.safeParse(baseSpec({ optIn: {} })).success, true, '充值触发 + 报名');
  assert.equal(RuleSpecSchema.safeParse(baseSpec({
    trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' }, optIn: {},
  })).success, true, '周期触发 + 报名');
});

test('⑬`optIn` 只接受空对象 —— 将来加参数要连同消费方一起改,不许先塞进来', () => {
  assert.equal(RuleSpecSchema.safeParse(baseSpec({ optIn: { maxSeats: 100 } })).success, false,
    '「前 N 名报名者」还没做:塞进来会被静默忽略,而运营以为限了名额');
});

// ───────────────────────────────────────────────────────────────────────────
// ③ 积木台:存量活动一个字节不变
// ───────────────────────────────────────────────────────────────────────────

test('⑭没勾报名 → 编译出来的配置里**根本没有这个键**(存量内容指纹不许漂)', () => {
  const g = emptyGraph();
  assert.equal(g.globals.optIn, false, '默认关 —— 默认开会让线上所有活动对所有人当场停发');
  const spec = compileGraph(g);
  assert.equal('optIn' in spec, false, '不是 `optIn: undefined`,是整个键不出现');
});

test('⑮勾了报名 → 编译成空对象,并且能原样转回界面(往返不丢)', () => {
  // 走**真 spec** 的一个来回:配置 → 界面 → 配置。用空图的话 trigger/动作都没有,
  // decompile 会先因为别的原因失败,那条红与报名无关(纪律 ②ᵉ)。
  const spec = baseSpec({ optIn: {} });
  assert.equal(RuleSpecSchema.safeParse(spec).success, true, '夹具本身得是合法配置');

  const back = decompileSpec(spec);
  assert.equal(back.ok, true, back.ok ? '' : back.reason);
  assert.equal(back.ok && back.graph.globals.optIn, true,
    '转不回来的形态是:运营勾上、保存成功、重新打开时勾选框空着,而库里其实配着');

  // 再编译回去:这个键必须还在,而且仍然是空对象。
  const again = back.ok ? compileGraph(back.graph) : {};
  assert.deepEqual((again as Record<string, unknown>).optIn, {}, '一个来回之后不许丢');

  // **反方向**:没勾的时候整个键不出现(不是 `optIn: undefined`)。
  const plain = decompileSpec(baseSpec());
  assert.equal(plain.ok, true, plain.ok ? '' : plain.reason);
  assert.equal(plain.ok && plain.graph.globals.optIn, false);
  const plainAgain = plain.ok ? compileGraph(plain.graph) : {};
  assert.equal('optIn' in plainAgain, false, '存量配置的形状与内容指纹都不许漂');
});

// ───────────────────────────────────────────────────────────────────────────
// ④ 新状态的四个「不会编译报错」落点(自审第 10 条)
// ───────────────────────────────────────────────────────────────────────────

test('⑯AI 客服对**每一档**状态都说得出人话,一个「状态未知」都不许有', () => {
  for (const s of PROMO_STATES) {
    const label = campaignStatusLabel(s);
    assert.notEqual(label, '状态未知', `状态 ${s} 没进客服词表 —— 客服会对玩家说「状态未知」`);
    assert.ok(label.length > 0, `状态 ${s} 的词是空的`);
  }
  // 前置断言:词表真的被扫到了(防止 PROMO_STATES 空掉导致循环零次而全绿,纪律 ②‴)
  assert.ok(PROMO_STATES.length >= 6, '状态清单塌了,上面那个循环等于没跑');
  assert.equal(Object.keys(CAMPAIGN_STATUS_LABEL).length, PROMO_STATES.length,
    '词表与状态清单必须逐档对齐 —— 多一档少一档都说明两边漂了');
});

test('⑰状态清单**只有一份**:客服层与玩家页组件都引叶子模块,不许各抄一份 union', () => {
  const shape = code(read('src/lib/supportDataShape.ts'));
  assert.match(shape, /Record<PromoState, string>/,
    '改回 `Record<string, string>` + 兜底的话,加状态时这里会静默漏掉');
  assert.match(shape, /from '\.\/promoStates'/);

  const client = code(read('src/app/(promo)/promotions/PromotionsClient.tsx'));
  assert.match(client, /state: PromoState;/, '玩家页组件不许手抄 union');
  assert.match(client, /from '@\/lib\/promoStates'/);
});

test('⑱首页促销角标要数上「可报名」—— 漏了的话这个功能在首页完全看不见', () => {
  // 这里是 `filter` 不是 `Record<PromoState,…>`,漏一档**不会编译报错、也没有别的测试**。
  const body = regionFrom(read('src/lib/promoPlayer.ts'),
    'export async function countPlayerPromotions', '\n}\n', '首页角标');
  assert.match(code(body), /'enrollable'/, '角标漏掉 enrollable = 报名制活动在首页数不到');
});

test('⑲「可报名」排在列表最前,而且**不灰显**', () => {
  const rank = regionFrom(read('src/lib/promoPlayer.ts'),
    'const rank: Record<PromoState, number>', ';', '排序档位');
  assert.match(rank, /enrollable:\s*0/, '它是唯一「不动手就永远拿不到」的一档,排最前');

  const dim = regionFrom(read('src/app/(promo)/promotions/PromotionsClient.tsx'),
    'const dim =', ';', '灰显判定');
  assert.doesNotMatch(dim, /enrollable/, '灰显等于劝退 —— 它恰恰是最需要玩家动手的一档');
});

// ───────────────────────────────────────────────────────────────────────────
// ⑤ 接线:四条发放路径逐条钉(合并成一条会漏,纪律 ②⁷)
// ───────────────────────────────────────────────────────────────────────────

test('⑳事件路径:候选构建处真的判了报名,并计了数', () => {
  const src = code(read('src/lib/promoExecutor.ts'));
  assert.match(src, /enrollmentsOf\(/, '要一次批量取回,不是逐条规则查');
  const block = regionFrom(src, 'const candidates: PromoRuleCandidate[]', '});', '事件候选构建');
  assert.match(block, /requiresOptIn\(/);
  assert.match(block, /eventCountsForEnrollment\(/);
  assert.match(block, /summary\.optInMissing \+= 1/, '滤掉了必须计数,否则运营看不见');
});

test('㉑进度路径:判在**推进进度之前**,不是发放时才判', () => {
  // 顺序承重:进度是累计的,只在发放那刻判的话,报名前打的注已经算进达标了,
  // 玩家一报名就立刻拿到奖励 —— 而那正是这道闸要挡的事。
  const src = code(read('src/lib/promoExecutor.ts'));
  const body = regionFrom(src, 'async function advanceMatched', '\n}\n', '进度路径');
  const gate = body.indexOf('eventCountsForEnrollment');
  const advance = body.indexOf('await advanceProgress(');
  assert.ok(gate > 0, '进度路径没有接报名闸');
  assert.ok(advance > 0, '锚点 advanceProgress 没找到');
  assert.ok(gate < advance, '报名闸必须排在 advanceProgress 之前 —— 排在后面等于报名前的注照样算');
});

test('㉒周期路径:用 provider 给的周期起点,**不在这里重算周期**', () => {
  const src = code(read('src/lib/promoSweepExecutor.ts'));
  assert.match(src, /enrollmentsForRule\(/, '周期路径是「一条规则、一群人」,用另一个取数函数');
  const loop = regionFrom(src, 'for (const cand of batch.candidates)', 'const sourceRef', '周期候选循环');
  // ⚠️ **判定 2026-09-18(批 3)搬进了纯层 `promoSweepSpec.sweepCandidateVerdict`** ——
  // 搬的理由是申请制:玩家点「申请领取」时必须按同一套判定算出同一个金额,
  // 否则他申请到 $50 而定时结算认为他该拿 $30,而两处代码单看都对。
  // 所以这条拆成两半钉:**周期起点仍然只能取 provider 给的那个**(留在循环里,下面第一条),
  // **比较本身在纯层**(第二条)。合成一条的话,把 `batch.start` 换成 `new Date()`
  // 照样能在另一个文件里找到 `periodCountsForEnrollment` 而绿。
  assert.match(loop, /periodStart: batch\.start/, '周期起点只能取 provider 给的那个(#219:自己按「此刻」算会每天前移)');
  assert.match(loop, /summary\.optInMissing \+= 1/);
  assert.doesNotMatch(loop, /previousPeriod|new Date\(\)/, '这里一个周期窗口都不许重算');
  const spec = code(read('src/lib/promoSweepSpec.ts'));
  assert.match(spec, /periodCountsForEnrollment\(facts\.enrolledAt, facts\.periodStart\)/,
    '纯层没有拿周期起点去比报名时刻 —— 期中报名会被算进本期');
});

test('㉓两个执行器汇总**各有一个**同名计数 —— 只加一边的话周期那侧的跳过没人看得见', () => {
  // 逐条钉,不合并成「至少有一处」(纪律 ②⁷)。照 `riskBlocked` 的先例:它在两个汇总里都有。
  const ev = code(read('src/lib/promoExecutor.ts'));
  const sweep = code(read('src/lib/promoSweepExecutor.ts'));
  assert.match(regionFrom(ev, 'export interface ExecSummary', '\n}', '事件汇总'), /optInMissing: number/);
  assert.match(regionFrom(sweep, 'export interface SweepExecSummary', '\n}', '周期汇总'), /optInMissing: number/);
});

test('㉔手动发放路径**不接**这道闸 —— zod 已经拒了,再接一次就是两套口径', () => {
  const src = code(read('src/lib/promoInvocationExecutor.ts'));
  assert.doesNotMatch(src, /requiresOptIn|eventCountsForEnrollment|enrollmentsOf/,
    '这条路径的拒绝点只有 zod 一处');
});

// ───────────────────────────────────────────────────────────────────────────
// ⑥ 玩家侧与接口
// ───────────────────────────────────────────────────────────────────────────

test('㉕玩家页:要报名的卡片只给「参与活动」,不给「去充值 / 去玩游戏」', () => {
  const src = read('src/app/(promo)/promotions/PromotionsClient.tsx');
  assert.match(code(src), /p\.state === 'enrollable' \? <EnrollButton/,
    '报名态要有按钮');
  // 三个「去做那件事」的 CTA 都只在 available 出 —— 两颗一起给的话,玩家会先点后者,
  // 充完却因为没报名一分拿不到,而页面上一切正常。
  for (const cta of ['去充值', '去玩游戏']) {
    const i = src.indexOf(cta);
    assert.ok(i > 0, `${cta} 这颗按钮不见了`);
  }
  assert.doesNotMatch(code(src), /state === 'enrollable' && \(p\.kind === 'deposit'/,
    '报名态不许同时出现引导去充值的按钮');
});

test('㉖报过名的活动要看得出来 —— 否则玩家不知道自己点过没有,会反复点', () => {
  assert.match(code(read('src/app/(promo)/promotions/PromotionsClient.tsx')), /p\.enrolledNote/);
  assert.match(code(read('src/app/(promo)/promotions/page.tsx')), /enrolledNote: p\.enrolledNote/,
    '服务端没往下传的话,组件里那个字段恒为 null,而两边代码单看都对');
});

test('㉗未登录点「参与」要引导登录,不静默失败', () => {
  const btn = code(read('src/app/(promo)/promotions/EnrollButton.tsx'));
  assert.match(btn, /loggedIn/);
  assert.match(btn, /href="\/login"/, '未登录时按钮仍在,点了去登录');
  assert.match(btn, /router\.refresh\(\)/, '成功后让服务端重算状态,不在本地另算一套');
});

test('㉘报名接口:租户与玩家取自会话,请求体里只有 ruleId', () => {
  const src = code(read('src/app/api/promotions/enroll/route.ts'));
  assert.match(src, /getCurrentUser\(\)/);
  assert.match(src, /tenantId: user\.tenantId/, '绝不从 body/query 取 tenantId');
  const schema = regionFrom(src, 'const schema = z.object(', ');', '请求体 schema');
  assert.doesNotMatch(schema, /tenantId|userId/, '请求体里不许有这两个字段 —— 有就是把隔离交给了前端');
});

test('㉙报名用 createMany + skipDuplicates,不许 create() 捕获唯一冲突', () => {
  // 事务内的唯一冲突会 ABORT 整个事务(ADR-21 约束 1)—— 那时「捕获了继续跑」
  // 会变成「事务已经死了还在跑」。
  const body = regionFrom(code(read('src/lib/promoOptIn.ts')), 'export async function enroll(', '\n}', '报名落库');
  assert.match(body, /createMany\(/);
  assert.match(body, /skipDuplicates: true/);
  assert.doesNotMatch(body, /catch|P2002/, '不许靠捕获唯一冲突实现幂等');
});

test('㉚重复报名返回的是**第一次**那个时刻,不是这一次的', () => {
  // 返回「这一次」的话,先充值后报名的玩家每点一次按钮就把自己的起算点往后推一次。
  const body = regionFrom(code(read('src/lib/promoOptIn.ts')), 'export async function enroll(', '\n}', '报名落库');
  assert.match(body, /findUnique\(/, '落库之后要回读权威值');
  assert.match(body, /return \{ enrolledAt: row\.enrolledAt/, '返回的必须是库里那一行,不是入参 at');
});

test('㉛文案单源:玩家页与后台预览共用同一份,不许各拼一遍', () => {
  assert.ok(OPT_IN_TERM_TEXT.length > 0 && OPT_IN_CTA_TEXT.length > 0);
  assert.match(code(read('src/lib/promoPlayerTerms.ts')), /OPT_IN_TERM_TEXT/);
  assert.match(code(read('src/app/(promo)/promotions/EnrollButton.tsx')), /OPT_IN_CTA_TEXT/);
});

// ───────────────────────────────────────────────────────────────────────────
// ⑦ 运营点得到吗(假配置面:字段在、开关在、没人读)
// ───────────────────────────────────────────────────────────────────────────

test('㉜后台有地方勾这个开关,而且手动发放的活动勾不动', () => {
  const src = code(read('src/app/admin/promo-rules/PromoBuilder.tsx'));
  assert.match(src, /globals: \{ optIn: e\.target\.checked \}/, '运营要改得了它');
  assert.match(src, /disabled=\{readOnly \|\| manualTrigger\}/,
    '手动发放配了就是一条永远发不出的活动 —— 在界面上就关掉,别等他保存时吃报错');
});

test('㉜′ 积木台底栏那排常驻摘要里要有「参与」,而且两态都出', () => {
  // 只在勾上时才出的话,「没勾」与「这个功能不存在」在底栏上长得一模一样 ——
  // 而那正是 2026-09-13 PO 找不到这一项时的感受。
  const src = code(read('src/app/admin/promo-rules/PromoBuilder.tsx'));
  const chip = regionFrom(src, '<BarChip\n              k="参与"', '/>', '底栏参与摘要');
  assert.match(chip, /graph\.globals\.optIn \?/, '要读真值,不是写死一句');
  assert.match(chip, /要玩家自己点/);
  assert.match(chip, /不用 · 自动发/, '没勾的那一态也要出,否则等于没有这一项');
});

test('㉝提交前那张资金要点卡说得出这条活动要不要参与', () => {
  const src = code(read('src/app/admin/promo-rules/PromoBuilder.tsx'));
  assert.match(src, /optInActivationWarning\(/, '给既有活动加报名要出红字');
  assert.match(src, /要不要参与/, '确认卡上要有这一行');
});

test('㉞后台健康行数的是**报名人数**,数据源是报名表而不是执行器汇总', () => {
  const client = code(read('src/app/admin/promo-rules/PromoRulesClient.tsx'));
  assert.match(client, /noEnrollRules/);
  assert.match(client, /一个人都没报名/, '0 人那一档必须说出来');
  const api = code(read('src/app/api/admin/promo-rules/route.ts'));
  assert.match(api, /enrollmentCounts\(/, '数据源是报名表');
  assert.match(api, /enrollments:/, '要真的进响应体 —— 只在文件里出现过这个名字不算');
});

test('㉞′ 活动数据抽屉里的「谁参与了」:不要求报名的活动整块不渲染', () => {
  // 渲染成「0 人」会让运营以为「这活动要报名但没人来」,而它压根不用报名 ——
  // 两者的处置动作完全不同,所以 null 与 0 在这里必须分得开。
  const src = code(read('src/app/admin/promo-rules/RuleStatsDrawer.tsx'));
  assert.match(src, /data\.optIn \? \(/, '整块要挂在 optIn 非空上,不是恒渲染');
  const card = regionFrom(src, '<Card size="small" title="谁参与了这条活动">', '</Card>', '报名卡片');
  assert.match(card, /data\.optIn\.enrolled/);
  assert.match(card, /data\.optIn\.enrolledNotGranted/);
  assert.match(card, /一个人都没报名/, '0 人那一档要有自己的话,而不是显示个 0 让人自己猜');
  assert.match(card, /只显示最近 \{data\.optIn\.recentLimit\} 条/,
    '必须写明不是全部,而且那个数要读服务端给的上限 —— 手抄一份必然漂');
});

test('㉞″ 「报了名还没拿到钱」由服务端算好,界面不自己相减', () => {
  // 界面相减的形态是:两个数各自从不同窗口取(统计范围可切「近 N 天」),
  // 相减出来是个负数或者对不上,而两处代码单看都对。
  const drawer = code(read('src/app/admin/promo-rules/RuleStatsDrawer.tsx'));
  const card = regionFrom(drawer, '<Card size="small" title="谁参与了这条活动">', '</Card>', '报名卡片');
  assert.doesNotMatch(card, /enrolled\s*-\s*/, '不许在界面里相减');

  const lib = code(read('src/lib/promoRuleStats.ts'));
  const fn = regionFrom(lib, 'async function optInStats(', '\n}', '报名取数');
  assert.match(fn, /NOT EXISTS/, '「报了名还没拿到钱」要下推到 SQL');
  assert.match(fn, /e\."tenantId" = \$\{tenantId\}/, '裸 SQL 必须带租户作用域');
  assert.doesNotMatch(fn, /findMany\(\{[^}]*select: \{ userId: true \},?\s*\}\)[\s\S]*filter/,
    '不许把两边的 userId 拉进内存再做差 —— 上万人时那是把整张表搬进进程');
});

test('㉟新增的字段真的有人读 —— `optIn` 的消费方逐个点名', () => {
  // 「假配置面」的判据:grep 一下消费方,找不到就是字段在、开关在、没人读。
  const consumers = [
    'src/lib/promoExecutor.ts',
    'src/lib/promoSweepExecutor.ts',
    'src/lib/promoSweepSpec.ts',
    'src/lib/promoPlayer.ts',
    'src/lib/promoPlayerTerms.ts',
    'src/lib/specReadback.ts',
    'src/app/api/admin/promo-rules/route.ts',
    'src/lib/promoRuleStats.ts',
  ];
  for (const f of consumers) {
    assert.match(code(read(f)), /requiresOptIn|optIn/, `${f} 没有读这个字段`);
  }
});
