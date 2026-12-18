import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { referralDayStart, referralEnabled, referralLifetimeCapCents, referralDailyCapCents,
  referralRateConfig, referralConfigured } from '../src/lib/referralConfig';
import { anyRate } from '../src/lib/referralDailySpec';
import { runtimeNotices } from '../src/lib/deploymentConfig';
import type { Tenant } from '@prisma/client';

// 返佣主线二/主线三的守卫(2026-08-07)。
//
// 主线二钉的是**口径**:「累计返佣」原来有三套算法(玩家页对最近 50 条求和、后台返佣记录
// 对最近 200 条求和、转化漏斗才是全量),三处对不上而每一处单看都理直气壮。
// 主线三钉的是**闸**:总开关 / 单人封顶 / 多级之和 / 高危开关的醒目信号。
//
// 纪律 ②ˣ:判定口径要**喂真数据跑一遍**,不能只 grep 源码 —— grep 能证明一个名字出现过,
// 永远证明不了它此刻指的是什么。所以下面凡是能做成纯函数的都做成了纯函数;
// 源码扫描只用来钉「接线」(纪律 ②⁗:函数写对、接错地方,故障形态一模一样)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const tenantWith = (loyalty: Record<string, unknown>) => ({ config: { loyalty } } as unknown as Tenant);

// ── 主线三 ①:总开关 ──────────────────────────────────────────────────────
test('**返佣总开关:未配 = 开**(改默认会让已配好比例的租户静默停发)', () => {
  assert.equal(referralEnabled(null), true);
  assert.equal(referralEnabled(tenantWith({})), true);
  assert.equal(referralEnabled(tenantWith({ referralEnabled: true })), true);
  assert.equal(referralEnabled(tenantWith({ referralEnabled: false })), false);
  // 非布尔值不算「关」—— 配置面写坏一个字段不该等于停发钱。
  assert.equal(referralEnabled(tenantWith({ referralEnabled: 'false' })), true);
});

test('**总开关真的接在计提入口上**,而且在汇总注单之前就短路', () => {
  // 2026-09-17 计提改为按天结算(PRD 2026-09-17-referral-turnover-commission):旧逐局入口已删,
  // 守的事实不变 —— 开关必须在查库 / 发钱之前生效。钉在按天结算的租户入口上。
  const src = read('src/lib/referralDaily.ts');
  const body = src.slice(src.indexOf('export async function settleReferralDaily('));
  const gate = body.indexOf('if (!tenant || !referralEnabled(tenant)) return out;');
  const work = body.indexOf('await settleReferralDay(');
  assert.ok(gate > 0, '按天结算入口没读总开关 —— 后台那个开关就是个假配置面');
  assert.ok(work > 0, '前置断言:没找到逐日结算调用(改名了?)');
  assert.ok(work > gate, '开关必须在结算之前短路');
});

test('**封顶:0 / 未配 = 不限**(不限时不许付锁的代价,行为与从前逐字一致)', () => {
  assert.equal(referralLifetimeCapCents(null), 0n);
  assert.equal(referralDailyCapCents(tenantWith({})), 0n);
  assert.equal(referralLifetimeCapCents(tenantWith({ referralLifetimeCapCents: 0 })), 0n);
  assert.equal(referralLifetimeCapCents(tenantWith({ referralLifetimeCapCents: 50_000 })), 50000n);
  assert.equal(referralDailyCapCents(tenantWith({ referralDailyCapCents: 1_000 })), 1000n);
  // 负数不是「反向封顶」,是配错了 —— 按不限处理,别把它变成「一分都不发」。
  assert.equal(referralDailyCapCents(tenantWith({ referralDailyCapCents: -5 })), 0n);
});

