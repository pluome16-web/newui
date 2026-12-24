import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { addressFetch, createAddressBook, type AddressReply, type AddressSend } from '../src/components/wallet/addressBook';
import { addressSaveState, createAddressForm, createAddressRemoval, type AddressFormState } from '../src/components/wallet/addressBookFlow';
import { ADDRESS_TEXT, SETUP_PIN_NOTICE, addressIssueView, removeNote, whitelistNotice } from '../src/components/wallet/addressBookPresentation';
import type { SavedAddr } from '../src/components/wallet/fields';
import { AddressBookManager } from '../src/components/wallet/AddressBookManager';
import { AddressRow, AddressesPage, RemoveForm } from '../src/components/v2/pages/addresses/AddressesPage';
import { v2AddressSend } from '../src/components/v2/pages/addresses/addressSend';
import { V2SurfacesProvider } from '../src/components/v2/common/V2Surfaces';
import { V2_NETWORK_ERROR } from '../src/lib/v2/api';
import { AUTO_RECORDED_ADDRESS_LABEL } from '../src/lib/withdrawalCooldownSpec';
import { prisma } from '../src/lib/prisma';
import { removeAddress } from '../src/lib/withdrawalAddresses';

// 收款地址的数据层与添加 / 删除流程(v2-features T06):旧站三处与 /v2 共用 `components/wallet/addressBook*.ts`。
// 桩记下「方法 + 请求体」,期望逐字段写死 —— 少传、多传一个字段这里会红。

(globalThis as { React?: typeof React }).React = React;

type Call = { method: string; body?: object };
type Answer = AddressReply<unknown> | 'offline';
/** 手动放行的桩:`next(回答)` 才让最早那个请求回来。 */
function gated() {
  const calls: Call[] = [];
  const waiting: Array<{ ok: (r: never) => void; no: (e: Error) => void }> = [];
  const send = ((method: string, body?: object) => {
    calls.push(body ? { method, body } : { method });
    return new Promise((ok, no) => waiting.push({ ok, no }));
  }) as AddressSend;
  const next = async (a: Answer) => {
    const w = waiting.shift();
    assert.ok(w, '没有在等的请求');
    if (a === 'offline') w.no(new TypeError('Failed to fetch')); else w.ok(a as never);
    await new Promise((r) => setImmediate(r));
  };
  return { send, calls, next, waiting };
}
const noop = () => {};
const EVM = '0x' + '11'.repeat(20);
const TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const row = (id: string, p: Partial<SavedAddr> = {}): SavedAddr => ({ id, family: 'EVM', address: EVM, label: null, createdAt: '2026-12-20T00:00:00Z', cooling: false, coolingLabel: null, ...p });
const list = (...addresses: SavedAddr[]): Answer => ({ ok: true, data: { addresses } });
const no = (status: number, error?: string): Answer => ({ ok: false, status, error });

/** 已取到一批地址的地址簿 + 一张填好的添加表单。 */
async function filled(...rows: SavedAddr[]) {
  const g = gated();
  const book = createAddressBook(g.send, noop);
  const p = book.reload(); await g.next(list(...rows)); await p;
  g.calls.length = 0;
  const form = createAddressForm(book, noop);
  form.setAddress(`  ${EVM} `); form.setLabel(' 我的欧易 '); form.setPin('135790');
  return { ...g, book, form };
}
const FULL = { method: 'POST', body: { family: 'EVM', address: EVM, label: '我的欧易', paymentPassword: '135790' } };

// ── 添加 ──────────────────────────────────────────────────────────────────

test('添加:同一刻连点只发一次,请求体逐字段对(首尾空格去掉);回来之后才能再提交', async () => {
  const { form, calls, next } = await filled();
  const all = [1, 2, 3].map(() => form.submit());
  assert.deepEqual(calls, [FULL], '添加:提交锁没挡住连点,或请求体不对');
  assert.deepEqual([form.get().busy, addressSaveState(form.get(), { requirePaymentPassword: false, paymentPasswordSet: true }).saveLabel], [true, '添加中…']);
  await next(no(400, 'x'));
  assert.deepEqual(await Promise.all(all), [null, null, null]);
  assert.equal(form.get().busy, false);
  void form.submit();
  assert.equal(calls.length, 2, '上一次回来后点不动了');
});

