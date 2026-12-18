import { ethers } from 'ethers';
import type { DepositNetwork } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { creditCryptoTransfer } from '@/lib/deposits';
import { networkConfig, isNetworkAllowed, availableNetworks, familyOf, ALL_NETWORKS } from '@/lib/networks';
import { idleCursorTarget, evmLagSeconds } from '@/lib/chainLagSpec';
import { liveNetworks, tenantRpcUrl, tenantTronApiKey } from '@/lib/custody';
import { tronSweepPending, tronSweepCommit, emptyTronSweep, type TronSweep } from '@/lib/chainScanSpec';
import { tronThrottle } from '@/lib/tronRate';
import { intakeTronRows } from '@/lib/tronDepositIntake';
import type { TronReceiptRead } from '@/lib/tronRead';

// Deposit chain watcher (self-custody, scheme T). Each tenant scans WITH ITS OWN
// RPC (Infura/Alchemy/node configured in the tenant backoffice; falls back to the
// platform env RPC) over ITS OWN derived addresses. Progress is tracked per
// (tenant, network). Calls creditCryptoTransfer (idempotent, enforces
// confirmations + the testnet value gate). No private keys involved.

export interface ScanResult {
  tenant?: string;
  network: DepositNetwork;
  scanned?: number;
  credited?: number;
  confirming?: number;
  head?: number;
  skipped?: string;
  error?: string;
  /** Tron:这一趟有几个地址没翻完(>0 = 游标刻意没推进,下趟重扫)。 */
  incomplete?: number;
  /** Tron:一趟没在这一轮走完(**正常的进行中**,不是故障 —— 见 scanTron 结尾的说明)。 */
  progress?: string;
  /** EVM:这一轮扫描成功后落后链头多少秒(写进 `ChainScanStatus.lagSeconds`;口径见 `chainLagSpec`)。 */
  lagSeconds?: number;
}

const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');
const EVM_MAX_RANGE = 2000; // blocks per scan pass
const TOPIC_CHUNK = 200; // max address-OR topics per getLogs call
// TronGrid 每地址每轮最多翻几页(200 条/页)。撞上它 = 没翻完 → 本趟不推进游标。
const TRON_MAX_PAGES = 100;
/**
 * 一轮里留给 **Tron 单条链**的时间预算(2026-09-02 第二轮盘点 #2)。
 *
 * 巡检 15 秒一轮、客户端 60 秒超时,而那 60 秒是**所有租户 × 所有链 + 出款确认**共用的。
 * 给 Tron 划一段,用完就把进度存下来下一轮接着扫 —— 于是「一轮扫得完吗」这个问题
 * 不再取决于热地址数。**只在地址与地址之间判**:一个地址一旦开扫就扫到底,
 * 否则那个地址会被记成"没翻干净",整趟永远推进不了游标。
 */
const TRON_ROUND_BUDGET_MS = Number(process.env.TRON_ROUND_BUDGET_MS || 20_000);

// Only "hot" addresses (deposit intent within the TTL) are scanned — keeps RPC
// usage proportional to active depositors, not to all users ever.
/** 一趟 Tron 扫描的跨轮进度(判定在 `chainScanSpec`,这里只负责存取)。 */
async function readTronSweep(tenantId: string, network: DepositNetwork): Promise<TronSweep> {
  const row = await prisma.systemState.findUnique({ where: { key: `tron-sweep:${tenantId}:${network}` } });
  if (!row) return emptyTronSweep();
  try {
    const v = JSON.parse(row.value) as Partial<TronSweep>;
    return {
      after: typeof v.after === 'string' ? v.after : null,
      maxTs: typeof v.maxTs === 'number' ? v.maxTs : 0,
      incomplete: typeof v.incomplete === 'number' ? v.incomplete : 0,
      httpFailures: typeof v.httpFailures === 'number' ? v.httpFailures : 0,
    };
  } catch {
    // 存坏了就当新的一趟 —— 重扫是安全的(入账幂等锚是 交易号#回执下标,T8i),
    // 而把坏值当真会让游标基于一个假的 maxTs 往前跳。
    return emptyTronSweep();
  }
}

