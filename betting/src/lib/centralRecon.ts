import 'server-only';
// **出款一律只认一个币,而「哪个币」读单据上钉住的那个**(2026-09-01 F7 + 2026-09-02 第二轮 #1)。
// 用户当天的口径是「充值多币种,提现只 USDT」——所以出款侧仍然只认一个币。
// ⚠️ 不许改成遍历 `tokens`:那会让「玩家提 USDT」被系统用别的币的合约发出去。
import { ethers } from 'ethers';
import { PrismaClient } from '@prisma/client';
import type { DepositNetwork } from '@prisma/client';
import { networkConfig, ALL_NETWORKS } from './networks';
import type { CentralReconTally } from './centralReconSpec';

// Central-side on-chain reconciliation (P2). Verifies that money events REPORTED by an
// instance are REAL on chain — the "钱以链上为准" leg of the trust model:
//  - deposit:  the reported (txHash, logIndex) Transfer exists, token contract matches,
//              to == deposit address, value == receivedBaseUnits (exact)
//  - payout:   the reported txHash succeeded and contains a Transfer of the right token
//              to the reported toAddress with amount >= net base units
//  - probe:    independent getLogs over a block window for a deposit address; on-chain
//              inflow ≫ reported inflow = under-reporting signal (the ONLY partial
//              counter to shadow instances — see PRD §3.4 trust ceiling)
// Precision rule: amounts are extracted SQL-side with ->> (exact text) and compared as
// BigInt — reported payloads are never JSON.parsed into JS numbers.

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export type Verdict = { verdict: 'ok' | 'mismatch' | 'unverified'; detail: string };

function provider(network: DepositNetwork): ethers.JsonRpcProvider | null {
  const cfg = networkConfig(network);
  if (cfg.family !== 'EVM' || !cfg.rpcUrl) return null;
  return new ethers.JsonRpcProvider(cfg.rpcUrl);
}

const topicAddr = (topic: string) => ('0x' + topic.slice(26)).toLowerCase();
const padAddr = (addr: string) => '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');

export async function verifyDeposit(args: {
  network: DepositNetwork; txHash: string; logIndex: number; address: string; receivedBaseUnits: bigint;
  /**
   * 这笔充值**当时记的是哪个代币**(实例上报的 `DepositOrder.tokenContract`)。
   *
   * ⚠️ 2026-09-02 修:这里原来拿的是 `networkConfig(network).payoutToken.contract` ——
   * **出款代币的合约,来核对充值**。出款和充值是两件事:出款每条链只走一个币,
   * 而充值一条链上收好几个币(2026-09-01 F7 起)。于是任何非出款币的充值都会被判
   * 「代币合约不符」= mismatch,而 mismatch 在中心页的含义是「这个自托管实例上报的
   * 数据与链上不符」——**等于凭空指控它造假**。
   *
   * 正确的口径是拿**这笔充值自己记下的那个合约**去对(与提现把出款币钉在单据上同一条
   * 判据:会变的值必须在单据上快照,不能在核对那一刻去问一个全局配置)。
   */
  tokenContract: string | null;
}): Promise<Verdict> {
  const rpc = provider(args.network);
  if (!rpc) return { verdict: 'unverified', detail: '无 RPC/非 EVM' };
  const cfg = networkConfig(args.network);
  // 上报里没有合约 = 实例版本较旧。**不猜**:拿别的合约去对,对上是运气,对不上是一条
  // 「该实例造假」的误报 —— 而这条误报正是本次要修掉的东西。
  if (!args.tokenContract) {
    return { verdict: 'unverified', detail: '上报里没有代币合约(实例版本较旧),无法核对' };
  }
  // 合约不在当前链登记表里 → **判 unverified,不判 mismatch**。
  // 它可能是一个已下架的币(下架是发版决定,历史充值不该因此被指控),
  // 也可能真是实例报了个我方不认的合约 —— 两者这一层分不出来,交给人。
  const known = cfg.tokens.some((t) => t.contract.toLowerCase() === args.tokenContract!.toLowerCase());
  if (!known) {
    return { verdict: 'unverified', detail: `上报的代币合约 ${args.tokenContract} 不在当前链登记表里(可能是已下架的币),待人工核对` };
  }
  const receipt = await rpc.getTransactionReceipt(args.txHash);
  if (!receipt) return { verdict: 'mismatch', detail: '链上无此交易' };
  if (receipt.status === 0) return { verdict: 'mismatch', detail: '交易已失败(status=0)' };
  const log = receipt.logs.find((l) => l.index === args.logIndex);
  if (!log) return { verdict: 'mismatch', detail: `logIndex=${args.logIndex} 不存在` };
  if (log.address.toLowerCase() !== args.tokenContract.toLowerCase()) {
    return { verdict: 'mismatch', detail: `代币合约与上报的不符(链上 ${log.address},上报 ${args.tokenContract})` };
  }
  if (log.topics[0] !== TRANSFER_TOPIC) return { verdict: 'mismatch', detail: '非 Transfer 事件' };
  if (topicAddr(log.topics[2]) !== args.address.toLowerCase()) return { verdict: 'mismatch', detail: '收款地址不符' };
  const value = BigInt(log.data);
  if (value !== args.receivedBaseUnits) return { verdict: 'mismatch', detail: `金额不符(链上 ${value},上报 ${args.receivedBaseUnits})` };
  return { verdict: 'ok', detail: `链上核验通过(${value} base units)` };
}

