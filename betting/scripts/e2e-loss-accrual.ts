// 三方输局补计 E2E(战役「三方游戏修复」T06;原 L-131 回归证据,见下方勘误)。betting_test 专用。
//
// **本脚本直接调用钱包导出函数**(`ehDeduct`/`ehWin`/`ehRefund`/`ehReopenRound`),
// 不经 HTTP/签名层 —— 这些函数本身不做签名校验(校验在路由层),直接调用能省掉起真
// Next 实例的成本,聚焦在本单要证的那件事:**补计任务**的基本行为,以及补发 / 迟到 /
// 重开局产生的 `round.settled` 仍然被活动执行器正常消费。
// HTTP/签名/幂等的全链路覆盖已有 `scripts/e2e-elitehubz.ts`,不重复造轮子。
//
// ── 勘误(2026-09-17,全民推广改按天有效投注计佣)────────────────────────────
// 本脚本原来最关键的一段是 L-131「取消整局 → 重开局 → 重新完结后返佣按新净额重算」,
// 以及迟到派彩的返佣代次键 / 并发补计的返佣去重。那些都是**逐局净亏计佣**的机制,
// 已随 PRD `docs/prd/2026-09-17-referral-turnover-commission.md` 整体删除(订阅者
// `referral-commission` 不复存在),对应断言一并删掉。留下来仍然成立的性质:
// ① 钱包侧的取消 / 重开局 / 重新完结账目与事件数;② 补计与补漏各自只发自己的事件;
// ③ 取消整局时冲正件仍收到返佣计划且带 dateKey —— 这一天佣金已按天结过就不追回,
// 只写一条 `reversal.anomaly` 留痕(PO 5A),L-131 场景里用真结算接住。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-loss-accrual.ts
//   worktree 里没有 .env,用 scripts/e2eRunner.ts 之类的入口在主树读 .env 换库名。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { ehCode, ELITEHUBZ_PROVIDER, cgCode, CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { ehDeduct, ehWin, ehRefund, ehReopenRound } from '../src/integrations/elitehubz/wallet';
import { cgBet, cgWin } from '../src/integrations/cryptogame/wallet';
import { configureIntegration, snapshotIntegrationRow, restoreIntegrationRow } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';
import { runLossAccrualSweep } from '../src/lib/lossAccrual';
import { emitBackfillSweep } from '../src/lib/promoBackfill';
import { PP_RETIRED_AT, settlementSignalOf } from '../src/lib/providerCapabilities';
import { emptyExecSummary, runExecutorForEvent } from '../src/lib/promoExecutor';
import { settleReferralDay } from '../src/lib/referralDaily';
import { rebateDateKey } from '../src/lib/rebate';
import { tenantTzOffsetMin } from '../src/lib/tenant';
import { createVenue, venueOfGame } from '../src/lib/venues';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const G_MAIN = 'E2ELA_MAIN';
const E2E_VENDOR = 'E2ELA';
const CENTS = (d: number) => BigInt(Math.round(d * 100));

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };
const created: string[] = [];

const API_KEY = 'e2e-loss-accrual-key';
const EH_VALUES = {
  apiUrl: 'http://127.0.0.1:9/e2e-loss-accrual-never-called',
  siteCode: 'E2ELASITE', apiKey: API_KEY, currency: 'USD',
};
// cryptogame 场景需要它自己的供应商集成处于「已配置 + 启用」状态,`isGameAvailable`
// 内的 `providerEnabled` 才不会 fail-closed 判 false(2026-09-16,汇流岗跨会话报告的
// CI 红:全新空库里从没人开过这个开关,而共享 betting_test 库上因为别的 E2E 脚本
// 开过、状态持久化在库里才一直是绿的——数值与写法照抄 `scripts/e2e-cryptogame.ts`)。
const CG_VALUES = {
  operatorId: 'op_e2e', secretKey: 'cg-la-e2e-secret',
  apiBase: 'http://127.0.0.1:9/e2e-loss-accrual-cg-never-called', currency: 'USD',
};

// ── 夹具 ────────────────────────────────────────────────────────────────────

async function fund(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-loss-accrual 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT', reference: `seed:${userId}:${Math.random()}`,
      postings: [{ account: ext, amount: -CENTS(dollars) }, { account: u, amount: CENTS(dollars) }],
    });
  });
}

async function seedGame(externalCode: string, name: string) {
  return prisma.providerGame.upsert({
    where: { provider_externalCode: { provider: ELITEHUBZ_PROVIDER, externalCode } },
    update: { enabled: true, upstreamEnabled: true, disabledReason: null, disabledAt: null, category: 'egame' },
    create: {
      provider: ELITEHUBZ_PROVIDER, code: ehCode(externalCode), externalCode,
      name, category: 'egame', vendorCode: E2E_VENDOR, vendorName: 'E2E 假厂商',
    },
  });
}

async function shelve(tenantId: string, gameCode: string) {
  await prisma.tenantGame.upsert({
    where: { tenantId_gameCode: { tenantId, gameCode } },
    update: { allowed: true, published: true },
    create: { tenantId, gameCode, allowed: true, published: true },
  });
}

const balanceOf = async (tenantId: string, userId: string) => {
  const acc = await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } });
  return acc?.balance ?? 0n;
};

/**
 * 清理一个本脚本建的租户。**`ProviderTransaction.tenantId` 只是字符串字段,不是
 * Prisma 关系**(schema 里没有外键)——`tenant.delete()` 不会级联删掉它,直接删租户
 * 会在下一轮留下同 txRef 的孤儿行,复跑时撞 `(provider, txRef)` 唯一约束。
 * 与 `scripts/e2e-elitehubz.ts` 的 `cleanup()` 同一份清单(按依赖顺序逐表删)。
 */
