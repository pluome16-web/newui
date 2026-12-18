// 对账总览 HTTP E2E(T18 第①段,战役「对账优化」,任务卡 §3 ①–⑦)。只连 betting_test;自建租户 + 自签会话。
// HTTP 部分按 `BASE_URL` 打一个真在跑的实例(PLATFORM_ADMIN_HOST 置空)。
//
// 单独手跑:BASE_URL=http://localhost:3186 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-recon-overview.ts
// 只跑第 ④ 段(改前对照用):末尾加 `--phase=before`,打**改前**的实例(还有旧接口 `funds`),只造一批充提夹具、
// 打印归一化结果行 `④NORM …`;改后整条跑一次也打印同一形状的 `④NORM`,两份日志里这一行逐字相同 = 口径不变。
//
// ── 它证明什么 ──────────────────────────────────────────────────────────────────
// ① 日历:同一格多轮(含 BACKFILL,且最晚完成的那一行不是最后建的)取最新一行;没跑的日子留空(不是一致);
//    一个维度两条链一红一绿 → 汇总格红、展开后逐链正确;都一致但有一条链没跑 → 「部分没跑」(不绿);熔断格;
//    D22 / D23 取调节表当前行;D07 取法币日汇总(与日汇总接口同一天同一个金额不符数)。
// ② 维度卡片:非一致不绿(有对象没跑 / 没接入就不是绿);核不了连续 2 轮 → 降级黄;核不了占比 > 20% → 降级黄;
//    没有能力声明的通道 →「未接入对账」;D22 / D23 结论与余额调节接口读到的同一天逐格一致。
// ③ 待办四个数 = 差错台 `viewCounts`(meta 接口)同租户同时刻的返回,且 = 读库计数。
// ④ 充提三栏与旧 `funds` 接口改前返回的口径一致(`④NORM` 行改前改后逐字相同);旧 `funds` 接口 404。
// ⑤ 链接改指:差错关单复核的审批摘要链接落差错台 `?id=`(打开首屏就是那一张);结算导入的链接落法币页「流水文件核对」页签。
// ⑥ 隔离与权限:未登录 401 · 无 `recon.manage` 403 · 页面三态;B 的同链同日行更晚落库 —— A 的那一格仍是 A 自己的(行数不含 B);
//    B 带着 A 的租户 id 当参数照样只读到 B 的;两边的待办 / 充提各是各的。
// ⑦ 全程只读:分录数、账户余额、`ReconRun` / 熔断 / 调节表 / 差错单行数前后不变。
// ── 第②段(金额指标 + 数据源块,任务卡 §3 ⑧–⑫)──────────────────────────────────────
// ⑧ 未核平金额 = 未关闭单差额**绝对值**合计(一正一负两张不相抵,直接断言)、金额未知单独计数不当 0;逐项 = 读库独立算;
//    今日新增 / 今日关闭按租户时区的今天 = 读库独立算;确认不追回累计按通道 × 代币单位(计入 / 折不进分开)。
// ⑨ 自动匹配率按笔数、返回体带 `basis: 'count'`;= 读库按 (维度, 窗口) 独立取最新一行算出的一致 ÷ 四数之和。
// ⑩ 趋势 / 处理时长按租户时区(UTC+8)分日:UTC 05-01 17:00 建的单落在 05-02;自愈不进平均处理时长。
// ⑪ 数据源:成功率 80% → 黄、恰好 90% → 不黄、30 小时没成功 → 黄、从没尝试过 → 未启用;额度只在链上行;
//    key 只下发「已配置 / 未配置 / 来源」,返回体里没有 key 原文、也没有它的密文(直接断言);别的租户的数据源一行都读不到。
// ⑫ 托管页「最近一轮数据源」行为不变:每条链 = 读库独立推出的期望(四种分支);总览第三方行与托管页同一句。
//    `--phase=before-p12` 只跑 ⑫、打印 `⑫NORM`:改前 / 改后两个实例各跑一次,两份日志这一行逐字相同 = 行为不变。
// L-209:所有模块 import 之后才摘平台第三方 key,并拦截一切非本地请求,末尾断言非本地请求 0 次。
import crypto from 'node:crypto';
import type { Prisma, ReconRunTrigger } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '../src/lib/money';
import { openOrRecur } from '../src/lib/reconExceptions';
import { reconExceptionKind } from '../src/lib/reconExceptionSpec';
import { SheetItemsBuilder, judgeSheet, itemsToJson, fiatChannelKey } from '../src/lib/reconBalanceSheetSpec';
import { getAction } from '../src/lib/approvalActions';
import { manualDepositSummary } from '../src/lib/manualDepositSpec';
import { SGPAY_FIAT_ADAPTER } from '../src/lib/fiatAdapters/sgpay';
import { recordSourceAttempt } from '../src/lib/reconEvidence';
import { setTronScanApiKey } from '../src/lib/custody';
import { thirdPartyReady } from '../src/lib/reconChannelCapability';
import { evidenceScanPlanRecord } from '../src/lib/chainEvidenceSpec';
import { runE2E, trackTenant, purgeTenants, countTenantRows, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

// ── L-209:import 全部完成之后才摘 key、装拦截 ──
const KEY_ENVS = ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY'] as const;
const savedKeys: Record<string, string | undefined> = {};
for (const k of KEY_ENVS) { savedKeys[k] = process.env[k]; delete process.env[k]; }
const externalCalls: string[] = [];
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|\?|$)/.test(url)) {
    externalCalls.push(url.replace(/\?.*$/, '?…'));
    throw new Error('E2E 拦截:不许发非本地请求');
  }
  return origFetch(input, init);
}) as typeof fetch;

const BASE = process.env.BASE_URL ?? 'http://localhost:3186';
// 用命令行参数不用环境变量:脚本专用开关不该进部署配置清单(`test/deploymentConfig.test.ts` 扫 `process.env.*`)。
// `--phase=before-p12`(第②段):只跑 ⑫(托管页「最近一轮数据源」),打改前 / 改后两个实例各一次,`⑫NORM` 逐字相同 = 行为不变。
// (第①段的 `--phase=before` 对照的是已删的 funds 接口,只对第①段的派单提交有意义。)
const PHASE = process.argv.includes('--phase=before') ? 'before' : process.argv.includes('--phase=before-p12') ? 'before-p12' : 'after';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

// 远离真实日期的窗口日,别的会话的结论不会落在这里。租户时区 0(UTC)。
const D1 = '2031-05-01';
const D2 = '2031-05-02';
const D3 = '2031-05-03';
const FROM = '2031-04-29';
const TO = '2031-05-03';
const CK = `crypto:ARBITRUM:0x${'cd'.repeat(20)}`;
const FK = fiatChannelKey(SGPAY_FIAT_ADAPTER.channel);
const T0 = new Date(Date.UTC(2031, 4, 4, 1, 0, 0));
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t18-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t18-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T18 ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex'); // 只进内存与 Cookie 头,不打印
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

