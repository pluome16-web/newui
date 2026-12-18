// 新收款地址冷静期的**行为验证** E2E(betting_test 专用)。
// 2026-09-20,战役「风控与审计整改」T53;PRD `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.1。
//
// ── 为什么非要有这条 ──────────────────────────────────────────────────────
// 这道闸改之前**零 E2E**,而且它基本不生效(默认 0 小时 + 嵌在默认关着的白名单里)。
// 现在它默认开、硬挡、还会**往地址簿里写一行**,失败形态全都是静默的:
//   · 写那一行掉了 → 每次提现都「重新开始算 24 小时」,玩家永远提不出去,而没有任何报错;
//   · 写在提现事务里 → 后面任何回滚都把起算时刻抹掉,同上;
//   · 判定挂回白名单 → 对绝大多数租户等于不存在,而后台那一格仍写着 24。
// 单测证明的是**口径对**;这条证明的是**它接在真实那条路上**(纪律 ②⁗)。
//
// **走真实提现接口**(`api/wallet/withdraw` 的 POST 本体),不是替它重写一遍:
// 建单前的闸序、支付密码之后才预检、拒绝不留单、事务回滚 —— 这些只有走接口才看得见。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-withdrawal-address-cooldown.ts

import crypto from 'node:crypto';
import { ethers } from 'ethers';
import { AsyncLocalStorage } from 'node:async_hooks';
import { requestAsyncStorage } from 'next/dist/client/components/request-async-storage.external';
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { requestWithdrawal } from '../src/lib/withdrawals';
import { AUTO_RECORDED_ADDRESS_LABEL } from '../src/lib/withdrawalCooldownSpec';
import { formatTenantMoment } from '../src/lib/tenantTime';
import { POST as withdrawPOST } from '../src/app/api/wallet/withdraw/route';
import type { Tenant, User } from '@prisma/client';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(label: string, cond: boolean, extra = ''): void {
  if (!cond) { failed++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

const CUR = 'USD';
const HOUR = 3_600_000;
const usd = (n: number) => BigInt(Math.round(n * 100));
const slug = `wdcool-${Date.now()}`;
/**
 * 每个用例一个**全新**地址 —— 共享一个地址的话,前一条用例留下的提现单会把它变成「已认可」。
 *
 * ⚠️ 必须返回 **checksum 形态**(`ethers.getAddress`):提现路由会把玩家填的地址规范化之后
 * 才落库,夹具拿全小写的那份去查地址簿会**一行都查不到**,而那与「行根本没写」长得一模一样
 * (写这条用例时当场撞到:openAt 稳定证明行在,但 `findMany` 返回空)。
 */
let addrSeq = 0;
const newAddr = () => ethers.getAddress('0x' + (++addrSeq).toString(16).padStart(40, 'c'));

// ── 在合成的请求上下文里调**真实提现接口** ──────────────────────────────────
// 提现接口读会话走 `next/headers` 的 `cookies()`,它只在 Next 的请求上下文里可用;
// 脚本进程里那是个「永远拿不到」的占位实现,所以这里给它接一个真的 AsyncLocalStorage。
// 依赖 Next 内部路径:升级挪了文件时这里**当场红**(找不到模块),不会静默。
// 写法与 `e2e-risk-detection.ts` 同源,别各写各的。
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

interface WdResult { http: number; ok: boolean; error: string | null; transactionId: string | null }

async function withdrawViaApi(token: string, toAddress: string, amountUsd = '10'): Promise<WdResult> {
  const res = await inRequestScope(`bs_session=${token}`, () => withdrawPOST(new Request('http://localhost/api/wallet/withdraw', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ amount: amountUsd, network: 'ARBITRUM', toAddress }),
  })));
  const body = await res.json() as { ok: boolean; error?: string; data?: { transactionId: string } };
  return { http: res.status, ok: body.ok, error: body.ok ? null : (body.error ?? '?'), transactionId: body.data?.transactionId ?? null };
}

