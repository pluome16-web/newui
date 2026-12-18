// 主网只读探针(战役「对账优化」T7b 第①段,D-523):在**真实 TRON 主网**上,拿同一个真实
// 地址、同一个时间窗,分别打同源(TronGrid)与第三方(TronScan)两条真实 API,比对两边写出的
// `raw` 形状是否真的字节相同、`factKey`/`contentHash` 是否对得上——`字段对照表.md` 是靠
// curl 转述验证的,这一步是**跑真代码**(`chainEvidence.ts` 导出的同一份 `fetchTron*` 函数)
// 再验一遍,同时是任务卡 §8 要求的"等 key 到位后"的收口动作。
//
// ⚠️ **严格只读**:全程只有 `prisma.tenant.findMany`(SELECT)与两次对外 HTTP GET
// (TronGrid、TronScan 公共查询端点),**不调用 `recordObservation`/`recordRun`,不落一行库**,
// 也不经过 `runChainEvidenceForTenantNetwork`(那个函数会写 `ReconRun`/`ReconObservation`,
// 违反"只读"这条红线)。
//
// ⚠️ key 原文纪律:全程只打印 key 的 sha256 前 8 位,从不打印/落盘原文。
//
// 用法:`npx tsx scripts/probe-thirdparty-evidence.ts`(DATABASE_URL 指到哪个库就探哪个库;
// 生产就绪的对照必须指到装着真实充值/国库地址的库——本机是 `betting`,不是 `betting_test`)。
//
// ── 第②段(EVM · Etherscan)────────────────────────────────────────────────
// `PROBE_NETWORK=ETHEREUM|ARBITRUM PROBE_ADDRESS=0x… PROBE_DAY=YYYY-MM-DD` 走 EVM 分支:
// 同一个地址、同一个 UTC 日,同源跑 `chainEvidenceEvm.ts` 导出的同一份代码(`getLogsSliced` +
// `evmTransferRawOf`,节点按生产口径解析:该地址所属租户的 RPC > 平台 env),第三方跑
// `chainEvidenceEtherscan.ts#fetchEtherscanTransfersForAddress`,两边都**只取不写**。
// 窗口的块区间同源节点算一次、两边共用(与取数层同一口径,见字段对照表第②段 §7)。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { networkConfig } from '../src/lib/networks';
import { tenantRpcUrl, tenantTronApiKey, tenantTronScanApiKey } from '../src/lib/custody';
import { fetchTronTransfersForAddress, fetchTronHeadAt, tronFactKey } from '../src/lib/chainEvidence';
import { fetchTronScanTransfersForAddress } from '../src/lib/chainEvidenceTronScan';
import { stableHash } from '../src/lib/stableJson';
import { ethers } from 'ethers';
import type { DepositNetwork } from '@prisma/client';
import { tenantEtherscanApiKey } from '../src/lib/custody';
import { getLogsSliced, tsFetcher, evmTransferRawOf } from '../src/lib/chainEvidenceEvm';
import { fetchEtherscanTransfersForAddress, TRANSFER_TOPIC } from '../src/lib/chainEvidenceEtherscan';
import { etherscanChainId } from '../src/lib/chainEvidenceEtherscanSpec';
import { firstBlockAtOrAfter } from '../src/lib/evmBlockTime';
import { dayWindowBounds } from '../src/lib/chainEvidenceSpec';

const sha8 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);
const WINDOW_DAYS = Number(process.env.PROBE_WINDOW_DAYS || 30);

