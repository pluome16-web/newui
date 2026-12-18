// 活动页净亏基数「收成单人作用域」的等价性用例(betting_test 专用)。
// 批六第二段第一件(2026-08-25 架构复评)。
//
// ── 这条用例守的是什么 ────────────────────────────────────────────────────
// 改动把玩家活动页的净亏基数从「全租户聚合再取自己那一行」收成「只算自己」。
// 唯一的真风险是**口径漂移**:玩家在活动页看到的预估返现,与结算时真发的数不一样 ——
// 而两边代码单看都对,只有把两条路径喂同一批数据、比对同一个数才看得见。
// 本项目对此有明确纪律:口径只许有一份(所以实现是同一个函数加一个过滤,不是另写)。
//
// 夹具刻意造了**能区分"过滤加错地方"的形状**:
//   · 三个数据源都有(自研 / 三方 / 六合彩)—— 漏改一处,该源的数就会不同;
//   · 窗口外与非计入状态的行 —— 过滤条件被带偏时会混进来;
//   · **另一个玩家**也有流水 —— 单人作用域漏了 userId 就会把他的钱算进来。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-basis-scope.ts

import { prisma } from '../src/lib/prisma';
import { netLossByUser } from '../src/lib/cashback';
import { tenantDayKey } from '../src/lib/cashbackPeriods';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

const inWin = new Date(Date.now() - 24 * 3_600_000);   // 窗口内
const outWin = new Date(Date.now() - 30 * 24 * 3_600_000); // 窗口外

