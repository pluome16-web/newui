import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { describeBet } from '@/lib/lotteryRules';
import { jsonOk, handleError } from '@/lib/api';
import { lotteryAnchorKey } from '@/lib/roundNo';
import { anchorOfRoundNo, roundNosByAnchor, lotteryBetWhereOfAnchor } from '@/lib/roundNoLookup';
import { PLAYER_UNKNOWN } from '@/lib/adminRoundSpec';
import { isLotteryBetViewKey, lotteryBetViewKey, lotteryBetViewWhere } from '@/lib/lotteryBetStatus';
import { parseFundsPage } from '@/lib/fundsListSpec';

// 后台注单查询:按期号/玩法/状态/玩家筛选,可按注单号查(T06)。租户作用域。
// 玩家筛选(2026-09-17,PRD lottery-draw-report §3.6):`userId`(报表下钻带入)或 `username`(运营手输,精确匹配)。
// 两者都只在本租户内解析 —— 别的租户的 userId 带进来查不到任何注单,不是「不筛」。
// 服务端分页(2026-09-18 战役「风控与审计整改」T03):`page` / `pageSize`,口径与资金列表同一个解析器,
// 返回 `items`(本页)+ `total`(筛选条件下的全量)。09-15 删掉 200 条上限之后不带筛选会一次拉下全部注单。
// 各早退分支仍只回 `{ items: [] }`(页面按 `total ?? 0` 读),那几句被 `test/roundNoLookup.test.ts` 按原文钉着。
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('lottery.manage', { tenantOnly: true });
    const tid = operator.tenantId!;
    const url = new URL(req.url);
    const drawId = url.searchParams.get('drawId') || undefined;
    const play = url.searchParams.get('play') || undefined;
    // 状态筛的是「给人看的档」(T10):冲正与作废在注单上都是 VOIDED,要按期次状态再分一刀。
    // 认不出来的档 → 空,**不许回落成"不筛"**(那会把全部注单当成筛选结果给运营看)。
    const statusQ = url.searchParams.get('status') || undefined;
    if (statusQ && !isLotteryBetViewKey(statusQ)) return jsonOk({ items: [] });
    const view = statusQ && isLotteryBetViewKey(statusQ) ? lotteryBetViewWhere(statusQ) : null;
    let reversedWhere: { drawId: { in: string[] } | { notIn: string[] } } | null = null;
    if (view && view.drawReversed !== null) {
      const reversed = (await prisma.lotteryDraw.findMany({ where: { tenantId: tid, status: 'REVERSED' }, select: { id: true } })).map((d) => d.id);
      reversedWhere = { drawId: view.drawReversed ? { in: reversed } : { notIn: reversed } };
    }
    // 按注单号查 —— **接口侧过滤**,不是前端在已取回的结果里筛(那样查不到更早的注)。
    // 号经查号层反查到「一次提交」:有组 = 那一组各注,没有组的老注 = 那一注(D-129)。
    // 认不出是号、别的租户的号、别的线的号 → 空,**不许回落成"不筛"**。
    const roundNoQ = (url.searchParams.get('roundNo') || '').trim();
    let byRoundNo: { groupId: string } | { id: string } | null = null;
    if (roundNoQ) {
      const hit = await anchorOfRoundNo(prisma, tid, roundNoQ);
      if (!hit || hit.source !== 'LOTTERY') return jsonOk({ items: [] });
      byRoundNo = lotteryBetWhereOfAnchor(hit.anchorKey);
    }
    let userId = url.searchParams.get('userId') || undefined;
    const username = (url.searchParams.get('username') || '').trim();
    if (!userId && username) {
      const u = await prisma.user.findFirst({ where: { tenantId: tid, username }, select: { id: true } });
      if (!u) return jsonOk({ items: [] });
      userId = u.id;
    }
    const { skip, take, page, pageSize } = parseFundsPage(url.searchParams.get('page'), url.searchParams.get('pageSize'));
    // **筛选面只写一次**,本页与总数共用 —— 各写一遍的形态是「页脚说 N 条,翻到底对不上」。
    const where = {
      tenantId: tid, ...(drawId ? { drawId } : {}), ...(userId ? { userId } : {}), ...(play ? { play } : {}), ...(view ? { status: view.status } : {}),
      // 期号筛选与「是不是冲正期」同时出现时两个 drawId 条件都要满足,所以放进 AND,不与上面那个键互相覆盖。
      ...(reversedWhere ? { AND: [reversedWhere] } : {}),
      ...(byRoundNo ?? {}),
    };
    const [bets, total] = await Promise.all([
      prisma.lotteryBet.findMany({
        where,
        // 排序不变(最新在前);末尾补 id 只为翻页稳定 —— 同一次提交的各注创建时间相同,
        // 只按时间排的话会在两页之间重复或丢失。
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip, take,
      }),
      prisma.lotteryBet.count({ where }),
    ]);
    // 下面三趟(玩家名 / 期号 / 注单号)都按**这一页**的注单取,天然随页收窄。
    const uids = [...new Set(bets.map((b) => b.userId))];
    const users = await prisma.user.findMany({ where: { tenantId: tid, id: { in: uids } }, select: { id: true, username: true } });
    const uname = new Map(users.map((u) => [u.id, u.username]));
    // 期号 + 期次状态:注单只存 drawId,补一趟拿 issue(展示/筛选)与 status(分出冲正)。租户作用域内。
    const dids = [...new Set(bets.map((b) => b.drawId))];
    const draws = await prisma.lotteryDraw.findMany({ where: { tenantId: tid, id: { in: dids } }, select: { id: true, issue: true, status: true } });
    const drawOf = new Map(draws.map((d) => [d.id, d]));
    // 注单号:这一批注**一次**查回(查号层 D-131),不随条数增长。
    // 锚只经 `lotteryAnchorKey`(与下注发号、存量补号同一个函数),所以同一次提交的各注拿到同一个号。
    const nos = await roundNosByAnchor(prisma, tid, 'LOTTERY', bets.map((b) => lotteryAnchorKey(b)));
    return jsonOk({
      items: bets.map((b) => ({
        id: b.id, drawId: b.drawId, issue: drawOf.get(b.drawId)?.issue ?? '',
        roundNo: nos.get(lotteryAnchorKey(b)) ?? null,
        // 查不到玩家时**不回落成内部用户 id**(PRD §3.5:露出面只显示号,不显示内部用户 id)。
        username: uname.get(b.userId) ?? PLAYER_UNKNOWN, play: b.play, desc: describeBet(b.play, b.option),
        amountCents: b.amountCents, payoutCents: b.payoutCents, oddsMilli: b.oddsMilli, status: b.status,
        statusKey: lotteryBetViewKey(b.status, drawOf.get(b.drawId)?.status ?? null) ?? b.status,
        createdAt: b.createdAt,
      })),
      total, page, pageSize,
    });
  } catch (e) {
    return handleError(e);
  }
}