async function writeTronSweep(tenantId: string, network: DepositNetwork, sweep: TronSweep | null): Promise<void> {
  const key = `tron-sweep:${tenantId}:${network}`;
  if (sweep === null) { await prisma.systemState.deleteMany({ where: { key } }); return; }
  const value = JSON.stringify(sweep);
  await prisma.systemState.upsert({ where: { key }, create: { key, value }, update: { value } });
}

async function tenantAddresses(tenantId: string, family: 'EVM' | 'TRON'): Promise<string[]> {
  const rows = await prisma.depositAddress.findMany({
    where: { tenantId, family, watchUntil: { gt: new Date() } },
    select: { address: true },
  });
  return rows.map((r) => r.address);
}

async function readCursor(tenantId: string, network: DepositNetwork): Promise<number> {
  const c = await prisma.chainCursor.findUnique({ where: { tenantId_network: { tenantId, network } } });
  return c ? Number(c.lastScannedBlock) : 0;
}
/**
 * 记下这条链**最近一次尝试**的结果。与 `writeCursor` 分工明确:
 * 游标回答「扫到哪儿了、有没有在推进」,这里回答「上一轮成没成、没成为什么」。
 *
 * **绝不写进 `ChainCursor`**:那张表的 `updatedAt` 是「游标推进到什么时候」,
 * 服务状况页拿它判停滞。把每轮的尝试也写进去,一条**一直报错**的链会每 15 秒
 * 刷新一次那个时间戳 —— **健康卡反而变绿**,正好把要报的故障盖掉。
 *
 * 写失败不打断扫链:留痕的失败不该让入账停下来。
 */
async function noteScan(
  tenantId: string, network: DepositNetwork, outcome: string, detail: string | null, lagSeconds?: number,
): Promise<void> {
  const d = detail === null ? null : detail.slice(0, 500);
  // 落后读数**只在扫描成功时写**(调用方只在那一支传):报错那轮不刷新,
  // 读侧按「记下的数 + 距测量已过去的时间」算,节点一直挂着时落后会自然涨上去。
  const lag = lagSeconds === undefined ? {} : { lagSeconds, lagMeasuredAt: new Date() };
  await prisma.chainScanStatus.upsert({
    where: { tenantId_network: { tenantId, network } },
    create: { tenantId, network, outcome, detail: d, ...lag },
    update: { outcome, detail: d, ...lag },
  }).catch(() => { /* 留痕失败不该让入账停下来 */ });
}