async function evmMain(network: DepositNetwork) {
  console.log(`=== T7b 第②段 · ${network} 主网只读探针(同源 eth_getLogs ↔ Etherscan V2)===`);
  console.log('DATABASE_URL 指向的库名(不含凭据):', (process.env.DATABASE_URL ?? '').replace(/^.*\/([^/?]+)(\?.*)?$/, '$1'));
  const address = process.env.PROBE_ADDRESS;
  const day = process.env.PROBE_DAY;
  if (!address || !ethers.isAddress(address) || !day) {
    console.log('EVM 分支需要 PROBE_ADDRESS(0x 地址)与 PROBE_DAY(YYYY-MM-DD,UTC 日)——不是失败,是没给探什么。');
    process.exit(0);
  }
  // 地址归属(只读):充值地址 → 它的租户;否则找把它登记成 EVM 国库地址的租户;都没有 → 不带租户(只用平台 env)。
  const owner = await prisma.depositAddress.findFirst({ where: { address: { equals: address, mode: 'insensitive' }, family: 'EVM' }, select: { tenantId: true } });
  let tenantRow = owner ? await prisma.tenant.findUnique({ where: { id: owner.tenantId } }) : null;
  let addressKind = owner ? '充值地址' : '';
  if (!tenantRow) {
    for (const t of await prisma.tenant.findMany()) {
      const tr = (t.config as { custody?: { treasury?: { evm?: string[] } } } | null)?.custody?.treasury?.evm ?? [];
      if (tr.some((a) => a.toLowerCase() === address.toLowerCase())) { tenantRow = t; addressKind = '国库地址'; break; }
    }
  }
  // 地址库里没有登记(补充实测用的公开高频地址)时,可用 PROBE_TENANT 指定借哪个租户的节点 / key 配置(只读)。
  if (!tenantRow && process.env.PROBE_TENANT) tenantRow = await prisma.tenant.findUnique({ where: { slug: process.env.PROBE_TENANT } });
  console.log(`探测地址:${address}(${addressKind || '库里无登记'};公开链上数据,非密钥)· 租户:${tenantRow?.slug ?? '(无)'} · UTC 日:${day}`);

  const cfg = networkConfig(network);
  const rpcUrl = (tenantRow ? tenantRpcUrl(tenantRow, network) : null) || cfg.rpcUrl;
  if (!rpcUrl) { console.log('这条链没有可用的节点地址(租户未配、平台 env 也未配)——同源跑不了,停在这里。'); process.exit(0); }
  console.log('同源节点:', tenantRow && tenantRpcUrl(tenantRow, network) ? '租户自带(地址不打印,可能含 key)' : '平台 env(地址不打印,可能含 key)');
  const resolved = tenantRow ? tenantEtherscanApiKey(tenantRow) : (process.env.ETHERSCAN_API_KEY ? { key: process.env.ETHERSCAN_API_KEY, origin: 'platform' as const } : null);
  console.log('第三方(Etherscan)key:', resolved ? `已配置,来源=${resolved.origin}(哈希前 8 位 ${sha8(resolved.key)})` : '未配置');
  console.log('Etherscan chainid:', etherscanChainId(network));
  if (!resolved) { console.log('没有可用的 Etherscan key——探针无法对比第三方,停在这里。'); process.exit(0); }

  // ── 窗口 → 块区间(与 `runEvmChainEvidenceForTenantNetwork` 同一算法,同源节点算一次、两边共用)──
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const tsOf = tsFetcher(provider);
  const headBlock = await provider.getBlockNumber();
  const { start, end } = dayWindowBounds(day, 0);
  const ws = await firstBlockAtOrAfter(tsOf, 0, headBlock, Math.floor(start.getTime() / 1000));
  const weRaw = ws === null ? null : await firstBlockAtOrAfter(tsOf, Math.min(ws, headBlock), headBlock, Math.floor(end.getTime() / 1000));
  if (ws === null || weRaw === null) { console.log('算不出窗口对应的块(节点取不到块时间)——停在这里。'); process.exit(0); }
  const scanFrom = Math.min(ws, headBlock);
  const scanTo = Math.min(headBlock, weRaw - 1);
  console.log(`链头块:${headBlock} · 窗口块闭区间:[${scanFrom}, ${scanTo}](${scanTo - scanFrom + 1} 块)`);

  // ── 同源:跑 chainEvidenceEvm.ts 导出的同一份代码(收付两向,清单内合约)──
  const contracts = cfg.tokens.map((t) => t.contract);
  const tokenOf = (a: string) => cfg.tokens.find((t) => t.contract.toLowerCase() === a.toLowerCase());
  const topic = ethers.zeroPadValue(ethers.getAddress(address), 32).toLowerCase();
  const sameBudget = { remaining: Number(process.env.PROBE_SAME_BUDGET || 2000) };
  const sameByKey = new Map<string, unknown>();
  for (const topics of [[TRANSFER_TOPIC, null, [topic]], [TRANSFER_TOPIC, [topic], null]] as (string | string[] | null)[][]) {
    const got = await getLogsSliced(provider, { address: contracts, topics }, scanFrom, scanTo, sameBudget);
    if (got.kind !== 'ok') { console.log(`同源没取全(${got.kind === 'unresolvable' ? got.reason : '预算用尽'})——停在这里,不拿半截数据下结论。`); process.exit(1); }
    for (const log of got.logs) {
      const token = tokenOf(log.address);
      if (!token) continue;
      const raw = evmTransferRawOf(log, token.symbol);
      sameByKey.set(`${raw.transactionHash}:${raw.logIndex}`, raw);
    }
  }
  console.log(`同源:取到 ${sameByKey.size} 笔(清单内),用了 ${2000 - sameBudget.remaining} 次请求`);

  // ── 第三方:Etherscan ──
  const tpBudget = { remaining: Number(process.env.PROBE_THIRDPARTY_BUDGET || 400) };
  const r = await fetchEtherscanTransfersForAddress(network, resolved.key, address, cfg.tokens, scanFrom, scanTo, tpBudget);
  const used = Number(process.env.PROBE_THIRDPARTY_BUDGET || 400) - tpBudget.remaining;
  console.log(`第三方:status=${r.status}${r.status === 'failed' ? `,原因=${r.detail}` : ''} · 取到 ${r.transfers.length} 笔(含清单外)· 用了 ${used} 次请求`);
  if (r.status !== 'ok') { console.log('第三方没取全——停在这里,不拿半截数据下结论。'); process.exit(1); }
  const thirdListed = new Map<string, unknown>();
  const outside = r.transfers.filter((t) => t.outsideTokenList);
  for (const t of r.transfers) if (!t.outsideTokenList) thirdListed.set(`${t.transactionHash}:${t.logIndex}`, t);
  if (outside.length) {
    const contracts = [...new Set(outside.map((t) => t.token))];
    console.log(`  其中清单外代币 ${outside.length} 笔(同源结构性看不到),涉及 ${contracts.length} 个合约,前 5 个:`, contracts.slice(0, 5));
  }

  const onlySame = [...sameByKey.keys()].filter((k) => !thirdListed.has(k));
  const onlyThird = [...thirdListed.keys()].filter((k) => !sameByKey.has(k));
  const common = [...sameByKey.keys()].filter((k) => thirdListed.has(k));
  const mismatch = common.filter((k) => stableHash(sameByKey.get(k)) !== stableHash(thirdListed.get(k)));
  console.log('\n=== 比对结果 ===');
  console.log(`同源(清单内):${sameByKey.size} 笔 · 第三方(清单内):${thirdListed.size} 笔`);
  console.log(`两边都有(factKey 相同):${common.length} 笔 · 其中 contentHash 相同:${common.length - mismatch.length} · 不同:${mismatch.length}${mismatch.length ? ` ${JSON.stringify(mismatch)}` : ''}`);
  console.log(`factKey 差集 · 只有同源有:${onlySame.length}${onlySame.length ? ` ${JSON.stringify(onlySame)}` : ''}`);
  console.log(`factKey 差集 · 只有第三方有:${onlyThird.length}${onlyThird.length ? ` ${JSON.stringify(onlyThird)}` : ''}`);
  for (const k of common.slice(0, 3)) console.log(`  样本 ${k} · 同源 raw = ${JSON.stringify(sameByKey.get(k))}`);
  console.log(`其中 logIndex = 0 的(Etherscan 把它编成 "0x",适配器按 0 解析):${common.filter((k) => k.endsWith(':0')).length} 笔`);
  const ok = mismatch.length === 0 && onlySame.length === 0 && onlyThird.length === 0;
  console.log('\n=== 结论 ===');
  if (sameByKey.size === 0 && thirdListed.size === 0) console.log('这个地址这一天两边都没有清单内转账——只能确认两边调用成功、差集为空,无法验证"同一笔两边字节一致"。');
  else console.log(ok ? `✓ 通过:${common.length} 笔,两边 factKey 集合相同、raw 逐字节一致。` : '✗ 未通过:见上方差集 / 不一致明细。');
  process.exit(ok ? 0 : 1);
}

