import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_WUXING_HORSE, PLAYS, judgeBet, type Mappings } from '../src/lib/lotteryRules';
import {
  aggregateOptions, comboTop, defaultExposureDrawId, exposureAlerts, exposureUnavailableMessage, familyOf,
  familySummaries, maxPayoutCents, normalFamily, queryOptions, selectableDraws, specialFamily, worstAssignment,
  SURGE_MIN_AGE_MS, SURGE_WINDOW_MS, type ExposureBet,
} from '../src/lib/lotteryExposureSpec';

/**
 * 盘中敞口看板的计算口径(PRD docs/prd/2026-09-17-lottery-exposure-by-family.md §8)。
 * 最承重的一条是正码族的「精确最坏」:它算错,运营会放心地放过真实风险 —— 所以用暴力枚举对拍,
 * 而不是只喂几个手算的例子。
 */

const M: Mappings = { zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE };
const NOW = new Date('2026-09-17T12:00:00Z');
const OLD = new Date(NOW.getTime() - 60 * 60_000);

function bet(play: string, option: string, amount: number, odds: number, extra: Partial<ExposureBet> = {}): ExposureBet {
  return { userId: 'u1', play, option, oddsMilli: odds, amountCents: BigInt(amount), detail: {}, createdAt: OLD, ...extra };
}

// 确定性随机(不依赖 Math.random,失败可复现)
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ── 族归属 ────────────────────────────────────────────────────────────────
test('族归属:12 个玩法逐个钉住,且目录里每个玩法都标了族', () => {
  const expected: Record<string, string> = {
    tema: 'special', liangmian: 'special', texiao: 'special', touwei: 'special', wuxing: 'special', sebo: 'special', banbo: 'special',
    zhengma: 'normal', zhengmate: 'normal',
    lianma: 'combo', lianxiao: 'combo', lianwei: 'combo',
  };
  assert.equal(PLAYS.length, 12, '前置断言:玩法目录数变了,回来更新这张表');
  for (const p of PLAYS) assert.equal(p.family, expected[p.code], `${p.code}`);
  assert.equal(familyOf('unknown-play'), 'combo', '认不出的玩法归组合族(注额照计、不算最坏)');
});

// ── 最高赔付 ──────────────────────────────────────────────────────────────
test('最高赔付:三中二取中三档;缺 odds3 回退注单赔率;其余玩法取注单赔率', () => {
  assert.equal(maxPayoutCents(bet('lianma', '3OF2:01+02+03', 1000, 7500, { detail: { odds2: 7500, odds3: 150000 } })), 150000n);
  assert.equal(maxPayoutCents(bet('lianma', '3OF2:01+02+03', 1000, 7500)), 7500n);
  assert.equal(maxPayoutCents(bet('lianma', '2ALL:01+02', 1000, 55000, { detail: { odds3: 999999 } })), 55000n, '非三中二不许读 odds3');
  assert.equal(maxPayoutCents(bet('tema', '07', 1000, 47000)), 47000n);
});

