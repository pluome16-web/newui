// 提现结局埋点 · 服务层 E2E(betting_test 专用)。
//
// ── 为什么必须是行为测试,不能是源码守卫 ────────────────────────────────────
// 这批要钉的是**接线**:四个终态各自有没有真的发出一条事件。
// grep「withdrawals.ts 里出现了 emitWithdrawResolved」证明不了任何东西 ——
// 它可能在错误的分支里、可能在事务内(回滚后留下假事实)、可能四处都写成了同一个 outcome。
// 项目记过这条:「源码守卫分不出『字符串还在,但它指的东西变了』」(change-discipline ②ˣ)。
// 所以这里真的跑四条路径,数事件表。
//
// 顺带钉住两件事,它们失效都**不报错**:
//   ① 抢不到状态的那一次(重复失败/重复确认)**不许**再发一条事件 —— 否则漏斗里
//      一笔提现会出现两次"失败",而运营看到的失败率是虚高的;
//   ② 事件 payload 里不许出现收款地址与链上单号 —— 事件表只追加,写进去就收不回。
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { fixtureUser } from './e2eFixture';
import { networkConfig } from '../src/lib/networks';
import {
  requestWithdrawal, approveWithdrawal, rejectWithdrawal,
  markPayoutSent, confirmPayout, failPayout,
} from '../src/lib/withdrawals';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const AMOUNT = 5_000n; // $50.00
const FEE = 100n;      // $1.00

/**
 * 等事件落库。**提现结局埋点是 fire-and-forget**(不 await、`.catch` 吞)——
 * 这是有意的:埋点写失败不能把一笔真钱操作带崩。代价是函数返回时那行可能还没写进去。
 *
 * ⚠️ 2026-08-02 实测:本脚本初版在函数返回后**立刻**数事件,单独跑 3/3 绿,
 * 放进回归聚合器(负载高)就红 —— 少了最后那条 FAILED,而它在下一条断言时才到。
 * 更难堪的是:同一批里我已经为 `e2e-track` 写下过这条判据
 * 「凡是断言一个不 await 的副作用,都不能在触发它的调用返回后立刻断言」,
 * 却没把它应用到自己刚写的这个脚本上。**判据写下来不等于用上了。**
 */