async function main() {
  const slug = `e2e-basis-${Date.now()}`;
  const tenant = await prisma.tenant.create({ data: { slug, name: 'Basis Scope', config: {} } });
  const me = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-me`, passwordHash: 'x'.repeat(60) } });
  const other = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-other`, passwordHash: 'x'.repeat(60) } });
  // 第三个玩家专供 ⑤(净亏扣减)—— 挂在 me 身上会把 ①~④ 的手算值全改掉。
  const ded = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-ded`, passwordHash: 'x'.repeat(60) } });

  try {
    const mkRound = (userId: string, bet: bigint, payout: bigint, at: Date, status: 'SETTLED' | 'VOID' = 'SETTLED') =>
      prisma.gameRound.create({ data: {
        tenantId: tenant.id, userId, game: 'dice', currency: 'USD', betAmount: bet, payoutAmount: payout,
        status, serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, params: {}, result: {}, createdAt: at,
      } });

    // 我:自研 净亏 3000-1000=2000 · 三方 押注侧(BET 5000 − REFUND 1000)− 派彩侧(WIN 500)= 3500
    //     · 六合彩 2000-0=2000,合计 7500。另加窗口外一笔(不许计入)。
    await mkRound(me.id, 3_000n, 1_000n, inWin);
    await mkRound(me.id, 9_999n, 0n, outWin); // 窗口外
    await prisma.providerTransaction.createMany({ data: [
      { provider: 'e2e', tenantId: tenant.id, userId: me.id, type: 'BET', txRef: `${slug}-b`, amount: 5_000n, currency: 'USD', gameCode: 'x', createdAt: inWin },
      { provider: 'e2e', tenantId: tenant.id, userId: me.id, type: 'WIN', txRef: `${slug}-w`, amount: 500n, currency: 'USD', gameCode: 'x', createdAt: inWin },
      // ⚠️ **REFUND 现在是计入的**(2026-09 起,口径单源 `src/lib/providerTxnNet.ts`):
      // 它从**押注侧**减 —— 退还本金 = 这一注不算数了。本行原来写着「非 BET/WIN,不计」、
      // 金额 7777(比那一注 5000 还大),两处都是按旧口径写的:旧实现只认 BET/WIN,
      // 别的类型直接跳过。改成口径表之后这条 E2E 的手算值就不再成立 —— 而它**在哪台机器上都红**,
      // 只是从 2026-09-01 起 CI 一直没跑到这里,没人看见(2026-09-10 复现时是第五个红点)。
      // 现在给一笔**说得通的部分退款**(押 5000、退 1000),口径表里六种类型如今没有一种是「不计」的。
      { provider: 'e2e', tenantId: tenant.id, userId: me.id, type: 'REFUND', txRef: `${slug}-r`, amount: 1_000n, currency: 'USD', gameCode: 'x', createdAt: inWin },
    ] });
    const draw = await prisma.lotteryDraw.create({ data: { tenantId: tenant.id, issue: '2099-9', closeAt: inWin, status: 'SETTLED' } });
    await prisma.lotteryBet.createMany({ data: [
      { tenantId: tenant.id, userId: me.id, drawId: draw.id, play: 'tema', option: '01', oddsMilli: 40_000, amountCents: 2_000n, payoutCents: 0n, status: 'LOST', settledAt: inWin, createdAt: inWin },
      { tenantId: tenant.id, userId: me.id, drawId: draw.id, play: 'tema', option: '02', oddsMilli: 40_000, amountCents: 1_111n, payoutCents: 0n, status: 'CANCELED', settledAt: inWin, createdAt: inWin }, // 撤单不计
    ] });
    // 另一个玩家在**三个源里都要有流水** —— 只给他自研注单的话,漏掉
    // 六合彩/三方那两处的 userId 过滤根本测不出来(第一版夹具就是这样,
    // 证伪时不红才发现:用例没走到那一行,不是守卫多余 —— 纪律 ②‴)。
    await mkRound(other.id, 50_000n, 0n, inWin);
    await prisma.providerTransaction.create({ data: { provider: 'e2e', tenantId: tenant.id, userId: other.id, type: 'BET', txRef: `${slug}-ob`, amount: 33_000n, currency: 'USD', gameCode: 'x', createdAt: inWin } });
    await prisma.lotteryBet.create({ data: { tenantId: tenant.id, userId: other.id, drawId: draw.id, play: 'tema', option: '03', oddsMilli: 40_000, amountCents: 22_000n, payoutCents: 0n, status: 'LOST', settledAt: inWin, createdAt: inWin } });

    const start = new Date(Date.now() - 7 * 24 * 3_600_000);
    const now = new Date();
    // 三方那一项 = 押注侧 (BET − REFUND) − 派彩侧 (WIN − WINBACK),口径单源 `providerTxnNet`。
    const EXPECT_ME = 2_000n + 3_500n + 2_000n; // 7500

    // ── ① 全租户口径(后台榜单/试算/人群门槛走的那条)────────────────────
    const all = await netLossByUser(tenant.id, start, now);
    check('①全租户口径:我的净亏 = 手算值', all.get(me.id) === EXPECT_ME, `${all.get(me.id)} vs ${EXPECT_ME}`);
    check('①全租户口径:另一个玩家也在结果里(三源合计)', all.get(other.id) === 50_000n + 33_000n + 22_000n, `${all.get(other.id)}`);

    // ── ② 单人口径(活动页走的那条)必须与全租户口径**逐分一致** ──────────
    const mine = await netLossByUser(tenant.id, start, now, { userId: me.id });
    check('②单人口径与全租户口径逐分一致(口径没有漂)', mine.get(me.id) === all.get(me.id), `${mine.get(me.id)} vs ${all.get(me.id)}`);
    check('②单人口径**不含**别人的流水(userId 过滤真的加上了)', !mine.has(other.id), `含 ${mine.size} 人`);
    check('②单人口径结果里只有一个人', mine.size === 1, `${mine.size}`);

    // ── ⑤ 净亏扣减:已领取返水 + 已发未作废的活动奖金(2026-09-18,PRD §3.4)──
    //
    // 夹具刻意造了**能区分"取错列 / 按错时间维度"的形状**,每条各证一件事:
    //   · 返水 A:计提 9999 而只领了 1200 —— 扣计提的话数会大 8799(罚玩家手慢);
    //   · 返水 B:**补结行**,归属日在窗口内、**到账在窗口之后**(日结跑在窗口关闭之后
    //     是常态)—— 按到账日取数会整条漏掉;
    //   · 返水 C:归属日在窗口**外**、到账在窗口内 —— 按到账日取数会把它错扣进来;
    //   · 奖金 D/F:活动发的现金 + 活动发的锁定奖金(ACTIVE),都要扣;
    //   · 奖金 E:人工调额(ruleId 为空)—— 不是活动奖金,不许扣;
    //   · 奖金 G:活动发的但已 CANCELLED —— 玩家一分钱没拿到,扣了就是凭空算小他的亏损。
    const TZ = 480; // 租户 config 为空 → 默认 UTC+8
    const dayOf = (d: Date) => tenantDayKey(d, TZ);
    const afterWindow = new Date(Date.now() + 2 * 3_600_000); // 窗口(end=now)关闭之后才到账
    await mkRound(ded.id, 10_000n, 0n, inWin); // 毛净亏 10000
    await prisma.rebateSettlement.createMany({ data: [
      { tenantId: tenant.id, userId: ded.id, dateKey: dayOf(inWin), groupKey: 'g1', groupName: 'G1', mode: 'realtime', turnoverCents: 0n, rebateCents: 9_999n, claimedCents: 1_200n, createdAt: inWin },
      { tenantId: tenant.id, userId: ded.id, dateKey: dayOf(inWin), groupKey: 'g2', groupName: 'G2', mode: 'daily', turnoverCents: 0n, rebateCents: 300n, claimedCents: 300n, createdAt: afterWindow },
      { tenantId: tenant.id, userId: ded.id, dateKey: dayOf(outWin), groupKey: 'g3', groupName: 'G3', mode: 'daily', turnoverCents: 0n, rebateCents: 400n, claimedCents: 400n, createdAt: inWin },
    ] });
    await prisma.rewardGrant.createMany({ data: [
      { tenantId: tenant.id, userId: ded.id, idempotencyKey: `${slug}-d`, primitive: 'creditCash.grant', amountCents: 800n, currency: 'USD', sourceType: 'promo', ruleId: `${slug}-rule`, createdAt: inWin },
      { tenantId: tenant.id, userId: ded.id, idempotencyKey: `${slug}-e`, primitive: 'creditCash.grant', amountCents: 500n, currency: 'USD', sourceType: 'manual', ruleId: null, createdAt: inWin },
    ] });
    await prisma.bonusGrant.createMany({ data: [
      { tenantId: tenant.id, userId: ded.id, currency: 'USD', amountCents: 700n, wageringRequiredCents: 7_000n, status: 'ACTIVE', sourceType: 'promo', ruleId: `${slug}-rule`, expiresAt: afterWindow, createdAt: inWin },
      { tenantId: tenant.id, userId: ded.id, currency: 'USD', amountCents: 600n, wageringRequiredCents: 6_000n, status: 'CANCELLED', sourceType: 'promo', ruleId: `${slug}-rule`, expiresAt: afterWindow, createdAt: inWin },
    ] });

    const withDed = await netLossByUser(tenant.id, start, now);
    const dedOne = await netLossByUser(tenant.id, start, now, { userId: ded.id });
    // 10000 − (1200 + 300) − (800 + 700) = 7000
    const EXPECT_DED = 10_000n - 1_500n - 1_500n;
    check('⑤扣减后的净亏 = 毛额 − 已领取返水 − 已发未作废的活动奖金',
      withDed.get(ded.id) === EXPECT_DED, `${withDed.get(ded.id)} vs ${EXPECT_DED}`);
    check('⑤单人口径与全租户口径在扣减上也逐分一致',
      dedOne.get(ded.id) === withDed.get(ded.id), `${dedOne.get(ded.id)} vs ${withDed.get(ded.id)}`);
    check('⑤扣的是**已领取**不是计提(扣计提会多扣 8799)',
      withDed.get(ded.id) !== EXPECT_DED - 8_799n, `${withDed.get(ded.id)}`);
    check('⑤**补结行**按归属日算进来了(它到账在窗口之后,按到账日会整条漏掉)',
      withDed.get(ded.id) === EXPECT_DED, `少扣 300 就是漏了补结行:${withDed.get(ded.id)}`);
    check('⑤归属日在窗口外的那行**没有**被算进来(按到账日会错扣 400)',
      withDed.get(ded.id) !== EXPECT_DED - 400n, `${withDed.get(ded.id)}`);
    check('⑤**没有**扣掉人工调额那 500(ruleId 为空的不是活动奖金)',
      withDed.get(ded.id) !== EXPECT_DED - 500n, `${withDed.get(ded.id)}`);
    check('⑤**没有**扣掉已作废的那 600(玩家一分钱没拿到)',
      withDed.get(ded.id) !== EXPECT_DED - 600n, `${withDed.get(ded.id)}`);
    // 别的玩家不受影响 —— 扣减的 userId 过滤没加错地方。
    check('⑤扣减只落在他自己身上(me 的净亏一分没变)', withDed.get(me.id) === EXPECT_ME, `${withDed.get(me.id)}`);

    // ── ③ 三个源逐个证明过滤没加错地方 ──────────────────────────────────
    // 删掉一个源的数据,两条口径都要同步变化 —— 只有一条变说明过滤加在了错的地方。
    await prisma.lotteryBet.deleteMany({ where: { tenantId: tenant.id } });
    const allNoLottery = await netLossByUser(tenant.id, start, now);
    const mineNoLottery = await netLossByUser(tenant.id, start, now, { userId: me.id });
    check('③去掉六合彩源:两条口径同步下降 2000(我的那部分)',
      allNoLottery.get(me.id) === EXPECT_ME - 2_000n && mineNoLottery.get(me.id) === EXPECT_ME - 2_000n,
      `全租户 ${allNoLottery.get(me.id)} / 单人 ${mineNoLottery.get(me.id)}`);

    await prisma.providerTransaction.deleteMany({ where: { tenantId: tenant.id } });
    const allOnlyRounds = await netLossByUser(tenant.id, start, now);
    const mineOnlyRounds = await netLossByUser(tenant.id, start, now, { userId: me.id });
    check('③去掉三方源:两条口径同步降到只剩自研 2000',
      allOnlyRounds.get(me.id) === 2_000n && mineOnlyRounds.get(me.id) === 2_000n,
      `全租户 ${allOnlyRounds.get(me.id)} / 单人 ${mineOnlyRounds.get(me.id)}`);

    // ── ④ 没有流水的玩家:两条口径都不该报错,都返回"查不到" ───────────────
    const empty = await netLossByUser(tenant.id, start, now, { userId: other.id });
    check('④另一个玩家的单人口径也只含他自己', empty.get(other.id) === 50_000n && empty.size === 1, `${empty.get(other.id)} / ${empty.size} 人`);
  } finally {
    await prisma.rebateSettlement.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.rewardGrant.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.bonusGrant.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.lotteryBet.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.lotteryDraw.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.providerTransaction.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.gameRound.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.delete({ where: { id: tenant.id } });
  }
  console.log(failedCount ? `\n净亏基数作用域 E2E:${failedCount} 条失败\n` : '\n净亏基数作用域 E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
