import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { rebateRateBps, computeRebate, applyDailyCap } from '../src/lib/rebate';
import { boostedRateBps } from '../src/lib/promoBoostSpec';
import { CROSS_TENANT_SWEEPS } from '../src/lib/crossTenantSweeps';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const MATRIX = { pricing: 'matrix' as const, mode: 'realtime' as const, matrix: { '0': 50, '3': 100 } };

// ── 加成只加在费率函数里面(PRD §3.3 的承重件)────────────────────────────
test('费率函数带上加成:同一个函数,同一个数', () => {
  assert.equal(rebateRateBps(MATRIX as never, 0, 0n), 50, '不传加成时必须与加它之前逐字节等价');
  assert.equal(rebateRateBps(MATRIX as never, 0, 0n, 0), 50, '加成 0 不该改变任何东西');
  // +25%(2500bps):50 → 62(向下取整,与 computeRebate 同一条口径)。
  assert.equal(rebateRateBps(MATRIX as never, 0, 0n, 2500), 62);
  assert.equal(rebateRateBps(MATRIX as never, 0, 0n, 2500), boostedRateBps(50, 2500),
    '费率函数自己算了一遍加成 —— 合成口径必须只有 `boostedRateBps` 一处');
  // 阶梯档同样受加成:加在档位之后,不是改档位。
  const tiered = { pricing: 'tiered' as const, mode: 'daily' as const, tiers: [{ minCents: 0, bps: 20 }, { minCents: 1000, bps: 40 }] };
  assert.equal(rebateRateBps(tiered as never, 0, 2000n), 40);
  assert.equal(rebateRateBps(tiered as never, 0, 2000n, 5000), 60, '阶梯档没吃到加成');
});

test('加成后仍受日封顶约束(封顶在其后,顺序不变)', () => {
  const base = computeRebate(100_000n, rebateRateBps(MATRIX as never, 0, 0n));        // 500
  const boosted = computeRebate(100_000n, rebateRateBps(MATRIX as never, 0, 0n, 10_000)); // 1000
  assert.ok(boosted > base);
  // 日封顶 600:加成后的毛额被截到 600,**加成不能把封顶架空**。
  assert.equal(applyDailyCap(boosted, 0n, 600n), 600n);
  // 而「这一笔实际多给了多少」= 两边都过封顶之后的差额,不是毛额差。
  const paidExtra = applyDailyCap(boosted, 0n, 600n) - applyDailyCap(base, 0n, 600n);
  assert.equal(paidExtra, 100n, '按毛额差扣额度的话,截掉的那 400 会白白吃掉运营的额度');
});

// ── 接线:三个人均费率落点都读同一份加成 ──────────────────────────────────
test('接线:实时计提 / 日结 / 玩家页三处都带上了加成', () => {
  const accrual = read('src/lib/rebateAccrual.ts');
  // **逐处各钉一条**(②⁷):合成一条「文件里出现过 boostBps」的话,漏掉日结那一处照样绿,
  // 而那正是「实时按加成算、日结按原价算」的形态。
  assert.match(accrual, /const rate = rebateRateBps\(cfg, u\.vipLevel, 0n, boost\?\.boostBps \?\? 0\);/,
    '实时计提没把加成带进费率');
  assert.match(accrual, /const rate = rebateRateBps\(b\.cfg, u\.vipLevel, turnover, boost\?\.boostBps \?\? 0\);/,
    '日结没把加成带进费率');
  const view = read('src/lib/vipView.ts');
  // **钉「取了加成」而不是钉某个函数名** —— 第一版写死了 `activeBoostBps`,
  // 第四段为了给玩家显示「还剩多少」改成取整行的 `activeBoostOf`,守卫就红在了
  // 一次完全正确的改动上(这一轮第三次撞同一形态)。两个取数口都走同一份合并规则。
  assert.match(view, /activeBoost(Bps|Of)\(tenant\.id, user\.id, 'rebate'\)/,
    '玩家页没取加成 —— 页面显示 0.5%、到账 0.75%,而两处代码单看都对');
  // ⚠️ 2026-09-12 汇流:锚从 `todayTurnover,` 换成 `live,` —— 本地那条线给装配加了
  // 第 6 个入参(次日场馆的实时汇总),加成于是排在它后面。**钉的事情一个字没变**:
  // 取到的加成真的喂进了装配,而不是取了放着。这条上面两行注释说的就是这个道理 ——
  // 钉行为不钉写法,否则守卫会红在完全正确的改动上。
  assert.match(view, /live, boost\?\.boostBps \?\? 0\)/,
    '取了加成却没喂进比例表的装配 —— 取数白做,页面还是原价');
});

