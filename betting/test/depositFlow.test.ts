import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { createDepositFlow, type CryptoAddr, type DepositReply, type DepositSend, type DepositState, type SgpayOrder } from '../src/components/wallet/depositFlow';
import { DepositBody, OrderView, payIcon } from '../src/components/v2/pages/deposit/DepositPage';
import { v2DepositSend } from '../src/components/v2/pages/deposit/depositSend';
import { V2SurfacesProvider } from '../src/components/v2/common/V2Surfaces';
import { depositReturnPath } from '../src/lib/deposits';

// 充值流程(v2-features T07):旧站两处(页面、游戏内弹窗)与 /v2 共用 `components/wallet/depositFlow.ts`。
// 承重:地址与选中的链对得上;同一刻连点只发一次;付完款只会跳回两个固定地址之一。

(globalThis as { React?: typeof React }).React = React;
(globalThis as { window?: unknown }).window ??= { dispatchEvent: () => true };

const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const addr = (network: string, over: Partial<CryptoAddr> = {}): CryptoAddr => ({
  address: `addr-of-${network}`, network, label: `${network} 链`, token: 'USDT', tokens: [{ symbol: 'USDT', contract: `contract-${network}` }],
  creditedTokens: ['USDT', 'USDC'], confirmations: 12, minUsd: 5, ...over,
});
const order = (over: Partial<SgpayOrder> = {}): SgpayOrder => ({
  orderId: 'ord-1', status: 'CREATED', requestedCurrency: 'CNY', requestedAmount: '720.00', lockedRate: '7.20', expiresAt: null, payForm: null, pendingForm: true, retryable: false, ...over,
});

/** 可控的请求桩:每次调用挂起,由用例按任意顺序放行。 */
function wire() {
  const calls: { call: string; body: Record<string, unknown> | undefined; done: (r: DepositReply<unknown>) => void; fail: () => void }[] = [];
  const send = ((call: string, body?: Record<string, unknown>) => new Promise((resolve, reject) => {
    calls.push({ call, body, done: resolve as never, fail: () => reject(new Error('offline')) });
  })) as unknown as DepositSend;
  let wallet = 0;
  const flow = createDepositFlow(send, () => {}, () => { wallet += 1; });
  return { calls, flow, wallet: () => wallet };
}
const tick = () => new Promise((r) => setImmediate(r));

// ── 地址必须与选中的链对得上 ────────────────────────────────────────────

for (const pick of ['selectNetwork', 'pickNetwork'] as const) { // 旧站走前一个,新版走后一个
  test(`先点的链后回来:一律丢弃,显示始终是后点的(${pick})`, async () => {
    const { calls, flow } = wire();
    void flow[pick]('A'); void flow[pick]('B');
    calls[1].done({ ok: true, data: addr('B') }); await tick();
    assert.equal(flow.get().addr?.address, 'addr-of-B');
    calls[0].done({ ok: true, data: addr('A') }); await tick();
    assert.equal(flow.get().selNet, 'B');
    assert.equal(flow.get().addr?.address, 'addr-of-B', '晚到的旧地址盖掉了新的 —— 玩家会按 B 链转进 A 链的地址');
  });

  test(`后点的还没回来、先点的先到:不显示先点那条的地址,也不算取完了(${pick})`, async () => {
    const { calls, flow } = wire();
    void flow[pick]('A'); void flow[pick]('B');
    calls[0].done({ ok: true, data: addr('A') }); await tick();
    assert.equal(flow.get().addr, null);
    assert.equal(flow.get().addrLoading, true, 'B 还在取,却说取完了');
    calls[1].done({ ok: false, error: '乙链被拒' }); await tick();
    assert.deepEqual(flow.get().msg, { text: '乙链被拒', about: 'address' });
  });
}

test('先点的链晚到的失败也丢弃:不许在新链的地址上面挂一句旧链的报错', async () => {
  const { calls, flow } = wire();
  void flow.pickNetwork('A'); void flow.pickNetwork('B');
  calls[1].done({ ok: true, data: addr('B') }); calls[0].fail(); await tick();
  assert.equal(flow.get().msg, null);
  assert.equal(flow.get().addr?.network, 'B');
});

test('换链那一刻上一条链的地址立刻收起;切到法币后晚到的地址不再冒出来', async () => {
  const { calls, flow } = wire();
  void flow.pickNetwork('A'); calls[0].done({ ok: true, data: addr('A') }); await tick();
  void flow.pickNetwork('B');
  assert.equal(flow.get().addr, null, '取 B 的地址期间还显示着 A 的地址与二维码');
  flow.pickChannel('alipay');
  calls[1].done({ ok: true, data: addr('B') }); await tick();
  assert.equal(flow.get().addr, null);
  assert.equal(flow.get().addrLoading, false);
});

