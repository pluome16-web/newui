import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Tenant } from '@prisma/client';
import { stripComments } from './providerLandings';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';
import { stipendGate, stipendThresholdsOf, stipendAmountOf } from '../src/lib/vipStipendSpec';
import { getVipTiers, DEFAULT_VIP_TIERS, weeklyEnabled, monthlyEnabled } from '../src/lib/vipConfig';
import { stipendGateText, stipendGateParts, GATE_JOIN, REWARD_LABEL, vipBenefitRows, stipendRuleLine, VIP_HEADLINE_KEYS } from '../src/lib/playerRewardsSpec';
import { settleStipend, type StipendDeps } from '../src/lib/vipRewards';
import { failureNoter } from '../src/lib/sweepFailures';

// VIP 周/月礼金:改名 + 租户开关 + 双门槛(经验 ∨ 充值)—— 2026-09-05 PRD
// `docs/prd/2026-09-05-vip-stipend-gate.md`。
//
// 三类东西各自一组,**判定口径一律喂真实数据形状跑,不 grep 源码**(纪律 ②ˣ):
//   ① 纯层 `stipendGate` 的四象限 × 两个 0 的语义;
//   ② `settleStipend` 的**接线**(纪律 ②⁷:纯函数守卫不覆盖接线)——用假件把 D-3
//      「关闭期间先推进水位再返回」做成行为用例;
//   ③ 「`VipTier` 键 ↔ PUT zod 档位键」逐键比对 —— 2026-08-06 那类「保存了却被剥掉」的缺陷
//      对档位对象此前**无守卫**(`test/loginAlert.test.ts` 只盖 withdrawal / loginAlert)。

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
const T = (config: unknown): Tenant => ({ id: 'T', config } as unknown as Tenant);
const $ = (d: number) => BigInt(d * 100);

// ── ① 纯层:四象限 × 两个 0 ────────────────────────────────────────────────

const th = (xp: number, dep: number) => ({ xpThresholdCents: $(xp), depositCents: $(dep) });

test('双门槛 · 四象限:任一满足即发,都不满足不发', () => {
  const t = th(100, 500);
  // 经验达、充值不达 → 发
  assert.equal(stipendGate({ thresholds: t, periodXpCents: $(100), periodDepositCents: 0n }).ok, true);
  // 充值达、经验不达 → 发
  assert.equal(stipendGate({ thresholds: t, periodXpCents: 0n, periodDepositCents: $(500) }).ok, true);
  // 都达 → 发
  assert.equal(stipendGate({ thresholds: t, periodXpCents: $(100), periodDepositCents: $(500) }).ok, true);
  // 都差一分 → 不发
  const miss = stipendGate({ thresholds: t, periodXpCents: $(100) - 1n, periodDepositCents: $(500) - 1n });
  assert.deepEqual(miss, { ok: false, xpOk: false, depOk: false });
});

test('双门槛 · 0 = 不启用(不是不限):那条门槛永远不算满足', () => {
  // 经验门槛 0、充值门槛 100:经验再多也不发,只看充值。
  const onlyDep = th(0, 100);
  assert.equal(stipendGate({ thresholds: onlyDep, periodXpCents: $(1_000_000), periodDepositCents: 0n }).ok, false,
    '经验门槛 0 被当成了「不限」—— 全站每个达档玩家每周白拿一笔');
  assert.equal(stipendGate({ thresholds: onlyDep, periodXpCents: 0n, periodDepositCents: $(100) }).ok, true);
  // 充值门槛 0、经验门槛 100:反过来同理。
  const onlyXp = th(100, 0);
  assert.equal(stipendGate({ thresholds: onlyXp, periodXpCents: 0n, periodDepositCents: $(1_000_000) }).ok, false);
  assert.equal(stipendGate({ thresholds: onlyXp, periodXpCents: $(100), periodDepositCents: 0n }).ok, true);
  // 两条都 0 → 恒不发,哪怕经验与充值都是天文数字。
  const none = stipendGate({ thresholds: th(0, 0), periodXpCents: $(1_000_000), periodDepositCents: $(1_000_000) });
  assert.deepEqual(none, { ok: false, xpOk: false, depOk: false }, '两条都 0 必须恒不发(等价于「该档无礼金」)');
  // 0 经验 / 0 充值的玩家对 0 门槛:`0 >= 0` 这条边界正是「0 = 不限」写法会漏的地方。
  assert.equal(stipendGate({ thresholds: th(0, 0), periodXpCents: 0n, periodDepositCents: 0n }).ok, false);
});

test('双门槛 · 档位取值:周/月各取各的两个门槛与金额', () => {
  const tiers = getVipTiers(T({ vip: { tiers: [
    { name: 'A', xpThresholdCents: 0, weeklyCents: 200, monthlyCents: 2800, weeklyXpThresholdCents: 20000, weeklyDepositCents: 5000, monthlyXpThresholdCents: 80000, monthlyDepositCents: 40000 },
  ] } }));
  assert.deepEqual(stipendThresholdsOf(tiers[0], 'weekly'), { xpThresholdCents: 20000n, depositCents: 5000n });
  assert.deepEqual(stipendThresholdsOf(tiers[0], 'monthly'), { xpThresholdCents: 80000n, depositCents: 40000n });
  assert.equal(stipendAmountOf(tiers[0], 'weekly'), 200n);
  assert.equal(stipendAmountOf(tiers[0], 'monthly'), 2800n);
});

// ── 默认表与开关(PO 裁定 D-1 / D-2 / 开关默认开)──────────────────────────

test('默认档位表:经验门槛沿用旧「活跃门槛」的数(D-1),充值门槛全 0(D-2)', () => {
  // 黄金 $200 / $800,铂金 $500 / $2000 —— 原活跃门槛的数原样当经验门槛。
  const gold = DEFAULT_VIP_TIERS[2];
  assert.equal(gold.name, '黄金 Gold');
  assert.equal(gold.weeklyXpThresholdCents, $(200));
  assert.equal(gold.monthlyXpThresholdCents, $(800));
  assert.equal(DEFAULT_VIP_TIERS[3].weeklyXpThresholdCents, $(500));
  assert.equal(DEFAULT_VIP_TIERS[3].monthlyXpThresholdCents, $(2_000));
  for (const t of DEFAULT_VIP_TIERS) {
    assert.equal(t.weeklyDepositCents, 0n, `${t.name} 的周充值门槛默认应为 0(D-2)`);
    assert.equal(t.monthlyDepositCents, 0n, `${t.name} 的月充值门槛默认应为 0(D-2)`);
  }
});