test('添加:没填备注、没填支付密码就不带这两个字段', async () => {
  const { form, calls } = await filled();
  form.setLabel('  '); form.setPin(''); form.setFamily('TRON'); form.setAddress(TRON);
  void form.submit();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ method: 'POST', body: { family: 'TRON', address: TRON } }]);
});

test('添加成功:先重取列表,再清空表单(含支付密码);记下服务端规范化后的地址', async () => {
  const { form, book, calls, next } = await filled();
  const p = form.submit();
  await next({ ok: true, data: { address: { address: '0xCHECKSUM' } } });
  assert.deepEqual([calls.at(-1)?.method, form.get().pin, form.get().busy], ['GET', '135790', true], '列表还没回来就先清空 / 解锁了');
  await next(list(row('n', { address: '0xCHECKSUM', cooling: true, coolingLabel: '整句' })));
  assert.deepEqual(await p, { added: '0xCHECKSUM' });
  assert.deepEqual(form.get(), { family: 'EVM', address: '', label: '', pin: '', issue: null, highlightId: null, addedAddress: '0xCHECKSUM', busy: false });
  assert.equal(book.get().addresses[0].coolingLabel, '整句', '服务端给的冷静期整句被改了');
});

// 每种失败一条:状态码 + 接口原话 → 显示什么、写在哪、支付密码留不留。
const FAILS: Array<[string, Answer, ReturnType<typeof addressIssueView>, boolean]> = [
  ['地址格式错', no(400, '无效的 EVM 地址'), { address: '无效的 EVM 地址，请核对后重试。' }, true],
  ['重复但列表里没有', no(400, '该地址已在地址簿中'), { address: '这个地址已经绑定过。请刷新上方列表确认。' }, true],
  ['本站充值地址', no(400, '这是本站的充值地址,不能用作收款地址(转进去会被当成一笔新充值)'), { card: { title: '不能绑定本站充值地址', description: '转到该地址会被系统当成一笔新充值，可能形成资金循环，因此不能作为你的提现收款地址。' } }, true],
  ['没填支付密码', no(428, '请输入支付密码'), { pin: '请输入 6 位支付密码后再保存。' }, true],
  ['没设支付密码', no(428, '请先在账户安全设置里设置支付密码'), { card: { title: '还没有支付密码', description: '本站要求先设置支付密码，完成后才能绑定收款地址。' } }, true],
  ['支付密码错', no(401, '支付密码错误'), { pin: '支付密码不正确，已清空，请重新输入。' }, false],
  ['429', no(429, '操作过于频繁,请稍后再试'), { card: { title: '操作暂时受限', description: '尝试次数过多，请稍后再试；修改输入后可重新提交。' } }, true],
  ['别的原因', no(400, '该收款地址暂时无法使用'), { card: { title: '地址保存失败', description: '该收款地址暂时无法使用' } }, true],
  ['接口没说话', no(500), { card: { title: '地址保存失败', description: '添加失败' } }, true],
  ['断网(旧站)', 'offline', { card: { title: '地址保存失败', description: '网络异常，请检查网络后重试' } }, true],
];
for (const [name, answer, want, keepsPin] of FAILS) {
  test(`添加失败 · ${name}:话与位置对;地址备注留着,支付密码${keepsPin ? '留着' : '清空'};不重试`, async () => {
    const { form, calls, next } = await filled();
    const p = form.submit(); await next(answer);
    assert.equal(await p, null);
    const s = form.get();
    assert.deepEqual(addressIssueView(s.issue, !!s.highlightId), want, `${name} 显示的话不对`);
    assert.deepEqual([s.address.trim(), s.label.trim(), s.pin, s.busy, calls.length], [EVM, '我的欧易', keepsPin ? '135790' : '', false, 1], `${name} 之后表单不对`);
  });
}

