// 对账页「卡单」计时锚实证 · 服务层 E2E(betting_test 专用)。
// 战役「对账优化」T27 第①段(实证,2026-09-26)+ 第②段(修复,2026-09-26)。
// 第②段起本脚本断言的是**修复后**的行为(D-487/D-488):充值线确认数没变就不写库;
// 待打款线的计时锚改成「有首次领取时刻就按它算,没有就退回 updatedAt」。
// 第①段那份"证明缺陷存在"的旧断言已按 L-190 全部翻转或删除(不许留判定写死 true 的「只记结论」行)。
//
// 依据:docs/inventory/audit-2026-09-15-对账.md 第 50 行(问题 #11)· 第 113–117 行(N-4 判据);
// PRD docs/prd/2026-09-22-reconciliation-system.md 第 220 行 / 第 853 行(B15)/ 第 889 行(「修前先实证」);
// 任务卡 docs/campaigns/2026-09-02-对账优化/task-27-计时锚实证.md。
//
// ── 三条线都按 `updatedAt` 算「卡了多久」,疑点是:有没有写入函数在**内容没变**时
//    也刷新了它,把这条线永久藏起来 ──────────────────────────────────────────────
//   · 充值长时间确认中:`route.ts:42` 的 `longConfirmingWhere`(局部变量,未导出 ——
//     照抄自那一行,第②段要抽出来)。疑点写入点:`src/lib/deposits.ts:697`
//     (`creditCryptoTransfer` 的 CONFIRMING 分支)。
//   · 卡在待打款:`payoutStuck.ts` 的 `stuckQueuedWhere`(已导出)。疑点写入点:
//     `src/lib/withdrawals.ts:973-975`(`claimQueuedPayouts` 的原子领取)。
//   · 已广播未确认(对照组,09-11 已修过):`payoutStuck.ts` 的 `stuckSentWhere`。
//     写入点 `src/integrations/payoutWatcher.ts:59-66`(`noteCheckIssue`,「内容没变就不写库」)。
//
// ── 载体 ──────────────────────────────────────────────────────────────────────
// 待打款线的「超时重领」与对照组的「核对一轮」都要当场查链(防双付探针 / 按哈希读回执),
// 起一个本地 JSON-RPC 桩(127.0.0.1),与 `e2e-payout-probe.ts` / `e2e-payout-disputed.ts` 同一套做法。
// 充值线的写入函数 `creditCryptoTransfer` 本身不发链上请求,不需要桩。
//
// 覆盖(先证明测量工具是对的,再看写入函数会不会把它冲掉):
//   Ⓐ 充值线:CONFIRMING 单 + `updatedAt` 调到 35 分钟前 → 基线数得到;用真实的
//      `creditCryptoTransfer` 跑一轮「确认数没变」→ 再判一次。
//   Ⓑ 待打款线:QUEUED 单 + `updatedAt` 调到 20 分钟前 → 基线数得到;用真实的
//      `claimQueuedPayouts`(签名器领单/续租)模拟「领了单、不回报」×3 轮(每轮先把
//      `payoutClaimedAt` 拨回 11 分钟前模拟 TTL 到期)→ 每轮判一次。
//   Ⓒ 对照组·已广播未确认:SENT 单,先用真实的 `checkOnePayout` 建立一条诊断话,
//      `updatedAt` 调到 35 分钟前 → 基线数得到;**同一条诊断话**再核一轮 → 断言
//      `updatedAt` 没被刷新、仍然数得到(09-11 已修过,这里应当是绿的)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-stuck-anchor-proof.ts
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant, onCleanup } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) { failed++; process.exitCode = 1; console.error(`✗ ${name}${detail ? ` — ${detail}` : ''}`); }
  else console.log(`✓ ${name}${detail ? ` — ${detail}` : ''}`);
}

