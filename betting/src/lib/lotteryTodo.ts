import { prisma } from './prisma';
import {
  LOTTERY_LIVE_STATUSES, LOTTERY_PENDING_STATUSES, lotteryTodoFrom, type LotteryTodoView,
} from './lotteryTodoSpec';

/**
 * 六合彩「该有人来干活了」的**唯一**读侧(2026-09-11 战役「六合彩修复」T05 · D-153 / D-168)。
 *
 * 为什么要有这个文件:封盘之后系统不会再自己动 —— 录号是纯人工动作,没人录就一直停着、
 * 玩家的投注款一直冻着(本机生产库里有一期封盘 28 天没人录)。这件事原来**只在租户后台首页
 * 「待你处理」里有一项**,离开首页就看不到;而「当前一期在售的都没有」(运营忘了建下一期 =
 * 彩票实际停售)在任何地方都没有信号。
 *
 * 三条口径,改它之前先读:
 * ① **首页「待你处理」与顶栏待办条调的是同一个函数**(D-153)。两处各查一遍的形态是
 *    「顶栏说 2 期、首页说 3 期」,而运营会信哪个完全看运气 —— 比少一处提示更糟。
 *    所以 `tenantDashboard.ts` 与 `/api/admin/lottery/todo-count` 都只调这里,不许自己写 where。
 * ② **「有没有在售期」看的集合必须与调度器判「下一期顶不上来」的那一个相同**
 *    (`lottery.ts` 的 `runLotteryTick`:`status: { in: ['OPEN','SCHEDULED'] }`)。
 *    只看 `OPEN` 的话,排队中的下一期会被当成「没有在售」——那一期其实马上就开卖,
 *    运营被叫去建一期重复的。草稿(`DRAFT`)**不算在售**:它赔率还没确认、不开卖。
 * ③ **「彩种已启用」只是「无在售期」那一项的前提,第一项不看它**(PO 2026-09-12 裁决)。
 *    口径 = `LotteryConfig.enabled`(没有配置行 = 关着,见 `lotteryConfig.normalizeConfig`
 *    的默认 `enabled: false`),所以 `noLiveDraw` / `draftCount` 只在 `enabled: true` 的彩种上算 ——
 *    彩种是运营自己关的,再报「停售」是噪音。
 *    **而「待录号 / 待审核」照样要出**:关彩种**不会**自动结算或退掉已封盘期次的注,
 *    那些钱还冻在玩家账上、仍然得有人去录号;按 `enabled` 把这一项收掉,
 *    等于让那笔冻结款失去唯一的提醒。`test/lotteryTodo.test.ts` ④ 与 ④′ **两个方向都钉着**。
 *    ⚠️ 这一句原来写的是「没开六合彩的租户不该收到六合彩的待办」—— 那话**说得比实现宽**
 *    (实现从来只把 enabled 用在第二项),而当时的 ④ 喂空 `pending`、验不出第一项,
 *    于是一句没验证过的结论在注释和用例标题里挂了一天(实机才撞出来)。
 *
 * 口径与文案都在 `lotteryTodoSpec.ts`(纯模块,有单测);这里只负责把它们喂上数据。
 */
export async function lotteryTodo(tenantId: string): Promise<LotteryTodoView> {
  const [pending, configs, live, drafts] = await Promise.all([
    prisma.lotteryDraw.findMany({
      where: { tenantId, status: { in: [...LOTTERY_PENDING_STATUSES] } },
      select: { issue: true, status: true, closeAt: true }, orderBy: { closeAt: 'asc' },
    }),
    prisma.lotteryConfig.findMany({ where: { tenantId, enabled: true }, select: { lotteryCode: true } }),
    prisma.lotteryDraw.groupBy({
      by: ['lotteryCode'], where: { tenantId, status: { in: [...LOTTERY_LIVE_STATUSES] } },
    }),
    prisma.lotteryDraw.groupBy({
      by: ['lotteryCode'], where: { tenantId, status: 'DRAFT' }, _count: { _all: true },
    }),
  ]);
  return lotteryTodoFrom({
    pending,
    enabledCodes: configs.map((c) => c.lotteryCode),
    liveCodes: live.map((l) => l.lotteryCode),
    draftsByCode: Object.fromEntries(drafts.map((d) => [d.lotteryCode, d._count._all])),
  });
}
