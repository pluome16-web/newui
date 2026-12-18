// 链上独立取数 · EVM 第三方(Etherscan V2)· 服务层 E2E(战役「对账优化」T7b 第②段,betting_test 专用)。
// PRD:docs/prd/2026-09-22-reconciliation-system.md §2.2.1 · 台账 D-523(本卡口径)。
// 字段对照与实测:docs/campaigns/2026-09-02-对账优化/verify/t7b/字段对照表.md 第②段。
//
// ── 载体 ──────────────────────────────────────────────────────────────────
// 与 `e2e-chain-evidence-evm.ts`(同源)、`e2e-chain-evidence-thirdparty.ts`(TRON 第三方)同一做法:
// 起**两个本地 HTTP 桩**——一个 EVM JSON-RPC 桩(同源:链头、块时间、`eth_getLogs`),一个 Etherscan V2
// 桩(`module=logs&action=getLogs`)。两个桩**读同一份转账数据集**、**按真实入参过滤后返回**
// (链 id、块闭区间、topic0、收/付方向的地址 topic、`offset` 条数上限),不看入参一律返回的桩测不出东西
// (T8b 被退回的原因)。Etherscan 桩按真实响应的形状返回——包括把 `logIndex = 0` 编成 `"0x"` 这个实测怪癖。
// 链登记表在**模块加载时**读 env,所以先起桩、再 `import()` 业务模块。走测试网 ARBITRUM_SEPOLIA。
// 桩的块时钟:1 小时一块(一天 24 块,算术可人工核对;被测代码只按块时间戳二分,不关心块间隔)。
//
// ── 覆盖(任务卡 §2 第②段 4:①–⑨ 同第①段,另加撞上限对半切、确认数不足、chainid 对应)──────
//   ① 测量工具:同一笔转账,同源先写、第三方再写 → 观测表仍 1 行、同一行;第三方那笔金额改 1 → 恰好 2 行
//   ② 本租户 key > 平台 env > 同源:四种配置(只租户 / 只平台 / 两边都有 / 都没有)
//   ③ 第三方 HTTP 500 → 本轮回落同源,sourceKind = SAME_SOURCE,来源健康表记失败、原因可读
//   ④ 预算用尽不回落(覆盖 < 100%,sourceKind 仍是第三方);轮转:两天的请求地址集合不重叠
//   ⑤ 清单外代币写观测且带 outsideTokenList;清单内的不带;清单外的 ERC-721(4 个 topic)不收
//   ⑥ key 不外泄:对方错误回显了 apikey → 来源健康表 / ReconRun 文本 / console 都不含 key 原文
//   ⑦ 页面接口在 `e2e-chain-evidence-thirdparty-http.ts`(要起服务)
//   ⑧ 跨租户:A 的 key 不会被 B 用到
//   ⑨ 不动钱:无分录、无充值订单
//   ⑩ 撞条数上限(1000)→ 按块对半切后取全,切出来的区间首尾相接、不重块;单块仍撞 → 第三方失败、回落
//      同源(同源也坏 → 核不了,不许截断当取全了);对方返回区间外的块(过滤没生效)→ 失败回落
//   ⑪ 确认数不足 → 核不了(第三方结论,不回落)
//   ⑫ chainid 与网络对应:本脚本全部 Etherscan 请求的 chainid = 421614;桩对别的 chainid 返回空
//   ⑬ 调度器真实路径:`runChainEvidenceSweep`(传 onlyTenantIds)对配了 key 的租户走第三方
import http from 'node:http';
import crypto from 'node:crypto';
import { AddressInfo } from 'node:net';
import { ethers } from 'ethers';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
const sha8 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);

const ARB_SEPOLIA = 'ARBITRUM_SEPOLIA' as const;
const ARB_SEPOLIA_CHAIN_ID = 421614;
const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');
const BLOCK_INTERVAL_SEC = 3600;
const hex = (n: number | bigint) => '0x' + BigInt(n).toString(16);
const pad = (addr: string) => '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const randAddr = () => ethers.Wallet.createRandom().address;
const randHash = () => '0x' + crypto.randomBytes(32).toString('hex');

function dateForGroup(baseISODate: string, targetGroup: number): string {
  const base = new Date(`${baseISODate}T00:00:00Z`);
  const base0 = base.getTime() + 86_400_000;
  const dayIndex0 = base0 / 86_400_000;
  const delta = (((targetGroup - (dayIndex0 % 7)) % 7) + 7) % 7;
  return new Date(base.getTime() + delta * 86_400_000).toISOString().slice(0, 10);
}

// ── 共用的链上数据集(两个桩都从这里按入参过滤)─────────────────────────────────
interface Row {
  chainId: number; contract: string; from: string; to: string; value: bigint; blockNumber: number;
  txHash: string; logIndex: number;
  /** ERC-721 的 Transfer:第 4 个 topic 是 tokenId(清单外 NFT 场景用)。 */
  tokenIdTopic?: string;
}
const ROWS: Row[] = [];
let HEAD = 0;

const topicsOf = (r: Row) => (r.tokenIdTopic ? [TRANSFER_TOPIC, pad(r.from), pad(r.to), r.tokenIdTopic] : [TRANSFER_TOPIC, pad(r.from), pad(r.to)]);
const dataOf = (r: Row) => (r.tokenIdTopic ? '0x' : '0x' + r.value.toString(16).padStart(64, '0'));

