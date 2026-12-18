import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// ── 部署前必须先看一眼工作树干不干净(T12,2026-09-05)────────────────────────
//
// 2026-09-05 实测:本机 :3000 上的实例自报版本 `304765c-dirty` —— 它是从一棵带着
// 未提交改动的工作树里构建出来的,而当时这棵树上同时有三个会话在写。那些在途代码
// 就这么被一起构建、被起了起来,跑了约 11 小时,**没有人决定过要部署它们**。
//
// 这个缺陷的形态是**静默**的:健康检查自称 healthy、页面一切正常,唯一线索是
// `/api/health` 里那个没人会去读的 `-dirty` 后缀。
//
// 本文件守的**不是「有没有这段代码」,是「它在不在正确的位置」**:
// 闸的全部价值来自它排在「停实例」**之前** —— 挪到后面,拒绝的代价立刻从
// 「什么都没发生」变成「线上停了十几分钟再告诉你不能部署」,而那正是 2026-08-05
// 那次事故的形状(见 `.claude/rules/change-discipline.md`「构建 = 会成功」那一行)。
// 所以下面那条 `gate < stop` 是本文件的承重断言,证伪时必须靠挪位置就能让它红。

const src = () => readFileSync('scripts/deploy.mjs', 'utf8');

const GATE = "step('工作树干净核对";
const STOP = "step('停止本机 next 实例')";
// 内容断言只切**本闸自己那一块**(到下一个闸的第一句为止)。
// 一路切到 STOP 是不行的:中间还夹着「前置检查」那一块,而它自己合法地用着 `die(`
// 与 `DEPLOY_SKIP_CHECKS` —— 证伪时实测把本闸的 `die` 降级成 `console.warn`,
// 宽片段下守卫**照样全绿**(纪律 ②′:守的是「这一段里还剩至少一处」)。
const BLOCK_END = "const skipChecks";
const gateBlock = () => regionFrom(src(), GATE, BLOCK_END, '工作树干净闸');

test('工作树干净闸排在**停实例之前** —— 挪到后面,拒绝的代价就变成一次停机', () => {
  const s = src();
  const gate = s.indexOf(GATE);
  const stop = s.indexOf(STOP);
  const build = s.indexOf("step('构建");
  assert.ok(gate > 0, '部署脚本里没有工作树干净核对 —— 带着未提交改动的构建会照常上线');
  // 前置断言:锚点还在。找不到停机/构建那两步的话,下面的顺序断言就是在空转
  assert.ok(stop > 0 && build > 0, '前置断言:没找到停机/构建那两步,守卫已失去目标');
  assert.ok(gate < stop,
    '工作树核对排在停实例**之后** —— 那就白装了:拒绝的时候线上已经停了,\n'
    + '而这个闸的全部意义是「验不过就根本不停机」(2026-08-05 事故换来的位置)');
  assert.ok(stop < build, '前置断言:停 → 建 的顺序被改了,本文件的坐标系已经不成立');
});

