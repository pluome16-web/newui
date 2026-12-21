// **兄弟路径一致性** E2E。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-siblings.ts
//
// 双轨退役(批次2)后本文件的职责收窄为:L3 各执行器之间的**同类护栏一致性**
// (perUser 竞态、历史锚、计数单一实现)+ 并发基建守卫(dispatch CAS / 调度租约)。
// 旧的 legacy↔L3 成对断言随 legacy 删除 —— 但「历史发放不得被 L3 重付」这一条
// 语义保留:test1/demo 是带旧路径历史接管的,锚必须对历史行continue生效。

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { runSweepExecutorForTenant, emptySweepExecSummary } from '../src/lib/promoSweepExecutor';
import { previousPeriodTz } from '../src/lib/cashbackPeriods';

/** 夹具租户没配时区 → `reportTzOf` 回落 480,与执行器实际用的值一致。
 *  **两处必须同值** —— 夹具按一个时区造数据、执行器按另一个切窗口的话,
 *  用例会红在一个与被测逻辑无关的地方(而排查方向会先指向发放代码)。 */
const FIXTURE_TZ = 480;
import type { DispatchEvent } from '../src/lib/promoDispatch';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

const ONCE_SPEC = {
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 1 } },
  budgetRef: { kind: 'rule', mode: 'strict' },
};

const SWEEP_CASH_SPEC = (campaignId: string) => ({
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '100000' }, params: {} }],
  limits: {},
  budgetRef: { kind: 'campaign', campaignId, mode: 'strict' },
});

