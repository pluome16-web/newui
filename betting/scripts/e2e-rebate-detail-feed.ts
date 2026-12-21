// 返水明细**游标分页**服务层 E2E(betting_test 专用)。
// PRD `docs/prd/2026-09-12-rebate-detail-page.md` §8。
//
// ── 这里验的,单测与实机都证明不了 ─────────────────────────────────────────
// 纯层单测(`test/rebateDetailSpec.test.ts`)能证明归属日 / 分组 / 完整天 / 游标编解码,
// 但它**不碰数据库**;实机能证明"滑起来是对的",但那是人滑了几下。
// 只有真的逐页拉完一整份历史,才能证明这三件事:
//   ① **不漏行、不重复行** —— 逐页拉到底,条数与总额必须**逐分**等于造进去的;
//      漏一页的形态是玩家少看到一段历史,而每一页单看都对;
//   ② **日结行归到它结算的那一天**(到账时刻在第二天甚至第四天)—— 含调度停摆后补结的那种;
//   ③ **筛一个很久没玩的场馆时,空窗要自己续完** —— 一次调用内部跨过好几个 30 天窗口。
//      这一条是本单最容易静默的:不续的话返回 0 行 + 还有更多,而屏幕上与"到底了"一模一样。
//
// 反复跑安全:自带专属租户(固定 slug),开头与结尾各清一次;收尾挂在「跑完」而不是「跑绿」上。
//
// ⚠️ **日期全部从同一个锚日派生,锚日相对此刻** —— 本夹具里有「到账比归属日晚 3 天」这种
//    互相有约束的关系,所以每个时刻都是「锚日 + 第几天 + 几点几分」,按天数加减,不按「年月日」拼:
//    跨月 / 月末不会拆散它们(纪律:时钟维度那一行)。
//    原来锚日写死在 2026-07(注释写着「固定年月,不看今天」),但**产品取数看的是真实此刻**:
//    筛场馆时首批只从「此刻」往前开 3 个 30 天窗口(`src/lib/rebateDetailFeed.ts` 筛选态那段 ·
//    `REBATE_WINDOW_DAYS` × `REBATE_WINDOW_HOPS`),于是 07-22 那条日结 + 90 天 = 2026-10-20 17:05Z 起
//    ①‴ / ④ 只拉首批的断言就拿不到行,红在对的产品上(X5 分诊
//    `docs/campaigns/2026-12-19-new-ui-v2/verify/X5/triage.md` §2)。断言一条没改,只挪了锚日。
import { prisma } from '../src/lib/prisma';
import { rebateDetailFeed, rebateVenueChips, resolveRebateVenueKey, rebateDayTotal } from '../src/lib/rebateDetailFeed';
import { decodeRebateCursor, groupRebateByDay, rebateDayOf, REBATE_PAGE_SIZE, type RebateDetailRow } from '../src/lib/rebateDetailSpec';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();


const SLUG = 'e2e-rbdetail';
const TZ = 480;
let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) failed = 1;
};

const DAY_MS = 86_400_000;
/**
 * 夹具「第 1 天」= 站点墙钟(UTC+8)今天往前 `ANCHOR_BACK_DAYS` 天(以天序号计,UTC 纪元起第几天)。
 * 65 天是按产品窗口挑的,三个约束同时成立:
 *  · 最新那条(第 30 天 23:00)离此刻 ≥ 35 天 —— 筛场馆的第一个 30 天窗口是空的,③ / ④ 仍要「跨过空窗」;
 *  · 两条 slots 日结(第 23 天 01:05、第 30 天 00:40)离此刻 < 60 天 —— 都落在首批 90 天内的第二个窗口,
 *    ①‴ / ④ 只拉首批就该拿到;
 *  · 冷门场馆那条(第 1 天 15:00)离此刻约 64 天 —— 落在首批第三个窗口里,一次调用内部要连跨两个空窗。
 * 下文注释与断言文案里的「07-dd」沿用旧写法,读作「第 dd 天」。
 */
