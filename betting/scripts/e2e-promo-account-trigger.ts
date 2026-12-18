// 账户类触发(注册 / 当日首次登录 / 绑定收款地址)E2E —— 积木台批 4。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-account-trigger.ts
//
// ── 这个脚本证明的是「接线」,不是「判定」 ──────────────────────────────────
// 判定层的断言在单测里(`test/promoAccountTrigger.test.ts` 喂纯函数跑)。这里证明的是
// 另外三件只有真库能证明的事(纪律 ②⁗:纯函数守卫不覆盖接线):
//   ① **锚真的挡得住 / 放得过** —— 注册与绑定是终身键(第二次不发),
//      登录的键里带日期(**今天不发第二笔、明天照发**)。
//      给终身键的形态是玩家第二天领不到且零报错,而单测只能证明字符串不一样。
//   ② **补漏真的接上了** —— 源表有行、事件缺失时补得出来;而**注册基线那一行不许被补成登录**
//      (注册不是登录:补了的话新注册玩家会白拿一笔「当日首次登录」,
//       行为分析里「注册后再登录」那一档还会变成 100%)。
//   ③ **「先充一笔」真的挡在提现那条路上** —— 义务与发钱同事务落库,
//      `assertWithdrawalLimits` 读得到它,玩家充了值之后它自己让开。
//
// 共享库口径:人群一律由本脚本自建租户圈定;补漏用**本脚本专属的历史时间窗**
// (2003-01-01 ~ 2003-01-05;e2e-backfill 占 2001、e2e-lottery 占 2002,三段不相交)。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { _clearPromoRuleCacheForTest } from '../src/lib/promoRuleCache';
import { emitBackfillSweep } from '../src/lib/promoBackfill';
import { evaluateHolds, sweepHolds } from '../src/lib/promoWithdrawalHolds';
import { assertWithdrawalLimits } from '../src/lib/withdrawals';
import type { DispatchEvent } from '../src/lib/promoDispatch';
import type { Tenant } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

/** 本脚本专属的历史窗口。**不许与别的 E2E 相交** —— 补漏按时间窗扫全租户。 */
const WIN_FROM = new Date('2003-01-01T00:00:00.000Z');
const WIN_TO = new Date('2003-01-02T00:00:00.000Z');

/** 活动起点。账户类触发**必须**设开始时间(zod 拒),所以这里给一个早于窗口的值。 */
const STARTS_AT = '2002-01-01T00:00:00.000Z';

function buildSpec(event: string, withdrawal: Record<string, unknown> | null) {
  return {
    trigger: { kind: 'event', event },
    window: { startsAt: STARTS_AT, endsAt: null },
    conditions: [],
    // 账户类没有金额基数,所以只能是固定金额(别的公式的基数字段不属于这三型,zod 拒)。
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'fixed', amountCents: '1000' },
      // 打码基数只能 BONUS —— 没有充值上下文,别的基数会算出 0 打码。
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
    ...(withdrawal ? { withdrawal } : {}),
  };
}

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({
    data: { slug: `acct-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'AccountTrigger', config: {} },
  });
  created.push(t.id);
  const u = await prisma.user.create({
    data: { tenantId: t.id, username: `acct-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60) },
  });
  return { t, u };
}

async function mkRule(tenantId: string, event: string, withdrawal: Record<string, unknown> | null, name: string) {
  const spec = buildSpec(event, withdrawal);
  const rule = await prisma.promoRule.create({
    data: {
      tenantId, spec: spec as object, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(spec),
      source: 'OPERATOR', status: 'ACTIVE', priority: 100, minEventVersion: 1,
      displayName: name, visible: false,
    },
  });
  await prisma.rewardBudget.upsert({
    where: { tenantId_scopeKey_currency: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD' } },
    create: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n },
    update: { budgetCents: null },
  });
  _clearPromoRuleCacheForTest();
  return rule;
}

/** 造一条投递事件。**`occurredAt` 一律显式传** —— 幂等键里的日期按它算,
 *  而 CI 里数据库的钟与应用进程的钟不是同一个,让它落默认值会让「昨天/今天」随机漂。 */
const evOf = (
  tenantId: string, userId: string, type: string, id: string,
  payload: Record<string, unknown>, occurredAt: Date,
): DispatchEvent => ({
  id, tenantId, userId, type: type as DispatchEvent['type'], version: 1, payload, occurredAt,
});

