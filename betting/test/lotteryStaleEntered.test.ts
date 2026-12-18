import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { degradedTable } from '../src/lib/cronDegraded';
// 2026-09-18(T10,D-307 / D-308):待录号 / 待审核 / 积压 / 卡住四档只在**实例形态**的文案里出现 ——
// 中心托管下它们不进平台文案,改由租户服务状况页按本租户实时算(`test/tenantCronVisibility.test.ts` 钉中心托管那一半)。
// 本文件断的是这四档的**措辞**,措辞只活在实例那份表里,所以读 `degradedTable('instance')`,不读随本机部署形态变的 `DEGRADED_OF`。
const TICK_DEGRADED = degradedTable('instance')['lottery-tick'];
import { staleEnteredRemedy, staleClosedRemedy, reviewersShortfall } from '../src/lib/lotteryDrawActions';
import { regionFrom, fnBody } from './sliceAt';

// ─────────────────────────────────────────────────────────────────────────────
// 「已录号、没人审核」也要有信号;审核人数凑不齐时保存要提示(战役「六合彩修复」T04,2026-09-13)。
//
// 修前(betting_test 实测,`docs/campaigns/2026-09-11-六合彩修复/verify/t04/00-修前复现.txt`):
// 库里 1 期「已录号、录号 3 小时前」,tick 摘要里**没有这一档**,降级判定一个字没提「待审核」。
// 期次一录完号就从「超期」里消失了,而没人审核的话它与没人录号一样冻着玩家的钱。
// ─────────────────────────────────────────────────────────────────────────────

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOnly = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const LOTTERY = codeOnly(read('src/lib/lottery.ts'));
// 阈值 2026-09-18(T10)搬进纯层 lotteryTickSpec.ts,全仓只此一份;阈值断言读那里。
const TICK_SPEC = codeOnly(read('src/lib/lotteryTickSpec.ts'));

const okTick = {
  closed: 1, opened: 1, resumed: 0, laneErrors: 0, settleErrors: 0, staleClosed: 0, staleEntered: 0,
  staleSettling: 0, venueResolveErrors: 0, venueFirstError: null, firstError: null,
};

// ── 待审核超期:两个方向 ───────────────────────────────────────────────────

