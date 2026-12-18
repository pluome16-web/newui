// 六合彩「期次列表够不够得着」的夹具**模块**(betting_test 专用)。战役「六合彩修复」T09。
//
// ── 它造什么 ────────────────────────────────────────────────────────────────
// 一个自建租户,**132 期**,按创建时间从旧到新:
//   · L-0001 —— 最早一期,**走真流程**:开盘 → 玩家下注 → 封盘 → 录号 → 审核 → 结算。
//     带真注单、真分录,所以「冲正」可以真的点下去;
//   · L-0002 / L-0003 / L-0004 —— 很早的**待录号 / 待审核 / 结算中**,专门用来证明
//     「开奖管理」那张待办表不会被第一页截掉;
//   · L-0005 … L-0131 —— 批量期次,已开奖 / 作废 / 冲正 / 草稿轮着来;
//     其中 L-0050 … L-0054 **创建时间完全相同**(翻页只按创建时间排的话,这几期会在两页之间重复或丢失);
//   · L-0132 —— 最新一期,在售,两注有效 + 一注撤单(实时聚合只该算那两注)。
//
// 为什么是 132:修前接口一次只给 100 期,多出来的 32 期里要同时装得下「最早那一期」与三期待办。
//
// ── 为什么是模块、不自己清 ────────────────────────────────────────────────
// 修前复现、修后 E2E、实机验收三处要用**同一份**夹具(测量工具在修前修后不许换)。
// 收尾由调用方挂:E2E 用 `trackTenant`,实机验收由人跑完再清。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { lotteryDayOf, demoYearMappings, yearBoundaryDay, yearBoundaryStartAt, type YearMapping } from '../src/lib/lotteryConfig';
import { ZODIAC_RING, DEFAULT_WUXING_HORSE } from '../src/lib/lotteryRules';
import {
  saveLotteryConfig, createDraw, publishDraw, placeBets, cancelBet, enterDraw, reviewDraw, settleDraw, closeDueDraws,
} from '../src/lib/lottery';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

export const DRAW_LIST_FIXTURE_TOTAL = 132;
export const ADMIN_COOKIE = 'bs_admin_session';

const issueOf = (n: number) => `L-${String(n).padStart(4, '0')}`;
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const NUMBERS = { drawNumbers: [1, 2, 3, 4, 5, 6], specialNumber: 7 };

/** 批量期次 L-0002 … L-0131 第 n 期的截止时间:从「200 天前」起一天一期。建期与下面的年映射都从这一处取。 */
export function bulkCloseAt(n: number, now = Date.now()): Date {
  return new Date(now - 200 * 86_400_000 + n * 86_400_000);
}

/**
 * 夹具用的年映射:`demoYearMappings()`(今年 + 明年)**往前补到最早那一期所在的年份**。
 *
 * 为什么不能直接用 `demoYearMappings()`:批量期次最早一期落在约 198 天前,每年 1 月 1 日到
 * 约 7 月 19 日它在**去年**,而那份只从今年 1 月 1 日起配 —— 建期闸一(早于所有年界)整批拒建,
 * 这套 E2E 每年上半年必红,而那与被测的「期次列表够不够得着」毫无关系(规则「时钟 = 此刻」那一行:
 * 夹具里从 `Date.now()` 派生出互相有约束的日期,要问一句「今天是年初时这组约束还成立吗」)。
 * 补的年界同样锚在 1 月 1 日,生肖取环上往前数的那一位,五行沿用系统默认 —— 与 demo 那两条同一口径。
 * 不改 `demoYearMappings` 本身:它是种子与另外几个建期 E2E 共用的产品代码。
 */
