import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { degradedTable } from '../src/lib/cronDegraded';
// 2026-09-18(T10,D-307 / D-308):待录号 / 待审核 / 积压 / 卡住四档只在**实例形态**的文案里出现 ——
// 中心托管下它们不进平台文案,改由租户服务状况页按本租户实时算(`test/tenantCronVisibility.test.ts` 钉中心托管那一半)。
// 本文件断的是这四档的**措辞**,措辞只活在实例那份表里,所以读 `degradedTable('instance')`,不读随本机部署形态变的 `DEGRADED_OF`。
const TICK_DEGRADED = degradedTable('instance')['lottery-tick'];
import { regionFrom, fnBody } from './sliceAt';

/**
 * 审核通过后**结算后置**:审核那一下只置「结算中」,派彩由 `lottery-tick` 续跑
 * (2026-09-11 战役「六合彩修复」T03,PRD `docs/prd/2026-09-11-lottery-fixes.md` §3.5 A5 · 裁决 D-189)。
 *
 * ── 这一批守卫在守什么 ──────────────────────────────────────────────────────
 * 改之前,最后一名审核人点「审核通过」时整期结算在**同一个 HTTP 请求**里跑完 —— 期次大的时候
 * 运营看到的是转圈或超时,**而期次其实已经进了 SETTLING 并被后台任务接着跑完了**。
 * 「点了报错但其实办成了」是最容易让运营重复操作的形态。
 *
 * 改之后,`runLotteryTick` 里那条原本当崩溃恢复用的续跑循环成了**唯一的结算入口**。
 * 这带来两个新的、**看不见**的失败形态,这一批就是为它们装的:
 *   · 有人把 `settleDraw` 以 `void settleDraw(...)` / `.then(` / `setTimeout` 的形式"补"回审核请求里
 *     —— 页面立刻返回了,可那是**又开一条并发路径**(PRD §3.5 明写不许);
 *   · 那条续跑循环被删 / 被改坏 —— 所有审核过的期次永远卡在「结算中」、奖金一分不到,
 *     而后台页面上一切正常(期次有状态、注单有记录、零报错)。
 *
 * ── 逐条各自成立,不许合并(纪律 ②⁷)────────────────────────────────────────
 * 六条各钉一件事,负向断言一律经 `regionFrom` / `fnBody` 取段 —— 锚点丢了要炸,
 * 不许切出空串恒真(纪律 ②ᵃ)。
 */

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const LOTTERY = read('src/lib/lottery.ts');
// 三个滞留阈值 2026-09-18(T10)从 lottery.ts 搬进纯层 lotteryTickSpec.ts(租户服务状况页要按本租户实时算同一组判据),
// 断言跟着数字走:⑥ / ⑥ᵈ 读那一份,不再读 lottery.ts。
const TICK_SPEC = read('src/lib/lotteryTickSpec.ts');

/** 只留代码行 —— 这一批的判据全是「这行代码在不在」,注释里写着同一个名字不算数(纪律 ②′)。 */
const codeOnly = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

// ── ① 审核那一下不许结算 ────────────────────────────────────────────────────

