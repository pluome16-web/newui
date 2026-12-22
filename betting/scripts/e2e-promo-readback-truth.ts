// **回读说的 = 引擎发的**(2026-08-09)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-readback-truth.ts
//
// ── 为什么必须有这一条 ────────────────────────────────────────────────────
// 装完 AI 逐项确认之后 grep 出来的结构事实:全仓只有 3 个文件读 `readbackSpec`,
// **一个都不跑执行器**;跑执行器的 6 个 E2E **一个都不读回读**。
// 两边各自都对着配置测过 —— 回读翻得对、引擎发得对 —— 但**没有任何东西断言
// 这两句话说的是同一件事**。而运营按下「保存」时,他确认的只有回读那一栏。
//
// 失效形态:回读写「单笔封顶 $200.00」,引擎按另一个口径截断,玩家拿到 $150。
// 账目全对、零报错、单测全绿,只有人工比对才看得出来 —— 这是纪律 ②⁗
// (纯函数守卫不覆盖接线)的极端形态:隔的不是函数与调用点,是**两个都测过的纯层**。
//
// ── 这份测试的铁律 ────────────────────────────────────────────────────────
// **期望值一律从回读的行里解析出来,绝不从 spec 里取。**
// 写成 `assert.equal(bg.amountCents, BigInt(spec.actions[0].amount.capCents))` 的话,
// 这条测试就退化成「引擎符合 spec」—— 那是既有 E2E 已经测过的,一个新维度都没加。
// 同理,打码怎么算由**回读那句人话**选分支(「按奖金 × 倍数」),不由枚举值选。
//
// ── 不覆盖什么(说清楚,免得被当成覆盖了)────────────────────────────────
// 规则用 prisma 直建,**不走保存接口** —— 这里验的是「回读 ↔ 引擎」这一对,
// 不是「保存接口 ↔ 引擎」(后者由 e2e-admin-promo-rules 覆盖)。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { _clearPromoRuleCacheForTest } from '../src/lib/promoRuleCache';
import { readbackSpec, type ReadbackSpec, type ReadbackLine } from '../src/lib/specReadback';
import type { DispatchEvent } from '../src/lib/promoDispatch';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

// ── 从回读里取「运营看到的那句话」 ─────────────────────────────────────────

function lineOf(spec: ReadbackSpec, path: string): ReadbackLine {
  const l = readbackSpec(spec, 0).flatMap((b) => b.lines).find((x) => x.path === path);
  // **扫不到目标不是通过**:回读改了路径命名而这里没跟上时,要红在这句话上,
  // 而不是悄悄跳过一条断言(#196)。
  assert.ok(l, `回读里没有 ${path} 这一行 —— 守卫已失去目标`);
  return l;
}

/** 金额行:回读给的是**纯粹的分**,混进任何非数字都要当场红(白屏那次的教训)。 */
function moneyClaim(spec: ReadbackSpec, path: string): bigint {
  const l = lineOf(spec, path);
  assert.equal(l.kind, 'money', `${path} 在回读里不是金额行`);
  assert.match(l.value, /^\d+$/, `${path} 的金额里混了非数字「${l.value}」—— 展示层拿它做 BigInt 会炸`);
  return BigInt(l.value);
}

/** 计数行:回读给的是「3倍」「7天」「1 次」这种人话,取前导数字。 */
function countClaim(spec: ReadbackSpec, path: string): number {
  const l = lineOf(spec, path);
  const m = /^\s*(\d+)/.exec(l.value);
  assert.ok(m, `${path} 的值「${l.value}」里取不到数字 —— 解析器与回读文案漂了`);
  return Number(m[1]);
}

/** 人话行:直接拿运营看到的那串字。 */
const textClaim = (spec: ReadbackSpec, path: string): string => lineOf(spec, path).value;

// ── 夹具 ────────────────────────────────────────────────────────────────────

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({
    data: { slug: `rt-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'ReadbackTruth', config: {} },
  });
  created.push(t.id);
  const u = await prisma.user.create({
    data: { tenantId: t.id, username: `rt-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60) },
  });
  const c = await prisma.campaign.create({
    data: {
      tenantId: t.id, createdBy: 'e2e', name: '来源活动', trigger: 'DEPOSIT', status: 'ACTIVE',
      bonusAmountCents: 0n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS',
      matchPercent: 100, maxBonusCents: 100_000n, payoutMode: 'BONUS',
    },
  });
  return { t, u, c };
}

