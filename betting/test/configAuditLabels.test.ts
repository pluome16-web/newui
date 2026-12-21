import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { diffTenantConfig, moneyGateOf, plainLabelOf, RISK_LEAF_PATHS, summarizeChanges } from '../src/lib/configAudit';
import { renderAuditDetail } from '../src/lib/auditDetailSpec';
import { buildPlatformConfigAudit, platformConfigView } from '../src/lib/platformConfigAudit';

// TW1(战役「风控与审计整改」,走查 #4):审计详情「修改租户设置」里英文键名夹在中文句子里 ——
// `bigWinMultiplier 未设 → 60;brandName 甲站 → 甲站`。原因:标签表里只有资金闸与两条开关关闭记录,
// **别的配置键没有中文名,回落成原始路径**。这里按「同一条保存路径 zod 声明的每个键」逐个核有没有名字(数同类)。
//
// 判据是**行为**:喂路径进 `diffTenantConfig`,看产出的 `label`;不 grep 标签表的文本。
// 回落(没登记的路径 → 原始路径)的格式保持现状,另有一条钉着(不许把英文键当「已翻译」)。

const ROOT = join(__dirname, '..');
const ROUTE = readFileSync(join(ROOT, 'src/app/api/admin/tenant/route.ts'), 'utf8');

/** 路径此刻的中文名:资金闸 ∪ 风控叶子(都在 GATES)∪ 非闸标签表 ∪ 动态前缀。 */
const labelOf = (path: string): string => {
  const parts = path.split('.');
  const nested: Record<string, unknown> = {};
  let cur = nested;
  parts.slice(0, -1).forEach((p) => { cur[p] = {}; cur = cur[p] as Record<string, unknown>; });
  cur[parts[parts.length - 1]] = 1;
  return diffTenantConfig({}, nested)[0].label;
};
const HAS_CJK = /[一-鿿]/;

/**
 * **保存路径 zod 的每个键 → 它落进配置的叶子路径(取代表)**。
 * 键集合与源码里的 `const schema = z.object({…})` 逐个对:源码里多一个键、这里没有 → 红并点名(新键必须先想清它落在哪、叫什么);
 * 这里多一个源码里没有的 → 红(死键)。`name` / `defaultCurrency` 是租户表的标量列,不进配置,所以是空数组。
 */
const BODY_KEY_TO_CONFIG: Record<string, string[]> = {
  name: [], defaultCurrency: [],
  brandName: ['brandName'],
  bigWinMultiplier: ['bigWinMultiplier'],
  depositMinUsd: ['deposit.minUsd'],
  depositManualCreditMaxUsd: ['deposit.manualCreditMaxUsd'],
  reconReviewThresholdUsd: ['recon.reviewThresholdUsd'],
  referralRateLevels: ['loyalty.referralRateLevels'],
  referralRateByCategory: ['loyalty.referralRateByCategory.slots'],
  referralRateByVenue: ['loyalty.referralRateByVenue.cg-slot'],
  referralMinDepositCents: ['loyalty.referralMinDepositCents'],
  referralMinTurnoverCents: ['loyalty.referralMinTurnoverCents'],
  referralMinClaimCents: ['loyalty.referralMinClaimCents'],
  referralEnabled: ['loyalty.referralEnabled'],
  referralMilestoneExpiryDays: ['loyalty.referralMilestoneExpiryDays'],
  referralLifetimeCapCents: ['loyalty.referralLifetimeCapCents'],
  referralDailyCapCents: ['loyalty.referralDailyCapCents'],
  referralMilestoneWagering: ['loyalty.referralMilestoneWagering'],
  referralMilestones: ['loyalty.referralMilestones'],
  checkinSchedule: ['checkinSchedule'],
  checkinEnabled: ['checkinEnabled'],
  minigames: ['minigames.luckywheel', 'minigames.chohan'],
  playerUiV2: ['playerUiV2'],
  risk: RISK_LEAF_PATHS as string[],
  withdrawal: [
    'withdrawal.autoApprove', 'withdrawal.requirePaymentPassword', 'withdrawal.minUsd', 'withdrawal.maxUsd', 'withdrawal.feePercent',
    'withdrawal.feeFixedUsd', 'withdrawal.dailyMaxUsd', 'withdrawal.dailyMaxCount', 'withdrawal.cryptoAutoApproveMaxUsd',
    'withdrawal.whitelistOnly', 'withdrawal.addressCooldownHours', 'withdrawal.resetCooldownHours',
  ],
  loginAlert: ['loginAlert.enabled', 'loginAlert.maxPerDay', 'loginAlert.knownWindowDays', 'loginAlert.retentionDays'],
  vipTiers: ['loyalty.vipTiers'],
  vip: [
    'vip.enabled', 'vip.tiers', 'vip.weeklyStipendDay', 'vip.monthlyStipendDay', 'vip.weeklyEnabled', 'vip.monthlyEnabled',
    'vip.birthdayMinSetDays', 'vip.rebateClaimMinCents',
    ...['levelUp', 'weekly', 'monthly', 'birthday'].flatMap((k) => [`vip.rewards.${k}.wagerX`, `vip.rewards.${k}.expiryDays`]),
  ],
  rebate: [
    'rebate.enabled', 'rebate.mode', 'rebate.matrix.cg-slot.1', 'rebate.tiers.cg-slot', 'rebate.settleMode.cg-slot',
    'rebate.dailyCapByLevel', 'rebate.excluded', 'rebate.venueMarginBps.cg-slot',
  ],
  gameLimits: ['gameLimits.maxBetCents', 'gameLimits.maxPayoutCents'],
  adjustLimits: ['adjustLimits.maxPerTxCents'],
  providerLimits: [
    'providerLimits.elitehubz.unanchoredMaxPerTxCents', 'providerLimits.elitehubz.unanchoredMaxPerDayCents',
    'providerLimits.elitehubz.negativeBalanceThresholdCents',
  ],
};

