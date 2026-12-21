import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  extractSpecifiers, resolveCandidates, missingTargets, isScanned, indexFileList, indexContents,
  SKIP_ENV, SKIP_MARK, CANDIDATE_SUFFIXES,
} from '../scripts/staged-imports-resolve.mjs';
import { repoShape, revPath } from '../scripts/repo-shape.mjs';

// 暂存文件 import 可解析检查(教训 L-16)的守卫。
//
// 判定口径抽在无 IO 的纯函数里,这里**喂真实形状**跑一遍(纪律 ②ˣ)。「真实形状」第一条
// 直接拿 `git show HEAD:src/lib/clientIp.ts` 的原文 —— 它就是 3082b59 那次漏 add 时,
// 指着不存在文件的那个 import 所在的文件。
//
// ⚠️ 本文件自己也会被这道检查扫(它在 test/ 下)。所以下面凡是合成的 import 例句,
// 一律写成**数组里的字符串**再 join —— 它顺带验证了口径②(只认语句位置)。
//
// **勘误(2026-09-12)**:这段原来还写着「不写成多行模板字符串 —— 模板字符串里每一行都顶格以
// `import` 开头,会被当成本文件的真 import 去解析,当场误拒自己的提交」。那句描述的是**缺陷**,
// 不是约定:提取口径只处理了单行字符串,多行模板字符串里的例句确实会被当语句 —— 而文件头第 23 行
// 承诺的是「不认字符串或注释里的例句」,两者对不上。缺陷已修(`advanceTemplateStack`),
// 下面⑮**故意**用多行模板字符串写例句:本文件在扫描面里,那段例句于是同时是守卫⑨「零误拒」的
// 端到端样本 —— 口径要是退回去只认单行,⑮ 与⑨ 会一起红。

// 取 `HEAD:<路径>` 一律经 `revPath` 补仓库前缀(L-215,2026-12-19 T00c)。
// ⚠️ 原来写死 `HEAD:src/lib/clientIp.ts` —— `<rev>:<路径>` 相对的是 **git 根**,不是项目根;
// 项目在 git 子目录(本仓库导入后的形状:git 根在上一层、项目在 `betting/`)时它取不到文件,
// ① 恒红在「exists, but not 'src/lib/clientIp.ts'」上,与被测脚本对不对毫无关系。
// 补前缀不放宽任何断言:项目在 git 根时前缀为空串,取到的仍是同一个对象。
const PREFIX = repoShape().prefix;

const HOOK = 'scripts/staged-imports-resolve.mjs';
const ENTRY = 'scripts/commit-msg-checks.mjs';
const L04 = 'scripts/changelog-completeness.mjs';

test('① 真实形状:HEAD 上的 src/lib/clientIp.ts 取得出 ./clientIpSpec(多行 import,from 在 `}` 那一行)', () => {
  const real = execFileSync('git', ['show', revPath('HEAD', PREFIX, 'src/lib/clientIp.ts')], { encoding: 'utf8' });
  assert.ok(real.length > 500, '前置:拿到的原文太短,多半不是那个文件');
  const specs = extractSpecifiers(real);
  assert.ok(specs.includes('./clientIpSpec'), `没取出 ./clientIpSpec,取到的是:${specs.join(', ')}`);
  // 只喂到多行 import 的末行为止(切掉后面那句 `export { normalizeIp } from './clientIpSpec'`)——
  // 否则两行指向同一个文件、去重后分不清是哪一行命中的。第一版的 `}` 分支正是这样被盖住的。
  const multiEnd = real.indexOf("} from './clientIpSpec';");
  assert.ok(multiEnd > 0, '前置:真实文件里那个多行 import 不见了');
  const upToMulti = real.slice(0, multiEnd + "} from './clientIpSpec';".length);
  assert.doesNotMatch(upToMulti, /export \{ normalizeIp \}/, '前置:切片里不该还有那句 export-from');
  assert.deepEqual(extractSpecifiers(upToMulti), ['./clientIpSpec'], '多行 import(from 在 `}` 那一行)没被认出来');
  // 解析:候选里必须有那个真实存在的文件
  const cands = resolveCandidates('src/lib/clientIp.ts', './clientIpSpec');
  assert.ok(cands.includes('src/lib/clientIpSpec.ts'), `候选里没有 src/lib/clientIpSpec.ts:${cands.join(', ')}`);
  assert.ok(existsSync('src/lib/clientIpSpec.ts'), '前置:那个文件在仓库里得真的存在');
});