// ── 特码族 ────────────────────────────────────────────────────────────────
test('特码族:与改前热力算法逐号相等(含 49 和局的两面 / 色波 / 半波);分玩法净额之和 = 全族净额', () => {
  const r = rng(7);
  const bets: ExposureBet[] = [];
  const opts: Record<string, string[]> = {
    tema: ['07', '49', '13'], liangmian: ['BIG', 'ODD', 'HOME'], texiao: ['HORSE', 'RAT'], touwei: ['H4', 'T9'],
    wuxing: ['FIRE', 'GOLD'], sebo: ['RED', 'GREEN'], banbo: ['GREEN_ODD', 'RED_BIG'],
  };
  for (let i = 0; i < 80; i++) {
    const play = Object.keys(opts)[Math.floor(r() * 7)];
    const option = opts[play][Math.floor(r() * opts[play].length)];
    bets.push(bet(play, option, 100 + Math.floor(r() * 5000), 1900 + Math.floor(r() * 45000)));
  }
  bets.push(bet('zhengma', '07', 99999, 8000)); // 别族注单不许混进特码族
  const sf = specialFamily(bets, M);

  // 改前 drawExposure 的算法原样抄在这里当参照(当时手写的 SPECIAL_ONLY)
  const LEGACY = new Set(['tema', 'liangmian', 'texiao', 'touwei', 'wuxing', 'sebo', 'banbo']);
  const legacyBets = bets.filter((b) => LEGACY.has(b.play));
  const legacyStake = legacyBets.reduce((s, b) => s + b.amountCents, 0n);
  for (let n = 1; n <= 49; n++) {
    let p = 0n;
    for (const b of legacyBets) {
      const jj = judgeBet({ play: b.play, option: b.option, oddsMilli: b.oddsMilli, detail: b.detail }, { normals: [], special: n }, M);
      if (jj.outcome === 'WON') p += (b.amountCents * BigInt(jj.oddsMilli)) / 1000n;
      else if (jj.outcome === 'DRAWN') p += b.amountCents;
    }
    assert.equal(sf.heat[n - 1].payoutCents, p, `特码 ${n} 赔付`);
    assert.equal(sf.heat[n - 1].netCents, legacyStake - p, `特码 ${n} 净额`);
    const sumNet = sf.byPlay.reduce((s, x) => s + x.heat[n - 1].netCents, 0n);
    assert.equal(sumNet, sf.heat[n - 1].netCents, `特码 ${n} 分玩法净额之和`);
  }
  assert.equal(sf.stakeCents, legacyStake);
  const minNet = sf.heat.reduce((m, h) => (h.netCents < m ? h.netCents : m), sf.heat[0].netCents);
  assert.equal(sf.worst?.netCents, minNet);
  assert.equal(sf.worstNumbers.length, 6);
});

// 改前逐注判定的算法,原样当参照(2026-09-17 特码族改为「按投注项分组判定」时保留)。
function legacySpecialHeat(bets: ExposureBet[]) {
  const LEGACY = new Set(['tema', 'liangmian', 'texiao', 'touwei', 'wuxing', 'sebo', 'banbo']);
  const out: bigint[] = [];
  for (let n = 1; n <= 49; n++) {
    let p = 0n;
    for (const b of bets.filter((x) => LEGACY.has(x.play))) {
      const jj = judgeBet({ play: b.play, option: b.option, oddsMilli: b.oddsMilli, detail: b.detail }, { normals: [], special: n }, M);
      if (jj.outcome === 'WON') p += (b.amountCents * BigInt(jj.oddsMilli)) / 1000n;
      else if (jj.outcome === 'DRAWN') p += b.amountCents;
    }
    out.push(p);
  }
  return out;
}

test('特码族分组判定:同选项同赔率大量合组、注额带零头时,与逐注判定逐分相等(先求和再取整会差)', () => {
  const r = rng(2026);
  const opts: Record<string, string[]> = {
    tema: ['07', '49', '13', '21'], liangmian: ['BIG', 'SMALL', 'ODD', 'HOME', 'BIG_EVEN'], texiao: ['HORSE', 'RAT', 'DOG'],
    touwei: ['H4', 'T9', 'T0'], wuxing: ['FIRE', 'WATER'], sebo: ['RED', 'GREEN'], banbo: ['GREEN_ODD', 'RED_BIG'],
  };
  // 每个选项固定一个带零头的赔率(真实形态:同一期同一选项的赔率是快照),注额取会产生小数分的值
  const oddsOf = (play: string, option: string) => 1913 + ((play.length * 7919 + option.length * 104729) % 45000);
  const bets: ExposureBet[] = [];
  for (let i = 0; i < 3000; i++) {
    const play = Object.keys(opts)[Math.floor(r() * 7)];
    const option = opts[play][Math.floor(r() * opts[play].length)];
    bets.push(bet(play, option, 101 + Math.floor(r() * 997), oddsOf(play, option)));
  }
  // 同一选项再混进另一个赔率(改过本期赔率之后下的注):每注赔付必须按它自己的注单赔率算,不能按同组首注的赔率
  bets.push(bet('tema', '07', 333, 47777), bet('tema', '07', 777, 47777));
  const sf = specialFamily(bets, M);
  const legacy = legacySpecialHeat(bets);
  let floorDiffers = false;
  for (let n = 1; n <= 49; n++) {
    assert.equal(sf.heat[n - 1].payoutCents, legacy[n - 1], `特码 ${n} 赔付与逐注判定不一致`);
  }
  // 前置断言:这组数据里「先求和再取整」确实会得出不同的数,否则上面的相等说明不了逐分口径
  const t07 = bets.filter((b) => b.play === 'tema' && b.option === '07' && b.oddsMilli === oddsOf('tema', '07'));
  const summedFirst = (t07.reduce((s, b) => s + b.amountCents, 0n) * BigInt(oddsOf('tema', '07'))) / 1000n;
  const perBet = t07.reduce((s, b) => s + (b.amountCents * BigInt(b.oddsMilli)) / 1000n, 0n);
  floorDiffers = summedFirst !== perBet;
  assert.ok(t07.length > 50, '前置断言:特码 07 应合成一大组');
  assert.ok(floorDiffers, '前置断言:夹具应让「先求和再取整」与「逐注取整再求和」不同');
});

