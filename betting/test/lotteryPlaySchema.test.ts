import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  playConfigSchema, playsSchema, resolveDrawOptionCaps, defaultLotteryConfig,
  type PlayConfig, type PlaysInput,
} from '../src/lib/lotteryConfig';
import { regionFrom } from './sliceAt';

// 六合彩玩法配置的请求校验只有一份(战役「六合彩修复」T01 · 盘点 #1)。
//
// 缺陷形状:期次接口(确认赔率并开盘 / 改本期赔率)手写了一份 `plays` 的 zod,漏了 `maxOptionCents`,
// zod 默认把没声明的键剥掉 —— 每一期开盘那一刻,运营配的单选项接单上限被静默丢掉,庄家单边敞口不封顶,零报错。
// 它逃过测试,是因为服务层 E2E 全部直调 `setDrawOdds`,那条接口的校验一次都没被打到。
//
// 这里是 **CI 里真正拦得住复发的那一层**(CI 带 `SKIP_HTTP=1`,不跑 `scripts/e2e-lottery-http.ts`):
//   ① `PlayConfig` 的键集 = 共用 schema 的键集 —— 两个方向各一条,红时点名多出来的那个键;
//   ② 两个后台彩票接口都引用共用 schema —— 每个接口各一条(合成「至少一个引用了」的话删掉一处照样绿,纪律 ②⁷);
//   ③ `setDrawOdds` 入库前经过共用 schema 与 `resolveDrawOptionCaps`(纯函数写对、接错地方,故障形态一模一样,纪律 ②⁗);
//   ④ `resolveDrawOptionCaps` 的行为 —— 缺键沿用快照、存量在售期不中途封顶。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
// 只看代码行:注释里解释「为什么不手写」时会原样写出被禁的写法(纪律 ②′ 第三条)。
const codeLines = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

// ── ① 键集:编译期一道 + 运行期一道 ──────────────────────────────────────
// 编译期:`npm run typecheck` 会红。运行期:`npm test` 会红 —— tsx 跑测试不做类型检查,
// 只有编译期那一道的话,CI 的单测步骤对这类改动是瞎的,所以两道都要。
type SameKeys<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const keysMatch: SameKeys<keyof PlayConfig, keyof PlaysInput[string]> = true;
void keysMatch;

function playConfigKeys(): string[] {
  const body = regionFrom(read('src/lib/lotteryConfig.ts'), 'export interface PlayConfig {', '\n}', '键集守卫:PlayConfig 接口');
  const keys = body.split('\n').slice(1)
    .map((l) => l.replace(/\/\/.*$/, '').trim())
    .map((l) => l.match(/^(\w+)\??\s*:/)?.[1])
    .filter((k): k is string => !!k);
  assert.ok(keys.length >= 5, `只从 PlayConfig 解析出 ${keys.length} 个键(${keys.join('、')})—— 解析口径漂了,不是通过`);
  return keys;
}
const schemaKeys = () => Object.keys(playConfigSchema.shape);

test('① PlayConfig 里的每个键,共用 schema 都声明了(否则接口会把它静默剥掉)', () => {
  const extra = playConfigKeys().filter((k) => !schemaKeys().includes(k));
  assert.deepEqual(extra, [],
    `PlayConfig 有、共用 playConfigSchema 没有的键:${extra.join('、')} —— 两个后台彩票接口会把它静默剥掉(盘点 #1 的形状)。`
    + '在 src/lib/lotteryConfig.ts 的 playConfigSchema 里补上。');
});

test('① 共用 schema 里的每个键,PlayConfig 都有(否则接口收了、服务层与页面不认识它)', () => {
  const extra = schemaKeys().filter((k) => !playConfigKeys().includes(k));
  assert.deepEqual(extra, [],
    `共用 playConfigSchema 有、PlayConfig 没有的键:${extra.join('、')} —— 接口收下它、原样写进快照,而读快照的代码不认识它。`);
});

test('① 行为:共用 schema 保留 maxOptionCents,不剥(盘点 #1 那一下丢的就是它)', () => {
  const tema = defaultLotteryConfig().plays.tema;
  const parsed = playsSchema.parse({ tema: { ...tema, maxOptionCents: 500 } });
  assert.equal(parsed.tema.maxOptionCents, 500);
});

// ── ② 两个路由各引用共用 schema,各一条 ──────────────────────────────────
const ROUTES: Array<[string, string]> = [
  ['配置接口', 'src/app/api/admin/lottery/route.ts'],
  ['期次接口', 'src/app/api/admin/lottery/draws/[id]/route.ts'],
];
for (const [label, rel] of ROUTES) {
  test(`② ${label}(${rel})的 plays 引用共用 playsSchema,不另写一份`, () => {
    const code = codeLines(read(rel));
    assert.match(code, /import\s*\{[^}]*\bplaysSchema\b[^}]*\}\s*from\s*'@\/lib\/lotteryConfig'/,
      `${label}没有从 @/lib/lotteryConfig 引入 playsSchema —— 它的玩法字段校验又不是那一份了`);
    assert.match(code, /\bplays:\s*playsSchema\b/, `${label}的 plays 字段没有用 playsSchema`);
    const hand = code.match(/\b(odds|minCents|maxCents|maxOptionCents)\s*:\s*z\./);
    assert.equal(hand, null,
      `${label}里又手写了玩法字段「${hand?.[0]}」—— 两份各写各的,少声明一个键就会被 zod 静默剥掉(盘点 #1)。改回引用 playsSchema。`);
  });
}