test('② 合成形状:多行 import · 动态 import · @/ 别名 · 副作用 import · export-from', () => {
  const text = [
    'import {',
    '  a,',
    '  type B,',
    "} from './multi';",
    "import './side-effect.css';",
    "export * from '../up/re-export';",
    "export { x } from '@/lib/aliased';",
    'async function f() {',
    "  const { y } = await import('./dynamic');",
    "  return import('@/lib/dyn-alias');",
    '}',
  ].join('\n');
  assert.deepEqual(extractSpecifiers(text), [
    './multi', './side-effect.css', '../up/re-export', '@/lib/aliased', './dynamic', '@/lib/dyn-alias',
  ]);
});

test('③ 裸包名一律不认(react / zod / server-only / node:fs)', () => {
  const text = [
    "import React from 'react';",
    "import { z } from 'zod';",
    "import 'server-only';",
    "import { readFileSync } from 'node:fs';",
    "const m = await import('next/navigation');",
  ].join('\n');
  assert.deepEqual(extractSpecifiers(text), []);
});

test('④ 字符串与注释里的例句不认(全仓真有几处测试把 import 例句当数据)', () => {
  const text = [
    "// 以免既有的十几处 `from '@/components/lobby/LobbySections'` 全要改。",
    '/* 块注释里的',
    "   import { x } from './in-block-comment';",
    '*/',
    "for (const banned of ['decryptSecret', \"from './secretBox'\"]) {}",
    "const fake = [\"import { c } from './real-one';\", \"export { d } from './real-two';\"];",
    "const quoted = \"await import('./quoted-dynamic')\";",
    "const bt = `return import('./in-template')`;",
    "import { real } from './really-imported';",
  ].join('\n');
  assert.deepEqual(extractSpecifiers(text), ['./really-imported']);
});

test('⑤ 带后缀的 .mjs 相对引用:原样候选排第一,能命中真实文件', () => {
  const cands = resolveCandidates('test/deployPipeline.test.ts', '../scripts/release-notes-env.mjs');
  assert.equal(cands[0], 'scripts/release-notes-env.mjs');
  assert.ok(existsSync('scripts/release-notes-env.mjs'), '前置:那个真实文件得在');
});

test('⑥ 候选清单:原样 · +.ts/.tsx/.js/.mjs/.d.ts · /index.ts /index.tsx;.js 结尾另试 .ts/.tsx;@/ 落到 src/', () => {
  assert.deepEqual(CANDIDATE_SUFFIXES, ['', '.ts', '.tsx', '.js', '.mjs', '.d.ts', '/index.ts', '/index.tsx']);
  assert.deepEqual(resolveCandidates('src/lib/a.ts', './b'), [
    'src/lib/b', 'src/lib/b.ts', 'src/lib/b.tsx', 'src/lib/b.js', 'src/lib/b.mjs', 'src/lib/b.d.ts', 'src/lib/b/index.ts', 'src/lib/b/index.tsx',
  ]);
  assert.ok(resolveCandidates('src/app/x/page.tsx', '@/lib/prisma').includes('src/lib/prisma.ts'));
  assert.ok(resolveCandidates('src/lib/a.ts', '../components/ui/Modal').includes('src/components/ui/Modal.tsx'));
  const js = resolveCandidates('src/lib/a.ts', './b.js');
  assert.ok(js.includes('src/lib/b.ts') && js.includes('src/lib/b.tsx'), `.js 结尾没试 .ts/.tsx:${js.join(', ')}`);
});

test('⑦ 判据两个方向:目标不在索引 → 拒(并分清「没 add」与「不存在」);都在 → 过', () => {
  const staged = [{ path: 'src/lib/clientIp.ts', text: "import { a } from './clientIpSpec';\nimport { b } from './typo';" }];
  const index = ['src/lib/clientIp.ts', 'src/lib/other.ts'];
  const inTree = (p: string) => p === 'src/lib/clientIpSpec.ts'; // 文件在工作树里、没 add
  assert.deepEqual(missingTargets(staged, index, inTree), [
    { file: 'src/lib/clientIp.ts', spec: './clientIpSpec', kind: 'unstaged', hint: 'src/lib/clientIpSpec.ts' },
    { file: 'src/lib/clientIp.ts', spec: './typo', kind: 'absent' },
  ]);
  // 两个都进了索引 → 过
  assert.deepEqual(missingTargets(staged, [...index, 'src/lib/clientIpSpec.ts', 'src/lib/typo.ts'], inTree), []);
  // 目录 index 形态也算命中
  assert.deepEqual(missingTargets([{ path: 'src/a.ts', text: "import x from './dir';" }], ['src/dir/index.ts'], () => false), []);
});

