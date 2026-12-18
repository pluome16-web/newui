import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEGRADED_OF, degradedTable } from '../src/lib/cronDegraded';
import { OWNER_OF, ownerTag, isTenantMenuPath, type DegradedOwner, type DegradedLanding, type DegradedReader } from '../src/lib/cronDegradedOwner';
import { TENANT_MENUS } from '../src/lib/permissions';
import { corpusOf, sourceFragments, MARKDOWN } from './degradedCorpus';
import { regionFrom } from './sliceAt';

// 降级登记表的两件事(T06,2026-09-13):
//   ① 每一条都声明了处置方(平台 / 租户),声明为租户的必须指到租户后台真实存在的落点;
//   ② 进页面的每一句文案都没有 markdown —— 服务状况页用 antd `<Text>` 原样显示,星号就是星号。
//
// ② **喂摘要真跑,不 grep 源码行**(纪律 ②ˣ):六合彩的补救动作、拨测那两条、首例错误都不是
// 这个文件里的字面量,源码行干净证明不了页面上那句话干净。枚举器自己会不会漏分支,
// 由 ③ 用另一种原理核(源码里每段中文字面量都必须出现在真跑语料里)—— 两者不同源。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const KEYS = Object.keys(DEGRADED_OF);
// 两种读者各一份表(2026-09-18 T10,D-307):标记用词不同,`lottery-tick` 四档只在实例那份里。
// 语料按读者分开取 —— 只取本机那一份的话,另一种形态的文案(以及它开头的标记)一条都没人扫。
const READERS: DegradedReader[] = ['central', 'instance'];
const TABLES = { central: degradedTable('central'), instance: degradedTable('instance') } as const;
const corpusCache = new Map<string, string[]>();
const corpus = (key: string, reader: DegradedReader) => {
  const k = `${reader}:${key}`;
  if (!corpusCache.has(k)) corpusCache.set(k, corpusOf(TABLES[reader][key]));
  return corpusCache.get(k)!;
};

// ── 前置:扫描面没塌 ──────────────────────────────────────────────────────────

test('前置:登记表至少 30 条,六合彩与 VIP 周礼金两条在集合里', () => {
  assert.ok(KEYS.length >= 30, `DEGRADED_OF 只剩 ${KEYS.length} 条 —— 登记面塌了,下面的逐条断言在空转`);
  for (const k of ['lottery-tick', 'vip-weekly']) assert.ok(KEYS.includes(k), `${k} 不在 DEGRADED_OF 里 —— 扫描面丢了承重的那几条`);
});

// ── ① 处置方 ──────────────────────────────────────────────────────────────────

const JOB_KEYS = new Set([...read('src/lib/scheduler.ts').matchAll(/^    key: '([a-z0-9-]+)',$/gm)].map((m) => m[1]));

test('前置:调度器任务 key 解析得出来', () => {
  assert.ok(JOB_KEYS.size >= 20, `只解析出 ${JOB_KEYS.size} 个任务 key —— 解析口径不对,下面「是真任务」的断言在空转`);
});

for (const key of KEYS) {
  test(`处置方 · ${key}:声明了平台或租户,并写了理由`, () => {
    const o = (OWNER_OF as Record<string, DegradedOwner | undefined>)[key];
    assert.ok(o, `${key} 没有声明处置方 —— 服务状况页上这盏黄灯看不出该平台还是租户处理(去 cronDegradedOwner.ts 补一条)`);
    assert.ok(o.owner === 'platform' || o.owner === 'tenant', `${key} 的处置方是「${String(o.owner)}」,只能是 platform / tenant`);
    assert.ok(o.why.trim().length >= 6, `${key} 的处置方没写理由 —— 下一个人判不了它登得对不对`);
  });
}

test('处置方登记表里没有多余的 key(判据删了或改名,登记没跟)', () => {
  for (const key of Object.keys(OWNER_OF)) {
    assert.ok(key in DEGRADED_OF, `OWNER_OF 里的「${key}」在 DEGRADED_OF 里没有 —— 判据删了或改名了,这条登记指着空气`);
    assert.ok(JOB_KEYS.has(key), `OWNER_OF 里的「${key}」不是任何一条任务的 key`);
  }
});

