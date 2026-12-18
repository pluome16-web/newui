import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';

// 法币「金额不符」**唯一出口**的守卫(T10b,战役「对账优化」;台账 D-540,PRD §3.7)。
//
// 改前,「金额不符」的写入值散在两处(入账事务里一处、二次到账告警里一处),建差错单又在第三个文件里,
// 于是金额不符最快 10 分钟后才进差错台,而二次到账那次打标写失败被 `.catch(() => {})` 吞掉。
// 现在打标 · 审计 · 建单只经 `src/lib/fiatMismatch.ts`。这份守卫钉三件事:
//   ① **写入值只在一处**:`DepositOrder.reconStatus` 的 `'MISMATCH'` 写入字面量只许出现在 `fiatMismatch.ts`;
//   ② **接线**:入账事务里只写列(`mismatchColumns()`)、提交之后才调出口;二次到账委托出口、不吞错;
//      补建调出口的建单内核;
//   ③ **键只有一份来源**:当场建单与巡检补建都从 `reconStockBackfillSpec` 取键,谁也不手拼 `D05:…`。
//
// 接受的口子(明写):扫描面只有 `src/`(`scripts/e2e-*` 造夹具时直接写 `reconStatus: 'MISMATCH'` 是正当的);
// 判据是「`reconStatus` 属性 / 裸 SQL `SET "reconStatus"` / `DepositReconStatus.MISMATCH`」三种写法,
// 经一个中间变量间接传值(`const s = 'MISMATCH'; …{ reconStatus: s }`)扫不到 —— 那一半靠评审。
// 读侧(`where: { reconStatus: … }` 过滤)今天全仓没有用 `'MISMATCH'` 字面量的,若将来出现会被误报,
// 届时改成从 `fiatMismatch.ts` 取常量即可,别给这条守卫开白名单。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
/** 去掉块注释与行注释 —— 注释里提一句 `reconStatus: 'MISMATCH'` 不算写入。 */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');

const EXIT = 'src/lib/fiatMismatch.ts';

