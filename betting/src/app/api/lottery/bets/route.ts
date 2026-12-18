import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { describeBet } from '@/lib/lotteryRules';
import { jsonOk, handleError } from '@/lib/api';
import { roundNosByAnchor } from '@/lib/roundNoLookup';
import { lotteryAnchorKey } from '@/lib/roundNo';
import { LOTTERY_BET_STATUS_LABEL, canCancelLotteryBet, lotteryBetViewKey } from '@/lib/lotteryBetStatus';
import { planLotteryBetsQuery, type LotteryDrawLookup } from '@/lib/lotteryBetsQuery';

/** 每批默认/上限条数。**上限 50**:一次要不到过量的行,前端也一直用它做「加载更多」的步长。 */
const LOTTERY_BETS_PAGE_DEFAULT = 20;
const LOTTERY_BETS_PAGE_MAX = 50;

// 我的投注(服务端分页,2026-09-15 盘点 A1-08 修复:原来 `take: 100` 硬截断,玩家看不到
// 第 101 张之后的自己的注单)。tenant+user 双作用域。
// 期数 / 玩法 / 状态三个筛选**都在服务端做**(scaleGuard 纪律:服务端分页配前端筛选比不改
// 更糟,它筛的是"当前这一页"而页脚写着「共 N 注」)。查询计划见 `lotteryBetsQuery.ts`。
// 状态说法与「能不能撤」都从 `lotteryBetStatus` 取(T10):冲正要看期次状态才分得出来,撤单按钮与服务端同一个截止判断。
export async function GET(req: Request) {
  try {
    const user = await requireUser();
    const now = new Date();
    const { searchParams } = new URL(req.url);
    const offset = Math.max(0, Math.trunc(Number(searchParams.get('offset')) || 0));
    // `limit=0` 是一个刻意留的口子:只要 `total`、不要行数据(移动端「待开奖」徽标用它,
    // 不必为了一个数字把整批投注也拉下来)。
    const rawLimit = Number(searchParams.get('limit'));
    const limit = searchParams.get('limit') === '0' ? 0
      : Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(LOTTERY_BETS_PAGE_MAX, Math.trunc(rawLimit)) : LOTTERY_BETS_PAGE_DEFAULT;

    const plan = planLotteryBetsQuery({
      issue: searchParams.get('issue') ?? undefined,
      play: searchParams.get('play') ?? undefined,
      status: searchParams.get('status') ?? undefined,
    });

    let drawIdFilter: string[] | null = null;
    if (plan.drawLookup.needed) {
      const lw: LotteryDrawLookup['where'] = plan.drawLookup.where;
      const matchedDraws = await prisma.lotteryDraw.findMany({
        where: { tenantId: user.tenantId, ...lw },
        select: { id: true },
      });
      drawIdFilter = matchedDraws.map((d) => d.id);
    }

    const where = {
      tenantId: user.tenantId, userId: user.id,
      ...(plan.betPlay ? { play: plan.betPlay } : {}),
      ...(plan.betStatus ? { status: plan.betStatus } : {}),
      ...(drawIdFilter ? { drawId: { in: drawIdFilter } } : {}),
    };

    const [bets, total] = await Promise.all([
      limit === 0 ? Promise.resolve([]) : prisma.lotteryBet.findMany({ where, orderBy: { createdAt: 'desc' }, skip: offset, take: limit }),
      prisma.lotteryBet.count({ where }),
    ]);
    // 拉期号(注单不存冗余期号,连一次)。
    const drawIds = [...new Set(bets.map((b) => b.drawId))];
    const draws = await prisma.lotteryDraw.findMany({ where: { tenantId: user.tenantId, id: { in: drawIds } }, select: { id: true, issue: true, status: true, closeAt: true, drawNumbers: true, specialNumber: true } });
    const drawMap = new Map(draws.map((d) => [d.id, d]));
    // 注单号(战役「注单编号与状态」T08):这一批注**一次**查回(次数不随注数变)。锚经 `lotteryAnchorKey`,
    // 与下注发号 / 存量补号同一个函数 —— 同一次提交各注同号,没有 groupId 的老注一注一号(D-129)。
    const nos = await roundNosByAnchor(prisma, user.tenantId, 'LOTTERY', bets.map((b) => lotteryAnchorKey(b)));
    return jsonOk({
      items: bets.map((b) => {
        const d = drawMap.get(b.drawId);
        const statusKey = lotteryBetViewKey(b.status, d?.status ?? null) ?? b.status;
        return {
          id: b.id, play: b.play, desc: describeBet(b.play, b.option),
          // 没有号 = null(页面显示「编号未分配」),不回退成别的 id。撤单仍用上面那个 `id`。
          roundNo: nos.get(lotteryAnchorKey(b)) ?? null,
          issue: d?.issue ?? '', status: b.status, statusKey,
          statusLabel: LOTTERY_BET_STATUS_LABEL[statusKey as keyof typeof LOTTERY_BET_STATUS_LABEL] ?? b.status,
          amountCents: b.amountCents, payoutCents: b.payoutCents, oddsMilli: b.oddsMilli,
          canCancel: canCancelLotteryBet({ betStatus: b.status, drawStatus: d?.status ?? null, closeAt: d?.closeAt ?? null }, now),
          createdAt: b.createdAt,
          special: d?.specialNumber ?? null,
        };
      }),
      // **真总数**(命中筛选的全量,不是本页条数)—— 页脚「共 N 注」与翻页/是否还有更多都读它。
      total,
      nextOffset: offset + bets.length < total ? offset + bets.length : null,
    });
  } catch (e) {
    return handleError(e);
  }
}
