import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkinEnabled, CHECKIN_DISABLED_MSG } from '../src/lib/checkinConfig';
import { visiblePromoTabs } from '../src/components/aurora/promoRoutes';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// T13(2026-09-05)· 每日签到的租户开关。
//
// 这批守卫要防的是**关掉之后仍然发得出钱 / 仍然看得见入口**,两种都不会报错:
//  · 服务端不拦 → 玩家直接打接口照样领,而后台显示「已关闭」(账目全对,月底才发现);
//  · 入口没藏干净 → 点进去是一页「暂未开放」,玩家以为坏了去找客服。
//
// **入口守卫按落点各钉一条,绝不合并**(纪律 ②⁷ / frontend-aurora)。
// 合成「至少有一处藏了」的那一刻,守卫守的就从「每一处」变成「还剩至少一处」——
// 删掉其中一处照样绿,而那一处的玩家看到的是一个死入口。

function read(p: string): string {
  return readFileSync(p, 'utf8');
}
/**
 * 去注释:防「注释里提了一嘴」被当成真实现。
 *
 * ⚠️ **块注释要先剥**,不要先剥 `{/* … *\/}` 那一种(别处的 `codeOf` 是那个顺序)。
 * 先剥 JSX 那一种的话,`: {` 换行后紧跟一个 `/**` 文档注释时,正则会从那里一路
 * 吞到后面某个 `*\/}` 为止 —— **中间几十行真代码被静默删掉**,而断言只会说
 * 「没找到」。装这道守卫时当场撞到:`CheckinForm` 的开关整段被吃掉,
 * 表现是「我明明写了它却说没有」。
 */
