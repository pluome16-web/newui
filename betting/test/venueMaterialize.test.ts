import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import {
  rebateSignature, normalizeMatrix, pickVenuePrice, chooseGlobalPricing,
  classifyOverride, coefReproducesExactly, compareGame,
  venueWagerMajority, wagerByVenueFrom, wagerOverrideDestination, type RebateCfgLike,
} from '../scripts/venueMaterializeSpec';
import { venueWagerBps, pricedVenueCount, wagerScopeV2Of, WAGER_FULL_BPS } from '../src/lib/wagerVenueSpec';

// 存量物化(战役 T06)的判定口径 —— **行为断言,不是 grep 源码**(纪律 ②ˣ)。
//
// 这一批断言守的是本单唯一交付物的正确性:对照报告说「返水逐位相同」时,
// 它必须真的相同;说差异为零时,它必须**有能力**报出非零。

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
const LV = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const mx = (m: Record<string, number>, mode: 'realtime' | 'daily' = 'daily'): RebateCfgLike =>
  ({ mode, pricing: 'matrix', matrix: m });
const full = (base: number, mode: 'realtime' | 'daily' = 'daily'): RebateCfgLike =>
  mx(Object.fromEntries(LV.map((l) => [String(l), base * (l + 1)])), mode);

// ── ① 规范签名:两份配置行为逐位相同 ⇔ 签名相同 ─────────────────────────────

test('① 缺格与显式 0 是同一件事(`rebateRateBps` 对缺失等级就是按 0 算)', () => {
  assert.equal(rebateSignature(mx({ '0': 100 }), LV), rebateSignature(mx({ '0': 100, '1': 0, '9': 0 }), LV));
  assert.deepEqual(normalizeMatrix(mx({ '0': 100 }), [0, 1]), { '0': 100, '1': 0 });
});

test('① 结算方式进签名 —— 实时改日结玩家能感觉到,只比费率会让它静默溜过报告', () => {
  assert.notEqual(rebateSignature(full(10, 'realtime'), LV), rebateSignature(full(10, 'daily'), LV));
});

test('① 阶梯签名与书写顺序无关,但与档位内容有关', () => {
  const a: RebateCfgLike = { mode: 'daily', pricing: 'tiered', tiers: [{ minCents: 10, bps: 5 }, { minCents: 1, bps: 2 }] };
  const b: RebateCfgLike = { mode: 'daily', pricing: 'tiered', tiers: [{ minCents: 1, bps: 2 }, { minCents: 10, bps: 5 }] };
  const c: RebateCfgLike = { mode: 'daily', pricing: 'tiered', tiers: [{ minCents: 1, bps: 2 }, { minCents: 10, bps: 6 }] };
  assert.equal(rebateSignature(a, LV), rebateSignature(b, LV));
  assert.notEqual(rebateSignature(a, LV), rebateSignature(c, LV));
});

// ── ② 一行场馆按哪一份价 ───────────────────────────────────────────────────

test('② 多数派留下,少数派原样交出去(它们要被拆成自己的 games 行)', () => {
  // ⚠️ **多数派必须不是签名字典序最靠前的那一个**,否则「取多数派」与「取第一个」
  // 算出同一个答案,这条断言就验不到任何东西(证伪实测:把取多数派改成取第一个,
  // 原来那版用例照样全绿)。这里让 full(99) 占 2 席、full(10) 占 1 席 ——
  // 而 `daily|matrix|10,…` 的字典序在 `daily|matrix|99,…` 之前。
  const pick = pickVenuePrice([
    { gameCode: 'a', cfg: full(10) },
    { gameCode: 'b', cfg: full(99) }, { gameCode: 'c', cfg: full(99) },
  ], LV);
  assert.equal(pick.count, 2);
  assert.equal(pick.sig, rebateSignature(full(99), LV));
  assert.deepEqual(pick.outliers.map((o) => o.gameCode), ['a']);
});

test('② 并列时取签名字典序最小 —— 同一份输入每次算出同一个答案(去随机性)', () => {
  const one = pickVenuePrice([{ gameCode: 'a', cfg: full(10) }, { gameCode: 'b', cfg: full(99) }], LV);
  const other = pickVenuePrice([{ gameCode: 'b', cfg: full(99) }, { gameCode: 'a', cfg: full(10) }], LV);
  assert.equal(one.sig, other.sig);
});