export function fixtureYearMappings(now = Date.now()): YearMapping[] {
  const demo = demoYearMappings(new Date(now));
  const firstYear = Number(yearBoundaryDay(demo[0]).slice(0, 4));
  const earliestYear = Number(lotteryDayOf(bulkCloseAt(2, now)).slice(0, 4));
  const idx = (ZODIAC_RING as readonly string[]).indexOf(demo[0].zodiacYear);
  const earlier: YearMapping[] = [];
  for (let y = earliestYear; y < firstYear; y++) {
    const back = firstYear - y;
    earlier.push({
      startAt: yearBoundaryStartAt(`${y}-01-01`),
      zodiacYear: ZODIAC_RING[(((idx - back) % ZODIAC_RING.length) + ZODIAC_RING.length) % ZODIAC_RING.length],
      wuxing: DEFAULT_WUXING_HORSE,
    });
  }
  return [...earlier, ...demo];
}

export interface DrawListFixture {
  tenantId: string;
  adminToken: string;
  total: number;
  /** 按创建时间从旧到新的期号(与 `L-0001 … L-0132` 一一对应)。 */
  issues: string[];
  earliest: { id: string; issue: string };
  newest: { id: string; issue: string };
  /** 很早的三期待办:待录号 / 待审核 / 结算中。 */
  oldPending: { id: string; issue: string; status: 'CLOSED' | 'ENTERED' | 'SETTLING' }[];
  /** 最新一期应有的实时聚合(只算有效注)。 */
  newestLive: { betCount: number; betCents: string; payoutCents: string };
}

/**
 * @param onTenant 租户一建出来就回调(E2E 在这里 `trackTenant`)—— 收尾要挂在「建出来」那一刻,
 *   不是「夹具建完」那一刻:建到一半抛了的话,后者会把半个夹具永久留在库里。
 */
