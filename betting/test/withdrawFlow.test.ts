import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { createWithdrawFlow, isDuplicateReply, withdrawFetch, type WithdrawOrder, type WithdrawReply, type WithdrawRules, type WithdrawSend, type WithdrawState } from '../src/components/wallet/withdrawFlow';
import { doneLine, networkName, ratioAmount, rulesLine, withdrawFacts, withdrawPreview } from '../src/components/wallet/withdrawView';
import { WithdrawBody, WithdrawPage } from '../src/components/v2/pages/withdraw/WithdrawPage';
import { v2WithdrawSend } from '../src/components/v2/pages/withdraw/withdrawSend';
import { V2SurfacesProvider } from '../src/components/v2/common/V2Surfaces';
import { computeWithdrawalFee } from '../src/lib/fundsMath';
import { WITHDRAW_CLOSED_MSG } from '../src/lib/withdrawNotice';

// 提现流程(v2-features T08):旧站三处(提现页、充值页右栏、游戏内弹窗)与 /v2 共用 `components/wallet/withdrawFlow.ts`。
// 承重:一次提交一把钥匙、成功之前不换;同一刻连点只发一次;成功说的是服务端那张单。

(globalThis as { React?: typeof React }).React = React;
(globalThis as { window?: unknown }).window ??= { dispatchEvent: () => true };

const RULES: WithdrawRules = { feePercent: 0, feeFixedUsd: 0, minUsd: 0, maxUsd: 0, dailyMaxUsd: 0, dailyMaxCount: 0, requirePaymentPassword: false };
const NETS = [
  { network: 'ETHEREUM', label: 'Ethereum (ERC20)', token: 'USDT', confirmations: 12, isTestnet: false },
  { network: 'TRON', label: 'Tron (TRC20)', token: 'USDT', confirmations: 19, isTestnet: false },
];
const ADDR = '0x000000000000000000000000000000000000dEaD';
const catalog = (over: object = {}) => ({ networks: NETS, whitelistOnly: false, addressCooldownHours: 0, rules: RULES, hasPaymentPassword: false, ...over });
const order = (over: Partial<WithdrawOrder> = {}): WithdrawOrder => ({
  transactionId: 'tx-1', status: 'PENDING', network: 'ETHEREUM', toAddress: ADDR, usd: '100.00', fee: '0.00', net: '100.00', payoutCurrency: 'USDT', payoutAmount: '100', ...over,
});
const tick = () => new Promise((r) => setImmediate(r));

/** 可控的请求桩:每次调用挂起,由用例按任意顺序放行。 */
function wire() {
  type Call = { call: string; body: Record<string, unknown>; done: (r: WithdrawReply<unknown>) => void; fail: () => void };
  const calls: Call[] = [];
  const send = ((call: string, body: Record<string, unknown>) => new Promise((resolve, reject) => {
    calls.push({ call, body, done: resolve as never, fail: () => reject(new Error('offline')) });
  })) as unknown as WithdrawSend;
  let wallet = 0;
  const flow = createWithdrawFlow(send, () => {}, () => { wallet += 1; });
  const of = (c: string) => calls.filter((x) => x.call === c);
  return { calls, flow, wallet: () => wallet, submits: () => of('submit'), balances: () => of('balance') };
}
/** 已加载、已填好、钥匙已备好的一张表单。 */
async function ready(over: object = {}) {
  const w = wire();
  w.flow.arm();
  void w.flow.load();
  w.balances()[0].done({ ok: true, data: { display: '500.00' } });
  w.calls.find((c) => c.call === 'catalog')!.done({ ok: true, data: catalog(over) });
  await tick();
  w.flow.setAmount('100'); w.flow.setAddress(` ${ADDR} `);
  return w;
}