test('**日封顶的日界锚在自然日,不是「此刻往回 24 小时」**', () => {
  // 亏损返现 2026-07-23 那个 P0 的形态:周期键锚在「此刻」,每天前移、窗口重叠,
  // 两级幂等锚全部失配 → 同一笔亏损被重复返最多 7 次。日封顶用同一个量,必须锚死。
  const tz = 480; // UTC+8
  const morning = referralDayStart(new Date('2026-08-07T02:00:00.000Z'), tz); // 当地 10:00
  const evening = referralDayStart(new Date('2026-08-07T13:59:59.000Z'), tz); // 当地 21:59
  assert.equal(morning.toISOString(), evening.toISOString(),
    '同一个当地自然日内,日界必须是同一个时刻');
  // UTC+8 的 8/7 零点 = UTC 8/6 16:00
  assert.equal(morning.toISOString(), '2026-08-06T16:00:00.000Z');
  // 跨过当地零点要换一天
  const nextDay = referralDayStart(new Date('2026-08-07T16:00:00.000Z'), tz); // 当地 8/8 00:00
  assert.equal(nextDay.toISOString(), '2026-08-07T16:00:00.000Z');
  // 时区为 0 时退化成 UTC 自然日
  assert.equal(referralDayStart(new Date('2026-08-07T23:30:00.000Z'), 0).toISOString(), '2026-08-07T00:00:00.000Z');
});

