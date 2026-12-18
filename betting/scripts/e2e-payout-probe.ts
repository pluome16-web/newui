// 出款探针 + 对账页卡单线 · 服务层 E2E(betting_test 专用;2026-09-04 验收 D1/D6 后补)。
//
// ── 为什么单独一个脚本 ────────────────────────────────────────────────────
// 探针(`findExistingPayoutTx`)要真发 JSON-RPC。这里起一个**本地 JSON-RPC 桩**(127.0.0.1),
// 桩上的 Transfer 日志由用例控制 —— 于是「同地址上一笔真实付款会不会被认成新单」这类判定
// 第一次有了会红的载体(验收 §5.4 的复现脚本形状)。
// 桩地址只能走 env(`RPC_URL_ARBSEPOLIA`):租户后台的 RPC 入口有出站地址闸,拒回环地址,
// 而链登记表在**模块加载时**读 env —— 所以先起桩、再 `import()` 业务模块,顺序不能反。
//
// 覆盖:
//   ① 时间/块高下限:领取之前的旧付款(同地址、同币、金额够)**不认领** → 单子照常交签名器
//   ② txHash 占用:探到的转账已是本租户另一笔提现的付款 → 不认领,审计留痕,照常交签名器
//   ③ 只认等额:比应付多的转账不认领、照常交签名器;领取之后、未被占用的**等额**转账 → 认领成 SENT,不交签名器
//   ④ 首次领取时刻:首次领取写入;release 只盖 payoutClaimedAt 哨兵,不动它
//   ⑤ 卡单线(D6):喂四种单看谁在列 —— retryAt 为空的 STALLED 必须在;退避中的不在
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const NETWORK = 'ARBITRUM_SEPOLIA' as const;
const CHAIN_ID = '0x66eee'; // 421614
const HEAD = 1000;
const BLOCK_SEC = 12;
const TREASURY = '0x94eB47559340e60828c747c058ff661B803A96FB';
const PAYEE = '0x000000000000000000000000000000000000dEaD';
const TX_A = '0x' + '11'.repeat(32); // 上一笔已完成付款
const TX_NEW = '0x' + '22'.repeat(32); // 一笔真的丢了回报的付款
// 一笔**没有任何提现记着**的旧转账(比如运营手工从金库给这个地址转过一次):
// ① 必须用它 —— 用 TX_A 的话占用检查会先拦住,时间下限那道闸根本走不到(证伪时撞到,纪律 ②‴)。
const TX_OLD = '0x' + '33'.repeat(32);
// 一笔金库打给这个地址、**比应付多**的转账(③):超时重领只认等额,它必须不被认成这一单的付款。
const TX_BIG = '0x' + '44'.repeat(32);
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = (addr: string) => '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const hex = (n: number | bigint) => '0x' + BigInt(n).toString(16);

// 块时间模型:块 n 的时间戳 = 现在 − (HEAD − n) × 12s。桩按 fromBlock/toBlock 过滤日志(探针靠范围排除旧块)。
type StubLog = { block: number; txHash: string; amount: bigint };
let logs: StubLog[] = [];
const nowSec = () => Math.floor(Date.now() / 1000);
const tsOf = (n: number) => nowSec() - (HEAD - n) * BLOCK_SEC;
const rpcCalls: string[] = [];

