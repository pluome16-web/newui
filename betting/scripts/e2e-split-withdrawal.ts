// 拆单检测(第四条提现风控规则)的**端到端行为验证**(betting_test 专用)。
// 战役「风控与审计整改」批 5 · T52;PRD `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.3 · §4 拆单。
//
// ── 为什么非要有这条 ────────────────────────────────────────────────────────
// 判定口径(`splitWithdrawalSpec`)与登记 / 接线(`test/splitWithdrawal.test.ts`)都钉住了,而这两样加起来
// **证明不了**:玩家真的一笔一笔提现时,第 5 笔是不是真的进了人工队列、前 4 笔是不是没被误伤、
// 案件是不是只有一个、运营在提现审核页读到的原因是不是含「拆单」。这些只有走**提现接口本体**
// (建单 → 四道判定 → 合成 → 自动放行)才看得见 —— 与 `e2e-risk-detection.ts` ⑬ 同一手法:
// 在合成的请求上下文里直接调 `POST /api/wallet/withdraw` 的处理函数,跑的是接口本体不是替它重写一遍。
//
// ── 每一组都要「显出差异」(纪律 ②⁶)──────────────────────────────────────────
// 只断言「第 5 笔命中」证明不了窗口 / 状态口径:第 5 笔命中在任何把窗口拉宽、把失败单也数上的实现里同样成立。
// 所以窗口外的、失败 / 取消 / 驳回的、被额度拒绝的尝试,各自单独造一组「若被误数就会命中」的形状再看它不命中。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-split-withdrawal.ts

import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { requestAsyncStorage } from 'next/dist/client/components/request-async-storage.external';
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import { ethers } from 'ethers';
import type { Tenant, TransactionStatus } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { RISK_RULE_DEFAULTS, riskTypeLabel } from '../src/lib/risk';
import { BLOCKED_ADDRESS_PLAYER_MESSAGE, BLOCK_ATTEMPT_AUDIT_ACTION } from '../src/lib/blockedAddressSpec';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { POST as withdrawPOST } from '../src/app/api/wallet/withdraw/route';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

const CUR = 'USD';
const HOUR = 3_600_000;
const usd = (n: number) => BigInt(Math.round(n * 100));

// ── 在合成的请求上下文里调真实提现接口(手法与 e2e-risk-detection ⑬ 相同,原因见那里)──────────────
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

type Player = { id: string; username: string; token: string };
interface WdResult {
  http: number; error: string | null; status: string; autoApproved: boolean;
  reasons: string[]; txId: string | null;
}