test('余额:先问的晚回来,不许盖掉后问的;后问的没取到时先问的照样算数', async () => {
  const { flow, balances } = await ready();
  void flow.refreshBalance(); void flow.refreshBalance();
  const [, older, newer] = balances();
  newer.done({ ok: true, data: { display: '400.00' } }); await tick();
  older.done({ ok: true, data: { display: '500.00' } }); await tick();
  assert.equal(flow.get().balance, '400.00', '变动之前的旧余额盖掉了新的');
  void flow.refreshBalance(); void flow.refreshBalance();
  const [first, second] = balances().slice(-2);
  second.fail(); await tick();
  first.done({ ok: true, data: { display: '300.00' } }); await tick();
  assert.equal(flow.get().balance, '300.00');
});

test('新版没收到结果时:页面与顶栏的余额都重取,不许同一屏两个数', () => {
  const page = readFileSync('src/components/v2/pages/withdraw/WithdrawPage.tsx', 'utf8');
  assert.match(page, /!== 'lost'\) return;\s+void flow\.refreshBalance\(\);\s+window\.dispatchEvent\(new Event\('wallet:changed'\)\);/);
});

// ── 幂等钥匙 ─────────────────────────────────────────────────────────────

test('钥匙没备好时点提交:一个请求都不发;备好之后才发,而且每次都带', async () => {
  const { flow, submits } = wire();
  flow.setAmount('100'); flow.setAddress(ADDR);
  assert.equal(flow.get().key, '', '首渲染就有钥匙 = 服务端与浏览器不同 = 水合失败');
  assert.equal(await flow.submit(), null);
  assert.equal(submits().length, 0, '没有钥匙也发出去了 —— 这一次服务端认不出重复');
  flow.arm();
  void flow.submit();
  const sent = submits()[0].body.idempotencyKey;
  assert.ok(typeof sent === 'string' && sent.length >= 8, '请求没带钥匙');
  assert.equal(sent, flow.get().key);
});

test('备钥匙可以重复调:已经有了就不换', () => {
  const { flow } = wire();
  flow.arm();
  const k = flow.get().key;
  flow.arm();
  assert.equal(flow.get().key, k);
});

test('拒绝、断网、改金额、换网络、再拒绝:从头到尾同一把;提交成功之后才换新的', async () => {
  const { flow, submits, balances } = await ready();
  const keys: unknown[] = [];
  const go = async (r: WithdrawReply<unknown> | 'offline') => {
    const p = flow.submit();
    const c = submits().at(-1)!;
    keys.push(c.body.idempotencyKey);
    if (r === 'offline') c.fail(); else c.done(r);
    await tick();
    balances().at(-1)!.done({ ok: true, data: { display: '400.00' } });
    return p;
  };
  assert.equal(await go({ ok: false, error: '余额不足', status: 400 }), 'refused');
  assert.equal(await go('offline'), 'lost');
  flow.setAmount('50');
  assert.equal(await go({ ok: false, error: '支付密码错误', status: 401 }), 'refused');
  flow.setNetwork('TRON');
  assert.equal(await go({ ok: false, status: 500 }), 'refused');
  assert.equal(await go({ ok: true, data: order() }), 'done');
  assert.equal(new Set(keys).size, 1, '没成功就换了钥匙 —— 重发会变成第二笔真实提现');
  const next = flow.get().key;
  assert.ok(next && next !== keys[0], '成功之后没换钥匙 —— 下一单会被当成重复提交拒掉');
});

test('接口说「重复提交」:同一把钥匙不换;转述原话,并停掉「不知道成没成」', async () => {
  const { flow, submits } = await ready();
  const key = flow.get().key;
  let p = flow.submit(); submits()[0].fail(); await p;
  assert.deepEqual([flow.get().unsure, flow.get().msg, flow.get().duplicate], [true, null, false]);
  p = flow.submit(); submits()[1].done({ ok: false, status: 400, error: '请勿重复提交,请在记录中查看该笔提现' }); await p;
  assert.deepEqual([flow.get().unsure, flow.get().msg, flow.get().duplicate], [false, '请勿重复提交,请在记录中查看该笔提现', true]);
  assert.equal(flow.get().done, null, '服务端没给单,页面却说成功了');
  assert.equal(flow.get().key, key);
});

