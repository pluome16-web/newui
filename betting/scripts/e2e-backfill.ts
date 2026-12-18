// L2 补漏 ×2 E2E(P5/#166)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-backfill.ts
//
// 验收对应 PRD §4 阶段 1 两条:「人为使 emit 失败 → emit-backfill 补齐且不重复」
// 「人为使 dispatch 失败 → dispatch-backfill 补齐且不重复」。
// 制造缺口的方式:直接写源表行(不 emit)= 模拟 #163 之前的旧路径/极端 bug;
// 直接删投递行 = 模拟 fan-out 丢失。graceMs 传 0 让窗口即时可见。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { AnalyticsEvents, emitForBackfill } from '../src/lib/analyticsEvents';
import { emitBackfillSweep, dispatchBackfillSweep, backfillSubscriberFrom } from '../src/lib/promoBackfill';
import { Prisma } from '@prisma/client';
import { dispatchPendingBatch, listSubscribers, _registerUnsafeForTest, _clearRegistryForTest, type Subscriber } from '../src/lib/promoDispatch';
import { FAN_OUT_SAMPLES, LOTTERY_PER_BET_SQL, fanOutExclusionSql, isLotteryPerBetEvent } from '../src/lib/dispatchFanOutSpec';
import { ensurePromoSubscribers } from '../src/lib/promoSubscribers';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

