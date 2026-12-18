import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { canClaimRebate } from '../src/lib/rebateClaimSpec';

// 返水开关语义 + 领取闸的守卫(2026-09-04,审计 #4 / #11)。
//
// ── 守的是什么 ───────────────────────────────────────────────────────────
// #4:租户后台一关 VIP,玩家**已经打码挣到、还没领走**的返水当场既看不见也领不了。
//     而同一体系里的返佣开关是相反语义(`referralConfig.referralEnabled` 的注释:
//     「关掉只停新的计提,不动已经算出来的待结算佣金 —— 那笔钱是推广人已经挣到的,
//     开关是运营策略,不是没收工具」)。返水这一半没人写下来,于是写成了「关掉 = 没收」。
// #11:门槛配成 0 时 `0 >= 0` 为真 → 可领取 $0 的玩家看到一个亮着的按钮,点了报错。
//
// ── 落点各钉一条,不合并 ─────────────────────────────────────────────────
// 这件事有**五个会各自出错的单位**:接口 GET、接口 POST、计提侧两个闸、玩家页。
// 合并成一条「至少有一处对」的正则之后,删掉其中一处照样绿(纪律 ②⁷)。

const ROUTE = 'src/app/api/vip/rebate/claim/route.ts';
const PAGE = 'src/app/(promo)/rebate/RebateCenter.tsx';
const ACCRUAL = 'src/lib/rebateAccrual.ts';

/** 去注释:本批的注释里大量出现 `vipEnabled` / `accrualStopped`,不滤掉的话守卫会被自己的说明喂饱。 */
function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

// ── #4 ────────────────────────────────────────────────────────────────────

test('#4 落点①:GET 不再因为 VIP 关闭就拒绝返回返水三数字', () => {
  const get = regionFrom(codeOf(ROUTE), 'export async function GET()', 'export async function POST()',
    '返水开关守卫:找 GET 处理函数');
  // 前置断言:切出来的确实是那段(不是空串、不是别的函数)。
  assert.match(get, /rebateOverview\(/, 'GET 里没有 rebateOverview —— 锚点多半切错了,守卫会空转');
  // 注意判据是「不许**据此提前返回**」,不是「不许提到 vipEnabled」——
  // GET 现在正当地读它来算 accrualStopped(见落点③)。
  assert.doesNotMatch(get, /if\s*\(!vipEnabled\([^)]*\)\)\s*return/,
    'GET 又按 VIP 开关提前返回了 —— 关掉 VIP 之后玩家看不见自己已经挣到的返水,这正是审计 #4');
  assert.doesNotMatch(get, /enabled:\s*false/,
    'GET 又会返回 enabled:false —— 玩家页会整页显示「返水暂未开放」,存量返水连数字都看不到');
});

