// 加密勾对 T+1 / T+7 复核 · 链重组撤销 · 「核不了」窗口自动重拉 · 服务层 E2E(betting_test 专用)。
// T8c,战役「对账优化」(D-514 · D-523 补充 · D-536 卡外追加三项)。
//
// ── 载体 ──────────────────────────────────────────────────────────────────
// 起两个本地 HTTP 桩(127.0.0.1),**按真实入参返回**(T8b 退回教训:喂错承重入参必须查不到):
//   · TronGrid(同源 + 点查):`/v1/accounts/{地址}/transactions/trc20` 按 **地址(收或付)· 代币合约 ·
//     时间窗** 三个入参过滤;`/wallet/gettransactioninfobyid` 按 **交易哈希** 查、日志按 **事件位** 放;
//     `/wallet/getnowblock` 给链头。桩里每笔链上事实有两个开关:`listed`(这一轮列表接口吐不吐它)
//     与 `onChain`(按哈希点查还在不在)—— 重组 = 两个都关;翻页窗口边界 = 只关 `listed`。
//   · TronScan(第三方):`/token_trc20/transfers` 按 **relatedAddress · 时间窗 · 翻页偏移** 返回。
// 链登记表与 TronScan base URL 在模块加载时读 env,所以先起桩、再 `import()` 业务模块。
// 同源场景显式摘掉主树 `.env` 里真实的第三方 key(不打印,收尾还原),第三方场景用本脚本现造的假 key。
//
// ── 窗口与时刻 ──────────────────────────────────────────────────────────────
// 窗口 W = 今天(UTC,夹具租户时区 0)—— 订单由真实入口 `creditCryptoTransfer` 建,`createdAt` 是此刻,
// 必须落在 W 里。各轮的「此刻」用 `now` 参数推进:S = W 终点 + 1 小时(定时轮)、T1 = S + 1 天、T7 = S + 7 天。
//
// ── 覆盖(任务卡 §2 第 5 条 ①–⑫ + §4「先证明测量工具是对的」+ 卡外追加三项 ⑬–⑮)────────────
//   ⓪ 测量工具:同一窗口 SCHEDULED 与 RECHECK_T1 桩数据完全相同 → 四数相同、复核轮零新建;
//      再只让 T+7 桩少一笔已入账的交易 → 恰好多 1 张 reorg
//   ① 当天「核不了」(节点未追上)→ T+1 桩恢复 → 该窗口最新结论变正常判定、四数正确
//   ② T+1 新发现「链上有我方无」→ 新建单、快照 detectedBy = RECHECK_T1;当天已有的单只 seenCount 递增、不打标
//   ③ 重组:当天一致、已入账的充值 T+7 消失、点查「不存在」→ reorg(D01,严重);点查「存在且相等」→ 一致
//   ④ 旧观测不会掩盖重组:同 ③,库里那笔的旧观测仍在 + 判出了 reorg(两条都断)
//   ⑤ D02:已 CONFIRMED 的提现 T+7 消失 → reorg(D02);点查存在且相等 → 一致
//   ⑥ T+1 遇到同样「消失」→ 仍 theirs_missing,不判 reorg
//   ⑦ D03 等补录:T+1 仍待判;T+7 仍无 SweepRecord → field_diff(D03);期间补上了 → 一致
//   ⑧ 幂等:同窗口同 trigger 跑两次第二次跳过(不重复取数、不增行);SCHEDULED / T1 / T7 各自独立
//   ⑨ 复核轮熔断:熔断记录 trigger = RECHECK_T1;经放行服务函数放行 → 重跑的仍是 RECHECK_T1
//   ⑩ 跨租户隔离(sweep 只扫 onlyTenantIds;未点名的租户零行)
//   ⑪ 不动钱:分录 / 余额 / 订单状态 / 提现状态前后不变
//   ⑫ 漏跑补扫:定时任务停两天,恢复那一轮两个窗口的 RECHECK_T1 都补上
//   ⑬ (D-535 b)TRON 第三方预算在最后一个地址中途用尽 → 该地址不计已扫,判「核不了(覆盖 50%)」
//   ⑭ (D-535 b)TRON 第三方来源健康一轮一个结论:前一个地址失败、最后一个成功 → 健康表仍记失败
//   ⑮ (D-523 补充)勾对轮次的 sourceKind 透传取数层:取数层是第三方 → D01/D02/D03 也是第三方
//   ⑯ 复现的旧单**证据变了**(差错台会整份改写快照)也不打「复核发现」的标 —— ② 那张旧单证据没变、
//      快照根本不会被改写,守不住「只给新建单打标」;本条补的是会改写快照的那条路
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant, purgeTenants, countTenantRows, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

const NILE = 'NILE' as const;
const DAY = 86_400_000;
const HOUR = 3_600_000;

// ── 合法格式的 TRON 地址(base58check,0x41 前缀 + 20 随机字节)────────────────────
// D02/D03 用 `payoutChainCheck.addrKey` 解码地址(校验和不对会当成解析失败),所以不能用占位串。
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
function b58(buf: Buffer): string {
  let n = BigInt(`0x${buf.toString('hex')}`);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = `1${s}`; else break; }
  return s;
}
function tronAddr(): string {
  const payload = Buffer.concat([Buffer.from([0x41]), crypto.randomBytes(20)]);
  return b58(Buffer.concat([payload, sha256(sha256(payload)).subarray(0, 4)]));
}
const mkTx = () => crypto.randomBytes(32).toString('hex');

// ── 桩状态:链上事实 ─────────────────────────────────────────────────────────
interface ChainFact { txid: string; idx: number; from: string; to: string; value: bigint; ts: number; listed: boolean; onChain: boolean }
const chain: ChainFact[] = [];
let headMs = 0;
let tokenForStub: { symbol: string; contract: string; decimals: number } = { symbol: '', contract: '', decimals: 0 };
/** 点查桩收到的哈希(③ 断言「点查拿的是那笔单自己的哈希」)。 */
const pointQueryLog: string[] = [];
/** 列表接口收到的 (地址, 时间窗起点);证明取数按窗口与地址取,不是一把全拿。 */
const listLog: { addr: string; min: number; max: number }[] = [];

function tronRow(f: ChainFact) {
  return {
    // T8h-1:真实 TronGrid 响应**没有 `event_index`**(`verify/t07a/实测记录.md`),桩照真实形状不带。
    transaction_id: f.txid, from: f.from, to: f.to, value: f.value.toString(), block_timestamp: f.ts,
    token_info: { symbol: tokenForStub.symbol, address: tokenForStub.contract, decimals: tokenForStub.decimals, name: tokenForStub.symbol },
    type: 'Transfer',
  };
}

function startTronGridStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        const m = (req.url ?? '').match(/^\/v1\/accounts\/([^/]+)\/transactions\/trc20\?(.*)$/);
        if (!m) { res.statusCode = 404; res.end('{}'); return; }
        const addr = decodeURIComponent(m[1]);
        const qs = new URLSearchParams(m[2]);
        const min = Number(qs.get('min_timestamp')); const max = Number(qs.get('max_timestamp'));
        listLog.push({ addr, min, max });
        if (qs.has('fingerprint')) { res.end(JSON.stringify({ data: [], meta: {} })); return; }
        const rows = chain.filter((f) => f.listed && (f.from === addr || f.to === addr)
          && qs.get('contract_address') === tokenForStub.contract && f.ts >= min && f.ts <= max);
        res.end(JSON.stringify({ data: rows.slice(0, 200).map(tronRow), meta: rows.length > 200 ? { fingerprint: 'p2' } : {} }));
        return;
      }
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        if ((req.url ?? '').startsWith('/wallet/getnowblock')) {
          res.end(JSON.stringify({ block_header: { raw_data: { number: 1, timestamp: headMs } } }));
          return;
        }
        if ((req.url ?? '').startsWith('/wallet/gettransactioninfobyid')) {
          const value = (JSON.parse(body || '{}') as { value?: string }).value ?? '';
          pointQueryLog.push(value);
          const hits = chain.filter((f) => f.onChain && f.txid === value);
          if (hits.length === 0) { res.end('{}'); return; } // 链上查不到:TronGrid 对不存在的交易回空对象
          const log: ({ data: string } | null)[] = [];
          for (const f of hits) { while (log.length < f.idx) log.push(null); log[f.idx] = { data: f.value.toString(16).padStart(64, '0') }; }
          res.end(JSON.stringify({ id: value, log }));
          return;
        }
        res.statusCode = 404; res.end('{}');
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

