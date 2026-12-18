// L3 发放执行器 E2E(2c C5)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-executor.ts
//
// 这是整条链上第一个真的会动钱的 L3 组件。它的失效方式全是资损:
//   · 没翻开关也发           → 与旧路径同时发 = 双发
//   · 幂等键含 version       → 规则改版后重投同一事件 = 二次发钱(plan 的字面表述是错的)
//   · campaignId 写 null     → `BonusGrant @@unique(campaignId, sourceRef)` 因 NULL 失效 = 双发
//   · 第一条发不出就整组停   → 预算耗尽的高优先级规则吞掉低优先级(与旧路径不等价)
//   · CANARY 可达但无执行体  → "看起来在灰度、实际一分钱不发"

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { _clearPromoRuleCacheForTest } from '../src/lib/promoRuleCache';
import { keys } from '../src/lib/rewards';
import { transitionPromoRule } from '../src/lib/promoRuleAdmin';
import type { DispatchEvent } from '../src/lib/promoDispatch';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

const SPEC = (percent: number) => ({
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent, capCents: '100000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
});

async function mkRule(tenantId: string, campaignId: string, percent: number, priority: number, status: 'ACTIVE' | 'DRAFT' = 'ACTIVE') {
  const spec = SPEC(percent);
  const hash = contentHashOf(spec);
  return prisma.promoRule.create({
    data: {
      tenantId, spec, triggerKind: 'EVENT', version: 1, contentHash: hash,
      source: 'MIGRATION', status, priority, minEventVersion: 2,
      sourceCampaignId: campaignId, displayName: `规则${percent}%`, visible: false,
     
    },
  });
}

async function setBudget(tenantId: string, ruleId: string, budgetCents: bigint | null) {
  await prisma.rewardBudget.upsert({
    where: { tenantId_scopeKey_currency: { tenantId, scopeKey: `promo:${ruleId}`, currency: 'USD' } },
    create: { tenantId, scopeKey: `promo:${ruleId}`, currency: 'USD', budgetCents, grantedCents: 0n },
    update: { budgetCents },
  });
}

const evOf = (tenantId: string, userId: string, orderId: string, cents = 20_000): DispatchEvent => ({
  id: `ev-${orderId}`, tenantId, userId, type: 'deposit.credited', version: 2,
  payload: { orderId, usdCents: String(cents), depositIndex: 1, method: 'fiat' },
  occurredAt: new Date(),
});

