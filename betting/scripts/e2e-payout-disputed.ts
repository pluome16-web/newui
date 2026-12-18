// 出款存疑单 · 服务层 E2E(betting_test 专用;PRD 2026-09-11 payout-disputed)。
//
// ── 为什么单独一个脚本 ────────────────────────────────────────────────────
// 存疑单的三个出口都要当场查链(按哈希读回执 / 按地址扫 Transfer 日志),所以和
// `e2e-payout-probe.ts` 一样起一个**本地 JSON-RPC 桩**(127.0.0.1):回执与日志的内容全部由用例控制,
// 并能让 `eth_getLogs` 按开关报错(模拟节点故障 → 探针「查不了」)。
// 桩地址只能走 env(`RPC_URL_ARBSEPOLIA`),且链登记表在**模块加载时**读它 —— 先起桩、再 `import()`。
//
// 出款监听的确认轮 `confirmPayoutsOnce` 是跨租户的,整轮跑会碰到别的夹具,所以 ①~⑥ 直接调
// 它逐笔用的 `checkOnePayout`(导出就是为了这个)。**只有 ⓪ 跑真的确认轮** —— 「确认轮不再取出
// 存疑单」是那条查询自己的事,调 `checkOnePayout` 永远测不到(关卡验收 R-4 实测:把查询改成连
// DISPUTED 一起取,原来的全量照样全绿)。为此开跑前先断言库里没有任何已广播提现(别人的单不会被
// 一起查),告警出口指一个假地址、在进程内拦下,绝不出站;确认轮顺带写的其他租户告警状态跑完原样还回去。
//
// 覆盖:
//   ⓪ 真实确认轮三轮:第 1 轮转存疑,第 2、3 轮不再取出它(不查回执、updatedAt 不变、告警仍 1 条、
//      零「Unique constraint failed」);持续告警 payout-disputed:<租户> 有存疑单时亮、结案后下一轮清
//   ① 转入存疑:一条已确认了别的提现的转账 → 一次性转存疑、只一条告警、不再撞唯一约束刷日志
//   ② 核实并退回:空原因 / 未勾确认 / 链上有候选 / 节点故障 各拒一次;三道闸全过才退全额;
//      占用方不在 · T4 · T5(两种)· T3 放行 · 两路并发 · 退回∥标记已付并发 · 跨租户
//   ③ 核实已打款:非金库发出 / 收款方不对 / 币不对 / 金额不足 / 未进块 / revert / 查不了 / 哈希已被占用
//      各拒一次,内容不符的三种各点名自己那一项;通过 → 已广播 → 监听确认到账、告警关闭
//   ④ 标记已付:链上(收款方 / 币 / 金额 / 未进块 / 查不了 / 确认数不够 各拒一次且点名那一项;
//      发出方不限、账本不动、凭证绑定、同一哈希不能证明两单)· 链下(四项必填含纯空白)· 非存疑单一律拒
//   ⑤ 探针三态接到两条既有路径:判死单退回(查不了拒 / 只有多付的候选拒 / 明确没有才退)·
//      超时重领(只认等额 / 查不了本轮不派且不反复写库)
//   ⑥ 对账页「已广播未确认」卡单线:存疑单不看时长在列,已广播按 30 分钟算
//   ⑦ 出款监听写在单子上的「内容不符」诊断话也点名哪一项(收款方 / 币 / 金额);同一笔再核一次不写库
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
async function attempt(fn: () => Promise<unknown>): Promise<{ ok: boolean; msg: string; err: unknown }> {
  try { await fn(); return { ok: true, msg: '', err: null }; } catch (e) { return { ok: false, msg: e instanceof Error ? e.message : String(e), err: e }; }
}

const NETWORK = 'ARBITRUM_SEPOLIA' as const;
const CHAIN_ID = '0x66eee'; // 421614
const HEAD = 1000;
const BLOCK_SEC = 12;
const TREASURY = '0x94eB47559340e60828c747c058ff661B803A96FB'; // 本租户登记的出款钱包
const FAUCET = '0x00000000000000000000000000000000000fa0ce'; // 金库以外的钱包(水龙头 / 交易所)
const PAYEE = '0x000000000000000000000000000000000000dEaD'; // 玩家收款地址
const OTHER = '0x000000000000000000000000000000000000bEEF'; // 别人的地址
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const lc = (s: string) => s.toLowerCase();
const pad = (addr: string) => '0x' + lc(addr).replace(/^0x/, '').padStart(64, '0');
const hex = (n: number | bigint) => '0x' + BigInt(n).toString(16);
const word = (n: bigint) => '0x' + n.toString(16).padStart(64, '0');
const blockHash = (n: number) => '0x' + n.toString(16).padStart(64, '0');
// 交易哈希每轮随机前缀:`payoutLogRef` 是**全局**唯一的,固定哈希会撞上别的租户残留的行。
const RUN = randomBytes(8).toString('hex');
let seq = 0;
const nextHash = () => '0x' + RUN + (++seq).toString(16).padStart(48, '0');
// 节点故障的报错写长一点:探针把 ethers 的报错截到 120 字,要让截断落在这段固定文字里,
// 而不是落在会随请求序号变化的 payload 上(否则「内容没变不写库」那条会被误判)。
const NODE_DOWN = '节点故障(桩模拟):eth_getLogs 暂时不可用,上游返回 503,这段说明故意写得很长,好让报错截断时正好落在这段固定文字里面';

// ── 本地 JSON-RPC 桩 ────────────────────────────────────────────────────────
// 块时间模型:块 n 的时间戳 = 现在 − (HEAD − n) × 12s(与 e2e-payout-probe 同一个)。
// `token` 不写 = 本单的出款代币;写了 = 别的币(用来造「币不对」)。
type Xfer = { from: string; to: string; amount: bigint; token?: string };
type StubLog = Xfer & { block: number; txHash: string };
type StubReceipt = { block: number; status?: 0 | 1; transfers: Xfer[] };
let logs: StubLog[] = [];
let logsFail = false;
let receiptFail = false; // 按哈希读回执报错(模拟节点故障 → 「核实已打款」「标记已付」查不了)
const receiptCalls: string[] = []; // 每次回执查询的哈希(小写)—— ⓪ 用它断言「确认轮不再查存疑单」
const receipts = new Map<string, StubReceipt>();
let TOKEN = ''; // 出款代币合约(小写),import 之后才知道
const nowSec = () => Math.floor(Date.now() / 1000);
const tsOf = (n: number) => nowSec() - (HEAD - n) * BLOCK_SEC;
/** 过滤条件:null = 不限;数组 = 任一;字符串 = 相等。探针按「金库发出 + 打给收款地址」过滤,桩照做。 */
const matches = (want: unknown, have: string) =>
  want == null || (Array.isArray(want) ? want.map((w) => lc(String(w))).includes(have) : lc(String(want)) === have);
const logOf = (x: Xfer, i: number, block: number, txHash: string) => ({
  address: x.token ?? TOKEN, blockHash: blockHash(block), blockNumber: hex(block), data: word(x.amount), logIndex: hex(i), removed: false,
  topics: [TRANSFER_TOPIC, pad(x.from), pad(x.to)], transactionHash: txHash, transactionIndex: '0x0',
});