test('重复:定位到同一条链、同一个地址(不分大小写)的那一条;改地址就不再标', async () => {
  const mixed = '0x' + 'aB'.repeat(20);
  const { form, next } = await filled(row('other'), row('tron-same', { family: 'TRON', address: mixed }), row('hit', { address: mixed }));
  form.setAddress(mixed.toLowerCase());
  const p = form.submit(); await next(no(400, '该地址已在地址簿中'));
  assert.deepEqual(await p, { duplicateId: 'hit' });
  assert.equal(addressIssueView(form.get().issue, !!form.get().highlightId).address, '这个地址已经绑定过。已为你定位到上方记录。');
  form.setAddress('0x');
  assert.deepEqual([form.get().issue, form.get().highlightId], [null, null]);
});

test('选错链:不发请求,按钮锁住;切到那条链就能保存', async () => {
  const { form, calls } = await filled();
  const need = { requirePaymentPassword: false, paymentPasswordSet: true };
  form.setAddress(TRON);
  assert.equal(await form.submit(), null);
  assert.equal(calls.length, 0, '选错链还发了请求');
  assert.deepEqual(addressSaveState(form.get(), need), { wrongFamily: 'TRON', needSetup: false, saveDisabled: true, saveLabel: '请先切换到正确链' });
  form.setFamily('TRON');
  assert.deepEqual(addressSaveState(form.get(), need), { wrongFamily: null, needSetup: false, saveDisabled: false, saveLabel: '保存地址' });
});

test('保存按钮:没填地址、限流后没改输入、本站要求支付密码而没设 → 都不能点', () => {
  const s: AddressFormState = { family: 'EVM', address: 'x', label: '', pin: '', issue: null, highlightId: null, addedAddress: null, busy: false };
  const off = (p: Partial<AddressFormState>, requirePaymentPassword = false, paymentPasswordSet = false) => addressSaveState({ ...s, ...p }, { requirePaymentPassword, paymentPasswordSet }).saveDisabled;
  assert.deepEqual([off({}), off({ address: ' ' }), off({ busy: true }), off({ issue: { kind: 'rateLimited', text: '' } }), off({}, true, false), off({}, true, true)], [false, true, true, true, true, false]);
});

test('重输支付密码:密码类与限流的提示消掉,地址类的留着', async () => {
  for (const [answer, gone] of [[no(401, 'x'), true], [no(428, 'x'), true], [no(429, 'x'), true], [no(400, '无效的 EVM 地址'), false]] as const) {
    const { form, next } = await filled();
    const p = form.submit(); await next(answer); await p;
    form.setPin('1');
    assert.equal(form.get().issue === null, gone, JSON.stringify(answer));
  }
});

test('添加:离开页面即清空,晚到的响应不写回', async () => {
  const { form, next } = await filled();
  const p = form.submit();
  form.clear();
  assert.ok(!JSON.stringify(form.get()).includes('135790'), '离开后支付密码还在');
  await next({ ok: true, data: { address: { address: EVM } } }); await next(list());
  await p;
  assert.deepEqual([form.get().addedAddress, form.get().pin, form.get().busy], [null, '', false]);
});

// ── 删除 ──────────────────────────────────────────────────────────────────

async function removal(open = 'a1') {
  const g = gated();
  const book = createAddressBook(g.send, noop);
  const f = createAddressRemoval(book, noop);
  f.open(open); f.setPin('246802');
  return { ...g, f };
}

test('删除:同一刻连点只发一次,带编号与支付密码;删掉后重取列表、清空', async () => {
  const { f, calls, next } = await removal();
  const all = [1, 2, 3].map(() => f.confirm());
  assert.deepEqual(calls, [{ method: 'DELETE', body: { id: 'a1', paymentPassword: '246802' } }], '删除:提交锁没挡住连点,或请求体不对');
  await next({ ok: true, data: { removed: true } });
  assert.equal(calls.at(-1)?.method, 'GET', '删完没重取列表');
  await next(list());
  assert.deepEqual(await Promise.all(all), [{ ok: true, live: true }, null, null]);
  assert.deepEqual(f.get(), { id: null, pin: '', msg: null, busy: false });
});

