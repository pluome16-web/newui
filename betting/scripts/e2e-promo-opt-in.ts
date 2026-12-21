// 活动报名制 E2E(2026-09-13,PRD `2026-09-13-promo-opt-in.md`)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-opt-in.ts
//
// 单测(`test/promoOptIn.test.ts`)喂的是手捏的时刻,证明的是**判定**对;
// 源码守卫证明的是判定**接在**四条路径上。这个脚本证明的是只有真库才看得见的第三件事:
// 接上去之后**钱到底发没发**(纪律 ②⁗ —— 函数写对、接错地方,故障形态一模一样)。
//
// **两个失效方向都要钉**:
//   · 漏拦 = 没报名的人照样拿钱,这道闸等于没有;
//   · 错拦 = 报了名的人拿不到,而页面显示「已参与」—— 后者更糟,玩家做对了每一步。
//
// **第一组是对照组**:没配报名的活动行为与改动前逐字一致。少了它,一个「无条件不发」
// 的实现也能让后面七组全绿(纪律 ②⁶:初始状态要能让差异显出来)。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { runSweepExecutorForTenant, emptySweepExecSummary } from '../src/lib/promoSweepExecutor';
import { _clearPromoRuleCacheForTest } from '../src/lib/promoRuleCache';
import { enroll, enrollSelf, PromoOptInError } from '../src/lib/promoOptIn';
import { listPlayerPromotions } from '../src/lib/promoPlayer';
import { promoRuleStats } from '../src/lib/promoRuleStats';
import { netLossPopulation } from '../src/lib/cashback';
import { previousPeriodTz } from '../src/lib/cashbackPeriods';
import { tenantTzOffsetMin } from '../src/lib/tenant';
import type { DispatchEvent } from '../src/lib/promoDispatch';
import { challengeSpec } from './promoFixtures';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

const uniq = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

/** 固定 $50 的锁定奖金 —— 金额恒定,「发了几笔」才能一眼换算成「发了多少钱」。 */
function depositSpec(optIn: boolean) {
  return {
    trigger: { kind: 'event', event: 'deposit.credited' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'fixed', amountCents: '5000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: { perUser: { max: 5 } },
    budgetRef: { kind: 'rule', mode: 'strict' },
    ...(optIn ? { optIn: {} } : {}),
  };
}

/** 亏损返现(周期类):按上一自然日的净亏发 10%。 */
function cashbackSpec(optIn: boolean) {
  return {
    trigger: { kind: 'sweep', population: 'netLoss', period: 'DAILY' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '100000' }, params: {} }],
    // 周期结算**不许设** `limits.perUser`(2026-09-18 批 1,PO 方案②):那条执行器
    // 从来不读它(一期一人一次靠 `sourceRef = periodKey:userId`),所以它一直是装饰,
    // 而 zod 现在会拒。⚠️ 加回来的表现不是「限领没生效」,是**整条规则 spec-invalid
    // → 一分不发**,红在下面「本期开始前就报名的人,本期要发」那条上(看起来像报名闸错拦)。
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
    ...(optIn ? { optIn: {} } : {}),
  };
}

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({
    data: { slug: `optin-${tag}-${uniq()}`, name: 'OptIn', config: {} },
  });
  created.push(t.id);
  return t;
}

async function mkUser(tenantId: string, tag: string) {
  return prisma.user.create({
    data: { tenantId, username: `optin-${tag}-${uniq()}`, passwordHash: 'x'.repeat(60) },
  });
}

async function mkRule(tenantId: string, spec: Record<string, unknown>, sweep = false) {
  const rule = await prisma.promoRule.create({
    data: {
      tenantId, spec: spec as object, triggerKind: sweep ? 'SWEEP' : 'EVENT', version: 1,
      contentHash: contentHashOf(spec), source: 'OPERATOR', status: 'ACTIVE', priority: 100,
      minEventVersion: 2, displayName: '报名制活动', visible: true,
    },
  });
  // 预算显式无限额 —— 本脚本要证明的是**报名闸**在拦,不能让预算闸混进来顶替它。
  await prisma.rewardBudget.upsert({
    where: { tenantId_scopeKey_currency: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD' } },
    create: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n },
    update: { budgetCents: null },
  });
  _clearPromoRuleCacheForTest();
  return rule;
}