test('认「重复提交」用的字,就是服务端撞唯一约束时抛的那句', () => {
  const said = readFileSync('src/lib/withdrawals.ts', 'utf8').match(/P2002[\s\S]{0,300}?throw new WithdrawalError\('([^']+)'\)/);
  assert.ok(said, '服务端撞唯一约束的那一支不在了');
  assert.equal(isDuplicateReply(said[1]), true, `服务端说的是「${said[1]}」,页面认不出来`);
  for (const other of ['余额不足', '超过每日提现额度上限($600)', undefined]) assert.equal(isDuplicateReply(other), false);
});

// ── 提交锁 ───────────────────────────────────────────────────────────────

test('同一刻连点五下只发一次;没回来之前一直锁;回来之后才放开', async () => {
  const { flow, submits } = await ready();
  const all = [1, 2, 3, 4, 5].map(() => flow.submit());
  assert.equal(submits().length, 1, '连点发出去好几次');
  assert.equal(flow.get().busy, true);
  submits()[0].done({ ok: false, error: '余额不足', status: 400 });
  assert.deepEqual(await Promise.all(all), ['refused', null, null, null, null]);
  assert.equal(flow.get().busy, false);
  void flow.submit();
  assert.equal(submits().length, 2);
});

test('提交成功后一直锁到余额取回来;余额与顶栏各通知一次', async () => {
  const { flow, submits, balances, wallet } = await ready();
  const p = flow.submit();
  submits()[0].done({ ok: true, data: order() }); await tick();
  assert.equal(flow.get().busy, true, '余额还是旧数就放开了按钮');
  assert.equal(flow.get().done?.transactionId, 'tx-1');
  assert.equal(await flow.submit(), null);
  assert.equal(wallet(), 0);
  balances().at(-1)!.done({ ok: true, data: { display: '400.00' } });
  assert.equal(await p, 'done');
  assert.deepEqual([flow.get().busy, flow.get().balance, wallet()], [false, '400.00', 1]);
  assert.equal(submits().length, 1);
});

// ── 说的是服务端那张单 ───────────────────────────────────────────────────

test('提交之后玩家又改了金额与地址:结果仍是服务端返回的那张单', async () => {
  const { flow, submits, balances } = await ready();
  const p = flow.submit();
  assert.deepEqual({ ...submits()[0].body, idempotencyKey: '' }, { amount: '100', idempotencyKey: '', network: 'ETHEREUM', toAddress: ADDR });
  flow.setAmount('9999'); flow.setAddress('0x1');
  submits()[0].done({ ok: true, data: order({ usd: '100.00', fee: '2.00', net: '98.00', payoutAmount: '98' }) }); await tick();
  balances().at(-1)!.done({ ok: true, data: { display: '400.00' } }); await p;
  const html = body(flow.get());
  assert.match(html, /<strong>\$100\.00<\/strong>/);
  assert.match(html, /98 USDT/);
  assert.ok(html.includes(ADDR));
  assert.doesNotMatch(html, /9,?999/, '页面把玩家后填的金额当成了这张单的');
  assert.equal(doneLine(flow.get().done!), '提现申请已提交:$100.00 USD(手续费 $2.00 USD,实付 $98.00 USD) → 约 98 USDT,等待审核');
});

test('成功后支付密码清空;「再提一笔」把金额清掉,网络与地址留着', async () => {
  const { flow, submits, balances } = await ready();
  flow.setPin('135790');
  const p = flow.submit();
  assert.equal(submits()[0].body.paymentPassword, '135790');
  submits()[0].done({ ok: true, data: order() }); await tick();
  balances().at(-1)!.done({ ok: true, data: { display: '1.00' } }); await p;
  assert.equal(flow.get().pin, '');
  flow.again();
  const { done, amount, network, address } = flow.get();
  assert.deepEqual({ done, amount, network, address }, { done: null, amount: '', network: 'ETHEREUM', address: ` ${ADDR} ` });
});