/** 源码里 `const schema = z.object({` 的顶层键(两格缩进的 `key:`)。 */
function schemaTopKeys(src: string): string[] {
  const start = src.indexOf('const schema = z.object({');
  assert.ok(start >= 0, '没找到租户设置保存路径的 zod 声明');
  const end = src.indexOf('\n});', start);
  assert.ok(end > start, '没找到 zod 声明的结尾');
  return [...src.slice(start, end).matchAll(/^ {2}([A-Za-z]\w*):/gm)].map((m) => m[1]);
}

test('① 保存路径 zod 的每个键都登记了「落进配置的哪条路径」(新键而没登记 → 点名;死键 → 点名)', () => {
  const keys = schemaTopKeys(ROUTE);
  assert.ok(keys.length >= 30, `只解析出 ${keys.length} 个顶层键,解析可能失效`);
  for (const k of keys) assert.ok(k in BODY_KEY_TO_CONFIG, `保存路径新增了字段 ${k},而这里没登记它的中文名(会在审计里显示成英文键)`);
  for (const k of Object.keys(BODY_KEY_TO_CONFIG)) assert.ok(keys.includes(k), `登记了保存路径里没有的字段 ${k}(死键)`);
});

test('② 逐条路径:每一条都有中文名(不是原始路径,也不是带英文键的半成品)', () => {
  let checked = 0;
  for (const [bodyKey, paths] of Object.entries(BODY_KEY_TO_CONFIG)) {
    for (const p of paths) {
      const label = labelOf(p);
      assert.notEqual(label, p, `${bodyKey} → ${p} 没有中文名,审计详情会显示英文路径`);
      assert.ok(HAS_CJK.test(label), `${p} 的名字「${label}」里没有中文`);
      // 名字里不许留着这条路径最后一段的英文键名(半成品:「返水费率(场馆 cg-slot · 等级 1)」里的场馆键除外,那是数据不是键名)
      const last = p.split('.').pop() as string;
      if (/[A-Z]/.test(last)) assert.ok(!label.includes(last), `${p} 的名字「${label}」里还带着英文键名 ${last}`);
      checked++;
    }
  }
  assert.ok(checked >= 90, `只核了 ${checked} 条路径,清单可能塌了`);
});

test('③ 走查 #4 原样:大奖倍率阈值与品牌名', () => {
  const c = diffTenantConfig({ brandName: '甲站' }, { brandName: '甲站(走查改名)', bigWinMultiplier: 60 });
  const byPath = Object.fromEntries(c.map((x) => [x.path, x]));
  assert.equal(byPath.bigWinMultiplier.label, '大奖倍率阈值(×)', '名字要与设置页那个输入框的标题同一个词');
  assert.equal(byPath.bigWinMultiplier.from, '未设');
  assert.equal(byPath.bigWinMultiplier.to, '60');
  assert.equal(byPath.brandName.label, '品牌名');
  assert.ok(!/bigWinMultiplier|brandName/.test(summarizeChanges(c)), `一句话里还有英文键:${summarizeChanges(c)}`);
  // 端到端到审计页那一行:详情渲染出来的也是中文名
  const d = renderAuditDetail('tenant.update', { summary: summarizeChanges(c), changes: c }, 480);
  assert.ok(!/bigWinMultiplier|brandName/.test([d.summary, ...d.lines.flat()].join('|')), '审计详情里还有英文键');
});