// 2026-09-18 按 D-307 / D-308 重写前提(纪律 ②ᵈ:不是改措辞让它绿)。
// 原判定是「按 D-220 声明为平台处理 —— 六合彩结算滞留只归平台处理,租户侧不显示」,**D-307 推翻了 D-220 ①**:
// 滞留四档(待录号 / 待审核 / 积压 / 卡住)中心托管下只给租户看、自托管实例里租户看全部。
// 登记仍是「平台」,但理由换了:中心托管下平台文案里**剩下的**三档(续跑失败 / 开不了盘 / 场馆查询失败)全归平台;
// 实例里这一整条标【运维处理】(PRD §10 接受的风险:待录号 / 待审核两档的动作在后台,文案里已写明去哪一页)。
// 所以这里钉两件事:仍是平台 · 理由写的是 D-307 / D-308 而不是旧的 D-220 ①。
test('六合彩(lottery-tick)在中心托管下仍登记为平台处置,理由按 D-307 / D-308 写', () => {
  const o = OWNER_OF['lottery-tick'];
  assert.equal(o.owner, 'platform',
    'D-307 / D-308(PO 2026-09-18):中心托管下平台文案里剩下的续跑失败 / 开不了盘 / 场馆查询失败全归平台 —— 改它先回去找 PO');
  assert.match(o.why, /D-307/, '登记理由还没换成 D-307 的口径 —— 下一个人读到旧理由会以为「租户侧不显示」还成立');
  assert.doesNotMatch(o.why, /租户侧不显示/, '登记理由里还写着 D-220 ① 那句「租户侧不显示」—— 那个前提已被 D-307 推翻');
});