async function fire(ev: DispatchEvent) {
  const s = emptyExecSummary();
  await runExecutorForEvent(ev, s);
  return s;
}

const grantCount = (tenantId: string, userId: string) =>
  prisma.rewardGrant.count({ where: { tenantId, userId } });

/** 直接拿 `assertWithdrawalLimits` 判 —— 玩家侧提现的判定都在它里面。 */
async function withdrawBlockedBy(tenant: Tenant, userId: string): Promise<string | null> {
  try {
    // `family` / `address` 传 null:这条用例验的是活动出款条件,这一笔没有链上收款地址,
    // 新地址冷静期整段不判(2026-09-20 T53 起这两个参数是必填的,传 null 是一个显式决定)。
    await assertWithdrawalLimits({ tenant, userId, amountCents: 1_000n, family: null, address: null });
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

async function cleanup(tenantId: string) {
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.promoWithdrawalHold.deleteMany({ where: { tenantId } });
  await prisma.withdrawalAddress.deleteMany({ where: { tenantId } });
  await prisma.loginEvent.deleteMany({ where: { tenantId } });
  await prisma.depositOrder.deleteMany({ where: { tenantId } });
  await prisma.transaction.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function main() {
  try {
    // ── ① 注册送:发一笔;同一个人再来一条事件不再发(终身锚)──────────────────
    {
      const { t, u } = await mkTenant('reg');
      await mkRule(t.id, 'user.registered', null, '注册送体验金');
      const at = new Date('2003-01-01T04:00:00.000Z');
      const s1 = await fire(evOf(t.id, u.id, 'user.registered', 'ev-reg-1', { referred: false }, at));
      assert.equal(s1.granted, 1, '注册事件没发出奖金 —— 下面几条都会空转');
      // **补漏会重投同一件事**(事件行 id 不同),锚必须扛得住 —— 所以第二条用不同的 id。
      const s2 = await fire(evOf(t.id, u.id, 'user.registered', 'ev-reg-2', { referred: false, backfill: true }, at));
      assert.equal(s2.granted, 0, '同一个人第二条注册事件又发了一笔 —— 锚不是终身键');
      assert.equal(await grantCount(t.id, u.id), 1, '注册送发出了不止一笔');
      ok('① 注册送:发一笔;重投同一件事不再发(锚 = reg:{userId},终身)');
    }

    // ── ② 当日首次登录:同一天只发一笔,**次日照发** ────────────────────────────
    //
    // **这一条是本批最容易写错的那个点**:锚里不带日期的话,第二天那笔会被
    // `RewardGrant @@unique(tenantId, idempotencyKey)` 直接拒掉 —— 玩家领不到且零报错。
    // 两天的时刻都按**租户本地日**取(默认 UTC+8):
    //   04:00Z = 本地 1 月 1 日 12:00 · 10:00Z = 本地 1 月 1 日 18:00(同一天)
    //   次日 04:00Z = 本地 1 月 2 日 12:00
    {
      const { t, u } = await mkTenant('login');
      await mkRule(t.id, 'user.login', null, '每日登录礼');
      const d1a = new Date('2003-01-01T04:00:00.000Z');
      const d1b = new Date('2003-01-01T10:00:00.000Z');
      const d2 = new Date('2003-01-02T04:00:00.000Z');
      assert.equal((await fire(evOf(t.id, u.id, 'user.login', 'ev-l1', { twoFactor: false }, d1a))).granted, 1,
        '当天第一次登录没发 —— 下面两条都会空转');
      assert.equal((await fire(evOf(t.id, u.id, 'user.login', 'ev-l2', { twoFactor: false }, d1b))).granted, 0,
        '同一天第二次登录又发了一笔 —— 「当日首次」没有成立');
      assert.equal((await fire(evOf(t.id, u.id, 'user.login', 'ev-l3', { twoFactor: false }, d2))).granted, 1,
        '**第二天没发** —— 幂等键里没带日期,玩家从第二天起永远领不到且零报错');
      assert.equal(await grantCount(t.id, u.id), 2, '两天应当恰好两笔');
      ok('② 当日首次登录:同一天只发一笔,次日照发(锚 = login:{userId}:{租户本地日})');
    }

    // ── ③ 绑定送 + 「先充一笔」:义务与发钱同事务,且真的挡在提现路上 ────────────
    {
      const { t, u } = await mkTenant('bind');
      await mkRule(t.id, 'wallet.bound', { depositFirst: {} }, '绑定收款地址礼');
      const at = new Date('2003-01-01T04:00:00.000Z');
      const s = await fire(evOf(t.id, u.id, 'wallet.bound', 'ev-b1', { addressId: 'wa-1', family: 'TRON' }, at));
      assert.equal(s.granted, 1, '绑定事件没发出奖金');
      const holds = await prisma.promoWithdrawalHold.findMany({ where: { tenantId: t.id, userId: u.id } });
      assert.equal(holds.length, 1, '出款义务没有与发钱同事务落库');
      assert.equal(holds[0].kind, 'depositFirst');
      assert.equal(holds[0].status, 'OPEN');

      const blocked = await withdrawBlockedBy(t, u.id);
      assert.ok(blocked, '**没充过值的玩家提得出来** —— 义务建了,但没接在提现那条路上');
      assert.match(blocked!, /充值/, '拒绝话术要说得出「下一步做什么」');
      assert.match(blocked!, /绑定收款地址礼/, '拒绝话术要说清是哪条活动带来的');

      // 玩家真的充了一笔 → **判定按现值现算**,不依赖有没有人跑过清理任务
      await prisma.depositOrder.create({
        data: {
          tenantId: t.id, userId: u.id, method: 'CRYPTO', channel: 'e2e-acct', requestedCurrency: 'USDT',
          requestedAmount: '10', creditedUsdCents: 1_000n, status: 'CREDITED', creditedAt: at, network: 'TRON',
        },
      });
      assert.equal(await withdrawBlockedBy(t, u.id), null,
        '充过值之后还在挡 —— 判定读的不是「他现在充过没有」');
      const ev2 = await evaluateHolds({ tenantId: t.id, userId: u.id, tzOffsetMin: 480 });
      assert.equal(ev2.blockMessage, null);

      // 清理任务只让界面干净,不影响放不放行 —— 跑一次,那一行应当落成终态
      await sweepHolds(new Date());
      const after = await prisma.promoWithdrawalHold.findFirstOrThrow({ where: { id: holds[0].id } });
      assert.equal(after.status, 'CLEARED', '清理任务没有把已满足的「先充一笔」落成终态');
      ok('③ 绑定送 + 先充一笔:义务与发钱同事务、真的挡住提现、充了值自己让开');
    }

    // ── ④ 补漏:源表有行、事件缺失 → 补齐;**注册基线那一行不许被补成登录** ────────
    {
      const { t } = await mkTenant('backfill');
      // 窗口所有权:补漏按时间窗扫**全租户**,窗口里混进别人的行会让下面的计数不再只属于本脚本。
      for (const [label, n] of [
        ['User', await prisma.user.count({ where: { createdAt: { gte: WIN_FROM, lt: WIN_TO }, tenantId: { not: t.id } } })],
        ['LoginEvent', await prisma.loginEvent.count({ where: { createdAt: { gte: WIN_FROM, lt: WIN_TO }, tenantId: { not: t.id } } })],
        ['WithdrawalAddress', await prisma.withdrawalAddress.count({ where: { createdAt: { gte: WIN_FROM, lt: WIN_TO }, tenantId: { not: t.id } } })],
      ] as Array<[string, number]>) {
        assert.equal(n, 0, `前置:${WIN_FROM.toISOString()} 起的窗口里有 ${n} 行别的租户的 ${label} —— 共享库上有人占了这段窗口`);
      }

      // **所有时间都显式给**:CI 里数据库的钟与应用进程的钟不是同一个,
      // 落默认值的行会随机落在窗口外,而失败长得像「补漏坏了」。
      const gapUser = await prisma.user.create({
        data: {
          tenantId: t.id, username: `acct-bf-${Date.now()}`, passwordHash: 'x'.repeat(60),
          createdAt: new Date('2003-01-01T02:00:00.000Z'),
        },
      });
      // 登录基线的那个玩家:**注册时间放在窗口之外**,这样他只可能因为 LoginEvent 被补,
      // 下面那条「基线不许被补成登录」才是在验真东西。
      const baseUser = await prisma.user.create({
        data: {
          tenantId: t.id, username: `acct-bf2-${Date.now()}`, passwordHash: 'x'.repeat(60),
          createdAt: new Date('2002-06-01T00:00:00.000Z'),
        },
      });
      await prisma.loginEvent.create({
        data: {
          tenantId: t.id, userId: gapUser.id, deviceHash: 'h', deviceLabel: 'E2E',
          baseline: false, createdAt: new Date('2003-01-01T03:00:00.000Z'),
        },
      });
      await prisma.loginEvent.create({
        data: {
          tenantId: t.id, userId: baseUser.id, deviceHash: 'h', deviceLabel: 'E2E',
          baseline: true, createdAt: new Date('2003-01-01T05:00:00.000Z'),
        },
      });
      const addr = await prisma.withdrawalAddress.create({
        data: {
          tenantId: t.id, userId: gapUser.id, family: 'TRON', address: `TE2E${Date.now()}`,
          createdAt: new Date('2003-01-01T06:00:00.000Z'),
        },
      });

      // 把游标钉在窗口起点,再用窗口终点当 `now` —— 扫的正是这一段历史。
      await prisma.systemState.upsert({
        where: { key: 'promo-backfill:emit-cursor' },
        create: { key: 'promo-backfill:emit-cursor', value: WIN_FROM.toISOString() },
        update: { value: WIN_FROM.toISOString() },
      });
      const s1 = await emitBackfillSweep(WIN_TO, 0);
      assert.equal(s1.gaps['user.registered'], 1, '「注册了但没有事件行」的人没被补上');
      assert.equal(s1.gaps['wallet.bound'], 1, '「绑了地址但没有事件行」的没被补上');
      assert.equal(s1.gaps['user.login'], 1,
        '登录补漏的条数不对 —— 应当恰好 1(真登录那一行补,注册基线那一行不补)');

      const reg = await prisma.analyticsEvent.findFirstOrThrow({
        where: { tenantId: t.id, type: 'user.registered' },
      });
      assert.equal(reg.userId, gapUser.id);
      assert.equal((reg.payload as Record<string, unknown>).backfill, true, '补漏事件要带标记');
      assert.equal(reg.occurredAt.getTime(), new Date('2003-01-01T02:00:00.000Z').getTime(),
        'occurredAt 必须是源行的业务时间,不是补漏时刻');

      const bound = await prisma.analyticsEvent.findFirstOrThrow({ where: { tenantId: t.id, type: 'wallet.bound' } });
      assert.equal((bound.payload as Record<string, unknown>).addressId, addr.id, 'anti-join 的关联键没落进载荷');
      assert.equal((bound.payload as Record<string, unknown>).family, 'TRON');

      const logins = await prisma.analyticsEvent.findMany({ where: { tenantId: t.id, type: 'user.login' } });
      assert.equal(logins.length, 1, '登录事件补出了不止一条');
      assert.equal(logins[0].userId, gapUser.id,
        '**注册基线那一行被补成了登录事件** —— 注册不是登录:新注册的玩家会白拿一笔「当日首次登录」,'
        + '而行为分析里「注册后再登录」那一档会变成 100%');

      // 幂等:同一段窗口再扫一遍,一条都不该再补(anti-join 的全部意义)
      await prisma.systemState.update({
        where: { key: 'promo-backfill:emit-cursor' },
        data: { value: WIN_FROM.toISOString() },
      });
      const s2 = await emitBackfillSweep(WIN_TO, 0);
      assert.equal(s2.gaps['user.registered'], 0, '重扫又补了一条注册事件 —— anti-join 没生效');
      assert.equal(s2.gaps['user.login'], 0, '重扫又补了一条登录事件');
      assert.equal(s2.gaps['wallet.bound'], 0, '重扫又补了一条绑定事件');
      ok('④ 补漏:三型各补齐一条、带 backfill 标记与源行时间;注册基线不被补成登录;重扫幂等');
    }

    console.log(`\n✅ 账户类触发 E2E 通过(${passed} 组)`);
  } finally {
    // 收尾挂在「跑完」上而不是「跑绿」上 —— 挂在绿上的话,一次失败就把夹具永久留在共享库里。
    for (const id of created) {
      try { await cleanup(id); } catch { /* 逐个清,别让一个失败带走其余 */ }
    }
    try {
      await prisma.systemState.deleteMany({ where: { key: 'promo-backfill:emit-cursor' } });
    } catch { /* 同上 */ }
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