// ── 页面实际用的阈值(照抄自 `src/app/api/admin/reconciliation/monitor/route.ts:22-24`;T29 从旧对账接口
//    `funds/route.ts` 搬到资金监控接口,旧接口 T18 已删。那三个是模块内 `const`,未导出;若把判定抽成公共函数,这里应改成 import)。
const STUCK_QUEUED_MIN = 15;
const STUCK_SENT_MIN = 30;
const LONG_CONFIRMING_MIN = 30;

const NETWORK = 'ARBITRUM_SEPOLIA' as const;
const CHAIN_ID = '0x66eee'; // 421614
const HEAD = 1000;
const BLOCK_SEC = 12;
const TREASURY = '0x94eB47559340e60828c747c058ff661B803A96FB';
// 全小写:`ethers.getAddress` 只在**混合大小写**时做 EIP-55 校验,混错了会直接抛
// (探针的 try/catch 会把它吞成「查不了」,表现和本单要测的东西长得一模一样 ——
// 这里当场撞到过一次,详见「实证结论.md」自曝)。
const PAYEE_W = '0x' + '00'.repeat(19) + '01'; // 待打款线收款地址
const PAYEE_C = '0x' + '00'.repeat(19) + '02'; // 对照组收款地址
const DEP_ADDR = '0x' + '00'.repeat(19) + '03'; // 充值线收款地址(本租户名下)
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const lc = (s: string) => s.toLowerCase();
const pad = (addr: string) => '0x' + lc(addr).replace(/^0x/, '').padStart(64, '0');
const hex = (n: number | bigint) => '0x' + BigInt(n).toString(16);
const word = (n: bigint) => '0x' + n.toString(16).padStart(64, '0');
const blockHashOf = (n: number) => '0x' + n.toString(16).padStart(64, '0');
const nowSec = () => Math.floor(Date.now() / 1000);
const tsOf = (n: number) => nowSec() - (HEAD - n) * BLOCK_SEC;
const ago = (min: number) => new Date(Date.now() - min * 60_000);

// ── 本地 JSON-RPC 桩 ──────────────────────────────────────────────────────────
// 待打款线的超时重领探针只需要「查了,啥也没有」(`eth_getLogs` 恒空)——
// 3 轮「领了单、不回报」不该有任何一轮认领到不存在的转账。
// 对照组走的是「按哈希读回执」(`eth_getTransactionReceipt`),回执内容由 `receipts` 控制。
type StubReceipt = { block: number; status?: 0 | 1 };
const receipts = new Map<string, StubReceipt>();

function handle(req: { method: string; params?: unknown[]; id: unknown }): unknown {
  const p = (req.params ?? []) as unknown[];
  switch (req.method) {
    case 'eth_chainId': return CHAIN_ID;
    case 'eth_blockNumber': return hex(HEAD);
    case 'eth_getBlockByNumber': {
      const n = Number(BigInt(String(p[0])));
      return { number: hex(n), timestamp: hex(tsOf(n)), hash: blockHashOf(n), parentHash: '0x' + '00'.repeat(32) };
    }
    case 'eth_getLogs': return []; // 探针恒查不到候选转账(claim 判定:action=proceed)
    case 'eth_getTransactionReceipt': {
      const hashArg = String(p[0]);
      const r = receipts.get(lc(hashArg));
      if (!r) return null; // 没进块
      return {
        transactionHash: hashArg, blockHash: blockHashOf(r.block), blockNumber: hex(r.block), transactionIndex: '0x0',
        from: TREASURY, to: '0x' + '00'.repeat(20), contractAddress: null,
        gasUsed: '0xc350', cumulativeGasUsed: '0xc350', effectiveGasPrice: '0x3b9aca00',
        logsBloom: '0x' + '00'.repeat(256), status: hex(r.status ?? 1), type: '0x2',
        logs: [], // Ⓒ 用「整笔交易里没有任何代币转账」这个 noTransfer 诊断话,内容恒定、不掺时间/确认数
      };
    }
    default: throw new Error(`桩不认识 ${req.method}`);
  }
}