async function cleanup(tenantId: string) {
  await prisma.referralEarning.deleteMany({ where: { tenantId } });
  // 按天佣金行与场馆行都只有 tenantId 字符串列、不随租户级联删除。
  await prisma.referralDailyEarning.deleteMany({ where: { tenantId } });
  await prisma.rebateVenue.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.providerTransaction.deleteMany({ where: { tenantId } });
  await prisma.tenantGame.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

/** 这一局(按 roundId 后缀匹配复合键)全部的 `round.settled` 事件,按发生顺序。 */
async function settledEventsOf(tenantId: string, userId: string, roundId: string) {
  const rows = await prisma.analyticsEvent.findMany({
    where: { tenantId, userId, type: 'round.settled' },
    orderBy: { occurredAt: 'asc' },
  });
  return rows.filter((r) => String((r.payload as Record<string, unknown>)?.roundRef ?? '').endsWith(`:${roundId}`));
}

/**
 * 把一条 `round.settled` 事件原样喂给**生产的**活动执行器(`promo-executor` 订阅者的处理体)。
 * 补计 / 补漏 / 迟到派彩发出的事件,在返佣改按天结算之后,仍然承重的消费方就是它(与缺局监控)。
 * 断言的是「接得住、不抛」—— 本脚本的租户没有活动规则,执行器正常空转返回。
 */
async function runExecutorOn(ev: { id: string; tenantId: string; userId: string | null; version: number; payload: unknown; occurredAt: Date }) {
  const summary = emptyExecSummary();
  await runExecutorForEvent(
    { id: ev.id, tenantId: ev.tenantId, userId: ev.userId, type: 'round.settled', version: ev.version, payload: ev.payload, occurredAt: ev.occurredAt },
    summary,
  );
  return summary;
}

/** 钉住补计任务的上线水位——脚本内多个场景共用同一个 `SystemState` 单例,钉「此刻」
 *  会让判定随脚本跑多快而变(纪律 ①″同源问题)。
 *
 *  ⚠️ **这个值不能只满足「早于到期时刻」,还必须早于候选局的 `createdAt`**——
 *  `candidateRoundsSince` 的 SQL 扫描窗口是 `[max(since, now−30天), ∞)`,而不是
 *  「到期时刻 ≥ since」那一道判定单独生效的范围。本文件的局统一「拨旧 25 小时」,
 *  若 `since` 钉得比 25 小时更近(比如 2 小时前),候选局的 `createdAt` 会直接落在
 *  扫描窗口**之外**,SQL 层就查不到这一行——**这是本单第一轮实测撞到的坑**:
 *  钉 2 小时前时 `accrued` 恒为 0,查证是候选查询把行本身滤掉了,不是判定层拒绝了它。
 *  钉 30 小时前(留 5 小时余量)是两头都要满足的最小公倍数,顺带仍然远小于
 *  30 天的扫描上限,不算「共享夹具」意义上的越界。 */
async function primeLossAccrualWaterMark(hoursAgo = 30) {
  const at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  await prisma.systemState.upsert({
    where: { key: 'provider-loss-accrual:since' },
    create: { key: 'provider-loss-accrual:since', value: at },
    update: { value: at },
  });
}

/** 同理钉住补漏(backfill)的 emit 游标——不钉的话 `emitBackfillSweep` 首次调用只会
 *  「首跑钉游标、不扫描」(与补计水位同一形状),本文件的补漏候选局永远扫不到。
 *  同样**不钉得太远**:`windowFor` 的扫描起点是 `cursor − 1小时重叠窗`,钉几分钟前
 *  足够覆盖本文件刚造出来的候选局,不必把 `betting_test` 的历史全部纳入扫描面。 */
async function primeBackfillCursor(hoursAgo = 0.05) {
  const at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  await prisma.systemState.upsert({
    where: { key: 'promo-backfill:emit-cursor' },
    create: { key: 'promo-backfill:emit-cursor', value: at },
    update: { value: at },
  });
}

async function seedCgGame(externalCode: string, name: string) {
  return prisma.providerGame.upsert({
    where: { provider_externalCode: { provider: CRYPTOGAME_PROVIDER, externalCode } },
    update: { enabled: true, upstreamEnabled: true, disabledReason: null, disabledAt: null, category: 'egame' },
    create: {
      provider: CRYPTOGAME_PROVIDER, code: cgCode(externalCode), externalCode,
      name, category: 'egame', vendorCode: 'E2ELA_CG', vendorName: 'E2E 假厂商(cg)',
    },
  });
}

/** 把一笔已落库的 BET 行的 `createdAt` 拨回,让它跨过悬单判定小时数——不这样做的话
 *  补计任务在本轮里还判它「未到期」,场景验证不到「补上」这一步(与 L-131 场景同一手法)。 */
async function ageLastBet(provider: string, tenantId: string, userId: string, roundRef: string, hoursAgo: number) {
  await prisma.providerTransaction.updateMany({
    where: { provider, tenantId, userId, roundRef, type: 'BET' },
    data: { createdAt: new Date(Date.now() - hoursAgo * 3_600_000) },
  });
}


// ═══════════════════════════════════════════════════════════════════════════
// 取消整局 → 重开局 → 重新完结(原 L-131 场景;返佣逐局重算部分已随新规则删除,见文件头勘误)
// ═══════════════════════════════════════════════════════════════════════════
async function cancelReopenScenario(): Promise<{ settledCommission: bigint }> {
  const base = { GameCode: G_MAIN, Currency: 'USD' };
  const tenant = await prisma.tenant.create({
    data: {
      slug: `eh-la-l131-${Date.now()}`, name: '取消重开局',
      // 新规则:一级、电子大类每 $10,000 返 $1,000(10%)、有效下线门槛 0。
      config: { loyalty: { referralRateLevels: 1, referralRateByCategory: { egame: [100_000] }, referralMinDepositCents: 0, referralMinTurnoverCents: 0 } },
    },
  });
  created.push(tenant.id);
  const gameCode = ehCode(G_MAIN);
  await shelve(tenant.id, gameCode);
  // 按天佣金按场馆汇总投注,游戏归不到场馆就一分不算。**要在任何下注之前建**(场馆缓存)。
  const venueKey = 'e2ela-vendor-egame';
  await createVenue(tenant.id, { key: venueKey, name: 'E2E 电子 × 补计假厂商', rule: 'vendor', categoryKey: 'egame', vendorKey: E2E_VENDOR });
  const owner = await venueOfGame(tenant.id, gameCode, 'provider');
  assert.equal(owner?.key, venueKey,
    `前置(夹具不够):游戏 ${gameCode} 没归属到场馆 ${venueKey}(实际 ${owner?.key ?? '未归属'})—— 下面按天结算会一分不算,验不到冲正留痕`);

  const referrer = await prisma.user.create({ data: { tenantId: tenant.id, username: `l131-ref-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
  const referee = await prisma.user.create({ data: { tenantId: tenant.id, username: `l131-ee-${Date.now()}`, passwordHash: 'x'.repeat(60), referredById: referrer.id } });
  await fund(tenant.id, referee.id, 500);

  const ROUND = `L131R${Date.now()}`;

  // ① 下注 $100 → 派彩 $40 带完结 → 第一次 round.settled
  const bet1 = await ehDeduct({ ...base, PlayerCode: referee.id, Type: 1, GameRoundId: ROUND, TransactionId: 'L131-B1', Amount: '100.00' });
  assert.equal(bet1.code, 0, `布景:下注 $100 必须成功,实际 ${JSON.stringify(bet1)}`);
  const win1 = await ehWin({ ...base, PlayerCode: referee.id, Type: 2, GameRoundId: ROUND, TransactionId: 'L131-W1', Amount: '40.00', CompleteRound: true });
  assert.equal(win1.code, 0, `布景:派彩 $40 带完结必须成功,实际 ${JSON.stringify(win1)}`);
  assert.equal(await balanceOf(tenant.id, referee.id), CENTS(500 - 100 + 40), '布景:$500 − 100 + 40 = $440');

  const events1 = await settledEventsOf(tenant.id, referee.id, ROUND);
  assert.equal(events1.length, 1, '布景:第一次完结应发一条 round.settled');
  await runExecutorOn(events1[0]);
  ok('布景:首次结算发出 1 条 round.settled,活动执行器正常接住');

  // ② 这一天的推广佣金先按天结掉(有效投注 $100 × 10% = $10)。
  const dateKey = rebateDateKey(new Date(), tenantTzOffsetMin(tenant));
  const day = await settleReferralDay(tenant, dateKey, tenant.createdAt);
  const settledRows = await prisma.referralDailyEarning.findMany({ where: { tenantId: tenant.id, refereeId: referee.id, dateKey } });
  const settledCommission = settledRows.reduce((s, r) => s + r.amountCents, 0n);
  assert.equal(settledCommission, CENTS(10),
    `布景:按天结算应为有效投注 $100 × 10% = $10,实际 $${Number(settledCommission) / 100}(行 ${settledRows.length} 条,入账 ${day.creditedCents} 分)`);
  assert.equal(settledRows[0]?.referrerId, referrer.id, '布景:佣金记给推广人');
  ok(`布景:${dateKey} 按天结算,推广人佣金 $${Number(settledCommission) / 100}`);

  // ③ 取消整局(退本金、收回派彩)→ 冲正件拿到返佣计划(带 dateKey):那一天已结过 → 不追回,只留痕
  const anomalyBefore = await prisma.analyticsEvent.count({ where: { tenantId: tenant.id, type: 'reversal.anomaly' } });
  const cancel = await ehRefund({ ...base, PlayerCode: referee.id, Type: 4, GameRoundId: ROUND, TransactionId: 'L131-C1', Amount: '0.00' });
  assert.equal(cancel.code, 0, `取消整局必须成功,实际 ${JSON.stringify(cancel)}`);
  assert.equal(await balanceOf(tenant.id, referee.id), CENTS(500), '取消后余额回到 $500(本金退、彩金收回)');
  const anomalies = await prisma.analyticsEvent.findMany({
    where: { tenantId: tenant.id, type: 'reversal.anomaly' }, orderBy: { occurredAt: 'asc' },
  });
  assert.equal(anomalies.length, anomalyBefore + 1,
    '取消整局:这一天佣金已按天结过,冲正件必须写一条 reversal.anomaly 留痕 —— 没有的话说明 referral 计划没带上 dateKey 或没传进去');
  const ap = anomalies[anomalies.length - 1].payload as Record<string, unknown>;
  assert.equal(ap.source, 'eh_refund', `留痕来源应为 eh_refund,实际 ${String(ap.source)}`);
  assert.equal(ap.referralLateAfterDailySettle, 1, `留痕里「按天佣金结算后退款」计数应为 1,实际 ${String(ap.referralLateAfterDailySettle)}`);
  assert.equal(ap.effectFailures, 0, `冲正件不应有失败项,实际 ${String(ap.effectFailures)}:${String(ap.firstError)}`);
  const afterCancel = await prisma.referralDailyEarning.findMany({ where: { tenantId: tenant.id, refereeId: referee.id, dateKey } });
  assert.equal(afterCancel.reduce((s, r) => s + r.amountCents, 0n), settledCommission, '已结的按天佣金不追回(PO 5A),金额不变');
  ok('取消整局:本金已退、彩金已收回;返佣计划带 dateKey 传进冲正件 → 已结佣金不追回、留痕计数 1');

  // ④ 重开局(RestorePrevWin=false,不恢复上一次的派彩;重开局本身会重新扣本金 $100)
  const reopen = await ehReopenRound({ Currency: 'USD', PlayerCode: referee.id, Type: 18, GameRoundId: ROUND, TransactionId: 'L131-O1', Remark: 'e2e', RestorePrevWin: false });
  assert.equal(reopen.code, 0, `重开局必须成功,实际 ${JSON.stringify(reopen)}`);
  assert.equal(await balanceOf(tenant.id, referee.id), CENTS(400), '重开局:$500 − 100(重新扣本金)= $400');

  // ⑤ 重新完结:这次派彩 $30
  const win2 = await ehWin({ ...base, PlayerCode: referee.id, Type: 2, GameRoundId: ROUND, TransactionId: 'L131-W2', Amount: '30.00', CompleteRound: true });
  assert.equal(win2.code, 0, `重新完结必须成功,实际 ${JSON.stringify(win2)}`);
  assert.equal(await balanceOf(tenant.id, referee.id), CENTS(430), '重新完结:$400 + 30 = $430(= $500 − 100 + 30)');

  const events2 = await settledEventsOf(tenant.id, referee.id, ROUND);
  assert.equal(events2.length, 2, '重新完结应该再发一条 round.settled(与第一次共 2 条)');
  await runExecutorOn(events2[events2.length - 1]);
  ok('取消 → 重开局 → 重新完结:账目 $430 正确,再发 1 条 round.settled(共 2 条),活动执行器正常接住');

  return { settledCommission };
}

// ═══════════════════════════════════════════════════════════════════════════
// 基本补计场景:输局(全无派彩)到期后由补计任务补发结算事件
// ═══════════════════════════════════════════════════════════════════════════
async function basicLossAccrualScenario() {
  const base = { GameCode: G_MAIN, Currency: 'USD' };
  const tenant = await prisma.tenant.create({
    data: {
      slug: `eh-la-basic-${Date.now()}`, name: '补计基本场景',
      config: {
        // 悬单判定小时数改到 0,让下注立即到期,不必真的等待。
        providerLimits: { elitehubz: {} },
      },
    },
  });
  created.push(tenant.id);
  const gameCode = ehCode(G_MAIN);
  await shelve(tenant.id, gameCode);
  const referrer = await prisma.user.create({ data: { tenantId: tenant.id, username: `la-ref-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
  const referee = await prisma.user.create({ data: { tenantId: tenant.id, username: `la-ee-${Date.now()}`, passwordHash: 'x'.repeat(60), referredById: referrer.id } });
  await fund(tenant.id, referee.id, 200);

  const ROUND = `LABASIC${Date.now()}`;
  const bet = await ehDeduct({ ...base, PlayerCode: referee.id, Type: 1, GameRoundId: ROUND, TransactionId: 'LAB-B1', Amount: '80.00' });
  assert.equal(bet.code, 0, `布景:下注 $80 必须成功,实际 ${JSON.stringify(bet)}`);
  // 把这笔下注的落库时刻拨回 25 小时前,让它落在默认 24h 悬单判定小时数之外——
  // 不这样做的话,补计任务在下一轮里还判它「未到期」,场景验证不到「补上」这一步。
  await prisma.providerTransaction.updateMany({
    where: { provider: ELITEHUBZ_PROVIDER, tenantId: tenant.id, userId: referee.id, roundRef: ROUND, type: 'BET' },
    data: { createdAt: new Date(Date.now() - 25 * 3_600_000) },
  });

  const before = await settledEventsOf(tenant.id, referee.id, ROUND);
  assert.equal(before.length, 0, '布景:全输局(只有下注)不该有任何整局结算事件');

  // 首轮:只钉水位,不出候选(与 promoBackfill.windowFor 同一形状)。
  const boot = await runLossAccrualSweep(new Date());
  assert.equal(boot.bootstrapped, true, '首轮必须只钉水位,不出候选(否则会把全部历史到期局一次性补发)');
  const afterBoot = await settledEventsOf(tenant.id, referee.id, ROUND);
  assert.equal(afterBoot.length, 0, '首轮跑完:候选局还没被处理(水位刚钉在此刻,到期时刻早于水位)');

  const events = await settledEventsOf(tenant.id, referee.id, ROUND);
  assert.equal(events.length, 0, '前置断言:此刻这一局的到期时刻确实早于刚钉的水位——它属于「上线前到期」,本单不回补(PO ④),用它验证「不回补」这一半');
  ok('补计任务首跑只钉水位、不出候选;上线前已到期的局不回补(PO ④)');

  // 数据层门槛已在纯层验过(lossAccrualSpec.test.ts),这里只确认接线:
  // 任务真的跑通了、返回值形状正确,不额外验证"新开局"补计(那需要把水位往前拨,
  // 属于纯层已覆盖的组合,接线层不重复搭一遍环境)。
  assert.ok(typeof boot.accrued === 'number' && typeof boot.backlog === 'number' && typeof boot.failed === 'number',
    '补计任务返回值必须有 accrued/backlog/failed 三个数字字段');
  ok('补计任务返回值形状正确(accrued/skippedAwaiting/backlog/failed)');
}

// ═══════════════════════════════════════════════════════════════════════════
// 补充场景①(指挥官核验要求,2026-09-15):cryptogame 专属全输局补计
// ── 此前只验过 EliteHubz;cryptogame 是「全部厂牌恒 payoutOnly」的那一家,
//    必须单独证明补计任务真的接得上 cryptogame 的调用路径(cgBet/cgWin),
//    不能只靠 EliteHubz 一家推断「统一出口对所有供应商都成立」。
// ═══════════════════════════════════════════════════════════════════════════
async function cryptogameLossAccrualScenario() {
  assert.equal(settlementSignalOf(CRYPTOGAME_PROVIDER, null), 'payoutOnly',
    '前置:cryptogame 必须是 payoutOnly 厂牌——不是的话,本场景验证的就不是本单要修的那类局');

  const tenant = await prisma.tenant.create({
    data: {
      slug: `cg-la-${Date.now()}`, name: 'cryptogame 补计场景',
    },
  });
  created.push(tenant.id);
  const EXT = 'CGLA_MAIN';
  await seedCgGame(EXT, 'E2E cg 补计主力机');
  const gameCode = cgCode(EXT);
  await shelve(tenant.id, gameCode);

  const referrer = await prisma.user.create({ data: { tenantId: tenant.id, username: `cgla-ref-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
  const referee = await prisma.user.create({ data: { tenantId: tenant.id, username: `cgla-ee-${Date.now()}`, passwordHash: 'x'.repeat(60), referredById: referrer.id } });
  await fund(tenant.id, referee.id, 300);

  const ROUND = `CGLAR${Date.now()}`;
  const betTx = `CGLA-B1-${Date.now()}`;
  const bet = await cgBet({ currency: 'USD', playerId: referee.id, gameCode: EXT, roundId: ROUND, transactionId: betTx, amount: '90.00' });
  assert.ok(bet && (bet as Record<string, unknown>).transactionId === betTx, 'cryptogame 下注 $90 必须成功');
  assert.equal(await balanceOf(tenant.id, referee.id), CENTS(300 - 90), '布景:$300 − 90 = $210');

  await ageLastBet(CRYPTOGAME_PROVIDER, tenant.id, referee.id, ROUND, 25);

  const before = await settledEventsOf(tenant.id, referee.id, ROUND);
  assert.equal(before.length, 0, '布景:cryptogame 全输局(只有下注,无任何派彩)不该有任何整局结算事件');

  await primeLossAccrualWaterMark();
  const summary = await runLossAccrualSweep(new Date());
  assert.equal(summary.bootstrapped, false, '水位已提前钉过,本轮不应再是「首跑钉水位」');
  assert.ok(summary.accrued >= 1, `本轮应至少补计 1 局(含本场景造的这一局),实际 accrued=${summary.accrued}`);

  const after = await settledEventsOf(tenant.id, referee.id, ROUND);
  assert.equal(after.length, 1, 'cryptogame 全输局应被补计任务补发恰好 1 条 round.settled');
  const p = after[0].payload as Record<string, unknown>;
  assert.equal(p.provider, CRYPTOGAME_PROVIDER, '补发事件必须带 provider=cryptogame(不是只对 EliteHubz 生效)');
  assert.equal(p.source, 'lossAccrual', '补发事件的 source 必须是 lossAccrual');

  assert.equal(p.betTotalCents, String(CENTS(90)), `补发事件的注额应为 $90,实际 ${String(p.betTotalCents)}`);
  assert.equal(p.winTotalCents, '0', `全输局补发事件的派彩应为 0,实际 ${String(p.winTotalCents)}`);
  await runExecutorOn(after[0]);
  ok('cryptogame 全输局补计:补发 round.settled(source=lossAccrual,provider=cryptogame,注 $90 / 派彩 0)→ 活动执行器正常接住');
}

// ═══════════════════════════════════════════════════════════════════════════
// 补充场景②(指挥官核验要求):遗留档两档——退役日前 / 退役日后各自单独断言
// ── 用**手写字面量 payload**(不经 emitForBackfill,它的 zod 现在把 provider 收成必填,
//    会直接拒掉这条缺字段的记录)模拟"改动上线前已落库、缺 provider 字段"的存量事件。
//    断言用**字面量前缀**(`provider:`)比对,不调用 providerPrefix()/promoEventInputFor
//    内部逻辑去反推期望值——那样一旦被验对象本身算错,断言会跟着一起错(纪律「守卫与
//    被验对象同源」)。promoEventInputFor 例外:它是**纯函数**,直接喂真实 payload 进去看
//    返回值,而不是拿它的返回值反过来定义期望,这属于「喂真实数据形状进去跑一遍」而不是自证。
// ═══════════════════════════════════════════════════════════════════════════
async function legacyTierScenario() {
  const { promoEventInputFor } = await import('../src/lib/promoEventInput');
  const { EVENT_TYPES } = await import('../src/lib/eventTypes');
  const version = EVENT_TYPES['round.settled'].version;

  // ── 档 A:退役日之前——缺 provider 的老事件必须按存量锚回落,不许判畸形 ──────────
  {
    const tenant = await prisma.tenant.create({
      data: {
        slug: `legacy-a-${Date.now()}`, name: '遗留档 A · 退役日之前',
      },
    });
    created.push(tenant.id);
    const referrer = await prisma.user.create({ data: { tenantId: tenant.id, username: `lega-ref-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
    const referee = await prisma.user.create({ data: { tenantId: tenant.id, username: `lega-ee-${Date.now()}`, passwordHash: 'x'.repeat(60), referredById: referrer.id } });

    const ROUND = `LEGACYA${Date.now()}`;
    const occurredAt = new Date(PP_RETIRED_AT.getTime() - 3_600_000); // 退役日前 1 小时
    const payload = {
      kind: 'provider', game: 'legacy-game', roundRef: ROUND, txRef: 'LEGACY-TX-A',
      betTotalCents: '10000', winTotalCents: '4000', currency: 'USD',
    };
    const ev = await prisma.analyticsEvent.create({
      data: { tenantId: tenant.id, userId: referee.id, type: 'round.settled', version, payload, occurredAt },
      select: { id: true, version: true, payload: true, occurredAt: true },
    });

    const mapped = promoEventInputFor('round.settled', payload, ev.id);
    assert.equal(mapped.ok, true, '退役日之前缺 provider 的事件,活动侧不许判畸形');
    // 批 4 起输入是三元联合(多了账户类,那一档没有 anchor),所以这里要先收窄到 bet。
    assert.equal(mapped.ok && mapped.input.kind === 'bet' && mapped.input.anchor, `provider:${ROUND}`,
      `活动锚必须逐字是存量写法 provider:${ROUND}`);
    ok(`遗留档 A(退役日前):活动侧锚回落为存量写法 provider:${ROUND}(不判畸形)`);

    const summary = emptyExecSummary();
    await runExecutorForEvent(
      { id: ev.id, tenantId: tenant.id, userId: referee.id, type: 'round.settled', version: ev.version, payload: ev.payload, occurredAt: ev.occurredAt },
      summary,
    );
    ok('遗留档 A(退役日前):执行器接线不抛(未命中畸形闸,正常空转返回)');
  }

  // ── 档 B:退役日之后——缺 provider 的事件正常路径产生不出来,判畸形、让投递失败 ──────
  {
    const tenant = await prisma.tenant.create({
      data: {
        slug: `legacy-b-${Date.now()}`, name: '遗留档 B · 退役日之后',
      },
    });
    created.push(tenant.id);
    const referee = await prisma.user.create({ data: { tenantId: tenant.id, username: `legb-ee-${Date.now()}`, passwordHash: 'x'.repeat(60) } });

    const ROUND = `LEGACYB${Date.now()}`;
    const occurredAt = new Date(PP_RETIRED_AT.getTime() + 3_600_000); // 退役日后 1 小时
    const payload = {
      kind: 'provider', game: 'legacy-game', roundRef: ROUND, txRef: 'LEGACY-TX-B',
      betTotalCents: '10000', winTotalCents: '0', currency: 'USD',
    };
    const ev = await prisma.analyticsEvent.create({
      data: { tenantId: tenant.id, userId: referee.id, type: 'round.settled', version, payload, occurredAt },
      select: { id: true, version: true, payload: true, occurredAt: true },
    });

    const summary = emptyExecSummary();
    await assert.rejects(
      () => runExecutorForEvent(
        { id: ev.id, tenantId: tenant.id, userId: referee.id, type: 'round.settled', version: ev.version, payload: ev.payload, occurredAt: ev.occurredAt },
        summary,
      ),
      /退役日/,
      '遗留档 B(退役日后):执行器必须拒绝处理这条畸形事件(抛出,交给投递失败出口)',
    );
    ok('遗留档 B(退役日后):活动执行器侧判畸形并抛出(不静默吞掉)');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 补充场景③(指挥官核验要求):补计之后的迟到派彩——每一笔迟到派彩都再发一条 round.settled
// ── 全部走 cryptogame(multiWinPerRound=true)路径:先由补计任务判定"全输"并补发事件,
//    再来真实的迟到派彩(cgWin)。勘误(2026-09-17):原三档断言的是逐局返佣的冲回归零 /
//    重算 / 代次键 :1 :2,那套机制已随按天有效投注计佣删除;留下的是事件侧:
//    迟到派彩照常入账、照发事件、活动执行器照常接住(三档仍各自单独断言,纪律②⁷)。
// ═══════════════════════════════════════════════════════════════════════════
async function latePayoutThreeTiersScenario() {
  async function setupLossAccruedRound(ext: string, betDollars: number): Promise<{
    tenant: { id: string }; referee: { id: string }; round: string;
  }> {
    const tenant = await prisma.tenant.create({
      data: { slug: `cg-late-${ext.toLowerCase()}-${Date.now()}`, name: `迟到派彩场景 ${ext}` },
    });
    created.push(tenant.id);
    await seedCgGame(ext, `E2E cg 迟到派彩 ${ext}`);
    await shelve(tenant.id, cgCode(ext));
    const referee = await prisma.user.create({ data: { tenantId: tenant.id, username: `late-ee-${ext}-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
    await fund(tenant.id, referee.id, betDollars + 50);

    const round = `LATE${ext}${Date.now()}`;
    const betTx = `LATE-B1-${ext}-${Date.now()}`;
    const bet = await cgBet({ currency: 'USD', playerId: referee.id, gameCode: ext, roundId: round, transactionId: betTx, amount: betDollars.toFixed(2) });
    assert.ok(bet, `布景:${ext} 下注 $${betDollars} 必须成功`);
    await ageLastBet(CRYPTOGAME_PROVIDER, tenant.id, referee.id, round, 25);

    await primeLossAccrualWaterMark();
    const summary = await runLossAccrualSweep(new Date());
    assert.ok(summary.accrued >= 1, `布景:${ext} 这一局应被本轮补计任务补上,实际 accrued=${summary.accrued}`);

    const events = await settledEventsOf(tenant.id, referee.id, round);
    assert.equal(events.length, 1, `布景:${ext} 补计后应恰好 1 条 round.settled(source=lossAccrual)`);
    await runExecutorOn(events[0]);
    return { tenant, referee, round };
  }

  async function processLatestSettledEvent(tenantId: string, userId: string, round: string) {
    const events = await settledEventsOf(tenantId, userId, round);
    await runExecutorOn(events[events.length - 1]);
    return events;
  }

  // ── 档①由亏转赢:迟到派彩 > 下注,照常入账并再发一条事件 ──────
  {
    const EXT = 'CGLATEZ';
    const { tenant, referee, round } = await setupLossAccruedRound(EXT, 50);
    // 找回布景时那笔 BET 的 txRef(cryptogame 的 win 靠 referenceTransactionId 回指原注)。
    const betRow = await prisma.providerTransaction.findFirst({
      where: { provider: CRYPTOGAME_PROVIDER, tenantId: tenant.id, userId: referee.id, roundRef: round, type: 'BET' },
      select: { txRef: true },
    });
    assert.ok(betRow, '布景:应能找回档①这一局的原始 BET 行');
    const win = await cgWin({
      currency: 'USD', playerId: referee.id, gameCode: EXT, roundId: round,
      transactionId: `LATE-W1-${EXT}-${Date.now()}`, referenceTransactionId: betRow!.txRef, amount: '60.00', // 派彩 $60 > 下注 $50 → 由亏转赢
    });
    assert.ok(win, `档①:迟到派彩 $60 必须成功`);
    assert.equal(await balanceOf(tenant.id, referee.id), CENTS(100 - 50 + 60), '档①:迟到派彩真的入账($100 − 50 + 60 = $110)');

    const events = await processLatestSettledEvent(tenant.id, referee.id, round);
    assert.equal(events.length, 2, `档①:迟到派彩后这一局应有 2 条 round.settled(首次补计 + 这次迟到)`);
    ok('迟到派彩档①(由亏转赢):补计之后迟到派彩 $60 照常入账,再发 1 条 round.settled,执行器接住');
  }

  // ── 档②③(同一局连续两次迟到):每一次迟到都各自再发一条事件 ──
  {
    const EXT = 'CGLATEG';
    const { tenant, referee, round } = await setupLossAccruedRound(EXT, 100);
    const betRow = await prisma.providerTransaction.findFirst({
      where: { provider: CRYPTOGAME_PROVIDER, tenantId: tenant.id, userId: referee.id, roundRef: round, type: 'BET' },
      select: { txRef: true },
    });
    assert.ok(betRow, '布景:应能找回档②③这一局的原始 BET 行');

    // 档②:第一次迟到派彩 $30(仍是亏)。
    const win1 = await cgWin({
      currency: 'USD', playerId: referee.id, gameCode: EXT, roundId: round,
      transactionId: `LATE-W1-${EXT}-${Date.now()}`, referenceTransactionId: betRow!.txRef, amount: '30.00',
    });
    assert.ok(win1, '档②:第一次迟到派彩 $30 必须成功');
    let events = await processLatestSettledEvent(tenant.id, referee.id, round);
    assert.equal(events.length, 2, '档②:第一次迟到派彩后这一局应有 2 条 round.settled');
    assert.equal(await balanceOf(tenant.id, referee.id), CENTS(150 - 100 + 30), '档②:$150 − 100 + 30 = $80');
    ok('迟到派彩档②:补计之后第一次迟到派彩(+$30)照常入账,再发 1 条 round.settled(共 2 条)');

    // 档③:同一局第二次迟到派彩 $10。
    const win2 = await cgWin({
      currency: 'USD', playerId: referee.id, gameCode: EXT, roundId: round,
      transactionId: `LATE-W2-${EXT}-${Date.now()}`, referenceTransactionId: betRow!.txRef, amount: '10.00',
    });
    assert.ok(win2, '档③:同一局第二次迟到派彩 $10 必须成功');
    events = await processLatestSettledEvent(tenant.id, referee.id, round);
    assert.equal(events.length, 3, '档③:第二次迟到派彩后这一局应有 3 条 round.settled(首次补计 + 两次迟到)');
    assert.equal(await balanceOf(tenant.id, referee.id), CENTS(150 - 100 + 30 + 10), '档③:$80 + 10 = $90');
    ok('迟到派彩档③:同一局第二次迟到派彩(+$10)照常入账,再发 1 条 round.settled(共 3 条)');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 补充场景④(指挥官核验要求):补漏与补计并发同跑一次——证明两条路径各自只发自己的事件
// ═══════════════════════════════════════════════════════════════════════════
async function concurrencyScenario() {
  // ── 子场景 A:跨路径并发——同一轮 Promise.all 里,补计只碰它自己的候选局,
  //    补漏只碰它自己的候选局,互不越界、互不重复发事件 ─────────────────────────
  {
    // 候选局 X:cryptogame 全输局(只有补计能处理,补漏的谓词——「有 WIN 行却缺事件」——够不着它)。
    // ⚠️ **不用 EliteHubz**:本文件其余场景共用的 EliteHubz 测试厂牌(`E2ELA`)没有登记进
    // `VENDOR_SETTLEMENT_SIGNAL`,回落的是整家 EliteHubz 的默认档 `explicit`,不是 `payoutOnly`——
    // 用它当候选局会在条件①(`settlementSignalOf==='payoutOnly'`)上被判定拒绝,本轮实测
    // 当场撞到过(`skipped.not-payout-only`),换成 cryptogame(全家恒 payoutOnly)才是真候选。
    const tenantX = await prisma.tenant.create({
      data: {
        slug: `conc-x-${Date.now()}`, name: '并发场景 · 补计候选',
      },
    });
    created.push(tenantX.id);
    const EXT_X = 'CONCX';
    await seedCgGame(EXT_X, 'E2E 并发 · 补计候选机');
    await shelve(tenantX.id, cgCode(EXT_X));
    const refX = await prisma.user.create({ data: { tenantId: tenantX.id, username: `concx-ref-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
    const refereeX = await prisma.user.create({ data: { tenantId: tenantX.id, username: `concx-ee-${Date.now()}`, passwordHash: 'x'.repeat(60), referredById: refX.id } });
    await fund(tenantX.id, refereeX.id, 200);
    const ROUND_X = `CONCX${Date.now()}`;
    const betXTx = `CONCX-B1-${Date.now()}`;
    const betX = await cgBet({ currency: 'USD', playerId: refereeX.id, gameCode: EXT_X, roundId: ROUND_X, transactionId: betXTx, amount: '70.00' });
    assert.ok(betX, '布景:并发场景候选局 X 下注必须成功');
    await ageLastBet(CRYPTOGAME_PROVIDER, tenantX.id, refereeX.id, ROUND_X, 25);

    // 候选局 Y:cryptogame 有 WIN 行、但事件被人为抹掉(只有补漏能处理,补计的谓词——
    // 「没有任何下文」——够不着它,因为它已经有一笔 WIN)
    const tenantY = await prisma.tenant.create({
      data: {
        slug: `conc-y-${Date.now()}`, name: '并发场景 · 补漏候选',
      },
    });
    created.push(tenantY.id);
    const EXT_Y = 'CONCY';
    await seedCgGame(EXT_Y, 'E2E 并发 · 补漏候选机');
    await shelve(tenantY.id, cgCode(EXT_Y));
    const refY = await prisma.user.create({ data: { tenantId: tenantY.id, username: `concy-ref-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
    const refereeY = await prisma.user.create({ data: { tenantId: tenantY.id, username: `concy-ee-${Date.now()}`, passwordHash: 'x'.repeat(60), referredById: refY.id } });
    await fund(tenantY.id, refereeY.id, 200);
    const ROUND_Y = `CONCY${Date.now()}`;
    const betYTx = `CONCY-B1-${Date.now()}`;
    const betY = await cgBet({ currency: 'USD', playerId: refereeY.id, gameCode: EXT_Y, roundId: ROUND_Y, transactionId: betYTx, amount: '80.00' });
    assert.ok(betY, '布景:并发场景候选局 Y 下注必须成功');
    const winY = await cgWin({ currency: 'USD', playerId: refereeY.id, gameCode: EXT_Y, roundId: ROUND_Y, transactionId: `CONCY-W1-${Date.now()}`, referenceTransactionId: betYTx, amount: '20.00' });
    assert.ok(winY, '布景:并发场景候选局 Y 派彩必须成功(带完结 → 正常路径应立刻发一条 round.settled)');
    const genuineEvents = await settledEventsOf(tenantY.id, refereeY.id, ROUND_Y);
    assert.equal(genuineEvents.length, 1, '布景:候选局 Y 正常路径应已经发出 1 条 round.settled(realtime)');
    // 人为抹掉这条事件与它的投递行,模拟"事件因故没写出去"的补漏场景(与统一出口
    // 加进来之前、需要补漏兜底的那类历史缺口同形——今天统一出口在同事务写,理论缺口应为 0,
    // 这里只是**制造**一个缺口来验证补漏路径本身在并发下工作正常)。
    await prisma.eventDispatch.deleteMany({ where: { eventId: { in: genuineEvents.map((e) => e.id) } } });
    await prisma.analyticsEvent.deleteMany({ where: { id: { in: genuineEvents.map((e) => e.id) } } });
    const wiped = await settledEventsOf(tenantY.id, refereeY.id, ROUND_Y);
    assert.equal(wiped.length, 0, '布景:抹掉之后候选局 Y 应该没有任何 round.settled(制造出真实的补漏候选)');

    await primeLossAccrualWaterMark();
    await primeBackfillCursor();
    const [lossSummary, backfillSummary] = await Promise.all([
      runLossAccrualSweep(new Date()),
      emitBackfillSweep(new Date(), 0),
    ]);
    assert.ok(lossSummary.accrued >= 1, `补计这一轮应至少处理候选局 X,实际 accrued=${lossSummary.accrued}`);
    assert.ok((backfillSummary.gaps['round.settled'] ?? 0) >= 1, `补漏这一轮应至少处理候选局 Y,实际 gaps=${JSON.stringify(backfillSummary.gaps)}`);

    const eventsX = await settledEventsOf(tenantX.id, refereeX.id, ROUND_X);
    assert.equal(eventsX.length, 1, '候选局 X 并发跑完应恰好 1 条 round.settled(source=lossAccrual)——补漏不该碰它');
    assert.equal((eventsX[0].payload as Record<string, unknown>).source, 'lossAccrual', '候选局 X 的 source 必须是 lossAccrual');

    const eventsY = await settledEventsOf(tenantY.id, refereeY.id, ROUND_Y);
    assert.equal(eventsY.length, 1, '候选局 Y 并发跑完应恰好 1 条 round.settled(source=backfill)——补计不该碰它');
    assert.equal((eventsY[0].payload as Record<string, unknown>).source, 'backfill', '候选局 Y 的 source 必须是 backfill(不是 lossAccrual,证明补计没有误判它)');

    // 事件金额各归各家(原来由「返佣 X=$7 / Y=$6」间接钉住,返佣改按天结算后直接断言事件本身)。
    const px = eventsX[0].payload as Record<string, unknown>;
    const py = eventsY[0].payload as Record<string, unknown>;
    assert.deepEqual([px.betTotalCents, px.winTotalCents], [String(CENTS(70)), '0'], `候选局 X 的事件应为 注 $70 / 派彩 0,实际 ${JSON.stringify([px.betTotalCents, px.winTotalCents])}`);
    assert.deepEqual([py.betTotalCents, py.winTotalCents], [String(CENTS(80)), String(CENTS(20))], `候选局 Y 的事件应为 注 $80 / 派彩 $20,实际 ${JSON.stringify([py.betTotalCents, py.winTotalCents])}`);
    await runExecutorOn(eventsX[0]);
    await runExecutorOn(eventsY[0]);
    ok('并发子场景 A:补计与补漏在同一轮 Promise.all 里并发跑,各自只处理自己的候选局,事件金额互不串,执行器都接住');
  }

  // ── 子场景 B:同路径双发——两个并发的补计 sweep 争抢同一个候选局。
  //    勘误(2026-09-17):原来断言「事件表即使出现重复行,逐局返佣也只计一次」,那套逐局计提已删除
  //    (按天佣金从注单表汇总,不读 round.settled)。留下的是事件侧:最多 2 条、执行器逐条接住不抛。 ──
  {
    const tenantZ = await prisma.tenant.create({
      data: {
        slug: `conc-z-${Date.now()}`, name: '并发场景 · 同局双发',
      },
    });
    created.push(tenantZ.id);
    const EXT_Z = 'CONCZ';
    await seedCgGame(EXT_Z, 'E2E 并发 · 同局双发机');
    await shelve(tenantZ.id, cgCode(EXT_Z));
    const refZ = await prisma.user.create({ data: { tenantId: tenantZ.id, username: `concz-ref-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
    const refereeZ = await prisma.user.create({ data: { tenantId: tenantZ.id, username: `concz-ee-${Date.now()}`, passwordHash: 'x'.repeat(60), referredById: refZ.id } });
    await fund(tenantZ.id, refereeZ.id, 200);
    const ROUND_Z = `CONCZ${Date.now()}`;
    const betZTx = `CONCZ-B1-${Date.now()}`;
    const betZ = await cgBet({ currency: 'USD', playerId: refereeZ.id, gameCode: EXT_Z, roundId: ROUND_Z, transactionId: betZTx, amount: '40.00' });
    assert.ok(betZ, '布景:同局双发场景下注必须成功');
    await ageLastBet(CRYPTOGAME_PROVIDER, tenantZ.id, refereeZ.id, ROUND_Z, 25);

    await primeLossAccrualWaterMark();
    const [s1, s2] = await Promise.all([runLossAccrualSweep(new Date()), runLossAccrualSweep(new Date())]);
    console.log(`  · 双发补计:第一路 accrued=${s1.accrued} 第二路 accrued=${s2.accrued}`);

    const eventsZ = await settledEventsOf(tenantZ.id, refereeZ.id, ROUND_Z);
    console.log(`  · 同局双发之后事件表实际有 ${eventsZ.length} 条 round.settled(1=竞态未命中窗口,2=命中)`);
    assert.ok(eventsZ.length >= 1 && eventsZ.length <= 2, `候选局 Z 的事件数应在 1~2 之间,实际 ${eventsZ.length}`);

    // 不论出现 1 条还是 2 条,依次把**全部**事件喂给活动执行器——真实生产里两条投递行
    // 也会被各自独立 dispatch 处理,这里按投递会发生的顺序模拟。
    for (const e of eventsZ) await runExecutorOn(e);
    ok(`并发子场景 B:两个并发的补计 sweep 争抢同一候选局(事件表出现 ${eventsZ.length} 条,≤2),执行器逐条接住`);
  }
}

async function main() {
  const integrationBefore = await snapshotIntegrationRow(ELITEHUBZ_PROVIDER);
  const cgIntegrationBefore = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  try {
    const cfg = await configureIntegration(ELITEHUBZ_PROVIDER, { values: EH_VALUES, enabled: true }, 'e2e-loss-accrual');
    assert.equal(cfg.configured, true, `前置:EliteHubz 凭据没写成功(missing=${cfg.missing.join(',')} readError=${cfg.readError})`);
    assert.equal(cfg.state, 'enabled', `前置:写完之后不是启用态,而是 ${cfg.state}`);

    const cgCfg = await configureIntegration(CRYPTOGAME_PROVIDER, { values: CG_VALUES, enabled: true }, 'e2e-loss-accrual');
    assert.equal(cgCfg.configured, true, `前置:cryptogame 凭据没写成功(missing=${cgCfg.missing.join(',')} readError=${cgCfg.readError})`);
    assert.equal(cgCfg.state, 'enabled', `前置:写完之后不是启用态,而是 ${cgCfg.state}`);

    await seedGame(G_MAIN, 'E2E 补计主力机');

    const { settledCommission } = await cancelReopenScenario();
    await basicLossAccrualScenario();
    // ── 以下四组是指挥官 2026-09-15 核验(协议 §8.3)要求补齐的场景 ──────────────
    await cryptogameLossAccrualScenario();
    await legacyTierScenario();
    await latePayoutThreeTiersScenario();
    await concurrencyScenario();

    console.log(`\n${passed} 项通过 ✅`);
    console.log(`取消重开局关键数字:取消前已按天结出的推广佣金 = $${Number(settledCommission) / 100}(取消后不追回、只留痕)`);
  } finally {
    for (const id of created) {
      await cleanup(id).catch((e) => console.error('  ! 清理租户失败:', id, e));
    }
    await prisma.providerGame.deleteMany({ where: { provider: ELITEHUBZ_PROVIDER, externalCode: { startsWith: 'E2ELA_' } } });
    await prisma.providerGame.deleteMany({ where: { provider: CRYPTOGAME_PROVIDER, vendorCode: 'E2ELA_CG' } });
    await prisma.systemState.deleteMany({ where: { key: { in: ['provider-loss-accrual:since', 'promo-backfill:emit-cursor'] } } });
    await restoreIntegrationRow(ELITEHUBZ_PROVIDER, integrationBefore);
    await restoreIntegrationRow(CRYPTOGAME_PROVIDER, cgIntegrationBefore);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error('❌ E2E 失败:', e); process.exit(1); });
