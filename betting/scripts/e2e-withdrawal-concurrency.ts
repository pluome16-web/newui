// 提现决定的**真并发**用例(betting_test 专用)。批四 ①(2026-08-25)。
//
// ── 为什么必须有这条 ──────────────────────────────────────────────────────
// 生产级差距评估的证伪实测:把提现的「原子认领」(带源状态的条件更新 + 检查影响行数)
// 拆掉之后,**1846 条单测 + 相关端到端全绿** —— 所有既有用例都是串行的,被认领前面的
// 串行预检(`status !== 'PENDING'` 之类)挡住,永远走不到那道闸。而那道闸防的是
// 并发下「通过」和「拒绝」同时生效:退款一笔 + 打款一笔 = **单笔双付**。
//
// 六个认领点六组用例,**不合并**(「至少有一处」不等于「每一处都有」,纪律 ②⁷)。
// 每组跑多轮:单轮的两路可能恰好错开(没撞上窗口),多轮把命中概率抬上去;
// 而**无论撞没撞上,资金不变量都必须成立** —— 这正是用例要钉的东西。
// 用例的有效性由证伪保证:把认领的行数检查短路后,B 组(双拒绝)当场翻倍退款。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-withdrawal-concurrency.ts

import { prisma } from '../src/lib/prisma';
import { networkConfig } from '../src/lib/networks';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import {
  requestWithdrawal, approveWithdrawal, rejectWithdrawal,
  markPayoutSent, confirmPayout, failPayout,
} from '../src/lib/withdrawals';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const NETWORK = 'ARBITRUM_SEPOLIA' as const;
const AMOUNT = 5_000n; // $50 提现全额
const FEE = 200n;
const NET = AMOUNT - FEE;
const TO = '0x000000000000000000000000000000000000dEaD';
const ROUNDS = 8; // 每组的轮数:抬高真并发窗口的命中率

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

async function bal(tenantId: string, userId: string): Promise<bigint> {
  const acc = await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } });
  return acc?.balance ?? 0n;
}

/** 一次结算返回 fulfilled 的个数(抛错 = 输家,是预期形态)。 */
async function race(a: () => Promise<unknown>, b: () => Promise<unknown>): Promise<{ ok: number; errs: string[] }> {
  const rs = await Promise.allSettled([a(), b()]);
  return {
    ok: rs.filter((r) => r.status === 'fulfilled').length,
    errs: rs.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => String(r.reason?.message ?? r.reason).slice(0, 40)),
  };
}

