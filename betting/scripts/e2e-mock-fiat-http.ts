// 模拟法币通道生产闸(默认关)的 HTTP 层 E2E(betting_test 专用)。战役「风控与审计整改」T18,
// PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.8。
//
// 前置:另起一个指向 betting_test 的实例,**且实例的 ENABLE_MOCK_FIAT 必须是空的**(默认关那一态)、
// PAYMENT_WEBHOOK_SECRET 与本脚本读到的同一把;回归聚合器 `npm run test:rewards` 起实例时两样都显式注入。
// 手动跑:
//   ENABLE_MOCK_FIAT= PAYMENT_WEBHOOK_SECRET=e2e-mock-fiat-http-secret npx next start -p 3101   (库指向 betting_test)
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3101 PAYMENT_WEBHOOK_SECRET=e2e-mock-fiat-http-secret \
//     npx tsx scripts/e2e-mock-fiat-http.ts
//
// 为什么要走 HTTP:进程内那份(`scripts/e2e-fiat-sgpay.ts` ⑦ʹ)验的是路由处理函数与建单函数;
// 这里验的是**真实实例 + 真实玩家会话**下玩家能不能真的建出模拟单、回调口子对外是不是真的一个 404。
// 两层各管一段:玩家充值接口(`POST /api/wallet/deposit` 不带 gateway)那一支只有这里打得到 ——
// 它没有进程内的入口(要 cookie 会话)。
//
// 会话程序化签发(与既有 HTTP E2E 同一手法):按 session.ts 口径插 Session,token 的 sha256 入库、token 当 cookie 用。
// 夹具租户自建、`trackTenant` 登记,成功与异常两条出口都删。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { MOCK_FIAT_DISABLED_MESSAGE } from '../src/lib/mockFiat';
import { getUserBalance } from '../src/lib/ledger';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const SECRET = process.env.PAYMENT_WEBHOOK_SECRET ?? '';
const PLAYER_COOKIE = 'bs_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(见文件头)`);
  assert.ok(SECRET.length >= 8, '本脚本要读到与实例同一把 PAYMENT_WEBHOOK_SECRET(否则「对密钥也是 404」证明不了什么)');

  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenant = await prisma.tenant.create({ data: { slug: `mockfiat-http-${stamp}`, name: 'Mock Fiat HTTP E2E' } });
  trackTenant(tenant.id); // 建完立刻登记:收尾挂在「跑完」上,不挂在「跑绿」上
  const tid = tenant.id;
  const player = await prisma.user.create({ data: { tenantId: tid, username: `mockfiat-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { userId: player.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });

  // 一张现成的模拟单:关着时回调它,证明 404 不是因为「单不存在」。直接插库,不经 createDepositOrder(它此刻本该拒)。
  const target = await prisma.depositOrder.create({
    data: {
      tenantId: tid, userId: player.id, method: 'FIAT', channel: 'mock-fiat-bank', status: 'CREATED', reconStatus: 'NOT_REQUIRED',
      requestedCurrency: 'CNY', requestedAmount: '100.00', address: null, expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  const ordersBefore = await prisma.depositOrder.count({ where: { tenantId: tid } });
  const balBefore = await getUserBalance(player.id, tid, 'USD');

  // ── ① 玩家充值接口:不带 gateway 的法币建单被拒,说得出下一步 ─────────────────
  const dep = await fetch(`${BASE}/api/wallet/deposit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `${PLAYER_COOKIE}=${token}` },
    body: JSON.stringify({ currency: 'CNY', amount: '100.00' }),
  });
  const depJson = (await dep.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  assert.equal(dep.status, 400, `玩家不带 gateway 的法币建单应 400(DepositError),实为 ${dep.status}(${depJson?.error ?? ''})`);
  assert.equal(depJson?.error, MOCK_FIAT_DISABLED_MESSAGE, '拒绝文案要与约定一致(说得出「联系在线客服」这个下一步)');
  assert.equal(await prisma.depositOrder.count({ where: { tenantId: tid } }), ordersBefore, '被拒的建单不许在库里留下订单');
  ok('默认关:POST /api/wallet/deposit(不带 gateway 的法币)→ 400 + 「联系在线客服」文案,库里没多订单');

  // ── ② 模拟回调:对密钥 / 错密钥 / 无密钥,一律 404 ─────────────────────────────
  const cb = (channel: string, secret: string | null) => fetch(`${BASE}/api/integrations/payments/${channel}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(secret === null ? {} : { 'x-webhook-secret': secret }) },
    body: JSON.stringify({ event: 'fiat_received', orderId: target.id, amount: '99999.00', currency: 'CNY' }),
  });
  for (const [what, secret] of [['对密钥', SECRET], ['错密钥', 'definitely-wrong-secret'], ['无密钥', null]] as const) {
    const r = await cb('mock-fiat-bank', secret);
    assert.equal(r.status, 404, `默认关:模拟回调(${what})应 404,实为 ${r.status} —— 错密钥回 401 = 泄露「这里有一个验签的口子」`);
  }
  assert.equal((await cb('some-other-channel', SECRET)).status, 404, '路径里的通道名不是通行证:任意非 sgpay 名字都是 404');
  const tgt = await prisma.depositOrder.findUniqueOrThrow({ where: { id: target.id } });
  assert.equal(tgt.status, 'CREATED', '404 之后目标单必须仍是 CREATED —— 一分没入');
  assert.equal(await getUserBalance(player.id, tid, 'USD'), balBefore, '余额不许动');
  ok('默认关:模拟回调对密钥 / 错密钥 / 无密钥 / 任意通道名一律 404,目标单一分未入');

  // ── ③ SGPay 回调路径不受影响:进的是它自己的处理函数(空报文 400),不是 404 ─────
  const sg = await fetch(`${BASE}/api/integrations/payments/sgpay`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
  });
  assert.equal(sg.status, 400, `SGPay 回调路径应照常处理(空报文 400),实为 ${sg.status} —— 404 说明模拟通道的闸误挡了真实通道`);
  ok('默认关:SGPay 回调路径照常(空报文 400,不是 404)');

  console.log(`\n✅ 模拟法币通道生产闸 HTTP E2E 通过(${passed} 组)`);
}

runE2E(main, '模拟法币通道生产闸 HTTP E2E');
