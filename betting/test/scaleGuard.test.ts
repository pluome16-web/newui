import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
// 判定口径**只有一份**:扫描器 `scripts/scan-scale.mjs` 的 `ruleA1`。
// 在这里照着再写一遍正则的失败形态是——扫描器说"这是缺陷"、守卫说"没事",
// 两边代码单看都对(本项目「手抄必漂」已栽过多次,包括守卫自己抄的那一份)。
import { ruleA1, stripCommentsAndStrings } from '../scripts/scan-scale.mjs';

/**
 * A1「硬截断」常驻守卫(2026-09-09,战役 `2026-09-07-按形态扫全仓` T04)。
 *
 * ── 守什么 ──────────────────────────────────────────────────────────────────
 * `take: 常数` 把列表写死,而背后还给了翻页器 —— 翻到底看起来就是「就这么多」。
 * 判据不是数值大小,是 admin-design 那句:
 * **「这一页的对象,运营 / 玩家需不需要『全都够得着』?」**
 *
 * 这一类被独立发现过四次(资金三页 2026-08-30 · 审计日志 · 归集明细 · 本轮盘点),
 * 每次都是「修掉这一处」,而没有任何东西挡住下一处。所以装成常驻的。
 *
 * ── 怎么守 ──────────────────────────────────────────────────────────────────
 * 全仓 `src/**` 的每一处硬截断都必须在下面的 `ACCEPTED` 登记表里,**逐处一条**,
 * 每条写明"为什么这个上限是对的"或"它是已知缺陷、排在哪"。表是**双向自清洁**的:
 *   · 新出现的截断没登记 → 红,并点名 `文件:行:take 值`;
 *   · 登记项在代码里找不到了(改好了/挪走了)→ 红,提示把这条删掉。
 *     陈旧的豁免会静默扩大成「这个文件随便用」——`crossTenantSweeps` /
 *     `adminAntdDeprecations` 两张登记表都是这条判据的先例。
 *   · **一条登记只能对应一处命中**。写成「命中即通过」的话,同一个文件里复制出
 *     第二处截断会被第一条登记罩住(纪律 ②⁷:一条断言盖多个落点,少一个照样绿)。
 *
 * ── 接受的口子(明写,别当它是全覆盖)──────────────────────────────────────
 * ① 扫描面只有 `src/`(与 T01 的冻结基线同口径)。`scripts/e2e-*` 里的 take 不判。
 * ② `take` 是**变量**时看不见(`take: pageSize`)—— 那正是修好之后的样子,
 *    但也意味着「变量恰好被写死成 100」这种形态逃得掉。
 * ③ 判据只看语法形状,不看"这一页的对象要不要全都够得着"—— 那是产品判断,
 *    只能落在登记表的 `why` 上,由人写、由评审看。
 */

const ROOT = join(__dirname, '..');
const SRC = /^src\/.*\.tsx?$/;

interface A1Hit { file: string; line: number; value: number; snippet: string }

function scanA1(file: string): A1Hit[] {
  const raw = readFileSync(join(ROOT, file), 'utf8');
  return ruleA1(stripCommentsAndStrings(raw), raw, file) as A1Hit[];
}

// 全仓扫一次就够(三条主守卫共用)。每条各扫一遍的话这个文件要跑 9 秒 ——
// 慢守卫的下场是被人从 `npm test` 里摘出去,而那和没装是一回事。
let cached: A1Hit[] | null = null;
function allHits(): A1Hit[] {
  if (!cached) cached = repoFiles(SRC).flatMap(scanA1);
  return cached;
}

type Kind =
  /** 这个上限是对的(top-N / 周期任务每轮一批 / 上下文窗口),`why` 要说清为什么。 */
  | 'intentional'
  /** 已判为真缺陷、按页排期(`docs/roadmap.md` 任务池)。`why` 要带 A1-NN 编号。 */
  | 'backlog';

interface Accepted {
  file: string;
  /** 必须精确到**那一行**。只写文件名的话,同文件里另一处命中就能让它通过 —— 这是
   *  T01 自己的锚点表栽过的坑(「守卫与被验对象同源 / 断言恒真」)。 */
  match: RegExp;
  /** 登记时的 take 值。有人把 `take: 100` 改成 `take: 1000`,`match` 仍会命中(前缀),
   *  靠这个数把它挡下来 —— 与玩家端那条「先问这个名字是不是别的名字的前缀」同源。 */
  value: number;
  /** 同一文件里**两处命中行逐字相同**时的区分锚,在命中行上方几行里找(2026-09-12)。
   *  `payoutStuck.ts` 的 `findStuckQueued` / `findStuckSent` 就是这形态:两行连标点都一样,
   *  只靠命中行的正则永远分不开,而「一条登记只能罩一处」又必须成立。
   *  **不要为了让守卫好写去改被扫的代码** —— 那是「改被扫内容让它变绿」。 */
  near?: RegExp;
  kind: Kind;
  why: string;
}

/** `near` 往上看几行。3 行够到 `prisma.x.findMany({` 与它的 `where:`,又不至于够到隔壁那个函数。 */
const NEAR_LINES = 3;

/** 命中与登记项是否对得上。三处判定(未登记 / 恰好一处 / 值一致)都走它 ——
 *  各写一遍的形态是「某一处判定漏了 near」,而那正是一条登记又罩住两处的样子。 */
function hitMatches(a: Accepted, h: A1Hit): boolean {
  if (h.file !== a.file || !a.match.test(h.snippet)) return false;
  if (!a.near) return true;
  const lines = readFileSync(join(ROOT, h.file), 'utf8').split('\n');
  return a.near.test(lines.slice(Math.max(0, h.line - 1 - NEAR_LINES), h.line).join('\n'));
}