async function cleanup(tenantId: string) {
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  const camps = await prisma.campaign.findMany({ where: { tenantId }, select: { id: true } });
  await prisma.systemState.deleteMany({ where: { key: { in: camps.map((c) => `cashback:weekly:${c.id}`) } } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.campaign.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function mkTenant(tag: string, live: boolean) {
  const t = await prisma.tenant.create({
    data: { slug: `sib-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'Sib', config: {} },
  });
  created.push(t.id);
  return t;
}

const evOf = (tenantId: string, userId: string, orderId: string): DispatchEvent => ({
  id: `ev-${orderId}-${Math.random().toString(36).slice(2)}`, tenantId, userId,
  type: 'deposit.credited', version: 2, occurredAt: new Date(),
  payload: { orderId, usdCents: '20000', depositIndex: 1 },
});

/**
 * 从去注释后的第 `li` 行里那个 `vipXp:` 起,取**到这一格结束为止**的源码:括号深度回到 0 时遇到的 `,`,
 * 或闭合外层对象的那个括号。字符串与行尾 `//` 注释里的括号不算。`branches` 是值里深度 0 处的每个对象字面量
 *(三元的每个分支各一个)。扫不到结尾返回 null —— 调用方当场红,不许静默放行。
 */
function vipXpCellAt(lines: string[], li: number): { cell: string; branches: string[] } | null {
  const src = lines.slice(li).join('\n');
  const keyAt = src.search(/vipXp\s*:/);
  let i = src.indexOf(':', keyAt) + 1;
  let depth = 0;
  let quote = '';
  let objStart = -1;
  const branches: string[] = [];
  const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
  for (; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); if (nl < 0) break; i = nl; continue; }
    if (c === '(' || c === '[' || c === '{') {
      if (c === '{' && depth === 0) objStart = i;
      depth++;
      continue;
    }
    if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return { cell: flat(src.slice(keyAt, i)), branches };   // 闭合了外层对象:这一格是最后一格
      depth--;
      if (c === '}' && depth === 0 && objStart >= 0) { branches.push(flat(src.slice(objStart, i + 1))); objStart = -1; }
      continue;
    }
    if (c === ',' && depth === 0) return { cell: flat(src.slice(keyAt, i)), branches };
  }
  return null;
}

async function main() {
  try {
    // ── ① perUser 竞态:两笔充值并发,限 1 次的规则只能发 1 笔(#223)────────────
    // 修复前:锁按 orderId 打,两笔不同充值拿两把不同的锁;priorGrantCount 在事务外读,
    // 双双读到 0 → 双双判可发 → 限 1 次发出 2 笔,账本/预算/幂等表全部自洽,零信号。
    const t1 = await mkTenant('peruser', true);
    const u1 = await prisma.user.create({ data: { tenantId: t1.id, username: `u-${t1.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
    const hash1 = contentHashOf(ONCE_SPEC);
    const r1 = await prisma.promoRule.create({
      data: {
        tenantId: t1.id, spec: ONCE_SPEC, triggerKind: 'EVENT', version: 1, contentHash: hash1, source: 'OPERATOR',
        status: 'ACTIVE', priority: 100, minEventVersion: 2, sourceCampaignId: null,
        displayName: '限一次', visible: false,
      },
    });
    await prisma.rewardBudget.create({ data: { tenantId: t1.id, scopeKey: `promo:${r1.id}`, currency: 'USD', budgetCents: 10_000_000n, grantedCents: 0n } });

    // 真并发:两笔不同 orderId 同时进执行器
    const sums = [emptyExecSummary(), emptyExecSummary()];
    await Promise.all([
      runExecutorForEvent(evOf(t1.id, u1.id, 'ord-A'), sums[0]),
      runExecutorForEvent(evOf(t1.id, u1.id, 'ord-B'), sums[1]),
    ]);
    const granted1 = await prisma.rewardGrant.count({ where: { tenantId: t1.id, ruleId: r1.id } });
    assert.equal(granted1, 1, `perUser:{max:1} 在并发下必须只发 1 笔,实际 ${granted1}(修复前为 2)`);
    assert.equal(sums[0].granted + sums[1].granted, 1, 'summary 也只该记一笔');
    ok('perUser 竞态:两笔充值并发,限一次的规则只发一笔(锁内复检生效)');

    // 串行补一枪:第三笔仍不得发(锁内复检不是只在并发下才起作用)
    const s3 = emptyExecSummary();
    await runExecutorForEvent(evOf(t1.id, u1.id, 'ord-C'), s3);
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t1.id, ruleId: r1.id } }), 1, '串行第三笔同样被限额挡住');
    ok('perUser 限额对串行后续充值同样生效');

    // ── ② **历史锚**:legacy 历史已付的返现期,L3 执行器不得重付 ─────────────────
    // 双轨已删,但历史行还在:test1/demo 带着旧路径的 BonusGrant 历史被 L3 接管。
    // sweep 执行器的组级 pre-grant 查的是 `BonusGrant(campaignId, sourceRef=periodKey:userId)`
    // —— 旧路径当年写的行必须还能挡住今天的 L3(锚是跨实现的业务事实,不是代码内部状态)。
    const win = previousPeriodTz('WEEKLY', new Date(), FIXTURE_TZ);
    const inWindow = new Date(win.start.getTime() + 12 * 3_600_000);
    const t4 = await mkTenant('anchor', true);
    const u4 = await prisma.user.create({ data: { tenantId: t4.id, username: `a-${t4.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
    await prisma.gameRound.create({
      data: {
        tenantId: t4.id, userId: u4.id, game: 'dice', currency: 'USD', betAmount: 60_000n, payoutAmount: 10_000n,
        serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {}, createdAt: inWindow,
      },
    });
    const camp4 = await prisma.campaign.create({
      data: {
        tenantId: t4.id, createdBy: 'e2e', name: '返现', trigger: 'CASHBACK', status: 'ACTIVE',
        bonusAmountCents: 0n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS',
        cashbackPercent: 10, cashbackPeriod: 'WEEKLY', payoutMode: 'CASH', budgetCents: 1_000_000n,
      },
    });
    const spec4 = SWEEP_CASH_SPEC(camp4.id);
    const hash4 = contentHashOf(spec4);
    await prisma.promoRule.create({
      data: {
        tenantId: t4.id, spec: spec4, triggerKind: 'SWEEP', version: 1, contentHash: hash4, source: 'MIGRATION',
        status: 'ACTIVE', priority: 100, minEventVersion: 1, sourceCampaignId: camp4.id,
        displayName: '返现规则', visible: false,
      },
    });
    // 直接种下"旧路径当年发过本期"的历史行(legacy 的锚形态:假 BonusGrant + sourceType=cashback)
    await prisma.bonusGrant.create({
      data: {
        tenantId: t4.id, userId: u4.id, campaignId: camp4.id, amountCents: 5_000n,
        wageringRequiredCents: 0n, expiresAt: new Date(), sourceType: 'cashback',
        sourceRef: `${win.key}:${u4.id}`, status: 'COMPLETED',
      },
    });
    const sw4 = emptySweepExecSummary();
    await runSweepExecutorForTenant(t4.id, new Date(), sw4);
    assert.equal(sw4.granted, 0, '历史已付的期,L3 一分不发(组级 pre-grant 对历史行生效)');
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t4.id } }), 0, '零 RewardGrant');
    // 反向:换一个没有历史的用户,同一期必须正常发(锚不能把闸拆成"永不发")
    const u4b = await prisma.user.create({ data: { tenantId: t4.id, username: `b-${t4.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
    await prisma.gameRound.create({
      data: {
        tenantId: t4.id, userId: u4b.id, game: 'dice', currency: 'USD', betAmount: 60_000n, payoutAmount: 10_000n,
        serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {}, createdAt: inWindow,
      },
    });
    const sw4b = emptySweepExecSummary();
    await runSweepExecutorForTenant(t4.id, new Date(), sw4b);
    assert.equal(sw4b.granted, 1, '无历史的用户照常发(闸只挡已付,不挡该发)');
    ok('**历史锚**:legacy 已付的期 L3 不重付 · 无历史的照常发(带历史接管的资金安全)');

    // ── ⑤ 负向源码守卫(退役后仍承重的那些)────────────────────────────────────
    const swx = await readFile(new URL('../src/lib/promoSweepExecutor.ts', import.meta.url), 'utf8');
    // CASH 档必须继续写锚行 —— 它是「历史锚」语义的另一半:今天写的行要能挡住明天的重跑
    //
    // ⚠️ **2026-09-19 改过范围,原来的是错的,别改回去。**
    // 原判据是「`promoSweepExecutor.ts` 这个文件里要出现 `bonusGrant.create`」——**钉文件,不是钉行为**。
    // 批 3 把发放抽进共用的 `promoGrantCore` 之后它就红了,而**锚行一行没少**
    // (`promoGrantCore.ts` 里照写 `bonusGrant.create` 与 `sourceType: 'cashback'`)。
    // 「红在正确的代码上比不扫更糟,它会被人关掉」——所以跟着调用链走,别钉某个文件。
    // 与 `e2e-promo-operability` 里那条打码范围守卫同一天、同一原因改的,两处是同类。
    //
    // **保护力没有变弱**:锚行从整条 sweep 发放路径上消失,仍然会红 ——
    // 那才是这条守卫真正要守的(锚没了 = 明天重跑会重付)。
    const sweepGrantSrc = async () => {
      if (/bonusGrant\.create/.test(swx)) return swx;
      for (const m of swx.matchAll(/from '\.\/([A-Za-z0-9_]+)'/g)) {
        try {
          const c = await readFile(new URL(`../src/lib/${m[1]}.ts`, import.meta.url), 'utf8');
          if (/bonusGrant\.create/.test(c)) return c;
        } catch { /* 不是本地模块 */ }
      }
      return '';
    };
    const swGrant = await sweepGrantSrc();
    assert.ok(/bonusGrant\.create/.test(swGrant),
      'sweep 发放路径上必须写 BonusGrant 锚行 —— promoSweepExecutor 自己没写,它 import 的本地模块里也没有');
    assert.ok(/sourceType: 'cashback'/.test(swGrant), '锚必须用 sourceType=cashback(与历史行同口径,否则挡不住)');
    assert.ok(!/runSweepExecutorForTenant\([^)]*\)\.catch\(\(\) => \{\}\)/.test(swx), 'runPromoSweepExecutor 不得用空 catch 吞掉整租户失败');
    assert.ok(/tenantErrors/.test(swx), '整租户失败必须有计数字段');
    const ex = await readFile(new URL('../src/lib/promoExecutor.ts', import.meta.url), 'utf8');
    assert.ok(/promo-exec:user:/.test(ex), 'perUser 规则必须取 per-user 锁');
    assert.ok(/pick\.perUserMax/.test(ex), '执行器必须在锁内复检 perUserMax');
    ok('源码守卫:CASH 锚行在写 · 无空 catch · perUser 锁内复检在位');

    // (退役批次2)⑥ 开关判定行为断言已删除 —— promoRulesV2 旗不复存在。

    // ── ⑦ #233 源码守卫(存活的两条:dispatch 写回 CAS + 调度租约)──────────────
    // FOR SHARE + 开关复检那组已随切换机器删除(锁的对家 rollback 不在了);
    // cutover 锁面守卫同理。写回 CAS 与调度租约与双轨无关,继续承重。
    const inv2 = await readFile(new URL('../src/lib/promoInvocationExecutor.ts', import.meta.url), 'utf8');
    const ex2 = ex; // ⑤ 已读
    // **只看代码行,不看注释**(#232/#233 的教训:注释解释"为什么"会让全文 grep 恒真)
    const codeOf = (src: string) => src.split('\n').filter((l) => {
      const t = l.trim();
      return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    }).join('\n');
    const disp = await readFile(new URL('../src/lib/promoDispatch.ts', import.meta.url), 'utf8');
    assert.ok(!/eventDispatch\.update\(\{\s*\n?\s*where: \{ id: row\.id \}/.test(disp), 'dispatch 写回不得用无条件的 update({where:{id}})');
    assert.ok(/status: 'processing' \}[\s\S]{0,200}increment: 1/.test(disp), '写回必须带 status:processing 的 CAS 条件且 attempts 用 increment');
    const sch = await readFile(new URL('../src/lib/scheduler.ts', import.meta.url), 'utf8');
    assert.ok(/RUNNING_LEASE_MS/.test(sch) && /NOT: \{ value: 'running' \}/.test(sch), 'scheduler.claim 必须拒绝抢占正在跑的 job(租约未过期时)');
    ok('#233 源码守卫:dispatch 写回 CAS · 调度租约(FOR SHARE 组随切换机器退役)');

    // ── ⑧ #235 源码守卫:perUser 计数**只有一个实现** ────────────────────────────
    // 修 #235 时发现同一段"数已领笔数"在三个文件里各写了一遍(影子/EVENT 执行器/
    // INVOCATION 执行器),而「影子连续 N 天零 diff」当切换判据的前提正是两侧走同一段
    // 判定 —— 三份同形代码里改一份漏两份,diff 报表看不出来(两边都变=仍是零差异)。
    // 现已收口到 `promoPriorGrants.priorGrantCounts`。守卫钉的是**收口本身**:
    // 谁再手写一份 `bonusGrant.count/groupBy(...campaignId...)` 当限领计数,这里立刻红。
    const priorSrc = await readFile(new URL('../src/lib/promoPriorGrants.ts', import.meta.url), 'utf8');
    assert.ok(/NOT: \{ sourceRef: anchor \}/.test(codeOf(priorSrc)),
      '`priorGrantCounts` 必须支持排除本次事件的锚(#235;历史 BonusGrant 与本单重投场景仍依赖它)');
    for (const [name, src] of [['promoExecutor', ex2], ['promoInvocationExecutor', inv2]] as const) {
      const code = codeOf(src);
      assert.ok(/priorGrantCounts\(/.test(code), `${name} 的 perUser 计数必须走 priorGrantCounts(单一实现)`);
      // 例外:promoExecutor 的**锁内**复检是另一件事(事务内 tx.* 复检,#223),用 tx. 前缀区分
      const handRolled = code.split('\n').filter((l) => /(?<!tx\.)(bonusGrant|rewardGrant)\.(count|groupBy)\(/.test(l));
      assert.deepEqual(handRolled, [], `${name} 不得手写限领计数(第二份实现必然与 priorGrantCounts 漂移):${handRolled.join(' | ')}`);
    }
    ok('**#235 源码守卫**:perUser 计数收口在 priorGrantCounts,无第二份实现');

    // ── 三旋钮必须共用**同一个底数** ──────────────────────────────────────────
    // ⚠️ **这一条 2026-09-08(战役 T12)换了不变量,不是换了写法。**
    // 它原来钉的是「每个 `vipXpDelta` 调用都要传第四个参数(分组键)」——那在
    // 五层继承的年代是对的(2026-07-25 查出返水与打码都解析了分组、**只有经验没传**,
    // 于是后台给「老虎机」配的经验恒不生效,是「一个机制接线接了三分之二」的标本)。
    //
    // 今天那个不变量**已经不成立**:PRD D-3 取消了经验比例这个旋钮,`xpForBet` 只看
    // 有效投注系数,第四个参数一个字都不读。**继续钉它就是钉一句已经没有后果的话** ——
    // 拆掉它不会有任何事发生,而守卫照样绿(纪律:守卫钉的是事实,不是名字;
    // 一条不再有后果的断言比没有断言更糟,它会让人以为这一维有人看着)。
    //
    // 换成今天真正承重的那一条:**每一个下注/冲正入口算经验都只经 `vipXpDelta` 这一个门**。
    // 只要都经它,入账与冲正就不可能算出两个数(退多退少都是资损);哪天有人在某个入口
    // 自己乘一遍比例,这里会红。逐位的行为验证在 `test/vipXpCoef.test.ts` ①②③。
    //
    // 守卫是源码级的:行为级要造出"分组配了、游戏没配"的租户 + 真实下注,成本远高于
    // 收益;而这里的失效形态是"参数没传",源码正则足以钉住,且拆掉必红(已证伪)。
    // **调用点自动发现**(2026-07-29 改):原来这里写死扫两个文件 + 断言「调用数恰好 2」——
    // 两个毛病:① cryptogame 钱包一直没被扫到(它也是下注入口,守卫对它零覆盖);
    // ② 固定计数把「新增调用者」当成失败,而退款反转经验是**正当的新调用点**,
    // 于是守卫变成了改数字的例行公事。改成:凡是调 vipXpDelta 的文件全都要过同一条判据。
    // ⚠️ **扫描面不许由被验对象自己产出。** 第一版写的是 `grep -rl "vipXpDelta("` ——
    // 而"某个入口不再经这个门"恰恰会让那个文件**退出扫描集**,于是断言恒真:
    // 证伪时把 `pendingRounds` 的调用换成手写换算,守卫**照样全绿**(当场撞到)。
    // 这就是「守卫与被验对象同源,错误对称抵消」那一条,这次栽在自己身上。
    // 改成**登记表**:哪几个文件必须经这个门是产品事实,写死;少一个就红。
    const XP_ENTRIES = [
      'src/games/engine.ts',                       // 自研引擎下注
      'src/integrations/cryptogame/wallet.ts',     // 三方下注 + 回滚
      'src/integrations/elitehubz/wallet.ts',      // 三方下注 + 退款
      'src/lib/cryptogameRecon.ts',                // 孤儿自愈冲正
      'src/lib/pendingRounds.ts',                  // 挂单收口冲正
    ];
    const seen = new Set(execSync(`grep -rl "vipXpDelta(" src/ --include="*.ts" | grep -v "src/lib/vipXp.ts"`)
      .toString().trim().split('\n').filter(Boolean));
    const missing = XP_ENTRIES.filter((f) => !seen.has(f));
    assert.deepEqual(missing, [],
      `这些入账/冲正入口不再经 vipXpDelta 了:${missing.join(', ')} —— 自己算一份经验,冲正就会退多或退少`);
    const xpFiles = XP_ENTRIES;
    let xpCalls = 0;
    for (const rel of xpFiles) {
      const src = await readFile(new URL(`../${rel}`, import.meta.url), 'utf8');
      const lines = src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'));
      const calls = lines.join('\n').match(/vipXpDelta\([^)]*\)/g) ?? [];
      assert.ok(calls.length > 0, `${rel} 应当调用 vipXpDelta —— 扫不到目标说明守卫在空转`);
      // 这个文件里**不许有第二份经验换算**:自己乘一遍比例/系数,就是入账与冲正各算各的。
      const body = lines.join('\n');
      void body;
      assert.ok(!/xpBps/.test(body),
        `${rel} 自己解析了 xpBps —— 那个旋钮已被 PRD D-3 取消,再读它就是两套口径在打架`);
      // 手写换算的形态是「vipXp 那一格里出现乘除法」。判据取**那一格本身**(从 `vipXp:` 起到这一格结束),
      // 不用跨行正则 —— 跨行会把相邻无关代码卷进来,而漏判是静默的。
      //
      // 窗口原来是「从这一行起固定 3 行」。2026-10-11 elitehubz 退款那一格加了 `pushVoid ?` 一层,
      // 两层三元折成 5 行、`vipXpDelta(` 在第 4 行,3 行窗口看不到,于是红在一段正确的代码上
      //(X5 分诊 `docs/campaigns/2026-12-19-new-ui-v2/verify/X5/triage.md` §1)。
      // 不改成「固定 4 行」:那只是把同一个坑挪远一行,下一次多折一层照样红;而且固定窗口对**一行写完**的格
      // 反而太宽 —— 会把下一格(返佣 / 返水)卷进来。所以按括号深度取到这一格结束为止(深度回到 0 的那个逗号,
      // 或闭合外层对象的那个括号),一行写完的格就只看那一行,折成几行的就看到它最后一行。
      // 判据也随之收紧到**每个分支**:三元里每一个对象字面量要么自己是 `{ skip: … }`,要么经这个门 ——
      // 原来整窗里「有一处 vipXpDelta」就放行,一个分支经门、另一个分支手写的形态是看不出来的。
      for (const [li, l0] of lines.entries()) {
        if (!/vipXp\s*:/.test(l0)) continue;
        const cellAt = vipXpCellAt(lines, li);
        assert.ok(cellAt, `${rel} 第 ${li + 1} 行(去注释后)起的 vipXp 那一格扫不出结尾 —— 守卫读不懂这段写法,别让它静默放行`);
        const { cell, branches } = cellAt;
        // 存进变量再用也正当(自研引擎就是 `const xpDelta = vipXpDelta(…)`),
        // 但那个变量**必须真的是这个门算出来的** —— 只放行「叫得出名字」的话,
        // 把它换成任意表达式照样绿,而那正是要抓的形态。
        const viaGate = (t: string) => {
          if (/vipXpDelta\(|xpForBet\(/.test(t)) return true;      // 就地调,最常见
          const m = t.match(/(?:increment|deltaCents)\s*:\s*([A-Za-z_$][\w$]*)\s*[,}]/);
          return m ? new RegExp(`\\b${m[1]}\\s*=\\s*(await\\s+)?(vipXpDelta|xpForBet)\\(`).test(body) : false;
        };
        // ⚠️ 放行「显式跳过」时,判据必须钉**这个分支自己**是 skip,不能在整个窗口里
        // 找 `skip:` —— 相邻那几格(返佣/返水)常常正好是 skip,那会把本格一起放行:
        // 证伪时把 `pendingRounds` 的经验换成手写公式,守卫**照样全绿**(当场撞到)。
        for (const part of branches.length > 0 ? branches : [cell]) {
          if (/^\{\s*skip\s*:/.test(part)) continue;
          assert.ok(viaGate(part),
            `${rel} 的 vipXp 那一格没经 vipXpDelta:${cell.slice(0, 160)} —— 分支 ${part.slice(0, 80)} 手写一份换算,冲正就会退多或退少`);
        }
      }
      xpCalls += calls.length;
    }
    ok(`经验单一入口:${xpFiles.length} 个文件共 ${xpCalls} 处 vipXpDelta,没有第二份换算(下注与冲正同一把尺子)`);

    console.log(`\n✅ 兄弟路径一致性 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