const ANCHOR_BACK_DAYS = 65;
const DAY1 = Math.floor((Date.now() + TZ * 60_000) / DAY_MS) - ANCHOR_BACK_DAYS;
/** 站点墙钟(UTC+8)夹具第 `d` 天的 `h:m`。 */
const at = (d: number, h: number, m = 0) => new Date((DAY1 + d - 1) * DAY_MS + ((h * 60 + m) - TZ) * 60_000);
/** 夹具第 `d` 天的日期键(站点日历日 `YYYY-MM-DD`)。 */
const dk = (d: number) => new Date((DAY1 + d - 1) * DAY_MS).toISOString().slice(0, 10);

async function cleanup() {
  const t = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  if (!t) return;
  // **投递行要跟着事件行一起删**(2026-08-25 实撞,`test/schedulerSplit.test.ts` 钉着):
  // 留下的孤儿投递行会占住 `dispatchPendingBatch` 的队头(take 200,老的先跑),
  // 把别的 E2E 自己的投递行饿在队尾 —— 那边的断言会拿到空数组,而失败指向一个无关的子系统。
  const evIds = (await prisma.analyticsEvent.findMany({ where: { tenantId: t.id }, select: { id: true } })).map((e) => e.id);
  if (evIds.length) await prisma.eventDispatch.deleteMany({ where: { eventId: { in: evIds } } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId: t.id } });
  await prisma.rebateSettlement.deleteMany({ where: { tenantId: t.id } });
  await prisma.rebateVenue.deleteMany({ where: { tenantId: t.id } });
  await prisma.user.deleteMany({ where: { tenantId: t.id } });
  await prisma.tenant.delete({ where: { id: t.id } });
}

type Ev = { at: Date; gk: string; gn: string; mode: 'realtime' | 'daily'; cents: number; dateKey?: string; game?: string };