async function main() {
  const slug = `e2e-wdcc-${Date.now()}`;
  const tenant = await prisma.tenant.create({ data: { slug, name: 'WD Concurrency', config: {} } });
  const user = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-u`, passwordHash: 'x'.repeat(60) } });
  const T = tenant.id, U = user.id;

  const mk = async () => (await requestWithdrawal({
    tenantId: T, userId: U, usdAmount: AMOUNT, feeCents: FEE, netCents: NET,
    payoutCurrency: 'USDT', payoutAmount: '48', rate: 1, network: NETWORK, toAddress: TO,
    payoutTokenContract: networkConfig(NETWORK).payoutToken?.contract ?? '',
    payoutTokenDecimals: networkConfig(NETWORK).payoutToken?.decimals ?? 0,
  })).id;
  const feeEntries = () => prisma.journalEntry.count({
    where: { tenantId: T, metadata: { path: ['reason'], equals: 'withdrawal_fee' } },
  });

  try {
    // 充值:6 组 × 8 轮 × $50,给足
    const seed = AMOUNT * BigInt(ROUNDS) * 8n;
    await prisma.$transaction(async (tx) => {
      const ua = await getOrCreateAccount(tx, { tenantId: T, type: 'USER', currency: 'USD', userId: U });
      const ext = await getOrCreateAccount(tx, { tenantId: T, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, {
        repeatable: 'e2e-withdrawal-concurrency 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
        tenantId: T, type: 'DEPOSIT', reference: `${slug}:seed`,
        postings: [{ account: ext, amount: -seed }, { account: ua, amount: seed }],
      });
    });

    // ── A · 通过 ∥ 拒绝:双付的原型场景 ───────────────────────────────────
    // 只能有一个生效。两个都成 = 玩家拿到退款、链上队列里还有一笔待打款。
    {
      let bad = 0;
      for (let i = 0; i < ROUNDS; i++) {
        const id = await mk();
        const before = await bal(T, U);
        const { ok } = await race(
          () => approveWithdrawal({ transactionId: id, tenantId: T, actorLabel: 'e2e-a', isPlatform: false }),
          () => rejectWithdrawal({ transactionId: id, tenantId: T, actorLabel: 'e2e-b', isPlatform: false, reason: '并发用例' }),
        );
        const after = await bal(T, U);
        const row = await prisma.transaction.findUnique({ where: { id }, select: { status: true } });
        const refunded = after - before;
        // 赢家是谁不确定,但结局必须自洽:approve 赢 → 钱不动 + 单据在打款队列;
        // reject 赢 → 恰好退一笔 + 单据取消。其余一切组合都是事故。
        const consistent =
          (ok === 1) && (
            (row?.status === 'PROCESSING' && refunded === 0n) ||
            (row?.status === 'CANCELLED' && refunded === AMOUNT)
          );
        if (!consistent) { bad++; console.error(`  轮${i}: ok=${ok} status=${row?.status} 退款=${refunded}`); }
      }
      check(`A 通过∥拒绝 ×${ROUNDS}:每轮恰好一个生效,钱与终态自洽`, bad === 0, bad ? `${bad} 轮不自洽` : '');
    }

    // ── B · 拒绝 ∥ 拒绝:退款只许退一次 ──────────────────────────────────
    {
      let bad = 0;
      for (let i = 0; i < ROUNDS; i++) {
        const id = await mk();
        const before = await bal(T, U);
        const { ok } = await race(
          () => rejectWithdrawal({ transactionId: id, tenantId: T, actorLabel: 'e2e-a', isPlatform: false, reason: '并发拒绝1' }),
          () => rejectWithdrawal({ transactionId: id, tenantId: T, actorLabel: 'e2e-b', isPlatform: false, reason: '并发拒绝2' }),
        );
        const refunded = (await bal(T, U)) - before;
        if (!(ok === 1 && refunded === AMOUNT)) { bad++; console.error(`  轮${i}: ok=${ok} 退款=${refunded}(应恰好 ${AMOUNT})`); }
      }
      check(`B 拒绝∥拒绝 ×${ROUNDS}:退款恰好一次,不是两次`, bad === 0, bad ? `${bad} 轮翻倍/丢失` : '');
    }

    // ── C · 通过 ∥ 通过:手续费只许入账一次 ───────────────────────────────
    {
      let bad = 0;
      for (let i = 0; i < ROUNDS; i++) {
        const id = await mk();
        const feesBefore = await feeEntries();
        const { ok } = await race(
          () => approveWithdrawal({ transactionId: id, tenantId: T, actorLabel: 'e2e-a', isPlatform: false }),
          () => approveWithdrawal({ transactionId: id, tenantId: T, actorLabel: 'e2e-b', isPlatform: false }),
        );
        const feesAdded = (await feeEntries()) - feesBefore;
        const row = await prisma.transaction.findUnique({ where: { id }, select: { payoutStatus: true } });
        if (!(ok === 1 && feesAdded === 1 && row?.payoutStatus === 'QUEUED')) {
          bad++; console.error(`  轮${i}: ok=${ok} 手续费凭证+${feesAdded}(应 1) payout=${row?.payoutStatus}`);
        }
      }
      check(`C 通过∥通过 ×${ROUNDS}:恰好一个生效,手续费只入账一次`, bad === 0, bad ? `${bad} 轮异常` : '');
    }

    // ── D · 双签名器同时回报广播(不同 txHash):只认一个 ─────────────────
    {
      let bad = 0;
      for (let i = 0; i < ROUNDS; i++) {
        const id = await mk();
        await approveWithdrawal({ transactionId: id, tenantId: T, actorLabel: 'e2e', isPlatform: false });
        const h1 = `0x${'a'.repeat(63)}${i.toString(16)}`;
        const h2 = `0x${'b'.repeat(63)}${i.toString(16)}`;
        const { ok } = await race(
          () => markPayoutSent({ transactionId: id, tenantId: T, isPlatform: false, txHash: h1, actorLabel: 'e2e-a' }),
          () => markPayoutSent({ transactionId: id, tenantId: T, isPlatform: false, txHash: h2, actorLabel: 'e2e-b' }),
        );
        const row = await prisma.transaction.findUnique({ where: { id }, select: { txHash: true, payoutStatus: true } });
        const hashIsOneOfThem = row?.txHash === h1 || row?.txHash === h2;
        if (!(ok === 1 && row?.payoutStatus === 'SENT' && hashIsOneOfThem)) {
          bad++; console.error(`  轮${i}: ok=${ok} payout=${row?.payoutStatus} hash=${row?.txHash?.slice(0, 10)}`);
        }
      }
      check(`D 广播回报∥广播回报 ×${ROUNDS}:只认一个哈希`, bad === 0, bad ? `${bad} 轮异常` : '');
    }

    // ── E · 链上确认 ∥ 判定失败(SENT 态的赛跑):不许「打了钱又退了钱」────
    // confirm 成功 = 玩家链上收到钱(不退);fail 成功 = 判定没打出去(退款)。
    // 两个都"成功" = 链上一笔 + 账上退一笔,正是双付。
    {
      let bad = 0;
      for (let i = 0; i < ROUNDS; i++) {
        const id = await mk();
        await approveWithdrawal({ transactionId: id, tenantId: T, actorLabel: 'e2e', isPlatform: false });
        await markPayoutSent({ transactionId: id, tenantId: T, isPlatform: false, txHash: `0x${'c'.repeat(63)}${i.toString(16)}`, actorLabel: 'e2e' });
        const before = await bal(T, U);
        const [c, f] = await Promise.allSettled([
          confirmPayout(id, `${NETWORK}:0x${'c'.repeat(63)}${i.toString(16)}:${i}`),
          failPayout({ transactionId: id, tenantId: T, isPlatform: false, reason: '并发用例', allowSent: true, actorLabel: 'e2e' }),
        ]);
        const confirmed = c.status === 'fulfilled' && c.value === 'ok';
        const failedWon = f.status === 'fulfilled' && f.value === true;
        const refunded = (await bal(T, U)) - before;
        const consistent =
          (confirmed && !failedWon && refunded === 0n) ||
          (!confirmed && failedWon && refunded === AMOUNT);
        if (!consistent) { bad++; console.error(`  轮${i}: confirm=${confirmed} fail=${failedWon} 退款=${refunded}`); }
      }
      check(`E 链上确认∥判定失败 ×${ROUNDS}:恰好一个终态,绝不「打了又退」`, bad === 0, bad ? `${bad} 轮双终态` : '');
    }

    // ── F · 判定失败 ∥ 判定失败(QUEUED,未被签名器领过):退款只退一次 ────
    {
      let bad = 0;
      for (let i = 0; i < ROUNDS; i++) {
        const id = await mk();
        await approveWithdrawal({ transactionId: id, tenantId: T, actorLabel: 'e2e', isPlatform: false });
        const before = await bal(T, U);
        const [a, b] = await Promise.allSettled([
          failPayout({ transactionId: id, tenantId: T, isPlatform: false, reason: '并发失败1', actorLabel: 'e2e-a' }),
          failPayout({ transactionId: id, tenantId: T, isPlatform: false, reason: '并发失败2', actorLabel: 'e2e-b' }),
        ]);
        const wins = [a, b].filter((r) => r.status === 'fulfilled' && r.value === true).length;
        const refunded = (await bal(T, U)) - before;
        if (!(wins === 1 && refunded === AMOUNT)) { bad++; console.error(`  轮${i}: wins=${wins} 退款=${refunded}(应恰好 ${AMOUNT})`); }
      }
      check(`F 判定失败∥判定失败 ×${ROUNDS}:退款恰好一次`, bad === 0, bad ? `${bad} 轮异常` : '');
    }

    // ── 总账守恒:跑完全部并发之后,这个租户的账仍然是平的 ─────────────────
    // (无主账户是快照,按分录求和;有主账户读实时值 —— 两边加起来必须为 0)
    const total = await prisma.$queryRaw<Array<{ s: string }>>`
      SELECT COALESCE(SUM(CASE WHEN a."userId" IS NULL THEN COALESCE(ps.sum_amt, 0) ELSE a.balance END), 0)::numeric::text AS s
      FROM "Account" a
      LEFT JOIN (SELECT "accountId", SUM(amount) AS sum_amt FROM "Posting" GROUP BY 1) ps ON ps."accountId" = a.id
      WHERE a."tenantId" = ${T}`;
    check('总账守恒:全部并发跑完后借贷总和仍为 0', BigInt(total[0].s) === 0n, total[0].s);
  } finally {
    await prisma.auditLog.deleteMany({ where: { tenantId: T } });
    await prisma.notification.deleteMany({ where: { tenantId: T } });
    await prisma.transaction.deleteMany({ where: { tenantId: T } });
    await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: T } } });
    await prisma.journalEntry.deleteMany({ where: { tenantId: T } });
    await prisma.account.deleteMany({ where: { tenantId: T } });
    await prisma.user.deleteMany({ where: { tenantId: T } });
    await prisma.tenant.delete({ where: { id: T } });
  }
  console.log(failedCount ? `\n提现并发 E2E:${failedCount} 组失败\n` : '\n提现并发 E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
