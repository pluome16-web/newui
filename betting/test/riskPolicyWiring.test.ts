import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

// 「风控策略」总览页的**接线与只读**守卫(T41)。判定口径的守卫在 `riskPolicySpec.test.ts`(纯函数);
// 这里钉的是纯函数测不到的两件事(纪律 ②⁗):页面真的把判定层接上了 · 页面与它的接口真的没有任何写操作。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释:负向断言命中注释就是永远为真的空转。 */
const codeOnly = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

const DIR = 'src/app/admin/risk-policy';
const PAGE = `${DIR}/page.tsx`;
const VIEW = `${DIR}/RiskPolicyView.tsx`;

// ── 只读:目录里没有任何写操作 ────────────────────────────────────────────

/** 写操作的真实文本形状。 */
const WRITE_SHAPES: readonly RegExp[] = [
  /\bfetch\s*\(/,                                                  // 这个页面不该发任何请求(服务端直出,只读)
  /method\s*:\s*['"`](POST|PUT|PATCH|DELETE)['"`]/i,               // fetch 的写方法
  /<(Form|Switch|Input|InputNumber|Select|Checkbox|Radio)\b/,      // 编辑控件
  /\bcallJson\s*\(/,                                                // 后台通用的写接口调用助手
];

test('只读:判据本身能命中真实的写操作形状(防正则被改废后守卫恒绿)', () => {
  const samples = [
    "await fetch('/api/admin/tenant', { method: 'PUT', body })",
    'fetch(url, { method: "POST" })',
    '<Switch checked={on} onChange={setOn} />',
    "const r = await callJson('/api/admin/x', { method: 'PATCH' })",
  ];
  for (const s of samples) assert.ok(WRITE_SHAPES.some((r) => r.test(s)), `判据认不出这一条写操作:${s}`);
});

test('只读:风控策略目录下每个文件都没有写操作(POST / PUT / PATCH / DELETE / 表单 / 开关)', () => {
  const files = repoFiles(new RegExp(`^${DIR}/.*\\.tsx?$`));
  // 扫描面下限:两个已知文件都在(目录被移走 / 改名时不会静默空转)。
  assert.ok(files.includes(PAGE) && files.includes(VIEW), `前置断言:扫描面里没有 ${PAGE} 与 ${VIEW},只扫到 ${files.join(', ')}`);
  for (const f of files) {
    const src = codeOnly(read(f));
    for (const r of WRITE_SHAPES) assert.doesNotMatch(src, r, `${f} 里出现了写操作(${r}) —— 这一页只读,改配置一律跳回原配置页`);
  }
});

test('只读:没有为它新增任何接口(不新增 POST / PUT / PATCH)', () => {
  assert.ok(!existsSync(join(ROOT, 'src/app/api/admin/risk-policy')), '出现了 /api/admin/risk-policy —— 总览页由服务端直出,不需要接口');
  assert.ok(!existsSync(join(ROOT, 'src/app/api/platform/risk-policy')), '出现了平台侧的风控策略接口');
});

// ── 仅租户侧:平台进不去 ─────────────────────────────────────────────────

test('仅租户侧:页面自带租户侧闸 + 权限与风控规则同一把;平台侧没有这个页', () => {
  const src = codeOnly(read(PAGE));
  assert.match(src, /pageGuard\('settings\.manage',\s*\{\s*tenantOnly:\s*true\s*\}\)/, '页面没有 settings.manage + tenantOnly 的闸');
  assert.ok(!existsSync(join(ROOT, 'src/app/platform/risk-policy')), '平台侧出现了 risk-policy 页');
  assert.ok(!existsSync(join(ROOT, 'src/app/platform/risk-policy/page.tsx')));
});

test('隔离:页面只读会话所属租户的配置(租户 id 取自会话,不收任何传参)', () => {
  const src = codeOnly(read(PAGE));
  assert.match(src, /export default async function Page\(\)/, '页面不该收 props(searchParams / params 都可能被前端污染)');
  assert.match(src, /prisma\.tenant\.findUniqueOrThrow\(\{\s*where:\s*\{\s*id:\s*op\.tenantId!\s*\}\s*\}\)/, '租户配置没按会话租户读');
  assert.doesNotMatch(src, /searchParams|params\b|headers\(\)|cookies\(\)/, '页面读了请求里的东西来定租户');
});

// ── 接线:判定层的每样输入都真的传进去了 ──────────────────────────────────

test('接线:页面调 buildRiskPolicy,并把配置 / 平台默认 / 三方资金闸视图 / 操作员权限四样都传进去', () => {
  const src = codeOnly(read(PAGE));
  assert.match(src, /buildRiskPolicy\(\{/, '页面没调判定层');
  const call = src.slice(src.indexOf('buildRiskPolicy({'), src.indexOf('});', src.indexOf('buildRiskPolicy({')));
  assert.match(call, /\bconfig\b/, '没传租户配置');
  assert.match(call, /platformMinDepositUsd:\s*platformDefaultMinDepositUsd\(\)/, '没传平台默认最小充值(最小充值那一行会算错)');
  assert.match(call, /\bproviderLimits\b/, '没传三方资金闸视图(三方资金那几行会全记参考)');
  assert.match(call, /permissions:\s*operatorPermissions\(op\)/, '没传操作员权限(「去配置」的置灰判定会失效)');
  assert.match(src, /tenantProviderLimitsView\(config\)/, '三方资金闸视图没取');
  assert.match(src, /<RiskPolicyView view=\{view\}\s*\/>/, '页面没渲染展示组件');
});

test('展示组件:逐组渲染、带「去配置」链接、点不动的置灰并说明原因、状态走注册表', () => {
  const src = codeOnly(read(VIEW));
  assert.match(src, /view\.groups\.map\(/, '没有逐组渲染');
  assert.match(src, /<Link href=\{e\.href\}>去配置<\/Link>/, '没有指向配置页的「去配置」链接');
  assert.match(src, /cursor:\s*'not-allowed'/, '置灰的入口没有做成可悬停的容器(disabled 元素不触发提示)');
  assert.match(src, /reason=\{e\.blockedReason/, '置灰了却没把原因放进提示里');
  assert.match(src, /<StatusTag status=\{STATUS_KEY\[e\.status\]\}\s*\/>/, '状态没有走 StatusTag 注册表');
  // 汇总条:总数与「关着或已放行」数,大于 0 用警示色。
  assert.match(src, /view\.relaxed > 0/, '汇总条没按「关着或已放行 > 0」切警示色');
  assert.match(src, /共 \$\{view\.total\} 道关卡,其中 \$\{view\.relaxed\} 道关着或已放行/, '汇总条的文案不对');
  assert.match(src, /\$\{g\.relaxed\} 道关着或已放行/, '分组标题的计数没走 relaxed');
  // 展示组件不许碰判定层(连 `import type` 都不行:打包面守卫沿引用链走,闭包里有 `node:crypto`),类型只从零依赖叶子取。
  assert.doesNotMatch(src, /from '@\/lib\/riskPolicySpec'/, '展示组件引了判定层 —— 它的引用闭包连着 node:crypto,next build 会红');
  const typeImports = [...src.matchAll(/^import[^;]*from '@\/lib\/riskPolicyTypes';/gm)].map((m) => m[0]);
  assert.ok(typeImports.length >= 1, '前置断言:没读到对类型叶子的引用');
  for (const line of typeImports) assert.match(line, /^import type /, `展示组件对类型叶子做了运行时 import:${line}`);
});

test('类型叶子保持零依赖:没有任何 import(否则它就不再是给客户端组件用的叶子)', () => {
  const src = codeOnly(read('src/lib/riskPolicyTypes.ts'));
  assert.ok(src.includes('export const POLICY_GROUPS'), '前置断言:没读到类型叶子');
  assert.doesNotMatch(src, /^\s*import\b/m, '类型叶子里出现了 import');
});

test('展示组件:状态标签四档都在注册表里,页面上的键与注册表一一对得上', () => {
  const view = codeOnly(read(VIEW));
  const reg = read('src/components/admin/index.tsx');
  const keys = [...view.matchAll(/(open|closed|released|info):\s*'(POLICY_[A-Z]+)'/g)].map((m) => [m[1], m[2]]);
  assert.equal(keys.length, 4, '页面上的状态 → 注册表键映射不是四档');
  const colors: Record<string, string> = { POLICY_OPEN: 'green', POLICY_CLOSED: 'red', POLICY_RELEASED: 'red', POLICY_INFO: 'default' };
  for (const [, k] of keys) {
    assert.match(reg, new RegExp(`\\b${k}:\\s*\\{\\s*color:\\s*'${colors[k]}'`), `注册表里没有 ${k}(或颜色不对):关着与已放行必须是红色,开着绿色,参考默认灰`);
  }
});

test('列宽:每列都写宽度且取自档位常量,scroll.x = 各列宽之和', () => {
  const src = codeOnly(read(VIEW));
  assert.match(src, /import \{ COL, COL_TEXT \} from '@\/lib\/adminColumnWidths'/, '列宽没取自档位常量');
  const w = src.match(/const W = \{([^}]*)\} as const;/);
  assert.ok(w, '前置断言:没找到列宽表 W');
  const keys = [...w![1].matchAll(/(\w+):/g)].map((m) => m[1]);
  assert.ok(keys.length >= 4, `列宽表只有 ${keys.length} 列`);
  const sum = src.match(/const SCROLL_X = ([^;]+);/);
  assert.ok(sum, '前置断言:没找到 SCROLL_X');
  for (const k of keys) {
    assert.ok(sum![1].includes(`W.${k}`), `scroll.x 没把 ${k} 这一列算进去`);
    assert.equal([...src.matchAll(new RegExp(`width:\\s*W\\.${k}\\b`, 'g'))].length, 1, `${k} 这一列没有恰好写一次 width`);
  }
  assert.match(src, /scroll=\{\{\s*x:\s*SCROLL_X\s*\}\}/, 'scroll.x 没用 SCROLL_X');
  // 列定义里每一个 width 都得是 W.xxx,不许有裸数字。
  const bare = [...src.matchAll(/\bwidth:\s*(\d+)/g)].map((m) => m[1]);
  assert.deepEqual(bare, [], `有列直接写了裸数字宽度:${bare.join(', ')}`);
});
