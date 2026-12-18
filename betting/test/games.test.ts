import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAMES, getGameDef } from '../src/games/registry';
import { limboDef } from '../src/games/defs/limbo';
import { coinflipDef } from '../src/games/defs/coinflip';
import { plinkoDef } from '../src/games/defs/plinko';

const SEED = 'a'.repeat(64);
const CLIENT = 'client';

test('registry: all four games registered and resolvable', () => {
  assert.equal(GAMES.length, 4);
  for (const code of ['dice', 'limbo', 'coinflip', 'plinko']) {
    assert.ok(getGameDef(code), `missing ${code}`);
  }
  assert.equal(getGameDef('nope'), undefined);
});

test('limbo: deterministic; win iff crash >= target; pays target', () => {
  const a = limboDef.play({ serverSeed: SEED, clientSeed: CLIENT, nonce: 1, params: { target: 2 }, houseEdgeBps: 100 });
  const b = limboDef.play({ serverSeed: SEED, clientSeed: CLIENT, nonce: 1, params: { target: 2 }, houseEdgeBps: 100 });
  assert.deepEqual(a, b);
  const crash = a.result.crash as number;
  assert.equal(a.win, crash >= 2);
  if (a.win) assert.equal(a.multiplier, 2);
  assert.ok(limboDef.validate({ target: 1 })); // below 1.01 rejected
  assert.equal(limboDef.validate({ target: 5 }), null);
});

test('coinflip: deterministic; ~1.98x on win', () => {
  const r = coinflipDef.play({ serverSeed: SEED, clientSeed: CLIENT, nonce: 3, params: { side: 'heads' }, houseEdgeBps: 100 });
  const landed = r.result.landed as string;
  assert.equal(r.win, landed === 'heads');
  if (r.win) assert.equal(r.multiplier, 1.98);
  assert.ok(coinflipDef.validate({ side: 'x' }));
});

test('plinko: bucket within range, path length = rows, multiplier from table', () => {
  const r = plinkoDef.play({ serverSeed: SEED, clientSeed: CLIENT, nonce: 5, params: { rows: 16, risk: 'medium' }, houseEdgeBps: 100 });
  const bucket = r.result.bucket as number;
  const path = r.result.path as number[];
  assert.equal(path.length, 16);
  assert.ok(bucket >= 0 && bucket <= 16);
  assert.ok(r.multiplier > 0);
  assert.ok(plinkoDef.validate({ rows: 10, risk: 'medium' })); // bad rows
  assert.equal(plinkoDef.validate({ rows: 8, risk: 'high' }), null);
});

test('plinko: medium-16 long-run RTP is sane (< 1.05)', () => {
  let bet = 0;
  let ret = 0;
  for (let n = 1; n <= 4000; n++) {
    const r = plinkoDef.play({ serverSeed: 'rtp', clientSeed: CLIENT, nonce: n, params: { rows: 16, risk: 'medium' }, houseEdgeBps: 100 });
    bet += 1;
    ret += r.multiplier;
  }
  const rtp = ret / bet;
  assert.ok(rtp > 0.7 && rtp < 1.05, `plinko RTP out of band: ${rtp}`);
});

// ── 敞口护栏:maxMultiplier(下注前拒超「单笔最高派彩」用,须 ≥ play 实际派彩倍数)──────
test('maxMultiplier: 每游戏返回该注可能的最大派彩倍数(≥ 任意一局实际倍数)', () => {
  // limbo:中奖即按目标倍数;maxMultiplier=目标(floor 4dp)
  assert.equal(limboDef.maxMultiplier({ target: 100 }), 100);
  assert.equal(limboDef.maxMultiplier({ target: 2.5 }), 2.5);
  // coinflip:固定 ~1.98
  assert.equal(coinflipDef.maxMultiplier({ side: 'heads' }), 1.98);
  // plinko:该风险/行数赔率表的最大桶值;须 ≥ 4000 局里出现过的最大倍数
  const maxP = plinkoDef.maxMultiplier({ rows: 16, risk: 'high' });
  let seen = 0;
  for (let n = 1; n <= 4000; n++) {
    const m = plinkoDef.play({ serverSeed: 'g', clientSeed: CLIENT, nonce: n, params: { rows: 16, risk: 'high' }, houseEdgeBps: 100 }).multiplier;
    if (m > seen) seen = m;
  }
  assert.ok(maxP >= seen, `plinko maxMultiplier ${maxP} < 实测最大 ${seen}`);
  // dice:maxMultiplier = 该 target/direction 的中奖倍数(= play 中奖时的 multiplier)
  const d = getGameDef('dice');
  assert.ok(d);
  const dm = d!.maxMultiplier({ target: 2, direction: 'over' });
  const dPlayMult = (d!.play({ serverSeed: SEED, clientSeed: CLIENT, nonce: 1, params: { target: 2, direction: 'over' }, houseEdgeBps: 100 }).result.payoutMultiplier as number);
  assert.equal(dm, dPlayMult);
  // 每个已注册游戏都实现了 maxMultiplier
  for (const g of GAMES) assert.equal(typeof g.maxMultiplier, 'function', `${g.code} 缺 maxMultiplier`);
});