test('离开页面后回来的一律作废', async () => {
  const { calls, flow } = wire();
  void flow.load(); void flow.resume(); void flow.pickNetwork('A');
  flow.clear();
  calls[0].done({ ok: true, data: { networks: [{ network: 'A' }] } }); calls[1].done({ ok: true, data: { orders: [{ ...order(), channel: 'sgpay' }] } }); calls[2].done({ ok: true, data: addr('A') });
  await tick();
  const s = flow.get();
  assert.deepEqual([s.networks.length, s.order, s.addr, s.catalogLoaded], [0, null, null, false]);
});

// ── 连点只发一次 ─────────────────────────────────────────────────────────

test('连点「下一步」:只发一次请求;失败后可以再点,不自动重试', async () => {
  const { calls, flow, wallet } = wire();
  flow.setGateway('alipay');
  void flow.placeOrder(); void flow.placeOrder(); void flow.placeOrder();
  assert.equal(calls.length, 1, '同一刻连点发了不止一次 —— 库里会多出一张单');
  assert.deepEqual(calls[0], { ...calls[0], call: 'issue', body: { gateway: 'alipay', amount: '100' } });
  assert.equal(flow.get().busy, true);
  calls[0].fail(); await tick();
  assert.equal(calls.length, 1, '自动重试了');
  assert.equal(flow.get().msg?.text, '网络没有连上，订单没有创建成功，请确认后重试');
  assert.equal(wallet(), 0);
  void flow.placeOrder();
  assert.equal(calls.length, 2);
  calls[1].done({ ok: true, data: order() }); await tick();
  assert.equal(flow.get().order?.orderId, 'ord-1');
  assert.equal(wallet(), 1);
});

test('连点「重新获取支付信息」只发一次;下单与重试共用一把锁', async () => {
  const { calls, flow } = wire();
  flow.setGateway('alipay');
  void flow.placeOrder(); calls[0].done({ ok: true, data: order({ retryable: true }) }); await tick();
  void flow.retryOrder(); void flow.retryOrder(); void flow.placeOrder();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body, { retryOrderId: 'ord-1' });
  calls[1].done({ ok: false, error: '法币充值未开通' }); await tick();
  assert.equal(flow.get().msg?.text, '法币充值未开通', '接口的拒绝原因没有原样显示');
  assert.equal(flow.get().order?.orderId, 'ord-1', '重试失败把单弄没了');
});

test('连点「已转账但没到账」只查一次;查到了通知余额,没查到不通知', async () => {
  const { calls, flow, wallet } = wire();
  void flow.selectNetwork('A'); calls[0].done({ ok: true, data: addr('A') }); await tick();
  const before = wallet();
  void flow.rescan(); void flow.rescan();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body, { network: 'A', address: 'addr-of-A' });
  calls[1].done({ ok: true, data: { credited: 0, message: '没有查到' } }); await tick();
  assert.deepEqual(flow.get().rescan, { busy: false, say: { tone: 'plain', text: '没有查到' }, network: 'A' });
  assert.equal(wallet(), before);
  void flow.rescan(); calls[2].done({ ok: true, data: { credited: 1, message: '到了' } }); await tick();
  assert.equal(flow.get().rescan.say?.tone, 'ok');
  assert.equal(wallet(), before + 1);
});

// ── 在途单 ───────────────────────────────────────────────────────────────

test('刷新 / 付完跳回:接着看最近一张待支付的 sgpay 单,别的单不认', async () => {
  const { calls, flow } = wire();
  void flow.resume();
  calls[0].done({ ok: true, data: { orders: [
    { ...order({ orderId: 'done', status: 'CREDITED' }), channel: 'sgpay' }, { ...order({ orderId: 'mock' }), channel: 'mock-fiat-bank' }, { ...order({ orderId: 'mine' }), channel: 'sgpay' },
  ] } }); await tick();
  assert.equal(flow.get().order?.orderId, 'mine');
  assert.equal(flow.get().method, 'FIAT');
  void flow.poll();
  calls[1].done({ ok: true, data: { orders: [{ ...order({ orderId: 'mine', status: 'CREDITED', usdCredited: '100.00' }), channel: 'sgpay' }] } }); await tick();
  assert.equal(flow.get().order?.status, 'CREDITED', '轮询没有把订单状态带回来');
  void flow.poll();
  assert.equal(calls.length, 2, '已到账的单还在查');
});