test('① reviewDraw 函数体内不许出现 settleDraw —— 结算必须交给 lottery-tick', () => {
  const body = codeOnly(fnBody(LOTTERY, 'reviewDraw', '守卫① reviewDraw'));
  assert.doesNotMatch(body, /settleDraw\s*\(/,
    'reviewDraw 又在自己这条请求里结算了 —— 期次大的时候运营看到的是转圈或超时,'
    + '而期次其实已经办成了(「点了报错但其实办成了」会让运营重复操作)。结算交 lottery-tick 续跑');
  // 不 await 的写法同样禁止:页面是立刻返回了,但那是**又开一条并发路径**(PRD §3.5 不许),
  // 抢占落败那一侧的返水 / 告警判定会白跑一整轮。
  assert.doesNotMatch(body, /\b(?:setTimeout|setImmediate|queueMicrotask)\s*\(/,
    'reviewDraw 里出现了 setTimeout / queueMicrotask 这类 fire-and-forget —— '
    + '那是把结算"偷偷"放回这条请求里,等于新增一条并发路径');
  assert.match(body, /status:\s*'SETTLING'/,
    'reviewDraw 达标时必须把期次置 SETTLING —— 不置的话 lottery-tick 永远捡不到它,这一期再也不会结算');
});

// ── ② 续跑循环是唯一入口,必须还在 ──────────────────────────────────────────

test('② runLotteryTick 里那条「续跑 SETTLING」还在 —— 它现在是结算的唯一入口', () => {
  const body = codeOnly(fnBody(LOTTERY, 'runLotteryTick', '守卫② runLotteryTick'));
  // ⚠️ **这两条断言的形状是证伪当场改出来的,别放松回去。**
  // 第一版写的是「函数体里出现过 `status: 'SETTLING'`」+「出现过 `settleDraw(`」。
  // 证伪时把那条取数换成一个空数组(`const stuck = []`),两条**都还成立** ——
  // 前者被同一个函数里新加的**滞留计数**命中(它的 where 也是 `status: 'SETTLING'`),
  // 后者被那个现在永远不进的 for 循环命中。守卫全绿,而结算已经全线停摆。
  // 所以判据钉的是**那条取数本身**、以及**它的结果真的喂给了 settleDraw**。
  assert.match(body, /const settling = await prisma\.lotteryDraw\.findMany\(\{\s*where:\s*\{\s*status:\s*'SETTLING'/,
    'tick 不再**查**「结算中」的期次了 —— 审核通过的期次会永远卡在「结算中」、玩家奖金一分不到,'
    + '而后台一切正常(期次有状态、注单有记录、零报错)');
  // ⚠️ 勘误(2026-09-13 T04):原正则要求 `d.id` 后面紧跟 `)`。T04 给 settleDraw 加了第三个参数
  // (整轮共用的场馆解析计数器),守卫当场红在一段正确的代码上 —— 它要守的是「逐期喂给 settleDraw」,
  // 不是「只喂两个参数」。放宽到 `d.id` 后面是 `,` 或 `)`;计数器传没传由 `test/venueResolveTally.test.ts` 单独钉。
  // ⚠️ 勘误(2026-09-18 T05):原来钉的是 `for (const d of stuck) … settleDraw(d.tenantId, d.id…)`。
  // T05 把「一期一期跑到完」改成「按批轮询」(`lotteryTickSpec.runSettleRound`),那个循环不在了,
  // 这条守的事没变 —— 查出来的期次必须真的喂进结算。现在是三段接线,各钉一条:
  //   查出来的 `settling` → 聚合成 `facts` → `facts` 喂给轮询 → 轮询的 `settle` 调 `settleDraw`。
  // 把任何一段换成空数组 / 换成别的来源,对应那条就红(证伪见 verify/t05)。
  assert.match(body, /const facts = settlingFactsOf\(settling, /,
    '查出来的「结算中」期次没有被整理成本轮的期次事实 —— 查了不结算与不查一样,这是结算的唯一入口');
  assert.match(body, /await runSettleRound\(facts, \{/,
    '本轮的期次事实没有喂进按批轮询 —— 查了不结算与不查一样,这是结算的唯一入口');
  assert.match(body, /settle: \(d, maxBatches\) => settleDraw\(d\.tenantId, d\.id[,)]/,
    '按批轮询分到的期次没有被喂给 settleDraw —— 分到了也不结');
});

// ── ③ 服务层 → 接口 → 页面:那个字段名三处必须是同一个(纪律 ②⁗ 接线)──────────

test('③ 接线:页面读的那个字段名 = 服务层返回的那个(纯函数守卫不覆盖接线)', () => {
  // **名字从服务层的返回类型里取出来**,不在守卫里手抄一份 —— 手抄的话,改名时
  // 守卫和页面会一起写着旧名字,而断言仍然成立(守卫与被验对象同源,纪律「对称抵消」)。
  const sig = regionFrom(LOTTERY, 'export async function reviewDraw', '{\n  const outcome', '守卫③ reviewDraw 签名');
  const m = /approvals: number; required: number; (\w+): boolean/.exec(sig);
  assert.ok(m, `守卫③:reviewDraw 的返回类型不再是 { approvals, required, <布尔> } 的形状,守卫已失去目标:\n${sig}`);
  const field = m[1];
  assert.notEqual(field, 'settled',
    '这个布尔字段还叫 settled —— 审核那一下之后期次是「结算中」而不是「已结算」,'
    + '留着旧名字会让接口与页面照着旧语义说话(页面原来提示「审核通过,已结算」)');

  const page = read('src/app/admin/lottery/LotteryClient.tsx');
  assert.match(page, new RegExp(`j\\.data\\.${field}\\b`),
    `页面没读服务层返回的 \`${field}\` —— 读错名字拿到的是 undefined,于是审核通过了却提示「已审核(2/2)」,运营会以为没生效再点一次`);
  assert.doesNotMatch(codeOnly(page), /j\.data\.settled\b/,
    '页面还在读旧字段 settled —— 它已经不存在了,这一行恒为 falsy');

  const route = read('src/app/api/admin/lottery/draws/[id]/route.ts');
  const reviewBranch = regionFrom(route, "if (action === 'review')", "if (action === 'reject')", '守卫③ review 接口分支');
  assert.match(reviewBranch, new RegExp(`r\\.${field}\\b`),
    `审计留痕没记 \`${field}\` —— 事后翻审计的人会把「结算中」读成「已结算」`);
  assert.doesNotMatch(codeOnly(reviewBranch), /r\.settled\b/, '审计留痕还在记旧字段 settled');
});

// ── ④ 页面提示与「结算中」的呈现 ────────────────────────────────────────────

test('④ 页面:审核通过提示「结算中」,且 SETTLING 的期次留在列表里', () => {
  const page = read('src/app/admin/lottery/LotteryClient.tsx');
  assert.match(page, /审核通过,结算中/,
    '审核成功的提示没说「结算中」—— 说「已结算」是假话(钱还没到),说「已审核」运营会以为没生效');
  const filter = regionFrom(page, 'const pending = draws.filter', '\n', '守卫④ 列表筛选');
  assert.match(filter, /'SETTLING'/,
    '「结算中」的期次被这张表筛掉了 —— 审核通过之后那一行会在运营眼前凭空消失几十秒,比不动更糟');
});

test('④ᵃ 结算完成要自己刷新,并且**把「已开奖」说出来**', () => {
  const page = read('src/app/admin/lottery/LotteryClient.tsx');
  const hook = codeOnly(regionFrom(page, 'function useSettlingPoll', '\n// ── 录入 / 审核', '守卫④ᵃ 轮询 hook'));
  // 只在真有 SETTLING 行时轮。⚠️ **这条不能只断言那个表达式存在**:证伪时把
  // `if (!settling) return;` 整行删掉(于是变成常驻每 5 秒打接口),`draws.some(...)` 仍然在
  // ——它还被依赖数组用着,断言照样成立。所以要钉的是**它真的当了闸**:那道 return 必须
  // 紧挨在 setInterval 前面。
  assert.match(hook, /draws\.some\(\(d\) => d\.status === 'SETTLING'\)/,
    '轮询不再以「页面上有没有结算中的行」为条件');
  assert.match(hook, /if \(!settling\) return;\s*const t = setInterval\(reload,/,
    '「没有结算中的行就不轮」那道闸没了 —— 这一页会常驻每几秒打一次接口,而绝大多数时候没有任何东西在变');
  assert.match(hook, /clearInterval/, '没有清理定时器 —— 结算完还在打接口');
  // 这张表是待办列表,一期结算完就从表里走掉 ——「行不见了」不等于「办成了」。
  // 实机撞到:轮询确实撤走了那一行,而屏幕上从头到尾没出现过「已开奖」三个字。
  assert.match(hook, /已开奖/,
    '结算完成没有任何一处说出「已开奖」—— 待办表里那一行只是消失,与「点了之后不知道办没办成」是同一种焦虑');
});

// ── ⑤ 时间锚不会被结算过程刷新(这一条是护栏能不能成立的前提)────────────────

test('⑤ settleDraw 整个过程一行都不写 LotteryDraw —— 否则滞留计数永远是 0', () => {
  // 滞留计数用 `updatedAt` 当「进入 SETTLING 的时刻」,而 `@updatedAt` 每次 update 都刷新。
  // 只要结算过程中写过这一行,那个数就会被不断推后、**永远是 0**:守卫全绿而护栏形同虚设
  // (纪律 ②⁶:「走到那一行」还不够,初始状态要能显出差异)。
  // T05(2026-09-18)之后滞留判据改成「10 分钟没有进展」= max(注单 settledAt, 期次 updatedAt),
  // `updatedAt` 仍是**一注没结时的兜底**;轮询排序也读它 —— 结算过程若写了这一行,大期次的进展时刻
  // 会被刷成「刚有进展」而永远排到最后,同样要靠这条钉住。
  const body = codeOnly(regionFrom(LOTTERY, 'export async function settleDraw', 'async function finalizeDraw', '守卫⑤ settleDraw'));
  assert.doesNotMatch(body, /lotteryDraw\.(?:update|updateMany|upsert)\s*\(/,
    'settleDraw 里出现了对 LotteryDraw 的写入 —— 它会把 updatedAt 一路刷新,'
    + '于是「结算中滞留超 10 分钟」永远数不出东西来,而这条护栏是后置结算唯一的信号');
  // 离开 SETTLING 的那一次写入(finalizeDraw 的原子抢占)必须仍然是 SETTLING→SETTLED:
  // 它只把行**移出** SETTLING,不会把还在 SETTLING 的行的时钟往前推。
  // 终点锚(T06b 改):原来是紧跟在后面的 `accruePostSettlement`,那个函数随结算后效果改由订阅者做而删除;
  // 现在紧跟 `finalizeDraw` 的是即时投递的 `dispatchLotterySettledNow`。锚丢了 `regionFrom` 会直接红,不会切出空串。
  const fin = codeOnly(regionFrom(LOTTERY, 'async function finalizeDraw', '\nasync function dispatchLotterySettledNow', '守卫⑤ finalizeDraw'));
  assert.match(fin, /status:\s*'SETTLING'[\s\S]{0,200}status:\s*'SETTLED'/,
    'finalizeDraw 那条写入不再是 SETTLING→SETTLED 的原子抢占 —— 时间锚的推理与「同一期只结算一次」都建立在它上面');
});

// ── ⑥ 滞留降级判据:两个方向 + 阈值两处对得上 ────────────────────────────────

test('⑥ 阈值 10 分钟在代码与文案里对得上 —— 两处各写一份,改一处会静默漂', () => {
  assert.match(TICK_SPEC, /export const STALE_SETTLING_MS = 10 \* 60_000;/,
    '滞留阈值常量变了(或改名了)—— cronDegraded 那句话里的「10 分钟」会跟着说假话');
  // T05 起文案分「卡住 / 积压」两句,两句各钉一条(纪律 ②⁷:合成一条的话漂掉一句照样绿)。
  const stuck = TICK_DEGRADED({ staleSettling: 1, settleBudgetExhausted: false }) ?? '';
  assert.match(stuck, /10 分钟/,
    '「卡住」那句降级文案里没有「10 分钟」—— 运维看到黄灯不知道这是多久之前的事,而这个数只有代码里那一处说得准');
  const backlog = TICK_DEGRADED({ staleSettling: 1, settleBudgetExhausted: true }) ?? '';
  assert.match(backlog, /10 分钟/,
    '「积压」那句降级文案里没有「10 分钟」—— 运维看到黄灯不知道这是多久之前的事,而这个数只有代码里那一处说得准');
});

test('⑥ᵈ 推翻指针:STALE_SETTLING_MS 与 cronDegraded 的判据注释都指向 PRD §3.4(推翻 D-189)', () => {
  // 旧判据「结算中超过 10 分钟」被 PRD 2026-09-17-lottery-settle-throughput §3.4 推翻。
  // 两处注释不留指针的话,下一个人读到 D-189 的原始记录会以为旧判据还有效,把它「修」回去。
  const lotteryNote = regionFrom(TICK_SPEC, '「结算中」**多久没有进展**算不正常', 'export const STALE_SETTLING_MS', '守卫⑥ᵈ STALE_SETTLING_MS 注释');
  assert.match(lotteryNote, /推翻 D-189,见 PRD 2026-09-17-lottery-settle-throughput §3\.4/,
    'STALE_SETTLING_MS 那段注释没有推翻指针');
  const cron = read('src/lib/cronDegraded.ts');
  const cronNote = regionFrom(cron, '第四条 `staleSettling`', "'lottery-tick': (s, reader) =>", '守卫⑥ᵈ cronDegraded 判据注释');
  assert.match(cronNote, /推翻 D-189,见 PRD\s*(?:\/\/\s*)?2026-09-17-lottery-settle-throughput §3\.4/,
    'cronDegraded 的 lottery-tick 判据注释没有推翻指针');
});

test('⑦ 滞留判据读「最近一次进展」,不再按 updatedAt 数 —— 分轮中每轮都在推进的大期次不许被报成卡住', () => {
  // 纯函数的两个方向由 `test/lotteryTickSpec.test.ts` 钉;这里钉**接线**(纪律 ②⁗):
  // tick 里算 staleSettling 的那一行必须走 `isStaleSettling`,且不许再有按 updatedAt 计数的写法。
  const body = codeOnly(fnBody(LOTTERY, 'runLotteryTick', '守卫⑦ runLotteryTick'));
  assert.match(body, /const staleSettling = settleRound\.remaining\.filter\(\(d\) => isStaleSettling\(d, now, STALE_SETTLING_MS\)\)\.length;/,
    'staleSettling 不再按「最近一次进展」判 —— 分轮续跑之下大期次每轮都在推进,按别的口径会被误报成卡住');
  assert.doesNotMatch(body, /status:\s*'SETTLING',\s*updatedAt:/,
    'tick 里又出现了「结算中 + updatedAt」的计数 —— 那是 D-189 的旧判据,已被 PRD 2026-09-17 §3.4 推翻');
});

test('⑧ 本轮结算预算从结算阶段开始计时,不含前面的封盘与开盘', () => {
  // 计时起点挪到 tick 开头的话,封盘开盘慢的那一轮结算能力就被吃掉 —— 大期次那一轮一批都分不到
  // (首批保底除外),而页面上看起来只是「这一轮结得少」。钉三件事的**先后**:开盘循环 → 计时起点 → 捡结算中期次。
  const body = codeOnly(fnBody(LOTTERY, 'runLotteryTick', '守卫⑧ runLotteryTick'));
  const iLanes = body.indexOf('openDueDraws(');
  const iStart = body.indexOf('const settleStart = settleClock();');
  const iPick = body.indexOf('const settling = await prisma.lotteryDraw.findMany(');
  assert.ok(iLanes >= 0 && iStart >= 0 && iPick >= 0, `守卫⑧ 锚点丢了(开盘 ${iLanes} / 计时起点 ${iStart} / 捡期次 ${iPick})`);
  assert.ok(iLanes < iStart, '结算预算的计时起点挪到了封盘开盘之前 —— 那两步的耗时会被算进结算预算');
  assert.ok(iStart < iPick, '结算预算的计时起点在捡期次之后 —— 聚合查询的耗时没算进本轮结算');
  assert.equal(body.split('settleClock()').length - 1, 2,
    '本轮结算的计时应恰好两处(起点 + 耗时),多出来的一处可能是又开了一个计时起点');
});

test('⑥ᵃ 结算中滞留要黄 —— 玩家奖金还没派出去,而后台看不出异常', () => {
  const okTick = { closed: 1, opened: 1, resumed: 0, laneErrors: 0, settleErrors: 0, staleClosed: 0, staleSettling: 0, firstError: null };
  // T05 起分「卡住 / 积压」两句,两句逐条各钉(纪律 ②⁷)。
  for (const exhausted of [false, true]) {
    const msg = TICK_DEGRADED({ ...okTick, staleSettling: 2, settleBudgetExhausted: exhausted }) ?? null;
    const label = exhausted ? '积压' : '卡住';
    assert.ok(msg, `「${label}」:有 2 期结算中超过阈值没有进展,这一轮却判成正常 —— 页面继续显示绿灯,`
      + '而后置结算之后这条任务是结算的唯一入口,它停了就是「后台一切正常、玩家奖金一分不到」');
    assert.match(msg, /奖金/, `「${label}」文案没说清后果是「钱没到」—— 运维会当成一个技术错误放着`);
    assert.match(msg, /结算中/, `「${label}」文案没点出是哪一档状态卡住了`);
    assert.match(msg, /不需要运营动手|不需要人/, `「${label}」没说清这一档没有人工动作 —— 运营会去后台找一个不存在的「重试结算」按钮,`
      + '而那个按钮真加上去就是双付的入口');
  }
});

test('⑥ᶜ lottery-tick 的降级文案里不许有 markdown —— 服务状况页会原样显示星号', () => {
  // 2026-09-12 T03 实机当场撞到:这句话里写了 `**不需要运营动手**`,而它最后落在服务状况页的
  // antd `<Text>` 里 —— 页面上就是两对**字面星号**。这是 change-discipline「渲染 = 不看也知道」
  // 那一行记的第一条教训(常量里的 markdown 进 antd Text),而上面那条断言只查关键词、**看不见星号**,
  // 所以修完必须再补这一条,否则下一个人加判据时会原样再犯。
  // 只判 lottery-tick 这一条任务的四档:别的任务的文案里有同样的形态(EliteHubz 勾对那几句),
  // 那是别人的判据,归它自己的单处理 —— 在这里连坐会红在正确的代码上。
  const all = [
    { settleErrors: 1, firstError: 'x' }, { laneErrors: 1 }, { staleClosed: 1 }, { staleSettling: 1 },
    // T05(2026-09-18):滞留分「卡住 / 积压」两句,积压那句同样落在服务状况页。
    { staleSettling: 1, settleBudgetExhausted: true },
    // T04(2026-09-13)加的两档,同一条判据:这两句同样落在服务状况页的 antd `<Text>` 里。
    { staleEntered: 1 }, { venueResolveErrors: 1, venueFirstError: 'x' },
  ].map((s) => TICK_DEGRADED(s) ?? '');
  for (const [i, msg] of all.entries()) {
    assert.doesNotMatch(msg, /\*\*|`/,
      `lottery-tick 第 ${i + 1} 档的降级文案里出现了 markdown —— 服务状况页不解析它,运营看到的是字面星号 / 反引号:${msg}`);
  }
});

test('⑥ᵇ **正常的一轮不许黄** —— 刚进「结算中」的期次是正常状态,不是异常', () => {
  const okTick = { closed: 1, opened: 1, resumed: 0, laneErrors: 0, settleErrors: 0, staleClosed: 0, staleSettling: 0, firstError: null };
  // 这个方向与「该黄的黄」一样重要,而且后果更糟:一页里只要有一行永远黄着,整页就没人看了
  // (cronDegraded.ts 文件头的原话)。审核通过后期次进 SETTLING 是**每一期都会发生**的正常状态,
  // 按它标黄的话这张卡会常年黄着。
  assert.equal(TICK_DEGRADED({ ...okTick }) ?? null, null,
    '正常的一轮被判成了降级 —— 这一行会永远黄着,把真信号埋掉');
  assert.equal(TICK_DEGRADED({ ...okTick, resumed: 3 }) ?? null, null,
    '本轮续跑了 3 期(那正是它的本职)被判成降级 —— 只有「跑完之后仍然滞留」才算异常');
});