async function writeCursor(tenantId: string, network: DepositNetwork, value: number): Promise<void> {
  const lastScannedBlock = BigInt(Math.floor(value));
  await prisma.chainCursor.upsert({
    where: { tenantId_network: { tenantId, network } },
    create: { tenantId, network, lastScannedBlock },
    update: { lastScannedBlock },
  });
}

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// --- EVM (Ethereum / Arbitrum / Arb Sepolia): getLogs on the token contract ---
async function scanEvm(tenantId: string, network: DepositNetwork, rpcUrl: string): Promise<ScanResult> {
  const cfg = networkConfig(network);
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  // ── **先读链头,再读热地址**(PRD 2026-09-13 deposit-scan-idle-cursor-and-lag §3.1,顺序承重)──
  // 零热地址时游标会直接跟到链头。反过来先读地址、后读链头的话,两次调用之间变热、
  // 随即到账的那笔会被跳过;先读链头,它就只可能落在更晚的块里,下一轮覆盖得到。
  const head = await provider.getBlockNumber();
  const addresses = await tenantAddresses(tenantId, 'EVM');
  const cursor = await readCursor(tenantId, network);
  if (addresses.length === 0) {
    // 空闲:没人要扫,也让游标跟上链头。不跟的话积压几天,下一个玩家来充值时扫链要从几天前追起
    //(2026-09-13 线上实撞:Arbitrum Sepolia 游标停在 9 天前,一笔 20 USDC 预计晚约 6 小时才入账,
    // 而服务状况页一直是绿的)。冷地址在这段时间里收到的钱,由地址再变热时的自动补查接住(§3.1b)。
    const target = idleCursorTarget(cursor, head, cfg.confirmations);
    if (target === null) return { network, scanned: 0, head };
    await writeCursor(tenantId, network, target);
    return { network, scanned: 0, head, lagSeconds: evmLagSeconds(head, target, cfg.blockSeconds) };
  }
  const fromBlock = cursor > 0 ? cursor + 1 : Math.max(0, head - cfg.confirmations - 1);
  const toBlock = Math.min(head, fromBlock + EVM_MAX_RANGE);
  if (fromBlock > toBlock) return { network, scanned: 0, head, lagSeconds: evmLagSeconds(head, cursor, cfg.blockSeconds) };

  const topicMap = new Map<string, string>();
  for (const a of addresses) topicMap.set(ethers.zeroPadValue(a, 32).toLowerCase(), a);

  let credited = 0;
  let confirming = 0;
  for (const topics of chunk([...topicMap.keys()], TOPIC_CHUNK)) {
    // **一次 getLogs 覆盖这条链上的全部代币**(2026-09-01 盘点 F7:一链一币 → 一链多币)。
    // `address` 收数组 —— 所以调用次数**一次都没多**,只是结果更宽了。
    // 改之前每条链只查一个合约:玩家把 USDC 转到以太坊的充值地址(地址对、链对、
    // 只有币不同),扫链**连日志都不会去拉**,钱在我方可控地址上永远不入账、零记录。
    const logs = await provider.getLogs({
      address: cfg.tokens.map((t) => t.contract),
      topics: [TRANSFER_TOPIC, null, topics], fromBlock, toBlock,
    });
    for (const log of logs) {
      const to = topicMap.get((log.topics[2] ?? '').toLowerCase());
      if (!to) continue;
      // 这条日志是**哪个代币**发的 —— 小数位、币种名都要按它取,不能按「这条链的」取。
      // 取不到就跳过:`getLogs` 只会返回我们点名的合约,取不到说明列表与结果不同源。
      const token = cfg.tokens.find((t) => t.contract.toLowerCase() === log.address.toLowerCase());
      if (!token) continue;
      const baseUnits = BigInt(log.data);
      const confs = head - log.blockNumber + 1;
      const r = await creditCryptoTransfer({ network, token, txHash: log.transactionHash, logIndex: log.index, toAddress: to, baseUnits, confirmations: confs });
      if (r.status === 'credited') credited++;
      else if (r.status === 'confirming') confirming++;
    }
  }
  const advanced = Math.max(cursor, toBlock - cfg.confirmations);
  await writeCursor(tenantId, network, advanced);
  return { network, scanned: toBlock - fromBlock + 1, credited, confirming, head, lagSeconds: evmLagSeconds(head, advanced, cfg.blockSeconds) };
}

