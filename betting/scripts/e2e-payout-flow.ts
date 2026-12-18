// 链上出款全链路 · 服务层 E2E(betting_test 专用)。
//
// ── 为什么它到 2026-08-10 才存在 ──────────────────────────────────────────
// 与充值那条同因:任务 #75「出款 E2E」、#80「E2E(领取原子/鉴权/sent/release)」
// 都标着完成,而脚本已不在仓库里、也不在回归聚合器里。**「已测」指向了一个不存在的文件。**
//
// 出款是全站唯一「钱真的离开平台且不可逆」的路径,它的护栏也最密:
//   申请即冻结 · 原子抢占(通过/拒绝不双花)· 领取原子性(一笔只能被一个签名器签)
//   · 领取 TTL · QUEUED→SENT 单赢家 · **一条链上转账只能确认一笔提现** · 失败全额退款
//   · 从不自动退还「已广播未确认」的单子
// 每一条失效的形态都是**双付**或**该退没退**,而账目在两种情况下都自洽。
//
// 本脚本只跑「从未被领取过」的失败退款路径。**探针本身(`findExistingPayoutTx`)的行为
// 在 `e2e-payout-probe.ts` 覆盖**(本地 JSON-RPC 桩,2026-09-04 验收 D1 后补):时间/块高下限、
// txHash 占用检查、首次领取时刻不被 release 覆盖、真正的恢复路径。别再在这里写「不在覆盖内」。
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import {
  requestWithdrawal, approveWithdrawal, rejectWithdrawal,
  markPayoutSent, confirmPayout, failPayout,
  claimQueuedPayouts, releasePayoutClaim, retryStalledPayout,
} from '../src/lib/withdrawals';
import { payoutBaseUnits } from '../src/lib/fundsMath';
import { MAX_PAYOUT_ATTEMPTS } from '../src/lib/payoutRetrySpec';
import { networkConfig } from '../src/lib/networks';
import { fixtureUser } from './e2eFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
async function expectThrow(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e.message : String(e); }
}

const NETWORK = 'ARBITRUM_SEPOLIA' as const;
const AMOUNT = 5_000n; // $50.00 提现总额(玩家余额扣这个数)
const FEE = 200n;      // $2.00 手续费 → 净额 $48.00 上链
const NET = AMOUNT - FEE;
const TO = '0x000000000000000000000000000000000000dEaD'; // 形状合法的收款地址(不上链,只入库)

async function bal(tenantId: string, userId: string): Promise<bigint> {
  const acc = await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } });
  return acc?.balance ?? 0n;
}
async function payoutRow(id: string) {
  return prisma.transaction.findUnique({ where: { id }, select: { status: true, payoutStatus: true, txHash: true, payoutLogRef: true, payoutClaimedAt: true, payoutAttempts: true, payoutRetryAt: true, metadata: true } });
}