test('新版:有待支付的单时点别的通道只切过去看它;已了结的单收起换通道;放弃的单不会被晚到的轮询带回来', async () => {
  const { calls, flow } = wire();
  void flow.load(); calls[0].done({ ok: true, data: { networks: [], sgpayChannels: [{ code: 'alipay' }, { code: 'unionpay' }] } }); await tick();
  assert.equal(flow.pickChannel('alipay'), true);
  void flow.placeOrder(); calls[1].done({ ok: true, data: order({ retryable: true }) }); await tick();
  assert.equal(flow.pickChannel('unionpay'), false);
  assert.deepEqual([flow.get().order?.orderId, flow.get().gateway], ['ord-1', 'alipay']);
  void flow.poll();
  flow.closeOrder();
  calls[2].done({ ok: true, data: { orders: [order({ retryable: true })] } }); await tick();
  assert.equal(flow.get().order, null, '放弃的单又冒出来了');
  assert.equal(flow.get().gateway, 'alipay', '没有回到原来那条通道');
  void flow.placeOrder(); calls[3].done({ ok: true, data: order({ status: 'FAILED' }) }); await tick();
  assert.equal(flow.pickChannel('unionpay'), true);
  assert.deepEqual([flow.get().order, flow.get().gateway], [null, 'unionpay']);
});

// ── 新版的请求 ───────────────────────────────────────────────────────────

test('新版请求:只有下单带来源标记;断网、401 各有去处', async () => {
  const seen: { url: string; body: unknown }[] = [];
  let reply: () => Promise<Response> = async () => new Response(JSON.stringify({ ok: true, data: { orderId: 'x' } }));
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => { seen.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null }); return reply(); }) as typeof fetch;
  try {
    let gone = 0;
    const send = v2DepositSend(() => { gone += 1; });
    await send('issue', { gateway: 'alipay', amount: '100' });
    await send('issue', { retryOrderId: 'x' });
    reply = async () => new Response(JSON.stringify({ ok: true, data: addr('A') }));
    await send('issue', { network: 'A' });
    assert.deepEqual(seen.map((x) => x.body), [{ gateway: 'alipay', amount: '100', from: 'v2' }, { retryOrderId: 'x' }, { network: 'A' }]);
    // 少了「入账认哪几个币」的地址不许拿来用:那句警告会说错
    reply = async () => new Response(JSON.stringify({ ok: true, data: { address: 'a' } }));
    assert.equal((await send('issue', { network: 'A' })).ok, false);
    reply = async () => { throw new Error('offline'); };
    assert.deepEqual(await send('issue', { network: 'A' }), { ok: false, error: '网络异常,请稍后再试', status: 0 });
    reply = async () => new Response(JSON.stringify({ ok: false, error: '未登录' }), { status: 401 });
    await send('catalog'); await send('orders');
    assert.equal(gone, 0);
    await send('issue', { network: 'A' }); await send('rescan', { network: 'A', address: 'a' });
    assert.equal(gone, 2);
  } finally { globalThis.fetch = real; }
});

// ── 跳回地址 ─────────────────────────────────────────────────────────────

test('付完款跳回哪一页:只有两档;恰为 v2 且本站开着新版才回新版', () => {
  const [on, off] = [{ playerUiV2: true }, { playerUiV2: false }];
  assert.equal(depositReturnPath('v2', on), '/v2/deposit');
  assert.equal(depositReturnPath('v2', off), '/wallet/deposit', '开关关着还跳新版 —— 玩家付完款看到 404');
  for (const bad of [undefined, null, '', 'V2', 'v2 ', '/v2/deposit', 'https://evil.example', '//evil.example', ['v2'], { v2: 1 }, 1, true]) {
    assert.equal(depositReturnPath(bad, on), '/wallet/deposit', `来源 ${JSON.stringify(bad)}`);
  }
});

test('接线:下单与重试同一条提交路径,跳回地址只经 depositReturnPath;重试只认建单时记下的来源', () => {
  const src = code('src/lib/deposits.ts');
  assert.equal(src.match(/returnUrl:/g)?.length, 1);
  assert.match(src, /returnUrl: absoluteUrl\(args\.host, depositReturnPath\(meta\.returnFrom, args\.tenantConfig\)\)/);
  assert.match(src, /depositReturnPath\(args\.from, tenant\.config\) === '\/v2\/deposit' \? \{ returnFrom: 'v2' \} : \{\}/, '库里要么记固定值 v2、要么不记,不许存请求里的原文');
  const route = code('src/app/api/wallet/deposit/route.ts');
  assert.match(route, /from: z\.unknown\(\)/, '乱值不许 400');
  assert.match(route, /await retrySgpayOrder\(\{(?![^}]*from)[^}]*\}\)/, '重试把请求里的来源传下去了');
});

// ── 新版页面 ─────────────────────────────────────────────────────────────

const inShell = (node: React.ReactNode) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: { push() {}, replace() {}, refresh() {}, back() {} } as never },
  createElement(V2SurfacesProvider, { member: { username: 'p', balance: '$0.00' }, wide: false, children: node })));