// ── 同源桩:EVM JSON-RPC ─────────────────────────────────────────────────────
let rpcAlwaysFailGetLogs = false;
function matchesTopics(logTopics: string[], filterTopics: (string | string[] | null | undefined)[]): boolean {
  for (let i = 0; i < filterTopics.length; i++) {
    const want = filterTopics[i];
    if (want === null || want === undefined) continue;
    const wants = (Array.isArray(want) ? want : [want]).map((w) => w.toLowerCase());
    if (!wants.includes((logTopics[i] ?? '').toLowerCase())) return false;
  }
  return true;
}
async function handleRpc(r: { method: string; params?: unknown[] }): Promise<unknown> {
  const p = (r.params ?? []) as unknown[];
  switch (r.method) {
    case 'eth_chainId': return hex(ARB_SEPOLIA_CHAIN_ID);
    case 'eth_blockNumber': return hex(HEAD);
    case 'eth_getBlockByNumber': {
      const n = Number(BigInt(p[0] as string));
      return { number: hex(n), timestamp: hex(n * BLOCK_INTERVAL_SEC), hash: '0x' + n.toString(16).padStart(64, '0') };
    }
    case 'eth_getLogs': {
      if (rpcAlwaysFailGetLogs) throw new Error('stub: getLogs down (permanent)');
      const f = p[0] as { fromBlock: string; toBlock: string; topics: (string | string[] | null)[]; address: string | string[] };
      const from = Number(BigInt(f.fromBlock));
      const to = Number(BigInt(f.toBlock));
      const addrSet = new Set((Array.isArray(f.address) ? f.address : [f.address]).map((a) => a.toLowerCase()));
      return ROWS
        .filter((row) => row.chainId === ARB_SEPOLIA_CHAIN_ID && addrSet.has(row.contract.toLowerCase())
          && row.blockNumber >= from && row.blockNumber <= to && matchesTopics(topicsOf(row), f.topics))
        .map((row) => ({
          address: row.contract, topics: topicsOf(row), data: dataOf(row),
          blockNumber: hex(row.blockNumber), blockHash: '0x' + row.blockNumber.toString(16).padStart(64, '0'),
          transactionHash: row.txHash, transactionIndex: '0x0', logIndex: hex(row.logIndex), removed: false,
        }));
    }
    default: throw new Error(`桩不认识 ${r.method}`);
  }
}
function startRpcStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', async () => {
        const parsed = JSON.parse(body) as { method: string; params?: unknown[]; id: unknown } | { method: string; params?: unknown[]; id: unknown }[];
        const one = async (r: { method: string; params?: unknown[]; id: unknown }) => {
          try { return { jsonrpc: '2.0', id: r.id, result: await handleRpc(r) }; }
          catch (e) { return { jsonrpc: '2.0', id: r.id, error: { code: -32000, message: (e as Error).message } }; }
        };
        const out = Array.isArray(parsed) ? await Promise.all(parsed.map(one)) : await one(parsed);
        res.end(JSON.stringify(out));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

// ── 第三方桩:Etherscan V2 `logs/getLogs` ──────────────────────────────────────
/**
 * 每个请求只记**key 的哈希前 8 位**与入参里的非敏感字段(任务卡 §1 第 7 条 + D-528 退回项 3:
 * 哪怕是本脚本自造的假 key,也不许以原文形式进入任何可能被打印的结构)。
 */
interface EsReq { chainid: string; fromBlock: number; toBlock: number; dir: 'in' | 'out' | '?'; addrTopic: string; keyHash8: string | null }
const esLog: EsReq[] = [];
/** 命中这个地址的 topic 时直接 HTTP 500(真失败)。 */
let esFail500Topic: string | null = null;
/** 命中这个地址的 topic 时返回对方错误、并在错误文本里回显 apikey(⑥ 不外泄)。 */
let esEchoKeyErrorTopic: string | null = null;
/** 命中这个地址的 topic 时无视地址过滤、返回别人的行(⑩ 过滤没生效)。 */
let esIgnoreAddressTopic: string | null = null;

function startEtherscanStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const u = new URL(req.url ?? '/', 'http://stub');
      const q = u.searchParams;
      const apikey = q.get('apikey');
      const dir: EsReq['dir'] = q.get('topic2') ? 'in' : q.get('topic1') ? 'out' : '?';
      const addrTopic = (q.get('topic2') ?? q.get('topic1') ?? '').toLowerCase();
      const fromBlock = Number(q.get('fromBlock'));
      const toBlock = Number(q.get('toBlock'));
      esLog.push({ chainid: q.get('chainid') ?? '', fromBlock, toBlock, dir, addrTopic, keyHash8: apikey ? sha8(apikey) : null });
      if (q.get('module') !== 'logs' || q.get('action') !== 'getLogs' || q.get('page') !== '1') {
        res.end(JSON.stringify({ status: '0', message: 'NOTOK', result: 'stub: 只实现了 logs/getLogs 第 1 页' })); return;
      }
      if (esFail500Topic && addrTopic === esFail500Topic) { res.statusCode = 500; res.end('{"error":"stub: forced failure"}'); return; }
      if (esEchoKeyErrorTopic && addrTopic === esEchoKeyErrorTopic) {
        // 前面垫一段长说明:让 key 落在常见截断长度附近——先截断后脱敏的写法会漏掉被切开的那半截
        res.end(JSON.stringify({ status: '0', message: 'NOTOK', result: `Invalid API Key (#err2)|${'x'.repeat(100)}|apikey=${apikey}|${apikey}` })); return;
      }
      const offset = Number(q.get('offset') ?? '1000');
      const chainId = Number(q.get('chainid'));
      const topic0 = (q.get('topic0') ?? '').toLowerCase();
      const ignoreAddr = !!esIgnoreAddressTopic && addrTopic === esIgnoreAddressTopic;
      const matched = ROWS
        .filter((r) => r.chainId === chainId && r.blockNumber >= fromBlock && r.blockNumber <= toBlock
          && topicsOf(r)[0].toLowerCase() === topic0
          && (ignoreAddr || (dir === 'in' ? pad(r.to) === addrTopic : dir === 'out' ? pad(r.from) === addrTopic : false)))
        .sort((x, y) => x.blockNumber - y.blockNumber || x.logIndex - y.logIndex);
      if (matched.length === 0) { res.end(JSON.stringify({ status: '0', message: 'No records found', result: [] })); return; }
      const page = matched.slice(0, offset); // 真实对方:超过 offset 的只给前 offset 条(撞上限)
      res.end(JSON.stringify({
        status: '1', message: 'OK',
        result: page.map((r) => ({
          address: r.contract.toLowerCase(), topics: topicsOf(r), data: dataOf(r),
          blockNumber: hex(r.blockNumber), blockHash: '0x' + r.blockNumber.toString(16).padStart(64, '0'),
          timeStamp: hex(r.blockNumber * BLOCK_INTERVAL_SEC), gasPrice: '0x1', gasUsed: '0x1',
          // 实测怪癖:logIndex = 0 编成 "0x"(字段对照表第②段「坑 1」)
          logIndex: r.logIndex === 0 ? '0x' : hex(r.logIndex),
          transactionHash: r.txHash, transactionIndex: '0x',
        })),
      }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

async function main() {
  const rpc = await startRpcStub();
  const es = await startEtherscanStub();
  const { onCleanup } = await import('./e2eCleanup');
  onCleanup('本地 EVM JSON-RPC 桩', async () => rpc.close());
  onCleanup('本地 Etherscan 桩', async () => es.close());
  process.env.RPC_URL_ARBSEPOLIA = rpc.url; // 必须在 import 业务模块之前(链登记表在模块加载时读 env)
  process.env.ETHERSCAN_API_BASE = es.url;

  const { networkConfig } = await import('../src/lib/networks');
  const { runEvmChainEvidenceForTenantNetwork } = await import('../src/lib/chainEvidenceEvm');
  const { runChainEvidenceSweep } = await import('../src/lib/chainEvidence');
  const { dayWindowBounds, dimensionOf, thirdPartySourceKeyOf } = await import('../src/lib/chainEvidenceSpec');
  const { setEtherscanApiKey } = await import('../src/lib/custody');

  // `custody.ts` 经 `tenant.ts` 间接触发 Next 的 `@next/env`,会把真实 `.env` 里 PO 填的
  // `ETHERSCAN_API_KEY` 装进本进程(第①段排错实录)。**建立干净基线**:记下(不打印)、摘掉,收尾还原。
  const REAL_PLATFORM_ETHERSCAN_KEY = process.env.ETHERSCAN_API_KEY;
  delete process.env.ETHERSCAN_API_KEY;
  onCleanup('还原真实平台 Etherscan key(不打印)', async () => {
    if (REAL_PLATFORM_ETHERSCAN_KEY !== undefined) process.env.ETHERSCAN_API_KEY = REAL_PLATFORM_ETHERSCAN_KEY;
    else delete process.env.ETHERSCAN_API_KEY;
  });

  const cfg = networkConfig(ARB_SEPOLIA);
  check('前置:Arbitrum Sepolia 同源走的是本地 JSON-RPC 桩', cfg.rpcUrl === rpc.url, cfg.rpcUrl);
  check('前置:Arbitrum Sepolia 只配了一种代币', cfg.tokens.length === 1, String(cfg.tokens.length));
  check('前置:确认数是 3(networkSpec 登记值)', cfg.confirmations === 3, String(cfg.confirmations));
  if (failed) { process.exitCode = 1; return; }
  const CONTRACT = cfg.tokens[0].contract;
  const SYMBOL = cfg.tokens[0].symbol;
  const dim = dimensionOf(ARB_SEPOLIA);
  const tpSourceKey = thirdPartySourceKeyOf(ARB_SEPOLIA);
  const slug = `t7b2-e2e-${Date.now().toString(36)}`;

  function windowBlocks(windowDate: string) {
    const { start, end } = dayWindowBounds(windowDate, 0);
    const windowStartBlock = Math.ceil(Math.floor(start.getTime() / 1000) / BLOCK_INTERVAL_SEC);
    const windowEndBlock = Math.ceil(Math.floor(end.getTime() / 1000) / BLOCK_INTERVAL_SEC) - 1;
    return { windowStartBlock, windowEndBlock };
  }
  const mkTenant = async (tag: string, extraCustody: Record<string, unknown> = {}) => {
    const t = await prisma.tenant.create({
      data: {
        slug: `${slug}-${tag}`, name: `T7b2 E2E ${tag}`, status: 'ACTIVE',
        config: { custody: { enabled: [ARB_SEPOLIA], evm: { verified: true }, ...extraCustody }, timezone: 0 },
      },
    });
    trackTenant(t.id);
    return t;
  };
  const addAddr = async (tenantId: string, address: string, idx: number) => {
    await prisma.depositAddress.create({ data: { tenantId, userId: `${address}-usr`, family: 'EVM', address, derivationIndex: idx, watchUntil: null } });
  };
  const reload = (id: string) => prisma.tenant.findUniqueOrThrow({ where: { id } });
  const lastRun = (tenantId: string, windowDate: string) => prisma.reconRun.findFirst({ where: { tenantId, dimension: dim, windowDate }, orderBy: { finishedAt: 'desc' } });
  const health = (tenantId: string) => prisma.reconSourceHealth.findUnique({ where: { tenantId_sourceKey: { tenantId, sourceKey: tpSourceKey } } });

  // ════════════════════════════════════════════════════════════════════════
  // ① 测量工具:同一笔转账两源各写一次 → 1 行同一行;第三方金额改 1 → 恰好 2 行
  // ════════════════════════════════════════════════════════════════════════
  {
    const T = await mkTenant('measure');
    const ADDR = randAddr();
    await addAddr(T.id, ADDR, 0);
    const windowDate = dateForGroup('2026-01-01', 0);
    const { windowStartBlock: ws, windowEndBlock: we } = windowBlocks(windowDate);
    HEAD = we + 10;
    const TX = randHash();
    const row: Row = { chainId: ARB_SEPOLIA_CHAIN_ID, contract: CONTRACT, from: randAddr(), to: ADDR, value: 1_000_000n, blockNumber: ws + 3, txHash: TX, logIndex: 0 };
    ROWS.push(row);

    const r1 = await runEvmChainEvidenceForTenantNetwork(await reload(T.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL' });
    check('①第1轮(没配 key → 同源):取全了', r1.status === 'complete', JSON.stringify(r1));
    const obs1 = await prisma.reconObservation.findMany({ where: { tenantId: T.id, dimension: dim, windowDate } });
    check('①第1轮:观测恰好 1 行,sourceKind = SAME_SOURCE', obs1.length === 1 && obs1[0].sourceKind === 'SAME_SOURCE', `${obs1.length} ${obs1[0]?.sourceKind}`);
    check('①第1轮:factKey = 交易哈希:0', obs1[0]?.factKey === `${TX}:0`, obs1[0]?.factKey);

    await setEtherscanApiKey(T.id, `t7b2-measure-key-${slug}`);
    const before = esLog.length;
    const r2 = await runEvmChainEvidenceForTenantNetwork(await reload(T.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL' });
    check('①第2轮(第三方,同一笔转账):取全了', r2.status === 'complete', JSON.stringify(r2));
    check('①第2轮:Etherscan 桩确实被打了(不是又走了同源)', esLog.length > before, String(esLog.length - before));
    check('①第2轮:ReconRun.sourceKind = THIRD_PARTY', (await lastRun(T.id, windowDate))?.sourceKind === 'THIRD_PARTY');
    const obs2 = await prisma.reconObservation.findMany({ where: { tenantId: T.id, dimension: dim, windowDate } });
    check('①两源同一笔转账 → 观测表仍然只有 1 行(读真实行数,不是写死)', obs2.length === 1, String(obs2.length));
    check('①两源写出的是同一行(id 与 contentHash 都相同)', obs2[0]?.id === obs1[0]?.id && obs2[0]?.contentHash === obs1[0]?.contentHash, `${obs2[0]?.contentHash} vs ${obs1[0]?.contentHash}`);

    row.value = 1_000_001n; // 只动数据集——同源这一轮不跑,只有第三方会读到新值
    const r3 = await runEvmChainEvidenceForTenantNetwork(await reload(T.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL' });
    check('①第3轮(第三方,金额改 1):取全了', r3.status === 'complete', JSON.stringify(r3));
    const obs3 = await prisma.reconObservation.findMany({ where: { tenantId: T.id, dimension: dim, windowDate }, orderBy: { observedAt: 'asc' } });
    check('①金额改 1 → 恰好多 1 行(2 行)', obs3.length === 2, String(obs3.length));
    check('①新多的那一行是第三方写的、金额是新值', obs3[1]?.sourceKind === 'THIRD_PARTY' && (obs3[1]?.raw as { value?: string }).value === '1000001', JSON.stringify(obs3[1]?.raw));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ② 优先级:本租户 key > 平台 env > 同源
  // ════════════════════════════════════════════════════════════════════════
  {
    const windowDate = dateForGroup('2026-01-01', 0);
    const { windowEndBlock: we } = windowBlocks(windowDate);
    HEAD = we + 10;
    const runOne = async (tag: string, tenantKey: string | null, platformKey: string | null) => {
      const T = await mkTenant(`prio-${tag}`);
      const A = randAddr();
      await addAddr(T.id, A, 0);
      if (tenantKey) await setEtherscanApiKey(T.id, tenantKey);
      if (platformKey) process.env.ETHERSCAN_API_KEY = platformKey;
      const before = esLog.length;
      const r = await runEvmChainEvidenceForTenantNetwork(await reload(T.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL' });
      delete process.env.ETHERSCAN_API_KEY; // 立刻摘掉(赋 undefined 会变成字符串 "undefined")
      const hits = esLog.slice(before).filter((x) => x.addrTopic === pad(A));
      return { r, hits, run: await lastRun(T.id, windowDate) };
    };
    const kT = `t7b2-tenant-key-${slug}`;
    const a = await runOne('tenant', kT, null);
    check('②(a)只配本租户 key:取全了、sourceKind = THIRD_PARTY', a.r.status === 'complete' && a.run?.sourceKind === 'THIRD_PARTY', `${a.r.status} ${a.run?.sourceKind}`);
    check('②(a)桩收到的是本租户 key(哈希前 8 位)', a.hits.length > 0 && a.hits.every((x) => x.keyHash8 === sha8(kT)), JSON.stringify(a.hits.map((x) => x.keyHash8)));
    const kP = `t7b2-platform-fake-key-${slug}`;
    const b = await runOne('platform', null, kP);
    check('②(b)只配平台 env:sourceKind = THIRD_PARTY', b.run?.sourceKind === 'THIRD_PARTY', b.run?.sourceKind ?? 'null');
    check('②(b)桩收到的是平台 key', b.hits.length > 0 && b.hits.every((x) => x.keyHash8 === sha8(kP)));
    const kT2 = `t7b2-tenant-key-both-${slug}`;
    const kP2 = `t7b2-platform-fake-key-both-${slug}`;
    const d = await runOne('both', kT2, kP2);
    check('②(d)两边都配:本租户 key 赢(不是平台 key)', d.hits.length > 0 && d.hits.every((x) => x.keyHash8 === sha8(kT2)), JSON.stringify(d.hits.map((x) => x.keyHash8)));
    const c = await runOne('none', null, null);
    check('②(c)两边都没有:同源、Etherscan 桩零请求', c.run?.sourceKind === 'SAME_SOURCE' && c.hits.length === 0 && c.r.status === 'complete', `${c.run?.sourceKind} hits=${c.hits.length}`);
  }

  // ════════════════════════════════════════════════════════════════════════
  // ③ 第三方真失败(HTTP 500)→ 回落同源,sourceKind 如实写同源,来源健康表记失败
  // ════════════════════════════════════════════════════════════════════════
  {
    const T = await mkTenant('fallback');
    const A = randAddr();
    await addAddr(T.id, A, 0);
    await setEtherscanApiKey(T.id, `t7b2-fallback-key-${slug}`);
    const windowDate = dateForGroup('2026-01-01', 0);
    const { windowStartBlock: ws, windowEndBlock: we } = windowBlocks(windowDate);
    HEAD = we + 10;
    const TX = randHash();
    ROWS.push({ chainId: ARB_SEPOLIA_CHAIN_ID, contract: CONTRACT, from: randAddr(), to: A, value: 5_000_000n, blockNumber: ws + 1, txHash: TX, logIndex: 4 });
    esFail500Topic = pad(A);
    const r = await runEvmChainEvidenceForTenantNetwork(await reload(T.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL' });
    esFail500Topic = null;
    check('③回落同源后取全了', r.status === 'complete', JSON.stringify(r));
    check('③sourceKind 如实写 SAME_SOURCE', (await lastRun(T.id, windowDate))?.sourceKind === 'SAME_SOURCE');
    const h = await health(T.id);
    check('③第三方来源健康表记了失败', h?.outcome === 'partial', h?.outcome ?? 'null');
    check('③失败原因可读(点名地址、HTTP 500、未翻完)', !!h?.detail && h.detail.includes(A) && h.detail.includes('HTTP 500') && h.detail.includes('未翻完'), h?.detail ?? 'null');
    const obs = await prisma.reconObservation.findMany({ where: { tenantId: T.id, dimension: dim, windowDate } });
    check('③那笔转账由同源补上(1 行,SAME_SOURCE)', obs.length === 1 && obs[0].sourceKind === 'SAME_SOURCE' && obs[0].factKey === `${TX}:4`, JSON.stringify(obs.map((o) => [o.sourceKind, o.factKey])));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ④ 预算用尽不回落;轮转两天不重叠
  // ════════════════════════════════════════════════════════════════════════
  {
    const TR_A = randAddr(); const TR_B = randAddr();
    const T = await mkTenant('budget', { treasury: { evm: [TR_A, TR_B] } });
    await setEtherscanApiKey(T.id, `t7b2-budget-key-${slug}`);
    const windowDate = dateForGroup('2026-01-01', 0);
    const { windowEndBlock: we } = windowBlocks(windowDate);
    HEAD = we + 10;
    // 一个地址收、付两向各一次请求 = 2;预算给 3 → 第一个地址扫完,第二个地址只打了"收"就用尽
    const r = await runEvmChainEvidenceForTenantNetwork(await reload(T.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL', thirdPartyRequestBudget: 3 });
    check('④预算用尽:核不了', r.status === 'unresolvable', JSON.stringify(r));
    check('④覆盖 1/2(中途用尽的那个地址不算扫到)', r.scanned === 1 && r.expected === 2, `${r.scanned}/${r.expected}`);
    check('④原因带覆盖百分比', /覆盖 50%/.test(r.reason ?? ''), r.reason ?? '');
    check('④sourceKind 仍是 THIRD_PARTY(预算用尽不回落同源)', (await lastRun(T.id, windowDate))?.sourceKind === 'THIRD_PARTY');
    const h = await health(T.id);
    check('④来源健康表如实记「预算用尽」', h?.outcome === 'partial' && h.detail === '预算用尽', `${h?.outcome} ${h?.detail}`);

    const TR = await mkTenant('rotation');
    await setEtherscanApiKey(TR.id, `t7b2-rot-key-${slug}`);
    const rot: string[] = [];
    for (let i = 0; i < 7; i++) { const a = randAddr(); rot.push(a); await addAddr(TR.id, a, i); }
    const scannedOn = async (group: number) => {
      const wd = dateForGroup('2026-01-01', group);
      HEAD = windowBlocks(wd).windowEndBlock + 10;
      const before = esLog.length;
      const rr = await runEvmChainEvidenceForTenantNetwork(await reload(TR.id), ARB_SEPOLIA, wd, { trigger: 'MANUAL', thirdPartyRequestBudget: 50 });
      return { rr, topics: new Set(esLog.slice(before).map((x) => x.addrTopic)) };
    };
    const g0 = await scannedOn(0);
    const g1 = await scannedOn(1);
    check('④轮转组 0 那天只扫 idx0', g0.rr.status === 'complete' && g0.topics.size === 1 && g0.topics.has(pad(rot[0])), JSON.stringify([...g0.topics]));
    check('④轮转组 1 那天只扫 idx1', g1.rr.status === 'complete' && g1.topics.size === 1 && g1.topics.has(pad(rot[1])), JSON.stringify([...g1.topics]));
    check('④两轮请求的地址集合不重叠', [...g1.topics].every((t) => !g0.topics.has(t)));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑤ 清单外代币:写观测、带 outsideTokenList;清单内不带;清单外 ERC-721 不收
  // ════════════════════════════════════════════════════════════════════════
  {
    const T = await mkTenant('offlist');
    const A = randAddr();
    await addAddr(T.id, A, 0);
    await setEtherscanApiKey(T.id, `t7b2-offlist-key-${slug}`);
    const windowDate = dateForGroup('2026-01-01', 0);
    const { windowStartBlock: ws, windowEndBlock: we } = windowBlocks(windowDate);
    HEAD = we + 10;
    const OFF = randAddr(); const NFT = randAddr();
    const txL = randHash(); const txO = randHash(); const txN = randHash();
    ROWS.push(
      { chainId: ARB_SEPOLIA_CHAIN_ID, contract: CONTRACT, from: randAddr(), to: A, value: 7n, blockNumber: ws + 2, txHash: txL, logIndex: 1 },
      { chainId: ARB_SEPOLIA_CHAIN_ID, contract: OFF, from: randAddr(), to: A, value: 8n, blockNumber: ws + 2, txHash: txO, logIndex: 2 },
      { chainId: ARB_SEPOLIA_CHAIN_ID, contract: NFT, from: randAddr(), to: A, value: 0n, blockNumber: ws + 2, txHash: txN, logIndex: 3, tokenIdTopic: pad('0x' + '9'.repeat(40)) },
    );
    const r = await runEvmChainEvidenceForTenantNetwork(await reload(T.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL' });
    check('⑤取全了', r.status === 'complete', JSON.stringify(r));
    const oL = await prisma.reconObservation.findFirst({ where: { tenantId: T.id, dimension: dim, factKey: `${txL}:1` } });
    const oO = await prisma.reconObservation.findFirst({ where: { tenantId: T.id, dimension: dim, factKey: `${txO}:2` } });
    const oN = await prisma.reconObservation.findFirst({ where: { tenantId: T.id, dimension: dim, factKey: `${txN}:3` } });
    check('⑤清单内代币写了,且 raw 不带 outsideTokenList 键、token = 配置里的符号', !!oL && !('outsideTokenList' in (oL.raw as object)) && (oL.raw as { token?: string }).token === SYMBOL, JSON.stringify(oL?.raw));
    check('⑤清单外代币也写了、带 outsideTokenList: true、token = 合约地址', (oO?.raw as { outsideTokenList?: boolean } | undefined)?.outsideTokenList === true && (oO?.raw as { token?: string }).token === ethers.getAddress(OFF), JSON.stringify(oO?.raw));
    check('⑤清单外的 ERC-721 Transfer(4 个 topic)不当代币转账收', !oN);
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑥ key 不外泄:对方错误回显了 apikey
  // ════════════════════════════════════════════════════════════════════════
  {
    const T = await mkTenant('noleak');
    const A = randAddr();
    await addAddr(T.id, A, 0);
    const leakKey = `t7b2-noleak-SECRET-${slug}`;
    await setEtherscanApiKey(T.id, leakKey);
    const windowDate = dateForGroup('2026-01-01', 0);
    HEAD = windowBlocks(windowDate).windowEndBlock + 10;
    esEchoKeyErrorTopic = pad(A);
    const buf: string[] = [];
    const origLog = console.log; const origErr = console.error; const origWarn = console.warn;
    const cap = (...args: unknown[]) => { buf.push(args.map(String).join(' ')); };
    console.log = (...a: unknown[]) => { cap(...a); origLog(...a); };
    console.error = (...a: unknown[]) => { cap(...a); origErr(...a); };
    console.warn = (...a: unknown[]) => { cap(...a); origWarn(...a); };
    const r = await runEvmChainEvidenceForTenantNetwork(await reload(T.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL' });
    console.log = origLog; console.error = origErr; console.warn = origWarn;
    esEchoKeyErrorTopic = null;
    const h = await health(T.id);
    const run = await lastRun(T.id, windowDate);
    const runText = [run?.unresolvableReason ?? '', run?.error ?? ''].join('|');
    check('⑥前置:对方错误确实回显了 key(否则这条断言测不出东西)', esLog.some((x) => x.addrTopic === pad(A) && x.keyHash8 === sha8(leakKey)));
    check('⑥第三方失败被如实记下(原因里有对方的错误说明)', !!h?.detail && h.detail.includes('Invalid API Key'), h?.detail ?? 'null');
    check('⑥来源健康表说明不含 key 原文', !(h?.detail ?? '').includes(leakKey), h?.detail ?? '');
    check('⑥来源健康表说明连 key 的前半截也没有(截断发生在脱敏之后)', !(h?.detail ?? '').includes('noleak-SECRET'), h?.detail ?? '');
    check('⑥ReconRun 文本字段不含 key 原文', !runText.includes(leakKey), runText);
    check('⑥返回值不含 key 原文', !JSON.stringify(r).includes(leakKey));
    check('⑥捕获的 console 输出不含 key 原文', !buf.some((l) => l.includes(leakKey)));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑧ 跨租户
  // ════════════════════════════════════════════════════════════════════════
  {
    const TA = await mkTenant('cross-a'); const TB = await mkTenant('cross-b');
    const AA = randAddr(); const AB = randAddr();
    await addAddr(TA.id, AA, 0); await addAddr(TB.id, AB, 0);
    const keyA = `t7b2-cross-a-key-${slug}`;
    await setEtherscanApiKey(TA.id, keyA);
    const windowDate = dateForGroup('2026-01-01', 0);
    HEAD = windowBlocks(windowDate).windowEndBlock + 10;
    const before = esLog.length;
    await runEvmChainEvidenceForTenantNetwork(await reload(TA.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL' });
    const rB = await runEvmChainEvidenceForTenantNetwork(await reload(TB.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL' });
    const hitsA = esLog.slice(before).filter((x) => x.addrTopic === pad(AA));
    const hitsB = esLog.slice(before).filter((x) => x.addrTopic === pad(AB));
    check('⑧A 用自己的 key 打了 Etherscan', hitsA.length > 0 && hitsA.every((x) => x.keyHash8 === sha8(keyA)));
    check('⑧B 没配 key → Etherscan 桩对 B 的地址零请求', hitsB.length === 0, String(hitsB.length));
    check('⑧B 这一轮同源、取全了', (await lastRun(TB.id, windowDate))?.sourceKind === 'SAME_SOURCE' && rB.status === 'complete');
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑩ 撞条数上限对半切 · 单块仍撞 · 过滤没生效
  // ════════════════════════════════════════════════════════════════════════
  {
    // (a) 1200 笔落在 24 个块里(每块 50 笔)→ 整段请求撞 1000 上限 → 对半切后取全
    const T = await mkTenant('cap-split');
    const A = randAddr();
    await addAddr(T.id, A, 0);
    await setEtherscanApiKey(T.id, `t7b2-cap-key-${slug}`);
    const windowDate = dateForGroup('2026-03-01', 0);
    const { windowStartBlock: ws, windowEndBlock: we } = windowBlocks(windowDate);
    HEAD = we + 10;
    const capTxs: string[] = [];
    for (let blk = ws; blk <= we; blk++) {
      for (let i = 0; i < 50; i++) {
        const tx = randHash(); capTxs.push(`${tx}:${i}`);
        ROWS.push({ chainId: ARB_SEPOLIA_CHAIN_ID, contract: CONTRACT, from: randAddr(), to: A, value: BigInt(i + 1), blockNumber: blk, txHash: tx, logIndex: i });
      }
    }
    const before = esLog.length;
    const r = await runEvmChainEvidenceForTenantNetwork(await reload(T.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL', thirdPartyRequestBudget: 100 });
    check('⑩(a)撞上限后对半切:取全了', r.status === 'complete', JSON.stringify(r));
    check('⑩(a)sourceKind = THIRD_PARTY(不是靠回落同源取全的)', (await lastRun(T.id, windowDate))?.sourceKind === 'THIRD_PARTY');
    const cnt = await prisma.reconObservation.count({ where: { tenantId: T.id, dimension: dim, windowDate, sourceKind: 'THIRD_PARTY' } });
    check('⑩(a)1200 笔全部写下(一笔不少)', cnt === capTxs.length, `${cnt}/${capTxs.length}`);
    const inReqs = esLog.slice(before).filter((x) => x.dir === 'in');
    check('⑩(a)第一次请求是整段窗口', inReqs[0]?.fromBlock === ws && inReqs[0]?.toBlock === we, JSON.stringify(inReqs[0]));
    // 被接受(没再被切)的区间 = 不是任何其它请求区间真超集的那些;它们按起点排好后必须首尾相接、覆盖整窗、不重块
    const leaves = inReqs.filter((x) => !inReqs.some((y) => y !== x && y.fromBlock >= x.fromBlock && y.toBlock <= x.toBlock && (y.fromBlock !== x.fromBlock || y.toBlock !== x.toBlock)))
      .sort((x, y) => x.fromBlock - y.fromBlock);
    const contiguous = leaves.length > 1 && leaves[0].fromBlock === ws && leaves[leaves.length - 1].toBlock === we
      && leaves.every((x, i) => i === 0 || x.fromBlock === leaves[i - 1].toBlock + 1);
    check('⑩(a)切出来的区间首尾相接、覆盖整窗、不重块(闭区间)', contiguous, JSON.stringify(leaves.map((x) => [x.fromBlock, x.toBlock])));
    check('⑩(a)每个被接受的区间实际行数都 < 1000', leaves.every((x) => ROWS.filter((rw) => rw.to === A && rw.blockNumber >= x.fromBlock && rw.blockNumber <= x.toBlock).length < 1000));

    // (b) 单块 1000 笔 → 切到单块仍撞 → 第三方失败 → 回落同源;同源也坏 → 核不了(不许截断当取全了)
    const T2 = await mkTenant('cap-single');
    const A2 = randAddr();
    await addAddr(T2.id, A2, 0);
    await setEtherscanApiKey(T2.id, `t7b2-cap1-key-${slug}`);
    const windowDate2 = dateForGroup('2026-04-01', 0);
    const { windowStartBlock: ws2, windowEndBlock: we2 } = windowBlocks(windowDate2);
    HEAD = we2 + 10;
    for (let i = 0; i < 1000; i++) ROWS.push({ chainId: ARB_SEPOLIA_CHAIN_ID, contract: CONTRACT, from: randAddr(), to: A2, value: 1n, blockNumber: ws2 + 5, txHash: randHash(), logIndex: i });
    rpcAlwaysFailGetLogs = true;
    const r2 = await runEvmChainEvidenceForTenantNetwork(await reload(T2.id), ARB_SEPOLIA, windowDate2, { trigger: 'MANUAL', thirdPartyRequestBudget: 100 });
    rpcAlwaysFailGetLogs = false;
    check('⑩(b)单块仍撞上限:本轮核不了(没被截断成取全了)', r2.status === 'unresolvable', JSON.stringify(r2));
    check('⑩(b)第三方失败 → 结论如实改记同源', (await lastRun(T2.id, windowDate2))?.sourceKind === 'SAME_SOURCE');
    const h2 = await health(T2.id);
    check('⑩(b)第三方来源健康表点名那个块', !!h2?.detail && h2.detail.includes(`区块 ${ws2 + 5}`) && h2.detail.includes('单块'), h2?.detail ?? 'null');
    const tp2 = await prisma.reconObservation.count({ where: { tenantId: T2.id, dimension: dim, sourceKind: 'THIRD_PARTY' } });
    check('⑩(b)被截断的那 1000 行一行都没当第三方事实写下', tp2 === 0, String(tp2));

    // (c) 对方无视地址过滤、返回别人的行 → 过滤没生效 = 失败 → 回落同源(不静默收别人的转账)
    const T3 = await mkTenant('filter');
    const A3 = randAddr();
    await addAddr(T3.id, A3, 0);
    await setEtherscanApiKey(T3.id, `t7b2-filter-key-${slug}`);
    const windowDate3 = dateForGroup('2026-05-01', 0);
    const { windowStartBlock: ws3, windowEndBlock: we3 } = windowBlocks(windowDate3);
    HEAD = we3 + 10;
    const strangerTx = randHash();
    ROWS.push({ chainId: ARB_SEPOLIA_CHAIN_ID, contract: CONTRACT, from: randAddr(), to: randAddr(), value: 9n, blockNumber: ws3 + 1, txHash: strangerTx, logIndex: 0 });
    esIgnoreAddressTopic = pad(A3);
    const r3 = await runEvmChainEvidenceForTenantNetwork(await reload(T3.id), ARB_SEPOLIA, windowDate3, { trigger: 'MANUAL' });
    esIgnoreAddressTopic = null;
    check('⑩(c)过滤没生效 → 回落同源,取全了', r3.status === 'complete' && (await lastRun(T3.id, windowDate3))?.sourceKind === 'SAME_SOURCE', JSON.stringify(r3));
    const h3 = await health(T3.id);
    check('⑩(c)原因写明过滤没生效', !!h3?.detail && h3.detail.includes('过滤没生效'), h3?.detail ?? 'null');
    check('⑩(c)别人的转账没有被写进本租户观测', !(await prisma.reconObservation.findFirst({ where: { tenantId: T3.id, factKey: { startsWith: strangerTx } } })));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑪ 确认数不足 → 核不了(第三方结论,不回落)
  // ════════════════════════════════════════════════════════════════════════
  {
    const T = await mkTenant('confirm');
    const A = randAddr();
    await addAddr(T.id, A, 0);
    await setEtherscanApiKey(T.id, `t7b2-conf-key-${slug}`);
    const windowDate = dateForGroup('2026-06-01', 0);
    const { windowEndBlock: we } = windowBlocks(windowDate);
    HEAD = we + 1; // 确认数 = HEAD - we + 1 = 2 < 3
    const r = await runEvmChainEvidenceForTenantNetwork(await reload(T.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL' });
    check('⑪确认数不足:核不了', r.status === 'unresolvable' && /确认数不足|节点未追上/.test(r.reason ?? ''), JSON.stringify(r));
    check('⑪sourceKind = THIRD_PARTY(这不是第三方失败,不回落)', (await lastRun(T.id, windowDate))?.sourceKind === 'THIRD_PARTY');
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑫ chainid 与网络对应
  // ════════════════════════════════════════════════════════════════════════
  {
    check('⑫本脚本的全部 Etherscan 请求都带 chainid=421614(Arbitrum Sepolia)', esLog.length > 0 && esLog.every((x) => x.chainid === String(ARB_SEPOLIA_CHAIN_ID)), JSON.stringify([...new Set(esLog.map((x) => x.chainid))]));
    // 桩按 chainid 过滤:同一地址放一笔"别的链"的转账,不许出现在 Arbitrum Sepolia 的观测里
    const T = await mkTenant('chainid');
    const A = randAddr();
    await addAddr(T.id, A, 0);
    await setEtherscanApiKey(T.id, `t7b2-chainid-key-${slug}`);
    const windowDate = dateForGroup('2026-07-01', 0);
    const { windowStartBlock: ws, windowEndBlock: we } = windowBlocks(windowDate);
    HEAD = we + 10;
    const otherChainTx = randHash(); const ownTx = randHash();
    ROWS.push(
      { chainId: 42161, contract: CONTRACT, from: randAddr(), to: A, value: 3n, blockNumber: ws + 1, txHash: otherChainTx, logIndex: 0 },
      { chainId: ARB_SEPOLIA_CHAIN_ID, contract: CONTRACT, from: randAddr(), to: A, value: 4n, blockNumber: ws + 1, txHash: ownTx, logIndex: 1 },
    );
    const r = await runEvmChainEvidenceForTenantNetwork(await reload(T.id), ARB_SEPOLIA, windowDate, { trigger: 'MANUAL' });
    const own = await prisma.reconObservation.findFirst({ where: { tenantId: T.id, factKey: `${ownTx}:1` } });
    const other = await prisma.reconObservation.findFirst({ where: { tenantId: T.id, factKey: { startsWith: otherChainTx } } });
    check('⑫本链那笔写了、别的链(42161)那笔没混进来', r.status === 'complete' && !!own && !other);
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑬ 调度器真实路径(runChainEvidenceSweep,传 onlyTenantIds —— L-189)
  // ════════════════════════════════════════════════════════════════════════
  {
    const T = await mkTenant('sweep');
    const A = randAddr();
    await addAddr(T.id, A, 0);
    await setEtherscanApiKey(T.id, `t7b2-sweep-key-${slug}`);
    // 调度器扫"昨天":选一个 now,使昨天的 dayIndex % 7 === 0(idx0 地址当天轮到)
    const windowDate = dateForGroup('2026-08-01', 0);
    const { end } = dayWindowBounds(windowDate, 0);
    HEAD = windowBlocks(windowDate).windowEndBlock + 10;
    const before = esLog.length;
    const summary = await runChainEvidenceSweep(new Date(end.getTime() + 3_600_000 + 1), { onlyTenantIds: [T.id] });
    const entry = summary.entries.find((x) => x.tenantId === T.id && x.network === ARB_SEPOLIA);
    check('⑬调度器跑到了这个租户的 Arbitrum Sepolia', entry?.status === 'complete', JSON.stringify(entry));
    check('⑬调度器这一轮走的是第三方', (await lastRun(T.id, windowDate))?.sourceKind === 'THIRD_PARTY');
    check('⑬调度器只碰了本租户的地址', esLog.slice(before).every((x) => x.addrTopic === pad(A)), JSON.stringify([...new Set(esLog.slice(before).map((x) => x.addrTopic))]));
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑨ 不动钱
  // ════════════════════════════════════════════════════════════════════════
  {
    const ids = (await prisma.tenant.findMany({ where: { slug: { startsWith: slug } }, select: { id: true } })).map((t) => t.id);
    const [postings, journals, orders] = await Promise.all([
      prisma.posting.count({ where: { journalEntry: { tenantId: { in: ids } } } }),
      prisma.journalEntry.count({ where: { tenantId: { in: ids } } }),
      prisma.depositOrder.count({ where: { tenantId: { in: ids } } }),
    ]);
    check('⑨全程零分录', postings === 0 && journals === 0, `postings=${postings} journals=${journals}`);
    check('⑨全程没建任何充值订单', orders === 0, String(orders));
  }

  console.log(`Etherscan 桩共收到 ${esLog.length} 次请求`);
  if (failed) process.exitCode = 1;
}

runE2E(main, '链上独立取数 · EVM 第三方(Etherscan)');