/** 一段源码里「给 DepositOrder.reconStatus 写金额不符」的命中(三种写法)。 */
function mismatchWrites(src: string): string[] {
  const hits: string[] = [];
  const c = code(src);
  // ① Prisma 对象写法:`reconStatus: <表达式>` 里出现 'MISMATCH'(含三元、跨行)。表达式读到逗号 / 分号 / 右花括号为止。
  for (const m of c.matchAll(/reconStatus\s*:[^,;}]*['"`]MISMATCH['"`]/g)) hits.push(m[0].replace(/\s+/g, ' '));
  // ② 裸 SQL:`SET … "reconStatus" = 'MISMATCH'`。
  for (const m of c.matchAll(/SET[^;]*?"reconStatus"\s*=\s*'MISMATCH'/g)) hits.push(m[0].replace(/\s+/g, ' ').slice(0, 80));
  // ③ 枚举对象写法。
  for (const m of c.matchAll(/DepositReconStatus\.MISMATCH/g)) hits.push(m[0]);
  return hits;
}

// ── 正控:先证明匹配器认得出改前的两种真实写法(测的是下面那条守卫实际用的同一个函数)──────────────

test('正控:匹配器认得出改前 W1 的写法(入账事务里跨行三元)', () => {
  const w1 = `const updated = await tx.depositOrder.update({
      where: { id: order.id },
      data: {
        status: 'CREDITED',
        reconStatus: isSgpay
          ? (sgpayMismatch ? 'MISMATCH' : 'NOT_REQUIRED')
          : (args.via === 'settlement' ? 'MATCHED' : 'NOT_REQUIRED'),
      },
    });`;
  assert.equal(mismatchWrites(w1).length, 1, `W1 形态没被认出来:${JSON.stringify(mismatchWrites(w1))}`);
});

test('正控:匹配器认得出改前 W2 的写法(patchDepositMetadata 的 extra)与裸 SQL / 枚举写法', () => {
  assert.equal(mismatchWrites(`await patchDepositMetadata(id, (m) => {}, { reconStatus: 'MISMATCH' }).catch(() => {});`).length, 1);
  assert.equal(mismatchWrites('await tx.$executeRaw`UPDATE "DepositOrder" SET "reconStatus" = \'MISMATCH\' WHERE id = ${id}`;').length, 1);
  assert.equal(mismatchWrites('data: { reconStatus: DepositReconStatus.MISMATCH }').length, 1);
  // 反控:注释里的、别的模型的状态列、读侧比较都不算
  assert.equal(mismatchWrites(`// reconStatus: 'MISMATCH' 是旧写法\n/* reconStatus: 'MISMATCH' */`).length, 0);
  assert.equal(mismatchWrites(`data: { status: 'MISMATCH', verifyNote }`).length, 0, 'SweepRecord.status 不是这条守卫管的');
  assert.equal(mismatchWrites(`if (order.reconStatus === 'MISMATCH') {}`).length, 0, '读侧比较不是写入');
});

// ── 真正的守卫 ──────────────────────────────────────────────────────────────────────────────

test('前置断言:扫描面含本批的出口文件与三个接线文件(扫不到的「绿」没有意义)', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  for (const f of [EXIT, 'src/lib/deposits.ts', 'src/lib/fiatAlerts.ts', 'src/lib/reconStockBackfill.ts']) {
    assert.ok(files.includes(f), `${f} 不在扫描面里`);
  }
  assert.ok(files.length > 300, `只扫到 ${files.length} 个文件 —— 扫描面塌了`);
});

test('**金额不符的写入值全仓只在唯一出口**(`DepositOrder.reconStatus = MISMATCH` 只许出现在 fiatMismatch.ts)', () => {
  const offenders: string[] = [];
  let exitHits = 0;
  for (const f of repoFiles(/^src\/.*\.tsx?$/)) {
    const hits = mismatchWrites(read(f));
    if (f === EXIT) { exitHits = hits.length; continue; }
    for (const h of hits) offenders.push(`${f}: ${h}`);
  }
  assert.ok(exitHits >= 1, '唯一出口里一处写入值都没有 —— 守卫失去目标(改名了就把 EXIT 一起改)');
  assert.deepEqual(offenders, [],
    '在唯一出口之外写了「金额不符」:\n  ' + offenders.join('\n  ')
    + '\n修法:事务内从 `fiatMismatch.mismatchColumns()` 取列值,事务外调 `raiseFiatMismatch` —— 不要另开一处打标。');
});

test('入账点:事务内只写列(mismatchColumns),提交之后才调出口,且只在「本次入账 + 金额不符」时调', () => {
  const dep = code(read('src/lib/deposits.ts'));
  const fn = regionFrom(dep, 'export async function creditFiatDeposit(', 'export async function reverseDeposit(', 'creditFiatDeposit 函数体');
  const txStart = fn.indexOf('const credited = await prisma.$transaction(');
  const txEnd = fn.indexOf('if (!credited) {');
  assert.ok(txStart > 0 && txEnd > txStart, 'creditFiatDeposit 的事务边界锚点找不到 —— 守卫失去目标');
  const txBody = fn.slice(txStart, txEnd);
  assert.match(txBody, /sgpayMismatch \? mismatchColumns\(\)\.reconStatus : 'NOT_REQUIRED'/, '事务内的金额不符列值没从唯一出口取');
  assert.doesNotMatch(txBody, /raiseFiatMismatch\(|openFiatMismatchExceptions\(|openOrRecur\(/,
    '资金事务里建差错单了 —— 差错单写失败会让入账回滚,且 withTxRetry 会重试整笔');
  // 提交之后:排在「已入账 / 并发落败」那个出口之后,只在 sgpay + 金额不符时调,reason 是 amount
  const after = fn.slice(txEnd);
  const lostEnd = after.indexOf('return now;');
  const call = after.indexOf("raiseFiatMismatch({ tenantId: credited.tenantId, orderId: credited.id, reason: 'amount'");
  assert.ok(call > lostEnd && lostEnd > 0, '提交后的当场建单没排在「并发落败」出口之后 —— 落败那一次也会建');
  assert.match(after.slice(0, call), /if \(isSgpay && sgpayMismatch\) \{\s*await $/, '当场建单没挂在「本次入账 + 金额不符」条件上');
  assert.doesNotMatch(after.slice(call, call + 200), /\.catch\(/, '出口自己不抛,外面不许再包一层吞错');
});

test('二次到账:委托唯一出口,不再自己打标 / 吞错', () => {
  const al = code(read('src/lib/fiatAlerts.ts'));
  const dup = regionFrom(al, 'export async function noteDuplicateSgpayArrival', '\n}\n', 'noteDuplicateSgpayArrival 函数体');
  assert.match(dup, /await raiseFiatMismatch\(\{[^}]*reason: 'duplicate'[^}]*diff: args\.diff/, '二次到账没委托唯一出口');
  assert.doesNotMatch(dup, /patchDepositMetadata\(/, '二次到账又自己写订单了 —— 打标会有两处');
  // 站内信那一行原本就带 `.catch(() => {})`(发信失败不许反噬回调应答,本卡不改接收面);这里只钉「委托出口」那一行不许吞错。
  assert.doesNotMatch(dup, /raiseFiatMismatch\([^;]*\)\s*\.catch\(/, '二次到账的出口调用又被吞错了');
});

test('出口:打标写失败 / 建单失败都有信号(审计 sgpay.mismatch.raiseFailed),打标与留痕同一次锁内写', () => {
  const mm = code(read(EXIT));
  const raise = regionFrom(mm, 'export async function raiseFiatMismatch', '\n}\n', 'raiseFiatMismatch 函数体');
  assert.match(raise, /action: 'sgpay\.mismatch\.raiseFailed'/, '失败信号没有了');
  const mark = regionFrom(raise, 'await patchDepositMetadata(', 'await writeAudit({', '二次到账打标段');
  assert.match(mark, /mismatchColumns\(\),\s*\);/, '打标没和留痕同一次锁内写 —— 会出现「痕迹有了、标记没打」,巡检永远补不到');
  assert.match(mark, /catch \(e\) \{\s*return await fail\('mark'/, '打标写失败没有走失败信号');
  assert.match(raise, /bad\.length > 0\) return await fail\('exception'/, '建单失败没有走失败信号');
  assert.match(raise, /where: \{ id: input\.orderId, tenantId: input\.tenantId \}/, '出口读订单没带租户作用域');
  assert.doesNotMatch(raise, /sendToTenantOperators\(|sendToTenantUsers\(/, '出口自己发站内信了 —— 同一件事会发两遍(D-540 第 6 条:接收面本卡不改)');
});

test('键只有一份来源:当场建单与巡检补建都调同一个内核,谁也不手拼 D05 键', () => {
  const mm = code(read(EXIT));
  const kernel = regionFrom(mm, 'export async function openFiatMismatchExceptions', '\n}\n', '建单内核');
  assert.match(kernel, /sgpayBackfillPlan\(order\)/, '建单内核没走纯层计划(键 / 细类 / 差额的唯一来源)');
  assert.match(kernel, /dedupeKey: item\.dedupeKey/, '建单内核没用计划给的键');
  assert.doesNotMatch(mm, /['"`]D05:/, 'fiatMismatch.ts 里手拼了 D05 键');
  const raise = regionFrom(mm, 'export async function raiseFiatMismatch', '\n}\n', 'raiseFiatMismatch 函数体');
  assert.match(raise, /openFiatMismatchExceptions\(order, FIAT_MISMATCH_SPOT_ACTOR\)/, '当场建单没调建单内核');

  const bf = code(read('src/lib/reconStockBackfill.ts'));
  const sg = regionFrom(bf, 'async function backfillSgpay(', '\n}\n', 'backfillSgpay 函数体');
  assert.match(sg, /await openFiatMismatchExceptions\(\{/, '巡检补建没调同一个建单内核');
  assert.doesNotMatch(sg, /openOrRecur\(/, '巡检补建自己又调了 openOrRecur —— 建单有两份');
  assert.doesNotMatch(bf, /['"`]D05:/, 'reconStockBackfill.ts 里手拼了 D05 键(候选 SQL 也要用 spec 导出的前缀)');
  assert.match(sg, /\$\{SGPAY_AMOUNT_DIFF_DEDUPE_PREFIX\} \|\| o\.id/, '候选 SQL 没用 spec 的金额不符前缀');
  assert.match(sg, /\$\{SGPAY_OURS_MISSING_DEDUPE_PREFIX\} \|\| o\.id/, '候选 SQL 没用 spec 的二次到账前缀');
});
