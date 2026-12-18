/**
 * **E2E 夹具的收尾出口**(2026-09-12,战役「E2E 夹具清理出口」T01)。
 *
 * 守的那句话:**收尾要挂在「跑完」上,不是「跑绿」上**。挂在绿上的话,一次失败就把
 * 整批夹具永久留下,而**下一轮的红出现在别人身上** —— `e2e-profile` 那次四条断言连红、
 * 排错方向完全指向别处,根因就是别的脚本留在共享租户里的数据顶进了本用例的人群,
 * 而肇事脚本自己全绿。
 *
 * 档位登记在 `scripts/dbScriptScopes.ts`(四档);这里两个方向都钉:
 *   · `tracked` 的每一个**逐条**验它真的接上了共享出口(合并成「至少有一个」的话,
 *     删掉其中一个照样绿 —— 纪律 ②⁷);
 *   · `self-contained` 由 AST **机器复核**,登记表不是橡皮图章;
 *   · **`n/a` 不许被要求清理** —— 少了这一半,下一个人会给只读脚本和实机验收夹具
 *     加上无意义的清理,而实机夹具加了清理就等于废掉(它造出来就是给人去点的)。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  TEST_ONLY_DB_SCRIPTS, CLEANUP_TRACKED, CLEANUP_SELF_CONTAINED,
  CLEANUP_SELF_VIA_HELPER, CLEANUP_NOT_APPLICABLE,
} from '../scripts/dbScriptScopes';
import { scanCleanup } from './e2eCleanupScan';

const SCRIPTS = path.join(process.cwd(), 'scripts');
const tracked = CLEANUP_TRACKED.map((r) => r.file);
const helper = CLEANUP_SELF_VIA_HELPER.map((r) => r.file);
const na = CLEANUP_NOT_APPLICABLE.map((r) => r.file);
const listed = [...tracked, ...CLEANUP_SELF_CONTAINED, ...helper, ...na];

test('① 扫描面没塌 —— test-only 档至少有 100 个脚本', () => {
  // 前置断言:扫描面一旦取空,下面每一条都会恒真通过(纪律 ②ᶻ″)。
  assert.ok(TEST_ONLY_DB_SCRIPTS.length >= 100, `只数到 ${TEST_ONLY_DB_SCRIPTS.length} 个`);
});

test('② 每个 test-only 脚本都登记了收尾档位,且只登记一次', () => {
  const dup = listed.filter((f, i) => listed.indexOf(f) !== i);
  assert.deepEqual(dup, [], `这些文件登记了不止一次:${dup.join('、')}`);
  const missing = TEST_ONLY_DB_SCRIPTS.filter((f) => !listed.includes(f));
  assert.deepEqual(missing, [],
    `新脚本要登记收尾档位(scripts/dbScriptScopes.ts 的 CLEANUP_* 四档之一):${missing.join('、')}`);
  const stale = listed.filter((f) => !TEST_ONLY_DB_SCRIPTS.includes(f));
  assert.deepEqual(stale, [], `登记了但已不在 test-only 档:${stale.join('、')}`);
});

test('③ 登记表里的文件都真实存在(改名后豁免会静默扩大)', () => {
  const gone = listed.filter((f) => !fs.existsSync(path.join(SCRIPTS, f)));
  assert.deepEqual(gone, [], `登记指向不存在的文件:${gone.join('、')}`);
});

// ── ④ `tracked`:逐个各钉一条 ────────────────────────────────────────────────
// 合并成一条「至少有一个接上了」的话,删掉其中任一个照样绿,而那正是「有一处漏了」
// 的形态(纪律 ②⁷)。所以这里按文件各生成一条 test。
for (const { file } of CLEANUP_TRACKED) {
  test(`④ ${file}:收尾接在共享出口上(两条出口都清)`, () => {
    const code = fs.readFileSync(path.join(SCRIPTS, file), 'utf8');
    assert.match(code, /from '\.\/e2eCleanup'/, `${file} 没有 import 共享收尾模块`);
    assert.match(code, /\brunE2E\s*\(/, `${file} 的顶层出口不是 runE2E —— 异常出口会漏掉清理`);
    assert.doesNotMatch(code, /^main\(\)/m,
      `${file} 里还留着裸的 main() 顶层调用 —— 那条路径绕过了 runE2E 的收尾`);
  });
}

test('⑤ `self-contained` 那一档,机器复核异常路径上真的有清理', () => {
  const bad: string[] = [];
  for (const file of CLEANUP_SELF_CONTAINED) {
    const s = scanCleanup(path.join(SCRIPTS, file));
    if (s.errorPathMutations === 0) bad.push(file);
  }
  assert.deepEqual(bad, [],
    '这些登记成「自己收尾」,但异常路径(catch / finally)上一处改库动作都没有 —— '
    + `要么补上收尾,要么改档位:${bad.join('、')}`);
});

test('⑥ `self-contained-via-helper` 点名的函数真的出现在异常路径上', () => {
  for (const { file, helper: fn } of CLEANUP_SELF_VIA_HELPER) {
    const s = scanCleanup(path.join(SCRIPTS, file));
    assert.ok(s.errorPathNames.has(fn),
      `${file} 登记说靠 ${fn}() 收尾,但异常路径上并没有调用它 —— 登记过期了`);
  }
});

// ── ⑦ 反方向:`n/a` 不许被要求清理 ──────────────────────────────────────────
test('⑦ `n/a` 那一档里确实装着「异常路径零清理」的脚本,而它们不该红', () => {
  const silent = na.filter((f) => scanCleanup(path.join(SCRIPTS, f)).errorPathMutations === 0);
  // 这条前置断言是本守卫的**形状证明**:如果哪天有人把 ⑤ 那条循环从
  // `CLEANUP_SELF_CONTAINED` 改成「全部 test-only 脚本」,这些脚本会被一起要求清理 ——
  // 而实机验收夹具(造出来给人在浏览器里点的)一旦自动清理就等于废掉。
  assert.ok(silent.length >= 10,
    `n/a 档里只有 ${silent.length} 个脚本异常路径零清理 —— 这一档的存在意义正是「它们不需要清」`);
});

test('⑧ `n/a` 与 `tracked` 的理由不许留白、不许写「同上」', () => {
  for (const { file, why } of [...CLEANUP_NOT_APPLICABLE, ...CLEANUP_TRACKED]) {
    assert.ok(why.length >= 12, `${file} 的理由太短:${why}`);
    assert.doesNotMatch(why, /^(同上|见上|运维脚本|夹具)[。.]?$/,
      `${file} 的理由等于没写 —— 随手可加的豁免等于没有守卫`);
  }
});

test('⑨ 共享收尾模块自己的三条口径还在', () => {
  const code = fs.readFileSync(path.join(SCRIPTS, 'e2eCleanup.ts'), 'utf8');
  // 清理失败只打印,绝不抛 —— 否则原始错误会被清理错误盖掉(纪律 ②ᵉ)
  assert.match(code, /catch \(e\) \{\s*\n\s*console\.error\(`⚠️ 夹具清理失败/,
    'runCleanups 的清理失败必须被吞掉并打印');
  // 幂等靠「把队列取出来跑」,不是靠一个「已经跑过」的布尔标志
  assert.match(code, /pending\.splice\(0\)/, 'runCleanups 必须 splice 取出队列(幂等 + 允许后续再登记)');
  // 删除面由 schema 自动枚举,不手写表清单(2026-09-27 起整份在 tenantPurgeScope.ts,
  // 与运维 CLI purge-tenants 共用;覆盖是否完整由 test/tenantPurgeScope.test.ts 对照 schema 原文钉)
  assert.match(fs.readFileSync(path.join(SCRIPTS, 'tenantPurgeScope.ts'), 'utf8'), /Prisma\.dmmf\.datamodel\.models/,
    '删除面必须由 DMMF 枚举,手写表清单必漏');
  assert.match(code, /from '\.\/tenantPurgeScope'/, 'e2eCleanup 没有用共享删除面');
});

// ── ⑩–⑫ runE2E 的用户不许自己退出进程(2026-09-13,同战役 T02)─────────────────
// ④ 只钉了「顶层是 runE2E」,没钉「main 里自己 `process.exit`」。而 `runE2E` 的收尾挂在
// `main()` resolve 之后 —— 进程在那之前就退了,**成功那条出口的清理从来轮不到**,只有抛异常才清。
// 实撞:三个脚本 main 结尾都留着 `process.exit(failed)`,正常跑完把共享夹具的每日上限停在 1、
// 攒下一批玩家与对照租户,聚合器于是停在「密码找回 E2E」,后面几十步一步没跑。
//
// 走 AST 不 grep:注释里解释「为什么不许 exit」是常态(这几个脚本自己就写着),字符串里也可能出现,
// 全文 grep 会假红;而 `.then(process.exit)` 这种**不带括号**的写法 grep `process.exit(` 又会漏。
// 判据是「源码里有没有对 `process.exit` 的引用」,调用与当值传一起算。

/** 源码里每一处 `process.exit` 引用的行号(1 起)。注释与字符串天然不算。 */
function processExitLines(src: string): number[] {
  const sf = ts.createSourceFile('x.ts', src, ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  (function walk(n: ts.Node): void {
    const isProcess = (e: ts.Expression) => ts.isIdentifier(e) && e.text === 'process';
    if ((ts.isPropertyAccessExpression(n) && isProcess(n.expression) && n.name.text === 'exit')
        || (ts.isElementAccessExpression(n) && isProcess(n.expression)
          && ts.isStringLiteralLike(n.argumentExpression) && n.argumentExpression.text === 'exit')) {
      lines.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
    }
    ts.forEachChild(n, walk);
  })(sf);
  return lines;
}

/** 顶层语句里调了 `runE2E(...)` = 这个脚本的出口交给了共享收尾。 */
function usesRunE2E(src: string): boolean {
  const sf = ts.createSourceFile('x.ts', src, ts.ScriptTarget.Latest, true);
  return sf.statements.some((s) => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression)
    && ts.isIdentifier(s.expression.expression) && s.expression.expression.text === 'runE2E');
}