export async function verifyPayout(args: {
  network: DepositNetwork; txHash: string; toAddress: string; netBaseUnits: bigint;
  /** **这笔单据上钉住的出款代币合约**,不是「这条链当前的出款代币」
   *  (2026-09-02 第二轮盘点 #1)。平台后台换一次出款币,拿当前值来比会把
   *  已经正确打出去的款判成 mismatch —— 而 mismatch 在中心页的含义是
   *  「这个自托管实例上报的数据与链上不符」,等于凭空指控它造假。 */
  tokenContract: string;
}): Promise<Verdict> {
  const rpc = provider(args.network);
  if (!rpc) return { verdict: 'unverified', detail: '无 RPC/非 EVM' };
  const receipt = await rpc.getTransactionReceipt(args.txHash);
  if (!receipt) return { verdict: 'unverified', detail: '交易未上链(可能未确认)' };
  if (receipt.status === 0) return { verdict: 'mismatch', detail: '交易已失败(status=0)但被报为出款成功' };
  const hit = receipt.logs.find((l) =>
    l.address.toLowerCase() === args.tokenContract.toLowerCase() &&
    l.topics[0] === TRANSFER_TOPIC &&
    topicAddr(l.topics[2]) === args.toAddress.toLowerCase() &&
    BigInt(l.data) >= args.netBaseUnits,
  );
  if (!hit) return { verdict: 'mismatch', detail: '未找到匹配的 Transfer(token/收款地址/金额)' };
  return { verdict: 'ok', detail: `链上核验通过(${BigInt(hit.data)} base units → ${args.toAddress.slice(0, 10)}…)` };
}

