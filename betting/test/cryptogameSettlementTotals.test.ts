import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { monthlyTotals } from '../src/lib/cryptogameSettlement';

// 月单三值(providerShare / adjustments / payable)的解析守卫。
// 背景:2026-07-29 首次联调抓到我方读错嵌套层级 —— 对方把 `adjustments`/`payable` 放在
// 与 `total` **平级**的位置,我方却去 `total` 里面找。当时调整额恰好是 0,兜底算式
// `providerShare + 0` 碰巧等于正确答案,**报文对得上、账也对得上,零报错** ——
// 这正是那种"要等对方挂上第一笔非零调整才会爆"的静默资损形态。

/** 2026-07-29 从对方沙箱 /provider/recon/settlement 实拉的报文(裁剪 byGame,其余逐字保留)。 */
const REAL = {
  currency: 'USD',
  byGame: [{ gameCode: 'sanguo', betCount: 2, turnover: '20.00000000', providerShare: '3.00' }],
  total: {
    betCount: 14, playerCountSum: 14, turnover: '135.00000000', payout: '134.00000000',
    rollback: '0', ggr: '1.00000000', revShareRate: '0.1500', providerShare: '0.15',
  },
  operatorId: 'op_demo',
  period: '2026-07',
  adjustments: '0.00',
  payable: '0.15',
  dailyStatements: ['stmt_op_demo_20260729'],
  status: 'DRAFT_PILOT',
};

test('对方真实报文:三值都取到,payable 不是靠算式凑出来的', () => {
  const r = monthlyTotals(REAL);
  assert.equal(r.providerShare, 15n);
  assert.equal(r.adjustments, 0n);
  assert.equal(r.payable, 15n);
});

test('非零调整额必须进 payable —— 这条才是真正会红的那条', () => {
  // 同一报文,只把调整额改成非零(对方线下补一笔调整的形态)。
  // 读错层级时:adjustments 取不到 → 0,payable 取不到 → 回落 providerShare+0 = 15,
  // 于是我方少算 5.00,且账面自洽、零报错。
  const withAdj = { ...REAL, adjustments: '5.00', payable: '5.15' };
  const r = monthlyTotals(withAdj);
  assert.equal(r.adjustments, 500n, '调整额没读到 —— 应付额会静默少算这一笔');
  assert.equal(r.payable, 515n, 'payable 没按对方给的值取');

  // 负调整(对方倒扣)同样要过 —— 金额解析必须允许负号
  const neg = monthlyTotals({ ...REAL, adjustments: '-2.50', payable: '-2.35' });
  assert.equal(neg.adjustments, -250n);
  assert.equal(neg.payable, -235n);
});

test('对方若改成嵌在 total 里,仍要读得到(次选路径)', () => {
  const nested = {
    total: { providerShare: '0.15', adjustments: '5.00', payable: '5.15' },
  };
  const r = monthlyTotals(nested);
  assert.equal(r.adjustments, 500n);
  assert.equal(r.payable, 515n);
});

test('两者都缺时才允许回落到算式(providerShare + 调整额)', () => {
  const r = monthlyTotals({ total: { providerShare: '0.15' } });
  assert.equal(r.adjustments, 0n);
  assert.equal(r.payable, 15n, '缺 payable 时应按 providerShare + 调整额 补算');
});

test('解析口径钉在唯一实现上,调用点不许自己再读一遍', () => {
  // 「纯函数写对、调用点接错」是本仓库反复踩过的形态:抽了函数还要钉住调用点。
  const src = readFileSync('src/lib/cryptogameSettlement.ts', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(src, /const \{ providerShare, adjustments, payable \} = monthlyTotals\(their\)/,
    'pullMonthlySettlement 没走 monthlyTotals —— 解析可能又被就地写了一份');
  const bodyAfter = src.slice(src.indexOf('export async function pullMonthlySettlement'));
  assert.ok(!/theirCents\(\s*t\.(adjustments|payable)/.test(bodyAfter),
    '调用点又出现了直接读 total.adjustments/total.payable 的写法(层级错误会复现)');
});
