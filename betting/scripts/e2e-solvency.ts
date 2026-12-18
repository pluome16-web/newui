// 偿付能力核对 E2E(betting_test 专用)。批五(2026-08-25);2026-09-28 新口径扩充(战役「对账优化」T13a,
// PRD reconciliation-system §3.15 + 台账 D-570)。
//
// 取数用**注入桩**(BalanceFetcher 是显式参数,正是为此设计):真实取数打外网 RPC,
// 在测试里既慢又不可断言;桩把"链上有多少钱"变成可控事实,验证的是从地址集、
// 负债口径、判定到落库与告警的**整条链**。真实 RPC 通不通由运维在生产配好后
// 看服务状况页的这一行(「部分链没查到」会黄)。
//
// ── 新口径段(T13a)证明什么 ────────────────────────────────────────────────
// ① 测量工具:玩家余额 · 未决提现 · 返佣(一正一负)· 返水(超门槛 / 门槛以下 / 领过后欠着)· 锁定奖金
//    → 真实跑 `runSolvencyCheck` → 快照每个分项 = 脚本**自己从库里逐人现算**的值;负债合计 = 四项之和。
// ② 冻结:未关 `token_frozen`(国库地址上的 USDT)→ 该额从可用资产挪到冻结资产;同一(地址, 代币)两张
//    未关单只扣一次;单关掉后下一轮计回可用。
// ③ 法币:经真实入账路径(`creditFiatDeposit`)入账 + 冲正(`reverseDeposit`)→ 资产不足时判
//    「核不了 · 有法币入账」、净入金 = 入账 − 冲正;从未有法币入账的租户同样资产不足 → 资不抵债 + 告警条件成立。
// ④ 没有已知地址 → 核不了 · 没有已知地址。
// ⑤ 隔离:租户 B 的返佣 / 返水 / 冻结单(指向 A 的地址)/ 法币入账不进 A 的数。
// ⑥ 平台信号:`cronDegraded` 的 solvency-check 对四种结论的黄 / 不黄。
// ⑦ 不动钱:每一轮核对前后,夹具租户的分录数与每个账户余额逐个不变。
//
// 共享库口径(L-189 / L-170):`runSolvencyCheck` 传 `onlyTenantIds` 只跑本脚本的租户,
// 不替别的会话的租户写 `solvency:` / 归集快照;夹具租户名下的 SystemState 行收尾时删掉并回查为 0。
//
// 运行:node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-solvency.ts

import type { Tenant } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { checkTenantSolvency, runSolvencyCheck } from '../src/lib/solvency';
import { solvencyVerdict } from '../src/lib/solvencySpec';
import { setTreasuryAddresses } from '../src/lib/custody';
import { networkConfig } from '../src/lib/networks';
import { accrueClaimable, grantLockedBonus, keys } from '../src/lib/rewards';
import { reverseReferralForRound } from '../src/lib/referrals';
import { claimRebate } from '../src/lib/rebateClaim';
import { reverseRebateForAnchors } from '../src/lib/rebateAccrual';
import { requestWithdrawal } from '../src/lib/withdrawals';
import { creditFiatDeposit, reverseDeposit } from '../src/lib/deposits';
import { openOrRecur } from '../src/lib/reconExceptions';
import { reconExceptionKind } from '../src/lib/reconExceptionSpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import type { BalanceFetcher } from '../src/lib/solvency';
import type { SweepChainScanner, SweepReceiptFetcher } from '../src/lib/sweepVerify';
import type { OpsAlert } from '../src/lib/opsAlertSpec';
import { runE2E, trackTenant, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

const ADDR = '0x00000000000000000000000000000000000t0001'.replace('t', 'a');
const STAMP = Date.now();
const fixtureTenantIds: string[] = [];

async function mkTenant(tag: string, config: Record<string, unknown> = {}): Promise<Tenant> {
  const t = await prisma.tenant.create({ data: { slug: `e2e-solv-${tag}-${STAMP}`, name: `Solvency E2E ${tag}`, config: config as object } });
  trackTenant(t.id); // 建完立刻登记,异常出口也清
  fixtureTenantIds.push(t.id);
  return t;
}
const mkUser = (tenantId: string, n: string) =>
  prisma.user.create({ data: { tenantId, username: `solv-${n}-${STAMP}`, passwordHash: 'x'.repeat(60) } });
const reload = (id: string) => prisma.tenant.findUniqueOrThrow({ where: { id } });

/** 玩家入金(夹具):EXTERNAL → USER。只为让后面的提现 / 冲正有钱可扣。 */
async function seedBalance(tenantId: string, userId: string, cents: bigint) {
  await prisma.$transaction(async (tx) => {
    const ua = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-solvency 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT', reference: `e2e-solv-seed:${userId}`,
      postings: [{ account: ext, amount: -cents }, { account: ua, amount: cents }],
    });
  });
}