test('特码族分组判定的前提:特码族每个玩法每个选项,判定中奖时返回的就是注单赔率', () => {
  const special = PLAYS.filter((p) => p.family === 'special');
  assert.equal(special.length, 7, '前置断言:特码族 7 个玩法');
  let checked = 0;
  for (const p of special) {
    const options = p.options ?? Array.from({ length: 49 }, (_, i) => String(i + 1).padStart(2, '0'));
    for (const option of options) {
      for (let n = 1; n <= 49; n++) {
        const j = judgeBet({ play: p.code, option, oddsMilli: 12345, detail: { odds3: 99999 } }, { normals: [], special: n }, M);
        if (j.outcome === 'WON') { assert.equal(j.oddsMilli, 12345, `${p.code} ${option} 开 ${n}:中奖赔率不是注单赔率`); checked++; }
      }
    }
  }
  assert.ok(checked > 200, `只核到 ${checked} 个中奖组合 —— 扫描面塌了`);
});

test('特码族:没有特码族注单时最坏为 null', () => {
  const sf = specialFamily([bet('zhengma', '01', 100, 8000)], M);
  assert.equal(sf.worst, null);
  assert.deepEqual(sf.worstNumbers, []);
});

// ── 正码族精确最坏:暴力对拍 ───────────────────────────────────────────────
function bruteWorst(weights: bigint[][], maxNum: number): { sum: bigint; nums: number[] } {
  let best: { sum: bigint; nums: number[] } | null = null;
  const pick: number[] = []; const used = new Set<number>();
  const rec = (i: number, sum: bigint) => {
    if (i === 6) {
      const lexLess = () => { for (let k = 0; k < 6; k++) if (pick[k] !== best!.nums[k]) return pick[k] < best!.nums[k]; return false; };
      if (!best || sum > best.sum || (sum === best.sum && lexLess())) best = { sum, nums: [...pick] };
      return;
    }
    for (let n = 1; n <= maxNum; n++) {
      if (used.has(n)) continue;
      used.add(n); pick.push(n); rec(i + 1, sum + weights[i][n - 1]); pick.pop(); used.delete(n);
    }
  };
  rec(0, 0n);
  return best!;
}

function randomNormalBets(seed: number, shape: 'zm' | 'zmt' | 'both'): ExposureBet[] {
  const r = rng(seed);
  const out: ExposureBet[] = [];
  const k = 4 + Math.floor(r() * 25);
  for (let i = 0; i < k; i++) {
    const n = String(1 + Math.floor(r() * 9)).padStart(2, '0'); // 号码限 1..9:暴力枚举 9P6 = 60480
    const useZm = shape === 'zm' || (shape === 'both' && r() < 0.5);
    // 金额刻意取少量离散值,制造并列,顺带验字典序兜底
    const amount = [100, 200, 300][Math.floor(r() * 3)];
    if (useZm) out.push(bet('zhengma', n, amount, 8000));
    else out.push(bet('zhengmate', `P${1 + Math.floor(r() * 6)}:${n}`, amount, 42000));
  }
  return out;
}

