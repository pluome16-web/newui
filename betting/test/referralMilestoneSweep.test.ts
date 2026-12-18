import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Tenant } from '@prisma/client';
import {
  referralMilestoneExpiryDays, DEFAULT_MILESTONE_EXPIRY_DAYS,
  referralMilestoneWageringMultiplier,
} from '../src/lib/referralConfig';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { regionFrom } from './sliceAt';

// 2026-08-08 返佣收尾批。盘点里剩的「做了一半」四件:
//   ① 里程碑奖金有效期写死在代码里,而后台正向运营描述这个数字(反向假配置面)
//   ② 里程碑只在「下线首充」那一刻发 → 新增档位不追溯 · 封禁期间达标永久丢失
//   ③ 关掉「需已充值」这道防刷闸没有任何提示
//   ④ 平台看不到租户把返佣配到了多少(钱从平台账户出)
//
// 口径喂真数据跑(纪律 ②ˣ);源码扫描只钉接线(②⁷:每个落点各钉各的)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const tenantWith = (loyalty: Record<string, unknown>) => ({ config: { loyalty } } as unknown as Tenant);

// ── ① 有效期口径 ─────────────────────────────────────────────────────────
test('未配 = 30 天(改默认会让存量租户的奖金有效期静默变化)', () => {
  assert.equal(DEFAULT_MILESTONE_EXPIRY_DAYS, 30);
  assert.equal(referralMilestoneExpiryDays(null), 30);
  assert.equal(referralMilestoneExpiryDays(tenantWith({})), 30);
});

test('配了就按配的走', () => {
  assert.equal(referralMilestoneExpiryDays(tenantWith({ referralMilestoneExpiryDays: 7 })), 7);
  assert.equal(referralMilestoneExpiryDays(tenantWith({ referralMilestoneExpiryDays: 90 })), 90);
});

test('**0 或负数不许生效** —— 那会让奖金在发出的同一刻过期,表现是「发了但玩家永远看不到」', () => {
  for (const bad of [0, -1, -30, Number.NaN, '30', null]) {
    assert.equal(referralMilestoneExpiryDays(tenantWith({ referralMilestoneExpiryDays: bad })), 30,
      `脏值 ${JSON.stringify(bad)} 不该被采纳`);
  }
});

test('有效期真的被发放代码读走了(而不是又写死一个 30)', () => {
  const src = read('src/lib/referrals.ts');
  assert.match(src, /const expiryDays = referralMilestoneExpiryDays\(args\.tenant\)/);
  assert.match(src, /expiryDays,/, '锁定奖金没把配置值传下去');
  assert.doesNotMatch(src, /expiryDays: 30/, 'referrals.ts 里又出现了写死的 30 天');
});

