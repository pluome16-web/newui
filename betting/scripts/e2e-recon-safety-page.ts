// 「资金安全」页 HTTP E2E(T28,战役「对账优化」,PRD §5.1 T6 页)。只连 betting_test;自建租户 + 自签会话,
// 按 `BASE_URL` 打一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST 置空,平台偿付接口要用平台身份比对)。
//
// 单独手跑:BASE_URL=http://localhost:3183 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-recon-safety-page.ts
//
// ── 它证明什么(任务卡第 3 节 ①–⑨;⑦ 在 `e2e-solvency-notify.ts`)──────────────────────────────
// ① 偿付块的负债与资产:与平台偿付接口对同一租户返回的**同一份快照**逐字段相等;并与库里快照原文逐项对上
//    (脚本自己把分换成美元串,不调被测代码的换算);快照缺失的租户 → 偿付块 null、页面写「还没核对过」,不是 0。
// ② 冻结资产单列、不计入可用:真实 `runSolvencyCheck`(链上余额走桩)+ 一张未关闭 `token_frozen` 单 →
//    可用 = 未冻结那部分,冻结单列,两者不相加。
// ③ 账本四类各造一例(绕过记账函数的裸 SQL,只在夹具租户)→ 真实 T14 建单 → 标题计数 = 明细行数 = 库里
//    未关闭 D15 单按细类的张数;`ledger-audit` 快照写成「0 条」也不影响标题(计数不取快照);跨租户一类
//    本租户只看自己这一侧,对方租户的 id / 账户一个都不在响应体里(两个租户各看各的)。
// ④ D20:经真实入账路径的一笔加密充值 → 真实 D01/D20 一轮 → 0;把它的凭证幂等键挪走(断链)→ 再跑 → +1;
//    深链指向差错台 D20。
// ⑤ D22:最近一天平 / 不平 / 核不了各一格,计数 = 余额调节接口对同一天读到的结论计数;更早那一天不算;
//    深链(那一天 + 每种结论)打开是 200。
// ⑥ 旧页:旧 funds 接口 T18 起删除(404),充提按状态三组数据改由对账总览接口下发(偿付 / 账本 / 待归集字段一个都不下发);
//    原路径改放对账总览,跳转提示已删,没有偿付 / 账本卡的构件。
// ⑧ 隔离与权限:未登录 401 · 无 `recon.manage` 403 · 平台身份 403 · 带别的租户 id 当参数照样只回自己的 ·
//    B 的操作员读不到 A 的快照 / 明细 / 计数(B 的 D20 与 D22 夹具也不会进 A 的数)。页面三态(跳登录 / 弹回 / 200)。
// ⑨ 全程只读:页面与接口读前读后,夹具租户的分录数、每个账户余额、快照行、差错单、调节表逐项不变。
//
// L-209:所有模块 import 之后才摘平台第三方 key,并拦截一切非本地请求,末尾断言非本地请求 0 次。
// 共享库口径(L-189):只动本脚本的租户;平台操作员 / 角色按 id 删;夹具租户名下的 SystemState 行收尾删并回查为 0。

import crypto, { randomUUID } from 'node:crypto';
import type { Prisma, Tenant } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { runSolvencyCheck, type BalanceFetcher } from '../src/lib/solvency';
import { setTreasuryAddresses } from '../src/lib/custody';
import { networkConfig } from '../src/lib/networks';
import { openOrRecur } from '../src/lib/reconExceptions';
import { reconExceptionKind, UNCLOSED_RECON_EXCEPTION_STATUSES } from '../src/lib/reconExceptionSpec';
import { openLedgerAuditExceptions } from '../src/lib/ledgerAuditExceptions';
import { creditCryptoTransfer } from '../src/lib/deposits';
import { runD01ForTenantNetwork, type PointQuery } from '../src/lib/cryptoRecon';
import { recordRun, recordObservation } from '../src/lib/reconEvidence';
import { tenantDayStr } from '../src/lib/reconEvidenceSpec';
import { dimensionOf as chainDimensionOf } from '../src/lib/chainEvidenceSpec';
import { SheetItemsBuilder, judgeSheet, itemsToJson, fiatChannelKey } from '../src/lib/reconBalanceSheetSpec';
import type { SheetView } from '../src/lib/reconBalanceSheetViewSpec';
import type { SweepChainScanner, SweepReceiptFetcher } from '../src/lib/sweepVerify';
import type { SafetyPageData } from '../src/lib/reconSafetyViewSpec';
import { runE2E, trackTenant, countTenantRows, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

// ── L-209:import 全部完成之后才摘 key、装拦截 ──
const KEY_ENVS = ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY', 'OPS_ALERT_WEBHOOK'] as const;
const savedKeys: Record<string, string | undefined> = {};
for (const k of KEY_ENVS) { savedKeys[k] = process.env[k]; delete process.env[k]; }
const externalCalls: string[] = [];
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|\?|$)/.test(url)) {
    externalCalls.push(url.replace(/\?.*$/, '?…'));
    throw new Error('E2E 拦截:不许发非本地请求');
  }
  return origFetch(input, init);
}) as typeof fetch;

const BASE = process.env.BASE_URL ?? 'http://localhost:3183';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const STAMP = Date.now();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}
/** 脚本**自己**把分串换成接口用的美元小数串(不调被测代码的换算函数)。 */
function dec(cents: unknown): string | null {
  if (typeof cents !== 'string') return null;
  const c = BigInt(cents);
  const neg = c < 0n; const a = neg ? -c : c;
  return `${neg ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`;
}

// ── 夹具:租户 / 操作员 / 会话 ──────────────────────────────────────────────────
const fixtureTenantIds: string[] = [];
const platformOpIds: string[] = [];
const platformRoleIds: string[] = [];