// ── 登记表 ─────────────────────────────────────────────────────────────────
// 分诊结论出自 `docs/inventory/audit-2026-09-07-A规模-分诊.md`(T01 冻结件)§3.2 / §3.3。
// **加一条之前先问一句**:这一页的对象,运营/玩家需不需要「全都够得着」?
// 需要 → 它是缺陷,登记成 backlog 并排期,不是写个理由就算完。
const ACCEPTED: Accepted[] = [
  // 2026-09-29 战役「对账优化」T19a:资金追踪按玩家查的玩家匹配
  { file: 'src/lib/fundsTrace.ts', match: /take: 5\b/, value: 5, kind: 'intentional',
    why: '资金追踪按「玩家」查:条件是完整用户名(不分大小写)或玩家 id 的等值匹配,正常只命中 1 人;5 只防大小写变体的同名账号把查询放大 —— 不是列表,没有「全都够得着」的需求' },
  // 2026-09-30 战役「对账优化」T41:客服代建查这笔哈希上的「低于最低充值额」留痕单
  { file: 'src/lib/reconExceptionSupportClaim.ts', match: /take: BELOW_MIN_ROWS_CAP\b/, value: 50, kind: 'intentional',
    why: '客服代建一次只查一笔交易哈希:条件是本租户 · 加密 · 这笔哈希的几种写法 · 未入账,命中的是这笔交易里的转账各一行,正常 1 行;50 只防御异常数据把查询放大 —— 不是列表,没有「全都够得着」的需求' },
  // ① 上限是对的 —— 10 条(T01 §3.3)
  { file: 'src/app/api/admin/sweep/overview/route.ts', match: /take: 20\b/, value: 20, kind: 'intentional',
    why: '归集总览页的未确认差异 top-20:总览页做摘要,而差异总数另有 sweepMismatchCount 真计数在旁边 —— 不会把 20 当成全部' },
  { file: 'src/app/api/games/[game]/state/route.ts', match: /take: 20\b/, value: 20, kind: 'intentional',
    why: '游戏页近 20 局历史条:玩家在牌桌上看的就是最近几局,完整账单在交易记录页' },
  { file: 'src/app/api/minigames/[code]/state/route.ts', match: /take: 20\b/, value: 20, kind: 'intentional',
    why: '营销小游戏页的近 20 局开奖记录:玩家在游戏里看的是最近几局与公平性复算,完整账单在交易记录页(小游戏的 BET / PAYOUT 在那里全量可查)' },
  { file: 'src/integrations/elitehubz/wallet.ts', match: /take: 20\b/, value: 20, kind: 'intentional',
    why: '取该玩家最近 20 枚启动令牌来匹配厂牌:令牌是即时凭据,只有最近几枚有意义' },
  { file: 'src/lib/adminAuditList.ts', match: /take: 200\b/, value: 200, kind: 'intentional', near: /distinct: \['action'\]/,
    why: '审计「动作」筛选下拉的取值 distinct:动作种类由代码里的动作注册表决定(几十种),不随数据量长' },
  // 2026-09-21 T33 新增:与上面那条同形同上限、命中行逐字相同,靠 near(distinct 的列)各罩一处 —— 一条登记只能罩一处
  { file: 'src/lib/adminAuditList.ts', match: /take: 200\b/, value: 200, kind: 'intentional', near: /distinct: \['targetType'\]/,
    why: '审计「对象类型」筛选下拉的取值 distinct:对象类型是写审计调用点里的固定字符串(十几种,如 user / withdrawal / tenant),不随数据量长;与动作下拉同一个窗口、同一个上限' },
  { file: 'src/lib/controlWeakeningFeed.ts', match: /take: MAX_ENTRIES\b/, value: 20, kind: 'intentional', near: /path: \['weakened'\]/,
    why: '审批页告警条列近 7 天放松过管控的配置保存,最多 20 条:它是一条提示不是列表 —— 要查全的在审计页按动作筛(tenant.limits.update / approval.config),那边是服务端分页。7 天窗口是 PRD §3.3 定的口径' },
  { file: 'src/lib/controlWeakeningFeed.ts', match: /take: MAX_ENTRIES\b/, value: 20, kind: 'intentional', near: /approval\.solo_relax_exit/,
    why: '单人防锁死出口那一档的近 7 天 top-20(告警条要把「没有第二个人点过头」的那几条单独列出来)。与上面那条命中行逐字相同,靠 near 各罩一处 —— 一条登记只能罩一处' },
  // 2026-09-28 T12a 新增:不明来款认领弹窗的「选玩家」搜索候选。
  { file: 'src/lib/reconExceptionInflow.ts', match: /take: CLAIM_PLAYER_SEARCH_LIMIT\b/, value: 20, kind: 'intentional',
    why: '不明来款认领弹窗「选玩家」的搜索候选最多 20 个:它是输入即搜的下拉,不是玩家列表 —— 完整 10 位编号精确命中一人,名字输得更准就能缩小范围;要浏览全部玩家去用户管理页(服务端分页)' },
  { file: 'src/lib/cryptogameRecon.ts', match: /take: 200\b/, value: 200, kind: 'intentional',
    why: '孤儿注单清扫每轮取 200 笔:周期任务 cryptogame-orphan-sweep,每轮处理一批,会继续跑到干净' },
  { file: 'src/lib/cryptogameSettlement.ts', match: /take: 6\b/, value: 6, kind: 'intentional',
    why: '结算状态面板显示最近 6 期:面板就是看最近几期' },
  { file: 'src/lib/loginAlert.ts', match: /take: 500\b/, value: 500, kind: 'intentional',
    why: '登录告警的「已知设备集」取最近 500 条登录:失败方向是多报一次异地提醒(安全侧),不是漏报' },
  { file: 'src/lib/risk.ts', match: /take: 1000\b/, value: 1000, kind: 'intentional',
    why: '拆单检测(2026-09-20 T52)读该玩家窗口内(最长 168 小时)最新的提现行,只为判「够不够阈值」,是判定的内部输入、不是给人翻的列表:阈值上限 1000(SPLIT_MIN_COUNT_CEIL),读满 1000 行且都算数则必然够阈值(命中方向不漏);唯一漏报的形态是「同一玩家一周内提了上千笔、且最新 1000 行里夹着大量失败 / 取消单」—— 那已是滥用形态,而每一笔提现都要先冻结余额。要给人看的拆单证据在风控告警页的案件详情(笔数 / 阈值 / 窗口)与提现审核页' },
  { file: 'src/lib/adminMemberLedger.ts', match: /take: 10\b/, value: 10, kind: 'intentional',
    why: '会员账变页选人框的下拉建议(2026-10-03):按用户名模糊 / 完整玩家编号精确找人,最多列 10 个让运营挑。不是给人翻的列表 —— 输完整编号必然精确命中,输得更具体就能找到任何一个会员' },
  { file: 'src/lib/tenantDashboard.ts', match: /take: 5\b/, value: 5, kind: 'intentional',
    why: '仪表盘「最大充值 top-5」:排行榜就是 top-N' },
  // 2026-09-17 期次数据报表重做(PRD lottery-draw-report §3.5 页 2)新增,不在 T01 那 10 条里。两处同形,按排序键区分
  // (命中行片段只截前 160 字,`take: TOP_N` 在截断之外,所以锚在排序键上)。
  { file: 'src/lib/lotteryDrawReport.ts', match: /orderBy: \[\{ _sum: \{ amountCents: 'desc'/, value: 10, kind: 'intentional',
    why: '单期复盘「本期投注前 10」:排行榜就是 top-N;本期全部玩家在旁边「看本期全部注单」与总览玩家页(服务端分页)都够得着' },
  { file: 'src/lib/lotteryDrawReport.ts', match: /orderBy: \[\{ _sum: \{ payoutCents: 'desc'/, value: 10, kind: 'intentional',
    why: '单期复盘「本期中奖前 10」:排行榜就是 top-N;全部中奖注单在注单页按期次筛选可查' },

  // ② 已知缺陷,排期在 `docs/roadmap.md` 任务池「A1 硬截断存量」那一行 —— 10 条(T01 §3.2 中低危)
  // A1-06(后台六合彩注单)· A1-10(风控告警列表)· A1-11(审批工作台)已于 2026-09-15 去掉硬上限,不再登记于此。
  { file: 'src/app/api/admin/settlements/route.ts', match: /take: 50\b/, value: 50, kind: 'backlog',
    why: 'A1-07 对账批次历史无分页:第 51 批之前的对账记录运营够不着,而它是法币入账的凭据' },
  { file: 'src/app/api/vip/rewards/route.ts', match: /take: 300\b/, value: 300, kind: 'backlog',
    // ⚠️ **勘误(2026-09-12):这条只剩一半了。** 原文写「玩家查不到更早的返水明细」——
    // 手机端已经查得到:`/rebate/detail` 走游标分页,能一直拉到最早一条
    // (PRD `2026-09-12-rebate-detail-page.md`;`rebate.settled` 标着 `playerVisible`,归档不删它)。
    // 还在的那一半是**桌面端**:`/rebate` 仍然吃这个接口的最近 300 条 + 前端翻页。
    // 不改这行理由的代价是下一个人按它以为整件事没做(或者反过来以为全做完了)——
    // 「过期的点名比没有点名更糟」(change-discipline「规模」那一行栽过两次)。
    why: 'A1-09 玩家返水/礼金明细无分页(**桌面端那一半**):手机端已于 2026-09-12 切游标分页,'
      + '桌面端 `/rebate` 仍是最近 300 条 + 前端翻页;礼金记录(`vipRewardHistory`)两端都还没分页' },
  { file: 'src/app/api/admin/announcements/route.ts', match: /take: 100\b/, value: 100, kind: 'backlog',
    why: 'A1-12 公告管理列表无分页:第 101 条之后的公告运营再也找不到,改不了也删不掉' },
  { file: 'src/app/api/admin/deployment-guide/route.ts', match: /prisma\.tenant\.findMany[\s\S]*take: 500\b/, value: 500, kind: 'backlog',
    why: 'A1-13 部署指引的租户清单:平台租户超过 500 家后指引里静默漏掉一部分,而它是「每家都要做一遍」的清单' },
  // A1-14 / A1-15(自托管中心告警/对账差异列表无分页)已随 2026-09-15 删除平台「自托管
  // 中心」页与 `src/lib/adminCentral.ts` 一并消失 —— 登记项在代码里找不到了就该删掉,
  // 陈旧的豁免会静默扩大成"这个文件随便用"。
  { file: 'src/lib/analyticsQuery.ts', match: /select: \{ id: true \}, take: 50\b/, value: 50, kind: 'backlog',
    why: 'A1-16 按用户名筛埋点时用户名解析成 id 只取 50 个:同名关键字命中超过 50 人时筛选结果静默少人,而页面看起来完全正常' },
  { file: 'src/lib/bonus.ts', match: /take: 50\b/, value: 50, kind: 'backlog',
    why: 'A1-17 玩家奖金历史无分页:玩家查不到第 51 笔之前的奖金记录' },
  { file: 'src/lib/promoPlayer.ts', match: /take: 200\b/, value: 200, kind: 'backlog',
    why: 'A1-18 用最近 200 条发放记录反查活动名:更早的记录在玩家页显示不出活动名(应按传进来的 sourceRef 直接查)' },

  // ③ 2026-09-11 返佣批:规则补认命名常量(`take: LIST_LIMIT`)之后新暴露的 18 处,逐处看过上下文。
  //    值写 -1 = 常量从别的文件引进来、同文件取不到值(规则仍然认它是截断,不许从扫描面里消失)。
  //    返佣自己的三处(后台 200 条、玩家两处 50 条)同批改成分页,不在表里。
  // 2026-09-27(T29「资金监控页」,战役「对账优化」):这条截断随「长时间确认中」这条卡单线
  // 整体搬到了新页 `/admin/reconciliation/monitor` 的接口,不是新写的 —— 登记跟着搬。
  { file: 'src/app/api/admin/reconciliation/monitor/route.ts', match: /prisma\.depositOrder\.findMany\(\{ where: longConfirmingWhere, take: STUCK_LIST_TAKE/, value: -1, kind: 'intentional',
    why: '资金监控页「长时间确认中」充值单只列最老的 30 笔,紧挨着就有 depositOrder.count 真计数' },
  // 2026-09-28(T9c 第②段「历史回补」,战役「对账优化」):回补任务列表只列本租户最近 20 个。
  { file: 'src/lib/reconBackfill.ts', match: /take: LIST_LIMIT/, value: 20, kind: 'intentional',
    why: '回补任务抽屉只列本租户最近 20 个任务:同一租户同时只许一个未结束任务、31 天的任务要跑约 31 小时,20 个覆盖数周;任务写下的结论行在两个渠道对账页按窗口日全量可查,每次发起 / 取消另有审计可查 —— 旧任务的结果不会够不着' },
  // ── 2026-09-14 返佣批合入 master 时扫出的 4 处 ──────────────────────────────────
  // 都是 master 上早就有的写法:当时本规则只认数字字面量,命名常量的截断对它不可见;
  // 返佣批让规则认得命名常量之后,合并当场红出这 4 处(不是这批新写的)。逐处判:
  { file: 'src/lib/lottery.ts', match: /take: DRAW_ISSUE_SEARCH_LIMIT/, value: -1, kind: 'intentional',
    why: '注单页「期号」下拉的搜索结果只列前 20 期:打全期号的那一期精确命中排第一,并另给匹配总数提示「还有更多」—— 下拉是找一期的入口,不是期次全量表' },
  { file: 'src/lib/promoRuleStats.ts', match: /take: OPT_IN_RECENT_LIMIT/, value: 20, kind: 'backlog',
    why: 'A1-22 活动详情的「参与者」只列最近报名的 20 位(另给总人数)。PO 当初问的就是「活动参与者在哪里看」—— 参与者一多,第 21 位往后运营够不着,属于能力消失;不在返佣批里改别人的功能,进 roadmap 任务池' },
  { file: 'src/lib/scoringEngine.ts', match: /take: SCORING_BATCH/, value: -1, kind: 'intentional',
    why: '客户评级复核每批取 500 行循环处理,处理过的行离开 where 条件、一直跑到取空为止;MAX_ROUNDS 只防某行更新失败时无限重取,不是截断' },
  { file: 'src/lib/scoringView.ts', match: /take: INFLUENCE_SAMPLE/, value: 1000, kind: 'intentional',
    why: '评级页「各打分项影响力」取最近 1000 人算标准差 —— 是统计样本不是给运营翻的列表,注释写明一千人足够稳' },
  // 「已发出未确认」那条原来登记在 funds/route.ts 上,2026-09-11「出款存疑单」那批把它抽进了
  // payoutStuck.findStuckSent —— 截断是**搬家**不是消失,所以登记跟着搬到下面,不是删掉了事。
  // 2026-09-26 T27b:计时锚改成「有首次领取时刻按它算,没有退回 updatedAt」(D-488),Prisma
  // 排不出跨列的 COALESCE 排序,`findStuckQueued` 因此拆成两路查询再在内存里按锚合并 ——
  // 原来共用一处 take 的登记跟着拆成两条,靠 near(各自 where 里的 `payoutFirstClaimedAt` 那半句)区分。
  // 2026-09-27(D-496,指挥官退回重做):两路的时长判定改成直接 `AND: [stuckQueuedWhere(...), …]`
  // 派生自 `countStuckQueued` 同一份 `stuckQueuedWhere`,不再各自手写一份等价条件(原写法「今天
  // 恰好等价」,下一个人只改 `stuckQueuedWhere` 会让列表悄悄按另一套条件取)——near 的落点跟着改。
  { file: 'src/lib/payoutStuck.ts', match: /take: STUCK_LIST_TAKE, orderBy: \{ payoutFirstClaimedAt: 'asc' \}/, near: /AND: \[scope, \{ payoutFirstClaimedAt: \{ not: null \} \}\]/, value: 30, kind: 'intentional',
    why: '「卡在待打款」异常线(已领取分支)列最老的 30 笔,真计数由同文件 countStuckQueued 另给 —— 列表是处理入口不是全量账' },
  { file: 'src/lib/payoutStuck.ts', match: /take: STUCK_LIST_TAKE, orderBy: \{ updatedAt: 'asc' \}/, near: /AND: \[scope, \{ payoutFirstClaimedAt: null \}\]/, value: 30, kind: 'intentional',
    why: '「卡在待打款」异常线(从没被领过分支)列最老的 30 笔,同上;与 findStuckSent 那条命中行逐字相同,靠 near 各罩一处' },
  { file: 'src/lib/payoutStuck.ts', match: /take: STUCK_LIST_TAKE, orderBy: \{ updatedAt: 'asc' \}/, near: /stuckSentWhere\(/, value: 30, kind: 'intentional',
    why: '「已发出未确认」异常线列最老的 30 笔,真计数由同文件 countStuckSent 另给 —— 与上一条同形态但各是各的落点' },
  { file: 'src/integrations/payoutWatcher.ts', match: /take: MAX_PER_PASS/, value: 200, kind: 'intentional',
    why: '出款上链确认巡检每轮最多查 200 笔、最老的先查,超出的剩余数会报出来;下一轮继续,不是截断' },
  { file: 'src/lib/sweepVerify.ts', match: /take: VERIFY_BATCH/, value: 500, kind: 'intentional',
    why: '归集核验每轮取最老的 500 笔待核记录,周期任务会继续跑到干净' },
  { file: 'src/lib/analyticsArchive.ts', match: /take: CHUNK/, value: 5000, kind: 'intentional',
    why: '埋点归档分块:取一批 → 聚合 → 只删这一批,循环到窗口内没有行为止;不是截断' },
  { file: 'src/lib/llm/archive.ts', match: /take: CHUNK/, value: 5000, kind: 'intentional',
    why: '大模型用量归档分批处理(maxBatches 封顶每轮工作量),下一轮继续' },
  { file: 'src/lib/llm/trace.ts', match: /take: CHUNK/, value: 2000, kind: 'intentional',
    why: '大模型调用链路过期清理分批删除,下一轮继续' },
  { file: 'src/lib/lottery.ts', match: /^where: \{ tenantId, drawId, status: 'PENDING' \}, take: SETTLE_BATCH/, value: 300, kind: 'intentional',
    why: '六合彩整期结算在锁内按 300 注一批循环,直到该期没有待结算注单为止' },
  { file: 'src/lib/lottery.ts', match: /const batch = await tx\.lotteryBet\.findMany\(\{ where: \{ tenantId, drawId, status: 'PENDING' \}, take: SETTLE_BATCH/, value: 300, kind: 'intentional',
    why: '六合彩整期作废退款按 300 注一批循环,直到没有待结算注单为止' },
  { file: 'src/lib/loginAlert.ts', match: /take: SEED_SESSION_LIMIT/, value: 20, kind: 'intentional',
    why: '登录提醒冷启动时用最近 20 个有效会话播种「已知设备集」:失败方向是多报一次提醒(安全侧),不是漏报' },
  // 操作员登录提醒(2026-09-20 T36)与玩家侧两处**同形同理由**:判定是同一份 `loginDeviceSpec`,基线的取法也逐字对齐。
  { file: 'src/lib/operatorLoginAlert.ts', match: /take: 500\b/, value: 500, kind: 'intentional',
    why: '操作员登录提醒的「已知设备集」取该操作员最近 500 条登录留痕(OperatorLoginEvent):失败方向是多报一次提醒(安全侧),不是漏报' },
  { file: 'src/lib/operatorLoginAlert.ts', match: /take: SEED_SESSION_LIMIT/, value: 20, kind: 'intentional',
    why: '操作员登录提醒冷启动时用最近 20 个有效会话播种「已知设备集」:失败方向是多报一次提醒(安全侧),不是漏报' },
  { file: 'src/lib/serviceHealth.ts', match: /take: IP_SAMPLE_SIZE/, value: -1, kind: 'intentional',
    why: '服务状况「取不到玩家真实 IP」体检按最近 N 天取样 200 个会话判比例 —— 取样本来就不要全量' },
  { file: 'src/lib/recentGames.ts', match: /take: SCAN, \/\/ ① 自研/, value: 60, kind: 'intentional',
    why: '「最近玩过」自研那一源取最近 60 局,三源合并去重后只展示前几款 —— 最近 N 款的本义' },
  { file: 'src/lib/recentGames.ts', match: /take: SCAN, \/\/ ② 三方/, value: 60, kind: 'intentional',
    why: '「最近玩过」三方那一源取最近 60 笔下注,三源合并去重后只展示前几款' },
  { file: 'src/lib/recentGames.ts', match: /take: SCAN, \/\/ ③ 六合彩/, value: 60, kind: 'intentional',
    why: '「最近玩过」六合彩那一源取最近 60 注,三源合并去重后只展示前几款' },
  { file: 'src/app/api/admin/analytics/funnel/route.ts', match: /take: MAX_TENANTS/, value: 20, kind: 'backlog',
    why: 'A1-19 平台行为漏斗只取最早建的 20 个租户:第 21 个起在平台视图里静默消失,页面零提示(2026-09-11 返佣批补登)' },
  { file: 'src/app/api/admin/promo-cant-do/route.ts', match: /take: LIMIT/, value: 200, kind: 'backlog',
    why: 'A1-20 「AI 建活动做不到的需求」列表只取最近 200 条,旁边却给了真总数 —— 与 A1-10「计数 N、列表 200」同形(2026-09-11 返佣批补登)' },
  { file: 'src/lib/vipRewardHistory.ts', match: /take: VIP_REWARD_HISTORY_MAX/, value: -1, kind: 'backlog',
    why: 'A1-21 VIP 礼金流水最多 90 条:更早的礼金玩家与客服都查不到,与 A1-09 返水明细同形(2026-09-11 返佣批补登)' },
];

/**
 * 游标分批(`take: N` + `cursor`)是**分页不是截断**,规则本来就放行它。
 * 但「放行」这件事本身要可验证 —— 否则规则哪天因为别的原因不再命中这一处,
 * 没有任何东西会说话。做法见下面 ⑦:**把 cursor 那一行拿掉,它必须变成命中**,
 * 用规则自己当判官,而不是在这里再写一遍"有没有 cursor"。
 */
const CURSOR_SITES: { file: string; cursorLine: RegExp; sites: number; why: string }[] = [
  { file: 'src/lib/vipRewards.ts', cursorLine: /\.\.\.\(cursor \? \{ cursor: \{ id: cursor \}, skip: 1 \} : \{\}\)/, sites: 3,
    why: '周/月俸禄 · 生日 · 升级礼金补发三处 sweep:2026-08-25 为修 A2「全租户进内存」改成的正确形态,玩家一个都没少' },
  { file: 'src/lib/fiatDailySummary.ts', cursorLine: /\.\.\.\(cursor \? \{ cursor: \{ id: cursor \}, skip: 1 \} : \{\}\)/, sites: 1,
    why: '法币日汇总(T11c,D07):逐天取当天入账的单,每批 500 张按 id 游标翻到尽头,不一次拉全区间的订单;一张都没少(E2E ⑥ 用 1001 张跨三批钉着)' },
];

// `src/lib/reconExceptionEscalate.ts#selfHealOpenExceptions`(T37 返修一轮)的 `take: pageSize`
// 不登记在上面任何一张表 —— 它连 A1 规则本身都扫不到(`pageSize` 是小写变量名,不匹配规则的
// `\d+ | [A-Z][A-Z0-9_]*` 模式,属于规则头部写明的接受口子②「take 是变量时看不见」),不是靠
// cursor 放行的(实测:去掉那一行 cursor 展开,命中数仍是 0,不是「从放行变命中」)。
// 按同一份判据(A1 前置断言③「合法写法一:真分页」用的就是 `take: pageSize`)它本就不该出现在
// 任何登记表里 —— 硬截断登记表是给规则"看得见但判为合理"的场景用的,这里规则根本看不见。

// ── ① 前置断言 · 规则会分辨(只吃夹具,与仓库现状无关)──────────────────────
//
// ⚠️ 前置断言的职责**只有一个**:证明这一维没空转。所以它写成「下限 / 存在性」,
// 绝不写等号 —— 写成等号的话,真出现新违规时它会跟着红并喷「扫描面塌了」,
// 让人去查一个根本不存在的故障(教训 L-39)。
// 判据:**主守卫红的时候,下面这两条必须仍然绿。**
test('A1 前置断言:规则两个方向都能分辨(正样本命中 · 三类合法写法不命中)', () => {
  const hit = (src: string) => (ruleA1(stripCommentsAndStrings(src), src, 'fixture') as A1Hit[]).length;

  assert.ok(hit(`const rows = await prisma.auditLog.findMany({ where: { tenantId }, take: 200 });`) > 0,
    '正样本没命中 —— 规则不会响,等于没装');

  // 合法写法一:真分页。
  assert.equal(hit(`const rows = await prisma.auditLog.findMany({ where: { tenantId }, skip, take: pageSize });`), 0,
    '服务端分页被当成硬截断 —— 守卫会红在修好之后的写法上');
  // 合法写法二:游标分批(每批 N 条一直翻到尽头,一条都没少)。
  assert.equal(hit(`const b = await prisma.user.findMany({ orderBy: { id: 'asc' }, take: 500, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });`), 0,
    '游标分批被当成硬截断 —— 那恰恰是 A2 的正确修法,红在它身上守卫会被人关掉');
  // 合法写法三:只要一行(与 findFirst 等价)。
  assert.equal(hit(`const last = await prisma.loginEvent.findMany({ orderBy: { createdAt: 'desc' }, take: 1 });`), 0,
    '`take: 1` 被当成硬截断 —— 它背后没有"第 2 条被吃掉了"这回事');
  // 合法写法四:注释与字符串里的 take 不是代码(T01 实测 6 条误报全是这一类,
  // 而且**全部是在讲已经修好的那些**——计入的话数字只会越修越大)。
  assert.equal(hit(`// 原来这里写的是 take: 50,已改成服务端分页\nconst s = 'take: 99';`), 0,
    '注释/字符串里的 take 仍被计入 —— 剥离器失效');
});

test('A1 前置断言:**命名常量也算硬截断**,值从同文件的常量取;「多取一行」的表达式不算', () => {
  // 2026-09-11 返佣批补:此前规则只认数字字面量,`take: LIST_LIMIT` 这种写法对它完全不可见 ——
  // 返佣的三处「能力消失」(后台 200 条、玩家两处 50 条)就是这么躲过登记表的,全仓同写法 25 处。
  const hits = (src: string) => ruleA1(stripCommentsAndStrings(src), src, 'fixture') as A1Hit[];
  const named = hits(`const LIST_LIMIT = 200;\nconst rows = await prisma.x.findMany({ where: { tenantId }, take: LIST_LIMIT });`);
  assert.equal(named.length, 1, '命名常量写的截断没被认出来 —— 规则又对它瞎了');
  assert.equal(named[0].value, 200, '命名常量的值没从同文件取到 —— 登记表的「值变了要红」会失效');
  const imported = hits(`const rows = await prisma.x.findMany({ where: { tenantId }, take: MAX_ROWS });`);
  assert.equal(imported.length, 1, '取不到值的命名常量被放过了 —— 应当仍算命中(值记 -1),不许从扫描面里消失');
  assert.equal(imported[0].value, -1);
  assert.equal(hits(`const PAGE = 50;\nconst r = await prisma.x.findMany({ where: { tenantId }, take: PAGE + 1 });`).length, 0,
    '「多取一行判断还有没有下一页」被当成硬截断');
  assert.equal(hits(`const N = 1;\nconst r = await prisma.x.findMany({ where: { tenantId }, take: N });`).length, 0,
    '值为 1 的命名常量被当成截断(只要一行,与 findFirst 等价)');
});

test('A1 前置断言:扫描面是全仓 src(含未提交的新文件),不是空集', () => {
  const files = repoFiles(SRC);
  assert.ok(files.length >= 700, `扫描面塌了:只找到 ${files.length} 个 src 文件,预期 ≥700`);
  // **本批改动过的文件必须在集合里**。只断言数量的话,「扫描面塌了」会被存量文件
  // 完全掩盖 —— 2026-08-05 实撞:新加的 11 个文件一个都没被扫到,而 `length > 200` 全绿。
  for (const f of ['src/lib/adminUserList.ts', 'src/app/api/admin/bonus-grants/route.ts']) {
    assert.ok(files.includes(f), `${f} 不在扫描面里 —— 守卫对本批改动是瞎的`);
  }
  assert.ok(ACCEPTED.length >= 20, `登记表只有 ${ACCEPTED.length} 条 —— 多半被谁清空了`);
});

// ── ② 主守卫 ───────────────────────────────────────────────────────────────
test('A1 主守卫:每一处硬截断都必须在登记表里(新出现的会点名文件与行)', () => {
  const unregistered = allHits().filter((h) => !ACCEPTED.some((a) => hitMatches(a, h)));
  assert.deepEqual(unregistered.map((h) => `${h.file}:${h.line} (take: ${h.value})`), [],
    '出现了没登记的硬截断。先回答一句:**这一页的对象,运营/玩家需不需要「全都够得着」?**\n'
    + '  · 需要 → 它是缺陷,做服务端分页(照 `fundsListSpec` + `serverPage` 那套现成的,别发明),\n'
    + '    并且**搜索/筛选要一起搬到服务端** —— 服务端分页配前端筛选比不改更糟:\n'
    + '    它筛的是"当前这一页",而页脚写着「共 N 条」;\n'
    + '  · 不需要(top-N / 周期任务每轮一批 / 上下文窗口)→ 在本文件 `ACCEPTED` 里登记一条,\n'
    + '    写清为什么这个上限是对的。**别写「同上」**,守卫会拒。');
});

test('A1 主守卫:登记项必须**恰好**对应一处命中(自清洁 + 不许一条罩两处)', () => {
  const hits = allHits();
  for (const a of ACCEPTED) {
    const matched = hits.filter((h) => hitMatches(a, h));
    assert.equal(matched.length, 1,
      `登记项 ${a.file} ${a.match} 命中 ${matched.length} 处(应为 1)。\n`
      + '  · 0 处 = 这个截断已经不在了(改好了/挪走了)—— **把这条登记删掉**。\n'
      + '    陈旧的豁免会静默扩大成「这个文件随便用」,而它看起来和"守着"一模一样。\n'
      + '  · ≥2 处 = 同一个文件里又出现了一处,被这条登记罩住了 —— 各写各的登记条,\n'
      + '    或者把 `match` 收窄到只认那一行(纪律 ②⁷)。');
  }
});

test('A1 主守卫:登记的 take 值必须与代码里的一致(把 100 改成 1000 要红)', () => {
  const hits = allHits();
  for (const a of ACCEPTED) {
    const m = hits.find((h) => hitMatches(a, h));
    if (!m) continue; // 上一条已经在管"找不到"这件事,这里不重复报
    assert.equal(m.value, a.value,
      `${a.file}:${m.line} 的上限从 ${a.value} 变成了 ${m.value},而登记表没跟着改。`
      + '改上限是产品决定(它决定运营/玩家够得着多少),要连 `why` 一起重新写一遍。');
  }
});

test('A1 登记表:每条都要说清理由,缺陷条目要带编号', () => {
  for (const a of ACCEPTED) {
    assert.ok(a.why.trim().length >= 12, `${a.file} 的登记理由太短:「${a.why}」`);
    assert.doesNotMatch(a.why, /^同上|^同前|^见上/,
      `${a.file} 的登记理由写了「同上」—— 登记表是给下一个人读的,他不知道"上"是哪一条`);
    if (a.kind === 'backlog') {
      assert.match(a.why, /A1-\d\d/,
        `${a.file} 登记成已知缺陷却没写盘点编号 —— 排期时对不上 T01 那张表`);
    }
  }
});

// ── ⑦ 游标分批:排除必须**是 cursor 造成的** ───────────────────────────────
test('A1:登记为游标分批的那几处,cursor 确实在(拿掉它就必须变成命中)', () => {
  for (const c of CURSOR_SITES) {
    const raw = readFileSync(join(ROOT, c.file), 'utf8');
    assert.match(raw, c.cursorLine, `${c.file} 里找不到登记的游标写法 —— 前置断言:守卫已失去目标`);

    // 现状:它不该是命中(规则放行了它)。
    const now = (ruleA1(stripCommentsAndStrings(raw), raw, c.file) as A1Hit[]).length;

    // **用规则自己当判官**:把 cursor 那一行删掉,同样这份代码必须变成 N 处命中。
    // 这比在这里再写一遍「有没有 cursor」强的地方在于——它证明的是
    // 「放行是 cursor 造成的」,而不是「文件里某处出现过 cursor 这个词」。
    const stripped = raw.split('\n').filter((l) => !c.cursorLine.test(l)).join('\n');
    const after = (ruleA1(stripCommentsAndStrings(stripped), stripped, c.file) as A1Hit[]).length;
    assert.equal(after - now, c.sites,
      `${c.file}:拿掉 cursor 之后只多出 ${after - now} 处命中,登记的是 ${c.sites} 处。`
      + '要么游标分批的处数变了(改登记),要么这几处的放行根本不是 cursor 造成的(那这条登记证明不了任何事)。');
  }
});

// ── ⑧ 本单修的两处不许回退 ─────────────────────────────────────────────────
// **逐处各钉一条**,不合并成「至少有一处接了分页」—— 合并的那一刻,
// 守卫守的就从「每一处」悄悄变成了「还剩至少一处」(纪律 ②⁷)。
test('A1-01 奖金发放记录:服务端分页 + 真总数,筛选也在服务端', () => {
  const route = readFileSync(join(ROOT, 'src/app/api/admin/bonus-grants/route.ts'), 'utf8');
  assert.match(route, /parseFundsPage\(/, '发放记录接口没走分页口径 —— 又回到 take 常数了');
  assert.match(route, /prisma\.bonusGrant\.count\(\{ where \}\)/,
    '没给**真总数**:拿这一页的条数当总数,翻页器只有一页,而这是发钱的账');
  assert.match(route, /skip, take/, '查询没接 skip/take');
  // 搜索/状态筛选留在前端 = 它筛的是"当前这一页",而页脚写着「共 N 条」。
  assert.match(route, /sp\.get\('q'\)/, '搜索没搬到服务端 —— 服务端分页配前端筛选比不改更糟');
  assert.match(route, /sp\.get\('status'\)/, '状态筛选没搬到服务端');
  const comp = readFileSync(join(ROOT, 'src/app/admin/promo-rules/BonusGrants.tsx'), 'utf8');
  assert.match(comp, /serverPagination\(page/, '组件没接受控翻页器');
  assert.doesNotMatch(comp, /const shown = rows\.filter/,
    '组件又在前端筛了一遍 —— 服务端分页之后它筛的只是当前这一页');
});

test('A1-04 用户管理:服务端分页 + 真总数(后台样板间,截断 = 能力消失)', () => {
  const lib = readFileSync(join(ROOT, 'src/lib/adminUserList.ts'), 'utf8');
  assert.match(lib, /parseFundsPage\(/, '用户列表读侧没走分页口径');
  assert.match(lib, /prisma\.user\.count\(\{ where \}\)/,
    '没给真总数 —— 页脚的「共 N 条」会变成"这一页有几个人"');
  assert.match(lib, /skip,\n\s*take,/, '查询没接 skip/take');
  const route = readFileSync(join(ROOT, 'src/app/api/admin/users/route.ts'), 'utf8');
  assert.match(route, /page: params\.get\('page'\)/, '接口没把页码透传给读侧 —— 翻页永远拿第一页');
  const mgr = readFileSync(join(ROOT, 'src/app/admin/users/UsersManager.tsx'), 'utf8');
  assert.match(mgr, /serverPagination\(page/, '列表没接受控翻页器');
  const page = readFileSync(join(ROOT, 'src/app/admin/users/page.tsx'), 'utf8');
  assert.match(page, /initialTotal=\{initial\.total\}/,
    '首屏没把总数传下去 —— 第一屏会显示「共 0 条」且只有一页');
});

test('A1-08 玩家「我的投注」:服务端分页 + 真总数,三个筛选(期数/玩法/状态)都在服务端', () => {
  const route = readFileSync(join(ROOT, 'src/app/api/lottery/bets/route.ts'), 'utf8');
  assert.match(route, /planLotteryBetsQuery\(/, '接口没走查询计划口径 —— 又回到 take 常数了');
  assert.match(route, /prisma\.lotteryBet\.count\(\{ where \}\)/,
    '没给**真总数**:拿这一页的条数当总数,而这是玩家自己的钱的记录');
  assert.match(route, /skip: offset, take: limit/, '查询没接 skip/take');
  // 期数 / 状态(含冲正细分)都要看 LotteryDraw,玩法直接在 LotteryBet 上 —— 三者都得进 where。
  assert.match(route, /searchParams\.get\('issue'\)/, '期数筛选没搬到服务端');
  assert.match(route, /searchParams\.get\('play'\)/, '玩法筛选没搬到服务端');
  assert.match(route, /searchParams\.get\('status'\)/, '状态筛选没搬到服务端');
  const comp = readFileSync(join(ROOT, 'src/app/lottery/[code]/LotteryPlay.tsx'), 'utf8');
  assert.doesNotMatch(comp, /bets\.filter\(/, '组件又在前端筛了一遍 —— 服务端分页之后它筛的只是当前这一页/这一批');
  assert.match(comp, /IntersectionObserver/, '移动端下滑加载更多没有接自动触发');
  assert.match(comp, /goPage\(page - 1\)/, '桌面端没有「上一页」');
});

// ── ⑨ 必须分页的列表读侧(2026-09-18 战役「风控与审计整改」T03)─────────────
//
// 上面 A1 判的是「写死了一个数字的截断」。它判不出**干脆没有上限** —— 2026-09-15 为修
// 「截断到 200 条」,风控告警 / 审批工作台 / 六合彩注单三处把 `take` 整个删掉,并同时删了
// 那三条 A1 登记,守卫反而变绿;而那三页从此点「已处理 / 全部 / 历史」会一次拉下整张表
// (本机已处理告警 24,171 条)。盘点归因 R-03:守卫形状过期。
//
// 所以加一种判法:**登记在这里的读侧,查询必须带可变的条数上限(`take: <变量>`)且带翻页参数
// (`skip` 或 `cursor`)**,缺一即红并点名那一条。刻意**不做**「全仓每个 findMany 都要有上限」——
// 那会红在大量天然有界的查询上(按 id 取一行、按一组 id 回查),红在正确的代码上比不扫更糟。
//
// 接受的口子:只看登记表里的这几处;新写一张「运营需要全都够得着」的列表而不来登记,这里看不见 ——
// 那一半靠 admin-design「数据可能上千行的页面,分页与搜索放服务端」那条与评审兜。

interface PagedRead { file: string; fn: string; model: string; why: string }

const PAGED_READS: PagedRead[] = [
  { file: 'src/lib/adminRiskList.ts', fn: 'listRiskFlags', model: 'riskFlag',
    why: '风控告警列表(页面首屏直出 + 接口共用)。「已处理 / 全部」只增不减,运营要能翻到最早一条。' },
  { file: 'src/lib/approvals.ts', fn: 'listApprovals', model: 'approvalRequest',
    why: '审批工作台三个页签。「我提交的」「历史」只增不减,事后追责要能翻到任何一条。' },
  { file: 'src/app/api/admin/lottery/bets/route.ts', fn: 'GET', model: 'lotteryBet',
    why: '六合彩注单查询。不带筛选时就是整个租户的全部注单,客诉核单要够得着任何一期。' },
];

/** 切出 `export async function <fn>(` 起、到下一个顶格 `export ` 之前的那一段(已剥注释与字符串)。 */
function fnBody(stripped: string, fn: string): string | null {
  const m = new RegExp(`(^|\\n)export async function ${fn}\\(`).exec(stripped);
  if (!m) return null;
  const from = m.index + m[1].length;
  const next = stripped.indexOf('\nexport ', from + 1);
  return stripped.slice(from, next < 0 ? undefined : next);
}

/** 从 `open`(指向 `(`)找配对的 `)`。输入已剥掉字符串与注释,只数括号。 */
function closeParen(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/**
 * 取查询参数对象的**顶层**属性(`{ where, orderBy, skip, take, include: {…} }` → 五项)。
 * 只看顶层:`include` 里嵌套关系上的 `take` 不是这张列表的上限,混进来会让一个没分页的查询冒充分页了。
 */
function topLevelProps(args: string): Map<string, string> {
  const out = new Map<string, string>();
  const open = args.indexOf('{');
  if (open < 0) return out;
  let depth = 0;
  let seg = '';
  const flush = () => {
    const t = seg.trim();
    seg = '';
    if (!t) return;
    const kv = /^([A-Za-z_$][\w$]*)\s*:\s*([\s\S]*)$/.exec(t);
    if (kv) out.set(kv[1], kv[2].trim());
    else if (/^[A-Za-z_$][\w$]*$/.test(t)) out.set(t, t); // 简写 `{ skip, take }`
    else if (t.startsWith('...')) out.set(t, t);
  };
  for (let i = open; i < args.length; i++) {
    const c = args[i];
    if (c === '{' || c === '(' || c === '[') {
      depth++;
      if (depth === 1) continue;
    } else if (c === '}' || c === ')' || c === ']') {
      depth--;
      if (depth === 0) { flush(); break; }
    } else if (c === ',' && depth === 1) {
      flush();
      continue;
    }
    if (depth >= 1) seg += c;
  }
  return out;
}

/** `take` 的值算不算「可变的上限」:数字字面量与全大写常量都不算(那正是 A1 管的硬截断)。 */
function isVariableTake(v: string): boolean {
  if (/^\d/.test(v)) return false;
  if (/^[A-Z][A-Z0-9_]*$/.test(v)) return false;
  return v.length > 0;
}

type PagedVerdict = { ok: true; sites: number } | { ok: false; reason: string };

/** 判一个登记项:函数在不在、里面那张表的每一处 findMany 是不是都带「可变上限 + 翻页」。 */
function pagedQueryVerdict(src: string, fn: string, model: string): PagedVerdict {
  const body = fnBody(stripCommentsAndStrings(src), fn);
  if (body === null) return { ok: false, reason: `找不到 export async function ${fn}( —— 函数改名或挪走了,这条登记已失去目标` };
  const sites = [...body.matchAll(new RegExp(`prisma\\.${model}\\.findMany\\(`, 'g'))];
  if (sites.length === 0) return { ok: false, reason: `${fn} 里找不到 prisma.${model}.findMany( —— 查询改写了,这条登记已失去目标` };
  for (const s of sites) {
    const open = (s.index ?? 0) + s[0].length - 1;
    const close = closeParen(body, open);
    if (close < 0) return { ok: false, reason: `${fn} 的 prisma.${model}.findMany 括号配不上 —— 切分失效` };
    const props = topLevelProps(body.slice(open + 1, close));
    const take = props.get('take');
    if (take === undefined) {
      return { ok: false, reason: `${fn} 的 prisma.${model}.findMany 没有 take —— 一次取全表(09-15 删上限就是这个形状)` };
    }
    if (!isVariableTake(take)) {
      return { ok: false, reason: `${fn} 的 prisma.${model}.findMany 的 take 是常数「${take}」—— 那是硬截断,不是分页` };
    }
    if (!props.has('skip') && !props.has('cursor')) {
      return { ok: false, reason: `${fn} 的 prisma.${model}.findMany 有 take 但没有 skip / cursor —— 只能看第一页,翻不到后面` };
    }
  }
  return { ok: true, sites: sites.length };
}

test('⑨ 必须分页:判法两个方向都能分辨(构造的源码片段,不拿真实文件当唯一样本)', () => {
  const wrap = (args: string) =>
    `export async function listX(a: A) {\n  const rows = await prisma.fooBar.findMany(${args});\n  return rows;\n}\nexport async function other() {}\n`;
  const judge = (args: string) => pagedQueryVerdict(wrap(args), 'listX', 'fooBar');
  const bad = (args: string, needle: RegExp, label: string) => {
    const v = judge(args);
    assert.equal(v.ok, false, `${label}:应当判红,却判绿了`);
    if (!v.ok) assert.match(v.reason, needle, `${label}:红了但理由没点名(${v.reason})`);
  };
  // 反方向:该红的都红,并且说得出是缺了哪一样。
  bad(`{ where, orderBy: { createdAt: 'desc' } }`, /没有 take/, '既无 take 也无 skip(09-15 的形状)');
  bad(`{ where, take: 200 }`, /常数「200」/, 'take 常数、没有 skip / cursor');
  bad(`{ where, take: 200, skip }`, /常数「200」/, 'take 常数、有 skip');
  bad(`{ where, take: LIST_LIMIT, skip }`, /常数「LIST_LIMIT」/, 'take 是全大写常量');
  bad(`{ where, take: pageSize }`, /没有 skip \/ cursor/, 'take 可变、没有翻页参数');
  bad(`{ where, include: { user: { take: n, skip } } }`, /没有 take/, '只有 include 里嵌套的 take / skip(不是这张列表的上限)');
  assert.equal(pagedQueryVerdict(wrap(`{ where, skip, take }`), 'listY', 'fooBar').ok, false,
    '函数名对不上时应当判红(登记失去目标)');
  assert.equal(pagedQueryVerdict(wrap(`{ where, skip, take }`), 'listX', 'foo').ok, false,
    '模型名是前缀(foo / fooBar)时不许误认');
  // 正方向:三种合法写法不红。
  assert.equal(judge(`{ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip, take }`).ok, true, '简写 skip, take 被误判');
  assert.equal(judge(`{ where, skip: (page - 1) * size, take: size }`).ok, true, '表达式 skip + 变量 take 被误判');
  assert.equal(judge(`{ where, cursor: { id: after }, take: pageSize + 1 }`).ok, true, 'cursor 分页被误判');
  // 同一个函数里第二处同表查询也要逐处判(一处分页不罩另一处)。
  const two = `export async function listX() {\n  await prisma.fooBar.findMany({ where, skip, take });\n  await prisma.fooBar.findMany({ where });\n}\n`;
  assert.equal(pagedQueryVerdict(two, 'listX', 'fooBar').ok, false, '同函数里第二处没分页的同表查询被第一处罩住了');
});

test('⑨ 必须分页:登记表前置断言(≥3 条、文件与函数都在、每条都扫到了查询)', () => {
  assert.ok(PAGED_READS.length >= 3, `登记表只有 ${PAGED_READS.length} 条 —— 多半被谁删了`);
  let scanned = 0;
  for (const r of PAGED_READS) {
    assert.ok(existsSync(join(ROOT, r.file)), `登记的 ${r.file} 不存在 —— 文件改名 / 挪走了,这条登记要跟着改`);
    assert.ok(r.why.trim().length >= 12, `${r.file} ${r.fn} 的登记理由太短`);
    const body = fnBody(stripCommentsAndStrings(readFileSync(join(ROOT, r.file), 'utf8')), r.fn);
    assert.ok(body, `${r.file} 里找不到 export async function ${r.fn}( —— 登记已失去目标`);
    const n = [...body.matchAll(new RegExp(`prisma\\.${r.model}\\.findMany\\(`, 'g'))].length;
    assert.ok(n >= 1, `${r.file} ${r.fn} 里扫到 0 处 prisma.${r.model}.findMany —— 守卫在空转`);
    scanned += n;
  }
  assert.ok(scanned >= PAGED_READS.length, `一共只扫到 ${scanned} 处查询`);
});

// **逐条各一个 test**(纪律 ②⁷):合成一条「全部都过」的话,报错只说「有一条没过」,不点名是哪一张列表。
for (const r of PAGED_READS) {
  test(`⑨ 必须分页:${r.file} ${r.fn}(${r.model})带可变上限 + 翻页参数`, () => {
    const v = pagedQueryVerdict(readFileSync(join(ROOT, r.file), 'utf8'), r.fn, r.model);
    assert.ok(v.ok, `${r.file} ${r.fn}:${v.ok ? '' : v.reason}。\n`
      + `  这张列表登记为「必须分页」(${r.why})。改回服务端分页:照 fundsListSpec.parseFundsPage 取 skip / take,\n`
      + '  并同时给出筛选条件下的总数 —— 别用写死的 take 顶上(那是 A1 管的硬截断,翻到底会以为就这么多)。');
  });
}
