import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { RISK_RULE_DEFAULTS, resolveRiskRules, type RiskRules } from '../src/lib/riskRulesSpec';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
/** 去掉注释行 —— 源码守卫最爱在注释上恒真(纪律 ②′ 栽过的第三种形态)。 */
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*') && !t.startsWith('{/*');
}).join('\n');

// 风控规则的 zod 覆盖守卫(2026-09-12,Z-02 / Z-03)。
//
// ── 为什么装这条 ────────────────────────────────────────────────────────────
// `risk` 的 zod 少声明了 `passThrough`(过账套现)与 `bigWin`(大额中奖)两个键,
// 而 **z.object() 默认剥掉未声明的键、不报错不警告** —— 后台风控规则页照常提交、
// 接口照常返回成功、这两项被静默丢弃。表现是运营关掉开关、界面显示已关,
// 刷新后又变回默认值,而两道闸一直按默认值在跑。自仓库基线(2026-07-09)起就这样。
//
// 与 2026-08-06 提现白名单 / 新地址冷静期那次**是同一个形态**,而那次已经装过一条
// 同样的守卫(`test/loginAlert.test.ts`「租户配置的 zod 声明必须覆盖 Config 类型的
// 每一个键」)—— 它只钉了 `withdrawal` 与 `loginAlert` 两块。**数同类没数到 risk**,
// 所以这里按同一判据把 `risk` 也钉上。

test('**RiskRules 类型的每个键都必须出现在租户 PUT 的 risk zod 里**(少一个 = 静默丢弃)', () => {
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  // 只在 `risk` 那一段里找 —— 全文件匹配的话,`thresholdUsd` 这类名字在别的子对象里
  // 也出现,删掉 risk 里的某个键照样绿(纪律 ②⁷:断言粒度要等于会各自出错的那个单位)。
  // 锚点取不到直接炸,不返回空串(纪律 ②ᵃ)。
  const riskZod = regionFrom(route, '  risk: z', '  withdrawal: z',
    'risk zod 覆盖守卫');

  // 键从**类型**推出来,不手写清单 —— 手写的话,将来 `RiskRules` 加一项而没人回来改
  // 这里,守卫会对新键完全无感,而新键正是最可能被漏掉的那个。
  // 锚点带上 `{`:不带的话 `RiskRules` 是 `RiskRulesX` 的**前缀**,把类型改名成
  // 任何以它开头的名字,`indexOf` 照样命中、守卫照样全绿(证伪时当场撞到)。
  // 走 `regionFrom` 而不是裸 `slice(indexOf(…))` —— 锚点丢了要炸,不要切出空串(纪律 ②ᵃ)。
  const iface = regionFrom(read('src/lib/riskRulesSpec.ts'),
    'export interface RiskRules {', '\n}', 'RiskRules 类型的键清单');
  const keys = [...iface.matchAll(/^\s{2}(\w+)\s*[?:]/gm)].map((m) => m[1]);
  // 前置断言防空转:锚点或形态变了就红在这里,而不是静默变成"零个键、逐条通过"。
  assert.ok(keys.length >= 11, `没解析出 RiskRules 的键(只找到 ${keys.length} 个)—— 守卫在空转`);

  for (const k of keys) {
    assert.match(riskZod, new RegExp(`^\\s+${k}: z\\.object\\(`, 'm'),
      `risk.${k} 不在 PUT 的 zod 里 —— 运营在风控规则页改了会被静默丢弃,界面显示已改而闸按默认值在跑`);
  }
});

test('**每个场景的子键也要逐个声明**(整块在、子键漏 = 同一个静默丢弃)', () => {
  // 上一条只保证「这个场景名出现在 zod 里」。而 `passThrough` 有三个子键,
  // 漏掉其中的 `windowHours` 会让运营调窗口调不动,而开关能关 —— 更难发现。
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  const riskZod = regionFrom(route, '  risk: z', '  withdrawal: z', 'risk zod 子键守卫');

  for (const [scene, sub] of Object.entries(RISK_RULE_DEFAULTS) as [keyof RiskRules, Record<string, unknown>][]) {
    const line = riskZod.split('\n').find((l) => new RegExp(`^\\s+${scene}: z\\.object\\(`).test(l));
    assert.ok(line, `risk.${scene} 整块不在 zod 里`);
    for (const k of Object.keys(sub)) {
      assert.match(line, new RegExp(`\\b${k}: z\\.`),
        `risk.${scene}.${k} 不在 zod 里 —— 运营改这一格会被静默丢弃(整块在不代表子键在)`);
    }
  }
});

test('**zod 收了必须写进 config**(假配置面的另一半)', () => {
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  assert.match(route, /cfg\.risk = /, 'zod 收了 risk 但没写进 config —— 保存后什么也没变');
});

test('**这两项真的有人读**(否则是反向的假配置面:能改、代码不看)', () => {
  // 2026-09-19(战役「风控与审计整改」T13a):`riskRules` 的解析本体从 `risk.ts` 搬进纯层 `riskRulesSpec.resolveRiskRules`
  // (放松判定要读同一段),原来钉的源码行 `r.passThrough?.` / `r.bigWin?.` 随之搬走 —— 这里改钉搬去的地方,
  // 并钉 `risk.ts` 的 `riskRules` 仍是调它、没另写一份;再补两条**直接比值**的(比 grep 强,纪律 ②ˣ)。
  const spec = code(read('src/lib/riskRulesSpec.ts'));
  const svc = code(read('src/lib/risk.ts'));
  // 逐项各一条,不合并 —— 合并成「至少读了一个」的话,删掉其中一处照样绿(纪律 ②⁷)。
  assert.match(spec, /r\.passThrough\?\./, '过账套现的配置没人读 —— 运营改了不生效');
  assert.match(spec, /r\.bigWin\?\./, '大额中奖的配置没人读 —— 运营改了不生效');
  assert.match(svc, /return resolveRiskRules\(tenant\?\.config\)/, 'risk.ts 的 riskRules 不再调纯层的解析 —— 又有第二份口径了');
  assert.equal(resolveRiskRules({ risk: { passThrough: { enabled: false, minWagerRatioPct: 10, windowHours: 5 } } }).passThrough.windowHours, 5,
    '过账套现的窗口配了没读进来 —— 运营改了不生效');
  assert.equal(resolveRiskRules({ risk: { bigWin: { enabled: true, thresholdUsd: 777 } } }).bigWin.thresholdUsd, 777,
    '大额中奖的阈值配了没读进来 —— 运营改了不生效');
});

test('zod 的取值范围与读侧的规范化口径一致(否则放行的值会被悄悄改成别的数)', () => {
  // 口径不一致不报错,只是运营填 0 小时保存成功、读出来是 1 —— 界面与实际不一致。
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  const riskZod = regionFrom(route, '  risk: z', '  withdrawal: z', 'risk zod 范围守卫');
  const pt = riskZod.split('\n').find((l) => /passThrough: z\.object\(/.test(l))!;
  // risk.ts:minWagerRatioPct 是 Math.min(100, Math.max(0, Math.round(...)))
  assert.match(pt, /minWagerRatioPct: z\.number\(\)\.int\(\)\.min\(0\)\.max\(100\)/,
    'minWagerRatioPct 的范围与 risk.ts 的 clamp(0..100, 取整) 不一致');
  // risk.ts:windowHours 是 Math.max(1, Math.round(...))
  assert.match(pt, /windowHours: z\.number\(\)\.int\(\)\.min\(1\)/,
    'windowHours 的范围与 risk.ts 的 max(1, 取整) 不一致');
});
