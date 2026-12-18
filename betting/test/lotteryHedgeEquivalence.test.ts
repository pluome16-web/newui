import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  findHedgePairs, findLinkedHedgePairs, type HedgeBet, type HedgePair,
} from '../src/lib/lotteryHedge';
import { regionFrom } from './sliceAt';

// 对冲刷佣检测改成「按人查关联」之后,告警结果必须与旧写法逐一相同(战役「六合彩结算吞吐」T07 · D-294)。
//
// 旧写法 = `findHedgePairs` 两两配出候选对 → 逐对查 A 的关联集合、B 在里面才报(原 `evaluateLotteryHedge`
// 那段循环,这里原样复刻成 `oldAlgorithm`)。新写法 = `findLinkedHedgePairs`。
// 比对的是**报出的对的整条有序列表**(玩法 / 两面选项 / 谁是 A / 两边金额 / 先后)—— 先后决定
// 「同一个玩家出现在多对里时,24 小时去重让哪一对写进他的标记详情」,所以连顺序一起比。
//
// 关联关系按风控侧的真实形状随机造:**对称**(见 `findLinkedHedgePairs` 头部的证明:同 IP[+UA] 会话、
// 同提现地址都是对称的,推广关系只加标不扩集合)。既有「同 IP 簇」(传递的一整团),也有「同提现地址」式的
// 零散边(不传递),还有一个人与很多人关联的「枢纽」。

type Link = { accounts: ReadonlySet<string>; sharedAddress: boolean };

/** 可复现的伪随机(mulberry32)。 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LIANGMIAN = ['BIG', 'SMALL', 'ODD', 'EVEN', 'HOME', 'WILD', 'BIG_ODD', 'SMALL_EVEN'];
// 金额取值刻意卡在 50% 门槛两侧:1000 vs 500 恰好算、1000 vs 499 不算、2000 vs 1000 恰好算……
const AMOUNTS = [100n, 499n, 500n, 501n, 999n, 1000n, 1001n, 2000n, 2001n, 5000n];

interface Scenario { bets: HedgeBet[]; links: Map<string, Link> }

function scenario(seed: number): Scenario {
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
  const nUsers = 4 + Math.floor(r() * 30);
  const users = Array.from({ length: nUsers }, (_, i) => `u${seed}-${i}`);

  // ── 关联(对称)──
  const adj = new Map(users.map((u) => [u, new Set([u])]));
  const link = (a: string, b: string) => { adj.get(a)!.add(b); adj.get(b)!.add(a); };
  // 同 IP 簇:一整团互相关联
  for (let c = 0; c < 1 + Math.floor(r() * 3); c++) {
    const size = 2 + Math.floor(r() * 4);
    const members = Array.from({ length: size }, () => pick(users));
    for (const a of members) for (const b of members) if (a !== b) link(a, b);
  }
  // 同提现地址式的零散边(不传递)
  for (let e = 0; e < Math.floor(r() * nUsers); e++) { const a = pick(users); const b = pick(users); if (a !== b) link(a, b); }
  // 枢纽:一个人与很多人关联
  if (r() < 0.6) { const hub = pick(users); for (const u of users) if (r() < 0.5 && u !== hub) link(hub, u); }
  const links = new Map(users.map((u) => [u, { accounts: adj.get(u)!, sharedAddress: r() < 0.3 } as Link]));

  // ── 注单 ──
  const bets: HedgeBet[] = [];
  const nBets = 5 + Math.floor(r() * 80);
  for (let i = 0; i < nBets; i++) {
    const u = pick(users);
    const play = r() < 0.9 ? 'liangmian' : pick(['tema', 'sebo']);
    const option = play === 'liangmian' ? pick(LIANGMIAN) : pick(['BIG', 'RED', '07']);
    bets.push({ userId: u, play, option, amountCents: pick(AMOUNTS) });
    // 同一人多笔:再押一笔同一个选项(聚合后可能跨过门槛)
    if (r() < 0.15) bets.push({ userId: u, play, option, amountCents: pick(AMOUNTS) });
    // 同一人押两面
    if (r() < 0.1 && play === 'liangmian' && option === 'BIG') bets.push({ userId: u, play, option: 'SMALL', amountCents: pick(AMOUNTS) });
  }
  return { bets, links };
}

/** 旧写法:两两配对 → 逐对查 A 的关联集合(原 `evaluateLotteryHedge` 的循环,逐句对应)。 */
function oldAlgorithm(s: Scenario): Array<HedgePair & { sharedAddress: boolean }> {
  const out: Array<HedgePair & { sharedAddress: boolean }> = [];
  for (const p of findHedgePairs(s.bets)) {
    const { accounts, sharedAddress } = s.links.get(p.userA)!;
    if (!accounts.has(p.userB)) continue;
    out.push({ ...p, sharedAddress });
  }
  return out;
}