test('② 全员都没定过价 → 这一行不进价目表(null,**不是**编一个默认值)', () => {
  const pick = pickVenuePrice([{ gameCode: 'a', cfg: null }, { gameCode: 'b', cfg: null }], LV);
  assert.equal(pick.cfg, null);
  assert.deepEqual(pick.outliers, []);
});

// ── ③ 全站定价模式 ────────────────────────────────────────────────────────

test('③ 矩阵与阶梯混存 → 取多数派,少数派一个不落地交出来', () => {
  const tiered: RebateCfgLike = { mode: 'daily', pricing: 'tiered', tiers: [{ minCents: 1, bps: 2 }] };
  const r = chooseGlobalPricing([
    { gameCode: 'a', cfg: full(10) }, { gameCode: 'b', cfg: full(10) }, { gameCode: 'c', cfg: tiered },
  ]);
  assert.equal(r.pricing, 'matrix');
  assert.deepEqual(r.minority, ['c']);
});

test('③ 并列取矩阵 —— 阶梯只支持日结,选它会把实时行一起改掉,方向更重', () => {
  const tiered: RebateCfgLike = { mode: 'daily', pricing: 'tiered', tiers: [{ minCents: 1, bps: 2 }] };
  assert.equal(chooseGlobalPricing([{ gameCode: 'a', cfg: full(10) }, { gameCode: 'b', cfg: tiered }]).pricing, 'matrix');
});

test('③ 一款都没配返水 → 矩阵,且没有少数派', () => {
  assert.deepEqual(chooseGlobalPricing([{ gameCode: 'a', cfg: null }]), { pricing: 'matrix', minority: [] });
});

// ── ④ PRD §3.8 转换表 ─────────────────────────────────────────────────────

test('④ 无处可继承的自有费率 → games 场馆行', () => {
  assert.equal(classifyOverride(full(10), null, LV).kind, 'games_row');
});

test('④ 等比降价且取整对得齐 → 有效投注系数', () => {
  // 50bps ← 100bps 是安全的一档:`b×50 mod 10000 < 50` 只在 b 是 200 的倍数(偶数)时成立,
  // 而两次取整只在**奇数**注额上可能少一分。见下面 ⑤ 那两条。
  const c = classifyOverride(mx({ '0': 50 }), mx({ '0': 100 }), [0]);
  assert.equal(c.kind, 'coef');
  assert.equal(c.coefBps, 5000);
});

test('④ 全 0 → 系数 0(这款游戏整个不算流水)', () => {
  const c = classifyOverride(mx(Object.fromEntries(LV.map((l) => [String(l), 0]))), full(10), LV);
  assert.equal(c.kind, 'coef');
  assert.equal(c.coefBps, 0);
});

test('④ 任一等级加价 → games 行(系数只能降,降不出加价)', () => {
  const up = { ...(full(5).matrix as Record<string, number>), '3': 9999 };
  assert.equal(classifyOverride(mx(up), full(10), LV).kind, 'games_row');
});

test('④ 非等比降价 → games 行(系数对所有等级同比例,表达不了)', () => {
  const uneven = { ...(full(5).matrix as Record<string, number>), '3': 7 };
  assert.equal(classifyOverride(mx(uneven), full(10), LV).kind, 'games_row');
});

test('④ 结算方式不同 → games 行(系数改不了「什么时候结」)', () => {
  assert.equal(classifyOverride(full(5, 'realtime'), full(10, 'daily'), LV).kind, 'games_row');
});

test('④ 阶梯定价 → games 行(「逐等级等比」在阶梯上没有定义)', () => {
  const tiered: RebateCfgLike = { mode: 'daily', pricing: 'tiered', tiers: [{ minCents: 1, bps: 2 }] };
  assert.equal(classifyOverride(tiered, full(10), LV).kind, 'games_row');
});

test('④ 等比但比例不是整数万分比 → games 行', () => {
  // 继承 3bps / 自有 1bps = 1/3,换算成万分比是 3333.33…
  assert.equal(classifyOverride(mx({ '0': 1 }), mx({ '0': 3 }), LV).kind, 'games_row');
});