function startStub(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body) as { method: string; params?: unknown[]; id: unknown } | Array<{ method: string; params?: unknown[]; id: unknown }>;
        const reply = (r: { method: string; params?: unknown[]; id: unknown }) => {
          try { return { jsonrpc: '2.0', id: r.id, result: handle(r) }; }
          catch (e) { return { jsonrpc: '2.0', id: r.id, error: { code: -32000, message: (e as Error).message } }; }
        };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(Array.isArray(parsed) ? parsed.map(reply) : reply(parsed)));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
  });
}

async function main() {
  const stub = await startStub();
  onCleanup('本地 RPC 桩', async () => stub.close());
  process.env.RPC_URL_ARBSEPOLIA = stub.url; // 必须在 import 业务模块之前
  process.env.PAYOUT_PROBE_MAX_BLOCKS = '5000';
  const { prisma } = await import('../src/lib/prisma');
  const { networkConfig } = await import('../src/lib/networks');
  const { setTreasuryAddresses } = await import('../src/lib/custody');
  const { claimQueuedPayouts } = await import('../src/lib/withdrawals');
  const { checkOnePayout } = await import('../src/integrations/payoutWatcher');
  const { findStuckQueued, findStuckSent, stuckQueuedWhere, countStuckQueued } = await import('../src/lib/payoutStuck');
  const { longConfirmingWhere } = await import('../src/lib/depositStuck');
  const { payoutBaseUnits } = await import('../src/lib/fundsMath');
  const { creditCryptoTransfer } = await import('../src/lib/deposits');

  const cfg = networkConfig(NETWORK);
  check('前置:链登记表拿到的是桩地址(env 在 import 前注入)', cfg.rpcUrl === stub.url, cfg.rpcUrl);
  check('前置:出款代币已配置', !!cfg.payoutToken);
  if (failed) throw new Error('前置检查未过,停止(runE2E 的用户只许抛错,不许自己 process.exit)');
  const token = cfg.payoutToken!;
  const base = (netCents: bigint) => payoutBaseUnits(netCents, token.decimals);

  // 页面实际用的判定(第②段抽出,route.ts 与这里调同一份:`src/lib/depositStuck.ts`)。
  const longConfirmingCount = (tenantId: string, olderThan: Date) =>
    prisma.depositOrder.count({ where: longConfirmingWhere({ tenantId }, olderThan) });

  const slug = `stuck-anchor-${Date.now().toString(36)}`;
  const T = await prisma.tenant.create({ data: { slug, name: 'Stuck Anchor Proof E2E', config: {} } });
  trackTenant(T.id);
  const u = await prisma.user.create({ data: { tenantId: T.id, username: `${slug}-p0`, passwordHash: 'x'.repeat(60) } });
  await setTreasuryAddresses(T.id, 'EVM', [TREASURY]);
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: T.id } });

  // ════════════════════════════════════════════════════════════════════════
  // Ⓐ 充值线:长时间确认中(修复后:确认数没变就不写库)
  // ════════════════════════════════════════════════════════════════════════
  await prisma.depositAddress.create({
    data: { tenantId: T.id, userId: u.id, family: 'EVM', address: DEP_ADDR, derivationIndex: 9001, watchUntil: new Date(Date.now() + 3_600_000) },
  });
  const DEP_TX_HASH = '0x' + 'a1'.repeat(32);
  // 留出「+1 confirmations 仍停在 CONFIRMING」的余量(下面 Cell 3 要用)—— 只留 1 的话
  // depConfirmations+1 会撞到 cfg.confirmations、误入「已入账」分支,详见下方前置断言。
  const depConfirmations = Math.max(0, cfg.confirmations - 2);
  const depBaseUnits = 100n * (10n ** BigInt(token.decimals)); // ~100 个代币,远高于最低充值额
  check('Ⓐ前置:确认数留有能 +1 的余量(否则 Cell 3 会误入已入账分支)', depConfirmations + 1 < cfg.confirmations,
    `depConfirmations=${depConfirmations} cfg.confirmations=${cfg.confirmations}`);
  // 第一次调用:真实写入函数建单(建立夹具,走的是「订单不存在」的 create 分支,
  // 不是本单要测的「写不写」判定——那道判定只在订单已存在时才生效)。
  const r0 = await creditCryptoTransfer({
    network: NETWORK, token, txHash: DEP_TX_HASH, logIndex: 0, toAddress: DEP_ADDR, baseUnits: depBaseUnits, confirmations: depConfirmations,
  });
  check('Ⓐ前置:第一次扫到时建单为 CONFIRMING(确认数不够)', r0.status === 'confirming', JSON.stringify(r0));
  const depOrderCreated = await prisma.depositOrder.findFirstOrThrow({ where: { tenantId: T.id, txHash: DEP_TX_HASH } });
  await prisma.depositOrder.update({ where: { id: depOrderCreated.id }, data: { updatedAt: ago(LONG_CONFIRMING_MIN + 5) } });
  // 回拨时间之后**重新读一次**作为「刷新前」的基线(2 节第 5 条)—— 拿回拨之前的旧值
  // (`depOrderCreated`)去跟 Cell2 之后比较,两者的差就只剩"回拨"这一下,而不是本单要测的写入。
  const depOrder0 = await prisma.depositOrder.findUniqueOrThrow({ where: { id: depOrderCreated.id } });

  const depBaselineCount = await longConfirmingCount(T.id, ago(LONG_CONFIRMING_MIN));
  check('Ⓐ基线:没有任何后续写入时,卡单线数得到这张 CONFIRMING 单', depBaselineCount === 1, `count=${depBaselineCount}`);

  // ── Cell 1:CREATED → CONFIRMING 必须照写(状态变了,不是「内容没变」那一格)──────
  // 生产上目前没有一条路径会先建出 CREATED 的加密订单(`createDepositOrder` 对加密币种直接
  // 拒绝),line 696 的 CREATED 分支是给「人工补记/加密确认到账」这类未来入口留的防线
  // (money-and-ledger.md「人工入账」表:加密确认到账只许 CREATED/CONFIRMING)。这里直接
  // 造一条 CREATED 行来喂这一格,不经过真实建单入口。
  const DEP_TX_HASH_CREATED = '0x' + 'b2'.repeat(32);
  const createdOrder = await prisma.depositOrder.create({
    data: {
      tenantId: T.id, userId: u.id, method: 'CRYPTO', channel: NETWORK.toLowerCase(), externalId: `${DEP_TX_HASH_CREATED}:0`,
      status: 'CREATED', address: DEP_ADDR, network: NETWORK, tokenContract: token.contract,
      txHash: DEP_TX_HASH_CREATED, logIndex: 0, receivedBaseUnits: depBaseUnits,
      requestedCurrency: token.symbol, requestedAmount: '100', confirmations: 0,
    },
  });
  const r0b = await creditCryptoTransfer({
    network: NETWORK, token, txHash: DEP_TX_HASH_CREATED, logIndex: 0, toAddress: DEP_ADDR, baseUnits: depBaseUnits, confirmations: depConfirmations,
  });
  check('Ⓐ Cell1:CREATED→CONFIRMING 这一轮仍是 confirming', r0b.status === 'confirming', JSON.stringify(r0b));
  const createdAfter = await prisma.depositOrder.findUniqueOrThrow({ where: { id: createdOrder.id } });
  check('Ⓐ Cell1:CREATED→CONFIRMING 必须照写(状态字段真的变了)', createdAfter.status === 'CONFIRMING', createdAfter.status);
  check('Ⓐ Cell1:CREATED→CONFIRMING 这一写确实碰了 updatedAt', createdAfter.updatedAt.getTime() !== createdOrder.updatedAt.getTime(),
    `${createdOrder.updatedAt.toISOString()} → ${createdAfter.updatedAt.toISOString()}`);

  // ── Cell 2:确认数没变 → 不写(D-487 的修法本体)────────────────────────────────
  const r1 = await creditCryptoTransfer({
    network: NETWORK, token, txHash: DEP_TX_HASH, logIndex: 0, toAddress: DEP_ADDR, baseUnits: depBaseUnits, confirmations: depConfirmations,
  });
  check('Ⓐ Cell2:「确认数没变」那一轮仍然是 confirming(不是误判成别的分支)', r1.status === 'confirming', JSON.stringify(r1));
  const depOrder1 = await prisma.depositOrder.findUniqueOrThrow({ where: { id: depOrder0.id } });
  check('Ⓐ Cell2:「确认数没变」之后 updatedAt 没被刷新(不写)', depOrder1.updatedAt.getTime() === depOrder0.updatedAt.getTime(),
    `${depOrder0.updatedAt.toISOString()} → ${depOrder1.updatedAt.toISOString()}`);
  const depAfterCell2 = await longConfirmingCount(T.id, ago(LONG_CONFIRMING_MIN));
  check('Ⓐ Cell2:「确认数没变」之后卡单线仍数得到这张单(count=1)—— 证实修复', depAfterCell2 === 1, `count=${depAfterCell2}`);

  // ── Cell 3:确认数 +1 → 照写,计时重置(确认数真的推进了,不该继续算「卡住」)────────
  const r2 = await creditCryptoTransfer({
    network: NETWORK, token, txHash: DEP_TX_HASH, logIndex: 0, toAddress: DEP_ADDR, baseUnits: depBaseUnits, confirmations: depConfirmations + 1,
  });
  check('Ⓐ Cell3:「确认数 +1」这一轮仍是 confirming(还没到所需确认数)', r2.status === 'confirming', JSON.stringify(r2));
  const depOrder2 = await prisma.depositOrder.findUniqueOrThrow({ where: { id: depOrder0.id } });
  check('Ⓐ Cell3:「确认数 +1」这一写确实碰了 updatedAt', depOrder2.updatedAt.getTime() !== depOrder1.updatedAt.getTime(),
    `${depOrder1.updatedAt.toISOString()} → ${depOrder2.updatedAt.toISOString()}`);
  const depAfterCell3 = await longConfirmingCount(T.id, ago(LONG_CONFIRMING_MIN));
  check('Ⓐ Cell3:「确认数 +1」之后卡单线数不到它了(计时重置)', depAfterCell3 === 0, `count=${depAfterCell3}`);

  // ════════════════════════════════════════════════════════════════════════
  // Ⓑ 待打款线:QUEUED / STALLED,模拟「领了单、不回报」×3 轮(修复后:计时锚改成
  // 首次领取时刻,没有就退回 updatedAt —— D-488 PO 选 A)
  // ════════════════════════════════════════════════════════════════════════
  const wdNetCents = 5000n; // $50 净额
  const W = await prisma.transaction.create({
    data: {
      tenantId: T.id, userId: u.id, type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: wdNetCents,
      network: NETWORK, toAddress: PAYEE_W, payoutTokenContract: token.contract, payoutTokenDecimals: token.decimals,
      metadata: { netCents: wdNetCents.toString(), feeCents: '0' }, payoutStatus: 'QUEUED',
    } as never,
  });
  await prisma.transaction.update({ where: { id: W.id }, data: { updatedAt: ago(STUCK_QUEUED_MIN + 5) } });
  const wdRow = () => prisma.transaction.findUniqueOrThrow({ where: { id: W.id }, select: { updatedAt: true, payoutClaimedAt: true, payoutFirstClaimedAt: true, payoutStatus: true } });
  const wdStuck = async () => (await findStuckQueued({ tenantId: T.id }, ago(STUCK_QUEUED_MIN), new Date())).some((t) => t.id === W.id);

  // 基线:从没被领过,退回 updatedAt 判定 —— 修法没有改这一格。
  check('Ⓑ基线:没有任何后续写入时,卡单线数得到这张 QUEUED 单(从没被领过,按 updatedAt 算)', await wdStuck());

  // ── 第 1 轮:真正的「首次领取」── 一发生,锚就从 updatedAt 切到 payoutFirstClaimedAt ──
  let won = await claimQueuedPayouts(T.id, 20);
  check('Ⓑ第 1 轮:签名器真的领到了这一单(首次)', won.some((x) => x.id === W.id), won.map((x) => x.id).join(','));
  let wdAfterClaim1 = await wdRow();
  check('Ⓑ第 1 轮:写入了首次领取时刻', wdAfterClaim1.payoutFirstClaimedAt !== null);
  check('Ⓑ第 1 轮之后:刚领到手、锚是新的,卡单线数不到它了(新语义:不再看 updatedAt)', !(await wdStuck()));

  // 把「首次领取」backdate 成 20 分钟前 —— 模拟这一单其实早就被领过、只是一直没回报
  // (production 里 payoutFirstClaimedAt 只在第一次写,之后永不再变;这里用 backdate
  // 复现"已经卡了很久"的稳态,而不是等真实时间流逝)。TTL(10 分钟)也一并调过期,
  // 让下面的重新认领能真的抢到这一行。
  const firstClaimedBackdated = ago(STUCK_QUEUED_MIN + 5);
  await prisma.transaction.update({ where: { id: W.id }, data: { payoutFirstClaimedAt: firstClaimedBackdated, payoutClaimedAt: ago(11) } });
  check('Ⓑ backdate 首次领取到 20 分钟前之后:卡单线数得到了(按首次领取算)', await wdStuck());

  // ── 第 2、3 轮:TTL 到期、签名器仍没回报,反复被重新认领 ──────────────────────
  // 核心断言:重新认领只碰 payoutClaimedAt(续租),绝不碰 payoutFirstClaimedAt(D-487/T27a
  // 的 bug 正是把「续租刷新了 updatedAt」当成了计时基准,导致真卡住的单被判定成"刚好")。
  for (let round = 2; round <= 3; round++) {
    const before = await wdRow();
    won = await claimQueuedPayouts(T.id, 20);
    check(`Ⓑ第 ${round} 轮:签名器真的(重新)领到了这一单`, won.some((x) => x.id === W.id), won.map((x) => x.id).join(','));
    const after = await wdRow();
    check(`Ⓑ第 ${round} 轮:首次领取时刻不许被重新认领改写(旧 bug 的镜像)`,
      after.payoutFirstClaimedAt!.getTime() === firstClaimedBackdated.getTime(),
      `${firstClaimedBackdated.toISOString()} → ${after.payoutFirstClaimedAt?.toISOString()}`);
    check(`Ⓑ第 ${round} 轮:领单/续租仍然刷新了 updatedAt(写入本身没有被关掉,只是不再影响判定)`,
      after.updatedAt.getTime() !== before.updatedAt.getTime(),
      `${before.updatedAt.toISOString()} → ${after.updatedAt.toISOString()}`);
    const stillStuck = await wdStuck();
    check(`Ⓑ第 ${round} 轮之后:卡单线仍数得到它 —— 证实修复(旧代码这里会变 false)`, stillStuck, `stuck=${stillStuck}`);
    if (round < 3) await prisma.transaction.update({ where: { id: W.id }, data: { payoutClaimedAt: ago(11) } }); // 让下一轮 TTL 再次过期,不碰 payoutFirstClaimedAt
  }
  const wdFinalStuck = await wdStuck();
  check('Ⓑ结论:三轮「领了单、不回报」之后卡单线仍数得到它 —— 证实修复', wdFinalStuck, `stuck=${wdFinalStuck}`);

  // ── 静态三格(与「先证明测量工具是对的」交叉核验,行为断言同样在 e2e-payout-probe ⑤)──
  const W_NEVER = await prisma.transaction.create({
    data: { tenantId: T.id, userId: u.id, type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: wdNetCents,
      network: NETWORK, toAddress: PAYEE_W, payoutTokenContract: token.contract, payoutTokenDecimals: token.decimals,
      metadata: { netCents: wdNetCents.toString(), feeCents: '0' }, payoutStatus: 'QUEUED', updatedAt: ago(STUCK_QUEUED_MIN + 1) } as never,
  });
  const W_BACKOFF = await prisma.transaction.create({
    data: { tenantId: T.id, userId: u.id, type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: wdNetCents,
      network: NETWORK, toAddress: PAYEE_W, payoutTokenContract: token.contract, payoutTokenDecimals: token.decimals,
      metadata: { netCents: wdNetCents.toString(), feeCents: '0' }, payoutStatus: 'QUEUED',
      payoutFirstClaimedAt: ago(STUCK_QUEUED_MIN + 5), payoutRetryAt: new Date(Date.now() + 10 * 60_000) } as never,
  });
  const W_FRESH = await prisma.transaction.create({
    data: { tenantId: T.id, userId: u.id, type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: wdNetCents,
      network: NETWORK, toAddress: PAYEE_W, payoutTokenContract: token.contract, payoutTokenDecimals: token.decimals,
      metadata: { netCents: wdNetCents.toString(), feeCents: '0' }, payoutStatus: 'QUEUED',
      payoutFirstClaimedAt: ago(STUCK_QUEUED_MIN - 1) } as never,
  });
  const staticIds = (await findStuckQueued({ tenantId: T.id }, ago(STUCK_QUEUED_MIN), new Date())).map((t) => t.id);
  check('Ⓑ静态格:从没被领过、updatedAt 超时 → 在列', staticIds.includes(W_NEVER.id));
  check('Ⓑ静态格:退避中(即使首次领取早已超时)→ 不在列', !staticIds.includes(W_BACKOFF.id));
  check('Ⓑ静态格:首次领取不到 15 分钟 → 不在列', !staticIds.includes(W_FRESH.id));

  // ── D-496(2026-09-27,指挥官退回重做):列表必须与 stuckQueuedWhere 派生的真计数 /
  // 直接查询**恒等**,不许各算各的 —— `findStuckQueued` 手写第二份等价条件的形态是
  // 「今天恰好等价,下一个人改 stuckQueuedWhere 时长条件时列表不会跟」。同一组夹具
  // (已领 W、从没被领过 W_NEVER、退避中 W_BACKOFF)下:
  //   · 列表条数(夹具量 < 30,take 不生效)必须等于 countStuckQueued;
  //   · 列表 id 集合必须等于按 stuckQueuedWhere 直接 findMany 出来的 id 集合。
  const anchorNow = new Date();
  const anchorOlderThan = ago(STUCK_QUEUED_MIN);
  const listRows = await findStuckQueued({ tenantId: T.id }, anchorOlderThan, anchorNow);
  const listIds = listRows.map((t) => t.id).sort();
  const trueCount = await countStuckQueued({ tenantId: T.id }, anchorOlderThan, anchorNow);
  check('D-496:列表条数与 countStuckQueued 相等(同一组夹具、同一个 now)', listRows.length === trueCount,
    `list=${listRows.length} count=${trueCount}`);
  const directRows = await prisma.transaction.findMany({
    where: stuckQueuedWhere({ tenantId: T.id }, anchorOlderThan, anchorNow), select: { id: true },
  });
  const directIds = directRows.map((t) => t.id).sort();
  check('D-496:列表 id 集合与按 stuckQueuedWhere 直接 findMany 出来的集合相同(两路查询没有各算各的)',
    listIds.length === directIds.length && listIds.every((id, i) => id === directIds[i]),
    `list=[${listIds.join(',')}] direct=[${directIds.join(',')}]`);

  // ════════════════════════════════════════════════════════════════════════
  // Ⓒ 对照组 · 已广播未确认(09-11 已修过,预期仍然是绿的)
  // ════════════════════════════════════════════════════════════════════════
  const S_TX_HASH = '0x' + 'c3'.repeat(32);
  const OK_BLOCK = HEAD - cfg.confirmations - 5;
  receipts.set(lc(S_TX_HASH), { block: OK_BLOCK }); // 进了块、没有任何转账 → noTransfer 诊断(内容恒定)
  const sNetCents = 3300n;
  const S = await prisma.transaction.create({
    data: {
      tenantId: T.id, userId: u.id, type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: sNetCents,
      network: NETWORK, toAddress: PAYEE_C, txHash: S_TX_HASH, payoutTokenContract: token.contract, payoutTokenDecimals: token.decimals,
      metadata: { netCents: sNetCents.toString(), feeCents: '0', payoutCurrency: token.symbol }, payoutStatus: 'SENT',
    } as never,
  });
  const sArg = () => prisma.transaction.findUniqueOrThrow({ where: { id: S.id } })
    .then((row) => ({ id: row.id, tenantId: T.id, network: NETWORK, toAddress: PAYEE_C, txHash: S_TX_HASH, metadata: row.metadata, tokenContract: token.contract, tokenDecimals: token.decimals }));
  const sStuck = () => findStuckSent({ tenantId: T.id }, ago(STUCK_SENT_MIN)).then((rows) => rows.some((t) => t.id === S.id));

  // 第一次核对:建立诊断话(内容从无到有,这本身就是合法变化,不是本单要证的那一轮)。
  const res0 = await checkOnePayout(await sArg(), base(sNetCents), tenant);
  check('Ⓒ前置:第一次核对判定为「内容不符」', res0.kind === 'issue', JSON.stringify(res0));
  const sAfterFirst = await prisma.transaction.findUniqueOrThrow({ where: { id: S.id } });
  const noteFirst = String((sAfterFirst.metadata as Record<string, unknown>).payoutCheckNote ?? '');
  check('Ⓒ前置:诊断话点名「没有任何代币转账」', /没有任何代币转账/.test(noteFirst), noteFirst);

  const backdateTo = ago(STUCK_SENT_MIN + 5);
  await prisma.transaction.update({ where: { id: S.id }, data: { updatedAt: backdateTo } });
  check('Ⓒ基线:没有任何后续写入时,卡单线数得到这张 SENT 单', await sStuck());

  // 「内容没变」的一轮:同一笔交易,读出的诊断话与上一轮完全相同。
  const res1 = await checkOnePayout(await sArg(), base(sNetCents), tenant);
  check('Ⓒ「内容没变」的一轮仍判定为「内容不符」(不是变成别的分支)', res1.kind === 'issue', JSON.stringify(res1));
  const sAfterSecond = await prisma.transaction.findUniqueOrThrow({ where: { id: S.id } });
  check('Ⓒ「内容没变」的一轮之后,updatedAt 一毫秒没变(09-11 的「内容没变就不写库」)',
    sAfterSecond.updatedAt.getTime() === backdateTo.getTime(), `${backdateTo.toISOString()} → ${sAfterSecond.updatedAt.toISOString()}`);
  const sFinalStuck = await sStuck();
  check('Ⓒ结论:「内容没变」的一轮之后卡单线仍然数得到 —— 对照组维持绿', sFinalStuck, `stuck=${sFinalStuck}`);

  console.log(failed ? `\n计时锚实证 E2E:${failed} 条失败\n` : '\n计时锚实证 E2E:全部通过\n');
}

runE2E(main, '计时锚实证 E2E');
