// 链上独立取数 · TRON 第三方(TronScan)· 服务层 E2E(战役「对账优化」T7b 第①段,betting_test 专用)。
// PRD:docs/prd/2026-09-22-reconciliation-system.md §2.2.1 · 台账 D-523(本卡口径)。
//
// ── 载体 ──────────────────────────────────────────────────────────────────
// 与 `e2e-chain-evidence-tron.ts` 同一做法:起**两个本地 HTTP 桩**——一个模拟 TronGrid
// (`getnowblock` 给链头、`transactions/trc20` 给同源回落用)、一个模拟 TronScan
// (`token_trc20/transfers`)。链登记表与 `chainEvidenceTronScan.ts` 的 base URL 都在
// **模块加载时**读 env,所以先起桩、再 `import()` 业务模块。走测试网 NILE。
//
// ── 本文件覆盖(对应任务卡 §2 第①段 7. 的 ①-⑨,⑦「页面接口」在配套
//    `e2e-chain-evidence-thirdparty-http.ts` 里,需要单独起服务,见该文件头)────────────
//   ① 测量工具:同一笔转账,同源桩与第三方桩各返回一次 → 观测表只有 1 行、contentHash 相同;
//      再把第三方那笔金额改 1 → 恰好多 1 行;
//   ② 本租户 key > 平台 env > 同源:三种配置各跑一轮,断言 sourceKind 与桩收到的请求
//      (哪个桩被打、用的是哪个 key 的**哈希**,不打印原文);
//   ③ 第三方地址翻页第二页 500(真失败)→ 本轮回落同源,sourceKind = SAME_SOURCE,
//      来源健康表记失败、原因可读;
//   ④ 第三方预算用尽(非真失败)→ 不回落、sourceKind 仍是 THIRD_PARTY,覆盖 < 100%;
//      另一天的轮转窗口扫到不重叠的地址集合;
//   ⑤ 清单外代币 → 写观测且带 outsideTokenList 标记;清单内的不带这个键;
//   ⑥ key 不外泄:让桩返回错误,断言来源健康表的说明、ReconRun 所有文本字段、
//      脚本捕获的 console 输出里都不含 key 原文;
//   ⑧ 跨租户:租户 A 的 key 不会被租户 B 的取数用到(B 的这一轮里第三方桩零请求);
//   ⑨ 不动钱:分录、余额、订单前后不变。
import http from 'node:http';
import crypto from 'node:crypto';
import { AddressInfo } from 'node:net';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const NILE = 'NILE' as const;
const NILE_USDT_CONTRACT = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf'; // networkSpec.ts 登记的 Nile 权威 USDT
const OFFLIST_CONTRACT = 'TFakeOffListTokenXXXXXXXXXXXXXXXXX'.slice(0, 34); // 清单外——不在 NILE 的 tokens 里

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
const sha8 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);

/** 反解:从 `baseISODate` 起找一个 `windowDate`,使它的 `dayIndex % 7 === targetGroup`(tz=0)。 */
function dateForGroup(baseISODate: string, targetGroup: number): string {
  const base = new Date(`${baseISODate}T00:00:00Z`);
  const base0 = base.getTime() + 86_400_000;
  const dayIndex0 = base0 / 86_400_000;
  const delta = (((targetGroup - (dayIndex0 % 7)) % 7) + 7) % 7;
  return new Date(base.getTime() + delta * 86_400_000).toISOString().slice(0, 10);
}