// ── ③ 接线:setDrawOdds 入库前走共用 schema 与 resolveDrawOptionCaps ───────
test('③ setDrawOdds 不再收 unknown,入库前过共用 schema 并按 resolveDrawOptionCaps 定上限', () => {
  const body = codeLines(regionFrom(read('src/lib/lottery.ts'), 'export async function setDrawOdds(', '\n}\n', '接线守卫:setDrawOdds'));
  const signature = body.split('\n')[0];
  assert.match(signature, /plays:\s*PlaysInput\b/, `setDrawOdds 的 plays 参数不是 PlaysInput:${signature}`);
  // 锚点随 T13c 改:本期赔率的写入口搬进了 `lotteryConfigStore.setDrawPlaysLocked`
  // (状态判定与写入要在期次行的 `FOR UPDATE` 锁内,「放松管控」才能在同一把锁里比对改前值)。
  // **判据一个字没动**,只是从「setDrawOdds 自己做」变成「setDrawOdds 必须走那个唯一写入口,
  // 而那个入口做」—— 两条一起钉,少一条就会出现「绕过写入口自己写一份」或「写入口不再校验」。
  assert.match(body, /setDrawPlaysLocked\(/, 'setDrawOdds 没有走带行锁的唯一写入口 —— 绕过去写等于两套口径');
  const store = codeLines(regionFrom(read('src/lib/lotteryConfigStore.ts'), 'export async function setDrawPlaysLocked(', '\n}\n', '接线守卫:setDrawPlaysLocked'));
  assert.match(store, /playsSchema\.parse\(/, '本期赔率写入口入库前没有过共用 playsSchema —— 服务层直调会把任意形状写进快照');
  assert.match(store, /resolveDrawOptionCaps\(/, '本期赔率写入口没有调 resolveDrawOptionCaps —— 缺键会落成「不限」、存量在售期会被中途封顶');
});

// ── ④ resolveDrawOptionCaps 的行为 ───────────────────────────────────────
const base = (cap?: number) => {
  const p = defaultLotteryConfig().plays.tema;
  return cap === undefined ? { enabled: p.enabled, odds: p.odds, minCents: p.minCents, maxCents: p.maxCents } : { ...p, maxOptionCents: cap };
};
const snapWith = (cap?: number) => ({ tema: base(cap) });

test('④ 请求缺 maxOptionCents → 沿用本期快照原值,不落成 0(草稿 / 排队 / 投注中都一样)', () => {
  for (const status of ['DRAFT', 'SCHEDULED', 'OPEN']) {
    const out = resolveDrawOptionCaps({ tema: base() }, snapWith(500), status);
    assert.equal(out.tema.maxOptionCents, 500, `${status}:缺键应沿用快照里的 500,实为 ${out.tema.maxOptionCents}`);
  }
});

test('④ 快照里有上限时,请求里的值照写(含显式 0 = 运营选了不限)', () => {
  assert.equal(resolveDrawOptionCaps({ tema: base(700) }, snapWith(500), 'OPEN').tema.maxOptionCents, 700);
  assert.equal(resolveDrawOptionCaps({ tema: base(0) }, snapWith(500), 'DRAFT').tema.maxOptionCents, 0);
});

test('④ 存量在售期(投注中、快照里本来没有上限)→ 忽略请求里的上限,不在卖到一半时封顶(PO 选 A)', () => {
  const out = resolveDrawOptionCaps({ tema: base(500) }, snapWith(undefined), 'OPEN');
  assert.equal('maxOptionCents' in out.tema, false, `存量在售期不应被写进上限,实为 ${out.tema.maxOptionCents}`);
});

test('④ 还没开卖的存量期(草稿 / 排队)照请求写入上限 —— 没有注单,封顶不伤玩家', () => {
  for (const status of ['DRAFT', 'SCHEDULED']) {
    assert.equal(resolveDrawOptionCaps({ tema: base(500) }, snapWith(undefined), status).tema.maxOptionCents, 500, status);
  }
});

test('④ 请求与快照都没有上限 → 仍不写(与改之前一样不封顶,不凭空补 0 或补配置值)', () => {
  const out = resolveDrawOptionCaps({ tema: base() }, snapWith(undefined), 'SCHEDULED');
  assert.equal('maxOptionCents' in out.tema, false);
});

test('④ 其余字段原样取请求里的值;请求里没有的玩法不从快照带回来(整份替换,与改之前相同)', () => {
  const req = { tema: { ...base(500), minCents: 200, odds: { '07': 20000 } } };
  const out = resolveDrawOptionCaps(req, { ...snapWith(500), sebo: base(300) }, 'DRAFT');
  assert.deepEqual(Object.keys(out), ['tema']);
  assert.deepEqual(out.tema, { enabled: true, odds: { '07': 20000 }, minCents: 200, maxCents: req.tema.maxCents, maxOptionCents: 500 });
});