for (const shape of ['zm', 'zmt', 'both'] as const) {
  test(`正码族最坏:与暴力枚举逐分相等(${shape},30 组随机)`, () => {
    for (let seed = 1; seed <= 30; seed++) {
      const bets = randomNormalBets(seed * 97 + shape.length, shape);
      const nf = normalFamily(bets);
      const w = nf.zhengmate.map((row) => row.map((p, i) => p + nf.zhengma[i]));
      const brute = bruteWorst(w, 9);
      assert.ok(nf.worst, `seed ${seed}:有注单时最坏不应为 null`);
      assert.equal(nf.worst.payoutCents, brute.sum, `seed ${seed} 最坏赔付`);
      assert.deepEqual(nf.worst.numbers, brute.nums, `seed ${seed} 最坏开法(并列取字典序最小)`);
      // 开法代回去:用真实判定逐注算一遍
      const normals = nf.worst.numbers;
      let replay = 0n;
      for (const b of bets) {
        const jj = judgeBet({ play: b.play, option: b.option, oddsMilli: b.oddsMilli, detail: b.detail }, { normals, special: 49 }, M);
        if (jj.outcome === 'WON') replay += (b.amountCents * BigInt(jj.oddsMilli)) / 1000n;
      }
      assert.equal(replay, nf.worst.payoutCents, `seed ${seed}:开法代回 judgeBet 的赔付应等于最坏赔付`);
      assert.equal(nf.worst.netCents, nf.stakeCents - nf.worst.payoutCents);
      assert.equal(new Set(normals).size, 6, '6 个正码互不相同');
    }
  });
}

test('正码族:同号在两个位置都重仓时只能取一个位置(互异约束真的生效)', () => {
  const bets = [bet('zhengmate', 'P1:07', 1000, 42000), bet('zhengmate', 'P2:07', 1000, 42000)];
  const nf = normalFamily(bets);
  assert.equal(nf.worst?.payoutCents, 42000n, '不能同时在正一和正二都开 07');
});

test('最坏开法只列要赔钱的位:补位号不列;正码特带位置、正码按号', () => {
  const nf = normalFamily([bet('zhengma', '12', 100, 8000), bet('zhengmate', 'P3:18', 100, 42000)]);
  assert.deepEqual(nf.worst?.numbers, [1, 2, 18, 3, 4, 12], '前置:补位号取字典序最小');
  assert.deepEqual(nf.worst?.hits.map((h) => [h.position, h.number, h.zhengmaCents, h.zhengmateCents]), [[3, 18, 0n, 4200n], [6, 12, 800n, 0n]]);
});

test('worstAssignment:全零权重取 1..6(刷新不跳)', () => {
  const w = Array.from({ length: 6 }, () => Array.from({ length: 49 }, () => 0n));
  assert.deepEqual(worstAssignment(w), { payoutCents: 0n, numbers: [1, 2, 3, 4, 5, 6] });
});

// ── 投注项聚合与分页 ────────────────────────────────────────────────────────
test('投注项:去重计数、单人占比、最近窗口、上限使用率', () => {
  const recent = new Date(NOW.getTime() - SURGE_WINDOW_MS + 1000);
  const rows = aggregateOptions([
    bet('tema', '07', 600, 47000, { userId: 'a' }),
    bet('tema', '07', 300, 47000, { userId: 'b', createdAt: recent }),
    bet('tema', '07', 100, 47000, { userId: 'a' }),
    bet('zhengma', '01', 50, 8000, { userId: 'c' }),
  ], { tema: { maxOptionCents: 1250 } }, NOW);
  assert.equal(rows.length, 2);
  const t = rows.find((r) => r.play === 'tema')!;
  assert.equal(t.stakeCents, 1000n);
  assert.equal(t.bettors, 2);
  assert.equal(t.topUserId, 'a');
  assert.equal(t.topUserStakeCents, 700n);
  assert.equal(t.recentStakeCents, 300n);
  assert.equal(t.capUsedBps, 8000);
  assert.equal(t.family, 'special');
  assert.equal(rows.find((r) => r.play === 'zhengma')!.capCents, 0n);
});

