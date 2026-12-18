// 加密地址余额筛查(D04)与代币冻结检查 · 服务层 E2E(betting_test 专用)。
// T8d,战役「对账优化」(D-517)。取余额与冻结查询**全部走注入桩**(`D04ChainReader`),不打任何真实节点。
//
// ── 它证明什么 ──────────────────────────────────────────────────────────────
// 〇 测量工具:只有一个一致地址 → 余额一致 1、覆盖存疑 0、建单 0;实读改大 1 个原始单位 → 恰好覆盖存疑 1。
// ① 入账 100、归集 60、实读 40 → 一致。
// ② 实读 41(多了)/ 39(少了)→ 覆盖存疑 +1、不建单、各写一条 `D04:<网络>` 观测(实读 / 应有 / 块号)。
// ③ 低于最小额留痕单计入应有余额(留痕 1 USDC、实读 1 → 一致)。
// ④ `MISMATCH` 的归集不扣 → 一致。
// ⑤ 缓冲:读取前 5 分钟才入账的一笔不计入应有(EVM 按块时间;⑤b TRON 按读取时刻,且 TRON 不传块号)。
// ⑥ 冻结:桩返回「已拉黑」→ `token_frozen` 严重单、快照金额正确;再跑一轮 → 复现不重复;国库地址被拉黑 → 同样建单;
//    未拉黑的地址不建单(桩按地址回答,不是全体拉黑)。
// ⑦ 没有冻结接口的代币(Ethereum DAI)→ 不查、记「不适用」。
// ⑧ 取余额失败 → 该地址核不了、不建单、不写观测(不当 0);预算用尽 → 覆盖率 < 100%、结论「核不了(覆盖 N%)」,
//    下一天的窗口读的是另一批地址(轮转,不饿死)。
// ⑨ 从没入过账的充值地址不读(桩里给它余额,断言桩从没被问到它、也没进计数)。
// ⑩ 跨租户隔离:别的租户在同一地址字符串上的入账 / 归集不进本租户的应有余额,别的租户的地址不进本租户这一轮。
// ⑪ 不动钱:分录 / 账户余额 / 订单 / 归集记录判定前后逐字段不变。
// ⑫ 批量熔断:新建 100 张不熔断、101 张熔断(0 建单 + 一行熔断记录 + 站内信与 ops 告警各 1 次;再跑不重复)。
// ⑬ 并发两轮同一窗口:冻结单只建一张。
// ⑭ `runCryptoBalanceScreenSweep` 的 `onlyTenantIds` 只扫指定租户;同一窗口第二次跑 = 幂等跳过。
//
// 全程自建租户(trackTenant),订单 / 归集记录直接写库(要控 createdAt 与状态;D04 只读这两张表,不经入账路径)。
import crypto from 'node:crypto';
import type { DepositNetwork, Tenant } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { runD04ForTenantNetwork, runCryptoBalanceScreenSweep, type D04ChainReader, type ReadResult, type D04RunResult } from '../src/lib/cryptoBalanceScreen';
import { tokenFrozenDedupeKey, observationFactKey } from '../src/lib/cryptoBalanceScreenSpec';
import { CIRCUIT_BREAKER_THRESHOLD } from '../src/lib/cryptoReconSpec';
import { tenantDayStr } from '../src/lib/reconEvidenceSpec';
import { networkConfig } from '../src/lib/networks';
import { runE2E, trackTenant, purgeTenants, countTenantRows } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

const ARB = 'ARBITRUM_SEPOLIA' as const;
const ETH = 'ETHEREUM' as const;
const NILE = 'NILE' as const;
const ARB_USDC = networkConfig(ARB).tokens[0].contract; // 6 位
const ETH_TOKENS = networkConfig(ETH).tokens;           // USDT / USDC / DAI
const NILE_USDT = networkConfig(NILE).tokens[0].contract;
const PIN = 424_242;
const PIN_TS = Date.UTC(2030, 0, 2, 12, 0, 0);          // 桩块时间(EVM 应有余额截止 = 它 − 10 分钟)
const U = (n: bigint) => n * 1_000_000n;                  // 6 位小数代币的「整数个」