async function newAlgorithm(s: Scenario): Promise<Array<HedgePair & { sharedAddress: boolean }>> {
  const { pairs } = await findLinkedHedgePairs(s.bets, async (u) => s.links.get(u)!);
  return pairs.map(({ linkOfA, ...p }) => ({ ...p, sharedAddress: linkOfA.sharedAddress }));
}

/** 标记落下的样子:每人一条,详情取他出现的**第一对**(24 小时去重只让第一对写进去)。 */
function flagsOf(pairs: ReadonlyArray<HedgePair & { sharedAddress: boolean }>): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of pairs) {
    const detail = JSON.stringify([p.play, p.optionA, p.optionB, p.userA, p.userB, String(p.amountA), String(p.amountB), p.sharedAddress]);
    for (const u of [p.userA, p.userB]) if (!m.has(u)) m.set(u, detail);
  }
  return m;
}

/** 比对器:两份结果不同就说出第一处差在哪;相同返回 null。 */
function diff(a: ReadonlyArray<HedgePair & { sharedAddress: boolean }>, b: ReadonlyArray<HedgePair & { sharedAddress: boolean }>): string | null {
  const show = (p: HedgePair & { sharedAddress: boolean } | undefined) => (p
    ? `${p.play}|${p.optionA}/${p.optionB}|${p.userA}(${p.amountA})↔${p.userB}(${p.amountB})|共用地址=${p.sharedAddress}` : '(无)');
  if (a.length !== b.length) return `报出的对数不同:${a.length} vs ${b.length}`;
  for (let i = 0; i < a.length; i++) if (show(a[i]) !== show(b[i])) return `第 ${i + 1} 对不同:${show(a[i])} vs ${show(b[i])}`;
  const fa = flagsOf(a); const fb = flagsOf(b);
  if ([...fa.keys()].sort().join(',') !== [...fb.keys()].sort().join(',')) return '被标记的玩家集合不同';
  for (const [u, d] of fa) if (fb.get(u) !== d) return `玩家 ${u} 标记详情里的「第一对」不同`;
  return null;
}

const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);

test('**比对器自检**:旧写法自比全等,少一对 / 换一个朝向就报差异(证明比对器既不恒真也不恒假)', () => {
  let mutated = 0;
  for (const seed of SEEDS) {
    const s = scenario(seed);
    const ref = oldAlgorithm(s);
    assert.equal(diff(ref, oldAlgorithm(s)), null, `种子 ${seed}:旧写法自比居然不等`);
    if (ref.length > 0) {
      assert.notEqual(diff(ref, ref.slice(0, -1)), null, `种子 ${seed}:少一对居然没报差异`);
      const flipped = ref.map((p, i) => (i === 0 ? { ...p, userA: p.userB, userB: p.userA, amountA: p.amountB, amountB: p.amountA } : p));
      assert.notEqual(diff(ref, flipped), null, `种子 ${seed}:换了朝向居然没报差异`);
      mutated++;
    }
  }
  assert.ok(mutated >= 100, `前置:至少 100 个种子要报出对才证明得了比对器会红,实 ${mutated}`);
});