// ── ⑤ 两次向下取整:比例对得上 ≠ 金额对得上 ─────────────────────────────────

test('⑤ 实测反例:继承 32bps / 自有 2bps(等比 6.25%)在 5000 分的注上差 1 分 → 退回 games 行', () => {
  // 旧:floor(5000×2/10000)=1;新:floor(floor(5000×625/10000)×32/10000)=floor(312×32/10000)=0。
  assert.equal(coefReproducesExactly(mx({ '0': 2 }), mx({ '0': 32 }), 625, [0]), false);
  const c = classifyOverride(mx({ '0': 2 }), mx({ '0': 32 }), [0]);
  assert.equal(c.kind, 'games_row');
  assert.match(c.why, /取整/);
});

test('⑤ 取整对得齐的那一档,整个周期内逐位同额', () => {
  assert.equal(coefReproducesExactly(mx({ '0': 50 }), mx({ '0': 100 }), 5000, [0]), true);
});

test('⑤ **连整表打五折都常常对不上** —— 30bps→15bps 在 667 分的注上差一分', () => {
  // 这条钉住的是一个反直觉的事实:比例干净不代表金额干净。少了它,下一个人会以为
  // 「等比降价 → 系数」这条分支在真实费率表上是常态,而实际几乎总是退回 games 行。
  assert.equal(coefReproducesExactly(mx({ '0': 15 }), mx({ '0': 30 }), 5000, [0]), false);
  assert.equal(classifyOverride(full(5), full(10), LV).kind, 'games_row');
});

// ── ⑥ 对照 ────────────────────────────────────────────────────────────────

test('⑥ 同一份配置 → 逐位相同', () => {
  const d = compareGame({ oldCfg: full(10), newCfg: full(10), newCoefBps: 10000, levels: LV, betCents: 10_000n, dailyTurnoverCents: 0n });
  assert.equal(d.same, true);
});

test('⑥ 只有结算方式变了(金额一分不差)也算差异 —— 玩家看得见', () => {
  const d = compareGame({ oldCfg: full(10, 'realtime'), newCfg: full(10, 'daily'), newCoefBps: 10000, levels: LV, betCents: 10_000n, dailyTurnoverCents: 0n });
  assert.equal(d.same, false);
});

test('⑥ 旧有返水、新归不到场馆(未归属)→ 差异,且逐等级金额掉到 0', () => {
  const d = compareGame({ oldCfg: full(10), newCfg: null, newCoefBps: 10000, levels: LV, betCents: 10_000n, dailyTurnoverCents: 0n });
  assert.equal(d.same, false);
  assert.ok(d.levels.every((x) => x.newCents === 0n));
  assert.ok(d.levels.some((x) => x.oldCents > 0n));
});

test('⑥ 系数折进新值:自有 50% 的旧价 vs 继承价×50% 系数 → 逐位相同', () => {
  const d = compareGame({ oldCfg: full(5), newCfg: full(10), newCoefBps: 5000, levels: LV, betCents: 10_000n, dailyTurnoverCents: 0n });
  assert.equal(d.same, true);
});

test('⑥ 阶梯:同样的当日打码额落到不同档 → 差异', () => {
  const a: RebateCfgLike = { mode: 'daily', pricing: 'tiered', tiers: [{ minCents: 1000, bps: 500 }] };
  const b: RebateCfgLike = { mode: 'daily', pricing: 'tiered', tiers: [{ minCents: 9000, bps: 500 }] };
  const d = compareGame({ oldCfg: a, newCfg: b, newCoefBps: 10000, levels: [0], betCents: 10_000n, dailyTurnoverCents: 5_000n });
  assert.equal(d.same, false);
});

// ── ⑦ 结构守卫 ────────────────────────────────────────────────────────────