test('租户覆盖表:旧键 weeklyActiveCents 不读,新键缺失按 0', () => {
  const tiers = getVipTiers(T({ vip: { tiers: [{ name: 'X', xpThresholdCents: 0, weeklyActiveCents: 99999, monthlyActiveCents: 99999 }] } }));
  assert.equal(tiers[0].weeklyXpThresholdCents, 0n, '旧键被当成了新门槛');
  assert.equal(tiers[0].weeklyDepositCents, 0n);
  assert.equal(tiers[0].monthlyXpThresholdCents, 0n);
  assert.equal(tiers[0].monthlyDepositCents, 0n);
  assert.ok(!('weeklyActiveCents' in tiers[0]), '旧键还在解析结果里');
});

test('周/月礼金开关:未配 = 开;各自独立', () => {
  assert.equal(weeklyEnabled(T({})), true);
  assert.equal(monthlyEnabled(T({})), true);
  assert.equal(weeklyEnabled(T({ vip: {} })), true);
  assert.equal(weeklyEnabled(null), true);
  const t = T({ vip: { weeklyEnabled: false } });
  assert.equal(weeklyEnabled(t), false);
  assert.equal(monthlyEnabled(t), true, '关周礼金不许连带关月礼金');
  assert.equal(monthlyEnabled(T({ vip: { monthlyEnabled: false, weeklyEnabled: true } })), false);
  // 非布尔值(脏配置)按默认开处理,与 referralEnabled 同一形状。
  assert.equal(weeklyEnabled(T({ vip: { weeklyEnabled: 'no' } })), true);
});

// ── ② 接线:`settleStipend` 用假件跑真流程 ───────────────────────────────────

/** 一份可观察的假件:水位在内存里,用户/经验/充值按用例给,发放只记录不发钱。 */
function fakeDeps(a: {
  users: { id: string; vipLevel: number }[];
  xp?: Record<string, bigint>;
  dep?: Record<string, bigint>;
}) {
  const wm = new Map<string, string>();
  const grants: { userId: string; type: string; periodKey: string; amountCents: bigint }[] = [];
  const deps: StipendDeps = {
    readWatermark: async (k) => wm.get(k) ?? null,
    writeWatermark: async (k, v) => { wm.set(k, v); },
    periodXpByUser: async () => new Map(Object.entries(a.xp ?? {})),
    periodDepositByUser: async () => new Map(Object.entries(a.dep ?? {})),
    listUsers: async (_t, minLevel, cursor) => (cursor ? [] : a.users.filter((u) => u.vipLevel >= minLevel)),
    grant: async (_tenant, args) => { grants.push({ userId: args.userId, type: args.type, periodKey: args.periodKey, amountCents: args.amountCents }); return true; },
  };
  return { deps, wm, grants };
}

const MON = new Date('2026-07-13T06:00:00Z'); // 2026-07-13 是周一;租户 tz 默认 0
const NEXT_MON = new Date('2026-07-20T06:00:00Z');
const TUE = new Date('2026-07-14T06:00:00Z');
const tierRow = (o: Partial<Record<string, number>>) => ({
  name: 'V0', xpThresholdCents: 0, levelUpCents: 0, weeklyCents: 1000, monthlyCents: 0, birthdayCents: 0,
  weeklyXpThresholdCents: 0, weeklyDepositCents: 0, monthlyXpThresholdCents: 0, monthlyDepositCents: 0, dailyRebateCapCents: 0, ...o,
});
const vipTenant = (o: Record<string, unknown>, tier: Record<string, number>) => T({ vip: { enabled: true, tiers: [tierRow(tier)], ...o } });

test('D-3 · 关闭期间:结算日命中 → 先推进水位再返回;开回来**不补发**关闭期间的周期', async () => {
  const f = fakeDeps({ users: [{ id: 'u1', vipLevel: 0 }], xp: { u1: $(999) } });
  const off = vipTenant({ weeklyEnabled: false }, { weeklyXpThresholdCents: 100 });
  const on = vipTenant({ weeklyEnabled: true }, { weeklyXpThresholdCents: 100 });

  // 非结算日、开关关着:不推进水位(早返照旧)。
  assert.deepEqual(await settleStipend(off, 'weekly', TUE, failureNoter(), f.deps), { granted: 0 });
  assert.equal(f.wm.get('vip:weekly:T'), undefined, '非结算日不该动水位');

  // 结算日、开关关着:不发、不通知,**水位推进到今天**。
  assert.deepEqual(await settleStipend(off, 'weekly', MON, failureNoter(), f.deps), { granted: 0 });
  assert.equal(f.grants.length, 0, '关着还发了');
  assert.equal(f.wm.get('vip:weekly:T'), '2026-07-13', '关闭时水位没有推进 —— 开回来会一次性补发');

  // 同一天开关开回来:关闭期间那个周期 [07-06, 07-13) **不许补发**。
  // ⚠️ 这一条就是 D-3 的证伪点:把「先写水位再 return」改成「先 return」,这里会发出一笔。
  assert.deepEqual(await settleStipend(on, 'weekly', MON, failureNoter(), f.deps), { granted: 0 });
  assert.equal(f.grants.length, 0, '开回来把关闭期间的周期补发了(D-3 违反:水位写在 return 之后)');

  // 下一个结算日:正常发,周期键是上周一。
  assert.deepEqual(await settleStipend(on, 'weekly', NEXT_MON, failureNoter(), f.deps), { granted: 1 });
  assert.deepEqual(f.grants, [{ userId: 'u1', type: 'WEEKLY', periodKey: '2026-07-13', amountCents: 1000n }]);
  assert.equal(f.wm.get('vip:weekly:T'), '2026-07-20');
});

test('开关各自独立:关周礼金,月礼金照发;反之亦然', async () => {
  const DAY1 = new Date('2026-07-01T06:00:00Z'); // 月结算日默认 1 号
  const f = fakeDeps({ users: [{ id: 'u1', vipLevel: 0 }], xp: { u1: $(999) } });
  const t = T({ vip: { enabled: true, weeklyEnabled: false, tiers: [tierRow({ weeklyCents: 1000, monthlyCents: 2000, weeklyXpThresholdCents: 100, monthlyXpThresholdCents: 100 })] } });
  assert.deepEqual(await settleStipend(t, 'monthly', DAY1, failureNoter(), f.deps), { granted: 1 });
  assert.equal(f.grants[0].type, 'MONTHLY');
  const g = fakeDeps({ users: [{ id: 'u1', vipLevel: 0 }], xp: { u1: $(999) } });
  const t2 = T({ vip: { enabled: true, monthlyEnabled: false, tiers: [tierRow({ weeklyCents: 1000, monthlyCents: 2000, weeklyXpThresholdCents: 100, monthlyXpThresholdCents: 100 })] } });
  assert.deepEqual(await settleStipend(t2, 'weekly', MON, failureNoter(), g.deps), { granted: 1 });
  assert.equal(g.grants[0].type, 'WEEKLY');
  assert.deepEqual(await settleStipend(t2, 'monthly', DAY1, failureNoter(), g.deps), { granted: 0 });
});

