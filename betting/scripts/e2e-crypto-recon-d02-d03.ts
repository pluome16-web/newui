// 加密出款正反向核对(D02)· 归集反向核对(D03)· 出款三方闭合(D20)· 判定与建单 服务层 E2E
// (betting_test 专用)。T8b,战役「对账优化」。
//
// ── 它证明什么(①–⑬ 对应任务卡 §2 第5条)──────────────────────────────────────
// ① 提现三方全对上(收款地址·代币·净额·D20 账本闭合)→ 一致,不建单。EVM 与 TRON 各一份,
//    证明 `payoutChainCheck.addrKey` 在两条链族上都算得对(TRON→hex20、EVM 小写)。
// ② 净额差 1 个原始单位 → amount_diff(diffMinor 有符号);收款地址不符(同一 txHash/logIndex
//    精确配对到,但地址字段对不上)→ field_diff。
// ③ 我方 CONFIRMED、本窗口无观测:点查「存在且相等」→ 一致;「不存在」→ theirs_missing;
//    「查不了」→ 核不了,不建单。
// ④ DISPUTED 单:计入"核不了",不比、不建单。
// ⑤ 同一笔交易(同 txHash)不同 logIndex 各自独立判定:一个 logIndex 对上我方提现 → 一致;
//    另一个 logIndex(同一笔交易里捎带的国库内部划转)→ 一致(内部划转),互不干扰。
//    ⚠️ 自曝(与任务卡字面「一笔交易付多张单」的差异,详见最终回报):`withdrawals.ts` 的
//    `markPayoutSent`/`repointDisputedPayout` 都会拒绝"同一 txHash 已记在本租户另一笔提现上"
//    (`payoutTxHashTakenByOther`,WD-2 的一部分),**两笔真实提现结构上不可能共享同一个
//    txHash**——这是既有出款执行层的设计,T8b 明确不改它。用"同一笔交易里一个 logIndex 对
//    提现、另一个 logIndex 是内部划转"来验证同一份配对函数按 (txHash, logIndex) 精确区分、
//    不会把同一笔交易的多条转账混判,这与原意("同一 txHash 下的多个 logIndex 要各自判对")
//    是同一件事的可构造版本。
// ⑥ 国库转出配不上任何提现:收款方不是本租户任何地址 → unregistered_outflow(D02,严重);
//    收款方是本租户另一个国库地址 → 一致(内部划转,见⑤)。
// ⑦ 充值地址转出:到本租户国库、有 SweepRecord → 一致;到国库但无 SweepRecord → 待判、
//    不建单(等 sweepVerify.ts 补录);到未登记地址 → unregistered_outflow(D03,严重)。
// ⑧ D20:CONFIRMED 提现的冻结凭证被删掉 → ledger_link_missing;两条不同的"到达 CONFIRMED"
//    的路径(`confirmPayout` 直接确认 / `markDisputedPaid` offchain 方式绕过 DISPUTED)
//    各建一笔提现,D20 都查到同一条 `withdraw:request:<id>` 凭证 → 都判一致(见路径表二:
//    提现只有一条入账路,"各一张单"验的是多条状态推进路径都能找到同一条凭证,不是多种键格式)。
// ⑨ 批量熔断:候选 100 张不熔断、101 张熔断(零建单);经 T8a 的放行服务函数放行 D02 的
//    这条熔断记录 → 该窗口逐笔建单。
// ⑩ 自愈(D-521 第一轮退回修复,四组):
//    ⑩a SENT、后来点查到且相等 → 自愈关单;
//    ⑩b CONFIRMED(`confirmPayout` 正常路径,有真实 logIndex)但链上仍点查不到这笔转出
//       → 不自愈(受阻,不是"CONFIRMED 就直接愈");
//    ⑩c CONFIRMED(`markDisputedPaid` offchain 路径,`txHash` 为 `null`)→ 不自愈(受阻,
//       "没有链上哈希需要人工核对"——这正是退回意见点名的反例场景);
//    ⑩d CONFIRMED 且 `logIndex` 从 `payoutLogRef` 正确解析、点查到且相等 → 自愈关单
//       (证明 logIndex 是真的解析出来传给点查,不是恒传 `null` 侥幸蒙对)。
//    另外单独直接调 `defaultPointQuery`(不经点查桩)验证:`logIndex` 为 `null` 时统一判
//    「核不了」,不许判 `found:false`(生产实现层面的同一条纪律)。
// ⑪ 跨租户隔离:租户 B 的出款/观测不影响租户 A,反之亦然。
// ⑫ 不动钱:D02/D03 判定前后,分录数与玩家余额不变(判定纯读,不写账)。
// ⑬ 幂等:同一窗口再跑一轮,不重复建单(`seenCount` 累加),`ReconRun` 仍每次追加一行。
// ⑭(T8h-1,卡第 3 节 ⑥–⑩)转出侧清单外代币与零值转出一律忽略(PO 定 A,D-623),独立租户 C:
//    ⑥ 国库 / 充值地址转出清单外代币(含同名假 USDT)→ 不建单,run 摘要忽略笔数;⑦ 真 USDT 零值转出 → 不建单,灰尘 +1;
//    ⑧ EVM 清单外那一行(合约只在 `token` 字段)→ 不建单;⑨ 清单内非零转出到未登记地址 → 仍建严重单;⑩ 隔离 · 不动钱。
// T8h-1 同时把本文件 TRON 观测改成真实形状(**不带 `event_index`**,事实键走取数层复合键):① 的 TRON 那条
//    「三方全对上」因此只有在「无序号按交易号 + 收款地址 + 代币合约匹配」修好之后才绿(改前红 = 缺陷本身)。
//
// 全程自建租户(trackTenant),不借用共享夹具租户;提现状态一律走真实推进函数
// (`requestWithdrawal`/`approveWithdrawal`/`claimQueuedPayouts`/`markPayoutSent`/`confirmPayout`/
// `markPayoutDisputed`/`markDisputedPaid`),只有⑧a 的"删凭证"是刻意构造的异常(与 D01 E2E
// 用 `prisma.depositOrder.create` 直接插入 CREDITED 单同一手法:模拟数据损坏,不是正常业务路径)。
// 链上"这一轮窗口已核完"与观测用 `recordRun`/`recordObservation` 直接写,不依赖真实 RPC。
import crypto from 'node:crypto';
import { ethers } from 'ethers';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import {
  requestWithdrawal, approveWithdrawal, claimQueuedPayouts, markPayoutSent, confirmPayout,
  markPayoutDisputed, markDisputedPaid,
} from '../src/lib/withdrawals';
import {
  runD02ForTenantNetwork, runD03ReverseForTenantNetwork, defaultPointQuery, type PointQuery,
} from '../src/lib/cryptoRecon';
import { decideCircuitBreak } from '../src/lib/reconCircuitBreakActions';
import { selfHealOpenExceptions } from '../src/lib/reconExceptionEscalate';
import { recordRun, recordObservation } from '../src/lib/reconEvidence';
import { tenantDayStr } from '../src/lib/reconEvidenceSpec';
import { dimensionOf as chainDimensionOf } from '../src/lib/chainEvidenceSpec';
import { tronFactKey } from '../src/lib/chainEvidence';
import { CIRCUIT_BREAKER_THRESHOLD } from '../src/lib/cryptoReconSpec';
import { networkConfig } from '../src/lib/networks';
import { payoutBaseUnits } from '../src/lib/fundsMath';
import { anchorTokenContract } from '../src/lib/sweepVerifySpec';
import { encryptSecret } from '../src/lib/secretBox';
import { runE2E, trackTenant, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_key, v) => (typeof v === 'bigint' ? v.toString() : v));
}

const EVM = 'ARBITRUM_SEPOLIA' as const;
const TRON = 'NILE' as const;
const CHAIN_DIM_EVM = chainDimensionOf(EVM);
const CHAIN_DIM_TRON = chainDimensionOf(TRON);
const CFG_EVM = networkConfig(EVM);
const CFG_TRON = networkConfig(TRON);
const TOKEN_EVM = CFG_EVM.tokens[0]; // USDC, decimals 6
const TOKEN_TRON = CFG_TRON.payoutToken!; // USDT(TRC20), decimals 6

// 一批 base58check 有效的 Tron 地址(checksum 正确,离线算出,不依赖真实链)——
// 20 字节 payload 各不相同,`decodeTron` 的 checksum 校验通不过就不是"合法格式的假地址"。
const TRON_ADDR = [
  'T9yZSsWwyjoXo1Zyrzdbz6yZQYQXznhbTc', // treasury1
  'T9yutgfAokV7Rr5L8icVT4FyuJ4jhGRVMP', // treasury2
  'T9zGLVoPdmAh4gagQSbNv1YQQ3iwTkzw3n', // deposit address
  'T9zcnJwcTmrGhX62gAaGNxpptoP9FFX9HP', // unregistered(既非国库也非充值地址)
  'T9zyE85qHnXrLMbNwtZ9qv7FPZ3LuFtUED', // 玩家提现收款地址
] as const;