// ── 链上余额桩 ──────────────────────────────────────────────────────────────
// 按**真实入参**(链, 地址, 代币合约)查一张表;表里没有的组合一律 0(= 这个地址上没有这个币)。
// 承重入参是这三样:喂错任何一样都必须查不到(下面 ⓪ 有直接断言)。`failNetworks` 里的链整条抛错。
const ETH = networkConfig('ETHEREUM');
const TOKEN = (sym: string) => {
  const t = ETH.tokens.find((x) => x.symbol === sym);
  if (!t) throw new Error(`ETHEREUM 没有 ${sym}`);
  return t;
};
const USDT = TOKEN('USDT');
const USDC = TOKEN('USDC');
const chainTable = new Map<string, bigint>(); // key → token base units
const failNetworks = new Set<string>();
const chainKey = (network: string, address: string, contract: string) => `${network}|${address.toLowerCase()}|${contract.toLowerCase()}`;
function setChainCents(network: string, address: string, token: { contract: string; decimals: number }, cents: bigint) {
  chainTable.set(chainKey(network, address, token.contract), cents * 10n ** BigInt(token.decimals - 2));
}
const stubFetch: BalanceFetcher = async ({ network, address, tokenContract }) => {
  if (failNetworks.has(network)) throw new Error(`${network} RPC 挂了(桩)`);
  return chainTable.get(chainKey(network, address, tokenContract)) ?? 0n;
};
// 归集验真 / 补录的取数面也注入桩:夹具租户没有归集单、也没有入过账的充值地址,这两条本该一次都不被调到;
// 真被调到就抛错 —— 不许悄悄打外网。
const stubReceipt: SweepReceiptFetcher = async () => { throw new Error('本 E2E 不该走到归集验真取数'); };
const stubScanner: SweepChainScanner = {
  head: async () => { throw new Error('本 E2E 不该走到归集补录扫描'); },
  transfersTo: async () => { throw new Error('本 E2E 不该走到归集补录扫描'); },
};
const alerts: Array<{ key: string; failing: boolean }> = [];
const captureAlert = async (a: OpsAlert, failing: boolean) => { alerts.push({ key: a.key, failing }); };