test('判据是 `git status --porcelain`,与健康检查打 `-dirty` 用的是同一条', () => {
  const seg = gateBlock();
  assert.match(seg, /'status', '--porcelain'/,
    '闸没有真的去问 git —— 判据必须与 gen-build-info.ts 打 `-dirty` 那条一致,\n'
    + '各写一遍会出现「闸放行了、而 /api/health 说 dirty」这种自相矛盾');
  assert.match(seg, /\bdie\(/,
    '判定完没有 die —— 只打印警告的话它是提示不是闸,事故立刻可以重演');
});

test('拒绝时要**列出脏路径**,不能只说一句「工作树不干净」', () => {
  const seg = gateBlock();
  // 这棵树上常有四五个会话在写:不列路径,人判断不出那是不是自己的东西,
  // 下一步动作就只剩「再跑一次看看」。所以「遍历脏项 → 打出去」这条链要钉住。
  assert.match(seg, /const shown = dirtyEntries\.slice\(/,
    '拒绝分支没有把脏项逐条铺开 —— 只说「不干净」等于让人自己去猜是哪几个文件');
  // 光「拼出来了」不够,还得**真的进拒绝信息**:两者断开的话,清单会算出来然后被丢掉,
  // 而 typecheck 与本文件其余断言都看不出来(纪律 ②⁗:算对了、接错地方)。
  assert.match(seg, /die\(`[\s\S]*\$\{shown\}/,
    '算出来的脏路径清单没有接进 die 的信息里 —— 人看到的仍然只有一句「不干净」');
});

test('逃生口:显式环境变量才生效,且**真的绕过时留在成功输出里**', () => {
  const s = src();
  const seg = gateBlock();
  assert.match(seg, /DEPLOY_ALLOW_DIRTY === '1'/,
    '没有逃生口,或不是显式环境变量 —— 线上躺着而修复还没提交时会没法强发');
  // 留痕必须在**成功**输出里。只在拒绝时说的话,绕过之后就再也看不出
  // 这份构建对应不上任何提交 —— 那正是本闸要拦的形态。
  assert.match(s, /if \(dirtyBypassed\) console\.log/,
    '绕过没有写进成功输出 —— 事后无从知道这份构建带着未提交改动');
  // 且留痕只在真的绕过时出现:树本来就干净时喊一句警告是噪音,喊多了就没人看
  assert.match(seg, /dirtyBypassed = dirtyEntries\.length/,
    '绕过留痕没挂在「真的有脏项」上 —— 干净树也喊警告的话,这行字很快就没人读了');
});

// 「新增的 env 项写进了交接文档」与「只警告清单与 NON_BUILD 逐条同步」已并进
// test/handover.test.ts G1-04 与「逃生口那份清单与 NON_BUILD 逐条同步」(2026-09-11 T09)。

// ── 判据收窄:只拦「进构建」的脏(2026-09-05 当天,PO 拍板)────────────────────
//
// 第一版按「整棵树干净」判。当天就暴露了它在这棵树上的形态:同时有三四个会话在写
// `docs/`,于是全干净在工作时间里基本不会出现 → 每次都拦 → 每次都 `ALLOW_DIRTY=1`
// → 逃生口变成默认动作,闸退化成摆设。而那几项脏文件里 `src/` 一个字节都不脏。
//
// **判定收进 `scripts/buildScope.mjs` 这个无 IO 的纯模块**,下面的断言喂真实的
// porcelain 输出进去跑一遍 —— 源码守卫分不出「字符串还在,但它指的东西变了」
// (纪律 ②ˣ):把两个分支调个个儿、或把 `build.length === 0` 写反,grep 一样命中。

const Z = (...entries: string[]) => entries.map((e) => e + '\0').join('');

test('只有 docs/ 之类不进构建的路径脏 → **放行**,且必须把清单与结论打出来', async () => {
  const { decideDirty } = await import('../scripts/buildScope.mjs');
  // 真实形态:别的战役的 plan、诊断稿、生成的 xlsx —— 全在 docs/,src/ 一个字节都不脏
  const d = decideDirty(Z(' M docs/campaigns/2026-09-03-供应商接入面/诊断.md', '?? docs/prd/notes/x.md', ' M docs/features.xlsx'));
  assert.equal(d.action, 'warn',
    '只有不进构建的路径脏时仍然拦 —— 这棵树上它等于每次都拦,而每次都会被 ALLOW_DIRTY 绕过,\n'
    + '逃生口变成默认动作之后,这道闸就只是个仪式了');
  assert.equal(d.build.length, 0, 'docs/ 被算成了进构建的路径');
  assert.equal(d.other.length, 3, '不进构建的那几项没被数出来 —— 清单会是空的,人看不到判了什么');

  // 放行不等于静默:清单与「构建结果仍对应 HEAD」这句结论都要真的打出去。
  // 少了它,人无从判断这次到底判了什么(与「不是 git 工作区」那一行同理)。
  const seg = gateBlock();
  assert.match(seg, /dirty\.action === 'warn'/, "放行分支不是按 decideDirty 的判定走的");
  assert.match(seg, /for \(const e of dirty\.other\.slice\(/, '放行时没有逐条列出脏路径');
  assert.match(seg, /不进构建.*仍然对应 HEAD/, '放行时没有说清「构建结果仍对应 HEAD」这个结论');
});

test('src/ 等进构建的路径脏 → **仍然拒绝**(闸的本体不许被这次收窄放掉)', async () => {
  const { decideDirty, affectsBuild } = await import('../scripts/buildScope.mjs');
  assert.equal(decideDirty(Z(' M src/lib/deposits.ts')).action, 'block',
    'src/ 脏了还放行 —— 那就把这道闸整个拆了:构建出来的东西对应不上任何提交');
  // docs/ 与 src/ 混着脏时,**按 src/ 那一半判**(拦),不能被「大部分是文档」冲淡
  const mixed = decideDirty(Z(' M docs/a.md', ' M src/lib/deposits.ts'));
  assert.equal(mixed.action, 'block', '混合脏时被文档冲淡成了放行');
  assert.equal(mixed.build.length, 1, '拒绝信息里列的应该只有进构建的那一项');
  assert.equal(mixed.other.length, 1, '不进构建的那一项应该单独数出来、告诉人不必处理');
  // 逃生口仍在,且语义是「连进构建的脏也放」
  assert.equal(decideDirty(Z(' M src/lib/deposits.ts'), { allowDirty: true }).action, 'bypass',
    'DEPLOY_ALLOW_DIRTY 失效了 —— 线上躺着而修复还没提交时会没法强发');

  // PO 点名的最小拦截面逐条钉住(纪律 ②⁷:合并成一条 `some` 的话,
  // 删掉其中一个照样绿)。判据是「这个路径会不会影响 next build 的产物或运行时」。
  for (const p of [
    'src/app/page.tsx',            // 应用代码
    'prisma/schema.prisma',        // build 第一步就是 prisma generate
    'scripts/worker.mjs',          // prebuild 与常驻 worker 都从这里跑(2026-09-12 由 watch-chain.mjs 改名)
    'public/logo.png',             // next 直接对外发的静态资源
    'package.json', 'package-lock.json',
    'tsconfig.json',
    'next.config.mjs',
    'tailwind.config.ts', 'postcss.config.mjs',   // 决定产物里的 CSS
    'vendor/server-only/package.json',            // 它是 package.json 里的一个真依赖
    '.env.example',                // 环境契约:加了新必需变量时会与读它的代码同批动
    'ecosystem.config.js',         // 自托管的运行时进程配置
    'middleware.ts',               // 根目录新增的 next 约定文件:名单式判据的经典漏项
  ]) {
    assert.equal(affectsBuild(p), true, `\`${p}\` 被判成了「不进构建」—— 它脏了会被放行`);
  }
});

test('闸与 build-info 的 `-dirty` 判据**同源**(两处不许各写一份路径表)', async () => {
  const gate = src();
  const gen = readFileSync('scripts/gen-build-info.ts', 'utf8');
  assert.match(gate, /from '\.\/buildScope\.mjs'/,
    '部署闸没有从共用模块取判据 —— 各写一遍会出现「闸放行了、而 /api/health 说 dirty」');
  assert.match(gen, /from '\.\/buildScope\.mjs'/,
    'gen-build-info 没有从共用模块取判据 —— 同一次部署会给出两个互相打架的结论');
  // 旧写法「porcelain 输出非空 = dirty」必须已经不在了:它与收窄后的闸直接冲突
  assert.doesNotMatch(gen, /--porcelain'\)\s*!==\s*''/,
    'gen-build-info 还在按「整棵树非空」打 -dirty —— 只有 docs/ 脏时闸放行而它照打,自相矛盾');
  // 光「都 import 了」不够,还得**同一份输入得出同一个结论**(纪律 ②⁗:接线才是承重的)
  const { decideDirty, splitDirty } = await import('../scripts/buildScope.mjs');
  const docsOnly = Z(' M docs/a.md');
  assert.equal(decideDirty(docsOnly).action, 'warn', '闸这一侧:只脏 docs/ 应放行');
  assert.equal(splitDirty(docsOnly).build.length, 0,
    'build-info 这一侧:只脏 docs/ 时不应打 -dirty —— 两侧结论必须一致');
});

test('脏项解析用 `-z`:中文路径不会被 git 加引号转义成一条不存在的路径', async () => {
  const { parsePorcelainZ } = await import('../scripts/buildScope.mjs');
  // 本仓库 docs/campaigns 下全是中文路径,默认 porcelain 会输出 `"docs/\346\226\207..."`
  assert.match(src(), /'--porcelain', '-z'/, "闸没有用 `-z` —— 中文路径会被加引号,列给人看的是转义串");
  const r = parsePorcelainZ(Z(' M docs/战役/plan.md'));
  assert.equal(r[0].path, 'docs/战役/plan.md', '中文路径被切坏了');
  // 重命名在 `-z` 下是「新路径 + 旧路径」两条,旧路径同样要判(src/ → docs/ 也是动了构建面)
  const rn = parsePorcelainZ(Z('R  docs/new.md', 'src/old.ts'));
  assert.deepEqual(rn.map((e) => e.path), ['docs/new.md', 'src/old.ts'],
    '重命名的旧路径没被解析出来 —— 把文件从 src/ 改名到 docs/ 会被整条放行');
});

test('porcelain 输出不许被 trim —— 前导空格是状态字段,吃掉它每条路径都会错位一个字符', async () => {
  const { parsePorcelainZ } = await import('../scripts/buildScope.mjs');
  // 2026-09-05 干跑实撞:`gen-build-info.ts` 当时对输出做了 `.trim()`,` M docs/plan.md`
  // 变成 `M docs/plan.md` → 切出来的路径是 `ocs/plan.md` → 不命中 `docs/` → 被判成
  // 进构建 → **闸放行了而它照打 `-dirty`**,正是这次改动要消灭的那种自相矛盾。
  // 单测当时没抓到,因为它喂的是手写的、已经「干净」的输入 —— 只有真的跑一遍才撞得到。
  assert.throws(() => parsePorcelainZ(' M docs/plan.md\0'.trim()), /trim/,
    '错切时不炸而是硬切下去 —— 结果是两处判据给出打架的结论,且没有任何信号');
  // 正常形状照旧解析(前置:上面那条不是靠「什么都抛」通过的)
  assert.equal(parsePorcelainZ(' M docs/plan.md\0')[0].path, 'docs/plan.md');

  // 接线:build-info 那一侧必须显式要求「不 trim」
  const gen = readFileSync('scripts/gen-build-info.ts', 'utf8');
  assert.match(gen, /tryGit\('status --porcelain -z', false\)/,
    'gen-build-info 又在 trim porcelain 输出了 —— 第一条脏路径会被错切一个字符');
});