const state = (over: Partial<DepositState> = {}): DepositState => ({
  ...createDepositFlow(wire as never, () => {}, () => {}).get(), catalogLoaded: true, resumed: true, picked: true,
  networks: [{ network: 'A', label: '甲链', token: 'USDT', confirmations: 12, isTestnet: false }], channels: [{ code: 'alipay', name: '支付宝小额', minCny: '10.00', maxCny: '10000.00' }], ...over,
});
const body = (s: DepositState) => inShell(createElement(DepositBody, { s, flow: {} as never }));

test('新版充值方式只来自接口:链与通道合成一排,一个不多一个不少', () => {
  const html = body(state({ selNet: 'A', addr: addr('A'), selToken: 'USDT' }));
  const methods = html.slice(html.indexOf('v2s-dep-methods'), html.indexOf('扫码或使用以下地址'));
  assert.deepEqual([...methods.matchAll(/<span>([^<]+)<\/span>/g)].map((m) => m[1]), ['甲链', '支付宝小额']);
  assert.match(html, /addr-of-A/);
  for (const t of ['$5.00', '到账确认数', 'USDT 或 USDC', 'contract-A', '已转账但没到账?点这里查一下', '注意事项']) assert.ok(html.includes(t), `链上信息少了「${t}」`);
});

test('新版不出现写死的牌价、「1 倍流水」与「接入中」占位', () => {
  const src = ['DepositPage.tsx', 'depositSend.ts'].map((f) => code(`src/components/v2/pages/deposit/${f}`)).join('\n')
    + body(state({ selNet: 'A', addr: addr('A') })) + body(state({ method: 'FIAT', gateway: 'alipay' }));
  assert.doesNotMatch(src, /7\.24|流水|接入中/);
});

test('取地址期间页面上没有地址、二维码与复制按钮', () => {
  const html = body(state({ selNet: 'A', addrLoading: true }));
  assert.doesNotMatch(html, /v2s-dep-qr|v2s-dep-copy|复制/);
});

test('上一条链查到账的结果不留在这条链下面', () => {
  const rescan = { busy: false, say: { tone: 'ok' as const, text: '到了一笔' }, network: 'B' };
  assert.doesNotMatch(body(state({ selNet: 'A', addr: addr('A'), rescan })), /到了一笔/);
  assert.match(body(state({ selNet: 'A', addr: addr('A'), rescan: { ...rescan, network: 'A' } })), /到了一笔/);
});

test('一条通道都没有:说明 + 联系客服;加载失败给重试;两样不混', () => {
  const none = body(state({ networks: [], channels: [] }));
  assert.match(none, /本站暂未开通充值通道/);
  assert.match(none, /data-action="info\/联系客服"/);
  const failed = body(state({ networks: [], channels: [], catalogFailure: { status: 500, error: '服务繁忙' } }));
  assert.match(failed, /服务繁忙/);
  assert.doesNotMatch(failed, /暂未开通/, '没取到被说成了没开通');
});

test('通道关掉了,手上那张待支付的单仍看得到', () => {
  assert.match(body(state({ networks: [], channels: [], method: 'FIAT', order: order({ payForm: { url: 'https://pay' } }) })), /data-state="redirect"/);
});

test('提交期间充值方式、金额、按钮都锁住', () => {
  const html = body(state({ method: 'FIAT', gateway: 'alipay', busy: true }));
  const buttons = html.match(/<button[^>]*>/g) ?? [];
  assert.equal(buttons.length, 3);
  for (const b of buttons) assert.match(b, /disabled=""/);
  assert.match(html, /<input[^>]*disabled=""/);
});

test('可重试那一态:失败原因写在按钮旁边;跳转付款态没有「重新发起」', () => {
  const view = (o: SgpayOrder, msg: DepositState['msg'] = null) => inShell(createElement(OrderView, { order: o, s: { busy: false, msg }, flow: { retryOrder: async () => {}, closeOrder: () => {} } }));
  assert.match(view(order({ retryable: true }), { text: '法币充值未开通', about: 'order' }), /法币充值未开通/);
  const pay = view(order({ payForm: { url: 'https://pay.example/x' } }));
  assert.match(pay, /href="https:\/\/pay\.example\/x" target="_blank" rel="noreferrer noopener"/);
  assert.doesNotMatch(pay, /重新发起|再充一笔/, '单还有效就引导再下一张');
});

test('图标按编码 / 名字认,认不出用通用图标(不冒充某一家)', () => {
  assert.match(payIcon('alipay_qr', '小额')!, /d55fe/);
  assert.match(payIcon('x1', '支付宝大额')!, /d55fe/);
  assert.match(payIcon('unionpay', '银联')!, /08363/);
  assert.match(payIcon('USDT / USDC')!, /d96d2/);
  assert.equal(payIcon('wechat', '微信'), null);
});
