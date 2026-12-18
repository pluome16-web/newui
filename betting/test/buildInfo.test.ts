import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { BUILD_INFO_FILE, UNKNOWN_BUILD, parseBuildInfo } from '../src/lib/buildInfo';

// `/api/health` 的版本身份证(2026-08-15)。运维靠它确认「跑起来的是不是我刚发的版本」——
// 本项目栽过:实例没起来而 curl 返回 200,那是另一个旧进程(纪律 ①′)。
//
// ── 这一组为什么是行为断言,不是 grep ──────────────────────────────────────
// 第一版写成了源码守卫(「两边都出现过这个文件名」「这段里出现过 unknown」),
// **证伪时两条都没红**:
// ① 文件名那条 —— 生成脚本的**注释里**就写着它,改掉真正的字面量照样命中(纪律 ②ʸ);
// ② unknown 那条 —— 回退分支上一行也有一个 `|| 'unknown'`,删掉兜底照样命中(纪律 ②⁷)。
// 现在文件名与解析口径都收进 `lib/buildInfo`,写入端与读取端**共用同一个常量**
// (漂移不可能发生,不需要守卫),而判定喂真实输入跑一遍。

test('正常内容:原样返回 commit 与 builtAt', () => {
  const r = parseBuildInfo('{"commit":"abc1234","builtAt":"2026-08-15T00:00:00.000Z"}');
  assert.equal(r.commit, 'abc1234');
  assert.equal(r.builtAt, '2026-08-15T00:00:00.000Z');
});

test('**读不到文件时如实回 unknown,不编一个**', () => {
  // 编出来的版本号比没有更糟:运维会据此认为发布成功了。
  assert.deepEqual(parseBuildInfo(null), UNKNOWN_BUILD);
  assert.equal(UNKNOWN_BUILD.commit, 'unknown');
});

test('**坏内容不许抛** —— 健康接口是探针,读不到版本不能让它 500', () => {
  // 抛出去的话编排系统会判实例已死,把一个显示问题升级成故障。
  for (const bad of ['', '不是 JSON', '{', 'null', '[]', '{"commit":123}', '{"commit":"   "}']) {
    const r = parseBuildInfo(bad);
    assert.equal(typeof r.commit, 'string', `输入 ${JSON.stringify(bad)} 时 commit 不是字符串`);
    assert.ok(r.commit.length > 0);
  }
  assert.equal(parseBuildInfo('{"commit":"   "}').commit, 'unknown', '空白值要当没有,不能报一个空版本');
});

test('**半个值不许放行**:只有 commit 没有 builtAt 时,缺的那个回落 unknown', () => {
  const r = parseBuildInfo('{"commit":"abc1234"}');
  assert.equal(r.commit, 'abc1234');
  assert.equal(r.builtAt, 'unknown', '缺的字段留 undefined 的话,接口那格会显示空白而不是「不知道」');
});

// ── 接线(纪律 ②⁗:口径写对、接错地方,故障形态一模一样)──────────────────
const pkg = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
const route = readFileSync(new URL('../src/app/api/health/route.ts', import.meta.url), 'utf8');

test('**prebuild 必须调生成脚本** —— 漏接的话每次部署都静默报 unknown', () => {
  const scripts = regionFrom(pkg, '"scripts"', '"dependencies"', 'package.json 的 scripts 段');
  assert.match(scripts, /"prebuild":\s*"[^"]*gen-build-info\.ts/,
    'prebuild 里没有 gen-build-info —— 版本号不会落盘,而接口照样 200,没有任何信号');
});