test('后台那句话跟着配置走 —— 界面不许再向运营描述一个改不了的数字', () => {
  const form = read('src/app/admin/referrals/ReferralSettingsForm.tsx');
  assert.match(form, /\{milestoneExpiryDays\} 天未完成则过期没收/, '说明文案仍写死天数');
  assert.match(form, /setMilestoneExpiryDays/, '没有编辑入口');
  assert.match(form, /referralMilestoneExpiryDays: Math\.max\(1,/, '保存时没把它提交上去');
  // 配置入口与执行代码同批:zod 的**声明**与**写入分支**必须成对,
  // 少写入那半 = 表单提交成功而值被静默丢弃(本项目踩过三次的形态)。
  const api = read('src/app/api/admin/tenant/route.ts');
  assert.match(api, /referralMilestoneExpiryDays: z\.number\(\)\.int\(\)\.min\(1\)/);
  assert.match(api, /if \(d\.referralMilestoneExpiryDays !== undefined\) loyalty\.referralMilestoneExpiryDays =/);
  assert.match(api, /d\.referralMilestoneExpiryDays !== undefined\n\s*\) \{/, 'zod 声明了但没进「要不要写 loyalty」的触发条件 —— 会被整块跳过');
});

// ── ② 补发扫描 ───────────────────────────────────────────────────────────
test('**发放逻辑只有一份**:即时路径与补发扫描必须共用,不许各写一遍', () => {
  const src = read('src/lib/referrals.ts');
  assert.match(src, /async function awardMilestonesFor\(/);
  // 两个调用方都得真的调它。**用 regionFrom 而不是裸 slice**:锚点没了时裸切片会
  // 红在「即时路径没走共用实现」这句**误导性**的消息上,而真因是守卫自己丢了目标。
  const apply = regionFrom(src, 'export async function applyReferralMilestones',
    'export interface MilestoneSweepSummary', '里程碑的即时路径');
  assert.match(apply, /await awardMilestonesFor\(\{ tenant, referrerId \}\)/, '即时路径没走共用实现');
  const sweep = regionFrom(src, 'export async function sweepReferralMilestones', null, '里程碑的扫描路径');
  assert.match(sweep, /await awardMilestonesFor\(\{ tenant, referrerId, count, already \}\)/, '扫描没走共用实现');
  // 各写一遍的形态是「改了一处、另一处照旧」而两处单看都对
  assert.equal((src.match(/grantLockedBonus\(tx, \{/g) ?? []).length, 1, '锁定奖金的发放出现了第二处实现');
});

test('**封禁只跳过这一轮,不是永久丢弃** —— 状态闸必须在共用实现里,扫描才能补回来', () => {
  const src = read('src/lib/referrals.ts');
  const fn = regionFrom(src, 'async function awardMilestonesFor(', '// Auto-award referral milestones',
    '里程碑的共用实现');
  assert.match(fn, /ref\.status !== 'ACTIVE'\) return 0/, '状态闸不在共用实现里');
  // 即时路径里不许再留一份自己的状态闸(留着 = 扫描补发时它先挡住,补发形同虚设)。
  // **这一句是负向断言**,所以取片段必须会硬报错:2026-08-09 证伪实测,
  // 把 `applyReferralMilestones` 改个名,本文件 14 条全绿 —— 守卫等于不存在。
  const apply = regionFrom(src, 'export async function applyReferralMilestones',
    'export interface MilestoneSweepSummary', '里程碑的即时路径');
  assert.doesNotMatch(apply, /status !== 'ACTIVE'/, '即时路径又写了一道状态闸');
});

test('扫描按租户批量取数,不是每个推广人查一次(每天一次、没人盯着的任务不能随人数线性涨)', () => {
  const src = read('src/lib/referrals.ts');
  // 切片要**两端都定住**:后面的 getReferralMilestoneStatus 本来就该逐人查,
  // 只定起点的话它会被算进来,守卫红在一段完全正确的代码上。
  const sweep = src.slice(src.indexOf('export async function sweepReferralMilestones'), src.indexOf('export interface MilestoneStatus'));
  assert.ok(sweep.length > 500, '切片没取到扫描函数体');
  // 2026-09-17 有效邀请换成新门槛(累计充值 ≥ X 且一级累计有效投注 ≥ Y),聚合收进 `effectiveInviteSql`(单人与扫描共用)——
  // 扫描仍是**一条按推广人 GROUP BY 的查询**,不是逐人查。
  assert.match(sweep, /\$queryRaw<Array<\{ referrer: string; n: bigint \}>>\(effectiveInviteSql\(tenant\.id, th\.x, th\.y\)\)/, '没有批量聚合');
  assert.match(src, /GROUP BY u\."referredById"/, '共用的有效邀请聚合没有按推广人分组');
  assert.match(sweep, /const missing = milestones\.some/, '没有「缺档位才开事务」的内存预判');
  assert.doesNotMatch(sweep, /effectiveInviteCount\(/, '扫描里逐人调了 effectiveInviteCount');
});

test('扫描进了任务注册表,且**失败会亮黄灯**(不是又一个没人读的计数)', () => {
  const sched = read('src/lib/scheduler.ts');
  assert.match(sched, /key: 'referral-milestone-sweep'/);
  assert.match(sched, /run: \(\) => sweepReferralMilestones\(\)/, '注册了但没接上实现');
  const pred = DEGRADED_OF['referral-milestone-sweep'];
  assert.ok(pred, '没登记降级判据');
  assert.match(pred({ tenantsScanned: 3, referrersScanned: 2, awarded: 1, failed: 2 }) ?? '', /2 个推广人/);
});

test('**正常的不许黄** —— 补发出去本身是常态,按它标黄会让这一行永远黄着', () => {
  const pred = DEGRADED_OF['referral-milestone-sweep'];
  assert.equal(pred({ tenantsScanned: 5, referrersScanned: 40, awarded: 12, failed: 0 }), null,
    '补发了 12 个档位就标黄 —— 运营新增档位后这一行会长期黄着');
  assert.equal(pred({ tenantsScanned: 0, referrersScanned: 0, awarded: 0, failed: 0 }), null);
});

// ── ③ 防刷闸关掉要有信号 ─────────────────────────────────────────────────
test('有效下线门槛「累计充值」填 0 要二次确认 + 填 0 后常驻警示(两件都要,少一件就等于没说)', () => {
  // 2026-09-17 旧开关「要求被推荐人已充值」退役,作用由门槛 X(累计充值)接替(PRD 2026-09-17-referral-turnover-commission §3.1)。
  // 防刷佣最核心的那道闸没变:填 0 = 不要求充值 = 空号也能产生佣金。确认与警示跟着搬过来。
  const form = read('src/app/admin/referrals/ReferralSettingsForm.tsx');
  assert.match(form, /function confirmZeroDeposit\(\): Promise<boolean>/);
  assert.match(form, /Modal\.confirm\(\{[\s\S]{0,600}?onOk: \(\) => resolve\(true\)/, '确认框没接到真正的放行动作');
  assert.match(form, /if \(minDepositUsd === 0 && !\(await confirmZeroDeposit\(\)\)\) return;/, '保存时填 0 没有走确认');
  assert.match(form, /\{minDepositUsd === 0 && \([\s\S]{0,300}?<Alert/, '填 0 之后没有常驻警示');
});

test('平台的租户页**不**展示返佣配置 —— 那是租户自治的经营参数', () => {
  const panel = read('src/app/platform/tenants/TenantConfigPanel.tsx');
  const code = panel.replace(/\{?\/\*(?:(?!\*\/)[\s\S])*?\*\/\}?/g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  // 钉**渲染标记**不钉「推广返佣」四个字:页面上留着一句正确的说明
  // 「…推广返佣…由租户在自己后台配置」,它说的正是「这里没有它」(纪律 ②ʸ)。
  assert.ok(!code.includes('推广返佣(只读)'), '返佣块又回到平台的渠道详情里了');
  for (const label of ['总开关', '各级比例', '需下线已充值', '单人封顶', '里程碑奖金']) {
    assert.ok(!code.includes(`label: '${label}'`), `返佣的「${label}」又回到平台侧了`);
  }
  assert.doesNotMatch(code, /setLoyalty\(/, '控件撤了而数据还在取 —— 看不见的重复取数');
  // **反向锚**:租户自己那边必须仍然看得见、改得了,否则这不是「撤重复」而是「删能力」。
  // 那句「注册空号即可产生佣金」原本**只长在平台那块**上,随它一起没了。
  // 租户侧有自己的一句(措辞不同),钉它 —— 这一条是**反向锚**:
  // 平台撤掉展示的前提是「租户自己那边完整」,否则这不是撤重复而是删能力。
  const form = read('src/app/admin/referrals/ReferralSettingsForm.tsx');
  assert.match(form, /推广人注册一批空号就能产生佣金/,
    '租户侧也没了这句警示 —— 平台撤掉展示的前提是租户自己那边完整');
});

// ── 顺带:打码倍数为 0 时不该露出有效期(现金不会过期)────────────────────
test('打码倍数为 0 时不显示有效期 —— 那一档发的是现金,根本不会过期', () => {
  const form = read('src/app/admin/referrals/ReferralSettingsForm.tsx');
  assert.match(form, /\{milestoneWagering > 0 && \([\s\S]{0,400}?锁定奖金有效期/);
  assert.equal(referralMilestoneWageringMultiplier(tenantWith({ referralMilestoneWagering: 0 })), 0);
});

// ── 2026-09-11 返佣盘点 #4:**玩家那句话也跟着配置走** ───────────────────
// 08-08 把有效期改成可配时,只改了后台那句并装了守卫(上面那条),玩家页那句「30 天内」
// 原样留着 —— 运营改成 7 天,玩家被告知 30 天,第 8 天奖金被没收时他手里有截图。
// 两处**各钉各的**(纪律 ②⁷):后台那条绿不代表玩家这条对。
test('**玩家推广页的有效期来自接口,不许写死天数**(盘点 #4)', () => {
  const api = read('src/app/api/account/referrals/route.ts');
  assert.match(api, /milestoneExpiryDays: referralMilestoneExpiryDays\(tenant\)/,
    '接口没把租户配置的有效期发给玩家页 —— 页面只能写死一个数');
  const page = read('src/app/(member)/referral/ReferralClient.tsx');
  assert.match(page, /\$\{data\.milestoneExpiryDays\} 天内未完成/, '玩家页那句没用接口发来的有效期');
  // 反向:代码行里(滤掉注释)不许再出现「数字 + 天内未完成」这种写死的说法。
  const code = page.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');
  assert.doesNotMatch(code, /\d+\s*天内未完成/, '玩家页又写死了一个天数');
});

// ── 2026-09-11 返佣盘点 #3:**总开关管整个推广计划** ─────────────────────
// 开关此前只接在计提入口上(`referralGuards` 那条钉着),里程碑两条路径都不查它 ——
// 运营关了「启用推广返佣」,里程碑奖金照发。PO 选 A:开关管整个计划;关闭期间达标的开回后补发。
// 两个发钱入口**各钉各的**:计提那条在 `referralGuards.test.ts`,这里钉里程碑。
test('**里程碑也要过总开关**,而且开关在发放之前短路(盘点 #3)', () => {
  const src = read('src/lib/referrals.ts');
  const fn = regionFrom(src, 'async function awardMilestonesFor(', '// Auto-award referral milestones',
    '里程碑的共用实现');
  const gate = fn.indexOf('if (!referralEnabled(args.tenant)) return 0;');
  assert.ok(gate > 0, '里程碑的共用发放函数没读总开关 —— 运营关了推广返佣,奖金照发');
  const grant = fn.indexOf('grantLockedBonus(tx');
  const cash = fn.indexOf('creditCash.grant(tx');
  assert.ok(grant > gate && cash > gate, '开关必须在两种发放(锁定奖金 / 现金)之前短路');
  // 「补发」靠的是:开关判定只是 return 0(这一轮跳过),不写任何「已处理」标记 ——
  // 扫描下一轮重算时仍会把缺的档位补上。写了标记 = 关闭期间达标的永久丢失。
  const before = fn.slice(0, gate);
  assert.doesNotMatch(before, /referralMilestoneAward\.create/, '开关之前不许落任何发放记录');
});