/**
 * 建一个租户。**`withdrawal` 里刻意不写 `addressCooldownHours`** 时,验的就是
 * 「该键未写的租户默认 24 小时也生效」—— 这正是这一批默认值变更的核心
 * (按「该键未写」构造租户断言,**不去数库里有几家这样的租户**)。
 */
async function mkTenant(tag: string, withdrawal: Record<string, unknown>): Promise<Tenant> {
  const t = await prisma.tenant.create({
    data: {
      slug: `${slug}-${tag}`, name: `新地址冷静期-${tag}`,
      config: {
        timezoneOffsetMin: 480,
        withdrawal: {
          payoutNetworks: ['ARBITRUM'], requirePaymentPassword: false,
          // 自动放行关掉:这条 E2E 判的是「建不建得出单」,不是「放不放行」。
          autoApprove: false, cryptoAutoApproveMaxUsd: 0,
          ...withdrawal,
        },
      },
    },
  }) as Tenant;
  trackTenant(t.id);
  return t;
}

let userSeq = 0;
async function mkPlayer(t: Tenant, tag: string, balanceUsd: number): Promise<{ u: User; token: string }> {
  const n = ++userSeq;
  const u = await prisma.user.create({
    data: { tenantId: t.id, username: `${slug}-${tag}-${n}`, passwordHash: 'x'.repeat(60) },
  });
  if (balanceUsd > 0) {
    await prisma.$transaction(async (tx) => {
      const acc = await getOrCreateAccount(tx, { tenantId: t.id, type: 'USER', currency: CUR, userId: u.id });
      const ext = await getOrCreateAccount(tx, { tenantId: t.id, type: 'EXTERNAL', currency: CUR });
      await postJournal(tx, {
        tenantId: t.id, type: 'ADJUSTMENT', idempotencyKey: `${slug}-credit:${u.id}`,
        postings: [{ account: acc, amount: usd(balanceUsd) }, { account: ext, amount: -usd(balanceUsd) }],
      });
    });
  }
  const token = crypto.randomBytes(24).toString('hex');
  await prisma.session.create({
    data: {
      userId: u.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
      expiresAt: new Date(Date.now() + HOUR), ip: `198.18.9.${n % 250 + 1}`, userAgent: `e2e-wdcool-${n}`, lastSeenAt: new Date(),
    },
  });
  return { u, token };
}

const bookRows = (t: Tenant, u: User, address: string) => prisma.withdrawalAddress.findMany({
  where: { tenantId: t.id, userId: u.id, address },
  select: { id: true, label: true, createdAt: true },
});
const wdCount = (t: Tenant, u: User) => prisma.transaction.count({ where: { tenantId: t.id, userId: u.id, type: 'WITHDRAWAL' } });
/** 把地址簿那一行的起算时刻往前推,模拟「过了冷静期」—— 不改产品,只改夹具里的时间。 */
const backdate = (id: string, hours: number) => prisma.withdrawalAddress.update({
  where: { id }, data: { createdAt: new Date(Date.now() - hours * HOUR) },
});

/** 拒绝话术里那个「具体开放时刻」(`X 月 Y 日 HH:MM`)。取不到返回 null。 */
const momentIn = (msg: string | null): string | null => (msg?.match(/\d+ 月 \d+ 日 \d\d:\d\d/) ?? [null])[0];

