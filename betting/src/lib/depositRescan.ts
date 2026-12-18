import 'server-only';
import { ethers } from 'ethers';
import type { Tenant, DepositNetwork } from '@prisma/client';
import { networkConfig, isNetworkAllowed, familyOf } from './networks';
import { lookbackBlocks } from './networkSpec';
import { emptyCounts, tallyRescan, type RescanCounts } from './chainScanSpec';
import { tenantRpcUrl, tenantTronApiKey, liveNetworks } from './custody';
import { creditCryptoTransfer } from './deposits';
import { intakeTronRows } from './tronDepositIntake';
import type { TronReceiptRead } from './tronRead';
import { prisma } from './prisma';
import { DomainError } from './domainError';

// 「我已经转账了,帮我查一下」—— 针对**单个地址**的回溯扫描(2026-08-10 盘点补)。
//
// ── 为什么刷新监听窗口不够 ────────────────────────────────────────────────
// 常规扫链是**游标驱动、只往前走**的:每轮从上次扫到的块往后扫。
// 于是有两种钱会永远进不来,而且**零记录、零提示**:
//   ① 玩家超过 48 小时监听窗口后才转账 —— 他的地址不在热池里,那几个块被扫过去了;
//   ② 平台停机/节点中断期间的转账 —— 游标越过了那段区间。
// 两种情况下把 `watchUntil` 刷新一遍都没用:**游标不会倒回去**。
// 唯一能捞回来的办法是从当前链头**往回**翻,找这个地址收到过的代币转账。
//
// 这与出款侧的 `payoutProbe.findExistingPayoutTx` 是同一手法(反向分页 getLogs),
// 方向相反:那个查「我们有没有付出去」,这个查「玩家有没有转进来」。
//
// 找到的每一笔仍然走 `creditCryptoTransfer` —— 幂等锚、确认数、最小额、重组守卫
// 一道都不绕过。所以重复点、和常规扫链撞车,都不会重复入账。
// TRON 经 `tronDepositIntake.intakeTronRows`(与扫链同一份)按回执下标逐笔入账(T8i)。

/** 与出款探针同一套分页参数:多数节点服务商把 getLogs 限在 ~1 万块。 */
const PAGE = 9_000;
/**
 * 回看多久(天)。**这是个时间量,不是块数** —— 各链出块速度差一个数量级,
 * 写死块数必然对一半链是错的(2026-08-31 盘点 #3,原委见 `networkSpec.lookbackBlocks`)。
 */
const LOOKBACK_DAYS = Number(process.env.DEPOSIT_RESCAN_DAYS || 30);
/**
 * 单链回看的块数硬上限。**这是给「玩家点一下就触发」的接口用的刹车**:
 * Arbitrum 30 天 = 1000 万块 = 一千多次 getLogs,既超时又打爆节点配额。
 * 沿用原来的 env 名,运维既有配置不失效。
 */
const MAX_BLOCKS = Number(process.env.DEPOSIT_RESCAN_MAX_BLOCKS || 400_000);

/** 回溯扫描的归属校验失败(这个地址不是你的)。403 —— 已登录但不许看。 */
export class RescanOwnershipError extends DomainError {
  constructor(message: string) { super(message, 403); }
}

export interface RescanResult extends RescanCounts {
  network: DepositNetwork;
  /** 这次**真的**往回看了多久(秒)。玩家要能判断"我那笔在不在这个范围里" */
  lookbackSeconds: number;
  error?: string;
}

function emptyResult(network: DepositNetwork, lookbackSeconds: number): RescanResult {
  return { network, lookbackSeconds, ...emptyCounts() };
}

/** EVM:从链头往回翻,把转到该地址的 Transfer 逐笔喂给入账函数。 */
async function rescanEvm(rpcUrl: string, network: DepositNetwork, address: string): Promise<RescanResult> {
  const cfg = networkConfig(network);
  // 深度按**这条链的出块速度**算,再按块数封顶 —— 见 networkSpec.lookbackBlocks。
  const { blocks, seconds } = lookbackBlocks(cfg.blockSeconds, { days: LOOKBACK_DAYS, maxBlocks: MAX_BLOCKS });
  const out = emptyResult(network, seconds);
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const head = await provider.getBlockNumber();
  const floor = Math.max(0, head - blocks);
  const topicTo = ethers.zeroPadValue(ethers.getAddress(address), 32);
  const TRANSFER = ethers.id('Transfer(address,address,uint256)');

  for (let toBlock = head; toBlock >= floor; toBlock -= PAGE) {
    const fromBlock = Math.max(floor, toBlock - PAGE + 1);
    // 一次 getLogs 覆盖这条链上的全部代币(2026-09-01 盘点 F7)——
    // `address` 收数组,调用次数一次都没多。玩家点「已转账但没到账」时,
    // 他转的可能不是这条链的第一个币,按单一合约查就等于永远查不到。
    const logs = await provider.getLogs({
      address: cfg.tokens.map((t) => t.contract),
      topics: [TRANSFER, null, topicTo], fromBlock, toBlock,
    });
    for (const log of logs) {
      // 按日志自己的合约反查代币 —— 小数位按它取(DAI 18 位 vs USDT 6 位)。
      const token = cfg.tokens.find((t) => t.contract.toLowerCase() === log.address.toLowerCase());
      if (!token) continue;
      const r = await creditCryptoTransfer({
        network, token, txHash: log.transactionHash, logIndex: log.index,
        toAddress: address, baseUnits: BigInt(log.data), confirmations: head - log.blockNumber + 1,
      });
      tallyRescan(out, r);
    }
    if (fromBlock === floor) break;
  }
  return out;
}