// ── 链上读取桩 ─────────────────────────────────────────────────────────────────
// 余额按 (网络, 地址小写, 合约小写) 回答,且 EVM 只认块号 PIN —— 块号不对 / 地址不认识一律「读失败」(不回 0,
// 免得「没接上」被看成「余额 0」而碰巧判对)。冻结按 (网络, 地址, 合约, 函数名) 回答,函数名必须与能力表一致。
type Bal = bigint | 'fail';
class StubReader implements D04ChainReader {
  bal = new Map<string, Bal>();
  frz = new Map<string, boolean | 'fail'>();
  balanceAsked: { network: string; address: string; tokenContract: string; blockTag: number | null }[] = [];
  freezeAsked: { network: string; address: string; tokenContract: string; fn: string }[] = [];
  pinCalls = 0;
  static k(network: string, address: string, contract: string) { return `${network}|${address.toLowerCase()}|${contract.toLowerCase()}`; }
  setBal(network: string, address: string, contract: string, v: Bal) { this.bal.set(StubReader.k(network, address, contract), v); }
  setFrozen(network: string, address: string, contract: string, fn: string, v: boolean | 'fail') { this.frz.set(`${StubReader.k(network, address, contract)}|${fn}`, v); }
  async pinBlock() { this.pinCalls++; return { number: PIN, timestampMs: PIN_TS }; }
  async balances(args: Parameters<D04ChainReader['balances']>[0]): Promise<ReadResult<bigint>[]> {
    return args.items.map((it) => {
      this.balanceAsked.push({ network: args.network, address: it.address, tokenContract: it.tokenContract, blockTag: args.blockTag });
      const family = networkConfig(args.network).family;
      if (family === 'EVM' && args.blockTag !== PIN) return { ok: false as const };
      if (family === 'TRON' && args.blockTag !== null) return { ok: false as const };
      const v = this.bal.get(StubReader.k(args.network, it.address, it.tokenContract));
      return v === undefined || v === 'fail' ? { ok: false as const } : { ok: true as const, value: v };
    });
  }
  async frozen(args: Parameters<D04ChainReader['frozen']>[0]): Promise<ReadResult<boolean>[]> {
    return args.items.map((it) => {
      this.freezeAsked.push({ network: args.network, address: it.address, tokenContract: it.tokenContract, fn: it.fn });
      const family = networkConfig(args.network).family;
      if (family === 'EVM' && args.blockTag !== PIN) return { ok: false as const };
      const v = this.frz.get(`${StubReader.k(args.network, it.address, it.tokenContract)}|${it.fn}`);
      return v === undefined ? { ok: true as const, value: false } : v === 'fail' ? { ok: false as const } : { ok: true as const, value: v };
    });
  }
}

const rnd = () => crypto.randomBytes(20).toString('hex');
const evmAddr = () => `0x${rnd()}`;
const tronAddr = () => `T${crypto.randomBytes(16).toString('hex').slice(0, 33)}`;

