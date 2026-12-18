import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_MAX_ADJUST_PER_TX_CENTS, overAdjustLimit, needsNameConfirm,
} from '../src/lib/adjustLimits';
import { keys } from '../src/lib/rewards';

// 后台「调整用户余额」内控护栏(PRD 2026-07-27,B 方案)。
//
// 这条路径的特点是**由人直接决定金额**,而且此前完全裸奔:双击就是两笔钱、金额没上限、
// 审计查不到为什么。下面按「它错了会发生什么」逐条钉。

// ── 单笔上限:主护栏 ────────────────────────────────────────────────────────
test('单笔上限按绝对值判 —— 扣钱方向多打一个 0 同样是事故', () => {
  const cap = 100_000n; // $1,000
  assert.equal(overAdjustLimit(100_000n, cap), false, '正好等于上限应放行');
  assert.equal(overAdjustLimit(100_001n, cap), true);
  assert.equal(overAdjustLimit(-100_001n, cap), true, '**扣钱没按绝对值判**:反方向的手滑会漏网');
  assert.equal(overAdjustLimit(-50_000n, cap), false);
});

test('上限为 0 = 租户显式选择不限', () => {
  assert.equal(overAdjustLimit(999_999_999n, 0n), false);
});

// ── 大额二次确认:门槛派生自上限,不再多一个配置项 ──────────────────────────
test('二次确认门槛 = 上限的一半', () => {
  const cap = 100_000n;
  assert.equal(needsNameConfirm(49_999n, cap), false);
  assert.equal(needsNameConfirm(50_000n, cap), true, '正好一半就该确认');
  assert.equal(needsNameConfirm(-60_000n, cap), true, '扣钱同样按绝对值');
});

test('上限为「不限」时二次确认不能整个失效', () => {
  // 若用 cap=0 直接算一半,门槛会变成 0 → 要么每笔都确认、要么(写反了)永不确认。
  // 两种都不对:这里明确用平台默认的一半兜底。
  assert.equal(needsNameConfirm(DEFAULT_MAX_ADJUST_PER_TX_CENTS / 2n, 0n), true);
  assert.equal(needsNameConfirm(DEFAULT_MAX_ADJUST_PER_TX_CENTS / 2n - 1n, 0n), false);
});

// ── 幂等键 ──────────────────────────────────────────────────────────────────
test('幂等键随 opRef 变,不随金额变', () => {
  // **不随金额变**是刻意的:同一次操作重试时金额不该影响去重;
  // 而「同一玩家、同一金额、两次独立操作」由不同的 opRef 区分开,不会被误吞。
  assert.equal(keys.adminAdjust('u1', 'op-a'), keys.adminAdjust('u1', 'op-a'));
  assert.notEqual(keys.adminAdjust('u1', 'op-a'), keys.adminAdjust('u1', 'op-b'));
  assert.notEqual(keys.adminAdjust('u1', 'op-a'), keys.adminAdjust('u2', 'op-a'));
});

// ── 接线:纯函数对了但接错地方,故障形态一模一样 ────────────────────────────
// **负向断言必须先剥注释**:这些文件的注释里就写着「不得 create()+catch P2002」,
// 全文匹配会命中这句解释而不是真实现 —— 本项目踩过三次的守卫空转形态。
const strip = (path: string) => {
  const raw = readFileSync(path, 'utf8');
  const s = raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(s.length > 800, `${path} 剥完注释内容过短 —— 守卫会空转`);
  return s;
};

