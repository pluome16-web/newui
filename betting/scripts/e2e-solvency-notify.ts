// 偿付结论变化 → 租户对账运营站内信 · 平台偿付页分项 E2E(betting_test 专用)。
// 战役「对账优化」T13b(2026-09-28,台账 D-577 / D-579)。直调 + HTTP 两段:
// 直调段真实跑 `runSolvencyCheck`(链上余额经注入桩,`onlyTenantIds` 只含本脚本的夹具租户);
// HTTP 段按 `BASE_URL` 打一个指向 betting_test 的实例(平台偿付接口 / 租户资金安全接口 / 运营收件箱接口)。
//
// 单独手跑:BASE_URL=http://localhost:3171 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-solvency-notify.ts
// 只跑直调段(一次性库上做「取持权人去掉租户条件」证伪时用,那里没有实例):加环境变量 SKIP_HTTP=1(与回归聚合器的「跳过 HTTP」同一个开关)。
//
// ── 它证明什么 ──────────────────────────────────────────────────────────────
// ⓪ 桩自证:按真实入参(链, 地址, 合约)返回,喂错任何一样都查不到。
// ① 测量工具:租户 A(持 recon.manage 的运营 2 人 —— 一个靠角色、一个是租户超管 —— 加 1 个没有此权限的)
//    第一轮覆盖 → 0 条;桩余额调低 → 资不抵债 → 恰好 2 条、只给两个持权人,正文金额 = 脚本从快照分项**自己格式化**
//    的值;第三轮不变 → 仍 2 条;第四轮恢复 → 各再 1 条「已恢复」。条数与收件人一律**读库**核对。
// ② 有法币入账的租户 B:首轮资产不足 → 核不了 · 有法币入账 1 条(正文带法币累计净入金与冻结资产);再跑不变 → 不新增。
// ③ 旧快照:预置 A 的 `solvency:` 为旧形状 `level: 'skipped'` → 本轮没有已知地址 → 读成同一结论 → 不发。
// ④ 隔离:A 的变化不给 B 的运营发;B 的运营收件箱(HTTP)看不到 A 的信,A 的看不到 B 的。
// ⑤ 平台接口:带回负债四项 / 或有负债 / 可用 / 冻结与明细 / 法币净入金 / 快照时刻;未登录 401 · 租户身份 403;
//    租户资金安全接口(T28 起,原租户对账接口)分开下发「冻结资产」。
// ⑥ 发信失败:注入一次失败 → summary 失败 1、`cronDegraded` 黄、另一个运营照常收到;下一轮结论不变 → 不重发。
// ⑦ 不动钱:每一轮前后分录数与每个账户余额逐个不变。
// ⑧ 并发:两轮同时跑同一个租户的同一个变化 → 只发一条(行锁读旧值)。
//
// 共享库口径(L-189):只动本脚本的租户;平台操作员 / 平台角色按 id 删;夹具租户名下的 SystemState 行收尾删并回查为 0。

import crypto from 'node:crypto';
import type { Tenant } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { runSolvencyCheck, type BalanceFetcher, type SolvencyNoticeSender } from '../src/lib/solvency';
import { SOLVENCY_NOTICE_SENDER } from '../src/lib/solvencySpec';
import { setTreasuryAddresses } from '../src/lib/custody';
import { networkConfig } from '../src/lib/networks';
import { sendToOperator } from '../src/lib/notifications';
import { creditFiatDeposit } from '../src/lib/deposits';
import { openOrRecur } from '../src/lib/reconExceptions';
import { reconExceptionKind } from '../src/lib/reconExceptionSpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import type { SweepChainScanner, SweepReceiptFetcher } from '../src/lib/sweepVerify';
import { runE2E, trackTenant, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test / betting_test_<n>)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3171';
const NO_HTTP = process.env.SKIP_HTTP === '1';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const STAMP = Date.now();

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

const fixtureTenantIds: string[] = [];
const platformOpIds: string[] = [];
const platformRoleIds: string[] = [];