// ── TronGrid 桩(同源,给 headAt + 同源回落用)────────────────────────────────
// 与 `chainEvidence.ts#fetchTronTransfersForAddress` 一致:同源直接把 TronGrid 响应的
// `data[]` 逐行原样塞进 `raw`,真实响应字段集合见「字段对照表.md」§1(含 `token_info` 嵌套
// 与 `type`)。桩必须给出这个完整形状,否则「两源同一笔转账 → 观测表只有 1 行」这条 dedup
// 断言测的其实是「桩造的假数据碰巧不一致」,不是产品代码。
interface TronGridRow {
  transaction_id: string; value: string; from?: string; to?: string; block_timestamp: number;
  token_info?: { symbol: string; address: string; decimals: number; name: string }; type?: string;
}
const gridRows: Record<string, TronGridRow[]> = {};
let headMs = 0;
function startTronGridStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        const m = (req.url ?? '').match(/^\/v1\/accounts\/([^/]+)\/transactions\/trc20\?/);
        if (!m) { res.statusCode = 404; res.end('{}'); return; }
        const addr = decodeURIComponent(m[1]);
        const rows = gridRows[addr] ?? [];
        res.end(JSON.stringify({ data: rows, meta: {} }));
        return;
      }
      req.on('data', () => {});
      req.on('end', () => {
        res.end(JSON.stringify({ block_header: { raw_data: { number: 999_999, timestamp: headMs } } }));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

// ── TronScan 桩(第三方)────────────────────────────────────────────────────
interface TronScanRow {
  transaction_id: string; from_address: string; to_address: string; contract_address: string;
  quant: string; block_ts: number; event_type: string;
  tokenInfo: { tokenAbbr: string; tokenName: string; tokenDecimal: number };
  /** 执行结果(D-528 第①段第二轮,退回项 2)——除⑩失败交易场景外,夹具一律填 'SUCCESS'。 */
  contractRet: string;
}
const scanRows: Record<string, TronScanRow[]> = {};
/** 命中这个地址时直接 500(模拟"真失败":HTTP 错)。 */
let failAddrWith500: string | null = null;
/** 每个请求的地址与收到的 key 头的**哈希前 8 位**(用于②断言"哪个桩收到了哪把 key"与⑥"零泄漏")。
 * ⚠️ 只存哈希,不存原文——哪怕是本脚本自己造的假测试 key,也不许经这张表被 console.log 出来时
 * 带出可辨认的字符串(任务卡 §1 第 7 条:key 原文任何地方都不许出现,含 console)。 */
const scanRequestLog: { addr: string; keyHeaderHash8: string | null }[] = [];
function startTronScanStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const m = (req.url ?? '').match(/^\/token_trc20\/transfers\?(.*)$/);
      if (!m) { res.statusCode = 404; res.end('{}'); return; }
      const qs = new URLSearchParams(m[1]);
      const addr = qs.get('relatedAddress') ?? '';
      const keyHeader = (req.headers['tron-pro-api-key'] as string | undefined) ?? null;
      scanRequestLog.push({ addr, keyHeaderHash8: keyHeader ? sha8(keyHeader) : null });
      if (failAddrWith500 === addr) { res.statusCode = 500; res.end('{"error":"stub: forced failure"}'); return; }
      const rows = scanRows[addr] ?? [];
      res.end(JSON.stringify({ token_transfers: rows }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

async function main() {
  const grid = await startTronGridStub();
  const scan = await startTronScanStub();
  const { onCleanup } = await import('./e2eCleanup');
  onCleanup('本地 TronGrid 桩', async () => grid.close());
  onCleanup('本地 TronScan 桩', async () => scan.close());
  process.env.TRONGRID_URL_NILE = grid.url; // 必须在 import 业务模块之前(env 在模块加载时被读)
  process.env.TRONSCAN_API_BASE_NILE = scan.url;

  const { networkConfig } = await import('../src/lib/networks');
  const { runChainEvidenceForTenantNetwork } = await import('../src/lib/chainEvidence');
  const { dayWindowBounds, FULLY_SYNCED_BUFFER_MS, dimensionOf, thirdPartySourceKeyOf } = await import('../src/lib/chainEvidenceSpec');
  const { setTronScanApiKey } = await import('../src/lib/custody');

  // **重要**(排错实录):`custody.ts` 经 `tenant.ts` import 了 `next/headers`,而这一步
  // 会把 Next 的 `@next/env` 当副作用触发——真实 `.env` 里 PO 已经填好的 `TRONSCAN_API_KEY`
  // 会在这里被自动装进 `process.env`,污染所有"应该没有平台 key"的基线场景(①第1轮、②(c))。
  // **建立干净基线**:记下真实值(不打印),把它从本进程 env 里摘掉;只有②(b)会临时装一个假值。
  const REAL_PLATFORM_TRONSCAN_KEY = process.env.TRONSCAN_API_KEY;
  delete process.env.TRONSCAN_API_KEY;
  onCleanup('还原真实平台 TronScan key(不打印)', async () => {
    if (REAL_PLATFORM_TRONSCAN_KEY !== undefined) process.env.TRONSCAN_API_KEY = REAL_PLATFORM_TRONSCAN_KEY;
    else delete process.env.TRONSCAN_API_KEY;
  });

  const nileCfg = networkConfig(NILE);
  check('前置:Nile 同源走的是本地 TronGrid 桩', nileCfg.rpcUrl === grid.url, nileCfg.rpcUrl);
  check('前置:Nile 只配了一种代币(USDT)', nileCfg.tokens.length === 1 && nileCfg.tokens[0].contract === NILE_USDT_CONTRACT);
  if (failed) { process.exitCode = 1; return; }

  const dim = dimensionOf(NILE);
  const tpSourceKey = thirdPartySourceKeyOf(NILE);
  const slug = `t7b-e2e-${Date.now().toString(36)}`;

  const mkTenant = async (tag: string, extraConfig: Record<string, unknown> = {}) => {
    const t = await prisma.tenant.create({
      data: {
        slug: `${slug}-${tag}`, name: `T7b E2E ${tag}`, status: 'ACTIVE',
        config: { custody: { enabled: [NILE], tron: { verified: true }, ...extraConfig }, timezone: 0 },
      },
    });
    trackTenant(t.id);
    return prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });
  };
  const addAddr = async (tenantId: string, address: string, idx: number) => {
    await prisma.depositAddress.create({ data: { tenantId, userId: `${address}-usr`, family: 'TRON', address, derivationIndex: idx, watchUntil: null } });
  };

  // ════════════════════════════════════════════════════════════════════════
  // ① 测量工具:同一笔转账,同源与第三方各写一次 → 只有 1 行、contentHash 相同;
  //    第三方那笔金额改 1 → 恰好多 1 行。
  // ════════════════════════════════════════════════════════════════════════
  {
    const T1 = await mkTenant('measure');
    const ADDR = `TAddrMeasure${slug}`.slice(0, 34);
    await addAddr(T1.id, ADDR, 0);
    const windowDate = dateForGroup('2026-01-01', 0);
    const { start: s, end: e } = dayWindowBounds(windowDate, 0);
    headMs = e.getTime() + FULLY_SYNCED_BUFFER_MS;

    const TX = `tx-${slug}-measure`;
    const FROM = 'TFromMeasure0000000000000000000000';
    const TO = ADDR;
    const VALUE = '1000000';
    const BLOCK_TS = s.getTime() + 60_000;

    // 第 1 轮:没配第三方 key → 同源 → 写下 TronGrid 形状的观测(完整形状,含
    // `token_info`/`type`——真实 TronGrid 响应两个都有,见字段对照表.md §1;桩若漏了这两个
    // 键,第 2 轮第三方那笔"同一转账"会因为 raw 形状对不上而误判成两笔不同的事实)
    gridRows[ADDR] = [{
      transaction_id: TX, value: VALUE, from: FROM, to: TO, block_timestamp: BLOCK_TS, type: 'Transfer',
      token_info: { symbol: 'USDT', address: NILE_USDT_CONTRACT, decimals: 6, name: 'Tether USD' },
    }];
    const r1 = await runChainEvidenceForTenantNetwork(T1, NILE, windowDate, { trigger: 'MANUAL' });
    check('①第1轮(同源):取全了', r1.status === 'complete', JSON.stringify(r1));
    const obs1 = await prisma.reconObservation.findMany({ where: { tenantId: T1.id, dimension: dim, windowDate } });
    check('①第1轮:观测恰好 1 行', obs1.length === 1, String(obs1.length));
    check('①第1轮:sourceKind = SAME_SOURCE', obs1[0]?.sourceKind === 'SAME_SOURCE');

    // 第 2 轮:配上第三方 key,TronScan 桩返回**同一笔**转账(映射后字段与同源那份逐字段一致)
    await setTronScanApiKey(T1.id, `t7b-measure-key-${slug}`);
    const T1r = await prisma.tenant.findUniqueOrThrow({ where: { id: T1.id } });
    scanRows[ADDR] = [{
      transaction_id: TX, from_address: FROM, to_address: TO, contract_address: NILE_USDT_CONTRACT,
      quant: VALUE, block_ts: BLOCK_TS, event_type: 'Transfer', contractRet: 'SUCCESS',
      tokenInfo: { tokenAbbr: 'USDT', tokenName: 'Tether USD', tokenDecimal: 6 },
    }];
    const r2 = await runChainEvidenceForTenantNetwork(T1r, NILE, windowDate, { trigger: 'MANUAL' });
    check('①第2轮(第三方,同一笔转账):取全了', r2.status === 'complete', JSON.stringify(r2));
    check('①第2轮:sourceKind = THIRD_PARTY', (await prisma.reconRun.findFirst({ where: { tenantId: T1.id, dimension: dim, windowDate }, orderBy: { finishedAt: 'desc' } }))?.sourceKind === 'THIRD_PARTY');
    const obs2 = await prisma.reconObservation.findMany({ where: { tenantId: T1.id, dimension: dim, windowDate } });
    check('①两源同一笔转账 → 观测表仍然只有 1 行(不是写死 true,读的是真实行数)', obs2.length === 1, String(obs2.length));
    check('①两源写出的 contentHash 相同(同一行)', obs2[0]?.id === obs1[0]?.id, `${obs2[0]?.id} vs ${obs1[0]?.id}`);

    // 第 3 轮:把第三方那笔金额改 1 → 恰好多 1 行(不是写死,是真的因为内容变了)
    scanRows[ADDR] = [{ ...scanRows[ADDR][0], quant: String(Number(VALUE) + 1) }];
    const r3 = await runChainEvidenceForTenantNetwork(T1r, NILE, windowDate, { trigger: 'MANUAL' });
    check('①第3轮(第三方,金额改1):取全了', r3.status === 'complete', JSON.stringify(r3));
    const obs3 = await prisma.reconObservation.findMany({ where: { tenantId: T1.id, dimension: dim, windowDate } });
    check('①金额改 1 → 恰好多 1 行(2 行)', obs3.length === 2, String(obs3.length));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ② 本租户 key > 平台 env > 同源:三种配置各跑一轮
  // ════════════════════════════════════════════════════════════════════════
  {
    const ADDR = () => `TAddrPrio${Math.random().toString(36).slice(2, 10)}${slug}`.slice(0, 34);
    const windowDate = dateForGroup('2026-01-01', 0);
    const { end: e } = dayWindowBounds(windowDate, 0);
    headMs = e.getTime() + FULLY_SYNCED_BUFFER_MS;

    // (a) 本租户 key
    const T2a = await mkTenant('prio-tenant');
    const A2a = ADDR();
    await addAddr(T2a.id, A2a, 0);
    const tenantKey = `t7b-tenant-key-${slug}`;
    await setTronScanApiKey(T2a.id, tenantKey);
    const T2aRow = await prisma.tenant.findUniqueOrThrow({ where: { id: T2a.id } });
    scanRows[A2a] = [];
    const beforeLogLen = scanRequestLog.length;
    const ra = await runChainEvidenceForTenantNetwork(T2aRow, NILE, windowDate, { trigger: 'MANUAL' });
    check('②(a)本租户 key:取全了', ra.status === 'complete', JSON.stringify(ra));
    const runA = await prisma.reconRun.findFirst({ where: { tenantId: T2a.id, dimension: dim, windowDate }, orderBy: { finishedAt: 'desc' } });
    check('②(a)sourceKind = THIRD_PARTY', runA?.sourceKind === 'THIRD_PARTY', runA?.sourceKind ?? 'null');
    const hitsA = scanRequestLog.slice(beforeLogLen).filter((r) => r.addr === A2a);
    check('②(a)TronScan 桩确实被打了', hitsA.length > 0, String(hitsA.length));
    check('②(a)用的是本租户 key(哈希前 8 位对上,原文不比较)', hitsA.every((r) => r.keyHeaderHash8 && r.keyHeaderHash8 === sha8(tenantKey)));

    // (b) 没配本租户 key,但平台 env 有(用假值,不是真实 .env 里的值)
    const T2b = await mkTenant('prio-platform');
    const A2b = ADDR();
    await addAddr(T2b.id, A2b, 0);
    const T2bRow = await prisma.tenant.findUniqueOrThrow({ where: { id: T2b.id } });
    const platformKey = `t7b-platform-fake-key-${slug}`;
    process.env.TRONSCAN_API_KEY = platformKey;
    scanRows[A2b] = [];
    const beforeLogLenB = scanRequestLog.length;
    const rb = await runChainEvidenceForTenantNetwork(T2bRow, NILE, windowDate, { trigger: 'MANUAL' });
    delete process.env.TRONSCAN_API_KEY; // 立刻摘掉,不让它污染后续场景(赋值 undefined 会变成字符串 "undefined",必须 delete)
    check('②(b)平台 env key(无本租户 key 时):取全了', rb.status === 'complete', JSON.stringify(rb));
    const runB = await prisma.reconRun.findFirst({ where: { tenantId: T2b.id, dimension: dim, windowDate }, orderBy: { finishedAt: 'desc' } });
    check('②(b)sourceKind = THIRD_PARTY', runB?.sourceKind === 'THIRD_PARTY', runB?.sourceKind ?? 'null');
    const hitsB = scanRequestLog.slice(beforeLogLenB).filter((r) => r.addr === A2b);
    check('②(b)用的是平台 key(哈希前 8 位对上)', hitsB.length > 0 && hitsB.every((r) => r.keyHeaderHash8 && r.keyHeaderHash8 === sha8(platformKey)));

    // (d) 两边都配了 → 本租户 key 赢(证伪 4 补的缺口:此前 (a)/(b) 各自只配了一边,
    //    从没有一轮同时配两边,「反转优先级」这类改动不会被抓到)
    const T2d = await mkTenant('prio-both');
    const A2d = ADDR();
    await addAddr(T2d.id, A2d, 0);
    const tenantKeyD = `t7b-tenant-key-both-${slug}`;
    await setTronScanApiKey(T2d.id, tenantKeyD);
    const T2dRow = await prisma.tenant.findUniqueOrThrow({ where: { id: T2d.id } });
    const platformKeyD = `t7b-platform-fake-key-both-${slug}`;
    process.env.TRONSCAN_API_KEY = platformKeyD;
    scanRows[A2d] = [];
    const beforeLogLenD = scanRequestLog.length;
    const rd = await runChainEvidenceForTenantNetwork(T2dRow, NILE, windowDate, { trigger: 'MANUAL' });
    delete process.env.TRONSCAN_API_KEY;
    check('②(d)两边都配:取全了', rd.status === 'complete', JSON.stringify(rd));
    const hitsD = scanRequestLog.slice(beforeLogLenD).filter((r) => r.addr === A2d);
    check('②(d)两边都配时本租户 key 赢(不是平台 key)', hitsD.length > 0 && hitsD.every((r) => r.keyHeaderHash8 && r.keyHeaderHash8 === sha8(tenantKeyD)));

    // (c) 两边都没有 → 同源,TronScan 桩零请求
    const T2c = await mkTenant('prio-none');
    const A2c = ADDR();
    await addAddr(T2c.id, A2c, 0);
    const T2cRow = await prisma.tenant.findUniqueOrThrow({ where: { id: T2c.id } });
    gridRows[A2c] = [];
    const beforeLogLenC = scanRequestLog.length;
    const rc = await runChainEvidenceForTenantNetwork(T2cRow, NILE, windowDate, { trigger: 'MANUAL' });
    check('②(c)两边都没配:取全了(同源)', rc.status === 'complete', JSON.stringify(rc));
    const runC = await prisma.reconRun.findFirst({ where: { tenantId: T2c.id, dimension: dim, windowDate }, orderBy: { finishedAt: 'desc' } });
    check('②(c)sourceKind = SAME_SOURCE', runC?.sourceKind === 'SAME_SOURCE', runC?.sourceKind ?? 'null');
    const hitsC = scanRequestLog.slice(beforeLogLenC).filter((r) => r.addr === A2c);
    check('②(c)TronScan 桩零请求', hitsC.length === 0, String(hitsC.length));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ③ 第三方真失败(HTTP 500)→ 本轮回落同源,sourceKind = SAME_SOURCE,来源健康表记失败
  // ════════════════════════════════════════════════════════════════════════
  {
    const T3 = await mkTenant('fallback');
    const ADDR = `TAddrFallback${slug}`.slice(0, 34);
    await addAddr(T3.id, ADDR, 0);
    await setTronScanApiKey(T3.id, `t7b-fallback-key-${slug}`);
    const T3Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T3.id } });
    const windowDate = dateForGroup('2026-01-01', 0);
    const { end: e } = dayWindowBounds(windowDate, 0);
    headMs = e.getTime() + FULLY_SYNCED_BUFFER_MS;
    failAddrWith500 = ADDR;
    gridRows[ADDR] = []; // 同源回落时这个地址空转账即可,重点是"回落成功"
    const r = await runChainEvidenceForTenantNetwork(T3Row, NILE, windowDate, { trigger: 'MANUAL' });
    failAddrWith500 = null;
    check('③回落后取全了(同源那一趟空转账也算取全)', r.status === 'complete', JSON.stringify(r));
    const run3 = await prisma.reconRun.findFirst({ where: { tenantId: T3.id, dimension: dim, windowDate }, orderBy: { finishedAt: 'desc' } });
    check('③sourceKind 如实写 SAME_SOURCE(不是第三方那次失败被吞掉)', run3?.sourceKind === 'SAME_SOURCE', run3?.sourceKind ?? 'null');
    const health3 = await prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId: T3.id, sourceKey: tpSourceKey } } });
    check('③第三方来源健康表记了失败', health3?.outcome === 'partial', health3?.outcome);
    check('③失败原因可读(点名地址翻页未完)', !!health3?.detail && health3.detail.includes('未翻完') && health3.detail.includes(ADDR), health3?.detail ?? 'null');
  }

  // ════════════════════════════════════════════════════════════════════════
  // ④ 第三方预算用尽(非真失败)→ 不回落,sourceKind 仍是 THIRD_PARTY,覆盖 < 100%;
  //    另一天的轮转窗口扫到不重叠的地址集合
  // ════════════════════════════════════════════════════════════════════════
  // 拆成两个独立租户,避免「两个地址同落一个轮转组」与「预算约束」这两件事互相纠缠:
  // derivationIndexContinuity 要求 DepositAddress 的 derivationIndex 从 0 起连续,
  // 要让 idx 0 与 idx 7 同落轮转组 0,必须把 0..7 全部占满,徒增复杂度且不必要——
  // 国库地址(`custody.treasury.tron`)结构上「每天都必扫」,天然给「同一天有 2 个待扫地址」
  // 提供预算压力,且不参与 derivationIndex 连续性判定。
  {
    // ── ④a 预算用尽:2 个国库地址天天都要扫,预算只给 1 ──────────────────────
    const TR_A = `TAddrTreasuryA${slug}`.slice(0, 34);
    const TR_B = `TAddrTreasuryB${slug}`.slice(0, 34);
    const T4a = await mkTenant('budget-a', { treasury: { tron: [TR_A, TR_B] } });
    await setTronScanApiKey(T4a.id, `t7b-budget-key-${slug}`);
    const T4aRow = await prisma.tenant.findUniqueOrThrow({ where: { id: T4a.id } });

    const windowDateA = dateForGroup('2026-01-01', 0);
    const { end: eA } = dayWindowBounds(windowDateA, 0);
    headMs = eA.getTime() + FULLY_SYNCED_BUFFER_MS;
    scanRows[TR_A] = []; scanRows[TR_B] = [];
    const r4a = await runChainEvidenceForTenantNetwork(T4aRow, NILE, windowDateA, { trigger: 'MANUAL', thirdPartyRequestBudget: 1 });
    check('④a核不了(预算只够扫 1/2)', r4a.status === 'unresolvable', JSON.stringify(r4a));
    check('④a覆盖率 < 100%', r4a.scanned < r4a.expected, `${r4a.scanned}/${r4a.expected}`);
    check('④a原因带覆盖百分比', !!('reason' in r4a && r4a.reason) && /覆盖 \d+%/.test((r4a as { reason: string }).reason), 'reason' in r4a ? (r4a as { reason: string }).reason : 'n/a');
    const run4a = await prisma.reconRun.findFirst({ where: { tenantId: T4a.id, dimension: dim, windowDate: windowDateA }, orderBy: { finishedAt: 'desc' } });
    check('④a sourceKind 仍是 THIRD_PARTY(预算用尽不回落同源)', run4a?.sourceKind === 'THIRD_PARTY', run4a?.sourceKind ?? 'null');

    // ── ④b 轮转不重叠:7 个连续 idx 的地址,各自只在自己那天到期 ────────────
    const T4b = await mkTenant('budget-b');
    const rotAddrs: string[] = [];
    for (let i = 0; i < 7; i++) {
      const a = `TAddrRot${i}${slug}`.slice(0, 34);
      rotAddrs.push(a);
      await addAddr(T4b.id, a, i);
      scanRows[a] = [];
    }
    await setTronScanApiKey(T4b.id, `t7b-rot-key-${slug}`);
    const T4bRow = await prisma.tenant.findUniqueOrThrow({ where: { id: T4b.id } });

    const windowDateGroup0 = dateForGroup('2026-01-01', 0);
    const { end: e0 } = dayWindowBounds(windowDateGroup0, 0);
    headMs = e0.getTime() + FULLY_SYNCED_BUFFER_MS;
    const beforeLog0 = scanRequestLog.length;
    const r4b0 = await runChainEvidenceForTenantNetwork(T4bRow, NILE, windowDateGroup0, { trigger: 'MANUAL', thirdPartyRequestBudget: 10 });
    check('④b组0窗口:预算充足,取全了', r4b0.status === 'complete', JSON.stringify(r4b0));
    const scannedGroup0 = new Set(scanRequestLog.slice(beforeLog0).map((r) => r.addr));
    check('④b组0只扫到 idx0(轮转到期的那一个)', scannedGroup0.has(rotAddrs[0]) && scannedGroup0.size === 1, JSON.stringify([...scannedGroup0]));

    const windowDateGroup1 = dateForGroup('2026-01-01', 1);
    const { end: e1 } = dayWindowBounds(windowDateGroup1, 0);
    headMs = e1.getTime() + FULLY_SYNCED_BUFFER_MS;
    const beforeLog1 = scanRequestLog.length;
    const r4b1 = await runChainEvidenceForTenantNetwork(T4bRow, NILE, windowDateGroup1, { trigger: 'MANUAL', thirdPartyRequestBudget: 10 });
    check('④b组1窗口:预算充足,取全了', r4b1.status === 'complete', JSON.stringify(r4b1));
    const scannedGroup1 = new Set(scanRequestLog.slice(beforeLog1).map((r) => r.addr));
    check('④b组1只扫到 idx1(轮转到期的那一个)', scannedGroup1.has(rotAddrs[1]) && scannedGroup1.size === 1, JSON.stringify([...scannedGroup1]));
    const overlap = [...scannedGroup1].filter((a) => scannedGroup0.has(a));
    check('④b两轮请求的地址集合不重叠', overlap.length === 0, JSON.stringify(overlap));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑤ 清单外代币 → 写观测且带 outsideTokenList 标记;清单内的不带这个键
  // ════════════════════════════════════════════════════════════════════════
  {
    const T5 = await mkTenant('offlist');
    const ADDR = `TAddrOfflist${slug}`.slice(0, 34);
    await addAddr(T5.id, ADDR, 0);
    await setTronScanApiKey(T5.id, `t7b-offlist-key-${slug}`);
    const T5Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T5.id } });
    const windowDate = dateForGroup('2026-01-01', 0);
    const { start: s, end: e } = dayWindowBounds(windowDate, 0);
    headMs = e.getTime() + FULLY_SYNCED_BUFFER_MS;
    scanRows[ADDR] = [
      {
        transaction_id: `tx5-listed-${slug}`, from_address: 'F5', to_address: ADDR, contract_address: NILE_USDT_CONTRACT,
        quant: '1000000', block_ts: s.getTime() + 1000, event_type: 'Transfer', contractRet: 'SUCCESS',
        tokenInfo: { tokenAbbr: 'USDT', tokenName: 'Tether USD', tokenDecimal: 6 },
      },
      {
        transaction_id: `tx5-offlist-${slug}`, from_address: 'F5', to_address: ADDR, contract_address: OFFLIST_CONTRACT,
        quant: '2000000', block_ts: s.getTime() + 2000, event_type: 'Transfer', contractRet: 'SUCCESS',
        tokenInfo: { tokenAbbr: 'FAKE', tokenName: 'Fake Off-list Token', tokenDecimal: 6 },
      },
    ];
    const r5 = await runChainEvidenceForTenantNetwork(T5Row, NILE, windowDate, { trigger: 'MANUAL' });
    check('⑤取全了', r5.status === 'complete', JSON.stringify(r5));
    const obsListed = await prisma.reconObservation.findFirst({ where: { tenantId: T5.id, dimension: dim, factKey: { contains: `tx5-listed-${slug}` } } });
    const obsOfflist = await prisma.reconObservation.findFirst({ where: { tenantId: T5.id, dimension: dim, factKey: { contains: `tx5-offlist-${slug}` } } });
    check('⑤清单内代币的观测写了', !!obsListed);
    check('⑤清单内代币的 raw 不带 outsideTokenList 键', obsListed ? !('outsideTokenList' in (obsListed.raw as object)) : false, JSON.stringify(obsListed?.raw));
    check('⑤清单外代币的观测也写了(不是被丢弃)', !!obsOfflist);
    check('⑤清单外代币的 raw 带 outsideTokenList: true', (obsOfflist?.raw as { outsideTokenList?: boolean } | undefined)?.outsideTokenList === true, JSON.stringify(obsOfflist?.raw));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑥ key 不外泄:让桩返回错误,断言来源健康表 / ReconRun 文本字段 / console 输出都不含 key 原文
  // ════════════════════════════════════════════════════════════════════════
  {
    const T6 = await mkTenant('noleak');
    const ADDR = `TAddrNoleak${slug}`.slice(0, 34);
    await addAddr(T6.id, ADDR, 0);
    const leakKey = `t7b-noleak-SECRET-${slug}`;
    await setTronScanApiKey(T6.id, leakKey);
    const T6Row = await prisma.tenant.findUniqueOrThrow({ where: { id: T6.id } });
    const windowDate = dateForGroup('2026-01-01', 0);
    const { end: e } = dayWindowBounds(windowDate, 0);
    headMs = e.getTime() + FULLY_SYNCED_BUFFER_MS;
    failAddrWith500 = ADDR;
    gridRows[ADDR] = [];
    const consoleBuf: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => { consoleBuf.push(args.map(String).join(' ')); origLog(...args); };
    await runChainEvidenceForTenantNetwork(T6Row, NILE, windowDate, { trigger: 'MANUAL' });
    console.log = origLog;
    failAddrWith500 = null;

    const health6 = await prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId: T6.id, sourceKey: tpSourceKey } } });
    const run6 = await prisma.reconRun.findFirst({ where: { tenantId: T6.id, dimension: dim, windowDate }, orderBy: { finishedAt: 'desc' } });
    const runTextFields = [run6?.unresolvableReason ?? '', run6?.error ?? ''].join('|');
    check('⑥来源健康表说明不含 key 原文', !(health6?.detail ?? '').includes(leakKey), health6?.detail ?? '');
    check('⑥ReconRun 文本字段不含 key 原文', !runTextFields.includes(leakKey), runTextFields);
    check('⑥脚本捕获的 console 输出不含 key 原文', !consoleBuf.some((l) => l.includes(leakKey)));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑧ 跨租户:租户 A 的 key 不会被租户 B 的取数用到
  // ════════════════════════════════════════════════════════════════════════
  {
    const TA = await mkTenant('cross-a');
    const TB = await mkTenant('cross-b');
    const ADDR_A = `TAddrCrossA${slug}`.slice(0, 34);
    const ADDR_B = `TAddrCrossB${slug}`.slice(0, 34);
    await addAddr(TA.id, ADDR_A, 0);
    await addAddr(TB.id, ADDR_B, 0);
    const keyA = `t7b-cross-a-key-${slug}`;
    await setTronScanApiKey(TA.id, keyA);
    // B 不配 key
    const TARow = await prisma.tenant.findUniqueOrThrow({ where: { id: TA.id } });
    const TBRow = await prisma.tenant.findUniqueOrThrow({ where: { id: TB.id } });
    const windowDate = dateForGroup('2026-01-01', 0);
    const { end: e } = dayWindowBounds(windowDate, 0);
    headMs = e.getTime() + FULLY_SYNCED_BUFFER_MS;
    scanRows[ADDR_A] = [];
    gridRows[ADDR_B] = [];

    const beforeLog = scanRequestLog.length;
    await runChainEvidenceForTenantNetwork(TARow, NILE, windowDate, { trigger: 'MANUAL' });
    const rB = await runChainEvidenceForTenantNetwork(TBRow, NILE, windowDate, { trigger: 'MANUAL' });
    const afterA = scanRequestLog.slice(beforeLog).filter((r) => r.addr === ADDR_A);
    const afterB = scanRequestLog.slice(beforeLog).filter((r) => r.addr === ADDR_B);
    check('⑧A 的取数确实打了 TronScan(用了 A 自己的 key)', afterA.length > 0 && afterA.every((r) => r.keyHeaderHash8 && r.keyHeaderHash8 === sha8(keyA)));
    check('⑧B 没配 key → B 的这一轮里 TronScan 桩零请求(A 的 key 没有被 B 用到)', afterB.length === 0, String(afterB.length));
    const runB8 = await prisma.reconRun.findFirst({ where: { tenantId: TB.id, dimension: dim, windowDate }, orderBy: { finishedAt: 'desc' } });
    check('⑧B 这一轮 sourceKind = SAME_SOURCE', runB8?.sourceKind === 'SAME_SOURCE', runB8?.sourceKind ?? 'null');
    check('⑧B 的调用正常完成', rB.status === 'complete', JSON.stringify(rB));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑨ 不动钱:分录、余额、订单前后不变(全部夹具租户合计)
  // ════════════════════════════════════════════════════════════════════════
  {
    const allTenants = await prisma.tenant.findMany({ where: { slug: { startsWith: slug } }, select: { id: true } });
    const ids = allTenants.map((t) => t.id);
    const [postingCount, journalCount, orderCount] = await Promise.all([
      prisma.posting.count({ where: { journalEntry: { tenantId: { in: ids } } } }),
      prisma.journalEntry.count({ where: { tenantId: { in: ids } } }),
      prisma.depositOrder.count({ where: { tenantId: { in: ids } } }),
    ]);
    check('⑨全程没有任何分录(第三方取数从不 postJournal)', postingCount === 0 && journalCount === 0, `postings=${postingCount} journals=${journalCount}`);
    check('⑨全程没有建任何充值订单', orderCount === 0, String(orderCount));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑩ 执行结果过滤(D-528 第①段第二轮,退回项 2):
  //   (a) 桩返回一笔失败交易(混在一笔成功交易旁边)→ 失败那笔不写观测,成功那笔照常写,
  //       整体仍「取全了」(字段本身存在,只是不是 SUCCESS,不算"取不到")。
  //   (b) 桩返回一行缺 contractRet 字段的交易 → 整个地址判「翻页未完」,本轮核不了
  //       (不许默认当成功悄悄收下)。
  // ════════════════════════════════════════════════════════════════════════
  {
    // (a) 一笔成功 + 一笔失败(REVERT)
    const T10a = await mkTenant('exec-filter-a');
    const ADDR_A = `TAddrExecA${slug}`.slice(0, 34);
    await addAddr(T10a.id, ADDR_A, 0);
    await setTronScanApiKey(T10a.id, `t7b-exec-a-key-${slug}`);
    const T10aRow = await prisma.tenant.findUniqueOrThrow({ where: { id: T10a.id } });
    const windowDateA = dateForGroup('2026-01-01', 0);
    const { start: sA, end: eA } = dayWindowBounds(windowDateA, 0);
    headMs = eA.getTime() + FULLY_SYNCED_BUFFER_MS;
    const TX_OK = `tx10a-ok-${slug}`;
    const TX_FAIL = `tx10a-fail-${slug}`;
    scanRows[ADDR_A] = [
      {
        transaction_id: TX_OK, from_address: 'F10a', to_address: ADDR_A, contract_address: NILE_USDT_CONTRACT,
        quant: '1000000', block_ts: sA.getTime() + 1000, event_type: 'Transfer', contractRet: 'SUCCESS',
        tokenInfo: { tokenAbbr: 'USDT', tokenName: 'Tether USD', tokenDecimal: 6 },
      },
      {
        transaction_id: TX_FAIL, from_address: 'F10a', to_address: ADDR_A, contract_address: NILE_USDT_CONTRACT,
        quant: '9000000', block_ts: sA.getTime() + 2000, event_type: 'Transfer', contractRet: 'REVERT',
        tokenInfo: { tokenAbbr: 'USDT', tokenName: 'Tether USD', tokenDecimal: 6 },
      },
    ];
    const r10a = await runChainEvidenceForTenantNetwork(T10aRow, NILE, windowDateA, { trigger: 'MANUAL' });
    check('⑩(a)取全了(失败交易不算取不到)', r10a.status === 'complete', JSON.stringify(r10a));
    const obsOk = await prisma.reconObservation.findFirst({ where: { tenantId: T10a.id, dimension: dim, factKey: { contains: TX_OK } } });
    const obsFail = await prisma.reconObservation.findFirst({ where: { tenantId: T10a.id, dimension: dim, factKey: { contains: TX_FAIL } } });
    check('⑩(a)成功那笔写了观测', !!obsOk);
    check('⑩(a)失败(REVERT)那笔没有写观测', !obsFail);

    // (b) 一行缺 contractRet 字段——该地址在 TronScan 侧判「翻页未完」(与既有"缺 tokenInfo
    //    子字段"同一处理路径,见 `chainEvidenceTronScan.ts`),按③已验证过的规则,「真失败」
    //    会让本轮回落同源重判;这里断言的是**不默认当成功**这件事本身:这一笔缺字段的观测
    //    在任何 sourceKind 下都没有被写下过(没有被凭空编一个 contractRet 收进来),第三方
    //    来源健康表如实记了这个地址翻页未完,回落之后的结论如实改记 SAME_SOURCE——不是被
    //    悄悄吞掉、也不是被当成"这行数据没问题"直接判「取全了(THIRD_PARTY)」。
    const T10b = await mkTenant('exec-filter-b');
    const ADDR_B = `TAddrExecB${slug}`.slice(0, 34);
    await addAddr(T10b.id, ADDR_B, 0);
    await setTronScanApiKey(T10b.id, `t7b-exec-b-key-${slug}`);
    const T10bRow = await prisma.tenant.findUniqueOrThrow({ where: { id: T10b.id } });
    const windowDateB = dateForGroup('2026-01-01', 0);
    const { start: sB, end: eB } = dayWindowBounds(windowDateB, 0);
    headMs = eB.getTime() + FULLY_SYNCED_BUFFER_MS;
    gridRows[ADDR_B] = []; // 回落同源那一趟空转账即可,重点不是同源查到什么,是第三方那笔没被冒认成功
    const rowMissingField = {
      transaction_id: `tx10b-missing-${slug}`, from_address: 'F10b', to_address: ADDR_B, contract_address: NILE_USDT_CONTRACT,
      quant: '1000000', block_ts: sB.getTime() + 1000, event_type: 'Transfer',
      tokenInfo: { tokenAbbr: 'USDT', tokenName: 'Tether USD', tokenDecimal: 6 },
    } as unknown as TronScanRow; // 刻意不带 contractRet——模拟 TronScan 响应缺这个字段的情形
    delete (rowMissingField as { contractRet?: string }).contractRet;
    scanRows[ADDR_B] = [rowMissingField];
    const r10b = await runChainEvidenceForTenantNetwork(T10bRow, NILE, windowDateB, { trigger: 'MANUAL' });
    check('⑩(b)真失败会回落同源(与③同一规则),回落后取全了', r10b.status === 'complete', JSON.stringify(r10b));
    const run10b = await prisma.reconRun.findFirst({ where: { tenantId: T10b.id, dimension: dim, windowDate: windowDateB }, orderBy: { finishedAt: 'desc' } });
    check('⑩(b)结论如实改记 SAME_SOURCE(不是第三方那次失败被吞掉)', run10b?.sourceKind === 'SAME_SOURCE', run10b?.sourceKind ?? 'null');
    const health10b = await prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId: T10b.id, sourceKey: tpSourceKey } } });
    check('⑩(b)第三方来源健康表记了这个地址翻页未完(缺执行结果字段)', !!health10b?.detail && health10b.detail.includes('未翻完') && health10b.detail.includes(ADDR_B), health10b?.detail ?? 'null');
    const obsMissing = await prisma.reconObservation.findFirst({ where: { tenantId: T10b.id, dimension: dim, factKey: { contains: `tx10b-missing-${slug}` } } });
    check('⑩(b)缺字段那笔在任何 sourceKind 下都没有被当成功悄悄收下', !obsMissing);
  }

  console.log(`TronScan 桩共收到 ${scanRequestLog.length} 次请求`);
  if (failed) process.exitCode = 1;
}

runE2E(main, '链上独立取数 · TRON 第三方(TronScan)');
