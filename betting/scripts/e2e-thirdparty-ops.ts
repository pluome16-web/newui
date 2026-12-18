// 三方游戏**平台侧运维**E2E(战役「三方游戏修复」T02,盘点 #6 #19 #12 #13 #20)—— betting_test 专用,自带 mock 对手盘。
//
// 覆盖五段(编号与派单 §4「行为」逐条对应):
//  ① 租户资金阈值只许收紧:严的生效、宽的在锁内被拒且库里不落、平台不限时租户值照用、平台改严后已存宽值自动失效;
//     生效值读的是 EliteHubz 钱包用的同一个 `providerLimitsFor`(配置面与执行代码接上的证据)
//  ② 接入面数值字段保存校验:15% / abc / -3 被拒并点名字段;合法值保存后读方不再是「未配置」
//  ③ 孤儿退款不饿死:250 笔对方已知 + 1 笔真孤儿,两轮内退到、水位推进、不重复退;
//     查终态失败进重试名单 + 计数 + 黄灯,下一轮查成出名单、不黄
//  ④ 两家拉单按游标补拉:5 天前 → 补齐 5 天;10 天前 → 补 7 天、剩下的黄灯列日期;重跑不长第二行;
//     cryptogame 认不出玩家 / 格式坏 → 黄;EliteHubz 近几天未核对不黄
//  ⑤ 月单拉取失败 → 日对账那一行黄
//
// 夹具纪律:租户自建、跑完删掉(`trackTenant`);两家供应商接入行、几条全库唯一的 `SystemState`、
// 孤儿开关环境变量都**进门拍快照、出门原样放回**(`onCleanup`,成功与异常两条出口都跑)。
// **不打对方真实接口**:全程只跟本进程起的 `http.createServer` 说话。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-thirdparty-ops.ts
import assert from 'node:assert/strict';
import http from 'node:http';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant, onCleanup } from './e2eCleanup';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { CRYPTOGAME_PROVIDER, ELITEHUBZ_PROVIDER } from '../src/lib/providerGames';
import { updateTenantConfig } from '../src/lib/tenant';
import { providerLimitsFor, prepareTenantProviderLimits, tenantProviderLimitsView, ProviderLimitRejectError } from '../src/lib/providerLimits';
import { saveProviderConfig } from '../src/lib/providerConsole';
import { providerConfigValue } from '../src/lib/providerIntegration';
import { revShareBpOf } from '../src/lib/providerSettlementSpec';
import { DomainError } from '../src/lib/domainError';
import { sweepOrphanBets, ORPHAN_WATERMARK_KEY, ORPHAN_RETRY_KEY } from '../src/lib/cryptogameRecon';
import { ingestYesterday, CG_ORDER_PULL_CURSOR_KEY } from '../src/lib/cryptogameOrders';
import { ingestEhYesterday, EH_BETDATA_PULL_CURSOR_KEY } from '../src/lib/elitehubzOrders';
import { sweepSettlementPeriods, settleDateOf } from '../src/lib/cryptogameSettlement';
import { ehDateKeyUtc } from '../src/integrations/elitehubz/betdata';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { shiftDayKey } from '../src/lib/providerPullCursorSpec';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let n = 0;
const ok = (m: string) => { console.log('  ✓', m); n++; };
const TAG = 'e2e-thirdparty-ops';
const EPOCH = 't02-epoch';

/** 全库唯一的几行:进门拍快照,出门原样放回(没有的就删掉)。 */
async function holdStateKeys(keys: string[]): Promise<void> {
  const rows = await prisma.systemState.findMany({ where: { key: { in: keys } } });
  const before = new Map(rows.map((r) => [r.key, r.value]));
  onCleanup(`SystemState ${keys.join(' / ')}`, async () => {
    for (const k of keys) {
      const v = before.get(k);
      if (v === undefined) await prisma.systemState.deleteMany({ where: { key: k } });
      else await prisma.systemState.upsert({ where: { key: k }, update: { value: v }, create: { key: k, value: v } });
    }
  });
}
const setState = (key: string, value: string) =>
  prisma.systemState.upsert({ where: { key }, update: { value }, create: { key, value } });