for (const [name, answer, msg, pin] of [
  ['支付密码错', no(401, '支付密码错误'), '支付密码错误', ''],
  ['没填支付密码', no(428, '请输入支付密码'), '请输入支付密码', '246802'],
  ['429', no(429, '已临时锁定,约 10 分钟后可再试'), '已临时锁定,约 10 分钟后可再试', '246802'],
  ['已经没有了', no(404, '地址不存在'), '地址不存在', '246802'],
  ['接口没说话', no(500), '删除失败', '246802'],
  ['断网(旧站)', 'offline', '网络异常,请重试', '246802'],
] as Array<[string, Answer, string, string]>) {
  test(`删除失败 · ${name}:显示原话,弹层不关;支付密码${pin ? '留着' : '清空'};不重试`, async () => {
    const { f, calls, next } = await removal();
    const p = f.confirm(); await next(answer);
    assert.deepEqual(await p, { ok: false, live: true });
    assert.deepEqual([f.get(), calls.length], [{ id: 'a1', pin, msg, busy: false }, 1]);
  });
}

test('删除:关弹层即清空支付密码;上一条没回来就开下一条 —— 按钮仍锁着,晚到的结果不写到新弹层上', async () => {
  const { f, calls, next } = await removal();
  const p = f.confirm();
  f.clear();
  assert.deepEqual(f.get(), { id: null, pin: '', msg: null, busy: true }, '关掉后支付密码或提示还在');
  f.open('b2'); f.setPin('111111');
  assert.equal(await f.confirm(), null);
  assert.equal(calls.length, 1);
  await next(no(401, '支付密码错误'));
  assert.deepEqual(await p, { ok: false, live: false });
  assert.deepEqual(f.get(), { id: 'b2', pin: '111111', msg: null, busy: false }, '上一条的结果写到了新弹层上,或按钮没解锁');
});

// ── 数据层 ────────────────────────────────────────────────────────────────

test('刷新失败:保留上一批并给信号;第一次就取不到时不算「没有地址」;晚到的旧响应作废', async () => {
  const g = gated();
  const book = createAddressBook(g.send, noop);
  const p = book.reload(); await g.next(no(401, '请先登录')); await p;
  assert.deepEqual([book.get().loaded, book.get().failure], [false, { status: 401, error: '请先登录' }]);
  const q = book.reload(); await g.next(list(row('a'))); await q;
  assert.deepEqual([book.get().loaded, book.get().failure, book.get().reloadError], [true, null, null]);
  const r = book.reload(); await g.next('offline'); await r;
  assert.deepEqual([book.get().addresses.length, book.get().reloadError, book.get().loading], [1, '收款地址暂时无法刷新，已保留上次看到的内容。', false]);
  void book.reload(); const last = book.reload();
  const [older, newer] = g.waiting.splice(0);
  newer.ok(list(row('b'), row('c')) as never); await last;
  older.ok(list() as never); await new Promise((x) => setImmediate(x));
  assert.equal(book.get().addresses.length, 2, '先发后到的旧列表盖掉了新的');
});

async function withFetch<T>(impl: (url: string, init?: RequestInit) => Promise<Response>, run: () => Promise<T>): Promise<T> {
  const old = globalThis.fetch;
  globalThis.fetch = impl as typeof fetch;
  try { return await run(); } finally { globalThis.fetch = old; }
}
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });

test('旧站传输:请求形状与抽出来之前一样;响应不是 JSON 时删除说「删除失败」、添加按断网', async () => {
  const seen: unknown[] = [];
  await withFetch(async (url, init) => { seen.push([url, init]); return json(400, { ok: false, error: '原话' }); }, async () => {
    assert.deepEqual(await addressFetch('GET'), { ok: false, error: '原话', status: 400 });
    await addressFetch('POST', { a: 1 }); await addressFetch('DELETE', { id: 'x' });
  });
  const h = { 'content-type': 'application/json' };
  assert.deepEqual(seen, [
    ['/api/wallet/addresses', { cache: 'no-store' }],
    ['/api/wallet/addresses', { method: 'POST', headers: h, body: '{"a":1}' }],
    ['/api/wallet/addresses', { method: 'DELETE', headers: h, body: '{"id":"x"}' }],
  ]);
  await withFetch(async () => new Response('<html>', { status: 502 }), async () => {
    const book = createAddressBook(addressFetch, noop);
    assert.deepEqual(await book.remove('x'), { ok: false, error: '删除失败', status: 502 });
    assert.deepEqual(await book.add({ family: 'EVM', address: EVM }), { ok: false, error: '网络异常，请检查网络后重试' });
  });
});

