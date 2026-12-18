import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fnBody } from './sliceAt';
import { repoFiles } from './scanFiles';

/**
 * 风控接口是**租户专属**(2026-09-21,战役「风控与审计整改」T43,决定 8:平台看不看租户风控 →
 * 只看健康度)。`api/admin/risk/**` 下**每一个**导出的 HTTP 方法都必须经
 * `adminScope('<权限>', { tenantOnly: true })` —— 平台账号调用得到「无权限」(403,不是 500),
 * 租户账号行为不变。
 *
 * ── 为什么是「每个 handler 各一条」(纪律 ②⁷)──────────────────────────────────
 * 合并成「至少有一处 tenantOnly」的话,删掉其中一个照样绿,而那正是「新加的 handler 忘了收」的形态:
 * 表现是平台账号能读 / 处理任意租户的风控案件,页面上看不出来。所以下面**动态生成**一条条断言,
 * 每条的名字带着文件 + 方法,红的时候直接点名。
 *
 * ── 两个方向都断(纪律 ②′)────────────────────────────────────────────────────
 * 判定抽成 `tenantOnlyViolation(handlerBody)`:喂真实形状的样例,正常样例必绿、拿掉一个
 * `tenantOnly` / 把 `adminScope` 换成别的鉴权都必红。「扫到的 handler 个数」有下限,防扫描面塌了空转。
 *
 * ── 与 `tenantScopeGuard` 的分工 ─────────────────────────────────────────────
 * 那道守卫管「查询有没有租户条件」;这里管「谁进得来」。`tenantOnly` 之后 handler 里的
 * `tenantFilter` 才恒为 `{ tenantId }`,两道各管一半,少一半都会有平台账号跨租户翻案件的口子。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*')).join('\n');

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
const TENANT_ONLY_SCOPE = /adminScope\(\s*'[\w.]+'\s*,\s*\{[^}]*\btenantOnly:\s*true\b[^}]*\}\s*\)/;

/** 一个 handler 的函数体里,违反「租户专属」的地方(没有就返回 null)。 */
function tenantOnlyViolation(body: string): string | null {
  if (!/adminScope\(/.test(body)) return '没走 adminScope(绕过了统一的作用域入口)';
  if (!TENANT_ONLY_SCOPE.test(body)) return 'adminScope 没带 { tenantOnly: true }(平台账号进得来)';
  return null;
}

/** 一份路由源码(已剥注释)里导出的 HTTP 方法。认不出来的写法直接炸 —— 认不出就是守卫失去了目标。 */
function exportedHandlers(src: string, label: string): string[] {
  const found: string[] = [];
  for (const m of HTTP_METHODS) {
    const asyncFn = new RegExp(`export\\s+async\\s+function\\s+${m}\\b`).test(src);
    const otherForms = new RegExp(`export\\s+(?:function|const|let|var)\\s+${m}\\b|export\\s*\\{[^}]*\\b${m}\\b`).test(src);
    assert.ok(!otherForms, `${label}:${m} 不是 \`export async function ${m}\` 的写法 —— 守卫认不出它,请改回这个写法(或扩守卫)`);
    if (asyncFn) found.push(m);
  }
  return found;
}

const ROUTE_FILES = repoFiles(/^src\/app\/api\/admin\/risk\/(?:.+\/)?route\.ts$/);

test('扫描面:风控接口的路由文件都在集合里(防守卫扫空)', () => {
  assert.ok(ROUTE_FILES.length >= 3, `只扫到 ${ROUTE_FILES.length} 个风控路由文件,应 >= 3`);
  for (const f of ['src/app/api/admin/risk/route.ts', 'src/app/api/admin/risk/scan/route.ts', 'src/app/api/admin/risk/open-count/route.ts']) {
    assert.ok(ROUTE_FILES.includes(f), `扫描面里没有 ${f}`);
  }
});

const HANDLERS: Array<{ file: string; method: string; body: string }> = [];
for (const file of ROUTE_FILES) {
  const src = code(read(file));
  for (const method of exportedHandlers(src, file)) {
    HANDLERS.push({ file, method, body: fnBody(src, method, `${file} ${method}`) });
  }
}

test('扫描面:handler 个数有下限(GET / POST / scan POST / open-count GET 至少 4 个)', () => {
  assert.ok(HANDLERS.length >= 4, `只扫到 ${HANDLERS.length} 个风控 handler,应 >= 4`);
  const has = (file: string, method: string) => HANDLERS.some((h) => h.file === file && h.method === method);
  assert.ok(has('src/app/api/admin/risk/route.ts', 'GET'), '没扫到告警列表 GET');
  assert.ok(has('src/app/api/admin/risk/route.ts', 'POST'), '没扫到告警处置 POST');
  assert.ok(has('src/app/api/admin/risk/scan/route.ts', 'POST'), '没扫到多账号扫描 POST');
  assert.ok(has('src/app/api/admin/risk/open-count/route.ts', 'GET'), '没扫到待处理数 GET');
});

// 每个 handler 各一条 —— 不合并(纪律 ②⁷)。
for (const h of HANDLERS) {
  test(`风控接口租户专属:${h.file} 的 ${h.method} 必须走 adminScope(…, { tenantOnly: true })`, () => {
    const v = tenantOnlyViolation(h.body);
    assert.equal(v, null, `${h.file} 的 ${h.method}:${v} —— 风控接口是租户专属(决定 8),平台账号不许进`);
  });
}

test('平台侧的跨租户放行分支不许回来:风控接口里不许再出现 isPlatform', () => {
  for (const file of ROUTE_FILES) {
    assert.doesNotMatch(code(read(file)), /\bisPlatform\b/, `${file}:又出现了 isPlatform —— 「平台可处理任意租户的风控标记」那条放行已随租户专属去掉(T43)`);
  }
});

// ── 判定本身的两个方向(喂真实形状的样例)──────────────────────────────────────
const GOOD_GET = `export async function GET(req: Request) {
  try {
    const { tenantFilter } = await adminScope('risk.view', { tenantOnly: true });
    return jsonOk({ count: 1 });
  } catch (e) { return handleError(e); }
}`;

test('判定:正常样例必绿(单行 / 多行 / 别的权限键)', () => {
  assert.equal(tenantOnlyViolation(GOOD_GET), null);
  assert.equal(tenantOnlyViolation(`await adminScope('risk.resolve', { tenantOnly: true })`), null);
  assert.equal(tenantOnlyViolation("await adminScope(\n  'risk.view',\n  { tenantOnly: true }\n)"), null);
});

test('判定:拿掉 tenantOnly 必红,并点名原因', () => {
  const bad = GOOD_GET.replace(', { tenantOnly: true }', '');
  assert.match(String(tenantOnlyViolation(bad)), /tenantOnly/);
  const falsy = GOOD_GET.replace('tenantOnly: true', 'tenantOnly: false');
  assert.match(String(tenantOnlyViolation(falsy)), /tenantOnly/);
});

test('判定:绕过 adminScope(直接 requireOperator)必红', () => {
  const bypass = `export async function GET() { const op = await requireOperator(); return jsonOk(op); }`;
  assert.match(String(tenantOnlyViolation(bypass)), /adminScope/);
});

test('判定:tenantOnly 写在别的地方(不在 adminScope 的参数里)不算', () => {
  const sneaky = `const { tenantFilter } = await adminScope('risk.view'); const x = { tenantOnly: true };`;
  assert.notEqual(tenantOnlyViolation(sneaky), null);
});

test('认不出的导出写法必炸(守卫不许在认不出时静默通过)', () => {
  assert.throws(() => exportedHandlers('export const GET = async () => {}', 'x/route.ts'), /认不出/);
  assert.throws(() => exportedHandlers('export function POST() {}', 'x/route.ts'), /认不出/);
  assert.deepEqual(exportedHandlers('export async function GET() {}\nexport async function POST() {}', 'x'), ['GET', 'POST']);
});