async function getRaw(token: string | null, path: string, manual = false) {
  const headers: Record<string, string> = {};
  if (token) headers.cookie = `${COOKIE}=${token}`;
  const r = await fetch(`${BASE}${path}`, { headers, redirect: manual ? 'manual' : 'follow' });
  const text = await r.text();
  let location = r.headers.get('location');
  if (!location && manual) {
    const t = text.replace(/&amp;/g, '&');
    const m = t.match(/NEXT_REDIRECT;(?:replace|push);([^;"]+);/) ?? t.match(/http-equiv="refresh" content="\d+;url=([^"]+)"/);
    if (m) location = m[1];
  }
  return { status: r.status, text, location };
}
async function api<T>(token: string | null, path: string) {
  const r = await getRaw(token, path);
  let body: { ok?: boolean; data?: T; error?: string } = {};
  try { body = JSON.parse(r.text); } catch { /* 非 JSON */ }
  return { status: r.status, text: r.text, body };
}

// ── 接口响应形状(jsonOk 序列化后)────────────────────────────────────────────────
interface Cell { state: string; runs: number; finishedAt: string | null; counts: { consistent: number; mismatch: number; unresolvable: number; pending: number } | null; unresolvableOver: boolean; note: string | null }
interface Obj { key: string; label: string; connected: boolean; cells: (Cell | null)[]; display: string; degradedReason: string | null; latestWindowDate: string | null; latestAt: string | null }
interface Summary { state: string | null; missing: number; present: number }
interface Dim { dimension: string; source: string; objects: Obj[]; summary: Summary[] | null; display: string; latestAt: string | null; note: string | null }
interface KV { key: string; count: number; usd: string }
interface Funds { deposits: KV[]; withdrawalsByStatus: KV[]; withdrawalsByPayout: KV[] }
interface Agg { count: number; absUsd: string; unknownCount: number }
interface Metrics {
  unresolved: { total: Agg; bySeverity: { severity: string; agg: Agg }[] };
  today: { day: string; opened: Agg; closed: Agg };
  handling: { severity: string; closedCount: number; avgSeconds: number | null }[];
  trend: { day: string; opened: Agg; closed: Agg }[];
  unrecoverable: { channelKey: string; unit: string; totalMinor: string; totalText: string; count: number; excludedCount: number }[];
  autoMatch: { basis: string; matched: number; total: number; ratePct: number | null; dimensions: string[] };
}
interface LastRun { sourceKind: string | null; fallbackReason: string | null }
interface Source {
  sourceKey: string; kind: string; display: string; verdictReason: string | null; lastOkAt: string | null;
  successRate7d: { attempts: number; successes: number; pct: number | null }; failureReason: string | null;
  quota: { scanned: number; planned: number; truncated: number; capacity: number; budget: number | null } | null;
  keyStatus: { configured: boolean; origin: string | null; optional: boolean } | null; lastRun: LastRun | null;
}
interface Overview {
  tzOffsetMin: number; todos: { mine: number; unclaimed: number; pendingReview: number; overdue: number };
  board: { from: string; to: string; days: string[]; dimensions: Dim[] }; funds: Funds; metrics: Metrics; sources: Source[];
}
const overviewApi = (token: string | null, qs = `?from=${FROM}&to=${TO}`) => api<Overview>(token, `/api/admin/reconciliation/overview${qs}`);

// ── 夹具 ──────────────────────────────────────────────────────────────────────────
async function mkTenant(tag: string, stamp: number) {
  const t = await prisma.tenant.create({ data: { slug: `e2e-t18-${tag}-${stamp}`, name: `T18 对账总览 E2E · ${tag}`, status: 'ACTIVE', config: { timezone: 0 } } });
  trackTenant(t.id);
  return t;
}

async function putRun(tenantId: string, dimension: string, windowDate: string, trigger: ReconRunTrigger, finishedAt: Date,
  c: { consistent?: number; mismatch?: number; unresolvable?: number; pending?: number; error?: string } = {}) {
  return prisma.reconRun.create({
    data: {
      tenantId, dimension, windowDate, trigger,
      consistentCount: c.consistent ?? 0, mismatchCount: c.mismatch ?? 0, unresolvableCount: c.unresolvable ?? 0, pendingCount: c.pending ?? 0,
      error: c.error ?? null, startedAt: new Date(finishedAt.getTime() - 60_000), finishedAt,
    },
  });
}

/** 用第②段纯层判一次、按 `writeSheet` 的同一形状落一行(createdAt 可控,用来造「同一天两行」)。与 `e2e-recon-close-page.ts` 同一做法。 */
async function putSheet(p: { tenantId: string; channelKey: string; windowDate: string; unit: string; decimals: number | null;
  oursMinor: bigint | null; theirsMinor: bigint | null; anchorOpening?: bigint | null; createdAt: Date; reason?: string }) {
  const jd = judgeSheet({
    channelKey: p.channelKey, oursMinor: p.oursMinor, theirsMinor: p.theirsMinor, items: new SheetItemsBuilder().build(),
    oursUnknownReason: p.oursMinor === null ? (p.reason ?? '取不到') : null, theirsUnknownReason: p.theirsMinor === null ? (p.reason ?? '取不到') : null,
    anchorOpening: p.anchorOpening,
  });
  return prisma.reconBalanceSheet.create({
    data: {
      tenantId: p.tenantId, channelKey: p.channelKey, windowDate: p.windowDate, cutoffAt: p.oursMinor === null ? null : new Date(`${p.windowDate}T23:00:00Z`),
      blockNumber: null, unit: p.unit, decimals: p.decimals, oursMinor: p.oursMinor, theirsMinor: p.theirsMinor, openingMinor: jd.openingToWrite,
      itemsJson: itemsToJson(jd.items) as unknown as Prisma.InputJsonValue, outcome: jd.outcome, unresolvedReason: jd.unresolvedReason, createdAt: p.createdAt,
    },
  });
}

async function fingerprint(tenantIds: string[]) {
  const where = { tenantId: { in: tenantIds } };
  const [je, acc, runs, breaks, sheets, excs, orders, txs] = await Promise.all([
    prisma.journalEntry.count({ where }),
    prisma.account.findMany({ where, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
    prisma.reconRun.count({ where }), prisma.reconCircuitBreak.count({ where }), prisma.reconBalanceSheet.count({ where }),
    prisma.reconException.count({ where }), prisma.depositOrder.count({ where }), prisma.transaction.count({ where }),
  ]);
  return j({ je, acc, runs, breaks, sheets, excs, orders, txs });
}

// ════════════════════════════════════════════════════════════════════════
// ④ 充提按状态三栏:改前(旧 funds 接口)/ 改后(总览接口)同一批夹具、同一个归一化形状
// ════════════════════════════════════════════════════════════════════════
async function phase4(stamp: number): Promise<string[]> {
  console.log('④ 充提按状态三栏');
  const t = await mkTenant('p4', stamp);
  const op = await seedOperator(t.id, ['recon.manage'], 'p4');
  const u = await prisma.user.create({ data: { tenantId: t.id, username: `t18-p4-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const dep = (status: 'CREDITED' | 'CREATED' | 'FAILED', usd: bigint, n: number) => prisma.depositOrder.create({
    data: { tenantId: t.id, userId: u.id, method: 'FIAT', channel: 'mock-fiat-bank', externalId: `t18-p4-${stamp}-${n}`, status, requestedCurrency: 'USD', requestedAmount: '1', creditedUsdCents: usd },
  });
  await dep('CREDITED', 400n, 1); await dep('CREDITED', 250n, 2); await dep('CREATED', 0n, 3); await dep('FAILED', 0n, 4);
  const wd = (status: 'PENDING' | 'PROCESSING' | 'COMPLETED', amount: bigint, payout: 'NONE' | 'QUEUED' | 'CONFIRMED', network: 'NILE' | null) =>
    prisma.transaction.create({ data: { tenantId: t.id, userId: u.id, type: 'WITHDRAWAL', status, currency: 'USD', amount, payoutStatus: payout, network } });
  await wd('PENDING', 1000n, 'NONE', null); await wd('PROCESSING', 2000n, 'QUEUED', 'NILE'); await wd('COMPLETED', 3000n, 'CONFIRMED', 'NILE');

  let funds: Funds | undefined;
  if (PHASE === 'before') {
    const r = await api<Funds>(op.token, '/api/admin/reconciliation/funds');
    check('④ 改前:旧 funds 接口 200', r.status === 200, `${r.status}`);
    funds = r.body.data;
  } else {
    const r = await overviewApi(op.token);
    check('④ 改后:总览接口 200', r.status === 200, `${r.status}`);
    funds = r.body.data?.funds;
  }
  const norm = (xs: KV[] | undefined) => [...(xs ?? [])].sort((a, b) => a.key.localeCompare(b.key)).map((x) => `${x.key}:${x.count}:${x.usd}`);
  const normalized = { deposits: norm(funds?.deposits), withdrawalsByStatus: norm(funds?.withdrawalsByStatus), withdrawalsByPayout: norm(funds?.withdrawalsByPayout) };
  console.log(`④NORM ${JSON.stringify(normalized)}`);
  // 测量工具:期望值按夹具逐项写出(金额换算走 money.ts),不从被测接口里抄
  const usd = (c: bigint) => fromMinorUnits(c, ACCOUNT_CURRENCY);
  const expected = {
    deposits: [`CREATED:1:${usd(0n)}`, `CREDITED:2:${usd(650n)}`, `FAILED:1:${usd(0n)}`],
    withdrawalsByStatus: [`COMPLETED:1:${usd(3000n)}`, `PENDING:1:${usd(1000n)}`, `PROCESSING:1:${usd(2000n)}`],
    withdrawalsByPayout: [`CONFIRMED:1:${usd(3000n)}`, `QUEUED:1:${usd(2000n)}`],
  };
  check('④ 三栏 = 夹具(充值按状态 · 提现按单据态 · 链上提现按出款态,法币提现不进出款态)', j(normalized) === j(expected), j(normalized));
  return [t.id];
}

// ════════════════════════════════════════════════════════════════════════
// ⑫ 托管页「最近一轮数据源」:改前 / 改后同一批夹具、同一个归一化形状
// ════════════════════════════════════════════════════════════════════════
interface CatalogItem { network: string; thirdPartyLastRun: LastRun | null }
async function phase12(stamp: number): Promise<{ ids: string[]; tenantId: string; token: string; catalog: CatalogItem[] }> {
  console.log('⑫ 托管页「最近一轮数据源」');
  const t = await mkTenant('p12', stamp);
  const op = await seedOperator(t.id, ['settings.manage', 'recon.manage'], 'p12');
  // NILE:最近一轮回落同源,第三方最近一次失败(带原因);ARBITRUM:最近一轮第三方;TRON:回落同源、第三方最近一次成功(不带原因);其余没跑过
  const chainRun = (network: string, sourceKind: 'THIRD_PARTY' | 'SAME_SOURCE', finishedAt: Date) => prisma.reconRun.create({
    data: {
      tenantId: t.id, dimension: `CHAIN:${network}`, windowDate: D1, trigger: 'SCHEDULED', sourceKind,
      consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, startedAt: new Date(finishedAt.getTime() - 60_000), finishedAt,
    },
  });
  await chainRun('NILE', 'THIRD_PARTY', at(0));
  await chainRun('NILE', 'SAME_SOURCE', at(5)); // 更新的一轮:回落同源
  await chainRun('ARBITRUM', 'THIRD_PARTY', at(1));
  await chainRun('TRON', 'SAME_SOURCE', at(2));
  await recordSourceAttempt({ tenantId: t.id, sourceKey: 'NILE:THIRD_PARTY', outcome: 'error', detail: 'p12 第三方限流', now: at(4) });
  await recordSourceAttempt({ tenantId: t.id, sourceKey: 'TRON:THIRD_PARTY', outcome: 'ok', now: at(1) });
  const r = await getRaw(op.token, '/api/admin/custody');
  let catalog: CatalogItem[] = [];
  try { catalog = (JSON.parse(r.text) as { data?: { catalog?: CatalogItem[] } }).data?.catalog ?? []; } catch { /* 非 JSON */ }
  check('⑫ 托管接口 200、列出全部链', r.status === 200 && catalog.length > 0, `${r.status}`);
  // 测量工具:期望从库里独立推(不调被测函数)
  const expected: Record<string, LastRun | null> = {};
  for (const c of catalog) {
    if (!thirdPartyReady(c.network as never)) { expected[c.network] = null; continue; }
    const run = await prisma.reconRun.findFirst({ where: { tenantId: t.id, dimension: `CHAIN:${c.network}` }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] });
    if (!run) { expected[c.network] = { sourceKind: null, fallbackReason: null }; continue; }
    if (run.sourceKind === 'THIRD_PARTY') { expected[c.network] = { sourceKind: 'THIRD_PARTY', fallbackReason: null }; continue; }
    const h = await prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId: t.id, sourceKey: `${c.network}:THIRD_PARTY` } } });
    expected[c.network] = { sourceKind: 'SAME_SOURCE', fallbackReason: h && h.outcome !== 'ok' ? h.detail : null };
  }
  const got = Object.fromEntries(catalog.map((c) => [c.network, c.thirdPartyLastRun]));
  console.log(`⑫NORM ${JSON.stringify(Object.keys(got).sort().map((k) => [k, got[k]]))}`);
  check('⑫ 每条链的「最近一轮数据源」= 读库推出的期望', j(got) === j(expected), j({ got, expected }));
  check('⑫ 四种分支都覆盖到了:回落同源带原因 · 第三方 · 回落同源不带原因 · 没跑过',
    j(got.NILE) === j({ sourceKind: 'SAME_SOURCE', fallbackReason: 'p12 第三方限流' }) && j(got.ARBITRUM) === j({ sourceKind: 'THIRD_PARTY', fallbackReason: null })
    && j(got.TRON) === j({ sourceKind: 'SAME_SOURCE', fallbackReason: null }) && j(got.ETHEREUM) === j({ sourceKind: null, fallbackReason: null }), j(got));
  return { ids: [t.id], tenantId: t.id, token: op.token, catalog };
}

async function main() {
  onCleanup('还原平台第三方 key 与 fetch(不打印)', async () => {
    globalThis.fetch = origFetch;
    for (const k of KEY_ENVS) { if (savedKeys[k] !== undefined) process.env[k] = savedKeys[k]; else delete process.env[k]; }
  });
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);
  const stamp = Date.now();

  if (PHASE === 'before' || PHASE === 'before-p12') {
    const ids = PHASE === 'before' ? await phase4(stamp) : (await phase12(stamp)).ids;
    check('L-209 整个进程非本地请求 0 次', externalCalls.length === 0, j(externalCalls));
    await purgeTenants(ids);
    check('收尾 零残留', (await countTenantRows(ids)).every((r) => r.count === 0));
    console.log(failed ? '\n❌ 有失败' : '\n全部通过');
    if (failed) process.exitCode = 1;
    return;
  }

  // ════════════════════════════════════════════════════════════════════════
  // 夹具:租户 A(全部场景)· 租户 B(隔离对照:同链同日更晚落库的一行 + 一张差错单 + 一张充值单)
  // ════════════════════════════════════════════════════════════════════════
  const tA = await mkTenant('a', stamp);
  const tB = await mkTenant('b', stamp);
  const opA = await seedOperator(tA.id, ['recon.manage'], 'a');
  const noRecon = await seedOperator(tA.id, ['deposits.view'], 'a-no');
  const opB = await seedOperator(tB.id, ['recon.manage'], 'b');
  const uA = await prisma.user.create({ data: { tenantId: tA.id, username: `t18-a-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const uB = await prisma.user.create({ data: { tenantId: tB.id, username: `t18-b-${stamp}`, passwordHash: 'x'.repeat(60) } });

  // 逐笔类结论。TRON · D1 三行:**最晚完成的 BACKFILL 最先建**(cuid 递增),「按建的顺序取最后一行」与「按完成时刻取最新」结论不同。
  await putRun(tA.id, 'D01:TRON', D1, 'BACKFILL', at(30), { consistent: 4 });
  await putRun(tA.id, 'D01:TRON', D1, 'SCHEDULED', at(0), { consistent: 3, mismatch: 1 });
  await putRun(tA.id, 'D01:TRON', D1, 'RECHECK_T1', at(10), { consistent: 3, unresolvable: 1 });
  await putRun(tA.id, 'D01:NILE', D1, 'SCHEDULED', at(1), { consistent: 2, mismatch: 1 });
  await putRun(tA.id, 'D01:TRON', D2, 'SCHEDULED', at(2), { consistent: 5 });
  // D02 · TRON:D1、D2 两轮都核不了(占比都只有 10%)→ 连续 2 轮核不了 → 降级黄
  await putRun(tA.id, 'D02:TRON', D1, 'SCHEDULED', at(3), { consistent: 9, unresolvable: 1 });
  await putRun(tA.id, 'D02:TRON', D2, 'SCHEDULED', at(4), { consistent: 9, unresolvable: 1 });
  // D03 · TRON:D2 一轮核不了占 75% → 降级黄;D03 · NILE:D1 一致但熔断开着 → 熔断
  await putRun(tA.id, 'D03:TRON', D2, 'SCHEDULED', at(5), { consistent: 1, unresolvable: 3 });
  await putRun(tA.id, 'D03:NILE', D1, 'SCHEDULED', at(6), { consistent: 2 });
  await prisma.reconCircuitBreak.create({ data: { tenantId: tA.id, dimension: 'D03:NILE', windowDate: D1, trigger: 'SCHEDULED', candidateCount: 50, threshold: 20 } });
  // D04 · TRON:D2 一致;NILE 没有 D04 → 卡片不许绿
  await putRun(tA.id, 'D04:TRON', D2, 'SCHEDULED', at(7), { consistent: 5 });
  // B:同链同日、更晚落库的一行不一致 —— 读层丢了租户条件,A 的 TRON · D1 就会变成这一行(行数也会多一)。
  await putRun(tB.id, 'D01:TRON', D1, 'SCHEDULED', at(90), { mismatch: 7 });

  // 法币:一张 mock-fiat-bank 单(没有能力声明 → 未接入对账);一张 sgpay 已入账、金额不符的单(D07 当天有金额不符)。
  await prisma.depositOrder.create({ data: { tenantId: tA.id, userId: uA.id, method: 'FIAT', channel: 'mock-fiat-bank', externalId: `t18-a-${stamp}-mock`, requestedCurrency: 'USD', requestedAmount: '1' } });
  await prisma.depositOrder.create({
    data: {
      tenantId: tA.id, userId: uA.id, method: 'FIAT', channel: SGPAY_FIAT_ADAPTER.channel, externalId: `t18-a-${stamp}-sg`, status: 'CREDITED',
      reconStatus: 'MISMATCH', requestedCurrency: 'CNY', requestedAmount: '100', creditedUsdCents: 700n, creditedAt: new Date(`${D1}T04:00:00Z`),
    },
  });
  await prisma.depositOrder.create({ data: { tenantId: tB.id, userId: uB.id, method: 'FIAT', channel: 'mock-fiat-bank', externalId: `t18-b-${stamp}-mock`, status: 'CREDITED', requestedCurrency: 'USD', requestedAmount: '1', creditedUsdCents: 99n } });

  // 调节表:加密 D1 先核不了、后不平(当前 = 不平,2 行);D2 平;法币 D1 平。
  await putSheet({ tenantId: tA.id, channelKey: CK, windowDate: D1, unit: 'USDT', decimals: 6, oursMinor: null, theirsMinor: null, anchorOpening: 0n, createdAt: at(1), reason: '国库地址余额读取失败' });
  await putSheet({ tenantId: tA.id, channelKey: CK, windowDate: D1, unit: 'USDT', decimals: 6, oursMinor: 100_000_000n, theirsMinor: 90_000_000n, anchorOpening: 0n, createdAt: at(2) });
  await putSheet({ tenantId: tA.id, channelKey: CK, windowDate: D2, unit: 'USDT', decimals: 6, oursMinor: 100_000_000n, theirsMinor: 100_000_000n, anchorOpening: 0n, createdAt: at(3) });
  await putSheet({ tenantId: tA.id, channelKey: FK, windowDate: D1, unit: 'CNY', decimals: null, oursMinor: 5_000n, theirsMinor: 5_000n, createdAt: at(4) }); // 法币链式,没有期初项

  // 差错单(A 四张:待认领 2 · 其中 1 张超期 · 我认领着 1 · 待复核 1;B 一张)
  const mkExc = (tenantId: string, dedupeKey: string) => openOrRecur({
    tenantId, source: 'SYSTEM', dimension: 'D01', kind: reconExceptionKind('ours_missing'), dedupeKey, oursSnapshot: {}, theirsSnapshot: {},
    diffMinor: null, diffUsdCents: null, diffUnit: null, windowDay: D1, actor: null, actorLabel: 'T18 E2E 夹具',
  }).then((r) => r.exception);
  const e1 = await mkExc(tA.id, `D01:ours_missing:order:t18a1-${stamp}`);
  const e2 = await mkExc(tA.id, `D01:ours_missing:order:t18a2-${stamp}`);
  const e3 = await mkExc(tA.id, `D01:ours_missing:order:t18a3-${stamp}`);
  const e4 = await mkExc(tA.id, `D01:ours_missing:order:t18a4-${stamp}`);
  await mkExc(tB.id, `D01:ours_missing:order:t18b1-${stamp}`);
  await prisma.reconException.update({ where: { id: e2.id }, data: { dueAt: new Date(Date.now() - 3_600_000) } });
  await prisma.reconException.update({ where: { id: e3.id }, data: { status: 'CLAIMED', assigneeId: opA.op.id } });
  await prisma.reconException.update({ where: { id: e4.id }, data: { status: 'PENDING_REVIEW', assigneeId: opA.op.id } });

  const before = await fingerprint([tA.id, tB.id]);

  // ════════════════════════════════════════════════════════════════════════
  // ①② 日历与维度卡片
  // ════════════════════════════════════════════════════════════════════════
  console.log('① 日历');
  const rA = await overviewApi(opA.token);
  check('① 总览接口 200', rA.status === 200 && rA.body.ok === true, `${rA.status} ${rA.body.error ?? ''}`);
  const ov = rA.body.data!;
  const days = ov.board.days;
  check('① 横轴 = 请求的区间(升序)', j(days) === j(['2031-04-29', '2031-04-30', D1, D2, D3]), j(days));
  const di = (d: string) => days.indexOf(d);
  const dim = (code: string) => ov.board.dimensions.find((d) => d.dimension === code);
  const obj = (code: string, key: string) => dim(code)?.objects.find((o) => o.key === key);
  const cellOf = (code: string, key: string, day: string) => obj(code, key)?.cells[di(day)] ?? null;
  const sumOf = (code: string, day: string) => dim(code)?.summary?.[di(day)] ?? null;

  // 测量工具:期望的「最新一行」从库里按 (finishedAt desc, id desc) 独立取,不从被测接口里抄
  const dbLatest = await prisma.reconRun.findFirst({ where: { tenantId: tA.id, dimension: 'D01:TRON', windowDate: D1 }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] });
  const dbRows = await prisma.reconRun.count({ where: { tenantId: tA.id, dimension: 'D01:TRON', windowDate: D1 } });
  check('① 前置:库里 A 的 TRON · D1 有 3 行,最新是 BACKFILL(一致)', dbRows === 3 && dbLatest?.trigger === 'BACKFILL' && dbLatest.consistentCount === 4, j({ dbRows, t: dbLatest?.trigger }));
  const cTronD1 = cellOf('D01', 'TRON', D1);
  check('① 同一格多轮(含回补)取最新一行:TRON · D1 = 一致、四个数 = 库里最新那一行、落过 3 行',
    cTronD1?.state === 'consistent' && cTronD1.runs === dbRows && cTronD1.counts?.consistent === dbLatest?.consistentCount && cTronD1.counts?.mismatch === 0, j(cTronD1));
  check('① 两条链一红一绿:D01 · D1 汇总 = 不一致', sumOf('D01', D1)?.state === 'mismatch', j(sumOf('D01', D1)));
  check('① 展开逐链:NILE · D1 = 不一致,TRON · D1 = 一致', cellOf('D01', 'NILE', D1)?.state === 'mismatch' && cTronD1?.state === 'consistent');
  check('① 没跑的日子留空(不是一致):D01 · D3 汇总为空、两条链的格子都是 null', sumOf('D01', D3)?.state === null && cellOf('D01', 'TRON', D3) === null && cellOf('D01', 'NILE', D3) === null, j(sumOf('D01', D3)));
  check('① D01 · D2:TRON 一致、NILE 没跑 → 汇总最差是一致但缺 1(页面显示「部分没跑」,不绿)', sumOf('D01', D2)?.state === 'consistent' && sumOf('D01', D2)?.missing === 1, j(sumOf('D01', D2)));
  check('① 熔断格:D03 · NILE · D1 结论一致但熔断开着 → 熔断', cellOf('D03', 'NILE', D1)?.state === 'circuit_open', j(cellOf('D03', 'NILE', D1)));
  check('① D22 调节表:加密 D1 取当前行(不平,落过 2 行)· D2 平', cellOf('D22', CK, D1)?.state === 'mismatch' && cellOf('D22', CK, D1)?.runs === 2 && cellOf('D22', CK, D2)?.state === 'consistent', j([cellOf('D22', CK, D1), cellOf('D22', CK, D2)]));
  check('① D23 调节表:法币 D1 平', cellOf('D23', FK, D1)?.state === 'consistent', j(cellOf('D23', FK, D1)));
  const dailyApi = await api<{ rows: { day: string; mismatchCount: number; count: number }[] }>(opA.token, `/api/admin/reconciliation/fiat/daily?channel=${SGPAY_FIAT_ADAPTER.channel}&from=${FROM}&to=${TO}`);
  const dailyD1 = dailyApi.body.data?.rows.find((r) => r.day === D1);
  check('① D07 取法币日汇总:sgpay · D1 有金额不符,笔数与日汇总接口同一天一致', cellOf('D07', SGPAY_FIAT_ADAPTER.channel, D1)?.state === 'mismatch'
    && dailyD1?.mismatchCount === 1 && (cellOf('D07', SGPAY_FIAT_ADAPTER.channel, D1)?.note ?? '').includes(`金额不符 ${dailyD1.mismatchCount} 笔`), j({ cell: cellOf('D07', SGPAY_FIAT_ADAPTER.channel, D1), dailyD1 }));

  console.log('② 维度卡片');
  check('② D01 卡:一条链不一致 → 不一致;TRON 一致、NILE 不一致(当前结论取最近一个窗口)',
    dim('D01')?.display === 'mismatch' && obj('D01', 'TRON')?.display === 'consistent' && obj('D01', 'TRON')?.latestWindowDate === D2 && obj('D01', 'NILE')?.display === 'mismatch', j(dim('D01')?.objects.map((o) => [o.key, o.display])));
  check('② 核不了连续 2 轮 → 降级黄(D02 · TRON,单轮占比只有 10%)', obj('D02', 'TRON')?.display === 'degraded' && (obj('D02', 'TRON')?.degradedReason ?? '').includes('连续 2 轮'), j(obj('D02', 'TRON')));
  check('② 核不了占比 > 20% → 降级黄(D03 · TRON,75%)', obj('D03', 'TRON')?.display === 'degraded' && (obj('D03', 'TRON')?.degradedReason ?? '').includes('20%'), j(obj('D03', 'TRON')));
  check('② 熔断比降级更重:D03 卡 = 熔断', dim('D03')?.display === 'circuit_open', dim('D03')?.display);
  check('② 非一致不绿:D04 · TRON 一致,NILE 区间内没跑 → 卡片不是一致', obj('D04', 'TRON')?.display === 'consistent' && obj('D04', 'NILE')?.display === 'no_run' && dim('D04')?.display !== 'consistent', j(dim('D04')?.display));
  const mock = obj('D05', 'mock-fiat-bank');
  check('② 没有能力声明的通道 →「未接入对账」(D05 · mock-fiat-bank),日历里整行留空', mock?.connected === false && mock.display === 'not_connected' && mock.cells.every((c) => c === null), j(mock));
  check('② 未接入的通道不算「没跑」:D05 · D1 汇总缺的只有接入了的 sgpay(1 个)', sumOf('D05', D1)?.missing === 1 && sumOf('D05', D1)?.state === null, j(sumOf('D05', D1)));
  check('② D07 · mock-fiat-bank 同样「未接入对账」', obj('D07', 'mock-fiat-bank')?.display === 'not_connected');
  check('② D07 · sgpay 卡:有金额不符,日期写最近一个有金额不符的那天(不是区间末日)', obj('D07', SGPAY_FIAT_ADAPTER.channel)?.display === 'mismatch' && obj('D07', SGPAY_FIAT_ADAPTER.channel)?.latestWindowDate === D1, j(obj('D07', SGPAY_FIAT_ADAPTER.channel)));
  check('② D08 按批次核对:不进日历、卡片不是绿', dim('D08')?.summary === null && dim('D08')?.display === 'batch', j(dim('D08')));
  // D22 / D23 与余额调节接口同一天逐格一致
  const close = await api<{ rows: { channelKey: string; windowDate: string; outcome: string; versions: number }[] }>(opA.token, `/api/admin/reconciliation/close?from=${FROM}&to=${TO}`);
  const outcomeOf = (s: string | undefined) => (s === 'consistent' ? 'BALANCED' : s === 'mismatch' ? 'UNBALANCED' : s === 'unresolvable' ? 'UNRESOLVABLE' : null);
  const fromClose = (close.body.data?.rows ?? []).map((r) => `${r.channelKey}|${r.windowDate}|${r.outcome}|${r.versions}`).sort();
  const fromOverview = ['D22', 'D23'].flatMap((code) => (dim(code)?.objects ?? []).flatMap((o) => o.cells.flatMap((c, i) => (c ? [`${o.key}|${days[i]}|${outcomeOf(c.state)}|${c.runs}`] : [])))).sort();
  check('② D22 / D23 结论 = 余额调节接口读到的同一天(通道 × 日 × 结论 × 行数逐格相等,且不空)', close.status === 200 && fromClose.length === 3 && j(fromClose) === j(fromOverview), j({ fromClose, fromOverview }));

  // ════════════════════════════════════════════════════════════════════════
  // ③ 待办 = 差错台 viewCounts
  // ════════════════════════════════════════════════════════════════════════
  console.log('③ 待办');
  const meta = await api<{ counts: Record<string, number> }>(opA.token, '/api/admin/reconciliation/exceptions/meta');
  const mc = meta.body.data?.counts;
  check('③ 待办四个数 = 差错台 meta(viewCounts)同租户同时刻',
    !!mc && ov.todos.mine === mc.mine && ov.todos.unclaimed === mc.unclaimed && ov.todos.pendingReview === mc.pendingReview && ov.todos.overdue === mc.overdue, j({ todos: ov.todos, mc }));
  const now = new Date();
  const dbTodos = {
    mine: await prisma.reconException.count({ where: { tenantId: tA.id, assigneeId: opA.op.id, status: { in: ['CLAIMED', 'PENDING_REVIEW'] } } }),
    unclaimed: await prisma.reconException.count({ where: { tenantId: tA.id, status: 'OPEN' } }),
    pendingReview: await prisma.reconException.count({ where: { tenantId: tA.id, status: 'PENDING_REVIEW' } }),
    overdue: await prisma.reconException.count({ where: { tenantId: tA.id, status: { in: ['OPEN', 'CLAIMED', 'PENDING_REVIEW'] }, dueAt: { lt: now } } }),
  };
  check('③ 测量工具:读库计数 = 夹具(我的 2 · 待认领 2 · 待复核 1 · 超期 1)', j(dbTodos) === j({ mine: 2, unclaimed: 2, pendingReview: 1, overdue: 1 }), j(dbTodos));
  check('③ 待办四个数 = 读库计数(B 那张单不在里面)', j(ov.todos) === j(dbTodos), j(ov.todos));

  // ════════════════════════════════════════════════════════════════════════
  // ④ 充提三栏(改前改后对照)+ 旧接口 404
  // ════════════════════════════════════════════════════════════════════════
  const p4Ids = await phase4(stamp);
  const oldFunds = await getRaw(opA.token, '/api/admin/reconciliation/funds');
  check('④ 旧接口 funds 已删 → 404', oldFunds.status === 404, `${oldFunds.status}`);

  // ════════════════════════════════════════════════════════════════════════
  // ⑤ 链接改指
  // ════════════════════════════════════════════════════════════════════════
  console.log('⑤ 链接改指');
  const sum = getAction('recon.exceptionClose').summary({
    exceptionId: e1.id, reason: 'CONFIRMED_UNRECOVERABLE', note: 'E2E', dimension: 'D01', kind: 'ours_missing', diffMinor: null, diffUsdCents: null, diffUnit: null,
  });
  check('⑤ 差错关单复核的审批摘要链接 = 差错台 ?id=<这张单>', sum.href === `/admin/reconciliation/exceptions?id=${e1.id}`, String(sum.href));
  const excPage = await getRaw(opA.token, String(sum.href));
  check('⑤ 打开它:200,首屏(服务端直出)就是这一张(去重键在、同租户别的单不在)', excPage.status === 200 && excPage.text.includes(e1.dedupeKey) && !excPage.text.includes(e3.dedupeKey), `${excPage.status}`);
  const imp = manualDepositSummary({ source: 'settlement_import', channel: 'bank-x', fileSource: 'a.csv', reason: 'E2E', lines: [1] });
  check('⑤ 结算导入的审批摘要链接 = 法币渠道对账「流水文件核对」页签', imp.href === '/admin/reconciliation/fiat?tab=statement', String(imp.href));
  const stPage = await getRaw(opA.token, String(imp.href));
  check('⑤ 打开它:200,是法币渠道对账页', stPage.status === 200 && stPage.text.includes('法币渠道对账'), `${stPage.status}`);

  // ════════════════════════════════════════════════════════════════════════
  // ⑥ 隔离与权限
  // ════════════════════════════════════════════════════════════════════════
  console.log('⑥ 隔离与权限');
  const r401 = await overviewApi(null);
  check('⑥ 未登录 → 401', r401.status === 401, `${r401.status}`);
  const r403 = await overviewApi(noRecon.token);
  check('⑥ 本租户没有 recon.manage → 403,响应里没有数据', r403.status === 403 && !r403.text.includes('D01'), `${r403.status}`);
  const bDbRows = await prisma.reconRun.count({ where: { tenantId: tB.id, dimension: 'D01:TRON', windowDate: D1 } });
  check('⑥ 前置:B 在同链同日有一行、比 A 的都晚(丢了租户条件就会盖掉 A 的当前结论)', bDbRows === 1, String(bDbRows));
  check('⑥ A 的 TRON · D1 仍是 A 自己的最新一行:一致,行数 3(不含 B 那一行)', cTronD1?.state === 'consistent' && cTronD1.runs === 3, j(cTronD1));
  const rB = await overviewApi(opB.token, `?from=${FROM}&to=${TO}&tenantId=${tA.id}&tenant=${tA.slug}`);
  const ovB = rB.body.data;
  const bTron = ovB?.board.dimensions.find((d) => d.dimension === 'D01')?.objects.find((o) => o.key === 'TRON');
  check('⑥ B 带着 A 的租户 id 当参数:照样只读到 B 的(TRON · D1 = B 那一行不一致、1 行)', rB.status === 200 && bTron?.cells[di(D1)]?.state === 'mismatch' && bTron.cells[di(D1)]?.runs === 1, j(bTron?.cells[di(D1)]));
  const bKeys = (ovB?.board.dimensions ?? []).flatMap((d) => d.objects.map((o) => `${d.dimension}:${o.key}`));
  check('⑥ B 读不到 A 的链 / 通道 / 调节表(没有 NILE、没有 sgpay、没有 A 的调节表通道)', !bKeys.some((k) => /NILE|sgpay|crypto:ARBITRUM|fiat:sgpay/.test(k)), j(bKeys));
  check('⑥ B 的待办只有 B 那一张(待认领 1,其余 0)', j(ovB?.todos) === j({ mine: 0, unclaimed: 1, pendingReview: 0, overdue: 0 }), j(ovB?.todos));
  check('⑥ 响应体里没有 A 的租户 id / A 的差错单', !rB.text.includes(tA.id) && !rB.text.includes(e1.id), '');
  const aDep = ov.funds.deposits.find((x) => x.key === 'CREDITED');
  const bDep = ovB?.funds.deposits.find((x) => x.key === 'CREDITED');
  check('⑥ 充提三栏各是各的:A 已入账 1 笔(sgpay)$7.00 · B 已入账 1 笔 $0.99', aDep?.count === 1 && aDep.usd === fromMinorUnits(700n, ACCOUNT_CURRENCY) && bDep?.count === 1 && bDep.usd === fromMinorUnits(99n, ACCOUNT_CURRENCY), j({ aDep, bDep }));
  const pageAnon = await getRaw(null, '/admin/reconciliation', true);
  check('⑥ 页面未登录 → 跳登录', (pageAnon.location ?? '').includes('login'), `${pageAnon.status} ${pageAnon.location}`);
  const pageNo = await getRaw(noRecon.token, '/admin/reconciliation', true);
  check('⑥ 页面没有 recon.manage → 弹回首页(带拒绝原因)', /denied/.test(pageNo.location ?? ''), `${pageNo.status} → ${pageNo.location}`);
  const pageOk = await getRaw(opA.token, '/admin/reconciliation');
  check('⑥ 页面有权限 → 200,页头「对账总览」', pageOk.status === 200 && pageOk.text.includes('对账总览'), `${pageOk.status}`);
  const rBad = await overviewApi(opA.token, '?from=2031-01-01&to=2031-03-01');
  check('⑥ 区间超过 31 天 → 400 且原因可读', rBad.status === 400 && (rBad.body.error ?? '').includes('31'), rBad.text.slice(0, 200));

  // ════════════════════════════════════════════════════════════════════════
  // ⑦ 全程只读
  // ════════════════════════════════════════════════════════════════════════
  const after = await fingerprint([tA.id, tB.id]);
  check('⑦ 全程只读:分录数 / 账户余额 / 结论 / 熔断 / 调节表 / 差错单 / 订单 / 交易行数前后不变', before === after, j({ before, after }));

  // ════════════════════════════════════════════════════════════════════════
  // 第②段 ⑧–⑫:金额指标与数据源块(租户 C,UTC+8;B 补两行数据源供隔离断言;p12 托管页)
  // ════════════════════════════════════════════════════════════════════════
  const tC = await prisma.tenant.create({
    data: {
      slug: `e2e-t18-c-${stamp}`, name: 'T18 对账总览 E2E · c', status: 'ACTIVE',
      config: { timezone: 480, custody: { enabled: ['NILE', 'ARBITRUM'], tron: { verified: true }, evm: { verified: true } } },
    },
  });
  trackTenant(tC.id);
  const opC = await seedOperator(tC.id, ['recon.manage'], 'c');
  const TZC = 480;
  const localDay = (d: Date) => new Date(d.getTime() + TZC * 60_000).toISOString().slice(0, 10); // 测量工具:独立的 UTC+8 取日,不调被测代码
  const mkExcC = async (tag: string, dimension: 'D01' | 'D06', kind: 'ours_missing' | 'balance_up', dedupeKey: string,
    patch: Prisma.ReconExceptionUpdateInput) => {
    const r = await openOrRecur({
      tenantId: tC.id, source: 'SYSTEM', dimension, kind: reconExceptionKind(kind), dedupeKey, oursSnapshot: {}, theirsSnapshot: {},
      diffMinor: null, diffUsdCents: null, diffUnit: null, windowDay: D1, actor: null, actorLabel: `T18 E2E 夹具 ${tag}`,
    });
    return prisma.reconException.update({ where: { id: r.exception.id }, data: patch });
  };
  const nowC = new Date();
  // 未关闭:严重 +500 / −300 / 金额未知,一般 +100(一正一负两张:绝对值 800,净额 200)
  await mkExcC('c1', 'D01', 'ours_missing', `D01:ours_missing:order:t18c1-${stamp}`, { severity: 'CRITICAL', diffUsdCents: 500n });
  await mkExcC('c2', 'D01', 'ours_missing', `D01:ours_missing:order:t18c2-${stamp}`, { severity: 'CRITICAL', status: 'CLAIMED', diffUsdCents: -300n });
  await mkExcC('c3', 'D01', 'ours_missing', `D01:ours_missing:order:t18c3-${stamp}`, { severity: 'CRITICAL', diffUsdCents: null });
  await mkExcC('c4', 'D01', 'ours_missing', `D01:ours_missing:order:t18c4-${stamp}`, { severity: 'NORMAL', status: 'PENDING_REVIEW', diffUsdCents: 100n });
  // 区间内:人工关闭(UTC 05-01 17:00 建 = UTC+8 05-02 01:00,两小时后关)· 自愈(UTC+8 05-02 23:30 建,05-03 00:30 自愈)
  await mkExcC('c5', 'D01', 'ours_missing', `D01:ours_missing:order:t18c5-${stamp}`, {
    severity: 'CRITICAL', status: 'CLOSED', diffUsdCents: 1000n, createdAt: new Date('2031-05-01T17:00:00Z'), closedAt: new Date('2031-05-01T19:00:00Z'), closedBy: 'e2e', closeReason: 'RESOLVED',
  });
  await mkExcC('c6', 'D01', 'ours_missing', `D01:ours_missing:order:t18c6-${stamp}`, {
    severity: 'NORMAL', status: 'AUTO_CLEARED', diffUsdCents: null, createdAt: new Date('2031-05-02T15:30:00Z'), closedAt: new Date('2031-05-02T16:30:00Z'), closedBy: '系统',
  });
  // 今天关掉的一张(一般,−50)
  await mkExcC('c7', 'D01', 'ours_missing', `D01:ours_missing:order:t18c7-${stamp}`, {
    severity: 'NORMAL', status: 'CLOSED', diffUsdCents: -50n, createdAt: new Date(nowC.getTime() - 60_000), closedAt: nowC, closedBy: 'e2e', closeReason: 'RESOLVED',
  });
  // 确认不追回:法币 sgpay 通道(调节表单位 CNY)一张计入(−1234)、一张单位对不上折不进;都关在区间外,不碰上面的数
  await putSheet({ tenantId: tC.id, channelKey: FK, windowDate: D1, unit: 'CNY', decimals: null, oursMinor: 5_000n, theirsMinor: 5_000n, createdAt: at(1) });
  const unrec = (tag: string, unit: string) => mkExcC(tag, 'D06', 'balance_up', `D06:balance_up:${SGPAY_FIAT_ADAPTER.channel}:2031-04-${tag === 'u1' ? '20' : '21'}`, {
    status: 'CLOSED', closeReason: 'CONFIRMED_UNRECOVERABLE', unrecoveredMinor: 1234n, diffUnit: unit, diffMinor: 1234n,
    createdAt: new Date('2031-04-19T00:00:00Z'), closedAt: new Date('2031-04-20T00:00:00Z'), closedBy: 'e2e',
  });
  await unrec('u1', 'CNY');
  await unrec('u2', 'USD');
  // 数据源(真实写入口 recordSourceAttempt,「此刻」注入):NILE 第三方 10 次成功 8 次(80%)· NILE 同源全成功 ·
  // ARBITRUM 同源 30 小时前最后一次成功 · ARBITRUM 第三方从没尝试过(已开启的链应有的一行)· sgpay 余额查询 10 次成功 9 次(恰好 90%)
  const H = 3_600_000;
  const attempts = async (sourceKey: string, list: [hoursAgo: number, ok: boolean, detail?: string][]) => {
    for (const [h, ok, detail] of [...list].sort((a, b) => b[0] - a[0])) {
      await recordSourceAttempt({ tenantId: tC.id, sourceKey, outcome: ok ? 'ok' : 'error', detail, now: new Date(nowC.getTime() - h * H) });
    }
  };
  await attempts('NILE:THIRD_PARTY', [[100, true], [90, true], [80, false, '早先失败'], [70, true], [60, true], [50, true], [40, true], [30, true], [2, true], [0.2, false, 'TronScan 限流']]);
  await attempts('NILE:SAME_SOURCE', [[48, true], [24, true], [0.5, true]]);
  await attempts('ARBITRUM:SAME_SOURCE', [[40, true], [30, true]]);
  await attempts(`${SGPAY_FIAT_ADAPTER.channel}:balance`, [[110, true], [100, true], [90, true], [80, true], [70, false, '余额接口超时'], [60, true], [50, true], [40, true], [20, true], [1, true]]);
  await prisma.reconRun.create({
    data: {
      tenantId: tC.id, dimension: 'CHAIN:NILE', windowDate: D1, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
      consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, startedAt: at(0), finishedAt: at(1),
      scanPlan: evidenceScanPlanRecord({ mode: 'SELECTED', planned: 50, fullSet: 80, truncated: 10, counts: null },
        { capacity: 40, injected: false, requestsPerAddress: 1, sameSourceBudget: 300, thirdPartyBudget: 100, thirdPartyGapMs: 250 }) as unknown as Prisma.InputJsonValue,
    },
  });
  // 本租户自己配的 TronScan key(真实写入口:加密后存进托管配置)。原文只在本进程内存里,不打印;返回体里不许出现它或它的密文。
  const SENTINEL = `t18-key-${crypto.randomBytes(12).toString('hex')}`;
  await setTronScanApiKey(tC.id, SENTINEL);
  const cipher = ((await prisma.tenant.findUnique({ where: { id: tC.id }, select: { config: true } }))?.config as { custody?: { tronScanApiKey?: string } })?.custody?.tronScanApiKey ?? '';
  check('⑪ 前置:密文已落库且不等于原文(测量工具)', cipher.length > 20 && cipher !== SENTINEL);
  // B 的两行数据源(同键不同内容 + 一个 B 独有的键):C 不许读到
  await recordSourceAttempt({ tenantId: tB.id, sourceKey: 'NILE:THIRD_PARTY', outcome: 'error', detail: 'B 的失败原因', now: nowC });
  await recordSourceAttempt({ tenantId: tB.id, sourceKey: 'bonly:balance', outcome: 'ok', now: nowC });
  const p12 = await phase12(stamp);

  const beforeC = await fingerprint([tC.id]);
  const rC = await overviewApi(opC.token);
  check('⑧ C 的总览接口 200', rC.status === 200 && rC.body.ok === true, `${rC.status} ${rC.body.error ?? ''}`);
  const mC = rC.body.data!.metrics;

  console.log('⑧ 未核平金额');
  const sevOf = (m: Metrics, s: string) => m.unresolved.bySeverity.find((x) => x.severity === s)?.agg;
  check('⑧ 严重档:3 张、绝对值合计 $8.00(一正一负不相抵 —— 净额会是 $2.00)、1 张金额未知',
    j(sevOf(mC, 'CRITICAL')) === j({ count: 3, absUsd: fromMinorUnits(800n, ACCOUNT_CURRENCY), unknownCount: 1 }), j(sevOf(mC, 'CRITICAL')));
  check('⑧ 金额未知不当 0:严重档单独计 1 张(不是 0,也没被并进金额)', sevOf(mC, 'CRITICAL')?.unknownCount === 1 && sevOf(mC, 'CRITICAL')?.absUsd !== fromMinorUnits(200n, ACCOUNT_CURRENCY));
  check('⑧ 一般档 1 张 $1.00;合计 4 张 $9.00、金额未知 1', j(sevOf(mC, 'NORMAL')) === j({ count: 1, absUsd: fromMinorUnits(100n, ACCOUNT_CURRENCY), unknownCount: 0 })
    && j(mC.unresolved.total) === j({ count: 4, absUsd: fromMinorUnits(900n, ACCOUNT_CURRENCY), unknownCount: 1 }), j(mC.unresolved));
  // 测量工具:读库独立算(JS 里取绝对值、跳过空值)
  const dbAgg = (rows: { diffUsdCents: bigint | null }[]) => {
    let abs = 0n; let unknown = 0;
    for (const r of rows) { if (r.diffUsdCents === null) unknown++; else abs += r.diffUsdCents < 0n ? -r.diffUsdCents : r.diffUsdCents; }
    return { count: rows.length, absUsd: fromMinorUnits(abs, ACCOUNT_CURRENCY), unknownCount: unknown };
  };
  const unclosedC = await prisma.reconException.findMany({ where: { tenantId: tC.id, status: { in: ['OPEN', 'CLAIMED', 'PENDING_REVIEW'] } }, select: { diffUsdCents: true, severity: true } });
  check('⑧ 合计 = 读库独立算', j(mC.unresolved.total) === j(dbAgg(unclosedC)), j({ api: mC.unresolved.total, db: dbAgg(unclosedC) }));
  const allC = await prisma.reconException.findMany({ where: { tenantId: tC.id }, select: { diffUsdCents: true, createdAt: true, closedAt: true, status: true } });
  const todayC = localDay(nowC);
  const dbOpenedToday = dbAgg(allC.filter((r) => localDay(r.createdAt) === todayC));
  const dbClosedToday = dbAgg(allC.filter((r) => r.closedAt && ['CLOSED', 'AUTO_CLEARED'].includes(r.status) && localDay(r.closedAt) === todayC));
  check('⑧ 今日新增 / 今日关闭 = 读库按 UTC+8 的今天独立算(今日关闭 1 张 $0.50)',
    mC.today.day === todayC && j(mC.today.opened) === j(dbOpenedToday) && j(mC.today.closed) === j(dbClosedToday) && j(mC.today.closed) === j({ count: 1, absUsd: fromMinorUnits(50n, ACCOUNT_CURRENCY), unknownCount: 0 }),
    j({ api: mC.today, dbOpenedToday, dbClosedToday, todayC }));
  const aSev = rA.body.data!.metrics.unresolved.total;
  const unclosedA = await prisma.reconException.findMany({ where: { tenantId: tA.id, status: { in: ['OPEN', 'CLAIMED', 'PENDING_REVIEW'] } }, select: { diffUsdCents: true } });
  check('⑧ 隔离:A 的未核平只数 A 的单(4 张全是金额未知,C 的金额一分没进来)', j(aSev) === j(dbAgg(unclosedA)) && aSev.count === 4 && aSev.unknownCount === 4, j(aSev));
  const ur = mC.unrecoverable;
  check('⑧ 确认不追回累计:按通道 × 代币单位一行(法币 sgpay · CNY),计入 1 张合计 −1234 最小单位、折不进 1 张;不折美元',
    ur.length === 1 && ur[0].channelKey === FK && ur[0].unit === 'CNY' && ur[0].totalMinor === '-1234' && ur[0].count === 1 && ur[0].excludedCount === 1 && ur[0].totalText.endsWith('CNY'), j(ur));
  check('⑧ A 没有确认不追回的单 → 空(不是一行 0)', rA.body.data!.metrics.unrecoverable.length === 0, j(rA.body.data!.metrics.unrecoverable));

  console.log('⑨ 自动匹配率');
  const am = rA.body.data!.metrics.autoMatch;
  // 测量工具:读库按 (维度, 窗口) 取 finishedAt 最新一行,独立算
  const runsA = await prisma.reconRun.findMany({ where: { tenantId: tA.id, windowDate: { gte: FROM, lte: TO } }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] });
  const seen = new Set<string>(); let mm = 0; let tt = 0;
  for (const r of runsA) {
    const k = `${r.dimension}|${r.windowDate}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (!['D01', 'D02', 'D03', 'D05'].includes(r.dimension.split(':')[0])) continue;
    mm += r.consistentCount; tt += r.consistentCount + r.mismatchCount + r.unresolvableCount + r.pendingCount;
  }
  check('⑨ 按笔数、返回体带口径标记 basis=count', am.basis === 'count', am.basis);
  check('⑨ 一致笔数 / 总笔数 = 读库独立取最新一行算(32 / 38,余额类 D04 不进)', am.matched === mm && am.total === tt && mm === 32 && tt === 38, j({ am, mm, tt }));
  check('⑨ 比例 84.2%(向下取一位)', am.ratePct === 84.2, String(am.ratePct));
  check('⑨ C 一笔都没核过 → 比例为空(不是 0%)', mC.autoMatch.ratePct === null && mC.autoMatch.total === 0, j(mC.autoMatch));

  console.log('⑩ 按租户时区分日');
  const tr = (day: string) => mC.trend.find((x) => x.day === day);
  check('⑩ 趋势与日历同一个区间(5 天,升序)', j(mC.trend.map((x) => x.day)) === j(rC.body.data!.board.days), j(mC.trend.map((x) => x.day)));
  check('⑩ UTC 05-01 17:00 建的单按 UTC+8 落在 05-02(05-01 新增 0 张);05-02 新增 2 张 $10.00、1 张金额未知',
    tr(D1)?.opened.count === 0 && j(tr(D2)?.opened) === j({ count: 2, absUsd: fromMinorUnits(1000n, ACCOUNT_CURRENCY), unknownCount: 1 }), j([tr(D1), tr(D2)]));
  check('⑩ 关闭按关闭时刻分日:05-02 人工关闭 1 张 $10.00;05-03 00:30 自愈 1 张(金额未知)',
    j(tr(D2)?.closed) === j({ count: 1, absUsd: fromMinorUnits(1000n, ACCOUNT_CURRENCY), unknownCount: 0 }) && j(tr(D3)?.closed) === j({ count: 1, absUsd: fromMinorUnits(0n, ACCOUNT_CURRENCY), unknownCount: 1 }), j([tr(D2), tr(D3)]));
  const hd = (s: string) => mC.handling.find((x) => x.severity === s);
  check('⑩ 平均处理时长:严重 1 张 7200 秒;一般区间内没有人工关闭(自愈不算、今天关的不在区间)→ 空',
    j(hd('CRITICAL')) === j({ severity: 'CRITICAL', closedCount: 1, avgSeconds: 7200 }) && j(hd('NORMAL')) === j({ severity: 'NORMAL', closedCount: 0, avgSeconds: null }), j(mC.handling));
  check('⑩ 返回体的租户时区 = 480', rC.body.data!.tzOffsetMin === TZC, String(rC.body.data!.tzOffsetMin));

  console.log('⑪ 数据源');
  const srcC = rC.body.data!.sources;
  const src = (k: string) => srcC.find((x) => x.sourceKey === k);
  const SG = `${SGPAY_FIAT_ADAPTER.channel}:balance`;
  check('⑪ 列出本租户全部数据源:记过的四行 + 已开启链上从没尝试过的一行,一行不多一行不少(B 的读不到)',
    j(srcC.map((x) => x.sourceKey).sort()) === j(['ARBITRUM:SAME_SOURCE', 'ARBITRUM:THIRD_PARTY', 'NILE:SAME_SOURCE', 'NILE:THIRD_PARTY', SG].sort()), j(srcC.map((x) => x.sourceKey)));
  const dbDaily = await prisma.reconSourceDaily.findMany({ where: { tenantId: tC.id, sourceKey: 'NILE:THIRD_PARTY' } });
  const dbAtt = dbDaily.reduce((s, d) => s + d.attempts, 0); const dbOk = dbDaily.reduce((s, d) => s + d.successes, 0);
  check('⑪ 测量工具:库里 NILE 第三方 10 次尝试 8 次成功', dbAtt === 10 && dbOk === 8, `${dbOk}/${dbAtt}`);
  check('⑪ 成功率 80% < 90% → 黄(降级),成功率与库一致,失败原因 = 最近一次的原文(不是 B 的)',
    src('NILE:THIRD_PARTY')?.display === 'degraded' && j(src('NILE:THIRD_PARTY')?.successRate7d) === j({ attempts: dbAtt, successes: dbOk, pct: 80 })
    && src('NILE:THIRD_PARTY')?.failureReason === 'TronScan 限流' && (src('NILE:THIRD_PARTY')?.verdictReason ?? '').includes('90%'), j(src('NILE:THIRD_PARTY')));
  check('⑪ 恰好 90% → 不黄(健康)', src(SG)?.display === 'healthy' && src(SG)?.successRate7d.pct === 90, j(src(SG)));
  check('⑪ 30 小时没成功 → 黄(成功率 100% 也黄)', src('ARBITRUM:SAME_SOURCE')?.display === 'degraded' && src('ARBITRUM:SAME_SOURCE')?.successRate7d.pct === 100
    && (src('ARBITRUM:SAME_SOURCE')?.verdictReason ?? '').includes('小时'), j(src('ARBITRUM:SAME_SOURCE')));
  check('⑪ 从没尝试过 → 未启用(不给绿)、成功率为空', src('ARBITRUM:THIRD_PARTY')?.display === 'not_enabled' && src('ARBITRUM:THIRD_PARTY')?.successRate7d.pct === null, j(src('ARBITRUM:THIRD_PARTY')));
  check('⑪ 全成功且最近成功在 24 小时内 → 健康', src('NILE:SAME_SOURCE')?.display === 'healthy' && src('NILE:SAME_SOURCE')?.failureReason === null, j(src('NILE:SAME_SOURCE')));
  check('⑪ 额度用量只在链上行:NILE 同源 = 扫 40 / 计划 50 / 截掉 10 / 同源预算 300,NILE 第三方取第三方预算 100;sgpay 余额查询没有',
    j(src('NILE:SAME_SOURCE')?.quota) === j({ mode: 'SELECTED', scanned: 40, planned: 50, truncated: 10, capacity: 40, budget: 300 }) && src('NILE:THIRD_PARTY')?.quota?.budget === 100 && src(SG)?.quota === null,
    j([src('NILE:SAME_SOURCE')?.quota, src(SG)?.quota]));
  check('⑪ key 状态:NILE 第三方 = 已配置 · 本站;形状只有三样(配没配 / 来源 / 可选)',
    j(src('NILE:THIRD_PARTY')?.keyStatus) === j({ configured: true, origin: 'tenant', optional: false })
    && srcC.every((x) => x.keyStatus === null || j(Object.keys(x.keyStatus).sort()) === j(['configured', 'optional', 'origin'])), j(srcC.map((x) => x.keyStatus)));
  check('⑪ 同源 TRON 族 key 可选、EVM 同源与法币余额查询不适用', j(src('NILE:SAME_SOURCE')?.keyStatus) === j({ configured: false, origin: null, optional: true })
    && src('ARBITRUM:SAME_SOURCE')?.keyStatus === null && src(SG)?.keyStatus === null);
  check('⑪ 返回体里没有 key 原文', !rC.text.includes(SENTINEL));
  check('⑪ 返回体里也没有它的密文', !rC.text.includes(cipher));
  const rBs = await overviewApi(opB.token);
  const bKeys2 = (rBs.body.data?.sources ?? []).map((x) => x.sourceKey).sort();
  check('⑪ 隔离:B 只读到 B 的两行,同键那一行是 B 自己的失败原因', j(bKeys2) === j(['NILE:THIRD_PARTY', 'bonly:balance']) && rBs.body.data?.sources.find((x) => x.sourceKey === 'NILE:THIRD_PARTY')?.failureReason === 'B 的失败原因', j(bKeys2));
  check('⑪ 隔离:B 的返回体里没有 C 的失败原因 / key', !rBs.text.includes('TronScan 限流') && !rBs.text.includes(SENTINEL));

  console.log('⑫ 托管页与总览同一句');
  const rP = await overviewApi(p12.token);
  const nileThird = rP.body.data?.sources.find((x) => x.sourceKey === 'NILE:THIRD_PARTY');
  const nileCat = p12.catalog.find((c) => c.network === 'NILE');
  check('⑫ 总览第三方行的「最近一轮实际来源」= 托管页同一条链那一句(同一个函数)', !!nileThird && j(nileThird.lastRun) === j(nileCat?.thirdPartyLastRun), j({ overview: nileThird?.lastRun, custody: nileCat?.thirdPartyLastRun }));
  const r403c = await overviewApi(noRecon.token);
  check('⑪ 没有 recon.manage → 403,返回体里没有数据源', r403c.status === 403 && !r403c.text.includes('SAME_SOURCE'), `${r403c.status}`);

  const afterC = await fingerprint([tC.id]);
  check('⑦ C 全程只读:分录 / 余额 / 结论 / 调节表 / 差错单 / 订单行数前后不变', beforeC === afterC, j({ beforeC, afterC }));

  // ── L-209 与收尾 ─────────────────────────────────────────────────────────
  check('L-209 整个进程非本地请求 0 次', externalCalls.length === 0, j(externalCalls));
  console.log('\n收尾:删除夹具数据并回查残留');
  const all = [tA.id, tB.id, tC.id, ...p4Ids, ...p12.ids];
  await purgeTenants(all);
  const leftovers = (await countTenantRows(all)).filter((r) => r.count > 0);
  check('收尾 租户作用域各表零残留', leftovers.length === 0, j(leftovers));
  check('收尾 夹具租户本身已删', (await prisma.tenant.count({ where: { id: { in: all } } })) === 0);
  check('收尾 结论 / 熔断 / 调节表 / 差错单按租户回查为 0',
    (await prisma.reconRun.count({ where: { tenantId: { in: all } } })) === 0
    && (await prisma.reconCircuitBreak.count({ where: { tenantId: { in: all } } })) === 0
    && (await prisma.reconBalanceSheet.count({ where: { tenantId: { in: all } } })) === 0
    && (await prisma.reconException.count({ where: { tenantId: { in: all } } })) === 0);
  check('收尾 数据源健康 / 日计数按租户回查为 0',
    (await prisma.reconSourceHealth.count({ where: { tenantId: { in: all } } })) === 0
    && (await prisma.reconSourceDaily.count({ where: { tenantId: { in: all } } })) === 0);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T18 对账总览 E2E');