test('新版传输:断网是 V2_NETWORK_ERROR;支付密码错的 401 不算掉线,会话真没了才去登录;DELETE 真的发 DELETE', async () => {
  let gone = 0;
  const send = v2AddressSend(() => { gone++; });
  const seen: string[] = [];
  let profile = 200;
  await withFetch(async (url, init) => {
    seen.push(`${init?.method} ${url}`);
    return url.endsWith('/profile') ? json(profile, profile === 200 ? { ok: true, data: {} } : { ok: false, error: '请先登录' }) : json(401, { ok: false, error: '支付密码错误' });
  }, async () => {
    assert.deepEqual(await send('DELETE', { id: 'x' }), { ok: false, error: '支付密码错误', status: 401 });
    assert.deepEqual([gone, seen], [0, ['DELETE /api/wallet/addresses', 'GET /api/account/profile']]);
    profile = 401;
    await send('POST', {});
    assert.equal(gone, 1, '会话没了却没去登录页');
    await send('GET');
    assert.equal(gone, 2);
  });
  await withFetch(async () => { throw new TypeError('x'); }, async () => {
    const book = createAddressBook(send, noop);
    for (const r of [await book.add({ family: 'EVM', address: EVM }), await book.remove('x')]) assert.deepEqual(r, { ok: false, error: V2_NETWORK_ERROR, status: 0 });
  });
  assert.equal(gone, 2, '断网不是掉线');
});

test('隔离:删除按「编号 + 租户 + 玩家」三个条件一起找,别人的、别的租户的都删不掉', async () => {
  const rows = [{ id: 'a', tenantId: 't1', userId: 'u1' }];
  const table = prisma.withdrawalAddress as unknown as { deleteMany: unknown };
  const old = table.deleteMany;
  table.deleteMany = async ({ where }: { where: Record<string, string> }) => ({ count: rows.filter((r) => Object.entries(where).every(([k, v]) => (r as Record<string, string>)[k] === v)).length });
  try {
    assert.deepEqual([await removeAddress('t1', 'u2', 'a'), await removeAddress('t2', 'u1', 'a'), await removeAddress('t1', 'u1', 'a')], [false, false, true]);
  } finally { table.deleteMany = old; }
});

// ── 页面 ──────────────────────────────────────────────────────────────────

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const html = (el: React.ReactElement) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
  createElement(V2SurfacesProvider, { member: { username: 'u', balance: '$1.00' }, wide: null, children: el })));
const words = (h: string) => h.replace(/<[^>]+>/g, '').replace(/\s+/g, '');

test('同一组本站规则下,新旧两页的白名单提示、「先设支付密码」提示、支付密码那格逐字相同', () => {
  for (const whitelistOnly of [false, true]) for (const cooldownHours of [0, 24]) for (const requirePaymentPassword of [false, true]) for (const paymentPasswordSet of [false, true]) {
    const p = { whitelistOnly, cooldownHours, requirePaymentPassword, paymentPasswordSet };
    const pages = [html(createElement(AddressBookManager, p)), html(createElement(AddressesPage, p))];
    for (const h of pages) {
      const t = words(h); const at = JSON.stringify(p);
      assert.equal(t.includes(words(whitelistNotice(cooldownHours))), whitelistOnly, `白名单提示 ${at}`);
      assert.equal(t.includes('提现地址白名单'), whitelistOnly, `白名单提示 ${at}`);
      assert.equal(t.includes(words(SETUP_PIN_NOTICE)), requirePaymentPassword && !paymentPasswordSet, `先设支付密码 ${at}`);
      assert.equal(t.includes('支付密码(若已设置)'), !paymentPasswordSet, `支付密码标签 ${at}`);
      assert.equal(/type="password"[^>]*disabled=""/.test(h), requirePaymentPassword && !paymentPasswordSet, `支付密码格 ${at}`);
    }
  }
});

