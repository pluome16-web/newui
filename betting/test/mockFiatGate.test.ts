import test from 'node:test';
import assert from 'node:assert/strict';
import { mockFiatEnabled, MOCK_FIAT_DISABLED_MESSAGE } from '../src/lib/mockFiat';
import { createDepositOrder, DepositError } from '../src/lib/deposits';
import { POST as paymentsPost } from '../src/app/api/integrations/payments/[channel]/route';

// 模拟法币通道生产开关(T18,PRD funds-entry-and-internal-control §3.8)。
// 判定口径在纯模块 mockFiat.ts,这里**喂真实 env 形状跑**,不 grep 源码(纪律 ②ˣ);
// 接线两处(建单函数 / 模拟回调路由)各走**真实函数**一遍,关着的一侧不碰数据库 ——
// 「开着」一侧要落库,由 scripts/e2e-fiat-sgpay.ts(betting_test)钉;HTTP 层由 scripts/e2e-mock-fiat-http.ts 钉。

test('mockFiatEnabled 真值表:只认 "1",其余(含未设置)全关', () => {
  assert.equal(mockFiatEnabled({ ENABLE_MOCK_FIAT: '1' }), true);
  for (const v of ['', '0', 'true', 'TRUE', 'yes', 'on', ' 1', '1 ', '2', 'false']) {
    assert.equal(mockFiatEnabled({ ENABLE_MOCK_FIAT: v }), false, `'${v}' 不许算开`);
  }
  assert.equal(mockFiatEnabled({}), false, '未设置 = 关');
  assert.equal(mockFiatEnabled({ ENABLE_MOCK_FIAT: undefined }), false);
  assert.equal(mockFiatEnabled({ OTHER: '1' }), false, '别的键不相干');
});

test('mockFiatEnabled 默认读 process.env(真实运行时口径)', () => {
  const saved = process.env.ENABLE_MOCK_FIAT;
  try {
    delete process.env.ENABLE_MOCK_FIAT;
    assert.equal(mockFiatEnabled(), false);
    process.env.ENABLE_MOCK_FIAT = '1';
    assert.equal(mockFiatEnabled(), true);
  } finally {
    if (saved === undefined) delete process.env.ENABLE_MOCK_FIAT; else process.env.ENABLE_MOCK_FIAT = saved;
  }
});

test('拒绝文案:玩家可见,说得出下一步,不露内部名词', () => {
  assert.match(MOCK_FIAT_DISABLED_MESSAGE, /在线客服/);
  assert.doesNotMatch(MOCK_FIAT_DISABLED_MESSAGE, /mock|ENABLE_|环境变量|通道/i);
});

/** 在指定 ENABLE_MOCK_FIAT 取值下跑一段,跑完还原(取值 undefined = 未设置)。 */
async function withFlag<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const savedFlag = process.env.ENABLE_MOCK_FIAT;
  const savedSecret = process.env.PAYMENT_WEBHOOK_SECRET;
  if (value === undefined) delete process.env.ENABLE_MOCK_FIAT; else process.env.ENABLE_MOCK_FIAT = value;
  process.env.PAYMENT_WEBHOOK_SECRET = 'unit-test-webhook-secret';
  try {
    return await fn();
  } finally {
    if (savedFlag === undefined) delete process.env.ENABLE_MOCK_FIAT; else process.env.ENABLE_MOCK_FIAT = savedFlag;
    if (savedSecret === undefined) delete process.env.PAYMENT_WEBHOOK_SECRET; else process.env.PAYMENT_WEBHOOK_SECRET = savedSecret;
  }
}

function callback(channel: string, secret: string | null, body: unknown = { event: 'fiat_received', orderId: 'no-such-order', amount: '99999.00' }): Promise<Response> {
  // 不带任何 IP 头:限流层判「取不到 IP」直接放行,不碰库 —— 本文件不连数据库。
  return paymentsPost(new Request('http://unit.local/api/integrations/payments/' + channel, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(secret === null ? {} : { 'x-webhook-secret': secret }) },
    body: JSON.stringify(body),
  }), { params: { channel } });
}

test('createDepositOrder:关着(未设置 / 空串 / 0 / true)一律抛 DepositError,且发生在任何库读写之前', async () => {
  for (const v of [undefined, '', '0', 'true']) {
    await withFlag(v, async () => {
      // 租户 / 用户 id 都是不存在的:闸若不在最前,后面第一句 `assertTenantOperationalFresh` 会去读库,
      // 拿到的是别的错(或连接错),断言会红在「不是 DepositError / 文案不对」上。
      const err = await createDepositOrder({ tenantId: 'no-such-tenant', userId: 'no-such-user', currency: 'CNY', amount: '100' })
        .then(() => null, (e: unknown) => e);
      assert.ok(err instanceof DepositError, `ENABLE_MOCK_FIAT=${String(v)}:应抛 DepositError(业务拒绝 → 接口层 400),实为 ${String(err)}`);
      assert.equal((err as Error).message, MOCK_FIAT_DISABLED_MESSAGE);
    });
  }
});

test('createDepositOrder:加密币种仍先报「加密走充值地址」(闸不改变更早的那条拒绝)', async () => {
  await withFlag(undefined, async () => {
    const err = await createDepositOrder({ tenantId: 'x', userId: 'y', currency: 'USDT', amount: '1' }).then(() => null, (e: unknown) => e);
    assert.ok(err instanceof DepositError);
    assert.match((err as Error).message, /加密充值/);
  });
});

test('模拟回调路由:关着时对密钥 / 错密钥 / 无密钥一律 404(验签之前,不泄露开关状态)', async () => {
  for (const v of [undefined, '', '0', 'true']) {
    await withFlag(v, async () => {
      for (const [what, secret] of [['对密钥', 'unit-test-webhook-secret'], ['错密钥', 'wrong'], ['无密钥', null]] as const) {
        const r = await callback('mock-fiat-bank', secret);
        assert.equal(r.status, 404, `ENABLE_MOCK_FIAT=${String(v)} · ${what}:应 404,实为 ${r.status}`);
      }
      // 任意非 sgpay 的 channel 名都一样(路径里的名字不是通行证)
      assert.equal((await callback('whatever', 'unit-test-webhook-secret')).status, 404);
    });
  }
});

test('模拟回调路由:开着时验签照旧(错密钥 / 无密钥 401);对密钥的入账一侧要落库,由 E2E 钉', async () => {
  await withFlag('1', async () => {
    assert.equal((await callback('mock-fiat-bank', 'wrong')).status, 401);
    assert.equal((await callback('mock-fiat-bank', null)).status, 401);
  });
});

test('SGPay 分支两态都不受闸影响:关着 / 开着都走 handleSgpayCallback(空报文 → 400,不是 404)', async () => {
  for (const v of [undefined, '1']) {
    await withFlag(v, async () => {
      const r = await callback('sgpay', null, {});
      assert.equal(r.status, 400, `ENABLE_MOCK_FIAT=${String(v)}:SGPay 回调应进入自己的处理函数(空报文 400),实为 ${r.status}`);
    });
  }
});