// Scan an instance's latest-state money rows that have no verdict yet (or only an
// `unverified` one) and verify them. Fields are extracted SQL-side (->> keeps numerics
// exact as text).
//
// ── 轮转(T16,D13,2026-09-25)───────────────────────────────────────────────
// 此前选取只排除「已有非 unverified 结论」的行,且**没有排序** —— 「核不了」的行每轮
// 都会被重新选中,只要这类行凑满 `limit`,后面新上报的单子就永远轮不到核对(饿死)。
// 现在候选用 LEFT JOIN(取代 NOT EXISTS)把 `checkedAt` 一并取出,排序写在 SQL 里:
// **从没核过的优先(`checkedAt IS NULL` 天然排最前,`NULLS FIRST` 是必须的 —— Postgres
// 对 ASC 默认 `NULLS LAST`),其次按 `checkedAt` 最早**。
export async function runRecon(db: PrismaClient, instanceId: string, limit = 20): Promise<{ checked: number; mismatches: number } & CentralReconTally> {
  const nets = new Set<string>(ALL_NETWORKS);
  let checked = 0, mismatches = 0;

  const save = async (kind: string, pk: string, v: Verdict) => {
    await db.centralRecon.upsert({
      where: { instanceId_kind_pk: { instanceId, kind, pk } },
      create: { instanceId, kind, pk, verdict: v.verdict, detail: v.detail },
      update: { verdict: v.verdict, detail: v.detail, checkedAt: new Date() },
    });
    if (v.verdict === 'mismatch') {
      mismatches++;
      await db.centralAlert.create({ data: { instanceId, kind: 'recon_mismatch', detail: `${kind} ${pk}: ${v.detail}` } });
    }
  };

  // Deposits: latest state per DepositOrder pk, credited/confirming with a txHash.
  const deposits = await db.$queryRaw<{ pk: string; network: string; txHash: string; logIndex: number | null;
    address: string; baseUnits: string; tokenContract: string | null }[]>`
    WITH last AS (
      SELECT DISTINCT ON (pk) pk, payload FROM "CentralEvent"
      WHERE "instanceId" = ${instanceId} AND "table" = 'DepositOrder' AND pk <> '*'
      ORDER BY pk, seq DESC
    )
    SELECT last.pk, payload->>'network' AS network, payload->>'txHash' AS "txHash",
           (payload->>'logIndex')::int AS "logIndex", payload->>'address' AS address,
           payload->>'receivedBaseUnits' AS "baseUnits",
           payload->>'tokenContract' AS "tokenContract"
    FROM last
    LEFT JOIN "CentralRecon" r ON r."instanceId" = ${instanceId} AND r.kind = 'deposit' AND r.pk = last.pk
    WHERE payload->>'txHash' IS NOT NULL AND payload->>'network' IS NOT NULL
      AND payload->>'receivedBaseUnits' IS NOT NULL
      AND payload->>'status' IN ('CREDITED', 'CONFIRMING')
      AND (r.verdict IS NULL OR r.verdict = 'unverified')
    ORDER BY r."checkedAt" ASC NULLS FIRST
    LIMIT ${limit}
  `;
  for (const d of deposits) {
    // 网络不支持与缺 logIndex 是两种不同的「查不了」,分开落结论 —— 都要写可读原因,
    // 而不是像此前那样 `continue`(不落结论 = 这一行永远回来、`checkedAt` 永远不更新)。
    if (!nets.has(d.network)) {
      await save('deposit', d.pk, { verdict: 'unverified', detail: `网络 ${d.network} 不支持链上核验(非 EVM 或未配置 RPC)` });
      checked++;
      continue;
    }
    if (d.logIndex == null) {
      await save('deposit', d.pk, { verdict: 'unverified', detail: '上报里没有 logIndex(实例版本较旧),无法核对' });
      checked++;
      continue;
    }
    const v = await verifyDeposit({
      network: d.network as DepositNetwork, txHash: d.txHash, logIndex: d.logIndex,
      address: d.address, receivedBaseUnits: BigInt(d.baseUnits),
      tokenContract: d.tokenContract,
    });
    await save('deposit', d.pk, v); checked++;
  }

  // Payouts: latest state per withdrawal Transaction with a broadcast txHash.
  const payouts = await db.$queryRaw<{ pk: string; network: string; txHash: string; toAddress: string; netCents: string | null; amount: string;
    payoutTokenContract: string | null; payoutTokenDecimals: string | null }[]>`
    WITH last AS (
      SELECT DISTINCT ON (pk) pk, payload FROM "CentralEvent"
      WHERE "instanceId" = ${instanceId} AND "table" = 'Transaction' AND pk <> '*'
      ORDER BY pk, seq DESC
    )
    SELECT last.pk, payload->>'network' AS network, payload->>'txHash' AS "txHash",
           payload->>'toAddress' AS "toAddress", payload->'metadata'->>'netCents' AS "netCents",
           payload->>'amount' AS amount,
           payload->>'payoutTokenContract' AS "payoutTokenContract",
           payload->>'payoutTokenDecimals' AS "payoutTokenDecimals"
    FROM last
    LEFT JOIN "CentralRecon" r ON r."instanceId" = ${instanceId} AND r.kind = 'payout' AND r.pk = last.pk
    WHERE payload->>'type' = 'WITHDRAWAL' AND payload->>'txHash' IS NOT NULL
      AND payload->>'network' IS NOT NULL AND payload->>'toAddress' IS NOT NULL
      AND payload->>'payoutStatus' IN ('SENT', 'CONFIRMED')
      AND (r.verdict IS NULL OR r.verdict = 'unverified')
    ORDER BY r."checkedAt" ASC NULLS FIRST
    LIMIT ${limit}
  `;
  for (const w of payouts) {
    if (!nets.has(w.network)) {
      await save('payout', w.pk, { verdict: 'unverified', detail: `网络 ${w.network} 不支持链上核验(非 EVM 或未配置 RPC)` });
      checked++;
      continue;
    }
    if (w.netCents == null) {
      // No fee metadata → net amount unknown. Gross-amount fallback would false-alarm
      // whenever fee > 0 (on-chain transfer = net < gross), so leave it to a human.
      await save('payout', w.pk, { verdict: 'unverified', detail: '缺 netCents 元数据,待人工核对' });
      checked++;
      continue;
    }
    // 币与小数位读**这笔单据上钉住的**(第二轮盘点 #1)。取不到 = 实例还在跑
    // 2026-09-02 之前的版本、或是那之前建的历史单 —— 判 unverified 交给人,
    // **不拿当前配置去猜**:猜对了是运气,猜错了是一条「该实例造假」的误报。
    if (!w.payoutTokenContract || w.payoutTokenDecimals == null) {
      await save('payout', w.pk, { verdict: 'unverified', detail: '单据上没有出款代币(实例版本较旧或历史单),待人工核对' });
      checked++;
      continue;
    }
    const netBaseUnits = BigInt(w.netCents) * 10n ** BigInt(Number(w.payoutTokenDecimals) - 2);
    const v = await verifyPayout({
      network: w.network as DepositNetwork, txHash: w.txHash, toAddress: w.toAddress, netBaseUnits,
      tokenContract: w.payoutTokenContract,
    });
    await save('payout', w.pk, v); checked++;
  }

  const tally = await reconTally(db, instanceId);
  return { checked, mismatches, ...tally };
}

