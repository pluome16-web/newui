import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildHedgeAlert, findLinkedHedgePairs, missingHedgeName, type HedgeBet, type LinkedHedgePair,
} from '../src/lib/lotteryHedge';
import { regionFrom } from './sliceAt';

// 对冲告警里「谁押了哪面」必须一眼对得上(2026-09-18 战役「六合彩结算吞吐」T09 · D-303)。
// 详情里并排三组数:`sides` / `amounts` 按 A、B,`accounts` 改前按用户 id 升序 ——
// A 的 id 比 B 大时,运营看到的第一个账号押的其实是第二面。现在三组逐位对齐,通知文案也是同一个顺序。

type Link = { accounts: ReadonlySet<string>; sharedAddress: boolean };

function pairOf(over: Partial<LinkedHedgePair<Link>> = {}): LinkedHedgePair<Link> {
  return {
    play: 'liangmian', optionA: 'BIG', optionB: 'SMALL',
    userA: 'u_zzz', userB: 'u_aaa', amountA: 1000n, amountB: 900n,
    linkOfA: { accounts: new Set(['u_zzz', 'u_aaa']), sharedAddress: true },
    ...over,
  };
}

test('A 的 id 比 B 大(按 id 升序会排反):accounts[0] 是 A 的名字,与 sides[0] / amounts[0] 同一个人', () => {
  const p = pairOf({ userA: 'u_zzz', userB: 'u_aaa' });
  assert.ok(p.userA > p.userB, '前置:这条用例要的正是「A 的 id 比 B 大」');
  const nameOf = new Map([['u_zzz', 'alice_big'], ['u_aaa', 'bob_small']]);
  const { detail, message } = buildHedgeAlert('d1', p, nameOf);
  assert.deepEqual(detail.accounts, ['alice_big', 'bob_small'], `accounts 应按 A、B,实 ${JSON.stringify(detail.accounts)}`);
  assert.deepEqual(detail.sides, ['BIG', 'SMALL']);
  assert.deepEqual(detail.amounts, ['1000', '900']);
  assert.ok(message.startsWith('alice_big / bob_small 在同一期六合彩押了对立面(BIG vs SMALL)'),
    `通知文案里的名字也要按 A、B,与「面A vs 面B」对应,实:${message}`);
});

test('A 的 id 比 B 小:同样按 A、B(不是碰巧按 id 排对)', () => {
  const p = pairOf({ userA: 'u_aaa', userB: 'u_zzz', optionA: 'ODD', optionB: 'EVEN', amountA: 500n, amountB: 700n });
  const nameOf = new Map([['u_aaa', 'carol_odd'], ['u_zzz', 'dave_even']]);
  const { detail, message } = buildHedgeAlert('d2', p, nameOf);
  assert.deepEqual(detail.accounts, ['carol_odd', 'dave_even']);
  assert.deepEqual(detail.sides, ['ODD', 'EVEN']);
  assert.deepEqual(detail.amounts, ['500', '700']);
  assert.ok(message.startsWith('carol_odd / dave_even 在同一期六合彩押了对立面(ODD vs EVEN)'), message);
});

test('名字取不到:位置不空出来 —— 数组恒为两位,取不到的那一位放占位,另一位不挪位', () => {
  const p = pairOf({ userA: 'u_zzz', userB: 'u_aaa' });
  const onlyB = buildHedgeAlert('d', p, new Map([['u_aaa', 'bob_small']]));
  assert.deepEqual(onlyB.detail.accounts, [missingHedgeName('u_zzz'), 'bob_small'],
    'A 取不到时 B 的名字必须仍在第二位(改前被过滤后会顶到第一位,对到 A 那一面上)');
  const onlyA = buildHedgeAlert('d', p, new Map([['u_zzz', 'alice_big']]));
  assert.deepEqual(onlyA.detail.accounts, ['alice_big', missingHedgeName('u_aaa')]);
  const none = buildHedgeAlert('d', p, new Map());
  assert.deepEqual(none.detail.accounts, [missingHedgeName('u_zzz'), missingHedgeName('u_aaa')]);
  for (const a of [onlyB, onlyA, none]) {
    assert.equal(a.detail.accounts.length, 2);
    assert.equal(a.detail.accounts.length, a.detail.sides.length);
    assert.ok(a.message.startsWith(`${a.detail.accounts[0]} / ${a.detail.accounts[1]} `), '通知文案与详情用同一个 [A, B]');
  }
  assert.match(missingHedgeName('u_zzz'), /未找到账号/, '占位要一眼看出不是真账号名');
  assert.match(missingHedgeName('u_zzz'), /u_zzz/, '占位带上 id,运营还能拿它去查');
});