test('健康接口必须走纯层解析,且成功/失败两条路径都带版本', () => {
  // **断言必须钉在函数体上,不能扫整个文件** —— 装这条时证伪没红:
  // 把调用换成 `JSON.parse` 之后,顶部那行 `import { parseBuildInfo }` 仍然让
  // 「整文件含 parseBuildInfo」为真。这已经是同一个功能里第三次栽在整文件 grep 上。
  const fn = regionFrom(route, 'function buildInfo', 'export async function GET', 'health 路由的 buildInfo');
  assert.match(fn, /parseBuildInfo\(/, '没调纯层 = 上面那几条行为断言一条都守不到它');
  assert.ok(!/JSON\.parse/.test(fn), '接口自己解析了 —— 口径就变成两份,纯层那几条断言守的是另一份');
  assert.match(fn, /BUILD_INFO_FILE/, '文件名要从共用常量取,不许在这里再写一遍字面量');

  const get = regionFrom(route, 'export async function GET', '\n}\n', 'health 路由的 GET');
  const returns = get.split('return ').slice(1);
  assert.ok(returns.length >= 2, `只解析出 ${returns.length} 条 return,守卫在空转`);
  for (const [i, r] of returns.entries()) {
    // 数据库连不上时更需要版本 —— 排查第一个问题就是「这台跑的是哪个版本」。
    assert.ok(r.includes('commit'), `第 ${i + 1} 条返回没带 commit`);
  }
});

test('构建信息文件必须被 gitignore —— 每次构建都变,提交进去是噪音', () => {
  const ignore = readFileSync(new URL('../.gitignore', import.meta.url), 'utf8');
  const lines = ignore.split('\n').map((l) => l.trim());
  assert.ok(lines.includes(BUILD_INFO_FILE), `.gitignore 里没有 ${BUILD_INFO_FILE}`);
});

// ── Fly/Docker 那条正式发布路径的接线(2026-08-15)───────────────────────────
// 容器里没有 `.git`(`.dockerignore` 排除了),提交号只能由 CI 用构建参数传进来。
// 下面三处任一断掉,线上都会**静默**回报 `unknown` —— 站点照常跑、构建照常绿,
// 只是运维再也确认不了「线上是哪个版本」。
const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
const deployWf = readFileSync(new URL('../.gitea/workflows/deploy.yml', import.meta.url), 'utf8');

test('Docker 构建必须生成版本号,且要在 next build 之前', () => {
  // **只看 RUN 指令行,不扫整个文件** —— 第一版用 `indexOf('next build')` 扫全文,
  // 命中的是上方注释里那句「运行时与 next build 都不需要」,位置比生成那行还靠前,
  // 于是顺序断言在一份**完全正确**的 Dockerfile 上变红。
  // 与本文件上面记的三次同一个形态:整文件 grep 分不出「指令」和「提到它的注释」。
  const runs = dockerfile.split('\n')
    .map((l, i) => ({ i, l: l.trim() }))
    .filter((x) => x.l.startsWith('RUN '));
  assert.ok(runs.length >= 4, `只解析出 ${runs.length} 条 RUN,守卫在空转`);

  const gen = runs.find((x) => x.l.includes('gen-build-info.ts'));
  const build = runs.find((x) => x.l.includes('next build'));
  assert.ok(gen, 'Dockerfile 里没有生成版本号那一步 —— 镜像会永远回报 unknown');
  assert.ok(build, '没有 next build 那条 RUN,守卫在空转');
  assert.ok(gen!.i < build!.i, '生成要排在 next build 之前');
});

test('runner 阶段必须把版本号文件拷进镜像', () => {
  // 这行 COPY 同时是**构建期硬闸**:生成那步被删掉时构建直接失败,而不是产出哑镜像。
  assert.match(dockerfile, /COPY --from=builder \/app\/\.build-info\.json/,
    'runner 没拷 .build-info.json —— standalone 输出不含它,健康接口读不到');
});

test('CI 必须把提交号作为构建参数传进去', () => {
  // 不传 = 容器里既没有 .git 又没有注入值 → unknown。这一条断掉时**没有任何报错**。
  assert.match(deployWf, /--build-arg\s+APP_VERSION=/,
    'deploy workflow 没传 APP_VERSION —— 线上版本号会一直是 unknown');
  assert.match(deployWf, /git rev-parse/,
    '构建参数的值要来自本次检出的提交,不许写死');
});

test('版本号只有一个名字:注入端与既有的实例上报读同一个变量', () => {
  // 自托管实例向中心上报版本读的是 APP_VERSION;再发明一个名字 = 同一个事实两处各写一遍。
  const gen = readFileSync(new URL('../scripts/gen-build-info.ts', import.meta.url), 'utf8');
  assert.match(gen, /APP_VERSION/, '生成脚本没读 APP_VERSION');
  const report = readFileSync(new URL('../src/app/api/internal/report/route.ts', import.meta.url), 'utf8');
  assert.match(report, /APP_VERSION/, '实例上报改了变量名 —— 两处会各报各的版本');
});
