// EliteHubz BetNSettle(Type 19)E2E(2026-09-15,战役「三方游戏修复」T07 · 契约对照 K-02)。betting_test 专用。
//
// ── 它证的是什么 ──────────────────────────────────────────────────────────────
// 对方把一注的下注与派彩合成一次回调(文档 v1.20.2 §2.18)。这是一条**新的资金入口**,所以逐条验:
//   ① 正常:一次回调落两行(BET / WIN)、余额按净额动、注单号一个、下注事件一条、整局结算事件一条、打码按下注额;
//   ② 输局(派彩 0):只落下注行,仍发整局结算事件;
//   ③ **余额不足按下注额判**(文档注释原文),不是按净额:余额 $5 / 下注 $10 / 派彩 $20 → 301,一分不动 + 余额不足信号;
//   ④ 重投回放首次结果;他人交易号撞锚 → 905,绝不装成功;
//   ⑤ 防重复**之后**的几道闸:冻结 / 资金保护态 / 租户停用 / 未上架 / 单笔上限;
//   ⑥ 作废 / 对方取消过的局 → 403 + 风控标记,一分不动;
//   ⑦ 参数:Type ≠ 19 · 金额串认不出 · 下注额 0 · 派彩为负 · CreditToWallet=false;
//   ⑧ 逐笔勾对:BetNSettle 的局连得上,普通下注(Type 1)的局照旧连得上,给错交易号的照旧报「锚点对不上」;
//   ⑨ `/refund` 引用 BetNSettle 的交易号:收回派彩(17)解析到派彩行;取消指定交易(9)同号两行 → 现状拒(一分不动);
//   ⑩ 隔离:两个租户各自的局互不串;⑪ 并发同一请求两次只动一次钱;⑫ 与普通下注混用同一局时整局结算按全部行聚合。
//   ⑬(T08 · D-286)BetNSettle 的局一回调即完结:悬单表 / 注单列表 / 抽屉 / AI 客服四处说法一致,纯层 ≡ 注单页 SQL,
//      作废出口拒绝且一分不动;对照组(普通悬单 / JILI 输局 / 混用局)不许误伤;真回调带局内明细 → 列表 / 导出 / 抽屉有值。
//
// ── 为什么直调函数、不走 HTTP ────────────────────────────────────────────────
// 与 `scripts/e2e-wallet-fund-gates.ts` 同一条口径:钱包动作直调导出函数,参数错那几条直调回调路由处理函数 ——
// 不需要起实例、不需要 build,能进不跑 HTTP 的那张回归表。
//
// 运行(单独):把主树 .env 读进进程环境、DATABASE_URL 换成 betting_test,再 `npx tsx scripts/e2e-eh-betnsettle.ts`

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { ehCode, ELITEHUBZ_PROVIDER } from '../src/lib/providerGames';
import { voidPendingRound, pendingRoundsView, PendingVoidError, PENDING_LIMITS_PROVIDER } from '../src/lib/pendingRounds';
import { foldPendingRounds } from '../src/lib/pendingRoundsSpec';
import { providerLimitsFor } from '../src/lib/providerLimits';
import { pageProviderRounds } from '../src/lib/providerRoundsSql';
import { listAdminRounds } from '../src/lib/adminRoundList';
import { getAdminRoundDetail } from '../src/lib/adminRoundDetail';
import { roundsCsvColumns, ROUNDS_EXPORT_MAX } from '../src/lib/adminRoundExport';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { runSupportDataQuery } from '../src/lib/supportDataApi';
import { providerRoundStatusLabel, PROVIDER_PENDING_LABEL } from '../src/lib/supportDataShape';
import { invalidateLocalCatalogCache } from '../src/lib/catalogCache';
import { enterUnanchoredHold } from '../src/lib/fundsHold';
import { ehDeduct, ehWin, ehBetNSettle, ehRefund, ehWallet, EhWalletError, EhCode } from '../src/integrations/elitehubz/wallet';
import { POST as ehPOST } from '../src/app/api/integrations/elitehubz/wallet/[action]/route';
import { ehSign, ehSortedQuery } from '../src/integrations/elitehubz/spec';
import {
  EH_BETNSETTLE_TYPE, ehBetNSettleWinTxRef, ehExpectedBetTxRef,
} from '../src/lib/elitehubzReconcileSpec';
import { mapEhRounds } from '../src/lib/elitehubzOrders';
import { reconcileEhDay } from '../src/lib/elitehubzReconcile';
import { lowBalanceKey } from '../src/lib/lowBalanceSignalSpec';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { runE2E, onCleanup, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const STAMP = Date.now().toString(36);
const EH_API_KEY = 'eh-t07-api-key';
const EH_VALUES = { apiUrl: 'http://127.0.0.1:9/e2e-t07-never-called', siteCode: 'E2ET07', apiKey: EH_API_KEY, currency: 'USD' };

/** 自建目录行:一行上架、一行**不上架**(「未上架 → 905」那条用它)。外部码带前缀,与测试库里的真目录不撞。 */
const EH_EXT = 'E2ET07_MAIN';
const EH_EXT_OFF = 'E2ET07_OFF';
const EH_GAME = ehCode(EH_EXT);
const EH_GAME_OFF = ehCode(EH_EXT_OFF);
/** ⑬ 的对照组:JILI 厂牌登记为「输局不发完结」(payoutOnly)—— 普通下注无下文照旧不进悬单。 */
const EH_EXT_JILI = 'JILI_E2ET08';
const EH_GAME_JILI = ehCode(EH_EXT_JILI);
const VENDOR = 'E2ET07';
/** 单笔上限:租户配 $500(建租户时写进 config,不走读改写)。 */
const MAX_BET_CENTS = 50_000;
/** 勾对那一段的日期锚:**钉死在过去的一天**,不从「今天」派生(时钟维度的老形态)。 */
const DR = '2025-10-07';

/** 假 webhook:只存在于本进程的 fetch 包装里,永远不会真的发出去。 */
const WEBHOOK = 'https://ops-alert.e2e-t07-capture.com/hook';

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };
const CENTS = (d: number) => BigInt(Math.round(d * 100));
const dayShift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function fund(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-eh-betnsettle 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT', reference: `seed:${userId}:${crypto.randomUUID()}`,
      postings: [{ account: ext, amount: -CENTS(dollars) }, { account: u, amount: CENTS(dollars) }],
    });
  });
}

