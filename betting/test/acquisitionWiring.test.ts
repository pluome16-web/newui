import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CAPTURE_EXCLUDED_TABLES } from '../src/lib/reporting';

// 获客来源采集的**接线守卫**。
//
// 判定层单测(acquisitionSpec.test.ts)证明口径是对的;这一份证明它**接在了该接的地方**。
// 两者缺一不可 —— 函数写对、接错地方,故障形态一模一样(change-discipline ②⁗)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释:负向断言若命中注释就是永远为真的空转(本项目踩过三次)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') || p.endsWith('.tsx') ? [p] : [];
  });
}

// ── ① edge 红线 ────────────────────────────────────────────────────────────
// 这条最要命的地方在于它**本地不一定炸**:middleware 在 dev 的 node runtime 下
// 直连 Prisma 可能一路顺畅,上了线才每个页面 500。所以只能靠守卫钉。
test('middleware 零 Prisma / 零 server-only —— 它跑在 edge,连不上数据库', () => {
  const mw = code(read('src/middleware.ts'));
  assert.ok(/acquisitionSpec/.test(mw), '守卫扫错文件了:middleware 里根本没有采集判定');
  assert.ok(!/from\s+'@\/lib\/prisma'/.test(mw) && !/\bprisma\./.test(mw), 'middleware 里出现了 Prisma —— edge 运行时会炸,而本地可能不炸');
  assert.ok(!/server-only/.test(mw), 'middleware 引到了 server-only 模块');

  // 判定层被 middleware import,所以它自己也必须干净 —— 它挂了 server-only 的话
  // 既进不了 edge,也进不了单测(②ˣ:改坏了不会红)。
  //
  // 这里原来写的是「零 import」。那是用**最钝的形状**去保证「整条引用链干净」:
  // 一个 import 都没有的话,闭包就是它自己,不用去追。代价是判定层不许复用任何东西 ——
  // 而 2026-08-12 拆平台/租户地址时,「这个地址是不是后台」的判据要收成一份
  // (原来三处各写一遍,写法还不一致),判定层必须 import 它。
  //
  // 改成**真的去追闭包**,而不是放宽:直接依赖必须是同目录的相对 import,且**它自己零 import**
  // —— 于是闭包深度锁死在 1,照样能一眼看完,而且守的是「链上没有 prisma / server-only /
  // Node API」这件真事,不是「有没有 import 这个字」。
  const specPath = 'src/lib/acquisitionSpec.ts';
  const spec = code(read(specPath));
  assert.ok(/export function isAdminPath/.test(spec), '守卫扫错文件了:判定层里没有 isAdminPath');
  assert.ok(!/server-only/.test(spec), '判定层挂了 server-only,单测就 import 不进来了');

  const depsOf = (src: string) => [...src.matchAll(/^import\s+[^'"]*from\s+'([^']+)'/gm)].map((m) => m[1]);
  for (const dep of depsOf(spec)) {
    assert.match(dep, /^\.\/[A-Za-z0-9_-]+$/,
      `判定层引了 ${dep} —— 只许引同目录的相对模块,别的追不动闭包(edge 上炸的形态是每个页面 500,而本地可能不炸)`);
    const depPath = `src/lib/${dep.slice(2)}.ts`;
    const depSrc = code(read(depPath));
    assert.ok(depSrc.length > 0, `前置断言:${depPath} 读到的是空文件,下面几条负向断言会恒真`);
    assert.ok(!/^import /m.test(depSrc),
      `${depPath} 自己又有 import —— 闭包超过一层就追不动了,要么把它也做成零依赖,要么别在判定层引它`);
    assert.ok(!/server-only/.test(depSrc), `${depPath} 挂了 server-only —— 判定层 import 它会让整个测试文件中止(②ᶜ)`);
    assert.ok(!/from\s+'\.\/prisma'|\bprisma\./.test(depSrc), `${depPath} 碰了 Prisma —— edge 运行时连不上数据库`);
  }
});

test('middleware 不 await fetch —— 那等于给每个页面请求加一次网络往返', () => {
  const mw = code(read('src/middleware.ts'));
  assert.ok(!/await\s+fetch\(/.test(mw), 'middleware 里出现了 await fetch');
  assert.ok(!/\bfetch\(/.test(mw), 'middleware 里出现了 fetch —— 不 await 的话 edge 可能在响应返回后回收执行环境,请求静默丢失');
});

// 「地理封锁排在采集之前」「标识不续期」「载荷不被双重编码」这几条**不在这里**,
// 在 `acquisitionMiddleware.test.ts` 里喂真请求跑。这里曾写过一条文本版
// (断言 `451` 出现在种标识那一句之前),实测把种标识挪到前面它照样全绿 ——
// 它钉的是「那一句写法」的位置,换个变量名就不是那一句了(change-discipline ②ˣ)。

// ── ② 隐私红线 ─────────────────────────────────────────────────────────────
test('来源字段不在 LLM 出站白名单里 —— 没有任何 AI 功能需要它(ADR-30)', () => {
  const files = walk(join(ROOT, 'src', 'lib', 'llm'));
  assert.ok(files.length >= 5, `LLM 目录只扫到 ${files.length} 个文件,守卫可能空转`);
  for (const f of files) {
    const src = code(readFileSync(f, 'utf8'));
    assert.ok(!/\bacq[A-Z]/.test(src), `${f} 里出现了获客来源字段 —— 它是运营数据,不该出站`);
    assert.ok(!/utmSource|referrerHost|visitorId/.test(src), `${f} 里出现了来源/访客字段`);
  }
});

test('touch 表不进上报捕获 —— 匿名访客的渠道流水与跨租户资金监管无关', () => {
  assert.ok(CAPTURE_EXCLUDED_TABLES.has('AcquisitionTouch'),
    'AcquisitionTouch 不在 EXCLUDED 里 —— 自托管实例每来一个带 UTM 的访客就多一条上报');
});

test('schema 里 touch 表不存 IP / UA / 完整 URL(存了就是一份能直接定位到人的数据)', () => {
  const s = read('prisma/schema.prisma');
  const model = s.slice(s.indexOf('model AcquisitionTouch'), s.indexOf('model AcquisitionTouch') + 1600);
  assert.ok(model.includes('visitorId'), '守卫扫错了:没找到 AcquisitionTouch 的字段');
  for (const bad of ['ip', 'ipHash', 'userAgent', 'ua', 'url', 'referrerUrl', 'userId']) {
    assert.ok(!new RegExp(`^\\s+${bad}\\s+\\w`, 'm').test(model), `touch 表出现了字段 ${bad}`);
  }
});

// ── ③ 写入路由 ─────────────────────────────────────────────────────────────
test('写入路由只信 cookie,不从请求体取来源(收了就等于开一个灌渠道数据的面)', () => {
  const r = code(read('src/app/api/acq/route.ts'));
  assert.ok(/decodePending\(/.test(r), '守卫扫错文件了');
  assert.ok(!/req\.json\(\)/.test(r) && !/formData\(\)/.test(r), '写入路由读了请求体');
  assert.ok(/resolveTenant\(\)/.test(r), '租户不是按 Host 解析的');
  assert.ok(!/tenantId:\s*(body|parsed|data)\./.test(r), '租户来自传参 —— 多租户铁律');
});

test('限流排在「确认有来源」之后 —— 否则空跑会把配额打光,真来源反而写不进去', () => {
  const r = code(read('src/app/api/acq/route.ts'));
  const noPending = r.indexOf("'no-pending'");
  // 2026-08-30 起 IP 维度的限流走 `ipRateLimit(req, 'acq', …)`,锚点跟着改。
  const limiter = r.indexOf("ipRateLimit(req, 'acq'");
  assert.ok(noPending > 0 && limiter > 0, '守卫扫错了');
  assert.ok(noPending < limiter, '限流跑到了「有没有来源」判断的前面');
});

test('被丢弃的采集有计数 —— 否则「表里没数据」分不清是没人来还是一直在掉', () => {
  const r = code(read('src/app/api/acq/route.ts'));
  assert.ok(/bumpAcqDrop\(ACQ_DROP_KEYS\.rateLimited\)/.test(r), '限流丢弃没有计数');
  const reg = code(read('src/app/api/auth/register/route.ts'));
  assert.ok(/bumpAcqDrop\(ACQ_DROP_KEYS\.lookupFailed\)/.test(reg), '注册取来源失败没有计数');
});

// ── ④ 注册物化 ─────────────────────────────────────────────────────────────
test('来源并进 user.create 的 data,不是建完号再 update 一次(两次写会漏)', () => {
  const reg = code(read('src/app/api/auth/register/route.ts'));
  const create = reg.slice(reg.indexOf('prisma.user.create'), reg.indexOf('prisma.user.create') + 500);
  assert.ok(/\.\.\.acq/.test(create), '来源没有并进 user.create —— 注册成功但来源没写上是个不报错的结局');
  assert.ok(!/user\.update\(\{[\s\S]{0,200}acqSource/.test(reg), '出现了建号后再补写来源的路径');
});

test('取来源失败不许把注册带崩 —— 分析组件坏了导致注册不了,比丢一条来源糟得多', () => {
  const reg = code(read('src/app/api/auth/register/route.ts'));
  const fn = reg.slice(reg.indexOf('async function lastTouchOnSignup'), reg.indexOf('export async function POST'));
  assert.ok(fn.includes('lastTouchFor('), '守卫扫错了');
  assert.ok(/try\s*\{/.test(fn) && /catch/.test(fn), '取 last-touch 没有兜住异常');
});

test('推广归属与渠道归属是两条独立的线,互不覆盖', () => {
  const reg = code(read('src/app/api/auth/register/route.ts'));
  const create = reg.slice(reg.indexOf('prisma.user.create'), reg.indexOf('prisma.user.create') + 500);
  assert.ok(/referredById/.test(create) && /\.\.\.acq/.test(create),
    '分佣归属(referredById)与渠道来源必须同时写入 —— 少一个就是「知道谁带来的但不知道从哪来的」,或反过来');
});

// ── ⑤ 保留与健康出口 ───────────────────────────────────────────────────────
test('180 天清理真的挂在定时任务上(不挂 = 表无限涨,且标识与数据寿命错位)', () => {
  const s = code(read('src/lib/scheduler.ts'));
  assert.ok(/pruneAcquisitionTouches\(/.test(s), '清理没有接进 scheduler');
});

test('健康出口两端齐全:接口给数 + 页面渲染(少任一半都等于没有信号)', () => {
  const api = code(read('src/app/api/admin/deployment-guide/route.ts'));
  assert.ok((api.match(/acquisitionHealth\(/g) ?? []).length >= 2, '平台与租户两个视角都要给数');
  const ui = code(read('src/app/admin/deployment-guide/DeploymentGuideClient.tsx'));
  assert.ok(/<AcquisitionCard\s/.test(ui), '健康卡片没有被渲染 —— 文件在但没人 import 正是「能力消失」的形态');
  assert.ok(/recent7d/.test(ui), '页面没有显示最近 7 天的条数');
});

// ── ⑥ 玩家端 beacon ────────────────────────────────────────────────────────
test('玩家端有 beacon 打 /api/acq —— 没有它,middleware 判到的来源 60 秒后就过期消失', () => {
  const b = code(read('src/components/aurora/TrackBeacon.tsx'));
  assert.ok(/'\/api\/acq'/.test(b), '玩家端没有任何东西触发采集写入');
  const layout = code(read('src/app/layout.tsx'));
  assert.ok(/<TrackBeacon\s*\/>/.test(layout), 'beacon 组件没有被挂载');
});