function handle(req: { method: string; params?: unknown[]; id: unknown }) {
  const p = (req.params ?? []) as unknown[];
  switch (req.method) {
    case 'eth_chainId': return CHAIN_ID;
    case 'eth_blockNumber': return hex(HEAD);
    case 'eth_getBlockByNumber': {
      const n = Number(BigInt(String(p[0])));
      return { number: hex(n), timestamp: hex(tsOf(n)), hash: blockHash(n), parentHash: '0x' + '00'.repeat(32) };
    }
    case 'eth_getLogs': {
      if (logsFail) throw new Error(NODE_DOWN);
      const f = p[0] as { fromBlock: string; toBlock: string; address?: unknown; topics?: unknown[] };
      const from = Number(BigInt(f.fromBlock)); const to = Number(BigInt(f.toBlock));
      const t = f.topics ?? [];
      return logs
        .filter((l) => l.block >= from && l.block <= to && matches(f.address, TOKEN)
          && matches(t[0], TRANSFER_TOPIC) && matches(t[1], pad(l.from)) && matches(t[2], pad(l.to)))
        .map((l, i) => logOf(l, i, l.block, l.txHash));
    }
    case 'eth_getTransactionReceipt': {
      const hash = String(p[0]);
      receiptCalls.push(lc(hash));
      if (receiptFail) throw new Error('节点故障(桩模拟):eth_getTransactionReceipt 暂时不可用');
      const r = receipts.get(lc(hash));
      if (!r) return null; // 没进块
      return {
        transactionHash: hash, blockHash: blockHash(r.block), blockNumber: hex(r.block), transactionIndex: '0x0',
        from: r.transfers[0]?.from ?? TREASURY, to: TOKEN, contractAddress: null,
        gasUsed: '0xc350', cumulativeGasUsed: '0xc350', effectiveGasPrice: '0x3b9aca00',
        logsBloom: '0x' + '00'.repeat(256), status: hex(r.status ?? 1), type: '0x2',
        logs: r.transfers.map((x, i) => logOf(x, i, r.block, hash)),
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

/**
 * 录下这段时间里所有打到控制台的东西(console.* 与 stdout/stderr 两个流),照常输出。
 * Prisma 会把被调用方**捕获了的** P2002 也先打成 `prisma:error … Unique constraint failed` ——
 * 这正是本机九天刷出两万多条的那一行,所以断言它不出现要看真实输出,不能看返回值。
 */
function captureOutput() {
  const lines: string[] = [];
  const saved = { error: console.error, warn: console.warn, log: console.log, info: console.info, out: process.stdout.write, err: process.stderr.write };
  const wrap = (orig: (...a: unknown[]) => void) => (...a: unknown[]) => { lines.push(a.map((x) => (x instanceof Error ? `${x.message}\n${x.stack ?? ''}` : String(x))).join(' ')); orig(...a); };
  console.error = wrap(saved.error.bind(console));
  console.warn = wrap(saved.warn.bind(console));
  console.log = wrap(saved.log.bind(console));
  console.info = wrap(saved.info.bind(console));
  const outW = saved.out.bind(process.stdout) as (...a: unknown[]) => boolean;
  const errW = saved.err.bind(process.stderr) as (...a: unknown[]) => boolean;
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => { lines.push(String(chunk)); return outW(chunk, ...rest); }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => { lines.push(String(chunk)); return errW(chunk, ...rest); }) as typeof process.stderr.write;
  const stop = () => {
    console.error = saved.error; console.warn = saved.warn; console.log = saved.log; console.info = saved.info;
    process.stdout.write = saved.out; process.stderr.write = saved.err;
  };
  return { lines, stop };
}

async function main() {
  const stub = await startStub();
  process.env.RPC_URL_ARBSEPOLIA = stub.url; // 必须在 import 业务模块之前
  process.env.PAYOUT_PROBE_MAX_BLOCKS = '5000';
  // ⓪ 要看持续告警:出口指一个假地址,发往它的请求在进程内记下正文、就地回 200,**绝不出站**。
  const HOOK = 'https://hooks.example.com/e2e-payout-disputed';
  const hookBodies: string[] = [];
  process.env.OPS_ALERT_WEBHOOK = HOOK;
  delete process.env.OPS_ALERT_FORMAT;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === HOOK) { hookBodies.push(String(init?.body ?? '')); return new Response('ok', { status: 200 }); }
    return origFetch(input, init);
  }) as typeof fetch;
  const { prisma } = await import('../src/lib/prisma');
  const { networkConfig } = await import('../src/lib/networks');
  const { setTreasuryAddresses } = await import('../src/lib/custody');
  const W = await import('../src/lib/withdrawals');
  const { checkOnePayout, confirmPayoutsOnce } = await import('../src/integrations/payoutWatcher');
  const { findStuckSent, countStuckSent } = await import('../src/lib/payoutStuck');
  const { payoutBaseUnits } = await import('../src/lib/fundsMath');
  const { channelStatus } = await import('../src/lib/opsAlert');

  const cfg = networkConfig(NETWORK);
  check('前置:链登记表拿到的是桩地址(env 在 import 前注入)', cfg.rpcUrl === stub.url, `${cfg.rpcUrl}`);
  check('前置:出款代币已配置', !!cfg.payoutToken);
  check('前置:到账所需确认数 > 1(否则「确认数不够」那条造不出来)', cfg.confirmations > 1, String(cfg.confirmations));
  check('前置:运维告警通道判为已配置(假地址过了出站闸;请求在进程内被拦下,不出站)', channelStatus().configured === true, JSON.stringify(channelStatus()));
  const foreignSent = await prisma.transaction.count({ where: { type: 'WITHDRAWAL', payoutStatus: 'SENT' } });
  check('前置:betting_test 里此刻没有任何已广播提现(⓪ 跑的确认轮是跨租户的,别人的单会被一起核对、推进)', foreignSent === 0,
    `${foreignSent} 笔 —— 先查是哪个脚本留下的,别删了了事`);
  if (failed) { stub.close(); process.exit(1); }
  // 确认轮会顺带替每个活跃租户判一次两条持续告警、写共享的告警状态行;跑完原样还回去
  // (本次新出现的删掉,原有的写回原值)—— 别的租户的节流状态不许被本脚本改掉。
  const ALERT_KEY_PREFIX = 'opsalert:payout-';
  const alertKeysBefore = await prisma.systemState.findMany({ where: { key: { startsWith: ALERT_KEY_PREFIX } } });
  const token = cfg.payoutToken!;
  TOKEN = lc(token.contract);
  const base = (netCents: bigint) => payoutBaseUnits(netCents, token.decimals);
  const OK_BLOCK = HEAD - cfg.confirmations - 5; // 确认数 = HEAD − 块高 + 1,够数
  const ago = (min: number) => new Date(Date.now() - min * 60_000);

  const slug = `pd-e2e-${Date.now().toString(36)}`;
  const t0 = await prisma.tenant.create({ data: { slug, name: 'Payout Disputed E2E', config: {} } });
  const other = await prisma.tenant.create({ data: { slug: `${slug}-x`, name: 'Payout Disputed E2E (other)', config: {} } });
  const T = t0.id;
  let cap: ReturnType<typeof captureOutput> | null = null;
  try {
    const p1 = await prisma.user.create({ data: { tenantId: T, username: `${slug}-p1`, passwordHash: 'x'.repeat(60) } });
    const p2 = await prisma.user.create({ data: { tenantId: T, username: `${slug}-p2`, passwordHash: 'x'.repeat(60) } });
    await setTreasuryAddresses(T, 'EVM', [TREASURY]);
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: T } });

    type Over = { net?: bigint; fee?: bigint; userId?: string; toAddress?: string; metadata?: Record<string, unknown> } & Record<string, unknown>;
    const mkTx = ({ net = 3300n, fee = 0n, userId = p1.id, toAddress = PAYEE, metadata = {}, ...rest }: Over) =>
      prisma.transaction.create({ data: {
        tenantId: T, userId, type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: net + fee,
        network: NETWORK, toAddress, payoutTokenContract: token.contract, payoutTokenDecimals: token.decimals,
        metadata: { netCents: net.toString(), feeCents: fee.toString(), ...metadata }, payoutStatus: 'QUEUED', ...rest,
      } as never });
    const rowOf = (id: string) => prisma.transaction.findUniqueOrThrow({ where: { id } });
    const metaOf = (r: { metadata: unknown }) => (r.metadata as Record<string, unknown>) ?? {};
    const bal = async (userId: string) =>
      (await prisma.account.findFirst({ where: { tenantId: T, userId, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;
    const flags = (txId: string, status?: 'OPEN' | 'RESOLVED') => prisma.riskFlag.count({
      where: { tenantId: T, type: 'payout_transfer_contested', ...(status ? { status } : {}), detail: { path: ['transactionId'], equals: txId } },
    });
    const audits = (action: string, txId: string) => prisma.auditLog.count({ where: { tenantId: T, action, targetId: txId } });
    const refundEntries = (txId: string) => prisma.journalEntry.findMany({
      where: { tenantId: T, idempotencyKey: `withdraw:payout-failed:${txId}` }, include: { postings: true },
    });
    const treasuryLog = (txHash: string, amount: bigint, block = 990): StubLog => ({ block, txHash, from: TREASURY, to: PAYEE, amount });
    const refund = (id: string, over: Partial<Parameters<typeof W.refundDisputedPayout>[0]> = {}) =>
      W.refundDisputedPayout({ transactionId: id, tenantId: T, isPlatform: false, reason: 'e2e 核实:链上没有本单付款', attestNoOffTreasury: true, actorLabel: 'e2e', ...over });
    const repoint = (id: string, txHash: string, over: Partial<Parameters<typeof W.repointDisputedPayout>[0]> = {}) =>
      W.repointDisputedPayout({ transactionId: id, tenantId: T, isPlatform: false, txHash, reason: 'e2e 核实:真实付款是这笔', actorLabel: 'e2e', ...over });
    const offchainProof = { method: 'offchain' as const, ref: 'BANK-20260911-001', paidAt: ago(60).toISOString(), payer: '公司对公户(e2e)', note: '银行转账补付' };
    const markPaid = (id: string, proof: Parameters<typeof W.markDisputedPaid>[0]['proof'], over: Partial<Parameters<typeof W.markDisputedPaid>[0]> = {}) =>
      W.markDisputedPaid({ transactionId: id, tenantId: T, isPlatform: false, proof, actorLabel: 'e2e', ...over });

    /**
     * 造一对「共用同一条链上转账」的单:占用方已到账(凭证 `<链>:<哈希>:0`),本单已广播且挂着同一个哈希;
     * 然后让出款监听核对本单一次 —— 走的是生产真实路径(`checkOnePayout` → `confirmPayout` 判「已被占用」→ 转存疑)。
     * 链上那条转账:金库发出、打给收款地址,金额默认 = 占用方应付。
     */
    const disputePair = async (o: { selfNet?: bigint; selfFee?: bigint; occNet?: bigint; occUser?: string; transfer?: bigint } = {}) => {
      const selfNet = o.selfNet ?? 3300n; const occNet = o.occNet ?? 4400n;
      const hash = nextHash();
      const occ = await mkTx({ net: occNet, userId: o.occUser ?? p1.id, status: 'COMPLETED', payoutStatus: 'CONFIRMED', txHash: hash, payoutLogRef: `${NETWORK}:${hash}:0` });
      const self = await mkTx({ net: selfNet, fee: o.selfFee ?? 0n, payoutStatus: 'SENT', txHash: hash, payoutClaimedAt: new Date(0), payoutFirstClaimedAt: ago(60), payoutAttempts: 1 });
      const transfer = o.transfer ?? base(occNet);
      receipts.set(lc(hash), { block: OK_BLOCK, transfers: [{ from: TREASURY, to: PAYEE, amount: transfer }] });
      const res = await checkOnePayout(
        { id: self.id, tenantId: T, network: NETWORK, toAddress: PAYEE, txHash: hash, metadata: self.metadata, tokenContract: token.contract },
        base(selfNet), tenant,
      );
      return { self, occ, hash, transfer, res };
    };
    const pairOk = async (label: string, pr: Awaited<ReturnType<typeof disputePair>>) => {
      const r = await rowOf(pr.self.id);
      check(`前置(${label}):这一单已由出款监听转为存疑`, pr.res.kind === 'disputed' && r.payoutStatus === 'DISPUTED', `${pr.res.kind}/${r.payoutStatus}`);
    };

    // ════ ⓪ 真实确认轮:存疑单不再被取出 + 持续告警亮与清(关卡验收 R-4)══════════════
    // 其余各节直接调 checkOnePayout;这一节跑真的 confirmPayoutsOnce ——「不再取出存疑单」是那条
    // 查询自己的事。前置断言已确认库里没有别人的已广播单,所以这几轮核对、推进的只有这一单。
    {
      const hash = nextHash();
      await mkTx({ net: 4400n, status: 'COMPLETED', payoutStatus: 'CONFIRMED', txHash: hash, payoutLogRef: `${NETWORK}:${hash}:0` });
      const self = await mkTx({ net: 3300n, payoutStatus: 'SENT', txHash: hash, payoutClaimedAt: new Date(0), payoutFirstClaimedAt: ago(60), payoutAttempts: 1 });
      receipts.set(lc(hash), { block: OK_BLOCK, transfers: [{ from: TREASURY, to: PAYEE, amount: base(4400n) }] });
      const lookups = () => receiptCalls.filter((h) => h === lc(hash)).length;
      cap = captureOutput();
      const z1 = await confirmPayoutsOnce();
      const r1 = await rowOf(self.id);
      const seen1 = lookups();
      const z2 = await confirmPayoutsOnce();
      const z3 = await confirmPayoutsOnce();
      cap.stop();
      const uniq = cap.lines.filter((l) => /Unique constraint failed/.test(l));
      cap = null;
      const r3 = await rowOf(self.id);
      check('⓪真实确认轮第 1 轮:取出这一单并转为存疑', z1.disputed === 1 && r1.payoutStatus === 'DISPUTED' && seen1 >= 1,
        `checked=${z1.checked} disputed=${z1.disputed ?? 0} ${r1.payoutStatus} 回执查询 ${seen1}`);
      check('⓪第 2、3 轮:确认轮不再取出存疑单(checked=0,桩没再收到它的回执查询)', z2.checked === 0 && z3.checked === 0 && lookups() === seen1,
        `checked ${z2.checked}/${z3.checked} · 回执查询 ${seen1}→${lookups()}`);
      check('⓪第 2、3 轮:这一单的 updatedAt 不变(没被重写诊断)', r3.updatedAt.getTime() === r1.updatedAt.getTime(),
        `${r1.updatedAt.toISOString()} → ${r3.updatedAt.toISOString()}`);
      check('⓪三轮下来同类告警仍只有 1 条', (await flags(self.id)) === 1, String(await flags(self.id)));
      check('⓪三轮:「Unique constraint failed」日志 0 次', uniq.length === 0, uniq[0]?.slice(0, 160) ?? '');
      const title = `租户 ${slug} 有出款打款记录存疑`;
      const stateKey = `${ALERT_KEY_PREFIX}disputed:${slug}`;
      const fired = hookBodies.filter((b) => b.includes(title));
      check('⓪持续告警亮:运维通道收到「租户 <slug> 有出款打款记录存疑」', fired.length >= 1, fired[0]?.slice(0, 200) ?? `收到 ${hookBodies.length} 条,无匹配`);
      check('⓪告警详情写了笔数与最近一笔单号', fired.some((b) => /1 笔提现/.test(b) && b.includes(self.id)), fired[0]?.slice(0, 300) ?? '');
      check('⓪告警状态落在 opsalert:payout-disputed:<slug>', !!(await prisma.systemState.findUnique({ where: { key: stateKey } })));
      // 结案:核实并退回(占用方已到账 · 链上金额 = 占用方应付 · 扫描窗口里没有别的候选)
      const done = await attempt(() => refund(self.id));
      check('⓪前置:这一单核实退回成功(该租户已无存疑单)', done.ok, done.msg);
      const n0 = hookBodies.length;
      await confirmPayoutsOnce();
      const recovered = hookBodies.slice(n0).filter((b) => b.includes(title));
      check('⓪全部结案后下一轮:告警状态删掉', !(await prisma.systemState.findUnique({ where: { key: stateKey } })));
      check('⓪全部结案后下一轮:通道收到恢复消息', recovered.length === 1 && /已恢复/.test(recovered[0]),
        recovered[0]?.slice(0, 160) ?? `新增 ${hookBodies.length - n0} 条,无匹配`);
    }

    // ════ ① 转入存疑 ══════════════════════════════════════════════════════════
    // A $33(手续费 $1)、B $44,同一玩家同一地址。B 已到账;A 被误挂上 B 的哈希(9 月 3 日的真实形状)。
    cap = captureOutput();
    const AB = await disputePair({ selfNet: 3300n, selfFee: 100n, occNet: 4400n });
    const A = AB.self; const B = AB.occ; const TX_B = AB.hash;
    let ra = await rowOf(A.id);
    const ma = metaOf(ra);
    check('①出款监听判定「这条转账已确认过别的提现」:结果是转存疑', AB.res.kind === 'disputed', AB.res.kind);
    check('①A 变成「打款存疑·待核实」,玩家侧仍是「处理中」,哈希原样保留(是证据)',
      ra.payoutStatus === 'DISPUTED' && ra.status === 'PROCESSING' && ra.txHash === TX_B, `${ra.payoutStatus}/${ra.status}/${ra.txHash}`);
    check('①存疑记下了占用方单号(B)', ma.disputedWith === B.id, String(ma.disputedWith));
    check('①存疑记下了链上那笔转账的真实金额(44 USDC)', ma.disputedTransferBaseUnits === base(4400n).toString(), String(ma.disputedTransferBaseUnits));
    check('①恰好一条「一条转账被两笔争用」告警', (await flags(A.id)) === 1, String(await flags(A.id)));
    check('①恰好一条「转入存疑」审计', (await audits('payout.disputed', A.id)) === 1);
    check('①占用方 B 原样:仍是已到账', (await rowOf(B.id)).payoutStatus === 'CONFIRMED');
    const again = await W.markPayoutDisputed(A.id, { txHash: TX_B, logRef: `${NETWORK}:${TX_B}:0`, transferBaseUnits: AB.transfer });
    check('①已是存疑的单再调一次:不再转移、不新增告警', again === false && (await flags(A.id)) === 1, `again=${again} flags=${await flags(A.id)}`);
    // 模拟「核实已打款」之后新凭证仍被占用、重回存疑(PRD S19):同一单名下已有未处理告警,不能再建。
    await prisma.transaction.update({ where: { id: A.id }, data: { payoutStatus: 'SENT' } });
    const reDisputed = await W.markPayoutDisputed(A.id, { txHash: TX_B, logRef: `${NETWORK}:${TX_B}:0`, transferBaseUnits: AB.transfer });
    check('①同一单再次转入存疑(如核实已打款后凭证仍被占用):转移成功,但告警仍只有一条', reDisputed === true && (await flags(A.id)) === 1,
      `moved=${reDisputed} flags=${await flags(A.id)}`);
    cap.stop();
    const noisy = cap.lines.filter((l) => /Unique constraint failed/.test(l));
    cap = null;
    check('①整个转入过程没有打出任何「Unique constraint failed」日志(本机九天刷两万多条的那一行)', noisy.length === 0,
      noisy.length ? noisy[0].slice(0, 160) : '');

    // ════ ② 核实并退回 ═══════════════════════════════════════════════════════
    const b0 = await bal(p1.id);
    let r = await attempt(() => refund(A.id, { reason: '   ' }));
    check('②原因为空(纯空白也算)被拒', !r.ok && /原因/.test(r.msg), r.msg || '(没拦住)');
    r = await attempt(() => refund(A.id, { attestNoOffTreasury: false }));
    check('②没勾「没有通过金库以外的方式付过」被拒(服务端拦,不只是前端)', !r.ok && /勾选确认/.test(r.msg), r.msg || '(没拦住)');
    // 链上除了 B 那笔(已被 B 占用),还有一笔金库打给这个地址、**等额且没人占用**的转账 → 可能就是 A 的付款
    const TX_C = nextHash();
    logs = [treasuryLog(TX_B, base(4400n), 990), treasuryLog(TX_C, base(3300n), 995)];
    r = await attempt(() => refund(A.id));
    check('②链上有一笔可能是本单付款的转账:拒绝退回,并把候选哈希交给页面(用来预填「核实已打款」)',
      !r.ok && r.err instanceof W.PayoutCandidateError && (r.err as InstanceType<typeof W.PayoutCandidateError>).candidateTxHash === TX_C,
      r.ok ? '(没拦住 —— 退了钱)' : `${r.err instanceof W.PayoutCandidateError ? 'candidate=' + (r.err as InstanceType<typeof W.PayoutCandidateError>).candidateTxHash : r.msg}`);
    logsFail = true;
    r = await attempt(() => refund(A.id));
    logsFail = false;
    check('②节点故障(查不了):拒绝退回,原因写明「链上核对失败」', !r.ok && /链上核对失败/.test(r.msg), r.msg || '(没拦住)');
    ra = await rowOf(A.id);
    check('②以上四次被拒,钱一分没动、单子仍是存疑', (await bal(p1.id)) === b0 && ra.payoutStatus === 'DISPUTED' && (await refundEntries(A.id)).length === 0,
      `余额差 ${(await bal(p1.id)) - b0} / ${ra.payoutStatus}`);
    // 候选拿掉(只剩 B 那笔)+ 模拟那九天刷出来的历史告警 → 三道闸全过
    logs = [treasuryLog(TX_B, base(4400n), 990)];
    for (let i = 0; i < 2; i++) {
      await prisma.riskFlag.create({ data: { tenantId: T, userId: p1.id, type: 'payout_transfer_contested', severity: 'HIGH', detail: { transactionId: A.id, note: '历史存量(e2e 模拟)' } } });
    }
    r = await attempt(() => refund(A.id));
    check('②三道闸全过:退回成功', r.ok, r.msg);
    ra = await rowOf(A.id);
    const entries = await refundEntries(A.id);
    const sum = entries.flatMap((e) => e.postings).reduce((s, p) => s + p.amount, 0n);
    check('②玩家拿回**全额**(含手续费 $1):+3400 分', (await bal(p1.id)) - b0 === 3400n, `${(await bal(p1.id)) - b0}`);
    check('②账本恰好一条退款凭证(幂等键 withdraw:payout-failed:<单号>),借贷相抵', entries.length === 1 && sum === 0n, `条数=${entries.length} 合计=${sum}`);
    check('②单子终态 = 打款失败 / 已取消,记录的哈希清空并挪进 metadata', ra.payoutStatus === 'FAILED' && ra.status === 'CANCELLED' && ra.txHash === null
      && metaOf(ra).disputedTxHash === TX_B, `${ra.payoutStatus}/${ra.status}/${ra.txHash}/${String(metaOf(ra).disputedTxHash)}`);
    check('②该单名下的同类告警(含历史存量)全部随结案关闭', (await flags(A.id, 'OPEN')) === 0 && (await flags(A.id, 'RESOLVED')) === 3,
      `OPEN=${await flags(A.id, 'OPEN')} RESOLVED=${await flags(A.id, 'RESOLVED')}`);
    check('②留下一条「核实退回」审计', (await audits('payout.dispute.refund', A.id)) === 1);
    const b1 = await bal(p1.id);
    r = await attempt(() => refund(A.id));
    check('②同一单再点一次退回:被拒,不会退第二次', !r.ok && /不在「打款存疑/.test(r.msg) && (await bal(p1.id)) === b1 && (await refundEntries(A.id)).length === 1, r.msg || '(没拦住)');

    // 第 ① 道:占用方已不在 / 占用方不是已到账 → 系统判断不了归属
    logs = [];
    const g1 = await disputePair();
    await pairOk('占用方被删', g1);
    await prisma.transaction.delete({ where: { id: g1.occ.id } });
    r = await attempt(() => refund(g1.self.id));
    check('②第①道:占用它的那一单已不在 → 拒绝,并说明要人工核对', !r.ok && /已不属于别的提现/.test(r.msg), r.msg || '(没拦住)');
    const g2 = await disputePair();
    await pairOk('占用方未到账', g2);
    await prisma.transaction.update({ where: { id: g2.occ.id }, data: { payoutStatus: 'SENT', status: 'PROCESSING' } });
    r = await attempt(() => refund(g2.self.id));
    check('②第①道:占用它的那一单还没到账 → 拒绝', !r.ok && /已不属于别的提现/.test(r.msg), r.msg || '(没拦住)');
    check('②第①道被拒的两单都还是存疑、钱没动', (await rowOf(g1.self.id)).payoutStatus === 'DISPUTED' && (await rowOf(g2.self.id)).payoutStatus === 'DISPUTED'
      && (await refundEntries(g1.self.id)).length === 0 && (await refundEntries(g2.self.id)).length === 0);

    // 第 ② 道:转账是谁的
    const t4 = await disputePair({ selfNet: 3300n, occNet: 4400n, transfer: base(3300n) });
    await pairOk('T4', t4);
    r = await attempt(() => refund(t4.self.id));
    check('②T4:链上金额 = 本单应付 ≠ 占用方应付 → 像是本单的付款,拒绝并指明要先撤回那一笔的到账', !r.ok && /像是本单的付款/.test(r.msg), r.msg || '(没拦住)');
    const t5a = await disputePair({ selfNet: 3300n, occNet: 3300n, occUser: p2.id, transfer: base(3300n) });
    await pairOk('T5 不同玩家', t5a);
    r = await attempt(() => refund(t5a.self.id));
    check('②T5:两单金额相同但不是同一玩家 → 说不清是谁的,拒绝', !r.ok && /说不清/.test(r.msg), r.msg || '(没拦住)');
    const t5b = await disputePair({ selfNet: 3300n, occNet: 4400n, transfer: base(5000n) });
    await pairOk('T5 金额都对不上', t5b);
    r = await attempt(() => refund(t5b.self.id));
    check('②T5:链上金额与两单都对不上 → 拒绝', !r.ok && /说不清/.test(r.msg), r.msg || '(没拦住)');
    check('②T4 / T5 被拒后钱都没动', [t4, t5a, t5b].every(Boolean) && (await refundEntries(t4.self.id)).length + (await refundEntries(t5a.self.id)).length + (await refundEntries(t5b.self.id)).length === 0);
    // T3:同一玩家、同一地址、同金额两笔,链上只付了一笔 → 钱上等价,放行
    const t3 = await disputePair({ selfNet: 3300n, occNet: 3300n, transfer: base(3300n) });
    await pairOk('T3', t3);
    // 链上那笔等额转账**就在扫描窗口里**,但它已是占用方的付款 → 不算本单的候选(否则 T3 永远退不了)
    logs = [treasuryLog(t3.hash, base(3300n), 990)];
    const b3 = await bal(p1.id);
    r = await attempt(() => refund(t3.self.id));
    check('②T3:同玩家同地址同金额 → 放行,退回全额', r.ok && (await bal(p1.id)) - b3 === 3300n && (await rowOf(t3.self.id)).payoutStatus === 'FAILED',
      r.ok ? `余额差 ${(await bal(p1.id)) - b3}` : r.msg);

    // 并发:两个运营同时点同一单
    const c1 = await disputePair();
    await pairOk('并发退回', c1);
    logs = [treasuryLog(c1.hash, base(4400n), 990)];
    const bc = await bal(p1.id);
    const both = await Promise.allSettled([refund(c1.self.id), refund(c1.self.id)]);
    check('②两路并发退回同一单:只成功一次、只退一次钱', both.filter((x) => x.status === 'fulfilled').length === 1
      && (await bal(p1.id)) - bc === 3300n && (await refundEntries(c1.self.id)).length === 1,
      `成功 ${both.filter((x) => x.status === 'fulfilled').length} 次 / 余额差 ${(await bal(p1.id)) - bc}`);
    const c2 = await disputePair();
    await pairOk('退回∥标记已付', c2);
    logs = [treasuryLog(c2.hash, base(4400n), 990)];
    const race = await Promise.allSettled([refund(c2.self.id), markPaid(c2.self.id, offchainProof)]);
    const rc2 = await rowOf(c2.self.id);
    const e2 = (await refundEntries(c2.self.id)).length;
    check('②「核实并退回」与「标记已付」同时点同一单:只成一个,且结局与账本一致',
      race.filter((x) => x.status === 'fulfilled').length === 1
        && ((rc2.payoutStatus === 'FAILED' && e2 === 1) || (rc2.payoutStatus === 'CONFIRMED' && e2 === 0)),
      `成功 ${race.filter((x) => x.status === 'fulfilled').length} 次 / ${rc2.payoutStatus} / 退款凭证 ${e2}`);

    // 隔离:别的租户的运营
    const x1 = await disputePair();
    await pairOk('跨租户', x1);
    const bx = await bal(p1.id);
    const foreign = { tenantId: other.id, isPlatform: false };
    const fr = await attempt(() => refund(x1.self.id, foreign));
    const fp = await attempt(() => repoint(x1.self.id, nextHash(), foreign));
    const fm = await attempt(() => markPaid(x1.self.id, offchainProof, foreign));
    check('②别的租户的运营:核实并退回被拒(无权操作)', !fr.ok && /无权操作/.test(fr.msg), fr.msg || '(没拦住)');
    check('②别的租户的运营:核实已打款被拒(无权操作)', !fp.ok && /无权操作/.test(fp.msg), fp.msg || '(没拦住)');
    check('②别的租户的运营:标记已付被拒(无权操作)', !fm.ok && /无权操作/.test(fm.msg), fm.msg || '(没拦住)');
    check('②跨租户三次被拒后单子仍是存疑、钱没动', (await rowOf(x1.self.id)).payoutStatus === 'DISPUTED' && (await bal(p1.id)) === bx);

    // ════ ③ 核实已打款 ═══════════════════════════════════════════════════════
    const H = await disputePair();
    await pairOk('核实已打款', H);
    const TX_H_FAUCET = nextHash(); const TX_H_WRONG_TO = nextHash(); const TX_H_REAL = nextHash();
    receipts.set(lc(TX_H_FAUCET), { block: OK_BLOCK, transfers: [{ from: FAUCET, to: PAYEE, amount: base(3300n) }] });
    receipts.set(lc(TX_H_WRONG_TO), { block: OK_BLOCK, transfers: [{ from: TREASURY, to: OTHER, amount: base(3300n) }] });
    receipts.set(lc(TX_H_REAL), { block: OK_BLOCK, transfers: [{ from: TREASURY, to: PAYEE, amount: base(3300n) }] });
    // 内容不符的三种 + 未进块 / revert / 查不了(关卡验收 R-2:原来三种内容不符共用一句,开发时也没测未进块与 revert)
    const OTHER_TOKEN = '0x1111111111111111111111111111111111111111';
    const TX_H_TOKEN = nextHash(); const TX_H_LOW = nextHash(); const TX_H_NOT_MINED = nextHash(); const TX_H_REVERTED = nextHash();
    receipts.set(lc(TX_H_TOKEN), { block: OK_BLOCK, transfers: [{ from: TREASURY, to: PAYEE, amount: base(3300n), token: OTHER_TOKEN }] });
    receipts.set(lc(TX_H_LOW), { block: OK_BLOCK, transfers: [{ from: TREASURY, to: PAYEE, amount: base(3300n) - 1n }] });
    receipts.set(lc(TX_H_REVERTED), { block: OK_BLOCK, status: 0, transfers: [] });
    // TX_H_NOT_MINED 故意不进 receipts —— 桩回 null = 还没进块
    r = await attempt(() => repoint(H.self.id, TX_H_FAUCET));
    check('③发出方不是已登记的出款钱包 → 拒绝,并指明先去「资金托管」登记或改用「标记已付」', !r.ok && /资金托管/.test(r.msg) && /标记已付/.test(r.msg), r.msg || '(没拦住)');
    const hTo = await attempt(() => repoint(H.self.id, TX_H_WRONG_TO));
    check('③收款方不是这单的地址 → 拒绝,文案点名「收款方不对」', !hTo.ok && /没有对得上的转账/.test(hTo.msg) && /收款方不对/.test(hTo.msg), hTo.msg || '(没拦住)');
    const hTok = await attempt(() => repoint(H.self.id, TX_H_TOKEN));
    check('③打给这个地址的是别的币 → 拒绝,文案点名「出款代币不对」', !hTok.ok && /出款代币不对/.test(hTok.msg), hTok.msg || '(没拦住)');
    const hAmt = await attempt(() => repoint(H.self.id, TX_H_LOW));
    check('③金额比应付少 1 个最小单位 → 拒绝,文案点名「金额不足」并写出应付', !hAmt.ok && /金额不足/.test(hAmt.msg) && /少于应付/.test(hAmt.msg), hAmt.msg || '(没拦住)');
    check('③内容不符的三种拒绝文案彼此不同(运营分得出是哪一项)', new Set([hTo.msg, hTok.msg, hAmt.msg]).size === 3,
      [hTo.msg, hTok.msg, hAmt.msg].join(' | '));
    r = await attempt(() => repoint(H.self.id, TX_H_NOT_MINED));
    check('③交易还没进块 → 拒绝,文案写「还没进块」', !r.ok && /还没进块/.test(r.msg), r.msg || '(没拦住)');
    r = await attempt(() => repoint(H.self.id, TX_H_REVERTED));
    check('③交易在链上执行失败 → 拒绝,文案写「revert」', !r.ok && /revert/.test(r.msg), r.msg || '(没拦住)');
    receiptFail = true;
    r = await attempt(() => repoint(H.self.id, TX_H_REAL));
    receiptFail = false;
    check('③节点故障(查不了)→ 拒绝,文案写「链上核对失败」', !r.ok && /链上核对失败/.test(r.msg), r.msg || '(没拦住)');
    r = await attempt(() => repoint(H.self.id, TX_B));
    check('③新哈希已记在本租户另一笔提现上 → 拒绝(一笔转账只能证明一单)', !r.ok && /另一笔提现/.test(r.msg), r.msg || '(没拦住)');
    r = await attempt(() => repoint(H.self.id, TX_H_REAL, { reason: '  ' }));
    check('③原因为空被拒', !r.ok && /原因/.test(r.msg), r.msg || '(没拦住)');
    check('③以上被拒后单子仍是存疑、哈希没换', (await rowOf(H.self.id)).payoutStatus === 'DISPUTED' && (await rowOf(H.self.id)).txHash === H.hash);
    r = await attempt(() => repoint(H.self.id, TX_H_REAL));
    let rh = await rowOf(H.self.id);
    check('③金库发给这个地址的等额转账 → 回到「已广播」,哈希换成真实付款,旧的挪进 metadata',
      r.ok && rh.payoutStatus === 'SENT' && rh.txHash === TX_H_REAL && metaOf(rh).disputedTxHash === H.hash,
      r.ok ? `${rh.payoutStatus}/${rh.txHash}` : r.msg);
    check('③留下一条「核实已打款」审计', (await audits('payout.dispute.repoint', H.self.id)) === 1);
    const hc = await checkOnePayout(
      { id: rh.id, tenantId: T, network: NETWORK, toAddress: PAYEE, txHash: TX_H_REAL, metadata: rh.metadata, tokenContract: token.contract },
      base(3300n), tenant,
    );
    rh = await rowOf(H.self.id);
    check('③出款监听按常规再核一次:到账', hc.kind === 'confirmed' && rh.payoutStatus === 'CONFIRMED' && rh.status === 'COMPLETED'
      && rh.payoutLogRef === `${NETWORK}:${TX_H_REAL}:0`, `${hc.kind}/${rh.payoutStatus}/${rh.payoutLogRef}`);
    check('③到账后该单名下的同类告警关闭', (await flags(H.self.id, 'OPEN')) === 0 && (await flags(H.self.id, 'RESOLVED')) >= 1,
      `OPEN=${await flags(H.self.id, 'OPEN')} RESOLVED=${await flags(H.self.id, 'RESOLVED')}`);

    // ════ ④ 标记已付 ═════════════════════════════════════════════════════════
    const J = await disputePair();
    await pairOk('标记已付·链上', J);
    const TX_J = nextHash(); const TX_LOW = nextHash();
    receipts.set(lc(TX_J), { block: OK_BLOCK, transfers: [{ from: FAUCET, to: PAYEE, amount: base(3300n) }] });
    receipts.set(lc(TX_LOW), { block: HEAD, transfers: [{ from: FAUCET, to: PAYEE, amount: base(3300n) }] }); // 确认数 1
    r = await attempt(() => markPaid(J.self.id, { method: 'onchain', txHash: TX_LOW, note: '交易所提币补付' }));
    check('④链上方式:确认数不够 → 拒绝,稍后再点', !r.ok && /确认数不够/.test(r.msg), r.msg || '(没拦住)');
    // 收款方 / 币 / 金额 / 未进块 / 查不了 各拒一次且点名那一项(关卡验收 R-2;发出方不限,所以全用水龙头发)
    const jBefore = await prisma.journalEntry.count({ where: { tenantId: T } });
    const TX_J_TO = nextHash(); const TX_J_TOKEN = nextHash(); const TX_J_LOW = nextHash(); const TX_J_NOT_MINED = nextHash();
    receipts.set(lc(TX_J_TO), { block: OK_BLOCK, transfers: [{ from: FAUCET, to: OTHER, amount: base(3300n) }] });
    receipts.set(lc(TX_J_TOKEN), { block: OK_BLOCK, transfers: [{ from: FAUCET, to: PAYEE, amount: base(3300n), token: OTHER_TOKEN }] });
    receipts.set(lc(TX_J_LOW), { block: OK_BLOCK, transfers: [{ from: FAUCET, to: PAYEE, amount: base(3300n) - 1n }] });
    const onchain = (txHash: string) => markPaid(J.self.id, { method: 'onchain', txHash, note: '交易所提币补付' });
    const jTo = await attempt(() => onchain(TX_J_TO));
    check('④链上方式:收款方不对 → 拒绝,文案点名「收款方不对」', !jTo.ok && /收款方不对/.test(jTo.msg), jTo.msg || '(没拦住)');
    const jTok = await attempt(() => onchain(TX_J_TOKEN));
    check('④链上方式:打给这个地址的是别的币 → 拒绝,文案点名「出款代币不对」', !jTok.ok && /出款代币不对/.test(jTok.msg), jTok.msg || '(没拦住)');
    const jAmt = await attempt(() => onchain(TX_J_LOW));
    check('④链上方式:金额比应付少 1 个最小单位 → 拒绝,文案点名「金额不足」', !jAmt.ok && /金额不足/.test(jAmt.msg) && /少于应付/.test(jAmt.msg), jAmt.msg || '(没拦住)');
    check('④链上方式:内容不符的三种拒绝文案彼此不同', new Set([jTo.msg, jTok.msg, jAmt.msg]).size === 3, [jTo.msg, jTok.msg, jAmt.msg].join(' | '));
    r = await attempt(() => onchain(TX_J_NOT_MINED));
    check('④链上方式:交易还没进块 → 拒绝,文案写「还没进块」', !r.ok && /还没进块/.test(r.msg), r.msg || '(没拦住)');
    receiptFail = true;
    r = await attempt(() => onchain(TX_J));
    receiptFail = false;
    check('④链上方式:节点故障(查不了)→ 拒绝,文案写「链上核对失败」', !r.ok && /链上核对失败/.test(r.msg), r.msg || '(没拦住)');
    check('④以上五次被拒后单子仍是存疑、账本零变动', (await rowOf(J.self.id)).payoutStatus === 'DISPUTED'
      && (await prisma.journalEntry.count({ where: { tenantId: T } })) === jBefore);
    const journals0 = await prisma.journalEntry.count({ where: { tenantId: T } });
    r = await attempt(() => markPaid(J.self.id, { method: 'onchain', txHash: TX_J, note: '交易所提币补付' }));
    const rj = await rowOf(J.self.id);
    const mp = (metaOf(rj).manualPayout ?? {}) as Record<string, unknown>;
    check('④链上方式:非金库钱包打给这个地址的足额转账 → 结为已到账', r.ok && rj.payoutStatus === 'CONFIRMED' && rj.status === 'COMPLETED', r.ok ? `${rj.payoutStatus}/${rj.status}` : r.msg);
    check('④这条转账凭证绑定到这一单(一条转账只能证明一单)', rj.payoutLogRef === `${NETWORK}:${TX_J}:0` && rj.txHash === TX_J, `${rj.payoutLogRef}`);
    check('④付款证明记为「链上已核对」,原来挂错的哈希挪进 metadata', mp.verified === 'onchain' && metaOf(rj).disputedTxHash === J.hash, `${String(mp.verified)}`);
    check('④标记已付**不动账本**(钱在申请提现时已离开玩家余额)', (await prisma.journalEntry.count({ where: { tenantId: T } })) === journals0,
      `${journals0} → ${await prisma.journalEntry.count({ where: { tenantId: T } })}`);
    check('④该单名下的同类告警关闭、留下一条「标记已付」审计', (await flags(J.self.id, 'OPEN')) === 0 && (await audits('payout.mark-paid', J.self.id)) === 1);
    const K = await disputePair();
    await pairOk('同一哈希再标', K);
    r = await attempt(() => markPaid(K.self.id, { method: 'onchain', txHash: TX_J, note: '拿同一笔再证明一单' }));
    check('④同一条转账再拿去标另一笔存疑单 → 拒绝', !r.ok && /一笔转账只能证明一单/.test(r.msg) && (await rowOf(K.self.id)).payoutStatus === 'DISPUTED', r.msg || '(没拦住)');
    // 两个运营**同时**拿同一条转账去证明两笔:先查占用那一步两边都看不到对方,只能靠凭证唯一绑定挡住后到的那一笔
    const L1 = await disputePair(); const L2 = await disputePair();
    await pairOk('并发标记 L1', L1); await pairOk('并发标记 L2', L2);
    const TX_L = nextHash();
    receipts.set(lc(TX_L), { block: OK_BLOCK, transfers: [{ from: FAUCET, to: PAYEE, amount: base(3300n) }] });
    const lr = await Promise.allSettled([
      markPaid(L1.self.id, { method: 'onchain', txHash: TX_L, note: '并发 1' }),
      markPaid(L2.self.id, { method: 'onchain', txHash: TX_L, note: '并发 2' }),
    ]);
    const lDone = [await rowOf(L1.self.id), await rowOf(L2.self.id)].filter((x) => x.payoutStatus === 'CONFIRMED').length;
    check('④两单同时用同一条转账标已付:只成一单(凭证唯一绑定兜住并发)', lr.filter((x) => x.status === 'fulfilled').length === 1 && lDone === 1,
      `成功 ${lr.filter((x) => x.status === 'fulfilled').length} / 已到账 ${lDone}`);

    const M = await disputePair();
    await pairOk('标记已付·链下', M);
    const missing: Array<[string, Record<string, string>, RegExp]> = [
      ['凭证号', { ref: '' }, /凭证号/], ['付款方', { payer: '   ' }, /付款方/],
      ['付款时间', { paidAt: '不是时间' }, /付款时间/], ['说明', { note: ' \t ' }, /说明/],
    ];
    for (const [what, patch, re] of missing) {
      r = await attempt(() => markPaid(M.self.id, { ...offchainProof, ...patch }));
      check(`④链下方式:缺「${what}」(含纯空白)被服务端拒`, !r.ok && re.test(r.msg), r.msg || '(没拦住)');
    }
    check('④链下缺项被拒后单子仍是存疑', (await rowOf(M.self.id)).payoutStatus === 'DISPUTED');
    r = await attempt(() => markPaid(M.self.id, offchainProof));
    const rm = await rowOf(M.self.id);
    const mpm = (metaOf(rm).manualPayout ?? {}) as Record<string, unknown>;
    check('④链下方式四项齐全 → 结为已到账,记为「链下未核对」,不挂任何链上哈希与凭证',
      r.ok && rm.payoutStatus === 'CONFIRMED' && rm.status === 'COMPLETED' && mpm.verified === 'offchain' && rm.txHash === null && rm.payoutLogRef === null
        && mpm.ref === offchainProof.ref && mpm.payer === offchainProof.payer,
      r.ok ? `${rm.payoutStatus}/${String(mpm.verified)}/${rm.txHash}/${rm.payoutLogRef}` : r.msg);

    // 非存疑单一律拒:排队单上标已付会绕过签名器,已广播单交给监听
    const N = await mkTx({ payoutStatus: 'SENT', txHash: nextHash() });
    const Q = await mkTx({});
    const nr = await attempt(() => refund(N.id));
    const np = await attempt(() => repoint(N.id, TX_H_REAL));
    const nm = await attempt(() => markPaid(N.id, offchainProof));
    const qm = await attempt(() => markPaid(Q.id, offchainProof));
    check('④已广播单:「核实并退回」被拒', !nr.ok && /不在「打款存疑/.test(nr.msg), nr.msg || '(没拦住)');
    check('④已广播单:「核实已打款」被拒', !np.ok && /不在「打款存疑/.test(np.msg), np.msg || '(没拦住)');
    check('④已广播单:「标记已付」被拒', !nm.ok && /不在「打款存疑/.test(nm.msg), nm.msg || '(没拦住)');
    check('④排队单:「标记已付」被拒(否则绕过签名器)', !qm.ok && /不在「打款存疑/.test(qm.msg), qm.msg || '(没拦住)');
    check('④非存疑单被拒后状态没变', (await rowOf(N.id)).payoutStatus === 'SENT' && (await rowOf(Q.id)).payoutStatus === 'QUEUED');
    await prisma.transaction.delete({ where: { id: Q.id } }); // 别让它混进 ⑤ 的超时重领

    // ════ ⑤ 探针三态接到两条既有路径 ════════════════════════════════════════
    const NEED5 = base(5000n);
    const stale = { payoutClaimedAt: new Date(0), payoutFirstClaimedAt: ago(5), payoutAttempts: 1 };
    // (a) 判死单(被签名器领取过、release 到 STALLED)→ 运营点「退回」
    const S5 = await mkTx({ net: 5000n, fee: 200n, payoutStatus: 'STALLED', payoutRetryAt: null, ...stale, payoutAttempts: 5 });
    const b5 = await bal(p1.id);
    const failS5 = () => W.failPayout({ transactionId: S5.id, tenantId: T, isPlatform: false, reason: 'e2e 判死退回', actorLabel: 'e2e' });
    logsFail = true;
    r = await attempt(failS5);
    logsFail = false;
    check('⑤判死单退回 · 节点故障:拒绝(查不了 ≠ 没付过)', !r.ok && /链上核对失败/.test(r.msg), r.ok ? '(没拦住 —— 直接退了)' : r.msg);
    const TX_BIG5 = nextHash();
    logs = [treasuryLog(TX_BIG5, NEED5 + NEED5 / 5n, 990)];
    r = await attempt(failS5);
    check('⑤判死单退回 · 链上只有一笔比应付多的金库转账:拒绝并回显候选,不自动认领、不退',
      !r.ok && r.err instanceof W.PayoutCandidateError && (r.err as InstanceType<typeof W.PayoutCandidateError>).candidateTxHash === TX_BIG5
        && (await rowOf(S5.id)).txHash === null,
      r.ok ? '(没拦住 —— 退了钱)' : r.msg);
    check('⑤两次被拒后钱没动、单子仍是「打款失败·待处理」', (await bal(p1.id)) === b5 && (await rowOf(S5.id)).payoutStatus === 'STALLED');
    logs = [];
    r = await attempt(failS5);
    const rs5 = await rowOf(S5.id);
    check('⑤判死单退回 · 链上明确没有:退回全额(含手续费)', r.ok && (await bal(p1.id)) - b5 === 5200n && rs5.payoutStatus === 'FAILED' && rs5.status === 'CANCELLED',
      r.ok ? `余额差 ${(await bal(p1.id)) - b5} / ${rs5.payoutStatus}` : r.msg);

    // (b) 超时重领(被领取过、又回到队列的单)
    const R = await mkTx({ net: 5000n, ...stale });
    logs = [treasuryLog(nextHash(), NEED5 + NEED5 / 5n, 990)];
    let won = await W.claimQueuedPayouts(T, 20);
    let rr = await rowOf(R.id);
    check('⑤超时重领 · 链上只有比应付多的金库转账:不认领,照常交签名器(9 月 3 日误认领的形态)',
      won.some((p) => p.id === R.id) && rr.payoutStatus === 'QUEUED' && rr.txHash === null, `handed=${won.some((p) => p.id === R.id)} ${rr.payoutStatus}/${rr.txHash}`);
    await prisma.transaction.update({ where: { id: R.id }, data: { payoutClaimedAt: new Date(0) } });
    const TX_EQ5 = nextHash();
    logs = [treasuryLog(TX_EQ5, NEED5, 990)];
    won = await W.claimQueuedPayouts(T, 20);
    rr = await rowOf(R.id);
    check('⑤超时重领 · 等额的金库转账:恢复成已广播,不再交签名器', !won.some((p) => p.id === R.id) && rr.payoutStatus === 'SENT' && rr.txHash === TX_EQ5,
      `handed=${won.some((p) => p.id === R.id)} ${rr.payoutStatus}/${rr.txHash}`);
    const R2 = await mkTx({ net: 5000n, ...stale });
    logsFail = true;
    won = await W.claimQueuedPayouts(T, 20);
    let rr2 = await rowOf(R2.id);
    const note1 = String(metaOf(rr2).payoutFailNote ?? '');
    check('⑤超时重领 · 节点故障:本轮不交签名器,原因写在单子上', !won.some((p) => p.id === R2.id) && rr2.payoutStatus === 'QUEUED' && /链上核对失败/.test(note1),
      `handed=${won.some((p) => p.id === R2.id)} note=${note1}`);
    const u1 = rr2.updatedAt.getTime();
    won = await W.claimQueuedPayouts(T, 20);
    rr2 = await rowOf(R2.id);
    logsFail = false;
    check('⑤再轮询一次:仍不派,原因没变就不写库(updatedAt 不变,不会把单子从卡单线上藏起来)',
      !won.some((p) => p.id === R2.id) && rr2.updatedAt.getTime() === u1 && String(metaOf(rr2).payoutFailNote ?? '') === note1,
      `updatedAt ${u1} → ${rr2.updatedAt.getTime()}`);

    // ════ ⑥ 对账页「已广播未确认」卡单线 ═════════════════════════════════════
    const D6 = await mkTx({ payoutStatus: 'DISPUTED', txHash: nextHash(), updatedAt: new Date() });
    const S6a = await mkTx({ payoutStatus: 'SENT', txHash: nextHash(), updatedAt: ago(5) });
    const S6b = await mkTx({ payoutStatus: 'SENT', txHash: nextHash(), updatedAt: ago(40) });
    const cut = ago(30);
    const stuck = await findStuckSent({ tenantId: T }, cut);
    const ids = stuck.map((s) => s.id);
    const n = await countStuckSent({ tenantId: T }, cut);
    check('⑥前置:在列笔数没到列表上限(否则「计数 = 列表条数」比不出东西)', stuck.length < 30, String(stuck.length));
    check('⑥存疑单不看时长,刚更新过也在列(它不会自己好)', ids.includes(D6.id));
    check('⑥已广播 40 分钟未确认在列', ids.includes(S6b.id));
    check('⑥已广播 5 分钟不在列(还在正常确认窗口里)', !ids.includes(S6a.id));
    check('⑥计数与列表同口径', n === stuck.length, `count=${n} list=${stuck.length}`);
    check('⑥卡单线下发真实状态(页面按它渲染标签)', stuck.find((s) => s.id === D6.id)?.payoutStatus === 'DISPUTED');

    // ════ ⑦ 出款监听的诊断话也说出是哪一项(关卡验收 R-2 同类,PO 2026-09-11 定一起改)═══════════
    // 走真实的 checkOnePayout,并按确认轮的传法带上单据的小数位(金额要写成可读数 + 币种)。
    {
      const watch = async (transfer: Xfer) => {
        const hash = nextHash();
        receipts.set(lc(hash), { block: OK_BLOCK, transfers: [transfer] });
        const row = await mkTx({ payoutStatus: 'SENT', txHash: hash, metadata: { payoutCurrency: token.symbol } });
        const arg = { id: row.id, tenantId: T, network: NETWORK, toAddress: PAYEE, txHash: hash, metadata: row.metadata, tokenContract: token.contract, tokenDecimals: token.decimals };
        const res = await checkOnePayout(arg, base(3300n), tenant);
        const after = await rowOf(row.id);
        return { res, arg, after, note: String(metaOf(after).payoutCheckNote ?? '') };
      };
      const wTo = await watch({ from: TREASURY, to: OTHER, amount: base(3300n) });
      check('⑦监听:收款方不对 → 单子上的诊断话点名「收款方不对」', wTo.res.kind === 'issue' && /收款方不对/.test(wTo.note), wTo.note);
      const wTok = await watch({ from: TREASURY, to: PAYEE, amount: base(3300n), token: '0x1111111111111111111111111111111111111111' });
      check('⑦监听:打给收款地址的是别的币 → 诊断话点名「出款代币不对」', wTok.res.kind === 'issue' && /出款代币不对/.test(wTok.note), wTok.note);
      const wAmt = await watch({ from: TREASURY, to: PAYEE, amount: base(3300n) - 1n });
      check('⑦监听:金额少于应付 → 诊断话点名「金额不足」并写出可读金额与币种', wAmt.res.kind === 'issue' && /金额不足/.test(wAmt.note)
        && wAmt.note.includes(`33 ${token.symbol}`), wAmt.note);
      check('⑦监听:三种诊断话彼此不同', new Set([wTo.note, wTok.note, wAmt.note]).size === 3, [wTo.note, wTok.note, wAmt.note].join(' | '));
      const again = await checkOnePayout({ ...wTok.arg, metadata: wTok.after.metadata }, base(3300n), tenant);
      const tok2 = await rowOf(wTok.after.id);
      check('⑦同一笔再核一次:诊断话不变、不写库(updatedAt 不变 —— 否则对账页卡单线又会把它藏起来)',
        again.kind === 'issue' && tok2.updatedAt.getTime() === wTok.after.updatedAt.getTime() && String(metaOf(tok2).payoutCheckNote) === wTok.note,
        `${wTok.after.updatedAt.toISOString()} → ${tok2.updatedAt.toISOString()}`);
    }
  } finally {
    cap?.stop();
    for (const tid of [T, other.id]) {
      await prisma.riskFlag.deleteMany({ where: { tenantId: tid } });
      await prisma.auditLog.deleteMany({ where: { tenantId: tid } });
      await prisma.notification.deleteMany({ where: { tenantId: tid } });
      // 先删投递行再删事件行 —— 只删事件的话,指向它们的 EventDispatch 会变成孤儿堵住投递队列
      // (test/schedulerSplit.test.ts 那条测试库卫生守卫)。
      await prisma.eventDispatch.deleteMany({ where: { tenantId: tid } });
      await prisma.analyticsEvent.deleteMany({ where: { tenantId: tid } });
      await prisma.transaction.deleteMany({ where: { tenantId: tid } });
      await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: tid } } });
      await prisma.journalEntry.deleteMany({ where: { tenantId: tid } });
      await prisma.account.deleteMany({ where: { tenantId: tid } });
      await prisma.user.deleteMany({ where: { tenantId: tid } });
      await prisma.tenant.delete({ where: { id: tid } });
    }
    // ⓪ 的确认轮替每个活跃租户写过告警状态行:本次新出现的删掉,原有的写回原值。
    await prisma.systemState.deleteMany({ where: { key: { startsWith: ALERT_KEY_PREFIX, notIn: alertKeysBefore.map((k) => k.key) } } });
    for (const k of alertKeysBefore) {
      await prisma.systemState.upsert({ where: { key: k.key }, create: { key: k.key, value: k.value }, update: { value: k.value } });
    }
    stub.close();
    globalThis.fetch = origFetch;
  }
  console.log(failed ? '\n出款存疑单 E2E:失败' : '\n出款存疑单 E2E:全部通过');
  process.exit(failed);
}

main().catch((e) => { console.error(e); process.exit(1); });