function handle(req: { method: string; params?: unknown[]; id: unknown }) {
  rpcCalls.push(req.method);
  const p = (req.params ?? []) as unknown[];
  switch (req.method) {
    case 'eth_chainId': return CHAIN_ID;
    case 'eth_blockNumber': return hex(HEAD);
    case 'eth_getBlockByNumber': {
      const n = Number(BigInt(String(p[0])));
      return { number: hex(n), timestamp: hex(tsOf(n)), hash: '0x' + n.toString(16).padStart(64, '0'), parentHash: '0x' + '00'.repeat(32) };
    }
    case 'eth_getLogs': {
      const f = p[0] as { fromBlock: string; toBlock: string };
      const from = Number(BigInt(f.fromBlock)); const to = Number(BigInt(f.toBlock));
      return logs.filter((l) => l.block >= from && l.block <= to).map((l, i) => ({
        address: '0x' + 'ab'.repeat(20), blockHash: '0x' + l.block.toString(16).padStart(64, '0'), blockNumber: hex(l.block),
        data: '0x' + l.amount.toString(16).padStart(64, '0'), logIndex: hex(i), removed: false,
        topics: [TRANSFER_TOPIC, pad(TREASURY), pad(PAYEE)], transactionHash: l.txHash, transactionIndex: '0x0',
      }));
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
          catch (e) { return { jsonrpc: '2.0', id: r.id, error: { code: -32601, message: (e as Error).message } }; }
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
  process.env.RPC_URL_ARBSEPOLIA = stub.url; // 必须在 import 业务模块之前
  process.env.PAYOUT_PROBE_MAX_BLOCKS = '5000';
  const { prisma } = await import('../src/lib/prisma');
  const { networkConfig } = await import('../src/lib/networks');
  const { setTreasuryAddresses } = await import('../src/lib/custody');
  const { claimQueuedPayouts, releasePayoutClaim } = await import('../src/lib/withdrawals');
  const { findStuckQueued } = await import('../src/lib/payoutStuck');
  const { payoutBaseUnits } = await import('../src/lib/fundsMath');

  const cfg = networkConfig(NETWORK);
  check('前置:链登记表拿到的是桩地址(env 在 import 前注入)', cfg.rpcUrl === stub.url, `${cfg.rpcUrl}`);
  check('前置:出款代币已配置', !!cfg.payoutToken);
  if (failed) { stub.close(); process.exit(1); }
  const token = cfg.payoutToken!;
  const NET_CENTS = 5000n; // $50 净额
  const need = payoutBaseUnits(NET_CENTS, token.decimals);
  const enough = need + need / 5n; // 60 USDC:比净额多 —— 超时重领只认等额,这类转账必须不被认领(③)

  const slug = `pp-e2e-${Date.now().toString(36)}`;
  const tenant = await prisma.tenant.create({ data: { slug, name: 'Payout Probe E2E', config: {} } });
  try {
    const u = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-p0`, passwordHash: 'x'.repeat(60) } });
    await setTreasuryAddresses(tenant.id, 'EVM', [TREASURY]);
    const mkTx = (over: Record<string, unknown>) => prisma.transaction.create({ data: {
      tenantId: tenant.id, userId: u.id, type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: 5200n,
      network: NETWORK, toAddress: PAYEE, payoutTokenContract: token.contract, payoutTokenDecimals: token.decimals,
      metadata: { netCents: NET_CENTS.toString(), feeCents: '200' }, payoutStatus: 'QUEUED', ...over,
    } as never });
    const row = (id: string) => prisma.transaction.findUniqueOrThrow({ where: { id }, select: { payoutStatus: true, txHash: true, payoutClaimedAt: true, payoutFirstClaimedAt: true } });
    const stale = { payoutClaimedAt: new Date(0), payoutFirstClaimedAt: new Date(Date.now() - 5 * 60_000), payoutAttempts: 1 };

    // 提现 A:上一笔已完成的付款(同地址),txHash=TX_A,logRef 已绑
    await mkTx({ status: 'COMPLETED', payoutStatus: 'CONFIRMED', txHash: TX_A, payoutLogRef: `${NETWORK}:${TX_A}:0` });
    // 提现 B:签名器广播前失败过一次 → release 后的形态(哨兵 + 首次领取 5 分钟前)
    const B = await mkTx(stale);

    // ── ① 旧付款不认领(时间/块高下限)────────────────────────────────────────
    // 金额必须**等额**(2026-09-11):超时重领现在只认等额(PRD payout-disputed §3.6),
    // 用 60 的话金额这一维先把它挡掉,时间下限那道闸根本走不到(纪律 ②‴)。
    logs = [{ block: 700, txHash: TX_OLD, amount: need }]; // 60 分钟前、无单记着的一笔等额真实转账
    let won = await claimQueuedPayouts(tenant.id, 20);
    let rb = await row(B.id);
    check('①领取前的旧付款不被认成新单:B 照常交签名器', won.some((p) => p.id === B.id) && rb.payoutStatus === 'QUEUED' && rb.txHash === null,
      `handed=${won.some((p) => p.id === B.id)} ${rb.payoutStatus}/${rb.txHash}`);
    check('①探针真的走到了链上(桩收到 eth_getLogs 与块时间戳查询)', rpcCalls.includes('eth_getLogs') && rpcCalls.includes('eth_getBlockByNumber'), rpcCalls.join(','));
    check('④已有首次领取时刻的单,再领取不改写它', rb.payoutFirstClaimedAt!.getTime() === stale.payoutFirstClaimedAt.getTime());

    // ── ② 已被占用的 txHash 不认领 ──────────────────────────────────────────
    await prisma.transaction.update({ where: { id: B.id }, data: stale });
    // 等额的理由同 ①:非等额会被金额口径先挡住,占用检查就走不到。
    logs = [{ block: 990, txHash: TX_A, amount: need }]; // 时间对得上、金额等额,但 TX_A 是 A 的付款
    rpcCalls.length = 0;
    won = await claimQueuedPayouts(tenant.id, 20);
    rb = await row(B.id);
    const skipped = await prisma.auditLog.findFirst({ where: { tenantId: tenant.id, action: 'payout.recover.skipped', targetId: B.id } });
    check('②探到的转账已是另一笔提现的付款:不认领、B 照常交签名器', won.some((p) => p.id === B.id) && rb.payoutStatus === 'QUEUED' && rb.txHash === null,
      `${rb.payoutStatus}/${rb.txHash}`);
    check('②占用跳过有审计留痕', skipped !== null && /另一笔/.test(String((skipped?.metadata as Record<string, unknown>)?.note ?? '')));

    // ── ③ 超时重领只认**等额**(PRD payout-disputed §3.6,2026-09-11 改)──────────────
    // 这一步原来用 60(> 应付 50)并断言「认领成 SENT」—— 那正是 2026-09-03 两次误认领的形态:
    // $1000 的水龙头转账被认成一笔 $88 提现、$44 的付款被认成 $33 单。签名器按净额原样转账、一分不多,
    // 金额不等的转账不可能是它发的。所以拆成两条:比应付多的不认领、照常交签名器;等额的才恢复。
    await prisma.transaction.update({ where: { id: B.id }, data: stale });
    logs = [{ block: 990, txHash: TX_BIG, amount: enough }];
    won = await claimQueuedPayouts(tenant.id, 20);
    rb = await row(B.id);
    check('③链上只有一笔比应付多的金库转账:不认领,B 照常交签名器(9 月 3 日误认领的形态)', won.some((p) => p.id === B.id) && rb.payoutStatus === 'QUEUED' && rb.txHash === null,
      `handed=${won.some((p) => p.id === B.id)} ${rb.payoutStatus}/${rb.txHash}`);
    await prisma.transaction.update({ where: { id: B.id }, data: stale });
    logs = [{ block: 990, txHash: TX_NEW, amount: need }];
    won = await claimQueuedPayouts(tenant.id, 20);
    rb = await row(B.id);
    check('③领取后、未被占用的**等额**付款被认领:B → SENT 带其 txHash,不交签名器(真正丢了回报的那笔仍能恢复)', !won.some((p) => p.id === B.id) && rb.payoutStatus === 'SENT' && rb.txHash === TX_NEW,
      `handed=${won.some((p) => p.id === B.id)} ${rb.payoutStatus}/${rb.txHash}`);

    // ── ④ 首次领取时刻:首次写入;release 只盖哨兵 ────────────────────────────
    const C = await mkTx({});
    logs = [];
    const t0 = Date.now();
    won = await claimQueuedPayouts(tenant.id, 20);
    let rc = await row(C.id);
    check('④首次领取写入 payoutFirstClaimedAt', won.some((p) => p.id === C.id) && rc.payoutFirstClaimedAt !== null && rc.payoutFirstClaimedAt.getTime() >= t0 - 1000);
    const first = rc.payoutFirstClaimedAt!.getTime();
    await releasePayoutClaim(C.id, tenant.id, 'e2e 释放');
    rc = await row(C.id);
    check('④release 只盖 payoutClaimedAt(哨兵),payoutFirstClaimedAt 原样', rc.payoutClaimedAt!.getTime() === 0 && rc.payoutFirstClaimedAt!.getTime() === first,
      `claimedAt=${rc.payoutClaimedAt?.toISOString()} first=${rc.payoutFirstClaimedAt?.toISOString()}`);

    // ── ⑤ 卡单线(D6):喂四种单 ────────────────────────────────────────────
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const S = await mkTx({ payoutStatus: 'STALLED', payoutRetryAt: null, updatedAt: ago(20) });          // 判死、超时 → 必须在列
    const Q1 = await mkTx({ payoutRetryAt: new Date(Date.now() + 10 * 60_000), updatedAt: ago(20) });     // 退避中 → 不在
    const Q2 = await mkTx({ payoutRetryAt: ago(1), updatedAt: ago(20) });                                  // 退避到点仍没人领 → 在
    const Q3 = await mkTx({ payoutRetryAt: null, updatedAt: new Date() });                                  // 刚建的 → 不在
    const stuckIds = (await findStuckQueued({ tenantId: tenant.id }, ago(15))).map((t) => t.id);
    check('⑤retryAt 为空的 STALLED 单在卡单线上(上一版 NOT>gt 把它整条排除)', stuckIds.includes(S.id), stuckIds.join(','));
    check('⑤退避到点仍没人领的单在列', stuckIds.includes(Q2.id));
    check('⑤退避中的单不在列(设计内等待不是异常)', !stuckIds.includes(Q1.id));
    check('⑤没超时的单不在列', !stuckIds.includes(Q3.id));

    // ── ⑤′ 计时锚(T27b,D-487/D-488):有首次领取时刻就按它算,不再看 updatedAt ──────
    // 与上面四格互补:上面四格全部 payoutFirstClaimedAt 恒为 null(等价于旧逻辑),
    // 这里专门喂「已经被领过」的单,证明锚真的切过去了,不是继续悄悄读 updatedAt。
    const F1 = await mkTx({ payoutFirstClaimedAt: ago(16), updatedAt: new Date() });    // 首次领取超时,但 updatedAt 因反复重领而新 → 必须在列(旧逻辑会判成不在列)
    const F2 = await mkTx({ payoutFirstClaimedAt: ago(14), updatedAt: ago(20) });        // 首次领取还没超时,但 updatedAt 看着旧 → 不许在列(旧逻辑会判成在列)
    const stuckIds2 = (await findStuckQueued({ tenantId: tenant.id }, ago(15))).map((t) => t.id);
    check('⑤′首次领取 16 分钟前、即使 updatedAt 是新的也在列(锚已切到 payoutFirstClaimedAt)', stuckIds2.includes(F1.id), stuckIds2.join(','));
    check('⑤′首次领取 14 分钟前不在列,即使 updatedAt 看着旧(未满 15 分钟阈值)', !stuckIds2.includes(F2.id));
  } finally {
    await prisma.auditLog.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.transaction.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.delete({ where: { id: tenant.id } });
    stub.close();
  }
  console.log(failed ? '\n出款探针与卡单线 E2E:失败' : '\n出款探针与卡单线 E2E:全部通过');
  process.exit(failed);
}

main().catch((e) => { console.error(e); process.exit(1); });