const RUN_E2E_USERS = fs.readdirSync(SCRIPTS)
  .filter((f) => f.endsWith('.ts') && usesRunE2E(fs.readFileSync(path.join(SCRIPTS, f), 'utf8')))
  .sort();

test('⑩ 扫描面没塌 —— runE2E 用户有下限,且登记为 tracked 的每一个都在集合里', () => {
  // 前置断言:集合取空的话,⑪ 一条都不生成、⑫ 之外全绿(纪律 ②ᶻ″)。
  assert.ok(RUN_E2E_USERS.length >= 5, `只认出 ${RUN_E2E_USERS.length} 个 runE2E 用户:${RUN_E2E_USERS.join('、')}`);
  for (const f of [...tracked, 'e2e-password-reset.ts', 'e2e-login-alert.ts', 'e2e-category-override.ts']) {
    assert.ok(RUN_E2E_USERS.includes(f), `${f} 应当是 runE2E 用户,但扫描没认出来 —— 判定器坏了,或它的出口被换掉了`);
  }
});

// 逐个文件各一条(纪律 ②⁷):合并成一条的话,报错只点第一个,修完才看见下一个。
for (const file of RUN_E2E_USERS) {
  test(`⑪ ${file}:runE2E 用户不许自己 process.exit`, () => {
    const hits = processExitLines(fs.readFileSync(path.join(SCRIPTS, file), 'utf8'));
    assert.deepEqual(hits, [],
      hits.map((l) => `scripts/${file}:${l}`).join('、')
      + ' 引用了 process.exit —— runE2E 的用户只许设 `process.exitCode` 后返回(前置失败就抛错),'
      + '否则进程在 main 返回之前就退了,runE2E 的收尾轮不到:正常跑完不清夹具,只有抛异常才清');
  });
}

test('⑫ 判定器自证:代码里的引用算,注释与字符串里的不算', () => {
  const src = [
    '// process.exit(1) —— 行注释不算',
    '/* process.exit(1) 块注释不算 */',
    '/** 文档注释里写 process.exit(failed) 也不算 */',
    "const s = 'process.exit(1)'; const t = `process.exit(${1})`;",
    'process.exitCode = 1;',
    'if (x) process.exit(1);',
    'p.then(process.exit);',
    "process['exit'](2);",
  ].join('\n');
  assert.deepEqual(processExitLines(src), [6, 7, 8]);
  assert.equal(usesRunE2E('import { runE2E } from "./e2eCleanup";\nrunE2E(main, "x");'), true);
  assert.equal(usesRunE2E('// runE2E(main)\nmain().catch(() => {});'), false);
});
