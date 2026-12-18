// EliteHubz 无缝钱包 E2E。betting_test 专用(战役「三方游戏修复」T05:原为 HTTP 层,
// 需要另起 :3101 实例、停跑过四天没人发现;2026-09-15 改直调,进日常必跑的回归表)。
//
// ── 为什么这条脚本存在(盘点 audit-2026-09-03-三方游戏 #14,🟠 覆盖为零 C-13)──
// EliteHubz 是平台接的第三家供应商:平台目录 2341 款、租户 test1 已对真玩家上架 222 款,
// 而它的无缝钱包**至今只有源码守卫与纯层单测,行为一次没跑过**。三家里唯一没跑过钱的。
// 源码守卫能证明某个符号出现过,永远证明不了它此刻指的是什么(纪律 ②ˣ)——
// 所以这条必须走真签名、真回调路由、真账本。
//
// **本脚本就是「假游戏方」**:按对方文档 v1.20 的 HMAC 规范构造回调,驱动
// auth → balance → deduct → win → complete 五动词全链路。覆盖四层:路由、签名、幂等、账本。
//
// ── 为什么直调函数、不走 HTTP(T05,2026-09-15)────────────────────────────
// 钱包动作**直接调回调路由的处理函数**(`POST(new Request(…), { params })`)——不需要起实例、
// 不需要 build,能进发布流水线那张不跑 HTTP 的表。签名仍然独立实现、走真签名串,
// 验的不是「HTTP 能不能通」,是「签名过了之后 / 没过的时候」各条分支的行为——这条没有变。
//
// ── 签名器为什么独立实现 ────────────────────────────────────────────────────
// 直接 import 生产的 `ehSortedQuery` / `ehSign`,签名口径改错时两边一起错、E2E 照样绿
//(纪律「守卫与被验对象同源」——本仓库为此栽过一次,藏了十天)。这里手写一份**只支持扁平载荷**
// 的摊平器(本脚本的载荷全是扁平的),口径照对方样例:跳过 null/空串、`false` 与 `0` 参与、
// 布尔小写、encodeURIComponent 后十六进制转小写、按**原始键名**排序。
// 与生产实现分叉时的表现是**全部回调 907**(fail-loud),不会静默变绿。
//
// ── 凭据从哪来(2026-09-04,供应商接入面 task-10 的口径;2026-09-15 T05 更新等待方式)──
// 配置层不读 env(PO 决定 #13:不给配置层加 env 回退),所以本脚本**经唯一写入口写
// `ProviderIntegration` 那一行**(`providerIntegrationFixture.configureIntegration`),
// 进门先拍快照,`finally` 原样放回(异常出口同样放回)。
// **直调后脚本与被测代码同一个进程**:写入口 `updateProviderIntegration` 落库后
// 立即把进程内缓存也写成新值(`cache.set(...)`,`src/lib/providerIntegration.ts:463`),
// 不像另起一个 `next start` 实例时那样要等它自己的 5s TTL——所以下面不再有任何轮询等待,
// 写完就能直接断言。跨进程时的这套"实例最长 5 秒后读到"仍然是生产的真实行为,
// 只是**这条脚本**不再需要用轮询去模拟它。
//
// 运行(单独):先把主树 .env 读进进程环境、DATABASE_URL 换成 betting_test,再 `npx tsx scripts/e2e-elitehubz.ts`

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { requestWithdrawal, WithdrawalError } from '../src/lib/withdrawals';
import { createDepositOrder, creditFiatDeposit } from '../src/lib/deposits';
import { releaseFundsHold, FundsHoldError, FUNDS_HOLD_PLAYER_MESSAGE } from '../src/lib/fundsHold';
import { ehCode, ELITEHUBZ_PROVIDER } from '../src/lib/providerGames';
import { voidPendingRound } from '../src/lib/pendingRounds';
import { createVenue, venueOfGame } from '../src/lib/venues';
import { bucketsOf, stakeForCommissionCents, NET_TXN_TYPES } from '../src/lib/providerTxnNet';
import { unsupportedStateKey, parseUnsupportedState } from '../src/lib/providerUnsupportedSpec';
import { invalidateGameLimits } from '../src/lib/gameLimits';
import { emitProviderRoundSettled } from '../src/lib/providerRoundSettled';
import { effectiveBetCents, playerStats } from '../src/lib/playerStats';
import { turnoverSinceCents } from '../src/lib/promoWithdrawalHolds';
import { periodXpByUser } from '../src/lib/vipRewards';
import { rebateDateKey } from '../src/lib/rebate';
import { dispatchPendingBatch } from '../src/lib/promoDispatch';
import { ensurePromoSubscribers } from '../src/lib/promoSubscribers';
import { POST as ehPOST } from '../src/app/api/integrations/elitehubz/wallet/[action]/route';
import {
  snapshotIntegrationRow, restoreIntegrationRow, configureIntegration, fault,
} from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const WALLET_PATH = '/api/integrations/elitehubz/wallet';

/** 本脚本扮演对方,写进那一行的就是这几个值。`apiUrl` 是占位:钱包回调是**入站**,不出站。 */
const API_KEY = 'eh-e2e-api-key';
const EH_VALUES = {
  apiUrl: 'http://127.0.0.1:9/e2e-elitehubz-never-called',
  siteCode: 'E2ESITE',
  apiKey: API_KEY,
  currency: 'USD',
};

/** 本脚本自建的目录行(externalCode 带 `E2EEH_` 前缀,与测试库里 2000+ 款真目录不撞)。 */
const G_MAIN = 'E2EEH_MAIN';
const G_KILL = 'E2EEH_KILL';
const G_LIMIT = 'E2EEH_LIMIT';
/** ㉑ 真人类目录行(category = 'live'):和局退本只认这一类(PRD 2026-10-11-live-push-void)。 */
const G_LIVE = 'E2EEH_LIVE';
/** 目录行上的假厂商码。⑭ 的场馆行按它归属(`vendorKey` = `vendorCode`),两处必须同一个值。 */
const E2E_VENDOR = 'E2EEH';

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };
const CENTS = (d: number) => BigInt(Math.round(d * 100));
const usd = (v: unknown) => Number(String(v ?? 'NaN'));
const created: string[] = [];

// ── 签名(独立实现,见文件头)────────────────────────────────────────────────

function encLower(v: string): string {
  return encodeURIComponent(v).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
}

function sortedQuery(body: Record<string, unknown>): string {
  const m = new Map<string, string>();
  for (const [k, v] of Object.entries(body)) {
    if (v === null || v === undefined || v === '') continue;
    if (typeof v === 'object') throw new Error(`本脚本的签名器只支持扁平载荷,键 ${k} 是对象`);
    m.set(k, typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v));
  }
  return [...m.keys()].sort().map((k) => `${encLower(k)}=${encLower(m.get(k)!)}`).join('&');
}

function ehSignLocal(sq: string, ts: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`${sq}|${ts}`).digest('base64');
}

interface CallOpts { badSign?: boolean; ts?: string; key?: string }
interface Envelope { status: number; Code: number; Message: string; Value: Record<string, unknown> | null }

/** 直调回调路由(见文件头「为什么直调函数、不走 HTTP」)。地址是给 `Request` 一个合法 URL,
 *  从不真的联网。 */