async function mkTenant(tag: string, stamp: number, config: Record<string, unknown> = {}): Promise<{ tenant: Tenant; userId: string }> {
  const tenant = await prisma.tenant.create({ data: { slug: `e2e-t8d-${tag}-${stamp}`, name: `T8d D04 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: 0, ...config } } });
  trackTenant(tenant.id);
  const user = await prisma.user.create({ data: { tenantId: tenant.id, username: `t8d-${tag}-${stamp}`, passwordHash: 'x'.repeat(60) } });
  return { tenant, userId: user.id };
}

let seq = 0;
async function credit(t: { tenant: Tenant; userId: string }, network: DepositNetwork, address: string, contract: string, baseUnits: bigint, createdAt: Date, status: 'CREDITED' | 'FAILED' | 'CREATED' = 'CREDITED', metadata: Record<string, string> = {}) {
  seq++;
  return prisma.depositOrder.create({
    data: {
      tenantId: t.tenant.id, userId: t.userId, method: 'CRYPTO', channel: network.toLowerCase(), externalId: `t8d-${Date.now()}-${seq}-${rnd().slice(0, 8)}`,
      status, address, network, tokenContract: contract, txHash: `0x${rnd()}${rnd().slice(0, 24)}`, logIndex: 0, receivedBaseUnits: baseUnits,
      requestedCurrency: 'USDC', requestedAmount: '0', creditedUsdCents: status === 'CREDITED' ? baseUnits / 10_000n : 0n, metadata, createdAt,
    },
  });
}
async function sweep(t: { tenant: Tenant }, network: DepositNetwork, from: string, contract: string, baseUnits: bigint, createdAt: Date, status: 'PENDING' | 'VERIFIED' | 'MISMATCH') {
  return prisma.sweepRecord.create({
    data: { tenantId: t.tenant.id, network, fromAddress: from, toAddress: evmAddr(), baseUnits, usdCents: baseUnits / 10_000n, txHash: `0x${rnd()}${rnd().slice(0, 24)}`, tokenContract: contract.toLowerCase(), status, createdAt },
  });
}

const item = (r: D04RunResult, address: string, contract?: string) => r.items.find((i) => i.address.toLowerCase() === address.toLowerCase() && (!contract || i.tokenContract.toLowerCase() === contract.toLowerCase()));

async function moneySnapshot(tenantIds: string[]) {
  const [journals, postings, accounts, orders, sweeps] = await Promise.all([
    prisma.journalEntry.count({ where: { tenantId: { in: tenantIds } } }),
    prisma.posting.count({ where: { journalEntry: { tenantId: { in: tenantIds } } } }),
    prisma.account.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
    prisma.depositOrder.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true, status: true, receivedBaseUnits: true, creditedUsdCents: true, updatedAt: true }, orderBy: { id: 'asc' } }),
    prisma.sweepRecord.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true, status: true, baseUnits: true, acknowledgedAt: true }, orderBy: { id: 'asc' } }),
  ]);
  return j({ journals, postings, accounts, orders, sweeps });
}

async function main() {
  const stamp = Date.now();
  const W1 = '2030-01-01';
  const W2 = '2030-01-02';
  const before = (min: number) => new Date(PIN_TS - min * 60_000); // 相对桩块时间的「几分钟前」
  const allTenants: string[] = [];
  const reader = new StubReader();

  // ══ 桩自检(承重入参喂错必须读不到)══════════════════════════════════════════════
  {
    const a = evmAddr();
    reader.setBal(ARB, a, ARB_USDC, 5n);
    const ok = await reader.balances({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: a, tokenContract: ARB_USDC }] });
    const wrongBlock = await reader.balances({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN - 1, items: [{ address: a, tokenContract: ARB_USDC }] });
    const wrongAddr = await reader.balances({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: evmAddr(), tokenContract: ARB_USDC }] });
    const wrongToken = await reader.balances({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: a, tokenContract: ETH_TOKENS[0].contract }] });
    check('桩自检:对的块号 + 地址 + 合约 → 读到 5', ok[0].ok && ok[0].value === 5n, j(ok));
    check('桩自检:块号不对 → 读失败(不回 0)', !wrongBlock[0].ok, j(wrongBlock));
    check('桩自检:地址不认识 → 读失败(不回 0)', !wrongAddr[0].ok, j(wrongAddr));
    check('桩自检:合约不对 → 读失败', !wrongToken[0].ok, j(wrongToken));
    reader.setFrozen(ARB, a, ARB_USDC, 'isBlacklisted(address)', true);
    const f1 = await reader.frozen({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: a, tokenContract: ARB_USDC, fn: 'isBlacklisted(address)' }] });
    const f2 = await reader.frozen({ network: ARB, rpcUrl: null, tronApiKey: null, blockTag: PIN, items: [{ address: a, tokenContract: ARB_USDC, fn: 'isBlackListed(address)' }] });
    check('桩自检:冻结按函数名回答 —— 对的函数名 → 已拉黑', f1[0].ok && f1[0].value === true, j(f1));
    check('桩自检:函数名写错 → 查不到「已拉黑」', f2[0].ok && f2[0].value === false, j(f2));
    reader.balanceAsked.length = 0; reader.freezeAsked.length = 0;
  }

  // ══ 〇 测量工具 ═══════════════════════════════════════════════════════════════════
  {
    const M = await mkTenant('m', stamp); allTenants.push(M.tenant.id);
    const a = evmAddr();
    await credit(M, ARB, a, ARB_USDC, U(100n), before(60));
    await sweep(M, ARB, a, ARB_USDC, U(60n), before(30), 'VERIFIED');
    reader.setBal(ARB, a, ARB_USDC, U(40n));
    const r = await runD04ForTenantNetwork(M.tenant, ARB, W1, { reader });
    const it = item(r, a)!;
    check('〇 只有一个一致地址:余额一致恰好 1 项', r.items.filter((i) => i.balance === 'consistent').length === 1, j(r.items));
    check('〇 覆盖存疑 0、建单 0', r.tally.pendingCount === 0 && r.builtExceptions === 0, j(r.tally));
    check('〇 应有余额算出来是 40(100 − 60)', it.expected === U(40n).toString(), j(it));
    check('〇 四数:一致 2(余额 1 + 冻结查询未拉黑 1)、不一致 0、核不了 0,覆盖 100%', r.tally.consistentCount === 2 && r.tally.mismatchCount === 0 && r.tally.unresolvableCount === 0 && r.coveragePercent === 100, j(r.tally));
    const obs0 = await prisma.reconObservation.count({ where: { tenantId: M.tenant.id } });
    check('〇 一致不写观测', obs0 === 0, String(obs0));
    reader.setBal(ARB, a, ARB_USDC, U(40n) + 1n);
    const r2 = await runD04ForTenantNetwork(M.tenant, ARB, W2, { reader });
    check('〇 实读改大 1 个原始单位 → 恰好覆盖存疑 1', r2.tally.pendingCount === 1 && item(r2, a)!.balance === 'coverage_doubt', j(r2.tally));
    check('〇 仍然不建单', r2.builtExceptions === 0 && (await prisma.reconException.count({ where: { tenantId: M.tenant.id } })) === 0);
    const run = await prisma.reconRun.findFirst({ where: { tenantId: M.tenant.id, dimension: `D04:${ARB}`, windowDate: W2 } });
    check('〇 ReconRun 维度 D04:<网络>,覆盖存疑记在 pendingCount', !!run && run.pendingCount === 1 && run.mismatchCount === 0 && run.expectedCount === 2 && run.scannedCount === 2, j(run));
  }

  // ══ 主租户 A(Arbitrum Sepolia · USDC):①–⑥ ⑧ ⑨ ═════════════════════════════════════
  const treasuryA = evmAddr();
  const A = await mkTenant('a', stamp, { custody: { enabled: [ARB], evm: { verified: true }, treasury: { evm: [treasuryA] } } }); allTenants.push(A.tenant.id);
  const a1 = evmAddr(), a2 = evmAddr(), a3 = evmAddr(), a4 = evmAddr(), a5 = evmAddr(), a6 = evmAddr(), a7 = evmAddr(), a8 = evmAddr(), a9cold = evmAddr();
  await credit(A, ARB, a1, ARB_USDC, U(100n), before(120)); await sweep(A, ARB, a1, ARB_USDC, U(60n), before(90), 'VERIFIED');
  await credit(A, ARB, a2, ARB_USDC, U(100n), before(120));
  await credit(A, ARB, a3, ARB_USDC, U(100n), before(120));
  // ③ 低于最小额留痕(FAILED + skipped=below_min)。另放一张同地址的普通失败单,它不许被计入。
  await credit(A, ARB, a4, ARB_USDC, U(1n), before(120), 'FAILED', { skipped: 'below_min' });
  await credit(A, ARB, a4, ARB_USDC, U(7n), before(120), 'FAILED', {});
  // a4 需要一张 CREDITED 才会进「真收到过钱的地址」(留痕单不算入过账);给一张 0 金额以外的真实入账
  await credit(A, ARB, a4, ARB_USDC, U(2n), before(120));
  await credit(A, ARB, a5, ARB_USDC, U(100n), before(120)); await sweep(A, ARB, a5, ARB_USDC, U(60n), before(90), 'VERIFIED'); await sweep(A, ARB, a5, ARB_USDC, U(30n), before(80), 'MISMATCH');
  await credit(A, ARB, a6, ARB_USDC, U(100n), before(20)); await credit(A, ARB, a6, ARB_USDC, U(50n), before(5)); // 5 分钟前的一笔在缓冲内
  await credit(A, ARB, a7, ARB_USDC, U(100n), before(120));
  await credit(A, ARB, a8, ARB_USDC, U(100n), before(120));
  await credit(A, ARB, a9cold, ARB_USDC, U(100n), before(120), 'CREATED'); // 从没入过账
  reader.setBal(ARB, a1, ARB_USDC, U(40n));
  reader.setBal(ARB, a2, ARB_USDC, U(41n));
  reader.setBal(ARB, a3, ARB_USDC, U(39n));
  reader.setBal(ARB, a4, ARB_USDC, U(3n));   // 留痕 1 + 入账 2
  reader.setBal(ARB, a5, ARB_USDC, U(40n));
  reader.setBal(ARB, a6, ARB_USDC, U(100n));
  reader.setBal(ARB, a7, ARB_USDC, U(100n));
  reader.setBal(ARB, a8, ARB_USDC, 'fail');
  reader.setBal(ARB, a9cold, ARB_USDC, U(100n));
  reader.setBal(ARB, treasuryA, ARB_USDC, U(12345n));
  reader.setFrozen(ARB, a7, ARB_USDC, 'isBlacklisted(address)', true);
  reader.setFrozen(ARB, treasuryA, ARB_USDC, 'isBlacklisted(address)', true);

  // ⑩ 跨租户:B 在 a1 这个地址字符串上也有入账(与一笔 B 自己的归集),以及 B 自己的地址 b1
  const B = await mkTenant('b', stamp); allTenants.push(B.tenant.id);
  const b1 = evmAddr();
  await credit(B, ARB, a1, ARB_USDC, U(100n), before(120));
  await credit(B, ARB, b1, ARB_USDC, U(5n), before(120));
  reader.setBal(ARB, b1, ARB_USDC, U(5n));
  reader.setFrozen(ARB, b1, ARB_USDC, 'isBlacklisted(address)', true);

  const snapBefore = await moneySnapshot([A.tenant.id, B.tenant.id]);
  reader.balanceAsked.length = 0; reader.freezeAsked.length = 0;
  const opsA: unknown[] = [];
  const rA = await runD04ForTenantNetwork(A.tenant, ARB, W1, { reader, opsAlertFn: async (x) => { opsA.push(x); } });
  console.log('A 结果:', j({ status: rA.status, tally: rA.tally, reason: rA.reason, built: rA.builtExceptions }));

  check('①  入账 100、归集 60、实读 40 → 一致', item(rA, a1)?.balance === 'consistent' && item(rA, a1)?.expected === U(40n).toString(), j(item(rA, a1)));
  check('②  实读 41(多了)→ 覆盖存疑', item(rA, a2)?.balance === 'coverage_doubt', j(item(rA, a2)));
  check('②  实读 39(少了)→ 覆盖存疑', item(rA, a3)?.balance === 'coverage_doubt', j(item(rA, a3)));
  const obsA = await prisma.reconObservation.findMany({ where: { tenantId: A.tenant.id } });
  const obsKeys = obsA.map((o) => o.factKey).sort();
  check('②  恰好两条观测,正是 a2 / a3,维度 D04:<网络>', obsA.length === 2 && j(obsKeys) === j([observationFactKey(a2, ARB_USDC, 'EVM'), observationFactKey(a3, ARB_USDC, 'EVM')].sort()) && obsA.every((o) => o.dimension === `D04:${ARB}` && o.windowDate === W1), j(obsA.map((o) => [o.dimension, o.factKey])));
  const o2 = obsA.find((o) => o.factKey === observationFactKey(a2, ARB_USDC, 'EVM'))?.raw as Record<string, unknown> | undefined;
  check('②  观测 raw 含实读 / 应有 / 差额 / 块号', !!o2 && o2.actualBaseUnits === U(41n).toString() && o2.expectedBaseUnits === U(100n).toString() && o2.diffBaseUnits === U(-59n).toString() && o2.blockNumber === PIN, j(o2));
  check('③  留痕 1 + 入账 2、实读 3 → 一致(普通失败单 7 不计入)', item(rA, a4)?.balance === 'consistent' && item(rA, a4)?.expected === U(3n).toString(), j(item(rA, a4)));
  check('④  MISMATCH 的归集不扣 → 一致(应有 40,不是 10)', item(rA, a5)?.balance === 'consistent' && item(rA, a5)?.expected === U(40n).toString(), j(item(rA, a5)));
  check('⑤  块时间前 5 分钟的一笔不计入应有 → 应有 100、实读 100 一致', item(rA, a6)?.balance === 'consistent' && item(rA, a6)?.expected === U(100n).toString(), j(item(rA, a6)));
  check('⑤  EVM 余额读全部按定下的块号(桩只认 PIN)', reader.balanceAsked.length > 0 && reader.balanceAsked.every((x) => x.blockTag === PIN), j(reader.balanceAsked.slice(0, 2)));
  check('⑧  取余额失败 → 核不了、不写观测、不当 0', item(rA, a8)?.balance === 'unresolvable' && item(rA, a8)?.actual === null && !obsA.some((o) => o.factKey.startsWith(a8.toLowerCase())), j(item(rA, a8)));
  check('⑧  有核不了 → 本轮 partial,结论「核不了(覆盖 N%)」', rA.status === 'partial' && /^核不了\(覆盖 \d+%\)/.test(rA.reason ?? ''), rA.reason ?? '');
  check('⑨  从没入过账的地址不读:桩从没被问到它', !reader.balanceAsked.some((x) => x.address.toLowerCase() === a9cold) && !reader.freezeAsked.some((x) => x.address.toLowerCase() === a9cold));
  check('⑨  也没进计数(结果里没有它)', !rA.items.some((i) => i.address.toLowerCase() === a9cold) && rA.plan.depositAddresses === 8, `充值地址 ${rA.plan.depositAddresses}`);
  check('⑩  B 在同一地址字符串上的入账不进 A 的应有余额(a1 仍是 40)', item(rA, a1)?.expected === U(40n).toString());
  check('⑩  B 的地址 b1 不进 A 这一轮', !rA.items.some((i) => i.address.toLowerCase() === b1) && !reader.balanceAsked.some((x) => x.address.toLowerCase() === b1));

  const excA = await prisma.reconException.findMany({ where: { tenantId: A.tenant.id } });
  const keyA7 = tokenFrozenDedupeKey(ARB, a7, ARB_USDC, 'EVM');
  const keyT = tokenFrozenDedupeKey(ARB, treasuryA, ARB_USDC, 'EVM');
  check('⑥  恰好两张冻结单(a7 与国库),别的地址一张都没有', excA.length === 2 && j(excA.map((e) => e.dedupeKey).sort()) === j([keyA7, keyT].sort()), j(excA.map((e) => e.dedupeKey)));
  const e7 = excA.find((e) => e.dedupeKey === keyA7);
  const s7 = e7?.theirsSnapshot as Record<string, unknown> | undefined;
  check('⑥  a7 单:token_frozen · D04 · 严重', e7?.kind === 'token_frozen' && e7?.dimension === 'D04' && e7?.severity === 'CRITICAL', j(e7 && { kind: e7.kind, dim: e7.dimension, sev: e7.severity }));
  check('⑥  快照:冻结余额原始单位 100000000、美分 10000、块号 PIN、查询函数', s7?.frozenBalanceBaseUnits === U(100n).toString() && s7?.frozenBalanceUsdCents === '10000' && s7?.blockNumber === PIN && s7?.freezeFn === 'isBlacklisted(address)', j(s7));
  check('⑥  差额 = −余额(平台损失方向)', e7?.diffMinor === -U(100n) && e7?.diffUsdCents === -10000n, j({ d: e7?.diffMinor, c: e7?.diffUsdCents }));
  const eT = excA.find((e) => e.dedupeKey === keyT);
  const sT = eT?.theirsSnapshot as Record<string, unknown> | undefined;
  check('⑥  国库地址被拉黑 → 同样建单,快照补读了余额 12345 USDC', !!eT && sT?.role === 'treasury' && sT?.frozenBalanceBaseUnits === U(12345n).toString(), j(sT));
  check('⑥  未拉黑的地址查了冻结但没建单(a1 被查过)', reader.freezeAsked.some((x) => x.address.toLowerCase() === a1) && !excA.some((e) => e.dedupeKey.includes(a1)));
  check('⑥  冻结查询用的函数名是能力表登记的那个', reader.freezeAsked.every((x) => x.fn === 'isBlacklisted(address)'), j(reader.freezeAsked.map((x) => x.fn)));
  check('⑥  余额为 0 的不查冻结;缺余额(失败)的不查冻结', !reader.freezeAsked.some((x) => x.address.toLowerCase() === a8));
  const runA = await prisma.reconRun.findFirst({ where: { tenantId: A.tenant.id, dimension: `D04:${ARB}`, windowDate: W1 } });
  check('⑥  ReconRun:不一致(冻结)2、待处理(覆盖存疑)2、核不了 1', !!runA && runA.mismatchCount === 2 && runA.pendingCount === 2 && runA.unresolvableCount === 1, j(runA));

  // 再跑一轮:复现不重复
  const rA2 = await runD04ForTenantNetwork(A.tenant, ARB, W1, { reader });
  const excA2 = await prisma.reconException.findMany({ where: { tenantId: A.tenant.id } });
  check('⑥  再跑一轮 → 不重复建(仍 2 张,本轮新建 0)', excA2.length === 2 && rA2.builtExceptions === 0, `${excA2.length} / ${rA2.builtExceptions}`);
  check('⑥  复现:seenCount 累加到 2', excA2.every((e) => e.seenCount === 2), j(excA2.map((e) => e.seenCount)));
  const obsA2 = await prisma.reconObservation.count({ where: { tenantId: A.tenant.id } });
  check('②  同一事实同一内容再跑不重复写观测', obsA2 === 2, String(obsA2));

  // ⑩ B 自己跑:a1 在 B 这边的应有是 100(A 的归集 60 不扣),b1 冻结建在 B 名下
  const rB = await runD04ForTenantNetwork(B.tenant, ARB, W1, { reader });
  check('⑩  B 的 a1 应有 = 100(A 的归集不扣进来)', item(rB, a1)?.expected === U(100n).toString(), j(item(rB, a1)));
  const excB = await prisma.reconException.findMany({ where: { tenantId: B.tenant.id } });
  check('⑩  B 的冻结单只建在 B 名下,A 没有 b1 的单', excB.length === 1 && excB[0].dedupeKey === tokenFrozenDedupeKey(ARB, b1, ARB_USDC, 'EVM') && !(await prisma.reconException.findFirst({ where: { tenantId: A.tenant.id, dedupeKey: excB[0].dedupeKey } })), j(excB.map((e) => e.dedupeKey)));

  const snapAfter = await moneySnapshot([A.tenant.id, B.tenant.id]);
  check('⑪  不动钱:分录 / 账户余额 / 订单 / 归集记录判定前后逐字段不变', snapBefore === snapAfter);

  // ══ ⑤b TRON(Nile):不能指定块,按读取时刻对齐;不调 pinBlock、块号恒为 null ══════════════════
  {
    const T = await mkTenant('tron', stamp); allTenants.push(T.tenant.id);
    const t1 = tronAddr();
    const now = Date.now();
    await credit(T, NILE, t1, NILE_USDT, U(10n), new Date(now - 15 * 60_000));
    await credit(T, NILE, t1, NILE_USDT, U(5n), new Date(now - 5 * 60_000)); // 读取前 5 分钟 → 不计入
    reader.setBal(NILE, t1, NILE_USDT, U(10n));
    const pinBefore = reader.pinCalls;
    reader.balanceAsked.length = 0;
    const rT = await runD04ForTenantNetwork(T.tenant, NILE, W1, { reader });
    check('⑤b TRON:读取前 5 分钟的一笔不计入 → 应有 10、实读 10 一致', item(rT, t1)?.balance === 'consistent' && item(rT, t1)?.expected === U(10n).toString(), j(item(rT, t1)));
    check('⑤b TRON:不取块号、传给读取面的块号是 null', reader.pinCalls === pinBefore && reader.balanceAsked.every((x) => x.blockTag === null), j(reader.balanceAsked));
  }

  // ══ ⑦ 没有冻结接口的代币(Ethereum DAI)══════════════════════════════════════════
  {
    const E = await mkTenant('e', stamp); allTenants.push(E.tenant.id);
    const e1 = evmAddr();
    const [usdt, usdc, dai] = ETH_TOKENS;
    await credit(E, ETH, e1, dai.contract, 5n * 10n ** 18n, before(120));
    reader.setBal(ETH, e1, usdt.contract, 0n);
    reader.setBal(ETH, e1, usdc.contract, 0n);
    reader.setBal(ETH, e1, dai.contract, 5n * 10n ** 18n);
    reader.freezeAsked.length = 0;
    const rE = await runD04ForTenantNetwork(E.tenant, ETH, W1, { reader });
    const itDai = item(rE, e1, dai.contract);
    check('⑦  DAI 有余额但没有冻结接口 → 记「不适用」', itDai?.freeze === 'not_applicable' && rE.notApplicable === 1, j(itDai));
    check('⑦  冻结查询一次都没问过 DAI', !reader.freezeAsked.some((x) => x.tokenContract.toLowerCase() === dai.contract.toLowerCase()), j(reader.freezeAsked));
    check('⑦  DAI 余额比对照常做(一致)', itDai?.balance === 'consistent' && itDai?.expected === (5n * 10n ** 18n).toString());
    check('⑦  USDT / USDC 余额为 0 → 不查冻结(skipped_zero)', item(rE, e1, usdt.contract)?.freeze === 'skipped_zero' && item(rE, e1, usdc.contract)?.freeze === 'skipped_zero');
  }

  // ══ ⑧ 预算用尽 + 轮转(§8 ②:预算不够时下一轮取到不同的行)════════════════════════════
  {
    const Q = await mkTenant('budget', stamp); allTenants.push(Q.tenant.id);
    const qs = Array.from({ length: 5 }, () => evmAddr());
    for (const q of qs) { await credit(Q, ARB, q, ARB_USDC, U(1n), before(120)); reader.setBal(ARB, q, ARB_USDC, U(1n)); }
    // 预算 5:预留 1(取块号),每地址最坏 2(余额 + 冻结)→ 容量 2
    const r1 = await runD04ForTenantNetwork(Q.tenant, ARB, '2030-01-01', { reader, readBudget: 5 });
    const r2 = await runD04ForTenantNetwork(Q.tenant, ARB, '2030-01-02', { reader, readBudget: 5 });
    const r3 = await runD04ForTenantNetwork(Q.tenant, ARB, '2030-01-03', { reader, readBudget: 5 });
    check('⑧  预算用尽:本轮只读 2 个、3 个没轮到', r1.plan.selected.length === 2 && r1.plan.skipped === 3, j(r1.plan));
    check('⑧  覆盖率 < 100%,结论「核不了(覆盖 N%)」', r1.coveragePercent < 100 && /^核不了\(覆盖 \d+%\)/.test(r1.reason ?? ''), `${r1.coveragePercent}% ${r1.reason}`);
    check('⑧  没轮到的地址记 not_read、不当 0', r1.items.filter((i) => i.balance === 'not_read').length === 3 && r1.items.filter((i) => i.balance === 'not_read').every((i) => i.actual === null));
    check('⑧  读数没超预算', r1.readsUsed <= 5, String(r1.readsUsed));
    check('§8② 预算不够:下一天的窗口读的是另一批地址', j([...r1.plan.selected].sort()) !== j([...r2.plan.selected].sort()) && r1.plan.selected.every((x) => !r2.plan.selected.includes(x)), `${j(r1.plan.selected)} → ${j(r2.plan.selected)}`);
    check('§8② 连续 3 天读完全部 5 个地址', new Set([...r1.plan.selected, ...r2.plan.selected, ...r3.plan.selected].map((x) => x.toLowerCase())).size === 5);
  }

  // ══ ⑫ 批量熔断 100 / 101 ══════════════════════════════════════════════════════════
  async function seedFrozenBatch(tag: string, n: number) {
    const t = await mkTenant(tag, stamp); allTenants.push(t.tenant.id);
    const addrs = Array.from({ length: n }, () => evmAddr());
    await prisma.depositOrder.createMany({
      data: addrs.map((a, i) => ({
        tenantId: t.tenant.id, userId: t.userId, method: 'CRYPTO' as const, channel: ARB.toLowerCase(), externalId: `t8d-${tag}-${stamp}-${i}`,
        status: 'CREDITED' as const, address: a, network: ARB, tokenContract: ARB_USDC, txHash: `0x${rnd()}${rnd().slice(0, 24)}`, logIndex: 0,
        receivedBaseUnits: U(1n), requestedCurrency: 'USDC', requestedAmount: '1', creditedUsdCents: 100n, createdAt: before(120),
      })),
    });
    for (const a of addrs) { reader.setBal(ARB, a, ARB_USDC, U(1n)); reader.setFrozen(ARB, a, ARB_USDC, 'isBlacklisted(address)', true); }
    return t;
  }
  {
    const C100 = await seedFrozenBatch('cb100', CIRCUIT_BREAKER_THRESHOLD);
    const ops100: unknown[] = [];
    const r100 = await runD04ForTenantNetwork(C100.tenant, ARB, W1, { reader, opsAlertFn: async (x) => { ops100.push(x); } });
    check(`⑫ 新建 ${CIRCUIT_BREAKER_THRESHOLD} 张 → 不熔断、全部建单`, r100.status === 'complete' && r100.builtExceptions === CIRCUIT_BREAKER_THRESHOLD, `${r100.status} ${r100.builtExceptions}`);
    check('⑫ 100 张不落熔断记录、不告警', (await prisma.reconCircuitBreak.count({ where: { tenantId: C100.tenant.id } })) === 0 && ops100.length === 0);

    const C101 = await seedFrozenBatch('cb101', CIRCUIT_BREAKER_THRESHOLD + 1);
    const role = await prisma.adminRole.create({ data: { tenantId: C101.tenant.id, name: `t8d-recon-${stamp}`, permissions: ['recon.manage'] } });
    const op = await prisma.operator.create({ data: { tenantId: C101.tenant.id, email: `t8d-recon-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'T8d recon', roleId: role.id, isSuper: false } });
    const ops101: unknown[] = [];
    const r101 = await runD04ForTenantNetwork(C101.tenant, ARB, W1, { reader, opsAlertFn: async (x) => { ops101.push(x); } });
    check(`⑫ 新建 ${CIRCUIT_BREAKER_THRESHOLD + 1} 张 → 熔断、本轮 0 建单`, r101.status === 'circuit_broken' && r101.builtExceptions === 0 && (await prisma.reconException.count({ where: { tenantId: C101.tenant.id } })) === 0, `${r101.status} ${r101.builtExceptions}`);
    const cb = await prisma.reconCircuitBreak.findMany({ where: { tenantId: C101.tenant.id } });
    check('⑫ 落一行熔断记录(维度 D04:<网络>,候选 101)', cb.length === 1 && cb[0].dimension === `D04:${ARB}` && cb[0].candidateCount === CIRCUIT_BREAKER_THRESHOLD + 1 && cb[0].status === 'OPEN', j(cb));
    check('⑫ ops 告警 1 次、站内信 1 条', ops101.length === 1 && (await prisma.notification.count({ where: { tenantId: C101.tenant.id, targetUserId: op.id, title: { contains: '熔断' } } })) === 1);
    const r101b = await runD04ForTenantNetwork(C101.tenant, ARB, W1, { reader, opsAlertFn: async (x) => { ops101.push(x); } });
    check('⑫ 同窗口再跑:仍熔断、不重复落行、不重复告警', r101b.status === 'circuit_broken' && (await prisma.reconCircuitBreak.count({ where: { tenantId: C101.tenant.id } })) === 1 && ops101.length === 1);
    const run101 = await prisma.reconRun.findFirst({ where: { tenantId: C101.tenant.id, dimension: `D04:${ARB}` }, orderBy: { finishedAt: 'desc' } });
    check('⑫ 熔断轮 ReconRun:核不了,原因写候选数 / 待处理', !!run101 && run101.unresolvableCount > 0 && run101.mismatchCount === 0 && /核不了/.test(run101.unresolvableReason ?? ''), j(run101));
  }

  // ══ ⑬ 并发两轮同一窗口:冻结单只建一张 ══════════════════════════════════════════════
  {
    const F = await mkTenant('conc', stamp); allTenants.push(F.tenant.id);
    const f1 = evmAddr();
    await credit(F, ARB, f1, ARB_USDC, U(9n), before(120));
    reader.setBal(ARB, f1, ARB_USDC, U(9n));
    reader.setFrozen(ARB, f1, ARB_USDC, 'isBlacklisted(address)', true);
    const [x, y] = await Promise.all([
      runD04ForTenantNetwork(F.tenant, ARB, W1, { reader }),
      runD04ForTenantNetwork(F.tenant, ARB, W1, { reader }),
    ]);
    const n = await prisma.reconException.count({ where: { tenantId: F.tenant.id, dedupeKey: tokenFrozenDedupeKey(ARB, f1, ARB_USDC, 'EVM') } });
    check('⑬ 并发两轮:冻结单恰好 1 张,两轮加起来新建 1', n === 1 && x.builtExceptions + y.builtExceptions === 1, `${n} / ${x.builtExceptions}+${y.builtExceptions}`);
    const ex = await prisma.reconException.findFirst({ where: { tenantId: F.tenant.id } });
    check('⑬ 输掉竞态的一轮走了「复现」(seenCount 2)', ex?.seenCount === 2, String(ex?.seenCount));
  }

  // ══ ⑭ 调度本体:onlyTenantIds + 幂等 ═══════════════════════════════════════════════
  {
    const S1 = await mkTenant('s1', stamp, { custody: { enabled: [ARB], evm: { verified: true } } }); allTenants.push(S1.tenant.id);
    const S2 = await mkTenant('s2', stamp, { custody: { enabled: [ARB], evm: { verified: true } } }); allTenants.push(S2.tenant.id);
    const s1 = evmAddr(), s2 = evmAddr();
    await credit(S1, ARB, s1, ARB_USDC, U(3n), before(120)); reader.setBal(ARB, s1, ARB_USDC, U(3n));
    await credit(S2, ARB, s2, ARB_USDC, U(3n), before(120)); reader.setBal(ARB, s2, ARB_USDC, U(3n));
    const sweepNow = new Date('2030-01-03T02:00:00.000Z'); // tz=0:日界 + 2 小时 → 窗口 = 01-02
    const wd = tenantDayStr(new Date(sweepNow.getTime() - 25 * 3_600_000), 0);
    const sw1 = await runCryptoBalanceScreenSweep(sweepNow, { onlyTenantIds: [S1.tenant.id], reader });
    console.log('sweep(onlyTenantIds=[S1]):', j(sw1));
    check('⑭ 窗口 = 前一天(日界 + 1 小时后跑)', wd === '2030-01-02' && sw1.entries.some((e) => e.tenantId === S1.tenant.id && e.windowDate === wd && e.network === ARB && e.status === 'complete'), j(sw1.entries));
    check('⑭ onlyTenantIds 只扫 S1,S2 没有任何 D04 结论行', sw1.entries.every((e) => e.tenantId === S1.tenant.id) && (await prisma.reconRun.count({ where: { tenantId: S2.tenant.id } })) === 0);
    check('⑭ 这一轮没有失败', sw1.tenantErrors === 0 && sw1.itemErrors === 0, j(sw1));
    const sw2 = await runCryptoBalanceScreenSweep(sweepNow, { onlyTenantIds: [S1.tenant.id], reader });
    check('⑭ 同一窗口再跑 → 幂等跳过、不再写结论行', sw2.entries.every((e) => e.status === 'skipped_idempotent') && (await prisma.reconRun.count({ where: { tenantId: S1.tenant.id, dimension: `D04:${ARB}`, windowDate: wd } })) === 1, j(sw2.entries));
    const early = new Date('2030-01-03T00:30:00.000Z'); // 日界后半小时:还跑前前天那个窗口(已跑过就跳过)
    check('⑭ 日界后不到 1 小时算出的窗口还是前前天', tenantDayStr(new Date(early.getTime() - 25 * 3_600_000), 0) === '2030-01-01');
  }

  // ── 收尾:显式回查零残留 ─────────────────────────────────────────────────────────
  console.log('收尾:删除夹具数据并回查残留');
  await purgeTenants(allTenants);
  const leftovers = (await countTenantRows(allTenants)).filter((r) => r.count > 0);
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenants } } });
  check('收尾 按删除计划逐表回查为 0', leftovers.length === 0, j(leftovers));
  check('收尾 夹具租户本身也删干净了', leftoverTenant === 0, String(leftoverTenant));
  for (const [label, n] of [
    ['ReconException', await prisma.reconException.count({ where: { tenantId: { in: allTenants } } })],
    ['ReconRun', await prisma.reconRun.count({ where: { tenantId: { in: allTenants } } })],
    ['ReconObservation', await prisma.reconObservation.count({ where: { tenantId: { in: allTenants } } })],
    ['ReconCircuitBreak', await prisma.reconCircuitBreak.count({ where: { tenantId: { in: allTenants } } })],
    ['DepositOrder', await prisma.depositOrder.count({ where: { tenantId: { in: allTenants } } })],
    ['SweepRecord', await prisma.sweepRecord.count({ where: { tenantId: { in: allTenants } } })],
    ['Notification', await prisma.notification.count({ where: { tenantId: { in: allTenants } } })],
  ] as const) check(`收尾 ${label} 零残留`, n === 0, `实际 ${n}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T8d D04 地址余额筛查与冻结检查 E2E');