async function main() {
  const probeNetwork = process.env.PROBE_NETWORK;
  if (probeNetwork === 'ETHEREUM' || probeNetwork === 'ARBITRUM' || probeNetwork === 'ARBITRUM_SEPOLIA') return evmMain(probeNetwork);
  console.log('=== T7b 第①段 · TRON 主网只读探针 ===');
  console.log('DATABASE_URL 指向的库名(不含凭据):', (process.env.DATABASE_URL ?? '').replace(/^.*\/([^/?]+)(\?.*)?$/, '$1'));

  // ── 找一个真实 TRON 主网地址(只读) ────────────────────────────────────
  // 本机 `betting` 库里没有 status=CREDITED 的 TRON 充值订单(此前的主网实测走的是出款/国库
  // 地址路径),改用 `custody.treasury.tron`——这正是 `chainEvidence.ts` 的 `toScan` 集合
  // 也会纳入必扫的"全部出款/国库地址",拿它探测与生产代码路径一致。
  const tenants = await prisma.tenant.findMany({ select: { id: true, slug: true, config: true } });
  let tenant: (typeof tenants)[number] | null = null;
  let address: string | null = process.env.PROBE_ADDRESS || null;
  if (address) {
    // 显式指定地址时,取该地址在库里登记的租户(如果有),否则用第一个配了 TronScan 能力的租户
    // 只是为了取 rpcUrl/apiKey/tronScanKey 配置——地址本身不必属于同一个 custody.treasury 字段。
    const owner = await prisma.depositAddress.findFirst({ where: { address }, select: { tenantId: true } });
    const ownerId = owner?.tenantId ?? tenants[0]?.id;
    tenant = tenants.find((t) => t.id === ownerId) ?? tenants[0] ?? null;
  } else {
    for (const t of tenants) {
      const cfg = t.config as { custody?: { treasury?: { tron?: string[] } } } | null;
      const tron = cfg?.custody?.treasury?.tron;
      if (tron && tron.length > 0) { tenant = t; address = tron[0]; break; }
    }
  }
  if (!tenant || !address) {
    console.log('本库没有配置任何 custody.treasury.tron 地址,探针无法进行(不是失败,是没有可探的真实地址)。');
    process.exit(0);
  }
  const tenantRow = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
  console.log(`租户:${tenant.slug} · 探测地址:${address}(国库地址,公开链上数据,非密钥,可以打印)`);

  const network = 'TRON' as const;
  const cfg = networkConfig(network);
  const rpcUrl = tenantRpcUrl(tenantRow, network) || cfg.rpcUrl;
  const tronApiKey = tenantTronApiKey(tenantRow) || process.env.TRONGRID_API_KEY || null;
  const tronScanKeyResolved = tenantTronScanApiKey(tenantRow);
  console.log('同源(TronGrid)节点:', rpcUrl);
  console.log('同源 key:', tronApiKey ? `已配置(哈希前 8 位 ${sha8(tronApiKey)})` : '未配置(匿名请求)');
  console.log('第三方(TronScan)key:', tronScanKeyResolved ? `已配置,来源=${tronScanKeyResolved.origin}(哈希前 8 位 ${sha8(tronScanKeyResolved.key)})` : '未配置');
  if (!tronScanKeyResolved) {
    console.log('没有可用的 TronScan key(租户未配、平台 env TRONSCAN_API_KEY 也未配)——探针无法对比第三方,停在这里。');
    process.exit(0);
  }

  // ── 时间窗:链头往前推 WINDOW_DAYS 天 ──────────────────────────────────
  const headAt = await fetchTronHeadAt(rpcUrl, tronApiKey);
  if (!headAt) {
    console.log('取不到链头(节点没追上或请求失败),探针无法进行。');
    process.exit(0);
  }
  const windowEndMs = headAt.getTime();
  const windowStartMs = windowEndMs - WINDOW_DAYS * 86_400_000;
  console.log(`链头:${headAt.toISOString()} · 时间窗:${new Date(windowStartMs).toISOString()} ~ ${headAt.toISOString()}(${WINDOW_DAYS} 天)`);

  // ── 逐个配置代币,两边各打一遍(只读 GET,预算给够但不放飞——单地址不会有几十页) ──
  const sameRows: { symbol: string; t: Record<string, unknown> }[] = [];
  const thirdRows: { symbol: string; t: Record<string, unknown>; outsideTokenList?: true }[] = [];
  let sameIncomplete: string | null = null;

  for (const token of cfg.tokens) {
    const budget = { remaining: 10 };
    const r = await fetchTronTransfersForAddress(rpcUrl, tronApiKey, address, token, windowStartMs, windowEndMs, budget);
    if (!r.drained) sameIncomplete = r.incompleteDetail;
    for (const t of r.transfers) sameRows.push({ symbol: token.symbol, t: t as unknown as Record<string, unknown> });
    console.log(`同源 · ${token.symbol}(${token.contract}):取到 ${r.transfers.length} 笔,drained=${r.drained}${r.incompleteDetail ? `,detail=${r.incompleteDetail}` : ''}`);
  }

  {
    const budget = { remaining: 10 };
    const r = await fetchTronScanTransfersForAddress(network, tronScanKeyResolved.key, address, cfg.tokens, windowStartMs, windowEndMs, budget);
    for (const t of r.transfers) thirdRows.push({ symbol: t.token_info.symbol, t: t as unknown as Record<string, unknown>, outsideTokenList: t.outsideTokenList });
    console.log(`第三方 · 全部代币:取到 ${r.transfers.length} 笔(含清单外),drained=${r.drained}${r.incompleteDetail ? `,detail=${r.incompleteDetail}` : ''}`);
    const outside = thirdRows.filter((x) => x.outsideTokenList);
    if (outside.length) console.log(`  其中清单外代币 ${outside.length} 笔(同源结构性看不到的那部分):`, outside.map((x) => x.symbol));
  }

  // ── 比对:factKey 集合、contentHash 是否相同 ──────────────────────────
  const sameByKey = new Map<string, Record<string, unknown>>();
  for (const { symbol, t } of sameRows) sameByKey.set(tronFactKey(t as never, symbol), t);
  const thirdListedByKey = new Map<string, Record<string, unknown>>();
  for (const { symbol, t, outsideTokenList } of thirdRows) {
    if (outsideTokenList) continue; // 清单外的一侧同源结构性没有,不参与"两源同一笔"比对
    thirdListedByKey.set(tronFactKey(t as never, symbol), t);
  }

  const onlySame = [...sameByKey.keys()].filter((k) => !thirdListedByKey.has(k));
  const onlyThird = [...thirdListedByKey.keys()].filter((k) => !sameByKey.has(k));
  const common = [...sameByKey.keys()].filter((k) => thirdListedByKey.has(k));
  let hashMatch = 0; let hashMismatch = 0;
  const mismatchDetails: string[] = [];
  for (const k of common) {
    const a = stableHash(sameByKey.get(k));
    const b = stableHash(thirdListedByKey.get(k));
    if (a === b) hashMatch++; else { hashMismatch++; mismatchDetails.push(k); }
  }

  console.log('\n=== 比对结果 ===');
  console.log(`同源取到:${sameRows.length} 笔(清单内,已配置代币)`);
  console.log(`第三方取到(清单内):${thirdListedByKey.size} 笔`);
  console.log(`两边都有(factKey 相同):${common.length} 笔`);
  console.log(`  其中 contentHash 相同(raw 字节相同):${hashMatch}`);
  console.log(`  其中 contentHash 不同:${hashMismatch}${mismatchDetails.length ? `(factKey: ${JSON.stringify(mismatchDetails)})` : ''}`);
  console.log(`只有同源有(第三方没翻到 / 过滤丢了):${onlySame.length}${onlySame.length ? ` — ${JSON.stringify(onlySame)}` : ''}`);
  console.log(`只有第三方有(同源没翻到,理论上不该发生——同源是权威扫描口径):${onlyThird.length}${onlyThird.length ? ` — ${JSON.stringify(onlyThird)}` : ''}`);
  if (sameIncomplete) console.log(`⚠️ 同源本轮翻页未完:${sameIncomplete}(取到的这些仍然可信,只是可能不全)`);

  console.log('\n=== 结论 ===');
  const ok = hashMismatch === 0 && (common.length > 0 || (sameRows.length === 0 && thirdListedByKey.size === 0));
  if (sameRows.length === 0 && thirdListedByKey.size === 0) {
    console.log('这个地址在这个窗口内两边都没有转账记录——无法验证"同一笔转账两边一致",只能确认两边调用都成功返回且没有报错。建议加大 PROBE_WINDOW_DAYS 或换一个更活跃的地址复测。');
  } else if (ok) {
    console.log(`✓ 通过:${common.length} 笔重叠转账,两边 raw 字节完全一致(contentHash 全部相同),字段映射在真实主网数据上验证闭环。`);
  } else {
    console.log(`✗ 未通过:存在 contentHash 不一致或数量对不上的情况,见上方明细——这是阻断性问题,需要指挥官介入,不能靠客户端兜底硬撑(见字段对照表.md §2 第 3 条)。`);
  }
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error('探针执行失败(不是"未通过",是脚本本身出错):', e); process.exit(1); });