// --- TRON (TRC20): TronGrid confirmed transfers to each address --------------
async function scanTron(tenantId: string, network: DepositNetwork, rpcUrl: string, apiKey: string | null): Promise<ScanResult> {
  const cfg = networkConfig(network);
  const addresses = await tenantAddresses(tenantId, 'TRON');
  if (addresses.length === 0) {
    // 一个热地址都没有 = 这一趟天然走完了。**要把残留的进度清掉**,
    // 否则地址全部冷掉之后,库里会留着一条永远不会被收尾的半趟记录。
    await writeTronSweep(tenantId, network, null);
    return { network, scanned: 0 };
  }

  const headers: Record<string, string> = {};
  if (apiKey) headers['TRON-PRO-API-KEY'] = apiKey;
  const since = await readCursor(tenantId, network); // stored as a ms timestamp for Tron
  // ── 一趟扫描可以跨多轮(2026-09-02 第二轮盘点 #2)────────────────────────────
  // 累计值(maxTs / incomplete)属于**整趟**,不是这一轮 —— 游标只在整趟走完时才推进。
  const sweep = await readTronSweep(tenantId, network);
  const pending = tronSweepPending(addresses, sweep.after);
  let credited = 0;
  let maxTs = Math.max(since, sweep.maxTs);
  // 整趟累计:有几个地址**没翻干净**。承重:见下方推进游标那一段。
  let incomplete = sweep.incomplete;
  let httpFailures = sweep.httpFailures;
  // 失败的状态码样本(2026-09-03 实撞后加):此前错误只说「HTTP 失败 1 次」——
  // 租户 RPC 配了 EVM 式的 `/jsonrpc` 路径导致整链 404 时,从这句话完全倒查不出方向,
  // 靠手动复现请求才定位。状态码是免费的,记下来。
  let lastFailStatus: number | null = null;
  // 回执拉不到的最近一次原因(T8i)。拉不到 = 那个地址算没翻完(与翻页 HTTP 失败同一处理),次数并进 httpFailures。
  let lastReceiptWhy: string | null = null;
  // 这一轮的回执缓存:同一笔交易打到本租户多个地址时只拉一次。
  const receipts = new Map<string, Extract<TronReceiptRead, { kind: 'mined' }>>();
  let lastDone: string | null = sweep.after;
  const roundStartedAt = Date.now();
  let leftOver = 0;

  for (const addr of pending) {
    // **预算只在地址与地址之间判**:一个地址一旦开扫就必须扫到底,
    // 半途停下会把它记成"没翻干净",而那会让整趟永远推进不了游标。
    if (Date.now() - roundStartedAt > TRON_ROUND_BUDGET_MS) {
      leftOver = pending.length - pending.indexOf(addr);
      break;
    }
    // Paginate by TronGrid's fingerprint until the page set is DRAINED before
    // advancing the timestamp cursor. Previously a single limit=200 page was taken
    // and the cursor jumped to the newest block_timestamp seen — so an address with
    // >200 transfers since the cursor, or two transfers sharing the max timestamp
    // with only one in the page, left the un-fetched transfer permanently un-scanned
    // (its timestamp ≤ the new cursor) → a real deposit never credited (DEP-5).
    // **每个代币各查一遍**(2026-09-01 盘点 F7):TronGrid 这个接口按 `contract_address`
    // 过滤,一次只能问一个合约 —— 不像 EVM 的 `getLogs` 收数组。所以这里多套一层循环,
    // 调用次数 = 地址数 × 代币数。
    //
    // ⚠️ **`drained` 必须是「所有代币都翻干净」**:只要有一个币没翻完,这个地址就算没翻完。
    // 否则游标会带着「某个币还没扫到的那些转账」往前走 —— 那是 DEP-5 那个
    // 「玩家的钱静默消失」的原样复发。
    let drained = true;
    for (const token of cfg.tokens) {
      let fingerprint: string | null = null;
      let tokenDrained = false;
      let receiptFailed = false;
    for (let page = 0; page < TRON_MAX_PAGES; page++) {
      const fp = fingerprint ? `&fingerprint=${encodeURIComponent(fingerprint)}` : '';
      const url = `${rpcUrl}/v1/accounts/${addr}/transactions/trc20?only_to=true&only_confirmed=true&contract_address=${token.contract}&min_timestamp=${since + 1}&limit=200${fp}`;
      // **过节流闸**:公共 TronGrid 是 allowed_rps(1),逐代币背靠背发必然吃 429
      //(2026-09-02 实撞:加了 USDD 之后每轮都有一个失败,游标永远停在 0)。
      await tronThrottle();
      const res = await fetch(url, { headers });
      if (!res.ok) { httpFailures++; lastFailStatus = res.status; break; } // drained 保持 false → 本轮不推进游标
      const json = (await res.json()) as {
        data?: Array<{ transaction_id: string; value: string; block_timestamp: number }>;
        meta?: { fingerprint?: string };
      };
      const rows = json.data ?? [];
      // **按回执逐笔入账**(T8i):TronGrid 这一行不带事件序号,只当线索;真正入账按交易回执的下标
      // (键 `交易号#下标`),同一交易里的第二笔不再撞上第一笔的键被吞掉。拉不到回执 → 那几行不入账、
      // 这个地址算没翻完(游标不动,下趟重来),绝不退回 `交易号:0`。
      const got = await intakeTronRows({ tenantId, network, token, address: addr, rpcUrl, apiKey, rows, receipts });
      for (const r of got.results) if (r.status === 'credited') credited++;
      if (got.receiptFailures > 0) { receiptFailed = true; httpFailures += got.receiptFailures; lastReceiptWhy = got.lastFailWhy; }
      for (const t of rows) if (t.block_timestamp > maxTs) maxTs = t.block_timestamp;
      // Next page only if TronGrid handed back a fingerprint AND this page was full.
      fingerprint = json.meta?.fingerprint ?? null;
      if (!fingerprint || rows.length < 200) { tokenDrained = true; break; }
    }
    if (!tokenDrained || receiptFailed) drained = false; // 这个币没翻完 / 有回执没拉到 → 整个地址算没翻完
    }
    if (!drained) incomplete++; // 分页中断(HTTP 失败 / 撞上页数上限)
    lastDone = addr; // **扫完一个才记一个** —— 记早了会让下一轮跳过它
  }

  // ── 没翻干净就**不许推进游标**(2026-08-31 资金板块盘点 #2)────────────────
  //
  // TronGrid 这个接口默认**新的在前**。上面那段 DEP-5 的修法(翻到底再推进)只在
  // "真的翻到底了"时成立 —— 而 `!res.ok` 原来是直接 `break` 出去,然后**照样**把游标
  // 推到已看到的最新时间戳。于是第一页成功、第二页被限流时:更老的那些没取回来的转账,
  // 下一轮的 `min_timestamp` 已经越过它们了,**永远不会再被扫到**。
  // 玩家的钱在链上,而我方既不入账、也不建单、也不告警 —— DEP-5 原样复发。
  //
  // 现在改成:**任一地址没翻干净,整趟都不推进**。下一趟从同一个 `since` 重扫,
  // 而重扫是安全的 —— `creditCryptoTransfer` 的幂等锚是 `(channel, 交易号#回执下标)`(T8i;EVM 仍是 txHash:logIndex)。
  // 代价是失败持续时会反复重扫(多花 API 调用),这是**刻意选的方向**:
  // 多扫几次只是浪费配额,少扫一次是玩家的钱静默消失。
  //
  // 信号不用另造:游标不动 → `ChainCursor.updatedAt` 停走 → 服务状况页的
  // 「本租户充值扫描」按新鲜度判定自己就变黄/变红(`serviceHealth.depositScanHealth`)。
  // 这一条对**一趟走不完**同样成立:游标不动,新鲜度自己会喊 —— 所以"慢但在推进"
  // 与"卡死了"在页面上分得开,不用另造信号。
  //
  // ⚠️ **翻干净了就一定要写一次,哪怕时间戳没变**(原来是 `if (maxTs > since)`)。
  // 没有新充值是常态,不写的话游标 `updatedAt` 同样停走 —— 那会让安静的租户长期挂一个
  // 假红灯,而"一页里有一行永远红的,整页就没人看了"。写入证明的是**这一趟真的跑完了**,
  // 不是"有没有新钱"。
  const commit = tronSweepCommit({
    sweep: { after: lastDone, maxTs, incomplete, httpFailures },
    since, pendingLeft: leftOver,
  });
  await writeTronSweep(tenantId, network, commit.next);
  if (commit.advanceTo !== null) await writeCursor(tenantId, network, commit.advanceTo);
  // 一趟没走完是**正常的进行中**,不是错误 —— 记成 error 的话对账页每轮都红,
  // 而"永远红的牌等于没有牌"。真正的故障信号是游标停走(见上)。
  if (!commit.done) {
    return {
      network, credited,
      progress: `本轮时间用完,还剩 ${leftOver}/${addresses.length} 个地址,下一轮接着扫(已扫到 ${lastDone?.slice(0, 8) ?? '起点'}…)`,
    };
  }
  return {
    network, credited,
    ...(incomplete > 0 ? { incomplete, error: `${incomplete}/${addresses.length} 个地址未翻完(HTTP 失败 ${httpFailures} 次${lastFailStatus ? `,最近一次状态码 ${lastFailStatus}${lastFailStatus === 404 ? ' —— 404 常见成因:租户自配的 RPC 带了路径(Tron 要填站点根地址)' : ''}` : ''}${lastReceiptWhy ? `;交易回执拉不到:${lastReceiptWhy}` : ''})—— 本趟不推进游标,下趟重扫` } : {}),
  };
}

