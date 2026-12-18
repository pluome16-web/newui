// 注单号后台露出 E2E(betting_test 专用;战役「注单编号与状态」T06,裁决 D-106 / D-108 / D-129 / D-131 / D-133)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-roundno-admin.ts
//   (回归聚合器 `npm run test:rewards` 的服务层阶段会自动跑;不需要起实例 —— 直调读侧函数。)
//
// ── 为什么要真库 ────────────────────────────────────────────────────────────
// 露出面的对错只有真库答得了:号是发号那一侧(`ensureRoundNo` / `ensureProviderRoundNoForBet`)
// 真发出来的,读侧按锚查回来的是不是同一个 · 三方按号查时 SQL 的四段过滤与 JS 的 `providerRoundKey`
// 是不是同一局(`gameCode` 为 NULL / 空串 / 正常值)· 360 抽屉经对方交易号连回我方下注那一局 ·
// 一页查号几次。单测(`test/roundNoLookup.test.ts`)只能喂内存假表、只能钉接线(纪律 ②ˣ ②⁗)。
//
// ── 夹具 ────────────────────────────────────────────────────────────────────
// 自建两个租户(第二个只用来验隔离),跑完删掉 —— 收尾挂在「跑完」上,不挂在「跑绿」上。
// 号全部由**发号那一侧的真函数**发,不手写进登记表(手写的话读写两侧同源,错了也对称抵消)。

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { ensureRoundNo, ensureProviderRoundNoForBet, lotteryAnchorKey } from '../src/lib/roundNo';
import { roundNosByAnchor, anchorOfRoundNo, lotteryBetWhereOfAnchor } from '../src/lib/roundNoLookup';
import { formatRoundNo } from '../src/lib/roundNoSpec';
import { listAdminRounds } from '../src/lib/adminRoundList';
import { getAdminRoundDetail } from '../src/lib/adminRoundDetail';
import { ordersForUser } from '../src/lib/cryptogameOrders';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { roundNoText } from '../src/lib/adminRoundSpec';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = `rna${Date.now().toString(36)}`;
const TZ = 480;
let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };
const created: string[] = [];
const ago = (s: number) => new Date(Date.now() - s * 1000);

// ── ⓖ 查号次数:Prisma 中间件按模型数。进门装一次,每次测之前清零 ────────────────
// (裸 SQL 不经中间件、`model` 为空 —— 三方折叠那条 `$queryRaw` 不会被数进来,数的只有登记表与流水表。)
const counts = { RoundNo: 0, ProviderTransaction: 0 };
prisma.$use(async (params, next) => {
  if (params.model === 'RoundNo') counts.RoundNo++;
  if (params.model === 'ProviderTransaction') counts.ProviderTransaction++;
  return next(params);
});

// ── 夹具 ────────────────────────────────────────────────────────────────────
async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({
    data: { slug: `rna-${tag}-${TAG}`, name: `注单号露出 E2E ${tag}`, status: 'ACTIVE', defaultCurrency: 'USD', config: {} },
  });
  created.push(t.id);
  return t;
}

const mkUser = (tenantId: string, name: string) =>
  prisma.user.create({ data: { tenantId, username: `${name}-${TAG}`, passwordHash: 'x'.repeat(60) } });

async function inhouseRound(tenantId: string, userId: string, numbered: boolean, at: Date) {
  const r = await prisma.gameRound.create({
    data: {
      tenantId, userId, game: 'dice', currency: 'USD', betAmount: 100n, payoutAmount: 0n,
      serverSeed: 'e2e', serverSeedHash: 'e2e', clientSeed: 'e2e', nonce: 0, createdAt: at,
    },
  });
  // 锚 = GameRound.id,与 `playGame` 发号同一个。
  const no = numbered
    ? await ensureRoundNo(prisma, { tenantId, source: 'INHOUSE', anchorKey: r.id, userId, at, tzOffsetMin: TZ })
    : null;
  return { id: r.id, no };
}

