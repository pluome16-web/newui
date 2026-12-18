import 'server-only';
import { DepositNetwork } from '@prisma/client';
import { prisma } from './prisma';
import { normalizeYearMappings, lotteryDayOf, yearBoundaryStartAt } from './lotteryConfig';
import { networkConfig, familyOf } from './networks';
import { anchorTokenContract } from './sweepVerifySpec';
import { isValidReferralCode } from './referralCodeSpec';
import {
  ONE_TIME_OPS, INDEX_NAMES, LEGACY_CATEGORY_KEYS, RETIRED_PROVIDER_KEY, RETIRED_DEMO_SWITCH_KEY,
  hasLegacyRebatePending, probeErrorText, type OneTimeOpKey, type ProbeResult,
  RETIRED_REFERRAL_SUBSCRIBER, RETIRED_REFERRAL_DISPATCH_STATUSES,
} from './oneTimeOpsSpec';

/**
 * 一次性运维动作的探针(IO 层)。登记表与判定口径在 `oneTimeOpsSpec.ts`。
 *
 * 两个出口调同一个 `probeOneTimeOps`:服务状况页的运行期提醒(打开页面现算)与每小时巡检任务(告警)。
 * 页面不读巡检任务的上一轮结果 —— 读的话「做完刷新即消失」不成立。
 *
 * 每条探针的判据**照抄对应脚本自己筛「待处理」的条件**,不另设计;抄得对不对由
 * `scripts/e2e-one-time-ops.ts`「跑脚本之后探针归零」逐条钉住。
 * 跨租户查询按函数登记在 `crossTenantSweeps.ts`,结果只进平台视图与自托管实例视图
 * (中心托管下租户后台看不到,闸在 `serviceHealth.tenantServiceHealth`)。
 */

interface Found { pending: number; atLeast?: boolean; tenantIds?: readonly string[] }
type Probe = () => Promise<Found>;

const uniq = (xs: readonly string[]): string[] => [...new Set(xs)];

function sumByTenant(rows: readonly { tenantId: string; _count: { _all: number } }[]): Found {
  return { pending: rows.reduce((n, r) => n + r._count._all, 0), tenantIds: rows.map((r) => r.tenantId) };
}