test('全部投注项:超过 60 项不丢;大量并列时逐页翻完与全集相等、无重复', () => {
  const bets: ExposureBet[] = [];
  for (let a = 1; a <= 12; a++) for (let b = a + 1; b <= 12; b++) bets.push(bet('lianma', `2ALL:${String(a).padStart(2, '0')}+${String(b).padStart(2, '0')}`, 100, 55000));
  for (let n = 1; n <= 49; n++) bets.push(bet('tema', String(n).padStart(2, '0'), 100, 55000)); // 与连码同额同赔 → 全体并列
  const rows = aggregateOptions(bets, {}, NOW);
  assert.equal(rows.length, 66 + 49);
  const seen: string[] = [];
  for (let page = 1; page <= 6; page++) {
    const r = queryOptions(rows, { page, pageSize: 20 });
    assert.equal(r.total, 115);
    seen.push(...r.rows.map((x) => `${x.play}|${x.option}`));
  }
  assert.equal(seen.length, 115);
  assert.equal(new Set(seen).size, 115, '翻页出现重复');
  assert.equal(seen[0], 'tema|01', '并列时按玩法目录顺序、再按选项升序');
});

test('全部投注项:族 / 玩法筛选与搜索作用在全量,total 是筛选后的全量;按注额排序', () => {
  const rows = aggregateOptions([
    bet('tema', '07', 100, 47000), bet('texiao', 'HORSE', 900, 11000),
    bet('lianma', '3OF2:01+02+07', 100, 7500, { detail: { odds3: 150000 } }), bet('zhengma', '07', 300, 8000),
  ], {}, NOW);
  assert.equal(queryOptions(rows, { family: 'special', page: 1, pageSize: 20 }).total, 2);
  assert.equal(queryOptions(rows, { play: 'zhengma', page: 1, pageSize: 20 }).total, 1);
  assert.equal(queryOptions(rows, { q: '07', page: 1, pageSize: 20 }).total, 3);
  assert.equal(queryOptions(rows, { q: '马', page: 1, pageSize: 20 }).total, 1);
  assert.equal(queryOptions(rows, { q: '三中二', page: 1, pageSize: 20 }).total, 1);
  assert.equal(queryOptions(rows, { sort: 'stake', page: 1, pageSize: 20 }).rows[0].play, 'texiao');
  assert.equal(queryOptions(rows, { page: 1, pageSize: 20 }).rows[0].play, 'lianma', '默认按最高赔付:三中二中三档 $150 大于特肖 $99');
  assert.equal(queryOptions(rows, { page: 1, pageSize: 1000 }).rows.length, 4, 'pageSize 上限 100 不影响小集合');
});

// ── 预警 ──────────────────────────────────────────────────────────────────
const alertKinds = (rows: ReturnType<typeof aggregateOptions>, total: bigint, status = 'OPEN', firstBetAt: Date | null = OLD) =>
  exposureAlerts({ rows, totalStakeCents: total, drawStatus: status, firstBetAt, now: NOW }).map((a) => `${a.play}|${a.option}:${a.kinds.join('+')}`);

test('预警·上限将满:80% 触发、79.99% 不触发;没配上限不触发', () => {
  assert.deepEqual(alertKinds(aggregateOptions([bet('tema', '07', 800, 1000)], { tema: { maxOptionCents: 1000 } }, NOW), 100000n), ['tema|07:capNearFull']);
  assert.deepEqual(alertKinds(aggregateOptions([bet('tema', '07', 7999, 1000)], { tema: { maxOptionCents: 10000 } }, NOW), 100000n), []);
  assert.deepEqual(alertKinds(aggregateOptions([bet('tema', '07', 800, 1000)], {}, NOW), 100000n), []);
});

test('预警·单人集中:重大项 + 一人 ≥50%;不是重大项(最高赔付 < 总注额)不触发;赔付 = 总注额算重大', () => {
  const mk = (odds: number) => aggregateOptions([
    bet('tema', '07', 500, odds, { userId: 'a' }), bet('tema', '07', 500, odds, { userId: 'b' }),
  ], {}, NOW);
  // 注额 1000,赔率 10x → 最高赔付 10000
  assert.deepEqual(alertKinds(mk(10000), 10000n), ['tema|07:concentrated'], '赔付 = 总注额 算重大;50% 刚好触发');
  assert.deepEqual(alertKinds(mk(10000), 10001n), [], '赔付 < 总注额 不是重大项');
  const minority = aggregateOptions([
    bet('tema', '07', 500, 10000, { userId: 'a' }), bet('tema', '07', 400, 10000, { userId: 'b' }), bet('tema', '07', 101, 10000, { userId: 'c' }),
  ], {}, NOW);
  assert.deepEqual(alertKinds(minority, 10000n), [], '最大一人 500/1001 < 50% 不触发');
});