async function call(action: string, body: Record<string, unknown>, opts: CallOpts = {}): Promise<Envelope> {
  const raw = JSON.stringify(body);
  const ts = opts.ts ?? String(Date.now());
  const sign = opts.badSign
    ? 'ZGVhZGJlZWY='.repeat(3)
    : ehSignLocal(sortedQuery(body), ts, opts.key ?? API_KEY);
  const req = new Request(`http://e2e.local${WALLET_PATH}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sign': sign, 'X-Ts': ts },
    body: raw,
  });
  const res = await ehPOST(req, { params: { action } });
  const json = (await res.json()) as { Code: number; Message: string; Value: Record<string, unknown> | null };
  return { status: res.status, Code: json.Code, Message: json.Message, Value: json.Value };
}

// ── 夹具 ────────────────────────────────────────────────────────────────────

async function fund(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-elitehubz 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT', reference: `seed:${userId}:${Math.random()}`,
      postings: [{ account: ext, amount: -CENTS(dollars) }, { account: u, amount: CENTS(dollars) }],
    });
  });
}

async function seedGame(externalCode: string, name: string) {
  return prisma.providerGame.upsert({
    where: { provider_externalCode: { provider: ELITEHUBZ_PROVIDER, externalCode } },
    update: { enabled: true, upstreamEnabled: true, disabledReason: null, disabledAt: null, category: 'egame' },
    create: {
      provider: ELITEHUBZ_PROVIDER, code: ehCode(externalCode), externalCode,
      name, category: 'egame', vendorCode: E2E_VENDOR, vendorName: 'E2E 假厂商',
    },
  });
}

async function shelve(tenantId: string, gameCode: string) {
  await prisma.tenantGame.upsert({
    where: { tenantId_gameCode: { tenantId, gameCode } },
    update: { allowed: true, published: true },
    create: { tenantId, gameCode, allowed: true, published: true },
  });
}

async function mintToken(tenantId: string, userId: string, gameCode: string) {
  const token = crypto.randomBytes(10).toString('hex'); // 对方约束 20 位
  await prisma.providerGameToken.create({
    data: {
      token, provider: ELITEHUBZ_PROVIDER, tenantId, userId, gameCode,
      currency: 'USD', expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  return token;
}

const journals = (tenantId: string) => prisma.journalEntry.count({ where: { tenantId } });
const balanceOf = async (tenantId: string, userId: string) =>
  (await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;

async function cleanup(tenantId: string) {
  await prisma.providerRoundPushVoid.deleteMany({ where: { tenantId } });
  await prisma.wagerEntry.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.vipReward.deleteMany({ where: { tenantId } });
  await prisma.rebateAccrualLog.deleteMany({ where: { tenantId } });
  await prisma.rebateSettlement.deleteMany({ where: { tenantId } });
  await prisma.referralEarning.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.providerTransaction.deleteMany({ where: { tenantId } });
  await prisma.providerGameToken.deleteMany({ where: { tenantId } });
  await prisma.tenantGame.deleteMany({ where: { tenantId } });
  await prisma.riskFlag.deleteMany({ where: { tenantId } });
  // 无锚入账进保护态会写审计(T07)。AuditLog 没有外键,不删也删得掉租户 ——
  // 但那几行会永久留在共享的 betting_test 里,给下一个按审计断言的脚本挖坑。
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.notification.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

/**
 * 验证本脚本写进那一行的凭据已经生效。判据:auth 带一个不存在的 token ——
 * 签名过了才走得到 token 校验(203 会话失效);签名没过是 907、未配置是 -1。
 * 所以 **203 = 已经在用我们刚写的密钥**。
 *
 * 直调后不再轮询(见文件头「凭据从哪来」):`configureIntegration` 落库时已经把
 * 进程内缓存同步写成新值,这里改成一次性验证,红了就是两边 CUSTODY_ENC_KEY 不一样。
 */
async function assertOurCredsLoaded(): Promise<void> {
  const res = await call('auth', { AuthToken: 'e2ewarmup0000000000' });
  assert.equal(res.Code, 203,
    `没有读到本脚本写进 ProviderIntegration 的 EliteHubz 凭据(Code=${res.Code} Message=${res.Message})`
    + ' —— 两边 CUSTODY_ENC_KEY 是不是不一样?',
  );
}

async function readUnsupportedTotal(): Promise<{ total: number; byVerb: Record<string, number> }> {
  const row = await prisma.systemState.findUnique({ where: { key: unsupportedStateKey(ELITEHUBZ_PROVIDER) } });
  const s = parseUnsupportedState(row?.value);
  return { total: s?.total ?? 0, byVerb: s?.byVerb ?? {} };
}

/** 该局在我方库内的全部行(退款族的断言几乎都要看它:哪条腿落了、指向谁)。 */
async function roundRows(tenantId: string, userId: string, roundRef: string) {
  return prisma.providerTransaction.findMany({
    where: { provider: ELITEHUBZ_PROVIDER, tenantId, userId, roundRef },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { txRef: true, type: true, amount: true, referenceTxRef: true },
  });
}

/**
 * 该局的 `round.settled` 事件条数(冲正不许让它重发)。
 * 事件里的 roundRef 是**复合键** `{游戏外部码}:{局号}` —— 按整串比,
 * 用 `endsWith(局号)` 的话 `R1` 会把 `R11` 一起数进来。
 */
async function settledEvents(tenantId: string, gameExt: string, roundId: string) {
  const rows = await prisma.analyticsEvent.findMany({
    where: { tenantId, type: 'round.settled' }, select: { payload: true },
  });
  return rows.filter((r) => String((r.payload as Record<string, unknown>)?.roundRef ?? '') === `${gameExt}:${roundId}`).length;
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

async function main() {
  // 本脚本用 `createDepositOrder` 造法币充值单(㉔ 起的充值夹具);模拟法币通道默认关(T18),显式打开。
  process.env.ENABLE_MOCK_FIAT = '1';

  // 进门先拍快照:这两样都是**平台级单例**,不是本脚本的私产。
  const integrationBefore = await snapshotIntegrationRow(ELITEHUBZ_PROVIDER);
  const unsupportedBefore = await prisma.systemState.findUnique({
    where: { key: unsupportedStateKey(ELITEHUBZ_PROVIDER) },
  });

  try {
    const cfg = await configureIntegration(ELITEHUBZ_PROVIDER, { values: EH_VALUES, enabled: true }, 'e2e-elitehubz');
    // 前置断言 A:凭据真的写进去了。fail-closed 的设计会把「没配」与「配了但读不出」变成同一个观察结果。
    assert.equal(cfg.configured, true, `前置:EliteHubz 凭据没写成功(missing=${cfg.missing.join(',')} readError=${cfg.readError})`);
    assert.equal(cfg.state, 'enabled', `前置:写完之后不是启用态,而是 ${cfg.state}`);
    await assertOurCredsLoaded();
    // `--only=push-void`:只跑 ㉑(真人局和局退本)。前面某一节因测试库慢而红时(如 ④ 的 5 秒缓存窗),
    // 仍能单独验证这一节;回归聚合器不带这个参数,照常全量跑。
    if (process.argv.includes('--only=push-void')) await pushVoidScenarios('x'.repeat(60));
    else await runScenarios();
  } finally {
    // 收尾挂在「跑完」上,不是「跑绿」上 —— 异常出口同样放回。
    for (const id of created) await cleanup(id).catch((e) => console.error('  ! 清理租户失败:', e));
    await prisma.providerGame.deleteMany({ where: { provider: ELITEHUBZ_PROVIDER, externalCode: { startsWith: 'E2EEH_' } } });
    if (unsupportedBefore) {
      await prisma.systemState.upsert({
        where: { key: unsupportedBefore.key },
        update: { value: unsupportedBefore.value },
        create: { key: unsupportedBefore.key, value: unsupportedBefore.value },
      });
    } else {
      await prisma.systemState.deleteMany({ where: { key: unsupportedStateKey(ELITEHUBZ_PROVIDER) } });
    }
    await restoreIntegrationRow(ELITEHUBZ_PROVIDER, integrationBefore);
  }
}

async function runScenarios() {
  // ── 布景 ──────────────────────────────────────────────────────────────────
  const gMain = await seedGame(G_MAIN, 'E2E 主力机');
  const gKill = await seedGame(G_KILL, 'E2E 待停用机');
  const gLimit = await seedGame(G_LIMIT, 'E2E 限额机');

  const t = await prisma.tenant.create({ data: { slug: `eh-e2e-${Date.now()}`, name: 'EH E2E' } });
  created.push(t.id);
  // 上限租户单独建:建时就配好,首次 loadGameLimits 即读到真值(改库再下注会假绿)。
  const t2 = await prisma.tenant.create({
    data: { slug: `eh-e2e2-${Date.now()}`, name: 'EH E2E 限额', config: { gameLimits: { maxBetCents: 1000 } } },
  });
  created.push(t2.id);

  const pass = 'x'.repeat(60);
  const alice = await prisma.user.create({ data: { tenantId: t.id, username: 'eh-alice', passwordHash: pass } });
  // bob 必须**有钱**:③ 的撞号用例要走到 (provider,txRef) 唯一约束那一行,
  // 没钱会被更早的「余额不足」拦住,守卫根本没被测到(纪律 ②‴)。
  const bob = await prisma.user.create({ data: { tenantId: t.id, username: 'eh-bob', passwordHash: pass } });
  const dave = await prisma.user.create({ data: { tenantId: t2.id, username: 'eh-dave', passwordHash: pass } });
  // 一个**没钱**的玩家,只给 ④ 的轮询探针用(见那一段的注释)。
  const poor = await prisma.user.create({ data: { tenantId: t2.id, username: 'eh-poor', passwordHash: pass } });
  await fund(t.id, alice.id, 1000);
  await fund(t.id, bob.id, 100);
  await fund(t2.id, dave.id, 100);
  for (const g of [gMain.code, gKill.code, gLimit.code]) await shelve(t.id, g);
  await shelve(t2.id, gLimit.code);

  // 前置断言 B:夹具真的能产出所需的区分度(纪律:fail-open 会把「数据没有」和「判定通过」
  // 变成同一个观察结果 —— 目录行不在 / 没上架时,下面每一条都会以「game_not_open」整齐地绿或红)。
  for (const g of [gMain, gKill, gLimit]) {
    assert.equal(g.provider, ELITEHUBZ_PROVIDER, '前置:目录行不是 EliteHubz 的');
    assert.equal(g.enabled, true, `前置:目录行 ${g.externalCode} 不是启用态`);
  }
  assert.equal(
    await prisma.tenantGame.count({ where: { tenantId: t.id, allowed: true, published: true } }), 3,
    '前置:租户没把三款都上架 —— 下面的用例会全部撞在 game_not_shelved 上',
  );
  assert.equal(await balanceOf(t.id, alice.id), CENTS(1000), '前置:alice 起始余额不是 $1000');
  assert.equal(await balanceOf(t.id, bob.id), CENTS(100), '前置:bob 没注资,③ 会被余额闸提前拦住而测不到撞号');
  ok('前置:凭据已写库、三款目录行在且启用、租户已上架、玩家已注资');

  // 收尾证伪的注入点(`--fault=after-fixture`):跑一遍再查残留必须为 0。
  fault('after-fixture');

  const base = { GameCode: G_MAIN, Currency: 'USD' };

  // ── ① 五动词正常链路 ──────────────────────────────────────────────────────
  const token = await mintToken(t.id, alice.id, gMain.code);
  const auth = await call('auth', { AuthToken: token });
  assert.equal(auth.status, 200, '① auth:HTTP 恒 200(非 200 会触发对方重试风暴)');
  assert.equal(auth.Code, 0, `① auth 业务码应为 0,实际 ${auth.Code} ${auth.Message}`);
  assert.equal(auth.Value?.PlayerCode, alice.id, '① auth:PlayerCode = 我方 userId');
  assert.equal(usd(auth.Value?.Balance), 1000, '① auth:余额 $1000');
  assert.equal(auth.Value?.Currency, 'USD', '① auth:币种回后台配置的那一个');

  const bal = await call('balance', { PlayerCode: alice.id, SessionToken: token });
  assert.equal(bal.Code, 0, '① balance 业务码 0');
  assert.equal(usd(bal.Value?.Balance), 1000, '① balance:$1000');

  const dedBody = { ...base, PlayerCode: alice.id, Type: 1, GameRoundId: 'R1', TransactionId: 'EHB-1', Amount: '20.00' };
  const ded = await call('deduct', dedBody);
  assert.equal(ded.status, 200, '① deduct:HTTP 200');
  assert.equal(ded.Code, 0, `① deduct 业务码应为 0,实际 ${ded.Code} ${ded.Message}`);
  assert.equal(usd(ded.Value?.StartBalance), 1000, '① deduct:扣款前快照 $1000');
  assert.equal(usd(ded.Value?.EndBalance), 980, '① deduct:扣款后 $980');

  const winBody = { ...base, PlayerCode: alice.id, Type: 2, GameRoundId: 'R1', TransactionId: 'EHW-1', Amount: '50.00' };
  const win = await call('win', winBody);
  assert.equal(win.Code, 0, `① win 业务码应为 0,实际 ${win.Code} ${win.Message}`);
  assert.equal(usd(win.Value?.EndBalance), 1030, '① win:派彩后 $1030');

  const comp = await call('complete', { ...base, PlayerCode: alice.id, Type: 5, GameRoundId: 'R1', TransactionId: 'EHC-1' });
  assert.equal(comp.Code, 0, `① complete 业务码应为 0,实际 ${comp.Code} ${comp.Message}`);

  // 账实相符 + 借贷相抵(只断言返回值不够 —— 账本才是钱真的在哪里)
  assert.equal(await balanceOf(t.id, alice.id), CENTS(1030), '① 账实相符:账户余额 = $1030');
  const p1 = await prisma.posting.findMany({ where: { journalEntry: { tenantId: t.id } }, select: { amount: true } });
  assert.equal(p1.reduce((s, r) => s + r.amount, 0n), 0n, '① 账本借贷相抵(全部 postings 和为 0)');
  ok('① 五动词正常链路:auth→balance→deduct→win→complete 各 200 + 业务码 0,账实相符,借贷相抵');

  // ── ② 同笔重投:返回首次结果 + 账本零新增 ─────────────────────────────────
  const jBefore = await journals(t.id);
  const dedAgain = await call('deduct', dedBody);
  assert.equal(dedAgain.Code, 0, '② deduct 重投:回业务码 0(首次结果),不是报错');
  assert.equal(usd(dedAgain.Value?.StartBalance), 1000, '② deduct 重投:回放的是**首次**快照 $1000,不是此刻余额');
  assert.equal(usd(dedAgain.Value?.EndBalance), 980, '② deduct 重投:回放首次的扣后余额 $980');
  assert.equal(usd(dedAgain.Value?.CurrentBalance), 1030, '② deduct 重投:CurrentBalance 是此刻真实余额');
  const winAgain = await call('win', winBody);
  assert.equal(winAgain.Code, 0, '② win 重投:回业务码 0(首次结果)');
  assert.equal(usd(winAgain.Value?.EndBalance), 1030, '② win 重投:回放首次派彩后余额');
  assert.equal(await journals(t.id), jBefore, '② **重投必须零新增分录** —— 只断言「返回值对」不够');
  assert.equal(await balanceOf(t.id, alice.id), CENTS(1030), '② 重投后余额一分没动');
  assert.equal(
    await prisma.providerTransaction.count({ where: { provider: ELITEHUBZ_PROVIDER, tenantId: t.id, txRef: { in: [`E2EEH:R1:EHB-1:1`, `E2EEH:R1:EHW-1:2`] } } }), 2,
    '② 幂等锚各只有一行(deduct 一行、win 一行)',
  );
  ok('② 同笔重投:deduct/win 各回首次快照,账本零新增分录,余额未动');

  // ── ③ 他人 txRef 撞号:拒,不是当成功 ─────────────────────────────────────
  // (provider, txRef) 是**跨玩家**唯一约束。无条件把 P2002 当成功 = 告诉对方"扣款成立",
  // 而事务已整体回滚、一分没扣 —— 玩家免费下注,账目全对且静默。资金规则红线。
  const jBefore3 = await journals(t.id);
  const clash = await call('deduct', { ...dedBody, PlayerCode: bob.id });
  assert.equal(clash.Code, 905, `③ 他人已用过的 txRef 必须拒(905),实际 ${clash.Code} ${clash.Message}`);
  assert.match(String(clash.Message), /txRef_conflict/, '③ 拒绝原因必须点名撞号,而不是含糊的参数错');
  assert.equal(await journals(t.id), jBefore3, '③ **撞号零新增分录**');
  assert.equal(await balanceOf(t.id, bob.id), CENTS(100), '③ 撞号方一分钱没动');
  assert.equal(
    await prisma.providerTransaction.count({ where: { provider: ELITEHUBZ_PROVIDER, tenantId: t.id, userId: bob.id } }), 0,
    '③ 撞号方零残留',
  );
  ok('③ 他人 txRef 撞号:905 拒 + 账本零新增 + 撞号方余额未动(不给"确认了却没扣款"留活口)');

  // ── ④ 单笔上限,且校验在幂等短路之后 ─────────────────────────────────────
  const lim = { GameCode: G_LIMIT, Currency: 'USD', PlayerCode: dave.id, Type: 1 };
  const over = await call('deduct', { ...lim, GameRoundId: 'RL1', TransactionId: 'EHL-OVER', Amount: '10.01' });
  assert.equal(over.Code, 302, `④ 超过单笔上限 $10 必须回 302(对方码表的专码),实际 ${over.Code} ${over.Message}`);
  assert.equal(await prisma.providerTransaction.count({ where: { provider: ELITEHUBZ_PROVIDER, txRef: 'E2EEH:RL1:EHL-OVER:1' } }), 0, '④ 被拒的注不落库');
  assert.equal(await balanceOf(t2.id, dave.id), CENTS(100), '④ 被拒时一分钱都没动');
  const atCap = { ...lim, GameRoundId: 'RL2', TransactionId: 'EHL-ATCAP', Amount: '10.00' };
  const atCapRes = await call('deduct', atCap);
  assert.equal(atCapRes.Code, 0, '④ 正好等于上限应放行(边界不能写成 >=)');
  assert.equal(usd(atCapRes.Value?.EndBalance), 90, '④ 等于上限那笔正常扣款');

  // 调低上限 → 已受理的注重投仍须返回首次结果(拒绝性检查必须在幂等短路之后)。
  // 两边状态分叉的形态:我方报错而对方那边已成局。
  //
  // **直调后改为显式失效缓存,不再轮询**(T05,2026-09-15)。`gameLimits.ts` 的
  // `loadGameLimits` 自己有一份独立于 `ProviderIntegration` 的 5s TTL 缓存,后台 PUT
  // 改这个字段时会调 `invalidateGameLimits(tenantId)` 让下一注立即生效 —— 这里绕过 PUT
  // 直接改 `Tenant.config`(布景手法,不是在测 PUT 路由本身),所以同样要调这一个函数,
  // 逐位对应生产写路径做的事,不是抄近道。此前用「没钱的玩家探针轮询」等 TTL 过期,
  // 是因为另起的 :3101 实例是**另一个进程**,它的缓存只能等自己的 TTL、等不来任何显式失效。
  await prisma.tenant.update({ where: { id: t2.id }, data: { config: { gameLimits: { maxBetCents: 500 } } } });
  // 用一个**没钱**的玩家:旧上限下 $6 过得了上限闸、栽在余额上回 301;
  // 新上限下先被上限闸拦住回 302。两种结果都零资金移动。
  //
  // **前置检查必须排在 `invalidateGameLimits` 之前**——它要证明的是"这一刻缓存还是旧值",
  // 早调用失效函数会让这条前置检查本身失去意义(第一版就是这么写反的:改完库立刻失效,
  // 前置检查读到的已经是新值,永远测不出"没失效之前它还是旧值"这件事)。
  const probe302 = { GameCode: G_LIMIT, Currency: 'USD', PlayerCode: poor.id, Type: 1, Amount: '6.00' };
  assert.equal(
    (await call('deduct', { ...probe302, GameRoundId: 'RL3', TransactionId: `EHL-PROBE-0` })).Code, 301,
    '④ 前置:探针在旧上限下应栽在余额上(301)—— 若已是 302 说明上限早就变了,下面这条证明不了任何事',
  );
  invalidateGameLimits(t2.id);
  const probeAfterLower = await call('deduct', { ...probe302, GameRoundId: 'RL3', TransactionId: 'EHL-PROBE-1' });
  assert.equal(probeAfterLower.Code, 302, `④ 调低上限后应立即生效并回 302,实际 ${probeAfterLower.Code} ${probeAfterLower.Message}`);
  const replayAfterLower = await call('deduct', atCap);
  assert.equal(replayAfterLower.Code, 0, '④ **调低上限后,已受理的注重投仍返回首次结果** —— 上限校验必须在幂等短路之后');
  assert.equal(usd(replayAfterLower.Value?.EndBalance), 90, '④ 重投回放的是首次的扣后余额');
  assert.equal(await balanceOf(t2.id, dave.id), CENTS(90), '④ 调低上限期间余额未再变动');
  ok('④ 单笔上限:超限 302 且零副作用、等于上限放行、调低后已受理的注重投仍回首次结果');

  // ── ⑤ 平台停用该款游戏后:**派彩仍到账,新局才被拒** ──────────────────────
  //
  // 口径(盘点 audit-2026-09-03-三方游戏 **#3**,🔴 资金;task-16 已修):**钱是玩家赢的**。
  // 运营对一款有人在玩的游戏点「停用」(后台真有这个按钮),停用前开的那一局赢的钱必须进得来。
  // 与「派彩不查冻结」同一条判据 —— 停用只该拦**新局**。
  //
  // 本段 2026-09-04 第一次跑出来时断言的是**当时的错误行为**(win / 重投 / complete 全被
  // 905 拒、玩家余额零变化),因为根因不属于那一单的范围。task-16 修完后翻成正确断言:
  // `resolveGame()` 拆成「纯解析平台码」+「停用闸 assertGameOpen」,后者只留在下注侧、
  // 且挪到 `findOwnTx()` 之后。
  //
  // ⚠️ 最后那条「停用期间新局仍被拒」是**对照组,不是补充** —— 少了它,把停用闸整个删掉
  // 也能让上面四条全绿(纪律 ②‴:守卫要红,得有一条用例真的走到它)。
  const killBase = { GameCode: G_KILL, Currency: 'USD', PlayerCode: alice.id };
  const kBet = { ...killBase, Type: 1, GameRoundId: 'RK', TransactionId: 'EHK-B1', Amount: '10.00' };
  assert.equal((await call('deduct', kBet)).Code, 0, '⑤ 布景:停用前先正常下一注');
  const balBeforeKill = await balanceOf(t.id, alice.id);
  const jBefore5 = await journals(t.id);
  // 实跑数字留痕:这一段是资金路径,PO 验收看的是「余额动没动、账记了几笔」,
  // 不是「绿了没有」—— 断言只在红的时候说话,数字每次都要能看见。
  let kNums = '';
  await prisma.providerGame.update({
    where: { code: gKill.code },
    data: { enabled: false, disabledReason: 'maintenance', disabledAt: new Date(), disabledBy: 'e2e-elitehubz' },
  });
  try {
    const kWin = await call('win', { ...killBase, Type: 2, GameRoundId: 'RK', TransactionId: 'EHK-W1', Amount: '30.00' });
    assert.equal(kWin.Code, 0, `⑤ 停用后派彩必须到账(Code 0),实际 ${kWin.Code} ${kWin.Message}`);
    assert.equal(await balanceOf(t.id, alice.id), balBeforeKill + CENTS(30),
      '⑤ 停用后玩家赢的 $30 真的进了余额 —— 这就是 #3 那个资金后果的反面');
    assert.equal(usd(kWin.Value?.EndBalance), Number(balBeforeKill + CENTS(30)) / 100,
      '⑤ 回给对方的 EndBalance 与我方账本一致(对方靠它对账)');

    const kReplay = await call('deduct', kBet);
    assert.equal(kReplay.Code, 0, '⑤ 停用后**已受理的注**重投仍回首次结果 —— 拒绝性检查已在幂等短路之后');
    assert.equal(await balanceOf(t.id, alice.id), balBeforeKill + CENTS(30), '⑤ 重投不重复扣款');

    const kComp = await call('complete', { ...killBase, Type: 5, GameRoundId: 'RK', TransactionId: 'EHK-C1' });
    assert.equal(kComp.Code, 0, '⑤ 停用后「结算完成」同样收得下(它可能带 TotalPayout,是派彩的另一半)');

    // 对照:停用闸**还在**,只是挪了位置 —— 停用期间开**新局**必须被拒。
    const kNew = await call('deduct', { ...killBase, Type: 1, GameRoundId: 'RK2', TransactionId: 'EHK-B2', Amount: '10.00' });
    assert.equal(kNew.Code, 905, `⑤ 对照:停用期间开新局必须被拒(905),实际 ${kNew.Code} —— 若这条绿不了,说明停用闸被整个删掉了`);
    assert.equal(await balanceOf(t.id, alice.id), balBeforeKill + CENTS(30), '⑤ 对照:被拒的新注一分没扣');
    kNums = `余额 ${Number(balBeforeKill) / 100} → ${Number(await balanceOf(t.id, alice.id)) / 100}`
      + ` · win=${kWin.Code} 重投deduct=${kReplay.Code} complete=${kComp.Code} 新局=${kNew.Code}`;
  } finally {
    // 复原目录行。**挂在「跑完」上而不是「跑绿」上**:中途失败也要复原 ——
    // `ProviderGame` 是平台级的、不是本租户的私产,留着停用会让后面每个用例莫名其妙地红。
    await prisma.providerGame.update({
      where: { code: gKill.code },
      data: { enabled: true, disabledReason: null, disabledAt: null, disabledBy: null },
    });
  }
  const jAfter5 = await journals(t.id);
  assert.ok(jAfter5 > jBefore5, '⑤ 停用期间确实落了新凭证(派彩 + 结算完成),不是"看起来成功但没记账"');
  ok(`⑤ 平台停用该款游戏:派彩到账 $30 · 已受理的注重投回首次结果 · 结算完成收得下 · 新局仍被 905 拒(盘点 #3 已修)`
    + `\n     ${kNums} · 停用期间新增凭证 ${jAfter5 - jBefore5} 笔`);

  // ── ⑧ 未实现动词:906 + 经 recordUnsupported 落计数 ──────────────────────
  // (排在 ⑥⑦ 之前:那两条会把这一家改成关闭 / 未配置,而路由的总闸在动词分发之前。)
  //
  // ⚠️ **这条用例的样本换过三次,每次都是同一个教训**:2026-09-06(T06)原来打的是
  // `refund`,它实现之后守卫就变成了「退款必须永远拒」;当天改成 `promowin`,T07 把它实现了;
  // 又改成 `refreshtoken`,而 **T10 把它也实现了 —— 拒收名单于是空了**。
  //
  // 所以现在只打**一个永远不会实现的未知动词**,走路由 default 分支。
  // 这一条恰恰是 T10 最该验的那件事:**名单空了之后,default 那条路会不会变成死代码**。
  // 它不会 —— `default` 的触发条件是「action 不在 switch 里」,与那个集合无关。
  // 集合空了的代价只有一样:日志措辞恒为「未知动词」。功能一点没变。
  const unsupBefore = await readUnsupportedTotal();
  const jBefore8 = await journals(t.id);
  const unknown = await call('nosuchverb', { ...base, PlayerCode: alice.id, TransactionId: 'EHX-1' });
  assert.equal(unknown.status, 200, '⑧ 未实现动词:HTTP 仍是 200,业务结果在 Code');
  assert.equal(unknown.Code, 906, `⑧ 未知动词必须回 906 UnsupportedAction,实际 ${unknown.Code}`);
  const unsupAfter = await readUnsupportedTotal();
  assert.equal(unsupAfter.total, unsupBefore.total + 1, '⑧ **拒收要落计数** —— 只回 906 而没人看得见,等于当年那行 console.log');
  assert.equal(unsupAfter.byVerb.nosuchverb ?? 0, (unsupBefore.byVerb.nosuchverb ?? 0) + 1, '⑧ 未知动词各自计数(byVerb.nosuchverb +1)');
  assert.equal(await journals(t.id), jBefore8, '⑧ 被拒动词零新增分录');
  assert.equal(
    await prisma.providerTransaction.count({ where: { provider: ELITEHUBZ_PROVIDER, tenantId: t.id, txRef: { contains: 'EHX-1' } } }), 0,
    '⑧ 被拒动词零落库',
  );
  ok('⑧ 拒收名单空了之后,未知动词 nosuchverb 仍走 default:906 拒 + 计数 + 零资金副作用(default 没有变成死代码)');

  await refundScenarios(t.id, gMain.code, pass);
  await unanchoredScenarios(pass);
  await fundsHoldReadScenarios(pass);
  await negativeBalanceWriteScenarios(pass);
  await refreshTokenScenarios(pass);
  await dualKeyScenarios(t.id, alice.id, gMain.code);
  await clockSkewScenarios();
  await t11WalletScenarios(t.id, gMain.code, pass);
  await t11DoubleCompleteScenarios(pass);
  await pushVoidScenarios(pass);
  await t11ProbeClockScenario();

  // ── ⑥ 供应商开关关闭:拒新局、放行结清 ───────────────────────────────────
  const tokenOff = await mintToken(t.id, alice.id, gMain.code);
  await configureIntegration(ELITEHUBZ_PROVIDER, { values: EH_VALUES, enabled: false, disabledReason: 'maintenance' }, 'e2e-elitehubz');
  const authOff = await call('auth', { AuthToken: tokenOff });
  assert.equal(authOff.Code, 905, '⑥ 关闭后新会话认证被拒(业务码,不是 500)');
  assert.equal(authOff.status, 200, '⑥ 关闭后仍是 HTTP 200');
  const betOff = await call('deduct', { ...base, PlayerCode: alice.id, Type: 1, GameRoundId: 'ROFF', TransactionId: 'EHB-OFF', Amount: '5.00' });
  assert.equal(betOff.Code, 905, `⑥ 关闭后新注被拒,实际 ${betOff.Code} ${betOff.Message}`);
  assert.equal(await prisma.providerTransaction.count({ where: { provider: ELITEHUBZ_PROVIDER, txRef: 'E2EEH:ROFF:EHB-OFF:1' } }), 0, '⑥ 被拒的新注零落库');
  const balBeforeOffWin = await balanceOf(t.id, alice.id);
  const winOff = await call('win', { ...base, PlayerCode: alice.id, Type: 2, GameRoundId: 'R1', TransactionId: 'EHW-OFF', Amount: '7.00' });
  assert.equal(winOff.Code, 0, `⑥ **关闭后在飞的局照常派彩**,实际 ${winOff.Code} ${winOff.Message}`);
  assert.equal(await balanceOf(t.id, alice.id), balBeforeOffWin + CENTS(7), '⑥ 关闭期间派彩真的入账');
  const compOff = await call('complete', { ...base, PlayerCode: alice.id, Type: 6, GameRoundId: 'R1', TransactionId: 'EHC-OFF' });
  assert.equal(compOff.Code, 0, '⑥ 关闭后「结算完成」照常受理');
  await configureIntegration(ELITEHUBZ_PROVIDER, { values: EH_VALUES, enabled: true }, 'e2e-elitehubz');
  const authOn = await call('auth', { AuthToken: tokenOff });
  assert.equal(authOn.Code, 0, `⑥ 重新启用后应立即恢复,实际 ${authOn.Code} ${authOn.Message}`);
  ok('⑥ 供应商开关关闭:新会话认证与下注被拒(905)、派彩与结算完成仍入账、开回来立刻恢复');

  // ── ⑦ 验签失败 / 时戳超窗 / 未配置:各自被拒,回业务码而不是 500 ───────────
  const probe = { ...base, PlayerCode: alice.id, SessionToken: 'x' };
  const badSign = await call('balance', probe, { badSign: true });
  assert.equal(badSign.status, 200, '⑦ 验签失败仍是 HTTP 200(非 200 会触发对方重试风暴)');
  assert.equal(badSign.Code, 907, `⑦ 签名不符 → 907,实际 ${badSign.Code}`);
  const wrongKey = await call('balance', probe, { key: 'eh-e2e-WRONG-key' });
  assert.equal(wrongKey.Code, 907, '⑦ 用别的密钥签 → 907');
  const tooOld = await call('balance', probe, { ts: String(Date.now() - 130_000) });
  assert.equal(tooOld.Code, 907, '⑦ 时戳超窗(早 130s > ±120s)→ 907');
  const tooNew = await call('balance', probe, { ts: String(Date.now() + 130_000) });
  assert.equal(tooNew.Code, 907, '⑦ 时戳超窗(晚 130s)→ 907');
  const inWindow = await call('balance', probe, { ts: String(Date.now() - 90_000) });
  assert.equal(inWindow.Code, 0, '⑦ 窗口之内(早 90s)必须放行 —— 否则上面四条可能只是"什么都拒"');

  // 未配置:清掉必填的签名密钥(写入口要求先关闭连接才允许清空必填项)。
  await configureIntegration(ELITEHUBZ_PROVIDER, { values: { ...EH_VALUES, apiKey: '' }, enabled: false, disabledReason: 'maintenance' }, 'e2e-elitehubz');
  const unconf = await call('balance', probe);
  assert.equal(unconf.status, 200, '⑦ 未配置时仍是 HTTP 200,不是 500');
  assert.equal(unconf.Code, -1, '⑦ 未配置 → 业务码 -1');
  assert.equal(unconf.Message, 'not_available', '⑦ 未配置的原因要说得出来(not_available)');
  ok('⑦ 拒绝面:错签名/错密钥/超窗两侧各 907、窗口内放行、未配置回 -1,全部 HTTP 200 而非 500');

  console.log(`\n✅ EliteHubz 钱包 E2E 通过(${passed} 组断言)\n`);
}


// ── 退款族(T06,2026-09-06)· 场景 ⑨–⑮ ────────────────────────────────────────
//
// 判定本身在纯层 `src/lib/ehRefundSpec.ts`,已有单测按对方文档四个 Explainer 逐条复算。
// **这一段验的是接线**:纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)——
// 所以这里走真 HTTP、真签名、真账本,每条各自独立断言,不合并。
async function refundScenarios(tenantId: string, gameCode: string, pass: string) {
  const base = { GameCode: G_MAIN, Currency: 'USD' };
  const VENDOR = 'E2EEH'; // 幂等锚的厂商段(= ehVendorOf('E2EEH_MAIN'))
  const mkUser = async (name: string, dollars: number) => {
    const u = await prisma.user.create({ data: { tenantId, username: name, passwordHash: pass } });
    await fund(tenantId, u.id, dollars);
    return u;
  };
  const bet = (p: string, round: string, tx: string, amount: string) =>
    call('deduct', { ...base, PlayerCode: p, Type: 1, GameRoundId: round, TransactionId: tx, Amount: amount });
  const win = (p: string, round: string, tx: string, amount: string, complete = true) =>
    call('win', { ...base, PlayerCode: p, Type: 2, GameRoundId: round, TransactionId: tx, Amount: amount, CompleteRound: complete });
  const holdOf = (id: string) =>
    prisma.user.findUnique({ where: { id }, select: { fundsHoldReason: true, fundsHoldAt: true, fundsHoldBy: true } });

  // ── ⑨ Type 4 取消整局:退本金 **并且** 收回已派出的彩金,余额可以变负 ──────────
  //
  // 对方 §2.12 的示例写得很清楚是 `(+10 −50)`。只退本金的话玩家白拿那 50 ——
  // 而账目仍然是平的、零报错,这正是「静默多发」最典型的形态。
  const r9 = await mkUser('eh-r9', 100);
  assert.equal((await bet(r9.id, 'R9', 'EHB9', '40.00')).Code, 0, '⑨ 布景:先下一注 $40');
  assert.equal((await win(r9.id, 'R9', 'EHW9', '150.00')).Code, 0, '⑨ 布景:再派彩 $150');
  // 把赢来的钱花掉一部分,取消时才够不上 —— 负余额正是这么产生的。
  assert.equal((await bet(r9.id, 'R9B', 'EHB9B', '200.00')).Code, 0, '⑨ 布景:在另一局把赢来的钱花掉 $200');
  assert.equal(await balanceOf(tenantId, r9.id), CENTS(10), '⑨ 布景:取消之前余额 $10');

  const cancel = await call('refund', { ...base, PlayerCode: r9.id, Type: 4, GameRoundId: 'R9', TransactionId: 'EHR9', Amount: '0.00' });
  assert.equal(cancel.status, 200, '⑨ 退款:HTTP 恒 200');
  assert.equal(cancel.Code, 0, `⑨ 取消整局必须受理,实际 ${cancel.Code} ${cancel.Message}`);
  assert.equal(usd(cancel.Value?.StartBalance), 10, '⑨ 回给对方的 StartBalance = 取消前余额 $10');
  assert.equal(usd(cancel.Value?.EndBalance), -100, '⑨ 回给对方的 EndBalance = $-100(+40 −150)');
  assert.equal(await balanceOf(tenantId, r9.id), CENTS(-100),
    '⑨ **账实相符**:退本金 $40 + 收回派彩 $150,余额被压成 $-100(对方 §2.7 明写 negative balance supported)');
  const rows9 = await roundRows(tenantId, r9.id, 'R9');
  assert.deepEqual(
    rows9.map((r) => `${r.type}:${Number(r.amount) / 100}`).sort(),
    ['BET:40', 'REFUND:40', 'WIN:150', 'WINBACK:150'],
    '⑨ 两条腿各落一行:退本金记 REFUND、收回派彩记 WINBACK(方向由 type 承担,金额恒正)',
  );
  assert.equal(rows9.find((r) => r.type === 'REFUND')?.referenceTxRef, `${VENDOR}:R9:EHB9:1`, '⑨ 退本金那条回指原 BET');
  assert.equal(rows9.find((r) => r.type === 'WINBACK')?.referenceTxRef, `${VENDOR}:R9:EHW9:2`, '⑨ 收回派彩那条回指原 WIN');
  const p9 = await prisma.posting.findMany({ where: { journalEntry: { tenantId } }, select: { amount: true } });
  assert.equal(p9.reduce((a, r) => a + r.amount, 0n), 0n, '⑨ 借贷仍相抵(负余额不等于账不平)');
  // **欠款信号**(T22):余额跌到平台默认阈值 −$100 以下 → 当场挂 `negative_balance`。
  // 这一条走的是**真实路径**(下注 → 派彩 → 对方取消整局),不是夹具直接写库 ——
  // 写方接错地方的话,判定层与读方的测试全绿而生产上永远进不去这一档(T08 报出的正是这个)。
  const h9 = await holdOf(r9.id);
  assert.equal(h9?.fundsHoldReason, 'negative_balance',
    '⑨ 玩家欠了平台 $100,却没有任何人会知道 —— 这一档在生产上就是永远进不去');
  assert.equal(h9?.fundsHoldBy, 'system:negative_balance', '⑨ 挂上的人要写明是系统按哪一档挂的');
  assert.ok(h9?.fundsHoldAt, '⑨ 没记挂上的时刻 ——「他从什么时候开始提不了现」查不出来');
  const f9 = await prisma.riskFlag.findMany({ where: { tenantId, userId: r9.id, type: 'negative_balance' } });
  assert.equal(f9.length, 1, `⑨ 风控标记应当恰好一条,实际 ${f9.length} —— 运营的处置入口就是它`);
  assert.equal(f9[0].severity, 'MEDIUM', '⑨ 欠款恰好等于阈值($100),不到 4 倍 —— 全报 HIGH 的话运营分不出先追哪一个');
  assert.equal((f9[0].detail as Record<string, unknown>).source, 'eh_refund', '⑨ 标记没说这笔欠款是怎么来的');
  assert.equal(
    await prisma.auditLog.count({ where: { tenantId, targetId: r9.id, action: 'user.funds_hold.enter' } }), 1,
    '⑨ 挂上保护态没有写审计 ——「他什么时候被冻的、因为哪一笔」事后查不出来');
  ok('⑨ Type 4 取消整局:退本金 $40 + 收回派彩 $150 → 余额 $10 → $-100,两条腿各回指原行,借贷相抵,'
    + '并当场挂上 negative_balance + 风控标记(MEDIUM)+ 审计');

  // ── ⑩ 负余额期间玩家一切扣款一律拒(P-6),**由账本防穿透直接挡住** ──────────
  //
  // 账本不变量(借记不得使余额转负)天然保证 —— 但**必须有一条用例真的走到它**,
  // 否则将来谁给下注路径加一个 allowNegative,这条闸就没了,而账目照样是平的。
  //
  // ⚠️ **这里换了个玩家,理由要写清**(2026-09-06,T22):r9 现在被 `negative_balance`
  // 冻着,他的扣款会在**保护态读方**那里先回 202,**根本走不到账本**。拿他来测的话,
  // 这条断言表面还在,实际验的是另一道闸 —— 而账本那道从此零覆盖(纪律 ②‴:
  // 纵深防御会让上层守卫掩盖下层守卫的缺失,被掩盖的那道往往正是重构后唯一还在的那道)。
  //
  // 顺带这条也是**「负得不到阈值不许挂」**的正面用例:−$30 没跌破 −$100,
  // 一定不能挂保护态 ——「正常的不许黄」与「该黄的要黄」一样重要。
  const r10 = await mkUser('eh-r10', 100);
  assert.equal((await bet(r10.id, 'R10', 'EHB10', '10.00')).Code, 0, '⑩ 布景:下一注 $10');
  assert.equal((await win(r10.id, 'R10', 'EHW10', '60.00')).Code, 0, '⑩ 布景:派彩 $60');
  assert.equal((await bet(r10.id, 'R10B', 'EHB10B', '130.00')).Code, 0, '⑩ 布景:在另一局花掉 $130');
  assert.equal(await balanceOf(tenantId, r10.id), CENTS(20), '⑩ 布景:取消之前余额 $20');
  const c10 = await call('refund', { ...base, PlayerCode: r10.id, Type: 4, GameRoundId: 'R10', TransactionId: 'EHR10', Amount: '0.00' });
  assert.equal(c10.Code, 0, `⑩ 布景:取消整局必须受理,实际 ${c10.Code} ${c10.Message}`);
  assert.equal(await balanceOf(tenantId, r10.id), CENTS(-30), '⑩ 布景:$20 +$10 −$60 = $-30');
  assert.equal((await holdOf(r10.id))?.fundsHoldReason, null,
    '⑩ 欠 $30、阈值 $100 就把人挂上了 —— 风控页会被小额欠款淹掉,真信号埋在里面');
  assert.equal(
    await prisma.riskFlag.count({ where: { tenantId, userId: r10.id, type: 'negative_balance' } }), 0,
    '⑩ 没跌破阈值却落了风控标记 ——「正常的不许黄」');

  const denied = await bet(r10.id, 'R10C', 'EHB10C', '1.00');
  assert.equal(denied.Code, 301, `⑩ 余额为负时再下注必须回 301(账本防穿透),实际 ${denied.Code} ${denied.Message}`);
  assert.equal(await balanceOf(tenantId, r10.id), CENTS(-30), '⑩ 被拒的注一分没动');
  assert.equal(
    await prisma.providerTransaction.count({ where: { provider: ELITEHUBZ_PROVIDER, tenantId, txRef: `${VENDOR}:R10C:EHB10C:1` } }), 0,
    '⑩ 被拒的注零落库',
  );
  ok('⑩ 负余额但**未跌破阈值**:不挂保护态、不落标记,而扣款仍被账本防穿透 301 拒,零落库');

  // ── ⑪ Type 9 取消指定交易 + Type 17 Unsettle 多笔与超额 ──────────────────────
  const r11 = await mkUser('eh-r11', 100);
  assert.equal((await bet(r11.id, 'R11', 'EHB11a', '10.00')).Code, 0, '⑪ 布景:同一局第一注 $10');
  assert.equal((await bet(r11.id, 'R11', 'EHB11b', '20.00')).Code, 0, '⑪ 布景:同一局第二注 $20');
  assert.equal((await win(r11.id, 'R11', 'EHW11', '50.00')).Code, 0, '⑪ 布景:派彩 $50');
  assert.equal(await balanceOf(tenantId, r11.id), CENTS(120), '⑪ 布景:余额 $120');

  // Type 9:只退 `OriginalTransactionId` 指的那一笔(对方给的是**它自己的**交易号,
  // 与我方的锚 `{厂商}:{局号}:{交易号}:{类型}` 不是同一个串 —— 接错的表现是永远「找不到原交易」)。
  const c9a = await call('refund', { ...base, PlayerCode: r11.id, Type: 9, GameRoundId: 'R11', TransactionId: 'EHR11a', OriginalTransactionId: 'EHB11a', Amount: '0.00' });
  assert.equal(c9a.Code, 0, `⑪ Type 9 退指定的那一注,实际 ${c9a.Code} ${c9a.Message}`);
  assert.equal(await balanceOf(tenantId, r11.id), CENTS(130), '⑪ Type 9:只退了 $10,另一注 $20 没动');
  const dup9 = await call('refund', { ...base, PlayerCode: r11.id, Type: 9, GameRoundId: 'R11', TransactionId: 'EHR11a2', OriginalTransactionId: 'EHB11a', Amount: '0.00' });
  assert.equal(dup9.Code, 905, '⑪ Type 9 对已退完的那一注再退一次 → 拒');
  assert.match(String(dup9.Message), /already_reversed/, '⑪ 拒绝原因要说得出是「已冲干净」,而不是含糊的参数错');
  assert.equal(await balanceOf(tenantId, r11.id), CENTS(130), '⑪ 被拒的第二次一分没退');

  // Type 17:Amount 恒负、可分多笔,合计不超该笔未收回部分。
  const over17 = await call('refund', { ...base, PlayerCode: r11.id, Type: 17, GameRoundId: 'R11', TransactionId: 'EHR11x', OriginalTransactionId: 'EHW11', Amount: '-60.00' });
  assert.equal(over17.Code, 905, '⑪ Unsettle 超过该笔派彩 → 拒');
  assert.match(String(over17.Message), /exceeds_remaining/, '⑪ 超额的原因要点名「超过未收回部分」');
  const pos17 = await call('refund', { ...base, PlayerCode: r11.id, Type: 17, GameRoundId: 'R11', TransactionId: 'EHR11y', OriginalTransactionId: 'EHW11', Amount: '20.00' });
  assert.equal(pos17.Code, 905, '⑪ Unsettle 的 Amount 必须为负(对方 §2.7)—— 正数要拒,不能照它发');
  const u1 = await call('refund', { ...base, PlayerCode: r11.id, Type: 17, GameRoundId: 'R11', TransactionId: 'EHR11c', OriginalTransactionId: 'EHW11', Amount: '-20.00' });
  assert.equal(u1.Code, 0, `⑪ Unsettle 第一笔 $20,实际 ${u1.Code} ${u1.Message}`);
  const u2 = await call('refund', { ...base, PlayerCode: r11.id, Type: 17, GameRoundId: 'R11', TransactionId: 'EHR11d', OriginalTransactionId: 'EHW11', Amount: '-30.00' });
  assert.equal(u2.Code, 0, '⑪ Unsettle 第二笔 $30,两笔合计恰好等于原派彩 $50 —— 边界要放行');
  assert.equal(await balanceOf(tenantId, r11.id), CENTS(80), '⑪ 两笔收回后余额 $130 − $50 = $80');
  const u3 = await call('refund', { ...base, PlayerCode: r11.id, Type: 17, GameRoundId: 'R11', TransactionId: 'EHR11e', OriginalTransactionId: 'EHW11', Amount: '-10.00' });
  assert.equal(u3.Code, 905, '⑪ **第三笔必须拒** —— 锁内 Σ 复检没接上的话这里会双退');
  assert.equal(await balanceOf(tenantId, r11.id), CENTS(80), '⑪ 第三笔一分没退');
  ok('⑪ Type 9 只退指定那一注($10)、重退被拒;Type 17 超额拒 / 正数拒 / 两笔合计=原派彩放行 / 第三笔拒');

  // ── ⑫ Type 8 Adjust 与 Type 11 Release reserve ─────────────────────────────
  const r12 = await mkUser('eh-r12', 50);
  const unsup12a = await readUnsupportedTotal();
  const negAdj = await call('refund', { ...base, PlayerCode: r12.id, Type: 8, GameRoundId: 'R12', TransactionId: 'EHR12a', Amount: '-5.00' });
  assert.equal(negAdj.Code, 0, `⑫ Adjust 负数是扣款,必须遵循对方的 Amount,实际 ${negAdj.Code} ${negAdj.Message}`);
  assert.equal(await balanceOf(tenantId, r12.id), CENTS(45), '⑫ Adjust −$5 真的扣掉了');
  const adjRow = (await roundRows(tenantId, r12.id, 'R12')).find((r) => r.txRef === `${VENDOR}:R12:EHR12a:8`);
  assert.equal(adjRow?.type, 'ADJUST', '⑫ 无锚调整落 ADJUST 行 —— 它既不是下注也不是派彩,不进任何营业额口径');
  assert.equal(adjRow?.referenceTxRef, null, '⑫ 无锚调整没有回指(它本来就没有前置交易)');

  // **Adjust 正数不再拒收**(T07):它没有前置下注,与 `/wallet` Credit 是同一类风险,
  // 所以走同一道阈值闸 —— 未超阈时照常入账,并落 `CREDIT` 行(**不是 ADJUST**:
  // 两条路的日累计必须进同一个桶,分两个字面值的话闸实际被抬高一倍)。
  const posAdj = await call('refund', { ...base, PlayerCode: r12.id, Type: 8, GameRoundId: 'R12', TransactionId: 'EHR12b', Amount: '5.00' });
  assert.equal(posAdj.Code, 0, `⑫ Adjust 正数走阈值闸后必须受理,实际 ${posAdj.Code} ${posAdj.Message}`);
  assert.equal(await balanceOf(tenantId, r12.id), CENTS(50), '⑫ Adjust +$5 真的进账了($45 → $50)');
  const posRow = (await roundRows(tenantId, r12.id, 'R12')).find((r) => r.txRef === `${VENDOR}:R12:EHR12b:8`);
  assert.equal(posRow?.type, 'CREDIT', '⑫ Adjust 正数落 CREDIT 行 —— 与 /wallet Credit 同一个日累计桶');
  const posHold = await prisma.user.findUnique({ where: { id: r12.id }, select: { fundsHoldReason: true } });
  assert.equal(posHold?.fundsHoldReason, null, '⑫ $5 远在阈值之内,不该把玩家冻住');

  const reserve = await call('refund', { ...base, PlayerCode: r12.id, Type: 11, GameRoundId: 'R12', TransactionId: 'EHR12c', Amount: '0.00' });
  assert.equal(reserve.Code, 906, `⑫ Release reserve 属 Reserve 流,我方不做 → 906,实际 ${reserve.Code}`);
  const unsup12b = await readUnsupportedTotal();
  // 逐个动词各一条,不合并 —— 「未实现动词」的计数按 `action#Type` 分得开才有用:
  // 运营要回答的问题是「对方在用哪个能力」,并成一条 `refund` 就答不了。
  assert.equal(unsup12b.byVerb['refund#8'] ?? 0, unsup12a.byVerb['refund#8'] ?? 0,
    '⑫ Adjust 正数**不该**再进未实现动词计数 —— 它已经实现了,还计数的话运营会照着去补一个已有的能力');
  assert.equal(unsup12b.byVerb['refund#11'] ?? 0, (unsup12a.byVerb['refund#11'] ?? 0) + 1, '⑫ Release reserve 要落进 byVerb["refund#11"]');
  assert.equal(unsup12b.total, unsup12a.total + 1, '⑫ 总计数只 +1(只剩 Release reserve 一样没实现)');
  assert.equal(
    await prisma.providerTransaction.count({ where: { provider: ELITEHUBZ_PROVIDER, tenantId, txRef: `${VENDOR}:R12:EHR12c:11` } }), 0,
    '⑫ 被拒的 Release reserve 零落库',
  );
  ok('⑫ Adjust −$5 扣款放行(ADJUST 行)、Adjust +$5 走阈值闸入账(CREDIT 行)、Release reserve 仍拒 + 计数(refund#11)');

  // ⑫′ 预留金扣款(deduct Type 10)带着游戏商代号进来:拒 + 余额不动 + 计数记下是哪家
  // (2026-10-07 PO 定「用预留金方式的游戏商先下架」—— 下架按游戏商下,而「哪家在用」只有这里能答)
  const bal12 = await balanceOf(tenantId, r12.id);
  const unsup12c = await readUnsupportedTotal();
  const rsv = await call('deduct', { ...base, PlayerCode: r12.id, ProviderCode: 'E2ERSV', Type: 10, GameRoundId: 'R12R', TransactionId: 'EHR12r', Amount: '20.00' });
  assert.equal(rsv.Code, 906, `⑫′ 预留金扣款我方不做 → 906,实际 ${rsv.Code} ${rsv.Message}`);
  assert.equal(await balanceOf(tenantId, r12.id), bal12, '⑫′ 被拒的预留金扣款动了余额');
  const unsup12d = await readUnsupportedTotal();
  assert.equal(unsup12d.byVerb['deduct#10@E2ERSV'] ?? 0, (unsup12c.byVerb['deduct#10@E2ERSV'] ?? 0) + 1,
    '⑫′ 计数没记下是哪家游戏商(byVerb["deduct#10@E2ERSV"])—— 运营不知道该下架哪家');
  assert.equal(unsup12d.byVerb['deduct#10'] ?? 0, unsup12c.byVerb['deduct#10'] ?? 0, '⑫′ 带了游戏商代号却记成了不带厂商的 deduct#10');
  ok('⑫′ 预留金扣款(Type 10)带 ProviderCode:906 拒、余额不动、计数键 deduct#10@E2ERSV +1');

  // ── ⑬ 退款的幂等与撞号 ──────────────────────────────────────────────────────
  const r13a = await mkUser('eh-r13a', 100);
  const r13b = await mkUser('eh-r13b', 100);
  assert.equal((await bet(r13a.id, 'R13', 'EHB13a', '10.00')).Code, 0, '⑬ 布景:玩家 A 在 R13 下注');
  assert.equal((await bet(r13b.id, 'R13', 'EHB13b', '10.00')).Code, 0, '⑬ 布景:玩家 B 在同一个局号下注(局号只在对方那边唯一)');
  const ref13 = { ...base, Type: 4, GameRoundId: 'R13', TransactionId: 'EHR13', Amount: '0.00' };
  const first = await call('refund', { ...ref13, PlayerCode: r13a.id });
  assert.equal(first.Code, 0, '⑬ 布景:A 的取消受理');
  const jBefore13 = await journals(tenantId);
  const replay = await call('refund', { ...ref13, PlayerCode: r13a.id });
  assert.equal(replay.Code, 0, '⑬ 同笔重投:回业务码 0(首次结果),不是报错');
  assert.equal(usd(replay.Value?.StartBalance), usd(first.Value?.StartBalance), '⑬ 重投回放的是**首次**快照,不是此刻余额');
  assert.equal(usd(replay.Value?.EndBalance), usd(first.Value?.EndBalance), '⑬ 重投回放首次的退后余额');
  assert.equal(await journals(tenantId), jBefore13, '⑬ **重投零新增分录** —— 只断言「返回值对」不够');
  assert.equal(await balanceOf(tenantId, r13a.id), CENTS(100), '⑬ 重投后余额一分没动');

  const clash = await call('refund', { ...ref13, PlayerCode: r13b.id });
  assert.equal(clash.Code, 905, `⑬ 他人用过的 TransactionId 必须拒,实际 ${clash.Code} ${clash.Message}`);
  assert.match(String(clash.Message), /txRef_conflict/, '⑬ 拒绝原因必须点名撞号');
  assert.equal(await balanceOf(tenantId, r13b.id), CENTS(90), '⑬ **撞号方一分钱没退** —— 装成功就是告诉对方"已退",而我方一分没动');
  assert.equal(await journals(tenantId), jBefore13, '⑬ 撞号零新增分录');
  ok('⑬ 退款幂等:同笔重投回首次快照 + 账本零新增;他人 TransactionId 撞号 905 拒 + 零资金移动');

  // ── ⑭ 冲正后四样副作用都回退 + round.settled 不重发 ──────────────────────────
  //
  // 「少撤一样」是这一类里最贵的形态:不报错、不影响别的、只是多发了一笔钱。
  // 四样各一条断言,**不合并** —— 合并的话删掉其中一样照样绿(纪律 ②⁷)。
  const t3 = await prisma.tenant.create({
    data: {
      slug: `eh-e2e3-${Date.now()}`, name: 'EH E2E 副作用',
      // VIP 开着经验才会涨;门槛调到天上是为了不触发升级礼金(那会往夹具里塞一堆无关的行)。
      config: { vip: { enabled: true, tiers: [{ name: '青铜', xpThresholdCents: 0 }, { name: '白银', xpThresholdCents: 99_999_999 }] } },
    },
  });
  created.push(t3.id);
  await shelve(t3.id, gameCode);
  // 场馆行(T103):「系数按场馆定价」之后,**没归属到任何场馆的游戏系数按 0**(fail-closed,PO 已批)。
  // 不建这一行,下注一分经验都不涨,下面的前置当场红 —— 而脚本是串行的,⑮ 起全部不跑。
  // 🔴 **不许把经验那两条断言改成 0**(裁决 D-92):改了当场变绿,但「经验回退到 0」从此恒真,
  // 冲正回退经验这件事等于没验,也不会有任何东西提醒你少了什么。
  //
  // 建一行手工 `vendor` 行(假厂商 × 电子),而不是跑 `ensureAutoVenues`:后者按平台目录里
  // 此刻的全部三方游戏逐 (厂商, 一级) 建行,夹具就跟着测试库的目录漂;这里只要这一款落到一行。
  // 行价不配 → 系数取默认 100%,经验 = 注额。**要在任何回调之前建**:实例对这个新租户的
  // 场馆缓存第一次读就是冷读,建在前面就不用等缓存失效。
  const venueKey14 = 'e2eeh-vendor-egame';
  await createVenue(t3.id, { key: venueKey14, name: 'E2E 电子 × E2E 假厂商', rule: 'vendor', categoryKey: 'egame', vendorKey: E2E_VENDOR });
  // 前置(纪律「前置断言 = 夹具足够」):用生产的归属判定问「这款游戏**此刻**落在哪一行」,
  // 不看行建没建出来 —— 行的一级必须等于游戏的一级(`venueSpec.ts` 的 rowMatches 第一关),
  // 对不上时行照样建得出来、游戏照样未归属、经验照样 0。那时要说出是**夹具**不够,
  // 而不是甩一个 `0n !== 4000n` 让人去查计提代码。
  const owner14 = await venueOfGame(t3.id, gameCode, 'provider');
  assert.equal(
    owner14?.key, venueKey14,
    `⑭ 前置(夹具不够):游戏 ${gameCode} 没归属到本脚本建的场馆行 ${venueKey14}(实际 ${owner14?.key ?? '未归属'})`
    + ' —— 行的一级 / 厂商与目录行对不上,下注会按系数 0 算、不涨经验,下面「经验回退」验不到任何东西',
  );
  const eve = await prisma.user.create({ data: { tenantId: t3.id, username: 'eh-eve', passwordHash: pass } });
  const referrer = await prisma.user.create({ data: { tenantId: t3.id, username: 'eh-referrer', passwordHash: pass } });
  await fund(t3.id, eve.id, 100);
  // 打码:下注前先给一笔在途奖金,`recordWagering` 会用**生产侧的锚**建 WagerEntry。
  // 锚由生产代码自己拼(不是本脚本手写),所以这一条同时验了「计提侧与冲正侧的锚一致」。
  const grant = await prisma.bonusGrant.create({
    data: {
      tenantId: t3.id, userId: eve.id, currency: 'USD', amountCents: CENTS(50),
      wageringRequiredCents: CENTS(1000), status: 'ACTIVE', expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  const eveBet = { ...base, PlayerCode: eve.id, Type: 1, GameRoundId: 'R14', TransactionId: 'EHB14', Amount: '40.00' };
  assert.equal((await call('deduct', eveBet)).Code, 0, '⑭ 布景:下注 $40');
  assert.equal((await call('win', { ...base, PlayerCode: eve.id, Type: 2, GameRoundId: 'R14', TransactionId: 'EHW14', Amount: '10.00', CompleteRound: true })).Code, 0, '⑭ 布景:派彩 $10 并结算完成');
  const betTxRef = `${VENDOR}:R14:EHB14:1`;
  const anchor = `eh:${betTxRef}`;

  const g1 = await prisma.bonusGrant.findUnique({ where: { id: grant.id } });
  assert.equal(g1?.wageringProgressCents, CENTS(40), '⑭ 前置:下注真的推进了打码 $40 —— 没推进的话下面「回退」验不到任何东西');
  const u1x = await prisma.user.findUnique({ where: { id: eve.id }, select: { vipXp: true } });
  assert.equal(u1x?.vipXp, CENTS(40), '⑭ 前置:下注真的涨了 VIP 经验');
  assert.equal(await settledEvents(t3.id, G_MAIN, 'R14'), 1, '⑭ 前置:结算完成发过一条 round.settled');

  // 返水在生产里由**异步订阅者**计提(批投递 ≥15s),E2E 里不等它 —— 直接按生产侧逐字同源的锚造一行。
  // 返佣那一行是**切换前的旧逐局佣金行**(2026-09-17 起新佣金按天结算,不再写这张表;
  // 冲正件对存量旧行仍按整局锚冲掉,这一条守的就是它)。
  // 生产侧逐字同源的锚造一行。锚写错的话下面的断言会红,这正是它该有的行为。
  await prisma.referralEarning.create({
    data: {
      tenantId: t3.id, referrerId: referrer.id, refereeId: eve.id,
      roundId: `eh:${G_MAIN}:R14`, level: 1, currency: 'USD', amount: CENTS(3), basisBps: 500,
    },
  });
  await prisma.rebateAccrualLog.create({
    data: {
      tenantId: t3.id, userId: eve.id, anchor,
      grantedCents: CENTS(1), turnoverCents: CENTS(40), dateKey: '2026-09-06', groupKey: 'rt:egame', reversedBetCents: null,
    },
  });
  await prisma.rebateSettlement.create({
    data: {
      tenantId: t3.id, userId: eve.id, dateKey: '2026-09-06', groupKey: 'rt:egame',
      groupName: 'E2E 电子', mode: 'realtime', turnoverCents: CENTS(40), rebateCents: CENTS(1),
    },
  });

  const anomalyBefore = await prisma.analyticsEvent.count({ where: { tenantId: t3.id, type: 'reversal.anomaly' } });
  const rev = await call('refund', { ...base, PlayerCode: eve.id, Type: 4, GameRoundId: 'R14', TransactionId: 'EHR14', Amount: '0.00' });
  assert.equal(rev.Code, 0, `⑭ 取消整局必须受理,实际 ${rev.Code} ${rev.Message}`);

  const g2 = await prisma.bonusGrant.findUnique({ where: { id: grant.id } });
  assert.equal(g2?.wageringProgressCents, 0n, '⑭ ① 打码流水回退到 0 —— 注被撤销了,打码不能留着');
  const entry = await prisma.wagerEntry.findFirst({ where: { tenantId: t3.id, refKey: anchor } });
  assert.equal(entry?.outcome, 'REVERSED', '⑭ ① 打码锚行标成已冲正(锚由生产侧拼,拼不一样这一条会红)');
  const u2x = await prisma.user.findUnique({ where: { id: eve.id }, select: { vipXp: true } });
  assert.equal(u2x?.vipXp, 0n, '⑭ ② VIP 经验回退到 0');
  assert.equal(
    await prisma.referralEarning.count({ where: { tenantId: t3.id, roundId: `eh:${G_MAIN}:R14` } }), 0,
    '⑭ ③ 推广返佣按整局冲掉 —— 留着的话推广人能把一笔不算数的注的佣金领走',
  );
  const acc = await prisma.rebateAccrualLog.findFirst({ where: { tenantId: t3.id, anchor } });
  assert.equal(acc?.reversedBetCents, CENTS(40), '⑭ ④ 返水锚行记下已冲的水位(幂等靠它)');
  const settle = await prisma.rebateSettlement.findFirst({ where: { tenantId: t3.id, userId: eve.id, dateKey: '2026-09-06', groupKey: 'rt:egame' } });
  assert.equal(settle?.rebateCents, 0n, '⑭ ④ 返水计提额被精确减掉');
  assert.equal(settle?.turnoverCents, 0n, '⑭ ④ 有效打码额一并减掉');
  // **直接断言 `reverseRoundEffects` 的返回值**:它的 `failed` / 返水跳过计数一旦非空,
  // 调用侧的 `noteReversalAnomaly` 就会写一条 `reversal.anomaly` —— 零新增 = 四样都真撤成了。
  assert.equal(
    await prisma.analyticsEvent.count({ where: { tenantId: t3.id, type: 'reversal.anomaly' } }), anomalyBefore,
    '⑭ 冲正件报了失败 / 跳过 —— 有一样没撤成(留痕事件是它返回值的唯一出口)',
  );
  assert.equal(await settledEvents(t3.id, G_MAIN, 'R14'), 1, '⑭ **round.settled 不因冲正重发** —— 重发会让按局触发的活动把同一局再算一遍');
  assert.equal(await balanceOf(t3.id, eve.id), CENTS(100), '⑭ 账实相符:退本金 $40 + 收回派彩 $10 → 回到 $100');
  ok('⑭ 冲正四样逐样回退(打码 0 / 经验 0 / 返佣行删除 / 返水精确减)+ 零异常留痕 + round.settled 不重发');

  // ── ⑮ 对方文档四个 Explainer 走 HTTP 全链路 ────────────────────────────────
  //
  // 这与 `test/ehRefundSpec.test.ts` 不是一回事:那边验判定,这边验**接线**。
  // 四条各一个玩家、各一条独立断言,最终数字必须与对方文档写的一模一样。

  // E1(§2.7 Normal resettle flow):bet 10 → win 50 → resettle 100(先退 50 再派 100)→ 总赢 100
  const e1 = await mkUser('eh-e1', 100);
  assert.equal((await bet(e1.id, 'RE1', 'E1B', '10.00')).Code, 0, 'E1 布景:下注 $10');
  assert.equal((await win(e1.id, 'RE1', 'E1W', '50.00')).Code, 0, 'E1 布景:派彩 $50');
  const e1r = await call('win', { ...base, PlayerCode: e1.id, Type: 3, GameRoundId: 'RE1', TransactionId: 'E1R', Amount: '100.00', RefundPreviousWin: true, CompleteRound: true });
  assert.equal(e1r.Code, 0, `E1 Resettle 必须受理,实际 ${e1r.Code} ${e1r.Message}`);
  assert.equal(usd(e1r.Value?.EndBalance), 190, 'E1:Resettle 一步之内 −50 +100,余额 $140 → $190');
  assert.equal(await balanceOf(tenantId, e1.id), CENTS(190), 'E1 账实相符:$100 − 10 + 50 − 50 + 100 = $190');
  const e1rows = await roundRows(tenantId, e1.id, 'RE1');
  const e1Win = e1rows.filter((r) => r.type === 'WIN').reduce((a, r) => a + r.amount, 0n)
    - e1rows.filter((r) => r.type === 'WINBACK').reduce((a, r) => a + r.amount, 0n);
  assert.equal(e1Win, CENTS(100), 'E1:**总赢 = 100**(对方文档写死的那个数)');

  // E2(§2.7 Unsettle before settle flow):bet 10 → win 30 → unsettle −30 → resettle 100(不退前一笔)→ 总赢 100
  const e2 = await mkUser('eh-e2', 100);
  assert.equal((await bet(e2.id, 'RE2', 'E2B', '10.00')).Code, 0, 'E2 布景:下注 $10');
  assert.equal((await win(e2.id, 'RE2', 'E2W', '30.00')).Code, 0, 'E2 布景:派彩 $30');
  const e2u = await call('refund', { ...base, PlayerCode: e2.id, Type: 17, GameRoundId: 'RE2', TransactionId: 'E2U', OriginalTransactionId: 'E2W', Amount: '-30.00' });
  assert.equal(e2u.Code, 0, `E2 Unsettle 必须受理,实际 ${e2u.Code} ${e2u.Message}`);
  const e2r = await call('win', { ...base, PlayerCode: e2.id, Type: 3, GameRoundId: 'RE2', TransactionId: 'E2R', Amount: '100.00', RefundPreviousWin: false, CompleteRound: true });
  assert.equal(e2r.Code, 0, `E2 Resettle(不退前一笔)必须受理,实际 ${e2r.Code} ${e2r.Message}`);
  assert.equal(await balanceOf(tenantId, e2.id), CENTS(190), 'E2 账实相符:$100 − 10 + 30 − 30 + 100 = $190');
  const e2rows = await roundRows(tenantId, e2.id, 'RE2');
  const e2Win = e2rows.filter((r) => r.type === 'WIN').reduce((a, r) => a + r.amount, 0n)
    - e2rows.filter((r) => r.type === 'WINBACK').reduce((a, r) => a + r.amount, 0n);
  assert.equal(e2Win, CENTS(100), 'E2:**总赢 = 100**');
  ok('⑮ Explainer 1/2(§2.7 两条 resettle 流)走 HTTP 全链路:总赢各 $100,与对方文档逐字一致');

  // E3(§2.12 Scenario A,RestorePrevWin=true):余额 10 → bet 10 → win 50 → cancel → reopen(恢复派彩)→ 余额 50
  const e3 = await mkUser('eh-e3', 10);
  assert.equal((await bet(e3.id, 'RE3', 'E3B', '10.00')).Code, 0, 'E3 布景:下注 $10(余额归零)');
  assert.equal((await win(e3.id, 'RE3', 'E3W', '50.00')).Code, 0, 'E3 布景:派彩 $50');
  assert.equal((await call('refund', { ...base, PlayerCode: e3.id, Type: 4, GameRoundId: 'RE3', TransactionId: 'E3C', Amount: '0.00' })).Code, 0, 'E3 布景:取消整局(+10 −50)');
  assert.equal(await balanceOf(tenantId, e3.id), CENTS(10), 'E3 中途:取消后回到 $10(对方文档第 3 步)');
  // `/reopenround` **没有 GameCode 字段**(对方 §2.12 的请求表)—— 游戏码要从我方库内该局反查。
  const e3o = await call('reopenround', { Currency: 'USD', PlayerCode: e3.id, Type: 18, GameRoundId: 'RE3', TransactionId: 'E3O', Remark: 'e2e', RestorePrevWin: true });
  assert.equal(e3o.Code, 0, `E3 重开局必须受理(且要在没有 GameCode 的情况下认得出是哪一局),实际 ${e3o.Code} ${e3o.Message}`);
  assert.equal(usd(e3o.Value?.EndBalance), 50, 'E3:重开一步之内 −10 +50');
  assert.equal(await balanceOf(tenantId, e3.id), CENTS(50), 'E3:**最终余额 $50**(对方 §2.12 Scenario A 写死的那个数)');

  // E4(§2.12 Scenario B,RestorePrevWin=false):同上但不恢复派彩 → 余额 0
  const e4 = await mkUser('eh-e4', 10);
  assert.equal((await bet(e4.id, 'RE4', 'E4B', '10.00')).Code, 0, 'E4 布景:下注 $10');
  assert.equal((await win(e4.id, 'RE4', 'E4W', '50.00')).Code, 0, 'E4 布景:派彩 $50');
  assert.equal((await call('refund', { ...base, PlayerCode: e4.id, Type: 4, GameRoundId: 'RE4', TransactionId: 'E4C', Amount: '0.00' })).Code, 0, 'E4 布景:取消整局');
  const e4o = await call('reopenround', { Currency: 'USD', PlayerCode: e4.id, Type: 18, GameRoundId: 'RE4', TransactionId: 'E4O', Remark: 'e2e', RestorePrevWin: false });
  assert.equal(e4o.Code, 0, `E4 重开局必须受理,实际 ${e4o.Code} ${e4o.Message}`);
  assert.equal(await balanceOf(tenantId, e4.id), 0n, 'E4:**最终余额 $0**(对方 §2.12 Scenario B 写死的那个数)');
  // 对照:没被取消过的局不许重开 —— 少了这道锚,重开等于凭空扣一笔本金。
  const e4x = await mkUser('eh-e4x', 50);
  assert.equal((await bet(e4x.id, 'RE4X', 'E4XB', '10.00')).Code, 0, 'E4 对照布景:下一注,但不取消');
  const e4xo = await call('reopenround', { Currency: 'USD', PlayerCode: e4x.id, Type: 18, GameRoundId: 'RE4X', TransactionId: 'E4XO', Remark: 'e2e', RestorePrevWin: true });
  assert.equal(e4xo.Code, 905, `E4 对照:没被取消过的局重开必须拒,实际 ${e4xo.Code} ${e4xo.Message}`);
  assert.match(String(e4xo.Message), /not_cancelled/, 'E4 对照:拒绝原因要点名「这一局没被取消过」');
  assert.equal(await balanceOf(tenantId, e4x.id), CENTS(40), 'E4 对照:被拒的重开一分没扣');
  ok('⑮ Explainer 3/4(§2.12 重开局两种 RestorePrevWin)走 HTTP 全链路:余额 $50 / $0,且未取消的局重开被拒');
}

// ── 无锚入账(T07,2026-09-06)· 场景 ⑯–㉓ ────────────────────────────────────
//
// 对方可以在**没有任何前置下注**的情况下改玩家余额(`/wallet` 15/16 · `/promowin` 14 ·
// `/refund` Type 8 Adjust 正数)。判定在三个纯层(`unanchoredCreditSpec` / `fundsHoldSpec` /
// `unanchoredCreditDay`),**这一段验的是接线**:钱有没有真进来、人有没有真被冻住、
// 留痕有没有真落下 —— 纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
//
// ⚠️ 每条独立断言,**不合并**:合并成「至少有一条冻住了」的话,漏掉其中一条照样绿(纪律 ②⁷)。
//
// **日期在本脚本里自己算**(与签名器同一条理由):直接 import 生产的 `ehDateKeyUtc`,
// 日界口径改错时两边一起错、E2E 照样绿。这里手写一份 GMT+0 日键。
async function unanchoredScenarios(pass: string) {
  const utcDay = (d: Date) => d.toISOString().slice(0, 10);
  const base = { GameCode: G_MAIN, Currency: 'USD' };

  const mkTenant = async (tag: string, config: Prisma.InputJsonValue = {}) => {
    const t = await prisma.tenant.create({ data: { slug: `eh-un-${tag}-${Date.now()}`, name: `EH 无锚 ${tag}`, config } });
    created.push(t.id);
    await shelve(t.id, ehCode(G_MAIN));
    return t;
  };
  const mkUser = async (tenantId: string, name: string, dollars: number) => {
    const u = await prisma.user.create({ data: { tenantId, username: `${name}-${Date.now()}`, passwordHash: pass } });
    if (dollars > 0) await fund(tenantId, u.id, dollars);
    return u;
  };
  /** `/wallet`:方向由 Type 表达(16 加 / 15 扣),Amount 恒正。 */
  const wallet = (p: string, type: 15 | 16, tx: string, amount: string, extra: Record<string, unknown> = {}) =>
    call('wallet', { ...base, PlayerCode: p, Type: type, TransactionId: tx, Amount: amount, TransactionDate: new Date().toISOString(), ...extra });
  /** `/promowin`:方向由金额符号表达。 */
  const promowin = (p: string, tx: string, amount: string, extra: Record<string, unknown> = {}) =>
    call('promowin', { ...base, PlayerCode: p, Type: 14, TransactionId: tx, Amount: amount, TransactionDate: new Date().toISOString(), ...extra });

  /** 无锚入账的幂等锚。带 GameCode 时厂商段是 `E2EEH`;不带时回落 `EH`(下面 ⑯ 各测一次)。 */
  const unRef = (tx: string, type: number, vendor = 'E2EEH') => `${vendor}::${tx}:${type}`;

  const holdOf = (id: string) =>
    prisma.user.findUnique({ where: { id }, select: { fundsHoldReason: true, fundsHoldAt: true, fundsHoldBy: true } });
  const flagsOf = (tenantId: string, userId: string) =>
    prisma.riskFlag.findMany({ where: { tenantId, userId, type: 'unanchored_credit' }, orderBy: { createdAt: 'asc' } });
  const holdAudits = (tenantId: string, userId: string) =>
    prisma.auditLog.count({ where: { tenantId, targetId: userId, action: 'user.funds_hold.enter' } });

  const tDef = await mkTenant('def'); // 不配任何覆盖 → 用平台默认($500 / $2000)

  // ── ⑯ 未超阈:照常入账 + **只留 LOW 痕、不进未处置清单** ────────────────────
  //
  // 「留痕但不是待办」这条口径有过教训:同一行写着「已核实无需处理」却挂在待办里,
  // 运营永远清不完,而一页里只要有一批永远清不完的行,整页就没人看了。
  const u16 = await mkUser(tDef.id, 'eh-un16', 50);
  const c16 = await wallet(u16.id, 16, 'EHU16', '100.00', { Reason: 'loyalty bonus' });
  assert.equal(c16.status, 200, '⑯ HTTP 恒 200');
  assert.equal(c16.Code, 0, `⑯ 未超阈的入账必须受理,实际 ${c16.Code} ${c16.Message}`);
  assert.equal(usd(c16.Value?.EndBalance), 150, '⑯ 回给对方的 EndBalance = $150');
  assert.equal(await balanceOf(tDef.id, u16.id), CENTS(150), '⑯ 账实相符:钱真的进来了($50 → $150)');
  const row16 = await prisma.providerTransaction.findFirst({ where: { provider: ELITEHUBZ_PROVIDER, tenantId: tDef.id, userId: u16.id } });
  assert.equal(row16?.type, 'CREDIT', '⑯ 无锚入账落 CREDIT 行');
  assert.equal(row16?.txRef, unRef('EHU16', 16), '⑯ 幂等锚:没有局号时局号段为空,厂商段由 GameCode 解析出来');
  assert.equal(row16?.roundRef, null, '⑯ 这条通道没有局 —— roundRef 留空,不硬塞一个假局号');
  // 对方**可以不带 GameCode**(`/wallet` 是纯钱包动作,不属于任何一款游戏)——
  // 那时厂商段回落 `EH`。少了这一条,「缺 GameCode 就抛参数错」也会绿(下注路径正是那样)。
  const c16b = await call('wallet', {
    Currency: 'USD', PlayerCode: u16.id, Type: 16, TransactionId: 'EHU16B', Amount: '1.00',
    TransactionDate: new Date().toISOString(),
  });
  assert.equal(c16b.Code, 0, `⑯ 不带 GameCode 的入账必须照收(它不属于任何一款游戏),实际 ${c16b.Code} ${c16b.Message}`);
  const row16b = await prisma.providerTransaction.findFirst({ where: { provider: ELITEHUBZ_PROVIDER, tenantId: tDef.id, userId: u16.id, txRef: unRef('EHU16B', 16, 'EH') } });
  assert.ok(row16b, '⑯ 缺 GameCode 时幂等锚的厂商段应回落 EH');
  assert.equal(row16b?.gameCode, null, '⑯ 缺 GameCode 时不硬塞一个假游戏码 —— 塞了会污染按游戏聚合的报表');
  assert.equal(await balanceOf(tDef.id, u16.id), CENTS(151), '⑯ 两笔都真的入账($50 + $100 + $1)');
  const h16 = await holdOf(u16.id);
  assert.equal(h16?.fundsHoldReason, null, '⑯ 未超阈**绝不**冻结玩家');
  const f16 = await flagsOf(tDef.id, u16.id);
  assert.equal(f16.length, 2, '⑯ 未超阈的两笔各留一条痕(便于事后按 Reason 汇总)');
  assert.equal(f16[0].severity, 'LOW', '⑯ 未超阈那条是 LOW');
  assert.equal(f16[0].status, 'RESOLVED', '⑯ **未超阈那条不进未处置清单** —— 它是留痕不是待办');
  assert.equal(await holdAudits(tDef.id, u16.id), 0, '⑯ 没冻人就不该写「进保护态」的审计');
  ok('⑯ /wallet Credit 未超阈:照常入账 · 落 CREDIT 行 · 不冻人 · 只留一条 LOW 且已处置');

  // ── ⑰ 超单笔上限:**照常入账** + 冻住 + HIGH 标记 + 审计 ────────────────────
  //
  // 拒收等于把对方已经发出的钱变没,两边账目从此永久对不上 —— 所以钱一定要进来,
  // 拦的是**提得走**那一步。四件事缺一不可,逐条断言。
  const u17 = await mkUser(tDef.id, 'eh-un17', 20);
  const c17 = await wallet(u17.id, 16, 'EHU17', '600.00', { Reason: 'jackpot' });
  assert.equal(c17.Code, 0, `⑰ 超阈也必须受理(不是拒收),实际 ${c17.Code} ${c17.Message}`);
  assert.equal(await balanceOf(tDef.id, u17.id), CENTS(620), '⑰ **钱照常入账**($20 → $620)—— 拒收会让两边账目永久分叉');
  const h17 = await holdOf(u17.id);
  assert.equal(h17?.fundsHoldReason, 'unanchored_credit', '⑰ 玩家进资金保护态,原因是无锚入账');
  assert.ok(h17?.fundsHoldAt instanceof Date, '⑰ 挂上的时刻要记下来');
  assert.equal(h17?.fundsHoldBy, 'system:unanchored_credit', '⑰ 谁挂的:系统写 system:<原因>');
  const f17 = await flagsOf(tDef.id, u17.id);
  assert.equal(f17.length, 1, '⑰ 一笔一条标记');
  assert.equal(f17[0].severity, 'HIGH', '⑰ 超阈那条是 HIGH');
  assert.equal(f17[0].status, 'OPEN', '⑰ 超阈那条**要进未处置清单**(它是真待办:等人工放行)');
  assert.equal((f17[0].detail as Record<string, unknown>).overPerTx, true, '⑰ 标记要说得出是超了哪一条');
  assert.equal(await holdAudits(tDef.id, u17.id), 1, '⑰ 进保护态要写审计 —— 事后追责唯一能问的就是它');
  ok('⑰ /wallet Credit 超单笔:照常入账 $600 · 进保护态(三列都写了)· HIGH 且待处置 · 审计留痕');

  // ── ⑱ 超日累计:每笔都不超单笔,合起来才超 ──────────────────────────────────
  const u18 = await mkUser(tDef.id, 'eh-un18', 0);
  for (let i = 1; i <= 4; i++) {
    const r = await wallet(u18.id, 16, `EHU18-${i}`, '450.00');
    assert.equal(r.Code, 0, `⑱ 第 ${i} 笔 $450 必须受理`);
    assert.equal((await holdOf(u18.id))?.fundsHoldReason, null, `⑱ 前 4 笔累计 ${i * 450} ≤ $2000,第 ${i} 笔不该冻`);
  }
  assert.equal(await balanceOf(tDef.id, u18.id), CENTS(1800), '⑱ 四笔之后余额 $1800');
  const c18 = await wallet(u18.id, 16, 'EHU18-5', '450.00');
  assert.equal(c18.Code, 0, '⑱ 第 5 笔同样受理(超阈不拒收)');
  assert.equal(await balanceOf(tDef.id, u18.id), CENTS(2250), '⑱ 第 5 笔照常入账,余额 $2250');
  const h18 = await holdOf(u18.id);
  assert.equal(h18?.fundsHoldReason, 'unanchored_credit', '⑱ 第 5 笔把当日累计推到 $2250 > $2000 → 冻');
  const f18 = await flagsOf(tDef.id, u18.id);
  assert.equal(f18.length, 5, '⑱ 五笔各一条痕');
  assert.equal(f18.filter((f) => f.severity === 'HIGH').length, 1, '⑱ 只有最后那笔是 HIGH');
  assert.equal((f18[4].detail as Record<string, unknown>).overPerDay, true, '⑱ 最后那条要说明是超了日累计,不是超单笔');
  assert.equal((f18[4].detail as Record<string, unknown>).overPerTx, false, '⑱ 每笔 $450 都没超单笔上限 $500');
  ok('⑱ 日累计:4 × $450 放行不冻,第 5 笔把当日推到 $2250 → 照常入账 + 冻 + 标记说明是「超日累计」');

  // ── ⑲ 日界按**对方 TransactionDate** 的 GMT+0 自然日算,不是按我方落库时刻 ──────
  //
  // 这是全场唯一一条只有「用错尺子」才会红的用例。差 8 小时 / 差一天的形态是
  // **金额侧完全正常、只有归属错**,一句报错都没有。
  //
  // 夹具的日期**全部从同一个锚点派生**,并当场自检 —— 凡是从 `Date.now()` 派生出
  // 两个以上互相有约束的日期,都要问一句「今天是月末时这组约束还成立吗」。
  // T02(D-262):租户覆盖只许收紧,放宽单笔上限改在**平台卡**上做(本用例结束立刻还原成 EH_VALUES)。
  await configureIntegration(ELITEHUBZ_PROVIDER, { values: { ...EH_VALUES, unanchoredMaxPerTx: '5000' }, enabled: true }, 'e2e-elitehubz');
  const tLoose = await mkTenant('loose');
  const DAY_MS = 86_400_000;
  const dayA = utcDay(new Date(Date.now() - 2 * DAY_MS));
  const dayB = utcDay(new Date(Date.now() - 1 * DAY_MS));
  assert.notEqual(dayA, dayB, '⑲ 前置:两个锚点日必须是不同的两天,否则整条用例空转');
  assert.ok(Date.now() - Date.parse(`${dayA}T00:00:00.000Z`) < 7 * DAY_MS,
    '⑲ 前置:锚点日必须落在归日层的容忍窗内,否则会被判 out_of_range 回落到今天,用例验的就不是日界了');
  const u19 = await mkUser(tLoose.id, 'eh-un19', 0);
  // 单笔上限被租户放宽到 $5000,所以下面三笔都不会因为「超单笔」而冻 —— 只可能因为日累计。
  const a1 = await call('wallet', { ...base, PlayerCode: u19.id, Type: 16, TransactionId: 'EHU19-A1', Amount: '1500.00', TransactionDate: `${dayA}T23:50:00.000Z` });
  assert.equal(a1.Code, 0, '⑲ A 日 23:50 那笔受理');
  assert.equal((await holdOf(u19.id))?.fundsHoldReason, null, '⑲ A 日累计 $1500 ≤ $2000,不冻');
  const b1 = await call('wallet', { ...base, PlayerCode: u19.id, Type: 16, TransactionId: 'EHU19-B1', Amount: '1500.00', TransactionDate: `${dayB}T00:10:00.000Z` });
  assert.equal(b1.Code, 0, '⑲ B 日 00:10 那笔受理');
  assert.equal((await holdOf(u19.id))?.fundsHoldReason, null,
    '⑲ **归到对方那一天**:两笔只差 20 分钟但跨了 GMT+0 日界,各算各的 $1500,都不该冻。'
    + '按我方落库时刻算的话它们同属今天、合计 $3000 会当场冻住 —— 这条断言就是那把尺子的证据');
  // 反方向:同一天再来一笔,累计就该越线 —— 少了这条,「永远分成两天」也会绿。
  const a2 = await call('wallet', { ...base, PlayerCode: u19.id, Type: 16, TransactionId: 'EHU19-A2', Amount: '1500.00', TransactionDate: `${dayA}T23:00:00.000Z` });
  assert.equal(a2.Code, 0, '⑲ A 日第二笔同样受理(超阈不拒收)');
  assert.equal(await balanceOf(tLoose.id, u19.id), CENTS(4500), '⑲ 三笔都照常入账,余额 $4500');
  assert.equal((await holdOf(u19.id))?.fundsHoldReason, 'unanchored_credit',
    '⑲ A 日累计 $3000 > $2000 必须冻 —— 少了这条,「每笔都算新的一天」也会让上一条绿');
  const j19 = await prisma.journalEntry.findFirst({
    where: { tenantId: tLoose.id, reference: unRef('EHU19-A1', 16) }, select: { metadata: true },
  });
  assert.equal((j19?.metadata as Record<string, unknown>)?.unanchoredDay, dayA,
    '⑲ 归日键要存进凭证 —— 日累计就是按它取数的,不存的话累计恒为 0、闸静默失效');
  await configureIntegration(ELITEHUBZ_PROVIDER, { values: { ...EH_VALUES, unanchoredMaxPerTx: '' }, enabled: true }, 'e2e-elitehubz');
  ok(`⑲ 日界按对方 TransactionDate 的 GMT+0 日:${dayA} 23:50 与 ${dayB} 00:10 各归各天(都不冻),${dayA} 再来一笔 → 累计 $3000 冻住`);

  // ── ⑳ 扣款侧:走普通防穿透,余额不足回 **301**,且**不过阈值闸** ────────────
  const u20 = await mkUser(tDef.id, 'eh-un20', 100);
  const flags20Before = (await flagsOf(tDef.id, u20.id)).length;
  const d20 = await wallet(u20.id, 15, 'EHU20-D', '30.00', { Reason: 'promo clawback' });
  assert.equal(d20.Code, 0, `⑳ /wallet Debit 必须受理,实际 ${d20.Code} ${d20.Message}`);
  assert.equal(await balanceOf(tDef.id, u20.id), CENTS(70), '⑳ Debit $30 真的扣掉了');
  const rowD = await prisma.providerTransaction.findFirst({ where: { provider: ELITEHUBZ_PROVIDER, tenantId: tDef.id, userId: u20.id, txRef: unRef('EHU20-D', 15) } });
  assert.equal(rowD?.type, 'ADJUST', '⑳ 扣款落 ADJUST 行,**不是** CREDIT —— CREDIT 是入账侧的日累计桶');
  const p20 = await promowin(u20.id, 'EHU20-P', '-20.00');
  assert.equal(p20.Code, 0, `⑳ /promowin 负数是扣款,必须受理,实际 ${p20.Code} ${p20.Message}`);
  assert.equal(await balanceOf(tDef.id, u20.id), CENTS(50), '⑳ PromoWin −$20 真的扣掉了');
  assert.equal((await flagsOf(tDef.id, u20.id)).length, flags20Before,
    '⑳ **扣款不过阈值闸** —— 一条风控痕都不该多出来(闸只管入账侧)');
  assert.equal((await holdOf(u20.id))?.fundsHoldReason, null, '⑳ 扣款不会把人冻住');

  const jBefore20 = await journals(tDef.id);
  const short = await wallet(u20.id, 15, 'EHU20-X', '999.00');
  assert.equal(short.status, 200, '⑳ 余额不足仍是 HTTP 200');
  assert.equal(short.Code, 301, `⑳ **余额不足回 301**(对方码表现成的一档),不是 500 也不是 -1,实际 ${short.Code} ${short.Message}`);
  assert.equal(usd(short.Value?.CurrentBalance), 50, '⑳ 301 要带上当前余额(对方码表的形状)');
  assert.equal(await balanceOf(tDef.id, u20.id), CENTS(50), '⑳ 被拒的扣款一分没动');
  assert.equal(await journals(tDef.id), jBefore20, '⑳ 被拒的扣款零新增分录');
  const pShort = await promowin(u20.id, 'EHU20-PX', '-999.00');
  assert.equal(pShort.Code, 301, `⑳ /promowin 负数余额不足同样回 301,实际 ${pShort.Code}`);
  ok('⑳ 扣款侧:/wallet Debit 与 /promowin 负数各扣款成功(ADJUST 行)· 不过阈值闸 · 余额不足两条各回 301 且零资金移动');

  // ── ㉑ 幂等与撞号 ────────────────────────────────────────────────────────────
  const u21a = await mkUser(tDef.id, 'eh-un21a', 10);
  const u21b = await mkUser(tDef.id, 'eh-un21b', 10);
  const first21 = await wallet(u21a.id, 16, 'EHU21', '80.00');
  assert.equal(first21.Code, 0, '㉑ 布景:首次入账受理');
  const jBefore21 = await journals(tDef.id);
  const flags21Before = (await flagsOf(tDef.id, u21a.id)).length;
  const replay21 = await wallet(u21a.id, 16, 'EHU21', '80.00');
  assert.equal(replay21.Code, 0, '㉑ 同笔重投:回业务码 0(首次结果),不是报错');
  assert.equal(usd(replay21.Value?.StartBalance), usd(first21.Value?.StartBalance), '㉑ 重投回放的是**首次**快照');
  assert.equal(usd(replay21.Value?.EndBalance), usd(first21.Value?.EndBalance), '㉑ 重投回放首次的入账后余额');
  assert.equal(await journals(tDef.id), jBefore21, '㉑ **重投零新增分录** —— 只断言返回值对不够');
  assert.equal(await balanceOf(tDef.id, u21a.id), CENTS(90), '㉑ 重投后余额一分没多');
  assert.equal((await flagsOf(tDef.id, u21a.id)).length, flags21Before, '㉑ 重投不该再留一条痕');
  const clash21 = await wallet(u21b.id, 16, 'EHU21', '80.00');
  assert.equal(clash21.Code, 905, `㉑ 他人用过的 TransactionId 必须拒,实际 ${clash21.Code} ${clash21.Message}`);
  assert.match(String(clash21.Message), /txRef_conflict/, '㉑ 拒绝原因必须点名撞号');
  assert.equal(await balanceOf(tDef.id, u21b.id), CENTS(10), '㉑ **撞号方一分钱没进** —— 装成功就是告诉对方"已入账",而我方一分没动');
  assert.equal(await journals(tDef.id), jBefore21, '㉑ 撞号零新增分录');
  ok('㉑ 无锚入账幂等:同笔重投回首次快照 + 账本零新增 + 不重复留痕;他人 TransactionId 撞号 905 拒 + 零资金移动');

  // ── ㉒ 租户覆盖:同一笔金额,租户配得更严就超阈;留空就用平台默认 ─────────────
  //
  // **两条**,不合并:只验一边的话,「取值永远回落平台默认」和「取值永远用租户值」
  // 各有一半会绿。
  const tStrict = await mkTenant('strict', { providerLimits: { elitehubz: { unanchoredMaxPerTxCents: 20_000 } } });
  const uStrict = await mkUser(tStrict.id, 'eh-un22s', 0);
  const uDefault = await mkUser(tDef.id, 'eh-un22d', 0);
  const cStrict = await call('wallet', { ...base, PlayerCode: uStrict.id, Type: 16, TransactionId: 'EHU22S', Amount: '300.00', TransactionDate: new Date().toISOString() });
  assert.equal(cStrict.Code, 0, '㉒ 租户严档:超阈也照常入账');
  assert.equal(await balanceOf(tStrict.id, uStrict.id), CENTS(300), '㉒ 租户严档:钱真的进来了');
  assert.equal((await holdOf(uStrict.id))?.fundsHoldReason, 'unanchored_credit',
    '㉒ 租户把单笔上限压到 $200,这笔 $300 必须超阈 —— 没冻 = 租户覆盖没被读到');
  const cDefault = await wallet(uDefault.id, 16, 'EHU22D', '300.00');
  assert.equal(cDefault.Code, 0, '㉒ 平台默认档:受理');
  assert.equal((await holdOf(uDefault.id))?.fundsHoldReason, null,
    '㉒ 同样一笔 $300,租户留空时走平台默认 $500 —— 冻了 = 覆盖泄漏到了别的租户');
  ok('㉒ 阈值取值 = 租户覆盖 ?? 平台默认:同一笔 $300,严档租户超阈被冻、默认档租户放行');

  // ── ㉓ 对方给的 Reason 与促销三件套**读得回来** ─────────────────────────────
  //
  // 人工放行时唯一能看的就是「对方为什么发这笔钱」。丢掉它 = 事后没有任何办法回答。
  const u23 = await mkUser(tDef.id, 'eh-un23', 0);
  const c23 = await call('wallet', {
    ...base, PlayerCode: u23.id, Type: 16, TransactionId: 'EHU23', Amount: '12.00',
    TransactionDate: new Date().toISOString(),
    Reason: '周年庆返利', PromotionEventType: 7, PromotionEventRefNo: 'PE-2026-0906', PromotionEventName: 'Anniversary',
  });
  assert.equal(c23.Code, 0, '㉓ 布景:带促销字段的入账受理');
  const j23 = await prisma.journalEntry.findFirst({ where: { tenantId: tDef.id, reference: unRef('EHU23', 16) }, select: { metadata: true } });
  const m23 = (j23?.metadata ?? {}) as Record<string, unknown>;
  // 逐个字段一条,不合并 —— 合并成「metadata 非空」的话,漏掉其中一个照样绿。
  assert.equal(m23.reason, '周年庆返利', '㉓ Reason 原样存下来了');
  assert.equal(m23.PromotionEventType, 7, '㉓ PromotionEventType 原样存下来了');
  assert.equal(m23.PromotionEventRefNo, 'PE-2026-0906', '㉓ PromotionEventRefNo 原样存下来了');
  assert.equal(m23.PromotionEventName, 'Anniversary', '㉓ PromotionEventName 原样存下来了');
  assert.ok(typeof m23.providerTxDate === 'string' && m23.providerTxDate.length > 0, '㉓ 对方交易时刻的原文要留着(归日出问题时唯一的对照物)');
  const f23 = await flagsOf(tDef.id, u23.id);
  assert.equal((f23[0].detail as Record<string, unknown>).reason, '周年庆返利', '㉓ 风控痕里也带着理由 —— 运营要按它汇总对方在发什么钱');
  ok('㉓ 对方的 Reason 与促销三字段原样存进凭证 metadata,风控痕里也带着理由(读得回来)');
}



// ── 资金保护态的**读方**(T08,2026-09-06)· 场景 ㉔–㉗ ───────────────────────
//
// T07 把冻结标记「写下去了」,而**至今没有任何代码读它** —— 标记有了、提现照样能提、
// 注照样能下。本项目最警惕的形态:后台显示「已冻结」、告警也发了,而玩家该干什么还干什么。
//
// 这一段验的是**接线**:四个读方各拒一次、抵平真的自动解开、无锚那一档真的解不开。
// 判定层自己的行为在 `test/fundsHoldSpec.test.ts`,源码接线在 `test/fundsHold.test.ts` ——
// 源码守卫能证明某个符号出现过,永远证明不了它此刻拦不拦得住(纪律 ②ˣ),所以要真跑一遍钱。
//
// ⚠️ **两种原因分开验**:`negative_balance` 充值抵平即自动解除,`unanchored_credit`
// **永不自动解除、只能人工**。合成一条的话,漏掉其中一半照样绿(纪律 ②⁷)。
async function fundsHoldReadScenarios(pass: string) {
  const base = { GameCode: G_MAIN, Currency: 'USD' };
  const mkTenant = async (tag: string) => {
    const t = await prisma.tenant.create({ data: { slug: `eh-fh-${tag}-${Date.now()}`, name: `EH 保护态 ${tag}`, config: {} } });
    created.push(t.id);
    await shelve(t.id, ehCode(G_MAIN));
    return t;
  };
  const mkUser = async (tenantId: string, name: string, dollars: number) => {
    const u = await prisma.user.create({ data: { tenantId, username: `${name}-${Date.now()}`, passwordHash: pass } });
    if (dollars > 0) await fund(tenantId, u.id, dollars);
    return u;
  };
  const holdOf = (id: string) =>
    prisma.user.findUnique({ where: { id }, select: { fundsHoldReason: true, fundsHoldAt: true, fundsHoldBy: true } });
  const bet = (p: string, round: string, tx: string, amount: string) =>
    call('deduct', { ...base, PlayerCode: p, Type: 1, GameRoundId: round, TransactionId: tx, Amount: amount });
  /** 提现:不传 network → 走非链上那条,免掉出款代币那道与本段无关的闸。 */
  const withdraw = (tenantId: string, userId: string, dollars: number) => requestWithdrawal({
    tenantId, userId, usdAmount: CENTS(dollars), payoutCurrency: 'USDT', payoutAmount: String(dollars), rate: 1,
  });
  /** 抓拒绝。返回异常本身(不是 message)—— 要断言的是**类型**,裸 Error 会变 500。 */
  const caught = async (fn: () => Promise<unknown>): Promise<unknown> => {
    try { await fn(); return null; } catch (e) { return e; }
  };
  /** 充一笔法币进去(走 `creditFiatDeposit`,三条入账路径之一)。 */
  const depositCny = async (tenantId: string, userId: string, cny: string) => {
    const { order } = await createDepositOrder({ tenantId, userId, currency: 'CNY', amount: cny });
    await creditFiatDeposit({ orderId: order.id, tenantId });
  };

  const t = await mkTenant('read');

  // ── ㉔ `unanchored_credit`:四个读方各拒一次,且**充值解不开** ────────────────
  //
  // 这一条是整条链第一次真的挡住什么。**逐个读方各一条断言**,不合并 ——
  // 合并成「至少有一处拒了」的话,少一处照样绿,而少的那一处正是玩家会走的那条路。
  const u24 = await mkUser(t.id, 'eh-fh24', 600);
  const c24 = await call('wallet', { ...base, PlayerCode: u24.id, Type: 16, TransactionId: 'EHFH24', Amount: '600.00', TransactionDate: new Date().toISOString() });
  assert.equal(c24.Code, 0, '㉔ 布景:超单笔上限的无锚入账仍然照常受理(拒收会让两边账目永久分叉)');
  assert.equal((await holdOf(u24.id))?.fundsHoldReason, 'unanchored_credit', '㉔ 布景:玩家已被冻住');
  assert.equal(await balanceOf(t.id, u24.id), CENTS(1200), '㉔ 布景:钱真的进来了($600 + $600)');

  // 读方 ①:提现
  const w24 = await caught(() => withdraw(t.id, u24.id, 100));
  assert.ok(w24 instanceof WithdrawalError,
    `㉔ 提现拒绝必须是 WithdrawalError(DomainError 子类),实际 ${w24 === null ? '**根本没拒**' : (w24 as Error).name} —— `
    + '裸 Error 会变成 HTTP 500 +「服务器错误」,真原因被吞掉,还把正常拒绝灌进服务器错误率');
  assert.equal((w24 as Error).message, FUNDS_HOLD_PLAYER_MESSAGE, '㉔ 提现拒绝没有用那句共用文案');
  for (const dir of ['右下角', '左下角', '右上角', '左上角']) {
    assert.ok(!(w24 as Error).message.includes(dir),
      `㉔ 拒绝文案里出现了方位词「${dir}」—— 移动端右下角没有客服按钮,而服务端不知道屏宽`);
  }
  assert.equal(await balanceOf(t.id, u24.id), CENTS(1200), '㉔ 被拒的提现一分钱都没冻');

  // 读方 ②:EliteHubz 扣款
  const jBefore24 = await journals(t.id);
  const b24 = await bet(u24.id, 'RFH24', 'EHFH24B', '10.00');
  assert.equal(b24.Code, 202, `㉔ 下注必须回 202 玩家不可用,实际 ${b24.Code} ${b24.Message}`);
  assert.match(String(b24.Message), /player_funds_hold/, '㉔ 拒绝原因要点名是资金保护,不是笼统的「玩家不可用」');
  assert.equal(await balanceOf(t.id, u24.id), CENTS(1200), '㉔ 被拒的注一分钱没扣');
  assert.equal(await journals(t.id), jBefore24, '㉔ 被拒的注**零新增分录** —— 只断言返回码对不够');

  // **充值解不开它**:这一档要人工核实对方为什么发这笔钱。
  await depositCny(t.id, u24.id, '1000.00');
  assert.equal((await holdOf(u24.id))?.fundsHoldReason, 'unanchored_credit',
    '㉔ 充了一笔钱就把无锚入账那一档解开了 —— 玩家充一笔就能把「对方凭空发的钱要人工看」冲掉');
  ok('㉔ 无锚入账冻住之后:提现抛 WithdrawalError(文案不指方位)· 下注回 202 且零分录 · 充值解不开');

  // ── ㉕ 人工解除:原因必填(服务端)· 租户作用域 · 写审计 · 解除后真的放开 ──────
  const blank = await caught(() => releaseFundsHold({ tenantId: t.id, userId: u24.id, actorLabel: 'e2e@op', note: '   ' }));
  assert.ok(blank instanceof FundsHoldError,
    '㉕ 纯空白原因没有被**服务端**拒 —— 只在前端拦等于没拦,而事后追责唯一能问的就是它');
  assert.equal((await holdOf(u24.id))?.fundsHoldReason, 'unanchored_credit', '㉕ 被拒的解除没有把人放开');

  const tOther = await mkTenant('other');
  const cross = await caught(() => releaseFundsHold({ tenantId: tOther.id, userId: u24.id, actorLabel: 'e2e@op', note: '越权试探' }));
  assert.ok(cross instanceof FundsHoldError, '㉕ 别的租户解得开我方玩家的保护态 —— 隔离红线');
  assert.equal((await holdOf(u24.id))?.fundsHoldReason, 'unanchored_credit', '㉕ 跨租户的解除没有把人放开');

  const rel = await releaseFundsHold({ tenantId: t.id, userId: u24.id, actorLabel: 'e2e@op', note: '已与对方核实,是周年庆返利' });
  assert.equal(rel.released, true, '㉕ 人工解除没有生效');
  assert.equal(rel.reason, 'unanchored_credit', '㉕ 解除要回报解开的是哪一档(运营要知道自己放行了什么)');
  const h25 = await holdOf(u24.id);
  // 三列**逐列各一条**:只清原因、留着时间与操作人的话,后台那一格会显示成半截状态。
  assert.equal(h25?.fundsHoldReason, null, '㉕ fundsHoldReason 没清');
  assert.equal(h25?.fundsHoldAt, null, '㉕ fundsHoldAt 没清');
  assert.equal(h25?.fundsHoldBy, null, '㉕ fundsHoldBy 没清');
  assert.equal(
    await prisma.auditLog.count({ where: { tenantId: t.id, targetId: u24.id, action: 'user.funds_hold.release' } }), 1,
    '㉕ 人工解除没有写审计 —— 放行了谁、为什么,事后一个字都查不出来');
  // 解除之后**两条路都要真的通**:只验其中一条的话,另一条还拒着而没人知道。
  const wOk = await withdraw(t.id, u24.id, 50);
  assert.ok(wOk?.id, '㉕ 解除之后提现仍然被拒');
  const bOk = await bet(u24.id, 'RFH25', 'EHFH25B', '10.00');
  assert.equal(bOk.Code, 0, `㉕ 解除之后下注仍然被拒(${bOk.Code} ${bOk.Message})`);
  ok('㉕ 人工解除:空白原因与跨租户各拒一次 · 三列全清 · 写了审计 · 解除后提现与下注都真的通了');

  // ── ㉖ `negative_balance`:充值**抵平即自动解除**(与 ㉔ 相反的那一半)──────────
  //
  // ⚠️ **初始状态由真路径造出来**(2026-09-06 改,T22)。原来是夹具直接写那三列 ——
  // 当时生产侧确实没有任何代码写这一档(T07 只写无锚,T08 只做读方与解除),
  // `test/fundsHold.test.ts` ⑥ 为此开了一条豁免,并写明「生产侧补上写方之后,
  // 这条豁免要跟着删掉、改用那条真路径造初始状态」。写方已经补上,所以这里照做:
  // 下注 $40 → 派彩 $200 → 在另一局花掉 $250 → 对方取消整局,余额自然跌到 −$150。
  // (取消整局的净变动 = +本金 −派彩,所以最终余额 = 起始 − 另一局花掉的那笔:100 − 250 = −150。)
  // 夹具写库与真路径的差别不是形式:夹具永远绿,而真路径断了它才会红。
  const u26 = await mkUser(t.id, 'eh-fh26', 100);
  assert.equal((await bet(u26.id, 'R26', 'EHFH26X', '40.00')).Code, 0, '㉖ 布景:下一注 $40');
  assert.equal(
    (await call('win', { ...base, PlayerCode: u26.id, Type: 2, GameRoundId: 'R26', TransactionId: 'EHFH26W', Amount: '200.00', CompleteRound: true })).Code,
    0, '㉖ 布景:派彩 $200');
  assert.equal((await bet(u26.id, 'R26B', 'EHFH26Y', '250.00')).Code, 0, '㉖ 布景:在另一局把赢来的钱花掉 $250');
  const c26 = await call('refund', { ...base, PlayerCode: u26.id, Type: 4, GameRoundId: 'R26', TransactionId: 'EHFH26R', Amount: '0.00' });
  assert.equal(c26.Code, 0, `㉖ 布景:取消整局必须受理,实际 ${c26.Code} ${c26.Message}`);
  assert.equal(await balanceOf(t.id, u26.id), -CENTS(150), '㉖ 布景:余额是 −$150');
  assert.equal((await holdOf(u26.id))?.fundsHoldReason, 'negative_balance',
    '㉖ 布景:真路径没有把玩家挂进欠款档 —— 写方接错地方了');

  const w26 = await caught(() => withdraw(t.id, u26.id, 10));
  assert.ok(w26 instanceof WithdrawalError && (w26 as Error).message === FUNDS_HOLD_PLAYER_MESSAGE,
    '㉖ 欠款档也要拦住提现,且用同一句文案');
  const b26 = await bet(u26.id, 'RFH26', 'EHFH26B', '10.00');
  assert.equal(b26.Code, 202, `㉖ 欠款档也要拦住下注,实际 ${b26.Code} ${b26.Message}`);

  // **充了但没充够 → 仍然冻着**。少了这一条,「入账就解除」和「抵平才解除」两种写法都会绿。
  await depositCny(t.id, u26.id, '100.00'); // ≈ $14,离抵平还差得远
  assert.ok(await balanceOf(t.id, u26.id) < 0n, '㉖ 布景:这一笔不足以抵平,余额仍为负');
  assert.equal((await holdOf(u26.id))?.fundsHoldReason, 'negative_balance',
    '㉖ 余额还是负的就把人放开了 —— 「入账即解除」与「抵平才解除」是两回事');

  // 再充一笔,这次抵平。
  await depositCny(t.id, u26.id, '2000.00');
  assert.ok(await balanceOf(t.id, u26.id) >= 0n, '㉖ 布景:这一笔把欠款抵平了');
  const h26 = await holdOf(u26.id);
  assert.equal(h26?.fundsHoldReason, null, '㉖ 抵平之后没有自动解除 —— 玩家还清了钱却永远提不出去');
  assert.equal(h26?.fundsHoldAt, null, '㉖ 抵平自动解除没清 fundsHoldAt');
  assert.equal(h26?.fundsHoldBy, null, '㉖ 抵平自动解除没清 fundsHoldBy');
  assert.equal(
    await prisma.auditLog.count({ where: { tenantId: t.id, targetId: u26.id, action: 'user.funds_hold.auto_clear' } }), 1,
    '㉖ 自动解除没有写审计 —— 「他什么时候变回能提现的」查不出来');
  const w26b = await withdraw(t.id, u26.id, 10);
  assert.ok(w26b?.id, '㉖ 抵平之后提现仍然被拒');
  const b26b = await bet(u26.id, 'RFH26B', 'EHFH26C', '10.00');
  assert.equal(b26b.Code, 0, `㉖ 抵平之后下注仍然被拒(${b26b.Code} ${b26b.Message})`);
  ok('㉖ 欠款档:提现与下注各拒一次 · 充了没充够仍冻着 · 抵平当场自动解除 + 写审计 · 之后两条路都通');

  // ── ㉗ 没挂保护态的人,一条也不许被误伤 ─────────────────────────────────────
  //
  // 「该拦的拦住」和「不该拦的别拦」一样重要:闸装错方向的话全站提现与下注一起停,
  // 而上面每一条断言都还是绿的。
  const u27 = await mkUser(t.id, 'eh-fh27', 200);
  assert.equal((await holdOf(u27.id))?.fundsHoldReason, null, '㉗ 布景:这个玩家没挂保护态');
  const w27 = await withdraw(t.id, u27.id, 50);
  assert.ok(w27?.id, '㉗ 没挂保护态的玩家提现被拒了 —— 闸装反了,全站提现停摆');
  const b27 = await bet(u27.id, 'RFH27', 'EHFH27B', '10.00');
  assert.equal(b27.Code, 0, `㉗ 没挂保护态的玩家下注被拒了(${b27.Code} ${b27.Message})—— 闸装反了`);
  await depositCny(t.id, u27.id, '100.00');
  assert.equal((await holdOf(u27.id))?.fundsHoldReason, null,
    '㉗ 一笔普通充值把一个好好的玩家冻上了 —— 入账路径只许解除,不许挂上');
  ok('㉗ 反向:没挂保护态的玩家提现、下注、充值全部照常,一条都没被误伤');
}


// ── 欠款(负余额)**写方**(T22,2026-09-06)· 场景 ㉘–㉚ ─────────────────────
//
// T08 把这一档的判定、读方、解除全做了,而**没有任何代码把玩家挂进来** —— 生产上永远
// 进不去,后台/玩家页/E2E 却全是好的。本段验的是写方那一半的接线。
//
// ⚠️ **这一档只补信号,不补闸**:「禁下注 / 禁提现」账本的防穿透早就挡死了(⑩ 真跑了一次),
// 再造一道就是第二套判定。所以这里断言的是**标记 · 审计 · 状态**,不是"拦没拦住"。
//
// 三条各自独立,不合并(纪律 ②⁷)。
async function negativeBalanceWriteScenarios(pass: string) {
  const base = { GameCode: G_MAIN, Currency: 'USD' };
  const mkTenant = async (tag: string, config: Prisma.InputJsonValue = {}) => {
    const t = await prisma.tenant.create({ data: { slug: `eh-nb-${tag}-${Date.now()}`, name: `EH 欠款 ${tag}`, config } });
    created.push(t.id);
    await shelve(t.id, ehCode(G_MAIN));
    return t;
  };
  const mkUser = async (tenantId: string, name: string, dollars: number) => {
    const u = await prisma.user.create({ data: { tenantId, username: `${name}-${Date.now()}`, passwordHash: pass } });
    if (dollars > 0) await fund(tenantId, u.id, dollars);
    return u;
  };
  const holdOf = (id: string) =>
    prisma.user.findUnique({ where: { id }, select: { fundsHoldReason: true, fundsHoldAt: true, fundsHoldBy: true } });
  const bet = (p: string, round: string, tx: string, amount: string) =>
    call('deduct', { ...base, PlayerCode: p, Type: 1, GameRoundId: round, TransactionId: tx, Amount: amount });
  const win = (p: string, round: string, tx: string, amount: string) =>
    call('win', { ...base, PlayerCode: p, Type: 2, GameRoundId: round, TransactionId: tx, Amount: amount, CompleteRound: true });

  /**
   * **同一笔**「下注 $40 → 派彩 $150 → 花掉 $200 → 对方取消整局」,余额落到 −$100。
   * ㉘ 与 ㉙ 喂给两个租户跑**完全一样**的这一笔 —— 差异只有租户配置那一格,
   * 所以两边结果不同时,原因只可能是取值口径(纪律 ②⁶:初始状态必须能让差异显出来)。
   */
  const owe100 = async (tenantId: string, userId: string, tag: string) => {
    assert.equal((await bet(userId, `R${tag}`, `EHB${tag}`, '40.00')).Code, 0, `${tag} 布景:下一注 $40`);
    assert.equal((await win(userId, `R${tag}`, `EHW${tag}`, '150.00')).Code, 0, `${tag} 布景:派彩 $150`);
    assert.equal((await bet(userId, `R${tag}B`, `EHB${tag}B`, '200.00')).Code, 0, `${tag} 布景:在另一局花掉 $200`);
    const c = await call('refund', { ...base, PlayerCode: userId, Type: 4, GameRoundId: `R${tag}`, TransactionId: `EHR${tag}`, Amount: '0.00' });
    assert.equal(c.Code, 0, `${tag} 布景:取消整局必须受理,实际 ${c.Code} ${c.Message}`);
    assert.equal(await balanceOf(tenantId, userId), CENTS(-100), `${tag} 布景:余额落到 −$100`);
  };

  // ── ㉘ 租户把阈值配得**更松** → **不生效**,同一笔欠款照样挂 ─────────────────────
  //
  // 勘误(2026-09-15,战役「三方游戏修复」T02 · D-262):本条原断言「租户放宽到 −$500 → 欠 $100 不挂」,
  // 那正是盘点 #6 的缺陷(租户能自己把保护档关掉);PO 定只许收紧,取值层取更严。
  // 「阈值真的读了租户覆盖」那一半由单测 `test/providerLimitsTighten.test.ts` 的严档用例证。
  const tLoose = await mkTenant('loose', { providerLimits: { elitehubz: { negativeBalanceThresholdCents: -50_000 } } });
  const uLoose = await mkUser(tLoose.id, 'eh-nb28', 100);
  await owe100(tLoose.id, uLoose.id, '28');
  assert.equal((await holdOf(uLoose.id))?.fundsHoldReason, 'negative_balance',
    '㉘ 租户把阈值放宽到 −$500 竟然生效了(欠 $100 没挂保护态)—— 取值又退回「租户有值就用」,租户能把保护档关掉');
  assert.equal(
    await prisma.riskFlag.count({ where: { tenantId: tLoose.id, userId: uLoose.id, type: 'negative_balance' } }), 1,
    '㉘ 按平台 −$100 该挂的保护态没落风控标记');
  ok('㉘ 租户放宽不生效:阈值填 −$500,欠 $100 的玩家仍按平台 −$100 挂保护态、落标记');

  // ── ㉙ 租户**留空** → 回落平台默认 −$100 → 同一笔就挂上 ─────────────────────
  const tDefault = await mkTenant('default');
  const uDefault = await mkUser(tDefault.id, 'eh-nb29', 100);
  await owe100(tDefault.id, uDefault.id, '29');
  const h29 = await holdOf(uDefault.id);
  assert.equal(h29?.fundsHoldReason, 'negative_balance',
    '㉙ 租户没配覆盖时没有回落到平台默认 −$100 —— 「留空 = 用平台默认」这条口径断了');
  assert.equal(h29?.fundsHoldBy, 'system:negative_balance', '㉙ 没写明是系统按哪一档挂的');
  const f29 = await prisma.riskFlag.findMany({ where: { tenantId: tDefault.id, userId: uDefault.id, type: 'negative_balance' } });
  assert.equal(f29.length, 1, `㉙ 风控标记应当恰好一条,实际 ${f29.length}`);
  assert.equal(
    (f29[0].detail as Record<string, unknown>).thresholdCents, '-10000',
    '㉙ 标记里记的阈值不是平台默认 −$100 —— 取值口径与判定用的不是同一个数');
  ok('㉙ 租户留空 → 回落平台默认 −$100:同一笔欠款当场挂上 + 落标记,与 ㉘ 只差租户那一格配置');

  // ── ㉚ 两档同时存在:`unanchored_credit` **单向**盖过 `negative_balance` ────────
  //
  // 一个玩家可以既被"对方凭空发的钱"冻着、又欠着款。两个原因的**解除方式不同**
  // (无锚只能人工,欠款充值抵平即自动解除),所以谁盖谁必须有确定答案,而不是"看谁先跑"。
  // 口径:**取严的那一档赢** —— 留成 `negative_balance` 的话,玩家充一笔钱就把
  // 「对方凭空发的钱要人工看」这件事冲掉了,而没有任何东西会报错。
  const tBoth = await mkTenant('both');

  // (a) 先欠款 → 再来一笔超阈无锚入账:**升级**为 unanchored_credit。
  const uA = await mkUser(tBoth.id, 'eh-nb30a', 100);
  await owe100(tBoth.id, uA.id, '30A');
  assert.equal((await holdOf(uA.id))?.fundsHoldReason, 'negative_balance', '㉚a 布景:先被欠款档冻住');
  const cr = await call('wallet', { ...base, PlayerCode: uA.id, Type: 16, TransactionId: 'EHNB30A', Amount: '600.00', TransactionDate: new Date().toISOString() });
  assert.equal(cr.Code, 0, '㉚a 布景:超单笔上限的无锚入账仍然照常受理');
  assert.equal((await holdOf(uA.id))?.fundsHoldReason, 'unanchored_credit',
    '㉚a 欠款档没有被无锚档盖掉 —— 更松的那一档赢了,玩家充一笔钱就能自动解开,'
    + '而「对方凭空发的钱要人工看」这件事被静默冲掉');
  assert.ok(await balanceOf(tBoth.id, uA.id) >= 0n, '㉚a 布景:这笔入账已经把欠款抵平了');
  // 抵平之后仍然冻着:它现在归无锚那一档管,**只能人工解**。
  assert.equal((await holdOf(uA.id))?.fundsHoldReason, 'unanchored_credit',
    '㉚a 抵平之后自动解除把无锚那一档也解开了 —— 那一档 PRD 明写只能人工');

  // (b) 先无锚冻住 → 再被退款压成欠款:**不许**被降级成 negative_balance。
  //
  // ⚠️ 这一半**不能复用 `owe100`**:玩家一旦被冻住就下不了新注(T08 的读方回 202)——
  // 那正是那道闸在工作。所以布景要**先把局做完**,再让他被冻,最后由对方取消整局
  // (退款/重开按对方语义不查冻结:钱的归属早就定了)。
  // 金额:$100 起 → 下注 $40 → 派彩 $800 → 另一局花掉 $850 → 余 $10;
  // 无锚入账 +$600 → $610 冻住;取消整局 (+$40 −$800) → **−$150**,跌破 −$100。
  const uB = await mkUser(tBoth.id, 'eh-nb30b', 100);
  assert.equal((await bet(uB.id, 'R30B', 'EHB30B', '40.00')).Code, 0, '㉚b 布景:下一注 $40');
  assert.equal((await win(uB.id, 'R30B', 'EHW30B', '800.00')).Code, 0, '㉚b 布景:派彩 $800');
  assert.equal((await bet(uB.id, 'R30BX', 'EHB30BX', '850.00')).Code, 0, '㉚b 布景:在另一局花掉 $850');
  const cr2 = await call('wallet', { ...base, PlayerCode: uB.id, Type: 16, TransactionId: 'EHNB30B', Amount: '600.00', TransactionDate: new Date().toISOString() });
  assert.equal(cr2.Code, 0, '㉚b 布景:超单笔上限的无锚入账照常受理');
  assert.equal((await holdOf(uB.id))?.fundsHoldReason, 'unanchored_credit', '㉚b 布景:先被无锚档冻住');
  const heldAt = (await holdOf(uB.id))?.fundsHoldAt;
  const c30b = await call('refund', { ...base, PlayerCode: uB.id, Type: 4, GameRoundId: 'R30B', TransactionId: 'EHR30B', Amount: '0.00' });
  assert.equal(c30b.Code, 0, `㉚b 布景:冻结中的玩家仍可被对方取消整局,实际 ${c30b.Code} ${c30b.Message}`);
  assert.equal(await balanceOf(tBoth.id, uB.id), CENTS(-150), '㉚b 布景:余额被压到 −$150(已跌破 −$100)');
  const h30b = await holdOf(uB.id);
  assert.equal(h30b?.fundsHoldReason, 'unanchored_credit',
    '㉚b 欠款档把无锚档覆盖掉了 —— 反方向的覆盖同样致命:玩家充一笔钱就自动解除了');
  assert.deepEqual(h30b?.fundsHoldAt, heldAt,
    '㉚b 无锚那一档被重写了一遍(时刻变了)——「他从什么时候开始被冻」会对不上');
  // **已知取舍,写进回报**:他已经被更严的那一档冻着,所以这笔欠款**不另出信号**。
  // 代价是运营人工放行无锚那一档之后,这笔欠款就没有标记了 —— 见 CHANGELOG 的未做项。
  assert.equal(
    await prisma.riskFlag.count({ where: { tenantId: tBoth.id, userId: uB.id, type: 'negative_balance' } }), 0,
    '㉚b 已被更严的那一档冻着,却又落了一条欠款标记 —— 同一件事在风控页出现两行');
  ok('㉚ 两档同时存在:unanchored_credit **单向**盖过 negative_balance(取严),反向一次都不许盖');
}



// ── 会话续期 /refreshtoken(T10,2026-09-06)· 场景 ㉛–㉟ ──────────────────────
//
// 对方 §2.9:玩家在游戏里挂久了、票过期时,对方主动来换一张新票。
// **拒掉的后果是玩家被踢出游戏**,而我方这边看起来一切正常(T10 之前它一直回 906)。
//
// 每条独立断言,不合并 —— 尤其「换新票」与「旧票仍可用」必须分开:
// 合并成一条的话,一个作废旧票的实现照样绿(纪律 ②⁷)。
async function refreshTokenScenarios(pass: string) {
  const base = { GameCode: G_MAIN, Currency: 'USD' };
  const t = await prisma.tenant.create({ data: { slug: `eh-rt-${Date.now()}`, name: 'EH 换票' } });
  created.push(t.id);
  await shelve(t.id, ehCode(G_MAIN));

  const mkUser = async (name: string, dollars: number) => {
    const u = await prisma.user.create({ data: { tenantId: t.id, username: `${name}-${Date.now()}`, passwordHash: pass } });
    if (dollars > 0) await fund(t.id, u.id, dollars);
    return u;
  };
  /** 给玩家造一条**浏览器会话**(与登录时 `createSession` 落的是同一张表)。 */
  const mkSession = (userId: string, msFromNow: number) => prisma.session.create({
    data: {
      userId,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + msFromNow),
    },
  });
  const refresh = (playerCode: string) =>
    call('refreshtoken', { PlayerCode: playerCode, ProviderCode: 'E2EEH' });
  const tokenRow = (token: string) => prisma.providerGameToken.findUnique({ where: { token } });

  // ── ㉛ 正常换票:回新票 + 当前余额 ────────────────────────────────────────
  const uA = await mkUser('eh-rt31', 300);
  await mkSession(uA.id, 30 * 24 * 3_600_000); // 正常登录:30 天
  const oldToken = await mintToken(t.id, uA.id, ehCode(G_MAIN));
  const r31 = await refresh(uA.id);
  assert.equal(r31.status, 200, '㉛ HTTP 恒 200(非 200 会触发对方重试风暴)');
  assert.equal(r31.Code, 0, `㉛ 正常换票应当回 0,实际 ${r31.Code} ${r31.Message} —— 拒掉 = 玩家被踢出游戏`);
  const newToken = String(r31.Value?.SessionToken ?? '');
  assert.match(newToken, /^[0-9a-f]{20}$/, `㉛ 新票不是 20 位十六进制(对方 AuthToken 上限 20 位字母数字),实际「${newToken}」`);
  assert.notEqual(newToken, oldToken, '㉛ 回的是同一枚旧票 —— 那不叫换票');
  assert.equal(usd(r31.Value?.Balance), 300, '㉛ 没有回当前余额');
  assert.equal(r31.Value?.PlayerCode, uA.id, '㉛ 没有回玩家身份');
  ok('㉛ 换票:回一枚新的 20 位票 + 当前余额,业务码 0');

  // ── ㉜ **旧票在自然过期前仍然可用**(对方可能还拿着它在飞)──────────────────
  //
  // 与 ㉛ 分开的理由:一个「换新票顺手作废旧票」的实现在 ㉛ 下完全绿,
  // 而它的真实表现是「换票成功、对方下一笔回调 203」—— 比不换更糟。
  const authOld = await call('auth', { AuthToken: oldToken });
  assert.equal(authOld.Code, 0, `㉜ **旧票被换票作废了**(${authOld.Code} ${authOld.Message})—— 对方可能还在用它`);
  assert.equal(authOld.Value?.PlayerCode, uA.id, '㉜ 旧票认出来的不是同一个玩家');
  const authNew = await call('auth', { AuthToken: newToken });
  assert.equal(authNew.Code, 0, `㉜ 新票用不了(${authNew.Code} ${authNew.Message})—— 换了个认不出来的东西给对方`);
  assert.equal(authNew.Value?.PlayerCode, uA.id, '㉜ 新票认出来的不是同一个玩家');
  ok('㉜ 旧票在自然过期前仍可用,新票同时可用 —— 换票不作废旧票(两条各自断言)');

  // ── ㉝ 票期 = min(默认票期, 玩家会话到期)──────────────────────────────────
  //
  // 玩家登出 / 会话到期之后,游戏里那枚票还活着的话,对方仍能拿它认身份、继续扣钱,
  // 「退出登录」在三方厅里就成了一句空话。
  const uB = await mkUser('eh-rt33', 100);
  const shortMs = 10 * 60_000; // 会话只剩 10 分钟,而默认票期是 1 小时
  const sess = await mkSession(uB.id, shortMs);
  await mintToken(t.id, uB.id, ehCode(G_MAIN)); // 给他一个游戏上下文
  const r33 = await refresh(uB.id);
  assert.equal(r33.Code, 0, `㉝ 布景:换票应当成功,实际 ${r33.Code} ${r33.Message}`);
  const row33 = await tokenRow(String(r33.Value?.SessionToken));
  assert.ok(row33, '㉝ 新票没有落库');
  assert.ok(row33!.expiresAt <= sess.expiresAt,
    `㉝ 新票到期 ${row33!.expiresAt.toISOString()} 晚于玩家会话到期 ${sess.expiresAt.toISOString()}`
    + ' —— 票期没跟随会话,玩家登出后对方仍能拿它扣钱');
  assert.ok(row33!.expiresAt.getTime() < Date.now() + 3_500_000,
    '㉝ 新票仍然活满了默认一小时 —— 封顶那一步没接上(会话只剩 10 分钟)');
  ok('㉝ 票期跟随玩家会话:会话只剩 10 分钟时,新票不超过会话的到期时刻');

  // ── ㉞ 三种拒绝各回各的码,**一条都不是 500**(三条分开)──────────────────
  //
  // 落到 500 的后果是对方一直重试同一笔,而真原因(登出 / 不存在 / 被停用)对谁都不可见。
  const uC = await mkUser('eh-rt34', 100);
  await mintToken(t.id, uC.id, ehCode(G_MAIN));
  // (a) 玩家会话已失效 → 203。**造一条已过期的会话**,证明筛的是「还有效的」而不是「有没有行」。
  await prisma.session.create({
    data: { userId: uC.id, tokenHash: crypto.randomBytes(24).toString('hex'), expiresAt: new Date(Date.now() - 60_000) },
  });
  const r34a = await refresh(uC.id);
  assert.equal(r34a.status, 200, '㉞a 会话失效仍是 HTTP 200(业务结果在 Code)');
  assert.equal(r34a.Code, 203, `㉞a 会话已失效应当回 203 Player Session Expired,实际 ${r34a.Code} ${r34a.Message}`);
  // (b) 玩家不存在 → 201
  const r34b = await refresh('eh-no-such-player-id');
  assert.equal(r34b.status, 200, '㉞b 玩家不存在仍是 HTTP 200');
  assert.equal(r34b.Code, 201, `㉞b 玩家不存在应当回 201,实际 ${r34b.Code} ${r34b.Message}`);
  // (c) 玩家被停用 → 202
  const uD = await mkUser('eh-rt34c', 100);
  await mkSession(uD.id, 30 * 24 * 3_600_000);
  await mintToken(t.id, uD.id, ehCode(G_MAIN));
  await prisma.user.update({ where: { id: uD.id }, data: { status: 'SUSPENDED' } });
  const r34c = await refresh(uD.id);
  assert.equal(r34c.status, 200, '㉞c 玩家被停用仍是 HTTP 200');
  assert.equal(r34c.Code, 202, `㉞c 被停用的玩家应当回 202,实际 ${r34c.Code} ${r34c.Message}`);
  ok('㉞ 三种拒绝:会话失效 203 · 玩家不存在 201 · 被停用 202(三条分开,一条都不是 500)');

  // ── ㉟ **资金保护态的玩家照常换票**,下注那一步才被拒 ──────────────────────
  //
  // 换票不动钱。在这里再加一道资金闸的形态是「两套判定迟早分叉」,而分叉的那一半没有任何报错;
  // 而且换不到票 = 玩家被踢出游戏,他连看一眼自己那局都做不到,却仍然一分钱都动不了。
  const uE = await mkUser('eh-rt35', 100);
  await mkSession(uE.id, 30 * 24 * 3_600_000);
  await mintToken(t.id, uE.id, ehCode(G_MAIN));
  // 走真实路径把他冻上:超单笔上限的无锚入账(T07)。
  const cr = await call('wallet', {
    ...base, PlayerCode: uE.id, Type: 16, TransactionId: `EHRT35-${Date.now()}`,
    Amount: '600.00', TransactionDate: new Date().toISOString(),
  });
  assert.equal(cr.Code, 0, `㉟ 布景:超阈无锚入账仍应照常受理,实际 ${cr.Code} ${cr.Message}`);
  const held = await prisma.user.findUnique({ where: { id: uE.id }, select: { fundsHoldReason: true } });
  assert.equal(held?.fundsHoldReason, 'unanchored_credit', '㉟ 布景:玩家没有进资金保护态,下面两条就都测不到了');
  const r35 = await refresh(uE.id);
  assert.equal(r35.Code, 0,
    `㉟ 资金保护态的玩家换不到票(${r35.Code} ${r35.Message})—— 这里加了第二道资金闸;`
    + '拦他的应当是下注那一步,而不是把他踢出游戏');
  assert.match(String(r35.Value?.SessionToken ?? ''), /^[0-9a-f]{20}$/, '㉟ 保护态玩家没拿到新票');
  // 反方向:下注那一步的闸必须真的还在(只钉「换票成功」的话,把两道闸都拆了照样绿)。
  const b35 = await call('deduct', {
    ...base, PlayerCode: uE.id, Type: 1, GameRoundId: 'RRT35', TransactionId: 'EHBRT35', Amount: '10.00',
  });
  assert.equal(b35.Code, 202,
    `㉟ 保护态玩家下注没有被拒(${b35.Code} ${b35.Message})—— T08 那道闸没了,换票放行就成了真漏洞`);
  ok('㉟ 资金保护态玩家:换票成功(换票不动钱)· 下注被 202 拒(闸在下注那一步,不在这里)');
}

// ── 双密钥入站验签(T10)· 场景 ㊱ ──────────────────────────────────────────
//
// 换钥过渡期两把都收 = 零停机。三条**分开**断言:主通过 / 副通过 / 都不对被拒。
// 合并的话,一个「只认副密钥」的实现照样能让「副通过」那条绿(纪律 ②⁷)。
async function dualKeyScenarios(tenantId: string, userId: string, gameCode: string) {
  const SECOND = 'eh-e2e-secondary-key';
  const THIRD = 'eh-e2e-wrong-key';
  const token = await mintToken(tenantId, userId, gameCode);

  // 判据用 `auth`:签名过了才走得到 token 校验(有效 token → 0);签名没过一律 907。
  // 所以 **Code 0 = 这把密钥通过了验签**,907 = 没通过 —— 两者分得干干净净。
  await configureIntegration(
    ELITEHUBZ_PROVIDER, { values: { ...EH_VALUES, apiKeySecondary: SECOND }, enabled: true }, 'e2e-elitehubz',
  );

  const withPrimary = await call('auth', { AuthToken: token });
  assert.equal(withPrimary.Code, 0,
    `㊱a 主密钥签的请求被拒了(${withPrimary.Code})—— 加了副密钥把主密钥挤掉了,换钥反而制造停机`);
  const withSecondary = await call('auth', { AuthToken: token }, { key: SECOND });
  assert.equal(withSecondary.Code, 0,
    `㊱b 副密钥签的请求被拒了(${withSecondary.Code})—— 过渡期没有零停机,对方切钥那一刻全部回调失败`);
  const withThird = await call('auth', { AuthToken: token }, { key: THIRD });
  assert.equal(withThird.Code, 907,
    `㊱c 一把都不对的请求居然通过了(${withThird.Code})—— 验签形同虚设`);

  // 清副:回到平时的状态(只有一把)。**副密钥清掉之后它必须立刻失效** ——
  // 不然换钥流程第 4 步「清副」就是一句空话,旧钥永久有效。
  // ⚠️ 必须显式传空串:`configureIntegration` 只遍历传进去的键,不传 = 那一格原样留着
  //(空串走 `delete draft.config[k]`,才是真的清掉)。
  await configureIntegration(
    ELITEHUBZ_PROVIDER, { values: { ...EH_VALUES, apiKeySecondary: '' }, enabled: true }, 'e2e-elitehubz',
  );
  const clearedSecondary = await call('auth', { AuthToken: token }, { key: SECOND });
  assert.equal(clearedSecondary.Code, 907,
    `㊱d 副密钥清空后应立即失效(907),实际 ${clearedSecondary.Code} —— 清副没有生效,旧钥永久有效`);
  const afterClear = await call('auth', { AuthToken: token });
  assert.equal(afterClear.Code, 0, '㊱d 清空副密钥之后主密钥也不通了 —— 清副把整条验签弄坏了');
  ok('㊱ 双密钥:主通过 · 副通过 · 两把都不对被 907 拒 · 清空副密钥后它立刻失效(四条各自断言)');
}

// ── 时钟偏差量测(T10,P-7)· 场景 ㊲ ───────────────────────────────────────
//
// 量测挂在**出站**响应头 `Date` 上,而本脚本扮演的是对方、只发入站回调 ——
// 所以这两条直接调量测出口(它与 `client.ehCall` / `betdata.betdataCall` 里调的是同一个函数,
// 接线由 `test/ehRefreshTokenClockKeys.test.ts` 逐处钉住)。
// 两条**分开**:「超阈要亮」和「阈值内不许亮」是两件事,合并的话一个恒亮的实现照样绿。
async function clockSkewScenarios() {
  const { noteClockSkew, readEhClockLine, _resetClockSkewMemoForTest } = await import('../src/lib/elitehubzClockSkew');
  const { EH_CLOCK_STATE_KEY, parseClockSkew, clockSkewFailing, clockSkewAlert } =
    await import('../src/lib/elitehubzClockSkewSpec');

  const before = await prisma.systemState.findUnique({ where: { key: EH_CLOCK_STATE_KEY } });
  const readState = async () => parseClockSkew(
    (await prisma.systemState.findUnique({ where: { key: EH_CLOCK_STATE_KEY }, select: { value: true } }))?.value,
  );
  /**
   * 造一个「对方响应头」:相对我方时钟偏 `sec` 秒(正 = 对方快)。
   *
   * ⚠️ **我方那一刻必须取整到秒**(下面 `nowWhole()`):HTTP 日期头只到秒,
   * `toUTCString()` 会把毫秒截掉 —— 拿一个带毫秒的「现在」去构造,量出来就是
   * `6000 − 那几百毫秒`(第一次跑实测 5602),断言当场红在夹具上而产品没问题。
   */
  const theirDate = (now: Date, sec: number) => new Date(now.getTime() + sec * 1000).toUTCString();
  const nowWhole = () => new Date(Math.floor(Date.now() / 1000) * 1000);

  try {
    // ── ㊲a 注入 6 秒偏差 → 超阈,文案说得出差多少、往哪边差、会导致什么 ──────
    _resetClockSkewMemoForTest();
    const now = nowWhole();
    const skew = await noteClockSkew(theirDate(now, 6), '出站 POST /api/sm/services/games', now);
    assert.equal(skew, 6_000, `㊲a 量出来的偏差不是 6 秒,实际 ${skew}`);
    const rec = await readState();
    assert.ok(rec, '㊲a 读数没有落进 SystemState[elitehubz:clockSkew] —— 服务状况页永远看不到');
    assert.equal(rec!.skewMs, 6_000, '㊲a 落库的偏差值不对');
    assert.equal(clockSkewFailing(rec!.skewMs), true, '㊲a 6 秒偏差没有被判成超阈 —— 告警不会响');
    // 告警本体(`reportCondition` 拿到的就是这个对象;接线由单测守卫钉)。
    const alert = clockSkewAlert(rec!.skewMs, rec!.source);
    const text = `${alert.title} ${alert.detail}`;
    assert.ok(text.includes('6.0 秒'), `㊲a 告警文案没说差多少:${alert.title}`);
    assert.ok(text.includes('对方的时钟比我方快'), `㊲a 告警文案没说往哪边差:${alert.title}`);
    assert.ok(text.includes('907'), '㊲a 告警文案没说会导致什么(回调被按时戳超窗拒掉)');
    // 服务状况页那一行(运营真正看到的东西)
    const line = await readEhClockLine();
    assert.ok(line.includes('6.0 秒') && line.includes('对方的时钟比我方快') && line.includes('超过告警线'),
      `㊲a 服务状况页那一行没说清:${line}`);
    ok('㊲a 时钟偏差 6 秒:落库 + 判成超阈 + 告警与卡片都说得出「差多少 · 往哪边差 · 会导致什么」');

    // ── ㊲b 偏差 1 秒 → **不许亮** ──────────────────────────────────────────
    //
    // 两台机器的时钟本来就不会完全相等。按「不为零就黄」写的话这一行永远黄着,
    // 而一页里只要有一行永远黄的,整页就没人看了(本项目实撞过)。
    _resetClockSkewMemoForTest();
    const now2 = nowWhole();
    const skew2 = await noteClockSkew(theirDate(now2, 1), '出站 GET /api/sm/services/providers', now2);
    assert.equal(skew2, 1_000, `㊲b 量出来的偏差不是 1 秒,实际 ${skew2}`);
    const rec2 = await readState();
    assert.equal(rec2!.skewMs, 1_000, '㊲b 落库的偏差值不对');
    assert.equal(clockSkewFailing(rec2!.skewMs), false, '㊲b 1 秒偏差被判成超阈 —— 这一行会永远黄着');
    const line2 = await readEhClockLine();
    assert.ok(line2.includes('正常'), `㊲b 阈值内那一行没说「正常」:${line2}`);
    assert.ok(!line2.includes('超过告警线'), `㊲b 阈值内却写着超过告警线:${line2}`);
    ok('㊲b 时钟偏差 1 秒:照常落库,但**不判超阈、卡片写「正常」**(正常的不许黄)');

    // ── ㊲c 拿不到对方 Date 头 → 什么都不做(**不是记 0**)────────────────────
    //
    // 记 0 = 「两边时钟完全一致」,那是本项目最典型的假绿形态。
    _resetClockSkewMemoForTest();
    const skew3 = await noteClockSkew(null, '出站 无 Date 头', new Date());
    assert.equal(skew3, null, '㊲c 拿不到对方 Date 头时没有返回 null');
    const rec3 = await readState();
    assert.equal(rec3!.skewMs, 1_000, '㊲c 没有读数却改写了库里那一行 —— 上一次的真读数被 0 冲掉了');
    ok('㊲c 拿不到对方 Date 头:不落库、不判定(记 0 等于谎报「两边完全一致」)');
  } finally {
    // 共享库(betting_test)里这一行是全局的,跑完放回原样 ——
    // 留下测试值会给下一个按它断言的人挖坑(纪律:清理写在「跑完」上,不是「跑绿」上)。
    if (before) {
      await prisma.systemState.update({ where: { key: EH_CLOCK_STATE_KEY }, data: { value: before.value } });
    } else {
      await prisma.systemState.deleteMany({ where: { key: EH_CLOCK_STATE_KEY } });
    }
    _resetClockSkewMemoForTest();
  }
}


// ── 块 A 收口(T11,2026-09-06)· 场景 ㊳–㊶ ────────────────────────────────────
//
// 三件事,全部是**没有任何断言证明过**的动作(不是"实现可能错",是"从没跑过"):
// ㊳ 作废之后对方补发派彩 —— 今天照常入账,玩家两头拿(🔴 双付);
// ㊴ 0 元派彩 —— 今天写一条 0 元分录,玩家余额记录里出现「派彩 $0.00」;
// ㊵ `/complete` 双发 —— 第二次若还带钱就再入一次账(玩家凭空多拿)。
// 每条都配**反向断言**:没作废的局照常入账 · 非零派彩不受影响 · 未配置时不写读数。
// 装成「永远拒 / 永远跳过」是这类闸最常见的坏法,只有反向那一条能把它抓出来。

async function t11WalletScenarios(tenantId: string, gameCode: string, pass: string) {
  const base = { GameCode: G_MAIN, Currency: 'USD' };
  const VENDOR = 'E2EEH';
  const mkUser = async (name: string, dollars: number) => {
    const u = await prisma.user.create({ data: { tenantId, username: `${name}-${Date.now()}`, passwordHash: pass } });
    await fund(tenantId, u.id, dollars);
    return u;
  };
  const bet = (p: string, round: string, tx: string, amount: string) =>
    call('deduct', { ...base, PlayerCode: p, Type: 1, GameRoundId: round, TransactionId: tx, Amount: amount });
  const roundTxns = (userId: string, roundRef: string) =>
    prisma.providerTransaction.count({ where: { provider: ELITEHUBZ_PROVIDER, tenantId, userId, roundRef } });

  // ═══ ㊳ 作废之后对方补发派彩 → 拒(🔴 双付路径,T09 抛出的 D-46)═══════════
  //
  // 运营在悬单页点「作废退回」= 本金已经退还玩家。对方随后补发的那笔派彩若照常入账,
  // 玩家**两头都拿**,而账目仍然是平的、零报错 —— 只有 T09 那张表在事后计数。
  const u38 = await mkUser('eh-t11-38', 100);
  assert.equal((await bet(u38.id, 'R38', 'EHB38', '40.00')).Code, 0, '㊳ 布景:下注 $40');
  assert.equal(await balanceOf(tenantId, u38.id), CENTS(60), '㊳ 布景:扣款后 $60');

  // 悬单的判据是「最早那笔下注早于 now − 阈值」——把下注时刻拨回 48 小时前,
  // 它才进得了悬单表(**改的是夹具的时刻,不是判定的阈值**:阈值是平台级配置,
  // 动它会影响同库里别人的用例)。
  const betRef38 = `${VENDOR}:R38:EHB38:1`;
  await prisma.providerTransaction.updateMany({
    where: { provider: ELITEHUBZ_PROVIDER, tenantId, userId: u38.id, txRef: betRef38 },
    data: { createdAt: new Date(Date.now() - 48 * 3_600_000) },
  });
  const voided = await voidPendingRound({
    provider: ELITEHUBZ_PROVIDER, tenantId, userId: u38.id, gameCode,
    roundRef: 'R38', txRef: betRef38, reason: 'e2e:块A收口', operatorLabel: 'e2e-elitehubz',
  });
  assert.equal(voided.refundedCents, String(CENTS(40)), '㊳ 布景:作废退回 $40');
  assert.equal(await balanceOf(tenantId, u38.id), CENTS(100), '㊳ 布景:本金已经退回玩家,余额回到 $100');

  const jBefore38 = await journals(tenantId);
  const rowsBefore38 = await roundTxns(u38.id, 'R38');
  const flagsBefore38 = await prisma.riskFlag.count({
    where: { tenantId, userId: u38.id, type: 'voided_round_credit' },
  });

  // ㊳a 派彩必须被拒 —— 而且是**业务码**,不是 500、不是 -1(那两档对方会当我方故障并重投)
  const w38 = await call('win', { ...base, PlayerCode: u38.id, Type: 2, GameRoundId: 'R38', TransactionId: 'EHW38', Amount: '500.00' });
  assert.equal(w38.status, 200, '㊳a 被拒的派彩仍是 HTTP 200(非 200 会触发对方重试风暴)');
  assert.equal(w38.Code, 401, `㊳a 作废后的派彩必须回 401 ROUND_NOT_FOUND,实际 ${w38.Code} ${w38.Message}`);
  assert.match(w38.Message, /round_voided/, `㊳a 拒绝原因没说是「这一局已被作废」:${w38.Message}`);
  assert.equal(await balanceOf(tenantId, u38.id), CENTS(100), '㊳a **玩家一分钱都没多拿**(这就是双付的反面)');
  assert.equal(await journals(tenantId), jBefore38, '㊳a 被拒的派彩零新增分录');
  assert.equal(await roundTxns(u38.id, 'R38'), rowsBefore38, '㊳a 被拒的派彩零落库');
  ok('㊳a 作废后对方补发派彩:401 拒 + 余额未动 + 零分录零落库(🔴 双付路径已堵)');

  // ㊳b 拒了之后**要有人知道** —— 拒绝不落流水行,T09 那张表从此数不到这一笔,
  // 所以信号必须由拦截点自己承担,否则堵住双付的同时把唯一的信号也堵没了。
  const flag38 = await prisma.riskFlag.findFirst({
    where: { tenantId, userId: u38.id, type: 'voided_round_credit' },
    orderBy: { createdAt: 'desc' },
  });
  assert.equal(
    await prisma.riskFlag.count({ where: { tenantId, userId: u38.id, type: 'voided_round_credit' } }),
    flagsBefore38 + 1,
    '㊳b 拒了却没有留下任何信号 —— 两边对这一局的结论已经分叉,而没有人会知道',
  );
  assert.equal((flag38!.detail as Record<string, unknown>).roundRef, 'R38', '㊳b 标记里没说是哪一局');
  assert.equal((flag38!.detail as Record<string, unknown>).verb, 'win', '㊳b 标记里没说被拒的是哪个动词');
  ok('㊳b 拒了之后留下运营看得见的信号:风控标记 +1,说得出是哪一局、哪个动词');

  // ㊳c 结算完成同样被拒(它可能带 TotalPayout,是派彩的另一半)—— **单独一条**,
  // 与 ㊳a 合并的话只挂一个动词也照样绿(纪律 ②⁷)。
  const c38 = await call('complete', { ...base, PlayerCode: u38.id, Type: 5, GameRoundId: 'R38', TransactionId: 'EHC38', CreditToWallet: true, TotalPayout: '500.00' });
  assert.equal(c38.Code, 401, `㊳c 作废后的结算完成必须回 401,实际 ${c38.Code} ${c38.Message}`);
  assert.match(c38.Message, /round_voided/, `㊳c 拒绝原因没说是「这一局已被作废」:${c38.Message}`);
  assert.equal(await balanceOf(tenantId, u38.id), CENTS(100), '㊳c 结算完成带的 TotalPayout 也没入账');
  assert.equal(await journals(tenantId), jBefore38, '㊳c 被拒的结算完成零新增分录');
  ok('㊳c 作废后对方发结算完成(带 TotalPayout):同样 401 拒,零入账(两个动词各钉一条)');

  // ㊳d **退款族不受这道闸影响** —— 对方在作废后发退款是合理的(它也认为该退)。
  // 再退一次由既有的「合计不超未退回部分」挡住:回的是**退款族自己的**拒绝原因,
  // 不是 round_voided。闸装到退款上的形态是:对方永远退不掉,而两边账目对不上。
  const r38 = await call('refund', { ...base, PlayerCode: u38.id, Type: 4, GameRoundId: 'R38', TransactionId: 'EHR38', Amount: '0.00' });
  assert.doesNotMatch(r38.Message, /round_voided/,
    `㊳d 退款被「已作废」那道闸挡住了(${r38.Message})—— 闸只许挡入账方向`);
  assert.match(r38.Message, /already_reversed/,
    `㊳d 退款没有走到退款族自己的判定(实际 ${r38.Code} ${r38.Message})`);
  // 真的还能动钱:Type 8 任意调整(负数,不走无锚闸)在作废之后照样受理。
  const adj38 = await call('refund', { ...base, PlayerCode: u38.id, Type: 8, GameRoundId: 'R38', TransactionId: 'EHA38', Amount: '-1.00' });
  assert.equal(adj38.Code, 0, `㊳d 作废后的退款族调整必须照常受理,实际 ${adj38.Code} ${adj38.Message}`);
  assert.equal(await balanceOf(tenantId, u38.id), CENTS(99), '㊳d 调整真的动了钱(−$1)—— 退款族确实没被这道闸挡住');
  ok('㊳d 退款族不受影响:重复取消回的是退款族自己的 already_reversed(不是 round_voided),Type 8 调整照常动钱');

  // ㊳e **反向断言:没被作废的局,派彩照常入账**。
  // 少了这一条,把闸写成「永远拒」也全绿 —— 而那是这类闸最常见的坏法。
  //
  // ⚠️ 用的是**同一个玩家的另一局**,不是另一个玩家:闸若写成「这个玩家有过作废就拒」
  // (查作废行时漏掉局锚那一段),换个玩家的用例照样绿,而这个玩家从此再也收不到派彩。
  const balBefore38e = await balanceOf(tenantId, u38.id);
  assert.equal((await bet(u38.id, 'R38B', 'EHB38B', '40.00')).Code, 0, '㊳e 布景:同一个玩家在另一局下注 $40');
  const w38b = await call('win', { ...base, PlayerCode: u38.id, Type: 2, GameRoundId: 'R38B', TransactionId: 'EHW38B', Amount: '90.00' });
  assert.equal(w38b.Code, 0, `㊳e 没作废的那一局派彩被拒了(${w38b.Code} ${w38b.Message})—— 闸装成了「永远拒」`);
  assert.equal(await balanceOf(tenantId, u38.id), balBefore38e - CENTS(40) + CENTS(90),
    '㊳e 没作废的那一局:$90 派彩真的进了余额');
  assert.equal(
    await prisma.riskFlag.count({ where: { tenantId, userId: u38.id, type: 'voided_round_credit' } }), flagsBefore38 + 1,
    '㊳e 正常的派彩也落了「作废后仍来派彩」标记 —— 那一页很快就没人看了');
  ok('㊳e 反向:**同一个玩家**没被作废的那一局派彩照常入账($90 到账)、不多落标记(闸认的是局,不是人)');

  // ═══ ㊴ 0 元派彩:零分录、零流水行,完结事件照发 ═══════════════════════════
  //
  // 战役 P-8(盘点 #10:三家三种写法收成一种)。今天会写一条 0 元 PAYOUT 凭证 +
  // 两条 0 元 posting + 一行 0 元 WIN —— 玩家余额记录里因此出现「派彩 $0.00」。
  const u39 = await mkUser('eh-t11-39', 100);
  assert.equal((await bet(u39.id, 'R39', 'EHB39', '10.00')).Code, 0, '㊴ 布景:下注 $10');
  const jBefore39 = await journals(tenantId);
  const rowsBefore39 = await roundTxns(u39.id, 'R39');

  const w39 = await call('win', { ...base, PlayerCode: u39.id, Type: 2, GameRoundId: 'R39', TransactionId: 'EHW39', Amount: '0.00', CompleteRound: true });
  assert.equal(w39.Code, 0, `㊴a 0 元派彩必须回 Code 0(对方要的是「我收到了」),实际 ${w39.Code} ${w39.Message}`);
  assert.equal(usd(w39.Value?.CurrentBalance), 90, '㊴a 回给对方的余额快照仍是此刻真实余额 $90');
  assert.equal(await journals(tenantId), jBefore39, '㊴a **零分录** —— 0 元凭证 + 两条 0 元 posting 是玩家余额记录里那行「派彩 $0.00」的来源');
  ok('㊴a 0 元派彩:回 Code 0 + 余额快照正确 + 账本零新增分录');

  assert.equal(await roundTxns(u39.id, 'R39'), rowsBefore39,
    '㊴b **零流水行** —— 落一行 0 元 WIN 同样会出现在玩家的游戏记录里');
  ok('㊴b 0 元派彩:三方流水零新增行(该局仍然只有那一笔下注)');

  assert.equal(await settledEvents(tenantId, G_MAIN, 'R39'), 1,
    '㊴c **完结事件照发** —— 跳过分录不等于跳过这一局结束了这件事;不发的话返佣/返水永远等不到这一局');
  ok('㊴c 0 元派彩:`round.settled` 照发一条(跳过的只有钱那一半)');

  // ㊴d 反向:非零派彩**不受影响**(别把跳过写成「永远跳过」)。
  const u39b = await mkUser('eh-t11-39b', 100);
  assert.equal((await bet(u39b.id, 'R39B', 'EHB39B', '10.00')).Code, 0, '㊴d 布景:下注 $10');
  const jBefore39b = await journals(tenantId);
  const w39b = await call('win', { ...base, PlayerCode: u39b.id, Type: 2, GameRoundId: 'R39B', TransactionId: 'EHW39B', Amount: '0.01', CompleteRound: true });
  assert.equal(w39b.Code, 0, '㊴d 布景:1 分的派彩');
  assert.equal(await balanceOf(tenantId, u39b.id), CENTS(90) + 1n, '㊴d 1 分派彩必须真的入账(跳过的判据是「等于 0」,不是「很小」)');
  assert.equal(await journals(tenantId), jBefore39b + 1, '㊴d 非零派彩照记一条分录');
  assert.equal(await roundTxns(u39b.id, 'R39B'), 2, '㊴d 非零派彩照落一行流水(下注 + 派彩)');
  ok('㊴d 反向:1 分的派彩照常入账、照记分录、照落流水(跳过不是「永远跳过」)');
}

// ═══ ㊵ `/complete` 双发:第二次不再入账、不重发事件 ═══════════════════════════
//
// 对方先发 `Win`(带 `CompleteRound=true`)、我方发出 `round.settled`;它随后又发一次
// `/complete` 还带着 `TotalPayout`,第二次若照常入账,玩家凭空多拿一笔,而账目仍然是平的。
//
// 勘误(2026-09-17):盘点 #11 原来的实质是「逐局返佣按第一次净亏计提、整轮锚占住不重算 → 佣金高估」,
// 本节因此曾把生产的 `referral-commission` 订阅者喂一遍并断言计提额。逐局净亏计佣已随
// PRD `2026-09-17-referral-turnover-commission` 删除(新佣金按天有效投注结算,派彩不影响佣金),
// 那几条断言随之删除;余额 / 分录 / 事件数 / 流水净亏这几条仍然成立,原样保留。
/**
 * ㉑ 三方**真人类**游戏「一局派彩正好等于下注」= 和局退本,这一局不算流水(PRD 2026-10-11-live-push-void)。
 *
 * 认定挂在整局结算出口上,所以这里全部走**真回调路由**(deduct → win CompleteRound),不直调认定函数 ——
 * 直调的话「整局结算出口没接上」这件事永远验不到。每一样各一条断言,不合并(纪律 ②⁷)。
 */
async function pushVoidScenarios(pass: string) {
  const gLive = await prisma.providerGame.upsert({
    where: { provider_externalCode: { provider: ELITEHUBZ_PROVIDER, externalCode: G_LIVE } },
    update: { enabled: true, upstreamEnabled: true, disabledReason: null, disabledAt: null, category: 'live' },
    create: { provider: ELITEHUBZ_PROVIDER, code: ehCode(G_LIVE), externalCode: G_LIVE, name: 'E2E 真人百家乐', category: 'live', vendorCode: E2E_VENDOR, vendorName: 'E2E 假厂商' },
  });
  const gSlot = await seedGame(G_MAIN, 'E2E 主力机'); // 电子类:对照组
  const t = await prisma.tenant.create({
    data: {
      slug: `eh-e2e21-${Date.now()}`, name: 'EH E2E 和局退本',
      config: { vip: { enabled: true, tiers: [{ name: '青铜', xpThresholdCents: 0 }, { name: '白银', xpThresholdCents: 99_999_999 }] } },
    },
  });
  created.push(t.id);
  await shelve(t.id, gLive.code);
  await shelve(t.id, gSlot.code);
  // 场馆行:没归属的游戏系数按 0、经验不涨 —— 不建的话「经验扣回」验不到任何东西(⑭ 同一条理由)。
  await createVenue(t.id, { key: 'e2eeh21-live', name: 'E2E 真人 × 假厂商', rule: 'vendor', categoryKey: 'live', vendorKey: E2E_VENDOR });
  await createVenue(t.id, { key: 'e2eeh21-egame', name: 'E2E 电子 × 假厂商', rule: 'vendor', categoryKey: 'egame', vendorKey: E2E_VENDOR });
  assert.equal((await venueOfGame(t.id, gLive.code, 'provider'))?.key, 'e2eeh21-live', '㉑ 前置(夹具不够):真人游戏没归属到场馆行,经验与有效投注都按 0 算,下面验不到扣回');
  assert.equal((await venueOfGame(t.id, gSlot.code, 'provider'))?.key, 'e2eeh21-egame', '㉑ 前置(夹具不够):电子游戏没归属到场馆行');
  const ann = await prisma.user.create({ data: { tenantId: t.id, username: 'eh-ann21', passwordHash: pass } });
  const ben = await prisma.user.create({ data: { tenantId: t.id, username: 'eh-ben21', passwordHash: pass } });
  await fund(t.id, ann.id, 1000);
  await fund(t.id, ben.id, 100);
  const grant = await prisma.bonusGrant.create({
    data: {
      tenantId: t.id, userId: ann.id, currency: 'USD', amountCents: CENTS(50),
      wageringRequiredCents: CENTS(10000), status: 'ACTIVE', expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  const live = { GameCode: G_LIVE, Currency: 'USD' };
  const slot = { GameCode: G_MAIN, Currency: 'USD' };
  const VENDOR = 'E2EEH'; // ehVendorOf('E2EEH_LIVE')
  const xpOf = async (userId: string) => (await prisma.user.findUnique({ where: { id: userId }, select: { vipXp: true } }))?.vipXp;
  const progress = async () => (await prisma.bonusGrant.findUnique({ where: { id: grant.id } }))?.wageringProgressCents;
  const markers = (where: Prisma.ProviderRoundPushVoidWhereInput) => prisma.providerRoundPushVoid.findMany({ where: { tenantId: t.id, ...where } });
  const play = async (userId: string, g: Record<string, unknown>, round: string, betTx: string, bet: string, win: string) => {
    assert.equal((await call('deduct', { ...g, PlayerCode: userId, Type: 1, GameRoundId: round, TransactionId: betTx, Amount: bet })).Code, 0, `㉑ 布景:${round} 下注 ${bet}`);
    const w = await call('win', { ...g, PlayerCode: userId, Type: 2, GameRoundId: round, TransactionId: `${betTx}W`, Amount: win, CompleteRound: true });
    assert.equal(w.Code, 0, `㉑ 布景:${round} 派彩 ${win} 并结算完成 —— 实际 ${w.Code} ${w.Message}`);
  };
  // 认定由订阅者 `push-void` 在派彩之后单独跑(批量投递),生产上最多晚十几秒。这里把本租户待投递的
  // 事件当场投完再断言 —— 不投的话「没认定」只是因为还没轮到,㉑① 那条对照组会白绿。
  const drain = async () => {
    ensurePromoSubscribers();
    const r = await dispatchPendingBatch(500, undefined, t.id);
    assert.equal(r.failed + r.retry, 0, `㉑ 布景:投递有失败 / 待重试(failed=${r.failed} retry=${r.retry}),下面的断言不可信`);
  };
  const dayStart = new Date(Date.now() - 86_400_000);
  const dayEnd = new Date(Date.now() + 86_400_000);

  // ㉑① 对照组:电子游戏赢 1 倍(派彩 = 下注)照算 —— 那是真赢
  await play(ann.id, slot, 'R21S', 'EH21S', '100.00', '100.00');
  await drain();
  assert.equal((await markers({ userId: ann.id, rawRoundRef: 'R21S' })).length, 0, '㉑① 电子游戏赢 1 倍被认定成了和局退本 —— 9-10「不许猜」防的正是它');
  assert.equal(await progress(), CENTS(100), '㉑① 前置:电子游戏推进了打码 $100');
  assert.equal(await xpOf(ann.id), CENTS(100), '㉑① 前置:电子游戏涨了经验 $100');
  ok('㉑① 电子游戏赢 1 倍照算(不认定、打码与经验都留着)');

  // ㉑② 真人押庄 40 开和退 40:整局不算 —— 打码、经验、实时返水当场扣回
  const anchorA = `eh:${VENDOR}:R21A:EH21A:1`;
  assert.equal((await call('deduct', { ...live, PlayerCode: ann.id, Type: 1, GameRoundId: 'R21A', TransactionId: 'EH21A', Amount: '40.00' })).Code, 0, '㉑② 布景:真人下注 $40');
  assert.equal(await progress(), CENTS(140), '㉑② 前置:真人下注先推进了打码(下注时就计,结算后才冲)');
  // 实时返水由异步订阅者计提,这里按生产侧同源的锚造一行(⑭ 同一做法),验「认定时把它冲掉」。
  const dk = rebateDateKey(new Date(), 480);
  await prisma.rebateAccrualLog.create({ data: { tenantId: t.id, userId: ann.id, anchor: anchorA, grantedCents: CENTS(1), turnoverCents: CENTS(40), dateKey: dk, groupKey: 'rt:e2eeh21-live', reversedBetCents: null } });
  await prisma.rebateSettlement.create({ data: { tenantId: t.id, userId: ann.id, dateKey: dk, groupKey: 'rt:e2eeh21-live', groupName: 'E2E 真人', mode: 'realtime', turnoverCents: CENTS(40), rebateCents: CENTS(1) } });
  const winA = await call('win', { ...live, PlayerCode: ann.id, Type: 2, GameRoundId: 'R21A', TransactionId: 'EH21AW', Amount: '40.00', CompleteRound: true });
  assert.equal(winA.Code, 0, `㉑② 布景:开和退本 $40 并结算完成 —— 实际 ${winA.Code} ${winA.Message}`);
  // 派彩已经付了、认定还没轮到:这一刻没有认定记录 —— 证明认定不在派彩事务里(放回去的话派彩会被拖到超时)
  assert.equal((await markers({ userId: ann.id, rawRoundRef: 'R21A' })).length, 0, '㉑② 认定又跑在派彩事务里了 —— 远端库慢时派彩会超时付不出钱');
  await drain();
  const mA = await markers({ userId: ann.id, rawRoundRef: 'R21A' });
  assert.equal(mA.length, 1, '㉑② 真人局派彩正好等于下注却没认定 —— 整局结算出口没接上,或类别没读对');
  assert.equal(mA[0].deductCents, CENTS(40), '㉑② 认定记录的「还要额外扣」不是下注额');
  assert.equal(await progress(), CENTS(100), '㉑② 打码没扣回 —— 和局退本那 $40 照样推进了奖金打码');
  assert.equal(await xpOf(ann.id), CENTS(100), '㉑② VIP 经验没扣回');
  const st = await prisma.rebateSettlement.findFirst({ where: { tenantId: t.id, userId: ann.id, dateKey: dk, groupKey: 'rt:e2eeh21-live' } });
  assert.equal(st?.rebateCents, 0n, '㉑② 实时返水没扣回');
  ok('㉑② 真人押庄 40 开和退 40:认定一次,打码 / 经验 / 实时返水当场扣回');

  // ㉑③ 补漏再发一次结算事件:不重复认定、不重复扣(经验是直接减,冲两遍会少掉 $40)
  await emitProviderRoundSettled(prisma, { provider: ELITEHUBZ_PROVIDER, tenantId: t.id, userId: ann.id, gameCode: gLive.code, rawRoundRef: 'R21A', txRef: `${VENDOR}:R21A:EH21A:1`, source: 'backfill', occurredAt: new Date() });
  await drain();
  assert.equal((await markers({ userId: ann.id, rawRoundRef: 'R21A' })).length, 1, '㉑③ 重复结算事件认定了两次');
  assert.equal(await xpOf(ann.id), CENTS(100), '㉑③ 重复结算事件把经验又扣了一次');
  assert.equal(await progress(), CENTS(100), '㉑③ 重复结算事件把打码又扣了一次');
  ok('㉑③ 同一局的结算事件再来一次:只认定一次、只扣一次');

  // ㉑④ 同一桌同一局两名玩家都开和:各认定一次(唯一键含玩家,不含的话第二个人被当成重复漏掉)
  await play(ben.id, live, 'R21A', 'EH21B', '20.00', '20.00');
  await drain();
  assert.equal((await markers({ rawRoundRef: 'R21A' })).length, 2, '㉑④ 同一局第二位玩家的和局退本被当成重复漏掉了');
  assert.equal(await xpOf(ben.id), 0n, '㉑④ 第二位玩家的经验没扣回');
  ok('㉑④ 同一局两名玩家:各认定一次、各扣各的');

  // ㉑⑤ 有效投注 / 活动出款流水 / 「我的数据」/ VIP 周期门槛:都不含那 $40(电子 $100 照算)
  assert.equal(await effectiveBetCents(t, ann.id, { gte: dayStart, lt: dayEnd }), CENTS(100), '㉑⑤ 有效投注(日结内核)含了和局退本那 $40');
  assert.equal(await turnoverSinceCents(t.id, ann.id, dayStart), CENTS(100), '㉑⑤ 活动出款流水含了和局退本那 $40');
  assert.equal((await playerStats(t, ann.id, '7d')).betCents, CENTS(100), '㉑⑤ 账户总览「我的数据」近 7 天含了和局退本那 $40');
  assert.equal((await periodXpByUser(t, dayStart, dayEnd)).get(ann.id), CENTS(100), '㉑⑤ VIP 周期礼金门槛含了和局退本那 $40');
  ok('㉑⑤ 有效投注 / 活动出款流水 / 我的数据 / VIP 周期门槛都不含和局退本那一注');

  // ㉑⑥ 认定后又被取消:钱照常退,四样不再冲,日结只扣一次
  // 同一真人场馆里先放一注正常输掉的 $50 —— 不放的话「扣两次」会被夹 0 吃掉,看不出来(纪律 ②⁶)。
  await play(ann.id, live, 'R21L', 'EH21L', '50.00', '0.00');
  await play(ann.id, live, 'R21C', 'EH21C', '40.00', '40.00');
  await drain();
  assert.equal((await markers({ userId: ann.id, rawRoundRef: 'R21C' })).length, 1, '㉑⑥ 前置:R21C 被认定了');
  const xpBeforeCancel = await xpOf(ann.id);
  assert.equal(xpBeforeCancel, CENTS(150), '㉑⑥ 前置:经验 = 电子 100 + 真人输掉的 50');
  const cancel = await call('refund', { ...live, PlayerCode: ann.id, Type: 4, GameRoundId: 'R21C', TransactionId: 'EH21CR', Amount: '0.00' });
  assert.equal(cancel.Code, 0, `㉑⑥ 认定后取消整局必须受理,实际 ${cancel.Code} ${cancel.Message}`);
  await drain();
  assert.equal(await xpOf(ann.id), xpBeforeCancel, '㉑⑥ 取消又把已经扣过的经验再扣了一次');
  assert.equal((await markers({ userId: ann.id, rawRoundRef: 'R21C' }))[0].deductCents, 0n, '㉑⑥ 取消后认定记录里「还要额外扣」没减到 0 —— 日结会扣两次');
  assert.equal(await effectiveBetCents(t, ann.id, { gte: dayStart, lt: dayEnd }), CENTS(150), '㉑⑥ 取消后有效投注扣了两次(或没扣)—— 应是电子 100 + 真人输掉的 50');
  assert.equal(await turnoverSinceCents(t.id, ann.id, dayStart), CENTS(150), '㉑⑥ 取消后活动出款流水不对 —— 应是 100 + 50');
  assert.equal(await balanceOf(t.id, ann.id), CENTS(950), '㉑⑥ 账实相符:只有真人输掉的 $50 真的离开了余额');
  ok('㉑⑥ 认定后取消:钱照常退、经验不再扣、日结与活动流水都只扣一次');

  // ㉑⑦ 派彩之后、认定之前就被取消(认定晚于派彩十几秒,这个窗口是真的):
  // 认定按锁内**当下**的行重算 —— 本金已退,投注 0 ≠ 派彩,不认定;取消那边已经冲过一次,不许再冲。
  // 拿事件快照判的话会照样认定,经验与有效投注各被多扣 $30。
  const xpBeforeD = await xpOf(ann.id);
  await play(ann.id, live, 'R21D', 'EH21D', '30.00', '30.00');
  const cancelD = await call('refund', { ...live, PlayerCode: ann.id, Type: 4, GameRoundId: 'R21D', TransactionId: 'EH21DR', Amount: '0.00' });
  assert.equal(cancelD.Code, 0, `㉑⑦ 布景:派彩后取消整局必须受理,实际 ${cancelD.Code} ${cancelD.Message}`);
  await drain();
  assert.equal((await markers({ userId: ann.id, rawRoundRef: 'R21D' })).length, 0, '㉑⑦ 认定用了派彩那一刻的快照 —— 已被取消的局又被认定一次');
  assert.equal(await xpOf(ann.id), xpBeforeD, '㉑⑦ 经验被扣了两次(取消一次 + 认定一次)');
  assert.equal(await effectiveBetCents(t, ann.id, { gte: dayStart, lt: dayEnd }), CENTS(150), '㉑⑦ 有效投注被多扣了 —— 应仍是 100 + 50');
  assert.equal(await balanceOf(t.id, ann.id), CENTS(950), '㉑⑦ 账实相符:这一局下注、派彩、取消之后余额不变');
  ok('㉑⑦ 派彩后、认定前被取消:不认定、不重复扣');
}

async function t11DoubleCompleteScenarios(pass: string) {
  const base = { GameCode: G_MAIN, Currency: 'USD' };
  const VENDOR = 'E2EEH';
  const tenant = await prisma.tenant.create({
    data: {
      slug: `eh-t11-cmp-${Date.now()}`, name: 'EH T11 双发',
    },
  });
  created.push(tenant.id);
  const gameCode = ehCode(G_MAIN);
  await shelve(tenant.id, gameCode);
  const mkUser = async (name: string, dollars: number) => {
    const u = await prisma.user.create({
      data: { tenantId: tenant.id, username: `${name}-${Date.now()}`, passwordHash: pass },
    });
    if (dollars > 0) await fund(tenant.id, u.id, dollars);
    return u;
  };

  // ── ㊵a 同一份 `/complete` 原样再发一次(重投)→ 既有的完结锚必须挡住 ──────────
  //
  // 实现侧一直有这道锚(txRef 幂等短路),但**从没有任何断言证明它挡得住**。
  const u40 = await mkUser('eh-t11-40', 200);
  assert.equal((await call('deduct', { ...base, PlayerCode: u40.id, Type: 1, GameRoundId: 'R40', TransactionId: 'EHB40', Amount: '100.00' })).Code, 0, '㊵a 布景:下注 $100');
  const comp40 = { ...base, PlayerCode: u40.id, Type: 5, GameRoundId: 'R40', TransactionId: 'EHC40', CreditToWallet: true, TotalPayout: '30.00' };
  assert.equal((await call('complete', comp40)).Code, 0, '㊵a 布景:结算完成一次性派彩 $30');
  assert.equal(await balanceOf(tenant.id, u40.id), CENTS(130), '㊵a 布景:$200 − $100 + $30 = $130');
  const j40 = await journals(tenant.id);
  const again40 = await call('complete', comp40);
  assert.equal(again40.Code, 0, `㊵a 重投必须回首次结果而不是报错,实际 ${again40.Code} ${again40.Message}`);
  assert.equal(await balanceOf(tenant.id, u40.id), CENTS(130), '㊵a 重投后余额一分没动');
  assert.equal(await journals(tenant.id), j40, '㊵a 重投零新增分录');
  assert.equal(
    await prisma.providerTransaction.count({ where: { provider: ELITEHUBZ_PROVIDER, tenantId: tenant.id, txRef: `${VENDOR}:R40:EHC40:5` } }), 1,
    '㊵a 完结锚只有一行');
  assert.equal(await settledEvents(tenant.id, G_MAIN, 'R40'), 1, '㊵a `round.settled` 只发了一条 —— 重发会让按局触发的活动把同一局再算一遍');
  ok('㊵a `/complete` 原样重投:回首次结果 · 零分录 · 余额未动 · 完结锚一行 · 事件一条(既有的锚确实挡得住)');

  // ── ㊵b `Win(CompleteRound=true)` 之后再来一次**换了单号**的 `/complete` ──────
  //
  // 这一支既有的 txRef 锚**挡不住**(单号不同 = 另一把锚),T11 之前会再入一次账。
  const u41 = await mkUser('eh-t11-41', 200);
  assert.equal((await call('deduct', { ...base, PlayerCode: u41.id, Type: 1, GameRoundId: 'R41', TransactionId: 'EHB41', Amount: '100.00' })).Code, 0, '㊵b 布景:下注 $100');
  assert.equal((await call('win', { ...base, PlayerCode: u41.id, Type: 2, GameRoundId: 'R41', TransactionId: 'EHW41', Amount: '40.00', CompleteRound: true })).Code, 0, '㊵b 布景:派彩 $40 并声明该局完结');
  assert.equal(await balanceOf(tenant.id, u41.id), CENTS(140), '㊵b 布景:$200 − $100 + $40 = $140');
  assert.equal(await settledEvents(tenant.id, G_MAIN, 'R41'), 1, '㊵b 布景:这一局已经发过一条 round.settled');

  const j41 = await journals(tenant.id);
  const dup41 = await call('complete', { ...base, PlayerCode: u41.id, Type: 5, GameRoundId: 'R41', TransactionId: 'EHC41', CreditToWallet: true, TotalPayout: '40.00' });
  assert.equal(dup41.Code, 0, `㊵b 重复完结要回业务码 0(「我收到了」),实际 ${dup41.Code} ${dup41.Message}`);
  assert.equal(await balanceOf(tenant.id, u41.id), CENTS(140),
    '㊵b **第二次不再入账** —— 又入一次的话玩家凭空多拿 $40,而账目仍然是平的');
  assert.equal(await journals(tenant.id), j41, '㊵b 重复完结零新增分录');
  assert.equal(await settledEvents(tenant.id, G_MAIN, 'R41'), 1, '㊵b 重复完结不重发 round.settled');
  ok('㊵b Win(CompleteRound) 之后换单号再发 `/complete`:回 0 但不入账、不重发事件、零分录');

  // ㊵c 三方流水按生产净额口径算出的这一局净亏必须仍是 $60(第二次入了账会变成 $20)。
  // 勘误(2026-09-17):原来还断言「逐局返佣计提额 = 净亏 × 10%,不被高估」—— 逐局净亏计佣
  // 已删除(新佣金按天有效投注结算,派彩多少不影响佣金),那两条随之删掉;流水层的净亏这一条仍然成立。
  const net = await roundNetLossCents(tenant.id, u41.id, gameCode, 'R41');
  assert.equal(net, CENTS(60), `㊵c 流水上这一局的真实净亏应为 $60,实际 ${Number(net) / 100} —— 第二次入账了`);
  ok(`㊵c 流水与账本对齐:净亏 $${Number(net) / 100}(第二次入账的话这条会红)`);

  // ㊵d 反向:**结算之后这一局又动过**(重开局 / 多笔派彩)时,`/complete` 照常受理。
  // 判据故意收得很窄 = 「结算之后一个字节都没动过」;写成「只要结算过就拒」的话,
  // 取消 → 重开局之后那一局再也完结不了 —— 玩家少拿钱、推广人少拿佣金,而且完全静默。
  const u42 = await mkUser('eh-t11-42', 200);
  assert.equal((await call('deduct', { ...base, PlayerCode: u42.id, Type: 1, GameRoundId: 'R42', TransactionId: 'EHB42', Amount: '100.00' })).Code, 0, '㊵d 布景:下注 $100');
  assert.equal((await call('win', { ...base, PlayerCode: u42.id, Type: 2, GameRoundId: 'R42', TransactionId: 'EHW42', Amount: '10.00', CompleteRound: true })).Code, 0, '㊵d 布景:派彩 $10 并声明完结');
  assert.equal((await call('win', { ...base, PlayerCode: u42.id, Type: 2, GameRoundId: 'R42', TransactionId: 'EHW42B', Amount: '20.00' })).Code, 0, '㊵d 布景:结算之后又来一笔派彩 $20(这一局又动了)');
  const j42 = await journals(tenant.id);
  const c42 = await call('complete', { ...base, PlayerCode: u42.id, Type: 5, GameRoundId: 'R42', TransactionId: 'EHC42', CreditToWallet: true, TotalPayout: '5.00' });
  assert.equal(c42.Code, 0, `㊵d 结算之后又动过的局,完结必须照常受理,实际 ${c42.Code} ${c42.Message}`);
  assert.equal(await balanceOf(tenant.id, u42.id), CENTS(135),
    '㊵d 这一次的 $5 必须真的入账($200 − $100 + $10 + $20 + $5)—— 闸写宽一格就会静默少发');
  assert.equal(await journals(tenant.id), j42 + 1, '㊵d 照记一条分录');
  ok('㊵d 反向:结算之后这一局又动过(又来一笔派彩)时,`/complete` 照常入账 $5(闸不是「结算过就永远拒」)');
}

/** 该局按**生产的净额口径**算出来的净亏(Σ押注 − Σ派彩)。 */
async function roundNetLossCents(tenantId: string, userId: string, gameCode: string, roundRef: string): Promise<bigint> {
  const sums = await prisma.providerTransaction.groupBy({
    by: ['type'],
    where: { provider: ELITEHUBZ_PROVIDER, tenantId, userId, gameCode, roundRef, type: { in: [...NET_TXN_TYPES] } },
    _sum: { amount: true },
  });
  const b = bucketsOf(sums.map((x) => ({ type: x.type, amountCents: x._sum.amount ?? 0n })));
  return stakeForCommissionCents(b) - b.payoutCents;
}

/**
 * ㊶ 专用的极简出站桩(T05,2026-09-15)。`probeEliteHubzStatus` 是**出站** fetch
 * (`GET {apiUrl}/api/sm/services/providers`),与本文件其余场景「直调回调路由」完全是
 * 两回事——直调解决的是"对方打进来"那一半,这里要验的是"我方打出去"那一半,天然需要
 * 一个真的能连上的 HTTP 端点。此前借用的是另起的 :3101 实例自己(`apiUrl` 指向 BASE);
 * 直调之后不再有那个实例,所以本脚本自己用 `node:http` 起一个最小的桩:
 * 任何请求都回 200 + 一段 JSON(`Code` 给几都无所谓,本场景不断言"拨通了没有",
 * 只断言"拿到响应就量了时钟"——见下方 ㊶a)。这不是在测 EliteHubz 真实契约,
 * 那件事已经由 `probeEliteHubzStatus` 自己往对方真实地址打的路径覆盖(生产用法);
 * 这里只是给"任意一次 HTTP 往返"找一个不需要外部依赖的对端。
 */
function startSelfProbeMock(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ Code: 1, Message: 'e2e-elitehubz 自建拨测桩,不是真实 EliteHubz 接口' }));
    });
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) });
    });
  });
}

