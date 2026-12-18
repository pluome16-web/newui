// 准调节表(D22 加密 / D23 法币)· 服务层 E2E(betting_test 专用)。
// T15 第②段,战役「对账优化」。运行:node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-recon-balance-sheet.ts
//
// 链上读取全部走注入桩(`SheetChainReader`),法币不调通道(快照直接写库 = D06 拍好的那张)。
// 判定一律**读库**核对(`ReconBalanceSheet` / `ReconException` / `ChannelBalanceSnapshot` / `ReconSourceHealth`),
// 不信函数返回值;桩按真实入参(网络 · 地址 · 合约 · 块号 · 交易哈希)回答,喂错一律查不到(〇 直接断言)。
//
// ── 它证明什么(任务卡 §3「取证」①–⑨ 中不依赖页面的部分)──────────────────────────
// 〇 桩自检:块号不对 / 地址不对 / 网络不对 → 读不到(不回 0)。
// ① 平:入账 + 低于最小额留痕 + 归集(含一笔 MISMATCH)+ 出款 → 我方 = 国库实读 + 充值地址段 → 平、期初 0、不建单,
//    国库实读落一张 `ChannelBalanceSnapshot`(通道键 · 窗口日 · 块号)。
// ② 在途入 / 在途出 / 归集在途:已确认待入账(国库)+12、已扣款但确认数不够 +10、确认数够的不计、归集未上链 −6 → 调平。
// ③ 不平:国库少 3 → 不平、建严重 `recon_unbalanced`(并发两轮只落一行 · 一张单);再算两轮不重复建(复现计数);
//    定时轮不重复出表;登记一张「国库去向不明的转出」(处置)→ 定时轮自动重算 → 平 → 自愈巡检关单。
// ④ 金额未知:D02「我方有对方无」金额只在快照里 → 解析进式、平;再来一张金额取不到的「出款 · 金额不符」→ 核不了、
//    不建单、数据源健康记「核不了」、定时轮汇总进降级黄灯。
// ⑤ 方向:不明来款 +(T12a 汇总)、`token_frozen` 只附注(给了差额也不入式)、D08 挂账 −(法币表)。
// ⑥ D22 应有余额(`channelExpectedBalance`)= 调节表我方余额(读库那一行),加密两天 + 法币一天。
// ⑦ 法币链式:前一天快照 + 入账净额 − 已生效出金,待生效出金登记 −、D08 挂账 − → 平;缺当天快照 / 缺前一天快照 → 核不了。
// ⑧ 期初口径 C:起算日差额成常驻项「期初未解释差额」(只起算日那行写 openingMinor),次日读回同一个值、不建单;
//    之后新出现的差额照常判不平。
// ⑨ 隔离与不动钱:别的租户在同一地址字符串上的入账、别的租户的差错单都不进本租户的表;别的租户读不到本租户的表;
//    定时轮 `onlyTenantIds` 只写指定租户;每一次算表前后分录 / 余额 / 订单 / 提现 / 归集 / 出金登记逐字段不变。
//    (未登录 401 / 无 `recon.manage` 403 属于接口,留给第③段。)
//
// L-209:先 import 业务模块并让 Prisma 先连一次库,再摘平台第三方 key 与告警地址;全程拦截非本地请求并断言 0 次。
// 全程自建租户(trackTenant);定时轮一律传 `onlyTenantIds`;跑完逐表回查零残留。
import crypto from 'node:crypto';
import type { DepositNetwork, Tenant, Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import {
  runCryptoSheetsForNetwork, runFiatSheet, runReconBalanceSheetSweep, channelExpectedBalance,
  type SheetChainReader, type ReconBalanceSheetSweepSummary,
} from '../src/lib/reconBalanceSheet';
import { latestSheet, gatherReconUnbalancedFacts } from '../src/lib/reconBalanceSheetRead';
import { cryptoChannelKey, fiatChannelKey, reconUnbalancedDedupeKey, sheetSourceKey } from '../src/lib/reconBalanceSheetSpec';
import { openOrRecur } from '../src/lib/reconExceptions';
import { reconExceptionKind } from '../src/lib/reconExceptionSpec';
import { selfHealOpenExceptions } from '../src/lib/reconExceptionEscalate';
import { tokenFrozenDedupeKey } from '../src/lib/cryptoBalanceScreenSpec';
import { fiatAdapterOf } from '../src/lib/fiatChannelAdapter';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { networkConfig } from '../src/lib/networks';
import type { ChainTxRead } from '../src/lib/payoutDisputeSpec';
import type { ReadResult } from '../src/lib/cryptoBalanceScreen';
import { runE2E, trackTenant, purgeTenants, countTenantRows, onCleanup } from './e2eCleanup';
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
const NILE = 'NILE' as const;
const USDC = networkConfig(ARB).tokens[0]; // Arb Sepolia 只有 USDC(6 位)
const CONF = networkConfig(ARB).confirmations;
const KEY = cryptoChannelKey(ARB, USDC.contract, 'EVM');
const FIAT_KEY = fiatChannelKey('sgpay');
const U = (n: bigint) => n * 1_000_000n;
const DAY = ['2030-03-01', '2030-03-02', '2030-03-03', '2030-03-04'];
const PIN = (i: number) => ({ number: 7_100 + i, timestampMs: Date.UTC(2030, 2, 1 + i, 23, 0, 0) }); // 截止 = 当天 23:00 UTC
const AT = (i: number) => new Date(Date.UTC(2030, 2, 1 + i, 10, 0, 0)); // 夹具时刻:当天 10:00,早于截止
const SWEEP_NOW = (i: number) => new Date(Date.UTC(2030, 2, 2 + i, 13, 0, 0)); // 定时轮:窗口 = 第 i 天,且已过「等 D04」12 小时

// ── 链上读取桩 ─────────────────────────────────────────────────────────────────
// 余额按 (网络, 地址小写, 合约小写) 回答,EVM 只认当前钉的块号;交易按 (网络, 哈希小写) 回答;认不出 → 读失败 / unknown。
class StubReader implements SheetChainReader {
  private pin = PIN(0);
  bal = new Map<string, bigint>();
  tx = new Map<string, ChainTxRead>();
  balanceAsked: { network: string; address: string; tokenContract: string; blockTag: number | null }[] = [];
  static k(network: string, address: string, contract: string) { return `${network}|${address.toLowerCase()}|${contract.toLowerCase()}`; }
  setDay(i: number) { this.pin = PIN(i); }
  setBal(address: string, v: bigint) { this.bal.set(StubReader.k(ARB, address, USDC.contract), v); }
  setTx(hash: string, v: ChainTxRead) { this.tx.set(`${ARB}|${hash.toLowerCase()}`, v); }
  async pinBlock() { return { ...this.pin }; }
  async balances(args: Parameters<SheetChainReader['balances']>[0]): Promise<ReadResult<bigint>[]> {
    return args.items.map((it) => {
      this.balanceAsked.push({ network: args.network, address: it.address, tokenContract: it.tokenContract, blockTag: args.blockTag });
      if (networkConfig(args.network).family === 'EVM' && args.blockTag !== this.pin.number) return { ok: false as const };
      const v = this.bal.get(StubReader.k(args.network, it.address, it.tokenContract));
      return v === undefined ? { ok: false as const } : { ok: true as const, value: v };
    });
  }
  async txState(args: Parameters<SheetChainReader['txState']>[0]): Promise<ChainTxRead> {
    return this.tx.get(`${args.network}|${args.txHash.toLowerCase()}`) ?? { kind: 'unknown', why: '桩不认识这笔' };
  }
}

const rnd = () => crypto.randomBytes(20).toString('hex');
const evmAddr = () => `0x${rnd()}`;
const txh = () => `0x${rnd()}${rnd().slice(0, 24)}`;

type T = { tenant: Tenant; userId: string; TA: string };
async function mkTenant(tag: string, stamp: number): Promise<T> {
  const TA = evmAddr();
  const tenant = await prisma.tenant.create({
    data: { slug: `e2e-t15b-${tag}-${stamp}`, name: `T15b 调节表 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: 0, custody: { treasury: { evm: [TA] } } } },
  });
  trackTenant(tenant.id);
  const user = await prisma.user.create({ data: { tenantId: tenant.id, username: `t15b-${tag}-${stamp}`, passwordHash: 'x'.repeat(60) } });
  return { tenant, userId: user.id, TA };
}

let seq = 0;
async function credit(t: T, address: string, baseUnits: bigint, at: Date, status: 'CREDITED' | 'FAILED' | 'CONFIRMING' = 'CREDITED', metadata: Record<string, string> = {}) {
  seq++;
  return prisma.depositOrder.create({
    data: {
      tenantId: t.tenant.id, userId: t.userId, method: 'CRYPTO', channel: ARB.toLowerCase(), externalId: `t15b-${Date.now()}-${seq}-${rnd().slice(0, 8)}`,
      status, address, network: ARB, tokenContract: USDC.contract, txHash: txh(), logIndex: 0, receivedBaseUnits: baseUnits,
      requestedCurrency: 'USDC', requestedAmount: '0', creditedUsdCents: status === 'CREDITED' ? baseUnits / 10_000n : 0n, metadata, createdAt: at,
    },
  });
}
async function sweep(t: T, from: string, baseUnits: bigint, at: Date, status: 'PENDING' | 'VERIFIED' | 'MISMATCH', txHash = txh()) {
  return prisma.sweepRecord.create({
    data: { tenantId: t.tenant.id, network: ARB, fromAddress: from, toAddress: t.TA, baseUnits, usdCents: baseUnits / 10_000n, txHash, tokenContract: USDC.contract.toLowerCase(), status, createdAt: at },
  });
}
/** 已扣款的出款:净额 `netUsd` 美元(metadata.netCents),代币精度写在单上(与 D02 同一个净额函数)。 */
async function payout(t: T, netUsd: bigint, status: 'QUEUED' | 'SENT' | 'CONFIRMED', at: Date, txHash: string | null = txh()) {
  return prisma.transaction.create({
    data: {
      tenantId: t.tenant.id, userId: t.userId, type: 'WITHDRAWAL', status: status === 'CONFIRMED' ? 'COMPLETED' : 'PROCESSING', currency: 'USD',
      amount: netUsd * 100n + 100n, network: ARB, toAddress: evmAddr(), payoutStatus: status, txHash,
      payoutTokenContract: USDC.contract, payoutTokenDecimals: USDC.decimals, metadata: { netCents: String(netUsd * 100n) }, createdAt: at,
    },
  });
}
async function exception(t: T, input: {
  dimension: string; kind: Parameters<typeof reconExceptionKind>[0]; dedupeKey: string; oursSnapshot?: Prisma.InputJsonValue; theirsSnapshot?: Prisma.InputJsonValue;
  diffMinor?: bigint | null; diffUsdCents?: bigint | null; diffUnit?: string | null; withdrawalId?: string | null; windowDay?: string | null;
}) {
  const r = await openOrRecur({
    tenantId: t.tenant.id, source: 'SYSTEM', dimension: input.dimension, kind: reconExceptionKind(input.kind), dedupeKey: input.dedupeKey,
    oursSnapshot: input.oursSnapshot ?? {}, theirsSnapshot: input.theirsSnapshot ?? {},
    diffMinor: input.diffMinor ?? null, diffUsdCents: input.diffUsdCents ?? null, diffUnit: input.diffUnit ?? null,
    withdrawalId: input.withdrawalId ?? null, windowDay: input.windowDay ?? null, actor: null, actorLabel: 'T15b E2E 夹具',
  });
  return r.exception;
}

// ── 读库 ──────────────────────────────────────────────────────────────────────
type ItemJson = { kind: string; direction: string; amountMinor: string; count: number; unknownAmountCount: number; refs: { type: string; id: string }[] };
async function rows(tenantId: string, channelKey: string, day: string) {
  return prisma.reconBalanceSheet.findMany({ where: { tenantId, channelKey, windowDate: day }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
}
async function latest(tenantId: string, channelKey: string, day: string) {
  const rs = await rows(tenantId, channelKey, day);
  return rs[rs.length - 1] ?? null;
}
const itemsOf = (row: { itemsJson: unknown } | null): ItemJson[] => (row ? (row.itemsJson as ItemJson[]) : []);
const item = (row: { itemsJson: unknown } | null, kind: string) => itemsOf(row).find((i) => i.kind === kind);
async function unbalancedOf(tenantId: string) {
  return prisma.reconException.findMany({ where: { tenantId, kind: 'recon_unbalanced' }, orderBy: { createdAt: 'asc' } });
}

// ── 不动钱(⑨):每一次算表前后逐字段比对 ─────────────────────────────────────────
async function moneySnapshot(tenantIds: string[]) {
  const where = { tenantId: { in: tenantIds } };
  const [journals, postings, accounts, orders, txs, sweeps, mw] = await Promise.all([
    prisma.journalEntry.count({ where }),
    prisma.posting.count({ where: { journalEntry: where } }),
    prisma.account.findMany({ where, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
    prisma.depositOrder.findMany({ where, select: { id: true, status: true, receivedBaseUnits: true, creditedUsdCents: true, updatedAt: true }, orderBy: { id: 'asc' } }),
    prisma.transaction.findMany({ where, select: { id: true, status: true, payoutStatus: true, amount: true, updatedAt: true }, orderBy: { id: 'asc' } }),
    prisma.sweepRecord.findMany({ where, select: { id: true, status: true, baseUnits: true, acknowledgedAt: true }, orderBy: { id: 'asc' } }),
    prisma.merchantWithdrawalRegistration.findMany({ where, select: { id: true, status: true, amountMinor: true, confirmedAt: true }, orderBy: { id: 'asc' } }),
  ]);
  return j({ journals, postings, accounts, orders, txs, sweeps, mw });
}
let guardRuns = 0;
const guardBreaks: string[] = [];
let guardScope: string[] = [];
async function guarded<R>(label: string, fn: () => Promise<R>): Promise<R> {
  const before = await moneySnapshot(guardScope);
  const r = await fn();
  const after = await moneySnapshot(guardScope);
  guardRuns++;
  if (before !== after) guardBreaks.push(label);
  return r;
}

async function main() {
  const stamp = Date.now();
  const allTenants: string[] = [];
  const reader = new StubReader();
  const cryptoRun = (t: T, i: number, mode: 'scheduled' | 'recompute' = 'scheduled') => {
    reader.setDay(i);
    return guarded(`${t.tenant.slug} ${DAY[i]} ${mode}`, () => runCryptoSheetsForNetwork(t.tenant, ARB, DAY[i], { mode, reader }));
  };
  const sweepRun = (tenantIds: string[], i: number): Promise<ReconBalanceSheetSweepSummary> => {
    reader.setDay(i);
    return guarded(`sweep ${DAY[i]}`, () => runReconBalanceSheetSweep(SWEEP_NOW(i), { onlyTenantIds: tenantIds, reader }));
  };

  // ── L-209:先让模块与 Prisma 都加载完,再摘 key、装拦截 ────────────────────────────
  await prisma.$queryRaw`SELECT 1`;
  const KEY_ENVS = ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY', 'OPS_ALERT_WEBHOOK'] as const;
  const saved: Record<string, string | undefined> = {};
  for (const k of KEY_ENVS) { saved[k] = process.env[k]; delete process.env[k]; }
  const externalCalls: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(url)) {
      externalCalls.push(url.replace(/\?.*$/, '?…').replace(/^(https?:\/\/[^/]+).*$/, '$1/…'));
      throw new Error('E2E 拦截:不许发非本地请求');
    }
    return origFetch(input, init);
  }) as typeof fetch;
  onCleanup('还原平台第三方 key / 告警地址与 fetch(不打印)', async () => {
    globalThis.fetch = origFetch;
    for (const k of KEY_ENVS) { if (saved[k] !== undefined) process.env[k] = saved[k]; else delete process.env[k]; }
  });

  // ══ 〇 桩自检 ════════════════════════════════════════════════════════════════════
  {
    const a = evmAddr(); const h = txh();
    reader.setBal(a, U(5n)); reader.setTx(h, { kind: 'not_mined' }); reader.setDay(0);
    const base = { network: ARB as DepositNetwork, rpcUrl: null, tronApiKey: null };
    const [ok] = await reader.balances({ ...base, blockTag: PIN(0).number, items: [{ address: a.toUpperCase().replace('0X', '0x'), tokenContract: USDC.contract }] });
    const [wrongBlock] = await reader.balances({ ...base, blockTag: PIN(0).number + 1, items: [{ address: a, tokenContract: USDC.contract }] });
    const [wrongAddr] = await reader.balances({ ...base, blockTag: PIN(0).number, items: [{ address: evmAddr(), tokenContract: USDC.contract }] });
    const [wrongToken] = await reader.balances({ ...base, blockTag: PIN(0).number, items: [{ address: a, tokenContract: evmAddr() }] });
    check('〇 桩:对的块号 + 地址(大小写不敏感)+ 合约 → 读得到', ok.ok && ok.value === U(5n), j(ok));
    check('〇 桩:块号不对 → 读不到(不回 0)', !wrongBlock.ok);
    check('〇 桩:地址不对 → 读不到', !wrongAddr.ok);
    check('〇 桩:合约不对 → 读不到', !wrongToken.ok);
    const fakeTenant = { id: 'x' } as Tenant;
    check('〇 桩:交易按网络 + 哈希回答,换网络 → unknown', (await reader.txState({ tenant: fakeTenant, network: ARB, txHash: h })).kind === 'not_mined'
      && (await reader.txState({ tenant: fakeTenant, network: NILE, txHash: h })).kind === 'unknown');
    reader.bal.clear(); reader.tx.clear(); reader.balanceAsked.length = 0;
  }

  // ══ 建租户 ═══════════════════════════════════════════════════════════════════════
  const A = await mkTenant('a', stamp);   // ① ⑥ ⑨
  const X = await mkTenant('x', stamp);   // ⑨ 对照(与 A 共用地址字符串)
  const O = await mkTenant('o', stamp);   // ⑧ 期初
  const B = await mkTenant('b', stamp);   // ② 在途
  const C = await mkTenant('c', stamp);   // ③ 不平 / 并发 / 重算 / 自愈
  const D = await mkTenant('d', stamp);   // ④ 金额未知
  const E = await mkTenant('e', stamp);   // ⑤ 方向(加密)
  const F = await mkTenant('f', stamp);   // ⑦ 法币链式 + ⑤ D08
  for (const t of [A, X, O, B, C, D, E, F]) allTenants.push(t.tenant.id);
  guardScope = [...allTenants];

  // ══ ① 平 + ⑨ 对照夹具 ════════════════════════════════════════════════════════════
  const dA1 = evmAddr(); const dA2 = evmAddr();
  {
    await credit(A, dA1, U(100n), AT(0));
    await credit(A, dA2, U(5n), AT(0), 'FAILED', { skipped: 'below_min' }); // 低于最小额留痕:计入(与 D04 共用判据)
    await sweep(A, dA1, U(100n), AT(0), 'VERIFIED');
    await sweep(A, dA2, U(7n), AT(0), 'MISMATCH'); // 验真没过:不扣
    await payout(A, 30n, 'CONFIRMED', AT(0));
    reader.setBal(A.TA, U(70n)); // 国库 = 100 − 30
    // ⑨ 对照:X 在同一个地址字符串上入账 999、另有一张国库去向不明 7 的差错单 —— 进了 A 的表,A 就不平。
    await credit(X, dA1, U(999n), AT(0));
    await exception(X, { dimension: 'D02', kind: 'unregistered_outflow', dedupeKey: `D02:unregistered_outflow:${ARB}:${txh()}:0`, theirsSnapshot: { network: ARB, tokenContract: USDC.contract, valueBaseUnits: U(7n).toString() } });

    const out = await cryptoRun(A, 0);
    const r = await latest(A.tenant.id, KEY, DAY[0]);
    console.log('① 表:', j(r));
    check('① 平:我方 75 = 国库 70 + 充值地址段 5', r?.outcome === 'BALANCED' && r.oursMinor === U(75n) && r.theirsMinor === U(75n), j({ out, r }));
    check('① 起算日期初 = 0(调节式本身就平,没有靠期初吸收)', r?.openingMinor === 0n && item(r, 'opening')?.amountMinor === '0');
    check('① 截止时刻 / 块号 = 桩钉的那一块', r?.blockNumber === BigInt(PIN(0).number) && r?.cutoffAt?.getTime() === PIN(0).timestampMs);
    check('① 不平才建单:A 没有 recon_unbalanced', (await unbalancedOf(A.tenant.id)).length === 0);
    const snaps = await prisma.channelBalanceSnapshot.findMany({ where: { tenantId: A.tenant.id, channel: KEY, snapshotDate: DAY[0] } });
    const raw = (snaps[0]?.raw ?? {}) as { source?: string; blockNumber?: string };
    check('① 国库实读落一张快照(通道键 · 窗口日 · 金额 70 · 块号)', snaps.length === 1 && snaps[0].balanceMinor === U(70n) && snaps[0].currency === 'USDC'
      && raw.source === 'treasury_read' && raw.blockNumber === String(PIN(0).number), j(snaps));
    check('① 国库按钉的块号读(桩被问到的就是 A 的国库地址 + 那一块)', reader.balanceAsked.some((q) => q.address === A.TA && q.blockTag === PIN(0).number));
    const h = await prisma.reconSourceHealth.findFirst({ where: { tenantId: A.tenant.id, sourceKey: sheetSourceKey(KEY) } });
    check('① 数据源健康记 ok', h?.outcome === 'ok', j(h));
    // ⑥ 唯一来源
    const ex = await channelExpectedBalance(A.tenant.id, KEY, r!.cutoffAt!);
    check('⑥ D22 应有余额 = 调节表我方余额(同一截止时刻,读库那一行)', ex.ok && r !== null && ex.oursMinor === r.oursMinor, j({ ex, ours: r?.oursMinor }));
    // ⑨ 隔离
    const exX = await channelExpectedBalance(X.tenant.id, KEY, r!.cutoffAt!);
    check('⑨ 同一地址字符串:X 的应有余额只有 X 自己的 999', exX.ok && exX.oursMinor === U(999n), j(exX));
    check('⑨ X 的差错单没进 A 的表(A 没有「国库去向不明的转出」一项)', !item(r, 'exc:D02:unregistered_outflow'));
    check('⑨ 读层:X 读 A 的通道那一天 → 读不到;A 自己读得到', (await latestSheet(X.tenant.id, KEY, DAY[0])) === null && (await latestSheet(A.tenant.id, KEY, DAY[0]))?.id === r?.id);

    // ⑧b 次日:新入账 20 未归集 → 充值地址段 25;期初读回 0、这一行不再写 openingMinor
    await credit(A, dA1, U(20n), AT(1));
    const out2 = await cryptoRun(A, 1);
    const r2 = await latest(A.tenant.id, KEY, DAY[1]);
    check('① 次日仍平(我方 95 = 国库 70 + 充值地址段 25)', r2?.outcome === 'BALANCED' && r2.oursMinor === U(95n) && r2.theirsMinor === U(95n), j({ out2, r2 }));
    check('⑧ 次日这一行不写 openingMinor,期初项读回起算日的 0', r2?.openingMinor === null && item(r2, 'opening')?.amountMinor === '0');
    const ex2 = await channelExpectedBalance(A.tenant.id, KEY, r2!.cutoffAt!);
    check('⑥ 次日:D22 应有余额 = 调节表我方余额', ex2.ok && ex2.oursMinor === r2?.oursMinor, j(ex2));
  }

  // ══ ⑧ 期初口径 C ════════════════════════════════════════════════════════════════
  {
    const dO1 = evmAddr();
    await credit(O, dO1, U(50n), AT(0));
    await sweep(O, dO1, U(50n), AT(0), 'VERIFIED');
    reader.setBal(O.TA, U(58n)); // 起算日多出 8,原因不明
    await cryptoRun(O, 0);
    const r0 = await latest(O.tenant.id, KEY, DAY[0]);
    check('⑧ 起算日:差额 8 成「期初未解释差额」、判平', r0?.outcome === 'BALANCED' && r0.openingMinor === U(8n) && item(r0, 'opening')?.amountMinor === U(8n).toString(), j(r0));
    check('⑧ 起算日不建单', (await unbalancedOf(O.tenant.id)).length === 0);
    await cryptoRun(O, 1);
    const r1 = await latest(O.tenant.id, KEY, DAY[1]);
    check('⑧ 次日:期初读回 8、仍平、不重复写 openingMinor', r1?.outcome === 'BALANCED' && r1.openingMinor === null && item(r1, 'opening')?.amountMinor === U(8n).toString(), j(r1));
    check('⑧ 次日不建单、不报「核不了」', (await unbalancedOf(O.tenant.id)).length === 0
      && (await prisma.reconSourceHealth.findFirst({ where: { tenantId: O.tenant.id, sourceKey: sheetSourceKey(KEY) } }))?.outcome === 'ok');
    reader.setBal(O.TA, U(55n)); // 起算日之后国库又少了 3
    await cryptoRun(O, 2);
    const r2 = await latest(O.tenant.id, KEY, DAY[2]);
    const ub = await unbalancedOf(O.tenant.id);
    check('⑧ 起算日之后新出现的差额照常判不平', r2?.outcome === 'UNBALANCED', j(r2));
    check('⑧ 只为那一天建一张单,差额 = 调节后我方 58 − 对方 55 = +3', ub.length === 1 && ub[0].windowDay === DAY[2] && ub[0].diffMinor === U(3n)
      && ub[0].dedupeKey === reconUnbalancedDedupeKey(KEY, DAY[2]), j(ub));
  }

  // ══ ② 在途入 / 在途出 / 归集在途 ══════════════════════════════════════════════════
  {
    const dB1 = evmAddr(); const dB2 = evmAddr(); const dB3 = evmAddr();
    await credit(B, dB1, U(40n), AT(0));
    await sweep(B, dB1, U(40n), AT(0), 'VERIFIED');
    reader.setBal(B.TA, U(40n));
    await cryptoRun(B, 0);
    check('② 前置:起算日平、期初 0', (await latest(B.tenant.id, KEY, DAY[0]))?.openingMinor === 0n);

    const inT = await credit(B, B.TA, U(12n), AT(1), 'CONFIRMING');       // 已到国库、待入账
    await credit(B, dB3, U(4n), AT(1), 'CONFIRMING');                      // 充值地址上待入账:只附注
    const h1 = txh(); const h2 = txh(); const h3 = txh();
    const p1 = await payout(B, 10n, 'SENT', AT(1), h1);                     // 确认数不够:截止那一块里还没有
    const p2 = await payout(B, 5n, 'SENT', AT(1), h2);                      // 确认数够:已在那一块里
    await credit(B, dB2, U(6n), AT(1));
    const sw = await sweep(B, dB2, U(6n), AT(1), 'PENDING', h3);           // 归集已记、没上链
    reader.setTx(h1, { kind: 'mined', confirmations: CONF - 1, transfers: [] });
    reader.setTx(h2, { kind: 'mined', confirmations: CONF, transfers: [] });
    reader.setTx(h3, { kind: 'not_mined' });
    reader.setBal(B.TA, U(47n)); // 40 + 12 − 5
    await cryptoRun(B, 1);
    const r = await latest(B.tenant.id, KEY, DAY[1]);
    console.log('② 表:', j(r));
    check('② 调平:我方 31 + 在途入 12 + 在途出 10 − 归集在途 6 = 对方 47', r?.outcome === 'BALANCED' && r.oursMinor === U(31n) && r.theirsMinor === U(47n), j(r));
    const it = item(r, 'in_transit_in_treasury');
    check('② 在途入(已到国库待入账)一项 +12,链到那张订单', it?.direction === '+' && it.amountMinor === U(12n).toString() && it.refs.some((x) => x.type === 'order' && x.id === inT.id), j(it));
    const io = item(r, 'in_transit_out');
    check('② 在途出只有确认数不够的那笔(+10),确认数够的不计', io?.direction === '+' && io.amountMinor === U(10n).toString() && io.count === 1
      && io.refs[0]?.id === p1.id && !io.refs.some((x) => x.id === p2.id), j(io));
    const si = item(r, 'sweep_in_transit');
    check('② 归集已记未上链 −6', si?.direction === '-' && si.amountMinor === U(6n).toString() && si.refs[0]?.id === sw.id, j(si));
    check('② 充值地址上的待入账只附注', item(r, 'deposit_side_pending')?.direction === 'note');
    check('② 不建单', (await unbalancedOf(B.tenant.id)).length === 0);
    const paged = await channelExpectedBalance(B.tenant.id, KEY, r!.cutoffAt!, { payoutPageSize: 1 });
    check('② 出款逐页取全:页大小 1(两页 + 空页)算出的应有余额与默认页相同 = 表上我方 31', paged.ok && paged.oursMinor === r?.oursMinor && paged.oursMinor === U(31n), j(paged));
  }

  // ══ ③ 不平 → 建单 → 并发 / 复现 → 处置后重算 → 自愈 ═══════════════════════════════
  let cUnbalancedKey = '';
  {
    const dC1 = evmAddr();
    await credit(C, dC1, U(60n), AT(0));
    await sweep(C, dC1, U(60n), AT(0), 'VERIFIED');
    reader.setBal(C.TA, U(60n));
    reader.setDay(0);
    const conc0 = await Promise.all([cryptoRun(C, 0), cryptoRun(C, 0)]);
    const rows0 = await rows(C.tenant.id, KEY, DAY[0]);
    check('③ 并发两轮定时同一天(起算日):只落一行、只有一个起算日', rows0.length === 1 && rows0[0].openingMinor === 0n,
      j(conc0.map((o) => o.map((x) => x.status))));

    reader.setBal(C.TA, U(57n)); // 无主差额:国库少 3
    const conc1 = await Promise.all([cryptoRun(C, 1), cryptoRun(C, 1)]);
    const statuses = conc1.flat().map((x) => x.status).sort();
    const rows1 = await rows(C.tenant.id, KEY, DAY[1]);
    const ub1 = await unbalancedOf(C.tenant.id);
    check('③ 并发两轮定时:一轮写、一轮放弃;库里只有一行', j(statuses) === j(['skipped_exists', 'written']) && rows1.length === 1, j({ statuses, n: rows1.length }));
    check('③ 判不平', rows1[0]?.outcome === 'UNBALANCED', j(rows1[0]));
    check('③ 建一张严重 recon_unbalanced(D22 · 当天 · 差额 +3)', ub1.length === 1 && ub1[0].severity === 'CRITICAL' && ub1[0].dimension === 'D22'
      && ub1[0].status === 'OPEN' && ub1[0].diffMinor === U(3n) && ub1[0].windowDay === DAY[1] && ub1[0].dedupeKey === reconUnbalancedDedupeKey(KEY, DAY[1]), j(ub1));
    cUnbalancedKey = ub1[0]?.dedupeKey ?? '';

    await Promise.all([cryptoRun(C, 1, 'recompute'), cryptoRun(C, 1, 'recompute')]);
    const ub2 = await unbalancedOf(C.tenant.id);
    check('③ 再算两轮(并发)仍不平:不重复建单,同一张单复现计数 3', (await rows(C.tenant.id, KEY, DAY[1])).length === 3 && ub2.length === 1 && ub2[0].seenCount === 3, j(ub2.map((e) => e.seenCount)));

    const s1 = await sweepRun([C.tenant.id], 1);
    check('③ 定时轮:这一天已有表 → 不再出表;没人处置 → 不重算', s1.entries.length === 0 && s1.recomputed === 0 && (await rows(C.tenant.id, KEY, DAY[1])).length === 3, j(s1));

    // 处置:运营把缺的 3 查成「国库去向不明的转出」登记进差错台(金额只在快照里)
    await exception(C, { dimension: 'D02', kind: 'unregistered_outflow', dedupeKey: `D02:unregistered_outflow:${ARB}:${txh()}:0`, theirsSnapshot: { network: ARB, tokenContract: USDC.contract, valueBaseUnits: U(3n).toString() }, diffMinor: -U(3n), diffUnit: 'USDC' });
    const s2 = await sweepRun([C.tenant.id], 1);
    const rl = await latest(C.tenant.id, KEY, DAY[1]);
    check('③ 处置之后定时轮自动重算那一天(recomputed = 1),平了', s2.recomputed === 1 && rl?.outcome === 'BALANCED', j({ s2, rl }));
    const uo = item(rl, 'exc:D02:unregistered_outflow');
    check('③ 调节项「国库去向不明的转出」−3(金额取自快照)', uo?.direction === '-' && uo.amountMinor === U(3n).toString(), j(uo));
    const facts = await gatherReconUnbalancedFacts(C.tenant.id, cUnbalancedKey);
    check('③ 自愈事实:当前结论 = 最新那一行(平)', facts.keyParsed && 'sheetFound' in facts && facts.sheetFound && facts.outcome === 'BALANCED' && facts.sheetId === rl?.id, j(facts));
    const heal = await guarded('self-heal C', () => selfHealOpenExceptions({ now: SWEEP_NOW(1), tenantId: C.tenant.id, pointQuery: (async () => { throw new Error('E2E 不点查') }) as never }));
    const ub3 = await unbalancedOf(C.tenant.id);
    check('③ 自愈巡检关单(AUTO_CLEARED)', ub3.length === 1 && ub3[0].status === 'AUTO_CLEARED' && heal.healed >= 1, j({ heal, st: ub3.map((e) => e.status) }));
    check('⑨ 定时轮 onlyTenantIds=[C]:两轮都只有 C 的条目', [...s1.entries, ...s2.entries].every((e) => e.tenantId === C.tenant.id));
  }

  // ══ ④ 金额未知 ═══════════════════════════════════════════════════════════════════
  {
    const dD1 = evmAddr();
    await credit(D, dD1, U(30n), AT(0));
    await sweep(D, dD1, U(30n), AT(0), 'VERIFIED');
    reader.setBal(D.TA, U(30n));
    await cryptoRun(D, 0);
    // 第 2 天:出款 4 已扣款,链上没有 → D02「我方有对方无」,金额只在我方快照里
    const w1 = await payout(D, 4n, 'CONFIRMED', AT(1));
    await exception(D, { dimension: 'D02', kind: 'theirs_missing', dedupeKey: `D02:theirs_missing:withdrawal:${w1.id}`, withdrawalId: w1.id, oursSnapshot: { netBaseUnits: U(4n).toString() } });
    await cryptoRun(D, 1);
    const r1 = await latest(D.tenant.id, KEY, DAY[1]);
    const tm = item(r1, 'exc:D02:theirs_missing');
    check('④ 金额只在快照里的差错单能解析:+4 进式、判平', r1?.outcome === 'BALANCED' && tm?.direction === '+' && tm.amountMinor === U(4n).toString() && tm.unknownAmountCount === 0, j(r1));
    // 第 3 天:出款 2 链上少转,但差错单金额取不到 → 核不了
    const w2 = await payout(D, 2n, 'CONFIRMED', AT(2));
    await exception(D, { dimension: 'D02', kind: 'amount_diff', dedupeKey: `D02:amount_diff:withdrawal:${w2.id}`, withdrawalId: w2.id, diffMinor: null });
    reader.setBal(D.TA, U(28n));
    const s = await sweepRun([D.tenant.id], 2);
    const r2 = await latest(D.tenant.id, KEY, DAY[2]);
    check('④ 金额取不到 → 核不了(不当 0)', r2?.outcome === 'UNRESOLVABLE' && (r2.unresolvedReason ?? '').includes('出款 · 金额不符') && item(r2, 'exc:D02:amount_diff')?.unknownAmountCount === 1, j(r2));
    check('④ 核不了不建单', (await unbalancedOf(D.tenant.id)).length === 0);
    const h = await prisma.reconSourceHealth.findFirst({ where: { tenantId: D.tenant.id, sourceKey: sheetSourceKey(KEY) } });
    check('④ 数据源健康记「核不了」+ 原因', h?.outcome === 'unresolvable' && (h.detail ?? '').includes('调节表核不了'), j(h));
    const summaryJson = JSON.parse(j(s)) as unknown;
    const deg = DEGRADED_OF['recon-balance-sheet']?.(summaryJson) ?? null;
    check('④ 定时轮汇总:核不了 1 张 + 首例(通道 · 日期),进降级黄灯', s.unresolvable === 1 && (s.firstUnresolvable ?? '').startsWith(`${KEY} ${DAY[2]}`) && deg !== null && deg.includes('核不了'), j({ s, deg }));
  }

  // ══ ⑤ 方向(加密):不明来款 +、token_frozen 只附注 ══════════════════════════════════
  {
    const dE1 = evmAddr();
    await credit(E, dE1, U(20n), AT(0));
    await sweep(E, dE1, U(20n), AT(0), 'VERIFIED');
    reader.setBal(E.TA, U(20n));
    await cryptoRun(E, 0);
    const inflow = await exception(E, {
      dimension: 'D01', kind: 'unidentified_inflow', dedupeKey: `D01:unidentified_inflow:${ARB}:${txh()}:0`,
      theirsSnapshot: { network: ARB, tokenSymbol: 'USDC', tokenContract: USDC.contract, to: E.TA, valueBaseUnits: U(9n).toString() },
      diffMinor: U(9n), diffUsdCents: 900n, diffUnit: 'USDC', windowDay: DAY[1],
    });
    const frozen = await exception(E, {
      dimension: 'D04', kind: 'token_frozen', dedupeKey: tokenFrozenDedupeKey(ARB, dE1, USDC.contract, 'EVM'),
      theirsSnapshot: { network: ARB }, diffMinor: U(5n), diffUnit: 'USDC',
    });
    reader.setBal(E.TA, U(29n)); // 不明来款 9 进了国库
    await cryptoRun(E, 1);
    const r = await latest(E.tenant.id, KEY, DAY[1]);
    const ui = item(r, 'in_transit_in_unidentified');
    const fz = item(r, 'exc:D04:token_frozen');
    check('⑤ 不明来款 +9(T12a 汇总),链到那张单', ui?.direction === '+' && ui.amountMinor === U(9n).toString() && ui.refs.some((x) => x.id === inflow.id), j(ui));
    check('⑤ token_frozen 只附注(给了差额也不入式)', fz?.direction === 'note' && fz.refs.some((x) => x.id === frozen.id), j(fz));
    check('⑤ 不明来款差错单本身不再重复计一项', !item(r, 'exc:D01:unidentified_inflow'));
    check('⑤ 调节式方向正确 → 平(我方 20 + 9 = 对方 29)', r?.outcome === 'BALANCED' && r.oursMinor === U(20n) && r.theirsMinor === U(29n), j(r));
  }

  // ══ ⑦ 法币链式 + ⑤ D08 挂账 ══════════════════════════════════════════════════════
  {
    const adapter = fiatAdapterOf('sgpay');
    check('⑦ 前置:SGPay 适配器在(UTC+8 日切 · CNY)', !!adapter && adapter.dayCutOffsetMin === 480 && adapter.currency === 'CNY');
    if (!adapter) { process.exitCode = 1; return; }
    const snapAt = (i: number) => new Date(Date.UTC(2030, 1, 28 + i, 16, 30, 0)); // 通道日 DAY[i] 的 00:30(UTC+8)
    const snap = (i: number, minor: bigint) => prisma.channelBalanceSnapshot.create({
      data: { tenantId: F.tenant.id, channel: 'sgpay', snapshotDate: DAY[i], balanceMinor: minor, currency: 'CNY', raw: { e2e: 't15b' }, takenAt: snapAt(i) },
    });
    await snap(0, 100_000n); // 1000.00
    await prisma.depositOrder.create({
      data: {
        tenantId: F.tenant.id, userId: F.userId, method: 'FIAT', channel: 'sgpay', externalId: `t15b-f-${stamp}-${rnd().slice(0, 8)}`, status: 'CREDITED',
        requestedCurrency: 'CNY', requestedAmount: '200', creditedUsdCents: 2_800n, creditedAt: new Date(Date.UTC(2030, 2, 1, 2, 0, 0)),
        metadata: { sgpayCredit: { receivedAmount: '200.00', fee: '2.00', providerNo: `P${rnd().slice(0, 10)}` } }, createdAt: new Date(Date.UTC(2030, 2, 1, 1, 0, 0)),
      },
    });
    const mw = (status: 'CONFIRMED' | 'PENDING', minor: bigint, hour: number) => {
      const ref = `t15b-mw-${rnd().slice(0, 10)}`;
      return prisma.merchantWithdrawalRegistration.create({
        data: {
          tenantId: F.tenant.id, channel: 'sgpay', amountMinor: minor, currency: 'CNY', withdrawnAt: new Date(Date.UTC(2030, 2, 1, hour, 0, 0)),
          externalRef: ref, activeExternalRef: ref, registeredBy: 'e2e', registeredByLabel: 'T15b E2E', status, confirmedAt: status === 'CONFIRMED' ? new Date(Date.UTC(2030, 2, 1, hour, 30, 0)) : null,
        },
      });
    };
    await mw('CONFIRMED', 5_000n, 4); // 已生效出金 50.00:进我方变化量
    const pend = await mw('PENDING', 3_000n, 5); // 待生效 30.00:调节项 −
    const d08 = await exception(F, {
      dimension: 'D08', kind: 'suspense', dedupeKey: `D08:suspense:sgpay:t15b-${stamp}`, theirsSnapshot: { channel: 'sgpay' },
      diffMinor: 1_500n, diffUnit: 'CNY', windowDay: DAY[0],
    });
    await snap(1, 110_300n); // 1000 + 198 − 50 − 30 − 15
    const out = await guarded('fiat F2', () => runFiatSheet(F.tenant, adapter, DAY[1]));
    const r = await latest(F.tenant.id, FIAT_KEY, DAY[1]);
    console.log('⑦ 表:', j(r));
    check('⑦ 法币链式调平:我方 1000 + 198 − 50 = 1148;−30 待生效出金 −15 挂账 = 对方 1103', r?.outcome === 'BALANCED' && r.oursMinor === 114_800n && r.theirsMinor === 110_300n
      && r.openingMinor === null && !item(r, 'opening'), j({ out, r }));
    const fp = item(r, 'fiat_withdrawal_pending');
    check('⑦ 待生效出金登记 −30,链到那一条登记', fp?.direction === '-' && fp.amountMinor === '3000' && fp.refs[0]?.id === pend.id, j(fp));
    const su = item(r, 'exc:D08:suspense');
    check('⑤ D08 挂账 −15(D08 正数 = 平台亏)', su?.direction === '-' && su.amountMinor === '1500' && su.refs[0]?.id === d08.id, j(su));
    const ex = await channelExpectedBalance(F.tenant.id, FIAT_KEY, r!.cutoffAt!);
    check('⑥ 法币:应有余额 = 调节表我方余额', ex.ok && ex.oursMinor === r?.oursMinor, j(ex));
    await guarded('fiat F3', () => runFiatSheet(F.tenant, adapter, DAY[2]));
    const r3 = await latest(F.tenant.id, FIAT_KEY, DAY[2]);
    check('⑦ 缺当天快照 → 核不了', r3?.outcome === 'UNRESOLVABLE' && (r3.unresolvedReason ?? '').includes(`缺 ${DAY[2]} 的余额快照`), j(r3));
    await snap(3, 110_300n);
    await guarded('fiat F4', () => runFiatSheet(F.tenant, adapter, DAY[3]));
    const r4 = await latest(F.tenant.id, FIAT_KEY, DAY[3]);
    check('⑦ 缺前一天快照(链式期初取不到)→ 核不了', r4?.outcome === 'UNRESOLVABLE' && (r4.unresolvedReason ?? '').includes(`缺 ${DAY[2]} 的余额快照`), j(r4));
    check('⑦ 法币核不了不建单', (await unbalancedOf(F.tenant.id)).length === 0);
  }

  // ══ ⑨ 隔离收口 + 不动钱 + 不发非本地请求 ════════════════════════════════════════
  {
    check('⑨ X 一张表都没有(别人的定时轮与算表没写到 X)', (await prisma.reconBalanceSheet.count({ where: { tenantId: X.tenant.id } })) === 0);
    const cross = await gatherReconUnbalancedFacts(X.tenant.id, cUnbalancedKey);
    check('⑨ X 按 C 的去重键取自愈事实 → 查不到 C 的表', cross.keyParsed && 'sheetFound' in cross && !cross.sheetFound, j(cross));
    check(`⑨ 每一次算表前后分录 / 余额 / 订单 / 提现 / 归集 / 出金登记逐字段不变(${guardRuns} 轮)`, guardBreaks.length === 0 && guardRuns >= 20, j(guardBreaks));
    check('L-209 全程没有任何非本地请求', externalCalls.length === 0, j(externalCalls));
  }

  // ── 收尾:显式回查零残留 ─────────────────────────────────────────────────────────
  console.log('收尾:删除夹具数据并回查残留');
  await purgeTenants(allTenants);
  const leftovers = (await countTenantRows(allTenants)).filter((r) => r.count > 0);
  check('收尾 按删除计划逐表回查为 0', leftovers.length === 0, j(leftovers));
  check('收尾 夹具租户本身也删干净了', (await prisma.tenant.count({ where: { id: { in: allTenants } } })) === 0);
  for (const [label, n] of [
    ['ReconBalanceSheet', await prisma.reconBalanceSheet.count({ where: { tenantId: { in: allTenants } } })],
    ['ChannelBalanceSnapshot', await prisma.channelBalanceSnapshot.count({ where: { tenantId: { in: allTenants } } })],
    ['ReconException', await prisma.reconException.count({ where: { tenantId: { in: allTenants } } })],
    ['ReconSourceHealth', await prisma.reconSourceHealth.count({ where: { tenantId: { in: allTenants } } })],
    ['ReconSourceDaily', await prisma.reconSourceDaily.count({ where: { tenantId: { in: allTenants } } })],
    ['DepositOrder', await prisma.depositOrder.count({ where: { tenantId: { in: allTenants } } })],
    ['SweepRecord', await prisma.sweepRecord.count({ where: { tenantId: { in: allTenants } } })],
    ['Transaction', await prisma.transaction.count({ where: { tenantId: { in: allTenants } } })],
    ['MerchantWithdrawalRegistration', await prisma.merchantWithdrawalRegistration.count({ where: { tenantId: { in: allTenants } } })],
  ] as const) check(`收尾 ${label} 零残留`, n === 0, `实际 ${n}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T15b 准调节表 E2E');