test('⑦ 判定层是**纯层**:不许 import prisma / server-only / 查库模块', () => {
  // ⚠️ **按 import 说明符整条判,不做子串匹配**。第一版写的是
  // `src.includes("from '/prisma")`,而真实写法是 `from '../src/lib/prisma'` ——
  // 那个子串永远不出现,于是往纯层里插一句 `import { prisma }` 照样全绿
  //(证伪当场撞到)。与玩家端规范那条「先问这个名字是不是别的名字的前缀」同一个坑。
  const src = read('scripts/venueMaterializeSpec.ts');
  const specs = [...src.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  assert.ok(specs.length >= 2, `只解析出 ${specs.length} 条 import —— 正则失配了`);
  const banned = /(^|\/)(prisma|games|gameCategories|venues|rebateAccrual)$|^server-only$/;
  const bad = specs.filter((x) => banned.test(x));
  assert.deepEqual(bad, [],
    'venueMaterializeSpec 引到了带 IO 的模块 —— 它一旦不纯,这一整批断言就要连着数据库跑');
});

test('⑦ 费率算术只有一份:物化脚本必须调 `src/lib/rebate`,不许自己写 bps 乘除', () => {
  const src = read('scripts/venueMaterializeSpec.ts');
  assert.match(src, /from '\.\.\/src\/lib\/rebate'/, '没有调共享的费率算术');
  assert.match(src, /rebateRateBps/, '没有调 rebateRateBps');
  // 自己写一份的形态是 `x * bps / 10000`,那会让报告与计提各按一套算。
  assert.ok(!/\/\s*10000n/.test(src.replace(/COEF_CHECK_PERIOD/g, '')),
    '判定层里出现了自己的万分比除法 —— 费率算术必须走 rebate.ts / turnoverCoef.ts');
});

test('⑦ 新值必须来自**真读侧**(rebateVenueSpec + rebate),不是脚本另算一份', () => {
  const src = read('scripts/materialize-venues.ts');
  assert.match(src, /venueRateConfig/, '没有用 rebateVenueSpec.venueRateConfig 取新费率');
  assert.match(src, /dailyCapCentsFor/, '没有用 rebateVenueSpec.dailyCapCentsFor 取新日封顶');
  assert.match(src, /from '\.\.\/src\/lib\/venueOverviewSpec'/, '归属没有走生效值总览那一份判定');
});

test('⑦ 对生产库写入要显式加闸(开发会话只在 betting_test 上写)', () => {
  const src = read('scripts/materialize-venues.ts');
  assert.match(src, /--yes-production/, '缺少对生产库写入的显式闸');
  // 勘误(2026-09-14,PRD one-time-ops-watch §3.9):这里原来钉的是 `db === 'betting'` —— 按「生产库叫什么」判,
  // 线上 Neon 库名是 neondb,那道闸拦不住,加 --apply 就直接写(盘点 audit-2026-09-13 #15)。
  // 原判定把一个更弱的闸锁住了;现在钉「只有测试库放行」,判定行为由 test/oneTimeOps.test.ts 喂库名真跑。
  assert.match(src, /if \(productionWriteNeedsFlag\(db, APPLY\)\)/, '写入闸没有走「不是测试库就要显式确认」的判定');
  assert.doesNotMatch(src, /db === 'betting'/, '按库名 betting 判生产的旧写法回来了 —— 线上 neondb 会被直接放行');
});

test('⑦ 物化脚本与它的 E2E 都在仓库扫描面里(未 add 的新文件会让守卫全瞎)', () => {
  const files = repoFiles(/^scripts\/.*\.ts$/);
  assert.ok(files.length >= 20, `只扫到 ${files.length} 个脚本 —— 扫描面塌了`);
  for (const f of ['scripts/materialize-venues.ts', 'scripts/venueMaterializeSpec.ts', 'scripts/e2e-venue-materialize.ts']) {
    assert.ok(files.includes(f), `${f} 不在扫描面里 —— 这一批守卫对它是瞎的`);
  }
});

// ⑦「交接文档把物化脚本登记成漏了会静默失效的一次性动作」已并进 test/handover.test.ts G1-05
// (2026-09-11 T09;与 deployPipeline 那条同一件事,并成一行,保留更严的 `materialize-venues.ts`)。

// ── ⑧ dry-run 必须真的一个字节都不写(战役 T20 · 裁决 D-29)───────────────────
//
// 缘起:dry-run 的第一件事是 `listTenantGames`,而它开头就 `ensureTenantGames` ——
// 关卡验收实测**一个全新租户跑完多出 2375 行 `TenantGame`**,而报告第一行印着
// 「一个字节都没写」;更糟的是生产闸只拦 `--apply`,dry-run 对生产完全不设防,
// 恰恰是上线手册让运维**先在生产上跑**的那一档。
//
// 这件事此前只被登记成一条教训(「以后动生产库前先 grep 确认没有写」)——
// 那是给人看的纪律,扛不过失忆(教训 L-36)。所以下面钉两条,**各按不同的原理算**:
// ⑧-1 认名字(会补授权行的那两个函数不许再出现,且 games.ts 只许引只读函数);
// ⑧-2 认结构(每一处库写原语都必须落在 `if (APPLY` 块里)。
// 只有 ⑧-2 的话,把 `listTenantGames` 调回去照样全绿 —— 它是**间接**写,
// 写原语长在 games.ts 里,本文件一个都扫不到(纪律:守卫要用别的原理再钉一条)。

/** 剥掉注释再判 —— 上面这段说明里就写着被禁的那两个名字(纪律 ②ʸ:主张 vs 对主张的引用)。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/([^:])\/\/.*$/gm, '$1');
}

/** `if (APPLY …) { … }` 的字符区间(按花括号配对,不靠缩进/锚点)。 */
function applyBlocks(code: string): [number, number][] {
  const out: [number, number][] = [];
  for (const m of code.matchAll(/if\s*\(\s*APPLY\b/g)) {
    const open = code.indexOf('{', m.index!);
    if (open < 0) continue;
    let depth = 0;
    for (let i = open; i < code.length; i++) {
      if (code[i] === '{') depth++;
      else if (code[i] === '}' && --depth === 0) { out.push([m.index!, i]); break; }
    }
  }
  return out;
}

test('⑧-1 dry-run 只读:物化脚本不许引会补 `TenantGame` 行的函数', () => {
  const raw = read('scripts/materialize-venues.ts');
  const code = stripComments(raw);
  // 前置断言:剥注释别剥过头,否则下面全是「在空串里找不到」的假绿。
  // ⚠️ 锚点要选**修好前后都有**的东西 —— 第一版拿新取数函数名当锚,于是把写调用放回去证伪时,
  // 红在了「stripComments 剥过头」这句上,理由完全指向别处(证伪当场撞到)。
  assert.match(code, /async function materializeTenant/, 'stripComments 剥过头 —— 连主函数都没了,这条守卫在空转');
  assert.ok(code.length > raw.length * 0.3, `剥完只剩 ${code.length}/${raw.length} 字符 —— 剥过头了`);

  for (const w of ['listTenantGames', 'ensureTenantGames']) {
    assert.ok(!code.includes(w),
      `物化脚本又调了 ${w} —— 它会给目录里每一款补一行 TenantGame(全新租户实测 2375 行),`
      + '而 dry-run 的报告写着「一个字节都没写」,且生产闸只拦 --apply');
  }

  // 上面认的是**已知**的两个写入者。这一段认的是**将来新加的**:
  // games.ts 里只许引这几个确认过不写库的,加名字之前先去看它的函数体。
  const READONLY = new Set(['catalogMeta']);
  const imports = [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/src\/lib\/games'/g)];
  const refs = /['"]\.\.\/src\/lib\/games['"]/.test(code);
  assert.equal(refs, imports.length > 0,
    '引了 games.ts 但不是具名 import(`import * as` / 动态 import)—— 这条守卫看不见它引了什么');
  for (const m of imports) {
    for (const name of m[1].split(',').map((x) => x.trim().replace(/^type\s+/, '')).filter(Boolean)) {
      assert.ok(READONLY.has(name),
        `从 games.ts 引了 ${name},而它不在只读白名单里 —— 先确认它不写库,再把它加进 READONLY`);
    }
  }
});

test('⑧-2 每一处库写原语都必须落在 `if (APPLY` 块里', () => {
  const code = stripComments(read('scripts/materialize-venues.ts'));
  const blocks = applyBlocks(code);
  assert.ok(blocks.length >= 2, `只认出 ${blocks.length} 个 if (APPLY) 块 —— 花括号配对失效了,这条守卫在空转`);

  const WRITE = /\.(createMany|create|upsert|updateMany|update|deleteMany|delete)\(|\b(ensureAutoVenues|createVenue|updateTenantConfig|ensureTenantGames)\(/g;
  const hits = [...code.matchAll(WRITE)];
  assert.ok(hits.length >= 4, `只扫到 ${hits.length} 处库写原语 —— 正则失配了(改了写法就回来改这里)`);

  for (const h of hits) {
    const at = h.index!;
    const inside = blocks.some(([a, b]) => at > a && at < b);
    const line = code.slice(0, at).split('\n').length;
    assert.ok(inside,
      `第 ${line} 行的 \`${h[0]}\` 在 if (APPLY) 之外 —— dry-run 会走到它,而报告写着「一个字节都没写」`);
  }
});

test('⑧-3 脚本开头要打出连的是哪个库,且不许把 DATABASE_URL 原样印出去', () => {
  const code = stripComments(read('scripts/materialize-venues.ts'));
  assert.match(code, /function dbTarget\(/, '没有「连的是哪个库」的解析函数');
  // Prisma 加载的是**主仓**那份 .env(node_modules 软链回主仓),worktree 里改它不生效 ——
  // 关卡验收就是这么不小心连到生产的,所以运维必须一眼看到自己连的是哪个库。
  const main = code.slice(code.indexOf('async function main()'));
  assert.ok(main.length > 200, 'main() 找不到了 —— 锚点失配');
  assert.match(main.slice(0, 600), /console\.log\([^)]*连接的库/,
    'main() 开头没有把「连接的库」打出来');
  assert.ok(!/console\.(log|error)\([^)]*process\.env\.DATABASE_URL/.test(code),
    '把 DATABASE_URL 原样打出来了 —— 里面有账号密码');
});


// ── ⑨ 打码贡献的存量物化(战役 T11)────────────────────────────────────────
//
// 🔴 本节第一条是这一单最承重的判据:**只存例外**。新模型的取值是「缺 key = 100%」,
// 所以把 100% 显式写满是**错的** —— 行为不变,但后台那句「共 N 行 · 已定价 M 行」
// 会把运营从没设过的行也算成定过价(D-26 的镜像错误)。

test('⑨-1 🔴 只存例外:等于 100% 的行不许进 `wager.byVenue`', () => {
  const out = wagerByVenueFrom([
    { key: 'v:A:egame', bps: 5000 },
    { key: 'v:B:egame', bps: WAGER_FULL_BPS },   // 100% —— 必须被删掉
    { key: 'v:C:live', bps: 0 },
    { key: 'v:D:live', bps: WAGER_FULL_BPS },
  ]);
  assert.deepEqual(Object.keys(out).sort(), ['v:A:egame', 'v:C:live'],
    '100% 的行落库了 —— 新模型「缺 key = 100%」,写满等于把「运营还没设」说成「运营设过了」');
  assert.equal(out['v:A:egame'], 5000);
  assert.equal(out['v:C:live'], 0, '0% 是真的例外,不许当成「没配」删掉');
});

test('⑨-2 🔴 只存例外的**真实**后果:写进每一笔奖金冻结快照的键集合', () => {
  // ⚠️ **勘误(T11 证伪当场查出)**:派单 §2.1 给的第二条理由是「页面会说假话 ——
  // `pricedVenueCount` 会把 26 行全算成定过价」。**那条不成立。**
  // 下游三个消费方(`pricedVenueCount` / `describeWagerScopeV2` / `bpsFormFromBlock`)
  // 全都按**值**过滤 `!== 100%`,不是按键的有无,所以写满 100% 它们一个字都不会变 ——
  // 我第一版就是照那句话写的守卫,把 100% 写回去之后**它照样绿**(纪律:把一句没验证过的
  // 话钉进守卫 = 给它上了锁)。
  // 真正会变的是**存进去的键集合本身**,而它会被 `wagerScopeV2Of` 原样冻进
  // **每一笔**新发奖金的快照里,永久留着一堆「等于默认值」的行。加上 D-26 那条
  // (留空才分得开「运营还没设」与「运营决定就是 100%」),这才是本条的判据。
  const written = wagerByVenueFrom([
    { key: 'a', bps: WAGER_FULL_BPS }, { key: 'b', bps: WAGER_FULL_BPS },
    { key: 'c', bps: WAGER_FULL_BPS }, { key: 'd', bps: 3000 },
  ]);
  const snap = wagerScopeV2Of({ wager: { byVenue: written } });
  assert.deepEqual(Object.keys(snap.venues ?? {}), ['d'],
    '把等于 100% 的行写进去了 —— 它们会被冻进每一笔奖金快照,永久携带一堆等于默认值的行');
  // 报告正文里也不许再出现那句被证伪的理由(它一度同时写在派单、守卫和给 PO 的报告里)。

  // 而没落库的那三行,取值仍然是 100%(行为一个字节不变 —— 这正是可以删的理由)。
  for (const k of ['a', 'b', 'c']) assert.equal(venueWagerBps({ byVenue: written }, k), WAGER_FULL_BPS);
  assert.equal(pricedVenueCount({ byVenue: written }), 1);
});

test('⑨-3 越界值夹进 [0,100%],并且夹完等于 100% 的照样不落库', () => {
  const out = wagerByVenueFrom([{ key: 'hi', bps: 99999 }, { key: 'lo', bps: -5 }, { key: 'x', bps: 4200 }]);
  assert.equal('hi' in out, false, '夹到 100% 之后它就是「没定过价」,不该落库');
  assert.equal(out.lo, 0);
  assert.equal(out.x, 4200);
});

test('⑨-4 场馆价 = 成员多数派,并列取小的那个(同一份输入每次同一个答案)', () => {
  assert.equal(venueWagerMajority([5000, 5000, 10000]), 5000);
  assert.equal(venueWagerMajority([10000, 5000]), 5000, '并列时取小的 —— 去随机性,与 pickVenuePrice 同一条');
  assert.equal(venueWagerMajority([]), WAGER_FULL_BPS, '一个成员都没有的行 = 没定过价 = 100%');
});

test('⑨-5 逐游戏覆盖的去向:0 进排除名单,非 0 进报告(PRD §3.8 第 3 条)', () => {
  assert.equal(wagerOverrideDestination(0), 'excluded');
  assert.equal(wagerOverrideDestination(1), 'report');
  assert.equal(wagerOverrideDestination(5000), 'report');
  assert.equal(wagerOverrideDestination(WAGER_FULL_BPS), 'report',
    '显式写成 100% 也是运营的一次决定,不能当成「没配」悄悄丢掉');
});

// 纯函数守卫不覆盖**接线**(纪律 ②⁗):函数写对、脚本自己另拼一份 byVenue,
// 故障形态一模一样(后台「已定价」数只增不减,而这里全绿)。
test('⑨-6 接线:物化脚本必须调 `wagerByVenueFrom`,不许自己往 byVenue 塞键', () => {
  const code = stripComments(read('scripts/materialize-venues.ts'));
  assert.match(code, /wagerByVenueFrom\(/, '脚本没调那条「只存例外」的判定');
  assert.match(code, /rep\.wagerWritten\s*=\s*byVenueWager/,
    '落库的那份没有进报告 —— PO 看不到「搬了哪些」,而那正是本单的交付物');
  assert.ok(!/byVenue\s*\[[^\]]*\]\s*=/.test(code),
    '脚本里出现了 `byVenue[...] = ...` —— 绕过了「只存例外」那条判定');
});

test('⑨-7 接线:打码新值走**真读侧**(`resolveWagerBpsV2`),不是脚本自己另算一份', () => {
  const code = stripComments(read('scripts/materialize-venues.ts'));
  assert.match(code, /r\.newWagerBps\s*=\s*resolveWagerBpsV2\(/,
    '报告里的「新打码」不是真读侧算的 —— 那道对照闸就成了一句自说自话');
  assert.ok(!/newWagerBps\s*=\s*[^;]*majority\(/.test(code),
    '还留着 T06 那份「预演」算法 —— 它与运行时不是同一套(纪律 ①)');
});