test('#4 落点②:POST 不再因为 VIP 关闭就拒绝领取存量', () => {
  const post = regionFrom(codeOf(ROUTE), 'export async function POST()', null,
    '返水开关守卫:找 POST 处理函数');
  assert.match(post, /claimRebate\(/, 'POST 里没有 claimRebate —— 锚点多半切错了,守卫会空转');
  assert.doesNotMatch(post, /vipEnabled/,
    'POST 又按 VIP 开关拦了 —— 已经挣到的返水领不出来,开关成了没收工具');
});

// ── 2026-09-07(战役 T04,PRD D-1):**计提的闸换人了** ──────────────────────
// 返水有了自己的开关 `config.rebate.enabled`,VIP 总开关**不再连带停返水**。
// 所以落点④⑤的判据从「必须被 VIP 开关闸住」翻成「**不许**再被 VIP 开关闸住、
// 必须被返水自己的开关闸住」——**两个方向都钉**:只钉新的那半,把旧的 `vipEnabled`
// 再加回去照样绿,而那正好是这次要拆掉的耦合。
//
// 落点③跟着改:`accrualStopped` 是**给玩家看的那句话**,它必须与计提侧读同一个函数。
// 各读各的形态是「页面说停了、钱照发」(或反过来),而两处代码单看都对。
// #4 本身(停的是计提、不是已经挣到的钱)一个字没变,由落点①②⑥继续钉着。

test('#4 落点③:`accrualStopped` 真的进了响应体,且与计提侧同源(PRD D-1)', () => {
  const get = regionFrom(codeOf(ROUTE), 'export async function GET()', 'export async function POST()',
    '返水开关守卫:找 GET 处理函数');
  // 判据是「进了 jsonOk 的对象」——只断言文件里出现过这个名字的话,
  // 把返回那一行删掉、变量声明处还留着同名字符串,守卫照样绿。
  const body = regionFrom(get, 'return jsonOk({', '});', '返水开关守卫:找 GET 的响应体');
  assert.match(body, /accrualStopped:\s*!rebateEnabledOf\(tenant\.config\)/,
    '响应体里没有 accrualStopped(或它不再由返水自己的开关推出)—— 玩家页会说反话');
  assert.doesNotMatch(body, /accrualStopped:\s*!vipEnabled/,
    'accrualStopped 又读回 VIP 开关了 —— 关掉 VIP 之后页面说「已停止计提」,而计提照跑');
});

test('#4 落点④:实时计提被**返水自己的开关**闸住,且不再看 VIP 开关(PRD D-1)', () => {
  const fn = regionFrom(codeOf(ACCRUAL), 'export async function accrueRealtimeRebate', 'export async function settleDailyRebate',
    '返水开关守卫:找实时计提');
  assert.match(fn, /if\s*\(!rebateEnabledOf\(tenant\.config\)/,
    '实时计提丢了返水开关闸 —— 关掉返水的租户仍会继续产生新返水');
  assert.doesNotMatch(fn, /vipEnabled/,
    '实时计提又被 VIP 开关闸住了 —— PRD D-1 明写「VIP 关掉不再连带停返水」');
});

test('#4 落点⑤:日结计提同样只看返水开关', () => {
  const fn = regionFrom(codeOf(ACCRUAL), 'export async function settleDailyRebate', null,
    '返水开关守卫:找日结计提');
  assert.match(fn, /!rebateEnabledOf\(tenant\.config\)/,
    '日结计提丢了返水开关闸 —— 关掉返水的租户次日仍会被结出一批返水');
  assert.doesNotMatch(fn, /vipEnabled/,
    '日结计提又被 VIP 开关闸住了 —— PRD D-1 明写「VIP 关掉不再连带停返水」');
});

test('#4 落点⑥:玩家页真的读了 accrualStopped,且任何一档都还领得走', () => {
  const page = codeOf(PAGE);
  // ① 字段有人读 —— 接口加了个字段而没人消费,就是「假配置面」。
  assert.match(page, /claim\?\.accrualStopped|claim\.accrualStopped/,
    '玩家页没有消费 accrualStopped —— 接口白加了一个字段,页面仍会显示「返水暂未开放」');

  // ② **勘误(2026-09-07,战役 T07)**:这里原来切的是 `if (!view.enabled) {` 那个分支,
  //    钉「VIP 关闭时领取卡片还在」。T07 把那个分支整个去掉了 —— 返水改按场馆定价之后,
  //    比例表的行来自场馆表、费率来自 `config.rebate`,两样都与 VIP 无关,
  //    所以这一页不再按 VIP 开关分岔(「VIP 关着看不到比例表」这条旧行为一并消失)。
  //    锚点没了,`regionFrom` 会直接红 —— 那正是它该有的行为,不是代码没问题。
  //
  //    改钉**更强的一条**:领取卡片与比例表**无条件渲染**,页面里不许再出现按 `view.enabled`
  //    分岔的返回。合并成「至少渲染了领取卡片」的话,把比例表挪回分支里照样绿(纪律 ②⁷),
  //    所以两样各钉一条。
  assert.match(page, /<MyRebateCard claim=\{claim\} onClaimed=\{loadClaim\} \/>/,
    '领取卡片不再是无条件渲染 —— 某一档的玩家会看得见余额却领不走(#4 的原形态)');
  // 2026-09-11 返水页改版:比例表多了一个「明细 ›」回调(onDetail),形状放宽到允许附加属性。
  // 守的仍是「比例表无条件渲染」—— 下面那条「整页不许读 view.enabled」原样钉着。
  assert.match(page, /<RebateTable view=\{view\}(?: [^>]*)? \/>/,
    '比例表不再是无条件渲染 —— VIP 关着的租户返水照常计提,玩家却看不到按什么比例算');
  // ⚠️ 上面那两条**只证明这两个组件出现过**,证明不了它们是无条件渲染的:
  //    证伪时把比例表改成 `{view.enabled && <RebateTable …/>}`,两条照样绿。
  //    所以再钉一条**与它们无关的事实**:这一页整个不许再读 `view.enabled`
  //    (只写 `if (!view.enabled)` 是不够的 —— `&&` 这种写法绕得过去)。
  assert.doesNotMatch(page, /view\.enabled/,
    '这一页又按 VIP 开关分岔了 —— PRD D-1 之后返水与 VIP 无关,分岔出来的那一档必然与另一档漂');

  // ③ 两种停因各说各话:停了要说「已停止计提」,没停不许说。
  assert.match(page, /返水已停止计提/, '真停了的时候没说清 —— 玩家会以为返水还在照常累积');
  assert.match(page, /\{claim\.accrualStopped && \(/,
    '「已停止计提」不是按开关条件渲染的 —— 没停却说停了,是另一半反话');
});

// ⑦ 比例表那一侧也要说同一句话(与⑥的领取卡片是**两个会各自出错的落点**)。
test('#4 落点⑦:比例表顶部按返水开关说话,且「今日已打」照显示', () => {
  const shared = codeOf('src/app/(promo)/vip/shared.tsx');
  assert.match(shared, /view\.rebateAccrualStopped/,
    '比例表没有读返水开关 —— 停了之后玩家仍会以为下面这些比例照常在发');
  assert.match(shared, /返水已停止计提/, '比例表停了不说话');
  // PRD §3.3:停的是新计提,**今日已打照显示**。藏起来玩家会以为连打过的都不算了。
  // 2026-09-11 返水第二期:阶梯卡片照已批示意图改成「今日 $X · 下一档 $Z」+ 进度条(原来那句
  // 「今日在这个场馆已打」随旧档位明细一起换掉),等级定价的场馆写「今日有效投注」。
  // 判据不变 ——**今日的数不受返水开关影响**,只有「再打多少」那句话在停了之后不说。
  const iFn = shared.indexOf('function TierProgress(');
  // 勘误(2026-09-23):区间终点原是已删除的 `RebateDetail`(电脑端内嵌明细,PO 定照 PC 原型删掉),改用紧随其后的 `RebateDayHeader`。
  const iEnd = shared.indexOf('export function RebateDayHeader', iFn);
  assert.ok(iFn > 0 && iEnd > iFn, '前置断言:冲档进度组件没找到 —— 这条守卫在空转');
  const prog = shared.slice(iFn, iEnd);
  const iToday = prog.indexOf('<span>今日 <b');
  const iStop = prog.indexOf('{!stopped && (');
  assert.ok(iToday > 0 && iStop > 0, '前置断言:冲档进度的两个锚点丢了 —— 这条守卫在空转');
  assert.ok(iToday < iStop,
    '「今日已打」被放进了返水开关的条件里 —— 返水关闭时它照样要显示(PRD §3.3 明写)');
  assert.match(shared, /今日有效投注 <b/, '等级定价场馆的「今日有效投注」没了 —— 返水关闭时它照样要显示');
});

// ── #11 ───────────────────────────────────────────────────────────────────

test('#11 行为:门槛配成 0 时,可领取为 0 不许算作可领', () => {
  // 这一组是**行为**断言:grep 源码分不出 `>=` 改坏前后的差别(纪律 ②ˣ)。
  assert.equal(canClaimRebate(0n, 0n), false, '门槛 0 + 可领取 0 → 按钮会亮着,点了必然报错(审计 #11 的原形态)');
  assert.equal(canClaimRebate(1n, 0n), true, '门槛 0 + 有 1 分可领 → 应当可领');
  assert.equal(canClaimRebate(0n, 1000n), false, '有门槛 + 可领取 0 → 不可领');
  assert.equal(canClaimRebate(500n, 1000n), false, '有门槛 + 未达门槛 → 不可领');
  assert.equal(canClaimRebate(1000n, 1000n), true, '恰好达门槛 → 可领(边界含等号,别顺手改成 >)');
  assert.equal(canClaimRebate(5000n, 1000n), true, '超过门槛 → 可领');
});

test('#11 接线:接口的 canClaim 必须走这份纯判定,不许在路由里另写一套', () => {
  // 纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
  const get = regionFrom(codeOf(ROUTE), 'export async function GET()', 'export async function POST()',
    '返水领取闸守卫:找 GET 处理函数');
  assert.match(get, /canClaim:\s*canClaimRebate\(ov\.claimableCents,\s*ov\.minClaimCents\)/,
    '路由的 canClaim 没走 canClaimRebate —— 判定又有了第二份实现,门槛 0 的边界会再漂回去');
});

test('#11 判定在服务端:前端不许是唯一的闸', () => {
  // 只在前端 `disabled` 上加条件等于没拦(直接 POST 就绕过去了)。
  // 所以这条钉的是**接口**那一侧还在:上一条钉了接线,这条钉它没被挪去客户端。
  const route = codeOf(ROUTE);
  assert.match(route, /from '@\/lib\/rebateClaimSpec'/, '接口不再引用领取判定纯层');
  const page = codeOf(PAGE);
  assert.match(page, /disabled=\{busy \|\| !claim\.canClaim\}/,
    '玩家页的按钮不再读服务端的 canClaim —— 前端自己算一套的话,两边会漂');
});