test('接线 · 双门槛真的在 settleStipend 里生效:四象限 + 「0 = 不启用」逐人判', async () => {
  const f = fakeDeps({
    users: ['xpOnly', 'depOnly', 'both', 'neither', 'zeroZero'].map((id) => ({ id, vipLevel: 0 })),
    xp: { xpOnly: $(100), both: $(100), neither: $(99), zeroZero: 0n },
    dep: { depOnly: $(500), both: $(500), neither: $(499), zeroZero: 0n },
  });
  const t = vipTenant({}, { weeklyXpThresholdCents: 10000, weeklyDepositCents: 50000 });
  assert.deepEqual(await settleStipend(t, 'weekly', MON, failureNoter(), f.deps), { granted: 3 });
  assert.deepEqual(f.grants.map((g) => g.userId).sort(), ['both', 'depOnly', 'xpOnly']);

  // 经验门槛 0、充值门槛 100:经验再多也不发,只看充值(证伪点:改成「0 = 不限」这里会发 2 笔)。
  const g = fakeDeps({ users: [{ id: 'rich', vipLevel: 0 }, { id: 'payer', vipLevel: 0 }], xp: { rich: $(1_000_000) }, dep: { payer: $(100) } });
  const onlyDep = vipTenant({}, { weeklyXpThresholdCents: 0, weeklyDepositCents: 10000 });
  assert.deepEqual(await settleStipend(onlyDep, 'weekly', MON, failureNoter(), g.deps), { granted: 1 });
  assert.deepEqual(g.grants.map((x) => x.userId), ['payer']);

  // 两条都 0 → 恒不发;水位仍推进(这一档「有金额但恒不发」不是错误态,是运营配的)。
  const h = fakeDeps({ users: [{ id: 'rich', vipLevel: 0 }], xp: { rich: $(1_000_000) }, dep: { rich: $(1_000_000) } });
  assert.deepEqual(await settleStipend(vipTenant({}, {}), 'weekly', MON, failureNoter(), h.deps), { granted: 0 });
  assert.equal(h.grants.length, 0, '两条都 0 还发了 —— 0 被当成了不限');
  assert.equal(h.wm.get('vip:weekly:T'), '2026-07-13');
});

test('接线 · 金额 0 的档不发也不查;VIP 总开关关着走不到门槛判定(D-4)', async () => {
  const f = fakeDeps({ users: [{ id: 'u1', vipLevel: 0 }], xp: { u1: $(999) } });
  assert.deepEqual(await settleStipend(vipTenant({}, { weeklyCents: 0, weeklyXpThresholdCents: 1 }), 'weekly', MON, failureNoter(), f.deps), { granted: 0 });
  assert.equal(f.grants.length, 0);
  const off = T({ vip: { enabled: false, tiers: [tierRow({ weeklyXpThresholdCents: 1 })] } });
  assert.deepEqual(await settleStipend(off, 'weekly', MON, failureNoter(), f.deps), { granted: 0 });
  assert.equal(f.wm.get('vip:weekly:T'), undefined, 'VIP 总开关关着不该碰水位(现状维持,D-4)');
});

// ── ③ 结构守卫:VipTier 键 ↔ PUT zod 档位键 逐键比对 ────────────────────────

/** `interface VipTier { … }` 里的键(缩进两格的 `name:` / `name?:`)。 */
function vipTierKeys(): string[] {
  const src = read('src/lib/vipConfig.ts');
  const body = regionFrom(src, 'export interface VipTier {', '\n}', 'VipTier 键↔zod 守卫');
  return [...stripComments(body).matchAll(/^\s{2}(\w+)\s*[?:]/gm)].map((m) => m[1]);
}
/** PUT zod 里 `vip.tiers` 那个 `z.object({ … })` 声明的键。 */
function zodTierKeys(): string[] {
  const route = stripComments(read('src/app/api/admin/tenant/route.ts'));
  const vip = regionFrom(route, '  vip: z\n', '  rebate: z', 'VipTier 键↔zod 守卫(vip 块)');
  const tiers = regionFrom(vip, 'tiers: z\n', 'rewards: z\n', 'VipTier 键↔zod 守卫(tiers 块)');
  return [...tiers.matchAll(/^\s+(\w+)\s*:\s*z\./gm)].map((m) => m[1]);
}

test('**VipTier 的每个键都必须在 PUT zod 的档位对象里**(少一个 = 保存时被静默剥掉)', () => {
  const keys = vipTierKeys();
  // 前置断言防空转:锚点搬走时这里直接红,不会静默变成「零个键、逐条通过」。
  assert.ok(keys.length >= 8, `没解析出 VipTier 的键(只找到 ${keys.length} 个)—— 守卫在空转`);
  const zod = zodTierKeys();
  assert.ok(zod.length >= 8, `没解析出 zod 档位对象的键(只找到 ${zod.length} 个)—— 守卫在空转`);
  // `level` 是位置化的(读时按 XP 门槛重排、重编号),不进 zod —— 这是唯一的例外,写死在这儿。
  for (const k of keys) {
    if (k === 'level') continue;
    assert.ok(zod.includes(k), `VipTier.${k} 不在 PUT 的 zod 档位对象里 —— 运营在等级表里改了会被静默丢弃`);
  }
  // 三个新字段 + 一个旧字段各点名一次:合并成「至少有一个新键在」的话删掉其中一个照样绿。
  for (const k of ['weeklyXpThresholdCents', 'monthlyXpThresholdCents', 'weeklyDepositCents', 'monthlyDepositCents']) {
    assert.ok(zod.includes(k), `双门槛字段 ${k} 不在 zod 里`);
  }
});