// 三态计数(全量,不是本轮)。与上面两段选取查询同一套「候选」条件(不含 verdict 过滤),
// 按 verdict 分组:NULL = 待判(还没有任何结论),ok/mismatch/unverified 各自累计,
// deposit + payout 两类合并成 `objects`。放在 runRecon 内部一起查,免得调度层再拉一次
// instanceId 列表、多一趟 IO。
async function reconTally(db: PrismaClient, instanceId: string): Promise<CentralReconTally> {
  const rows = await db.$queryRaw<{ verdict: string | null; n: bigint }[]>`
    WITH dep AS (
      SELECT DISTINCT ON (pk) pk, payload FROM "CentralEvent"
      WHERE "instanceId" = ${instanceId} AND "table" = 'DepositOrder' AND pk <> '*'
      ORDER BY pk, seq DESC
    ),
    dep_elig AS (
      SELECT pk FROM dep
      WHERE payload->>'txHash' IS NOT NULL AND payload->>'network' IS NOT NULL
        AND payload->>'receivedBaseUnits' IS NOT NULL
        AND payload->>'status' IN ('CREDITED', 'CONFIRMING')
    ),
    pay AS (
      SELECT DISTINCT ON (pk) pk, payload FROM "CentralEvent"
      WHERE "instanceId" = ${instanceId} AND "table" = 'Transaction' AND pk <> '*'
      ORDER BY pk, seq DESC
    ),
    pay_elig AS (
      SELECT pk FROM pay
      WHERE payload->>'type' = 'WITHDRAWAL' AND payload->>'txHash' IS NOT NULL
        AND payload->>'network' IS NOT NULL AND payload->>'toAddress' IS NOT NULL
        AND payload->>'payoutStatus' IN ('SENT', 'CONFIRMED')
    ),
    objs AS (
      SELECT 'deposit' AS kind, pk FROM dep_elig
      UNION ALL
      SELECT 'payout' AS kind, pk FROM pay_elig
    )
    SELECT r.verdict AS verdict, count(*)::bigint AS n
    FROM objs
    LEFT JOIN "CentralRecon" r ON r."instanceId" = ${instanceId} AND r.kind = objs.kind AND r.pk = objs.pk
    GROUP BY r.verdict
  `;
  let consistent = 0, mismatched = 0, unresolvable = 0, pending = 0, objects = 0;
  for (const row of rows) {
    const n = Number(row.n);
    objects += n;
    if (row.verdict === 'ok') consistent += n;
    else if (row.verdict === 'mismatch') mismatched += n;
    else if (row.verdict === 'unverified') unresolvable += n;
    else pending += n; // NULL = 从未有过结论
  }
  return { consistent, mismatched, unresolvable, pending, objects };
}

// Under-reporting probe (spot check, NOT a continuous monitor): sum on-chain token
// inflow to a deposit address over a block window and compare with what the instance
// reported for that address. chain > reported → flow_gap alert.
export interface ProbeTokenRow {
  symbol: string;
  contract: string;
  chainBaseUnits: string;
  reportedBaseUnits: string;
  gap: boolean;
}