async function main() {
  // 前置:默认值就是 PRD 定的(默认值被改了而用例照旧 = 用例在测一个不存在的世界)
  const D = RISK_RULE_DEFAULTS.splitWithdrawal;
  check('前置:拆单默认值 = 开 · 5 笔 · 24 小时(PRD §3.3)', D.enabled === true && D.minCount === 5 && D.windowHours === 24, JSON.stringify(D));

  const stamp = Date.now();
  let seq = 0;
  const mkTenant = async (tag: string, o: { risk?: unknown; maxUsd?: number; keepCooldown?: boolean } = {}): Promise<Tenant> => {
    const t = await prisma.tenant.create({
      data: {
        slug: `e2e-t52-${tag}-${stamp}`, name: `T52 拆单-${tag}`,
        config: {
          withdrawal: {
            payoutNetworks: ['ARBITRUM'], requirePaymentPassword: false, autoApprove: true, cryptoAutoApproveMaxUsd: 50,
            // 显式关掉新地址冷静期(同批 T53 起默认 24 小时:每笔都提到同一个没用过的新地址,不关的话第一笔就被冷静期拒掉,
            // 整组拆单用例测的东西就没了 —— 改夹具不改产品;写 0 在冷静期脱钩前后都表示「关闭」,与 e2e-risk-detection ⑬ 同一写法)。
            // T51b 的两组用例要让冷静期**真的生效**:传 `keepCooldown` 时不写这一键(该键未写 = 默认 24 小时,
            // 与 `e2e-withdrawal-address-cooldown` 同一构造),其余租户仍显式关掉、原有用例不受影响。
            ...(o.keepCooldown ? {} : { addressCooldownHours: 0 }),
            ...(o.maxUsd !== undefined ? { maxUsd: o.maxUsd } : {}),
          },
          ...(o.risk ? { risk: o.risk } : {}),
        },
      },
    }) as Tenant;
    trackTenant(t.id);
    return t;
  };
  /** 「干净」的玩家:入金 $2000、充过 $100、玩过 $50(不触发无充值 / 过账套现),各自独立 IP(不触发多账号)。 */
  const mkPlayer = async (t: Tenant, tag: string): Promise<Player> => {
    const n = ++seq;
    const u = await prisma.user.create({ data: { tenantId: t.id, username: `e2e-t52-${tag}-${n}-${stamp}`, passwordHash: 'x'.repeat(60) } });
    await prisma.$transaction(async (tx) => {
      const acc = await getOrCreateAccount(tx, { tenantId: t.id, type: 'USER', currency: CUR, userId: u.id });
      const ext = await getOrCreateAccount(tx, { tenantId: t.id, type: 'EXTERNAL', currency: CUR });
      await postJournal(tx, {
        tenantId: t.id, type: 'ADJUSTMENT', idempotencyKey: `e2e-t52-credit:${u.id}`,
        postings: [{ account: acc, amount: usd(2000) }, { account: ext, amount: -usd(2000) }],
      });
    });
    await prisma.depositOrder.create({
      data: { tenantId: t.id, userId: u.id, method: 'CRYPTO', channel: 'e2e', status: 'CREDITED', requestedCurrency: 'USDT', requestedAmount: '100', creditedUsdCents: usd(100), creditedAt: new Date() },
    });
    await prisma.gameRound.create({
      data: { tenantId: t.id, userId: u.id, game: 'dice', currency: CUR, betAmount: usd(50), payoutAmount: 0n, status: 'SETTLED', serverSeed: 's', serverSeedHash: 'h', clientSeed: `t52-${n}`, nonce: 1, params: {}, result: {} },
    });
    const token = crypto.randomBytes(24).toString('hex');
    await prisma.session.create({
      data: { userId: u.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 2 * HOUR),
        ip: `198.19.${Math.floor(n / 250)}.${(n % 250) + 1}`, userAgent: `e2e-t52-${n}`, lastSeenAt: new Date() },
    });
    return { id: u.id, username: u.username, token };
  };
  /** 走真实提现接口提一笔。 */
  const withdraw = async (p: Player, amountUsd: string, toAddress: string = '0x' + 'a'.repeat(40)): Promise<WdResult> => {
    const res = await inRequestScope(`bs_session=${p.token}`, () => withdrawPOST(new Request('http://localhost/api/wallet/withdraw', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: amountUsd, network: 'ARBITRUM', toAddress }),
    })));
    const body = await res.json() as { ok: boolean; error?: string; data?: { transactionId: string; status: string; autoApproved: boolean } };
    if (!body.ok || !body.data) return { http: res.status, error: body.error ?? '?', status: 'NONE', autoApproved: false, reasons: [], txId: null };
    const row = await prisma.transaction.findUnique({ where: { id: body.data.transactionId }, select: { status: true, metadata: true } });
    const meta = (row?.metadata ?? {}) as { reviewReasons?: Array<{ type?: string }> };
    return {
      http: res.status, error: null, status: row?.status ?? '?', autoApproved: body.data.autoApproved,
      reasons: (meta.reviewReasons ?? []).map((r) => r.type ?? '?'), txId: body.data.transactionId,
    };
  };
  const show = (r: WdResult) => `HTTP ${r.http}${r.error ? ` 报错=${r.error}` : ''} 状态=${r.status} 自动放行=${r.autoApproved} 原因=[${r.reasons.join(',')}]`;
  const hit = (r: WdResult) => r.reasons.includes('split_withdrawal');
  /** 造一笔已存在的历史提现(直接写行,不动账 —— 只为给窗口 / 状态口径造「若被误数就会命中」的形状)。 */
  const seedWithdrawal = (t: Tenant, p: Player, status: TransactionStatus, ageMs: number) => prisma.transaction.create({
    data: { tenantId: t.id, userId: p.id, type: 'WITHDRAWAL', status, currency: CUR, amount: usd(5), createdAt: new Date(Date.now() - ageMs) },
  });
  const openCases = (t: Tenant, p: Player) => prisma.riskFlag.findMany({
    where: { tenantId: t.id, userId: p.id, type: 'split_withdrawal', status: 'OPEN' },
    select: { severity: true, detail: true, lastHitAt: true },
  });
  const notes = (p: Player) => prisma.notification.count({
    where: { audience: 'OPERATORS', body: { contains: `用户 ${p.username} 触发「${riskTypeLabel('split_withdrawal')}」` } },
  });
  const wdCount = (t: Tenant, p: Player) => prisma.transaction.count({ where: { tenantId: t.id, userId: p.id, type: 'WITHDRAWAL' } });

  // ── ① 默认配置:前 4 笔照常自动放行,第 5 笔转人工;案件只有一个 ─────────────────────────────
  const tDefault = await mkTenant('default'); // config.risk 完全没写 —— 真实租户开箱后的样子
  {
    const p = await mkPlayer(tDefault, 'a');
    const first4: WdResult[] = [];
    for (let i = 0; i < 4; i++) first4.push(await withdraw(p, '5'));
    check('①前 4 笔($5)都自动放行(打款中),没有拆单原因 —— 前 4 笔不受影响',
      first4.every((r) => r.status === 'PROCESSING' && r.autoApproved && !hit(r)), first4.map(show).join(' | '));

    const fifth = await withdraw(p, '5');
    check('①第 5 笔(含本笔 = 24 小时内第 5 笔)转人工:待审核、不自动放行、原因是 split_withdrawal',
      fifth.status === 'PENDING' && !fifth.autoApproved && hit(fifth), show(fifth));
    check('①提现审核页读到的转人工原因文案含「拆单」(riskTypeLabel(split_withdrawal))',
      /拆单/.test(riskTypeLabel('split_withdrawal')), riskTypeLabel('split_withdrawal'));

    const c1 = await openCases(tDefault, p);
    check('①命中落了 1 个未结案件 split_withdrawal,严重度 MEDIUM', c1.length === 1 && c1[0].severity === 'MEDIUM', `案件数 ${c1.length} 严重度 ${c1[0]?.severity}`);
    const d = (c1[0]?.detail ?? {}) as Record<string, unknown>;
    check('①案件详情:count=5 · minCount=5 · windowHours=24 · 带本笔提现单号',
      d.count === 5 && d.minCount === 5 && d.windowHours === 24 && d.withdrawalId === fifth.txId, JSON.stringify(d));
    check('①命中通知了运营 1 次', (await notes(p)) === 1, String(await notes(p)));

    const sixth = await withdraw(p, '5');
    check('①第 6 笔仍转人工(不是「恰好第 5 笔才命中」)', sixth.status === 'PENDING' && hit(sixth), show(sixth));
    check('①案件累加:第 6 笔命中后仍只有 1 个未结案件、运营仍只收到 1 次通知(不刷屏)',
      (await openCases(tDefault, p)).length === 1 && (await notes(p)) === 1,
      `案件 ${(await openCases(tDefault, p)).length} 通知 ${await notes(p)}`);
  }

  // ── ② 窗口外的、失败 / 取消 / 驳回的不计(每一样都造「误数就会命中」的形状)────────────────────
  {
    const p = await mkPlayer(tDefault, 'b');
    // 表里已有 4 笔历史:2 笔 30 小时前已完成(窗口外)、1 笔失败、1 笔取消(= 被驳回)。全数上 = 4,再来 1 笔就是第 5 笔命中。
    await seedWithdrawal(tDefault, p, 'COMPLETED', 30 * HOUR);
    await seedWithdrawal(tDefault, p, 'COMPLETED', 31 * HOUR);
    await seedWithdrawal(tDefault, p, 'FAILED', 2 * HOUR);
    await seedWithdrawal(tDefault, p, 'CANCELLED', 3 * HOUR);
    const r1 = await withdraw(p, '5');
    check('②窗口外 2 笔 + 失败 1 笔 + 取消 1 笔都不计:本笔算第 1 笔,自动放行、无拆单原因(误数的话这里已是第 5 笔命中)',
      r1.status === 'PROCESSING' && r1.autoApproved && !hit(r1), show(r1));
    const more: WdResult[] = [];
    for (let i = 0; i < 3; i++) more.push(await withdraw(p, '5'));
    check('②再提 3 笔(窗口内合计第 2、3、4 笔)仍不命中', more.every((r) => r.status === 'PROCESSING' && !hit(r)), more.map(show).join(' | '));
    const fifth = await withdraw(p, '5');
    check('②窗口内第 5 笔(前面还夹着 4 笔不该计的历史)才转人工', fifth.status === 'PENDING' && hit(fifth), show(fifth));
  }

  // ── ③ 窗口可调且生效:窗口 1 小时 vs 默认 24 小时,同一批 2 小时前的历史 ───────────────────────
  {
    const tShort = await mkTenant('win1', { risk: { splitWithdrawal: { enabled: true, minCount: 5, windowHours: 1 } } });
    const ps = await mkPlayer(tShort, 'c');
    const pl = await mkPlayer(tDefault, 'c');
    for (const [t, p] of [[tShort, ps], [tDefault, pl]] as const) for (let i = 0; i < 4; i++) await seedWithdrawal(t, p, 'COMPLETED', 2 * HOUR);
    const rShort = await withdraw(ps, '5');
    const rLong = await withdraw(pl, '5');
    check('③窗口调成 1 小时:2 小时前的 4 笔不计,本笔自动放行、不命中', rShort.status === 'PROCESSING' && !hit(rShort), show(rShort));
    check('③对照:默认 24 小时窗口,同样的 4 笔 2 小时前的历史 + 本笔 = 第 5 笔,转人工', rLong.status === 'PENDING' && hit(rLong), show(rLong));
  }

  // ── ④ 阈值可调且生效:阈值 3 ─────────────────────────────────────────────────────────────────
  {
    const t3 = await mkTenant('min3', { risk: { splitWithdrawal: { enabled: true, minCount: 3, windowHours: 24 } } });
    const p = await mkPlayer(t3, 'd');
    const a = await withdraw(p, '5');
    const b = await withdraw(p, '5');
    const c = await withdraw(p, '5');
    check('④阈值调成 3:前 2 笔自动放行,第 3 笔转人工',
      a.status === 'PROCESSING' && b.status === 'PROCESSING' && !hit(a) && !hit(b) && c.status === 'PENDING' && hit(c), [a, b, c].map(show).join(' | '));
    const cs = await openCases(t3, p);
    check('④详情里带的是租户配的阈值(minCount=3)', ((cs[0]?.detail ?? {}) as Record<string, unknown>).minCount === 3, JSON.stringify(cs[0]?.detail));
  }

  // ── ⑤ 规则关着:任何笔数都不命中,而且照样「报到、报通过」—— 自动放行没有被永久关死 ────────────────
  {
    const tOff = await mkTenant('off', { risk: { splitWithdrawal: { enabled: false, minCount: 5, windowHours: 24 } } });
    const p = await mkPlayer(tOff, 'e');
    const rs: WdResult[] = [];
    for (let i = 0; i < 6; i++) rs.push(await withdraw(p, '5'));
    check('⑤enabled=false:连提 6 笔全部自动放行、没有拆单原因(规则关着仍报到并报通过,不被当成缺席)',
      rs.every((r) => r.status === 'PROCESSING' && r.autoApproved && !hit(r)), rs.map(show).join(' | '));
    check('⑤没有拆单案件', (await openCases(tOff, p)).length === 0);
  }

  // ── ⑥ 被拒的尝试不留提现单,不进拆单计数 ──────────────────────────────────────────────────────
  // 额度拒绝(单笔上限 $100)发生在建单之前:与冷静期 / 黑名单拒绝同一个形态 —— 拒绝的尝试不留提现单。
  {
    const tCap = await mkTenant('cap', { maxUsd: 100 });
    const p = await mkPlayer(tCap, 'f');
    const rejected: WdResult[] = [];
    for (let i = 0; i < 4; i++) rejected.push(await withdraw(p, '200'));
    check('⑥超单笔上限的 4 次尝试都被拒(HTTP 4xx)且没有留下任何提现单',
      rejected.every((r) => r.http >= 400 && r.txId === null) && (await wdCount(tCap, p)) === 0,
      `${rejected.map((r) => r.http).join(',')} 提现单 ${await wdCount(tCap, p)}`);
    const ok4: WdResult[] = [];
    for (let i = 0; i < 4; i++) ok4.push(await withdraw(p, '5'));
    check('⑥被拒的 4 次尝试不计入:随后成功的 4 笔都不命中(计入的话第 4 笔已是第 8 笔)',
      ok4.every((r) => r.status === 'PROCESSING' && !hit(r)), ok4.map(show).join(' | '));
    const fifth = await withdraw(p, '5');
    check('⑥成功的第 5 笔才命中', fifth.status === 'PENDING' && hit(fifth), show(fifth));
  }

  // ── ⑦ 按玩家计,不按租户计 ────────────────────────────────────────────────────────────────────
  {
    // 同一租户里另一个玩家已经提了 4 笔;本玩家提第 1 笔不受影响(查询带租户 + 玩家双重作用域,
    // 换成只带租户的话,本玩家会被别人的笔数拖进人工队列)。
    const other = await mkPlayer(tDefault, 'g1');
    const mine = await mkPlayer(tDefault, 'g2');
    for (let i = 0; i < 4; i++) await seedWithdrawal(tDefault, other, 'COMPLETED', HOUR);
    const r = await withdraw(mine, '5');
    check('⑦按玩家计:同租户别的玩家已提 4 笔,本玩家第 1 笔照常自动放行', r.status === 'PROCESSING' && !hit(r), show(r));
    const ro = await withdraw(other, '5');
    check('⑦对照:那位玩家自己的第 5 笔命中(证明上一条不是空转)', ro.status === 'PENDING' && hit(ro), show(ro));
  }

  // ── ⑧ T51b:被冷静期 / 黑名单拒绝的尝试同样不计入拆单笔数 ─────────────────────────────────────
  // ⑥ 只用「单笔上限」这一种拒绝构造了「被拒的尝试不留提现单、不计数」。冷静期(T53)与黑名单(T51)是另外两道
  // 真实的闸,拒绝发生的位置不同(闸序:单笔上限 → 黑名单 → 冷静期),各自单独证一遍:
  // 期望值写成**字面**(第 4 笔不命中 / 第 5 笔命中),不 import 产品判定函数去算。
  // 「显出差异」:每组都先被拒 2 次 —— 拒绝的尝试若被误数,随后成功的第 4 笔就已是第 6 笔而命中,这里断言它不命中。
  {
    // ⑧a 冷静期。租户**不写** addressCooldownHours(默认 24 小时生效);已认可地址 = 地址簿里绑满 25 小时的一行
    // (直接写行,不造提现单 —— 提现单会被拆单计数误数,那就把要测的东西污染了)。
    const tCool = await mkTenant('cool', { keepCooldown: true });
    const wc = ((tCool.config as Record<string, unknown>).withdrawal ?? {}) as Record<string, unknown>;
    check('⑧a前置:夹具租户的 config 里确实没有 addressCooldownHours(冷静期走默认 24 小时,这一组才测得到它)',
      !('addressCooldownHours' in wc), JSON.stringify(Object.keys(wc)));
    const p = await mkPlayer(tCool, 'h');
    const okAddr = ethers.getAddress('0x' + '1'.repeat(40));
    await prisma.withdrawalAddress.create({
      data: { tenantId: tCool.id, userId: p.id, family: 'EVM', address: okAddr, label: '手动绑定', createdAt: new Date(Date.now() - 25 * HOUR) },
    });
    const rejected = [
      await withdraw(p, '5', ethers.getAddress('0x' + '2'.repeat(40))),
      await withdraw(p, '5', ethers.getAddress('0x' + '3'.repeat(40))),
    ];
    check('⑧a向 2 个未过冷静期的新地址提现都被拒(话术带「N 月 N 日 HH:MM」开放时刻与 24 小时),且没有留下任何提现单',
      rejected.every((r) => r.http >= 400 && r.txId === null && /\d+ 月 \d+ 日 \d\d:\d\d/.test(r.error ?? '') && /24 小时/.test(r.error ?? ''))
        && (await wdCount(tCool, p)) === 0,
      `${rejected.map((r) => `${r.http}:${r.error ?? ''}`).join(' | ')} 提现单 ${await wdCount(tCool, p)}`);
    const ok4: WdResult[] = [];
    for (let i = 0; i < 4; i++) ok4.push(await withdraw(p, '5', okAddr));
    check('⑧a被冷静期拒掉的 2 次不计入:随后到已认可地址成功的 4 笔都自动放行、不命中(计入的话第 4 笔已是第 6 笔)',
      ok4.every((r) => r.status === 'PROCESSING' && r.autoApproved && !hit(r)), ok4.map(show).join(' | '));
    const fifth = await withdraw(p, '5', okAddr);
    check('⑧a成功的第 5 笔才命中(转人工、原因是拆单)', fifth.status === 'PENDING' && hit(fifth), show(fifth));
    check('⑧a最终只落了 5 张提现单(被拒的 2 次一张没留)', (await wdCount(tCool, p)) === 5, String(await wdCount(tCool, p)));
  }
  {
    // ⑧b 黑名单。冷静期显式关掉(默认的夹具租户),让被拒的原因只可能是黑名单。
    const tBlk = await mkTenant('blk');
    const blockedAddr = ethers.getAddress('0x' + '4'.repeat(40));
    await prisma.blockedWithdrawalAddress.create({
      data: { tenantId: tBlk.id, family: 'EVM', address: blockedAddr, reason: 'T51b 夹具:被盗币地址', createdById: 'e2e-t51b' },
    });
    const p = await mkPlayer(tBlk, 'i');
    const rejected = [await withdraw(p, '5', blockedAddr), await withdraw(p, '5', blockedAddr)];
    check('⑧b向黑名单地址提现的 2 次尝试都被拒(话术就是黑名单那一句),且没有留下任何提现单',
      rejected.every((r) => r.http >= 400 && r.txId === null && r.error === BLOCKED_ADDRESS_PLAYER_MESSAGE) && (await wdCount(tBlk, p)) === 0,
      `${rejected.map((r) => `${r.http}:${r.error ?? ''}`).join(' | ')} 提现单 ${await wdCount(tBlk, p)}`);
    const attempts = await prisma.auditLog.count({ where: { tenantId: tBlk.id, action: BLOCK_ATTEMPT_AUDIT_ACTION } });
    check('⑧b那 2 次拒绝都是黑名单闸拒的(各留一条被拒审计 —— 不是别的原因把它们拒了)', attempts === 2, `${attempts} 条`);
    const ok4: WdResult[] = [];
    for (let i = 0; i < 4; i++) ok4.push(await withdraw(p, '5'));
    check('⑧b被黑名单拒掉的 2 次不计入:随后到正常地址成功的 4 笔都自动放行、不命中(计入的话第 4 笔已是第 6 笔)',
      ok4.every((r) => r.status === 'PROCESSING' && r.autoApproved && !hit(r)), ok4.map(show).join(' | '));
    const fifth = await withdraw(p, '5');
    check('⑧b成功的第 5 笔才命中(转人工、原因是拆单)', fifth.status === 'PENDING' && hit(fifth), show(fifth));
    check('⑧b最终只落了 5 张提现单(被拒的 2 次一张没留)', (await wdCount(tBlk, p)) === 5, String(await wdCount(tBlk, p)));
  }

  console.log(failedCount ? `\n拆单检测 E2E:${failedCount} 条失败\n` : '\n拆单检测 E2E:全部通过\n');
}

runE2E(main, '拆单检测 E2E');
