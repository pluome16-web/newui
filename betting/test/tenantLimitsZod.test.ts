import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { tenantLimitsZod, TENANT_LIMIT_MAX_USD } from '../src/lib/tenantLimitsZod';
import { manualCreditMaxCentsFromConfig, reconReviewThresholdCentsFromConfig } from '../src/lib/fundsGateValues';

// 资金限额页那几格的接口范围(T39)。页面不再夹值,越界全靠这里拒 —— 所以每一格都要:
//  ① 越界值被拒,原因是**中文**且**点名是哪一格**(接口只回第一条 issue,原样显示给运营);
//  ② 边界值本身放行、边界外一步被拒(上限收紧到页面原来的 max,放回 $100 亿会红);
//  ③ 留空(null)照常放行(= 清键回默认);
//  ④ 小数位(T40):分为单位的格非整数 → 「…最多两位小数」;美元为单位的两格超过两位小数 / 科学计数形态
//     (`0.001` / `1e-7` / `19.999` / `0.1 + 0.2`)→ 同句式。改前美元两格不限小数位,存进去之后取值层读取时抛英文错,
//     这个租户的人工入账或判断型关单整块不可用 —— 所以 ④ 还有一条:放行的值取值层必须读得出来。
// 解析方式与路由一致:`z.object(...).safeParse(body)` 后取 `issues[0].message`。

const ROOT = join(__dirname, '..');
const schema = z.object(tenantLimitsZod);
const CJK = /[一-鿿]/;

function reject(body: unknown): string {
  const r = schema.safeParse(body);
  assert.equal(r.success, false, `应被拒绝却放行了:${JSON.stringify(body)}`);
  return r.success ? '' : r.error.issues[0]?.message ?? '';
}
function accept(body: unknown) {
  const r = schema.safeParse(body);
  assert.ok(r.success, `应放行却被拒:${JSON.stringify(body)} → ${r.success ? '' : r.error.issues[0]?.message}`);
}

type Case = { cell: string; label: RegExp; wrap: (v: number | null) => unknown; bad: [number, RegExp][]; good: number[] };
const pl = (k: string) => (v: number | null) => ({ providerLimits: { elitehubz: { [k]: v } } });
const CASES: Case[] = [
  {
    cell: '单笔最高投注', label: /单笔最高投注/, wrap: (v) => ({ gameLimits: { maxBetCents: v } }),
    bad: [[-500, /不能为负数.*留空 = 平台默认.*填 0 = 不限/], [1_000_000_001, /最多 \$10,000,000/], [150.5, /^单笔最高投注最多两位小数$/], [0.1, /^单笔最高投注最多两位小数$/]],
    good: [0, 1, 1999, 25_000, 1_000_000_000],
  },
  {
    cell: '单笔最高派彩', label: /单笔最高派彩/, wrap: (v) => ({ gameLimits: { maxPayoutCents: v } }),
    bad: [[-1, /不能为负数/], [10_000_000_001, /最多 \$100,000,000/], [0.1, /^单笔最高派彩最多两位小数$/]],
    good: [0, 1, 1999, 10_000_000_000],
  },
  {
    cell: '单笔调整余额上限', label: /单笔调整余额上限/, wrap: (v) => ({ adjustLimits: { maxPerTxCents: v } }),
    bad: [[-500, /不能为负数/], [1_000_000_001, /最多 \$10,000,000/], [0.1, /^单笔调整余额上限最多两位小数$/]],
    good: [0, 1, 1999, 1_000_000_000],
  },
  {
    cell: '人工入账单笔上限', label: /人工入账单笔上限/, wrap: (v) => ({ depositManualCreditMaxUsd: v }),
    bad: [[-5, /不能为负数.*留空 = 默认 \$1,000.*填 0 = 不限/], [1_000_000.01, /最多 \$1,000,000/],
      [0.001, /^人工入账单笔上限最多两位小数$/], [1e-7, /^人工入账单笔上限最多两位小数$/], [19.999, /^人工入账单笔上限最多两位小数$/], [0.1 + 0.2, /^人工入账单笔上限最多两位小数$/]],
    good: [0, 0.01, 0.5, 19.99, 1_000_000],
  },
  {
    cell: '差错复核门槛', label: /差错复核门槛/, wrap: (v) => ({ reconReviewThresholdUsd: v }),
    bad: [[0, /必须大于 0.*留空 = 默认 \$100/], [-5, /必须大于 0/], [2_000_000, /最多 \$1,000,000/],
      [0.001, /^差错复核门槛最多两位小数$/], [1e-7, /^差错复核门槛最多两位小数$/], [19.999, /^差错复核门槛最多两位小数$/], [0.1 + 0.2, /^差错复核门槛最多两位小数$/]],
    good: [0.01, 19.99, 250, 1_000_000],
  },
  {
    cell: '三方 · 无锚入账单笔上限', label: /三方游戏资金闸「无锚入账单笔上限」/, wrap: pl('unanchoredMaxPerTxCents'),
    bad: [[0, /至少 \$0\.01.*0 = 不限只能由平台设置/], [-500, /至少 \$0\.01/], [10_000_000_001, /最多 \$100,000,000/], [0.1, /^三方游戏资金闸「无锚入账单笔上限」最多两位小数$/]],
    good: [1, 1999, 10_000_000_000],
  },
  {
    cell: '三方 · 无锚入账单日上限', label: /三方游戏资金闸「无锚入账单日上限」/, wrap: pl('unanchoredMaxPerDayCents'),
    bad: [[0, /至少 \$0\.01/], [10_000_000_001, /最多 \$100,000,000/], [0.1, /^三方游戏资金闸「无锚入账单日上限」最多两位小数$/]],
    good: [1, 1999, 10_000_000_000],
  },
  {
    cell: '三方 · 负余额保护阈值', label: /三方游戏资金闸「负余额保护阈值」/, wrap: pl('negativeBalanceThresholdCents'),
    bad: [[10_000, /必须 ≤ 0.*少敲了负号/], [-10_000_000_001, /不能低于 -\$100,000,000/], [-0.1, /^三方游戏资金闸「负余额保护阈值」最多两位小数$/]],
    good: [0, -1, -500, -1999, -10_000_000_000],
  },
];