// 租户后台顶栏待办条(AdminShell 的 TODOS)。它是客户端组件,测试 import 不了,只能解析源码 ——
// 解析口径塌了由前置断言兜住。
function tenantTodos(): Map<string, string | null> {
  const region = regionFrom(read('src/app/admin/AdminShell.tsx'), 'const TODOS:', '\n  ];', 'AdminShell 顶栏待办表');
  const m = new Map<string, string | null>();
  for (const x of region.matchAll(/\{ key: '([a-z0-9-]+)', label: (?:'([^']*)'|[^,]+),/g)) m.set(x[1], x[2] ?? null);
  return m;
}

/** 落点有问题就返回原因,没问题返回 null。 */
function landingProblem(landing: DegradedLanding, todos: Map<string, string | null>): string | null {
  if ('todo' in landing) {
    if (!todos.has(landing.todo)) return `顶栏待办里没有 key「${landing.todo}」(现有:${[...todos.keys()].join('、')})`;
    const literal = todos.get(landing.todo);
    if (literal !== null && literal !== undefined && literal !== landing.label) return `顶栏待办「${landing.todo}」页面上叫「${literal}」,登记写的是「${landing.label}」`;
    return null;
  }
  if (!isTenantMenuPath(landing.menu)) return `「${landing.menu}」不在租户后台那一侧(租户后台地址以 /admin 开头)`;
  if (!TENANT_MENUS.some((m) => m.path === landing.menu)) return `租户后台菜单里没有「${landing.menu}」`;
  return null;
}

test('前置:顶栏待办表解析得出来,且判落点的函数两个方向都会判', () => {
  const todos = tenantTodos();
  assert.ok(todos.size >= 5, `只从 AdminShell 解析出 ${todos.size} 项待办 —— 解析口径不对,下面的落点断言在空转`);
  assert.equal(todos.get('lottery'), '六合彩待录号 / 待审核', '六合彩待办项的名字解析错了');
  // 判定函数自己不会判 = 下面的逐条断言恒绿
  assert.equal(landingProblem({ menu: '/admin/reward-budgets' }, todos), null);
  assert.equal(landingProblem({ todo: 'lottery', label: '六合彩待录号 / 待审核' }, todos), null);
  assert.ok(landingProblem({ menu: '/admin/no-such-page' }, todos), '不存在的租户菜单没被判出来');
  assert.ok(landingProblem({ menu: '/platform/games' }, todos), '平台侧页面被当成了租户落点');
  assert.ok(landingProblem({ todo: 'no-such-todo', label: 'x' }, todos), '不存在的待办项没被判出来');
  assert.ok(landingProblem({ todo: 'lottery', label: '别的名字' }, todos), '待办项名字对不上没被判出来');
});

test('声明为「租户」的每一条都指到租户后台真实存在的落点', () => {
  const todos = tenantTodos();
  const bad: string[] = [];
  for (const [key, o] of Object.entries(OWNER_OF) as Array<[string, DegradedOwner]>) {
    if (o.owner !== 'tenant') continue;
    const p = landingProblem(o.landing, todos);
    if (p) bad.push(`${key}:${p}`);
  }
  assert.deepEqual(bad, [], `这些条目声明为租户处理,却指不到租户后台的落点:${bad.join(';')}`);
});

// ── ② 文案无 markdown(逐条一个 test,纪律 ②⁷)─────────────────────────────────

for (const key of KEYS) {
  for (const reader of READERS) {
    test(`无 markdown · ${key} · ${reader}:喂摘要真跑出来的每一句都没有 ** 与反引号,且开头挂着这种读者的处置方标记`, () => {
      const outs = corpus(key, reader);
      assert.ok(outs.length > 0, `${key}(${reader})喂了全部口味也一句话都没说出来 —— 枚举器够不着它,下面的断言在空转`);
      const tag = ownerTag(OWNER_OF[key as keyof typeof OWNER_OF], reader);
      assert.ok(tag.length > 0, `${key} 的处置方标记是空的`);
      for (const msg of outs) {
        assert.doesNotMatch(msg, MARKDOWN, `${key}(${reader})的降级文案里有 markdown —— 服务状况页不解析它,运营看到的是字面星号 / 反引号:${msg}`);
        assert.ok(msg.startsWith(tag), `${key}(${reader})的降级文案开头没有处置方标记「${tag}」:${msg}`);
      }
    });
  }
}

// 2026-09-18 按读者拆开(T10,D-307,PRD §3.3 / §11 ② 选 A)。原来只有一种读者(平台运营),
// 现在自托管实例里读这句话的是租户超管,实例里没有「平台」—— 两种读者各钉一组,合成一条的话改坏其中一种照样绿(纪律 ②⁷)。
const OWNERS = [
  { owner: 'platform', why: 'x' },
  { owner: 'tenant', landing: { menu: '/admin/reward-budgets' }, why: 'x' },
  { owner: 'tenant', landing: { todo: 'lottery', label: '六合彩待录号 / 待审核' }, why: 'x' },
] as const satisfies readonly DegradedOwner[];

test('处置方标记 · 中心托管(平台运营读):三种写法逐字不变,且没有 markdown', () => {
  const tags = OWNERS.map((o) => ownerTag(o, 'central'));
  for (const t of tags) assert.doesNotMatch(t, MARKDOWN, `处置方标记里有 markdown:${t}`);
  // 逐字:平台页其余行改前改后必须一字不差(PRD §2 非目标「其余逐字不变」)。
  assert.equal(tags[0], '【平台处理】');
  assert.equal(tags[1], '【租户处理:租户后台「营销预算」】');
  assert.equal(tags[2], '【租户处理:租户后台「顶栏待办「六合彩待录号 / 待审核」」】');
});

test('处置方标记 · 自托管实例(租户超管读):不许出现「平台」,平台处置说【运维处理】、租户处置说【后台处理:…】', () => {
  const tags = OWNERS.map((o) => ownerTag(o, 'instance'));
  for (const t of tags) {
    assert.doesNotMatch(t, MARKDOWN, `处置方标记里有 markdown:${t}`);
    assert.doesNotMatch(t, /平台/, `实例里的标记说了「平台」—— 实例里没有平台,读的人会以为不关自己的事:${t}`);
  }
  assert.equal(tags[0], '【运维处理】', '平台处置在实例里要说「运维处理」(这件事要上服务器)');
  assert.equal(tags[1], '【后台处理:「营销预算」】', '租户处置在实例里要说「后台处理」并点名哪一页');
  assert.equal(tags[2], '【后台处理:顶栏待办「六合彩待录号 / 待审核」】');
});

test('没降级的一轮照旧是 null —— 挂标记不许把绿灯变黄(两种读者都看)', () => {
  for (const reader of READERS) {
    for (const key of KEYS) assert.equal(TABLES[reader][key]({}), null, `${key}(${reader}):空摘要被判成了降级 —— 这一行会永远黄着`);
  }
});

// ── ③ 枚举器没漏分支(与 ② 不同源的对照)──────────────────────────────────────

test('源码里每一段中文字面量都出现在真跑语料里(漏了 = 那个分支的星号会被静默放过)', () => {
  const frags = sourceFragments(read('src/lib/cronDegraded.ts'));
  assert.ok(frags.length >= 80, `只切出 ${frags.length} 段中文字面量 —— 切分口径塌了,这条对照在空转`);
  // 两种读者的语料合起来比:`lottery-tick` 那四档的字面量只在实例那份里跑得出来。
  const all = KEYS.flatMap((k) => READERS.flatMap((r) => corpus(k, r)));
  const missing = frags.filter((f) => !all.some((o) => o.includes(f)));
  assert.deepEqual(missing, [], `这些字面量在真跑语料里一次都没出现 —— 枚举器够不着那个分支,得给 degradedCorpus 补一种口味:${missing.join(' | ')}`);
});