async function main() {

  const cfg = networkConfig(NETWORK);
  // 出款只走这条链的**出款代币**(2026-09-01 多代币:充值多币,提现只 USDT)。
  check('前置:出款链的代币合约已配置', !!cfg.payoutToken, cfg.payoutToken?.contract || '(空)');
  if (failed) { console.error('前置不满足,后面会空转,直接停'); process.exit(1); }

  // 夹具改为**显式共享租户**(2026-08-13):此前锚的是「含 alice 的最新租户」,
  // 而 alice 从来不是种子数据 —— 它是六合彩 E2E 的临时用户,库里之所以有,
  // 是因为那条脚本中断过。清一次测试库这里就红,详见 `scripts/e2eFixture.ts`。
  const alice = await fixtureUser('alice');
  const { tenantId, id: userId } = alice;
  const made: string[] = [];

  try {
    // 充够钱:本轮要建 5 笔提现
    await prisma.$transaction(async (tx) => {
      const userAcc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
      const extAcc = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, {
        repeatable: 'e2e-payout-flow 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
        tenantId, type: 'DEPOSIT', metadata: { reason: 'e2e-payout-flow' },
        postings: [{ account: extAcc, amount: -(AMOUNT * 9n) }, { account: userAcc, amount: AMOUNT * 9n }],
      });
    });

    const mk = async () => {
      const row = await requestWithdrawal({
        tenantId, userId, usdAmount: AMOUNT, feeCents: FEE, netCents: NET,
        payoutCurrency: cfg.payoutToken?.symbol ?? '', payoutAmount: '48', rate: 1,
        network: NETWORK, toAddress: TO,
        // 出款代币**建单那一刻钉进单据**(2026-09-02 第二轮盘点 #1)。
        // 路由那一侧也是这么传的 —— 缺了会直接抛,不会建出一张派不出去的单。
        payoutTokenContract: cfg.payoutToken?.contract ?? '',
        payoutTokenDecimals: cfg.payoutToken?.decimals ?? 0,
      });
      made.push(row.id);
      return row.id;
    };

    // ── ① 申请即冻结:钱在申请那一刻就离开可用余额 ─────────────────────────
    // 少了这条,玩家可以「一边等审核一边把同一笔钱拿去下注」。
    const b0 = await bal(tenantId, userId);
    const a = await mk();
    const b1 = await bal(tenantId, userId);
    check('①申请即扣全额(含手续费)', b0 - b1 === AMOUNT, `${b0 - b1}`);
    check('①单子初始为待审核 / 未进出款队列', (await payoutRow(a))?.payoutStatus === 'NONE');

    // ── ② 批准 → 进「打款中」队列 ───────────────────────────────────────
    await approveWithdrawal({ transactionId: a, tenantId, actorLabel: 'e2e', isPlatform: false });
    const ra = await payoutRow(a);
    check('②批准后 = 处理中 + 待打款', ra?.status === 'PROCESSING' && ra?.payoutStatus === 'QUEUED', `${ra?.status}/${ra?.payoutStatus}`);
    check('②批准不会再动余额(钱在申请时就扣了)', (await bal(tenantId, userId)) === b1);

    // ── ③ 签名器领取:一笔只能被领走一次 ───────────────────────────────
    // 两个签名器实例同时轮询是常态。少了原子领取 = 同一笔被签两次 = 双付。
    const [c1, c2] = await Promise.all([claimQueuedPayouts(tenantId, 20), claimQueuedPayouts(tenantId, 20)]);
    const gotA = [...c1, ...c2].filter((p) => p.id === a).length;
    check('③两个签名器同时领,只有一个拿到这笔', gotA === 1, `拿到 ${gotA} 次`);
    const claimed = [...c1, ...c2].find((p) => p.id === a);
    check('③交给签名器的是**净额**的最小单位,不是总额', claimed?.amountBaseUnits === payoutBaseUnits(NET, cfg.payoutToken?.decimals ?? 0).toString(), claimed?.amountBaseUnits);

    // ── ④ 领取 TTL 内不许被别人再领走 ─────────────────────────────────
    const c3 = await claimQueuedPayouts(tenantId, 20);
    check('④TTL 内重复轮询不会再把这笔发出去', !c3.some((p) => p.id === a));

    // ── ⑤ 广播回报:QUEUED → SENT 单赢家 ──────────────────────────────
    const txHash = `0x${'b1'.repeat(32)}`;
    await markPayoutSent({ transactionId: a, tenantId, isPlatform: false, txHash, actorLabel: 'e2e' });
    check('⑤回报后 = 已广播', (await payoutRow(a))?.payoutStatus === 'SENT');
    const dup = await expectThrow(() => markPayoutSent({ transactionId: a, tenantId, isPlatform: false, txHash, actorLabel: 'e2e' }));
    check('⑤同一笔不许回报第二次(第二次广播 = 双付)', !!dup, dup ?? '(没拦住)');

    // ── ⑥ 链上确认 → 终态到账 ─────────────────────────────────────────
    const logRef = `${NETWORK}:${txHash}:0`;
    const conf = await confirmPayout(a, logRef);
    check('⑥确认成功', conf === 'ok', conf);
    const ra2 = await payoutRow(a);
    check('⑥终态 = 已完成 + 已确认', ra2?.status === 'COMPLETED' && ra2?.payoutStatus === 'CONFIRMED', `${ra2?.status}/${ra2?.payoutStatus}`);
    check('⑥到账不再动余额(钱早已扣走)', (await bal(tenantId, userId)) === b1);

    // ── ⑦ **一条链上转账只能确认一笔提现**(WD-2)──────────────────────
    // 同一玩家、同一地址、同额的两笔提现,如果只打了一次币,
    // 少了这道唯一绑定就会**两笔都标成已到账**,而链上只出了一笔。
    const b = await mk();
    await approveWithdrawal({ transactionId: b, tenantId, actorLabel: 'e2e', isPlatform: false });
    await claimQueuedPayouts(tenantId, 20);
    await markPayoutSent({ transactionId: b, tenantId, isPlatform: false, txHash: `0x${'b2'.repeat(32)}`, actorLabel: 'e2e' });
    // 2026-09-11 起 `confirmPayout` 写库前先按凭证查一次占用(PRD payout-disputed §3.8),
    // 这一步不再撞唯一约束、也不再在控制台打 `prisma:error … Unique constraint failed`;
    // 唯一约束仍在,兜的是两笔**同时**确认的并发。「不再打那行日志」的断言在 `e2e-payout-disputed.ts` ①。
    const taken = await confirmPayout(b, logRef); // 复用 a 那条转账的 logRef
    check('⑦同一条链上转账不能确认第二笔提现', taken === 'taken', taken);
    check('⑦被拒的那笔仍停在「已广播」,没有假到账', (await payoutRow(b))?.payoutStatus === 'SENT');

    // ── ⑧ 打款失败 → 全额退款(净额从 EXTERNAL、手续费从 HOUSE)────────────
    // 手续费在批准时已确认为平台收入,退款时必须**一起退回来**,
    // 否则玩家提现失败还被平台扣掉了手续费。
    const c = await mk();
    await approveWithdrawal({ transactionId: c, tenantId, actorLabel: 'e2e', isPlatform: false });
    const beforeFail = await bal(tenantId, userId);
    const okFail = await failPayout({ transactionId: c, tenantId, isPlatform: false, reason: 'e2e 打款失败', actorLabel: 'e2e' });
    check('⑧失败处理成功', okFail === true);
    const afterFail = await bal(tenantId, userId);
    check('⑧退回的是**全额**(含手续费),不是净额', afterFail - beforeFail === AMOUNT, `退了 ${afterFail - beforeFail},应退 ${AMOUNT}`);
    const rc = await payoutRow(c);
    check('⑧单子终态 = 已取消 / 打款失败', rc?.status === 'CANCELLED' && rc?.payoutStatus === 'FAILED', `${rc?.status}/${rc?.payoutStatus}`);
    const again = await failPayout({ transactionId: c, tenantId, isPlatform: false, reason: '重复', actorLabel: 'e2e' });
    check('⑧重复失败处理不会退第二次', again === false && (await bal(tenantId, userId)) === afterFail);

    // ── ⑨ **已广播未确认的单子不许自动退款** ──────────────────────────
    // 这是双付防线里最要紧的一条:链上可能只是还没确认,退了钱之后币照样到账。
    const d = await mk();
    await approveWithdrawal({ transactionId: d, tenantId, actorLabel: 'e2e', isPlatform: false });
    await claimQueuedPayouts(tenantId, 20);
    await markPayoutSent({ transactionId: d, tenantId, isPlatform: false, txHash: `0x${'b4'.repeat(32)}`, actorLabel: 'e2e' });
    const beforeD = await bal(tenantId, userId);
    const dFail = await failPayout({ transactionId: d, tenantId, isPlatform: false, reason: '试图退已广播的', actorLabel: 'e2e' });
    check('⑨已广播的单子不许被自动退款', dFail === false, String(dFail));
    check('⑨余额没有被退回(否则就是链上打了一笔 + 账上退了一笔)', (await bal(tenantId, userId)) === beforeD);
    check('⑨单子仍停在「已广播」', (await payoutRow(d))?.payoutStatus === 'SENT');

    // ── ⑩ 审核驳回 → 全额退回 ─────────────────────────────────────────
    const e = await mk();
    const beforeE = await bal(tenantId, userId);
    // 原因必填(2026-08-11):这句话会展示给玩家、也是 AI 客服唯一能答「为什么」的依据。
    // 校验必须在**服务端** —— 只在前端拦等于没拦(与调整余额同一条判据)。
    const blank = await expectThrow(() => rejectWithdrawal({ transactionId: e, tenantId, actorLabel: 'e2e', isPlatform: false, reason: '   ' }));
    check('⑩空白原因被拒(纯空格也算没填)', !!blank, blank ?? '(没拦住)');
    check('⑩被拒后钱没动,单子还在待审', (await bal(tenantId, userId)) === beforeE && (await payoutRow(e))?.status === 'PENDING');
    await rejectWithdrawal({ transactionId: e, tenantId, actorLabel: 'e2e', isPlatform: false, reason: 'e2e 驳回' });
    check('⑩驳回退回全额', (await bal(tenantId, userId)) - beforeE === AMOUNT);
    // 抢占:已终态的单子不许被再次驳回(并发下两次驳回 = 退两次钱)
    const reReject = await expectThrow(() => rejectWithdrawal({ transactionId: e, tenantId, actorLabel: 'e2e', isPlatform: false, reason: '再来一次' }));
    check('⑩已处理的单子不许再驳回一次', !!reReject, reReject ?? '(没拦住)');

    // ── ⑪ 释放领取:回到可领,但「被领过」的证据要留着 ────────────────────
    // 清成 null 会抹掉「这笔可能已经广播过」的痕迹,而那正是链上探针存在的理由。
    const f = await mk();
    await approveWithdrawal({ transactionId: f, tenantId, actorLabel: 'e2e', isPlatform: false });
    await claimQueuedPayouts(tenantId, 20);
    const released = await releasePayoutClaim(f, tenantId);
    check('⑪释放成功', released === true);
    const rf = await payoutRow(f);
    check('⑪释放后仍留着「被领取过」的痕迹(不是清空)', rf?.payoutClaimedAt !== null,
      rf?.payoutClaimedAt === null ? '清成了 null → 下次重领不会跑链上探针 = 双付敞口' : '保留');

    // ── ⑫ 广播前失败:计次退避 → 判死 → 手动恢复 → 判死后退回(PRD payout-reliability)──
    // 全程钱不动:release 只在广播前发生,重试/判死/恢复都不该碰余额;
    // 最后「运营选择退回」在这张没有链桩的夹具上**必须被拒**(查不了 ≠ 没付过,见该步注释)。
    const g = await mk();
    await approveWithdrawal({ transactionId: g, tenantId, actorLabel: 'e2e', isPlatform: false });
    await claimQueuedPayouts(tenantId, 20);
    const rel1 = await releasePayoutClaim(g, tenantId, '金库 TRX 不足:有 0 sun,需 ≥ 100000000 sun');
    const rg1 = await payoutRow(g);
    const note1 = ((rg1?.metadata as Record<string, unknown>) ?? {}).payoutFailNote as string | undefined;
    check('⑫释放计次:attempts=1、原因落库、退避时刻在未来',
      rel1 === true && rg1?.payoutAttempts === 1 && !!note1 && /TRX 不足/.test(note1)
        && rg1?.payoutRetryAt !== null && rg1!.payoutRetryAt!.getTime() > Date.now(),
      `attempts=${rg1?.payoutAttempts} note=${note1} retryAt=${rg1?.payoutRetryAt?.toISOString()}`);
    const cg = await claimQueuedPayouts(tenantId, 20);
    check('⑫退避期内不派(「间隔重试」的间隔)', !cg.some((p) => p.id === g));
    await releasePayoutClaim(g, tenantId); // 不带原因 —— 旧签名器兼容路径
    const rg2 = await payoutRow(g);
    check('⑫旧签名器不带原因也计次,原因落「未说明」',
      rg2?.payoutAttempts === 2 && /未说明原因/.test(String(((rg2?.metadata as Record<string, unknown>) ?? {}).payoutFailNote ?? '')),
      `attempts=${rg2?.payoutAttempts}`);
    // 补到上限前一次:仍是 QUEUED(没耗尽不许判死)
    for (let i = 3; i < MAX_PAYOUT_ATTEMPTS; i++) await releasePayoutClaim(g, tenantId, `第 ${i} 次失败`);
    const rgPre = await payoutRow(g);
    check(`⑫第 ${MAX_PAYOUT_ATTEMPTS - 1} 次仍在队列(没耗尽不判死)`, rgPre?.payoutStatus === 'QUEUED' && rgPre?.payoutAttempts === MAX_PAYOUT_ATTEMPTS - 1, `${rgPre?.payoutStatus}/attempts=${rgPre?.payoutAttempts}`);
    await releasePayoutClaim(g, tenantId, `第 ${MAX_PAYOUT_ATTEMPTS} 次失败`);
    const rg3 = await payoutRow(g);
    check(`⑫${MAX_PAYOUT_ATTEMPTS} 次耗尽转「打款失败·待处理」,不再排重试时间`,
      rg3?.payoutStatus === 'STALLED' && rg3?.payoutRetryAt === null, `${rg3?.payoutStatus}/${rg3?.payoutRetryAt}`);
    check('⑫玩家侧口径不变:单据仍是「处理中」(S12,玩家看不到内部判死)', rg3?.status === 'PROCESSING', rg3?.status);
    const cg2 = await claimQueuedPayouts(tenantId, 20);
    check('⑫判死后不再被领取', !cg2.some((p) => p.id === g));
    await retryStalledPayout({ transactionId: g, tenantId, isPlatform: false, actorLabel: 'e2e' });
    const rg4 = await payoutRow(g);
    check('⑫手动恢复:回队列、计次清零、领取痕迹保留(探针闸不绕)',
      rg4?.payoutStatus === 'QUEUED' && rg4?.payoutAttempts === 0 && rg4?.payoutRetryAt === null && rg4?.payoutClaimedAt !== null,
      `${rg4?.payoutStatus}/attempts=${rg4?.payoutAttempts}`);
    const reRetry = await expectThrow(() => retryStalledPayout({ transactionId: g, tenantId, isPlatform: false, actorLabel: 'e2e' }));
    check('⑫非 STALLED 单不许「重新打款」(不能把任意单送回队列)', !!reRetry, reRetry ?? '(没拦住)');
    // 再判死一次 → 运营选择退回。
    // ⚠️ 2026-09-11 起这一步**必须被拒**(PRD payout-disputed S3 / §3.6):判死单一定被签名器领取过,
    // 退回前要先查链证明「没付过」,而这张夹具**没登记出款钱包、也没有链桩** —— 查不了。
    // 这里原来断言「判死单可退且退全额(S11)」,那正是 S3 那个洞:查不了被当成没找到直接退,
    // 签名器若其实广播过,玩家就同时拿到链上那笔和退款。
    // 「判死单能退且退全额」的正向断言已挪到 `e2e-payout-disputed.ts` ⑤ —— 那里有本地链桩,造得出「明确没有」。
    for (let i = 1; i <= MAX_PAYOUT_ATTEMPTS; i++) await releasePayoutClaim(g, tenantId, `x${i}`);
    check('⑫再次耗尽', (await payoutRow(g))?.payoutStatus === 'STALLED');
    const beforeG = await bal(tenantId, userId);
    const gFail = await expectThrow(() => failPayout({ transactionId: g, tenantId, isPlatform: false, reason: 'e2e 判死退回', actorLabel: 'e2e' }));
    const afterG = await bal(tenantId, userId);
    const rgEnd = await payoutRow(g);
    check('⑫判死单在链上核对不了时拒绝退回(查不了 ≠ 没付过)', !!gFail && /链上核对失败|未登记出款钱包/.test(gFail), gFail ?? '(没拦住 —— 直接退了钱)');
    check('⑫被拒后钱没动、单子仍是「打款失败·待处理」', afterG === beforeG && rgEnd?.payoutStatus === 'STALLED',
      `余额差 ${afterG - beforeG} / ${rgEnd?.payoutStatus}`);
  } finally {
    // 清理本轮建的单子。账本不清(只追加),余额差额对其它用例无影响。
    for (const id of made) {
      await prisma.transaction.deleteMany({ where: { id } }).catch(() => {});
    }
  }

  console.log(failed ? '\n链上出款 E2E:失败' : '\n链上出款 E2E:全部通过');
  process.exit(failed);
}

main().catch((e) => { console.error(e); process.exit(1); });