const balanceOf = async (tenantId: string, userId: string) =>
  (await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;
const journals = (tenantId: string) => prisma.journalEntry.count({ where: { tenantId } });
const rowsOf = (tenantId: string, userId: string, roundRef: string) =>
  prisma.providerTransaction.findMany({
    where: { provider: ELITEHUBZ_PROVIDER, tenantId, userId, roundRef }, orderBy: { createdAt: 'asc' },
  });
const eventsOf = (tenantId: string, userId: string, type: string) =>
  prisma.analyticsEvent.count({ where: { tenantId, userId, type } });
const lastSettled = (tenantId: string, userId: string) =>
  prisma.analyticsEvent.findFirst({
    where: { tenantId, userId, type: 'round.settled' }, orderBy: { occurredAt: 'desc' },
  });
const voidedFlags = (tenantId: string, userId: string) =>
  prisma.riskFlag.count({ where: { tenantId, userId, type: 'voided_round_credit' } });

async function rejects<E extends Error>(fn: () => Promise<unknown>, cls: new (...a: never[]) => E, label: string): Promise<E> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof cls) return e;
    throw new Error(`${label}:抛出的不是 ${cls.name},而是 ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
  }
  throw new Error(`${label}:本该被拒,却成功了`);
}

/** 告警出口只允许 https + 公网主机,本机起不了接收端 —— 在本进程里把它截下来(与 T01 同款)。 */
function installAlertCapture() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === WEBHOOK) return new Response('ok', { status: 200 });
    return realFetch(input, init);
  }) as typeof fetch;
  const prev = process.env.OPS_ALERT_WEBHOOK;
  process.env.OPS_ALERT_WEBHOOK = WEBHOOK;
  onCleanup('还原 fetch 与告警通道环境变量(仅本进程)', async () => {
    globalThis.fetch = realFetch;
    if (prev === undefined) delete process.env.OPS_ALERT_WEBHOOK;
    else process.env.OPS_ALERT_WEBHOOK = prev;
  });
}

/** 回调路由直调(参数错那几条要验「对方拿到的码」,不是「函数抛了什么」)。 */
async function ehRoute(action: string, body: Record<string, unknown>) {
  const ts = String(Date.now());
  const headers = {
    'content-type': 'application/json',
    'x-sign': ehSign(ehSortedQuery(body), ts, EH_API_KEY),
    'x-ts': ts,
  };
  const req = new Request(`http://e2e.local/api/integrations/elitehubz/wallet/${action}`, {
    method: 'POST', headers, body: JSON.stringify(body),
  });
  const res = await ehPOST(req, { params: { action } });
  return { status: res.status, ...((await res.json()) as { Code: number; Message: string; Value: unknown }) };
}

// ═════════════════════════════════════════════════════════════════════════════