async function mkTenant(tag: string, config: Record<string, unknown>): Promise<Tenant> {
  const t = await prisma.tenant.create({ data: { slug: `e2e-t28-${tag}-${STAMP}`, name: `T28 资金安全 E2E · ${tag}`, status: 'ACTIVE', config: config as object } });
  trackTenant(t.id); // 建完立刻登记,异常出口也清
  fixtureTenantIds.push(t.id);
  return t;
}
let seq = 0;
/** 操作员 + 会话。token 只留在内存里交给 fetch,不打印、不落盘(L-208)。 */
async function mkOp(tenantId: string | null, tag: string, perms: string[]) {
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t28-${tag}-${STAMP}-${++seq}`, permissions: perms } });
  if (tenantId === null) platformRoleIds.push(role.id);
  const op = await prisma.operator.create({
    data: { tenantId, email: `t28-${tag}-${STAMP}-${++seq}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T28 ${tag}`, roleId: role.id, isSuper: false },
  });
  if (tenantId === null) platformOpIds.push(op.id);
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { id: op.id, token };
}

async function getRaw(token: string | null, path: string, manual = false) {
  const headers: Record<string, string> = {};
  if (token) headers.cookie = `${COOKIE}=${token}`;
  const r = await fetch(`${BASE}${path}`, { headers, redirect: manual ? 'manual' : 'follow' });
  const text = await r.text();
  let location = r.headers.get('location');
  if (!location && manual) {
    const t = text.replace(/&amp;/g, '&');
    const m = t.match(/NEXT_REDIRECT;(?:replace|push);([^;"]+);/) ?? t.match(/http-equiv="refresh" content="\d+;url=([^"]+)"/);
    if (m) location = m[1];
  }
  return { status: r.status, text, location };
}
async function api<T>(token: string | null, path: string) {
  const r = await getRaw(token, path);
  let body: { ok?: boolean; data?: T; error?: string } = {};
  try { body = JSON.parse(r.text); } catch { /* 非 JSON */ }
  return { status: r.status, text: r.text, body };
}
const safetyApi = (token: string | null, qs = '') => api<SafetyPageData>(token, `/api/admin/reconciliation/safety${qs}`);

// ── 夹具:资金 ──────────────────────────────────────────────────────────────────

/** 玩家入金(夹具):EXTERNAL → USER,走真实记账函数。 */
async function seedBalance(tenantId: string, userId: string, cents: bigint) {
  await prisma.$transaction(async (tx) => {
    const ua = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-recon-safety-page 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT', reference: `e2e-t28-seed:${userId}`,
      postings: [{ account: ext, amount: -cents }, { account: ua, amount: cents }],
    });
  });
}

// 链上余额桩:按(链, 地址, 合约)查表;表里没有 = 0。
const ETH = networkConfig('ETHEREUM');
const USDT = ETH.tokens.find((x) => x.symbol === 'USDT')!;
const USDC = ETH.tokens.find((x) => x.symbol === 'USDC')!;
const chainTable = new Map<string, bigint>();
const chainKey = (network: string, address: string, contract: string) => `${network}|${address.toLowerCase()}|${contract.toLowerCase()}`;
function setChainCents(address: string, token: { contract: string; decimals: number }, cents: bigint) {
  chainTable.set(chainKey('ETHEREUM', address, token.contract), cents * 10n ** BigInt(token.decimals - 2));
}
const stubFetch: BalanceFetcher = async ({ network, address, tokenContract }) => chainTable.get(chainKey(network, address, tokenContract)) ?? 0n;
const stubReceipt: SweepReceiptFetcher = async () => { throw new Error('本 E2E 不该走到归集验真取数'); };
const stubScanner: SweepChainScanner = {
  head: async () => { throw new Error('本 E2E 不该走到归集补录扫描'); },
  transfersTo: async () => { throw new Error('本 E2E 不该走到归集补录扫描'); },
};

// 调节表:用第②段纯层判一次、按 `writeSheet` 的同一形状落一行(与 e2e-recon-close-page 同一写法)。
async function putSheet(p: {
  tenantId: string; channelKey: string; windowDate: string; unit: string; decimals: number | null;
  oursMinor: bigint | null; theirsMinor: bigint | null; anchorOpening?: bigint | null; createdAt: Date;
  oursReason?: string; theirsReason?: string;
}) {
  const jd = judgeSheet({
    channelKey: p.channelKey, oursMinor: p.oursMinor, theirsMinor: p.theirsMinor, items: new SheetItemsBuilder().build(),
    oursUnknownReason: p.oursReason ?? null, theirsUnknownReason: p.theirsReason ?? null, anchorOpening: p.anchorOpening,
  });
  return prisma.reconBalanceSheet.create({
    data: {
      tenantId: p.tenantId, channelKey: p.channelKey, windowDate: p.windowDate,
      cutoffAt: p.theirsMinor === null ? null : new Date(`${p.windowDate}T23:00:00Z`), blockNumber: null,
      unit: p.unit, decimals: p.decimals, oursMinor: p.oursMinor, theirsMinor: p.theirsMinor, openingMinor: jd.openingToWrite,
      itemsJson: itemsToJson(jd.items) as unknown as Prisma.InputJsonValue, outcome: jd.outcome, unresolvedReason: jd.unresolvedReason,
      createdAt: p.createdAt,
    },
  });
}

/** ⑨ 的指纹:夹具租户的分录数 · 每个账户余额 · 快照行 · 差错单 · 调节表。 */
async function fingerprint(): Promise<string> {
  const ids = fixtureTenantIds;
  const [je, acc, states, excs, sheets] = await Promise.all([
    prisma.journalEntry.count({ where: { tenantId: { in: ids } } }),
    prisma.account.findMany({ where: { tenantId: { in: ids } }, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
    prisma.systemState.findMany({ where: { OR: ids.map((id) => ({ key: { contains: id } })) }, select: { key: true, value: true, updatedAt: true }, orderBy: { key: 'asc' } }),
    prisma.reconException.findMany({ where: { tenantId: { in: ids } }, select: { id: true, status: true, seenCount: true, lastSeenAt: true, version: true }, orderBy: { id: 'asc' } }),
    prisma.reconBalanceSheet.count({ where: { tenantId: { in: ids } } }),
  ]);
  return j({ je, acc, states, excs, sheets });
}

// ── 造账本异常(绕过记账函数,只有这样才造得出来;与 e2e-ledger-audit-exceptions 同一手法)────
async function mkDrift(tenantId: string, userId: string, amountMinor: bigint) {
  const acct = await prisma.$transaction((tx) => getOrCreateAccount(tx, { tenantId, type: 'BONUS', currency: 'USD', userId }));
  await prisma.$executeRaw`UPDATE "Account" SET balance = balance + ${amountMinor} WHERE id = ${acct.id}`;
  onCleanup(`还原漂移 ${acct.id}`, async () => { await prisma.$executeRaw`UPDATE "Account" SET balance = balance - ${amountMinor} WHERE id = ${acct.id}`; });
  return acct.id;
}
async function mkUnbalanced(tenantId: string, userId: string, amountMinor: bigint) {
  const acct = await prisma.$transaction((tx) => getOrCreateAccount(tx, { tenantId, type: 'RAKEBACK', currency: 'USD', userId }));
  const entryId = randomUUID(); const postingId = randomUUID();
  await prisma.$executeRaw`INSERT INTO "JournalEntry" (id, "tenantId", type, reference, "idempotencyKey", metadata, "createdAt")
    VALUES (${entryId}, ${tenantId}, 'ADJUSTMENT'::"JournalType", ${`t28-unbalanced-${STAMP}`}, NULL, '{}'::jsonb, now())`;
  await prisma.$executeRaw`INSERT INTO "Posting" (id, "journalEntryId", "accountId", amount, "createdAt") VALUES (${postingId}, ${entryId}, ${acct.id}, ${amountMinor}, now())`;
  await prisma.$executeRaw`UPDATE "Account" SET balance = ${amountMinor} WHERE id = ${acct.id}`;
  onCleanup(`还原不相抵凭证 ${entryId}`, async () => {
    await prisma.$executeRaw`DELETE FROM "Posting" WHERE id = ${postingId}`;
    await prisma.$executeRaw`DELETE FROM "JournalEntry" WHERE id = ${entryId}`;
    await prisma.$executeRaw`UPDATE "Account" SET balance = 0 WHERE id = ${acct.id}`;
  });
  return entryId;
}
async function mkCrossTenant(tenantAId: string, userIdA: string, tenantBId: string, userIdB: string, amountMinor: bigint) {
  const acctA = await prisma.$transaction((tx) => getOrCreateAccount(tx, { tenantId: tenantAId, type: 'REFERRAL', currency: 'USD', userId: userIdA }));
  const acctB = await prisma.$transaction((tx) => getOrCreateAccount(tx, { tenantId: tenantBId, type: 'REFERRAL', currency: 'USD', userId: userIdB }));
  const entryId = randomUUID(); const pA = randomUUID(); const pB = randomUUID();
  await prisma.$executeRaw`INSERT INTO "JournalEntry" (id, "tenantId", type, reference, "idempotencyKey", metadata, "createdAt")
    VALUES (${entryId}, ${tenantAId}, 'ADJUSTMENT'::"JournalType", ${`t28-cross-${STAMP}`}, NULL, '{}'::jsonb, now())`;
  await prisma.$executeRaw`INSERT INTO "Posting" (id, "journalEntryId", "accountId", amount, "createdAt") VALUES (${pA}, ${entryId}, ${acctA.id}, ${-amountMinor}, now())`;
  await prisma.$executeRaw`INSERT INTO "Posting" (id, "journalEntryId", "accountId", amount, "createdAt") VALUES (${pB}, ${entryId}, ${acctB.id}, ${amountMinor}, now())`;
  await prisma.$executeRaw`UPDATE "Account" SET balance = ${-amountMinor} WHERE id = ${acctA.id}`;
  await prisma.$executeRaw`UPDATE "Account" SET balance = ${amountMinor} WHERE id = ${acctB.id}`;
  onCleanup(`还原跨租户凭证 ${entryId}`, async () => {
    await prisma.$executeRaw`DELETE FROM "Posting" WHERE id IN (${pA}, ${pB})`;
    await prisma.$executeRaw`DELETE FROM "JournalEntry" WHERE id = ${entryId}`;
    await prisma.$executeRaw`UPDATE "Account" SET balance = 0 WHERE id IN (${acctA.id}, ${acctB.id})`;
  });
  return { entryId, accountAId: acctA.id, accountBId: acctB.id };
}
async function mkDuplicateSystemAccountGroup(tenantId: string) {
  const primary = await prisma.$transaction((tx) => getOrCreateAccount(tx, { tenantId, type: 'HOUSE', currency: 'USD' }));
  const dupId = randomUUID();
  await prisma.$executeRaw`INSERT INTO "Account" (id, "tenantId", "userId", type, currency, balance, "ownerKey", "createdAt", "updatedAt")
    VALUES (${dupId}, ${tenantId}, NULL, 'HOUSE'::"AccountType", 'USD', 0, ${`@system-e2e-t28-dup-${STAMP}`}, now(), now())`;
  onCleanup(`删重复系统账户 ${dupId}`, async () => { await prisma.$executeRaw`DELETE FROM "Account" WHERE id = ${dupId}`; });
  return { primaryId: primary.id, dupId };
}

// 远离真实日期的窗口日,别的会话的调节表不会落在这里。
const D_OLD = '2032-04-09';
const D_LATEST = '2032-04-10';
const D_B = '2032-04-11';
const CK1 = `crypto:ARBITRUM:0x${'a1'.repeat(20)}`;
const CK2 = `crypto:ARBITRUM:0x${'a2'.repeat(20)}`;
const FK = fiatChannelKey('sgpay');

async function main() {
  // 收尾(后登记先跑):这两条先登记 → 最后跑,在租户删完之后回查。
  onCleanup('回查:夹具租户名下各表与 SystemState 行 · 平台操作员与角色', async () => {
    const left = (await countTenantRows(fixtureTenantIds)).filter((r) => r.count > 0);
    const where = { OR: fixtureTenantIds.map((id) => ({ key: { contains: id } })) };
    console.log(`收尾回查:夹具租户名下有残留的表 ${left.length} 张${left.length ? ` ${j(left)}` : ''};`
      + `SystemState 剩 ${fixtureTenantIds.length ? await prisma.systemState.count({ where }) : 0} 行;`
      + `夹具租户剩 ${await prisma.tenant.count({ where: { id: { in: fixtureTenantIds } } })} 个;`
      + `平台操作员剩 ${await prisma.operator.count({ where: { id: { in: platformOpIds } } })} 个;`
      + `平台角色剩 ${await prisma.adminRole.count({ where: { id: { in: platformRoleIds } } })} 个`);
  });
  onCleanup('夹具租户的 SystemState 行 · 平台操作员与角色 · 还原 key 与 fetch', async () => {
    if (fixtureTenantIds.length > 0) await prisma.systemState.deleteMany({ where: { OR: fixtureTenantIds.map((id) => ({ key: { contains: id } })) } });
    if (platformOpIds.length > 0) {
      await prisma.operatorSession.deleteMany({ where: { operatorId: { in: platformOpIds } } });
      await prisma.operator.deleteMany({ where: { id: { in: platformOpIds } } });
    }
    if (platformRoleIds.length > 0) await prisma.adminRole.deleteMany({ where: { id: { in: platformRoleIds } } });
    globalThis.fetch = origFetch;
    for (const k of KEY_ENVS) { if (savedKeys[k] !== undefined) process.env[k] = savedKeys[k]; else delete process.env[k]; }
  });

  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  // ══ 夹具 ════════════════════════════════════════════════════════════════════
  const NET = 'ARBITRUM_SEPOLIA' as const;
  const A_ADDR = '0x00000000000000000000000000000000028a0a0a';
  const B_ADDR = '0x00000000000000000000000000000000028b0b0b';
  const cfg = { timezone: 0, custody: { enabled: ['ETHEREUM', NET], evm: { xpub: 'x', address0: '0x0', verified: true } } };
  const A = await mkTenant('a', cfg);
  const B = await mkTenant('b', cfg);
  const C = await mkTenant('c', { timezone: 0 }); // 从没核对过偿付的租户
  await setTreasuryAddresses(A.id, 'EVM', [A_ADDR]);
  await setTreasuryAddresses(B.id, 'EVM', [B_ADDR]);

  const opA = await mkOp(A.id, 'a', ['recon.manage']);
  const opANo = await mkOp(A.id, 'a-noperm', ['approvals.review']);
  const opB = await mkOp(B.id, 'b', ['recon.manage']);
  const opC = await mkOp(C.id, 'c', ['recon.manage']);
  const plat = await mkOp(null, 'platform', ['tenants.manage', 'recon.manage']);

  const uA = await prisma.user.create({ data: { tenantId: A.id, username: `t28-a-${STAMP}`, passwordHash: 'x'.repeat(60) } });
  const uB = await prisma.user.create({ data: { tenantId: B.id, username: `t28-b-${STAMP}`, passwordHash: 'x'.repeat(60) } });
  await seedBalance(A.id, uA.id, 10_000n); // 负债 $100
  await seedBalance(B.id, uB.id, 4_000n);  // 负债 $40

  // A:国库 USDT $300 被冻结(未关闭的 token_frozen 单,真实建单入口)+ USDC $200 可用 → 可用 $200 ≥ 负债 $100 → 覆盖
  await openOrRecur({
    tenantId: A.id, source: 'SYSTEM', dimension: 'D04', kind: reconExceptionKind('token_frozen'), dedupeKey: `e2e-t28-frozen-a-${STAMP}`,
    actor: null, actorLabel: 'e2e-recon-safety-page',
    oursSnapshot: { role: 'treasury', address: A_ADDR, tokenContract: USDT.contract, symbol: 'USDT' },
    theirsSnapshot: { network: 'ETHEREUM', role: 'treasury', address: A_ADDR, tokenContract: USDT.contract, symbol: 'USDT', frozenBalanceUsdCents: '1' },
  });
  setChainCents(A_ADDR, USDT, 30_000n);
  setChainCents(A_ADDR, USDC, 20_000n);
  setChainCents(B_ADDR, USDC, 9_000n);

  // ⓪ 桩自证:按真实入参(链, 地址, 合约)返回,喂错任何一样都查不到
  const probe = (network: string, address: string, contract: string) =>
    stubFetch({ network: network as 'ETHEREUM', address, tokenContract: contract, rpcUrl: null, tronApiKey: null });
  check('⓪桩:对的(链, 地址, 合约)查得到', (await probe('ETHEREUM', A_ADDR, USDC.contract)) === 20_000n * 10_000n);
  check('⓪桩:换地址 / 换币 / 换链都查不到', (await probe('ETHEREUM', B_ADDR, USDT.contract)) === 0n
    && (await probe('ETHEREUM', A_ADDR, '0x' + '99'.repeat(20))) === 0n && (await probe('ARBITRUM', A_ADDR, USDC.contract)) === 0n);

  await runSolvencyCheck(stubFetch, stubReceipt, stubScanner, async () => 0n,
    { onlyTenantIds: [A.id, B.id], reportConditionFn: async () => undefined, sendNoticeFn: async () => undefined });
  const snapRow = async (id: string) => prisma.systemState.findUnique({ where: { key: `solvency:${id}` } });
  const snapA = JSON.parse((await snapRow(A.id))?.value ?? '{}') as Record<string, unknown>;
  check('前置:A 的偿付快照落库(覆盖;可用 $200 · 冻结 $300 · 负债 $100)', snapA.level === 'ok' && snapA.assetsCents === '20000' && snapA.frozenCents === '30000' && snapA.liabilitiesCents === '10000', j(snapA));
  check('前置:C 没有偿付快照', (await snapRow(C.id)) === null);

  // ③ 账本四类各造一例(A),跨租户那条牵连 B;真实 T14 建单
  const driftAcct = await mkDrift(A.id, uA.id, 12_345n);
  const unbalEntry = await mkUnbalanced(A.id, uA.id, 777n);
  const cross = await mkCrossTenant(A.id, uA.id, B.id, uB.id, 500n);
  const dup = await mkDuplicateSystemAccountGroup(A.id);
  await openLedgerAuditExceptions({ tenantId: A.id });
  // 计数不取快照:`ledger-audit` 快照写成「严重,但各类 0 条」(= 快照还没跟上的样子),标题照样要是真计数
  await prisma.systemState.upsert({
    where: { key: `ledger-audit:${A.id}` },
    create: { key: `ledger-audit:${A.id}`, value: JSON.stringify({ at: new Date().toISOString(), level: 'critical', detail: 'E2E 夹具快照', driftedAccounts: 0, unbalancedEntries: 0, accountsChecked: 4, driftAbsMinor: '0' }) },
    update: { value: JSON.stringify({ at: new Date().toISOString(), level: 'critical', detail: 'E2E 夹具快照', driftedAccounts: 0, unbalancedEntries: 0, accountsChecked: 4, driftAbsMinor: '0' }) },
  });

  // ④ D20:A 一笔经真实入账路径的加密充值 + 当天观测与取数结论 → D01/D20 一轮
  const tok = networkConfig(NET).tokens[0];
  const today = tenantDayStr(new Date(), 0);
  const depAddr = `0xdep${STAMP}28a`.toLowerCase();
  await prisma.depositAddress.create({ data: { tenantId: A.id, userId: uA.id, family: 'EVM', address: depAddr } });
  const txHash = `0x28${STAMP}${crypto.randomBytes(8).toString('hex')}`.padEnd(66, '0').slice(0, 66);
  const credited = await creditCryptoTransfer({ network: NET, token: tok, txHash, logIndex: 0, toAddress: depAddr, baseUnits: 4_000_000n, confirmations: networkConfig(NET).confirmations });
  check('前置:D20 那笔充值经真实入账路径入账', credited.status === 'credited', j(credited));
  await recordObservation({
    tenantId: A.id, dimension: chainDimensionOf(NET), windowDate: today, sourceKind: 'SAME_SOURCE', factKey: `${txHash}:0`,
    raw: { transactionHash: txHash, logIndex: 0, from: '0xplayer', to: depAddr, value: '4000000', token: tok.symbol },
  });
  await recordRun({
    tenantId: A.id, dimension: chainDimensionOf(NET), windowDate: today, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
    consistentCount: 1, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, startedAt: new Date(), finishedAt: new Date(),
  });
  const pointCalls: string[] = [];
  const pointQuery: PointQuery = async (a) => { pointCalls.push(a.txHash); return { lookupFailed: true }; };
  const opsAlerts: unknown[] = [];
  const tenantA = await prisma.tenant.findUniqueOrThrow({ where: { id: A.id } });
  const d20Count = (tid: string) => prisma.reconException.count({ where: { tenantId: tid, dimension: 'D20', kind: 'ledger_link_missing', status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] } } });
  await runD01ForTenantNetwork(tenantA, NET, today, { pointQuery, opsAlertFn: async (a) => { opsAlerts.push(a); } });
  const d20Before = await d20Count(A.id);
  const s20a = await safetyApi(opA.token);
  check('④ 凭证在:D20 未关闭 0 张(库)= 页面 0', d20Before === 0 && s20a.body.data?.linkClosure.openCount === 0, `${d20Before} / ${s20a.body.data?.linkClosure.openCount}`);
  // 断链:把这笔充值的入账凭证幂等键挪走(等价于「按键找不到凭证」),不删分录、不动余额
  const moved = await prisma.journalEntry.updateMany({ where: { tenantId: A.id, idempotencyKey: { startsWith: 'deposit:' } }, data: { idempotencyKey: `e2e-t28-moved:${STAMP}` } });
  check('前置:挪走了恰好 1 张入账凭证的键', moved.count === 1, `${moved.count}`);
  await runD01ForTenantNetwork(tenantA, NET, today, { pointQuery, opsAlertFn: async (a) => { opsAlerts.push(a); } });
  check('④ 前置:点查桩与熔断告警都没被调到(本轮只该判 D20)', pointCalls.length === 0 && opsAlerts.length === 0, j({ pointCalls, opsAlerts }));

  // ⑤ D22:A 最近一天三格(平 / 不平 / 核不了)+ 更早一天一格;B 更晚一天一格
  const t0 = new Date(Date.now() - 10 * 60_000);
  await putSheet({ tenantId: A.id, channelKey: FK, windowDate: D_OLD, unit: 'CNY', decimals: null, oursMinor: null, theirsMinor: null, oursReason: '缺前一天的余额快照', theirsReason: '当日无余额快照', createdAt: t0 });
  const sBal = await putSheet({ tenantId: A.id, channelKey: CK1, windowDate: D_LATEST, unit: 'USDT', decimals: 6, oursMinor: 100_000_000n, theirsMinor: 100_000_000n, anchorOpening: 0n, createdAt: t0 });
  const sUnb = await putSheet({ tenantId: A.id, channelKey: CK2, windowDate: D_LATEST, unit: 'USDT', decimals: 6, oursMinor: 100_000_000n, theirsMinor: 150_000_000n, anchorOpening: 0n, createdAt: t0 });
  const sUnr = await putSheet({ tenantId: A.id, channelKey: FK, windowDate: D_LATEST, unit: 'CNY', decimals: null, oursMinor: null, theirsMinor: null, oursReason: '缺前一天的余额快照', theirsReason: '当日无余额快照', createdAt: t0 });
  await putSheet({ tenantId: B.id, channelKey: CK1, windowDate: D_B, unit: 'USDT', decimals: 6, oursMinor: 1n, theirsMinor: 9n, anchorOpening: 0n, createdAt: t0 });
  check('前置:A 最近一天三格的结论 = 平 / 不平 / 核不了', sBal.outcome === 'BALANCED' && sUnb.outcome === 'UNBALANCED' && sUnr.outcome === 'UNRESOLVABLE', j([sBal.outcome, sUnb.outcome, sUnr.outcome]));

  // ⑧ 的对照夹具:B 自己也有一张 D20 断链单(A 的计数里不许出现它)
  await openOrRecur({
    tenantId: B.id, source: 'SYSTEM', dimension: 'D20', kind: reconExceptionKind('ledger_link_missing'), dedupeKey: `e2e-t28-d20-b-${STAMP}`,
    actor: null, actorLabel: 'e2e-recon-safety-page', oursSnapshot: {}, theirsSnapshot: {},
  });

  // ══ 读:从这里开始只读(⑨)════════════════════════════════════════════════════
  const before = await fingerprint();

  const rA = await safetyApi(opA.token);
  const dA = rA.body.data;
  check('A:接口 200', rA.status === 200 && !!dA, `${rA.status} ${rA.body.error ?? ''}`);
  if (!dA) throw new Error('A 的资金安全接口没有数据,后面的断言没有意义');

  // ── ① 偿付块 = 平台偿付接口同一份快照 ──────────────────────────────────────────
  console.log('① 偿付块与平台偿付接口同一份快照');
  const platRes = await api<{ tenants: Array<{ tenantId: string; solvency: Record<string, unknown> | null; ledger: Record<string, unknown> | null }> }>(plat.token, '/api/platform/solvency');
  const platA = platRes.body.data?.tenants.find((t) => t.tenantId === A.id);
  check('① 平台偿付接口 200、有 A 这一行', platRes.status === 200 && !!platA?.solvency, `${platRes.status}`);
  const sa = dA.solvency as unknown as Record<string, unknown> | null;
  const keysP = Object.keys(platA?.solvency ?? {}).sort();
  const keysS = Object.keys(sa ?? {}).sort();
  check('① 偿付块字段集合与平台接口完全相同', j(keysP) === j(keysS), `平台 ${j(keysP)} · 本页 ${j(keysS)}`);
  const diffKeys = keysP.filter((k) => j(platA?.solvency?.[k]) !== j(sa?.[k]));
  check('① 偿付块逐字段 = 平台偿付接口(同一份快照、同一个换算)', diffKeys.length === 0 && keysP.length >= 17, `不同的字段:${j(diffKeys)}`);
  // 直接读库核对(测量工具):脚本自己换算快照里的分
  const exp = {
    liabilitiesUsd: dec(snapA.liabilitiesCents), assetsUsd: dec(snapA.assetsCents), frozenUsd: dec(snapA.frozenCents),
    playerBalanceUsd: dec(snapA.playerBalanceCents), pendingWithdrawalUsd: dec(snapA.pendingWithdrawalCents),
    pendingReferralUsd: dec(snapA.pendingReferralCents), pendingRebateUsd: dec(snapA.pendingRebateCents), lockedBonusUsd: dec(snapA.lockedBonusCents),
  };
  const mism = Object.entries(exp).filter(([k, v]) => sa?.[k] !== v);
  check('① 偿付块每个金额 = 库里快照原文(脚本自己换算)', mism.length === 0 && exp.liabilitiesUsd === '100.00', `对不上:${j(mism)} · 期望 ${j(exp)}`);
  check('① 快照时刻 = 库里快照的 at;结论 = 覆盖', sa?.at === snapA.at && sa?.level === 'ok', j({ at: sa?.at, level: sa?.level }));
  // 实时负债此刻已经不等于快照(D15 漂移 +$123.45、D20 充值 +$4):页面给的是快照那一份
  const liveUserBal = await prisma.account.aggregate({ where: { tenantId: A.id, type: 'USER' }, _sum: { balance: true } });
  check('① 负债读的是快照,不是实时(此刻实时玩家余额已变,页面仍 = 快照)', dec(String(liveUserBal._sum.balance ?? 0n)) !== sa?.playerBalanceUsd && sa?.playerBalanceUsd === dec(snapA.playerBalanceCents),
    `实时 ${dec(String(liveUserBal._sum.balance ?? 0n))} · 页面 ${String(sa?.playerBalanceUsd)}`);
  check('① 账本整体与平台同源(级别 / 对象数 / 时刻)', platA?.ledger?.level === dA.ledger.audit?.level && platA?.ledger?.accountsChecked === dA.ledger.audit?.accountsChecked && platA?.ledger?.at === dA.ledger.audit?.ranAt,
    j({ plat: platA?.ledger, page: dA.ledger.audit }));
  const rC = await safetyApi(opC.token);
  check('① 快照缺失(C):偿付块 null —— 不是一串 0', rC.status === 200 && rC.body.data?.solvency === null, j(rC.body.data?.solvency));
  const pageC = await getRaw(opC.token, '/admin/reconciliation/safety');
  check('① 快照缺失(C):页面写「还没核对过」,不出现 $0.00', pageC.status === 200 && pageC.text.includes('还没核对过') && !pageC.text.includes('$0.00'), `${pageC.status}`);

  // ── ② 冻结单列、不计入可用 ───────────────────────────────────────────────────
  console.log('② 冻结资产单列');
  check('② 可用链上资产 = 未冻结那部分($200),冻结 $300 单列', dA.solvency?.assetsUsd === '200.00' && dA.solvency?.frozenUsd === '300.00', j({ a: dA.solvency?.assetsUsd, f: dA.solvency?.frozenUsd }));
  check('② 可用 ≠ 可用 + 冻结(没有加回去)', dA.solvency?.assetsUsd !== '500.00');
  const fl = dA.solvency?.frozenLines ?? [];
  check('② 冻结明细一行(USDT · $300 · 地址缩写,不带完整地址)', fl.length === 1 && fl[0].symbol === 'USDT' && fl[0].usd === '300.00' && !rA.text.includes(A_ADDR), j(fl));

  // ── ③ 账本四类:标题计数 = 明细行数 = 库里未关闭 D15 单张数 ─────────────────────────
  console.log('③ 账本四类');
  const dbD15 = async (tid: string) => {
    const g = await prisma.reconException.groupBy({ by: ['kind'], where: { tenantId: tid, dimension: 'D15', status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] } }, _count: { _all: true } });
    return Object.fromEntries(g.map((x) => [x.kind, x._count._all])) as Record<string, number>;
  };
  const dbA = await dbD15(A.id);
  for (const c of dA.ledger.categories) {
    check(`③ A · ${c.label}:标题 ${c.count} = 明细 ${c.rows.length} = 库里未关闭单 ${dbA[c.kind] ?? 0} = 1`, c.count === 1 && c.rows.length === 1 && (dbA[c.kind] ?? 0) === 1,
      j({ count: c.count, rows: c.rows.length, db: dbA[c.kind] }));
    check(`③ A · ${c.label}:深链带维度 D15 + 细类`, c.deepLink === `/admin/reconciliation/exceptions?dimension=D15&kind=${c.kind}`, c.deepLink);
  }
  const cat = (d: SafetyPageData, k: string) => d.ledger.categories.find((c) => c.kind === k)!;
  check('③ 漂移明细指向造的那个账户、差额 $123.45', j(cat(dA, 'ledger_drifted_account').rows).includes(driftAcct) && j(cat(dA, 'ledger_drifted_account').rows).includes('"diffUsd":"123.45"'), j(cat(dA, 'ledger_drifted_account').rows));
  check('③ 不相抵明细指向造的那张凭证', j(cat(dA, 'ledger_unbalanced_entry').rows).includes(unbalEntry));
  check('③ 重复系统账户明细含两行账户', j(cat(dA, 'ledger_duplicate_system_account').rows).includes(dup.primaryId) && j(cat(dA, 'ledger_duplicate_system_account').rows).includes(dup.dupId));
  const crossA: unknown = cat(dA, 'ledger_cross_tenant_entry').rows;
  check('③ 跨租户(A 是凭证方):只有「牵连了 1 个外部租户」,没有对方账户腿', j(crossA) === j([{ entryId: cross.entryId, side: 'own_entry', foreignTenantCount: 1, legs: [] }]), j(crossA));
  check('③ 跨租户:A 的响应体里没有 B 的租户 id / 账户 id', !rA.text.includes(B.id) && !rA.text.includes(cross.accountBId));
  check('③ 计数不取快照:ledger-audit 快照写着 0 条,标题仍是真计数', cat(dA, 'ledger_drifted_account').count === 1 && cat(dA, 'ledger_unbalanced_entry').count === 1);
  const rB = await safetyApi(opB.token);
  const dB = rB.body.data!;
  const dbB = await dbD15(B.id);
  const crossB = cat(dB, 'ledger_cross_tenant_entry');
  check('③ 跨租户(B 是被牵连方):标题 1 = 明细 1 = 库里 1,只列 B 自己被牵连的账户', crossB.count === 1 && crossB.rows.length === 1 && dbB.ledger_cross_tenant_entry === 1
    && j(crossB.rows) === j([{ entryId: cross.entryId, side: 'own_account', foreignTenantCount: null, legs: [{ accountId: cross.accountBId, accountType: 'REFERRAL', accountCurrency: 'USD', amountMinor: '500' }] }]), j(crossB.rows));
  check('③ 跨租户:B 的响应体里没有 A 的租户 id / A 的账户 id', !rB.text.includes(A.id) && !rB.text.includes(cross.accountAId) && !rB.text.includes(driftAcct));

  // ── ④ D20 ────────────────────────────────────────────────────────────────────
  console.log('④ 单据↔凭证闭合');
  const d20After = await d20Count(A.id);
  check('④ 断链之后:库里 A 的 D20 未关闭 +1,页面计数 = 库', d20After === d20Before + 1 && dA.linkClosure.openCount === d20After, `${d20Before} → ${d20After} · 页面 ${dA.linkClosure.openCount}`);
  check('④ 深链指向差错台 D20 · 单据↔凭证断链', dA.linkClosure.deepLink === '/admin/reconciliation/exceptions?dimension=D20&kind=ledger_link_missing', dA.linkClosure.deepLink);
  const excList = await api<{ rows: { id: string; dimension: string; kind: string }[]; total: number }>(opA.token, '/api/admin/reconciliation/exceptions?dimension=D20&kind=ledger_link_missing');
  check('④ 深链落地:差错台按同样筛选列出的张数 = 页面计数', excList.status === 200 && excList.body.data?.total === dA.linkClosure.openCount, `${excList.status} ${excList.body.data?.total}`);

  // ── ⑤ D22 ────────────────────────────────────────────────────────────────────
  console.log('⑤ 资产端账实相符');
  const am = dA.assetMatch;
  const close = await api<{ rows: SheetView[] }>(opA.token, `/api/admin/reconciliation/close?from=${D_LATEST}&to=${D_LATEST}`);
  const closeCounts = { BALANCED: 0, UNBALANCED: 0, UNRESOLVABLE: 0 } as Record<string, number>;
  for (const r of close.body.data?.rows ?? []) closeCounts[r.outcome] += 1;
  check('⑤ 最近一天 = A 自己最新那天(B 更晚那一天不算进来,更早那一天也不算)', am.latestDay === D_LATEST, String(am.latestDay));
  check('⑤ 平 / 不平 / 核不了 = 1 / 1 / 1 = 余额调节接口读同一天', j(am.counts) === j({ BALANCED: 1, UNBALANCED: 1, UNRESOLVABLE: 1 }) && j(am.counts) === j(closeCounts), `页面 ${j(am.counts)} · 调节接口 ${j(closeCounts)}`);
  check('⑤ 深链 = 余额调节页那一天', am.deepLink === `/admin/reconciliation/close?from=${D_LATEST}&to=${D_LATEST}`, am.deepLink);
  for (const link of [am.deepLink, am.outcomeLinks.UNBALANCED]) {
    const p = await getRaw(opA.token, link);
    check(`⑤ 深链可达:${link} → 200`, p.status === 200 && p.text.includes('余额调节'), `${p.status}`);
  }
  const pUnb = await getRaw(opA.token, am.outcomeLinks.UNBALANCED);
  check('⑤ 「不平」深链首屏只带不平那一格', pUnb.text.includes(sUnb.id) && !pUnb.text.includes(sBal.id), '');

  // ── ⑥ 旧页与旧接口(T18:旧接口删除,同一路径改放对账总览)───────────────────────
  console.log('⑥ 旧页与旧接口');
  const funds = await getRaw(opA.token, '/api/admin/reconciliation/funds');
  check('⑥ 旧接口 funds 已删 → 404(充提按状态三栏改由对账总览接口下发)', funds.status === 404, `${funds.status}`);
  const ov = await api<Record<string, unknown>>(opA.token, '/api/admin/reconciliation/overview');
  check('⑥ 对账总览接口 200', ov.status === 200, `${ov.status}`);
  check('⑥ 对账总览响应体里没有偿付 / 账本字段(那两块在资金安全页,总览不另算)', !/playerLiabilityUsd|solvency|driftDetails|solvencyNote|unsweptUsd|ledgerAudit/.test(ov.text), '');
  const deps = (ov.body.data?.funds as { deposits?: Array<{ key: string; count: number }> } | undefined)?.deposits;
  check('⑥ 充提按状态数据仍在(总览下发):A 那笔入账的充值在「已入账」里', !!deps?.some((x) => x.key === 'CREDITED' && x.count === 1), j(deps));
  const oldPage = await getRaw(opA.token, '/admin/reconciliation');
  check('⑥ 原路径 200,页头是「对账总览」', oldPage.status === 200 && oldPage.text.includes('对账总览'), `${oldPage.status}`);
  check('⑥ 原路径不再有「已搬到『资金安全』」等跳转提示(菜单已覆盖)', !oldPage.text.includes('偿付与账本已搬到「资金安全」') && !oldPage.text.includes('实时监控已搬到「资金监控」页'));
  check('⑥ 原路径不出现偿付 / 账本卡(可用链上资产 · 冻结资产 · 账本漂移明细 · 资产口径说明 · 欠玩家(负债)都不在)',
    !/可用链上资产|冻结资产|账本漂移明细|资产口径 =|欠玩家\(负债\)/.test(oldPage.text), '');

  // ── ⑧ 隔离与权限 ─────────────────────────────────────────────────────────────
  console.log('⑧ 隔离与权限');
  const r401 = await safetyApi(null);
  check('⑧ 未登录 → 401', r401.status === 401, `${r401.status}`);
  const r403 = await safetyApi(opANo.token);
  check('⑧ 本租户没有 recon.manage → 403', r403.status === 403 && !r403.text.includes(snapA.at as string), `${r403.status}`);
  const rPlat = await safetyApi(plat.token);
  check('⑧ 平台身份(没有租户)→ 403(这一页只给租户自己看)', rPlat.status === 403, `${rPlat.status}`);
  const rBq = await safetyApi(opB.token, `?tenantId=${A.id}&tenant=${A.slug}`);
  check('⑧ B 带着 A 的租户 id 当参数:照样只回 B 自己的(偿付 = B 的快照)', rBq.status === 200 && rBq.body.data?.solvency?.liabilitiesUsd === '40.00' && !rBq.text.includes(A.id), j(rBq.body.data?.solvency?.liabilitiesUsd));
  check('⑧ B 读不到 A 的账本明细 / 计数(B 只有被牵连的那一类)', j(dB.ledger.categories.map((c) => c.count)) === j([0, 0, 1, 0]) && !rB.text.includes(unbalEntry) && !rB.text.includes(dup.dupId), j(dB.ledger.categories.map((c) => c.count)));
  check('⑧ B 的 D20 只数 B 自己那 1 张;A 的数里没有 B 那张', dB.linkClosure.openCount === 1 && dA.linkClosure.openCount === d20After && (await d20Count(B.id)) === 1, `${dB.linkClosure.openCount} / ${dA.linkClosure.openCount}`);
  check('⑧ B 的 D22 是 B 自己那一天,A 的最近一天里没有 B 的表', dB.assetMatch.latestDay === D_B && j(dB.assetMatch.counts) === j({ BALANCED: 0, UNBALANCED: 1, UNRESOLVABLE: 0 }), j(dB.assetMatch));
  const pageAnon = await getRaw(null, '/admin/reconciliation/safety', true);
  check('⑧ 页面未登录 → 跳登录', (pageAnon.location ?? '').includes('login'), `${pageAnon.status} ${pageAnon.location}`);
  const pageNo = await getRaw(opANo.token, '/admin/reconciliation/safety', true);
  check('⑧ 页面没有 recon.manage → 弹回(带拒绝原因)且正文不带数据', /denied/.test(pageNo.location ?? '') && !pageNo.text.includes(unbalEntry), `${pageNo.status} → ${pageNo.location}`);
  const pageA = await getRaw(opA.token, '/admin/reconciliation/safety');
  check('⑧ 页面 A → 200,首屏直出四块', pageA.status === 200 && ['偿付能力', '账本自洽', '单据↔凭证闭合', '资产端账实相符', '冻结资产'].every((s) => pageA.text.includes(s)), `${pageA.status}`);
  check('⑧ 页面 A 首屏没有 B 的任何 id', !pageA.text.includes(B.id) && !pageA.text.includes(cross.accountBId));

  // ── ⑨ 全程只读 ──────────────────────────────────────────────────────────────
  const after = await fingerprint();
  check('⑨ 页面与接口读前读后:分录数 · 账户余额 · 快照行 · 差错单 · 调节表逐项不变', before === after, before === after ? '' : '指纹变了');

  check('L-209 全程非本地请求 0 次', externalCalls.length === 0, j(externalCalls));
  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T28 资金安全页 E2E');