const evOf = (tenantId: string, userId: string, orderId: string, at: Date): DispatchEvent => ({
  id: `ev-${orderId}`, tenantId, userId, type: 'deposit.credited', version: 2,
  payload: { orderId, usdCents: '20000', depositIndex: 1, method: 'fiat' },
  occurredAt: at,
});

async function fire(tenantId: string, userId: string, orderId: string, at = new Date()) {
  const s = emptyExecSummary();
  await runExecutorForEvent(evOf(tenantId, userId, orderId, at), s);
  return s;
}

const grantsOf = (tenantId: string, ruleId: string) =>
  prisma.rewardGrant.count({ where: { tenantId, ruleId } });

/** 这个人在这条规则上累计到几了。**进度行本身**才是这一组要看的东西 ——
 *  只看发没发钱的话,「报名前的注被算进去了但还没到目标」这一档看不出来。 */
async function progressOf(tenantId: string, ruleId: string, userId: string) {
  const rows = await prisma.promoProgress.findMany({ where: { tenantId, ruleId, userId } });
  return rows.reduce((a, r) => a + r.count, 0);
}

const betEv = (
  tenantId: string, userId: string, roundId: string, at: Date,
  betCents = 200, payoutCents = 400,
): DispatchEvent => ({
  // ⚠️ **版本必须 ≥ 规则的 `minEventVersion`(本脚本的 mkRule 写的是 2)**。
  // 写成 1 的话事件在版本闸那里就被整批跳过,**根本走不到报名闸** ——
  // 于是「报名前进度为 0」那条断言会绿,而绿的理由与报名毫无关系(纪律 ②‴)。
  // 这个坑是加这一组时当场踩到的:前半段绿、后半段红,才发现前半段是假绿。
  id: `ev-${roundId}`, tenantId, userId, type: 'bet.settled', version: 2,
  payload: {
    game: 'dice', kind: 'inhouse', currency: 'USD',
    betCents: String(betCents), payoutCents: String(payoutCents),
    win: payoutCents > 0, multiplier: betCents > 0 ? payoutCents / betCents : 0,
    roundId,
  },
  occurredAt: at,
});

async function feed(ev: DispatchEvent) {
  const s = emptyExecSummary();
  await runExecutorForEvent(ev, s);
  return s;
}

/** 在指定时刻造一笔输掉的局,让这个人进得了 netLoss 人群。
 *
 *  ⚠️ **时刻必须由调用方按结算器的周期口径算出来,不许写「此刻往回 N 小时」**
 *  (2026-09-14 实撞)。这里原来是 `Date.now() - 26h`,默认它落在「昨天」——
 *  而结算器的「上一自然日」按**租户时区**切(默认 UTC+8)。租户墙钟 00:00–02:00 之间,
 *  26 小时前落在**前天**,人群为空,⑧ 每天这两个小时必红、其余时间全绿
 *  (纪律「时钟 = 此刻」:夹具从 Date.now() 派生多个互相约束的时刻)。 */
async function loseAt(tenantId: string, userId: string, at: Date) {
  await prisma.gameRound.create({
    data: {
      tenantId, userId, game: 'dice', currency: 'USD',
      betAmount: 100_000n, payoutAmount: 0n, status: 'SETTLED',
      serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1,
      createdAt: at,
    },
  });
}