async function tenantsWithAddresses(): Promise<string[]> {
  const rows = await prisma.depositAddress.findMany({
    where: { family: { not: null }, watchUntil: { gt: new Date() } },
    distinct: ['tenantId'], select: { tenantId: true },
  });
  return rows.map((r) => r.tenantId);
}

const EVM_NETWORKS = ALL_NETWORKS.filter((n) => familyOf(n) === 'EVM');

/**
 * 这一轮要扫哪些租户(PRD 2026-09-13 §3.1 第 1 条)。
 *
 * **有热地址的租户 ∪ 有 EVM 链游标行的租户**。后者就是「空闲」租户:没人要扫,但游标得跟着链头走。
 * 从没扫过(没有游标行)的租户不纳入 —— 第一个热地址出现时本来就从链头开扫。
 * `hot` 单独返回:空闲租户只做 EVM 推进,波场照旧不碰。
 */
async function tenantsToScan(): Promise<{ ids: string[]; hot: Set<string> }> {
  const hot = new Set(await tenantsWithAddresses());
  const withEvmCursor = await prisma.chainCursor.findMany({
    where: { network: { in: EVM_NETWORKS } },
    distinct: ['tenantId'], select: { tenantId: true },
  });
  return { ids: [...new Set([...hot, ...withEvmCursor.map((r) => r.tenantId)])], hot };
}