for (const c of CASES) {
  test(`${c.cell}:越界被拒,原因是中文、点名这一格、说出范围`, () => {
    assert.ok(c.bad.length >= 2, `${c.cell} 的越界样例不足两种 —— 守卫在空转`);
    for (const [v, why] of c.bad) {
      const msg = reject(c.wrap(v));
      assert.match(msg, CJK, `${c.cell} 填 ${v}:原因不是中文 —— 「${msg}」(zod 自带英文,运营看不出是哪一格)`);
      assert.doesNotMatch(msg, /Number must be|Expected|Invalid/, `${c.cell} 填 ${v}:原因还是 zod 自带的英文 —— 「${msg}」`);
      assert.match(msg, c.label, `${c.cell} 填 ${v}:原因没点名这一格 —— 「${msg}」`);
      assert.match(msg, why, `${c.cell} 填 ${v}:原因没说清范围 / 含义 —— 「${msg}」`);
    }
  });
  test(`${c.cell}:边界值与留空放行(上限就是页面原来的 max,不多不少)`, () => {
    for (const v of c.good) accept(c.wrap(v));
    accept(c.wrap(null));
  });
}

test('上限就是页面原来的 max(口径 2:不许顺手放宽到 $100 亿)', () => {
  assert.deepEqual(TENANT_LIMIT_MAX_USD, {
    gameMaxBet: 10_000_000, gameMaxPayout: 100_000_000, adjustMaxPerTx: 10_000_000,
    depositManualCreditMax: 1_000_000, reconReviewThreshold: 1_000_000, providerGate: 100_000_000,
  });
});

test('缺键照旧放行(缺键 = 不改,别的后台页保存时不带这几个键)', () => {
  accept({});
  accept({ gameLimits: {} });
  accept({ providerLimits: { elitehubz: {} } });
});

test('租户 PUT 的 zod 按键引用这一份(单测测的就是接口用的那一份,路由里不许另写)', () => {
  const route = readFileSync(join(ROOT, 'src/app/api/admin/tenant/route.ts'), 'utf8');
  const keys = Object.keys(tenantLimitsZod);
  assert.equal(keys.length, 5, `tenantLimitsZod 应有 5 个键,实际 ${keys.length}`);
  // 逐键各一条(合成 some 的话删掉其中一个照样绿)。
  for (const k of keys) {
    assert.match(route, new RegExp(`^\\s+${k}: tenantLimitsZod\\.${k},$`, 'm'), `路由的 ${k} 没有引用 tenantLimitsZod.${k} —— 两份范围会漂开`);
  }
  assert.match(route, /^import \{ tenantLimitsZod \} from '@\/lib\/tenantLimitsZod';$/m);
});

test('美元两格:接口放行的值,取值层都读得出精确整数分(存得进去就读得出来 —— T40 改前是存进去读时抛错)', () => {
  const cases: [number, bigint][] = [[0.01, 1n], [0.5, 50n], [19.99, 1999n], [250, 25_000n], [1_000_000, 100_000_000n]];
  for (const [v, cents] of cases) {
    accept({ depositManualCreditMaxUsd: v });
    accept({ reconReviewThresholdUsd: v });
    assert.equal(manualCreditMaxCentsFromConfig({ deposit: { manualCreditMaxUsd: v } }), cents, `人工入账上限 ${v}`);
    assert.equal(reconReviewThresholdCentsFromConfig({ recon: { reviewThresholdUsd: v } }), cents, `复核门槛 ${v}`);
  }
  // 反过来:取值层读了会抛错的值,接口必须拒(否则就是改前那条「存进去、读时整块不可用」)。
  for (const v of [0.001, 1e-7, 19.999, 0.1 + 0.2]) {
    assert.throws(() => manualCreditMaxCentsFromConfig({ deposit: { manualCreditMaxUsd: v } }), /Too many decimal places|Invalid amount/, `取值层对 ${v} 应抛错(测量工具自检)`);
    assert.match(reject({ depositManualCreditMaxUsd: v }), /^人工入账单笔上限最多两位小数$/);
    assert.match(reject({ reconReviewThresholdUsd: v }), /^差错复核门槛最多两位小数$/);
  }
});