async function cleanup(tenantId: string) {
  await prisma.promoEnrollment.deleteMany({ where: { tenantId } });
  await prisma.promoWithdrawalHold.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function main() {
  try {
    // ── ① 对照组:没配报名的活动,一个字节不变 ──────────────────────────
    // 少了这一组,一个「无条件不发」的实现能让后面七组全部通过。
    {
      const t = await mkTenant('base');
      const u = await mkUser(t.id, 'u');
      const rule = await mkRule(t.id, depositSpec(false));
      await fire(t.id, u.id, 'o1');
      assert.equal(await grantsOf(t.id, rule.id), 1, '没配报名的活动必须照常发 —— 这是存量行为');

      const list = await listPlayerPromotions(t.id, u.id);
      const card = list.find((p) => p.id === rule.id);
      assert.ok(card, '活动应出现在玩家页');
      assert.notEqual(card!.state, 'enrollable', '没配报名的活动不许显示成「可报名」');
      assert.equal(card!.enrolledNote, null, '也不许说「你已参与」—— 玩家没做过任何动作');
      ok('① 对照组:没配报名的活动照常发,玩家页也照旧');
    }

    // ── ② 配了报名、没点 → 一分不发,且要有信号 ──────────────────────────
    {
      const t = await mkTenant('noenroll');
      const u = await mkUser(t.id, 'u');
      const rule = await mkRule(t.id, depositSpec(true));
      const s = await fire(t.id, u.id, 'o1');
      assert.equal(await grantsOf(t.id, rule.id), 0, '没报名还发钱 = 这道闸等于没有');
      assert.equal(s.optInMissing, 1, '滤掉了必须计数,否则「没人报名」与「没人符合条件」在后台长得一样');

      const card = (await listPlayerPromotions(t.id, u.id)).find((p) => p.id === rule.id);
      assert.equal(card?.state, 'enrollable', '玩家页要显示成「可报名」,他才知道要点一下');
      ok('② 配了报名、没点 → 不发 + 计数 + 玩家页显示「可报名」');
    }

    // ── ③ 报名之后的充值 → 正常发 ────────────────────────────────────────
    {
      const t = await mkTenant('enrolled');
      const u = await mkUser(t.id, 'u');
      const rule = await mkRule(t.id, depositSpec(true));
      await enroll(prisma, { tenantId: t.id, userId: u.id, ruleId: rule.id });
      const s = await fire(t.id, u.id, 'o1');
      assert.equal(await grantsOf(t.id, rule.id), 1, '报了名还不发 = 玩家做对了每一步却拿不到钱');
      assert.equal(s.optInMissing, 0);

      const card = (await listPlayerPromotions(t.id, u.id)).find((p) => p.id === rule.id);
      assert.notEqual(card?.state, 'enrollable', '报过名之后不该再显示「可报名」');
      assert.match(String(card?.enrolledNote), /^你已于 \d+ 月 \d+ 日参与本活动$/,
        '报过名要看得出来,否则玩家会反复点');
      ok('③ 报名之后的充值正常发,卡片显示「你已于…参与」');
    }

    // ── ④ 先充值、后报名 → 那一笔不算(整个需求的核心)────────────────────
    {
      const t = await mkTenant('late');
      const u = await mkUser(t.id, 'u');
      const rule = await mkRule(t.id, depositSpec(true));

      // 充值发生在**报名之前**
      const early = new Date(Date.now() - 3600_000);
      await fire(t.id, u.id, 'o-early', early);
      assert.equal(await grantsOf(t.id, rule.id), 0, '报名前的充值不该发');

      await enroll(prisma, { tenantId: t.id, userId: u.id, ruleId: rule.id });

      // **补投同一笔**(同一个 orderId):报名之后重投,那笔充值的发生时刻仍在报名之前
      const s = await fire(t.id, u.id, 'o-early', early);
      assert.equal(await grantsOf(t.id, rule.id), 0,
        '「先充值、事后报名」也能拿的话,这道闸就没有意义了');
      assert.equal(s.optInMissing, 1);

      // 而报名**之后**的新充值要发 —— 没有这一条的话,一个「永远不发」的实现也能过上面那条
      await fire(t.id, u.id, 'o-after');
      assert.equal(await grantsOf(t.id, rule.id), 1, '报名之后的新充值必须发');
      ok('④ 先充值后报名:那一笔不算,而之后的新充值照发');
    }

    // ── ⑤ 重复点「参与」是幂等的,而且起算点不许往后推 ────────────────────
    {
      const t = await mkTenant('idem');
      const u = await mkUser(t.id, 'u');
      const rule = await mkRule(t.id, depositSpec(true));

      const first = await enroll(prisma, { tenantId: t.id, userId: u.id, ruleId: rule.id });
      assert.equal(first.created, true);
      const second = await enroll(prisma, { tenantId: t.id, userId: u.id, ruleId: rule.id });
      assert.equal(second.created, false, '第二次不该再建一行');
      assert.equal(second.enrolledAt.getTime(), first.enrolledAt.getTime(),
        '返回「这一次」的时刻的话,玩家每点一次按钮就把自己的起算点往后推一次');

      const rows = await prisma.promoEnrollment.count({ where: { tenantId: t.id, ruleId: rule.id } });
      assert.equal(rows, 1, '重复点必须只有一行');
      ok('⑤ 重复报名幂等:不报错、不多行、起算点不变');
    }

    // ── ⑥ 跨租户:按 id 直传也报不了别家的名 ─────────────────────────────
    {
      const a = await mkTenant('ta');
      const b = await mkTenant('tb');
      const ua = await mkUser(a.id, 'ua');
      const ruleB = await mkRule(b.id, depositSpec(true));

      await assert.rejects(
        () => enrollSelf({ tenantId: a.id, userId: ua.id, ruleId: ruleB.id }),
        (e: unknown) => e instanceof PromoOptInError,
        'A 租户的玩家拿着 B 租户的活动 id 也必须被拒',
      );
      assert.equal(await prisma.promoEnrollment.count({ where: { ruleId: ruleB.id } }), 0,
        '被拒了就不许留下任何行');

      // 对照:自家的活动报得了 —— 否则上面那条红的原因可能与租户无关
      const ruleA = await mkRule(a.id, depositSpec(true));
      const okRes = await enrollSelf({ tenantId: a.id, userId: ua.id, ruleId: ruleA.id });
      assert.equal(okRes.created, true, '自家活动必须报得了');
      ok('⑥ 跨租户拒绝,而自家活动照常报名');
    }

    // ── ⑦ 不要求报名的活动报不了名 ───────────────────────────────────────
    {
      const t = await mkTenant('nonoptin');
      const u = await mkUser(t.id, 'u');
      const rule = await mkRule(t.id, depositSpec(false));
      await assert.rejects(
        () => enrollSelf({ tenantId: t.id, userId: u.id, ruleId: rule.id }),
        (e: unknown) => e instanceof PromoOptInError,
        '给不要求报名的活动造报名行 = 运营以后加上 optIn 时这批人凭一个无意义的时间戳被当成早就报过名',
      );
      ok('⑦ 不要求报名的活动报不了名');
    }

    // ── ⑧ 周期结算:期中报名本期不算,本期之前报名的算 ─────────────────────
    {
      const t = await mkTenant('sweep');
      const early = await mkUser(t.id, 'early');   // 昨天之前就报了名
      const mid = await mkUser(t.id, 'mid');       // 刚报名(期中)
      const rule = await mkRule(t.id, cashbackSpec(true), true);

      // 所有时刻都从**同一个 now + 结算器同一个周期口径**推出来,不各自取 Date.now()。
      // 这里要验的是报名闸,不是周期边界(那个由 test/cashbackPeriods.test.ts 钉着)。
      const now = new Date();
      const period = previousPeriodTz('DAILY', now, tenantTzOffsetMin(t));
      const lossAt = new Date(period.start.getTime() + 12 * 3600_000);   // 上一期正中
      const earlyAt = new Date(period.start.getTime() - 24 * 3600_000);  // 期初前一天

      await loseAt(t.id, early.id, lossAt);
      await loseAt(t.id, mid.id, lossAt);

      // 期初之前报名 —— 本期要算
      await enroll(prisma, { tenantId: t.id, userId: early.id, ruleId: rule.id, at: earlyAt });
      // 此刻报名 —— 晚于期初(期中),本期不算
      await enroll(prisma, { tenantId: t.id, userId: mid.id, ruleId: rule.id, at: now });

      // 自检:夹具的前提先成立,失败才说得出根因。少了它,日期没落进结算窗口时
      // 红在下面「本期要发」那条,看起来像报名闸错拦(2026-09-14 就是这么被误读的)。
      assert.ok(now.getTime() > period.start.getTime(), `夹具自检:期中报名时刻必须晚于期初 ${period.start.toISOString()}`);
      const batch = await netLossPopulation(t.id, 'DAILY', now);
      assert.equal(batch.start.getTime(), period.start.getTime(),
        `夹具自检:夹具算的期初 ${period.start.toISOString()} 与结算器的 ${batch.start.toISOString()} 不一致 —— 是夹具日期口径问题,不是报名闸`);
      const pop = batch.candidates.map((c) => c.userId);
      assert.ok(pop.includes(early.id) && pop.includes(mid.id),
        `夹具自检:造的亏损(${lossAt.toISOString()})没落进结算那一期 [${batch.start.toISOString()}, ${batch.end.toISOString()}) —— 是夹具日期问题,不是报名闸`);

      const s = emptySweepExecSummary();
      await runSweepExecutorForTenant(t.id, now, s);

      const got = await prisma.rewardGrant.findMany({
        where: { tenantId: t.id, ruleId: rule.id }, select: { userId: true },
      });
      const ids = got.map((g) => g.userId);
      assert.ok(ids.includes(early.id), '本期开始前就报名的人,本期要发');
      assert.ok(!ids.includes(mid.id), '期中报名的人本期不算 —— 发了就是把口径改回去了');
      assert.equal(s.optInMissing, 1, '周期路径滤掉的也要计数,否则这侧的跳过完全没人看得见');
      ok('⑧ 周期结算:期中报名本期不算,本期前报名的照发');
    }

    // ── ⑨ 进度类:报名**之前**打的注一概不推进进度 ─────────────────────────
    // 这一组钉的是 PRD §3.3 那句「**推进进度也要过这道闸**」。只在发放那刻判的话,
    // 报名前打的注已经被算进达标了 —— 玩家一报名就立刻拿到奖励,而那正是这道闸要挡的事。
    // **只看「发没发钱」抓不到它**:还差一注没到目标时,钱本来就没发。所以这里直接看进度行。
    {
      const t = await mkTenant('prog');
      const u = await mkUser(t.id, 'u');
      const spec = { ...(challengeSpec({ kind: 'winStreak', games: ['dice'], target: 3, perUserMax: 1 }) as object), optIn: {} };
      const rule = await mkRule(t.id, spec as Record<string, unknown>);

      // 报名**之前**连中三次 —— 一次都不许推进
      const before = new Date(Date.now() - 3600_000);
      for (const r of ['b1', 'b2', 'b3']) await feed(betEv(t.id, u.id, r, before));
      assert.equal(await progressOf(t.id, rule.id, u.id), 0,
        '报名前打的注推进了进度 —— 玩家一报名就能立刻拿到奖励,这道闸等于没有');
      assert.equal(await grantsOf(t.id, rule.id), 0, '当然也不许发钱');

      await enroll(prisma, { tenantId: t.id, userId: u.id, ruleId: rule.id });

      // 报名**之后**连中三次 —— 必须推进并发出来。少了这条反向断言的话,
      // 一个「进度永远不推进」的实现也能过上面那条(纪律 ②⁶)。
      for (const r of ['a1', 'a2', 'a3']) await feed(betEv(t.id, u.id, r, new Date()));
      assert.equal(await grantsOf(t.id, rule.id), 1, '报名之后连中三次必须发');
      ok('⑨ 进度类:报名前的注不推进进度,报名后的正常累计并发放');
    }

    // ── ⑩ 后台「活动数据」抽屉里的报名情况 ────────────────────────────────
    // 运营唯一能看到「谁参与了这条活动」的地方。三条各自会各错各的:
    // null 与 0 分不开 · 人数错 · 「报了名还没拿到钱」算反。
    {
      const t = await mkTenant('stats');
      const a = await mkUser(t.id, 'a');   // 报名 + 拿到钱
      const b = await mkUser(t.id, 'b');   // 报名了但没充值 → 还没拿到钱
      const optInRule = await mkRule(t.id, depositSpec(true));
      const plainRule = await mkRule(t.id, depositSpec(false));

      await enroll(prisma, { tenantId: t.id, userId: a.id, ruleId: optInRule.id });
      await enroll(prisma, { tenantId: t.id, userId: b.id, ruleId: optInRule.id });
      await fire(t.id, a.id, 's-a');       // 只有 a 触发了发放

      const st = await promoRuleStats(t.id, optInRule.id);
      assert.ok(st?.optIn, '要求报名的活动必须有这一块');
      assert.equal(st!.optIn!.enrolled, 2, '报名人数');
      assert.equal(st!.optIn!.enrolledNotGranted, 1,
        '「报了名还没拿到钱」算错的话,运营会把「条件太紧」看成「没人来」(或者反过来)');
      assert.equal(st!.optIn!.recent.length, 2, '最近报名名单');
      assert.ok(st!.optIn!.recent.every((r) => r.username.length > 0), '名单要认得出是谁');

      // **反向**:不要求报名的活动整块必须是 null,不是「0 人」——
      // 渲染成 0 会让运营以为「这活动要报名但没人来」,而它压根不用报名。
      const plain = await promoRuleStats(t.id, plainRule.id);
      assert.equal(plain?.optIn, null, '不要求报名的活动不许有这一块');
      ok('⑩ 后台看得到谁参与了:人数 / 报了名还没拿到钱 / 最近名单,且不要求报名的活动整块为 null');
    }

    // ── ⑪ 过期活动(endsAt 已过、状态仍 ACTIVE)报不了名(2026-12-21,X14)──────
    // 没有任何进程会把过期活动自动改成 ENDED;玩家页早已下线这张卡,接口必须同样拒绝。
    // 截止后已报过名的人再点也拒绝,且**不动**他原来那一行(与运营点「结束」后再点同一处理)。
    {
      const t = await mkTenant('expired');
      const fresh = await mkUser(t.id, 'fresh');   // 截止后第一次来报
      const early = await mkUser(t.id, 'early');   // 截止前就报过名
      const spec = { ...depositSpec(true), window: { startsAt: null, endsAt: new Date(Date.now() + 60 * 60_000).toISOString() } };
      const rule = await mkRule(t.id, spec);
      const first = await enrollSelf({ tenantId: t.id, userId: early.id, ruleId: rule.id });
      assert.equal(first.created, true, '对照:截止前必须报得了 —— 否则下面的拒绝可能与截止无关');

      // 运营把结束时间改到一小时前,状态仍是 ACTIVE(真实形态:到点了没人切状态)
      const ended = { ...spec, window: { startsAt: null, endsAt: new Date(Date.now() - 60 * 60_000).toISOString() } };
      await prisma.promoRule.update({ where: { id: rule.id }, data: { spec: ended, contentHash: contentHashOf(ended) } });
      assert.equal((await prisma.promoRule.findUniqueOrThrow({ where: { id: rule.id } })).status, 'ACTIVE');
      const list = await listPlayerPromotions(t.id, fresh.id);
      assert.equal(list.some((p) => p.id === rule.id), false, '玩家页此刻已下线这张卡(接口与它同一份判定)');

      await assert.rejects(
        () => enrollSelf({ tenantId: t.id, userId: fresh.id, ruleId: rule.id }),
        (e: unknown) => e instanceof PromoOptInError && e.message === '活动已结束,不能再参与',
        '过期活动还能报名:endsAt 已过、状态仍 ACTIVE,enrollSelf 没有拒绝',
      );
      assert.equal(await prisma.promoEnrollment.count({ where: { tenantId: t.id, userId: fresh.id } }), 0,
        '被拒了就不许留下任何行');

      await assert.rejects(
        () => enrollSelf({ tenantId: t.id, userId: early.id, ruleId: rule.id }),
        (e: unknown) => e instanceof PromoOptInError && e.message === '活动已结束,不能再参与',
        '截止后已报过名的人再点也要拒绝(不走幂等返回 200)',
      );
      const kept = await prisma.promoEnrollment.findMany({ where: { tenantId: t.id, userId: early.id } });
      assert.equal(kept.length, 1, '拒绝不许删掉他原来那一行');
      assert.equal(kept[0].enrolledAt.getTime(), first.enrolledAt.getTime(), '原来那一行的报名时刻不许被改');
      ok('⑪ 过期活动(仍 ACTIVE)报不了名;截止前报过名的人再点也拒,原报名行不动');
    }

    console.log(`\n报名制 E2E:${passed} 组全绿`);
  } finally {
    // 收尾挂在「跑完」上,不是「跑绿」上 —— 挂在绿上的话,一次失败就把整批夹具永久留下,
    // 而下一轮的红出现在别人身上。
    for (const id of created) await cleanup(id).catch(() => { /* 夹具已被前面的用例删掉 */ });
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