test('接线:扣额度与发钱在同一个事务里,而且扣的是封顶之后的差额', () => {
  const src = read('src/lib/rebateAccrual.ts');
  // 实时那条:`consumeBoostInTx` 必须落在 `prisma.$transaction` 的回调里。
  const rt = regionFrom(src, 'await prisma.$transaction(async (tx) => {', '\n}\n', '实时计提事务');
  assert.match(rt, /await consumeBoostInTx\(tx, \{/, '实时计提在事务外扣额度 —— 钱发了、额度没扣就是静默超发');
  assert.match(rt, /wantExtraCents: grant - baseGrant/,
    '扣的是毛额差而不是封顶后的差额 —— 被封顶截掉的那部分没发给玩家,却把运营的额度用掉了');
  assert.match(rt, /grant = baseGrant \+ taken\.extraCents/,
    '没按真的扣到的数发 —— 额度剩 $3 而这一笔想给 $10 时会发出 $10,封顶被击穿');
  // 日结那条同理,单独一条(两条路各自会错)。
  const daily = regionFrom(src, 'await prisma.$transaction(async (tx) => {\n          // 加成扣额度', '\n      } catch (e) {', '日结事务');
  assert.match(daily, /await consumeBoostInTx\(tx, \{/, '日结在事务外扣额度');
  assert.match(daily, /grant = baseGrant \+ taken\.extraCents/, '日结没按真的扣到的数发');
});

test('接线:扣减在行锁内做,而且判定全在纯层', () => {
  const src = read('src/lib/promoBoost.ts');
  const body = regionFrom(src, 'export async function consumeBoostInTx(', '\n/**', '加成扣减');
  assert.match(body, /FOR UPDATE/,
    '扣减没在行锁内做 —— 两笔并发计提会各读到同一个旧值,一份额度被扣两次(账目全对、零信号)');
  assert.match(body, /boostPayout\(facts, a\.wantExtraCents\)/,
    '扣减自己算了一遍「该给多少」—— 部分核销的口径必须只有 `boostPayout` 一处');
  assert.match(body, /status: 'USED', closedAt: now/,
    '额度用完没落终态 —— 玩家页会一直显示「加成中,还剩 $0.00」');
  // 拿不到加成**不许抛**:抛出去会把一整笔正常的返水计提一起回滚。
  assert.doesNotMatch(body, /throw new/, '扣不到加成时抛了异常 —— 会把正常的返水计提一起回滚');
});

test('清理任务:挂上了、登记了,而且明写它不影响谁能拿到加成', () => {
  const sched = read('src/lib/scheduler.ts');
  assert.match(sched, /key: 'promo-boost-sweep'/, '清理任务没挂进调度器 —— 过期的加成永远挂着 OPEN');
  assert.match(sched, /run: \(now\) => sweepBoosts\(now\)/, '挂了名字没接函数');
  const entry = CROSS_TENANT_SWEEPS.find((x) => x.symbol === 'sweepBoosts');
  assert.ok(entry, '跨租户清理任务没进登记表 —— 隔离守卫会红,或者更糟:有人加了注释豁免');
  assert.match(entry!.reason, /现值现算|不影响/,
    '登记理由没写清「它不影响谁能拿到加成」—— 下一个人会以为任务停摆等于所有人失去加成');
  // **生效判定不许依赖这个任务**:依赖它的形态是任务停一天 = 所有人多拿一天加成。
  const boost = read('src/lib/promoBoost.ts');
  const active = regionFrom(boost, 'export async function activeBoostOf(', '\n/** 玩家页', '生效判定');
  assert.match(active, /mergeBoost\(all, kind, now\)/, '生效判定没走纯层的 `mergeBoost`(取最高不叠加)');
  assert.doesNotMatch(active, /EXPIRED|closedAt/,
    '生效判定读了清理任务落的终态 —— 任务停一天,所有人就多拿一天加成');
});

test('后台价目表刻意不带加成(那是配置本身,与某个玩家无关)', () => {
  const src = read('src/lib/venueOverviewSpec.ts');
  assert.doesNotMatch(src, /boostBps/,
    '后台生效值总览带上了某个玩家的加成 —— 那张表渲染的是配置的档位,不是谁的实得');
});

// ── 发放侧(批 4b 第三段)────────────────────────────────────────────────
// 「配得出来但没人发」与「发得出来但运营点不到」是同一枚硬币的两面,两边都钉。

test('接线:四条发放路径都认识加成动作,且落行与发放同事务', () => {
  // **逐条各钉一条**(②⁷):合成一条的话,漏掉任一条路径照样绿 ——
  // 而漏掉的形态是「这类触发下配了加成,活动照跑、加成行永远不出现」。
  const sites: Array<[string, string]> = [
    ['src/lib/promoExecutor.ts', '事件 / 进度'],
    // ⚠️ **周期结算那条路的发钱代码 2026-09-18(批 3)搬进了 `promoGrantCore.ts`** ——
    // 搬的理由是人工审核:批准之后发的那一笔与定时结算发的那一笔必须是**同一段代码**
    // (两个调用点各写一份的形态是「两条路发出去的钱账本形状不一样」,而每一处单看都对)。
    // **这一行断言的内容一个字没改**,只换了它指的那个文件。
    ['src/lib/promoGrantCore.ts', '周期结算'],
    ['src/lib/promoInvocationExecutor.ts', '运营手动'],
  ];
  for (const [file, label] of sites) {
    const src = read(file);
    assert.match(src, /grantRateBoost\(tx, \{ \.\.\.common, reason: 'bonus_grant' \}\)/,
      `${label} 这条路不认识加成动作 —— 配了加成的活动在这条触发下一分不发、零报错`);
    assert.match(src, /await createBoostInTx\(tx, \{/,
      `${label} 走了 L1 却没落加成行 —— 预算扣了、玩家什么都没拿到`);
  }
  // 事件那个文件里有两条路(普通发放 + 进度),各出现一次 —— 只钉「出现过」的话
  // 漏掉进度那条照样绿。
  const exec = read('src/lib/promoExecutor.ts');
  assert.equal((exec.match(/await createBoostInTx\(tx, \{/g) ?? []).length, 2,
    '事件文件里应有两处落行(普通发放 + 挑战进度)——少一处就是那条路悄悄不发加成');
});

test('加成动作不动钱,但预算那两步一步不少', () => {
  const src = read('src/lib/rewards.ts');
  const body = src.slice(src.indexOf('export function grantRateBoost('), src.indexOf('// ── 计提:入待结算账户'));
  assert.match(body, /runGrant\(tx, a, PRIMITIVE_GRANT_BOOST, async \(\) => \(\{\}\)\)/,
    '加成原语记账了 —— 它发的不是钱;或者没走 runGrant,那样预算与幂等闸会一起丢');
  // `runGrant` 是共用骨架,所以「走了它」= 预算两步都在。这里再钉骨架本身没被改掉。
  assert.match(src, /await checkBudget\(tx, a\.budgetRef, a\.amountCents, a\.tenantId, cur\);/);
  assert.match(src, /await commitBudget\(tx, a\.budgetRef, a\.amountCents, a\.tenantId, cur\);/);
});

test('玩家看到的是「比例多给」,不是「充值送你一笔」', () => {
  // 这条钉的是 2026-08-01 那次「玩家页三句话全错」的同型防线:
  // 加成活动若按触发方式归类,一条充值触发的加成会被渲染成充值奖励。
  const src = read('src/lib/promoPlayer.ts');
  const kindAt = src.indexOf("if (spec.actions[0]?.type === 'grantRateBoost') return 'boost';");
  // ⚠️ **锚点 2026-09-20 改过**:原来钉的是整句 `if (…'sweep') return 'cashback';`,
  // 而 sweep 加了第二个人群之后那一行变成了代码块(要按 `population` 分叉),
  // 字面量对不上 —— **钉的是实现写法,不是那条顺序**。现在只钉 `if (…'sweep')` 这个开头。
  const sweepAt = src.indexOf("if (spec.trigger.kind === 'sweep')");
  assert.ok(kindAt > 0, '玩家侧没有「加成」这一类 —— 加成活动会被渲染成别的活动');
  // **两个锚点都要有前置断言**:只断言 kindAt 的话,加成那条锚点一旦消失,
  // `-1 < sweepAt` 恒真 —— 守卫静默放行,而那正是它要防的缺陷(纪律 ②ᵃ)。
  assert.ok(sweepAt > 0, 'sweep 的分档判定不见了 —— 守卫已失去目标,不是代码没问题');
  assert.ok(kindAt < sweepAt, '按触发方式先判了 —— 周期结算触发的加成会被说成「亏损返现」');

  const copy = read('src/lib/promoPlayerCopy.ts');
  // 文案层有**两处** `kind === 'boost'`(主句 + 条款行)。
  // ⚠️ 第一版这里写的是 `slice(indexOf('boost'), indexOf('challenge'))` —— `indexOf`
  // 取的都是**第一处**,于是切出来的只有主句那一段,往条款行里塞一句「打码 3×」
  // 证伪时**一动不动**(纪律 ②ᵃ:按锚点切片的负向断言会静默变绿)。
  // 现在逐段切、逐段判,并先断言「确实有两段」——段数不对就说明结构变了,该有人来看。
  const segs = [...copy.matchAll(/if \(p\.kind === 'boost'\) \{[\s\S]*?\n  \}/g)].map((m) => m[0]);
  assert.equal(segs.length, 2, `文案层的加成分支应有两处(主句 + 条款行),实际 ${segs.length}`);
  // ⚠️ **先滤掉注释**:那两段的注释里就写着「不显示打码倍数」,不滤的话守卫会被
  // 自己要守的那句话喂饱、恒红(纪律 ②ʸ:扫描器分不出「主张」和「对主张的引用」)。
  const code = (x: string) => x.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  for (const [i, seg] of segs.entries()) {
    assert.doesNotMatch(code(seg), /打码/,
      `加成的第 ${i + 1} 段文案写了打码倍数 —— 它不发奖金,那是一个不存在的要求`);
  }
});

// ── 第四段:看得见 + 收得回 ────────────────────────────────────────────────

test('后台 360:四个数由服务端的纯层给,前端不重拼', () => {
  const route = read('src/app/api/admin/users/[id]/rate-boosts/route.ts');
  assert.match(route, /boostOperatorLine\(/, '那句话前端自己拼了 —— 同一笔加成会在两处显示两套数');
  assert.match(route, /remainingCents: remainingCents\(r\)\.toString\(\)/,
    '剩余额度让前端自己减 —— 少了「永不为负」那道夹取,界面上会出现「还剩 $-3」');
  // 两把钥匙必须分开:看得到 ≠ 改得动(与解除出款条件同一条判据)。
  assert.match(route, /adminScope\('users\.view', \{ tenantOnly: true \}\)/, '读用错了权限');
  assert.match(route, /adminScope\('users\.manage', \{ tenantOnly: true \}\)/,
    '撤销用了 `users.view` —— 每个能看玩家资料的人都能停掉他的加成');
  assert.match(route, /reason: z\.string\(\)\.refine\(\(v\) => v\.trim\(\)\.length > 0/,
    '撤销原因没有服务端非空校验 —— 只在前端拦等于没拦,而事后追责唯一能问的就是它');
  assert.match(route, /action: 'promo_boost\.revoke'/, '撤销没进审计日志');
});

test('撤销只撤得动生效中的,且必须带租户作用域', () => {
  const src = read('src/lib/promoBoost.ts');
  const body = regionFrom(src, 'export async function revokeBoost(', '\n/**', '撤销加成');
  assert.match(body, /where: \{ id: a\.boostId, tenantId: a\.tenantId, status: 'OPEN' \}/,
    '按 id 直接改 —— B 租户的运营能撤掉 A 租户玩家的加成(boostId 是界面传进来的参数);'
    + '或者没限 OPEN —— 再撤一次会把当初的结束时间与留痕覆盖成今天,事后看不出它是怎么结束的');
  assert.match(body, /if \(r\.count !== 1\) throw new PromoBoostError/, '撤不动时静默成功了');
});

test('返佣加成:计提侧真的接上了(否则是「配得出、发得出、不生效」)', () => {
  // 2026-09-17 计提改为按天结算(`referralDaily.ts`):加成快照在事务外按推广人批量取,扣额度在「推广人 × 结算日」事务里。
  const src = read('src/lib/referralDaily.ts');
  assert.match(src, /activeBoostsForUsers\(prisma, tenantId, \[\.\.\.activeReferrers\], 'referral'\)/,
    '返佣计提没取加成 —— 运营配得出、活动发得出加成行,而它一分不影响佣金');
  assert.match(src, /await consumeBoostInTx\(tx, \{/, '返佣没扣额度 —— 多给的钱不占额度,封顶形同虚设');
  // **在事务里必须用 `tx` 读,不能用全局 prisma**:调用方那个事务正握着一条连接
  // (而且刚取过 advisory 锁),再去池里要一条就是「事务等连接、连接等事务」;
  // 即便不锁死,读到的也是事务外的视图,与紧接着的锁内复读不是同一份世界。
  // 第一版写死了全局 `prisma`,而本地一条 E2E 都没跑过,这条路从没被走过。
  const boostSrc = read('src/lib/promoBoost.ts');
  assert.match(boostSrc, /db: Pick<Tx, 'promoRateBoost'>/,
    '批量取加成写死了用哪个客户端 —— 事务里的调用点没法传 tx');
  assert.doesNotMatch(boostSrc, /prisma as unknown as Tx/,
    '又把全局客户端强转成 tx —— 那个强转会让下一个人以为这里在事务里');
  assert.match(src, /const total = t\.baseAllowed \+ taken;/, '没按真的扣到的数发');
});