/** ⑦ 的指纹:夹具租户的分录数 + 每个账户的余额(逐个)。核对一轮前后必须一字不差。 */
async function moneyFingerprint(): Promise<string> {
  const [entries, accounts] = await Promise.all([
    prisma.journalEntry.count({ where: { tenantId: { in: fixtureTenantIds } } }),
    prisma.account.findMany({ where: { tenantId: { in: fixtureTenantIds } }, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
  ]);
  return `${entries}|${accounts.map((a) => `${a.id}:${a.balance}`).join(',')}`;
}

let rounds = 0;
let moneyMoved = 0;
/** 真实跑一轮每日核对(只跑本脚本的租户),并顺带做 ⑦ 的前后比对。 */
async function runRound(ids: string[]) {
  alerts.length = 0;
  const before = await moneyFingerprint();
  const summary = await runSolvencyCheck(stubFetch, stubReceipt, stubScanner, async () => 0n,
    { onlyTenantIds: ids, reportConditionFn: captureAlert });
  const after = await moneyFingerprint();
  rounds++;
  if (before !== after) moneyMoved++;
  return summary;
}

type Snap = Record<string, unknown>;
async function snapshotOf(tenantId: string): Promise<Snap> {
  const row = await prisma.systemState.findUnique({ where: { key: `solvency:${tenantId}` } });
  return row ? JSON.parse(row.value) as Snap : {};
}

/** 期望值:**脚本自己从库里逐人现算**(不调被测函数、不写死)。 */
async function expectedOf(tenantId: string) {
  const [users, wds, refs, rebates, bonuses, fiat] = await Promise.all([
    prisma.account.findMany({ where: { tenantId, type: 'USER' }, select: { balance: true } }),
    prisma.transaction.findMany({ where: { tenantId, type: 'WITHDRAWAL' }, select: { amount: true, status: true } }),
    prisma.account.findMany({ where: { tenantId, type: 'REFERRAL' }, select: { userId: true, balance: true } }),
    prisma.rebateSettlement.findMany({ where: { tenantId }, select: { userId: true, rebateCents: true, claimedCents: true } }),
    prisma.account.findMany({ where: { tenantId, type: 'BONUS' }, select: { balance: true } }),
    prisma.depositOrder.findMany({ where: { tenantId, method: 'FIAT' }, select: { status: true, creditedUsdCents: true } }),
  ]);
  const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
  const perUser = (rows: Array<{ userId: string | null; v: bigint }>) => {
    const m = new Map<string, bigint>();
    for (const r of rows) m.set(r.userId ?? '', (m.get(r.userId ?? '') ?? 0n) + r.v);
    return sum([...m.values()].map((v) => (v > 0n ? v : 0n)));
  };
  const playerBalance = sum(users.map((u) => u.balance));
  const pendingWithdrawal = sum(wds.filter((w) => w.status === 'PENDING' || w.status === 'PROCESSING').map((w) => w.amount));
  const pendingReferral = perUser(refs.map((r) => ({ userId: r.userId, v: r.balance })));
  const pendingRebate = perUser(rebates.map((r) => ({ userId: r.userId, v: r.rebateCents - r.claimedCents })));
  const fiatCredited = fiat.filter((o) => o.status === 'CREDITED' || o.status === 'REVERSED');
  return {
    playerBalance, pendingWithdrawal, pendingReferral, pendingRebate,
    total: playerBalance + pendingWithdrawal + pendingReferral + pendingRebate,
    lockedBonus: sum(bonuses.map((b) => b.balance)),
    hasFiat: fiatCredited.length > 0,
    fiatNet: sum(fiatCredited.map((o) => o.creditedUsdCents)) - sum(fiatCredited.filter((o) => o.status === 'REVERSED').map((o) => o.creditedUsdCents)),
  };
}

async function main() {
  // 收尾:夹具租户名下的 SystemState 行(solvency: / sweep-bychain: 等,被测代码写的)删掉并回查为 0。
  // 登记在租户之前 —— 清理后登记的先跑,所以它最后跑,租户已删也不影响按 id 删键。
  onCleanup('夹具租户的 SystemState 行', async () => {
    const where = { OR: fixtureTenantIds.map((id) => ({ key: { contains: id } })) };
    if (fixtureTenantIds.length === 0) return;
    await prisma.systemState.deleteMany({ where });
    console.log(`收尾回查:夹具租户名下 SystemState 剩 ${await prisma.systemState.count({ where })} 行;`
      + `夹具租户剩 ${await prisma.tenant.count({ where: { id: { in: fixtureTenantIds } } })} 个`);
  });

  await legacyBlock();
  await newRulesBlock();
  console.log(failedCount ? `\n偿付能力 E2E:${failedCount} 条失败\n` : '\n偿付能力 E2E:全部通过\n');
}

// ═══════════════════════════════════════════════════════════════════════════
// 原有断言(批五 / 2026-09-02 #4),口径调整只有两处:「没有已知地址」的级别改名、缺口按美元写。
// ═══════════════════════════════════════════════════════════════════════════
async function legacyBlock() {
  // 启用一条链(liveNetworks 由 custody.enabled + xpub verified 决定 —— 直接写 config,
  // 绕过握手流程:本用例验的是核对链路,不是托管开通流程)
  const tenant = await mkTenant('legacy', {
    custody: { enabled: ['ARBITRUM_SEPOLIA'], evm: { xpub: 'x', address0: '0x0', verified: true } },
  });
  const user = await mkUser(tenant.id, 'legacy-u');
  // 负债:玩家有 $100
  await seedBalance(tenant.id, user.id, 10_000n);

  const fetcherOf = (cents: bigint | 'fail'): BalanceFetcher => async () => {
    if (cents === 'fail') throw new Error('RPC 挂了');
    return cents * 10_000n; // USDC 6 位小数:1 分 = 10^4 base units
  };

  // ── ① 没配任何地址 → 核不了 · 没有已知地址,不报警 ─────────────────────
  let t = await reload(tenant.id);
  const r1 = await checkTenantSolvency(t, fetcherOf(999_999n));
  check('原①没配地址 → 核不了 · 没有已知地址(原 skipped;选填的含义:不配不报警)',
    r1.level === 'unverified' && r1.unverifiedReason === 'no_known_addresses', `${r1.level}/${r1.unverifiedReason}`);
  check('原①没配地址时没有资产数字(不显示 $0 误导)', r1.assetsCents === null);

  // ── ② 登记地址 + 余额充足 → ok ───────────────────────────────────────
  await setTreasuryAddresses(tenant.id, 'EVM', [ADDR]);
  t = await reload(tenant.id);
  const r2 = await checkTenantSolvency(t, fetcherOf(20_000n)); // $200 ≥ $100
  check('原②资产 $200 ≥ 负债 $100 → ok', r2.level === 'ok', `${r2.level}:${r2.detail.slice(0, 40)}`);
  check('原②资产数额换算对(代币最小单位 → USD 分)', r2.assetsCents === 20_000n, `${r2.assetsCents}`);
  check('原②负债口径对', r2.liabilitiesCents === 10_000n, `${r2.liabilitiesCents}`);

  // ── ③ 余额不足 → insolvent ───────────────────────────────────────────
  const r3 = await checkTenantSolvency(t, fetcherOf(4_000n)); // $40 < $100
  check('原③资产 $40 < 负债 $100 → insolvent', r3.level === 'insolvent', r3.level);
  check('原③说明里带缺口(按美元)', /缺口 \$60\.00/.test(r3.detail), r3.detail.slice(0, 80));

  // ── ④ 取数失败 → 不下坏结论,失败绝不当 0 ────────────────────────────
  const r4 = await checkTenantSolvency(t, fetcherOf('fail'));
  check('原④RPC 失败 → 核不了 · 部分链没查到(不下结论)', r4.level === 'unverified' && r4.unverifiedReason === 'partial_chains', `${r4.level}/${r4.unverifiedReason}`);
  check('原④失败时绝不判资不抵债(下界低于负债 ≠ 资不抵债)', r4.level !== 'insolvent', r4.level);
  check('原④要报出是哪几条链没查到(页面据此标成"≥")', r4.failedNetworks.length > 0, r4.failedNetworks.join('、'));
  check('原④失败的链一分钱都不计入(半条链的和比"没有"更危险)', r4.assetsCents === 0n, `${r4.assetsCents}`);

  // ── ④′ 部分失败但已查到的就已经够 → ok 成立 ──────────────────────────
  const r4b = solvencyVerdict({ ...r4, assetsCents: 99_999n, failedNetworks: ['Tron (TRC20)'], fetchFailures: 1 });
  check('原④′下界已盖过负债 → ok,哪怕有链没查到', r4b.level === 'ok', `${r4b.level}:${r4b.detail.slice(0, 40)}`);

  // ── ⑤ 地址格式闸 ─────────────────────────────────────────────────────
  const bad = await setTreasuryAddresses(tenant.id, 'EVM', ['not-an-address']).then(() => null, (e: Error) => e.message);
  check('原⑤坏地址被拒(错的地址算出来的资产是别人的钱)', bad !== null && /不是合法/.test(bad), bad ?? '(没拒)');
  await setTreasuryAddresses(tenant.id, 'EVM', [ADDR, ADDR.toUpperCase().replace('0X', '0x')]);
  t = await reload(tenant.id);
  const r5 = await checkTenantSolvency(t, fetcherOf(20_000n));
  check('原⑤大小写不同的同一地址去重(不去重 = 同一笔钱算两遍)', r5.addressesChecked === 1, `${r5.addressesChecked} 个`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 新口径(T13a)
// ═══════════════════════════════════════════════════════════════════════════
async function newRulesBlock() {
  const ethCustody = { custody: { enabled: ['ETHEREUM'], evm: { xpub: 'x', address0: '0x0', verified: true } } };
  const A_ADDR = '0x00000000000000000000000000000000000a0a0a';
  const B_ADDR = '0x00000000000000000000000000000000000b0b0b';
  const C_ADDR = '0x00000000000000000000000000000000000c0c0c';
  const E_ADDR = '0x00000000000000000000000000000000000e0e0e';
  const A = await mkTenant('a', ethCustody);
  const B = await mkTenant('b', ethCustody);
  const C = await mkTenant('c', ethCustody);
  const D = await mkTenant('d');
  const E = await mkTenant('e', { custody: { enabled: ['ETHEREUM', 'ARBITRUM_SEPOLIA'], evm: { xpub: 'x', address0: '0x0', verified: true } } });
  await setTreasuryAddresses(A.id, 'EVM', [A_ADDR]);
  await setTreasuryAddresses(B.id, 'EVM', [B_ADDR]);
  await setTreasuryAddresses(C.id, 'EVM', [C_ADDR]);
  await setTreasuryAddresses(E.id, 'EVM', [E_ADDR]);
  const ALL = [A.id, B.id, C.id, D.id, E.id];

  // ⓪ 桩自证:按真实入参返回,喂错承重入参(地址 / 合约 / 链)必须查不到
  setChainCents('ETHEREUM', A_ADDR, USDT, 30_000n);
  const probe = (network: string, address: string, contract: string) =>
    stubFetch({ network: network as 'ETHEREUM', address, tokenContract: contract, rpcUrl: null, tronApiKey: null });
  check('⓪桩:对的(链, 地址, 合约)查得到', (await probe('ETHEREUM', A_ADDR, USDT.contract)) === 30_000n * 10_000n);
  check('⓪桩:换一个地址查不到', (await probe('ETHEREUM', B_ADDR, USDT.contract)) === 0n);
  check('⓪桩:同一地址换一个币查不到', (await probe('ETHEREUM', A_ADDR, USDC.contract)) === 0n);
  check('⓪桩:同一地址同一合约换一条链查不到', (await probe('ARBITRUM', A_ADDR, USDT.contract)) === 0n);

  // ── 造数:租户 A ─────────────────────────────────────────────────────────
  const [u1, u2, u3] = [await mkUser(A.id, 'a1'), await mkUser(A.id, 'a2'), await mkUser(A.id, 'a3')];
  await seedBalance(A.id, u1.id, 10_000n);
  await seedBalance(A.id, u2.id, 5_000n);
  // 未决提现:真实提现申请入口(非链上出款,network=null)。钱在申请那一刻从玩家账上扣走。
  await requestWithdrawal({ tenantId: A.id, userId: u2.id, usdAmount: 2_000n, payoutCurrency: 'USD', payoutAmount: '20', rate: 1, network: null });
  // 返佣:u1 正 $12(真实计提原语 accrueClaimable);u2 先计提 $5,再经真实冲回路径
  // `reverseReferralForRound`(撤单冲回佣金)冲回 $13 → 余额 −$8 = 欠平台。
  await prisma.$transaction((tx) => accrueClaimable(tx, {
    tenantId: A.id, userId: u1.id, amountCents: 1_200n, reason: 'referral_commission', account: 'REFERRAL',
    idempotencyKey: keys.referralDaily(u1.id, '2026-09-27', 'USD'), budgetRef: { kind: 'none', reason: 'e2e-solvency' }, sourceType: 'referral',
  }));
  await prisma.$transaction((tx) => accrueClaimable(tx, {
    tenantId: A.id, userId: u2.id, amountCents: 500n, reason: 'referral_commission', account: 'REFERRAL',
    idempotencyKey: keys.referralDaily(u2.id, '2026-09-27', 'USD'), budgetRef: { kind: 'none', reason: 'e2e-solvency' }, sourceType: 'referral',
  }));
  const roundId = `e2e-solv-round-${STAMP}`;
  await prisma.referralEarning.create({ data: { tenantId: A.id, referrerId: u2.id, refereeId: u1.id, roundId, currency: 'USD', amount: 1_300n, basisBps: 100 } });
  await prisma.$transaction((tx) => reverseReferralForRound(tx, A.id, roundId));
  // 返水:计数器行由夹具直接写(真实计提 `accrueRealtimeRebate` 要一整套场馆费率配置,与本卡无关);
  // 领取与冲正走真实路径 `claimRebate` / `reverseRebateForAnchors`。
  //   u1:$25 未领(超过 $10 门槛)· u2:$3 未领(门槛以下,也要算)·
  //   u3:$15 已领 → 冲正减 $5(已领 > 计提 = 欠 $5)→ 又计提 $2 未领 → 按人合计 −$3 → 夹 0。
  const rs = (userId: string, dateKey: string, groupKey: string, rebateCents: bigint) =>
    prisma.rebateSettlement.create({ data: { tenantId: A.id, userId, dateKey, groupKey, groupName: groupKey, mode: 'realtime', turnoverCents: rebateCents * 100n, rebateCents } });
  await rs(u1.id, '2026-09-26', 'rt:e2e', 2_500n);
  await rs(u2.id, '2026-09-26', 'rt:e2e', 300n);
  await rs(u3.id, '2026-09-25', 'rt:e2e', 1_500n);
  await prisma.rebateAccrualLog.create({ data: { tenantId: A.id, userId: u3.id, anchor: `e2e-solv-anchor-${STAMP}`, grantedCents: 500n, turnoverCents: 50_000n, dateKey: '2026-09-25', groupKey: 'rt:e2e' } });
  const claimed = await claimRebate(await reload(A.id), u3.id);
  check('造数:u3 真实领取返水 $15', claimed.amountCents === 1_500n, `${claimed.amountCents}`);
  const rev = await prisma.$transaction((tx) => reverseRebateForAnchors(tx, { tenantId: A.id, userId: u3.id, anchors: [`e2e-solv-anchor-${STAMP}`], dateKey: '2026-09-25' }));
  check('造数:u3 那笔返水被真实冲正路径减掉 $5', rev.reversedCents === 500n, `${rev.reversedCents}`);
  await rs(u3.id, '2026-09-26', 'rt:e2e', 200n);
  // 锁定奖金:真实发放原语 grantLockedBonus($7,或有负债)
  await prisma.$transaction((tx) => grantLockedBonus(tx, {
    tenantId: A.id, userId: u1.id, amountCents: 700n, reason: 'bonus_grant',
    idempotencyKey: `e2e-solv-bonus-${STAMP}`, budgetRef: { kind: 'none', reason: 'e2e-solvency' }, sourceType: 'manual',
    wageringRequiredCents: 7_000n, expiryDays: 7,
  }));

  // ── 造数:租户 B(⑤ 隔离用:B 的每一类数据都非零,且冻结单指向 A 的地址)─────────
  const b1 = await mkUser(B.id, 'b1');
  await seedBalance(B.id, b1.id, 1_000n);
  await prisma.$transaction((tx) => accrueClaimable(tx, {
    tenantId: B.id, userId: b1.id, amountCents: 5_000n, reason: 'referral_commission', account: 'REFERRAL',
    idempotencyKey: keys.referralDaily(b1.id, '2026-09-27', 'USD'), budgetRef: { kind: 'none', reason: 'e2e-solvency' }, sourceType: 'referral',
  }));
  await prisma.rebateSettlement.create({ data: { tenantId: B.id, userId: b1.id, dateKey: '2026-09-26', groupKey: 'rt:e2e', groupName: 'rt:e2e', mode: 'realtime', rebateCents: 4_000n } });
  const frozenInput = (tenantId: string, dedupeKey: string, address: string) => ({
    tenantId, source: 'SYSTEM' as const, dimension: 'D04', kind: reconExceptionKind('token_frozen'), dedupeKey,
    actor: null, actorLabel: 'e2e-solvency',
    oursSnapshot: { role: 'treasury', address, tokenContract: USDT.contract, symbol: 'USDT' },
    theirsSnapshot: { network: 'ETHEREUM', role: 'treasury', address, tokenContract: USDT.contract, symbol: 'USDT', frozenBalanceUsdCents: '1' },
  });
  // 差错单带备注子表(外键),租户整删时要多转几轮、Prisma 会刷几段 FK 报错噪音 —— 先按夹具租户删掉。
  // 后登记的先跑,所以它在删租户之前跑。
  onCleanup('夹具租户的差错单', async () => {
    await prisma.reconExceptionNote.deleteMany({ where: { tenantId: { in: ALL } } });
    await prisma.reconException.deleteMany({ where: { tenantId: { in: ALL } } });
  });
  // 开单用真实建单入口 openOrRecur(D04 系统单)。B 的这张故意指向 **A 的地址** —— A 不许因此扣钱。
  await openOrRecur(frozenInput(B.id, `e2e-solv-frozen-b-${STAMP}`, A_ADDR));
  const bFiat = await prisma.depositOrder.create({ data: { tenantId: B.id, userId: b1.id, method: 'FIAT', channel: 'mock-fiat-bank', requestedCurrency: 'USD', requestedAmount: '50' } });
  await creditFiatDeposit({ orderId: bFiat.id, tenantId: B.id, via: 'webhook' });

  // 链上:A 国库 USDT $300 + USDC $50;B 国库 USDT $1000
  setChainCents('ETHEREUM', A_ADDR, USDT, 30_000n);
  setChainCents('ETHEREUM', A_ADDR, USDC, 5_000n);
  setChainCents('ETHEREUM', B_ADDR, USDT, 100_000n);

  // ══ ① 测量工具 ═══════════════════════════════════════════════════════════
  await runRound([A.id, B.id]);
  const exA = await expectedOf(A.id);
  const sA = await snapshotOf(A.id);
  check('①造数到位:u1 $100 + u2 $50 − 提现 $20 + u3 领的 $15 = 玩家余额 $145', exA.playerBalance === 14_500n, `${exA.playerBalance}`);
  check('①造数到位:返佣逐人夹 0 = $12(u2 的 −$8 不抵)', exA.pendingReferral === 1_200n, `${exA.pendingReferral}`);
  check('①造数到位:返水逐人夹 0 = $25 + $3 + 0 = $28', exA.pendingRebate === 2_800n, `${exA.pendingRebate}`);
  check('①快照 玩家余额 = 逐人现算', sA.playerBalanceCents === exA.playerBalance.toString(), `${sA.playerBalanceCents} vs ${exA.playerBalance}`);
  check('①快照 未决提现 = 逐单现算', sA.pendingWithdrawalCents === exA.pendingWithdrawal.toString(), `${sA.pendingWithdrawalCents} vs ${exA.pendingWithdrawal}`);
  check('①快照 待领返佣 = 逐人现算(负值不抵别人)', sA.pendingReferralCents === exA.pendingReferral.toString(), `${sA.pendingReferralCents} vs ${exA.pendingReferral}`);
  check('①快照 待领返水 = 逐人现算(按人夹 0,门槛以下计入)', sA.pendingRebateCents === exA.pendingRebate.toString(), `${sA.pendingRebateCents} vs ${exA.pendingRebate}`);
  check('①快照 锁定奖金(或有)= 逐户现算', sA.lockedBonusCents === exA.lockedBonus.toString() && exA.lockedBonus === 700n, `${sA.lockedBonusCents} vs ${exA.lockedBonus}`);
  check('①快照 负债合计 = 四项之和', sA.liabilitiesCents === exA.total.toString()
    && BigInt(sA.liabilitiesCents as string) === BigInt(sA.playerBalanceCents as string) + BigInt(sA.pendingWithdrawalCents as string)
      + BigInt(sA.pendingReferralCents as string) + BigInt(sA.pendingRebateCents as string), `${sA.liabilitiesCents} vs ${exA.total}`);
  check('①锁定奖金不在负债合计里', BigInt(sA.liabilitiesCents as string) === exA.total && exA.total === 20_500n, `${sA.liabilitiesCents}`);
  check('①A 资产 $350 ≥ 负债 $205 → 覆盖', sA.level === 'ok' && sA.assetsCents === '35000', `${sA.level} ${sA.assetsCents}`);
  check('①判定文案按美元、不出现「N 分」', typeof sA.detail === 'string' && /\$205\.00/.test(sA.detail) && !/\d\s*分/.test(sA.detail), String(sA.detail).slice(0, 80));

  // ══ ⑤ 隔离(第一段:B 的返佣 / 返水 / 冻结单 / 法币都在,A 的数不含它们)═══════
  const exB = await expectedOf(B.id);
  check('⑤前提:B 的返佣 / 返水 / 法币都非零(否则隔离断言是空转)', exB.pendingReferral === 5_000n && exB.pendingRebate === 4_000n && exB.hasFiat, JSON.stringify({ r: `${exB.pendingReferral}`, b: `${exB.pendingRebate}`, f: exB.hasFiat }));
  check('⑤A 的待领返佣不含 B 的', sA.pendingReferralCents === '1200', `${sA.pendingReferralCents}`);
  check('⑤A 的待领返水不含 B 的', sA.pendingRebateCents === '2800', `${sA.pendingRebateCents}`);
  check('⑤B 的冻结单指向 A 的地址,A 一分不扣', sA.frozenCents === '0', `${sA.frozenCents}`);
  check('⑤B 的法币入账不让 A 变成「有法币入账」', sA.hasFiatDeposits === false && sA.fiatNetDepositCents === '0', `${sA.hasFiatDeposits} ${sA.fiatNetDepositCents}`);
  const sB = await snapshotOf(B.id);
  check('⑤B 自己的数照算(返佣 $50、返水 $40、法币净入金 $50)', sB.pendingReferralCents === '5000' && sB.pendingRebateCents === '4000' && sB.fiatNetDepositCents === '5000', `${sB.pendingReferralCents} ${sB.pendingRebateCents} ${sB.fiatNetDepositCents}`);

  // ══ ② 冻结 ═══════════════════════════════════════════════════════════════
  const f1 = await openOrRecur(frozenInput(A.id, `e2e-solv-frozen-a1-${STAMP}`, A_ADDR));
  // 同一(地址, 代币)第二张未关单(另一个事实键;地址写成大写校验和形态 —— 库里真有两种写法)
  const f2 = await openOrRecur(frozenInput(A.id, `e2e-solv-frozen-a2-${STAMP}`, A_ADDR.toUpperCase().replace('0X', '0x')));
  await runRound([A.id]);
  const s2 = await snapshotOf(A.id);
  check('②冻结的 USDT $300 挪进冻结资产', s2.frozenCents === '30000', `${s2.frozenCents}`);
  check('②同一(地址, 代币)两张未关单只扣一次:可用资产 = $350 − $300 = $50', s2.assetsCents === '5000', `${s2.assetsCents}`);
  const lines = (s2.frozenLines as Array<Record<string, string>>) ?? [];
  check('②冻结明细逐地址逐币一行,金额取本轮链上读数', lines.length === 1 && lines[0].symbol === 'USDT' && lines[0].cents === '30000'
    && lines[0].address.toLowerCase() === A_ADDR && lines[0].network === 'ETHEREUM', JSON.stringify(lines));
  check('②同一地址上没冻结的 USDC 仍算可用', s2.assetsCents === '5000');
  check('②可用 $50 < 负债 $205,且 A 从未有法币入账 → 资不抵债', s2.level === 'insolvent', `${s2.level}`);
  check('②资不抵债的告警条件成立(solvency:<A>)', alerts.some((a) => a.key === `solvency:${A.slug}` && a.failing), JSON.stringify(alerts));
  // 单关掉(夹具直接改状态 —— 关单是运营的动作,真实关单入口要求带证据型原因与凭据,与偿付口径无关)
  await prisma.reconException.updateMany({ where: { tenantId: A.id, id: { in: [f1.exception.id, f2.exception.id] } }, data: { status: 'CLOSED', closedAt: new Date() } });
  await runRound([A.id]);
  const s2b = await snapshotOf(A.id);
  check('②单关掉后下一轮计回可用:冻结 0、可用 $350、覆盖', s2b.frozenCents === '0' && s2b.assetsCents === '35000' && s2b.level === 'ok', `${s2b.frozenCents} ${s2b.assetsCents} ${s2b.level}`);
  check('②恢复后告警条件解除', alerts.some((a) => a.key === `solvency:${A.slug}` && !a.failing), JSON.stringify(alerts));

  // ══ ③ 法币 ═══════════════════════════════════════════════════════════════
  // A:经真实入账路径入账两笔法币($300 u1、$100 u2),再真实冲正 u2 那笔。
  const fa1 = await prisma.depositOrder.create({ data: { tenantId: A.id, userId: u1.id, method: 'FIAT', channel: 'mock-fiat-bank', requestedCurrency: 'USD', requestedAmount: '300' } });
  const fa2 = await prisma.depositOrder.create({ data: { tenantId: A.id, userId: u2.id, method: 'FIAT', channel: 'mock-fiat-bank', requestedCurrency: 'USD', requestedAmount: '100' } });
  await creditFiatDeposit({ orderId: fa1.id, tenantId: A.id, via: 'webhook' });
  await creditFiatDeposit({ orderId: fa2.id, tenantId: A.id, via: 'webhook' });
  await reverseDeposit({ orderId: fa2.id, tenantId: A.id, reason: 'e2e-solvency 冲正' });
  // C:从未有法币入账,一个玩家 $100,国库只有 $10
  const c1 = await mkUser(C.id, 'c1');
  await seedBalance(C.id, c1.id, 10_000n);
  setChainCents('ETHEREUM', C_ADDR, USDT, 1_000n);
  // A 的链上压到 $10(远低于负债)
  setChainCents('ETHEREUM', A_ADDR, USDT, 1_000n);
  setChainCents('ETHEREUM', A_ADDR, USDC, 0n);
  await runRound([A.id, C.id]);
  const s3 = await snapshotOf(A.id);
  const exA3 = await expectedOf(A.id);
  check('③A 资产不足且有法币入账 → 核不了 · 有法币入账(不是资不抵债)', s3.level === 'unverified' && s3.unverifiedReason === 'fiat_deposits', `${s3.level}/${s3.unverifiedReason}`);
  check('③法币净入金 = 入账 $400 − 冲正 $100 = $300(逐单现算)', s3.fiatNetDepositCents === exA3.fiatNet.toString() && exA3.fiatNet === 30_000n, `${s3.fiatNetDepositCents} vs ${exA3.fiatNet}`);
  check('③快照带「有法币入账」', s3.hasFiatDeposits === true);
  check('③A 的告警条件不成立(核不了不报资不抵债)', alerts.some((a) => a.key === `solvency:${A.slug}` && !a.failing) && !alerts.some((a) => a.key === `solvency:${A.slug}` && a.failing), JSON.stringify(alerts));
  const s3c = await snapshotOf(C.id);
  check('③C 从未有法币入账、同样资产不足 → 资不抵债', s3c.level === 'insolvent', `${s3c.level}`);
  check('③C 资不抵债的告警条件成立', alerts.some((a) => a.key === `solvency:${C.slug}` && a.failing), JSON.stringify(alerts));

  // ══ ④ 没有已知地址 ═══════════════════════════════════════════════════════
  const d1 = await mkUser(D.id, 'd1');
  await seedBalance(D.id, d1.id, 10_000n);
  await runRound([D.id]);
  const s4 = await snapshotOf(D.id);
  check('④没有已知地址 → 核不了 · 没有已知地址', s4.level === 'unverified' && s4.unverifiedReason === 'no_known_addresses', `${s4.level}/${s4.unverifiedReason}`);
  check('④没有资产数字(不显示 $0)', s4.assetsCents === null && s4.frozenCents === null);
  check('④不报资不抵债', !alerts.some((a) => a.failing));

  // ══ ⑥ 平台信号 ═══════════════════════════════════════════════════════════
  const e1 = await mkUser(E.id, 'e1');
  await seedBalance(E.id, e1.id, 10_000n);
  setChainCents('ETHEREUM', E_ADDR, USDT, 100n); // 查到的下界 $1,不够
  failNetworks.add('ARBITRUM_SEPOLIA');
  const pred = DEGRADED_OF['solvency-check'];
  const all = await runRound(ALL);
  const s6e = await snapshotOf(E.id);
  check('⑥E 有链没查到且下界不够 → 核不了 · 部分链没查到', s6e.level === 'unverified' && s6e.unverifiedReason === 'partial_chains', `${s6e.level}/${s6e.unverifiedReason}`);
  check('⑥五个租户一轮:覆盖 1 · 资不抵债 1 · 部分链 1 · 法币 1 · 没地址 1(分开计数)',
    all.tenants === 5 && all.ok === 1 && all.insolvent === 1 && all.unverifiedPartialChains === 1 && all.unverifiedFiatDeposits === 1 && all.unverifiedNoKnownAddresses === 1,
    JSON.stringify({ ...all, sweep: undefined }));
  const yAll = pred(all);
  check('⑥含资不抵债与部分链没查到 → 黄,两句都在', typeof yAll === 'string' && /覆盖不了/.test(yAll) && /没查到/.test(yAll), String(yAll));
  const okOnly = await runRound([A.id, B.id, D.id]);
  check('⑥只有「覆盖 / 有法币入账 / 没有已知地址」→ 不黄', pred(okOnly) === null && okOnly.unverifiedFiatDeposits === 1 && okOnly.unverifiedNoKnownAddresses === 1, JSON.stringify({ ...okOnly, sweep: undefined }));
  const partialOnly = await runRound([E.id]);
  check('⑥只有「部分链没查到」→ 黄(RPC 失败)', /没查到/.test(String(pred(partialOnly))) && !/覆盖不了/.test(String(pred(partialOnly))), String(pred(partialOnly)));
  const insolventOnly = await runRound([C.id]);
  check('⑥只有「资不抵债」→ 黄', /覆盖不了/.test(String(pred(insolventOnly))), String(pred(insolventOnly)));
  failNetworks.clear();

  // ══ ⑦ 不动钱 ═════════════════════════════════════════════════════════════
  check(`⑦全程 ${rounds} 轮核对,每一轮前后分录数与每个账户余额都不变`, rounds >= 8 && moneyMoved === 0, `${moneyMoved} 轮动了钱`);
  check('⑦偿付核对不写差错单(冻结单只读)', (await prisma.reconException.count({ where: { tenantId: { in: ALL } } })) === 3);
}

runE2E(main, '偿付能力 E2E');
