// 收款地址黑名单的**行为验证** E2E(betting_test 专用)。
// 2026-09-21,战役「风控与审计整改」T51;PRD `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.2。
//
// ── 为什么非要有这条 ──────────────────────────────────────────────────────
// 黑名单的失败形态全是**静默**的:
//   · 闸没接进提现那条路 → 运营在后台看着地址躺在列表里,玩家照样提得出去,零报错;
//   · 写入与比对各归一化一遍 → 玩家换个大小写就绕过去;
//   · 查询漏了租户条件 → 一家租户拉黑的地址,把别家租户的玩家也拦了(或反过来);
//   · 闸排到冷静期后面 → 玩家先被告知「等 24 小时」,而等完了仍然提不了;
//   · 被拦的尝试没留痕 → 运营查不到「谁试图提到黑名单地址」。
// 单测证明的是**口径对**;这条证明的是**它接在真实那几条路上**(纪律 ②⁗)——
// 提现接口 · 地址簿绑定接口 · 后台增删接口,全走真实路由处理函数,不是替它们重写一遍。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-withdrawal-address-block.ts

import crypto from 'node:crypto';
import { ethers } from 'ethers';
import { AsyncLocalStorage } from 'node:async_hooks';
import { requestAsyncStorage } from 'next/dist/client/components/request-async-storage.external';
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { assertWithdrawalLimits, WithdrawalError } from '../src/lib/withdrawals';
import { findBlockedAddress } from '../src/lib/blockedWithdrawalAddresses';
import {
  BLOCKED_ADDRESS_PLAYER_MESSAGE, BLOCK_ATTEMPT_AUDIT_ACTION, BLOCK_AUDIT_ACTION,
} from '../src/lib/blockedAddressSpec';
import { POST as withdrawPOST } from '../src/app/api/wallet/withdraw/route';
import { POST as addressPOST } from '../src/app/api/wallet/addresses/route';
import {
  GET as blockGET, POST as blockPOST, DELETE as blockDELETE,
} from '../src/app/api/admin/withdrawal-rules/blocked-addresses/route';
import type { Tenant, User } from '@prisma/client';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant, onCleanup } from './e2eCleanup';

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
const slug = `wdblk-${Date.now()}`;
const TRON_ADDR = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';

/** 每个用例一个**全新**地址(checksum 形态)—— 共用的话前一条用例留下的提现单 / 地址簿行会串味。 */
let addrSeq = 0;
const newAddr = () => ethers.getAddress('0x' + (++addrSeq).toString(16).padStart(40, 'd'));

// ── 在合成的请求上下文里调**真实路由** ──────────────────────────────────────
// 与 `e2e-withdrawal-address-cooldown.ts` 同一手法(那边写了为什么):路由读会话走
// `next/headers` 的 `cookies()`,脚本进程里它是占位实现,所以给它接一个真的 AsyncLocalStorage。
// 依赖 Next 内部路径:升级挪了文件时这里**当场红**(找不到模块),不会静默。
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

interface Res { http: number; ok: boolean; error: string | null; data: Record<string, unknown> | null }
async function call(cookie: string, run: () => Promise<Response>): Promise<Res> {
  const res = await inRequestScope(cookie, run);
  const body = await res.json() as { ok: boolean; error?: string; data?: Record<string, unknown> };
  return { http: res.status, ok: body.ok, error: body.ok ? null : (body.error ?? '?'), data: body.data ?? null };
}
const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const withdraw = (token: string, toAddress: string) =>
  call(`bs_session=${token}`, () => withdrawPOST(new Request('http://localhost/api/wallet/withdraw', json({ amount: '10', network: 'ARBITRUM', toAddress }))));
const bind = (token: string, family: string, address: string) =>
  call(`bs_session=${token}`, () => addressPOST(new Request('http://localhost/api/wallet/addresses', json({ family, address }))));
const adminAdd = (token: string, body: Record<string, unknown>) =>
  call(`bs_admin_session=${token}`, () => blockPOST(new Request('http://localhost/api/admin/withdrawal-rules/blocked-addresses', json(body))));
const adminList = (token: string) =>
  call(`bs_admin_session=${token}`, () => blockGET());
const adminRemove = (token: string, id: string) =>
  call(`bs_admin_session=${token}`, () => blockDELETE(new Request(`http://localhost/api/admin/withdrawal-rules/blocked-addresses?id=${encodeURIComponent(id)}`, { method: 'DELETE' })));