// One scan pass over every tenant × its live networks, each with the tenant's own
// RPC (falling back to the platform env RPC). Testnet networks are excluded in
// production by liveNetworks()/isNetworkAllowed().
export async function scanAllOnce(opts: {
  /** 只扫这几个租户(E2E 用:共享测试库里别的夹具租户不该被本用例的假 RPC 扫到)。生产调用不传。 */
  onlyTenantIds?: string[];
} = {}): Promise<ScanResult[]> {
  const results: ScanResult[] = [];
  const all = await tenantsToScan();
  const hot = all.hot;
  const ids = opts.onlyTenantIds ? all.ids.filter((id) => opts.onlyTenantIds!.includes(id)) : all.ids;
  if (ids.length === 0) return results;
  const tenants = await prisma.tenant.findMany({ where: { id: { in: ids } } });

  for (const tenant of tenants) {
    for (const network of liveNetworks(tenant)) {
      // 空闲租户(只因有 EVM 游标行才进来)只做 EVM 推进;波场按地址查、本来不积压,照旧跳过。
      if (!hot.has(tenant.id) && familyOf(network) !== 'EVM') continue;
      const tag = tenant.slug;
      // **每条启用的链都留一行痕迹,成功也留**(2026-09-01 盘点 F2)。
      // 此前这三个 `continue` / `catch` 只往返回值里塞一条,而返回值最后只进 worker 的
      // 标准输出日志 —— 数据库里一个字都不存。后果是对账页**只列已经存在的游标行**,
      // 一条从没扫成功过的链根本不出现,不是显示成红的,而是不存在。
      if (!isNetworkAllowed(network)) {
        // 生产环境默认排除测试网(免费水龙头的币会变成真钱)。这条**必须能被看见** ——
        // 它的形态是「扫链一切正常、日志干净,而那条链的充值永远不入账」。
        await noteScan(tenant.id, network, 'not_allowed', '生产环境默认排除测试网;要开需设 ALLOW_TESTNET_DEPOSITS=1');
        results.push({ tenant: tag, network, skipped: 'not_allowed' });
        continue;
      }
      const cfg = networkConfig(network);
      const rpcUrl = tenantRpcUrl(tenant, network) || cfg.rpcUrl;
      if (!rpcUrl) {
        await noteScan(tenant.id, network, 'no_rpc', '这条链没有可用的 RPC 地址(租户未填,平台也没有默认值)');
        results.push({ tenant: tag, network, skipped: 'no_rpc' });
        continue;
      }
      try {
        const r = cfg.family === 'TRON'
          ? await scanTron(tenant.id, network, rpcUrl, tenantTronApiKey(tenant) || process.env.TRONGRID_API_KEY || null)
          : await scanEvm(tenant.id, network, rpcUrl);
        // ⚠️ **`scanTron` 部分失败时不抛异常,而是把 `error` 放进返回值** ——
        // 照记 `ok` 的话,对账页会显示这条链正常,而它其实每一轮都在失败
        //(2026-09-02 实撞:日志每轮 `TRON:ERR`,库里却是 `ok`)。
        // 这是盘点 F2 那个形态的另一个变种:不是「没扫过看不见」,是「失败被记成成功」。
        const partial = 'error' in r && r.error ? String(r.error) : null;
        // **「一趟还没扫完」记 ok,不记 error**(2026-09-02 第二轮盘点 #2)。
        // 它是正常的进行中:Tron 一趟可以跨多轮跑完。记成 error 的话对账页每一轮都红,
        // 而永远红的牌等于没有牌 —— 真卡住的信号是游标停走(新鲜度判定管它)。
        const progress = 'progress' in r && r.progress ? String(r.progress) : null;
        await noteScan(tenant.id, network, partial ? 'error' : 'ok', partial ?? progress,
          typeof r.lagSeconds === 'number' ? r.lagSeconds : undefined);
        results.push({ ...r, tenant: tag });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await noteScan(tenant.id, network, 'error', msg);
        results.push({ tenant: tag, network, error: msg });
      }
    }
  }
  return results;
}

// Health snapshot for monitoring.
export async function watcherHealth() {
  const now = new Date();
  const [evmHot, tronHot, evmTotal, tronTotal, ids] = await Promise.all([
    prisma.depositAddress.count({ where: { family: 'EVM', watchUntil: { gt: now } } }),
    prisma.depositAddress.count({ where: { family: 'TRON', watchUntil: { gt: now } } }),
    prisma.depositAddress.count({ where: { family: 'EVM' } }),
    prisma.depositAddress.count({ where: { family: 'TRON' } }),
    tenantsWithAddresses(),
  ]);
  return {
    networks: availableNetworks().map((c) => ({
      network: c.network, label: c.label, isTestnet: c.isTestnet,
      confirmations: c.confirmations, envRpcConfigured: c.rpcUrl.length > 0,
    })),
    tenantsWatching: ids.length,
    watching: { EVM: evmHot, TRON: tronHot }, // hot addresses actually scanned
    total: { EVM: evmTotal, TRON: tronTotal }, // all addresses ever issued
  };
}