async function waitForCount(tenantId: string, userId: string, want: number, ms = 3000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const rows = await resolvedEvents(tenantId, userId);
    if (rows.length >= want) return rows;
    if (Date.now() > deadline) return rows; // 交给断言去报差多少,不在这里抛
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function resolvedEvents(tenantId: string, userId: string) {
  const rows = await prisma.analyticsEvent.findMany({
    where: { tenantId, userId, type: 'withdraw.resolved' },
    orderBy: { occurredAt: 'asc' },
  });
  return rows.map((r) => r.payload as { outcome: string; usdCents: string; network: string | null });
}

async function main() {
  // 夹具改为**显式共享租户**(2026-08-13):此前锚的是「含 alice 的最新租户」,
  // 而 alice 从来不是种子数据 —— 它是六合彩 E2E 的临时用户,库里之所以有,
  // 是因为那条脚本中断过。清一次测试库这里就红,详见 `scripts/e2eFixture.ts`。
  const alice = await fixtureUser('alice');
  const { tenantId, id: userId } = alice;

  const made: string[] = [];
  try {
    const evIds = (await prisma.analyticsEvent.findMany({ where: { tenantId, userId, type: 'withdraw.resolved' }, select: { id: true } })).map((e) => e.id);
    await prisma.eventDispatch.deleteMany({ where: { eventId: { in: evIds } } });
    await prisma.analyticsEvent.deleteMany({ where: { tenantId, userId, type: 'withdraw.resolved' } });

    // 充够钱:四笔提现 + 余量。EXTERNAL → USER,与真实充值入账同形。
    await prisma.$transaction(async (tx) => {
      const userAcc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
      const extAcc = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, {
        repeatable: 'e2e-withdraw-tracking 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
        tenantId, type: 'DEPOSIT', metadata: { reason: 'e2e-withdraw-tracking' },
        postings: [{ account: extAcc, amount: -(AMOUNT * 6n) }, { account: userAcc, amount: AMOUNT * 6n }],
      });
    });

    // `network=null` 的单子**必须配非加密币种**(2026-08-03)。
    // 原来这里恒填 USDT,而注释写的是「法币/账本单」—— 夹具自称在测法币路径,
    // 实际造的是「加密提现但没有出款网络」,那在生产上只可能是**租户配置没做完**,
    // 一放行就会标成「已完成」而链上一分没打。新加的闸拦的正是它,夹具因此变红 ——
    // **红得对**:该改的是夹具的口径,不是把闸放松。
    // 出款代币**建单那一刻钉进单据**(2026-09-02 第二轮盘点 #1)。`network` 非空时缺了
    // 就直接抛「这条链此刻没有出款代币」—— 本脚本 2026-09-02 起常红正是漏了这两个字段,
    // 而聚合器遇错即停,断点之后的整批用例跟着覆盖为零。路由与其余四个夹具都是这么传的。
    const mk = async (network: 'TRON' | null) => {
      const token = network ? networkConfig(network).payoutToken : null;
      const row = await requestWithdrawal({
        tenantId, userId, usdAmount: AMOUNT, feeCents: FEE, netCents: AMOUNT - FEE,
        payoutCurrency: network ? 'USDT' : 'CNY', payoutAmount: '49', rate: 1,
        network, toAddress: network ? 'TXxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' : null,
        payoutTokenContract: token?.contract ?? '',
        payoutTokenDecimals: token?.decimals ?? 0,
      });
      made.push(row.id);
      return row.id;
    };

    // 前置断言:夹具真的拿得到出款代币。上面两个 `?? ''` / `?? 0` 是照其余夹具的写法,
    // 而它们在 payoutToken 为空时会把「配置没有这个币」变成建单那一刻的抛错 ——
    // 报出来的是「这条链此刻没有出款代币」,指向产品代码,而根因在这里。先说清楚。
    check('前置:TRON 有出款代币可钉', !!networkConfig('TRON').payoutToken,
      networkConfig('TRON').payoutToken ? '' : 'networkConfig(TRON).payoutToken 为空 —— 夹具不成立,不是产品缺陷');

    // ── ① 法币/账本单:审核放行即终态 COMPLETED ──────────────────────────
    const a = await mk(null);
    await approveWithdrawal({ transactionId: a, tenantId, actorLabel: 'e2e', isPlatform: false });

    // ── ② 驳回并退款 ──────────────────────────────────────────────────
    const b = await mk(null);
    await rejectWithdrawal({ transactionId: b, tenantId, actorLabel: 'e2e', isPlatform: false, reason: 'e2e' });

    // ── ③ 加密单走完整链路:放行 → 广播 → 链上确认 ─────────────────────
    const c = await mk('TRON');
    await approveWithdrawal({ transactionId: c, tenantId, actorLabel: 'e2e', isPlatform: false });
    // TRON 的哈希**不带 `0x` 前缀**(`fundsMath.TX_HASH_SHAPE.TRON`)。夹具原来照 EVM 写了 `0x`,
    // 而校验是按链族分开的 —— 这条 E2E 因此在 `markPayoutSent` 抛错,整个脚本中止。
    // 与 2026-08-13 那批客服改动无关,是本脚本自己的夹具与生产规则对不上。
    await markPayoutSent({ transactionId: c, tenantId, isPlatform: false, txHash: 'c'.repeat(64), actorLabel: 'e2e' });
    const r1 = await confirmPayout(c, `tron:0x${'c'.repeat(64)}:0`);
    check('链上确认成功', r1 === 'ok', r1);

    // ── ④ 出款失败并退款 ─────────────────────────────────────────────
    const d = await mk('TRON');
    await approveWithdrawal({ transactionId: d, tenantId, actorLabel: 'e2e', isPlatform: false });
    const f1 = await failPayout({ transactionId: d, tenantId, isPlatform: false, reason: 'e2e', actorLabel: 'e2e' });
    check('出款失败处理成功', f1 === true);

    // ── 逐项核对 ──────────────────────────────────────────────────────
    // 期望 6 条(①放行 ②驳回 ③放行+到账 ④放行+失败)。等它们都落库再数。
    const evs = await waitForCount(tenantId, userId, 6);
    const count = (o: string) => evs.filter((e) => e.outcome === o).length;
    // 四笔里只有三笔被放行(②那笔直接驳回,不该有 APPROVED)
    check('放行事件 3 条', count('APPROVED') === 3, `APPROVED=${count('APPROVED')}`);
    check('驳回事件 1 条', count('REJECTED') === 1, `REJECTED=${count('REJECTED')}`);
    check('到账事件 1 条', count('PAID') === 1, `PAID=${count('PAID')}`);
    check('失败事件 1 条', count('FAILED') === 1, `FAILED=${count('FAILED')}`);
    check('金额随事件走且是最小单位字符串', evs.every((e) => e.usdCents === AMOUNT.toString()));
    check('加密单带链名、法币单为 null',
      evs.filter((e) => e.network === 'TRON').length === 4 && evs.filter((e) => e.network === null).length === 2,
      `TRON=${evs.filter((e) => e.network === 'TRON').length} null=${evs.filter((e) => e.network === null).length}`);

    // ── 红线:身份线索不许进事件表 ────────────────────────────────────
    const raw = JSON.stringify(evs);
    for (const leak of ['TXxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', '0xcccc']) {
      check(`事件里没有「${leak.slice(0, 12)}…」`, !raw.includes(leak));
    }

    // ── 幂等:抢不到状态的那一次不许再发事件 ──────────────────────────
    const before = evs.length;
    const f2 = await failPayout({ transactionId: d, tenantId, isPlatform: false, reason: 'e2e-again', actorLabel: 'e2e' });
    const r2 = await confirmPayout(c, `tron:0x${'c'.repeat(64)}:1`);
    check('重复失败返回 false(没抢到)', f2 === false);
    check('重复确认返回 noop', r2 === 'noop', r2);
    // 这条方向相反(要证明**没有**新增),所以不能轮询等待 —— 只能给在途的一点时间。
    // 上面的 waitForCount 已经保证 6 条合法事件都落了库,这里再等一下只为兜住极端调度。
    await new Promise((r) => setTimeout(r, 300));
    const after = (await resolvedEvents(tenantId, userId)).length;
    check('**重复调用没有新增事件**(否则漏斗里同一笔会失败两次)', after === before, `${before} → ${after}`);
  } finally {
    await prisma.analyticsEvent.deleteMany({ where: { tenantId, userId, type: 'withdraw.resolved' } });
    for (const id of made) {
      const row = await prisma.transaction.findUnique({ where: { id }, select: { journalEntryId: true } });
      await prisma.transaction.delete({ where: { id } }).catch(() => {});
      if (row?.journalEntryId) await prisma.journalEntry.delete({ where: { id: row.journalEntryId } }).catch(() => {});
    }
    await prisma.auditLog.deleteMany({ where: { tenantId, actorLabel: 'e2e' } });
  }
  process.exitCode = failed;
}

main().finally(() => prisma.$disconnect());