async function mkTenant(tag: string): Promise<Tenant> {
  const t = await prisma.tenant.create({
    data: {
      slug: `e2e-solvn-${tag}-${STAMP}`, name: `偿付发信 E2E ${tag}`,
      config: { custody: { enabled: ['ETHEREUM'], evm: { xpub: 'x', address0: '0x0', verified: true } } } as object,
    },
  });
  trackTenant(t.id); // 建完立刻登记,异常出口也清
  fixtureTenantIds.push(t.id);
  return t;
}
const mkUser = (tenantId: string, n: string) =>
  prisma.user.create({ data: { tenantId, username: `solvn-${n}-${STAMP}`, passwordHash: 'x'.repeat(60) } });

let seq = 0;
/** 操作员 + 会话。token 只留在内存里交给 fetch,不打印、不落盘。 */
async function mkOp(tenantId: string | null, tag: string, o: { perms?: string[]; isSuper?: boolean }) {
  const role = o.perms
    ? await prisma.adminRole.create({ data: { tenantId, name: `solvn-${tag}-${STAMP}-${++seq}`, permissions: o.perms } })
    : null;
  if (role && tenantId === null) platformRoleIds.push(role.id);
  const op = await prisma.operator.create({
    data: {
      tenantId, email: `solvn-${tag}-${STAMP}-${++seq}@e2e.local`, passwordHash: 'x'.repeat(60), name: `偿付发信 ${tag}`,
      roleId: role?.id ?? null, isSuper: o.isSuper ?? false,
    },
  });
  if (tenantId === null) platformOpIds.push(op.id);
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { id: op.id, token };
}

/** 玩家入金(夹具):EXTERNAL → USER。 */
async function seedBalance(tenantId: string, userId: string, cents: bigint) {
  await prisma.$transaction(async (tx) => {
    const ua = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-solvency-notify 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT', reference: `e2e-solvn-seed:${userId}`,
      postings: [{ account: ext, amount: -cents }, { account: ua, amount: cents }],
    });
  });
}

// ── 链上余额桩:按(链, 地址, 合约)查表;表里没有 = 0 ──────────────────────────
const ETH = networkConfig('ETHEREUM');
const TOKEN = (sym: string) => {
  const t = ETH.tokens.find((x) => x.symbol === sym);
  if (!t) throw new Error(`ETHEREUM 没有 ${sym}`);
  return t;
};
const USDT = TOKEN('USDT');
const USDC = TOKEN('USDC');
const chainTable = new Map<string, bigint>();
const chainKey = (network: string, address: string, contract: string) => `${network}|${address.toLowerCase()}|${contract.toLowerCase()}`;
function setChainCents(address: string, token: { contract: string; decimals: number }, cents: bigint) {
  chainTable.set(chainKey('ETHEREUM', address, token.contract), cents * 10n ** BigInt(token.decimals - 2));
}
const stubFetch: BalanceFetcher = async ({ network, address, tokenContract }) =>
  chainTable.get(chainKey(network, address, tokenContract)) ?? 0n;
const stubReceipt: SweepReceiptFetcher = async () => { throw new Error('本 E2E 不该走到归集验真取数'); };
const stubScanner: SweepChainScanner = {
  head: async () => { throw new Error('本 E2E 不该走到归集补录扫描'); },
  transfersTo: async () => { throw new Error('本 E2E 不该走到归集补录扫描'); },
};