async function main() {
  const stamp = Date.now();

  // ── 夹具:两家接入行 / 全库唯一状态行 / 孤儿开关 / 自建租户 ────────────────────
  const cgBefore = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  onCleanup('cryptogame 接入行', () => restoreIntegrationRow(CRYPTOGAME_PROVIDER, cgBefore));
  const ehBefore = await snapshotIntegrationRow(ELITEHUBZ_PROVIDER);
  onCleanup('EliteHubz 接入行', () => restoreIntegrationRow(ELITEHUBZ_PROVIDER, ehBefore));
  await holdStateKeys([
    'cryptogame:ledgerEpoch', 'cryptogame:ledgerEpoch:alert', ORPHAN_WATERMARK_KEY, ORPHAN_RETRY_KEY,
    CG_ORDER_PULL_CURSOR_KEY, EH_BETDATA_PULL_CURSOR_KEY, 'elitehubz:clockSkew',
  ]);
  const flagBefore = process.env.CRYPTOGAME_ORPHAN_REFUND;
  onCleanup('孤儿开关', async () => {
    if (flagBefore === undefined) delete process.env.CRYPTOGAME_ORPHAN_REFUND;
    else process.env.CRYPTOGAME_ORPHAN_REFUND = flagBefore;
  });

  const tenant = await prisma.tenant.create({ data: { slug: `t02ops-${stamp}`, name: 'T02 平台侧运维 E2E', config: {} } });
  trackTenant(tenant.id);
  const user = await prisma.user.create({ data: { tenantId: tenant.id, username: `t02ops-u-${stamp}`, passwordHash: 'x'.repeat(60) } });

  // ── mock 对手盘(两家共用一台)───────────────────────────────────────────────
  const failFinalState = new Set<string>();
  const orphanTxRefs = new Set<string>();
  let cgExtraItems: Record<string, unknown>[] = [];
  const cgWindows: string[] = [];
  const ehDays: string[] = [];
  const ehWindows: { start: string; end: string }[] = [];
  let ehBadDate = false;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const b = JSON.parse(raw || '{}') as Record<string, unknown>;
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      if (url.endsWith('/provider/order/final-state')) {
        const id = String(b.betTxnId ?? '');
        if (failFinalState.has(id)) return res.end(JSON.stringify({ code: 500, message: 'mock 终态接口故障' }));
        const refundable = orphanTxRefs.has(id);
        return res.end(JSON.stringify({ code: 0, data: {
          ledgerEpoch: EPOCH, betTxnId: id, found: !refundable, betState: refundable ? 'NOT_FOUND' : 'LOST', refundable,
        } }));
      }
      if (url.endsWith('/provider/recon/transactions')) {
        const from = Number(b.from);
        const day = settleDateOf(new Date(from));
        cgWindows.push(day);
        const items = [
          { transactionId: `T02D-${stamp}-${day}`, type: 'BET', amount: '1.00', status: 'CONFIRMED', playerId: user.id,
            gameCode: 'sanguo', roundId: `RD-${day}`, betType: 'BIG', betValue: '1', txTime: from + 3_600_000 },
          ...cgExtraItems.map((it) => ({ ...it, txTime: from + 7_200_000 })),
        ];
        return res.end(JSON.stringify({ code: 0, data: { items, nextCursor: null, hasMore: false } }));
      }
      if (url.endsWith('/provider/recon/settlement')) {
        return res.end(JSON.stringify({ code: 1008, message: 'mock 月单拉不到' }));
      }
      if (url.includes('/betdata')) {
        // K-06(D-259):请求是带时区的时刻,这里只取日期段当作「对方那一天」。
        const start = String(b.StartDate ?? '');
        const day = start.slice(0, 10);
        ehDays.push(day);
        ehWindows.push({ start, end: String(b.EndDate ?? '') });
        // K-07:返回日期按对方文档原样的「日/月/年 12 小时制 + 时区」给(第 2747 行的写法)。
        const [yy, mm, dd] = day.split('-').map((s) => Number.parseInt(s, 10));
        const docDate = `${dd}/${mm}/${yy} 4:24:55 PM +00:00`;
        const round = {
          GameRoundId: `T02E-${stamp}-${day}`, PlayerCode: user.id, GameCode: 'JILI_SuperAce', Status: 'Complete',
          Date: docDate, SettleDate: docDate, Bet: '1.0000', Win: '0', JackpotWin: '0', Gift: '0',
          Complete: true, Transactions: [{ TransactionId: `tx-${stamp}-${day}`, Type: 1, Amount: '1.0000', Date: docDate }],
        };
        const bad = ehBadDate ? [{
          ...round, GameRoundId: `T02X-${stamp}-${day}`, Date: 'yesterday afternoon', SettleDate: 'yesterday afternoon',
          Transactions: [{ TransactionId: `txx-${stamp}-${day}`, Type: 1, Amount: '1.0000' }],
        }] : [];
        const data = [round, ...bad];
        return res.end(JSON.stringify({ Code: 0, Message: '', Value: { Data: data, TotalCount: data.length } }));
      }
      res.end(JSON.stringify({ code: 1008, message: 'unknown' }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, r));
  onCleanup('mock 对手盘', async () => { srv.close(); });
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

  const EH_BASE = { apiUrl: url, siteCode: 'e2et02', apiKey: 'k-t02', currency: 'USD', platformApiUrl: '' };
  const configureEh = (limits: Record<string, string>) =>
    configureIntegration(ELITEHUBZ_PROVIDER, { values: { ...EH_BASE, ...limits }, enabled: true }, TAG);
  await configureIntegration(CRYPTOGAME_PROVIDER, {
    values: { apiBase: url, operatorId: 'op_t02', secretKey: 'sec_t02', currency: 'USD' }, enabled: true,
  }, TAG);
  await configureEh({ unanchoredMaxPerTx: '500', unanchoredMaxPerDay: '2000', negativeBalanceThreshold: '-100' });

  // ════ ① 租户资金阈值只许收紧 ════════════════════════════════════════════════
  const setOverride = async (over: Record<string, number | null>) => {
    const apply = await prepareTenantProviderLimits({ elitehubz: over });
    await updateTenantConfig(tenant.id, (cfg) => apply(cfg));
  };
  const reload = () => prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
  const stored = async () => ((await reload()).config as { providerLimits?: { elitehubz?: Record<string, number> } }).providerLimits?.elitehubz ?? {};
  const limitsNow = async () => providerLimitsFor(await reload(), ELITEHUBZ_PROVIDER);

  await setOverride({ unanchoredMaxPerTxCents: 30_000 });
  assert.equal((await limitsNow()).unanchoredMaxPerTxCents, 30_000n, '① 平台 $500 / 租户 $300 → 钱包读到的生效值应是 $300');
  let rejected = '';
  await setOverride({ unanchoredMaxPerTxCents: 80_000 }).catch((e: unknown) => {
    assert.ok(e instanceof ProviderLimitRejectError, `① 拒绝不是业务拒绝(会变成 500):${String(e)}`);
    rejected = (e as Error).message;
  });
  assert.match(rejected, /\$500\.00/, '① 比平台宽没被拒,或拒绝文案里没有平台值');
  assert.equal((await stored()).unanchoredMaxPerTxCents, 30_000, '① 被拒的那一笔落库了 —— 锁内抛出没回滚');
  assert.equal((await limitsNow()).unanchoredMaxPerTxCents, 30_000n);
  ok('①单笔上限:严的生效($300)、宽的在锁内被拒且文案带平台值 $500.00、库里仍是 $300');

  await setOverride({ negativeBalanceThresholdCents: -5_000 });
  assert.equal((await limitsNow()).negativeBalanceThresholdCents, -5_000n, '① 阈值 −$50 比平台 −$100 严 → 生效');
  rejected = '';
  await setOverride({ negativeBalanceThresholdCents: -20_000 }).catch((e: Error) => { rejected = e.message; });
  assert.match(rejected, /-\$100\.00/, '① 阈值放宽到 −$200 没被拒');
  assert.equal((await limitsNow()).negativeBalanceThresholdCents, -5_000n);
  ok('①负余额阈值:−$50 生效、−$200 被拒(文案带 −$100.00)');

  await configureEh({ unanchoredMaxPerTx: '0', unanchoredMaxPerDay: '2000', negativeBalanceThreshold: '-100' });
  await setOverride({ unanchoredMaxPerTxCents: 25_000 });
  assert.equal((await limitsNow()).unanchoredMaxPerTxCents, 25_000n, '① 平台不限时租户加上限应照用');
  await configureEh({ unanchoredMaxPerTx: '200', unanchoredMaxPerDay: '2000', negativeBalanceThreshold: '-100' });
  assert.equal((await limitsNow()).unanchoredMaxPerTxCents, 20_000n, '① 平台改严到 $200 后,已存的 $250 应自动失效');
  const view = await tenantProviderLimitsView((await reload()).config);
  const txView = view[0].fields.find((f) => f.key === 'unanchoredMaxPerTxCents');
  assert.equal(txView?.storedIgnored, true, '① 页面视图没标「已存值未生效」');
  await setOverride({ unanchoredMaxPerTxCents: 25_000 });
  assert.equal((await stored()).unanchoredMaxPerTxCents, 25_000, '① 原样带回已存值(保存别的字段时)不许被拒');
  rejected = '';
  await prepareTenantProviderLimits({ cryptogame: { unanchoredMaxPerTxCents: 1 } })
    .then((apply) => updateTenantConfig(tenant.id, (cfg) => apply(cfg)))
    .catch((e: Error) => { rejected = e.message; });
  assert.match(rejected, /cryptogame/, '① 没有读方的供应商也收了');
  ok('①平台不限 → 租户值照用;平台改严 → 已存宽值自动失效且页面标未生效;原样带回不拒;不在册供应商拒');

  // ════ ② 接入面数值字段保存校验 ═══════════════════════════════════════════════
  for (const [key, raw, needle] of [
    ['revShareBp', '15%', '分成率'], ['negativeBalanceThreshold', 'abc', '负余额保护阈值'], ['pendingRoundHours', '-3', '悬单判定小时数'],
  ] as const) {
    let msg = '';
    await saveProviderConfig(ELITEHUBZ_PROVIDER, { set: { [key]: raw }, clearSecrets: [] }, TAG).catch((e: unknown) => {
      assert.ok(e instanceof DomainError, `② ${key}=${raw} 的拒绝不是业务拒绝(会变成 500)`);
      msg = (e as Error).message;
    });
    assert.ok(msg.includes(needle), `② ${key}=${raw} 没被拒或没点名字段:${msg}`);
  }
  assert.equal(revShareBpOf(providerConfigValue(ELITEHUBZ_PROVIDER, 'revShareBp')), null, '② 被拒的 15% 落库了');
  await saveProviderConfig(ELITEHUBZ_PROVIDER, { set: { revShareBp: '1500' }, clearSecrets: [] }, TAG);
  assert.equal(revShareBpOf(providerConfigValue(ELITEHUBZ_PROVIDER, 'revShareBp')), 1500, '② 合法值保存后读方仍认不出 —— 页面会继续说未配置');
  ok('②接入面:15% / abc / -3 被拒并点名字段且不落库;1500 保存后读方读到 15%');

  // ════ ③ 孤儿退款不饿死 ════════════════════════════════════════════════════════
  process.env.CRYPTOGAME_ORPHAN_REFUND = '1';
  await setState('cryptogame:ledgerEpoch', EPOCH);
  await prisma.systemState.deleteMany({ where: { key: 'cryptogame:ledgerEpoch:alert' } });
  const T0 = Date.now() - 40 * 3_600_000;
  // 水位预置到夹具之前一刻:窗口里别的脚本留下的更早的注不进本用例的人群。
  await setState(ORPHAN_WATERMARK_KEY, JSON.stringify({ at: new Date(T0 - 1_000).toISOString(), id: '0' }));
  await setState(ORPHAN_RETRY_KEY, '[]');
  const betRow = (i: number, txRef: string, atMs: number) => ({
    provider: CRYPTOGAME_PROVIDER, tenantId: tenant.id, userId: user.id, type: 'BET', gameCode: 'cg:sanguo',
    roundRef: `R-${stamp}-${i}`, txRef, amount: 100n, currency: 'USD', createdAt: new Date(atMs),
  });
  await prisma.providerTransaction.createMany({
    data: Array.from({ length: 250 }, (_, i) => betRow(i, `T02K-${stamp}-${i}`, T0 + i * 1_000)),
  });
  const orphanRef = `T02O-${stamp}`;
  orphanTxRefs.add(orphanRef);
  await prisma.providerTransaction.create({ data: betRow(250, orphanRef, T0 + 250 * 1_000) });
  const refunds = () => prisma.providerTransaction.count({ where: { provider: CRYPTOGAME_PROVIDER, txRef: `orphan:${orphanRef}` } });
  const wmNow = async () => JSON.parse((await prisma.systemState.findUnique({ where: { key: ORPHAN_WATERMARK_KEY } }))?.value ?? 'null') as { at: string } | null;

  const r1 = await sweepOrphanBets({ graceMs: 60_000 });
  assert.ok(!r1.refunded.includes(orphanRef), '③ 第一轮不该轮到第 251 笔(每轮 200)—— 夹具没排在后面,用例证不了饿死');
  assert.ok(r1.confirmedTheirs >= 200, `③ 第一轮对方已知应 ≥200,实际 ${r1.confirmedTheirs}`);
  assert.equal((await wmNow())?.at, new Date(T0 + 199_000).toISOString(), '③ 第一轮之后水位应推到第 200 笔');
  const r2 = await sweepOrphanBets({ graceMs: 60_000 });
  assert.ok(r2.refunded.includes(orphanRef), '③ 第二轮没退到真孤儿 —— 「对方已知」的注又被重新选中了');
  assert.equal(await refunds(), 1);
  const r3 = await sweepOrphanBets({ graceMs: 60_000 });
  assert.ok(!r3.refunded.includes(orphanRef));
  assert.equal(await refunds(), 1, '③ 再跑一轮重复退款了');
  assert.equal(DEGRADED_OF['cryptogame-orphan-sweep'](r3), null, '③ 正常推进的一轮不许黄');
  ok('③孤儿:250 笔对方已知 + 1 笔真孤儿,第二轮退到、水位推进、第三轮不重复退、不黄');

  const failRef = `T02F-${stamp}`;
  failFinalState.add(failRef);
  const failBet = await prisma.providerTransaction.create({ data: betRow(300, failRef, T0 + 300 * 1_000) });
  const r4 = await sweepOrphanBets({ graceMs: 60_000 });
  assert.equal(r4.finalStateFailed, 1, `③ 查终态失败没计数(实际 ${r4.finalStateFailed})`);
  const retry4 = JSON.parse((await prisma.systemState.findUnique({ where: { key: ORPHAN_RETRY_KEY } }))?.value ?? '[]') as { id: string }[];
  assert.ok(retry4.some((e) => e.id === failBet.id), '③ 查失败的注没进重试名单');
  assert.match(DEGRADED_OF['cryptogame-orphan-sweep'](r4) ?? '', /查对方终态失败/, '③ 查终态失败没亮黄');
  failFinalState.delete(failRef);
  const r5 = await sweepOrphanBets({ graceMs: 60_000 });
  assert.equal(r5.finalStateFailed, 0);
  const retry5 = JSON.parse((await prisma.systemState.findUnique({ where: { key: ORPHAN_RETRY_KEY } }))?.value ?? '[]') as { id: string }[];
  assert.ok(!retry5.some((e) => e.id === failBet.id), '③ 下一轮查成了还挂在名单里');
  assert.equal(DEGRADED_OF['cryptogame-orphan-sweep'](r5), null, '③ 名单清掉之后还在黄');
  ok('③孤儿:查终态失败 → 计数 + 进名单 + 黄;下一轮查成 → 出名单、不黄');

  // ════ ④ 两家拉单按游标补拉 ════════════════════════════════════════════════════
  const cgY = shiftDayKey(settleDateOf(new Date()), -1);
  const cgOrders = () => prisma.providerBetOrder.count({ where: { tenantId: tenant.id, provider: CRYPTOGAME_PROVIDER } });
  const prunedOk = { deleted: 0, cutoff: 'x' };

  await setState(CG_ORDER_PULL_CURSOR_KEY, shiftDayKey(cgY, -5));
  cgWindows.length = 0;
  const c1 = await ingestYesterday();
  assert.deepEqual(c1.days, [-4, -3, -2, -1, 0].map((d) => shiftDayKey(cgY, d)), '④ cryptogame 游标停在 5 天前应补齐 5 天');
  assert.deepEqual(cgWindows, c1.days, '④ 对方被逐日各拉了一次');
  assert.equal(c1.stored, 5);
  assert.equal((await prisma.systemState.findUnique({ where: { key: CG_ORDER_PULL_CURSOR_KEY } }))?.value, cgY, '④ 游标没推到昨天');
  assert.equal(DEGRADED_OF['cryptogame-order-pull']({ ingest: c1, pruned: prunedOk }), null, '④ 补齐无缺口的一轮不许黄');
  const c2 = await ingestYesterday();
  assert.deepEqual(c2.days, [cgY], '④ 游标已在昨天时只重拉昨天');
  assert.equal(c2.stored, 0, '④ 重拉同一天长了第二行');
  assert.equal(await cgOrders(), 5);

  await setState(CG_ORDER_PULL_CURSOR_KEY, shiftDayKey(cgY, -10));
  const c3 = await ingestYesterday();
  assert.equal(c3.days.length, 7, '④ 游标停在 10 天前一轮应只补 7 天');
  assert.equal(c3.missedDayCount, 3);
  assert.equal(c3.missedFrom, shiftDayKey(cgY, -9));
  assert.equal(c3.missedTo, shiftDayKey(cgY, -7));
  assert.equal(c3.stored, 2, '④ 与上一轮重叠的日子重复落库了');
  const cgYellow = DEGRADED_OF['cryptogame-order-pull']({ ingest: c3, pruned: prunedOk }) ?? '';
  assert.match(cgYellow, /3 天超出补拉窗口/, '④ 超期没亮黄');
  assert.ok(cgYellow.includes(shiftDayKey(cgY, -9)) && cgYellow.includes(shiftDayKey(cgY, -7)), '④ 黄灯文案没说清缺哪几天');
  ok('④cryptogame:5 天前补齐 5 天、重拉不长行;10 天前补 7 天、超期 3 天黄灯带日期');

  cgExtraItems = [
    { transactionId: `T02U-${stamp}`, type: 'BET', amount: '1.00', status: 'CONFIRMED', playerId: 'no-such-player', gameCode: 'sanguo', roundId: 'RU' },
    { type: 'BET', amount: '1.00', status: 'CONFIRMED', playerId: user.id, gameCode: 'sanguo', roundId: 'RM' },
  ];
  const c4 = await ingestYesterday();
  cgExtraItems = [];
  assert.equal(c4.unknownPlayer, 1);
  assert.equal(c4.malformed, 1);
  const cgYellow4 = DEGRADED_OF['cryptogame-order-pull']({ ingest: c4, pruned: prunedOk }) ?? '';
  assert.match(cgYellow4, /查无此人/, '④ 认不出玩家没亮黄');
  assert.match(cgYellow4, /缺交易号/, '④ 格式坏丢弃没亮黄');
  ok('④cryptogame:认不出玩家 / 格式坏丢弃 → 黄');

  const ehY = ehDateKeyUtc(new Date(Date.now() - 86_400_000));
  await setState(EH_BETDATA_PULL_CURSOR_KEY, shiftDayKey(ehY, -5));
  ehDays.length = 0;
  const e1 = await ingestEhYesterday();
  assert.deepEqual(e1.days, [-4, -3, -2, -1, 0].map((d) => shiftDayKey(ehY, d)), '④ EliteHubz 游标停在 5 天前应补齐 5 天');
  assert.deepEqual(ehDays, e1.days);
  assert.equal(e1.stored, 5, '④ 文档原样的「日/月/年」日期没被认出来,局被丢了');
  assert.equal(e1.unparsedDates, 0);
  assert.deepEqual(ehWindows[0], {
    start: `${e1.days[0]}T00:00:00.000+00:00`, end: `${shiftDayKey(e1.days[0], 1)}T00:00:00.000+00:00`,
  }, '④ K-06:请求时间窗不是「当天零点到次日零点、带时区」');
  const ehRows = await prisma.providerBetOrder.findMany({
    where: { tenantId: tenant.id, provider: ELITEHUBZ_PROVIDER }, select: { orderId: true, settleDate: true },
  });
  for (const r of ehRows) {
    assert.equal(r.settleDate.toISOString().slice(0, 10), r.orderId.slice(-10), `④ K-07:${r.orderId} 归日错了(月日对调?)`);
  }
  assert.equal(DEGRADED_OF['elitehubz-betdata-pull']({
    ingest: e1, pruned: prunedOk, reconcile: { red: 0, theirsOnly: 0, amountDiff: 0, uncheckedDays: 2, lookbackDays: 3 },
  }), null, '④ 近几天未核对不许黄');
  await setState(EH_BETDATA_PULL_CURSOR_KEY, shiftDayKey(ehY, -10));
  const e2 = await ingestEhYesterday();
  assert.equal(e2.days.length, 7);
  assert.equal(e2.missedDayCount, 3);
  assert.equal(e2.stored, 2, '④ EliteHubz 与上一轮重叠的日子长了第二行');
  const ehYellow = DEGRADED_OF['elitehubz-betdata-pull']({ ingest: e2, pruned: prunedOk, reconcile: { red: 0 } }) ?? '';
  assert.match(ehYellow, /3 天超出补拉窗口/);
  assert.ok(ehYellow.includes(shiftDayKey(ehY, -9)), '④ EliteHubz 黄灯文案没说清缺哪几天');
  ok('④EliteHubz:5 天前补齐 5 天且近几天未核对不黄;10 天前补 7 天、超期 3 天黄灯带日期、重叠不长行');

  ehBadDate = true;
  const e3 = await ingestEhYesterday();
  ehBadDate = false;
  assert.equal(e3.unparsedDates, 1, `④ K-07:认不出的日期没计数(实际 ${e3.unparsedDates})`);
  assert.match(DEGRADED_OF['elitehubz-betdata-pull']({ ingest: e3, pruned: prunedOk, reconcile: { red: 0 } }) ?? '',
    /注单日期\(Date \/ SettleDate\)认不出格式/, '④ K-07:认不出的日期没亮黄');
  ok('④EliteHubz:请求时间窗带时区跨到次日零点;文档原样「日/月/年」日期逐日归对;认不出的日期计数并亮黄');

  // ════ ⑤ 月单拉取失败 → 黄 ══════════════════════════════════════════════════════
  const today = settleDateOf(new Date());
  const periods = [today.slice(0, 7), shiftDayKey(`${today.slice(0, 7)}-01`, -1).slice(0, 7)];
  const finalized = await prisma.providerSettlement.count({
    where: { provider: CRYPTOGAME_PROVIDER, period: { in: periods }, status: { not: 'DRAFT' } },
  });
  assert.ok(finalized < periods.length, '⑤ 前置:这两个月的月单都已定版,拉取根本不会发生 —— 夹具不足,不是通过');
  const m = await sweepSettlementPeriods(new Date());
  assert.equal(m.failed, periods.length - finalized, `⑤ 月单拉不到没计数(实际 ${m.failed})`);
  assert.match(m.firstError ?? '', /mock 月单拉不到/);
  const dailyYellow = DEGRADED_OF['cryptogame-daily-statement']({
    scanned: 7, pulled: 7, diff: 0, unresolvable: 0, failed: 0, periodsPulled: m.pulled, periodsFailed: m.failed, periodsFirstError: m.firstError,
  });
  assert.match(dailyYellow ?? '', /月度结算单没拉到/, '⑤ 月单失败没亮黄');
  ok('⑤月单拉取失败 → 计数 + 日对账那一行黄');

  console.log(`\n✅ 三方游戏平台侧运维 E2E 全绿(${n} 组断言)`);
}

runE2E(main, TAG);