test('没拿到答复之后又被别的理由拒(如余额不足):仍提醒「可能已经冻结」,直到真的成功', async () => {
  const { flow, submits, balances } = await ready();
  let p = flow.submit(); submits()[0].fail(); await p;
  p = flow.submit(); submits()[1].done({ ok: false, status: 400, error: '余额不足' }); await p;
  assert.deepEqual([flow.get().msg, flow.get().unsure], ['余额不足', true], '第一笔可能就是把余额冻住的那一笔');
  p = flow.submit(); submits()[2].done({ ok: true, data: order() }); await tick();
  balances().at(-1)!.done({ ok: true, data: { display: '1.00' } }); await p;
  assert.equal(flow.get().unsure, false);
});

test('5xx 说不清建没建单 → 按没拿到答复提醒;400 类明确拒绝 → 不提醒', async () => {
  for (const [status, unsure] of [[500, true], [502, true], [400, false], [401, false], [403, false], [429, false]] as const) {
    const { flow, submits } = await ready();
    const p = flow.submit(); submits()[0].done({ ok: false, status, error: 'x' }); await p;
    assert.equal(flow.get().unsure, unsure, String(status));
  }
});

// ── 支付密码 ─────────────────────────────────────────────────────────────

test('服务端说要支付密码(428,或话里提到)→ 出输入框;接口没给话时有一句', async () => {
  for (const [reply, msg] of [
    [{ ok: false, status: 428 }, '请输入支付密码以授权提现'],
    [{ ok: false, status: 428, error: '请输入支付密码' }, '请输入支付密码'],
    [{ ok: false, status: 401, error: '支付密码错误' }, '支付密码错误'],
  ] as const) {
    const { flow, submits } = await ready();
    const p = flow.submit(); submits()[0].done(reply); await p;
    assert.deepEqual([flow.get().needPin, flow.get().msg], [true, msg]);
  }
  const { flow, submits } = await ready();
  const p = flow.submit(); submits()[0].done({ ok: false, status: 400 }); await p;
  assert.deepEqual([flow.get().needPin, flow.get().msg], [false, '提现失败']);
});

test('离开页面:支付密码与钥匙清空,晚到的答复不写回,但余额照样通知(钱真的动了)', async () => {
  const { flow, submits, balances, wallet } = await ready();
  flow.setPin('135790');
  const p = flow.submit();
  flow.clear();
  submits()[0].done({ ok: true, data: order() }); await tick();
  balances().at(-1)!.done({ ok: true, data: { display: '1.00' } });
  await p;
  const { pin, key, done } = flow.get();
  assert.deepEqual({ pin, key, done }, { pin: '', key: '', done: null });
  assert.equal(wallet(), 1);
});

// ── 规则与预估 ───────────────────────────────────────────────────────────

test('规则没取到记下原因;再取到就清掉;网络默认选第一条,玩家选过的不改', async () => {
  const { flow, calls } = wire();
  let p = flow.loadRules(); calls[0].fail(); await p;
  assert.deepEqual([flow.get().loaded, flow.get().failure], [false, { status: 0, error: undefined }]);
  p = flow.loadRules(); calls[1].done({ ok: true, data: catalog() }); await p;
  assert.deepEqual([flow.get().loaded, flow.get().failure, flow.get().network], [true, null, 'ETHEREUM']);
  flow.setNetwork('TRON');
  p = flow.loadRules(); calls[2].done({ ok: true, data: catalog() }); await p;
  assert.equal(flow.get().network, 'TRON');
});

test('冷静期小时数:0(租户关了)、没读到、正数三样分开', async () => {
  for (const [given, want] of [[0, 0], [24, 24], [undefined, null], ['24', null]] as const) {
    const { flow } = await ready({ addressCooldownHours: given });
    assert.equal(flow.get().cooldownHours, want);
  }
});