/** ⑦ 的指纹:夹具租户的分录数 + 每个账户余额(逐个)。 */
async function moneyFingerprint(): Promise<string> {
  const [entries, accounts] = await Promise.all([
    prisma.journalEntry.count({ where: { tenantId: { in: fixtureTenantIds } } }),
    prisma.account.findMany({ where: { tenantId: { in: fixtureTenantIds } }, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
  ]);
  return `${entries}|${accounts.map((a) => `${a.id}:${a.balance}`).join(',')}`;
}
let rounds = 0;
let moneyMoved = 0;
async function runRound(ids: string[], sendNoticeFn?: SolvencyNoticeSender) {
  const before = await moneyFingerprint();
  const summary = await runSolvencyCheck(stubFetch, stubReceipt, stubScanner, async () => 0n,
    { onlyTenantIds: ids, reportConditionFn: async () => undefined, ...(sendNoticeFn ? { sendNoticeFn } : {}) });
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
/** 读库:发给这些操作员的偿付站内信(不信函数返回值)。 */
async function noticesTo(operatorIds: string[]) {
  return prisma.notification.findMany({
    where: { audience: 'OPERATOR', senderLabel: SOLVENCY_NOTICE_SENDER, targetUserId: { in: operatorIds } },
    orderBy: { createdAt: 'asc' },
  });
}
const countBy = (rows: Array<{ targetUserId: string | null }>, id: string) => rows.filter((r) => r.targetUserId === id).length;

/** 脚本**自己**把分串格式化成 `$1,234.56`(不调被测代码的格式化函数)。 */
function fmt(cents: unknown): string {
  const c = BigInt(String(cents));
  const neg = c < 0n;
  const abs = neg ? -c : c;
  const int = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const dec = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}$${int}.${dec}`;
}
/** 同上,但输出接口用的小数串(`1234.56`)。 */
function dec(cents: unknown): string {
  const c = BigInt(String(cents));
  return `${c / 100n}.${(c % 100n).toString().padStart(2, '0')}`;
}

async function main() {
  onCleanup('夹具租户的 SystemState 行 · 平台操作员与角色', async () => {
    if (fixtureTenantIds.length > 0) {
      const where = { OR: fixtureTenantIds.map((id) => ({ key: { contains: id } })) };
      await prisma.systemState.deleteMany({ where });
      console.log(`收尾回查:夹具租户名下 SystemState 剩 ${await prisma.systemState.count({ where })} 行;`
        + `夹具租户剩 ${await prisma.tenant.count({ where: { id: { in: fixtureTenantIds } } })} 个`);
    }
    if (platformOpIds.length > 0) {
      await prisma.operatorSession.deleteMany({ where: { operatorId: { in: platformOpIds } } });
      await prisma.operator.deleteMany({ where: { id: { in: platformOpIds } } });
    }
    if (platformRoleIds.length > 0) await prisma.adminRole.deleteMany({ where: { id: { in: platformRoleIds } } });
    console.log(`收尾回查:平台操作员剩 ${await prisma.operator.count({ where: { id: { in: platformOpIds } } })} 个,`
      + `平台角色剩 ${await prisma.adminRole.count({ where: { id: { in: platformRoleIds } } })} 个`);
  });

  const A_ADDR = '0x00000000000000000000000000000000005a0a0a';
  const B_ADDR = '0x00000000000000000000000000000000005b0b0b';
  const D_ADDR = '0x00000000000000000000000000000000005d0d0d';
  const E_ADDR = '0x00000000000000000000000000000000005e0e0e';
  const A = await mkTenant('a');
  const B = await mkTenant('b');
  const D = await mkTenant('d');
  const E = await mkTenant('e');
  await setTreasuryAddresses(A.id, 'EVM', [A_ADDR]);
  await setTreasuryAddresses(B.id, 'EVM', [B_ADDR]);
  await setTreasuryAddresses(D.id, 'EVM', [D_ADDR]);
  await setTreasuryAddresses(E.id, 'EVM', [E_ADDR]);

  // 运营:A 持 recon.manage 两人(角色 / 租户超管)+ 一个没有此权限的;B、D、E 各自的持权人。
  const opA1 = await mkOp(A.id, 'a-role', { perms: ['recon.manage'] });
  const opA2 = await mkOp(A.id, 'a-super', { isSuper: true });
  const opA3 = await mkOp(A.id, 'a-noperm', { perms: ['approvals.review'] });
  const opATm = await mkOp(A.id, 'a-tenants-manage', { perms: ['tenants.manage'] }); // ⑤ 租户身份拿着平台键也要 403
  const opB1 = await mkOp(B.id, 'b-role', { perms: ['recon.manage'] });
  const opD1 = await mkOp(D.id, 'd-role1', { perms: ['recon.manage'] });
  const opD2 = await mkOp(D.id, 'd-role2', { perms: ['recon.manage'] });
  const opE1 = await mkOp(E.id, 'e-role', { perms: ['recon.manage'] });
  const aHolders = [opA1.id, opA2.id];
  const allOps = [opA1.id, opA2.id, opA3.id, opATm.id, opB1.id, opD1.id, opD2.id, opE1.id];

  // 负债:每个租户一名玩家 $100
  for (const [t, n] of [[A, 'a1'], [B, 'b1'], [D, 'd1'], [E, 'e1']] as const) {
    const u = await mkUser(t.id, n);
    await seedBalance(t.id, u.id, 10_000n);
    if (t.id === B.id) {
      // B:经真实入账路径入一笔 $50 法币(负债 +$50,且「有过法币入账」)
      const o = await prisma.depositOrder.create({ data: { tenantId: B.id, userId: u.id, method: 'FIAT', channel: 'mock-fiat-bank', requestedCurrency: 'USD', requestedAmount: '50' } });
      await creditFiatDeposit({ orderId: o.id, tenantId: B.id, via: 'webhook' });
    }
  }
  // B:国库 USDT $30 被冻结(真实建单入口 openOrRecur)+ USDC $20 可用 → 可用 $20 < 负债 $150,有法币 → 核不了 · 有法币入账
  onCleanup('夹具租户的差错单', async () => {
    await prisma.reconExceptionNote.deleteMany({ where: { tenantId: { in: fixtureTenantIds } } });
    await prisma.reconException.deleteMany({ where: { tenantId: { in: fixtureTenantIds } } });
  });
  await openOrRecur({
    tenantId: B.id, source: 'SYSTEM', dimension: 'D04', kind: reconExceptionKind('token_frozen'), dedupeKey: `e2e-solvn-frozen-b-${STAMP}`,
    actor: null, actorLabel: 'e2e-solvency-notify',
    oursSnapshot: { role: 'treasury', address: B_ADDR, tokenContract: USDT.contract, symbol: 'USDT' },
    theirsSnapshot: { network: 'ETHEREUM', role: 'treasury', address: B_ADDR, tokenContract: USDT.contract, symbol: 'USDT', frozenBalanceUsdCents: '1' },
  });
  setChainCents(B_ADDR, USDT, 3_000n);
  setChainCents(B_ADDR, USDC, 2_000n);

  // ══ ⓪ 桩自证 ══════════════════════════════════════════════════════════════
  setChainCents(A_ADDR, USDT, 20_000n);
  const probe = (network: string, address: string, contract: string) =>
    stubFetch({ network: network as 'ETHEREUM', address, tokenContract: contract, rpcUrl: null, tronApiKey: null });
  check('⓪桩:对的(链, 地址, 合约)查得到', (await probe('ETHEREUM', A_ADDR, USDT.contract)) === 20_000n * 10_000n);
  check('⓪桩:换一个地址查不到', (await probe('ETHEREUM', D_ADDR, USDT.contract)) === 0n);
  check('⓪桩:同一地址换一个币查不到', (await probe('ETHEREUM', A_ADDR, USDC.contract)) === 0n);
  check('⓪桩:同一地址同一合约换一条链查不到', (await probe('ARBITRUM', A_ADDR, USDT.contract)) === 0n);

  // ══ ① 测量工具 ════════════════════════════════════════════════════════════
  console.log('① A:覆盖 → 资不抵债 → 不变 → 恢复');
  const r1 = await runRound([A.id, B.id]);
  const s1 = await snapshotOf(A.id);
  check('①第一轮 A 覆盖($200 ≥ $100)', s1.level === 'ok', String(s1.level));
  check('①第一轮 A 覆盖且没有上一轮 → A 的运营 0 条(读库)', (await noticesTo(allOps.filter((id) => id !== opB1.id))).length === 0);
  check('①第一轮 summary:只有 B 那 1 条,失败 0', r1.noticesSent === 1 && r1.noticesFailed === 0, JSON.stringify({ s: r1.noticesSent, f: r1.noticesFailed }));

  setChainCents(A_ADDR, USDT, 4_000n); // $40 < $100
  const r2 = await runRound([A.id, B.id]);
  const s2 = await snapshotOf(A.id);
  const n2 = await noticesTo([opA1.id, opA2.id, opA3.id, opATm.id]);
  check('①第二轮 A 资不抵债', s2.level === 'insolvent', String(s2.level));
  check('①第二轮 恰好 2 条(读库)', n2.length === 2, `${n2.length}`);
  check('①第二轮 只给两个持 recon.manage 的(角色 1 + 租户超管 1),没有权限的与拿着平台键的都没收到',
    countBy(n2, opA1.id) === 1 && countBy(n2, opA2.id) === 1 && countBy(n2, opA3.id) === 0 && countBy(n2, opATm.id) === 0,
    JSON.stringify(n2.map((n) => n.targetUserId === opA1.id ? 'A1' : n.targetUserId === opA2.id ? 'A2' : 'other')));
  check('①第二轮 站内信落在 A 租户、发给单个运营', n2.every((n) => n.tenantId === A.id && n.audience === 'OPERATOR'));
  check('①第二轮 summary 发出 2 条(B 不变不发)', r2.noticesSent === 2 && r2.noticesFailed === 0, JSON.stringify({ s: r2.noticesSent, f: r2.noticesFailed }));
  const body = n2[0]?.body ?? '';
  check('①标题:偿付结论变为「资不抵债」', n2.every((n) => n.title === '偿付结论变为「资不抵债」'), n2[0]?.title ?? '');
  const gap = BigInt(String(s2.liabilitiesCents)) - BigInt(String(s2.assetsCents));
  const expLiab = `欠玩家(负债):${fmt(s2.liabilitiesCents)} = 玩家余额 ${fmt(s2.playerBalanceCents)} + 未决提现 ${fmt(s2.pendingWithdrawalCents)}`
    + ` + 待领返佣 ${fmt(s2.pendingReferralCents)} + 待领返水 ${fmt(s2.pendingRebateCents)}`;
  check('①正文 负债四项 = 脚本从快照分项自己格式化的值', body.includes(expLiab), `${expLiab}\n${body}`);
  check('①正文 可用资产与缺口 = 快照算出来的值($40 / $60)', body.includes(`可用链上资产(已扣冻结):${fmt(s2.assetsCents)};缺口 ${fmt(gap)}`) && gap === 6_000n, body);
  check('①正文 冻结资产 = 快照值', body.includes(`冻结资产(被发行方冻结,不计入可用):${fmt(s2.frozenCents)}`), body);
  // T28(2026-09-29):「去哪看」改指「资金安全」页(偿付与账本从旧对账页搬走了)—— 断言地址与页名都要对。
  check('①正文 有「先做什么」与「去哪看」、按美元、不出现「N 分」', /先做什么:/.test(body) && body.includes('去哪看:后台「资金安全」页(/admin/reconciliation/safety)') && !/\d\s*分/.test(body), body);
  check('①正文 没有法币入账时不写法币净入金', !body.includes('法币累计净入金'));

  const r3 = await runRound([A.id, B.id]);
  const n3 = await noticesTo(aHolders);
  check('①第三轮 结论不变 → 仍 2 条(读库)', n3.length === 2 && r3.noticesSent === 0, `${n3.length} / sent ${r3.noticesSent}`);

  setChainCents(A_ADDR, USDT, 20_000n);
  const r4 = await runRound([A.id, B.id]);
  const n4 = await noticesTo(aHolders);
  const rec = n4.filter((n) => n.title === '偿付已恢复:资产覆盖负债');
  check('①第四轮 恢复 → 两个持权人各再 1 条「已恢复」(共 4 条)', n4.length === 4 && rec.length === 2
    && countBy(rec, opA1.id) === 1 && countBy(rec, opA2.id) === 1 && r4.noticesSent === 2, `${n4.length} / 已恢复 ${rec.length}`);
  check('①「已恢复」正文写明上一轮是资不抵债、有覆盖余量', (rec[0]?.body ?? '').includes('上一轮:资不抵债') && (rec[0]?.body ?? '').includes('覆盖余量 $100.00'), rec[0]?.body ?? '');

  // ══ ② 有法币入账的租户 B ═══════════════════════════════════════════════════
  console.log('② B:首轮核不了 · 有法币入账');
  const sB = await snapshotOf(B.id);
  const nB = await noticesTo([opB1.id]);
  check('②B 核不了 · 有法币入账', sB.level === 'unverified' && sB.unverifiedReason === 'fiat_deposits', `${sB.level}/${sB.unverifiedReason}`);
  check('②B 首轮 1 条,之后三轮不变都没新增(读库)', nB.length === 1, `${nB.length}`);
  const bBody = nB[0]?.body ?? '';
  check('②B 标题', nB[0]?.title === '偿付结论变为「核不了 · 有法币入账」', nB[0]?.title ?? '');
  check('②B 正文带法币累计净入金(= 快照值 $50,仅供参考)', bBody.includes(`法币累计净入金:${fmt(sB.fiatNetDepositCents)}(仅供参考,不参与判定)`) && sB.fiatNetDepositCents === '5000', bBody);
  check('②B 正文带冻结资产 $30 与可用资产 $20', bBody.includes('冻结资产(被发行方冻结,不计入可用):$30.00') && bBody.includes('可用链上资产(已扣冻结):$20.00'), bBody);
  check('②B 正文上一轮写「无记录(首次核对)」', bBody.includes('上一轮:无记录(首次核对)'), bBody);

  // ══ ③ 旧快照 ══════════════════════════════════════════════════════════════
  console.log('③ A:旧快照 skipped → 本轮没有已知地址 → 不发');
  await setTreasuryAddresses(A.id, 'EVM', []);
  const oldShape = JSON.stringify({ at: new Date(Date.now() - 86_400_000).toISOString(), level: 'skipped', detail: '未配地址(旧形状)' });
  await prisma.systemState.update({ where: { key: `solvency:${A.id}` }, data: { value: oldShape } });
  const r5 = await runRound([A.id]);
  const s5 = await snapshotOf(A.id);
  check('③前提:本轮 A 真的是「核不了 · 没有已知地址」', s5.level === 'unverified' && s5.unverifiedReason === 'no_known_addresses', `${s5.level}/${s5.unverifiedReason}`);
  check('③旧 skipped 与「没有已知地址」读成同一结论 → 不发(仍 4 条)', (await noticesTo(aHolders)).length === 4 && r5.noticesSent === 0, `sent ${r5.noticesSent}`);

  // ══ ④ 隔离(读库)══════════════════════════════════════════════════════════
  console.log('④ 隔离');
  const toB = await noticesTo([opB1.id]);
  check('④A 的每一次变化都没发给 B 的运营(B 只有自己那 1 条,且落在 B 租户)', toB.length === 1 && toB.every((n) => n.tenantId === B.id), JSON.stringify(toB.map((n) => n.title)));
  const toA = await noticesTo(aHolders);
  check('④A 的运营没收到 B 的信', toA.every((n) => n.tenantId === A.id && !n.title.includes('有法币入账')));

  // ══ ⑥ 发信失败 ════════════════════════════════════════════════════════════
  console.log('⑥ D:注入一次发信失败');
  setChainCents(D_ADDR, USDT, 20_000n);
  await runRound([D.id]);
  check('⑥前提:D 首轮覆盖、0 条', (await noticesTo([opD1.id, opD2.id])).length === 0);
  setChainCents(D_ADDR, USDT, 1_000n);
  let injected = 0;
  const flaky: SolvencyNoticeSender = async (args) => {
    if (args.operatorId === opD1.id && injected === 0) { injected++; throw new Error('注入的发送失败'); }
    return sendToOperator(args);
  };
  const r6 = await runRound([D.id], flaky);
  const n6 = await noticesTo([opD1.id, opD2.id]);
  check('⑥注入确实发生了一次', injected === 1);
  check('⑥summary 失败 1 · 发出 1', r6.noticesFailed === 1 && r6.noticesSent === 1, JSON.stringify({ s: r6.noticesSent, f: r6.noticesFailed, e: r6.noticeFirstError }));
  const pred = DEGRADED_OF['solvency-check'];
  const y6 = pred(r6);
  check('⑥cronDegraded 变黄,说出「有 1 条站内信没发出去」', typeof y6 === 'string' && /偿付结论变了,但有 1 条站内信没发出去/.test(y6), String(y6));
  check('⑥另一个运营照常收到,失败的那个没有(读库)', countBy(n6, opD2.id) === 1 && countBy(n6, opD1.id) === 0, `${n6.length}`);
  const r6b = await runRound([D.id]);
  check('⑥下一轮结论不变 → 不重发(已知取舍),失败计数归 0、不再黄', (await noticesTo([opD1.id])).length === 0 && r6b.noticesSent === 0 && r6b.noticesFailed === 0 && !/站内信/.test(String(pred(r6b))), JSON.stringify({ s: r6b.noticesSent, f: r6b.noticesFailed }));

  // ══ ⑧ 并发 ════════════════════════════════════════════════════════════════
  console.log('⑧ E:两轮并发 → 只发一条');
  setChainCents(E_ADDR, USDT, 20_000n);
  await runRound([E.id]);
  setChainCents(E_ADDR, USDT, 1_000n);
  const [c1, c2] = await Promise.all([runRound([E.id]), runRound([E.id])]);
  const n8 = await noticesTo([opE1.id]);
  check('⑧两轮并发同一个变化 → 恰好 1 条(读库)', n8.length === 1, `${n8.length}(两轮 sent ${c1.noticesSent} + ${c2.noticesSent})`);
  check('⑧两轮的 summary 合计也只发 1 条、没有失败', c1.noticesSent + c2.noticesSent === 1 && c1.noticesFailed + c2.noticesFailed === 0);
  const [c3, c4] = await Promise.all([runRound([E.id]), runRound([E.id])]);
  check('⑧再并发两轮(结论不变)→ 仍 1 条', (await noticesTo([opE1.id])).length === 1 && c3.noticesSent + c4.noticesSent === 0);

  // ══ ⑤ HTTP:平台接口 / 租户资金安全接口 / 运营收件箱 ═══════════════════════════
  if (NO_HTTP) {
    console.log('⑤ 跳过(SKIP_HTTP=1,没有实例)');
  } else {
    console.log('⑤ HTTP');
    const ping = await fetch(BASE).catch(() => null);
    if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);
    const call = async (path: string, token?: string) => {
      const res = await fetch(`${BASE}${path}`, { headers: token ? { cookie: `${COOKIE}=${token}` } : {} });
      const text = await res.text();
      let json: Record<string, unknown> | null = null;
      try { json = text ? JSON.parse(text) as Record<string, unknown> : null; } catch { /* keep null */ }
      return { status: res.status, json };
    };
    const plat = await mkOp(null, 'platform', { perms: ['tenants.manage'] });
    const unauth = await call('/api/platform/solvency');
    check('⑤未登录 → 401', unauth.status === 401, `${unauth.status}`);
    const asTenant = await call('/api/platform/solvency', opATm.token);
    check('⑤租户身份(哪怕角色里写着 tenants.manage)→ 403「仅平台身份可用」', asTenant.status === 403 && asTenant.json?.error === '仅平台身份可用', `${asTenant.status} ${JSON.stringify(asTenant.json)}`);
    const asSuper = await call('/api/platform/solvency', opA2.token);
    check('⑤租户超管 → 403', asSuper.status === 403, `${asSuper.status}`);
    const ok = await call('/api/platform/solvency', plat.token);
    check('⑤平台身份 → 200', ok.status === 200, `${ok.status}`);
    const rows = ((ok.json?.data as { tenants?: Array<{ tenantId: string; solvency: Record<string, unknown> | null }> })?.tenants) ?? [];
    const rowB = rows.find((r) => r.tenantId === B.id)?.solvency ?? null;
    const snapB = await snapshotOf(B.id);
    check('⑤B 行:结论与快照一致', rowB?.level === 'unverified' && rowB?.unverifiedReason === 'fiat_deposits', JSON.stringify(rowB?.level));
    check('⑤B 行:负债四项 / 合计 = 快照分项', rowB?.playerBalanceUsd === dec(snapB.playerBalanceCents) && rowB?.pendingWithdrawalUsd === dec(snapB.pendingWithdrawalCents)
      && rowB?.pendingReferralUsd === dec(snapB.pendingReferralCents) && rowB?.pendingRebateUsd === dec(snapB.pendingRebateCents)
      && rowB?.liabilitiesUsd === dec(snapB.liabilitiesCents) && rowB?.liabilitiesUsd === '150.00', JSON.stringify(rowB));
    check('⑤B 行:或有负债 / 可用 / 冻结 / 法币净入金 = 快照值', rowB?.lockedBonusUsd === dec(snapB.lockedBonusCents) && rowB?.assetsUsd === '20.00'
      && rowB?.frozenUsd === '30.00' && rowB?.hasFiatDeposits === true && rowB?.fiatNetDepositUsd === '50.00', JSON.stringify(rowB));
    const fl = (rowB?.frozenLines as Array<Record<string, unknown>> | undefined) ?? [];
    check('⑤B 行:冻结明细一行(链名业务标签 · 地址缩写 · 代币 · 金额)', fl.length === 1 && fl[0].networkLabel === 'Ethereum (ERC20)' && fl[0].symbol === 'USDT'
      && fl[0].usd === '30.00' && fl[0].addressShort === `${B_ADDR.slice(0, 8)}…${B_ADDR.slice(-6)}` && !JSON.stringify(fl).includes(B_ADDR), JSON.stringify(fl));
    check('⑤B 行:快照时刻 = 快照里的 at', typeof rowB?.at === 'string' && rowB?.at === snapB.at, `${rowB?.at} vs ${snapB.at}`);
    // T28(2026-09-29):租户侧偿付块从旧对账接口搬到「资金安全」接口(读同一条快照)。
    const safety = await call('/api/admin/reconciliation/safety', opB1.token);
    const fs = ((safety.json?.data as { solvency?: Record<string, unknown> | null })?.solvency) ?? null;
    check('⑤租户资金安全接口:可用链上资产 $20、冻结资产 $30 分开下发', safety.status === 200 && fs?.assetsUsd === '20.00' && fs?.frozenUsd === '30.00', `${safety.status} ${JSON.stringify(fs)}`);

    // ④ 的 HTTP 半边:各自的收件箱只看得到自己租户的偿付信
    const inboxOf = async (token: string) => (((await call('/api/admin/notifications', token)).json?.data as { items?: Array<{ title: string; senderLabel: string }> })?.items ?? [])
      .filter((n) => n.senderLabel === SOLVENCY_NOTICE_SENDER);
    const ibB = await inboxOf(opB1.token);
    check('④B 的运营收件箱(HTTP)只有自己那 1 条,看不到 A 的', ibB.length === 1 && ibB[0].title.includes('有法币入账'), JSON.stringify(ibB.map((n) => n.title)));
    const ibA = await inboxOf(opA1.token);
    check('④A 的运营收件箱(HTTP)是自己的 2 条,看不到 B 的', ibA.length === 2 && !ibA.some((n) => n.title.includes('有法币入账')), JSON.stringify(ibA.map((n) => n.title)));
    const ibA3 = await inboxOf(opA3.token);
    check('④A 里没有 recon.manage 的运营收件箱里没有偿付信', ibA3.length === 0, `${ibA3.length}`);
  }

  // ══ ⑦ 不动钱 ══════════════════════════════════════════════════════════════
  check(`⑦全程 ${rounds} 轮核对,每一轮前后分录数与每个账户余额都不变`, rounds >= 12 && moneyMoved === 0, `${moneyMoved} 轮动了钱`);

  console.log(failedCount ? `\n偿付发信 E2E:${failedCount} 条失败\n` : '\n偿付发信 E2E:全部通过\n');
}

runE2E(main, '偿付发信 E2E');