async function main() {
  const envSaved = Object.fromEntries(['ELITEHUBZ_ALLOWED_IPS', 'ELITEHUBZ_DUP_RETURNS_502']
    .map((k) => [k, process.env[k]] as const));
  for (const k of Object.keys(envSaved)) delete process.env[k];
  onCleanup('还原本进程的白名单 / 重复回调开关环境变量', async () => {
    for (const [k, v] of Object.entries(envSaved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });
  installAlertCapture();

  // 供应商接入行(全库唯一一行):先拍快照,跑完原样放回
  const ehSnap = await snapshotIntegrationRow(ELITEHUBZ_PROVIDER);
  onCleanup('EliteHubz 接入行放回原样', () => restoreIntegrationRow(ELITEHUBZ_PROVIDER, ehSnap));
  await configureIntegration(ELITEHUBZ_PROVIDER, { values: EH_VALUES, enabled: true }, 'e2e-eh-betnsettle');

  // 目录行与当日对账行都是**平台级**的:先登记删除、后建租户(收尾倒序跑,租户先删)
  onCleanup('本脚本自建的两行目录', async () => {
    await prisma.providerGame.deleteMany({ where: { code: { in: [EH_GAME, EH_GAME_OFF, EH_GAME_JILI] } } });
  });
  onCleanup('勾对那一天的日汇总行', async () => {
    await prisma.providerDailyStatement.deleteMany({ where: { provider: ELITEHUBZ_PROVIDER, settleDate: DR } });
  });
  for (const [externalCode, code] of [[EH_EXT, EH_GAME], [EH_EXT_OFF, EH_GAME_OFF], [EH_EXT_JILI, EH_GAME_JILI]] as const) {
    await prisma.providerGame.upsert({
      where: { provider_externalCode: { provider: ELITEHUBZ_PROVIDER, externalCode } },
      update: { enabled: true, upstreamEnabled: true, missingSince: null, delistedAt: null, disabledReason: null, disabledAt: null },
      create: {
        provider: ELITEHUBZ_PROVIDER, code, externalCode, name: `E2E T07 ${externalCode}`,
        category: 'egame', vendorCode: VENDOR, vendorName: 'E2E T07',
      },
    });
  }
  invalidateLocalCatalogCache();

  const mkTenant = async (tag: string) => {
    const t = await prisma.tenant.create({
      data: {
        slug: `e2e-t07-${tag}-${STAMP}`, name: `E2E T07 ${tag}`, defaultCurrency: 'USD',
        // 单笔上限:建租户时一次写死(不是读改写,`Tenant.config` 的单写入口规矩不受影响)
        config: { gameLimits: { maxBetCents: MAX_BET_CENTS } },
      },
    });
    trackTenant(t.id);
    // **只上架 EH_GAME**:EH_GAME_OFF 故意不上架(「未上架 → 905」那条用它)
    await prisma.tenantGame.create({ data: { tenantId: t.id, gameCode: EH_GAME, allowed: true, published: true } });
    await prisma.tenantGame.create({ data: { tenantId: t.id, gameCode: EH_GAME_JILI, allowed: true, published: true } });
    return t;
  };
  const tA = await mkTenant('a');
  const tB = await mkTenant('b');
  const tS = await mkTenant('s'); // 「租户停用」那一条专用,停用它不影响别的用例
  const mkUser = async (tenantId: string, name: string, dollars: number) => {
    const u = await prisma.user.create({ data: { tenantId, username: `t07-${name}-${STAMP}`, passwordHash: 'x' } });
    await fund(tenantId, u.id, dollars);
    onCleanup(`余额不足信号(${name})`, async () => {
      await prisma.systemState.deleteMany({ where: { key: lowBalanceKey(tenantId, u.id) } });
    });
    return u;
  };
  const eh = (extra: Record<string, unknown>) => ({ GameCode: EH_EXT, Currency: 'USD', ...extra });
  /** 一次 BetNSettle 回调的请求体(字段名照对方文档 §2.18)。 */
  const bns = (o: { user: string; round: string; tx: string; bet: string; win: string; game?: string }) => eh({
    PlayerCode: o.user, Type: EH_BETNSETTLE_TYPE, GameRoundId: o.round, TransactionId: o.tx,
    BetAmount: o.bet, WinAmount: o.win, CreditToWallet: true, CompleteRound: true,
    TransactionDate: new Date().toISOString(),
    ...(o.game ? { GameCode: o.game } : {}),
  });
  const betRefOf = (round: string, tx: string) => `${VENDOR}:${round}:${tx}:${EH_BETNSETTLE_TYPE}`;
  const ageBet = (tenantId: string, txRef: string) => prisma.providerTransaction.updateMany({
    where: { tenantId, txRef }, data: { createdAt: new Date(Date.now() - 48 * 3_600_000) },
  });

  console.log('\n── ① 正常:一次回调落两行 ──');
  const u1 = await mkUser(tA.id, 'u1', 100);
  // 打码只有在有在途奖金时才落 WagerEntry —— 先给一笔,下注那一刻才验得到「按下注额推进」
  const grant = await prisma.bonusGrant.create({
    data: {
      tenantId: tA.id, userId: u1.id, currency: 'USD', amountCents: CENTS(50),
      wageringRequiredCents: CENTS(1000), status: 'ACTIVE', expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  const j1 = await journals(tA.id);
  const body1 = bns({ user: u1.id, round: 'T07-R1', tx: 'R1X', bet: '10.00', win: '25.00' });
  const r1 = await ehBetNSettle(body1);
  assert.equal(r1.code, EhCode.OK, `① 正常的一笔被拒了:${JSON.stringify(r1)}`);
  assert.equal((r1.value as { StartBalance: string }).StartBalance, '100.00', '① 起始余额快照不对');
  assert.equal((r1.value as { EndBalance: string }).EndBalance, '115.00', '① 结束余额快照不是净额口径');
  assert.equal(await balanceOf(tA.id, u1.id), CENTS(115), '① 余额不是 100 − 10 + 25');
  const rows1 = await rowsOf(tA.id, u1.id, 'T07-R1');
  assert.equal(rows1.length, 2, `① 不是两行:${rows1.map((r) => `${r.type}:${r.txRef}`).join(' | ')}`);
  assert.equal(rows1[0].type, 'BET');
  assert.equal(rows1[0].txRef, betRefOf('T07-R1', 'R1X'), '① 下注行没拿规范锚');
  assert.equal(rows1[0].amount, CENTS(10));
  assert.equal(rows1[1].type, 'WIN');
  assert.equal(rows1[1].txRef, ehBetNSettleWinTxRef(betRefOf('T07-R1', 'R1X')), '① 派彩行的锚不是「规范锚 + 后缀」');
  assert.equal(rows1[1].amount, CENTS(25));
  assert.equal(rows1[1].referenceTxRef, null, '① 派彩行回指了下注行 —— 冲抵投影会把它当成腿,取消整局会算错');
  assert.equal(await journals(tA.id), j1 + 2, '① 不是两张凭证(下注 + 派彩)');
  assert.equal(await prisma.roundNo.count({ where: { tenantId: tA.id, userId: u1.id } }), 1, '① 注单号不是一个');
  assert.equal(await eventsOf(tA.id, u1.id, 'bet.placed'), 1, '① 下注事件不是一条');
  assert.equal(await eventsOf(tA.id, u1.id, 'round.settled'), 1, '① 整局结算事件不是一条');
  const s1 = await lastSettled(tA.id, u1.id);
  assert.equal((s1!.payload as Record<string, string>).betTotalCents, '1000', '① 整局结算的下注合计不对');
  assert.equal((s1!.payload as Record<string, string>).winTotalCents, '2500', '① 整局结算的派彩合计不对');
  const w1 = await prisma.wagerEntry.findMany({ where: { tenantId: tA.id, userId: u1.id } });
  assert.equal(w1.length, 1, '① 打码没推进(按下注额推进那一步没跑)');
  assert.equal(w1[0].refKey, `eh:${betRefOf('T07-R1', 'R1X')}`, '① 打码锚不是下注行的锚 —— 冲正时找不到它');
  assert.equal(w1[0].stakeConsumedCents, CENTS(10), '① 打码不是按下注额($10)推进');
  assert.equal((await prisma.bonusGrant.findUnique({ where: { id: grant.id } }))!.wageringProgressCents, CENTS(10));
  ok('① 下注 $10 + 派彩 $25:余额 $115 · 两行(BET / WIN,锚不同)· 两张凭证 · 注单号 1 个 · 下注事件 1 条 · 整局结算 1 条(1000 / 2500)· 打码按下注额 +$10');

  console.log('\n── ② 输局:派彩 0 ──');
  const u2 = await mkUser(tA.id, 'u2', 100);
  const j2 = await journals(tA.id);
  const r2 = await ehBetNSettle(bns({ user: u2.id, round: 'T07-R2', tx: 'R2X', bet: '10.00', win: '0.00' }));
  assert.equal(r2.code, EhCode.OK, `② 输局被拒了:${JSON.stringify(r2)}`);
  assert.equal(await balanceOf(tA.id, u2.id), CENTS(90), '② 余额不是 100 − 10');
  const rows2 = await rowsOf(tA.id, u2.id, 'T07-R2');
  assert.equal(rows2.length, 1, '② 0 元派彩不该落派彩行(与 ehWin 的 0 元口径一致)');
  assert.equal(await journals(tA.id), j2 + 1, '② 0 元派彩不该记凭证');
  assert.equal(await eventsOf(tA.id, u2.id, 'round.settled'), 1, '② 输局没发整局结算事件 —— 返佣与每局活动会当它没下文');
  ok('② 下注 $10 + 派彩 0:余额 $90 · 只有下注一行一张凭证 · 整局结算事件照发');

  console.log('\n── ③ 余额不足按下注额判 ──');
  const u3 = await mkUser(tA.id, 'u3', 5);
  const j3 = await journals(tA.id);
  const e3 = await rejects(
    () => ehBetNSettle(bns({ user: u3.id, round: 'T07-R3', tx: 'R3X', bet: '10.00', win: '20.00' })),
    EhWalletError, '③ 余额 $5 / 下注 $10 / 派彩 $20',
  );
  assert.equal(e3.code, EhCode.INSUFFICIENT, `③ 应回 301(按下注额判,不是按净额 +$10 放行),实际 ${e3.code} ${e3.message}`);
  assert.deepEqual(Object.keys(e3.value ?? {}), ['CurrentBalance'], '③ 301 的 Value 只许带 CurrentBalance');
  assert.equal((e3.value as { CurrentBalance: string }).CurrentBalance, '5.00');
  assert.equal(await balanceOf(tA.id, u3.id), CENTS(5), '③ 被拒的一笔动了余额');
  assert.equal(await journals(tA.id), j3, '③ 被拒的一笔落了凭证');
  assert.equal((await rowsOf(tA.id, u3.id, 'T07-R3')).length, 0, '③ 被拒的一笔落了流水行');
  assert.ok(await prisma.systemState.findUnique({ where: { key: lowBalanceKey(tA.id, u3.id) } }),
    '③ 没落余额不足信号 —— 游戏页不会退全屏弹充值');
  ok('③ 余额 $5 / 下注 $10 / 派彩 $20:301 · Value 只带当前余额 · 余额不变 · 零凭证零流水 · 落了余额不足信号');

  console.log('\n── ④ 重投与他人交易号 ──');
  const r1b = await ehBetNSettle(body1);
  assert.equal(r1b.code, EhCode.OK, `④ 重投被拒了:${JSON.stringify(r1b)}`);
  assert.equal((r1b.value as { EndBalance: string }).EndBalance, '115.00', '④ 重投没回首次快照');
  assert.equal(await balanceOf(tA.id, u1.id), CENTS(115), '④ 重投又动了一次钱');
  assert.equal((await rowsOf(tA.id, u1.id, 'T07-R1')).length, 2, '④ 重投多落了行');
  assert.equal(await eventsOf(tA.id, u1.id, 'bet.placed'), 1, '④ 重投多发了一条下注事件');
  assert.equal((await prisma.bonusGrant.findUnique({ where: { id: grant.id } }))!.wageringProgressCents, CENTS(10), '④ 重投又推进了一次打码');
  const uB1 = await mkUser(tB.id, 'b1', 100);
  const jB = await journals(tB.id);
  const e4 = await rejects(
    () => ehBetNSettle(bns({ user: uB1.id, round: 'T07-R1', tx: 'R1X', bet: '10.00', win: '25.00' })),
    EhWalletError, '④ 他人交易号撞锚',
  );
  assert.equal(e4.code, EhCode.BAD_PARAMETER, `④ 别的玩家用过的交易号应回 905,实际 ${e4.code} ${e4.message}`);
  assert.match(e4.message, /txRef_conflict/, '④ 拒绝原因没说是交易号冲突');
  assert.equal(await balanceOf(tB.id, uB1.id), CENTS(100), '④ 撞锚被拒却动了余额(等于让玩家免费下注)');
  assert.equal(await journals(tB.id), jB, '④ 撞锚被拒却落了凭证');
  ok('④ 同一请求重投回放首次结果(不重复扣、不多行、不重复计打码与事件)· 他人交易号撞锚 → 905,一分不动');

  console.log('\n── ⑤ 防重复之后的几道闸 ──');
  // 冻结:首笔受理 → 封号 → 同一笔重投仍回首次结果;新的一笔 202
  const u5 = await mkUser(tA.id, 'u5', 100);
  const body5 = bns({ user: u5.id, round: 'T07-R5', tx: 'R5X', bet: '10.00', win: '4.00' });
  assert.equal((await ehBetNSettle(body5)).code, EhCode.OK, '⑤ 布景:首笔受理');
  await prisma.user.update({ where: { id: u5.id }, data: { status: 'SUSPENDED' } });
  assert.equal((await ehBetNSettle(body5)).code, EhCode.OK, '⑤ 已受理的那一笔重投被冻结检查拒了 —— 与对方永久分叉');
  assert.equal(await balanceOf(tA.id, u5.id), CENTS(94), '⑤ 重投扣了第二次');
  const e5a = await rejects(
    () => ehBetNSettle(bns({ user: u5.id, round: 'T07-R5b', tx: 'R5bX', bet: '10.00', win: '4.00' })),
    EhWalletError, '⑤ 冻结后的新局',
  );
  assert.equal(e5a.code, EhCode.PLAYER_INACTIVE, `⑤ 冻结后的新局应回 202,实际 ${e5a.code}`);
  // 资金保护态:回 202(不是 301 —— 充值解不开这种冻结)
  const u5h = await mkUser(tA.id, 'u5h', 100);
  await prisma.$transaction(async (tx) => {
    await enterUnanchoredHold(tx, { userId: u5h.id, balanceCents: CENTS(100), negativeBalanceThresholdCents: 0n, currentReason: null });
  });
  const e5b = await rejects(
    () => ehBetNSettle(bns({ user: u5h.id, round: 'T07-R5h', tx: 'R5hX', bet: '10.00', win: '4.00' })),
    EhWalletError, '⑤ 资金保护态',
  );
  assert.equal(e5b.code, EhCode.PLAYER_INACTIVE, `⑤ 保护态应回 202,实际 ${e5b.code} ${e5b.message}`);
  assert.match(e5b.message, /funds_hold/);
  assert.equal(await balanceOf(tA.id, u5h.id), CENTS(100), '⑤ 保护态被拒却动了余额');
  assert.equal(await prisma.systemState.count({ where: { key: lowBalanceKey(tA.id, u5h.id) } }), 0,
    '⑤ 保护态顺手落了余额不足信号 —— 玩家会被指去充值,而充值解不开这种冻结');
  // 租户停用
  const uS = await mkUser(tS.id, 's1', 100);
  await prisma.tenant.update({ where: { id: tS.id }, data: { status: 'SUSPENDED' } });
  const e5c = await rejects(
    () => ehBetNSettle(bns({ user: uS.id, round: 'T07-RS', tx: 'RSX', bet: '10.00', win: '4.00' })),
    EhWalletError, '⑤ 租户停用',
  );
  assert.equal(e5c.code, EhCode.PLAYER_INACTIVE, `⑤ 租户停用应回 202,实际 ${e5c.code} ${e5c.message}`);
  assert.equal(await balanceOf(tS.id, uS.id), CENTS(100), '⑤ 租户停用被拒却动了余额');
  // 未上架的游戏
  const e5d = await rejects(
    () => ehBetNSettle(bns({ user: u1.id, round: 'T07-ROFF', tx: 'ROFFX', bet: '10.00', win: '4.00', game: EH_EXT_OFF })),
    EhWalletError, '⑤ 未上架',
  );
  assert.equal(e5d.code, EhCode.BAD_PARAMETER, `⑤ 未上架应回 905,实际 ${e5d.code} ${e5d.message}`);
  assert.match(e5d.message, /not_shelved/);
  // 单笔上限按下注额判
  const e5e = await rejects(
    () => ehBetNSettle(bns({ user: u1.id, round: 'T07-RLIM', tx: 'RLIMX', bet: '600.00', win: '1.00' })),
    EhWalletError, '⑤ 超单笔上限',
  );
  assert.equal(e5e.code, EhCode.STAKE_OUT_OF_RANGE, `⑤ 超单笔上限应回 302,实际 ${e5e.code} ${e5e.message}`);
  assert.equal(await balanceOf(tA.id, u1.id), CENTS(115), '⑤ 这几条被拒的动了余额');
  ok('⑤ 冻结(已受理的重投仍回首次 · 新局 202)· 资金保护态 202 且不落余额不足信号 · 租户停用 202 · 未上架 905 · 下注额超上限 302');

  console.log('\n── ⑥ 作废 / 对方取消过的局 ──');
  const u6 = await mkUser(tA.id, 'u6', 100);
  await ehDeduct(eh({ PlayerCode: u6.id, Type: 1, GameRoundId: 'T07-V1', TransactionId: 'V1B', Amount: '40.00' }));
  await ageBet(tA.id, `${VENDOR}:T07-V1:V1B:1`);
  const v6 = await voidPendingRound({
    provider: ELITEHUBZ_PROVIDER, tenantId: tA.id, userId: u6.id, gameCode: EH_GAME,
    roundRef: 'T07-V1', txRef: `${VENDOR}:T07-V1:V1B:1`, reason: 'e2e:T07', operatorLabel: 'e2e-eh-betnsettle',
  });
  assert.equal(v6.refundedCents, String(CENTS(40)), '⑥ 布景:人工作废退回 $40');
  const j6 = await journals(tA.id);
  const f6 = await voidedFlags(tA.id, u6.id);
  const e6 = await rejects(
    () => ehBetNSettle(bns({ user: u6.id, round: 'T07-V1', tx: 'V1S', bet: '10.00', win: '50.00' })),
    EhWalletError, '⑥ 人工作废后的 BetNSettle',
  );
  assert.equal(e6.code, EhCode.ROUND_REFUNDED, `⑥ 应回 403(BetNSettle 的码表没有 401),实际 ${e6.code} ${e6.message}`);
  assert.match(e6.message, /round_voided/, '⑥ 拒绝原因没说是「已作废」');
  assert.equal((e6.value as { CurrentBalance?: string }).CurrentBalance, '100.00', `⑥ 403 没带当前余额:${JSON.stringify(e6.value)}`);
  assert.equal(await balanceOf(tA.id, u6.id), CENTS(100), '⑥ 作废后的一笔进了余额(本金已退、彩金又进)');
  assert.equal(await journals(tA.id), j6, '⑥ 被拒的一笔落了凭证');
  assert.equal(await voidedFlags(tA.id, u6.id), f6 + 1, '⑥ 拒了却没留风控标记');
  const flag6 = await prisma.riskFlag.findFirst({ where: { tenantId: tA.id, userId: u6.id, type: 'voided_round_credit' }, orderBy: { createdAt: 'desc' } });
  assert.equal((flag6!.detail as Record<string, unknown>).verb, 'betnsettle', '⑥ 风控标记没说是哪一步被拒');
  assert.equal((flag6!.detail as Record<string, unknown>).cause, 'manual_void');
  // 对方自己取消整局之后
  const u6b = await mkUser(tA.id, 'u6b', 100);
  await ehDeduct(eh({ PlayerCode: u6b.id, Type: 1, GameRoundId: 'T07-V2', TransactionId: 'V2B', Amount: '40.00' }));
  assert.equal((await ehRefund(eh({ PlayerCode: u6b.id, Type: 4, GameRoundId: 'T07-V2', TransactionId: 'V2C', Amount: '0.00' }))).code, EhCode.OK, '⑥ 布景:对方取消整局');
  const e6b = await rejects(
    () => ehBetNSettle(bns({ user: u6b.id, round: 'T07-V2', tx: 'V2S', bet: '10.00', win: '50.00' })),
    EhWalletError, '⑥ 对方取消后的 BetNSettle',
  );
  assert.equal(e6b.code, EhCode.ROUND_REFUNDED, `⑥ 对方取消过的局应回 403,实际 ${e6b.code} ${e6b.message}`);
  assert.match(e6b.message, /round_refunded/);
  assert.equal(await balanceOf(tA.id, u6b.id), CENTS(100), '⑥ 对方取消后的一笔进了余额');
  const flag6b = await prisma.riskFlag.findFirst({ where: { tenantId: tA.id, userId: u6b.id, type: 'voided_round_credit' }, orderBy: { createdAt: 'desc' } });
  assert.equal((flag6b!.detail as Record<string, unknown>).cause, 'provider_cancelled', '⑥ 风控标记分不开是「对方取消过」');
  ok('⑥ 人工作废 / 对方取消整局之后的 BetNSettle:403 + 当前余额 · 余额与凭证不动 · 风控标记分得开两种原因');

  console.log('\n── ⑦ 参数 ──');
  const j7 = await journals(tA.id);
  const e7a = await rejects(
    () => ehBetNSettle(eh({ PlayerCode: u1.id, Type: 1, GameRoundId: 'T07-P1', TransactionId: 'P1X', BetAmount: '1.00', WinAmount: '0.00' })),
    EhWalletError, '⑦ Type ≠ 19',
  );
  assert.equal(e7a.code, EhCode.BAD_PARAMETER, `⑦ Type 1 打到 betnsettle 应回 905,实际 ${e7a.code} ${e7a.message}`);
  for (const [label, extra] of [
    ['下注额 0', { bet: '0.00', win: '5.00' }],
    ['派彩为负', { bet: '5.00', win: '-1.00' }],
  ] as const) {
    const e = await rejects(
      () => ehBetNSettle(bns({ user: u1.id, round: `T07-P-${label}`, tx: `PX-${label}`, ...extra })),
      EhWalletError, `⑦ ${label}`,
    );
    assert.equal(e.code, EhCode.BAD_PARAMETER, `⑦ ${label} 应回 905,实际 ${e.code} ${e.message}`);
  }
  const e7d = await rejects(
    () => ehBetNSettle({ ...bns({ user: u1.id, round: 'T07-P4', tx: 'P4X', bet: '5.00', win: '1.00' }), CreditToWallet: false }),
    EhWalletError, '⑦ CreditToWallet=false',
  );
  assert.equal(e7d.code, EhCode.BAD_PARAMETER, `⑦ CreditToWallet=false 应回 905(文档写「Always is true」),实际 ${e7d.code}`);
  const r7e = await ehRoute('betnsettle', bns({ user: u1.id, round: 'T07-P5', tx: 'P5X', bet: '1.23456', win: '0.00' }));
  assert.equal(r7e.Code, EhCode.BAD_PARAMETER, `⑦ 金额串认不出应回 905(不是 -1,-1 会让对方一直重投),实际 ${r7e.Code} ${r7e.Message}`);
  assert.equal(r7e.Message, 'amount_format_invalid');
  const r7f = await ehRoute('betnsettle', bns({ user: u1.id, round: 'T07-P6', tx: 'P6X', bet: '3.00', win: '1.00' }));
  assert.equal(r7f.Code, EhCode.OK, `⑦ 经回调路由的正常一笔被拒了:${r7f.Code} ${r7f.Message}(动词没接进路由?)`);
  assert.equal(await journals(tA.id), j7 + 2, '⑦ 参数错那几条落了凭证(或路由那一笔没落)');
  ok('⑦ Type≠19 / 下注额 0 / 派彩为负 / CreditToWallet=false → 905;金额串认不出经路由 → 905 amount_format_invalid;路由分支本身通');

  console.log('\n── ⑧ 逐笔勾对 ──');
  const uR = await mkUser(tA.id, 'rc', 1000);
  const winFrom = new Date(`${dayShift(DR, -2)}T00:00:00Z`);
  const winTo = new Date(`${dayShift(DR, 2)}T00:00:00Z`);
  const mine = [tA.id, tB.id, tS.id];
  assert.equal(
    await prisma.providerTransaction.count({
      where: { provider: ELITEHUBZ_PROVIDER, createdAt: { gte: winFrom, lt: winTo }, tenantId: { notIn: mine } },
    }), 0,
    `⑧ 前置断言:${DR} 的取数窗口里有别人的 EliteHubz 流水 —— 本段的计数不作数,换一个日期锚`,
  );
  assert.equal(
    await prisma.providerBetOrder.count({
      where: { provider: ELITEHUBZ_PROVIDER, settleDate: { gte: winFrom, lte: winTo }, tenantId: { notIn: mine } },
    }), 0,
    `⑧ 前置断言:${DR} 的窗口里有别人的对方注单 —— 本段的计数不作数`,
  );
  /** 我方那一份账由**真钱包**写,写完把归窗时刻钉到 DR(与「现在几点」无关)。 */
  const pinDay = (round: string) => prisma.providerTransaction.updateMany({
    where: { provider: ELITEHUBZ_PROVIDER, tenantId: tA.id, roundRef: round },
    data: { createdAt: new Date(`${DR}T12:00:00Z`) },
  });
  // 普通下注局(Type 1 + 派彩)
  await ehDeduct(eh({ PlayerCode: uR.id, Type: 1, GameRoundId: 'T07-RC1', TransactionId: 'RC1T', Amount: '10.00' }));
  await ehWin(eh({ PlayerCode: uR.id, Type: 2, GameRoundId: 'T07-RC1', TransactionId: 'RC1W', Amount: '4.00', CompleteRound: true }));
  await pinDay('T07-RC1');
  // BetNSettle 局
  await ehBetNSettle(bns({ user: uR.id, round: 'T07-RC2', tx: 'RC2T', bet: '10.00', win: '25.00' }));
  await pinDay('T07-RC2');
  // 对照组:对方注单给了一个**别的**交易号 —— 锚点必须连不上(证明上面两条不是恒真)
  await ehBetNSettle(bns({ user: uR.id, round: 'T07-RC3', tx: 'RC3T', bet: '7.00', win: '0.00' }));
  await pinDay('T07-RC3');
  /** 对方注单:两种形状各用一次(文档没给 BetNSettle 的注单样例,见回报取证)。 */
  const theirRound = (o: { round: string; bet: string; win: string; txns: Record<string, unknown>[] }) => ({
    GameRoundId: o.round, PlayerCode: uR.id, GameCode: EH_EXT, Status: 'Complete',
    Date: `${DR}T12:00:00Z`, SettleDate: `${DR}T12:05:00Z`,
    Bet: o.bet, Win: o.win, JackpotWin: '0', Gift: '0', Complete: true, Transactions: o.txns,
  });
  const mapped = mapEhRounds([
    theirRound({ round: 'T07-RC1', bet: '10', win: '4', txns: [{ TransactionId: 'RC1T', Type: 'Bet' }, { TransactionId: 'RC1W', Type: 'Win' }] }),
    theirRound({ round: 'T07-RC2', bet: '10', win: '25', txns: [{ TransactionId: 'RC2T', Type: 'BetNSettle' }] }),
    theirRound({ round: 'T07-RC3', bet: '7', win: '0', txns: [{ TransactionId: 'RC3-WRONG', Type: 'BetNSettle' }] }),
  ]);
  assert.equal(mapped.rounds.length, 3, '⑧ 前置:对方注单映射少了局');
  assert.equal(mapped.rounds[1].betTxnId, 'RC2T', '⑧ 前置:一条 BetNSettle 记录的形状取不到交易号');
  for (const m of mapped.rounds) {
    await prisma.providerBetOrder.create({
      data: {
        provider: ELITEHUBZ_PROVIDER, tenantId: tA.id, userId: uR.id,
        orderId: m.orderId, roundRef: m.roundRef, gameCode: m.gameCode, betTxnId: m.betTxnId,
        betAmount: m.betAmount, payout: m.payout, result: m.result,
        betTime: m.betTime ?? new Date(`${DR}T12:00:00Z`), settleTime: m.settleTime, settleDate: new Date(`${DR}T00:00:00Z`),
      },
    });
  }
  const rec = await reconcileEhDay(DR, { pulledDay: DR });
  assert.equal(rec.counts.matched, 3, `⑧ 三局没都对上:${JSON.stringify(rec.counts)}`);
  assert.equal(rec.counts.amountDiff, 0, '⑧ 金额对不上');
  assert.equal(rec.counts.oursOnly, 0, '⑧ 我方多局');
  assert.equal(rec.counts.theirsOnly, 0, '⑧ 对方多局');
  assert.equal(rec.counts.txAnchorMismatch, 1,
    `⑧ 锚点连不上的局数不是 1(只有对照组那一局该连不上):${JSON.stringify(rec.counts)}`);
  assert.equal(ehExpectedBetTxRef(EH_EXT, 'T07-RC1', 'RC1T'), `${VENDOR}:T07-RC1:RC1T:1`, '⑧ 普通下注的推算变了');
  ok('⑧ 逐笔勾对:BetNSettle 的局连得上 · 普通下注(Type 1)照旧连得上 · 给错交易号的那一局照旧报「锚点对不上」(1 局)');

  console.log('\n── ⑨ /refund 引用 BetNSettle 的交易号 ──');
  const u9 = await mkUser(tA.id, 'u9', 100);
  await ehBetNSettle(bns({ user: u9.id, round: 'T07-F1', tx: 'F1X', bet: '40.00', win: '25.00' }));
  assert.equal(await balanceOf(tA.id, u9.id), CENTS(85), '⑨ 布景:100 − 40 + 25');
  const f17 = await ehRefund(eh({ PlayerCode: u9.id, Type: 17, GameRoundId: 'T07-F1', TransactionId: 'F1U', OriginalTransactionId: 'F1X', Amount: '-25.00' }));
  assert.equal(f17.code, EhCode.OK, `⑨ 收回派彩被拒了:${JSON.stringify(f17)}`);
  assert.equal(await balanceOf(tA.id, u9.id), CENTS(60), '⑨ 收回派彩的金额不对(85 − 25)');
  const back9 = await prisma.providerTransaction.findFirst({ where: { tenantId: tA.id, userId: u9.id, type: 'WINBACK' } });
  assert.equal(back9?.referenceTxRef, ehBetNSettleWinTxRef(betRefOf('T07-F1', 'F1X')),
    `⑨ 收回派彩回指的不是 BetNSettle 的派彩行:${back9?.referenceTxRef}`);
  // 取消指定交易(Type 9):同一个交易号下有下注、派彩两行 → 精确匹配说不清是哪一笔 → 拒(一分不动)
  const u9b = await mkUser(tA.id, 'u9b', 100);
  await ehBetNSettle(bns({ user: u9b.id, round: 'T07-F2', tx: 'F2X', bet: '10.00', win: '5.00' }));
  assert.equal(await balanceOf(tA.id, u9b.id), CENTS(95), '⑨ 布景:100 − 10 + 5');
  const e9 = await rejects(
    () => ehRefund(eh({ PlayerCode: u9b.id, Type: 9, GameRoundId: 'T07-F2', TransactionId: 'F2C', OriginalTransactionId: 'F2X', Amount: '0.00' })),
    EhWalletError, '⑨ 取消指定交易',
  );
  assert.equal(e9.code, EhCode.TXN_NOT_EXIST,
    `⑨ 现状应是「查无原交易」(501):同号两行,按子类型精确匹配说不清是哪一笔 —— 实际 ${e9.code} ${e9.message}`);
  assert.equal(await balanceOf(tA.id, u9b.id), CENTS(95), '⑨ 被拒的取消指定交易动了余额');
  // 取消整局照常:退本金 + 收回派彩
  assert.equal((await ehRefund(eh({ PlayerCode: u9b.id, Type: 4, GameRoundId: 'T07-F2', TransactionId: 'F2R', Amount: '0.00' }))).code, EhCode.OK);
  assert.equal(await balanceOf(tA.id, u9b.id), CENTS(100), '⑨ 取消整局没把 BetNSettle 的两行一起冲掉(95 + 10 − 5)');
  ok('⑨ 收回派彩(17)解析到 BetNSettle 的派彩行 · 取消指定交易(9)同号两行 → 501 一分不动(现状,已上报)· 取消整局把两行一起冲掉');

  console.log('\n── ⑩⑪⑫ 隔离 / 并发 / 与普通下注混用 ──');
  const uB2 = await mkUser(tB.id, 'b2', 100);
  assert.equal((await ehBetNSettle(bns({ user: uB2.id, round: 'T07-R1', tx: 'R1X-B', bet: '20.00', win: '3.00' }))).code, EhCode.OK,
    '⑩ 租户 B 同局号的 BetNSettle 被租户 A 的行挡住了');
  assert.equal(await balanceOf(tB.id, uB2.id), CENTS(83), '⑩ 租户 B 的余额不对');
  // u1 到这里的账:100 − 10 + 25(①)− 3 + 1(⑦ 经路由的那一笔正常回调)= 113
  assert.equal(await balanceOf(tA.id, u1.id), CENTS(113), '⑩ 租户 A 的余额被租户 B 的局动了');
  const uC = await mkUser(tA.id, 'uc', 100);
  const bodyC = bns({ user: uC.id, round: 'T07-RC', tx: 'RCX', bet: '10.00', win: '25.00' });
  const both = await Promise.all([ehBetNSettle(bodyC), ehBetNSettle(bodyC)]);
  assert.deepEqual(both.map((r) => r.code), [EhCode.OK, EhCode.OK], `⑪ 并发两次不是都成功:${JSON.stringify(both)}`);
  assert.equal(await balanceOf(tA.id, uC.id), CENTS(115), '⑪ 并发两次动了两次钱');
  assert.equal((await rowsOf(tA.id, uC.id, 'T07-RC')).length, 2, '⑪ 并发两次落了四行');
  const uM = await mkUser(tA.id, 'um', 100);
  await ehDeduct(eh({ PlayerCode: uM.id, Type: 1, GameRoundId: 'T07-MX', TransactionId: 'MXB', Amount: '5.00' }));
  await ehBetNSettle(bns({ user: uM.id, round: 'T07-MX', tx: 'MXS', bet: '10.00', win: '0.00' }));
  const sM = await lastSettled(tA.id, uM.id);
  assert.equal((sM!.payload as Record<string, string>).betTotalCents, '1500',
    '⑫ 同一局里普通下注 + BetNSettle 混用时,整局结算只算了其中一半');
  ok('⑩ 两个租户同局号互不串 · ⑪ 并发同一请求两次只动一次钱、只落两行 · ⑫ 与普通下注混用同一局时整局结算按全部行聚合($15)');

  console.log('\n── ⑬ BetNSettle 的局一回调即完结:悬单 / 注单 / 抽屉 / AI 客服 同一个判据(T08 · D-286)──');
  // 全部经**真钱包函数**落行(不直写流水表),落完只把行的落库时刻拨到阈值之前(判据读的就是它)。
  // E2E 厂牌 `E2ET07` 不在厂牌登记表里 → 回落 EliteHubz 整家的 explicit 档(与 PRGM 同档)——
  // 也就是改前「BetNSettle 输局恒为待结算、满阈值进悬单」那一档,正好显出差异。
  const { pendingRoundHours: H } = await providerLimitsFor(null, PENDING_LIMITS_PROVIDER);
  assert.ok(Number.isFinite(H) && H >= 1, `⑬ 前置:pendingRoundHours=${H}`);
  const uP = await mkUser(tA.id, 'up', 300);
  const RAW_INFO = [{
    Match: 'Spain vs Germany', BetType: '1X2', Selection: 'Germany', OddsType: 'Decimal', Odds: 2.1,
    BetPerLine: '0.5', Lines: '20',
  }];
  // a · BetNSettle 输局(下注 5、派彩 0)—— 带局内明细
  assert.equal((await ehBetNSettle({ ...bns({ user: uP.id, round: 'T08-BL', tx: 'BLX', bet: '5.00', win: '0.00' }), GameRoundInfo: RAW_INFO })).code, EhCode.OK, '⑬ 布景 a');
  // b · BetNSettle 赢局(下注 5、派彩 12)—— 不带明细(对照:抽屉照旧说「供应商未提供」)
  assert.equal((await ehBetNSettle(bns({ user: uP.id, round: 'T08-BW', tx: 'BWX', bet: '5.00', win: '12.00' }))).code, EhCode.OK, '⑬ 布景 b');
  // c · 普通下注、一直没有下文 —— 对照:必须仍是悬单、仍可作废
  await ehDeduct(eh({ PlayerCode: uP.id, Type: 1, GameRoundId: 'T08-N', TransactionId: 'NB', Amount: '5.00' }));
  // d · 普通下注 + 带完结的派彩 —— 带局内明细(`/deduct` 那条写侧)
  await ehDeduct(eh({ PlayerCode: uP.id, Type: 1, GameRoundId: 'T08-D', TransactionId: 'DB', Amount: '5.00', GameRoundInfo: RAW_INFO }));
  await ehWin(eh({ PlayerCode: uP.id, Type: 2, GameRoundId: 'T08-D', TransactionId: 'DW', Amount: '7.00', CompleteRound: true }));
  // e · 同一局既有普通下注(没派彩)又有一笔 BetNSettle 输局 —— 整局完结
  await ehDeduct(eh({ PlayerCode: uP.id, Type: 1, GameRoundId: 'T08-MX', TransactionId: 'MXB', Amount: '5.00' }));
  assert.equal((await ehBetNSettle(bns({ user: uP.id, round: 'T08-MX', tx: 'MXS', bet: '5.00', win: '0.00' }))).code, EhCode.OK, '⑬ 布景 e');
  // f · 带局号的纯钱包动作(对方 `/wallet` 扣款,Type 15)—— 一行下注都没有,不是注单
  assert.equal((await ehWallet(eh({ PlayerCode: uP.id, Type: 15, GameRoundId: 'T08-W', TransactionId: 'WX', Amount: '1.00' }))).code, EhCode.OK, '⑬ 布景 f');
  // g · JILI(登记为输局不发完结)普通下注无下文 —— 对照:照旧不进悬单、状态「已结算 · 输」
  await ehDeduct(eh({ PlayerCode: uP.id, Type: 1, GameRoundId: 'T08-J', TransactionId: 'JB', Amount: '5.00', GameCode: EH_EXT_JILI }));
  const ROUNDS = ['T08-BL', 'T08-BW', 'T08-N', 'T08-D', 'T08-MX', 'T08-W', 'T08-J'];
  const agedAt = new Date(Date.now() - (H + 1) * 3_600_000);
  const aged = await prisma.providerTransaction.updateMany({
    where: { tenantId: tA.id, userId: uP.id, roundRef: { in: ROUNDS } }, data: { createdAt: agedAt },
  });
  assert.ok(aged.count >= 9, `⑬ 前置:只拨动了 ${aged.count} 行 —— 布景没落全`);
  const now13 = new Date();

  // 不一致先收集、最后一起报 —— 一次证伪要看得见它让哪几处同时红(每处一个标签,纪律 ②⁷)。
  const fails: string[] = [];
  const check = (tag: string, cond: boolean, msg: string) => { if (!cond) fails.push(`[${tag}] ${msg}`); };

  // ── P · 平台悬单表(走真取数层 `pendingRoundsView`)──
  const view = await pendingRoundsView([tA.id], now13);
  assert.equal(view.error, null, `⑬ 悬单表取数失败:${view.error}`);
  const pendRefs = view.rows.filter((r) => r.userId === uP.id).map((r) => r.roundRef ?? '').sort();
  check('P 悬单', !pendRefs.includes('T08-BL'), 'BetNSettle 输局进了平台悬单表 —— 运营点「作废退回」就是把玩家输掉的本金退回去');
  check('P 悬单', !pendRefs.includes('T08-BW'), 'BetNSettle 赢局进了平台悬单表');
  check('P 悬单', !pendRefs.includes('T08-MX'), '普通下注 + BetNSettle 混用的局进了悬单表(CompleteRound 完结的是整局)');
  check('P 悬单·对照', pendRefs.includes('T08-N'), '普通下注无下文、超阈的局不在悬单表里 —— 误伤了真悬单');
  check('P 悬单·对照', !pendRefs.includes('T08-J'), 'JILI(输局不发完结)的普通输局进了悬单表');
  check('P 悬单·对照', !pendRefs.includes('T08-D') && !pendRefs.includes('T08-W'), `有完结派彩的局 / 纯钱包动作进了悬单表:[${pendRefs}]`);

  // ── Q · 同一批局:纯层判定 === 注单页 SQL(逐局)──
  const raw13 = await prisma.providerTransaction.findMany({ where: { tenantId: tA.id, userId: uP.id } });
  const pureAwaiting = new Set(
    foldPendingRounds(raw13, { cutoff: new Date(8.64e15), now: now13, limit: Infinity }).map((g) => g.key),
  );
  const sql13 = await pageProviderRounds({ tenantId: tA.id, userIds: [uP.id], now: now13, pendingRoundHours: H, take: 100 });
  assert.equal(sql13.rows.length, ROUNDS.length, `⑬ 前置:SQL 折出 ${sql13.rows.length} 局,应为 ${ROUNDS.length}`);
  const EXPECT_AWAITING: Record<string, boolean> = {
    'T08-BL': false, 'T08-BW': false, 'T08-N': true, 'T08-D': false, 'T08-MX': false, 'T08-W': false, 'T08-J': false,
  };
  for (const r of sql13.rows) {
    const k = providerRoundKey({ provider: r.provider, userId: r.userId, gameCode: r.gameCode, roundRef: r.roundId, txRef: r.roundId });
    check('Q SQL≡纯层', r.awaiting === pureAwaiting.has(k), `${r.roundId}:注单页 SQL 说还在等=${r.awaiting},纯层说 ${pureAwaiting.has(k)}`);
    check('Q 期望', pureAwaiting.has(k) === EXPECT_AWAITING[r.roundId], `${r.roundId}:纯层说还在等=${pureAwaiting.has(k)},应为 ${EXPECT_AWAITING[r.roundId]}`);
  }

  // ── L · 注单列表状态(整页走 `listAdminRounds`)──
  const listed = await listAdminRounds({ tenantFilter: { tenantId: tA.id }, user: uP.username, now: now13, pageSize: '50' });
  const statusOf = (ref: string) => listed.rounds.find((r) => r.id === ref)?.statusKey;
  check('L 注单', statusOf('T08-BL') === 'ROUND_LOSE', `BetNSettle 输局在注单页是 ${statusOf('T08-BL')},应为「已结算 · 输」`);
  check('L 注单', statusOf('T08-BW') === 'ROUND_WIN', `BetNSettle 赢局在注单页是 ${statusOf('T08-BW')},应为「已结算 · 赢」`);
  check('L 注单', statusOf('T08-MX') === 'ROUND_LOSE', `混用局在注单页是 ${statusOf('T08-MX')},应为「已结算 · 输」`);
  check('L 注单·对照', statusOf('T08-N') === 'ROUND_PENDING', `普通悬单在注单页是 ${statusOf('T08-N')},应为「待结算」`);
  check('L 注单·对照', statusOf('T08-J') === 'ROUND_LOSE', `JILI 普通输局在注单页是 ${statusOf('T08-J')}`);

  // ── D · 抽屉(`getAdminRoundDetail`,自己另算的那一处)──
  const keyOf = (ref: string) => listed.rounds.find((r) => r.id === ref)?.key ?? `missing:${ref}`;
  const detail = async (ref: string) => getAdminRoundDetail({ tenantFilter: { tenantId: tA.id }, key: keyOf(ref) });
  const dBL = await detail('T08-BL');
  const dBW = await detail('T08-BW');
  const dN = await detail('T08-N');
  check('D 抽屉', dBL?.statusKey === 'ROUND_LOSE', `BetNSettle 输局的抽屉状态是 ${dBL?.statusKey}`);
  check('D 抽屉', dBW?.statusKey === 'ROUND_WIN', `BetNSettle 赢局的抽屉状态是 ${dBW?.statusKey}`);
  check('D 抽屉', dBL?.effectiveStake === '5.00', `BetNSettle 输局的输赢额是 ${dBL?.effectiveStake}(待结算才画「—」)`);
  check('D 抽屉·对照', dN?.statusKey === 'ROUND_PENDING', `普通悬单的抽屉状态是 ${dN?.statusKey}`);

  // ── S · AI 客服取数(走完整编排 `runSupportDataQuery`)──
  const tenantA = await prisma.tenant.findUniqueOrThrow({ where: { id: tA.id } });
  const sup = await runSupportDataQuery(tenantA, { v: 1, type: 'orders', userId: uP.id, limit: 50 } as never, 'https://play.e2e.local');
  assert.ok(sup.ok, `⑬ AI 客服取数被拒:${sup.ok ? '' : sup.denial}`);
  const supRows = (sup.body as { rows: Array<{ id: string; status: string }> }).rows;
  const anchorOf = (ref: string) => raw13.filter((t) => t.roundRef === ref && t.type === 'BET')
    .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || (x.id < y.id ? -1 : 1))[0]?.id;
  const supStatus = (ref: string) => supRows.find((r) => r.id === anchorOf(ref))?.status;
  check('S AI客服', supStatus('T08-BL') === providerRoundStatusLabel('ROUND_LOSE'),
    `AI 客服对 BetNSettle 输局说「${supStatus('T08-BL')}」—— 应是「${providerRoundStatusLabel('ROUND_LOSE')}」,不说还在等`);
  check('S AI客服', supStatus('T08-BW') === providerRoundStatusLabel('ROUND_WIN'), `AI 客服对 BetNSettle 赢局说「${supStatus('T08-BW')}」`);
  check('S AI客服·对照', supStatus('T08-N') === PROVIDER_PENDING_LABEL, `AI 客服对普通悬单说「${supStatus('T08-N')}」`);

  // ── I · 局内明细:真回调带 `GameRoundInfo` → 列表 / 导出 / 抽屉都读得出(读侧读已归一化的形状)──
  const rowBL = listed.rounds.find((r) => r.id === 'T08-BL');
  const rowD = listed.rounds.find((r) => r.id === 'T08-D');
  check('I 列表', rowBL?.betTypeLabel === '1X2 · Germany', `BetNSettle 那局列表「玩法」是 ${rowBL?.betTypeLabel}`);
  check('I 列表', rowD?.betTypeLabel === '1X2 · Germany', `/deduct 那局列表「玩法」是 ${rowD?.betTypeLabel}`);
  const exp = await listAdminRounds({ tenantFilter: { tenantId: tA.id }, user: uP.username, now: now13, exportMax: ROUNDS_EXPORT_MAX });
  const cols = roundsCsvColumns(480);
  const expRow = exp.rounds.find((r) => r.id === 'T08-BL');
  for (const h of ['玩法', '选项', '赔率', '每线注额×线数', '对局']) {
    const c = cols.find((x) => x.header === h);
    const v = c && expRow ? c.pick(expRow) : null;
    check('I 导出', v !== null && v !== '', `导出「${h}」这一列是空的 —— 对方给了、我方也存了`);
  }
  check('I 抽屉', !!dBL?.roundInfo && dBL.roundInfo[0].betType === '1X2' && dBL.roundInfo[0].odds === '2.1',
    `抽屉明细是 ${JSON.stringify(dBL?.roundInfo)} —— 页面会说「供应商未提供本局明细」,而那句是反话`);
  check('I 抽屉·对照', dBW?.roundInfo === null, 'BetNSettle 赢局对方真没给明细,抽屉却读出了东西');

  assert.equal(fails.length, 0, `⑬ 有 ${fails.length} 处不一致:\n  ${fails.join('\n  ')}`);

  // ── V · 作废出口:BetNSettle 两局拒绝(一分不动);普通悬单照常可作废 ──
  const jV = await journals(tA.id);
  const balV = await balanceOf(tA.id, uP.id);
  for (const [ref, tx] of [['T08-BL', betRefOf('T08-BL', 'BLX')], ['T08-BW', betRefOf('T08-BW', 'BWX')]] as const) {
    const e = await rejects(() => voidPendingRound({
      provider: ELITEHUBZ_PROVIDER, tenantId: tA.id, userId: uP.id, gameCode: EH_GAME,
      roundRef: ref, txRef: tx, reason: 'e2e:T08 不该作废', operatorLabel: 'e2e-eh-betnsettle',
    }), PendingVoidError, `⑬ 作废 ${ref}`);
    assert.match(e.message, /已经不是悬单/, `⑬ 作废 ${ref} 的拒绝原因不对:${e.message}`);
  }
  assert.equal(await journals(tA.id), jV, '⑬ 作废被拒却落了凭证');
  assert.equal(await balanceOf(tA.id, uP.id), balV, '⑬ 作废被拒却动了余额 —— 玩家输掉的本金被退回去了');
  const vN = await voidPendingRound({
    provider: ELITEHUBZ_PROVIDER, tenantId: tA.id, userId: uP.id, gameCode: EH_GAME,
    roundRef: 'T08-N', txRef: `${VENDOR}:T08-N:NB:1`, reason: 'e2e:T08 对照', operatorLabel: 'e2e-eh-betnsettle',
  });
  assert.equal(vN.refundedCents, String(CENTS(5)), '⑬ 对照:普通悬单作废没有退回 $5');
  assert.equal(await balanceOf(tA.id, uP.id), balV + CENTS(5), '⑬ 对照:普通悬单作废后余额不对');
  ok(`⑬ BetNSettle 输 / 赢局(拨到 ${H + 1} 小时前):悬单表不列 · 注单「已结算 · 输 / 赢」· 抽屉同 · AI 客服不说还在等 · 纯层 ≡ 注单页 SQL(${ROUNDS.length} 局逐局)· 作废拒绝且一分不动;对照:普通悬单仍在表里、仍可作废 · JILI 输局照旧不进悬单 · 混用局整局完结`);
  ok('⑬ 局内明细:BetNSettle 与 /deduct 两条写侧带 GameRoundInfo → 列表「玩法」· 导出五列 · 抽屉明细都有值;对方没给的那局抽屉照旧为空');

  console.log(`\n✅ EliteHubz BetNSettle E2E 通过(${passed} 组断言)`);
}

runE2E(main, 'EliteHubz BetNSettle E2E');
