import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripComments } from './providerLandings';
import { regionFrom } from './sliceAt';
import {
  rebateEmptyReason, checkinEmptyReason, vipDisabledReason, rateBpsPct, xpDisplay,
  vipGrantsEmptyReason, rewardStatusText, REWARD_LABEL, VIP_REWARD_HISTORY_MAX,
} from '../src/lib/playerRewardsSpec';

// 360 抽屉「奖励」分块(2026-09-05,审计 #7):运营/客服查单个玩家的返水 / VIP 礼金 / 签到。
//
// 这一批守卫钉的是**一条铁律**:后台显示的数必须直接来自玩家自己看的那三个读函数,
// 后台一个都不许重算。后台照谓词再拼一遍的形态是「后台写着 4 款、玩家页空着」,
// 而两边代码单看都对(2026-08-16 实撞;规范:admin-design.md「后台显示『玩家看不看得到』时…」)。
//
// ⚠️ 三个落点**各钉一条,不合并成 `some`** —— 合并之后删掉其中一处照样绿,
// 那正是「至少还剩一处」而不是「每一处都有」(纪律 ②⁷)。

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

const LIB = 'src/lib/adminPlayerRewards.ts';
const ROUTE = 'src/app/api/admin/users/[id]/rewards/route.ts';
const DRAWER = 'src/app/admin/users/Profile360Drawer.tsx';
const PLAYER_ROUTE = 'src/app/api/vip/rewards/route.ts';
const SHARED = 'src/app/(promo)/vip/shared.tsx';
const HISTORY = 'src/lib/vipRewardHistory.ts';

/** 取数层的代码(去注释)—— 注释里会原样写出被禁的那些名字,不滤掉守卫会误红。 */
const libCode = () => stripComments(read(LIB));

// ── ① 三个玩家侧读函数,各钉一条「真的被调了」───────────────────────────────
// 判据是**调用表达式**(`await xxx(` + 从玩家侧模块 import),不是「文件里出现过这个名字」——
// 后者在注释里写一句就恒真。

for (const [label, fn, from] of [
  ['返水三数字', 'rebateOverview', './rebateClaim'],
  ['VIP 等级与礼金', 'vipCenterView', './vipView'],
  ['签到连签天数', 'getCheckinStatus', './checkin'],
] as const) {
  test(`奖励分块 · ${label} 直接调玩家侧的 ${fn},后台不许自己算`, () => {
    const code = libCode();
    assert.match(code, new RegExp(`import\\s*\\{[^}]*\\b${fn}\\b[^}]*\\}\\s*from\\s*'${from}'`),
      `${LIB} 没有从 ${from} 引入 ${fn} —— 那它显示的就不是玩家看到的那个数了`);
    assert.match(code, new RegExp(`\\b${fn}\\s*\\(`),
      `${LIB} 引了 ${fn} 却没有调用它(import 还在 = 守卫被一句 import 骗过去)`);
  });
}

// ── ② 反方向:取数层里不许出现「自己重算」的任何一条链 ─────────────────────
// ① 只能证明玩家侧函数被调过;**它证明不了显示出去的那个数就是它的返回值**。
// 有人完全可以调完不用、旁边再 aggregate 一遍。所以这一条从**能力**上封死:
// 取数层只准有一次数据库查询,就是那次「这个玩家属不属于这个租户」。
test('奖励分块 · 取数层只许有一次查询(租户归属),多一次就是在后台重算', () => {
  const code = libCode();
  const calls = [...code.matchAll(/\bprisma\.(\w+)\.(\w+)/g)].map((m) => `prisma.${m[1]}.${m[2]}`);
  assert.deepEqual(calls, ['prisma.user.findFirst'],
    `${LIB} 里的数据库调用应当**只有**租户归属那一次;多出来的每一次都是在重算玩家侧已经算过的数:${calls.join(' · ')}`);
});