// ── 接线:纯函数对了但接错地方,故障形态一模一样 ────────────────────────────
//
// 2026-08-02 这条守卫红过一次,红得很对:调额逻辑为了让审批闸的执行器能调,
// 从路由搬进了 `adminAdjust.ts`,而守卫钉的是「**路由文件里**要出现 creditCash.grant」。
// 教训是守卫该钉**事实**而不是**文件路径**;搬家之后事实变成了两半,所以断言也拆两半:
//   ① 服务层仍然守着全部资金护栏;
//   ② 路由真的调了服务层(搬出去却没人调 = 能力静默消失,typecheck 不会响)。
test('调额的资金护栏都在服务层(纯函数守卫不覆盖接线)', () => {
  const svc = strip('src/lib/adminAdjust.ts');

  assert.match(svc, /creditCash\.grant\(/,
    '加钱没走统一发放原语 —— 幂等/预算/留痕全都不会发生');
  assert.match(svc, /keys\.adminAdjust\(/, '幂等键不是从唯一来源生成的');
  assert.match(svc, /scopeBudget\('mech:admin_adjust'\)/, '没挂预算档');
  assert.match(svc, /overAdjustLimit\(/, '没有校验单笔上限 —— 主护栏没接上');

  // 单笔上限必须在**服务层**读、而不是只在提交侧读:走审批时挂起期间上限可能被调低,
  // 按批准时的尺子算(PRD §3.3 闸③)。只在路由校验的话,审批通过的那一刻没人再看它。
  assert.match(svc, /loadAdjustLimits\(/, '上限不是在执行时读的 —— 审批挂起期间改配置会失效');

  // 扣钱的幂等锚必须用 createMany(skipDuplicates)。**不得** create()+catch P2002:
  // 事务内唯一冲突会 ABORT 整个事务(ADR-21 约束 1),重复提交会变成 500 而不是干净短路。
  assert.match(svc, /rewardGrant\.createMany\(/, '扣钱没有幂等锚');
  assert.match(svc, /skipDuplicates:\s*true/, '幂等闸没用 skipDuplicates');
  assert.ok(!/catch[^)]*P2002/.test(svc), '幂等改用了 catch P2002 —— 会毒化事务');
});

test('路由真的调了服务层 + 权限与入参校验还在(搬出去没人调 = 能力静默消失)', () => {
  const route = strip('src/app/api/admin/users/route.ts');

  assert.match(route, /adjustUserBalance\(/,
    '路由没调服务层 —— 调额逻辑搬出去了却没人调用,后台点了没反应且不报错');
  assert.match(route, /hasPermission\(admin, 'users\.adjust'\)/,
    '调额没有独立权限校验 —— 能封号的人又能发钱了');

  // 幂等短路时不许再写一条审计(否则审计笔数比真实发生的多)
  assert.match(route, /if \(r\.duplicated\)[^]{0,120}return jsonOk/, '幂等短路没有提前返回,会重复写审计');

  // 理由必填必须在**服务端**校验 —— 只在前端拦等于没拦
  assert.match(route, /reason: z\.string\(\)[^,]*\.min\(1/, '调整原因没有在服务端校验非空');
  assert.match(route, /opRef: z\.string\(\)/, '接口没有收 opRef');
});

test('账本形状不许变 —— 变了报表口径就漂', () => {
  // 统一原语内部落的是 ADJUSTMENT + EXTERNAL→USER,与改造前手写的逐字一致,
  // 所以月度可结算 GGR / 资金毛利桥 / 玩家余额记录标签全都不受影响。
  // **这是本次改造最大的连带风险点**,钉住它:原语的 move() 一旦改用别的 type,这里会红。
  const rewards = readFileSync('src/lib/rewards.ts', 'utf8');
  const move = rewards.match(/async function move\([^]*?\n\}/);
  assert.ok(move, '找不到 move() —— 守卫会空转');
  assert.match(move[0], /type: 'ADJUSTMENT'/,
    '统一原语不再落 ADJUSTMENT —— 后台调额的账本口径会漂,月度可结算 GGR 认的就是这个类型');

  // reason 是事实上的枚举,拼错只会让玩家余额记录的标签静默退化成「调整」
  assert.match(rewards, /'admin_adjust'/, "RewardReason 里少了 'admin_adjust'");
});

test('单笔上限是真配置面:有入口、有人读、进部署清单', () => {
  // 「字段在、开关在、没人读」是本项目定义的假配置面。三处缺一即红。
  const put = readFileSync('src/app/api/admin/tenant/route.ts', 'utf8');
  assert.match(put, /adjustLimits/, '租户配置接口不收 adjustLimits —— 运营改不了');
  // 2026-09-19(T13b):失效缓存这一步搬进了**两条落库路径共用**的 `applyTenantConfigEffects`
  // (直接保存 / 「放松管控」审批批准后的执行器各调一次)。原来这条钉的是「路由文件里出现
  // `invalidateAdjustLimits(`」—— 那是实现位置不是落点,搬一次就红,而行为一点没变。
  // 现在两段各钉一条:路由要调共用函数 · 共用函数里真的失效了调额上限的缓存。
  assert.match(put, /applyTenantConfigEffects\(/, '保存后没跑共用的落库副作用 —— 缓存不会失效,运营会以为没保存成功');
  const effects = readFileSync('src/lib/tenantConfigEffects.ts', 'utf8');
  assert.match(effects, /invalidateAdjustLimits\(/, '共用副作用函数里没有失效调额上限的缓存 —— 两条路径一起失去它'); 

  // 这个输入框搬过两次,**守卫每次都跟着落点走**(拆页时漏改跨页引用正是「能力消失」
  // 的典型形态,这条断言两次都当场红了,是它该有的行为):
  //   2026-08-10 站点基础 → 系统配置的「风险与额度」Tab(它是资金护栏,不该和品牌名共用保存按钮)
  //   2026-08-31 那个 Tab → 风控组下的独立页 `/admin/limits`「资金限额」(归属理由见 page.tsx)
  const form = readFileSync('src/app/admin/limits/LimitsForm.tsx', 'utf8');
  assert.match(form, /adjustMaxPerTx/, '后台没有配置入口');
  // 并且它真的被页面渲染了 —— 文件在但没人 import 与"没有入口"是同一件事。
  assert.match(readFileSync('src/app/admin/limits/page.tsx', 'utf8'), /<LimitsForm\b/,
    '资金限额表单没有被任何页面渲染');
  // 菜单里也要有那一项 —— 页面在但进不去,同样是没有入口。
  assert.match(readFileSync('src/lib/permissions.ts', 'utf8'), /path: '\/admin\/limits'/,
    '「资金限额」没有进菜单 —— 运营点不到这一页');

  const guide = readFileSync('src/lib/deploymentConfig.ts', 'utf8');
  assert.match(guide, /key: 'adjustLimits'/, '部署指南清单漏列 —— 新租户上线时不会有人想起来配');
});

test('资金限额归风控:报警线与拒绝线必须互相点名,且不许再有两个最小充值入口', () => {
  // 2026-08-31 用户提出「风险与额度是不是该放风控」时查出来的真实成因:
  // **同一批维度有两个数,一个报警一个拒绝,而它们分在两个菜单组里** ——
  // 运营想拦大额下注会去风控改「大额投注告警」($100),改完注照下、只是多收告警,
  // 真正的拒绝闸($5000)在两个菜单组之外的一个 Tab 里。不报错、后台看着一切正常。
  //
  // 四条**各钉一条,不合并**(纪律 ②⁷):合成「至少有一处还在」的话,
  // 删掉指路、或把页面挪回基础配置组,都会照样绿。
  const read = (p: string) => readFileSync(p, 'utf8');

  // ① 页面挂在风控组(不是基础配置组)——「挪回去」会红
  const nav = read('src/lib/permissions.ts');
  assert.match(nav, /path: '\/admin\/limits', label: '资金限额', perm: 'settings\.manage', group: 'risk'/,
    '「资金限额」不在风控组了 —— 它与风控规则是同一批维度的两个数,分组就会重演"改了报警线以为拦住了"');

  // ② 风控规则页要说清「这里是报警线、拒绝线在那边」,并真的给出落点
  const rules = read('src/app/admin/risk/RiskRulesForm.tsx');
  assert.match(rules, /报警线/, '风控规则页没说明自己配的是报警线');
  assert.match(rules, /href="\/admin\/limits"/, '风控规则页没有指向资金限额页的链接 —— 只说"有个别的地方"等于没说');

  // ③ 资金限额页要反向说清自己是拒绝闸(两个方向都要,只有一边的话从另一边进来的人看不到)
  const limits = read('src/app/admin/limits/LimitsForm.tsx');
  assert.match(limits, /越线即拒绝|直接被拒/, '资金限额页没说明自己是拒绝闸,而不是报警线');

  // ④ 最小充值金额只许有一个入口。它写的是 `config.deposit.minUsd`,
  //    而「资金托管」页一直就有一个 —— 两个页面两个保存按钮是本项目明令禁止的形态。
  const custody = read('src/app/admin/config/CustodyForm.tsx');
  // ⚠️ 匹配要带右引号收边:写成 /setMinDeposit/ 的话,把它改成 `setMinDepositX`
  //(即接口再也不认这个 action)照样绿 —— 证伪时当场撞到,与「先问这个名字是不是
  // 别的名字的前缀」是同一个坑,这次栽在自己写的守卫上。
  assert.match(custody, /action: 'setMinDeposit'/, '资金托管页没有最小充值入口了 —— 那这个字段就没人能改');
  assert.doesNotMatch(limits, /depositMinUsd/, '资金限额页又出现了最小充值 —— 与资金托管页写的是同一个字段');
});

test('最小充值三态没在合并入口时丢掉:留空 = 回退平台默认', () => {
  // 拆页丢能力不是瘦身是截肢。被删掉的那个入口有「留空 = 用平台默认」这一档,
  // 保留下来的资金托管那份原来**没有** —— 它把清空当成 0(= 不设下限)。
  // 合并时把这一档补了过去,这条钉住它别再退回去。
  const custody = readFileSync('src/lib/custody.ts', 'utf8');
  assert.match(custody, /export function tenantMinDepositUsdRaw/,
    '拿不到"显式配过没有"了 —— 界面就分不出「配了 0」和「没配过」');
  assert.match(custody, /usd: number \| null/, 'setMinDepositUsd 不再接受 null —— 清空就没法回退平台默认');
  assert.match(custody, /delete dep\.minUsd/, '传 null 时没有真的删键,只是写了个别的值');
  // 接口层也要收得下 null,否则界面上的"留空"只是画上去的。
  assert.match(readFileSync('src/app/api/admin/custody/route.ts', 'utf8'),
    /setMinDeposit'\), usd: z\.number\(\)\.min\(0\)\.max\(1_000_000\)\.nullable\(\)/,
    '接口的 zod 不收 null —— 清空会被拒或被静默当成 0');
  // 平台默认由服务端下发,界面不许自己写死 $1(改过 env 的实例上那句提示会说谎)。
  assert.match(custody, /minDepositUsdDefault: platformDefaultMinDepositUsd\(\)/,
    'view 不再下发平台默认值 —— 界面只能猜一个数写在提示里');
});

test('出款载荷里的浮点金额只许用于显示 —— 名字必须自带警告', () => {
  // 2026-08-26 复评发现:派单载荷里有 `Number(netCents)/100`。核实后只被签名器的
  // 一行日志消费(上链金额走 BigInt `amountBaseUnits`),所以不是资损路径 ——
  // 但它是个陷阱字段:下一个人拿它做比较/计算就把钱放到了浮点上(金额红线)。
  // 钉两头:① 字段名必须带 DisplayOnly ② 旧的裸名 netUsd 不许在派单载荷里复活。
  const src = readFileSync('src/lib/withdrawals.ts', 'utf8');
  const i = src.indexOf('export async function claimQueuedPayouts');
  assert.ok(i > 0, 'claimQueuedPayouts 没找到 —— 守卫锚点丢了');
  const region = src.slice(i);
  assert.match(region, /netUsdDisplayOnly: Number\(netCents\) \/ 100/, '派单载荷里的浮点金额没有 DisplayOnly 名字');
  assert.doesNotMatch(region, /\bnetUsd:\s*Number\(/, '裸名 netUsd 又回来了 —— 名字不再自带警告');
});