test('预估与服务端同一个算法:四种费率组合 × 多个金额逐一相等', () => {
  for (const [feePercent, feeFixedUsd] of [[0, 0], [1.55, 0], [0, 1.25], [2.5, 0.75]]) {
    const rules = { ...RULES, feePercent, feeFixedUsd };
    for (const cents of [1n, 99n, 125n, 3333n, 10000n, 123456789n]) {
      const amount = `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
      const { feeCents, netCents } = computeWithdrawalFee(cents, rules);
      const got = withdrawPreview(` ${amount} `, rules)!;
      const back = (s: string) => BigInt(s.replace('.', ''));
      assert.deepEqual([back(got.fee), back(got.net), got.hasFee], [feeCents, netCents, feeCents > 0n], `${feePercent}% + ${feeFixedUsd} · ${amount}`);
    }
  }
  for (const bad of ['', 'abc', '0', '-1', '1.005']) assert.equal(withdrawPreview(bad, RULES), null, bad);
  assert.equal(withdrawPreview('10', null), null);
});

test('比例按钮是分的整数运算:向下取,「最大」恰好等于余额;占位串当 0', () => {
  assert.deepEqual([ratioAmount('10.10', 1, 4), ratioAmount('10.10', 1, 2), ratioAmount('10.10', 1, 1)], ['2.52', '5.05', '10.10']);
  assert.equal(ratioAmount('90071992547409.93', 1, 1), '90071992547409.93');
  assert.equal(ratioAmount('—', 1, 1), '0.00');
});

test('规则一行只说真的有的', () => {
  assert.equal(rulesLine(null), null);
  assert.equal(rulesLine(RULES), '免手续费');
  assert.equal(rulesLine({ ...RULES, feePercent: 2.5, feeFixedUsd: 0.75, minUsd: 10, maxUsd: 5000, dailyMaxUsd: 600, dailyMaxCount: 3 }),
    '手续费 2.5% + $0.75 · 单笔最低 $10.00 · 单笔最高 $5,000.00 · 每日最多 $600.00 · 每日最多 3 笔');
});

test('测试网的字不重复补', () => {
  const n = { ...NETS[0], isTestnet: true };
  assert.equal(networkName({ ...n, label: 'Arbitrum Sepolia (测试网)' }), 'Arbitrum Sepolia (测试网)');
  assert.equal(networkName({ ...n, label: 'Sepolia' }), 'Sepolia (测试网)');
});

// ── 两套请求 ─────────────────────────────────────────────────────────────

async function withFetch(reply: (url: string, init?: RequestInit) => Response | Promise<Response>, run: (seen: { url: string; method: string; body: unknown }[]) => Promise<void>) {
  const seen: { url: string; method: string; body: unknown }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    seen.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    return reply(String(url), init);
  }) as typeof fetch;
  try { await run(seen); } finally { globalThis.fetch = real; }
}
const json = (status: number, x: unknown) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });

test('新旧两套请求打的是同一个接口、同一份内容', async () => {
  const payload = { amount: '1', idempotencyKey: 'k'.repeat(10), network: 'TRON', toAddress: 'T' };
  await withFetch((u, i) => json(200, { ok: true, data: i?.method === 'POST' ? order() : u.endsWith('/withdraw') ? catalog() : { display: '1.00' } }), async (seen) => {
    for (const send of [withdrawFetch, v2WithdrawSend(() => assert.fail('没有理由去登录页'))]) {
      seen.length = 0;
      assert.equal((await send('balance')).ok, true); assert.equal((await send('catalog')).ok, true); assert.equal((await send('submit', payload)).ok, true);
      assert.deepEqual(seen, [
        { url: '/api/wallet', method: 'GET', body: null }, { url: '/api/wallet/withdraw', method: 'GET', body: null }, { url: '/api/wallet/withdraw', method: 'POST', body: payload },
      ]);
    }
  });
});

test('新版提交:断网 / 不是 JSON / 成功却没给单 → 抛出(按没拿到答复);明确拒绝 → 原话与状态码', async () => {
  const send = v2WithdrawSend(() => {});
  for (const reply of [
    () => { throw new TypeError('offline'); },
    () => new Response('<html>', { status: 502 }),
    () => json(200, { ok: true, data: {} }),
    () => json(200, { ok: true, data: { ...order(), usd: undefined } }),
  ]) await withFetch(reply, async (seen) => { await assert.rejects(send('submit', {})); assert.equal(seen.length, 1, '自动重试了'); });
  await withFetch(() => json(400, { ok: false, error: '余额不足' }), async () => assert.deepEqual(await send('submit', {}), { ok: false, error: '余额不足', status: 400 }));
  await withFetch(() => new Response('<html>', { status: 502 }), async () => assert.equal((await send('catalog')).ok, false, '取规则失败不该抛'));
});

test('新版提交的 401:支付密码错 → 留在本页;资料接口也 401 才去登录页', async () => {
  for (const [profile, want] of [[json(200, { ok: true, data: {} }), 0], [json(401, { ok: false, error: '未登录' }), 1]] as const) {
    let gone = 0;
    await withFetch((u) => (u.endsWith('/profile') ? profile : json(401, { ok: false, error: '支付密码错误' })), async () => {
      assert.deepEqual(await v2WithdrawSend(() => { gone += 1; })('submit', {}), { ok: false, error: '支付密码错误', status: 401 });
    });
    assert.equal(gone, want);
  }
});

test('旧站请求:428 不是 JSON 也算拒绝;其余不是 JSON 照旧抛出', async () => {
  await withFetch(() => new Response('', { status: 428 }), async () => assert.deepEqual(await withdrawFetch('submit', {}), { ok: false, error: undefined, status: 428 }));
  await withFetch(() => new Response('<html>', { status: 502 }), async () => { await assert.rejects(withdrawFetch('submit', {})); });
});

// ── 新版页面画什么 ───────────────────────────────────────────────────────

const inShell = (node: React.ReactNode) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: { push() {}, replace() {}, refresh() {}, back() {} } as never },
  createElement(V2SurfacesProvider, { member: { username: 'p', balance: '$0.00' }, wide: false, children: node })));
const saved = (over: object = {}) => ({ id: 'a1', family: 'EVM', address: ADDR, label: '我的欧易', createdAt: '2026-12-24T00:00:00Z', cooling: false, coolingLabel: null, ...over });
function body(s: WithdrawState, addresses: unknown[] = [], loaded = true) {
  return inShell(createElement(WithdrawBody, { s, flow: createWithdrawFlow((async () => ({ ok: false })) as never, () => {}, () => {}), book: { addresses, loaded, failure: null, reload: async () => {}, book: {} } as never }));
}
const submitTag = (html: string) => html.match(/<button type="submit"[^>]*>/)![0];

test('首次渲染没有钥匙、不出表单(与服务端一致);还没取到不说「暂未开放」', () => {
  const html = inShell(createElement(WithdrawPage, { resetNotice: null }));
  assert.match(html, /aria-label="加载中"/);
  assert.doesNotMatch(html, /<form|暂未开放/);
});

test('重置密码冷静期那句由服务端给,画在最上面;没有就不画', () => {
  assert.match(inShell(createElement(WithdrawPage, { resetNotice: '重置后 24 小时内暂不能提现' })), /重置后 24 小时内暂不能提现<\/p>/);
  assert.doesNotMatch(inShell(createElement(WithdrawPage, { resetNotice: null })), /v2s-sec-nudge/);
});

test('一条出款网络都没开 → 说明暂未开放,不出表单', async () => {
  const { flow } = await ready({ networks: [] });
  const html = body(flow.get());
  assert.ok(html.includes(WITHDRAW_CLOSED_MSG));
  assert.doesNotMatch(html, /<form|<input|type="submit"/);
});

test('没取到规则 → 失败与重试,不说「暂未开放」', async () => {
  const { flow, calls } = wire();
  const p = flow.loadRules(); calls[0].done({ ok: false, status: 503, error: '维护中' }); await p;
  const html = body(flow.get());
  assert.match(html, /维护中/); assert.match(html, /重试/);
  assert.doesNotMatch(html, /暂未开放|<form/);
});

test('要支付密码而没设 → 引去安全中心,不出密码格,提交钮点不了', async () => {
  const { flow } = await ready({ rules: { ...RULES, requirePaymentPassword: true } });
  const html = body(flow.get());
  assert.match(html, /data-action="info\/安全中心">去设置支付密码/);
  assert.doesNotMatch(html, /v2s-wd-pin/);
  assert.match(submitTag(html), /disabled=""/);
  assert.equal(withdrawFacts(flow.get()).needSetup, true);
});

test('支付密码格:设过的人一定出;没设且本站不要求的人不出', async () => {
  assert.match(body((await ready({ hasPaymentPassword: true })).flow.get()), /id="v2s-wd-pin"/);
  assert.doesNotMatch(body((await ready()).flow.get()), /id="v2s-wd-pin"/);
});

test('提交钮:钥匙没备好、没填金额、没填地址都点不了;齐了才能点', async () => {
  const s = (await ready()).flow.get();
  assert.doesNotMatch(submitTag(body(s)), /disabled/);
  for (const miss of [{ key: '' }, { amount: ' ' }, { address: '' }, { busy: true }]) assert.match(submitTag(body({ ...s, ...miss })), /disabled=""/, JSON.stringify(miss));
});

test('白名单开着:只有地址簿可选,没有手填框;一条都没有时请他先添加', async () => {
  const s = (await ready({ whitelistOnly: true })).flow.get();
  const html = body(s, [saved()]);
  assert.match(html, /role="radio"/);
  assert.doesNotMatch(html, /name="payout-address"/, '白名单开着还能手填');
  assert.match(body(s), /本站仅允许提现到已绑定地址,请先添加一个 EVM 收款地址/);
  assert.doesNotMatch(body(s, [], false), /请先添加一个/, '地址簿还没取回来就说没有');
  assert.match(body((await ready()).flow.get()), /name="payout-address"/);
});

test('地址簿只列当前这族链的;冷静期原样显示服务端那句;自动记入的备注不当名字', async () => {
  const s = (await ready()).flow.get();
  const cooling = '冷静期中,将于 12 月 26 日 04:47 可用';
  const html = body(s, [saved({ cooling: true, coolingLabel: cooling }), saved({ id: 't', family: 'TRON', address: 'TTRON', label: '波场' })]);
  assert.ok(html.includes(`<small>${cooling}</small>`)); assert.ok(html.includes('<b>我的欧易</b>'));
  assert.doesNotMatch(html, /TTRON|波场/, '把另一族链的地址摆出来给人选');
  assert.doesNotMatch(body(s, [saved({ coolingLabel: cooling })]), /冷静期中/, '不在冷静期的也标了');
});

test('没收到结果 / 重复提交:各说各的,都给「看提款记录」;普通拒绝不出这一块', async () => {
  const s = (await ready()).flow.get();
  const lost = body({ ...s, unsure: true });
  assert.match(lost, /这笔钱可能已经冻结/); assert.match(lost, /data-action="withdraw-records"/);
  const dup = body({ ...s, duplicate: true, msg: '请勿重复提交,请在记录中查看该笔提现' });
  assert.match(dup, /请勿重复提交,请在记录中查看该笔提现/); assert.match(dup, /没有重复建单/); assert.doesNotMatch(dup, /可能已经冻结/);
  for (const html of [lost, dup]) assert.doesNotMatch(html, /\$100\.00<\/strong>|提款申请已提交/, '没有单却画成了成功');
  const plain = body({ ...s, msg: '余额不足' });
  assert.match(plain, /role="alert">余额不足/); assert.doesNotMatch(plain, /v2s-wd-unsure/);
});

test('成功之后表单收起来,免得误点成第二笔;三种状态各有一句', async () => {
  const s = (await ready()).flow.get();
  for (const [status, say] of [['PENDING', '等待审核'], ['PROCESSING', '已放行,打款中'], ['COMPLETED', '已自动放行']] as const) {
    const html = body({ ...s, done: order({ status }) });
    assert.ok(html.includes(say), status);
    assert.doesNotMatch(html, /<form|type="submit"/);
  }
});
