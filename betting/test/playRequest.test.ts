import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFresh, sendPlay, UNKNOWN_BET_TEXT } from '../src/components/games/playRequest';
import { regionFrom } from './sliceAt';

/**
 * 自研游戏下注:回应丢了 ≠ 下注失败(2026-12-25)。
 * 实测过的事故形态:请求已送达、已扣款,回应被掐断,页面说「网络错误,请重试」→ 玩家照做就多下一注。
 */

const BODY = { amount: '5', params: { target: 50, direction: 'over' } };
const OK = {
  roundId: 'r1', roundNo: '2612251234567890', nonce: 3, win: false, multiplier: 0, result: { roll: 12 },
  payout: '0.00', balanceAfter: '39.80', serverSeedHash: 'h', clientSeed: 'c',
};
const reply = (status: number, body: string) => async () => new Response(body, { status });
const json = (status: number, body: unknown) => reply(status, JSON.stringify(body));

test('正常回应:原样带出结果', async () => {
  assert.deepEqual(await sendPlay('dice', BODY, json(200, { ok: true, data: OK })), { kind: 'settled', data: OK });
});

for (const [name, status, error] of [
  ['余额不足', 400, '余额不足'], ['超单笔上限', 400, '单笔投注不超过 $100.00'],
  ['未登录', 401, '请先登录'], ['太频繁', 429, '操作过于频繁,请稍后再试'],
] as const) {
  test(`服务器明确拒绝 · ${name}:原文案照旧`, async () => {
    assert.deepEqual(await sendPlay('dice', BODY, json(status, { ok: false, error })), { kind: 'rejected', message: error });
  });
}

for (const [name, send] of [
  ['断网 / 回应被掐断', async () => { throw new TypeError('Failed to fetch'); }],
  ['网关报错页(502 HTML)', reply(502, '<html>Bad Gateway</html>')],
  ['200 但不是 JSON', reply(200, '<html>login</html>')],
  ['回应是 null', reply(200, 'null')],
  ['说成功但缺结果', json(200, { ok: true, data: { win: true } })],
  ['服务器内部出错(500 JSON)', json(500, { ok: false, error: '服务器错误,请稍后重试' })],
] as [string, () => Promise<Response>][]) {
  test(`结果不明 · ${name}:不说成失败,且只发一次`, async () => {
    let calls = 0;
    const r = await sendPlay('dice', BODY, () => { calls += 1; return send(); });
    assert.deepEqual(r, { kind: 'unknown' });
    assert.equal(calls, 1, '结果不明时自动重发了 —— 接口没有幂等键,重发就是另一注');
  });
}

test('重新取数:取到给 data;断网 / 非 JSON / 被拒 / 超时都是 null,且不走缓存', async () => {
  let init: RequestInit | undefined;
  assert.deepEqual(await readFresh('/x', async (_u, i) => { init = i; return new Response('{"ok":true,"data":{"display":"39.80"}}'); }), { display: '39.80' });
  assert.equal(init?.cache, 'no-store');
  assert.equal(await readFresh('/x', async () => { throw new TypeError('x'); }), null);
  assert.equal(await readFresh('/x', reply(502, '<html>')), null);
  assert.equal(await readFresh('/x', json(401, { ok: false, error: '请先登录' })), null);
  const hang = (_u: string, i?: RequestInit) => new Promise<Response>((_res, rej) => i?.signal?.addEventListener('abort', () => rej(new Error('abort'))));
  assert.equal(await readFresh('/x', hang, 20), null, '一直挂着的请求没有被超时切断');
});

test('提示文案:三种状态都说清「可能已经成功」,不叫玩家重试,不指方位', () => {
  for (const [state, text] of Object.entries(UNKNOWN_BET_TEXT)) {
    assert.match(text, /可能已经成功/, state);
    assert.match(text, /余额和「我的投注」/, state);
    assert.doesNotMatch(text, /请重试|失败|左|右|上方|下方|顶部|底部/, state);
  }
  assert.match(UNKNOWN_BET_TEXT.stale, /可能不准/);
  assert.doesNotMatch(UNKNOWN_BET_TEXT.fresh, /可能不准/);
});

test('游戏页接线:结果不明 → 清掉旧结果 + 重新取数;下注这一段里没有「请重试」、也没有第二次发送', () => {
  const s = readFileSync('src/app/games/[game]/GamePlay.tsx', 'utf8');
  const play = regionFrom(s, 'const play = useCallback(', '}, [busy, amountValid', '下注');
  const unknown = regionFrom(play, "if (reply.kind === 'unknown') {", 'return;', '结果不明分支');
  assert.match(unknown, /setLast\(null\)/, '更早那一局的赢 / 输还留在画面上,会被当成这一注的结果');
  assert.match(unknown, /void recheck\(\)/, '没有重新取余额和「我的投注」');
  assert.equal(play.match(/sendPlay\(/g)?.length, 1);
  assert.doesNotMatch(play, /请重试|catch/);
  const recheck = regionFrom(s, 'const recheck = useCallback(', '}, [loadWallet, loadState]', '重新取数');
  assert.match(recheck, /loadWallet\(current\)/);
  assert.match(recheck, /loadState\(current\)/);
  assert.doesNotMatch(recheck, /sendPlay|play\(/, '重新取数里不许下注');
  assert.match(s, /\{UNKNOWN_BET_TEXT\[unknownBet\]\}/);
  assert.match(s, /onClick=\{\(\) => void recheck\(\)\}/, '没给玩家可点的刷新');
  assert.match(s, /addEventListener\('online', onOnline\)/);
});