test('**新旧告警集合逐一相等**:300 个种子(同一人多笔 · 同一人押两面 · 量级卡门槛 · 一人关联多人)', async () => {
  let withPairs = 0; let multiPairUser = 0; let sameUserBothSides = 0; let crossGroupDup = 0; let probedFromB = 0;
  for (const seed of SEEDS) {
    const s = scenario(seed);
    const ref = oldAlgorithm(s);
    const got = await newAlgorithm(s);
    assert.equal(diff(got, ref), null, `种子 ${seed}:${diff(got, ref)}`);

    // 前置:这组种子真的覆盖到了各种边界,不是一堆空场景
    if (ref.length > 0) withPairs++;
    const seen = new Map<string, number>();
    for (const p of ref) for (const u of [p.userA, p.userB]) seen.set(u, (seen.get(u) ?? 0) + 1);
    if ([...seen.values()].some((n) => n >= 2)) multiPairUser++;
    const sides = new Map<string, Set<string>>();
    for (const b of s.bets) if (b.play === 'liangmian') sides.set(b.userId, (sides.get(b.userId) ?? new Set()).add(b.option));
    if ([...sides.values()].some((o) => o.has('BIG') && o.has('SMALL'))) sameUserBothSides++;
    // 同一对在两组对立面里都够格(去重只留第一次)—— 逐组独立判一遍数出来
    const amt = (u: string, o: string) => s.bets
      .filter((b) => b.play === 'liangmian' && b.userId === u && b.option === o).reduce((t, b) => t + b.amountCents, 0n);
    const okAmt = (a: bigint, b: bigint) => a > 0n && b > 0n && (a < b ? a : b) * 100n >= (a < b ? b : a) * 50n;
    for (const p of ref) {
      const groups = [['BIG', 'SMALL'], ['ODD', 'EVEN'], ['HOME', 'WILD']]
        .filter(([x, y]) => okAmt(amt(p.userA, x), amt(p.userB, y)) || okAmt(amt(p.userA, y), amt(p.userB, x)));
      if (groups.length >= 2) { crossGroupDup++; break; }
    }
    // 报出的对里,有没有一对所在的那组是「后出现的那一面人少」—— 那时逐人查的是 B 那一面,
    // A 的关联(详情里的共用地址)要补查,朝向要翻回来。不走到这条路,朝向的比对就只验了一半。
    const usersOn = (o: string) => [...new Set(s.bets.filter((b) => b.play === 'liangmian' && b.option === o).map((b) => b.userId))];
    const probeable = (mine: string, other: string) => usersOn(mine)
      .filter((u) => usersOn(other).some((v) => v !== u && okAmt(amt(u, mine), amt(v, other)))).length;
    if (ref.some((p) => probeable(p.optionB, p.optionA) < probeable(p.optionA, p.optionB))) probedFromB++;
  }
  assert.ok(withPairs >= 100, `前置:报出对的种子太少(${withPairs}),比对没有意义`);
  assert.ok(multiPairUser >= 20, `前置:「同一玩家出现在多对里」的种子太少(${multiPairUser}),「第一对」的比对没被走到`);
  assert.ok(sameUserBothSides >= 20, `前置:「同一人押两面」的种子太少(${sameUserBothSides})`);
  assert.ok(crossGroupDup >= 5, `前置:「同一对在两组对立面里都够格」的种子太少(${crossGroupDup}),跨组去重没被走到`);
  assert.ok(probedFromB >= 20, `前置:「从 B 那一面逐人查」的种子太少(${probedFromB}),朝向翻回与补查 A 侧没被走到`);
});

test('**同一玩家在一次检测里只查一次关联**(用计数的假查询喂纯函数)', async () => {
  // u 在三组对立面里都是人少的那一面(被逐人查的那一面),且与对面每个人关联、金额相当 ——
  // 不缓存的话,三组各查他一次、补 A 侧详情时再查若干次。
  const others = ['x1', 'x2', 'x3', 'y1', 'y2', 'y3', 'z1', 'z2', 'z3'];
  const bets: HedgeBet[] = [];
  for (const [mine, opp, prefix] of [['BIG', 'SMALL', 'x'], ['ODD', 'EVEN', 'y'], ['HOME', 'WILD', 'z']] as const) {
    bets.push({ userId: 'u', play: 'liangmian', option: mine, amountCents: 1000n });
    for (let i = 1; i <= 3; i++) bets.push({ userId: `${prefix}${i}`, play: 'liangmian', option: opp, amountCents: 1000n });
  }
  const everyone = new Set(['u', ...others]);
  const calls = new Map<string, number>();
  const { pairs, lookups } = await findLinkedHedgePairs(bets, async (userId) => {
    calls.set(userId, (calls.get(userId) ?? 0) + 1);
    return { accounts: everyone };
  });
  assert.equal(calls.get('u'), 1, `u 在一次检测里被查了 ${calls.get('u') ?? 0} 次关联,应恰好 1 次(缓存没生效 = 同一个人出现在几组 / 几对里就查几遍)`);
  for (const [userId, n] of calls) assert.equal(n, 1, `${userId} 被查了 ${n} 次关联,应至多 1 次`);
  assert.equal(lookups, calls.size, '返回的查询人数应等于真实查询人数');
  assert.equal(pairs.length, 9, `前置:u 与三组对面各 3 人都应成对,实 ${pairs.length}`);
});