test('**封顶按每个推广人各自算,且不许拿账户余额当分母**', () => {
  // 2026-09-17 按天结算:封顶在「推广人 × 结算日」那个事务里算。基准仍是计提事实 ——
  // 旧逐局行 + 新按天行,**不是** REFERRAL 账户余额(领一次就重置一次封顶)。
  const src = read('src/lib/referralDaily.ts');
  const fn = src.slice(src.indexOf('async function settleReferrerDay'), src.indexOf('export async function settleReferralDaily('));
  assert.ok(fn.length > 100, '前置断言:没找到 settleReferrerDay');
  assert.ok(/referralEarning\.aggregate/.test(fn) && /referralDailyEarning\.aggregate/.test(fn),
    '封顶基准必须是计提事实(旧逐局 + 新按天);拿 REFERRAL 账户余额当分母的话,推广人领一次就重置一次封顶');
  assert.ok(!/account\.(findMany|findFirst|aggregate)/.test(fn), '封顶不许读账户余额');
  assert.ok(/referrerId: a\.referrerId, currency: CUR/.test(fn), '封顶必须按 (推广人 × 币种) 收窄');
  // 命中封顶是按固定顺序夹到剩余额度,不是整笔不发 —— 判定在纯层 `capRoom` / `cappedTotals` / `allocateDay`(有行为单测)。
  assert.match(fn, /room = capRoom\(\{/, '没走纯层的剩余额度');
  assert.match(fn, /const t = cappedTotals\(totals, room\)/, '没按剩余额度夹');
  assert.match(fn, /allocateDay\(a\.rows, t\.baseAllowed, taken\)/, '没把允许的额度分回各行');
});

test('**配了封顶才加那道并发锁**(不配的租户不该为一个没开的功能付代价)', () => {
  const src = read('src/lib/referralDaily.ts');
  const fn = src.slice(src.indexOf('async function settleReferrerDay'), src.indexOf('export async function settleReferralDaily('));
  const capStart = fn.indexOf('if ((a.lifetimeCap > 0n || a.dailyCap > 0n) && totals.grossTotal > 0n) {');
  assert.ok(capStart > 0, '前置断言:没找到封顶块(或者锁不再只在配了封顶时才加)');
  const capBlock = fn.slice(capStart, capStart + 900);
  assert.ok(/refcap:/.test(capBlock), '同一推广人被几个结算日并发写入时,按日加的锁拦不住 —— 必须再加一道按人的锁');
  assert.ok(capBlock.indexOf('pg_advisory_xact_lock') >= 0 && capBlock.indexOf('pg_advisory_xact_lock') < capBlock.indexOf('.aggregate('),
    '锁必须在读「已累计」之前加,否则两边都读到旧值、双双放行');
});

test('**多级返佣之和超 100% 在保存时就拦**,不许留到发钱时静默截断', () => {
  // 2026-09-17 新规则:比例按大类 / 场馆记、单位每 $10,000 返多少分。判据收进纯层 `rateSaveError`
  // (「各级合计超过 100%」有行为断言,`test/referralDailySpec.test.ts` ⑩);这里钉接线:
  // 接口在锁内、按合并后的 loyalty 调它,不合格就抛 DomainError 子类。
  const src = read('src/app/api/admin/tenant/route.ts');
  assert.match(src, /const err = rateSaveError\(\{ merged: loyalty, labelOf: referralLabelOf \}\);\s*if \(err\) throw new ReferralRateSaveError\(err\);/,
    '保存时没按合并后的配置调同一份校验 —— 「三级各 50%」会保存成功而实发对不上');
  assert.match(src, /class ReferralRateSaveError extends DomainError \{\}/, '拒绝抛的不是 DomainError 子类 —— 会被当成 500');
  // 只在本次请求带了推广比例键时才判 —— VIP 页保存 loyalty 时不带,不许被拒(PRD §3.1)。
  assert.match(src, /if \(touchesReferralRates\) \{\s*const err = rateSaveError/, '校验没收在「请求带了推广比例键」之下');
});

test('**「累计返佣」三处同源:一律走数据库求和**', () => {
  const player = read('src/app/api/account/referrals/route.ts');
  // 后台的读侧 2026-08-27 搬到了 `src/lib/adminReferralList.ts`(页面要服务端直出首屏 ——
  // 服务端组件不能 HTTP 调自己的接口)。**事实没变,位置变了**,所以守卫跟着走;
  // 同时把路由也一起读进来,钉住「路由不许再自己写一份求和」。
  const adminLib = read('src/lib/adminReferralList.ts');
  const adminRoute = read('src/app/api/admin/referrals/route.ts');
  const admin = adminLib + adminRoute;
  assert.ok(/referralLifetimeFor/.test(player), '玩家页的累计必须来自共享的求和函数');
  assert.ok(/referralLifetimeTotals/.test(admin), '后台的累计必须来自共享的求和函数');
  // 反向:两个接口都不许再自己把取回来的那几行加起来当累计。
  for (const [name, src] of [['玩家', player], ['后台', admin]] as const) {
    assert.ok(!/for\s*\(const\s+\w+\s+of\s+earnings\)[\s\S]{0,200}?\+=/.test(src),
      `${name}接口又在对取回来的明细行求和 —— 那是「最近 N 条的尾巴」,不是累计`);
  }
});

test('**求和只有一份实现**:别处不许再写 referralEarning 的 groupBy/aggregate 求累计', () => {
  const files = [
    'src/app/api/account/referrals/route.ts',
    'src/app/api/admin/referrals/route.ts',
    'src/app/api/admin/referrals/funnel/route.ts',
  ];
  let scanned = 0;
  for (const f of files) {
    let src: string;
    try { src = read(f); } catch { continue; }
    scanned++;
    assert.ok(!/referralEarning\.groupBy/.test(src),
      `${f} 自己 groupBy 了 ReferralEarning —— 累计口径必须收在 referrals.ts 的一处`);
  }
  assert.ok(scanned >= 2, '前置断言:扫描面塌了(一个目标文件都没读到)');
});

// 勘误(2026-09-11,返佣盘点 #6):这里原来钉的是「列表是『最近 N 条』就必须在界面上说出来」——
// 在列表**确实被截断**的时候那是对的:推广人拿着尾巴当全量来对账,是分佣纠纷的直接燃料。
// 现在玩家页两张表改成游标分页、**能翻到底**,截断这件事本身不存在了;按守卫退休条款 ①
// (它断的那句话已不存在),判据换成它真正要守的事:**推广人够得着自己的全部记录**。
// **每张表各钉各的**(纪律 ②⁷:玩家页有两个列表,合并成一条的话删掉其中一个的按钮照样绿)。
// 后台那张的服务端分页由 `test/referralAdminList.test.ts` 钉。
test('**玩家页两张明细表都能翻到底**,每张各钉一条', () => {
  const lists = read('src/lib/referralPlayerLists.ts');
  const bodyOf = (fn: string) => {
    const i = lists.indexOf(`export async function ${fn}`);
    assert.ok(i >= 0, `找不到 ${fn} —— 守卫已失去目标`);
    const j = lists.indexOf('\nexport ', i + 10);
    return lists.slice(i, j > i ? j : undefined);
  };
  // 佣金明细 2026-09-17 改为按天一行,游标是上一页最后一天的 dateKey。
  const daily = bodyOf('referralDailyEarningsPage');
  assert.match(daily, /dateKey: \{ lt: cursor \}/, '按天明细没有游标 —— 又回到只取一页');
  assert.match(daily, /nextCursor: days\.length > REFERRAL_LIST_PAGE/, '按天明细没告诉页面还有没有下一页');
  const invitees = bodyOf('referralInviteesPage');
  assert.match(invitees, /cursor: \{ id: cursor \}, skip: 1/, 'referralInviteesPage 没有游标 —— 又回到只取一页');
  assert.match(invitees, /nextCursor: rows\.length > REFERRAL_LIST_PAGE/, 'referralInviteesPage 没告诉页面还有没有下一页');
  const page = read('src/app/(member)/referral/ReferralClient.tsx');
  assert.match(page, /data\.referralsNext && <MoreButton onClick=\{\(\) => loadMore\('invitees'\)\}/, '已邀请用户没有「加载更多」');
  assert.match(page, /data\.earningsNext && <MoreButton onClick=\{\(\) => loadMore\('earnings'\)\}/, '佣金明细没有「加载更多」');
  const more = read('src/app/api/account/referrals/list/route.ts');
  assert.match(more, /referralDailyEarningsPage\(user\.tenantId, user\.id, cursor\)/, '翻页接口没接佣金明细');
  // 勘误(2026-09-22):`referralInviteesPage` 多收一个 `tenant` —— 「我的邀请」每行要标
  // 「有效邀请」,而那个判据要租户门槛才算得出来。**本条要守的事没变**(翻页接口必须接同一份读侧),
  // 变的只是调用写法。`tenant` 可能为 null,读侧那时不打任何标记(不猜)。
  assert.match(more, /referralInviteesPage\(await tenantById\(user\.tenantId\), user\.tenantId, user\.id, cursor\)/, '翻页接口没接已邀请用户');
  // 首屏与翻页必须是同一份读侧 —— 各写一遍的形态是「首屏一个口径、翻页后另一个」
  const first = read('src/app/api/account/referrals/route.ts');
  assert.match(first, /referralDailyEarningsPage\(user\.tenantId, user\.id, null\)/, '首屏没走同一份读侧');
  assert.match(first, /referralInviteesPage\(tenant, user\.tenantId, user\.id, null\)/, '首屏没走同一份读侧');
});

test('**被邀请人的累计投注要含三方**(只统计自研 = 只玩三方的下线永远显示 $0)', () => {
  // 2026-09-11 起这段在共用读侧里(首屏与翻页同一份),事实没变,位置变了。
  const src = read('src/lib/referralPlayerLists.ts');
  assert.ok(/providerTransaction\.groupBy/.test(src),
    '推广人看到的下线投注额必须把三方注单算进去 —— 那些注确实在给他产生佣金');
  // 三方那一截要走共用净额口径(返佣盘点 #14)。**原判定钉的是 `type: 'BET'`,那恰恰是缺陷本身** ——
  // 只数 BET,被回滚的注照样算进投注额。改成钉「经共用分桶函数」,并且不许回到只数 BET。
  const noComments = src.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
  assert.match(noComments, /stakeForCommissionCents\(bucketsOf\(/, '三方投注额没走共用净额口径(BET − REFUND,夹到 0)');
  assert.doesNotMatch(noComments, /type: 'BET'/, '又回到只数 BET 的裸求和 —— 回滚过的注会被算进投注额');
});

test('**累计邀请人数是真计数,不是「取回来几行数几行」**', () => {
  const src = read('src/app/api/account/referrals/route.ts');
  assert.ok(/user\.count\(/.test(src), '邀请人数必须 count;对 take N 的结果数长度会永远停在 N');
});

// ── 主线三 ④:高危开关的醒目信号 ────────────────────────────────────────
// 这里原来有两条守卫,钉的是「内置 PP 演示厅开着要喊 / 那条告警真的接到运营会看的页面上」。
// 我方直连的 PP 电子(含演示厅)已于 2026-09-04 整家退役,`runtimeNotices` 里那一条随之删除,
// 两条守卫也就没有了对象。**判据没有被放宽**:同一条判据(该喊的要喊 · 正常状态不许喊)
// 仍由 `OPS_ALERT_WEBHOOK` 那一条的用例与 `test/clockNotices.test.ts` 守着。

test('**运行时告警的文案里不许有 markdown** —— 它进的是 antd,星号会原样显示', () => {
  // 2026-08-14 加「一键关闭」时当场写出这个缺陷:文案里写了 `**平台后台…**`,
  // 而 ServicesClient 是 `<Alert description={n.detail}>` —— **纯字符串,不解析 markdown**,
  // 页面上会显示成字面星号。本项目已因同一形态栽过一次(机制预算配置页的「**累计毛发放额**」)。
  // typecheck / 单测 / 服务层 E2E 全绿也抓不到,只有打开页面才看得见 —— 所以在这里钉住。
  const src = read('src/lib/deploymentConfig.ts');
  const start = src.indexOf('export function runtimeNotices');
  assert.ok(start > 0, '找不到 runtimeNotices —— 守卫的锚点丢了(不是「没问题」)');
  const end = src.indexOf('\n}', start);
  assert.ok(end > start, 'runtimeNotices 的函数体边界没找到');
  const body = src.slice(start, end);
  // 只看真正会进页面的那两个字段;注释里解释「不许写星号」是允许的。
  for (const line of body.split('\n')) {
    if (line.trimStart().startsWith('//')) continue;
    if (!/(title|detail)\s*:|^\s*\+ '/.test(line)) continue;
    assert.ok(!/\*\*/.test(line),
      `运行时告警文案里有 markdown 粗体,antd 会显示成字面星号:${line.trim()}`);
  }
});

// ── 主线三 ⑤:部署清单不许再说反话 ────────────────────────────────────────
test('**部署清单里返佣那条的说明必须与代码一致**', () => {
  const src = read('src/lib/deploymentConfig.ts');
  const lines = src.split('\n')
    // ②ʸ:勘误留痕会原样引用被推翻的旧说法,扫描声明的守卫必须先滤掉带「勘误」的行。
    .filter((l) => !l.includes('勘误'))
    .filter((l) => l.includes("key: 'referral'") || (l.includes('impact:') && l.includes('返佣')));
  assert.ok(lines.length > 0, '前置断言:没扫到返佣那条清单项(改名了?)');
  const joined = lines.join('\n');
  // 2026-08-08 起代码是 fail-closed:未配 = 不发。守卫跟着事实走 ——
  // 这条断言此前钉的是「必须写 5%」,那在当时是对的;现在写 5% 反而是错的。
  assert.ok(/不配\s*=\s*一分不发/.test(joined),
    '说明没写清「不配 = 不发」—— 运营会以为不配也在发,或者反过来');
  assert.ok(/总开关/.test(joined),
    '要说清「没配」与「显式关掉」是两件事,否则运营会用错手段停发');
});

test('**未配返佣 = 不发**,而且「没配」与「关掉」是两条独立的路', () => {
  const t = (loyalty: Record<string, unknown>) => ({ config: { loyalty } } as unknown as Tenant);
  // 2026-09-17 新规则:没配级数 = 0 级 = 一分不发(结算排布在级数 < 1 时直接返回空,纯层单测 ⑤ 钉着)。
  assert.equal(referralRateConfig(null).levels, 0);
  assert.equal(anyRate(referralRateConfig(t({}))), false);
  assert.equal(referralConfigured(t({})), false);
  // 配了才发
  const cfg = t({ referralRateLevels: 2, referralRateByCategory: { live: [5000, 1000] } });
  assert.equal(referralRateConfig(cfg).levels, 2);
  assert.equal(referralConfigured(cfg), true);
  // 以前按旧规则配过比例的租户仍算「有推广计划」—— 入口不能在切换那一刻消失(旧待领佣金要能领)
  assert.equal(referralConfigured(t({ referralLevels: [500] })), true);
  assert.equal(referralConfigured(t({ referralCommissionBps: 300 })), true);
  // 总开关与「配没配」互不替代:配了 + 关掉 = 仍然算配过,只是不发
  assert.equal(referralConfigured(t({ referralRateLevels: 1, referralRateByCategory: { live: [5000] }, referralEnabled: false })), true);
});