test('奖励分块 · 取数层不许复制三条链自己的口径函数', () => {
  const code = libCode();
  // 这几个是「后台自己重拼一遍」时必然会用到的东西 —— 出现任一即为重算。
  //
  // ⚠️ **换了模型就要把新模型的取值函数补进这份名单**(2026-09-07 战役 T07)。
  // 返水从五层继承改成按场馆定价之后,原来那几个名字(`resolveRebate` 之流)在新模型下
  // 根本不会被用到 —— 也就是说:**后台完全可以用新模型的函数自己算一遍费率,而这条守卫
  // 一声不响**。名单钉的是「重算这件事」,不是某一批具体的符号,所以模型换代时它必须跟着换。
  // 新增的六个覆盖了新模型下重算所需的全部入口:取配置(`rebateBlockOf`)、
  // 取行(`listVenues` / `venueOfGame`)、取价(`venueRateConfig`)、装配(`buildRebateCategories`)、
  // 取封顶(`dailyCapCentsFor`)。
  for (const forbidden of [
    'rebateRateBps', 'resolveRebate', 'checkinSchedule', 'getVipTiers', 'tierAt', 'rebateDateKey',
    'rebateBlockOf', 'venueRateConfig', 'listVenues', 'venueOfGame', 'buildRebateCategories', 'dailyCapCentsFor',
  ]) {
    assert.doesNotMatch(code, new RegExp(`\\b${forbidden}\\s*\\(`),
      `${LIB} 调了 ${forbidden} —— 口径要从玩家侧那三个读函数的返回值里拿,不是在后台再解析一遍配置`);
  }
});