async function cleanup(tenantId: string) {
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.campaign.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function mkTenant(tag: string, live: boolean) {
  const t = await prisma.tenant.create({
    data: {
      slug: `ex-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'Executor',
      config: {},
    },
  });
  created.push(t.id);
  const u = await prisma.user.create({ data: { tenantId: t.id, username: `ex-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
  const c = await prisma.campaign.create({
    data: {
      tenantId: t.id, createdBy: 'e2e', name: '来源活动', trigger: 'DEPOSIT', status: 'ACTIVE',
      bonusAmountCents: 0n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS',
      matchPercent: 50, maxBonusCents: 100_000n, payoutMode: 'BONUS',
    },
  });
  return { t, u, c };
}

async function main() {
  try {
    // ── ①(退役批次2)租户开关已删除:no-op 判据 = 没有 ACTIVE 规则 ──────────────
    const off = await mkTenant('off', false);
    _clearPromoRuleCacheForTest();
    const sOff = emptyExecSummary();
    await runExecutorForEvent(evOf(off.t.id, off.u.id, 'o-off'), sOff);
    assert.equal(sOff.granted, 0, '无规则租户零发放');
    assert.equal(await prisma.posting.count({ where: { journalEntry: { tenantId: off.t.id } } }), 0, '零账本');
    ok('无规则租户 no-op:退役后发放判据 = 是否有 ACTIVE 规则(开关已删)');

    // ── ② 切换后真发:金额、锚、账本、版本留痕 ─────────────────────────────
    const on = await mkTenant('on', true);
    const rOn = await mkRule(on.t.id, on.c.id, 50, 100);
    await setBudget(on.t.id, rOn.id, null);
    _clearPromoRuleCacheForTest();
    const s2 = emptyExecSummary();
    await runExecutorForEvent(evOf(on.t.id, on.u.id, 'o-1'), s2);
    assert.equal(s2.granted, 1);

    const bg = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: on.t.id } });
    assert.equal(bg.amountCents, 10_000n, '20000 × 50% = 10000');
    assert.equal(bg.wageringRequiredCents, 30_000n, '打码 = 奖金 × 3');
    // **锚**(评审 P0-2):campaignId 必须取 sourceCampaignId,否则 NULL 让唯一约束整个失效
    assert.equal(bg.campaignId, on.c.id, '**campaignId 取 sourceCampaignId** —— 写 null 会让跨路径幂等锚失效');
    assert.equal(bg.sourceRef, 'o-1', 'sourceRef = orderId,与旧路径同构造');
    const rg = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: on.t.id } });
    assert.equal(rg.ruleId, rOn.id);
    assert.equal(rg.ruleVersion, 1, '**版本落数据**(不是落幂等键)—— 对账要能回答"这笔是哪版算的"');
    // **快照即判据**(§4 2c / C7):审计行必须能还原"当时按什么输入算的",
    // 否则事后对账的唯一手段就是拿现在的数据重新求值 —— 正是该条目禁止的事。
    const meta = rg.sourceMeta as Record<string, unknown>;
    const evInput = meta.eventInput as Record<string, unknown>;
    assert.equal(evInput.usdCents, '20000', 'sourceMeta 存求值时的事件金额');
    assert.equal(evInput.depositIndex, 1, 'sourceMeta 存求值时的充值名次');
    assert.equal(meta.ruleContentHash, contentHashOf(SPEC(50)), 'sourceMeta 存内容指纹 —— version 说"第几版",hash 说"具体哪份"');
    const postings = await prisma.posting.findMany({ where: { journalEntry: { tenantId: on.t.id } } });
    assert.equal(postings.length, 2, '双分录');
    assert.equal(postings.reduce((a, p) => a + p.amount, 0n), 0n, '**postings 和为 0**(账本铁律)');
    ok('切换后真发:金额/打码正确 · 锚取 sourceCampaignId · 版本落数据 · 账本借贷相抵');

    // ── ③ **幂等:重投同一事件不二次发钱** ────────────────────────────────
    const s3 = emptyExecSummary();
    await runExecutorForEvent(evOf(on.t.id, on.u.id, 'o-1'), s3);
    assert.equal(s3.granted, 0);
    assert.equal(s3.deduped, 1, '幂等短路要计数(它 >0 说明防线在工作)');
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: on.t.id } }), 1, '重投不得多发');
    ok('幂等:至少一次投递下重投同一事件零新增');

    // ── ④ **改版后重投仍然不发** —— 幂等键不含 version 的全部理由 ────────────
    // plan 的施工顺序写「幂等键含 version」。若照做:规则从 v1 改到 v2 后,
    // 同一事件的键变了 → 查不到旧行 → **二次发钱**。这一组就是那条勘误的证据。
    await prisma.promoRule.update({
      where: { id: rOn.id },
      data: { version: 2, spec: SPEC(80), contentHash: contentHashOf(SPEC(80)) },
    });
    _clearPromoRuleCacheForTest();
    const s4 = emptyExecSummary();
    await runExecutorForEvent(evOf(on.t.id, on.u.id, 'o-1'), s4);
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: on.t.id } }), 1,
      '**规则改版后重投同一事件不得再发** —— 幂等键含 version 就会在这里二次发钱(PRD 勘误 D.15)');
    assert.equal(keys.promo(rOn.id, 'o-1'), `promo:${rOn.id}:o-1`, '键的形状里没有版本位');
    ok('**改版后重投零新增**:幂等键不含 ruleVersion(plan 字面表述已勘误)');

    // ── ④b 同一条,但**把 BonusGrant 唯一约束这层兜底摘掉** ──────────────────
    // ④ 第一次写完做证伪时**没红**:把 version 塞进幂等键后,拦住二次发钱的其实是
    // `BonusGrant @@unique(campaignId, sourceRef)`,不是幂等键。也就是说 ④ 并没有
    // 真的钉住幂等键的语义。
    // 而那条约束在**两种真实情形下失效**:
    //   · 纯新建规则(无 sourceCampaignId)→ campaignId=null,Postgres 视 NULL 互不相同;
    //   · creditCash 动作 → 压根不写 BonusGrant。
    // 所以这一组用「无 sourceCampaignId 的规则」把兜底撤掉,让**只剩幂等键**在守。
    const nc = await mkTenant('nocamp', true);
    const specNc = SPEC(50);
    const rNc = await prisma.promoRule.create({
      data: {
        tenantId: nc.t.id, spec: specNc, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(specNc),
        source: 'OPERATOR', status: 'ACTIVE', priority: 100, minEventVersion: 2,
        sourceCampaignId: null, displayName: '纯新建规则', visible: false,
      },
    });
    await setBudget(nc.t.id, rNc.id, null);
    _clearPromoRuleCacheForTest();
    const n1 = emptyExecSummary();
    await runExecutorForEvent(evOf(nc.t.id, nc.u.id, 'o-nc'), n1);
    assert.equal(n1.granted, 1, '前提:先正常发一笔');
    const grantedRow = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: nc.t.id } });
    assert.equal(grantedRow.campaignId, null, '**前提:campaignId 为 null,唯一约束这层兜底确实不在**');

    await prisma.promoRule.update({
      where: { id: rNc.id },
      data: { version: 2, spec: SPEC(80), contentHash: contentHashOf(SPEC(80)) },
    });
    _clearPromoRuleCacheForTest();
    const n2 = emptyExecSummary();
    await runExecutorForEvent(evOf(nc.t.id, nc.u.id, 'o-nc'), n2);
    assert.equal(n2.deduped, 1, '必须是**幂等键**短路的(不是被约束拒的)');
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: nc.t.id } }), 1,
      '**只剩幂等键把守时,改版后重投仍不得二次发钱** —— 键里含 version 就会在这里发第二笔');
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: nc.t.id } }), 1, 'RewardGrant 也只有一行');
    ok('**幂等键单独就够**:撤掉唯一约束兜底后,改版重投仍零新增(D.15 的真正证据)');

    // ── ⑤ exclusive 的真实语义:第一条**发得出来的**,不是第一条匹配的 ────────
    // 高优先级规则预算置 0 → 必须落到低优先级那条,而不是整组不发。
    const ex = await mkTenant('excl', true);
    const c2 = await prisma.campaign.create({
      data: {
        tenantId: ex.t.id, createdBy: 'e2e', name: '次优活动', trigger: 'DEPOSIT', status: 'ACTIVE',
        bonusAmountCents: 0n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS',
        matchPercent: 20, maxBonusCents: 100_000n, payoutMode: 'BONUS',
      },
    });
    const hi = await mkRule(ex.t.id, ex.c.id, 50, 200); // 高优先级、预算 0
    const lo = await mkRule(ex.t.id, c2.id, 20, 100);   // 低优先级、无限额
    await setBudget(ex.t.id, hi.id, 0n);
    await setBudget(ex.t.id, lo.id, null);
    _clearPromoRuleCacheForTest();
    const s5 = emptyExecSummary();
    await runExecutorForEvent(evOf(ex.t.id, ex.u.id, 'o-ex'), s5);
    const exGrant = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: ex.t.id } });
    assert.equal(exGrant.campaignId, c2.id,
      '**预算耗尽的高优先级规则不得吞掉低优先级** —— 否则预算边界日玩家什么都拿不到(plan §10 P0-1)');
    assert.equal(exGrant.amountCents, 4_000n, '20000 × 20% = 4000(落到次优规则)');
    assert.equal(s5.granted, 1, '恰好发一笔(exclusive)');
    ok('**exclusive = 第一条发得出来的**:高优先级预算耗尽时落到次优,而非整组停发');
    // ⚠️ 这一组守住的是**结果**,而守住它的是纯选择器(`selectPromoRules` 在 viable 阶段
    // 就把预算耗尽的规则 skip 掉了),**不是**执行器 catch 里的 fall-through。
    // 那段 fall-through 只在**并发竞态**下可达:快照读到还有额度,而事务内复检时
    // 已被另一笔吃掉(promoRuleEval 返回列表而非单个 winner 就是为它准备的)。
    // 该竞态在本脚本里无法确定性构造(需要在快照与提交之间插入并发写),
    // **故此路径未被测试覆盖** —— 计入 change-discipline 的"接受风险"一栏,
    // 不让这一屏的绿色暗示它已经验过。

    // ── ⑥ 风控硬闸 + 预算未配置(C1 的 fail-closed 在真发路径同样生效)────────
    const rk = await mkTenant('risk', true);
    const rRk = await mkRule(rk.t.id, rk.c.id, 50, 100);
    // 刻意不配预算 → rule 档 fail-closed
    _clearPromoRuleCacheForTest();
    const s6 = emptyExecSummary();
    await runExecutorForEvent(evOf(rk.t.id, rk.u.id, 'o-rk'), s6);
    assert.equal(s6.budgetUnconfigured, 1, '声明自有预算却没配 → fail-closed 且计数');
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: rk.t.id } }), 0, '**未配预算不发钱**');

    await setBudget(rk.t.id, rRk.id, null);
    await prisma.user.update({ where: { id: rk.u.id }, data: { riskBand: 'high', riskBandAt: new Date() } });
    _clearPromoRuleCacheForTest();
    const s6b = emptyExecSummary();
    await runExecutorForEvent(evOf(rk.t.id, rk.u.id, 'o-rk2'), s6b);
    assert.equal(s6b.riskBlocked, 1);
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: rk.t.id } }), 0,
      'riskBand=high 在真发路径同样一律不发(引擎级硬闸,不可由规则覆盖)');
    void rRk;
    ok('真发路径的两道硬闸:预算 fail-closed(C1)+ 风控硬闸(§3.4d⑥)');

    // ── ⑦ 只认 ACTIVE:SHADOW 规则在切换后的租户里也不发 ────────────────────
    const sh = await mkTenant('shadow', true);
    const rSh = await mkRule(sh.t.id, sh.c.id, 50, 100, 'DRAFT');
    await setBudget(sh.t.id, rSh.id, null);
    _clearPromoRuleCacheForTest();
    const s7 = emptyExecSummary();
    await runExecutorForEvent(evOf(sh.t.id, sh.u.id, 'o-sh'), s7);
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: sh.t.id } }), 0,
      '影子规则不发钱 —— 即便租户已切换');
    // 而经服务层转 ACTIVE(过四眼闸)之后就该发
    await transitionPromoRule(sh.t.id, rSh.id, 'ACTIVE');
    _clearPromoRuleCacheForTest();
    const s7b = emptyExecSummary();
    await runExecutorForEvent(evOf(sh.t.id, sh.u.id, 'o-sh2'), s7b);
    assert.equal(s7b.granted, 1, '**转 ACTIVE 后才发**');
    ok('状态面:只认 ACTIVE;草稿→生效经服务层转移后立即发钱(缓存 bump 已生效)');

    // ── ⑧ 非法转移被拦(状态机是唯一闸;四眼审批已于 2026-07-24 删除)────────────
    const na = await mkTenant('badtrans', true);
    const spec = SPEC(50);
    const rNa = await prisma.promoRule.create({
      data: {
        tenantId: na.t.id, spec, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(spec),
        source: 'MIGRATION', status: 'ENDED', priority: 100, minEventVersion: 2,
        sourceCampaignId: na.c.id, displayName: '已结束的规则', visible: false,
      },
    });
    // ENDED 是终态:复活它等于让已发 grant 的归属重新变动 —— 状态机必须拦住。
    await assert.rejects(() => transitionPromoRule(na.t.id, rNa.id, 'ACTIVE'), /非法状态转移/,
      '**已结束的规则不得复活** —— 已发 grant 靠 ruleId 回溯规则名,归属必须稳定');
    assert.equal((await prisma.promoRule.findUniqueOrThrow({ where: { id: rNa.id } })).status, 'ENDED', '被拒的转移零副作用');
    ok('状态机是唯一闸:非法转移被拦且零副作用(ENDED 终态不可复活)');

    // ── ⑩ **ENDED 不可物理删除:从"结构性满足"升级为守卫**(plan P2-8 / C7)────
    // 今天生产代码 grep 不到 promoRule.delete —— 安全,但只是"没人写过"。
    // 运营操作面一旦加个"删除"按钮就破了:已发 grant 经 ruleId 回溯规则名的链路会断。
    // 断言限生产代码(src/);测试与清理脚本(scripts/)按租户清夹具是合法的。
    const { readdir: rd, readFile: rf } = await import('node:fs/promises');
    const walk = async (dir: URL): Promise<string[]> => {
      const out: string[] = [];
      for (const e of await rd(dir, { withFileTypes: true })) {
        const child = new URL(`${e.name}${e.isDirectory() ? '/' : ''}`, dir);
        if (e.isDirectory()) out.push(...await walk(child));
        else if (e.name.endsWith('.ts') || e.name.endsWith('.tsx')) out.push(child.pathname);
      }
      return out;
    };
    const delFiles = await walk(new URL('../src/', import.meta.url));
    // **先断言扫到目标**(审查 P1-17):负向守卫最阴的失效是"目标没了 → 空洞通过"。
    // src/ 路径写错、walk 逻辑挂掉都会让 delFiles 为空,这条断言把它变成红而不是绿。
    assert.ok(delFiles.length > 100, `只扫到 ${delFiles.length} 个源文件 —— walk 目标丢了,不是通过`);
    for (const f of delFiles) {
      const content = await rf(f, 'utf8');
      // 补 raw SQL 形态:Prisma 的 promoRule.delete 之外,裸 SQL `DELETE FROM "PromoRule"` 同样断链。
      assert.ok(!/promoRule\.delete|DELETE\s+FROM\s+"?PromoRule/i.test(content),
        `${f} 出现 PromoRule 物理删除 —— 规则只能置 ENDED,删除会断掉已发 grant 的回溯链路`);
    }
    ok('**源码级守卫**:生产代码不得物理删除 PromoRule(只能 ENDED)');

    // ── ⑪ **组级幂等:一笔充值只出一份充值奖金**(审查 P0-1)────────────────────
    // 这一组钉住的是重构里最贵的一个缺陷:`BonusGrant @@unique(campaignId, sourceRef)`
    // 只钉住"同一活动",**换一条规则就换了锚**。于是任何让第一条规则失败的原因
    // (锚冲突、预算不足、DB 抖动)都会被 fall-through 翻译成"换一条再发一次" ——
    // 实测同一笔 20000 充值发出 14000,而账本恒等式、预算计数、幂等表全部自洽,零信号。
    const grp = await mkTenant('grp', true);
    const grpC2 = await prisma.campaign.create({
      data: {
        tenantId: grp.t.id, createdBy: 'e2e', name: '次优活动', trigger: 'DEPOSIT', status: 'ACTIVE',
        bonusAmountCents: 0n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS',
        matchPercent: 20, maxBonusCents: 100_000n, payoutMode: 'BONUS',
      },
    });
    const rG1 = await mkRule(grp.t.id, grp.c.id, 50, 200);
    const rG2 = await mkRule(grp.t.id, grpC2.id, 20, 100);
    await setBudget(grp.t.id, rG1.id, null);
    await setBudget(grp.t.id, rG2.id, null);
    _clearPromoRuleCacheForTest();
    // 模拟切换窗口里**旧路径已经为这一单发过**(锚在 C1 上):这是确定性形态,不需要并发。
    await prisma.bonusGrant.create({
      data: {
        tenantId: grp.t.id, userId: grp.u.id, campaignId: grp.c.id, currency: 'USD',
        amountCents: 10_000n, wageringRequiredCents: 30_000n, status: 'ACTIVE',
        sourceType: 'deposit', sourceRef: 'o-grp', expiresAt: new Date(Date.now() + 864e5),
      },
    });
    const sGrp = emptyExecSummary();
    await runExecutorForEvent(evOf(grp.t.id, grp.u.id, 'o-grp'), sGrp);
    assert.equal(sGrp.granted, 0, '本单已有奖金 → L3 一分不发');
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: grp.t.id } }), 1,
      '**一笔充值只出一份充值奖金** —— 旧路径已付的单,执行器不得因为"换了条规则"再发一笔');
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: grp.t.id, campaignId: grpC2.id } }), 0,
      'fall-through 不得落到次优规则(那正是双发的形态)');
    ok('**组级幂等**:跨路径「一笔充值一份奖金」,锚冲突不再被翻译成"换一条再发"');

    // ── ⑫ **非预算异常必须抛出**,不得静默 fall-through ────────────────────────
    // 裸 catch 把 DB 抖动与"预算不足"同等对待:前者应该抛给 dispatch 重试(5 次后 failed 可见),
    // 后者才该试下一条。此前两者都被吞掉 → 投递行被标 done → 该发不发且零重试零信号。
    const errSrc = await rf(new URL('../src/lib/promoExecutor.ts', import.meta.url).pathname, 'utf8');
    assert.ok(/if \(!\(e instanceof RewardBudgetError\)\) throw e;/.test(errSrc),
      'promoExecutor 的 catch 必须只对 RewardBudgetError 放行 fall-through,其余一律抛');
    assert.ok(!/\}\s*catch\s*\{/.test(errSrc),
      'promoExecutor 不得存在裸 catch —— 它会把"锚生效"翻译成"换一条规则再发一次"');
    ok('**源码级守卫**:fall-through 只对预算拒绝生效,裸 catch 不得复活');

    // ── ⑬ **triggerKind 列与 spec 漂移** → 不装载、不发钱(审查 P0-2)───────────
    // 第一道闸是 savePromoRuleSpec 派生回写列;这一组钉的是**绕过服务层**的路径
    // (直改库/迁移重跑/将来新增写入点)。
    // ⚠️ **这道闸要留,但它的理由 2026-09-19 换了**(与 promoRuleAdmin.ts 同一处勘误):
    // 原写「漂移的后果是 sweep+creditCash 的规则挂到充值事件上 → 每笔充值直发无打码现金」,
    // 而那件事现在是**合法配置**(红线①′ 撤销)。闸仍然承重,因为漂移的真正后果与发什么无关:
    // **规则会在一个运营没有选择过的触发上执行** —— 他配的是周期结算,实际按每笔充值发,
    // 频次、预算消耗、限领口径全部对不上,而两处代码单看都对。
    const drift = await mkTenant('drift', true);
    const rDrift = await mkRule(drift.t.id, drift.c.id, 50, 100);
    await setBudget(drift.t.id, rDrift.id, null);
    // 直改库:spec 换成 sweep(zod 视角完全合法),但列仍留 EVENT —— 正是漂移的形态。
    const sweepSpec = { ...SPEC(50), trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' } };
    await prisma.promoRule.update({
      where: { id: rDrift.id },
      data: { spec: sweepSpec, contentHash: contentHashOf(sweepSpec), triggerKind: 'EVENT' },
    });
    _clearPromoRuleCacheForTest();
    const sDrift = emptyExecSummary();
    await runExecutorForEvent(evOf(drift.t.id, drift.u.id, 'o-drift'), sDrift);
    assert.equal(sDrift.granted, 0, 'spec 与列漂移的规则不得发钱');
    assert.equal(sDrift.triggerMismatch, 1, '**漂移要被计数**,不能当噪声吞掉 —— 它是配置面被绕过的信号');
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: drift.t.id } }), 0, '零发放');
    ok('**spec/列自洽闸**:绕过服务层写 spec 也发不出钱(挡的是「在没选过的触发上执行」)');

    // ── ⑭ **原生规则(无 sourceCampaignId)的 perUser 限领生效**(审查 P1-5)────────
    // 此前 priorGrantCount 只从 BonusGrant(campaignId) 数,原生规则被硬编码成 0 →
    // 声明「每人终身 1 次」的规则,玩家充几次发几次。改数 RewardGrant(ruleId) 后应只发一次。
    const nat = await mkTenant('native', true);
    const natSpec = { ...SPEC(50), limits: { perUser: { max: 1 } } };
    const natHash = contentHashOf(natSpec);
    const rNat = await prisma.promoRule.create({
      data: {
        tenantId: nat.t.id, spec: natSpec, triggerKind: 'EVENT', version: 1, contentHash: natHash,
        source: 'OPERATOR', status: 'ACTIVE', priority: 100, minEventVersion: 2,
        sourceCampaignId: null, displayName: '原生每人一次', visible: false,
      },
    });
    await setBudget(nat.t.id, rNat.id, null);
    _clearPromoRuleCacheForTest();
    for (const oid of ['n-1', 'n-2', 'n-3']) { // 三笔**不同** orderId → 组级幂等挡不住,只能靠 perUser
      const s = emptyExecSummary();
      await runExecutorForEvent(evOf(nat.t.id, nat.u.id, oid), s);
    }
    const natGrants = await prisma.rewardGrant.count({ where: { tenantId: nat.t.id, ruleId: rNat.id, userId: nat.u.id } });
    assert.equal(natGrants, 1, '**原生规则 perUser=1:三笔不同充值只发一次** —— priorGrantCount 改数 RewardGrant(ruleId) 后生效');
    ok('原生规则 perUser 限领生效(不再因无 campaign 锚而硬编码成 0)');

    // ── ⑮ **限领周期:按周重置(2026-07-28)**──────────────────────────────────
    // 「每周限领 1 次」的规则:上周领过的那笔**不该**挡住本周(周计数从 0 起),
    // 但本周内第二笔仍要被拦。**这条同时钉住两处计数**(事务外快照 + 锁内复检):
    // 任一处若退回终身计数,上周那笔就会挡住本周 → 本次 run 发不出来,断言立刻红
    // (证伪:把 promoExecutor 锁内的 createdAt 周期条件删掉,after1 会停在 1)。
    const wk = await mkTenant('weeklimit', true);
    const wkSpec = { ...SPEC(50), limits: { perUser: { max: 1, period: 'week' } } };
    const rWk = await prisma.promoRule.create({
      data: {
        tenantId: wk.t.id, spec: wkSpec, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(wkSpec),
        source: 'OPERATOR', status: 'ACTIVE', priority: 100, minEventVersion: 2,
        sourceCampaignId: null, displayName: '每周限领一次', visible: false,
      },
    });
    await setBudget(wk.t.id, rWk.id, null);
    // 回填一笔「上周」的发放(createdAt = 10 天前 → 必落在上一个 ISO 周之外,不论租户时区)。
    await prisma.rewardGrant.create({
      data: {
        tenantId: wk.t.id, userId: wk.u.id, ruleId: rWk.id,
        idempotencyKey: `backfill:${rWk.id}:lastweek`, primitive: 'grantLockedBonus',
        amountCents: 10_000n, sourceType: 'promo', createdAt: new Date(Date.now() - 10 * 86_400_000),
      },
    });
    _clearPromoRuleCacheForTest();
    const wkBefore = await prisma.rewardGrant.count({ where: { tenantId: wk.t.id, ruleId: rWk.id, userId: wk.u.id } });
    assert.equal(wkBefore, 1, '前置:库里有 1 笔上周的发放');
    // 本周第一笔:上周那笔在窗口外 → 周计数 0,应发出(终身 1→2)。
    await runExecutorForEvent(evOf(wk.t.id, wk.u.id, 'wk-1'), emptyExecSummary());
    const wkAfter1 = await prisma.rewardGrant.count({ where: { tenantId: wk.t.id, ruleId: rWk.id, userId: wk.u.id } });
    assert.equal(wkAfter1, 2, '**按周限领:上周领过不挡本周** —— 周计数从 0 起,本周发出一笔(终身 1→2)');
    // 本周第二笔(不同 orderId):本周已达上限 → 锁内按本周期计数拦下,终身仍是 2。
    await runExecutorForEvent(evOf(wk.t.id, wk.u.id, 'wk-2'), emptyExecSummary());
    const wkAfter2 = await prisma.rewardGrant.count({ where: { tenantId: wk.t.id, ruleId: rWk.id, userId: wk.u.id } });
    assert.equal(wkAfter2, 2, '**按周限领:本周第二笔被拦** —— 锁内按本周期计数 >= max,不再发');
    ok('限领周期按周重置:上周不挡本周 + 本周内只发一次(两处计数同口径,#219 时钟维度)');

    // ── **退役批次2 源码守卫:promo-executor 必须无条件订阅** ─────────────────────
    // 旧路径删除后它是充值奖励的唯一执行体。谁往 handler 里加回 `gated(` 租户开关,
    // 按租户配置 gate 的话,漏配的租户就是「每笔充值零奖金且零信号」(#222 的陷阱永久化)。
    // 判据:promoSubscribers.ts 里 promo-executor 的注册块内不得出现 gated( 调用(代码行)。
    const { readFile: rfSub } = await import('node:fs/promises');
    const subSrc = await rfSub(new URL('../src/lib/promoSubscribers.ts', import.meta.url), 'utf8');
    const execAt = subSrc.indexOf("name: 'promo-executor'");
    assert.ok(execAt >= 0, 'promo-executor 订阅者必须存在(扫不到目标不是通过)');
    const execBlock = subSrc.slice(execAt, subSrc.indexOf('registerSubscriber', execAt + 1) === -1 ? undefined : subSrc.indexOf('registerSubscriber', execAt + 1));
    const execCode = execBlock.split('\n').filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*'); }).join('\n');
    assert.ok(!/gated\(/.test(execCode), 'promo-executor 不得被租户开关 gate —— 它是充值奖励唯一路径,漏配即静默零发放');
    ok('**无条件订阅守卫**:promo-executor 注册块内无 gated( 调用(唯一路径不许再挂开关)');

    console.log(`\n✅ L3 发放执行器 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