test('⑧ 扫描面:src/ test/ scripts/ 下的 .ts .tsx .mjs .js;docs/ prisma/ 与别的后缀不扫', () => {
  for (const f of ['src/lib/a.ts', 'src/app/page.tsx', 'scripts/x.mjs', 'test/y.test.ts', 'scripts/z.js']) assert.ok(isScanned(f), f);
  for (const f of ['docs/docs-check.mjs', 'prisma/seed.ts', 'src/app/globals.css', 'package.json', 'ecosystem.config.js']) assert.ok(!isScanned(f), f);
});

test('⑨ 全仓索引扫一遍:零误拒(新写法进来就会在这里红,别把它当噪音关掉)', () => {
  const index = indexFileList();
  const files = index.filter(isScanned);
  assert.ok(files.length >= 800, `只扫到 ${files.length} 个文件 —— 扫描面塌了`);
  const contents = indexContents(files);
  let specCount = 0;
  const staged = files.map((p: string) => {
    const text = contents.get(p);
    assert.ok(text != null, `索引里取不到 ${p}`);
    specCount += extractSpecifiers(text).length;
    return { path: p, text };
  });
  assert.ok(specCount >= 3000, `全仓只取到 ${specCount} 个本地 specifier —— 提取口径多半失效了(2026-09-05 实测 3760)`);
  const misses = missingTargets(staged, index, (p: string) => existsSync(p));
  assert.deepEqual(misses, [], '索引里已有的文件之间不该有解析不到的 import —— 要么是新形态要补候选,要么真的有人漏 add 了');
});

test('⑩ 索引批量读:没有的路径映射为 null,不抛', () => {
  const m = indexContents(['src/lib/clientIp.ts', 'src/definitely/not/here.ts']);
  assert.ok((m.get('src/lib/clientIp.ts') ?? '').includes('clientIpSpec'));
  assert.equal(m.get('src/definitely/not/here.ts'), null);
});

test('⑪ 逃生口:要显式写,且留痕是脚本自己加的(不靠人记得)', () => {
  const src = readFileSync(HOOK, 'utf8');
  assert.equal(SKIP_ENV, 'SKIP_IMPORT_CHECK');
  assert.equal(SKIP_MARK, '[skip-import-check]');
  assert.match(src, /appendFileSync\(msgFile,[^)]*SKIP_MARK/,
    '逃生口不再往提交说明里写留痕 —— 那就退回到"靠人记得在说明里写一句"');
});

test('⑫ 脚本头部写明了「解析只做几个候选,不是完整 module resolution」与它会漏什么', () => {
  const src = readFileSync(HOOK, 'utf8');
  assert.match(src, /不是\*\*完整的 module resolution/, '「不是完整 module resolution」那段不见了');
  assert.match(src, /它会漏什么,明写/, '「会漏什么」那段不见了 —— 下一个人会把漏拦当成缺陷去"补全"');
  assert.match(src, /为什么装成 `commit-msg` 而不是 `pre-commit`/, '「为什么是 commit-msg」那段不见了');
});

test('⑬ 主模块判定不许用 argv[1] 后缀 —— 经软链调起时 argv[1] 是软链名,main() 会静默不跑(两个脚本都钉)', () => {
  // 2026-09-05 实测:`ln -sf ../scripts/real.mjs hooks/link && ./hooks/link` → argv[1] 以 link 结尾。
  // 按交接文档原来那条命令装上的 L-04 钩子,一次检查都没做过。
  for (const f of [HOOK, L04]) {
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /process\.argv\[1\]\.endsWith\(/, `${f} 又回到了 argv[1].endsWith 判定`);
    assert.match(src, /realpathSync\(process\.argv\[1\]\) === fileURLToPath\(import\.meta\.url\)/, `${f} 的主模块判定不是 realpath 比对`);
  }
});