async function providerRound(tenantId: string, userId: string, o: {
  provider?: string; gameCode: string | null; roundRef: string | null; txRef: string; numbered: boolean; at: Date;
}) {
  const bet = await prisma.providerTransaction.create({
    data: {
      provider: o.provider ?? 'elitehubz', tenantId, userId, gameCode: o.gameCode, roundRef: o.roundRef,
      txRef: o.txRef, type: 'BET', amount: 100n, currency: 'USD', createdAt: o.at,
    },
  });
  // 发号走钱包下注那一刻的真函数(锚 = providerRoundKey(BET 行))。
  const no = o.numbered ? await ensureProviderRoundNoForBet(prisma, bet, TZ) : null;
  return { bet, no, key: providerRoundKey(bet) };
}

async function cleanup(tenantId: string) {
  await prisma.roundNo.deleteMany({ where: { tenantId } });
  await prisma.providerBetOrder.deleteMany({ where: { tenantId } });
  await prisma.providerTransaction.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.lotteryBet.deleteMany({ where: { tenantId } });
  await prisma.lotteryDraw.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function main() {
  const A = (await mkTenant('a')).id;
  const B = (await mkTenant('b')).id;
  const alice = await mkUser(A, 'alice');
  const bob = await mkUser(A, 'bob');
  const carol = await mkUser(B, 'carol');

  // ── 造数 ──────────────────────────────────────────────────────────────────
  const pN = await providerRound(A, alice.id, { gameCode: 'eh:e2e', roundRef: `${TAG}-RN`, txRef: `${TAG}-pn`, numbered: true, at: ago(1) });
  const pNull = await providerRound(A, alice.id, { gameCode: null, roundRef: `${TAG}-RNULL`, txRef: `${TAG}-pnull`, numbered: true, at: ago(2) });
  const pEmpty = await providerRound(A, alice.id, { gameCode: '', roundRef: `${TAG}-REMPTY`, txRef: `${TAG}-pempty`, numbered: true, at: ago(3) });
  const pNoRef = await providerRound(A, alice.id, { gameCode: 'eh:e2e', roundRef: null, txRef: `${TAG}-NOREF`, numbered: true, at: ago(4) });
  const pUn = await providerRound(A, alice.id, { gameCode: 'eh:e2e', roundRef: `${TAG}-RUN`, txRef: `${TAG}-pun`, numbered: false, at: ago(5) });
  // 干扰项:bob 与 alice **同局号、同为 NULL 游戏码** —— 按号查必须四段一起锁,不能只按局号。
  const pNullBob = await providerRound(A, bob.id, { gameCode: null, roundRef: `${TAG}-RNULL`, txRef: `${TAG}-pnullbob`, numbered: true, at: ago(6) });
  const iA = await inhouseRound(A, alice.id, true, ago(7));
  const iB = await inhouseRound(A, alice.id, false, ago(8));
  for (let i = 0; i < 20; i++) await inhouseRound(A, alice.id, true, ago(10 + i));
  const iT2 = await inhouseRound(B, carol.id, true, ago(9));
  for (const p of [pN, pNull, pEmpty, pNoRef, pNullBob]) assert.ok(p.no, '前置:三方局没发出号');
  assert.ok(iA.no && iT2.no, '前置:自研局没发出号');

  try {
    // ── ⓐ 查号层 ────────────────────────────────────────────────────────────
    {
      const inh = await roundNosByAnchor(prisma, A, 'INHOUSE', [iA.id, iB.id, iT2.id]);
      assert.deepEqual([...inh], [[iA.id, iA.no]], `ⓐ 自研一批锚:应只查到 iA,实际 ${JSON.stringify([...inh])}`);
      const prov = await roundNosByAnchor(prisma, A, 'PROVIDER', [pN.key, pNull.key, pEmpty.key, pNoRef.key, pUn.key]);
      assert.equal(prov.size, 4, `ⓐ 三方一批锚:应查到 4 个(没发号那一局不在结果里),实际 ${prov.size}`);
      assert.equal(prov.get(pNull.key), pNull.no);
      assert.equal(prov.has(pUn.key), false, 'ⓐ 没发号的局出现在结果里');
      assert.equal(await anchorOfRoundNo(prisma, A, iT2.no), null, 'ⓐ 按号反查查到了别的租户的号');
      assert.deepEqual(await anchorOfRoundNo(prisma, B, iT2.no), { source: 'INHOUSE', anchorKey: iT2.id }, 'ⓐ 本租户的号反查不到');
      assert.deepEqual(await anchorOfRoundNo(prisma, A, formatRoundNo(iA.no!)), { source: 'INHOUSE', anchorKey: iA.id }, 'ⓐ 带分隔符的号反查不到');
      ok('ⓐ 查号层:一批锚一次查出、查不到的不在结果里、别的租户的号反查不到、带分隔符照样认');
    }

    // ── ⓑ 注单页首列 ─────────────────────────────────────────────────────────
    {
      const all = await listAdminRounds({ tenantFilter: { tenantId: A }, pageSize: '50' });
      const byKey = new Map(all.rounds.map((r) => [r.key, r]));
      const row = (k: string) => { const r = byKey.get(k); assert.ok(r, `ⓑ 列表里没有这一局:${k}`); return r; };
      assert.equal(row(`inhouse:${iA.id}`).roundNo, iA.no, 'ⓑ 自研局的号与发号那一侧不一致');
      assert.equal(roundNoText(row(`inhouse:${iA.id}`).roundNo), formatRoundNo(iA.no!), 'ⓑ 首列不是带分隔符的号');
      assert.match(roundNoText(row(`inhouse:${iA.id}`).roundNo), /^\d{6}-\d{10}$/);
      assert.equal(row(`provider:${pN.key}`).roundNo, pN.no, 'ⓑ 三方局的号与发号那一侧不一致');
      assert.equal(row(`inhouse:${iB.id}`).roundNo, null, `ⓑ 没发号的自研局显示了 ${row(`inhouse:${iB.id}`).roundNo} —— 不许回退成别的 id`);
      assert.equal(row(`provider:${pUn.key}`).roundNo, null, 'ⓑ 没发号的三方局显示了一个号 —— 不许回退成别的 id');
      assert.equal(roundNoText(row(`inhouse:${iB.id}`).roundNo), '编号未分配');
      for (const r of all.rounds) {
        if (r.roundNo !== null) assert.match(r.roundNo, /^\d{16}$/, `ⓑ ${r.key} 的注单号形态不对:${r.roundNo}`);
      }
      ok('ⓑ 注单页:自研 / 三方的号与发号那一侧逐局相同,带分隔符显示;没号的局是「编号未分配」');
    }

    // ── ⓒ 注单页搜索 ─────────────────────────────────────────────────────────
    const keysOf = async (roundId: string) => {
      const res = await listAdminRounds({ tenantFilter: { tenantId: A }, roundId, pageSize: '50' });
      return { keys: res.rounds.map((r) => r.key).sort(), total: res.total, rows: res.rounds };
    };
    {
      for (const q of [iA.no!, formatRoundNo(iA.no!)]) {
        const r = await keysOf(q);
        assert.deepEqual(r.keys, [`inhouse:${iA.id}`], `ⓒ 按自研号「${q}」应恰好查到那一局,实际 ${r.keys}`);
        assert.equal(r.total, 1, 'ⓒ 按号查的总数不是 1');
      }
      for (const q of [pN.no!, formatRoundNo(pN.no!)]) {
        const r = await keysOf(q);
        assert.deepEqual(r.keys, [`provider:${pN.key}`], `ⓒ 按三方号「${q}」应恰好查到那一局,实际 ${r.keys}`);
      }
      for (const partial of [iA.no!.slice(0, 15), formatRoundNo(iA.no!).slice(0, 12), iA.no!.slice(2)]) {
        const r = await keysOf(partial);
        assert.deepEqual(r.keys, [], `ⓒ 号的一部分「${partial}」查到了 ${r.keys} —— 不认部分匹配(PRD §3.1)`);
      }
      const byRef = await keysOf(`${TAG}-RN`);
      assert.deepEqual(byRef.keys, [`provider:${pN.key}`], `ⓒ 按对方局号查不到了(D-133 能力保留),实际 ${byRef.keys}`);
      const byLocal = await keysOf(iB.id);
      assert.deepEqual(byLocal.keys, [`inhouse:${iB.id}`], 'ⓒ 按本地局 id 查不到了(改版前就有的能力)');
      assert.deepEqual((await keysOf(iT2.no!)).keys, [], 'ⓒ 别的租户的号在本租户查到了东西');
      ok('ⓒ 注单页搜索:按号(带 / 不带分隔符)恰好那一局 · 号的一部分查不到 · 对方局号 / 本地局 id 照旧能查 · 别的租户的号查不到');
    }

    // ── ⓓ 三方按号查:SQL 的四段过滤 === JS 的 providerRoundKey(gameCode 为 NULL / 空串 / 正常值)──
    {
      for (const [label, p] of [['gameCode 正常', pN], ['gameCode 为 NULL', pNull], ['gameCode 为空串', pEmpty], ['没有 roundRef(txRef 自成一局)', pNoRef]] as const) {
        const r = await keysOf(p.no!);
        assert.deepEqual(r.keys, [`provider:${providerRoundKey(p.bet)}`],
          `ⓓ ${label}:按号查到 ${r.keys},应为 SQL 折出的那一局且键 === JS providerRoundKey(${providerRoundKey(p.bet)})`);
        assert.equal(r.rows[0].roundNo, p.no, `ⓓ ${label}:查到的那一行显示的号不是搜的那个`);
      }
      // bob 与 alice 同局号同 NULL 游戏码:按 alice 的号只出 alice 那一局。
      const r = await keysOf(pNull.no!);
      assert.ok(!r.keys.includes(`provider:${pNullBob.key}`), 'ⓓ 按号查把同局号的另一个玩家也查出来了 —— 只按局号过滤了');
      const d1 = await getAdminRoundDetail({ tenantFilter: { tenantId: A }, key: `provider:${pNull.key}` });
      assert.equal(d1?.roundNo, pNull.no, 'ⓓ 详情抽屉(NULL 游戏码那一局)的注单号不对');
      const d2 = await getAdminRoundDetail({ tenantFilter: { tenantId: A }, key: `inhouse:${iA.id}` });
      assert.equal(d2?.roundNo, iA.no, 'ⓓ 详情抽屉(自研)的注单号不对');
      const d3 = await getAdminRoundDetail({ tenantFilter: { tenantId: A }, key: `provider:${pUn.key}` });
      assert.equal(d3?.roundNo, null, 'ⓓ 详情抽屉:没号的局显示了号');
      ok('ⓓ 三方按号查:NULL / 空串 / 正常游戏码 / 无局号四种形状,SQL 查到的那一局的键 === JS providerRoundKey;同局号的别的玩家不被带出;抽屉的号一致');
    }

    // ── ⓔ 六合彩:一次提交一个号、无组老注一注一号、无号占位、按号只回那一次提交 ─────
    {
      const draw = await prisma.lotteryDraw.create({ data: { tenantId: A, issue: `${TAG}`, status: 'OPEN', closeAt: new Date(Date.now() + 3_600_000) } });
      const lbet = (groupId: string | null, option: string) => prisma.lotteryBet.create({
        data: { tenantId: A, userId: alice.id, drawId: draw.id, play: 'tema', option, oddsMilli: 40_000, amountCents: 100n, groupId },
      });
      const g1 = randomUUID();
      const g2 = randomUUID();
      const g1a = await lbet(g1, '01');
      const g1b = await lbet(g1, '02');
      const g2a = await lbet(g2, '03');
      const legacy = await lbet(null, '04');
      const legacyUn = await lbet(null, '05');
      const issue = (anchorKey: string) => ensureRoundNo(prisma, { tenantId: A, source: 'LOTTERY', anchorKey, userId: alice.id, at: new Date(), tzOffsetMin: TZ });
      const noG1 = await issue(lotteryAnchorKey(g1a));
      const noG2 = await issue(lotteryAnchorKey(g2a));
      const noLegacy = await issue(lotteryAnchorKey(legacy));
      const bets = [g1a, g1b, g2a, legacy, legacyUn];
      const nos = await roundNosByAnchor(prisma, A, 'LOTTERY', bets.map((b) => lotteryAnchorKey(b)));
      const noOf = (b: (typeof bets)[number]) => nos.get(lotteryAnchorKey(b)) ?? null;
      assert.equal(noOf(g1a), noG1); assert.equal(noOf(g1b), noG1, 'ⓔ 同一次提交的两注号不同');
      assert.equal(noOf(g2a), noG2); assert.notEqual(noG1, noG2);
      assert.equal(noOf(legacy), noLegacy, 'ⓔ 无组老注没拿到自己那个号');
      assert.equal(noOf(legacyUn), null, 'ⓔ 没发号的老注显示了号');
      assert.equal(roundNoText(noOf(legacyUn)), '编号未分配');
      const byNo = async (q: string) => {
        const hit = await anchorOfRoundNo(prisma, A, q);
        if (!hit || hit.source !== 'LOTTERY') return [];
        return (await prisma.lotteryBet.findMany({ where: { tenantId: A, ...lotteryBetWhereOfAnchor(hit.anchorKey) }, select: { id: true } }))
          .map((b) => b.id).sort();
      };
      for (const q of [noG1, formatRoundNo(noG1)]) {
        assert.deepEqual(await byNo(q), [g1a.id, g1b.id].sort(), `ⓔ 按号「${q}」没有恰好回那一次提交的两注`);
      }
      assert.deepEqual(await byNo(noLegacy), [legacy.id], 'ⓔ 按老注的号没有恰好回那一注');
      assert.deepEqual(await byNo(noG1.slice(0, 15)), [], 'ⓔ 号的一部分查到了东西');
      // 六合彩的号在游戏注单页查不到(那一页没有六合彩)。
      assert.deepEqual((await keysOf(noG1)).keys, [], 'ⓔ 六合彩的号在游戏注单页查出了东西(应为空,不回落成不筛)');
      ok('ⓔ 六合彩:同一次提交同号 · 无组老注一注一号 · 无号占位 · 按号只回那一次提交 · 游戏注单页查不到它');
    }

    // ── ⓕ 360 抽屉:对方注单经我方下注记录对到那一局的号(D-133)──────────────────
    {
      const cgBet = await providerRound(A, alice.id, { provider: 'cryptogame', gameCode: 'cg:e2ecg', roundRef: `${TAG}-CGR`, txRef: `${TAG}-cgtx`, numbered: true, at: ago(40) });
      // EliteHubz 的我方 txRef 按写侧 `ehTxRef` 的格式**手写**(`{厂商}:{局号}:{交易号}:{Type}`)——
      // 不调被测的连接函数去造,两边同源的话写错了也会对称抵消。
      const ehBet = await providerRound(A, alice.id, { provider: 'elitehubz', gameCode: 'eh:E2E_Fx', roundRef: `${TAG}-EHR`, txRef: `E2E:${TAG}-EHR:${TAG}-ehtx:1`, numbered: true, at: ago(41) });
      const order = (provider: string, orderId: string, roundRef: string, gameCode: string, betTxnId: string) => prisma.providerBetOrder.create({
        data: { provider, tenantId: A, userId: alice.id, orderId, roundRef, gameCode, betTxnId, betAmount: 100n, payout: 0n, betTime: ago(40), settleDate: ago(40) },
      });
      // 对方注单的游戏码是**对方原始码**(没有我方的 `cg:` / `eh:` 前缀)—— 真实数据就长这样。
      const oCg = await order('cryptogame', `${TAG}-cgo`, `${TAG}-CGR`, 'e2ecg', `${TAG}-cgtx`);
      const oEh = await order('elitehubz', `${TAG}-EHR`, `${TAG}-EHR`, 'E2E_Fx', `${TAG}-ehtx`);
      const oOrphan = await order('cryptogame', `${TAG}-orphan`, `${TAG}-CGR`, 'e2ecg', `${TAG}-nope`);
      // 前置(纪律 ②⁶):直接拿对方注单字段拼锚**查不到号** —— 否则「必须经我方下注记录」这条在这个夹具上证伪不了。
      for (const o of [oCg, oEh]) {
        const direct = providerRoundKey({ provider: o.provider, userId: o.userId, gameCode: o.gameCode, roundRef: o.roundRef, txRef: o.betTxnId });
        assert.equal((await roundNosByAnchor(prisma, A, 'PROVIDER', [direct])).size, 0, `前置:${o.provider} 直拼的锚竟然查得到号,夹具区分不出两种写法`);
      }
      const rows = await ordersForUser(A, alice.id);
      const byOrder = new Map(rows.map((r) => [r.orderId, r]));
      assert.equal(byOrder.get(oCg.orderId)?.roundNo, cgBet.no, 'ⓕ cryptogame 注单没对到我方那一局的号');
      assert.equal(byOrder.get(oEh.orderId)?.roundNo, ehBet.no, 'ⓕ EliteHubz 注单没对到我方那一局的号(交易号要按写侧拼法还原)');
      assert.equal(byOrder.get(oOrphan.orderId)?.roundNo, null, 'ⓕ 找不到我方下注的对方注单显示了号');
      for (const r of rows) assert.ok(!('userId' in r), 'ⓕ 360 注单明细的返回里带了内部用户 id(PRD §3.5 只显示号)');
      assert.equal((await ordersForUser(B, alice.id)).length, 0, 'ⓕ 别的租户读到了这个玩家的注单');
      ok('ⓕ 360 抽屉:cryptogame / EliteHubz 注单经我方 BET 对到那一局的号;找不到我方下注的显示占位;返回里没有内部用户 id');

      // ── ⓖ 查号次数固定,不随行数增长 ─────────────────────────────────────────
      counts.RoundNo = 0;
      const page20 = await listAdminRounds({ tenantFilter: { tenantId: A }, pageSize: '20' });
      const n20 = counts.RoundNo;
      counts.RoundNo = 0;
      const page50 = await listAdminRounds({ tenantFilter: { tenantId: A }, pageSize: '50' });
      const n50 = counts.RoundNo;
      assert.equal(page20.rounds.length, 20, `前置:第一页应满 20 行,实际 ${page20.rounds.length}`);
      assert.ok(page50.rounds.length > 20, `前置:大页应多于 20 行,实际 ${page50.rounds.length}`);
      assert.ok(new Set(page20.rounds.map((r) => r.source)).size === 2, '前置:第一页要两条线都有,否则「每条线一次」证不出来');
      assert.ok(n20 <= 2, `ⓖ 注单页 20 行查了 ${n20} 次登记表 —— 应为每条线一次(≤2),不随行数增长`);
      assert.equal(n50, n20, `ⓖ 注单页 ${page50.rounds.length} 行查了 ${n50} 次,20 行查了 ${n20} 次 —— 次数随行数变了`);
      counts.RoundNo = 0; counts.ProviderTransaction = 0;
      const orders = await ordersForUser(A, alice.id);
      assert.ok(orders.filter((o) => o.roundNo).length >= 2, '前置:至少两条注单对得上号');
      assert.ok(counts.RoundNo <= 1 && counts.ProviderTransaction <= 1,
        `ⓖ 360 注单 ${orders.length} 条查了登记表 ${counts.RoundNo} 次、流水表 ${counts.ProviderTransaction} 次 —— 应各一次`);
      ok(`ⓖ 查号次数固定:注单页 20 行 ${n20} 次 / ${page50.rounds.length} 行 ${n50} 次;360 注单登记表 ${counts.RoundNo} 次、流水表 ${counts.ProviderTransaction} 次`);
    }

    console.log(`\n✅ e2e-roundno-admin 全绿(${passed} 条)`);
  } finally {
    for (const t of created) await cleanup(t);
    await prisma.$disconnect();
  }
}

main().catch(async (e) => {
  console.error(e);
  // main 里的 finally 已收尾;这里只兜「造数阶段就炸了」的情形(那时还没进 try)。
  for (const t of created) await cleanup(t).catch(() => {});
  process.exit(1);
});