async function main() {
  await cleanup();
  const tenant = await prisma.tenant.create({
    data: { slug: SLUG, name: 'E2E 返水明细', status: 'ACTIVE', defaultCurrency: 'USD', config: {} },
  });
  const user = await prisma.user.create({
    data: { tenantId: tenant.id, username: 'e2e-rbdetail', passwordHash: 'x', vipLevel: 1 },
  });
  const scope = { tenantId: tenant.id, userId: user.id };

  const evs: Ev[] = [];
  // 单天 200 条 —— **超过一批(40)**,这条路径否则零覆盖
  for (let i = 0; i < 200; i++) evs.push({ at: at(30, 23, -i), gk: 'rt:crash', gn: 'crash', mode: 'realtime', cents: 250, game: 'crash' });
  // 另外 7 天各 30 条
  for (const d of [29, 28, 27, 26, 25, 24, 23]) {
    for (let i = 0; i < 30; i++) evs.push({ at: at(d, 20, -i * 2), gk: 'rt:crash', gn: 'crash', mode: 'realtime', cents: 180, game: 'crash' });
  }
  // 日结行:归 07-29,**到账 07-30 凌晨**
  evs.push({ at: at(30, 0, 40), gk: 'dy:slots', gn: '老虎机', mode: 'daily', cents: 9000, dateKey: dk(29) });
  // **补结**的日结行:归 07-20,到账 07-23(调度停摆后恢复)
  evs.push({ at: at(23, 1, 5), gk: 'dy:slots', gn: '老虎机', mode: 'daily', cents: 7500, dateKey: dk(20) });
  // 冷门场馆:只在 07-01 玩过一次 —— 筛它要跨过好几个空窗
  evs.push({ at: at(1, 15), gk: 'rt:oldvenue', gn: '骰宝', mode: 'realtime', cents: 500, game: 'dice' });

  await prisma.analyticsEvent.createMany({
    data: evs.map((e) => ({
      tenantId: tenant.id, userId: user.id, type: 'rebate.settled', version: 1, occurredAt: e.at,
      payload: {
        groupKey: e.gk, groupName: e.gn, mode: e.mode, rateBps: 500,
        turnoverCents: String(e.cents * 20), rebateCents: String(e.cents),
        ...(e.dateKey ? { dateKey: e.dateKey } : {}), ...(e.game ? { gameCode: e.game } : {}),
      },
    })),
  });
  // 胶囊清单的来源(每天每场馆一行)
  const settle = new Map<string, { gk: string; gn: string; day: string; cents: bigint }>();
  for (const e of evs) {
    const day = e.dateKey ?? new Date(e.at.getTime() + TZ * 60_000).toISOString().slice(0, 10);
    const k = `${day}|${e.gk}`;
    const cur = settle.get(k) ?? { gk: e.gk, gn: e.gn, day, cents: 0n };
    cur.cents += BigInt(e.cents);
    settle.set(k, cur);
  }
  await prisma.rebateSettlement.createMany({
    data: [...settle.values()].map((v) => ({
      tenantId: tenant.id, userId: user.id, dateKey: v.day, groupKey: v.gk, groupName: v.gn,
      mode: v.gk.startsWith('dy:') ? 'daily' : 'realtime',
      turnoverCents: v.cents * 20n, rebateCents: v.cents, claimedCents: 0n,
    })),
  });

  const wantCount = evs.length;
  const wantCents = evs.reduce((a, e) => a + BigInt(e.cents), 0n);
  console.log(`\n夹具:${wantCount} 条事件 / 合计 ${wantCents} 分 / ${new Set([...settle.values()].map((v) => v.day)).size} 天`);

  // ── ① 逐页拉到底:条数与总额逐分相等,且没有一条重复 ────────────────────────
  console.log('\n① 逐页拉完整份历史');
  const seen: string[] = [];
  let cents = 0n;
  let cursor: string | null = null;
  let pages = 0;
  for (;;) {
    const feed = await rebateDetailFeed({ ...scope, cursor: decodeRebateCursor(cursor), venueKey: null });
    pages++;
    for (const r of feed.rows) { seen.push(`${r.at}|${r.groupKey}|${r.rebateCents}`); cents += BigInt(r.rebateCents); }
    if (pages === 1) {
      check('首批恰好一页(40 条)', feed.rows.length === REBATE_PAGE_SIZE, `实得 ${feed.rows.length}`);
      check('首批带场馆胶囊清单', (feed.venues?.length ?? 0) === 3, `实得 ${feed.venues?.length}`);
    } else {
      check(`第 ${pages} 批不带胶囊清单(只有首批给)`, feed.venues === undefined);
    }
    if (!feed.hasMore || !feed.nextCursor) break;
    cursor = feed.nextCursor;
    if (pages > 40) { check('分页没有收敛(疑似游标不前进)', false); break; }
  }
  check('**条数**等于造进去的(漏一页 = 玩家少看一段历史)', seen.length === wantCount, `拉到 ${seen.length},应为 ${wantCount}`);
  check('**总额**逐分等于造进去的', cents === wantCents, `拉到 ${cents},应为 ${wantCents}`);
  check('没有重复行(游标不许回头)', new Set(seen).size === seen.length, `去重后 ${new Set(seen).size} / 共 ${seen.length}`);

  // ── ①′ 最新那一天的合计是**那一整天的真值**,不是「首批之和」(2026-09-12,PO 定)────
  // 这条修的是玩家会直接看错数的形态:07-30 那天造了 200 笔 × $2.50 = $500,
  // 而首批只有 40 笔($100)。只按已加载行求和的话,玩家第一眼看到的今日返水偏小 80%。
  console.log('\n①′ 最新那一天的完整合计');
  const first = await rebateDetailFeed({ ...scope, cursor: null, venueKey: null });
  const firstSum = first.rows.reduce((a, r) => a + BigInt(r.rebateCents), 0n);
  check('首批本身只有一页的量(前置断言:否则下面那条比较没有意义)',
    first.rows.length === REBATE_PAGE_SIZE && firstSum === 10000n, `${first.rows.length} 行 / ${firstSum} 分`);
  check('首批带 dayTotals', !!first.dayTotals, JSON.stringify(first.dayTotals));
  check('**那一天给的是真值 50000 分,不是首批之和 10000 分**',
    first.dayTotals?.[dk(30)] === '50000', `实得 ${first.dayTotals?.[dk(30)]}`);
  check('只给最新那一天(其余天的行全在手,求和就是真值)',
    Object.keys(first.dayTotals ?? {}).length === 1, Object.keys(first.dayTotals ?? {}).join(','));

  const second = await rebateDetailFeed({ ...scope, cursor: decodeRebateCursor(first.nextCursor), venueKey: null });
  check('后续批次**不再**带 dayTotals(白花一次查询)', second.dayTotals === undefined);

  // ── ①″ 口径恒等:那一天加载完之后,合计必须等于各行之和 ───────────────────────
  // 这条是「用事件表而不是计提表」那个选择的**唯一机器载体**:冲正会减计提表、
  // 而明细里那一行还在 —— 拿计提表当合计的话,玩家拿计算器一加就对不上。
  console.log('\n①″ 合计与各行之和恒等');
  const day3030 = await rebateDayTotal({ ...scope, day: dk(30), tzOffsetMin: TZ, venueKey: null });
  const rows3030 = (await (async () => {
    const acc: RebateDetailRow[] = [];
    let c: string | null = null;
    for (;;) {
      const f = await rebateDetailFeed({ ...scope, cursor: decodeRebateCursor(c), venueKey: null });
      acc.push(...f.rows);
      if (!f.hasMore || !f.nextCursor) return acc;
      c = f.nextCursor;
    }
  })()).filter((r) => rebateDayOf(r, TZ) === dk(30));
  check('07-30:合计 = 那一天各行之和(逐分)',
    day3030 === rows3030.reduce((a, r) => a + BigInt(r.rebateCents), 0n) && day3030 === 50000n,
    `合计 ${day3030} / 各行 ${rows3030.reduce((a, r) => a + BigInt(r.rebateCents), 0n)}`);
  // 07-29 那天含一条**到账在 07-30 凌晨**的日结行 —— 两段 OR 都要命中才算对
  const day2929 = await rebateDayTotal({ ...scope, day: dk(29), tzOffsetMin: TZ, venueKey: null });
  check('07-29:含那条「07-30 凌晨才到账」的日结($54 实时 + $90 日结)', day2929 === 5400n + 9000n, `实得 ${day2929}`);
  // 补结的那天:到账晚 3 天,`occurredAt >= 那天零点` 那一段必须够宽
  const day2020 = await rebateDayTotal({ ...scope, day: dk(20), tzOffsetMin: TZ, venueKey: null });
  check('07-20:补结的日结行(到账晚 3 天)算得进去', day2020 === 7500n, `实得 ${day2020}`);
  // 别的天的日结行到账落在这一天时,不许被算进来(精确按归属日过滤那一句)
  const day2323 = await rebateDayTotal({ ...scope, day: dk(23), tzOffsetMin: TZ, venueKey: null });
  check('07-23:只有那天自己的实时行($54),不含到账落在这天的 07-20 日结', day2323 === 5400n, `实得 ${day2323}`);

  // ── ①‴ 按场馆筛时,合计也要按场馆 ────────────────────────────────────────────
  console.log('\n①‴ 合计跟着场馆筛选走');
  const crashOnly = await rebateDayTotal({ ...scope, day: dk(29), tzOffsetMin: TZ, venueKey: 'crash' });
  check('只看 crash:07-29 只剩实时那 $54(日结那 $90 是 slots 的)', crashOnly === 5400n, `实得 ${crashOnly}`);
  const feedSlots = await rebateDetailFeed({ ...scope, cursor: null, venueKey: 'slots' });
  check('筛 slots 时 dayTotals 只含 slots 的钱',
    feedSlots.dayTotals?.[dk(29)] === '9000', JSON.stringify(feedSlots.dayTotals));

  // ── ② 日结行归到它结算的那一天,不是到账那天 ──────────────────────────────
  console.log('\n② 日结行的归属');
  const all = await rebateDetailFeed({ ...scope, cursor: null, venueKey: null });
  void all;
  const rows = await (async () => {
    const acc: Awaited<ReturnType<typeof rebateDetailFeed>>['rows'] = [];
    let c: string | null = null;
    for (;;) {
      const f = await rebateDetailFeed({ ...scope, cursor: decodeRebateCursor(c), venueKey: null });
      acc.push(...f.rows);
      if (!f.hasMore || !f.nextCursor) return acc;
      c = f.nextCursor;
    }
  })();
  const days = groupRebateByDay(rows, TZ);
  const dayOf = (k: string) => days.find((d) => d.day === k);
  check('07-29 的汇总含那条「07-30 凌晨才到账」的日结($54 实时 + $90 日结)',
    dayOf(dk(29))?.totalCents === 5400n + 9000n, `实得 ${dayOf(dk(29))?.totalCents}`);
  check('07-30 的汇总**不含**那条日结(200 × 250)',
    dayOf(dk(30))?.totalCents === 50000n, `实得 ${dayOf(dk(30))?.totalCents}`);
  check('**补结**的日结行归到 07-20(到账晚 3 天)', dayOf(dk(20))?.totalCents === 7500n, `实得 ${dayOf(dk(20))?.totalCents}`);
  const late = rows.find((r) => r.dateKey === dk(20));
  check('补结行的归属日由 dateKey 决定,不是到账时刻',
    !!late && rebateDayOf(late, TZ) === dk(20) && late.at.slice(0, 10) === dk(22),
    `归 ${late && rebateDayOf(late, TZ)} / 到账 ${late?.at}`);

  // ── ③ 筛一个很久没玩的场馆:空窗要自己续完 ────────────────────────────────
  console.log('\n③ 冷门场馆(只在 07-01 玩过一次)');
  const chips = await rebateVenueChips(tenant.id, user.id);
  check('胶囊清单含那个冷门场馆(从「最近 N 条」里长出来的清单会漏掉它)',
    chips.some((c) => c.key === 'oldvenue'), chips.map((c) => c.key).join(','));
  const vk = await resolveRebateVenueKey(tenant.id, user.id, 'oldvenue');
  check('`venue` 校验放行真实场馆', vk === 'oldvenue');
  check('`venue` 校验挡掉不存在的场馆(回落「全部」,不是空页面)',
    (await resolveRebateVenueKey(tenant.id, user.id, 'nope')) === null);
  // 一次调用内部要跨过好几个 30 天窗口(夹具第 1 天在此刻往前约 64 天,首批的前两个窗口都是空的)
  let cold = await rebateDetailFeed({ ...scope, cursor: null, venueKey: 'oldvenue' });
  let hops = 1;
  while (cold.rows.length === 0 && cold.hasMore && cold.nextCursor && hops < 30) {
    cold = await rebateDetailFeed({ ...scope, cursor: decodeRebateCursor(cold.nextCursor), venueKey: 'oldvenue' });
    hops++;
  }
  check('拉到了那一条(空窗没有把加载卡死)', cold.rows.length === 1 && cold.rows[0].rebateCents === '500',
    `${cold.rows.length} 行 / hops=${hops}`);
  check('到底了就说到底(不许停在「还有更多」)', !cold.hasMore, `hasMore=${cold.hasMore}`);

  // ── ④ 筛某个场馆时,别的场馆一行都不许混进来 ──────────────────────────────
  console.log('\n④ 筛选的干净度');
  const slots = await rebateDetailFeed({ ...scope, cursor: null, venueKey: 'slots' });
  check('只看 slots:两条日结,一条都不多', slots.rows.length === 2 && slots.rows.every((r) => r.groupKey === 'slots'),
    slots.rows.map((r) => r.groupKey).join(','));
  check('只看 slots:合计 = 9000 + 7500', slots.rows.reduce((a, r) => a + BigInt(r.rebateCents), 0n) === 16500n);

  console.log(failed ? '\n✗ 有失败项' : '\n✓ 全部通过');
}

main()
  .then(async () => { await cleanup(); process.exit(failed); })
  .catch(async (e) => {
    console.error(e);
    // 收尾挂在「跑完」上,不是「跑绿」上 —— 异常出口也要清,否则一次失败就把夹具永久留下。
    await cleanup().catch(() => {});
    process.exit(1);
  });