test('新版首帧是加载中,不闪「还没有绑定」', () => {
  const h = html(createElement(AddressesPage, { whitelistOnly: false, cooldownHours: 0, requirePaymentPassword: false, paymentPasswordSet: true }));
  assert.match(h, /<h1>钱包管理<\/h1>[\s\S]*aria-label="加载中"/);
  assert.ok(!h.includes(ADDRESS_TEXT.emptyTitle));
});

test('新版一条地址:冷静期原样显示服务端给的整句,不自己算;自动记入不当名字', () => {
  const one = (p: Partial<SavedAddr>) => words(html(createElement(AddressRow, { a: row('a', p), on: false, onRemove: noop })));
  assert.match(one({ createdAt: '2020-01-01T00:00:00Z', cooling: true, coolingLabel: '服务端说的那一句' }), /服务端说的那一句/, '服务端说在冷静期,页面没照着显示');
  const fresh = one({ createdAt: new Date().toISOString(), cooling: false, coolingLabel: null });
  assert.match(fresh, /可提现/, '服务端说能提,页面自己判成了冷静期');
  assert.doesNotMatch(fresh, /冷静期/);
  const auto = one({ label: AUTO_RECORDED_ADDRESS_LABEL });
  assert.ok(auto.includes('自动记入') && !auto.includes(AUTO_RECORDED_ADDRESS_LABEL));
  assert.match(one({ label: '我的欧易' }), /我的欧易/);
});

test('新版删除确认:说明与旧站同一句,白名单开着多一句;支付密码是密码框', () => {
  const h = (whitelistOnly: boolean) => html(createElement(RemoveForm, { book: createAddressBook(gated().send, noop), row: row('a'), whitelistOnly, onRemoved: noop }));
  assert.ok(words(h(false)).includes(words(removeNote(false))) && !words(h(false)).includes('提现白名单'));
  assert.ok(words(h(true)).includes(words(removeNote(true))) && removeNote(true).startsWith(removeNote(false)) && removeNote(true).includes('提现白名单'));
  assert.equal(h(false).split('type="password"').length - 1, 6);
});

// ── 接线 ──────────────────────────────────────────────────────────────────

const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const OLD = 'src/components/wallet/AddressBookManager.tsx';
const NEW = 'src/components/v2/pages/addresses/AddressesPage.tsx';

for (const f of [OLD, NEW]) {
  test(`${f}:走共用的数据层与两张表单,经那个「卸载即清空」的壳;自己不发请求、不留支付密码`, () => {
    const src = code(f);
    assert.match(src, /useAddressBook\(/);
    assert.match(src, /useSecurityFlow\(\(on\) => createAddressForm\(/);
    assert.match(src, /useSecurityFlow\(\(on\) => createAddressRemoval\(/);
    assert.doesNotMatch(src, /\bfetch\(|localStorage|sessionStorage|document\.cookie|console\.|sendBeacon|pushState|replaceState|\btrack\w*\(/);
    assert.doesNotMatch(src, /set\w*(Pin|Password)\] = useState/, '支付密码又放回组件自己的状态里了 —— 关弹层时没人清');
  });
}

test('关弹层即清:旧站弹层的关闭接 `clear`;新版删除表单放在弹层内容里,离开页面时关弹层', () => {
  assert.match(code(OLD), /<Modal open title="删除收款地址" onClose=\{removing\.clear\}>/);
  assert.match(code(NEW), /body: <RemoveForm /);
  assert.match(code(NEW), /useEffect\(\(\) => \(\) => closePanel\(\), \[closePanel\]\);/, '离开页面时没关弹层 —— 填的支付密码会留在别的页上');
  assert.match(code('src/components/account/useSecurityFlow.ts'), /useEffect\(\(\) => \(\) => flow\.clear\(\), \[flow\]\);/);
});

test('本站规则与「设没设支付密码」:新旧两页同一份服务端取法', () => {
  for (const f of ['src/app/(member)/wallet/addresses/page.tsx', 'src/app/v2/addresses/page.tsx']) assert.match(code(f), /\{\.\.\.await addressBookProps\(user\)\}/, f);
});