test('预警·封盘前突增:在售 + 首注满 30 分钟 + 重大项 + 最近 10 分钟 ≥50%;任一条件不满足都不出', () => {
  const recent = new Date(NOW.getTime() - 60_000);
  const rows = aggregateOptions([
    bet('tema', '07', 500, 10000, { userId: 'a' }), bet('tema', '07', 250, 10000, { userId: 'b', createdAt: recent }),
    bet('tema', '07', 250, 10000, { userId: 'd', createdAt: recent }), bet('tema', '07', 1, 10000, { userId: 'c' }),
  ], {}, NOW);
  // 最近 500 / 总 1001 < 50% → 不触发(最大一人 500/1001 也不到 50%,不混入单人集中);把旧注降一分
  assert.deepEqual(alertKinds(rows, 10000n), [], '最近 500/1001 不足 50%');
  const rows2 = aggregateOptions([
    bet('tema', '07', 499, 10000, { userId: 'a' }), bet('tema', '07', 250, 10000, { userId: 'b', createdAt: recent }),
    bet('tema', '07', 250, 10000, { userId: 'd', createdAt: recent }), bet('tema', '07', 1, 10000, { userId: 'c' }),
  ], {}, NOW);
  assert.deepEqual(alertKinds(rows2, 10000n), ['tema|07:surge']);
  assert.deepEqual(alertKinds(rows2, 10000n, 'CLOSED'), [], '已封盘期不判突增');
  assert.deepEqual(alertKinds(rows2, 10000n, 'OPEN', new Date(NOW.getTime() - SURGE_MIN_AGE_MS + 1000)), [], '首注不足 30 分钟不判');
  assert.deepEqual(alertKinds(rows2, 10000n, 'OPEN', null), [], '没有注单时间不判');
  assert.deepEqual(alertKinds(rows2, 10001n), [], '不是重大项不判');
});

test('预警:同一项多条合并成一行;按最高赔付降序', () => {
  const rows = aggregateOptions([
    bet('tema', '07', 900, 10000, { userId: 'a' }),
    bet('tema', '08', 100, 1000, { userId: 'a' }),
  ], { tema: { maxOptionCents: 1000 } }, NOW);
  const a = exposureAlerts({ rows, totalStakeCents: 1000n, drawStatus: 'OPEN', firstBetAt: OLD, now: NOW });
  assert.deepEqual(a.map((x) => [x.option, x.kinds]), [['07', ['capNearFull', 'concentrated']]]);
  assert.equal(a[0].capRemainCents, 100n);
  assert.equal(a[0].topShareBps, 10000);
});

// ── 族概览 ────────────────────────────────────────────────────────────────
test('族概览:三族注额之和 = 总注额;组合族不算最坏;上限最高项只看配了上限的', () => {
  const bets = [
    bet('tema', '07', 1000, 47000), bet('zhengma', '01', 500, 8000),
    bet('lianma', '3OF2:01+02+03', 200, 7500, { detail: { odds3: 150000 } }), bet('lianxiao', 'LX2:RAT+OX', 300, 4000),
  ];
  const rows = aggregateOptions(bets, { zhengma: { maxOptionCents: 1000 } }, NOW);
  const fs = familySummaries({ rows, totalStakeCents: 2000n, special: specialFamily(bets, M), normal: normalFamily(bets) });
  assert.equal(fs.reduce((s, f) => s + f.stakeCents, 0n), 2000n);
  const [sp, nm, cb] = fs;
  assert.equal(sp.worstPayoutCents, 47000n); assert.equal(sp.worstNetCents, -46000n); assert.equal(sp.worstSpecial, 7);
  assert.equal(nm.worstPayoutCents, 4000n);
  assert.deepEqual(nm.worstNormals, [{ position: 1, number: 1, zhengmaCents: 4000n, zhengmateCents: 0n }], '只列要赔钱的那一位,补位号不列');
  assert.equal(nm.topCapItem?.capUsedBps, 5000);
  assert.equal(sp.topCapItem, null, '特码族没配上限 → 「不限」');
  assert.equal(cb.worstPayoutCents, null); assert.equal(cb.worstNetCents, null);
  assert.equal(cb.topItem?.play, 'lianma', '三中二按中三档 $300 排第一');
  assert.equal(cb.shareBps, 2500);
  assert.deepEqual(comboTop(rows).top.map((r) => r.play), ['lianma', 'lianxiao']);
});