test('① 待审核超期 → 要黄:点名「待审核」、说清钱冻着、补救动作来自动作表', () => {
  const msg = TICK_DEGRADED({ ...okTick, staleEntered: 2 });
  assert.ok(msg, '2 期录完号超过 2 小时没人审核,判据却返回 null —— 这正是修前的零信号');
  assert.match(msg, /2 期录完开奖号超过 2 小时还没审核通过/, '没说清是几期、卡在哪一步');
  assert.match(msg, /待审核/, '没点名「待审核」—— 运营会拿着录号的指引去找按钮');
  assert.match(msg, /冻/, '没说清对玩家的后果是钱被冻着');
  assert.ok(msg.includes(staleEnteredRemedy()), '补救动作不是从「状态→动作」表生成的那一句');
  assert.doesNotMatch(msg, /\*\*|`/, '文案里有 markdown —— 服务状况页的 antd Text 会原样显示星号');
});

test('① 待审核超期 → 0 期不许黄;而且不许借用封盘那一句', () => {
  assert.equal(TICK_DEGRADED({ ...okTick }), null, '正常的一轮被判成了降级');
  const closedOnly = TICK_DEGRADED({ ...okTick, staleClosed: 1 }) ?? '';
  assert.doesNotMatch(closedOnly, /待审核/, '只有封盘待录号时说成了待审核 —— 两态要做的事不同');
});

test('① 两态同时发生 → 分成两句说,不合并', () => {
  const msg = TICK_DEGRADED({ ...okTick, staleClosed: 1, staleEntered: 1 }) ?? '';
  const parts = msg.split(';');
  assert.ok(parts.some((p) => /封盘超过 2 小时还没录开奖号/.test(p)) && parts.some((p) => /还没审核通过/.test(p)),
    `两态被压成了一句,或者少了一句:${msg}`);
  assert.ok(!parts.some((p) => /封盘超过/.test(p) && /还没审核通过/.test(p)), '两态挤在同一句里');
});

test('① 补救动作:从表里算,指向审核与退款两条路,且与封盘那一句不同', () => {
  const r = staleEnteredRemedy();
  assert.match(r, /开奖管理」审核通过/, '没指向「审核通过」');
  assert.match(r, /不能是录号人本人/, '「不能是录号人」没从表里的 notEnterer 推出来');
  assert.match(r, /申请作废/, '没给退款那条出口 —— 官方延期 / 取消开奖时审核那条路走不通');
  assert.notEqual(r, staleClosedRemedy(), '两态的补救动作一模一样 —— 待审核的期次上没有「录入开奖号码」可点');
  // 接线:降级句里读的是这个函数,不是一段抄出来的字面文字(抄的话表改了这句不跟着改)。
  const deg = codeOnly(read('src/lib/cronDegraded.ts'));
  assert.match(deg, /\$\{staleEnteredRemedy\(\)\}/, 'cronDegraded 那句话里没调 staleEnteredRemedy() —— 补救动作被写死了');
});

test('① 阈值:待审核沿用封盘那个 2 小时,文案里的「2 小时」与代码对得上', () => {
  assert.match(TICK_SPEC, /export const STALE_CLOSED_MS = 2 \* 60 \* 60_000;/, '封盘超期阈值变了 —— 两句文案里的「2 小时」会说假话');
  assert.match(TICK_SPEC, /export const STALE_ENTERED_MS = STALE_CLOSED_MS;/, '待审核的阈值不再沿用封盘那个 —— 文案里写死的「2 小时」可能对不上');
});

test('① tick 接线:按 ENTERED + enteredAt 数、结果进 summary', () => {
  const tick = fnBody(LOTTERY, 'runLotteryTick', 'T04 · runLotteryTick');
  assert.match(tick, /status: 'ENTERED', enteredAt: \{ lte: new Date\(now\.getTime\(\) - STALE_ENTERED_MS\) \}/,
    'tick 不再按「ENTERED 且录号时间超过阈值」数 —— 要么漏数(零信号),要么按 closeAt 数(封盘很久后才录号的期次一录完就误报)');
  const ret = tick.slice(tick.lastIndexOf('return {'));
  assert.match(ret, /\bstaleEntered\b/, 'tick 的返回值里没有 staleEntered —— 判据按名字读,读到的恒为 0');
});

// ── 审核人数凑不齐:提示不拦 ─────────────────────────────────────────────────

test('② 有审核权 2 人、配 2 人 → 给提示(录号人不能审自己录的那一期)', () => {
  const w = reviewersShortfall(2, 2);
  assert.ok(w, '2 人配 2 人没有提示 —— 录号的人自己也有审核权时,每一期都会卡在「待审核」');
  assert.match(w, /录号人不能审核自己录的期次/, '没说清为什么凑不齐');
  assert.match(w, /待审核/, '没说清后果');
  assert.match(w, /设置已保存/, '提示读起来像保存失败 —— 这一条只提示不拦');
  assert.match(w, /只影响之后新建的期次/, '没说清已建期次不受影响(人数在建期时快照)');
});

test('② 有审核权 2 人、配 1 人 → 不提示;3 人配 2 人 → 不提示', () => {
  assert.equal(reviewersShortfall(1, 2), null, '凑得齐也提示 —— 运营每次保存都会被一句假警告打扰');
  assert.equal(reviewersShortfall(2, 3), null);
});

test('② 配的比有审核权的总人数还多 / 一个审核人都没有 → 提示说到「每一期都会卡」', () => {
  assert.match(String(reviewersShortfall(3, 2)), /每一期都会卡在「待审核」/);
  assert.match(String(reviewersShortfall(1, 0)), /没有任何启用中的操作员有「开奖审核」权限/);
});

test('② 接口接线:先保存、再算人数、只在带人数时算、提示随成功响应返回(不拦)', () => {
  const route = codeOnly(read('src/app/api/admin/lottery/route.ts'));
  const put = regionFrom(route, 'export async function PUT', '\n}\n', 'T04 · 配置保存接口');
  // 锚点随 T13c 改:保存那一句从 `saveLotteryConfig(` 换成带行锁的写入口
  // `updateLotteryConfigLocked(`(放松项要在同一把锁内被还原成改前值)。判据不变。
  const iSave = put.indexOf('await updateLotteryConfigLocked(');
  const iCount = put.indexOf("countPermissionHolders(tid, 'lottery.review')");
  assert.ok(iSave > 0, '前置断言:没找到保存那一句 —— 锚点丢了');
  assert.ok(iCount > 0, '保存配置时没有数本租户有审核权的人 —— 凑不齐也不会有任何提示');
  assert.ok(iSave < iCount, '人数在保存之前算 —— 这一条要「只提示不拦」,算在前面就有人会顺手拿它挡保存');
  assert.match(put, /if \(parsed\.data\.reviewersRequired !== undefined\)/, '不带人数的保存(默认赔率模板)也在算 —— 那里弹审核人数提示是答非所问');
  assert.match(put, /reviewersShortfall\(merged\.reviewersRequired, /, '判定没走纯层那一个函数,或没按保存后的值判');
  // T13c 起响应里多了 `applied` / `pendingApproval`(共用的保存结果提示要读它们),
  // 所以这一条只钉「`warnings` 进了同一个成功响应」,不再钉整行字面量。
  assert.match(put, /return jsonOk\(\{[\s\S]*\bwarnings,/, '提示没随成功响应返回');
  assert.doesNotMatch(put.slice(iCount), /jsonError\(/, '算完人数之后出现了报错返回 —— 这一条只许提示,不许拦');
});

test('② 人数查询:带租户作用域、只数启用账号、谁有权限复用 hasPermission', () => {
  const src = codeOnly(read('src/lib/permissionHolders.ts'));
  assert.match(src, /where: \{ tenantId, status: 'ACTIVE' \}/, '人数查询没带租户作用域,或把停用账号也数进去了');
  assert.match(src, /hasPermission\(op, key\)/, '「谁有这把钥匙」没复用 hasPermission —— 另判一遍会漏掉租户超管');
});

test('② 页面接线:设置页保存成功后把提示显示出来', () => {
  const page = codeOnly(read('src/app/admin/lottery-config/LotteryConfigTabs.tsx'));
  const save = regionFrom(page, 'export function SettingsTab', 'const setPlay =', 'T04 · 设置页保存');
  assert.match(save, /for \(const w of \(j\.data\?\.warnings \?\? \[\]\) as string\[\]\) message\.warning\(w/,
    '接口返回了提示,页面没显示 —— 运营照样不知道人数凑不齐');
  assert.ok(save.indexOf("message.success('设置已保存')") < save.indexOf('message.warning(w'),
    '提示显示在「已保存」之前或替代了它 —— 读起来像保存失败');
});
