import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { regionFrom } from './sliceAt';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

/**
 * 复核入口 `reconCloseReview.ts` 的**直接** import 白名单守卫(T30,与 T3 的
 * `reconExceptionImportGuard.test.ts` 互补,不是同一份)。
 *
 * ── 为什么是「直接」不是「传递闭包」───────────────────────────────────────────
 * T3 那道守卫查的是 `reconException*.ts` 的**整条传递依赖闭包**里不许出现记账执行层
 * (`reconException*.ts` 不许摸到 `approvals.ts`,而 `approvals.ts` 本身就传递到
 * `ledger.ts` 等一堆记账文件)。`reconCloseReview.ts` **必须** import `approvals.ts`——
 * 提交审批正是它存在的理由 —— 所以对它做同一套传递闭包检查毫无意义(闭包里
 * 必然含 `ledger.ts`,检查永远红)。真正要守的是**它自己写的那几行 import 语句**:
 * 它不许图省事直接 `import { postJournal } from './ledger'` 绕开审批内核自己动账,
 * 动钱的事一律经 `requireApproval` 提交给内核,由内核批准后调执行器。
 *
 * `test/reconExceptionImportGuard.test.ts` 顶部注释里也提到这条边界。
 */

/** 只跟到项目内部的模块;第三方包/内置模块由调用方自己过滤。 */
function resolveLocal(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = join(ROOT, 'src', spec.slice(2));
  else if (spec.startsWith('./') || spec.startsWith('../')) base = resolve(dirname(join(ROOT, fromFile)), spec);
  else return null;
  for (const ext of ['.ts', '.tsx', '/index.ts', '/index.tsx']) {
    const p = `${base}${ext}`;
    if (existsSync(p)) return p.slice(ROOT.length + 1);
  }
  return existsSync(base) ? base.slice(ROOT.length + 1) : null;
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function directLocalImportsOf(file: string): string[] {
  const specs: string[] = [];
  for (const m of stripComments(read(file)).matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) specs.push(m[1]);
  return specs.map((s) => resolveLocal(file, s)).filter((x): x is string => x !== null);
}

/** 白名单:`reconCloseReview.ts` 的直接 import 只许落在这几个文件里。 */
const ALLOWED = new Set([
  'src/lib/reconExceptions.ts',
  'src/lib/reconExceptionSpec.ts',
  'src/lib/fundsGateValues.ts',
  'src/lib/approvals.ts',
  'src/lib/prisma.ts',
  'src/lib/domainError.ts',
]);

/** 与 T3 守卫同一份「记账执行层」定义,理由不重抄 —— 见 `reconExceptionImportGuard.test.ts`。 */
function isForbiddenLedgerFile(f: string): boolean {
  const FORBIDDEN_EXACT = new Set([
    'src/lib/ledger.ts', 'src/lib/deposits.ts', 'src/lib/manualDeposit.ts', 'src/lib/manualDepositRun.ts', 'src/lib/withdrawals.ts',
  ]);
  if (FORBIDDEN_EXACT.has(f)) return true;
  return /^payout.*\.ts$/i.test(f.split('/').pop() ?? '');
}

// ── 正控:先证明这套「取直接 import → 判白名单」机器真的挡得住 ─────────────────
test('正控:白名单守卫挡得住「直接 import 记账执行层」', () => {
  const imports = directLocalImportsOf('test/fixtures/reconCloseReviewImportGuardPositive/directForbidden.ts');
  assert.ok(imports.some((f) => f === 'src/lib/ledger.ts'), `正控夹具应该被解出直接 import 了 ledger.ts:${JSON.stringify(imports)}`);
  const bad = imports.filter((f) => !ALLOWED.has(f));
  assert.ok(bad.length > 0 && bad.every(isForbiddenLedgerFile), '正控夹具的越界 import 应该被判定为记账执行层');
});

test('正控:白名单本身不会把 `reconExceptions.ts` 之类的正常依赖误判为越界', () => {
  assert.ok(!isForbiddenLedgerFile('src/lib/reconExceptions.ts'));
  assert.ok(ALLOWED.has('src/lib/approvals.ts'), '白名单必须放行 approvals.ts —— 它是复核入口存在的理由');
});

// ── 真正的守卫:`reconCloseReview.ts` 自己的直接 import ─────────────────────
test('reconCloseReview.ts 的直接 import 只许落在白名单内,不许直接 import 记账执行层', () => {
  const file = 'src/lib/reconCloseReview.ts';
  assert.ok(existsSync(join(ROOT, file)), '前置断言:reconCloseReview.ts 不存在 —— 文件被移走了?');
  const imports = directLocalImportsOf(file);
  assert.ok(imports.length >= 3, `前置断言:解析到的本地 import 太少(${imports.length})—— 解析器大概失效了`);
  const forbidden = imports.filter(isForbiddenLedgerFile);
  assert.deepEqual(forbidden, [], `reconCloseReview.ts 不许直接 import 记账执行层:${forbidden.join(', ')}`);
  const notAllowed = imports.filter((f) => !ALLOWED.has(f));
  assert.deepEqual(notAllowed, [], `reconCloseReview.ts 的直接 import 出现了白名单之外的文件(写进 ALLOWED 或改成不直接 import):${notAllowed.join(', ')}`);
});

// ── approvalActions.ts 里 `recon.exceptionClose` 的 execute 只调 reconExceptions 的函数 ──
test('approvalActions.ts 的 recon.exceptionClose.execute 只调 reconExceptions 的函数,不重写任何判定', () => {
  const src = read('src/lib/approvalActions.ts');
  const clean = stripComments(src);

  // 切出这一个动作定义:从它的常量声明到注册表常量声明(`stripComments` 已经把中间那段
  // 说明性注释整行削掉了,所以终点锚点不能选注释文本,要选真代码)。
  const region = regionFrom(clean, 'const reconExceptionClose: ApprovalActionDef', '\nconst REGISTRY:', 'recon.exceptionClose 定义切片');
  assert.match(region, /applyReviewedClose\(/, 'execute 必须调 applyReviewedClose —— 顶部两条铁律:执行器只调既有业务函数');

  // execute 只调 reconExceptions 的函数:从本文件顶部 import 语句里,取出「除了 reconExceptions
  // 以外」引进来的全部标识符,断言它们一个都不出现在这段切片里 —— 自动跟着文件改名/新增业务函数,
  // 不必手抄一张「禁用词」清单(那份清单会漂,见 change-discipline ②ˣ)。
  const importBlock = clean.slice(0, clean.indexOf('export interface ApprovalExecuteContext'));
  assert.ok(importBlock.length > 200, '前置断言:import 区块切片太短 —— 锚点大概丢了');
  const otherBusinessIdentifiers = new Set<string>();
  for (const m of importBlock.matchAll(/import\s*\{([^}]+)\}\s*from\s*'\.\/([^']+)'/g)) {
    const fromModule = m[2];
    // `reconExceptions`/`reconExceptionSpec` 是这个动作**允许**调的那一份,不算「别的动作的业务函数」;
    // `prisma` 是通用数据库客户端,`currentFingerprint` 直接读它是全站每个动作的common写法
    // (promoActivate 的 `currentFingerprint` 也是 `prisma.promoRule.findFirst`),不是抄了判定。
    // `reconExceptionDeepLinkSpec` 是差错台深链的纯拼接(只拼 `?id=` URL,不读库、不判定;T18 起摘要链接落差错台那一张单,
    // 与差错台页面读同一份链接格式),同属差错单这一族,不是别的动作的业务函数。
    if (fromModule === 'reconExceptions' || fromModule === 'reconExceptionSpec' || fromModule === 'reconExceptionDeepLinkSpec' || fromModule === 'prisma') continue;
    for (const raw of m[1].split(',')) {
      // `as` 别名取用的那个名字(实际在代码里出现的标识符),不是原名。
      const parts = raw.trim().split(/\s+as\s+/);
      const name = (parts[1] ?? parts[0]).replace(/^type\s+/, '').trim();
      if (name) otherBusinessIdentifiers.add(name);
    }
  }
  assert.ok(otherBusinessIdentifiers.size >= 10, `前置断言:解析到的「别的动作的业务函数」名单太短(${otherBusinessIdentifiers.size})—— 解析器大概失效了`);
  const leaked = [...otherBusinessIdentifiers].filter((name) => new RegExp(`\\b${name}\\b`).test(region));
  assert.deepEqual(leaked, [], `recon.exceptionClose 的 execute 片段里出现了别的动作才用的函数,像是抄了判定:${leaked.join(', ')}`);
});