async function main() {
  // 注册表隔离:先跑一次真注册(把幂等标志置上),再清空 —— 之后 emit 路径里的
  // ensurePromoSubscribers() 会短路,不会把四个真订阅者塞回来污染本脚本的 fan-out 计数。
  ensurePromoSubscribers();
  // 清空之前先留一份真订阅者:⑥–⑧ 要用它们**真实的声明**(收不收彩票逐注事件)去喂补漏与深回填。
  const realSubs = listSubscribers();
  _clearRegistryForTest();
  // ⚠️ 此处原有一行 `eventDispatch.deleteMany({})`(清全库投递行,好让批投递的计数只反映本脚本造的行)。
  // betting_test 是多个会话同时在用的共享库,2026-09-18 它把并行压测的投递行清掉了
  // (战役「六合彩结算吞吐」L-141)。现在:批投递圈在自建租户里(`drain`),
  // ④⑤ 的补漏 / 深回填落在只有本租户的 2001 年窗口里 —— 人群由本脚本自己圈定,不再靠清全表。
  // `test/e2eSharedDbScope.test.ts` 不许那一行回来。
  // 游标是全库单点(SystemState):先清,保证本轮从"钉游标"开始
  await prisma.systemState.deleteMany({ where: { key: { in: ['promo-backfill:emit-cursor', 'promo-backfill:dispatch-cursor'] } } });
  const t = await prisma.tenant.create({ data: { slug: `bf-${Date.now()}`, name: 'BackfillE2E' } });
  const u = await prisma.user.create({ data: { tenantId: t.id, username: `bf-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
  // 批投递只扫本租户的 pending 行(生产调用点不传这个参数,见 `dispatchPendingBatch` 注释)
  const drain = () => dispatchPendingBatch(200, undefined, t.id);
  // 补漏 / 深回填按设计扫**全租户**的时间窗。窗口里混进别的租户的事件,它们就会被补上本脚本假订阅者的
  // 投递行(写进别人的租户、finally 也清不到),计数也不再是本脚本的。所以用 2001 年的窗口,并先断言窗口里只有自己。
  // 历史时间窗分工(T08):本脚本占 2001-01-01 ~ 2001-01-05;e2e-lottery.ts 的 G4′ 占 2002-01-01 —— 两段不相交,新脚本要用就另挑一段。
  const assertWindowOwned = async (from: Date, to: Date, label: string) => {
    const foreign = await prisma.analyticsEvent.count({ where: { occurredAt: { gte: from, lt: to }, tenantId: { not: t.id } } });
    assert.equal(foreign, 0, `${label} 前置:${from.toISOString()} 起的窗口里有 ${foreign} 条别的租户的事件 —— 共享库上有人占了这个窗口,计数不再只属于本脚本`);
  };
  const pinDispatchCursor = (at: Date) => prisma.systemState.upsert({
    where: { key: 'promo-backfill:dispatch-cursor' }, create: { key: 'promo-backfill:dispatch-cursor', value: at.toISOString() }, update: { value: at.toISOString() },
  });
  try {
    // ── ① 首轮钉游标,不扫历史(老事件无关联键,扫了必双发)──────────────
    const s0 = await emitBackfillSweep(new Date(), 0);
    assert.equal(s0.skipped, true, '首轮只钉游标不扫描 —— 历史不进补漏域');
    await dispatchBackfillSweep(new Date(), 0);
    ok('水位线:首轮钉游标,历史(无关联键的老事件)永不扫描');

    // ── ② emit 缺口:源表有行、事件缺失 → 补齐 + 不重复 ──────────────────
    // 正常路径对照:带事件的源行不得被误判为缺口
    const okRound = await prisma.gameRound.create({
      data: { tenantId: t.id, userId: u.id, game: 'dice', currency: 'USD', betAmount: 500n, payoutAmount: 0n, serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1 },
    });
    await AnalyticsEvents.betSettled(prisma, {
      tenantId: t.id, userId: u.id, game: 'dice', kind: 'inhouse', currency: 'USD',
      betCents: 500n, payoutCents: 0n, win: false, multiplier: 0, result: null, roundId: okRound.id,
    });
    // 缺口:三型各一行,只写源表
    const gapRound = await prisma.gameRound.create({
      data: { tenantId: t.id, userId: u.id, game: 'limbo', currency: 'USD', betAmount: 1_000n, payoutAmount: 1_980n, serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 2, result: { win: true, multiplier: 1.98 } },
    });
    const gapOrder = await prisma.depositOrder.create({
      data: { tenantId: t.id, userId: u.id, method: 'CRYPTO', channel: 'bf', requestedCurrency: 'USDT', requestedAmount: '88', creditedUsdCents: 8_800n, status: 'CREDITED', creditedAt: new Date(Date.now() - 60_000), network: 'TRON' },
    });
    const gapDraw = await prisma.lotteryDraw.create({
      data: { tenantId: t.id, lotteryCode: 'hk6', issue: `bf-${Date.now()}`, status: 'SETTLED', closeAt: new Date(), settledAt: new Date(), betCount: 3, betCents: 30_000n, payoutCents: 12_000n },
    });
    const s1 = await emitBackfillSweep(new Date(Date.now() + 1_000), 0);
    assert.equal(s1.skipped, false);
    assert.equal(s1.gaps['bet.settled'], 1, '正常源行不误判,缺口行补 1');
    assert.equal(s1.gaps['deposit.credited'], 1);
    assert.equal(s1.gaps['lottery.settled'], 1);
    // ⚠️ **不断言 total 的绝对值(2026-09-19 批 4 撞到后改的)。**
    // 原来写死 `total === 3`,依据是「本夹具只造了三型缺口」。而它**还隐含一个没写出来的假设**:
    // 补漏只认这三型。批 4 给 `user.registered` / `user.login` / `wallet.bound` 也加了补漏之后,
    // 这个夹具用 `prisma.user.create` 直接建玩家(绕过注册流程,所以没有 `user.registered` 事件)、
    // 登录记录同理 —— 于是它**自己就是几个真实的缺口**,total 变成 7。
    // **补漏干的是对的事,是这条断言把「今天有几型」焊死了。**
    // 改成:这三型各自补 1(上面三条已逐型钉住)+ total 至少覆盖它们。
    // 新增事件型时这条不会再误红,而「某一型补漏坏了」仍然会被上面那三条逐型断言抓到。
    assert.ok(s1.total >= 3, `total = 差异告警信号(至少覆盖本夹具造的三型,实际 ${s1.total})`);

    const bfBet = await prisma.analyticsEvent.findFirstOrThrow({ where: { tenantId: t.id, type: 'bet.settled', payload: { path: ['roundId'], equals: gapRound.id } } });
    const bp = bfBet.payload as Record<string, unknown>;
    assert.equal(bp.backfill, true, '补漏事件带标记');
    assert.equal(bp.betCents, '1000');
    assert.equal(bp.multiplier, 1.98, 'win/multiplier 取局结果快照');
    assert.equal(bfBet.occurredAt.getTime(), gapRound.createdAt.getTime(), '**occurredAt = 源行业务时间(asOf)**,不是补漏时刻');
    const bfDep = await prisma.analyticsEvent.findFirstOrThrow({ where: { tenantId: t.id, type: 'deposit.credited' } });
    assert.equal((bfDep.payload as Record<string, unknown>).orderId, gapOrder.id);
    assert.equal(bfDep.occurredAt.getTime(), gapOrder.creditedAt!.getTime());
    const bfLot = await prisma.analyticsEvent.findFirstOrThrow({ where: { tenantId: t.id, type: 'lottery.settled' } });
    assert.equal((bfLot.payload as Record<string, unknown>).drawId, gapDraw.id);
    assert.equal((bfLot.payload as Record<string, unknown>).betCents, '30000');
    ok('emit 缺口补齐:三型各 1,payload 从源行构造,occurredAt=源行时间');

    // ── A2:depositIndex 必须重建**入账时刻**的名次,不是补漏时刻的总数 ────────
    // 这是 v2 必填字段里唯一需要 SQL 重算的一个,也是本次改动风险最高的一段
    // (相关子查询 + (creditedAt, id) 元组比较)。算成「该玩家 CREDITED 总数」= P0-3 复活:
    // 三笔全被判成第 3 笔,首充活动一条都不发。
    const idxUser = await prisma.user.create({ data: { tenantId: t.id, username: `bf-idx-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
    const base = Date.now() - 30 * 60_000;
    const idxOrders = [];
    for (const k of [0, 1, 2]) {
      idxOrders.push(await prisma.depositOrder.create({
        data: {
          tenantId: t.id, userId: idxUser.id, method: 'CRYPTO', channel: `bf-idx-${k}`,
          requestedCurrency: 'USDT', requestedAmount: '10', creditedUsdCents: 1_000n,
          status: 'CREDITED', creditedAt: new Date(base + k * 60_000), network: 'TRON',
        },
      }));
    }
    // ⚠️ 各次 sweep 的 `now` 必须**单调递增**:游标会推到 `to`,传一个更早的 now 会让
    // 后面的 sweep 整体跳过(症状是 gaps 全 undefined)。本次插在 s1(+1s)与 s2(+2s)之间。
    const sIdx = await emitBackfillSweep(new Date(Date.now() + 1_500), 0);
    assert.equal(sIdx.gaps['deposit.credited'], 3, '三笔缺口全部补出');
    for (const [k, o] of idxOrders.entries()) {
      const ev = await prisma.analyticsEvent.findFirstOrThrow({
        where: { tenantId: t.id, type: 'deposit.credited', payload: { path: ['orderId'], equals: o.id } },
      });
      assert.equal(ev.version, 2, '补漏走的是当前版本');
      assert.equal((ev.payload as Record<string, unknown>).depositIndex, k + 1, `第 ${k + 1} 笔的名次必须是 ${k + 1},不是补漏时刻的总数 3`);
    }
    ok('A2:补漏重建的 depositIndex = 入账时刻名次(不是事后总数)');

    const s2 = await emitBackfillSweep(new Date(Date.now() + 2_000), 0);
    assert.equal(s2.total, 0, '**重扫不重复**(anti-join 幂等,重叠区安全)');
    ok('emit-backfill 幂等:重扫零新增');

    // ── ③ PP 两型缺口(txRef 关联 + 补漏时点整局聚合)────────────────────
    await prisma.providerTransaction.createMany({
      data: [
        { provider: 'cryptogame', tenantId: t.id, userId: u.id, type: 'BET', gameCode: 'cg:x', roundRef: 'bfR', txRef: 'bf-b1', amount: 300n, currency: 'USD' },
        { provider: 'cryptogame', tenantId: t.id, userId: u.id, type: 'BET', gameCode: 'cg:x', roundRef: 'bfR', txRef: 'bf-b2', amount: 200n, currency: 'USD' },
        { provider: 'cryptogame', tenantId: t.id, userId: u.id, type: 'WIN', roundRef: 'bfR', txRef: 'bf-w1', amount: 150n, currency: 'USD' },
      ],
    });
    const s3 = await emitBackfillSweep(new Date(Date.now() + 3_000), 0);
    assert.equal(s3.gaps['bet.placed'], 2, '两笔 BET 各补一条');
    assert.equal(s3.gaps['round.settled'], 1, 'WIN 回调补一条');
    const bfRs = await prisma.analyticsEvent.findFirstOrThrow({ where: { tenantId: t.id, type: 'round.settled' } });
    const rp = bfRs.payload as Record<string, unknown>;
    assert.equal(rp.betTotalCents, '500', '补漏时点整局聚合(300+200)');
    assert.equal(rp.winTotalCents, '150');
    assert.equal(rp.game, 'cg:x', 'WIN 行无 gameCode,从同局 BET 行取');
    ok('PP 两型缺口:txRef 关联,round.settled 按补漏时点整局聚合');

    // ── ③′ 边界:同一裸局号被两款不同游戏撞用,且两边 WIN 行都缺 gameCode ──────
    // 2026-09-16 修复 winTotalCents 恒为 0 那个 bug 时(`emitProviderRoundSettled` 的
    // gameCode 从精确等值放宽成「等于或为空」),这条边界当场抓到一个更糟的反例:两款游戏
    // 撞了同一个裸局号、且两局的 WIN 行都缺 gameCode 时,放宽会让两局的派彩金额**互相串**
    // (从"漏算"变"多算")。第一版按这个反例改成:先查这个局号下出现过几种不同的 gameCode,
    // 只有 0/1 种(没有真撞号)时才放宽,一旦查到 ≥2 种(真撞号)就退回精确匹配——
    // 两个方向都要断言:没撞号时补漏能正确聚合(见上面 ③ 那段)· 真撞号时两局互不污染。
    const collideRef = `bfCollide${Date.now()}`;
    await prisma.providerTransaction.createMany({
      data: [
        { provider: 'cryptogame', tenantId: t.id, userId: u.id, type: 'BET', gameCode: 'cg:gameA', roundRef: collideRef, txRef: `bf-ca-${Date.now()}`, amount: 100n, currency: 'USD' },
        { provider: 'cryptogame', tenantId: t.id, userId: u.id, type: 'WIN', roundRef: collideRef, txRef: `bf-wa-${Date.now()}`, amount: 40n, currency: 'USD' }, // gameCode 缺失,模拟对方接口没给
        { provider: 'cryptogame', tenantId: t.id, userId: u.id, type: 'BET', gameCode: 'cg:gameB', roundRef: collideRef, txRef: `bf-cb-${Date.now()}`, amount: 200n, currency: 'USD' },
        { provider: 'cryptogame', tenantId: t.id, userId: u.id, type: 'WIN', roundRef: collideRef, txRef: `bf-wb-${Date.now()}`, amount: 90n, currency: 'USD' }, // 同上,且与游戏 A 的 WIN 行同样缺 gameCode
      ],
    });
    const { emitProviderRoundSettled } = await import('../src/lib/providerRoundSettled');
    await emitProviderRoundSettled(prisma, {
      provider: 'cryptogame', tenantId: t.id, userId: u.id, gameCode: 'cg:gameA',
      rawRoundRef: collideRef, txRef: `bf-ca-collide-${Date.now()}`, source: 'backfill', occurredAt: new Date(),
    });
    await emitProviderRoundSettled(prisma, {
      provider: 'cryptogame', tenantId: t.id, userId: u.id, gameCode: 'cg:gameB',
      rawRoundRef: collideRef, txRef: `bf-cb-collide-${Date.now()}`, source: 'backfill', occurredAt: new Date(),
    });
    const evA = await prisma.analyticsEvent.findFirstOrThrow({
      where: { tenantId: t.id, type: 'round.settled', payload: { path: ['game'], equals: 'cg:gameA' } },
    });
    const evB = await prisma.analyticsEvent.findFirstOrThrow({
      where: { tenantId: t.id, type: 'round.settled', payload: { path: ['game'], equals: 'cg:gameB' } },
    });
    const pA = evA.payload as Record<string, unknown>;
    const pB = evB.payload as Record<string, unknown>;
    // ⚠️ **已知限制,写清楚为什么可接受**:真撞号时退回精确匹配,而 WIN 行本身缺 gameCode,
    // 精确匹配天然匹配不到它——所以这两局的 winTotalCents 会退化成 0(betTotalCents 仍对,
    // 因为 BET 行自带 gameCode)。这与本次要修的原 bug 现象相同,但**触发条件从「补漏路径
    // 几乎每次都撞上」收窄成「两款游戏在同一 provider+tenant+user 下撞了同一个裸局号」**——
    // 后者极端罕见(不撞号时的正常路径已在上面 ③ 验证过完全修好)。两个方向都必须断言:
    // 「多算」(串成 130)不许发生 ——比原 bug 更糟,是新风险;「各自漏算成 0」是把这个
    // 无法从数据本身分辨归属的边界,退回成与原 bug 同一种、但窄得多的已知限制,可接受。
    assert.equal(pA.betTotalCents, '100', 'BET 行自带 gameCode,真撞号时仍应精确算对');
    assert.equal(pA.winTotalCents, '0', `已知限制(真撞号+WIN缺gameCode,精确匹配天然够不到它):游戏 A 的 win 退化为 0,不许是 130(那才是需要拦住的"多算"),实测 ${pA.winTotalCents}`);
    assert.equal(pB.betTotalCents, '200', '同上,游戏 B 的 BET 行同样精确算对');
    assert.equal(pB.winTotalCents, '0', `同上反向:游戏 B 的 win 退化为 0,不许是 130,实测 ${pB.winTotalCents}`);
    ok('边界:裸局号跨游戏撞号 + 双方 WIN 行都缺 gameCode 时,退回精确匹配(BET 仍算对,WIN 退化成已知限制的 0,但绝不互相串号)——不撞号时正常路径已在上面 ③ 验证完全修好');

    // ── ④ dispatch 缺口:fan-out 行丢失 → 补齐 + 不重复 + 可投递 ─────────
    _clearRegistryForTest();
    let delivered = 0;
    const sub: Subscriber = {
      name: 'bf-sub', events: ['bet.settled'], mode: 'batch', anchor: 'test:bf', timeoutMs: 1_000,
      handler: async () => { delivered++; },
    };
    _registerUnsafeForTest(sub);
    // 事件落在 2001-01-03 的窗口里(与写入端同一条 fan-out 路,只是 occurredAt 取历史时间)
    const T4 = new Date('2001-01-03T00:00:00.000Z');
    const ev = await emitForBackfill(prisma, {
      tenantId: t.id, userId: u.id, type: 'bet.settled', occurredAt: new Date(T4.getTime() + 60_000),
      payload: {
        game: 'dice', kind: 'inhouse', currency: 'USD', betCents: '700', payoutCents: '0', win: false, multiplier: 0,
        result: null, roundId: `bf-extra-${Date.now()}`,
      },
    });
    assert.equal(await prisma.eventDispatch.count({ where: { eventId: ev.id } }), 1, '前置:fan-out 正常');
    await prisma.eventDispatch.deleteMany({ where: { eventId: ev.id } }); // 人为制造 dispatch 丢失
    await assertWindowOwned(T4, new Date(T4.getTime() + 2 * 3_600_000), '④');
    await pinDispatchCursor(T4);
    const d1 = await dispatchBackfillSweep(new Date(T4.getTime() + 3_600_000), 0);
    assert.equal(d1.restored, 1, `缺投递行已补,且只补了这一行,实 ${d1.restored}`);
    const row = await prisma.eventDispatch.findFirstOrThrow({ where: { eventId: ev.id, subscriber: 'bf-sub' } });
    assert.equal(row.status, 'pending', '补回 pending,由批投递兜底');
    const d2 = await dispatchBackfillSweep(new Date(T4.getTime() + 2 * 3_600_000), 0);
    assert.equal(d2.restored, 0, '**重扫不重复**');
    await drain();
    assert.equal(delivered, 1, `补回的行被正常投递(恰好一次),实 ${delivered}`);
    ok('dispatch 缺口:补齐 pending、重扫零新增、批投递送达');

    // ── ⑤ 新订阅者深回填(P6b 切换用)────────────────────────────────────
    let lateCalls = 0;
    const late: Subscriber = { name: 'bf-late', events: ['bet.settled'], mode: 'batch', anchor: 'test:late', timeoutMs: 1_000, handler: async () => { lateCalls++; } };
    // 注册前的存量事件:2001-01-04 窗口里两条(直接落事件行,不经 fan-out —— 模拟订阅者上线之前就有的事件)
    const T5 = new Date('2001-01-04T00:00:00.000Z');
    const T5end = new Date(T5.getTime() + 3_600_000);
    await prisma.analyticsEvent.createMany({
      data: [1, 2].map((i) => ({
        tenantId: t.id, userId: u.id, type: 'bet.settled', occurredAt: new Date(T5.getTime() + i * 60_000),
        payload: { game: 'dice', kind: 'inhouse', currency: 'USD', betCents: '100', payoutCents: '0', win: false, multiplier: 0, result: null, roundId: `bf-late-${Date.now()}-${i}` },
      })),
    });
    await assertWindowOwned(T5, T5end, '⑤');
    _registerUnsafeForTest(late);
    const n = await backfillSubscriberFrom(late, T5, T5end);
    assert.equal(n, 2, `注册前的两条存量事件各补出一行 pending,实 ${n}`);
    assert.equal(await backfillSubscriberFrom(late, T5, T5end), 0, '深回填幂等');
    await drain();
    assert.equal(lateCalls, 2, `深回填的行全部送达(恰好两次),实 ${lateCalls}`);
    ok('新订阅者深回填:register → backfillSubscriberFrom → 存量送达(P6b 切换路径)');

    // ════ ⑥–⑧ 彩票逐注事件不进补漏 / 深回填(战役「六合彩结算吞吐」T03 · PRD 2026-09-17 §3.2)════
    // 声明不收彩票逐注事件的订阅者(今天是 rebate-accrual),写入端就不给它写这类投递行;补漏与深回填
    // 按同一份声明**在 SQL 里**排除,否则它们会把省掉的行当成「漏投」补回来。
    // ⚠️ 补漏扫的是**全租户**的时间窗,而 betting_test 是共享库(别的会话可能正在造几万注压测数据)。
    // 所以 ⑥–⑧ 的事件一律落在 2001 年的窗口里、游标也钉在那里 —— 窗口里只有本脚本自建租户的行。
    const rebate = realSubs.find((x) => x.name === 'rebate-accrual');
    const promoExec = realSubs.find((x) => x.name === 'promo-executor');
    assert.ok(rebate && promoExec, '前置:真订阅者里没有 rebate-accrual / promo-executor');
    assert.equal(rebate.lotteryPerBet, 'skip', '前置:rebate-accrual 应声明不收彩票逐注事件');
    assert.equal(promoExec.lotteryPerBet, 'receive', '前置:promo-executor 应声明收彩票逐注事件');
    const stamp = Date.now();
    const lotteryPayload = (i: number) => ({
      game: 'hk6:tema', kind: 'inhouse', currency: 'USD', betCents: '100', payoutCents: '0', win: false, multiplier: 0,
      result: { drawId: `bf-draw-${stamp}`, issue: 'BF-001', play: 'tema', option: '08', outcome: 'LOST' }, roundId: `bf-lb-${stamp}-${i}`,
    });
    const inhousePayload = (tag: string) => ({
      game: 'dice', kind: 'inhouse', currency: 'USD', betCents: '100', payoutCents: '0', win: false, multiplier: 0,
      result: { roll: 7 }, roundId: `bf-${tag}-${stamp}`,
    });
    const rowsOf = (subscriber: string, eventIds: string[]) =>
      prisma.eventDispatch.count({ where: { tenantId: t.id, subscriber, eventId: { in: eventIds } } });

    // ── ⑥ 同一组样例:SQL 片段与 TS 判定逐条同结论(真库)────────────────────
    // 样例就是单测喂的那一份(`FAN_OUT_SAMPLES`)。两条查询各验一件:
    //   · 判定本身:`WHERE <彩票逐注判定>` 选中的,恰好是 TS 判为彩票逐注的那几条;
    //   · 排除片段:补漏 / 深回填真正拼进去的 `fanOutExclusionSql(rebate-accrual)`,留下的恰好是其余各条 ——
    //     「result 里没有 drawId」那条尤其要留下(SQL 三值逻辑不收口的话它会被 NOT(NULL) 一起滤掉)。
    const SAMPLE_AT = new Date('2001-01-05T00:00:00.000Z');
    const samples = new Map<string, (typeof FAN_OUT_SAMPLES)[number]>();
    for (const x of FAN_OUT_SAMPLES) {
      const row = await prisma.analyticsEvent.create({
        data: { tenantId: t.id, userId: u.id, type: x.type, payload: x.payload as Prisma.InputJsonValue, occurredAt: SAMPLE_AT },
        select: { id: true },
      });
      samples.set(row.id, x);
    }
    const sampleIds = [...samples.keys()];
    const judged = new Set((await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT e.id FROM "AnalyticsEvent" e
      WHERE e."tenantId" = ${t.id} AND e.id IN (${Prisma.join(sampleIds)}) AND ${LOTTERY_PER_BET_SQL}`).map((r) => r.id));
    const kept = new Set((await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT e.id FROM "AnalyticsEvent" e
      WHERE e."tenantId" = ${t.id} AND e.id IN (${Prisma.join(sampleIds)})${fanOutExclusionSql(rebate)}`).map((r) => r.id));
    for (const [id, x] of samples) {
      assert.equal(isLotteryPerBetEvent(x.type, x.payload), x.lotteryPerBet, `样例「${x.label}」:TS 判定与登记的结论不一致`);
      assert.equal(judged.has(id), x.lotteryPerBet, `样例「${x.label}」:真库上 SQL 判定(${judged.has(id)})与 TS 判定(${x.lotteryPerBet})不一致`);
      assert.equal(kept.has(id), !x.lotteryPerBet, `样例「${x.label}」:排除片段${kept.has(id) ? '留下了' : '滤掉了'}它,而 TS 判定它${x.lotteryPerBet ? '是' : '不是'}彩票逐注事件`);
    }
    ok(`⑥ 彩票逐注判定:${samples.size} 条样例在真库上 SQL 与 TS 逐条同结论,排除片段只滤掉彩票逐注那条`);

    // ── ⑦ G4 补:600 条彩票逐注事件不占补漏名额 ─────────────────────────────
    // 补漏每轮每个(类型 × 订阅者)只取 500 行、游标照样前进。600 条彩票逐注事件排在前面、1 条真正漏投的
    // 自研事件排在后面:排除写在 SQL 里,那条自研事件才轮得到;查出来再在内存里过滤的话,500 个名额
    // 全被彩票逐注事件占掉,那条事件本轮补不回、游标又越过了它 —— 从此补不回来,且零报错。
    const T0 = new Date('2001-01-01T00:00:00.000Z');
    await prisma.analyticsEvent.createMany({
      data: Array.from({ length: 600 }, (_, i) => ({
        tenantId: t.id, userId: u.id, type: 'bet.settled', payload: lotteryPayload(i), occurredAt: new Date(T0.getTime() + 60_000 + i * 1_000),
      })),
    });
    const lotIds = (await prisma.analyticsEvent.findMany({
      where: { tenantId: t.id, type: 'bet.settled', occurredAt: { gte: T0, lt: new Date(T0.getTime() + 3_600_000) } }, select: { id: true },
    })).map((e) => e.id);
    assert.equal(lotIds.length, 600, `⑦ 前置:窗口里应有 600 条彩票逐注事件,实 ${lotIds.length}`);
    const missed = await prisma.analyticsEvent.create({
      data: { tenantId: t.id, userId: u.id, type: 'bet.settled', payload: inhousePayload('missed'), occurredAt: new Date(T0.getTime() + 60_000 + 700_000) },
      select: { id: true },
    });
    assert.equal(await rowsOf('rebate-accrual', [...lotIds, missed.id]), 0, '⑦ 前置:这 601 条事件都还没有 rebate-accrual 的投递行');
    await prisma.systemState.upsert({ where: { key: 'promo-backfill:dispatch-cursor' }, create: { key: 'promo-backfill:dispatch-cursor', value: T0.toISOString() }, update: { value: T0.toISOString() } });
    const g4 = await dispatchBackfillSweep(new Date(T0.getTime() + 2 * 3_600_000), 0, (type) => (rebate.events.includes(type) ? [rebate] : []));
    assert.equal(g4.skipped, false, '⑦ 前置:补漏这一轮被跳过了');
    assert.equal(await rowsOf('rebate-accrual', [missed.id]), 1,
      `G4 补:真正漏投的那条自研事件没补回来(本轮补了 ${g4.restored} 行)—— 500 个名额被彩票逐注事件占了,排除没写在 SQL 里`);
    assert.equal(await rowsOf('rebate-accrual', lotIds), 0, 'G4 补:彩票逐注事件被当成漏投补给了 rebate-accrual');
    assert.equal(g4.restored, 1, `G4 补:本轮应只补 1 行,实 ${g4.restored}`);
    ok('⑦ G4 补:600 条彩票逐注事件在前,补漏一轮后那条真正漏投的自研事件补回来了,彩票逐注一行没补');

    // ── ⑧ 深回填:给 rebate-accrual 重做深回填,彩票逐注事件新增 0 行;同窗口的自研事件照常补 ──
    const T1 = new Date('2001-01-02T00:00:00.000Z');
    await prisma.analyticsEvent.createMany({
      data: [0, 1, 2].map((i) => ({
        tenantId: t.id, userId: u.id, type: 'bet.settled', payload: lotteryPayload(1_000 + i), occurredAt: new Date(T1.getTime() + (i + 1) * 60_000),
      })),
    });
    const deepInhouse = await prisma.analyticsEvent.create({
      data: { tenantId: t.id, userId: u.id, type: 'bet.settled', payload: inhousePayload('deep'), occurredAt: new Date(T1.getTime() + 10 * 60_000) },
      select: { id: true },
    });
    const deepAll = (await prisma.analyticsEvent.findMany({
      where: { tenantId: t.id, occurredAt: { gte: T1, lt: new Date(T1.getTime() + 3_600_000) } }, select: { id: true, type: true, payload: true },
    }));
    const deepLot = deepAll.filter((e) => isLotteryPerBetEvent(e.type, e.payload)).map((e) => e.id);
    assert.equal(deepLot.length, 3, `⑧ 前置:窗口里应有 3 条彩票逐注事件,实 ${deepLot.length}`);
    const nRebate = await backfillSubscriberFrom(rebate, T1, new Date(T1.getTime() + 3_600_000));
    assert.equal(await rowsOf('rebate-accrual', deepLot), 0, '深回填:给 rebate-accrual 补出了彩票逐注事件的投递行 —— 深回填没按声明排除');
    assert.equal(await rowsOf('rebate-accrual', [deepInhouse.id]), 1, '深回填:同窗口的自研事件没补');
    assert.equal(nRebate, 1, `深回填:rebate-accrual 应只新增 1 行(那条自研事件),实 ${nRebate}`);
    // 反方向:声明收的 promo-executor 深回填照样拿到彩票逐注事件 —— 排除按声明,不按事件
    const nExec = await backfillSubscriberFrom(promoExec, T1, new Date(T1.getTime() + 3_600_000));
    assert.equal(nExec, 4, `深回填:promo-executor 声明收,应补 3 条彩票逐注 + 1 条自研 = 4 行,实 ${nExec}`);
    assert.equal(await rowsOf('promo-executor', deepLot), 3);
    ok('⑧ 深回填:rebate-accrual 彩票逐注新增 0 行、自研照补;promo-executor(声明收)照样补齐 4 行');

    console.log(`\n✅ 补漏 ×2 E2E 通过(${passed} 组断言)\n`);
  } finally {
    _clearRegistryForTest();
    await prisma.systemState.deleteMany({ where: { key: { in: ['promo-backfill:emit-cursor', 'promo-backfill:dispatch-cursor'] } } });
    await prisma.eventDispatch.deleteMany({ where: { tenantId: t.id } });
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: t.id } });
    await prisma.providerTransaction.deleteMany({ where: { tenantId: t.id } });
    await prisma.lotteryDraw.deleteMany({ where: { tenantId: t.id } });
    await prisma.depositOrder.deleteMany({ where: { tenantId: t.id } });
    await prisma.gameRound.deleteMany({ where: { tenantId: t.id } });
    await prisma.user.deleteMany({ where: { tenantId: t.id } });
    await prisma.tenant.delete({ where: { id: t.id } });
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