// ── 期次选择 ──────────────────────────────────────────────────────────────
test('期次选择:可选 = 在售 + 已封盘待开奖;默认在售;无在售取 closeAt 最早的已封盘', () => {
  const d = (id: string, status: string, min: number) => ({ id, status, closeAt: new Date(NOW.getTime() + min * 60_000) });
  const draws = [d('c2', 'CLOSED', -10), d('o', 'OPEN', 50), d('c1', 'CLOSED', -70), d('e', 'ENTERED', -200), d('v', 'VOIDED', -5), d('s', 'SCHEDULED', 120)];
  assert.deepEqual(selectableDraws(draws).map((x) => x.id), ['c1', 'c2', 'o']);
  assert.equal(defaultExposureDrawId(draws), 'o');
  assert.equal(defaultExposureDrawId(draws.filter((x) => x.id !== 'o')), 'c1', '最早封盘的那期(最先开奖)');
  assert.equal(defaultExposureDrawId([d('e', 'ENTERED', -1)]), null);
});

test('期次不可看的话术:已录号 / 作废 / 冲正 / 不存在各有一句;可看返回 null', () => {
  assert.equal(exposureUnavailableMessage('OPEN'), null);
  assert.equal(exposureUnavailableMessage('CLOSED'), null);
  for (const s of ['ENTERED', 'SETTLING', 'SETTLED']) assert.match(exposureUnavailableMessage(s)!, /已录入开奖号码/);
  assert.match(exposureUnavailableMessage('VOIDED')!, /作废/);
  assert.match(exposureUnavailableMessage('REVERSED')!, /冲正/);
  assert.match(exposureUnavailableMessage(null)!, /找不到/);
});

// ── 源码守卫:族归属只从玩法目录来;投注项不许再被截断 ────────────────────────
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

const PLAY_CODE = "'(?:tema|liangmian|texiao|touwei|wuxing|sebo|banbo|zhengma|zhengmate|lianma|lianxiao|lianwei)'";
const HANDWRITTEN_SET = new RegExp(`\\[\\s*${PLAY_CODE}\\s*,\\s*${PLAY_CODE}`);
const stripComments = (t: string) => t.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

// 终点锚 2026-09-17 从「// ── ③ 期次盈亏报表」改成切到文件末尾:期次数据报表重做后搬去 `lotteryDrawReport.ts`,
// 那段注释随旧函数删除(退休条款 ①),`lotteryReports.ts` 现在只剩敞口看板。两个前置断言(切到取数函数)照旧,锚点丢了照样红。
test('守卫:敞口看板取数段与口径模块里没有手写的玩法 code 集合(族只从 PLAYS[].family 来)', () => {
  const reports = stripComments(regionFrom(readFileSync('src/lib/lotteryReports.ts', 'utf8'),
    '// ── ① 单期敞口看板', null, '敞口看板取数段'));
  const spec = stripComments(readFileSync('src/lib/lotteryExposureSpec.ts', 'utf8'));
  assert.ok(reports.includes('async function loadExposureBets('), '前置断言:取数段没切到');
  assert.ok(HANDWRITTEN_SET.test("new Set(['tema', 'liangmian'])"), '判定器自检:手写集合要认得出');
  assert.doesNotMatch(reports, HANDWRITTEN_SET, 'lotteryReports 敞口段又手写了一份玩法集合 —— 新玩法会静默不进任何一族');
  assert.doesNotMatch(spec, HANDWRITTEN_SET, 'lotteryExposureSpec 手写了玩法集合 —— 族归属只许从 PLAYS[].family 取');
});

test('守卫:敞口看板取数段不许截断投注项(改前 .slice(0, 60) 静默丢项)', () => {
  const reports = stripComments(regionFrom(readFileSync('src/lib/lotteryReports.ts', 'utf8'),
    '// ── ① 单期敞口看板', null, '敞口看板取数段'));
  assert.ok(reports.includes('export async function drawExposureOptions('), '前置断言:取数段没切到');
  assert.doesNotMatch(reports, /\.slice\(\s*0\s*,\s*\d+\s*\)/, '敞口看板又截断了投注项 —— 超出部分运营永远够不着');
});