test('④ 动态行键(场馆 / 大类 / 等级)按前缀认,名字里带上那把键,运营看得出改的是哪一行', () => {
  assert.equal(labelOf('rebate.matrix.cg-slot.3'), '返水费率(场馆 cg-slot · 等级 3)');
  assert.equal(labelOf('rebate.tiers.cg-slot'), '返水阶梯(场馆 cg-slot)');
  assert.equal(labelOf('rebate.settleMode.pp'), '返水结算方式(场馆 pp)');
  assert.equal(labelOf('rebate.venueMarginBps.pp'), '场馆利润空间(场馆 pp)');
  assert.equal(labelOf('loyalty.referralRateByCategory.slots'), '推广返佣比例(大类 slots)');
  assert.equal(labelOf('loyalty.referralRateByVenue.pp'), '推广返佣比例(场馆 pp)');
  // 前缀本身(没有行键)不是一条合法叶子,不认
  assert.equal(plainLabelOf('rebate.matrix.'), undefined);
});

test('⑤ 回落格式保持现状:没登记的路径仍显示原始路径(不许把英文键伪装成「已翻译」)', () => {
  const c = diffTenantConfig({}, { brandNewKey: { deep: 1 } });
  assert.equal(c[0].path, 'brandNewKey.deep');
  assert.equal(c[0].label, 'brandNewKey.deep');
  assert.equal(plainLabelOf('brandNewKey.deep'), undefined);
  assert.equal(diffTenantConfig({ brandName: 'A' }, { brandName: 'B' })[0].label, '品牌名');
});

test('⑥ 登记表不与资金闸重复:同一路径只在一处有名字(GATES 优先,不叠一份 PLAIN)', () => {
  for (const [bodyKey, paths] of Object.entries(BODY_KEY_TO_CONFIG)) {
    for (const p of paths) {
      if (moneyGateOf(p)) assert.equal(plainLabelOf(p), undefined, `${bodyKey} → ${p} 已是资金闸,不要在非闸标签表里再登记一份名字`);
    }
  }
});

test('⑧ 新登记的键值怎么显示:「分」换成美元、开关显示开 / 关,不再是 1000 / true(没登记的回落仍是 raw)', () => {
  const one = (before: Record<string, unknown>, after: Record<string, unknown>) => diffTenantConfig(before, after)[0];
  const cents = one({ vip: { rebateClaimMinCents: 1000 } }, { vip: { rebateClaimMinCents: 2550 } });
  assert.equal(cents.label, '返水最低领取门槛');
  assert.equal(cents.from, '$10.00');
  assert.equal(cents.to, '$25.50');
  assert.equal(one({}, { loyalty: { referralMinDepositCents: 100000 } }).to, '$1,000.00');
  const sw = one({ vip: { enabled: true } }, { vip: { enabled: false } });
  assert.deepEqual([sw.from, sw.to], ['开', '关']);
  assert.deepEqual([one({}, { rebate: { enabled: true } }).from, one({}, { rebate: { enabled: true } }).to], ['未设', '开']);
  // 数组整包当叶子:值原样,名字里写明单位
  assert.match(labelOf('rebate.dailyCapByLevel'), /\(分\)/);
  // 没登记的键:格式不变(raw)
  assert.equal(one({}, { brandNewFlag: true }).to, 'true');
  assert.equal(one({}, { brandNewCents: 1000 }).to, '1000');
  // 数字型的普通键仍是原值
  assert.equal(one({}, { bigWinMultiplier: 60 }).to, '60');
});

test('⑦ 平台改租户基础配置走同一张标签表:品牌名只在 configAudit 有一份名字', () => {
  const before = platformConfigView({ name: '旧', defaultCurrency: 'USD' }, { brandName: '旧品牌' });
  const after = platformConfigView({ name: '新', defaultCurrency: 'USD' }, { brandName: '新品牌' });
  const meta = buildPlatformConfigAudit(before, after);
  const byPath = Object.fromEntries(meta.changes.map((c) => [c.path, c.label]));
  assert.equal(byPath['brandName'], '品牌名');
  assert.equal(byPath['tenant.name'], '租户名称');
  const src = readFileSync(join(ROOT, 'src/lib/platformConfigAudit.ts'), 'utf8')
    .split('\n').filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(src, /brandName:\s*'/, '平台这边又另抄了一份 brandName 的名字');
});
