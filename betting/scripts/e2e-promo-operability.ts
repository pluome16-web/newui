// **切换后的可达性** E2E(#227 / #228 / #229)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-operability.ts
//
// 这三条 P0 是同一类:**能力存在,但运营或玩家点不到 / 看不见**。它们不丢钱,却能
// 把一次正常的止血操作变成不可恢复的事故,而且全程零错误提示。这一类的共同判据是
// 「一条路径能不能走完」,所以本脚本测的都是**完整闭环**,而不是单个函数的返回值:
//   · 新建 → 启用                        (#229:切换后运营还能不能上新活动)
//   · 激活 → 暂停 → 改配置 → 重新激活      (#228:止血之后还有没有活路)
//   · 后台开可见 → 玩家真能看到           (#227:玩家侧到底看不看得见)

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { prisma } from '../src/lib/prisma';
import { ALLOWED } from '../src/lib/promoLifecycle';
import {
  createPromoRule, savePromoRuleSpec, transitionPromoRule, listPromoRules, updateRuleDisplay, PromoRuleAdminError,
} from '../src/lib/promoRuleAdmin';
import { setPromoRuleBudget } from '../src/lib/rewardBudgetAdmin';
import { listPlayerPromotions } from '../src/lib/promoPlayer';
import { createCampaign } from '../src/lib/campaigns';
import { parseRuleSpec, contentHashOf } from '../src/lib/promoRules';
import {
  REPRESENTATIVE_SPECS, betSpec, cashbackSpec, depositLadderSpec, depositPercentSpec,
  depositTieredSpec, manualSpec,
} from './promoFixtures';
import {
  TRIGGER_TYPES, allBlockDefs, availability, compileGraph, decompileSpec,
  emptyGlobals as EMPTY_GLOBALS, emptyGraph as EMPTY_GRAPH, laneMeta, suggestedPriority,
  type RuleGraph,
} from '../src/lib/promoBlocks';

import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

/** 源码里**用户可见的字符串**(字符串字面量 + JSX 文本),已剔除注释。
 *
 *  ⑩/⑩b/⑩c 三道文案守卫共用。抽出来是因为第一版**在自己身上误报**了:原实现只判
 *  "行首是不是 `//` 或 `*`",而 `{/* … *\/}` 这种 JSX 块注释的**续行**两样都不是 ——
 *  于是注释里一句准确的技术说明("L3 引擎")被当成运营文案报了红。
 *  注释豁免必须按块跟踪,不能按行猜。 */
function* copyLiterals(src: string): Generator<{ line: number; lit: string }> {
  let inBlock = false;
  for (const [i, raw] of src.split('\n').entries()) {
    let t = raw;
    if (inBlock) {
      const end = t.indexOf('*/');
      if (end < 0) continue;
      t = t.slice(end + 2);
      inBlock = false;
    }
    for (;;) {
      const s = t.indexOf('/*');
      if (s < 0) break;
      const e = t.indexOf('*/', s + 2);
      if (e < 0) { t = t.slice(0, s); inBlock = true; break; }
      t = t.slice(0, s) + t.slice(e + 2);
    }
    const line = t.trim();
    if (line.startsWith('//')) continue;
    // 只看引号里的串与 JSX 文本 —— 标识符(如 promoShadowHit)不算文案。
    for (const m of line.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`|>([^<>{}]+)</g)) {
      const lit = m[1] ?? m[2] ?? m[3] ?? m[4];
      if (lit) yield { line: i + 1, lit };
    }
  }
}

const EVENT_SPEC = (percent: number) => ({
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

const INVOCATION_SPEC = {
  trigger: { kind: 'invocation' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '5000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
};

async function cleanup(tenantId: string) {
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.campaign.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function mkTenant(tag: string, live = false) {
  const t = await prisma.tenant.create({
    data: { slug: `ops-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'Ops', config: {} },
  });
  created.push(t.id);
  return t;
}

/** 把一条规则推到 ACTIVE。(2026-07-24 起四眼审批已删,草稿可直接启用。) */
async function driveToActive(tenantId: string, ruleId: string) {
  return transitionPromoRule(tenantId, ruleId, 'ACTIVE');
}