test('其余字段与改前逐字相同:键集合不变 · 共用提现地址取 A 这一侧 · 期号与玩法照抄', () => {
  const { detail } = buildHedgeAlert('draw-9', pairOf({ linkOfA: { accounts: new Set(), sharedAddress: false } }), new Map());
  assert.deepEqual(Object.keys(detail).sort(), ['accounts', 'amounts', 'drawId', 'play', 'sharedWithdrawalAddress', 'sides', 'why'].sort());
  assert.equal(detail.drawId, 'draw-9');
  assert.equal(detail.play, 'liangmian');
  assert.equal(detail.sharedWithdrawalAddress, false);
  assert.equal(buildHedgeAlert('d', pairOf(), new Map()).detail.sharedWithdrawalAddress, true);
  assert.match(detail.why, /必有一输一赢/);
});

test('端到端喂真注单:告警里第 i 个账号押的就是第 i 面、第 i 个金额(与检测结果谁当 A 无关)', async () => {
  // id 故意取成「押大的人 id 更大」,按 id 升序会把两人排反。
  const bets: HedgeBet[] = [
    { userId: 'u_9', play: 'liangmian', option: 'BIG', amountCents: 2000n },
    { userId: 'u_1', play: 'liangmian', option: 'SMALL', amountCents: 1800n },
    { userId: 'u_8', play: 'liangmian', option: 'EVEN', amountCents: 300n },
    { userId: 'u_2', play: 'liangmian', option: 'ODD', amountCents: 400n },
  ];
  const links: Record<string, string[]> = { u_9: ['u_9', 'u_1'], u_1: ['u_1', 'u_9'], u_8: ['u_8', 'u_2'], u_2: ['u_2', 'u_8'] };
  const { pairs } = await findLinkedHedgePairs(bets, async (u) => ({ accounts: new Set(links[u]), sharedAddress: false }));
  assert.equal(pairs.length, 2, '前置:两组对立面各配出一对');
  const nameOf = new Map(['u_9', 'u_1', 'u_8', 'u_2'].map((u) => [u, `name_${u}`] as const));
  const betOf = (name: string) => bets.find((b) => `name_${b.userId}` === name)!;
  for (const p of pairs) {
    const { detail } = buildHedgeAlert('d', p, nameOf);
    for (const i of [0, 1]) {
      const b = betOf(detail.accounts[i]);
      assert.equal(detail.sides[i], b.option, `第 ${i + 1} 个账号 ${detail.accounts[i]} 押的是 ${b.option},详情却写第 ${i + 1} 面是 ${detail.sides[i]}`);
      assert.equal(detail.amounts[i], b.amountCents.toString(), `第 ${i + 1} 个账号的金额对不上`);
    }
  }
});

test('**接线**:对冲检测的详情与通知文案都出自 `buildHedgeAlert`,不在风控侧另排一次名字', () => {
  const risk = readFileSync(join(__dirname, '..', 'src/lib/risk.ts'), 'utf8');
  const fn = regionFrom(risk, 'export async function evaluateLotteryHedge', '\n}\n', '对冲告警名字对齐接线');
  const code = fn.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.match(code, /const nameOf = new Map\(nameRows\.map\(\(r\) => \[r\.id, r\.username\] as const\)\);/,
    '名字映射只按 id 查名字,不带任何先后');
  assert.match(code, /const alert = buildHedgeAlert\(args\.drawId, p, nameOf\);/, '每一对的详情与文案必须由纯函数拼');
  assert.match(code, /raiseFlag\(\{[^}]*detail: alert\.detail,/, '落库的详情必须是纯函数给的那份');
  assert.match(code, /notifyOperators\(args\.tenant\.id, p\.userA, 'hedge_betting', 'HIGH', alert\.message\)/,
    '通知文案必须是纯函数给的那份 —— 名字与详情同一个 [A, B]');
  assert.doesNotMatch(code, /在同一期六合彩押了对立面/, '风控侧不许再自己拼一份通知文案(那会是另一份顺序)');
  assert.doesNotMatch(code, /\.sort\(|orderBy|rankOf|namesOf/, '风控侧不许再给名字排序 —— 先后只由检测结果的 A、B 决定');
});