async function main(): Promise<void> {
  // ── 前置断言:默认值真的是 24,而且夹具租户真的**没写**这个键 ──────────────
  // 夹具不足时整条维度会空转而全绿(纪律「前置断言 = 夹具足够」)。
  const tDefault = await mkTenant('default', {});
  {
    const w = ((tDefault.config as Record<string, unknown>).withdrawal ?? {}) as Record<string, unknown>;
    check('前置:夹具租户的 config 里确实没有 addressCooldownHours(默认值这一档才有意义)',
      !('addressCooldownHours' in w), JSON.stringify(Object.keys(w)));
  }

  // ── ① 白名单关 · 该键未写的租户:第一次提到新地址被拒,同时自动记入地址簿 ──
  const A = await mkPlayer(tDefault, 'a', 500);
  const addrA = newAddr();
  let openAt1: string | null = null;
  {
    const r = await withdrawViaApi(A.token, addrA);
    openAt1 = momentIn(r.error);
    check('① 白名单**关**、该键未写 → 第一次提到新地址被拒(默认 24 小时生效)', !r.ok, `HTTP ${r.http} ${r.error ?? ''}`);
    check('① 拒绝话术带**具体开放时刻**,不是「N 小时后」这种相对说法', !!openAt1, r.error ?? '');
    check('① 话术说得出等多久', /24 小时/.test(r.error ?? ''), r.error ?? '');
    const rows = await bookRows(tDefault, A.u, addrA);
    check('① 被拒的同时,这个地址被**自动记入地址簿**(承接「第一次提到它那一刻」)',
      rows.length === 1 && rows[0].label === AUTO_RECORDED_ADDRESS_LABEL, JSON.stringify(rows.map((x) => x.label)));
    check('① 被拒的尝试**不留提现单**(不进日限额、不冻钱)', (await wdCount(tDefault, A.u)) === 0);
  }
  {
    const r2 = await withdrawViaApi(A.token, addrA);
    const openAt2 = momentIn(r2.error);
    check('① 同一玩家立刻再提 → 仍拒,开放时刻不变', !r2.ok && !!openAt2 && openAt2 === openAt1, `第一次=${openAt1} 第二次=${openAt2}`);
    const rows = await bookRows(tDefault, A.u, addrA);
    check('① 重复提交同一新地址,地址簿仍然只有一行(唯一键幂等)', rows.length === 1, `${rows.length} 行`);
  }
  // ⚠️ **这一条是 PRD §8 点名要证的那一条:先写后拒。**
  //
  // 上一条(两次提现开放时刻相同)**不够**:话术里的时刻只精确到分钟,两次请求相隔几秒,
  // 就算第二次重新按「现在 + 24 小时」算,分钟也多半一样 —— 那条断言证明不了行写下去了
  // (纪律 ②⁶:走到了那一行,不等于这个初始状态能显出差异)。
  // 所以先把那一行**往前推 23 小时**再提:开放时刻必须落在「一小时后」,而不是「24 小时后」。
  // 拆掉写地址簿那一步之后,第二次仍被当成全新地址 → 时刻差 23 小时,一眼就不一样。
  let ackAddrRowId = '';
  {
    const row0 = (await bookRows(tDefault, A.u, addrA))[0];
    if (!row0) {
      // **不许因为「没有那一行」就崩掉整条脚本** —— 那正是这条用例要抓的形态,
      // 崩掉的话这一条永远不会以「红」的形式出现,而红的文案才是排错的入口(纪律 ②ᵉ)。
      check('① **先写后拒**:第二次提现要按地址簿那一行算开放时刻', false,
        '地址簿里根本没有那一行 —— 「先写地址簿再拒」那一步没了,每次提现都会重新开始算 24 小时');
    } else {
      ackAddrRowId = row0.id;
      await backdate(ackAddrRowId, 23);
      const row = (await bookRows(tDefault, A.u, addrA))[0];
      // 时刻的**写法**走服务端同一个函数(`formatTenantMoment`),这条用例只钉「喂进去的是哪个 Date」——
      // 手抄一份格式化算法只会在格式改动那天红在一条正确的代码上。
      const want = formatTenantMoment(new Date(row.createdAt.getTime() + 24 * HOUR), 480);
      const notWant = formatTenantMoment(new Date(Date.now() + 24 * HOUR), 480);
      const r3 = await withdrawViaApi(A.token, addrA);
      check('① 前置:两种算法真的算得出不同的时刻(否则下一条恒绿)', want !== notWant, `${want} vs ${notWant}`);
      check('① **先写后拒**:把那一行推前 23 小时后再提 → 开放时刻按**那一行的 createdAt** 算(约一小时后),不是「现在 + 24 小时」',
        !r3.ok && momentIn(r3.error) === want, `期望=${want} 实际=${momentIn(r3.error)} 原文=${r3.error ?? ''}`);
    }
  }
  // 过了冷静期 → 放行,提现单建成
  if (ackAddrRowId) {
    await backdate(ackAddrRowId, 25);
    const r = await withdrawViaApi(A.token, addrA);
    check('① 过了 24 小时 → 放行,且提现单真的建出来了', r.ok && !!r.transactionId, `HTTP ${r.http} ${r.error ?? ''}`);
    check('① 放行之后库里有且只有一张提现单', (await wdCount(tDefault, A.u)) === 1);
  }
  // 已认可:把地址簿那一行**删掉**再提 —— 仍然放行,证明判据是「提过它」而不是「绑得够久」
  if (ackAddrRowId) {
    await prisma.withdrawalAddress.delete({ where: { id: ackAddrRowId } });
    const r = await withdrawViaApi(A.token, addrA);
    check('① 已经提成功过的地址:**删掉地址簿那一行再提仍然放行**(判据是「用过它」,不是「绑得够久」)',
      r.ok, `HTTP ${r.http} ${r.error ?? ''}`);
    const rows = await bookRows(tDefault, A.u, addrA);
    check('① 已认可的地址不会被再次自动记入(不该有多余的行)', rows.length === 0, `${rows.length} 行`);
  }

  // ── ② 并发提交同一个新地址:全被拒,而地址簿只多一行 ───────────────────────
  {
    const B = await mkPlayer(tDefault, 'b', 500);
    const addrB = newAddr();
    const results = await Promise.all(Array.from({ length: 5 }, () => withdrawViaApi(B.token, addrB)));
    check('② 并发 5 笔提到同一个新地址:全部被拒', results.every((r) => !r.ok),
      results.map((r) => `${r.http}${r.ok ? '(放行了)' : ''}`).join(' '));
    const rows = await bookRows(tDefault, B.u, addrB);
    check('② 并发之下地址簿**只有一行**(幂等靠唯一键,不是靠没撞上)', rows.length === 1, `${rows.length} 行`);
    check('② 并发被拒也不留提现单', (await wdCount(tDefault, B.u)) === 0);
  }

  // ── ③ 租户**显式写 0**:整条关闭 ──────────────────────────────────────────
  {
    const tOff = await mkTenant('off', { addressCooldownHours: 0 });
    const C = await mkPlayer(tOff, 'c', 500);
    const addrC = newAddr();
    const r = await withdrawViaApi(C.token, addrC);
    check('③ 显式配 0 的租户:第一次提到新地址直接放行(与「该键未写」完全相反的一档)',
      r.ok && !!r.transactionId, `HTTP ${r.http} ${r.error ?? ''}`);
    check('③ 关闭时不许往地址簿里塞自动记入的行', (await bookRows(tOff, C.u, addrC)).length === 0);
  }

  // ── ④ 白名单**开**:成员资格那句话**逐字不变**,已绑定的地址照样要过冷静期 ──
  {
    const tWl = await mkTenant('wl', { whitelistOnly: true });
    const D = await mkPlayer(tWl, 'd', 500);
    const addrD = newAddr();
    const r0 = await withdrawViaApi(D.token, addrD);
    // 这一条钉的是 PRD 自审抓到的坑:`assertWithdrawableTo` 在全仓只有路由那一个调用点,
    // 照「冷静期搬走了所以删调用」做,白名单整条消失而 typecheck 与单测都不会红。
    check('④ 白名单**开** · 未绑定 → 「请先绑定」那句话与改前**逐字一致**',
      !r0.ok && r0.error === '该地址不在你的提现白名单中,请先在地址簿绑定', r0.error ?? '');
    check('④ 白名单拒绝也不留提现单', (await wdCount(tWl, D.u)) === 0);

    const bound = await prisma.withdrawalAddress.create({
      data: { tenantId: tWl.id, userId: D.u.id, family: 'EVM', address: addrD, label: '手动绑定' },
      select: { id: true },
    });
    const r1 = await withdrawViaApi(D.token, addrD);
    check('④ 白名单开 · **手动绑定**的新地址同样要等冷静期(脱钩之后两端一视同仁)',
      !r1.ok && !!momentIn(r1.error), r1.error ?? '');

    await backdate(bound.id, 25);
    const r2 = await withdrawViaApi(D.token, addrD);
    check('④ 白名单开 · 绑够 24 小时后放行', r2.ok && !!r2.transactionId, `HTTP ${r2.http} ${r2.error ?? ''}`);
  }

  // ── ⑤ 起算时刻必须熬过提现事务的回滚 ─────────────────────────────────────
  // (a) 真实路由:预检写了行 → 事务内因余额不足整体回滚 → 那一行仍在、`createdAt` 不变。
  {
    const E = await mkPlayer(tDefault, 'e', 0); // 余额 0
    const addrE = newAddr();
    const r0 = await withdrawViaApi(E.token, addrE);
    check('⑤a 余额不足的玩家也会先被冷静期挡下(闸序:冷静期在建单之前)', !r0.ok, r0.error ?? '');
    const rows0 = await bookRows(tDefault, E.u, addrE);
    check('⑤a 那一行已经写下去了', rows0.length === 1, `${rows0.length} 行`);
    await backdate(rows0[0].id, 25);
    const createdBefore = (await bookRows(tDefault, E.u, addrE))[0].createdAt.getTime();
    const r1 = await withdrawViaApi(E.token, addrE);
    check('⑤a 过了冷静期但余额不足 → 提现失败(事务整体回滚)', !r1.ok && /余额不足/.test(r1.error ?? ''), r1.error ?? '');
    const rows1 = await bookRows(tDefault, E.u, addrE);
    check('⑤a 回滚之后地址簿那一行**仍在、起算时刻一毫秒没变**(它写在事务外)',
      rows1.length === 1 && rows1[0].createdAt.getTime() === createdBefore,
      `${rows1.length} 行 / ${rows1[0]?.createdAt.toISOString()} vs ${new Date(createdBefore).toISOString()}`);
  }
  // (b) 直调 `requestWithdrawal`(带 tenant):**事务内那次只读,一行都不许写**。
  // 这是「事务内也去写行」这个改法唯一能被抓住的地方 —— 那次写会绕过回滚留下一行,
  // 而屏幕上与正确实现一模一样(都是被拒)。
  {
    const F = await mkPlayer(tDefault, 'f', 500);
    const addrF = newAddr();
    let msg: string | null = null;
    try {
      await requestWithdrawal({
        tenantId: tDefault.id, userId: F.u.id, usdAmount: usd(10),
        payoutCurrency: 'USDT', payoutAmount: '10', rate: 1,
        network: 'ARBITRUM', toAddress: addrF,
        payoutTokenContract: '0x' + 'b'.repeat(40), payoutTokenDecimals: 6,
        tenant: tDefault,
      });
    } catch (e) { msg = e instanceof Error ? e.message : String(e); }
    check('⑤b 直调建单入口(带 tenant)提到新地址:被事务内那次冷静期复检挡住', !!msg && !!momentIn(msg), msg ?? '没被挡住');
    check('⑤b **事务内那次一行地址簿都不许写**(写地址只许发生在路由预检那一次)',
      (await bookRows(tDefault, F.u, addrF)).length === 0,
      `${(await bookRows(tDefault, F.u, addrF)).length} 行`);
    check('⑤b 被挡下也不留提现单', (await wdCount(tDefault, F.u)) === 0);
  }

  console.log(failed ? `\n新地址冷静期 E2E:${failed} 条失败\n` : '\n新地址冷静期 E2E:全部通过\n');
}

runE2E(main, '新地址冷静期 E2E');