async function main() {
  try {
    // ── ① 新建规则:存在、落 DRAFT、EVENT 强制 minEventVersion≥2 ────────────────
    // 此前 `/api/admin/promo-rules` 只有 GET,规则只能由迁移脚本产生 —— 切换后运营
    // 想上新活动无路可走,只能回旧页建一个永久静默的活动。
    const t1 = await mkTenant('create');
    const r1 = await createPromoRule(t1.id, { displayName: '首充 50% 送', spec: EVENT_SPEC(50), budget: { cents: null } });
    assert.equal(r1.status, 'DRAFT', '新规则必须落草稿(不许建出来就直接发钱)');
    assert.equal(r1.source, 'OPERATOR', '人工创建要与迁移产物可区分');
    assert.equal(r1.triggerKind, 'EVENT', 'triggerKind 由 spec 派生');
    assert.equal(r1.minEventVersion, 2, 'EVENT 规则必须 ≥2:v1 事件无 depositIndex,会静默不发');
    assert.equal(r1.visible, false, '默认不对玩家展示(fail-closed)');
    await assert.rejects(() => createPromoRule(t1.id, { displayName: '坏规则', spec: { trigger: { kind: 'nope' } } }), /校验失败/, '非法 spec 必须拒绝');
    ok('新建入口:落草稿 · 派生 triggerKind · EVENT 强制 minEventVersion≥2 · 非法 spec 拒绝');

    // ── ② 暂停后不可编辑,但**有活路**:退回草稿 → 改 → 重新启用 ──────────────
    // 这是 #228 的核心:暂停态若既不能编辑又回不到可编辑态,规则就被锁死在只剩「结束」。
    const t2 = await mkTenant('paused');
    const r2 = await createPromoRule(t2.id, { displayName: '配错了的活动', spec: EVENT_SPEC(200), budget: { cents: null } });
    await driveToActive(t2.id, r2.id);
    await transitionPromoRule(t2.id, r2.id, 'PAUSED'); // 运营按 runbook 止血
    await assert.rejects(
      () => savePromoRuleSpec(t2.id, r2.id, EVENT_SPEC(50), {}),
      /已暂停的规则不可直接编辑/, '暂停态必须拒绝就地编辑(否则会走进死胡同)',
    );
    // 逃生路径必须真的走得通 —— 只断言"拒绝"是不够的,那可能只是把死胡同挪了个位置。
    await transitionPromoRule(t2.id, r2.id, 'DRAFT');
    const saved = await savePromoRuleSpec(t2.id, r2.id, EVENT_SPEC(50), {});
    assert.ok(saved.bumped, '改了金额必须升版本');
    const back = await transitionPromoRule(t2.id, r2.id, 'ACTIVE');
    assert.equal(back.rule.status, 'ACTIVE', '改完必须能回到生效');
    ok('暂停逃生口:暂停拒编辑 → 退回草稿 → 改 → 重新启用(闭环走通)');

    // ── ③ 暂停后未改内容的直接恢复仍然免审批(不制造无谓摩擦)────────────────
    const t3 = await mkTenant('resume');
    const r3 = await createPromoRule(t3.id, { displayName: '正常活动', spec: EVENT_SPEC(30), budget: { cents: null } });
    await driveToActive(t3.id, r3.id);
    await transitionPromoRule(t3.id, r3.id, 'PAUSED');
    const resumed = await transitionPromoRule(t3.id, r3.id, 'ACTIVE');
    assert.equal(resumed.rule.status, 'ACTIVE', '暂停 → 恢复必须一步到位');
    ok('恢复不制造摩擦:暂停的规则可直接恢复生效');

    // ── ④ visible 可写、进 RuleView、玩家侧真能看到 ───────────────────────────
    // 这是 #227:`visible` 后端有列、五个写入点全不写、RuleView 也不含 → 切换后玩家页永空。
    const t4 = await mkTenant('visible', true);
    const u4 = await prisma.user.create({ data: { tenantId: t4.id, username: `u-${t4.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
    const r4 = await createPromoRule(t4.id, { displayName: '首充豪礼', description: '首次充值送 50%', spec: EVENT_SPEC(50), budget: { cents: null } });
    await driveToActive(t4.id, r4.id);
    assert.equal((await listPlayerPromotions(t4.id, u4.id)).length, 0, '未开可见 → 玩家看不到(fail-closed)');
    // 关键:通过**服务层**打开可见,而不是直写 DB —— 直写会让"没有写入路径"这个缺陷继续隐身。
    await transitionPromoRule(t4.id, r4.id, 'PAUSED');
    await transitionPromoRule(t4.id, r4.id, 'DRAFT');
    const vis = await savePromoRuleSpec(t4.id, r4.id, EVENT_SPEC(50), { visible: true });
    assert.equal(vis.rule.visible, true, 'visible 必须出现在 RuleView 上(运营要看得到)');
    assert.equal(vis.bumped, false, '只改可见性不该升版本(它不是发放语义)');
    await transitionPromoRule(t4.id, r4.id, 'ACTIVE');
    const shown = await listPlayerPromotions(t4.id, u4.id);
    assert.equal(shown.length, 1, '开了可见 → 玩家活动页必须真的出现这条活动');
    assert.equal(shown[0].name, '首充豪礼', '展示名要用得上');
    assert.equal(shown[0].description, '首次充值送 50%', '活动说明(玩家卡片文案)要用得上 —— 它同样是后端有字段、前端曾不暴露的一项');
    ok('玩家可见:服务层可写 · 进 RuleView · 不动 contentHash · 玩家侧真能看到');

    // ── ④b **生效中的规则必须能直接改可见性,不必先暂停**(2026-07-25)──────────────
    // 上面 ④ 走的是 DRAFT 路径(暂停 → 退回草稿 → 改 → 启用),那是 spec 编辑的正确流程。
    // 但 `visible` 不是发放语义 —— 把它绑在 spec 编辑闸上会造出一个死结:
    //   建活动 → 启用 → 发现玩家页看不到 → 想打开可见 → 开关是灰的
    //   → 只能暂停(**停发**)→ 退回草稿 → 打开 → 重新启用
    // 而「玩家看不到」零信号:规则在发钱,页面就是空的。
    // **实测生产 7 条规则 visible 全 false、玩家活动页恒空,就是这个死结的结果。**
    const t4b = await mkTenant('display-live', true);
    const u4b = await prisma.user.create({ data: { tenantId: t4b.id, username: `u-${t4b.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
    const r4b = await createPromoRule(t4b.id, { displayName: '上线后才想起要展示', spec: EVENT_SPEC(50), budget: { cents: null } });
    await driveToActive(t4b.id, r4b.id);
    assert.equal((await listPlayerPromotions(t4b.id, u4b.id)).length, 0, '前提:默认不可见');
    // spec 编辑仍必须被拒 —— 放开展示面不等于放开内容(#228 的闸不能被顺手绕过)。
    await assert.rejects(() => savePromoRuleSpec(t4b.id, r4b.id, EVENT_SPEC(80), {}),
      /生效中的规则不可直接编辑/, '放开展示面不得连带放开 spec 编辑');
    const lit = await updateRuleDisplay(t4b.id, r4b.id, { visible: true });
    assert.equal(lit.visible, true, '生效中的规则必须能直接打开玩家可见');
    assert.equal(lit.status, 'ACTIVE', '改展示面不得顺带改状态 —— 打开可见不该让活动停发');
    assert.equal(lit.version, r4b.version, '改展示面不得 bump 版本(它不是发放语义,不进 contentHash)');
    assert.equal((await listPlayerPromotions(t4b.id, u4b.id)).length, 1, '打开后玩家页立刻看得到');
    // 优先级同理:上一轮把它加进抽屉时也绑在 spec 闸上,ACTIVE 规则改不了。
    assert.equal((await updateRuleDisplay(t4b.id, r4b.id, { priority: 555 })).priority, 555, '生效中也必须能调优先级');
    // 已结束是终态:它只用于回溯历史 grant 的归属,不该再改展示。
    await transitionPromoRule(t4b.id, r4b.id, 'ENDED');
    await assert.rejects(() => updateRuleDisplay(t4b.id, r4b.id, { visible: false }), /已结束/, '已结束的规则不可再改');
    ok('**展示面脱离 spec 编辑闸**:生效中可改可见性/优先级(不停发、不 bump 版本),spec 仍受闸,ENDED 终态');

    // ── ⑤ INVOCATION 即使 visible=true 也不进玩家列表 ─────────────────────────
    // 否则玩家会看到一张带「去充值」CTA、却永远命中不了的卡片(手动发放只能由运营触发)。
    const t5 = await mkTenant('invisible-invocation', true);
    const u5 = await prisma.user.create({ data: { tenantId: t5.id, username: `u-${t5.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
    const r5 = await createPromoRule(t5.id, { displayName: '手动礼金', spec: INVOCATION_SPEC, visible: true, budget: { cents: null } });
    assert.equal(r5.triggerKind, 'INVOCATION', '前提:这是一条手动发放规则');
    await driveToActive(t5.id, r5.id);
    assert.equal(await prisma.promoRule.count({ where: { tenantId: t5.id, visible: true } }), 1, '前提:它确实被标成了可见');
    assert.equal((await listPlayerPromotions(t5.id, u5.id)).length, 0, 'INVOCATION 不得进玩家活动页(玩家没有参与动作)');
    ok('手动发放规则不漏到玩家页(即使被误标为可见)');

    // ── ⑥(退役批次2)新建活动**对任何租户**都被拒 —— 建出来的活动没有任何执行体,
    //    是"后台显示进行中、永远不发一分钱"的静默陷阱。新活动唯一入口 = 营销规则页。
    const t6 = await mkTenant('legacy-create', true);
    await assert.rejects(
      () => createCampaign({ tenantId: t6.id, createdBy: 'e2e', name: '不该建出来的活动', trigger: 'DEPOSIT' }),
      /已退役/, '营销活动体系退役后不得再建活动(任何租户)',
    );
    assert.equal(await prisma.campaign.count({ where: { tenantId: t6.id } }), 0, '零残留');
    ok('活动体系退役:新建一律被拒(新活动唯一入口 = 营销规则页)');

    // ── ⑦ 负向源码守卫:后台动作表必须覆盖状态机放行的每一档 ────────────────────
    // 这条断言原本只活在 `e2e-admin-promo-rules.ts` 里,而那个脚本要手工另起 :3001 实例、
    // **不在 test:rewards 聚合器里** —— 也就是说它只在"有人记得跑"的那天才会红(审查 #226)。
    // 纯文件比对不需要 HTTP,所以搬进这个进聚合器的脚本,让它每次回归都真的跑。
    const ui = await readFile(new URL('../src/app/admin/promo-rules/PromoRulesClient.tsx', import.meta.url), 'utf8');
    const block = ui.match(/const ACTIONS[^=]*=\s*\{([\s\S]*?)\n\};/);
    assert.ok(block, '守卫落点存在:PromoRulesClient 里必须有 ACTIONS 表');
    const uiPairs = new Set<string>();
    for (const m of block![1].matchAll(/(\w+):\s*\[([^\]]*)\]/g)) {
      for (const t of m[2].matchAll(/to:\s*'(\w+)'/g)) uiPairs.add(`${m[1]}->${t[1]}`);
    }
    assert.ok(uiPairs.size >= 6, `解析到的 UI 动作太少(${uiPairs.size}),正则多半没匹配上 —— 守卫会空转`);
    const missing = ALLOWED.map(([f, t]) => `${f}->${t}`).filter((p) => !uiPairs.has(p));
    // **反向也要对齐**:UI 上有而状态机没放行的按钮 = 点了必报错,同样是缺陷。
    const extra = [...uiPairs].filter((p) => !ALLOWED.some(([f, t]) => `${f}->${t}` === p));
    assert.deepEqual(extra, [], `后台有按钮但状态机不放行 = 点了必报错:${extra.join(', ')}`);
    assert.deepEqual(missing, [], `状态机放行但后台没有按钮 = 运营点不到:${missing.join(', ')}`);
    ok(`动作表对齐状态机(${uiPairs.size} 个按钮 ⊇ ${ALLOWED.length - 0} 档转移),且守卫已进聚合器`);

    // ── ⑦b **状态机判据必须在锁内重取**(审查 #232)────────────────────────────
    // 判据在事务外、update 只按 id 写时,两个管理员并发会造出 **ACTIVE + 被换掉的 spec**
    // 的活规则,而此后没有任何再校验点(activeRulesFor 只按 status 筛)。
    // 并发很难稳定复现,所以这里钉的是**锁内闸真的生效**:先把规则推到 ACTIVE,再调
    // savePromoRuleSpec —— 只要锁内那道在,「事务外通过、锁内状态已变」的窗口就被关上了。
    const t7 = await mkTenant('cas');
    const r7 = await createPromoRule(t7.id, { displayName: 'CAS 规则', spec: EVENT_SPEC(40), budget: { cents: null } });
    await driveToActive(t7.id, r7.id);
    await assert.rejects(() => savePromoRuleSpec(t7.id, r7.id, EVENT_SPEC(80), {}), /生效中的规则不可直接编辑/, 'ACTIVE 规则拒绝编辑');
    const still = await prisma.promoRule.findUniqueOrThrow({ where: { id: r7.id } });
    assert.equal(still.version, 1, '被拒的编辑不得留下版本号变动');
    assert.equal(still.contentHash, r7.contentHash, '被拒的编辑不得改动内容指纹(零副作用)');
    // 源码守卫:两条写路径**各自**都要在事务里 FOR UPDATE 重取判据。
    // **必须逐函数判,不能数全文件出现次数** —— 文件里还有注释提到 FOR UPDATE,
    // 一个 `>= 2` 的计数在拆掉其中一处后仍然为真,是个空转守卫(#205 的教训,这里再犯了一次)。
    const adminSrc = await readFile(new URL('../src/lib/promoRuleAdmin.ts', import.meta.url), 'utf8');
    const bodies = adminSrc.split(/export async function /).slice(1);
    assert.ok(bodies.length >= 3, `解析到的导出函数太少(${bodies.length}),正则没匹配上 → 守卫会空转`);
    for (const fn of ['savePromoRuleSpec', 'transitionPromoRule']) {
      const body = bodies.find((b) => b.startsWith(fn));
      assert.ok(body, `守卫落点存在:${fn} 必须在 promoRuleAdmin.ts 里`);
      // 只看代码行,不看注释 —— 否则把注释里的 "FOR UPDATE" 当成护栏。
      const code = body!.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
      assert.ok(/FOR UPDATE/.test(code), `${fn} 必须在事务内 FOR UPDATE 重取判据(判据在事务外 = 并发下生效中的规则内容可被悄悄换掉)`);
    }
    ok('状态机 CAS:判据锁内重取(两条写路径都有 FOR UPDATE),被拒编辑零副作用');

    // ── ⑧ 列表接口把 visible 带出来(运营看得到才谈得上改)─────────────────────
    const list = await listPromoRules(t4.id);
    assert.ok(list.every((r) => typeof r.visible === 'boolean'), 'RuleView 必须携带 visible');
    ok('列表接口携带 visible(否则运营依然看不到这个字段)');

    // ── ⑧ **积木台产出的每一种活动形状都必须过 DSL zod**(2026-09-11 重写)──────
    // 原来这里遍历的是**模板注册表**(11 个模板的默认产物)。模板层随积木台退役,
    // 遍历面换成 `REPRESENTATIVE_SPECS` —— 四种触发 × 四种金额公式 × 两种发放动作的
    // 代表形状。**钉的东西一个字没变**:运营在界面上配得出来的东西,存进去不能被 zod 拒。
    // 两处代码任一侧演进而另一侧没跟上,运营点「保存」就是当场报错。
    for (const { label, spec: mk } of REPRESENTATIVE_SPECS) {
      const spec = mk(); // 工厂内部已经过一次 parseRuleSpec,这里再判一次是为了报错时说得出是哪一种
      const parsed = parseRuleSpec(spec);
      assert.ok(parsed.ok, `「${label}」的配置必须过 DSL zod:${parsed.ok ? '' : parsed.issues.join('; ')}`);
    }
    // 边界形状也要活着:0 门槛(不生成 condition)、不限领(不生成 perUser)
    const pp = depositPercentSpec({ minDepositCents: null, perUserMax: null }) as
      { conditions: unknown[]; limits: Record<string, unknown> };
    assert.equal(pp.conditions.length, 0, '不设门槛时不该凭空生成一条条件');
    assert.deepEqual(pp.limits, {}, '不限领时不该凭空生成 perUser —— 那会把「不限」变成「限 0 次」');
    ok(`**积木台↔DSL 对齐**:${REPRESENTATIVE_SPECS.length} 种代表形状 + 边界形状全部过 zod`);

    // ── ⑧b **面板里摆得出来的每一块,都必须放得进对应轨道**(2026-09-11 重写)────
    // 原来这里钉的是「向导选择树 ↔ 模板注册表双向覆盖」,防的是两种形态:
    //   · 选择树多一项 → 运营选得到、`TEMPLATES[key]` 是 undefined → 白屏
    //   · 注册表多一项 → 死模板,永远选不到
    // 积木台没有第二张表(面板直接从积木目录渲染),所以第一种形态结构上消失了。
    // 留下的是第二种的等价物:**目录里有、却没有任何触发能放得进去的积木 = 死积木**。
    const placeable = new Set<string>();
    for (const t of TRIGGER_TYPES) {
      const probe: RuleGraph = { blocks: [{ id: 't', type: t, values: {}, state: 'filled', guessed: [] }], globals: EMPTY_GLOBALS() };
      for (const def of allBlockDefs()) {
        if (def.lane === 'trigger') { placeable.add(def.type); continue; }
        if (availability(def.type, probe).ok) placeable.add(def.type);
      }
    }
    const catalogue = allBlockDefs().filter((d) => laneMeta(d.lane).open).map((d) => d.type);
    assert.ok(catalogue.length >= 20, `积木目录太小(${catalogue.length})—— 守卫多半在空转`);
    assert.deepEqual(catalogue.filter((t) => !placeable.has(t)), [],
      '有积木在面板里列着,却没有任何触发方式能把它放进去 = 死积木(运营点了永远得到一句拒绝)');
    ok(`**积木目录无死块**:${catalogue.length} 块在某种触发下都放得进去`);

    // ── ⑧c **首充 / 充值活动的判据必须与名字一致**(运营诉求 ①)──────────────────
    // 两种口径都有人用,名字必须与判据一致,否则运营按字面配出来的活动和实际发放对不上,
    // 且对不上的地方在报表里看不出来(发了,只是发给了不该发的那一笔)。
    // 积木台里这两种口径是**两种摆法**:加不加那块「第几笔充值 = 1」。
    type DepSpec = { conditions: Array<{ field: string; op: string; value: unknown }>; limits: { perUser?: { max: number } } };
    const strict = depositPercentSpec({ firstOnly: true }) as DepSpec;
    assert.ok(
      strict.conditions.some((c) => c.field === 'event.depositIndex' && c.op === 'eq' && c.value === 1),
      '首充/只认第 1 笔:必须带 event.depositIndex eq 1,否则「只认第 1 笔」是假的',
    );
    assert.equal(strict.limits.perUser?.max, 1, '首充:必须限领一次(重投/回填时的第二道闸)');
    const qualifying = depositPercentSpec({ perUserMax: 1 }) as DepSpec;
    assert.ok(
      !qualifying.conditions.some((c) => c.field === 'event.depositIndex'),
      '首充/第一笔达标的充值:不该锁死第 1 笔 —— 玩家首笔常是小额试水,锁死会把首充资格烧掉',
    );
    assert.equal(qualifying.limits.perUser?.max, 1, '这一档靠限领一次实现「一辈子一次」');
    const every = depositPercentSpec() as DepSpec;
    assert.ok(!every.conditions.some((c) => c.field === 'event.depositIndex'),
      '充值活动:不得锁死在第 1 笔,否则「每笔充值都参与」是假的');
    assert.equal(every.limits.perUser, undefined, '充值活动:不限领时不写 perUser');
    const limited = depositPercentSpec({ perUserMax: 3 }) as { limits: { perUser?: Record<string, unknown> } };
    assert.equal(limited.limits.perUser?.max, 3, '充值活动:每人限领次数要原样进配置');
    ok('**首充口径二选一(①)**:锁 depositIndex=1 · 或只限领一次;两种都配得出来且形状不同');

    // ── ⑧e **优先级必须真的可配、真的排序**(亚洲惯例:一笔充值只吃一个充值优惠)──────
    // 引擎的互斥是**全局**的:promoExecutor 按 `priority DESC, id ASC` 逐条试、发出一笔即停。
    // 「首充默认 200、常规默认 100」是**产品事实**,模板退役后搬进了 `suggestedPriority`
    // (纯层,新建时当初值)。不搬的话所有活动默认 100 → 同优先级按 id 字典序 →
    // 「两条充值活动同时在线时哪条中奖不可控」,而运营对此毫无察觉。
    const firstGraph = decompileSpec(depositPercentSpec({ firstOnly: true }));
    const everyGraph = decompileSpec(depositPercentSpec());
    assert.ok(firstGraph.ok && everyGraph.ok, '首充/常规充值的配置反编译不回来');
    assert.equal(suggestedPriority(firstGraph.ok ? firstGraph.graph : EMPTY_GRAPH()), 200,
      '首充默认优先级要高于常规充值活动 —— 它一辈子一次,被小额活动吃掉是永久损失');
    assert.equal(suggestedPriority(everyGraph.ok ? everyGraph.graph : EMPTY_GRAPH()), 100, '常规充值活动默认 100');
    // **接线断言**(②⁗:纯函数守卫不覆盖接线)。函数写对、界面不读它,故障形态一模一样。
    const builderSrc = await readFile(new URL('../src/app/admin/promo-rules/PromoBuilder.tsx', import.meta.url), 'utf8');
    assert.ok(/suggestedPriority\(/.test(builderSrc),
      '积木台没有读 suggestedPriority —— 首充会和常规充值同优先级,哪条中奖不可控');

    const t8 = await mkTenant('priority');
    const hi = await createPromoRule(t8.id, { displayName: '首充(高优先)', spec: EVENT_SPEC(100), priority: 200, budget: { cents: null } });
    const lo = await createPromoRule(t8.id, { displayName: '常规充值(低优先)', spec: EVENT_SPEC(10), priority: 50, budget: { cents: null } });
    assert.equal(hi.priority, 200, '创建时传的优先级必须落库');
    assert.equal(lo.priority, 50, '同上');
    const listed = await listPromoRules(t8.id);
    assert.deepEqual(listed.map((r) => r.priority), [200, 50], '列表按 priority 降序 —— 与执行器的遍历序同向,运营看到的顺序就是命中顺序');
    // 草稿可改优先级:不可改就等于「建错了只能删了重建」,而 ENDED 是终态、规则不可物理删除。
    const rePrio = await savePromoRuleSpec(t8.id, lo.id, EVENT_SPEC(10), { priority: 300 });
    assert.equal(rePrio.rule.priority, 300, '优先级必须可改');
    assert.equal(rePrio.bumped, false, '只改优先级不该升版本 —— 它不进 spec、不进 contentHash,发放语义没变');
    ok('**优先级可配可改(②)**:首充默认更高 · 创建落库 · 列表按它降序 · 草稿可改且不误 bump 版本');

    // ── ⑧c′ **配置里不得出现引擎读不了的 limits 字段**(#225 收窄)──────────────────
    // `perUser.window` / `dedupeBy` 在 2026-07-25 从 DSL 删除(全库零消费)。
    // 积木台的编译器**结构上只产出 max / period** 两个键,这条钉住它没被悄悄放宽。
    const PER_USER_KEYS_ALLOWED = new Set(['max', 'period']);
    const PER_USER_KEYS_DELETED = ['window', 'dedupeBy'];
    let limitsChecked = 0;
    for (const { label, spec: mk } of REPRESENTATIVE_SPECS) {
      const spec = mk() as { limits: Record<string, unknown> };
      for (const k of Object.keys(spec.limits)) {
        assert.equal(k, 'perUser', `「${label}」:limits 里出现了引擎读不了的字段「${k}」`);
      }
      const pu = spec.limits.perUser as Record<string, unknown> | undefined;
      if (pu) for (const k of Object.keys(pu)) {
        assert.ok(PER_USER_KEYS_ALLOWED.has(k), `「${label}」:perUser 里出现了引擎读不了的字段「${k}」(计数会失去这一维)`);
      }
      if (pu) for (const dead of PER_USER_KEYS_DELETED) {
        assert.ok(!(dead in pu), `「${label}」:perUser 里出现了已删除的假配置字段「${dead}」(#225)`);
      }
      limitsChecked += 1;
    }
    assert.equal(limitsChecked, REPRESENTATIVE_SPECS.length, '每种形状都要检查到,否则守卫是抽查');
    ok(`**limits 只剩引擎真读的字段(#225)**:${limitsChecked} 种形状无 window / dedupeBy 残留`);

    // ── ⑧f **打码贡献范围:声明面与执行面必须都在**(2026-07-25)──────────────────
    // 守卫分两半,**缺任一半都会让这个缺陷重现**:
    //   ① 声明面 —— 配置里产出的枚举值合法且原样落下去
    //   ② 执行面 —— 三个执行器**真的把它传下去了**(源码守卫,见下)
    {
      const spec = depositPercentSpec() as { actions: Array<{ type: string; params?: Record<string, unknown> }> };
      for (const a of spec.actions) {
        if (a.type !== 'grantLockedBonus') continue;
        assert.ok(a.params?.wageringScope === 'ALL_GAMES' || a.params?.wageringScope === 'GAME_PLANE',
          '打码范围要原样进配置(选了却不生效 = 假配置面)');
        assert.ok(!('wageringGameScope' in (a.params ?? {})), '旧字段 wageringGameScope 不得残留');
      }
    }
    // 执行面:每条发锁定奖金的路径都必须把 wageringGameScope 经 promoWagerScope 传下去。
    // 只看代码行、不看注释 —— 否则"注释里提到它"会让守卫恒真(#233 踩过这一脚)。
    //
    // ⚠️ **本条 2026-09-19 改过判据,原来的是错的,别改回去。**
    // 原判据是「`promoExecutor` / `promoSweepExecutor` / `promoInvocationExecutor` 这三个文件里
    // 各自都要出现 `grantLockedBonus(`」—— 那是**钉实现机制,不是钉落点**
    // (`.claude/rules/frontend-aurora.md` 里同一条判据写过:「守卫要钉落点,不要钉实现机制」)。
    // 批 3 把 sweep 的发放抽进共用的 `promoGrantCore` 之后它就红了,
    // 而**被它保护的那件事一点没坏**:抽出去的那份照样传了 `wageringGameScope: promoWagerScope(...)`。
    // 「红在正确的代码上比不扫更糟,它会被人关掉」——所以改判据,不是删断言。
    //
    // 新判据**比原来更强**,两条:
    //   ① **全仓不漏**:`src/lib` 里每一个 `grantLockedBonus(` 调用点都必须带 wagerScope
    //      (原来只看三个文件,别处新开一个调用点漏传,守卫看不见);
    //   ② **三条路都还通**:每个执行器要么自己调,要么经它 import 的本地模块调 ——
    //      某条路径悄悄不再发锁定奖金,仍然会红(那正是原判据真正想守的东西)。
    const stripComments = (src: string) => src.split('\n').filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    }).join('\n');
    const readLib = async (name: string) => stripComments(
      await readFile(new URL(`../src/lib/${name}.ts`, import.meta.url), 'utf8'));

    // ① **闭包内**每个调用点都要带 wagerScope。
    //    范围刻意**不是全 `src/lib`** —— 证伪时当场撞到:`referrals.ts` / `vipRewards.ts` 也调
    //    `grantLockedBonus`,但那是推广里程碑与 VIP 礼金,**没有 spec 配的打码范围**,
    //    按全仓扫会红在完全正确的代码上;`rewards.ts` 那一处更是**定义**不是调用。
    const callsIn = (code: string) => [...code.matchAll(/(\w+\s+)?grantLockedBonus\(/g)]
      .filter((m) => !/function\s+$/.test(m[1] ?? '')).length;
    const EXECUTORS = ['promoExecutor', 'promoSweepExecutor', 'promoInvocationExecutor'];
    const closure = new Map<string, string>();
    for (const n of EXECUTORS) {
      const code = await readLib(n);
      closure.set(n, code);
      for (const m of code.matchAll(/from '\.\/([A-Za-z0-9_]+)'/g)) {
        if (closure.has(m[1])) continue;
        try { const c = await readLib(m[1]); if (callsIn(c) > 0) closure.set(m[1], c); } catch { /* 不是本地模块 */ }
      }
    }
    const granters = [...closure].filter(([, c]) => callsIn(c) > 0).map(([n]) => n);
    for (const [n, code] of closure) {
      const calls = callsIn(code);
      if (!calls) continue;
      const scoped = (code.match(/wageringGameScope:\s*promoWagerScope\(/g) ?? []).length;
      assert.ok(scoped >= calls,
        `${n}:有 ${calls} 处 grantLockedBonus( 但只有 ${scoped} 处 wageringGameScope: promoWagerScope( —— `
        + '漏传时 spec 里配的打码范围完全不生效,而账目全对、零信号');
    }
    assert.ok(granters.length >= 2, `闭包里只有 ${granters.length} 个发放点 —— 扫描面塌了,不是真的没有`);

    // ② 三条执行路径各自仍然通向发放(自己调,或经它 import 的本地模块调)。
    for (const n of EXECUTORS) {
      const code = closure.get(n)!;
      let reaches = callsIn(code) > 0;
      if (!reaches) {
        for (const m of code.matchAll(/from '\.\/([A-Za-z0-9_]+)'/g)) {
          if (granters.includes(m[1])) { reaches = true; break; }
        }
      }
      assert.ok(reaches,
        `${n} 既不自己调 grantLockedBonus,也没 import 任何会调它的本地模块 —— `
        + '这条发放路径可能已经悄悄断了(锁定奖金发不出去,而账目全对、零信号)');
    }
    ok(`**打码范围声明↔执行两面齐全**:配置面原样落下 + ${granters.length} 个发放点都带 wagerScope + ${EXECUTORS.length} 条路径都通向发放`);

    // ── ⑧d **免打码现金可以绑事件触发**(2026-09-19 PO 拍板,原 ADR-24 已撤销)────
    //
    // ⚠️ **这三条断言原来钉的是反向**,它们是 ADR-24「沉淀成三处会红的东西」的第 3 条
    // (`docs/decisions.md`)。红线①′ 撤销后**换向,不是删掉** ——
    // 删掉之后「界面与 zod 对这件事是否一致」就没有任何断言在管,而它刚从「禁止」翻成「允许」,
    // 正是最该钉住的时刻:某一侧被悄悄改回去(比如积木限制没放开而 zod 放开了),
    // 表现是运营在界面上拖不进去、手写 JSON 却配得出来 —— 同一件事两套口径,零报错。
    //
    // **两处都要**,理由与原来一样、方向相反:界面要让他拖得进去,zod 要收得下。
    {
      // ① 积木台:免打码现金现在对**所有**触发都放得进去。逐型各断一条,不合并 ——
      //    合并成「至少有一型能放」的话,某一型被挡住照样绿(纪律 ②⁷)。
      for (const t of ['trigger.deposit', 'trigger.bet', 'trigger.round', 'trigger.sweep', 'trigger.manual']) {
        const g: RuleGraph = { blocks: [{ id: 't', type: t, values: {}, state: 'filled', guessed: [] }], globals: EMPTY_GLOBALS() };
        assert.equal(availability('reward.cash', g).ok, true,
          `${t}:免打码现金应该放得进去(红线①′ 已撤销,2026-09-19)`);
      }
      // ② 手拼一份「充值 + 免打码现金」,zod 必须**收下**(原来是必须拒)。
      const forged = { ...(depositPercentSpec() as Record<string, unknown>), actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '1000' }, params: {} }] };
      const parsed = parseRuleSpec(forged);
      assert.ok(parsed.ok, '「充值 + 免打码现金」应该过 zod,实际被拒:'
        + (parsed.ok ? '' : parsed.issues.join(' / ')));
      // ③ 三种充值形状**默认**仍是锁定奖金 —— 撤的是「不许配现金」,
      //    不是「把既有模板改成发现金」。这一条原样保留,方向没变。
      for (const mk of [() => depositPercentSpec(), () => depositTieredSpec(), () => depositLadderSpec()]) {
        const spec = mk() as { actions: Array<{ type: string }> };
        assert.deepEqual(spec.actions.map((a) => a.type), ['grantLockedBonus'],
          '充值类模板的默认产出仍应是锁定奖金 —— 撤销红线不等于改默认');
      }
    }
    ok('**免打码现金不再限触发(③)**:五种触发积木台都放得进去、手拼过得了 zod;充值模板默认仍发锁定奖金');

    // ── ⑨ **活动起止时间必须真的进 spec.window**(运营诉求 #4)────────────────────
    // 界面上填了时间、配置里却没有,形态是「规则永远有效」:UI 说一套、引擎做一套,
    // 而三个执行器都只看 spec.window。这条断言钉的正是那段传递,不是 UI 本身。
    const s9 = new Date('2026-08-01T00:00:00.000Z').toISOString();
    const e9 = new Date('2026-08-31T23:59:59.000Z').toISOString();
    {
      const withWindow = depositPercentSpec({ startsAt: s9, endsAt: e9 }) as { window: { startsAt: string | null; endsAt: string | null } };
      assert.equal(withWindow.window.startsAt, s9, '开始时间必须进 spec.window(否则界面填了也不生效)');
      assert.equal(withWindow.window.endsAt, e9, '截止时间必须进 spec.window');
      // 留空 = 长期:必须是 **null 而不是空串** —— `new Date('')` 是 Invalid Date,
      // 时间窗判定 `endsAt < asOf` 恒为 false,看起来「长期」其实是靠 NaN 侥幸成立。
      for (const { label, spec: mk } of REPRESENTATIVE_SPECS) {
        const w = (mk() as { window: { startsAt: string | null; endsAt: string | null } }).window;
        assert.ok(w.startsAt === null || typeof w.startsAt === 'string', `「${label}」:开始时间既不是 null 也不是字符串`);
        assert.notEqual(w.startsAt, '', `「${label}」:不填的开始时间必须是 null,不能是空串`);
        assert.notEqual(w.endsAt, '', `「${label}」:不填的截止时间必须是 null,不能是空串`);
      }
      // **投注触发没有「长期」这一档**:没有起点 = 深回填会把存量历史注单全判进窗口。
      // 所以这里断言的是「确实禁止得住」,而不是断言它能为 null。
      const noStart = { ...(betSpec() as Record<string, unknown>), window: { startsAt: null, endsAt: null } };
      assert.ok(!parseRuleSpec(noStart).ok, '投注触发的活动没有开始时间竟然过了 zod —— 那道闸是假的');
    }
    ok('**活动起止时间(#4)**:时间窗进 spec.window,留空为 null(长期);投注触发没有「长期」这一档');

    // ── ⑩ **删掉的机制不许留在运营看得见的文案里** ────────────────────────────
    // 实机验收当场抓到的:审批与影子在 2026-07-24 全量删除,后端、状态机、E2E 全绿,
    // 但新建弹窗顶部仍写着"转入影子 → 提交四眼审批(提交人不能自批)→ 通过后激活。
    // 没有任何跳过这三步的入口" —— 运营照着找了三个不存在的按钮。
    // 这是「渲染 = 不看也知道」那一类:typecheck 不看字符串、单测不渲染、E2E 断的是行为。
    // 所以守卫只能落在**源码里的用户可见字符串**上:字符串字面量与 JSX 文本里出现
    // 已删机制的名词就红。注释豁免 —— 注释解释"为什么删了"是有价值的。
    // 2026-09-11:列表页瘦身后,运营看得见的文案大半搬进了积木台那几个文件 ——
    // 扫描面要跟着搬,否则守卫还在扫一个只剩表格列名的文件(前置断言 `jScanned >= 50` 会红,
    // 而那正是它该有的行为:扫描面塌了要喊,不能静默空转)。
    const COPY_FILES = [
      '../src/app/admin/promo-rules/PromoRulesClient.tsx',
      '../src/app/admin/promo-rules/PromoBuilder.tsx',
      '../src/app/admin/promo-rules/AiBar.tsx',
      '../src/app/admin/promo-rules/BuilderRail.tsx',
      '../src/app/admin/config/RewardBudgetForm.tsx',
    ];
    // 2026-08-02 从死名单里**移除「审批」**:统一审批闸已交付并接进营销活动启用,
    // 「已提交审批,等待 N 人批准」是**真实存在的机制**,不再是幽灵按钮。
    // 其余五个仍然是死的(影子执行器、四眼审批那套旧流程、灰度、两个旧状态枚举),
    // 继续禁 —— 只放开真正复活的那一个,而不是因为红了就整条删掉。
    const DEAD_TERMS = ['影子', '四眼', '灰度', 'SHADOW', 'CANARY'];
    let scanned = 0;
    for (const rel of COPY_FILES) {
      const src = await readFile(new URL(rel, import.meta.url), 'utf8');
      for (const { line, lit } of copyLiterals(src)) {
        scanned++;
        const hit = DEAD_TERMS.find((w) => lit.includes(w));
        assert.ok(!hit, `${rel}:${line} 的运营文案还在讲已删除的「${hit}」:${lit.slice(0, 60)}`);
      }
    }
    assert.ok(scanned >= 50, `扫到的字符串太少(${scanned}),正则多半没匹配上 —— 守卫会空转`);
    ok(`**文案不留死机制**:${COPY_FILES.length} 个后台文件 / ${scanned} 条字符串无「${DEAD_TERMS.join('、')}」`);

    // ── ⑩b **工程黑话不许出现在运营看的文案里**(2026-07-25)────────────────────
    // 这一页此前是**照着引擎的结构写给引擎的**:标题「营销规则(L3 引擎)」、
    // 顶部讲"唯一发放路径"、第二屏摆着三行原始标识符(deposit.credited / …)、
    // 列表里一列「最低事件版本」。这些都是真的,但运营对它们零可操作性 ——
    // 而真正该占版面的三件事(这个活动发不发钱 / 发给谁 / 出事怎么停)反被挤在里面。
    //
    // 判据落在**用户可见字符串**上,理由与 ⑩ 相同:typecheck 不看字符串、单测不渲染、
    // 行为 E2E 断的是发不发钱 —— 文案退化是这三层的共同盲区,只能靠源码扫。
    // 注释豁免:注释里写「L3 引擎」是准确的技术表达,那正是它该待的地方。
    //
    // 「规则」这个词**不整词禁**:第三步「打码规则」是运营天天说的行话,禁了反而更差。
    // 禁的是它作为**一条配置记录**的用法(规则名/规则列表/新建规则)—— 那层意思现在叫活动。
    const JARGON = ['L3', '规则引擎', 'DSL', '新建规则', '规则列表', '规则名'];
    // 这两个词**不是要消灭,是要限位**:内容指纹与最低事件版本对运营零可操作性,不该占
    // 主区;但排查"这两条活动是不是同一份配置"时它们是唯一线索,删了就没了。所以判据是
    // 「只许出现在抽屉底部的『技术信息』折叠区里」—— 谁把它们挪回主区,这里就红。
    const TECH_ONLY = ['内容指纹', '最低事件版本'];
    const TECH_MARK = '技术信息';
    let jScanned = 0;
    let techMarkSeen = false;
    for (const rel of COPY_FILES) {
      const src = await readFile(new URL(rel, import.meta.url), 'utf8');
      let inTech = false;
      for (const { line, lit } of copyLiterals(src)) {
        jScanned++;
        if (lit.includes(TECH_MARK)) { inTech = true; techMarkSeen = true; }
        const hit = JARGON.find((w) => lit.includes(w))
          ?? (inTech ? undefined : TECH_ONLY.find((w) => lit.includes(w)));
        assert.ok(!hit, `${rel}:${line} 的运营主区有工程黑话「${hit}」:${lit.slice(0, 60)}`);
      }
    }
    assert.ok(jScanned >= 50, `扫到的字符串太少(${jScanned}),守卫会空转`);
    assert.ok(techMarkSeen, `没扫到「${TECH_MARK}」折叠区 —— TECH_ONLY 那半道守卫在空转`);
    ok(`**文案是运营语言**:${jScanned} 条字符串无「${JARGON.join('、')}」,且「${TECH_ONLY.join('、')}」只在技术信息区`);

    // ── ⑩c **改名的指路文案必须整体跟上**(2026-07-25「营销规则」→「营销活动」)──
    // 菜单改名最典型的失败形态不是改错,是**只改了一半**:别处的报错与说明仍写着
    // 「请到『营销规则』页」,而那个菜单已经不存在了 —— 人照着找一圈找不到。
    // 这四个文件是全站仅有的、会对运营说出页面名字的地方(grep 『营销规则』得到的全集)。
    const RENAMED_FILES = [
      '../src/lib/permissions.ts',
      '../src/lib/campaigns.ts',
      '../src/app/api/admin/bonus-grants/route.ts',
      '../src/app/admin/config/RewardBudgetForm.tsx',
      '../src/app/admin/promo-rules/PromoRulesClient.tsx',
    ];
    let sawMenuLabel = false;
    for (const rel of RENAMED_FILES) {
      const src = await readFile(new URL(rel, import.meta.url), 'utf8');
      if (src.includes("label: '营销活动'")) sawMenuLabel = true;
      for (const { line, lit } of copyLiterals(src)) {
        assert.ok(!lit.includes('营销规则'),
          `${rel}:${line} 还在把页面叫「营销规则」,而菜单已改名为「营销活动」—— 运营会照着找一个不存在的菜单:${lit.slice(0, 60)}`);
      }
    }
    assert.ok(sawMenuLabel, '没扫到菜单项 label「营销活动」—— 断言的目标没了,不是通过');
    ok(`**改名无残留**:${RENAMED_FILES.length} 个文件的指路文案都已指向「营销活动」`);

    // ── ⑪ 活动预算:建活动时就能配 · 没配不许激活 · 生效中能加额度 ──────────────
    // 2026-07-25 生产活缺陷:两条充值规则 ACTIVE + 玩家可见,玩家充了 $20 一分没拿到。
    // 原因是 rule 档预算 fail-closed(没配 = 停发),而当时:预算配置面在「系统配置」
    // 里、与建活动隔两个页面 → 没人配;激活时又不校验 → 「启用」成了一个**保证零发放**
    // 的动作;唯一痕迹是一条没有任何界面在读的 promo.exec.anomaly。
    const t9 = await mkTenant('budget');

    // (a) 不带 budget 建 → 没有预算行 → 激活必须被拒。这是那道让失败变响的闸。
    const noBudget = await createPromoRule(t9.id, { displayName: '忘了配预算', spec: EVENT_SPEC(50) });
    await assert.rejects(
      () => transitionPromoRule(t9.id, noBudget.id, 'ACTIVE'),
      /尚未设置活动预算/, '未配预算的规则不许激活 —— 激活它等于保证零发放且零信号',
    );
    assert.equal(
      (await prisma.promoRule.findUniqueOrThrow({ where: { id: noBudget.id } })).status, 'DRAFT',
      '被闸拦下后状态必须原地不动(半激活的规则比没激活更难查)',
    );

    // (b) 带 budget 建 → 预算行与规则**同事务**落库 → 可以激活。
    const withBudget = await createPromoRule(t9.id, {
      displayName: '配了预算的活动', spec: EVENT_SPEC(50), budget: { cents: 500_00n },
    });
    const row = await prisma.rewardBudget.findUnique({
      where: { tenantId_scopeKey_currency: { tenantId: t9.id, scopeKey: `promo:${withBudget.id}`, currency: 'USD' } },
    });
    assert.equal(row?.budgetCents, 500_00n, '建活动时填的预算必须与规则同事务落库 —— 分两次写会留下"规则建好了、预算没建成"');
    const act9 = await transitionPromoRule(t9.id, withBudget.id, 'ACTIVE');
    assert.equal(act9.rule.status, 'ACTIVE', '配了预算就该能正常启用');

    // (c) 生效中加额度不需要暂停。「预算烧完了要加钱」正是最需要就地改的场景,
    //     逼人先暂停 = 加额度期间停发,与 #228 同一形态。
    const topped = await setPromoRuleBudget(t9.id, withBudget.id, 900_00n);
    assert.equal(topped.budgetCents, 900_00n, '生效中必须能直接加额度');
    assert.equal(
      (await prisma.promoRule.findUniqueOrThrow({ where: { id: withBudget.id } })).status, 'ACTIVE',
      '加额度不得顺带改状态 —— 加钱不该让活动停发',
    );

    // (d) 显式无限额是**留痕的决定**,与「未配置」必须可区分(前者放行、后者停发)。
    const unlimited = await createPromoRule(t9.id, { displayName: '不限额活动', spec: EVENT_SPEC(20), budget: { cents: null } });
    const ub = await prisma.rewardBudget.findUnique({
      where: { tenantId_scopeKey_currency: { tenantId: t9.id, scopeKey: `promo:${unlimited.id}`, currency: 'USD' } },
    });
    assert.ok(ub && ub.budgetCents === null, '「不限额」要建出一条 budgetCents=null 的行,而不是不建行');
    assert.equal((await transitionPromoRule(t9.id, unlimited.id, 'ACTIVE')).rule.status, 'ACTIVE', '显式不限额可以激活');
    ok('活动预算:建活动即可配(同事务) · 未配不许激活 · 生效中可加额度 · 不限额与未配置可区分');

    // ── ⑫ 建出来的活动,积木台必须认得出来(2026-09-11 重写)────────────────────
    // 积木台按积木图展示,靠 `decompileSpec` 反编译配置。反编译失败会整条标红并**禁止保存**
    // —— 也就是「刚建完的活动,点开就打不开」。
    //
    // 单测已钉住往返一致(纯层,喂夹具跑),这里钉的是**闭环**:真的走 createPromoRule
    // 存库、再从库里读回来(**过一遍 jsonb 的键序重排**)仍然反编译得出来,
    // 而且编译回去与存进去的逐字段相同。键序重排这一段只有真库走得到,纯层验不了。
    const t10 = await mkTenant('detail');
    for (const { label, spec: mk } of REPRESENTATIVE_SPECS) {
      const spec = mk();
      const created10 = await createPromoRule(t10.id, {
        displayName: `详情-${label}`, spec, budget: { cents: null },
      });
      const back = decompileSpec(created10.spec);
      assert.ok(back.ok, `「${label}」:存库读回后反编译不出来 —— 积木台会打不开这条活动(${back.ok ? '' : back.reason})`);
      assert.equal(
        contentHashOf(compileGraph(back.ok ? back.graph : EMPTY_GRAPH())),
        contentHashOf(spec),
        `「${label}」:往返后配置变了(jsonb 键序重排也不该影响)`,
      );
    }
    ok(`积木台闭环:${REPRESENTATIVE_SPECS.length} 种形状建出来的活动,存库读回后都反编译得回同一张积木图`);

    console.log(`\n✅ 切换后可达性 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