function code(p: string): string {
  return read(p)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

// ── 判定本身:喂真实数据形状进去跑(纯层,不是 grep 源码)──────────────────

test('默认开:未配这个键的租户,签到照常(存量零回填)', () => {
  // 这个方向是承重的。把默认写成"关"会让所有租户在上线那一刻静默停发,
  // 而"停发"没有任何界面会主动告诉运营。
  assert.equal(checkinEnabled(null), true);
  assert.equal(checkinEnabled(undefined), true);
  assert.equal(checkinEnabled({}), true);
  assert.equal(checkinEnabled({ checkinSchedule: [1, 1, 2, 2, 3, 3, 8] }), true);
});

test('显式两个方向都认', () => {
  assert.equal(checkinEnabled({ checkinEnabled: false }), false);
  assert.equal(checkinEnabled({ checkinEnabled: true }), true);
});

test('非布尔值一律当"没配"处理,不许被读成关', () => {
  // `'false'` / `0` / `null` 这类脏值若被当成关,就是一次静默停发。
  for (const v of ['false', 'true', 0, 1, null, [], {}]) {
    assert.equal(checkinEnabled({ checkinEnabled: v }), true, `${JSON.stringify(v)} 被误判了`);
  }
});

// ── 服务端:必须真的拒,不能只藏界面 ─────────────────────────────────────

test('服务端闸:claimCheckin 关闭时拒绝,且拒在事务之前', () => {
  const src = code('src/lib/checkin.ts');
  const body = regionFrom(src, 'export async function claimCheckin', 'prisma.$transaction',
    '签到服务端闸');
  assert.match(body, /if\s*\(!checkinEnabled\(tenantConfig\)\)\s*throw new CheckinDisabledError/,
    'claimCheckin 没有在事务之前拒掉关闭态 —— 玩家直接打 POST 就能领钱,而后台显示「已关闭」');
});

test('拒绝原因要透给玩家:用 DomainError,不是裸 Error', () => {
  // 裸 `Error` 会被 `handleError` 当成内部异常 → 500 +「服务器错误,请稍后重试」。
  // 那不是错误,是这个站点的设置 —— 玩家会以为系统坏了来找客服。
  const src = code('src/lib/checkin.ts');
  assert.match(src, /class CheckinDisabledError extends DomainError/,
    '关闭态的错误类没继承 DomainError —— 玩家会看到「服务器错误」而不是真原因');
});

test('读侧单源:关闭时 canClaim 与 isNext 一起摁死', () => {
  // `canClaim` 是全站「今天还能不能签」的唯一读侧,四处入口与 AI 客服都从它派生。
  // `isNext` 不一起摁的话,签到页会有一格高亮成「今日可领 $X」—— 承诺一笔领不到的钱。
  const src = code('src/lib/checkin.ts');
  assert.match(src, /canClaim:\s*enabled\s*&&\s*!claimedToday/, 'canClaim 没被开关摁住');
  assert.match(src, /isNext:\s*enabled\s*&&\s*!claimedToday/, 'isNext 没被开关摁住');
});

// ── zod:少声明一个键 = 静默丢弃(2026-08-06 两道提币闸就是这么失效的)──────

test('zod 声明了 checkinEnabled,并且真的写进 config', () => {
  const src = code('src/app/api/admin/tenant/route.ts');
  assert.match(src, /checkinEnabled:\s*z\.boolean\(\)\.optional\(\)/,
    'checkinEnabled 不在 PUT 的 zod 里 —— z.object() 会静默剥掉它,运营开了等于没开');
  assert.match(src, /cfg\.checkinEnabled\s*=\s*d\.checkinEnabled/,
    'zod 收了但没写进 config —— 假配置面的另一半');
});

test('写 Tenant.config 只经 updateTenantConfig 的锁内回调', () => {
  const src = code('src/app/api/admin/tenant/route.ts');
  const cb = regionFrom(src, 'await updateTenantConfig(tenant.id, async (cfg) => {', 'applyTenantConfigEffects', '租户配置写入回调');
  assert.match(cb, /cfg\.checkinEnabled\s*=/,
    '新开关的写入落在了锁外 —— 会把同一顶层键里别人刚改的值打回旧值');
});

// ── 四处入口:**各钉一条**,合并即失效 ────────────────────────────────────

// 2026-09-11:签到入口从个人中心菜单搬到优惠中心标签栏(PRD D-4 / D-5),入口①改钉那里。
// 原判定钉的是 `visibleMemberNav` —— 那个函数随「优惠」组搬走后已删除(菜单里已无签到可滤)。
test('入口①-桌面:优惠中心竖栏按开关过滤(关掉整项消失,不只是角标)', () => {
  const src = code('src/components/aurora/PromoNav.tsx');
  const shell = regionFrom(src, 'export function PromoShell(', 'function PromoTabRow(', '优惠中心外框');
  assert.match(shell, /const tabs = visiblePromoTabs\(flags\)/, '外框没有按开关过滤标签');
  assert.match(shell, /<PromoRail tabs=\{tabs\}/, '桌面竖栏没吃过滤后的标签 —— 关掉签到后桌面玩家仍看得到那一项');
  const rail = regionFrom(src, 'function PromoRail(', 'export function PromoIntro(', '桌面竖栏');
  assert.match(rail, /\{tabs\.map\(/, '桌面竖栏没有铺传进来的标签');
});

test('入口①-移动:签到在手机上是标题右侧那颗圆钮,租户关掉就整颗不渲染', () => {
  // 勘误(2026-09-21 NFGG):手机横排**只留活动 / 返水 / VIP 三项真实标签**,签到搬到标题右侧的圆钮
  // (设计稿「优惠中心」)。所以「横排里那一项要按开关过滤」已经不适用 —— 它压根不在横排里了。
  // 判据搬到圆钮上,**内容一个字没变**:租户关掉签到,手机上那个入口必须整个不见。
  // 与桌面**分开钉**:两端各一个落点,合成「至少有一处过滤了」的话删掉移动端那处照样绿。
  const src = code('src/components/aurora/PromoNav.tsx');
  const shell = regionFrom(src, 'export function PromoShell(', 'function PromoTabRow(', '优惠中心外框');
  assert.match(shell, /flags\.checkinEnabled && \(\s*<MobileCheckinEntry/, '手机签到圆钮没有跟着租户开关走 —— 关掉之后玩家还点得到一个死入口');
  // 横排吃的仍然是**按开关过滤后**的清单(它决定活动 / 返水 / VIP 三项的显隐)
  assert.match(shell, /const mobileTabs = visibleMobilePromoTabs\(flags\)/, '手机横排没吃按开关过滤后的标签');
  assert.match(code('src/components/aurora/promoRoutes.ts'), /visiblePromoTabs\(f\)\.filter/, '手机标签清单不是从桌面那份过滤出来的 —— 两份会漂');
  const row = regionFrom(src, 'function PromoTabRow(', 'function PromoRail(', '移动横排');
  assert.match(row, /\{tabs\.map\(/, '移动横排没有铺传进来的标签');
});


test('入口①-过滤口径:关掉时 /checkin 那一项真的不在返回值里', () => {
  // 上面两条钉的是「两端都吃了过滤结果」,这条喂真实开关跑过滤函数本身 ——
  // 只钉调用点的话,把函数体改成原样返回两条照样绿(纪律 ②⁗)。
  assert.ok(!visiblePromoTabs({ checkinEnabled: false, vipEnabled: true, luckywheelEnabled: false, chohanEnabled: false }).some((t) => t.href === '/checkin'),
    '关掉签到后 /checkin 仍在标签里');
  assert.ok(visiblePromoTabs({ checkinEnabled: true, vipEnabled: true, luckywheelEnabled: false, chohanEnabled: false }).some((t) => t.href === '/checkin'),
    '开着签到时 /checkin 反而不见了');
});

test('入口②:/account 待办里的「今日可签到」按开关藏', () => {
  const src = code('src/app/(member)/account/page.tsx');
  assert.match(src, /if\s*\(badges\.checkinEnabled\s*&&\s*badges\.checkinAvailable\)/,
    '/account 待办没显式判开关 —— 借 canClaim 顺带盖住的话,谁改了那个口径这条待办就会悄悄复活');
});

test('入口③:大厅签到条按开关整条不渲染', () => {
  // ⚠️ 这个组件目前没有任何页面在渲染(首页 2026-08-16 换成静态稿之后失去宿主)。
  // 闸照样要装并钉住:它复活的那天不该带着一个绕过开关的领取按钮回来。
  const src = code('src/components/lobby/CheckinStrip.tsx');
  assert.match(src, /if\s*\(data\s*&&\s*!data\.enabled\)\s*return null;/,
    '签到条没判 enabled —— 它自带一颗直接发起领取的按钮');
  assert.match(src, /interface Status\s*\{\s*enabled: boolean;/,
    '签到条的 Status 里没有 enabled —— 接口给了它也读不到');
});

test('入口④:/checkin 关闭时给兜底页,不 404、不空白、不渲染死面板', () => {
  // 地址是资产:租户后台配的 Banner ctaHref 与玩家旧书签都可能指向这里。
  const src = code('src/app/(promo)/checkin/page.tsx');
  assert.match(src, /checkinEnabled\(tenant\?\.config\s*\?\?\s*null\)/, '/checkin 没读开关');
  // 勘误(2026-09-21 NFGG):开启时两端各一支(手机 330px 短框 / 桌面原面板),所以不再是
  // 「`on ? <CheckinPanel /> :`」那一个字面形状。判据不变:**关闭时一个面板都不许渲染**。
  const disabledArm = src.slice(src.lastIndexOf('{on ?'));
  assert.ok(src.includes('{on ?'), '/checkin 不再按开关分岔 —— 关掉之后会渲染一个点不动的面板');
  assert.match(disabledArm, /:\s*disabledView/, '/checkin 关闭时没有落到兜底视图');
  assert.ok(disabledArm.indexOf('<CheckinPanel') < disabledArm.indexOf(': disabledView'),
    '/checkin 关闭那一支里出现了签到面板 —— 那是一个点不动的面板,玩家会以为坏了');
  assert.match(src, /CHECKIN_DISABLED_MSG/, '/checkin 兜底页没说清「暂未开放」');
  assert.doesNotMatch(src, /notFound\(\)/, '/checkin 关闭时不许 404 —— 旧书签与 Banner 会落到死链');
  // 2026-09-11(优惠中心 D-9):未登录不再跳登录页 —— 一跳,优惠中心的标签栏就没了。
  assert.doesNotMatch(src, /redirect\(\s*'\/login'\s*\)/, '/checkin 未登录又跳登录页了 —— 优惠中心标签栏会跟着消失');
  assert.match(src, /<LoginButton/, '/checkin 未登录时没有页内登录引导');
});

test('入口⑤(数同类补):/promotions 空态不推玩家去一个关掉的签到', () => {
  // 派单列了四处,这一处是数同类查出来的第五处:活动为空时那段文案写着
  // 「你可以先去每日签到领取奖励」+ 一颗「去签到」按钮。
  const client = code('src/app/(promo)/promotions/PromotionsClient.tsx');
  assert.match(client, /\{checkinEnabled\s*&&\s*<Link href="\/checkin"/,
    '活动页空态的「去签到」按钮没按开关藏');
  const page = code('src/app/(promo)/promotions/page.tsx');
  assert.match(page, /checkinEnabled=\{checkinEnabled\(tenant\?\.config\s*\?\?\s*null\)\)?\}/,
    '活动页没把开关传给 client —— 默认 true 会让关闭的站点仍然推玩家去签到');
});

test('入口⑥(数同类补):AI 客服在关闭时不许播报签到规则', () => {
  // 这条错**只从客服漏出去**:页面上入口已经藏了,肉眼看不见(与 2026-08-14
  // 那个「nextDay 只从客服接口漏出去」同一形态)。处理与隔壁 queryVip 一致:空对象。
  const src = code('src/lib/supportDataApi.ts');
  const fn = regionFrom(src, 'async function queryCheckin(', '\n}', 'AI 客服签到问答');
  assert.match(fn, /if\s*\(!st\.enabled\)\s*return \{\};/,
    'AI 客服在签到关闭时仍会说「你今天还能签」—— 那是凭空造出一条这个站点没有的规则');
});

// ── 单源与默认口径 ───────────────────────────────────────────────────────

test('角标不许自己重算开关,直接取读侧函数的结论', () => {
  const src = code('src/lib/memberBadges.ts');
  assert.match(src, /checkinEnabled:\s*checkin\?\.enabled\s*\?\?\s*false/,
    'memberBadges 自己判了一遍开关 —— 角标与目标页各算一次必漂');
});

test('后台表单的默认口径与取值函数同向(未配 = 开)', () => {
  // 两边各写一个默认值的形态是「后台显示开着、玩家那边是关的」,而两处代码单看都对。
  const src = code('src/app/admin/checkin/CheckinForm.tsx');
  assert.match(src, /checkinEnabled\s*!==\s*false/,
    '后台表单没按「未配 = 开」读 —— 会把没配过的租户显示成"已关闭"');
  assert.match(src, /body: JSON\.stringify\(\{\s*checkinSchedule,\s*checkinEnabled: enabled\s*\}\)/,
    '后台表单没把开关一起提交');
  assert.match(src, /<Switch checked=\{enabled\}/, '后台没有这个开关的入口 —— 假配置面');
});

test('关闭时奖励档位仍然可编辑(PO 定:先配好再开)', () => {
  // 「关了就不让配」会逼运营先开再配,而中间那段时间玩家已经能签到了。
  const src = code('src/app/admin/checkin/CheckinForm.tsx');
  const inputs = regionFrom(src, '<Space wrap size={[16, 16]}>', '</Space>', '档位输入区');
  assert.doesNotMatch(inputs, /disabled/,
    '档位输入框被开关禁用了 —— 运营会被逼着先开签到再配金额');
});

test('审计认得这个开关:改它留下的是中文名不是原始路径', () => {
  const src = code('src/lib/configAudit.ts');
  // 2026-09-19(T13a):登记项多了必填的 `dir` / `eff`(放松方向与有效值取法),所以不再钉整个对象字面量的收尾 `}`,
  // 钉的仍然是「这个键有中文名 + 按开关格式展示」这两件事本身。
  assert.match(src, /'checkinEnabled':\s*\{\s*label:\s*'每日签到开关',\s*fmt:\s*'bool'/,
    '审计没登记这个开关 —— 运营改它时流水上是一条读不懂的记录');
});

test('关闭态那句话只有一份,三处不许各写各的', () => {
  assert.equal(CHECKIN_DISABLED_MSG, '本站每日签到暂未开放');
  // 兜底页与服务端拒绝都引常量;各写一遍必漂,而漂的表现是三个地方三种说法。
  for (const p of ['src/lib/checkin.ts', 'src/app/(promo)/checkin/page.tsx']) {
    assert.match(code(p), /CHECKIN_DISABLED_MSG/, `${p} 自己写了一句关闭文案,没引共享常量`);
  }
});

// ── 明确不做:不清零 ─────────────────────────────────────────────────────

test('不清零:全仓没有任何把 checkinStreak 置 0 的代码', () => {
  // PO 定「就让它自然断签」—— 连签判定本来就是「昨天签过才算连」,关闭期间签不了
  // 就断了,开回来自然从第 1 天。多写一次全租户写库反而是新风险。
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length >= 200, `只扫到 ${files.length} 个源文件 —— 扫描面塌了,守卫在空转`);
  const hits: string[] = [];
  for (const f of files) {
    for (const line of code(f).split('\n')) {
      // 「写」的形态:`checkinStreak: 0`(update data)或 `checkinStreak = 0`。
      // 读侧的比较(`checkinStreak > 0` / `?? 0`)不算。
      if (/checkinStreak\s*[:=]\s*0\b/.test(line)) hits.push(`${f}: ${line.trim()}`);
    }
  }
  assert.deepEqual(hits, [], `出现了给连签天数置 0 的代码:\n${hits.join('\n')}`);
});