/**
 * `minEventVersion` **必须跟着事件走**:充值事件是 v2、投注事件是 v1,
 * 而执行器对 `ev.version < rule.minEventVersion` 直接跳过。写错的形态是
 * **规则一声不响地不参与**,而断言只会说「没发钱」—— 第一版就栽在这儿,
 * 所以这里按触发类型自己算,不让调用方记。
 */
async function mkRule(tenantId: string, campaignId: string, spec: ReadbackSpec, kind: 'EVENT' = 'EVENT') {
  const minEventVersion = spec.trigger.event === 'bet.settled' ? 1 : 2;
  const r = await prisma.promoRule.create({
    data: {
      tenantId, spec: spec as never, triggerKind: kind, version: 1, contentHash: contentHashOf(spec as never),
      source: 'MIGRATION', status: 'ACTIVE', priority: 100, minEventVersion,
      sourceCampaignId: campaignId, displayName: 'AI 起草的活动', visible: true,
    },
  });
  await prisma.rewardBudget.upsert({
    where: { tenantId_scopeKey_currency: { tenantId, scopeKey: `promo:${r.id}`, currency: 'USD' } },
    create: { tenantId, scopeKey: `promo:${r.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n },
    update: { budgetCents: null },
  });
  _clearPromoRuleCacheForTest();
  return r;
}

const depositEv = (tenantId: string, userId: string, orderId: string, cents: bigint, index = 1): DispatchEvent => ({
  id: `ev-${orderId}`, tenantId, userId, type: 'deposit.credited', version: 2,
  payload: { orderId, usdCents: String(cents), depositIndex: index, method: 'fiat' },
  occurredAt: new Date(),
});

const betEv = (tenantId: string, userId: string, roundId: string, betCents: bigint): DispatchEvent => ({
  id: `ev-${roundId}`, tenantId, userId, type: 'bet.settled', version: 1,
  payload: {
    game: 'dice', kind: 'inhouse', currency: 'USD', betCents: String(betCents),
    payoutCents: '0', win: false, multiplier: 0, result: { roll: 42 }, roundId,
  },
  occurredAt: new Date(),
});

/** 一份充值奖励配置。**参数就是运营在确认页会看到的那几个数**。 */
function depositSpec(o: {
  percent?: number; capCents?: string; amountCents?: string;
  mult?: number; basis?: string; expiryDays?: number; maxConvertCents?: string | null;
  perUser?: { max: number; period: string }; firstOnly?: boolean;
}): ReadbackSpec {
  return {
    trigger: { kind: 'event', event: 'deposit.credited' },
    window: { startsAt: null, endsAt: null },
    conditions: o.firstOnly ? [{ field: 'event.depositIndex', op: 'eq', value: 1 }] : [],
    actions: [{
      type: 'grantLockedBonus',
      amount: o.amountCents
        ? { kind: 'fixed', amountCents: o.amountCents }
        : { kind: 'percentOf', of: 'event.usdCents', percent: o.percent ?? 100, capCents: o.capCents ?? '20000' },
      params: {
        maxConvertCents: o.maxConvertCents ?? null,
        expiryDays: o.expiryDays ?? 7,
        wageringMultiplier: o.mult ?? 3,
        wageringBasis: o.basis ?? 'BONUS',
        wageringScope: 'ALL_GAMES',
      },
    }],
    limits: o.perUser ? { perUser: o.perUser } : {},
    budgetRef: { kind: 'rule', mode: 'strict' },
  };
}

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

async function main() {
  console.log('\n回读说的 = 引擎发的');
  try {
    // ── ① 封顶:回读那句「单笔封顶 $X」必须真的截住 ──────────────────────────
    {
      const spec = depositSpec({ percent: 100, capCents: '20000' });
      const { t, u, c } = await mkTenant('cap');
      await mkRule(t.id, c.id, spec);

      const cap = moneyClaim(spec, 'actions[0].amount.capCents');   // 运营看到的封顶
      const pct = countClaim(spec, 'actions[0].amount.percent');    // 运营看到的比例
      const deposit = 50_000n;                                      // 充 $500,按比例算会超封顶
      assert.ok((deposit * BigInt(pct)) / 100n > cap, '前置:这一笔必须真的撞到封顶,否则本组什么都没验');

      await runExecutorForEvent(depositEv(t.id, u.id, 'cap-1', deposit), emptyExecSummary());
      const bg = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: t.id } });
      assert.equal(bg.amountCents, cap, `回读写着封顶 ${cap} 分,引擎发了 ${bg.amountCents} 分`);
      ok('① 封顶:回读那句「单笔封顶」就是引擎真正的上限');
    }

    // ── ② 比例:没撞封顶时,发的就是回读那个百分比 ──────────────────────────
    {
      const spec = depositSpec({ percent: 100, capCents: '20000' });
      const { t, u, c } = await mkTenant('pct');
      await mkRule(t.id, c.id, spec);

      const cap = moneyClaim(spec, 'actions[0].amount.capCents');
      const pct = countClaim(spec, 'actions[0].amount.percent');
      const deposit = 5_000n;
      const expect = (deposit * BigInt(pct)) / 100n;
      assert.ok(expect < cap, '前置:这一笔不能撞封顶,否则验的还是封顶');

      await runExecutorForEvent(depositEv(t.id, u.id, 'pct-1', deposit), emptyExecSummary());
      const bg = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: t.id } });
      assert.equal(bg.amountCents, expect, `回读写着 ${pct}%,充 ${deposit} 分该发 ${expect},实发 ${bg.amountCents}`);
      ok('② 比例:回读那个百分比就是引擎真正的算法');
    }

    // ── ③ 打码:**分支由回读那句人话选**,不由枚举值选 ────────────────────────
    // 「按奖金 × 倍数」和「按(充值 + 奖金)× 倍数」对玩家是两个数量级的差别,
    // 而运营在确认页只看得到这一句话。
    for (const [tag, basis] of [['bonus', 'BONUS'], ['both', 'DEPOSIT_PLUS_BONUS']] as const) {
      // **比例必须不是 100%**:100% 时奖金 == 充值额,三种基准算出来的数字**撞在一起**,
      // 标签指向哪一种都对得上 —— 第一版就是 100%,把「回读标签说反」这个证伪放过去了
      // (纪律 ②⁶:走到了那一行,但这个初始状态下走到与不走到结果一样)。
      const spec = depositSpec({ percent: 50, capCents: '100000', mult: 3, basis });
      const { t, u, c } = await mkTenant(`wr-${tag}`);
      await mkRule(t.id, c.id, spec);

      const mult = countClaim(spec, 'actions[0].params.wageringMultiplier');
      const basisText = textClaim(spec, 'actions[0].params.wageringBasis');
      const deposit = 20_000n;

      await runExecutorForEvent(depositEv(t.id, u.id, `wr-${tag}-1`, deposit), emptyExecSummary());
      const bg = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: t.id } });

      // **新增一档打码基准而这里没接住,要红在这一行** —— 不许静默走进某个默认分支
      const byText: Record<string, bigint> = {
        '按奖金 × 倍数': bg.amountCents * BigInt(mult),
        '按(充值 + 奖金)× 倍数': (deposit + bg.amountCents) * BigInt(mult),
        '按充值额 × 倍数': deposit * BigInt(mult),
      };
      // **前置:三种基准必须算出三个不同的数**,否则这一组断言证明不了标签是对的
      assert.equal(new Set(Object.values(byText).map(String)).size, 3,
        `三种打码基准算出来的数撞了(${JSON.stringify(byText, (k, v) => (typeof v === 'bigint' ? String(v) : v))})—— 夹具选的比例让它们同值,本组等于没验`);
      const expect = byText[basisText];
      assert.ok(expect !== undefined, `回读出现了本测试没覆盖的打码基准「${basisText}」—— 加了新档就要在这里接住`);
      assert.equal(bg.wageringRequiredCents, expect,
        `回读写着「${basisText}」×${mult}倍,该打 ${expect} 分,实际 ${bg.wageringRequiredCents} 分`);
      ok(`③ 打码要求:回读那句「${basisText}」就是引擎真正的基数`);
    }

    // ── ④ 有效期:回读的「N 天」就是奖金真正的到期 ──────────────────────────
    {
      const spec = depositSpec({ expiryDays: 14 });
      const { t, u, c } = await mkTenant('exp');
      await mkRule(t.id, c.id, spec);
      const days = countClaim(spec, 'actions[0].params.expiryDays');

      const before = Date.now();
      await runExecutorForEvent(depositEv(t.id, u.id, 'exp-1', 10_000n), emptyExecSummary());
      const bg = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: t.id } });
      assert.ok(bg.expiresAt, '回读写着有效期,引擎却没给到期时间');
      const actualDays = (bg.expiresAt.getTime() - before) / 86_400_000;
      assert.ok(Math.abs(actualDays - days) < 0.02,
        `回读写着 ${days} 天,实际到期在 ${actualDays.toFixed(3)} 天后`);
      ok(`④ 有效期:回读的「${days}天」就是奖金真正的到期时间`);
    }

    // ── ⑤ 最多能转成真金:「不设上限」与具体金额,两种都要对上 ─────────────────
    for (const [tag, maxConvert] of [['none', null], ['set', '30000']] as const) {
      const spec = depositSpec({ maxConvertCents: maxConvert });
      const { t, u, c } = await mkTenant(`mc-${tag}`);
      await mkRule(t.id, c.id, spec);
      const shown = textClaim(spec, 'actions[0].params.maxConvertCents');

      await runExecutorForEvent(depositEv(t.id, u.id, `mc-${tag}-1`, 10_000n), emptyExecSummary());
      const bg = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: t.id } });
      if (shown === '不设上限') {
        assert.equal(bg.maxConvertCents, null, '回读说「不设上限」,库里却有一个上限');
      } else {
        assert.match(shown, /^\d+$/, '有值时回读必须给纯数字(展示层负责加 $)');
        assert.equal(bg.maxConvertCents, BigInt(shown), `回读写着 ${shown} 分,库里是 ${bg.maxConvertCents}`);
      }
      ok(`⑤ 最多能转成真金:回读的「${shown}」就是库里那个值`);
    }

    // ── ⑥ 每人限领:「1 次」要真挡住第二笔,「不限次」要真的不挡 ────────────────
    {
      const spec = depositSpec({ perUser: { max: 1, period: 'lifetime' } });
      const { t, u, c } = await mkTenant('lim1');
      await mkRule(t.id, c.id, spec);
      const max = countClaim(spec, 'limits.perUser.max');
      assert.equal(max, 1, '前置:本组要验的就是「1 次」');

      await runExecutorForEvent(depositEv(t.id, u.id, 'lim-1', 10_000n, 1), emptyExecSummary());
      await runExecutorForEvent(depositEv(t.id, u.id, 'lim-2', 10_000n, 2), emptyExecSummary());
      const n = await prisma.bonusGrant.count({ where: { tenantId: t.id } });
      assert.equal(n, max, `回读写着每人限领 ${max} 次,实际发了 ${n} 笔`);
      ok('⑥a 每人限领「1 次」:第二笔真的被挡住');
    }
    {
      // **反向同样重要**:回读写「不限次」而引擎只发一次,是运营以为在持续发、实际停了
      const spec = depositSpec({});
      const { t, u, c } = await mkTenant('lim0');
      await mkRule(t.id, c.id, spec);
      assert.equal(textClaim(spec, 'limits.perUser'), '不限次', '前置:本组要验的就是「不限次」');

      await runExecutorForEvent(depositEv(t.id, u.id, 'un-1', 10_000n, 1), emptyExecSummary());
      await runExecutorForEvent(depositEv(t.id, u.id, 'un-2', 10_000n, 2), emptyExecSummary());
      const n = await prisma.bonusGrant.count({ where: { tenantId: t.id } });
      assert.equal(n, 2, `回读写着「不限次」,第二笔却没发(实发 ${n} 笔)`);
      ok('⑥b 每人限领「不限次」:第二笔真的照发(反向也钉住)');
    }

    // ── ⑦ 固定金额:回读的「固定金额 $X」与充值额无关 ────────────────────────
    {
      const spec = depositSpec({ amountCents: '5000' });
      const { t, u, c } = await mkTenant('fix');
      await mkRule(t.id, c.id, spec);
      const fixed = moneyClaim(spec, 'actions[0].amount.amountCents');

      await runExecutorForEvent(depositEv(t.id, u.id, 'fix-1', 99_900n), emptyExecSummary());
      const bg = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: t.id } });
      assert.equal(bg.amountCents, fixed, `回读写着固定 ${fixed} 分,充 99900 分却发了 ${bg.amountCents}`);
      ok('⑦ 固定金额:回读那个数就是发出去的数,不随充值额变');
    }

    // ── ⑧ 条件:回读那行「这是第几笔充值 等于 1笔」要真的只认第一笔 ──────────
    {
      const spec = depositSpec({ firstOnly: true });
      const { t, u, c } = await mkTenant('first');
      await mkRule(t.id, c.id, spec);
      const l = lineOf(spec, 'conditions[0]');
      assert.equal(l.label, '这是第几笔充值');
      assert.equal(l.op, '等于');
      assert.equal(countClaim(spec, 'conditions[0]'), 1, '前置:本组验的是「等于 1 笔」');

      await runExecutorForEvent(depositEv(t.id, u.id, 'f-2', 10_000n, 2), emptyExecSummary());
      assert.equal(await prisma.bonusGrant.count({ where: { tenantId: t.id } }), 0,
        '回读写着「只认第 1 笔」,第 2 笔却发了');
      await runExecutorForEvent(depositEv(t.id, u.id, 'f-1', 10_000n, 1), emptyExecSummary());
      assert.equal(await prisma.bonusGrant.count({ where: { tenantId: t.id } }), 1,
        '回读写着「等于 1 笔」,第 1 笔却没发');
      ok('⑧ 条件:回读那行「这是第几笔充值 等于 1笔」就是引擎真正的准入');
    }

    // ── ⑨ 投注触发:回读那行「本注投注额 不低于 $X」要真的挡住小注 ─────────────
    {
      const spec: ReadbackSpec = {
        trigger: { kind: 'event', event: 'bet.settled' },
        window: { startsAt: new Date(Date.now() - 86_400_000).toISOString(), endsAt: null },
        conditions: [{ field: 'event.betUsdCents', op: 'gte', value: 5000 }],
        actions: [{
          type: 'grantLockedBonus',
          amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 10, capCents: '10000' },
          params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 2, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
        }],
        limits: { perUser: { max: 5, period: 'day' } },
        budgetRef: { kind: 'rule', mode: 'strict' },
      };
      const { t, u, c } = await mkTenant('bet');
      await mkRule(t.id, c.id, spec);
      const floor = moneyClaim(spec, 'conditions[0]');
      assert.equal(textClaim(spec, 'conditions[0]') && lineOf(spec, 'conditions[0]').op, '不低于');

      await runExecutorForEvent(betEv(t.id, u.id, 'b-small', floor - 1n), emptyExecSummary());
      assert.equal(await prisma.bonusGrant.count({ where: { tenantId: t.id } }), 0,
        `回读写着「不低于 ${floor} 分」,差 1 分的那注却发了`);
      await runExecutorForEvent(betEv(t.id, u.id, 'b-ok', floor), emptyExecSummary());
      // **正向控制**:这一步为 0 说明规则根本没参与,而不是门槛判错了。
      // 分不开的话,一个「规则被静默跳过」的夹具错误会被读成「引擎门槛不对」。
      assert.equal(await prisma.bonusGrant.count({ where: { tenantId: t.id } }), 1,
        '刚好等于门槛的那注没发 —— 先查规则是不是被 minEventVersion / 时间窗静默跳过了');
      const bg = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: t.id } });
      const pct = countClaim(spec, 'actions[0].amount.percent');
      assert.equal(bg.amountCents, (floor * BigInt(pct)) / 100n,
        `回读写着按本注投注额 ${pct}%,实发 ${bg.amountCents}`);
      ok('⑨ 投注触发:回读那行门槛与比例,就是引擎真正用的两个数');
    }

    console.log(`\n✅ 回读 ↔ 发钱 全部对上(${passed} 组)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error('\n✗ 失败:', e instanceof Error ? e.message : e); process.exit(1); });