test('**两面玩家之间没有双重循环**:工作量随「被查的人 × 关联集合」涨,不随「押大人数 × 押小人数」涨', async () => {
  // 两面各 400 人、金额全部相当、谁也不关联谁 —— 旧写法配出 16 万个候选对。
  // 计数的是对关联集合的**每一次触碰**(判断谁在里面、逐个取出来),不管实现用哪种写法去碰它。
  const N = 400;
  const bets: HedgeBet[] = [];
  for (let i = 0; i < N; i++) {
    bets.push({ userId: `b${i}`, play: 'liangmian', option: 'BIG', amountCents: 1000n + BigInt(i) });
    bets.push({ userId: `s${i}`, play: 'liangmian', option: 'SMALL', amountCents: 1000n + BigInt(i) });
  }
  let touches = 0;
  class CountingSet extends Set<string> {
    has(v: string): boolean { touches++; return super.has(v); }
    *values(): IterableIterator<string> { for (const v of super.values()) { touches++; yield v; } }
    [Symbol.iterator](): IterableIterator<string> { return this.values(); }
    keys(): IterableIterator<string> { return this.values(); }
    forEach(cb: (v: string, k: string, s: Set<string>) => void): void { for (const v of this.values()) cb(v, v, this); }
  }
  const { pairs, lookups } = await findLinkedHedgePairs(bets, async (userId) => ({ accounts: new CountingSet([userId]) }));
  assert.equal(pairs.length, 0);
  assert.ok(lookups <= N, `查了 ${lookups} 个人的关联,应不超过人少那一面的 ${N} 人`);
  assert.ok(touches <= 2 * lookups, `关联集合被触碰 ${touches} 次(查了 ${lookups} 人),超过「每人自己的集合各过一遍」的上界 —— `
    + `这是在两面玩家之间做双重循环的形状(旧写法 ${N}×${N} = ${N * N} 次)`);
});

test('**接线**:结算收尾的对冲检测经 `findLinkedHedgePairs`,关联查询只在它的查询函数里发、且共用同一个「此刻」', () => {
  const risk = readFileSync(join(__dirname, '..', 'src/lib/risk.ts'), 'utf8');
  const fn = regionFrom(risk, 'export async function evaluateLotteryHedge', '\n}\n', '对冲检测接线');
  const code = fn.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  // 2026-09-19 汇流合并:营销批 1 给 linkedAccounts 加了第 4 个参数 `signals`(按身份限领只查勾选的线索),
  // `now` 挪到第 5 位。对冲检测显式传 ALL_LINK_SIGNALS(两条线索都查,与合并前逐字节同行为)+ 统一的 now ——
  // 守的东西没变(经纯函数查、共用同一个此刻),只是调用的参数列表跟着签名变了。
  assert.match(code, /findLinkedHedgePairs\(bets, async \(userId\) => \{\s*const r = await linkedAccounts\(args\.tenant\.id, userId, cfg, ALL_LINK_SIGNALS, now\);/,
    '关联查询必须作为查询函数交给纯函数(缓存在纯函数里),并带上本次检测统一的 now');
  assert.equal((code.match(/linkedAccounts\(/g) ?? []).length, 1, '对冲检测里只许有一处关联查询(在查询函数里)—— 别处再查就是绕过了缓存');
  assert.doesNotMatch(code, /usernamesOf\(/, '用户名要一次取齐并带租户作用域,不许逐对查(usernamesOf 不带租户条件)');
  assert.match(code, /prisma\.user\.findMany\(\{\s*where: \{ tenantId: args\.tenant\.id, id: \{ in:/, '用户名查询必须带租户作用域');
});
