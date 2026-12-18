// 推广返佣 / 返水开关「关闭期间不补结」· 服务层 E2E(betting_test 专用)。
// PRD `docs/prd/2026-09-17-switch-off-no-backfill.md` §4。缘起:关卡验收「推广返佣改造」R-1。
//
// ── 这里验的,纯层单测与源码守卫都证明不了 ────────────────────────────────────
// 单测证明「切段 / 补哪几天算得对」,守卫证明「接在两个结算方上」。只有真跑一遍才能证明
// **库里那几行、账上那几笔**真的不含关闭时段,而开着的日子一分不少:
//   ① 存量复现(R-1 原场景):开关关着、没有记录,昨天下注 → 打开 → 结算 → 推广 0、返水 0;
//      打开时写入口记下「此刻之前一律关着」;
//   ② 一天里关 10:00–15:00:只算开着那两段的投注(推广与返水各一条);
//   ③ 整天关着的三天:一行不写(推广与返水各一条);
//   ④ 关之前开着、还没结的那天:补结窗跳过全关日,照结(推广与返水各一条);
//   ⑤ 返水「今日已打」= 次日结出的营业额,且不含关闭时段;
//   ⑥ 写入口:开 → 关追加「还关着」;调用方塞进来的记录被覆盖回去;
//   ⑦ 记录损坏:两个结算入口都抛(服务状况页记租户失败),「今日已打」返回 failed 而不是 0。
//
// 反复跑安全:固定 slug 的专属租户与专属假供应商,开头清一次,收尾走 runE2E(成功与异常两条出口)。
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig, tenantTzOffsetMin } from '../src/lib/tenant';
import { _clearVenueCacheForTest, venueOfGame } from '../src/lib/venues';
import { _clearCatalogCacheForTest } from '../src/lib/catalogCache';
import { rebateDateKey, rebatePrevDateKey, rebateDayWindowUtc } from '../src/lib/rebate';
import { settleReferralDaily } from '../src/lib/referralDaily';
import { settleDailyRebate, todayDailyVenueTurnover } from '../src/lib/rebateAccrual';
import { autoVenueKey } from '../src/lib/autoVenueSpec';
import { seedRebateVenue } from './e2eFixture';
import { runE2E, trackTenant, onCleanup, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

const SLUG_STOCK = 'e2e-switch-off-stock';
const SLUG_SPLIT = 'e2e-switch-off-split';
const PROVIDER = 'e2e-switchoff';
const VENDOR = 'SWO';
const GAME = `${PROVIDER}:eg1`;
const H = 3_600_000;

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function need(cond: boolean, why: string): void {
  if (!cond) throw new Error(`夹具不足:${why}`);
}

async function cleanup() {
  for (const slug of [SLUG_STOCK, SLUG_SPLIT]) {
    const t = await prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
    if (t) await purgeTenants([t.id]);
  }
  await prisma.providerTransaction.deleteMany({ where: { provider: PROVIDER } });
  await prisma.providerGame.deleteMany({ where: { provider: PROVIDER } });
  _clearVenueCacheForTest();
  _clearCatalogCacheForTest();
}

let seq = 0;
async function bet(tenantId: string, userId: string, cents: bigint, at: Date) {
  await prisma.providerTransaction.create({
    data: { provider: PROVIDER, tenantId, userId, type: 'BET', gameCode: GAME, txRef: `${PROVIDER}-${++seq}`, amount: cents, currency: 'USD', createdAt: at },
  });
}

/** 推广一级 1%、没有充值门槛;返水该场馆日结 1%、不封顶。起算时刻放在 20 天前。 */
function rulesConfig(venueKey: string, enabled: boolean) {
  return {
    loyalty: {
      referralEnabled: enabled, referralRateLevels: 1, referralRateByCategory: { egame: [10_000] },
      referralMinDepositCents: 0, referralMinTurnoverCents: 0,
      referralTurnoverSince: new Date(Date.now() - 20 * 24 * H).toISOString(),
    },
    rebate: { enabled, mode: 'matrix', matrix: { [venueKey]: { '0': 100 } }, settleMode: { [venueKey]: 'daily' }, dailyCapByLevel: [0] },
  };
}

async function mkTenant(slug: string, config: Record<string, unknown>) {
  const t = await prisma.tenant.create({ data: { slug, name: `开关不补结 E2E · ${slug}`, config: config as object } });
  trackTenant(t.id);
  const k = await seedRebateVenue(t.id, { categoryKey: 'egame', vendorKey: VENDOR });
  need(k === autoVenueKey(VENDOR, 'egame'), '场馆 key 与夹具假设不一致');
  _clearVenueCacheForTest();
  need((await venueOfGame(t.id, GAME, 'provider'))?.key === k, `${slug}:游戏归不到场馆 —— 后面全是空转`);
  const P = await prisma.user.create({ data: { tenantId: t.id, username: `${slug}-p`, passwordHash: 'x'.repeat(60) } });
  const R = await prisma.user.create({ data: { tenantId: t.id, username: `${slug}-r`, passwordHash: 'x'.repeat(60), referredById: P.id } });
  return { t, k, P, R };
}

const refRows = (tenantId: string, dateKey: string) =>
  prisma.referralDailyEarning.findMany({ where: { tenantId, dateKey } });
type LogShape = { switchOffLog?: { referral: Array<{ from: string | null; to: string | null }>; rebate: Array<{ from: string | null; to: string | null }> } };
const logOf = async (tenantId: string) => ((await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).config as LogShape).switchOffLog;
const rebRows = (tenantId: string, dateKey: string) =>
  prisma.rebateSettlement.findMany({ where: { tenantId, dateKey } });

async function main() {
  await cleanup();
  onCleanup('假供应商目录与注单', async () => {
    await prisma.providerTransaction.deleteMany({ where: { provider: PROVIDER } });
    await prisma.providerGame.deleteMany({ where: { provider: PROVIDER } });
  });
  await prisma.providerGame.create({
    data: { provider: PROVIDER, externalCode: 'eg1', code: GAME, name: 'E2E 开关不补结', category: 'egame', vendorCode: VENDOR, vendorName: `E2E ${VENDOR}` },
  });
  _clearCatalogCacheForTest();

  // ── ① 存量复现(R-1 原场景)+ ⑥ 写入口 ─────────────────────────────────────
  {
    const { t, R } = await mkTenant(SLUG_STOCK, rulesConfig(autoVenueKey(VENDOR, 'egame'), false));
    const tz = tenantTzOffsetMin(t);
    const y = rebatePrevDateKey(rebateDateKey(new Date(), tz));
    await bet(t.id, R.id, 100_000n, new Date(rebateDayWindowUtc(y, tz)[0].getTime() + 3 * H));

    const before = new Date();
    await updateTenantConfig(t.id, (cfg) => {
      (cfg.loyalty as Record<string, unknown>).referralEnabled = true;
      (cfg.rebate as Record<string, unknown>).enabled = true;
    });
    const log = { switchOffLog: await logOf(t.id) };
    const refLog = log.switchOffLog?.referral;
    check('① 打开时写入口记下「此刻之前一律关着」(推广)',
      Array.isArray(refLog) && refLog.length === 1 && refLog[0].from === null && Date.parse(refLog[0].to ?? '') >= before.getTime(), JSON.stringify(refLog));
    check('① 打开时写入口记下「此刻之前一律关着」(返水)',
      Array.isArray(log.switchOffLog?.rebate) && log.switchOffLog.rebate.length === 1 && log.switchOffLog.rebate[0].from === null, JSON.stringify(log.switchOffLog?.rebate));

    const ref = await settleReferralDaily(t.id, new Date());
    check('① 🔴 R-1:关闭期间的下注,重新打开后推广不补结(改前入账 $10)', ref.creditedCents === 0n && (await refRows(t.id, y)).length === 0, `入账 ${ref.creditedCents}`);
    const reb = await settleDailyRebate(t.id, new Date());
    check('① 🔴 R-1 同形:关闭期间的下注,重新打开后返水日结不补(改前计提 $10)', reb.creditedCents === 0n && (await rebRows(t.id, y)).length === 0, `计提 ${reb.creditedCents}`);

    // ⑥ 开 → 关 追加「还关着」;调用方塞进来的记录作废
    await updateTenantConfig(t.id, (cfg) => { (cfg.loyalty as Record<string, unknown>).referralEnabled = false; });
    const log2 = await logOf(t.id);
    check('⑥ 开 → 关:推广追加一条「还关着」,返水那条不动',
      !!log2 && log2.referral.length === 2 && log2.referral[1].to === null && typeof log2.referral[1].from === 'string' && log2.rebate.length === 1, JSON.stringify(log2));
    await updateTenantConfig(t.id, (cfg) => { cfg.switchOffLog = { referral: [], rebate: [] }; });
    const log3 = await logOf(t.id);
    check('⑥ 调用方整包塞进来的记录被覆盖回去(一次保存冲不掉历史)', JSON.stringify(log3) === JSON.stringify(log2), JSON.stringify(log3));
  }

  // ── ②③④⑤ 按时段切 · 全关日不占名额 · 关之前开着的日子不丢 ───────────────────
  {
    const tz0 = 480;
    const today = rebateDateKey(new Date(), tz0);
    const D1 = rebatePrevDateKey(today);
    const D2 = rebatePrevDateKey(D1);
    const D3 = rebatePrevDateKey(D2);
    const D4 = rebatePrevDateKey(D3);
    const D5 = rebatePrevDateKey(D4);
    const start = (k: string) => rebateDayWindowUtc(k, tz0)[0];
    const at = (k: string, h: number) => new Date(start(k).getTime() + h * H);
    // 先建租户拿场馆 key,再把带记录的完整配置一次写进去(记录只能由写入口追加「此刻」,过去的时段只能这样造)。
    const { t, k, P, R } = await mkTenant(SLUG_SPLIT, {});
    need(tenantTzOffsetMin(t) === tz0, '夹具假设租户时区 UTC+8');
    const log = {
      referral: [
        { from: start(D4).toISOString(), to: start(D1).toISOString() },  // D4、D3、D2 整天关着
        { from: at(D1, 10).toISOString(), to: at(D1, 15).toISOString() }, // D1 关 10:00–15:00
      ],
      rebate: [
        { from: start(D4).toISOString(), to: start(D1).toISOString() },
        { from: at(D1, 10).toISOString(), to: at(D1, 15).toISOString() },
      ],
    };
    await prisma.tenant.update({ where: { id: t.id }, data: { config: { ...rulesConfig(k, true), switchOffLog: log } } });

    await bet(t.id, R.id, 100_000n, at(D1, 9));   // 开着
    await bet(t.id, R.id, 100_000n, at(D1, 12));  // 关着
    await bet(t.id, R.id, 100_000n, at(D1, 16));  // 开着
    for (const d of [D2, D3, D4]) await bet(t.id, R.id, 100_000n, at(d, 12)); // 整天关着
    await bet(t.id, R.id, 50_000n, at(D5, 12));   // 关之前开着

    // ⑤ 「今日已打」(把 D1 当今天看):不含关闭时段
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });
    const live = await todayDailyVenueTurnover(tenant, R.id, at(D1, 20));
    const liveD1 = live.status === 'ok' ? live.byVenue.get(k) : undefined;
    check('⑤ 返水「今日已打」只算开着的时段($2,000,不含 12:00 那一注)', liveD1 === 200_000n, `${live.status} ${liveD1}`);

    const ref = await settleReferralDaily(t.id, new Date());
    const reb = await settleDailyRebate(t.id, new Date());

    const r1 = await refRows(t.id, D1);
    check('② 推广:D1 只算开着的两段 → 有效投注 $2,000、佣金 $20',
      r1.length === 1 && r1[0].turnoverCents === 200_000n && r1[0].amountCents === 2_000n, JSON.stringify(r1.map((x) => [String(x.turnoverCents), String(x.amountCents)])));
    const b1 = await rebRows(t.id, D1);
    check('② 返水:D1 只算开着的两段 → 营业额 $2,000、返水 $20',
      b1.length === 1 && b1[0].turnoverCents === 200_000n && b1[0].rebateCents === 2_000n, JSON.stringify(b1.map((x) => [String(x.turnoverCents), String(x.rebateCents)])));
    check('⑤ 返水「今日已打」= 次日结出的营业额', b1[0]?.turnoverCents === liveD1, `${liveD1} / ${b1[0]?.turnoverCents}`);

    const refOff = (await Promise.all([D2, D3, D4].map((d) => refRows(t.id, d)))).flat();
    check('③ 推广:整天关着的三天一行不写', refOff.length === 0, `${refOff.length} 行`);
    const rebOff = (await Promise.all([D2, D3, D4].map((d) => rebRows(t.id, d)))).flat();
    check('③ 返水:整天关着的三天一行不写', rebOff.length === 0, `${rebOff.length} 行`);

    const r5 = await refRows(t.id, D5);
    check('④ 推广:关之前开着的那天照结(补结窗跳过全关日,不占名额)→ $5',
      r5.length === 1 && r5[0].amountCents === 500n, JSON.stringify(r5.map((x) => String(x.amountCents))));
    const b5 = await rebRows(t.id, D5);
    check('④ 返水:关之前开着的那天照结 → $5', b5.length === 1 && b5[0].rebateCents === 500n, JSON.stringify(b5.map((x) => String(x.rebateCents))));

    check('②④ 推广入账合计 = $25(一分不多一分不少)', ref.creditedCents === 2_500n, String(ref.creditedCents));
    check('②④ 返水计提合计 = $25', reb.creditedCents === 2_500n, String(reb.creditedCents));
    const journals = await prisma.journalEntry.findMany({ where: { tenantId: t.id }, include: { postings: true } });
    check('② 推广凭证借贷相抵', journals.length === 2 && journals.every((j) => j.postings.reduce((s, p) => s + p.amount, 0n) === 0n), String(journals.length));
    void P;

    // ⑦ 记录损坏:不猜
    await prisma.tenant.update({ where: { id: t.id }, data: { config: { ...rulesConfig(k, true), switchOffLog: { referral: 'x', rebate: [{ from: 'bad', to: null }] } } } });
    let refThrew = '';
    try { await settleReferralDaily(t.id, new Date()); } catch (e) { refThrew = (e as Error).message; }
    check('⑦ 推广记录损坏 → 结算抛出(服务状况页记租户失败),不当成「一直开着」', /开关关闭记录损坏/.test(refThrew), refThrew);
    let rebThrew = '';
    try { await settleDailyRebate(t.id, new Date()); } catch (e) { rebThrew = (e as Error).message; }
    check('⑦ 返水记录损坏 → 结算抛出', /开关关闭记录损坏/.test(rebThrew), rebThrew);
    const broken = await todayDailyVenueTurnover(await prisma.tenant.findUniqueOrThrow({ where: { id: t.id } }), R.id, new Date());
    check('⑦ 返水记录损坏 →「今日已打」返回 failed,不显示 0', broken.status === 'failed', broken.status);
  }

  assert.equal(failed, 0, '有用例失败,见上面的 ✗');
  console.log('开关关闭期间不补结 E2E 全部通过');
}

runE2E(main, '开关关闭期间不补结 E2E');
