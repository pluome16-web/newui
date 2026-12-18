import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { providerKeys, landingOf, noneReason } from './providerLandings';
import { repoFiles } from './scanFiles';

// ── 种子目录与运行时目录必须逐款一致 ──────────────────────────────────────────
//
// **这条守卫 2026-08-28 之前并不存在**,而 `prisma/seed.ts` 的注释里写着「单测钉住两边同步」。
// 实际后果:cryptogame 那 12 款在 `providerGames.ts` 里早已是 `cryptoindex`,
// 而种子里还是 `crash`/`table` —— 两边漂了,没有任何东西会红。
//
// 为什么这件事要紧:种子是**重装一套环境的唯一路径**。分类漂开的形态是
// 「新环境里加密指数厅是空的,12 款游戏散落在快开和桌游里」,而且不报错。
// 同一类事 2026-08-07 盘点已经吃过一次(生产建行的唯一路径当时只有 E2E 脚本)。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/** 从一段源码里解出 `{ externalCode: 'x', name: 'y', category: 'z' }` 三元组。 */
function parseGames(src: string, arrayName: string): Array<[string, string, string]> {
  const start = src.indexOf(arrayName);
  assert.ok(start >= 0, `找不到 ${arrayName} —— 守卫在空转`);
  const body = src.slice(start, src.indexOf('];', start));
  const out = [...body.matchAll(/externalCode: '([^']+)', name: '([^']+)', category: '([^']+)'/g)]
    .map((m) => [m[1], m[2], m[3]] as [string, string, string]);
  assert.ok(out.length > 0, `${arrayName} 一款都没解出来 —— 守卫在空转`);
  return out;
}

const seed = read('prisma/seed.ts');
const runtime = read('src/lib/providerGames.ts');

// ── 按落点登记动态枚举(task-14,2026-09-04)────────────────────────────────────
// 原来这里写死了两对种子表名字 —— 下一家带着自己的种子表接进来时,
// 这条守卫**照样全绿**,而那家的分类会在重装环境后漂掉。现在从 `PROVIDER_LANDINGS`
// 的 `seedTable` 取,没有种子表的那家写 `{ none: 理由 }`(EliteHubz 是真拉目录)。
test('每家登记的种子表都与运行时目录逐款一致(按落点登记动态枚举)', () => {
  let checked = 0;
  for (const p of providerKeys()) {
    const t = landingOf(p).seedTable;
    if (noneReason(t, `${p} 的 seedTable`)) continue;
    const { runtime: runtimeName, seed: seedName } = t as { runtime: string; seed: string };
    const a = parseGames(seed, seedName);
    const b = parseGames(runtime, runtimeName);
    assert.equal(a.length, b.length, `${p} 款数对不上:种子 ${a.length} / 运行时 ${b.length}`);
    const byCode = new Map(b.map((g) => [g[0], g]));
    for (const [code, name, cat] of a) {
      const r = byCode.get(code);
      assert.ok(r, `${p} 种子里的 ${code} 在运行时目录里不存在`);
      assert.equal(name, r[1], `${p} 的 ${code} 名字两边不一致`);
      // **分类必须比** —— 漏了这一项正是 2026-08-28 查出的那次漂移。
      assert.equal(cat, r[2], `${p} 的 ${code} 分类两边不一致(种子 ${cat} / 运行时 ${r[2]})—— 重装环境会把它归错厅`);
    }
    checked += 1;
  }
  // 下限 1:2026-09-04 直连 PP 电子退役,它那张 8 款的种子表随之删除,现在只剩 cryptogame 一张
  //(EliteHubz 目录真拉接口、无种子表)。改这个数之前先确认是产品决定,不是登记表塌了。
  assert.ok(checked >= 1, `前置断言:只核到 ${checked} 张种子表,落点登记塌了 —— 不是「种子表变少了」`);
});

test('种子里的分类必须都是真实存在的内置分类键', () => {
  const src = read('src/lib/gameCategories.ts');
  const block = src.slice(src.indexOf('BUILTIN_CATEGORIES: BuiltinCategory[] = ['));
  const keys = new Set([...block.slice(0, block.indexOf('\n];')).matchAll(/\{ key: '(\w+)'/g)].map((m) => m[1]));
  assert.ok(keys.size >= 8, `只解出 ${keys.size} 个内置分类键 —— 守卫在空转`);
  let scanned = 0;
  for (const p of providerKeys()) {
    const t = landingOf(p).seedTable;
    if (noneReason(t, `${p} 的 seedTable`)) continue;
    for (const [code, , cat] of parseGames(seed, (t as { seed: string }).seed)) {
      assert.ok(keys.has(cat), `${p} 种子里 ${code} 的分类「${cat}」不是内置分类键 —— 重装后它解析不到分类`);
      scanned += 1;
    }
  }
  assert.ok(scanned >= 12, `前置断言:只核了 ${scanned} 款种子游戏,落点登记塌了`);
});

test('返水/打码的分组轴必须就是内置分类,不许在客户端手抄一份', () => {
  // 2026-08-28 查出:手抄的那一版漏了「捕鱼」与「加密指数」两组,
  // 而加密指数的注释里明写着「要单独定价的在这一页给本组配率」—— 那个组却选不到。
  // 失败形态是静默的:少一个组 = 那一档只能吃默认率,没有任何地方会报错。
  // ⚠️ **正向那一半 2026-09-08(战役 T12)没有落点了。** 那条「服务端传分组轴」的链
  // 长在旧页的五层编辑面上,而 PRD D-3 取消经验比例之后整个编辑面摘掉了,
  // 那一页再也不需要分组轴。**反向那一半仍然承重、而且更要紧**:
  // 手抄的分类清单漏一组是完全静默的(2026-08-28 实撞:漏了「捕鱼」与「加密指数」,
  // 那两组因此永远选不到、只能吃默认率)。所以改成扫**整个后台**,不只扫那一页。
  const admin = repoFiles(/^src\/app\/admin\/.*\.tsx$/);
  assert.ok(admin.length >= 30, `只扫到 ${admin.length} 个后台页 —— 扫描面塌了,守卫会空转`);
  const copied = admin.filter((f) => /const GROUPS = \[|const CATEGORIES = \[/.test(read(f)));
  assert.deepEqual(copied, [], '后台页里出现了手抄的分类清单 —— 漏一组是完全静默的,那一组只能吃默认率');
});