// ═══ ㊶ 时钟量测挂到 60 秒的在线拨测上(T11 ④ / 裁决 D-48)═══════════════════
//
// 量测此前只挂在两条**日频**出站上(目录同步、拉注单),**可能一天才量到一次**。
// 而时钟超窗的表现是「对方全部回调失败」,与密钥配错、站点码配错完全同形 ——
// 一天一次的读数救不了正在发生的那次故障。60 秒一轮的拨测是天然最好的采样点。
//
// **不改阈值、不改判定口径**(T10 刚定),只加一个采样点 —— 所以这里断的是
// 「拨一轮之后那一行的时刻变了」,不是「偏差算得对不对」(那由 ㊲ 三条钉着)。
async function t11ProbeClockScenario() {
  const { _resetClockSkewMemoForTest } = await import('../src/lib/elitehubzClockSkew');
  const { EH_CLOCK_STATE_KEY, parseClockSkew } = await import('../src/lib/elitehubzClockSkewSpec');
  const { probeEliteHubzStatus } = await import('../src/lib/elitehubzHealth');
  const { healthStateKey } = await import('../src/lib/providerProbeSpec');
  const HEALTH_KEY = healthStateKey(ELITEHUBZ_PROVIDER);

  // 这两行都是**平台级单例**,不是本脚本的私产 —— 进门拍快照,`finally` 原样放回。
  const clockBefore = await prisma.systemState.findUnique({ where: { key: EH_CLOCK_STATE_KEY } });
  const healthBefore = await prisma.systemState.findUnique({ where: { key: HEALTH_KEY } });
  const STALE = JSON.stringify({ skewMs: 4_000, at: '2020-01-01T00:00:00.000Z', source: '陈旧读数(㊶ 夹具)' });
  const putStale = () => prisma.systemState.upsert({
    where: { key: EH_CLOCK_STATE_KEY }, create: { key: EH_CLOCK_STATE_KEY, value: STALE }, update: { value: STALE },
  });
  const readClock = async () => parseClockSkew(
    (await prisma.systemState.findUnique({ where: { key: EH_CLOCK_STATE_KEY }, select: { value: true } }))?.value,
  );
  const mock = await startSelfProbeMock();

  try {
    // ── ㊶a 配齐 → 拨一轮 → 读数被更新 ────────────────────────────────────────
    //
    // 拨测打的是**本脚本自建的桩**(`apiUrl` 指向 mock.url):它不是对方的接口,所以拨测判定
    // 必然失败 —— 那正好,本条要证的是「拿到响应就量了时钟」,而不是「拨通了才量」。
    // 任何 HTTP 响应都带 `Date` 头,读数因此拿得到。
    await configureIntegration(ELITEHUBZ_PROVIDER, { values: { ...EH_VALUES, apiUrl: mock.url }, enabled: true }, 'e2e-elitehubz');
    await putStale();
    _resetClockSkewMemoForTest();
    await probeEliteHubzStatus();
    const rec = await readClock();
    assert.ok(rec, '㊶a 拨了一轮之后 SystemState[elitehubz:clockSkew] 读不出来了');
    assert.notEqual(rec!.at, '2020-01-01T00:00:00.000Z',
      '㊶a **拨测跑完那一行的时刻没变** —— 量测没挂上去,读数仍然只来自日频出站(一天才一次)');
    assert.match(rec!.source, /在线拨测/, `㊶a 读数没说是拨测量到的(source=${rec!.source})—— 排查时要知道走的是哪条通道`);
    assert.ok(Math.abs(rec!.skewMs) < 5_000,
      `㊶a 本机打本机量出 ${rec!.skewMs}ms 的偏差 —— 读数取的不是「拿到响应那一刻」的我方时钟`);
    ok(`㊶a 在线拨测(60s 一次)跑一轮:时钟读数被更新(source=${rec!.source} · skew=${rec!.skewMs}ms)`);

    // ── ㊶b 未配置 → **什么都不写** ───────────────────────────────────────────
    //
    // 反向断言。写成「每轮都写」的话,一家还没接入的供应商会在服务状况页上凭空
    // 长出一行时钟读数,而那个读数量的是**谁的**时钟根本说不清。
    await putStale();
    _resetClockSkewMemoForTest();
    await configureIntegration(
      ELITEHUBZ_PROVIDER,
      { values: { ...EH_VALUES, apiUrl: mock.url, apiKey: '' }, enabled: false, disabledReason: 'maintenance' },
      'e2e-elitehubz',
    );
    const out = await probeEliteHubzStatus();
    assert.equal(out, null, '㊶b 未配置时拨测仍然出站了 —— 它该在配置那一步就返回 null');
    const rec2 = await readClock();
    assert.equal(rec2!.at, '2020-01-01T00:00:00.000Z',
      '㊶b 未配置却写了时钟读数 —— 没出过站,那个「偏差」是凭空来的');
    ok('㊶b 反向:拨测未配置时不出站、不写时钟读数(读数仍是夹具塞的那条陈旧值)');
  } finally {
    // 挂在「跑完」上而不是「跑绿」上:中途失败也要放回,否则给同库的下一个人挖坑。
    const put = async (key: string, row: { value: string } | null) => {
      if (row) await prisma.systemState.upsert({ where: { key }, create: { key, value: row.value }, update: { value: row.value } });
      else await prisma.systemState.deleteMany({ where: { key } });
    };
    await put(EH_CLOCK_STATE_KEY, clockBefore);
    await put(HEALTH_KEY, healthBefore);
    _resetClockSkewMemoForTest();
    await configureIntegration(ELITEHUBZ_PROVIDER, { values: EH_VALUES, enabled: true }, 'e2e-elitehubz');
    await mock.close();
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error('❌ E2E 失败:', e); process.exit(1); });
