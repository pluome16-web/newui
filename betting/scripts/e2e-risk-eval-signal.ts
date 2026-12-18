// 「风控判定出错不再静默」的行为验证 E2E(betting_test 专用)。2026-09-18,战役「风控与审计整改」T07 · 盘点 #15。
//
// ── 验什么 ────────────────────────────────────────────────────────────────
// 风控判定挂在下注、派彩、充值入账、退单、提现的请求路径上,出错时原来被空 `catch` 吞掉 ——
// 风控某一环坏了,服务状况页照样全绿。这里**真的让判定出错**,然后看四件事:
//   ① 业务照常成功(下注 / 派彩 / 入账 / 退单 / 提现建单都不受影响);
//   ② 计数按「租户 × 环节」各加一;
//   ③ 本租户的服务状况「风控判定」变黄并点名环节,另一个租户的视图不受影响(隔离);
//   ④ 风控巡检的摘要发不出去时不计为已发、失败进返回值、定时任务那一行按判据变黄。
//
// ── 怎么让判定出错 ─────────────────────────────────────────────────────────
// 在本进程的 Prisma 客户端上挂一个中间件:**只对本用例的故障租户**,让「写风控标记」
// (与巡检阶段「给运营发站内信」)直接抛错。不改任何产品代码、不动库结构,别的租户与别的会话不受影响。
// 走的是**真入口**:自研下注接口(下注 + 大额中奖)、充值确认、退单冲正、真提现接口 ——
// 判定对、接线错的形态只有这样才看得见(纪律 ②⁗)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-risk-eval-signal.ts

import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { requestAsyncStorage } from 'next/dist/client/components/request-async-storage.external';
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import type { Tenant } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { confirmCryptoDeposit, reverseDeposit } from '../src/lib/deposits';
import { runRiskSweeps } from '../src/lib/risk';
import { readRiskEvalStates } from '../src/lib/riskEvalSignal';
import { riskEvalStateKey, RISK_EVAL_SERVICE_KEY } from '../src/lib/riskEvalSignalSpec';
import { tenantServiceHealth, riskEvalService } from '../src/lib/serviceHealth';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { POST as playPOST } from '../src/app/api/games/[game]/play/route';
import { POST as withdrawPOST } from '../src/app/api/wallet/withdraw/route';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant, onCleanup } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();
// 告警通道在本进程里关掉:注入的出错会触发节流告警,不许真的发到运维的群里去。
delete process.env.OPS_ALERT_WEBHOOK;

let failed = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failed++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

const CUR = 'USD';
const usd = (n: number) => BigInt(Math.round(n * 100));
const HOUR = 3_600_000;

// ── 故障注入:只打在本用例的故障租户上 ─────────────────────────────────────
const faultRiskFlagTenants = new Set<string>();
const faultOperatorNoticeTenants = new Set<string>();
prisma.$use(async (params, next) => {
  const data = (params.args as { data?: { tenantId?: string; audience?: string } } | undefined)?.data;
  if (params.action === 'create' && data?.tenantId) {
    if (params.model === 'RiskFlag' && faultRiskFlagTenants.has(data.tenantId)) {
      throw new Error('E2E 注入:风控标记写入失败');
    }
    if (params.model === 'Notification' && data.audience === 'OPERATORS' && faultOperatorNoticeTenants.has(data.tenantId)) {
      throw new Error('E2E 注入:运营站内信写入失败');
    }
  }
  return next(params);
});

// ── 在合成的请求上下文里调真接口(与 e2e-risk-detection ⑬ 同一做法)──────────────
let scopeAls: AsyncLocalStorage<unknown> | null = null;
async function inRequestScope<T>(cookie: string, f: () => Promise<T>): Promise<T> {
  const store = requestAsyncStorage as unknown as { run: <R>(s: unknown, g: () => R) => R; getStore: () => unknown };
  if (!scopeAls) {
    scopeAls = new AsyncLocalStorage<unknown>();
    const als = scopeAls;
    store.run = (s, g) => als.run(s, g);
    store.getStore = () => als.getStore();
  }
  const headers = new Headers({ cookie });
  return store.run({ headers, cookies: new RequestCookies(headers) }, f);
}