test('⑭ 统一入口:依次跑两道,任一非 0 即拒;package.json 的 check:imports 指向第二道', () => {
  const entry = readFileSync(ENTRY, 'utf8');
  assert.match(entry, /^#!\/usr\/bin\/env node/, '统一入口没有 shebang,软链到 .git/hooks 后跑不起来');
  assert.match(entry, /CHECKS = \['changelog-completeness\.mjs', 'staged-imports-resolve\.mjs'\]/, '两道检查的清单变了');
  assert.match(entry, /if \(failed > 0\) \{[\s\S]*process\.exit\(1\)/, '任一非 0 不再拒绝提交');
  assert.doesNotMatch(entry, /process\.argv\[1\]\.endsWith\(/, '统一入口不许做 argv[1] 后缀判定(它就是被软链调起的那个)');

  // 「交接文档 §3 装的是统一入口、不留旧命令、说了第二道拦什么;§4 表里有 check:imports」
  // 已并进 test/handover.test.ts G1-32 ~ G1-35(2026-09-11 T09)。

  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts['check:imports'], `node ${HOOK}`);
});

// ── 2026-09-12 T13b:多行模板字符串里的例句 ──────────────────────────────────────────

/** T13 那份触发误拒的脚本。合入后直接读仓库里的;还没合入时回退到它的提交。 */
const T13_SCRIPT = 'scripts/scan-zod-strip.mjs';
const T13_COMMIT = 'ef0c036d';

test('⑮ 多行模板字符串里的 import 例句不认(行首规则看不出它在反引号里 —— 2026-09-12 实撞的误拒)', () => {
  // 这里**故意**用多行模板字符串写例句(见文件头勘误):外层模板里的 \` 是转义反引号,
  // 不该翻转状态 —— 顺带把转义那一支也验了。
  const text = `const sample = \`
import { z } from 'zod';
import { saveFx, type FxConfig } from '@/lib/fx';
export { helper } from './never-imported';
await import('./dyn-in-template');
\`;
import { real } from './really-imported';`;
  const specs = extractSpecifiers(text);
  assert.ok(
    !specs.includes('@/lib/fx') && !specs.includes('./never-imported') && !specs.includes('./dyn-in-template'),
    `多行模板字符串里的 import 例句被当成了语句(口径②的第二半没生效):${specs.join(', ')}`,
  );
  assert.ok(
    specs.includes('./really-imported'),
    `模板闭合之后那句真 import 没取出来 —— 反引号配对写反了,模板永远不收口:${specs.join(', ')}`,
  );
  assert.deepEqual(specs, ['./really-imported']);
});

test('⑯ 真实形状:T13 的 scan-zod-strip.mjs —— 自检样例里那句 @/lib/fx 不是它自己的 import', () => {
  let src: string;
  if (existsSync(T13_SCRIPT)) src = readFileSync(T13_SCRIPT, 'utf8');
  else {
    try { src = execFileSync('git', ['show', revPath(T13_COMMIT, PREFIX, T13_SCRIPT)], { encoding: 'utf8' }); }
    catch { throw new Error(`取证对象没了:工作树里没有 ${T13_SCRIPT},${T13_COMMIT} 也取不到。T13 合入后这里会读仓库里的那份;若 T13 被放弃,把本条换成别的含「多行模板字符串里写 import 例句」的真实文件。`); }
  }
  assert.ok(src.length > 10000, '前置:拿到的原文太短,多半不是那个文件');
  assert.match(src, /import \{ saveFx, type FxConfig \} from '@\/lib\/fx';/, '前置:那句触发误拒的例句不在了 —— 取证对象变了');
  // 它的真 import 全是裸包名(typescript / node:fs / node:path / node:os),本地 specifier 一个都不该有。
  assert.deepEqual(
    extractSpecifiers(src), [],
    'selftest 写进模板字符串的那段样例源码被当成了脚本自己的 import —— 守卫⑨「零误拒」会因此红,T13 的提交被拒',
  );
});

test('⑰ 代码区里落单的反引号不算模板起点:正则字面量 · 行内 // 注释(实测逼出来的两支,别删)', () => {
  // 真实形状:`test/gameHall.test.ts:167` 有 /href={`#cat-/ —— 正则字面量里一个落单的反引号。
  // 第一版没认正则,状态从那行起卡在「模板内」,把同文件后面那条真的动态 import 整条漏掉了
  // (全仓 4832 → 4830,两个文件各少一条)。这是**少拦**:守卫⑨ 判的是误拒,一条都不会红。
  const real = readFileSync('test/gameHall.test.ts', 'utf8');
  assert.match(real, /!\/href=\{`#cat-\//, '前置:那个「正则里的反引号」不在了 —— 取证对象变了,换一处');
  assert.ok(
    extractSpecifiers(real).includes('../src/components/aurora/gameRoutes'),
    '正则字面量里的反引号被当成了模板起点,把它后面的真 import 吞掉了',
  );

  // 合成形状:正则 · 行内注释 · 单双引号里的反引号,三种落单反引号各一行,后面那句真 import 都得取得出来
  for (const [why, decoy] of [
    ['正则字面量', 'const re = /x`y/;'],
    ['行内 // 注释', 'const n = 1; // 这里提一句 ` 反引号'],
    ['单引号字符串', "const s = '一个 ` 反引号';"],
    ['双引号字符串', 'const d = "一个 ` 反引号";'],
  ]) {
    const specs = extractSpecifiers([decoy, "import { real } from './after-decoy';"].join('\n'));
    assert.deepEqual(specs, ['./after-decoy'], `${why}里落单的反引号把后面的真 import 吞掉了`);
  }
});