// ── ③ 租户作用域(隔离铁律)───────────────────────────────────────────────
// `getCheckinStatus` 只按主键查 User(玩家侧由会话保证租户),后台没有那层保证 ——
// 归属检查是这一块唯一挡得住跨租户读的地方,**它必须在三个读函数之前**。
test('奖励分块 · 先确认玩家属于本租户,再取数', () => {
  const code = libCode();
  assert.match(code, /findFirst\(\{\s*\n?\s*where:\s*\{\s*id:\s*userId,\s*tenantId:\s*tenant\.id/,
    `${LIB} 的归属查询必须同时带 id 与 tenantId —— 少了 tenantId,平台侧操作员能拿别的租户的 userId 读到数据`);
  const guardAt = code.indexOf('findFirst');
  for (const fn of ['rebateOverview', 'vipCenterView', 'getCheckinStatus']) {
    const callAt = code.indexOf(`${fn}(tenant`) >= 0 ? code.indexOf(`${fn}(tenant`) : code.indexOf(`${fn}(user`);
    assert.ok(callAt > guardAt, `${fn} 在租户归属检查之前就被调了 —— 检查等于没做`);
  }
  assert.match(code, /if \(!user\) return null;/,
    `${LIB} 查不到人时必须 return null(路由据此回 404);往下走的话就是拿别租户的 userId 照常取数`);
});

// ── ④ 不新开权限键:与 360 画像同一把钥匙 ────────────────────────────────
test('奖励分块 · 沿用 360 抽屉的权限,不新开权限键', () => {
  const route = stripComments(read(ROUTE));
  assert.match(route, /adminScope\('users\.view',\s*\{\s*tenantOnly:\s*true\s*\}\)/,
    `${ROUTE} 必须与 profile360 同权限(users.view + tenantOnly)—— 换了钥匙就等于新开了一个权限面`);
  assert.match(route, /playerRewardsView\(tenant,\s*params\.id\)/,
    `${ROUTE} 必须把租户对象传下去,而不是自己拼 where`);
  assert.match(route, /jsonOk\(data\)/, `${ROUTE} 必须把取数层的结果原样返回 —— 中间再加工一次就是又一个重算的机会`);
});

// ── ⑤ 空态说得出是哪一步没做(禁止裸「暂无数据」)─────────────────────────
// admin-design.md 明令禁止裸「暂无数据」:运营看到它不知道该去翻开关还是去看打码,
// 而这两件事去的是完全不同的页面。判定抽在纯层,这里**喂真实数据形状真跑**
// —— grep 源码永远证明不了 `if` 里那个符号此刻指的是什么(纪律 ②ˣ)。

test('空态 · 返水:三种原因各指一个不同的落点,且顺序不许颠倒', () => {
  // 有计提 = 不是空态,一个字都不该说。
  assert.equal(rebateEmptyReason({ totalCents: 1n, accrualStopped: false, rateRowCount: 3 }), null);
  assert.equal(rebateEmptyReason({ totalCents: 1n, accrualStopped: true, rateRowCount: 0 }), null,
    '关掉返水不等于返水没有 —— 已挣到的照常显示(审计 #4:开关只停计提,不没收)');

  // **顺序承重**:开关关着时,「有没有费率行」回答不了运营的问题 —— 费率可能配得好好的,
  // 而一分不发的原因是开关。两条判据把顺序调过来,这一组就会被说成「去配费率」,
  // 运营翻遍费率页也不会发现开关是关的。
  // ⚠️ 第一版这里喂的是 `rateRowCount: 3`,**颠倒顺序照样绿**:那一组两条路径同值
  //(纪律 ②⁶:走到了不够,还要能显出差异)。
  const off = rebateEmptyReason({ totalCents: 0n, accrualStopped: true, rateRowCount: 0 })!;
  assert.equal(off.step, 'switch',
    '开关关着 + 没有费率行时被说成「去配费率」—— 判定顺序颠倒了,开关必须排在费率之前');
  // **勘误(2026-09-07,战役 T07)**:这一档原来读的是 VIP 总开关,而 PRD D-1 把返水
  // 从 VIP 上摘了下来 —— VIP 关着的租户返水照常计提,照旧文案去翻 VIP 开关只会白跑一趟。
  assert.doesNotMatch(off.text, /VIP/,
    '返水的空态又去指 VIP 开关了 —— D-1 之后 VIP 关着不等于返水停了(勘误见 playerRewardsSpec)');
  const noRate = rebateEmptyReason({ totalCents: 0n, accrualStopped: false, rateRowCount: 0 })!;
  assert.equal(noRate.step, 'config');
  const noBet = rebateEmptyReason({ totalCents: 0n, accrualStopped: false, rateRowCount: 3 })!;
  assert.equal(noBet.step, 'player');

  const texts = [off.text, noRate.text, noBet.text];
  assert.equal(new Set(texts).size, 3, '三种原因说的是同一句话 —— 那和裸「暂无数据」没有区别');
  for (const t of texts) {
    assert.doesNotMatch(t, /暂无数据/, '空态文案不许是裸「暂无数据」');
    assert.ok(t.length >= 20, `空态文案太短、说不出下一步:${t}`);
  }
});

// ── ⑤ᵇ 返水侧不许用「打码」指流水(裁决 D-93,战役「打码实时读配置」T04)─────────
//
// 同一个词在玩家眼前有两个意思:返水的「打码 $5」是**流水**,奖金的「打码 3×」是
// **解锁条件** —— PO 本人因此做了 `50% × 40%` 这个乘法,来回问了四轮才理清。
// 这两句话长在**后台 360 抽屉**上,给运营与客服看 —— 而**他们会把它复述给玩家**。
// T03 装的那道守卫(`test/wagerLiveDisplay.test.ts` ③)扫描面只有玩家端
// `src/app/(member)/(rebate|vip)/`,**扫不到这里**;不单钉一条的话,将来没有任何
// 东西会想起它(纪律 ②:知识要落到会红的东西上,注释不算)。
//
// 🔴 **两句各一条,不许合并**(纪律 ②⁷):写成「任一句命中即通过」的话,漏改其中
// 一句照样绿,而客服在那一处仍然拿着两个意思打架的那个词跟玩家解释。
for (const [label, arg] of [
  ['一行费率都没有那一档', { totalCents: 0n, accrualStopped: false, rateRowCount: 0 }],
  ['这个玩家还没打过那一档', { totalCents: 0n, accrualStopped: false, rateRowCount: 3 }],
] as const) {
  test(`⑤ᵇ 返水空态 · ${label}:说「有效投注」,不说「打码」`, () => {
    const t = rebateEmptyReason(arg)!.text;
    assert.match(t, /有效投注/, `${label} 没说「有效投注」:${t}`);
    assert.doesNotMatch(t, /打码/,
      `${label} 还在用「打码」指流水 —— 客服会把这句话复述给玩家(D-93):${t}`);
  });
}

test('空态 · 签到与 VIP:各自说清是哪一步', () => {
  assert.equal(checkinEmptyReason({ streak: 1 }), null);
  const never = checkinEmptyReason({ streak: 0 })!;
  assert.equal(never.step, 'player', '签到没有租户开关,空态只可能是这个玩家自己没点');
  assert.doesNotMatch(never.text, /暂无数据/);
  const vipOff = vipDisabledReason();
  assert.equal(vipOff.step, 'switch');
  assert.doesNotMatch(vipOff.text, /暂无数据/);
  // VIP 关掉会连带停掉等级/经验/升级礼金/周月礼金 —— 只说「未开启」运营看不出这层牵连。
  assert.match(vipOff.text, /礼金/, 'VIP 关闭的说明要说出它连带停了什么');
  // **勘误(2026-09-07,战役 T07)**:这条断言原来要求文案里必须出现「返水」,理由是
  // 「VIP 关掉会连带停掉返水计提」。PRD D-1(战役 T04)把返水摘出去之后那句话变成了假的,
  // 而**守卫还钉着它** —— 一句没验证过的话被上了锁,正是 change-discipline 点名的形态。
  // 现在反过来钉:说明里可以提返水,但**不许说它跟着停**。
  assert.doesNotMatch(vipOff.text, /返水[^。]{0,6}(停|不计提|没有)/,
    'VIP 关闭的说明又说「返水也停了」—— D-1 之后返水有自己的开关,VIP 关着时它照常计提');
});

test('空态 · 抽屉里三块都不许出现裸「暂无数据」,且三块各自有空态分支', () => {
  const panel = regionFrom(read(DRAWER), 'function PlayerRewards(', '\n/**\n * 近期登录',
    '奖励分块 · 空态守卫');
  assert.doesNotMatch(panel, /暂无数据/, '奖励分块出现了裸「暂无数据」—— 它说不出运营该去哪儿');
  // 三块各一条:合并成「至少有一处渲染了 empty」的话,删掉其中一块的空态照样绿。
  assert.match(panel, /d\.rebate\.empty && \(/, '返水块没有渲染空态说明');
  assert.match(panel, /d\.vip\.empty\.text/, 'VIP 块没有渲染空态说明');
  assert.match(panel, /d\.checkin\.empty && \(/, '签到块没有渲染空态说明');
});

test('奖励分块 · 三块的空态判定都接到了取数层的返回值上', () => {
  const code = libCode();
  // 「进了响应体」才算数:只在文件里出现过函数名的话,删掉 `empty:` 那一行照样绿
  // (admin-design.md 那条口径 ④,是证伪时当场抓到的)。
  assert.match(code, /empty: rebateEmptyReason\(/, '返水的空态判定没有接进返回对象');
  assert.match(code, /empty: checkinEmptyReason\(/, '签到的空态判定没有接进返回对象');
  assert.match(code, /empty: vipDisabledReason\(\)/, 'VIP 的空态判定没有接进返回对象');
});

// ── ⑥ 展示写法与玩家端同一份 ─────────────────────────────────────────────
// 各写一遍的形态是同一个玩家在两个页面上看到两个数字(2026-08-30「美元五种写法」)。
test('展示口径 · 百分比与经验值只有一份实现,玩家端从这里再导出', () => {
  // 这三条钉的是**玩家端此刻的写法**(只去掉整数的 `.00`,不去掉 `0.30` 的末位零),
  // 不是我认为好看的写法 —— 收口的目的是两边一致,不是顺手改玩家看到的东西。
  assert.equal(rateBpsPct(30), '0.30%');
  assert.equal(rateBpsPct(100), '1%');
  assert.equal(rateBpsPct(1250), '12.50%');
  assert.equal(xpDisplay(820530n), '8,205');
  const shared = stripComments(read(SHARED));
  // 逐名钉,不整行匹配:整行正则在「往这行再加一个共享名字」时会假红,
  // 而逐名钉少引哪一个都说得出是哪一个(纪律 ②⁷)。
  const specImport = shared.match(/import \{([^}]*)\} from '@\/lib\/playerRewardsSpec'/);
  assert.ok(specImport, `${SHARED} 没有从 playerRewardsSpec 引入任何东西 —— 那它必然自己又写了一份`);
  for (const name of ['xpDisplay as xp', 'rateBpsPct as pct', 'WEEKDAY_CN']) {
    assert.ok(specImport![1].includes(name),
      `${SHARED} 没有从纯层引入 ${name} —— 玩家端又自己写了一份,两边必然漂`);
  }
  assert.doesNotMatch(shared, /export const pct = /, '玩家端重新定义了 pct');
  assert.doesNotMatch(shared, /export const xp = \(/, '玩家端重新定义了 xp');
});

// ── ⑦ 抽屉真的渲染了它 ───────────────────────────────────────────────────
// 「文件在但没人 import」正是能力消失的形态(拆页纪律 ⑤)。
test('奖励分块 · 抽屉里真的渲染了它', () => {
  const drawer = stripComments(read(DRAWER));
  assert.match(drawer, /<PlayerRewards userId=\{userId\} \/>/,
    '奖励分块组件写了但没被渲染 —— 运营在抽屉里根本看不到它');
  assert.match(drawer, /\/api\/admin\/users\/\$\{encodeURIComponent\(userId\)\}\/rewards/,
    '奖励分块没有去取数(或接口地址改了),运营会看到一块永远在加载中的区域');
});


// ══ T14 · 礼金发放流水(2026-09-05)══════════════════════════════════════════
// T08 只给到了**规则**(这一档周礼金多少、几号发、门槛多少),客服答不出「实际发了没」。
// 这一批钉的是:那段映射**只有一份实现**,玩家页与后台 360 抽屉调的是同一个函数。

// ── ⑧ 只有一份实现:玩家路由不许再自己拼 ─────────────────────────────────
// 判据是**能力**而不是「有没有 import」:路由里只要还能直查那两张表,就有条件再写一遍。
test('礼金流水 · 玩家路由改调共享函数,不许自己直查那两张表', () => {
  const route = stripComments(read(PLAYER_ROUTE));
  assert.match(route, /import \{ vipRewardHistory \} from '@\/lib\/vipRewardHistory'/,
    `${PLAYER_ROUTE} 没有引入共享函数`);
  assert.match(route, /vipRewardHistory\(scope\)/,
    `${PLAYER_ROUTE} 引了共享函数却没调它(import 还在 = 守卫被一句 import 骗过去)`);
  for (const table of ['vipReward', 'bonusGrant']) {
    assert.doesNotMatch(route, new RegExp(`prisma\\.${table}\\.`),
      `${PLAYER_ROUTE} 又自己直查 ${table} —— 那就是第二份实现,与后台必然漂`);
  }
});

test('礼金流水 · 后台取数层调的是同一个函数(不是照抄一遍)', () => {
  const code = libCode();
  assert.match(code, /import \{ vipRewardHistory, type VipRewardHistoryRow \} from '\.\/vipRewardHistory'/,
    `${LIB} 没有从共享模块引入礼金流水`);
  assert.match(code, /vipRewardHistory\(\{ tenantId: tenant\.id, userId: user\.id \}\)/,
    `${LIB} 没有调共享函数,或者没把**租户+用户**双作用域传下去`);
  // 进了返回体才算数:只调不用的话,删掉 `rows:` 那一行照样绿。
  assert.match(code, /rows: grantRows,/, `${LIB} 取了礼金流水却没放进响应体`);
});

// 唯一的实现在 vipRewardHistory.ts —— 它自己得真的查那两张表(否则「只有一份」是句空话)。
test('礼金流水 · 共享函数是唯一那份实现,并且带双重作用域', () => {
  const h = stripComments(read(HISTORY));
  assert.match(h, /prisma\.vipReward\.findMany\(\{ where: scope/, `${HISTORY} 没有按 scope 查 VipReward`);
  assert.match(h, /where: \{ \.\.\.scope, id: \{ in: grantIds \} \}/,
    `${HISTORY} 关联查奖金时丢了租户/用户作用域 —— 只按 id 捞的话,别人的 grantId 也能捞出来`);
  // 条数只有一个来源:各写一个数的话客服看到的条数会与玩家对不上。
  assert.match(h, /take: VIP_REWARD_HISTORY_MAX/, `${HISTORY} 手写了条数上限,没走共享常量`);
  assert.equal(VIP_REWARD_HISTORY_MAX, 90);
});

// ── ⑨ 展示文案也只有一份 ─────────────────────────────────────────────────
// 数同源了、说法各写一遍,一样是「客服念的和玩家看的不是一句话」。
test('礼金流水 · 状态文案五档,ACTIVE 带进度', () => {
  const noProg = { progressCents: null, requiredCents: null };
  assert.equal(rewardStatusText({ status: 'DIRECT', ...noProg }), '已入余额');
  assert.equal(rewardStatusText({ status: 'COMPLETED', ...noProg }), '已转可提现');
  assert.equal(rewardStatusText({ status: 'EXPIRED', ...noProg }), '已过期作废');
  assert.equal(rewardStatusText({ status: 'CANCELLED', ...noProg }), '已取消');
  // 进度是**字符串**('0' 为真值),所以刚发下来一分没打也显示 $0.00/$20.00 ——
  // 换成 bigint 的话 0n 为假,同一笔会突然不显示进度(见 rewardStatusText 头部)。
  assert.equal(rewardStatusText({ status: 'ACTIVE', progressCents: '0', requiredCents: '2000' }), '打码中 $0.00/$20.00');
  assert.equal(rewardStatusText({ status: 'ACTIVE', progressCents: '800', requiredCents: '2000' }), '打码中 $8.00/$20.00');
  assert.equal(rewardStatusText({ status: 'ACTIVE', ...noProg }), '打码中');
  assert.equal(REWARD_LABEL.WEEKLY, '周礼金'); // 2026-09-05 改名(俸禄 → 礼金)
});

test('礼金流水 · 玩家端不许再自己写一份文案', () => {
  const shared = stripComments(read(SHARED));
  assert.match(shared, /rewardStatusText/, `${SHARED} 没有用纯层那份状态文案`);
  assert.doesNotMatch(shared, /'已转可提现'/,
    `${SHARED} 又把状态文案抄了一遍 —— 改一处另一处不动,客服念的就和玩家看的不是一句话`);
  assert.doesNotMatch(shared, /LEVEL_UP: '升级礼金'/,
    `${SHARED} 又把礼金类型名抄了一遍`);
});

// ── ⑩ 空态说得出是哪一步 ────────────────────────────────────────────────
test('空态 · 礼金:三种原因各指一个落点,顺序不许颠倒;有流水就不是空态', () => {
  // 有流水 = 不是空态。**哪怕 VIP 此刻是关着的** —— 关开关只停新发放,不没收已发的(审计 #4)。
  assert.equal(vipGrantsEmptyReason({ rowCount: 1, vipEnabled: true, tierGiftTotalCents: 100n }), null);
  assert.equal(vipGrantsEmptyReason({ rowCount: 1, vipEnabled: false, tierGiftTotalCents: 0n }), null,
    'VIP 关掉不等于历史礼金没发过 —— 已发的照常查得到');

  // 顺序承重,而且**只有这一组输入能证明它**:VIP 关着时取数层拿不到档位,礼金和恒为 0,
  // 所以真实世界里「关着」总是和「这一档没礼金」同时出现。两条判据颠倒过来,
  // 这一组就会被说成「去配等级礼金」,客服翻遍等级页也不会发现开关是关的(纪律 ②⁶)。
  const off = vipGrantsEmptyReason({ rowCount: 0, vipEnabled: false, tierGiftTotalCents: 0n })!;
  assert.equal(off.step, 'switch',
    'VIP 关着 + 这一档没礼金时被说成「去配礼金」—— 判定顺序颠倒了,开关必须排在档位之前');
  const noGift = vipGrantsEmptyReason({ rowCount: 0, vipEnabled: true, tierGiftTotalCents: 0n })!;
  assert.equal(noGift.step, 'config');
  const notPaid = vipGrantsEmptyReason({ rowCount: 0, vipEnabled: true, tierGiftTotalCents: 6800n })!;
  assert.equal(notPaid.step, 'player');

  const texts = [off.text, noGift.text, notPaid.text];
  assert.equal(new Set(texts).size, 3, '三种原因说的是同一句话 —— 那和裸「暂无数据」没有区别');
  for (const t of texts) {
    assert.doesNotMatch(t, /暂无数据/, '空态文案不许是裸「暂无数据」');
    assert.ok(t.length >= 20, `空态文案太短、说不出下一步:${t}`);
  }
  // 「没发出来」最常见的原因就是活跃门槛,那句话必须真的说出来,否则客服还是只能猜。
  // 2026-09-05 双门槛:说明要指向「经验 / 充值两个门槛」,不再是单一的活跃门槛。
  assert.match(notPaid.text, /经验.*充值.*门槛/, '「配了礼金却一笔没发」的说明没有指向双门槛');
  assert.match(notPaid.text, /任一/, '没说清两条门槛是「满足任一即发」');
});

test('奖励分块 · 礼金空态判定接到了取数层的返回值上', () => {
  assert.match(libCode(), /empty: vipGrantsEmptyReason\(/, '礼金的空态判定没有接进返回对象');
});

// ── ⑪ 抽屉真的渲染了这一段,而且三个答案都在 ────────────────────────────
test('礼金流水 · 抽屉渲染了「已发放礼金」,客服要的三个答案都在', () => {
  const panel = regionFrom(read(DRAWER), 'function PlayerRewards(', '\n/**\n * 近期登录',
    '礼金流水 · 抽屉渲染守卫');
  assert.match(panel, /已发放礼金/, '抽屉里没有「已发放礼金」这一段 —— 客服还是答不出「发了没」');
  assert.match(panel, /d\.grants\.rows\.map\(/, '取到了礼金流水却没有逐行渲染');
  assert.match(panel, /d\.grants\.empty && \(/, '礼金块没有渲染空态说明');
  // 三个答案各钉一条,**不合并**:合成一条 `some` 的话删掉其中一样照样绿(纪律 ②⁷)。
  assert.match(panel, /T\.date\(r\.createdAt\)/, '① 发了没:少了发放日期');
  assert.match(panel, /fmtUsd\(r\.amountCents\)/, '① 发了没:少了金额');
  assert.match(panel, /V\{r\.tierLevel\}/, '① 发了没:少了档位');
  assert.match(panel, /rewardStatusText\(r\)/, '② 打码走到哪:少了状态与进度(它带 $已打/$要求)');
  assert.match(panel, /fmtUsd\(r\.convertedCents\)/, '③ 转没转成可提现:少了已转金额');
});

test('礼金流水 · 抽屉里的金额一律走共用件,不许自己拼美元号', () => {
  const panel = regionFrom(read(DRAWER), 'function PlayerRewards(', '\n/**\n * 近期登录',
    '礼金流水 · 金额口径守卫');
  // 先把模板字符串整段挖掉,剩下的 `$` 才是真的渲染出去的美元号(usdDisplayGuard 同一判据)。
  const noTpl = panel.replace(/`[^`]*`/g, '``');
  assert.doesNotMatch(noTpl, /\$\{?\s*\w*[Cc]ents/,
    '奖励分块里有人自己拼美元金额 —— 金额一律走 fmtUsd(money.ts),否则同一笔钱两个页面长得不一样');
});