// ── TronScan 桩(第三方)────────────────────────────────────────────────────
interface ScanRow {
  transaction_id: string; from_address: string; to_address: string; contract_address: string; quant: string;
  block_ts: number; event_type: string; tokenInfo: { tokenAbbr: string; tokenName: string; tokenDecimal: number }; contractRet: string;
}
const scanRows: Record<string, ScanRow[]> = {};
const scanFail500 = new Set<string>();
function startTronScanStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const m = (req.url ?? '').match(/^\/token_trc20\/transfers\?(.*)$/);
      if (!m) { res.statusCode = 404; res.end('{}'); return; }
      const qs = new URLSearchParams(m[1]);
      const addr = qs.get('relatedAddress') ?? '';
      if (scanFail500.has(addr)) { res.statusCode = 500; res.end('{"error":"stub: forced failure"}'); return; }
      const from = Number(qs.get('start_timestamp')); const to = Number(qs.get('end_timestamp'));
      const startIdx = Number(qs.get('start') ?? 0); const limit = Number(qs.get('limit') ?? 50);
      const rows = (scanRows[addr] ?? []).filter((r) => r.block_ts >= from && r.block_ts <= to);
      res.end(JSON.stringify({ token_transfers: rows.slice(startIdx, startIdx + limit) }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

async function main() {
  const grid = await startTronGridStub();
  onCleanup('本地 TronGrid 桩', async () => grid.close());
  const scan = await startTronScanStub();
  onCleanup('本地 TronScan 桩', async () => scan.close());
  process.env.TRONGRID_URL_NILE = grid.url; // 必须在 import 业务模块之前(env 在模块加载时被读)
  process.env.TRONSCAN_API_BASE_NILE = scan.url;

  const { networkConfig } = await import('../src/lib/networks');
  const { runChainEvidenceForTenantNetwork, tronFactKey } = await import('../src/lib/chainEvidence');
  const { runD01ForTenantNetwork, runD02ForTenantNetwork, runD03ReverseForTenantNetwork, runCryptoRecheckRound, runCryptoReconSweep } = await import('../src/lib/cryptoRecon');
  const { decideCircuitBreak } = await import('../src/lib/reconCircuitBreakActions');
  const { dayWindowBounds, dimensionOf, thirdPartySourceKeyOf } = await import('../src/lib/chainEvidenceSpec');
  const { tenantDayStr } = await import('../src/lib/reconEvidenceSpec');
  const { CIRCUIT_BREAKER_THRESHOLD } = await import('../src/lib/cryptoReconSpec');
  const { creditCryptoTransfer } = await import('../src/lib/deposits');
  const { requestWithdrawal, approveWithdrawal, claimQueuedPayouts, markPayoutSent, confirmPayout } = await import('../src/lib/withdrawals');
  const { getOrCreateAccount, postJournal } = await import('../src/lib/ledger');
  const { anchorTokenContract } = await import('../src/lib/sweepVerifySpec');
  const { setTronScanApiKey } = await import('../src/lib/custody');
  const { payoutBaseUnits } = await import('../src/lib/fundsMath');

  // 同源场景不许被主树 `.env` 里的真实第三方 key 改道(`custody.ts` 经 `tenant.ts` 触发 `@next/env`
  // 把 `.env` 装进本进程)。摘掉(不打印),收尾还原。
  const KEY_ENVS = ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY'] as const;
  const saved: Record<string, string | undefined> = {};
  for (const k of KEY_ENVS) { saved[k] = process.env[k]; delete process.env[k]; }
  onCleanup('还原平台第三方 / 节点 key(不打印)', async () => {
    for (const k of KEY_ENVS) { if (saved[k] !== undefined) process.env[k] = saved[k]; else delete process.env[k]; }
  });

  const cfg = networkConfig(NILE);
  const TOKEN = cfg.payoutToken!;
  tokenForStub = { symbol: TOKEN.symbol, contract: TOKEN.contract, decimals: TOKEN.decimals };
  check('前置:Nile 走本地桩', cfg.rpcUrl === grid.url, cfg.rpcUrl);
  check('前置:Nile 有出款代币', !!cfg.payoutToken);
  check('前置:同源场景开跑前平台 TronScan key 已摘掉', process.env.TRONSCAN_API_KEY === undefined);
  if (failed) { process.exitCode = 1; return; }

  const CHAIN_DIM = dimensionOf(NILE);
  const stamp = Date.now().toString(36);
  const W = tenantDayStr(new Date(), 0);
  const { start, end } = dayWindowBounds(W, 0);
  const S = new Date(end.getTime() + HOUR + 1);
  const T1 = new Date(S.getTime() + DAY);
  const T7 = new Date(S.getTime() + 7 * DAY);
  const u = (n: number) => BigInt(n) * 10n ** BigInt(TOKEN.decimals); // n 个代币的最小单位
  let tsSeq = 0;
  const addFact = (p: { from: string; to: string; value: bigint; txid?: string; idx?: number }): ChainFact => {
    const f: ChainFact = { txid: p.txid ?? mkTx(), idx: p.idx ?? 0, from: p.from, to: p.to, value: p.value, ts: start.getTime() + 60_000 * (++tsSeq), listed: true, onChain: true };
    chain.push(f);
    return f;
  };
  // T8h-1:桩不带 `event_index` 后,取数层的事实键是复合键「交易号:币:付:收:额」—— 直接调取数层同一个函数算,不手抄。
  const fk = (f: ChainFact) => tronFactKey({ transaction_id: f.txid, from: f.from, to: f.to, value: f.value.toString() }, TOKEN.symbol);
  const noopAlerts: unknown[] = [];
  const opsAlertFn = async (a: unknown) => { noopAlerts.push(a); };

  const allTenantIds: string[] = [];
  async function mkTenant(tag: string, treasury: string[]) {
    const t = await prisma.tenant.create({
      data: {
        slug: `e2e-t8c-${tag}-${stamp}`, name: `T8c 复核 E2E · ${tag}`, status: 'ACTIVE',
        config: { timezone: 0, custody: { enabled: [NILE], tron: { verified: true }, treasury: { tron: treasury } } },
      },
    });
    trackTenant(t.id);
    allTenantIds.push(t.id);
    return t;
  }
  const reload = (id: string) => prisma.tenant.findUniqueOrThrow({ where: { id } });
  async function mkPlayer(tenantId: string, tag: string, depositAddr: string | null, derivationIndex: number) {
    const user = await prisma.user.create({ data: { tenantId, username: `t8c-${tag}-${stamp}`, passwordHash: 'x'.repeat(60) } });
    if (depositAddr) await prisma.depositAddress.create({ data: { tenantId, userId: user.id, family: 'TRON', address: depositAddr, derivationIndex } });
    return user;
  }
  async function credit(depositAddr: string, f: ChainFact, label: string) {
    const r = await creditCryptoTransfer({ network: NILE, token: TOKEN, txHash: f.txid, logIndex: f.idx, toAddress: depositAddr, baseUnits: f.value, confirmations: cfg.confirmations });
    check(`前置:${label} 已入账`, r.status === 'credited', j(r));
    const order = await prisma.depositOrder.findFirstOrThrow({ where: { txHash: f.txid, logIndex: f.idx } });
    return order;
  }
  const d01Latest = (tenantId: string) => prisma.reconRun.findFirst({ where: { tenantId, dimension: `D01:${NILE}`, windowDate: W }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] });
  const four = (r: { consistentCount: number; mismatchCount: number; unresolvableCount: number; pendingCount: number; expectedCount: number | null; scannedCount: number | null } | null) =>
    r && [r.consistentCount, r.mismatchCount, r.unresolvableCount, r.pendingCount, r.expectedCount, r.scannedCount];
  const snap = (e: { theirsSnapshot: unknown }) => (e.theirsSnapshot ?? {}) as Record<string, unknown>;

  // ══ 夹具 ═══════════════════════════════════════════════════════════════════
  // A:⓪ 测量工具 + ③ + ④
  const DEP_A = tronAddr(); const TREAS_A = tronAddr();
  const tA = await mkTenant('a', [TREAS_A]);
  await mkPlayer(tA.id, 'a', DEP_A, 0);
  const fA1 = addFact({ from: tronAddr(), to: DEP_A, value: u(5) }); // T+7 重组
  const fA2 = addFact({ from: tronAddr(), to: DEP_A, value: u(7) }); // T+7 只是没被列出,点查仍在
  const orderA1 = await credit(DEP_A, fA1, 'A 充值 5');
  const orderA2 = await credit(DEP_A, fA2, 'A 充值 7');

  // C:① 核不了 → T+1 恢复
  const DEP_C = tronAddr(); const TREAS_C = tronAddr();
  const tC = await mkTenant('c', [TREAS_C]);
  await mkPlayer(tC.id, 'c', DEP_C, 0);
  const fC1 = addFact({ from: tronAddr(), to: DEP_C, value: u(4) });
  await credit(DEP_C, fC1, 'C 充值 4');

  // D:② T+1 新发现 + ⑥ T+1 消失仍 theirs_missing
  const DEP_D = tronAddr(); const TREAS_D = tronAddr();
  const tD = await mkTenant('d', [TREAS_D]);
  await mkPlayer(tD.id, 'd', DEP_D, 0);
  const fD1 = addFact({ from: tronAddr(), to: DEP_D, value: u(6) }); // 已入账,T+1 消失
  const orderD1 = await credit(DEP_D, fD1, 'D 充值 6');
  const fD2 = addFact({ from: tronAddr(), to: DEP_D, value: u(3) }); // 链上有、我方无(当天就有)

  // E:⑯ 复现旧单证据变了 —— 我方订单记的金额与链上不符(amount_diff),复核前再改一次我方金额,
  //    差额变了 → 差错台改写这张旧单的快照。订单金额是夹具直接改的(只为造出「证据变了」),不经账本。
  const DEP_E = tronAddr(); const TREAS_E = tronAddr();
  const tE = await mkTenant('e', [TREAS_E]);
  await mkPlayer(tE.id, 'e', DEP_E, 0);
  const fE1 = addFact({ from: tronAddr(), to: DEP_E, value: u(9) });
  const orderE1 = await credit(DEP_E, fE1, 'E 充值 9');

  // F:⑤ D02
  const TREAS_F = tronAddr(); const PAYEE_F = tronAddr();
  const tF = await mkTenant('f', [TREAS_F]);
  const playerF = await mkPlayer(tF.id, 'f', null, 0);
  await prisma.$transaction(async (tx) => {
    const userAcc = await getOrCreateAccount(tx, { tenantId: tF.id, type: 'USER', currency: 'USD', userId: playerF.id });
    const extAcc = await getOrCreateAccount(tx, { tenantId: tF.id, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-crypto-recon-recheck 测试夹具:每次跑都是新租户,给稳定键无意义',
      tenantId: tF.id, type: 'DEPOSIT', metadata: { reason: 'e2e-t8c-fund' },
      postings: [{ account: extAcc, amount: -50_000n }, { account: userAcc, amount: 50_000n }],
    });
  });
  const AMOUNT = 3_000n; const FEE = 100n; const NET = AMOUNT - FEE;
  const NET_BASE = payoutBaseUnits(NET, TOKEN.decimals);
  async function mkConfirmedWithdrawal(txid: string): Promise<string> {
    const row = await requestWithdrawal({
      tenantId: tF.id, userId: playerF.id, usdAmount: AMOUNT, feeCents: FEE, netCents: NET,
      payoutCurrency: TOKEN.symbol, payoutAmount: '29', rate: 1, network: NILE, toAddress: PAYEE_F,
      payoutTokenContract: TOKEN.contract, payoutTokenDecimals: TOKEN.decimals,
    });
    await approveWithdrawal({ transactionId: row.id, tenantId: tF.id, actorLabel: 'e2e', isPlatform: false });
    await claimQueuedPayouts(tF.id, 50);
    await markPayoutSent({ transactionId: row.id, tenantId: tF.id, isPlatform: false, txHash: txid, actorLabel: 'e2e' });
    const conf = await confirmPayout(row.id, `${NILE}:${txid}:0`);
    check(`前置:提现 ${row.id.slice(0, 8)} 已确认`, conf === 'ok', String(conf));
    return row.id;
  }
  const fF1 = addFact({ from: TREAS_F, to: PAYEE_F, value: NET_BASE }); // T+7 重组
  const fF2 = addFact({ from: TREAS_F, to: PAYEE_F, value: NET_BASE }); // T+7 没列出、点查仍在
  const wdF1 = await mkConfirmedWithdrawal(fF1.txid);
  const wdF2 = await mkConfirmedWithdrawal(fF2.txid);

  // G:⑦ D03 等补录
  const DEP_G = tronAddr(); const TREAS_G = tronAddr();
  const tG = await mkTenant('g', [TREAS_G]);
  await mkPlayer(tG.id, 'g', DEP_G, 0);
  const fG1 = addFact({ from: DEP_G, to: TREAS_G, value: u(2) }); // 始终没有归集记录
  const fG2 = addFact({ from: DEP_G, to: TREAS_G, value: u(3) }); // T+1 之后补上归集记录

  // H:⑨ 复核轮熔断
  const DEP_H = tronAddr(); const TREAS_H = tronAddr();
  const tH = await mkTenant('h', [TREAS_H]);
  await mkPlayer(tH.id, 'h', DEP_H, 0);
  const fH0 = addFact({ from: tronAddr(), to: DEP_H, value: u(2) });
  await credit(DEP_H, fH0, 'H 充值 2');

  // B2:⑩ 从不被点名的租户(有地址、有链上事实)
  const TREAS_B2 = tronAddr();
  const tB2 = await mkTenant('b2', [TREAS_B2]);
  addFact({ from: tronAddr(), to: TREAS_B2, value: u(9) });

  // S1:⑧ ⑫ 走调度器真实路径(只有一个国库地址,每轮请求最少)
  const TREAS_S1 = tronAddr();
  const tS1 = await mkTenant('s1', [TREAS_S1]);

  // ── ⑪ 基线:判定之前的钱与状态 ─────────────────────────────────────────────
  const moneyTenants = [tA.id, tC.id, tD.id, tF.id, tG.id, tH.id];
  async function moneySnapshot() {
    const [je, po, accts, orders, wds] = await Promise.all([
      prisma.journalEntry.count({ where: { tenantId: { in: moneyTenants } } }),
      prisma.posting.count({ where: { journalEntry: { tenantId: { in: moneyTenants } } } }),
      prisma.account.findMany({ where: { tenantId: { in: moneyTenants } }, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
      prisma.depositOrder.findMany({ where: { tenantId: { in: moneyTenants } }, select: { id: true, status: true }, orderBy: { id: 'asc' } }),
      prisma.transaction.findMany({ where: { tenantId: { in: moneyTenants }, type: 'WITHDRAWAL' }, select: { id: true, status: true, payoutStatus: true }, orderBy: { id: 'asc' } }),
    ]);
    return j({ je, po, accts, orders, wds });
  }
  const moneyBefore = await moneySnapshot();
  const excBefore = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  check('前置:夹具租户开跑前零差错单', excBefore === 0, String(excBefore));

  // ══ ⓪ 测量工具:SCHEDULED 与 RECHECK_T1 数据相同 → 四数相同、零新建 ══════════════
  headMs = S.getTime();
  const evA0 = await runChainEvidenceForTenantNetwork(await reload(tA.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  check('⓪取数层返回本轮取到的事实键(恰好 A 的两笔)', evA0.status === 'complete' && j([...evA0.seenFactKeys].sort()) === j([fk(fA1), fk(fA2)].sort()), j(evA0));
  const d01A0 = await runD01ForTenantNetwork(await reload(tA.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn });
  const runA0 = await d01Latest(tA.id);
  check('⓪定时轮四数:一致 4(两笔观测 + 两张 D20)、不一致 0', j(four(runA0)) === j([4, 0, 0, 0, 4, 4]), j(four(runA0)));
  check('⓪定时轮零建单', d01A0.builtExceptions === 0, j(d01A0));
  check('⓪同源场景:D01 轮次 sourceKind 透传为 SAME_SOURCE', runA0?.sourceKind === 'SAME_SOURCE', String(runA0?.sourceKind));

  headMs = T1.getTime();
  const rA1 = await runCryptoRecheckRound(await reload(tA.id), NILE, W, 'RECHECK_T1', { now: T1, opsAlertFn });
  const runA1 = await d01Latest(tA.id);
  check('⓪T+1 复核轮的 ReconRun.trigger = RECHECK_T1', runA1?.trigger === 'RECHECK_T1', String(runA1?.trigger));
  check('⓪桩数据相同 → T+1 四数与定时轮完全相同', j(four(runA1)) === j(four(runA0)), `${j(four(runA0))} vs ${j(four(runA1))}`);
  check('⓪复核轮零新建(D01/D02/D03 都是 0)', rA1.results.D01?.builtExceptions === 0 && rA1.results.D02?.builtExceptions === 0 && rA1.results.D03?.builtExceptions === 0, j(rA1.results));
  check('⓪T+1 取数层重新取了一遍(CHAIN 维度多一行 RECHECK_T1)', (await prisma.reconRun.count({ where: { tenantId: tA.id, dimension: CHAIN_DIM, windowDate: W, trigger: 'RECHECK_T1' } })) === 1);

  // ══ ③④ T+7:A1 被重组(列表与点查都没了),A2 只是没被列出(点查仍在、金额相等)════════
  fA1.listed = false; fA1.onChain = false;
  fA2.listed = false;
  const excA_before7 = await prisma.reconException.count({ where: { tenantId: tA.id } });
  headMs = T7.getTime();
  pointQueryLog.length = 0;
  const rA7 = await runCryptoRecheckRound(await reload(tA.id), NILE, W, 'RECHECK_T7', { now: T7, opsAlertFn });
  check('③取数层这一轮没取到 A1、A2(seenFactKeys 为空)', rA7.evidence.status === 'complete' && rA7.evidence.seenFactKeys.length === 0, j(rA7.evidence));
  const excA7 = await prisma.reconException.findMany({ where: { tenantId: tA.id } });
  check('⓪只少一笔已入账交易 → 恰好多 1 张单', excA7.length === excA_before7 + 1, `${excA_before7} → ${excA7.length}`);
  const reorgA = excA7.find((e) => e.kind === 'reorg');
  check('③那张单是 reorg · D01 · 严重 · 挂在 A1 的订单上', !!reorgA && reorgA.dimension === 'D01' && reorgA.severity === 'CRITICAL' && reorgA.orderId === orderA1.id, j(reorgA));
  check('③A2(点查存在且相等)不建单', !excA7.some((e) => e.orderId === orderA2.id), j(excA7.map((e) => [e.kind, e.orderId])));
  check('③点查用的是两笔单各自的哈希', pointQueryLog.includes(fA1.txid) && pointQueryLog.includes(fA2.txid), j(pointQueryLog));
  check('③reorg 单快照标 T+7 复核发现', snap(reorgA ?? { theirsSnapshot: {} }).detectedBy === 'RECHECK_T7' && snap(reorgA ?? { theirsSnapshot: {} }).detectedByLabel === 'T+7 复核发现', j(reorgA?.theirsSnapshot));
  const runA7 = await d01Latest(tA.id);
  check('③该窗口最新结论 = T+7 那一轮(一致 3 · 不一致 1)', runA7?.trigger === 'RECHECK_T7' && j(four(runA7)) === j([3, 1, 0, 0, 4, 4]), j(four(runA7)));
  const oldObsA1 = await prisma.reconObservation.count({ where: { tenantId: tA.id, dimension: CHAIN_DIM, factKey: fk(fA1) } });
  check('④A1 的旧观测仍在库里', oldObsA1 >= 1, String(oldObsA1));
  check('④同时判出了 reorg(旧观测没有掩盖重组)', oldObsA1 >= 1 && !!reorgA, `oldObs=${oldObsA1} reorg=${!!reorgA}`);
  if (reorgA) {
    const audit = await prisma.auditLog.findFirst({ where: { tenantId: tA.id, action: 'recon.exception.opened', targetId: reorgA.id } });
    check('③建单审计的操作人 = 系统(T+7 复核发现)', audit?.actorLabel === '系统(T+7 复核发现)', String(audit?.actorLabel));
  } else {
    check('③建单审计的操作人 = 系统(T+7 复核发现)', false, '没有 reorg 单可查审计');
  }

  // ══ ① 当天核不了(节点未追上)→ T+1 恢复 ══════════════════════════════════
  headMs = end.getTime() - 1; // 链头还没到窗口终点
  const evC0 = await runChainEvidenceForTenantNetwork(await reload(tC.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  check('①当天取数核不了(节点未追上)', evC0.status === 'unresolvable' && (evC0.reason ?? '').includes('节点未追上'), j(evC0));
  await runD01ForTenantNetwork(await reload(tC.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn });
  const runC0 = await d01Latest(tC.id);
  check('①当天 D01 继承核不了', runC0?.unresolvableCount === 1 && runC0.trigger === 'SCHEDULED', j(four(runC0)));
  headMs = T1.getTime();
  const rC1 = await runCryptoRecheckRound(await reload(tC.id), NILE, W, 'RECHECK_T1', { now: T1, opsAlertFn });
  const runC1 = await d01Latest(tC.id);
  check('①T+1 桩恢复 → 取数取全', rC1.evidence.status === 'complete', j(rC1.evidence));
  check('①该窗口最新结论变为 T+1 的正常判定:一致 2 · 不一致 0 · 核不了 0 · 待判 0', runC1?.trigger === 'RECHECK_T1' && j(four(runC1)) === j([2, 0, 0, 0, 2, 2]), j(four(runC1)));

  // ══ ②⑥ T+1:D1 消失(→ theirs_missing,不是 reorg)· D3 迟到索引(→ 新建 ours_missing)══════
  headMs = S.getTime();
  await runChainEvidenceForTenantNetwork(await reload(tD.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  await runD01ForTenantNetwork(await reload(tD.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn });
  const excD0 = await prisma.reconException.findMany({ where: { tenantId: tD.id } });
  const d2Ticket0 = excD0.find((e) => e.kind === 'ours_missing');
  check('②前置:当天已有一张 ours_missing(D2)', excD0.length === 1 && !!d2Ticket0 && d2Ticket0.seenCount === 1, j(excD0.map((e) => [e.kind, e.seenCount])));
  fD1.listed = false; fD1.onChain = false;
  const fD3 = addFact({ from: tronAddr(), to: DEP_D, value: u(8) });
  headMs = T1.getTime();
  await runCryptoRecheckRound(await reload(tD.id), NILE, W, 'RECHECK_T1', { now: T1, opsAlertFn });
  const excD1 = await prisma.reconException.findMany({ where: { tenantId: tD.id } });
  const d3Ticket = excD1.find((e) => e.kind === 'ours_missing' && e.chainRef === fD3.txid);
  check('②T+1 新发现的那笔建了新单,快照 detectedBy = RECHECK_T1', !!d3Ticket && snap(d3Ticket).detectedBy === 'RECHECK_T1' && snap(d3Ticket).detectedByLabel === 'T+1 复核发现', j(d3Ticket?.theirsSnapshot));
  if (d3Ticket) {
    const audit = await prisma.auditLog.findFirst({ where: { tenantId: tD.id, action: 'recon.exception.opened', targetId: d3Ticket.id } });
    check('②新单审计的操作人 = 系统(T+1 复核发现)', audit?.actorLabel === '系统(T+1 复核发现)', String(audit?.actorLabel));
  } else {
    check('②新单审计的操作人 = 系统(T+1 复核发现)', false, '没有新建单可查审计');
  }
  const d2Ticket1 = excD1.find((e) => e.id === d2Ticket0?.id);
  check('②当天已有的单只 seenCount 递增(1 → 2)', d2Ticket1?.seenCount === 2, String(d2Ticket1?.seenCount));
  check('②当天已有的单不打复核发现的标', !!d2Ticket1 && !('detectedBy' in snap(d2Ticket1)), j(d2Ticket1?.theirsSnapshot));
  const d1Ticket = excD1.find((e) => e.orderId === orderD1.id);
  check('⑥T+1 遇到已入账那笔消失 → theirs_missing', d1Ticket?.kind === 'theirs_missing', j(d1Ticket && [d1Ticket.kind, d1Ticket.dimension]));
  check('⑥T+1 不判 reorg', !excD1.some((e) => e.kind === 'reorg'), j(excD1.map((e) => e.kind)));

  // ══ ⑤ D02:已确认的提现 T+7 消失 → reorg(D02)══════════════════════════════
  headMs = S.getTime();
  await runChainEvidenceForTenantNetwork(await reload(tF.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  const d02F0 = await runD02ForTenantNetwork(await reload(tF.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn });
  check('⑤前置:当天两笔提现都对上(零建单)', d02F0.builtExceptions === 0 && d02F0.tally.mismatchCount === 0, j(d02F0));
  fF1.listed = false; fF1.onChain = false;
  fF2.listed = false;
  headMs = T7.getTime();
  await runCryptoRecheckRound(await reload(tF.id), NILE, W, 'RECHECK_T7', { now: T7, opsAlertFn });
  const excF = await prisma.reconException.findMany({ where: { tenantId: tF.id } });
  const reorgF = excF.find((e) => e.kind === 'reorg');
  check('⑤D02:消失的已确认提现 → reorg · D02 · 严重', !!reorgF && reorgF.dimension === 'D02' && reorgF.withdrawalId === wdF1 && reorgF.severity === 'CRITICAL', j(reorgF));
  check('⑤D02:点查存在且相等的那笔不建单', !excF.some((e) => e.withdrawalId === wdF2), j(excF.map((e) => [e.kind, e.withdrawalId])));
  check('⑤D02 reorg 快照标 T+7 复核发现', !!reorgF && snap(reorgF).detectedBy === 'RECHECK_T7', j(reorgF?.theirsSnapshot));
  check('⑤D02 全窗口只多这一张单', excF.length === 1, j(excF.map((e) => e.kind)));

  // ══ ⑦ D03 等补录 ═══════════════════════════════════════════════════════════
  headMs = S.getTime();
  await runChainEvidenceForTenantNetwork(await reload(tG.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  const d03G0 = await runD03ReverseForTenantNetwork(await reload(tG.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn });
  check('⑦定时轮:两笔都等补录(待判 2)', d03G0.tally.pendingCount === 2 && d03G0.builtExceptions === 0, j(d03G0.tally));
  headMs = T1.getTime();
  const rG1 = await runCryptoRecheckRound(await reload(tG.id), NILE, W, 'RECHECK_T1', { now: T1, opsAlertFn });
  check('⑦T+1:仍待判 2、不建 D03 单', rG1.results.D03?.tally.pendingCount === 2 && rG1.results.D03?.builtExceptions === 0, j(rG1.results.D03?.tally));
  await prisma.sweepRecord.create({
    data: { tenantId: tG.id, network: NILE, fromAddress: DEP_G, toAddress: TREAS_G, baseUnits: fG2.value, usdCents: 300n, txHash: fG2.txid, tokenContract: anchorTokenContract(TOKEN.contract, 'TRON') },
  });
  headMs = T7.getTime();
  const rG7 = await runCryptoRecheckRound(await reload(tG.id), NILE, W, 'RECHECK_T7', { now: T7, opsAlertFn });
  const excG = await prisma.reconException.findMany({ where: { tenantId: tG.id, dimension: 'D03' } });
  const fdG = excG.find((e) => e.chainRef === fG1.txid);
  check('⑦T+7 仍无归集记录 → field_diff · D03 · 一般', !!fdG && fdG.kind === 'field_diff' && fdG.severity === 'NORMAL', j(fdG && [fdG.kind, fdG.severity]));
  check('⑦快照写明「归集记录缺失,补录未捕回」+ T+7 复核发现', !!fdG && snap(fdG).detail === '归集记录缺失,补录未捕回' && snap(fdG).detectedBy === 'RECHECK_T7', j(fdG?.theirsSnapshot));
  check('⑦期间补上归集记录的那笔 → 一致(不建单)', !excG.some((e) => e.chainRef === fG2.txid), j(excG.map((e) => e.chainRef)));
  check('⑦T+7 D03 四数:一致 1 · 不一致 1 · 待判 0', rG7.results.D03?.tally.consistentCount === 1 && rG7.results.D03?.tally.mismatchCount === 1 && rG7.results.D03?.tally.pendingCount === 0, j(rG7.results.D03?.tally));

  // ══ ⑨ 复核轮熔断 → 放行后重跑的仍是复核轮 ════════════════════════════════════
  for (let i = 0; i <= CIRCUIT_BREAKER_THRESHOLD; i++) addFact({ from: tronAddr(), to: DEP_H, value: u(1) }); // 101 笔迟到索引
  headMs = T1.getTime();
  const alertsBefore = noopAlerts.length;
  const rH1 = await runCryptoRecheckRound(await reload(tH.id), NILE, W, 'RECHECK_T1', { now: T1, dims: ['D01'], opsAlertFn });
  check('⑨T+1 复核轮熔断', rH1.results.D01?.status === 'circuit_broken', j(rH1.results.D01));
  const cbH = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tH.id, dimension: `D01:${NILE}`, windowDate: W } });
  check('⑨熔断记录的 trigger = RECHECK_T1、候选 101', cbH?.trigger === 'RECHECK_T1' && cbH.candidateCount === CIRCUIT_BREAKER_THRESHOLD + 1 && cbH.status === 'OPEN', j(cbH));
  check('⑨熔断告警恰好一次', noopAlerts.length === alertsBefore + 1, String(noopAlerts.length - alertsBefore));
  check('⑨熔断时零建单', (await prisma.reconException.count({ where: { tenantId: tH.id } })) === 0);
  if (cbH) {
    const dec = await decideCircuitBreak({ tenantId: tH.id, id: cbH.id, action: 'release', actor: 'e2e-t8c', actorLabel: 'e2e-t8c' });
    check('⑨放行后立即判定:逐笔建 101 张', dec.status === 'RELEASED' && dec.judge?.builtExceptions === CIRCUIT_BREAKER_THRESHOLD + 1, j(dec));
  } else {
    check('⑨放行后立即判定:逐笔建 101 张', false, '没有熔断记录可放行');
  }
  const runsH = await prisma.reconRun.findMany({ where: { tenantId: tH.id, dimension: `D01:${NILE}`, windowDate: W }, orderBy: { finishedAt: 'asc' } });
  check('⑨放行重跑的仍是复核轮(D01 两行都是 RECHECK_T1,没有 SCHEDULED / MANUAL)', runsH.length === 2 && runsH.every((r) => r.trigger === 'RECHECK_T1'), j(runsH.map((r) => r.trigger)));
  const chainRunsH = await prisma.reconRun.findMany({ where: { tenantId: tH.id, dimension: CHAIN_DIM, windowDate: W } });
  check('⑨放行时取数层也按 RECHECK_T1 重新取了一遍', chainRunsH.length === 2 && chainRunsH.every((r) => r.trigger === 'RECHECK_T1'), j(chainRunsH.map((r) => r.trigger)));
  const excH = await prisma.reconException.findMany({ where: { tenantId: tH.id } });
  check('⑨放行后建的单都标 T+1 复核发现', excH.length === CIRCUIT_BREAKER_THRESHOLD + 1 && excH.every((e) => snap(e).detectedBy === 'RECHECK_T1'), String(excH.length));

  // ══ ⑯ 复现旧单证据变了:快照被改写,但不打复核发现的标 ════════════════════════════
  await prisma.depositOrder.update({ where: { id: orderE1.id }, data: { receivedBaseUnits: u(10) } });
  headMs = S.getTime();
  await runChainEvidenceForTenantNetwork(await reload(tE.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  await runD01ForTenantNetwork(await reload(tE.id), NILE, W, { trigger: 'SCHEDULED', now: S, opsAlertFn });
  const excE0 = await prisma.reconException.findMany({ where: { tenantId: tE.id } });
  check('⑯前置:定时轮开出一张 amount_diff,差额 1 个币,不带复核发现标', excE0.length === 1 && excE0[0].kind === 'amount_diff' && excE0[0].diffMinor === u(1) && !('detectedBy' in snap(excE0[0])), j(excE0.map((e) => [e.kind, e.diffMinor, e.theirsSnapshot])));
  await prisma.depositOrder.update({ where: { id: orderE1.id }, data: { receivedBaseUnits: u(11) } });
  headMs = T1.getTime();
  await runCryptoRecheckRound(await reload(tE.id), NILE, W, 'RECHECK_T1', { now: T1, opsAlertFn });
  const excE1 = await prisma.reconException.findMany({ where: { tenantId: tE.id } });
  const e1 = excE1.find((e) => e.id === excE0[0]?.id);
  check('⑯T+1 复现的是同一张单,证据变了(差额 1 → 2、seenCount 1 → 2),没有新建', excE1.length === 1 && !!e1 && e1.diffMinor === u(2) && e1.seenCount === 2, j(excE1.map((e) => [e.id === excE0[0]?.id, e.diffMinor, e.seenCount])));
  check('⑯快照被改写了,但不带复核发现的标', !!e1 && snap(e1).txHash === fE1.txid && !('detectedBy' in snap(e1)) && !('detectedByLabel' in snap(e1)), j(e1?.theirsSnapshot));
  const openedAuditsE = await prisma.auditLog.findMany({ where: { tenantId: tE.id, action: 'recon.exception.opened' }, select: { actorLabel: true } });
  check('⑯建单审计仍只有定时轮那一条(操作人不是复核发现)', openedAuditsE.length === 1 && !String(openedAuditsE[0].actorLabel).includes('复核发现'), j(openedAuditsE));

  // ══ ⑧ ⑫ 调度器真实路径(只扫 S1)═══════════════════════════════════════════════
  // 定时任务停了两天:W-2 的 T+1 本该在 W 终点 + 1 小时前一天跑、W-1 的 T+1 本该在 S 跑,都没跑。
  const Wm1 = tenantDayStr(new Date(start.getTime() - DAY + 12 * HOUR), 0);
  const Wm2 = tenantDayStr(new Date(start.getTime() - 2 * DAY + 12 * HOUR), 0);
  headMs = S.getTime() + DAY; // 足够新:回看范围内的窗口都算取全
  const sweep1 = await runCryptoReconSweep(S, { onlyTenantIds: [tS1.id] });
  const t1Of = async (wd: string) => prisma.reconRun.count({ where: { tenantId: tS1.id, dimension: `D01:${NILE}`, windowDate: wd, trigger: 'RECHECK_T1' } });
  check('⑫恢复那一轮:W-1 的 RECHECK_T1 补上了', (await t1Of(Wm1)) === 1, String(await t1Of(Wm1)));
  check('⑫恢复那一轮:W-2 的 RECHECK_T1 也补上了(不是只看前 1 天)', (await t1Of(Wm2)) === 1, String(await t1Of(Wm2)));
  check('⑫调度没有失败项', sweep1.itemErrors === 0 && sweep1.tenantErrors === 0, j({ itemErrors: sweep1.itemErrors, tenantErrors: sweep1.tenantErrors, first: sweep1.firstItemError }));
  check('⑩sweep 只处理了点名的租户', sweep1.entries.every((e) => e.tenantId === tS1.id) && sweep1.entries.length > 0, String(sweep1.entries.length));
  const runsS1a = await prisma.reconRun.count({ where: { tenantId: tS1.id } });
  const sweep2 = await runCryptoReconSweep(S, { onlyTenantIds: [tS1.id] });
  const runsS1b = await prisma.reconRun.count({ where: { tenantId: tS1.id } });
  check('⑧同窗口同 trigger 再跑一次:零新行(没有重新取数、没有重新勾对)', runsS1b === runsS1a, `${runsS1a} → ${runsS1b}`);
  check('⑧第二次的复核条目全是 skipped_idempotent', sweep2.entries.filter((e) => e.trigger).every((e) => e.status === 'skipped_idempotent') && sweep2.entries.some((e) => e.trigger), j(sweep2.entries.slice(0, 3)));
  // 独立性:W-1 已有 RECHECK_T1,定时轮照样跑(幂等键带 trigger)
  await runCryptoReconSweep(new Date(S.getTime() - DAY), { onlyTenantIds: [tS1.id] });
  const byTrig = async (wd: string) => {
    const rows = await prisma.reconRun.findMany({ where: { tenantId: tS1.id, dimension: `D01:${NILE}`, windowDate: wd }, select: { trigger: true } });
    return rows.map((r) => r.trigger).sort();
  };
  check('⑧W-1:已有 RECHECK_T1 不挡定时轮,SCHEDULED 与 RECHECK_T1 各一行', j(await byTrig(Wm1)) === j(['RECHECK_T1', 'SCHEDULED']), j(await byTrig(Wm1)));
  headMs = S.getTime() + 8 * DAY;
  await runCryptoReconSweep(new Date(S.getTime() - DAY + 7 * DAY), { onlyTenantIds: [tS1.id] });
  check('⑧W-1:到 T+7 再加一行 RECHECK_T7,三个轮次各一行', j(await byTrig(Wm1)) === j(['RECHECK_T1', 'RECHECK_T7', 'SCHEDULED']), j(await byTrig(Wm1)));

  // ══ ⑬⑭⑮ 卡外追加:TRON 第三方两处遗留缺陷 · sourceKind 透传 ═══════════════════
  const scanRow = (addr: string, i: number): ScanRow => ({
    transaction_id: mkTx(), from_address: tronAddr(), to_address: addr, contract_address: TOKEN.contract, quant: '1000000',
    block_ts: start.getTime() + 1000 * (i + 1), event_type: 'Transfer',
    tokenInfo: { tokenAbbr: TOKEN.symbol, tokenName: TOKEN.symbol, tokenDecimal: TOKEN.decimals }, contractRet: 'SUCCESS',
  });
  const fakeKey = () => `t8c-fake-${crypto.randomBytes(8).toString('hex')}`; // 本脚本现造的假 key,不打印
  const tpSourceKey = thirdPartySourceKeyOf(NILE);
  headMs = S.getTime();

  // ⑬ 预算 2:TA1 一页翻完(1 次),TA2 有 60 行要两页 —— 第 2 页前预算用尽
  const TA1 = tronAddr(); const TA2 = tronAddr();
  const tP1 = await mkTenant('p1', [TA1, TA2]);
  await setTronScanApiKey(tP1.id, fakeKey());
  scanRows[TA1] = [scanRow(TA1, 0)];
  scanRows[TA2] = Array.from({ length: 60 }, (_, i) => scanRow(TA2, i));
  const evP1 = await runChainEvidenceForTenantNetwork(await reload(tP1.id), NILE, W, { trigger: 'SCHEDULED', now: S, thirdPartyRequestBudget: 2 });
  const evP1Brief = j({ status: evP1.status, reason: evP1.reason, expected: evP1.expected, scanned: evP1.scanned, seen: evP1.seenFactKeys.length });
  check('⑬最后一个地址中途用尽预算 → 不计已扫(1/2)', evP1.scanned === 1 && evP1.expected === 2, evP1Brief);
  check('⑬窗口判「核不了(覆盖 50%)」,不是误判取全', evP1.status === 'unresolvable' && /覆盖 50%/.test(evP1.reason ?? ''), evP1Brief);
  const runP1 = await prisma.reconRun.findFirst({ where: { tenantId: tP1.id, dimension: CHAIN_DIM, windowDate: W } });
  check('⑬结论仍记第三方(预算用尽不回落同源)', runP1?.sourceKind === 'THIRD_PARTY', String(runP1?.sourceKind));
  const hP1 = await prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId: tP1.id, sourceKey: tpSourceKey } } });
  check('⑬来源健康记「部分 · 预算用尽」', hP1?.outcome === 'partial' && hP1.detail === '预算用尽', j(hP1 && [hP1.outcome, hP1.detail]));

  // ⑭ TB1 返回 500(真失败)、TB2(最后一个)正常 —— 健康表仍要记失败
  const TB1 = tronAddr(); const TB2 = tronAddr();
  const tP2 = await mkTenant('p2', [TB1, TB2]);
  await setTronScanApiKey(tP2.id, fakeKey());
  scanFail500.add(TB1);
  scanRows[TB2] = [scanRow(TB2, 0)];
  const evP2 = await runChainEvidenceForTenantNetwork(await reload(tP2.id), NILE, W, { trigger: 'SCHEDULED', now: S });
  const hP2 = await prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId: tP2.id, sourceKey: tpSourceKey } } });
  check('⑭最后一个地址成功也盖不掉前面的失败:健康表 partial、点名 TB1', hP2?.outcome === 'partial' && (hP2.detail ?? '').includes(TB1) && (hP2.detail ?? '').includes('未翻完'), j(hP2 && [hP2.outcome, hP2.detail?.includes(TB1)]));
  const dailyP2 = await prisma.reconSourceDaily.findMany({ where: { tenantId: tP2.id, sourceKey: tpSourceKey } });
  check('⑭一轮只记一次(当天尝试 1 次,不是按地址数 2 次)', dailyP2.length === 1 && dailyP2[0].attempts === 1 && dailyP2[0].successes === 0, j(dailyP2.map((d) => [d.attempts, d.successes])));
  const runP2 = await prisma.reconRun.findFirst({ where: { tenantId: tP2.id, dimension: CHAIN_DIM, windowDate: W } });
  check('⑭真失败照旧回落同源(结论记 SAME_SOURCE)', evP2.status === 'complete' && runP2?.sourceKind === 'SAME_SOURCE', j([evP2.status, runP2?.sourceKind]));

  // ⑮ 取数层是第三方 → 勾对三个维度的 ReconRun 也是第三方
  const TC1 = tronAddr();
  const tP3 = await mkTenant('p3', [TC1]);
  await setTronScanApiKey(tP3.id, fakeKey());
  scanRows[TC1] = [scanRow(TC1, 0)];
  headMs = T1.getTime();
  const rP3 = await runCryptoRecheckRound(await reload(tP3.id), NILE, W, 'RECHECK_T1', { now: T1, opsAlertFn });
  const chainP3 = await prisma.reconRun.findFirst({ where: { tenantId: tP3.id, dimension: CHAIN_DIM, windowDate: W, trigger: 'RECHECK_T1' } });
  check('⑮前置:取数层这一轮来源 = THIRD_PARTY', rP3.evidence.status === 'complete' && chainP3?.sourceKind === 'THIRD_PARTY', j([rP3.evidence.status, chainP3?.sourceKind]));
  const reconRunsP3 = await prisma.reconRun.findMany({ where: { tenantId: tP3.id, windowDate: W, trigger: 'RECHECK_T1', dimension: { in: [`D01:${NILE}`, `D02:${NILE}`, `D03:${NILE}`] } } });
  check('⑮D01 / D02 / D03 三行的 sourceKind 都透传为 THIRD_PARTY', reconRunsP3.length === 3 && reconRunsP3.every((r) => r.sourceKind === 'THIRD_PARTY'), j(reconRunsP3.map((r) => [r.dimension, r.sourceKind])));
  await runD01ForTenantNetwork(await reload(tP3.id), NILE, W, { trigger: 'SCHEDULED', now: T1, opsAlertFn });
  const schedP3 = await prisma.reconRun.findFirst({ where: { tenantId: tP3.id, dimension: `D01:${NILE}`, windowDate: W, trigger: 'SCHEDULED' } });
  check('⑮定时轮 D01 同样透传 THIRD_PARTY(不再写死同源)', schedP3?.sourceKind === 'THIRD_PARTY', String(schedP3?.sourceKind));

  // ══ ⑩ 隔离 · ⑪ 不动钱 ═════════════════════════════════════════════════════════
  const b2Rows = await Promise.all([
    prisma.reconRun.count({ where: { tenantId: tB2.id } }),
    prisma.reconObservation.count({ where: { tenantId: tB2.id } }),
    prisma.reconException.count({ where: { tenantId: tB2.id } }),
  ]);
  check('⑩从未被点名的租户 B2:ReconRun / 观测 / 差错单都是 0', j(b2Rows) === j([0, 0, 0]), j(b2Rows));
  const aObs = await prisma.reconObservation.findMany({ where: { tenantId: tA.id }, select: { factKey: true } });
  const aAllowed = new Set([fk(fA1), fk(fA2)]);
  check('⑩A 名下的观测只有 A 自己地址上的两笔', aObs.length > 0 && aObs.every((o) => aAllowed.has(o.factKey)), j(aObs.map((o) => o.factKey)));
  const moneyAfter = await moneySnapshot();
  check('⑪全程不动钱:分录 / 余额 / 订单状态 / 提现状态前后逐字节相同', moneyAfter === moneyBefore, moneyAfter === moneyBefore ? '' : `before=${moneyBefore.slice(0, 200)} after=${moneyAfter.slice(0, 200)}`);

  // ── 收尾:删夹具并回查零残留 ─────────────────────────────────────────────────
  await purgeTenants(allTenantIds);
  const left = (await countTenantRows(allTenantIds)).filter((r) => r.count > 0);
  const leftTenants = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  console.log(`收尾回查:夹具租户 ${allTenantIds.length} 个,残留表 ${left.length} 张,残留租户 ${leftTenants} 个`);
  check('收尾:夹具租户名下每张表都是 0 行', left.length === 0, j(left));
  check('收尾:夹具租户本身也删干净了', leftTenants === 0, String(leftTenants));

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T8c 复核与重组 E2E');
