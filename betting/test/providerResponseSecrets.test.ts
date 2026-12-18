import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { PROVIDER_FIELDS } from '../src/lib/providerIntegrationSpec';

// 供应商接入面 task-11 · G14 之外的那半条 G7:**密钥字段名不许出现在任何接口响应「类型」里**。
//
// ── 为什么这条要单独存在 ────────────────────────────────────────────────────
// 已有两道守卫从**值**的方向盯着密钥:
//   · `providerConsole.test.ts`「GET 视图:整份 JSON 里既没有明文也没有密文」—— 行为断言;
//   · 同文件「接口与页面文件里 grep 不到明文取值与密钥字段名」—— 只扫 `src/app/**` 那几个文件。
// 中间漏着一段:**类型声明住在 `src/lib/` 里**(`ProviderIntegrationView` / `ProviderCardJson` …),
// 两道都扫不到。往视图类型里加一个 `apiKeyHint: '前四位'` 这样的字段:
// 它不是明文、也不是密文,值断言不会响;文件不在扫描面里,源码断言也不会响。
//
// 这条钉的是**名字**,与那两条钉**值**是不同的原理 —— 纪律「守卫与被验对象同源时,
// 必须再钉一条用别的原理算出来的事实」。
//
// **逐个类型各一条断言**(纪律 ②⁷):合并成「所有类型的正文拼起来不含密钥名」的话,
// 新加一个响应类型忘了进清单,照样绿。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
/** 去注释 —— 注释里解释「密钥项只给掩码」时会写出 `apiKey` 这些名字,那不是一个字段(纪律 ②ʸ)。 */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** 出现在**接口响应**上的类型,逐个钉。请求参数类型(`ProviderConfigPatch`)不在此列 —— 它本来就要收密钥。 */
const RESPONSE_TYPES: Array<{ file: string; name: string; start: string; end: string }> = [
  { file: 'src/lib/providerIntegrationSpec.ts', name: 'RedactedField', start: 'export interface RedactedField {', end: '\n}' },
  { file: 'src/lib/providerIntegration.ts', name: 'ProviderIntegrationFieldView', start: 'export interface ProviderIntegrationFieldView extends RedactedField {', end: '\n}' },
  { file: 'src/lib/providerIntegration.ts', name: 'ProviderIntegrationView', start: 'export interface ProviderIntegrationView {', end: '\n}' },
  { file: 'src/lib/providerConsole.ts', name: 'ProviderLibraryStats', start: 'export interface ProviderLibraryStats {', end: '\n}' },
  { file: 'src/lib/providerConsole.ts', name: 'ProviderConsoleCard', start: 'export interface ProviderConsoleCard extends ProviderIntegrationView {', end: '\n}' },
  { file: 'src/lib/providerConsoleSpec.ts', name: 'ProviderCardJson', start: 'export interface ProviderCardJson {', end: '\n}' },
  { file: 'src/lib/providerConsoleSpec.ts', name: 'ProbeResult', start: 'export interface ProbeResult {', end: '\n}' },
];

/** 三家所有 `secret: true` 的字段键(`secretKey` / `apiKey`)。 */
const secretKeys = [...new Set(Object.values(PROVIDER_FIELDS).flat().filter((f) => f.secret).map((f) => f.key))];

test('前置:密钥字段名与响应类型清单都没塌', () => {
  assert.ok(secretKeys.length >= 2, `密钥字段名只剩 ${secretKeys.length} 个 —— 下面每一条都会空转`);
  assert.ok(RESPONSE_TYPES.length >= 7, `响应类型清单只剩 ${RESPONSE_TYPES.length} 个`);
});

for (const t of RESPONSE_TYPES) {
  test(`响应类型 ${t.name}(${t.file})里不许出现密钥字段名`, () => {
    // 用 regionFrom:锚点没了要**炸**,不能切出空串让下面的负向断言恒真(纪律 ②ᵃ)。
    const body = code(regionFrom(read(t.file), t.start, t.end, `${t.name} 声明`));
    for (const k of secretKeys) {
      // 用 includes 而不是 \b 边界:`apiKeyHint` 这种「派生自密钥」的字段同样要拦下 ——
      // 边界匹配反而放它过去(`apiKey` 后面接 `H`,两边都是词字符,没有边界)。
      assert.ok(!body.includes(k),
        `${t.name} 里出现了密钥字段名 \`${k}\` —— 密钥只许以「掩码 + configured + 最后更新时间」的形态出现在 fields 数组里,不许单独长一个字段`);
    }
  });
}