async function main() {
  const stamp = Date.now();
  const todayUtc = tenantDayStr(new Date(), 0);
  // ⚠️ 自曝(与 D01 E2E 的 `mkTx` 不同,不能照抄):这里的哈希会真的喂进
  // `markPayoutSent` 的 `isValidTxHash` 校验(`/^0x[0-9a-f]{64}$/i`/`/^[0-9a-f]{64}$/i`),
  // D01 E2E 把可读标签(如 "consistent")直接拼进十六进制字符串里的写法在这里行不通——
  // 标签里的 n/s/i/t 等字母不是合法十六进制字符,会被 `markPayoutSent` 拒收。改成纯随机
  // 十六进制,靠 JS 变量名(`tx1`/`tx2a`…)做可读性,不靠哈希本身。
  const mkEvmTx = () => `0x${crypto.randomBytes(32).toString('hex')}`;
  const mkTronTx = () => crypto.randomBytes(32).toString('hex');

  // ══ 夹具:自建租户 A(EVM+TRON 两条链都配好国库/充值地址)、B(隔离对照) ═══════════
  const treasuryEvm1 = `0x${crypto.randomBytes(20).toString('hex')}`.toLowerCase();
  const treasuryEvm2 = `0x${crypto.randomBytes(20).toString('hex')}`.toLowerCase();
  const depositEvm = `0x${crypto.randomBytes(20).toString('hex')}`.toLowerCase();
  const unregisteredEvm = `0x${crypto.randomBytes(20).toString('hex')}`.toLowerCase();
  const playerToAddrEvm = `0x${crypto.randomBytes(20).toString('hex')}`.toLowerCase();

  const tenantA = await prisma.tenant.create({
    data: {
      slug: `e2e-t8b-a-${stamp}`, name: 'T8b D02/D03 判定 E2E · A', status: 'ACTIVE',
      config: {
        timezone: 0,
        custody: {
          enabled: [EVM, TRON],
          evm: { verified: true }, tron: { verified: true },
          treasury: { evm: [treasuryEvm1, treasuryEvm2], tron: [TRON_ADDR[0], TRON_ADDR[1]] },
        },
      },
    },
  });
  trackTenant(tenantA.id);
  // ⚠️ 自曝(证伪 e 需要):B 的国库地址集**故意**把 A 的 `treasuryEvm1` 也包含进来
  // (与它自己真正的国库地址 `treasuryEvmB` 并列)。原因:D02 反向候选是先按 `tenantId` 查观测、
  // 再用"这笔转账的 from 在不在本租户国库地址集里"分类——如果只让 B 有一个与 A 完全不重叠的
  // 地址集,那么就算查询漏了 `tenantId` 条件、把 A 的观测也读了出来,downstream 的地址分类
  // 也会把它们判成"跟 B 无关"而自然滤掉,证伪根本露不出来(第一版就是这样,复测 EXIT=0,
  // 排查后改的)。故意造一个地址重叠,让"漏了租户条件"这件事在分类之后仍然可观测——这正是
  // ⑪ 要验的"是不是真的按 tenantId 隔离",不是"地址凑巧不重叠导致的假隔离"。
  const treasuryEvmB = `0x${crypto.randomBytes(20).toString('hex')}`.toLowerCase();
  const tenantB = await prisma.tenant.create({
    data: {
      slug: `e2e-t8b-b-${stamp}`, name: 'T8b D02/D03 判定 E2E · B(隔离对照)', status: 'ACTIVE',
      config: { timezone: 0, custody: { enabled: [EVM], evm: { verified: true }, treasury: { evm: [treasuryEvmB, treasuryEvm1] } } },
    },
  });
  trackTenant(tenantB.id);

  const playerA = await prisma.user.create({ data: { tenantId: tenantA.id, username: `t8b-player-a-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const playerB = await prisma.user.create({ data: { tenantId: tenantB.id, username: `t8b-player-b-${stamp}`, passwordHash: 'x'.repeat(60) } });
  await prisma.depositAddress.create({ data: { tenantId: tenantA.id, userId: playerA.id, family: 'EVM', address: depositEvm } });
  await prisma.depositAddress.create({ data: { tenantId: tenantA.id, userId: playerA.id, family: 'TRON', address: TRON_ADDR[2] } });

  // 充够钱(EVM 提现 12 笔 × $50、TRON 提现 1 笔 × $30,留足余量)。
  await prisma.$transaction(async (tx) => {
    const userAcc = await getOrCreateAccount(tx, { tenantId: tenantA.id, type: 'USER', currency: 'USD', userId: playerA.id });
    const extAcc = await getOrCreateAccount(tx, { tenantId: tenantA.id, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-crypto-recon-d02-d03 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId: tenantA.id, type: 'DEPOSIT', metadata: { reason: 'e2e-t8b-fund' },
      postings: [{ account: extAcc, amount: -100_000n }, { account: userAcc, amount: 100_000n }],
    });
  });

  const AMOUNT = 5_000n; const FEE = 200n; const NET = AMOUNT - FEE; // EVM:$50 提现,$2 手续费,$48 净额
  const NET_BASE_EVM = payoutBaseUnits(NET, TOKEN_EVM.decimals);
  const AMOUNT_TRON = 3_000n; const FEE_TRON = 100n; const NET_TRON = AMOUNT_TRON - FEE_TRON;
  const NET_BASE_TRON = payoutBaseUnits(NET_TRON, TOKEN_TRON.decimals);

  const madeWithdrawals: string[] = [];
  /** 建一笔提现(PENDING→QUEUED),返回 id。 */
  async function mkWithdrawal(args: { network: typeof EVM | typeof TRON; toAddress: string }): Promise<string> {
    const isTron = args.network === TRON;
    const cfg = isTron ? CFG_TRON : CFG_EVM;
    const row = await requestWithdrawal({
      tenantId: tenantA.id, userId: playerA.id,
      usdAmount: isTron ? AMOUNT_TRON : AMOUNT, feeCents: isTron ? FEE_TRON : FEE, netCents: isTron ? NET_TRON : NET,
      payoutCurrency: cfg.payoutToken!.symbol, payoutAmount: isTron ? '29' : '48', rate: 1,
      network: args.network, toAddress: args.toAddress,
      payoutTokenContract: cfg.payoutToken!.contract, payoutTokenDecimals: cfg.payoutToken!.decimals,
    });
    madeWithdrawals.push(row.id);
    await approveWithdrawal({ transactionId: row.id, tenantId: tenantA.id, actorLabel: 'e2e', isPlatform: false });
    await claimQueuedPayouts(tenantA.id, 50);
    return row.id;
  }
  /** SENT → CONFIRMED,走真实的 `markPayoutSent` + `confirmPayout`(路径表表一 #1/#2 + #6)。 */
  async function sendAndConfirm(id: string, network: typeof EVM | typeof TRON, txHash: string, logIndex: number): Promise<void> {
    await markPayoutSent({ transactionId: id, tenantId: tenantA.id, isPlatform: false, txHash, actorLabel: 'e2e' });
    const conf = await confirmPayout(id, `${network}:${txHash}:${logIndex}`);
    check(`前置:${id.slice(0, 8)} confirmPayout 成功`, conf === 'ok', conf);
  }

  await markChainRunOk(tenantA.id, CHAIN_DIM_EVM, todayUtc);
  await markChainRunOk(tenantA.id, CHAIN_DIM_TRON, todayUtc);
  await markChainRunOk(tenantB.id, CHAIN_DIM_EVM, todayUtc);

  const exceptionsBefore = await prisma.reconException.count({ where: { tenantId: { in: [tenantA.id, tenantB.id] } } });

  // ══ ① 三方全对上 · EVM(有手续费,验 netCents 口径)══════════════════════════
  const tx1 = mkEvmTx();
  const wd1 = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await sendAndConfirm(wd1, EVM, tx1, 0);
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_EVM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${tx1}:0`, raw: evmRaw({ txHash: tx1, logIndex: 0, from: treasuryEvm1, to: playerToAddrEvm, baseUnits: NET_BASE_EVM }),
  });

  // ① 三方全对上 · TRON(证明 addrKey 的 TRON→hex20 分支与 anchorTokenContract 的 TRON 分支都对)
  const txTron1 = mkTronTx();
  const wdTron1 = await mkWithdrawal({ network: TRON, toAddress: TRON_ADDR[4] });
  await sendAndConfirm(wdTron1, TRON, txTron1, 0);
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_TRON, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    ...tronObs({ txHash: txTron1, from: TRON_ADDR[0], to: TRON_ADDR[4], baseUnits: NET_BASE_TRON }),
  });

  // ══ ② amount_diff · field_diff(EVM)══════════════════════════════════════
  const tx2a = mkEvmTx();
  const wd2a = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await sendAndConfirm(wd2a, EVM, tx2a, 0);
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_EVM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${tx2a}:0`, raw: evmRaw({ txHash: tx2a, logIndex: 0, from: treasuryEvm1, to: playerToAddrEvm, baseUnits: NET_BASE_EVM - 1n }),
  });
  const tx2b = mkEvmTx();
  const wd2b = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await sendAndConfirm(wd2b, EVM, tx2b, 0);
  await recordObservation({
    // 主键(txHash+logIndex)精确配到 wd2b,但观测的收款地址与单据不符 → field_diff。
    tenantId: tenantA.id, dimension: CHAIN_DIM_EVM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${tx2b}:0`, raw: evmRaw({ txHash: tx2b, logIndex: 0, from: treasuryEvm1, to: unregisteredEvm, baseUnits: NET_BASE_EVM }),
  });

  // ══ ③ CONFIRMED、本窗口无观测 → 点查三态 ══════════════════════════════════
  const tx3a = mkEvmTx();
  const wd3a = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await sendAndConfirm(wd3a, EVM, tx3a, 0); // 不建观测
  const tx3b = mkEvmTx();
  const wd3b = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await sendAndConfirm(wd3b, EVM, tx3b, 0);
  const tx3c = mkEvmTx();
  const wd3c = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await sendAndConfirm(wd3c, EVM, tx3c, 0);

  // ══ ⑩ 自愈专用:停在 SENT(不 confirm)的 theirs_missing ══════════════════════
  // ⚠️ 自曝:不能借用 ③b 的那笔(CONFIRMED)来测自愈——`payoutTheirsMissingVerdict`
  // 对 `payoutStatus === 'CONFIRMED'` 是**无条件** `heal`(不看点查),借它测自愈只会
  // 测到这条短路分支,测不到"仍是 SENT、后来点查到"这条真正要验的分支(纯层判据见
  // `reconExceptionSelfHealSpec.ts`)。这里专门造一笔停在 SENT 的提现。
  const tx10 = mkEvmTx();
  const wd10 = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await markPayoutSent({ transactionId: wd10, tenantId: tenantA.id, isPlatform: false, txHash: tx10, actorLabel: 'e2e' });

  // ══ ⑩b/⑩c/⑩d 自愈专用(D-521 第一轮退回修复,三笔各停在不同状态)═══════════════
  // ⑩b:后面会 confirmPayout 到 CONFIRMED(真实 logIndex),但链上"仍然"点不到这笔转出——
  // 验证 CONFIRMED 不再无条件自愈。
  const tx10b = mkEvmTx();
  const wd10b = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await markPayoutSent({ transactionId: wd10b, tenantId: tenantA.id, isPlatform: false, txHash: tx10b, actorLabel: 'e2e' });
  // ⑩c:后面会走 `markDisputedPaid` offchain 路径到 CONFIRMED、`txHash` 变 `null`——
  // 指挥官退回意见点名的反例场景本尊。
  const tx10c = mkEvmTx();
  const wd10c = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await markPayoutSent({ transactionId: wd10c, tenantId: tenantA.id, isPlatform: false, txHash: tx10c, actorLabel: 'e2e' });
  // ⑩d:后面会 confirmPayout 到 CONFIRMED(真实 logIndex),链上这次真的点查到且金额相等——
  // 证明 logIndex 是从 `payoutLogRef` 正确解析出来传给点查的(自愈桩只认这一个精确 logIndex),
  // 不是恒传 `null` 蒙对。
  const tx10d = mkEvmTx();
  const wd10d = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await markPayoutSent({ transactionId: wd10d, tenantId: tenantA.id, isPlatform: false, txHash: tx10d, actorLabel: 'e2e' });

  // ══ ④ DISPUTED → 核不了、不建单 ═══════════════════════════════════════════
  const tx4 = mkEvmTx();
  const wd4 = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await markPayoutSent({ transactionId: wd4, tenantId: tenantA.id, isPlatform: false, txHash: tx4, actorLabel: 'e2e' });
  const disputedOk = await markPayoutDisputed(wd4, { txHash: tx4, logRef: `${EVM}:${mkEvmTx()}:0`, transferBaseUnits: 1n });
  check('前置:④ 提现已转入 DISPUTED', disputedOk === true, String(disputedOk));

  // ══ ⑤ 同一笔交易、不同 logIndex 各自独立判定(见文件头自曝)══════════════════
  const tx5 = mkEvmTx();
  const wd5 = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await sendAndConfirm(wd5, EVM, tx5, 0);
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_EVM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${tx5}:0`, raw: evmRaw({ txHash: tx5, logIndex: 0, from: treasuryEvm1, to: playerToAddrEvm, baseUnits: NET_BASE_EVM }),
  });
  // 同一笔交易的 logIndex 1:国库互转(不对应任何提现)。
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_EVM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${tx5}:1`, raw: evmRaw({ txHash: tx5, logIndex: 1, from: treasuryEvm1, to: treasuryEvm2, baseUnits: 1_000_000n }),
  });

  // ══ ⑥ 国库转出配不上提现:unregistered_outflow vs 内部划转(EVM,独立观测)══════
  const tx6a = mkEvmTx();
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_EVM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${tx6a}:0`, raw: evmRaw({ txHash: tx6a, logIndex: 0, from: treasuryEvm1, to: unregisteredEvm, baseUnits: 2_000_000n }),
  });

  // ══ ⑦ D03:充值地址转出(EVM)═════════════════════════════════════════════
  const tx7a = mkEvmTx(); // 有 SweepRecord → 一致
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_EVM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${tx7a}:0`, raw: evmRaw({ txHash: tx7a, logIndex: 0, from: depositEvm, to: treasuryEvm1, baseUnits: 3_000_000n }),
  });
  await prisma.sweepRecord.create({
    data: {
      tenantId: tenantA.id, network: EVM, fromAddress: depositEvm, toAddress: treasuryEvm1,
      baseUnits: 3_000_000n, usdCents: 300n, txHash: tx7a, tokenContract: anchorTokenContract(TOKEN_EVM.contract, 'EVM'),
    },
  });
  const tx7b = mkEvmTx(); // 到国库但无 SweepRecord → 待判、不建单
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_EVM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${tx7b}:0`, raw: evmRaw({ txHash: tx7b, logIndex: 0, from: depositEvm, to: treasuryEvm1, baseUnits: 4_000_000n }),
  });
  const tx7c = mkEvmTx(); // 到未登记地址 → unregistered_outflow
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_EVM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${tx7c}:0`, raw: evmRaw({ txHash: tx7c, logIndex: 0, from: depositEvm, to: unregisteredEvm, baseUnits: 5_000_000n }),
  });

  // ══ ⑥/⑦ TRON 版本(证明两套判据在 TRON 网络同样成立)══════════════════════
  const tx6Tron = mkTronTx();
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_TRON, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    ...tronObs({ txHash: tx6Tron, from: TRON_ADDR[0], to: TRON_ADDR[1], baseUnits: 1_000_000n }), // 内部划转 → 一致
  });
  const tx6TronBad = mkTronTx();
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_TRON, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    ...tronObs({ txHash: tx6TronBad, from: TRON_ADDR[0], to: TRON_ADDR[3], baseUnits: 1_500_000n }), // 未登记地址 → unregistered_outflow
  });
  const tx7Tron = mkTronTx(); // D03:充值地址转出到国库、有 SweepRecord → 一致
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_TRON, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    ...tronObs({ txHash: tx7Tron, from: TRON_ADDR[2], to: TRON_ADDR[0], baseUnits: 2_500_000n }),
  });
  await prisma.sweepRecord.create({
    data: {
      tenantId: tenantA.id, network: TRON, fromAddress: TRON_ADDR[2], toAddress: TRON_ADDR[0],
      baseUnits: 2_500_000n, usdCents: 250n, txHash: tx7Tron, tokenContract: anchorTokenContract(TOKEN_TRON.contract, 'TRON'),
    },
  });
  const tx7TronUnreg = mkTronTx(); // D03:充值地址转出到未登记地址 → unregistered_outflow
  await recordObservation({
    tenantId: tenantA.id, dimension: CHAIN_DIM_TRON, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    ...tronObs({ txHash: tx7TronUnreg, from: TRON_ADDR[2], to: TRON_ADDR[3], baseUnits: 500_000n }),
  });

  // ══ ⑧ D20:删凭证 → ledger_link_missing;两条到 CONFIRMED 的路径都判一致 ══════
  const tx8a = mkEvmTx();
  const wd8a = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await sendAndConfirm(wd8a, EVM, tx8a, 0);
  const delCount = await prisma.journalEntry.deleteMany({ where: { tenantId: tenantA.id, idempotencyKey: `withdraw:request:${wd8a}` } });
  check('前置:⑧a 冻结凭证已删除(构造异常,模拟数据损坏)', delCount.count === 1, String(delCount.count));
  await recordObservation({ // 给它一份正常观测,好让它在 D02 正向那一段是"一致"(不干扰 D20 那段的独立断言)
    tenantId: tenantA.id, dimension: CHAIN_DIM_EVM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${tx8a}:0`, raw: evmRaw({ txHash: tx8a, logIndex: 0, from: treasuryEvm1, to: playerToAddrEvm, baseUnits: NET_BASE_EVM }),
  });

  // 路径 7(`markDisputedPaid` offchain,不走链上核对):SENT → DISPUTED → CONFIRMED。
  const tx8c = mkEvmTx();
  const wd8c = await mkWithdrawal({ network: EVM, toAddress: playerToAddrEvm });
  await markPayoutSent({ transactionId: wd8c, tenantId: tenantA.id, isPlatform: false, txHash: tx8c, actorLabel: 'e2e' });
  const disputed8c = await markPayoutDisputed(wd8c, { txHash: tx8c, logRef: `${EVM}:${mkEvmTx()}:0`, transferBaseUnits: 1n });
  check('前置:⑧c 提现已转入 DISPUTED', disputed8c === true);
  await markDisputedPaid({
    transactionId: wd8c, tenantId: tenantA.id, isPlatform: false, actorLabel: 'e2e',
    proof: { method: 'offchain', ref: `e2e-offchain-${stamp}`, paidAt: new Date().toISOString(), payer: 'e2e 出纳', note: 'e2e 线下核实已付' },
  });
  const wd8cRow = await prisma.transaction.findUnique({ where: { id: wd8c }, select: { payoutStatus: true, txHash: true } });
  check('前置:⑧c 已到 CONFIRMED(markDisputedPaid offchain,不留 txHash)', wd8cRow?.payoutStatus === 'CONFIRMED' && wd8cRow?.txHash === null, j(wd8cRow));

  // ══ ⑫ 不动钱:判定前快照 ═══════════════════════════════════════════════════
  const jeCountBefore = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
  const balBefore = await bal(tenantA.id, playerA.id);
  const withdrawalStatusesBefore = await snapshotWithdrawalStatuses(tenantA.id);

  // ══ 点查桩:精确按 txHash 分派三态 ══════════════════════════════════════════
  const pointQueryCalls: string[] = [];
  const pointQueryStub: PointQuery = async (args) => {
    pointQueryCalls.push(`${args.txHash}:${args.logIndex}`);
    if (args.txHash === tx3a) return { found: true, equalAmount: true };
    if (args.txHash === tx3b) return { found: false };
    if (args.txHash === tx3c) return { lookupFailed: true };
    if (args.txHash === tx10) return { found: false }; // ⑩a 自愈那笔:第一轮先判 theirs_missing
    if (args.txHash === tx10b) return { found: false }; // ⑩b:同上,第一轮先判 theirs_missing
    if (args.txHash === tx10c) return { found: false }; // ⑩c:同上
    if (args.txHash === tx10d) return { found: false }; // ⑩d:同上
    return { lookupFailed: true }; // 不该被点到的一律"查不了",绝不误判成"一致"
  };

  // ══ 跑第一轮:EVM ═══════════════════════════════════════════════════════════
  const r1evm = await runD02ForTenantNetwork(tenantA, EVM, todayUtc, { pointQuery: pointQueryStub });
  console.log('D02 EVM 第一轮结果:', j(r1evm));
  const r1evmD03 = await runD03ReverseForTenantNetwork(tenantA, EVM, todayUtc);
  console.log('D03 EVM 第一轮结果:', j(r1evmD03));
  const r1tron = await runD02ForTenantNetwork(tenantA, TRON, todayUtc, { pointQuery: pointQueryStub });
  console.log('D02 TRON 第一轮结果:', j(r1tron));
  const r1tronD03 = await runD03ReverseForTenantNetwork(tenantA, TRON, todayUtc);
  console.log('D03 TRON 第一轮结果:', j(r1tronD03));

  // ══ ⑫ 不动钱:判定后回查 ═══════════════════════════════════════════════════
  const jeCountAfter = await prisma.journalEntry.count({ where: { tenantId: tenantA.id } });
  const balAfter = await bal(tenantA.id, playerA.id);
  const withdrawalStatusesAfter = await snapshotWithdrawalStatuses(tenantA.id);
  check('⑫ D02/D03 判定不写分录(JournalEntry 数不变)', jeCountAfter === jeCountBefore, `${jeCountBefore} → ${jeCountAfter}`);
  check('⑫ D02/D03 判定不动余额', balAfter === balBefore, `${balBefore} → ${balAfter}`);
  check('⑫ D02/D03 判定不改提现状态', j(withdrawalStatusesAfter) === j(withdrawalStatusesBefore), `${j(withdrawalStatusesBefore)} → ${j(withdrawalStatusesAfter)}`);

  // ══ ① 断言(EVM + TRON)══════════════════════════════════════════════════════
  const exc1evm = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, withdrawalId: wd1 } });
  check('① EVM 三方全对上,没有建单', exc1evm === null, j(exc1evm));
  const excD20wd1 = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D20', withdrawalId: wd1 } });
  check('① EVM D20 也一致,没有建单', excD20wd1 === null, j(excD20wd1));
  const exc1tron = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, withdrawalId: wdTron1 } });
  check('① TRON 三方全对上(addrKey 的 TRON 分支跑通),没有建单', exc1tron === null, j(exc1tron));
  // T8h-1:上一条只按提现单号找单 —— 观测配不上时建的是「未登记转出」(不挂提现单号)、提现本身落到点查(桩回核不了),
  // 那条照样绿。补一条按链上哈希找:这笔转出不许被判成任何单。
  const exc1tronByTx = await prisma.reconException.findMany({ where: { tenantId: tenantA.id, chainRef: txTron1 }, select: { kind: true, dimension: true } });
  check('① TRON 这笔链上转出也没有被判成任何单(尤其不是 unregistered_outflow,观测无序号)', exc1tronByTx.length === 0, j(exc1tronByTx));

  // ══ ② 断言 ═══════════════════════════════════════════════════════════════
  const exc2a = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D02', withdrawalId: wd2a, kind: 'amount_diff' } });
  check('② amount_diff 建单,diffMinor 有符号(净额多出 1 base unit → 平台算多给了 1)', !!exc2a && exc2a.diffMinor === 1n, j(exc2a));
  const exc2b = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D02', withdrawalId: wd2b, kind: 'field_diff' } });
  check('② field_diff(收款地址不符)建单', !!exc2b, j(exc2b));

  // ══ ③ 断言 ═══════════════════════════════════════════════════════════════
  const exc3a = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, withdrawalId: wd3a } });
  check('③a 点查「存在且相等」→ 一致,没有建单', exc3a === null, j(exc3a));
  const exc3b = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D02', withdrawalId: wd3b, kind: 'theirs_missing' } });
  check('③b 点查「不存在」→ theirs_missing 建单', !!exc3b, j(exc3b));
  const exc3c = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, withdrawalId: wd3c } });
  check('③c 点查「查不了」→ 核不了,没有建单', exc3c === null, j(exc3c));
  const exc10 = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D02', withdrawalId: wd10, kind: 'theirs_missing' } });
  check('⑩a 前置:仍是 SENT 的那笔第一轮先建 theirs_missing', !!exc10, j(exc10));
  const exc10b = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D02', withdrawalId: wd10b, kind: 'theirs_missing' } });
  check('⑩b 前置:仍是 SENT 的那笔第一轮先建 theirs_missing', !!exc10b, j(exc10b));
  const exc10c = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D02', withdrawalId: wd10c, kind: 'theirs_missing' } });
  check('⑩c 前置:仍是 SENT 的那笔第一轮先建 theirs_missing', !!exc10c, j(exc10c));
  const exc10d = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D02', withdrawalId: wd10d, kind: 'theirs_missing' } });
  check('⑩d 前置:仍是 SENT 的那笔第一轮先建 theirs_missing', !!exc10d, j(exc10d));
  // ⚠️ 自曝:3a/3b/3c 是经 `confirmPayout` 到 CONFIRMED 的(`payoutLogRef` 已写),`toOurWithdrawalFact`
  // 解出的 `logIndex` 是它们各自 confirmPayout 时的那个 0,不是 `null`;⑩ 系列四笔仍是 SENT(没
  // confirm 过),`logIndex` 才是 `null`——两种形态在同一轮里都被点查过,借此顺带验证两种 logIndex
  // 输入点查桩都收到了预期的那个。
  check('③⑩ 点查桩恰好被点了 3a/3b/3c/10/10b/10c/10d 七笔(没有误点其它单)',
    pointQueryCalls.length === 7
    && [tx3a, tx3b, tx3c].every((h) => pointQueryCalls.includes(`${h}:0`))
    && [tx10, tx10b, tx10c, tx10d].every((h) => pointQueryCalls.includes(`${h}:null`)),
    j(pointQueryCalls));

  // ══ ④ 断言 ═══════════════════════════════════════════════════════════════
  const exc4 = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, withdrawalId: wd4 } });
  check('④ DISPUTED 单没有建任何单(核不了,不比)', exc4 === null, j(exc4));
  check('④ DISPUTED 单计入 unresolvable(EVM 这一轮的 unresolvableCount ≥ 1)', r1evm.tally.unresolvableCount >= 1, String(r1evm.tally.unresolvableCount));

  // ══ ⑤ 断言 ═══════════════════════════════════════════════════════════════
  const exc5 = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, withdrawalId: wd5 } });
  check('⑤a logIndex 0 对上提现 → 一致,没有建单', exc5 === null, j(exc5));
  const exc5b = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, chainRef: tx5, dimension: 'D02', kind: 'unregistered_outflow' } });
  check('⑤b 同一笔交易 logIndex 1(国库互转)判一致,没有被误建成 unregistered_outflow', exc5b === null, j(exc5b));

  // ══ ⑥ 断言 ═══════════════════════════════════════════════════════════════
  const exc6a = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D02', kind: 'unregistered_outflow', chainRef: tx6a } });
  check('⑥ 转到未登记地址 → unregistered_outflow(D02)建单', !!exc6a, j(exc6a));

  // ══ ⑦ 断言(EVM)══════════════════════════════════════════════════════════
  const exc7a = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, chainRef: tx7a } });
  check('⑦a 有 SweepRecord → 一致,没有建单', exc7a === null, j(exc7a));
  const exc7b = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, chainRef: tx7b } });
  check('⑦b 到国库但无 SweepRecord → 待判、没有建单', exc7b === null, j(exc7b));
  check('⑦b 待判计入 pendingCount(D03 EVM 这一轮)', r1evmD03.tally.pendingCount >= 1, String(r1evmD03.tally.pendingCount));
  const exc7c = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D03', kind: 'unregistered_outflow', chainRef: tx7c } });
  check('⑦c 转到未登记地址 → unregistered_outflow(D03)建单', !!exc7c, j(exc7c));

  // ══ ⑥/⑦ TRON 断言 ══════════════════════════════════════════════════════════
  const exc6tron = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, chainRef: tx6Tron } });
  check('⑥ TRON 内部划转 → 一致,没有建单', exc6tron === null, j(exc6tron));
  const exc6tronBad = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D02', kind: 'unregistered_outflow', chainRef: tx6TronBad } });
  check('⑥ TRON 未登记地址 → unregistered_outflow(D02)建单', !!exc6tronBad, j(exc6tronBad));
  const exc7tron = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, chainRef: tx7Tron } });
  check('⑦ TRON 有 SweepRecord(anchorTokenContract 的 TRON 分支跑通)→ 一致,没有建单', exc7tron === null, j(exc7tron));
  const exc7tronUnreg = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D03', kind: 'unregistered_outflow', chainRef: tx7TronUnreg } });
  check('⑦ TRON 未登记地址 → unregistered_outflow(D03)建单', !!exc7tronUnreg, j(exc7tronUnreg));

  // ══ ⑧ 断言 ═══════════════════════════════════════════════════════════════
  const exc8a = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D20', withdrawalId: wd8a, kind: 'ledger_link_missing' } });
  check('⑧a 冻结凭证被删 → ledger_link_missing(D20)建单', !!exc8a, j(exc8a));
  const excD20wd8c = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, dimension: 'D20', withdrawalId: wd8c } });
  check('⑧c markDisputedPaid(offchain)到 CONFIRMED 的单子,D20 仍查到同一条冻结凭证 → 一致,没有建单', excD20wd8c === null, j(excD20wd8c));
  // 路径 6(直接 confirmPayout)的 D20 一致性由 ① 的 wd1/wdTron1 断言覆盖(它们都是 confirmPayout 到 CONFIRMED 的)。

  // ══ ⑨ 熔断:100/101,放行接口 ═══════════════════════════════════════════════
  const WINDOW_CB100 = '2026-03-01';
  const WINDOW_CB101 = '2026-03-02';
  await markChainRunOk(tenantA.id, CHAIN_DIM_EVM, WINDOW_CB100);
  await markChainRunOk(tenantA.id, CHAIN_DIM_EVM, WINDOW_CB101);
  async function seedUnregOutflowBatch(windowDate: string, n: number, tag: string) {
    for (let i = 0; i < n; i++) {
      const tx = `0x${tag}${stamp}${String(i).padStart(6, '0')}`.toLowerCase().padEnd(66, 'f').slice(0, 66);
      await recordObservation({
        tenantId: tenantA.id, dimension: CHAIN_DIM_EVM, windowDate, sourceKind: 'SAME_SOURCE',
        factKey: `${tx}:0`, raw: evmRaw({ txHash: tx, logIndex: 0, from: treasuryEvm1, to: unregisteredEvm, baseUnits: 1_000_000n }),
      });
    }
  }
  await seedUnregOutflowBatch(WINDOW_CB100, CIRCUIT_BREAKER_THRESHOLD, 'cb100-');
  await seedUnregOutflowBatch(WINDOW_CB101, CIRCUIT_BREAKER_THRESHOLD + 1, 'cb101-');

  const rCb100 = await runD02ForTenantNetwork(tenantA, EVM, WINDOW_CB100, { pointQuery: async () => ({ lookupFailed: true }) });
  check(`⑨ 候选恰好 ${CIRCUIT_BREAKER_THRESHOLD} 张 → 不熔断,全部正常建单`, rCb100.status === 'complete' && rCb100.builtExceptions === CIRCUIT_BREAKER_THRESHOLD, j(rCb100));

  const rCb101 = await runD02ForTenantNetwork(tenantA, EVM, WINDOW_CB101, { pointQuery: async () => ({ lookupFailed: true }) });
  check(`⑨ 候选 ${CIRCUIT_BREAKER_THRESHOLD + 1} 张 → 熔断,零建单`, rCb101.status === 'circuit_broken' && rCb101.builtExceptions === 0, j(rCb101));
  const cbRow = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tenantA.id, dimension: `D02:${EVM}`, windowDate: WINDOW_CB101, status: 'OPEN' } });
  check('⑨ 101 张落了一行熔断记录(D02 维度)', !!cbRow && cbRow.candidateCount === CIRCUIT_BREAKER_THRESHOLD + 1, j(cbRow));
  // 不许把下面几条挂在 `if (cbRow)` 上(C-25:借不到要红,不是消失)——上一条已经断言过
  // `cbRow` 存在,这里直接非空断言往下用,拿不到就在这一行就地抛出,不会让后面的 check 静默消失。
  if (!cbRow) throw new Error('⑨ 前置断言应已经让上面那条 check 变红,这里理应拿到 cbRow —— 不应该走到这一行');

  const excCountBeforeRelease = await prisma.reconException.count({ where: { tenantId: tenantA.id, dimension: 'D02', chainRef: { startsWith: '0xcb101-' } } });
  check('⑨ 放行前一张差错单都没建', excCountBeforeRelease === 0, String(excCountBeforeRelease));
  const releaseResult = await decideCircuitBreak({ tenantId: tenantA.id, id: cbRow.id, action: 'release', actor: 'e2e', actorLabel: 'e2e' });
  check('⑨ 经 T8a 的放行服务函数放行 D02 记录 → 判定成功、不再看门槛', releaseResult.status === 'RELEASED' && releaseResult.judge?.status === 'complete' && releaseResult.judge?.builtExceptions === CIRCUIT_BREAKER_THRESHOLD + 1, j(releaseResult));
  const excCountAfterRelease = await prisma.reconException.count({ where: { tenantId: tenantA.id, dimension: 'D02', chainRef: { startsWith: '0xcb101-' } } });
  check('⑨ 放行后该窗口逐笔建单(101 张)', excCountAfterRelease === CIRCUIT_BREAKER_THRESHOLD + 1, String(excCountAfterRelease));

  // ══ ⑩ 自愈(D-521 第一轮退回修复,四组)═══════════════════════════════════════
  const excTheirsMissingBefore = await prisma.reconException.findUnique({ where: { id: exc10!.id } });
  check('⑩a 前置:待自愈的差错单当前是 OPEN', excTheirsMissingBefore?.status === 'OPEN', excTheirsMissingBefore?.status);

  // ⑩b 先真的 confirmPayout 到 CONFIRMED(真实 logIndex,与 tx10b 这次故意选一个非 0 的值,
  // 证明不是巧合对上了默认下标)——链上"仍然"点不到这笔转出,验证 CONFIRMED 不再无条件自愈。
  const LOGIDX_10B = 3;
  await confirmPayout(wd10b, `${EVM}:${tx10b}:${LOGIDX_10B}`);
  const wd10bRow = await prisma.transaction.findUnique({ where: { id: wd10b }, select: { payoutStatus: true, txHash: true, payoutLogRef: true } });
  check('⑩b 前置:已到 CONFIRMED,payoutLogRef 记着真实 logIndex', wd10bRow?.payoutStatus === 'CONFIRMED' && wd10bRow?.payoutLogRef === `${EVM}:${tx10b}:${LOGIDX_10B}`, j(wd10bRow));

  // ⑩c 走 `markDisputedPaid` offchain 路径到 CONFIRMED、`txHash` 变 `null`——指挥官退回意见
  // 点名的反例场景(`withdrawals.ts` 人工核实已付分支)。
  const disputed10c = await markPayoutDisputed(wd10c, { txHash: tx10c, logRef: `${EVM}:${mkEvmTx()}:0`, transferBaseUnits: 1n });
  check('⑩c 前置:提现已转入 DISPUTED', disputed10c === true);
  await markDisputedPaid({
    transactionId: wd10c, tenantId: tenantA.id, isPlatform: false, actorLabel: 'e2e',
    proof: { method: 'offchain', ref: `e2e-offchain-10c-${stamp}`, paidAt: new Date().toISOString(), payer: 'e2e 出纳', note: 'e2e 线下核实已付' },
  });
  const wd10cRow = await prisma.transaction.findUnique({ where: { id: wd10c }, select: { payoutStatus: true, txHash: true } });
  check('⑩c 前置:已到 CONFIRMED,但 txHash 变成了 null(offchain 核实路径)', wd10cRow?.payoutStatus === 'CONFIRMED' && wd10cRow?.txHash === null, j(wd10cRow));

  // ⑩d confirmPayout 到 CONFIRMED,链上这次真的点查到且金额相等——用另一个非 0 的 logIndex
  // (与 ⑩b 不同的值),证明自愈桩收到的是「从 payoutLogRef 解析出的那个真实值」,不是恒定的 0。
  const LOGIDX_10D = 4;
  await confirmPayout(wd10d, `${EVM}:${tx10d}:${LOGIDX_10D}`);
  const wd10dRow = await prisma.transaction.findUnique({ where: { id: wd10d }, select: { payoutStatus: true, payoutLogRef: true } });
  check('⑩d 前置:已到 CONFIRMED,payoutLogRef 记着真实 logIndex', wd10dRow?.payoutStatus === 'CONFIRMED' && wd10dRow?.payoutLogRef === `${EVM}:${tx10d}:${LOGIDX_10D}`, j(wd10dRow));

  const selfHealPointQueryCalls: string[] = [];
  const selfHealPointQuery: PointQuery = async (args) => {
    selfHealPointQueryCalls.push(`${args.txHash}:${args.logIndex}`);
    if (args.txHash === tx10 && args.logIndex === null) return { found: true, equalAmount: true }; // ⑩a "后来"点查到了(仍是 SENT,logIndex 必然 null)
    if (args.txHash === tx10b && args.logIndex === LOGIDX_10B) return { found: false }; // ⑩b:链上仍然没有这笔转出
    if (args.txHash === tx10d && args.logIndex === LOGIDX_10D) return { found: true, equalAmount: true }; // ⑩d:这次真的点查到了
    // ⑩c 不该被点到(没有 txHash,纯层在点查之前就直接判 blocked)——见下面的断言。
    // 给「错误的 logIndex」一律判「没找到」,不是巧合般地照样返回 found:true。
    return { found: false };
  };
  const healResult = await selfHealOpenExceptions({ now: new Date(), tenantId: tenantA.id, pointQuery: selfHealPointQuery });
  console.log('自愈结果:', j(healResult));
  // ⚠️ 自曝:此轮自愈候选池里其实还有 ③b(wd3b,CONFIRMED、theirs_missing,round 1 已建单)——
  // 旧代码(改前)对"CONFIRMED 就直接 heal"是无条件的,③b 会被一并**错误**自愈;这里改用同一个
  // `selfHealPointQuery` 桩(对没登记的 txHash 一律 `found: false`),③b 现在正确落在 `blocked`
  // 里,不会被误愈——这是修复带来的真实行为差异,不是我编出来的场景,下面单独断言了 ③b。
  check('⑩ 自愈扫到并关掉了 ⑩a/⑩d 两张(healed === 2)', healResult.healed === 2, String(healResult.healed));
  check('⑩ 自愈判「受阻」的至少有 ③b/⑩b/⑩c 三张(blocked ≥ 3)', healResult.blocked >= 3, String(healResult.blocked));
  check('⑩c 没有被点查过(没有 txHash,纯层在点查之前就直接判 blocked)', !selfHealPointQueryCalls.some((c) => c.startsWith(`${tx10c}:`)), j(selfHealPointQueryCalls));

  const exc3bAfter = await prisma.reconException.findUnique({ where: { id: exc3b!.id } });
  check('③b CONFIRMED 但点查桩没认出这笔 → 不自愈,仍是 OPEN(D-521 退回前的旧判据会把它无条件误愈)', exc3bAfter?.status === 'OPEN', exc3bAfter?.status);

  const excTheirsMissingAfter = await prisma.reconException.findUnique({ where: { id: exc10!.id } });
  check('⑩a D02 theirs_missing 自愈关单成功(状态变 AUTO_CLEARED)', excTheirsMissingAfter?.status === 'AUTO_CLEARED', excTheirsMissingAfter?.status);

  const exc10bAfter = await prisma.reconException.findUnique({ where: { id: exc10b!.id } });
  check('⑩b CONFIRMED 但链上仍点不到 → 不自愈,仍是 OPEN(不是"CONFIRMED 就直接愈")', exc10bAfter?.status === 'OPEN', exc10bAfter?.status);
  const note10b = await prisma.reconExceptionNote.findFirst({ where: { tenantId: tenantA.id, exceptionId: exc10b!.id, body: { contains: '链上仍点查不到这笔转出' } } });
  check('⑩b 写了受阻笔记(运营看得见原因)', !!note10b, j(note10b));

  const exc10cAfter = await prisma.reconException.findUnique({ where: { id: exc10c!.id } });
  check('⑩c CONFIRMED 但没有链上哈希(offchain 核实)→ 不自愈,仍是 OPEN', exc10cAfter?.status === 'OPEN', exc10cAfter?.status);
  const note10c = await prisma.reconExceptionNote.findFirst({ where: { tenantId: tenantA.id, exceptionId: exc10c!.id, body: { contains: '提现单没有链上哈希,需要人工核对' } } });
  check('⑩c 写了受阻笔记(点名"没有链上哈希",这正是指挥官退回意见点名的反例场景)', !!note10c, j(note10c));

  const exc10dAfter = await prisma.reconException.findUnique({ where: { id: exc10d!.id } });
  check('⑩d CONFIRMED,logIndex 从 payoutLogRef 正确解析、点查到且相等 → 自愈关单', exc10dAfter?.status === 'AUTO_CLEARED', exc10dAfter?.status);
  check('⑩d 自愈桩确实收到了解析出的真实 logIndex(不是 null、不是 0)',
    selfHealPointQueryCalls.includes(`${tx10d}:${LOGIDX_10D}`), j(selfHealPointQueryCalls));

  // ══ ⑩ 直接测 defaultPointQuery 本身:logIndex 为 null 时不许判 found:false(D-521 第二轮)══
  // 不经过任何点查桩,直接调生产实现——证伪二的靶子就是这一条:临时把 EVM 分支的
  // `!rpcUrl || args.logIndex === null` 短路改掉,让代码继续走到下面这段 mock 的假 JSON-RPC
  // 响应里去按值瞎匹配,这条断言就会变红(behaves like the pre-fix bug)。
  // ⚠️ 自曝:第一版直接传 `tenantA`(没配 RPC)+ 靠 shell 环境变量 `RPC_URL_ARBSEPOLIA` 兜底,
  // 结果证伪根本测不出来——`networks.ts` 的 `REGISTRY`(含 `cfg.rpcUrl`)是**模块加载时**
  // 读一次 env 的顶层常量,脚本运行中途设 `process.env` 对它完全无效;不设的话 `rpcUrl` 为空,
  // `!rpcUrl` 那半句短路就先一步返回 `lookupFailed`,不管有没有 `logIndex === null` 那半句,
  // 结果都一样,证伪自然测不出变化。改成给 `tenant.config.custody.rpc[network]` 配一个真实
  // 加密过的值(`tenantRpcUrl` 是**调用时**读 `tenant` 参数,不受模块加载时机影响)——
  // 这样不管脚本被谁在什么环境下跑,这条断言都真的会走到 `args.logIndex === null` 那句判断。
  process.env.CUSTODY_ENC_KEY ??= 'e2e-t8b-direct-pointquery-dummy-key-32chars-long';
  const tenantWithRpc = {
    ...tenantA,
    config: {
      ...(tenantA.config as Record<string, unknown>),
      custody: { ...((tenantA.config as Record<string, unknown>).custody as Record<string, unknown>), rpc: { [EVM]: encryptSecret('https://example.invalid/rpc') } },
    },
  };
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({ result: { logs: [{ logIndex: '0', data: '0x0f4240' }] } }), // 0xf4240 = 1_000_000
    })) as unknown as typeof fetch;
    const directResult = await defaultPointQuery({
      tenant: tenantWithRpc, network: EVM, txHash: mkEvmTx(), logIndex: null, receivedBaseUnits: 1_000_000n,
    });
    check('defaultPointQuery:EVM logIndex 为 null 时统一判「核不了」,不许判 found:false',
      'lookupFailed' in directResult && directResult.lookupFailed === true, j(directResult));
  } finally {
    globalThis.fetch = realFetch;
  }

  // ══ ⑪ 跨租户隔离 ════════════════════════════════════════════════════════════
  const exceptionsBBefore = await prisma.reconException.count({ where: { tenantId: tenantB.id } });
  check('⑪ 租户 B 名下没有任何差错单(A 的这些轮没有串到 B)', exceptionsBBefore === 0, String(exceptionsBBefore));
  const depositAddrB = `0x${crypto.randomBytes(20).toString('hex')}`.toLowerCase();
  const txBOwn = mkEvmTx();
  await prisma.depositAddress.create({ data: { tenantId: tenantB.id, userId: playerB.id, family: 'EVM', address: depositAddrB } });
  await recordObservation({
    tenantId: tenantB.id, dimension: CHAIN_DIM_EVM, windowDate: todayUtc, sourceKind: 'SAME_SOURCE',
    factKey: `${txBOwn}:0`, raw: evmRaw({ txHash: txBOwn, logIndex: 0, from: treasuryEvmB, to: unregisteredEvm, baseUnits: 1_000_000n }),
  });
  const rB = await runD02ForTenantNetwork(tenantB, EVM, todayUtc, { pointQuery: async () => ({ lookupFailed: true }) });
  console.log('租户 B 结果:', j(rB));
  const exceptionsAAfterB = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
  const exceptionsBAfterB = await prisma.reconException.count({ where: { tenantId: tenantB.id } });
  check('⑪ B 建了自己的差错单', exceptionsBAfterB === 1, String(exceptionsBAfterB));
  check('⑪ B 跑完之后 A 的差错单数没有变化(互不影响)', exceptionsAAfterB === (await prisma.reconException.count({ where: { tenantId: tenantA.id } })));
  // B 的国库地址集里也放了 A 的 `treasuryEvm1`(见 B 建租户处的自曝注释)——只查观测时若漏了
  // `tenantId` 条件,A 的 `tx6a`(treasuryEvm1 转出到未登记地址)会被当成 B 自己的观测一并
  // 读出来、按 B 的地址集分类命中、建成 B 名下的差错单。这条断言证伪(e)时会变红。
  const leaked = await prisma.reconException.findFirst({ where: { tenantId: tenantB.id, chainRef: tx6a } });
  check('⑪ B 名下没有出现 A 的 tx6a(观测查询漏了 tenantId 条件才会泄漏)', leaked === null, j(leaked));

  // ══ ⑬ 幂等:再跑一轮不重复建单 ═══════════════════════════════════════════════
  const runsBefore13 = await prisma.reconRun.count({ where: { tenantId: tenantA.id, dimension: `D02:${EVM}`, windowDate: todayUtc } });
  const excCountBefore13 = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
  const r2evm = await runD02ForTenantNetwork(tenantA, EVM, todayUtc, { pointQuery: pointQueryStub });
  const runsAfter13 = await prisma.reconRun.count({ where: { tenantId: tenantA.id, dimension: `D02:${EVM}`, windowDate: todayUtc } });
  const excCountAfter13 = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
  check('⑬ ReconRun 仍追加一行(不做幂等短路)', runsAfter13 === runsBefore13 + 1, `${runsBefore13} → ${runsAfter13}`);
  check('⑬ 重复调用不重复建单(第二轮 builtExceptions=0)', r2evm.builtExceptions === 0, `builtExceptions=${r2evm.builtExceptions}`);
  check('⑬ 差错单总数没有增加', excCountAfter13 === excCountBefore13, `${excCountBefore13} → ${excCountAfter13}`);
  const exc2aAfter = await prisma.reconException.findUnique({ where: { id: exc2a!.id } });
  check('⑬ 同一张差错单 seenCount 累加到 2', exc2aAfter?.seenCount === 2, String(exc2aAfter?.seenCount));

  // ══ ⑭ T8h-1:转出侧清单外代币与零值转出一律忽略(卡第 3 节 ⑥–⑩;PO 定 A,D-623)═════════════════
  // 独立租户 C(TRON + EVM 各一个国库、一个充值地址),不与 A 的计数混。观测照第三方映射的真实形状写
  // (清单外那行带 `outsideTokenList: true`;TRON 不带 `event_index`;EVM 清单外那行合约写在 `token` 里)。
  const tronAddrC = () => {
    const payload = Buffer.concat([Buffer.from([0x41]), crypto.randomBytes(20)]);
    const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
    return ethers.encodeBase58(Buffer.concat([payload, sha(sha(payload)).subarray(0, 4)]));
  };
  const TREAS_C_TRON = tronAddrC(); const DEP_C_TRON = tronAddrC(); const UNREG_C_TRON = tronAddrC();
  const OFF_TRON = tronAddrC(); const FAKE_USDT_TRON = tronAddrC(); // 清单外合约 · 同名假 USDT 合约
  const TREAS_C_EVM = `0x${crypto.randomBytes(20).toString('hex')}`; const DEP_C_EVM = `0x${crypto.randomBytes(20).toString('hex')}`;
  const UNREG_C_EVM = `0x${crypto.randomBytes(20).toString('hex')}`; const OFF_EVM = ethers.getAddress(`0x${crypto.randomBytes(20).toString('hex')}`);
  const tenantC = await prisma.tenant.create({
    data: {
      slug: `e2e-t8h1-c-${stamp}`, name: 'T8h-1 转出侧清单外代币 E2E · C', status: 'ACTIVE',
      config: { timezone: 0, custody: { enabled: [EVM, TRON], evm: { verified: true }, tron: { verified: true }, treasury: { evm: [TREAS_C_EVM], tron: [TREAS_C_TRON] } } },
    },
  });
  trackTenant(tenantC.id);
  const playerC = await prisma.user.create({ data: { tenantId: tenantC.id, username: `t8h1-player-c-${stamp}`, passwordHash: 'x'.repeat(60) } });
  await prisma.depositAddress.create({ data: { tenantId: tenantC.id, userId: playerC.id, family: 'TRON', address: DEP_C_TRON } });
  await prisma.depositAddress.create({ data: { tenantId: tenantC.id, userId: playerC.id, family: 'EVM', address: DEP_C_EVM } });
  await markChainRunOk(tenantC.id, CHAIN_DIM_TRON, todayUtc);
  await markChainRunOk(tenantC.id, CHAIN_DIM_EVM, todayUtc);
  const obsC = (dimension: string, o: { factKey: string; raw: unknown }) =>
    recordObservation({ tenantId: tenantC.id, dimension, windowDate: todayUtc, sourceKind: 'THIRD_PARTY', factKey: o.factKey, raw: o.raw });
  const tx14a = mkTronTx(); const tx14aFake = mkTronTx(); const tx14b = mkTronTx(); const tx14c = mkTronTx(); const tx14d = mkTronTx();
  const tx14e = mkEvmTx(); const tx14f = mkEvmTx(); const tx14g = mkTronTx(); const tx14h = mkTronTx(); const tx14i = mkEvmTx();
  await obsC(CHAIN_DIM_TRON, tronObs({ txHash: tx14a, from: TREAS_C_TRON, to: UNREG_C_TRON, baseUnits: 5_000_000n, contract: OFF_TRON, symbol: 'JUNK' })); // ⑥ 国库转出清单外
  await obsC(CHAIN_DIM_TRON, tronObs({ txHash: tx14aFake, from: TREAS_C_TRON, to: UNREG_C_TRON, baseUnits: 5_000_000n, contract: FAKE_USDT_TRON, symbol: 'USDT' })); // ⑥ 同名假 USDT
  await obsC(CHAIN_DIM_TRON, tronObs({ txHash: tx14b, from: DEP_C_TRON, to: UNREG_C_TRON, baseUnits: 6_000_000n, contract: OFF_TRON, symbol: 'JUNK' })); // ⑥ 充值地址转出清单外
  await obsC(CHAIN_DIM_TRON, tronObs({ txHash: tx14c, from: TREAS_C_TRON, to: UNREG_C_TRON, baseUnits: 0n })); // ⑦ 真 USDT 零值(投毒)· 国库
  await obsC(CHAIN_DIM_TRON, tronObs({ txHash: tx14d, from: DEP_C_TRON, to: UNREG_C_TRON, baseUnits: 0n })); // ⑦ 真 USDT 零值 · 充值地址
  const evmOutsideRaw = (txHash: string, from: string, to: string) => ({ transactionHash: txHash, logIndex: 0, from, to, value: '7000000', blockNumber: 1, token: OFF_EVM, outsideTokenList: true });
  await obsC(CHAIN_DIM_EVM, { factKey: `${tx14e}:0`, raw: evmOutsideRaw(tx14e, TREAS_C_EVM, UNREG_C_EVM) }); // ⑧ EVM 清单外(合约只在 token 字段)· 国库
  await obsC(CHAIN_DIM_EVM, { factKey: `${tx14f}:0`, raw: evmOutsideRaw(tx14f, DEP_C_EVM, UNREG_C_EVM) }); // ⑧ EVM 清单外 · 充值地址
  await obsC(CHAIN_DIM_TRON, tronObs({ txHash: tx14g, from: TREAS_C_TRON, to: UNREG_C_TRON, baseUnits: 1_200_000n })); // ⑨ 清单内非零 · 国库 → 仍建单
  await obsC(CHAIN_DIM_TRON, tronObs({ txHash: tx14h, from: DEP_C_TRON, to: UNREG_C_TRON, baseUnits: 1_300_000n })); // ⑨ 清单内非零 · 充值地址 → 仍建单
  await obsC(CHAIN_DIM_EVM, { factKey: `${tx14i}:0`, raw: evmRaw({ txHash: tx14i, logIndex: 0, from: TREAS_C_EVM, to: UNREG_C_EVM, baseUnits: 1_400_000n }) }); // ⑨ EVM 清单内非零 · 国库

  const jeCountBefore14 = await prisma.journalEntry.count({ where: { tenantId: { in: [tenantA.id, tenantC.id] } } });
  const balBefore14 = await bal(tenantA.id, playerA.id);
  const excABefore14 = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
  const noPointQuery: PointQuery = async () => ({ lookupFailed: true });
  const r14TronD02 = await runD02ForTenantNetwork(tenantC, TRON, todayUtc, { pointQuery: noPointQuery });
  const r14TronD03 = await runD03ReverseForTenantNetwork(tenantC, TRON, todayUtc);
  const r14EvmD02 = await runD02ForTenantNetwork(tenantC, EVM, todayUtc, { pointQuery: noPointQuery });
  const r14EvmD03 = await runD03ReverseForTenantNetwork(tenantC, EVM, todayUtc);
  console.log('⑭ C 四轮结果:', j({ r14TronD02, r14TronD03, r14EvmD02, r14EvmD03 }));
  const excC = await prisma.reconException.findMany({ where: { tenantId: tenantC.id }, select: { kind: true, dimension: true, chainRef: true, severity: true } });
  const cOf = (tx: string) => excC.filter((e) => e.chainRef === tx);
  check('⑥ 国库转出清单外代币 → 不建单', cOf(tx14a).length === 0, j(cOf(tx14a)));
  check('⑥ 国库转出同名假 USDT(合约不同)→ 不建单', cOf(tx14aFake).length === 0, j(cOf(tx14aFake)));
  check('⑥ D02 TRON 摘要:忽略清单外代币 2 笔(清单外 + 同名假币),不计应核', r14TronD02.outsideTokenIgnored === 2, j(r14TronD02));
  check('⑥ 充值地址转出清单外代币 → 不建单', cOf(tx14b).length === 0, j(cOf(tx14b)));
  check('⑥ D03 TRON 摘要:忽略清单外代币 1 笔', r14TronD03.outsideTokenIgnored === 1, j(r14TronD03));
  check('⑦ 真 USDT 零值转出(投毒)· 国库 → 不建单', cOf(tx14c).length === 0, j(cOf(tx14c)));
  check('⑦ D02 TRON 摘要:灰尘 +1', r14TronD02.dustIgnored === 1, j(r14TronD02));
  check('⑦ 真 USDT 零值转出 · 充值地址 → 不建单', cOf(tx14d).length === 0, j(cOf(tx14d)));
  check('⑦ D03 TRON 摘要:灰尘 +1', r14TronD03.dustIgnored === 1, j(r14TronD03));
  check('⑧ EVM 清单外那一行(合约只在 token 字段)· 国库转出 → 不建单,D02 忽略 1', cOf(tx14e).length === 0 && r14EvmD02.outsideTokenIgnored === 1, j({ exc: cOf(tx14e), r14EvmD02 }));
  check('⑧ EVM 清单外那一行 · 充值地址转出 → 不建单,D03 忽略 1', cOf(tx14f).length === 0 && r14EvmD03.outsideTokenIgnored === 1, j({ exc: cOf(tx14f), r14EvmD03 }));
  check('⑨ 清单内非零转出到未登记地址 · TRON 国库 → 仍建 unregistered_outflow(D02,严重)',
    cOf(tx14g).length === 1 && cOf(tx14g)[0].kind === 'unregistered_outflow' && cOf(tx14g)[0].dimension === 'D02' && cOf(tx14g)[0].severity === 'CRITICAL', j(cOf(tx14g)));
  check('⑨ 清单内非零转出到未登记地址 · TRON 充值地址 → 仍建 unregistered_outflow(D03,严重)',
    cOf(tx14h).length === 1 && cOf(tx14h)[0].kind === 'unregistered_outflow' && cOf(tx14h)[0].dimension === 'D03' && cOf(tx14h)[0].severity === 'CRITICAL', j(cOf(tx14h)));
  check('⑨ 清单内非零转出到未登记地址 · EVM 国库 → 仍建 unregistered_outflow(D02,严重)',
    cOf(tx14i).length === 1 && cOf(tx14i)[0].kind === 'unregistered_outflow' && cOf(tx14i)[0].severity === 'CRITICAL', j(cOf(tx14i)));
  check('⑨ 被忽略的不计入应核:D02 TRON 应核 = 1(只有 ⑨ 那笔)、D03 TRON 应核 = 1', r14TronD02.tally.expectedCount === 1 && r14TronD03.tally.expectedCount === 1, j([r14TronD02.tally, r14TronD03.tally]));
  check('⑭ C 一共只建 3 张单(⑨ 三笔),没有熔断', excC.length === 3 && [r14TronD02, r14TronD03, r14EvmD02, r14EvmD03].every((r) => r.status === 'complete'), j(excC));
  check('⑩ 隔离:C 的四轮没有给 A 建单、A 的差错单数不变', (await prisma.reconException.count({ where: { tenantId: tenantA.id } })) === excABefore14);
  check('⑩ 隔离:C 名下的单只来自 C 自己的观测', excC.every((e) => [tx14g, tx14h, tx14i].includes(e.chainRef ?? '')), j(excC));
  check('⑩ 不动钱:C 的四轮前后分录数、A 玩家余额不变',
    (await prisma.journalEntry.count({ where: { tenantId: { in: [tenantA.id, tenantC.id] } } })) === jeCountBefore14 && (await bal(tenantA.id, playerA.id)) === balBefore14);

  // ── 收尾:显式回查零残留 ─────────────────────────────────────────────────────
  console.log('收尾:删除夹具数据并回查残留');
  const allTenantIds = [tenantA.id, tenantB.id, tenantC.id];
  await purgeTenants(allTenantIds);
  const leftoverExc = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverRun = await prisma.reconRun.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverObs = await prisma.reconObservation.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverCb = await prisma.reconCircuitBreak.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverSweep = await prisma.sweepRecord.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTx = await prisma.transaction.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾a ReconException 零残留', leftoverExc === 0, `实际 ${leftoverExc}`);
  check('收尾b ReconRun 零残留', leftoverRun === 0, `实际 ${leftoverRun}`);
  check('收尾c ReconObservation 零残留', leftoverObs === 0, `实际 ${leftoverObs}`);
  check('收尾d ReconCircuitBreak 零残留', leftoverCb === 0, `实际 ${leftoverCb}`);
  check('收尾e SweepRecord 零残留', leftoverSweep === 0, `实际 ${leftoverSweep}`);
  check('收尾f Transaction(提现单)零残留', leftoverTx === 0, `实际 ${leftoverTx}`);
  check('收尾g 夹具租户本身也删干净了', leftoverTenant === 0, `实际 ${leftoverTenant}`);
  check('收尾h(夹具自检)开跑前差错单基线为 0', exceptionsBefore === 0, String(exceptionsBefore));

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

// ── 小工具 ────────────────────────────────────────────────────────────────────

async function markChainRunOk(tenantId: string, dimension: string, windowDate: string) {
  await recordRun({
    tenantId, dimension, windowDate, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
    consistentCount: 1, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0,
    startedAt: new Date(), finishedAt: new Date(),
  });
}
function evmRaw(args: { txHash: string; logIndex: number; from: string; to: string; baseUnits: bigint }) {
  return { transactionHash: args.txHash, logIndex: args.logIndex, from: args.from, to: args.to, value: args.baseUnits.toString(), token: TOKEN_EVM.symbol };
}
/**
 * TRON 观测:真实 TronGrid / TronScan 的转账行**没有 `event_index`**(`verify/t07a/实测记录.md:66`、`verify/t7b/字段对照表.md`),
 * 事实键因此是取数层的复合键「交易号:币:付:收:额」(`chainEvidence.tronFactKey`,直接调,不手抄)。T8h-1 之前这里带着
 * `event_index`,把「TRON 对单永远对不上」这个缺陷掩盖了。`contract` / `symbol` 不给 = 清单内出款币;给了清单外合约时
 * 照第三方映射的形状多带 `outsideTokenList: true`(`chainEvidenceTronScan.ts`)。
 */
function tronObs(args: { txHash: string; from: string; to: string; baseUnits: bigint; contract?: string; symbol?: string }) {
  const outside = args.contract !== undefined && args.contract !== TOKEN_TRON.contract;
  const raw = {
    transaction_id: args.txHash, from: args.from, to: args.to, value: args.baseUnits.toString(), block_timestamp: Date.now(), type: 'Transfer',
    token_info: { symbol: args.symbol ?? TOKEN_TRON.symbol, address: args.contract ?? TOKEN_TRON.contract, decimals: TOKEN_TRON.decimals, name: args.symbol ?? TOKEN_TRON.symbol },
    ...(outside ? { outsideTokenList: true as const } : {}),
  };
  return { factKey: tronFactKey(raw, raw.token_info.symbol), raw };
}
async function bal(tenantId: string, userId: string): Promise<bigint> {
  const acc = await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } });
  return acc?.balance ?? 0n;
}
async function snapshotWithdrawalStatuses(tenantId: string): Promise<Record<string, string>> {
  const rows = await prisma.transaction.findMany({ where: { tenantId, type: 'WITHDRAWAL' }, select: { id: true, payoutStatus: true }, orderBy: { id: 'asc' } });
  return Object.fromEntries(rows.map((r) => [r.id, r.payoutStatus]));
}

runE2E(main, 'T8b D02 出款正反向核对 · D03 归集反向核对 · D20 出款三方闭合 E2E');