/**
 * 上报少了没有:把一个充值地址在某段区块里的**链上流入**与实例**上报的**对一遍。
 *
 * ── 2026-09-02 修了三处 ────────────────────────────────────────────────────
 * ① **只扫出款代币** —— 链上那一侧原来只查 `payoutToken.contract` 一个合约。
 *    出款和充值是两件事:出款每条链只走一个币,充值一条链收好几个。于是这个
 *    「专门用来抓上报少了」的探针,自己就长期少算了其余每一个币。
 * ② **不同币的最小单位被相加** —— USDT 6 位、DAI 18 位。两边都在做无意义的求和:
 *    1 个 DAI(1e18)会盖过 100 万个 USDT(1e12)。所以**按合约分别比**,
 *    base units 只在同一个代币内部可比。
 * ③ **上报里没有合约的行**(老实例)原来会被算进那个大合计。现在单独数出来,
 *    只要有一条,这一轮就**不下"漏报"的结论** —— 无法归属的金额既可能是漏报、
 *    也可能是我方没法把它对到哪个币上,而误报一次「疑漏报」等于诬告一个实例。
 */
export async function probeDepositAddress(db: PrismaClient, args: {
  instanceId: string; network: DepositNetwork; address: string; fromBlock: number; toBlock: number;
}): Promise<{ tokens: ProbeTokenRow[]; gap: boolean; unattributedReported: number }> {
  const rpc = provider(args.network);
  if (!rpc) throw new Error('无 RPC/非 EVM');
  const cfg = networkConfig(args.network);
  // **全部代币,含平台已停用的** —— 停用只是"玩家选不到",地址是永久的,
  // 老玩家照样会转过来,而这个探针问的正是"有没有转过来而没上报"。
  if (cfg.tokens.length === 0) return { tokens: [], gap: false, unattributedReported: 0 };
  const logs = await rpc.getLogs({
    address: cfg.tokens.map((t) => t.contract),
    topics: [TRANSFER_TOPIC, null, padAddr(args.address)],
    fromBlock: args.fromBlock,
    toBlock: args.toBlock,
  });
  const chainByContract = new Map<string, bigint>();
  for (const l of logs) {
    const k = l.address.toLowerCase();
    chainByContract.set(k, (chainByContract.get(k) ?? 0n) + BigInt(l.data));
  }

  // 上报侧**也按合约分组**。`tokenContract` 为空的行归到 null 桶里单独数。
  const rows = await db.$queryRaw<{ contract: string | null; sum: string }[]>`
    WITH last AS (
      SELECT DISTINCT ON (pk) pk, payload FROM "CentralEvent"
      WHERE "instanceId" = ${args.instanceId} AND "table" = 'DepositOrder' AND pk <> '*'
      ORDER BY pk, seq DESC
    )
    SELECT lower(payload->>'tokenContract') AS contract,
           COALESCE(SUM((payload->>'receivedBaseUnits')::numeric), 0)::text AS sum
    FROM last
    WHERE lower(payload->>'address') = ${args.address.toLowerCase()}
      AND payload->>'network' = ${args.network}
      AND payload->>'status' IN ('CREDITED', 'CONFIRMING')
    GROUP BY 1
  `;
  const reportedByContract = new Map<string, bigint>();
  let unattributedReported = 0;
  for (const r of rows) {
    if (!r.contract) { unattributedReported += 1; continue; }
    reportedByContract.set(r.contract, BigInt(r.sum));
  }

  const tokens: ProbeTokenRow[] = cfg.tokens.map((t) => {
    const k = t.contract.toLowerCase();
    const chain = chainByContract.get(k) ?? 0n;
    const reported = reportedByContract.get(k) ?? 0n;
    return {
      symbol: t.symbol, contract: t.contract,
      chainBaseUnits: chain.toString(), reportedBaseUnits: reported.toString(),
      // 有无法归属的上报金额时,**这一轮不下结论** —— 那笔钱可能正是这个币的。
      gap: unattributedReported === 0 && chain > reported,
    };
  });

  const gapped = tokens.filter((t) => t.gap);
  if (gapped.length > 0) {
    await db.centralAlert.create({
      data: {
        instanceId: args.instanceId, kind: 'flow_gap',
        detail: `${args.network} ${args.address} 区块 ${args.fromBlock}-${args.toBlock}:`
          + gapped.map((t) => `${t.symbol} 链上 ${t.chainBaseUnits} > 上报 ${t.reportedBaseUnits}`).join(';')
          + '(疑漏报)',
      },
    });
  }
  return { tokens, gap: gapped.length > 0, unattributedReported };
}
