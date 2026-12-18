import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reconMatched } from '../src/lib/reconMatchSpec';

// T31 ·「一致」判定的单一函数(PRD §5.4)。
//
// 指挥官已定机制:不改 `deposits.ts` 的写入口径,不回填任何已存订单;SGPay 通道
// 「实付 = 下单额」的单虽然存的是 `NOT_REQUIRED`,查询(`adminDepositList.ts`)与
// 显示(`DepositsClient.tsx`)都只许调 `reconMatched` 这一个函数来判「算不算一致」。

const ROOT = join(__dirname, '..');

/** 去掉注释再匹配 —— 只在注释里提过函数名不算「调了它」(与 test/fundsHardening.test.ts 同一个 strip 写法)。 */
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

// ── 判定口径:四种数据覆盖 ────────────────────────────────────────────────

test('结算导入一致(reconStatus=MATCHED)→ 算一致', () => {
  assert.equal(reconMatched({ channel: 'mock-fiat-bank', status: 'CREDITED', reconStatus: 'MATCHED' }), true);
});

test('SGPay 一致(存 NOT_REQUIRED,channel=sgpay,已入账)→ 算一致', () => {
  assert.equal(reconMatched({ channel: 'sgpay', status: 'CREDITED', reconStatus: 'NOT_REQUIRED' }), true);
});

test('加密单(存 NOT_REQUIRED,channel≠sgpay)→ 不许被算成一致', () => {
  assert.equal(reconMatched({ channel: 'mock-crypto', status: 'CREDITED', reconStatus: 'NOT_REQUIRED' }), false);
});

test('不一致(reconStatus=MISMATCH)→ 不算一致,哪怕是 sgpay 已入账单', () => {
  assert.equal(reconMatched({ channel: 'sgpay', status: 'CREDITED', reconStatus: 'MISMATCH' }), false);
});

// 边界:SGPay 单还没入账(status 不是 CREDITED)时,哪怕 reconStatus 恰好是 NOT_REQUIRED
// 的默认值,也不该被算成「一致」——一致说的是「钱真的到账了、且核对上了」。
test('SGPay 单尚未入账(status=CREATED)→ 不算一致', () => {
  assert.equal(reconMatched({ channel: 'sgpay', status: 'CREATED', reconStatus: 'NOT_REQUIRED' }), false);
});

test('`待对账`(reconStatus=PENDING)→ 不算一致', () => {
  assert.equal(reconMatched({ channel: 'sgpay', status: 'CREDITED', reconStatus: 'PENDING' }), false);
});

// ── 查询侧:'where' 模式给出的 Prisma 条件片段与显示侧判定口径一致 ──────────

test("'where' 模式给出的条件覆盖同样四种数据,与显示侧判定逐一对拍", () => {
  const w = reconMatched('where') as { OR: Array<Record<string, unknown>> };
  assert.ok(Array.isArray(w.OR) && w.OR.length > 0, 'where 片段应该是一个 OR 数组');

  /** 用与真实 Prisma where 语义一致的方式,在内存里评估这条 OR 条件是否命中一行数据。 */
  const matchesWhere = (row: { channel: string; status: string; reconStatus: string }) =>
    w.OR.some((clause) => Object.entries(clause).every(([k, v]) => (row as Record<string, unknown>)[k] === v));

  const cases: Array<{ row: { channel: string; status: string; reconStatus: string }; expect: boolean }> = [
    { row: { channel: 'mock-fiat-bank', status: 'CREDITED', reconStatus: 'MATCHED' }, expect: true },
    { row: { channel: 'sgpay', status: 'CREDITED', reconStatus: 'NOT_REQUIRED' }, expect: true },
    { row: { channel: 'mock-crypto', status: 'CREDITED', reconStatus: 'NOT_REQUIRED' }, expect: false },
    { row: { channel: 'sgpay', status: 'CREDITED', reconStatus: 'MISMATCH' }, expect: false },
  ];
  for (const c of cases) {
    assert.equal(matchesWhere(c.row), c.expect, `where 片段对 ${JSON.stringify(c.row)} 的判定应为 ${c.expect}`);
    // 与显示侧同一个函数逐一对拍 —— 两个模式必须永远给出同一个结论,不许各判各的。
    assert.equal(matchesWhere(c.row), reconMatched(c.row), `where 片段与显示侧判定对 ${JSON.stringify(c.row)} 不一致`);
  }
});

// ── 证明测量工具是对的:查询与显示调的是同一个函数(源码层面钉住调用关系)────

test('源码层面:筛选查询(adminDepositList.ts)与列表显示(DepositsClient.tsx)都调 reconMatched', () => {
  const queryFile = join(ROOT, 'src/lib/adminDepositList.ts');
  const displayFile = join(ROOT, 'src/app/admin/deposits/DepositsClient.tsx');
  // **必须先去注释再匹配** —— 注释里提过一次函数名不算「真的调了它」,
  // 只匹配原文会让「把调用删掉、注释留着解释历史」这种改动骗过守卫(证伪①撞到的正是这个坑)。
  const querySrc = strip(readFileSync(queryFile, 'utf8'));
  const displaySrc = strip(readFileSync(displayFile, 'utf8'));

  assert.match(querySrc, /from ['"]\.\/reconMatchSpec['"]/, '筛选查询文件应该从 reconMatchSpec 导入');
  assert.match(querySrc, /reconMatched\(\s*['"]where['"]\s*\)/, "筛选查询的代码(非注释)里应该调用 reconMatched('where')");

  assert.match(displaySrc, /from ['"]@\/lib\/reconMatchSpec['"]/, '列表显示文件应该从 reconMatchSpec 导入');
  assert.match(displaySrc, /reconMatched\(/, '列表显示的代码(非注释)里应该调用 reconMatched(');

  // 反向:两处都不许各自重新手写「channel === 'sgpay' && status === 'CREDITED'」这类判定 ——
  // 那正是「两套口径」的形态,改一边会漏另一边。
  for (const [file, src] of [[queryFile, querySrc], [displayFile, displaySrc]] as const) {
    assert.ok(
      !/channel\s*===?\s*['"]sgpay['"][\s\S]{0,40}status\s*===?\s*['"]CREDITED['"]/.test(src),
      `${file} 里不许再手写一份「channel===sgpay && status===CREDITED」的判定 —— 只许调 reconMatched`,
    );
  }
});

// ── 证伪:如果查询绕开这个函数、改回按存的值原样筛,这条会先红(反证守卫不是空转)──

test('反证:按存的值原样筛(旧形态)会漏掉 SGPay 一致的单 —— 证明这条判定确实必要', () => {
  const legacyMatched = (row: { reconStatus: string }) => row.reconStatus === 'MATCHED';
  const sgpayRow = { channel: 'sgpay', status: 'CREDITED', reconStatus: 'NOT_REQUIRED' };
  assert.equal(legacyMatched(sgpayRow), false, '旧形态(只看 reconStatus)筛不出 SGPay 一致的单 —— 这正是 T31 要修的缺陷');
  assert.equal(reconMatched(sgpayRow), true, '新形态(reconMatched)筛得出来');
});