test('**反方向:zod 档位对象里不许留 VipTier 没有的键**(旧字段留在 zod 里 = 一条没人读的旁路)', () => {
  const keys = new Set(vipTierKeys());
  for (const k of zodTierKeys()) {
    assert.ok(keys.has(k), `zod 里的 ${k} 在 VipTier 上已经不存在 —— 要么是作废的旧字段没删,要么是假配置面(收了没人读)`);
  }
  for (const dead of ['weeklyActiveCents', 'monthlyActiveCents']) {
    assert.ok(!zodTierKeys().includes(dead), `作废的 ${dead} 还在 zod 里`);
    assert.ok(!keys.has(dead), `作废的 ${dead} 还在 VipTier 上`);
  }
});

test('顶层开关进了 zod,且真的有人读(不是假配置面)', () => {
  const route = stripComments(read('src/app/api/admin/tenant/route.ts'));
  const vip = regionFrom(route, '  vip: z\n', '  rebate: z', '开关 zod');
  assert.match(vip, /\bweeklyEnabled\s*:\s*z\.boolean\(\)/, 'vip.weeklyEnabled 不在 zod 里 —— 后台开关保存后被剥掉');
  assert.match(vip, /\bmonthlyEnabled\s*:\s*z\.boolean\(\)/, 'vip.monthlyEnabled 不在 zod 里');
  // 消费方:结算函数里必须按档期各读各的开关。
  const settle = regionFrom(stripComments(read('src/lib/vipRewards.ts')), 'export async function settleStipend(', 'async function settleBirthday(', '开关消费方');
  assert.match(settle, /weeklyEnabled\(tenant\)/, 'settleStipend 没读周礼金开关');
  assert.match(settle, /monthlyEnabled\(tenant\)/, 'settleStipend 没读月礼金开关');
  // 后台表单要能改它。
  const form = stripComments(read('src/app/admin/vip/VipForm.tsx'));
  assert.match(form, /weeklyEnabled: weeklyOn, monthlyEnabled: monthlyOn/, '后台表单没把两个开关提交上去');
  assert.match(form, /<Switch checked=\{weeklyOn\}/, '后台没有周礼金开关的控件');
  assert.match(form, /<Switch checked=\{monthlyOn\}/, '后台没有月礼金开关的控件');
});

// ── 展示口径:同源 + 文案 ───────────────────────────────────────────────────