export async function buildDrawListFixture(label: string, onTenant?: (tenantId: string) => void): Promise<DrawListFixture> {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenant = await prisma.tenant.create({ data: { slug: `lot-list-${stamp}`, name: `Lottery draw list · ${label}` } });
  const tid = tenant.id;
  onTenant?.(tid);

  const role = await prisma.adminRole.create({
    data: { tenantId: tid, name: `lot-list-${stamp}`, permissions: ['lottery.manage', 'lottery.enter', 'lottery.review'] },
  });
  const op = await prisma.operator.create({
    data: { tenantId: tid, email: `lot-list-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'T09 期次列表', roleId: role.id, isSuper: false },
  });
  const adminToken = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(adminToken), expiresAt: new Date(Date.now() + 6 * 3_600_000) } });

  const player = await prisma.user.create({ data: { tenantId: tid, username: `lot-list-${stamp}`, passwordHash: 'x'.repeat(60) } });
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId: tid, type: 'USER', currency: 'USD', userId: player.id });
    const ext = await getOrCreateAccount(tx, { tenantId: tid, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'T09 期次列表夹具:每轮自建租户,跑完整个删掉', tenantId: tid, type: 'DEPOSIT',
      reference: `seed:${player.id}`, postings: [{ account: ext, amount: -100_000n }, { account: u, amount: 100_000n }],
    });
  });
  // 年映射与批量期次的日期取自同一个 `now`,别各自再读一次时钟。
  const now = Date.now();
  await saveLotteryConfig(tid, { enabled: true, yearMappings: fixtureYearMappings(now) });

  // ── 最早一期:真流程,带真注单 ─────────────────────────────────────────
  const soon = new Date(Date.now() + 60_000);
  const first = await createDraw(tid, { issue: issueOf(1), drawDate: lotteryDayOf(soon), closeAt: soon });
  await publishDraw(tid, first.id, 'fixture-A');
  await placeBets({ tenantId: tid, userId: player.id, drawId: first.id, play: 'tema', entries: [{ option: '07', amountCents: 1000n }, { option: '08', amountCents: 1000n }] });
  await prisma.lotteryDraw.update({ where: { id: first.id }, data: { closeAt: new Date(Date.now() - 1000) } });
  await closeDueDraws(tid);
  await enterDraw(tid, 'fixture-A', first.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
  await reviewDraw(tid, 'fixture-B', first.id);
  // 夹具不验结算路径,直接跑结算把它推到「已开奖」(结算那条路由 e2e-lottery 管)。
  await settleDraw(tid, first.id);

  // ── 批量期次:L-0002 … L-0131 ───────────────────────────────────────
  const bulk: { id: string; n: number }[] = [];
  for (let n = 2; n <= DRAW_LIST_FIXTURE_TOTAL - 1; n++) {
    const closeAt = bulkCloseAt(n, now);
    const d = await createDraw(tid, { issue: issueOf(n), drawDate: lotteryDayOf(closeAt), closeAt });
    bulk.push({ id: d.id, n });
  }
  const statusOf = (n: number): 'CLOSED' | 'ENTERED' | 'SETTLING' | 'VOIDED' | 'REVERSED' | 'DRAFT' | 'SETTLED' => {
    if (n === 2) return 'CLOSED';
    if (n === 3) return 'ENTERED';
    if (n === 4) return 'SETTLING';
    if (n % 10 === 5) return 'VOIDED';
    if (n % 10 === 7) return 'REVERSED';
    if (n % 10 === 9) return 'DRAFT';
    return 'SETTLED';
  };
  const byStatus = new Map<string, string[]>();
  for (const b of bulk) {
    const s = statusOf(b.n);
    byStatus.set(s, [...(byStatus.get(s) ?? []), b.id]);
  }
  for (const [status, ids] of byStatus) {
    if (status === 'DRAFT') continue;
    const withNumbers = status === 'ENTERED' || status === 'SETTLING' || status === 'SETTLED' || status === 'REVERSED';
    await prisma.lotteryDraw.updateMany({
      where: { tenantId: tid, id: { in: ids } },
      data: {
        status: status as never,
        ...(withNumbers ? { ...NUMBERS, enteredBy: 'fixture-A' } : {}),
        ...(status === 'SETTLED' || status === 'REVERSED' ? { settledAt: new Date() } : {}),
      },
    });
  }

  // ── 最新一期:在售,两注有效 + 一注撤单 ───────────────────────────────
  const tomorrow = new Date(Date.now() + 86_400_000);
  const last = await createDraw(tid, { issue: issueOf(DRAW_LIST_FIXTURE_TOTAL), drawDate: lotteryDayOf(tomorrow), closeAt: tomorrow });
  await publishDraw(tid, last.id, 'fixture-A');
  await placeBets({ tenantId: tid, userId: player.id, drawId: last.id, play: 'tema', entries: [{ option: '01', amountCents: 1000n }, { option: '02', amountCents: 500n }] });
  const canceled = await placeBets({ tenantId: tid, userId: player.id, drawId: last.id, play: 'tema', entries: [{ option: '03', amountCents: 700n }] });
  const cancelRow = await prisma.lotteryBet.findFirstOrThrow({ where: { tenantId: tid, groupId: canceled.groupId } });
  await cancelBet(tid, player.id, cancelRow.id);

  // ── 创建时间:按期号从旧到新,L-0050 … L-0054 故意同一时刻 ─────────────────
  const base = Date.now() - 30 * 86_400_000;
  const ids = [first.id, ...bulk.map((b) => b.id), last.id];
  for (let i = 0; i < ids.length; i++) {
    const n = i + 1;
    const minute = n >= 50 && n <= 54 ? 50 : n;
    await prisma.lotteryDraw.update({ where: { id: ids[i] }, data: { createdAt: new Date(base + minute * 60_000) } });
  }

  const pendingIssue = (n: number) => bulk.find((b) => b.n === n)!;
  return {
    tenantId: tid,
    adminToken,
    total: DRAW_LIST_FIXTURE_TOTAL,
    issues: Array.from({ length: DRAW_LIST_FIXTURE_TOTAL }, (_, i) => issueOf(i + 1)),
    earliest: { id: first.id, issue: issueOf(1) },
    newest: { id: last.id, issue: issueOf(DRAW_LIST_FIXTURE_TOTAL) },
    oldPending: [
      { id: pendingIssue(2).id, issue: issueOf(2), status: 'CLOSED' },
      { id: pendingIssue(3).id, issue: issueOf(3), status: 'ENTERED' },
      { id: pendingIssue(4).id, issue: issueOf(4), status: 'SETTLING' },
    ],
    newestLive: { betCount: 2, betCents: '1500', payoutCents: '0' },
  };
}