async function mkTenant(tag: string, withdrawal: Record<string, unknown>): Promise<Tenant> {
  const t = await prisma.tenant.create({
    data: {
      slug: `${slug}-${tag}`, name: `收款地址黑名单-${tag}`,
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
      expiresAt: new Date(Date.now() + HOUR), ip: `198.18.8.${n % 250 + 1}`, userAgent: `e2e-wdblk-${n}`, lastSeenAt: new Date(),
    },
  });
  return { u, token };
}

/** 后台操作员 + 会话(程序化签发,与既有后台 E2E 同一手法):`perms` 空 = 没有任何权限;`tenantId` null = 平台操作员。 */
let opSeq = 0;
async function mkOperator(tenantId: string | null, perms: string[], isSuper = false): Promise<{ id: string; email: string; token: string }> {
  const n = ++opSeq;
  const stamp = `${Date.now()}-${n}`;
  const role = tenantId
    ? await prisma.adminRole.create({ data: { tenantId, name: `wdblk-${stamp}`, permissions: perms } })
    : null;
  const op = await prisma.operator.create({
    data: {
      tenantId, email: `wdblk-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `wdblk ${n}`,
      roleId: role?.id ?? null, isSuper,
    },
  });
  const token = crypto.randomBytes(24).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + HOUR) },
  });
  if (!tenantId) {
    // 平台操作员不属于任何租户,租户清理够不着它 —— 自己删(会话先于操作员)。
    onCleanup(`平台操作员 ${op.email}`, async () => {
      await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
      await prisma.operator.deleteMany({ where: { id: op.id } });
    });
  }
  return { id: op.id, email: op.email, token };
}

const rows = (t: Tenant) => prisma.blockedWithdrawalAddress.findMany({ where: { tenantId: t.id }, select: { id: true, family: true, address: true, reason: true, createdById: true } });
const wdCount = (t: Tenant, u: User) => prisma.transaction.count({ where: { tenantId: t.id, userId: u.id, type: 'WITHDRAWAL' } });
const bookRows = (t: Tenant, u: User, address: string) => prisma.withdrawalAddress.findMany({ where: { tenantId: t.id, userId: u.id, address }, select: { id: true } });
const audits = (t: Tenant, action: string) => prisma.auditLog.findMany({ where: { tenantId: t.id, action }, orderBy: { createdAt: 'asc' }, select: { actorLabel: true, targetId: true, metadata: true } });
const riskFlagCount = (t: Tenant, u: User) => prisma.riskFlag.count({ where: { tenantId: t.id, userId: u.id } });

async function main(): Promise<void> {
  // 后台接口在「平台后台域名」已配置时会做域名分离(`adminHost.operatorMatchesContext`),
  // 而进程内直调路由处理函数没有 Host 头 —— 所有操作员会话都被判成「未知主机」而 401。
  // 本机 `.env` 里配着这个值:Prisma 客户端在实例化时会顺手把主树 `.env` 读进 `process.env`,
  // 所以**光是不传它不够**,要在这里显式清空。这条 E2E 判的是黑名单增删,不是域名分离
  // (域名分离另有自己的守卫);清空只影响本进程。
  process.env.PLATFORM_ADMIN_HOST = '';

  // ── 前置断言:夹具足够 ────────────────────────────────────────────────────
  {
    const { detectAddressFamily } = await import('../src/lib/blockedAddressSpec');
    check('前置:测试用的 Tron 地址格式合法(否则「自动识别 Tron」那条会红在夹具上)', detectAddressFamily(TRON_ADDR) === 'TRON', TRON_ADDR);
  }

  // 租户 A:冷静期**用默认**(该键未写 = 24 小时)—— 验「既在黑名单又是全新地址」的闸序
  // 租户 B:冷静期关掉 —— 验一条龙(拦提现 · 拦绑定 · 移除后恢复),不被冷静期的话术搅在一起
  // 租户 C:另一家,冷静期同样关 —— 验「别的租户的黑名单不影响本租户」
  const tA = await mkTenant('a-default-cooldown', {});
  const tB = await mkTenant('b-cooldown-off', { addressCooldownHours: 0 });
  const tC = await mkTenant('c-other', { addressCooldownHours: 0 });
  const opB = await mkOperator(tB.id, ['settings.manage']);
  const opBNoPerm = await mkOperator(tB.id, ['users.view']);
  const opC = await mkOperator(tC.id, ['settings.manage']);
  const opA = await mkOperator(tA.id, ['settings.manage']);
  const opPlatform = await mkOperator(null, [], true);
  const P = await mkPlayer(tB, 'p', 500);
  const PC = await mkPlayer(tC, 'pc', 500);
  const PA = await mkPlayer(tA, 'pa', 500);

  // ── ① 后台添加:原因必填 · 网络识别 · 重复不报 500 · 留痕 ─────────────────
  const target = newAddr();               // checksum 形态
  const targetLower = target.toLowerCase();
  const targetUpper = '0x' + target.slice(2).toUpperCase();
  {
    const noReason = await adminAdd(opB.token, { address: targetLower });
    check('① 添加不带原因 → 被拒', !noReason.ok && noReason.http === 400, `HTTP ${noReason.http} ${noReason.error ?? ''}`);
    const blank = await adminAdd(opB.token, { address: targetLower, reason: '   \n  ' });
    check('① 原因是纯空白 → 同样被拒(服务端判,不是只在前端拦)', !blank.ok && /原因/.test(blank.error ?? ''), `HTTP ${blank.http} ${blank.error ?? ''}`);
    check('① 被拒的添加一行都没写进去', (await rows(tB)).length === 0, `${(await rows(tB)).length} 行`);

    const added = await adminAdd(opB.token, { address: targetLower, reason: '  被盗币地址,案件 #1  ' });
    check('① 带原因(地址写成全小写)→ 添加成功', added.ok, `HTTP ${added.http} ${added.error ?? ''}`);
    const r = await rows(tB);
    check('① 落库的是**规范化之后的 checksum 形态**(不是玩家 / 运营敲进去的样子)', r.length === 1 && r[0].address === target, JSON.stringify(r.map((x) => x.address)));
    check('① 网络由地址格式识别为 EVM(没让运营手选)', r[0]?.family === 'EVM');
    check('① 原因去掉了首尾空白后存下', r[0]?.reason === '被盗币地址,案件 #1', r[0]?.reason);
    check('① 记了加黑名单的操作员 id', r[0]?.createdById === opB.id);

    const dup = await adminAdd(opB.token, { address: targetUpper, reason: '重复添加' });
    check('① 重复添加(换成全大写十六进制)→ 提示「已在黑名单」,不是 500', !dup.ok && dup.http === 400 && /已在黑名单/.test(dup.error ?? ''), `HTTP ${dup.http} ${dup.error ?? ''}`);
    check('① 重复添加不产生第二行', (await rows(tB)).length === 1, `${(await rows(tB)).length} 行`);

    const tron = await adminAdd(opB.token, { address: TRON_ADDR, reason: 'Tron 地址自动识别' });
    check('① Tron 地址不选网络也能识别', tron.ok && (await rows(tB)).some((x) => x.family === 'TRON' && x.address === TRON_ADDR), tron.error ?? '');

    const unknown = await adminAdd(opB.token, { address: 'not-an-address', reason: '识别不了' });
    check('① 识别不了的地址 → 要求手选网络(不是 500)', !unknown.ok && unknown.http === 400 && /手动选择网络/.test(unknown.error ?? ''), `HTTP ${unknown.http} ${unknown.error ?? ''}`);
    const wrongFam = await adminAdd(opB.token, { address: 'not-an-address', reason: '手选了也不对', family: 'EVM' });
    check('① 手选了网络但地址格式仍不对 → 拒绝并说清', !wrongFam.ok && /无效的 EVM 地址/.test(wrongFam.error ?? ''), wrongFam.error ?? '');
    check('① 上面两条被拒的也没落库', (await rows(tB)).length === 2, `${(await rows(tB)).length} 行`);

    const addAudits = await audits(tB, BLOCK_AUDIT_ACTION.add);
    check('① 添加留了审计 `withdrawal.address_block.add`(两次成功添加各一条,重复与被拒的不留)', addAudits.length === 2, `${addAudits.length} 条`);
    const meta = addAudits.map((a) => a.metadata as Record<string, unknown>).find((m) => m.address === target);
    check('① 审计里带着地址 · 原因 · 操作人',
      !!meta && meta.reason === '被盗币地址,案件 #1' && meta.operatorId === opB.id && meta.operator === opB.email, JSON.stringify(meta));

    const list = await adminList(opB.token);
    const items = ((list.data?.items ?? []) as { address: string; createdByLabel: string | null }[]);
    check('① 列表读得回来,并带着「谁加的」(操作员邮箱)', list.ok && items.length === 2 && items.every((i) => i.createdByLabel === opB.email), JSON.stringify(items.map((i) => i.createdByLabel)));
  }

  // ── ② 提现闸:命中被拒(大小写 / 空白变体都认得)· 话术不透露 · 留审计 · 不留提现单 ──
  {
    const flagsBefore = await riskFlagCount(tB, P.u);
    const attemptsBefore = (await audits(tB, BLOCK_ATTEMPT_AUDIT_ACTION)).length;
    const variants: [string, string][] = [['checksum 原样', target], ['全小写', targetLower], ['全大写十六进制', targetUpper], ['首尾带空白', `  ${targetLower}  `]];
    for (const [name, v] of variants) {
      const r = await withdraw(P.token, v);
      check(`② 提现到黑名单地址(${name})→ 被拒,话术一字不差`, !r.ok && r.error === BLOCKED_ADDRESS_PLAYER_MESSAGE, `HTTP ${r.http} ${r.error ?? ''}`);
      check(`② (${name})话术不含「黑名单」三个字`, !/黑名单/.test(r.error ?? ''), r.error ?? '');
    }
    check('② 话术只说入口名字「在线客服」,不指方位、不写 markdown 记号',
      /在线客服/.test(BLOCKED_ADDRESS_PLAYER_MESSAGE) && !/右下角|左上角|右上角|左下角|上方|下方|\*\*|`/.test(BLOCKED_ADDRESS_PLAYER_MESSAGE));
    check('② 被拦的尝试不留提现单(不冻钱、不进日限额)', (await wdCount(tB, P.u)) === 0);

    const attempts = await audits(tB, BLOCK_ATTEMPT_AUDIT_ACTION);
    check('② 每次被拦的尝试各留一条被拒审计 `withdrawal.address_block.rejected`', attempts.length - attemptsBefore === variants.length, `${attempts.length - attemptsBefore} 条`);
    const am = attempts[attempts.length - 1]?.metadata as Record<string, unknown> | undefined;
    check('② 被拒审计带着玩家 id 与地址(运营查得到「谁试图提到黑名单地址」)',
      !!am && am.userId === P.u.id && am.address === target, JSON.stringify(am));
    check('② 被拒审计的操作者显示为玩家用户名', attempts[attempts.length - 1]?.actorLabel === P.u.username, attempts[attempts.length - 1]?.actorLabel ?? '');
    check('② **不落风控标记**(PO 选:只拒绝并写审计)', (await riskFlagCount(tB, P.u)) === flagsBefore, `${flagsBefore} → ${await riskFlagCount(tB, P.u)}`);

    // 成对的「未命中放行」:同一个玩家、同一条路,换一个没拉黑的地址 → 建得出单
    const ok = await withdraw(P.token, newAddr());
    check('② 对照:同一玩家提到**没拉黑**的地址 → 放行,提现单建成', ok.ok && !!ok.data?.transactionId, `HTTP ${ok.http} ${ok.error ?? ''}`);

    // 直调闸(不经路由的规范化)—— 「比对侧自己也认得大小写」的证明:
    // 路由会先把地址规范化再交给闸,所以经路由看不出比对侧有没有归一化;这里直接喂原始写法。
    for (const [name, v] of [['全小写', targetLower], ['首尾带空白', `  ${targetLower}\t`]] as const) {
      let msg: string | null = null;
      try { await assertWithdrawalLimits({ tenant: tB, userId: P.u.id, amountCents: usd(10), family: 'EVM', address: v }); }
      catch (e) { msg = e instanceof WithdrawalError ? e.message : `非业务错:${String(e)}`; }
      check(`② 直调提现闸喂**没规范化**的地址(${name})→ 仍被拦(比对侧与写入侧同一个归一化)`, msg === BLOCKED_ADDRESS_PLAYER_MESSAGE, msg ?? '没被拦');
    }
    check('② 直调 `findBlockedAddress` 喂大小写不同的写法都命中,喂别的地址不命中',
      !!(await findBlockedAddress({ tenantId: tB.id, family: 'EVM', address: targetLower }))
      && !!(await findBlockedAddress({ tenantId: tB.id, family: 'EVM', address: targetUpper }))
      && !(await findBlockedAddress({ tenantId: tB.id, family: 'EVM', address: newAddr() })));
    check('② 同一个地址串在**另一条链族**下不算命中(family 是键的一部分)',
      !(await findBlockedAddress({ tenantId: tB.id, family: 'TRON', address: targetLower })));
  }

  // ── ③ 绑定门:同一个地址绑不进地址簿 ──────────────────────────────────────
  {
    const r = await bind(P.token, 'EVM', targetLower);
    check('③ 绑定黑名单地址(写成全小写)→ 被拒,话术与提现闸同一句', !r.ok && r.error === BLOCKED_ADDRESS_PLAYER_MESSAGE, `HTTP ${r.http} ${r.error ?? ''}`);
    check('③ 被拒的绑定没在地址簿里留行', (await bookRows(tB, P.u, target)).length === 0);
    const okAddr = newAddr();
    const ok = await bind(P.token, 'EVM', okAddr);
    check('③ 对照:绑定没拉黑的地址 → 成功', ok.ok, `HTTP ${ok.http} ${ok.error ?? ''}`);
    const tr = await bind(P.token, 'TRON', TRON_ADDR);
    check('③ 绑定被拉黑的 Tron 地址 → 同样被拒', !tr.ok && tr.error === BLOCKED_ADDRESS_PLAYER_MESSAGE, `HTTP ${tr.http} ${tr.error ?? ''}`);
  }

  // ── ④ 别的租户的黑名单不影响本租户 ───────────────────────────────────────
  {
    const w = await withdraw(PC.token, target);
    check('④ 租户 C 的玩家提到租户 B 拉黑的地址 → 放行(黑名单每租户各一份)', w.ok && !!w.data?.transactionId, `HTTP ${w.http} ${w.error ?? ''}`);
    const b = await bind(PC.token, 'EVM', target);
    check('④ 租户 C 的玩家绑定租户 B 拉黑的地址 → 成功', b.ok, `HTTP ${b.http} ${b.error ?? ''}`);
    const listC = await adminList(opC.token);
    check('④ 租户 C 的后台列表里看不到租户 B 的行', listC.ok && ((listC.data?.items ?? []) as unknown[]).length === 0);
    const bRow = (await rows(tB)).find((x) => x.address === target)!;
    const cross = await adminRemove(opC.token, bRow.id);
    check('④ 租户 C 的操作员拿租户 B 的行 id 去移除 → 被拒', !cross.ok, `HTTP ${cross.http} ${cross.error ?? ''}`);
    check('④ 而且租户 B 的那一行还在(没被跨租户删掉)', (await rows(tB)).some((x) => x.id === bRow.id));
    check('④ 租户 C 的黑名单表仍是空的(B 的添加没有写到 C)', (await rows(tC)).length === 0);
  }

  // ── ⑤ 权限:沿用提现规则页的 settings.manage,仅租户侧 ────────────────────
  {
    const noPerm = await adminAdd(opBNoPerm.token, { address: newAddr(), reason: '没有权限' });
    check('⑤ 没有 settings.manage 的租户操作员 → 403', !noPerm.ok && noPerm.http === 403, `HTTP ${noPerm.http}`);
    const platform = await adminAdd(opPlatform.token, { address: newAddr(), reason: '平台操作员' });
    check('⑤ 平台操作员(tenantId 为空,哪怕是超管)→ 403(仅租户侧)', !platform.ok && platform.http === 403, `HTTP ${platform.http}`);
    const platformRm = await adminRemove(opPlatform.token, 'whatever');
    check('⑤ 平台操作员移除 → 同样 403', !platformRm.ok && platformRm.http === 403, `HTTP ${platformRm.http}`);
    const list = await call('bs_admin_session=', () => blockGET());
    check('⑤ 没登录读列表 → 401', !list.ok && list.http === 401, `HTTP ${list.http}`);
    check('⑤ 上面被拒的添加都没落库', (await rows(tB)).length === 2, `${(await rows(tB)).length} 行`);
  }

  // ── ⑥ 闸序:黑名单排在冷静期**之前** ─────────────────────────────────────
  // 租户 A 用默认冷静期(24 小时)。「既在黑名单、又是全新地址」的地址:
  //   · 闸序对(黑名单在前)→ 玩家得到黑名单话术,而且地址簿里**没有**被自动记入一行;
  //   · 闸序错(冷静期在前)→ 玩家得到「等 24 小时」,地址簿被写进一行(冷静期的自动记入已经发生)。
  {
    const zaddr = newAddr();
    const add = await adminAdd(opA.token, { address: zaddr, reason: '闸序用例' });
    check('⑥ 前置:租户 A 拉黑了一个全新地址', add.ok, add.error ?? '');
    const r = await withdraw(PA.token, zaddr);
    check('⑥ 既在黑名单又是全新地址 → 得到的是**黑名单话术**(不是冷静期的「等待 N 小时」)',
      !r.ok && r.error === BLOCKED_ADDRESS_PLAYER_MESSAGE, `HTTP ${r.http} ${r.error ?? ''}`);
    check('⑥ 话术里没有冷静期的影子(不含「小时」)', !/小时/.test(r.error ?? ''), r.error ?? '');
    check('⑥ **地址簿里没有被自动记入一行**(冷静期的自动记入在黑名单后面,不该被走到)',
      (await bookRows(tA, PA.u, zaddr)).length === 0, `${(await bookRows(tA, PA.u, zaddr)).length} 行`);
    check('⑥ 被拦的尝试留了被拒审计(租户 A)', (await audits(tA, BLOCK_ATTEMPT_AUDIT_ACTION)).length === 1);

    // 移除之后,同一个地址回到「普通新地址」的待遇 —— 冷静期话术出现、地址簿记入。
    const zRow = (await rows(tA)).find((x) => x.address === zaddr)!;
    const rm = await adminRemove(opA.token, zRow.id);
    check('⑥ 移除成功', rm.ok, rm.error ?? '');
    const r2 = await withdraw(PA.token, zaddr);
    check('⑥ 移除后同一个地址 → 恢复成「普通新地址」:得到冷静期话术(带小时数)', !r2.ok && /24 小时/.test(r2.error ?? ''), `HTTP ${r2.http} ${r2.error ?? ''}`);
    check('⑥ 移除后冷静期的自动记入照常发生(证明上面「没记入」不是这条路整个坏了)', (await bookRows(tA, PA.u, zaddr)).length === 1);
  }

  // ── ⑦ 移除:恢复 · 留审计 · 重复移除不报 500 ────────────────────────────
  {
    const row = (await rows(tB)).find((x) => x.address === target)!;
    const before = await withdraw(P.token, target);
    check('⑦ 移除前:仍被拒', !before.ok && before.error === BLOCKED_ADDRESS_PLAYER_MESSAGE);
    const rm = await adminRemove(opB.token, row.id);
    check('⑦ 移除成功,并回了最新列表', rm.ok && ((rm.data?.items ?? []) as unknown[]).length === 1, rm.error ?? '');
    check('⑦ 移除是**删行**(表里没有这一行了)', !(await rows(tB)).some((x) => x.id === row.id));
    const after = await withdraw(P.token, targetLower);
    check('⑦ 移除后:同一个地址(全小写)提现放行,提现单建成', after.ok && !!after.data?.transactionId, `HTTP ${after.http} ${after.error ?? ''}`);
    const b = await bind(P.token, 'EVM', target);
    check('⑦ 移除后:同一个地址能绑进地址簿', b.ok, `HTTP ${b.http} ${b.error ?? ''}`);
    const rmAudits = await audits(tB, BLOCK_AUDIT_ACTION.remove);
    check('⑦ 移除留了审计 `withdrawal.address_block.remove`,带地址 · 原因 · 操作人', rmAudits.length === 1
      && (rmAudits[0].metadata as Record<string, unknown>).address === target
      && (rmAudits[0].metadata as Record<string, unknown>).reason === '被盗币地址,案件 #1'
      && (rmAudits[0].metadata as Record<string, unknown>).operatorId === opB.id, JSON.stringify(rmAudits.map((a) => a.metadata)));
    const again = await adminRemove(opB.token, row.id);
    check('⑦ 重复移除 → 提示「已经不在」,不是 500', !again.ok && again.http === 400 && /已经不在/.test(again.error ?? ''), `HTTP ${again.http} ${again.error ?? ''}`);
    check('⑦ 重复移除不多写审计', (await audits(tB, BLOCK_AUDIT_ACTION.remove)).length === 1);
    // 再加回来:移除后重新拉黑仍然生效(唯一键释放了)
    const readd = await adminAdd(opB.token, { address: target, reason: '再次拉黑' });
    check('⑦ 移除后可以再次添加(唯一键随删行释放)', readd.ok, readd.error ?? '');
    const blockedAgain = await withdraw(P.token, target);
    check('⑦ 再次拉黑后又被拦下', !blockedAgain.ok && blockedAgain.error === BLOCKED_ADDRESS_PLAYER_MESSAGE);
  }

  console.log(failed ? `\n收款地址黑名单 E2E:${failed} 条失败\n` : '\n收款地址黑名单 E2E:全部通过\n');
}

runE2E(main, '收款地址黑名单 E2E');