async function main() {
  const slug = `e2e-t07-rev-${Date.now()}`;
  // 阈值调到最低:让每一步都**真的走到**写风控标记那一行(纪律 ②‴:守卫要红,得有用例走到它)
  const riskCfg = { largeBet: { thresholdUsd: 1 }, bigWin: { thresholdUsd: 0.01 }, largeDeposit: { thresholdUsd: 1 }, chargeback: { maxCount: 1 } };
  // `addressCooldownHours: 0` **显式关掉新地址冷静期**(2026-09-20 T53 起默认 24 小时):
  // ④ 走真提现接口的玩家是新号、提到一个没用过的地址,不关的话会先被冷静期拒掉,
  // 这一条就再也走不到「写标记失败」那一段(改夹具,不改产品)。
  const wdCfg = { payoutNetworks: ['ARBITRUM'], requirePaymentPassword: false, autoApprove: true, cryptoAutoApproveMaxUsd: 50, addressCooldownHours: 0 };
  const mkTenant = async (tag: string) => {
    const t = await prisma.tenant.create({ data: { slug: `${slug}-${tag}`, name: `风控判定信号-${tag}`, config: { risk: riskCfg, withdrawal: wdCfg } } }) as Tenant;
    trackTenant(t.id);
    onCleanup(`SystemState 计数与告警节流 ${tag}`, async () => {
      await prisma.systemState.deleteMany({ where: { key: { in: [riskEvalStateKey(t.id)] } } });
      await prisma.systemState.deleteMany({ where: { key: { startsWith: `opsalert:risk.eval_failure.${t.id}.` } } });
    });
    await prisma.tenantGame.create({ data: { tenantId: t.id, gameCode: 'dice', allowed: true, published: true } });
    return t;
  };
  const tA = await mkTenant('a'); // 故障租户
  const tB = await mkTenant('b'); // 对照租户:同样的配置、同样的操作,不注入

  let seq = 0;
  const mkPlayer = async (t: Tenant, tag: string) => {
    const n = ++seq;
    const u = await prisma.user.create({ data: { tenantId: t.id, username: `${slug}-${tag}-${n}`, passwordHash: 'x'.repeat(60) } });
    await prisma.$transaction(async (tx) => {
      const acc = await getOrCreateAccount(tx, { tenantId: t.id, type: 'USER', currency: CUR, userId: u.id });
      const ext = await getOrCreateAccount(tx, { tenantId: t.id, type: 'EXTERNAL', currency: CUR });
      await postJournal(tx, {
        tenantId: t.id, type: 'ADJUSTMENT', idempotencyKey: `e2e-t07-rev-credit:${u.id}`,
        postings: [{ account: acc, amount: usd(500) }, { account: ext, amount: -usd(500) }],
      });
    });
    const token = crypto.randomBytes(24).toString('hex');
    await prisma.session.create({
      data: { userId: u.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + HOUR),
        ip: `198.19.${Math.floor(n / 250)}.${n % 250 + 1}`, userAgent: `e2e-t07-rev-${n}`, lastSeenAt: new Date() },
    });
    return { u, token };
  };

  /** 走自研下注接口玩一局骰子(over 0.01,几乎必赢),返回接口结果与本局派彩。 */
  const playDice = async (token: string) => {
    const res = await inRequestScope(`bs_session=${token}`, () => playPOST(new Request('http://localhost/api/games/dice/play', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: '2', params: { target: 0.01, direction: 'over' } }),
    }), { params: { game: 'dice' } }));
    const body = await res.json() as { ok: boolean; error?: string; data?: { payout?: string } };
    return { http: res.status, ok: body.ok, error: body.error, payout: body.data?.payout ?? '0' };
  };
  /** 下注直到赢一局(大额中奖只在派彩 > 0 时判),返回下注次数。 */
  const playUntilWin = async (token: string) => {
    let bets = 0;
    for (let i = 0; i < 6; i++) {
      const r = await playDice(token);
      bets++;
      if (!r.ok) return { bets, lastError: `HTTP ${r.http} ${r.error ?? ''}`, won: false };
      if (Number(r.payout) > 0) return { bets, lastError: null, won: true };
    }
    return { bets, lastError: null, won: false };
  };

  // ── 前置:两个租户都从零开始 ──
  const before = await readRiskEvalStates([tA.id, tB.id]);
  check('前置:两个新租户的风控判定计数都是空的', before[tA.id] === null && before[tB.id] === null, JSON.stringify(before));

  // ── ① 下注 + 大额中奖(自研下注接口)──
  faultRiskFlagTenants.add(tA.id);
  const pA = await mkPlayer(tA, 'play');
  const playA = await playUntilWin(pA.token);
  check('① 注入写标记失败 · 自研下注接口照常成功(且赢到了一局,大额中奖真的会被判)', playA.lastError === null && playA.won, JSON.stringify(playA));
  const pB = await mkPlayer(tB, 'play');
  const playB = await playUntilWin(pB.token);
  check('① 对照租户同样下注 · 照常成功', playB.lastError === null && playB.won, JSON.stringify(playB));
  const flagsB = await prisma.riskFlag.count({ where: { tenantId: tB.id, type: { in: ['large_bet', 'big_win'] } } });
  check('① 对照租户:风控标记真的写进去了(阈值确实会命中,证明故障租户那边是「判定出错」而不是「没命中」)', flagsB >= 2, `标记=${flagsB}`);
  const flagsA = await prisma.riskFlag.count({ where: { tenantId: tA.id } });
  check('① 故障租户:一条风控标记都没写进去(注入确实生效)', flagsA === 0, `标记=${flagsA}`);

  let sA = (await readRiskEvalStates([tA.id]))[tA.id];
  check('① 计数:下注环节按下注次数各加一', sA?.byVerb.bet === playA.bets, JSON.stringify(sA));
  check('① 计数:大额中奖环节加一', sA?.byVerb.big_win === 1, JSON.stringify(sA));

  // ── ② 充值入账 ──
  const pDep = await mkPlayer(tA, 'dep');
  const order = await prisma.depositOrder.create({
    data: { tenantId: tA.id, userId: pDep.u.id, method: 'CRYPTO', channel: 'e2e', status: 'CREATED', requestedCurrency: 'USDT', requestedAmount: '50' },
  });
  const credited = await confirmCryptoDeposit({ orderId: order.id, txHash: `0xe2e-t07-rev-${order.id}`, confirmations: 12 });
  check('② 注入写标记失败 · 充值照常入账', credited.status === 'CREDITED', credited.status);
  sA = (await readRiskEvalStates([tA.id]))[tA.id];
  check('② 计数:充值环节加一', sA?.byVerb.deposit === 1, JSON.stringify(sA));

  // ── ③ 退单冲正 ──
  const reversed = await reverseDeposit({ orderId: order.id, tenantId: tA.id, reason: 'e2e chargeback' });
  check('③ 注入写标记失败 · 退单冲正照常完成', reversed.status === 'REVERSED', reversed.status);
  sA = (await readRiskEvalStates([tA.id]))[tA.id];
  check('③ 计数:退单环节加一', sA?.byVerb.chargeback === 1, JSON.stringify(sA));

  // ── ④ 提现写入失败(真提现接口;无充值即提现命中,标记写不进去 → T06 的写入失败条数 > 0)──
  const pWd = await mkPlayer(tA, 'wd');
  const wdRes = await inRequestScope(`bs_session=${pWd.token}`, () => withdrawPOST(new Request('http://localhost/api/wallet/withdraw', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ amount: '20', network: 'ARBITRUM', toAddress: '0x' + 'b'.repeat(40) }),
  })));
  const wdBody = await wdRes.json() as { ok: boolean; error?: string; data?: { status: string; autoApproved: boolean } };
  check('④ 注入写标记失败 · 提现照常建单、留在待审核(不自动放行)', wdBody.ok && wdBody.data?.status === 'PENDING' && wdBody.data.autoApproved === false,
    JSON.stringify({ http: wdRes.status, ...wdBody }));
  sA = (await readRiskEvalStates([tA.id]))[tA.id];
  check('④ 计数:提现写入失败环节加一(每笔记一次,不按条数)', sA?.byVerb.withdrawal_write === 1, JSON.stringify(sA));
  faultRiskFlagTenants.delete(tA.id);

  // ── ⑤ 服务状况:故障租户黄并点名环节;对照租户绿(隔离)──
  const rowOf = async (t: Tenant) => (await tenantServiceHealth(t)).services.find((s) => s.key === RISK_EVAL_SERVICE_KEY);
  const rowA = await rowOf(tA);
  check('⑤ 故障租户视图:有「风控判定」一行且变黄', rowA?.status === 'warn' && rowA.name === '风控判定', JSON.stringify(rowA && { status: rowA.status, label: rowA.statusLabel }));
  for (const word of ['下注', '大额中奖', '充值', '退单', '提现写入失败']) {
    check(`⑤ 故障租户视图:说明列点名「${word}」`, !!rowA?.detail.includes(word), rowA?.detail ?? '(没有这一行)');
  }
  const rowB = await rowOf(tB);
  check('⑤ 对照租户视图:同一行是绿的,且说明里没有故障租户的环节(不串租户)', rowB?.status === 'up' && !rowB.detail.includes('×'), JSON.stringify(rowB && { status: rowB.status, detail: rowB.detail }));
  const statesB = (await readRiskEvalStates([tB.id]))[tB.id];
  check('⑤ 对照租户:计数仍是空的', statesB === null, JSON.stringify(statesB));
  const plat = await riskEvalService({ scope: 'platform', tenants: [{ id: tA.id, slug: tA.slug }, { id: tB.id, slug: tB.slug }] });
  check('⑤ 平台视图:变黄,点名故障租户、不点名对照租户', plat.status === 'warn' && plat.detail.includes(tA.slug) && !plat.detail.includes(tB.slug), plat.detail);

  // ── ⑥ 风控巡检:摘要发不出去 → 不计为已发、失败进返回值、定时任务判据变黄 ──
  // 故障租户先落一条待处理标记(否则「没东西可报」,摘要根本不发,走不到发送那一步 —— 纪律 ②⁶)
  await prisma.riskFlag.create({ data: { tenantId: tA.id, userId: pA.u.id, type: 'large_bet', severity: 'MEDIUM', detail: { note: 'e2e-t07 摘要前置' } } });
  faultOperatorNoticeTenants.add(tA.id);
  const sweep = await runRiskSweeps({ onlyTenantIds: [tA.id, tB.id] });
  faultOperatorNoticeTenants.delete(tA.id);
  check('⑥ 巡检只扫了本用例的两个租户(共享库上不给别人的运营发摘要)', sweep.tenants === 2, JSON.stringify(sweep));
  check('⑥ 摘要:只有对照租户那一份算已发,故障租户那份不计', sweep.digests === 1, JSON.stringify(sweep));
  check('⑥ 摘要失败进了返回值(逐项失败 1,首例说得出原因),租户级失败仍为 0',
    sweep.itemErrors === 1 && sweep.tenantErrors === 0 && !!sweep.firstItemError?.includes('E2E 注入'), JSON.stringify(sweep));
  const noticeB = await prisma.notification.count({ where: { tenantId: tB.id, audience: 'OPERATORS', title: '风控每日摘要' } });
  const noticeA = await prisma.notification.count({ where: { tenantId: tA.id, audience: 'OPERATORS', title: '风控每日摘要' } });
  check('⑥ 站内信:对照租户收到摘要、故障租户没有(计数与事实一致)', noticeB === 1 && noticeA === 0, `A=${noticeA} B=${noticeB}`);
  const degraded = DEGRADED_OF['risk-sweep']?.(sweep) ?? null;
  check('⑥ 定时任务那一行按判据变黄,说清是摘要没发出去', !!degraded?.includes('1 个租户的风控每日摘要没发出去'), String(degraded));

  console.log(failed ? `\n风控判定信号 E2E:${failed} 条失败\n` : '\n风控判定信号 E2E:全部通过\n');
}

runE2E(main, '风控判定信号 E2E');
