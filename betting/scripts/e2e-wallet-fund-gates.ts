// 两家无缝钱包的资金检查 E2E(2026-09-15,战役「三方游戏修复」T01)。betting_test 专用。
//
// ── 它证的是什么 ──────────────────────────────────────────────────────────────
// 盘点 `audit-2026-09-15-三方游戏` 查出的四个口子,修完之后**在真账本上**逐条验一遍:
//   · #2 EliteHubz 重新结算:局内零下注 → 拒 · 局被作废过 → 拒 · 取消 → 重开 → 重新结算那条正常路径照常到账;
//   · #3 cryptogame 派彩:局被作废过 → 拒(派彩没带局号时同样拒)· 没作废的局照常到账;
//   · #5 两家下注:首次成功 → 封号 → 同一笔重投回首次结果 · 封号后的新下注仍被拒;
//   · #14 两家回调:签名错 / 时间戳超窗 / IP 不在白名单 → 各自计数 +1 · 告警出口被调用 · 节流窗口内同原因不重复告警 ·
//     回对方的码与改前一致;`/refund` 未知 Type → 906 + 「未实现动词」计数;
//   · #29 `/reopenround` Type 不认得 → 参数错 · #31 金额串认不出 → 参数错码(不是 -1);
//   · 隔离:作废检查按本租户本玩家本局判(他租户同局号不串)· 告警正文不含任何租户数据。
// D-258 追加(EliteHubz 契约对照 §5):
//   · K-05 重开局 Type 15 → 受理 + 契约偏离计数(重投不重复计)· Type 7 → 参数错;
//   · K-01 取消整局之后派彩 / 重新结算 → 403 + 风控标记(cause=provider_cancelled)· 重开局之后派彩照常入账;
//   · K-03 批量两段地址 → 906 + 「未实现动词」batch/deduct 计数 · 错签仍 907 且进入站拒绝计数;
//   · K-04 值带空格按第二种编码签 → 受理 + 偏离计数 · 现口径签 → 受理不计 · 错签 907;
//   · K-10 派彩 / 完结局内零下注 → 照常入账 + 偏离计数 · K-11 多笔未收回派彩的重新结算 → 只收回最后一笔 + 计数;
//   · K-12 下注与派彩同交易号时,收回派彩(17)解析到派彩行。
// T01b 追加(N1 · N2 返修):
//   · N1(验收报告 §5.5)`/refund` Type 8 Adjust 正数:人工作废后 → 401 round_voided ·
//     对方自己取消过(K-01)后 → 403 round_refunded · 没作废/没取消 → 照常入账(不许误伤)·
//     Adjust 负数不受这道检查影响;退款族三支(取消整局 / 取消指定交易 / 收回派彩)在局已
//     作废时仍然放行,不许被这道新检查误挂;
//   · N2(验收报告 §5.6)真并发:派彩事务插入 WIN 行(未提交)→ 人工作废独立事务完整提交
//     (它看不到未提交的 WIN 行,照常退款)→ 派彩事务才提交,WIN 的 `createdAt` 早于作废行
//     ——「作废之后对方又动了这一局」这张表仍要命中,不依赖两行谁先落库。
//
// T02(2026-09-18,战役「风控与审计整改」· 风控盘点 #6)追加:
//   · ㉑ 完结带 TotalPayout / 重新结算派新彩 / `/refund` Type 8 Adjust 正数三条派彩路各落一条大额中奖
//     (来源 eh:<游戏>,重新结算按新彩全额),同一回调重放不多落;
//   · ㉒ 不该报的不报:完结不入账 / 金额 0 · 退款族退回本金;㉓ 原来就报的三条路(派彩 / BetNSettle / cg 派彩)不变。
//
// ── 为什么直调函数、不走 HTTP ────────────────────────────────────────────────
// 钱包动作**直接调钱包导出函数**(`ehResettle(body)` / `cgWin(body)` …),入站拒绝与未实现动词
// **直接调回调路由的处理函数**(`POST(new Request(…), { params })`)—— 不需要起实例、不需要 build,
// 能进发布流水线那张不跑 HTTP 的表(盘点 #11 的方向)。签名用生产实现算:这条脚本验的不是签名口径
// (那是 `e2e-elitehubz` / `e2e-cryptogame` 的活),是「签名过了之后 / 没过的时候」各条分支的行为。
//
// ── 告警怎么观测 ──────────────────────────────────────────────────────────────
// 告警出口只允许 https + 公网主机,本机起不了接收端。所以在**本进程**里给 `fetch` 套一层:
// 打到约定的假 webhook 地址的请求被截下来计数、回 200(`opsAlert` 据此写节流状态),别的请求原样放行。
// 节流状态 / 计数行 / 接入行都是**平台级单例行**:进门拍快照,跑完原样放回(成功与异常两条出口都放回)。
//
// 运行(单独):先把主树 .env 读进进程环境、DATABASE_URL 换成 betting_test,再 `npx tsx scripts/e2e-wallet-fund-gates.ts`

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { ehCode, cgCode, ELITEHUBZ_PROVIDER, CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { voidPendingRound } from '../src/lib/pendingRounds';
import { foldVoidedThenTouched, isVoidTxRef } from '../src/lib/pendingRoundsSpec';
import { invalidateLocalCatalogCache } from '../src/lib/catalogCache';
import {
  ehDeduct, ehWin, ehComplete, ehResettle, ehRefund, ehReopenRound, ehBetNSettle, EhWalletError, EhCode,
} from '../src/integrations/elitehubz/wallet';
import { EH_BETNSETTLE_TYPE } from '../src/lib/elitehubzReconcileSpec';
import { POST as ehBatchPOST } from '../src/app/api/integrations/elitehubz/wallet/batch/[action]/route';
import {
  contractDeviationStateKey, contractDeviationAlert, CONTRACT_DEVIATION_SINKS, type ContractDeviationReason,
} from '../src/lib/providerContractDeviationSpec';
import { EMPTY_SIGNAL_COUNT } from '../src/lib/providerSignalSpec';
import { cgBet, cgWin, CgWalletError, CgError } from '../src/integrations/cryptogame/wallet';
import { POST as ehPOST } from '../src/app/api/integrations/elitehubz/wallet/[action]/route';
import { POST as cgPOST } from '../src/app/api/integrations/cryptogame/wallet/[action]/route';
import { ehSign, ehSortedQuery, ehSortedQueryAltEncoding } from '../src/integrations/elitehubz/spec';
import {
  inboundRejectStateKey, parseInboundRejectState, inboundRejectAlertKey, inboundRejectAlertTitle,
  type InboundRejectReason,
} from '../src/lib/providerInboundRejectSpec';
import { unsupportedStateKey, parseUnsupportedState, unsupportedAlertKey, unsupportedAlertTitle } from '../src/lib/providerUnsupportedSpec';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { runE2E, onCleanup, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const STAMP = Date.now().toString(36);
const EH_API_KEY = 'eh-t01-api-key';
const CG_OP = 'op_t01_e2e';
const CG_SECRET = 'cg-t01-secret';
const EH_VALUES = { apiUrl: 'http://127.0.0.1:9/e2e-t01-never-called', siteCode: 'E2ET01', apiKey: EH_API_KEY, currency: 'USD' };
const CG_VALUES = { operatorId: CG_OP, secretKey: CG_SECRET, apiBase: 'http://127.0.0.1:9/e2e-t01-never-called', currency: 'USD' };

/** 自建的目录行(外部码带 `E2ET01` 前缀,与测试库里的真目录不撞)。 */
const EH_EXT = 'E2ET01_MAIN';
const EH_GAME = ehCode(EH_EXT);
const CG_EXT = 'e2et01dice';
const CG_GAME = cgCode(CG_EXT);

/** 假 webhook。只存在于本进程的 fetch 包装里,永远不会真的发出去。 */
const WEBHOOK = 'https://ops-alert.e2e-t01-capture.com/hook';
/** `opsAlert.ts` 的节流状态键前缀(那个常量没导出;变了的话下面「告警出口被调用」那几条会红在计数上)。 */
const OPSALERT_PREFIX = 'opsalert:';

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };
const CENTS = (d: number) => BigInt(Math.round(d * 100));

// ── 夹具工具 ──────────────────────────────────────────────────────────────────

async function fund(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-wallet-fund-gates 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT', reference: `seed:${userId}:${crypto.randomUUID()}`,
      postings: [{ account: ext, amount: -CENTS(dollars) }, { account: u, amount: CENTS(dollars) }],
    });
  });
}