/** TRON:TronGrid 直接按地址查收款,天然就是「这个地址收到过什么」,不需要游标。 */
async function rescanTron(tenantId: string, rpcUrl: string, apiKey: string | null, network: DepositNetwork, address: string): Promise<RescanResult> {
  const cfg = networkConfig(network);
  // Tron 这条路是**按地址查**(TronGrid 有索引),不受"往回翻多少块"限制 ——
  // 深度由分页上限决定:20×200 = 4000 笔,对个人收款地址等于"全部历史"。
  const out = emptyResult(network, LOOKBACK_DAYS * 86_400);
  const headers: Record<string, string> = {};
  if (apiKey) headers['TRON-PRO-API-KEY'] = apiKey;
  // 这一次重扫的回执缓存(T8i):同一笔交易出现在多页 / 多个代币里时只拉一次。
  const receipts = new Map<string, Extract<TronReceiptRead, { kind: 'mined' }>>();
  let receiptFailures = 0;
  let lastReceiptWhy: string | null = null;
  // 每个代币各查一遍 —— TronGrid 按 `contract_address` 过滤,一次只能问一个合约。
  for (const token of cfg.tokens) {
  let fingerprint: string | null = null;
  for (let page = 0; page < 20; page++) { // 上限 20×200 = 4000 笔,够个人地址用
    const fp = fingerprint ? `&fingerprint=${encodeURIComponent(fingerprint)}` : '';
    const url = `${rpcUrl}/v1/accounts/${address}/transactions/trc20?only_to=true&only_confirmed=true&contract_address=${token.contract}&limit=200${fp}`;
    const res = await fetch(url, { headers });
    if (!res.ok) { out.error = `TronGrid HTTP ${res.status}`; break; }
    const json = (await res.json()) as {
      data?: Array<{ transaction_id: string; value: string }>;
      meta?: { fingerprint?: string };
    };
    const rows = json.data ?? [];
    // 与扫链同一份「TronGrid 行 → 回执 → 逐笔入账」(T8i):键 `交易号#回执下标`;已有着落的行不再拉回执。
    const got = await intakeTronRows({ tenantId, network, token, address, rpcUrl, apiKey, rows, receipts });
    for (const r of got.results) tallyRescan(out, r);
    if (got.receiptFailures > 0) { receiptFailures += got.receiptFailures; lastReceiptWhy = got.lastFailWhy; }
    fingerprint = json.meta?.fingerprint ?? null;
    if (!fingerprint || rows.length < 200) break;
  }
  }
  // 拉不到回执的那几笔**本次没入账**,不许混进「已经入过账」—— 如实告诉玩家没查成、稍后再试。
  if (receiptFailures > 0 && !out.error) out.error = `有 ${receiptFailures} 笔交易的链上回执暂时取不到(${lastReceiptWhy ?? '原因未知'}),这几笔本次没有入账,请稍后再查一次`;
  return out;
}

/**
 * 对某个玩家**自己的**充值地址跑一次回溯扫描。
 *
 * 调用方负责鉴权(地址必须属于该玩家)与限流 —— 这里只管扫。
 * 顺带把 `watchUntil` 续上:玩家刚说「我转了」,那就是最强的充值意图信号。
 */
export async function rescanOwnAddress(args: {
  tenant: Tenant; userId: string; address: string; family: 'EVM' | 'TRON';
}): Promise<RescanResult[]> {
  const owned = await prisma.depositAddress.findUnique({
    where: { family_address: { family: args.family, address: args.address } },
    select: { id: true, tenantId: true, userId: true },
  });
  // 归属校验放在这里而不是只放在路由里:这是资金入口,**别让下一个调用点忘记带上它**。
  //
  // 用 `DomainError` 子类而不是裸 `Error`(2026-09-05):此前路由里靠
  // `e.message === '地址不属于当前账户'` 认出它再回 403 —— 判据是一句**文案**,
  // 而文案迟早会被人改(改一处就变成 500 +「服务器错误」,且两处都不会报错)。
  // 判据落在类型上之后,路由那条字符串比较也删掉了。
  if (!owned || owned.tenantId !== args.tenant.id || owned.userId !== args.userId) {
    throw new RescanOwnershipError('地址不属于当前账户');
  }
  const watchUntil = new Date(Date.now() + Number(process.env.DEPOSIT_WATCH_TTL_HOURS ?? '48') * 3_600_000);
  // 续期绝不缩短(2026-09-13):入过账的地址是永久监听,无条件写回 48 小时会把它打回冷的一侧。
  await prisma.depositAddress.updateMany({
    where: { id: owned.id, OR: [{ watchUntil: null }, { watchUntil: { lt: watchUntil } }] },
    data: { watchUntil },
  }).catch(() => {});

  const results: RescanResult[] = [];
  for (const network of liveNetworks(args.tenant)) {
    if (!isNetworkAllowed(network)) continue;
    if (familyOf(network) !== args.family) continue;
    const cfg = networkConfig(network);
    const rpcUrl = tenantRpcUrl(args.tenant, network) || cfg.rpcUrl;
    // 没有任何已配代币 = 这条链此刻收不了钱,扫它没有意义(2026-09-01 多代币)
    if (!rpcUrl || cfg.tokens.length === 0) { results.push({ ...emptyResult(network, 0), error: 'no_rpc' }); continue; }
    try {
      results.push(cfg.family === 'TRON'
        ? await rescanTron(args.tenant.id, rpcUrl, tenantTronApiKey(args.tenant) || process.env.TRONGRID_API_KEY || null, network, args.address)
        : await rescanEvm(rpcUrl, network, args.address));
    } catch (e) {
      // 单条链失败不打断其它链;错误如实带回去 —— 玩家至少知道「没查成」而不是「没有」。
      results.push({ ...emptyResult(network, 0), error: e instanceof Error ? e.message : String(e) });
    }
  }
  return results;
}