test('门槛说法只有一份,两端都念它:玩家 VIP 页 + 360 抽屉', () => {
  assert.equal(stipendGateText({ xpThresholdCents: 20000n, depositCents: 0n }), '经验满 200');
  assert.equal(stipendGateText({ xpThresholdCents: '0', depositCents: '10000' }), '充值满 $100.00');
  assert.equal(stipendGateText({ xpThresholdCents: 20000n, depositCents: 10000n }), '经验满 200 或 充值满 $100.00');
  assert.equal(stipendGateText({ xpThresholdCents: 0n, depositCents: 0n }), '不发放');
  // 玩家页的门槛说法经 `vipBenefitRows` 出(2026-09-05 收进纯层),页面自己不许再拼一句。
  const player = stripComments(read('src/app/(promo)/vip/VipCenter.tsx'));
  assert.match(player, /vipBenefitRows\(view\.stipend\)/, '玩家页没按租户开关取行清单');
  assert.doesNotMatch(player, /stipendGateText\(/, '玩家页又自己拼了一遍门槛说法 —— 那就会与 360 抽屉漂');
  const drawer = stripComments(read('src/app/admin/users/Profile360Drawer.tsx'));
  assert.match(drawer, /stipendGateText\(d\.vip\.stipendGate\.weekly\)/, '360 抽屉周礼金门槛没走共享说法');
  assert.match(drawer, /stipendGateText\(d\.vip\.stipendGate\.monthly\)/, '360 抽屉月礼金门槛没走共享说法');
  // 后台取数层的门槛值必须取自 vipCenterView 的 tiers(同一张表),不许自己再解析配置。
  const lib = stripComments(read('src/lib/adminPlayerRewards.ts'));
  assert.match(lib, /xpThresholdCents: tier\?\.weeklyXpThresholdCents \?\? 0n, depositCents: tier\?\.weeklyDepositCents \?\? 0n/, '360 取数层周门槛不是取自 tiers');
  assert.match(lib, /xpThresholdCents: tier\?\.monthlyXpThresholdCents \?\? 0n, depositCents: tier\?\.monthlyDepositCents \?\? 0n/, '360 取数层月门槛不是取自 tiers');
  assert.doesNotMatch(lib, /getVipTiers\(/, '360 取数层自己解析了档位表 —— 那就不是玩家看到的那份了');
});

test('改名:礼金类型中文名只有一份,且不再叫「俸禄」', () => {
  assert.equal(REWARD_LABEL.WEEKLY, '周礼金');
  assert.equal(REWARD_LABEL.MONTHLY, '月礼金');
  // 两份曾经各自维护的表都改成引用纯层那一份。
  const rewards = stripComments(read('src/lib/vipRewards.ts'));
  assert.match(rewards, /const LABEL = REWARD_LABEL;/, 'vipRewards 又自己维护了一份 LABEL');
  assert.doesNotMatch(rewards, /WEEKLY: '周/, 'vipRewards 里还有一份字面量标签表');
  const reports = stripComments(read('src/lib/tenantReports.ts'));
  assert.match(reports, /const VIP_REWARD_LABEL = REWARD_LABEL;/, 'tenantReports 又自己维护了一份标签表');
  assert.doesNotMatch(reports, /WEEKLY: '周/, 'tenantReports 里还有一份字面量标签表');
  // 运营/玩家可见的运行时文案里不许再出现「俸禄」(注释与勘误留痕另计)。
  // 扫描面是**整个 src/**,不是一张手写名单:第一版列了 12 个文件,漏掉的
  // `rewardScopes.ts` 那句 hint 被预算配置页渲染成每行下面的灰字,运营天天看着,
  // 守卫全绿(2026-09-05 实撞)。名单式判据每加一处运营文案都要有人记得回来补一行,
  // 而漏掉的形态正是「改名做完了,还有一处在用旧名」。
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/);
  assert.ok(files.length >= 200, `扫描面塌了:只找到 ${files.length} 个源码文件`);
  assert.ok(files.includes('src/lib/rewardScopes.ts'), '扫描面里没有 rewardScopes.ts —— 那正是第一版漏掉的那份');
  for (const f of files) {
    const code = stripComments(read(f)).split('\n').filter((l) => !/勘误/.test(l)).join('\n');
    assert.doesNotMatch(code, /俸禄/, `${f} 的运行时文案里还有「俸禄」`);
  }
});


// ══ 租户关掉那一档时,玩家端整块不展示(2026-09-05 用户实机指出)══════════════
// 原来的做法是「行照画、规则里补一句『暂停发放中』」—— 玩家看不懂一个挂在那儿却永远不发的
// 档位。现在是**整块消失**:金额行 + 门槛行 + 等级卡那张小卡片 + 规则那一条,一起没有。
// 判定在纯层,下面全是行为断言(喂开关进去看出来几行),不 grep 源码。

const KEYS = (sw: { weeklyEnabled: boolean; monthlyEnabled: boolean }) => vipBenefitRows(sw).map((r) => r.key);
const BOTH = { weeklyEnabled: true, monthlyEnabled: true };

test('福利总览 · 两档都开:八行,金额行与门槛行成对且门槛紧跟在金额后面', () => {
  assert.deepEqual(KEYS(BOTH), [
    'xpThresholdCents', 'levelUpCents',
    'weeklyCents', 'weeklyGate', 'monthlyCents', 'monthlyGate',
    'birthdayCents', 'dailyRebateCapCents',
  ]);
  const rows = vipBenefitRows(BOTH);
  assert.equal(rows.find((r) => r.key === 'weeklyGate')!.label, '周礼金门槛');
  assert.equal(rows.find((r) => r.key === 'monthlyCents')!.label, '月礼金');
});

test('福利总览 · 关掉周礼金:金额行与门槛行**一起**消失,月礼金不受影响', () => {
  const k = KEYS({ weeklyEnabled: false, monthlyEnabled: true });
  assert.ok(!k.includes('weeklyCents'), '关了周礼金,金额行还在');
  assert.ok(!k.includes('weeklyGate'), '关了周礼金,门槛行还在 —— 只藏一半比不藏更怪');
  assert.ok(k.includes('monthlyCents') && k.includes('monthlyGate'), '关周礼金连带把月礼金也藏了');
  // 反过来同理,两个开关各自独立。
  const m = KEYS({ weeklyEnabled: true, monthlyEnabled: false });
  assert.ok(!m.includes('monthlyCents') && !m.includes('monthlyGate'));
  assert.ok(m.includes('weeklyCents') && m.includes('weeklyGate'));
});

test('福利总览 · 两档都关:只剩四行,一个「周/月礼金」字样都不许出现', () => {
  const rows = vipBenefitRows({ weeklyEnabled: false, monthlyEnabled: false });
  assert.deepEqual(rows.map((r) => r.key), ['xpThresholdCents', 'levelUpCents', 'birthdayCents', 'dailyRebateCapCents']);
  for (const r of rows) {
    assert.doesNotMatch(r.label, /周礼金|月礼金/, `两档都关,还留着「${r.label}」这一行`);
  }
});

test('等级卡小卡片 = 福利总览清单的子集,关掉的那档在这里也没有', () => {
  // 子集关系是**结构事实**:小卡片按 key 从同一份清单里挑,挑不到就没有那张卡。
  const all = KEYS(BOTH);
  for (const k of VIP_HEADLINE_KEYS) {
    assert.ok(all.includes(k), `小卡片的 ${k} 不在福利总览清单里 —— 两处各列了一份`);
  }
  const tilesWhenWeeklyOff = KEYS({ weeklyEnabled: false, monthlyEnabled: true }).filter((k) => VIP_HEADLINE_KEYS.includes(k));
  assert.ok(!tilesWhenWeeklyOff.includes('weeklyCents'),
    '关了周礼金,等级卡上那张「周礼金 $0.00」的卡片还在 —— 表里藏了、卡片没藏');
  assert.deepEqual(tilesWhenWeeklyOff, ['levelUpCents', 'birthdayCents', 'dailyRebateCapCents']);
});

test('规则说明 · 关掉的那档不许还被提起;两档都关整条不渲染', () => {
  const days = { weeklyStipendDay: 3, monthlyStipendDay: 15 };
  const both = stipendRuleLine({ ...BOTH, ...days })!;
  assert.equal(both.label, '周/月礼金');
  assert.match(both.text, /周礼金每周三结算上周期/);
  assert.match(both.text, /月礼金每月 15 日结算上周期/);
  assert.match(both.text, /经验或到账充值满足任一门槛即发/);

  const wkOnly = stipendRuleLine({ weeklyEnabled: true, monthlyEnabled: false, ...days })!;
  assert.equal(wkOnly.label, '周礼金');
  assert.doesNotMatch(wkOnly.text, /月礼金/, '月礼金关了,规则里还在说它');
  assert.doesNotMatch(wkOnly.text, /暂停/, '不许再写「暂停发放中」—— 现在是整块不展示,写了玩家会去找一个看不到的档');

  const moOnly = stipendRuleLine({ weeklyEnabled: false, monthlyEnabled: true, ...days })!;
  assert.equal(moOnly.label, '月礼金');
  assert.doesNotMatch(moOnly.text, /周礼金/);

  assert.equal(stipendRuleLine({ weeklyEnabled: false, monthlyEnabled: false, ...days }), null,
    '两档都关,规则说明里那一条必须整条消失');
});

test('接线 · 玩家页三个落点都吃同一份清单,页面里不许再硬写周/月礼金那几行', () => {
  const player = stripComments(read('src/app/(promo)/vip/VipCenter.tsx'));
  assert.match(player, /vipBenefitRows\(view\.stipend\)\s*\n?\s*\.filter\(\(r\) => VIP_HEADLINE_KEYS\.includes\(r\.key\)\)/,
    '等级卡小卡片没有从同一份清单里挑 —— 那它就不会跟着开关消失');
  assert.match(player, /const rows = vipBenefitRows\(view\.stipend\);/, '福利总览没按开关取行清单');
  assert.match(player, /const rule = stipendRuleLine\(view\.stipend\);/, '规则说明那一条没走纯层');
  assert.match(player, /\{rule && <li>/, '规则那一条不是条件渲染 —— 两档都关时会渲染出一个空的 li');
  // 页面里不许再出现写死的行标签(否则删掉纯层那两行照样能显示出来)。
  for (const dead of ["label: '周礼金'", "label: '月礼金'", "label: '周礼金门槛'", "label: '月礼金门槛'"]) {
    assert.ok(!player.includes(dead), `玩家页里还硬写着 ${dead} —— 清单已经收进纯层了`);
  }
});

test('反方向 · 后台 360 抽屉**不许**跟着藏:客服要答「我的周礼金怎么没了」', () => {
  // 玩家端藏起来是产品决定;客服那一侧藏起来就答不出话了,所以抽屉照旧两档都显示、
  // 并写明「本站已暂停」。这条与上面几条是相反方向,少了它「一起藏掉」会全绿。
  const drawer = stripComments(read('src/app/admin/users/Profile360Drawer.tsx'));
  assert.match(drawer, /stipendGateText\(d\.vip\.stipendGate\.weekly\)/, '360 抽屉不再显示周礼金门槛');
  assert.match(drawer, /stipendGateText\(d\.vip\.stipendGate\.monthly\)/, '360 抽屉不再显示月礼金门槛');
  assert.match(drawer, /本站已暂停周礼金/, '360 抽屉没说清这一档是被租户关了');
  assert.match(drawer, /本站已暂停月礼金/, '360 抽屉没说清这一档是被租户关了');
  assert.ok(!drawer.includes('vipBenefitRows'), '360 抽屉用了玩家端那份按开关过滤的清单 —— 关掉之后客服也看不见了');
});

test('电脑等级行 · 权益格与说明走同一份清单(按开关取),手机手风琴同一份说明', () => {
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 9 条):这里原来钉「福利总览」横表的首列 nowrap
  // (2026-09-05 用户实机:长门槛文案把首列压成一字一行)。电脑端照原型把横表换成了可展开的等级行
  // (`DesktopTierLadder`),横表与它的首列都不存在了(守卫退休条款 ①)。承重的那半改钉:
  // 等级行的格子来自按开关算的清单 · 说明与手机手风琴同一个函数(门槛说法不在页面里另拼)。
  const player = stripComments(read('src/app/(promo)/vip/VipCenter.tsx'));
  const ladder = regionFrom(player, 'function DesktopTierLadder(', 'function DesktopMyBonus(', '电脑等级行');
  assert.match(ladder, /const rows = vipBenefitRows\(view\.stipend\);/, '电脑等级行没按开关取清单');
  assert.match(ladder, /const notes = tierPerkNotes\(tier, view, rows\);/, '电脑等级行的说明不是与手机同一份');
  const mobile = regionFrom(player, 'function MobileTierPerks(', 'function Shell(', '手机权益格');
  assert.match(mobile, /const notes = tierPerkNotes\(tier, view, rows\);/, '手机手风琴的说明不是与电脑同一份');
  // 说明函数 2026-12-24(v2-features T05)搬到纯模块,旧页与 /v2/vip 共用
  assert.match(stripComments(read('src/lib/vipTierView.ts')), /weeklyCents: rowOf\('weeklyGate'\)\?\.value\(tier\)/, '周礼金那一格的说明没取纯层门槛说法');
});

test('玩家 VIP 页源码里不许出现「周礼金 / 月礼金」字面量 —— 两档都关时页面上一个字都不许剩', () => {
  // 2026-09-06 实机当场抓到:表、卡片、规则三处都藏干净了,而**页头副标题**还写着
  // 「返水与周/月礼金自动到账」—— 两档都关的站点等于在页头承诺一个页面上根本没有的东西。
  // 副标题在**登录前也渲染**(page.tsx),那一侧拿不到租户开关,所以不做条件化,
  // 直接改成不点名档位的说法。判据因此可以很硬:**这两个词只许从纯层出来**。
  for (const f of ['src/app/(promo)/vip/VipCenter.tsx', 'src/app/(promo)/vip/page.tsx']) {
    const src = stripComments(read(f));
    assert.doesNotMatch(src, /周礼金|月礼金/,
      `${f} 里硬写着「周礼金/月礼金」—— 租户把那一档关掉之后,这几个字还会留在玩家页上`);
  }
  // 反面:这两个词必须**确实**由纯层供给,否则上一条可以靠「整页都不提」空过。
  assert.ok(vipBenefitRows(BOTH).some((r) => r.label === '周礼金'), '纯层清单里没有周礼金 —— 上一条守卫成了空转');
  assert.ok(vipBenefitRows(BOTH).some((r) => r.label === '月礼金'));
});

// ══ 门槛列允许换行,但只在条件之间折(2026-09-06 PO 实机指出:不换行把表撑太宽)══════

test('门槛逐条:启用几条给几条,都没启用给空数组', () => {
  assert.deepEqual(stipendGateParts({ xpThresholdCents: 20000n, depositCents: 10000n }), ['经验满 200', '充值满 $100.00']);
  assert.deepEqual(stipendGateParts({ xpThresholdCents: 20000n, depositCents: 0n }), ['经验满 200']);
  assert.deepEqual(stipendGateParts({ xpThresholdCents: '0', depositCents: '10000' }), ['充值满 $100.00']);
  assert.deepEqual(stipendGateParts({ xpThresholdCents: 0n, depositCents: 0n }), []);
});

test('**逐条形态与句子形态必须由同一份数组派生**(各拼一遍 = 两个页面说法不一样)', () => {
  // 表格逐块换行用 parts,360 抽屉那句用 text。不变式:parts.join(连接词) === text;
  // 空数组时 text 是「不发放」。四象限逐个核 —— 这条一红,说明两个形态开始漂了。
  for (const g of [
    { xpThresholdCents: 20000n, depositCents: 10000n },
    { xpThresholdCents: 20000n, depositCents: 0n },
    { xpThresholdCents: 0n, depositCents: 10000n },
    { xpThresholdCents: 0n, depositCents: 0n },
  ]) {
    const parts = stipendGateParts(g);
    const text = stipendGateText(g);
    assert.equal(parts.length === 0 ? '不发放' : parts.join(GATE_JOIN), text,
      `逐条与整句对不上:${JSON.stringify(parts)} vs ${text}`);
  }
  assert.equal(GATE_JOIN.trim(), '或', '连接词变了,表格里逐块之间那个字也要跟着变');
});

test('接线 · 只有门槛那两行带 parts,别的行不带(否则短金额格会乱折)', () => {
  const rows = vipBenefitRows(BOTH);
  const withParts = rows.filter((r) => r.parts).map((r) => r.key);
  assert.deepEqual(withParts, ['weeklyGate', 'monthlyGate'],
    '带 parts 的行不是恰好那两个门槛行 —— 多了会让金额格乱折,少了整表又被撑宽');
  // parts 真的接到那一档的字段上(不是两行拿了同一个门槛)。
  const t = { xpThresholdCents: 0n, levelUpCents: 0n, weeklyCents: 0n, monthlyCents: 0n, birthdayCents: 0n,
    weeklyXpThresholdCents: 20000n, weeklyDepositCents: 0n,
    monthlyXpThresholdCents: 0n, monthlyDepositCents: 55500n, dailyRebateCapCents: 0n };
  assert.deepEqual(rows.find((r) => r.key === 'weeklyGate')!.parts!(t), ['经验满 200']);
  assert.deepEqual(rows.find((r) => r.key === 'monthlyGate')!.parts!(t), ['充值满 $555.00']);
});

test('接线 · 门槛说明挂在周/月礼金那一格下面(电脑等级行),两档都没启用落「不发放」', () => {
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 9 条):原来钉「福利总览」横表里的 `GateCell`
  // (门槛格逐条换行)。横表照原型换成电脑等级行,`GateCell` 随之删除;门槛现在是格子下面的**一句话**,
  // 取纯层 `stipendGateText`(逐条 / 整句同源那条不变式由上面的纯层断言钉着)。改钉:那句话真的渲染进格子。
  const player = stripComments(read('src/app/(promo)/vip/VipCenter.tsx'));
  const ladder = regionFrom(player, 'function DesktopTierLadder(', 'function DesktopMyBonus(', '电脑等级行');
  assert.match(ladder, /\{notes\[r\.key\]\}/, '电脑等级行的格子里没有渲染说明 —— 周/月礼金的门槛玩家看不到');
  const t = { xpThresholdCents: 0n, levelUpCents: 0n, weeklyCents: 0n, monthlyCents: 0n, birthdayCents: 0n,
    weeklyXpThresholdCents: 0n, weeklyDepositCents: 0n, monthlyXpThresholdCents: 0n, monthlyDepositCents: 0n, dailyRebateCapCents: 0n };
  assert.equal(vipBenefitRows(BOTH).find((r) => r.key === 'weeklyGate')!.value(t), '不发放', '两条门槛都没启用时说明没落「不发放」');
});

// ══ 后台等级表:经验列不带 $,金额列带 $(2026-09-06 PO 实机指出)══════════════
// 经验是「加权打码额折算出来的点数」,和美元只是恰好同一个刻度。挂上 $ 会让运营
// 把它当成一个美元额度去配。玩家端那一侧本来就是裸数字(`xpDisplay`)。

/** 从 VipForm 的列定义里解析出 [列名, 用的哪个渲染器]。 */
function vipFormColumns(): { title: string; render: string }[] {
  const src = stripComments(read('src/app/admin/vip/VipForm.tsx'));
  const cols = regionFrom(src, 'const cols: ColumnsType<TierRow> = [', '\n  ];', '后台等级表列定义');
  const out: { title: string; render: string }[] = [];
  for (const line of cols.split('\n')) {
    const t = line.match(/title: (?:head\('([^']+)'|'([^']+)')/);
    const r = line.match(/render: \(_, r\) => (\w+)\(/);
    if (t && r) out.push({ title: t[1] ?? t[2], render: r[1] });
  }
  return out;
}

test('后台等级表 · 经验三列不许带美元号,金额列必须带', () => {
  const cols = vipFormColumns();
  assert.ok(cols.length >= 8, `没解析出等级表的列(只找到 ${cols.length} 个)—— 守卫在空转`);

  // 渲染器本身:金额那个带 $,经验那个不带。改错任一个,下面的逐列断言就失去意义。
  const src = stripComments(read('src/app/admin/vip/VipForm.tsx'));
  assert.match(src, /const money = \(row: TierRow, key: keyof TierRow, w = 96\) => cell\(row, key, w, '\$'\);/,
    '金额渲染器不再带 $');
  assert.match(src, /const expv = \(row: TierRow, key: keyof TierRow, w = 110\) => cell\(row, key, w\);/,
    '经验渲染器带上了 prefix —— 那正是这条要消灭的东西');

  // 三列**各钉一条**(合并成 every 的话,删掉其中一列照样绿,纪律 ②⁷)。
  for (const title of ['XP门槛', '周经验门槛', '月经验门槛']) {
    const c = cols.find((x) => x.title === title);
    assert.ok(c, `等级表里找不到「${title}」列 —— 守卫失去目标`);
    assert.equal(c.render, 'expv', `「${title}」用的是金额渲染器,会挂一个美元号 —— 它是经验点不是钱`);
  }
  // 反方向:金额列不许被顺手一起改掉(那会让运营看不出这几列是美元)。
  // ⚠️ 「日返上限」2026-09-07(战役 T04 / PRD D-10)已从这张表摘走 —— 见下面单独那一条,
  //    它同时钉住「列没了」和「数据仍然透传」两半。
  for (const title of ['升级礼金', '周礼金', '月礼金', '生日礼金', '周充值门槛', '月充值门槛']) {
    const c = cols.find((x) => x.title === title);
    assert.ok(c, `等级表里找不到「${title}」列`);
    assert.equal(c.render, 'money', `「${title}」是美元金额,少了 $ 运营会当成别的单位`);
  }
  // 结构兜底:**将来新加**的经验类列也不许用金额渲染器(名单式判据挡不住下一列)。
  for (const c of cols) {
    if (/经验|XP/.test(c.title)) {
      assert.equal(c.render, 'expv', `新增的「${c.title}」看名字是经验类,却用了金额渲染器`);
    }
  }
});

// ══ 返水最低领取金额:从 VIP 页搬到游戏返水规则页(2026-09-07 PO 定)══════════
// 归类理由:它**没有会员维度**(不分等级、不分分组),是整站一个值;而 VIP 页
// 「结算配置」里另外三个(周/月礼金结算日、生日资格天数)都是四件套礼金的属性。
//
// 这一批里**最承重的是「VIP 页不许再提交这个键」**:控件挪走而提交体没跟着挪的话,
// 运营在返水页配好、再去 VIP 页点一次保存,就会被 VIP 页加载时的旧值盖回去 ——
// 两个页面都显示「已保存」,而值在悄悄打架。

const VIPFORM = 'src/app/admin/vip/VipForm.tsx';
// 2026-09-07(战役 T04):返水那一页从 `game-plane` 换成了新的「返水规则」页,
// 领取门槛这个控件跟着搬。旧页当时叫「打码与经验」(此名 2026-09-07 随 T09 已退役,现名「经验比例」),
// 而 T09 同时把它**从旧页彻底移除**——此前两页各有一个入口,会互相盖值。
const PLANEFORM = 'src/app/admin/rebate-rules/RebateRulesClient.tsx';

test('返水领取门槛 · 控件在返水规则页,且真的读写那一格', () => {
  const plane = stripComments(read(PLANEFORM));
  assert.match(plane, /返水最低领取金额/, `${PLANEFORM} 没有这个控件`);
  // 读:首屏由服务端直出(`page.tsx` 传 initialClaimMinCents),这里播种成 state。
  assert.match(plane, /useState\(centsToUsd\(initialClaimMinCents\)\)/,
    '返水页没有把已配的值读出来 —— 打开会永远显示默认值,一保存就把真值改掉');
  // 写:必须走 config.vip 那一格(键**故意不搬**,搬键要迁移存量租户的配置)。
  assert.match(plane, /vip: \{ rebateClaimMinCents: usdToCents\(claimMin\) \}/,
    '返水页没把值提交上去(或没走 config.vip 那一格)—— 界面点得动、存不进去');
});

test('**VIP 页不许再提交这个键**(控件挪走而提交体留着 = 保存 VIP 页会盖回旧值)', () => {
  const vip = stripComments(read(VIPFORM));
  assert.ok(!vip.includes('rebateClaimMinCents'),
    `${VIPFORM} 的提交体里还带着 rebateClaimMinCents —— 在返水页配好之后,只要有人在 VIP 页点一次保存就会被盖回去`);
  assert.ok(!vip.includes('claimMin'), `${VIPFORM} 里还留着 claimMin 的 state 或控件`);
});

test('VIP 页留一句只读指路,但不许是第二个可编辑入口', () => {
  const vip = stripComments(read(VIPFORM));
  assert.match(vip, /找<b>返水最低领取金额<\/b>/, 'VIP 页没有指路 —— 运营会在原地找不到,以为功能没了');
  assert.match(vip, /返水规则/, '指路没说清去哪一页');
  // 指路必须是纯文本:出现输入控件就说明又变成了一个入口。
  const region = regionFrom(vip, '找<b>返水最低领取金额</b>', '</Paragraph>', '返水门槛指路');
  assert.ok(!/<InputNumber|<Switch|<Select/.test(region), 'VIP 页那句指路里放了控件 —— 那就是两个入口各配一半');
});

test('两页各自的存储面不许再重叠(除了这一格,VIP 页仍只写 config.vip)', () => {
  // 返水页现在**破例**写 config.vip 的一个键。判据:破例只有这一个键,
  // 不许顺手把等级表之类也从返水页写进去(那才是真的两页共写)。
  const plane = stripComments(read(PLANEFORM));
  const body = regionFrom(plane, 'body: JSON.stringify({ rebate,', '});', '返水页提交体');
  const vipKeys = [...body.matchAll(/vip: \{ (\w+):/g)].map((m) => m[1]);
  assert.deepEqual(vipKeys, ['rebateClaimMinCents'],
    `返水页往 config.vip 里写的键应当只有 rebateClaimMinCents,实际:${vipKeys.join(' · ')}`);
  for (const dead of ['tiers:', 'weeklyStipendDay', 'monthlyStipendDay', 'birthdayMinSetDays', 'weeklyEnabled', 'monthlyEnabled']) {
    assert.ok(!body.includes(dead), `返水页的提交体里出现了 ${dead} —— 那是 VIP 页的格子`);
  }
});

// ══ 日返上限:列从 VIP 等级表摘走,**但数据仍然透传**(2026-09-07 战役 T04 / PRD D-10)══
//
// 存储搬去了 `config.rebate.dailyCapByLevel`,编辑入口搬去了「返水规则」页页脚。
// 这里钉的是**两半**,少任一半都会出事,而且方向完全不同:
//  ① 列真的没了 —— 留着就是两个页面都能改同一个数,后保存的那一页把前一页盖回去;
//  ② `vip.tiers[].dailyRebateCapCents` **仍然被这张表原样读进来、原样写回去** ——
//     接口对 `vip` 是浅合并而 `tiers` 是整块替换,表单少带这一格,运营在 VIP 页
//     改一下周礼金并保存,那一列就被静默清空。而它是**物化脚本(战役 T06)唯一的
//     取值源**(PRD §3.8 3b),清空之后物化复制不出任何东西,而 PRD §7 的硬闸要求
//     日封顶差异为零才许切换。页面不报错,只有物化那天才发现。
//     这与 T05「摘编辑面、不摘数据」是同一条。

test('日返上限 ① VIP 等级表里不许再有那一列(否则两页各改一半,互相盖)', () => {
  const cols = vipFormColumns();
  assert.ok(cols.length >= 8, `没解析出等级表的列(只找到 ${cols.length} 个)—— 守卫在空转`);
  assert.equal(cols.find((c) => c.title === '日返上限'), undefined,
    'VIP 等级表里又出现「日返上限」列 —— 它现在归「返水规则」页,两个入口会互相覆盖');
  const vip = stripComments(read(VIPFORM));
  assert.ok(!vip.includes('TIP_CAP'), 'VIP 页还留着日返上限的表头 tooltip —— 说明那一列没摘干净');
});

test('日返上限 ② 但那一格数据仍然读进来、写回去(物化脚本唯一的取值源)', () => {
  const vip = stripComments(read(VIPFORM));
  // 读:从 config 的 tiers 里取出来放进行状态。
  assert.match(vip, /dailyCap: c2d\(r\.dailyRebateCapCents\)/,
    'VIP 页不再把 dailyRebateCapCents 读进来 —— 下一次保存就会把它写成 0');
  // 写:提交体里原样带回去。**这一条是承重的那半。**
  assert.match(vip, /dailyRebateCapCents: d2c\(r\.dailyCap\)/,
    'VIP 页的提交体丢了 dailyRebateCapCents —— 运营在这一页保存一次,物化脚本的取值源就没了');
});

test('日返上限 ③ 编辑入口在返水规则页,且读的是「真正生效的那个数」', () => {
  const plane = stripComments(read(PLANEFORM));
  assert.match(plane, /日返上限/, '返水规则页没有日返上限这一节 —— 摘走了却没有新落点,运营改不了');
  // 回显必须经 `capFormFromBlock`(它内部走 `dailyCapCentsFor`,含平台默认回退)。
  // 直接读 config 那一格的话,没配过的租户会显示 0,而 0 在这里的含义是「不限」——
  // 运营看到「不限」,而引擎实际按平台默认截断,页面与引擎两个数。
  assert.match(plane, /capFormFromBlock\(initialRebate, levelNums\)/,
    '返水页的日封顶初值没走 capFormFromBlock —— 没配过的档位会显示成「不限」,而引擎并不是');
  assert.match(plane, /dailyCapByLevel: capFormToConfig\(caps\)/,
    '返水页没把日封顶提交上去 —— 界面点得动、存不进去');
});