async function indexExists(name: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ${name}`;
  return (rows[0]?.n ?? 0) > 0;
}

async function columnNullable(table: string, column: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ is_nullable: string }[]>`SELECT is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = ${column}`;
  return rows[0]?.is_nullable === 'YES';
}

const missingIndex = (name: string): Probe => async () => ({ pending: (await indexExists(name)) ? 0 : 1 });

/** `check-multi-action-rules.ts` 的判据,只数生效中 / 已暂停:已结束的规则不可再修改,数进去就是一条消不掉的提醒。 */
async function probeMultiActionRules(): Promise<Found> {
  const rules = await prisma.promoRule.findMany({ where: { status: { in: ['ACTIVE', 'PAUSED'] } }, select: { tenantId: true, spec: true } });
  const bad = rules.filter((r) => {
    const actions = (r.spec as { actions?: unknown } | null)?.actions;
    return Array.isArray(actions) && actions.length > 1;
  });
  return { pending: bad.length, tenantIds: uniq(bad.map((r) => r.tenantId)) };
}

/** `check-event-creditcash-rules.ts`:事件触发 + 免打码现金的存量行(红线①′ 撤销的前置排查)。
 *
 *  ⚠️ **与别的探针方向相反**:多数探的是「还有多少没补完」,这条探的是
 *  「**拆闸后会有多少条突然开始发钱**」。所以它只看 ACTIVE / PAUSED ——
 *  草稿态的不会被执行器捡起来,不构成风险。 */
async function probeEventCreditCashRules(): Promise<Found> {
  const rules = await prisma.promoRule.findMany({ where: { status: { in: ['ACTIVE', 'PAUSED'] } }, select: { tenantId: true, spec: true } });
  const bad = rules.filter((r) => {
    const spec = r.spec as { trigger?: { kind?: string }; actions?: Array<{ type?: string }> } | null;
    return spec?.trigger?.kind === 'event' && (spec.actions ?? []).some((a) => a.type === 'creditCash');
  });
  return { pending: bad.length, tenantIds: uniq(bad.map((r) => r.tenantId)) };
}

/** `lottery-drawdate-backfill.ts`:`drawDate IS NULL`。 */
async function probeLotteryDrawDate(): Promise<Found> {
  const rows = await prisma.lotteryDraw.groupBy({ by: ['tenantId'], where: { drawDate: null }, _count: { _all: true } });
  return sumByTenant(rows);
}

/** `lottery-yearboundary-migrate.ts`:先 normalize,再判时刻是不是那一天的香港零点(同一对函数)。 */
async function probeLotteryYearBoundary(): Promise<Found> {
  const cfgs = await prisma.lotteryConfig.findMany({ select: { tenantId: true, yearMappings: true } });
  let pending = 0;
  const tenantIds: string[] = [];
  for (const c of cfgs) {
    const n = normalizeYearMappings(c.yearMappings)
      .filter((m) => yearBoundaryStartAt(lotteryDayOf(new Date(Date.parse(m.startAt)))) !== m.startAt).length;
    if (n > 0) { pending += n; tenantIds.push(c.tenantId); }
  }
  return { pending, tenantIds: uniq(tenantIds) };
}

/** `playerno-backfill.ts`:`playerNo IS NULL`。 */
async function probePlayerNo(): Promise<Found> {
  const rows = await prisma.user.groupBy({ by: ['tenantId'], where: { playerNo: null }, _count: { _all: true } });
  return sumByTenant(rows);
}

/**
 * `payout-token-backfill.ts` 的判据收窄到**在途**单:已结单缺字段不卡任何流程,
 * 而登记表里已下架的币脚本会跳过、永不归零 —— 全数的话就是常亮。
 */
async function probePayoutToken(): Promise<Found> {
  const rows = await prisma.transaction.groupBy({
    by: ['tenantId'],
    where: { type: 'WITHDRAWAL', network: { not: null }, payoutTokenContract: null, payoutStatus: { in: ['QUEUED', 'SENT'] } },
    _count: { _all: true },
  });
  return sumByTenant(rows);
}

/**
 * `roundno-backfill.ts` 只探自研线:锚就是 `GameRound.id`。三方 / 六合彩线的锚要在 SQL 里复刻拼法,
 * 复刻就会漂,不探(PRD §10)。只问「有没有」(`LIMIT 1`):注单表大,页面每次打开都要跑。
 */
async function probeInhouseRoundNo(): Promise<Found> {
  const rows = await prisma.$queryRaw<{ tenantId: string }[]>`
    SELECT g."tenantId" FROM "GameRound" g
    WHERE NOT EXISTS (
      SELECT 1 FROM "RoundNo" r
      WHERE r."tenantId" = g."tenantId" AND r."source" = 'INHOUSE' AND r."anchorKey" = g."id"
    )
    LIMIT 1`;
  return rows.length ? { pending: 1, atLeast: true, tenantIds: [rows[0].tenantId] } : { pending: 0 };
}

/**
 * `referralcode-backfill.ts` 的判据:推广码还不是 10 位新格式。**直接调脚本用的同一个 `isValidReferralCode`**,
 * 不另写 SQL 正则 —— 抄一份字母表就可能与脚本漂开。Prisma 表达不了正则,只能游标分批取出来在内存里判;
 * 做完之后每轮仍要扫一遍 `User`(只取三个短字段),只在服务状况页与每小时巡检里跑 —— 接受。
 */
const REFERRAL_PROBE_BATCH = 5000;
async function probeReferralCode(): Promise<Found> {
  const byTenant = new Map<string, number>();
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.user.findMany({
      select: { id: true, tenantId: true, referralCode: true },
      orderBy: { id: 'asc' }, take: REFERRAL_PROBE_BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const r of rows) {
      if (!isValidReferralCode(r.referralCode)) byTenant.set(r.tenantId, (byTenant.get(r.tenantId) ?? 0) + 1);
    }
    if (rows.length < REFERRAL_PROBE_BATCH) break;
    cursor = rows[rows.length - 1].id;
  }
  return { pending: [...byTenant.values()].reduce((a, b) => a + b, 0), tenantIds: [...byTenant.keys()] };
}

/** `sweep-token-contract-backfill.ts`:登记表里有这个币、而合约写法与规范写法不同。已下架的币脚本不修,不算。 */
function tronNetworks(): DepositNetwork[] {
  return Object.values(DepositNetwork).filter((n) => familyOf(n) === 'TRON');
}

async function probeSweepToken(): Promise<Found> {
  const rows = await prisma.sweepRecord.findMany({ where: { network: { in: tronNetworks() } }, select: { tenantId: true, network: true, tokenContract: true } });
  const bad = rows.filter((r) => {
    const tk = networkConfig(r.network).tokens.find((t) => t.contract.toLowerCase() === r.tokenContract.toLowerCase());
    return !!tk && anchorTokenContract(tk.contract, 'TRON') !== r.tokenContract;
  });
  return { pending: bad.length, tenantIds: uniq(bad.map((r) => r.tenantId)) };
}

/** 已退役直连在目录里还剩的游戏码(目录表没有租户维度)。 */
async function ppRetiredCodes(): Promise<string[]> {
  const games = await prisma.providerGame.findMany({ where: { provider: RETIRED_PROVIDER_KEY }, select: { code: true } });
  return games.map((g) => g.code);
}

// 下面两个跨租户查询各自住在具名函数里,且 where 里不引用函数参数。租户作用域守卫按
// 「查询上方最近的函数 / const 名」认登记项;where 引用参数时它判不了(守卫头部口子 ③)——
// 两种写法都会让登记表对不上,而查询本身没人签字。
async function ppShelvedRows() {
  return prisma.tenantGame.findMany({ where: { gameCode: { in: await ppRetiredCodes() } }, select: { tenantId: true } });
}

async function ppTokenCount(): Promise<number> {
  return prisma.providerGameToken.count({ where: { provider: RETIRED_PROVIDER_KEY } });
}

/**
 * `pp-retire-cleanup.ts` 删的几样里**会被人撞到的**:目录行、上架行(玩家点得到、启动不了)、启动令牌、演示厅开关。
 * 不数两样:三方交易表(刻意保留的资金事实);供应商接入行 —— 没有任何读侧认这个键,留着不影响谁,
 * 而那张表只许它的唯一读写模块碰(守卫 `singleSiteRegistry` G2-13)。
 */
async function probePpRetire(): Promise<Found> {
  const [codes, shelved, tokens, demoSwitch] = await Promise.all([
    ppRetiredCodes(),
    ppShelvedRows(),
    ppTokenCount(),
    prisma.systemState.count({ where: { key: RETIRED_DEMO_SWITCH_KEY } }),
  ]);
  return { pending: codes.length + shelved.length + tokens + demoSwitch, tenantIds: uniq(shelved.map((r) => r.tenantId)) };
}

/** `retire-referral-commission-dispatch.ts` 的判据:旧返佣订阅者还剩几行没投 / 投失败的。与脚本同一份名字与状态集合。 */
async function probeRetiredReferralDispatch(): Promise<Found> {
  const rows = await prisma.eventDispatch.groupBy({
    by: ['tenantId'],
    where: { subscriber: RETIRED_REFERRAL_SUBSCRIBER, status: { in: [...RETIRED_REFERRAL_DISPATCH_STATUSES] } },
    _count: { _all: true },
  });
  return sumByTenant(rows);
}

/** `merge-legacy-categories-2026-09-13.ts` 的收尾复核那三个计数。 */
async function probeMergeLegacy(): Promise<Found> {
  const [cats, games, venues] = await Promise.all([
    prisma.gameCategory.count({ where: { tenantId: null, key: { in: [...LEGACY_CATEGORY_KEYS] } } }),
    prisma.providerGame.count({ where: { category: { in: [...LEGACY_CATEGORY_KEYS] } } }),
    prisma.rebateVenue.findMany({ where: { categoryKey: { in: [...LEGACY_CATEGORY_KEYS] } }, select: { tenantId: true } }),
  ]);
  return { pending: cats + games + venues.length, tenantIds: uniq(venues.map((v) => v.tenantId)) };
}

/** 场馆物化:判据在纯层 `hasLegacyRebatePending`。 */
async function probeMaterializeVenues(): Promise<Found> {
  const tenants = await prisma.tenant.findMany({ select: { id: true, config: true } });
  const bad = tenants.filter((t) => hasLegacyRebatePending(t.config));
  return { pending: bad.length, tenantIds: bad.map((t) => t.id) };
}

/** 账户归属键:约束在,且那一列已是非空。 */
async function probeAccountOwnerKey(): Promise<Found> {
  const [exists, nullable] = await Promise.all([
    indexExists(INDEX_NAMES.accountOwnerKey),
    columnNullable('Account', 'ownerKey'),
  ]);
  return { pending: (exists ? 0 : 1) + (nullable ? 1 : 0) };
}

/** 少登记一条会编译不过(`satisfies`)。 */
const PROBES = {
  'event-creditcash-rules': probeEventCreditCashRules,
  'multi-action-rules': probeMultiActionRules,
  'lottery-drawdate': probeLotteryDrawDate,
  'lottery-yearboundary': probeLotteryYearBoundary,
  'idx-rebatevenue-gamecode': missingIndex(INDEX_NAMES.rebateVenueGameCode),
  'idx-user-playerno': missingIndex(INDEX_NAMES.userPlayerNo),
  'playerno-backfill': probePlayerNo,
  'idx-chaintoken-payout': missingIndex(INDEX_NAMES.chainTokenPayout),
  'payout-token-backfill': probePayoutToken,
  'idx-account-ownerkey': probeAccountOwnerKey,
  'roundno-backfill': probeInhouseRoundNo,
  'retire-referral-commission-dispatch': probeRetiredReferralDispatch,
  'referralcode-backfill': probeReferralCode,
  'sweep-token-contract': probeSweepToken,
  'pp-retire-cleanup': probePpRetire,
  'merge-legacy-categories': probeMergeLegacy,
  'materialize-venues': probeMaterializeVenues,
} satisfies Record<OneTimeOpKey, Probe>;

/**
 * 跑全部探针。**逐条 try**:一条抛错只让那一条变「判不了」,不中止整轮,也不抛回调用方
 * (服务状况页不能因为一条探针塌掉)。
 */
export async function probeOneTimeOps(): Promise<ProbeResult[]> {
  const found = await Promise.all(ONE_TIME_OPS.map(async (op) => {
    try {
      return { key: op.key, found: await PROBES[op.key]() };
    } catch (e) {
      return { key: op.key, error: probeErrorText(e) };
    }
  }));
  const ids = uniq(found.flatMap((f) => ('found' in f && f.found ? f.found.tenantIds ?? [] : [])));
  const slugOf = new Map<string, string>();
  let slugLookupOk = true;
  if (ids.length) {
    try {
      for (const t of await prisma.tenant.findMany({ where: { id: { in: ids } }, select: { id: true, slug: true } })) slugOf.set(t.id, t.slug);
    } catch { slugLookupOk = false; /* 取不到 slug 就显示 id,不影响判定 */ }
  }
  // 查到了、却不在租户表里的 id = 租户已删、行还留着(实机在 betting_test 撞到:测试租户清掉了,期次行没跟着删)。
  // 给运营看一串内部 id 没有意义,合并成一句;**查询本身失败时不合并** —— 那时每个都「不在」,说成已删除是假话。
  const labels = (tenantIds: readonly string[]): string[] => {
    if (!slugLookupOk) return [...tenantIds];
    const gone = tenantIds.filter((id) => !slugOf.has(id)).length;
    const known = tenantIds.filter((id) => slugOf.has(id)).map((id) => slugOf.get(id)!);
    return gone ? [...known, `已删除的租户 ×${gone}`] : known;
  };
  return found.map((f): ProbeResult => ('found' in f && f.found
    ? { key: f.key, pending: f.found.pending, atLeast: f.found.atLeast, tenants: labels(f.found.tenantIds ?? []) }
    : { key: f.key, pending: null, error: 'error' in f ? f.error : undefined }));
}