const balanceOf = async (tenantId: string, userId: string) =>
  (await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;
const journals = (tenantId: string) => prisma.journalEntry.count({ where: { tenantId } });
const voidedFlags = (tenantId: string, userId: string) =>
  prisma.riskFlag.count({ where: { tenantId, userId, type: 'voided_round_credit' } });

/** 显式屏障:N2 真并发用例用它卡住一个事务,等另一个先完整提交再放开(不是靠调度赌竞态)。 */
function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

async function rejects<E extends Error>(fn: () => Promise<unknown>, cls: new (...a: never[]) => E, label: string): Promise<E> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof cls) return e;
    throw new Error(`${label}:抛出的不是 ${cls.name},而是 ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
  }
  throw new Error(`${label}:本该被拒,却成功了`);
}

/** 平台级单例行:进门读原值,跑完原样放回(原来没有就删掉)。 */
async function snapshotStateRows(keys: string[]): Promise<void> {
  const rows = await prisma.systemState.findMany({ where: { key: { in: keys } } });
  const orig = new Map(rows.map((r) => [r.key, r.value]));
  onCleanup('SystemState 计数与节流状态行放回原样', async () => {
    for (const key of keys) {
      const v = orig.get(key);
      if (v === undefined) await prisma.systemState.deleteMany({ where: { key } });
      else await prisma.systemState.upsert({ where: { key }, update: { value: v }, create: { key, value: v } });
    }
  });
}

async function countOf(stateKey: string, reason: string): Promise<number> {
  const row = await prisma.systemState.findUnique({ where: { key: stateKey } });
  return parseInboundRejectState(row?.value)?.byVerb[reason] ?? parseUnsupportedState(row?.value)?.byVerb[reason] ?? 0;
}

// ── 告警观测:本进程 fetch 包装 ──────────────────────────────────────────────

const alertBodies: string[] = [];
function installAlertCapture() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === WEBHOOK) {
      alertBodies.push(String(init?.body ?? ''));
      return new Response('ok', { status: 200 });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  const prevHook = process.env.OPS_ALERT_WEBHOOK;
  process.env.OPS_ALERT_WEBHOOK = WEBHOOK;
  onCleanup('还原 fetch 与告警通道环境变量(仅本进程)', async () => {
    globalThis.fetch = realFetch;
    if (prevHook === undefined) delete process.env.OPS_ALERT_WEBHOOK;
    else process.env.OPS_ALERT_WEBHOOK = prevHook;
  });
}
/** 标题的 JSON 编码形式出现在请求体里的次数(告警体按通道格式序列化,标题原样在里面)。 */
const alertsTitled = (title: string) => alertBodies.filter((b) => b.includes(title) || b.includes(JSON.stringify(title).slice(1, -1))).length;
/** 契约偏离告警标题:从生产拼法取,不在脚本里手抄文案。 */
const devTitle = (r: ContractDeviationReason) => contractDeviationAlert(ELITEHUBZ_PROVIDER, r, EMPTY_SIGNAL_COUNT, { action: '' }).title;

// ── 回调路由直调 ──────────────────────────────────────────────────────────────

async function ehRoute(
  action: string, body: Record<string, unknown>,
  o: { badSign?: boolean; ts?: string; xff?: string; sign?: string; batch?: boolean } = {},
) {
  const ts = o.ts ?? String(Date.now());
  const sign = o.badSign ? 'ZGVhZGJlZWZkZWFkYmVlZg==' : o.sign ?? ehSign(ehSortedQuery(body), ts, EH_API_KEY);
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-sign': sign, 'x-ts': ts };
  if (o.xff) headers['x-forwarded-for'] = o.xff;
  // 批量两段地址走兜底入口(K-03):地址是 /batch/<动词>,参数只有 <动词> 那一段 —— 与 Next 路由给的一致
  const url = `http://e2e.local/api/integrations/elitehubz/wallet/${o.batch ? 'batch/' : ''}${action}`;
  const req = new Request(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const res = o.batch ? await ehBatchPOST(req, { params: { action } }) : await ehPOST(req, { params: { action } });
  return { status: res.status, ...((await res.json()) as { Code: number; Message: string }) };
}

async function cgRoute(action: string, body: Record<string, unknown>, o: { badSign?: boolean; ts?: string; xff?: string } = {}) {
  const raw = JSON.stringify(body);
  const ts = o.ts ?? String(Date.now());
  const nonce = crypto.randomBytes(12).toString('hex');
  const path = `/api/integrations/cryptogame/wallet/${action}`;
  const sign = o.badSign
    ? 'deadbeef'.repeat(8)
    : crypto.createHmac('sha256', CG_SECRET).update(`POST\n${path}\n${raw}\n${ts}\n${nonce}`).digest('hex');
  const headers: Record<string, string> = {
    'content-type': 'application/json', 'x-operator-id': CG_OP, 'x-timestamp': ts, 'x-nonce': nonce, 'x-sign': sign,
  };
  if (o.xff) headers['x-forwarded-for'] = o.xff;
  const res = await cgPOST(new Request(`http://e2e.local${path}`, { method: 'POST', headers, body: raw }), { params: { action } });
  return { status: res.status, ...((await res.json()) as { code: number; message: string }) };
}

// ═════════════════════════════════════════════════════════════════════════════

async function main() {
  // 本进程里这几个开关会改变被测分支,进门清掉、跑完放回(只动本进程环境,不碰 .env)
  const envSaved = Object.fromEntries(['ELITEHUBZ_ALLOWED_IPS', 'CRYPTOGAME_ALLOWED_IPS', 'ELITEHUBZ_DUP_RETURNS_502']
    .map((k) => [k, process.env[k]] as const));
  for (const k of Object.keys(envSaved)) delete process.env[k];
  onCleanup('还原本进程的白名单 / 重复回调开关环境变量', async () => {
    for (const [k, v] of Object.entries(envSaved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });

  // ── 平台级单例行:快照 + 清掉本脚本会触发的那几把节流锚(否则上一轮留下的节流会让「告警被调用」恒假)──
  const reasonsUsed: InboundRejectReason[] = ['signature_invalid', 'timestamp_out_of_window', 'ip_forbidden'];
  const alertKeys = [
    ...[ELITEHUBZ_PROVIDER, CRYPTOGAME_PROVIDER].flatMap((p) => reasonsUsed.map((r) => `${OPSALERT_PREFIX}${inboundRejectAlertKey(p, r)}`)),
    `${OPSALERT_PREFIX}${unsupportedAlertKey(ELITEHUBZ_PROVIDER, 'refund#99')}`,
    `${OPSALERT_PREFIX}${unsupportedAlertKey(ELITEHUBZ_PROVIDER, 'batch/deduct')}`,
    ...CONTRACT_DEVIATION_SINKS.elitehubz.reasons.map((r) => `${OPSALERT_PREFIX}${contractDeviationAlert(ELITEHUBZ_PROVIDER, r, EMPTY_SIGNAL_COUNT, { action: '' }).key}`),
  ];
  const devKey = contractDeviationStateKey(ELITEHUBZ_PROVIDER);
  await snapshotStateRows([
    inboundRejectStateKey(ELITEHUBZ_PROVIDER), inboundRejectStateKey(CRYPTOGAME_PROVIDER), unsupportedStateKey(ELITEHUBZ_PROVIDER),
    devKey, ...alertKeys,
  ]);
  await prisma.systemState.deleteMany({ where: { key: { in: alertKeys } } });
  installAlertCapture();

  // ── 供应商接入行(全库唯一一行):先占用拍快照,跑完原样放回 ──
  const ehSnap = await snapshotIntegrationRow(ELITEHUBZ_PROVIDER);
  onCleanup('EliteHubz 接入行放回原样', () => restoreIntegrationRow(ELITEHUBZ_PROVIDER, ehSnap));
  const cgSnap = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  onCleanup('cryptogame 接入行放回原样', () => restoreIntegrationRow(CRYPTOGAME_PROVIDER, cgSnap));
  await configureIntegration(ELITEHUBZ_PROVIDER, { values: EH_VALUES, enabled: true }, 'e2e-wallet-fund-gates');
  await configureIntegration(CRYPTOGAME_PROVIDER, { values: CG_VALUES, enabled: true }, 'e2e-wallet-fund-gates');

  // ── 目录行(平台级):**先登记删除、后建租户** —— 收尾倒序跑,租户先删、目录后删 ──
  onCleanup('本脚本自建的两行目录', async () => { await prisma.providerGame.deleteMany({ where: { code: { in: [EH_GAME, CG_GAME] } } }); });
  for (const [provider, externalCode, code] of [[ELITEHUBZ_PROVIDER, EH_EXT, EH_GAME], [CRYPTOGAME_PROVIDER, CG_EXT, CG_GAME]] as const) {
    await prisma.providerGame.upsert({
      where: { provider_externalCode: { provider, externalCode } },
      update: { enabled: true, upstreamEnabled: true, missingSince: null, delistedAt: null, disabledReason: null, disabledAt: null },
      create: { provider, code, externalCode, name: `E2E T01 ${provider}`, category: 'egame', vendorCode: 'E2ET01', vendorName: 'E2E T01' },
    });
  }
  invalidateLocalCatalogCache();

  const mkTenant = async (tag: string) => {
    const t = await prisma.tenant.create({ data: { slug: `e2e-t01-${tag}-${STAMP}`, name: `E2E T01 ${tag}`, defaultCurrency: 'USD' } });
    trackTenant(t.id);
    for (const gameCode of [EH_GAME, CG_GAME]) {
      await prisma.tenantGame.create({ data: { tenantId: t.id, gameCode, allowed: true, published: true } });
    }
    return t;
  };
  const tA = await mkTenant('a');
  const tB = await mkTenant('b');
  const mkUser = async (tenantId: string, name: string, dollars: number) => {
    const u = await prisma.user.create({ data: { tenantId, username: `t01-${name}-${STAMP}`, passwordHash: 'x' } });
    await fund(tenantId, u.id, dollars);
    return u;
  };
  const eh = (extra: Record<string, unknown>) => ({ GameCode: EH_EXT, Currency: 'USD', ...extra });
  const cg = (extra: Record<string, unknown>) => ({ gameCode: CG_EXT, currency: 'USD', ...extra });
  const ageBet = (tenantId: string, txRef: string) => prisma.providerTransaction.updateMany({
    where: { tenantId, txRef }, data: { createdAt: new Date(Date.now() - 48 * 3_600_000) },
  });

  console.log('\n── #2 EliteHubz 重新结算的两道检查 ──');

  // ① 局内零下注
  const u1 = await mkUser(tA.id, 'eh1', 100);
  const j1 = await journals(tA.id);
  const e1 = await rejects(() => ehResettle(eh({ PlayerCode: u1.id, Type: 3, GameRoundId: 'T01-E1', TransactionId: 'E1S', Amount: '50.00', RefundPreviousWin: true, CompleteRound: true })), EhWalletError, '① 零下注重新结算');
  assert.equal(e1.code, EhCode.ROUND_NOT_FOUND, `① 零下注的重新结算应回 401,实际 ${e1.code} ${e1.message}`);
  assert.match(e1.message, /no_bet/, `① 拒绝原因没说是「局内没有下注」:${e1.message}`);
  assert.equal(await balanceOf(tA.id, u1.id), CENTS(100), '① 余额被动了');
  assert.equal(await journals(tA.id), j1, '① 被拒的重新结算落了分录');
  assert.equal(await prisma.providerTransaction.count({ where: { tenantId: tA.id, userId: u1.id, roundRef: 'T01-E1' } }), 0, '① 被拒的重新结算落了流水行');
  ok('① 局内零下注的重新结算:401 拒 · 余额不变 · 零分录零流水');

  // ①′ 局里只有派彩行、没有注(对方先发了一条无注派彩)—— 同样拒
  // 那一条无注派彩本身(K-10):照常入账,只记契约偏离
  const dw0 = await countOf(devKey, 'win_without_bet');
  await ehWin(eh({ PlayerCode: u1.id, Type: 2, GameRoundId: 'T01-E1b', TransactionId: 'E1W', Amount: '5.00' }));
  assert.equal(await countOf(devKey, 'win_without_bet'), dw0 + 1, '①′ K-10 无注派彩没进契约偏离计数');
  assert.equal(alertsTitled(devTitle('win_without_bet')), 1, '①′ K-10 无注派彩的偏离告警没发出去');
  const e1b = await rejects(() => ehResettle(eh({ PlayerCode: u1.id, Type: 3, GameRoundId: 'T01-E1b', TransactionId: 'E1bS', Amount: '80.00', RefundPreviousWin: false })), EhWalletError, '①′ 只有派彩行');
  assert.equal(e1b.code, EhCode.ROUND_NOT_FOUND, `①′ 应回 401,实际 ${e1b.code} ${e1b.message}`);
  assert.equal(await balanceOf(tA.id, u1.id), CENTS(105), '①′ 重新结算的 $80 进了余额');
  ok('①′ 局里只有派彩行没有注:无注派彩照常入账 + 契约偏离计数 +1 · 重新结算同样 401 拒,$80 没进余额');

  // ② 局被人工作废之后来重新结算
  const u2 = await mkUser(tA.id, 'eh2', 100);
  await ehDeduct(eh({ PlayerCode: u2.id, Type: 1, GameRoundId: 'T01-E2', TransactionId: 'E2B', Amount: '40.00' }));
  const betRef2 = 'E2ET01:T01-E2:E2B:1';
  await ageBet(tA.id, betRef2);
  const v2 = await voidPendingRound({ provider: ELITEHUBZ_PROVIDER, tenantId: tA.id, userId: u2.id, gameCode: EH_GAME, roundRef: 'T01-E2', txRef: betRef2, reason: 'e2e:T01', operatorLabel: 'e2e-wallet-fund-gates' });
  assert.equal(v2.refundedCents, String(CENTS(40)), '② 布景:作废退回 $40');
  const j2 = await journals(tA.id);
  const f2 = await voidedFlags(tA.id, u2.id);
  const e2 = await rejects(() => ehResettle(eh({ PlayerCode: u2.id, Type: 3, GameRoundId: 'T01-E2', TransactionId: 'E2S', Amount: '500.00', RefundPreviousWin: true, CompleteRound: true })), EhWalletError, '② 作废后重新结算');
  assert.equal(e2.code, EhCode.ROUND_NOT_FOUND, `② 应回 401,实际 ${e2.code} ${e2.message}`);
  assert.match(e2.message, /round_voided/, `② 拒绝原因没说是「已作废」:${e2.message}`);
  assert.equal(await balanceOf(tA.id, u2.id), CENTS(100), '② 玩家多拿了钱(本金已退、彩金又进)');
  assert.equal(await journals(tA.id), j2, '② 被拒的重新结算落了分录');
  assert.equal(await voidedFlags(tA.id, u2.id), f2 + 1, '② 拒了却没有留风控标记');
  const flag2 = await prisma.riskFlag.findFirst({ where: { tenantId: tA.id, userId: u2.id, type: 'voided_round_credit' }, orderBy: { createdAt: 'desc' } });
  assert.equal((flag2!.detail as Record<string, unknown>).verb, 'resettle', '② 风控标记没说是重新结算被拒');
  ok('② 作废之后的重新结算:401 round_voided · 余额不变 · 零分录 · 风控标记 +1(verb=resettle,与派彩被拒同形)');

  // ③ 正常路径:取消整局 → 重开局 → 重新结算 照常到账
  const u3 = await mkUser(tA.id, 'eh3', 100);
  await ehDeduct(eh({ PlayerCode: u3.id, Type: 1, GameRoundId: 'T01-E3', TransactionId: 'E3B', Amount: '40.00' }));
  await ehWin(eh({ PlayerCode: u3.id, Type: 2, GameRoundId: 'T01-E3', TransactionId: 'E3W', Amount: '50.00' }));
  assert.equal((await ehRefund(eh({ PlayerCode: u3.id, Type: 4, GameRoundId: 'T01-E3', TransactionId: 'E3C', Amount: '0.00' }))).code, EhCode.OK, '③ 取消整局');
  assert.equal(await balanceOf(tA.id, u3.id), CENTS(100), '③ 布景:取消整局后 $100(+40 −50)');
  assert.equal((await ehReopenRound(eh({ PlayerCode: u3.id, Type: 18, GameRoundId: 'T01-E3', TransactionId: 'E3O', RestorePrevWin: false }))).code, EhCode.OK, '③ 重开局');
  assert.equal(await balanceOf(tA.id, u3.id), CENTS(60), '③ 布景:重开局重扣本金后 $60');
  const r3 = await ehResettle(eh({ PlayerCode: u3.id, Type: 3, GameRoundId: 'T01-E3', TransactionId: 'E3S', Amount: '30.00', RefundPreviousWin: true, CompleteRound: true }));
  assert.equal(r3.code, EhCode.OK, `③ 正常路径上的重新结算被挡了:${JSON.stringify(r3)}`);
  assert.equal(await balanceOf(tA.id, u3.id), CENTS(90), '③ 重新结算的 $30 没到账');
  ok('③ 取消整局 → 重开局 → 重新结算:两道检查没把正常路径挡死,$30 照常到账(余额 $90)');

  console.log('\n── #3 cryptogame 派彩的作废检查 ──');

  const u5 = await mkUser(tA.id, 'cg5', 100);
  await cgBet(cg({ playerId: u5.id, transactionId: `C5B-${STAMP}`, roundId: 'T01-C5', amount: '40.00', roundSettleTime: Date.now() + 86_400_000 }));
  await ageBet(tA.id, `C5B-${STAMP}`);
  const v5 = await voidPendingRound({ provider: CRYPTOGAME_PROVIDER, tenantId: tA.id, userId: u5.id, gameCode: CG_GAME, roundRef: 'T01-C5', txRef: `C5B-${STAMP}`, reason: 'e2e:T01', operatorLabel: 'e2e-wallet-fund-gates' });
  assert.equal(v5.refundedCents, String(CENTS(40)), '④ 布景:cryptogame 长局作废退回 $40');
  const j5 = await journals(tA.id);
  const f5 = await voidedFlags(tA.id, u5.id);
  const e5 = await rejects(() => cgWin(cg({ playerId: u5.id, transactionId: `C5W-${STAMP}`, referenceTransactionId: `C5B-${STAMP}`, roundId: 'T01-C5', amount: '500.00' })), CgWalletError, '④ 作废后派彩');
  assert.equal(e5.code, CgError.TXN_NOT_FOUND, `④ 作废后的派彩应回 1006,实际 ${e5.code} ${e5.message}`);
  assert.match(e5.message, /round_voided/);
  assert.equal(await balanceOf(tA.id, u5.id), CENTS(100), '④ 作废后的派彩进了余额(双付)');
  assert.equal(await journals(tA.id), j5, '④ 被拒的派彩落了分录');
  assert.equal(await voidedFlags(tA.id, u5.id), f5 + 1, '④ 拒了却没有留风控标记');
  ok('④ cryptogame 局被作废后来派彩:1006 round_voided · 余额不变 · 零分录 · 风控标记 +1');

  const e5b = await rejects(() => cgWin(cg({ playerId: u5.id, transactionId: `C5W2-${STAMP}`, referenceTransactionId: `C5B-${STAMP}`, roundId: '', amount: '500.00' })), CgWalletError, '④′ 派彩不带局号');
  assert.equal(e5b.code, CgError.TXN_NOT_FOUND, `④′ 派彩没带局号时作废检查失效了:${e5b.code} ${e5b.message}`);
  assert.equal(await balanceOf(tA.id, u5.id), CENTS(100), '④′ 余额被动了');
  ok('④′ 派彩没带局号:回落原注的局号,同样 1006 拒');

  const u6 = await mkUser(tA.id, 'cg6', 100);
  await cgBet(cg({ playerId: u6.id, transactionId: `C6B-${STAMP}`, roundId: 'T01-C6', amount: '40.00' }));
  await cgWin(cg({ playerId: u6.id, transactionId: `C6W-${STAMP}`, referenceTransactionId: `C6B-${STAMP}`, roundId: 'T01-C6', amount: '25.00' }));
  assert.equal(await balanceOf(tA.id, u6.id), CENTS(85), '④″ 没作废的局派彩没到账 —— 检查装成了「永远拒」');
  ok('④″ 同样形态、没作废的局:派彩照常到账(余额 $85)');

  console.log('\n── 隔离:他租户同局号不串 ──');
  const uB = await mkUser(tB.id, 'cgB', 100);
  await cgBet(cg({ playerId: uB.id, transactionId: `C5Bb-${STAMP}`, roundId: 'T01-C5', amount: '40.00' }));
  await cgWin(cg({ playerId: uB.id, transactionId: `C5Wb-${STAMP}`, referenceTransactionId: `C5Bb-${STAMP}`, roundId: 'T01-C5', amount: '30.00' }));
  assert.equal(await balanceOf(tB.id, uB.id), CENTS(90), '⑤ 租户 B 同局号的派彩被租户 A 的作废挡住了');
  const uBe = await mkUser(tB.id, 'ehB', 100);
  await ehDeduct(eh({ PlayerCode: uBe.id, Type: 1, GameRoundId: 'T01-E2', TransactionId: 'E2Bb', Amount: '10.00' }));
  await ehResettle(eh({ PlayerCode: uBe.id, Type: 3, GameRoundId: 'T01-E2', TransactionId: 'E2Sb', Amount: '20.00', RefundPreviousWin: false }));
  assert.equal(await balanceOf(tB.id, uBe.id), CENTS(110), '⑤ 租户 B 同局号的重新结算被租户 A 的作废挡住了');
  ok('⑤ 作废检查按本租户本玩家本局判:租户 B 同游戏同局号的派彩 / 重新结算照常到账');

  console.log('\n── #5 冻结检查在幂等短路之后 ──');
  const u4 = await mkUser(tA.id, 'eh4', 100);
  const body4 = eh({ PlayerCode: u4.id, Type: 1, GameRoundId: 'T01-E4', TransactionId: 'E4B', Amount: '10.00' });
  const first4 = await ehDeduct(body4);
  assert.equal(first4.code, EhCode.OK);
  await prisma.user.update({ where: { id: u4.id }, data: { status: 'SUSPENDED' } });
  const replay4 = await ehDeduct(body4);
  assert.equal(replay4.code, EhCode.OK, `⑥ EliteHubz 已受理的注重投被冻结检查拒了:${JSON.stringify(replay4)}`);
  assert.equal((replay4.value as { EndBalance: string }).EndBalance, (first4.value as { EndBalance: string }).EndBalance, '⑥ 重投没回首次快照');
  assert.equal(await balanceOf(tA.id, u4.id), CENTS(90), '⑥ 重投扣了第二次');
  const e4 = await rejects(() => ehDeduct(eh({ PlayerCode: u4.id, Type: 1, GameRoundId: 'T01-E4', TransactionId: 'E4C', Amount: '10.00' })), EhWalletError, '⑥ 冻结后新下注');
  assert.equal(e4.code, EhCode.PLAYER_INACTIVE, `⑥ 冻结后的新下注应回 202,实际 ${e4.code} ${e4.message}`);
  ok('⑥ EliteHubz:首次扣款 → 封号 → 同一笔重投回首次结果(不扣第二次)· 封号后的新下注仍 202');

  const u7 = await mkUser(tA.id, 'cg7', 100);
  const body7 = cg({ playerId: u7.id, transactionId: `C7B-${STAMP}`, roundId: 'T01-C7', amount: '10.00' });
  await cgBet(body7);
  await prisma.user.update({ where: { id: u7.id }, data: { status: 'SUSPENDED' } });
  const replay7 = await cgBet(body7);
  assert.equal(replay7.transactionId, `C7B-${STAMP}`, '⑦ cryptogame 重投没回首次结果');
  assert.equal(await balanceOf(tA.id, u7.id), CENTS(90), '⑦ 重投扣了第二次');
  const e7 = await rejects(() => cgBet(cg({ playerId: u7.id, transactionId: `C7C-${STAMP}`, roundId: 'T01-C7', amount: '10.00' })), CgWalletError, '⑦ 冻结后新下注');
  assert.equal(e7.code, CgError.ACCOUNT_FROZEN, `⑦ 冻结后的新下注应回 1011,实际 ${e7.code} ${e7.message}`);
  ok('⑦ cryptogame:首次扣款 → 封号 → 同一笔重投回首次结果(不扣第二次)· 封号后的新下注仍 1011');

  console.log('\n── #29 / #31 / #14 未知 refund Type ──');
  const e29 = await rejects(() => ehReopenRound(eh({ PlayerCode: u3.id, Type: 4, GameRoundId: 'T01-E3', TransactionId: 'E29O', RestorePrevWin: false })), EhWalletError, '⑧ reopenround Type≠18');
  assert.equal(e29.code, EhCode.BAD_PARAMETER, `⑧ /reopenround 带 Type 4 应回 905,实际 ${e29.code} ${e29.message}`);
  assert.equal(await balanceOf(tA.id, u3.id), CENTS(90), '⑧ 被拒的重开局动了余额');
  ok('⑧ /reopenround 带 Type 4(取消整局的请求体打错地址):905 参数错,本金没被重扣');

  for (const amount of ['1.23456', 'abc']) {
    const r = await ehRoute('deduct', eh({ PlayerCode: u3.id, Type: 1, GameRoundId: 'T01-E31', TransactionId: `E31-${amount}`, Amount: amount }));
    assert.equal(r.status, 200);
    assert.equal(r.Code, EhCode.BAD_PARAMETER, `⑨ 金额串 ${amount} 应回 905,实际 ${r.Code} ${r.Message}(-1 会让对方一直重投)`);
    assert.equal(r.Message, 'amount_format_invalid');
  }
  assert.equal(await balanceOf(tA.id, u3.id), CENTS(90), '⑨ 金额串认不出却动了余额');
  ok('⑨ 金额串 "1.23456" / "abc" 经回调路由:905 amount_format_invalid(不是 -1)');

  const un0 = await countOf(unsupportedStateKey(ELITEHUBZ_PROVIDER), 'refund#99');
  const r99 = await ehRoute('refund', eh({ PlayerCode: u3.id, Type: 99, GameRoundId: 'T01-E3', TransactionId: 'E99U', Amount: '0.00' }));
  assert.equal(r99.Code, EhCode.UNSUPPORTED, `⑩ 未知 refund Type 应回 906,实际 ${r99.Code} ${r99.Message}`);
  assert.equal(await countOf(unsupportedStateKey(ELITEHUBZ_PROVIDER), 'refund#99'), un0 + 1, '⑩ 未进「未实现动词」计数');
  assert.equal(alertsTitled(unsupportedAlertTitle(ELITEHUBZ_PROVIDER, 'refund#99')), 1, '⑩ 未实现动词的告警没发出去');
  ok('⑩ /refund 未知 Type 99:906 · 「未实现动词」计数 refund#99 +1 · 告警出口被调用');

  console.log('\n── #14 入站回调被拒:计数 + 告警 + 节流 ──');
  const ehKey = inboundRejectStateKey(ELITEHUBZ_PROVIDER);
  const cgKey = inboundRejectStateKey(CRYPTOGAME_PROVIDER);

  // EliteHubz:签名错 ×2(第二次不重复告警)· 超窗 · IP
  const ehSig0 = await countOf(ehKey, 'signature_invalid');
  const s1 = await ehRoute('balance', { PlayerCode: u3.id }, { badSign: true });
  assert.equal(s1.Code, 907, `⑪ 签名错应仍回 907,实际 ${s1.Code}`);
  assert.equal(await countOf(ehKey, 'signature_invalid'), ehSig0 + 1, '⑪ 签名错没进计数');
  assert.equal(alertsTitled(inboundRejectAlertTitle(ELITEHUBZ_PROVIDER, 'signature_invalid')), 1, '⑪ 签名错的告警没发出去');
  const s2 = await ehRoute('balance', { PlayerCode: u3.id }, { badSign: true });
  assert.equal(s2.Code, 907);
  assert.equal(await countOf(ehKey, 'signature_invalid'), ehSig0 + 2, '⑪ 第二次签名错没进计数');
  assert.equal(alertsTitled(inboundRejectAlertTitle(ELITEHUBZ_PROVIDER, 'signature_invalid')), 1, '⑪ 节流窗口内同原因又告警了一次');
  const ehTs0 = await countOf(ehKey, 'timestamp_out_of_window');
  const s3 = await ehRoute('balance', { PlayerCode: u3.id }, { ts: String(Date.now() - 10 * 60_000) });
  assert.equal(s3.Code, 907, `⑪ 超窗应仍回 907,实际 ${s3.Code}`);
  assert.equal(await countOf(ehKey, 'timestamp_out_of_window'), ehTs0 + 1, '⑪ 超窗没进计数');
  assert.equal(alertsTitled(inboundRejectAlertTitle(ELITEHUBZ_PROVIDER, 'timestamp_out_of_window')), 1, '⑪ 超窗告警没发出去(或被签名错那把节流吃掉了)');
  const ehIp0 = await countOf(ehKey, 'ip_forbidden');
  process.env.ELITEHUBZ_ALLOWED_IPS = '203.0.113.9';
  const s4 = await ehRoute('balance', { PlayerCode: u3.id }, { xff: '198.51.100.7' });
  delete process.env.ELITEHUBZ_ALLOWED_IPS;
  assert.equal(s4.Code, EhCode.ERROR, `⑪ IP 不在白名单应仍回 -1,实际 ${s4.Code}`);
  assert.equal(s4.Message, 'ip_not_allowed');
  assert.equal(await countOf(ehKey, 'ip_forbidden'), ehIp0 + 1, '⑪ IP 拒绝没进计数');
  assert.equal(alertsTitled(inboundRejectAlertTitle(ELITEHUBZ_PROVIDER, 'ip_forbidden')), 1, '⑪ IP 拒绝的告警没发出去');
  ok('⑪ EliteHubz 签名错 / 超窗 / IP 各计数 +1 · 各告警一次 · 同原因第二次不重复告警 · 回对方的码仍是 907 / 907 / -1');

  // cryptogame:签名错 ×2 · 超窗 · IP
  const cgSig0 = await countOf(cgKey, 'signature_invalid');
  const c1 = await cgRoute('bet', { playerId: u7.id }, { badSign: true });
  assert.equal(c1.code, 1003, `⑫ 签名错应仍回 1003,实际 ${c1.code}`);
  const c2 = await cgRoute('bet', { playerId: u7.id }, { badSign: true });
  assert.equal(c2.code, 1003);
  assert.equal(await countOf(cgKey, 'signature_invalid'), cgSig0 + 2, '⑫ 签名错没进计数');
  assert.equal(alertsTitled(inboundRejectAlertTitle(CRYPTOGAME_PROVIDER, 'signature_invalid')), 1, '⑫ 签名错告警次数不是 1(没发 / 没节流)');
  const cgTs0 = await countOf(cgKey, 'timestamp_out_of_window');
  const c3 = await cgRoute('bet', { playerId: u7.id }, { ts: String(Date.now() - 5 * 60_000) });
  assert.equal(c3.code, 1004, `⑫ 超窗应仍回 1004,实际 ${c3.code}`);
  assert.equal(await countOf(cgKey, 'timestamp_out_of_window'), cgTs0 + 1, '⑫ 超窗没进计数');
  assert.equal(alertsTitled(inboundRejectAlertTitle(CRYPTOGAME_PROVIDER, 'timestamp_out_of_window')), 1, '⑫ 超窗告警没发出去');
  const cgIp0 = await countOf(cgKey, 'ip_forbidden');
  process.env.CRYPTOGAME_ALLOWED_IPS = '203.0.113.9';
  const c4 = await cgRoute('bet', { playerId: u7.id }, { xff: '198.51.100.7' });
  delete process.env.CRYPTOGAME_ALLOWED_IPS;
  assert.equal(c4.code, CgError.IP_FORBIDDEN, `⑫ IP 不在白名单应仍回 1009,实际 ${c4.code}`);
  assert.equal(await countOf(cgKey, 'ip_forbidden'), cgIp0 + 1, '⑫ IP 拒绝没进计数');
  assert.equal(alertsTitled(inboundRejectAlertTitle(CRYPTOGAME_PROVIDER, 'ip_forbidden')), 1, '⑫ IP 拒绝的告警没发出去');
  ok('⑫ cryptogame 签名错 / 超窗 / IP 各计数 +1 · 各告警一次 · 同原因第二次不重复告警 · 回对方的码仍是 1003 / 1004 / 1009');

  console.log('\n── D-258 EliteHubz 契约对照 ──');

  // ⑬ K-05 重开局 Type 15 受理并计数 · 重投不重复计 · Type 7 参数错
  const u8 = await mkUser(tA.id, 'eh8', 100);
  await ehDeduct(eh({ PlayerCode: u8.id, Type: 1, GameRoundId: 'T01-E8', TransactionId: 'E8B', Amount: '40.00' }));
  assert.equal((await ehRefund(eh({ PlayerCode: u8.id, Type: 4, GameRoundId: 'T01-E8', TransactionId: 'E8C', Amount: '0.00' }))).code, EhCode.OK, '⑬ 布景:取消整局');
  assert.equal(await balanceOf(tA.id, u8.id), CENTS(100), '⑬ 布景:取消整局后 $100');
  const d15 = await countOf(devKey, 'reopen_type_15');
  const body15 = eh({ PlayerCode: u8.id, Type: 15, GameRoundId: 'T01-E8', TransactionId: 'E8O', RestorePrevWin: false });
  const r15 = await ehReopenRound(body15);
  assert.equal(r15.code, EhCode.OK, `⑬ Type 15 的重开局被拒了:${JSON.stringify(r15)}`);
  assert.equal(await balanceOf(tA.id, u8.id), CENTS(60), '⑬ Type 15 受理了却没重扣本金');
  assert.equal(await countOf(devKey, 'reopen_type_15'), d15 + 1, '⑬ Type 15 没进契约偏离计数');
  assert.equal(alertsTitled(devTitle('reopen_type_15')), 1, '⑬ Type 15 的偏离告警没发出去');
  assert.equal((await ehReopenRound(body15)).code, EhCode.OK, '⑬ 同一笔重投没回首次结果');
  assert.equal(await balanceOf(tA.id, u8.id), CENTS(60), '⑬ 重投扣了第二次');
  assert.equal(await countOf(devKey, 'reopen_type_15'), d15 + 1, '⑬ 重投又计了一次偏离(计数排在幂等之前了)');
  const e8t7 = await rejects(() => ehReopenRound(eh({ PlayerCode: u8.id, Type: 7, GameRoundId: 'T01-E8', TransactionId: 'E8O7', RestorePrevWin: false })), EhWalletError, '⑬ Type 7');
  assert.equal(e8t7.code, EhCode.BAD_PARAMETER, `⑬ Type 7 应回 905,实际 ${e8t7.code} ${e8t7.message}`);
  assert.equal(await balanceOf(tA.id, u8.id), CENTS(60), '⑬ 被拒的 Type 7 动了余额');
  assert.equal(await countOf(devKey, 'reopen_type_15'), d15 + 1, '⑬ Type 7 被计成了 15 的偏离');
  ok('⑬ K-05:Type 15 受理(重扣本金)+ 偏离计数 +1 + 告警 · 同笔重投不重复扣也不重复计 · Type 7 → 905');

  // ⑭ K-01 取消整局之后派彩 / 重新结算 → 403;重开局之后派彩照常入账
  const u9 = await mkUser(tA.id, 'eh9', 100);
  await ehDeduct(eh({ PlayerCode: u9.id, Type: 1, GameRoundId: 'T01-E9', TransactionId: 'E9B', Amount: '40.00' }));
  await ehWin(eh({ PlayerCode: u9.id, Type: 2, GameRoundId: 'T01-E9', TransactionId: 'E9W', Amount: '50.00' }));
  assert.equal((await ehRefund(eh({ PlayerCode: u9.id, Type: 4, GameRoundId: 'T01-E9', TransactionId: 'E9C', Amount: '0.00' }))).code, EhCode.OK, '⑭ 布景:取消整局');
  assert.equal(await balanceOf(tA.id, u9.id), CENTS(100), '⑭ 布景:取消整局后 $100');
  const j9 = await journals(tA.id);
  const f9 = await voidedFlags(tA.id, u9.id);
  const e9 = await rejects(() => ehWin(eh({ PlayerCode: u9.id, Type: 2, GameRoundId: 'T01-E9', TransactionId: 'E9W2', Amount: '70.00' })), EhWalletError, '⑭ 取消后派彩');
  assert.equal(e9.code, EhCode.ROUND_REFUNDED, `⑭ 取消整局后的派彩应回 403,实际 ${e9.code} ${e9.message}`);
  assert.equal(EhCode.ROUND_REFUNDED, 403);
  assert.match(e9.message, /round_refunded/);
  assert.equal((e9.value as { CurrentBalance?: string }).CurrentBalance, '100.00', `⑭ 403 没带当前余额:${JSON.stringify(e9.value)}`);
  assert.equal(await balanceOf(tA.id, u9.id), CENTS(100), '⑭ 取消整局后的派彩进了余额(本金已退、彩金又进)');
  assert.equal(await journals(tA.id), j9, '⑭ 被拒的派彩落了分录');
  assert.equal(await voidedFlags(tA.id, u9.id), f9 + 1, '⑭ 拒了却没有留风控标记');
  const flag9 = await prisma.riskFlag.findFirst({ where: { tenantId: tA.id, userId: u9.id, type: 'voided_round_credit' }, orderBy: { createdAt: 'desc' } });
  assert.equal((flag9!.detail as Record<string, unknown>).cause, 'provider_cancelled', '⑭ 风控标记分不开是「对方取消过」');
  const e9s = await rejects(() => ehResettle(eh({ PlayerCode: u9.id, Type: 3, GameRoundId: 'T01-E9', TransactionId: 'E9S', Amount: '30.00', RefundPreviousWin: true })), EhWalletError, '⑭ 取消后重新结算');
  assert.equal(e9s.code, EhCode.ROUND_REFUNDED, `⑭ 取消整局后的重新结算应回 403,实际 ${e9s.code} ${e9s.message}`);
  const w9r = await ehRoute('win', eh({ PlayerCode: u9.id, Type: 2, GameRoundId: 'T01-E9', TransactionId: 'E9W3', Amount: '70.00' }));
  assert.equal(w9r.Code, 403, `⑭ 经回调路由回对方的码不是 403:${w9r.Code} ${w9r.Message}`);
  assert.equal(await balanceOf(tA.id, u9.id), CENTS(100), '⑭ 被拒的重新结算 / 路由派彩动了余额');
  assert.equal((await ehReopenRound(eh({ PlayerCode: u9.id, Type: 18, GameRoundId: 'T01-E9', TransactionId: 'E9O', RestorePrevWin: false }))).code, EhCode.OK, '⑭ 重开局');
  assert.equal(await balanceOf(tA.id, u9.id), CENTS(60), '⑭ 布景:重开局重扣本金后 $60');
  const w9ok = await ehWin(eh({ PlayerCode: u9.id, Type: 2, GameRoundId: 'T01-E9', TransactionId: 'E9W4', Amount: '50.00' }));
  assert.equal(w9ok.code, EhCode.OK, `⑭ 重开局之后的派彩被挡了:${JSON.stringify(w9ok)}`);
  assert.equal(await balanceOf(tA.id, u9.id), CENTS(110), '⑭ 重开局之后的 $50 派彩没到账');
  ok('⑭ K-01:取消整局后派彩 / 重新结算 / 路由派彩一律 403(带当前余额)· 余额与分录不动 · 风控标记 cause=provider_cancelled · 重开局后派彩照常到账');

  // ⑭′ N1(2026-09-15,T01b 返修,验收报告 §5.5):/refund Type 8 Adjust 正数挂作废/取消检查。
  // 「误伤」那一半(把检查错误地也挂到退款族三支上)不是靠精确的重新计算断言,而是靠
  // 「不许抛 round_voided / round_refunded」这条负向判据 —— 这一支本来就该允许任何既有
  // 业务结论(成功、或 ALREADY_REVERSED 这类既有拒绝),唯独不许被 N1 新加的这道检查拦。
  const notVoidGated = async (fn: () => Promise<unknown>, label: string): Promise<void> => {
    try {
      await fn();
    } catch (e) {
      if (e instanceof EhWalletError && /round_voided|round_refunded/.test(e.message)) {
        throw new Error(`${label}:被 N1 新加的作废检查拦了,而这一支不该挂这道检查 —— ${e.message}`);
      }
      // 其它任何结果(成功、或既有业务判定的拒绝,如 ALREADY_REVERSED)都不是本单要验的对象
    }
  };

  // ⑭′a 人工作废之后 Adjust 正数 → 401 round_voided(验收报告实测的原始场景:$40 下注 →
  // 作废退回 $40 → 余额 $100 → 修复前 Adjust +$20 会受理、余额变 $120;修复后必须拒)
  const uA = await mkUser(tA.id, 'ehA1', 100);
  await ehDeduct(eh({ PlayerCode: uA.id, Type: 1, GameRoundId: 'T01-EA', TransactionId: 'EAB', Amount: '40.00' }));
  const betRefA = 'E2ET01:T01-EA:EAB:1';
  await ageBet(tA.id, betRefA);
  const vA = await voidPendingRound({ provider: ELITEHUBZ_PROVIDER, tenantId: tA.id, userId: uA.id, gameCode: EH_GAME, roundRef: 'T01-EA', txRef: betRefA, reason: 'e2e:T01b', operatorLabel: 'e2e-wallet-fund-gates' });
  assert.equal(vA.refundedCents, String(CENTS(40)), '⑭′a 布景:作废退回 $40,余额回到 $100');
  assert.equal(await balanceOf(tA.id, uA.id), CENTS(100), '⑭′a 布景:余额 $100');
  const jA = await journals(tA.id);
  const fA = await voidedFlags(tA.id, uA.id);
  const eA = await rejects(() => ehRefund(eh({ PlayerCode: uA.id, Type: 8, GameRoundId: 'T01-EA', TransactionId: 'EAAdj', Amount: '20.00' })), EhWalletError, '⑭′a 作废后 Adjust 正数');
  assert.equal(eA.code, EhCode.ROUND_NOT_FOUND, `⑭′a 应回 401,实际 ${eA.code} ${eA.message}`);
  assert.match(eA.message, /round_voided/, `⑭′a 拒绝原因没说是「已作废」:${eA.message}`);
  assert.equal(await balanceOf(tA.id, uA.id), CENTS(100), '⑭′a N1 修复前会到这里(余额被 Adjust +$20 动了 —— 双付复现)');
  assert.equal(await journals(tA.id), jA, '⑭′a 被拒的 Adjust 落了分录');
  assert.equal(await voidedFlags(tA.id, uA.id), fA + 1, '⑭′a 拒了却没有留风控标记');
  const flagA = await prisma.riskFlag.findFirst({ where: { tenantId: tA.id, userId: uA.id, type: 'voided_round_credit' }, orderBy: { createdAt: 'desc' } });
  assert.equal((flagA!.detail as Record<string, unknown>).verb, 'refund_adjust', '⑭′a 风控标记没说是 Adjust 被拒');
  assert.equal((flagA!.detail as Record<string, unknown>).cause, 'manual_void', '⑭′a 风控标记没分清是人工作废');
  ok('⑭′a N1:人工作废之后 Adjust 正数:401 round_voided · 余额不变($100,不是 $120)· 零分录 · 风控标记 +1(verb=refund_adjust, cause=manual_void)');

  // ⑭′b 未作废 / 未取消的局 → Adjust 正数照常入账(不许误伤正常路径,这是本单最容易犯的方向)
  const uA2 = await mkUser(tA.id, 'ehA2', 100);
  await ehDeduct(eh({ PlayerCode: uA2.id, Type: 1, GameRoundId: 'T01-EA2', TransactionId: 'EA2B', Amount: '10.00' }));
  const posAdj = await ehRefund(eh({ PlayerCode: uA2.id, Type: 8, GameRoundId: 'T01-EA2', TransactionId: 'EA2Adj', Amount: '15.00' }));
  assert.equal(posAdj.code, EhCode.OK, `⑭′b 没作废的局,Adjust 正数被误伤了:${JSON.stringify(posAdj)}`);
  assert.equal(await balanceOf(tA.id, uA2.id), CENTS(105), '⑭′b Adjust +$15 没到账($100 −$10 +$15 = $105)');
  ok('⑭′b 没作废 / 没取消的局:Adjust 正数照常入账($105)—— 没有被 N1 误伤');

  // ⑭′c Adjust 负数(扣钱)不受影响,作废与否都照常处理 —— 在 ⑭′a 那个已作废的局上再扣一次
  const adjNeg = await ehRefund(eh({ PlayerCode: uA.id, Type: 8, GameRoundId: 'T01-EA', TransactionId: 'EAAdjNeg', Amount: '-10.00' }));
  assert.equal(adjNeg.code, EhCode.OK, `⑭′c 作废过的局,Adjust 负数不该被这道检查挡:${JSON.stringify(adjNeg)}`);
  assert.equal(await balanceOf(tA.id, uA.id), CENTS(90), '⑭′c Adjust −$10 照常扣了($100 − $10 = $90)');
  ok('⑭′c 作废过的局,Adjust 负数(扣钱)不受这道检查影响,照常处理($90)');

  // ⑭′d 对方自己取消过(K-01)→ Adjust 正数 → 403 round_refunded(与 ⑭ 同一个取消整局场景,
  // 换成 Adjust 正数试)
  const uA3 = await mkUser(tA.id, 'ehA3', 100);
  await ehDeduct(eh({ PlayerCode: uA3.id, Type: 1, GameRoundId: 'T01-EA3', TransactionId: 'EA3B', Amount: '40.00' }));
  await ehWin(eh({ PlayerCode: uA3.id, Type: 2, GameRoundId: 'T01-EA3', TransactionId: 'EA3W', Amount: '50.00' }));
  assert.equal((await ehRefund(eh({ PlayerCode: uA3.id, Type: 4, GameRoundId: 'T01-EA3', TransactionId: 'EA3C', Amount: '0.00' }))).code, EhCode.OK, '⑭′d 布景:取消整局');
  assert.equal(await balanceOf(tA.id, uA3.id), CENTS(100), '⑭′d 布景:取消整局后 $100');
  const jA3 = await journals(tA.id);
  const fA3 = await voidedFlags(tA.id, uA3.id);
  const eA3 = await rejects(() => ehRefund(eh({ PlayerCode: uA3.id, Type: 8, GameRoundId: 'T01-EA3', TransactionId: 'EA3Adj', Amount: '20.00' })), EhWalletError, '⑭′d 取消后 Adjust 正数');
  assert.equal(eA3.code, EhCode.ROUND_REFUNDED, `⑭′d 应回 403,实际 ${eA3.code} ${eA3.message}`);
  assert.match(eA3.message, /round_refunded/, `⑭′d 拒绝原因没说是「对方取消过」:${eA3.message}`);
  assert.equal(await balanceOf(tA.id, uA3.id), CENTS(100), '⑭′d 取消后的 Adjust 正数进了余额(双付)');
  assert.equal(await journals(tA.id), jA3, '⑭′d 被拒的 Adjust 落了分录');
  assert.equal(await voidedFlags(tA.id, uA3.id), fA3 + 1, '⑭′d 拒了却没有留风控标记');
  const flagA3 = await prisma.riskFlag.findFirst({ where: { tenantId: tA.id, userId: uA3.id, type: 'voided_round_credit' }, orderBy: { createdAt: 'desc' } });
  assert.equal((flagA3!.detail as Record<string, unknown>).verb, 'refund_adjust', '⑭′d 风控标记没说是 Adjust 被拒');
  assert.equal((flagA3!.detail as Record<string, unknown>).cause, 'provider_cancelled', '⑭′d 风控标记没分清是对方取消过');
  ok('⑭′d N1:对方自己取消过(K-01)之后 Adjust 正数:403 round_refunded · 余额不变($100)· 零分录 · 风控标记 +1(verb=refund_adjust, cause=provider_cancelled)');

  // ⑭′e 退款族三支(取消整局 / 取消指定交易 / 收回派彩)在局已作废时仍然放行 —— 不许被
  // N1 新加的检查误伤。在 ⑭′a(人工作废)与 ⑭′d(对方取消过)两个已作废的局上各试一遍;
  // 具体结果是 ALREADY_REVERSED(两局都已全额冲抵)还是别的既有业务结论不是本条要判的,
  // 只要求不是 round_voided / round_refunded(那才是「被新检查误挂」的信号)。
  await notVoidGated(
    () => ehRefund(eh({ PlayerCode: uA.id, Type: 4, GameRoundId: 'T01-EA', TransactionId: 'EACancelAgain', Amount: '0.00' })),
    '⑭′e 人工作废局上的取消整局(Type 4)',
  );
  await notVoidGated(
    () => ehRefund(eh({ PlayerCode: uA.id, Type: 9, GameRoundId: 'T01-EA', TransactionId: 'EACancelTxn', OriginalTransactionId: 'EAB', Amount: '0.00' })),
    '⑭′e 人工作废局上的取消指定交易(Type 9)',
  );
  await notVoidGated(
    () => ehRefund(eh({ PlayerCode: uA3.id, Type: 4, GameRoundId: 'T01-EA3', TransactionId: 'EA3CancelAgain', Amount: '0.00' })),
    '⑭′e 对方取消过的局上的取消整局(Type 4)',
  );
  await notVoidGated(
    () => ehRefund(eh({ PlayerCode: uA3.id, Type: 17, GameRoundId: 'T01-EA3', TransactionId: 'EA3Unsettle', OriginalTransactionId: 'EA3W', Amount: '-5.00' })),
    '⑭′e 对方取消过的局上的收回派彩(Type 17)',
  );
  ok('⑭′e 退款族三支(取消整局 / 取消指定交易 / 收回派彩)在两种已作废状态下都没被 N1 的新检查挡住');

  // ⑭″ N2(2026-09-15,T01b 返修,验收报告 §5.6):事后信号不依赖两行谁先落库 —— 真并发。
  //
  // 构造「派彩事务先插入 WIN 行(未提交)→ 人工作废那条**独立**事务完整提交 → 派彩事务才
  // 提交」这个时序:两个事务分别控制提交时机(显式屏障 `deferred` 卡住派彩事务,等作废那条
  // 独立事务真的提交完才放开),不是靠调度去赌竞态。这不是巧合能撞上的场景,是 Postgres
  // READ COMMITTED 下的必然结果:作废那条事务的 `SELECT` 看不到派彩事务里**未提交**的那一行
  // (不是脏读),所以作废会照常把这一局判成"还是悬单"并正常退款 —— 双付因此真实发生;
  // 随后派彩事务才提交,这一行的 `createdAt`(插入时分配)**早于**作废行,但它落库(提交)
  // 在作废**之后** —— 这正是验收报告 §5.6 纯函数结论描述的那个空窗,这里在真实数据库上复现它。
  //
  // WIN 行**直接落表**、不经 `ehWin`:本条要验的是「悬单表的可见性」对时序race 的鲁棒性,
  // 与 `ehWin` 自己的作废检查是否正确拦截是两回事(那是既有 ② 段与新写的 N1 各自的职责,
  // 分开验证 —— 合在一起的话,`ehWin` 内部的检查可能会在到达事务提交前就先抛错,
  // 反而**构造不出**"WIN 行真的落了库"这个 N2 要验的前提)。
  {
    const uN2 = await mkUser(tA.id, 'ehN2', 100);
    await ehDeduct(eh({ PlayerCode: uN2.id, Type: 1, GameRoundId: 'T01-N2', TransactionId: 'N2B', Amount: '40.00' }));
    const betRefN2 = 'E2ET01:T01-N2:N2B:1';
    await ageBet(tA.id, betRefN2);

    const winInserted = deferred();
    const voidCommitted = deferred();

    const payoutTx = prisma.$transaction(async (tx) => {
      await tx.providerTransaction.create({
        data: {
          provider: ELITEHUBZ_PROVIDER, tenantId: tA.id, userId: uN2.id, type: 'WIN',
          gameCode: EH_GAME, roundRef: 'T01-N2', txRef: 'E2ET01:T01-N2:N2W:2',
          amount: CENTS(70), currency: 'USD',
        },
      });
      winInserted.resolve();
      await voidCommitted.promise; // 卡住不提交,等作废那条独立事务先完整提交
    }, { timeout: 20_000, maxWait: 15_000 });

    await winInserted.promise; // WIN 行此刻已插入、已分配 createdAt,但事务尚未提交(不可见)
    const vN2 = await voidPendingRound({
      provider: ELITEHUBZ_PROVIDER, tenantId: tA.id, userId: uN2.id, gameCode: EH_GAME,
      roundRef: 'T01-N2', txRef: betRefN2, reason: 'e2e:T01b-N2', operatorLabel: 'e2e-wallet-fund-gates',
    });
    assert.equal(vN2.refundedCents, String(CENTS(40)), '⑭″ 前置断言:作废把这一局判成"还是悬单"并正常退款(它确实看不到未提交的 WIN 行)—— 双付的前半已经发生');
    voidCommitted.resolve();
    await payoutTx; // WIN 行现在才提交,晚于作废提交

    const rowsN2 = await prisma.providerTransaction.findMany({
      where: { tenantId: tA.id, userId: uN2.id, provider: ELITEHUBZ_PROVIDER, roundRef: 'T01-N2' },
      select: { txRef: true, type: true, createdAt: true },
    });
    const winRowN2 = rowsN2.find((r) => r.type === 'WIN');
    const voidRowN2 = rowsN2.find((r) => isVoidTxRef(r.txRef));
    assert.ok(winRowN2 && voidRowN2,
      `⑭″ 前置断言:两行都要真的落了库(WIN + 作废 REFUND),实际拿到 ${rowsN2.map((r) => `${r.type}:${r.txRef}`).join(', ')}`);
    // ⚠️ 2026-09-16(汇流会话在 CI 上撞到,已在本地用 Node 20 复现):这里原来写的是**严格**
    // 小于(`<`),而"WIN 行 createdAt 早于/不晚于作废行"这个时序,真正由上面那条
    // `deferred()` Promise 链在代码执行顺序上严格保证(`await winInserted.promise` 排在
    // `voidPendingRound(...)` 调用之前),不是靠这行时间戳比较去"构造"出来的——这行断言
    // 只是想留一个"数据库记录也确实反映了这个顺序"的证据。但 `createdAt` 精度只到毫秒
    // (JS `Date`/Prisma `DateTime` 的显示精度),CI 环境两次写入间隔可能小于 1ms、落在
    // 同一个毫秒刻度里,时间戳会完全相等——这时"严格早于"必然为假,而执行顺序本身完全没有
    // 问题(下面 `foldVoidedThenTouched` 真正要验的判据,压根不看时间先后)。改成
    // **不晚于**(`<=`):真正的空转信号是"作废行反而比 WIN 行更早"(`>`),那才说明时序被
    // 数据库的隔离级别或者某种缓存重排了、没构造出目标场景;`<=` 覆盖了"严格早于"与
    // "同一毫秒内、无法分辨"两种都合法的情况,只挡住真正的空转(`>`)。
    assert.ok(winRowN2!.createdAt <= voidRowN2!.createdAt,
      `⑭″ 前置断言:这条用例要验的是"WIN 行不晚于作废行落库"这个时序(严格早于或落在同一毫秒都算数,`
      + `真正的空转信号是"作废行反而更早"),实测 WIN=${winRowN2!.createdAt.toISOString()} `
      + `作废=${voidRowN2!.createdAt.toISOString()} —— 作废行比 WIN 行更早,没构造出目标时序,下面的断言证明不了任何事`);

    // N2 修复前:`foldVoidedThenTouched` 按「`createdAt` 严格晚于作废行」判,这里会是 0 行
    // (验收报告 §5.6「命中 0 行」)。修复后:不看谁先落库,只看「除了作废自己的腿还有没有
    // 别的入账类行」—— 这里必须命中,且不依赖上面 `createdAt` 的先后。
    const touchedN2 = foldVoidedThenTouched(rowsN2.map((r) => ({
      provider: ELITEHUBZ_PROVIDER, tenantId: tA.id, userId: uN2.id, gameCode: EH_GAME,
      roundRef: 'T01-N2', txRef: r.txRef, type: r.type, amount: 0n, currency: 'USD',
      createdAt: r.createdAt, roundSettleTime: null,
    })));
    assert.equal(touchedN2.length, 1, `⑭″ N2:真并发下 WIN 行 createdAt 早于作废行,「作废之后对方又动了这一局」这张表必须仍然命中,实际 ${touchedN2.length} 行`);
    assert.deepEqual(touchedN2[0].laterTypes, ['WIN'], '⑭″ 命中的这一行没说清是 WIN 动了它');
    ok('⑭″ N2:真并发(派彩事务插入 WIN 行未提交 → 作废独立事务完整提交 → 派彩事务才提交,WIN 的 createdAt 早于作废行)—— 事后信号表仍然命中,不依赖两行谁先落库');
  }

  // ⑮ K-03 批量两段地址:906 + 未实现动词计数;错签仍 907 且进入站拒绝计数
  const bd0 = await countOf(unsupportedStateKey(ELITEHUBZ_PROVIDER), 'batch/deduct');
  const rb = await ehRoute('deduct', { PlayerCode: u3.id, Transactions: [{ TransactionId: 'EB1', Amount: '1.00' }] }, { batch: true });
  assert.equal(rb.status, 200);
  assert.equal(rb.Code, EhCode.UNSUPPORTED, `⑮ /batch/deduct 应回 906,实际 ${rb.Code} ${rb.Message}`);
  assert.equal(await countOf(unsupportedStateKey(ELITEHUBZ_PROVIDER), 'batch/deduct'), bd0 + 1, '⑮ 批量地址没进「未实现动词」计数');
  assert.equal(alertsTitled(unsupportedAlertTitle(ELITEHUBZ_PROVIDER, 'batch/deduct')), 1, '⑮ 批量地址的告警没发出去');
  const bs0 = await countOf(inboundRejectStateKey(ELITEHUBZ_PROVIDER), 'signature_invalid');
  const rbBad = await ehRoute('win', { PlayerCode: u3.id }, { batch: true, badSign: true });
  assert.equal(rbBad.Code, 907, `⑮ 批量地址错签应回 907,实际 ${rbBad.Code}`);
  assert.equal(await countOf(inboundRejectStateKey(ELITEHUBZ_PROVIDER), 'signature_invalid'), bs0 + 1, '⑮ 批量地址的错签没进入站拒绝计数');
  assert.equal(await balanceOf(tA.id, u3.id), CENTS(90), '⑮ 批量地址动了余额');
  ok('⑮ K-03:POST /batch/deduct → 906 · 未实现动词 batch/deduct +1 + 告警 · 批量地址错签 → 907 且入站拒绝计数 +1');

  // ⑯ K-04 第二种编码口径
  const sBody = { PlayerCode: u3.id, GameName: 'Lucky Tiger Free Spin' };
  const sTs = String(Date.now());
  const altSign = ehSign(ehSortedQueryAltEncoding(sBody), sTs, EH_API_KEY);
  assert.notEqual(altSign, ehSign(ehSortedQuery(sBody), sTs, EH_API_KEY), '⑯ 前置断言:值里带空格时两种口径算出同一个签名 —— 用例证明不了什么');
  const da0 = await countOf(devKey, 'sign_alt_encoding');
  const a1 = await ehRoute('balance', sBody, { ts: sTs, sign: altSign });
  assert.equal(a1.Code, EhCode.OK, `⑯ 按第二口径签的回调被拒了:${a1.Code} ${a1.Message}`);
  assert.equal(await countOf(devKey, 'sign_alt_encoding'), da0 + 1, '⑯ 第二口径命中没进契约偏离计数');
  assert.equal(alertsTitled(devTitle('sign_alt_encoding')), 1, '⑯ 第二口径的偏离告警没发出去');
  const a2 = await ehRoute('balance', sBody);
  assert.equal(a2.Code, EhCode.OK, `⑯ 按现口径签的回调被拒了:${a2.Code}`);
  assert.equal(await countOf(devKey, 'sign_alt_encoding'), da0 + 1, '⑯ 现口径命中也计了偏离 —— 每笔正常回调都会多写库');
  const a3 = await ehRoute('balance', sBody, { ts: sTs, sign: ehSign(ehSortedQueryAltEncoding(sBody), sTs, 'not-the-key') });
  assert.equal(a3.Code, 907, `⑯ 错密钥按第二口径签的也过了:${a3.Code}`);
  assert.equal(await countOf(devKey, 'sign_alt_encoding'), da0 + 1, '⑯ 错签被计成了偏离');
  ok('⑯ K-04:值带空格按第二口径签 → 受理 + 偏离计数 +1 + 告警 · 现口径签 → 受理不计 · 错密钥 → 907 不计');

  // ⑰ K-10 完结局内零下注:照常入账 + 计数
  const dc0 = await countOf(devKey, 'complete_without_bet');
  const c10 = await ehComplete(eh({ PlayerCode: u1.id, Type: 5, GameRoundId: 'T01-E1c', TransactionId: 'E1cC', CreditToWallet: true, TotalPayout: '3.00' }));
  assert.equal(c10.code, EhCode.OK, `⑰ 零下注的完结被拒了:${JSON.stringify(c10)}`);
  assert.equal(await balanceOf(tA.id, u1.id), CENTS(108), '⑰ 零下注完结的 $3 没到账(应照常入账)');
  assert.equal(await countOf(devKey, 'complete_without_bet'), dc0 + 1, '⑰ 零下注完结没进契约偏离计数');
  ok('⑰ K-10:局内零下注的完结照常入账 $3 · 偏离计数 +1(派彩那一半见 ①′)');

  // ⑱ K-11 多笔未收回派彩的重新结算:只收回最后一笔 + 计数;单笔不计
  const u10 = await mkUser(tA.id, 'eh10', 100);
  await ehDeduct(eh({ PlayerCode: u10.id, Type: 1, GameRoundId: 'T01-E10', TransactionId: 'E10B', Amount: '40.00' }));
  await ehWin(eh({ PlayerCode: u10.id, Type: 2, GameRoundId: 'T01-E10', TransactionId: 'E10W1', Amount: '10.00' }));
  await ehWin(eh({ PlayerCode: u10.id, Type: 2, GameRoundId: 'T01-E10', TransactionId: 'E10W2', Amount: '15.00' }));
  const dr0 = await countOf(devKey, 'resettle_multiple_prior_wins');
  const s10 = await ehResettle(eh({ PlayerCode: u10.id, Type: 3, GameRoundId: 'T01-E10', TransactionId: 'E10S', Amount: '30.00', RefundPreviousWin: true, CompleteRound: true }));
  assert.equal(s10.code, EhCode.OK, `⑱ 重新结算被拒了:${JSON.stringify(s10)}`);
  assert.equal(await balanceOf(tA.id, u10.id), CENTS(100), '⑱ 不是「只收回最后一笔 $15」(100 − 40 + 10 + 15 − 15 + 30)');
  assert.equal(await countOf(devKey, 'resettle_multiple_prior_wins'), dr0 + 1, '⑱ 多笔未收回派彩没进契约偏离计数');
  await ehDeduct(eh({ PlayerCode: u10.id, Type: 1, GameRoundId: 'T01-E10b', TransactionId: 'E10bB', Amount: '10.00' }));
  await ehWin(eh({ PlayerCode: u10.id, Type: 2, GameRoundId: 'T01-E10b', TransactionId: 'E10bW', Amount: '5.00' }));
  await ehResettle(eh({ PlayerCode: u10.id, Type: 3, GameRoundId: 'T01-E10b', TransactionId: 'E10bS', Amount: '8.00', RefundPreviousWin: true }));
  assert.equal(await countOf(devKey, 'resettle_multiple_prior_wins'), dr0 + 1, '⑱ 只有一笔派彩也计了偏离');
  ok('⑱ K-11:两笔未收回派彩的重新结算只收回最后一笔 · 偏离计数 +1 · 单笔派彩的对照组不计');

  // ⑲ K-12 下注与派彩同交易号:收回派彩(17)解析到派彩行
  const u11 = await mkUser(tA.id, 'eh11', 100);
  await ehDeduct(eh({ PlayerCode: u11.id, Type: 1, GameRoundId: 'T01-E11', TransactionId: 'E11X', Amount: '40.00' }));
  await ehWin(eh({ PlayerCode: u11.id, Type: 2, GameRoundId: 'T01-E11', TransactionId: 'E11X', Amount: '25.00' }));
  const r11 = await ehRefund(eh({ PlayerCode: u11.id, Type: 17, GameRoundId: 'T01-E11', TransactionId: 'E11U', OriginalTransactionId: 'E11X', Amount: '-25.00' }));
  assert.equal(r11.code, EhCode.OK, `⑲ 同交易号时收回派彩被拒了:${JSON.stringify(r11)}`);
  assert.equal(await balanceOf(tA.id, u11.id), CENTS(60), '⑲ 收回派彩的金额不对(100 − 40 + 25 − 25)');
  const wb11 = await prisma.providerTransaction.findFirst({ where: { tenantId: tA.id, userId: u11.id, type: 'WINBACK' } });
  assert.ok(wb11?.referenceTxRef?.endsWith(':E11X:2'), `⑲ 收回派彩回指的不是派彩行:${wb11?.referenceTxRef}`);
  ok('⑲ K-12:下注与派彩同交易号 E11X,Type 17 收回派彩解析到派彩行(WINBACK 回指 …:E11X:2)· 余额 $60');

  // 隔离:告警正文里不许出现任何租户 / 玩家的数据
  const secrets = [tA.id, tB.id, tA.slug, tB.slug, u1.id, u3.id, u7.id, u8.id, u9.id, u10.id, u11.id];
  for (const b of alertBodies) {
    for (const s of secrets) assert.ok(!b.includes(s), `⑳ 告警正文里出现了租户 / 玩家数据(${s.slice(0, 12)}…)`);
  }
  assert.ok(alertBodies.length >= 12, `⑳ 前置断言:只截到 ${alertBodies.length} 条告警 —— 截获失效,上面那条是空转`);
  ok(`⑳ 截获的 ${alertBodies.length} 条告警正文里没有任何租户 / 玩家数据`);

  // ── ㉑–㉓ 大额中奖(庄家敞口预警)· 2026-09-18 战役「风控与审计整改」T02 · 风控盘点 #6 ──
  // 阈值用夹具租户的默认值($1000,`RISK_RULE_DEFAULTS.bigWin`)。**每条用例一个新玩家**:
  // 大额中奖按玩家去重(窗口内已有一条未处理的就不再落),复用玩家会被去重吞掉而假绿 / 假红。
  // 「重放不多落」为什么先把首条标记置为已处理:不置的话,就算重放路径真的又调了一次
  // `evaluateBigWin`,去重窗口也会把它吞掉 —— 那条断言就测不出任何东西(纪律 ②⁶)。
  console.log('\n── ㉑ 大额中奖:完结 / 重新结算 / Adjust 正数三条派彩路补报 ──');
  const bigWinFlags = (tenantId: string, userId: string) =>
    prisma.riskFlag.findMany({ where: { tenantId, userId, type: 'big_win' }, orderBy: { createdAt: 'asc' } });
  const expectOneBigWin = async (tenantId: string, userId: string, usd: number, source: string, label: string) => {
    const flags = await bigWinFlags(tenantId, userId);
    assert.equal(flags.length, 1, `${label}:应落 1 条大额中奖标记,实际 ${flags.length} 条`);
    const d = flags[0].detail as { payoutUsd?: number; source?: string };
    assert.equal(d.source, source, `${label}:标记的来源不是 ${source}:${JSON.stringify(d)}`);
    assert.equal(d.payoutUsd, usd, `${label}:标记的金额不是 $${usd}:${JSON.stringify(d)}`);
  };
  const replayAddsNothing = async (tenantId: string, userId: string, replay: () => Promise<unknown>, label: string) => {
    await prisma.riskFlag.updateMany({ where: { tenantId, userId, type: 'big_win' }, data: { status: 'RESOLVED' } });
    const bal = await balanceOf(tenantId, userId);
    await replay();
    assert.equal((await bigWinFlags(tenantId, userId)).length, 1, `${label}:同一回调重放又落了一条大额中奖标记`);
    assert.equal(await balanceOf(tenantId, userId), bal, `${label}:重放动了余额`);
  };
  const EH_SRC = `eh:${EH_EXT}`;

  // ㉑a 完结带 TotalPayout 一次性派彩 $1500
  const uBwC = await mkUser(tA.id, 'bwC', 100);
  await ehDeduct(eh({ PlayerCode: uBwC.id, Type: 1, GameRoundId: 'T02-C', TransactionId: 'T02CB', Amount: '10.00' }));
  const bodyBwC = eh({ PlayerCode: uBwC.id, Type: 5, GameRoundId: 'T02-C', TransactionId: 'T02CC', CreditToWallet: true, TotalPayout: '1500.00' });
  assert.equal((await ehComplete(bodyBwC)).code, EhCode.OK, '㉑a 完结被拒了');
  assert.equal(await balanceOf(tA.id, uBwC.id), CENTS(1590), '㉑a 布景:完结的 $1500 没到账');
  await expectOneBigWin(tA.id, uBwC.id, 1500, EH_SRC, '㉑a 完结');
  await replayAddsNothing(tA.id, uBwC.id, () => ehComplete(bodyBwC), '㉑a 完结');
  ok('㉑a 完结一次性派彩 $1500:落 1 条大额中奖(来源 eh:<游戏>,金额 $1500)· 同一回调重放不多落、不动余额');

  // ㉑b 重新结算:收回旧彩 $5、派新彩 $2000 —— 报的是新彩全额,不是净额 $1995
  const uBwR = await mkUser(tA.id, 'bwR', 100);
  await ehDeduct(eh({ PlayerCode: uBwR.id, Type: 1, GameRoundId: 'T02-R', TransactionId: 'T02RB', Amount: '10.00' }));
  await ehWin(eh({ PlayerCode: uBwR.id, Type: 2, GameRoundId: 'T02-R', TransactionId: 'T02RW', Amount: '5.00' }));
  assert.equal((await bigWinFlags(tA.id, uBwR.id)).length, 0, '㉑b 布景:$5 的派彩就报了大额中奖');
  const bodyBwR = eh({ PlayerCode: uBwR.id, Type: 3, GameRoundId: 'T02-R', TransactionId: 'T02RS', Amount: '2000.00', RefundPreviousWin: true, CompleteRound: true });
  assert.equal((await ehResettle(bodyBwR)).code, EhCode.OK, '㉑b 重新结算被拒了');
  assert.equal(await balanceOf(tA.id, uBwR.id), CENTS(2090), '㉑b 布景:100 − 10 + 5 − 5 + 2000');
  await expectOneBigWin(tA.id, uBwR.id, 2000, EH_SRC, '㉑b 重新结算');
  await replayAddsNothing(tA.id, uBwR.id, () => ehResettle(bodyBwR), '㉑b 重新结算');
  ok('㉑b 重新结算派新彩 $2000(同时收回旧彩 $5):落 1 条大额中奖,金额按新彩全额 $2000 · 重放不多落');

  // ㉑c `/refund` Type 8 Adjust 正数 $1200(超过无锚入账阈值会挂保护态,照样入账 —— 那是另一道闸的事)
  const uBwA = await mkUser(tA.id, 'bwA', 100);
  await ehDeduct(eh({ PlayerCode: uBwA.id, Type: 1, GameRoundId: 'T02-A', TransactionId: 'T02AB', Amount: '10.00' }));
  const bodyBwA = eh({ PlayerCode: uBwA.id, Type: 8, GameRoundId: 'T02-A', TransactionId: 'T02AJ', Amount: '1200.00', TransactionDate: new Date().toISOString() });
  assert.equal((await ehRefund(bodyBwA)).code, EhCode.OK, '㉑c Adjust 正数被拒了');
  assert.equal(await balanceOf(tA.id, uBwA.id), CENTS(1290), '㉑c 布景:Adjust 的 $1200 没到账');
  await expectOneBigWin(tA.id, uBwA.id, 1200, EH_SRC, '㉑c Type 8 Adjust 正数');
  await replayAddsNothing(tA.id, uBwA.id, () => ehRefund(bodyBwA), '㉑c Type 8 Adjust 正数');
  ok('㉑c /refund Type 8 Adjust 正数 $1200:落 1 条大额中奖 · 重放不多落');

  console.log('\n── ㉒ 大额中奖:不该报的不报 ──');
  // ㉒a 完结不入账(CreditToWallet=false,TotalPayout 写着 $1500)
  const uBwN = await mkUser(tA.id, 'bwN', 100);
  await ehDeduct(eh({ PlayerCode: uBwN.id, Type: 1, GameRoundId: 'T02-N', TransactionId: 'T02NB', Amount: '10.00' }));
  assert.equal((await ehComplete(eh({ PlayerCode: uBwN.id, Type: 5, GameRoundId: 'T02-N', TransactionId: 'T02NC', CreditToWallet: false, TotalPayout: '1500.00' }))).code, EhCode.OK);
  assert.equal(await balanceOf(tA.id, uBwN.id), CENTS(90), '㉒a 不入账的完结动了余额');
  assert.equal((await bigWinFlags(tA.id, uBwN.id)).length, 0, '㉒a 不入账的完结报了大额中奖');
  // ㉒b 完结入账但金额 0
  const uBwZ = await mkUser(tA.id, 'bwZ', 100);
  await ehDeduct(eh({ PlayerCode: uBwZ.id, Type: 1, GameRoundId: 'T02-Z', TransactionId: 'T02ZB', Amount: '10.00' }));
  assert.equal((await ehComplete(eh({ PlayerCode: uBwZ.id, Type: 5, GameRoundId: 'T02-Z', TransactionId: 'T02ZC', CreditToWallet: true, TotalPayout: '0.00' }))).code, EhCode.OK);
  assert.equal((await bigWinFlags(tA.id, uBwZ.id)).length, 0, '㉒b 零元完结报了大额中奖');
  ok('㉒a/b 完结不入账(CreditToWallet=false)· 完结金额 0:都不报大额中奖');
  // ㉒c 退款族退回本金 $1500(取消整局 Type 4 / 取消指定交易 Type 9):不是游戏结果,不报
  // (静态守卫对 ehRefund 这一行按「多行口子」豁免,这半只能在这里钉 —— `test/providerCreditSteps.ts` 文件头)
  const uBw4 = await mkUser(tA.id, 'bw4', 2000);
  await ehDeduct(eh({ PlayerCode: uBw4.id, Type: 1, GameRoundId: 'T02-4', TransactionId: 'T02_4B', Amount: '1500.00' }));
  assert.equal((await ehRefund(eh({ PlayerCode: uBw4.id, Type: 4, GameRoundId: 'T02-4', TransactionId: 'T02_4C', Amount: '0.00' }))).code, EhCode.OK, '㉒c 取消整局被拒了');
  assert.equal(await balanceOf(tA.id, uBw4.id), CENTS(2000), '㉒c 布景:取消整局没退回 $1500');
  const uBw9 = await mkUser(tA.id, 'bw9', 2000);
  await ehDeduct(eh({ PlayerCode: uBw9.id, Type: 1, GameRoundId: 'T02-9', TransactionId: 'T02_9B', Amount: '1500.00' }));
  assert.equal((await ehRefund(eh({ PlayerCode: uBw9.id, Type: 9, GameRoundId: 'T02-9', TransactionId: 'T02_9C', OriginalTransactionId: 'T02_9B', Amount: '0.00' }))).code, EhCode.OK, '㉒c 取消指定交易被拒了');
  assert.equal(await balanceOf(tA.id, uBw9.id), CENTS(2000), '㉒c 布景:取消指定交易没退回 $1500');
  assert.equal((await bigWinFlags(tA.id, uBw4.id)).length, 0, '㉒c 取消整局退回本金 $1500 报了大额中奖');
  assert.equal((await bigWinFlags(tA.id, uBw9.id)).length, 0, '㉒c 取消指定交易退回本金 $1500 报了大额中奖');
  ok('㉒c 退款族退回本金 $1500(取消整局 / 取消指定交易):不报大额中奖');

  console.log('\n── ㉓ 大额中奖:原来就报的三条路行为不变 ──');
  const uBwW = await mkUser(tA.id, 'bwW', 100);
  await ehDeduct(eh({ PlayerCode: uBwW.id, Type: 1, GameRoundId: 'T02-W', TransactionId: 'T02WB', Amount: '10.00' }));
  await ehWin(eh({ PlayerCode: uBwW.id, Type: 2, GameRoundId: 'T02-W', TransactionId: 'T02WW', Amount: '1100.00' }));
  await expectOneBigWin(tA.id, uBwW.id, 1100, EH_SRC, '㉓ 派彩');
  const uBwB = await mkUser(tA.id, 'bwB', 100);
  await ehBetNSettle(eh({
    PlayerCode: uBwB.id, Type: EH_BETNSETTLE_TYPE, GameRoundId: 'T02-B', TransactionId: 'T02BX',
    BetAmount: '10.00', WinAmount: '1300.00', CreditToWallet: true, CompleteRound: true, TransactionDate: new Date().toISOString(),
  }));
  await expectOneBigWin(tA.id, uBwB.id, 1300, EH_SRC, '㉓ BetNSettle');
  const uBwG = await mkUser(tA.id, 'bwG', 100);
  await cgBet(cg({ playerId: uBwG.id, transactionId: `T02GB-${STAMP}`, roundId: 'T02-G', amount: '10.00' }));
  await cgWin(cg({ playerId: uBwG.id, transactionId: `T02GW-${STAMP}`, referenceTransactionId: `T02GB-${STAMP}`, roundId: 'T02-G', amount: '1400.00' }));
  await expectOneBigWin(tA.id, uBwG.id, 1400, `cg:${CG_EXT}`, '㉓ cryptogame 派彩');
  ok('㉓ EliteHubz 派彩 $1100 · BetNSettle $1300 · cryptogame 派彩 $1400:各落 1 条大额中奖,来源与金额不变');

  console.log(`\n✅ 两家钱包资金检查 E2E 通过(${passed} 组断言)`);
}

runE2E(main, '两家钱包资金检查 E2E');
